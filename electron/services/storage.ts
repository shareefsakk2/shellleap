import { ipcMain, app, safeStorage, powerMonitor, BrowserWindow } from 'electron';
import { createHash, randomUUID } from 'crypto';
import path from 'path';
import fs from 'fs';
import { encryptionService, EncryptedData } from './encryption';

const DATA_DIR = app.getPath('userData');
const VAULT_KEY_PATH = path.join(DATA_DIR, 'vault.key');
const VAULT_LOCK_PATH = path.join(DATA_DIR, 'vault.lock');
/** Present while ShellLeap was locked on purpose: the next start asks for the password instead of using the keychain. */
const LOCKED_FLAG_PATH = path.join(DATA_DIR, 'vault.locked');

let masterPassword = '';
/** Stores whose file exists but could not be read or decrypted: writes to them are refused. */
const unreadable = new Set<string>();
/** Main-only stores whose last read failed: what was made of it is not what is saved, and must not replace it. */
const failed = new Set<string>();
/** Of those, the ones that were not replaced for that reason (takeKept). */
const kept = new Set<string>();
/** What could not be read and is not told yet, and all that was, so each is told once until the next start. */
let damaged: string[] = [];
const toldDamaged = new Set<string>();
/**
 * After a lock the old page runs for a few more milliseconds and may still save something. This
 * encrypts it without the password. It ends when the new page reads, and after a few seconds.
 */
let late: { seal: (text: string) => EncryptedData; from: Origin } | null = null;
const LATE_MS = 10_000;
const SECRET_KEYS = /host|identit/i;
/** Stores only the main process may read or write: AI keys, agent tokens, the audit log. */
const PRIVATE_KEYS = /^((ai|agent|audit)[-_]|updates$)/i; // updates: main-only, see services/updates.ts
/** Store names the window may use: a plain name, no folders, never a main-only store. */
const windowKey = (key: unknown) => typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(key) && !PRIVATE_KEYS.test(key);
const lockListeners = new Set<() => void>();
const unlockListeners = new Set<() => void>();
const decryptedCache = new Map<string, { mtime: number; value: any; from: string }>();
const storeFile = (key: string) => path.join(DATA_DIR, `${path.basename(key)}.json`);
const isEncrypted = (v: any): v is EncryptedData =>
    !!v && typeof v === 'object' && typeof v.iv === 'string' && typeof v.tag === 'string' && typeof v.data === 'string' && typeof v.salt === 'string';

/**
 * The store a file was written for, kept inside the encrypted part: a file that is copied over
 * another store's file is refused. Files from before 1.2.7 have no name and are accepted.
 */
const NAME = '_store';
/** For servers and logins that once came from an unencrypted file: the mark it got then (see Origin). */
const FROM = '_from';
function seal(key: string, value: any, from = '', encrypt = (text: string) => encryptionService.encrypt(text, masterPassword)): string {
    const named = value && typeof value === 'object' && !Array.isArray(value) ? { ...value, [NAME]: key, [FROM]: from || undefined } : value;
    return JSON.stringify(encrypt(JSON.stringify(named)));
}
function unseal(key: string, parsed: EncryptedData): { value: any; from: string } {
    const value = JSON.parse(encryptionService.decrypt(parsed, masterPassword));
    let from = '';
    if (value && typeof value === 'object' && NAME in value) {
        if (value[NAME] !== key) throw new Error('the file belongs to another store');
        from = String(value[FROM] ?? '');
        delete value[NAME];
        delete value[FROM];
    }
    return { value, from };
}

/** Stores the main process reads that an old version can have left unencrypted (0.1 before its vault was open; snippets without a vault). */
const CARRIED = ['host-storage', 'identity-storage', 'snippet-storage'];
/** Of these, the ones that decide what an agent reaches: which server, which login, Production. */
const GUIDES_AGENTS = ['host-storage', 'identity-storage'];
/** Marks given to unencrypted content that is not encrypted yet, so the window and carryOver use the same one. */
const marks = new Map<string, string>();
/** A new mark for each time: once one is on disk it is not given again (endMarks), so the same content put back later is a new origin too. */
function markOf(key: string, text: string): string {
    if (!GUIDES_AGENTS.includes(key)) return '';
    const id = key + createHash('sha256').update(text).digest('hex');
    if (!marks.has(id)) marks.set(id, randomUUID());
    return marks.get(id)!;
}
const endMarks = (key: string) => [...marks.keys()].filter((id) => id.startsWith(key)).forEach((id) => marks.delete(id));
/** The mark of what the window holds, so it stays with it when the window saves, whatever is on disk by then. */
const windowFrom = new Map<string, string>();

