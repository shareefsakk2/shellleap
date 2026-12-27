import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

/*
 * Taking access away stops the work it covers. Every way of taking it away (Stop all, turning
 * agents off, revoking, lowering a level, marking a server Production, deleting it, ...) goes
 * through its real settings handler, against every kind of work an agent or an AI task can have
 * running, with the setting saved and with the save failing. The vault, the stores, the levels,
 * the approvals queue and the tools are the real ones; only Electron, the network, the
 * terminal tabs and the model are fakes.
 */

function mock(rel: string, exports: any) {
    const id = require.resolve(rel);
    require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-stop-'));
// The full name: ShellLeap refuses an agent a short one like RUNNER~1, which the temp folder can have on Windows
const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sl-stop-files-')));
const PASSWORD = 'test-only-master';

/* ---------- Electron: handlers, one window, native questions ---------- */
const handlers: Record<string, (...a: any[]) => any> = {};
const win = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, flashFrame: () => {}, getBounds: () => ({}), webContents: { send: () => {} } };
const boxes: { message: string; detail: string; buttons: string[]; open: boolean; close?: () => void }[] = [];
/** The button the person clicks; null leaves the window open until ShellLeap closes it. */
let click: (message: string, detail: string) => number | null | Promise<number> = () => 0;
mock('electron', {
    app: { getPath: () => dir, getVersion: () => '0.0.0' },
    ipcMain: { handle: (ch: string, fn: any) => (handlers[ch] = fn), on: () => {} },
    safeStorage: { isEncryptionAvailable: () => false },
    powerMonitor: { on: () => {}, getSystemIdleTime: () => 0 },
    BrowserWindow: { getAllWindows: () => [win], getFocusedWindow: () => win },
    dialog: {
        showMessageBox: async (...args: any[]) => {
            const o = args.at(-1); // with or without a window
            const box: (typeof boxes)[number] = { message: o.message, detail: o.detail ?? '', buttons: o.buttons, open: true };
            boxes.push(box);
            const answer = await click(o.message, box.detail);
            if (answer !== null) return (box.open = false), { response: answer };
            await new Promise<void>((done) => ((box.close = done), o.signal?.aborted ? done() : o.signal?.addEventListener('abort', () => done())));
            box.open = false;
            return { response: 0 };
        },
    },
    screen: {},
    shell: {},
});
// Without the slow key derivation: these cases save hundreds of times
mock('../services/encryption', {
    encryptionService: {
        createValidation: (pw: string) => ({ pw }),
        validatePassword: (v: any, pw: string) => v.pw === pw,
        encrypt: (text: string) => ({ iv: '', salt: '', tag: '', data: Buffer.from(text).toString('base64') }),
        decrypt: (e: any) => Buffer.from(e.data, 'base64').toString(),
        deriveKey: () => Buffer.alloc(32),
    },
});
mock('../services/delay', { delay: async () => {} });

/* ---------- the person's terminal tab, on server 1 ---------- */
const typed: string[] = [];
const taps = new Set<(t: string) => void>();
mock('../services/ssh', {
    openShells: () => [{ id: 'tab-1', address: '10.0.0.5', port: 22, username: 'tester', label: 'one' }],
    shellBuffer: () => '$ ',
    shellWrite: (_id: string, d: string) => (typed.push(d), true),
    tapShell: (_id: string, fn: any) => (taps.add(fn), () => taps.delete(fn)),
    shellOs: () => 'Linux',
});
mock('../services/pty', { openLocalShells: () => [], isLocalShell: () => false, localShellBuffer: () => null, localShellWrite: () => false, tapLocalShell: () => () => {} });
mock('../services/sftp', { sftpTarget: () => undefined, readRemoteText: async () => ({}), writeRemoteText: async () => {} });

/* ---------- the servers ---------- */
/** Commands started on a server, and whether they are still running there. */
let commands: { cmd: string; running: boolean; channel: any }[] = [];
let clients: FakeClient[] = [];
/** false: like OpenSSH before 7.9, which ignores the request to stop a command. */
let confirms = true;
/** An old server that has "ps": the version it gives, and the processes ShellLeap ended there itself. */
let version = 'OpenSSH_9.6p1';
let hasPs = true;
/** Waits a test can hold open. */
let holdConnect: Promise<void> | undefined;
let holdExec: Promise<void> | undefined;
let holdForward: Promise<void> | undefined;
let channels: any[] = [];
let written = 0;
let lastWrite = 0;

let nextPid = 100;

