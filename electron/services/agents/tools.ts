import net from 'net';
import { isVaultUnlocked } from '../storage';
import { hostsAndGroups, publicHost, snippets, groupPath, VaultHost } from '../ai/vault';
import { dataPolicy, isProduction, PolicyGroup } from '../ai/policy';
import { redact } from '../ai/redact';
import { knownSecrets } from '../ai/vault';
import { checkReadonly, CommandRejected, pathArguments } from '../ai/commands';
import { audit } from '../ai/audit';
import { Ctx, Json, Tool, ToolRefused, HOST, str, int, schema, effectiveTier, visibleHosts, resolveHost, blocked, requireTier, offerHost, undecidedHost, LOCAL_HOST_ID, loginOf, recheck, standing, during } from './toolkit';
import { workSource } from '../stopWork';
import { notice } from './approvals';
import { maybeRunning } from './changeHelpers';
import { CHANGE_TOOLS, agentForwards, agentShells } from './changes';
import { shellName, undecidedShells } from './terminalTools';
import { callStarted, callUpdated } from './live';

/** What the person chose for this agent on this computer's terminals. */
function localAccess(agent: Ctx['agent']): string {
    const g = agent.grants[LOCAL_HOST_ID];
    if (!g) return 'not decided: the first read_terminal or send_to_terminal asks the person';
    if (g.tier < 1) return 'none';
    if (g.tier === 1) return 'read only';
    return g.auto ? 'full control (typing runs without asking)' : 'ask before changes';
}

/** What the person chose for this agent on this server, in the words Settings uses. */
function accessOf(agent: Ctx['agent'], h: VaultHost, groups: PolicyGroup[]): string {
    const tier = effectiveTier(agent, h, groups);
    if (tier < 1) return 'none (this server does not send data to cloud AI)';
    if (tier === 1) return 'read only';
    return agent.grants[h.id]?.auto ? 'full control (changes run without asking)' : 'ask before changes';
}
import * as files from './files';
import { exec } from './pool';
import * as streams from './streams';

/**
 * Every agent tool call goes through callTool: vault unlocked and agent still allowed,
 * rate limit, host resolved by id or exact name, tier check (with the one-time read
 * approval), the tool itself, redaction of everything returned, size cap, audit.
 * Tools never touch SSH or SFTP except through ./pool and ./files.
 */

const MAX_RESULT = 256 * 1024;
const CMD_TIMEOUT = 30_000;
const CMD_OUTPUT = 128 * 1024;

export { ToolRefused, effectiveTier };

