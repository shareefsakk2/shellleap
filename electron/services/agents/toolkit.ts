import crypto from 'crypto';
import os from 'os';
import { isVaultUnlocked } from '../storage';
import { hostsAndGroups, knownSecrets, VaultHost } from '../ai/vault';
import { dataPolicy, isProduction, PolicyGroup } from '../ai/policy';
import { audit } from '../ai/audit';
import { auditChange } from '../changeLog';
import { redact } from '../ai/redact';
import { AgentRecord, registry, GrantTier, grantFor, update } from './registry';
import { askWhy, ANSWER_MESSAGE, choose, fitsOnScreen, visible, forgetApprovals, rememberedApprovals } from './approvals';
import { LOCAL_LABEL } from '../shells';
import { callUpdated } from './live';
import { workSource } from '../stopWork';

/** Shared pieces of the agent tools: types, schema helpers, access rules, approvals. */

export class ToolRefused extends Error {}

export type Json = Record<string, any>;

export interface Ctx {
    agent: AgentRecord;
    connId: string;
    signal: AbortSignal;
    secrets: ReturnType<typeof knownSecrets>;
    host?: VaultHost;
    /** This call's row in the Live activity drawer. */
    liveId?: number;
    /** What the call was judged on, for looking it all up again: the login, and the tier it needs. */
    login?: string;
    need?: number;
    /** Typing in or reading a tab: the server that tab counts as now, if the agent may still see it. */
    tab?: (agent: AgentRecord) => VaultHost | undefined;
    /** Allowed without a window because of Full control: it stops when Full control goes. */
    unasked?: boolean;
    /** The change was allowed, so part of it may be done. */
    started?: boolean;
    /** A command was told to stop, and the server didn't confirm that it ended. */
    leftRunning?: boolean;
}

export interface Tool {
    name: string;
    title: string;
    description: string;
    /** 0 app data, 1 read, 2 change (asks every call), 3 destructive (asks every call, in red). */
    tier: 0 | 1 | 2 | 3;
    /** Tier needed for these particular arguments, when higher than `tier` (a destructive command). */
    needs?: (args: Json) => 2 | 3;
    /** Changes something even though no host tier gates it up front (typing in a terminal). */
    changes?: boolean;
    /** Takes a `host` argument. */
    hostScoped: boolean;
    input: Json;
    run: (args: Json, ctx: Ctx) => Promise<unknown>;
    /** Short audit text; redacted before it is stored. */
    detail?: (args: Json) => string;
}

