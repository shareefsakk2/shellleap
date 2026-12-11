'use client';

import React, { useEffect, useState } from 'react';
import { Bot, Check, Copy, OctagonX, TriangleAlert } from 'lucide-react';
import { Button, ConfirmDialog, Dialog, Select, Toggle, inputClass, cn } from '../ui';
import { AgentHost, AgentInfo, AgentTier, PairResult, subscribeAgents, useAgents } from '@/lib/agents';
import { PasswordDialog } from './AiSettings';

type RowC = React.FC<{ label: string; description?: string; children: React.ReactNode }>;
type SectionC = React.FC<{ title: string; description?: string; children: React.ReactNode }>;

const TIER_OPTIONS = [
    { value: '-1', label: 'Hidden' },
    { value: '0', label: 'Listed' },
    { value: '1', label: 'Read' },
    { value: '2', label: 'Change' },
    { value: '3', label: 'Destructive' },
];

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

type Approval = 'every' | 'destructive' | 'never';
const STRICT: Record<Approval, number> = { every: 2, destructive: 1, never: 0 };
const APPROVAL_OPTIONS = [
    { value: 'every', label: 'Every change' },
    { value: 'destructive', label: 'Destructive only' },
    { value: 'never', label: 'None (full auto)' },
];
const APPROVAL_WARNING: Record<Approval, string> = {
    every: '',
    destructive: 'It will make the changes its access level allows without asking you; destructive ones still ask.',
    never: 'It will make every change its access level allows without asking you, destructive ones included.',
};

type PasswordAsk = { title: string; message: string; confirmLabel: string; run: (password: string) => Promise<unknown> };

