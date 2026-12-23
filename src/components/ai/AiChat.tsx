'use client';

import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Terminal as XTerm } from '@xterm/xterm';
import { AlertTriangle, ArrowUp, Bot, KeyRound, Loader2, MessageSquare, ShieldCheck, Square } from 'lucide-react';
import { Button, ConfirmDialog, Drawer, IconButton, Kbd, cn } from '../ui';
import { aiCall, AiRequest, Prepared, recentLines, RunResult } from '@/lib/ai';
import { Answer, Marked, Question, REDACTED, TextResult } from './AiDialog';
import { applyTaskEvent, TaskEvent, TaskResult, TaskStep, TaskSteps } from './AgentTask';
import { Markdown } from './markdown';

/**
 * The one AI chat of a terminal: every answer, explanation, summary, question and task of
 * that terminal goes into one thread here. It opens empty; nothing goes to a model until
 * the person picks a suggestion or sends a question.
 *
 * All state lives in this component, above the Drawer: hiding the drawer (Esc) unmounts its
 * contents but keeps the conversation, and a task keeps running.
 */

export interface AiChatHandle {
    /** Show the chat without sending anything. */
    open: () => void;
    /** Show the chat and send this request, added to the thread under `heading`. */
    request: (heading: string, req: AiRequest) => void;
    /** Show the chat and start an AI task. */
    task: (goal: string) => void;
}

interface Props {
    term: React.MutableRefObject<XTerm | null>;
    sessionId: string;
    hostId?: string;
    /** The server's name, shown after the title. */
    subtitle?: string;
    /** The Ctrl+I bar is open along the bottom. */
    raised?: boolean;
    /** Put a command at the prompt (never run). */
    onInsert: (command: string) => void;
    /** Type a password or key in the terminal without it going to AI. */
    onSecret: (value: string, enter: boolean) => void;
    /** Hand focus back to the terminal. */
    onFocusTerm: () => void;
    onOpenChange?: (open: boolean) => void;
    onTaskRunning?: (running: boolean) => void;
}

type AskStep =
    | { at: 'preparing' }
    | { at: 'preview'; p: Prepared }
    | { at: 'running'; p: Prepared }
    | { at: 'answer'; p: Prepared; r: TextResult }
    | { at: 'error'; message: string }
    | { at: 'cancelled' };

interface AskItem {
    kind: 'ask';
    id: number;
    heading?: string;
    question?: string;
    step: AskStep;
}

interface TaskItem {
    kind: 'task';
    id: number;
    /** What the person typed. */
    typed: string;
    /** The whole chain of goals, for a follow-up: the first goal, then each continuation. */
    chain: string;
    runId?: string;
    steps: TaskStep[];
    result?: TaskResult;
}

type Item = AskItem | TaskItem;

const SUGGESTIONS: { label: string; purpose: 'summarise' | 'ask' }[] = [
    { label: 'Summarise recent output', purpose: 'summarise' },
    { label: 'Explain the last error', purpose: 'ask' },
    { label: 'What should I check next?', purpose: 'ask' },
    { label: 'Anything risky in this output?', purpose: 'ask' },
];

/** How much terminal output goes with a question or summary. */
const RECENT = 400;
/** agentMode keeps the first 2000 characters of a goal. */
const GOAL_MAX = 1990;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);

/**
 * A follow-up to a finished task, as a new task: agentMode has no way to continue a run, so
 * the earlier goal and its result go along as context. The new request always fits whole.
 */
export function continueGoal(earlier: string, result: string, now: string): string {
    const n = clip(now.trim(), 1000);
    const room = GOAL_MAX - n.length - 40;
    const e = clip(earlier.trim(), Math.floor(room * 0.35));
    const r = clip(result.trim().replace(/\s*\n\s*/g, ' '), room - e.length);
    return `Earlier task: ${e}\nResult: ${r}\nNow: ${n}`;
}

const warnFailed = (what: string) => (e: unknown) => console.warn(`[AI] Could not ${what}:`, (e as Error)?.message);

