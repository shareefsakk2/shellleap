import type { Client } from 'ssh2';

/*
 * OpenSSH before 7.9 ignores a request to stop a command, and closing the channel doesn't end
 * a command that has no terminal: it runs on. Newer versions kill the command's process group.
 * Here ShellLeap does the same itself, over a second channel of the same connection.
 *
 * The command is sent exactly as it was approved; nothing is wrapped around it. Its process is
 * found instead: sshd starts each command as the leader of its own session, directly under the
 * process that serves this connection. So right after a command starts, the one new process
 * there is it. When that isn't certain (no "ps", or more than one candidate) nothing is killed,
 * and the person and the agent are told that the command may still be running.
 */

export function ignoresStop(client: Client): boolean {
    // Not in ssh2's types: the software part of the server's version line
    const m = /^OpenSSH_(\d+)\.(\d+)/.exec(String((client as any)._remoteVer ?? ''));
    return !!m && Number(m[1]) * 100 + Number(m[2]) < 709;
}

const WAIT_MS = 4000;
const LIST_MAX = 2 * 1024 * 1024;

/** Run a fixed command of ShellLeap's own; '' when it fails or takes too long. */
function ask(client: Client, command: string): Promise<string> {
    return new Promise((done) => {
        let out = '';
        let over = false;
        const finish = (text: string) => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            done(text);
        };
        const timer = setTimeout(() => finish(''), WAIT_MS);
        try {
            client.exec(command, (err, s) => {
                if (err) return finish('');
                s.on('data', (d: Buffer) => {
                    if (out.length < LIST_MAX) out += d.toString('latin1');
                });
                s.stderr.on('data', () => {});
                s.on('close', () => finish(out));
            });
        } catch {
            finish('');
        }
    });
}

// "sh -c" and no variables outside the quotes, so any login shell (fish, csh) passes it on
const LIST = "sh -c 'ps -o sid= -p $$; ps -A -o pid= -o ppid= -o sid= -o comm='";

/** The commands sshd runs for this connection now, without the one that asks. Undefined when that can't be told. */
async function commandsOn(client: Client): Promise<number[] | undefined> {
    const [first, ...rest] = (await ask(client, LIST)).split('\n');
    const me = Number(first);
    const rows = rest.map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
    const sshd = me > 1 ? rows.find((m) => Number(m[1]) === me)?.[2] : undefined;
    // Parent 0 or 1: a login that lands inside a container, where process 1 and everybody's sessions have the same parent
    if (!sshd || Number(sshd) <= 1) return undefined;
    // sshd itself may be hidden from this login, but when it is shown it must be sshd
    if (!/^sshd/.test(rows.find((m) => m[1] === sshd)?.[4] ?? 'sshd')) return undefined;
    return rows.filter((m) => m[2] === sshd && m[1] === m[3] && Number(m[1]) !== me && !/^(sshd|sftp-server)/.test(m[4])).map((m) => Number(m[1]));
}

interface Tracked {
    /** The commands found so far. */
    known: Set<number>;
    /** Resolves when the last command that was started has been looked for. */
    last: Promise<unknown>;
    /** The list failed once here. It isn't asked for again: each try could hold up the next command and take a channel. */
    off?: boolean;
    /** Commands that were not in the list and still ran (each tells if it has ended): the next new process could be one of them. */
    unseen: (() => boolean)[];
}
const tracked = new WeakMap<Client, Tracked>();
function track(client: Client): Tracked {
    let t = tracked.get(client);
    if (!t) tracked.set(client, (t = { known: new Set(), last: Promise.resolve(), unseen: [] }));
    return t;
}

export interface Turn {
    /** Call when the command has started: looks for its process. `ended`: whether the server said by now that it ended. */
    started: (ended: () => boolean) => void;
    /** Call when it did not start. */
    skip: () => void;
    /**
     * End the command with everything in its process group. Does nothing when it isn't known.
     * True when part of it was seen that this can't end: run as another user, or in a group of its own.
     */
    kill: () => Promise<boolean>;
}

/** From the server's user id and its processes (pid, parent, group, user): does anything under p live on when group p is killed? */
function livesOn(p: number, text: string): boolean {
    const [first, ...rest] = text.split('\n');
    const uid = Number(first);
    const rows = rest.map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 4 && r.every(Number.isInteger));
    const under = new Set([p]);
    for (let n = 0; n !== under.size; ) {
        n = under.size;
        for (const [pid, parent] of rows) if (under.has(parent)) under.add(pid);
    }
    return rows.some(([pid, , group, user]) => under.has(pid) && (group !== p || (uid !== 0 && user !== uid)));
}

/** Commands on one connection start one at a time here, so a new process belongs to one command. */
export async function turn(client: Client): Promise<Turn> {
    const t = track(client);
    const before = t.last;
    let release = (_pid?: number) => {};
    const pid = new Promise<number | undefined>((r) => (release = r));
    t.last = pid;
    await before;
    return {
        started: (ended) => {
            if (t.off) return release();
            const earlier = t.unseen.filter((e) => !e());
            void commandsOn(client).then((all) => {
                if (!all) t.off = true;
                const fresh = (all ?? []).filter((p) => !t.known.has(p));
                fresh.forEach((p) => t.known.add(p));
                // One new process is this command only if it still runs and no earlier one was missed
                release(fresh.length === 1 && !ended() && !earlier.length ? fresh[0] : undefined);
                const waiting = [...earlier, ended];
                t.unseen = fresh.length >= waiting.length ? [] : waiting.filter((e) => !e());
            });
        },
        skip: () => release(),
        kill: async () => {
            const p = await pid;
            // Only while it still is a command of this very connection: the number may have been used again
            if (!p) return false;
            const seen = await ask(client, `sh -c 'me=$(ps -o sid= -p $$); a=$(ps -o ppid= -p $me); b=$(ps -o ppid= -p ${p}); [ -n "$b" ] && [ "$a" = "$b" ] || exit 0; id -u; ps -A -o pid= -o ppid= -o pgid= -o uid=; kill -9 -${p}'`);
            return livesOn(p, seen);
        },
    };
}
