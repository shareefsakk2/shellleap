// Installs a finished ShellLeap package and uses it once, the way a person would.
// The release workflow runs this on Linux, Windows and macOS before anything is published.
//
//   node scripts/start-check.mjs <package> <expected version> <folder for results>
//
// It installs the package, starts the app with an empty profile, creates a vault, opens a
// local terminal, talks to the MCP bridge, quits, starts again and unlocks the vault.
// Any step that fails or takes too long ends the check with exit code 1. Nothing is retried.
//
// The app has no test mode. The check drives the shipped window over Chromium's own
// debugging port, which only opens when the app is started with that switch.
//
// Needs Node 22 or later, and on Linux a display (xvfb-run) and libfuse2 for the AppImage.
// It installs software, so it only runs on a throwaway machine (CI=true).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const [pkgArg, version, outArg] = process.argv.slice(2);
if (!pkgArg || !/^\d+\.\d+\.\d+$/.test(version || '') || !outArg) {
    console.error('usage: start-check.mjs <.deb | .AppImage | .exe | .dmg> 1.2.3 <folder for results>');
    process.exit(2);
}
if (process.env.CI !== 'true') {
    console.error('This installs and starts ShellLeap. Run it on a throwaway machine, with CI=true.');
    process.exit(2);
}
const pkg = path.resolve(pkgArg);
const kind = path.extname(pkg);
const out = path.resolve(outArg);
fs.mkdirSync(out, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slc-'));
const profile = path.join(work, 'profile');
fs.mkdirSync(profile, { mode: 0o700 });
// Keeps the update check off, so a test run isn't counted as a copy in use
fs.writeFileSync(path.join(profile, 'updates.json'), JSON.stringify({ auto: false }));
const phrase = `throwaway ${Math.random().toString(36).slice(2)} phrase`;

const began = Date.now();
const lines = [];
function log(text) {
    const line = `[${((Date.now() - began) / 1000).toFixed(1).padStart(6)}s] ${text}`;
    lines.push(line);
    console.log(line);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const must = (ok, message) => { if (!ok) throw new Error(message); };

/** Runs one step with a time limit. Commands of the install step block, so each has its own limit in run(). */
async function step(name, ms, fn) {
    const from = Date.now();
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`took longer than ${ms / 1000} seconds`)), ms); });
    try {
        const note = await Promise.race([fn(), late]);
        log(`ok    ${name}${note ? `: ${note}` : ''} (${((Date.now() - from) / 1000).toFixed(1)}s)`);
    } catch (e) {
        throw new Error(`${name}: ${e.message}`);
    } finally {
        clearTimeout(timer);
    }
}
/** Waits until fn gives something. The step's own limit ends it when it never does. */
let over = false;
async function until(fn) {
    while (!over) {
        const v = await fn();
        if (v) return v;
        await sleep(200);
    }
    throw new Error('stopped');
}

