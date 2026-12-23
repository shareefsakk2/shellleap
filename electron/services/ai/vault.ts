import fs from 'fs';
import os from 'os';
import path from 'path';
import { isVaultUnlocked, readStore, watchStore } from '../storage';
import { typedPasswordValues, Target } from '../connect';
import { hostSecretValues, SecretSet } from './redact';
import { dataPolicy } from './policy';
import type { DataPolicy, PolicyGroup, PolicyHost } from './policy';
import { stopWork } from '../stopWork';
import { accessStore, notSavedYet } from '../unsavedAccess';

/**
 * The main process's own view of hosts and the keychain, read straight from the
 * encrypted stores. Agents never go through the window, so the window can't be
 * tricked into handing credentials over.
 */

export interface VaultTunnel {
    type: 'local' | 'remote' | 'dynamic';
    srcPort: number;
    dstHost?: string;
    dstPort?: number;
}

export interface VaultHost extends PolicyHost {
    label: string;
    address: string;
    username: string;
    port?: number;
    identityId?: string;
    /** A separate (ideally low-privilege) saved login used only for agents. */
    agentIdentityId?: string;
    jumpHostId?: string;
    tunnels?: VaultTunnel[];
    defaultPath?: string;
    agentForward?: boolean;
    color?: string;
    aiPolicy?: DataPolicy;
    production?: boolean;
    /** Files on this host that agents may read even though they match the denied list. */
    unblockedPaths?: string[];
    /** Variables sent when a shell opens, and a command typed once it does: often hold tokens. */
    env?: { key: string; value: string }[];
    startupCommand?: string;
}

interface VaultIdentity {
    id: string;
    label: string;
    type: 'password' | 'key' | 'agent';
    secret?: string;
    passphrase?: string;
}

export interface VaultSnippet {
    id: string;
    name: string;
    command: string;
    description?: string;
}

const state = (key: string) => readStore(key)?.state ?? null;

/**
 * The window's latest servers while they are being saved, or after a save failed. Until they
 * are on disk, whatever is stricter counts: a server marked Production or deleted is that at
 * once, and nothing gets more access from a change that isn't saved.
 */
let unsaved: { hosts: VaultHost[] } | null = null;
const STRICT = { allow: 0, local: 1, never: 2 } as const;

function stricter(saved: VaultHost, next: VaultHost): VaultHost {
    const [a, b] = [dataPolicy(saved, []), dataPolicy(next, [])];
    const allowed = new Set(next.unblockedPaths ?? []);
    return { ...next, production: !!saved.production || !!next.production, aiPolicy: STRICT[a] > STRICT[b] ? a : b, unblockedPaths: (saved.unblockedPaths ?? []).filter((x) => allowed.has(x)) };
}

watchStore('host-storage', {
    before: (value) => {
        const next = value?.state?.hosts;
        unsaved = { hosts: Array.isArray(next) ? next : [] };
        stopWork('the server’s settings changed');
    },
    after: (saved) => {
        if (saved) unsaved = null;
        else notSavedYet();
    },
});
// The window holds the whole list and saves it with its next change; here only the question on closing
accessStore({ unsaved: () => !!unsaved });

export function hostsAndGroups(): { hosts: VaultHost[]; groups: PolicyGroup[] } {
    const s = state('host-storage');
    const hosts: VaultHost[] = Array.isArray(s?.hosts) ? s.hosts : [];
    const groups: PolicyGroup[] = Array.isArray(s?.groups) ? s.groups : [];
    if (!unsaved || !isVaultUnlocked()) return { hosts, groups };
    const next = new Map(unsaved.hosts.map((h) => [h.id, h]));
    return { hosts: hosts.flatMap((h) => (next.has(h.id) ? [stricter(h, next.get(h.id)!)] : [])), groups };
}

function identities(): VaultIdentity[] {
    const s = state('identity-storage');
    return Array.isArray(s?.identities) ? s.identities : [];
}

export function snippets(): VaultSnippet[] {
    const s = state('snippet-storage');
    return Array.isArray(s?.snippets) ? s.snippets.map((x: any) => ({ id: x.id, name: x.name, command: x.command, description: x.description })) : [];
}

/**
 * Saved hosts that log in to this address, port and user. A tab or SFTP session is judged
 * by where it actually connected, not by what the window says it is.
 */
export function hostsForLogin(t: { address: string; port: number; username: string }): VaultHost[] {
    const addr = String(t.address).toLowerCase();
    return hostsAndGroups().hosts.filter((h) => String(h.address).toLowerCase() === addr && (Number(h.port) || 22) === (Number(t.port) || 22) && String(h.username) === String(t.username));
}

