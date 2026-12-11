import type { SFTPWrapper, Stats } from 'ssh2';
import { sftp } from './pool';
import { changeRisk, deniedReason } from '../ai/policy';

/**
 * File access for agents over their own SFTP channel. Every path is resolved on the
 * server first (symlinks followed) and checked against the denied list, so a link
 * named notes.txt that points at ~/.ssh/id_rsa is refused like the key itself.
 */

export const MAX_READ = 1024 * 1024;

export const p = <T>(fn: (cb: (err: any, v: T) => void) => void) => new Promise<T>((resolve, reject) => fn((err, v) => (err ? reject(err) : resolve(v))));

export class PathRefused extends Error {}

export function sftpError(e: any, path: string): Error {
    const code = e?.code;
    if (code === 2) return new Error(`${path} does not exist`);
    if (code === 3) return new Error(`Permission denied: ${path}`);
    return new Error(`${path}: ${e?.message || e}`);
}

export async function resolve(s: SFTPWrapper, path: string): Promise<string> {
    if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0')) throw new PathRefused('Give a file path');
    try {
        return await p<string>((cb) => s.realpath(path, cb));
    } catch (e) {
        throw sftpError(e, path);
    }
}

/** Resolve and check one path. `unblocked` lists real paths the person allowed for this host. */
export async function checked(agentId: string, hostId: string, path: string, unblocked: string[] = []): Promise<{ s: SFTPWrapper; real: string }> {
    const s = await sftp(agentId, hostId);
    const real = await resolve(s, path);
    const why = unblocked.includes(real) ? null : deniedReason(real);
    if (why) throw new PathRefused(`Refused: ${why}. Agents can’t read files that can hold secrets.`);
    return { s, real };
}

/**
 * Resolve a path that may not exist yet (a file to create, a move's destination): its
 * folder must exist and is resolved on the server; the name is checked as given.
 */
export async function checkedTarget(agentId: string, hostId: string, path: string, unblocked: string[] = []): Promise<{ s: SFTPWrapper; real: string; exists: boolean; risk?: string }> {
    const s = await sftp(agentId, hostId);
    if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0')) throw new PathRefused('Give a file path');
    let real: string;
    let exists = true;
    try {
        real = await p<string>((cb) => s.realpath(path, cb));
        await p<Stats>((cb) => s.lstat(real, cb));
    } catch {
        exists = false;
        const cut = path.replace(/\/+$/, '').lastIndexOf('/');
        const dir = cut < 0 ? '.' : cut === 0 ? '/' : path.slice(0, cut);
        const name = path.replace(/\/+$/, '').slice(cut + 1);
        if (!name || name === '.' || name === '..') throw new PathRefused(`${path} is not a file name`);
        const parent = await resolve(s, dir);
        real = parent === '/' ? `/${name}` : `${parent}/${name}`;
        // A link whose target is missing: writing through it would land somewhere unchecked
        const dangling = await p<Stats>((cb) => s.lstat(real, cb)).then(() => true, () => false);
        if (dangling) throw new PathRefused(`${real} is a link to something that doesn’t exist`);
    }
    const r = changeRisk(real, unblocked.includes(real));
    if (r.refuse) throw new PathRefused(`Refused: ${r.refuse}.`);
    return { s, real, exists, risk: r.destructive };
}

/**
 * An existing entry as itself: the folder is resolved, the last name is not, so a link
 * is the link (deleting or moving it leaves its target alone). Both the entry and,
 * for a link, what it points at are checked.
 */
