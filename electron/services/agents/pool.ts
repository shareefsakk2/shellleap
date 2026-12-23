import { Client, ClientChannel, SFTPWrapper } from 'ssh2';
import { openChain, connectClient, describeError, ConnectContext, DEFAULT_TIMING, Target } from '../connect';
import type { Prompter } from '../prompts';
import { onVaultLock } from '../storage';
import { buildTarget, findHost, hostsAndGroups } from '../ai/vault';
import { BrowserWindow } from 'electron';
import { askWhy, ANSWER_MESSAGE, Answer } from './approvals';
import { rendererPrompter, cancelPrompts } from '../prompts';
import { registry } from './registry';
import { loginOf, mayConnect } from './toolkit';
import { workSource } from '../stopWork';
import { ignoresStop, turn } from './oldServers';

/**
 * SSH connections used only for agent work: one per agent and host, separate from the
 * person's own tabs, closed when idle, on lock, on Stop all and on revoke. A new server
 * key or a login that needs typing is asked of the person (see agentPrompter); a changed
 * key always fails.
 */

const IDLE_MS = 5 * 60_000;
/** How long to wait for a server to confirm that a stopped command ended. */
const CONFIRM_MS = 1500;

interface Conn {
    key: string;
    agentId: string;
    hostId: string;
    client: Client;
    jumps: Client[];
    sftp?: Promise<SFTPWrapper>;
    lastUsed: number;
    busy: number;
    closed: boolean;
    /** The login it was opened with: see loginOf. */
    login: string;
    /** Commands on it now: when it closes, they get a moment to be stopped first. */
    commands: number;
    end: () => void;
}

const conns = new Map<string, Conn>();
const connecting = new Map<string, { agentId: string; hostId: string; login: string; ctl: AbortController; conn: Promise<Conn> }>();
workSource(() => [
    ...[...conns.values()].map((c) => ({ allowed: () => mayConnect(c.agentId, c.hostId, c.login), stop: () => close(c) })),
    ...[...connecting.values()].map((c) => ({ allowed: () => mayConnect(c.agentId, c.hostId, c.login), stop: () => c.ctl.abort() })),
]);
const listeners = new Set<() => void>();

export function onPoolChange(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

/**
 * Questions mid-login go to the person, never the agent. A new server key is shown in a
 * native window with its fingerprint; a changed key is never accepted (the verifier refuses
 * it whatever the answer). Passwords and one-time codes are asked in ShellLeap's login
 * prompt; what the person types goes to the server only. `why` keeps how a question
 * ended, so the agent hears "nobody answered" rather than a guess.
 */
function agentPrompter(agentId: string, hostId: string, why: { answer?: Answer }, signal: AbortSignal): Prompter {
    const agentName = () => registry().agents.find((a) => a.id === agentId)?.name || 'An agent';
    return {
        hostKey: async (q) => {
            if (q.status !== 'new') return false;
            // A jump host's key comes through here too: name the saved host only when it's that one
            const saved = findHost(hostId);
            const label = saved && String(saved.address).toLowerCase() === q.host.toLowerCase() ? saved.label : q.host;
            const where = q.port === 22 ? q.host : `${q.host}:${q.port}`;
            why.answer = await askWhy({
                key: `hostkey:${agentId}:${where}:${q.fingerprint}`,
                title: 'Trust this server?',
                message: `${agentName()} wants to connect to ${label === q.host ? where : `${label} (${where})`}, and ShellLeap hasn't seen this server's key before.`,
                detail: `${q.keyType} key fingerprint:\n${q.fingerprint}\n\nTrust it only if this is the server you expect. If you're unsure, compare it with the fingerprint on the server (ssh-keygen -lf /etc/ssh/ssh_host_*_key.pub). ShellLeap remembers the key for your own connections too.`,
                allowLabel: 'Trust and connect',
                signal,
            });
            return why.answer === 'allowed';
        },
        keyboard: async (q) => {
            const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible());
            if (!win) {
                why.answer = 'no-window';
                return null;
            }
            if (win.isMinimized()) win.restore();
            win.flashFrame(true);
            const session = `agent:${agentId}:${hostId}:${Date.now()}`;
            let timedOut = false;
            const timer = setTimeout(() => ((timedOut = true), cancelPrompts(session)), LOGIN_PROMPT_MS);
            const onStop = () => cancelPrompts(session);
            signal.addEventListener('abort', onStop);
            try {
                const answers = await rendererPrompter(win.webContents, session).keyboard({ ...q, agent: agentName() });
                why.answer = answers ? 'allowed' : timedOut ? 'no-answer' : 'denied';
                return answers;
            } finally {
                clearTimeout(timer);
                signal.removeEventListener('abort', onStop);
                if (!win.isDestroyed()) win.flashFrame(false);
            }
        },
    };
}

