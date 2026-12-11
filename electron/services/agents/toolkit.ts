import crypto from 'crypto';
import { isVaultUnlocked } from '../storage';
import { hostsAndGroups, knownSecrets, VaultHost } from '../ai/vault';
import { dataPolicy, isProduction, PolicyGroup } from '../ai/policy';
import { audit } from '../ai/audit';
import { redact } from '../ai/redact';
import { AgentRecord, registry, GrantTier, approvalOf } from './registry';
import { ask, fitsOnScreen, visible } from './approvals';

/** Shared pieces of the agent tools: types, schema helpers, access rules, approvals. */

export class ToolRefused extends Error {}

export type Json = Record<string, any>;

export interface Ctx {
    agent: AgentRecord;
    connId: string;
    signal: AbortSignal;
    secrets: ReturnType<typeof knownSecrets>;
    host?: VaultHost;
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

export const TIER_WORDS: Record<number, string> = { [-1]: 'no access', 0: 'list only', 1: 'read', 2: 'change', 3: 'destructive' };

/** What this agent may do on this host: -1 hidden, 0 see it, 1 read, 2 change, 3 destructive. */
export function effectiveTier(agent: AgentRecord, host: VaultHost, groups: PolicyGroup[]): GrantTier {
    const grant = agent.grants[host.id];
    if (isProduction(host, groups) && !grant?.productionAllowed) return -1;
    const tier = grant ? grant.tier : isProduction(host, groups) ? -1 : agent.defaultTier;
    if (tier >= 1 && dataPolicy(host, groups) !== 'allow') return 0;
    return tier;
}

export function visibleHosts(agent: AgentRecord) {
    const { hosts, groups } = hostsAndGroups();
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
    throw new ToolRefused(
        `${agent.name} has ${TIER_WORDS[have]} access to ${host.label}; this needs ${TIER_WORDS[need]} access. The person can change it in ShellLeap → Settings → AI and agents.`
    );
}

/** Commands whose effect is hard to read from their text: never remembered, shown with a warning. */
const OBSCURE = /\$\(|`|\beval\b|\bbase64\s+(-d|--decode)\b|\bxxd\s+-r\b|\\x[0-9a-f]{2}|\bsource\b|(^|\s)\.\s+\S/i;
export const isObscure = (cmd: string) => OBSCURE.test(cmd);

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

/**
 * Ask the person about one change. The dialog is native and owned by this process; it
 * closes as Deny when the call is cancelled. After an Allow, access is checked again,
 * since the dialog may have been open for a while.
 */
export async function approve(ctx: Ctx, c: Change): Promise<void> {
    const host = ctx.host!;
    // A window taller than the screen hides its end and its buttons: what isn't seen isn't approved
    if (!fitsOnScreen(c.message, `${c.detail}\n\n${host.label}: ${host.username}@${host.address}`))
        throw new ToolRefused('This is too long to show the person in one approval window. Split it up; for a long script, write it to a file with write_file and run the file.');
    // The person chose fewer windows: the access level for this host still decides what may run
    const mode = approvalOf(ctx.agent);
    if (mode === 'never' || (mode === 'destructive' && !c.danger)) {
        audit({ actor: ctx.agent.name, action: 'agent:approval', host: host.label, detail: `no window (setting): ${redact(c.what, ctx.secrets).text.slice(0, 280)}`, decision: 'allowed' });
        requireTier(ctx.agent, host, c.need);
        return;
    }
    const hash = crypto.createHash('sha256').update(c.what).digest('hex').slice(0, 32);
    const ok = await ask({
        key: `act:${ctx.agent.id}:${host.id}:${hash}`,
        title: c.danger ? 'Agent wants to make a destructive change' : 'Agent wants to make a change',
        message: c.message,
        detail: `${c.detail}\n\n${host.label}: ${host.username}@${host.address}`,
        allowLabel: c.allowLabel,
        danger: c.danger,
        signal: ctx.signal,
        remember: c.remember && !c.danger ? { label: 'Allow for 15 minutes' } : undefined,
    });
    audit({ actor: ctx.agent.name, action: 'agent:approval', host: host.label, detail: redact(c.what, ctx.secrets).text.slice(0, 300), decision: ok ? 'approved' : 'denied' });
    if (!ok) throw new ToolRefused('The person using ShellLeap didn’t allow this.');
    if (isVaultUnlocked()) ctx.secrets = knownSecrets(); // the dialog may have been open for minutes
    const again = blocked(ctx.agent.id);
    if (!again.agent) throw new ToolRefused(again.why);
    if (ctx.signal.aborted) throw new ToolRefused('Cancelled.');
    ctx.agent = again.agent;
    requireTier(ctx.agent, host, c.need);
}

export { visible };