class FakeClient extends EventEmitter {
    ended = false;
    _remoteVer = version;
    started: { pid: number; end: () => void; running: () => boolean }[] = [];
    async exec(cmd: string, cb: any) {
        if (cmd.startsWith("sh -c '")) return this.own(cmd, cb);
        const ch: any = new EventEmitter();
        ch.stderr = new EventEmitter();
        const rec = { cmd, running: true, channel: ch };
        const over = (code: number | null) => {
            if (!rec.running) return;
            rec.running = false;
            ch.emit('exit', code);
            ch.emit('close', code);
        };
        ch.signal = () => confirms && setImmediate(() => over(null));
        ch.close = () => setImmediate(() => ch.emit('close', null));
        const probe = cmd.startsWith("echo 'a & echo b;c'");
        if (!probe) commands.push(rec);
        this.started.push({ pid: nextPid++, end: () => over(null), running: () => rec.running });
        if (!probe && holdExec) await holdExec;
        cb(undefined, ch);
        if (probe) setImmediate(() => (ch.emit('data', Buffer.from("a & echo b;c'd\nLinux\n/home/tester\n")), over(0)));
        else if (!/sleep|tail/.test(cmd)) setImmediate(() => over(0));
    }
    /** What ShellLeap asks an old server itself: the list of processes, and ending one group. */
    own(cmd: string, cb: any) {
        const ch: any = new EventEmitter();
        ch.stderr = new EventEmitter();
        cb(undefined, ch);
        const me = nextPid++;
        const kill = /kill -9 -(\d+)'$/.exec(cmd);
        if (kill) this.started.find((p) => p.pid === Number(kill[1]))?.end();
        const rows = [`${me} 50 ${me} sh`, '50 40 50 sshd', '60 50 60 sftp-server', '70 1 70 cron', ...this.started.filter((p) => p.running()).map((p) => `${p.pid} 50 ${p.pid} sleep`)];
        setImmediate(() => {
            if (hasPs && !kill) ch.emit('data', Buffer.from(`${me}\n${rows.join('\n')}\n`));
            ch.emit('close', 0);
        });
    }
    sftp(cb: any) {
        const st = (d: boolean) => ({ size: 4, mode: d ? 0o40755 : 0o100644, mtime: 0, uid: 1, gid: 1, isFile: () => !d, isDirectory: () => d, isSymbolicLink: () => false });
        const isDir = (p: string) => ['/', '/home', '/home/tester'].includes(p);
        const look = (p: string, done: any) => (isDir(p) ? done(null, st(true)) : p.endsWith('app.log') ? done(null, st(false)) : done({ code: 2 }));
        // Like a real one: once ended, it never answers again
        let over = false;
        cb(undefined, {
            realpath: (p: string, done: any) => done(null, path.posix.resolve('/home/tester', p)),
            stat: look,
            lstat: look,
            open: (_p: string, _m: string, ...rest: any[]) => rest[rest.length - 1](null, Buffer.from('h')),
            // Each piece takes a moment, so an upload is still going when access changes
            write: (_h: any, _d: any, _o: number, _n: number, _p: number, done: any) => (written++, (lastWrite = Date.now()), setTimeout(done, 40)),
            read: (_h: any, _b: any, _o: number, _n: number, _p: number, done: any) => done(null, 0),
            close: (_h: any, done: any) => over || done?.(),
            chmod: (_p: string, _m: number, done: any) => done(),
            unlink: (_p: string, done: any) => over || done(),
            rename: (_a: string, _b: string, done: any) => done(),
            ext_openssh_rename: (_a: string, _b: string, done: any) => done(),
            end: () => (over = true),
        });
    }
    async forwardOut(_a: string, _p: number, _h: string, _q: number, cb: any) {
        if (holdForward) await holdForward;
        const { PassThrough } = require('stream');
        const ch = new PassThrough();
        ch.close = () => ((ch.closed_ = true), ch.destroy());
        channels.push(ch);
        cb(undefined, ch);
    }
    end() {
        if (this.ended) return;
        this.ended = true;
        this.emit('close');
    }
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const connect = require('../services/connect');
connect.openChain = async () => ({ jumps: [] });
connect.connectClient = async () => {
    if (holdConnect) await holdConnect;
    const c = new FakeClient();
    clients.push(c);
    return c;
};

/* ---------- the model ---------- */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const providers = require('../services/ai/providers');
let modelReply: () => Promise<string> = async () => 'RUN: sleep 300';
let modelCalls = 0;
providers.complete = async (_p: any, req: any) => {
    modelCalls++;
    const text = await Promise.race([modelReply(), new Promise<never>((_, no) => req.signal?.addEventListener('abort', () => no(new Error('aborted'))))]);
    return { text, model: 'test-model' };
};

/* ---------- the real thing ---------- */
/* eslint-disable @typescript-eslint/no-var-requires */
const storage = require('../services/storage') as typeof import('../services/storage');
storage.setupStorageHandlers();
const reg = require('../services/agents/registry') as typeof import('../services/agents/registry');
const { setupAgentHandlers } = require('../services/agents/ipc') as typeof import('../services/agents/ipc');
const { stopServer, socketPath } = require('../services/agents/server') as typeof import('../services/agents/server');
const { setupAiHandlers, aiConfig } = require('../services/ai/gateway') as typeof import('../services/ai/gateway');
const { setupAgentModeHandlers } = require('../services/ai/agentMode') as typeof import('../services/ai/agentMode');
/* eslint-enable @typescript-eslint/no-var-requires */
const quiet = { warn: console.warn, error: console.error };
console.warn = console.error = () => {}; // failed saves are logged; that is expected here
const ready = (async () => {
    await handlers['security-set-password']({}, PASSWORD);
    setupAgentHandlers();
    setupAiHandlers();
    setupAgentModeHandlers();
})();
after(() => {
    stopServer();
    storage.lockVault();
    Object.assign(console, quiet);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
});

const invoke = (ch: string, arg?: any) => handlers[ch]({ sender: { isDestroyed: () => false, send: (_c: string, e: any) => events.push(e) } }, arg);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, pred: () => boolean, ms = 3000) {
    const end = Date.now() + ms;
    while (!pred()) {
        if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
        await wait(5);
    }
}
const soon = async (pred: () => boolean, ms = 600) => {
    const end = Date.now() + ms;
    while (!pred() && Date.now() < end) await wait(5);
    return pred();
};