/** How long a login prompt waits for the person before the agent's call gives up. */
const LOGIN_PROMPT_MS = 2 * 60_000;

async function open(agentId: string, hostId: string, login: string, signal: AbortSignal): Promise<Conn> {
    const target = buildTarget(hostId, true);
    const ctx: ConnectContext = {};
    const why: { answer?: Answer } = {};
    const base = { timing: { ...DEFAULT_TIMING, readyTimeout: 15_000 }, prompter: agentPrompter(agentId, hostId, why, signal), ctx, noCache: true };
    let chain: { sock?: any; jumps: Client[] } = { jumps: [] };
    try {
        chain = await openChain(target, base);
        if (signal.aborted) throw new Error('Stopped');
        const client = await connectClient(target, { ...base, sock: chain.sock });
        const end = () => {
            try { client.end(); } catch { /* gone */ }
            chain.jumps.forEach((j) => { try { j.end(); } catch { /* gone */ } });
        };
        if (signal.aborted) {
            end();
            throw new Error('Stopped');
        }
        const c: Conn = { key: `${agentId}:${hostId}`, agentId, hostId, client, jumps: chain.jumps, lastUsed: Date.now(), busy: 0, closed: false, login, commands: 0, end };
        const drop = () => close(c);
        client.on('close', drop);
        client.on('error', drop);
        conns.set(c.key, c);
        changed();
        return c;
    } catch (e: any) {
        chain.jumps.forEach((j) => j.end());
        let msg = describeError(e, ctx);
        if (/not trusted|cancelled/i.test(msg)) {
            const what = /not trusted/.test(msg) ? 'trust this server’s key' : 'log in (password or one-time code)';
            msg = why.answer && why.answer !== 'allowed' && why.answer !== 'denied'
                ? `ShellLeap needed the person to ${what}. ${ANSWER_MESSAGE[why.answer]}`
                : `The person was asked to ${what} in ShellLeap and declined. Ask them in chat before retrying.`;
        }
        throw new Error(msg);
    }
}

function close(c: Conn) {
    if (c.closed) return;
    c.closed = true;
    if (conns.get(c.key) === c) conns.delete(c.key);
    c.sftp?.then((s) => s.end()).catch(() => {}); // files stop at once
    // Commands on it are being stopped too: let the server say so before the line is cut
    if (c.commands) setTimeout(c.end, CONFIRM_MS + 500).unref();
    else c.end();
    changed();
}

export async function connection(agentId: string, hostId: string): Promise<Conn> {
    const key = `${agentId}:${hostId}`;
    const have = conns.get(key);
    let c = have && !have.closed ? have : undefined;
    if (!c) {
        let p = connecting.get(key);
        if (!p) {
            const { hosts } = hostsAndGroups();
            const host = hosts.find((h) => h.id === hostId);
            if (!host) throw new Error('That server is no longer saved.');
            const login = loginOf(host, hosts);
            const ctl = new AbortController();
            const cut = new Promise<never>((_, no) => ctl.signal.addEventListener('abort', () => no(new Error('Stopped'))));
            const conn = Promise.race([open(agentId, hostId, login, ctl.signal), cut]).finally(() => {
                if (connecting.get(key)?.ctl === ctl) connecting.delete(key);
            });
            p = { agentId, hostId, login, ctl, conn };
            connecting.set(key, p);
        }
        c = await p.conn;
    }
    // Connecting can take minutes (a login prompt), and this is the way to every command and file
    if (c.closed || !mayConnect(agentId, hostId, c.login)) throw new Error('Stopped: this agent may no longer use that server.');
    c.lastUsed = Date.now();
    return c;
}

