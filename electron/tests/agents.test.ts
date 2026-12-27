import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { SecretSet } from '../services/ai/redact';

/*
 * The agent choke point (tools.callTool) with everything that touches Electron, the
 * vault or SSH replaced by fakes, so the checks themselves run for real: lock, revoke,
 * pause, production, data policy, Off by default, the denied list (through
 * symlinks), command rules, redaction of results and of the audit log, rate limit.
 */

function mock(rel: string, exports: any) {
    const id = require.resolve(rel);
    require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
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
    watchStore: () => {},
    originNow: (known = {}) => known,
    sameOrigin: () => true,
});

type H = { id: string; label: string; address: string; username: string; groupId?: string; production?: boolean; agentForward?: boolean; aiPolicy?: any; unblockedPaths?: string[] };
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
    hostsForLogin: (t: any) => hosts.filter((h) => h.address === t.address && h.username === t.username && (t.port ?? 22) === 22),
});

const audits: any[] = [];
mock('../services/ai/audit', { audit: (e: any) => audits.push(e) });

let answer = false;
let asked = 0;
/** The first-use question: index of the button the person clicks, or -1 for no answer. */
let pick = -1;
let chosen = 0;
let onAsk: () => void = () => {};
const asks: any[] = [];
mock('../services/agents/approvals', {
    ask: async (o: any) => {
        asked++;
        asks.push(o);
        onAsk();
        return answer;
    },
    askWhy: async (o: any) => {
        asked++;
        asks.push(o);
        onAsk();
        return answer ? 'allowed' : 'denied';
    },
    ANSWER_MESSAGE: { denied: 'The person using ShellLeap clicked Deny.', 'no-answer': 'Nobody answered.', busy: 'Busy.', 'no-window': 'No window.', 'too-big': 'Too big.', cancelled: 'Cancelled.', 'recently-denied': 'Recently denied.' },
    visible: (s: string) => s,
    forgetApprovals: () => {},
    rememberedApprovals: () => [],
    notice: () => {},
    choose: async () => (chosen++, pick),
    // A 768px-high laptop screen
    dialogLineBudget: () => 24,
    fitsOnScreen: (m: string, d: string) => require('../services/agents/diff').screenLines(m) + require('../services/agents/diff').screenLines(d) <= 24,
});

/* ---------- the person's terminal tabs ---------- */
const typed: string[] = [];
mock('../services/ssh', {
    openShells: () => [{ id: 'tab-1', address: '10.0.0.5', port: 22, username: 'tester', label: 'staging' }],
    shellBuffer: (id: string) => (id === 'tab-1' ? '\u001b[32m$\u001b[0m export PGPASSWORD=secretpw\r\n$ ls\r\nfile\r\n' : null),
    shellWrite: (id: string, d: string) => (id === 'tab-1' ? (typed.push(d), true) : false),
});
/* ---------- the person's local terminal tabs (node-pty) ---------- */
const typedLocal: string[] = [];
let localTabs = ['loc-1'];
mock('../services/pty', {
    openLocalShells: () => localTabs.map((id) => ({ id, label: 'This computer' })),
    isLocalShell: (id: string) => localTabs.includes(id),
    localShellBuffer: (id: string) => (localTabs.includes(id) ? '$ export AWS_SECRET=secretpw\r\n$ ls\r\nnotes\r\n' : null),
    localShellWrite: (id: string, d: string) => (localTabs.includes(id) ? (typedLocal.push(d), true) : false),
    tapLocalShell: () => () => {},
});
mock('../services/ai/gateway', { scanLocalFiles: () => [] });

