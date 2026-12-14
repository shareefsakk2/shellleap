'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus, MoreHorizontal, Pencil, Trash2, FolderPlus, Search, Terminal as TerminalIcon, Folder, Server, KeyRound, Lock, Route, ArrowRightLeft, Clock, UserX, FileDown } from 'lucide-react';
import clsx from 'clsx';
import { useHostStore, Host, hostTouched } from '@/stores/hostStore';

const PROD_NAME = /\bprod(uction)?\b/i;
import { useSessionStore, newSessionId, timeAgo } from '@/stores/sessionStore';
import { useIdentityStore } from '@/stores/identityStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useConnectionStore, ConnectionState } from '@/stores/connectionStore';
import { Modal } from '@/components/Modal';
import { HostForm } from '@/components/HostForm';
import { ImportSshConfigDialog } from '@/components/ImportSshConfig';
import { StatusDot } from '@/components/StatusDot';
import { hostColorClass } from '@/lib/hostColors';
import { Button, ConfirmDialog, IconButton, Input, Menu, MenuEntry, PageHeader, inputClass, cn } from '@/components/ui';

// Module-level so the scroll position survives navigating away and back
let savedScrollPosition = 0;

/** Best state across all of a host's open tabs. */
const rank: ConnectionState[] = ['connected', 'connecting', 'error', 'disconnected', 'idle'];

