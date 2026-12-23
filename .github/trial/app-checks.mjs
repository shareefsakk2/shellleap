// Checks the installed ShellLeap: what it does to a file it replaces, and that it fetches no
// spelling dictionary. Runs after scripts/start-check.mjs, which installs the app.
//
//   node .github/trial/app-checks.mjs <windows | mac>
//
// Downloads go through the packaged app's own code: this calls the same functions the window
// calls, over Chromium's debugging port. Only the person's click on Download is left out.
// The server is sftp-server.cjs, on this machine, with keys made during the run.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { EXPECTED, record } from './results.mjs';

const system = process.argv[2];
// TRIAL_PROGRAM and "all" are for a rehearsal on Linux. The workflow sets neither.
const wanted = system === 'all' ? [...new Set([...EXPECTED.windows.app, ...EXPECTED.mac.app])] : EXPECTED[system].app;
const left = new Set(wanted);
const done = (id, result, reason) => { if (left.delete(id)) record(id, result, reason); };

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slt-'));
const profile = path.join(work, 'profile');
fs.mkdirSync(profile, { mode: 0o700 });
// No update check, so a test run isn't counted as a copy in use
fs.writeFileSync(path.join(profile, 'updates.json'), JSON.stringify({ auto: false }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Gives up after ms, whatever fn is waiting for. */
async function within(ms, what, fn) {
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what} took longer than ${ms / 1000} seconds`)), ms); });
    try { return await Promise.race([fn(), late]); } finally { clearTimeout(timer); }
}
async function until(ms, what, fn) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        const v = await fn();
        if (v) return v;
        await sleep(200);
    }
    throw new Error(`${what} took longer than ${ms / 1000} seconds`);
}

function findProgram() {
    if (process.env.TRIAL_PROGRAM) return process.env.TRIAL_PROGRAM;
    if (system === 'mac') return '/Applications/ShellLeap.app/Contents/MacOS/ShellLeap';
    const root = path.join(process.env.LOCALAPPDATA, 'Programs');
    return (fs.existsSync(root) ? fs.readdirSync(root) : []).map((d) => path.join(root, d, 'ShellLeap.exe')).find((f) => fs.existsSync(f)) ?? '';
}
const program = findProgram();
const asar = system === 'mac' ? path.join(path.dirname(program), '..', 'Resources', 'app.asar') : path.join(path.dirname(program), 'resources', 'app.asar');

/* ------------------------------------------------------------------ */
/* The server                                                          */
/* ------------------------------------------------------------------ */

let server;
let info;
const events = [];
async function startServer() {
    server = spawn(program, [path.join(import.meta.dirname, 'sftp-server.cjs'), asar], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let text = '', errors = '', gone;
    server.on('error', (e) => { gone = e.message; }).on('exit', (code) => { gone ??= `ended with ${code}`; });
    server.stdin.on('error', () => {});
    server.stderr.on('data', (d) => { errors += d; });
    server.stdout.setEncoding('utf8').on('data', (d) => {
        text += d;
        const lines = text.split('\n');
        text = lines.pop();
        for (const l of lines) try { events.push(JSON.parse(l)); } catch { /* not ours */ }
    });
    info = await until(20_000, 'starting the test server', () => {
        if (gone) throw new Error(`the test server ${gone}: ${errors.slice(-300)}`);
        return events.find((e) => e.event === 'ready');
    });
}
const tell = (word) => server.stdin.write(`${word}\n`);

/* ------------------------------------------------------------------ */
/* The app                                                             */
/* ------------------------------------------------------------------ */

let app;
let ended = null;
let page;
let started = 0;

async function startApp() {
    const port = await new Promise((yes, no) => { const s = net.createServer().once('error', no).listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => yes(p)); }); });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const extra = (process.env.START_CHECK_APP_ARGS || '').split(' ').filter(Boolean);
    app = spawn(program, [...extra, `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], { env, cwd: work, stdio: 'ignore', detached: process.platform !== 'win32' });
    app.once('error', (e) => { ended = e.message; }).once('exit', (code, signal) => { ended ??= `ended with ${code ?? signal}`; });
    started = Date.now();
    const target = await until(60_000, 'opening the window', async () => {
        if (ended) throw new Error(`the app ${ended}`);
        try {
            const list = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2_000) })).json();
            return list.find((t) => t.type === 'page' && t.url.startsWith('app://local'));
        } catch { return null; }
    });
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const waiting = new Map();
    let n = 0;
    await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = () => no(new Error('no connection to the window')); });
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        const w = waiting.get(d.id);
        waiting.delete(d.id);
        if (d.error) w?.no(new Error(d.error.message)); else w?.yes(d.result);
    };
    ws.onclose = () => { for (const w of waiting.values()) w.no(new Error('the window went away')); waiting.clear(); };
    page = (method, params = {}) => new Promise((yes, no) => { waiting.set(++n, { yes, no }); ws.send(JSON.stringify({ id: n, method, params })); });
}
async function inPage(fn, ...args) {
    const r = await page('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]);
    return r.result.value;
}
const call = (channel, args) => inPage((c, a) => window.electron.invoke(c, a), channel, args);
/** Clicks a button by its text, as soon as it is there. */
const click = (text) => inPage((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === t && x.checkVisibility() && !x.disabled);
    b?.click();
    return !!b;
}, text).catch(() => false);

