'use client';

import { useEffect, useMemo, useState } from 'react';
import { Code2, MoreHorizontal, Pencil, Plus, Search, Server, Trash2, Globe, CornerDownLeft } from 'lucide-react';
import { useHostStore } from '@/stores/hostStore';
import { Snippet, byRecentUse, isGlobalSnippet, useSnippetStore } from '@/stores/snippetStore';
import { timeAgo } from '@/stores/sessionStore';
import { SnippetForm } from '@/components/SnippetForm';
import { Button, ConfirmDialog, IconButton, Menu, PageHeader, cn, inputClass } from '@/components/ui';

export default function SnippetsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);

    const snippets = useSnippetStore((s) => s.snippets);
    const remove = useSnippetStore((s) => s.remove);
    const hosts = useHostStore((s) => s.hosts);

    const [searchQuery, setSearchQuery] = useState('');
    const [formOpen, setFormOpen] = useState(false);
    const [editing, setEditing] = useState<Snippet | null>(null);
    const [deleteConfirm, setDeleteConfirm] = useState<Snippet | null>(null);
    const [menu, setMenu] = useState<{ x: number; y: number; snippet: Snippet } | null>(null);

    const hostLabel = useMemo(() => new Map(hosts.map((h) => [h.id, h.label])), [hosts]);

    const query = searchQuery.trim().toLowerCase();
    const filtered = useMemo(
        () =>
            [...snippets]
                .sort(byRecentUse)
                .filter(
                    (s) =>
                        !query ||
                        s.name.toLowerCase().includes(query) ||
                        s.command.toLowerCase().includes(query) ||
                        (s.hostIds || []).some((id) => hostLabel.get(id)?.toLowerCase().includes(query))
                ),
        [snippets, query, hostLabel]
    );

    const openNew = () => {
        setEditing(null);
        setFormOpen(true);
    };
    const openEdit = (s: Snippet) => {
        setEditing(s);
        setFormOpen(true);
    };

    if (!mounted) return <div className="h-full bg-canvas" />;

    return (
        <div className="flex flex-col h-full bg-canvas text-fg">
            <PageHeader title="Snippets" meta={snippets.length > 0 ? `${snippets.length}` : undefined}>
                <div className="relative w-56">
                    <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search snippets"
                        aria-label="Search snippets"
                        className={cn(inputClass, 'pl-8')}
                    />
                </div>
                <Button variant="primary" onClick={openNew}>
                    <Plus size={14} />
                    New snippet
                </Button>
            </PageHeader>

            <div className="flex-1 overflow-y-auto px-6 py-6">
                {snippets.length === 0 ? (
                    <div className="flex flex-col items-center justify-center text-center mt-24 gap-2">
                        <Code2 size={16} className="text-subtle" />
                        <p className="text-[14px] font-medium text-fg">No snippets yet</p>
                        <p className="text-xs text-muted max-w-sm">
                            Save commands you type often and send them to one or several terminals in a couple of keystrokes.
                        </p>
                        <Button variant="primary" className="mt-2" onClick={openNew}>
                            <Plus size={14} />
                            New snippet
                        </Button>
                    </div>
                ) : filtered.length === 0 ? (
                    <div className="text-center text-[14px] text-muted mt-24">No snippets match “{searchQuery.trim()}”</div>
                ) : (
                    <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
                        {filtered.map((s) => {
                            const scoped = (s.hostIds || []).map((id) => hostLabel.get(id)).filter((l): l is string => !!l);
                            const global = isGlobalSnippet(s);
                            return (
                                <div
                                    key={s.id}
                                    className="group flex flex-col gap-3 rounded-xl border border-line bg-raised p-4 hover:border-line-strong hover:bg-hover/40 transition-colors min-w-0"
                                    onDoubleClick={() => openEdit(s)}
                                    onContextMenu={(e) => {
                                        e.preventDefault();
                                        setMenu({ x: e.clientX, y: e.clientY, snippet: s });
                                    }}
                                >
                                    <div className="flex items-start gap-3 min-w-0">
                                        <div className="flex-1 min-w-0">
                                            <h3 className="text-[14px] font-medium text-fg truncate">{s.name}</h3>
                                            <p className="text-xs text-subtle mt-0.5 flex items-center gap-1">
                                                {s.runImmediately ? (
                                                    <>
                                                        <CornerDownLeft size={11} className="-translate-y-px" />
                                                        Runs immediately
                                                    </>
                                                ) : (
                                                    'Pastes without running'
                                                )}
                                                {s.lastUsedAt && <span> · used {timeAgo(s.lastUsedAt)}</span>}
                                            </p>
                                        </div>
                                        <IconButton
                                            label={`Actions for ${s.name}`}
                                            size="sm"
                                            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                                            onClick={(e) => {
                                                const r = e.currentTarget.getBoundingClientRect();
                                                setMenu({ x: r.right - 160, y: r.bottom + 4, snippet: s });
                                            }}
                                        >
                                            <MoreHorizontal size={14} />
                                        </IconButton>
                                    </div>

                                    <pre
                                        className="rounded-lg bg-field border border-line px-2.5 py-2 font-mono text-xs text-fg/90 whitespace-pre-wrap break-all line-clamp-4 overflow-hidden"
                                        title={s.command}
                                    >
                                        {s.command}
                                    </pre>

                                    <div className="flex items-center gap-1.5 min-w-0 h-6">
                                        {global || scoped.length === 0 ? (
                                            <>
                                                <Globe size={12} className="text-subtle shrink-0" />
                                                <span className="text-xs text-muted">{global ? 'All hosts' : 'No hosts (removed)'}</span>
                                            </>
                                        ) : (
                                            <>
                                                <Server size={12} className="text-subtle shrink-0" />
                                                {scoped.slice(0, 2).map((label, i) => (
                                                    <span key={i} className="truncate max-w-[110px] rounded-md bg-hover px-1.5 py-0.5 text-xs text-muted">
                                                        {label}
                                                    </span>
                                                ))}
                                                {scoped.length > 2 && (
                                                    <span className="shrink-0 text-xs text-subtle" title={scoped.slice(2).join(', ')}>
                                                        +{scoped.length - 2} more
                                                    </span>
                                                )}
                                            </>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {menu && (
                <Menu
                    x={menu.x}
                    y={menu.y}
                    minWidth={160}
                    onClose={() => setMenu(null)}
                    items={[
                        { label: 'Edit', icon: <Pencil size={14} />, onSelect: () => openEdit(menu.snippet) },
                        'separator',
                        { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onSelect: () => setDeleteConfirm(menu.snippet) },
                    ]}
                />
            )}

            <SnippetForm open={formOpen} initialData={editing} onClose={() => setFormOpen(false)} />

            <ConfirmDialog
                open={!!deleteConfirm}
                title="Delete snippet"
                message={
                    <>
                        Delete <span className="font-medium text-fg">“{deleteConfirm?.name}”</span>? This cannot be undone.
                    </>
                }
                confirmLabel="Delete"
                danger
                onConfirm={() => {
                    if (deleteConfirm) remove(deleteConfirm.id);
                    setDeleteConfirm(null);
                }}
                onCancel={() => setDeleteConfirm(null)}
            />
        </div>
    );
}
