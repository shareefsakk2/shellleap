import net from 'net';
import { isVaultUnlocked } from '../storage';
import { hostsAndGroups, publicHost, snippets, groupPath, VaultHost } from '../ai/vault';
import { dataPolicy, isProduction, PolicyGroup } from '../ai/policy';
import { redact } from '../ai/redact';
import { knownSecrets } from '../ai/vault';
import { checkReadonly, CommandRejected, pathArguments } from '../ai/commands';
import { audit } from '../ai/audit';
import { AgentRecord, registry, update, GrantTier } from './registry';
import { ask } from './approvals';
import * as files from './files';
import { exec } from './pool';
import * as streams from './streams';

/**
 * Every agent tool call goes through callTool: vault unlocked and agent still allowed,
 * rate limit, host resolved by id or exact name, tier check (with the one-time read
 * approval), the tool itself, redaction of everything returned, size cap, audit.
 * Tools never touch SSH or SFTP except through ./pool and ./files.
 */

export class ToolRefused extends Error {}

const MAX_RESULT = 256 * 1024;
const CMD_TIMEOUT = 30_000;
const CMD_OUTPUT = 128 * 1024;

type Json = Record<string, any>;

interface Ctx {
    agent: AgentRecord;
    connId: string;
    signal: AbortSignal;
    secrets: ReturnType<typeof knownSecrets>;
    host?: VaultHost;
}

interface Tool {
    name: string;
    title: string;
    description: string;
    /** 0 app data, 1 read on the host. */
    tier: 0 | 1;
    /** Takes a `host` argument. */
    hostScoped: boolean;
    readOnly: true;
    input: Json;
    run: (args: Json, ctx: Ctx) => Promise<unknown>;
    /** Short audit text; already-redacted values only. */
    detail?: (args: Json) => string;
}

