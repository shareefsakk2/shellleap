import net from 'net';
import crypto from 'crypto';
import { onVaultLock } from '../storage';
import { registerForwardedPorts, reservedModelPorts } from '../localPorts';
import { connection } from './pool';
import { Tool, ToolRefused, HOST, str, int, schema, approve, visible, recheck, standing } from './toolkit';
import { workSource } from '../stopWork';

/** Local port forwards opened by agents. */

export interface Forward {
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
    /** Throws when the agent may no longer have it open. */
    still: () => void;
}
export const FORWARD_LIFETIME = 60 * 60_000;
export const forwards = new Map<string, Forward>();
workSource(() => [...forwards.values()].map((f) => ({ allowed: () => (f.still(), true), stop: () => closeForward(f) })));

export function closeForward(f: Forward) {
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

export const FORWARD_TOOLS: Tool[] = [
    {
        name: 'open_forward',
        title: 'Open port forward',
        description:
            'Forward a port on this computer (127.0.0.1 only) to a host and port reachable from the server, like ssh -L. Returns the local port. Closes after an hour, or on close_forward, Stop all, lock, or when the agent disconnects. Asks the person first, unless they gave full control.',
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
            recheck(ctx);
            const still = standing(ctx, 2);
            const agentId = ctx.agent.id;
            const hostId = ctx.host!.id;
            const sockets = new Set<net.Socket>();
            const server = net.createServer((sock) => {
                // Each new connection checks access again: lock, Stop all, revoke, a lowered grant
                try {
                    still();
                } catch {
                    sock.destroy();
                    closeForwardsWhere((x) => x.agentId === agentId && x.hostId === hostId);
                    return;
                }
                sockets.add(sock);
                sock.on('close', () => sockets.delete(sock));
                c.client.forwardOut('127.0.0.1', 0, toHost, a.remote_port, (err, ch) => {
                    if (err) return sock.destroy();
                    if (sock.destroyed) return ch.close(); // closed while the server was answering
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
            try {
                recheck(ctx); // access may have gone while the port was being opened
            } catch (e) {
                server.close();
                for (const sock of sockets) sock.destroy();
                throw e;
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
                still,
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
];