function run(cmd, args, ms, options = {}) {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', windowsHide: true, ...options });
    const text = `${r.stdout || ''}${r.stderr || ''}`.trim();
    fs.appendFileSync(path.join(out, 'install.log'), `$ ${cmd} ${args.join(' ')}\n${text}\n-> ${r.error ? r.error.message : r.status ?? r.signal}\n\n`);
    if (r.error) throw new Error(`${path.basename(cmd)}: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`${path.basename(cmd)} ended with ${r.status ?? r.signal}: ${text.slice(-600)}`);
    return (r.stdout || '').trim();
}
const asRoot = (cmd, args, ms) => (process.getuid() === 0 ? run(cmd, args, ms) : run('sudo', ['-n', cmd, ...args], ms));
const powershell = (script, ms) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], ms);

/* ------------------------------------------------------------------ */
/* Install: each returns the program to start                          */
/* ------------------------------------------------------------------ */

const installers = {
    '.deb': () => {
        asRoot('apt-get', ['install', '-y', pkg], 240_000);
        const got = run('dpkg-query', ['-W', '-f', '${Version}', 'shell-leap'], 10_000);
        must(got === version, `the installed package says version ${got}, not ${version}`);
        return run('sh', ['-c', 'command -v shell-leap'], 5_000);
    },
    '.AppImage': () => {
        const copy = path.join(work, path.basename(pkg));
        fs.copyFileSync(pkg, copy);
        fs.chmodSync(copy, 0o755);
        return copy;
    },
    '.exe': () => {
        const root = path.join(process.env.LOCALAPPDATA, 'Programs');
        const find = () => (fs.existsSync(root) ? fs.readdirSync(root) : []).map((d) => path.join(root, d, 'ShellLeap.exe')).filter((f) => fs.existsSync(f));
        must(!find().length, 'ShellLeap is already installed here');
        run(pkg, ['/S'], 180_000);
        const [exe] = find();
        must(exe, `the installer ended, but there is no ShellLeap.exe under ${root}`);
        const got = powershell(`(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`, 30_000);
        must(got === version || got === `${version}.0`, `ShellLeap.exe says version ${got}, not ${version}`);
        return exe;
    },
    '.dmg': () => {
        const app = '/Applications/ShellLeap.app';
        must(!fs.existsSync(app), `${app} is already there`);
        const volume = path.join(work, 'volume');
        fs.mkdirSync(volume);
        run('hdiutil', ['attach', pkg, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', volume], 120_000);
        try {
            // ditto keeps links, permissions and signatures, as a drag in Finder does
            run('ditto', [path.join(volume, 'ShellLeap.app'), app], 120_000);
        } finally {
            run('hdiutil', ['detach', volume, '-force'], 60_000);
        }
        const got = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', `${app}/Contents/Info.plist`], 10_000);
        must(got === version, `the app says version ${got}, not ${version}`);
        // A signature that doesn't match is what makes macOS call a download "damaged"
        run('codesign', ['--verify', '--deep', '--strict', app], 60_000);
        // For the record only: the app is not notarized, so Gatekeeper is expected to refuse it
        try { run('spctl', ['-a', '-vv', app], 60_000); } catch (e) { log(`note  ${e.message.replace(/\s+/g, ' ').slice(0, 300)}`); }
        return `${app}/Contents/MacOS/ShellLeap`;
    },
};

/* ------------------------------------------------------------------ */
/* Start the app and talk to its window                                */
/* ------------------------------------------------------------------ */

let app = null;
let ended = null;
let page = null;
let starts = 0;

const freePort = () => new Promise((yes, no) => {
    const s = net.createServer().once('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => yes(port)); });
});

function connect(url) {
    return new Promise((yes, no) => {
        const ws = new WebSocket(url);
        const waiting = new Map();
        let n = 0;
        const send = (method, params = {}) => new Promise((ok, bad) => {
            const id = ++n;
            waiting.set(id, { ok, bad });
            ws.send(JSON.stringify({ id, method, params }));
        });
        ws.onopen = () => yes({ send, close: () => ws.close(), get open() { return ws.readyState === WebSocket.OPEN; } });
        ws.onerror = () => no(new Error('no connection to the window'));
        ws.onclose = () => { for (const w of waiting.values()) w.bad(new Error('the window went away')); waiting.clear(); };
        ws.onmessage = (m) => {
            const d = JSON.parse(m.data);
            if (d.id) {
                const w = waiting.get(d.id);
                waiting.delete(d.id);
                if (d.error) w?.bad(new Error(d.error.message)); else w?.ok(d.result);
            } else if (d.method === 'Runtime.exceptionThrown') {
                const x = d.params.exceptionDetails;
                log(`page  error: ${(x.exception?.description || x.text).slice(0, 400)}`);
            }
        };
    });
}

/** Runs code in the window and gives back its value. */
async function inPage(fn, ...args) {
    const r = await page.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]);
    return r.result.value;
}
/** The same, while the page may be reloading: no answer yet is not an error. */
const peek = async (fn, ...args) => {
    try { return await inPage(fn, ...args); } catch (e) {
        if (!page.open) throw e;
        return null;
    }
};
/** The same calls the window makes to the app. */
const call = (channel, args) => inPage((c, a) => window.electron.invoke(c, a), channel, args);

/** Text a person can see, and clicking what a person would click. */
const heading = (text) => until(() => peek((t) => [...document.querySelectorAll('h1,h2')].some((h) => h.innerText.trim() === t && h.checkVisibility()), text));
const click = (text) => until(() => peek((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === t && x.checkVisibility() && !x.disabled);
    b?.click();
    return !!b;
}, text));
async function fill(index, text) {
    await until(() => peek((i) => { const f = document.querySelectorAll('input[type=password]')[i]; f?.focus(); return !!f && document.activeElement === f; }, index));
    await page.send('Input.insertText', { text });
}

async function start() {
    starts++;
    ended = null;
    const port = await freePort();
    const file = fs.openSync(path.join(out, `app-${starts}.log`), 'w');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    // Only for a local run in a container that can't use Chromium's sandbox. The workflow never sets it.
    const extra = (process.env.START_CHECK_APP_ARGS || '').split(' ').filter(Boolean);
    if (extra.length) log(`note  started with ${extra.join(' ')}, so this run does not prove a normal start`);
    app = spawn(program, [...extra, `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', '--enable-logging=stderr'], {
        env, cwd: work, stdio: ['ignore', file, file], detached: process.platform !== 'win32',
    });
    fs.closeSync(file);
    app.once('error', (e) => { ended = { error: e.message }; });
    app.once('exit', (code, signal) => { ended = { code, signal }; });
    const target = await until(async () => {
        must(!ended, `the app ended by itself: ${JSON.stringify(ended)}`);
        try {
            const list = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2_000) })).json();
            return list.find((t) => t.type === 'page' && t.url.startsWith('app://local'));
        } catch { return null; }
    });
    page = await connect(target.webSocketDebuggerUrl);
    await page.send('Runtime.enable');
}