export async function checkedEntry(agentId: string, hostId: string, path: string, unblocked: string[] = []): Promise<{ s: SFTPWrapper; real: string; st: Stats; risk?: string }> {
    const s = await sftp(agentId, hostId);
    if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0')) throw new PathRefused('Give a file path');
    const trimmed = path.replace(/\/+$/, '') || '/';
    const cut = trimmed.lastIndexOf('/');
    const name = trimmed.slice(cut + 1);
    if (!name || name === '.' || name === '..') throw new PathRefused(`${path} is not a file name`);
    const parent = await resolve(s, cut < 0 ? '.' : cut === 0 ? '/' : trimmed.slice(0, cut));
    const real = parent === '/' ? `/${name}` : `${parent}/${name}`;
    const st = await p<Stats>((cb) => s.lstat(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
    const check = (x: string) => changeRisk(x, unblocked.includes(x));
    const r = check(real);
    if (!r.refuse && st.isSymbolicLink()) {
        const target = await p<string>((cb) => s.realpath(real, cb)).catch(() => null); // dangling link: only the link itself is checked
        if (target) r.refuse = check(target).refuse;
    }
    if (r.refuse) throw new PathRefused(`Refused: ${r.refuse}.`);
    return { s, real, st, risk: r.destructive };
}

/**
 * For run_readonly: resolve every argument that names an existing file or folder and
 * refuse the command if one is on the denied list. Arguments that don't exist (patterns,
 * names) are left alone; the command will fail on them anyway.
 */
export async function checkPathArgs(agentId: string, hostId: string, args: string[], unblocked: string[] = []) {
    if (!args.length) return;
    const s = await sftp(agentId, hostId);
    for (const a of args.slice(0, 64)) {
        let real: string;
        try {
            real = await p<string>((cb) => s.realpath(a, cb));
        } catch {
            continue; // not on the host: nothing to check
        }
        // realpath of a missing file can still succeed on some servers; only existing paths matter
        try {
            await p<Stats>((cb) => s.stat(real, cb));
        } catch {
            continue; // not on the host: nothing to check
        }
        const why = unblocked.includes(real) ? null : deniedReason(real);
        if (why) throw new PathRefused(`Refused: ${why}. Agents can’t read files that can hold secrets.`);
    }
}

const kind = (st: Stats) => (st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'link' : st.isFile() ? 'file' : 'other');

export async function statPath(agentId: string, hostId: string, path: string, unblocked?: string[]) {
    const { s, real } = await checked(agentId, hostId, path, unblocked);
    const st = await p<Stats>((cb) => s.stat(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
    return { path: real, type: kind(st), size: st.size, mode: (st.mode & 0o7777).toString(8), modified: new Date(st.mtime * 1000).toISOString(), uid: st.uid, gid: st.gid };
}

export async function listDir(agentId: string, hostId: string, path: string, limit = 1000) {
    const s = await sftp(agentId, hostId);
    const real = await resolve(s, path);
    // Listing names is allowed even in denied folders (names aren't secrets); reading isn't
    const list = await p<any[]>((cb) => s.readdir(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
    const entries = list
        .sort((a, b) => String(a.filename).localeCompare(String(b.filename)))
        .slice(0, limit)
        .map((f) => ({ name: f.filename, type: kind(f.attrs), size: f.attrs.size, modified: new Date(f.attrs.mtime * 1000).toISOString() }));
    return { path: real, entries, more: list.length > limit ? list.length - limit : 0 };
}

export async function readRange(s: SFTPWrapper, real: string, start: number, length: number): Promise<Buffer> {
    const handle = await p<Buffer>((cb) => s.open(real, 'r', cb));
    try {
        const buf = Buffer.alloc(length);
        let got = 0;
        while (got < length) {
            const n = await new Promise<number>((resolve, reject) => s.read(handle, buf, got, length - got, start + got, (err, bytes) => (err ? reject(err) : resolve(bytes))));
            if (!n) break;
            got += n;
        }
        return buf.subarray(0, got);
    } finally {
        s.close(handle, () => {});
    }
}

function text(buf: Buffer, real: string): string {
    if (buf.subarray(0, 8000).includes(0)) throw new PathRefused(`${real} looks like a binary file`);
    return buf.toString('utf8');
}

export async function readFile(agentId: string, hostId: string, path: string, maxBytes: number, unblocked?: string[]) {
    const { s, real } = await checked(agentId, hostId, path, unblocked);
    const st = await p<Stats>((cb) => s.stat(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
    if (!st.isFile()) throw new PathRefused(`${real} is not a regular file`);
    const want = Math.min(Math.max(1, maxBytes || MAX_READ), MAX_READ);
    const buf = await readRange(s, real, 0, Math.min(st.size, want)).catch((e) => Promise.reject(sftpError(e, real)));
    return { path: real, size: st.size, truncated: st.size > want, text: text(buf, real) };
}

/** Last lines of a file, read from its end (no shell involved). */
export async function tailFile(agentId: string, hostId: string, path: string, lines: number, unblocked?: string[]) {
    const { s, real } = await checked(agentId, hostId, path, unblocked);
    const st = await p<Stats>((cb) => s.stat(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
    if (!st.isFile()) throw new PathRefused(`${real} is not a regular file`);
    const want = Math.min(st.size, 512 * 1024);
    const buf = await readRange(s, real, st.size - want, want).catch((e) => Promise.reject(sftpError(e, real)));
    let all = text(buf, real).split('\n');
    if (want < st.size) all = all.slice(1); // first line is probably cut
    if (all.at(-1) === '') all.pop();
    const n = Math.min(Math.max(1, lines || 100), 2000);
    return { path: real, lines: all.slice(-n) };
}

/** Find files by name under a folder: breadth first, depth and count limited, denied folders skipped. */
export async function searchFiles(agentId: string, hostId: string, root: string, name: string, maxDepth = 4, limit = 300) {
    const s = await sftp(agentId, hostId);
    const start = await resolve(s, root);
    const needle = String(name || '').toLowerCase();
    if (!needle) throw new PathRefused('Give part of a file name to look for');
    const found: string[] = [];
    let queue: { dir: string; depth: number }[] = [{ dir: start, depth: 0 }];
    let visited = 0;
    while (queue.length && found.length < limit && visited < 2000) {
        const { dir, depth } = queue.shift()!;
        visited++;
        let list: any[];
        try {
            list = await p<any[]>((cb) => s.readdir(dir, cb));
        } catch {
            continue; // unreadable folder: skipped
        }
        for (const f of list) {
            const full = dir === '/' ? `/${f.filename}` : `${dir}/${f.filename}`;
            if (String(f.filename).toLowerCase().includes(needle)) found.push(full);
            if (found.length >= limit) break;
            if (f.attrs.isDirectory() && depth + 1 < maxDepth && !/^\/(proc|sys|dev|run)(\/|$)/.test(full)) queue.push({ dir: full, depth: depth + 1 });
        }
    }
    return { root: start, matches: found, stoppedEarly: found.length >= limit || queue.length > 0 };
}
