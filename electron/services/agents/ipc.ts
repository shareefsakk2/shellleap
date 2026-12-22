import fs from 'fs';
import path from 'path';
import { BrowserWindow, ipcMain } from 'electron';
import { dataDir, isVaultUnlocked, passwordWaitMs, verifyMasterPassword, onVaultLock, onVaultUnlock } from '../storage';
import { hostsAndGroups } from '../ai/vault';
import { dataPolicy, isProduction } from '../ai/policy';
import { audit } from '../ai/audit';
import { addAgent, lower, registry, update, Registry, AgentRecord, AccessLevel, HostGrant, grantFor, isAccessLevel } from './registry';
import { ask, forgetApprovals, notice } from './approvals';
import { NOT_SAVED } from '../stopWork';
import { effectiveTier } from './tools';
import { localHost, LOCAL_HOST_ID } from './toolkit';
import { LOCAL_LABEL } from '../shells';
import { activeConnections, onPoolChange } from './pool';
import { connectedAgents, onServerChange, socketPath, startServer } from './server';
import * as streams from './streams';
import { liveCalls } from './live';

/**
 * Settings → AI and agents. Anything that gives agents more access asks for the master
 * password (turning agents on, pairing, production hosts, Full control) or a native confirm
 * owned by this process (raising a server's level, resuming). Taking access away never asks.
 *
 * Each agent has one level per server: Off, Read only, Ask before changes, Full control.
 */

class Refused extends Error {}

const BRIDGE = 'mcp-bridge.js';

/** Keep a copy of the bridge in the data folder, so its path survives updates and AppImage remounts. */
export function installBridge(): string {
    const dest = path.join(dataDir(), BRIDGE);
    try {
        const src = fs.readFileSync(path.join(__dirname, '..', '..', BRIDGE));
        const have = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
        if (!have || !have.equals(src)) fs.writeFileSync(dest, src, { mode: 0o600 });
        fs.chmodSync(dest, 0o600);
    } catch (e: any) {
        console.error('[Agents] could not install the bridge:', e.message);
    }
    return dest;
}

function executable(): string {
    return process.env.APPIMAGE || process.execPath;
}