export interface ExecResult {
    stdout: string;
    stderr: string;
    code: number | null;
    truncated: boolean;
    timedOut: boolean;
    /** It was told to stop, but the server didn't confirm: it may still be running there. */
    unconfirmed?: boolean;
}

export interface ExecOptions {
    timeoutMs: number;
    maxBytes: number;
    signal?: AbortSignal;
    /** Throws if the command may no longer run: asked right before it starts. */
    still?: () => void;
    /** Called when a stopped command may live on. */
    onLeft?: () => void;
}

/** Run one command with no terminal, a time limit and an output cap. */
export async function exec(agentId: string, hostId: string, command: string, opts: ExecOptions): Promise<ExecResult> {
    if (opts.signal?.aborted) throw new Error('Cancelled');
    const c = await connection(agentId, hostId);
    const old = ignoresStop(c.client) ? await turn(c.client) : undefined;
    try {
        if (opts.signal?.aborted) throw new Error('Cancelled');
        opts.still?.();
    } catch (e) {
        old?.skip();
        throw e;
    }
    c.busy++;
    c.commands++;
    changed();
    try {
        return await new Promise<ExecResult>((resolve, reject) => {
            const start = (cb: (err: Error | undefined, stream: ClientChannel) => void) => {
                try {
                    c.client.exec(command, cb);
                } catch (e) {
                    old?.skip(); // the connection is gone: the commands waiting behind this one must hear that too
                    reject(e);
                }
            };
            start((err, stream) => {
                if (err) {
                    old?.skip();
                    return reject(new Error(`Could not run the command: ${err.message}`));
                }
                old?.started(() => ended);
                const out: Buffer[] = [];
                const errOut: Buffer[] = [];
                let size = 0;
                let truncated = false;
                let timedOut = false;
                const take = (into: Buffer[]) => (d: Buffer) => {
                    if (size >= opts.maxBytes) {
                        truncated = true;
                        return;
                    }
                    const room = opts.maxBytes - size;
                    const piece = d.length > room ? d.subarray(0, room) : d;
                    if (piece.length < d.length) truncated = true;
                    size += piece.length;
                    into.push(piece);
                    if (truncated) stop();
                };
                let ended = false;
                let stopping: NodeJS.Timeout | undefined;
                let done = false;
                /** On an old server: a part of the command that ShellLeap can't end was seen. */
                let left = false;
                let ending = false;
                const finish = (code: number | null) => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    clearTimeout(stopping);
                    opts.signal?.removeEventListener('abort', onAbort);
                    // A cut output ends on its last whole line, so it never ends on part of a secret
                    const text = (b: Buffer[]) => {
                        const t = Buffer.concat(b).toString('utf8');
                        return truncated || timedOut ? t.slice(0, t.lastIndexOf('\n') + 1) : t;
                    };
                    const unconfirmed = !!stopping && (!ended || left);
                    if (unconfirmed) opts.onLeft?.();
                    resolve({ stdout: text(out), stderr: text(errOut), code: code ?? null, truncated, timedOut, unconfirmed: unconfirmed || undefined });
                };
                /**
                 * Ask the server to end the command, and wait a moment for it to say it did. OpenSSH
                 * before 7.9 ignores the request, so there it is ended another way (oldServers.ts).
                 * Without that answer the command counts as maybe still running.
                 */
                const stop = () => {
                    if (stopping) return;
                    try { stream.signal('KILL'); } catch { /* not supported */ }
                    if (old) {
                        ending = true;
                        void old.kill().then((l) => {
                            left = l;
                            ending = false;
                            if (!ended) return;
                            try { stream.close(); } catch { /* closed */ }
                            finish(null);
                        });
                    }
                    stopping = setTimeout(() => {
                        try { stream.close(); } catch { /* closed */ }
                        finish(null);
                    }, CONFIRM_MS);
                };
                stream.on('exit', () => {
                    ended = true;
                    if (!stopping || ending) return;
                    try { stream.close(); } catch { /* closed */ }
                    finish(null);
                });
                const timer = setTimeout(() => {
                    timedOut = true;
                    stop();
                }, opts.timeoutMs);
                const onAbort = () => stop();
                opts.signal?.addEventListener('abort', onAbort);
                if (opts.signal?.aborted) stop();
                stream.on('data', take(out));
                stream.stderr.on('data', take(errOut));
                stream.on('close', (code: number | null) => {
                    if (!ending || !ended) finish(code);
                });
            });
        });
    } finally {
        c.busy--;
        if (--c.commands === 0 && c.closed) c.end();
        c.lastUsed = Date.now();
        changed();
    }
}

