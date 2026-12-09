'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, FileText, FolderOpen, KeyRound, Minus } from 'lucide-react';
import { useHostStore, Host, Tunnel } from '@/stores/hostStore';
import { useIdentityStore, Identity } from '@/stores/identityStore';
import { Button, Dialog, cn } from './ui';

/** One host alias from ~/.ssh/config, as returned by the `ssh-config-read` IPC. */
export interface SshConfigEntry {
    alias: string;
    address: string;
    user: string;
    userDefaulted: boolean;
    port: number;
    identityFile?: string;
    identityFileExists?: boolean;
    jump?: { alias?: string; address: string; user: string; port: number; identityFile?: string; identityFileExists?: boolean };
    agentForward: boolean;
    tunnels: Tunnel[];
    skippedForwards: string[];
}

const hostKey = (address: string, port: number | undefined, user: string | undefined) => `${address.trim().toLowerCase()}|${port || 22}|${user || ''}`;
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** True when a host with the same address, port and user is already saved. */
export function isAlreadyAdded(e: SshConfigEntry, hosts: Host[]) {
    const k = hostKey(e.address, e.port, e.user);
    return hosts.some((h) => hostKey(h.address, h.port, h.username) === k);
}

export interface SshImportPlan {
    hosts: Host[];
    identities: Identity[];
}

/**
 * Work out the hosts and key identities to add. Pure, so it can be tested.
 * - Each distinct IdentityFile becomes one key identity (reusing one with the same path).
 * - ProxyJump points at the imported alias, else a saved host with the same address/port/user,
 *   else a new host made for it (from its alias entry when it has one).
 */
export function planSshImport(
    entries: SshConfigEntry[],
    selected: Set<string>,
    hosts: Host[],
    identities: Identity[],
    newId: () => string = () => crypto.randomUUID()
): SshImportPlan {
    const outHosts: Host[] = [];
    const outIds: Identity[] = [];
    const byKey = new Map<string, string>();
    hosts.forEach((h) => {
        const k = hostKey(h.address, h.port, h.username);
        if (!byKey.has(k)) byKey.set(k, h.id);
    });
    const byAlias = new Map(entries.map((e) => [e.alias, e]));
    const aliasIds = new Map<string, string>();

    const identityFor = (file?: string) => {
        if (!file) return undefined;
        const found = identities.find((i) => i.type === 'key' && i.secret === file) || outIds.find((i) => i.secret === file);
        if (found) return found.id;
        const id = newId();
        outIds.push({ id, label: baseName(file), type: 'key', secret: file });
        return id;
    };

    const makeHost = (e: SshConfigEntry, isAlias = true): Host => {
        const id = newId();
        if (isAlias) aliasIds.set(e.alias, id);
        const h: Host = { id, label: e.alias, address: e.address, username: e.user, port: e.port };
        const identityId = identityFor(e.identityFile);
        if (identityId) h.identityId = identityId;
        if (e.tunnels.length) h.tunnels = e.tunnels.map((t) => ({ ...t }));
        if (e.agentForward) h.agentForward = true;
        outHosts.push(h);
        const k = hostKey(h.address, h.port, h.username);
        if (!byKey.has(k)) byKey.set(k, id);
        return h;
    };

    const resolveJump = (e: SshConfigEntry, h: Host, seen: Set<string>) => {
        const j = e.jump;
        if (!j) return;
        const aliasEntry = j.alias ? byAlias.get(j.alias) : undefined;
        // "ProxyJump other@alias:port" overrides the alias's user/port: then it is a different host
        const sameAsAlias = !!aliasEntry && hostKey(aliasEntry.address, aliasEntry.port, aliasEntry.user) === hostKey(j.address, j.port, j.user);
        if (j.alias && sameAsAlias && aliasIds.has(j.alias)) {
            h.jumpHostId = aliasIds.get(j.alias);
        } else {
            const existing = byKey.get(hostKey(j.address, j.port, j.user));
            if (existing) h.jumpHostId = existing;
            else {
                if (aliasEntry && !seen.has(aliasEntry.alias)) {
                    // A known alias the user did not tick: import it too, it is needed to connect
                    const jh = makeHost({ ...aliasEntry, user: j.user, port: j.port }, sameAsAlias);
                    h.jumpHostId = jh.id;
                    seen.add(aliasEntry.alias);
                    resolveJump(aliasEntry, jh, seen);
                } else if (!aliasEntry) {
                    const jh = makeHost({
                        alias: j.address,
                        address: j.address,
                        user: j.user,
                        userDefaulted: false,
                        port: j.port,
                        identityFile: j.identityFile,
                        agentForward: false,
                        tunnels: [],
                        skippedForwards: [],
                    });
                    h.jumpHostId = jh.id;
                }
            }
        }
        if (h.jumpHostId === h.id) delete h.jumpHostId;
    };

    // Ids first, so jumps between selected entries resolve regardless of order
    const chosen = entries.filter((e) => selected.has(e.alias));
    const made = chosen.map((e) => [e, makeHost(e)] as const);
    made.forEach(([e, h]) => resolveJump(e, h, new Set([e.alias])));
    return { hosts: outHosts, identities: outIds };
}

