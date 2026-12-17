import { app, BrowserWindow, ipcMain, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { isNewer, parseVersion, readRelease, Release, RELEASES, validRelease } from './updateCheck';

/**
 * Tells the user when a newer ShellLeap is out. It only looks: it asks GitHub for the
 * latest release, compares versions and offers a download link. It never downloads or
 * runs anything itself.
 *
 * The request carries no identifier and no version number, only a generic User-Agent.
 * It reads latest.json, a file attached to each release. GitHub counts downloads of
 * release files, which is how the project sees roughly how many copies are in use.
 */

const LATEST_FILE = `${RELEASES}/latest/download/latest.json`;
/** For a release that is still uploading its files, or one from before latest.json. */
const API = 'https://api.github.com/repos/shareefsakk2/shellleap/releases/latest';
const FIRST_CHECK_MS = 10_000;
const EVERY_MS = 24 * 60 * 60 * 1000;
/** Automatic checks at most this often, however often the app is restarted. */
const MIN_GAP_MS = 6 * 60 * 60 * 1000;

export type { Release };

export interface UpdateState {
    current: string;
    auto: boolean;
    checking: boolean;
    lastChecked?: number;
    /** Set when the latest release is newer than this copy. */
    available?: Release;
    skipped?: string;
    error?: string;
}

interface Prefs { auto: boolean; skipped?: string; lastChecked?: number; latest?: Release }

const prefsFile = () => path.join(app.getPath('userData'), 'updates.json');

function loadPrefs(): Prefs {
    try {
        const p = JSON.parse(fs.readFileSync(prefsFile(), 'utf8'));
        return {
            auto: p.auto !== false,
            skipped: typeof p.skipped === 'string' ? p.skipped : undefined,
            lastChecked: Number.isFinite(p.lastChecked) ? p.lastChecked : undefined,
            latest: p.latest && validRelease(p.latest) ? p.latest : undefined,
        };
    } catch {
        return { auto: true }; // no saved preferences yet
    }
}

function savePrefs() {
    try {
        fs.writeFileSync(prefsFile(), JSON.stringify(prefs, null, 2), { mode: 0o600 });
    } catch {
        /* best effort: losing this only means asking GitHub again */
    }
}

let prefs: Prefs = { auto: true };
let checking = false;
let error: string | undefined;
let timer: NodeJS.Timeout | undefined;

export function updateState(): UpdateState {
    const current = app.getVersion();
    const latest = prefs.latest;
    return {
        current,
        auto: prefs.auto,
        checking,
        lastChecked: prefs.lastChecked,
        available: latest && isNewer(latest.version, current) ? latest : undefined,
        skipped: prefs.skipped,
        error,
    };
}

function broadcast() {
    const s = updateState();
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('update-state', s);
}

export async function checkForUpdates(): Promise<UpdateState> {
    if (checking) return updateState();
    checking = true;
    error = undefined;
    broadcast();
    try {
        const ask = (url: string) => fetch(url, {
            headers: { accept: 'application/vnd.github+json, application/json', 'user-agent': 'ShellLeap-update-check' },
            signal: AbortSignal.timeout(15_000),
        });
        let res = await ask(LATEST_FILE);
        if (res.status === 404) res = await ask(API);
        if (res.status === 404) {
            prefs.latest = undefined;
        } else if (!res.ok) {
            throw new Error(res.status === 403 || res.status === 429 ? 'GitHub is limiting requests. Try again later.' : `GitHub answered ${res.status}.`);
        } else {
            const text = await res.text();
            if (text.length > 2_000_000) throw new Error('GitHub sent an unexpected answer.');
            const r = readRelease(JSON.parse(text));
            if (r) prefs.latest = r;
        }
        prefs.lastChecked = Date.now();
        savePrefs();
    } catch (e: any) {
        error = e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.cause
            ? "Couldn't reach GitHub."
            : e?.message || "Couldn't check for updates.";
    } finally {
        checking = false;
        broadcast();
    }
    return updateState();
}

/** Bumped on every reschedule, so a check that was already running can't install a stale timer. */
let generation = 0;

function schedule() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const gen = ++generation;
    if (!prefs.auto) return;
    const since = Date.now() - (prefs.lastChecked || 0);
    const wait = since >= MIN_GAP_MS ? FIRST_CHECK_MS : MIN_GAP_MS - since;
    timer = setTimeout(async () => {
        await checkForUpdates();
        // Turned off (or rescheduled) while that check ran: leave it to the newer schedule
        if (gen !== generation || !prefs.auto) return;
        timer = setInterval(() => void checkForUpdates(), EVERY_MS);
    }, wait);
    timer.unref?.();
}

export function setupUpdateHandlers() {
    prefs = loadPrefs();
    ipcMain.handle('update-get-state', () => updateState());
    ipcMain.handle('update-check', () => checkForUpdates());
    ipcMain.handle('update-set-auto', (_e, on: unknown) => {
        prefs.auto = on === true;
        savePrefs();
        schedule();
        broadcast();
        return updateState();
    });
    ipcMain.handle('update-skip', (_e, version: unknown) => {
        const v = String(version || '');
        if (!parseVersion(v)) return updateState();
        prefs.skipped = v;
        savePrefs();
        broadcast();
        return updateState();
    });
    // Opens only the URLs read from GitHub's answer above, never one the page passes in
    ipcMain.handle('update-download', (_e, what: unknown) => {
        const a = updateState().available;
        if (!a) return false;
        void shell.openExternal(what === 'notes' || !a.downloadUrl ? a.pageUrl : a.downloadUrl);
        return true;
    });
    schedule();
}
