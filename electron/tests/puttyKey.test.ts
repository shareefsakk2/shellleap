import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { utils } from 'ssh2';
import { OPENSSH_KEYS, PHRASE, PUTTY_KEYS } from './puttyKeys';

/* PuTTY keys (.ppk) go through the app's own connection settings, as for a terminal, SFTP or jump host. */

const mocked = require.resolve('../services/storage');
require.cache[mocked] = { id: mocked, filename: mocked, loaded: true, exports: { onVaultLock: () => {}, readData: () => null, writeData: () => {} } } as any;
const knownHosts = require.resolve('../services/knownHosts');
require.cache[knownHosts] = { id: knownHosts, filename: knownHosts, loaded: true, exports: {} } as any;
const { hopConfig, describeError } = require('../services/connect') as typeof import('../services/connect');

const bytes = (name: string) => Buffer.from(PUTTY_KEYS[name][0], 'base64');
const text = (name: string) => bytes(name).toString('latin1');
const settings = (privateKey: string, passphrase?: string) =>
    hopConfig({ host: 'x', port: 22, username: 'x', privateKey, passphrase }, { timing: { readyTimeout: 1, keepaliveInterval: 0 }, prompter: {} as any, ctx: {} }, {} as any);

/** Signs with the key and gives back its public half. */
async function use(privateKey: string, passphrase?: string) {
    const cfg = await settings(privateKey, passphrase);
    const parsed = utils.parseKey(cfg.privateKey as string, cfg.passphrase);
    assert.ok(!(parsed instanceof Error), String(parsed));
    const key: any = Array.isArray(parsed) ? parsed[0] : parsed;
    const signature = key.sign(Buffer.from('hello'));
    assert.ok(!(signature instanceof Error), String(signature));
    assert.equal(key.verify(Buffer.from('hello'), signature), true);
    return key.getPublicSSH().toString('base64');
}
/** What the person reads when this key fails. It must not repeat the passphrase or any line of the key. */
async function message(privateKey: string, passphrase?: string) {
    try {
        await settings(privateKey, passphrase);
    } catch (e: any) {
        const shown = describeError(e);
        assert.ok(!passphrase || !shown.includes(passphrase));
        for (const line of privateKey.split(/[\r\n]+/)) assert.ok(line.length < 12 || !shown.includes(line), 'a line of the key is in the message');
        return shown;
    }
    return assert.fail('this key must not work');
}

for (const name of Object.keys(PUTTY_KEYS).filter((n) => !/ed448|dsa-(plain|enc)$/.test(n) && !n.includes('latin1'))) {
    test(`works: ${name}`, async () => {
        const phrase = name.endsWith('-enc') ? PHRASE : undefined;
        assert.equal(await use(text(name), phrase), PUTTY_KEYS[name][1]);
    });
}

test('a key file is read as bytes, so a comment in any encoding passes the integrity check', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppk-')), 'key.ppk');
    fs.writeFileSync(file, bytes('latin1-ed25519-plain'));
    try {
        assert.equal(await use(file), PUTTY_KEYS['latin1-ed25519-plain'][1]);
    } finally {
        fs.rmSync(path.dirname(file), { recursive: true });
    }
});

test('any line ending, and spaces around pasted text', async () => {
    const key = text('v3-ed25519-enc').replace(/\r\n/g, '\n');
    for (const end of ['\n', '\r\n', '\r']) assert.equal(await use(`\n  ${key.replace(/\n/g, end)}${end}${end}`, PHRASE), PUTTY_KEYS['v3-ed25519-enc'][1]);
    assert.equal(await use(key.trimEnd(), PHRASE), PUTTY_KEYS['v3-ed25519-enc'][1]);
});