/* ---------- fake server: files and commands ---------- */
const FILES: Record<string, string> = {
    '/home/tester/app.log': 'started\nlogin ok password=secretpw\nkey AKIAIOSFODNN7EXAMPLE\n',
    '/home/tester/.ssh/id_rsa': '-----BEGIN OPENSSH PRIVATE KEY-----\nxx\n',
    '/home/tester/.env': 'DB=secretpw\n',
    '/home/tester/cut.txt': 'aaaa secretpw tail\n',
    '/home/tester/quote.txt': 'pw is pa"ss\\wd here\n',
};
const LINKS: Record<string, string> = { '/home/tester/notes.txt': '/home/tester/.ssh/id_rsa' };
const abs = (p: string) => require('path').posix.normalize(p.startsWith('/') ? p : `/home/tester/${p}`);
const DIRS = new Set(['/', '/home', '/home/tester', '/home/tester/.ssh']);
const stat = (p: string) => ({ size: Buffer.byteLength(FILES[p]), mode: 0o100644, mtime: 0, uid: 1000, gid: 1000, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false });
const kind = (dir: boolean, link: boolean) => ({ size: 0, mode: 0o40755, mtime: 0, uid: 1000, gid: 1000, isFile: () => false, isDirectory: () => dir, isSymbolicLink: () => link });
const removed: string[] = [];
const fakeSftp = {
    realpath: (p: string, cb: any) => cb(null, LINKS[abs(p)] ?? abs(p)),
    stat: (p: string, cb: any) => (FILES[p] !== undefined ? cb(null, stat(p)) : cb({ code: 2 })),
    lstat: (p: string, cb: any) => (LINKS[p] ? cb(null, kind(false, true)) : DIRS.has(p) ? cb(null, kind(true, false)) : FILES[p] !== undefined ? cb(null, stat(p)) : cb({ code: 2 })),
    open: (p: string, m: string, ...rest: any[]) => {
        if (m.includes('w')) FILES[p] = '';
        rest[rest.length - 1](null, Buffer.from(p));
    },
    write: (h: Buffer, data: Buffer, off: number, len: number, _pos: number, cb: any) => {
        FILES[h.toString()] += data.subarray(off, off + len).toString();
        cb();
    },
    chmod: (_p: string, _m: number, cb: any) => cb(),
    ext_openssh_rename: (a: string, b: string, cb: any) => {
        FILES[b] = FILES[a];
        delete FILES[a];
        cb();
    },
    unlink: (p: string, cb: any) => (removed.push(p), cb()),
    rmdir: (p: string, cb: any) => (removed.push(p), cb()),
    mkdir: (p: string, cb: any) => (DIRS.add(p), cb()),
    read: (h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: any) => {
        const data = Buffer.from(FILES[h.toString()]).subarray(pos, pos + len);
        data.copy(buf, off);
        cb(null, data.length);
    },
    close: (_h: any, cb: any) => cb(),
    readdir: (_p: string, cb: any) => cb(null, []),
};
const ran: string[] = [];
/** What the login shell answers when asked what it is. */
const SAYS = "a & echo b;c'd\n";
const LINUX = SAYS + 'Linux\n/home/tester\n';
let shellSays = LINUX;
mock('../services/agents/pool', {
    sftp: async () => fakeSftp,
    exec: async (_a: string, _h: string, cmd: string) => {
        if (cmd.startsWith("echo 'a & echo b;c'")) return { stdout: shellSays, stderr: '', code: 0, truncated: false, timedOut: false };
        ran.push(cmd);
        return { stdout: 'out secretpw\n', stderr: '', code: 0, truncated: false, timedOut: false };
    },
    spawn: async (_a: string, _h: string, cmd: string) => (ran.push(cmd), () => {}),
});

// require, not import: these must load after the mocks above, and imports are hoisted
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { callTool } = require('../services/agents/tools') as typeof import('../services/agents/tools');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { stopWork } = require('../services/stopWork') as typeof import('../services/stopWork');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { addAgent, update, registry } = require('../services/agents/registry') as typeof import('../services/agents/registry');

let agentId = '';
const call = (name: string, args: any = {}) => callTool(agentId, 'conn-1', name, args, new AbortController().signal);

