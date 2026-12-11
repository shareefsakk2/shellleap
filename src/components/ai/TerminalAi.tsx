'use client';

import React, { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { useRouter } from 'next/navigation';
import type { Terminal as XTerm } from '@xterm/xterm';
import { Bot, ClipboardPaste, Copy, FileText, Sparkles, Wand2, X } from 'lucide-react';
import { Button, IconButton, Kbd, Menu, MenuEntry } from '../ui';
import { AiDialog } from './AiDialog';
import { AgentTask } from './AgentTask';
import { AiRequest, aiDiscoverable, aiReady, recentLines, useAi } from '@/lib/ai';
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
    const [dialog, setDialog] = useState<{ req: AiRequest; title: string } | null>(null);
    const [mode, setMode] = useState<'command' | 'task'>('command');
    const [task, setTask] = useState<{ goal: string; key: number } | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);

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
                    if (aiReady(now)) {
                        setBar(true);
                        requestAnimationFrame(() => inputRef.current?.focus());
                    } else if (aiDiscoverable(now) && !now?.ctrlIHintOff) setHint(true);
                });
                return true;
            }
            if (aiReady(s)) {
                setBar(true);
                requestAnimationFrame(() => inputRef.current?.focus());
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
        else setDialog({ title: 'Write a command', req: { purpose: 'command', hostId, sessionId, request, text: recentLines(term.current, 15) } });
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
                { label: 'Write a command…', icon: <Wand2 size={14} />, shortcut: 'Ctrl+I', onSelect: () => (setMode('command'), setBar(true), requestAnimationFrame(() => inputRef.current?.focus())) },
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
                <div className="absolute left-3 right-3 bottom-3 z-40 flex items-center gap-2 rounded-lg bg-overlay border border-line-strong shadow-pop p-1.5 pl-3 animate-pop">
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
                    <input
                        ref={inputRef}
                        value={ask}
                        onChange={(e) => setAsk(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                                e.stopPropagation();
                                closeBar();
                            } else if (e.key === 'Enter') submit();
                        }}
                        placeholder={mode === 'command' ? 'Describe the command, like “find files over 1 GB in this folder”' : 'Describe a task, like “find out why nginx won’t start”'}
                        aria-label={mode === 'command' ? 'Describe the command you want' : 'Describe the task for AI'}
                        className="flex-1 min-w-0 h-7 bg-transparent text-[14px] text-fg placeholder:text-subtle outline-none"
                    />
                    <span className="hidden sm:flex items-center gap-1 text-[12px] text-subtle shrink-0">
                        <Kbd>Enter</Kbd> to ask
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
                                Describe what you want and an AI model suggests the command. It’s off until you add your own API key or a model on this computer.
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

            <AiDialog
                request={dialog?.req ?? null}
                title={dialog?.title ?? ''}
                onClose={() => {
                    setDialog(null);
                    focusTerm();
                }}
                onInsert={(command) => {
                    sendInput(sessionId, command);
                    focusTerm();
                }}
            />
        </>
    );
});