/* ---------- a fresh start for each case ---------- */
let events: any[] = [];
let one = ''; // the agent the settings are changed for
let two = ''; // another agent, on another server
const HOSTS = () => [
    { id: 'h1', label: 'one', address: '10.0.0.5', port: 22, username: 'tester' },
    { id: 'h2', label: 'two', address: '10.0.0.6', port: 22, username: 'tester' },
];
const saveHosts = (hosts: any[]) => handlers['storage-write']({}, 'host-storage', { state: { hosts, groups: [] }, version: 0 });
const block = (store: string) => fs.mkdirSync(path.join(dir, `${store}.json.tmp`), { recursive: true });
const unblock = () => ['agent-registry.json.tmp', 'host-storage.json.tmp', 'ai-config.json.tmp', 'agent-unsaved.json'].forEach((s) => fs.rmSync(path.join(dir, s), { recursive: true, force: true }));
/** The note for the next start (accessNote.ts) can't be kept either, as on a disk that became read-only. */
const blockNote = () => (fs.rmSync(path.join(dir, 'agent-unsaved.json'), { recursive: true, force: true }), fs.mkdirSync(path.join(dir, 'agent-unsaved.json')));

async function fresh(level: 'ask' | 'full' | 'none' = 'ask') {
    await ready;
    unblock();
    // End what an earlier case left running on purpose
    agents.forEach((a) => a.sock.destroy());
    agents.clear();
    click = () => 0;
    boxes.forEach((b) => b.close?.());
    for (const runId of new Set(events.map((e) => e.runId))) await invoke('ai-agent-stop', { runId });
    await saveHosts([]);
    await invoke('agents-stop-all');
    await wait(60);
    await saveHosts(HOSTS());
    reg.saveRegistry({ enabled: true, paused: false, agents: [] });
    click = () => 1;
    one = pair('Agent one', level === 'none' ? {} : { h1: reg.grantFor(level, false) });
    two = pair('Agent two', { h2: reg.grantFor('full', false) });
    assert.equal((await invoke('ai-configure', { enabled: true, provider: 'anthropic' })).ok, true);
    assert.equal((await invoke('ai-set-local-only', { on: false, password: PASSWORD })).ok, true);
    assert.equal((await invoke('ai-set-key', { kind: 'anthropic', key: 'test-only' })).ok, true);
    assert.equal((await invoke('ai-set-task-access', { hostId: 'h1', level: 'full', password: PASSWORD })).ok, true);
    commands = [];
    clients = [];
    channels = [];
    boxes.length = 0;
    typed.length = 0;
    events = [];
    modelReply = async () => 'RUN: sleep 300';
    modelCalls = written = 0;
    confirms = true;
    version = 'OpenSSH_9.6p1';
    hasPs = true;
    holdConnect = holdExec = holdForward = undefined;
}

