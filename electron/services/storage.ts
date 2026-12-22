import { ipcMain, app, safeStorage, powerMonitor, BrowserWindow } from 'electron';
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
const SECRET_KEYS = /host|identit/i;
/** Stores only the main process may read or write: AI keys, agent tokens, the audit log. */
const PRIVATE_KEYS = /^((ai|agent|audit)[-_]|updates$)/i; // updates: main-only, see services/updates.ts
/** Store names the window may use: a plain name, no folders, never a main-only store. */
const windowKey = (key: unknown) => typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(key) && !PRIVATE_KEYS.test(key);
const lockListeners = new Set<() => void>();
const unlockListeners = new Set<() => void>();
const decryptedCache = new Map<string, { mtime: number; value: any }>();
const storeFile = (key: string) => path.join(DATA_DIR, `${path.basename(key)}.json`);
const isEncrypted = (v: any): v is EncryptedData =>
    !!v && typeof v === 'object' && typeof v.iv === 'string' && typeof v.tag === 'string' && typeof v.data === 'string' && typeof v.salt === 'string';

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
    fs.writeFileSync(VAULT_KEY_PATH, safeStorage.encryptString(password), { mode: 0o600 });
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
    masterPassword = '';
    // Stay locked across a restart too: otherwise reopening the app would unlock it from the keychain
    try { fs.writeFileSync(LOCKED_FLAG_PATH, '', { mode: 0o600 }); } catch (e) { console.error('[Security] lock flag:', e); }
    decryptedCache.clear();
    lockListeners.forEach((fn) => { try { fn(); } catch (e) { console.error('[Security] lock listener:', e); } });
}

/**
 * Read a store in the main process (hosts and keychain for agents, the AI settings).
 * Returns null when locked or missing. Cached by file time, since decrypting is slow.
 */
export function readStore(key: string): any {
    if (!masterPassword) return null;
    const filePath = storeFile(key);
    let mtime: number;
    try {
        mtime = fs.statSync(filePath).mtimeMs;
    } catch {
        return null; // no store saved yet
    }
    const hit = decryptedCache.get(key);
    if (hit && hit.mtime === mtime) return hit.value;
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const value = isEncrypted(parsed) ? JSON.parse(encryptionService.decrypt(parsed, masterPassword)) : parsed;
        decryptedCache.set(key, { mtime, value });
        return value;
    } catch (e: any) {
        console.error(`[Storage] Cannot read ${key} in main:`, e.message);
        return null;
    }
}

/** Write a main-only store. Always encrypted; refused while locked. */
export function writePrivateStore(key: string, value: any): boolean {
    if (!masterPassword || !PRIVATE_KEYS.test(key) || path.basename(key) !== key) return false;
    try {
        const content = JSON.stringify(encryptionService.encrypt(JSON.stringify(value), masterPassword));
        const filePath = storeFile(key);
        const tmp = filePath + '.tmp';
        fs.writeFileSync(tmp, content, { mode: 0o600 });
        fs.renameSync(tmp, filePath);
        decryptedCache.delete(key);
        return true;
    } catch (e: any) {
        console.error(`[Storage] Failed to write ${key}:`, e.message);
        return false;
    }
}

/** For the audit log: a key derived once, so each line doesn't pay for PBKDF2. */
export function deriveVaultKey(salt: Buffer): Buffer | null {
    if (!masterPassword) return null;
    return encryptionService.deriveKey(masterPassword, salt);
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
            fs.writeFileSync(VAULT_LOCK_PATH, JSON.stringify(validation), { mode: 0o600 });

            // Remember it in the OS keychain so we don't ask again
            remember(password);

            masterPassword = password;
            clearLockedFlag();
            unlockListeners.forEach((fn) => { try { fn(); } catch (e) { console.error('[Security] unlock listener:', e); } });
            return { success: true };
        } else {
            // Verify existing (Internal/Fallback)
            const wait = passwordWaitMs();
            if (wait > 0) return { success: false, error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 1000)} seconds.` };
            const validation = JSON.parse(fs.readFileSync(VAULT_LOCK_PATH, 'utf-8'));
            if (counted(encryptionService.validatePassword(validation, password))) {
                masterPassword = password;
                clearLockedFlag();

                // Unlocked by hand: remember it for next time, and let the stores read again
                remember(password);
                unreadable.clear();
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
            return null;
        }
        try {
            const parsed = JSON.parse(raw);
            if (!isEncrypted(parsed)) {
                unreadable.delete(key);
                return parsed;
            }
            if (!masterPassword) {
                // Locked: the stores load before unlock; never let them save over this file
                unreadable.add(key);
                return null;
            }
            const value = JSON.parse(encryptionService.decrypt(parsed, masterPassword));
            unreadable.delete(key);
            return value;
        } catch (e: any) {
            console.error(`[Storage] Cannot decrypt or parse ${key}:`, e.message);
            unreadable.add(key);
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
            let content = JSON.stringify(value, null, 2);
            if (masterPassword) content = JSON.stringify(encryptionService.encrypt(content, masterPassword));
            else if (SECRET_KEYS.test(key)) return false; // never write credentials in the clear
            const filePath = storeFile(key);
            const tmp = filePath + '.tmp';
            fs.writeFileSync(tmp, content, { mode: 0o600 });
            fs.renameSync(tmp, filePath);
            saved = true;
        } catch (error) {
            console.error(`[Storage] Failed to write key ${key}:`, error);
        }
        watch?.after(saved);
        return saved; // false: the window tells the person
    });
}