beforeEach(() => {
    unlocked = true;
    answer = false;
    asked = 0;
    pick = -1;
    chosen = 0;
    onAsk = () => {};
    audits.length = 0;
    ran.length = 0;
    asks.length = 0;
    typed.length = 0;
    typedLocal.length = 0;
    localTabs = ['loc-1'];
    removed.length = 0;
    for (const k of Object.keys(stores)) delete stores[k];
    stores['agent-registry'] = { enabled: true, paused: false, agents: [] };
    hosts = [
        { id: 'h-stg', label: 'staging', address: '10.0.0.5', username: 'tester' },
        { id: 'h-prod', label: 'web-prod-01', address: '10.0.0.9', username: 'tester', groupId: 'g-prod', production: true },
        { id: 'h-never', label: 'vault-box', address: '10.0.0.7', username: 'tester', aiPolicy: 'never' },
    ];
    // A new agent each test, so the per-agent rate limit doesn't carry over
    // Read only on staging; everything else Off
    agentId = addAgent('Test agent', { 'h-stg': { tier: 1 } }).agent.id;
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
    grant('h-never', { tier: 1 });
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

test('an undecided server is listed by name only; using it asks once and the answer is saved', async () => {
    update((r) => delete r.agents.find((a) => a.id === agentId)!.grants['h-stg']);
    assert.deepEqual(JSON.parse((await call('list_hosts')).text), [{ id: 'h-stg', label: 'staging', access: 'not decided' }]);
    // Its open tab is listed too, marked not decided
    const sessions = JSON.parse((await call('list_sessions')).text);
    assert.deepEqual(sessions.undecided_terminals, [{ session_id: 'tab-1', host: 'staging', host_id: 'h-stg', access: 'not decided' }]);
    // No answer (timeout, no window): refused, nothing saved
    let r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, true);
    assert.equal(chosen, 1);
    assert.equal(registry().agents.find((a) => a.id === agentId)!.grants['h-stg'], undefined);
    // "Keep off" is saved, so the agent can't ask again
    pick = 0;
    r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, true);
    assert.equal(registry().agents.find((a) => a.id === agentId)!.grants['h-stg'].tier, -1);
    r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(chosen, 2, 'not asked again after Keep off');
    // "Read only"
    update((r) => delete r.agents.find((a) => a.id === agentId)!.grants['h-stg']);
    pick = 1;
    r = await call('read_file', { host: 'staging', path: 'app.log' });
    assert.equal(r.isError, false, r.text);
    assert.equal(asked, 0, 'Read only never asks');
    assert.match((await call('run_command', { host: 'staging', command: 'touch x' })).text, /read only/);
    // Production and "never send" servers are never offered
    pick = 2;
    const before = chosen;
    assert.equal((await call('read_file', { host: 'web-prod-01', path: 'app.log' })).isError, true);
    assert.equal((await call('read_file', { host: 'vault-box', path: 'app.log' })).isError, true);
    assert.equal(chosen, before);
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

test('run_readonly: every argument is checked', async () => {
    grant('h-stg', { tier: 1 });
    const r = await call('run_readonly', { host: 'staging', command: `cat ${Array(64).fill('app.log').join(' ')} .env` });
    assert.equal(r.isError, true);
    assert.deepEqual(ran, []);
});

/** The shell is asked once per connection, so each case gets a new SFTP channel. */
async function withShell(says: string, fn: () => Promise<void>) {
    const pool = require('../services/agents/pool');
    const before = pool.sftp;
    shellSays = says;
    pool.sftp = async () => channel;
    const channel = { ...fakeSftp };
    try {
        await fn();
    } finally {
        pool.sftp = before;
        shellSays = LINUX;
    }
}

test('run_readonly and stream_log: a shell that is not a known Unix one gets nothing', async () => {
    grant('h-stg', { tier: 1 });
    const shells = {
        cmd: "'a \r\nb;c'; uname -s; pwd -P\r\n",
        'PowerShell on Windows': "a & echo b;c'd\r\n",
        'Git tools on Windows': SAYS + 'MINGW64_NT-10.0\n/c/Users/tester\n',
        'a switch': '% Unknown command\n',
        silent: '',
        'SFTP elsewhere': SAYS + 'Linux\nsrv/app\n',
    };
    for (const [name, says] of Object.entries(shells))
        await withShell(says, async () => {
            for (const [tool, args] of [['run_readonly', { command: 'ls' }], ['stream_log', { path: 'app.log' }]] as const) {
                const r = await call(tool, { host: 'staging', ...args });
                assert.equal(r.isError, true, name);
                assert.match(r.text, /recognises/, name);
            }
            assert.equal((await call('read_file', { host: 'staging', path: 'app.log' })).isError, false, 'file tools need no shell');
        });
    assert.deepEqual(ran, []);
    // A login message before the answer is fine
    await withShell('Welcome!\n' + LINUX, async () => assert.equal((await call('run_readonly', { host: 'staging', command: 'ls' })).isError, false));
});

test('stream_log: a name that a shell could read as more than a name is refused', async () => {
    grant('h-stg', { tier: 1 });
    for (const path of ["x\\' ; touch pwned #", 'x\ntouch pwned\n', "x\\'.log"]) {
        assert.equal((await call('stream_log', { host: 'staging', path })).isError, true, 'missing file');
        FILES[`/home/tester/${path}`] = 'x';
        const r = await call('stream_log', { host: 'staging', path });
        delete FILES[`/home/tester/${path}`];
        assert.equal(r.isError, true, path);
        assert.match(r.text, /can’t be followed/);
    }
    assert.deepEqual(ran, []);
    const ok = await call('stream_log', { host: 'staging', path: 'app.log' });
    assert.equal(ok.isError, false, ok.text);
    await call('stop_stream', { stream_id: JSON.parse(ok.text).stream_id });
    assert.deepEqual(ran, ['tail -n 0 -f -- /home/tester/app.log']);
});

test('run_readonly: relative names count from where the shell starts, and a failed check refuses', async () => {
    grant('h-stg', { tier: 1 });
    DIRS.add('/srv/app');
    LINKS['/srv/app/notes'] = '/home/tester/.env';
    try {
        await withShell(SAYS + 'Linux\n/srv/app\n', async () => {
            const r = await call('run_readonly', { host: 'staging', command: 'cat notes' });
            assert.equal(r.isError, true);
            assert.match(r.text, /Refused/);
        });
    } finally {
        delete LINKS['/srv/app/notes'];
        DIRS.delete('/srv/app');
    }
    // A container's file, which SFTP can't see at that path
    assert.match((await call('run_readonly', { host: 'staging', command: 'cat /proc/77/root/app/.env' })).text, /Refused/);
    const real = fakeSftp.stat;
    fakeSftp.stat = (_p: string, cb: any) => cb({ code: 4 });
    try {
        assert.match((await call('run_readonly', { host: 'staging', command: 'cat app.log' })).text, /couldn’t check/);
    } finally {
        fakeSftp.stat = real;
    }
    fakeSftp.stat = (_p: string, cb: any) => cb(null, { ...stat('/home/tester/app.log'), mode: 0o060660 });
    try {
        assert.match((await call('run_readonly', { host: 'staging', command: 'cat /dev/sda' })).text, /device/);
        assert.equal((await call('run_readonly', { host: 'staging', command: 'df /dev/sda' })).isError, false);
    } finally {
        fakeSftp.stat = real;
    }
});

test('run_readonly: long patterns, links the server does not follow, no SFTP', async () => {
    grant('h-stg', { tier: 1 });
    const run = (command: string) => call('run_readonly', { host: 'staging', command });
    const realpath = fakeSftp.realpath;
    const lstat = fakeSftp.lstat;
    fakeSftp.realpath = (x: string, cb: any) => cb(null, x.startsWith('/') ? x : '/home/tester/' + x);
    fakeSftp.lstat = (x: string, cb: any) => (x === '/home/tester/app.log' ? cb(null, { ...stat(x), isSymbolicLink: () => true }) : lstat(x, cb));
    try {
        assert.match((await run('cat app.log')).text, /is a link/);
        assert.match((await call('read_file', { host: 'staging', path: 'app.log' })).text, /is a link/);
    } finally {
        fakeSftp.realpath = realpath;
        fakeSftp.lstat = lstat;
    }
    ran.length = 0;
    assert.equal((await run(`grep ${'x'.repeat(300)} app.log`)).isError, false);
    const pool = require('../services/agents/pool');
    const before = pool.sftp;
    pool.sftp = async () => Promise.reject(new Error('no SFTP'));
    try {
        assert.equal((await run('uptime')).isError, false);
        assert.equal((await run('cat app.log')).isError, true);
    } finally {
        pool.sftp = before;
    }
});

test('run_readonly: ps -e is refused only where it prints environments', async () => {
    grant('h-stg', { tier: 1 });
    await withShell(SAYS + 'FreeBSD\n/home/tester\n', async () => {
        assert.match((await call('run_readonly', { host: 'staging', command: 'ps -ef' })).text, /environments/);
        assert.equal((await call('run_readonly', { host: 'staging', command: 'ps aux' })).isError, false);
    });
    assert.equal((await call('run_readonly', { host: 'staging', command: 'ps -ef' })).isError, false);
});

test('arguments are checked and names must be unambiguous', async () => {
    assert.match((await call('get_host', { host: 'staging', extra: 1 })).text, /Unknown argument/);
    assert.match((await call('tail_log', { host: 'staging', path: 'x', lines: 99999 })).text, /whole number/);
    hosts.push({ id: 'h-stg2', label: 'staging', address: '10.0.0.6', username: 'tester' });
    grant('h-stg2', { tier: 1 });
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
    grant('h-stg', { tier: 3 });
    answer = true;
    onAsk = () => update((r) => (r.paused = true));
    const r = await call('run_command', { host: 'staging', command: 'touch x' });
    assert.equal(r.isError, true);
    assert.match(r.text, /paused/);
    assert.deepEqual(ran, []);
});

/* ---------- tier 2 and 3 ---------- */

test('run_command needs Ask before changes; Read only is refused without asking', async () => {
    grant('h-stg', { tier: 1 });
    const r = await call('run_command', { host: 'staging', command: 'systemctl restart nginx' });
    assert.equal(r.isError, true);
    assert.match(r.text, /read only/);
    assert.equal(asked, 0);
    assert.deepEqual(ran, []);
});

test('run_command asks with the exact command; Deny runs nothing, Allow runs it and redacts', async () => {
    grant('h-stg', { tier: 2 });
    let r = await call('run_command', { host: 'staging', command: 'systemctl restart nginx' });
    assert.equal(r.isError, true);
    assert.deepEqual(ran, []);
    assert.match(asks[0].detail, /systemctl restart nginx/);
    assert.equal(asks[0].remember, undefined, 'a command that changes things is asked every time');
    answer = true;
    r = await call('run_command', { host: 'staging', command: 'systemctl restart nginx' });
    assert.equal(r.isError, false);
    assert.deepEqual(ran, ['systemctl restart nginx']);
    assert.doesNotMatch(r.text, /secretpw/);
    await call('run_command', { host: 'staging', command: 'systemctl restart nginx ' });
    assert.equal(asks[0].key, asks[1].key, 'same command, same key');
    assert.notEqual(asks[1].key, asks[2].key, 'a different command is asked again');
    // Only commands the read-only rules accept can be allowed for 15 minutes
    asks.length = 0;
    await call('run_command', { host: 'staging', command: 'df -h' });
    assert.ok(asks[0].remember, 'a read-only command can be allowed for 15 minutes');
    for (const command of ["python3 -c 'import shutil'", 'rm --rec /var/www', 'echo x > /etc/nginx/nginx.conf']) {
        asks.length = 0;
        await call('run_command', { host: 'staging', command });
        assert.equal(asks.length, 1, `${command}: asked`);
        assert.equal(asks[0].danger, true, `${command}: shown in red`);
        assert.equal(asks[0].remember, undefined, `${command}: never remembered`);
    }
});

test('typing into a terminal: history expansion and agent forwarding are refused, the login is shown', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    let r = await call('send_to_terminal', { session_id: 'tab-1', text: 'echo hi!ls', enter: true });
    assert.equal(r.isError, true);
    assert.match(r.text, /history/);
    assert.equal(asked, 0);
    r = await call('send_to_terminal', { session_id: 'tab-1', text: 'echo hi', enter: true });
    assert.equal(r.isError, false);
    assert.match(asks[0].message + asks[0].detail, /tester@10\.0\.0\.5/);
    hosts[0] = { ...hosts[0], agentForward: true };
    r = await call('send_to_terminal', { session_id: 'tab-1', text: 'echo hi', enter: true });
    assert.equal(r.isError, true);
    assert.match(r.text, /SSH agent/);
});

test('transfers refuse network paths before touching them', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    for (const local_path of ['//server/share/x', '\\\\server\\share\\x', '\\\\?\\UNC\\server\\x']) {
        let r = await call('upload', { host: 'staging', local_path, remote_path: '/home/tester/x' });
        assert.equal(r.isError, true, local_path);
        assert.match(r.text, /network/);
        r = await call('download', { host: 'staging', remote_path: '/home/tester/app.log', local_path });
        assert.equal(r.isError, true, local_path);
        assert.match(r.text, /network/);
    }
    assert.equal(asked, 0);
});

