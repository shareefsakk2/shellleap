import crypto from 'crypto';
import { neverSaved, originNow, readFailed, readStore, takeKept, sameOrigin, serversReplaced, writePrivateStore, isVaultUnlocked } from '../storage';
import type { Origin } from '../storage';
import { stopWork } from '../stopWork';
import { accessStore, notSavedYet } from '../unsavedAccess';
import { drop, keep, noted, noteIntact } from '../accessNote';
import type { Restored } from '../restoredAccess';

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

export const LEVEL_NAME: Record<AccessLevel, string> = { off: 'Off', read: 'Read only', ask: 'Ask before changes', full: 'Full control' };

/** The level a stored grant stands for. Older grants (list only, change, destructive) map to the nearest one. */
export function levelOf(grant: HostGrant | undefined): AccessLevel | 'unset' {
    if (!grant) return 'unset';
    if (grant.tier < 1) return 'off';
    if (grant.tier === 1) return 'read';
    return grant.auto ? 'full' : 'ask';
}

export interface Registry {
    /** Agents may connect at all. Turning it on needs the master password. */
    enabled: boolean;
    /** Stop all: every token refused until resumed. */
    paused: boolean;
    agents: AgentRecord[];
    /** The servers and logins this access was given for. */
    origin?: Origin;
}

const STORE = 'agent-registry';
export const TOKEN_PREFIX = 'slk_';
export const TOKEN_RE = /\bslk_[A-Za-z0-9_-]{43}\b/;

/** Lowered access that is not on disk yet, or could not be saved: in force, and saved again later (unsavedAccess.ts). */
let held: Registry | null = null;
/** What is held is also in the note for the next start. */
let inNote = false;
/** The note of an earlier run was looked at. */
let checked = false;
let restored: Restored[] = [];

const shape = (s: any): Registry => ({ enabled: !!s?.enabled, paused: !!s?.paused, agents: Array.isArray(s?.agents) ? s.agents : [], ...(s?.origin && { origin: s.origin }) });

export function registry(): Registry {
    recover();
    const r = shape((isVaultUnlocked() && held) || readStore(STORE));
    const origin = originNow(r.origin);
    if (sameOrigin(origin, r.origin)) return r;
    // The servers or logins came unencrypted since: agents off, and every level above Off is asked again
    const next: Registry = { ...r, origin, enabled: false, agents: r.agents.map((a) => ({ ...a, grants: Object.fromEntries(Object.entries(a.grants).filter(([, g]) => g.tier < 1)) })) };
    if (r.enabled || r.agents.some((a) => Object.values(a.grants).some((g) => g.tier >= 1))) {
        serversReplaced();
        force(next, 'servers or logins came from an unencrypted file');
    }
    return next;
}

/** What the note holds: only what is lower than on disk, by id. */
interface Lowered {
    enabled?: false;
    paused?: true;
    /** null: removed. */
    agents: Record<string, { revokedAt?: string; grants?: Record<string, HostGrant | null> } | null>;
}

function lowered(disk: Registry, now: Registry): Lowered {
    const out: Lowered = { agents: {} };
    if (disk.enabled && !now.enabled) out.enabled = false;
    if (!disk.paused && now.paused) out.paused = true;
    for (const a of disk.agents) {
        const b = now.agents.find((x) => x.id === a.id);
        if (!b) {
            out.agents[a.id] = null;
            continue;
        }
        const grants: Record<string, HostGrant | null> = {};
        for (const h of new Set([...Object.keys(a.grants), ...Object.keys(b.grants)]))
            if (JSON.stringify(a.grants[h]) !== JSON.stringify(b.grants[h])) grants[h] = b.grants[h] ?? null;
        const revokedAt = a.revokedAt ? undefined : b.revokedAt;
        if (revokedAt || Object.keys(grants).length) out.agents[a.id] = { revokedAt, grants };
    }
    return out;
}

/** The lower of what is saved and what was noted. Never more than either, whatever the note says. */
function lowerGrant(saved: HostGrant | undefined, note: HostGrant | null): HostGrant | undefined {
    if (note === null) return saved && saved.tier < 1 ? saved : undefined; // "ask me first"; Off is lower
    if (typeof note?.tier !== 'number') return saved;
    if (!saved) return note.tier < 1 ? { tier: -1 } : undefined;
    const out: HostGrant = { ...saved, tier: Math.min(saved.tier, note.tier < 1 ? -1 : note.tier) as GrantTier };
    if (!note.auto) delete out.auto;
    if (!note.productionAllowed) delete out.productionAllowed;
    return out;
}

