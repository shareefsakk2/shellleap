'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, FileLock2, FolderOpen } from 'lucide-react';
import { useHostStore, Host, Group } from '@/stores/hostStore';
import { useIdentityStore, Identity } from '@/stores/identityStore';
import { Button, Dialog, Field, Input, Toggle } from './ui';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface BackupPayload {
    hosts: Host[];
    groups: Group[];
    identities: Identity[];
    /** Key-file contents by identity id, added by the main process when keys are included. */
    keyFiles?: Record<string, string>;
}

/** What goes into a backup. Without secrets, passwords, keys and passphrases are left out. */
export function buildBackupPayload(hosts: Host[], groups: Group[], identities: Identity[], includeSecrets: boolean): BackupPayload {
    return {
        hosts,
        groups,
        identities: includeSecrets
            ? identities
            : identities.map(({ secret, passphrase, ...rest }) => rest as Identity),
    };
}

/** JSON with sorted keys and undefined dropped, for "is this the same item" checks. */
function canonical(v: any): string {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (v && typeof v === 'object') {
        return `{${Object.keys(v)
            .filter((k) => v[k] !== undefined)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
            .join(',')}}`;
    }
    return JSON.stringify(v);
}

interface Kind<T> {
    added: T[];
    /** Same id and same content: already here. */
    unchanged: number;
    /** Same id, different content: left as it is here. */
    skipped: number;
    total: number;
}

export interface MergePlan {
    hosts: Kind<Host>;
    groups: Kind<Group>;
    identities: Kind<Identity>;
}

const validItems = (list: unknown): any[] =>
    Array.isArray(list) ? list.filter((x) => x && typeof x === 'object' && !Array.isArray(x) && typeof x.id === 'string' && x.id) : [];

function split<T extends { id: string }>(incoming: T[], current: T[]): Kind<T> {
    const byId = new Map(current.map((c) => [c.id, c]));
    const seen = new Set<string>();
    const k: Kind<T> = { added: [], unchanged: 0, skipped: 0, total: incoming.length };
    for (const item of incoming) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const here = byId.get(item.id);
        if (!here) k.added.push({ ...item });
        else if (canonical(here) === canonical(item)) k.unchanged++;
        else k.skipped++;
    }
    return k;
}

/**
 * Merge a backup into what is here, never replacing anything: new ids are added, ids that
 * exist are left alone. References on added items that would point at nothing are cleared.
 */
