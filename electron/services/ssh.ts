import { onVaultLock, noteSessionActivity } from './storage';
import { registerForwardedPorts } from './localPorts';
import { OutputPipe } from './outputPipe';
import { Client } from 'ssh2';
import { ipcMain, app } from 'electron';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { Target, timingFrom, openChain, connectClient, describeError, ConnectContext } from './connect';
import { promptsFor, cancelPrompts } from './prompts';

/** A port forward as saved on the host. */
export interface TunnelSpec {
    type: 'local' | 'remote' | 'dynamic';
    /** local/dynamic: port on this machine. remote: port on the server. */
    srcPort: number;
    /** local: where the server connects to. remote: where this machine connects to. */
    dstHost?: string;
    dstPort?: number;
}

export interface TunnelStatus extends TunnelSpec {
    state: 'starting' | 'active' | 'error';
    message?: string;
}

interface SshSession {
    conn: Client;
    jumps: Client[];
    stream?: any;
    tunnels: TunnelStatus[];
    servers: net.Server[];
    remotePorts: number[];
    log?: fs.WriteStream;
    /** Batched, flow-controlled output to the window; also the reattach buffer and log. */
    pipe?: OutputPipe;
    closed?: boolean;
    /** Where it is connected, as the main process saw it (for agent terminal tools). */
    target?: { address: string; port: number; username: string; label?: string; agentForward?: boolean };
    /** The remote OS, detected once after the shell opens (for OS-correct AI commands). */
    os?: string;
}

const sessions = new Map<string, SshSession>();
// Local and dynamic tunnels listen on this computer: a "local" model URL must not lead into one
registerForwardedPorts(() =>
    [...sessions.values()].flatMap((s) => (s.closed ? [] : s.tunnels.filter((t) => t.type !== 'remote' && t.state !== 'error').map((t) => Number(t.srcPort))))
);
const pendingConnects = new Map<string, Promise<any>>();
const connectGeneration = new Map<string, number>();

const BUFFER_LIMIT = 2 * 1024 * 1024;

/** The person's open shell tabs, for agent terminal tools. */
export function openShells(): { id: string; address: string; port: number; username: string; label?: string; agentForward?: boolean }[] {
    return [...sessions.entries()].filter(([, s]) => s.stream && !s.closed && s.target).map(([id, s]) => ({ id, ...s.target! }));
}

/** The detected remote OS of an open shell (e.g. "Linux", "macOS", "Windows"), when known. */
export function shellOs(id: string): string | undefined {
    return sessions.get(id)?.os;
}

/**
 * Work out the remote OS once, so AI-written commands use the right shell dialect. Runs on a
 * separate exec channel (not the interactive shell), best effort: if nothing answers, the OS
 * stays unknown and the model falls back to inferring it from the terminal output.
 */
function detectRemoteOs(session: SshSession, id: string) {
    const run = (cmd: string) =>
        new Promise<string>((resolve) => {
            let out = '';
            try {
                session.conn.exec(cmd, (err, stream) => {
                    if (err || !stream) return resolve('');
                    // A short answer is all we need; the server could send anything
                    stream.on('data', (d: Buffer) => {
                        if (out.length < 4096) out += d.toString().slice(0, 4096 - out.length);
                    });
                    stream.stderr?.on('data', () => {});
                    stream.on('close', () => resolve(out));
                    stream.on('error', () => resolve(''));
                });
            } catch {
                resolve(''); // the OS probe is optional
            }
        });
    void (async () => {
        const u = (await run('uname -s')).trim();
        let os: string | undefined;
        if (/linux/i.test(u)) os = 'Linux';
        else if (/darwin/i.test(u)) os = 'macOS';
        else if (/^(free|open|net|dragonfly)bsd$/i.test(u)) os = { free: 'FreeBSD', open: 'OpenBSD', net: 'NetBSD', dragonfly: 'DragonFly BSD' }[u.toLowerCase().replace(/bsd$/, '')];
        else if (/bsd/i.test(u)) os = 'BSD';
        else if (/sunos/i.test(u)) os = 'Solaris';
        else if (/aix/i.test(u)) os = 'AIX';
        else if (!u) {
            // No uname: likely Windows. cmd expands %OS% to "Windows_NT"; a POSIX shell prints it literally.
            if (/windows_nt/i.test((await run('echo %OS%')).trim())) os = 'Windows';
        }
        if (os && sessions.get(id) === session && !session.closed) session.os = os;
    })();
}

export function shellBuffer(id: string): string | null {
    const s = sessions.get(id);
    return s && !s.closed ? s.pipe?.buffer() ?? '' : null;
}