/** Reading needs "Read only" or more on the host, and the host's AI data setting must allow it. */
async function requireRead(ctx: Ctx, host: VaultHost, _toolName: string) {
    const { groups } = hostsAndGroups();
    const tier = effectiveTier(ctx.agent, host, groups);
    if (tier >= 1) return;
    const policy = dataPolicy(host, groups);
    if (policy !== 'allow') throw new ToolRefused(`${host.label} is set to ${policy === 'never' ? 'never send data to AI' : 'only send data to a model on this computer'}, so agents can’t read from it.`);
    throw new ToolRefused(`${ctx.agent.name} may not read from ${host.label}. The person can change this in ShellLeap → Settings → AI and agents.`);
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

const unblocked = (h?: VaultHost) => h?.unblockedPaths ?? [];

const TOOLS: Tool[] = [
    {
        name: 'list_hosts',
        title: 'List hosts',
        description: 'Servers saved in ShellLeap that this agent may use, with id, name, address, user, port, group and port forwards. Never includes passwords or keys. `access` is "read only", "ask before changes" or "full control", as the person set it, or "not decided": the person hasn’t chosen yet; use it in any call and ShellLeap asks them once (Keep off, Read only or Ask before changes). Servers the person turned off, and production servers they haven’t allowed, aren’t listed.',
        tier: 0,
        hostScoped: false,
        input: schema({}),
        run: async (_a, ctx) => {
            const { hosts, all, groups } = visibleHosts(ctx.agent);
            const usable = hosts.map((h) => ({ ...publicHost(h, groups, hosts), access: accessOf(ctx.agent, h, groups), production: isProduction(h, groups) }));
            // Not decided yet: named so the agent can ask for one; no details until the person chooses
            const undecided = all
                .filter((h) => undecidedHost(ctx.agent, h, groups))
                .map((h) => ({ id: String(h.id), label: String(h.label ?? ''), group: groupPath(h.groupId, groups), access: 'not decided' }));
            return [...usable, ...undecided];
        },
    },
    {
        name: 'get_host',
        title: 'Get host',
        description: 'Details of one host: name, address, user, port, group, jump host and port forwards. No credentials.',
        tier: 0,
        hostScoped: true,
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const { groups } = visibleHosts(ctx.agent);
            return { ...publicHost(ctx.host!, groups, visibleHosts(ctx.agent).hosts), access: accessOf(ctx.agent, ctx.host!, groups) };
        },
    },
    {
        name: 'list_groups',
        title: 'List groups',
        description: 'Host groups and how many visible hosts each holds.',
        tier: 0,
        hostScoped: false,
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
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const { groups } = visibleHosts(ctx.agent);
            return publicHost(ctx.host!, groups, visibleHosts(ctx.agent).hosts).forwards;
        },
    },
    {
        name: 'list_snippets',
        title: 'List snippets',
        description: 'Saved command snippets (name and command). Secrets ShellLeap recognises in commands are replaced with [REDACTED].',
        tier: 0,
        hostScoped: false,
        input: schema({}),
        run: async () => snippets().map((s) => ({ name: s.name, command: s.command, description: s.description })),
    },
    {
        name: 'check_reachable',
        title: 'Check reachable',
        description: 'Whether this computer can open a TCP connection to the host’s SSH port. Hosts behind a jump host are not checked directly.',
        tier: 0,
        hostScoped: true,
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
        description: 'This agent’s open log streams and port forwards, and the person’s open terminal tabs (for read_terminal and send_to_terminal): SSH tabs on hosts it can see, and local tabs on this computer, named "This computer (tab N)", unless the person turned this computer off for this agent. The first use of a local tab asks the person once. `undecided_terminals` are tabs on servers the person hasn’t decided on; using one asks them once.',
        tier: 0,
        hostScoped: false,
        input: schema({}),
        run: async (_a, ctx) => ({
            streams: streams.listStreams(ctx.agent.id),
            forwards: agentForwards(ctx.agent.id),
            terminals: agentShells(ctx).map((t) =>
                t.local
                    ? { session_id: t.id, host: shellName(t), host_id: t.host.id, local: true, access: localAccess(ctx.agent) }
                    : { session_id: t.id, host: t.host.label, host_id: t.host.id }
            ),
            // Tabs on servers not decided yet: named, so the agent can ask; using one asks once
            undecided_terminals: undecidedShells(ctx).map((t) => ({ session_id: t.id, host: t.host.label, host_id: t.host.id, access: 'not decided' })),
        }),
    },

    /* ---- tier 1: read ---- */
    {
        name: 'list_dir',
        title: 'List folder',
        description: 'Files in a folder on a host (name, type, size, modified). Up to 1000 entries.',
        tier: 1,
        hostScoped: true,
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
        input: schema({ host: HOST, path: str('Path') }, ['host', 'path']),
        run: (a, ctx) => files.statPath(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx.host)),
        detail: (a) => a.path,
    },
    {
        name: 'read_file',
        title: 'Read file',
        description: 'Text of a file, up to 1 MB. Keys, .env files, credentials and similar are refused by name and folder; secrets ShellLeap recognises inside other files come back as [REDACTED].',
        tier: 1,
        hostScoped: true,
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
        input: schema({ host: HOST, path: str('Log file path') }, ['host', 'path']),
        run: async (a, ctx) => {
            const { s, real } = await files.checked(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx.host));
            await files.checkFollow(ctx.agent.id, ctx.host!.id, s, real, ctx.signal);
            return streams.openStream(ctx.agent.id, ctx.connId, ctx.host!.id, real, standing(ctx, 1));
        },
        detail: (a) => a.path,
    },
    {
        name: 'read_stream',
        title: 'Read followed log',
        description: 'New lines from a stream_log stream. Pass the cursor from the previous call to get only lines after it.',
        tier: 0,
        hostScoped: false,
        input: schema({ stream_id: str('From stream_log'), cursor: int('From the previous read_stream', 0, Number.MAX_SAFE_INTEGER), max_lines: int('Default 200', 1, 2000) }, ['stream_id']),
        run: async (a, ctx) => {
            // Access can drop while a stream runs (production, data policy, grant): stop serving it
            if (!streams.mayReadStream(ctx.agent.id, a.stream_id)) throw new ToolRefused('This agent can no longer read from that host, so the stream was stopped.');
            return streams.readStream(ctx.agent.id, a.stream_id, a.cursor, a.max_lines ?? 200);
        },
    },
    {
        name: 'stop_stream',
        title: 'Stop following log',
        description: 'Stop a stream_log stream.',
        tier: 0,
        hostScoped: false,
        input: schema({ stream_id: str('From stream_log') }, ['stream_id']),
        run: async (a, ctx) => streams.stopStream(ctx.agent.id, a.stream_id),
    },
    {
        name: 'system_info',
        title: 'System info',
        description: 'Kernel, uptime and load, disk use and memory of a host.',
        tier: 1,
        hostScoped: true,
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const parts: Record<string, string> = {};
            for (const [k, cmd] of [['kernel', 'uname -a'], ['uptime', 'uptime'], ['disk', 'df -h'], ['memory', 'free -m'], ['cpus', 'nproc']] as const) {
                const r = await exec(ctx.agent.id, ctx.host!.id, cmd, { timeoutMs: 10_000, maxBytes: 32 * 1024, ...during(ctx) });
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
        input: schema({ host: HOST, limit: int('How many, default 50', 1, 500) }, ['host']),
        run: async (a, ctx) => {
            const opts = { timeoutMs: 10_000, maxBytes: CMD_OUTPUT, ...during(ctx) };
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
        input: schema({ host: HOST, service: str('Unit name, like nginx or nginx.service') }, ['host', 'service']),
        run: async (a, ctx) => {
            if (typeof a.service !== 'string' || !/^[A-Za-z0-9@._:-]{1,128}$/.test(a.service)) throw new ToolRefused('That is not a valid unit name');
            const r = await exec(ctx.agent.id, ctx.host!.id, `systemctl status --no-pager --lines=30 -- '${a.service}'`, { timeoutMs: 10_000, maxBytes: CMD_OUTPUT, ...during(ctx) });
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
        input: schema({ host: HOST }, ['host']),
        run: async (_a, ctx) => {
            const r = await exec(ctx.agent.id, ctx.host!.id, "docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'", { timeoutMs: 15_000, maxBytes: CMD_OUTPUT, ...during(ctx) });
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
            'Run one command from a short read-only list: ls, stat, du, df, find, cat, head, tail, wc, grep, free, uptime, uname, ps aux, ss, netstat, ip addr, systemctl status, journalctl, dmesg and a few more, with their common options. Words may have only letters, digits, spaces and _ / . , : = @ % + -. No pipes, redirects, variables, wildcards or patterns such as a|b. Files on the denied list are refused. For containers use list_containers; to find files by name use search_files; anything else needs run_command. Times out after 30 s; output is capped at 128 KB.',
        tier: 1,
        hostScoped: true,
        input: schema({ host: HOST, command: str('The command, as you would type it') }, ['host', 'command']),
        run: async (a, ctx) => {
            let quoted: string;
            try {
                quoted = checkReadonly(String(a.command ?? ''));
            } catch (e: any) {
                throw new ToolRefused(e instanceof CommandRejected ? e.message : 'That command is not allowed');
            }
            await files.checkPathArgs(ctx.agent.id, ctx.host!.id, String(a.command), pathArguments(String(a.command)), unblocked(ctx.host), ctx.signal);
            const r = await exec(ctx.agent.id, ctx.host!.id, quoted, { timeoutMs: CMD_TIMEOUT, maxBytes: CMD_OUTPUT, ...during(ctx) });
            // Colour codes inside a value would hide it from redaction (which runs on the result)
            return { exit_code: r.code, stdout: stripAnsi(r.stdout), stderr: stripAnsi(r.stderr), truncated: r.truncated || undefined, timed_out: r.timedOut || undefined, ...maybeRunning(r) };
        },
        detail: (a) => String(a.command ?? ''),
    },
];

const ALL: Tool[] = [...TOOLS, ...CHANGE_TOOLS];

function stripAnsi(s: string): string {
    return String(s ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)|\u001b[@-Z\\-_]|\u009b[0-?]*[ -/]*[@-~]/g, '');
}

export function toolList() {
    return ALL.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.input,
        annotations: { title: t.title, readOnlyHint: t.tier <= 1 && !t.changes, destructiveHint: t.tier >= 3 || !!t.needs || !!t.changes, openWorldHint: t.tier >= 1 },
    }));
}