/* ---------- the agents, each on the real local socket ---------- */
interface Client { token: string; sock: net.Socket; waiting: Map<number, (r: { text: string; isError: boolean }) => void> }
const agents = new Map<string, Client>();
const tokens = new Map<string, string>();
let nextId = 1;
function pair(name: string, grants: any): string {
    const { agent, token } = reg.addAgent(name, grants);
    tokens.set(agent.id, token);
    return agent.id;
}
function connected(id: string): Client {
    const have = agents.get(id);
    if (have && !have.sock.destroyed) return have;
    const sock = net.connect(socketPath());
    const c: Client = { token: tokens.get(id)!, sock, waiting: new Map() };
    let buf = '';
    sock.setEncoding('utf8').on('data', (d) => {
        const lines = (buf += d).split('\n');
        buf = lines.pop()!;
        for (const l of lines) {
            const m = JSON.parse(l);
            c.waiting.get(m.id)?.({ text: m.result?.content?.[0]?.text ?? m.error?.message ?? '', isError: m.error ? true : !!m.result?.isError });
            c.waiting.delete(m.id);
        }
    });
    // Cut off by ShellLeap: nothing the agent asked for gets an answer
    sock.on('error', () => {}).on('close', () => c.waiting.forEach((done) => done({ text: 'disconnected', isError: true })));
    sock.write(JSON.stringify({ token: c.token }) + '\n');
    agents.set(id, c);
    return c;
}
function call(id: string, name: string, args: any): Promise<{ text: string; isError: boolean }> {
    const c = connected(id);
    const n = nextId++;
    return new Promise((done) => {
        c.waiting.set(n, done);
        c.sock.write(JSON.stringify({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    });
}

/* ---------- the kinds of work ---------- */
type Kind = 'command' | 'window' | 'log' | 'transfer' | 'forward' | 'typing' | 'task';
const AGENT_WORK: Kind[] = ['command', 'window', 'log', 'transfer', 'forward', 'typing'];
const KINDS: Kind[] = [...AGENT_WORK, 'task'];

/** The next piece of the upload. A busy computer can pause between two pieces, so a while without one doesn't mean that it stopped. */
const nextPiece = () => { const before = written; return until('the next piece of the upload', () => written > before); };

/** Start one of everything on server 1, and a command by the other agent on server 2. */
async function startAll() {
    const running = {} as Record<Kind | 'other', () => boolean>;
    const asked = (what: string) => () => boxes.some((b) => b.open && (b.message + b.detail).includes(what));
    // The approval windows of these stay open; the rest are allowed
    click = (m, d) => (/sleep 200|echo typed/.test(m + d) ? null : 1);
    void call(two, 'run_command', { host: 'h2', command: 'sleep 400' });
    void call(one, 'run_command', { host: 'h1', command: 'sleep 100' });
    const has = (c: string) => commands.find((x) => x.cmd.includes(c));
    await until('commands', () => !!has('sleep 100') && !!has('sleep 400'));
    running.other = () => has('sleep 400')!.running;
    running.command = () => has('sleep 100')!.running;
    const log = await call(one, 'stream_log', { host: 'h1', path: '/home/tester/app.log' });
    assert.equal(log.isError, false, log.text);
    running.log = () => has('tail')!.running;
    const fwd = await call(one, 'open_forward', { host: 'h1', remote_port: 80 });
    assert.equal(fwd.isError, false, fwd.text);
    const port = Number(JSON.parse(fwd.text).local.split(':')[1]);
    const sock = net.connect(port, '127.0.0.1').on('error', () => {});
    await until('the forward', () => channels.length === 1);
    running.forward = () => !sock.destroyed && !channels[0].destroyed;
    sock.resume();
    const local = path.join(outside, 'up.txt');
    fs.writeFileSync(local, 'x\n'.repeat(3 * 1024 * 1024));
    void call(one, 'upload', { host: 'h1', local_path: local, remote_path: '/home/tester/up.txt' });
    running.transfer = () => Date.now() - lastWrite < 150; // pieces still go out
    await until('the upload', () => written > 0);
    running.task = () => !events.some((e) => e.type === 'end' || e.type === 'done');
    assert.equal((await invoke('ai-agent-start', { sessionId: 'tab-1', goal: 'wait' })).ok, true);
    await until('the task', () => typed.some((t) => t.includes('sleep 300')));
    typed.length = 0;
    void call(one, 'run_command', { host: 'h1', command: 'sleep 200' });
    running.window = asked('sleep 200');
    await until('an open window', running.window);
    // This one waits for its turn: it is over when it was answered without its window ever opening
    let answered = false;
    void call(one, 'send_to_terminal', { session_id: 'tab-1', text: 'echo typed', enter: true }).then(() => (answered = true));
    running.typing = () => !answered || asked('echo typed')();
    await wait(20);
    await nextPiece();
    for (const k of [...KINDS, 'other'] as const) assert.equal(running[k](), true, `${k} runs before the change`);
    return running;
}

/* ---------- the ways of taking access away ---------- */
interface Change {
    name: string;
    store: 'agent-registry' | 'host-storage' | 'ai-config';
    run: () => Promise<any>;
    stops: Kind[];
    /** Also stops the other agent, on the other server. */
    everyone?: boolean;
}
const grantTo = (level: string) => () => invoke('agents-set-grant', { agentId: one, hostId: 'h1', level });
const host1 = (patch: any) => async () => ({ ok: await saveHosts(HOSTS().map((h) => (h.id === 'h1' ? { ...h, ...patch } : h))) });
const CHANGES: Change[] = [
    { name: 'Stop all', store: 'agent-registry', run: () => invoke('agents-stop-all'), stops: AGENT_WORK, everyone: true },
    { name: 'turning agents off', store: 'agent-registry', run: () => invoke('agents-enable', { on: false }), stops: AGENT_WORK, everyone: true },
    { name: 'revoking the agent', store: 'agent-registry', run: () => invoke('agents-revoke', { id: one }), stops: AGENT_WORK },
    { name: 'removing the agent', store: 'agent-registry', run: () => invoke('agents-remove', { id: one }), stops: AGENT_WORK },
    { name: 'agent to Off', store: 'agent-registry', run: grantTo('off'), stops: AGENT_WORK },
    { name: 'agent to Read only', store: 'agent-registry', run: grantTo('read'), stops: AGENT_WORK.filter((k) => k !== 'log') },
    { name: 'agent to "ask me first"', store: 'agent-registry', run: grantTo('unset'), stops: AGENT_WORK },
    { name: 'marking the server Production', store: 'host-storage', run: host1({ production: true }), stops: KINDS },
    { name: 'server data setting to "never"', store: 'host-storage', run: host1({ aiPolicy: 'never' }), stops: KINDS },
    { name: 'server data setting to "local"', store: 'host-storage', run: host1({ aiPolicy: 'local' }), stops: KINDS },
    { name: 'changing the server’s address', store: 'host-storage', run: host1({ address: '10.0.0.99' }), stops: KINDS },
    { name: 'changing the server’s login', store: 'host-storage', run: host1({ username: 'someone' }), stops: KINDS },
    { name: 'deleting the server', store: 'host-storage', run: async () => ({ ok: await saveHosts(HOSTS().slice(1)) }), stops: KINDS },
    { name: 'AI tasks to Off', store: 'ai-config', run: () => invoke('ai-set-task-access', { hostId: 'h1', level: 'off' }), stops: ['task'] },
    { name: 'AI tasks to Read only', store: 'ai-config', run: () => invoke('ai-set-task-access', { hostId: 'h1', level: 'read' }), stops: ['task'] },
    { name: 'AI tasks to "ask me first"', store: 'ai-config', run: () => invoke('ai-set-task-access', { hostId: 'h1', level: 'unset' }), stops: ['task'] },
    { name: 'turning AI off', store: 'ai-config', run: () => invoke('ai-configure', { enabled: false }), stops: ['task'] },
    { name: 'local models only', store: 'ai-config', run: () => invoke('ai-set-local-only', { on: true }), stops: ['task'] },
    { name: 'removing the API key', store: 'ai-config', run: () => invoke('ai-set-key', { kind: 'anthropic', key: '' }), stops: ['task'] },
];

for (const c of CHANGES)
    for (const failing of [false, true])
        test(`${c.name}${failing ? ', and the save fails' : ''}: stops ${c.stops.length === KINDS.length ? 'everything' : c.stops.join(', ')}, leaves the rest`, async () => {
            await fresh();
            const running = await startAll();
            if (failing) block(c.store);
            const r = await c.run();
            assert.equal(r.ok, !failing, r.error);
            const gone = [...c.stops, ...(c.everyone ? ['other' as const] : [])];
            const wrong: string[] = [];
            for (const k of gone) if (!(await soon(() => !running[k]()))) wrong.push(`${k} still runs`);
            const kept = ([...KINDS, 'other'] as const).filter((k) => !gone.includes(k));
            await wait(30);
            if (kept.includes('transfer')) await nextPiece();
            for (const k of kept) if (!running[k]()) wrong.push(`${k} was stopped, though it is still allowed`);
            assert.deepEqual(wrong, []);
            assert.deepEqual(typed, [], 'nothing was typed in the person’s tab');
            if (!failing) return;
            // In force although it isn't on disk, and the person knows
            if (c.store === 'agent-registry') assert.ok(await soon(() => boxes.some((b) => /not saved/.test(b.message))), 'the person is told');
            else if (c.store === 'ai-config') assert.match(r.error, /could not be saved/);
            if (c.stops.includes('command')) {
                const n = commands.length;
                click = () => 0;
                assert.equal((await call(one, 'run_command', { host: 'h1', command: 'sleep 500' })).isError, true);
                assert.equal(commands.length, n, 'no new command starts');
            }
            if (c.stops.includes('task')) {
                events = [];
                const n = typed.length;
                click = () => 0;
                await invoke('ai-agent-start', { sessionId: 'tab-1', goal: 'again' });
                await wait(50);
                assert.equal(typed.length, n, 'no new task types anything');
            }
        });

test('Full control to Ask before changes: what ran without a window stops, a followed log goes on', async () => {
    await fresh('full');
    void call(one, 'run_command', { host: 'h1', command: 'sleep 100' });
    await call(one, 'stream_log', { host: 'h1', path: '/home/tester/app.log' });
    await until('both', () => commands.length === 2);
    assert.equal((await grantTo('ask')()).ok, true);
    assert.ok(await soon(() => !commands.find((c) => c.cmd.includes('sleep 100'))!.running));
    assert.equal(commands.find((c) => c.cmd.includes('tail'))!.running, true);
});

test('more access that could not be saved is not given', async () => {
    await fresh();
    assert.equal((await grantTo('read')()).ok, true);
    block('agent-registry');
    click = () => 1;
    assert.equal((await grantTo('ask')()).ok, false);
    const n = commands.length;
    assert.equal((await call(one, 'run_command', { host: 'h1', command: 'sleep 1' })).isError, true);
    assert.equal(commands.length, n);
});

test('a server marked Production in a save that failed stays Production, and unmarking works again after', async () => {
    await fresh();
    block('host-storage');
    assert.equal((await host1({ production: true })()).ok, false);
    assert.equal((await call(one, 'stat', { host: 'h1', path: 'app.log' })).isError, true);
    unblock();
    assert.equal((await host1({})()).ok, true);
    assert.equal((await call(one, 'stat', { host: 'h1', path: 'app.log' })).isError, false);
});

/* ---------- access goes while something is waiting ---------- */
const LOWER: [string, () => Promise<any>][] = [
    ['agent to Read only', grantTo('read')],
    ['agent to Off', grantTo('off')],
    ['Stop all', () => invoke('agents-stop-all')],
    ['marking it Production', host1({ production: true })],
    ['deleting the server', async () => ({ ok: await saveHosts(HOSTS().slice(1)) })],
    ['changing its address', host1({ address: '10.0.0.99' })],
];
function gate(): [Promise<void>, () => void] {
    let open = () => {};
    return [new Promise<void>((r) => (open = r)), open];
}
for (const [name, lower] of LOWER)
    for (const failing of [false, true]) {
        const title = `${name}${failing ? ' (save fails)' : ''}`;
        const store = /Production|server|address/.test(name) ? 'host-storage' : 'agent-registry';
        test(`${title} while the connection is still being made: the command never starts`, async () => {
            await fresh('full');
            const [p, go] = gate();
            holdConnect = p;
            const r = call(one, 'run_command', { host: 'h1', command: 'sleep 100' });
            await wait(30);
            if (failing) block(store);
            await lower();
            go();
            assert.equal((await r).isError, true);
            assert.equal(commands.length, 0);
        });
        test(`${title} as the person clicks Run: the command never starts`, async () => {
            await fresh('ask');
            const [p, go] = gate();
            click = () => p.then(() => 1);
            const r = call(one, 'run_command', { host: 'h1', command: 'sleep 100' });
            await until('the window', () => boxes.length === 1);
            click = () => 0;
            if (failing) block(store);
            await lower();
            go();
            assert.equal((await r).isError, true);
            assert.equal(commands.length, 0);
        });
        test(`${title} as the server starts the command: it is stopped`, async () => {
            await fresh('full');
            const [p, go] = gate();
            holdExec = p;
            const r = call(one, 'run_command', { host: 'h1', command: 'sleep 100' });
            await until('the start', () => commands.length === 1);
            if (failing) block(store);
            await lower();
            go();
            assert.equal((await r).isError, true);
            assert.equal(commands[0].running, false);
        });
    }

test('access goes while a log starts to be followed: it is not left running', async () => {
    await fresh('ask');
    const [p, go] = gate();
    holdExec = p;
    const r = call(one, 'stream_log', { host: 'h1', path: '/home/tester/app.log' });
    await until('the start', () => commands.length === 1);
    await grantTo('off')();
    go();
    assert.equal((await r).isError, true);
    assert.ok(await soon(() => !commands[0].running));
});

test('OpenSSH before 7.9 ignores the request to stop: ShellLeap ends the command itself, and nothing else', async () => {
    await fresh('full');
    confirms = false;
    version = 'OpenSSH_7.4';
    const rs = ['sleep 101', 'sleep 102', 'sleep 103'].map((command) => call(one, 'run_command', { host: 'h1', command }));
    await until('the commands', () => commands.length === 3);
    await wait(30);
    connected(one).sock.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: nextId - 2 } }) + '\n');
    assert.ok(await soon(() => commands.filter((c) => !c.running).length === 1));
    await wait(50);
    assert.deepEqual(commands.filter((c) => c.running).map((c) => c.cmd), ['sleep 101', 'sleep 103']);
    await grantTo('off')();
    assert.ok(await soon(() => commands.every((c) => !c.running)));
    // A cancelled call gets no answer, so only the other two are asked
    for (const r of [rs[0], rs[2]]) assert.doesNotMatch((await r).text, /may still be running/);
});