/** Listen to one shell's output as it arrives (AI agent mode). Returns the unsubscribe. */
const taps = new Map<string, Set<(text: string) => void>>();
export function tapShell(id: string, fn: (text: string) => void): () => void {
    if (!taps.has(id)) taps.set(id, new Set());
    taps.get(id)!.add(fn);
    return () => {
        taps.get(id)?.delete(fn);
        if (!taps.get(id)?.size) taps.delete(id);
    };
}
const tapped = (id: string, data: Buffer | string) => {
    const fns = taps.get(id);
    if (fns) for (const fn of fns) try { fn(data.toString()); } catch { /* listener */ }
};

export function shellWrite(id: string, data: string): boolean {
    const s = sessions.get(id);
    if (!s?.stream || s.closed) return false;
    s.stream.write(data);
    return true;
}

function closeSession(id: string, session: SshSession) {
    if (sessions.get(id) === session) sessions.delete(id);
    if (session.closed) return;
    session.closed = true;
    session.servers.forEach((s) => { try { s.close(); } catch { /* closed */ } });
    session.servers = [];
    session.remotePorts.forEach((p) => { try { session.conn.unforwardIn('127.0.0.1', p); } catch { /* gone */ } });
    const trailer = `\n--- session closed ${new Date().toISOString()} ---\n`;
    if (session.pipe) session.pipe.close(trailer);
    else try { session.log?.end(trailer); } catch { /* closed */ }
    try { session.conn.end(); } catch { /* closed */ }
    [...session.jumps].reverse().forEach((j) => { try { j.end(); } catch { /* closed */ } });
}

/** A minimal SOCKS5 server (no auth, CONNECT only) that tunnels through the session. */
function socksServer(conn: Client): net.Server {
    const reply = (code: number) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
    return net.createServer((sock) => {
        sock.on('error', () => {});
        sock.once('data', (greet) => {
            if (greet[0] !== 5) return sock.destroy();
            sock.write(Buffer.from([5, 0])); // no authentication
            sock.once('data', (req) => {
                sock.pause();
                if (req[0] !== 5 || req[1] !== 1) return sock.end(reply(7)); // only CONNECT
                let host: string;
                let off: number;
                if (req[3] === 1) {
                    host = Array.from(req.subarray(4, 8)).join('.');
                    off = 8;
                } else if (req[3] === 3) {
                    const len = req[4];
                    host = req.subarray(5, 5 + len).toString();
                    off = 5 + len;
                } else if (req[3] === 4) {
                    const parts: string[] = [];
                    for (let i = 0; i < 16; i += 2) parts.push(req.readUInt16BE(4 + i).toString(16));
                    host = parts.join(':');
                    off = 20;
                } else {
                    return sock.end(reply(8));
                }
                const port = req.readUInt16BE(off);
                conn.forwardOut('127.0.0.1', 0, host, port, (err, stream) => {
                    if (err) return sock.end(reply(5));
                    sock.write(reply(0));
                    const rest = req.subarray(off + 2);
                    if (rest.length) stream.write(rest);
                    stream.on('error', () => sock.destroy());
                    sock.on('close', () => stream.destroy());
                    sock.pipe(stream).pipe(sock);
                });
            });
        });
    });
}

/** Start every saved forward; each reports its own state so one bad port doesn't sink the rest. */
function startTunnels(id: string, session: SshSession, specs: TunnelSpec[], notify: () => void) {
    const { conn } = session;
    const set = (i: number, state: TunnelStatus['state'], message?: string) => {
        session.tunnels[i] = { ...session.tunnels[i], state, message };
        notify();
    };
    session.tunnels = specs.map((t) => ({ ...t, state: 'starting' as const }));

    const remoteTargets = new Map<number, TunnelSpec>();
    conn.on('tcp connection', (info, accept, reject) => {
        const spec = remoteTargets.get(info.destPort);
        if (!spec) return reject();
        const channel = accept();
        const local = net.connect(spec.dstPort || 80, spec.dstHost || '127.0.0.1');
        local.on('error', () => channel.destroy());
        channel.on('error', () => local.destroy());
        channel.pipe(local).pipe(channel);
    });

    specs.forEach((t, i) => {
        if (t.type === 'remote') {
            conn.forwardIn('127.0.0.1', t.srcPort, (err, port) => {
                if (err) return set(i, 'error', `Server refused port ${t.srcPort}: ${err.message}`);
                const bound = port || t.srcPort;
                remoteTargets.set(bound, t);
                session.remotePorts.push(bound);
                set(i, 'active');
            });
            return;
        }
        const server =
            t.type === 'dynamic'
                ? socksServer(conn)
                : net.createServer((socket) => {
                      socket.on('error', () => {});
                      conn.forwardOut('127.0.0.1', socket.remotePort || 0, t.dstHost || 'localhost', t.dstPort || 80, (err, stream) => {
                          if (err) return socket.end();
                          stream.on('error', () => socket.destroy());
                          socket.pipe(stream).pipe(socket);
                      });
                  });
        server.on('error', (e: any) =>
            set(i, 'error', e.code === 'EADDRINUSE' ? `Port ${t.srcPort} is already in use on this computer` : e.message)
        );
        server.listen(t.srcPort, '127.0.0.1', () => set(i, 'active'));
        session.servers.push(server);
    });
    if (!specs.length) notify();
}

