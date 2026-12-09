'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Check, CornerDownLeft, Search, Settings2 } from 'lucide-react';
import { useHostStore } from '@/stores/hostStore';
import { useSessionStore, tabTitle, LOCAL_HOST_ID } from '@/stores/sessionStore';
import { ConnectionInfo, useConnectionStore } from '@/stores/connectionStore';
import { Snippet, snippetPayload, snippetsForHosts, byRecentUse, useSnippetStore } from '@/stores/snippetStore';
import { allTerminalPanes, panesOfTab, sendInput } from '@/lib/terminalInput';
import { StatusDot } from './StatusDot';
import { cn } from './ui';

/**
 * Send a snippet to these terminal panes and remember it was used.
 * Returns how many panes it was sent to.
 */
export function runSnippet(snippet: Snippet, paneIds: string[]): number {
    const targets = Array.from(new Set(paneIds));
    if (targets.length === 0) return 0;
    const data = snippetPayload(snippet);
    for (const id of targets) sendInput(id, data);
    useSnippetStore.getState().markUsed(snippet.id);
    return targets.length;
}

/** Terminal panes of the active tab (the tab and its split), or none when no terminal tab is active. */
export function activeTerminalPanes(): string[] {
    const { activeSessionId } = useSessionStore.getState();
    if (!activeSessionId) return [];
    const terminals = new Set(allTerminalPanes().map((p) => p.id));
    return panesOfTab(activeSessionId).filter((id) => terminals.has(id));
}

/** A pane can take input once its shell is up. Local shells may not report a state at all. */
export function canReceiveInput(pane: { type: 'ssh' | 'local' }, info?: ConnectionInfo) {
    if (info) return info.state === 'connected';
    return pane.type === 'local';
}

interface SnippetPickerProps {
    /** A point, or the rect of the button that opened the picker (the picker opens below it). */
    anchor: { x: number; y: number } | DOMRect;
    onClose: () => void;
    /** Panes ticked when the picker opens. Defaults to the active tab's terminal panes. */
    defaultTargets?: string[];
}

const WIDTH = 380;