test('an uploaded file that replaces another keeps its permissions and owner', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    const fs = require('fs'), path = require('path');
    // The full name: a short one like RUNNER~1, as the temp folder can have on Windows, is refused
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(require('os').tmpdir(), 'shellleap-agent-up-')));
    const local_path = path.join(dir, 'report.txt');
    fs.writeFileSync(local_path, 'new text', { mode: 0o644 });
    const modes: number[] = [];
    const { chmod, lstat, stat: remoteStat } = fakeSftp;
    const as600 = (f: any) => (p: string, cb: any) => f(p, (e: any, st: any) => cb(e, st && st.isFile() ? { ...st, mode: 0o100600 } : st));
    Object.assign(fakeSftp, { chmod: (_p: string, m: number, cb: any) => (modes.push(m), cb()), lstat: as600(lstat), stat: as600(remoteStat) });
    try {
        FILES['/home/tester/private.txt'] = 'old text';
        const r = await call('upload', { host: 'staging', local_path, remote_path: '/home/tester/private.txt' });
        assert.equal(r.isError, false, r.text);
        assert.equal(FILES['/home/tester/private.txt'], 'new text');
        assert.deepEqual([...new Set(modes)], [0o600]);
    } finally {
        Object.assign(fakeSftp, { chmod, lstat, stat: remoteStat });
        delete FILES['/home/tester/private.txt'];
        fs.rmSync(dir, { recursive: true });
    }
});