test('OpenSSH before 7.9: a followed log’s tail ends too', async () => {
    for (const how of ['stop_stream', 'access']) {
        await fresh('ask');
        confirms = false;
        version = 'OpenSSH_7.6p1';
        const s = await call(one, 'stream_log', { host: 'h1', path: '/home/tester/app.log' });
        await until('the tail', () => commands.length === 1);
        if (how === 'access') await grantTo('off')();
        else await call(one, 'stop_stream', { stream_id: JSON.parse(s.text).stream_id });
        assert.ok(await soon(() => !commands[0].running), how);
    }
});

test('access goes while a forwarded connection is being opened: its channel is closed', async () => {
    await fresh('ask');
    const fwd = JSON.parse((await call(one, 'open_forward', { host: 'h1', remote_port: 80 })).text);
    const [p, go] = gate();
    holdForward = p;
    const sock = net.connect(Number(fwd.local.split(':')[1]), '127.0.0.1').on('error', () => {});
    await wait(50);
    await grantTo('read')();
    await until('the socket to close', () => sock.destroyed);
    go();
    await until('the channel', () => channels.length === 1);
    assert.ok(await soon(() => channels[0].destroyed));
});

test('the first-use question is open when the server is set to Off, marked Production or deleted: the answer isn’t used', async () => {
    for (const lower of [grantTo('off'), host1({ production: true }), async () => ({ ok: await saveHosts(HOSTS().slice(1)) })]) {
        await fresh('none');
        const [p, go] = gate();
        click = () => p.then(() => 2);
        const r = call(one, 'stat', { host: 'h1', path: 'app.log' });
        await until('the question', () => boxes.length === 1);
        await lower();
        go();
        assert.equal((await r).isError, true);
        const g = reg.registry().agents.find((a) => a.id === one)!.grants.h1;
        assert.ok(!g || g.tier < 1, 'no access was saved');
    }
});