export function AgentSettings({ Row, Section }: { Row: RowC; Section: SectionC }) {
    const status = useAgents((s) => s.status);
    const act = useAgents((s) => s.act);
    const [error, setError] = useState('');
    const [password, setPassword] = useState<PasswordAsk | null>(null);
    const [pairOpen, setPairOpen] = useState(false);
    const [paired, setPaired] = useState<PairResult | null>(null);
    const [removing, setRemoving] = useState<AgentInfo | null>(null);

    useEffect(() => {
        subscribeAgents();
        useAgents.getState().refresh();
    }, []);

    if (!status || status.locked) return null;

    const run = async (fn: () => Promise<unknown>) => {
        setError('');
        try {
            await fn();
        } catch (e) {
            setError((e as Error).message);
        }
    };

    const live = status.agents?.filter((a) => !a.revokedAt) ?? [];
    const revoked = status.agents?.filter((a) => a.revokedAt) ?? [];

    return (
        <>
            <Section
                title="Agents"
                description="Let coding agents such as Claude Code use your saved servers through ShellLeap. Each agent starts with read-only access; you choose per agent and per host whether it may change things, and every change asks you first unless you choose otherwise for that agent. Agents never get passwords or keys, and every call is in the activity log."
            >
                <Row label="Allow agents" description="Off until you turn it on. Turning it on asks for your master password.">
                    <Toggle
                        label="Allow agents"
                        checked={!!status.enabled}
                        onChange={(c) =>
                            c
                                ? setPassword({
                                      title: 'Allow agents?',
                                      message: 'Paired agents will be able to list your saved hosts and, once you allow it per host, read from them. Enter your master password to confirm.',
                                      confirmLabel: 'Allow agents',
                                      run: (pw) => act('agents-enable', { on: true, password: pw }),
                                  })
                                : run(() => act('agents-enable', { on: false }))
                        }
                    />
                </Row>
                {status.enabled && status.paused && (
                    <div className="mx-5 my-3 flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-[13px]">
                        <OctagonX size={15} className="shrink-0 text-warning" />
                        <span className="flex-1">Agent access is stopped. Paired agents are refused until you resume.</span>
                        <Button size="sm" onClick={() => run(() => act('agents-resume'))}>
                            Resume
                        </Button>
                    </div>
                )}
                {status.enabled && (
                    <Row label="Pair an agent" description="Makes a token for one agent and shows the setup to paste into it. The token is shown once.">
                        <Button size="sm" onClick={() => setPairOpen(true)}>
                            Pair an agent…
                        </Button>
                    </Row>
                )}
                {status.enabled && !status.paused && (status.connected?.length ?? 0) > 0 && (
                    <Row label="Stop all" description="Disconnects every agent and refuses new connections until you resume.">
                        <Button size="sm" variant="danger" onClick={() => run(() => act('agents-stop-all'))}>
                            Stop all agents
                        </Button>
                    </Row>
                )}
                {error && <p className="px-5 py-3 text-[13px] text-danger">{error}</p>}
            </Section>

            {status.enabled &&
                live.map((a) => (
                    <AgentCard
                        key={a.id}
                        agent={a}
                        hosts={status.hosts ?? []}
                        connected={status.connected?.filter((c) => c.agentId === a.id).length ?? 0}
                        onError={setError}
                        askPassword={setPassword}
                        onRemove={() => setRemoving(a)}
                    />
                ))}

            {status.enabled && revoked.length > 0 && (
                <Section title="Revoked agents" description="Their tokens no longer work. Remove them to clear the list.">
                    {revoked.map((a) => (
                        <Row key={a.id} label={a.name} description={`Revoked ${when(a.revokedAt)}`}>
                            <Button size="sm" variant="ghost" onClick={() => run(() => act('agents-remove', { id: a.id }))}>
                                Remove
                            </Button>
                        </Row>
                    ))}
                </Section>
            )}

            <PasswordDialog
                open={!!password}
                title={password?.title}
                message={password?.message}
                confirmLabel={password?.confirmLabel}
                onClose={() => setPassword(null)}
                onSubmit={async (pw) => {
                    await password!.run(pw);
                    setPassword(null);
                }}
            />
            <PairDialog
                open={pairOpen}
                onClose={() => setPairOpen(false)}
                onPaired={(r) => {
                    setPairOpen(false);
                    setPaired(r);
                }}
            />
            <TokenDialog result={paired} onClose={() => setPaired(null)} />
            <ConfirmDialog
                open={!!removing}
                title="Revoke this agent?"
                message={`“${removing?.name}” is disconnected now and its token stops working. To use it again you pair it again.`}
                confirmLabel="Revoke"
                danger
                onCancel={() => setRemoving(null)}
                onConfirm={() => {
                    const a = removing!;
                    setRemoving(null);
                    run(() => act('agents-revoke', { id: a.id }));
                }}
            />
        </>
    );
}