/* ------------------------------------------------------------------ */
/* The choke point                                                     */
/* ------------------------------------------------------------------ */

const calls = new Map<string, number[]>();
const RATE = 60;
const running = new Map<string, number>();
/** Calls in progress, so taking access away also stops what an agent already started. */
const inFlight = new Set<{ ctx: Ctx; stop: AbortController }>();
// A call ends its open question, command or transfer when its signal does
workSource(() => [...inFlight].map((c) => ({ allowed: () => (recheck({ ...c.ctx }), true), stop: () => c.stop.abort() })));

/** How long a stopped call gets to finish by itself, such as asking the server to end a command. */
const UNWIND_MS = 3000;

/**
 * The call's result. A closed connection never answers what is asked of it after that, so a
 * stopped upload could wait for ever, and the agent with it: a stopped call always ends.
 */
function untilStopped<T>(run: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined;
        const onAbort = () => (timer = setTimeout(() => reject(new ToolRefused('Cancelled.')), UNWIND_MS));
        signal.addEventListener('abort', onAbort);
        if (signal.aborted) onAbort();
        run.then(resolve, reject).finally(() => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
        });
    });
}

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
        if (spec.type === 'boolean' && typeof v !== 'boolean') throw new ToolRefused(`"${k}" must be true or false`);
        if (typeof v === 'string' && v.length > (spec.maxLength ?? 8192)) throw new ToolRefused(`"${k}" is too long`);
    }
}