/**
 * Where the servers and logins come from, by store. Access that was given is kept with this, and
 * counts only for the same origin: servers that came unencrypted later get none of it, also
 * when the file with the access could not be read, or wasn't there, at that moment.
 */
export type Origin = Record<string, string>;
/** The origin now. A store that can't be read now keeps what is known: agents can't use it then either. */
export function originNow(known: Origin = {}): Origin {
    return Object.fromEntries(GUIDES_AGENTS.map((key) => [key, (readStore(key) !== null ? decryptedCache.get(key)?.from : undefined) ?? known?.[key] ?? '']));
}
export const sameOrigin = (a: Origin = {}, b: Origin = {}) => GUIDES_AGENTS.every((key) => (a?.[key] ?? '') === (b?.[key] ?? ''));

let refused: { key: string; file: string }[] = [];
/** Refused, and could not be set aside: told once, though it is found at every read. */
const stuck = new Set<string>();
let replaced = false;
/** The origin the person was last told about: the same servers are not told again until the next start. */
let toldFor = '';
let onFound = () => {};
/** A saved file is there and can't be read. It stays as it is; the person is told once. */
function cannotRead(key: string) {
    if (toldDamaged.has(key)) return;
    toldDamaged.add(key);
    damaged.push(key);
    onFound();
}
/** Whether the settings were not saved because their file could not be read: why, for the person. */
export function takeKept(key: string): string {
    return kept.delete(key) ? `ShellLeap can’t read its saved settings now, so it did not change them: ${storeFile(key)}. Try again. If this stays, restart ShellLeap.` : '';
}
/** Whether the last read of a main-only store failed. */
export const readFailed = (key: string) => failed.has(key);
/** Called when there is something new to tell (refusedSettings.ts). */
export function onUnencrypted(fn: () => void) {
    onFound = fn;
}
/** Servers or logins came from an unencrypted file, and agents or AI were set up. */
export function serversReplaced() {
    const origin = JSON.stringify(originNow());
    if (origin === toldFor) return;
    toldFor = origin;
    replaced = true;
    onFound();
}
/** What was not used, or no longer counts, once, to tell the person. */
export function takeFound() {
    const out = { refused, replaced, damaged };
    refused = [];
    damaged = [];
    replaced = false;
    return out;
}

/** Keep a main-only file that isn't ours under another name. It can't be used under any name. */
function refuse(key: string) {
    let file = path.basename(storeFile(key));
    try {
        const other = `${key}.refused-${Date.now()}.json`;
        fs.renameSync(storeFile(key), path.join(DATA_DIR, other));
        file = other;
        stuck.delete(key);
    } catch (e) {
        if (stuck.has(key)) return;
        stuck.add(key);
        console.error(`[Storage] Could not set ${key} aside:`, (e as Error)?.message);
    }
    console.error(`[Storage] ${key} is not encrypted and was not used.`);
    refused.push({ key, file });
    onFound();
}

/** Encrypt a file that an old version left unencrypted. Until then only the window uses it. */
function carryOver(key: string) {
    try {
        const text = fs.readFileSync(storeFile(key), 'utf-8');
        const parsed = JSON.parse(text);
        if (isEncrypted(parsed)) return;
        replace(key, seal(key, parsed, markOf(key, text)));
        endMarks(key);
        if (GUIDES_AGENTS.includes(key) && !(neverSaved('agent-registry') && neverSaved('ai-config'))) serversReplaced();
    } catch (e: any) {
        if (e?.code !== 'ENOENT') console.error(`[Storage] Could not encrypt ${key}:`, e?.message);
    }
}

/**
 * At each unlock: encrypt what an old version left unencrypted, and remove the unfinished copy of
 * a save that was cut off. Up to 1.2.6 that copy could be unencrypted, and it is never read.
 */
