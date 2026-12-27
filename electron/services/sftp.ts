import { onVaultLock, onVaultUnlock, isVaultUnlocked, noteSessionActivity } from './storage';
import { ipcMain } from 'electron';
import Client from 'ssh2-sftp-client';
import { Client as SSHClient, type SFTPWrapper } from 'ssh2';
import { Target, timingFrom, openChain, hopConfig, attachKeyboard, Deadline, describeError, ConnectContext } from './connect';
import { promptsFor, cancelPrompts } from './prompts';
import { delay } from './delay';
import { choose, notice } from './agents/approvals';
import { decideSave, stamp, type OnServer } from './saveDecision';
import { openLocal, openRemote, localWriteError, remoteWriteError, UNCHANGED, type Destination, type DestinationOptions } from './safeReplace';
import { readdir, readFile, stat, mkdir, writeFile } from 'fs/promises';
import { createReadStream } from 'fs';
import { Transform, Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { join } from 'path';
import { homedir } from 'os';
import { createHash, randomUUID } from 'crypto';

/**
 * One live SFTP connection. `alive` flips to false the moment the transport drops,
 * so a dead client is never handed back to the renderer.
 */
interface SftpSession {
    sftp: Client;
    /** Jump-host connections, outermost first. */
    jumps: SSHClient[];
    alive: boolean;
    /** Settles when the session is torn down, so operations stuck on a dead link can give up. */
    lost: Promise<void>;
    markLost: () => void;
    /** Where it connected: AI requests are judged by this, not by what the window says. */
    target?: { address: string; port: number; username: string };
    /** The same with its jump hosts: one private address can be two machines. */
    route?: string;
    /** "Edit remote" openings, by watcher key: two of the same file run one after the other. */
    openings: Map<string, Promise<unknown>>;
    /** Folders where the person allowed writing straight over files, until this session ends. */
    directFolders: Set<string>;
    /** Batches in which the person kept an old file, or didn't answer. */
    keptBatches: Map<string, 'no' | 'unanswered'>;
}

/** ssh2-sftp-client internals its typings leave out: the ssh2 client, and the SFTP channel (cleared once it closes). */
type ClientInternals = { client?: SSHClient; sftp?: SFTPWrapper | null };
const internals = (c: Client) => c as unknown as ClientInternals;

function newSession(sftp: Client, jumps: SSHClient[]): SftpSession {
    let markLost = () => {};
    const lost = new Promise<void>((resolve) => { markLost = resolve; });
    return { sftp, jumps, alive: false, lost, markLost, openings: new Map(), directFolders: new Set(), keptBatches: new Map() };
}

const sftpSessions = new Map<string, SftpSession>();
/** Connects still in progress, so a double click or remount joins the same attempt. */
const pendingConnects = new Map<string, Promise<any>>();
/** Bumped by every disconnect: a connect that finishes after one is thrown away. */
const connectGeneration = new Map<string, number>();
/** How often an opened copy is looked at, besides the system's own news of changes. */
const LOOK_AGAIN_MS = 500;
/** "Edit remote" file watchers, keyed `${id}:` and a hash of the server and the path. */
const watchers = new Map<string, {
    close: () => void;
    /** ShellLeap was locked, which ended the connection. */
    locked: () => void;
    /** The tab is connected again: send what was saved since the lock. */
    connected: () => void;
    /** Saved since the lock, and not sent yet. */
    waiting: () => boolean;
    /** Disconnected or closed: from now on nothing is sent, only told. */
    ended: () => void;
    unlocked: () => void;
    /** For the question before that; null once it has ended. */
    file: () => { name: string; unsent: boolean } | null;
}>();

/**
 * What to say before a tab is closed or disconnected, or ShellLeap quits, about the files opened
 * there with "Edit remote" (without `ids`, in every tab). Empty when there are none. ShellLeap
 * can't see whether an editor is still open, so this doesn't say that it is.
 */
export function aboutOpenFiles(ids?: string[]): string {
    const files = [...watchers].flatMap(([key, w]) => (!ids || ids.some((id) => key.startsWith(`${id}:`)) ? w.file() ?? [] : []));
    if (!files.length) return '';
    const names = [...new Set(files.map((f) => oneLine(f.name, 40)))];
    const last = names.length > 4 ? `${names.length - 3} more` : names.at(-1);
    const listed = names.length > 1 ? `${names.slice(0, names.length > 4 ? 3 : -1).join(', ')} and ${last}` : last;
    const one = names.length === 1;
    // No names on the unlock screen
    const what = isVaultUnlocked() ? listed : one ? 'a file' : `${files.length} files`;
    const unsent = files.some((f) => f.unsent) ? `${one ? 'It has' : 'There are'} edits that are not uploaded yet. ` : '';
    return `You opened ${what} with “Edit remote”. ${unsent}If ${one ? 'it is' : 'they are'} still open in an editor, what you save there afterwards stays on this computer and doesn’t reach the server.`;
}

/** Without the file's name: ShellLeap may be locked again while this is on the screen. */
let allSent = new AbortController(); // closes the message
const tellWaiting = () => notice(
    'Your edits are not uploaded yet',
    'You saved a file that you opened with “Edit remote”, but its tab has not been connected since ShellLeap was locked. The edits are on this computer.\n\nShellLeap sends them when that tab is connected again. Open the tab and wait until it says “Synced”. If you disconnect the tab, or close it or ShellLeap before that, they are not sent.',
    (allSent = new AbortController()).signal
);

/** Windows that name a file or a server's folder, closed at a lock: nothing of them stays over the unlock screen. */
const naming = new Set<AbortController>();
/** Between a lock and the unlock. A save that outlives Disconnect can still get to a question then. */
let sinceLock = false;
/** Closes such a window at a lock, and when the connection ends. Call `done` once it was answered. */
function namingWindow(lost?: Promise<unknown>) {
    const ctl = new AbortController();
    naming.add(ctl);
    void lost?.then(() => ctl.abort());
    if (sinceLock) ctl.abort();
    return { ctl, done: () => naming.delete(ctl) };
}

/** Messages that name a file, until they were read. One that a lock closes comes again after the unlock. */
const untold = new Set<() => void>();
function noticeNaming(message: string, detail: string) {
    const show = () => {
        const { ctl, done } = namingWindow();
        if (!isVaultUnlocked()) ctl.abort();
        void notice(message, detail, ctl.signal).then((read) => {
            done();
            if (read) untold.delete(show);
        });
    };
    untold.add(show);
    show();
}

/** The local copy of a file opened with "Edit remote". Remembered after Disconnect, so opening the file again can't lose edits. */
interface EditedCopy {
    /** The version of the copy that is also on the server; null while that isn't certain. */
    sent: string | null;
    /** The file on the server when it was last read, or written in full, from here. */
    onServer?: OnServer;
    /** What was in it then, as a hash; undefined for a large file. */
    content?: string;
    /** The last save in `lastSave` that it already had then. */
    seen?: object;
    /** A save is waiting, or on its way. */
    busy: boolean;
    /** Settles when the save that is being sent now is over, also one that outlived its connection. */
    sending?: Promise<void>;
}
const editedCopies = new Map<string, EditedCopy>();
/** The last save on its way to each file on the server, whichever tab it is from. */
const sendingTo = new Map<string, Promise<void>>();
/** Marks the last save to each file on the server, from any tab: a new mark when it starts, and when it has arrived. */
const lastSave = new Map<string, object>();

/**
 * Size and time can stay the same when a file changes, so up to this size the contents are compared too.
 * That reads the file again before every save: larger files would make a save on a distant server much slower.
 */
const COMPARE_UP_TO = 128 * 1024;
const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const localContent = async (p: string) => ((await stat(p)).size > COMPARE_UP_TO ? undefined : hashOf(await readFile(p)));
/** The contents of a file on the server, as a hash; null if it can't be read, or has grown larger than that. */
async function contentOnServer(session: SftpSession, remotePath: string): Promise<string | null> {
    const reader = session.sftp.createReadStream(remotePath, { end: COMPARE_UP_TO }), chunks: Buffer[] = [];
    reader.on('error', () => {}); // also one that comes after it was given up
    const read = (async () => { for await (const c of reader) chunks.push(c as Buffer); return true; })().catch(() => false);
    const whole = await Promise.race([read, session.lost.then(() => false), delay(15_000).then(() => false)]);
    reader.destroy();
    const data = Buffer.concat(chunks);
    return !whole || data.length > COMPARE_UP_TO ? null : hashOf(data);
}

/** Size and time of a file on the server, to notice when something else changes it. */
const stampOf = (session: SftpSession, remotePath: string): Promise<OnServer> => Promise.race([
    session.sftp.stat(remotePath).then((s): OnServer => stamp(s.size, s.modifyTime), (e: any): OnServer => (e?.code === 'ENOENT' || e?.code === 2 ? 'gone' : undefined)),
    session.lost.then(() => undefined),
]);

/** The machine a session reaches: every hop, the server itself first. */
function routeOf(target: Target): string {
    const hops: unknown[] = [];
    for (let t: Target | undefined = target; t; t = t.jumpHost) hops.push([String(t.host ?? ''), Number(t.port) || 22, String(t.username ?? '')]);
    return JSON.stringify(hops);
}

/**
 * Close an sftp client without ever hanging: a polite end first, then the socket is
 * destroyed if the server does not answer (a half-dead link never sends 'close').
 */
async function closeClient(sftp?: Client) {
    if (!sftp) return;
    try {
        await Promise.race([sftp.end(), delay(3000)]);
    } catch { /* already closed */ }
    try { internals(sftp).client?.destroy(); } catch { /* already gone */ }
}

function endJumps(jumps: SSHClient[]) {
    [...jumps].reverse().forEach((j) => { try { j.end(); } catch { /* already closed */ } });
}

/** End a session's connections and forget it. Safe to call more than once. */
async function teardown(id: string, session: SftpSession) {
    session.alive = false;
    session.markLost();
    if (sftpSessions.get(id) === session) {
        // "Edit remote" keeps watching: a save during a dropped connection must be reported, not lost in silence
        sftpSessions.delete(id);
    }
    await closeClient(session.sftp);
    endJumps(session.jumps);
}

/** The session for `id`, or null when there is none or its connection has died. */
function liveSession(id: string): SftpSession | null {
    const session = sftpSessions.get(id);
    if (!session) return null;
    // ssh2-sftp-client clears `.sftp` once the channel is gone
    if (!session.alive || !internals(session.sftp).sftp) {
        void teardown(id, session);
        return null;
    }
    return session;
}

const NO_SESSION = { success: false, error: 'Not connected', disconnected: true };

/**
 * Run an operation on a live session. If it fails because the link died underneath it,
 * the renderer gets `disconnected: true` instead of a misleading file error.
 */
async function withSession(id: string, op: (session: SftpSession) => Promise<any>) {
    const session = liveSession(id);
    if (!session) return NO_SESSION;
    const running = op(session);
    // If the link dies mid-operation the library may never settle the call
    running.catch(() => {}); /* handled by the race below; this only stops an unhandled rejection */
    try {
        return await Promise.race([
            running,
            session.lost.then(() => { throw new Error('Connection lost'); }),
        ]);
    } catch (err: any) {
        if (!liveSession(id)) return { ...NO_SESSION, error: 'Connection lost' };
        return { success: false, error: friendlyError(err) };
    }
}

const friendlyError = (err: any) => describeError(err);

/** withSession for a transfer: when the link dies, wait for its clean-up and say what became of the file. */
async function transferOn(id: string, op: (session: SftpSession) => Promise<any>) {
    let work: Promise<any> | undefined;
    const result = await withSession(id, (session) => (work = op(session)));
    if (!result.disconnected || !work) return result;
    const failed = await Promise.race([work.then(() => undefined, (e) => e), delay(3000)]);
    return failed?.fate ? { ...result, error: `${result.error}. ${failed.fate}` } : result;
}

/**
 * For the AI gateway: read a remote text file from an open SFTP tab. The path is
 * resolved to its real path first, so the denied-file check can't be bypassed by a link.
 */
/** The login an SFTP session connected to, if it's open. */
export function sftpTarget(id: string): { address: string; port: number; username: string } | undefined {
    const s = sftpSessions.get(id);
    return s?.alive ? s.target : undefined;
}

export async function readRemoteText(id: string, remotePath: string, maxBytes: number, check: (realPath: string) => string | null) {
    const session = liveSession(id);
    if (!session) throw new Error('This SFTP tab is not connected');
    const real = await session.sftp.realPath(remotePath);
    const denied = check(real);
    if (denied) throw new Error(denied);
    const st: any = await session.sftp.stat(real);
    if (!st.isFile) throw new Error('Not a file');
    if (st.size > maxBytes) throw new Error(`The file is larger than ${Math.round(maxBytes / 1024)} KB`);
    const buf = (await session.sftp.get(real)) as Buffer;
    if (buf.includes(0)) throw new Error('This looks like a binary file');
    return { realPath: real, text: buf.toString('utf8'), size: st.size, modifyTime: st.modifyTime };
}

/** Write text back to a remote file, refusing if it changed since it was read. */
export async function writeRemoteText(id: string, realPath: string, text: string, expectedModifyTime?: number) {
    const session = liveSession(id);
    if (!session) throw new Error('This SFTP tab is not connected');
    if (expectedModifyTime !== undefined) {
        const st: any = await session.sftp.stat(realPath);
        if (st.modifyTime !== expectedModifyTime) throw new Error('The file changed on the server since it was read. Open it again.');
    }
    await putWhole(session, () => Readable.from(pieces(Buffer.from(text, 'utf8')), { objectMode: false }), realPath);
}

/* ------------------------------------------------------------------ */
/* Transfers: cancellable by id                                        */
/* ------------------------------------------------------------------ */

interface Transfer {
    id: string;
    /** The SFTP session it runs on. */
    sessionId: string;
    /** Settles when it has ended and cleaned up after itself. */
    ended: Promise<void>;
    end: () => void;
    signal: AbortSignal;
    cancel: () => void;
    /** Set for a save, which closing the tab doesn't cancel: the connection it needs. */
    saves?: SftpSession;
    /** Bytes of that save handed to the connection so far. */
    moved?: number;
}

/** Running uploads and downloads, by transferId. */
const transfers = new Map<string, Transfer>();
const CANCELLED = { success: false, cancelled: true, error: 'Cancelled' };
/**
 * Read size for transfers. ssh2 issues one request per chunk and waits for it, so
 * small chunks are slow (64 KB: ~2 MB/s on localhost; 2 MB: ~20 MB/s).
 */
const CHUNK = 2 * 1024 * 1024;
/** Progress events per transfer are spaced at least this far apart (ms). */
const PROGRESS_INTERVAL = 120;
/** A save after Disconnect that doesn't move for this many seconds is given up. Longer than a question stays open. */
const STALLED_S = 180;

function beginTransfer(sessionId: string, transferId?: string): Transfer {
    const controller = new AbortController();
    let end = () => {};
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const transfer: Transfer = {
        id: transferId || randomUUID(),
        sessionId,
        ended,
        end,
        signal: controller.signal,
        cancel: () => controller.abort(),
    };
    transfers.set(transfer.id, transfer);
    return transfer;
}

function endTransfer(transfer: Transfer) {
    transfer.end();
    if (transfers.get(transfer.id) === transfer) transfers.delete(transfer.id);
}

/**
 * Resolves once a stream has released its file (or after `ms`, for one that never will).
 * ssh2's streams skip the 'close' event when destroyed with an error but still set
 * `isClosed` once the remote handle is closed, so check both.
 */
function closed(stream: Readable | Writable, ms = 5000) {
    const done = () => ('isClosed' in stream && stream.isClosed === true) || stream.closed === true;
    return new Promise<void>((resolve) => {
        if (done()) return resolve();
        const started = Date.now();
        const poll = setInterval(() => {
            if (done() || Date.now() - started > ms) finish();
        }, 25);
        const finish = () => {
            clearInterval(poll);
            stream.off('close', finish);
            resolve();
        };
        stream.once('close', finish);
    });
}

/** Files of one drop or menu click, so that a "no" counts for the rest of them. */
interface Batch { id: string; size: number }
/** Text from a server or a file name, on one line and short enough to keep the buttons on the screen. */
const oneLine = (s: string, max: number) => {
    const t = s.replace(/\s+/g, ' ');
    return t.length <= max ? t : `${t.slice(0, max / 2)}…${t.slice(-max / 2)}`;
};

/** Asks before a file is written over without the safety of a partial file. */
function askDirect(session: SftpSession, remote: boolean, signal?: AbortSignal, batch?: Batch): DestinationOptions['ask'] {
    return async (why, name, folder) => {
        const key = `${remote ? 'server' : 'local'}:${folder}`;
        if (session.directFolders.has(key)) return 'yes';
        const before = batch && session.keptBatches.get(batch.id);
        if (before) return before;
        const { ctl, done } = namingWindow(session.lost);
        const stop = () => ctl.abort();
        if (signal?.aborted) stop();
        signal?.addEventListener('abort', stop);
        try {
            const answer = await choose({
                title: 'Replace file',
                message: `Replace ${oneLine(name, 80)} without a safety copy?`,
                detail: [
                    `In ${oneLine(folder, 160)} on ${remote ? 'the server' : 'this computer'}`,
                    `Normally ShellLeap keeps the old file until the new one has arrived in full. It can’t do that here: ${why}`,
                    'If the transfer stops halfway, the old file is lost and the new one is incomplete.',
                    ...(batch && batch.size > 1 ? ['If you keep the old file, the other files of this transfer that need this question are kept too.'] : []),
                ].join('\n\n'),
                buttons: ['Keep the old file', 'Replace it anyway', 'Replace files in this folder until I disconnect'],
                signal: ctl.signal,
            });
            if (answer > 0) {
                if (answer === 2) session.directFolders.add(key);
                return 'yes';
            }
            const kept = answer === 0 ? 'no' : 'unanswered';
            if (batch && !ctl.signal.aborted) session.keptBatches.set(batch.id, kept);
            return kept;
        } finally {
            done();
            signal?.removeEventListener('abort', stop);
        }
    };
}

/** Open a destination on the server. Once the connection is lost, nothing would answer any more. */
async function openOn(session: SftpSession, target: string, o: DestinationOptions): Promise<Destination> {
    const raw = internals(session.sftp).sftp;
    if (!raw) throw new Error('Not connected, changes not uploaded');
    const opening = openRemote(raw, target, o);
    opening.catch(() => {}); // awaited below; may fail later, or never settle, when the link dies first
    try {
        return await Promise.race([opening, session.lost.then(() => { throw new Error('Connection lost'); })]);
    } catch (e: any) {
        if (session.alive || e?.kept) throw e;
        const fate = o.fate ?? UNCHANGED;
        throw Object.assign(new Error(`Connection lost. ${fate}`), { fate });
    }
}

/** An error, and what became of the file. */
const withFate = (err: any, to: Destination) => {
    const fate = to.fate();
    const text = friendlyError(err);
    return Object.assign(new Error(!fate || text.includes(fate) ? text : `${text.replace(/\.$/, '')}. ${fate}`), { fate });
};

/**
 * Copy `reader` to its destination, reporting progress, and put it in place once all of it
 * is there. When it stops early, only what this transfer created is removed.
 */
async function copyTo(opts: {
    session: SftpSession;
    to: Destination;
    reader: Readable;
    /** Whether `to` is on the server, and gone with the connection. */
    remote: boolean;
    signal?: AbortSignal;
    onChunk?: (transferred: number) => void;
    /** Fewer bytes than this is an incomplete copy. */
    atLeast?: number;
}): Promise<number> {
    const { session, to, reader, remote, signal, onChunk } = opts;
    const { writer } = to;
    let transferred = 0;
    const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
            transferred += chunk.length;
            onChunk?.(transferred);
            cb(null, chunk);
        },
    });
    // The link died: release both ends (the library may never settle)
    void session.lost.then(() => { reader.destroy(); writer.destroy(); });
    const copy = async () => {
        await pipeline(reader, counter, writer, { signal });
        // The handle closes after 'finish'; wait so the file is complete
        await closed(writer);
        if (opts.atLeast !== undefined && transferred < opts.atLeast) throw new Error(`Only ${transferred} of ${opts.atLeast} bytes arrived`);
        await to.finish(transferred, signal);
    };
    try {
        const copying = copy();
        copying.catch(() => {}); // awaited below; when the link dies first, this one may fail later or never settle
        // On the server nothing answers any more once the link is gone
        await (remote ? Promise.race([copying, session.lost.then(() => { throw new Error('Connection lost'); })]) : copying);
        return transferred;
    } catch (err) {
        reader.destroy();
        writer.destroy();
        if (!remote || session.alive) {
            // Let the handle close first, or the file could be re-created after we delete it
            await closed(writer);
            await to.discard().catch((e) => console.warn('[SFTP] Could not remove a partial file:', e?.message)); // `fate` tells the person
        }
        throw withFate(remote ? remoteWriteError(err) : localWriteError(err), to);
    }
}