const TASK_LOWER: [string, () => Promise<any>][] = [
    ['AI tasks to Off', () => invoke('ai-set-task-access', { hostId: 'h1', level: 'off' })],
    ['AI turned off', () => invoke('ai-configure', { enabled: false })],
    ['local models only', () => invoke('ai-set-local-only', { on: true })],
    ['the server marked Production', host1({ production: true })],
    ['the server deleted', async () => ({ ok: await saveHosts(HOSTS().slice(1)) })],
    ['another provider', () => invoke('ai-configure', { provider: 'local' })],
];
for (const [name, lower] of TASK_LOWER) {
    test(`AI task: ${name} while the model is answering: nothing is typed`, async () => {
        await fresh();
        const [p, go] = gate();
        modelReply = () => p.then(() => 'RUN: sleep 300');
        await invoke('ai-agent-start', { sessionId: 'tab-1', goal: 'wait' });
        await until('the request', () => modelCalls === 1);
        assert.equal((await lower()).ok, true);
        go();
        assert.ok(await soon(() => events.some((e) => e.type === 'end')));
        assert.deepEqual(typed, []);
    });
    test(`AI task: ${name} while its command runs: the output isn’t sent`, async () => {
        await fresh();
        await invoke('ai-agent-start', { sessionId: 'tab-1', goal: 'wait' });
        await until('the command', () => typed.length === 1);
        assert.equal((await lower()).ok, true);
        taps.forEach((t) => t('done\r\n$ '));
        assert.ok(await soon(() => events.some((e) => e.type === 'end')));
        assert.equal(modelCalls, 1);
    });
}