const str = (description: string) => ({ type: 'string', description });
const int = (description: string, min: number, max: number) => ({ type: 'integer', description, minimum: min, maximum: max });
const schema = (props: Json, required: string[] = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
const HOST = str('Host id or exact name, from list_hosts');

/* ------------------------------------------------------------------ */
/* Access                                                              */
/* ------------------------------------------------------------------ */

/** What this agent may do on this host: -1 nothing (hidden), 0 see it, 1 read. */
export function effectiveTier(agent: AgentRecord, host: VaultHost, groups: PolicyGroup[]): GrantTier {
    const grant = agent.grants[host.id];
    if (isProduction(host, groups) && !grant?.productionAllowed) return -1;
    const tier = grant ? grant.tier : isProduction(host, groups) ? -1 : agent.defaultTier;
    if (tier >= 1 && dataPolicy(host, groups) !== 'allow') return 0;
    return tier;
}

function visibleHosts(agent: AgentRecord) {
    const { hosts, groups } = hostsAndGroups();
    return { hosts: hosts.filter((h) => effectiveTier(agent, h, groups) >= 0), all: hosts, groups };
}

function resolveHost(agent: AgentRecord, ref: unknown): VaultHost {
    if (typeof ref !== 'string' || !ref.trim()) throw new ToolRefused('Give a host id or name from list_hosts.');
    const { hosts } = visibleHosts(agent);
    const byId = hosts.find((h) => h.id === ref);
    if (byId) return byId;
    const named = hosts.filter((h) => h.label === ref);
    if (named.length > 1) throw new ToolRefused(`More than one host is named "${ref}". Use its id from list_hosts.`);
    if (!named.length) throw new ToolRefused(`No host "${ref}" is available to this agent. Call list_hosts.`);
    return named[0];
}

/** Tier 1 on a tier 0 host: ask once; the answer is remembered until revoked. */
async function requireRead(ctx: Ctx, host: VaultHost, toolName: string) {
    const { groups } = hostsAndGroups();
    const tier = effectiveTier(ctx.agent, host, groups);
    if (tier >= 1) return;
    const policy = dataPolicy(host, groups);
    if (policy !== 'allow') throw new ToolRefused(`${host.label} is set to ${policy === 'never' ? 'never send data to AI' : 'only send data to a model on this computer'}, so agents can’t read from it.`);
    if (ctx.agent.grants[host.id]?.tier === 0) throw new ToolRefused(`${ctx.agent.name} may only see ${host.label}, not read from it. Change this in ShellLeap → Settings → AI and agents.`);
    const ok = await ask({
        key: `read:${ctx.agent.id}:${host.id}`,
        title: 'Agent wants to read from a server',
        message: `Allow “${ctx.agent.name}” to read from ${host.label}?`,
        detail: `It asked to use ${toolName}. With read access it can list folders, read files, follow logs and run read-only commands on ${host.label} (${host.username}@${host.address}). It can’t change anything. Saved passwords and keys are never shared.\n\nShellLeap remembers this until you change it in Settings → AI and agents.`,
        allowLabel: 'Allow reading',
    });
    if (!ok) {
        audit({ actor: ctx.agent.name, action: 'agent:read-access', host: host.label, decision: 'denied' });
        throw new ToolRefused(`The person using ShellLeap didn’t allow read access to ${host.label}.`);
    }
    const r = update((reg) => {
        const a = reg.agents.find((x) => x.id === ctx.agent.id);
        if (a) a.grants[host.id] = { ...(a.grants[host.id] ?? {}), tier: 1, approvedAt: new Date().toISOString() };
    });
    ctx.agent = r.agents.find((x) => x.id === ctx.agent.id) ?? ctx.agent;
    audit({ actor: ctx.agent.name, action: 'agent:read-access', host: host.label, decision: 'approved' });
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

const unblocked = (h?: VaultHost) => h?.unblockedPaths ?? [];

const TOOLS: Tool[] = [
    {
        name: 'list_hosts',
        title: 'List hosts',
        description: 'Servers saved in ShellLeap that this agent may use, with id, name, address, user, port, group and port forwards. Never includes passwords or keys. `access` is "list" or "read".',
        tier: 0,
        hostScoped: false,
        readOnly: true,
        input: schema({}),
        run: async (_a, ctx) => {
            const { hosts, groups } = visibleHosts(ctx.agent);
            return hosts.map((h) => ({ ...publicHost(h, groups, hosts), access: effectiveTier(ctx.agent, h, groups) >= 1 ? 'read' : 'list', production: isProduction(h, groups) }));
        },
    },
    {
        name: 'get_host',
        title: 'Get host',
        description: 'Details of one host: name, address, user, port, group, jump host and port forwards. No credentials.',
        tier: 0,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const { groups } = visibleHosts(ctx.agent);
            return { ...publicHost(ctx.host!, groups, visibleHosts(ctx.agent).hosts), access: effectiveTier(ctx.agent, ctx.host!, groups) >= 1 ? 'read' : 'list' };
        },
    },
    {
        name: 'list_groups',
        title: 'List groups',
        description: 'Host groups and how many visible hosts each holds.',
        tier: 0,
        hostScoped: false,
        readOnly: true,
        input: schema({}),
        run: async (_a, ctx) => {
            const { hosts, groups } = visibleHosts(ctx.agent);
            const counts = new Map<string, number>();
            hosts.forEach((h) => h.groupId && counts.set(h.groupId, (counts.get(h.groupId) ?? 0) + 1));
            return groups.filter((g) => counts.has(g.id)).map((g) => ({ path: groupPath(g.id, groups), hosts: counts.get(g.id) }));
        },
    },
    {
        name: 'list_forwards',
        title: 'List port forwards',
        description: 'Port forwards saved for a host.',
        tier: 0,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const { groups } = visibleHosts(ctx.agent);
            return publicHost(ctx.host!, groups, visibleHosts(ctx.agent).hosts).forwards;
        },
    },
    {
        name: 'list_snippets',
        title: 'List snippets',
        description: 'Saved command snippets (name and command). Secrets in commands are replaced with [REDACTED].',
        tier: 0,
        hostScoped: false,
        readOnly: true,
        input: schema({}),
        run: async () => snippets().map((s) => ({ name: s.name, command: s.command, description: s.description })),
    },
    {
        name: 'check_reachable',
        title: 'Check reachable',
        description: 'Whether this computer can open a TCP connection to the host’s SSH port. Hosts behind a jump host are not checked directly.',
        tier: 0,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const h = ctx.host!;
            if (h.jumpHostId) return { reachable: null, note: 'Reached through a jump host; not checked directly.' };
            const port = Number(h.port) || 22;
            const started = Date.now();
            const ok = await new Promise<string | true>((resolve) => {
                const s = net.connect({ host: h.address, port, timeout: 5000 });
                s.once('connect', () => (s.destroy(), resolve(true)));
                s.once('timeout', () => (s.destroy(), resolve('timed out after 5 s')));
                s.once('error', (e: any) => resolve(e.code || e.message));
            });
            return ok === true ? { reachable: true, ms: Date.now() - started } : { reachable: false, reason: ok };
        },
    },
    {
        name: 'list_sessions',
        title: 'List my sessions',
        description: 'This agent’s open log streams.',
        tier: 0,
        hostScoped: false,
        readOnly: true,
        input: schema({}),
        run: async (_a, ctx) => streams.listStreams(ctx.agent.id),
    },

    /* ---- tier 1: read ---- */
    {
        name: 'list_dir',
        title: 'List folder',
        description: 'Files in a folder on a host (name, type, size, modified). Up to 1000 entries.',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, path: str('Folder path; relative paths start in the login’s home folder') }, ['host', 'path']),
        run: (a, ctx) => files.listDir(ctx.agent.id, ctx.host!.id, a.path),
        detail: (a) => a.path,
    },
    {
        name: 'stat',
        title: 'File info',
        description: 'Type, size, permissions and modified time of a path.',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, path: str('Path') }, ['host', 'path']),
        run: (a, ctx) => files.statPath(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx.host)),
        detail: (a) => a.path,
    },
    {
        name: 'read_file',
        title: 'Read file',
        description: 'Text of a file, up to 1 MB. Keys, .env files, credentials and similar are refused; secrets inside other files come back as [REDACTED].',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, path: str('File path'), max_bytes: int('Read at most this many bytes (default and limit 1 MB)', 1, files.MAX_READ) }, ['host', 'path']),
        run: async (a, ctx) => {
            // Read up to the limit, redact, then cut: a cut must never land inside a secret
            const r = await files.readFile(ctx.agent.id, ctx.host!.id, a.path, files.MAX_READ, unblocked(ctx.host));
            const want = a.max_bytes ?? files.MAX_READ;
            const red = redact(r.text, ctx.secrets).text;
            if (Buffer.byteLength(red) <= want) return { ...r, text: red };
            let cut = Buffer.from(red).subarray(0, want).toString('utf8').replace(/\uFFFD$/, '');
            // Don't end on part of a [REDACTED…] marker
            const open = cut.lastIndexOf('[REDACTED');
            if (open !== -1 && !cut.slice(open).includes(']')) cut = cut.slice(0, open);
            return { ...r, truncated: true, text: cut };
        },
        detail: (a) => a.path,
    },
    {
        name: 'search_files',
        title: 'Search file names',
        description: 'Find files whose name contains some text, under a folder (up to 4 levels deep, 300 results).',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, path: str('Folder to search under'), name: str('Part of the file name, case-insensitive'), max_depth: int('Folder depth, default 4', 1, 6) }, ['host', 'path', 'name']),
        run: (a, ctx) => files.searchFiles(ctx.agent.id, ctx.host!.id, a.path, a.name, a.max_depth ?? 4),
        detail: (a) => `${a.path} *${a.name}*`,
    },
    {
        name: 'tail_log',
        title: 'Tail log',
        description: 'Last lines of a log file (default 100, up to 2000).',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, path: str('Log file path'), lines: int('How many lines', 1, 2000) }, ['host', 'path']),
        run: (a, ctx) => files.tailFile(ctx.agent.id, ctx.host!.id, a.path, a.lines ?? 100, unblocked(ctx.host)),
        detail: (a) => a.path,
    },
    {
        name: 'stream_log',
        title: 'Follow log',
        description: 'Start following a log file. Returns a stream_id; call read_stream to get new lines and stop_stream when done. Streams stop by themselves after 10 minutes or 4 MB.',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, path: str('Log file path') }, ['host', 'path']),
        run: async (a, ctx) => {
            const { real } = await files.checked(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx.host));
            return streams.openStream(ctx.agent.id, ctx.connId, ctx.host!.id, real);
        },
        detail: (a) => a.path,
    },
    {
        name: 'read_stream',
        title: 'Read followed log',
        description: 'New lines from a stream_log stream. Pass the cursor from the previous call to get only lines after it.',
        tier: 0,
        hostScoped: false,
        readOnly: true,
        input: schema({ stream_id: str('From stream_log'), cursor: int('From the previous read_stream', 0, Number.MAX_SAFE_INTEGER), max_lines: int('Default 200', 1, 2000) }, ['stream_id']),
        run: async (a, ctx) => {
            // Access can drop while a stream runs (production, data policy, grant): stop serving it
            const hostId = streams.streamHost(ctx.agent.id, a.stream_id);
            if (hostId) {
                const { hosts, groups } = hostsAndGroups();
                const h = hosts.find((x) => x.id === hostId);
                if (!h || effectiveTier(ctx.agent, h, groups) < 1) {
                    streams.stopStream(ctx.agent.id, a.stream_id);
                    throw new ToolRefused('This agent can no longer read from that host, so the stream was stopped.');
                }
            }
            return streams.readStream(ctx.agent.id, a.stream_id, a.cursor, a.max_lines ?? 200);
        },
    },
    {
        name: 'stop_stream',
        title: 'Stop following log',
        description: 'Stop a stream_log stream.',
        tier: 0,
        hostScoped: false,
        readOnly: true,
        input: schema({ stream_id: str('From stream_log') }, ['stream_id']),
        run: async (a, ctx) => streams.stopStream(ctx.agent.id, a.stream_id),
    },
    {
        name: 'system_info',
        title: 'System info',
        description: 'Kernel, uptime and load, disk use and memory of a host.',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const parts: Record<string, string> = {};
            for (const [k, cmd] of [['kernel', 'uname -a'], ['uptime', 'uptime'], ['disk', 'df -h'], ['memory', 'free -m'], ['cpus', 'nproc']] as const) {
                const r = await exec(ctx.agent.id, ctx.host!.id, cmd, { timeoutMs: 10_000, maxBytes: 32 * 1024, signal: ctx.signal });
                parts[k] = (r.stdout || r.stderr).trim();
            }
            return parts;
        },
    },
    {
        name: 'list_processes',
        title: 'List processes',
        description: 'Processes sorted by CPU use (top 50 by default).',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, limit: int('How many, default 50', 1, 500) }, ['host']),
        run: async (a, ctx) => {
            const opts = { timeoutMs: 10_000, maxBytes: CMD_OUTPUT, signal: ctx.signal };
            let r = await exec(ctx.agent.id, ctx.host!.id, 'ps aux --sort=-%cpu', opts);
            // BusyBox and BSD ps have no --sort: plain list instead
            if (r.code !== 0) r = await exec(ctx.agent.id, ctx.host!.id, 'ps aux', opts);
            if (r.code !== 0) r = await exec(ctx.agent.id, ctx.host!.id, 'ps', opts);
            const lines = (r.stdout || r.stderr).split('\n');
            return lines.slice(0, (a.limit ?? 50) + 1).join('\n');
        },
    },
    {
        name: 'service_status',
        title: 'Service status',
        description: 'systemctl status of one service.',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, service: str('Unit name, like nginx or nginx.service') }, ['host', 'service']),
        run: async (a, ctx) => {
            if (typeof a.service !== 'string' || !/^[A-Za-z0-9@._:-]{1,128}$/.test(a.service)) throw new ToolRefused('That is not a valid unit name');
            const r = await exec(ctx.agent.id, ctx.host!.id, `systemctl status --no-pager --lines=30 -- '${a.service}'`, { timeoutMs: 10_000, maxBytes: CMD_OUTPUT, signal: ctx.signal });
            return { exit_code: r.code, output: (r.stdout + r.stderr).trim() };
        },
        detail: (a) => String(a.service),
    },
    {
        name: 'list_containers',
        title: 'List containers',
        description: 'Docker containers on a host (running and stopped).',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const r = await exec(ctx.agent.id, ctx.host!.id, "docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'", { timeoutMs: 15_000, maxBytes: CMD_OUTPUT, signal: ctx.signal });
            if (r.code !== 0) return { error: (r.stderr || 'docker is not available').trim() };
            return r.stdout
                .trim()
                .split('\n')
                .filter(Boolean)
                .map((l) => {
                    const [name, image, status, ports] = l.split('\t');
                    return { name, image, status, ports };
                });
        },
    },
    {
        name: 'run_readonly',
        title: 'Run read-only command',
        description:
            'Run one read-only command (ls, cat, grep, journalctl, systemctl status, docker ps, df, ss...). No pipes, redirects, variables or wildcards; options that write or run programs are refused, as are files on the denied list. Times out after 30 s; output is capped at 128 KB.',
        tier: 1,
        hostScoped: true,
        readOnly: true,
        input: schema({ host: HOST, command: str('The command, as you would type it') }, ['host', 'command']),
        run: async (a, ctx) => {
            let quoted: string;
            try {
                quoted = checkReadonly(String(a.command ?? ''));
            } catch (e: any) {
                throw new ToolRefused(e instanceof CommandRejected ? e.message : 'That command is not allowed');
            }
            await files.checkPathArgs(ctx.agent.id, ctx.host!.id, pathArguments(String(a.command)), unblocked(ctx.host));
            const r = await exec(ctx.agent.id, ctx.host!.id, quoted, { timeoutMs: CMD_TIMEOUT, maxBytes: CMD_OUTPUT, signal: ctx.signal });
            return { exit_code: r.code, stdout: r.stdout, stderr: r.stderr, truncated: r.truncated || undefined, timed_out: r.timedOut || undefined };
        },
        detail: (a) => String(a.command ?? ''),
    },
];

