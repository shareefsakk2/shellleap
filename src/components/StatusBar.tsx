'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Terminal, Folder, Activity, MemoryStick, ArrowLeftRight, SquareTerminal, Bot } from 'lucide-react';
import { useSessionStore } from '@/stores/sessionStore';
import { useHostStore } from '@/stores/hostStore';
import { useConnectionStore, stateLabel } from '@/stores/connectionStore';
import { StatusDot } from './StatusDot';
import { subscribeAgents, subscribeActivity, useAgents, useAgentActivity } from '@/lib/agents';
import { AgentActivity } from './ai/AgentActivity';
import { cn } from './ui';

interface Stats {
    cpuLoad?: number;
    ramUsed?: number;
    ramTotal?: number;
}

const formatDuration = (ms: number) => {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

/** Facts about the active tab on the left; totals and version on the right. */
export function StatusBar() {
    const pathname = usePathname() || '/';
    const sessions = useSessionStore((s) => s.sessions);
    const activeId = useSessionStore((s) => s.activeSessionId);
    const hosts = useHostStore((s) => s.hosts);
    const connections = useConnectionStore((s) => s.connections);
    const allTunnels = useConnectionStore((s) => s.tunnels);
    const [now, setNow] = useState(Date.now());
    const [stats, setStats] = useState<Stats | null>(null);
    const [appVersion, setAppVersion] = useState('');

    const onSessions = pathname === '/' || pathname === '/index.html';
    const active = onSessions ? sessions.find((s) => s.id === activeId) : undefined;
    const conn = active ? connections[active.id] : undefined;
    const host = active ? hosts.find((h) => h.id === active.hostId) : undefined;
    const connected = conn?.state === 'connected';
    const tunnels = active && connected ? allTunnels[active.id] || [] : [];
    const tunnelErrors = tunnels.filter((t) => t.state === 'error').length;
    const describe = (t: (typeof tunnels)[number]) =>
        (t.type === 'dynamic'
            ? `SOCKS proxy on localhost:${t.srcPort}`
            : t.type === 'local'
              ? `localhost:${t.srcPort} → ${t.dstHost}:${t.dstPort}`
              : `server port ${t.srcPort} → ${t.dstHost}:${t.dstPort} here`) +
        ` (${t.state === 'error' ? t.message || 'failed' : t.state === 'active' ? 'on' : 'starting'})`;

    const sshCount = sessions.filter((s) => s.type === 'ssh').length;
    const sftpCount = sessions.filter((s) => s.type === 'sftp').length;
    const localCount = sessions.filter((s) => s.type === 'local').length;
    const liveCount = sessions.filter((s) => connections[s.id]?.state === 'connected').length;

    const agents = useAgents((s) => s.status);
    const actAgents = useAgents((s) => s.act);
    useEffect(() => (subscribeAgents(), subscribeActivity()), []);
    const activityOpen = useAgentActivity((s) => s.open);
    const setActivityOpen = useAgentActivity((s) => s.setOpen);
    const agentCalls = useAgentActivity((s) => s.calls);
    const runningCalls = agentCalls.filter((c) => !c.endedAt).length;
    const waitingCalls = agentCalls.filter((c) => !c.endedAt && c.waiting).length;
    const agentConns = agents?.connected ?? [];
    const agentNames = [...new Set(agentConns.map((c) => c.name))];

    useEffect(() => {
        window.electron?.invoke('get-app-version').then((v: string) => setAppVersion(v)).catch(() => {}); /* optional: the version just stays hidden */
    }, []);

    // Tick the connection timer only while something is connected
    useEffect(() => {
        if (!connected) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [connected]);

    // Remote load and memory for the active SSH tab, only while connected
    const statsId = active?.id;
    const statsType = active?.type;
    useEffect(() => {
        setStats(null);
        if (!statsId || statsType !== 'ssh' || !connected) return;
        let alive = true;
        const poll = async () => {
            try {
                const res = await window.electron.invoke('ssh-get-stats', { id: statsId });
                if (alive && res?.success) setStats(res.stats);
            } catch {
                /* stats are optional */
            }
        };
        poll();
        const t = setInterval(poll, 5000);
        return () => {
            alive = false;
            clearInterval(t);
        };
    }, [statsId, statsType, connected]);

    return (
        <footer className="h-7 shrink-0 flex items-center justify-between gap-4 px-4 bg-surface text-[12px] text-muted select-none tabular-nums">
            <div className="flex items-center gap-4 min-w-0">
                {active ? (
                    <>
                        <span className="flex items-center gap-1.5">
                            <StatusDot state={conn?.state ?? 'idle'} />
                            <span className={conn?.state === 'error' ? 'text-danger' : 'text-fg'}>{stateLabel[conn?.state ?? 'idle']}</span>
                        </span>
                        {host && (
                            <span className="font-mono shrink-0">
                                {host.username}@{host.address}
                                {host.port && host.port !== 22 ? `:${host.port}` : ''}
                            </span>
                        )}
                        {connected && conn?.connectedAt && <span title="Connected for">{formatDuration(now - conn.connectedAt)}</span>}
                        {!connected && conn?.message && <span className="truncate">{conn.message}</span>}
                        {tunnels.length > 0 && (
                            <span
                                className={tunnelErrors ? 'flex items-center gap-1 text-danger' : 'flex items-center gap-1'}
                                title={tunnels.map(describe).join('\n')}
                            >
                                <ArrowLeftRight size={11} />
                                {tunnelErrors ? `${tunnelErrors} of ${tunnels.length} forwards failed` : `${tunnels.length} ${tunnels.length === 1 ? 'forward' : 'forwards'}`}
                            </span>
                        )}
                        {stats && (
                            <>
                                <span className="flex items-center gap-1" title="Load average (1 min)">
                                    <Activity size={11} /> {stats.cpuLoad?.toFixed(2) ?? '–'}
                                </span>
                                <span className="flex items-center gap-1" title="Memory used / total">
                                    <MemoryStick size={11} /> {stats.ramUsed ?? '–'} / {stats.ramTotal ?? '–'} MB
                                </span>
                            </>
                        )}
                    </>
                ) : (
                    <span>{sessions.length === 0 ? 'No open sessions' : `${liveCount} of ${sessions.length} connected`}</span>
                )}
            </div>

            <div className="flex items-center gap-4 shrink-0">
                {(agentConns.length > 0 || agentCalls.length > 0) && (
                    <span className="flex items-center gap-2 text-fg" title={agentConns.length ? `Connected: ${agentNames.join(', ')}${agents?.streams ? `\n${agents.streams} log ${agents.streams === 1 ? 'stream' : 'streams'} open` : ''}` : undefined}>
                        <Bot size={12} className={agentConns.length ? 'text-success' : 'text-subtle'} />
                        {agentConns.length === 0 ? 'No agents connected' : agentNames.length === 1 ? `${agentNames[0]} connected` : `${agentNames.length} agents connected`}
                        <button
                            className={cn('rounded px-1.5 hover:bg-hover', waitingCalls ? 'text-warning' : 'text-fg', activityOpen && 'bg-hover')}
                            aria-expanded={activityOpen}
                            onClick={() => setActivityOpen(!activityOpen)}
                        >
                            {waitingCalls ? `Activity (${waitingCalls} waiting for you)` : runningCalls ? `Activity (${runningCalls} running)` : 'Activity'}
                        </button>
                        {agentConns.length > 0 && <button className="rounded px-1.5 text-danger hover:bg-danger/10" onClick={() => actAgents('agents-stop-all').catch((e) => console.warn('[Agents] Stop all failed:', (e as Error)?.message))}>
                            Stop all
                        </button>}
                    </span>
                )}
                <AgentActivity />
                {sshCount > 0 && (
                    <span className="flex items-center gap-1" title="SSH tabs">
                        <Terminal size={11} className="text-ssh" /> {sshCount}
                    </span>
                )}
                {sftpCount > 0 && (
                    <span className="flex items-center gap-1" title="SFTP tabs">
                        <Folder size={11} className="text-sftp" /> {sftpCount}
                    </span>
                )}
                {localCount > 0 && (
                    <span className="flex items-center gap-1" title="Local terminal tabs">
                        <SquareTerminal size={11} className="text-muted" /> {localCount}
                    </span>
                )}
                {appVersion && <span className="text-subtle">v{appVersion}</span>}
            </div>
        </footer>
    );
}
