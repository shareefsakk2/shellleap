'use client';

import { useState, useEffect } from 'react';
import { useIdentityStore } from '@/stores/identityStore';
import { useHostStore } from '@/stores/hostStore';
import { Plus, Key, KeyRound, Lock, Server, MoreHorizontal, Trash2, Pencil, Search, Cpu } from 'lucide-react';
import { TrustedHosts } from '@/components/TrustedHosts';
import { Modal } from '@/components/Modal';
import { IdentityForm } from '@/components/IdentityForm';
import { Button, ConfirmDialog, IconButton, Menu, PageHeader, inputClass, cn } from '@/components/ui';

/** What kind of secret this is, without revealing any of it. */
function describeSecret(identity: { type: string; secret?: string; passphrase?: string }) {
    const secret = identity.secret || '';
    if (identity.type === 'agent') return 'SSH agent';
    if (identity.type === 'password') return secret ? 'Password' : 'Password (empty)';
    if (!secret) return 'Private key (not set)';
    const encrypted = identity.passphrase || /ENCRYPTED|Proc-Type: 4,ENCRYPTED|^Encryption: aes/m.test(secret) ? ', passphrase protected' : '';
    if (secret.trimStart().startsWith('PuTTY-User-Key-File-')) return `PuTTY private key${encrypted}`;
    if (secret.includes('BEGIN OPENSSH PRIVATE KEY')) return `OpenSSH private key${encrypted}`;
    if (secret.includes('BEGIN RSA PRIVATE KEY')) return `RSA private key${encrypted}`;
    if (secret.includes('BEGIN EC PRIVATE KEY')) return `ECDSA private key${encrypted}`;
    if (secret.includes('BEGIN DSA PRIVATE KEY')) return `DSA private key${encrypted}`;
    if (secret.includes('BEGIN')) return `Private key${encrypted}`;
    // Not PEM text: the app treats it as a path to a key file
    return `Key file ${secret.split(/[\\/]/).pop()}`;
}