/** In pieces, so that a slow save can be told from one that stands still. */
function* pieces(data: Buffer) {
    for (let i = 0; i < data.length; i += 64 * 1024) yield data.subarray(i, i + 64 * 1024);
}

/** For edits: save a whole file on the server, or leave the old one as it is. */
async function putWhole(session: SftpSession, read: () => Readable, remotePath: string) {
    // Listed as a transfer, so that closing the tab waits for it
    const id = [...sftpSessions].find(([, s]) => s === session)?.[0] ?? '';
    const saving = beginTransfer(id);
    saving.saves = session;
    try {
        const to = await openOn(session, remotePath, { ask: askDirect(session, true) });
        await copyTo({ session, to, reader: read(), remote: true, onChunk: (n) => { saving.moved = n; } });
    } finally {
        endTransfer(saving);
    }
}

/** Run one upload or download; a cancel answers with CANCELLED, plus a note if a file was left incomplete. */
async function runTransfer(opts: {
    session: SftpSession;
    transfer: Transfer;
    remote: boolean;
    open: (o: DestinationOptions) => Promise<Destination>;
    read: () => Readable;
    replace?: boolean;
    batch?: Batch;
    total: number;
    from: string;
    send: (payload: any) => void;
}) {
    const { session, transfer, remote, total, send } = opts;
    const signal = transfer.signal;
    let lastSent = 0;
    let to: Destination | undefined;
    const o: DestinationOptions = { signal, replace: opts.replace, ask: askDirect(session, remote, signal, opts.batch) };
    try {
        to = await opts.open(o);
        const transferred = await copyTo({
            session, to, reader: opts.read(), remote, signal,
            // The kernel says 4096 for files in /sys that hold a few bytes
            atLeast: opts.from.startsWith('/sys/') ? undefined : total,
            onChunk: (n) => {
                const now = Date.now();
                if (signal.aborted || now - lastSent < PROGRESS_INTERVAL) return;
                lastSent = now;
                send({ transferred: n, total });
            },
        });
        return { success: true, transferred };
    } catch (err: any) {
        if (!signal.aborted && err?.kept) return { success: false, kept: true, error: err.message };
        if (!signal.aborted) throw err;
        const note = to ? to.fate() : o.fate;
        return note && note !== UNCHANGED ? { ...CANCELLED, note } : CANCELLED;
    }
}