/** Square tick box drawn from the theme tokens (there is no native-looking one in ./ui). */
function Tick({ checked, mixed, onChange, label }: { checked: boolean; mixed?: boolean; onChange: () => void; label: string }) {
    return (
        <button
            type="button"
            role="checkbox"
            aria-checked={mixed ? 'mixed' : checked}
            aria-label={label}
            onClick={onChange}
            className={cn(
                'w-4 h-4 shrink-0 rounded-[5px] border flex items-center justify-center transition-colors',
                checked || mixed ? 'bg-accent border-accent text-accent-fg' : 'border-line-strong bg-field hover:border-subtle'
            )}
        >
            {mixed ? <Minus size={11} strokeWidth={3} /> : checked ? <Check size={11} strokeWidth={3} /> : null}
        </button>
    );
}

export function ImportSshConfigDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const hosts = useHostStore((s) => s.hosts);
    const identities = useIdentityStore((s) => s.identities);

    const [path, setPath] = useState('');
    const [entries, setEntries] = useState<SshConfigEntry[] | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [summary, setSummary] = useState('');

    const load = async (file?: string) => {
        setLoading(true);
        setError('');
        setEntries(null);
        try {
            const res = await window.electron.invoke('ssh-config-read', file ? { path: file } : {});
            if (res?.path) setPath(res.path);
            if (!res?.success) {
                setError(res?.error || 'Could not read the SSH config');
                return;
            }
            const list: SshConfigEntry[] = res.entries || [];
            const current = useHostStore.getState().hosts;
            setEntries(list);
            setSelected(new Set(list.filter((e) => !isAlreadyAdded(e, current)).map((e) => e.alias)));
        } catch (e: any) {
            setError(e?.message || 'Could not read the SSH config');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (!open) return;
        setSummary('');
        (async () => {
            const home = await window.electron.invoke('get-home-dir');
            const p = `${home}/.ssh/config`;
            setPath(p);
            load(p);
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const chooseFile = async () => {
        const dir = path ? path.replace(/[\\/][^\\/]*$/, '') : undefined;
        const picked = await window.electron.invoke('pick-path', { kind: 'file', title: 'Choose an SSH config file', defaultPath: dir });
        if (picked) {
            setPath(picked);
            load(picked);
        }
    };

    const plan = useMemo(() => (entries ? planSshImport(entries, selected, hosts, identities, () => 'preview') : null), [entries, selected, hosts, identities]);

    const doImport = () => {
        if (!entries || !selected.size) return;
        const p = planSshImport(entries, selected, useHostStore.getState().hosts, useIdentityStore.getState().identities);
        // One write per store
        if (p.identities.length) useIdentityStore.setState((s) => ({ identities: [...s.identities, ...p.identities] }));
        useHostStore.setState((s) => ({ hosts: [...s.hosts, ...p.hosts] }));
        setSummary(`Imported ${plural(p.hosts.length, 'host')}${p.identities.length ? ` and ${plural(p.identities.length, 'key')}` : ''}.`);
    };

    const toggle = (alias: string) =>
        setSelected((s) => {
            const n = new Set(s);
            if (n.has(alias)) n.delete(alias);
            else n.add(alias);
            return n;
        });
    const allOn = !!entries?.length && selected.size === entries.length;
    const someOn = selected.size > 0 && !allOn;

    const count = plan?.hosts.length || 0;

    return (
        <Dialog
            open={open}
            onClose={onClose}
            title="Import from SSH config"
            width={640}
            footer={
                summary ? (
                    <Button variant="primary" onClick={onClose} data-autofocus>
                        Done
                    </Button>
                ) : (
                    <>
                        <Button variant="ghost" onClick={onClose}>
                            Cancel
                        </Button>
                        <Button variant="primary" disabled={!selected.size} onClick={doImport}>
                            {selected.size ? `Import ${plural(count, 'host')}` : 'Import'}
                        </Button>
                    </>
                )
            }
        >
            {summary ? (
                <div className="flex items-start gap-3 text-[14px] text-fg">
                    <Check size={16} className="text-success mt-0.5 shrink-0" />
                    <div>
                        <p>{summary}</p>
                        <p className="text-[13px] text-muted mt-1">Hosts without a key file will use your SSH agent or ask for a password when you connect.</p>
                    </div>
                </div>
            ) : (
                <div className="space-y-4">
                    <div className="flex items-center gap-2">
                        <div className="flex-1 min-w-0 h-9 px-3 flex items-center gap-2 rounded-lg bg-field border border-line-strong">
                            <FileText size={14} className="text-subtle shrink-0" />
                            <span className="font-mono text-[13px] text-fg truncate" title={path}>
                                {path || '…'}
                            </span>
                        </div>
                        <Button onClick={chooseFile}>
                            <FolderOpen size={14} />
                            Choose file…
                        </Button>
                    </div>

                    {loading ? (
                        <p className="text-[13px] text-muted">Reading…</p>
                    ) : error ? (
                        <p className="text-[13px] text-danger">{error}</p>
                    ) : entries && entries.length === 0 ? (
                        <div className="h-16 flex items-center justify-center rounded-xl border border-dashed border-line-strong text-xs text-subtle">
                            No hosts found. Only named hosts are imported, not patterns like Host *.
                        </div>
                    ) : entries ? (
                        <div>
                            <div className="flex items-center gap-3 px-3 pb-2">
                                <Tick
                                    checked={allOn}
                                    mixed={someOn}
                                    label="Select all"
                                    onChange={() => setSelected(allOn ? new Set() : new Set(entries.map((e) => e.alias)))}
                                />
                                <span className="text-xs text-subtle">
                                    {selected.size} of {plural(entries.length, 'host')} selected
                                </span>
                            </div>
                            <div className="rounded-xl border border-line bg-raised divide-y divide-line max-h-[46vh] overflow-y-auto">
                                {entries.map((e) => {
                                    const dup = isAlreadyAdded(e, hosts);
                                    const on = selected.has(e.alias);
                                    const details: React.ReactNode[] = [];
                                    if (e.identityFile)
                                        details.push(
                                            <span key="key" className={cn('inline-flex items-center gap-1', e.identityFileExists === false && 'text-warning')} title={e.identityFile}>
                                                <KeyRound size={11} />
                                                {baseName(e.identityFile)}
                                                {e.identityFileExists === false && ' (file not found)'}
                                            </span>
                                        );
                                    if (e.jump)
                                        details.push(
                                            <span key="jump" className="inline-flex items-center gap-1">
                                                <ArrowRight size={11} />
                                                via {e.jump.alias || `${e.jump.user}@${e.jump.address}${e.jump.port !== 22 ? `:${e.jump.port}` : ''}`}
                                            </span>
                                        );
                                    if (e.tunnels.length) details.push(<span key="fw">{plural(e.tunnels.length, 'forward')}</span>);
                                    if (e.agentForward) details.push(<span key="agent">agent forwarding</span>);
                                    if (e.skippedForwards.length)
                                        details.push(
                                            <span key="skip" className="text-warning" title={e.skippedForwards.join('\n')}>
                                                {plural(e.skippedForwards.length, 'forward')} not supported
                                            </span>
                                        );
                                    return (
                                        <div
                                            key={e.alias}
                                            className="flex items-start gap-3 px-3 py-2.5 cursor-pointer hover:bg-hover"
                                            onClick={(ev) => {
                                                if ((ev.target as HTMLElement).closest('[role=checkbox]')) return;
                                                toggle(e.alias);
                                            }}
                                        >
                                            <div className="pt-0.5">
                                                <Tick checked={on} label={`Import ${e.alias}`} onChange={() => toggle(e.alias)} />
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-[14px] font-medium text-fg truncate">{e.alias}</span>
                                                    {dup && <span className="text-xs text-subtle shrink-0">Already added</span>}
                                                </div>
                                                <div className="font-mono text-xs text-muted truncate">
                                                    {e.user}@{e.address}
                                                    {e.port !== 22 && `:${e.port}`}
                                                    {e.userDefaulted && <span className="font-sans text-subtle"> (your user name)</span>}
                                                </div>
                                                {details.length > 0 && <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5 text-xs text-subtle">{details}</div>}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            {plan && (plan.identities.length > 0 || plan.hosts.length > selected.size) && (
                                <p className="text-xs text-subtle mt-2.5">
                                    {plan.identities.length > 0 && `Adds ${plural(plan.identities.length, 'key')} to the keychain, pointing at the key files. `}
                                    {plan.hosts.length > selected.size && `Also adds ${plural(plan.hosts.length - selected.size, 'jump host')} needed to reach the selected hosts.`}
                                </p>
                            )}
                            {entries.some((e) => selected.has(e.alias) && e.identityFileExists === false) && (
                                <p className="flex items-center gap-1.5 text-xs text-warning mt-2">
                                    <AlertTriangle size={12} />
                                    Some key files were not found. Those hosts are imported, but connecting needs the file.
                                </p>
                            )}
                        </div>
                    ) : null}
                </div>
            )}
        </Dialog>
    );
}