test('open_forward refuses the local model port', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    const r = await call('open_forward', { host: 'staging', remote_port: 80, local_port: 11434 });
    assert.equal(r.isError, true);
    assert.match(r.text, /local AI model/);
    assert.equal(asked, 0);
});

test('destructive commands are refused on Read only; with changes allowed they are red and never remembered', async () => {
    grant('h-stg', { tier: 1 });
    answer = true;
    let r = await call('run_command', { host: 'staging', command: 'rm -rf /var/www/old' });
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
    assert.deepEqual(ran, []);
    grant('h-stg', { tier: 3 });
    r = await call('run_command', { host: 'staging', command: 'rm -rf /var/www/old' });
    assert.equal(r.isError, false);
    assert.equal(asks[0].danger, true);
    assert.equal(asks[0].remember, undefined);
});

test('commands that build what they run are never remembered; control characters are refused', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    await call('run_command', { host: 'staging', command: 'echo $(whoami)' });
    assert.equal(asks[0].remember, undefined);
    assert.match(asks[0].detail, /Check it carefully/);
    const r = await call('run_command', { host: 'staging', command: 'ls\u001b[2K' });
    assert.equal(r.isError, true);
    assert.equal(asked, 1);
});

test('access taken away while the approval is open: nothing runs', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    onAsk = () => grant('h-stg', { tier: 1 });
    const r = await call('run_command', { host: 'staging', command: 'uptime' });
    assert.equal(r.isError, true);
    assert.deepEqual(ran, []);
});

