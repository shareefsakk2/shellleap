import { Client, SFTPWrapper } from 'ssh2';
import { openChain, connectClient, describeError, ConnectContext, DEFAULT_TIMING, Target } from '../connect';
import type { Prompter } from '../prompts';
import { onVaultLock } from '../storage';
import { buildTarget, findHost } from '../ai/vault';
import { ask } from './approvals';
import { registry } from './registry';

/**
 * SSH connections used only for agent work: one per agent and host, separate from the
 * person's own tabs, closed when idle, on lock, on Stop all and on revoke. A new server
 * key is shown to the person in a native window (main process, so no page can answer it);
 * a changed key, or a login that needs typing, fails instead.
 */

const IDLE_MS = 5 * 60_000;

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
}

const conns = new Map<string, Conn>();
const connecting = new Map<string, Promise<Conn>>();
const listeners = new Set<() => void>();

export function onPoolChange(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

/**
 * New server keys: ask the person, who sees the fingerprint and trusts it or not.
 * Changed keys are never accepted here (the verifier refuses them whatever the answer).
 * Typed logins fail with a message the agent can pass on.
 */
function agentPrompter(agentId: string, hostId: string): Prompter {
    return {
        hostKey: async (q) => {
            if (q.status !== 'new') return false;
            const agent = registry().agents.find((a) => a.id === agentId);
            // A jump host's key comes through here too: name the saved host only when it's that one
            const saved = findHost(hostId);
            const label = saved && String(saved.address).toLowerCase() === q.host.toLowerCase() ? saved.label : q.host;
            const where = q.port === 22 ? q.host : `${q.host}:${q.port}`;
            return ask({
                key: `hostkey:${agentId}:${where}:${q.fingerprint}`,
                title: 'Trust this server?',
                message: `${agent?.name || 'An agent'} wants to connect to ${label === q.host ? where : `${label} (${where})`}, and ShellLeap hasn't seen this server's key before.`,
                detail: `${q.keyType} key fingerprint:\n${q.fingerprint}\n\nTrust it only if this is the server you expect. If you're unsure, compare it with the fingerprint on the server (ssh-keygen -lf /etc/ssh/ssh_host_*_key.pub). ShellLeap remembers the key for your own connections too.`,
                allowLabel: 'Trust and connect',
            });
        },
        keyboard: async () => null,
    };
}

function hasSavedLogin(t: Target): boolean {
    return !!(t.password || t.privateKey || t.useAgent) && (!t.jumpHost || hasSavedLogin(t.jumpHost));
}

async function open(agentId: string, hostId: string): Promise<Conn> {
    const target = buildTarget(hostId, true);
    if (!hasSavedLogin(target)) throw new Error('This host has no saved login. Agents only use saved logins; add one (or an agent login) in the host’s settings.');
    const ctx: ConnectContext = {};
    const base = { timing: { ...DEFAULT_TIMING, readyTimeout: 15_000 }, prompter: agentPrompter(agentId, hostId), ctx, noCache: true };
    let chain: { sock?: any; jumps: Client[] } = { jumps: [] };
    try {
        chain = await openChain(target, base);
        const client = await connectClient(target, { ...base, sock: chain.sock });
        const c: Conn = { key: `${agentId}:${hostId}`, agentId, hostId, client, jumps: chain.jumps, lastUsed: Date.now(), busy: 0, closed: false };
        const drop = () => close(c);
        client.on('close', drop);
        client.on('error', drop);
        conns.set(c.key, c);
        changed();
        return c;
    } catch (e: any) {
        chain.jumps.forEach((j) => j.end());
        let msg = describeError(e, ctx);
        if (/not trusted/.test(msg)) msg = 'The person didn’t trust this server’s key (or didn’t answer in time). Ask them to check it, then try again.';
        if (/cancelled/i.test(msg)) msg = 'This login needs someone to type a password or code, which agents can’t do. Save a login for the host first.';
        throw new Error(msg);
    }
}

function close(c: Conn) {
    if (c.closed) return;
    c.closed = true;
    if (conns.get(c.key) === c) conns.delete(c.key);
    try { c.client.end(); } catch { /* gone */ }
    c.jumps.forEach((j) => { try { j.end(); } catch { /* gone */ } });
    changed();
}

export async function connection(agentId: string, hostId: string): Promise<Conn> {
    const key = `${agentId}:${hostId}`;
    const have = conns.get(key);
    if (have && !have.closed) {
        have.lastUsed = Date.now();
        return have;
    }
    let p = connecting.get(key);
    if (!p) {
        p = open(agentId, hostId).finally(() => connecting.delete(key));
        connecting.set(key, p);
    }
    return p;
}

export interface ExecResult {
    stdout: string;
    stderr: string;
    code: number | null;
    truncated: boolean;
    timedOut: boolean;
}

/** Run one command with no terminal, a time limit and an output cap. */
export async function exec(agentId: string, hostId: string, command: string, opts: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<ExecResult> {
    if (opts.signal?.aborted) throw new Error('Cancelled');
    const c = await connection(agentId, hostId);
    if (opts.signal?.aborted) throw new Error('Cancelled');
    c.busy++;
    changed();
    try {
        return await new Promise<ExecResult>((resolve, reject) => {
            c.client.exec(command, (err, stream) => {
                if (err) return reject(new Error(`Could not run the command: ${err.message}`));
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
                const stop = () => {
                    try { stream.signal('KILL'); } catch { /* not supported */ }
                    try { stream.close(); } catch { /* closed */ }
                };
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
                    clearTimeout(timer);
                    opts.signal?.removeEventListener('abort', onAbort);
                    // A cut output ends on its last whole line, so it never ends on part of a secret
                    const text = (b: Buffer[]) => {
                        const t = Buffer.concat(b).toString('utf8');
                        return truncated || timedOut ? t.slice(0, t.lastIndexOf('\n') + 1) : t;
                    };
                    resolve({ stdout: text(out), stderr: text(errOut), code: code ?? null, truncated, timedOut });
                });
            });
        });
    } finally {
        c.busy--;
        c.lastUsed = Date.now();
        changed();
    }
}

/** A long-running command whose output arrives in pieces (stream_log). */
export async function spawn(agentId: string, hostId: string, command: string, onData: (s: string) => void, onEnd: () => void): Promise<() => void> {
    const c = await connection(agentId, hostId);
    c.busy++;
    changed();
    return new Promise((resolve, reject) => {
        c.client.exec(command, (err, stream) => {
            if (err) {
                c.busy--;
                changed();
                return reject(new Error(`Could not start: ${err.message}`));
            }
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
            stream.on('close', end);
            resolve(() => {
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
}

export function closeAll() {
    for (const c of [...conns.values()]) close(c);
}

export function activeConnections(): { agentId: string; hostId: string; busy: number }[] {
    return [...conns.values()].map((c) => ({ agentId: c.agentId, hostId: c.hostId, busy: c.busy }));
}

setInterval(() => {
    const now = Date.now();
    for (const c of [...conns.values()]) if (c.busy === 0 && now - c.lastUsed > IDLE_MS) close(c);
}, 30_000).unref();

onVaultLock(closeAll);