function setup(token: string) {
    const bridge = path.join(dataDir(), BRIDGE);
    const env = { ELECTRON_RUN_AS_NODE: '1', SHELLLEAP_SOCKET: socketPath(), SHELLLEAP_TOKEN: token };
    const q = (s: string) => (process.platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`);
    // The name goes before the --env options: claude mcp add reads --env as taking several values
    const claude = ['claude mcp add --transport stdio --scope user shellleap', ...Object.entries(env).map(([k, v]) => `--env ${k}=${q(v)}`), '--', q(executable()), q(bridge)].join(' ');
    const json = JSON.stringify({ mcpServers: { shellleap: { type: 'stdio', command: executable(), args: [bridge], env } } }, null, 2);
    return { claude, json };
}

function requirePassword(password: unknown, what: string) {
    if (passwordWaitMs() > 0) throw new Refused('Too many wrong passwords. Wait a moment and try again.');
    if (!verifyMasterPassword(String(password || ''))) {
        audit({ actor: 'person', action: `agents:${what}`, decision: 'denied', reason: 'wrong master password' });
        throw new Refused('That master password is incorrect.');
    }
}

async function confirm(title: string, message: string, detail: string, allowLabel: string) {
    const ok = await ask({ key: `confirm:${Date.now()}:${Math.random()}`, title, message, detail, allowLabel });
    if (!ok) throw new Refused('Not changed.');
}

const LEVEL_NAME: Record<AccessLevel, string> = { off: 'Off', read: 'Read only', ask: 'Ask before changes', full: 'Full control' };
const LEVEL_RANK: Record<AccessLevel, number> = { off: 0, read: 1, ask: 2, full: 3 };

/** The level a stored grant stands for. Older grants (list only, change, destructive) map to the nearest one. */
function levelOf(grant: HostGrant | undefined): AccessLevel | 'unset' {
    if (!grant) return 'unset';
    if (grant.tier < 1) return 'off';
    if (grant.tier === 1) return 'read';
    return grant.auto ? 'full' : 'ask';
}

/** What the person is agreeing to, in the native confirm. */
function levelDetail(level: AccessLevel, host: string): string {
    if (host === LOCAL_LABEL) {
        if (level === 'read') return 'It can read what your local terminal tabs show. It can’t type in them. Agents never get file access on this computer.';
        if (level === 'ask') return 'It can read your local terminal tabs without asking. Every time it wants to type in one, a window like this one shows you exactly what first, in red if it can’t be undone.';
        if (level === 'full')
            return 'It can type and run anything in your local terminal tabs without asking, deletes and commands that can’t be undone included. They run as you, with your files and keys, and in whatever a tab is logged into (ssh, sudo). Every action is still written to the activity log.';
    }
    if (level === 'read') return `It can list folders, read files, follow logs, run commands from a short read-only list and read your open ${host} terminal tabs. ShellLeap refuses anything else. That is a safeguard, not a guarantee: for a server that matters, use a login that has only read permission.`;
    if (level === 'ask') return `It can read without asking. Every change (commands, edits, uploads, port forwards, typing in your terminals) opens a window like this one first, in red if it can’t be undone.`;
    if (level === 'full') return `It can read and change anything on ${host}, including deleting files and running commands that can’t be undone, without asking you. Every action is still written to the activity log.`;
    return '';
}

function findAgent(id: unknown): AgentRecord {
    const a = registry().agents.find((x) => x.id === id);
    if (!a) throw new Refused('That agent is no longer paired.');
    return a;
}

/**
 * Every way of taking agent access away goes through here: the lower access is in force and the
 * work it no longer allows is stopped before anything is saved (see services/stopWork.ts).
 */
function takeAway(fn: (r: Registry) => void, why: string, entry: { action: string; host?: string; detail?: string }) {
    if (!isVaultUnlocked()) throw new Refused('ShellLeap is locked, so agents can’t do anything now. Unlock it to change this.');
    const saved = lower(fn, why);
    audit({ actor: 'person', ...entry, decision: 'allowed', reason: saved ? undefined : 'in force, but could not be saved' });
    if (saved) return;
    notice('Agent access was lowered, but not saved', NOT_SAVED);
    throw new Refused(NOT_SAVED);
}

function status() {
    if (!isVaultUnlocked()) return { locked: true };
    const reg = registry();
    const { hosts, groups } = hostsAndGroups();
    return {
        locked: false,
        enabled: reg.enabled,
        paused: reg.paused,
        agents: reg.agents.map((a) => ({
            id: a.id,
            name: a.name,
            hint: a.hint,
            createdAt: a.createdAt,
            lastUsedAt: a.lastUsedAt,
            revokedAt: a.revokedAt,
            access: Object.fromEntries(
                [...hosts.filter((h) => h.id !== LOCAL_HOST_ID), localHost()].map((h) => [h.id, !a.grants[h.id] ? 'unset' : effectiveTier(a, h, groups) >= 1 ? levelOf(a.grants[h.id]) : 'off'])
            ),
        })),
        hosts: hosts.map((h) => ({ id: h.id, label: h.label, address: h.address, production: isProduction(h, groups), policy: dataPolicy(h, groups) })),
        connected: connectedAgents(),
        hostConnections: activeConnections(),
        streams: streams.activeStreamCount(),
    };
}

function handle(channel: string, fn: (args: any) => any) {
    ipcMain.handle(channel, async (_e, args) => {
        try {
            const out = await fn(args ?? {});
            return { ok: true, ...(out ?? {}), status: status() };
        } catch (e: any) {
            return { ok: false, error: e instanceof Refused ? e.message : e?.message || String(e) };
        }
    });
}

let pending: NodeJS.Timeout | null = null;
function broadcast() {
    if (pending) return;
    pending = setTimeout(() => {
        pending = null;
        const s = status();
        for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('agents-changed', s);
    }, 250);
}

export function setupAgentHandlers() {
    installBridge();
    try {
        startServer();
    } catch (e: any) {
        console.error('[Agents] could not start:', e.message);
    }
    onServerChange(broadcast);
    onPoolChange(broadcast);
    onVaultLock(broadcast);
    onVaultUnlock(broadcast);

    handle('agents-status', () => ({}));
    handle('agents-activity', () => ({ calls: liveCalls() }));

    handle('agents-enable', ({ on, password }) => {
        if (!on) return takeAway((r) => void (r.enabled = false), 'agent access was turned off', { action: 'agents:disable' });
        requirePassword(password, 'enable');
        update((r) => {
            r.enabled = true;
            r.paused = false;
        });
        audit({ actor: 'person', action: 'agents:enable', decision: 'allowed' });
    });

    handle('agents-pair', async ({ name, password, access }) => {
        requirePassword(password, 'pair');
        if (!registry().enabled) throw new Refused('Turn on agent access first.');
        const label = String(name || '').trim();
        if (!label) throw new Refused('Give the agent a name, like “Claude Code on laptop”.');
        if (registry().agents.some((a) => !a.revokedAt && a.name.toLowerCase() === label.toLowerCase())) throw new Refused('An agent with that name is already paired.');
        // The master password above covers production servers and Full control; the native window confirms the choices
        const { hosts, groups } = hostsAndGroups();
        const grants: Record<string, HostGrant> = {};
        const lines: string[] = [];
        for (const h of [...hosts.filter((x) => x.id !== LOCAL_HOST_ID), localHost()]) {
            const level = (access ?? {})[h.id];
            if (level === undefined || level === 'unset') continue;
            if (!isAccessLevel(level)) throw new Refused('Unknown access level.');
            if (level === 'off') {
                grants[h.id] = { tier: -1 };
                continue;
            }
            if (dataPolicy(h, groups) !== 'allow') throw new Refused(`${h.label} is set not to send data to cloud AI, so agents can’t use it.`);
            const prod = isProduction(h, groups);
            grants[h.id] = grantFor(level, prod);
            lines.push(`${h.label}${prod ? ' (production)' : ''}: ${LEVEL_NAME[level]}`);
        }
        if (lines.length) await confirm('Pair an agent', `Give “${label}” this access?`, lines.join('\n') + '\n\nFor any other server, the agent’s first request asks you. You can change this any time on the agent’s card.', 'Pair');
        const { agent, token } = addAgent(label, grants);
        audit({ actor: 'person', action: 'agents:pair', detail: `${agent.name}${lines.length ? ` (${lines.join(', ')})` : ''}`, decision: 'allowed' });
        return { agentId: agent.id, token, setup: setup(token) };
    });

    handle('agents-revoke', ({ id }) => {
        const a = findAgent(id);
        const at = new Date().toISOString();
        takeAway((r) => r.agents.forEach((x) => x.id === a.id && !x.revokedAt && (x.revokedAt = at)), 'access was revoked', { action: 'agents:revoke', detail: a.name });
    });

    handle('agents-remove', ({ id }) => {
        const a = findAgent(id);
        takeAway((r) => void (r.agents = r.agents.filter((y) => y.id !== a.id)), 'the agent was removed', { action: 'agents:remove', detail: a.name });
    });

    handle('agents-set-grant', async ({ agentId, hostId, level, password }) => {
        const a = findAgent(agentId);
        if (a.revokedAt) throw new Refused('This agent’s access was revoked. Pair it again to give it access.');
        if (level === 'unset') {
            // "Ask me first": forget the choice; the agent's next request naming this server asks
            forgetApprovals(`act:${a.id}:${hostId}:`);
            takeAway((r) => r.agents.forEach((x) => x.id === a.id && delete x.grants[String(hostId)]), 'access to the server was reduced', { action: 'agents:grant', detail: `${a.name}: ask first` });
            return;
        }
        if (!isAccessLevel(level)) throw new Refused('Unknown access level.');
        const { hosts, groups } = hostsAndGroups();
        // "This computer" (local terminal tabs) is set like a server, but is never a saved one
        const host = hostId === LOCAL_HOST_ID ? localHost() : hosts.find((h) => h.id === hostId);
        if (!host) throw new Refused('That server is no longer saved.');
        const prod = isProduction(host, groups);
        const curGrant = a.grants[host.id];
        // What the agent can use now (a hidden server counts as Off), and what is stored
        const cur: AccessLevel = effectiveTier(a, host, groups) >= 1 ? (levelOf(curGrant) as AccessLevel) : 'off';
        const stored = levelOf(curGrant);
        if (level === stored && (level !== 'ask' || curGrant!.tier >= 3)) return;

        if (level !== 'off' && dataPolicy(host, groups) !== 'allow') throw new Refused(`${host.label} is set not to send data to cloud AI, so agents can’t use it.`);
        if (LEVEL_RANK[level] > LEVEL_RANK[cur] && (prod || level === 'full')) requirePassword(password, prod ? 'production' : 'full-control');
        // Raising access is always confirmed in a native window; the password alone came from the page
        if (LEVEL_RANK[level] > LEVEL_RANK[cur]) {
            await confirm(
                'Give an agent more access',
                `Set “${a.name}” to ${LEVEL_NAME[level]} on ${host.label}${prod ? ', a production server' : ''}?`,
                levelDetail(level, host.label),
                LEVEL_NAME[level],
            );
            // The window may have been open for minutes: what was confirmed must still be true
            const now = hostId === LOCAL_HOST_ID ? localHost() : hostsAndGroups().hosts.find((h) => h.id === hostId);
            const same = now && isProduction(now, groups) === prod && dataPolicy(now, groups) === 'allow' && findAgent(agentId).revokedAt === a.revokedAt && levelOf(findAgent(agentId).grants[host.id]) === stored;
            if (!same) throw new Refused('The server or the agent changed while this was open, so nothing was changed. Try again.');
        }
        const set = (r: Registry) => {
            const x = r.agents.find((y) => y.id === a.id);
            if (x) x.grants[host.id] = level === 'off' ? { tier: -1 } : grantFor(level, prod);
        };
        const entry = { action: 'agents:grant', host: host.label, detail: `${a.name}: ${LEVEL_NAME[level]}` };
        forgetApprovals(`act:${a.id}:${host.id}:`);
        if (LEVEL_RANK[level] <= LEVEL_RANK[cur]) return takeAway(set, 'access to the server was reduced', entry);
        update(set);
        audit({ actor: 'person', ...entry, decision: 'allowed' });
    });

    handle('agents-stop-all', () => {
        takeAway((r) => void (r.paused = true), 'Stop all', { action: 'agents:stop-all' });
    });

    handle('agents-resume', async () => {
        if (!registry().paused) return;
        await confirm('Resume agent access', 'Let paired agents connect again?', 'Agents get back the access you set for them. Revoked agents stay revoked.', 'Resume');
        update((r) => {
            r.paused = false;
        });
        audit({ actor: 'person', action: 'agents:resume', decision: 'allowed' });
    });
}
