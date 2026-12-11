import crypto from 'crypto';
import { readStore, writePrivateStore, isVaultUnlocked } from '../storage';

/**
 * Paired agents and what each may do, kept in a main-only encrypted store. Tokens are
 * stored as SHA-256 hashes; the token itself is shown once, at pairing.
 */

/** -1 none, 0 app data, 1 read, 2 change (asks each call), 3 destructive (asks each call, in red). */
export type GrantTier = -1 | 0 | 1 | 2 | 3;

export interface HostGrant {
    tier: GrantTier;
    /** Set when the person allowed tier 1 (once per agent and host). */
    approvedAt?: string;
    /** Production hosts stay hidden from this agent unless this is set (master password). */
    productionAllowed?: boolean;
}

export interface AgentRecord {
    id: string;
    name: string;
    tokenHash: string;
    /** First characters of the token, to tell tokens apart in the list. */
    hint: string;
    createdAt: string;
    lastUsedAt?: string;
    revokedAt?: string;
    /** Tier for hosts that have no grant of their own (never above 0, never production). */
    defaultTier: -1 | 0;
    grants: Record<string, HostGrant>;
    /** Which changes wait for a yes. Missing means 'every'. Set at pairing; loosening later needs the master password. */
    approval?: ChangeApproval;
}

export function approvalOf(a: AgentRecord): ChangeApproval {
    return isApproval(a.approval) ? a.approval : 'every';
}

/** Which agent changes wait for a yes: each one, only destructive ones, or none (full auto). */
export type ChangeApproval = 'every' | 'destructive' | 'never';
export const APPROVAL_STRICTNESS: Record<ChangeApproval, number> = { every: 2, destructive: 1, never: 0 };
export const isApproval = (v: unknown): v is ChangeApproval => typeof v === 'string' && Object.hasOwn(APPROVAL_STRICTNESS, v);

export interface Registry {
    /** Agents may connect at all. Turning it on needs the master password. */
    enabled: boolean;
    /** Stop all: every token refused until resumed. */
    paused: boolean;
    agents: AgentRecord[];
}

const STORE = 'agent-registry';
export const TOKEN_PREFIX = 'slk_';
export const TOKEN_RE = /\bslk_[A-Za-z0-9_-]{43}\b/;

export function registry(): Registry {
    const s = readStore(STORE);
    return { enabled: !!s?.enabled, paused: !!s?.paused, agents: Array.isArray(s?.agents) ? s.agents : [] };
}

export function saveRegistry(r: Registry) {
    if (!writePrivateStore(STORE, r)) throw new Error('Could not save agent settings (is ShellLeap unlocked?)');
}

export function update(fn: (r: Registry) => void): Registry {
    const r = registry();
    fn(r);
    saveRegistry(r);
    return r;
}

const hash = (token: string) => crypto.createHash('sha256').update(token, 'utf8').digest('hex');

export function newToken(): string {
    return TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
}

/** The agent a token belongs to, or why it's refused. Constant-time compare on the hashes. */
export function authenticate(token: string): { agent: AgentRecord } | { error: string } {
    if (!isVaultUnlocked()) return { error: 'ShellLeap is locked.' };
    const r = registry();
    if (!r.enabled) return { error: 'Agent access is turned off in ShellLeap.' };
    if (typeof token !== 'string' || !TOKEN_RE.test(token) || token.length !== TOKEN_PREFIX.length + 43) return { error: 'Unknown agent token.' };
    const h = Buffer.from(hash(token), 'hex');
    let found: AgentRecord | undefined;
    for (const a of r.agents) {
        const other = Buffer.from(a.tokenHash, 'hex');
        if (other.length === h.length && crypto.timingSafeEqual(other, h)) found = a;
    }
    if (!found) return { error: 'Unknown agent token.' };
    if (found.revokedAt) return { error: 'This agent’s access was revoked in ShellLeap.' };
    if (r.paused) return { error: 'Agent access is paused in ShellLeap (Stop all). Resume it there.' };
    return { agent: found };
}

export function addAgent(name: string, approval: ChangeApproval = 'every'): { agent: AgentRecord; token: string } {
    const token = newToken();
    const agent: AgentRecord = {
        id: crypto.randomUUID(),
        name: name.trim().slice(0, 60) || 'Agent',
        tokenHash: hash(token),
        hint: token.slice(0, TOKEN_PREFIX.length + 4),
        createdAt: new Date().toISOString(),
        defaultTier: 0,
        grants: {},
        approval,
    };
    update((r) => r.agents.push(agent));
    return { agent, token };
}

export function touch(agentId: string) {
    try {
        update((r) => {
            const a = r.agents.find((x) => x.id === agentId);
            if (a) a.lastUsedAt = new Date().toISOString();
        });
    } catch {
        /* locked meanwhile */
    }
}
