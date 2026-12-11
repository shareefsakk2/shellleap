import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { SecretSet } from '../services/ai/redact';

/*
 * The agent choke point (tools.callTool) with everything that touches Electron, the
 * vault or SSH replaced by fakes, so the checks themselves run for real: lock, revoke,
 * pause, production, data policy, the one-time read approval, the denied list (through
 * symlinks), command rules, redaction of results and of the audit log, rate limit.
 */

function mock(rel: string, exports: any) {
    const id = require.resolve(rel);
    require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] } as any;
}

/* ---------- fake vault + stores ---------- */
let unlocked = true;
const stores: Record<string, any> = {};
mock('../services/storage', {
    isVaultUnlocked: () => unlocked,
    readStore: (k: string) => (unlocked ? stores[k] ?? null : null),
    writePrivateStore: (k: string, v: any) => (unlocked ? ((stores[k] = JSON.parse(JSON.stringify(v))), true) : false),
    onVaultLock: () => () => {},
    onVaultUnlock: () => () => {},
    dataDir: () => '/nonexistent',
});

type H = { id: string; label: string; address: string; username: string; groupId?: string; production?: boolean; aiPolicy?: any; unblockedPaths?: string[] };
let hosts: H[] = [];
const groups = [{ id: 'g-prod', name: 'Production' }];
mock('../services/ai/vault', {
    hostsAndGroups: () => ({ hosts, groups }),
    publicHost: (h: H) => ({ id: h.id, label: h.label, address: h.address, username: h.username, port: 22, forwards: [] }),
    snippets: () => [{ name: 'db', command: 'PGPASSWORD=secretpw psql -h db' }],
    groupPath: () => undefined,
    knownSecrets: () => {
        const s = new SecretSet();
        s.add('secretpw');
        s.add('pa"ss\\wd');
        return s;
    },
    buildTarget: () => ({}),
});

const audits: any[] = [];
mock('../services/ai/audit', { audit: (e: any) => audits.push(e) });

let answer = false;
let asked = 0;
let onAsk: () => void = () => {};
mock('../services/agents/approvals', {
    ask: async () => {
        asked++;
        onAsk();
        return answer;
    },
    visible: (s: string) => s,
});

/* ---------- fake server: files and commands ---------- */
const FILES: Record<string, string> = {
    '/home/tester/app.log': 'started\nlogin ok password=secretpw\nkey AKIAIOSFODNN7EXAMPLE\n',
    '/home/tester/.ssh/id_rsa': '-----BEGIN OPENSSH PRIVATE KEY-----\nxx\n',
    '/home/tester/.env': 'DB=secretpw\n',
    '/home/tester/cut.txt': 'aaaa secretpw tail\n',
    '/home/tester/quote.txt': 'pw is pa"ss\\wd here\n',
};
const LINKS: Record<string, string> = { '/home/tester/notes.txt': '/home/tester/.ssh/id_rsa' };
const abs = (p: string) => (p.startsWith('/') ? p : `/home/tester/${p}`);
const stat = (p: string) => ({ size: Buffer.byteLength(FILES[p]), mode: 0o100644, mtime: 0, uid: 1000, gid: 1000, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false });
const fakeSftp = {
    realpath: (p: string, cb: any) => cb(null, LINKS[abs(p)] ?? abs(p)),
    stat: (p: string, cb: any) => (FILES[p] !== undefined ? cb(null, stat(p)) : cb({ code: 2 })),
    open: (p: string, _m: string, cb: any) => cb(null, Buffer.from(p)),
    read: (h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: any) => {
        const data = Buffer.from(FILES[h.toString()]).subarray(pos, pos + len);
        data.copy(buf, off);
        cb(null, data.length);
    },
    close: (_h: any, cb: any) => cb(),
    readdir: (_p: string, cb: any) => cb(null, []),
};
const ran: string[] = [];
mock('../services/agents/pool', {
    sftp: async () => fakeSftp,
    exec: async (_a: string, _h: string, cmd: string) => {
        ran.push(cmd);
        return { stdout: 'out secretpw\n', stderr: '', code: 0, truncated: false, timedOut: false };
    },
    spawn: async () => () => {},
});

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { callTool } = require('../services/agents/tools') as typeof import('../services/agents/tools');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { addAgent, update, registry } = require('../services/agents/registry') as typeof import('../services/agents/registry');

