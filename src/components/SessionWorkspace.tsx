'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { hostColorClass } from '@/lib/hostColors';
import clsx from 'clsx';
import {
    X, Terminal as TerminalIcon, Folder, Plus, ChevronDown, Copy, ArrowRightLeft, Pin, PinOff,
    Pencil, RotateCw, XCircle, ArrowLeftToLine, ArrowRightToLine, Unplug, SquareTerminal, Columns2, Rows2, Radio, SquareCode,
} from 'lucide-react';
import { useSessionStore, Session, SessionType, SplitPane, tabTitle, newSessionId, timeAgo, LOCAL_HOST_ID } from '@/stores/sessionStore';
import { SnippetPicker } from './SnippetPicker';
import { useHostStore } from '@/stores/hostStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useConnectionStore, isLive } from '@/stores/connectionStore';
import { Terminal } from '@/components/Terminal';
import { SftpView } from '@/components/SftpView';
import { Menu, MenuEntry, IconButton, Button, ConfirmDialog } from './ui';
import { aboutOpenFiles } from '@/lib/openFiles';
import { NewSessionPicker } from './NewSessionPicker';
import { CommandPalette } from './CommandPalette';
import { StatusDot } from './StatusDot';

export function SessionWorkspace({ visible = true }: { visible?: boolean }) {
    const router = useRouter();
    const sessions = useSessionStore((s) => s.sessions);
    const activeSessionId = useSessionStore((s) => s.activeSessionId);
    const closedCount = useSessionStore((s) => s.closedStack.length);
    const recent = useSessionStore((s) => s.recent);
    const { setActiveSession, removeSessions, addSession, reorderSessions, renameSession, togglePin, reopenClosed } =
        useSessionStore.getState();
    const hosts = useHostStore((s) => s.hosts);
    const closeConfirmation = useSettingsStore((s) => s.settings.behavior.closeConfirmation);
    const connections = useConnectionStore((s) => s.connections);

    const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
    const [tabMenu, setTabMenu] = useState<{ x: number; y: number; session: Session } | null>(null);
    const [listMenu, setListMenu] = useState<{ x: number; y: number } | null>(null);
    const [pendingClose, setPendingClose] = useState<string[] | null>(null);
    /** About files opened with "Edit remote" in the tabs of `pendingClose`. */
    const [pendingFiles, setPendingFiles] = useState('');
    const [renaming, setRenaming] = useState<string | null>(null);
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [dropIndex, setDropIndex] = useState<number | null>(null);
    const [overflowing, setOverflowing] = useState(false);
    const [snippets, setSnippets] = useState<DOMRect | null>(null);
    /** Which pane of each split tab has keyboard focus. */
    const [focusedPane, setFocusedPane] = useState<Record<string, string>>({});
    const snippetsRef = useRef<HTMLButtonElement>(null);

    const plusRef = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLButtonElement>(null);
    const tabBarRef = useRef<HTMLDivElement>(null);
    const prevSessionsRef = useRef<Session[]>([]);

    // Tear down backend connections for panes (tabs and splits) that disappeared from the store
    useEffect(() => {
        const panes = (list: Session[]) => list.flatMap((s) => [{ id: s.id, type: s.type }, ...(s.split ? [{ id: s.split.id, type: s.split.type }] : [])]);
        const currentIds = new Set(panes(sessions).map((p) => p.id));
        panes(prevSessionsRef.current).forEach((p) => {
            if (!currentIds.has(p.id)) {
                window.electron?.invoke(`${p.type === 'local' ? 'pty' : p.type}-disconnect`, { id: p.id });
                useConnectionStore.getState().clearConnection(p.id);
            }
        });
        prevSessionsRef.current = sessions;
    }, [sessions]);

    // Keep the active tab scrolled into view
    useEffect(() => {
        tabBarRef.current?.querySelector(`[data-tab="${activeSessionId}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [activeSessionId]);

    // Show the tab list button only when tabs overflow the bar
    useLayoutEffect(() => {
        const el = tabBarRef.current;
        if (!el) return;
        const check = () => setOverflowing(el.scrollWidth > el.clientWidth + 1);
        check();
        const ro = new ResizeObserver(check);
        ro.observe(el);
        return () => ro.disconnect();
    }, [sessions.length]);

    /* ---------------- open / close ---------------- */

    const openSession = useCallback(
        (hostId: string, type: SessionType) => {
            if (type === 'local') {
                addSession({ id: newSessionId('local', LOCAL_HOST_ID), type: 'local', hostId: LOCAL_HOST_ID, label: 'Local' });
                setPicker(null);
                router.push('/');
                return;
            }
            const host = useHostStore.getState().hosts.find((h) => h.id === hostId);
            if (!host) return;
            addSession({ id: newSessionId(type, hostId), type, hostId, label: host.label });
            setPicker(null);
            router.push('/');
        },
        [addSession, router]
    );

    /** Closes tabs, asking first when live connections or open "Edit remote" files would be cut and the setting is on. */
    const requestClose = useCallback(
        async (ids: string[]) => {
            if (ids.length === 0) return;
            const files = useSessionStore.getState().sessions.some((s) => s.type === 'sftp' && ids.includes(s.id)) ? await aboutOpenFiles(ids) : '';
            const conns = useConnectionStore.getState().connections;
            const live = ids.filter((id) => isLive(conns[id]));
            if (useSettingsStore.getState().settings.behavior.closeConfirmation && (live.length > 0 || files)) {
                setPendingFiles(files);
                setPendingClose(ids);
            } else {
                removeSessions(ids);
            }
        },
        [removeSessions]
    );

    const idsOf = (list: Session[]) => list.map((s) => s.id);
    const closeActions = (session: Session) => {
        const i = sessions.findIndex((s) => s.id === session.id);
        return {
            others: sessions.filter((s) => s.id !== session.id && !s.pinned),
            left: sessions.slice(0, i).filter((s) => !s.pinned),
            right: sessions.slice(i + 1).filter((s) => !s.pinned),
            disconnected: sessions.filter((s) => {
                const st = connections[s.id]?.state;
                return st === 'disconnected' || st === 'error';
            }),
            all: sessions.filter((s) => !s.pinned),
        };
    };

    const openPickerAt = (el: HTMLElement | null) => {
        const r = el?.getBoundingClientRect();
        setPicker(r ? { x: r.left, y: r.bottom + 4 } : { x: window.innerWidth / 2 - 160, y: 120 });
    };

    /* ---------------- keyboard shortcuts ---------------- */

    const stateRef = useRef({ sessions, activeSessionId, visible });
    stateRef.current = { sessions, activeSessionId, visible };

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!e.ctrlKey || e.altKey || e.metaKey) return;
            const { sessions: list, activeSessionId: activeId, visible: shown } = stateRef.current;
            const idx = list.findIndex((s) => s.id === activeId);
            let handled = true;

            if (e.shiftKey && e.code === 'KeyT') {
                reopenClosed();
                router.push('/');
            } else if (e.shiftKey && e.code === 'KeyN') {
                router.push('/');
                openPickerAt(plusRef.current);
            } else if (!shown) {
                handled = false;
            } else if (e.shiftKey && e.code === 'KeyW') {
                if (activeId) requestClose([activeId]);
            } else if (e.code === 'Tab' || e.code === 'PageDown' || e.code === 'PageUp') {
                if (list.length > 1) {
                    const back = e.code === 'PageUp' || (e.code === 'Tab' && e.shiftKey);
                    const next = (idx + (back ? -1 : 1) + list.length) % list.length;
                    setActiveSession(list[next].id);
                }
            } else if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
                const n = Number(e.code.slice(5));
                const target = n === 9 ? list[list.length - 1] : list[n - 1];
                if (target) setActiveSession(target.id);
            } else {
                handled = false;
            }

            if (handled) {
                // Capture phase: stop the terminal from also receiving the key
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [requestClose, reopenClosed, router, setActiveSession]);

    /* ---------------- split panes ---------------- */

    /** A terminal for the split: the same host over SSH, or a local shell. */
    const splitWith = (session: Session, kind: 'same' | 'local', direction: SplitPane['direction']) => {
        const type: SessionType = kind === 'local' || session.type === 'local' ? 'local' : 'ssh';
        const hostId = type === 'local' ? LOCAL_HOST_ID : session.hostId;
        const id = newSessionId(type, hostId);
        useSessionStore.getState().setSplit(session.id, { id, type, hostId, direction });
        // The new pane takes the keyboard
        setFocusedPane((f) => ({ ...f, [session.id]: id }));
        setActiveSession(session.id);
    };

    const splitMenuItems = (session: Session): MenuEntry[] => {
        if (session.split) {
            const both = session.type !== 'sftp' && session.split.type !== 'sftp';
            return [
                ...(both
                    ? [
                          {
                              label: session.broadcast ? 'Stop typing in both panes' : 'Type in both panes',
                              icon: <Radio size={14} />,
                              onSelect: () => useSessionStore.getState().toggleBroadcast(session.id),
                          },
                      ]
                    : []),
                { label: 'Close split', icon: <X size={14} />, onSelect: () => useSessionStore.getState().setSplit(session.id, undefined) },
            ];
        }
        const sameLabel = session.type === 'local' ? 'local shell' : session.type === 'sftp' ? 'terminal' : 'SSH terminal';
        return [
            { label: `Split right: ${sameLabel}`, icon: <Columns2 size={14} />, onSelect: () => splitWith(session, 'same', 'right') },
            { label: `Split down: ${sameLabel}`, icon: <Rows2 size={14} />, onSelect: () => splitWith(session, 'same', 'down') },
            ...(session.type !== 'local'
                ? [{ label: 'Split right: local shell', icon: <SquareTerminal size={14} />, onSelect: () => splitWith(session, 'local', 'right') }]
                : []),
        ];
    };

    /* ---------------- tab context menu ---------------- */

    const tabMenuItems = (session: Session): MenuEntry[] => {
        const c = closeActions(session);
        const host = hosts.find((h) => h.id === session.hostId);
        const st = connections[session.id]?.state;
        const canReconnect = session.type !== 'sftp' && (st === 'disconnected' || st === 'error');
        const isLocal = session.type === 'local';
        const items: MenuEntry[] = [];
        if (canReconnect) {
            items.push({ label: 'Reconnect', icon: <RotateCw size={14} />, onSelect: () => useConnectionStore.getState().requestReconnect(session.id) }, 'separator');
        }
        items.push(
            { label: 'Rename…', icon: <Pencil size={14} />, onSelect: () => setRenaming(session.id) },
            { label: session.pinned ? 'Unpin tab' : 'Pin tab', icon: session.pinned ? <PinOff size={14} /> : <Pin size={14} />, onSelect: () => togglePin(session.id) },
            { label: 'Duplicate', icon: <Copy size={14} />, disabled: !host && !isLocal, onSelect: () => openSession(session.hostId, session.type) },
            ...(isLocal
                ? []
                : [
                      {
                          label: session.type === 'ssh' ? 'Open as SFTP' : 'Open as SSH',
                          icon: <ArrowRightLeft size={14} />,
                          disabled: !host,
                          onSelect: () => openSession(session.hostId, session.type === 'ssh' ? 'sftp' : 'ssh'),
                      },
                  ]),
            'separator',
            ...splitMenuItems(session),
            'separator',
            { label: 'Close', icon: <X size={14} />, shortcut: 'Ctrl+Shift+W', onSelect: () => requestClose([session.id]) },
            { label: 'Close others', icon: <XCircle size={14} />, disabled: !c.others.length, onSelect: () => requestClose(idsOf(c.others)) },
            { label: 'Close to the left', icon: <ArrowLeftToLine size={14} />, disabled: !c.left.length, onSelect: () => requestClose(idsOf(c.left)) },
            { label: 'Close to the right', icon: <ArrowRightToLine size={14} />, disabled: !c.right.length, onSelect: () => requestClose(idsOf(c.right)) },
            { label: 'Close disconnected', icon: <Unplug size={14} />, disabled: !c.disconnected.length, onSelect: () => requestClose(idsOf(c.disconnected)) },
            'separator',
            { label: 'Close all', icon: <XCircle size={14} />, danger: true, disabled: !c.all.length, onSelect: () => requestClose(idsOf(c.all)) }
        );
        return items;
    };

    /* ---------------- drag reorder ---------------- */

    const onDragStart = (e: React.DragEvent, index: number) => {
        setDragIndex(index);
        e.dataTransfer.effectAllowed = 'move';
    };
    const onDragOver = (e: React.DragEvent, index: number) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropIndex(index);
    };
    const onDrop = (e: React.DragEvent, index: number) => {
        e.preventDefault();
        if (dragIndex !== null && dragIndex !== index) reorderSessions(dragIndex, index);
        setDragIndex(null);
        setDropIndex(null);
    };
    const onDragEnd = () => {
        setDragIndex(null);
        setDropIndex(null);
    };

    const onWheel = (e: React.WheelEvent) => {
        if (tabBarRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            tabBarRef.current.scrollLeft += e.deltaY;
        }
    };

    /* ---------------- render ---------------- */

    const activeTab = sessions.find((s) => s.id === activeSessionId);
    const pendingLive = pendingClose ? pendingClose.filter((id) => isLive(connections[id])).length : 0;

    const overlays = (
        <>
            {picker && (
                <NewSessionPicker
                    x={picker.x}
                    y={picker.y}
                    ignoreRef={plusRef}
                    onPick={openSession}
                    onClose={() => setPicker(null)}
                    onManageHosts={() => {
                        setPicker(null);
                        router.push('/hosts/');
                    }}
                />
            )}
            {tabMenu && <Menu x={tabMenu.x} y={tabMenu.y} items={tabMenuItems(tabMenu.session)} onClose={() => setTabMenu(null)} minWidth={230} />}
            {listMenu && (
                <Menu
                    x={listMenu.x}
                    y={listMenu.y}
                    ignoreRefs={[listRef]}
                    onClose={() => setListMenu(null)}
                    minWidth={240}
                    items={sessions.map((s) => ({
                        label: tabTitle(s, sessions),
                        icon: <StatusDot state={connections[s.id]?.state ?? 'idle'} />,
                        shortcut: s.type === 'ssh' ? 'SSH' : s.type === 'sftp' ? 'SFTP' : 'Local',
                        onSelect: () => setActiveSession(s.id),
                    }))}
                />
            )}
            {snippets && <SnippetPicker anchor={snippets} onClose={() => setSnippets(null)} />}
            <CommandPalette
                openSession={openSession}
                split={(kind, direction) => {
                    if (activeTab) splitWith(activeTab, kind, direction);
                    router.push('/');
                }}
                closeActive={() => activeTab && requestClose([activeTab.id])}
            />
            <ConfirmDialog
                open={!!pendingClose}
                title={pendingClose && pendingClose.length > 1 ? `Close ${pendingClose.length} tabs?` : 'Close tab?'}
                message={
                    <>
                        {pendingFiles && <p className="break-words">{pendingFiles}</p>}
                        {pendingLive > 0 && (!pendingFiles || pendingLive > 1) && (
                            <p className={clsx(pendingFiles && 'mt-2')}>
                                {pendingLive === 1
                                    ? 'One of these tabs is still connected. Closing it ends the connection.'
                                    : `${pendingLive} tabs are still connected. Closing them ends those connections.`}
                            </p>
                        )}
                    </>
                }
                cancelLabel={pendingFiles ? (pendingClose && pendingClose.length > 1 ? 'Keep tabs open' : 'Keep tab open') : undefined}
                confirmLabel={pendingClose && pendingClose.length > 1 ? 'Close tabs' : 'Close tab'}
                danger
                onCancel={() => setPendingClose(null)}
                onConfirm={() => {
                    if (pendingClose) removeSessions(pendingClose);
                    setPendingClose(null);
                }}
            />
        </>
    );

    const recentHosts = (recent || [])
        .map((entry) => ({ entry, host: hosts.find((h) => h.id === entry.hostId) }))
        .filter((r): r is { entry: typeof r.entry; host: NonNullable<typeof r.host> } => !!r.host)
        .slice(0, 6);

    if (sessions.length === 0) {
        return (
            <div className="flex flex-col items-center h-full overflow-y-auto bg-canvas px-6">
                <div className="w-full max-w-[520px] m-auto py-6 flex flex-col items-center text-center">
                    <img src="/logo.svg" alt="" className="w-16 h-16 object-contain mb-5" draggable={false} />
                    <h2 className="text-[18px] font-semibold tracking-tight text-fg">No open sessions</h2>
                    <p className="text-[14px] text-muted mt-1">Pick a host to open an SSH terminal or SFTP browser.</p>
                    <div className="flex flex-wrap justify-center gap-2 mt-5">
                        <Button ref={plusRef} variant="primary" onClick={() => openPickerAt(plusRef.current)}>
                            <Plus size={14} /> New session
                        </Button>
                        <Button variant="secondary" onClick={() => openSession(LOCAL_HOST_ID, 'local')}>
                            <SquareTerminal size={14} /> Local terminal
                        </Button>
                        <Button variant="ghost" onClick={() => router.push('/hosts/')}>
                            Manage hosts
                        </Button>
                        {closedCount > 0 && (
                            <Button variant="ghost" onClick={reopenClosed}>
                                Reopen closed
                            </Button>
                        )}
                    </div>
                    {recentHosts.length > 0 && (
                        <div className="mt-8 w-full text-left">
                            <h3 className="px-1 mb-2 text-[13px] font-medium text-muted">Recent</h3>
                            <div className="rounded-xl border border-line bg-raised/60 p-1">
                                {recentHosts.map(({ entry, host }) => (
                                    <button
                                        key={`${entry.type}-${entry.hostId}`}
                                        onClick={() => openSession(host.id, entry.type)}
                                        title={`Open ${entry.type === 'ssh' ? 'SSH terminal' : 'SFTP browser'} for ${host.label}`}
                                        className="group w-full flex items-center gap-3 h-9 px-3 rounded-lg text-left hover:bg-hover transition-colors"
                                    >
                                        {entry.type === 'ssh' ? (
                                            <TerminalIcon size={15} className="text-ssh shrink-0" />
                                        ) : (
                                            <Folder size={15} className="text-sftp shrink-0" />
                                        )}
                                        <span className="text-[14px] text-fg truncate shrink-0 max-w-[45%]">{host.label}</span>
                                        <span className="text-xs text-subtle font-mono truncate min-w-0 flex-1">
                                            {/* quick-connect hosts are already named user@host:port */}
                                            {host.label.includes(host.address) ? '' : `${host.username}@${host.address}`}
                                        </span>
                                        <span className="ml-auto shrink-0 text-xs text-subtle tabular-nums">{timeAgo(entry.at)}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                    <dl className="mt-6 w-full grid grid-cols-[1fr_auto] gap-y-2 text-xs text-left rounded-xl border border-line bg-raised/60 px-4 py-3.5">
                        {[
                            ['Command palette', 'Ctrl+Shift+P'],
                            ['New session', 'Ctrl+Shift+N'],
                            ['Close tab', 'Ctrl+Shift+W'],
                            ['Reopen closed tab', 'Ctrl+Shift+T'],
                            ['Next / previous tab', 'Ctrl+Tab'],
                            ['Go to tab 1–9', 'Ctrl+1…9'],
                            ['Toggle sidebar', 'Ctrl+Shift+B'],
                            ['Lock ShellLeap', 'Ctrl+Shift+L'],
                        ].map(([label, keys]) => (
                            <div key={label} className="contents">
                                <dt className="text-muted">{label}</dt>
                                <dd className="text-right">
                                    <kbd className="font-sans text-[12px] text-muted tabular-nums rounded-md border border-line-strong bg-field px-1.5 py-px">{keys}</kbd>
                                </dd>
                            </div>
                        ))}
                    </dl>
                </div>
                {overlays}
            </div>
        );
    }

    return (
        <div className="flex flex-col h-full bg-canvas">
            {/* Tab bar */}
            <div className="flex items-center h-11 px-1.5 gap-1 bg-canvas border-b border-line shrink-0">
                <div ref={tabBarRef} onWheel={onWheel} className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar" role="tablist">
                    {sessions.map((session, index) => {
                        const active = session.id === activeSessionId;
                        const state = connections[session.id]?.state ?? 'idle';
                        const title = tabTitle(session, sessions);
                        const host = hosts.find((h) => h.id === session.hostId);
                        return (
                            <div
                                key={session.id}
                                data-tab={session.id}
                                role="tab"
                                aria-selected={active}
                                tabIndex={active ? 0 : -1}
                                draggable={renaming !== session.id}
                                onDragStart={(e) => onDragStart(e, index)}
                                onDragOver={(e) => onDragOver(e, index)}
                                onDrop={(e) => onDrop(e, index)}
                                onDragEnd={onDragEnd}
                                onClick={() => setActiveSession(session.id)}
                                onDoubleClick={() => setRenaming(session.id)}
                                onMouseDown={(e) => {
                                    if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
                                }}
                                onAuxClick={(e) => {
                                    if (e.button === 1) requestClose([session.id]);
                                }}
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    setTabMenu({ x: e.clientX, y: e.clientY, session });
                                }}
                                title={`${title}${host ? ` — ${host.username}@${host.address}` : ''}\n${state === 'idle' ? 'Not connected yet' : connections[session.id]?.message || state}`}
                                className={clsx(
                                    'group relative flex items-center gap-2 h-8 pl-3 pr-1.5 rounded-lg text-[14px] cursor-default select-none shrink-0 transition-[color,background-color,box-shadow] duration-150 animate-tab',
                                    session.pinned ? 'max-w-[160px]' : 'min-w-[120px] max-w-[220px]',
                                    active ? 'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'text-muted hover:text-fg hover:bg-raised/60',
                                    dragIndex === index && 'opacity-40'
                                )}
                            >
                                {/* Host colour tag */}
                                {host?.color && hostColorClass[host.color] && (
                                    <span className={clsx('absolute left-2.5 right-2.5 bottom-0 h-[2px] rounded-full', hostColorClass[host.color].bar, !active && 'opacity-60')} />
                                )}
                                {dropIndex === index && dragIndex !== null && dragIndex !== index && (
                                    <span className="absolute top-1 bottom-1 w-[2px] bg-accent" style={{ [dragIndex < index ? 'right' : 'left']: -1 }} />
                                )}

                                {session.type === 'ssh' ? (
                                    <TerminalIcon size={13} className={clsx('shrink-0', active ? 'text-ssh' : 'text-subtle')} />
                                ) : session.type === 'local' ? (
                                    <SquareTerminal size={13} className={clsx('shrink-0', active ? 'text-fg' : 'text-subtle')} />
                                ) : (
                                    <Folder size={13} className={clsx('shrink-0', active ? 'text-sftp' : 'text-subtle')} />
                                )}
                                {session.split && <Columns2 size={11} className="shrink-0 text-subtle" aria-label="Split" />}
                                {session.broadcast && <Radio size={11} className="shrink-0 text-warning" aria-label="Typing in both panes" />}

                                {renaming === session.id ? (
                                    <input
                                        autoFocus
                                        defaultValue={session.customLabel || title}
                                        onFocus={(e) => e.currentTarget.select()}
                                        onClick={(e) => e.stopPropagation()}
                                        onKeyDown={(e) => {
                                            e.stopPropagation();
                                            if (e.key === 'Enter') {
                                                renameSession(session.id, e.currentTarget.value);
                                                setRenaming(null);
                                            } else if (e.key === 'Escape') {
                                                setRenaming(null);
                                            }
                                        }}
                                        onBlur={(e) => {
                                            renameSession(session.id, e.currentTarget.value);
                                            setRenaming(null);
                                        }}
                                        className="flex-1 min-w-0 h-6 px-1 -mx-1 rounded bg-raised border border-accent text-[14px] text-fg outline-none"
                                    />
                                ) : (
                                    <span className="flex-1 truncate">{title}</span>
                                )}

                                {state !== 'connected' && state !== 'idle' && <StatusDot state={state} />}
                                {session.pinned ? (
                                    <Pin size={12} className="text-subtle shrink-0 mr-1" aria-label="Pinned" />
                                ) : (
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            requestClose([session.id]);
                                        }}
                                        aria-label={`Close ${title}`}
                                        title="Close (Ctrl+Shift+W)"
                                        className={clsx(
                                            'w-5 h-5 flex items-center justify-center rounded-md text-subtle hover:text-fg hover:bg-hover shrink-0',
                                            active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                                        )}
                                    >
                                        <X size={12} />
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>

                <div className="flex items-center shrink-0">
                    <IconButton ref={plusRef} label="New session (Ctrl+Shift+N)" onClick={() => (picker ? setPicker(null) : openPickerAt(plusRef.current))}>
                        <Plus size={15} />
                    </IconButton>
                </div>
                <div className="flex-1" />
                {activeTab && (
                    <div className="flex items-center gap-0.5 shrink-0">
                        {activeTab.type !== 'sftp' || activeTab.split ? (
                            <IconButton
                                ref={snippetsRef}
                                label="Snippets"
                                onClick={() => (snippets ? setSnippets(null) : setSnippets(snippetsRef.current!.getBoundingClientRect()))}
                            >
                                <SquareCode size={15} />
                            </IconButton>
                        ) : null}
                        {activeTab.split && activeTab.type !== 'sftp' && activeTab.split.type !== 'sftp' && (
                            <IconButton
                                label={activeTab.broadcast ? 'Stop typing in both panes' : 'Type in both panes'}
                                active={activeTab.broadcast}
                                onClick={() => useSessionStore.getState().toggleBroadcast(activeTab.id)}
                                className={activeTab.broadcast ? 'text-warning' : undefined}
                            >
                                <Radio size={15} />
                            </IconButton>
                        )}
                        <IconButton
                            label={activeTab.split ? 'Close split' : 'Split right'}
                            active={!!activeTab.split}
                            onClick={() =>
                                activeTab.split ? useSessionStore.getState().setSplit(activeTab.id, undefined) : splitWith(activeTab, 'same', 'right')
                            }
                        >
                            <Columns2 size={15} />
                        </IconButton>
                    </div>
                )}
                {overflowing && (
                    <div className="flex items-center shrink-0">
                        <IconButton
                            ref={listRef}
                            label="All tabs"
                            onClick={() => {
                                if (listMenu) return setListMenu(null);
                                const r = listRef.current!.getBoundingClientRect();
                                setListMenu({ x: r.right - 240, y: r.bottom + 4 });
                            }}
                        >
                            <ChevronDown size={15} />
                        </IconButton>
                    </div>
                )}
            </div>

            {overlays}

            {/* Tab contents: all mounted, only the active one shown, so connections stay up */}
            <div className="flex-1 relative overflow-hidden">
                {sessions.map((session) => {
                    const active = session.id === activeSessionId;
                    const split = session.split;
                    const focused = focusedPane[session.id] ?? session.id;
                    const pane = (p: { id: string; type: SessionType; hostId: string }, main: boolean) => {
                        const shown = visible && active;
                        const onFocus = () => setFocusedPane((f) => (f[session.id] === p.id ? f : { ...f, [session.id]: p.id }));
                        return (
                            <div
                                key={p.id}
                                className={clsx(
                                    'relative flex-1 min-w-0 min-h-0',
                                    split && 'outline outline-1 -outline-offset-1',
                                    split && (focused === p.id ? (session.broadcast ? 'outline-warning/60' : 'outline-line-strong') : 'outline-transparent')
                                )}
                                onMouseDown={onFocus}
                            >
                                {p.type === 'sftp' ? (
                                    <SftpView initialHostId={p.hostId} sessionId={p.id} active={shown} />
                                ) : (
                                    <Terminal hostId={p.hostId} sessionId={p.id} active={shown} autoFocus={focused === p.id || (!split && main)} onFocus={onFocus} />
                                )}
                            </div>
                        );
                    };
                    return (
                        <div key={session.id} className={clsx('absolute inset-0 bg-canvas flex flex-col', active ? 'z-10' : 'z-0 invisible')} role="tabpanel">
                            {session.broadcast && (
                                <div className="flex items-center gap-2 h-7 px-3 shrink-0 bg-warning-soft border-b border-warning/30 text-[13px] text-fg">
                                    <Radio size={12} className="text-warning" /> Typing goes to both panes
                                    <button className="ml-auto text-muted hover:text-fg" onClick={() => useSessionStore.getState().toggleBroadcast(session.id)}>
                                        Stop
                                    </button>
                                </div>
                            )}
                            <div className={clsx('flex-1 min-h-0 flex', split?.direction === 'down' ? 'flex-col' : 'flex-row', split && 'gap-px bg-line')}>
                                {pane(session, true)}
                                {split && pane(split, false)}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

