import fs from 'fs';
import path from 'path';
import net from 'net';
import crypto from 'crypto';
import type { SFTPWrapper, Stats } from 'ssh2';
import { hostsAndGroups, hostsForLogin, snippets } from '../ai/vault';
import { changeRisk, deniedReason, isNetworkPath } from '../ai/policy';
import { redact, redactTerminal } from '../ai/redact';
import { checkReadonly, destructiveReason, historyExpansionRisk, HISTORY_EXPANSION_MESSAGE } from '../ai/commands';
import { dataDir, onVaultLock } from '../storage';
import { registerForwardedPorts, reservedModelPorts } from '../localPorts';
import { openShells, shellBuffer, shellWrite } from '../ssh';
import * as files from './files';
import { connection, exec } from './pool';
import { changedLines, dialogDiff, screenLines } from './diff';
import { dialogLineBudget } from './approvals';
import { Ctx, Json, Tool, ToolRefused, HOST, str, int, bool, schema, approve, isObscure, visible, effectiveTier, visibleHosts, requireTier, blocked } from './toolkit';

/**
 * Tools that change things (tier 2) or destroy them (tier 3). Each one shows the person
 * exactly what will happen in a native dialog before doing it: the command, the diff,
 * the paths. Destructive ones are red and asked every time.
 */

const RUN_TIMEOUT = 60_000;
const RUN_OUTPUT = 256 * 1024;
const MAX_WRITE = 1024 * 1024;
const MAX_TRANSFER = 100 * 1024 * 1024;
const unblocked = (ctx: Ctx) => ctx.host?.unblockedPaths ?? [];
const { p, sftpError } = files;

/** One command, as typed: no control characters except tab and newline. */
function cleanCommand(cmd: unknown): string {
    const c = String(cmd ?? '');
    if (!c.trim()) throw new ToolRefused('Give a command');
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(c)) throw new ToolRefused('The command has control characters');
    return c;
}

/** Whether a command is one the read-only list allows. */
function readOnly(command: string): boolean {
    try {
        checkReadonly(command);
        return true;
    } catch {
        return false;
    }
}

/** Approval for a shell command, then run it on the agent's own connection. */
async function runCommand(ctx: Ctx, command: string, label: string) {
    const destructive = destructiveReason(command);
    const obscure = isObscure(command);
    // "Allow for 15 minutes" only for commands the read-only rules accept: pattern checks
    // for danger can be talked past, and a remembered approval is never looked at again
    const rememberable = !destructive && !obscure && readOnly(command);
    await approve(ctx, {
        what: `run\n${command}`,
        message: destructive ? `“${ctx.agent.name}” wants to run a command that ${destructive}:` : `“${ctx.agent.name}” wants to run ${label} on ${ctx.host!.label}:`,
        detail:
            visible(command) +
            (obscure ? '\n\nThis command builds part of what it runs while running, so it may do more than it reads. Check it carefully.' : '') +
            (destructive ? '\n\nThis can’t be undone.' : ''),
        allowLabel: destructive ? 'Run it' : 'Run once',
        danger: !!destructive,
        remember: rememberable,
        need: destructive ? 3 : 2,
    });
    const r = await exec(ctx.agent.id, ctx.host!.id, command, { timeoutMs: RUN_TIMEOUT, maxBytes: RUN_OUTPUT, signal: ctx.signal });
    return { exit_code: r.code, stdout: r.stdout, stderr: r.stderr, truncated: r.truncated || undefined, timed_out: r.timedOut || undefined };
}

/** A path that makes something run later needs destructive access; check it before asking. */
function risky(ctx: Ctx, ...risks: (string | undefined)[]) {
    const r = risks.find(Boolean);
    if (r) requireTier(ctx.agent, ctx.host!, 3);
    return r ? { danger: true, need: 3 as const, note: `\n\nCareful: ${r}.` } : { danger: false, need: 2 as const, note: '' };
}

/**
 * Everything under a folder, children before their folder, not following links, up to
 * 2000 entries. Refuses if anything inside may not be changed; reports the first entry
 * that needs destructive access.
 */
async function walkTree(s: SFTPWrapper, root: string): Promise<{ plan: { p: string; dir: boolean }[]; risk?: string }> {
    const plan: { p: string; dir: boolean }[] = [];
    let risk: string | undefined;
    const walk = async (dir: string) => {
        const list = await p<any[]>((cb) => s.readdir(dir, cb)).catch((e) => Promise.reject(sftpError(e, dir)));
        for (const f of list) {
            if (plan.length >= 2000) throw new ToolRefused('More than 2000 entries; do this some other way');
            const full = `${dir}/${f.filename}`;
            const r = changeRisk(full);
            if (r.refuse) throw new ToolRefused(`Refused: ${r.refuse}.`);
            risk ??= r.destructive;
            if (f.attrs.isDirectory() && !f.attrs.isSymbolicLink()) await walk(full);
            else plan.push({ p: full, dir: false });
        }
        plan.push({ p: dir, dir: true });
    };
    await walk(root);
    return { plan, risk };
}

/** Looks binary: a zero byte near the start. Binary files can't be checked for secrets. */
const isBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);

const BINARY_NOTE = '\n\nThis is a binary file, so ShellLeap couldn’t check it for keys, passwords or tokens. Allow it only if you know what it is.';

