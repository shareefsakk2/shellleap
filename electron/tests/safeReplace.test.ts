import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Writable } from 'stream';

/* A transfer that replaces a file and doesn't finish must leave the old file whole.
 * Runs the real SFTP handlers against a small SFTP server in this process. */

const WINDOWS = process.platform === 'win32';
// The full name: a short one like RUNNER~1 would look like a link
const ROOT = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'shellleap-replace-')));
if (WINDOWS) process.chdir(os.tmpdir()); // so that a path without a drive letter means this drive
process.env.TMPDIR = process.env.TEMP = ROOT; // for the copies that "Edit remote" makes
/** A path as servers write it, which Windows understands too. */
const unix = (p: string) => (WINDOWS ? p.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/') : p);
const REMOTE = `${unix(ROOT)}/remote`, LOCAL = path.join(ROOT, 'local');
fs.mkdirSync(path.join(ROOT, 'data'));
const handlers: Record<string, (...a: any[]) => any> = {};
/** Questions shown to the person, and the button they click. */
let asked: any[] = [], answer = 0;
/** Say yes to "changed on the server" without counting it as a question. */
let overChanged = false;
/** What happens while the question is on the screen. */
let meanwhile: (q: any) => any = () => {};
/** The copy that "Edit remote" opened, and what it said about each save. */
let opened = '', saved: (p: any) => void = () => {};
/** What Electron answers once a file was given to the editor. On Linux, Electron 40 never answers. */
let editorAnswer: () => Promise<string> = async () => '';
const electron = require.resolve('electron');
const window = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, flashFrame: () => {} };
require.cache[electron] = { id: electron, filename: electron, loaded: true, children: [], paths: [], exports: {
    app: { getPath: () => path.join(ROOT, 'data'), getVersion: () => 'test', on() {} },
    ipcMain: { handle: (c: string, f: any) => (handlers[c] = f), on() {} },
    dialog: { showMessageBox: async (_w: any, q: any) => { if (overChanged && /with your version/.test(q.message)) return { response: 1 }; asked.push(q); await meanwhile(q); return { response: answer }; } },
    safeStorage: { isEncryptionAvailable: () => false },
    powerMonitor: { on() {}, getSystemIdleTime: () => 0 },
    BrowserWindow: { getAllWindows: () => [window] },
    shell: { openPath: (p: string) => { opened = p; return editorAnswer(); } },
} } as any;
// No pause between one question and the next (0.7 seconds in the app): the tables below ask hundreds
const delays = require('../services/delay'), { delay } = delays;
delays.delay = (ms: number, ...more: any[]) => delay(ms <= 700 ? 0 : ms, ...more);
const { Server, utils } = require('ssh2');
const C = utils.sftp.STATUS_CODE;

/** How the server behaves in the current test. */
interface Behaviour {
    noRename?: boolean;
    /** A rename onto an existing file fails, as the SFTP standard says. */
    noReplacingRename?: boolean;
    /** The new file can't be moved in, even with the name free. */
    noMoveIn?: boolean;
    noCreate?: boolean;
    /** Any new name is "no such file", as in /proc. */
    kernelFolder?: boolean;
    noChown?: boolean;
    noChmod?: boolean;
    /** Report this owner for files that aren't ShellLeap's own. */
    otherOwner?: number;
    /** Bytes the disk takes before it is full. */
    room?: number;
    /** The disk turns out to be full only when a written file is closed. */
    badClose?: boolean;
    refuseRead?: boolean;
    /** As MinIO: a name that isn't there is a folder without permissions, an exclusive open replaces a file, and a file without bytes is not saved. */
    storage?: boolean;
    /** What the server leaves out about each file: all permissions, only the type of file in them, the size, and so on. */
    omit?: ('mode' | 'type' | 'bits' | 'size' | 'ids' | 'time')[];
    /** Links can't be told from the files they lead to: `lstat` answers like `stat`. */
    followsLinks?: boolean;
    /** The server doesn't say where a link leads: it repeats the name, or answers with an error. */
    realpath?: 'repeats' | 'fails';
    /** The time the server reports for every file, in seconds. */
    time?: number;
    onRead?: () => any;
    /** Something else happens on the server when this many writes have arrived. */
    onWrite?: (n: number) => any;
    /** Before a rename, with its two names. */
    onRename?: (from: string, to: string) => void;
    /** This one file can't be renamed or replaced, as when it is mounted by itself. */
    mounted?: boolean;
    onLstat?: (p: string) => any;
    refuseLstat?: boolean;
    /** A name that isn't there is just "Failure". */
    vagueErrors?: boolean;
    /** The connection is lost when ShellLeap asks for the owner of its partial file. */
    dropAtStat?: boolean;
    slow?: boolean;
}
let how: Behaviour = {};
let conns: any[] = [];
/** While set, the server lets nobody log in. */
let gate: Promise<void> | undefined;
/** The files each connection has open on the server. Windows can't remove a folder with open files. */
let opens: Map<number, { fd: number }>[] = [];
const closeAll = () => { for (const o of opens) { for (const f of o.values()) fs.closeSync(f.fd); o.clear(); } opens = []; };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey;
const server = new Server({ hostKeys: [key] }, (c: any) => {
    conns.push(c);
    c.setNoDelay(true); // the tables below send thousands of small answers
    c.on('error', () => {}).on('authentication', async (a: any) => { if (gate) await gate; a.accept(); }).on('ready', () => c.on('session', (ok: any) => ok().on('sftp', (ok2: any) => {
        const s = ok2(), open = new Map<number, { fd: number; p: string; tmp?: string }>();
        let n = 0, written = 0;
        opens.push(open);
        let writes = 0;
        const attrs = (t: fs.Stats, p: string) => {
            const out = new Set(how.omit), a: any = {};
            if (!out.has('mode')) a.mode = out.has('type') ? t.mode & 0o7777 : out.has('bits') ? t.mode & 0o170000 : t.mode;
            // Never root's file: in a build container everything is, and Windows says 0 for every file
            if (!out.has('ids')) Object.assign(a, { uid: how.otherOwner && !p.includes('.shellleap-') ? how.otherOwner : t.uid || 1000, gid: t.gid });
            if (!out.has('size')) a.size = t.size;
            if (!out.has('time')) Object.assign(a, { atime: 0, mtime: how.time ?? Math.floor(t.mtimeMs / 1000) });
            return a;
        };
        const reply = (id: number, f: () => void) => {
            try { f(); s.status(id, C.OK); } catch (e: any) { s.status(id, e.code === 'ENOENT' ? C.NO_SUCH_FILE : e.code === 'EACCES' ? C.PERMISSION_DENIED : C.FAILURE); }
        };
        const deny = (when?: boolean) => { if (when) throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
        const stat = (f: (p: string) => fs.Stats) => (id: number, p: string) => { try { s.attrs(id, attrs(f(p), p)); } catch { if (how.storage) s.attrs(id, { mode: 0o40000, size: 0, atime: 0, mtime: 0 }); else s.status(id, how.vagueErrors ? C.FAILURE : C.NO_SUCH_FILE); } };
        const handle = (h: Buffer) => open.get(h.readUInt32BE(0));
        const setstat = (id: number, p: string, a: any) => reply(id, () => {
            deny(how.noChown && a.uid !== undefined);
            deny(how.noChmod && a.mode !== undefined);
            if (a.mode !== undefined) fs.chmodSync(p, a.mode & 0o7777);
        });
        s.on('REALPATH', (id: number, p: string) => { if (how.realpath === 'fails') return s.status(id, C.FAILURE); if (how.realpath === 'repeats') return s.name(id, [{ filename: p === '.' ? REMOTE : p, longname: '', attrs: {} }]); try { s.name(id, [{ filename: p === '.' ? REMOTE : unix(fs.realpathSync(p)), longname: '', attrs: {} }]); } catch { s.status(id, C.NO_SUCH_FILE); } });
        s.on('STAT', (id: number, p: string) => { if (how.dropAtStat && p.endsWith('.part')) return c.end(); stat(fs.statSync)(id, p); }).on('LSTAT', async (id: number, p: string) => { if (how.refuseLstat && p === r) return s.status(id, C.PERMISSION_DENIED); if (how.onLstat) { await how.onLstat(p); await wait(30); } stat(how.followsLinks ? fs.statSync : fs.lstatSync)(id, p); });
        s.on('FSTAT', (id: number, h: Buffer) => stat(fs.statSync)(id, handle(h)!.p));
        s.on('SETSTAT', setstat).on('FSETSTAT', (id: number, h: Buffer, a: any) => setstat(id, handle(h)!.p, a));
        const dirs = new Map<number, string | null>();
        s.on('OPENDIR', (id: number, p: string) => { const b = Buffer.alloc(4); b.writeUInt32BE(++n); dirs.set(n, p); s.handle(id, b); });
        s.on('READDIR', (id: number, h: Buffer) => {
            const k = h.readUInt32BE(0), d = dirs.get(k);
            if (!d) return s.status(id, C.EOF);
            dirs.set(k, null);
            s.name(id, fs.readdirSync(d).map((f) => { const t = fs.lstatSync(path.join(d, f)); return { filename: f, longname: `${t.isFile() ? '-' : t.isSymbolicLink() ? 'l' : 'd'}rw-r--r--    ${t.nlink} u g ${t.size} Dec 23 01:30 ${f}`, attrs: attrs(t, f) }; }));
        });
        s.on('OPEN', (id: number, p: string, flags: number, a: any) => {
            const mode = utils.sftp.flagsToString(flags);
            try {
                deny(how.refuseRead && mode === 'r');
                deny(how.noCreate && !fs.existsSync(p));
                if (how.kernelFolder && !fs.existsSync(p)) throw Object.assign(new Error('no'), { code: 'ENOENT' });
                const tmp = how.storage && mode !== 'r' ? path.join(ROOT, `object${n}`) : undefined;
                const fd = fs.openSync(tmp ?? p, tmp ? 'w' : mode, a?.mode ?? 0o666), b = Buffer.alloc(4);
                b.writeUInt32BE(++n);
                open.set(n, { fd, p, tmp });
                s.handle(id, b);
            } catch (e: any) { s.status(id, e.code === 'EACCES' ? C.PERMISSION_DENIED : e.code === 'ENOENT' ? C.NO_SUCH_FILE : C.FAILURE); }
        });
        s.on('WRITE', async (id: number, h: Buffer, off: number, data: Buffer) => {
            if (how.slow) await wait(15);
            await how.onWrite?.(++writes);
            const f = handle(h);
            if (!f || (how.room !== undefined && (written += data.length) > how.room)) return s.status(id, C.FAILURE);
            fs.writeSync(f.fd, data, 0, data.length, off);
            s.status(id, C.OK);
        });
        s.on('READ', async (id: number, h: Buffer, off: number, len: number) => {
            if (how.slow) await wait(15);
            await how.onRead?.();
            const f = handle(h);
            if (!f) return s.status(id, C.FAILURE);
            const b = Buffer.alloc(len);
            let r: number;
            try { r = fs.readSync(f.fd, b, 0, len, off); } catch { return s.status(id, C.FAILURE); } // a folder
            if (r) s.data(id, b.subarray(0, r)); else s.status(id, C.EOF);
        });
        s.on('CLOSE', (id: number, h: Buffer) => { const k = h.readUInt32BE(0), f = open.get(k); if (f) fs.closeSync(f.fd); if (f?.tmp && fs.statSync(f.tmp).size) fs.copyFileSync(f.tmp, f.p); open.delete(k); s.status(id, how.badClose && f && f.p !== l && fs.existsSync(f.p) && f.p !== r ? C.FAILURE : C.OK); });
        s.on('REMOVE', (id: number, p: string) => reply(id, () => fs.unlinkSync(p)));
        s.on('RENAME', (id: number, a: string, b: string) => reply(id, () => {
            how.onRename?.(a, b);
            if (how.noRename || how.storage || (how.mounted && [a, b].includes(r)) || (how.noReplacingRename && fs.existsSync(b)) || (how.noMoveIn && a.endsWith('.part') && !b.endsWith('.part'))) throw new Error('no');
            fs.renameSync(a, b);
        }));
    })));
});

const OLD = 'the only good copy\n'.repeat(500);
const NEW = crypto.randomBytes(3 * 1024 * 1024);
const r = path.posix.join(REMOTE, 'site.conf'), l = path.join(LOCAL, 'site.conf');
const intact = (p: string) => assert.ok(fs.existsSync(p) && fs.readFileSync(p, 'utf8') === OLD, `old file is ${fs.existsSync(p) ? 'changed' : 'gone'}`);
const complete = (p: string) => assert.ok(fs.readFileSync(p).equals(NEW), 'the new file is complete');
/** Nothing of ShellLeap's is left behind. */
const clean = () => assert.deepEqual([REMOTE, LOCAL].flatMap((d) => fs.readdirSync(d)).filter((f) => f.startsWith('.shellleap-')), []);

/** Making a link needs a special right on Windows. */
const canLink = (() => { try { fs.symlinkSync(ROOT, path.join(ROOT, 'try')); fs.unlinkSync(path.join(ROOT, 'try')); return true; } catch { return false; } })();
/** Windows has no permissions like these. */
const modeIs = (p: string, mode: number, why?: string) => { if (!WINDOWS) assert.equal(fs.statSync(p).mode & 0o777, mode, why); };


let folders = 0;
const newFolder = () => { const d = `${REMOTE}/d${++folders}`; fs.mkdirSync(d); return d; };
let count = 0, id = '';
/** Resolves once a transfer has moved some bytes, but not all. */
let moving: () => void = () => {};
const ev = { sender: { isDestroyed: () => false, send: (c: string, p: any) => { if (c === 'sftp-sync-status') saved(p); if (p?.transferred > 0 && p.transferred < p.total) moving(); } } };

before(async () => {
    require('../services/prompts').__setPrompter(() => ({ hostKey: async () => true, keyboard: async () => null }));
    require('../services/sftp').setupSFTPHandlers();
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
});
after(() => { closeAll(); fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }); setTimeout(() => process.exit(), 200).unref(); server.close(); });
beforeEach(async () => { overChanged = false;
    // Copies with edits that an earlier test never uploaded would be told about in the next one
    for (const d of fs.readdirSync(ROOT)) if (d.startsWith('shellleap_sync_')) await fs.promises.rm(path.join(ROOT, d), { recursive: true, force: true, maxRetries: 5 });
    if (id) await handlers['sftp-disconnect'](ev, { id });
    closeAll();
    for (const d of [REMOTE, LOCAL]) { await fs.promises.rm(d, { recursive: true, force: true, maxRetries: 5 }); fs.mkdirSync(d); }
    how = {}; asked = []; answer = 0; conns = []; meanwhile = () => {}; editorAnswer = async () => ''; saved = () => {};
    id = `t${++count}`;
    const c = await handlers['sftp-connect'](ev, { id, config: { host: '127.0.0.1', port: server.address().port, username: 'x', password: 'x' }, options: {} });
    assert.ok(c.success, c.error);
});