function encryptLeftovers() {
    CARRIED.forEach(carryOver);
    for (const key of [...CARRIED, 'session-storage']) {
        if (neverSaved(key)) continue;
        try {
            fs.rmSync(storeFile(key) + '.tmp', { force: true });
        } catch (e) {
            console.error(`[Storage] Could not remove an unfinished copy of ${key}:`, (e as Error)?.message);
        }
    }
}

/** The old file goes only once the new one is really on the disk: there is no other copy to return to after a power failure. */
function replace(key: string, content: string) {
    replaceFile(storeFile(key), content);
    decryptedCache.delete(key);
}
function replaceFile(filePath: string, content: string) {
    const tmp = filePath + '.tmp';
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
        fs.writeFileSync(fd, content);
        flush(fd);
    } finally {
        fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
}

/**
 * On Linux without a keyring, safeStorage falls back to a fixed built-in key ("basic_text"),
 * which is not real protection. The master password is then not remembered on disk.
 */
function keychainUsable() {
    if (!safeStorage.isEncryptionAvailable()) return false;
    try {
        const backend = safeStorage.getSelectedStorageBackend?.();
        return backend !== 'basic_text';
    } catch {
        return true; // backend unknown: trust isEncryptionAvailable() above
    }
}

function remember(password: string) {
    if (!keychainUsable()) {
        console.warn('[Security] No system keychain: the master password will be asked at each start.');
        return;
    }
    try {
        fs.writeFileSync(VAULT_KEY_PATH, safeStorage.encryptString(password), { mode: 0o600 });
    } catch (e) {
        // A convenience only: the right password must open the vault without it
        console.error('[Security] Could not remember the master password:', (e as Error)?.message);
    }
}

/** Save the file that checks the master password: whole or not at all, since a damaged one opens for nobody. */
function saveValidation(validation: unknown) {
    if (fs.lstatSync(VAULT_LOCK_PATH, { throwIfNoEntry: false })?.isSymbolicLink()) {
        // A link: write where it points. That fails while the place is away; a rename would put a new vault over the link
        fs.writeFileSync(VAULT_LOCK_PATH, JSON.stringify(validation), { mode: 0o600 });
        return;
    }
    replaceFile(VAULT_LOCK_PATH, JSON.stringify(validation));
}

function initVault() {
    try {
        // Locked before the last quit: the master password is asked for, never auto-unlocked
        if (!fs.existsSync(LOCKED_FLAG_PATH) && fs.existsSync(VAULT_KEY_PATH)) {
            if (safeStorage.isEncryptionAvailable()) {
                const remembered = safeStorage.decryptString(fs.readFileSync(VAULT_KEY_PATH));
                // Only trust the remembered password if it still opens the vault
                const validation = fs.existsSync(VAULT_LOCK_PATH) ? JSON.parse(fs.readFileSync(VAULT_LOCK_PATH, 'utf-8')) : null;
                if (validation && encryptionService.validatePassword(validation, remembered)) {
                    masterPassword = remembered;
                } else {
                    console.warn('[Security] Remembered password does not open the vault; asking instead.');
                }
            } else {
                console.warn('[Security] System keychain (safeStorage) not available on this environment.');
            }
        }
    } catch (e) {
        console.error('[Security] Failed to auto-unlock vault:', e);
    }
}

/** Whether the vault is unlocked in this process. */
export function isVaultUnlocked() {
    return masterPassword !== '';
}

/** Called when the vault is locked (agent access stops). */
export function onVaultLock(fn: () => void) {
    lockListeners.add(fn);
    return () => lockListeners.delete(fn);
}

/**
 * A main-process part that must act on a store the window saves, before it is written.
 * Hosts hold the settings that limit agents and AI: work they no longer allow stops first,
 * so it also stops when the save fails.
 */
interface StoreWatch {
    before: (value: any) => void;
    after: (saved: boolean) => void;
}
const storeWatchers = new Map<string, StoreWatch>();
export function watchStore(key: string, w: StoreWatch) {
    storeWatchers.set(key, w);
}

export function onVaultUnlock(fn: () => void) {
    unlockListeners.add(fn);
    return () => unlockListeners.delete(fn);
}

