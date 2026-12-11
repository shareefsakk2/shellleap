'use client';

import { useState } from 'react';
import { useHostStore, Host, Tunnel, HOST_COLORS } from '@/stores/hostStore';
import { useIdentityStore } from '@/stores/identityStore';
import clsx from 'clsx';
import { ArrowRight, Plus, X, Check } from 'lucide-react';
import { Button, Field, IconButton, Input, inputClass, cn, Select, Toggle } from './ui';
import { hostColorClass } from '@/lib/hostColors';

interface HostFormProps {
    onClose: () => void;
    initialData?: Host;
}

/** Plain-language explanation of what a forward does. */
function describeTunnel(t: Tunnel) {
    const dst = `${t.dstHost || 'localhost'}:${t.dstPort || '?'}`;
    if (t.type === 'local') return `localhost:${t.srcPort} on this computer reaches ${dst} as seen from the server.`;
    if (t.type === 'remote') return `Port ${t.srcPort} on the server reaches ${dst} on this computer.`;
    return `SOCKS5 proxy on localhost:${t.srcPort}. Point a browser or tool at it to browse from the server.`;
}

export function HostForm({ onClose, initialData }: HostFormProps) {
    const addHost = useHostStore((state: any) => state.addHost);
    const updateHost = useHostStore((state: any) => state.updateHost);
    const identities = useIdentityStore((state: any) => state.identities);
    const groups = useHostStore((state: any) => state.groups);
    const hosts = useHostStore((state: any) => state.hosts);

    const [formData, setFormData] = useState<Partial<Host>>(
        initialData || {
            label: '',
            address: '',
            username: 'root',
            port: 22,
            identityId: '',
            tunnels: []
        }
    );

    const setTunnels = (tunnels: Tunnel[]) => setFormData({ ...formData, tunnels });
    const updateTunnel = (idx: number, patch: Partial<Tunnel>) =>
        setTunnels((formData.tunnels || []).map((t, i) => (i === idx ? { ...t, ...patch } : t)));
    const updateEnv = (idx: number, patch: Partial<{ key: string; value: string }>) =>
        setFormData({ ...formData, env: (formData.env || []).map((v, i) => (i === idx ? { ...v, ...patch } : v)) });
    const tunnelInput = (extra: string) =>
        cn('h-7 rounded-md bg-canvas border border-line px-2 font-mono text-xs text-fg focus:border-accent/70 focus:outline-none', extra);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (initialData?.id) {
            updateHost(initialData.id, formData);
        } else {
            addHost({
                id: crypto.randomUUID(),
                ...formData,
            } as Host);
        }
        onClose();
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-4">
                <Field label="Name">
                    <Input
                        type="text"
                        value={formData.label}
                        onChange={(e) => setFormData({ ...formData, label: e.target.value })}
                        placeholder="Production server"
                        required
                    />
                </Field>

                <div className="grid grid-cols-[1fr_96px] gap-4">
                    <Field label="Address">
                        <Input
                            type="text"
                            value={formData.address}
                            onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                            className="font-mono"
                            placeholder="192.168.1.1"
                            spellCheck={false}
                            required
                        />
                    </Field>
                    <Field label="Port">
                        <Input
                            type="number"
                            value={formData.port}
                            onChange={(e) => setFormData({ ...formData, port: parseInt(e.target.value) })}
                            className="font-mono"
                            placeholder="22"
                        />
                    </Field>
                </div>

                <div className="grid grid-cols-2 gap-4">
                    <Field label="Username">
                        <Input
                            type="text"
                            value={formData.username}
                            onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                            placeholder="root"
                            spellCheck={false}
                        />
                    </Field>
                    <Field label="Identity">
                        <Select
                            aria-label="Identity"
                            value={formData.identityId || ''}
                            onChange={(v) => setFormData({ ...formData, identityId: v })}
                            options={[
                                { value: '', label: 'None' },
                                ...identities.map((id: any) => ({ value: id.id, label: id.label, hint: id.type === 'key' ? 'Key' : id.type === 'agent' ? 'Agent' : 'Password' })),
                            ]}
                        />
                    </Field>
                </div>

                <div className="grid grid-cols-2 gap-4">
                    <Field label="Group">
                        <Select
                            aria-label="Group"
                            value={formData.groupId || ''}
                            onChange={(v) => setFormData({ ...formData, groupId: v })}
                            options={[{ value: '', label: 'No group' }, ...groups.map((g: any) => ({ value: g.id, label: g.name }))]}
                        />
                    </Field>
                    <Field label="Default path" hint="Optional. Opened first in SFTP.">
                        <Input
                            type="text"
                            value={formData.defaultPath || ''}
                            onChange={(e) => setFormData({ ...formData, defaultPath: e.target.value })}
                            className="font-mono"
                            placeholder="/var/www/html"
                            spellCheck={false}
                        />
                    </Field>
                </div>
            </div>

            <div className="border-t border-line pt-5 space-y-4">
                <div>
                    <h4 className="text-[14px] font-semibold text-fg">Network and tunneling</h4>
                    <p className="text-xs text-subtle mt-0.5">Reach this host through another one, or forward ports over the connection.</p>
                </div>

                <Field label="Jump host">
                    <Select
                        aria-label="Jump host"
                        value={formData.jumpHostId || ''}
                        onChange={(v) => setFormData({ ...formData, jumpHostId: v })}
                        options={[
                            { value: '', label: 'None (direct connection)' },
                            ...hosts.filter((h: any) => h.id !== initialData?.id).map((h: any) => ({ value: h.id, label: h.label, hint: h.address })),
                        ]}
                    />
                </Field>

                <div>
                    <div className="flex items-center justify-between mb-1">
                        <span className="text-[13px] font-medium text-fg/85">Port forwards</span>
                        <div className="flex gap-1">
                            {(
                                [
                                    ['local', 'Local', { type: 'local', srcPort: 8080, dstHost: 'localhost', dstPort: 80 }],
                                    ['remote', 'Remote', { type: 'remote', srcPort: 9000, dstHost: 'localhost', dstPort: 3000 }],
                                    ['dynamic', 'SOCKS', { type: 'dynamic', srcPort: 1080 }],
                                ] as const
                            ).map(([key, label, preset]) => (
                                <Button key={key} size="sm" variant="ghost" onClick={() => setTunnels([...(formData.tunnels || []), { ...preset }])}>
                                    <Plus size={14} /> {label}
                                </Button>
                            ))}
                        </div>
                    </div>

                    {formData.tunnels && formData.tunnels.length > 0 ? (
                        <div className="rounded-lg border border-line divide-y divide-line bg-field">
                            {formData.tunnels.map((t, idx) => (
                                <div key={idx} className="px-3 py-2.5 space-y-1.5">
                                    <div className="flex items-center gap-2">
                                        <span className="w-16 shrink-0 rounded-md py-0.5 bg-raised text-muted text-xs text-center">
                                            {t.type === 'dynamic' ? 'SOCKS' : t.type === 'local' ? 'Local' : 'Remote'}
                                        </span>
                                        <input
                                            aria-label={t.type === 'remote' ? 'Server port' : 'Port on this computer'}
                                            value={t.srcPort || ''}
                                            onChange={(e) => updateTunnel(idx, { srcPort: parseInt(e.target.value) || 0 })}
                                            className={tunnelInput('w-[72px]')}
                                            inputMode="numeric"
                                        />
                                        {t.type !== 'dynamic' && (
                                            <>
                                                <ArrowRight size={13} className="text-subtle shrink-0" />
                                                <input
                                                    aria-label="Destination host"
                                                    value={t.dstHost || ''}
                                                    onChange={(e) => updateTunnel(idx, { dstHost: e.target.value })}
                                                    className={tunnelInput('flex-1 min-w-0')}
                                                    placeholder="localhost"
                                                    spellCheck={false}
                                                />
                                                <span className="text-subtle text-xs">:</span>
                                                <input
                                                    aria-label="Destination port"
                                                    value={t.dstPort || ''}
                                                    onChange={(e) => updateTunnel(idx, { dstPort: parseInt(e.target.value) || 0 })}
                                                    className={tunnelInput('w-[64px]')}
                                                    inputMode="numeric"
                                                />
                                            </>
                                        )}
                                        <IconButton
                                            label="Remove port forward"
                                            size="sm"
                                            className="ml-auto hover:text-danger"
                                            onClick={() => setTunnels((formData.tunnels || []).filter((_, i) => i !== idx))}
                                        >
                                            <X size={14} />
                                        </IconButton>
                                    </div>
                                    <p className="text-xs text-subtle pl-[72px]">{describeTunnel(t)}</p>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="h-11 flex items-center justify-center rounded-lg border border-dashed border-line-strong text-xs text-subtle">
                            No port forwards
                        </div>
                    )}
                </div>
            </div>

            <div className="border-t border-line pt-5 space-y-4">
                <div>
                    <h4 className="text-[14px] font-semibold text-fg">Session</h4>
                    <p className="text-xs text-subtle mt-0.5">What happens when a terminal opens on this host.</p>
                </div>

                <div className="flex items-start justify-between gap-6">
                    <div>
                        <div className="text-[13px] font-medium text-fg/85">Forward SSH agent</div>
                        <div className="text-xs text-subtle mt-0.5">Lets commands on the server (git, ssh to another host) use your local keys. Only enable for servers you trust.</div>
                    </div>
                    <Toggle label="Forward SSH agent" checked={!!formData.agentForward} onChange={(v) => setFormData({ ...formData, agentForward: v })} />
                </div>

                <Field label="Startup command" hint="Typed into the shell right after login.">
                    <Input
                        value={formData.startupCommand || ''}
                        onChange={(e) => setFormData({ ...formData, startupCommand: e.target.value })}
                        className="font-mono"
                        placeholder="cd /var/www && tmux attach || tmux"
                        spellCheck={false}
                    />
                </Field>

                <div>
                    <div className="flex items-center justify-between mb-1">
                        <span className="text-[13px] font-medium text-fg/85">Environment variables</span>
                        <Button size="sm" variant="ghost" onClick={() => setFormData({ ...formData, env: [...(formData.env || []), { key: '', value: '' }] })}>
                            <Plus size={14} /> Variable
                        </Button>
                    </div>
                    {formData.env && formData.env.length > 0 && (
                        <div className="space-y-1.5">
                            {formData.env.map((v, idx) => (
                                <div key={idx} className="flex items-center gap-2">
                                    <input
                                        aria-label="Variable name"
                                        value={v.key}
                                        onChange={(e) => updateEnv(idx, { key: e.target.value })}
                                        className={tunnelInput('w-40 h-8')}
                                        placeholder="NAME"
                                        spellCheck={false}
                                    />
                                    <span className="text-subtle text-xs">=</span>
                                    <input
                                        aria-label="Variable value"
                                        value={v.value}
                                        onChange={(e) => updateEnv(idx, { value: e.target.value })}
                                        className={tunnelInput('flex-1 min-w-0 h-8')}
                                        placeholder="value"
                                        spellCheck={false}
                                    />
                                    <IconButton label="Remove variable" size="sm" className="hover:text-danger" onClick={() => setFormData({ ...formData, env: (formData.env || []).filter((_, i) => i !== idx) })}>
                                        <X size={14} />
                                    </IconButton>
                                </div>
                            ))}
                            <p className="text-xs text-subtle">The server only applies variables it allows (AcceptEnv in sshd_config). LANG and LC_* usually work.</p>
                        </div>
                    )}
                </div>

                <div>
                    <span className="block text-[13px] font-medium text-fg/85 mb-1.5">Colour tag</span>
                    <div className="flex items-center gap-2" role="radiogroup" aria-label="Colour tag">
                        <button
                            type="button"
                            role="radio"
                            aria-checked={!formData.color}
                            aria-label="No colour"
                            onClick={() => setFormData({ ...formData, color: undefined })}
                            className={cn('w-7 h-7 rounded-full border border-line-strong flex items-center justify-center text-subtle', !formData.color && 'ring-2 ring-fg/60 ring-offset-2 ring-offset-overlay')}
                        >
                            <X size={12} />
                        </button>
                        {HOST_COLORS.map((c) => (
                            <button
                                key={c}
                                type="button"
                                role="radio"
                                aria-checked={formData.color === c}
                                aria-label={c}
                                title={c}
                                onClick={() => setFormData({ ...formData, color: c })}
                                className={cn('w-7 h-7 rounded-full flex items-center justify-center text-white', hostColorClass[c].dot, formData.color === c && 'ring-2 ring-fg/60 ring-offset-2 ring-offset-overlay')}
                            >
                                {formData.color === c && <Check size={13} />}
                            </button>
                        ))}
                    </div>
                    <p className="text-xs text-subtle mt-1.5">Shown on the host card and the session tab, so production stands out.</p>
                </div>
            </div>

            <div className="border-t border-line pt-5 space-y-4">
                <div>
                    <h4 className="text-[14px] font-semibold text-fg">AI and agents</h4>
                    <p className="text-xs text-subtle mt-0.5">What AI features and connected agents may do with this host. Saved passwords and keys are never sent either way.</p>
                </div>

                <div className="flex items-start justify-between gap-6">
                    <div>
                        <div className="text-[13px] font-medium text-fg/85">Production</div>
                        <div className="text-xs text-subtle mt-0.5">Nothing from this host goes to AI, and agents can’t use it, unless you choose otherwise below. Hosts in a group named “prod” or “production” count too.</div>
                    </div>
                    <Toggle label="Production" checked={!!formData.production} onChange={(v) => setFormData({ ...formData, production: v })} />
                </div>

                <div className="grid grid-cols-2 gap-4">
                    <Field label="Send output and files to AI">
                        <Select
                            aria-label="Send output and files to AI"
                            value={formData.aiPolicy || ''}
                            onChange={(v) => setFormData({ ...formData, aiPolicy: (v || undefined) as Host['aiPolicy'] })}
                            options={[
                                { value: '', label: formData.production ? 'Default (never)' : 'Default (allowed)' },
                                { value: 'allow', label: 'Allowed' },
                                { value: 'local', label: 'Only to a model on this computer' },
                                { value: 'never', label: 'Never' },
                            ]}
                        />
                    </Field>
                    <Field label="Agent login" hint="Used instead of the identity above when an agent connects. Pick a low-privilege account.">
                        <Select
                            aria-label="Agent login"
                            value={formData.agentIdentityId || ''}
                            onChange={(v) => setFormData({ ...formData, agentIdentityId: v || undefined })}
                            options={[
                                { value: '', label: 'Same as above' },
                                ...identities.map((id: any) => ({ value: id.id, label: id.label, hint: id.type === 'key' ? 'Key' : id.type === 'agent' ? 'Agent' : 'Password' })),
                            ]}
                        />
                    </Field>
                </div>
            </div>

            <div className="sticky -bottom-6 z-10 flex justify-end gap-2 -mx-6 -mb-6 mt-6 px-6 py-4 border-t border-line bg-[color-mix(in_srgb,var(--surface)_50%,var(--overlay))] rounded-b-2xl">
                <Button variant="ghost" onClick={onClose}>
                    Cancel
                </Button>
                <Button variant="primary" type="submit">
                    {initialData ? 'Save host' : 'Add host'}
                </Button>
            </div>
        </form>
    );
}
