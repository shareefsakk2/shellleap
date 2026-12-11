import { onVaultLock, noteSessionActivity } from './storage';
import { ipcMain } from 'electron';
import Client from 'ssh2-sftp-client';
import { Client as SSHClient, type SFTPWrapper } from 'ssh2';
import { Target, timingFrom, openChain, hopConfig, attachKeyboard, Deadline, describeError, ConnectContext } from './connect';
import { promptsFor, cancelPrompts } from './prompts';
import { delay } from './delay';
import { readdir, stat, mkdir, writeFile, unlink } from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import { Transform, Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { join } from 'path';
import { homedir } from 'os';
import { randomUUID } from 'crypto';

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
}

/** ssh2-sftp-client internals its typings leave out: the ssh2 client, and the SFTP channel (cleared once it closes). */
type ClientInternals = { client?: SSHClient; sftp?: SFTPWrapper | null };
const internals = (c: Client) => c as unknown as ClientInternals;

function newSession(sftp: Client, jumps: SSHClient[]): SftpSession {
    let markLost = () => {};
    const lost = new Promise<void>((resolve) => { markLost = resolve; });
    return { sftp, jumps, alive: false, lost, markLost };
}

const sftpSessions = new Map<string, SftpSession>();
/** Connects still in progress, so a double click or remount joins the same attempt. */
const pendingConnects = new Map<string, Promise<any>>();
/** Bumped by every disconnect: a connect that finishes after one is thrown away. */
const connectGeneration = new Map<string, number>();
/** "Edit remote" file watchers, keyed `${id}:${remotePath}`. */
const watchers = new Map<string, { close: () => void }>();


function closeWatchers(id: string) {
    for (const [key, watcher] of watchers) {
        if (key.startsWith(`${id}:`)) {
            try { watcher.close(); } catch { /* already closed */ }
            watchers.delete(key);
        }
    }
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
    if (sftpSessions.get(id) === session) sftpSessions.delete(id);
    closeWatchers(id);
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
    await session.sftp.put(Buffer.from(text, 'utf8'), realPath);
}

/* ------------------------------------------------------------------ */
/* Transfers: cancellable by id                                        */
/* ------------------------------------------------------------------ */

