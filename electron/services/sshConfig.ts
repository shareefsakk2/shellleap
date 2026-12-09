import { ipcMain, app } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';

/**
 * Reads an OpenSSH client config (~/.ssh/config) and resolves each concrete host alias
 * the way `ssh` would: blocks are walked in file order and, for single-value options,
 * the first value seen wins (so an early `Host *` beats a later specific block).
 */

export interface SshConfigTunnel {
    type: 'local' | 'remote' | 'dynamic';
    srcPort: number;
    dstHost?: string;
    dstPort?: number;
}

export interface SshConfigJump {
    /** Set when the jump host is itself a concrete alias in the config. */
    alias?: string;
    address: string;
    user: string;
    port: number;
    identityFile?: string;
    identityFileExists?: boolean;
}

export interface SshConfigEntry {
    alias: string;
    address: string;
    user: string;
    /** True when no User was set and the local user name is used (as ssh does). */
    userDefaulted: boolean;
    port: number;
    identityFile?: string;
    identityFileExists?: boolean;
    jump?: SshConfigJump;
    agentForward: boolean;
    tunnels: SshConfigTunnel[];
    /** Forwards that could not be represented (unix sockets, remote SOCKS). */
    skippedForwards: string[];
}

interface Line {
    key: string; // lower-case keyword
    args: string[];
}

interface Block {
    /** null = options before the first Host line (apply to every host). */
    patterns: string[] | null;
    /** Match blocks are not evaluated; their options never apply. */
    match?: boolean;
    lines: Line[];
}

export interface ParseOptions {
    home?: string;
    localUser?: string;
}

const MAX_INCLUDE_DEPTH = 16;

/** Split arguments, honouring double and single quotes. */
function splitArgs(s: string): string[] {
    const out: string[] = [];
    let cur = '';
    let quote: string | null = null;
    let has = false;
    for (const ch of s) {
        if (quote) {
            if (ch === quote) quote = null;
            else cur += ch;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
            has = true;
        } else if (/\s/.test(ch)) {
            if (has || cur) out.push(cur);
            cur = '';
            has = false;
        } else {
            cur += ch;
            has = true;
        }
    }
    if (has || cur) out.push(cur);
    return out;
}

function parseLine(raw: string): Line | null {
    const t = raw.trim();
    if (!t || t.startsWith('#')) return null;
    const m = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.*)$/.exec(t);
    if (!m) return null;
    // Drop a trailing comment that is outside quotes ("Port 22 # ssh")
    let rest = m[2];
    let q: string | null = null;
    for (let i = 0; i < rest.length; i++) {
        const ch = rest[i];
        if (q) {
            if (ch === q) q = null;
        } else if (ch === '"' || ch === "'") q = ch;
        else if (ch === '#' && (i === 0 || /\s/.test(rest[i - 1]))) {
            rest = rest.slice(0, i);
            break;
        }
    }
    return { key: m[1].toLowerCase(), args: splitArgs(rest.trim()) };
}

function expandTilde(p: string, home: string) {
    if (p === '~') return home;
    if (p.startsWith('~/')) return path.join(home, p.slice(2));
    return p;
}