async function makeVault() {
    const r = await call('security-set-password', `throwaway ${crypto.randomBytes(9).toString('hex')}`);
    if (!r?.success) throw new Error(`no vault: ${r?.error}`);
    await page('Page.reload');
    await until(30_000, 'loading the window', () => inPage(() => document.readyState === 'complete' && [...document.querySelectorAll('button,a')].some((b) => b.innerText.trim() === 'Settings')).catch(() => false));
}

/* ------------------------------------------------------------------ */
/* Downloads over an existing file                                     */
/* ------------------------------------------------------------------ */

const OLD = 'the only good copy\n'.repeat(500);
let count = 0;

/** A folder with an old file in it, and a connection of its own. */
async function prepare(name = 'site.conf', sub = 'files') {
    const id = `trial-${++count}`;
    const dir = path.join(work, `${count}`, sub);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, OLD);
    tell('serve');
    const connecting = call('sftp-connect', { id, config: { host: '127.0.0.1', port: info.port, username: 'trial', privateKey: info.loginKey }, options: {} });
    let answer;
    connecting.then((r) => { answer = r; }, (e) => { answer = { error: e.message }; });
    await until(40_000, 'connecting to the test server', async () => answer || (await click('Trust and connect'), null));
    if (!answer.success) throw new Error(`no connection to the test server: ${answer.error}`);
    const t = { id, dir, file, transferId: `${id}-t`, answer: null };
    t.download = () => {
        call('sftp-download', { id, remotePath: `/srv/${name}`, localPath: file, transferId: t.transferId, replace: true }).then((r) => { t.answer = r ?? { error: 'no answer' }; }, (e) => { t.answer = { error: e.message }; });
    };
    t.result = () => until(40_000, 'the download (a question may be open)', () => t.answer);
    /** Starts the download and waits until half of the file has come and the rest is held back. */
    t.halfway = async () => {
        const from = events.length;
        tell('hold');
        await sleep(300);
        t.download();
        await until(30_000, 'getting halfway', () => {
            if (t.answer) throw new Error(`the download ended before it was stopped: ${t.answer.error ?? 'success'}`);
            return events.slice(from).some((e) => e.event === 'holding');
        });
        await sleep(1_000); // what has come is on the disk by now
    };
    return t;
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function assertOld(t, when) {
    if (!fs.existsSync(t.file)) throw new Error(`${when}, the old file is GONE`);
    const now = fs.readFileSync(t.file);
    if (!now.equals(Buffer.from(OLD))) throw new Error(`${when}, the old file is DAMAGED: ${now.length} bytes, was ${OLD.length}`);
}
function assertNew(t) {
    if (fs.statSync(t.file).size !== info.size || sha(t.file) !== info.sha256) throw new Error(`the new file is not complete: ${fs.statSync(t.file).size} of ${info.size} bytes, or other content`);
}
function assertTidy(t) {
    const more = fs.readdirSync(t.dir).filter((f) => f !== path.basename(t.file));
    if (more.length) throw new Error(`the file is right, but this was left beside it: ${more.join(', ')}`);
}
async function complete(t) {
    t.download();
    const r = await t.result();
    if (!r.success) throw new Error(`the download failed: ${r.error}`);
    assertNew(t);
    assertTidy(t);
}
async function cancel(t) {
    await t.halfway();
    await call('sftp-cancel-transfer', { transferId: t.transferId });
    const r = await t.result();
    if (r.success) throw new Error('a cancelled download said it succeeded');
    assertOld(t, 'after Cancel');
    assertTidy(t);
}

