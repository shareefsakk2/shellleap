import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

/*
 * Access is lowered, the save fails, and ShellLeap ends by force. The next start must use the
 * lower access and say so, and no note may ever give more than what is saved. The vault, the
 * encryption, the stores and the settings handlers are the real ones; a start loads them anew,
 * without the last run closing in any way. Only Electron and the agents' socket are fakes.
 */

let dir = '';
const PASSWORD = 'test-only-master';
let handlers: Record<string, (...a: any[]) => any> = {};
let boxes: { message: string; detail: string }[] = [];
const win = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, flashFrame: () => {}, webContents: { send: () => {} } };

function mock(rel: string, exports: any) {
    const id = require.resolve(rel);
    require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
}

/* eslint-disable @typescript-eslint/no-var-requires */
async function start(password: string | null = PASSWORD) {
    for (const id of Object.keys(require.cache)) if (/dist-test[\\/]electron[\\/]services/.test(id)) delete require.cache[id];
    handlers = {};
    boxes = [];
    mock('electron', {
        app: { getPath: () => dir, getVersion: () => '0.0.0' },
        ipcMain: { handle: (ch: string, fn: any) => (handlers[ch] = fn), on: () => {} },
        safeStorage: { isEncryptionAvailable: () => false },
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
        later: require('../services/unsavedAccess') as typeof import('../services/unsavedAccess'),
        restored: require('../services/restoredAccess') as typeof import('../services/restoredAccess'),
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
const invoke = (ch: string, arg?: any) => handlers[ch]({}, arg);
const file = (name: string) => path.join(dir, name);
const NOTE = () => file('agent-unsaved.json');
const noteText = () => fs.readFileSync(NOTE(), 'utf8').trim();
const block = (...stores: string[]) => stores.forEach((s) => fs.mkdirSync(file(`${s}.json.tmp`), { recursive: true }));
const unblock = () => ['agent-registry', 'ai-config'].forEach((s) => fs.rmSync(file(`${s}.json.tmp`), { recursive: true, force: true }));
const hosts = (list = ['h1', 'h2']) => handlers['storage-write']({}, 'host-storage', { state: { hosts: list.map((id) => ({ id, label: `server ${id}`, address: `${id}.test`, port: 22, username: 'tester' })), groups: [] }, version: 0 });
const levels = (a: App) => Object.fromEntries(a.reg.registry().agents.map((x) => [x.name, Object.fromEntries(Object.entries(x.grants).map(([h, g]) => [h, a.reg.levelOf(g)]))]));
const lowerTo = (id: string, hostId: string, level: string) => invoke('agents-set-grant', { agentId: id, hostId, level });
const kept = () => boxes.filter((b) => /kept access lowered/.test(b.message));
const check = () => boxes.filter((b) => /^Check what/.test(b.message));

let one = '';
let two = '';
const quiet = { warn: console.warn, error: console.error };
const dirs: string[] = [];
beforeEach(async () => {
    console.warn = console.error = () => {}; // failed saves are logged; that is expected here
    dirs.push((dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-note-'))));
    app = await start();
    await hosts();
    app.reg.saveRegistry({ enabled: true, paused: false, agents: [] });
    one = app.reg.addAgent('Agent one', { h1: app.reg.grantFor('full', false), h2: app.reg.grantFor('ask', false) }).agent.id;
    two = app.reg.addAgent('Agent two', { h1: app.reg.grantFor('read', false) }).agent.id;
    await invoke('ai-configure', { enabled: true });
    await invoke('ai-set-key', { kind: 'anthropic', key: 'test-only-key' });
    await invoke('ai-set-task-access', { hostId: 'h1', level: 'full', password: PASSWORD });
    boxes = [];
});
after(() => {
    Object.assign(console, quiet);
    dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

test('a lower level that could not be saved is used after a forced stop, and the person is told which', async () => {
    block('agent-registry');
    const r = await lowerTo(one, 'h1', 'off');
    assert.equal(r.ok, false);
    assert.match(r.error, /kept a note/);
    app = await start(); // the disk is still full
    assert.deepEqual(levels(app), { 'Agent one': { h1: 'off', h2: 'ask' }, 'Agent two': { h1: 'read' } });
    app.restored.tellRestored(); // from the window; it was told after the unlock already
    await wait(10);
    assert.equal(kept().length, 1);
    assert.match(kept()[0].detail, /\nAgent one on server h1: Off\n/);
    assert.doesNotMatch(kept()[0].detail, /Agent two|h2/);
    // Killed again before it could be saved: still lower
    app = await start();
    assert.equal(levels(app)['Agent one'].h1, 'off');
    unblock();
    app = await start();
    assert.equal(levels(app)['Agent one'].h1, 'off');
    assert.equal(noteText(), '', 'saved: the note is gone');
    app = await start();
    assert.equal(levels(app)['Agent one'].h1, 'off');
    assert.equal(kept().length, 0, 'told once it is over');
});

test('every way of lowering access that could not be saved is back after a forced stop', async () => {
    block('agent-registry', 'ai-config');
    await lowerTo(one, 'h1', 'read');
    await lowerTo(one, 'h2', 'unset');
    await invoke('agents-revoke', { id: two });
    await invoke('agents-stop-all');
    await invoke('ai-set-task-access', { hostId: 'h1', level: 'read' });
    await invoke('ai-set-local-only', { on: true });
    await invoke('ai-set-key', { kind: 'anthropic', key: '' });
    app = await start();
    const r = app.reg.registry();
    assert.deepEqual(levels(app)['Agent one'], { h1: 'read' });
    assert.ok(r.agents.find((a) => a.id === two)!.revokedAt);
    assert.equal(r.paused, true);
    const c = app.ai.aiConfig();
    assert.deepEqual([c.taskAccess.h1, c.localOnly, c.keys.anthropic, c.enabled], ['read', true, undefined, true]);
    for (const l of ['Agent one on server h1: Read only', 'Agent one on server h2: asks you first', 'Agent two: access revoked', 'All agents: stopped', 'AI tasks on server h1: Read only', 'AI: local models only', 'AI: the API key for Anthropic is removed'])
        assert.ok(kept()[0].detail.includes(l), l);
    await invoke('agents-remove', { id: one });
    await invoke('agents-enable', { on: false });
    await invoke('ai-configure', { enabled: false });
    app = await start();
    assert.deepEqual(app.reg.registry().agents.map((a) => a.id), [two]);
    assert.equal(app.reg.registry().enabled, false);
    assert.equal(app.ai.aiConfig().enabled, false);
});

test('raised again on purpose, it stays raised', async () => {
    block('agent-registry');
    await lowerTo(one, 'h2', 'off');
    app = await start();
    unblock();
    const r = await lowerTo(one, 'h2', 'ask');
    assert.equal(r.ok, true, r.error);
    app = await start();
    assert.equal(levels(app)['Agent one'].h2, 'ask');
    assert.equal(kept().length, 0);
});

test('nothing is said, and nothing changes, after a forced stop with nothing unsaved', async () => {
    const before = levels(app);
    app = await start();
    app.restored.tellRestored();
    await wait(10);
    assert.deepEqual(boxes, []);
    assert.deepEqual(levels(app), before);
    // Saved within the run: the same
    block('agent-registry');
    await lowerTo(one, 'h1', 'off');
    unblock();
    app.later.retryUnsaved(false);
    assert.equal(noteText(), '');
    app = await start();
    assert.deepEqual(boxes, []);
});

test('locked at the start: used and told after the unlock', async () => {
    block('agent-registry');
    await lowerTo(one, 'h1', 'off');
    app = await start(null);
    app.restored.tellRestored();
    await wait(10);
    assert.deepEqual(boxes, []);
    assert.ok(noteText(), 'the note stays');
    await unlock();
    assert.equal(levels(app)['Agent one'].h1, 'off');
    assert.equal(kept().length, 1);
});

test('an agent or a server that is gone meanwhile: nothing comes back, and nothing is said of it', async () => {
    block('agent-registry');
    await lowerTo(one, 'h1', 'off');
    await lowerTo(two, 'h1', 'off');
    await lowerTo(one, 'h2', 'read');
    const note = fs.readFileSync(NOTE());
    unblock();
    await invoke('agents-remove', { id: two });
    app.reg.saveRegistry({ ...app.reg.registry(), agents: app.reg.registry().agents.map((a) => ({ ...a, grants: { h1: app.reg.grantFor('full', false), h2: app.reg.grantFor('full', false) } })) });
    await hosts(['h2']);
    fs.writeFileSync(NOTE(), note);
    app = await start();
    assert.deepEqual(levels(app), { 'Agent one': { h1: 'off', h2: 'read' } });
    assert.match(kept()[0].detail, /Agent one on server h2: Read only/);
    assert.doesNotMatch(kept()[0].detail, /h1|Agent two/);
});

test('an old note never gives more than what is saved now', async () => {
    block('agent-registry', 'ai-config');
    await lowerTo(one, 'h1', 'ask');
    await lowerTo(one, 'h2', 'unset');
    await invoke('ai-set-task-access', { hostId: 'h1', level: 'ask' });
    const note = fs.readFileSync(NOTE());
    unblock();
    await lowerTo(one, 'h1', 'read');
    await lowerTo(one, 'h2', 'off');
    await invoke('ai-set-task-access', { hostId: 'h1', level: 'off' });
    fs.writeFileSync(NOTE(), note);
    app = await start();
    assert.deepEqual(levels(app)['Agent one'], { h1: 'read', h2: 'off' });
    assert.equal(app.ai.aiConfig().taskAccess.h1, 'off');
    assert.deepEqual(boxes, []);
    assert.equal(noteText(), '');
});

test('a note written by hand can only lower, whatever it holds', async () => {
    const full = { tier: 3, auto: true, productionAllowed: true };
    for (const v of [
        { agents: { enabled: true, paused: false, agents: { [one]: { revokedAt: '', grants: { h1: full, h2: full, h3: full } }, [two]: { grants: { h1: full } }, new: { grants: { h1: full } } } }, ai: { enabled: true, localOnly: false, taskAccess: { h1: 'full', h2: 'full', h3: 'root' }, keysRemoved: 'x' } },
        { agents: 'x', ai: [] },
        { agents: { agents: { [one]: { grants: { h1: 7, h2: { tier: 'x' } } } } }, ai: { taskAccess: 5 } },
        { agents: { agents: { [one]: 5, [two]: { grants: 'full' } } } },
        5,
        [],
    ]) {
        const before = [levels(app), app.ai.aiConfig()];
        fs.writeFileSync(NOTE(), app.storage.sealText(JSON.stringify(v))!);
        app = await start();
        assert.deepEqual([levels(app), app.ai.aiConfig()], before, JSON.stringify(v));
        assert.equal(app.reg.registry().paused, false);
    }
});

/** Other bytes, not only other letters: "a" and "A" are the same in hex. */
function flip(hex: string) {
    const b = Buffer.from(hex, 'hex');
    b[0] ^= 1;
    return b.toString('hex');
}

test('a note written differently that holds the same is used like any other', async () => {
    block('agent-registry');
    await lowerTo(one, 'h1', 'off');
    const v = JSON.parse(noteText());
    const upper = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x).toUpperCase()]));
    fs.writeFileSync(NOTE(), JSON.stringify(upper, null, 4));
    app = await start();
    assert.equal(levels(app)['Agent one'].h1, 'off');
    assert.equal(kept().length, 1);
    assert.equal(check().length, 0);
});

test('a damaged, edited or foreign note: the app starts, access stays as saved, and the person is told once to check', async () => {
    block('agent-registry');
    await lowerTo(one, 'h1', 'off');
    const good = noteText();
    unblock();
    app.later.retryUnsaved(false);
    await invoke('agents-remove', { id: two });
    const sealed = JSON.parse(good);
    const before = levels(app);
    const cases: Record<string, string | Buffer> = {
        cut: good.slice(0, 80),
        ...Object.fromEntries(['data', 'iv', 'salt', 'tag'].map((k) => [`edited ${k}`, JSON.stringify({ ...sealed, [k]: flip(sealed[k]) })])),
        'short tag': JSON.stringify({ ...sealed, tag: sealed.tag.slice(0, 8) }),
        plain: '{"agents":{"enabled":false}}',
        noise: Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 251)),
        null: 'null',
    };
    const other = dir;
    dirs.push((dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-note-other-'))));
    cases.foreign = (await start('another-password')).storage.sealText('{"agents":{"enabled":false}}')!;
    dir = other;
    for (const [name, text] of Object.entries(cases)) {
        fs.writeFileSync(NOTE(), text);
        app = await start();
        assert.deepEqual(levels(app), before, name);
        assert.equal(app.reg.registry().enabled, true);
        assert.equal(check().length, 1, name);
        assert.equal(noteText(), '', name);
        assert.equal(fs.statSync(NOTE()).size, 64 * 1024);
        app = await start();
        assert.deepEqual(boxes, [], name);
    }
    // Something that isn't a file: no note can be kept, and ShellLeap still starts
    fs.rmSync(NOTE());
    fs.mkdirSync(NOTE());
    app = await start();
    assert.deepEqual(levels(app), before);
    assert.deepEqual(boxes, []);
});

test('the note is private, encrypted, holds no names, tokens or keys, and keeps its size', async () => {
    const mode = () => fs.statSync(NOTE()).mode & 0o777;
    assert.equal(fs.statSync(NOTE()).size, 64 * 1024, 'made in advance');
    block('agent-registry', 'ai-config');
    await lowerTo(one, 'h1', 'read');
    await invoke('ai-set-key', { kind: 'anthropic', key: '' });
    assert.equal(fs.statSync(NOTE()).size, 64 * 1024);
    if (process.platform !== 'win32') assert.equal(mode(), 0o600);
    assert.doesNotMatch(noteText(), /agents|h1/);
    const text = app.storage.openText(noteText());
    assert.match(text, /h1/);
    const { agents } = app.reg.registry();
    for (const secret of ['Agent one', 'server h1', 'test-only-key', 'tester', agents[0].tokenHash, agents[0].hint]) assert.ok(!text.includes(secret), secret);
    // The window can't read or write it
    assert.equal(await handlers['storage-read']({}, 'agent-unsaved'), null);
    assert.equal(await handlers['storage-write']({}, 'agent-unsaved', {}), false);
});

test('closing: no question when the note is kept; the old question and words when it can’t be', async () => {
    block('agent-registry');
    await lowerTo(one, 'h1', 'read');
    assert.equal(app.later.mayClose(), true);
    fs.rmSync(NOTE());
    fs.mkdirSync(NOTE());
    const r = await lowerTo(one, 'h1', 'off');
    assert.match(r.error, /After a restart the old setting would be back/);
    assert.equal(app.later.mayClose(), false);
    // The note works again before the store does
    fs.rmdirSync(NOTE());
    assert.equal(app.later.mayClose(), true);
    app = await start();
    assert.equal(levels(app)['Agent one'].h1, 'off');
});

/* ---------- found by the independent check ---------- */
test('AI settings that were never saved before: the lower ones are used too', async () => {
    fs.rmSync(file('ai-config.json'));
    app = await start();
    block('ai-config');
    await invoke('ai-set-local-only', { on: true });
    await invoke('ai-set-task-access', { hostId: 'h1', level: 'off' });
    app = await start();
    assert.equal(app.ai.aiConfig().localOnly, true);
    assert.equal(app.ai.aiConfig().taskAccess.h1, 'off');
    assert.equal(kept().length, 1);
});

test('a folder that can’t confirm writes: raised again, it stays raised', async () => {
    const real = fs.fsyncSync;
    fs.fsyncSync = () => {
        throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
    };
    try {
        block('agent-registry');
        assert.match((await lowerTo(one, 'h2', 'off')).error, /kept a note/);
        app = await start();
        unblock();
        assert.equal((await lowerTo(one, 'h2', 'ask')).ok, true);
        app = await start();
        assert.equal(levels(app)['Agent one'].h2, 'ask');
    } finally {
        fs.fsyncSync = real;
    }
});

/** Writing to the note fails while fn runs, after `bytes` of it. */
async function noteFails(bytes: number, fn: () => Promise<void>) {
    const real = fs.writeSync;
    fs.writeSync = ((fd: number, b: any, at: number, len: number, pos: number) => {
        if (b.length !== 64 * 1024) return real(fd, b, at, len, pos);
        if (bytes) real(fd, b, 0, bytes, 0);
        throw new Error('EIO');
    }) as any;
    try {
        await fn();
    } finally {
        fs.writeSync = real;
    }
}

test('a note that could not be cleared is cleared later, so access given since stays', async () => {
    block('agent-registry', 'ai-config');
    await lowerTo(one, 'h2', 'off');
    await invoke('ai-set-key', { kind: 'anthropic', key: '' });
    unblock();
    await noteFails(0, async () => {
        assert.equal((await lowerTo(one, 'h2', 'ask')).ok, true);
        assert.equal((await invoke('ai-set-key', { kind: 'anthropic', key: 'a-new-key' })).ok, true);
        assert.ok(noteText());
    });
    app.later.retryUnsaved(); // the timer
    assert.equal(noteText(), '');
    app = await start();
    assert.equal(levels(app)['Agent one'].h2, 'ask');
    assert.equal(app.ai.aiConfig().keys.anthropic, 'a-new-key');
    assert.deepEqual(boxes, []);
});

test('a note half overwritten by another change: closing asks, until it is written whole again', async () => {
    block('agent-registry', 'ai-config');
    await lowerTo(one, 'h1', 'off');
    assert.equal(app.later.mayClose(), true);
    await noteFails(300, async () => {
        await invoke('ai-set-task-access', { hostId: 'h1', level: 'off' });
        assert.equal(app.later.mayClose(), false);
    });
    assert.equal(app.later.mayClose(), true);
    app = await start();
    assert.equal(levels(app)['Agent one'].h1, 'off');
    assert.equal(app.ai.aiConfig().taskAccess.h1, 'off');
});

test('the settings can’t be read when a second change fails: the first one’s note stays, and nothing false is said', async () => {
    block('agent-registry');
    await lowerTo(one, 'h1', 'off');
    const saved = fs.readFileSync(file('agent-registry.json'));
    fs.writeFileSync(file('agent-registry.json'), 'x');
    const r = await lowerTo(one, 'h2', 'off');
    assert.match(r.error, /the old setting would be back/);
    assert.equal(app.later.mayClose(), false);
    fs.writeFileSync(file('agent-registry.json'), saved);
    app = await start();
    assert.equal(levels(app)['Agent one'].h1, 'off');
});

test('the server list can’t be read at the start: the person still hears of it', async () => {
    block('agent-registry');
    await lowerTo(one, 'h1', 'off');
    fs.writeFileSync(file('host-storage.json'), 'x');
    app = await start();
    assert.match(kept()[0].detail, /Agent one on a server whose name can’t be read now: Off/);
});