const pending = (s: AskStep) => s.at === 'preparing' || s.at === 'preview' || s.at === 'running';

export const AiChat = forwardRef<AiChatHandle, Props>(function AiChat({ term, sessionId, hostId, subtitle, raised, onInsert, onSecret, onFocusTerm, onOpenChange, onTaskRunning }, ref) {
    const [open, setOpen] = useState(false);
    const [hidden, setHidden] = useState(false);
    const [items, setItems] = useState<Item[]>([]);
    const [mode, setMode] = useState<'ask' | 'task'>('ask');
    const [confirmEnd, setConfirmEnd] = useState(false);
    // The input's text lives here so it survives hiding the drawer
    const [draft, setDraft] = useState('');
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const seq = useRef(0);
    // The one request in flight: its number (a newer one or a cancel drops older answers) and prepared id
    const genRef = useRef(0);
    const preparedRef = useRef<string | null>(null);
    const endRef = useRef<HTMLDivElement>(null);
    const itemsRef = useRef(items);
    itemsRef.current = items;

    const update = (id: number, fn: (x: Item) => Item) => setItems((xs) => xs.map((x) => (x.id === id ? fn(x) : x)));
    const setStep = (id: number, step: AskStep) => update(id, (x) => (x.kind === 'ask' ? { ...x, step } : x));

    const show = () => {
        setOpen(true);
        setHidden(false);
    };

    /* ---------------------------------------------------------------- requests */

    /** Stop the request in flight, if any; its entry says it was cancelled. */
    const cancelPending = () => {
        genRef.current++;
        if (preparedRef.current) aiCall('ai-cancel', { id: preparedRef.current }).catch(warnFailed('cancel the request'));
        preparedRef.current = null;
        setItems((xs) => xs.map((x) => (x.kind === 'ask' && pending(x.step) ? { ...x, step: { at: 'cancelled' } } : x)));
    };

    const run = async (id: number, p: Prepared, gen: number) => {
        setStep(id, { at: 'running', p });
        try {
            const r = await aiCall<RunResult>('ai-run', { id: p.id });
            if (genRef.current !== gen) {
                if (r.kind === 'edit') aiCall('ai-discard-edit', { editId: r.editId }).catch(warnFailed('discard the edit'));
                return;
            }
            preparedRef.current = null;
            setStep(id, r.kind === 'text' ? { at: 'answer', p, r } : { at: 'error', message: 'The model’s answer can’t be shown here.' });
        } catch (e) {
            if (genRef.current !== gen) return;
            preparedRef.current = null;
            setStep(id, { at: 'error', message: (e as Error).message });
        }
    };

    /** Prepare (redact) and send. A follow-up that can't go on (expired, too long) starts fresh with `fresh`. */
    const go = (id: number, req: AiRequest, gen: number, fresh?: () => AiRequest) => {
        setStep(id, { at: 'preparing' });
        aiCall<Prepared>('ai-prepare', req)
            .then((p) => {
                if (genRef.current !== gen) return void aiCall('ai-cancel', { id: p.id }).catch(warnFailed('cancel the request'));
                preparedRef.current = p.id;
                if (p.needsPreview) setStep(id, { at: 'preview', p });
                else run(id, p, gen);
            })
            .catch((e) => {
                if (genRef.current !== gen) return;
                if (fresh) go(id, fresh(), gen);
                else setStep(id, { at: 'error', message: (e as Error).message });
            });
    };

    const send = (entry: { heading?: string; question?: string }, req: AiRequest, fresh?: () => AiRequest) => {
        cancelPending();
        const gen = ++genRef.current;
        const id = ++seq.current;
        setItems((xs) => [...xs, { kind: 'ask', id, ...entry, step: { at: 'preparing' } }]);
        go(id, req, gen, fresh);
    };

    const askFresh = (question: string): AiRequest => ({ purpose: 'ask', hostId, sessionId, request: question, text: term.current ? recentLines(term.current, RECENT) : '' });

    /** A question right after a task: the task's goal, commands, their output and its result go along. */
    const askAboutTask = (t: TaskItem, question: string): AiRequest => {
        const parts = [`The AI task in this terminal: ${t.chain}`];
        for (const st of t.steps) if (st.command) parts.push(`$ ${st.command}\n${clip((st.output ?? '').trim(), 1500)}`);
        if (t.result) parts.push(`Task result: ${t.result.text}`);
        const recent = term.current ? recentLines(term.current, 150) : '';
        const text = `${clip(parts.join('\n\n'), 12_000)}\n\n--- The terminal now ---\n${recent}`;
        return { purpose: 'ask', hostId, sessionId, request: question, text };
    };

    /** A typed question: a follow-up when the last thing in the thread is an answer, about the task when it
     *  is a task, else a new question about the output. */
    const ask = (q: string) => {
        const last = itemsRef.current[itemsRef.current.length - 1];
        const threadId = last?.kind === 'ask' && last.step.at === 'answer' ? last.step.r.threadId : undefined;
        if (threadId) send({ question: q }, { purpose: 'ask', followUp: { threadId, question: q } }, () => askFresh(q));
        else if (last?.kind === 'task') send({ question: q }, askAboutTask(last, q));
        else send({ question: q }, askFresh(q));
    };

    const suggest = (s: (typeof SUGGESTIONS)[number]) => {
        setMode('ask');
        if (s.purpose === 'summarise') send({ heading: 'Summary of recent output' }, { purpose: 'summarise', hostId, sessionId, text: term.current ? recentLines(term.current, RECENT) : '' });
        else send({ question: s.label }, askFresh(s.label));
    };

    /* ---------------------------------------------------------------- tasks */

    // Events can arrive before ai-agent-start answers with the run id: keep them until it does
    const runToItem = useRef(new Map<string, number>());
    const early = useRef(new Map<string, TaskEvent[]>());
    const starting = useRef(0);
    /** Counts ended conversations: a task that starts after its chat ended is stopped. */
    const convRef = useRef(0);

    const applyEvent = (id: number, ev: TaskEvent) => {
        setItems((xs) =>
            xs.map((x) => {
                if (x.id !== id || x.kind !== 'task' || x.result) return x;
                const next = applyTaskEvent(x.steps, ev);
                return { ...x, steps: next.steps, ...(next.result ? { result: next.result } : {}) };
            })
        );
        if (ev.type === 'done' || ev.type === 'end') {
            runToItem.current.delete(ev.runId);
            // Follow-ups default to Ask (with the task as context); Tab switches to Task to continue it
        }
    };

    useEffect(() => {
        const off = window.electron.on('ai-agent-event', (_e: unknown, ev: TaskEvent) => {
            const id = runToItem.current.get(ev.runId);
            if (id !== undefined) return applyEvent(id, ev);
            // Another tab's task, or ours before its id is known
            if (starting.current > 0) {
                const list = early.current.get(ev.runId) ?? [];
                if (list.length < 50) list.push(ev);
                early.current.set(ev.runId, list);
            }
        });
        return off;
        // applyEvent only uses setters and refs
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const startTask = (typed: string, goal: string, chain = typed) => {
        const id = ++seq.current;
        setItems((xs) => [...xs, { kind: 'task', id, typed, chain, steps: [] }]);
        setMode('ask');
        starting.current++;
        const conv = convRef.current;
        window.electron
            .invoke('ai-agent-start', { sessionId, goal })
            .then((r: { ok: boolean; runId?: string; error?: string }) => {
                if (convRef.current !== conv) {
                    // The chat ended while it was starting
                    if (r.ok && r.runId) window.electron.invoke('ai-agent-stop', { runId: r.runId });
                    return;
                }
                if (!r.ok || !r.runId) {
                    update(id, (x) => (x.kind === 'task' ? { ...x, result: { text: r.error ?? 'Couldn’t start.', done: false } } : x));
                    return;
                }
                const runId = r.runId;
                runToItem.current.set(runId, id);
                update(id, (x) => (x.kind === 'task' ? { ...x, runId } : x));
                for (const ev of early.current.get(runId) ?? []) applyEvent(id, ev);
            })
            .catch((e: unknown) => convRef.current === conv && update(id, (x) => (x.kind === 'task' ? { ...x, result: { text: (e as Error)?.message ?? 'Couldn’t start.', done: false } } : x)))
            .finally(() => {
                if (--starting.current === 0) early.current.clear();
            });
    };

    const lastTask = [...items].reverse().find((x): x is TaskItem => x.kind === 'task');
    const taskRunning = items.some((x) => x.kind === 'task' && !x.result);
    // A finished task that a Task-mode follow-up continues
    const earlier = lastTask?.result && (lastTask.result.done || lastTask.steps.length > 0) ? lastTask : undefined;

    const task = (typed: string) => {
        if (taskRunning) return;
        if (!earlier) return startTask(typed, typed);
        startTask(typed, continueGoal(earlier.chain, earlier.result!.text, typed), `${earlier.chain}; then: ${typed}`);
    };

    const stopTask = (x: TaskItem) => x.runId && window.electron.invoke('ai-agent-stop', { runId: x.runId });

    /* ---------------------------------------------------------------- open, hide, end */

    const end = () => {
        cancelPending();
        for (const x of itemsRef.current) if (x.kind === 'task' && !x.result) stopTask(x);
        runToItem.current.clear();
        convRef.current++;
        setItems([]);
        setMode('ask');
        setDraft('');
        setConfirmEnd(false);
        setOpen(false);
        setHidden(false);
        onFocusTerm();
    };

    // Closing the tab ends the conversation: stop what is still running
    useEffect(
        () => () => {
            genRef.current++;
            convRef.current++;
            if (preparedRef.current) aiCall('ai-cancel', { id: preparedRef.current }).catch(warnFailed('cancel the request'));
            for (const x of itemsRef.current) if (x.kind === 'task' && !x.result && x.runId) window.electron.invoke('ai-agent-stop', { runId: x.runId });
        },
        []
    );

    useImperativeHandle(ref, () => ({
        open: show,
        request: (heading, req) => {
            show();
            setMode('ask');
            send({ heading }, req);
        },
        task: (goal) => {
            show();
            // The bar keeps its own guard; a second task while one runs is never started here
            if (!taskRunning) startTask(goal, goal);
        },
    }));

    const onOpenRef = useRef(onOpenChange);
    onOpenRef.current = onOpenChange;
    useEffect(() => onOpenRef.current?.(open), [open]);
    const onRunningRef = useRef(onTaskRunning);
    onRunningRef.current = onTaskRunning;
    useEffect(() => onRunningRef.current?.(taskRunning), [taskRunning]);

    const waiting = items.some((x) => x.kind === 'ask' && pending(x.step));
    const busy = taskRunning || items.some((x) => x.kind === 'ask' && (x.step.at === 'preparing' || x.step.at === 'running'));

    // Also when it is shown again: the thread remounts at the top
    useEffect(() => {
        endRef.current?.scrollIntoView({ block: 'end' });
    }, [items, open, hidden]);

    /* ---------------------------------------------------------------- view */

    const body = !items.length ? (
        <div className="flex flex-col gap-3">
            <p className="text-[14px] text-muted">Ask about what this terminal printed, or give AI a task. Nothing is sent until you pick one or press Enter.</p>
            <div className="flex flex-wrap gap-2">
                {SUGGESTIONS.map((s) => (
                    <button
                        key={s.label}
                        type="button"
                        onClick={() => suggest(s)}
                        className="h-7 px-3 rounded-full border border-line-strong bg-raised text-[12.5px] text-fg hover:bg-hover active:scale-[0.97] transition-[background-color,transform] duration-100"
                    >
                        {s.label}
                    </button>
                ))}
            </div>
        </div>
    ) : (
        <div className="flex flex-col gap-5">
            {items.map((x) =>
                x.kind === 'ask' ? (
                    <AskEntry
                        key={x.id}
                        item={x}
                        onInsert={onInsert}
                        onCancel={cancelPending}
                        onSend={(p) => run(x.id, p, genRef.current)}
                    />
                ) : (
                    <TaskEntry key={x.id} item={x} onStop={() => stopTask(x)} />
                )
            )}
            <div ref={endRef} />
        </div>
    );

    return (
        <>
            <Drawer
                open={open}
                onClose={() => (taskRunning ? setConfirmEnd(true) : end())}
                onEnd={() => (taskRunning ? setConfirmEnd(true) : end())}
                closeEnds
                hidden={hidden}
                onHide={() => {
                    setHidden(!hidden);
                    if (!hidden) onFocusTerm();
                }}
                busy={busy}
                raised={raised}
                title="AI chat"
                subtitle={subtitle}
                width={460}
                footer={
                    <ChatInput
                        value={draft}
                        setValue={setDraft}
                        mode={mode}
                        setMode={setMode}
                        taskRunning={taskRunning}
                        continuing={!!earlier}
                        waiting={waiting}
                        onAsk={ask}
                        onTask={task}
                        onSecret={onSecret}
                    />
                }
            >
                {body}
            </Drawer>
            <ConfirmDialog
                open={confirmEnd}
                title="End this chat?"
                message="A task is still running. Ending the chat stops it. A command it already typed may keep running in your terminal."
                confirmLabel="Stop task and end"
                danger
                onConfirm={end}
                onCancel={() => setConfirmEnd(false)}
            />
        </>
    );
});

function Heading({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
    return (
        <p className="flex items-start gap-1.5 text-[13px] font-semibold text-fg">
            <span className="text-accent shrink-0 mt-[3px]">{icon}</span>
            <span className="min-w-0 break-words">{children}</span>
        </p>
    );
}

function AskEntry({ item, onInsert, onCancel, onSend }: { item: AskItem; onInsert: (command: string) => void; onCancel: () => void; onSend: (p: Prepared) => void }) {
    const { step } = item;
    return (
        <div className="flex flex-col gap-3 animate-rise">
            {item.heading && <Heading icon={<MessageSquare size={13} />}>{item.heading}</Heading>}
            {item.question !== undefined && <Question q={item.question} />}
            {step.at === 'preparing' || step.at === 'running' ? (
                <div className="flex items-center gap-2 text-[13px] text-muted">
                    <Loader2 size={14} className="animate-spin shrink-0" />
                    <span className="truncate">{step.at === 'preparing' ? 'Checking for secrets…' : `Waiting for ${step.p.local ? 'the local model' : step.p.destination}…`}</span>
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={onCancel}>
                        Cancel
                    </Button>
                </div>
            ) : step.at === 'preview' ? (
                <div className="flex flex-col gap-3">
                    <p className="text-[13px] text-muted">
                        This is exactly what will be sent to <span className="text-fg font-medium">{step.p.destination}</span> ({step.p.model}).
                        {step.p.followUp && ' The earlier messages in this conversation, which you already saw, are sent again with it.'}
                    </p>
                    <pre className="max-h-[40vh] overflow-auto rounded-lg border border-line bg-field p-3 text-[12.5px] leading-relaxed font-mono text-fg whitespace-pre-wrap break-words">
                        <Marked text={step.p.preview} />
                    </pre>
                    <p className="flex items-center gap-2 text-[13px] text-subtle">
                        <ShieldCheck size={14} className={step.p.redactionTotal ? 'text-warning' : 'text-success'} />
                        {step.p.redactionTotal
                            ? `${step.p.redactionTotal} secret${step.p.redactionTotal === 1 ? ' was' : 's were'} replaced with ${REDACTED}.`
                            : 'No saved passwords, keys or tokens were found in it.'}
                    </p>
                    <div className="flex justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={onCancel}>
                            Cancel
                        </Button>
                        <Button size="sm" variant="primary" onClick={() => onSend(step.p)}>
                            Send
                        </Button>
                    </div>
                </div>
            ) : step.at === 'answer' ? (
                <Answer r={step.r} onInsert={onInsert} />
            ) : step.at === 'error' ? (
                <div className="flex gap-2.5 text-[14px]">
                    <AlertTriangle size={15} className="text-danger shrink-0 mt-0.5" />
                    <p className="text-fg">{step.message}</p>
                </div>
            ) : (
                <p className="text-[13px] text-subtle">Cancelled.</p>
            )}
        </div>
    );
}

function TaskEntry({ item, onStop }: { item: TaskItem; onStop: () => void }) {
    const running = !item.result;
    return (
        <div className="flex flex-col gap-2 animate-rise">
            <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                    <Heading icon={<Bot size={13} />}>Task: {item.typed}</Heading>
                    <p className="text-[12px] text-subtle mt-0.5">Each command’s output is sent to your AI provider.</p>
                </div>
                {running && (
                    <Button size="sm" variant="ghost" onClick={onStop} disabled={!item.runId}>
                        <Square size={12} /> Stop
                    </Button>
                )}
            </div>
            <TaskSteps steps={item.steps} starting={running} />
            {item.result &&
                (item.result.done ? (
                    <Markdown text={item.result.text} className="flex flex-col gap-2 text-[14px] leading-relaxed text-fg break-words select-text" />
                ) : (
                    <p className="text-[13px] text-muted whitespace-pre-wrap break-words">{item.result.text}</p>
                ))}
        </div>
    );
}

/**
 * The input at the bottom: a question (Ask) or a task (Task), or with the key button a
 * password typed straight into the terminal that never goes to AI.
 */
function ChatInput({
    value: v,
    setValue: setV,
    mode,
    setMode,
    taskRunning,
    continuing,
    waiting,
    onAsk,
    onTask,
    onSecret,
}: {
    value: string;
    setValue: (v: string) => void;
    mode: 'ask' | 'task';
    setMode: (m: 'ask' | 'task') => void;
    taskRunning: boolean;
    /** A Task-mode message continues the last task. */
    continuing: boolean;
    /** A question is on its way: another can't be sent yet. */
    waiting: boolean;
    onAsk: (q: string) => void;
    onTask: (goal: string) => void;
    onSecret: (value: string, enter: boolean) => void;
}) {
    const [secret, setSecret] = useState(false);
    // A password stays in this input only, never in the chat's draft, so it is gone when the drawer hides
    const [key, setKey] = useState('');
    const [typed, setTyped] = useState(false);
    const askRef = useRef<HTMLTextAreaElement>(null);
    const keyRef = useRef<HTMLInputElement>(null);
    const first = useRef(true);
    useEffect(() => {
        // Not on mount: the drawer focuses its first field itself when it opens
        if (first.current) return void (first.current = false);
        setKey('');
        requestAnimationFrame(() => (secret ? keyRef.current : askRef.current)?.focus());
    }, [secret]);

    const task = mode === 'task';
    const blocked = task ? taskRunning : waiting;

    const send = (enter: boolean) => {
        if (secret) {
            if (!key) return;
            onSecret(key, enter);
            setKey('');
            setTyped(true);
            setSecret(false);
            return;
        }
        const q = v.trim();
        if (!q || blocked) return;
        setTyped(false);
        if (task) onTask(q);
        else onAsk(q);
        setV('');
        if (askRef.current) askRef.current.style.height = 'auto';
    };

    return (
        <div className="w-full flex flex-col gap-1.5">
            <div className={cn('flex items-end gap-1 rounded-lg border bg-field pl-1 pr-1 py-1', secret ? 'border-warning/60 pl-3' : 'border-line-strong focus-within:border-accent')}>
                {!secret && (
                    <div role="radiogroup" aria-label="Send as" className="flex shrink-0 self-end rounded-md border border-line-strong bg-raised p-0.5 mb-px">
                        {(['ask', 'task'] as const).map((m) => (
                            <button
                                key={m}
                                type="button"
                                role="radio"
                                aria-checked={mode === m}
                                tabIndex={-1}
                                disabled={m === 'task' && taskRunning}
                                onClick={() => {
                                    setMode(m);
                                    askRef.current?.focus();
                                }}
                                title={
                                    m === 'task'
                                        ? continuing
                                            ? 'Task: AI continues the last task, and asks you before changes (Tab)'
                                            : 'Task: AI runs several commands, and asks you before changes (Tab)'
                                        : 'Ask: a question about this terminal’s output (Tab)'
                                }
                                className={`flex items-center gap-1 h-[22px] px-1.5 rounded text-[12px] disabled:opacity-40 ${mode === m ? 'bg-accent/15 text-fg ring-1 ring-inset ring-accent/50' : 'text-muted hover:text-fg'}`}
                            >
                                {m === 'ask' ? <MessageSquare size={12} className={mode === m ? 'text-accent' : ''} /> : <Bot size={12} className={mode === m ? 'text-accent' : ''} />}
                                {m === 'ask' ? 'Ask' : 'Task'}
                            </button>
                        ))}
                    </div>
                )}
                {secret ? (
                    <input
                        ref={keyRef}
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                send(!e.shiftKey);
                            }
                        }}
                        placeholder="Password or key for the terminal"
                        aria-label="Password or key to type in the terminal. It isn’t sent to AI."
                        className="flex-1 min-w-0 h-7 bg-transparent font-mono text-[13px] text-fg placeholder:font-sans placeholder:text-subtle outline-none"
                    />
                ) : (
                    <textarea
                        ref={askRef}
                        rows={1}
                        value={v}
                        onChange={(e) => {
                            setV(e.target.value);
                            const t = e.target;
                            t.style.height = 'auto';
                            t.style.height = `${Math.min(t.scrollHeight, 132)}px`;
                            t.style.overflowY = t.scrollHeight > 132 ? 'auto' : 'hidden';
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
                                // Tab flips Ask / Task, like the Ctrl+I bar; a task can't start while one runs
                                e.preventDefault();
                                if (mode === 'task' || !taskRunning) setMode(mode === 'ask' ? 'task' : 'ask');
                                return;
                            }
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                send(false);
                            }
                        }}
                        placeholder={task ? (continuing ? 'Continue the task, like “now fix it”' : 'Describe a task for AI') : 'Ask about this terminal'}
                        aria-label={task ? (continuing ? 'Continue the last task' : 'Describe a task for AI') : 'Ask about this terminal'}
                        className="flex-1 min-w-0 min-h-7 max-h-[132px] py-1 pl-1.5 overflow-hidden resize-none bg-transparent text-[14px] leading-5 text-fg placeholder:text-subtle outline-none"
                    />
                )}
                <IconButton size="md" active={secret} label={secret ? 'Back to asking AI' : 'Type a password or key in the terminal. It isn’t sent to AI.'} onClick={() => (setKey(''), setSecret(!secret))}>
                    <KeyRound size={14} className={secret ? 'text-warning' : undefined} />
                </IconButton>
                <IconButton size="md" label={secret ? 'Type it in the terminal and press Enter' : task ? 'Start the task' : 'Ask'} disabled={secret ? !key : !v.trim() || blocked} onClick={() => send(true)} className="disabled:opacity-40">
                    <ArrowUp size={14} />
                </IconButton>
            </div>
            <p className="flex flex-wrap items-center gap-1 text-[12px] text-subtle">
                {secret ? (
                    <>
                        Goes to the terminal, not to AI. Later AI requests hide it where ShellLeap recognises it. <Kbd>Enter</Kbd> types it and presses Enter, <Kbd>Shift+Enter</Kbd> only types it.
                    </>
                ) : typed ? (
                    'Typed in the terminal. It didn’t go to AI.'
                ) : task && taskRunning ? (
                    'A task is running. You can still ask questions.'
                ) : (
                    <>
                        <Kbd>Enter</Kbd> to send, <Kbd>Shift+Enter</Kbd> new line, <Kbd>Tab</Kbd> switches Ask and Task
                    </>
                )}
            </p>
        </div>
    );
}