export default function KeychainPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => {
        setMounted(true);
    }, []);

    const identities = useIdentityStore((state: any) => state.identities);
    const removeIdentity = useIdentityStore((state: any) => state.removeIdentity);
    const hosts = useHostStore((state: any) => state.hosts);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingIdentity, setEditingIdentity] = useState<any>(null);
    const [deleteConfirm, setDeleteConfirm] = useState<any>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [menu, setMenu] = useState<{ x: number; y: number; identity: any } | null>(null);

    const handleDelete = () => {
        if (deleteConfirm) {
            removeIdentity(deleteConfirm.id);
            setDeleteConfirm(null);
        }
    };

    const openNew = () => {
        setEditingIdentity(null);
        setIsModalOpen(true);
    };

    const query = searchQuery.trim().toLowerCase();
    const filtered = identities.filter((identity: any) => identity.label.toLowerCase().includes(query));

    return (
        <div className="flex flex-col h-full bg-canvas text-fg">
            <PageHeader
                title="Keychain"
                meta={`${identities.length} ${identities.length === 1 ? 'identity' : 'identities'}`}
            >
                <div className="relative w-56">
                    <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search identities"
                        aria-label="Search identities"
                        className={cn(inputClass, "pl-8")}
                    />
                </div>
                <Button variant="primary" size="md" onClick={openNew}>
                    <Plus size={14} />
                    New identity
                </Button>
            </PageHeader>

            <div className="flex-1 overflow-y-auto px-6 py-6">
                {identities.length === 0 ? (
                    <div className="flex flex-col items-center justify-center text-center mt-24 gap-2">
                        <Key size={16} className="text-subtle" />
                        <p className="text-[14px] font-medium text-fg">No identities yet</p>
                        <p className="text-xs text-muted">Save a password or key once and reuse it across hosts.</p>
                        <Button variant="primary" className="mt-2" onClick={openNew}>
                            <Plus size={14} />
                            New identity
                        </Button>
                    </div>
                ) : filtered.length === 0 ? (
                    <div className="text-center text-[14px] text-muted mt-24">
                        No identities match “{searchQuery.trim()}”
                    </div>
                ) : (
                    <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
                        {filtered.map((identity: any) => {
                            const users = hosts.filter((h: any) => h.identityId === identity.id);
                            const isKey = identity.type === 'key';
                            const Icon = isKey ? KeyRound : identity.type === 'agent' ? Cpu : Lock;
                            return (
                                <div
                                    key={identity.id}
                                    className="group flex flex-col gap-4 rounded-xl border border-line bg-raised p-4 hover:border-line-strong hover:bg-hover/40 transition-colors"
                                    onDoubleClick={() => { setEditingIdentity(identity); setIsModalOpen(true); }}
                                    onContextMenu={(e) => {
                                        e.preventDefault();
                                        setMenu({ x: e.clientX, y: e.clientY, identity });
                                    }}
                                >
                                    <div className="flex items-start gap-3 min-w-0">
                                        <div className="w-9 h-9 rounded-lg bg-accent-soft flex items-center justify-center text-fg shrink-0">
                                            <Icon size={16} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <h3 className="text-[14px] font-medium text-fg truncate">{identity.label}</h3>
                                            <p className="text-xs text-muted truncate mt-0.5">{describeSecret(identity)}</p>
                                        </div>
                                        <IconButton
                                            label={`Actions for ${identity.label}`}
                                            size="sm"
                                            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                                            onClick={(e) => {
                                                const r = e.currentTarget.getBoundingClientRect();
                                                setMenu({ x: r.right - 160, y: r.bottom + 4, identity });
                                            }}
                                        >
                                            <MoreHorizontal size={14} />
                                        </IconButton>
                                    </div>
                                    <div className="flex items-center gap-1.5 min-w-0 h-6">
                                        {users.length === 0 ? (
                                            <span className="text-xs text-subtle">Not used by any host</span>
                                        ) : (
                                            <>
                                                <Server size={12} className="text-subtle shrink-0" />
                                                {users.slice(0, 2).map((h: any) => (
                                                    <span key={h.id} className="truncate max-w-[110px] rounded-md bg-hover px-1.5 py-0.5 text-xs text-muted">
                                                        {h.label}
                                                    </span>
                                                ))}
                                                {users.length > 2 && (
                                                    <span className="shrink-0 text-xs text-subtle" title={users.slice(2).map((h: any) => h.label).join(', ')}>
                                                        +{users.length - 2} more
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
                <TrustedHosts />
            </div>

            {menu && (
                <Menu
                    x={menu.x}
                    y={menu.y}
                    minWidth={160}
                    onClose={() => setMenu(null)}
                    items={[
                        {
                            label: 'Edit',
                            icon: <Pencil size={14} />,
                            onSelect: () => { setEditingIdentity(menu.identity); setIsModalOpen(true); },
                        },
                        'separator',
                        {
                            label: 'Delete',
                            icon: <Trash2 size={14} />,
                            danger: true,
                            onSelect: () => setDeleteConfirm(menu.identity),
                        },
                    ]}
                />
            )}

            <Modal
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                title={editingIdentity ? 'Edit identity' : 'New identity'}
                width={480}
            >
                <IdentityForm
                    key={editingIdentity?.id || 'new'}
                    initialData={editingIdentity}
                    onClose={() => setIsModalOpen(false)}
                />
            </Modal>

            <ConfirmDialog
                open={!!deleteConfirm}
                title="Delete identity"
                message={
                    <>
                        Delete <span className="font-medium text-fg">“{deleteConfirm?.label}”</span>? Hosts using it will
                        need a new identity. Key files on disk are not deleted.
                    </>
                }
                confirmLabel="Delete"
                danger
                onConfirm={handleDelete}
                onCancel={() => setDeleteConfirm(null)}
            />
        </div>
    );
}
