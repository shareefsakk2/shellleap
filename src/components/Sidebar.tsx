'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Layers, Server, KeyRound, Settings, SquareCode, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Search, Lock, TerminalSquare, FolderOpen, SquareTerminal } from 'lucide-react';
import { useHostStore } from '@/stores/hostStore';
import { useIdentityStore } from '@/stores/identityStore';
import { useSnippetStore } from '@/stores/snippetStore';
import { lockApp, OPEN_PALETTE_EVENT } from '@/lib/lock';
import { useSettingsStore, SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_RAIL } from '@/stores/settingsStore';
import { useSessionStore, tabTitle } from '@/stores/sessionStore';
import { useConnectionStore, isLive } from '@/stores/connectionStore';
import { ConfirmDialog } from './ui';
import { StatusDot } from './StatusDot';
import clsx from 'clsx';

const DEFAULT_WIDTH = 240;
/** Dragging narrower than this collapses the sidebar to the icon rail. */
const COLLAPSE_AT = SIDEBAR_MIN - 60;

export function Sidebar() {
    const pathname = usePathname() || '/';
    const router = useRouter();
    const appearance = useSettingsStore((s) => s.settings.appearance);
    const updateAppearance = useSettingsStore((s) => s.updateAppearanceSettings);
    const sessions = useSessionStore((s) => s.sessions);
    const activeSessionId = useSessionStore((s) => s.activeSessionId);
    const setActiveSession = useSessionStore((s) => s.setActiveSession);
    const connections = useConnectionStore((s) => s.connections);
    const hosts = useHostStore((s) => s.hosts);
    const keyCount = useIdentityStore((s) => s.identities.length);
    const snippetCount = useSnippetStore((s) => s.snippets.length);
    const [confirmLock, setConfirmLock] = useState(false);
    const liveCount = Object.values(connections).filter(isLive).length;
    const lock = () => (liveCount > 0 ? setConfirmLock(true) : lockApp());

    const onRight = appearance.sidebarPosition === 'right';
    const collapsed = appearance.sidebarCollapsed;
    const savedWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, appearance.sidebarWidth || DEFAULT_WIDTH));

    // Width while dragging lives here; it is saved once on release.
    const [dragWidth, setDragWidth] = useState<number | null>(null);
    const drag = useRef<{ startX: number; startWidth: number } | null>(null);

    const width = dragWidth ?? (collapsed ? SIDEBAR_RAIL : savedWidth);
    const showLabels = width > SIDEBAR_RAIL + 40;

    const toggle = () => updateAppearance({ sidebarCollapsed: !collapsed });

    // Ctrl+Shift+B toggles the sidebar (plain Ctrl+B is the tmux prefix)
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyB') {
                e.preventDefault();
                e.stopPropagation();
                updateAppearance({ sidebarCollapsed: !useSettingsStore.getState().settings.appearance.sidebarCollapsed });
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [updateAppearance]);

    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { startX: e.clientX, startWidth: width };
        setDragWidth(width);
    };

    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!drag.current) return;
        // A right-hand sidebar grows when dragged left
        const delta = (e.clientX - drag.current.startX) * (onRight ? -1 : 1);
        const raw = drag.current.startWidth + delta;
        setDragWidth(raw < COLLAPSE_AT ? SIDEBAR_RAIL : Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, raw)));
    };

    const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!drag.current) return;
        e.currentTarget.releasePointerCapture(e.pointerId);
        drag.current = null;
        const final = dragWidth ?? width;
        if (final <= SIDEBAR_RAIL) {
            updateAppearance({ sidebarCollapsed: true });
        } else {
            updateAppearance({ sidebarCollapsed: false, sidebarWidth: final });
        }
        setDragWidth(null);
    };

    const nav = [
        { href: '/', label: 'Sessions', icon: Layers, badge: sessions.length || undefined },
        { href: '/hosts/', label: 'Hosts', icon: Server, badge: hosts.length || undefined },
        { href: '/keychain/', label: 'Keychain', icon: KeyRound, badge: keyCount || undefined },
        { href: '/snippets/', label: 'Snippets', icon: SquareCode, badge: snippetCount || undefined },
    ];

    const isActive = (href: string) => (href === '/' ? pathname === '/' || pathname === '/index.html' : pathname.startsWith(href.slice(0, -1)));

    const CollapseIcon = onRight ? (collapsed ? PanelRightOpen : PanelRightClose) : collapsed ? PanelLeftOpen : PanelLeftClose;

    const itemClass = (active: boolean) =>
        clsx(
            'relative flex items-center gap-3 h-10 rounded-lg text-[15px] transition-colors',
            showLabels ? 'px-3.5' : 'justify-center',
            active ? 'bg-raised text-fg font-medium shadow-[inset_0_0_0_1px_var(--line)]' : 'text-muted hover:text-fg hover:bg-raised/60'
        );
    /** A short bar on the inner edge marks the page you are on. */
    const marker = (active: boolean) =>
        active && <span aria-hidden className={clsx('absolute top-2.5 bottom-2.5 w-[3px] rounded-full bg-accent', onRight ? (showLabels ? '-right-3' : '-right-1.5') : showLabels ? '-left-3' : '-left-1.5')} />;
    /** Roomier sides with labels; the icon rail (52px) keeps its 40px buttons centred. */
    const pad = showLabels ? 'px-3' : 'px-1.5';
    const iconButton = 'h-10 w-10 shrink-0 flex items-center justify-center rounded-lg text-muted hover:text-fg hover:bg-raised/60 transition-colors';
    const kbd = 'rounded border border-line px-1.5 py-px text-[11px] leading-4 text-subtle font-sans';

    return (
        <aside
            className={clsx(
                'relative h-full shrink-0 flex flex-col bg-surface',
                dragWidth === null && 'transition-[width] duration-150 ease-out'
            )}
            style={{ width }}
        >
            {/* Search: the command palette, for anyone who doesn't know Ctrl+K yet */}
            {/* Same top and height as the tab strip beside it (7px down, 32px tall), so they read as one row */}
            <div className={clsx('pt-[7px]', pad)}>
                <button
                    onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
                    title={showLabels ? undefined : 'Search and connect (Ctrl+Shift+P)'}
                    aria-label="Search and connect"
                    className={clsx(
                        'w-full flex items-center gap-2.5 h-8 rounded-lg border border-line text-[14px] text-subtle hover:text-fg hover:border-line-strong transition-colors',
                        showLabels ? 'px-3' : 'justify-center'
                    )}
                >
                    <Search size={15} className="shrink-0" />
                    {showLabels && <span className="flex-1 text-left truncate">Search</span>}
                    {showLabels && <kbd className={kbd}>Ctrl Shift P</kbd>}
                </button>
            </div>

            <nav className={clsx('flex flex-col gap-1 pt-4 pb-3', pad)} aria-label="Main">
                {nav.map(({ href, label, icon: Icon, badge }) => {
                    const active = isActive(href);
                    return (
                        <Link key={href} href={href} className={itemClass(active)} title={showLabels ? undefined : label}>
                            {marker(active)}
                            <Icon size={18} className="shrink-0" />
                            {showLabels && <span className="flex-1 truncate">{label}</span>}
                            {showLabels && badge !== undefined && <span className="min-w-6 rounded-md bg-raised px-1.5 text-center text-xs leading-5 text-subtle tabular-nums">{badge}</span>}
                        </Link>
                    );
                })}
            </nav>

            {/* Open sessions, so any tab is one click away from any page */}
            {showLabels && sessions.length > 0 && (
                <div className="flex-1 min-h-0 flex flex-col mt-1 border-t border-line">
                    <div className="flex items-center px-6 pt-4 pb-2 text-xs font-medium text-subtle">
                        <span className="flex-1">Open sessions</span>
                        <span className="tabular-nums">{sessions.length}</span>
                    </div>
                    <div className="flex-1 overflow-y-auto px-3 pb-3 flex flex-col gap-1">
                        {sessions.map((s) => {
                            const active = isActive('/') && s.id === activeSessionId;
                            const host = hosts.find((h) => h.id === s.hostId);
                            const where = s.type === 'local' ? 'This computer' : host ? `${host.username ? `${host.username}@` : ''}${host.address}` : '';
                            const TypeIcon = s.type === 'sftp' ? FolderOpen : s.type === 'ssh' ? TerminalSquare : SquareTerminal;
                            return (
                                <button
                                    key={s.id}
                                    onClick={() => {
                                        setActiveSession(s.id);
                                        if (!isActive('/')) router.push('/');
                                    }}
                                    title={`${s.type === 'ssh' ? 'SSH' : s.type === 'sftp' ? 'SFTP' : 'Local terminal'}${where ? ` on ${where}` : ''}`}
                                    className={clsx(
                                        'w-full flex items-center gap-3 py-2 px-3.5 rounded-lg text-left transition-colors',
                                        active ? 'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line)]' : 'text-muted hover:text-fg hover:bg-raised/60'
                                    )}
                                >
                                    <span className="relative shrink-0">
                                        <TypeIcon size={17} className={s.type === 'ssh' ? 'text-ssh' : s.type === 'sftp' ? 'text-sftp' : 'text-muted'} />
                                        <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-surface p-px leading-none">
                                            <StatusDot state={connections[s.id]?.state ?? 'idle'} />
                                        </span>
                                    </span>
                                    <span className="flex-1 min-w-0">
                                        <span className="block truncate text-[14px] leading-5">{tabTitle(s, sessions)}</span>
                                        {where && <span className="block truncate text-[12px] leading-4 text-subtle">{where}</span>}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            <div className={clsx('mt-auto py-3 flex gap-1 border-t border-line', pad, showLabels ? 'items-center' : 'flex-col items-center')}>
                <Link href="/settings/" className={clsx(itemClass(isActive('/settings/')), showLabels ? 'flex-1' : 'w-10')} title={showLabels ? undefined : 'Settings'}>
                    {marker(isActive('/settings/'))}
                    <Settings size={18} className="shrink-0" />
                    {showLabels && <span>Settings</span>}
                </Link>
                <button onClick={lock} title="Lock ShellLeap (Ctrl+Shift+L)" aria-label="Lock ShellLeap" className={iconButton}>
                    <Lock size={16} />
                </button>
                <button
                    onClick={toggle}
                    title={`${collapsed ? 'Expand' : 'Collapse'} sidebar (Ctrl+Shift+B)`}
                    aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    className={iconButton}
                >
                    <CollapseIcon size={16} />
                </button>
            </div>

            {/* Resize handle on the inner edge. Pointer capture keeps the drag even over the terminal. */}
            <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize sidebar"
                title="Drag to resize, double-click to reset"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onDoubleClick={() => updateAppearance({ sidebarCollapsed: false, sidebarWidth: DEFAULT_WIDTH })}
                className={clsx(
                    'absolute top-0 bottom-0 w-[5px] z-30 cursor-col-resize group',
                    onRight ? '-left-[3px]' : '-right-[3px]'
                )}
            >
                <div className={clsx('mx-auto h-full w-px transition-colors', dragWidth !== null ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/60')} />
            </div>
            {/* While dragging, a full-window layer keeps the cursor and stops xterm reacting */}
            {dragWidth !== null && <div className="fixed inset-0 z-[400] cursor-col-resize" />}
            <ConfirmDialog
                open={confirmLock}
                title="Lock ShellLeap?"
                message={`Locking closes ${liveCount === 1 ? 'your connected session' : `your ${liveCount} connected sessions`}. You’ll need your master password to get back in.`}
                confirmLabel="Lock"
                onConfirm={() => { setConfirmLock(false); lockApp(); }}
                onCancel={() => setConfirmLock(false)}
            />
        </aside>
    );
}
