'use client';

import { useState } from 'react';
import { Check } from 'lucide-react';
import { useHostStore } from '@/stores/hostStore';
import { Snippet, useSnippetStore } from '@/stores/snippetStore';
import { Button, Dialog, Field, Input, Toggle, cn, inputClass } from './ui';

interface SnippetFormProps {
    open: boolean;
    onClose: () => void;
    /** Snippet to edit; omit to create a new one. */
    initialData?: Snippet | null;
    /** Called with the saved snippet. */
    onSaved?: (snippet: Snippet) => void;
}

const FORM_ID = 'snippet-form';

/** Create / edit dialog for a command snippet. */
export function SnippetForm({ open, onClose, initialData, onSaved }: SnippetFormProps) {
    return (
        <Dialog
            open={open}
            onClose={onClose}
            title={initialData ? 'Edit snippet' : 'New snippet'}
            width={520}
            footer={
                <>
                    <Button variant="ghost" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button variant="primary" type="submit" form={FORM_ID}>
                        {initialData ? 'Save' : 'Create snippet'}
                    </Button>
                </>
            }
        >
            {open && <SnippetFields key={initialData?.id || 'new'} initialData={initialData} onClose={onClose} onSaved={onSaved} />}
        </Dialog>
    );
}

function SnippetFields({ initialData, onClose, onSaved }: Omit<SnippetFormProps, 'open'>) {
    const hosts = useHostStore((s) => s.hosts);
    const add = useSnippetStore((s) => s.add);
    const update = useSnippetStore((s) => s.update);

    const [name, setName] = useState(initialData?.name || '');
    const [command, setCommand] = useState(initialData?.command || '');
    const [runImmediately, setRunImmediately] = useState(initialData?.runImmediately ?? true);
    // Drop references to hosts that no longer exist
    const [hostIds, setHostIds] = useState<string[]>((initialData?.hostIds || []).filter((id) => hosts.some((h) => h.id === id)));
    const [scope, setScope] = useState<'all' | 'some'>(hostIds.length ? 'some' : 'all');
    const [error, setError] = useState('');

    const toggleHost = (id: string) => setHostIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim()) return setError('Give the snippet a name.');
        if (!command.trim()) return setError('Enter the command to send.');
        if (scope === 'some' && hostIds.length === 0) return setError('Pick at least one host, or choose all hosts.');
        const data = {
            name: name.trim(),
            command: command.replace(/\s+$/, ''),
            runImmediately,
            hostIds: scope === 'some' ? hostIds : [],
        };
        if (initialData) {
            update(initialData.id, data);
            onSaved?.({ ...initialData, ...data });
        } else {
            // Not `onSaved?.(add(data))`: an optional call skips its arguments when onSaved is missing
            const created = add(data);
            onSaved?.(created);
        }
        onClose();
    };

    const lines = command.replace(/\s+$/, '').split('\n').length;

    return (
        <form id={FORM_ID} onSubmit={handleSubmit} className="space-y-4">
            <Field label="Name">
                <Input
                    value={name}
                    onChange={(e) => {
                        setName(e.target.value);
                        setError('');
                    }}
                    placeholder="Tail nginx errors"
                />
            </Field>

            <Field label="Command" hint={lines > 1 ? `${lines} lines, each sent followed by Enter.` : 'Several lines are sent one after another.'}>
                <textarea
                    value={command}
                    onChange={(e) => {
                        setCommand(e.target.value);
                        setError('');
                    }}
                    placeholder="sudo tail -f /var/log/nginx/error.log"
                    spellCheck={false}
                    rows={5}
                    className={cn(inputClass, 'h-auto min-h-[104px] py-2 font-mono text-[13px] leading-relaxed resize-y')}
                />
            </Field>

            <div>
                <span className="block text-[13px] font-medium text-fg/85 mb-1.5">Available on</span>
                <div role="radiogroup" aria-label="Available on" className="inline-flex p-0.5 rounded-lg bg-field border border-line-strong">
                    {(
                        [
                            ['all', 'All hosts'],
                            ['some', 'Selected hosts'],
                        ] as const
                    ).map(([value, label]) => (
                        <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={scope === value}
                            onClick={() => {
                                setScope(value);
                                setError('');
                            }}
                            className={cn(
                                'h-7 px-3 rounded-md text-[13px] transition-colors',
                                scope === value ? 'bg-raised text-fg shadow-sm' : 'text-muted hover:text-fg'
                            )}
                        >
                            {label}
                        </button>
                    ))}
                </div>

                {scope === 'some' &&
                    (hosts.length === 0 ? (
                        <p className="mt-2 text-xs text-subtle">No hosts saved yet. Add hosts first, or keep this snippet available everywhere.</p>
                    ) : (
                        <div className="mt-2 max-h-[180px] overflow-y-auto rounded-lg border border-line bg-field p-1">
                            {hosts.map((h) => {
                                const checked = hostIds.includes(h.id);
                                return (
                                    <button
                                        key={h.id}
                                        type="button"
                                        role="checkbox"
                                        aria-checked={checked}
                                        onClick={() => {
                                            toggleHost(h.id);
                                            setError('');
                                        }}
                                        className="w-full flex items-center gap-2.5 h-8 px-2 rounded-md text-left hover:bg-hover"
                                    >
                                        <span
                                            className={cn(
                                                'w-4 h-4 rounded flex items-center justify-center shrink-0 border',
                                                checked ? 'bg-accent border-accent text-accent-fg' : 'border-line-strong'
                                            )}
                                        >
                                            {checked && <Check size={12} strokeWidth={3} />}
                                        </span>
                                        <span className="flex-1 truncate text-[13px] text-fg">{h.label}</span>
                                        <span className="shrink-0 max-w-[45%] truncate font-mono text-xs text-subtle">
                                            {h.username}@{h.address}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    ))}
            </div>

            <div className="flex items-center justify-between gap-4">
                <div>
                    <div className="text-[13px] font-medium text-fg/85">Run immediately</div>
                    <div className="text-xs text-subtle mt-0.5">Press Enter after pasting. Turn off to review the command first.</div>
                </div>
                <Toggle label="Run immediately" checked={runImmediately} onChange={setRunImmediately} />
            </div>

            {error && <p className="text-xs text-danger">{error}</p>}
        </form>
    );
}