/** Another program that has the file open. On Windows others may read it, but not write or replace it. */
async function holdOpen(file) {
    const p = process.platform === 'win32'
        ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$f=[IO.File]::Open($env:HOLD_FILE,'Open','Read','Read'); 'held'; [void][Console]::In.ReadLine(); $f.Close()"], { env: { ...process.env, HOLD_FILE: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
        : spawn('sh', ['-c', 'exec 3<"$HOLD_FILE"; echo held; read x'], { env: { ...process.env, HOLD_FILE: file }, stdio: ['pipe', 'pipe', 'ignore'] });
    let text = '';
    p.on('error', () => {});
    p.stdin.on('error', () => {});
    p.stdout.on('data', (d) => { text += d; });
    await until(30_000, 'opening the file in another program', () => text.includes('held'));
    return p;
}

const transfers = {
    'download-complete': async (t) => { await complete(t); return 'the old file was replaced by the complete new one, nothing left beside it'; },
    'download-cancel': async (t) => { await cancel(t); return 'cancelled halfway: the old file is unchanged, nothing left beside it'; },
    'download-drop': async (t) => {
        await t.halfway();
        tell('drop');
        const r = await t.result();
        if (r.success) throw new Error('a download said it succeeded although the connection dropped');
        assertOld(t, 'after the connection dropped');
        assertTidy(t);
        return `connection cut halfway: the old file is unchanged, nothing left beside it. The app said: ${r.error}`;
    },
    'file-in-use': async (t) => {
        const other = await holdOpen(t.file);
        try {
            t.download();
            const r = await t.result();
            if (r.success) { assertNew(t); assertTidy(t); return 'replaced by the complete new file while another program had the old one open'; }
            assertOld(t, 'after a download over a file in use');
            assertTidy(t);
            return `refused: the old file is unchanged, nothing left beside it. The app said: ${r.error}`;
        } finally { other.stdin.end('\n'); }
    },
    'read-only': async (t) => {
        fs.chmodSync(t.file, 0o444);
        t.download();
        const r = await t.result();
        if (r.success) throw new Error('a read-only file was replaced');
        assertOld(t, 'after a download over a read-only file');
        assertTidy(t);
        if (fs.statSync(t.file).mode & 0o200) throw new Error('the file is unchanged, but no longer read-only');
        return `refused: the old file is unchanged and still read-only. The app said: ${r.error}`;
    },
    'path-letters': async (t) => {
        await cancel(t);
        await call('sftp-disconnect', { id: t.id });
        const again = await prepare(path.basename(t.file), path.basename(t.dir));
        await complete(again);
        return 'in a folder and file name with spaces, accents, Cyrillic and Chinese: kept after Cancel, replaced when complete';
    },
    permissions: async (t) => {
        const modes = [0o600, 0o640, 0o755];
        for (const mode of modes) {
            fs.writeFileSync(t.file, OLD);
            fs.chmodSync(t.file, mode);
            t.answer = null;
            await complete(t);
            const now = fs.statSync(t.file).mode & 0o777;
            if (now !== mode) throw new Error(`the file had permissions ${mode.toString(8)}, and has ${now.toString(8)} after it was replaced`);
        }
        return `kept after replacing: ${modes.map((m) => m.toString(8)).join(', ')}`;
    },
};

