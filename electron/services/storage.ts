import { ipcMain, app, safeStorage } from 'electron';
import path from 'path';
import fs from 'fs';
import { encryptionService, EncryptedData } from './encryption';

const DATA_DIR = app.getPath('userData');
const VAULT_KEY_PATH = path.join(DATA_DIR, 'vault.key');
const VAULT_LOCK_PATH = path.join(DATA_DIR, 'vault.lock');

let masterPassword = '';
/** Stores whose file exists but could not be read or decrypted: writes to them are refused. */
const unreadable = new Set<string>();
const SECRET_KEYS = /host|identit/i;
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
        const backend = (safeStorage as any).getSelectedStorageBackend?.();
        return backend !== 'basic_text';
    } catch {
        return true;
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
        console.log('[Security] Initializing Vault...');
        if (fs.existsSync(VAULT_KEY_PATH)) {
            console.log('[Security] Vault key found. Checking encryption availability...');
            if (safeStorage.isEncryptionAvailable()) {
                const remembered = safeStorage.decryptString(fs.readFileSync(VAULT_KEY_PATH));
                // Only trust the remembered password if it still opens the vault
                const validation = fs.existsSync(VAULT_LOCK_PATH) ? JSON.parse(fs.readFileSync(VAULT_LOCK_PATH, 'utf-8')) : null;
                if (validation && encryptionService.validatePassword(validation, remembered)) {
                    masterPassword = remembered;
                    console.log('[Security] Vault auto-unlocked via system keychain.');
                } else {
                    console.warn('[Security] Remembered password does not open the vault; asking instead.');
                }
            } else {
                console.warn('[Security] System keychain (safeStorage) not available on this environment.');
            }
        } else {
            console.log('[Security] No vault key found. Setup required.');
        }
    } catch (e) {
        console.error('[Security] Failed to auto-unlock vault:', e);
    }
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
        console.log('[Security] Setting/Verifying master password...');
        if (!fs.existsSync(VAULT_LOCK_PATH)) {
            // Initial One-Time Setup
            console.log('[Security] Initial setup detected.');
            const validation = encryptionService.createValidation(password);
            fs.writeFileSync(VAULT_LOCK_PATH, JSON.stringify(validation), { mode: 0o600 });

            // Remember it in the OS keychain so we don't ask again
            remember(password);

            masterPassword = password;
            return { success: true };
        } else {
            // Verify existing (Internal/Fallback)
            console.log('[Security] Verification of existing password required.');
            const validation = JSON.parse(fs.readFileSync(VAULT_LOCK_PATH, 'utf-8'));
            if (encryptionService.validatePassword(validation, password)) {
                masterPassword = password;

                // Unlocked by hand: remember it for next time, and let the stores read again
                remember(password);
                unreadable.clear();

                return { success: true };
            }
            console.error('[Security] Invalid password provided.');
            return { success: false, error: 'Invalid password' };
        }
    });

    ipcMain.handle('storage-read', async (_, key: string) => {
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
        // A file we could not read is kept as it is, rather than replaced by an empty store
        if (unreadable.has(key)) return false;
        try {
            let content = JSON.stringify(value, null, 2);
            if (masterPassword) content = JSON.stringify(encryptionService.encrypt(content, masterPassword));
            else if (SECRET_KEYS.test(key)) return false; // never write credentials in the clear
            const filePath = storeFile(key);
            const tmp = filePath + '.tmp';
            fs.writeFileSync(tmp, content, { mode: 0o600 });
            fs.renameSync(tmp, filePath);
            return true;
        } catch (error) {
            console.error(`[Storage] Failed to write key ${key}:`, error);
            return false;
        }
    });
}