/** Wrong master passwords in a row. After three, each try waits longer (up to a minute). */
let misses = 0;
let waitUntil = 0;
export function passwordWaitMs(): number {
    return Math.max(0, waitUntil - Date.now());
}
function counted(ok: boolean): boolean {
    if (ok) misses = 0;
    else if (++misses >= 3) waitUntil = Date.now() + Math.min(60_000, 2_000 * 2 ** (misses - 3));
    return ok;
}

export function verifyMasterPassword(password: string): boolean {
    if (!fs.existsSync(VAULT_LOCK_PATH)) return false;
    if (passwordWaitMs() > 0) return false; // too many wrong tries: refuse without checking
    try {
        const validation = JSON.parse(fs.readFileSync(VAULT_LOCK_PATH, 'utf-8'));
        return counted(encryptionService.validatePassword(validation, password));
    } catch (e) {
        console.error('[Security] Could not read the vault check file:', (e as Error)?.message);
        return false;
    }
}

export function lockVault() {
    if (!masterPassword) return;
    try {
        const now = GUIDES_AGENTS.every((key) => windowFrom.has(key)) ? {} : originNow();
        const mine = { seal: encryptionService.sealer(masterPassword), from: Object.fromEntries(GUIDES_AGENTS.map((key) => [key, windowFrom.get(key) ?? now[key]])) };
        late = mine;
        setTimeout(() => late === mine && (late = null), LATE_MS).unref();
    } catch (e) {
        console.error('[Security] A change made during the lock can’t be saved:', (e as Error)?.message);
    }
    masterPassword = '';
    // Stay locked across a restart too: otherwise reopening the app would unlock it from the keychain
    try { fs.writeFileSync(LOCKED_FLAG_PATH, '', { mode: 0o600 }); } catch (e) { console.error('[Security] lock flag:', e); }
    decryptedCache.clear();
    lockListeners.forEach((fn) => { try { fn(); } catch (e) { console.error('[Security] lock listener:', e); } });
}

/**
 * Read a store in the main process (hosts and keychain for agents, the AI settings).
 * Returns null when locked, missing or not encrypted. Cached by file time, since decrypting is slow.
 */
export function readStore(key: string): any {
    if (!masterPassword) return null;
    const filePath = storeFile(key);
    let mtime: number;
    try {
        mtime = fs.statSync(filePath).mtimeMs;
    } catch (e: any) {
        if (e?.code === 'ENOENT' && neverSaved(key)) failed.delete(key); // no store saved yet
        else if (PRIVATE_KEYS.test(key)) {
            failed.add(key);
            cannotRead(key);
        }
        return null;
    }
    const hit = decryptedCache.get(key);
    if (hit && hit.mtime === mtime) {
        failed.delete(key);
        return hit.value;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (!isEncrypted(parsed)) {
            if (PRIVATE_KEYS.test(key)) {
                refuse(key);
                if (neverSaved(key)) failed.delete(key);
                else failed.add(key);
            }
            return null;
        }
        const { value, from } = unseal(key, parsed);
        decryptedCache.set(key, { mtime, value, from });
        failed.delete(key);
        return value;
    } catch (e: any) {
        console.error(`[Storage] Cannot read ${key} in main:`, e.message);
        if (PRIVATE_KEYS.test(key)) {
            failed.add(key);
            cannotRead(key);
        }
        return null;
    }
}

/** Write a main-only store. Always encrypted; refused while locked, and while the saved one can't be read. */
export function writePrivateStore(key: string, value: any): boolean {
    if (!masterPassword || !PRIVATE_KEYS.test(key) || path.basename(key) !== key) return false;
    const before = failed.has(key); // the value may come from that read: read again, but save only the next time
    readStore(key);
    if (before || failed.has(key)) {
        kept.add(key);
        return false;
    }
    try {
        replace(key, seal(key, value));
        return true;
    } catch (e: any) {
        console.error(`[Storage] Failed to write ${key}:`, e.message);
        return false;
    }
}

/** Text for a file of the main process that is not a store (accessNote.ts). Null while locked. */
export function sealText(text: string): string | null {
    return masterPassword ? JSON.stringify(encryptionService.encrypt(text, masterPassword)) : null;
}