export function planBackupMerge(payload: any, current: { hosts: Host[]; groups: Group[]; identities: Identity[] }): MergePlan {
    const hosts = split<Host>(validItems(payload?.hosts), current.hosts);
    const groups = split<Group>(validItems(payload?.groups), current.groups);
    const identities = split<Identity>(validItems(payload?.identities), current.identities);

    // Embedded key files: a new identity gets the key text, so it works on this computer
    const keyFiles = payload?.keyFiles && typeof payload.keyFiles === 'object' ? payload.keyFiles : {};
    identities.added = identities.added.map((i) => (i.type === 'key' && typeof keyFiles[i.id] === 'string' ? { ...i, secret: keyFiles[i.id] } : i));

    const hostIds = new Set([...current.hosts.map((h) => h.id), ...hosts.added.map((h) => h.id)]);
    const groupIds = new Set([...current.groups.map((g) => g.id), ...groups.added.map((g) => g.id)]);
    const identityIds = new Set([...current.identities.map((i) => i.id), ...identities.added.map((i) => i.id)]);
    hosts.added = hosts.added.map((h) => {
        const out = { ...h };
        if (out.identityId && !identityIds.has(out.identityId)) delete out.identityId;
        if (out.jumpHostId && (!hostIds.has(out.jumpHostId) || out.jumpHostId === out.id)) delete out.jumpHostId;
        if (out.groupId && !groupIds.has(out.groupId)) delete out.groupId;
        return out;
    });
    groups.added = groups.added.map((g) => {
        const out = { ...g };
        if (out.parentId && (!groupIds.has(out.parentId) || out.parentId === out.id)) delete out.parentId;
        return out;
    });
    return { hosts, groups, identities };
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export function ExportBackupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const [pass, setPass] = useState('');
    const [confirm, setConfirm] = useState('');
    const [includeSecrets, setIncludeSecrets] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [done, setDone] = useState<{ path: string; unreadable: string[] } | null>(null);
    const hostCount = useHostStore((s) => s.hosts.length);
    const identityCount = useIdentityStore((s) => s.identities.length);

    // Reset on open, and drop typed passphrases on close
    useEffect(() => {
        setPass('');
        setConfirm('');
        if (!open) return;
        setIncludeSecrets(true);
        setError('');
        setDone(null);
    }, [open]);

    const tooShort = pass.length > 0 && pass.length < 8;
    const mismatch = confirm.length > 0 && confirm !== pass;
    const ready = pass.length >= 8 && confirm === pass;

    const doExport = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        setError('');
        try {
            const { hosts, groups } = useHostStore.getState();
            const { identities } = useIdentityStore.getState();
            const payload = buildBackupPayload(hosts, groups, identities, includeSecrets);
            const res = await window.electron.invoke('backup-export', { payload, passphrase: pass, embedKeyFiles: includeSecrets });
            if (res?.cancelled) return;
            if (!res?.success) setError(res?.error || 'Could not save the backup');
            else {
                setPass('');
                setConfirm('');
                setDone({ path: res.path, unreadable: res.unreadableKeyFiles || [] });
            }
        } catch (err: any) {
            setError(err?.message || 'Could not save the backup');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog
            open={open}
            onClose={onClose}
            title="Export backup"
            width={480}
            footer={
                done ? (
                    <Button variant="primary" onClick={onClose} data-autofocus>
                        Done
                    </Button>
                ) : (
                    <>
                        <Button variant="ghost" onClick={onClose}>
                            Cancel
                        </Button>
                        <Button variant="primary" disabled={!ready || busy} onClick={() => doExport()}>
                            {busy ? 'Encrypting…' : 'Export'}
                        </Button>
                    </>
                )
            }
        >
            {done ? (
                <div className="space-y-3 text-[14px]">
                    <div className="flex items-start gap-3">
                        <Check size={16} className="text-success mt-0.5 shrink-0" />
                        <div className="min-w-0">
                            <p className="text-fg">Backup saved.</p>
                            <p className="font-mono text-xs text-muted mt-1 break-all">{done.path}</p>
                        </div>
                    </div>
                    {done.unreadable.length > 0 && (
                        <div className="flex items-start gap-2 text-[13px] text-warning">
                            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                            <div>
                                <p>These key files could not be read, so only their paths are in the backup:</p>
                                <ul className="font-mono text-xs mt-1 space-y-0.5">
                                    {done.unreadable.map((p) => (
                                        <li key={p} className="break-all">
                                            {p}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        </div>
                    )}
                </div>
            ) : (
                <form onSubmit={doExport} className="space-y-4">
                    <p className="text-[13px] text-muted leading-relaxed">
                        Saves {plural(hostCount, 'host')}, their groups and {plural(identityCount, 'keychain item')} to one encrypted file. Keep the
                        passphrase safe: it cannot be recovered, and without it the backup cannot be opened.
                    </p>
                    <Field label="Passphrase" hint={tooShort ? undefined : 'At least 8 characters.'}>
                        <Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" />
                    </Field>
                    {tooShort && <p className="-mt-2.5 text-xs text-danger">Use at least 8 characters.</p>}
                    <Field label="Confirm passphrase">
                        <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
                    </Field>
                    {mismatch && <p className="-mt-2.5 text-xs text-danger">The passphrases do not match.</p>}
                    <div className="flex items-start justify-between gap-4 pt-1">
                        <div>
                            <p className="text-[13px] font-medium text-fg/85">Include passwords and keys</p>
                            <p className="text-xs text-subtle mt-0.5 leading-relaxed">
                                {includeSecrets
                                    ? 'Key files on this computer are read and stored in the backup, so it also works on another computer.'
                                    : 'Only names and settings are saved. You will need to enter passwords and keys again after importing.'}
                            </p>
                        </div>
                        <Toggle checked={includeSecrets} onChange={setIncludeSecrets} label="Include passwords and keys" />
                    </div>
                    {error && <p className="text-[13px] text-danger">{error}</p>}
                    <button type="submit" hidden />
                </form>
            )}
        </Dialog>
    );
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

export function ImportBackupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const [file, setFile] = useState('');
    const [pass, setPass] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [payload, setPayload] = useState<any>(null);
    const [createdAt, setCreatedAt] = useState('');
    const [result, setResult] = useState('');
    const hosts = useHostStore((s) => s.hosts);
    const groups = useHostStore((s) => s.groups);
    const identities = useIdentityStore((s) => s.identities);

    // Reset on open; on close, drop the passphrase and the decrypted backup
    useEffect(() => {
        setPass('');
        setPayload(null);
        if (!open) return;
        setFile('');
        setError('');
        setCreatedAt('');
        setResult('');
    }, [open]);

    const plan = useMemo(() => (payload ? planBackupMerge(payload, { hosts, groups, identities }) : null), [payload, hosts, groups, identities]);

    const chooseFile = async () => {
        const picked = await window.electron.invoke('pick-path', {
            kind: 'file',
            title: 'Choose a backup',
            filters: [
                { name: 'ShellLeap backup', extensions: ['slbackup'] },
                { name: 'All files', extensions: ['*'] },
            ],
        });
        if (picked) {
            setFile(picked);
            setError('');
        }
    };

    const unlock = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!file || !pass || busy) return;
        setBusy(true);
        setError('');
        try {
            const res = await window.electron.invoke('backup-import', { path: file, passphrase: pass });
            if (!res?.success) setError(res?.error || 'Could not open the backup');
            else {
                setPass('');
                setPayload(res.payload);
                setCreatedAt(res.createdAt || '');
            }
        } catch (err: any) {
            setError(err?.message || 'Could not open the backup');
        } finally {
            setBusy(false);
        }
    };

    const total = plan ? plan.hosts.added.length + plan.groups.added.length + plan.identities.added.length : 0;

    const apply = () => {
        if (!payload) return;
        // Plan again against the latest state, then one write per store
        const { hosts: h, groups: g } = useHostStore.getState();
        const p = planBackupMerge(payload, { hosts: h, groups: g, identities: useIdentityStore.getState().identities });
        if (p.identities.added.length) useIdentityStore.setState((s) => ({ identities: [...s.identities, ...p.identities.added] }));
        if (p.hosts.added.length || p.groups.added.length)
            useHostStore.setState((s) => ({ hosts: [...s.hosts, ...p.hosts.added], groups: [...s.groups, ...p.groups.added] }));
        const added = [
            p.hosts.added.length && plural(p.hosts.added.length, 'host'),
            p.groups.added.length && plural(p.groups.added.length, 'group'),
            p.identities.added.length && plural(p.identities.added.length, 'keychain item'),
        ].filter(Boolean);
        const kept = p.hosts.unchanged + p.hosts.skipped + p.groups.unchanged + p.groups.skipped + p.identities.unchanged + p.identities.skipped;
        setResult(`${added.length ? `Added ${added.join(', ')}.` : 'Nothing new to add.'}${kept ? ` Skipped ${plural(kept, 'item')} already here.` : ''}`);
        setPayload(null);
    };

    const describe = (n: number, one: string, many?: string) => plural(n, one, many);
    const dateLabel = createdAt ? new Date(createdAt).toLocaleString() : '';

    return (
        <Dialog
            open={open}
            onClose={onClose}
            title="Import backup"
            width={480}
            footer={
                result ? (
                    <Button variant="primary" onClick={onClose} data-autofocus>
                        Done
                    </Button>
                ) : plan ? (
                    <>
                        <Button variant="ghost" onClick={onClose}>
                            Cancel
                        </Button>
                        <Button variant="primary" disabled={!total} onClick={apply}>
                            {total ? `Import ${plural(total, 'item')}` : 'Nothing to import'}
                        </Button>
                    </>
                ) : (
                    <>
                        <Button variant="ghost" onClick={onClose}>
                            Cancel
                        </Button>
                        <Button variant="primary" disabled={!file || !pass || busy} onClick={() => unlock()}>
                            {busy ? 'Decrypting…' : 'Open backup'}
                        </Button>
                    </>
                )
            }
        >
            {result ? (
                <div className="flex items-start gap-3 text-[14px] text-fg">
                    <Check size={16} className="text-success mt-0.5 shrink-0" />
                    <p>{result}</p>
                </div>
            ) : plan ? (
                <div className="space-y-3 text-[14px]">
                    <div className="flex items-start gap-3">
                        <FileLock2 size={16} className="text-muted mt-0.5 shrink-0" />
                        <div className="min-w-0">
                            <p className="text-fg">
                                {describe(plan.hosts.total, 'host')}, {describe(plan.identities.total, 'keychain item')}
                                {plan.groups.total > 0 && `, ${describe(plan.groups.total, 'group')}`}
                            </p>
                            {dateLabel && <p className="text-xs text-subtle mt-0.5">Made {dateLabel}</p>}
                        </div>
                    </div>
                    <div className="rounded-xl border border-line bg-raised divide-y divide-line text-[13px]">
                        {(
                            [
                                ['Hosts', plan.hosts],
                                ['Groups', plan.groups],
                                ['Keychain items', plan.identities],
                            ] as const
                        )
                            .filter(([, k]) => k.total > 0)
                            .map(([label, k]) => (
                                <div key={label} className="flex items-center gap-3 px-4 h-10">
                                    <span className="w-32 text-fg">{label}</span>
                                    <span className="text-muted tabular-nums">{k.added.length} new</span>
                                    {k.unchanged > 0 && <span className="text-subtle tabular-nums">{k.unchanged} already here</span>}
                                    {k.skipped > 0 && <span className="text-warning tabular-nums">{k.skipped} differ, kept yours</span>}
                                </div>
                            ))}
                    </div>
                    <p className="text-xs text-subtle leading-relaxed">
                        Importing only adds. Nothing you have now is changed or removed; an item that exists here under the same id is kept as it is.
                    </p>
                </div>
            ) : (
                <form onSubmit={unlock} className="space-y-4">
                    <div>
                        <span className="block text-[13px] font-medium text-fg/85 mb-1.5">Backup file</span>
                        <div className="flex items-center gap-2">
                            <div className="flex-1 min-w-0 h-9 px-3 flex items-center rounded-lg bg-field border border-line-strong">
                                <span className={file ? 'font-mono text-[13px] text-fg truncate' : 'text-[14px] text-subtle'} title={file}>
                                    {file || 'No file chosen'}
                                </span>
                            </div>
                            <Button onClick={chooseFile} data-autofocus>
                                <FolderOpen size={14} />
                                Choose file…
                            </Button>
                        </div>
                    </div>
                    <Field label="Passphrase">
                        <Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" />
                    </Field>
                    {error && <p className="text-[13px] text-danger">{error}</p>}
                    <button type="submit" hidden />
                </form>
            )}
        </Dialog>
    );
}
