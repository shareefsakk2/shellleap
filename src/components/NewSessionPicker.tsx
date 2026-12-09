'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, Terminal as TerminalIcon, Folder, SquareTerminal } from 'lucide-react';
import clsx from 'clsx';
import { useHostStore } from '@/stores/hostStore';
import { useSettingsStore } from '@/stores/settingsStore';

interface Props {
    x: number;
    y: number;
    onPick: (hostId: string, type: 'ssh' | 'sftp' | 'local') => void;
    onClose: () => void;
    onManageHosts: () => void;
    ignoreRef?: React.RefObject<HTMLElement>;
}

/**
 * Searchable host list. Enter opens the default connection type,
 * Shift+Enter the other one; each row also has explicit SSH / SFTP buttons.
 */
export function NewSessionPicker({ x, y, onPick, onClose, onManageHosts, ignoreRef }: Props) {
    const hosts = useHostStore((s) => s.hosts);
    const defaultType = useSettingsStore((s) => s.settings.behavior.defaultConnectionType);
    const otherType = defaultType === 'ssh' ? 'sftp' : 'ssh';
    const [query, setQuery] = useState('');
    const [index, setIndex] = useState(0);
    const ref = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ left: x, top: y });
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return hosts;
        return hosts.filter(
            (h) => h.label.toLowerCase().includes(q) || h.address.toLowerCase().includes(q) || h.username?.toLowerCase().includes(q)
        );
    }, [hosts, query]);

    useEffect(() => setIndex(0), [query]);

    useLayoutEffect(() => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        setPos({
            left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
            top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
        });
    }, [x, y]);

    useEffect(() => {
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (ref.current?.contains(t) || ignoreRef?.current?.contains(t)) return;
            onCloseRef.current();
        };
        window.addEventListener('mousedown', onDown);
        return () => window.removeEventListener('mousedown', onDown);
    }, [ignoreRef]);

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
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const host = filtered[index];
            if (host) onPick(host.id, e.shiftKey ? otherType : defaultType);
        }
    };

    useEffect(() => {
        ref.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [index]);

    return createPortal(
        <div
            ref={ref}
            onKeyDown={onKeyDown}
            className="fixed z-[200] w-[320px] rounded-lg bg-overlay border border-line-strong shadow-pop animate-pop flex flex-col"
            style={{ left: pos.left, top: pos.top }}
        >
            <div className="flex items-center gap-2 h-10 px-3 border-b border-line">
                <Search size={14} className="text-subtle shrink-0" />
                <input
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Connect to host…"
                    aria-label="Search hosts"
                    className="flex-1 bg-transparent text-[14px] text-fg placeholder:text-subtle outline-none"
                />
            </div>

            <div className="max-h-[300px] overflow-y-auto py-1">
                {!query.trim() && (
                    <button
                        onClick={() => onPick('', 'local')}
                        className="w-full flex items-center gap-2 h-9 px-3 text-left text-[14px] text-fg hover:bg-hover border-b border-line mb-1"
                    >
                        <SquareTerminal size={14} className="text-muted" /> Local terminal
                    </button>
                )}
                {hosts.length === 0 ? (
                    <div className="px-3 py-4 text-[14px] text-muted">
                        No hosts yet.{' '}
                        <button onClick={onManageHosts} className="text-accent hover:underline">
                            Add a host
                        </button>
                    </div>
                ) : filtered.length === 0 ? (
                    <div className="px-3 py-4 text-[14px] text-muted">No hosts match “{query}”.</div>
                ) : (
                    filtered.map((host, i) => (
                        <div
                            key={host.id}
                            data-index={i}
                            onMouseEnter={() => setIndex(i)}
                            onClick={() => onPick(host.id, defaultType)}
                            className={clsx(
                                'group flex items-center gap-2 h-9 px-3 cursor-pointer',
                                i === index ? 'bg-hover' : ''
                            )}
                        >
                            <div className="flex-1 min-w-0">
                                <div className="text-[14px] text-fg truncate leading-tight">{host.label}</div>
                                <div className="text-[12px] text-subtle font-mono break-all leading-tight">
                                    {host.username}@{host.address}
                                </div>
                            </div>
                            <div className={clsx('flex gap-1', i === index ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}>
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onPick(host.id, 'ssh');
                                    }}
                                    className="h-6 px-1.5 flex items-center gap-1 rounded text-[12px] text-muted hover:text-fg hover:bg-raised"
                                    title="Open SSH terminal"
                                >
                                    <TerminalIcon size={12} className="text-ssh" /> SSH
                                </button>
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onPick(host.id, 'sftp');
                                    }}
                                    className="h-6 px-1.5 flex items-center gap-1 rounded text-[12px] text-muted hover:text-fg hover:bg-raised"
                                    title="Open SFTP browser"
                                >
                                    <Folder size={12} className="text-sftp" /> SFTP
                                </button>
                            </div>
                        </div>
                    ))
                )}
            </div>

            {hosts.length > 0 && (
                <div className="flex items-center justify-between h-8 px-3 border-t border-line text-[12px] text-subtle">
                    <span>
                        Enter: {defaultType.toUpperCase()} · Shift+Enter: {otherType.toUpperCase()}
                    </span>
                    <button onClick={onManageHosts} className="hover:text-fg">
                        Manage hosts
                    </button>
                </div>
            )}
        </div>,
        document.body
    );
}