/* ---------- the activity log can't be written ---------- */
const LOG = path.join(dir, 'audit-log.jsonl');
/** Writing to the log fails while fn runs: a folder is in its place. */
async function withoutLog(fn: () => Promise<void>) {
    fs.renameSync(LOG, `${LOG}.kept`);
    fs.mkdirSync(LOG);
    try {
        await fn();
    } finally {
        fs.rmdirSync(LOG);
        fs.renameSync(`${LOG}.kept`, LOG);
    }
}
const logNotices = () => boxes.filter((b) => /activity log/.test(b.message)).length;

for (const level of ['full', 'ask'] as const)
    test(`the activity log can’t be written, ${level === 'full' ? 'Full control' : 'Ask before changes'}: an agent changes nothing, still reads, and the person is told once`, async () => {
        await fresh(level);
        const local = path.join(outside, 'small.txt');
        fs.writeFileSync(local, 'x');
        await withoutLog(async () => {
            for (const [name, args] of [
                ['run_command', { command: 'touch /tmp/x' }],
                ['run_command', { command: 'touch /tmp/y' }],
                ['upload', { local_path: local, remote_path: '/home/tester/small.txt' }],
                ['open_forward', { remote_port: 80 }],
                ['send_to_terminal', { session_id: 'tab-1', text: 'touch /tmp/z', enter: true }],
            ] as const) {
                const r = await call(one, name, name === 'send_to_terminal' ? args : { host: 'h1', ...args });
                assert.equal(r.isError, true, `${name} is refused`);
                assert.match(r.text, /activity log.*Nothing was done/);
            }
            assert.deepEqual(commands, []);
            assert.deepEqual(typed, []);
            assert.equal(written, 0);
            const read = await call(one, 'stat', { host: 'h1', path: 'app.log' });
            assert.equal(read.isError, false, read.text);
            assert.ok(await soon(() => logNotices() === 1));
        });
        assert.equal((await call(one, 'run_command', { host: 'h1', command: 'touch /tmp/x' })).isError, false, 'changes work again with the log');
        assert.equal(logNotices(), 1);
    });

test('the activity log can’t be written: an AI task types no change, and stops', async () => {
    await fresh();
    modelReply = async () => 'RUN: touch /tmp/x';
    await withoutLog(async () => {
        await invoke('ai-agent-start', { sessionId: 'tab-1', goal: 'wait' });
        await until('the end', () => events.some((e) => e.type === 'end') || typed.length > 0);
        assert.deepEqual(typed, []);
        assert.match(events.find((e) => e.type === 'end').reason, /activity log/);
    });
});

test('the activity log is removed while ShellLeap runs: changes go on in a new, readable one', async () => {
    await fresh('full');
    const change = (command: string) => call(one, 'run_command', { host: 'h1', command });
    assert.equal((await change('touch /tmp/before')).isError, false);
    fs.rmSync(LOG);
    const r = await change('touch /tmp/after');
    assert.equal(r.isError, false, r.text);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { entries, brokenAt } = (require('../services/ai/audit') as typeof import('../services/ai/audit')).readAll();
    assert.equal(brokenAt, -1);
    assert.ok(entries.some((e) => /after/.test(e.detail ?? '')));
});

test('a line cut off by a crash: the next change still has a readable entry', async () => {
    await fresh('full');
    fs.appendFileSync(LOG, '{"iv":"abc","ta');
    assert.equal((await call(one, 'run_command', { host: 'h1', command: 'touch /tmp/after-crash' })).isError, false);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { entries, brokenAt } = (require('../services/ai/audit') as typeof import('../services/ai/audit')).readAll();
    assert.ok(entries.some((e) => e.action === 'agent:approval' && /after-crash/.test(e.detail ?? '')));
    assert.notEqual(brokenAt, -1, 'the damage still shows');
    fs.rmSync(LOG); // the damage is not for the next case
});

test('a half-written line in the activity log is removed, so the next entry is readable', async () => {
    await fresh('full');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const log = require('../services/ai/audit') as typeof import('../services/ai/audit');
    const real = fs.appendFileSync;
    // A disk that fills up in the middle of the line
    fs.appendFileSync = ((f: string, d: string, o: any) => {
        real(f, d.slice(0, 40), o);
        throw new Error('ENOSPC');
    }) as any;
    try {
        assert.equal((await call(one, 'run_command', { host: 'h1', command: 'touch /tmp/x' })).isError, true);
    } finally {
        fs.appendFileSync = real;
    }
    assert.equal((await call(one, 'run_command', { host: 'h1', command: 'touch /tmp/y' })).isError, false);
    const { entries, brokenAt } = log.readAll();
    assert.equal(brokenAt, -1);
    assert.ok(entries.some((e) => /touch \/tmp\/y/.test(e.detail ?? '')));
});

test('AI task: two saved servers with the same login: the one that allows least decides', async () => {
    await fresh();
    await saveHosts([...HOSTS(), { id: 'h3', label: 'same as one', address: '10.0.0.5', port: 22, username: 'tester' }]);
    await invoke('ai-set-task-access', { hostId: 'h3', level: 'off' });
    await invoke('ai-agent-start', { sessionId: 'tab-1', goal: 'wait' });
    await until('the end', () => events.some((e) => e.type === 'end'));
    assert.deepEqual(typed, []);
});