export function toolList() {
    return TOOLS.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.input,
        annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, openWorldHint: t.tier >= 1 },
    }));
}

/* ------------------------------------------------------------------ */
/* The choke point                                                     */
/* ------------------------------------------------------------------ */

const calls = new Map<string, number[]>();
const RATE = 60;
const running = new Map<string, number>();

/** Light argument check against the declared schema: types, required, no extras. */
function validate(t: Tool, args: Json) {
    if (args === undefined) args = {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ToolRefused('Arguments must be an object');
    const props = t.input.properties as Json;
    for (const k of Object.keys(args)) if (!(k in props)) throw new ToolRefused(`Unknown argument "${k}"`);
    for (const k of t.input.required as string[]) if (args[k] === undefined || args[k] === null || args[k] === '') throw new ToolRefused(`Missing "${k}"`);
    for (const [k, v] of Object.entries(args)) {
        const spec = props[k];
        if (spec.type === 'string' && typeof v !== 'string') throw new ToolRefused(`"${k}" must be text`);
        if (spec.type === 'integer' && (!Number.isInteger(v) || v < spec.minimum || v > spec.maximum)) throw new ToolRefused(`"${k}" must be a whole number from ${spec.minimum} to ${spec.maximum}`);
        if (typeof v === 'string' && v.length > 8192) throw new ToolRefused(`"${k}" is too long`);
    }
}

export interface CallResult {
    text: string;
    isError: boolean;
}

/** Why this agent can't make calls right now, or null. Read fresh every time. */
function blocked(agentId: string): { why: string; agent?: AgentRecord } {
    if (!isVaultUnlocked()) return { why: 'ShellLeap is locked. Ask the person to unlock it.' };
    const reg = registry();
    const agent = reg.agents.find((a) => a.id === agentId);
    if (!reg.enabled || !agent || agent.revokedAt) return { why: 'This agent no longer has access to ShellLeap.' };
    if (reg.paused) return { why: 'Agent access is paused in ShellLeap (Stop all).' };
    return { why: '', agent };
}

/** Redact every string in a result before it becomes JSON, so escaping can't hide a secret. */
function redactDeep(v: unknown, secrets: ReturnType<typeof knownSecrets>, count: { n: number }): unknown {
    if (typeof v === 'string') {
        const r = redact(v, secrets);
        count.n += r.total;
        return r.text;
    }
    if (Array.isArray(v)) return v.map((x) => redactDeep(x, secrets, count));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, secrets, count)]));
    return v;
}

