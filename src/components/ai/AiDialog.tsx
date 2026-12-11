'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Loader2, ShieldCheck, SquareCode } from 'lucide-react';
import { Button, Dialog } from '../ui';
import { aiCall, AiError, AiRequest, Prepared, RunResult } from '@/lib/ai';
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
}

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

export function AiDialog({ request, title, onClose, onInsert, onApplied }: Props) {
    const [step, setStep] = useState<Step>({ at: 'preparing' });
    const [copied, setCopied] = useState(false);
    const [saved, setSaved] = useState(false);
    const idRef = useRef<string | null>(null);
    const editRef = useRef<string | null>(null);

    const run = async (p: Prepared) => {
        setStep({ at: 'running', p });
        try {
            const r = await aiCall<RunResult>('ai-run', { id: p.id });
            idRef.current = null;
            if (r.kind === 'edit') editRef.current = r.editId;
            setStep({ at: 'result', p, r });
        } catch (e) {
            idRef.current = null;
            setStep({ at: 'error', message: (e as Error).message, blocked: e instanceof AiError && e.blocked });
        }
    };

    useEffect(() => {
        if (!request) return;
        let live = true;
        setStep({ at: 'preparing' });
        setCopied(false);
        setSaved(false);
        aiCall<Prepared>('ai-prepare', request)
            .then((p) => {
                if (!live) return void aiCall('ai-cancel', { id: p.id }).catch(() => {});
                idRef.current = p.id;
                if (p.needsPreview) setStep({ at: 'preview', p });
                else run(p);
            })
            .catch((e) => live && setStep({ at: 'error', message: (e as Error).message, blocked: e instanceof AiError && e.blocked }));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [request]);

    const close = () => {
        if (idRef.current) aiCall('ai-cancel', { id: idRef.current }).catch(() => {});
        if (editRef.current) aiCall('ai-discard-edit', { editId: editRef.current }).catch(() => {});
        idRef.current = null;
        editRef.current = null;
        onClose();
    };

    const apply = async (p: Prepared, r: Extract<RunResult, { kind: 'edit' }>) => {
        setStep({ at: 'applying', p, r });
        try {
            await aiCall('ai-apply-edit', { editId: r.editId });
            editRef.current = null;
            onApplied?.();
            onClose();
        } catch (e) {
            editRef.current = null;
            setStep({ at: 'error', message: (e as Error).message, blocked: false });
        }
    };

    const wide = step.at === 'result' || step.at === 'applying' ? (step.r.kind === 'edit' ? 860 : 620) : 620;

    let body: React.ReactNode = null;
    let footer: React.ReactNode = null;

    if (step.at === 'preparing' || step.at === 'running') {
        body = (
            <div className="flex items-center gap-2.5 py-6 justify-center text-[14px] text-muted">
                <Loader2 size={15} className="animate-spin" />
                {step.at === 'preparing' ? 'Checking for secrets…' : `Waiting for ${step.p.local ? 'the local model' : step.p.destination}…`}
            </div>
        );
        footer = (
            <Button variant="ghost" onClick={close}>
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
        footer = <Button onClick={close}>Close</Button>;
    } else if (step.at === 'preview') {
        const { p } = step;
        body = (
            <div className="flex flex-col gap-3">
                <p className="text-[14px] text-muted">
                    This is exactly what will be sent to <span className="text-fg font-medium">{p.destination}</span> ({p.model}).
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
                <Button variant="ghost" onClick={close}>
                    Cancel
                </Button>
                <Button variant="primary" onClick={() => run(p)} autoFocus>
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
                        <pre className={`rounded-lg border p-3 text-[13px] font-mono whitespace-pre-wrap break-all ${r.danger ? 'border-danger/50 bg-danger-soft text-danger' : 'border-line bg-field text-fg'}`}>{r.command}</pre>
                    ) : (
                        <p className="text-[14px] text-muted">The model didn’t suggest a command.</p>
                    )}
                    {r.danger && (
                        <p className="flex gap-2 text-[13px] text-danger">
                            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                            This command {r.danger}. Read it carefully before you press Enter.
                        </p>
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
                    <Button
                        disabled={!r.command}
                        onClick={() => {
                            navigator.clipboard.writeText(r.command);
                            setCopied(true);
                        }}
                    >
                        {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
                    </Button>
                    {onInsert && (
                        <Button
                            variant={r.danger ? 'danger' : 'primary'}
                            disabled={!r.command}
                            // A destructive command must be a deliberate click, not a reflex Enter
                            autoFocus={!r.danger}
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
            body = <div className="max-h-[56vh] overflow-auto text-[14px] leading-relaxed text-fg whitespace-pre-wrap break-words select-text">{r.text}</div>;
            footer = (
                <>
                    <Button
                        onClick={() => {
                            navigator.clipboard.writeText(r.text);
                            setCopied(true);
                        }}
                    >
                        {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
                    </Button>
                    <Button variant="primary" onClick={close} autoFocus>
                        Done
                    </Button>
                </>
            );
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

    return (
        <Dialog open={!!request} onClose={close} title={title} footer={footer} width={wide}>
            {body}
        </Dialog>
    );
}

function snippetName(req: AiRequest | null) {
    const s = (req?.request || 'AI command').trim();
    return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}
