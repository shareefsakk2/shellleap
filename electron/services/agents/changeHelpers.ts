import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { SFTPWrapper, Stats } from 'ssh2';
import { changeRisk, isNetworkPath } from '../ai/policy';
import { redact } from '../ai/redact';
import { checkReadonly, destructiveReason } from '../ai/commands';
import { dataDir } from '../storage';
import * as files from './files';
import { exec } from './pool';
import { Ctx, ToolRefused, approve, isObscure, visible, requireTier, stopped, during } from './toolkit';

/** Shared checks and remote-file steps for the agent tools that change things. */

export const RUN_TIMEOUT = 60_000;
export const RUN_OUTPUT = 256 * 1024;
export const MAX_WRITE = 1024 * 1024;
export const MAX_TRANSFER = 100 * 1024 * 1024;
export const unblocked = (ctx: Ctx) => ctx.host?.unblockedPaths ?? [];
export const { p, sftpError } = files;

/** One command, as typed: no control characters except tab and newline. */
export function cleanCommand(cmd: unknown): string {
    const c = String(cmd ?? '');
    if (!c.trim()) throw new ToolRefused('Give a command');
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(c)) throw new ToolRefused('The command has control characters');
    return c;
}

/** Whether a command is one the read-only list allows. */
export function readOnly(command: string): boolean {
    try {
        checkReadonly(command);
        return true;
    } catch {
        return false;
    }
}

/** Said to the agent when a command was cut short and the server didn't confirm that it ended. */
export const maybeRunning = (r: { unconfirmed?: boolean }) => (r.unconfirmed ? { note: 'The server did not confirm that the command ended. It may still be running there.' } : {});

/** Approval for a shell command, then run it on the agent's own connection. */
export async function runCommand(ctx: Ctx, command: string, label: string) {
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
    const r = await exec(ctx.agent.id, ctx.host!.id, command, { timeoutMs: RUN_TIMEOUT, maxBytes: RUN_OUTPUT, ...during(ctx) });
    return { exit_code: r.code, stdout: r.stdout, stderr: r.stderr, truncated: r.truncated || undefined, timed_out: r.timedOut || undefined, ...maybeRunning(r) };
}

/** A path that makes something run later needs destructive access; check it before asking. */
export function risky(ctx: Ctx, ...risks: (string | undefined)[]) {
    const r = risks.find(Boolean);
    if (r) requireTier(ctx.agent, ctx.host!, 3);
    return r ? { danger: true, need: 3 as const, note: `\n\nCareful: ${r}.` } : { danger: false, need: 2 as const, note: '' };
}

/**
 * Everything under a folder, children before their folder, not following links, up to
 * 2000 entries. Refuses if anything inside may not be changed; reports the first entry
 * that needs destructive access.
 */
export async function walkTree(s: SFTPWrapper, root: string): Promise<{ plan: { p: string; dir: boolean }[]; risk?: string }> {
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
export const isBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);

export const BINARY_NOTE = '\n\nThis is a binary file, so ShellLeap couldn’t check it for keys, passwords or tokens. Allow it only if you know what it is.';