type Kind = 'upload' | 'download';
const target = (k: Kind) => (k === 'upload' ? r : l);
const files = (k: Kind, old = true) => { fs.writeFileSync(k === 'upload' ? l : r, NEW); if (old) fs.writeFileSync(target(k), OLD, { mode: 0o640 }); };
const start = (k: Kind, more: any = {}) => handlers[`sftp-${k}`](ev, { id, localPath: l, remotePath: r, transferId: id, ...more });
/** Start one, and stop it in the middle. */
async function interrupt(k: Kind, stop: 'cancel' | 'drop' | 'close') {
    how.slow = true;
    const started = new Promise<void>((res) => (moving = res));
    const job = start(k);
    await Promise.race([started, wait(8000).then(() => assert.fail('never started moving'))]);
    if (stop === 'cancel') handlers['sftp-cancel-transfer'](ev, { transferId: id });
    else if (stop === 'drop') conns.at(-1).end();
    else await handlers['sftp-disconnect'](ev, { id });
    return job;
}

for (const k of ['upload', 'download'] as Kind[]) {
    test(`${k}: replaces a whole file, keeps its permissions, asks nothing more`, async () => {
        files(k);
        const res = await start(k, { replace: true });
        assert.ok(res.success, res.error);
        complete(target(k)); clean();
        modeIs(target(k), 0o640);
        assert.equal(asked.length, 0);
    });

    test(`${k}: cancel keeps the old file, and removes a new one`, async () => {
        files(k);
        const res = await interrupt(k, 'cancel');
        assert.ok(res.cancelled && !res.note);
        intact(target(k)); clean();
        fs.unlinkSync(target(k));
        assert.ok((await interrupt(k, 'cancel')).cancelled);
        assert.ok(!fs.existsSync(target(k)));
    });

    test(`${k}: a dropped connection keeps the old file and says so`, async () => {
        files(k);
        const res = await interrupt(k, 'drop');
        assert.ok(res.disconnected);
        intact(target(k));
        assert.match(res.error, /^Connection lost\. The old file was not changed\./);
        if (k === 'upload') assert.match(res.error, /A partial file may be left beside it: .*\.part$/);
        else clean();
    });

    test(`${k}: closing the tab keeps the old file and cleans up`, async () => {
        files(k);
        await interrupt(k, 'close');
        intact(target(k)); clean();
    });

    test(`${k}: a link stays a link, a dangling one is refused`, { skip: !canLink }, async () => {
        files(k);
        const real = path.join(path.dirname(target(k)), 'real.conf');
        fs.renameSync(target(k), real);
        fs.symlinkSync(real, target(k));
        assert.ok((await start(k)).success);
        assert.ok(fs.lstatSync(target(k)).isSymbolicLink());
        complete(real); clean();
        fs.unlinkSync(real);
        assert.match((await start(k)).error, /is a link.*Nothing was changed/);
        assert.ok(fs.lstatSync(target(k)).isSymbolicLink() && !fs.existsSync(real));
    });

    test(`${k}: hard links are only written through after a yes`, async () => {
        files(k);
        const other = path.join(path.dirname(target(k)), 'other-name');
        fs.linkSync(target(k), other);
        assert.ok((await start(k)).kept);
        assert.match(asked[0].detail, /hard link/);
        intact(other);
        answer = 1;
        assert.ok((await start(k)).success);
        assert.equal(fs.statSync(other).ino, fs.statSync(target(k)).ino);
        complete(other); clean();
        assert.equal(asked.length, 2);
    });

    test(`${k}: a read-only file is refused`, { skip: WINDOWS || process.getuid?.() === 0 }, async () => {
        files(k);
        fs.chmodSync(target(k), 0o440);
        assert.match((await start(k)).error, /read-only.*The old file was not changed/);
        intact(target(k)); clean();
    });

    test(`${k}: a file nobody was asked about is never replaced`, async () => {
        files(k);
        assert.match((await start(k, { replace: false })).error, /appeared there in the meantime\. It was not changed/);
        intact(target(k)); clean();
    });

    test(`${k}: a partial file from before is left alone and not in the way`, async () => {
        files(k);
        const left = path.join(path.dirname(target(k)), '.shellleap-000000000000.part');
        fs.writeFileSync(left, 'from before');
        assert.ok((await start(k)).success);
        complete(target(k));
        assert.equal(fs.readFileSync(left, 'utf8'), 'from before');
    });

    test(`${k}: two at once to one name end with one whole file`, async () => {
        files(k);
        how.slow = true;
        const both = await Promise.all([start(k, { transferId: 'a' }), start(k, { transferId: 'b' })]);
        // The slower one finds that the file isn't the one it was asked to replace any more
        assert.ok(both.some((x) => x.success), JSON.stringify(both));
        for (const x of both) if (!x.success) assert.match(x.error, /changed during the transfer, so it was not replaced\.$/);
        complete(target(k)); clean();
    });
}

test('upload: a full disk keeps the old file, and removes an incomplete new one', async () => {
    files('upload');
    how.room = 1024 * 1024;
    assert.match((await start('upload')).error, /disk may be full.*The old file was not changed/);
    intact(r); clean();
    fs.unlinkSync(r);
    assert.match((await start('upload')).error, /disk may be full/);
    assert.ok(!fs.existsSync(r));
});

test('upload: a full disk reported only when the file is closed keeps the old file', async () => {
    files('upload');
    how.badClose = true;
    assert.match((await start('upload')).error, /disk may be full.*The old file was not changed/);
    intact(r); clean();
});

test('download: a full disk keeps the old file', async () => {
    files('download');
    const real = fs.promises.open;
    (fs.promises as any).open = async (...a: any[]) => {
        const fh = await (real as any)(...a);
        fh.createWriteStream = () => new Writable({
            write: (_c, _e, cb) => cb(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })),
            destroy: (e, cb) => { fh.close().then(() => cb(e), cb); },
        });
        return fh;
    };
    try {
        assert.match((await start('download')).error, /no space left on this computer.*The old file was not changed/);
    } finally {
        fs.promises.open = real;
    }
    intact(l); clean();
});

test('download: a file the server refuses to open doesn’t cost the old one', async () => {
    files('download');
    how.refuseRead = true;
    assert.match((await start('download')).error, /The old file was not changed/);
    intact(l); clean();
});

test('download: a folder without room for a partial file asks first', { skip: WINDOWS || process.getuid?.() === 0 }, async () => {
    files('download');
    fs.chmodSync(LOCAL, 0o555);
    try {
        assert.ok((await start('download')).kept);
        assert.match(asked[0].detail, /can’t create files in this folder/);
        intact(l);
        answer = 1;
        assert.ok((await start('download')).success);
        complete(l);
    } finally {
        fs.chmodSync(LOCAL, 0o755);
    }
});

for (const [what, be, why] of [
    ['a folder where files can’t be created', { noCreate: true }, /can’t create files in this folder/],
    ['a server that can’t rename', { noRename: true }, /doesn’t let you rename/],
    ['a file of another user', { otherOwner: 12345, noChown: true }, /belongs to another user/],
    ['permissions that can’t be set', { noChmod: true }, /same permissions/],
] as [string, Behaviour, RegExp][]) {
    test(`upload: ${what}: nothing is touched before a yes`, async () => {
        files('upload');
        how = be;
        const no = await start('upload');
        assert.ok(no.kept && !no.success);
        assert.match(asked[0].detail, why);
        assert.equal(asked[0].defaultId, 0);
        assert.equal(asked[0].cancelId, 0);
        intact(r); clean();
        answer = 2; // and don't ask again for this folder
        assert.ok((await start('upload')).success);
        complete(r); clean();
        assert.ok((await start('upload')).success);
        assert.equal(asked.length, 2);
        // Stopped in the middle, the file is incomplete: that is said, and it isn't deleted
        const res = await interrupt('upload', 'cancel');
        assert.ok(res.cancelled);
        assert.equal(res.note, 'site.conf on the server may now be incomplete.');
        assert.ok(fs.existsSync(r));
    });
}

test('upload: without a replacing rename the old file is set aside, and put back if that fails', async () => {
    files('upload');
    how = { noReplacingRename: true, noMoveIn: true };
    assert.match((await start('upload')).error, /The old file was not changed/);
    intact(r); clean();
    assert.deepEqual(fs.readdirSync(REMOTE), ['site.conf']);
    // The next try offers the other way
    assert.ok((await start('upload')).kept);
    assert.match(asked[0].detail, /refused to put a new file in the place/);
    how = { noReplacingRename: true };
    const other = path.posix.join(REMOTE, 'other.conf');
    fs.writeFileSync(other, OLD);
    assert.ok((await start('upload', { remotePath: other })).success);
    complete(other);
    assert.deepEqual(fs.readdirSync(REMOTE).sort(), ['other.conf', 'site.conf']);
});

test('an approved AI edit that can’t be saved whole keeps the old file', async () => {
    files('upload');
    const { writeRemoteText } = require('../services/sftp');
    how.room = 1000;
    await assert.rejects(writeRemoteText(id, r, 'x'.repeat(200_000)), /The old file was not changed/);
    intact(r); clean();
    how = {};
    await writeRemoteText(id, r, 'new text');
    assert.equal(fs.readFileSync(r, 'utf8'), 'new text');
    modeIs(r, 0o640);
});

test('quitting removes the partial file of a running download', async () => {
    files('download');
    how.slow = true;
    const started = new Promise<void>((res) => (moving = res));
    const job = start('download');
    await started;
    require('../services/safeReplace').removeUnfinishedDownloads();
    intact(l); clean();
    handlers['sftp-cancel-transfer'](ev, { transferId: id });
    await job;
    intact(l); clean();
});

test('a save from "Edit remote" that breaks off keeps the old file; the next one replaces it', async () => {
    files('upload');
    const res = await handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' });
    assert.ok(res.success, res.error);
    const save = (text: string) => new Promise<any>((done) => { saved = (p) => p.status !== 'syncing' && done(p); fs.writeFileSync(opened, text); });
    how.room = 1000;
    assert.match((await save('x'.repeat(200_000))).error, /disk may be full.*The old file was not changed/);
    intact(r); clean();
    how = {};
    assert.equal((await save('edited')).status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'edited');
    modeIs(r, 0o640);
    clean();
});

/* ---------- Edit remote ---------- */