export const str = (description: string) => ({ type: 'string', description });
export const int = (description: string, min: number, max: number) => ({ type: 'integer', description, minimum: min, maximum: max });
export const bool = (description: string) => ({ type: 'boolean', description });
export const schema = (props: Json, required: string[] = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
export const HOST = str('Host id or exact name, from list_hosts');


/**
 * What this agent may do on this host: -1 off, 0 listed but not readable (the host's AI data
 * setting blocks it), 1 read, 2 or 3 change (3 also destructive). Hosts with no grant are off.
 */
export function effectiveTier(agent: AgentRecord, host: VaultHost, groups: PolicyGroup[]): GrantTier {
    const grant = agent.grants[host.id];
    if (isProduction(host, groups) && !grant?.productionAllowed) return -1;
    // Older "change" grants (2) count as Ask before changes, which also covers destructive changes
    const tier: GrantTier = !grant || grant.tier < 1 ? -1 : grant.tier >= 2 ? 3 : 1;
    if (tier >= 1 && dataPolicy(host, groups) !== 'allow') return 0;
    return tier;
}

/**
 * "This computer": the person's local terminal tabs, as one place an agent gets a level for,
 * stored as a grant under this id beside the per-server ones. It is never a saved host, so
 * list_hosts, the file, SFTP, command and forward tools can't reach it; only the terminal
 * tools use it. No production flag or AI data setting applies to it.
 */
export const LOCAL_HOST_ID = '@local';

let localUser = '';
export function localHost(): VaultHost {
    if (!localUser) {
        try {
            localUser = os.userInfo().username;
        } catch {
            localUser = 'you';
        }
    }
    return { id: LOCAL_HOST_ID, label: LOCAL_LABEL, address: 'localhost', username: localUser };
}

export function visibleHosts(agent: AgentRecord) {
    const all = hostsAndGroups();
    // The local id is reserved: a saved host can never stand in for this computer
    const hosts = all.hosts.filter((h) => h.id !== LOCAL_HOST_ID);
    const groups = all.groups;
    return { hosts: hosts.filter((h) => effectiveTier(agent, h, groups) >= 0), all: hosts, groups };
}

export function resolveHost(agent: AgentRecord, ref: unknown): VaultHost {
    if (typeof ref !== 'string' || !ref.trim()) throw new ToolRefused('Give a host id or name from list_hosts.');
    const { hosts } = visibleHosts(agent);
    const byId = hosts.find((h) => h.id === ref);
    if (byId) return byId;
    const named = hosts.filter((h) => h.label === ref);
    if (named.length > 1) throw new ToolRefused(`More than one host is named "${ref}". Use its id from list_hosts.`);
    if (!named.length) throw new ToolRefused(`No host "${ref}" is available to this agent. Call list_hosts.`);
    return named[0];
}

interface Offer {
    answer: Promise<boolean>;
    ctl: AbortController;
    open: () => boolean;
}
const offering = new Map<string, Offer>();
workSource(() => [...offering.values()].map((o) => ({ allowed: o.open, stop: () => o.ctl.abort() })));

/**
 * A place (a saved server, or this computer) the person hasn't decided on for this agent, named
 * in a call: ask them once in a native window and save the answer as Off, Read only or Ask
 * before changes. Full control is only ever set in Settings. True when allowed.
 */
export function offerAccess(ctx: Ctx, place: { id: string; label: string; message: string; detail: string }): Promise<boolean> {
    const key = `${ctx.agent.id}:${place.id}`;
    // Several calls naming the same place share one question
    const have = offering.get(key);
    if (have) return have.answer;
    const ctl = new AbortController();
    /** The agent still has access, and the person hasn't decided meanwhile (or marked it Production, or deleted it). */
    const open = () => {
        const { agent } = blocked(ctx.agent.id);
        if (!agent || agent.grants[place.id]) return false;
        if (place.id === LOCAL_HOST_ID) return true;
        const { hosts, groups } = hostsAndGroups();
        const h = hosts.find((x) => x.id === place.id);
        return !!h && undecidedHost(agent, h, groups);
    };
    const answer = (async () => {
            callUpdated(ctx.liveId, { waiting: true });
            const answer = await choose({
                title: place.id === LOCAL_HOST_ID ? 'An agent wants to use this computer' : 'An agent wants to use a server',
                message: place.message,
                detail: place.detail,
                buttons: ['Keep off', 'Read only', 'Ask before changes'],
                signal: ctl.signal,
            });
            callUpdated(ctx.liveId, { waiting: false });
            if (answer < 0 || !open()) return false;
            const level = (['off', 'read', 'ask'] as const)[answer] ?? 'off';
            update((r) => {
                const x = r.agents.find((y) => y.id === ctx.agent.id);
                if (x && !x.grants[place.id]) x.grants[place.id] = level === 'off' ? { tier: -1 } : grantFor(level, false);
            });
            audit({ actor: 'person', action: 'agents:grant', host: place.label, detail: `${ctx.agent.name}: ${{ off: 'Off', read: 'Read only', ask: 'Ask before changes' }[level]} (asked on first use)`, decision: 'allowed' });
            return level !== 'off';
    })().finally(() => offering.delete(key));
    offering.set(key, { answer, ctl, open });
    return answer;
}

/** Why this agent can't make calls right now ('' when it can). Read fresh every time. */
export function blocked(agentId: string): { why: string; agent?: AgentRecord } {
    if (!isVaultUnlocked()) return { why: 'ShellLeap is locked. Ask the person to unlock it.' };
    const reg = registry();
    const agent = reg.agents.find((a) => a.id === agentId);
    if (!reg.enabled || !agent || agent.revokedAt) return { why: 'This agent no longer has access to ShellLeap.' };
    if (reg.paused) return { why: 'Agent access is paused in ShellLeap (Stop all).' };
    return { why: '', agent };
}

/** Refuse unless the agent has at least `need` on the host right now. */
export function requireTier(agent: AgentRecord, host: VaultHost, need: number) {
    const { groups } = hostsAndGroups();
    const have = effectiveTier(agent, host, groups);
    if (have >= need) return;
    const allowed = have >= 2 ? 'make changes, but not destructive ones,' : have === 1 ? 'read only' : 'not use it';
    const wanted = need >= 3 ? 'delete or run destructive commands on' : need === 2 ? 'make changes on' : 'read from';
    throw new ToolRefused(
        `${agent.name} may ${allowed} on ${host.label}, so it can’t ${wanted} it. The person can change this in ShellLeap → Settings → AI and agents.`
    );
}

/** Where, as whom and through what an agent logs in. When this changes, it is not the server that was allowed. */
export function loginOf(h: VaultHost, hosts: VaultHost[] = hostsAndGroups().hosts, seen: string[] = []): string {
    const jump = h.jumpHostId && !seen.includes(h.id) ? hosts.find((x) => x.id === h.jumpHostId) : undefined;
    return JSON.stringify([h.address, Number(h.port) || 22, h.username, h.agentIdentityId || h.identityId || '', h.jumpHostId ?? '', jump ? loginOf(jump, hosts, [...seen, h.id]) : '']);
}

/**
 * Look up the agent, the server and the level again, and refuse unless this call may still
 * go on. Used after every wait and right before anything is done; stopWork uses the same
 * check to decide what to stop.
 */
export function recheck(ctx: Ctx, need = ctx.need ?? 0) {
    if (ctx.signal.aborted) throw new ToolRefused('Cancelled.');
    const now = blocked(ctx.agent.id);
    if (!now.agent) throw new ToolRefused(now.why);
    ctx.agent = now.agent;
    const was = ctx.host;
    if (!was) return;
    let host: VaultHost | undefined;
    if (ctx.tab) host = ctx.tab(now.agent);
    else {
        const { hosts } = hostsAndGroups();
        host = hosts.find((h) => h.id === was.id);
        if (host && ctx.login && loginOf(host, hosts) !== ctx.login) host = undefined;
        if (host && was.unblockedPaths?.some((x) => !host!.unblockedPaths?.includes(x))) host = undefined;
    }
    if (!host) throw new ToolRefused(`${was.label} was removed or its settings changed in ShellLeap. Call list_hosts, then try again.`);
    ctx.host = host;
    if (need > 0) requireTier(now.agent, host, need);
    if (ctx.unasked && !now.agent.grants[host.id]?.auto) throw new ToolRefused(`${now.agent.name} no longer has Full control on ${host.label}. Try again, and the person is asked.`);
}

/** The same question as a yes or no, for between the steps of a change. */
export function stopped(ctx: Ctx): boolean {
    try {
        recheck(ctx);
        return false;
    } catch {
        return true;
    }
}

/** For what outlives its call (a followed log, a port forward): the same check, later. Throws when it must end. */
export function standing(ctx: Ctx, need: number): () => void {
    const own: Ctx = { ...ctx, need, signal: new AbortController().signal };
    return () => recheck(own);
}

/** For running a command: stop with the call, look everything up right before it starts, note one that may live on. */
export const during = (ctx: Ctx) => ({ signal: ctx.signal, still: () => recheck(ctx), onLeft: () => void (ctx.leftRunning = true) });

/** Whether the agent may at least read from this server, logging in as it did (for its server connection). */
export function mayConnect(agentId: string, hostId: string, login?: string): boolean {
    const { agent } = blocked(agentId);
    const { hosts, groups } = hostsAndGroups();
    const host = hosts.find((h) => h.id === hostId);
    return !!agent && !!host && effectiveTier(agent, host, groups) >= 1 && (login === undefined || loginOf(host, hosts) === login);
}

// "Allow for 15 minutes" ends with the access it was given under
workSource(() =>
    rememberedApprovals().flatMap((key) => {
        const m = /^act:([^:]+):(.+):[0-9a-f]+$/.exec(key);
        if (!m) return [];
        const allowed = () => {
            const { agent } = blocked(m[1]);
            const { hosts, groups } = hostsAndGroups();
            const host = hosts.find((h) => h.id === m[2]);
            return !!agent && !!host && effectiveTier(agent, host, groups) >= 2;
        };
        return [{ allowed, stop: () => forgetApprovals(key) }];
    })
);

export { isObscure } from '../ai/commands';

export interface Change {
    /** The exact thing that will happen; part of the approval key, so an approval fits only this. */
    what: string;
    message: string;
    detail: string;
    allowLabel: string;
    /** Destructive: red, asked every time, never remembered. */
    danger?: boolean;
    /** Offer "Allow for 15 minutes" for this exact request (commands only). */
    remember?: boolean;
    /** Tier the agent must still hold after the dialog closes. */
    need: 2 | 3;
}

/** No change without a record of it. */
function record(entry: Parameters<typeof auditChange>[0]) {
    if (!auditChange(entry)) throw new ToolRefused('ShellLeap can’t write its activity log, so it makes no changes for now. Nothing was done. The person was told; reading still works.');
}

/**
 * Ask the person about one change. The dialog is native and owned by this process; it
 * closes as Deny when the call is cancelled. After an Allow, access is checked again,
 * since the dialog may have been open for a while.
 */
export async function approve(ctx: Ctx, c: Change): Promise<void> {
    const shown = () => `${c.detail}\n\n${ctx.host!.label}: ${ctx.host!.username}@${ctx.host!.address}`;
    // A window taller than the screen hides its end and its buttons: what isn't seen isn't approved
    if (!fitsOnScreen(c.message, shown()))
        throw new ToolRefused('This is too long to show the person in one approval window. Split it up; for a long script, write it to a file with write_file and run the file.');
    // Access may have changed while files were being read
    ctx.need = Math.max(ctx.need ?? 0, c.need);
    recheck(ctx);
    const host = ctx.host!;
    // "Full control" on this host: no window
    if (ctx.agent.grants[host.id]?.auto) {
        ctx.unasked = true;
        record({ actor: ctx.agent.name, action: 'agent:approval', host: host.label, detail: `no window (Full control): ${redact(c.what, ctx.secrets).text.slice(0, 280)}`, decision: 'allowed' });
        ctx.started = true;
        return;
    }
    // The login is part of it: a remembered approval doesn't carry over to another machine
    const hash = crypto.createHash('sha256').update(`${ctx.login ?? ''}\n${c.what}`).digest('hex').slice(0, 32);
    callUpdated(ctx.liveId, { waiting: true });
    const answer = await askWhy({
        key: `act:${ctx.agent.id}:${host.id}:${hash}`,
        title: c.danger ? 'Agent wants to make a destructive change' : 'Agent wants to make a change',
        message: c.message,
        detail: shown(),
        allowLabel: c.allowLabel,
        danger: c.danger,
        signal: ctx.signal,
        remember: c.remember && !c.danger ? { label: 'Allow for 15 minutes' } : undefined,
    });
    callUpdated(ctx.liveId, { waiting: false });
    const entry = { actor: ctx.agent.name, action: 'agent:approval', host: host.label, detail: redact(c.what, ctx.secrets).text.slice(0, 300) };
    if (answer !== 'allowed') {
        audit({ ...entry, decision: 'denied', reason: answer });
        throw new ToolRefused(ANSWER_MESSAGE[answer]);
    }
    if (isVaultUnlocked()) {
        ctx.secrets = knownSecrets(); // the dialog may have been open for minutes
        record({ ...entry, decision: 'approved' });
    }
    recheck(ctx);
    ctx.started = true;
}

export { visible };

/** A server offerHost would ask about: no answer saved yet, not production, data allowed to cloud AI. */
export function undecidedHost(agent: Ctx['agent'], h: VaultHost, groups: PolicyGroup[]): boolean {
    return !agent.grants[h.id] && !isProduction(h, groups) && dataPolicy(h, groups) === 'allow';
}

/**
 * A saved server the person hasn't decided on for this agent, named in a call: ask them
 * once in a native window and save the answer. Production servers and servers that don't
 * send data to cloud AI are never offered; they're set in Settings. True when allowed.
 */
export async function offerHost(ctx: Ctx, ref: unknown): Promise<boolean> {
    if (typeof ref !== 'string' || !ref.trim()) return false;
    const { hosts, groups } = hostsAndGroups();
    const found = hosts.filter((h) => h.id !== LOCAL_HOST_ID && (h.id === ref || h.label === ref));
    if (found.length !== 1) return false;
    const h = found[0];
    if (!undecidedHost(ctx.agent, h, groups)) return false;
    return offerAccess(ctx, {
        id: h.id,
        label: h.label,
        message: `“${ctx.agent.name}” wants to use ${h.label} (${h.username}@${h.address}${Number(h.port) && Number(h.port) !== 22 ? `:${h.port}` : ''}). What may it do there?`,
        detail:
            'Keep off: it can’t see or use this server.\n\n' +
            'Read only: it reads files, logs and status without asking, and runs only commands on ShellLeap’s read-only list.\n\n' +
            'Ask before changes: it reads without asking; every change opens a window for you first.\n\n' +
            'Your answer is saved for this agent and server. To change it, or to give Full control, open Settings → AI and agents.',
    });
}