/** ShellLeap's own data folder (the vault, keys, settings): never moved by agents in either direction. */
function inDataDir(local: string): boolean {
    const norm = (x: string) => (process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() : x);
    const roots = new Set<string>();
    const d = dataDir();
    roots.add(path.resolve(d));
    try { roots.add(fs.realpathSync(d)); } catch { /* not there yet */ }
    for (const root of roots) {
        const rel = path.relative(norm(root), norm(local));
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
    }
    return false;
}

/** A local path an agent gave: absolute, on this computer, never a network share. */
function localPath(given: unknown): string {
    const p = String(given ?? '');
    // Before any file call: on Windows even a stat of \\server\share sends the login hash there
    if (isNetworkPath(p)) throw new ToolRefused('local_path can’t be a network path (\\\\server\\share)');
    if (!path.isAbsolute(p)) throw new ToolRefused('local_path must be absolute');
    return p;
}

/**
 * Kinds of secret in a text file. Scanned 256 KB at a time (overlapping, so a key across a
 * cut is still seen whole), yielding between pieces so a large file never freezes the app.
 * Binary files aren't scanned: callers treat them as unknown and warn.
 */
async function secretKinds(buf: Buffer, ctx: Ctx): Promise<string[]> {
    if (isBinary(buf)) return [];
    const text = buf.toString('utf8');
    const STEP = 256 * 1024;
    const OVERLAP = 16 * 1024;
    const kinds = new Set<string>();
    for (let at = 0; at < text.length; at += STEP) {
        if (ctx.signal.aborted) throw new ToolRefused('Cancelled.');
        const r = redact(text.slice(Math.max(0, at - OVERLAP), at + STEP), ctx.secrets);
        for (const k of Object.keys(r.counts)) if (k !== 'random-token') kinds.add(k.replace(/-/g, ' '));
        await new Promise((res) => setImmediate(res));
    }
    return [...kinds];
}