/** The text again. Throws when it is damaged, was edited, or belongs to another vault. */
export function openText(sealed: string): string {
    const parsed = JSON.parse(sealed);
    if (!isEncrypted(parsed)) throw new Error('not encrypted');
    return encryptionService.decrypt(parsed, masterPassword);
}

/** Whether a store was never saved. Not the same as one that can't be read now. */
export function neverSaved(key: string): boolean {
    try {
        return !fs.lstatSync(storeFile(key), { throwIfNoEntry: false });
    } catch {
        return false;
    }
}

/** Wait until what was written is really on the disk. Some network folders can't be asked; that is no failure. */
export function flush(fd: number) {
    try {
        fs.fsyncSync(fd);
    } catch (e: any) {
        if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(e?.code)) throw e;
    }
}

/** Wait until a store that was just saved is really on the disk. False: can't tell. */
export function flushStore(key: string): boolean {
    const sync = (p: string, flags: string) => {
        const fd = fs.openSync(p, flags);
        try {
            flush(fd);
        } finally {
            fs.closeSync(fd);
        }
    };
    try {
        sync(storeFile(key), 'r+');
    } catch (e) {
        console.error(`[Storage] Could not flush ${key}:`, (e as Error)?.message);
        return false;
    }
    try {
        sync(DATA_DIR, 'r'); // the new name, too
    } catch {
        /* Windows can't, and doesn't need it */
    }
    return true;
}

/** For the audit log: a key derived once, so each line doesn't pay for PBKDF2. */
export function deriveVaultKey(salt: Buffer): Buffer | null {
    if (!masterPassword) return null;
    return encryptionService.deriveKey(masterPassword, salt);
}

/** Whether there is a vault: from then on nothing is written unencrypted. Can't tell counts as yes. */
function vaultExists() {
    try {
        return !!fs.lstatSync(VAULT_LOCK_PATH, { throwIfNoEntry: false });
    } catch {
        return true;
    }
}

function clearLockedFlag() {
    try { fs.rmSync(LOCKED_FLAG_PATH, { force: true }); } catch { /* best effort: a stale flag only means asking for the password */ }
}

/**
 * Automatic lock. The window sends its settings on start and whenever they change:
 * lock after this many minutes with no keyboard or mouse use anywhere on the computer,
 * and lock when the computer locks its screen or goes to sleep.
 */
const autoLock = { idleMinutes: 0, onSystemLock: false };
/** Last time a session printed output or a transfer moved data: a busy session counts as use. */
let lastSessionActivity = 0;
export function noteSessionActivity() {
    lastSessionActivity = Date.now();
}
const IDLE_CHOICES = [0, 5, 15, 30, 60];

/** Lock and tell every window, which reloads to the unlock screen. */
function lockNow() {
    if (!masterPassword) return;
    lockVault();
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('security-locked');
}

function watchAutoLock() {
    setInterval(() => {
        if (autoLock.idleMinutes <= 0) return;
        const limit = autoLock.idleMinutes * 60;
        // Not while a session is still working (output arriving, a transfer running)
        const busyFor = (Date.now() - lastSessionActivity) / 1000;
        if (powerMonitor.getSystemIdleTime() >= limit && busyFor >= limit) lockNow();
    }, 15_000).unref();
    powerMonitor.on('lock-screen', () => autoLock.onSystemLock && lockNow());
    powerMonitor.on('suspend', () => autoLock.onSystemLock && lockNow());
}

export function dataDir() {
    return DATA_DIR;
}