export interface CallResult {
    text: string;
    isError: boolean;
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

export async function callTool(agentId: string, connId: string, name: string, args: Json, cancelled: AbortSignal): Promise<CallResult> {
    // Re-read the registry each call: revoke, pause and lock apply at once
    args = args ?? {};
    const first = blocked(agentId);
    if (!first.agent) return { text: first.why, isError: true };
    const agent = first.agent;

    const t = ALL.find((x) => x.name === name);
    if (!t) return { text: `Unknown tool ${String(name).slice(0, 60)}`, isError: true };

    const now = Date.now();
    const recent = (calls.get(agentId) ?? []).filter((x) => now - x < 60_000);
    if (recent.length >= RATE) return { text: 'Too many calls: at most 60 a minute. Wait a moment.', isError: true };
    recent.push(now);
    calls.set(agentId, recent);
    if ((running.get(agentId) ?? 0) >= 4) return { text: 'At most 4 calls at once. Wait for one to finish.', isError: true };

    const secrets = knownSecrets();
    const stop = new AbortController();
    const signal = AbortSignal.any([cancelled, stop.signal]);
    const ctx: Ctx = { agent, connId, signal, secrets };
    const flight = { ctx, stop };
    let hostLabel: string | undefined;
    const detail = () => {
        if (!t.detail) return undefined;
        try {
            return redact(String(t.detail(args ?? {}) ?? '').slice(0, 300), secrets).text;
        } catch {
            return undefined; // a summary that can't be built is left out
        }
    };
    running.set(agentId, (running.get(agentId) ?? 0) + 1);
    inFlight.add(flight);
    ctx.liveId = callStarted({ agent: agent.name, tool: t.name, title: t.title, host: typeof args.host === 'string' ? args.host.slice(0, 120) : undefined, detail: detail() });
    try {
        validate(t, args);
        if (t.hostScoped) {
            try {
                ctx.host = resolveHost(ctx.agent, args.host);
            } catch (e) {
                if (!(e instanceof ToolRefused) || !(await offerHost(ctx, args.host))) throw e;
                const again = blocked(agentId);
                if (!again.agent) throw new ToolRefused(again.why);
                ctx.agent = again.agent;
                ctx.host = resolveHost(ctx.agent, args.host);
            }
            ctx.login = loginOf(ctx.host);
            hostLabel = ctx.host.label;
            callUpdated(ctx.liveId, { host: hostLabel });
            if (t.tier === 1) await requireRead(ctx, ctx.host, t.name);
            // Change tools never raise access past what was set: the person sets it in Settings
            ctx.need = Math.max(t.tier, t.needs?.(args) ?? 0);
            if (t.tier >= 2) requireTier(ctx.agent, ctx.host, ctx.need);
        }
        // An approval can wait minutes: check again right before anything runs
        recheck(ctx);
        const out = await untilStopped(t.run(args, ctx), signal);
        // Locked or stopped while it ran: what came back is not handed over
        if (signal.aborted || !isVaultUnlocked()) throw new ToolRefused('Stopped: ShellLeap was locked or the call was cancelled.');
        // A line typed in a tab may have closed that tab
        if (!ctx.tab) recheck(ctx);
        const count = { n: 0 };
        // The list again: a secret saved while an approval waited must be caught too (cached for 2 s)
        const clean = redactDeep(out, isVaultUnlocked() ? knownSecrets() : secrets, count);
        let text = typeof clean === 'string' ? clean : JSON.stringify(clean, null, 1);
        if (text.length > MAX_RESULT) text = text.slice(0, MAX_RESULT) + '\n[ShellLeap: result cut at 256 KB]';
        audit({ actor: agent.name, action: `tool:${t.name}`, host: hostLabel ?? ctx.host?.label, detail: detail(), decision: 'allowed', bytes: Buffer.byteLength(text), redactions: count.n });
        callUpdated(ctx.liveId, { endedAt: Date.now(), waiting: false, result: 'ok' });
        return { text, isError: false };
    } catch (err: any) {
        let e = err;
        if (stop.signal.aborted) e = new ToolRefused(`Stopped: the person changed what this agent may do. ${ctx.started || !ctx.need || ctx.need < 2 ? 'Part of it may already be done.' : 'Nothing was done.'}`);
        if (ctx.leftRunning) {
            e = new ToolRefused(`${String(e?.message ?? e)} The server did not confirm that the command ended. It may still be running there.`);
            // Someone just took access away and must not think it is all over
            if (stop.signal.aborted) notice(`A command by “${agent.name}” may still be running on ${hostLabel ?? 'a server'}`, `ShellLeap told the server to stop it, but the server didn’t confirm that it ended. Older servers ignore that request. To be sure, log in and check:\n\n${(detail() ?? t.title).slice(0, 300)}`);
        }
        const refused = e instanceof ToolRefused || e instanceof files.PathRefused;
        const message = redact(String(e?.message || e).slice(0, 1000), isVaultUnlocked() ? knownSecrets() : secrets).text;
        audit({ actor: agent.name, action: `tool:${t.name}`, host: hostLabel ?? ctx.host?.label, detail: detail(), decision: refused ? 'denied' : 'failed', reason: message });
        callUpdated(ctx.liveId, { endedAt: Date.now(), waiting: false, result: refused ? 'refused' : 'failed', reason: message.slice(0, 300) });
        return { text: message, isError: true };
    } finally {
        inFlight.delete(flight);
        running.set(agentId, (running.get(agentId) ?? 1) - 1);
    }
}

export const __test = { effectiveTier, validate, TOOLS: ALL };
