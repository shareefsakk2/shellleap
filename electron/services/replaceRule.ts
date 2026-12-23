import type { FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2';
import fs from 'fs/promises';
import path from 'path';

/**
 * The one rule about writing to a name that may be taken. Uploads, downloads, Edit remote, AI
 * edits and the agents' tools all look with `lookRemote` or `lookLocal` and ask `judge`: before
 * they write, and again right before the new file takes the old one's place.
 */

/** What was said about a file. Servers may leave out any of it. */
export interface Attrs { mode?: number; size?: number; mtime?: number; uid?: number; gid?: number; ino?: number; nlink?: number }

/** One look at a name. */
export interface Seen {
    /** What has this name; null when nothing does. */
    entry: Attrs | null;
    /** The file it leads to, which is the entry itself unless that is a link; null when a link leads nowhere. */
    file: Attrs | null;
    /** Where that file is; undefined when the server doesn't say. */
    real?: string;
    /** The name leads to another one. */
    leads: boolean;
}

export type Decision = 'new' | 'replace' | 'ask' | 'refuse';

const TYPE = 0o170000, REGULAR = 0o100000, LINK = 0o120000;
const typeOf = (a: Attrs) => (a.mode ?? 0) & TYPE;
export const isLink = (a: Attrs | null) => !!a && typeOf(a) === LINK;

const FIELDS = ['mode', 'size', 'mtime', 'uid', 'gid', 'ino', 'nlink'] as const;
const same = (a: Attrs | null, b: Attrs | null) => (a && b ? FIELDS.every((f) => Object.is(a[f], b[f])) : a === b);

/**
 * - `new`: nothing has this name.
 * - `replace`: a regular file, about which everything needed is known. The new one may take its place (at `real`).
 * - `ask`: something is missing or doesn't fit together. Only the person can allow writing straight over it.
 * - `refuse`: not a file, a link that leads nowhere, or not what it was at the look `before`.
 */
export function judge(now: Seen, before?: Seen): Decision {
    if (before && !(now.real === before.real && now.leads === before.leads && same(now.entry, before.entry) && same(now.file, before.file))) return 'refuse';
    if (!now.entry) return 'new';
    const f = now.file;
    if (!f || (typeOf(f) && typeOf(f) !== REGULAR)) return 'refuse';
    // Where it is must be known, and a name that leads elsewhere must also have been called a link
    if (now.real === undefined || now.leads !== isLink(now.entry)) return 'ask';
    // No type, no permissions at all, or no sensible size
    if (!typeOf(f) || !(f.mode! & 0o777) || !(Number.isFinite(f.size) && f.size! >= 0)) return 'ask';
    return 'replace';
}

const NOTHING = (at: string): Seen => ({ entry: null, file: null, real: at, leads: false });

type Reply<T> = (err: any, value?: T) => void;
export const call = <T = void>(run: (cb: Reply<T>) => void) => new Promise<T>((res, rej) => run((e, v) => (e ? rej(e) : res(v as T))));
export const NO_FILE = 2, DENIED = 3;
const attrs = (st: Stats): Attrs => ({ mode: st.mode, size: st.size, mtime: st.mtime, uid: st.uid, gid: st.gid });

async function lstat(s: SFTPWrapper, at: string): Promise<Attrs | null> {
    const listed = async () => (await call<FileEntryWithStats[]>((cb) => s.readdir(path.posix.dirname(at), cb as any))).some((f) => f.filename === path.posix.basename(at));
    let st: Attrs;
    try {
        st = attrs(await call<Stats>((cb) => s.lstat(at, cb as any)));
    } catch (e: any) {
        if (e?.code === NO_FILE) return null;
        // Some servers only say "Failure" for a name that isn't there
        if (typeof e?.code === 'number' && e.code !== DENIED && !(await listed().catch(() => true))) return null;
        throw e;
    }
    // Object storage calls a name that isn't there a folder without permissions: go by the folder's listing
    if (st.mode === 0o040000 && !(await listed())) return null;
    return st;
}

/** Capitals and accents may be stored differently: that is the same name. */
const sameName = (a: string, b: string) => a.normalize().toLowerCase() === b.normalize().toLowerCase();

export async function lookRemote(s: SFTPWrapper, at: string): Promise<Seen> {
    const resolve = (x: string) => call<string>((cb) => s.realpath(x, cb as any)).catch(() => undefined);
    // Sent together, to save round trips
    const [entry, to, dir] = await Promise.all([lstat(s, at), resolve(at), resolve(path.posix.dirname(at))]);
    if (!entry) return NOTHING(at);
    const own = dir && path.posix.join(dir, path.posix.basename(at));
    if (to && own && !(isLink(entry) ? to === own : sameName(to, own))) return { entry, file: await lstat(s, to), real: to, leads: true };
    if (!isLink(entry)) return { entry, file: entry, real: to && dir ? at : undefined, leads: false };
    // A link, but this server doesn't say where to: at least see what is there
    const file = await call<Stats>((cb) => s.stat(at, cb as any)).then(attrs, (e) => {
        if (e?.code === NO_FILE) return null;
        throw e;
    });
    return { entry, file, real: undefined, leads: true };
}

export async function lookLocal(at: string): Promise<Seen> {
    const look = (x: string) => fs.lstat(x).then((st): Attrs => ({ mode: st.mode, size: st.size, mtime: st.mtimeMs, uid: st.uid, gid: st.gid, ino: st.ino, nlink: st.nlink }), (e) => {
        if (e?.code === 'ENOENT') return null;
        throw e;
    });
    const entry = await look(at);
    if (!entry) return NOTHING(at);
    if (!isLink(entry)) return { entry, file: entry, real: at, leads: false };
    const real = await fs.realpath(at).catch(() => undefined);
    return { entry, file: real ? await look(real) : null, real, leads: true };
}
