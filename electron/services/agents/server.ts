import net from 'net';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { app } from 'electron';
import { dataDir, isVaultUnlocked, onVaultLock } from '../storage';
import { audit } from '../ai/audit';
import { authenticate, registry, touch } from './registry';
import { blocked } from './toolkit';
import { workSource } from '../stopWork';
import { callTool, toolList } from './tools';
import * as streams from './streams';
import { closeAgent, closeAll as closeAllHosts } from './pool';
import { closeForwardsWhere } from './changes';

/**
 * The local MCP endpoint. Agents reach it through mcp-bridge.js (started by the agent's
 * MCP client), which sends the agent's token as its first line and then passes JSON-RPC
 * messages through, one per line. The socket lives in a folder only this user can open.
 */

export const LATEST = '2025-11-25';
export const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];

const AUTH_TIMEOUT_MS = 5000;
const MAX_LINE = 1024 * 1024;
/** Each Claude/Codex session opens its own connection, and people run many at once. */
const MAX_CONNECTIONS = 50;

const INSTRUCTIONS =
    'ShellLeap gives access to servers the person saved in ShellLeap. Start with list_hosts; each host shows your access: "read only", "ask before changes", "full control", or "not decided" (using it asks the person once). Reading needs no approval. With "ask before changes", every change (run_command, write_file, transfers, forwards, typing in a terminal) opens a window in ShellLeap that shows the command or change, and waits for the person; only read-only commands can be allowed for 15 minutes. With "full control", changes run without asking. Secrets ShellLeap recognises are replaced with [REDACTED], but it can miss some; never write [REDACTED] back into a file. The person’s local terminal tabs on this computer appear in list_sessions as "This computer (tab N)"; only read_terminal and send_to_terminal work there, with their own level. Never ask the person for passwords or keys.';

interface Conn {
    id: string;
    sock: net.Socket;
    agentId?: string;
    agentName?: string;
    /** Kept only until the token is accepted: while ShellLeap is locked it can't be checked yet. */
    token?: string;
    refused?: string;
    inflight: Map<string | number, AbortController>;
    /** Requests the client cancelled: per the spec these get no reply. */
    cancelled: Set<string | number>;
    since: number;
    calls: number;
}

const conns = new Map<string, Conn>();
/** Agents stay connected through a lock, as before; anything else that cuts them off drops them. */
const mayStay = (c: Conn) => !isVaultUnlocked() || (c.agentId ? !blocked(c.agentId).why : registry().enabled && !registry().paused);
workSource(() => [...conns.values()].map((c) => ({ allowed: () => mayStay(c), stop: (why) => drop(c, why) })));
const listeners = new Set<() => void>();
let server: net.Server | null = null;
let listening = '';

export function onServerChange(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => { try { fn(); } catch { /* listener */ } });

/* ------------------------------------------------------------------ */
/* Where the socket lives                                              */
/* ------------------------------------------------------------------ */

const instanceHash = () => crypto.createHash('sha256').update(dataDir()).digest('hex').slice(0, 12);