async function statOf(s: SFTPWrapper, real: string): Promise<Stats | null> {
    return p<Stats>((cb) => s.lstat(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
}

/**
 * After the dialog: the path still resolves to what the person approved. The window can
 * sit open for minutes, so a link swapped in meanwhile must not redirect the change.
 */
async function sameTarget(ctx: Ctx, given: string, approved: { real: string; exists: boolean }) {
    const now = await files.checkedTarget(ctx.agent.id, ctx.host!.id, given, unblocked(ctx));
    if (now.real !== approved.real || now.exists !== approved.exists) throw new ToolRefused(`${approved.real} changed while the person was being asked. Nothing was done; try again.`);
    return now;
}

async function sameEntry(ctx: Ctx, given: string, approved: { real: string; st: Stats }) {
    const now = await files.checkedEntry(ctx.agent.id, ctx.host!.id, given, unblocked(ctx));
    if (now.real !== approved.real || now.st.isDirectory() !== approved.st.isDirectory() || now.st.isSymbolicLink() !== approved.st.isSymbolicLink())
        throw new ToolRefused(`${approved.real} changed while the person was being asked. Nothing was done; try again.`);
    return now;
}

/** Replace a file in one step: write a temporary file next to it, then rename over it. */
async function replaceFile(s: SFTPWrapper, real: string, data: Buffer, keep?: { mode: number; uid?: number; gid?: number }) {
    const mode = keep ? keep.mode & 0o777 : undefined; // never carries setuid or setgid over
    const dir = real.slice(0, real.lastIndexOf('/')) || '/';
    const tmp = `${dir === '/' ? '' : dir}/.${path.posix.basename(real)}.shellleap-${crypto.randomBytes(4).toString('hex')}`;
    const handle = await p<Buffer>((cb) => s.open(tmp, 'wx', { mode: mode ?? 0o644 }, cb)).catch((e) => Promise.reject(e?.code === 3 ? new Error(`Permission denied: can’t create files in ${dir}`) : sftpError(e, real)));
    try {
        let off = 0;
        while (off < data.length) {
            const n = Math.min(32 * 1024, data.length - off);
            await new Promise<void>((res, rej) => s.write(handle, data, off, n, off, (err) => (err ? rej(err) : res())));
            off += n;
        }
    } catch (e) {
        await p<void>((cb) => s.close(handle, cb)).catch(() => undefined); // cleanup: the write error is what matters
        await p<void>((cb) => s.unlink(tmp, cb)).catch(() => undefined); // cleanup: the write error is what matters
        throw sftpError(e, tmp);
    }
    await p<void>((cb) => s.close(handle, cb)).catch((e) => console.warn('[Agents] Closing the temporary file failed:', tmp, e?.message));
    if (mode !== undefined) await p<void>((cb) => s.chmod(tmp, mode, cb)).catch((e) => console.warn('[Agents] Could not keep the file mode:', real, e?.message));
    // Keep the owner when the login may (root, or the owner itself); otherwise the file becomes the login's
    if (keep?.uid !== undefined && keep.gid !== undefined) await p<void>((cb) => s.chown(tmp, keep.uid!, keep.gid!, cb)).catch(() => undefined); // expected to fail unless root or the owner
    await renameOver(s, tmp, real).catch(async (e) => {
        await p<void>((cb) => s.unlink(tmp, cb)).catch(() => undefined); // cleanup: the rename error is what matters
        throw sftpError(e, real);
    });
}

/** Rename, replacing the destination (POSIX rename when the server has it). */
function renameOver(s: SFTPWrapper, from: string, to: string): Promise<void> {
    return p<void>((cb) => s.ext_openssh_rename(from, to, cb)).catch(() => p<void>((cb) => s.rename(from, to, cb)));
}

/* ------------------------------------------------------------------ */
/* Transfers and forwards that belong to agents                         */
/* ------------------------------------------------------------------ */

interface Transfer {
    id: string;
    agentId: string;
    kind: 'upload' | 'download';
    from: string;
    to: string;
    bytes: number;
    state: 'done' | 'failed';
    error?: string;
    at: string;
}
const transfers: Transfer[] = [];
const record = (t: Transfer) => {
    transfers.push(t);
    if (transfers.length > 100) transfers.shift();
};

interface Forward {
    id: string;
    agentId: string;
    connId: string;
    hostId: string;
    hostLabel: string;
    localPort: number;
    to: string;
    server: net.Server;
    sockets: Set<net.Socket>;
    timer: NodeJS.Timeout;
    release: () => void;
}
const FORWARD_LIFETIME = 60 * 60_000;
const forwards = new Map<string, Forward>();

function closeForward(f: Forward) {
    if (!forwards.delete(f.id)) return;
    clearTimeout(f.timer);
    try { f.server.close(); } catch { /* closed */ }
    for (const sock of f.sockets) sock.destroy(); // open tunnels end too, not only new ones
    f.release();
}

export function closeForwardsWhere(pred: (f: { agentId: string; connId: string; hostId: string }) => boolean) {
    for (const f of [...forwards.values()]) if (pred(f)) closeForward(f);
}

export function agentForwards(agentId: string) {
    return [...forwards.values()].filter((f) => f.agentId === agentId).map((f) => ({ forward_id: f.id, host: f.hostLabel, local: `127.0.0.1:${f.localPort}`, to: f.to }));
}

onVaultLock(() => closeForwardsWhere(() => true));
registerForwardedPorts(() => [...forwards.values()].map((f) => f.localPort));

/* ------------------------------------------------------------------ */
/* Terminals                                                           */
/* ------------------------------------------------------------------ */

/** Open shell tabs on hosts this agent can see, with the host they're connected to. */
export function agentShells(ctx: Ctx) {
    const { hosts, groups } = visibleHosts(ctx.agent);
    return openShells()
        .map((sh) => {
            // Same address, port and user. Every saved host with that login counts: if one of
            // them is hidden from this agent (production, say), so is the tab. Otherwise the
            // one with the least access counts.
            const all = hostsForLogin(sh);
            if (!all.length || all.some((h) => !hosts.some((v) => v.id === h.id))) return null;
            const match = hosts.filter((h) => all.some((x) => x.id === h.id)).sort((a, b) => effectiveTier(ctx.agent, a, groups) - effectiveTier(ctx.agent, b, groups) || Number(!!ctx.agent.grants[a.id]?.auto) - Number(!!ctx.agent.grants[b.id]?.auto));
            return { id: sh.id, host: match[0] };
        })
        .filter((x): x is NonNullable<typeof x> => !!x);
}

function shellFor(ctx: Ctx, id: unknown) {
    const sh = agentShells(ctx).find((x) => x.id === id);
    if (!sh) throw new ToolRefused('No such terminal. Call list_sessions.');
    ctx.host = sh.host;
    return sh;
}

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

export const CHANGE_TOOLS: Tool[] = [
    {
        name: 'run_command',
        title: 'Run command',
        description:
            'Run a shell command on a host. With "ask before changes" the person sees the exact command and approves it (read-only commands can also be allowed for 15 minutes); commands that delete data, format disks, reboot and similar are shown in red and asked every time. With "full control" it runs without asking. Times out after 60 s; output capped at 256 KB.',
        tier: 2,
        needs: (a) => (destructiveReason(String(a.command ?? '')) ? 3 : 2),
        hostScoped: true,
        input: schema({ host: HOST, command: { ...str('The command, as you would type it'), maxLength: 4000 } }, ['host', 'command']),
        run: (a, ctx) => runCommand(ctx, cleanCommand(a.command), 'this command'),
        detail: (a) => String(a.command ?? ''),
    },
    {
        name: 'run_snippet',
        title: 'Run saved snippet',
        description: 'Run one of the person’s saved snippets (see list_snippets) on a host, by exact name. Asked like run_command.',
        tier: 2,
        needs: (a) => (destructiveReason(snippets().find((s) => s.name === a.name)?.command ?? '') ? 3 : 2),
        hostScoped: true,
        input: schema({ host: HOST, name: str('Snippet name, exactly as in list_snippets') }, ['host', 'name']),
        run: async (a, ctx) => {
            const sn = snippets().filter((s) => s.name === a.name);
            if (sn.length !== 1) throw new ToolRefused(sn.length ? 'More than one snippet has that name.' : 'No snippet with that name. Call list_snippets.');
            return runCommand(ctx, cleanCommand(sn[0].command), `the snippet “${sn[0].name}”`);
        },
        detail: (a) => String(a.name ?? ''),
    },
    {
        name: 'write_file',
        title: 'Write file',
        description:
            'Create or replace a text file (up to 1 MB). The person sees a diff and approves it. Files that can hold secrets are refused, and so is content with [REDACTED] in it: ShellLeap won’t write placeholders over real secrets.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, path: str('File path'), content: { ...str('The whole new content of the file'), maxLength: MAX_WRITE } }, ['host', 'path', 'content']),
        run: async (a, ctx) => {
            const content = String(a.content);
            if (content.includes('[REDACTED')) throw new ToolRefused('The content has [REDACTED] in it. Leave those lines out, or ask the person to edit them.');
            if (content.includes('\0')) throw new ToolRefused('Only text files can be written');
            const { s, real, exists, risk } = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
            const rk = risky(ctx, risk);
            let old = '';
            let keep: { mode: number; uid: number; gid: number } | undefined;
            if (exists) {
                const st = await statOf(s, real);
                if (!st?.isFile()) throw new ToolRefused(`${real} is not a regular file`);
                if (st.size > MAX_WRITE) throw new ToolRefused(`${real} is over 1 MB; edit it some other way`);
                const buf = await files.readRange(s, real, 0, st.size).catch((e) => Promise.reject(sftpError(e, real)));
                if (buf.subarray(0, 8000).includes(0)) throw new ToolRefused(`${real} is a binary file`);
                old = buf.toString('utf8');
                keep = { mode: st.mode, uid: st.uid, gid: st.gid };
            }
            if (exists && old === content) return { path: real, changed: false };
            const shownOld = redact(old, ctx.secrets).text;
            const shownNew = redact(content, ctx.secrets).text;
            // The person must be able to see every changed line as it will be written
            const shown = changedLines(shownOld, shownNew);
            if (shown.length !== changedLines(old, content).length || shown.some((l) => l.includes('[REDACTED')))
                throw new ToolRefused('This change touches lines with secrets in them, which ShellLeap can’t show the person. Leave those lines as they are, or ask the person to edit them.');
            if (shown.some((l) => l.length > 500)) throw new ToolRefused('A changed line is over 500 characters, too long to show the person. Edit this file some other way.');
            const message = exists ? `“${ctx.agent.name}” wants to change ${real}:` : `“${ctx.agent.name}” wants to create ${real}:`;
            // As much of the diff as this screen can show, with the message, note and host line
            const room = dialogLineBudget() - screenLines(message) - screenLines(rk.note) - 3;
            const diff = dialogDiff(shownOld, shownNew, Math.max(4, room));
            // Every changed line must be on screen: what isn't seen isn't approved
            if (diff.hiddenChanges > 0)
                throw new ToolRefused(`This change is too big to show the person in one approval window (${diff.hiddenChanges} changed lines wouldn’t fit). Make it in smaller steps.`);
            await approve(ctx, {
                what: `write\n${real}\n${crypto.createHash('sha256').update(content).digest('hex')}`,
                message,
                detail: visible(diff.text) + rk.note,
                allowLabel: exists ? 'Save changes' : 'Create file',
                danger: rk.danger,
                need: rk.need,
            });
            await sameTarget(ctx, a.path, { real, exists });
            if (exists) {
                // Someone else may have saved it meanwhile: don't overwrite what the diff didn't show
                const now = await files.readRange(s, real, 0, MAX_WRITE + 1).catch((e) => Promise.reject(sftpError(e, real)));
                if (now.toString('utf8') !== old) throw new ToolRefused(`${real} changed while the person was being asked. Nothing was written; read it again and retry.`);
            }
            await replaceFile(s, real, Buffer.from(content, 'utf8'), keep);
            return { path: real, changed: true, created: !exists, bytes: Buffer.byteLength(content) };
        },
        detail: (a) => String(a.path ?? ''),
    },
    {
        name: 'mkdir',
        title: 'Make folder',
        description: 'Create a folder (its parent must exist). Asks the person first.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, path: str('Folder to create') }, ['host', 'path']),
        run: async (a, ctx) => {
            const { s, real, exists, risk } = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
            if (exists) throw new ToolRefused(`${real} already exists`);
            const rk = risky(ctx, risk);
            await approve(ctx, { what: `mkdir\n${real}`, message: `“${ctx.agent.name}” wants to create a folder:`, detail: visible(real) + rk.note, allowLabel: 'Create folder', danger: rk.danger, need: rk.need });
            await sameTarget(ctx, a.path, { real, exists });
            await p<void>((cb) => s.mkdir(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
            return { path: real, created: true };
        },
        detail: (a) => String(a.path ?? ''),
    },
    {
        name: 'move',
        title: 'Move or rename',
        description: 'Move or rename a file or folder. The destination must not exist. Asks the person first.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, from: str('Existing path'), to: str('New path') }, ['host', 'from', 'to']),
        run: async (a, ctx) => {
            const src = await files.checkedEntry(ctx.agent.id, ctx.host!.id, a.from, unblocked(ctx));
            const dst = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.to, unblocked(ctx));
            if (dst.exists) throw new ToolRefused(`${dst.real} already exists`);
            // A folder takes its contents along: what's inside is checked as if it moved one by one
            const inside = src.st.isDirectory() ? await walkTree(src.s, src.real) : { plan: [], risk: undefined };
            let landing: string | undefined; // and where it lands
            for (const x of inside.plan) {
                const r = changeRisk(dst.real + x.p.slice(src.real.length));
                if (r.refuse) throw new ToolRefused(`Refused: ${r.refuse}.`);
                landing ??= r.destructive;
            }
            const rk = risky(ctx, src.risk, dst.risk, inside.risk, landing);
            await approve(ctx, { what: `move\n${src.real}\n${dst.real}`, message: `“${ctx.agent.name}” wants to move:`, detail: visible(`${src.real}\n→ ${dst.real}`) + rk.note, allowLabel: 'Move', danger: rk.danger, need: rk.need });
            await sameEntry(ctx, a.from, src);
            await sameTarget(ctx, a.to, dst);
            await p<void>((cb) => src.s.rename(src.real, dst.real, cb)).catch((e) => Promise.reject(sftpError(e, src.real)));
            return { from: src.real, to: dst.real };
        },
        detail: (a) => `${a.from} → ${a.to}`,
    },
    {
        name: 'chmod',
        title: 'Change permissions',
        description: 'Set a file’s permission bits (octal, like 644). Setuid, setgid and world-writable are asked in red.',
        tier: 2,
        needs: (a) => (/^[0-7]{3,4}$/.test(String(a.mode)) && (parseInt(String(a.mode), 8) & 0o6002) ? 3 : 2),
        hostScoped: true,
        input: schema({ host: HOST, path: str('Path'), mode: str('Octal mode, like 644 or 0755') }, ['host', 'path', 'mode']),
        run: async (a, ctx) => {
            if (!/^[0-7]{3,4}$/.test(String(a.mode))) throw new ToolRefused('Give an octal mode like 644');
            const mode = parseInt(String(a.mode), 8);
            const bits = !!(mode & 0o6002);
            const { s, real, exists, risk } = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
            if (!exists) throw new ToolRefused(`${real} does not exist`);
            const rk = risky(ctx, bits ? 'this makes the file run as its owner, or writable by every user on the server' : undefined, risk);
            await approve(ctx, {
                what: `chmod\n${real}\n${mode.toString(8)}`,
                message: `“${ctx.agent.name}” wants to set ${real} to ${mode.toString(8).padStart(3, '0')}:`,
                detail: visible(real) + rk.note,
                allowLabel: 'Change',
                danger: rk.danger,
                need: rk.need,
            });
            await sameTarget(ctx, a.path, { real, exists });
            await p<void>((cb) => s.chmod(real, mode, cb)).catch((e) => Promise.reject(sftpError(e, real)));
            return { path: real, mode: mode.toString(8) };
        },
        detail: (a) => `${a.path} ${a.mode}`,
    },
    {
        name: 'upload',
        title: 'Upload file',
        description: 'Copy a file from this computer to a host (up to 100 MB). Files that look like they hold secrets are refused. Asks the person first.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, local_path: str('Absolute path of the file on this computer'), remote_path: str('Destination path on the host') }, ['host', 'local_path', 'remote_path']),
        run: async (a, ctx) => {
            const local = localPath(a.local_path);
            let real: string;
            let st: fs.Stats;
            try {
                real = fs.realpathSync(local);
                st = fs.statSync(real);
            } catch {
                throw new ToolRefused(`${local} does not exist on this computer`);
            }
            if (isNetworkPath(real)) throw new ToolRefused('local_path can’t be on a network share');
            if (inDataDir(real) || inDataDir(local)) throw new ToolRefused('Refused: that is in ShellLeap’s own data folder, which holds the vault and keys.');
            if (!st.isFile()) throw new ToolRefused(`${local} is not a regular file`);
            if (st.size > MAX_TRANSFER) throw new ToolRefused('Files over 100 MB can’t be uploaded by agents');
            const data = fs.readFileSync(real); // read once: what was checked is what is sent
            if (data.length !== st.size) throw new ToolRefused(`${local} changed while it was being read`);
            const byName = deniedReason(real.replace(/\\/g, '/'));
            if (byName) throw new ToolRefused(`Refused: ${byName}.`);
            const kinds = await secretKinds(data, ctx);
            if (kinds.length) throw new ToolRefused(`Refused: ${local} contains what look like ${kinds.join(', ')}.`);
            const dst = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.remote_path, unblocked(ctx));
            const rk = risky(ctx, dst.risk);
            await approve(ctx, {
                what: `upload\n${real}\n${dst.real}`,
                message: `“${ctx.agent.name}” wants to upload a file from this computer${dst.exists ? `, replacing ${dst.real}` : ''}:`,
                detail: visible(`${real} (${st.size} bytes)\n→ ${dst.real}`) + (isBinary(data) ? BINARY_NOTE : '') + rk.note,
                allowLabel: 'Upload',
                danger: rk.danger,
                need: rk.need,
            });
            await sameTarget(ctx, a.remote_path, dst);
            const t: Transfer = { id: crypto.randomUUID(), agentId: ctx.agent.id, kind: 'upload', from: real, to: dst.real, bytes: st.size, state: 'done', at: new Date().toISOString() };
            try {
                await replaceFile(dst.s, dst.real, data, { mode: st.mode });
            } catch (e: any) {
                t.state = 'failed';
                t.error = e.message;
                record(t);
                throw e;
            }
            record(t);
            return { transfer_id: t.id, to: dst.real, bytes: st.size };
        },
        detail: (a) => `${a.local_path} → ${a.remote_path}`,
    },
    {
        name: 'download',
        title: 'Download file',
        description:
            'Copy a file from a host to this computer (up to 100 MB). Files that can hold secrets, and text files with secrets in them, are refused: a downloaded file isn’t redacted. Won’t replace an existing local file. Asks the person first.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, remote_path: str('File on the host'), local_path: str('Absolute destination path on this computer') }, ['host', 'remote_path', 'local_path']),
        run: async (a, ctx) => {
            const given = path.resolve(localPath(a.local_path));
            let folder: string;
            try {
                folder = fs.realpathSync(path.dirname(given)); // a linked folder is checked where it really is
            } catch {
                throw new ToolRefused(`${path.dirname(given)} does not exist`);
            }
            if (isNetworkPath(folder)) throw new ToolRefused('local_path can’t be on a network share');
            const local = path.join(folder, path.basename(given));
            if (inDataDir(local) || inDataDir(given)) throw new ToolRefused('Refused: that is in ShellLeap’s own data folder, which holds the vault and keys.');
            let there = true;
            try { fs.lstatSync(local); } catch { there = false; }
            if (there) throw new ToolRefused(`${local} already exists`);
            const localRisk = changeRisk(local.replace(/\\/g, '/'));
            if (localRisk.refuse || localRisk.destructive) throw new ToolRefused(`Refused: ${localRisk.refuse ?? localRisk.destructive}. Agents can’t download there.`);
            const { s, real } = await files.checked(ctx.agent.id, ctx.host!.id, a.remote_path, unblocked(ctx));
            const st = await statOf(s, real);
            if (!st?.isFile()) throw new ToolRefused(`${real} is not a regular file`);
            if (st.size > MAX_TRANSFER) throw new ToolRefused('Files over 100 MB can’t be downloaded by agents');
            // Look at the start first: a binary file can't be checked, so the person is told before allowing
            const head = await files.readRange(s, real, 0, Math.min(8000, st.size)).catch((e) => Promise.reject(sftpError(e, real)));
            const binary = isBinary(head);
            await approve(ctx, {
                what: `download\n${real}\n${local}`,
                message: `“${ctx.agent.name}” wants to download a file to this computer:`,
                detail: visible(`${real} (${st.size} bytes)\n→ ${local}`) + (binary ? BINARY_NOTE : ''),
                allowLabel: 'Download',
                need: 2,
            });
            const t: Transfer = { id: crypto.randomUUID(), agentId: ctx.agent.id, kind: 'download', from: real, to: local, bytes: st.size, state: 'done', at: new Date().toISOString() };
            const tmp = path.join(folder, `.shellleap-dl-${crypto.randomBytes(6).toString('hex')}`);
            try {
                const buf = await files.readRange(s, real, 0, st.size).catch((e) => Promise.reject(sftpError(e, real)));
                if (isBinary(buf) !== binary) throw new ToolRefused(`${real} changed while the person was being asked. Nothing was downloaded.`);
                const kinds = await secretKinds(buf, ctx);
                if (kinds.length) throw new ToolRefused(`Refused: ${real} contains what look like ${kinds.join(', ')}, and a downloaded file isn’t redacted.`);
                fs.writeFileSync(tmp, buf, { mode: 0o600, flag: 'wx' });
                fs.linkSync(tmp, local); // fails if something appeared there meanwhile
                fs.rmSync(tmp, { force: true });
            } catch (e: any) {
                fs.rmSync(tmp, { force: true });
                t.state = 'failed';
                t.error = e.message;
                record(t);
                throw e;
            }
            record(t);
            return { transfer_id: t.id, to: local, bytes: st.size };
        },
        detail: (a) => `${a.remote_path} → ${a.local_path}`,
    },
    {
        name: 'get_transfer_status',
        title: 'Transfers',
        description: 'This agent’s recent uploads and downloads.',
        tier: 0,
        hostScoped: false,
        input: schema({}),
        run: async (_a, ctx) => transfers.filter((t) => t.agentId === ctx.agent.id).map(({ agentId, ...t }) => t),
    },
    {
        name: 'open_forward',
        title: 'Open port forward',
        description:
            'Forward a port on this computer (127.0.0.1 only) to a host and port reachable from the server, like ssh -L. Returns the local port. Closes after an hour, or on close_forward, Stop all, lock, or when the agent disconnects. Asks the person first.',
        tier: 2,
        hostScoped: true,
        input: schema(
            { host: HOST, remote_host: str('Address as seen from the server, default 127.0.0.1'), remote_port: int('Port as seen from the server', 1, 65535), local_port: int('Port on this computer; leave out for any free port', 1024, 65535) },
            ['host', 'remote_port']
        ),
        run: async (a, ctx) => {
            if ([...forwards.values()].filter((f) => f.agentId === ctx.agent.id).length >= 5) throw new ToolRefused('At most 5 forwards at once. Close one with close_forward.');
            const toHost = String(a.remote_host || '127.0.0.1');
            if (!/^[A-Za-z0-9.:_-]{1,253}$/.test(toHost)) throw new ToolRefused('That is not a host name');
            const to = `${toHost}:${a.remote_port}`;
            // The local model's port: a forward there would carry "local only" requests to a server
            const reserved = reservedModelPorts();
            if (a.local_port !== undefined && reserved.includes(a.local_port))
                throw new ToolRefused(`Port ${a.local_port} is the local AI model’s port; agents can’t forward it. Leave local_port out for any free port.`);
            await approve(ctx, {
                what: `forward\n${a.local_port ?? 'any'}\n${to}`,
                message: `“${ctx.agent.name}” wants to forward a port through ${ctx.host!.label}:`,
                detail:
                    visible(`127.0.0.1:${a.local_port ?? '(any free port)'} on this computer → ${to} from the server`) +
                    '\n\nUntil it closes, the agent and any program on this computer can talk to that port directly. ShellLeap doesn’t see or redact that traffic. It closes after an hour.',
                allowLabel: 'Open forward',
                need: 2,
            });
            const c = await connection(ctx.agent.id, ctx.host!.id);
            const agentId = ctx.agent.id;
            const hostId = ctx.host!.id;
            const sockets = new Set<net.Socket>();
            const server = net.createServer((sock) => {
                // Each new connection checks access again: lock, Stop all, revoke, a lowered grant
                const now = blocked(agentId);
                const host = now.agent ? hostsAndGroups().hosts.find((h) => h.id === hostId) : undefined;
                let ok = !!host;
                if (host) try { requireTier(now.agent!, host, 2); } catch { ok = false; }
                if (!ok) {
                    sock.destroy();
                    closeForwardsWhere((x) => x.agentId === agentId && x.hostId === hostId);
                    return;
                }
                sockets.add(sock);
                sock.on('close', () => sockets.delete(sock));
                c.client.forwardOut('127.0.0.1', 0, toHost, a.remote_port, (err, ch) => {
                    if (err) return sock.destroy();
                    sock.pipe(ch).pipe(sock);
                    sock.on('error', () => ch.close());
                    ch.on('error', () => sock.destroy());
                });
            });
            await new Promise<void>((res, rej) => {
                server.once('error', (e: any) => rej(new ToolRefused(e.code === 'EADDRINUSE' ? `Port ${a.local_port} is in use on this computer` : e.message)));
                server.listen(a.local_port ?? 0, '127.0.0.1', () => res());
            });
            const bound = (server.address() as net.AddressInfo).port;
            if (reservedModelPorts().includes(bound)) {
                server.close();
                throw new ToolRefused(`Port ${bound} is the local AI model’s port; agents can’t forward it.`);
            }
            c.busy++; // keeps the connection from closing as idle
            let released = false;
            const f: Forward = {
                id: crypto.randomUUID(),
                agentId: ctx.agent.id,
                connId: ctx.connId,
                hostId: ctx.host!.id,
                hostLabel: ctx.host!.label,
                localPort: (server.address() as net.AddressInfo).port,
                to,
                server,
                sockets,
                timer: setTimeout(() => closeForward(f), FORWARD_LIFETIME),
                release: () => {
                    if (!released) {
                        released = true;
                        c.busy--;
                        c.lastUsed = Date.now();
                    }
                },
            };
            c.client.once('close', () => closeForward(f));
            forwards.set(f.id, f);
            return { forward_id: f.id, local: `127.0.0.1:${f.localPort}`, to };
        },
        detail: (a) => `${a.local_port ?? 'any'} → ${a.remote_host ?? '127.0.0.1'}:${a.remote_port}`,
    },
    {
        name: 'close_forward',
        title: 'Close port forward',
        changes: true,
        description: 'Close a forward opened with open_forward.',
        tier: 0,
        hostScoped: false,
        input: schema({ forward_id: str('From open_forward') }, ['forward_id']),
        run: async (a, ctx) => {
            const f = forwards.get(a.forward_id);
            if (!f || f.agentId !== ctx.agent.id) throw new ToolRefused('Unknown forward id');
            closeForward(f);
            return { closed: true };
        },
    },
    {
        name: 'delete',
        title: 'Delete',
        description: 'Delete a file, a link, or (with recursive) a folder and what’s in it, up to 2000 entries. Asked every time, in red, unless the person gave full control.',
        tier: 3,
        hostScoped: true,
        input: schema({ host: HOST, path: str('What to delete'), recursive: bool('Delete a folder with everything in it') }, ['host', 'path']),
        run: async (a, ctx) => {
            // The entry itself, not where a link points: deleting a link removes only the link
            const { s, real: target, st } = await files.checkedEntry(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
            if (target === '/' || /^\/[^/]+$/.test(target)) throw new ToolRefused('Refusing to delete a top-level folder');
            const plan: { p: string; dir: boolean }[] = [];
            if (st.isDirectory()) {
                if (!a.recursive) {
                    const list = await p<any[]>((cb) => s.readdir(target, cb)).catch(() => []); // unlistable: rmdir below refuses a non-empty folder itself
                    if (list.length) throw new ToolRefused(`${target} isn’t empty. Pass recursive: true to delete it with its contents.`);
                    plan.push({ p: target, dir: true });
                } else {
                    plan.push(...(await walkTree(s, target)).plan);
                }
            } else plan.push({ p: target, dir: false });
            const nFiles = plan.filter((x) => !x.dir).length;
            const nDirs = plan.filter((x) => x.dir).length;
            await approve(ctx, {
                what: `delete\n${target}\n${plan.length}`,
                message: `“${ctx.agent.name}” wants to delete ${target}`,
                detail: `${st.isDirectory() ? `${nFiles} files and ${nDirs} folders` : 'One file'}. This can’t be undone.\n\n${visible(plan.slice(0, 12).map((x) => x.p).join('\n'))}${plan.length > 12 ? `\n… and ${plan.length - 12} more` : ''}`,
                allowLabel: 'Delete',
                danger: true,
                need: 3,
            });
            await sameEntry(ctx, a.path, { real: target, st });
            for (const x of plan) {
                if (ctx.signal.aborted) throw new ToolRefused('Stopped part way');
                await p<void>((cb) => (x.dir ? s.rmdir(x.p, cb) : s.unlink(x.p, cb))).catch((e) => Promise.reject(sftpError(e, x.p)));
            }
            return { deleted: target, files: nFiles, folders: nDirs };
        },
        detail: (a) => `${a.path}${a.recursive ? ' (recursive)' : ''}`,
    },

    /* ---- the person's open terminals ---- */
    {
        name: 'read_terminal',
        title: 'Read terminal',
        description: 'Recent output of one of the person’s open terminal tabs (see list_sessions). Needs read only or more on its host. Secrets come back as [REDACTED].',
        tier: 0,
        hostScoped: false,
        input: schema({ session_id: str('From list_sessions'), lines: int('How many lines, default 100', 1, 2000) }, ['session_id']),
        run: async (a, ctx) => {
            const sh = shellFor(ctx, a.session_id);
            requireTier(ctx.agent, sh.host, 1);
            const buf = shellBuffer(sh.id);
            if (buf === null) throw new ToolRefused('That terminal is closed');
            // Redacted as one text before it is cut into lines, so a secret the shell wrapped isn't split
            const tail = buf.length > 512 * 1024 ? buf.slice(buf.indexOf('\n', buf.length - 512 * 1024) + 1) : buf;
            const lines = redactTerminal(tail.replace(ANSI, '').replace(/\r(?!\n)/g, '\n').replace(/\r/g, ''), ctx.secrets).text.split('\n');
            while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
            return { host: sh.host.label, lines: lines.slice(-(a.lines ?? 100)) };
        },
    },
    {
        name: 'send_to_terminal',
        title: 'Type in terminal',
        changes: true,
        description:
            'Type one line into one of the person’s open terminal tabs (clearing what is on the line first), optionally pressing Enter. The person sees it and approves it each time, unless they gave full control on its host. Needs ask before changes or full control.',
        tier: 0,
        hostScoped: false,
        input: schema({ session_id: str('From list_sessions'), text: { ...str('What to type, one line'), maxLength: 4000 }, enter: bool('Press Enter after typing (default false)') }, ['session_id', 'text']),
        run: async (a, ctx) => {
            const text = String(a.text);
            if (!text.trim()) throw new ToolRefused('Give the text to type');
            if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) throw new ToolRefused('One line of text, without tabs or control characters');
            if (historyExpansionRisk(text)) throw new ToolRefused(HISTORY_EXPANSION_MESSAGE);
            const sh = shellFor(ctx, a.session_id);
            const tab = openShells().find((x) => x.id === sh.id);
            if (!tab) throw new ToolRefused('That terminal is closed');
            // A tab that forwards the person's SSH agent lets whatever runs there use every key in it
            if (tab.agentForward || hostsForLogin(tab).some((h) => h.agentForward))
                throw new ToolRefused('That terminal forwards the person’s SSH agent (their keys) to the server, so agents can’t type in it. Use run_command, which runs on the agent’s own connection.');
            const login = `${tab.username}@${tab.address}${Number(tab.port) && Number(tab.port) !== 22 ? `:${tab.port}` : ''}`;
            // Judged as a command even without Enter: whatever is typed may be run by the next Enter
            const destructive = destructiveReason(text);
            requireTier(ctx.agent, sh.host, destructive ? 3 : 2);
            await approve(ctx, {
                what: `type\n${sh.id}\n${text}\n${a.enter ? 'enter' : ''}`,
                message: `“${ctx.agent.name}” wants to type in your ${sh.host.label} terminal (logged in as ${login})${a.enter ? ' and press Enter' : ''}:`,
                detail:
                    visible(text) +
                    `\n\nThe tab is logged in as ${login}: it runs with that login’s access, not the agent’s.` +
                    '\n\nAnything already typed on that line is cleared first. If a program like an editor is open in that tab, the text goes to it instead.' +
                    (destructive ? `\n\nThis ${destructive}. It can’t be undone.` : ''),
                allowLabel: a.enter ? 'Type and run' : 'Type it',
                danger: !!destructive,
                remember: false,
                need: destructive ? 3 : 2,
            });
            // Ctrl-E Ctrl-U first: Enter runs only what the person approved, not text already on the line
            if (!shellWrite(sh.id, '\u0005\u0015' + text + (a.enter ? '\r' : ''))) throw new ToolRefused('That terminal is closed');
            return { typed: true, enter: !!a.enter };
        },
        detail: (a) => `${a.text}${a.enter ? ' ⏎' : ''}`,
    },
];

/** For tests. */
export const __changes = { forwards, transfers, hostsAndGroups };
