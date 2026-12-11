'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, Check, Copy, KeyRound, Loader2, ShieldCheck, SquareCode, SquareTerminal } from 'lucide-react';
import { Button, Drawer, IconButton, Kbd, cn } from '../ui';
import { aiCall, AiError, AiRequest, AnswerPart, Prepared, RunResult } from '@/lib/ai';
import { useSnippetStore } from '@/stores/snippetStore';
import { lineDiff } from './diff';

type Step =
    | { at: 'preparing' }
    | { at: 'preview'; p: Prepared }
    | { at: 'running'; p: Prepared }
    | { at: 'result'; p: Prepared; r: RunResult }
    | { at: 'applying'; p: Prepared; r: RunResult }
    | { at: 'error'; message: string; blocked: boolean };

interface Props {
    /** null closes the dialog. */
    request: AiRequest | null;
    title: string;
    onClose: () => void;
    /** Put a command at the prompt (no Enter). Leave out where there's no terminal. */
    onInsert?: (command: string) => void;
    /** Called after an approved file edit was written. */
    onApplied?: () => void;
    /**
     * Ctrl+I: type the command at the prompt as soon as it arrives (never Enter), with no
     * result window. Waiting is shown by `onBusy` instead of a window. The preview of what
     * goes to a cloud model and any error still open the window.
     */
    direct?: { onBusy: (label: string | null) => void; onDanger: (why: string, command: string) => void };
    /** Type a password or key in the terminal without it going to AI. Leave out where there's no terminal. */
    onSecret?: (value: string, enter: boolean) => void;
    /** Called when the panel is tucked away (focus can go back to the terminal). */
    onHide?: () => void;
    /** An input bar is open along the bottom of the pane. */
    raised?: boolean;
}

type TextResult = Extract<RunResult, { kind: 'text' }>;

const REDACTED = '[REDACTED]';

/** Show text with every [REDACTED] marked, as plain text: nothing here is ever parsed as markup. */
function Marked({ text }: { text: string }) {
    const parts = text.split(REDACTED);
    return (
        <>
            {parts.map((part, i) => (
                <React.Fragment key={i}>
                    {part}
                    {i < parts.length - 1 && <mark className="rounded px-0.5 bg-warning-soft text-warning font-medium">{REDACTED}</mark>}
                </React.Fragment>
            ))}
        </>
    );
}

/** A command from an answer: copy it, or put it at the prompt (never run). */
function CommandBlock({ part, onInsert }: { part: Extract<AnswerPart, { t: 'code' }>; onInsert?: (command: string) => void }) {
    const [copied, setCopied] = useState(false);
    const [added, setAdded] = useState(false);
    return (
        <div className={cn('rounded-lg border', part.danger ? 'border-danger/50 bg-danger-soft' : 'border-line bg-field')}>
            <div className="flex items-start gap-0.5 pl-3 pr-1 py-1">
                <pre className={cn('flex-1 min-w-0 py-1 text-[12.5px] leading-relaxed font-mono whitespace-pre-wrap break-words select-text', part.danger ? 'text-danger' : 'text-fg')}>{part.s}</pre>
                <IconButton
                    size="sm"
                    label={copied ? 'Copied' : 'Copy'}
                    onClick={() => {
                        navigator.clipboard.writeText(part.s);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                    }}
                >
                    {copied ? <Check size={13} className="text-success animate-tick" /> : <Copy size={13} />}
                </IconButton>
                {onInsert && (
                    <IconButton
                        size="sm"
                        // Several lines would each run as they arrive, so they can only be copied
                        label={part.insert ? (added ? 'Added to the terminal, not run' : 'Add to the terminal (not run)') : 'Several lines: copy them and run them one by one'}
                        aria-disabled={!part.insert}
                        className={cn(!part.insert && 'opacity-40 cursor-not-allowed hover:bg-transparent')}
                        onClick={() => {
                            if (!part.insert) return;
                            onInsert(part.insert);
                            setAdded(true);
                            setTimeout(() => setAdded(false), 1500);
                        }}
                    >
                        {added ? <Check size={13} className="text-success animate-tick" /> : <SquareTerminal size={13} />}
                    </IconButton>
                )}
            </div>
            {part.danger && (
                <p className="flex gap-1.5 px-3 pb-2 text-[12.5px] text-danger">
                    <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                    This command {part.danger}. Read it carefully before you press Enter.
                </p>
            )}
        </div>
    );
}