export function SnippetPicker({ anchor, onClose, defaultTargets }: SnippetPickerProps) {
    const router = useRouter();
    const snippets = useSnippetStore((s) => s.snippets);
    const hosts = useHostStore((s) => s.hosts);
    const sessions = useSessionStore((s) => s.sessions);
    const connections = useConnectionStore((s) => s.connections);

    // Recomputed whenever tabs change
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const panes = useMemo(() => allTerminalPanes(), [sessions]);
    const [initialTargets] = useState(() => defaultTargets ?? activeTerminalPanes());

    const isSendable = (id: string) => {
        const pane = panes.find((p) => p.id === id);
        return !!pane && canReceiveInput(pane, connections[id]);
    };

    const [selected, setSelected] = useState<string[]>(() => initialTargets);
    const targets = selected.filter(isSendable);

    const [query, setQuery] = useState('');
    const [index, setIndex] = useState(0);
    const ref = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    // Snippets for the hosts we are about to send to (the active tab's when nothing is ticked)
    const relevant = useMemo(() => {
        const ids = (selected.length ? selected : initialTargets)
            .map((id) => panes.find((p) => p.id === id)?.hostId)
            .filter((h): h is string => !!h && h !== LOCAL_HOST_ID);
        if (ids.length === 0 && (selected.length || initialTargets.length)) return snippetsForHosts([], snippets);
        if (ids.length === 0) return [...snippets].sort(byRecentUse);
        return snippetsForHosts(ids, snippets);
    }, [snippets, selected, initialTargets, panes]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return relevant;
        return relevant.filter((s) => s.name.toLowerCase().includes(q) || s.command.toLowerCase().includes(q));
    }, [relevant, query]);

    useEffect(() => setIndex(0), [query]);
    useEffect(() => {
        listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [index]);

    // Position: below a rect, or at a point, kept inside the window
    const isRect = 'width' in anchor;
    const ax = isRect ? anchor.left : anchor.x;
    const ay = isRect ? anchor.bottom + 4 : anchor.y;
    const [pos, setPos] = useState({ left: ax, top: ay });
    useLayoutEffect(() => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        let top = ay;
        if (top + r.height > window.innerHeight - 8 && isRect) top = (anchor as DOMRect).top - r.height - 4;
        setPos({
            left: Math.max(8, Math.min(ax, window.innerWidth - r.width - 8)),
            top: Math.max(8, Math.min(top, window.innerHeight - r.height - 8)),
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ax, ay]);

    useEffect(() => {
        const onDown = (e: MouseEvent) => {
            if (ref.current?.contains(e.target as Node)) return;
            onCloseRef.current();
        };
        const onBlur = () => onCloseRef.current();
        window.addEventListener('mousedown', onDown);
        window.addEventListener('resize', onBlur);
        return () => {
            window.removeEventListener('mousedown', onDown);
            window.removeEventListener('resize', onBlur);
        };
    }, []);

    const choose = (snippet?: Snippet) => {
        if (!snippet || targets.length === 0) return;
        runSnippet(snippet, targets);
        onClose();
    };

    const manage = () => {
        onClose();
        router.push('/snippets/');
    };

    const togglePane = (id: string) => setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setIndex((i) => Math.min(filtered.length - 1, i + 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((i) => Math.max(0, i - 1));
        } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
            e.preventDefault();
            choose(filtered[index]);
        }
    };

    const hostLabel = (hostId: string) =>
        hostId === LOCAL_HOST_ID ? 'Local terminal' : hosts.find((h) => h.id === hostId)?.label || 'Deleted host';

    const noTerminals = panes.length === 0;

    return createPortal(
        <div
            ref={ref}
            onKeyDown={onKeyDown}
            role="dialog"
            aria-label="Run snippet"
            className="fixed z-[200] rounded-lg bg-overlay border border-line-strong shadow-pop animate-pop flex flex-col"
            style={{ left: pos.left, top: pos.top, width: WIDTH }}
        >
            <div className="flex items-center gap-2 h-10 px-3 border-b border-line shrink-0">
                <Search size={14} className="text-subtle shrink-0" />
                <input
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Run a snippet…"
                    aria-label="Search snippets"
                    className="flex-1 bg-transparent text-[14px] text-fg placeholder:text-subtle outline-none"
                />
            </div>

            <div ref={listRef} role="listbox" aria-label="Snippets" className="max-h-[260px] overflow-y-auto py-1">
                {snippets.length === 0 ? (
                    <div className="px-3 py-4 text-[14px] text-muted">
                        No snippets yet.{' '}
                        <button onClick={manage} className="text-fg underline underline-offset-2 hover:no-underline">
                            Create one
                        </button>
                    </div>
                ) : relevant.length === 0 ? (
                    <div className="px-3 py-4 text-[14px] text-muted">No snippets for these hosts.</div>
                ) : filtered.length === 0 ? (
                    <div className="px-3 py-4 text-[14px] text-muted">No snippets match “{query.trim()}”.</div>
                ) : (
                    filtered.map((s, i) => {
                        const firstLine = s.command.split('\n')[0];
                        const more = s.command.replace(/\s+$/, '').split('\n').length - 1;
                        return (
                            <div
                                key={s.id}
                                data-index={i}
                                role="option"
                                aria-selected={i === index}
                                aria-disabled={targets.length === 0}
                                onMouseEnter={() => setIndex(i)}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => choose(s)}
                                className={cn(
                                    'flex items-center gap-2 px-3 py-1.5 select-none',
                                    targets.length ? 'cursor-pointer' : 'cursor-default',
                                    i === index && 'bg-hover'
                                )}
                            >
                                <div className="flex-1 min-w-0">
                                    <div className="text-[14px] text-fg truncate leading-tight">{s.name}</div>
                                    <div className="text-[12px] text-subtle font-mono truncate leading-tight mt-0.5">
                                        {firstLine}
                                        {more > 0 && <span className="font-sans"> +{more} more {more === 1 ? 'line' : 'lines'}</span>}
                                    </div>
                                </div>
                                {i === index && targets.length > 0 && (
                                    <span className="shrink-0 flex items-center gap-1 text-[12px] text-subtle">
                                        <CornerDownLeft size={12} className="-translate-y-px" />
                                        {s.runImmediately ? 'Run' : 'Paste'}
                                    </span>
                                )}
                            </div>
                        );
                    })
                )}
            </div>

            <div className="border-t border-line px-1 py-1.5">
                <div className="px-2 pb-1 text-xs font-medium text-subtle">Send to</div>
                {noTerminals ? (
                    <p className="px-2 pb-1 text-[13px] text-muted">No terminal is open. Open an SSH or local terminal tab to send snippets.</p>
                ) : (
                    <div className="max-h-[140px] overflow-y-auto">
                        {panes.map((p) => {
                            const tab = sessions.find((s) => s.id === p.tabId);
                            const title = tab ? tabTitle(tab, sessions) : hostLabel(p.hostId);
                            const host = hostLabel(p.hostId);
                            const info = connections[p.id];
                            const sendable = canReceiveInput(p, info);
                            const checked = sendable && selected.includes(p.id);
                            const isSplit = p.id !== p.tabId;
                            return (
                                <button
                                    key={p.id}
                                    type="button"
                                    role="checkbox"
                                    aria-checked={checked}
                                    disabled={!sendable}
                                    onClick={() => togglePane(p.id)}
                                    className="w-full flex items-center gap-2.5 h-8 px-2 rounded-md text-left hover:bg-hover disabled:opacity-50 disabled:hover:bg-transparent"
                                >
                                    <span
                                        className={cn(
                                            'w-4 h-4 rounded flex items-center justify-center shrink-0 border',
                                            checked ? 'bg-accent border-accent text-accent-fg' : 'border-line-strong'
                                        )}
                                    >
                                        {checked && <Check size={12} strokeWidth={3} />}
                                    </span>
                                    <span className="flex-1 min-w-0 flex items-baseline gap-1.5">
                                        <span className="truncate text-[13px] text-fg">
                                            {title}
                                            {isSplit && <span className="text-subtle"> (split)</span>}
                                        </span>
                                        {host !== title && <span className="truncate text-xs text-subtle">{host}</span>}
                                    </span>
                                    {sendable ? (
                                        <StatusDot state="connected" />
                                    ) : (
                                        <span className="shrink-0 flex items-center gap-1.5 text-xs text-subtle">
                                            <StatusDot state={info?.state || 'idle'} />
                                            Not connected
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            <div className="flex items-center justify-between gap-2 h-9 px-3 border-t border-line text-xs text-subtle shrink-0">
                <span>
                    {noTerminals
                        ? ''
                        : targets.length === 0
                          ? 'Tick a terminal to send to'
                          : `Sends to ${targets.length} ${targets.length === 1 ? 'terminal' : 'terminals'}`}
                </span>
                <button onClick={manage} className="flex items-center gap-1 text-muted hover:text-fg">
                    <Settings2 size={12} className="-translate-y-px" />
                    Manage snippets
                </button>
            </div>
        </div>,
        document.body
    );
}
