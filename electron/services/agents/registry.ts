import crypto from 'crypto';
import { readStore, writePrivateStore, isVaultUnlocked } from '../storage';
import { stopWork } from '../stopWork';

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
    /** "Full control": changes run without a window. Set only with the master password. */
    auto?: boolean;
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
    /** Old setting for hosts with no grant of their own; no longer used: those are off. */
    defaultTier: -1 | 0;
    grants: Record<string, HostGrant>;
}

/**
 * What one agent may do on one server, as the person chooses it:
 * off (can't see it), read (never changes anything), ask (changes ask first), full (changes don't ask).
 */
/** 'unset': not decided yet; the agent's first call naming the server asks the person. */
export type AccessLevel = 'off' | 'read' | 'ask' | 'full';
export const ACCESS_LEVELS: AccessLevel[] = ['off', 'read', 'ask', 'full'];
export const isAccessLevel = (v: unknown): v is AccessLevel => typeof v === 'string' && (ACCESS_LEVELS as string[]).includes(v);

/** The grant stored for a level. "ask" and "full" both allow every change; "full" skips the window. */
export function grantFor(level: AccessLevel, production: boolean): HostGrant {
    const tier: GrantTier = level === 'off' ? -1 : level === 'read' ? 1 : 3;
    return { tier, auto: level === 'full' || undefined, productionAllowed: production ? level !== 'off' : undefined };
}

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

/** Lowered access that is not on disk yet, or could not be saved: in force until ShellLeap closes. */
let held: Registry | null = null;

export function registry(): Registry {
    const s = (isVaultUnlocked() && held) || readStore(STORE);
    return { enabled: !!s?.enabled, paused: !!s?.paused, agents: Array.isArray(s?.agents) ? s.agents : [] };
}

export function saveRegistry(r: Registry) {
    if (!writePrivateStore(STORE, r)) throw new Error('Could not save agent settings (is ShellLeap unlocked?)');
    held = null;
}

/** Change and save. For giving access: nothing changes unless it was saved (a copy is edited). */
export function update(fn: (r: Registry) => void): Registry {
    const r = structuredClone(registry());
    fn(r);
    saveRegistry(r);
    return r;
}

/**
 * Take access away: in force at once, then the work it no longer allows stops, then it is
 * saved. False when it could not be saved; it then stays in force until ShellLeap closes.
 */
export function lower(fn: (r: Registry) => void, why: string): boolean {
    const r = structuredClone(registry());
    fn(r);
    held = r;
    stopWork(why);
    try {
        saveRegistry(r);
        return true;
    } catch (e) {
        console.error('[Agents] Lowered access is in force but not saved:', (e as Error)?.message);
        return false;
    }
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

export function addAgent(name: string, grants: Record<string, HostGrant> = {}): { agent: AgentRecord; token: string } {
    const token = newToken();
    const agent: AgentRecord = {
        id: crypto.randomUUID(),
        name: name.trim().slice(0, 60) || 'Agent',
        tokenHash: hash(token),
        hint: token.slice(0, TOKEN_PREFIX.length + 4),
        createdAt: new Date().toISOString(),
        defaultTier: -1,
        grants,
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