/** An answer as plain text, with its command blocks pulled out. Nothing is parsed as markup. */
/** `word` in an answer is shown as code, without the backticks. Plain text only, never HTML. */
function inlineCode(text: string): React.ReactNode[] {
    return text.split(/`([^`\n]+)`/g).map((piece, i) =>
        i % 2 ? (
            <code key={i} className="font-mono text-[12.5px] px-1 py-px rounded bg-field border border-line">
                {piece}
            </code>
        ) : (
            piece
        )
    );
}

function Answer({ r, onInsert }: { r: TextResult; onInsert?: (command: string) => void }) {
    const parts: AnswerPart[] = r.parts ?? [{ t: 'text', s: r.text }];
    return (
        <div className="flex flex-col gap-3 text-[14px] leading-relaxed text-fg">
            {parts.map((x, i) => (x.t === 'text' ? <p key={i} className="whitespace-pre-wrap break-words select-text">{inlineCode(x.s)}</p> : <CommandBlock key={i} part={x} onInsert={onInsert} />))}
        </div>
    );
}

function Question({ q }: { q: string }) {
    return <p className="self-end max-w-[85%] rounded-lg bg-accent-soft px-3 py-2 text-[14px] text-fg whitespace-pre-wrap break-words">{q}</p>;
}

/**
 * The input at the bottom of the drawer: a follow-up question for AI, or, with the key
 * button, a password or key typed straight into the terminal that never goes to AI.
 */
function FollowUp({ onAsk, onSecret }: { onAsk?: (q: string) => void; onSecret?: (value: string, enter: boolean) => void }) {
    const [secret, setSecret] = useState(false);
    const [v, setV] = useState('');
    const [typed, setTyped] = useState(false);
    const askRef = useRef<HTMLTextAreaElement>(null);
    const keyRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        setV('');
        requestAnimationFrame(() => (secret ? keyRef.current : askRef.current)?.focus());
    }, [secret]);

    const send = (enter: boolean) => {
        if (secret) {
            if (!v || !onSecret) return;
            onSecret(v, enter);
            setV('');
            setTyped(true);
            setSecret(false);
        } else {
            const q = v.trim();
            if (!q || !onAsk) return;
            onAsk(q);
            setV('');
        }
    };

    return (
        <div className="w-full flex flex-col gap-1.5">
            <div className={cn('flex items-end gap-1 rounded-lg border bg-field pl-3 pr-1 py-1', secret ? 'border-warning/60' : 'border-line-strong focus-within:border-accent')}>
                {secret ? (
                    <input
                        ref={keyRef}
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={v}
                        onChange={(e) => setV(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                send(!e.shiftKey);
                            }
                        }}
                        placeholder="Password or key for the terminal"
                        aria-label="Password or key to type in the terminal. It never goes to AI."
                        className="flex-1 min-w-0 h-7 bg-transparent font-mono text-[13px] text-fg placeholder:font-sans placeholder:text-subtle outline-none"
                    />
                ) : (
                    <textarea
                        ref={askRef}
                        rows={1}
                        value={v}
                        disabled={!onAsk}
                        onChange={(e) => {
                            setV(e.target.value);
                            const t = e.target;
                            t.style.height = 'auto';
                            t.style.height = `${Math.min(t.scrollHeight, 132)}px`;
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                send(false);
                            }
                        }}
                        placeholder={onAsk ? 'Ask a follow-up question' : 'This answer can’t be asked about further'}
                        aria-label="Ask a follow-up question"
                        className="flex-1 min-w-0 min-h-7 max-h-[132px] py-1 resize-none bg-transparent text-[14px] leading-5 text-fg placeholder:text-subtle outline-none"
                    />
                )}
                {onSecret && (
                    <IconButton size="sm" active={secret} label={secret ? 'Back to asking AI' : 'Type a password or key in the terminal. It never goes to AI.'} onClick={() => (setV(''), setSecret(!secret))}>
                        <KeyRound size={14} className={secret ? 'text-warning' : undefined} />
                    </IconButton>
                )}
                <IconButton size="sm" label={secret ? 'Type it in the terminal and press Enter' : 'Ask'} disabled={secret ? !v : !v.trim() || !onAsk} onClick={() => send(true)}>
                    <ArrowUp size={14} />
                </IconButton>
            </div>
            <p className="flex flex-wrap items-center gap-1 text-[12px] text-subtle">
                {secret ? (
                    <>
                        Goes straight to the terminal, never to AI, and is hidden from later AI requests. <Kbd>Enter</Kbd> types it and presses Enter, <Kbd>Shift+Enter</Kbd> only types it.
                    </>
                ) : typed ? (
                    'Typed in the terminal. It didn’t go to AI.'
                ) : (
                    <>
                        <Kbd>Enter</Kbd> to ask · <Kbd>Shift+Enter</Kbd> new line
                    </>
                )}
            </p>
        </div>
    );
}

/** Cleanup after the panel moved on has no one to show an error to: log why it failed. */
const warnFailed = (what: string) => (e: unknown) => console.warn(`[AI] Could not ${what}:`, (e as Error)?.message);

export function AiDialog({ request, title, onClose, onInsert, onApplied, direct, onSecret, onHide, raised }: Props) {
    const [step, setStep] = useState<Step>({ at: 'preparing' });
    const [saved, setSaved] = useState(false);
    const idRef = useRef<string | null>(null);
    const editRef = useRef<string | null>(null);
    /** Earlier answers in this drawer, and the follow-up being asked now. */
    const [turns, setTurns] = useState<{ q?: string; p: Prepared; r: TextResult }[]>([]);
    const [question, setQuestion] = useState<string | undefined>();
    const threadRef = useRef<string | undefined>();
    const stopRef = useRef<(() => void) | null>(null);
    const endRef = useRef<HTMLDivElement>(null);
    const [hidden, setHidden] = useState(false);

    // The request this window is for: an answer that arrives after it was closed or
    // replaced is dropped, never typed at the prompt
    const requestRef = useRef(request);
    requestRef.current = request;

    // Each start() gets its own number: an answer or error from a cancelled or replaced
    // request (including a follow-up) is dropped instead of overwriting the panel
    const genRef = useRef(0);

    const run = async (p: Prepared, gen: number) => {
        const forRequest = requestRef.current;
        setStep({ at: 'running', p });
        try {
            const r = await aiCall<RunResult>('ai-run', { id: p.id });
            if (requestRef.current !== forRequest || genRef.current !== gen) {
                if (r.kind === 'edit') aiCall('ai-discard-edit', { editId: r.editId }).catch(warnFailed('discard the edit'));
                return;
            }
            idRef.current = null;
            if (r.kind === 'edit') editRef.current = r.editId;
            if (r.kind === 'text') threadRef.current = r.threadId;
            if (direct && onInsert && r.kind === 'command' && r.command) {
                onInsert(r.command);
                if (r.danger) direct.onDanger(r.danger, r.command);
                onClose();
                return;
            }
            setStep({ at: 'result', p, r });
        } catch (e) {
            if (genRef.current !== gen) return;
            idRef.current = null;
            setStep({ at: 'error', message: (e as Error).message, blocked: e instanceof AiError && e.blocked });
        }
    };

    const start = (req: AiRequest) => {
        const gen = ++genRef.current;
        const live = () => genRef.current === gen;
        setStep({ at: 'preparing' });
        setSaved(false);
        aiCall<Prepared>('ai-prepare', req)
            .then((p) => {
                if (!live()) return void aiCall('ai-cancel', { id: p.id }).catch(warnFailed('cancel the request'));
                idRef.current = p.id;
                if (p.needsPreview) setStep({ at: 'preview', p });
                else run(p, gen);
            })
            .catch((e) => live() && setStep({ at: 'error', message: (e as Error).message, blocked: e instanceof AiError && e.blocked }));
        return () => {
            if (live()) genRef.current++;
            // Closed or replaced while waiting: stop the request in the main process
            if (idRef.current) aiCall('ai-cancel', { id: idRef.current }).catch(warnFailed('cancel the request'));
            idRef.current = null;
        };
    };
    // The request effect below starts with the latest start() but re-runs only for a new request
    const startRef = useRef(start);
    startRef.current = start;

    useEffect(() => {
        if (!request) return;
        setTurns([]);
        setQuestion(undefined);
        setHidden(false);
        threadRef.current = undefined;
        stopRef.current = startRef.current(request);
        return () => {
            stopRef.current?.();
            stopRef.current = null;
            if (editRef.current) aiCall('ai-discard-edit', { editId: editRef.current }).catch(warnFailed('discard the edit'));
            editRef.current = null;
        };
    }, [request]);

    const ask = (q: string) => {
        if (!request || !threadRef.current) return;
        if (step.at === 'result' && step.r.kind === 'text') {
            const done = { q: question, p: step.p, r: step.r };
            setTurns((t) => [...t, done]);
        }
        setQuestion(q);
        stopRef.current?.();
        stopRef.current = start({ purpose: request.purpose, followUp: { threadId: threadRef.current, question: q } });
    };

    /** Cancel a follow-up and show the last answer again. */
    const back = () => {
        stopRef.current?.();
        stopRef.current = null;
        const last = turns[turns.length - 1];
        if (!last) return close();
        setTurns(turns.slice(0, -1));
        setQuestion(last.q);
        setStep({ at: 'result', p: last.p, r: last.r });
    };

    useEffect(() => {
        if (question !== undefined) endRef.current?.scrollIntoView({ block: 'end' });
    }, [step, question]);


    const close = () => {
        if (idRef.current) aiCall('ai-cancel', { id: idRef.current }).catch(warnFailed('cancel the request'));
        if (editRef.current) aiCall('ai-discard-edit', { editId: editRef.current }).catch(warnFailed('discard the edit'));
        idRef.current = null;
        editRef.current = null;
        onClose();
    };

    const apply = async (p: Prepared, r: Extract<RunResult, { kind: 'edit' }>) => {
        const gen = genRef.current;
        setStep({ at: 'applying', p, r });
        try {
            await aiCall('ai-apply-edit', { editId: r.editId });
            if (editRef.current === r.editId) editRef.current = null;
            if (genRef.current !== gen) return;
            onApplied?.();
            onClose();
        } catch (e) {
            if (editRef.current === r.editId) editRef.current = null;
            if (genRef.current !== gen) return;
            setStep({ at: 'error', message: (e as Error).message, blocked: false });
        }
    };

    const waiting = step.at === 'preparing' || step.at === 'running';
    // `direct` is a fresh object on each parent render: read it through a ref so the busy
    // label only updates when the request or step changes
    const directRef = useRef(direct);
    directRef.current = direct;
    useEffect(() => {
        const d = directRef.current;
        if (!d) return;
        d.onBusy(request && waiting ? (step.at === 'preparing' ? 'Checking for secrets…' : `Writing the command with ${step.p.local ? 'the local model' : step.p.destination}…`) : null);
    }, [request, step, waiting]);
    useEffect(() => () => directRef.current?.onBusy(null), []);

    const wide = step.at === 'result' || step.at === 'applying' ? (step.r.kind === 'edit' ? 860 : 440) : 440;

    let body: React.ReactNode = null;
    let footer: React.ReactNode = null;
    const following = question !== undefined;
    const cancel = following ? back : close;
    const insertKeep = onInsert ? (command: string) => onInsert(command) : undefined;
    const followUp = <FollowUp onAsk={threadRef.current ? ask : undefined} onSecret={onSecret} />;

    if (step.at === 'preparing' || step.at === 'running') {
        body = (
            <div className="flex items-center gap-2.5 py-6 justify-center text-[14px] text-muted">
                <Loader2 size={15} className="animate-spin" />
                {step.at === 'preparing' ? 'Checking for secrets…' : `Waiting for ${step.p.local ? 'the local model' : step.p.destination}…`}
            </div>
        );
        footer = (
            <Button variant="ghost" onClick={cancel}>
                Cancel
            </Button>
        );
    } else if (step.at === 'error') {
        body = (
            <div className="flex gap-3 text-[14px]">
                <AlertTriangle size={16} className="text-danger shrink-0 mt-0.5" />
                <p className="text-fg">{step.message}</p>
            </div>
        );
        footer = following ? followUp : <Button onClick={close}>Close</Button>;
    } else if (step.at === 'preview') {
        const { p } = step;
        body = (
            <div className="flex flex-col gap-3">
                <p className="text-[14px] text-muted">
                    This is exactly what will be sent to <span className="text-fg font-medium">{p.destination}</span> ({p.model}).
                    {following && ' The earlier messages in this conversation, which you already saw, are sent again with it.'}
                </p>
                <pre className="max-h-[46vh] overflow-auto rounded-lg border border-line bg-field p-3 text-[12.5px] leading-relaxed font-mono text-fg whitespace-pre-wrap break-words">
                    <Marked text={p.preview} />
                </pre>
                <p className="flex items-center gap-2 text-[13px] text-subtle">
                    <ShieldCheck size={14} className={p.redactionTotal ? 'text-warning' : 'text-success'} />
                    {p.redactionTotal
                        ? `${p.redactionTotal} secret${p.redactionTotal === 1 ? ' was' : 's were'} replaced with ${REDACTED}.`
                        : 'No saved passwords, keys or tokens were found in it.'}
                </p>
            </div>
        );
        footer = (
            <>
                <Button variant="ghost" onClick={cancel}>
                    Cancel
                </Button>
                <Button variant="primary" onClick={() => run(p, genRef.current)} autoFocus data-autofocus>
                    Send
                </Button>
            </>
        );
    } else {
        const { p, r } = step;
        const busy = step.at === 'applying';
        if (r.kind === 'command') {
            body = (
                <div className="flex flex-col gap-3">
                    {r.command ? (
                        <CommandBlock part={{ t: 'code', s: r.command, insert: r.command, danger: r.danger }} onInsert={insertKeep} />
                    ) : (
                        <p className="text-[14px] text-muted">The model didn’t suggest a command.</p>
                    )}
                    <p className="text-[12.5px] text-subtle">Inserted commands are never run for you. Press Enter in the terminal to run it.</p>
                </div>
            );
            footer = (
                <>
                    <Button
                        variant="ghost"
                        disabled={!r.command || saved}
                        onClick={() => {
                            useSnippetStore.getState().add({ name: snippetName(request), command: r.command, runImmediately: false });
                            setSaved(true);
                        }}
                    >
                        {saved ? <Check size={13} /> : <SquareCode size={13} />} {saved ? 'Saved' : 'Save as snippet'}
                    </Button>
                    {onInsert && (
                        <Button
                            variant={r.danger ? 'danger' : 'primary'}
                            disabled={!r.command}
                            // A destructive command must be a deliberate click, not a reflex Enter
                            autoFocus={!r.danger}
                            data-autofocus={r.danger ? undefined : true}
                            onClick={() => {
                                onInsert(r.command);
                                onClose();
                            }}
                        >
                            Insert at prompt
                        </Button>
                    )}
                </>
            );
        } else if (r.kind === 'text') {
            body = (
                <div className="animate-fade">
                    <Answer r={r} onInsert={insertKeep} />
                </div>
            );
            footer = followUp;
        } else {
            const rows = lineDiff(r.original, r.next);
            const changed = rows.filter((x) => x.t !== ' ').length;
            body = (
                <div className="flex flex-col gap-3">
                    <p className="text-[14px] text-muted">
                        Proposed change to <span className="font-mono text-fg">{r.path}</span>. Nothing is written until you apply it.
                    </p>
                    <div className="max-h-[56vh] overflow-auto rounded-lg border border-line bg-field text-[12.5px] font-mono leading-[1.55]">
                        {changed === 0 ? (
                            <p className="p-3 font-sans text-[13px] text-muted">The model returned the file unchanged.</p>
                        ) : (
                            rows.map((row, i) => (
                                <div
                                    key={i}
                                    className={`px-3 whitespace-pre-wrap break-all ${row.t === '+' ? 'bg-success/10 text-success' : row.t === '-' ? 'bg-danger-soft text-danger' : row.t === '…' ? 'text-subtle' : 'text-muted'}`}
                                >
                                    {row.t === '…' ? row.s : `${row.t} ${row.s}`}
                                </div>
                            ))
                        )}
                    </div>
                </div>
            );
            footer = (
                <>
                    <Button variant="ghost" onClick={close} disabled={busy}>
                        Discard
                    </Button>
                    <Button variant="primary" disabled={busy || changed === 0} onClick={() => apply(p, r)}>
                        {busy && <Loader2 size={13} className="animate-spin" />} Apply and upload
                    </Button>
                </>
            );
        }
    }

    if (turns.length || following) {
        body = (
            <div className="flex flex-col gap-5">
                {turns.map((t, i) => (
                    <div key={i} className="flex flex-col gap-3">
                        {t.q !== undefined && <Question q={t.q} />}
                        <Answer r={t.r} onInsert={insertKeep} />
                    </div>
                ))}
                <div key={turns.length} className="flex flex-col gap-3 animate-rise">
                    {following && <Question q={question!} />}
                    {body}
                </div>
                <div ref={endRef} />
            </div>
        );
    }

    return (
        <Drawer
            open={!!request && !(direct && waiting)}
            onClose={close}
            onEnd={close}
            hidden={hidden}
            onHide={() => {
                setHidden(!hidden);
                if (!hidden) onHide?.();
            }}
            busy={waiting}
            raised={raised}
            title={title}
            footer={footer}
            width={wide}
        >
            {body}
        </Drawer>
    );
}

function snippetName(req: AiRequest | null) {
    const s = (req?.request || 'AI command').trim();
    return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}
