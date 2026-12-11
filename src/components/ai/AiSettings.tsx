'use client';

import React, { useEffect, useState } from 'react';
import { Check, Loader2, ShieldCheck } from 'lucide-react';
import { Button, Dialog, Select, Toggle, inputClass, cn } from '../ui';
import { aiCall, AiStatus, ProviderKind, useAi } from '@/lib/ai';
import { ActivityLog } from './ActivityLog';
import { AgentSettings } from './AgentSettings';

const PROVIDERS: { id: ProviderKind; label: string; hint: string }[] = [
    { id: 'anthropic', label: 'Anthropic', hint: 'Claude models through your own Anthropic API key.' },
    { id: 'openai', label: 'OpenAI-compatible', hint: 'OpenAI, OpenRouter, or any server that speaks the OpenAI chat API.' },
    { id: 'local', label: 'On this computer', hint: 'Ollama, LM Studio or llama.cpp. Nothing leaves this computer.' },
];

const URL_PRESETS = [
    { label: 'OpenAI', url: 'https://api.openai.com/v1' },
    { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
];
const DEFAULT_MODEL: Record<ProviderKind, string> = { anthropic: 'claude-opus-5-5', openai: 'gpt-5', local: 'llama3.1' };

export function AiSettings({ Row, Section }: { Row: React.FC<{ label: string; description?: string; children: React.ReactNode }>; Section: React.FC<{ title: string; description?: string; children: React.ReactNode }> }) {
    const status = useAi((s) => s.status);
    const refresh = useAi((s) => s.refresh);
    const configure = useAi((s) => s.configure);
    const setStatus = useAi((s) => s.setStatus);
    const [error, setError] = useState('');
    const [key, setKey] = useState('');
    const [model, setModel] = useState('');
    const [url, setUrl] = useState('');
    const [test, setTest] = useState<{ busy: boolean; text?: string; ok?: boolean }>({ busy: false });
    const [askPassword, setAskPassword] = useState(false);
    const [askFullAuto, setAskFullAuto] = useState(false);
    const [logOpen, setLogOpen] = useState(false);

    useEffect(() => {
        refresh();
    }, [refresh]);

    const provider = status?.provider ?? 'anthropic';
    useEffect(() => {
        setModel(status?.models?.[provider] ?? '');
        setUrl(provider === 'openai' ? status?.openaiUrl ?? '' : provider === 'local' ? status?.localUrl ?? '' : '');
        setKey('');
        setTest({ busy: false });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [provider, status?.unlocked]);

    // The model also saves a moment after typing stops, so leaving the window mid-word
    // can't store half a name
    useEffect(() => {
        if (!status?.unlocked || model === (status.models?.[provider] ?? '')) return;
        const t = setTimeout(() => configure({ models: { ...(status.models || {}), [provider]: model } }).catch((e) => setError((e as Error).message)), 800);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [model]);

    if (!status) return null;
    if (!status.unlocked) return <Section title="AI and agents">{<p className="px-5 py-4 text-[14px] text-muted">Unlock ShellLeap to change these settings.</p>}</Section>;

    const save = async (fn: () => Promise<unknown>) => {
        setError('');
        try {
            await fn();
        } catch (e) {
            setError((e as Error).message);
        }
    };
    const setKeyFor = (kind: ProviderKind, value: string) =>
        save(async () => {
            const r = await aiCall<{ status: AiStatus }>('ai-set-key', { kind, key: value });
            setStatus(r.status);
            setKey('');
        });

    const hasKey = status.hasKey?.[provider];

    return (
        <div className="flex flex-col gap-10">
            <Section
                title="AI and agents"
                description="Off until you turn it on. You bring your own API key or run a model on this computer. Every request is checked for saved passwords, keys and tokens first, and they are replaced before anything is sent."
            >
                <Row label="Use AI" description="Type what you want at a terminal prompt and press Ctrl+I to turn it into a command. Explain output, and work on files in SFTP.">
                    <Toggle label="Use AI" checked={!!status.enabled} onChange={(c) => save(() => configure({ enabled: c }))} />
                </Row>
                <Row label="Provider" description={PROVIDERS.find((p) => p.id === provider)?.hint}>
                    <div className="inline-flex p-1 gap-0.5 rounded-lg bg-field border border-line-strong" role="radiogroup" aria-label="Provider">
                        {PROVIDERS.map((p) => (
                            <button
                                key={p.id}
                                role="radio"
                                aria-checked={provider === p.id}
                                onClick={() => save(() => configure({ provider: p.id }))}
                                className={cn('h-7 px-3 rounded-md text-[13px] transition-colors', provider === p.id ? 'bg-raised text-fg font-medium shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'text-muted hover:text-fg')}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                </Row>
                {provider !== 'anthropic' && (
                    <Row label="Server URL" description={provider === 'local' ? 'Must be this computer (127.0.0.1). Redirects are refused.' : 'The base URL, ending in /v1 for most servers.'}>
                        <div className="flex flex-col items-end gap-1.5">
                            <input
                                className={cn(inputClass, 'w-72 font-mono text-[13px]')}
                                aria-label="Server URL"
                                value={url}
                                onChange={(e) => setUrl(e.target.value)}
                                onBlur={() => save(() => configure(provider === 'openai' ? { openaiUrl: url } : { localUrl: url }))}
                            />
                            {provider === 'openai' && (
                                <div className="flex items-center gap-1 text-[12px] text-muted">
                                    Use
                                    {URL_PRESETS.map((p) => (
                                        <Button
                                            key={p.url}
                                            size="sm"
                                            variant="ghost"
                                            disabled={url === p.url}
                                            onClick={() => {
                                                setUrl(p.url);
                                                save(() => configure({ openaiUrl: p.url }));
                                            }}
                                        >
                                            {p.label}
                                        </Button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </Row>
                )}
                <Row
                    label="API key"
                    description={
                        hasKey
                            ? 'A key is saved, encrypted with your master password. It is never shown again or sent anywhere except this provider.'
                            : provider === 'local'
                              ? 'Most local servers need no key.'
                              : 'Stored encrypted with your master password. The window never sees it again.'
                    }
                >
                    <div className="flex items-center gap-2">
                        {hasKey ? (
                            <>
                                <span className="flex items-center gap-1.5 text-[13px] text-success">
                                    <Check size={13} /> Saved
                                </span>
                                <Button size="sm" variant="ghost" onClick={() => setKeyFor(provider, '')}>
                                    Remove
                                </Button>
                            </>
                        ) : (
                            <>
                                <input
                                    type="password"
                                    autoComplete="off"
                                    spellCheck={false}
                                    className={cn(inputClass, 'w-56 font-mono text-[13px]')}
                                    aria-label="API key"
                                    placeholder={provider === 'anthropic' ? 'sk-ant-…' : 'Paste key'}
                                    value={key}
                                    onChange={(e) => setKey(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && key.trim() && setKeyFor(provider, key)}
                                />
                                <Button size="sm" disabled={!key.trim()} onClick={() => setKeyFor(provider, key)}>
                                    Save
                                </Button>
                            </>
                        )}
                    </div>
                </Row>
                <Row
                    label="Model"
                    description={
                        provider === 'openai' && /openrouter\.ai/.test(url)
                            ? 'An OpenRouter model id, such as anthropic/claude-haiku-5.5 or mistralai/mistral-nemo.'
                            : `Leave empty for ${DEFAULT_MODEL[provider]}.`
                    }
                >
                    <input
                        className={cn(inputClass, 'w-56 font-mono text-[13px]')}
                        aria-label="Model"
                        placeholder={DEFAULT_MODEL[provider]}
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                        onBlur={() => model !== (status.models?.[provider] ?? '') && save(() => configure({ models: { ...(status.models || {}), [provider]: model } }))}
                    />
                </Row>
                <Row label="Test the connection" description={test.text ?? `Sends a two-word message to ${status.destination}.`}>
                    <Button
                        size="sm"
                        disabled={test.busy || !status.configured}
                        onClick={async () => {
                            setTest({ busy: true });
                            try {
                                const r = await aiCall<{ reply: string; model: string }>('ai-test');
                                setTest({ busy: false, ok: true, text: `Answered “${r.reply}” from ${r.model}.` });
                            } catch (e) {
                                setTest({ busy: false, ok: false, text: (e as Error).message });
                            }
                        }}
                    >
                        {test.busy && <Loader2 size={12} className="animate-spin" />} Test
                    </Button>
                </Row>
                {error && <p className="px-5 py-3 text-[13px] text-danger">{error}</p>}
            </Section>

            <Section title="Privacy">
                <Row label="Local models only" description="Refuse every provider that isn’t on this computer. Turning this off asks for your master password.">
                    <Toggle
                        label="Local models only"
                        checked={!!status.localOnly}
                        onChange={(c) =>
                            c
                                ? save(async () => setStatus((await aiCall<{ status: AiStatus }>('ai-set-local-only', { on: true })).status))
                                : setAskPassword(true)
                        }
                    />
                </Row>
                <Row label="Show each request first" description="See exactly what will be sent, and where, and press Send yourself. Off by default; the Activity log records every request either way.">
                    <Toggle label="Show each request first" checked={!!status.preview} onChange={(c) => save(() => configure({ preview: c }))} />
                </Row>
                <Row
                    label="AI task approval"
                    description="Which commands an AI task (Ctrl+I, then Task) waits for you to approve. Dangerous ones delete or overwrite files, change services or users, or hide what they run. Each command’s output goes to your AI provider so it can choose the next step. Full auto asks for your master password."
                >
                    <Select
                        size="sm"
                        aria-label="AI task approval"
                        className="w-48"
                        value={status.taskApproval ?? 'dangerous'}
                        options={[
                            { value: 'every', label: 'Every command' },
                            { value: 'dangerous', label: 'Dangerous only' },
                            { value: 'never', label: 'Full auto' },
                        ]}
                        onChange={(v) =>
                            v === 'never'
                                ? setAskFullAuto(true)
                                : save(async () => setStatus((await aiCall<{ status: AiStatus }>('ai-set-task-approval', { mode: v })).status))
                        }
                    />
                </Row>
                <Row label="Activity log" description="Every model request and agent action, encrypted and chained so edits show up.">
                    <div className="flex gap-2">
                        <Button size="sm" variant="ghost" onClick={() => save(() => aiCall('ai-audit-export'))}>
                            Export…
                        </Button>
                        <Button size="sm" onClick={() => setLogOpen(true)}>
                            View
                        </Button>
                    </div>
                </Row>
            </Section>

            <PasswordDialog
                open={askPassword}
                onClose={() => setAskPassword(false)}
                onSubmit={async (password) => {
                    const r = await aiCall<{ status: AiStatus }>('ai-set-local-only', { on: false, password });
                    setStatus(r.status);
                    setAskPassword(false);
                }}
            />
            <PasswordDialog
                open={askFullAuto}
                onClose={() => setAskFullAuto(false)}
                title="Run AI tasks in full auto?"
                message="AI tasks will run every command without asking, including ones that delete files or restart the server. Enter your master password to confirm."
                confirmLabel="Full auto"
                onSubmit={async (password) => {
                    const r = await aiCall<{ status: AiStatus }>('ai-set-task-approval', { mode: 'never', password });
                    setStatus(r.status);
                    setAskFullAuto(false);
                }}
            />
            <ActivityLog open={logOpen} onClose={() => setLogOpen(false)} />
            <AgentSettings Row={Row} Section={Section} />
        </div>
    );
}

export function PasswordDialog({
    open,
    onClose,
    onSubmit,
    title = 'Allow cloud models?',
    message = 'Requests may then go to the internet. Enter your master password to confirm.',
    confirmLabel = 'Allow',
    children,
}: {
    open: boolean;
    onClose: () => void;
    onSubmit: (pw: string) => Promise<void>;
    title?: string;
    message?: string;
    confirmLabel?: string;
    children?: React.ReactNode;
}) {
    const [pw, setPw] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (open) {
            setPw('');
            setErr('');
        }
    }, [open]);
    const go = async () => {
        setBusy(true);
        setErr('');
        try {
            await onSubmit(pw);
        } catch (e) {
            setErr((e as Error).message);
        } finally {
            setBusy(false);
            setPw('');
        }
    };
    return (
        <Dialog
            open={open}
            onClose={onClose}
            title={title}
            footer={
                <>
                    <Button variant="ghost" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button variant="primary" disabled={!pw || busy} onClick={go}>
                        {confirmLabel}
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-3">
                <p className="flex gap-2 text-[14px] text-muted">
                    <ShieldCheck size={15} className="shrink-0 mt-0.5 text-warning" />
                    {message}
                </p>
                {children}
                <input
                    type="password"
                    autoFocus
                    className={inputClass}
                    aria-label="Master password"
                    value={pw}
                    onChange={(e) => setPw(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && pw && go()}
                />
                {err && <p className="text-[13px] text-danger">{err}</p>}
            </div>
        </Dialog>
    );
}
