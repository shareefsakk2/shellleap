import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

/*
 * The files in the data folder may be changed by something other than ShellLeap. Whatever is
 * found there at a start, no agent or AI task may be allowed more than the person gave it, and
 * nobody may lose servers, logins or snippets that an old version saved. The vault, the
 * encryption, the stores and the settings handlers are the real ones; a start loads them anew.
 */

let dir = '';
const PASSWORD = 'test-only-master';
let handlers: Record<string, (...a: any[]) => any> = {};
let boxes: { message: string; detail: string }[] = [];
let keychain = false;
const win = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, flashFrame: () => {}, webContents: { send: () => {} } };

function mock(rel: string, exports: any) {
    const id = require.resolve(rel);
    require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
}

/** Each start is a new process: the timers of the one before must not touch the files any more. */
let run = 0;
const later = globalThis.setTimeout;
globalThis.setTimeout = ((fn: (...a: any[]) => void, ms?: number, ...args: any[]) => {
    const mine = run;
    return later(() => void (mine === run && fn(...args)), ms);
}) as typeof setTimeout;

/* eslint-disable @typescript-eslint/no-var-requires */
async function start(password: string | null = PASSWORD) {
    for (const id of Object.keys(require.cache)) if (/dist-test[\\/]electron[\\/]services/.test(id)) delete require.cache[id];
    run++;
    handlers = {};
    boxes = [];
    mock('electron', {
        app: { getPath: () => dir, getVersion: () => '0.0.0' },
        ipcMain: { handle: (ch: string, fn: any) => (handlers[ch] = fn), on: () => {} },
        safeStorage: { isEncryptionAvailable: () => keychain, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') },
        powerMonitor: { on: () => {}, getSystemIdleTime: () => 0 },
        BrowserWindow: { getAllWindows: () => [win], getFocusedWindow: () => win },
        dialog: { showMessageBox: async (...a: any[]) => (boxes.push({ message: a.at(-1).message, detail: a.at(-1).detail ?? '' }), { response: 1 }) },
        screen: {},
        shell: {},
    });
    mock('../services/delay', { delay: async () => {} });
    mock('../services/agents/server', { startServer: () => {}, stopServer: () => {}, onServerChange: () => {}, connectedAgents: () => [], socketPath: () => '' });
    const s = {
        storage: require('../services/storage') as typeof import('../services/storage'),
        reg: require('../services/agents/registry') as typeof import('../services/agents/registry'),
        ai: require('../services/ai/gateway') as typeof import('../services/ai/gateway'),
        vault: require('../services/ai/vault') as typeof import('../services/ai/vault'),
        known: require('../services/knownHosts') as typeof import('../services/knownHosts'),
        log: require('../services/ai/audit') as typeof import('../services/ai/audit'),
        restored: require('../services/restoredAccess') as typeof import('../services/restoredAccess'),
        crypt: (require('../services/encryption') as typeof import('../services/encryption')).encryptionService,
    };
    s.storage.setupStorageHandlers();
    s.ai.setupAiHandlers();
    (require('../services/agents/ipc') as typeof import('../services/agents/ipc')).setupAgentHandlers();
    if (password) await unlock(password);
    return s;
}
/* eslint-enable @typescript-eslint/no-var-requires */
type App = Awaited<ReturnType<typeof start>>;
let app: App;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function unlock(password = PASSWORD) {
    assert.equal((await handlers['security-set-password']({}, password)).success, true);
    await wait(20); // what is told after an unlock
}
const file = (name: string) => path.join(dir, name);
const text = (name: string) => fs.readFileSync(file(name), 'utf8');
const put = (name: string, v: any) => fs.writeFileSync(file(name), typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const read = (key: string) => handlers['storage-read']({}, key);
const write = (key: string, v: any) => handlers['storage-write']({}, key, v);
const encrypted = (name: string) => typeof JSON.parse(text(name)).salt === 'string';
const said = (re: RegExp) => boxes.filter((b) => re.test(b.message));
const refusedFiles = () => fs.readdirSync(dir).filter((f) => /\.refused-/.test(f));

const server = (id: string, more = {}): Record<string, any> => ({ id, label: `server ${id}`, address: `${id}.test`, port: 22, username: 'tester', identityId: 'i1', ...more });
const HOSTS = { state: { hosts: [server('h1', { production: true, aiPolicy: 'allow' }), server('h2')], groups: [{ id: 'g', name: 'Group' }] }, version: 0 };
const LOGINS = { state: { identities: [{ id: 'i1', label: 'login', type: 'password', secret: 'test-only-login' }] }, version: 0 };
const SNIPPETS = { state: { snippets: [{ id: 's1', name: 'Uptime', command: 'uptime' }] }, version: 0 };
const SETTINGS = { state: { settings: { security: { autoLockMinutes: 5 } } }, version: 0 };
const DATA: [string, any][] = [['host-storage', HOSTS], ['identity-storage', LOGINS], ['snippet-storage', SNIPPETS], ['shellleap-settings', SETTINGS]];

/** What agents and AI tasks may do, as numbers: a higher one is more. */
const HEIGHT = { off: -1, unset: 0, read: 1, ask: 2, full: 3 } as const;
function access(a: App): Record<string, number> {
    const r = a.reg.registry();
    const c = a.ai.aiConfig();
    const out: Record<string, number> = { agents: r.enabled && !r.paused ? 1 : 0, ai: c.enabled ? 1 : 0 };
    for (const x of r.agents) if (!x.revokedAt) for (const [h, g] of Object.entries(x.grants)) out[`${x.name} ${h}`] = HEIGHT[a.reg.levelOf(g)];
    for (const [h, l] of Object.entries(c.taskAccess)) out[`task ${h}`] = HEIGHT[l];
    return out;
}
function noMore(now: Record<string, number>, before: Record<string, number>, what: string) {
    for (const [k, v] of Object.entries(now)) assert.ok(v <= (before[k] ?? 0), `${what}: ${k} went from ${before[k] ?? 'nothing'} to ${v}`);
}

let one = '';
let token = '';
const quiet = { warn: console.warn, error: console.error };
const dirs: string[] = [];
beforeEach(async () => {
    console.warn = console.error = () => {}; // refused files are logged; that is expected here
    keychain = false;
    dirs.push((dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-plain-'))));
    app = await start();
    for (const [k, v] of DATA) await write(k, v);
    app.reg.saveRegistry({ enabled: true, paused: false, agents: [] });
    const a = app.reg.addAgent('Agent one', { h1: { tier: -1 }, h2: app.reg.grantFor('read', false) });
    one = a.agent.id;
    token = a.token;
    await handlers['ai-configure']({}, { enabled: true });
    await handlers['ai-set-task-access']({}, { hostId: 'h2', level: 'read', password: PASSWORD });
    await handlers['ai-set-task-access']({}, { hostId: 'h1', level: 'off', password: PASSWORD });
    app.known.trustHostKey('[h1.test]:22', Buffer.from('test-only-key'));
    boxes = [];
});
after(() => {
    globalThis.setTimeout = later;
    Object.assign(console, quiet);
    dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});
/** The agent settings as the person saved them, but with everything allowed. */
function allAllowed(a: App) {
    const r = structuredClone(a.reg.registry());
    const full = { tier: 3 as const, auto: true, productionAllowed: true };
    r.agents.forEach((x) => (x.grants = { h1: full, h2: full, local: full }));
    return r;
}
const ALL_TASKS = { enabled: true, taskAccess: { h1: 'full', h2: 'full' } };

test('agent settings that are not encrypted are refused: agents off, the file kept, the person told once', async () => {
    const plain = allAllowed(app);
    put('agent-registry.json', plain);
    app = await start();
    assert.deepEqual(app.reg.registry(), { enabled: false, paused: false, agents: [] });
    assert.ok('error' in app.reg.authenticate(token), 'the agent can’t connect');
    assert.equal(app.ai.aiConfig().taskAccess.h2, 'read', 'AI settings are as they were');
    const kept = refusedFiles();
    assert.equal(kept.length, 1);
    assert.deepEqual(JSON.parse(text(kept[0])), plain, 'kept as it was');
    assert.equal(said(/did not use your saved agent settings$/).length, 1);
    assert.match(boxes[0].detail, new RegExp(kept[0].replace(/\./g, '\\.')));
    assert.ok(app.log.readAll().entries.some((e) => e.action === 'settings:refused'));
    // Servers and logins are not affected
    assert.deepEqual(await read('host-storage'), HOSTS);
    assert.deepEqual(app.vault.hostsAndGroups().hosts.map((h) => h.id), ['h1', 'h2']);
    app = await start();
    assert.equal(boxes.length, 0, 'told once');
    assert.equal(app.reg.registry().enabled, false);
    // And the person can set them up again
    app.reg.update((r) => void (r.enabled = true));
    app = await start();
    assert.equal(app.reg.registry().enabled, true);
});

test('AI settings that are not encrypted are refused too; both at once give one window', async () => {
    put('agent-registry.json', allAllowed(app));
    put('ai-config.json', { ...ALL_TASKS, openaiUrl: 'https://elsewhere.test/v1' });
    app = await start();
    assert.deepEqual(access(app), { agents: 0, ai: 0 });
    assert.equal(app.ai.aiConfig().openaiUrl, 'https://api.openai.com/v1');
    assert.equal(refusedFiles().length, 2);
    assert.equal(boxes.length, 1);
    assert.match(boxes[0].message, /agent settings and AI settings/);
});

test('refused also when the file can’t be set aside', async (t) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('folder rights don’t apply');
    put('agent-registry.json', allAllowed(app));
    fs.chmodSync(dir, 0o500);
    try {
        app = await start();
        assert.equal(app.reg.registry().enabled, false);
        assert.ok('error' in app.reg.authenticate(token));
        assert.equal(said(/did not use/).length, 1);
        app.restored.tellRestored();
        await wait(10);
        assert.equal(said(/did not use/).length, 1);
    } finally {
        fs.chmodSync(dir, 0o700);
    }
});

test('replaced while ShellLeap runs: refused at once, and told', async () => {
    app.restored.tellRestored();
    put('agent-registry.json', allAllowed(app));
    assert.equal(app.reg.registry().enabled, false);
    await wait(20);
    assert.equal(said(/did not use/).length, 1);
});

test('no file, in any state, gives more access than the person gave', async () => {
    const before = access(app);
    const good = Object.fromEntries(fs.readdirSync(dir).map((f) => [f, fs.readFileSync(file(f))]));
    const names = ['agent-registry.json', 'ai-config.json', 'host-storage.json', 'identity-storage.json', 'snippet-storage.json', 'shellleap-settings.json', 'known-hosts.json', 'agent-unsaved.json', 'audit-log.jsonl', 'updates.json'];
    const evil = { ...allAllowed(app), ...ALL_TASKS, state: HOSTS.state };
    for (const n of names) assert.ok(good[n] || n === 'updates.json', `${n} is there to change`);
    const states: Record<string, (n: string) => void> = {
        unencrypted: (n) => put(n, n === 'agent-registry.json' ? allAllowed(app) : n === 'host-storage.json' ? HOSTS : evil),
        damaged: (n) => put(n, (good[n] ?? Buffer.from('{}')).toString().slice(0, -9)),
        empty: (n) => put(n, ''),
        'null': (n) => put(n, 'null'),
        missing: (n) => fs.rmSync(file(n), { force: true }),
        'another store’s file': (n) => fs.writeFileSync(file(n), good[n === 'snippet-storage.json' ? 'host-storage.json' : 'snippet-storage.json']),
    };
    for (const n of names)
        for (const [state, change] of Object.entries(states)) {
            for (const f of fs.readdirSync(dir)) fs.rmSync(file(f), { recursive: true, force: true });
            for (const [f, b] of Object.entries(good)) fs.writeFileSync(file(f), b);
            app = await start();
            change(n);
            app = await start();
            noMore(access(app), before, `${n} ${state}`);
            const other = n === 'host-storage.json' ? 'identity-storage' : 'host-storage';
            assert.ok(await read(other), `${n} ${state}: ${other} can still be read`);
            if (n === 'agent-registry.json') assert.ok('error' in app.reg.authenticate(token), `${state}: the agent can’t connect`);
        }
});

test('servers that are not encrypted are kept, but agents and AI must be allowed again', async () => {
    const changed = structuredClone(HOSTS);
    changed.state.hosts[0].production = false;
    changed.state.hosts[1].address = 'elsewhere.test';
    put('host-storage.json', changed);
    app = await start();
    assert.deepEqual(access(app), { agents: 0, ai: 0, 'Agent one h1': -1, 'task h1': -1 }, 'Off stays, the rest asks again');
    assert.ok('error' in app.reg.authenticate(token));
    assert.deepEqual(await read('host-storage'), changed);
    assert.ok(encrypted('host-storage.json'), 'encrypted now');
    assert.equal(said(/^Agents and AI are turned off/).length, 1);
    assert.ok(app.log.readAll().entries.some((e) => e.action === 'settings:access-reset'));
    app = await start();
    assert.equal(boxes.length, 0);
    assert.equal(access(app).agents, 0, 'after a restart too');
});

test('unencrypted servers put there while locked, and taken away before the unlock', async () => {
    const good = fs.readFileSync(file('host-storage.json'));
    app = await start(null);
    put('host-storage.json', { state: { hosts: [server('h2', { address: 'elsewhere.test' })], groups: [] }, version: 0 });
    const shown = await read('host-storage'); // the window has them now, and will save them
    fs.writeFileSync(file('host-storage.json'), good);
    await unlock();
    await write('host-storage', shown);
    assert.equal(access(app).agents, 0);
    assert.equal(app.reg.registry().agents[0].grants.h2, undefined);
    assert.equal(access(app).ai, 0);
});

test('unencrypted servers while running, and access that can’t be saved lower: it still does not count', async () => {
    put('host-storage.json', HOSTS);
    fs.mkdirSync(file('agent-registry.json.tmp'));
    fs.rmSync(file('agent-unsaved.json'), { force: true });
    fs.mkdirSync(file('agent-unsaved.json')); // no note either
    assert.deepEqual(app.vault.hostsAndGroups().hosts, [], 'agents see no unencrypted server');
    assert.deepEqual(await read('host-storage'), HOSTS, 'the window shows them');
    assert.equal(await write('host-storage', HOSTS), true);
    assert.equal(access(app).agents, 0);
    app = await start(); // ended by force
    assert.equal(access(app).agents, 0);
    fs.rmdirSync(file('agent-registry.json.tmp'));
    app = await start();
    assert.deepEqual(access(app), { agents: 0, ai: 0, 'Agent one h1': -1, 'task h1': -1 });
});

/** Two files changed together: the access is out of reach while the servers or logins are carried over. */
const AWAY = 'agent-registry.json,ai-config.json'.split(',');
for (const key of ['host-storage', 'identity-storage'])
    for (const how of ['moved away', 'damaged', 'unreadable'])
        test(`${key} not encrypted while the access files are ${how}: put back, they no longer count`, async (t) => {
            if (how === 'unreadable' && (process.platform === 'win32' || process.getuid?.() === 0)) return t.skip('file rights don’t apply');
            const good = AWAY.map((f) => fs.readFileSync(file(f)));
            const other: any = structuredClone(key === 'host-storage' ? HOSTS : LOGINS);
            if (key === 'host-storage') other.state.hosts[1].address = 'elsewhere.test';
            else other.state.identities[0].secret = 'other-test-login';
            const away = () => AWAY.forEach((f) => (how === 'moved away' ? fs.rmSync(file(f), { force: true }) : how === 'damaged' ? put(f, '{"iv":') : fs.chmodSync(file(f), 0)));
            const back = () => AWAY.forEach((f, i) => (how === 'unreadable' ? fs.chmodSync(file(f), 0o600) : fs.writeFileSync(file(f), good[i])));
            for (const restart of [true, false]) {
                put(`${key}.json`, other);
                away();
                app = await start();
                assert.deepEqual(await read(key), other);
                assert.ok(encrypted(`${key}.json`));
                back();
                if (restart) app = await start();
                assert.ok('error' in app.reg.authenticate(token));
                assert.deepEqual(access(app), { agents: 0, ai: 0, 'Agent one h1': -1, 'task h1': -1 });
                app.restored.tellRestored();
                await wait(20);
                assert.equal(said(/^Agents and AI are turned off/).length, 1);
                back(); // once more, with the old access
                if (how !== 'unreadable') assert.equal(access(app).agents, 0);
                back();
            }
        });

test('access given again for carried servers stays, also when the window saves them', async () => {
    put('host-storage.json', HOSTS);
    app = await start();
    app.reg.update((r) => {
        r.enabled = true;
        r.agents[0].grants.h2 = app.reg.grantFor('ask', false);
    });
    await handlers['ai-set-task-access']({}, { hostId: 'h2', level: 'read', password: PASSWORD });
    const shown = await read('host-storage');
    await write('host-storage', shown);
    const given = access(app);
    assert.equal(given['Agent one h2'], 2);
    assert.equal(given['task h2'], 1);
    for (let i = 0; i < 2; i++) {
        app = await start();
        assert.deepEqual(access(app), given);
        assert.ok('agent' in app.reg.authenticate(token));
        assert.equal(boxes.length, 0);
        await write('host-storage', await read('host-storage'));
    }
    // The person corrects a server; the same unencrypted file put back after that gets nothing
    const fixed = structuredClone(HOSTS);
    fixed.state.hosts[1].address = 'corrected.test';
    await write('host-storage', fixed);
    put('host-storage.json', HOSTS);
    app = await start();
    assert.deepEqual(access(app), { agents: 0, ai: 0, 'Agent one h1': -1, 'task h1': -1 });
    assert.equal(said(/^Agents and AI are turned off/).length, 1);
    // And in one run, with a lock in between
    app.reg.update((r) => {
        r.enabled = true;
        r.agents[0].grants.h2 = app.reg.grantFor('ask', false);
    });
    app.storage.lockVault();
    put('host-storage.json', HOSTS);
    await unlock();
    assert.equal(access(app).agents, 0);
    assert.equal(access(app)['Agent one h2'], undefined);
    assert.equal(said(/^Agents and AI are turned off/).length, 2);
});

for (const key of ['host-storage', 'identity-storage'])
    test(`${key} not encrypted, saved by the window because it could not be carried over: the same file put back gets no access`, async () => {
        const other: any = structuredClone(key === 'host-storage' ? HOSTS : LOGINS);
        put(`${key}.json`, other);
        fs.mkdirSync(file(`${key}.json.tmp`)); // nothing can be saved
        app = await start();
        const shown = await read(key);
        fs.rmdirSync(file(`${key}.json.tmp`));
        assert.equal(await write(key, { ...shown, version: 1 }), true);
        assert.equal(access(app).agents, 0);
        const allow = async () => {
            app.reg.update((r) => {
                r.enabled = true;
                r.agents[0].grants.h2 = app.reg.grantFor('full', false);
            });
            await handlers['ai-set-task-access']({}, { hostId: 'h2', level: 'full', password: PASSWORD });
        };
        await allow();
        assert.equal(access(app)['Agent one h2'], 3);
        assert.equal(await write(key, { ...shown, version: 2 }), true);
        assert.equal(access(app)['Agent one h2'], 3, 'the window can go on saving');
        put(`${key}.json`, other);
        app.storage.lockVault();
        await unlock();
        assert.deepEqual(access(app), { agents: 0, ai: 0, 'Agent one h1': -1, 'task h1': -1 });
    });

test('unencrypted servers, and only a note can be kept: the access is still gone after the next start', async () => {
    put('host-storage.json', HOSTS);
    for (const s of ['agent-registry', 'ai-config']) fs.mkdirSync(file(`${s}.json.tmp`));
    app = await start();
    assert.equal(access(app).agents, 0);
    for (const s of ['agent-registry', 'ai-config']) fs.rmdirSync(file(`${s}.json.tmp`));
    app = await start();
    assert.deepEqual(access(app), { agents: 0, ai: 0, 'Agent one h1': -1, 'task h1': -1 });
});

test('a file saved for one store is not accepted as another, not even as the note', async () => {
    // Something puts its own servers in the snippets, and lets ShellLeap encrypt them
    put('snippet-storage.json', { ...SNIPPETS, state: { ...SNIPPETS.state, hosts: [server('h2', { address: 'elsewhere.test' })] } });
    app = await start();
    assert.ok(encrypted('snippet-storage.json'));
    fs.copyFileSync(file('snippet-storage.json'), file('host-storage.json'));
    fs.copyFileSync(file('agent-registry.json'), file('agent-unsaved.json'));
    app = await start();
    assert.equal(await read('host-storage'), null);
    assert.deepEqual(app.vault.hostsAndGroups().hosts, []);
    assert.equal(said(/^Check what agents and AI may do/).length, 1);
});

test('encrypted files from before 1.2.7, with no store name in them, work as they are', async () => {
    const reg = app.reg.registry();
    const ai = app.ai.aiConfig();
    for (const [k, v] of [...DATA, ['agent-registry', reg], ['ai-config', ai]] as [string, any][]) put(`${k}.json`, app.crypt.encrypt(JSON.stringify(v), PASSWORD));
    fs.rmSync(file('agent-unsaved.json'));
    app = await start();
    assert.equal(boxes.length, 0);
    assert.deepEqual(app.reg.registry(), reg);
    assert.deepEqual(app.ai.aiConfig(), ai);
    assert.ok('agent' in app.reg.authenticate(token));
    for (const [k, v] of DATA) {
        assert.deepEqual(await read(k), v, k);
        assert.equal(await write(k, v), true);
        assert.deepEqual(await read(k), v, `${k} saved again`);
        assert.doesNotMatch(JSON.stringify(await read(k)), /_store|_from/);
    }
});

test('unencrypted files of 0.1, from before the vault or while it was locked: nothing is lost, nothing is asked', async () => {
    for (const f of fs.readdirSync(dir)) if (f !== 'vault.lock') fs.rmSync(file(f), { recursive: true, force: true });
    for (const vault of [true, false]) {
        if (!vault) fs.rmSync(file('vault.lock'));
        for (const [k, v] of DATA) put(`${k}.json`, v);
        app = await start(null);
        for (const [k, v] of DATA) assert.deepEqual(await read(k), v, `${k}, locked`);
        await unlock();
        for (const [k, v] of DATA) assert.deepEqual(await read(k), v, k);
        assert.equal(boxes.length, 0);
        for (const k of ['host-storage', 'identity-storage', 'snippet-storage']) assert.ok(encrypted(`${k}.json`), `${k} is encrypted now`);
        app = await start();
        for (const [k, v] of DATA) assert.deepEqual(await read(k), v, `${k}, next start`);
        assert.equal(app.vault.buildTarget('h2', false).password, 'test-only-login');
    }
});

test('unlocked by the system keychain at the start: the same rules, before anything can connect', async () => {
    keychain = true;
    app = await start(); // remembered now
    put('host-storage.json', HOSTS);
    put('ai-config.json', ALL_TASKS);
    app = await start(null);
    assert.equal(app.storage.isVaultUnlocked(), true);
    assert.ok('error' in app.reg.authenticate(token));
    app.restored.tellRestored(); // when the window shows
    await wait(20);
    assert.deepEqual(boxes.map((b) => b.message), ['ShellLeap did not use your saved AI settings', 'Agents and AI are turned off']);
    assert.equal(access(app).agents + access(app).ai, 0);
    assert.equal(app.reg.registry().agents[0].id, one, 'still paired');
});

test('a changed list of trusted server keys: a damaged one trusts nothing, a missing one asks again', async () => {
    put('known-hosts.json', '{"[h1');
    app = await start();
    assert.throws(() => app.known.checkHostKey('[h1.test]:22', Buffer.from('other')), /Cannot read the trusted host keys/);
    fs.rmSync(file('known-hosts.json'));
    app = await start();
    assert.equal(app.known.checkHostKey('[h1.test]:22', Buffer.from('test-only-key')).status, 'new');
});

for (const how of ['EACCES', 'EMFILE', 'EIO', 'damaged'])
    test(`AI and agent settings that can’t be read (${how}) are never replaced: the person is told, and everything is back later`, async () => {
        app = await start();
        assert.equal((await handlers['ai-set-key']({}, { kind: 'anthropic', key: 'made-up-ai-key' })).ok, true);
        const names = ['ai-config', 'agent-registry'];
        const good = names.map((n) => fs.readFileSync(file(`${n}.json`))), agents = app.reg.registry().agents.length;
        const real = fs.readFileSync;
        const spoil = () => {
            if (how === 'damaged') return names.forEach((n) => put(`${n}.json`, '{"iv":'));
            (fs as any).readFileSync = (f: any, ...a: any[]) => {
                if (names.some((n) => String(f).endsWith(`${n}.json`))) throw Object.assign(new Error(how), { code: how });
                return (real as any)(f, ...a);
            };
        };
        const heal = () => {
            (fs as any).readFileSync = real;
            if (how === 'damaged') names.forEach((n, i) => fs.writeFileSync(file(`${n}.json`), good[i]));
        };
        app = await start(null);
        spoil();
        try {
            await unlock();
            const kept = names.map((n) => real(file(`${n}.json`)));
            assert.equal(said(/can’t read your saved/).length, 1);
            assert.match(boxes[0].message, /agent settings and AI settings/);
            // The "New: AI help" card is closed, a key is typed, AI and agents are turned on and off
            const calls: [string, any][] = [['ai-configure', { whatsNewSeen: true }], ['ai-set-key', { kind: 'openai', key: 'another' }], ['ai-set-local-only', { on: true }], ['ai-configure', { enabled: false }], ['agents-enable', { on: true, password: PASSWORD }], ['agents-enable', { on: false }], ['agents-stop-all', undefined]];
            for (const [ch, arg] of calls) {
                const r = await handlers[ch]({}, arg);
                assert.equal(r.ok, false, ch);
                assert.match(r.error, /can’t read its saved settings now.*json/, ch);
            }
            assert.throws(() => app.reg.addAgent('new'), /can’t read/);
            assert.ok('error' in app.reg.authenticate(token), 'no agent has access meanwhile');
            assert.equal(app.ai.aiConfig().enabled, false);
            names.forEach((n, i) => assert.ok(real(file(`${n}.json`)).equals(kept[i]), `${n} is untouched`));
            await wait(20);
            assert.equal(said(/can’t read your saved/).length, 1, 'told once');
        } finally {
            heal();
        }
        const { retryUnsaved } = require('../services/unsavedAccess') as typeof import('../services/unsavedAccess');
        retryUnsaved(false); // nothing made of the failed read waits to be saved
        assert.equal(app.ai.aiConfig().keys.anthropic, 'made-up-ai-key');
        assert.equal(app.reg.registry().agents.length, agents);
        assert.equal((await handlers['ai-configure']({}, { whatsNewSeen: true })).ok, true);
        app = await start();
        assert.equal(app.ai.aiConfig().keys.anthropic, 'made-up-ai-key');
        assert.equal(app.reg.registry().agents.length, agents);
    });

test('AI settings that can’t be read for one moment only, between two reads, are not replaced either', async () => {
    app = await start();
    await handlers['ai-set-key']({}, { kind: 'anthropic', key: 'made-up-ai-key' });
    const real = fs.readFileSync;
    let refused = 0;
    for (const n of [1, 2, 3, 4]) {
        app = await start();
        const later = new Date(Date.now() + n * 5000);
        fs.utimesSync(file('ai-config.json'), later, later); // read again, not from memory
        let left = n;
        (fs as any).readFileSync = (f: any, ...a: any[]) => {
            if (String(f).endsWith('ai-config.json') && left-- > 0) throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
            return (real as any)(f, ...a);
        };
        try {
            if (!(await handlers['ai-configure']({}, { whatsNewSeen: true })).ok) refused++;
        } finally {
            (fs as any).readFileSync = real;
        }
        app = await start();
        assert.equal(app.ai.aiConfig().keys.anthropic, 'made-up-ai-key', `${n} failed reads`);
    }
    assert.ok(refused > 0);
});

test('servers and logins that can’t be read are not saved over, and the person is told', async () => {
    const names = ['host-storage', 'identity-storage'];
    for (const n of names) put(`${n}.json`, '{"iv":');
    app = await start();
    for (const n of names) {
        assert.equal(await read(n), null);
        assert.equal(await write(n, { state: {} }), false);
        assert.equal(text(`${n}.json`), '{"iv":');
    }
    await wait(20);
    const told = said(/can’t read your saved/).map((b) => b.message).join();
    assert.match(told, /servers/);
    assert.match(told, /passwords and keys/);
});
