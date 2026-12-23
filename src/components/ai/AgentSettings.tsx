'use client';

import React, { useEffect, useState } from 'react';
import { Bot, Check, Copy, OctagonX, TriangleAlert } from 'lucide-react';
import { Button, ConfirmDialog, Dialog, Select, Toggle, inputClass, cn } from '../ui';
import { AccessLevel, AgentHost, AgentInfo, AGENT_LOCAL_ID, PairResult, subscribeAgents, useAgents } from '@/lib/agents';
import { PasswordDialog } from './AiSettings';

type RowC = React.FC<{ label: string; description?: string; children: React.ReactNode }>;
type SectionC = React.FC<{ title: string; description?: string; children: React.ReactNode }>;

const LEVELS: { value: AccessLevel; label: string; about: string }[] = [
    { value: 'unset', label: 'Ask me first', about: 'Listed by name only; you choose when the agent first uses it. Production servers are never offered.' },
    { value: 'off', label: 'Off', about: 'Can’t see this server.' },
    { value: 'read', label: 'Read only', about: 'Reads files, logs and status, and runs only commands on the read-only list.' },
    { value: 'ask', label: 'Ask before changes', about: 'Reads freely. Every change opens a window for you to allow or deny.' },
    { value: 'full', label: 'Full control', about: 'Reads and changes anything without asking, deletes included.' },
];
/** "This computer": the agent's level for your local terminal tabs. Only terminal tools reach them. */
const LOCAL_LEVELS: { value: AccessLevel; label: string; about: string }[] = [
    { value: 'unset', label: 'Ask me first', about: 'The first time the agent reads or types in a local terminal tab, you choose.' },
    { value: 'off', label: 'Off', about: 'Can’t see your local terminal tabs.' },
    { value: 'read', label: 'Read only', about: 'Reads what your local terminal tabs show. Never types in them.' },
    { value: 'ask', label: 'Ask before changes', about: 'Reads freely. Every time it types in a local tab, a window shows you what first.' },
    {
        value: 'full',
        label: 'Full control',
        about: 'Types and runs anything in your local tabs without asking, deletes included. They run as you, with your files and keys, and in whatever a tab is logged into (ssh, sudo).',
    },
];
const LOCAL_HOST: AgentHost = { id: AGENT_LOCAL_ID, label: 'This computer', address: 'localhost', production: false, policy: 'allow' };
const RANK: Record<AccessLevel, number> = { unset: 0, off: 0, read: 1, ask: 2, full: 3 };
const aboutLevel = (l: AccessLevel, h?: AgentHost) => (h?.id === AGENT_LOCAL_ID ? LOCAL_LEVELS : LEVELS).find((x) => x.value === l)!.about;

