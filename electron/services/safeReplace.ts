import { randomBytes } from 'crypto';
import { execFile } from 'child_process';
import { constants } from 'fs';
import fs from 'fs/promises';
import { unlinkSync } from 'fs';
import path from 'path';
import { delay } from './delay';
import type { Writable } from 'stream';
import type { FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2';
import { call, DENIED, isLink, judge, lookLocal, lookRemote, NO_FILE, type Seen } from './replaceRule';

/**
 * Where a transfer writes. A file that already exists is never written to: the new one goes
 * to a partial file beside it, and takes its place only once all of it has arrived. Where
 * that can't be done, the person is asked before the old file is touched.
 */
export interface Destination {
    writer: Writable;
    /** All bytes are written and the writer is closed: put the new file in place. */
    finish(size: number, signal?: AbortSignal): Promise<void>;
    /** Remove what this transfer created, and nothing else. */
    discard(): Promise<void>;
    /** What became of the file, for the person, when the transfer didn't finish. */
    fate(): string;
    /** The old file is being written over, so stopping leaves it incomplete. */
    direct: boolean;
}

export type Answer = 'yes' | 'no' | 'unanswered';

export interface DestinationOptions {
    /** False when the person wasn't asked about replacing, because no file was there. */
    replace?: boolean;
    /** Ask before writing straight over a file. `why` completes "It can’t do that here:". */
    ask: (why: string, name: string, folder: string) => Promise<Answer>;
    /** The person's cancel. */
    signal?: AbortSignal;
    /** Set once the old file is being emptied, for when the connection dies before there is a Destination. */
    fate?: string;
}

const partialName = () => `.shellleap-${randomBytes(6).toString('hex')}.part`;
export const UNCHANGED = 'The old file was not changed.';
const changed = (name: string) => new Error(`${name} changed while you were being asked. Nothing was written.`);
const changedMeanwhile = (name: string) => new Error(`${name} changed during the transfer, so it was not replaced.`);
const appeared = (name: string) => new Error(`${name} appeared there in the meantime. It was not changed.`);

const WHY = {
    folder: 'you can’t create files in this folder.',
    owner: 'the file belongs to another user or group, and a new file would no longer belong to them.',
    unknown: 'this server doesn’t show enough about the file, such as its type, size or who may read it.',
    acl: 'the file has an access list (ACL), which a new file would lose.',
    mode: 'a new file can’t get the same permissions as the old one.',
    linked: 'the file also has another name (a hard link), and a new file would separate the two.',
    rename: 'this server doesn’t let you rename files.',
    swap: 'the server refused to put a new file in the place of this one.',
};
type Why = keyof typeof WHY;

/** What stands in the way, for the person. */
const refusal = (name: string, seen: Seen) => new Error(isLink(seen.entry) && !seen.file
    ? `${name} is a link, and the file it points to can’t be found. Nothing was changed.`
    : `${name} is not a regular file. Nothing was changed.`);
/** The name in a question: for a link, also the file that would be written. */
const shown = (name: string, file: string) => (name === file ? name : `${name} (a link to ${file})`);

async function askDirect(why: Why, name: string, folder: string, o: DestinationOptions) {
    const answer = await o.ask(WHY[why], name, folder);
    if (answer === 'yes') return;
    throw Object.assign(new Error(answer === 'no'
        ? 'You kept the old file.'
        : `Nobody answered ShellLeap’s question about ${name}, so it was not replaced. ${UNCHANGED} Try again to be asked again.`), { kept: answer === 'no' });
}

/* ------------------------------------------------------------------ */
/* On the server                                                       */
/* ------------------------------------------------------------------ */

const FAILURE = 4, UNSUPPORTED = 8;

/** A bare "Failure" is all most servers say when a disk is full. */
const saveError = (e: any) => (e?.code === FAILURE ? Object.assign(new Error('The server could not save the file. Its disk may be full.'), { cause: e }) : e);

/** What was learned about a connection's server and its folders. */
interface Known {
    renames?: boolean;
    /** Files the server refused to swap, though it can rename others: mounted ones, for example. */
    noSwap: Set<string>;
    listed: Map<string, { at: number; linked: Set<string>; odd: Set<string> }>;
}
const known = new WeakMap<SFTPWrapper, Known>();
const knownFor = (s: SFTPWrapper) => known.get(s) ?? known.set(s, { listed: new Map(), noSwap: new Set() }).get(s)!;

/**
 * SFTP has no link count. The listing servers send along with a folder usually shows it. It can
 * also show that a "file" is a link or a folder after all.
 */
async function fromListing(s: SFTPWrapper, dir: string, name: string): Promise<'linked' | 'unknown' | undefined> {
    const cache = knownFor(s).listed;
    let entry = cache.get(dir);
    if (!entry || Date.now() - entry.at > 30_000) {
        const list = await call<FileEntryWithStats[]>((cb) => s.readdir(dir, cb as any)).catch(() => []); // not listable: nothing to go by
        const named = (is: (longname: string) => boolean) => new Set(list.filter((f) => is(f.longname ?? '')).map((f) => f.filename));
        entry = { at: Date.now(), linked: named((x) => Number(/^-\S{9}\S?\s+(\d+)\s/.exec(x)?.[1] ?? 1) > 1), odd: named((x) => /^[ld][-r][-w]/.test(x)) };
        cache.set(dir, entry);
    }
    return entry.linked.has(name) ? 'linked' : entry.odd.has(name) ? 'unknown' : undefined;
}

/** Once per connection: can files be renamed at all? Object storage behind SFTP often can't. */
async function canRename(s: SFTPWrapper, dir: string): Promise<boolean> {
    const k = knownFor(s);
    if (k.renames !== undefined) return k.renames;
    const a = path.posix.join(dir, partialName()), b = path.posix.join(dir, partialName());
    const handle = await call<Buffer>((cb) => s.open(a, 'wx', { mode: 0o600 }, cb as any));
    await call((cb) => s.close(handle, cb)).catch(() => {}); // the rename below tells
    k.renames = await call((cb) => s.rename(a, b, cb)).then(() => true, () => false);
    await call((cb) => s.unlink(k.renames ? b : a, cb)).catch((e) => console.warn('[SFTP] Could not remove a test file:', e?.message));
    return k.renames;
}

export async function openRemote(s: SFTPWrapper, target: string, o: DestinationOptions): Promise<Destination> {
    const name = path.posix.basename(target);
    /** `closedWell` throws if closing the file failed, which is where some servers report a full disk. */
    const writeTo = (handle: Buffer) => {
        const writer = s.createWriteStream('', { handle } as any) as unknown as Writable;
        let failed: Error | undefined;
        writer.on('error', (e) => { failed ??= e; });
        return { writer, closedWell: () => { if (failed) throw saveError(failed); } };
    };

    /** Object storage ignores a file without any bytes: the old one stays, or there is none. */
    const emptySaved = async (at: string, expected: number) => {
        if (expected === 0 && (await lookRemote(s, at)).file?.size !== 0) throw new Error('This server doesn’t save empty files. Nothing was changed.');
    };

    const seen = await lookRemote(s, target);
    const decision = judge(seen);
    if (decision === 'new') {
        // Nothing to lose: straight to its name, and only if the name is still free
        const handle = await call<Buffer>((cb) => s.open(target, 'wx', { mode: 0o666 }, cb as any)).catch(async (e) => {
            throw (await lookRemote(s, target).catch(() => null))?.entry ? appeared(name) : saveError(e);
        });
        let left = true;
        const { writer, closedWell } = writeTo(handle);
        return {
            writer,
            finish: async (expected) => { closedWell(); left = expected > 0; await emptySaved(target, expected); left = false; },
            discard: async () => { await call((cb) => s.unlink(target, cb)); left = false; },
            fate: () => (left ? `An incomplete ${name} may be left on the server.` : ''),
            direct: false,
        };
    }
    const old = seen.file;
    if (!old) throw refusal(name, seen);
    if (o.replace === false) throw appeared(name);
    if (decision === 'refuse') throw refusal(name, seen);
    // Through a link: the link stays, the file it points to is replaced
    const real = seen.real ?? target;
    const dir = path.posix.dirname(real);
    const mode = old.mode! & 0o777; // never carries setuid or setgid over to new content. Always known where it is used
    const unchanged = async () => ['replace', 'ask'].includes(judge(await lookRemote(s, target), seen));

    const direct = async (why: Why): Promise<Destination> => {
        await askDirect(why, shown(name, path.posix.basename(real)), dir, o);
        // The question can stay open for minutes: what is there now must be what the person was asked about
        if (!(await unchanged())) throw changed(name);
        o.signal?.throwIfAborted();
        o.fate = `${name} on the server may now be incomplete.`;
        const handle = await call<Buffer>((cb) => s.open(real, 'w', cb as any)).catch((e) => {
            if (typeof e?.code === 'number') o.fate = undefined; // the server refused
            throw e?.code === DENIED ? new Error(`Permission denied. ${UNCHANGED}`) : e;
        });
        let done = false;
        const { writer, closedWell } = writeTo(handle);
        return { writer, finish: async (expected) => { closedWell(); done = true; await emptySaved(real, expected); }, discard: async () => {}, fate: () => (done ? '' : `${name} on the server may now be incomplete.`), direct: true };
    };

    // It may be private, a link or even a folder. Writing over it keeps permissions, goes through a link, and fails on a folder
    if (decision === 'ask') return direct('unknown');
    if (knownFor(s).noSwap.has(real)) return direct('swap');
    const listed = await fromListing(s, dir, path.posix.basename(real));
    if (listed) return direct(listed);

    const part = path.posix.join(dir, partialName());
    let handle: Buffer;
    try {
        if (!(await canRename(s, dir))) return await direct('rename');
        handle = await call<Buffer>((cb) => s.open(part, 'wx', { mode: 0o600 }, cb as any));
    } catch (e: any) {
        // Root's file, writable by root only: no use asking
        if (e?.code === DENIED && old.uid === 0 && !(mode & 0o022)) throw new Error(`Permission denied. ${UNCHANGED}`);
        // The kernel's own folders, such as /proc, say "no such file" for any new name
        if ([DENIED, UNSUPPORTED, NO_FILE].includes(e?.code)) return direct('folder');
        const err = saveError(e);
        throw err === e ? e : new Error(`${err.message} ${UNCHANGED}`);
    }
    let left = true;
    let swapping = '';
    let stale = false;
    const discard = async () => {
        if (!left || swapping) return;
        await call((cb) => s.unlink(part, cb));
        left = false;
    };
    const giveUp = async () => {
        await call((cb) => s.close(handle, cb)).catch(() => {}); // the unlink matters
        await discard().catch((e) => console.warn('[SFTP] Could not remove a partial file:', e?.message));
    };

    // Everything that could go wrong with owner and permissions is settled while the partial file is empty
    let why: Why | undefined;
    try {
        // Sent together, to save a round trip
        const setMode = call((cb) => s.chmod(part, mode, cb)).then(() => true, () => false);
        const mine = await call<Stats>((cb) => s.stat(part, cb as any));
        const moded = await setMode;
        if (mine.uid === old.uid && mine.uid !== 0 && !(mode & 0o200)) throw new Error(`Permission denied: ${name} is read-only. ${UNCHANGED}`);
        const owned = (mine.uid === old.uid && mine.gid === old.gid) || (await call((cb) => s.chown(part, old.uid!, old.gid!, cb)).then(() => true, () => false));
        why = !owned ? 'owner' : !moded ? 'mode' : undefined;
    } catch (e) {
        await giveUp();
        throw e;
    }
    if (why) {
        await giveUp();
        return direct(why);
    }

    const { writer, closedWell } = writeTo(handle);
    return {
        writer,
        discard,
        direct: false,
        fate: () => swapping || (stale ? (left ? `A partial file may be left beside it: ${part}` : '') : left ? `${UNCHANGED} A partial file may be left beside it: ${part}` : UNCHANGED),
        finish: async (expected, signal) => {
            closedWell();
            const got = (await call<Stats>((cb) => s.stat(part, cb as any))).size;
            if (got !== undefined && got !== expected) throw new Error(`Only ${got} of ${expected} bytes were saved. The server’s disk may be full.`);
            signal?.throwIfAborted();
            /** Transfers can take hours. Someone may have made the old file private, saved it, or put a folder there. */
            const stillThere = async () => {
                const still = await unchanged().catch((e) => {
                    if (typeof e?.code === 'number') swapping = ''; // the server answered: nothing was replaced
                    throw e;
                });
                if (still) return;
                stale = true;
                swapping = '';
                throw changedMeanwhile(name);
            };
            await stillThere();
            signal?.throwIfAborted();
            const over = (from: string, to: string) => call((cb) => s.ext_openssh_rename(from, to, cb)).catch(() => call((cb) => s.rename(from, to, cb)));
            // From here a lost connection can't tell which of the two is there, but it is a whole one
            swapping = `${name} on the server is complete: either the old file or the new one.`;
            try {
                await over(part, real);
            } catch (first: any) {
                if (typeof first?.code !== 'number') throw first; // no answer from the server: don't guess
                await stillThere();
                // No replacing rename: set the old file aside first, and put it back if that fails
                const aside = path.posix.join(dir, partialName().replace('.part', '.old'));
                swapping = `${name} may be missing on the server now. The old file is then named ${aside} and the new one ${part}; both are whole.`;
                const moved = await call((cb) => s.rename(real, aside, cb)).then(() => true, (e) => {
                    if (typeof e?.code !== 'number') throw e; // no answer: it may have moved
                    return false;
                });
                try {
                    if (!moved) throw first;
                    await call((cb) => s.rename(part, real, cb));
                } catch (e) {
                    const back = !moved || (await call((cb) => s.rename(aside, real, cb)).then(() => true, () => false));
                    if (back) {
                        swapping = '';
                        knownFor(s).noSwap.add(real);
                        throw new Error('The server refused to put the new file in place of the old one. Try again, and ShellLeap asks whether to replace it another way.');
                    }
                    throw e;
                }
                swapping = `${name} was replaced. The old file may still be there as ${aside}.`;
                await call((cb) => s.unlink(aside, cb)).catch((e) => console.warn('[SFTP] Could not remove the old file set aside:', aside, e?.message));
            }
            left = false;
        },
    };
}

/** Write errors from the server, worded for the person. */
export const remoteWriteError = saveError;

/* ------------------------------------------------------------------ */
/* On this computer                                                    */
/* ------------------------------------------------------------------ */

/** On Windows, virus scanners and the indexer often hold a new file for a moment. */
async function swapLocal(from: string, to: string, name: string) {
    for (let tries = 1; ; tries++) {
        try {
            return await fs.rename(from, to);
        } catch (e: any) {
            if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e;
            if (tries === 15) throw new Error(`Windows would not replace ${name}. It may be open in another program: close it there and try again.`);
            await delay(200);
        }
    }
}

/** Files that running downloads created, removed if ShellLeap quits in the middle. */
const unfinished = new Set<string>();
export function removeUnfinishedDownloads() {
    for (const f of unfinished) {
        try { unlinkSync(f); } catch { /* already gone */ }
    }
    unfinished.clear();
}

const localError = (e: any) => (e?.code === 'ENOSPC' || e?.code === 'EDQUOT' ? new Error('There is no space left on this computer’s disk.') : e);
export const localWriteError = localError;

/** Node can't read access lists, but `ls` marks files that have one with a plus sign. Windows gives new files the folder's. */
const hasAccessList = (file: string) => new Promise<boolean>((res) => {
    if (process.platform === 'win32') return res(false);
    execFile('ls', ['-ld', '--', file], { timeout: 3000 }, (_e, out) => res(/^\S{10}\+/.test(String(out)))); // no `ls`: nothing to go by
});

export async function openLocal(target: string, o: DestinationOptions): Promise<Destination> {
    const name = path.basename(target);
    /** Remove a file this transfer created. */
    const remove = async (file: string) => {
        await fs.unlink(file).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
        unfinished.delete(file);
    };

    const seen = await lookLocal(target);
    const decision = judge(seen);
    if (decision === 'new') {
        const fh = await fs.open(target, 'wx').catch((e) => { throw e?.code === 'EEXIST' ? appeared(name) : localError(e); });
        unfinished.add(target);
        return {
            writer: fh.createWriteStream(),
            finish: async () => { unfinished.delete(target); },
            discard: () => remove(target),
            fate: () => (unfinished.has(target) ? `An incomplete ${name} may be left on this computer.` : ''),
            direct: false,
        };
    }
    const old = seen.file, real = seen.real;
    if (!old || !real) throw refusal(name, seen);
    if (o.replace === false) throw appeared(name);
    if (decision === 'refuse') throw refusal(name, seen);
    const unchanged = async () => ['replace', 'ask'].includes(judge(await lookLocal(target), seen));
    await fs.access(real, constants.W_OK).catch(() => { throw new Error(`Permission denied: ${name} is read-only. ${UNCHANGED}`); });
    const dir = path.dirname(real);

    const direct = async (why: Why): Promise<Destination> => {
        await askDirect(why, shown(name, path.basename(real)), dir, o);
        if (!(await unchanged())) throw changed(name);
        o.signal?.throwIfAborted();
        const fh = await fs.open(real, 'w');
        let done = false;
        return { writer: fh.createWriteStream(), finish: async () => { done = true; }, discard: async () => {}, fate: () => (done ? '' : `${name} on this computer is now incomplete.`), direct: true };
    };
    if (decision === 'ask') return direct('unknown');
    if (old.nlink! > 1) return direct('linked');
    if (await hasAccessList(real)) return direct('acl');

    const part = path.join(dir, partialName());
    let fh: fs.FileHandle;
    try {
        fh = await fs.open(part, 'wx', 0o600);
    } catch (e: any) {
        if (['EACCES', 'EPERM', 'EROFS'].includes(e?.code)) return direct('folder');
        const err = localError(e);
        throw err === e ? e : new Error(`${err.message} ${UNCHANGED}`);
    }
    unfinished.add(part);
    if (process.platform !== 'win32') {
        const mine = await fh.stat();
        const owned = (mine.uid === old.uid && mine.gid === old.gid) || (await fh.chown(old.uid!, old.gid!).then(() => true, () => false));
        const why: Why | null = !owned ? 'owner' : (await fh.chmod(old.mode! & 0o777).then(() => true, () => false)) ? null : 'mode';
        if (why) {
            await fh.close();
            await remove(part);
            return direct(why);
        }
    }
    let stale = false;
    return {
        writer: fh.createWriteStream(),
        discard: () => remove(part),
        direct: false,
        fate: () => (stale && !unfinished.has(part) ? '' : unfinished.has(part) ? `${UNCHANGED} A partial file may be left beside it: ${part}` : UNCHANGED),
        finish: async (size, signal) => {
            const st = await fs.stat(part);
            if (st.size !== size) throw new Error(`Only ${st.size} of ${size} bytes were saved.`);
            if (!(await unchanged())) {
                stale = true;
                throw changedMeanwhile(name);
            }
            signal?.throwIfAborted();
            await swapLocal(part, real, name);
            unfinished.delete(part);
        },
    };
}