interface Transfer {
    id: string;
    signal: AbortSignal;
    cancel: () => void;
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

function beginTransfer(transferId?: string): Transfer {
    const controller = new AbortController();
    const transfer: Transfer = {
        id: transferId || randomUUID(),
        signal: controller.signal,
        cancel: () => controller.abort(),
    };
    transfers.set(transfer.id, transfer);
    return transfer;
}

function endTransfer(transfer: Transfer) {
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

/**
 * Pipe `reader` into `writer`, reporting progress. A cancel destroys both streams,
 * waits for the destination to close, then removes the partial file. Returns
 * CANCELLED for a cancel; throws for real failures so withSession reports them.
 */
async function runTransfer(opts: {
    session: SftpSession;
    transfer: Transfer;
    reader: Readable;
    writer: Writable;
    total: number;
    send: (payload: any) => void;
    removePartial: () => Promise<void>;
}) {
    const { session, transfer, reader, writer, total, send, removePartial } = opts;
    let transferred = 0;
    let lastSent = 0;
    const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
            transferred += chunk.length;
            const now = Date.now();
            if (!transfer.signal.aborted && now - lastSent >= PROGRESS_INTERVAL) {
                lastSent = now;
                send({ transferred, total });
            }
            cb(null, chunk);
        },
    });
    // The link died: release both ends (the library may never settle)
    session.lost.then(() => { reader.destroy(); writer.destroy(); });
    try {
        await pipeline(reader, counter, writer, { signal: transfer.signal });
        // The remote handle closes after 'finish'; wait so the file is complete on return
        await closed(writer);
        return { success: true, transferred };
    } catch (err) {
        reader.destroy();
        writer.destroy();
        if (!transfer.signal.aborted) throw err;
        // Let the handle close first, or the file could be re-created after we delete it
        await closed(writer);
        if (session.alive) await removePartial().catch(() => {}); /* best effort: the file may never have been created */
        return CANCELLED;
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
        for (const [id, session] of [...sftpSessions]) {
            connectGeneration.set(id, (connectGeneration.get(id) || 0) + 1);
            cancelPrompts(id);
            void teardown(id, session);
            closeWatchers(id);
        }
        pendingConnects.clear();
    });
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
            const previous = sftpSessions.get(id);
            if (previous && previous !== session) await teardown(id, previous);
            sftpSessions.set(id, session);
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
    ipcMain.handle('sftp-upload', async (event, { id, localPath, remotePath, transferId }) => {
        if (!localPath) return { success: false, error: 'Local path is required' };
        const transfer = beginTransfer(transferId);
        const send = progressSender(event, id, { transferId: transfer.id, type: 'upload', file: remotePath });
        let total = 0;
        try {
            const result = await withSession(id, async (session) => {
                const info = await stat(localPath);
                if (info.isDirectory()) return { success: false, error: 'This is a folder. Only files can be transferred.' };
                total = info.size;
                if (transfer.signal.aborted) return CANCELLED;
                const reader = createReadStream(localPath, { highWaterMark: CHUNK });
                const writer = session.sftp.createWriteStream(remotePath);
                return runTransfer({
                    session, transfer, reader, writer, total, send,
                    removePartial: () => session.sftp.delete(remotePath).then(() => {}),
                });
            });
            finishTransfer(result, send, total);
            return result;
        } finally {
            endTransfer(transfer);
        }
    });

    // Download File
    ipcMain.handle('sftp-download', async (event, { id, remotePath, localPath, transferId }) => {
        if (!localPath) return { success: false, error: 'Local path is required' };
        const transfer = beginTransfer(transferId);
        const send = progressSender(event, id, { transferId: transfer.id, type: 'download', file: remotePath });
        let total = 0;
        let created = false;
        try {
            const result = await withSession(id, async (session) => {
                const info = await session.sftp.stat(remotePath);
                if (info.isDirectory) return { success: false, error: 'This is a folder. Only files can be transferred.' };
                total = info.size;
                if (transfer.signal.aborted) return CANCELLED;
                const reader = session.sftp.createReadStream(remotePath, { highWaterMark: CHUNK });
                const writer = createWriteStream(localPath);
                created = true;
                return runTransfer({
                    session, transfer, reader, writer, total, send,
                    removePartial: () => unlink(localPath),
                });
            });
            // Don't leave a half-written file behind (a cancel has already removed it)
            if (!result.success && !result.cancelled && created) await unlink(localPath).catch(() => {}); /* best effort: the transfer error is what gets reported */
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
        const session = sftpSessions.get(id);
        if (session) await teardown(id, session);
        closeWatchers(id);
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
        withSession(id, async ({ sftp }) => {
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
            const localPath = join(tempDir, name);

            // Download fully (flushed) before handing the file to the editor
            const writeStream = fs.createWriteStream(localPath, { mode: 0o600 });
            const flushed = new Promise<void>((resolve, reject) => {
                writeStream.once('finish', resolve);
                writeStream.once('error', reject);
            });
            await sftp.get(remotePath, writeStream);
            await flushed;
            await shell.openPath(localPath);

            const send = (payload: any) => {
                if (!event.sender.isDestroyed()) event.sender.send('sftp-sync-status', payload);
            };
            const watcherKey = `${id}:${remotePath}`;
            watchers.get(watcherKey)?.close();

            let timer: NodeJS.Timeout | null = null;
            let syncing = false;
            let again = false;
            const sync = async () => {
                if (syncing) { again = true; return; }
                syncing = true;
                try {
                    // Look the session up each time: the link may have been re-established since
                    const live = liveSession(id);
                    if (!live) throw new Error('Not connected, changes not uploaded');
                    const readStream = fs.createReadStream(localPath);
                    try {
                        await live.sftp.put(readStream, remotePath);
                    } finally {
                        readStream.destroy();
                    }
                    send({ id, remotePath, status: 'synced' });
                } catch (e: any) {
                    send({ id, remotePath, status: 'error', error: friendlyError(e) });
                } finally {
                    syncing = false;
                    // A save landed while uploading: send the newer copy too
                    if (again) { again = false; void sync(); }
                }
            };
            // Watch the folder, not the file: many editors save by writing a new file and
            // renaming it over the old one, which silently ends a per-file watch.
            // Editors also fire several events per save; upload once things settle.
            const watcher = fs.watch(tempDir, (_evt: string, changed: string | null) => {
                if (changed && changed !== fileName) return;
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => { timer = null; void sync(); }, 500);
            });
            watchers.set(watcherKey, {
                close: () => {
                    if (timer) clearTimeout(timer);
                    watcher.close();
                },
            });
            return { success: true, localPath };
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
