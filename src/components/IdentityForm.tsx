'use client';

import { useState } from 'react';
import { useIdentityStore, Identity, IdentityType } from '@/stores/identityStore';
import clsx from 'clsx';
import { Lock, KeyRound, Cpu, FolderOpen } from 'lucide-react';
import { Button, Field, Input, inputClass, cn } from './ui';

interface IdentityFormProps {
    onClose: () => void;
    initialData?: Identity;
}

export function IdentityForm({ onClose, initialData }: IdentityFormProps) {
    const addIdentity = useIdentityStore((state: any) => state.addIdentity);
    const updateIdentity = useIdentityStore((state: any) => state.updateIdentity);

    const [formData, setFormData] = useState<Partial<Identity>>(
        initialData || {
            label: '',
            type: 'password',
        }
    );
    // If editing, secret is likely already in initialData.secret due to our previous unsafe store change (which is fine for MVP)
    // We initialize secret state from it.
    const [secret, setSecret] = useState(initialData?.secret || '');
    const [passphrase, setPassphrase] = useState(initialData?.passphrase || '');
    // A key is either pasted text or a path to a key file on this computer
    const looksLikePath = (v: string) => !!v && !v.includes('-----BEGIN') && !v.trimStart().startsWith('PuTTY-User-Key-File');
    const [keySource, setKeySource] = useState<'paste' | 'file'>(looksLikePath(initialData?.secret || '') ? 'file' : 'paste');

    const pickKeyFile = async () => {
        const home = await window.electron.invoke('get-home-dir');
        const path = await window.electron.invoke('pick-path', { kind: 'file', title: 'Choose a private key', defaultPath: `${home}/.ssh` });
        if (path) setSecret(path);
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();

        const type = formData.type as IdentityType;
        const identityData = {
            label: formData.label!,
            type,
            secret: type === 'agent' ? undefined : secret,
            passphrase: type === 'key' && passphrase ? passphrase : undefined,
        };

        if (initialData) {
            updateIdentity(initialData.id, identityData);
        } else {
            addIdentity({
                id: crypto.randomUUID(),
                ...identityData,
            } as Identity);
        }
        onClose();
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-4">
                <div className="space-y-4">
                    <Field label="Name">
                        <Input
                            type="text"
                            value={formData.label}
                            onChange={(e) => setFormData({ ...formData, label: e.target.value })}
                            placeholder="My AWS key"
                            required
                        />
                    </Field>
                    <div>
                        <span className="block text-[13px] font-medium text-fg/85 mb-1.5">Type</span>
                        <div role="radiogroup" aria-label="Type" className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-field border border-line-strong">
                            {([
                                ['password', 'Password', Lock],
                                ['key', 'Private key', KeyRound],
                                ['agent', 'SSH agent', Cpu],
                            ] as const).map(([value, label, Icon]) => {
                                const on = formData.type === value;
                                return (
                                    <button
                                        key={value}
                                        type="button"
                                        role="radio"
                                        aria-checked={on}
                                        onClick={() => setFormData({ ...formData, type: value as IdentityType })}
                                        className={cn(
                                            'h-8 flex items-center justify-center gap-2 rounded-md text-[14px] transition-colors [&>svg]:-translate-y-px',
                                            on ? 'bg-raised text-fg font-medium shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'text-muted hover:text-fg'
                                        )}
                                    >
                                        <Icon size={14} />
                                        {label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {formData.type === 'password' && (
                    <Field label="Password">
                        <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="••••••••" />
                    </Field>
                )}

                {formData.type === 'key' && (
                    <>
                        <div>
                            <div className="flex items-center justify-between mb-1.5">
                                <span className="text-[13px] font-medium text-fg/85">Private key</span>
                                <div role="radiogroup" aria-label="Key source" className="flex gap-0.5 p-0.5 rounded-md bg-field border border-line">
                                    {(['paste', 'file'] as const).map((src) => (
                                        <button
                                            key={src}
                                            type="button"
                                            role="radio"
                                            aria-checked={keySource === src}
                                            onClick={() => {
                                                setKeySource(src);
                                                setSecret('');
                                            }}
                                            className={cn(
                                                'h-6 px-2.5 rounded text-xs transition-colors',
                                                keySource === src ? 'bg-raised text-fg font-medium' : 'text-muted hover:text-fg'
                                            )}
                                        >
                                            {src === 'paste' ? 'Paste key' : 'Key file'}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {keySource === 'paste' ? (
                                <textarea
                                    value={secret}
                                    onChange={(e) => setSecret(e.target.value)}
                                    className={cn(inputClass, 'h-40 py-2.5 font-mono text-xs leading-relaxed resize-none')}
                                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                                    spellCheck={false}
                                    aria-label="Private key"
                                />
                            ) : (
                                <div className="flex gap-2">
                                    <Input
                                        value={secret}
                                        onChange={(e) => setSecret(e.target.value)}
                                        className="font-mono text-[13px]"
                                        placeholder="~/.ssh/id_ed25519"
                                        spellCheck={false}
                                        aria-label="Key file path"
                                    />
                                    <Button onClick={pickKeyFile}>
                                        <FolderOpen size={14} /> Browse
                                    </Button>
                                </div>
                            )}
                            <span className="block text-xs text-subtle mt-1.5">
                                {keySource === 'file'
                                    ? 'The file is read each time you connect, so it stays on disk and out of the app.'
                                    : 'OpenSSH, PEM and PuTTY (.ppk) keys are supported: Ed25519, RSA and ECDSA.'}
                            </span>
                        </div>
                        <Field label="Passphrase" hint="Only if the key is encrypted.">
                            <Input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="Optional" />
                        </Field>
                    </>
                )}

                {formData.type === 'agent' && (
                    <div className="rounded-lg border border-line bg-field px-4 py-3 text-[13px] text-muted leading-relaxed">
                        Logs in with keys held by your running SSH agent (<span className="font-mono">ssh-agent</span>, the Windows OpenSSH
                        agent, or a hardware key). Nothing secret is stored in ShellLeap. Add keys with{' '}
                        <span className="font-mono text-fg">ssh-add</span>.
                    </div>
                )}
            </div>

            <div className="sticky -bottom-6 z-10 flex justify-end gap-2 -mx-6 -mb-6 mt-6 px-6 py-4 border-t border-line bg-[color-mix(in_srgb,var(--surface)_50%,var(--overlay))] rounded-b-2xl">
                <Button variant="ghost" onClick={onClose}>
                    Cancel
                </Button>
                <Button variant="primary" type="submit">
                    {initialData ? 'Save identity' : 'Add identity'}
                </Button>
            </div>
        </form>
    );
}
