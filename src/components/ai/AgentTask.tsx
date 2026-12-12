'use client';

import React, { useState } from 'react';
import { cn } from '../ui';

/**
 * The steps of an AI task, as shown in the AI chat. The loop runs in the main process: the
 * chat only watches it (through `applyTaskEvent`) and can stop it. Whether a command needs
 * a yes, and the yes itself, are decided there, in a native window.
 */

export interface TaskStep {
    n: number;
    command?: string;
    danger?: string | null;
    state: 'thinking' | 'asking' | 'running' | 'done';
    output?: string;
}

export type TaskEvent =
    | { runId: string; type: 'thinking' | 'running'; step: number }
    | { runId: string; type: 'propose'; step: number; command: string; danger: string | null; ask?: boolean }
    | { runId: string; type: 'output'; step: number; text: string }
    | { runId: string; type: 'done'; text: string }
    | { runId: string; type: 'end'; reason: string };

export interface TaskResult {
    text: string;
    /** The model finished; false when it stopped, was denied or failed. */
    done: boolean;
}

/** One event applied to a task's steps; `result` is set when the task is over. */
export function applyTaskEvent(steps: TaskStep[], ev: TaskEvent): { steps: TaskStep[]; result?: TaskResult } {
    if (ev.type === 'done' || ev.type === 'end') {
        // A step still waiting or running when the task ends is over too: drop its status line
        return {
            steps: steps.filter((x) => x.command).map((x) => (x.state === 'done' ? x : { ...x, state: 'done' as const })),
            result: { text: ev.type === 'done' ? ev.text : ev.reason, done: ev.type === 'done' },
        };
    }
    const rest = steps.filter((x) => x.n !== ev.step);
    const cur = steps.find((x) => x.n === ev.step) ?? { n: ev.step, state: 'thinking' as const };
    const next: TaskStep =
        ev.type === 'propose'
            ? { ...cur, command: ev.command, danger: ev.danger, state: ev.ask === false ? 'running' : 'asking' }
            : ev.type === 'output'
              ? { ...cur, output: ev.text, state: 'done' }
              : { ...cur, state: ev.type };
    return { steps: [...rest, next].sort((a, b) => a.n - b.n) };
}

const label = (s: TaskStep) =>
    s.state === 'thinking' ? 'Choosing the next command…' : s.state === 'asking' ? 'Waiting for you to approve it' : s.state === 'running' ? 'Running…' : null;

/** The commands a task ran; click one to see its output. */
export function TaskSteps({ steps, starting }: { steps: TaskStep[]; starting?: boolean }) {
    const [open, setOpen] = useState<number | null>(null);
    return (
        <ol className="flex flex-col gap-2">
            {starting && !steps.length && <li className="text-[13px] text-muted">Starting…</li>}
            {steps.map((s) => (
                <li key={s.n} className={cn('rounded-md border p-2', s.danger ? 'border-danger/40 bg-danger/5' : 'border-line bg-surface')}>
                    {s.command ? (
                        <button type="button" className="w-full text-left" aria-expanded={open === s.n} onClick={() => setOpen(open === s.n ? null : s.n)} disabled={!s.output}>
                            <code className={cn('block font-mono text-[12.5px] break-all', s.danger ? 'text-danger' : 'text-fg')}>{s.command}</code>
                        </button>
                    ) : null}
                    {label(s) && <p className="text-[12px] text-muted mt-0.5">{label(s)}</p>}
                    {s.output !== undefined && open === s.n && (
                        <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11.5px] text-muted">{s.output || '(no output)'}</pre>
                    )}
                </li>
            ))}
        </ol>
    );
}
