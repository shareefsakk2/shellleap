'use client';

import React, { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { useRouter } from 'next/navigation';
import type { Terminal as XTerm } from '@xterm/xterm';
import { AlertTriangle, Bot, ClipboardPaste, Copy, FileText, Loader2, MessageSquare, Sparkles, Wand2, X } from 'lucide-react';
import { AiBubble, Button, IconButton, Kbd, Menu, MenuEntry } from '../ui';
import { AiDialog } from './AiDialog';
import { AiChat, AiChatHandle } from './AiChat';
import { useHostStore } from '@/stores/hostStore';
import { aiCall, AiRequest, aiDiscoverable, aiReady, recentLines, useAi } from '@/lib/ai';
import { sendInput } from '@/lib/terminalInput';

export interface TerminalAiHandle {
    /** Ctrl+I. True when the key was used here and must not reach the shell. */
    commandBar: () => boolean;
    contextMenu: (x: number, y: number) => void;
}

interface Props {
    term: React.MutableRefObject<XTerm | null>;
    sessionId: string;
    /** Saved host id, or undefined for a local shell. */
    hostId?: string;
    /** Paste text the way typing would (honours broadcast). */
    paste: (text: string) => void;
    /** Told when the bottom input bar opens or closes, so the pane can keep the prompt clear of it. */
    onBarChange?: (open: boolean) => void;
}

export const TerminalAi = forwardRef<TerminalAiHandle, Props>(function TerminalAi({ term, sessionId, hostId, paste, onBarChange }, ref) {
    const router = useRouter();
    const status = useAi((s) => s.status);
    const configure = useAi((s) => s.configure);
    const [bar, setBar] = useState(false);
    const [hint, setHint] = useState(false);
    const [ask, setAsk] = useState('');
    const [menu, setMenu] = useState<{ x: number; y: number; selection: string } | null>(null);
    const [dialog, setDialog] = useState<{ req: AiRequest; title: string; direct?: boolean } | null>(null);
    // Ctrl+I without a window: what it's waiting for, and a warning for a dangerous command
    const [busy, setBusy] = useState<string | null>(null);
    const [danger, setDanger] = useState<string | null>(null);

    // Esc cancels a Ctrl+I request that is still being written, from the terminal or the bar.
    useEffect(() => {
        // Escape cancels a running request, also while the Ctrl+I bar is open (the bar keeps its text)
        if (!busy) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            // Only from this terminal's pane: Escape elsewhere (vim in another tab, a dialog) is left alone
            const pane = term.current?.element?.parentElement;
            const a = document.activeElement;
            if (a && a !== document.body && !pane?.contains(a)) return;
            e.preventDefault();
            e.stopPropagation();
            setDialog(null);
            setBusy(null);
            if (!bar) requestAnimationFrame(() => term.current?.focus());
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [busy, bar, term]);

    // The warning goes away on its own; the command stays at the prompt
    useEffect(() => {
        if (!danger) return;
        const t = setTimeout(() => setDanger(null), 15000);
        return () => clearTimeout(t);
    }, [danger]);
    const [mode, setMode] = useState<'command' | 'task'>('command');
    // Every answer, question and task of this terminal goes to its one AI chat
    const chatRef = useRef<AiChatHandle>(null);
    const [chatOpen, setChatOpen] = useState(false);
    const [task, setTask] = useState(false);
    const hostLabel = useHostStore((s) => (hostId ? s.hosts.find((h) => h.id === hostId)?.label : undefined));
    const inputRef = useRef<HTMLTextAreaElement>(null);
    // Set when a direct Ctrl+I command was typed at the prompt, so closing its (headless)
    // run clears the bar for the next request instead of leaving the old text.
    const insertedRef = useRef(false);

    // Empty the bar and shrink it back to one row (onChange grows it for multi-line requests).
    const clearAsk = () => {
        setAsk('');
        if (inputRef.current) inputRef.current.style.height = 'auto';
    };

    useEffect(() => {
        if (!status) useAi.getState().refresh();
    }, [status]);

    // The pane keeps the prompt above the bar while it is open
    const onBarChangeRef = useRef(onBarChange);
    onBarChangeRef.current = onBarChange;
    useEffect(() => {
        onBarChangeRef.current?.(bar);
    }, [bar]);

    useImperativeHandle(ref, () => ({
        commandBar: () => {
            const s = useAi.getState().status;
            if (!s) {
                // Status not loaded yet: load it and open whichever fits
                useAi.getState().refresh().then(() => {
                    const now = useAi.getState().status;
                    if (aiReady(now)) writeFromPrompt();
                    else if (aiDiscoverable(now) && !now?.ctrlIHintOff) setHint(true);
                });
                return true;
            }
            if (aiReady(s)) {
                writeFromPrompt();
                return true;
            }
            if (aiDiscoverable(s) && !s?.ctrlIHintOff) {
                setHint(true);
                return true;
            }
            return false;
        },
        contextMenu: (x, y) => setMenu({ x, y, selection: term.current?.getSelection() ?? '' }),
    }));

    const focusTerm = () => requestAnimationFrame(() => term.current?.focus());

    /** A password or key straight to the shell; the main process only adds it to the redactor. */
    const typeSecret = (value: string, enter: boolean) => {
        // Never log the value itself
        aiCall('ai-remember-secret', { value }).catch((e) => console.warn('[AI] Could not add the typed secret to the redactor:', (e as Error)?.message));
        sendInput(sessionId, value + (enter ? '\r' : ''));
        if (enter) focusTerm();
    };

    /** Ctrl+I: the small input at the bottom of the terminal. */
    function writeFromPrompt() {
        if (busy && dialog?.direct) return;
        setMode('command');
        setBar(true);
        requestAnimationFrame(() => inputRef.current?.focus());
    }
    const closeBar = () => {
        // Cancel a request still running for this bar before it closes
        if (dialog?.direct) {
            setDialog(null);
            setBusy(null);
        }
        setBar(false);
        clearAsk();
        focusTerm();
    };

    const submit = () => {
        // A request is already running for this bar: ignore a second Enter (busy is set
        // an effect later, so it can't guard this)
        if (dialog?.direct) return;
        const request = ask.trim();
        if (!request || !term.current) return;
        if (mode === 'task') {
            // The task runs in the AI chat; the bar stays open, cleared for the next request
            if (task) return;
            clearAsk();
            setMode('command');
            chatRef.current?.task(request);
            return;
        }
        // Keep the bar open with the text showing while the command is written; it is
        // cleared (not closed) once the command lands at the prompt.
        setDanger(null);
        setDialog({ title: 'Write a command', direct: true, req: { purpose: 'command', hostId, sessionId, request, text: recentLines(term.current, 15) } });
    };

    const loading = !!busy && !!dialog?.direct;

    const ready = aiReady(status);

    // With AI on, each terminal starts with the bar showing; the terminal keeps focus
    // (Ctrl+I moves it to the bar). Once closed it stays closed; Ctrl+I brings it back.
    const shownOnce = useRef(false);
    const [inputFocused, setInputFocused] = useState(false);
    useEffect(() => {
        if (!ready || shownOnce.current) return;
        shownOnce.current = true;
        setMode('command');
        setBar(true);
    }, [ready]);

    const items: MenuEntry[] = [];
    if (menu) {
        items.push(
            { label: 'Copy', icon: <Copy size={14} />, shortcut: 'Ctrl+Shift+C', disabled: !menu.selection, onSelect: () => navigator.clipboard.writeText(menu.selection) },
            {
                label: 'Paste',
                icon: <ClipboardPaste size={14} />,
                shortcut: 'Ctrl+Shift+V',
                onSelect: async () => {
                    const t = await navigator.clipboard.readText().catch(() => ''); // clipboard unavailable: nothing to paste
                    if (t) paste(t);
                    focusTerm();
                },
            }
        );
        if (ready) {
            items.push(
                'separator',
                {
                    label: 'Explain selection',
                    icon: <Sparkles size={14} />,
                    disabled: !menu.selection.trim(),
                    onSelect: () => chatRef.current?.request('Explain selection', { purpose: 'explain', hostId, sessionId, text: menu.selection }),
                },
                {
                    label: 'Summarise recent output',
                    icon: <FileText size={14} />,
                    onSelect: () => term.current && chatRef.current?.request('Summary of recent output', { purpose: 'summarise', hostId, sessionId, text: recentLines(term.current, 400) }),
                },
                { label: 'Write a command…', icon: <Wand2 size={14} />, shortcut: 'Ctrl+I', onSelect: () => writeFromPrompt() },
                {
                    label: 'Run a task with AI…',
                    icon: <Bot size={14} />,
                    disabled: task,
                    onSelect: () => (setMode('task'), setBar(true), requestAnimationFrame(() => inputRef.current?.focus())),
                }
            );
        }
    }

    return (
        <>
            {bar && (
                <div className="absolute left-3 right-3 bottom-3 z-40 flex items-start gap-2 rounded-lg bg-overlay border border-line-strong shadow-pop p-1.5 pl-3 animate-rise">
                    {/* Two-way switch, so it reads as a choice and not a label. Tab in the input flips it too. */}
                    <div role="radiogroup" aria-label="AI mode" className="flex shrink-0 -ml-1 rounded-md border border-line-strong bg-field p-0.5">
                        {(['command', 'task'] as const).map((m) => (
                            <button
                                key={m}
                                type="button"
                                role="radio"
                                aria-checked={mode === m}
                                tabIndex={-1}
                                disabled={m === 'task' && task}
                                onClick={() => {
                                    setMode(m);
                                    inputRef.current?.focus();
                                }}
                                title={m === 'task' ? 'Task: AI runs several commands, and asks you before changes (Tab)' : 'Command: AI writes one command at your prompt (Tab)'}
                                className={`flex items-center gap-1.5 h-[22px] px-2 rounded text-[12px] disabled:opacity-40 ${mode === m ? 'bg-accent/15 text-fg ring-1 ring-inset ring-accent/50' : 'text-muted hover:text-fg'}`}
                            >
                                {m === 'command' ? <Wand2 size={13} className={mode === m ? 'text-accent' : ''} /> : <Bot size={13} className={mode === m ? 'text-accent' : ''} />}
                                {m === 'command' ? 'Command' : 'Task'}
                            </button>
                        ))}
                    </div>
                    <textarea
                        ref={inputRef}
                        rows={1}
                        value={ask}
                        // Stays visible and legible while the command is written: read-only,
                        // not disabled (disabled greys the text and drops focus to the body)
                        readOnly={loading}
                        onFocus={() => setInputFocused(true)}
                        onBlur={() => setInputFocused(false)}
                        onChange={(e) => {
                            setAsk(e.target.value);
                            const t = e.target;
                            t.style.height = 'auto';
                            t.style.height = `${Math.min(t.scrollHeight, 132)}px`;
                            t.style.overflowY = t.scrollHeight > 132 ? 'auto' : 'hidden';
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !loading) {
                                // Tab flips Command / Task; a task can't start while one is open
                                e.preventDefault();
                                if (mode === 'task' || !task) setMode(mode === 'command' ? 'task' : 'command');
                                return;
                            }
                            if (e.key === 'Escape') {
                                e.stopPropagation();
                                // Cancel a running request but keep the bar and text to edit and resend
                                if (loading) {
                                    setDialog(null);
                                    setBusy(null);
                                } else {
                                    // Esc leaves the bar open and hands focus back to the terminal; only X closes it
                                    focusTerm();
                                }
                            } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                submit();
                            }
                        }}
                        placeholder={!inputFocused ? `Press Ctrl+I to ${mode === 'command' ? 'ask AI for a command' : 'give AI a task'}` : mode === 'command' ? 'Describe a command, like “find files over 1 GB”' : 'Describe a task, like “find out why nginx won’t start”'}
                        aria-label={mode === 'command' ? 'Describe the command you want' : 'Describe the task for AI'}
                        className="flex-1 min-w-0 min-h-7 max-h-[132px] py-1 overflow-hidden resize-none bg-transparent text-[14px] leading-5 text-fg placeholder:text-subtle outline-none"
                    />
                    {loading ? (
                        <span className="flex items-center h-7 gap-1.5 text-[12px] text-subtle shrink-0" role="status" aria-live="polite">
                            <Loader2 size={13} className="animate-spin" />
                            <span className="hidden sm:inline truncate max-w-[180px]">{busy}</span>
                            <span>Esc to cancel</span>
                        </span>
                    ) : !inputFocused ? null : (
                        <span className="hidden sm:flex items-center h-7 gap-1 text-[12px] text-subtle shrink-0">
                            <Kbd>Enter</Kbd> to ask · <Kbd>Shift+Enter</Kbd> new line
                        </span>
                    )}
                    <IconButton label="AI chat" onClick={() => chatRef.current?.open()}>
                        <MessageSquare size={14} />
                    </IconButton>
                    <IconButton label="Close" onClick={closeBar}>
                        <X size={14} />
                    </IconButton>
                </div>
            )}

            {hint && (
                <div className="absolute right-3 bottom-3 z-40 w-[340px] rounded-lg bg-overlay border border-line-strong shadow-pop p-4 animate-pop" role="status">
                    <div className="flex items-start gap-3">
                        <Sparkles size={16} className="text-accent shrink-0 mt-0.5" />
                        <div className="min-w-0">
                            <p className="text-[14px] font-medium text-fg">Ctrl+I writes commands for you</p>
                            <p className="text-[13px] text-muted mt-1">
                                Press Ctrl+I, describe what you want, and an AI model writes the command at your prompt. Nothing runs until you press Enter. It’s off until you add your own API key or a model on this computer.
                            </p>
                        </div>
                        <IconButton
                            size="sm"
                            label="Close"
                            className="-mt-1 -mr-1"
                            onClick={() => {
                                setHint(false);
                                focusTerm();
                            }}
                        >
                            <X size={14} />
                        </IconButton>
                    </div>
                    <div className="flex justify-end gap-2 mt-3">
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                                setHint(false);
                                configure({ ctrlIHintOff: true }).catch((e) => console.warn('[AI] Could not save the hint setting:', (e as Error)?.message));
                                focusTerm();
                            }}
                        >
                            Don’t show again
                        </Button>
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                                setHint(false);
                                router.push('/settings?tab=ai');
                            }}
                        >
                            Set up AI
                        </Button>
                    </div>
                </div>
            )}

            {/* Always-there way in: opens the AI chat, empty, so nothing is sent until asked. Ctrl+I is
                the command bar. A hidden chat shows its own button here instead */}
            {ready && !chatOpen && !dialog && !bar && !hint && <AiBubble label="AI chat about this terminal" onClick={() => chatRef.current?.open()} />}

            {menu && <Menu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}

            <AiChat
                ref={chatRef}
                term={term}
                sessionId={sessionId}
                hostId={hostId}
                subtitle={hostId ? hostLabel : 'Local shell'}
                raised={bar}
                onInsert={(command) => {
                    sendInput(sessionId, command);
                    focusTerm();
                }}
                onSecret={typeSecret}
                onFocusTerm={focusTerm}
                onOpenChange={setChatOpen}
                onTaskRunning={setTask}
            />

            {/* When the bar is open it shows its own spinner; this standalone pill is only for
                a direct request with no bar (e.g. from the context menu). */}
            {loading && !bar && (
                <div
                    role="status"
                    aria-live="polite"
                    className="absolute left-3 bottom-3 z-40 max-w-[calc(100%-1.5rem)] flex items-center gap-2 rounded-lg border border-line-strong bg-overlay text-muted shadow-pop px-3 py-2 text-[13px] animate-rise"
                >
                    <Loader2 size={14} className="animate-spin shrink-0" />
                    <span className="truncate">{busy}</span>
                    <span className="text-subtle shrink-0">Esc to cancel</span>
                </div>
            )}
            {danger && !loading && (
                <div
                    role="status"
                    aria-live="polite"
                    // Above the bar when it is open, so the two don't stack on each other
                    className={`absolute left-3 ${bar ? 'bottom-16' : 'bottom-3'} z-40 max-w-[calc(100%-1.5rem)] flex items-center gap-2 rounded-lg border border-danger/50 bg-danger-soft text-danger shadow-pop px-3 py-2 text-[13px] animate-rise`}
                >
                    <AlertTriangle size={14} className="shrink-0" />
                    <span>This command {danger}. It is at the prompt, not run: read it before you press Enter.</span>
                    <IconButton size="sm" label="Dismiss" onClick={() => setDanger(null)}>
                        <X size={13} />
                    </IconButton>
                </div>
            )}

            <AiDialog
                request={dialog?.req ?? null}
                title={dialog?.title ?? ''}
                direct={dialog?.direct ? { onBusy: setBusy, onDanger: (why) => setDanger(why) } : undefined}
                onClose={() => {
                    const inserted = insertedRef.current;
                    insertedRef.current = false;
                    setDialog(null);
                    setBusy(null);
                    // A direct command just landed: keep the bar open, clear it for the next
                    // request, and focus the terminal so Enter runs what was inserted.
                    if (inserted) clearAsk();
                    focusTerm();
                }}
                onInsert={(command) => {
                    insertedRef.current = true;
                    sendInput(sessionId, command);
                    focusTerm();
                }}
                onHide={focusTerm}
                raised={bar}
                onSecret={typeSecret}
            />
        </>
    );
});