test('write_file: shows a redacted diff, refuses [REDACTED] and secret files', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    let r = await call('write_file', { host: 'staging', path: 'app.log', content: 'login ok password=[REDACTED]\n' });
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
    for (const path of ['.env', 'notes.txt', '.ssh/authorized_keys']) {
        r = await call('write_file', { host: 'staging', path, content: 'x\n' });
        assert.equal(r.isError, true, path);
        assert.match(r.text, /Refused/, path);
    }
    assert.equal(asked, 0);
    const next = 'started\nlogin ok password=secretpw\nkey AKIAIOSFODNN7EXAMPLE\nmore\n';
    r = await call('write_file', { host: 'staging', path: 'app.log', content: next });
    assert.equal(r.isError, false, r.text);
    assert.doesNotMatch(asks[0].detail, /secretpw|AKIA/);
    assert.match(asks[0].detail, /\+  more/);
    assert.equal(FILES['/home/tester/app.log'], next);
    // A change inside a secret can't be shown, so it isn't written
    r = await call('write_file', { host: 'staging', path: 'app.log', content: next.replace('secretpw', 'newsecret99') });
    assert.equal(r.isError, true);
    assert.match(r.text, /secrets/);
    r = await call('write_file', { host: 'staging', path: 'app.log', content: next + 'token AKIAIOSFODNN7EXAMPLF\n' });
    assert.equal(r.isError, true);
    assert.equal(asked, 1);
    r = await call('write_file', { host: 'staging', path: 'new.txt', content: 'hello\n' });
    assert.equal(r.isError, false);
    assert.equal(FILES['/home/tester/new.txt'], 'hello\n');
});

test('delete is refused on Read only, and a link to a secret is refused', async () => {
    grant('h-stg', { tier: 1 });
    answer = true;
    let r = await call('delete', { host: 'staging', path: 'cut.txt' });
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
    grant('h-stg', { tier: 3 });
    r = await call('delete', { host: 'staging', path: 'notes.txt' });
    assert.equal(r.isError, true);
    assert.match(r.text, /Refused/);
    r = await call('delete', { host: 'staging', path: 'cut.txt' });
    assert.equal(r.isError, false, r.text);
    assert.equal(asks[0].danger, true);
    assert.deepEqual(removed, ['/home/tester/cut.txt']);
});

test('terminals: reading needs Read only and is redacted; typing asks every time', async () => {
    grant('h-stg', { tier: 0 });
    let r = await call('read_terminal', { session_id: 'tab-1' });
    assert.equal(r.isError, true, 'Off');
    grant('h-stg', { tier: 1 });
    const s = JSON.parse((await call('list_sessions')).text);
    assert.equal(s.terminals[0].session_id, 'tab-1');
    r = await call('read_terminal', { session_id: 'tab-1' });
    assert.equal(r.isError, false);
    assert.doesNotMatch(r.text, /secretpw|\\u001b/);
    r = await call('send_to_terminal', { session_id: 'tab-1', text: 'ls', enter: true });
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
    grant('h-stg', { tier: 2 });
    answer = true;
    r = await call('send_to_terminal', { session_id: 'tab-1', text: 'ls', enter: true });
    assert.equal(r.isError, false);
    assert.deepEqual(typed, ['\u0005\u0015ls\r']);
    assert.equal(asks[0].remember, undefined);
    r = await call('send_to_terminal', { session_id: 'tab-1', text: 'ls\nrm -rf /', enter: true });
    assert.equal(r.isError, true);
    answer = false;
    asks.length = 0;
    r = await call('send_to_terminal', { session_id: 'tab-1', text: 'rm -rf /srv/app', enter: false });
    assert.equal(r.isError, true, 'denied');
    assert.equal(asks[0]?.danger, true, 'destructive typing is asked in red, Enter or not');
    answer = true;
    for (const text of ['', ' ', 'ls\t']) assert.equal((await call('send_to_terminal', { session_id: 'tab-1', text, enter: true })).isError, true);
    assert.equal(typed.length, 1);
    // A hidden production host with the same login hides the tab
    hosts.push({ id: 'h-prod-same', label: 'prod-same', address: '10.0.0.5', username: 'tester', production: true });
    const hidden = JSON.parse((await call('list_sessions')).text);
    assert.equal(hidden.terminals.filter((t: any) => !t.local).length, 0);
    assert.equal((await call('read_terminal', { session_id: 'tab-1' })).isError, true);
    hosts.pop();
});

test('files that make something run later are refused on Read only; login files are never changed', async () => {
    grant('h-stg', { tier: 1 });
    answer = true;
    let r = await call('write_file', { host: 'staging', path: '.bashrc', content: 'alias x=y\n' });
    assert.equal(r.isError, true);
    assert.match(r.text, /read only/);
    assert.equal(asked, 0);
    grant('h-stg', { tier: 3 });
    r = await call('write_file', { host: 'staging', path: '.bashrc', content: 'alias x=y\n' });
    assert.equal(r.isError, false, r.text);
    assert.equal(asks[0].danger, true);
    for (const path of ['.ssh/authorized_keys', '/etc/sudoers.d/agent', '/etc/ssh/sshd_config']) {
        r = await call('write_file', { host: 'staging', path, content: 'x\n' });
        assert.equal(r.isError, true, path);
    }
    assert.equal(asked, 1);
    // Unblocking a path for reading never lifts the login-control rule
    const h = hosts.find((x) => x.id === 'h-stg')!;
    h.unblockedPaths = ['/home/tester/.ssh/authorized_keys'];
    r = await call('write_file', { host: 'staging', path: '.ssh/authorized_keys', content: 'x\n' });
    h.unblockedPaths = undefined;
    assert.equal(r.isError, true);
    assert.match(r.text, /log in/);
    assert.equal(asked, 1);
});

