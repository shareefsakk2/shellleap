'use client';

import { lockApp, OPEN_PALETTE_EVENT } from '@/lib/lock';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import {
    Search, Terminal as TerminalIcon, Folder, SquareTerminal, Columns2, Rows2, Radio, X, RotateCw, Server, KeyRound,
    SquareCode, Settings2, Plus, FileDown, Zap, AppWindow, PanelLeft, Sparkles, Lock,
} from 'lucide-react';
import { useAi, aiDiscoverable } from '@/lib/ai';
import clsx from 'clsx';
import { useHostStore } from '@/stores/hostStore';
import { useSessionStore, tabTitle, SessionType } from '@/stores/sessionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useSnippetStore, snippetsForHosts, byRecentUse } from '@/stores/snippetStore';
import { runSnippet, activeTerminalPanes } from './SnippetPicker';

interface Props {
    /** Open a tab for a saved host, or a local shell (`type` 'local'). */
    openSession: (hostId: string, type: SessionType) => void;
    /** Split the active tab. */
    split: (kind: 'same' | 'local', direction: 'right' | 'down') => void;
    /** Close the active tab (asks first when the setting is on). */
    closeActive: () => void;
}

interface Item {
    id: string;
    group: string;
    title: string;
    detail?: string;
    icon: React.ReactNode;
    /** Extra words that should match the query but aren't shown. */
    keywords?: string;
    /** Shown on the right of the selected row. */
    hint?: string;
    /** Give the keyboard back to whatever had it before (the terminal), for actions that don't move focus. */
    refocus?: boolean;
    run: (shift: boolean) => void;
}

/** `user@host`, `user@host:2222`, `user@[::1]:22` */
export function parseQuickConnect(text: string): { username: string; host: string; port: number } | null {
    const m = /^([^@\s]+)@(\[[^\]\s]+\]|[^\s:@\[\]]+)(?::(\d{1,5}))?$/.exec(text.trim());
    if (!m) return null;
    const port = m[3] ? Number(m[3]) : 22;
    if (port < 1 || port > 65535) return null;
    return { username: m[1], host: m[2].replace(/^\[|\]$/g, ''), port };
}

/** Higher is better; -1 means no match. Substring beats a scattered subsequence. */
function score(query: string, text: string): number {
    if (!query) return 0;
    const t = text.toLowerCase();
    const at = t.indexOf(query);
    // Ties keep list order (hosts before tabs, SSH split before local), so no length penalty
    if (at !== -1) return 1000 - at * 2 + (at === 0 || /\W/.test(t[at - 1]) ? 50 : 0);
    let i = 0;
    let gaps = 0;
    let last = -1;
    for (let j = 0; j < t.length && i < query.length; j++) {
        if (t[j] === query[i]) {
            if (last !== -1) gaps += j - last - 1;
            last = j;
            i++;
        }
    }
    return i === query.length ? 500 - gaps : -1;
}

const GROUP_ORDER = ['Connect', 'Hosts', 'Tabs', 'Snippets', 'Actions', 'Go to'];

/**
 * Ctrl+Shift+P (or Ctrl+K outside a terminal): one search box for hosts, open tabs,
 * snippets and app actions. Typing `user@host:port` connects to a server that isn't saved yet.
 */
