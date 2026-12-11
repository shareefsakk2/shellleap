import fs from 'fs';
import path from 'path';
import { BrowserWindow, ipcMain } from 'electron';
import { dataDir, isVaultUnlocked, passwordWaitMs, verifyMasterPassword, onVaultLock, onVaultUnlock } from '../storage';
import { hostsAndGroups } from '../ai/vault';
import { dataPolicy, isProduction } from '../ai/policy';
import { audit } from '../ai/audit';
import { addAgent, registry, update, GrantTier, AgentRecord, APPROVAL_STRICTNESS, ChangeApproval, approvalOf, isApproval } from './registry';
import { ask, forgetApprovals } from './approvals';
import { effectiveTier } from './tools';
import { activeConnections, closeAgent, closeAll, onPoolChange } from './pool';
import { closeForwardsWhere } from './changes';
import { connectedAgents, disconnect, onServerChange, socketPath, startServer } from './server';
import * as streams from './streams';

/**
 * Settings → AI and agents. Anything that gives agents more access asks for the master
 * password (turning agents on, pairing, production hosts) or a native confirm owned by
 * this process (raising a host's tier, resuming). Taking access away never asks.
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
    const claude = ['claude mcp add --transport stdio --scope user', ...Object.entries(env).map(([k, v]) => `--env ${k}=${q(v)}`), 'shellleap --', q(executable()), q(bridge)].join(' ');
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

function findAgent(id: unknown): AgentRecord {
    const a = registry().agents.find((x) => x.id === id);
    if (!a) throw new Refused('That agent is no longer paired.');
    return a;
}

function cutOff(agentId: string, why: string) {
    disconnect((id) => id === agentId, why);
    streams.endWhere((s) => s.agentId === agentId, why);
    closeAgent(agentId);
    closeForwardsWhere((f) => f.agentId === agentId);
    forgetApprovals(`act:${agentId}:`);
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
            defaultTier: a.defaultTier,
            approval: approvalOf(a),
            grants: Object.fromEntries(hosts.map((h) => [h.id, { ...(a.grants[h.id] ?? {}), effective: effectiveTier(a, h, groups) }])),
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

    handle('agents-enable', ({ on, password }) => {
        if (on) requirePassword(password, 'enable');
        update((r) => {
            r.enabled = !!on;
            if (on) r.paused = false;
        });
        if (!on) {
            disconnect(() => true, 'agent access was turned off');
            streams.endWhere(() => true, 'agent access was turned off');
            closeAll();
        }
        audit({ actor: 'person', action: on ? 'agents:enable' : 'agents:disable', decision: 'allowed' });
    });

    // Fewer approval windows weakens protection, so loosening asks for the master password
    handle('agents-set-approval', ({ agentId, mode, password }) => {
        if (!isApproval(mode)) throw new Refused('Unknown setting');
        const a = registry().agents.find((x) => x.id === agentId && !x.revokedAt);
        if (!a) throw new Refused('No such agent');
        if (APPROVAL_STRICTNESS[mode as ChangeApproval] < APPROVAL_STRICTNESS[approvalOf(a)]) requirePassword(password, 'approval');
        update((r) => {
            const x = r.agents.find((y) => y.id === agentId);
            if (x) x.approval = mode;
        });
        forgetApprovals(`act:${agentId}:`);
        audit({ actor: 'person', action: 'agents:approval', detail: `${a.name}: ${mode}`, decision: 'allowed' });
    });

    handle('agents-pair', ({ name, password, approval }) => {
        requirePassword(password, 'pair');
        const mode: ChangeApproval = isApproval(approval) ? approval : 'every';
        if (!registry().enabled) throw new Refused('Turn on agent access first.');
        const label = String(name || '').trim();
        if (!label) throw new Refused('Give the agent a name, like “Claude Code on laptop”.');
        if (registry().agents.some((a) => !a.revokedAt && a.name.toLowerCase() === label.toLowerCase())) throw new Refused('An agent with that name is already paired.');
        const { agent, token } = addAgent(label, mode);
        audit({ actor: 'person', action: 'agents:pair', detail: `${agent.name} (approval: ${mode})`, decision: 'allowed' });
        return { agentId: agent.id, token, setup: setup(token) };
    });

    handle('agents-revoke', ({ id }) => {
        const a = findAgent(id);
        update((r) => {
            const x = r.agents.find((y) => y.id === a.id);
            if (x && !x.revokedAt) x.revokedAt = new Date().toISOString();
        });
        cutOff(a.id, 'access was revoked');
        audit({ actor: 'person', action: 'agents:revoke', detail: a.name, decision: 'allowed' });
    });

    handle('agents-remove', ({ id }) => {
        const a = findAgent(id);
        cutOff(a.id, 'the agent was removed');
        update((r) => {
            r.agents = r.agents.filter((y) => y.id !== a.id);
        });
        audit({ actor: 'person', action: 'agents:remove', detail: a.name, decision: 'allowed' });
    });

    handle('agents-set-grant', async ({ agentId, hostId, tier, productionAllowed, password }) => {
        const a = findAgent(agentId);
        if (a.revokedAt) throw new Refused('This agent’s access was revoked. Pair it again to give it access.');
        const { hosts, groups } = hostsAndGroups();
        const host = hosts.find((h) => h.id === hostId);
        if (!host) throw new Refused('That host is no longer saved.');
        const want = Number(tier) as GrantTier;
        if (![-1, 0, 1, 2, 3].includes(want)) throw new Refused('Unknown access level.');
        const prod = isProduction(host, groups);
        const cur = a.grants[host.id];
        const curTier = effectiveTier(a, host, groups);
        const allowProd = productionAllowed === undefined ? !!cur?.productionAllowed : !!productionAllowed;

        if (prod && allowProd && !cur?.productionAllowed) requirePassword(password, 'production');
        if (want >= 1 && dataPolicy(host, groups) !== 'allow') throw new Refused(`${host.label} is set not to send data to cloud AI, so agents can only see it in the list.`);
        // Raising access is always confirmed in a native window; the password alone came from the page
        const firstProd = prod && allowProd && !cur?.productionAllowed;
        if (want > curTier || (firstProd && want >= 0)) {
            const words: Record<number, [string, string, string]> = {
                0: ['see', `It will see ${host.label} in its host list (name, address, user and port). It can’t read anything on the server.`, 'Allow'],
                1: ['read from', `It will be able to list folders, read files, follow logs, run read-only commands and read your open terminal tabs on ${host.label} without asking you first. It can’t change anything.`, 'Allow reading'],
                2: ['make changes on', `It can ask to run commands, edit files, transfer files, open port forwards and type in your ${host.label} terminals. Changes ask you in a window like this one, unless you chose otherwise for this agent in Settings. Reading needs no approval.`, 'Allow changes'],
                3: ['delete and run destructive commands on', `It can ask to delete files and run commands that can’t be undone on ${host.label}. Each one is shown to you in red and asked every time. Reading needs no approval.`, 'Allow destructive'],
            };
            const [verb, detail, label] = words[Math.max(0, want)];
            await confirm(
                'Give an agent more access',
                `Let “${a.name}” ${verb} ${host.label}${prod ? ', a production host' : ''}?`,
                detail + (prod ? '\n\nThis is a production host. Agents can’t see it unless you allow it here.' : ''),
                label,
            );
        }
        update((r) => {
            const x = r.agents.find((y) => y.id === a.id);
            if (!x) return;
            x.grants[host.id] = { tier: want, approvedAt: want >= 1 ? new Date().toISOString() : undefined, productionAllowed: prod ? allowProd : undefined };
        });
        forgetApprovals(`act:${a.id}:${host.id}:`);
        if (want < curTier || (prod && !allowProd)) {
            streams.endWhere((s) => s.agentId === a.id && s.hostId === host.id, 'access to the host was reduced');
            if (want < 2 || (prod && !allowProd)) closeForwardsWhere((f) => f.agentId === a.id && f.hostId === host.id);
        }
        audit({ actor: 'person', action: 'agents:grant', host: host.label, detail: `${a.name}: ${want}${prod ? (allowProd ? ' (production allowed)' : ' (production hidden)') : ''}`, decision: 'allowed' });
    });

    handle('agents-set-default', async ({ agentId, tier }) => {
        const a = findAgent(agentId);
        const want = Number(tier);
        if (want !== -1 && want !== 0) throw new Refused('New hosts can be hidden or listed, not more.');
        if (want > a.defaultTier) await confirm('Show hosts to an agent', `Let “${a.name}” see hosts you haven’t set up for it?`, 'It will see their names, addresses, users and ports in its host list, but can’t read anything on them. Production hosts stay hidden.', 'Allow');
        update((r) => {
            const x = r.agents.find((y) => y.id === a.id);
            if (x) x.defaultTier = want as -1 | 0;
        });
        audit({ actor: 'person', action: 'agents:default', detail: `${a.name}: ${want}`, decision: 'allowed' });
    });

    handle('agents-stop-all', () => {
        update((r) => {
            r.paused = true;
        });
        disconnect(() => true, 'Stop all');
        streams.endWhere(() => true, 'Stop all');
        closeForwardsWhere(() => true);
        forgetApprovals('act:');
        closeAll();
        audit({ actor: 'person', action: 'agents:stop-all', decision: 'allowed' });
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