function globToRegex(glob: string) {
    const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${esc}$`, 'i');
}

/** Files named by an Include argument; `*` and `?` are honoured in the last path segment. */
function includeFiles(arg: string, baseDir: string, home: string): string[] {
    let p = expandTilde(arg, home);
    if (!path.isAbsolute(p)) p = path.join(baseDir, p);
    const dir = path.dirname(p);
    const name = path.basename(p);
    if (!/[*?]/.test(name)) return fs.existsSync(p) ? [p] : [];
    try {
        const re = globToRegex(name);
        return fs
            .readdirSync(dir)
            // Like a shell glob, `*` does not pick up dot-files unless the pattern starts with a dot
            .filter((f) => re.test(f) && (!f.startsWith('.') || name.startsWith('.')))
            .sort()
            .map((f) => path.join(dir, f))
            .filter((f) => {
                try {
                    return fs.statSync(f).isFile();
                } catch {
                    return false;
                }
            });
    } catch {
        return [];
    }
}

/**
 * Read a config file into blocks. Include is expanded in place: lines of the included
 * file belong to the current block until the included file starts a Host of its own.
 */
function readBlocks(file: string, baseDir: string, home: string, blocks: Block[], depth: number, seen: Set<string>) {
    if (depth > MAX_INCLUDE_DEPTH) return;
    const real = (() => {
        try {
            return fs.realpathSync(file);
        } catch {
            return file;
        }
    })();
    if (seen.has(real)) return;
    seen.add(real);
    const text = fs.readFileSync(file, 'utf8');
    for (const raw of text.split(/\r?\n/)) {
        const line = parseLine(raw);
        if (!line) continue;
        if (line.key === 'host') {
            blocks.push({ patterns: line.args.filter(Boolean), lines: [] });
        } else if (line.key === 'match') {
            // "Match all" behaves like "Host *"; any other criteria are not evaluated
            const all = line.args.length === 1 && line.args[0].toLowerCase() === 'all';
            blocks.push(all ? { patterns: ['*'], lines: [] } : { patterns: [], match: true, lines: [] });
        } else if (line.key === 'include') {
            const scope = blocks[blocks.length - 1];
            const before = blocks.length;
            for (const arg of line.args) {
                for (const f of includeFiles(arg, baseDir, home)) {
                    try {
                        readBlocks(f, baseDir, home, blocks, depth + 1, seen);
                    } catch {
                        /* unreadable include: ignore like ssh does for missing ones */
                    }
                }
            }
            // Host lines inside the included file end there: later lines belong to this file's block again
            if (blocks.length !== before) blocks.push({ patterns: scope.patterns, match: scope.match, lines: [] });
        } else {
            blocks[blocks.length - 1].lines.push(line);
        }
    }
    seen.delete(real);
}

function hostMatches(patterns: string[], name: string): boolean {
    let matched = false;
    for (const p of patterns) {
        for (const sub of p.split(',')) {
            if (!sub) continue;
            const neg = sub.startsWith('!');
            const pat = neg ? sub.slice(1) : sub;
            if (globToRegex(pat).test(name)) {
                if (neg) return false;
                matched = true;
            }
        }
    }
    return matched;
}

const isConcrete = (p: string) => !!p && !/[*?!,]/.test(p);

interface Resolved {
    hostName?: string;
    user?: string;
    port?: number;
    identityFile?: string;
    proxyJump?: string;
    forwardAgent?: boolean;
    forwards: { key: string; args: string[] }[];
}

function resolve(blocks: Block[], name: string): Resolved {
    const r: Resolved = { forwards: [] };
    for (const b of blocks) {
        if (b.match) continue;
        if (b.patterns && !hostMatches(b.patterns, name)) continue;
        for (const { key, args } of b.lines) {
            const v = args[0];
            if (v === undefined) continue;
            switch (key) {
                case 'hostname':
                    if (r.hostName === undefined) r.hostName = v;
                    break;
                case 'user':
                    if (r.user === undefined) r.user = v;
                    break;
                case 'port':
                    if (r.port === undefined) {
                        const n = parseInt(v, 10);
                        if (n > 0 && n < 65536) r.port = n;
                    }
                    break;
                case 'identityfile':
                    if (r.identityFile === undefined) r.identityFile = v;
                    break;
                case 'proxyjump':
                    if (r.proxyJump === undefined) r.proxyJump = v;
                    break;
                case 'forwardagent':
                    if (r.forwardAgent === undefined) r.forwardAgent = v.toLowerCase() === 'yes' || v.toLowerCase() === 'true';
                    break;
                case 'localforward':
                case 'remoteforward':
                case 'dynamicforward':
                    r.forwards.push({ key, args });
                    break;
            }
        }
    }
    return r;
}

/** "[::1]:80", "host:80", "host/80", "80" → { host?, port } */
function splitHostPort(s: string): { host?: string; port?: number } | null {
    let m = /^\[([^\]]+)\][:/](\d+)$/.exec(s);
    if (m) return { host: m[1], port: +m[2] };
    m = /^(.*)[:/](\d+)$/.exec(s);
    if (m && !m[1].includes(':')) return { host: m[1] || undefined, port: +m[2] };
    if (/^\d+$/.test(s)) return { port: +s };
    return null;
}

const validPort = (n?: number) => !!n && n > 0 && n < 65536;
const isSocket = (s?: string) => !!s && s.includes('/') && !/^[^/]*\/\d+$/.test(s);

function parseForward(key: string, args: string[]): SshConfigTunnel | string {
    const text = `${key === 'localforward' ? 'LocalForward' : key === 'remoteforward' ? 'RemoteForward' : 'DynamicForward'} ${args.join(' ')}`;
    if (key === 'dynamicforward') {
        const listen = splitHostPort(args[0]);
        if (!listen || !validPort(listen.port)) return text;
        return { type: 'dynamic', srcPort: listen.port! };
    }
    if (args.length < 2) return text; // remote SOCKS (RemoteForward port) or malformed
    if (isSocket(args[0]) || isSocket(args[1])) return text;
    const listen = splitHostPort(args[0]);
    const dest = splitHostPort(args[1]);
    if (!listen || !dest || !dest.host || !validPort(listen.port) || !validPort(dest.port)) return text;
    return { type: key === 'localforward' ? 'local' : 'remote', srcPort: listen.port!, dstHost: dest.host, dstPort: dest.port! };
}

function expandTokens(p: string, vars: { home: string; localUser: string; host: string; user: string; port: number; alias: string }) {
    const out = p.replace(/%([%dulhrpn])/g, (_m, c: string) => {
        switch (c) {
            case '%':
                return '%';
            case 'd':
                return vars.home;
            case 'u':
                return vars.localUser;
            case 'l':
                return os.hostname();
            case 'h':
                return vars.host;
            case 'r':
                return vars.user;
            case 'p':
                return String(vars.port);
            case 'n':
                return vars.alias;
        }
        return _m;
    });
    return expandTilde(out, vars.home);
}

function parseJumpSpec(spec: string): { user?: string; host: string; port?: number } | null {
    let s = spec.split(',')[0].trim();
    if (!s || s.toLowerCase() === 'none') return null;
    s = s.replace(/^ssh:\/\//i, '');
    let user: string | undefined;
    const at = s.lastIndexOf('@');
    if (at >= 0) {
        user = s.slice(0, at) || undefined;
        s = s.slice(at + 1);
    }
    let m = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
    if (m) return { user, host: m[1], port: m[2] ? +m[2] : undefined };
    m = /^([^:]+)(?::(\d+))?$/.exec(s);
    if (m) return { user, host: m[1], port: m[2] ? +m[2] : undefined };
    return { user, host: s };
}

/** Parse a config file and return one entry per concrete host alias. */
export function parseSshConfig(file: string, opts: ParseOptions = {}): SshConfigEntry[] {
    const home = opts.home || os.homedir();
    let localUser = opts.localUser || '';
    if (!localUser) {
        try {
            localUser = os.userInfo().username;
        } catch {
            localUser = process.env.USER || process.env.USERNAME || 'root';
        }
    }
    const blocks: Block[] = [{ patterns: null, lines: [] }];
    readBlocks(file, path.dirname(file), home, blocks, 0, new Set());

    const aliases: string[] = [];
    for (const b of blocks) {
        if (b.match || !b.patterns) continue;
        // A Host line with a negation is still a pattern list; take its positive concrete names
        for (const p of b.patterns) if (isConcrete(p) && !aliases.includes(p)) aliases.push(p);
    }
    const aliasSet = new Set(aliases);

    const exists = (p: string) => {
        try {
            return fs.statSync(p).isFile();
        } catch {
            return false;
        }
    };

    const build = (name: string) => {
        const r = resolve(blocks, name);
        const address = r.hostName ? expandTokens(r.hostName, { home, localUser, host: name, user: '', port: 22, alias: name }) : name;
        const user = r.user || localUser;
        const port = r.port || 22;
        const identityFile = r.identityFile && r.identityFile.toLowerCase() !== 'none'
            ? expandTokens(r.identityFile, { home, localUser, host: address, user, port, alias: name })
            : undefined;
        return { r, address, user, port, identityFile };
    };

    return aliases.map((alias) => {
        const { r, address, user, port, identityFile } = build(alias);
        const tunnels: SshConfigTunnel[] = [];
        const skippedForwards: string[] = [];
        for (const f of r.forwards) {
            const t = parseForward(f.key, f.args);
            if (typeof t === 'string') skippedForwards.push(t);
            else tunnels.push(t);
        }
        let jump: SshConfigJump | undefined;
        const spec = r.proxyJump ? parseJumpSpec(r.proxyJump) : null;
        if (spec) {
            const j = build(spec.host);
            jump = {
                alias: aliasSet.has(spec.host) ? spec.host : undefined,
                address: j.address,
                user: spec.user || j.user,
                port: spec.port || j.port,
                identityFile: j.identityFile,
                identityFileExists: j.identityFile ? exists(j.identityFile) : undefined,
            };
        }
        return {
            alias,
            address,
            user,
            userDefaulted: !r.user,
            port,
            identityFile,
            identityFileExists: identityFile ? exists(identityFile) : undefined,
            jump,
            agentForward: !!r.forwardAgent,
            tunnels,
            skippedForwards,
        };
    });
}

export function setupSshConfigHandlers() {
    ipcMain.handle('ssh-config-read', async (_event, { path: file }: { path?: string } = {}) => {
        try {
            const home = app.getPath('home');
            const target = file ? expandTilde(file, home) : path.join(home, '.ssh', 'config');
            if (!fs.existsSync(target)) return { success: false, error: `No SSH config at ${target}` };
            const entries = parseSshConfig(target, { home });
            return { success: true, path: target, entries };
        } catch (e: any) {
            return { success: false, error: e?.message || 'Could not read the SSH config' };
        }
    });
}