/** ShellLeap's own data folder (the vault, keys, settings): never moved by agents in either direction. */
export function inDataDir(local: string): boolean {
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
export function localPath(given: unknown): string {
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
export async function secretKinds(buf: Buffer, ctx: Ctx): Promise<string[]> {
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

export async function statOf(s: SFTPWrapper, real: string): Promise<Stats> {
    return p<Stats>((cb) => s.lstat(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
}

/**
 * After the dialog: the path still resolves to what the person approved. The window can
 * sit open for minutes, so a link swapped in meanwhile must not redirect the change.
 */
export async function sameTarget(ctx: Ctx, given: string, approved: { real: string; exists: boolean }) {
    const now = await files.checkedTarget(ctx.agent.id, ctx.host!.id, given, unblocked(ctx));
    if (stopped(ctx)) throw new ToolRefused('Stopped. Nothing was done.');
    if (now.real !== approved.real || now.exists !== approved.exists) throw new ToolRefused(`${approved.real} changed while the person was being asked. Nothing was done; try again.`);
    return now;
}

export async function sameEntry(ctx: Ctx, given: string, approved: { real: string; st: Stats }) {
    const now = await files.checkedEntry(ctx.agent.id, ctx.host!.id, given, unblocked(ctx));
    if (stopped(ctx)) throw new ToolRefused('Stopped. Nothing was done.');
    if (now.real !== approved.real || now.st.isDirectory() !== approved.st.isDirectory() || now.st.isSymbolicLink() !== approved.st.isSymbolicLink())
        throw new ToolRefused(`${approved.real} changed while the person was being asked. Nothing was done; try again.`);
    return now;
}

/** Replace a file in one step: write a temporary file next to it, then rename over it. */
export async function replaceFile(s: SFTPWrapper, real: string, data: Buffer, keep?: { mode: number; uid?: number; gid?: number }, cut: () => boolean = () => false) {
    if (cut()) throw new ToolRefused('Stopped. Nothing was replaced.');
    const mode = keep ? keep.mode & 0o777 : undefined; // never carries setuid or setgid over
    const dir = real.slice(0, real.lastIndexOf('/')) || '/';
    const tmp = `${dir === '/' ? '' : dir}/.${path.posix.basename(real)}.shellleap-${crypto.randomBytes(4).toString('hex')}`;
    const handle = await p<Buffer>((cb) => s.open(tmp, 'wx', { mode: mode ?? 0o644 }, cb)).catch((e) => Promise.reject(e?.code === 3 ? new Error(`Permission denied: can’t create files in ${dir}`) : sftpError(e, real)));
    try {
        let off = 0;
        while (off < data.length) {
            if (cut()) throw new ToolRefused('Stopped. Nothing was replaced.');
            const n = Math.min(32 * 1024, data.length - off);
            await new Promise<void>((res, rej) => s.write(handle, data, off, n, off, (err) => (err ? rej(err) : res())));
            off += n;
        }
    } catch (e) {
        await p<void>((cb) => s.close(handle, cb)).catch(() => undefined); // cleanup: the write error is what matters
        await p<void>((cb) => s.unlink(tmp, cb)).catch(() => undefined); // cleanup: the write error is what matters
        throw e instanceof ToolRefused ? e : sftpError(e, tmp);
    }
    await p<void>((cb) => s.close(handle, cb)).catch((e) => console.warn('[Agents] Closing the temporary file failed:', tmp, e?.message));
    if (mode !== undefined) await p<void>((cb) => s.chmod(tmp, mode, cb)).catch((e) => console.warn('[Agents] Could not keep the file mode:', real, e?.message));
    // Keep the owner when the login may (root, or the owner itself); otherwise the file becomes the login's
    if (keep?.uid !== undefined && keep.gid !== undefined) await p<void>((cb) => s.chown(tmp, keep.uid!, keep.gid!, cb)).catch(() => undefined); // expected to fail unless root or the owner
    // Stopped after the last part was written: the old file still stays
    if (cut()) {
        await p<void>((cb) => s.unlink(tmp, cb)).catch(() => undefined); // cleanup: being stopped is what matters
        throw new ToolRefused('Stopped. Nothing was replaced.');
    }
    await renameOver(s, tmp, real).catch(async (e) => {
        await p<void>((cb) => s.unlink(tmp, cb)).catch(() => undefined); // cleanup: the rename error is what matters
        throw sftpError(e, real);
    });
}

/** Rename, replacing the destination (POSIX rename when the server has it). */
export function renameOver(s: SFTPWrapper, from: string, to: string): Promise<void> {
    return p<void>((cb) => s.ext_openssh_rename(from, to, cb)).catch(() => p<void>((cb) => s.rename(from, to, cb)));
}