/** Take away from r what the note says was taken away. Returns what changed, for the person. */
function applyNote(r: Registry, note: Lowered): Restored[] {
    const out: Restored[] = [];
    if (note.enabled === false && r.enabled) {
        r.enabled = false;
        out.push({ who: 'All agents', now: 'agent access is turned off' });
    }
    if (note.paused === true && !r.paused) {
        r.paused = true;
        out.push({ who: 'All agents', now: 'stopped (Stop all)' });
    }
    const notes = new Map(Object.entries(note.agents ?? {}));
    r.agents = r.agents.filter((a) => {
        const n = notes.get(a.id);
        if (n === undefined) return true;
        if (n === null) {
            out.push({ who: a.name, now: 'removed' });
            return false;
        }
        if (typeof n.revokedAt === 'string' && n.revokedAt && !a.revokedAt) {
            a.revokedAt = n.revokedAt;
            out.push({ who: a.name, now: 'access revoked' });
        }
        for (const [host, g] of Object.entries(n.grants ?? {})) {
            const saved = Object.prototype.hasOwnProperty.call(a.grants, host) ? a.grants[host] : undefined;
            const next = lowerGrant(saved, g);
            const same = levelOf(saved) === levelOf(next) && !!saved?.productionAllowed === !!next?.productionAllowed && saved?.tier === next?.tier;
            if (same) continue;
            if (next) a.grants[host] = next;
            else delete a.grants[host];
            const level = levelOf(next);
            if (!a.revokedAt) out.push({ who: a.name, hostId: host, now: level === 'unset' ? 'asks you first' : LEVEL_NAME[level] });
        }
        return true;
    });
    return out;
}

/** Before the first use: lower access that an earlier run could not save is used again. */
function recover() {
    if (checked || !isVaultUnlocked()) return;
    const note = noted('agents');
    const saved = readStore(STORE);
    if (note && !saved && !neverSaved(STORE)) return; // can't be read now: no agent has access either
    checked = true;
    if (!note) return;
    const r = structuredClone(shape(saved));
    const changes = applyNote(r, note);
    if (!changes.length) {
        if (!drop('agents', STORE)) notSavedYet(); // it was saved after all
        return;
    }
    held = r;
    inNote = true;
    restored = changes;
    try {
        saveRegistry(r);
    } catch (e) {
        console.error('[Agents] Lowered access from the last run is still not saved:', (e as Error)?.message);
        notSavedYet();
    }
}

/** What the last run lowered and could not save, once, to tell the person. */
export function takeRestored(): Restored[] {
    recover();
    const out = restored;
    restored = [];
    return out;
}

/** Whether the lower access that isn't saved is noted for the next start. */
export const isNoted = () => inNote && noteIntact();
function note() {
    const disk = readStore(STORE);
    // Can't be read now, so what is lower than there isn't known: an earlier note stays as it is
    inNote = !!held && (!!disk || neverSaved(STORE)) && keep('agents', lowered(shape(disk), held));
}

export function saveRegistry(r: Registry) {
    if (!writePrivateStore(STORE, r)) throw new Error(takeKept(STORE) || 'Could not save agent settings (is ShellLeap unlocked?)');
    held = null;
    if (!drop('agents', STORE)) notSavedYet();
}
accessStore({
    unsaved: () => !!held,
    noted: isNoted,
    save: () => {
        if (!held) return;
        try {
            saveRegistry(held);
        } catch (e) {
            if (!isNoted()) note();
            throw e;
        }
    },
});

/** Change and save. For giving access: nothing changes unless it was saved (a copy is edited). */
export function update(fn: (r: Registry) => void): Registry {
    const r = structuredClone(registry());
    fn(r);
    saveRegistry(r);
    return r;
}

/**
 * Take access away: in force at once, then the work it no longer allows stops, then it is
 * saved. False when it could not be saved; it then stays in force, saving is tried again, and
 * a note is kept for the next start (accessNote.ts).
 */
export function lower(fn: (r: Registry) => void, why: string): boolean {
    const r = structuredClone(registry());
    fn(r);
    return force(r, why);
}

function force(r: Registry, why: string): boolean {
    if (!held && readFailed(STORE)) {
        // No agent has access as long as they can't be read; r is not what is saved
        stopWork(why);
        saveRegistry(r); // refused, and says why
    }
    held = r;
    stopWork(why);
    try {
        saveRegistry(r);
        return true;
    } catch (e) {
        console.error('[Agents] Lowered access is in force but not saved:', (e as Error)?.message);
        note();
        notSavedYet();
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
