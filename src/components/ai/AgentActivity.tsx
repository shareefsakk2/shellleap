'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleAlert, Hand, Loader2, X } from 'lucide-react';
import { cn, IconButton } from '../ui';
import { useAgentActivity, useAgents, LiveCall } from '@/lib/agents';

/**
 * Live view of what agents are doing: calls running now, waiting for you, and the last
 * ones that finished. Opened from the footer. Memory only; the Activity log in Settings
 * is the permanent record.
 */

function clock(at: number) {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function took(c: LiveCall, now: number) {
    const ms = (c.endedAt ?? now) - c.startedAt;
    return ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

function Row({ c, now }: { c: LiveCall; now: number }) {
    const running = !c.endedAt;
    const icon = c.waiting ? (
        <Hand size={14} className="text-warning" />
    ) : running ? (
        <Loader2 size={14} className="text-accent animate-spin motion-reduce:animate-none" />
    ) : c.result === 'ok' ? (
        <Check size={14} className="text-success" />
    ) : (
        <CircleAlert size={14} className="text-danger" />
    );
    return (
        <li className={cn('flex gap-2.5 px-4 py-2.5 border-b border-line last:border-b-0', c.waiting && 'bg-warning-soft')}>
            <span className="mt-0.5 shrink-0">{icon}</span>
            <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2 min-w-0">
                    <span className="text-[13px] font-medium text-fg">{c.title}</span>
                    {c.host && <span className="text-[13px] text-muted [overflow-wrap:anywhere]">on {c.host}</span>}
                </div>
                {c.detail && <div className="mt-0.5 font-mono text-[12px] text-muted line-clamp-2 [overflow-wrap:anywhere]">{c.detail}</div>}
                {c.waiting && <div className="mt-1 text-[12px] text-warning">Waiting for you in a ShellLeap window</div>}
                {!running && c.result !== 'ok' && c.reason && <div className="mt-1 text-[12px] text-danger line-clamp-3">{c.reason}</div>}
                <div className="mt-1 text-[11px] text-subtle tabular-nums">
                    {c.agent} · {clock(c.startedAt)} · {running ? `running ${took(c, now)}` : took(c, now)}
                </div>
            </div>
        </li>
    );
}

export function AgentActivity() {
    const open = useAgentActivity((s) => s.open);
    const setOpen = useAgentActivity((s) => s.setOpen);
    const calls = useAgentActivity((s) => s.calls);
    const act = useAgents((s) => s.act);
    const anyConnected = useAgents((s) => (s.status?.connected ?? []).length > 0);
    const [now, setNow] = useState(Date.now());

    const active = useMemo(() => calls.filter((c) => !c.endedAt).sort((a, b) => Number(!!b.waiting) - Number(!!a.waiting) || a.startedAt - b.startedAt), [calls]);
    const done = useMemo(() => calls.filter((c) => c.endedAt).slice(-100).reverse(), [calls]);

    // Tick running times only while something runs and the panel is open
    useEffect(() => {
        if (!open || !active.length) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [open, active.length]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, setOpen]);

    if (!open || typeof document === 'undefined') return null;
    return createPortal(
        <aside
            role="dialog"
            aria-label="Agent activity"
            className="fixed right-3 bottom-9 z-[120] flex w-[420px] max-w-[calc(100vw-24px)] max-h-[min(640px,calc(100vh-96px))] flex-col rounded-xl border border-line-strong bg-overlay shadow-pop animate-pop"
        >
            <header className="flex items-center gap-2 px-4 h-11 border-b border-line shrink-0">
                <h2 className="text-[14px] font-medium text-fg flex-1">Agent activity</h2>
                {anyConnected && (
                    <button
                        className="rounded-md px-2 h-7 text-[13px] text-danger hover:bg-danger/10"
                        onClick={() => act('agents-stop-all').catch((e) => console.warn('[Agents] Stop all failed:', (e as Error)?.message))}
                    >
                        Stop all
                    </button>
                )}
                <IconButton label="Close" onClick={() => setOpen(false)}>
                    <X size={15} />
                </IconButton>
            </header>
            <div className="overflow-y-auto min-h-0">
                {active.length > 0 && (
                    <section aria-label="Running now">
                        <h3 className="px-4 pt-3 pb-1 text-[12px] font-medium text-muted">Now</h3>
                        <ul>{active.map((c) => <Row key={c.id} c={c} now={now} />)}</ul>
                    </section>
                )}
                {done.length > 0 && (
                    <section aria-label="Finished">
                        <h3 className="px-4 pt-3 pb-1 text-[12px] font-medium text-muted">Earlier</h3>
                        <ul>{done.map((c) => <Row key={c.id} c={c} now={now} />)}</ul>
                    </section>
                )}
                {calls.length === 0 && (
                    <p className="px-4 py-8 text-center text-[13px] text-muted">
                        Nothing yet. Each request an agent makes shows up here as it happens.
                    </p>
                )}
            </div>
            <footer className="px-4 py-2.5 border-t border-line text-[12px] text-subtle shrink-0">
                Shows this session only and clears when ShellLeap locks. The full record is in Settings → AI and agents → Activity log.
            </footer>
        </aside>,
        document.body
    );
}
