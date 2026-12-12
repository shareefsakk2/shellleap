'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Bot, Square, X } from 'lucide-react';
import { Button, IconButton, cn } from '../ui';

/**
 * Shows an AI task running in this tab. The loop runs in the main process: this panel
 * only watches it and can stop it. A dangerous command (or every one, if the setting is on)
 * is approved in a native window first.
 */

interface Step {
    n: number;
    command?: string;
    danger?: string | null;
    state: 'thinking' | 'asking' | 'running' | 'done';
    output?: string;
}

type Event =
    | { runId: string; type: 'thinking' | 'running'; step: number }
    | { runId: string; type: 'propose'; step: number; command: string; danger: string | null; ask?: boolean }
    | { runId: string; type: 'output'; step: number; text: string }
    | { runId: string; type: 'done'; text: string }
    | { runId: string; type: 'end'; reason: string };

export function AgentTask({ sessionId, goal, onClose, raised }: { sessionId: string; goal: string; onClose: () => void; raised?: boolean }) {
    const [runId, setRunId] = useState<string | null>(null);
    const [steps, setSteps] = useState<Step[]>([]);
    const [result, setResult] = useState<{ text: string; done: boolean } | null>(null);
    const [open, setOpen] = useState<number | null>(null);
    const idRef = useRef<string | null>(null);
    const listRef = useRef<HTMLOListElement>(null);

    useEffect(() => {
        const off = window.electron.on('ai-agent-event', (_e: unknown, ev: Event) => {
            if (ev.runId !== idRef.current) return;
            if (ev.type === 'done' || ev.type === 'end') {
                setResult({ text: ev.type === 'done' ? ev.text : ev.reason, done: ev.type === 'done' });
                // A step still waiting or running when the task ends is over too: drop its status line
                setSteps((s) => s.filter((x) => x.command).map((x) => (x.state === 'done' ? x : { ...x, state: 'done' as const })));
                return;
            }
            setSteps((s) => {
                const rest = s.filter((x) => x.n !== ev.step);
                const cur = s.find((x) => x.n === ev.step) ?? { n: ev.step, state: 'thinking' as const };
                const next: Step =
                    ev.type === 'propose'
                        ? { ...cur, command: ev.command, danger: ev.danger, state: ev.ask === false ? 'running' : 'asking' }
                        : ev.type === 'output'
                          ? { ...cur, output: ev.text, state: 'done' }
                          : { ...cur, state: ev.type };
                return [...rest, next].sort((a, b) => a.n - b.n);
            });
        });
        let cancelled = false;
        window.electron.invoke('ai-agent-start', { sessionId, goal }).then((r: { ok: boolean; runId?: string; error?: string }) => {
            if (cancelled) {
                if (r.runId) window.electron.invoke('ai-agent-stop', { runId: r.runId });
                return;
            }
            if (!r.ok) setResult({ text: r.error ?? 'Couldn’t start.', done: false });
            else {
                idRef.current = r.runId!;
                setRunId(r.runId!);
            }
        });
        return () => {
            cancelled = true;
            off();
            if (idRef.current) window.electron.invoke('ai-agent-stop', { runId: idRef.current });
        };
    }, [sessionId, goal]);

    useEffect(() => {
        listRef.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
    }, [steps.length, result]);

    const running = !!runId && !result;
    const stop = () => runId && window.electron.invoke('ai-agent-stop', { runId });
    const label = (s: Step) =>
        s.state === 'thinking' ? 'Choosing the next command…' : s.state === 'asking' ? 'Waiting for you to approve it' : s.state === 'running' ? 'Running…' : null;

    return (
        <div className={`absolute right-3 ${raised ? 'bottom-16' : 'bottom-3'} z-40 w-[400px] max-w-[calc(100%-24px)] max-h-[70%] flex flex-col rounded-lg bg-overlay border border-line-strong shadow-pop animate-pop`} role="region" aria-label="AI task">
            <div className="flex items-start gap-2.5 p-3 pb-2">
                <Bot size={16} className="text-accent shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-medium text-fg">AI task</p>
                    <p className="text-[13px] text-muted mt-0.5 break-words">{goal}</p>
                    <p className="text-[12px] text-subtle mt-1">Each command’s output is sent to your AI provider.</p>
                </div>
                {running ? (
                    <Button size="sm" variant="ghost" onClick={stop}>
                        <Square size={12} /> Stop
                    </Button>
                ) : (
                    <IconButton size="sm" label="Close" className="-mt-1 -mr-1" onClick={onClose}>
                        <X size={14} />
                    </IconButton>
                )}
            </div>
            <ol ref={listRef} className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-2">
                {!runId && !result && <li className="text-[13px] text-muted">Starting…</li>}
                {steps.map((s) => (
                    <li key={s.n} className={cn('rounded-md border p-2', s.danger ? 'border-danger/40 bg-danger/5' : 'border-line bg-surface')}>
                        {s.command ? (
                            <button
                                type="button"
                                className="w-full text-left"
                                aria-expanded={open === s.n}
                                onClick={() => setOpen(open === s.n ? null : s.n)}
                                disabled={!s.output}
                            >
                                <code className={cn('block font-mono text-[12.5px] break-all', s.danger ? 'text-danger' : 'text-fg')}>{s.command}</code>
                            </button>
                        ) : null}
                        {label(s) && <p className="text-[12px] text-muted mt-0.5">{label(s)}</p>}
                        {s.output !== undefined && open === s.n && (
                            <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11.5px] text-muted">{s.output || '(no output)'}</pre>
                        )}
                    </li>
                ))}
                {result && (
                    <li className={cn('text-[13px] whitespace-pre-wrap break-words', result.done ? 'text-fg' : 'text-muted')}>{result.text}</li>
                )}
            </ol>
        </div>
    );
}