export default function HostsPage() {
    const hosts = useHostStore((s) => s.hosts);
    const groups = useHostStore((s) => s.groups);
    const removeHost = useHostStore((s) => s.removeHost);
    const addGroup = useHostStore((s) => s.addGroup);
    const removeGroup = useHostStore((s) => s.removeGroup);
    const sessions = useSessionStore((s) => s.sessions);
    const addSession = useSessionStore((s) => s.addSession);
    const recent = useSessionStore((s) => s.recent);
    const identities = useIdentityStore((s) => s.identities);
    const connections = useConnectionStore((s) => s.connections);
    const defaultConnectionType = useSettingsStore((s) => s.settings.behavior.defaultConnectionType);
    const router = useRouter();

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingHost, setEditingHost] = useState<any>(null);
    const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    const [groupName, setGroupName] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [deleteConfirm, setDeleteConfirm] = useState<{ type: 'host' | 'group'; id: string; name: string } | null>(null);
    const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = savedScrollPosition;
    }, []);

    // "/" focuses search, like most tools
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement;
            if (e.key === '/' && !e.ctrlKey && !e.metaKey && t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA' && !t.closest('.xterm')) {
                e.preventDefault();
                searchRef.current?.focus();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const hostState = (hostId: string): ConnectionState | null => {
        const states = sessions.filter((s) => s.hostId === hostId).map((s) => connections[s.id]?.state ?? 'idle');
        if (states.length === 0) return null;
        return rank.find((r) => states.includes(r)) ?? 'idle';
    };

    const q = searchQuery.trim().toLowerCase();
    const sections = useMemo(() => {
        const matches = (h: Host) =>
            !q || h.label.toLowerCase().includes(q) || h.address.toLowerCase().includes(q) || (h.username || '').toLowerCase().includes(q);
        const list = groups.map((g) => ({ id: g.id, name: g.name, hosts: hosts.filter((h) => h.groupId === g.id && matches(h)) }));
        const ungrouped = hosts.filter((h) => (!h.groupId || !groups.some((g) => g.id === h.groupId)) && matches(h));
        if (ungrouped.length > 0 || groups.length === 0) list.push({ id: '', name: groups.length ? 'Ungrouped' : 'All hosts', hosts: ungrouped });
        // While searching, hide groups with no matches
        return q ? list.filter((s) => s.hosts.length > 0) : list;
    }, [hosts, groups, q]);

    const matchCount = sections.reduce((n, s) => n + s.hosts.length, 0);

    const open = (hostId: string, type: 'ssh' | 'sftp') => {
        const host = hosts.find((h) => h.id === hostId);
        if (!host) return;
        addSession({ id: newSessionId(type, host.id), type, hostId: host.id, label: host.label });
        router.push('/');
    };

    const handleAddGroupSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!groupName.trim()) return;
        addGroup({ id: crypto.randomUUID(), name: groupName.trim() });
        setGroupName('');
        setIsGroupModalOpen(false);
    };

    const handleDelete = () => {
        if (!deleteConfirm) return;
        if (deleteConfirm.type === 'host') removeHost(deleteConfirm.id);
        else removeGroup(deleteConfirm.id);
        setDeleteConfirm(null);
    };

    const newHost = (groupId?: string) => {
        setEditingHost(groupId ? { groupId } : null);
        setIsModalOpen(true);
    };

    // The command palette opens this page with ?action=new or ?action=import
    const searchParams = useSearchParams();
    const action = searchParams.get('action');
    useEffect(() => {
        if (!action) return;
        if (action === 'new') newHost();
        else if (action === 'import') setImportOpen(true);
        router.replace('/hosts');
    }, [action, router]);

    const hostMenu = (host: Host): MenuEntry[] => [
        { label: 'Open SSH terminal', icon: <TerminalIcon size={14} className="text-ssh" />, onSelect: () => open(host.id, 'ssh') },
        { label: 'Open SFTP browser', icon: <Folder size={14} className="text-sftp" />, onSelect: () => open(host.id, 'sftp') },
        'separator',
        { label: 'Edit…', icon: <Pencil size={14} />, onSelect: () => { setEditingHost(host); setIsModalOpen(true); } },
        { label: 'Delete…', icon: <Trash2 size={14} />, danger: true, onSelect: () => setDeleteConfirm({ type: 'host', id: host.id, name: host.label }) },
    ];

    const renderHost = (host: Host) => {
        const state = hostState(host.id);
        const open_ = sessions.filter((s) => s.hostId === host.id).length;
        const h = host;
        const identity = h.identityId ? identities.find((i) => i.id === h.identityId) : null;
        const jump = h.jumpHostId ? hosts.find((x) => x.id === h.jumpHostId) : null;
        const forwards = (h.tunnels || []).length;
        // Same rule as the main process (policy.ts isProduction): the host, or a group above it named prod/production
        const production = (() => {
            if (h.production) return true;
            const seen = new Set<string>();
            let gid = host.groupId;
            while (gid && !seen.has(gid)) {
                seen.add(gid);
                const g: any = groups.find((x) => x.id === gid);
                if (!g) return false;
                if (PROD_NAME.test(g.name)) return true;
                gid = g.parentId;
            }
            return false;
        })();
        const lastOpened = (recent || []).find((r) => r.hostId === host.id)?.at;
        const meta = 'inline-flex items-center gap-1 min-w-0 shrink rounded-md bg-hover/70 px-1.5 py-0.5 text-[12px] text-muted whitespace-nowrap [&>svg]:shrink-0 [&>svg]:text-subtle';
        return (
            <div
                key={host.id}
                onDoubleClick={() => open(host.id, defaultConnectionType)}
                onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, items: hostMenu(host) });
                }}
                className={cn(
                    'group flex flex-col justify-between gap-4 rounded-xl border border-line bg-raised p-4 hover:border-line-strong hover:bg-hover/40 transition-colors',
                    // The host just added or edited flashes once so it's easy to find
                    hostTouched.id === host.id && Date.now() - hostTouched.at < 4000 && 'animate-flash'
                )}
            >
                <div className="flex items-start gap-2.5 min-w-0">
                    <div
                        className={cn(
                            'relative w-7 h-7 rounded-lg bg-accent-soft flex items-center justify-center shrink-0',
                            host.color && hostColorClass[host.color] ? hostColorClass[host.color].text : 'text-accent'
                        )}
                    >
                        <Server size={14} />
                    </div>
                    <div className="flex-1 min-w-0">
                        {/* The name identifies the server: wrap it in full, never cut it off */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 min-h-7">
                            <h3 className="text-[14px] font-medium text-fg leading-snug [overflow-wrap:anywhere]">{host.label}</h3>
                            {production && (
                                <span
                                    className="shrink-0 rounded-md border border-danger/40 bg-danger-soft px-1.5 py-px text-[11px] font-medium text-danger"
                                    title="Production: nothing goes to AI and agents can’t use it unless you allow it in the host’s settings"
                                >
                                    Production
                                </span>
                            )}
                            {state && (
                                <span className="flex items-center gap-1 text-[12px] text-subtle shrink-0" title={`${open_} open ${open_ === 1 ? 'tab' : 'tabs'}`}>
                                    <StatusDot state={state} />
                                    {state === 'connected' ? (open_ > 1 ? `${open_} open` : 'Connected') : null}
                                </span>
                            )}
                        </div>
                    </div>
                    {/* Last opened, swapped for the actions button on hover */}
                    <div className="relative shrink-0 h-7 flex items-center justify-end min-w-6">
                        <span
                            className="inline-flex items-center gap-1 text-[12px] text-subtle whitespace-nowrap group-hover:invisible group-focus-within:invisible"
                            title={lastOpened ? `Last opened ${new Date(lastOpened).toLocaleString()}` : 'Never opened'}
                        >
                            <Clock size={11} /> {lastOpened ? timeAgo(lastOpened) : 'Never'}
                        </span>
                        <IconButton
                            size="sm"
                            label="More actions"
                            className="absolute right-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                            onClick={(e) => {
                                const r = e.currentTarget.getBoundingClientRect();
                                setMenu({ x: r.right - 200, y: r.bottom + 4, items: hostMenu(host) });
                            }}
                        >
                            <MoreHorizontal size={14} />
                        </IconButton>
                    </div>
                </div>
                <p className="-mt-2 text-[13px] text-muted font-mono leading-snug [overflow-wrap:anywhere]" title={`${host.username}@${host.address}:${host.port || 22}`}>
                    {host.username}@{host.address}
                    {host.port && host.port !== 22 ? `:${host.port}` : ''}
                </p>
                <div className="flex items-center gap-1.5 h-6 -mt-2 overflow-hidden">
                    {identity ? (
                        <span className={meta} title={`Login: ${identity.label}`}>
                            {identity.type === 'key' ? <KeyRound size={11} /> : <Lock size={11} />}
                            <span className="truncate">{identity.label}</span>
                        </span>
                    ) : (
                        <span className={meta} title="No saved password or key; you may be asked when connecting">
                            <UserX size={11} /> No saved login
                        </span>
                    )}
                    {jump && (
                        <span className={meta} title={`Connects through ${jump.label}`}>
                            <Route size={11} />
                            <span className="truncate">via {jump.label}</span>
                        </span>
                    )}
                    {forwards > 0 && (
                        <span className={cn(meta, 'shrink-0')} title={`${forwards} port ${forwards === 1 ? 'forward' : 'forwards'}`}>
                            <ArrowRightLeft size={11} /> {forwards}
                        </span>
                    )}
                </div>
                <div className="flex gap-2">
                    <Button size="sm" variant="secondary" className="flex-1" onClick={() => open(host.id, 'ssh')} title={defaultConnectionType === 'ssh' ? 'Default (double-click card)' : undefined}>
                        <TerminalIcon size={12} className="text-ssh" /> SSH
                    </Button>
                    <Button size="sm" variant="secondary" className="flex-1" onClick={() => open(host.id, 'sftp')} title={defaultConnectionType === 'sftp' ? 'Default (double-click card)' : undefined}>
                        <Folder size={12} className="text-sftp" /> SFTP
                    </Button>
                </div>
            </div>
        );
    };

    // One card per host, most recently opened first (SSH and SFTP opens count the same)
    const recentHosts = useMemo(() => {
        const seen = new Set<string>();
        const out: Host[] = [];
        for (const r of recent || []) {
            if (seen.has(r.hostId)) continue;
            seen.add(r.hostId);
            const h = hosts.find((x) => x.id === r.hostId);
            if (h) out.push(h);
        }
        return out.slice(0, 4);
    }, [recent, hosts]);

    return (
        <div className="flex flex-col h-full bg-canvas">
            <PageHeader title="Hosts" meta={hosts.length > 0 ? `${hosts.length}` : undefined}>
                <div className="relative">
                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none" />
                    <input
                        ref={searchRef}
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => e.key === 'Escape' && (setSearchQuery(''), e.currentTarget.blur())}
                        placeholder="Search hosts"
                        aria-label="Search hosts (/)"
                        className={cn(inputClass, 'h-8 w-56 pl-8 pr-8')}
                    />
                    {!searchQuery && (
                        <kbd className="absolute right-2 top-1/2 -translate-y-1/2 rounded border border-line px-1.5 text-[11px] leading-4 text-subtle font-sans pointer-events-none">/</kbd>
                    )}
                </div>
                <Button variant="secondary" onClick={() => setImportOpen(true)} title="Add hosts from ~/.ssh/config">
                    <FileDown size={14} /> Import
                </Button>
                <Button variant="secondary" onClick={() => setIsGroupModalOpen(true)}>
                    <FolderPlus size={14} /> New group
                </Button>
                <Button variant="primary" onClick={() => newHost()}>
                    <Plus size={14} /> New host
                </Button>
            </PageHeader>
            <ImportSshConfigDialog open={importOpen} onClose={() => setImportOpen(false)} />

            <div
                ref={scrollRef}
                onScroll={() => (savedScrollPosition = scrollRef.current?.scrollTop || 0)}
                className="flex-1 overflow-y-auto px-6 py-6"
            >
                {hosts.length === 0 && groups.length === 0 ? (
                    <div className="max-w-[360px] mx-auto mt-20">
                        <h2 className="text-[16px] font-semibold text-fg">Add your first host</h2>
                        <p className="text-[14px] text-muted mt-1">Save a server's address and login once, then open SSH or SFTP sessions with one click.</p>
                        <div className="flex gap-2 mt-4">
                            <Button variant="primary" onClick={() => newHost()}>
                                <Plus size={14} /> New host
                            </Button>
                            <Button variant="secondary" onClick={() => setImportOpen(true)}>
                                <FileDown size={14} /> Import from SSH config
                            </Button>
                        </div>
                    </div>
                ) : q && matchCount === 0 ? (
                    <p className="text-[14px] text-muted mt-10 text-center">No hosts match “{searchQuery}”.</p>
                ) : (
                    <div className="flex flex-col gap-7">
                        {!q && recentHosts.length > 0 && (
                            <section>
                                <div className="flex items-center gap-2 h-7 mb-2">
                                    <h2 className="text-[14px] font-semibold text-fg">Recent</h2>
                                    <span className="text-xs text-subtle">Last opened</span>
                                </div>
                                <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
                                    {recentHosts.map(renderHost)}
                                </div>
                            </section>
                        )}
                        {sections.map((section) => (
                            <section key={section.id || 'ungrouped'}>
                                <div className="group/header flex items-center gap-2 h-7 mb-2">
                                    <h2 className="text-[14px] font-semibold text-fg">{section.name}</h2>
                                    <span className="text-xs text-subtle">
                                        {section.hosts.length} {section.hosts.length === 1 ? 'host' : 'hosts'}
                                    </span>
                                    {section.id && (
                                        <div className="ml-auto flex gap-1 opacity-0 group-hover/header:opacity-100 focus-within:opacity-100 transition-opacity">
                                            <Button size="sm" variant="ghost" onClick={() => newHost(section.id)}>
                                                <Plus size={12} /> Add host
                                            </Button>
                                            <IconButton
                                                size="sm"
                                                label="Delete group"
                                                className="hover:!text-danger"
                                                onClick={() => setDeleteConfirm({ type: 'group', id: section.id, name: section.name })}
                                            >
                                                <Trash2 size={13} />
                                            </IconButton>
                                        </div>
                                    )}
                                </div>
                                {section.hosts.length > 0 ? (
                                    <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
                                        {section.hosts.map(renderHost)}
                                    </div>
                                ) : (
                                    <button
                                        onClick={() => newHost(section.id || undefined)}
                                        className="w-full h-16 rounded-xl border border-dashed border-line-strong text-[14px] text-subtle hover:text-fg hover:border-subtle transition-colors"
                                    >
                                        No hosts in this group yet. Add one
                                    </button>
                                )}
                            </section>
                        ))}
                    </div>
                )}
            </div>

            {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}

            <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={editingHost?.id ? 'Edit host' : 'New host'} width={520}>
                <HostForm initialData={editingHost} onClose={() => setIsModalOpen(false)} />
            </Modal>

            <Modal
                isOpen={isGroupModalOpen}
                onClose={() => setIsGroupModalOpen(false)}
                title="New group"
                width={380}
            >
                <form onSubmit={handleAddGroupSubmit}>
                    <label className="block">
                        <span className="block text-xs font-medium text-muted mb-1">Name</span>
                        <Input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="e.g. Production" />
                    </label>
                    <div className="flex justify-end gap-2 mt-5">
                        <Button variant="ghost" onClick={() => setIsGroupModalOpen(false)}>
                            Cancel
                        </Button>
                        <Button type="submit" variant="primary" disabled={!groupName.trim()}>
                            Create group
                        </Button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                open={!!deleteConfirm}
                title={deleteConfirm?.type === 'group' ? 'Delete group?' : 'Delete host?'}
                message={
                    deleteConfirm?.type === 'group' ? (
                        <>
                            Delete the group <span className="text-fg font-medium">{deleteConfirm?.name}</span>? Its hosts move to Ungrouped.
                        </>
                    ) : (
                        <>
                            Delete <span className="text-fg font-medium">{deleteConfirm?.name}</span>? Open tabs for this host stay open until you close them.
                        </>
                    )
                }
                confirmLabel="Delete"
                danger
                onCancel={() => setDeleteConfirm(null)}
                onConfirm={handleDelete}
            />
        </div>
    );
}
