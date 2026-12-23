import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

/* The master password must always open the vault: after a first setup that was cut off, and when it can't be remembered. */

const PASSWORD = 'test-only-master';
const HOSTS = { state: { hosts: [{ id: 'h1', label: 'one', address: 'one.test' }], groups: [] }, version: 0 };
let dir = '';
let handlers: Record<string, (...a: any[]) => any> = {};
let keyring: 'ok' | 'throws' = 'ok';
const file = (name: string) => path.join(dir, name);

function start(): typeof import('../services/storage') {
    const electron = require.resolve('electron');
    const storage = require.resolve('../services/storage');
    delete require.cache[storage];
    handlers = {};
    const exports = {
        app: { getPath: () => dir },
        ipcMain: { handle: (ch: string, fn: any) => (handlers[ch] = fn) },
        safeStorage: {
            isEncryptionAvailable: () => true,
            getSelectedStorageBackend: () => 'gnome_libsecret',
            encryptString: (s: string) => {
                if (keyring === 'throws') throw new Error('the keyring is locked');
                return Buffer.from(s).reverse();
            },
            decryptString: (b: Buffer) => Buffer.from(b).reverse().toString(),
        },
        powerMonitor: { on: () => {}, getSystemIdleTime: () => 0 },
        BrowserWindow: { getAllWindows: () => [] },
    };
    require.cache[electron] = { id: electron, filename: electron, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const s = require(storage);
    s.setupStorageHandlers();
    return s;
}
const unlock = () => handlers['security-set-password']({}, PASSWORD);

const dirs: string[] = [];
const quiet = { warn: console.warn, error: console.error };
beforeEach(() => {
    console.warn = console.error = () => {}; // the faults below are logged
    keyring = 'ok';
    dirs.push((dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-unlock-'))));
    fs.writeFileSync(file('host-storage.json'), JSON.stringify(HOSTS)); // from 0.1, before its vault
});
after(() => {
    Object.assign(console, quiet);
    dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

for (const kept of [0, 40])
    test(`first setup cut off after ${kept} characters: told, and the next try works`, async () => {
        start();
        const real = fs.writeFileSync;
        (fs as any).writeFileSync = (p: any, data: any, o: any) => {
            real(p, String(data).slice(0, kept), o);
            throw new Error('ENOSPC');
        };
        let first: any;
        try {
            first = await unlock();
        } finally {
            (fs as any).writeFileSync = real;
        }
        assert.equal(first.success, false);
        assert.match(first.error, /could not be saved/);
        const s = start();
        assert.equal((await unlock()).success, true);
        assert.equal(s.isVaultUnlocked(), true);
        assert.deepEqual(await handlers['storage-read']({}, 'host-storage'), HOSTS);
    });

for (const how of ['the keyring refuses it', 'the file can’t be written'])
    for (const setup of [true, false])
        test(`the password can’t be remembered because ${how}: ${setup ? 'first setup' : 'an unlock'} works all the same`, async () => {
            if (!setup) {
                start();
                await unlock();
                fs.writeFileSync(file('vault.locked'), ''); // asked again at the next start
                fs.rmSync(file('vault.key'));
                fs.writeFileSync(file('host-storage.json'), JSON.stringify(HOSTS));
            }
            if (how.startsWith('the keyring')) keyring = 'throws';
            else fs.mkdirSync(file('vault.key'));
            const s = start();
            let told = false;
            s.onVaultUnlock(() => (told = true));
            assert.equal((await unlock()).success, true);
            assert.ok(told, 'the other parts know');
            assert.equal(typeof JSON.parse(fs.readFileSync(file('host-storage.json'), 'utf8')).salt, 'string', 'carried over');
            assert.deepEqual(await handlers['storage-read']({}, 'host-storage'), HOSTS);
        });

test('a damaged vault file is told, and left as it is', async () => {
    fs.writeFileSync(file('vault.lock'), '{"iv":');
    const s = start();
    const r = await unlock();
    assert.equal(r.success, false);
    assert.match(r.error, /vault\.lock/);
    assert.equal(s.isVaultUnlocked(), false);
    assert.equal(fs.readFileSync(file('vault.lock'), 'utf8'), '{"iv":');
});

// Making links needs extra rights on Windows
test('vault.lock is a link to a place that is away: no new vault, and the old one opens when it is back', { skip: process.platform === 'win32' }, async () => {
    fs.mkdirSync(file('drive'));
    fs.symlinkSync(file('drive/vault.lock'), file('vault.lock'));
    start();
    assert.equal((await unlock()).success, true);
    assert.ok(fs.lstatSync(file('vault.lock')).isSymbolicLink(), 'setup keeps the link');
    fs.writeFileSync(file('vault.locked'), '');
    fs.renameSync(file('drive'), file('away'));
    const s = start();
    assert.equal((await handlers['security-set-password']({}, 'a-wrong-one')).success, false);
    assert.equal(s.isVaultUnlocked(), false);
    fs.renameSync(file('away'), file('drive'));
    start();
    assert.equal((await unlock()).success, true);
    assert.deepEqual(await handlers['storage-read']({}, 'host-storage'), HOSTS);
});

/** The names of files that were moved into place before their contents were flushed: a power failure can leave those empty. */
async function movedTooEarly(during: () => Promise<unknown>) {
    const flushed = new Set<number>(), early: string[] = [], { fsyncSync, renameSync } = fs;
    (fs as any).fsyncSync = (fd: number) => { fsyncSync(fd); flushed.add(fs.fstatSync(fd).ino); };
    (fs as any).renameSync = (a: string, b: string) => { if (!flushed.has(fs.statSync(a).ino)) early.push(path.basename(b)); renameSync(a, b); };
    try { await during(); } finally { Object.assign(fs, { fsyncSync, renameSync }); }
    return early;
}

test('every save is on the disk before it replaces the old file, which stays when that fails', async () => {
    const s = start();
    const stores = ['host-storage', 'identity-storage', 'snippet-storage', 'shellleap-settings'];
    assert.deepEqual(await movedTooEarly(async () => {
        assert.equal((await unlock()).success, true); // also encrypts the servers from 0.1
        for (const k of stores) assert.equal(await handlers['storage-write']({}, k, HOSTS), true);
        assert.ok(s.writePrivateStore('ai-config', { keys: {} }));
    }), []);
    if (process.platform !== 'win32') for (const f of fs.readdirSync(dir)) assert.equal(fs.statSync(file(f)).mode & 0o777, 0o600, f);
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));
    const before = fs.readFileSync(file('host-storage.json'), 'utf8'), { fsyncSync } = fs;
    (fs as any).fsyncSync = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); };
    try { assert.equal(await handlers['storage-write']({}, 'host-storage', { state: { hosts: [] } }), false); } finally { (fs as any).fsyncSync = fsyncSync; }
    assert.equal(fs.readFileSync(file('host-storage.json'), 'utf8'), before);
});

const WINDOW_STORES = ['host-storage', 'identity-storage', 'snippet-storage', 'session-storage'];
const inClear = (word: string) => fs.readdirSync(dir).filter((f) => fs.readFileSync(file(f), 'utf8').includes(word));

test('what the old page saves just after a lock is encrypted and there after the unlock; the unlock screen can save nothing', async () => {
    const s = start();
    await unlock();
    for (const k of WINDOW_STORES) await handlers['storage-read']({}, k);
    for (const k of WINDOW_STORES) assert.equal(await handlers['storage-write']({}, k, HOSTS), true);
    const from = s.originNow();
    const changed = (k: string) => ({ state: { text: `made-up-${k}` }, version: 0 });
    s.lockVault();
    for (const k of WINDOW_STORES) assert.equal(await handlers['storage-write']({}, k, changed(k)), true, k);
    assert.deepEqual(inClear('made-up'), []);
    if (process.platform !== 'win32') for (const f of fs.readdirSync(dir)) assert.equal(fs.statSync(file(f)).mode & 0o777, 0o600, f);
    // The page is loaded again and shows the unlock screen, with empty lists
    for (const k of WINDOW_STORES) assert.equal(await handlers['storage-read']({}, k), null);
    for (const k of [...WINDOW_STORES, 'a-store-never-saved']) assert.equal(await handlers['storage-write']({}, k, { state: { text: 'made-up-late' } }), false, k);
    assert.deepEqual(inClear('made-up'), []);
    await unlock();
    // Not yet: the page still has the empty lists until it is loaded again
    for (const k of WINDOW_STORES) assert.equal(await handlers['storage-write']({}, k, { state: {} }), false, k);
    for (const k of WINDOW_STORES) assert.deepEqual(await handlers['storage-read']({}, k), changed(k));
    assert.deepEqual(s.originNow(), from, 'agents keep the access they had');
    assert.equal(await handlers['storage-write']({}, 'host-storage', HOSTS), true);
});

test('what 1.2.6 or older left unencrypted after a lock is encrypted at the next unlock', async () => {
    start();
    await unlock();
    for (const k of ['session-storage', 'snippet-storage']) fs.writeFileSync(file(`${k}.json`), JSON.stringify({ state: { text: 'made-up' }, version: 0 }));
    fs.writeFileSync(file('vault.locked'), '');
    start();
    await handlers['storage-read']({}, 'session-storage');
    assert.equal(await handlers['storage-write']({}, 'session-storage', { state: { text: 'made-up again' } }), false, 'not while locked');
    await unlock();
    for (const k of ['session-storage', 'snippet-storage']) assert.deepEqual(await handlers['storage-read']({}, k), { state: { text: 'made-up' }, version: 0 });
    assert.deepEqual(inClear('made-up'), []);
});

for (const by of ['hand', 'keychain'])
    test(`an unfinished, unencrypted copy from 1.2.6 or older is gone after an unlock by ${by}, and nothing is lost`, async () => {
        start();
        await unlock();
        for (const k of WINDOW_STORES) {
            await handlers['storage-write']({}, k, HOSTS);
            fs.writeFileSync(file(`${k}.json.tmp`), '{"state":{"text":"made-up'); // the program ended while saving
        }
        if (by === 'hand') fs.writeFileSync(file('vault.locked'), '');
        const s = start();
        assert.equal(s.isVaultUnlocked(), by === 'keychain');
        if (by === 'hand') await unlock();
        assert.deepEqual(inClear('made-up'), []);
        for (const k of WINDOW_STORES) assert.deepEqual(await handlers['storage-read']({}, k), HOSTS);
    });

test('without a vault, the window can save its settings as before, but no logins', async () => {
    start();
    assert.equal(await handlers['storage-write']({}, 'session-storage', HOSTS), true);
    assert.equal(await handlers['storage-write']({}, 'identity-storage', HOSTS), false);
    await unlock();
    for (const k of ['session-storage', 'host-storage']) assert.deepEqual(await handlers['storage-read']({}, k), HOSTS);
    assert.deepEqual(inClear('one.test'), []);
});