export function findHost(idOrLabel: string): VaultHost | undefined {
    const { hosts } = hostsAndGroups();
    return hosts.find((h) => h.id === idOrLabel) ?? hosts.find((h) => h.label === idOrLabel);
}

export function groupPath(groupId: string | undefined, groups: PolicyGroup[]): string | undefined {
    const names: string[] = [];
    const seen = new Set<string>();
    let gid = groupId;
    while (gid && !seen.has(gid)) {
        seen.add(gid);
        const g = groups.find((x) => x.id === gid);
        if (!g) break;
        names.unshift(g.name);
        gid = g.parentId;
    }
    return names.length ? names.join(' / ') : undefined;
}

/**
 * What an agent or model may know about a host. Built field by field from an
 * allowlist, so a field added to Host later is never exposed by accident.
 */
export function publicHost(h: VaultHost, groups: PolicyGroup[], hosts: VaultHost[]) {
    const jump = h.jumpHostId ? hosts.find((x) => x.id === h.jumpHostId) : undefined;
    return {
        id: String(h.id),
        label: String(h.label ?? ''),
        address: String(h.address ?? ''),
        username: String(h.username ?? ''),
        port: Number(h.port) || 22,
        group: groupPath(h.groupId, groups),
        // hosts is what this agent may see: a hidden jump host is mentioned, never named
        via: jump ? String(jump.label) : h.jumpHostId ? 'a host hidden from this agent' : undefined,
        defaultPath: h.defaultPath ? String(h.defaultPath) : undefined,
        forwards: (h.tunnels ?? []).map((t) => ({
            type: t.type,
            localPort: t.type === 'remote' ? undefined : Number(t.srcPort),
            remotePort: t.type === 'remote' ? Number(t.srcPort) : undefined,
            to: t.dstHost ? `${t.dstHost}:${t.dstPort ?? ''}` : undefined,
        })),
    };
}

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

function keyText(secret: string): string | undefined {
    const t = secret.trim();
    if (t.includes('-----BEGIN') || t.startsWith('PuTTY-User-Key-File')) return secret;
    try {
        const p = expandHome(t);
        const st = fs.statSync(p);
        if (st.isFile() && st.size < 64 * 1024) return fs.readFileSync(p, 'utf8');
    } catch {
        /* a missing key file has nothing to leak */
    }
    return undefined;
}

let extraSecrets: () => string[] = () => [];
/** AI keys and agent tokens are added by their owners. */
export function registerSecretSource(fn: () => string[]) {
    const prev = extraSecrets;
    extraSecrets = () => [...prev(), ...fn()];
}

let cache: { at: number; set: SecretSet } | null = null;

/** Every secret ShellLeap knows, for the redactor. Rebuilt at most every 2 seconds. */
export function knownSecrets(): SecretSet {
    if (cache && Date.now() - cache.at < 2000) return cache.set;
    const set = new SecretSet();
    for (const id of identities()) {
        if (id.type === 'password') set.add(id.secret);
        if (id.type === 'key' && id.secret) set.add(keyText(id.secret));
        set.add(id.passphrase);
    }
    typedPasswordValues().forEach((p) => set.add(p));
    for (const h of hostsAndGroups().hosts) for (const v of hostSecretValues(h)) set.add(v);
    extraSecrets().forEach((s) => set.add(s));
    cache = { at: Date.now(), set };
    return set;
}

export function forgetSecretCache() {
    cache = null;
}

function applyIdentity(target: Target, identity: VaultIdentity | undefined) {
    if (!identity) return;
    if (identity.type === 'password') target.password = identity.secret;
    else if (identity.type === 'key') {
        target.privateKey = identity.secret;
        if (identity.passphrase) target.passphrase = identity.passphrase;
    } else if (identity.type === 'agent') target.useAgent = true;
}

/**
 * Connection details for a host, built in the main process. With `forAgent`, the
 * host's agent login replaces its normal one when set.
 */
export function buildTarget(hostId: string, forAgent: boolean, seen: Set<string> = new Set()): Target {
    const { hosts } = hostsAndGroups();
    const ids = identities();
    const host = hosts.find((h) => h.id === hostId);
    if (!host) throw new Error('Host not found');
    const target: Target = { host: host.address, port: Number(host.port) || 22, username: host.username || 'root' };
    const identityId = forAgent && host.agentIdentityId ? host.agentIdentityId : host.identityId;
    applyIdentity(target, identityId ? ids.find((i) => i.id === identityId) : undefined);
    // Never forward the user's SSH agent for agent work: that would hand over every key in it
    if (host.agentForward && !forAgent) target.agentForward = true;
    seen.add(host.id);
    if (host.jumpHostId) {
        if (seen.has(host.jumpHostId)) throw new Error('Jump hosts form a loop');
        target.jumpHost = buildTarget(host.jumpHostId, forAgent, seen);
    }
    return target;
}
