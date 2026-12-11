'use client';

import React, { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { useRouter } from 'next/navigation';
import type { Terminal as XTerm } from '@xterm/xterm';
import { AlertTriangle, Bot, ClipboardPaste, Copy, FileText, Loader2, Sparkles, Wand2, X } from 'lucide-react';
import { AiBubble, Button, IconButton, Kbd, Menu, MenuEntry } from '../ui';
import { AiDialog } from './AiDialog';
import { AgentTask } from './AgentTask';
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
}

export const TerminalAi = forwardRef<TerminalAiHandle, Props>(function TerminalAi({ term, sessionId, hostId, paste }, ref) {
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

    // Esc cancels a Ctrl+I request that is still being written
    useEffect(() => {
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
            focusTerm();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [busy]);

    // The warning goes away on its own; the command stays at the prompt
    useEffect(() => {
        if (!danger) return;
        const t = setTimeout(() => setDanger(null), 15000);
        return () => clearTimeout(t);
    }, [danger]);
    const [mode, setMode] = useState<'command' | 'task'>('command');
    const [task, setTask] = useState<{ goal: string; key: number } | null>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        if (!status) useAi.getState().refresh();
    }, [status]);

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

    /** Ctrl+I: the small input at the bottom of the terminal. */
    function writeFromPrompt() {
        if (busy && dialog?.direct) return;
        setMode('command');
        setBar(true);
        requestAnimationFrame(() => inputRef.current?.focus());
    }
    const closeBar = () => {
        setBar(false);
        setAsk('');
        focusTerm();
    };

    const submit = () => {
        const request = ask.trim();
        if (!request || !term.current) return;
        setBar(false);
        setAsk('');
        if (mode === 'task') setTask({ goal: request, key: Date.now() });
        else {
            setDanger(null);
            setDialog({ title: 'Write a command', direct: true, req: { purpose: 'command', hostId, sessionId, request, text: recentLines(term.current, 15) } });
        }
    };

    const ready = aiReady(status);
    const discover = aiDiscoverable(status);

    const items: MenuEntry[] = [];
    if (menu) {
        items.push(
            { label: 'Copy', icon: <Copy size={14} />, shortcut: 'Ctrl+Shift+C', disabled: !menu.selection, onSelect: () => navigator.clipboard.writeText(menu.selection) },
            {
                label: 'Paste',
                icon: <ClipboardPaste size={14} />,
                shortcut: 'Ctrl+Shift+V',
                onSelect: async () => {
                    const t = await navigator.clipboard.readText().catch(() => '');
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
                    onSelect: () => setDialog({ title: 'Explain selection', req: { purpose: 'explain', hostId, sessionId, text: menu.selection } }),
                },
                {
                    label: 'Summarise recent output',
                    icon: <FileText size={14} />,
                    onSelect: () => term.current && setDialog({ title: 'Summary of recent output', req: { purpose: 'summarise', hostId, sessionId, text: recentLines(term.current, 400) } }),
                },
                { label: 'Write a command…', icon: <Wand2 size={14} />, shortcut: 'Ctrl+I', onSelect: () => writeFromPrompt() },
                {
                    label: 'Run a task with AI…',
                    icon: <Bot size={14} />,
                    disabled: !!task,
                    onSelect: () => (setMode('task'), setBar(true), requestAnimationFrame(() => inputRef.current?.focus())),
                }
            );
        } else if (discover) {
            items.push('separator', { label: 'Set up AI…', icon: <Sparkles size={14} />, onSelect: () => router.push('/settings?tab=ai') });
        }
    }

    return (
        <>
            {bar && (
                <div className="absolute left-3 right-3 bottom-3 z-40 flex items-start gap-2 rounded-lg bg-overlay border border-line-strong shadow-pop p-1.5 pl-3 animate-rise">
                    <button
                        type="button"
                        onClick={() => {
                            setMode(mode === 'command' ? 'task' : 'command');
                            inputRef.current?.focus();
                        }}
                        disabled={!!task && mode === 'command'}
                        title={mode === 'command' ? 'Switch to a task: AI runs several commands, each one approved by you' : 'Switch to writing one command'}
                        className="flex items-center gap-1.5 h-7 px-2 -ml-1 rounded-md text-[12px] text-muted hover:text-fg hover:bg-hover shrink-0"
                    >
                        {mode === 'command' ? <Wand2 size={14} className="text-accent" /> : <Bot size={14} className="text-accent" />}
                        {mode === 'command' ? 'Command' : 'Task'}
                    </button>
                    <textarea
                        ref={inputRef}
                        rows={1}
                        value={ask}
                        onChange={(e) => {
                            setAsk(e.target.value);
                            const t = e.target;
                            t.style.height = 'auto';
                            t.style.height = `${Math.min(t.scrollHeight, 132)}px`;
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                                e.stopPropagation();
                                closeBar();
                            } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                submit();
                            }
                        }}
                        placeholder={mode === 'command' ? 'Describe the command, like “find files over 1 GB in this folder”' : 'Describe a task, like “find out why nginx won’t start”'}
                        aria-label={mode === 'command' ? 'Describe the command you want' : 'Describe the task for AI'}
                        className="flex-1 min-w-0 min-h-7 max-h-[132px] py-1 resize-none bg-transparent text-[14px] leading-5 text-fg placeholder:text-subtle outline-none"
                    />
                    <span className="hidden sm:flex items-center h-7 gap-1 text-[12px] text-subtle shrink-0">
                        <Kbd>Enter</Kbd> to ask · <Kbd>Shift+Enter</Kbd> new line
                    </span>
                    <IconButton size="sm" label="Close (Esc)" onClick={closeBar}>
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
                                configure({ ctrlIHintOff: true }).catch(() => {});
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

            {/* Always-there way in: opens the Ctrl+I input. A hidden answer panel shows its own button here instead */}
            {ready && !status?.hidden && !dialog && !bar && !task && !hint && <AiBubble label="Ask AI (Ctrl+I)" onClick={writeFromPrompt} />}

            {menu && <Menu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}

            {task && (
                <AgentTask
                    key={task.key}
                    sessionId={sessionId}
                    goal={task.goal}
                    onClose={() => {
                        setTask(null);
                        focusTerm();
                    }}
                />
            )}

            {((busy && dialog?.direct) || danger) && (
                <div
                    role="status"
                    aria-live="polite"
                    className={`absolute left-3 bottom-3 z-40 max-w-[calc(100%-1.5rem)] flex items-center gap-2 rounded-lg border shadow-pop px-3 py-2 text-[13px] animate-rise ${danger && !(busy && dialog?.direct) ? 'bg-danger-soft border-danger/50 text-danger' : 'bg-overlay border-line-strong text-muted'}`}
                >
                    {busy && dialog?.direct ? (
                        <>
                            <Loader2 size={14} className="animate-spin shrink-0" />
                            <span className="truncate">{busy}</span>
                            <span className="text-subtle shrink-0">Esc to cancel</span>
                        </>
                    ) : (
                        <>
                            <AlertTriangle size={14} className="shrink-0" />
                            <span>This command {danger}. It is at the prompt, not run: read it before you press Enter.</span>
                            <IconButton size="sm" label="Dismiss" onClick={() => setDanger(null)}>
                                <X size={13} />
                            </IconButton>
                        </>
                    )}
                </div>
            )}

            <AiDialog
                request={dialog?.req ?? null}
                title={dialog?.title ?? ''}
                direct={dialog?.direct ? { onBusy: setBusy, onDanger: (why) => setDanger(why) } : undefined}
                onClose={() => {
                    setDialog(null);
                    setBusy(null);
                    focusTerm();
                }}
                onInsert={(command) => {
                    sendInput(sessionId, command);
                    focusTerm();
                }}
                onHide={focusTerm}
                raised={bar}
                // Straight to the shell; the main process only adds it to the redactor
                onSecret={(value, enter) => {
                    aiCall('ai-remember-secret', { value }).catch(() => {});
                    sendInput(sessionId, value + (enter ? '\r' : ''));
                    if (enter) focusTerm();
                }}
            />
        </>
    );
});