/* ------------------------------------------------------------------ */
/* No spelling dictionary                                              */
/* ------------------------------------------------------------------ */

const MINUTES = 2;
async function dictionary() {
    // Without a way to the server, a missing file would prove nothing
    let reachable = '';
    try {
        const r = await fetch('https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-1.bdic', { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(15_000) });
        if (r.status >= 400) reachable = `it answered ${r.status}`;
    } catch (e) { reachable = e.cause?.code ?? e.message; }
    while (Date.now() - started < MINUTES * 60_000 && !ended) await sleep(500);
    // Chromium makes the folder even when it downloads nothing, so only a file counts
    const found = [];
    let folder = false;
    const look = (dir, inside) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const here = inside || (e.isDirectory() && /^dictionaries$/i.test(e.name));
            folder ||= here;
            if (e.isDirectory()) try { look(path.join(dir, e.name), here); } catch { /* removed meanwhile */ }
            else if (inside || /\.bdic$/i.test(e.name)) found.push(e.name);
        }
    };
    look(profile, false);
    if (found.length) return done('dictionary', 'FAIL', `a spelling dictionary was downloaded: ${found.join(', ')}`);
    if (ended) return done('dictionary', 'NOT RUN', `the app ${ended} before ${MINUTES} minutes were over`);
    if (reachable) return done('dictionary', 'NOT RUN', `no dictionary is there, but this machine can't reach Google's dictionary server (${reachable}), so that proves nothing`);
    done('dictionary', 'PASS', `no dictionary file after ${Math.round((Date.now() - started) / 1000)} seconds with a fresh data folder${folder ? ' (Chromium made the folder for it, which is empty)' : ''}${process.platform === 'darwin' ? '. A Mac uses its own checker, so older versions pass here too' : ''}`);
}

/* ------------------------------------------------------------------ */

function stop() {
    server?.kill('SIGKILL');
    if (!app?.pid || ended) return;
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore', detached: true }).unref();
    else try { process.kill(-app.pid, 'SIGKILL'); } catch { /* already gone */ }
}
/** Whatever has no result yet did not run, and says so. */
function finish(why) {
    for (const id of [...left]) done(id, 'NOT RUN', why);
    stop();
    setTimeout(() => process.exit(0), 1_500);
}
setTimeout(() => finish('all checks together took longer than 9 minutes'), 9 * 60_000).unref();

try {
    if (!program || !fs.existsSync(program)) throw new Error('ShellLeap is not installed on this machine');
    await startApp();
    const spelling = dictionary().catch((e) => done('dictionary', 'NOT RUN', e.message));
    let ready = '';
    try {
        await within(60_000, 'making a vault', makeVault);
        await startServer();
    } catch (e) { ready = e.message; }
    for (const [id, check] of Object.entries(transfers)) {
        if (!left.has(id)) continue;
        if (ready || ended) { done(id, 'NOT RUN', ready || `the app ${ended}`); continue; }
        let t;
        try { t = await (id === 'path-letters' ? prepare('résumé für später 日本.txt', 'Meine Daten папка 資料') : prepare()); } catch (e) { done(id, 'NOT RUN', e.message); continue; }
        try { done(id, 'PASS', await within(150_000, 'the check', () => check(t))); } catch (e) { done(id, 'FAIL', e.message); }
        tell('serve');
        await within(5_000, 'closing', () => call('sftp-disconnect', { id: t.id })).catch(() => {});
    }
    await spelling;
    finish('no reason known');
} catch (e) {
    finish(e.message);
}