test('an older server that doesn’t confirm the stop: the agent and the person are told it may still run', async () => {
    await fresh('ask');
    confirms = false;
    version = 'OpenSSH_7.6p1';
    hasPs = false; // ShellLeap can't find the process either
    const r = call(one, 'run_command', { host: 'h1', command: 'sleep 100' });
    await until('the command', () => commands.length === 1);
    await grantTo('read')();
    assert.match((await r).text, /may still be running/);
    assert.ok(await soon(() => boxes.some((b) => /may still be running/.test(b.message) && /sleep 100/.test(b.detail))));
});

test('an upload that is stopped by setting the server to Off: the agent gets an answer', async () => {
    await fresh('ask');
    const local = path.join(outside, 'stopped.txt');
    fs.writeFileSync(local, 'x\n'.repeat(1024 * 1024));
    const r = call(one, 'upload', { host: 'h1', local_path: local, remote_path: '/home/tester/up.txt' });
    await until('the upload', () => written > 0);
    await grantTo('off')();
    const said = await Promise.race([r, wait(6000).then(() => ({ text: 'no answer', isError: false }))]);
    assert.match(said.text, /^Stopped: /);
});

test('turning AI off ends a question that is being answered', async () => {
    await fresh();
    modelReply = () => new Promise(() => {});
    const p = await invoke('ai-prepare', { purpose: 'ask', sessionId: 'tab-1', hostId: 'h1', text: 'x', request: 'why' });
    const r = invoke('ai-run', { id: p.id });
    await until('the request', () => modelCalls === 1);
    await invoke('ai-configure', { enabled: false });
    assert.equal((await r).ok, false);
    assert.equal(aiConfig().enabled, false);
});

/* ---------- a lower setting that could not be saved ---------- */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const later = require('../services/unsavedAccess') as typeof import('../services/unsavedAccess');
const onDisk = (store: string) => JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, `${store}.json`), 'utf8')).data, 'base64').toString());

test('a lower level that could not be saved is saved within a minute, once the disk works again', async () => {
    for (const [store, lower, saved] of [
        ['agent-registry', grantTo('off'), () => onDisk('agent-registry').agents[0].grants.h1.tier === -1],
        ['ai-config', () => invoke('ai-set-task-access', { hostId: 'h1', level: 'off' }), () => onDisk('ai-config').taskAccess.h1 === 'off'],
    ] as [string, () => Promise<any>, () => boolean][]) {
        await fresh();
        later.retryUnsaved(); // nothing left from an earlier case: its timer ends
        const real = globalThis.setInterval;
        const ticks: (() => void)[] = [];
        globalThis.setInterval = ((fn: any, ms: number) => (ms === 60_000 && ticks.push(fn), real(fn, ms))) as any;
        block(store);
        try {
            assert.equal((await lower()).ok, false);
        } finally {
            globalThis.setInterval = real;
        }
        assert.equal(ticks.length, 1, 'it is tried again every minute');
        ticks[0]();
        assert.equal(saved(), false, 'the disk is still full');
        unblock();
        ticks[0]();
        assert.equal(saved(), true, store);
        assert.ok(await soon(() => boxes.some((b) => /saved now/.test(b.message)), 3000), 'the person is told');
    }
});

test('closing saves a lower level first, and asks when that fails', async () => {
    await fresh();
    assert.equal(later.mayClose(), true, 'nothing unsaved: no question');
    block('agent-registry');
    blockNote();
    await grantTo('off')();
    assert.equal(later.mayClose(), false);
    click = () => 0;
    assert.equal(await later.askToClose(), false, 'the first button keeps ShellLeap open');
    assert.equal(later.mayClose(), false);
    unblock();
    assert.equal(later.mayClose(), true, 'saved while closing');
    assert.equal(onDisk('agent-registry').agents[0].grants.h1.tier, -1);
    // The person may still choose to close, and is asked again after the next failure
    block('agent-registry');
    blockNote();
    await invoke('agents-stop-all');
    click = () => 1;
    assert.equal(await later.askToClose(), true);
    assert.equal(later.mayClose(), true);
    // The question about live sessions comes next; cancelled there, ShellLeap stays open and asks again later
    later.closeCancelled();
    assert.equal(later.mayClose(), false);
    assert.equal(await later.askToClose(), true);
    await invoke('agents-enable', { on: false });
    assert.equal(later.mayClose(), false);
});

test('"Quit without saving" still saves when the disk works again', async () => {
    await fresh();
    block('agent-registry');
    blockNote();
    await grantTo('off')();
    click = () => (unblock(), 1); // the disk is freed while the question is open
    assert.equal(await later.askToClose(), true);
    assert.equal(later.mayClose(), true);
    assert.equal(onDisk('agent-registry').agents[0].grants.h1.tier, -1, 'saved after all');
});

test('closing asks when a server marked Production could not be saved', async () => {
    await fresh();
    block('host-storage');
    await host1({ production: true })();
    assert.equal(later.mayClose(), false);
    unblock();
    await host1({ production: true })();
    assert.equal(later.mayClose(), true);
});

test('locked, an unsaved lower level still asks on closing, and is saved after the unlock', async () => {
    await fresh();
    block('agent-registry');
    blockNote();
    await grantTo('off')();
    unblock();
    storage.lockVault();
    assert.equal(later.mayClose(), false);
    await handlers['security-set-password']({}, PASSWORD);
    later.retryUnsaved();
    assert.equal(onDisk('agent-registry').agents[0].grants.h1.tier, -1);
    assert.equal(later.mayClose(), true);
});