function openLog(dir: string, label: string): fs.WriteStream | undefined {
    try {
        const folder = dir || path.join(app.getPath('documents'), 'ShellLeap logs');
        fs.mkdirSync(folder, { recursive: true });
        // Local time, as people read it: 2026-12-10_14-05-09
        const d = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
        const safe = (label || 'session').replace(/[^\w.-]+/g, '_');
        const stream = fs.createWriteStream(path.join(folder, `${safe}-${stamp}.log`), { flags: 'a', mode: 0o600 });
        stream.on('error', (e) => console.warn('[SSH] Session log failed:', e.message));
        stream.write(`--- ${label} session started ${new Date().toISOString()} ---\n`);
        return stream;
    } catch (e: any) {
        console.warn('[SSH] Could not open session log:', e.message);
        return undefined;
    }
}

export function setupSSHHandlers() {
    // Locking ends every shell: nothing stays reachable without the master password
    onVaultLock(() => {
        for (const [id, session] of [...sessions]) {
            connectGeneration.set(id, (connectGeneration.get(id) || 0) + 1);
            pendingConnects.delete(id);
            cancelPrompts(id);
            closeSession(id, session);
        }
        pendingConnects.clear();
    });
    const connectSession = async (event: Electron.IpcMainInvokeEvent, id: string, config: any, options: any) => {
        const generation = connectGeneration.get(id) || 0;
        const sender = event.sender;
        const send = (channel: string, ...args: any[]) => {
            if (!sender.isDestroyed()) sender.send(channel, ...args);
        };
        const { tunnels = [], startupCommand, env, log, label, ...rest } = config || {};
        const target: Target = { ...rest, port: Number(rest.port) || 22 };
        const ctx: ConnectContext = {};
        const base = { timing: timingFrom(options), prompter: promptsFor(sender, id), ctx };
        const cancelled = () => (connectGeneration.get(id) || 0) !== generation;

        let jumps: Client[] = [];
        let conn: Client | undefined;
        try {
            const chain = await openChain(target, base);
            jumps = chain.jumps;
            conn = await connectClient(target, { ...base, sock: chain.sock });
        } catch (err: any) {
            [...jumps].reverse().forEach((j) => { try { j.end(); } catch { /* closed */ } });
            if (cancelled()) return { success: false, cancelled: true, error: 'Cancelled' };
            console.error(`[SSH] Connect failed for ${id}:`, err?.message);
            return { success: false, error: describeError(err, ctx) };
        }
        if (cancelled()) {
            try { conn.end(); } catch { /* closed */ }
            [...jumps].reverse().forEach((j) => { try { j.end(); } catch { /* closed */ } });
            return { success: false, cancelled: true, error: 'Cancelled' };
        }

        const session: SshSession = { conn, jumps, tunnels: [], servers: [], remotePorts: [] };
        const previous = sessions.get(id);
        if (previous) closeSession(id, previous);
        session.target = { address: String(target.host ?? ''), port: Number(target.port) || 22, username: String(target.username ?? ''), label: typeof label === 'string' ? label : undefined, agentForward: !!target.agentForward };
        sessions.set(id, session);
        if (log?.enabled) session.log = openLog(log.dir, label || target.host);

        // Tell the renderer exactly once that this session ended, and why.
        let closedNotified = false;
        const notifyClosed = (reason: 'exit' | 'lost', message: string) => {
            if (closedNotified) return;
            closedNotified = true;
            // A user-initiated ssh-disconnect unregisters first, so it stays silent
            const wasActive = sessions.get(id) === session;
            closeSession(id, session);
            if (wasActive) send(`ssh-closed-${id}`, { reason, message });
        };
        conn.on('error', (err: Error) => notifyClosed('lost', err.message));
        conn.on('close', () => notifyClosed('lost', 'Connection lost'));
        jumps.forEach((j) => j.on('close', () => notifyClosed('lost', 'Jump host connection lost')));

        startTunnels(id, session, tunnels, () => send(`ssh-tunnels-${id}`, session.tunnels));

        const window = {
            rows: options?.rows || 24,
            cols: options?.cols || 80,
            term: options?.term || 'xterm-256color',
        };
        const shellOpts: any = {};
        if (target.agentForward) shellOpts.agentForward = true;
        if (env && typeof env === 'object' && Object.keys(env).length) shellOpts.env = env;

        try {
            await new Promise<void>((resolve, reject) => {
                conn!.shell(window, shellOpts, (err, stream) => {
                    if (err) return reject(err);
                    session.stream = stream;
                    if (!session.os) detectRemoteOs(session, id);
                    const pipe = new OutputPipe(`ssh-data-${id}`, sender, stream, BUFFER_LIMIT);
                    pipe.log = session.log;
                    session.pipe = pipe;
                    stream.on('data', (data: Buffer) => (noteSessionActivity(), pipe.push(data), tapped(id, data)));
                    stream.stderr?.on('data', (data: Buffer) => (noteSessionActivity(), pipe.push(data.toString()), tapped(id, data)));
                    stream.on('close', () => notifyClosed('exit', 'Session ended'));
                    if (startupCommand && String(startupCommand).trim()) stream.write(String(startupCommand).trim() + '\n');
                    resolve();
                });
            });
        } catch (err: any) {
            closedNotified = true;
            closeSession(id, session);
            return { success: false, error: describeError(err) };
        }
        return { success: true };
    };

    ipcMain.handle('ssh-connect', async (event, { id, config, options }) => {
        const existing = sessions.get(id);
        if (existing?.stream) {
            // Re-attach (tab remounted): sync the window size
            if (options?.rows && options?.cols) {
                try { existing.stream.setWindow(options.rows, options.cols, 0, 0); } catch { /* closed */ }
            }
            existing.pipe?.reattach(event.sender);
            return { success: true, reattached: true };
        }
        const inFlight = pendingConnects.get(id);
        if (inFlight) return inFlight;
        const attempt = connectSession(event, id, config, options).finally(() => {
            if (pendingConnects.get(id) === attempt) pendingConnects.delete(id);
        });
        pendingConnects.set(id, attempt);
        return attempt;
    });

    ipcMain.on('ssh-input', (_event, { id, data }) => {
        sessions.get(id)?.stream?.write(data);
    });

    ipcMain.on('ssh-resize', (_event, { id, size }) => {
        try { sessions.get(id)?.stream?.setWindow(size.rows, size.cols, 0, 0); } catch { /* closed */ }
    });

    ipcMain.handle('ssh-disconnect', (_event, { id }) => {
        connectGeneration.set(id, (connectGeneration.get(id) || 0) + 1);
        pendingConnects.delete(id);
        cancelPrompts(id);
        const session = sessions.get(id);
        if (session) closeSession(id, session);
        return true;
    });

    ipcMain.handle('ssh-get-buffer', (_event, { id }) => sessions.get(id)?.pipe?.buffer() || '');

    // The window drew this much output: lets a paused shell continue
    ipcMain.on('ssh-ack', (_event, { id, bytes }) => sessions.get(id)?.pipe?.ack(bytes));

    ipcMain.handle('ssh-get-tunnels', (_event, { id }) => sessions.get(id)?.tunnels || []);

    ipcMain.handle('ssh-get-stats', async (_event, { id }) => {
        const client = sessions.get(id)?.conn;
        if (!client) return { error: 'No session' };

        return new Promise((resolve) => {
            client.exec('cat /proc/loadavg; echo "---"; cat /proc/meminfo', (err, stream) => {
                if (err) return resolve({ error: err.message });
                let output = '';
                stream.on('data', (data: Buffer) => (output += data.toString()));
                stream.on('close', () => {
                    try {
                        const [loadStr, memStr] = output.split('---');
                        if (!loadStr || !memStr) return resolve({ error: 'Parse failed' });
                        const load = parseFloat(loadStr.trim().split(' ')[0]);
                        const memTotal = memStr.match(/MemTotal:\s+(\d+)/);
                        const memAvail = memStr.match(/MemAvailable:\s+(\d+)/);
                        const memFree = memStr.match(/MemFree:\s+(\d+)/);
                        const total = memTotal ? parseInt(memTotal[1]) : 0;
                        const avail = memAvail ? parseInt(memAvail[1]) : memFree ? parseInt(memFree[1]) : 0;
                        resolve({
                            success: true,
                            stats: { cpuLoad: load, ramUsed: Math.round((total - avail) / 1024), ramTotal: Math.round(total / 1024) },
                        });
                    } catch (e: any) {
                        resolve({ error: e.message });
                    }
                });
            });
        });
    });
}