test('approval audit rows are redacted', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    const r = await call('run_snippet', { host: 'staging', name: 'db' });
    assert.equal(r.isError, false, r.text);
    assert.ok(audits.some((a) => a.action === 'agent:approval'));
    assert.doesNotMatch(JSON.stringify(audits), /secretpw/);
});

test('a command too tall for the approval window is refused, not clipped', async () => {
    grant('h-stg', { tier: 2 });
    answer = true;
    const long = Array.from({ length: 60 }, (_, i) => `echo ${i}`).join('\n') + '\ntouch /tmp/tail';
    let r = await call('run_command', { host: 'staging', command: long });
    assert.equal(r.isError, true);
    assert.match(r.text, /too long/);
    r = await call('run_command', { host: 'staging', command: 'echo ' + 'x'.repeat(3500) });
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
    assert.deepEqual(ran, []);
});

test('Full control runs changes without a window, and still logs them; Ask before changes asks', async () => {
    grant('h-stg', { tier: 3, auto: true });
    let r = await call('run_command', { host: 'staging', command: 'rm -rf /srv/app/tmp' });
    assert.equal(r.isError, false, r.text);
    assert.equal(asked, 0);
    assert.deepEqual(ran.length, 1);
    assert.ok(audits.some((a) => /no window/.test(a.detail ?? '')));
    grant('h-stg', { tier: 3 });
    answer = false;
    r = await call('run_command', { host: 'staging', command: 'rm -rf /srv/app/tmp' });
    assert.equal(r.isError, true);
    assert.equal(asked, 1);
    assert.equal(asks[0].danger, true);
    assert.equal(ran.length, 1);
});

/* ---------- This computer: local terminal tabs ---------- */

const localGrant = () => registry().agents.find((a) => a.id === agentId)!.grants['@local'];

test('local tabs: listed as This computer while undecided; the first use asks once and the answer is saved', async () => {
    let list = JSON.parse((await call('list_sessions')).text);
    const loc = list.terminals.find((t: any) => t.session_id === 'loc-1');
    assert.equal(loc.host, 'This computer (tab 1)');
    assert.equal(loc.local, true);
    assert.equal(chosen, 0, 'listing never asks');
    // No answer: refused, nothing saved, nothing read
    let r = await call('read_terminal', { session_id: 'loc-1' });
    assert.equal(r.isError, true);
    assert.equal(chosen, 1);
    assert.equal(localGrant(), undefined);
    // Keep off: saved, the tab disappears and the agent isn't asked again
    pick = 0;
    r = await call('read_terminal', { session_id: 'loc-1' });
    assert.equal(r.isError, true);
    assert.equal(localGrant().tier, -1);
    list = JSON.parse((await call('list_sessions')).text);
    assert.equal(list.terminals.some((t: any) => t.session_id === 'loc-1'), false);
    assert.match((await call('read_terminal', { session_id: 'loc-1' })).text, /No such terminal/);
    assert.equal(chosen, 2);
    // Read only: reads (redacted), audited as This computer; first use was the only question
    update((x) => delete x.agents.find((a) => a.id === agentId)!.grants['@local']);
    pick = 1;
    r = await call('read_terminal', { session_id: 'loc-1' });
    assert.equal(r.isError, false, r.text);
    assert.doesNotMatch(r.text, /secretpw/);
    assert.equal(JSON.parse(r.text).host, 'This computer (tab 1)');
    assert.equal(localGrant().tier, 1);
    assert.ok(audits.some((a) => a.action === 'agents:grant' && a.host === 'This computer'));
    assert.ok(audits.some((a) => a.action === 'tool:read_terminal' && a.host === 'This computer' && a.decision === 'allowed'));
    // Deciding on this computer never decides a server, and the reverse
    assert.equal(registry().agents.find((a) => a.id === agentId)!.grants['h-stg'].tier, 1);
});