/** A server whose AI data setting keeps its data on this computer can’t be used by agents. */
const blockedNote = (h: AgentHost) =>
    h.policy === 'allow' ? '' : h.policy === 'never' ? 'This server is set to never send data to AI.' : 'This server only sends data to a model on this computer.';

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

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
                description="Let coding agents such as Claude Code use your saved servers through ShellLeap. For each agent you choose, server by server, what it may do: Off, Read only, Ask before changes, or Full control. ShellLeap doesn’t hand over saved passwords or keys, but a command can print a secret. The activity log records what agents do."
            >
                <Row label="Allow agents" description="Off until you turn it on. Turning it on asks for your master password.">
                    <Toggle
                        label="Allow agents"
                        checked={!!status.enabled}
                        onChange={(c) =>
                            c
                                ? setPassword({
                                      title: 'Allow agents?',
                                      message: 'You can then pair agents and choose what each one may do on each server. Every server starts Off. Enter your master password to confirm.',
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

    const setLevel = (h: AgentHost, level: AccessLevel) => {
        const cur = agent.access[h.id] ?? 'unset';
        if (level === cur) return;
        const go = (password?: string) => act('agents-set-grant', { agentId: agent.id, hostId: h.id, level, password });
        if (RANK[level] > RANK[cur] && (h.production || level === 'full')) {
            const name = LEVELS.find((x) => x.value === level)!.label;
            askPassword({
                title: `${name} for ${agent.name} on ${h.label}?`,
                message: `${h.production ? `${h.label} is a production server. ` : ''}${aboutLevel(level, h)} Enter your master password to confirm.`,
                confirmLabel: name,
                run: (pw) => go(pw),
            });
            return;
        }
        run(() => go());
    };

    return (
        <section className="rounded-xl border border-line bg-surface">
            <header className="flex items-center gap-3 px-5 py-4 border-b border-line">
                <Bot size={16} className="text-muted shrink-0" />
                <div className="flex-1 min-w-0">
                    <h3 className="text-[15px] font-medium text-fg truncate">{agent.name}</h3>
                    <p className="text-[12px] text-muted">
                        Token <span className="font-mono">{agent.hint}…</span>
                    </p>
                </div>
                {connected > 0 && <span className="rounded-full bg-success/10 px-2.5 py-0.5 text-[12px] text-success">Connected</span>}
                <Button size="sm" variant="ghost" onClick={onRemove}>
                    Revoke
                </Button>
            </header>
            <ServerLevels hosts={[LOCAL_HOST]} levels={agent.access} label={agent.name} onChange={setLevel} choices={LOCAL_LEVELS} column="Local terminal tabs" />
            {hosts.length === 0 ? (
                <p className="px-5 py-4 text-[13px] text-muted border-t border-line">No saved servers yet.</p>
            ) : (
                <div className="border-t border-line">
                    <ServerLevels hosts={hosts} levels={agent.access} label={agent.name} onChange={setLevel} />
                </div>
            )}
        </section>
    );
}

/** One row per server: its name, what the chosen level means, and the level picker. */
type LevelChoice = { value: string; label: string; about: string };

function ServerLevels({
    hosts,
    levels,
    label,
    onChange,
    choices = LEVELS,
    fallback = 'unset',
    heading = 'What it may do',
    column = 'Server',
    blocks = true,
}: {
    hosts: AgentHost[];
    levels: Record<string, string>;
    label: string;
    onChange: (h: AgentHost, l: AccessLevel) => void;
    choices?: LevelChoice[];
    fallback?: string;
    heading?: string;
    column?: string;
    /** Servers that never send data to cloud AI can't be chosen. */
    blocks?: boolean;
}) {
    const options = choices.map(({ value, label }) => ({ value, label }));
    return (
        <table className="w-full text-[13px]">
            <thead>
                <tr className="text-left text-muted">
                    <th className="px-5 py-2 font-normal">{column}</th>
                    <th className="px-5 py-2 font-normal w-52">{heading}</th>
                </tr>
            </thead>
            <tbody>
                {hosts.map((h) => {
                    const level = levels[h.id] ?? fallback;
                    const blocked = blocks ? blockedNote(h) : '';
                    return (
                        <tr key={h.id} className="border-t border-line">
                            <td className="px-5 py-2.5">
                                <div className="flex items-center gap-2">
                                    <span className="text-fg">{h.label}</span>
                                    {h.production && <span className="rounded bg-danger/10 px-1.5 text-[11px] text-danger">production</span>}
                                </div>
                                <div className={cn('text-[12px]', blocked ? 'text-warning' : level === 'full' ? 'text-danger' : 'text-muted')}>{blocked || choices.find((c) => c.value === level)?.about}</div>
                            </td>
                            <td className="px-5 py-2.5">
                                <Select
                                    size="sm"
                                    aria-label={`${label} on ${h.label}`}
                                    value={level}
                                    disabled={!!blocked}
                                    options={options}
                                    onChange={(v) => onChange(h, v as AccessLevel)}
                                />
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}

function PairDialog({ open, onClose, onPaired }: { open: boolean; onClose: () => void; onPaired: (r: PairResult) => void }) {
    const act = useAgents((s) => s.act);
    const hosts = useAgents((s) => s.status?.hosts ?? []);
    const [name, setName] = useState('');
    const [access, setAccess] = useState<Record<string, AccessLevel>>({});
    const [pw, setPw] = useState('');
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (open) {
            setName('');
            setAccess({});
            setPw('');
            setErr('');
        }
    }, [open]);
    const go = async () => {
        setBusy(true);
        setErr('');
        try {
            onPaired(await act<PairResult>('agents-pair', { name, password: pw, access }));
        } catch (e) {
            const m = (e as Error).message;
            if (m !== 'Not changed.') setErr(m);
        } finally {
            setBusy(false);
            setPw('');
        }
    };
    return (
        <Dialog
            open={open}
            onClose={onClose}
            width={620}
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
            <div className="flex flex-col gap-4">
                <label className="flex flex-col gap-1.5 text-[13px] text-muted">
                    Name
                    <input autoFocus className={inputClass} placeholder="Claude Code on this laptop" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
                </label>
                <div className="flex flex-col gap-1.5 text-[13px] text-muted">
                    What it may do on this computer{hosts.length > 0 ? ' and on each server' : ''}
                    <div className="rounded-lg border border-line">
                        <ServerLevels hosts={[LOCAL_HOST]} levels={access} label={name || 'Agent'} choices={LOCAL_LEVELS} column="Local terminal tabs" onChange={(h, l) => setAccess((a) => ({ ...a, [h.id]: l }))} />
                        {hosts.length > 0 && (
                            <div className="border-t border-line">
                                <ServerLevels hosts={hosts} levels={access} label={name || 'Agent'} onChange={(h, l) => setAccess((a) => ({ ...a, [h.id]: l }))} />
                            </div>
                        )}
                    </div>
                    <span className="text-[12px]">Anything left on Ask me first, and servers you add later, ask you the first time the agent needs them. You can change any of this later on the agent’s card.</span>
                </div>
                <label className="flex flex-col gap-1.5 text-[13px] text-muted">
                    Master password
                    <input type="password" className={inputClass} value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && pw && go()} />
                </label>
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

const TASK_LEVELS: LevelChoice[] = [
    { value: 'unset', label: 'Ask me first', about: 'The first AI task here asks you which level to use.' },
    { value: 'off', label: 'Off', about: 'AI tasks can’t run on this server.' },
    { value: 'read', label: 'Read only', about: 'Commands on the read-only list run on their own. The task stops at any other.' },
    { value: 'ask', label: 'Ask before changes', about: 'Commands on the read-only list run on their own. Anything else waits for you to click Run.' },
    { value: 'full', label: 'Full control', about: 'Every command runs without asking, deletes included.' },
];

/** Settings → AI: what AI tasks may do on each saved server. */
export function TaskLevels({ levels, onSet }: { levels: Record<string, string>; onSet: (hostId: string, level: string, password?: string) => Promise<unknown> }) {
    const status = useAgents((s) => s.status);
    const [error, setError] = useState('');
    const [askPw, setAskPw] = useState<{ host: AgentHost } | null>(null);
    useEffect(() => {
        subscribeAgents();
        useAgents.getState().refresh();
    }, []);
    const hosts = status?.hosts ?? [];
    return (
        <>
            {/* Local tabs have no saved host: AI tasks there always ask before changes */}
            <table className="w-full text-[13px]">
                <thead>
                    <tr className="text-left text-muted">
                        <th className="px-5 py-2 font-normal">Local terminal tabs</th>
                        <th className="px-5 py-2 font-normal w-52">AI tasks may</th>
                    </tr>
                </thead>
                <tbody>
                    <tr className="border-t border-line">
                        <td className="px-5 py-2.5">
                            <div className="text-fg">This computer</div>
                            <div className="text-[12px] text-muted">Commands on the read-only list run on their own. Anything else waits for you to click Run, in red if it can’t be undone. Not on Windows yet.</div>
                        </td>
                        <td className="px-5 py-2.5 text-fg">Ask before changes</td>
                    </tr>
                </tbody>
            </table>
            {hosts.length === 0 ? (
                <p className="px-5 py-4 text-[13px] text-muted border-t border-line">No saved servers yet.</p>
            ) : (
                <div className="border-t border-line">
                    <ServerLevels
                        hosts={hosts}
                        levels={levels}
                        label="AI tasks"
                        heading="AI tasks may"
                        choices={TASK_LEVELS}
                        fallback="unset"
                        onChange={(h, l) => {
                            setError('');
                            if (l === ('full' as AccessLevel) && levels[h.id] !== 'full') return setAskPw({ host: h });
                            onSet(h.id, l).catch((e) => setError((e as Error).message));
                        }}
                    />
                </div>
            )}
            {error && <p className="px-5 py-3 text-[13px] text-danger">{error}</p>}
            <PasswordDialog
                open={!!askPw}
                title={`Full control for AI tasks on ${askPw?.host.label}?`}
                message={`${askPw?.host.production ? `${askPw?.host.label} is a production server. ` : ''}AI tasks will run every command there without asking, deletes included. Enter your master password to confirm.`}
                confirmLabel="Full control"
                onClose={() => setAskPw(null)}
                onSubmit={async (pw) => {
                    await onSet(askPw!.host.id, 'full', pw);
                    setAskPw(null);
                }}
            />
        </>
    );
}