/** A private folder (0700, ours) for the socket. Short, because socket paths are limited to ~100 bytes. */
function socketDir(): string {
    const base = process.env.XDG_RUNTIME_DIR && fs.existsSync(process.env.XDG_RUNTIME_DIR) ? process.env.XDG_RUNTIME_DIR : os.tmpdir();
    const dir = path.join(base, `shellleap-${instanceHash()}`);
    try {
        fs.mkdirSync(dir, { mode: 0o700 });
    } catch (e: any) {
        if (e.code !== 'EEXIST') throw e;
    }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${dir} is not a folder`);
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`${dir} belongs to another user`);
    if (st.mode & 0o077) fs.chmodSync(dir, 0o700);
    return dir;
}

export function socketPath(): string {
    if (process.platform === 'win32') return `\\\\.\\pipe\\shellleap-${instanceHash()}`;
    return path.join(socketDir(), 'agent.sock');
}

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

function send(c: Conn, msg: object) {
    if (c.sock.destroyed || !c.sock.writable) return;
    c.sock.write(JSON.stringify(msg) + '\n');
}
const reply = (c: Conn, id: any, result: object) => send(c, { jsonrpc: '2.0', id, result });
const fail = (c: Conn, id: any, code: number, message: string) => send(c, { jsonrpc: '2.0', id, error: { code, message } });

const PERMANENT = /Unknown agent token|revoked/;

/** Accept the token, or say why not. Locked, paused or off may pass later; a bad token never does. */
function authorize(c: Conn): string | null {
    if (c.agentId) return null;
    if (c.refused) return c.refused;
    const r = authenticate(c.token ?? '');
    if ('error' in r) {
        if (PERMANENT.test(r.error)) {
            c.token = undefined;
            c.refused = /revoked/.test(r.error) ? `${r.error} Pair it again in ShellLeap → Settings → AI and agents.` : `${r.error} Check the token in this agent’s MCP settings, or pair it again in ShellLeap → Settings → AI and agents.`;
            audit({ actor: 'unknown agent', action: 'agent:connect', decision: 'denied', reason: r.error });
            setTimeout(() => drop(c), 30_000).unref();
            return c.refused;
        }
        return r.error;
    }
    c.token = undefined;
    c.agentId = r.agent.id;
    c.agentName = r.agent.name;
    touch(r.agent.id);
    audit({ actor: r.agent.name, action: 'agent:connect', decision: 'allowed' });
    changed();
    return null;
}

async function handleMessage(c: Conn, msg: any) {
    if (Array.isArray(msg)) return fail(c, null, -32600, 'Batches are not supported');
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return fail(c, msg?.id ?? null, -32600, 'Invalid request');
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    if (typeof method !== 'string') return; // a response to something we never sent

    if (c.refused) {
        if (isRequest) fail(c, id, -32001, c.refused);
        return;
    }

    switch (method) {
        case 'initialize': {
            const asked = params?.protocolVersion;
            reply(c, id, {
                protocolVersion: SUPPORTED.includes(asked) ? asked : LATEST,
                capabilities: { tools: { listChanged: false } },
                serverInfo: { name: 'shellleap', title: 'ShellLeap', version: app.getVersion() },
                instructions: INSTRUCTIONS,
            });
            return;
        }
        case 'ping':
            if (isRequest) reply(c, id, {});
            return;
        case 'tools/list':
            if (isRequest) reply(c, id, { tools: toolList() });
            return;
        case 'tools/call': {
            if (!isRequest) return;
            const why = authorize(c);
            if (why) return reply(c, id, { content: [{ type: 'text', text: why }], isError: true });
            if (c.inflight.has(id)) return fail(c, id, -32600, 'Duplicate request id');
            const name = params?.name;
            if (typeof name !== 'string') return fail(c, id, -32602, 'Missing tool name');
            const ctl = new AbortController();
            c.inflight.set(id, ctl);
            c.calls++;
            changed();
            try {
                const r = await callTool(c.agentId!, c.id, name, params?.arguments ?? {}, ctl.signal);
                if (!c.cancelled.has(id)) reply(c, id, { content: [{ type: 'text', text: r.text }], isError: r.isError });
            } catch (e) {
                console.warn('[Agents] Tool failed:', name, (e as Error)?.message);
                if (!c.cancelled.has(id)) reply(c, id, { content: [{ type: 'text', text: 'ShellLeap could not run that tool.' }], isError: true });
            } finally {
                c.cancelled.delete(id);
                c.inflight.delete(id);
                changed();
            }
            return;
        }
        case 'notifications/cancelled': {
            const ctl = c.inflight.get(params?.requestId);
            if (ctl) {
                c.cancelled.add(params.requestId);
                ctl.abort();
            }
            return;
        }
        default:
            if (method.startsWith('notifications/')) return;
            if (isRequest) fail(c, id, -32601, `Method not found: ${method.slice(0, 60)}`);
    }
}

/* ------------------------------------------------------------------ */
/* Connections                                                         */
/* ------------------------------------------------------------------ */

function drop(c: Conn, why?: string) {
    if (!conns.has(c.id)) return;
    conns.delete(c.id);
    for (const ctl of c.inflight.values()) ctl.abort();
    c.inflight.clear();
    streams.endWhere((s) => s.connId === c.id, why || 'the agent disconnected');
    closeForwardsWhere((f) => f.connId === c.id);
    if (c.agentId && ![...conns.values()].some((o) => o.agentId === c.agentId)) closeAgent(c.agentId);
    if (c.agentName) audit({ actor: c.agentName, action: 'agent:disconnect', decision: 'allowed', reason: why });
    if (!c.sock.destroyed) c.sock.destroy();
    changed();
}

function accept(sock: net.Socket) {
    if (conns.size >= MAX_CONNECTIONS) {
        sock.destroy();
        return;
    }
    const c: Conn = { id: crypto.randomUUID(), sock, inflight: new Map(), cancelled: new Set(), since: Date.now(), calls: 0 };
    conns.set(c.id, c);
    let buf = '';
    let authed = false;
    const authTimer = setTimeout(() => !authed && drop(c), AUTH_TIMEOUT_MS);
    // A token that never gets accepted (locked, off, paused) doesn't hold a slot for long
    setTimeout(() => !c.agentId && drop(c, 'never authorised'), 10 * 60_000).unref();

    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
        buf += chunk;
        if (buf.length > MAX_LINE && !buf.slice(0, MAX_LINE).includes('\n')) return drop(c, 'sent a message over 1 MB');
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).replace(/\r$/, '');
            buf = buf.slice(nl + 1);
            if (!line.trim()) continue;
            if (!authed) {
                authed = true;
                clearTimeout(authTimer);
                try {
                    c.token = String(JSON.parse(line)?.token ?? '').slice(0, 200);
                } catch { /* not JSON */ }
                authorize(c);
                changed();
                continue;
            }
            let msg: any;
            try {
                msg = JSON.parse(line);
            } catch {
                fail(c, null, -32700, 'Parse error');
                continue;
            }
            handleMessage(c, msg).catch((e) => console.warn('[Agents] Request failed:', (e as Error)?.message));
        }
    });
    sock.on('close', () => drop(c));
    sock.on('error', () => drop(c));
}

/* ------------------------------------------------------------------ */
/* Control                                                             */
/* ------------------------------------------------------------------ */

export function startServer() {
    if (server) return;
    const where = socketPath();
    if (process.platform !== 'win32') {
        // A socket left by a crash; the single-instance lock means nobody else is using it
        try {
            const st = fs.lstatSync(where);
            if (st.isSocket()) fs.unlinkSync(where);
            else throw new Error(`${where} exists and is not a socket`);
        } catch (e: any) {
            if (e.code !== 'ENOENT') throw e;
        }
    }
    const s = net.createServer({ allowHalfOpen: false }, accept);
    s.on('error', (e) => console.error('[Agents] server error:', e.message));
    s.listen(where, () => {
        if (process.platform !== 'win32') fs.chmodSync(where, 0o600);
        listening = where;
    });
    server = s;
}

export function stopServer() {
    for (const c of [...conns.values()]) drop(c, 'ShellLeap is closing');
    server?.close();
    server = null;
    if (listening && process.platform !== 'win32') fs.rmSync(listening, { force: true });
    listening = '';
}

export function connectedAgents(): { agentId: string; name: string; since: number; calls: number; busy: number }[] {
    return [...conns.values()].filter((c) => c.agentId).map((c) => ({ agentId: c.agentId!, name: c.agentName!, since: c.since, calls: c.calls, busy: c.inflight.size }));
}

// Locking stops every call (each one checks the lock) and closes agent SSH connections,
// but keeps agents connected so they work again after unlock without being restarted.
onVaultLock(() => {
    for (const c of conns.values()) for (const ctl of c.inflight.values()) ctl.abort();
    closeAllHosts();
});