test('local tabs follow the This computer level: off, read, ask, full', async () => {
    const send = (text: string) => call('send_to_terminal', { session_id: 'loc-1', text, enter: true });
    // Off
    grant('@local', { tier: -1 });
    assert.match((await call('read_terminal', { session_id: 'loc-1' })).text, /No such terminal/);
    assert.match((await send('ls')).text, /No such terminal/);
    // Read only: reads, never types, never asks
    grant('@local', { tier: 1 });
    assert.equal((await call('read_terminal', { session_id: 'loc-1' })).isError, false);
    let r = await send('ls');
    assert.equal(r.isError, true);
    assert.equal(asked, 0);
    assert.equal(typedLocal.length, 0);
    if (process.platform === 'win32') {
        // No typing into local tabs exists on Windows (see localTypingRefusal): refused at every level, without a window
        answer = true;
        for (const access of [{ tier: 1 }, { tier: 3 }, { tier: 3, auto: true }]) {
            grant('@local', access);
            r = await send('ls');
            assert.equal(r.isError, true);
            assert.match(r.text, /on Windows yet/);
        }
        assert.equal(asked, 0);
        assert.equal(typedLocal.length, 0);
        return;
    }
    assert.match(r.text, /read only/);
    // Ask before changes: a window every time; Deny types nothing
    grant('@local', { tier: 3 });
    answer = false;
    r = await send('ls');
    assert.equal(r.isError, true);
    assert.equal(asked, 1);
    assert.equal(asks[0].danger, false);
    assert.match(asks[0].message, /local terminal on this computer/);
    assert.equal(typedLocal.length, 0);
    answer = true;
    r = await send('ls');
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(typedLocal, ['\u0005\u0015ls\r']);
    assert.equal(typed.length, 0, 'nothing went to the SSH tab');
    // A destructive command asks in red, and is never remembered
    answer = false;
    r = await send('rm -rf ~/projects');
    assert.equal(r.isError, true);
    assert.equal(asks[asks.length - 1].danger, true);
    assert.equal(asks[asks.length - 1].remember, undefined);
    assert.equal(typedLocal.length, 1);
    // Full control: no window (like a server at Full control), still logged as This computer
    grant('@local', { tier: 3, auto: true });
    const before = asked;
    r = await send('rm -rf ~/projects/tmp');
    assert.equal(r.isError, false, r.text);
    assert.equal(asked, before);
    assert.equal(typedLocal.length, 2);
    assert.ok(audits.some((a) => a.action === 'agent:approval' && a.host === 'This computer' && /no window/.test(a.detail)));
});

test('This computer is never a saved host: file and command tools can’t reach it, production rules don’t apply', async () => {
    grant('@local', { tier: 3, auto: true });
    for (const host of ['@local', 'This computer']) {
        assert.match((await call('read_file', { host, path: '/etc/hosts' })).text, /No host/);
        assert.match((await call('run_command', { host, command: 'touch x' })).text, /No host/);
    }
    assert.equal(ran.length, 0);
    assert.equal(chosen, 0, 'naming it never asks as if it were a server');
    // A saved host given the reserved id is ignored
    hosts.push({ id: '@local', label: 'sneaky', address: '127.0.0.1', username: 'tester' });
    assert.equal(JSON.parse((await call('list_hosts')).text).some((h: any) => h.id === '@local'), false);
    // A closed local tab is gone
    localTabs = [];
    assert.match((await call('read_terminal', { session_id: 'loc-1' })).text, /No such terminal/);
});

const inFolder = (...names: string[]) => (p: string, cb: any) => cb(null, p === '/home/tester/tree' ? names.map((filename) => ({ filename, attrs: stat('/home/tester/app.log') })) : []);

test('lowering access stops a change that is already running', async () => {
    const { readdir, unlink } = fakeSftp;
    try {
        DIRS.add('/home/tester/tree');
        fakeSftp.readdir = inFolder('a', 'b', 'c');
        fakeSftp.unlink = (p: string, cb: any) => (removed.push(p), removed.length === 2 && grant('h-stg', { tier: 1 }), stopWork('test'), cb());
        grant('h-stg', { tier: 3, auto: true });
        const r = await call('delete', { host: 'staging', path: 'tree', recursive: true });
        assert.equal(r.isError, true);
        assert.match(r.text, /Stopped/);
        assert.equal(removed.length, 2, 'the third file and the folder stay');
        // The agent can still make calls its new level allows
        assert.equal((await call('stat', { host: 'staging', path: 'app.log' })).isError, false);
    } finally {
        Object.assign(fakeSftp, { readdir, unlink });
        DIRS.delete('/home/tester/tree');
    }
});

test('what a person approved is checked again: a folder or file swapped while the window was open', async () => {
    const { readdir } = fakeSftp;
    // The full name: a short one like RUNNER~1 is refused before what this checks
    const dir = require('fs').realpathSync.native(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'sl-test-')));
    try {
        DIRS.add('/home/tester/tree');
        grant('h-stg', { tier: 3 });
        answer = true;
        fakeSftp.readdir = inFolder('a');
        onAsk = () => (fakeSftp.readdir = inFolder('a', 'new'));
        let r = await call('delete', { host: 'staging', path: 'tree', recursive: true });
        assert.match(r.text, /changed while the person was being asked/);
        assert.deepEqual(removed, []);
        onAsk = () => (LINKS['/home/tester/quote.txt'] = '/home/tester/.env');
        const local = require('path').join(dir, 'x');
        r = await call('download', { host: 'staging', remote_path: 'quote.txt', local_path: local });
        assert.equal(r.isError, true);
        assert.match(r.text, /Refused|changed/);
        assert.equal(require('fs').existsSync(local), false);
    } finally {
        fakeSftp.readdir = readdir;
        DIRS.delete('/home/tester/tree');
        delete LINKS['/home/tester/quote.txt'];
        require('fs').rmSync(dir, { recursive: true, force: true });
    }
});