function AgentCard({
    agent,
    hosts,
    connected,
    onError,
    askPassword,
    onRemove,
}: {
    agent: AgentInfo;
    hosts: AgentHost[];
    connected: number;
    onError: (s: string) => void;
    askPassword: (p: PasswordAsk) => void;
    onRemove: () => void;
}) {
    const act = useAgents((s) => s.act);
    const run = async (fn: () => Promise<unknown>) => {
        onError('');
        try {
            await fn();
        } catch (e) {
            const m = (e as Error).message;
            if (m !== 'Not changed.') onError(m);
        }
    };

    const setTier = (h: AgentHost, tier: AgentTier) => {
        const g = agent.grants[h.id];
        if (h.production && tier >= 0 && !g?.productionAllowed) {
            askPassword({
                title: `Let ${agent.name} use ${h.label}?`,
                message: `${h.label} is a production host. Agents can’t see production hosts unless you allow it here. Enter your master password to confirm.`,
                confirmLabel: 'Allow',
                run: (pw) => act('agents-set-grant', { agentId: agent.id, hostId: h.id, tier, productionAllowed: true, password: pw }),
            });
            return;
        }
        run(() => act('agents-set-grant', { agentId: agent.id, hostId: h.id, tier, productionAllowed: h.production ? tier >= 0 : undefined }));
    };

    return (
        <section className="rounded-xl border border-line bg-surface">
            <header className="flex items-center gap-3 px-5 py-4 border-b border-line">
                <Bot size={16} className="text-muted shrink-0" />
                <div className="flex-1 min-w-0">
                    <h3 className="text-[15px] font-medium text-fg truncate">{agent.name}</h3>
                    <p className="text-[12px] text-muted">
                        Token <span className="font-mono">{agent.hint}…</span> · paired {when(agent.createdAt)} · last used {when(agent.lastUsedAt)}
                    </p>
                </div>
                {connected > 0 && <span className="rounded-full bg-success/10 px-2.5 py-0.5 text-[12px] text-success">Connected</span>}
                <Button size="sm" variant="ghost" onClick={onRemove}>
                    Revoke
                </Button>
            </header>
            <div className="flex items-center gap-4 px-5 py-3 border-b border-line text-[13px]">
                <span className="flex-1 text-muted">Changes that ask you first</span>
                <Select
                    size="sm"
                    aria-label={`${agent.name} change approval`}
                    className="w-44"
                    value={agent.approval ?? 'every'}
                    options={APPROVAL_OPTIONS}
                    onChange={(v) => {
                        const mode = v as Approval;
                        if (STRICT[mode] >= STRICT[agent.approval ?? 'every']) return run(() => act('agents-set-approval', { agentId: agent.id, mode }));
                        askPassword({
                            title: mode === 'never' ? `Let ${agent.name} work in full auto?` : `Ask only before ${agent.name}’s destructive changes?`,
                            message: APPROVAL_WARNING[mode] + ' Enter your master password to confirm.',
                            confirmLabel: mode === 'never' ? 'Full auto' : 'Confirm',
                            run: (pw) => act('agents-set-approval', { agentId: agent.id, mode, password: pw }),
                        });
                    }}
                />
            </div>
            <div className="flex items-center gap-4 px-5 py-3 border-b border-line text-[13px]">
                <span className="flex-1 text-muted">Hosts you add later</span>
                <Select
                    size="sm"
                    aria-label="Hosts you add later"
                    className="w-32"
                    value={String(agent.defaultTier)}
                    options={TIER_OPTIONS.slice(0, 2)}
                    onChange={(v) => run(() => act('agents-set-default', { agentId: agent.id, tier: Number(v) }))}
                />
            </div>
            {hosts.length === 0 ? (
                <p className="px-5 py-4 text-[13px] text-muted">No saved hosts yet.</p>
            ) : (
                <table className="w-full text-[13px]">
                    <thead>
                        <tr className="text-left text-muted">
                            <th className="px-5 py-2 font-normal">Host</th>
                            <th className="px-5 py-2 font-normal w-40">Access</th>
                        </tr>
                    </thead>
                    <tbody>
                        {hosts.map((h) => {
                            const g = agent.grants[h.id];
                            const shown = (g?.tier ?? g?.effective ?? -1) as AgentTier;
                            const note =
                                h.production && !g?.productionAllowed
                                    ? 'Production: hidden unless you allow it'
                                    : shown >= 1 && g.effective < 1
                                      ? h.policy === 'never'
                                          ? 'Read is off: this host never sends data to AI'
                                          : 'Read is off: this host only sends data to local models'
                                      : g?.approvedAt && g.effective >= 1
                                        ? `${g.effective >= 3 ? 'Destructive changes' : g.effective === 2 ? 'Changes (each one asked)' : 'Read'} allowed ${when(g.approvedAt)}`
                                        : g?.tier === 0
                                          ? 'Listed only: reads are refused'
                                          : g?.effective === 0
                                            ? 'Asks you before the first read'
                                          : undefined;
                            return (
                                <tr key={h.id} className="border-t border-line">
                                    <td className="px-5 py-2.5">
                                        <div className="flex items-center gap-2">
                                            <span className="text-fg">{h.label}</span>
                                            {h.production && <span className="rounded bg-danger/10 px-1.5 text-[11px] text-danger">production</span>}
                                        </div>
                                        <div className={cn('text-[12px]', note?.startsWith('Read is off') ? 'text-warning' : 'text-muted')}>{note ?? h.address}</div>
                                    </td>
                                    <td className="px-5 py-2.5">
                                        <Select
                                            size="sm"
                                            aria-label={`${agent.name} access to ${h.label}`}
                                            value={String(h.production && !g?.productionAllowed ? -1 : shown)}
                                            options={TIER_OPTIONS}
                                            onChange={(v) => setTier(h, Number(v) as AgentTier)}
                                        />
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            )}
        </section>
    );
}

function PairDialog({ open, onClose, onPaired }: { open: boolean; onClose: () => void; onPaired: (r: PairResult) => void }) {
    const act = useAgents((s) => s.act);
    const [name, setName] = useState('');
    const [approval, setApproval] = useState<Approval>('every');
    const [pw, setPw] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (open) {
            setName('');
            setApproval('every');
            setPw('');
            setErr('');
        }
    }, [open]);
    const go = async () => {
        setBusy(true);
        setErr('');
        try {
            onPaired(await act<PairResult>('agents-pair', { name, password: pw, approval }));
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
            title="Pair an agent"
            footer={
                <>
                    <Button variant="ghost" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button variant="primary" disabled={!name.trim() || !pw || busy} onClick={go}>
                        Pair
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-1.5 text-[13px] text-muted">
                    Name
                    <input autoFocus className={inputClass} placeholder="Claude Code on this laptop" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
                </label>
                <div className="flex flex-col gap-1.5 text-[13px] text-muted">
                    Changes that ask you first
                    <Select aria-label="Changes that ask you first" value={approval} options={APPROVAL_OPTIONS} onChange={(v) => setApproval(v as Approval)} />
                    {approval !== 'every' && <span className="text-[12px] text-warning">{APPROVAL_WARNING[approval]}</span>}
                </div>
                <label className="flex flex-col gap-1.5 text-[13px] text-muted">
                    Master password
                    <input type="password" className={inputClass} value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && pw && go()} />
                </label>
                <p className="text-[13px] text-muted">The agent starts with your hosts listed but nothing readable. It asks you before reading from each server the first time.</p>
                {err && <p className="text-[13px] text-danger">{err}</p>}
            </div>
        </Dialog>
    );
}

function CopyBlock({ label, text }: { label: string; text: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[13px] text-muted">
                {label}
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                        navigator.clipboard.writeText(text);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                    }}
                >
                    {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy'}
                </Button>
            </div>
            <pre className="max-h-40 overflow-auto rounded-lg bg-field border border-line-strong p-3 font-mono text-[12px] text-fg whitespace-pre-wrap break-all select-text">{text}</pre>
        </div>
    );
}

function TokenDialog({ result, onClose }: { result: PairResult | null; onClose: () => void }) {
    return (
        <Dialog
            open={!!result}
            onClose={onClose}
            width={620}
            title="Set up the agent"
            footer={
                <Button variant="primary" onClick={onClose}>
                    Done
                </Button>
            }
        >
            {result && (
                <div className="flex flex-col gap-4">
                    <p className="flex gap-2 text-[13px] text-muted">
                        <TriangleAlert size={14} className="shrink-0 mt-0.5 text-warning" />
                        This is the only time the token is shown. Anyone with it can use what you allow this agent, while ShellLeap is open and unlocked. If it leaks, revoke the agent.
                    </p>
                    <CopyBlock label="Claude Code: run this in a terminal" text={result.setup.claude} />
                    <CopyBlock label="Other MCP clients: add this to their config" text={result.setup.json} />
                </div>
            )}
        </Dialog>
    );
}