/** Opens the file for editing; fails instead of waiting for ever. */
const edit = async () => {
    const res = await Promise.race([handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' }), wait(4000).then(() => assert.fail('"Edit remote" is still waiting'))]);
    assert.ok(res.success, res.error);
};
/** Saves as an editor does. Resolves with what the window is told, or null if it is told nothing. */
const saveCopy = (text: string) => Promise.race([
    new Promise<any>((done) => { saved = done; fs.writeFileSync(opened, text); }),
    wait(4000).then(() => null),
]);

test('"Edit remote" sends every save, also when Electron never says that the editor was opened', async () => {
    files('upload');
    editorAnswer = () => new Promise(() => {});
    await edit();
    for (const text of ['first save', 'second save']) {
        assert.equal((await saveCopy(text))?.status, 'synced');
        assert.equal(fs.readFileSync(r, 'utf8'), text);
        modeIs(r, 0o640);
    }
    clean();
});

test('"Edit remote" sends a save made while the editor is still being opened', async () => {
    files('upload');
    const told = new Promise<any>((done) => { saved = done; });
    editorAnswer = async () => { fs.writeFileSync(opened, 'saved at once'); return ''; };
    await edit();
    assert.equal((await Promise.race([told, wait(4000).then(() => null)]))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'saved at once');
});

test('"Edit remote" sends nothing before a save, also when the file is opened a second time', async () => {
    files('upload');
    const told: any[] = [];
    await edit();
    fs.writeFileSync(r, 'changed on the server');
    saved = (p) => told.push(p);
    await edit();
    await wait(1200);
    assert.deepEqual(told, []);
    assert.equal(fs.readFileSync(opened, 'utf8'), 'changed on the server');
    assert.deepEqual(fs.readdirSync(path.dirname(opened)), ['site.conf']);
    assert.equal((await saveCopy('edited'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'edited');
});

test('a save from "Edit remote" after a dropped connection is reported, and arrives once connected again', async () => {
    files('upload');
    await edit();
    conns.at(-1).end();
    await wait(300);
    const p = await saveCopy('edited while away');
    assert.equal(p?.status, 'error');
    assert.match(p.error, /not uploaded: no connection.*save again/);
    intact(r);
    assert.ok((await reconnect()).success);
    assert.equal((await saveCopy('saved again'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'saved again');
});

test('a save from "Edit remote" never goes to another server that the same tab is connected to later', async () => {
    files('upload');
    await edit();
    conns.at(-1).end();
    await wait(300);
    const other = await handlers['sftp-connect'](ev, { id, config: { host: '127.0.0.1', port: (server.address() as any).port, username: 'someone-else', password: 'x' }, options: {} });
    assert.ok(other.success, other.error);
    const p = await saveCopy('for the first server');
    assert.equal(p?.status, 'error');
    assert.match(p.error, /not uploaded.*another server/);
    intact(r);
});

test('after Disconnect, "Edit remote" no longer sends saves', async () => {
    files('upload');
    await edit();
    await handlers['sftp-disconnect'](ev, { id });
    assert.ok((await reconnect()).success);
    assert.equal(await saveCopy('after Disconnect'), null);
    intact(r);
});

/* The lock ends every connection. Saves made after it wait for the tab to be connected again. */
const vault = () => { if (!handlers['security-lock']) require('../services/storage').setupStorageHandlers(); return handlers; };
const unlock = async () => { assert.ok((await vault()['security-set-password']({}, 'test-only-master')).success); await wait(50); };
const lock = async () => { await vault()['security-lock']({}); };
const notices = () => asked.filter((q) => /not uploaded yet/.test(q.message));
/** Connects the tab again, and resolves with the first thing the window is told about a save. */
const connectAgain = async () => {
    const told = new Promise<any>((done) => { saved = done; });
    assert.ok((await reconnect()).success);
    return Promise.race([told, wait(4000).then(() => null)]);
};
/** Saves, and gives the window time to be told something. */
const saveQuietly = async (text: string) => { const told: any[] = []; saved = (p) => told.push(p); fs.writeFileSync(opened, text); await wait(1000); assert.deepEqual(told, []); };

test('a save from "Edit remote" while ShellLeap is locked waits, is told after the unlock, and arrives once connected', async () => {
    files('upload');
    await unlock();
    await edit();
    await lock();
    await saveQuietly('saved while locked');
    assert.deepEqual(asked, [], 'nothing is shown while locked');
    intact(r);
    await unlock();
    assert.equal(notices().length, 1);
    assert.doesNotMatch(notices()[0].message + notices()[0].detail, /site\.conf/);
    intact(r);
    assert.equal((await connectAgain())?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'saved while locked');
    modeIs(r, 0o640);
    assert.equal((await saveCopy('and later'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'and later');
    assert.equal(asked.length, 1);
});

test('"Edit remote" keeps working after an unlock, and says nothing when nothing was saved', async () => {
    files('upload');
    await unlock();
    await edit();
    await lock();
    await unlock();
    saved = () => assert.fail('nothing was saved');
    assert.ok((await reconnect()).success);
    await wait(1000);
    assert.equal((await saveCopy('after the unlock'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'after the unlock');
    assert.deepEqual(asked, []);
});

test('a save from "Edit remote" after the unlock, with the tab not connected yet, is told at once and arrives once connected', async () => {
    files('upload');
    await unlock();
    await edit();
    await lock();
    await unlock();
    await saveQuietly('first');
    await saveQuietly('second');
    assert.equal(notices().length, 1);
    intact(r);
    assert.equal((await connectAgain())?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'second');
});

test('a file changed on the server while ShellLeap was locked is not replaced by "Edit remote" without a question', async () => {
    files('upload');
    await unlock();
    await edit();
    await lock();
    fs.writeFileSync(r, 'from a colleague');
    await saveQuietly('mine');
    assert.deepEqual(asked, [], 'no question while locked');
    await unlock();
    const p = await connectAgain();
    assert.equal(p?.status, 'error');
    assert.match(p.error, /not uploaded.*may have changed/);
    assert.match((asked as any[]).at(-1)?.message ?? '', /with your version/);
    assert.equal(fs.readFileSync(r, 'utf8'), 'from a colleague');
    assert.equal(fs.readFileSync(opened, 'utf8'), 'mine');
    answer = 1;
    assert.equal((await saveCopy('mine after all'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'mine after all');
});

test('a connection lost before or during the lock loses no save from "Edit remote"', async () => {
    files('upload');
    await unlock();
    await edit();
    conns.at(-1).end();
    await wait(300);
    await lock();
    await saveQuietly('saved while locked');
    await unlock();
    assert.equal(notices().length, 1);
    // Still no connection: nothing is lost, and it is said again after the next lock
    await lock();
    await unlock();
    assert.equal(notices().length, 2);
    assert.equal((await connectAgain())?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'saved while locked');
});

test('a lock during an upload or a question of "Edit remote" loses nothing and replaces nothing', async () => {
    files('upload');
    await unlock();
    await edit();
    const text = 'm'.repeat(200_000);
    how.onWrite = (n) => { if (n === 1) void lock(); };
    await saveQuietly(text);
    await wait(2500); // the end of the old connection
    how = {};
    intact(r);
    await unlock();
    assert.equal(notices().length, 1);
    assert.equal((await connectAgain())?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), text);

    fs.writeFileSync(r, 'from a colleague');
    answer = 1; // a click that comes too late
    meanwhile = async (q) => { if (/with your version/.test(q.message)) { meanwhile = () => {}; await lock(); } };
    await saveQuietly('mine');
    assert.equal(fs.readFileSync(r, 'utf8'), 'from a colleague');
    answer = 0;
    await unlock();
    assert.equal((await connectAgain())?.status, 'error', 'asked again, and the server’s file kept');
    assert.equal(fs.readFileSync(r, 'utf8'), 'from a colleague');
});

test('a save from "Edit remote" that waited for the unlock never goes to another server, nor out after Disconnect', async () => {
    files('upload');
    await unlock();
    await edit();
    await lock();
    await saveQuietly('for the first server');
    await unlock();
    const told = new Promise<any>((done) => { saved = done; });
    const other = await handlers['sftp-connect'](ev, { id, config: { host: '127.0.0.1', port: (server.address() as any).port, username: 'someone-else', password: 'x' }, options: {} });
    assert.ok(other.success, other.error);
    assert.match((await Promise.race([told, wait(4000).then(() => null)]))?.error, /not uploaded.*another server/);
    intact(r);
    await handlers['sftp-disconnect'](ev, { id });
    assert.ok((await reconnect()).success);
    await saveQuietly('after Disconnect');
    intact(r);
});

for (const dropped of [false, true]) test(`a tab still connecting when ShellLeap locks ${dropped ? 'after a lost connection ' : ''}sends nothing of "Edit remote" while locked`, async () => {
    files('upload');
    await unlock();
    await edit();
    if (dropped) { conns.at(-1).end(); await wait(300); }
    else { await lock(); await saveQuietly('mine'); await unlock(); }
    let letIn = () => {};
    gate = new Promise<void>((done) => { letIn = done; });
    const connecting = reconnect();
    await wait(200);
    await lock();
    fs.writeFileSync(r, 'from a colleague');
    asked = [];
    answer = 1; // a click by whoever sits there
    letIn(); gate = undefined;
    assert.equal((await connecting).success, false, 'the connection is thrown away');
    await saveQuietly('mine, later');
    assert.deepEqual(asked, [], 'nothing is shown while locked');
    assert.equal(fs.readFileSync(r, 'utf8'), 'from a colleague');
    answer = 0;
    await unlock();
    assert.equal(notices().length, 1);
    assert.equal((await connectAgain())?.status, 'error', 'asked, and the server’s file kept');
    assert.equal(fs.readFileSync(r, 'utf8'), 'from a colleague');
    answer = 1;
    assert.equal((await saveCopy('mine after all'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'mine after all');
});

test('the message that edits are not uploaded yet closes once they are, and comes again after the next lock', async () => {
    files('upload');
    await unlock();
    await edit();
    for (const text of ['first', 'second']) {
        asked = [];
        let open = false;
        meanwhile = async (q) => { if (!/not uploaded yet/.test(q.message)) return; open = true; await new Promise((done) => q.signal.addEventListener('abort', done)); open = false; };
        await lock();
        await saveQuietly(text);
        await unlock();
        assert.equal(notices().length, 1);
        assert.ok(open, 'it stays while the edits wait');
        assert.equal((await connectAgain())?.status, 'synced');
        await wait(50);
        assert.ok(!open, 'closed');
        assert.equal(fs.readFileSync(r, 'utf8'), text);
    }
});

test('"Edit remote" keeps two files with the same name from different folders apart', async () => {
    files('upload');
    const folder = newFolder(), second = `${folder}/site.conf`;
    fs.writeFileSync(second, 'the other file');
    await edit();
    const first = opened;
    const res = await handlers['sftp-open-remote'](ev, { id, remotePath: second, fileName: 'site.conf' });
    assert.ok(res.success, res.error);
    await wait(1200);
    intact(r);
    assert.equal(fs.readFileSync(first, 'utf8'), OLD);
    assert.equal((await saveCopy('edited the other'))?.status, 'synced');
    await wait(1200);
    assert.equal(fs.readFileSync(second, 'utf8'), 'edited the other');
    intact(r);
});

test('"Edit remote" keeps same names apart when they are saved at once, also names that differ only in capitals', async () => {
    const folder = newFolder(), other = newFolder();
    const paths = [`${folder}/config.php`, `${other}/config.php`, ...(process.platform === 'linux' ? [`${folder}/Config.php`] : [])];
    const copies: string[] = [];
    for (const [i, p] of paths.entries()) {
        fs.writeFileSync(p, `file ${i}`);
        const res = await handlers['sftp-open-remote'](ev, { id, remotePath: p, fileName: path.posix.basename(p) });
        assert.ok(res.success, res.error);
        copies.push(opened);
    }
    // Windows and macOS take config.php and Config.php in one folder for the same file
    assert.equal(new Set(copies.map((c) => c.toLowerCase())).size, paths.length);
    for (const order of [copies, [...copies].reverse()]) {
        const told = listen();
        for (const c of order) fs.writeFileSync(c, `${order === copies} ${copies.indexOf(c)}`);
        await settled(told, paths.length);
        assert.deepEqual(told.map((p) => p.status), paths.map(() => 'synced'));
        assert.deepEqual(paths.map((p) => fs.readFileSync(p, 'utf8')), paths.map((_, i) => `${order === copies} ${i}`));
    }
});

test('one file saved in two tabs at the same moment: the second save asks, and does not replace the first in silence', async () => {
    files('upload');
    const two = `${id}-two`;
    assert.ok((await handlers['sftp-connect'](ev, { id: two, config: { host: '127.0.0.1', port: (server.address() as any).port, username: 'x', password: 'x' }, options: {} })).success);
    await edit();
    const first = opened;
    assert.ok((await handlers['sftp-open-remote'](ev, { id: two, remotePath: r, fileName: 'site.conf' })).success);
    assert.notEqual(opened, first);
    const told = listen();
    fs.writeFileSync(first, 'from tab one');
    fs.writeFileSync(opened, 'from the second tab');
    await settled(told, 2);
    await handlers['sftp-disconnect'](ev, { id: two });
    assert.deepEqual(told.map((p) => p.status).sort(), ['error', 'synced']);
    assert.match(asked[0]?.message ?? '', /with your version/);
    assert.equal(fs.readFileSync(r, 'utf8'), told.find((p) => p.status === 'synced').id === two ? 'from the second tab' : 'from tab one');
});

test('a save that hangs in one tab does not hold up the same file in another tab for long', async () => {
    files('upload');
    const two = `${id}-two`;
    await edit();
    const mine = opened;
    assert.ok((await handlers['sftp-connect'](ev, { id: two, config: { host: '127.0.0.1', port: (server.address() as any).port, username: 'x', password: 'x' }, options: {} })).success);
    const link = conns.at(-1);
    assert.ok((await handlers['sftp-open-remote'](ev, { id: two, remotePath: r, fileName: 'site.conf' })).success);
    const told = listen();
    let began = () => {}, letGo = () => {};
    const stuck = new Promise<void>((resolve) => { began = resolve; });
    how.onWrite = () => { how = {}; began(); return new Promise<void>((resolve) => { letGo = resolve; }); };
    fs.writeFileSync(opened, 'never arrives');
    await stuck;
    const start = Date.now();
    fs.writeFileSync(mine, 'first save');
    await wait(1500);
    fs.writeFileSync(mine, 'second save, while waiting');
    await settled(told);
    assert.ok(Date.now() - start < 8000, `waited ${Date.now() - start} ms`);
    await wait(1000);
    assert.deepEqual(told.map((p) => [p.id, p.status]), [[id, 'synced']], 'sent once, with the newest text');
    assert.equal(fs.readFileSync(r, 'utf8'), 'second save, while waiting');
    link.end();
    await settled(told, 2);
    letGo();
    await handlers['sftp-disconnect'](ev, { id: two });
    assert.deepEqual([told[1]?.id, told[1]?.status], [two, 'error']);
    assert.equal(fs.readFileSync(r, 'utf8'), 'second save, while waiting');
});

test('edits that were not uploaded are still offered after ShellLeap was restarted', async (t) => {
    const file = require.resolve('../services/sftp'), module = require.cache[file], own = { ...handlers };
    t.after(async () => { await handlers['sftp-disconnect'](ev, { id }); require.cache[file] = module; Object.assign(handlers, own); });
    const restart = async () => {
        await handlers['sftp-disconnect'](ev, { id });
        delete require.cache[file];
        require('../services/sftp').setupSFTPHandlers();
        assert.ok((await reconnect()).success);
    };
    files('upload');
    await edit();
    assert.equal((await saveCopy('uploaded'))?.status, 'synced');
    await restart();
    await edit();
    assert.equal(asked.length, 0, 'everything was uploaded: no question');
    await handlers['sftp-disconnect'](ev, { id });
    fs.writeFileSync(opened, 'edited offline');
    await restart();
    await edit();
    assert.ok(asked.some((q) => /edited copy/.test(q.message)));
    assert.equal(fs.readFileSync(opened, 'utf8'), 'edited offline');
    assert.equal(fs.readFileSync(r, 'utf8'), 'uploaded');
    answer = 1; // the file on the server may have changed since: replace it
    assert.equal((await saveCopy('edited offline, saved again'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'edited offline, saved again');
});

/** Reads what the window is told from now on. */
const listen = () => { const told: any[] = []; saved = (p) => told.push(p); return told; };
const settled = async (told: any[], n = 1) => { for (let i = 0; i < 400 && told.length < n; i++) await wait(25); return told; };

/** The system's news about changed files, as a Mac may give it: missing, or later than it should be. */
const watchFor = (t: any) => {
    const { watch } = fs, news: (() => void)[] = [];
    (fs as any).watch = (_dir: string, tell: (e: string, name: string) => void) => { news.push(() => tell('change', path.basename(opened))); return { close() {} }; };
    t.after(() => { (fs as any).watch = watch; });
    return { late: () => news.at(-1)!() };
};

test('"Edit remote" sends every save, also when the system gives no news of it: once each', { timeout: 30_000 }, async (t) => {
    files('upload');
    watchFor(t);
    await edit();
    const told = listen();
    for (const [i, text] of ['at once', 'later'].entries()) {
        fs.writeFileSync(opened, text);
        await settled(told, i + 1);
        assert.equal(fs.readFileSync(r, 'utf8'), text);
        await wait(1700);
        assert.deepEqual(told.map((p) => p.status), Array(i + 1).fill('synced'));
    }
    clean();
});

test('news of a save that comes late, during its upload or after it, does not send it again', { timeout: 30_000 }, async (t) => {
    files('upload');
    const { late } = watchFor(t);
    await edit();
    const told = listen(), write = heldUp();
    let writes = 0;
    how.onWrite = () => { writes++; write.reached(); return write.hold; };
    late(); // about the download
    fs.writeFileSync(opened, 'saved');
    await write.at;
    late();
    await wait(700);
    write.go();
    await settled(told);
    late();
    await wait(1700);
    assert.deepEqual(told.map((p) => p.status), ['synced']);
    assert.equal(writes, 1);
    assert.equal(fs.readFileSync(r, 'utf8'), 'saved');
});

test('without news from the system, a file that is still being written is not sent in part', { timeout: 30_000 }, async (t) => {
    files('upload');
    watchFor(t);
    await edit();
    const told = listen();
    fs.writeFileSync(opened, '');
    for (let i = 0; i < 12; i++) { fs.appendFileSync(opened, `line ${i}\n`); await wait(250); assert.deepEqual(told, []); intact(r); }
    await settled(told);
    assert.deepEqual(told.map((p) => p.status), ['synced']);
    assert.equal(fs.readFileSync(r, 'utf8').split('\n').length, 13);
});

test('without news from the system, a save that was refused is not tried again by itself', { timeout: 30_000 }, async (t) => {
    files('upload');
    watchFor(t);
    await edit();
    fs.writeFileSync(r, 'changed on the server');
    const told = listen();
    fs.writeFileSync(opened, 'mine');
    await settled(told);
    await wait(1700);
    assert.deepEqual(told.map((p) => p.status), ['error']);
    assert.equal(asked.length, 1);
    assert.equal(fs.readFileSync(r, 'utf8'), 'changed on the server');
});

test('a copy is not looked at any more after Disconnect, and only by one timer when it was opened twice', { timeout: 30_000 }, async (t) => {
    files('upload');
    watchFor(t);
    await edit();
    await edit();
    const { statSync } = fs;
    let looks = 0;
    (fs as any).statSync = (p: any, ...more: any[]) => { if (p === opened) looks++; return (statSync as any)(p, ...more); };
    t.after(() => { (fs as any).statSync = statSync; });
    await wait(2200);
    assert.ok(looks >= 2 && looks <= 5, `${looks} looks in 2.2 seconds`);
    await handlers['sftp-disconnect'](ev, { id });
    looks = 0;
    await wait(1500);
    assert.equal(looks, 0);
});

test('a save that is still being written when the upload before it ends is not sent in part', { timeout: 30_000 }, async () => {
    files('upload');
    await edit();
    const write = heldUp(), arrived: string[] = [];
    saved = () => arrived.push(fs.readFileSync(r, 'utf8'));
    how.onWrite = () => { write.reached(); return write.hold; };
    fs.writeFileSync(opened, 'first');
    await write.at;
    fs.writeFileSync(opened, 'second');
    await wait(1200); // it waits for the first one
    fs.writeFileSync(opened, '');
    for (let i = 0; i < 12; i++) {
        fs.appendFileSync(opened, `line ${i}\n`);
        if (i === 2) write.go();
        await wait(250);
    }
    const third = fs.readFileSync(opened, 'utf8');
    await settled(arrived, 2);
    await wait(1700);
    assert.deepEqual(arrived, ['first', third]);
});

test('a save from "Edit remote" never goes to the same address behind another jump host', async () => {
    files('upload');
    const net = require('net');
    const jumps = [0, 1].map(() => new Server({ hostKeys: [key] }, (c: any) => c.on('error', () => {}).on('authentication', (a: any) => a.accept()).on('ready', () => c.on('tcpip', (ok: any) => {
        const ch = ok(), s = net.connect((server.address() as any).port, '127.0.0.1');
        ch.on('error', () => {}); s.on('error', () => {}); ch.pipe(s).pipe(ch);
    }))));
    await Promise.all(jumps.map((j) => new Promise<void>((done) => j.listen(0, '127.0.0.1', () => done()))));
    const via = async (n: number) => {
        const jumpHost = { host: '127.0.0.1', port: (jumps[n].address() as any).port, username: 'j', password: 'x' };
        const res = await handlers['sftp-connect'](ev, { id, config: { host: '10.0.0.5', port: 22, username: 'x', password: 'x', jumpHost }, options: {} });
        assert.ok(res.success && !res.reattached, res.error);
    };
    await handlers['sftp-disconnect'](ev, { id });
    await via(0);
    await edit();
    conns.at(-1).end();
    await wait(400);
    await via(1);
    const p = await saveCopy('for the first machine');
    await handlers['sftp-disconnect'](ev, { id });
    jumps.forEach((j) => j.close());
    assert.equal(p?.status, 'error');
    assert.match(p.error, /not uploaded.*another server/);
    intact(r);
});

test('"Edit remote" opened twice at once sends each save once, and none after Disconnect', async () => {
    files('upload');
    await Promise.all([edit(), edit()]);
    const told = listen();
    fs.writeFileSync(opened, 'edited');
    await wait(1500);
    assert.deepEqual(told.map((p) => p.status), ['synced']);
    await handlers['sftp-disconnect'](ev, { id });
    assert.ok((await reconnect()).success);
    assert.equal(await saveCopy('after Disconnect'), null);
    assert.equal(fs.readFileSync(r, 'utf8'), 'edited');
});

test('when opening a file again fails, "Edit remote" still sends the saves of the first editor', async () => {
    files('upload');
    await edit();
    const real = fs.renameSync, first = opened;
    how.refuseRead = true;
    assert.equal((await handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' })).success, false);
    how = {};
    // As Windows answers while an editor holds the file
    require('fs').renameSync = (a: string, b: string) => { if (b === first) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); real(a, b); };
    const res = await handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' });
    require('fs').renameSync = real;
    assert.equal(res.success, false);
    assert.equal(fs.readFileSync(first, 'utf8'), OLD);
    assert.equal((await saveCopy('still sent'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'still sent');
});

test('"Edit remote" sends the first version again when it is put back', async () => {
    files('upload');
    await edit();
    fs.renameSync(opened, `${opened}~`);
    assert.equal((await saveCopy('a bad edit'))?.status, 'synced');
    const told = listen();
    fs.renameSync(`${opened}~`, opened);
    assert.equal((await settled(told))[0]?.status, 'synced');
    intact(r);
});

test('opening a file again while its save is uploaded neither cuts it off nor loses it', async () => {
    files('upload');
    await edit();
    const told = listen(), text = 'M'.repeat(3 * 1024 * 1024);
    how.slow = true;
    const moving = new Promise<void>((done) => { how.onWrite = (n) => { if (n === 3) done(); }; });
    fs.writeFileSync(opened, text);
    await moving;
    await edit();
    await settled(told);
    await wait(700);
    assert.deepEqual(told.map((p) => p.status), ['synced']);
    assert.ok(fs.readFileSync(r, 'utf8') === text, 'the server has the whole save');
    assert.ok(fs.readFileSync(opened, 'utf8') === text, 'and so has this computer');
});

test('opening a file again while its save waits for an answer uploads the save, not the old file', async () => {
    files('upload');
    await edit();
    how.noCreate = true;
    answer = 1;
    let go = () => {};
    const question = new Promise<void>((shown) => { meanwhile = () => { shown(); return new Promise<void>((done) => { go = done; }); }; });
    const told = listen();
    fs.writeFileSync(opened, 'my edit');
    await question;
    await edit();
    meanwhile = () => {};
    go();
    assert.equal((await settled(told))[0]?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'my edit');
    assert.equal(fs.readFileSync(opened, 'utf8'), 'my edit');
});

test('a save during an upload never puts a mix of both on the server', async () => {
    files('upload');
    await edit();
    how.slow = true;
    const N = 3 * 1024 * 1024, told = listen();
    const moving = new Promise<void>((done) => { how.onWrite = (n) => { if (n === 3) done(); }; });
    fs.writeFileSync(opened, Buffer.alloc(N, 'A'));
    await moving;
    fs.writeFileSync(opened, Buffer.alloc(N, 'B'));
    await settled(told);
    const first = fs.readFileSync(r);
    assert.ok(first.equals(Buffer.alloc(N, 'A')) || first.equals(Buffer.alloc(N, 'B')), 'one version, whole');
    await settled(told, 2);
    assert.ok(fs.readFileSync(r).equals(Buffer.alloc(N, 'B')), 'then the newer one');
});

for (const [when, back] of [['a lost connection', false], ['Disconnect', true]] as const) {
    test(`opening a file again after ${when} doesn't throw away edits that were not uploaded`, async () => {
        files('upload');
        await edit();
        if (back) { fs.writeFileSync(opened, 'edited offline'); await handlers['sftp-disconnect'](ev, { id }); }
        else { conns.at(-1).end(); await wait(300); assert.equal((await saveCopy('edited offline'))?.status, 'error'); }
        assert.ok((await reconnect()).success);
        asked.length = 0;
        await edit();
        assert.match(asked[0]?.message ?? '', /edited copy/);
        assert.equal(fs.readFileSync(opened, 'utf8'), 'edited offline');
        intact(r);
        assert.equal((await saveCopy('edited offline, saved again'))?.status, 'synced');
        assert.equal(fs.readFileSync(r, 'utf8'), 'edited offline, saved again');
        asked.length = 0;
        await edit(); // nothing left to upload: no question
        assert.equal(asked.length, 0);
        await handlers['sftp-disconnect'](ev, { id });
        assert.ok((await reconnect()).success);
        fs.writeFileSync(opened, 'not wanted');
        answer = 1; // "Open the server's file"
        await edit();
        assert.equal(fs.readFileSync(opened, 'utf8'), 'edited offline, saved again');
    });
}

test('"Edit remote" asks before it replaces a file that was changed on the server meanwhile', async () => {
    files('upload');
    await edit();
    assert.equal((await saveCopy('mine'))?.status, 'synced');
    assert.equal(asked.length, 0);
    fs.writeFileSync(r, 'from a colleague');
    const p = await saveCopy('mine again');
    assert.equal(p?.status, 'error');
    assert.match(p.error, /not uploaded.*may have changed/);
    assert.match(asked[0].message, /with your version/);
    assert.equal(fs.readFileSync(r, 'utf8'), 'from a colleague');
    answer = 1;
    assert.equal((await saveCopy('mine after all'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'mine after all');
});

test('a change by someone else that stops an upload is not replaced by the next save without a question', async () => {
    files('upload');
    await edit();
    how.onWrite = (n) => { if (n === 1) fs.writeFileSync(r, 'from a colleague'); };
    const p = await saveCopy('m'.repeat(200_000));
    assert.equal(p?.status, 'error');
    how = {};
    asked.length = 0;
    assert.equal((await saveCopy('mine again'))?.status, 'error');
    assert.match(asked[0]?.message ?? '', /with your version/);
    assert.equal(fs.readFileSync(r, 'utf8'), 'from a colleague');
});

test('a change on the server while "Edit remote" asks is asked about again', async () => {
    files('upload');
    await edit();
    fs.writeFileSync(r, 'first change');
    answer = 1;
    let n = 0;
    meanwhile = () => { if (++n === 1) fs.writeFileSync(r, 'second change, while asked'); else answer = 0; };
    const p = await saveCopy('mine');
    assert.equal(p?.status, 'error');
    assert.equal(asked.length, 2);
    assert.equal(fs.readFileSync(r, 'utf8'), 'second change, while asked');
});

test('"Edit remote" asks when the server gives no time for the file and it was changed, and saves again after a yes', async () => {
    files('upload');
    how.omit = ['time'];
    await edit();
    fs.writeFileSync(r, `${OLD.slice(0, -2)}!\n`);
    assert.equal((await saveCopy('mine'))?.status, 'error');
    assert.equal(fs.readFileSync(r, 'utf8').length, OLD.length);
    assert.ok(fs.readFileSync(r, 'utf8').endsWith('!\n'));
    answer = 1;
    for (const text of ['mine 2', 'mine 3']) {
        assert.equal((await saveCopy(text))?.status, 'synced');
        assert.equal(fs.readFileSync(r, 'utf8'), text);
    }
});

test('a save made while the file is downloaded again after Disconnect is not forgotten', async () => {
    files('upload');
    await edit();
    await handlers['sftp-disconnect'](ev, { id });
    assert.ok((await reconnect()).success);
    fs.writeFileSync(r, 'x'.repeat(3 * 1024 * 1024));
    how.slow = true;
    const told = listen(), again = edit();
    await wait(120);
    fs.writeFileSync(opened, 'saved meanwhile');
    await again;
    how = {};
    assert.equal((await settled(told))[0]?.status, 'error'); // asked, and nobody said yes
    assert.match(asked.at(-1)?.message ?? '', /with your version/);
    assert.equal(fs.readFileSync(opened, 'utf8'), 'saved meanwhile');
});

test('a save waits for an older one that still runs after Disconnect', async () => {
    files('upload');
    await edit();
    answer = 1;
    how = { slow: true, noCreate: true }; // written directly over the old file, slowly
    fs.writeFileSync(opened, 'O'.repeat(9 * 1024 * 1024));
    await wait(900);
    await handlers['sftp-disconnect'](ev, { id });
    assert.ok((await reconnect()).success);
    await edit();
    const told = listen();
    fs.writeFileSync(opened, 'the new version');
    for (let i = 0; i < 100 && !(told.length && fs.readFileSync(r, 'utf8') === 'the new version'); i++) await wait(100);
    await wait(1500);
    assert.equal(fs.readFileSync(r, 'utf8'), 'the new version');
    assert.equal(told.at(-1)?.status, 'synced');
});

test('"Edit remote" opens a file whose new copy is held by another program for a moment, and keeps a save made meanwhile', async () => {
    files('upload');
    const { renameSync } = fs;
    let held = 2;
    fs.renameSync = (from, to) => {
        if (String(to).endsWith('site.conf') && held-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        return renameSync(from, to);
    };
    try {
        await edit(); // as with a virus scanner on Windows
        assert.deepEqual(fs.readFileSync(opened), fs.readFileSync(r));
        await handlers['sftp-disconnect'](ev, { id });
        assert.ok((await reconnect()).success);
        held = 3;
        const told = listen(), again = edit();
        for (let i = 0; i < 200 && held === 3; i++) await wait(10);
        fs.writeFileSync(opened, 'saved meanwhile');
        await again;
        assert.equal(fs.readFileSync(opened, 'utf8'), 'saved meanwhile');
        assert.equal((await settled(told)).length, 1); // sent, or asked about
        held = 99;
        await handlers['sftp-disconnect'](ev, { id });
        assert.ok((await reconnect()).success);
        answer = 1; // the server's file
        const res = await handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' });
        assert.match(res.error, /site\.conf.*open in another program/);
        assert.equal(fs.readFileSync(opened, 'utf8'), 'saved meanwhile');
    } finally {
        fs.renameSync = renameSync;
    }
});

/* ---------- after the review ---------- */

test('upload: on object storage a new file is just written, and an old one only after a yes', async () => {
    files('upload', false);
    how = { storage: true };
    let res = await start('upload', { replace: false });
    assert.ok(res.success, res.error);
    complete(r);
    assert.equal(asked.length, 0);
    fs.writeFileSync(r, OLD);
    assert.match((await start('upload', { replace: false })).error, /appeared there in the meantime/);
    intact(r);
    assert.ok((await start('upload')).kept);
    intact(r);
    answer = 1;
    res = await start('upload');
    assert.ok(res.success, res.error);
    complete(r); clean();
    // An empty file isn't saved there, and that is said
    fs.writeFileSync(l, '');
    assert.match((await start('upload')).error, /doesn’t save empty files\. Nothing was changed/);
    complete(r);
    fs.unlinkSync(r);
    assert.match((await start('upload')).error, /doesn’t save empty files/);
    fs.writeFileSync(r, OLD);
    // A real folder without permissions is still a folder
    fs.unlinkSync(r);
    fs.mkdirSync(r);
    fs.chmodSync(r, 0);
    assert.match((await start('upload')).error, /not a regular file/);
    fs.rmdirSync(r);
});

for (const k of ['upload', 'download'] as Kind[]) {
    for (const [what, change] of [
        ['has other content', (p: string) => fs.writeFileSync(p, 'someone else’s work')],
        ['is a link', (p: string) => { fs.renameSync(p, `${p}.moved`); fs.symlinkSync(`${p}.moved`, p); }],
        ['is gone', (p: string) => fs.unlinkSync(p)],
    ] as [string, (p: string) => void][]) {
        test(`${k}: a file that ${what} by the time of the yes is not written over`, { skip: what === 'is a link' && !canLink }, async () => {
            files(k);
            fs.linkSync(target(k), path.join(path.dirname(target(k)), 'other-name')); // so that it asks
            answer = 1;
            meanwhile = () => change(target(k));
            assert.match((await start(k)).error, /changed while you were being asked\. Nothing was written/);
            if (what === 'has other content') assert.equal(fs.readFileSync(target(k), 'utf8'), 'someone else’s work');
            if (what === 'is a link') intact(`${target(k)}.moved`);
            if (what === 'is gone') assert.ok(!fs.existsSync(target(k)));
            clean();
        });
    }
}

test('a cancel right after the yes leaves the old file whole', async () => {
    files('upload');
    how.noRename = true;
    answer = 1;
    meanwhile = () => { how.onLstat = () => handlers['sftp-cancel-transfer'](ev, { transferId: id }); };
    assert.ok((await start('upload')).cancelled);
    intact(r); clean();
});

test('an AI edit says so when the connection is lost during the checks', { timeout: 20_000 }, async () => {
    files('upload');
    how.dropAtStat = true;
    const { writeRemoteText } = require('../services/sftp');
    await assert.rejects(Promise.race([writeRemoteText(id, r, 'new'), wait(8000).then(() => { throw new Error('no answer'); })]), /Connection lost\. The old file was not changed/);
    intact(r);
});

test('closing the tab waits for a save that is running', async () => {
    files('upload');
    how.slow = true;
    const { writeRemoteText } = require('../services/sftp');
    const text = 'x'.repeat(12_000_000); // longer than the wait for cancelled transfers
    const job = writeRemoteText(id, r, text);
    await wait(60);
    await handlers['sftp-disconnect'](ev, { id });
    await job;
    assert.equal(fs.readFileSync(r, 'utf8'), text);
    clean();
});

test('a save from "Edit remote" whose question nobody answers says so, and the next save asks again', async () => {
    files('upload');
    fs.linkSync(r, path.posix.join(REMOTE, 'other-name'));
    const res = await handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' });
    assert.ok(res.success, res.error);
    const save = (text: string) => new Promise<any>((done) => { saved = (p) => p.status !== 'syncing' && done(p); fs.writeFileSync(opened, text); });
    meanwhile = () => { throw new Error('closed'); }; // the dialog went away without an answer
    const p = await save('edited');
    assert.equal(p.status, 'error');
    assert.match(p.error, /Nobody answered.*The old file was not changed/);
    intact(r);
    meanwhile = () => {};
    answer = 1;
    assert.equal((await save('edited again')).status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'edited again');
});

test('download: on Windows a file that is busy for a moment is tried again', async () => {
    files('download');
    const rename = fs.promises.rename, platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    let refusals = 2;
    (fs.promises as any).rename = async (a: string, b: string) => {
        if (refusals-- > 0) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
        return rename(a, b);
    };
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
        const res = await start('download');
        assert.ok(res.success, res.error);
        complete(l);
        fs.writeFileSync(l, OLD);
        refusals = 1000;
        assert.match((await start('download')).error, /open in another program.*The old file was not changed/);
    } finally {
        Object.defineProperty(process, 'platform', platform);
        fs.promises.rename = rename;
    }
    intact(l); clean();
});

test('upload: a server that sends no permissions is not taken for a read-only file', async () => {
    files('upload');
    how.omit = ['mode'];
    fs.chmodSync(r, 0o600);
    assert.ok((await start('upload')).kept);
    assert.match(asked[0].detail, /doesn’t show enough about the file/);
    intact(r);
    answer = 1;
    if (!canLink) return;
    // Also through a link, which looks like a file there
    const link = path.posix.join(REMOTE, 'link.conf');
    fs.symlinkSync(r, link);
    const res = await start('upload', { remotePath: link });
    assert.ok(res.success, res.error);
    complete(r); clean();
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    modeIs(r, 0o600, 'a private file stays private');
});

test('upload: a file the server won’t swap is asked about on the next try', async () => {
    files('upload');
    how.mounted = true;
    assert.match((await start('upload')).error, /refused to put the new file in place.*The old file was not changed/);
    intact(r); clean();
    answer = 1;
    assert.ok((await start('upload')).success);
    assert.match(asked[0].detail, /refused to put a new file in the place/);
    complete(r); clean();
});

test('one "no" counts for the rest of its batch, not for the next one', async () => {
    files('upload');
    how.noRename = true;
    const batch = { id: 'b1', size: 2 };
    assert.ok((await start('upload', { batch })).kept);
    assert.match(asked[0].detail, /the other files of this transfer/);
    assert.ok((await start('upload', { batch })).kept);
    assert.equal(asked.length, 1);
    await start('upload', { batch: { id: 'b2', size: 2 } });
    assert.equal(asked.length, 2);
    intact(r);
});

test('the question shows a name with line breaks on one line, and long ones shortened', { skip: WINDOWS }, async () => {
    const odd = path.posix.join(REMOTE, `a\n\n${'b'.repeat(200)}.conf`);
    files('upload', false);
    fs.writeFileSync(odd, OLD);
    fs.linkSync(odd, path.posix.join(REMOTE, 'other-name'));
    assert.ok((await start('upload', { remotePath: odd })).kept);
    assert.ok(!asked[0].message.includes('\n') && asked[0].message.length < 130, asked[0].message);
    assert.match(asked[0].message, /\.conf without a safety copy\?$/);
});

/** What an agent's replaceFile sees of the old file. */
const oldFile = {
    realpath: (p: string, cb: any) => cb(undefined, p),
    lstat: (_p: string, cb: any) => cb(undefined, { mode: 0o100640, size: 3, mtime: 1, uid: 1000, gid: 1000 }),
};

test('an agent’s file whose group can’t be kept is not opened to another group', async () => {
    const { replaceFile } = require('../services/agents/changeHelpers');
    const modes: number[] = [];
    let mayKeepGroup = false;
    const s = {
        ...oldFile,
        open: (_p: string, _f: string, _a: any, cb: any) => cb(undefined, Buffer.from('h')),
        write: (...a: any[]) => a[5](),
        close: (_h: any, cb: any) => cb(),
        chown: (_p: string, uid: number, _g: number, cb: any) => cb(uid === 1000 && mayKeepGroup ? undefined : Object.assign(new Error('Permission denied'), { code: 3 })),
        chmod: (_p: string, m: number, cb: any) => { modes.push(m); cb(); },
        ext_openssh_rename: (...a: any[]) => a[2](),
    };
    const keep = { mode: 0o664, uid: 0, gid: 42 };
    await replaceFile(s, '/srv/a', Buffer.from('new'), { ...keep, mode: 0o640 });
    await replaceFile(s, '/srv/a', Buffer.from('new'), keep);
    mayKeepGroup = true;
    await replaceFile(s, '/srv/a', Buffer.from('new'), { ...keep, mode: 0o640 });
    assert.deepEqual(modes, [0o600, 0o644, 0o640]);
});

test('an agent’s file that can’t be closed properly is not put in place', async () => {
    const { replaceFile } = require('../services/agents/changeHelpers');
    const did: string[] = [];
    const s = {
        ...oldFile,
        open: (_p: string, _f: string, _a: any, cb: any) => cb(undefined, Buffer.from('h')),
        write: (...a: any[]) => a[5](),
        close: (_h: any, cb: any) => cb(Object.assign(new Error('Failure'), { code: 4 })),
        unlink: (_p: string, cb: any) => { did.push('unlink'); cb(); },
        chmod: (...a: any[]) => a[2](),
        rename: (...a: any[]) => { did.push('rename'); a[2](); },
        ext_openssh_rename: (...a: any[]) => { did.push('rename'); a[2](); },
    };
    await assert.rejects(replaceFile(s, '/srv/a', Buffer.from('new'), { mode: 0o644 }));
    assert.deepEqual(did, ['unlink']);
});

/* ---------- one rule for every route ---------- */

const { writeRemoteText } = require('../services/sftp');
const { spawnSync } = require('child_process');
const KEEP = 'KEEP';
const put = (p: string, text: string, mode = 0o600) => { fs.writeFileSync(p, text); fs.chmodSync(p, mode); };
/** The routes by which a person's file reaches the server. Each answers whether it was written, and what was said. */
const ROUTES: Record<string, (p: string) => Promise<{ ok: boolean; error?: string }>> = {
    upload: async (p) => { put(l, 'NEW'); const x = await start('upload', { remotePath: p }); return { ok: x.success, error: x.error }; },
    'AI edit': (p) => writeRemoteText(id, p, 'NEW').then(() => ({ ok: true }), (e: any) => ({ ok: false, error: e.message })),
    'Edit remote': async (p) => {
        overChanged = true; // on purpose, below
        // Opened while it was still a readable file; what is there now is what counts
        const real = fs.lstatSync(p), hold = `${p}.hold`;
        fs.renameSync(p, hold);
        put(p, 'opened');
        const was = how;
        how = {};
        const open = await handlers['sftp-open-remote'](ev, { id, remotePath: p, fileName: path.basename(p) });
        assert.ok(open.success, open.error);
        how = was;
        fs.unlinkSync(p);
        fs.renameSync(hold, p);
        assert.equal(fs.lstatSync(p).ino, real.ino);
        const x = await new Promise<any>((done) => { saved = (y) => y.status !== 'syncing' && done(y); fs.writeFileSync(opened, 'NEW'); });
        return { ok: x.status === 'synced', error: x.error };
    },
};
/** An agent's tools, up to the window and the connection. */
async function agentTool(name: string, p: string, during: () => void = () => {}) {
    const raw = await new Promise<any>((res, rej) => {
        const c = new (require('ssh2').Client)();
        c.on('error', rej).on('ready', () => c.sftp((e: any, s: any) => (e ? rej(e) : res({ c, s })))).connect({ host: '127.0.0.1', port: (server.address() as any).port, username: 'x', password: 'x' });
    });
    const toolkit = require('../services/agents/toolkit'), pool = require('../services/agents/pool');
    const was = { approve: toolkit.approve, stopped: toolkit.stopped, sftp: pool.sftp };
    const windows: any[] = [];
    toolkit.approve = async (_c: any, q: any) => { windows.push(q); during(); };
    toolkit.stopped = () => false;
    pool.sftp = async () => raw.s;
    try {
        const tools = [...require('../services/agents/transferTools').TRANSFER_TOOLS, ...require('../services/agents/fileTools').FILE_TOOLS];
        const ctx = { agent: { id: 'a', name: 'Bot', grants: {} }, host: { id: 'h', label: 'h', username: 'u', address: 'x' }, signal: new AbortController().signal, secrets: new (require('../services/ai/redact').SecretSet)() };
        put(l, 'NEW');
        const args = name === 'upload' ? { host: 'h', local_path: l, remote_path: p } : { host: 'h', path: p, content: 'NEW' };
        return await tools.find((t: any) => t.name === name).run(args, ctx).then(() => ({ ok: true, windows }), (e: any) => ({ ok: false, error: e.message as string, windows }));
    } finally {
        Object.assign(toolkit, { approve: was.approve, stopped: was.stopped });
        pool.sftp = was.sftp;
        raw.c.end();
    }
}

const LEFT_OUT: Behaviour['omit'][] = [];
for (let n = 0; n < 32; n++) LEFT_OUT.push((['mode', 'type', 'bits', 'size', 'time'] as const).filter((_x, i) => n & (1 << i)));

for (const route of [...Object.keys(ROUTES), 'agent upload', 'agent write_file']) {
    test(`${route}: whatever the server leaves out, folders and links stay, private files stay private, and nothing unsure is replaced without a yes`, { timeout: 180_000 }, async () => {
        let tries = 0; // each its own name: "Edit remote" keeps watching the ones before
        const agent = route.startsWith('agent ') ? route.slice(6) : '';
        // "Edit remote" waits half a second for each save: the sets that differ
        const sets = route === 'Edit remote' ? LEFT_OUT.filter((o) => o!.length < 2) : LEFT_OUT;
        for (const omit of sets) for (const realpath of [undefined, 'repeats', 'fails'] as const) for (const followsLinks of [false, true]) {
            if (route === 'Edit remote' && (followsLinks || (realpath && omit!.length))) continue;
            if (agent && realpath) continue; // agents refuse paths there before this rule: see files.ts
            for (const what of ['private', 'folder', ...(canLink ? ['link'] : [])]) for (const yes of agent ? [1] : [0, 1]) {
                // A server that hides links is only in the way for a link. Agents get the file it leads to from their own checks
                const sure = !omit!.some((o) => o !== 'time') && realpath !== 'fails' && !(what === 'link' && !agent && (followsLinks || realpath));
                const label = JSON.stringify({ omit, realpath, followsLinks, what, yes });
                const d = newFolder(), p = path.posix.join(d, `x${++tries}`), real = path.posix.join(d, 'real');
                if (what === 'private') put(p, 'OLD');
                if (what === 'folder') { fs.mkdirSync(p); put(path.join(p, 'inside'), KEEP); }
                if (what === 'link') { put(real, 'OLD'); fs.symlinkSync(real, p); }
                how = { omit, realpath, followsLinks };
                asked = []; answer = yes;
                const res: any = agent ? await agentTool(agent, p) : await ROUTES[route](p);
                how = {};
                assert.deepEqual(fs.readdirSync(d).sort(), what === 'link' ? ['real', path.basename(p)] : [path.basename(p)], `${label}: nothing hidden is left`);
                if (what === 'folder') {
                    assert.ok(!res.ok, `${label}: a folder can’t be written`);
                    assert.equal(fs.readFileSync(path.join(p, 'inside'), 'utf8'), KEEP, label);
                    continue;
                }
                if (what === 'link') assert.ok(fs.lstatSync(p).isSymbolicLink(), `${label}: the link stays`);
                const file = what === 'link' ? real : p;
                modeIs(file, 0o600, label);
                const text = fs.readFileSync(file, 'utf8');
                assert.equal(text, res.ok ? 'NEW' : 'OLD', `${label}: ${res.error}`);
                if (res.ok && !sure && !agent) assert.equal(asked.length, 1, `${label}: asked first`);
                if (!agent && !yes && !sure) assert.ok(!res.ok, `${label}: a no keeps the old file`);
                if (agent && !sure) assert.ok(!res.ok, `${label}: nobody to ask, so refused`);
                if (sure) {
                    assert.ok(res.ok, `${label}: ${res.error}`);
                    assert.equal(asked.length, 0, `${label}: no needless question`);
                }
                if (!agent && yes && what === 'private') assert.ok(res.ok, `${label}: a yes writes: ${res.error}`);
            }
        }
    });
}

for (const [what, change, after] of [
    ['made private', (p: string) => fs.chmodSync(p, 0o600), (p: string) => { modeIs(p, 0o600); assert.equal(fs.readFileSync(p, 'utf8'), 'OLD'); }],
    ['saved by someone else', (p: string) => fs.writeFileSync(p, 'someone else’s work'), (p: string) => assert.equal(fs.readFileSync(p, 'utf8'), 'someone else’s work')],
    ['replaced by a folder', (p: string) => { fs.renameSync(p, path.join(ROOT, 'gone')); fs.mkdirSync(p); put(path.join(p, 'inside'), KEEP); }, (p: string) => assert.equal(fs.readFileSync(path.join(p, 'inside'), 'utf8'), KEEP)],
    ['deleted', (p: string) => fs.unlinkSync(p), (p: string) => assert.ok(!fs.existsSync(p))],
    ['replaced by a link', (p: string) => { fs.unlinkSync(p); put(`${p}.other`, KEEP); fs.symlinkSync(`${p}.other`, p); }, (p: string) => { assert.ok(fs.lstatSync(p).isSymbolicLink()); assert.equal(fs.readFileSync(p, 'utf8'), KEEP); }],
] as [string, (p: string) => void, (p: string) => void][]) {
    const skip = (what === 'replaced by a link' && !canLink) || (what === 'made private' && WINDOWS);
    for (const replacing of [true, false]) test(`upload: a file ${what} while the new one arrives is left as it is (${replacing ? 'with' : 'without'} a replacing rename)`, { skip }, async () => {
        files('upload');
        put(r, 'OLD', 0o644);
        let done = false;
        how = { noReplacingRename: !replacing, onWrite: () => { if (!done) { done = true; change(r); } } };
        const res = await start('upload');
        assert.ok(!res.success);
        assert.match(res.error, /^site\.conf changed during the transfer, so it was not replaced\.$/);
        after(r); clean();
    });
    test(`download: a file ${what} while the new one arrives is left as it is`, { skip }, async () => {
        files('download');
        put(l, 'OLD', 0o644);
        how.slow = true;
        const started = new Promise<void>((res) => (moving = res));
        const job = start('download');
        await started;
        change(l);
        assert.match((await job).error, /^site\.conf changed during the transfer, so it was not replaced\.$/);
        after(l); clean();
    });
    for (const tool of ['upload', 'write_file']) for (const when of ['while the person is asked', 'while the new one is written']) test(`agent ${tool}: a file ${what} ${when} is left as it is`, { skip }, async () => {
        files('upload');
        put(r, 'OLD', 0o644);
        let done = false;
        const once = () => { if (!done) { done = true; change(r); } };
        if (when.endsWith('written')) how = { onWrite: once };
        const res = await agentTool(tool, r, when.endsWith('asked') ? once : undefined);
        assert.ok(!res.ok && done);
        assert.match(res.error!, /changed (in the meantime|while the person was being asked)|not a regular file|Failure/);
        after(r); clean();
    });
}

test('upload: a folder that appears just before the swap is not moved away', async () => {
    files('upload');
    let done = false;
    how = { noReplacingRename: true, onRename: (_a, b) => { if (b === r && !done) { done = true; fs.unlinkSync(r); fs.mkdirSync(r); put(path.join(r, 'inside'), KEEP); } } };
    assert.match((await start('upload')).error, /changed during the transfer/);
    assert.equal(fs.readFileSync(path.join(r, 'inside'), 'utf8'), KEEP);
    clean();
});

test('an agent is refused, not shown a "new file", when the server won’t describe what is there', async () => {
    for (const tool of ['upload', 'write_file']) {
        files('upload');
        put(r, 'OLD');
        how = { refuseLstat: true };
        const res = await agentTool(tool, r);
        assert.ok(!res.ok);
        assert.match(res.error!, /Permission denied/);
        assert.equal(res.windows.length, 0);
        assert.equal(fs.readFileSync(r, 'utf8'), 'OLD');
        modeIs(r, 0o600);
    }
});

test('upload: a server that says only "Failure" for a missing name still takes new files', async () => {
    files('upload', false);
    how = { vagueErrors: true };
    const res = await start('upload', { replace: false });
    assert.ok(res.success, res.error);
    complete(r);
    assert.equal(asked.length, 0);
});

test('upload: where no new name can be made, as in /proc, it asks and writes straight over', async () => {
    files('upload');
    how = { kernelFolder: true };
    answer = 1;
    const res = await start('upload');
    assert.ok(res.success, res.error);
    assert.equal(asked.length, 1);
    complete(r);
});

test('upload: a link whose name differs from its file only in capitals needs no question', { skip: !canLink || process.platform !== 'linux' }, async () => {
    const d = newFolder();
    put(path.join(d, 'readme'), 'OLD');
    fs.symlinkSync('readme', path.join(d, 'README'));
    asked = [];
    how = {};
    const res = await ROUTES.upload(path.join(d, 'README'));
    assert.ok(res.ok, res.error);
    assert.equal(asked.length, 0);
    assert.ok(fs.lstatSync(path.join(d, 'README')).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(d, 'readme'), 'utf8'), 'NEW');
});

const MTU = '/sys/class/net/lo/mtu';
test('download: a file in /sys, which is shorter than it says', { skip: !fs.existsSync(MTU) }, async () => {
    files('download', false);
    const res = await start('download', { remotePath: MTU });
    assert.ok(res.success, res.error);
    assert.equal(fs.readFileSync(l, 'utf8'), fs.readFileSync(MTU, 'utf8'));
});

const acl = (...a: string[]) => spawnSync(a[0], a.slice(1), { encoding: 'utf8' });
test('download: a file with an access list is asked about, and keeps it', { skip: process.platform !== 'linux' || acl('getfacl', '--version').status !== 0 }, async (t) => {
    files('download');
    put(l, 'OLD');
    if (acl('setfacl', '-m', 'u:1234:r', l).status !== 0) return t.skip('no access lists here');
    const before = acl('getfacl', '-cn', l).stdout;
    answer = 0;
    assert.ok((await start('download')).kept);
    assert.equal(fs.readFileSync(l, 'utf8'), 'OLD');
    answer = 1;
    assert.ok((await start('download')).success);
    assert.equal(asked.length, 2);
    assert.equal(acl('getfacl', '-cn', l).stdout, before);
});

/* ---------- a disconnect ends its own connection only ---------- */

const reconnect = () => handlers['sftp-connect'](ev, { id, config: { host: '127.0.0.1', port: (server.address() as any).port, username: 'x', password: 'x' }, options: {} });
/** A save that stays under way until `go`. */
function slowSave() {
    const at = path.posix.join(REMOTE, 'saved.conf');
    put(at, OLD);
    let go!: () => void, under!: () => void;
    const gate = new Promise<void>((res) => (go = res)), begun = new Promise<void>((res) => (under = res));
    how.onWrite = (n) => { if (n === 1 && !held) { held = true; under(); return gate; } };
    let held = false;
    return { at, go, begun, job: writeRemoteText(id, at, 'SAVED') as Promise<void> };
}

test('Disconnect twice during a slow save, then Connect: the new connection and its upload are left alone', { timeout: 30_000 }, async () => {
    files('upload');
    const save = slowSave();
    await save.begun;
    const first = handlers['sftp-disconnect'](ev, { id });
    await wait(1000);
    const second = handlers['sftp-disconnect'](ev, { id });
    await first;
    const again = await reconnect();
    assert.ok(again.success && !again.reattached, JSON.stringify(again));
    fs.linkSync(r, path.posix.join(REMOTE, 'other-name')); // so that it asks, and writes straight over
    answer = 1;
    const { onWrite } = how;
    how.onWrite = async (n) => { await onWrite?.(n); await wait(20); };
    const job = start('upload', { transferId: 'after' });
    await second;
    save.go();
    await save.job;
    const res = await job;
    assert.ok(res.success, res.error);
    complete(r);
    assert.equal(fs.readFileSync(save.at, 'utf8'), 'SAVED');
    const list = await handlers['sftp-list-remote'](ev, { id, path: REMOTE });
    assert.ok(list.success, list.error);
    clean();
});

test('Connect while a disconnect waits: a new connection, without the answer given on the old one', { timeout: 30_000 }, async () => {
    files('upload');
    how.noRename = true;
    answer = 2;
    assert.ok((await start('upload')).success);
    assert.equal(asked.length, 1);
    const save = slowSave();
    await save.begun;
    const off = handlers['sftp-disconnect'](ev, { id });
    await wait(50);
    const again = await reconnect();
    assert.ok(again.success && !again.reattached, JSON.stringify(again));
    answer = 0;
    assert.ok((await start('upload')).kept, 'asks again');
    save.go();
    await off;
    await save.job;
    assert.equal(fs.readFileSync(save.at, 'utf8'), 'SAVED');
    assert.ok((await handlers['sftp-list-remote'](ev, { id, path: REMOTE })).success);
});

/* Closing a tab, Disconnect and quitting end "Edit remote": the question before, and the message after. */
const about = (ids?: string[]) => handlers['sftp-open-files']({}, { ids });
const lost = () => asked.filter((q) => /was not uploaded/.test(q.message));
const until = async (done: () => any) => { for (let i = 0; i < 160 && !done(); i++) await wait(25); };

test('before closing: files opened with "Edit remote" are named, and nothing is said without any', async () => {
    files('upload');
    await unlock();
    assert.equal(await about([id]), '');
    await edit();
    assert.equal(await about([id]), 'You opened site.conf with “Edit remote”. If it is still open in an editor, what you save there afterwards stays on this computer and doesn’t reach the server.');
    assert.equal(await about(['another tab', `${id}0`]), '');
    assert.equal(await about(), await about([id]), 'the same for quitting');
    const open = async (n: string) => { fs.writeFileSync(`${REMOTE}/${n}`, OLD); assert.ok((await handlers['sftp-open-remote'](ev, { id, remotePath: `${REMOTE}/${n}`, fileName: n })).success); };
    await open('b.conf');
    assert.match(await about([id]), /^You opened site\.conf and b\.conf with .* If they are still open/);
    for (const n of ['c.conf', 'd.conf', 'e.conf']) await open(n);
    assert.match(await about([id]), /^You opened site\.conf, b\.conf, c\.conf and 2 more with/);
    await lock();
    assert.match(await about(), /^You opened 5 files with/, 'no names while locked');
    await unlock();
    await handlers['sftp-disconnect'](ev, { id });
    assert.equal(await about(), '', 'asked once: not again when ShellLeap quits');
    assert.equal(asked.length, 0);
});

test('the question answered with "stay connected" changes nothing: saves still arrive', async () => {
    files('upload');
    await unlock();
    await edit();
    assert.ok(await about([id]));
    assert.equal((await saveCopy('still connected'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'still connected');
    assert.doesNotMatch(await about([id]), /not uploaded yet/);
    assert.equal(asked.length, 0);
});

test('a save after the tab was closed is told once, with the file and the copy, and never sent', async () => {
    files('upload');
    await unlock();
    await edit();
    await handlers['sftp-disconnect'](ev, { id });
    await wait(700);
    assert.equal(asked.length, 0, 'nothing was saved: nothing is said');
    await saveQuietly('after closing');
    await until(() => lost().length);
    assert.equal(lost()[0]?.message, 'Your save of site.conf was not uploaded');
    assert.ok(lost()[0].detail.includes(opened));
    await saveQuietly('and once more');
    assert.equal(asked.length, 1);
    assert.ok((await reconnect()).success);
    await saveQuietly('after connecting again');
    assert.equal(asked.length, 1);
    intact(r);
    assert.equal(fs.readFileSync(opened, 'utf8'), 'after connecting again');
});

test('a save in the moment before Disconnect is told, not lost in silence', async () => {
    files('upload');
    await unlock();
    await edit();
    fs.writeFileSync(opened, 'saved just before');
    assert.match(await about([id]), /It has edits that are not uploaded yet/);
    await handlers['sftp-disconnect'](ev, { id });
    await until(() => lost().length);
    await wait(700);
    assert.equal(lost().length, 1);
    intact(r);
});

test('a save during an upload that Disconnect waits for is told; the first one arrives', async () => {
    files('upload');
    await unlock();
    await edit();
    let go = () => {}, begun = () => {};
    const under = new Promise<void>((done) => { begun = done; }), hold = new Promise<void>((done) => { go = done; });
    how.onWrite = (n) => { if (n === 1) { begun(); return hold; } };
    fs.writeFileSync(opened, 'first');
    await under;
    fs.writeFileSync(opened, 'second, meanwhile');
    await wait(600);
    const ending = handlers['sftp-disconnect'](ev, { id });
    go();
    await ending;
    await until(() => lost().length);
    assert.equal(lost().length, 1);
    assert.equal(fs.readFileSync(r, 'utf8'), 'first');
});

test('after a lost connection the tab still counts, and closing it tells about the save that failed', async () => {
    files('upload');
    await unlock();
    await edit();
    conns.at(-1).end();
    await wait(300);
    assert.equal((await saveCopy('edited while away'))?.status, 'error');
    assert.equal(asked.length, 0, 'a lost connection by itself brings no message box');
    assert.match(await about([id]), /not uploaded yet/);
    await handlers['sftp-disconnect'](ev, { id });
    await until(() => lost().length);
    assert.equal(lost().length, 1);
    intact(r);
});

test('locked after Disconnect: a save is told only after the unlock, and nothing is sent', async () => {
    files('upload');
    await unlock();
    await edit();
    await handlers['sftp-disconnect'](ev, { id });
    await lock();
    await saveQuietly('saved while locked');
    assert.equal(asked.length, 0, 'no file name on the unlock screen');
    await unlock();
    await until(() => lost().length);
    assert.equal(asked.length, 1);
    assert.ok((await reconnect()).success);
    await wait(700);
    intact(r);
});

test('a save that waits since the lock is told when its tab is closed, and the older message goes away', async () => {
    files('upload');
    await unlock();
    await edit();
    await lock();
    await saveQuietly('saved while locked');
    let closed = false;
    meanwhile = (q) => { if (/not uploaded yet/.test(q.message)) return new Promise<void>((done) => q.signal.addEventListener('abort', () => { closed = true; done(); })); };
    await unlock();
    await until(() => notices().length);
    await handlers['sftp-disconnect'](ev, { id });
    await until(() => lost().length);
    assert.ok(closed);
    assert.equal(lost().length, 1);
    intact(r);
});

test('one file open in two tabs: closing one tells about its own saves only, the other still sends', async () => {
    files('upload');
    await unlock();
    await edit();
    const mine = opened, two = `${id}-two`;
    assert.ok((await handlers['sftp-connect'](ev, { id: two, config: { host: '127.0.0.1', port: (server.address() as any).port, username: 'x', password: 'x' }, options: {} })).success);
    assert.ok((await handlers['sftp-open-remote'](ev, { id: two, remotePath: r, fileName: 'site.conf' })).success);
    const copy = opened;
    assert.match(await about(), /^You opened site\.conf with .* If it is/, 'one name, said once');
    await handlers['sftp-disconnect'](ev, { id: two });
    assert.equal(await about([two]), '');
    assert.ok(await about([id]));
    fs.writeFileSync(copy, 'from the closed tab');
    await until(() => lost().length);
    assert.ok(lost()[0].detail.includes(copy));
    intact(r);
    opened = mine;
    assert.equal((await saveCopy('from the open tab'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'from the open tab');
    assert.equal(asked.length, 1);
});

test('a file opened again after Disconnect sends its saves again', async () => {
    files('upload');
    await unlock();
    await edit();
    await handlers['sftp-disconnect'](ev, { id });
    assert.ok((await reconnect()).success);
    await edit();
    assert.ok(await about([id]));
    assert.equal((await saveCopy('sent again'))?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'sent again');
    assert.equal(asked.length, 0);
});

/* Servers give times in whole seconds, so a change can leave size and time as they were. */
const alsoIn = async (tab: string) => {
    assert.ok((await handlers['sftp-connect'](ev, { id: tab, config: { host: '127.0.0.1', port: (server.address() as any).port, username: 'x', password: 'x' }, options: {} })).success);
    assert.ok((await handlers['sftp-open-remote'](ev, { id: tab, remotePath: r, fileName: 'site.conf' })).success);
    return opened;
};
const replaceAsked = () => asked.filter((q) => /with your version/.test(q.message));

for (const [what, size] of [['a small file', 20], ['a file too large to compare', 1024 * 1024 + 9]] as const) {
    test(`three tabs save ${what} at once, with the same size and time on the server: one arrives, the others ask`, async () => {
        how.time = 1_700_000_000;
        fs.writeFileSync(r, 'O'.repeat(size));
        await edit();
        const copies = [opened, await alsoIn(`${id}-b`), await alsoIn(`${id}-c`)];
        const told = listen();
        copies.forEach((c, i) => fs.writeFileSync(c, String(i).repeat(size)));
        await settled(told, 3);
        assert.deepEqual(told.map((p) => p.status).sort(), ['error', 'error', 'synced']);
        assert.equal(replaceAsked().length, 2);
        const arrived = copies.filter((c) => fs.readFileSync(c).equals(fs.readFileSync(r)));
        assert.equal(arrived.length, 1);
        copies.forEach((c, i) => assert.equal(fs.readFileSync(c, 'utf8'), String(i).repeat(size), 'every copy is kept'));
        // The tab whose save arrived goes on without a question
        opened = arrived[0];
        assert.equal((await saveCopy('X'.repeat(size)))?.status, 'synced');
        assert.equal(replaceAsked().length, 2);
        for (const t of ['b', 'c']) await handlers['sftp-disconnect'](ev, { id: `${id}-${t}` });
    });
}

test('a change by someone else that keeps size and time is asked about, also after a save from here and during the question', async () => {
    how.time = 1_700_000_000;
    fs.writeFileSync(r, 'server 1');
    await edit();
    assert.equal((await saveCopy('mine   1'))?.status, 'synced');
    fs.writeFileSync(r, 'theirs 1');
    assert.equal((await saveCopy('mine   2'))?.status, 'error');
    assert.equal(fs.readFileSync(r, 'utf8'), 'theirs 1');
    // A yes is only for what was there then
    answer = 1;
    let questions = 0;
    meanwhile = () => { if (++questions === 1) fs.writeFileSync(r, 'theirs 2'); else answer = 0; };
    assert.equal((await saveCopy('mine   3'))?.status, 'error');
    assert.equal(questions, 2);
    assert.equal(fs.readFileSync(r, 'utf8'), 'theirs 2');
});

test('no question when nothing can be lost: the file has the same contents, whatever its time says', async () => {
    files('upload');
    await edit();
    fs.utimesSync(r, 1000, 1000); // touched, not changed
    assert.equal((await saveCopy('one'))?.status, 'synced');
    fs.writeFileSync(r, 'the same'); // someone else saved exactly this
    assert.equal((await saveCopy('the same'))?.status, 'synced');
    assert.equal(asked.length, 0);
    assert.equal(fs.readFileSync(r, 'utf8'), 'the same');
});

test('a large file is not read again before a save', async () => {
    fs.writeFileSync(r, 'O'.repeat(3 * 1024 * 1024));
    await edit();
    let reads = 0;
    how.onRead = () => { reads++; };
    assert.equal((await saveCopy('N'.repeat(3 * 1024 * 1024)))?.status, 'synced');
    assert.equal(reads, 0);
    assert.equal(asked.length, 0);
});

test('a file that can’t be read for the comparison is asked about', async () => {
    files('upload');
    await edit();
    how.refuseRead = true;
    assert.equal((await saveCopy('mine'))?.status, 'error');
    assert.equal(replaceAsked().length, 1);
    intact(r);
});

for (const [what, stop] of [['the connection breaks', () => conns.at(-1).end()], ['Disconnect comes', () => handlers['sftp-disconnect'](ev, { id })], ['ShellLeap is locked', () => lock()]] as const) {
    test(`nothing is sent when ${what} during the comparison, and it is told`, async () => {
        files('upload');
        await unlock();
        await edit();
        let reached = () => {}, go = () => {};
        const reading = new Promise<void>((done) => { reached = done; }), hold = new Promise<void>((done) => { go = done; });
        how.onRead = () => { reached(); return hold; };
        const told = listen();
        fs.writeFileSync(opened, 'mine');
        await reading;
        const stopping = stop();
        await wait(300);
        go();
        await stopping;
        how = {};
        if (what.startsWith('ShellLeap')) { await wait(300); assert.equal(asked.length, 0); await unlock(); }
        const word = () => told.some((p) => p.status === 'error') || asked.some((q) => /not uploaded/.test(q.message));
        await until(word);
        assert.ok(word());
        await wait(700);
        intact(r);
        assert.equal(fs.readFileSync(opened, 'utf8'), 'mine');
        assert.equal(replaceAsked().length, 0);
    });
}

test('a save in the moment between the download and the watch is not lost in silence', async () => {
    files('upload');
    await edit();
    const { renameSync } = fs, told = listen();
    fs.renameSync = (from, to) => { renameSync(from, to); if (String(to) === opened) fs.writeFileSync(opened, 'saved at that moment'); };
    // Opened again while the first editor is still open
    try { await handlers['sftp-disconnect'](ev, { id }); assert.ok((await reconnect()).success); await edit(); } finally { fs.renameSync = renameSync; }
    assert.equal((await settled(told))[0]?.status, 'synced');
    assert.equal(fs.readFileSync(r, 'utf8'), 'saved at that moment');
});

const heldUp = () => {
    let go = () => {}, reached = () => {};
    const hold = new Promise<void>((done) => { go = done; }), at = new Promise<void>((done) => { reached = done; });
    return { go: () => go(), reached: () => reached(), hold, at };
};

test('only small files are read again before a save: at 100 KB a change is noticed, at 200 KB no time is spent', async () => {
    how.time = 1_700_000_000;
    fs.writeFileSync(r, 'O'.repeat(100_000));
    await edit();
    fs.writeFileSync(r, 'T'.repeat(100_000));
    assert.equal((await saveCopy('M'.repeat(100_000)))?.status, 'error');
    assert.equal(replaceAsked().length, 1);
    const large = `${REMOTE}/large.conf`;
    fs.writeFileSync(large, 'O'.repeat(200_000));
    assert.ok((await handlers['sftp-open-remote'](ev, { id, remotePath: large, fileName: 'large.conf' })).success);
    let reads = 0;
    how.onRead = () => { reads++; };
    assert.equal((await saveCopy('M'.repeat(200_000)))?.status, 'synced');
    assert.equal(reads, 0);
});

test('a file that grows too large to compare between the look at its size and the read is asked about', async () => {
    how.time = 1_700_000_000;
    files('upload');
    await edit();
    how.onRead = () => { how.onRead = undefined; fs.writeFileSync(r, 'T'.repeat(1024 * 1024 + 50)); };
    assert.equal((await saveCopy('mine'))?.status, 'error');
    assert.equal(replaceAsked().length, 1);
    assert.equal(fs.statSync(r).size, 1024 * 1024 + 50);
});

test('a comparison that gets no answer ends in a question', { timeout: 40_000 }, async () => {
    files('upload');
    await edit();
    how.onRead = () => new Promise(() => {});
    const told = listen();
    fs.writeFileSync(opened, 'mine');
    for (let i = 0; i < 180 && !told.length; i++) await wait(100);
    assert.equal(told[0]?.status, 'error');
    assert.equal(replaceAsked().length, 1);
    intact(r);
    // Closing the connection ends the read with an error, which must not reach the person as a crash
    conns.at(-1).end();
    await wait(500);
});

for (const [what, size] of [['small', 20], ['large', 1024 * 1024 + 9]] as const) for (const name of ['another spelling', 'a link']) {
    test(`a ${what} file open in two tabs, in one under ${name}: saves at the same moment don't replace each other in silence`, async () => {
        how.time = 1_700_000_000;
        fs.writeFileSync(r, 'O'.repeat(size));
        await edit();
        const first = opened, other = name === 'a link' ? `${REMOTE}/enabled.conf` : `${REMOTE}/./site.conf`;
        if (name === 'a link') fs.symlinkSync(r, other);
        await alsoIn(`${id}-b`);
        assert.ok((await handlers['sftp-open-remote'](ev, { id: `${id}-b`, remotePath: other, fileName: 'site.conf' })).success);
        assert.notEqual(first, opened);
        const told = listen();
        fs.writeFileSync(first, '1'.repeat(size));
        fs.writeFileSync(opened, '2'.repeat(size));
        await settled(told, 2);
        await handlers['sftp-disconnect'](ev, { id: `${id}-b` });
        assert.deepEqual(told.map((p) => p.status).sort(), ['error', 'synced']);
        assert.equal(replaceAsked().length, 1);
    });
}

test('a tab closed while a file is being opened and another save still runs: nothing is opened that would never be sent', { timeout: 30_000 }, async () => {
    files('upload');
    await unlock();
    const save = slowSave();
    await save.begun;
    const read = heldUp();
    how.onRead = () => { read.reached(); return read.hold; };
    const opening = handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' });
    await read.at;
    const ending = handlers['sftp-disconnect'](ev, { id });
    await wait(100);
    read.go();
    const { success, error } = await opening;
    save.go();
    await ending;
    assert.equal(success, false);
    assert.match(error, /connection/i);
});

for (const when of ['before it is opened again', 'after it is opened again', 'before it is opened again, and then ShellLeap is locked']) {
    test(`saved while a save from before Disconnect still runs, ${when}: sent or told, never both or neither`, { timeout: 40_000 }, async () => {
        files('upload');
        await unlock();
        await edit();
        const write = heldUp();
        how.onWrite = () => { write.reached(); return write.hold; };
        fs.writeFileSync(opened, 'first');
        await write.at;
        await handlers['sftp-disconnect'](ev, { id });
        const early = when.startsWith('before');
        if (early) { fs.writeFileSync(opened, 'second'); await wait(700); }
        assert.ok((await reconnect()).success);
        await edit();
        if (!early) { fs.writeFileSync(opened, 'second'); await wait(700); }
        if (when.endsWith('locked')) await lock();
        write.go();
        await wait(1500);
        if (when.endsWith('locked')) { await unlock(); await wait(700); }
        const sent = fs.readFileSync(r, 'utf8') === 'second', told = asked.filter((q) => /not uploaded/.test(`${q.title} ${q.message}`)).length;
        assert.equal(fs.readFileSync(opened, 'utf8'), 'second');
        assert.ok(sent ? !told : told === 1, `sent ${sent}, told ${told}`);
        if (!when.endsWith('locked')) assert.ok(sent);
    });
}

/** Windows on the screen, as the real dialog behaves: open until answered or closed by its signal. */
const onScreen = () => {
    const open = new Set<any>(), ok = new Map<any, () => void>();
    meanwhile = (q) => new Promise<void>((done) => {
        const close = () => { open.delete(q); done(); };
        open.add(q);
        ok.set(q, close);
        if (q.signal?.aborted) close();
        q.signal?.addEventListener('abort', close);
    });
    return { open, texts: () => [...open].map((q) => `${q.title} ${q.message} ${q.detail}`), ok: () => { for (const q of [...open]) ok.get(q)!(); } };
};

test('a lock takes "was not uploaded" off the screen, and every such message comes after the unlock until it was read', { timeout: 30_000 }, async () => {
    files('upload');
    await unlock();
    await edit();
    const first = opened;
    fs.writeFileSync(`${REMOTE}/b.conf`, OLD);
    assert.ok((await handlers['sftp-open-remote'](ev, { id, remotePath: `${REMOTE}/b.conf`, fileName: 'b.conf' })).success);
    const second = opened;
    await handlers['sftp-disconnect'](ev, { id });
    const box = onScreen();
    fs.writeFileSync(first, 'x1');
    fs.writeFileSync(second, 'x2');
    await until(() => box.open.size);
    await wait(700);
    for (let k = 0; k < 2; k++) { // locked twice before anything is read
        await lock();
        await wait(300);
        assert.deepEqual(box.texts(), []);
        const before = asked.length;
        await wait(300);
        assert.equal(asked.length, before, 'nothing new while locked');
        await unlock();
        await until(() => box.open.size);
        assert.match(box.texts().join(), /was not uploaded/);
    }
    asked = [];
    const read = new Set<string>();
    for (let k = 0; k < 6; k++) { for (const t of box.texts()) read.add(/(site|b)\.conf/.exec(t)![0]); box.ok(); await wait(150); }
    assert.deepEqual([...read].sort(), ['b.conf', 'site.conf']);
    // Read: not said again
    asked = [];
    await lock();
    await unlock();
    await wait(500);
    assert.equal(lost().length, 0);
});

for (const [what, ended] of [['changed on the server', false], ['changed on the server', true], ['without a safety copy', false]] as const) {
    test(`a lock closes the question "${what}"${ended ? ' of a tab that was disconnected during a slow save' : ''}; the save is told after the unlock`, { timeout: 30_000 }, async () => {
        files('upload');
        await unlock();
        await edit();
        const save = ended ? slowSave() : null;
        await save?.begun;
        if (what.startsWith('changed')) fs.writeFileSync(r, 'theirs');
        else fs.linkSync(r, path.posix.join(REMOTE, 'other-name'));
        const before = fs.readFileSync(r, 'utf8'), box = onScreen();
        fs.writeFileSync(opened, 'mine');
        await until(() => box.texts().some((t) => /site\.conf/.test(t)));
        const ending = ended ? handlers['sftp-disconnect'](ev, { id }) : null;
        await wait(200);
        await lock();
        await wait(300);
        assert.deepEqual(box.texts().filter((t) => /site\.conf|remote/.test(t)), []);
        save?.go();
        await ending;
        await unlock();
        await until(() => box.texts().some((t) => /not uploaded/.test(t)));
        assert.match(box.texts().join(), /not uploaded/);
        box.ok();
        assert.equal(fs.readFileSync(r, 'utf8'), before);
        assert.equal(fs.readFileSync(opened, 'utf8'), 'mine');
    });
}

test('a lock closes the question about edits that were not uploaded, and nothing is lost', { timeout: 30_000 }, async () => {
    files('upload');
    await unlock();
    await edit();
    await handlers['sftp-disconnect'](ev, { id });
    fs.writeFileSync(opened, 'mine');
    await until(() => lost().length);
    assert.ok((await reconnect()).success);
    const box = onScreen(), opening = handlers['sftp-open-remote'](ev, { id, remotePath: r, fileName: 'site.conf' });
    await until(() => box.open.size);
    assert.match(box.texts()[0], /site\.conf/);
    await lock();
    await wait(200);
    assert.deepEqual(box.texts(), []);
    assert.equal((await opening).success, false);
    assert.equal(fs.readFileSync(opened, 'utf8'), 'mine');
    await unlock();
});

test('a save that outlived Disconnect asks nothing over the unlock screen, and is told after the unlock', { timeout: 30_000 }, async () => {
    files('upload');
    await unlock();
    await edit();
    const checks = heldUp(), box = onScreen();
    let once = false;
    how = { otherOwner: 12345, noChown: true, onLstat: (p) => { if (p === r && !once) { once = true; checks.reached(); return checks.hold; } } };
    fs.writeFileSync(opened, 'mine');
    await checks.at;
    await handlers['sftp-disconnect'](ev, { id });
    await lock();
    checks.go();
    await wait(1500);
    assert.deepEqual(box.texts(), []);
    await unlock();
    await until(() => box.open.size);
    assert.match(box.texts()[0] ?? '', /site\.conf was not uploaded/);
    box.ok();
    assert.equal(fs.readFileSync(opened, 'utf8'), 'mine');
    assert.equal(fs.readFileSync(r, 'utf8'), OLD);
});

for (const again of [false, true])
    test(`a save that stands still after Disconnect is given up${again ? ', also when the file was opened again' : ''}: the next one is sent or told`, { timeout: 40_000 }, async () => {
        files('upload');
        await unlock();
        await edit();
        const write = heldUp();
        let first = true;
        how.onWrite = () => { if (first) { first = false; write.reached(); return write.hold; } };
        fs.writeFileSync(opened, 'first');
        await write.at;
        // Seconds pass faster: the limit is three minutes
        const real = globalThis.setInterval;
        (globalThis as any).setInterval = (fn: any, ms: number, ...a: any[]) => real(fn, ms === 1000 ? 10 : ms, ...a);
        try {
            await handlers['sftp-disconnect'](ev, { id });
        } finally {
            globalThis.setInterval = real;
        }
        if (again) { assert.ok((await reconnect()).success); await edit(); }
        const box = onScreen();
        fs.writeFileSync(opened, 'second');
        const sent = () => fs.readFileSync(r, 'utf8') === 'second';
        await until(() => sent() || box.texts().some((t) => /not uploaded/.test(t)));
        await until(() => sent() || box.texts().some((t) => /not uploaded/.test(t)));
        const ok = sent() || box.texts().some((t) => /not uploaded/.test(t));
        write.go();
        await wait(300);
        while (box.open.size) { box.ok(); await wait(50); }
        assert.ok(ok, 'neither sent nor told while the old save hangs');
        assert.equal(fs.readFileSync(opened, 'utf8'), 'second');
    });

test('a slow save after Disconnect that still moves is not given up, also not an agent’s edit', { timeout: 60_000 }, async () => {
    files('upload');
    await unlock();
    how.onWrite = () => wait(120); // 40 writes, the limit below is 1.8 s
    const text = 'x'.repeat(40 * 32 * 1024);
    const saving = require('../services/sftp').writeRemoteText(id, r, text);
    await wait(500);
    const real = globalThis.setInterval;
    (globalThis as any).setInterval = (fn: any, ms: number, ...a: any[]) => real(fn, ms === 1000 ? 10 : ms, ...a);
    try {
        await handlers['sftp-disconnect'](ev, { id });
    } finally {
        globalThis.setInterval = real;
    }
    await saving;
    assert.equal(fs.readFileSync(r, 'utf8'), text);
});