let agentId = '';
const call = (name: string, args: any = {}) => callTool(agentId, 'conn-1', name, args, new AbortController().signal);

beforeEach(() => {
    unlocked = true;
    answer = false;
    asked = 0;
    onAsk = () => {};
    audits.length = 0;
    ran.length = 0;
    for (const k of Object.keys(stores)) delete stores[k];
    stores['agent-registry'] = { enabled: true, paused: false, agents: [] };
    hosts = [
        { id: 'h-stg', label: 'staging', address: '10.0.0.5', username: 'tester' },
        { id: 'h-prod', label: 'web-prod-01', address: '10.0.0.9', username: 'tester', groupId: 'g-prod' },
        { id: 'h-never', label: 'vault-box', address: '10.0.0.7', username: 'tester', aiPolicy: 'never' },
    ];
    // A new agent each test, so the per-agent rate limit doesn't carry over
    agentId = addAgent('Test agent').agent.id;
});

const grant = (hostId: string, g: any) =>
    update((r) => {
        r.agents.find((a) => a.id === agentId)!.grants[hostId] = g;
    });

test('locked, disabled, paused and revoked agents get nothing', async () => {
    unlocked = false;
    assert.match((await call('list_hosts')).text, /locked/);
    unlocked = true;
    update((r) => (r.paused = true));
    assert.match((await call('list_hosts')).text, /paused/);
    update((r) => ((r.paused = false), (r.enabled = false)));
    assert.match((await call('list_hosts')).text, /no longer has access/);
    update((r) => ((r.enabled = true), (r.agents[0].revokedAt = 'now')));
    assert.match((await call('list_hosts')).text, /no longer has access/);
});

test('production hosts are hidden until allowed, and still need the data policy', async () => {
    const list = JSON.parse((await call('list_hosts')).text);
    assert.deepEqual(list.map((h: any) => h.label).sort(), ['staging', 'vault-box']);
    assert.match((await call('read_file', { host: 'web-prod-01', path: 'app.log' })).text, /No host/);
    grant('h-prod', { tier: 1, productionAllowed: true });
    // Production defaults to "never send": visible, but no reading
    const r = await call('read_file', { host: 'h-prod', path: 'app.log' });
    assert.equal(r.isError, true);
    assert.match(r.text, /never send data/);
    hosts[1].aiPolicy = 'allow';
    assert.equal((await call('read_file', { host: 'h-prod', path: 'app.log' })).isError, false);
});

test('first read asks once; Deny refuses, Allow is remembered', async () => {
    let r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, true);
    assert.equal(asked, 1);
    assert.ok(audits.some((a) => a.action === 'agent:read-access' && a.decision === 'denied'));
    answer = true;
    r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, false);
    assert.equal(registry().agents.find((a) => a.id === agentId)!.grants['h-stg'].tier, 1);
    answer = false;
    r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, false);
    assert.equal(asked, 2, 'not asked again after Allow');
});