export function setupStorageHandlers() {
    initVault();
    if (masterPassword) encryptLeftovers();

    ipcMain.handle('security-get-status', () => {
        const isEncrypted = fs.existsSync(VAULT_LOCK_PATH);
        const status = {
            isEncrypted,
            isUnlocked: masterPassword !== '',
            // Whether the master password can be remembered in a real OS keychain
            canRemember: keychainUsable(),
        };
        return status;
    });

    ipcMain.handle('security-set-password', (_, password: string) => {
        if (!fs.existsSync(VAULT_LOCK_PATH)) {
            // Initial One-Time Setup
            const validation = encryptionService.createValidation(password);
            try {
                saveValidation(validation);
            } catch (e) {
                console.error('[Security] Could not create the vault:', (e as Error)?.message);
                return { success: false, error: 'The vault could not be saved. Check that the disk is not full and that the ShellLeap settings folder is writable, then try again.' };
            }

            // Remember it in the OS keychain so we don't ask again
            remember(password);

            masterPassword = password;
            clearLockedFlag();
            encryptLeftovers();
            unlockListeners.forEach((fn) => { try { fn(); } catch (e) { console.error('[Security] unlock listener:', e); } });
            return { success: true };
        } else {
            // Verify existing (Internal/Fallback)
            const wait = passwordWaitMs();
            if (wait > 0) return { success: false, error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 1000)} seconds.` };
            let validation: any;
            try {
                validation = JSON.parse(fs.readFileSync(VAULT_LOCK_PATH, 'utf-8'));
            } catch (e) {
                console.error('[Security] Could not read the vault check file:', (e as Error)?.message);
                return { success: false, error: `The file that checks your password can’t be read: ${VAULT_LOCK_PATH}. Your servers and keys were not changed.` };
            }
            if (counted(encryptionService.validatePassword(validation, password))) {
                masterPassword = password;
                clearLockedFlag();

                // Unlocked by hand: remember it for next time, and let the stores read again
                remember(password);
                encryptLeftovers();
                unlockListeners.forEach((fn) => { try { fn(); } catch (e) { console.error('[Security] unlock listener:', e); } });

                return { success: true };
            }
            console.error('[Security] Invalid password provided.');
            return { success: false, error: 'Invalid password' };
        }
    });

    ipcMain.handle('security-verify-password', (_, password: string) => verifyMasterPassword(String(password || '')));

    // Lock now: forget the password in this process; the window reloads to the unlock screen
    ipcMain.handle('security-lock', () => {
        lockVault();
        return true;
    });

    ipcMain.handle('security-set-autolock', (_, c: any) => {
        const minutes = Number(c?.idleMinutes);
        autoLock.idleMinutes = IDLE_CHOICES.includes(minutes) ? minutes : 0;
        autoLock.onSystemLock = c?.onSystemLock === true;
        return true;
    });
    watchAutoLock();

    ipcMain.handle('storage-read', async (_, key: string) => {
        if (!windowKey(key)) return null;
        late = null; // a new page: the one from before the lock is gone
        const filePath = storeFile(key);
        let raw: string;
        try {
            raw = fs.readFileSync(filePath, 'utf-8');
        } catch (e: any) {
            if (e?.code === 'ENOENT') {
                unreadable.delete(key);
                return null;
            }
            console.error(`[Storage] Cannot read ${key}:`, e.message);
            unreadable.add(key);
            if (masterPassword) cannotRead(key);
            return null;
        }
        try {
            const parsed = JSON.parse(raw);
            if (!isEncrypted(parsed)) {
                unreadable.delete(key);
                windowFrom.set(key, markOf(key, raw));
                if (masterPassword) carryOver(key);
                return parsed;
            }
            if (!masterPassword) {
                // Locked: the stores load before unlock; never let them save over this file
                unreadable.add(key);
                return null;
            }
            const { value, from } = unseal(key, parsed);
            windowFrom.set(key, from);
            unreadable.delete(key);
            return value;
        } catch (e: any) {
            console.error(`[Storage] Cannot decrypt or parse ${key}:`, e.message);
            unreadable.add(key);
            if (masterPassword) cannotRead(key);
            return null;
        }
    });

    ipcMain.handle('storage-write', async (_, key: string, value: any) => {
        if (!windowKey(key)) return false;
        // A file we could not read is kept as it is, rather than replaced by an empty store
        if (unreadable.has(key)) return false;
        const watch = masterPassword ? storeWatchers.get(key) : undefined;
        let saved = false;
        try {
            watch?.before(value);
            if (masterPassword) replace(key, seal(key, value, windowFrom.get(key) ?? originNow()[key]));
            else if (late) replace(key, seal(key, value, late.from[key], late.seal));
            else if (SECRET_KEYS.test(key) || vaultExists()) return false; // never in the clear
            else replace(key, JSON.stringify(value, null, 2));
            saved = true;
            if (masterPassword) endMarks(key);
        } catch (error) {
            console.error(`[Storage] Failed to write key ${key}:`, error);
        }
        watch?.after(saved);
        return saved; // false: the window tells the person
    });
}