/** A long-running command whose output arrives in pieces (stream_log). */
export async function spawn(agentId: string, hostId: string, command: string, onData: (s: string) => void, onEnd: () => void, still?: () => void): Promise<() => void> {
    const c = await connection(agentId, hostId);
    const old = ignoresStop(c.client) ? await turn(c.client) : undefined;
    try {
        still?.();
    } catch (e) {
        old?.skip();
        throw e;
    }
    c.busy++;
    changed();
    return new Promise((resolve, reject) => {
        const failed = (e: Error) => {
            old?.skip();
            c.busy--;
            changed();
            reject(new Error(`Could not start: ${e.message}`));
        };
        const start = (cb: (err: Error | undefined, stream: ClientChannel) => void) => {
            try {
                c.client.exec(command, cb);
            } catch (e) {
                failed(e as Error);
            }
        };
        start((err, stream) => {
            if (err) return failed(err);
            let exited = false;
            stream.on('exit', () => (exited = true));
            old?.started(() => exited);
            // close() leaves the connection up for a moment while commands are counted on it
            if (old) c.commands++;
            let counted = !!old;
            const letGo = () => {
                if (!counted) return;
                counted = false;
                if (--c.commands === 0 && c.closed) c.end();
            };
            let ended = false;
            const end = () => {
                if (ended) return;
                ended = true;
                c.busy--;
                c.lastUsed = Date.now();
                changed();
                onEnd();
            };
            stream.on('data', (d: Buffer) => onData(d.toString('utf8')));
            stream.stderr.on('data', (d: Buffer) => onData(d.toString('utf8')));
            stream.on('close', () => {
                if (!ended) letGo(); // it ended on its own
                end();
            });
            resolve(() => {
                if (!ended) void old?.kill().finally(letGo);
                try { stream.signal('KILL'); } catch { /* not supported */ }
                try { stream.close(); } catch { /* closed */ }
                end();
            });
        });
    });
}

export async function sftp(agentId: string, hostId: string): Promise<SFTPWrapper> {
    const c = await connection(agentId, hostId);
    c.lastUsed = Date.now();
    if (!c.sftp) {
        c.sftp = new Promise((resolve, reject) => c.client.sftp((err, s) => (err ? reject(new Error(`SFTP is not available on this server: ${err.message}`)) : resolve(s))));
        // The caller gets the rejection; clearing the cache lets the next call try again
        c.sftp.catch(() => (c.sftp = undefined));
    }
    return c.sftp;
}

export function closeAgent(agentId: string) {
    for (const c of [...conns.values()]) if (c.agentId === agentId) close(c);
    for (const c of [...connecting.values()]) if (c.agentId === agentId) c.ctl.abort();
}

export function closeAll() {
    for (const c of [...conns.values()]) close(c);
    for (const c of [...connecting.values()]) c.ctl.abort();
}

export function activeConnections(): { agentId: string; hostId: string; busy: number }[] {
    return [...conns.values()].map((c) => ({ agentId: c.agentId, hostId: c.hostId, busy: c.busy }));
}

setInterval(() => {
    const now = Date.now();
    for (const c of [...conns.values()]) if (c.busy === 0 && now - c.lastUsed > IDLE_MS) close(c);
}, 30_000).unref();

onVaultLock(closeAll);
