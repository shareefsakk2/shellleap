'use client';

import { useEffect, useState } from 'react';
import { ShieldCheck, Trash2 } from 'lucide-react';
import { ConfirmDialog, IconButton } from './ui';
import { timeAgo } from '@/stores/sessionStore';

interface Entry {
    id: string;
    keyType: string;
    fingerprint: string;
    addedAt: number;
}

/** Server keys the user has trusted. Removing one makes the next connect ask again. */
export function TrustedHosts() {
    const [entries, setEntries] = useState<Entry[] | null>(null);
    const [error, setError] = useState('');
    const [removing, setRemoving] = useState<Entry | null>(null);

    const load = async () => {
        if (!window.electron) return setEntries([]);
        const res = await window.electron.invoke('known-hosts-list', {});
        if (res?.success) setEntries(res.data.sort((a: Entry, b: Entry) => b.addedAt - a.addedAt));
        else setError(res?.error || 'Could not load trusted hosts');
    };
    useEffect(() => {
        load();
    }, []);

    const label = (id: string) => id.replace(/^\[(.*)\]:22$/, '$1').replace(/^\[(.*)\]:(\d+)$/, '$1:$2');

    return (
        <section className="mt-10">
            <div className="flex items-baseline justify-between mb-3">
                <div>
                    <h2 className="text-[15px] font-semibold text-fg">Trusted hosts</h2>
                    <p className="text-xs text-subtle mt-0.5">Server keys you accepted. A server whose key changes is blocked until you remove its old key here.</p>
                </div>
                {entries && entries.length > 0 && <span className="text-xs text-subtle tabular-nums">{entries.length}</span>}
            </div>
            {error ? (
                <p className="text-[13px] text-danger">{error}</p>
            ) : !entries ? null : entries.length === 0 ? (
                <div className="h-12 flex items-center justify-center rounded-xl border border-dashed border-line-strong text-xs text-subtle">
                    No trusted hosts yet. You are asked the first time you connect to a server.
                </div>
            ) : (
                <div className="rounded-xl border border-line bg-raised divide-y divide-line">
                    {entries.map((e) => (
                        <div key={e.id} className="group flex items-center gap-3 px-4 h-12">
                            <ShieldCheck size={15} className="text-success shrink-0" />
                            <span className="w-56 shrink-0 font-mono text-[13px] text-fg truncate" title={label(e.id)}>
                                {label(e.id)}
                            </span>
                            <span className="text-xs text-subtle w-28 shrink-0 truncate">{e.keyType}</span>
                            <span className="flex-1 min-w-0 font-mono text-xs text-muted truncate" title={e.fingerprint}>
                                {e.fingerprint}
                            </span>
                            <span className="text-xs text-subtle shrink-0 w-20 text-right">{timeAgo(e.addedAt)}</span>
                            <IconButton label={`Remove ${label(e.id)}`} size="sm" className="opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-danger" onClick={() => setRemoving(e)}>
                                <Trash2 size={14} />
                            </IconButton>
                        </div>
                    ))}
                </div>
            )}
            <ConfirmDialog
                open={!!removing}
                title="Remove trusted key?"
                message={`The next connection to ${removing ? label(removing.id) : ''} will ask you to check and trust its key again.`}
                confirmLabel="Remove"
                danger
                onCancel={() => setRemoving(null)}
                onConfirm={async () => {
                    if (removing) await window.electron.invoke('known-hosts-remove', { id: removing.id });
                    setRemoving(null);
                    load();
                }}
            />
        </section>
    );
}