test('copied text with extra spaces, empty lines, a wrong count, a UTF-8 mark or a latin1 comment', async () => {
    for (const name of ['v2-rsa-plain', 'v2-ecdsa256-plain', 'v3-rsa-plain']) {
        const loose = text(name).replace(/\r/g, '').replace(/Public-Lines: \d+/, 'Public-Lines: 9').replace(/^([A-Za-z0-9+/=]{20,})$/gm, '$1  ').replace(/(Private-Lines: \d+\n.*\n)/, '$1\n');
        assert.notEqual(loose, text(name));
        assert.equal(await use(loose), PUTTY_KEYS[name][1]);
    }
    assert.equal(await use(`\uFEFF${text('v3-rsa-plain')}`), PUTTY_KEYS['v3-rsa-plain'][1]);
    const { isPuttyKey, openPuttyKey } = require('../services/puttyKey') as typeof import('../services/puttyKey');
    const marked = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes('v3-rsa-plain')]);
    assert.ok(isPuttyKey(marked));
    assert.match(await openPuttyKey(marked), /BEGIN OPENSSH/);
    assert.equal(await use(text('latin1-ed25519-plain')), PUTTY_KEYS['latin1-ed25519-plain'][1]);
});

/** A version 3 file without a passphrase, with a correct integrity value whatever is in it. */
function made(type: string, pub: Buffer[], priv: Buffer[]) {
    const s = (b: Buffer) => Buffer.concat([Buffer.from([0, 0, b.length >> 8, b.length & 255]), b]);
    const [p, k] = [Buffer.concat([Buffer.from(type), ...pub].map(s)), Buffer.concat(priv.map(s))];
    const mac = crypto.createHmac('sha256', '').update(Buffer.concat([Buffer.from(type), Buffer.from('none'), Buffer.from('c'), p, k].map(s))).digest('hex');
    return `PuTTY-User-Key-File-3: ${type}\nEncryption: none\nComment: c\nPublic-Lines: 1\n${p.toString('base64')}\nPrivate-Lines: 1\n${k.toString('base64')}\nPrivate-MAC: ${mac}\n`;
}

test('a key made to pass the integrity check but with impossible numbers is called damaged', async () => {
    const [none, one, e] = [Buffer.alloc(0), Buffer.from([1]), Buffer.from([1, 0, 1])];
    const n = crypto.randomBytes(256).fill(0x7f, 0, 1);
    for (const k of [
        made('ssh-rsa', [e, n], [none, none, none, none]),
        made('ssh-rsa', [e, n], [e, one, one, one]),
        made('ssh-rsa', [none, none], []),
        made('ssh-ed25519', [crypto.randomBytes(32)], [crypto.randomBytes(32)]),
        made('ssh-ed25519', [crypto.randomBytes(32)], [crypto.randomBytes(33)]),
        made('ecdsa-sha2-nistp256', [Buffer.from('nistp384'), crypto.randomBytes(65)], [crypto.randomBytes(32)]),
        made('ecdsa-sha2-nistp256', [Buffer.from('nistp256'), crypto.randomBytes(65)], [crypto.randomBytes(32)]),
    ]) assert.match(await message(k), /^This PuTTY key is damaged/);
});