export async function callTool(agentId: string, connId: string, name: string, args: Json, signal: AbortSignal): Promise<CallResult> {
    // Re-read the registry each call: revoke, pause and lock apply at once
    args = args ?? {};
    const first = blocked(agentId);
    if (!first.agent) return { text: first.why, isError: true };
    const agent = first.agent;

    const t = TOOLS.find((x) => x.name === name);
    if (!t) return { text: `Unknown tool ${String(name).slice(0, 60)}`, isError: true };

    const now = Date.now();
    const recent = (calls.get(agentId) ?? []).filter((x) => now - x < 60_000);
    if (recent.length >= RATE) return { text: 'Too many calls: at most 60 a minute. Wait a moment.', isError: true };
    recent.push(now);
    calls.set(agentId, recent);
    if ((running.get(agentId) ?? 0) >= 4) return { text: 'At most 4 calls at once. Wait for one to finish.', isError: true };

    const secrets = knownSecrets();
    const ctx: Ctx = { agent, connId, signal, secrets };
    let hostLabel: string | undefined;
    const detail = () => {
        if (!t.detail) return undefined;
        try {
            return redact(String(t.detail(args ?? {}) ?? '').slice(0, 300), secrets).text;
        } catch {
            return undefined;
        }
    };
    running.set(agentId, (running.get(agentId) ?? 0) + 1);
    try {
        validate(t, args);
        if (t.hostScoped) {
            ctx.host = resolveHost(agent, args.host);
            hostLabel = ctx.host.label;
            if (t.tier >= 1) await requireRead(ctx, ctx.host, t.name);
        }
        // An approval can wait minutes: check again right before anything runs
        const again = blocked(agentId);
        if (!again.agent) throw new ToolRefused(again.why);
        if (signal.aborted) throw new ToolRefused('Cancelled.');
        const out = await t.run(args, ctx);
        // Locked or stopped while it ran: what came back is not handed over
        if (signal.aborted || !isVaultUnlocked()) throw new ToolRefused('Stopped: ShellLeap was locked or the call was cancelled.');
        const count = { n: 0 };
        const clean = redactDeep(out, secrets, count);
        let text = typeof clean === 'string' ? clean : JSON.stringify(clean, null, 1);
        if (text.length > MAX_RESULT) text = text.slice(0, MAX_RESULT) + '\n[ShellLeap: result cut at 256 KB]';
        audit({ actor: agent.name, action: `tool:${t.name}`, host: hostLabel, detail: detail(), decision: 'allowed', bytes: Buffer.byteLength(text), redactions: count.n });
        return { text, isError: false };
    } catch (e: any) {
        const refused = e instanceof ToolRefused || e instanceof files.PathRefused;
        const message = redact(String(e?.message || e).slice(0, 1000), secrets).text;
        audit({ actor: agent.name, action: `tool:${t.name}`, host: hostLabel, detail: detail(), decision: refused ? 'denied' : 'failed', reason: message });
        return { text: message, isError: true };
    } finally {
        running.set(agentId, (running.get(agentId) ?? 1) - 1);
    }
}

export const __test = { effectiveTier, validate, TOOLS };