export function CommandPalette({ openSession, split, closeActive }: Props) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [index, setIndex] = useState(0);
    const listRef = useRef<HTMLDivElement>(null);
    const returnFocus = useRef<HTMLElement | null>(null);

    const hosts = useHostStore((s) => s.hosts);
    const sessions = useSessionStore((s) => s.sessions);
    const activeSessionId = useSessionStore((s) => s.activeSessionId);
    const closedCount = useSessionStore((s) => s.closedStack.length);
    const snippets = useSnippetStore((s) => s.snippets);
    const defaultType = useSettingsStore((s) => s.settings.behavior.defaultConnectionType);
    const otherType = defaultType === 'ssh' ? 'sftp' : 'ssh';

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!e.ctrlKey || e.altKey || e.metaKey) return;
            const inTerminal = !!(document.activeElement as HTMLElement | null)?.closest?.('.xterm');
            const palette = e.shiftKey && e.code === 'KeyP';
            // Plain Ctrl+K means "kill to end of line" in a shell, so it only opens the palette elsewhere
            const quick = !e.shiftKey && e.code === 'KeyK' && !inTerminal;
            if (!palette && !quick) return;
            e.preventDefault();
            e.stopPropagation();
            // Reset here, not in an effect, so a fast typist's first keys aren't wiped
            setQuery('');
            setIndex(0);
            setOpen((o) => {
                if (!o) returnFocus.current = document.activeElement as HTMLElement | null;
                return !o;
            });
        };
        const onOpen = () => {
            setQuery('');
            setIndex(0);
            returnFocus.current = document.activeElement as HTMLElement | null;
            setOpen(true);
        };
        window.addEventListener('keydown', onKey, true);
        window.addEventListener(OPEN_PALETTE_EVENT, onOpen);
        return () => {
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener(OPEN_PALETTE_EVENT, onOpen);
        };
    }, []);

    const close = (refocus = true) => {
        setOpen(false);
        if (refocus) requestAnimationFrame(() => returnFocus.current?.focus?.());
    };

    const items = useMemo<Item[]>(() => {
        if (!open) return [];
        const active = sessions.find((s) => s.id === activeSessionId);
        const list: Item[] = [];

        const qc = parseQuickConnect(query);
        if (qc) {
            const existing = hosts.find(
                (h) => h.address === qc.host && h.username === qc.username && (Number(h.port) || 22) === qc.port
            );
            const label = `${qc.username}@${qc.host}${qc.port !== 22 ? `:${qc.port}` : ''}`;
            list.push({
                id: 'quick',
                group: 'Connect',
                title: existing ? `Connect to ${existing.label}` : `Connect to ${label}`,
                detail: existing ? 'Saved host' : 'Saved to your hosts so you can edit it later',
                icon: <Zap size={14} className="text-accent" />,
                hint: `Enter: ${defaultType.toUpperCase()} · Shift+Enter: ${otherType.toUpperCase()}`,
                run: (shift) => {
                    let id = existing?.id;
                    if (!id) {
                        id = crypto.randomUUID();
                        useHostStore.getState().addHost({ id, label, address: qc.host, username: qc.username, port: qc.port });
                    }
                    openSession(id, shift ? otherType : defaultType);
                },
            });
        }

        for (const h of hosts) {
            list.push({
                id: `host-${h.id}`,
                group: 'Hosts',
                title: h.label,
                detail: `${h.username}@${h.address}${h.port && Number(h.port) !== 22 ? `:${h.port}` : ''}`,
                icon: defaultType === 'ssh' ? <TerminalIcon size={14} className="text-ssh" /> : <Folder size={14} className="text-sftp" />,
                hint: `Enter: ${defaultType.toUpperCase()} · Shift+Enter: ${otherType.toUpperCase()}`,
                run: (shift) => openSession(h.id, shift ? otherType : defaultType),
            });
        }

        for (const s of sessions) {
            list.push({
                id: `tab-${s.id}`,
                group: 'Tabs',
                title: tabTitle(s, sessions),
                detail: s.type === 'ssh' ? 'SSH' : s.type === 'sftp' ? 'SFTP' : 'Local shell',
                keywords: 'tab switch',
                icon: <AppWindow size={14} className="text-muted" />,
                run: () => {
                    useSessionStore.getState().setActiveSession(s.id);
                    router.push('/');
                },
            });
        }

        const panes = activeTerminalPanes();
        if (panes.length > 0 && active) {
            const hostIds = [active.hostId, active.split?.hostId].filter(Boolean) as string[];
            for (const sn of snippetsForHosts(hostIds, snippets).sort(byRecentUse)) {
                list.push({
                    id: `snippet-${sn.id}`,
                    group: 'Snippets',
                    title: sn.name,
                    detail: sn.command.split('\n')[0],
                    keywords: 'snippet run',
                    icon: <SquareCode size={14} className="text-muted" />,
                    hint: panes.length > 1 ? `Runs in ${panes.length} panes` : 'Runs in this tab',
                    refocus: true,
                    run: () => {
                        runSnippet(sn, panes);
                        router.push('/');
                    },
                });
            }
        }

        const act = (id: string, title: string, icon: React.ReactNode, run: () => void, keywords?: string, refocus = false) =>
            list.push({ id: `act-${id}`, group: 'Actions', title, icon, run, keywords, refocus });

        act('local', 'New local terminal', <SquareTerminal size={14} className="text-muted" />, () => openSession('', 'local'), 'shell open');
        if (active) {
            if (active.split) {
                if (active.type !== 'sftp' && active.split.type !== 'sftp') {
                    act('broadcast', active.broadcast ? 'Stop typing in both panes' : 'Type in both panes', <Radio size={14} className="text-muted" />, () =>
                        useSessionStore.getState().toggleBroadcast(active.id), 'broadcast split', true
                    );
                }
                act('unsplit', 'Close split', <X size={14} className="text-muted" />, () => {
                    useSessionStore.getState().setSplit(active.id, undefined);
                    // The closed pane may have had the keyboard; hand it to the one that stays
                    requestAnimationFrame(() => document.querySelector<HTMLElement>('[role=tabpanel]:not(.invisible) .xterm-helper-textarea')?.focus());
                });
            } else {
                const same = active.type === 'local' ? 'local shell' : active.type === 'sftp' ? 'terminal' : 'SSH terminal';
                act('split-right', `Split right: ${same}`, <Columns2 size={14} className="text-muted" />, () => split('same', 'right'), 'pane');
                act('split-down', `Split down: ${same}`, <Rows2 size={14} className="text-muted" />, () => split('same', 'down'), 'pane');
                if (active.type !== 'local') {
                    act('split-local', 'Split right: local shell', <SquareTerminal size={14} className="text-muted" />, () => split('local', 'right'), 'pane');
                }
            }
            act('close', 'Close tab', <X size={14} className="text-muted" />, closeActive);
        }
        if (closedCount > 0) {
            act('reopen', 'Reopen closed tab', <RotateCw size={14} className="text-muted" />, () => {
                useSessionStore.getState().reopenClosed();
                router.push('/');
            }, 'undo');
        }
        act('new-host', 'New host', <Plus size={14} className="text-muted" />, () => router.push('/hosts?action=new'), 'add server');
        act('import', 'Import hosts from ~/.ssh/config', <FileDown size={14} className="text-muted" />, () => router.push('/hosts?action=import'), 'ssh config');
        const ai = useAi.getState().status;
        if (aiDiscoverable(ai)) act('ai-setup', 'Set up AI…', <Sparkles size={14} className="text-muted" />, () => router.push('/settings?tab=ai'), 'ai claude anthropic openai ollama model key');
        else if (ai?.enabled) act('ai-settings', 'AI settings', <Sparkles size={14} className="text-muted" />, () => router.push('/settings?tab=ai'), 'ai model key privacy activity log');
        act('lock', 'Lock ShellLeap', <Lock size={14} className="text-muted" />, lockApp, 'lock vault close sessions ctrl+shift+l');
        act('sidebar', 'Toggle sidebar', <PanelLeft size={14} className="text-muted" />, () => {
            const { settings, updateAppearanceSettings } = useSettingsStore.getState();
            updateAppearanceSettings({ sidebarCollapsed: !settings.appearance.sidebarCollapsed });
        }, undefined, true);

        const go = (path: string, title: string, icon: React.ReactNode) =>
            list.push({ id: `go-${path}`, group: 'Go to', title, icon, run: () => router.push(path), keywords: 'page open' });
        go('/', 'Sessions', <AppWindow size={14} className="text-muted" />);
        go('/hosts', 'Hosts', <Server size={14} className="text-muted" />);
        go('/keychain', 'Keychain', <KeyRound size={14} className="text-muted" />);
        go('/snippets', 'Snippets', <SquareCode size={14} className="text-muted" />);
        go('/settings', 'Settings', <Settings2 size={14} className="text-muted" />);

        const q = query.trim().toLowerCase();
        if (!q) {
            // Browsing: only the five most recently used snippets
            let shown = 0;
            return list.filter((i) => i.group !== 'Snippets' || shown++ < 5);
        }
        return list
            .map((item) => {
                if (item.group === 'Connect') return { item, s: 10_000 };
                const s = Math.max(
                    score(q, item.title),
                    item.detail ? score(q, item.detail) - 100 : -1,
                    item.keywords ? score(q, `${item.group} ${item.keywords}`) - 300 : -1
                );
                return { item, s };
            })
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s || GROUP_ORDER.indexOf(a.item.group) - GROUP_ORDER.indexOf(b.item.group))
            .map((x) => x.item);
    }, [open, query, hosts, sessions, activeSessionId, closedCount, snippets, defaultType, otherType, openSession, split, closeActive, router]);

    useEffect(() => setIndex(0), [query]);

    useEffect(() => {
        listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [index]);

    if (!open) return null;

    const choose = (item: Item | undefined, shift: boolean) => {
        if (!item) return;
        // Snippets and in-place actions give the keyboard back; opening tabs and pages moves it themselves
        close(!!item.refocus);
        item.run(shift);
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
        } else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
            e.preventDefault();
            setIndex((i) => Math.min(items.length - 1, i + 1));
        } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
            e.preventDefault();
            setIndex((i) => Math.max(0, i - 1));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            choose(items[index], e.shiftKey);
        }
    };

    // Group headers only when browsing; a ranked search reads better as one list
    const browsing = !query.trim();
    const selected = items[index];

    return createPortal(
        <div
            className="fixed inset-0 z-[180] flex justify-center items-start pt-[12vh] bg-scrim px-4"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) close();
            }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Command palette"
                onKeyDown={onKeyDown}
                className="w-full max-w-[560px] rounded-xl bg-overlay border border-line-strong shadow-pop animate-drop flex flex-col overflow-hidden"
            >
                <div className="flex items-center gap-2.5 h-12 px-4 border-b border-line">
                    <Search size={15} className="text-subtle shrink-0" />
                    <input
                        autoFocus
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search hosts, tabs, snippets, actions, or type user@host"
                        aria-label="Search"
                        role="combobox"
                        aria-expanded="true"
                        aria-controls="palette-list"
                        aria-activedescendant={selected ? `palette-${selected.id}` : undefined}
                        spellCheck={false}
                        className="flex-1 bg-transparent text-[15px] text-fg placeholder:text-subtle outline-none"
                    />
                </div>

                <div ref={listRef} id="palette-list" role="listbox" className="max-h-[min(420px,60vh)] overflow-y-auto py-1.5">
                    {items.length === 0 ? (
                        <div className="px-4 py-6 text-[14px] text-muted">
                            Nothing matches “{query}”. To connect to a new server, type <span className="font-mono text-fg">user@host</span>.
                        </div>
                    ) : (
                        items.map((item, i) => (
                            <div key={item.id}>
                                {browsing && (i === 0 || items[i - 1].group !== item.group) && (
                                    <div className="px-4 pt-2.5 pb-1 text-[12px] font-medium text-subtle">{item.group}</div>
                                )}
                                <div
                                    id={`palette-${item.id}`}
                                    role="option"
                                    aria-selected={i === index}
                                    data-index={i}
                                    onMouseMove={() => i !== index && setIndex(i)}
                                    onClick={(e) => choose(item, e.shiftKey)}
                                    className={clsx('flex items-center gap-3 h-9 mx-1.5 px-2.5 rounded-md cursor-pointer', i === index && 'bg-hover')}
                                >
                                    <span className="w-4 flex justify-center shrink-0">{item.icon}</span>
                                    <span className="text-[14px] text-fg truncate shrink-0 max-w-[60%]">{item.title}</span>
                                    {item.detail && <span className="text-[12px] text-subtle font-mono truncate min-w-0">{item.detail}</span>}
                                    {!browsing && item.group !== 'Connect' && (
                                        <span className="ml-auto pl-2 text-[12px] text-subtle shrink-0">{item.group}</span>
                                    )}
                                </div>
                            </div>
                        ))
                    )}
                </div>

                <div className="flex items-center justify-between gap-3 h-8 px-4 border-t border-line text-[12px] text-subtle">
                    <span className="truncate">{selected?.hint ?? '↑↓ to move · Enter to choose'}</span>
                    <span className="shrink-0">Esc to close</span>
                </div>
            </div>
        </div>,
        document.body
    );
}