test('numbers shorter than usual: an Ed25519 key and ECDSA keys with leading zeros', async () => {
    const seed = Buffer.concat([crypto.createHash('sha256').update('throwaway').digest().subarray(0, 31), Buffer.alloc(1)]);
    const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
    const point = crypto.createPublicKey(crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' }).subarray(-32);
    for (const s of [seed, seed.subarray(0, 31)]) await use(made('ssh-ed25519', [point], [s]));
    const ec = crypto.createECDH('prime256v1');
    const d = Buffer.concat([Buffer.alloc(2), crypto.createHash('sha256').update('throwaway').digest().subarray(2)]);
    ec.setPrivateKey(d);
    await use(made('ecdsa-sha2-nistp256', [Buffer.from('nistp256'), ec.getPublicKey()], [d.subarray(2)]));
});

test('several unlocks at once run one after another, also after a failed one', async () => {
    const key = text('v3-ed25519-enc');
    const all = await Promise.allSettled([use(key, 'wrong'), use(key, PHRASE), use(key, PHRASE)]);
    assert.deepEqual(all.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled']);
});

test('OpenSSH keys work as before, and a passphrase on a key without one is ignored', async () => {
    const open = (n: keyof typeof OPENSSH_KEYS) => Buffer.from(OPENSSH_KEYS[n], 'base64').toString();
    assert.equal(await use(open('v3-ed25519-plain')), PUTTY_KEYS['v3-ed25519-plain'][1]);
    assert.equal(await use(open('v3-ed25519-enc'), PHRASE), PUTTY_KEYS['v3-ed25519-enc'][1]);
    assert.equal((await settings(open('v3-ed25519-enc'), PHRASE)).passphrase, PHRASE);
    assert.equal(await use(text('v3-ed25519-plain'), 'not needed'), PUTTY_KEYS['v3-ed25519-plain'][1]);
});

test('the passphrase is missing or wrong', async () => {
    for (const name of ['v2-rsa-enc', 'v2-ed25519-enc', 'v3-rsa-enc', 'v3-ed25519-enc']) {
        assert.match(await message(text(name)), /^This PuTTY key is protected by a passphrase\. Enter it/);
        assert.match(await message(text(name), 'some other phrase'), /^The passphrase of this PuTTY key is wrong/);
    }
});

test('a damaged key: every changed part is noticed before the key is used', async () => {
    for (const name of ['v2-rsa-plain', 'v2-ecdsa256-plain', 'v3-ed25519-plain', 'v3-rsa-plain']) {
        const lines = text(name).split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            if (!lines[i]) continue;
            const at = lines[i].length - 4;
            const changed = [...lines];
            changed[i] = lines[i].slice(0, at) + (lines[i][at] === '1' ? '2' : '1') + lines[i].slice(at + 1);
            await message(changed.join('\n'));
        }
    }
    const [head, tail] = text('v3-ed25519-plain').split(/(?<=Private-Lines: 1\r?\n)/);
    assert.match(await message(head + (tail[0] === 'A' ? 'B' : 'A') + tail.slice(1)), /^This PuTTY key is damaged\. Copy it again/);
});

test('a cut-off key, at any length, gives a message of ours and never works', async () => {
    for (const [name, phrase] of [['v3-ed25519-plain', undefined], ['v2-ed25519-enc', PHRASE]] as const) {
        const whole = text(name).trimEnd();
        for (let n = 'PuTTY-User-Key-File'.length; n < whole.length; n++) assert.match(await message(whole.slice(0, n), phrase), /PuTTY key/, `cut at ${n}`);
    }
    const whole = text('v3-ed25519-plain');
    assert.match(await message(whole.slice(0, whole.indexOf('Private-Lines'))), /^This PuTTY key is incomplete\. Copy the whole key/);
    assert.match(await message(whole.slice(0, -20)), /^This PuTTY key is incomplete\. Copy the whole key/);
});

test('a key that asks Argon2 for too much is refused at once', async () => {
    const key = text('v3-ed25519-enc');
    const set = (name: string, value: string) => key.replace(new RegExp(`(Argon2-${name}: )\\d+`), `$1${value}`);
    const started = Date.now();
    for (const k of [set('Memory', '4194304'), set('Memory', '4294967295'), set('Passes', '4294967295'), set('Passes', '1000'), set('Parallelism', '1000')]) {
        assert.match(await message(k, PHRASE), /^This PuTTY key asks for too much memory or time to unlock\. Open it in PuTTYgen/);
    }
    for (const k of [set('Memory', '0'), set('Passes', '0'), set('Parallelism', '0'), set('Passes', '99999999999')]) assert.match(await message(k, PHRASE), /damaged/);
    assert.ok(Date.now() - started < 1000);
});

test('wrong counts, a huge file, another key type and another file version', async () => {
    const key = text('v3-ed25519-plain');
    assert.equal(await use(key.replace('Private-Lines: 1', 'Private-Lines: 4000000000')), PUTTY_KEYS['v3-ed25519-plain'][1]);
    assert.match(await message(key.replace('Private-Lines: 1', 'Private-Lines: many')), /damaged/);
    assert.match(await message(key + 'x'.repeat(70000)), /too large to be a private key/);
    for (const name of ['v3-ed448-plain', 'v2-dsa-plain', 'v3-dsa-enc']) assert.match(await message(text(name), PHRASE), /^This type of PuTTY key is not supported\. Use an Ed25519, RSA or ECDSA key\.$/);
    assert.match(await message(key.replace('File-3', 'File-4')), /^This version of the PuTTY key file is not supported/);
    assert.match(await message(key.replace('ssh-ed25519', 'constructor')), /type of PuTTY key is not supported/);
});