/** The last progress event for a transfer: done, cancelled or failed. */
function finishTransfer(result: any, send: (payload: any) => void, total: number) {
    if (result.success) send({ transferred: total, total, status: 'done' });
    else if (result.cancelled) send({ transferred: 0, total, status: 'cancelled' });
    else send({ transferred: 0, total, status: 'error', error: result.error });
}

/* ------------------------------------------------------------------ */
/* New folder / new file helpers                                       */
/* ------------------------------------------------------------------ */

function invalidName(name: unknown, local = false): string | null {
    if (typeof name !== 'string' || !name.trim()) return 'Enter a name.';
    if (name.includes('/')) return 'Names can’t contain “/”.';
    if (local && process.platform === 'win32' && /[\\:*?"<>|]/.test(name)) return 'Names can’t contain \\ : * ? " < > or |.';
    if (name === '.' || name === '..') return '“.” and “..” can’t be used as names.';
    return null;
}

const existsMessage = (name: string) => `“${name}” already exists in this folder. Choose another name.`;

function remoteJoin(dir: string, name: string) {
    const base = (dir || '.').replace(/\/+$/, '');
    return base ? `${base}/${name}` : `/${name}`;
}

function expandHome(path: string) {
    if (path === '~') return homedir();
    if (path.startsWith('~/')) return join(homedir(), path.slice(2));
    return path;
}

function localCreateError(err: any, name: string) {
    if (err?.code === 'EEXIST') return { success: false, exists: true, error: existsMessage(name) };
    if (err?.code === 'EACCES' || err?.code === 'EPERM') return { success: false, error: 'Permission denied: you can’t create files in this folder.' };
    if (err?.code === 'ENOENT') return { success: false, error: 'This folder no longer exists. Refresh and try again.' };
    return { success: false, error: err?.message || 'Could not create it' };
}

function localPathError(err: any, path: string) {
    if (err?.code === 'ENOENT') return `No such folder: ${path}`;
    if (err?.code === 'ENOTDIR') return `Not a folder: ${path}`;
    if (err?.code === 'EACCES' || err?.code === 'EPERM') return `Permission denied: ${path}`;
    return err?.message || `Cannot open ${path}`;
}

/** A file name that stays inside whatever local folder it is joined to, on this OS. */
export function safeRemoteName(name: string): boolean {
    if (!name || name === '.' || name === '..' || name.length > 255 || /[\/\0]/.test(name)) return false;
    if (process.platform === 'win32' && /[\\:<>"|?*\u0000-\u001f]/.test(name)) return false;
    return true;
}

/** On this OS, opening these runs them instead of showing them in an editor. */
const RUNS_WHEN_OPENED =
    process.platform === 'win32'
        ? /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|scr|pif|cpl|lnk|url|reg|jar|appref-ms|settingcontent-ms)$/i
        : process.platform === 'darwin'
          ? /\.(app|command|tool|workflow|terminal|jar|pkg|mpkg|webloc|inetloc|fileloc)$/i
          : /\.(desktop|appimage|jar|run)$/i;

export function setupSFTPHandlers() {
    onVaultLock(() => {
        // Also the tabs still connecting: they would finish while locked, and send what waits
        for (const id of new Set([...sftpSessions.keys(), ...pendingConnects.keys()])) {
            connectGeneration.set(id, (connectGeneration.get(id) || 0) + 1);
            cancelPrompts(id);
            const session = sftpSessions.get(id);
            if (session) void teardown(id, session);
        }
        pendingConnects.clear();
        for (const w of watchers.values()) w.locked();
        sinceLock = true;
        for (const ctl of [...naming]) ctl.abort();
    });
    onVaultUnlock(() => {
        sinceLock = false;
        if ([...watchers.values()].some((w) => w.waiting())) tellWaiting();
        for (const show of [...untold]) show();
        for (const w of [...watchers.values()]) w.unlocked();
    });
    ipcMain.handle('sftp-open-files', (_event, { ids }) => aboutOpenFiles(ids));
    const connectSession = async (event: Electron.IpcMainInvokeEvent, id: string, config: Target, options: any) => {
        const generation = connectGeneration.get(id) || 0;
        const sender = event.sender;
        const send = (channel: string, payload: any) => {
            if (!sender.isDestroyed()) sender.send(channel, payload);
        };
        const ctx: ConnectContext = {};
        const base = { timing: timingFrom(options), prompter: promptsFor(sender, id), ctx };
        const target: Target = { ...config, port: Number(config.port) || 22 };

        let jumps: SSHClient[] = [];
        let sftp: Client | undefined;
        let deadline: Deadline | undefined;
        try {
            const chain = await openChain(target, base);
            jumps = chain.jumps;

            // Fires once when the transport goes away while the session is registered
            const onDrop = (message: string) => {
                if (!session.alive) return;
                const registered = sftpSessions.get(id) === session;
                void teardown(id, session);
                if (registered) {
                    send(`sftp-closed-${id}`, { reason: 'lost', message });
                }
            };

            sftp = new Client(`sftp-${id}`, {
                error: (err: unknown) => onDrop((err as Error)?.message || 'Connection error'),
                end: () => onDrop('Connection closed by server'),
                close: () => onDrop('Connection lost'),
            });
            // The client only emits once connecting, so onDrop never sees `session` unset
            const session = newSession(sftp, jumps);
            const ssh: SSHClient = internals(sftp).client!; // created by the constructor
            const client = sftp;
            deadline = new Deadline(base.timing.readyTimeout, () => {
                ctx.failure ||= `Timed out: ${target.host} did not finish logging in`;
                try { ssh.destroy(); } catch { /* gone */ }
            });
            const opts = { ...base, sock: chain.sock };
            attachKeyboard(ssh, target, opts, deadline);
            // The library swallows drops that happen mid-operation; the raw client always reports them
            ssh.on('close', () => onDrop('Connection lost'));
            jumps.forEach((j) => j.on('close', () => onDrop('Jump host connection lost')));

            await client.connect(await hopConfig(target, opts, deadline));
            deadline.clear();
            const cwd = await client.cwd();

            // Disconnected (or the tab closed) while we were connecting
            if ((connectGeneration.get(id) || 0) !== generation) {
                await teardown(id, session);
                return { success: false, cancelled: true, error: 'Cancelled' };
            }

            session.alive = true;
            session.target = { address: String(target.host ?? ''), port: Number(target.port) || 22, username: String(target.username ?? '') };
            session.route = routeOf(target);
            const previous = sftpSessions.get(id);
            if (previous && previous !== session) await teardown(id, previous);
            sftpSessions.set(id, session);
            for (const [key, w] of watchers) if (key.startsWith(`${id}:`)) w.connected();
            return { success: true, cwd };
        } catch (err: any) {
            deadline?.clear();
            console.error('[SFTP] Connect failed:', err?.message);
            await closeClient(sftp);
            endJumps(jumps);
            if ((connectGeneration.get(id) || 0) !== generation) return { success: false, cancelled: true, error: 'Cancelled' };
            return { success: false, error: describeError(err, ctx) };
        }
    };

    // Connect SFTP
    ipcMain.handle('sftp-connect', async (event, { id, config, options }) => {
        if (liveSession(id)) return { success: true, reattached: true };

        const inFlight = pendingConnects.get(id);
        if (inFlight) return inFlight;

        const attempt = connectSession(event, id, config, options).finally(() => {
            if (pendingConnects.get(id) === attempt) pendingConnects.delete(id);
        });
        pendingConnects.set(id, attempt);
        return attempt;
    });

    // List Remote Files
    // `path` in the answer is the folder's absolute path, so typed relative paths and ~ resolve
    ipcMain.handle('sftp-list-remote', (event, { id, path }) =>
        withSession(id, async ({ sftp }) => {
            let wanted: string = (path || '.').trim() || '.';
            if (wanted === '~') wanted = '.';
            else if (wanted.startsWith('~/')) wanted = '.' + wanted.slice(1);
            // A name with a path separator (or . / ..) would land outside the chosen folder when
            // downloaded: a real server never sends one, so a hostile one's are dropped
            const data = (await sftp.list(wanted)).filter((f: any) => safeRemoteName(String(f?.name ?? '')));
            const resolved = await sftp.realPath(wanted).catch(() => wanted);
            return { success: true, data, path: resolved };
        })
    );

    // List Local Files
    ipcMain.handle('sftp-list-local', async (event, { path }) => {
        try {
            const targetPath = expandHome(path || homedir());
            const files = await readdir(targetPath);
            const data = await Promise.all(files.map(async (file) => {
                try {
                    const stats = await stat(join(targetPath, file));
                    return {
                        name: file,
                        type: stats.isDirectory() ? 'd' : '-',
                        size: stats.size,
                        modifyTime: stats.mtime.getTime(),
                    };
                } catch {
                    return null; // vanished or unreadable entry: left out of the listing
                }
            }));
            return { success: true, data: data.filter(Boolean), currentPath: targetPath };
        } catch (err: any) {
            return { success: false, error: localPathError(err, path || homedir()) };
        }
    });

    // Progress goes to every SFTP tab, so each payload names the session and transfer it belongs to
    const progressSender = (event: Electron.IpcMainInvokeEvent, id: string, base: Record<string, any>) => (payload: any) => {
        noteSessionActivity();
        if (!event.sender.isDestroyed()) event.sender.send('sftp-transfer-progress', { id, ...base, ...payload });
    };

    // Upload File
    // `replace: false` means the person wasn't asked, because the window saw no file of that name
    ipcMain.handle('sftp-upload', async (event, { id, localPath, remotePath, transferId, replace, batch }) => {
        if (!localPath) return { success: false, error: 'Local path is required' };
        const transfer = beginTransfer(id, transferId);
        const send = progressSender(event, id, { transferId: transfer.id, type: 'upload', file: remotePath });
        let total = 0;
        try {
            const result = await transferOn(id, async (session) => {
                const info = await stat(localPath);
                if (info.isDirectory()) return { success: false, error: 'This is a folder. Only files can be transferred.' };
                total = info.size;
                if (transfer.signal.aborted) return CANCELLED;
                return runTransfer({
                    session, transfer, remote: true, replace, batch, total, from: localPath, send,
                    open: (o) => openOn(session, remotePath, o),
                    read: () => createReadStream(localPath, { highWaterMark: CHUNK }),
                });
            });
            finishTransfer(result, send, total);
            return result;
        } finally {
            endTransfer(transfer);
        }
    });

    // Download File
    ipcMain.handle('sftp-download', async (event, { id, remotePath, localPath, transferId, replace, batch }) => {
        if (!localPath) return { success: false, error: 'Local path is required' };
        const transfer = beginTransfer(id, transferId);
        const send = progressSender(event, id, { transferId: transfer.id, type: 'download', file: remotePath });
        let total = 0;
        try {
            const result = await transferOn(id, async (session) => {
                const info = await session.sftp.stat(remotePath);
                if (info.isDirectory) return { success: false, error: 'This is a folder. Only files can be transferred.' };
                total = info.size;
                if (transfer.signal.aborted) return CANCELLED;
                return runTransfer({
                    session, transfer, remote: false, replace, batch, total, from: remotePath, send,
                    open: (o) => openLocal(localPath, o),
                    read: () => session.sftp.createReadStream(remotePath, { highWaterMark: CHUNK }) as unknown as Readable,
                });
            });
            finishTransfer(result, send, total);
            return result;
        } finally {
            endTransfer(transfer);
        }
    });

    // Cancel a running upload or download. The transfer itself answers with `cancelled: true`.
    ipcMain.handle('sftp-cancel-transfer', (event, { transferId }) => {
        const transfer = transfers.get(transferId);
        if (!transfer) return { success: false, error: 'That transfer has already finished' };
        transfer.cancel();
        return { success: true };
    });

    // New remote folder in `dir`
    ipcMain.handle('sftp-mkdir', (event, { id, dir, name }) => {
        const invalid = invalidName(name);
        if (invalid) return { success: false, error: invalid };
        const path = remoteJoin(dir, name);
        return withSession(id, async ({ sftp }) => {
            if (await sftp.exists(path)) return { success: false, exists: true, error: existsMessage(name) };
            await sftp.mkdir(path, false);
            return { success: true, path };
        });
    });

    // New empty remote file in `dir`; never replaces an existing one
    ipcMain.handle('sftp-new-file', (event, { id, dir, name }) => {
        const invalid = invalidName(name);
        if (invalid) return { success: false, error: invalid };
        const path = remoteJoin(dir, name);
        return withSession(id, async ({ sftp }) => {
            if (await sftp.exists(path)) return { success: false, exists: true, error: existsMessage(name) };
            const raw = internals(sftp).sftp!; // set: withSession only runs on a live session
            await new Promise<void>((resolve, reject) => {
                // 'wx' = create exclusively: fails rather than truncating a file that appeared meanwhile
                raw.open(path, 'wx', (err: any, handle: Buffer) => {
                    if (err) return reject(err);
                    raw.close(handle, (closeErr: any) => (closeErr ? reject(closeErr) : resolve()));
                });
            });
            return { success: true, path };
        });
    });

    // New local folder in `dir`
    ipcMain.handle('local-mkdir', async (event, { dir, name }) => {
        const invalid = invalidName(name, true);
        if (invalid) return { success: false, error: invalid };
        const path = join(expandHome(dir || homedir()), name);
        try {
            await mkdir(path);
            return { success: true, path };
        } catch (err: any) {
            return localCreateError(err, name);
        }
    });

    // New empty local file in `dir`; never replaces an existing one
    ipcMain.handle('local-new-file', async (event, { dir, name }) => {
        const invalid = invalidName(name, true);
        if (invalid) return { success: false, error: invalid };
        const path = join(expandHome(dir || homedir()), name);
        try {
            await writeFile(path, '', { flag: 'wx' });
            return { success: true, path };
        } catch (err: any) {
            return localCreateError(err, name);
        }
    });

    // Disconnect (also cancels a connect that is still in progress)
    ipcMain.handle('sftp-disconnect', async (event, { id }) => {
        connectGeneration.set(id, (connectGeneration.get(id) || 0) + 1);
        // A connect right after this must start fresh, not join the cancelled attempt
        pendingConnects.delete(id);
        cancelPrompts(id);
        // Stopped transfers remove their partial files while there is still a connection
        // Taken off the list first: during the wait, a new connection may get this id, and only this one may be ended
        const session = sftpSessions.get(id);
        sftpSessions.delete(id);
        for (const [key, w] of [...watchers]) if (key.startsWith(`${id}:`)) w.ended();
        if (![...watchers.values()].some((w) => w.waiting())) allSent.abort();
        const running = [...transfers.values()].filter((t) => (t.saves ? t.saves === session : t.sessionId === id));
        running.forEach((t) => t.saves || t.cancel());
        if (running.length) await Promise.race([Promise.all(running.map((t) => t.ended)), delay(3000)]);
        const saves = running.filter((t) => t.saves);
        if (session && saves.length) {
            // Cutting a slow save off could leave the file incomplete: it keeps the connection until it is done
            // One that stands still is ended: nothing else would do it, and later saves of its file wait for it.
            // Counted in seconds that ShellLeap ran, so a computer that slept doesn't end a save
            let before = -1, still = 0;
            const timer = setInterval(() => {
                const now = saves.reduce((n, t) => n + (t.moved ?? 0), 0);
                still = now === before ? still + 1 : 0;
                before = now;
                if (still >= STALLED_S) end();
            }, 1000);
            const end = () => { clearInterval(timer); void teardown(id, session); };
            void Promise.all(saves.map((t) => t.ended)).then(end);
        } else if (session) await teardown(id, session);
        return true;
    });

    // --- Context Menu Actions ---

    // Remote Delete
    ipcMain.handle('sftp-delete', (event, { id, path, isDir }) =>
        withSession(id, async ({ sftp }) => {
            if (isDir) await sftp.rmdir(path, true); // recursive
            else await sftp.delete(path);
            return { success: true };
        })
    );

    // Remote Rename
    ipcMain.handle('sftp-rename', (event, { id, oldPath, newPath }) =>
        withSession(id, async ({ sftp }) => {
            await sftp.rename(oldPath, newPath);
            return { success: true };
        })
    );

    // Local Rename
    ipcMain.handle('local-rename', async (event, { oldPath, newPath }) => {
        try {
            const fs = require('fs/promises');
            await fs.rename(oldPath, newPath);
            return { success: true };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    });

    // Open Remote File and Sync Changes
    ipcMain.handle('sftp-open-remote', (event, { id, remotePath, fileName }) =>
        withSession(id, async (session) => {
            const fs = require('fs');
            const os = require('os');
            const { shell } = require('electron');
            // The server's name, reduced to a plain file name that stays in the temp folder
            const name = String(fileName || String(remotePath).split('/').pop() || '');
            if (!safeRemoteName(name)) throw new Error('This file name can’t be opened safely.');
            if (RUNS_WHEN_OPENED.test(name)) throw new Error(`${name} would be run, not opened in an editor. Download it and open it yourself if you trust it.`);
            // Private to this user: other accounts on this computer can't read opened files
            const tempDir = join(os.tmpdir(), `shellleap_sync_${process.getuid?.() ?? 'u'}_${String(id).replace(/[^A-Za-z0-9_-]/g, '')}`);
            fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
            const st = fs.lstatSync(tempDir);
            if (!st.isDirectory() || st.isSymbolicLink() || (process.getuid && st.uid !== process.getuid())) throw new Error('The temporary folder isn’t safe to use.');
            fs.chmodSync(tempDir, 0o700);
            // Each file in a folder of its own: two that share a name, from different folders or servers, must not share a copy
            const which = createHash('sha256').update(`${session.route}\n${remotePath}`).digest('hex').slice(0, 16);
            const fileDir = join(tempDir, which), localPath = join(fileDir, name), watcherKey = `${id}:${which}`;
            /** The same for every name of the file (links, `/a/./b`), so that saves under two names know of each other. */
            let place = which;
            /** Tells one save of the local copy from another. Empty if there is no copy. */
            const version = (p = localPath) => { try { const s = fs.statSync(p); return `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return ''; } };
            // Noted on disk too: tabs outlive a restart, and so do edits that were not uploaded
            const note = `${fileDir}.sent`;
            const noted = (): string | null => { try { return fs.readFileSync(note, 'utf8') || null; } catch { return null; } };
            const setSent = (copy: EditedCopy, sent: string | null) => {
                copy.sent = sent;
                // Without a note, opening the file after a restart asks
                try { fs.writeFileSync(note, sent ?? '', { mode: 0o600 }); } catch (e: any) { console.warn('Edit remote: could not note what was uploaded:', e?.message); }
            };
            const send = (payload: any) => {
                if (!event.sender.isDestroyed()) event.sender.send('sftp-sync-status', { id, remotePath, ...payload });
            };

            const watch = (copy: EditedCopy) => {
                let timer: NodeJS.Timeout | null = null;
                let syncing = false;
                let again = false;
                // Locked, and this tab not connected since; and whether something was saved in that time
                let away = false, waiting = false;
                // Disconnected, or the tab was closed: the watch goes on only to say that a save wasn't sent
                let ended = false, fate = '';
                /** The version that was handled last, sent or not: only another one is news. */
                let handled = version();
                const unsent = () => { const v = version(); return !!v && v !== copy.sent; };
                /** Once: the message covers later saves too. */
                const tellEnded = () => {
                    // Locked: said after the unlock, as it has the file's name
                    if (!unsent() || !isVaultUnlocked()) return;
                    if (watchers.get(watcherKey) !== self) return; // opened again: the new watch sends it
                    self.close();
                    watchers.delete(watcherKey);
                    noticeNaming(
                        `Your save of ${oneLine(name, 80)} was not uploaded`,
                        `${fate ? `${fate}\n\n` : ''}You closed or disconnected the SFTP tab that you opened this file from. What you save in your editor now stays on this computer, in this copy:\n\n${localPath}\n\nTo keep it, save it in another folder too: this copy may be deleted when the computer restarts. Then you can upload it from there.\n\nShellLeap doesn’t say this again when you save this file.`
                    );
                };
                const schedule = () => {
                    if (timer) clearTimeout(timer);
                    if (!ended) copy.busy = true;
                    const now = handled = version();
                    timer = setTimeout(() => { timer = null; if (version() !== now) schedule(); else if (ended && !syncing) tellEnded(); else void sync(); }, 500);
                };
                const sync = async () => {
                    if (syncing) { again = true; return; }
                    syncing = true;
                    // One save of a copy at a time: after Disconnect, a slow one may still be running on the old connection
                    while (copy.sending) await copy.sending;
                    let over = () => {};
                    const sending = copy.sending = new Promise<void>((resolve) => { over = resolve; });
                    // Another tab's save of the same file goes first, so that this one sees what it left. Not for long:
                    // it may hang, or wait for an answer
                    const other = sendingTo.get(place);
                    sendingTo.set(place, sending);
                    if (other) await Promise.race([other, delay(5000)]);
                    again = false; // what was saved while waiting is sent now
                    const snapshot = join(fileDir, `.${randomUUID()}.part`);
                    try {
                        // Look the session up each time: the link may have been re-established since
                        const live = liveSession(id);
                        /** What to do, given the file on the server now. The tab may be connected to something else by now. */
                        const decide = (now?: Awaited<ReturnType<typeof look>>, agreed?: typeof now) => {
                            if (ended) throw new Error('Disconnected');
                            const d = decideSave({ connected: !!live?.alive, sameServer: live?.route === session.route, before: copy.onServer, seen: copy.seen, known: [copy.content, content], ...now, now: now?.to, agreed });
                            if (typeof d === 'object') throw new Error(d.refuse);
                            return d;
                        };
                        /** The file on the server now. The mark comes first: a save that starts after it will be noticed. */
                        const look = async () => {
                            const last = lastSave.get(place), to = await stampOf(live!, remotePath);
                            const compare = typeof to === 'object' && !(Number(to.key.split(':')[0]) > COMPARE_UP_TO);
                            return { last, to, content: compare ? await contentOnServer(live!, remotePath) : undefined };
                        };
                        let content: string | undefined;
                        decide();
                        if (!live) return; // refused above
                        // The editor may save again meanwhile: upload from a copy that is certainly one version
                        const saved = version();
                        // Changed since it settled, for example during the upload before this one: it may be half-written
                        if (timer || saved !== handled) return schedule();
                        await fs.promises.copyFile(localPath, snapshot);
                        if (version() !== saved) return schedule();
                        content = await localContent(snapshot);
                        // Asked again if the file changes while the question is on the screen
                        for (let now = await look(), agreed: typeof now | undefined; now.last !== lastSave.get(place) || decide(now, agreed) === 'ask'; now = await look()) {
                            if (now.last !== lastSave.get(place)) continue; // saved by another tab during the look
                            const { ctl, done } = namingWindow(live.lost);
                            const answer = await choose({
                                title: 'File changed on the server',
                                message: `Replace ${oneLine(name, 80)} with your version?`,
                                detail: 'The file on the server is no longer the one you opened here, or ShellLeap can’t tell. If you replace it, changes made there are lost.\n\nIf you keep the server’s file, your version stays on this computer only.',
                                buttons: ['Keep the server’s file', 'Replace it with mine'],
                                signal: ctl.signal,
                            }).finally(done);
                            if (answer !== 1) throw new Error('Your save was not uploaded: the file on the server may have changed after you opened it. Save again to be asked again.');
                            agreed = now;
                        }
                        setSent(copy, null);
                        const started = {}, arrived = {};
                        if (lastSave.get(place) === copy.seen) copy.seen = started;
                        lastSave.set(place, started);
                        // If this fails, `onServer` and `content` stay: what is there then may be someone else's
                        await putWhole(live, () => createReadStream(snapshot), remotePath);
                        setSent(copy, saved);
                        copy.content = content;
                        copy.seen = lastSave.get(place) === started ? arrived : undefined;
                        lastSave.set(place, arrived);
                        copy.onServer = undefined;
                        const mine = await stampOf(live, remotePath), size = (await fs.promises.stat(snapshot)).size;
                        // Another size than what was sent: changed again already
                        if (typeof mine === 'object' && mine.key.startsWith(`${size}:`)) copy.onServer = mine;
                        send({ status: 'synced' });
                        if (![...watchers.values()].some((w) => w.waiting())) allSent.abort();
                    } catch (e: any) {
                        if (ended) { fate = e?.fate && e.fate !== UNCHANGED ? e.fate : ''; return; }
                        if (!away) return send({ status: 'error', error: friendlyError(e) });
                        // The window shows the unlock screen, or a tab that isn't connected: say it once unlocked
                        if (!waiting && isVaultUnlocked()) tellWaiting();
                        waiting = true;
                    } finally {
                        await fs.promises.rm(snapshot, { force: true }).catch(() => {});
                        copy.sending = undefined;
                        if (sendingTo.get(place) === sending) sendingTo.delete(place);
                        over();
                        syncing = false;
                        if (again && version() === copy.sent) again = false; // late news of what was just sent
                        if (watchers.get(watcherKey) === self) copy.busy = !ended && (again || !!timer);
                        // A save landed while uploading: send the newer copy too
                        if (ended) tellEnded();
                        else if (again) { again = false; void sync(); }
                    }
                };
                // Watch the folder, not the file: many editors save by writing a new file and
                // renaming it over the old one, which silently ends a per-file watch.
                // Editors also fire several events per save; upload once things settle.
                const watcher = fs.watch(fileDir, (_evt: string, changed: string | null) => {
                    if (changed && changed !== name) return;
                    // News about the download itself, or about a save that was already dealt with
                    const now = version();
                    if (now === handled || (!syncing && now === copy.sent)) return;
                    schedule();
                });
                // That news can be missing: macOS starts watching a moment later, and starts over for every
                // file when another one is opened or closed. A save made then would be lost without a word.
                // Only a copy that stayed the same between two looks: it may still be being written.
                let last = handled;
                const looks = setInterval(() => {
                    const now = version(), same = now === last;
                    last = now;
                    if (now && same && now !== handled && now !== copy.sent) schedule();
                }, LOOK_AGAIN_MS);
                looks.unref();
                const self = {
                    file: () => (ended ? null : { name, unsent: unsent() }),
                    ended: () => {
                        ended = true;
                        waiting = false;
                        clearInterval(looks);
                        if (timer) clearTimeout(timer);
                        timer = null;
                        copy.busy = syncing;
                        // Saved a moment ago, or never sent. With a save on its way, once that is over
                        if (!syncing) tellEnded();
                    },
                    unlocked: () => { if (ended && !syncing) tellEnded(); },
                    locked: () => { away = true; },
                    connected: () => {
                        if (waiting) schedule();
                        away = waiting = false;
                    },
                    waiting: () => waiting,
                    close: () => {
                        clearInterval(looks);
                        if (timer) clearTimeout(timer);
                        timer = null;
                        copy.busy = syncing;
                        watcher.close();
                    },
                };
                watchers.set(watcherKey, self);
                return schedule;
            };

            const open = async () => {
                const real = await Promise.race([session.sftp.realPath(remotePath).catch(() => ''), session.lost.then(() => '')]);
                place = `${session.route}\n${real || remotePath}`;
                fs.mkdirSync(fileDir, { recursive: true, mode: 0o700 });
                let before = version();
                const known = editedCopies.get(localPath) ?? (before ? { sent: noted(), busy: false } : undefined);
                let keep = !!known && !!before && known.busy;
                if (known && before && !keep && before !== known.sent) {
                    const { ctl, done } = namingWindow(session.lost);
                    keep = await choose({
                        title: 'Edits not uploaded',
                        message: `Open your edited copy of ${oneLine(name, 80)}?`,
                        detail: 'This computer has edits of this file that did not reach the server. If you open the server’s file, those edits are deleted.\n\nTo upload them, open your edited copy and save it again.',
                        buttons: ['Open my edited copy', 'Open the server’s file'],
                        signal: ctl.signal,
                    }).finally(done) !== 1;
                    before = version();
                }
                const copy: EditedCopy = known ?? { sent: null, busy: false };
                let savedMeanwhile = false;
                if (!keep) {
                    // Download fully (flushed) before handing the file to the editor, and under another name:
                    // the copy may be open in an editor, and is only replaced by a whole file.
                    const partPath = join(fileDir, `.${randomUUID()}.part`);
                    try {
                        const seen = lastSave.get(place), onServer = await stampOf(session, remotePath);
                        const writeStream = fs.createWriteStream(partPath, { mode: 0o600 });
                        const flushed = new Promise<void>((resolve, reject) => {
                            writeStream.once('finish', resolve);
                            writeStream.once('error', reject);
                        });
                        flushed.catch(() => {}); // awaited below, unless the download fails first
                        await session.sftp.get(remotePath, writeStream);
                        await flushed;
                        const content = await localContent(partPath), downloaded = version(partPath);
                        // On Windows, virus scanners often hold a new file for a moment: try for up to 3 seconds
                        for (let tries = 1; ; tries++) {
                            // Saved during the download, or since the last try: that copy is the newer one
                            if (version() !== before) { savedMeanwhile = true; break; }
                            try {
                                fs.renameSync(partPath, localPath);
                                setSent(copy, downloaded); // not what is there by now: an editor may have saved already
                                Object.assign(copy, { onServer, content, seen });
                                break;
                            } catch (e: any) {
                                if (!['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e;
                                if (tries === 15) throw new Error(`The copy of ${name} on this computer could not be replaced. It may be open in another program: close it there and try again.`);
                                await delay(200);
                            }
                        }
                    } finally {
                        await fs.promises.rm(partPath, { force: true }).catch(() => {});
                    }
                }
                // Also when the tab was closed meanwhile, and only another save keeps the connection
                if (!session.alive || sftpSessions.get(id) !== session) throw new Error('Connection lost');
                editedCopies.set(localPath, copy);
                // A new watch each time, in case the folder was replaced; but not while one still has a save to send
                if (!copy.busy || !version() || !watchers.get(watcherKey)?.file()) {
                    const old = watchers.get(watcherKey);
                    old?.close();
                    const upload = watch(copy);
                    // Disconnected during a save that still runs: what was saved after it is now for this watch
                    const takesOver = !!old && !old.file() && !!copy.sending;
                    if (savedMeanwhile || takesOver || (!keep && version() !== copy.sent)) upload(); // nothing was watching when it was saved
                }
                // Only now, and without waiting: on Linux, Electron opens the file but never answers
                shell.openPath(localPath).catch((e: any) => console.error('Edit remote: the editor could not be opened:', e));
                return { success: true, localPath };
            };
            const opening = (session.openings.get(watcherKey) ?? Promise.resolve()).then(open, open);
            session.openings.set(watcherKey, opening);
            return opening;
        })
    );

    // Remote Chmod
    ipcMain.handle('sftp-chmod', (event, { id, path, mode }) =>
        withSession(id, async ({ sftp }) => {
            const finalMode = typeof mode === 'string' ? parseInt(mode, 8) : mode;
            if (!Number.isInteger(finalMode)) return { success: false, error: 'Permissions must be an octal number like 755' };
            await sftp.chmod(path, finalMode);
            return { success: true };
        })
    );

    // Local Delete
    ipcMain.handle('local-delete', async (event, { path }) => {
        try {
            const stats = await stat(path);
            if (stats.isDirectory()) {
                await import('fs/promises').then(fs => fs.rm(path, { recursive: true }));
            } else {
                await import('fs/promises').then(fs => fs.unlink(path));
            }
            return { success: true };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    });

    // Local Chmod
    ipcMain.handle('local-chmod', async (event, { path, mode }) => {
        try {
            const fs = require('fs/promises');
            const finalMode = typeof mode === 'string' ? parseInt(mode, 8) : mode;
            await fs.chmod(path, finalMode);
            return { success: true };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    });

    // Open Path (Local)
    ipcMain.handle('open-path', async (event, { path }) => {
        try {
            const { shell } = require('electron');
            if (!path) return { success: false, error: 'Path is required' };
            const err = await shell.openPath(path);
            if (err) return { success: false, error: err };
            return { success: true };
        } catch (err: any) {
            console.error('Error in open-path:', err);
            return { success: false, error: err.message };
        }
    });

    // Path Utilities (Local)
    ipcMain.handle('local-path-join', async (event, ...parts: string[]) => {
        return join(...parts);
    });

    ipcMain.handle('local-path-parent', async (event, currentPath: string) => {
        const { dirname } = require('path');
        return dirname(currentPath);
    });
}