test('an explicit list-only grant refuses reads without asking', async () => {
    grant('h-stg', { tier: 0 });
    const r = await call('tail_log', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
});

test('a "never" host can be listed but not read, even with a read grant', async () => {
    grant('h-never', { tier: 1 });
    const r = await call('read_file', { host: 'vault-box', path: 'app.log' });
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
});

test('secrets in results are redacted', async () => {
    grant('h-stg', { tier: 1 });
    const r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, false);
    assert.doesNotMatch(r.text, /secretpw|AKIAIOSFODNN7EXAMPLE/);
    assert.match(r.text, /\[REDACTED/);
    const s = await call('list_snippets');
    assert.doesNotMatch(s.text, /secretpw/);
});

test('denied files are refused, including through a symlink', async () => {
    grant('h-stg', { tier: 1 });
    for (const path of ['.ssh/id_rsa', 'notes.txt', '.env']) {
        const r = await call('read_file', { host: 'staging', path });
        assert.equal(r.isError, true, path);
        assert.match(r.text, /Refused/, path);
    }
    hosts[0].unblockedPaths = ['/home/tester/.env'];
    assert.equal((await call('read_file', { host: 'staging', path: '.env' })).isError, false);
});

test('run_readonly: command rules and denied path arguments run nothing', async () => {
    grant('h-stg', { tier: 1 });
    for (const command of ['cat app.log | sh', 'rm -rf /', 'cat .ssh/id_rsa', 'grep -r x notes.txt', 'cat $(id)']) {
        const r = await call('run_readonly', { host: 'staging', command });
        assert.equal(r.isError, true, command);
    }
    assert.deepEqual(ran, []);
    const ok = await call('run_readonly', { host: 'staging', command: 'grep secretpw app.log' });
    assert.equal(ok.isError, false);
    assert.doesNotMatch(ok.text, /secretpw/);
    const last = audits.at(-1);
    assert.doesNotMatch(String(last.detail), /secretpw/, 'audit detail is redacted');
});

test('arguments are checked and names must be unambiguous', async () => {
    assert.match((await call('get_host', { host: 'staging', extra: 1 })).text, /Unknown argument/);
    assert.match((await call('tail_log', { host: 'staging', path: 'x', lines: 99999 })).text, /whole number/);
    hosts.push({ id: 'h-stg2', label: 'staging', address: '10.0.0.6', username: 'tester' });
    assert.match((await call('get_host', { host: 'staging' })).text, /More than one/);
    assert.equal((await call('get_host', { host: 'h-stg2' })).isError, false);
});

test('rate limit: 60 calls a minute', async () => {
    for (let i = 0; i < 60; i++) assert.equal((await call('list_groups')).isError, false);
    assert.match((await call('list_groups')).text, /Too many calls/);
});

test('service names are validated before anything runs', async () => {
    grant('h-stg', { tier: 1 });
    const r = await call('service_status', { host: 'staging', service: "nginx'; reboot; '" });
    assert.equal(r.isError, true);
    assert.deepEqual(ran, []);
});

test('bad arguments get their real message and an audit row', async () => {
    grant('h-stg', { tier: 1 });
    const r = await call('read_file', { host: 'staging' });
    assert.match(r.text, /Missing "path"/);
    assert.ok(audits.some((a) => a.action === 'tool:read_file' && a.decision === 'denied'));
    const n = await call('read_file', { host: 'staging', path: 5 });
    assert.match(n.text, /must be text/);
});

test('a short read never ends on part of a secret', async () => {
    grant('h-stg', { tier: 1 });
    for (let n = 5; n <= 14; n++) {
        const r = await call('read_file', { host: 'staging', path: 'cut.txt', max_bytes: n });
        assert.equal(r.isError, false);
        const text = JSON.parse(r.text).text as string;
        assert.ok(!/secr|ecret|retpw|s$|se$|sec$/.test(text.replace('aaaa ', '')), `${n}: ${text}`);
    }
});

test('secrets with quotes or backslashes are redacted before JSON escaping', async () => {
    grant('h-stg', { tier: 1 });
    const r = await call('read_file', { host: 'staging', path: 'quote.txt' });
    assert.doesNotMatch(r.text, /pa\\?"ss/);
    assert.match(r.text, /REDACTED/);
});

test('nothing runs when access is stopped while the approval was open', async () => {
    answer = true;
    onAsk = () => update((r) => (r.paused = true));
    const r = await call('run_readonly', { host: 'staging', command: 'ls' });
    assert.equal(r.isError, true);
    assert.match(r.text, /paused/);
    assert.deepEqual(ran, []);
});
