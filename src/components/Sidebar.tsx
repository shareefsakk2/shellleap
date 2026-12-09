'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Layers, Server, KeyRound, Settings, SquareCode, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useSettingsStore, SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_RAIL } from '@/stores/settingsStore';
import { useSessionStore, tabTitle } from '@/stores/sessionStore';
import { useConnectionStore } from '@/stores/connectionStore';
import { StatusDot } from './StatusDot';
import clsx from 'clsx';

const DEFAULT_WIDTH = 220;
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
        { href: '/hosts/', label: 'Hosts', icon: Server },
        { href: '/keychain/', label: 'Keychain', icon: KeyRound },
        { href: '/snippets/', label: 'Snippets', icon: SquareCode },
    ];

    const isActive = (href: string) => (href === '/' ? pathname === '/' || pathname === '/index.html' : pathname.startsWith(href.slice(0, -1)));

    const CollapseIcon = onRight ? (collapsed ? PanelRightOpen : PanelRightClose) : collapsed ? PanelLeftOpen : PanelLeftClose;

    const itemClass = (active: boolean) =>
        clsx(
            'flex items-center gap-3 h-10 rounded-lg text-[15px] transition-colors [&>svg]:-translate-y-px',
            showLabels ? 'px-3' : 'justify-center',
            active ? 'bg-raised text-fg font-medium shadow-[inset_0_0_0_1px_var(--line)]' : 'text-muted hover:text-fg hover:bg-raised/60'
        );

    return (
        <aside
            className={clsx(
                'relative h-full shrink-0 flex flex-col bg-surface',
                dragWidth === null && 'transition-[width] duration-150 ease-out'
            )}
            style={{ width }}
        >
            <nav className="flex flex-col gap-1 px-2 pt-4 pb-2" aria-label="Main">
                {nav.map(({ href, label, icon: Icon, badge }) => (
                    <Link key={href} href={href} className={itemClass(isActive(href))} title={showLabels ? undefined : label}>
                        <Icon size={18} className="shrink-0" />
                        {showLabels && <span className="flex-1 truncate">{label}</span>}
                        {showLabels && badge !== undefined && <span className="text-xs text-subtle tabular-nums">{badge}</span>}
                    </Link>
                ))}
            </nav>

            {/* Open sessions, so any tab is one click away from any page */}
            {showLabels && sessions.length > 0 && (
                <div className="flex-1 min-h-0 flex flex-col mt-2">
                    <div className="px-5 pt-2 pb-1.5 text-xs font-medium text-subtle">Open sessions</div>
                    <div className="flex-1 overflow-y-auto px-2 pb-2">
                        {sessions.map((s) => {
                            const active = isActive('/') && s.id === activeSessionId;
                            return (
                                <button
                                    key={s.id}
                                    onClick={() => {
                                        setActiveSession(s.id);
                                        if (!isActive('/')) router.push('/');
                                    }}
                                    className={clsx(
                                        'w-full flex items-center gap-2.5 h-8 px-3 rounded-lg text-[14px] text-left transition-colors',
                                        active ? 'bg-raised text-fg' : 'text-muted hover:text-fg hover:bg-raised/60'
                                    )}
                                >
                                    <StatusDot state={connections[s.id]?.state ?? 'idle'} />
                                    <span className="flex-1 truncate">{tabTitle(s, sessions)}</span>
                                    <span className={clsx('text-[12px]', s.type === 'ssh' ? 'text-ssh' : s.type === 'sftp' ? 'text-sftp' : 'text-muted')}>
                                        {s.type === 'ssh' ? 'SSH' : s.type === 'sftp' ? 'SFTP' : 'Local'}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            <div className={clsx('mt-auto p-2 flex gap-1', showLabels ? 'items-center' : 'flex-col')}>
                <Link href="/settings/" className={clsx(itemClass(isActive('/settings/')), showLabels && 'flex-1')} title={showLabels ? undefined : 'Settings'}>
                    <Settings size={18} className="shrink-0" />
                    {showLabels && <span>Settings</span>}
                </Link>
                <button
                    onClick={toggle}
                    title={`${collapsed ? 'Expand' : 'Collapse'} sidebar (Ctrl+Shift+B)`}
                    aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    className="h-10 w-10 shrink-0 flex items-center justify-center rounded-lg text-muted hover:text-fg hover:bg-raised/60 transition-colors self-center"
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
        </aside>
    );
}