/** The window is loaded, on screen and shows something. */
async function loaded(title) {
    await heading(title);
    const seen = await until(() => peek(() => document.readyState === 'complete' && document.visibilityState === 'visible' && innerWidth > 400 && innerHeight > 300 && `${innerWidth}x${innerHeight}`));
    return `"${title}", ${seen}`;
}

/** Unlocked: the sidebar is there. The heading differs, because open tabs come back after a restart. */
async function inside() {
    await until(() => peek(() => [...document.querySelectorAll('button,a')].some((b) => b.innerText.trim() === 'Settings' && b.checkVisibility())));
    return 'the sidebar is there';
}

async function screenshots(name) {
    if (page?.open) {
        try {
            const shot = await Promise.race([page.send('Page.captureScreenshot', { format: 'png' }), sleep(10_000)]);
            if (shot) fs.writeFileSync(path.join(out, `${name}-window.png`), Buffer.from(shot.data, 'base64'));
        } catch { /* the window may be gone */ }
    }
    // The whole screen too: a system question in front of the window isn't in the picture above
    const file = path.join(out, `${name}-screen.png`);
    try {
        if (process.platform === 'darwin') run('screencapture', ['-x', file], 15_000);
        else if (process.platform === 'win32') powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file.replace(/'/g, "''")}')`, 30_000);
    } catch { /* best effort */ }
}

/** Ends whatever is left of the app. Only used after a failure. */
function kill() {
    if (!app?.pid || ended) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { timeout: 15_000 });
    else try { process.kill(-app.pid, 'SIGKILL'); } catch { /* already gone */ }
}

async function quit() {
    // The answer may never come back: the window that would give it is closing
    page.send('Runtime.evaluate', { expression: "void window.electron.invoke('window-close')" }).catch(() => {});
    // With a terminal open, ShellLeap asks first
    let asked = false;
    await until(async () => {
        if (!page.open) return true;
        if (asked) return false;
        try {
            asked = await inPage(() => {
                if (![...document.querySelectorAll('h1,h2')].some((h) => h.innerText.trim() === 'Quit ShellLeap?')) return false;
                const b = [...document.querySelectorAll('button')].filter((x) => /^quit$/i.test(x.innerText.trim()) && x.checkVisibility()).pop();
                if (b) setTimeout(() => b.click(), 50);
                return !!b;
            });
        } catch (e) { if (page.open) throw e; }
        return false;
    });
    // On a Mac the app stays open without a window. This asks it to quit, as logging out does.
    if (process.platform === 'darwin') process.kill(app.pid, 'SIGTERM');
    await until(() => ended);
    must(ended.code === 0, `the app did not end cleanly: ${JSON.stringify(ended)}`);
    return asked ? 'asked about the open terminal, then ended with 0' : 'ended with 0';
}

/* ------------------------------------------------------------------ */
/* The parts that depend on native code and on the bridge              */
/* ------------------------------------------------------------------ */

async function localTerminal() {
    // The tab a person opens...
    await click('Local terminal');
    await until(() => peek(() => !!document.querySelector('.xterm-screen')?.checkVisibility()));
    // ...a second shell on the same calls, because the text in a tab is drawn, not readable
    const id = 'start-check';
    const r = await call('pty-connect', { id });
    must(r?.success, `the shell did not start: ${r?.error}`);
    // Type when the prompt is there and quiet, as a person would
    let before = '';
    await until(async () => {
        const now = await call('pty-get-buffer', { id });
        const ready = now && now === before;
        before = now;
        if (!ready) await sleep(1_000);
        return ready;
    });
    // The same line works in PowerShell, bash and zsh, and its answer isn't in what is typed
    await inPage((i) => window.electron.send('pty-input', { id: i, data: 'echo "answer-$((40+2))-here"\r' }), id);
    await until(async () => (await call('pty-get-buffer', { id })).includes('answer-42-here'));
    await call('pty-disconnect', { id });
    // ...and the tab itself, typed into with the keyboard: its command leaves a file behind
    const proof = path.join(work, 'typed-in-the-tab');
    await until(() => peek(() => { const t = document.querySelector('.xterm-helper-textarea'); t?.focus(); return !!t && document.activeElement === t; }));
    await page.send('Input.insertText', { text: `echo typed > "${proof}"` });
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...enter });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
    await until(() => fs.existsSync(proof));
    return `${path.basename(r.shell)} answered, and the tab took typing`;
}

/** Starts the bridge exactly as the copied set-up says and asks it for the servers. */
async function bridge(server) {
    must(server.command === program || path.basename(server.command) === path.basename(fs.realpathSync(program)), `the set-up points at ${server.command}`);
    const p = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, cwd: work, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    try {
        let text = '';
        let errors = '';
        let gone = null;
        p.stdout.setEncoding('utf8').on('data', (d) => { text += d; });
        p.stderr.setEncoding('utf8').on('data', (d) => { errors += d; });
        p.on('error', (e) => { gone = e.message; });
        p.on('exit', (code, signal) => { gone = `ended with ${code ?? signal}`; });
        p.stdin.on('error', () => {});
        const ask = async (id, method, params = {}) => {
            p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
            const answer = await until(() => {
                const line = text.split('\n').slice(0, -1).find((l) => { try { return JSON.parse(l).id === id; } catch { return false; } });
                must(line || !gone, `the bridge ${gone}: ${errors.slice(-400)}`);
                return line;
            });
            const { result, error } = JSON.parse(answer);
            must(result && !result.isError, `${method}: ${error?.message || JSON.stringify(result).slice(0, 300)}`);
            return result;
        };
        await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'start-check', version: '1' } });
        p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
        const { tools } = await ask(2, 'tools/list');
        must(tools.some((t) => t.name === 'list_hosts'), 'list_hosts is not among the tools');
        await ask(3, 'tools/call', { name: 'list_hosts', arguments: {} });
        p.stdin.end();
        return `${tools.length} tools, list_hosts answered`;
    } finally {
        setTimeout(() => p.kill('SIGKILL'), 2_000).unref();
    }
}

/* ------------------------------------------------------------------ */

/**
 * Ubuntu 24.04 and later block Chromium's sandbox for a program that no AppArmor profile allows.
 * An AppImage is such a program. It is started as people start it, without --no-sandbox.
 */
function sandboxBlocked() {
    if (kind !== '.AppImage' || process.env.START_CHECK_APP_ARGS) return false;
    const read = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };
    return read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1' && read('/proc/self/attr/current') === 'unconfined';
}
/** There it must not open a window without the sandbox, but say what to do. */
async function saysWhatToDo() {
    let opened = false;
    start().then(() => { opened = true; }, () => {});
    const said = () => fs.readFileSync(path.join(out, 'app-1.log'), 'utf8').includes('install the .deb package instead');
    await until(() => opened || ended || (fs.existsSync(path.join(out, 'app-1.log')) && said()));
    must(!opened, 'the window opened, although the sandbox is blocked: is it turned off?');
    must(said(), `the app ended without saying what to do: ${JSON.stringify(ended)}`);
    // Where the message is also a window, the app waits until someone closes it
    kill();
    return 'no window, and the message names the .deb package';
}

let program;
let sha256;
let server;
let blocked = false;
async function check() {
    must(installers[kind], `no check for ${kind} files`);
    must(fs.existsSync(pkg), `${pkg} is missing`);
    sha256 = crypto.createHash('sha256').update(fs.readFileSync(pkg)).digest('hex');
    log(`${path.basename(pkg)}, expecting ${version}, on ${os.type()} ${os.release()} ${os.arch()}`);

    await step('install', 400_000, async () => (program = installers[kind]()));
    if (sandboxBlocked()) {
        log('note  this system blocks the sandbox of an AppImage');
        blocked = true;
        await step('message', 60_000, saysWhatToDo);
        return;
    }
    await step('start', 60_000, start);
    await step('main window', 30_000, () => loaded('Create a master password'));
    await step('version', 10_000, async () => {
        const got = await call('get-app-version');
        must(got === version, `the app says ${got}, not ${version}`);
        return got;
    });
    await step('create a vault', 30_000, async () => {
        await fill(0, phrase);
        await fill(1, phrase);
        await click('Create vault');
        await inside();
        must(fs.existsSync(path.join(profile, 'vault.lock')), 'the vault is not in the test profile');
    });
    await step('local terminal', 45_000, localTerminal);
    await step('MCP bridge', 45_000, async () => {
        await call('agents-enable', { on: true, password: phrase });
        const pair = await call('agents-pair', { name: 'Start check', password: phrase, access: {} });
        server = JSON.parse(pair.setup.json).mcpServers.shellleap;
        return bridge(server);
    });
    await screenshots('used');
    await step('quit', 30_000, quit);

    await step('start again', 60_000, start);
    await step('unlock', 45_000, async () => {
        const status = await until(() => peek(() => window.electron.invoke('security-get-status')));
        must(status.isEncrypted, 'the vault is gone');
        // A system keychain may have remembered the phrase. Then lock first, so it is typed here.
        if (status.isUnlocked) {
            await inside();
            await inPage(() => window.electron.invoke('security-lock'));
            await page.send('Page.reload');
        }
        await loaded('Unlock ShellLeap');
        await fill(0, phrase);
        await click('Unlock');
        await inside();
        return status.isUnlocked ? 'was remembered by the system, then locked and typed' : 'typed';
    });
    // The pairing is stored in the vault, so this also shows that it was read back
    await step('MCP bridge after the restart', 45_000, () => bridge(server));
    await step('quit again', 30_000, quit);
}

let code = 0;
const wholeRun = setTimeout(() => { log('FAIL  the whole check took longer than 12 minutes'); fs.writeFileSync(path.join(out, 'check.log'), `${lines.join('\n')}\n`); kill(); process.exit(1); }, 12 * 60_000);
try {
    await check();
    // The publish job only takes files that are in this list. A message is not a working app.
    if (!blocked) fs.writeFileSync(path.join(out, 'passed.sha256'), `${sha256}  ${path.basename(pkg)}\n`);
    log(`PASS  ${path.basename(pkg)}`);
} catch (e) {
    code = 1;
    over = true;
    log(`FAIL  ${e.message}`);
    await screenshots('failure');
    kill();
    for (const f of fs.readdirSync(out).filter((n) => /^app-\d+\.log$/.test(n))) console.log(`--- end of ${f}\n${fs.readFileSync(path.join(out, f), 'utf8').slice(-3_000)}`);
}
clearTimeout(wholeRun);
fs.writeFileSync(path.join(out, 'check.log'), `${lines.join('\n')}\n`);
try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { /* a throwaway machine */ }
process.exit(code);
