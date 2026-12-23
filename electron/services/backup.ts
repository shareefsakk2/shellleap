import { ipcMain, app, dialog, BrowserWindow } from 'electron';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';

/**
 * Encrypted backups of hosts, groups and keychain items.
 *
 * File (JSON): { format, version, createdAt, kdf: {name:'scrypt', N, r, p, salt}, cipher: {name:'aes-256-gcm', iv, tag}, data }
 * with salt/iv/tag/data in base64. The header (everything but `data` and `tag`) is bound to
 * the ciphertext as GCM additional data, so editing it is detected like editing the data.
 * The passphrase is never stored or logged.
 */

export const BACKUP_FORMAT = 'shellleap-backup';
export const BACKUP_VERSION = 1;
const KDF = { N: 2 ** 15, r: 8, p: 1 };
const KEY_LEN = 32;
const DAMAGED = 'Wrong passphrase, or the file is damaged';

const maxmemFor = (N: number, r: number, p: number) => 128 * N * r * p + 32 * 1024 * 1024;

function deriveKey(passphrase: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
    return new Promise((resolve, reject) =>
        crypto.scrypt(passphrase.normalize('NFC'), salt, KEY_LEN, { N, r, p, maxmem: maxmemFor(N, r, p) }, (err, key) => (err ? reject(err) : resolve(key)))
    );
}

/** Additional authenticated data: the header fields, in a fixed order. */
function aad(f: { format: string; version: number; createdAt: string; kdf: any; cipher: any }) {
    return Buffer.from(JSON.stringify([f.format, f.version, f.createdAt, f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt, f.cipher.name, f.cipher.iv]), 'utf8');
}

export async function encryptBackup(payload: unknown, passphrase: string, now = new Date()) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = await deriveKey(passphrase, salt, KDF.N, KDF.r, KDF.p);
    const header = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        createdAt: now.toISOString(),
        kdf: { name: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p, salt: salt.toString('base64') },
        cipher: { name: 'aes-256-gcm', iv: iv.toString('base64') } as { name: string; iv: string; tag?: string },
    };
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(aad(header));
    const data = Buffer.concat([c.update(Buffer.from(JSON.stringify(payload), 'utf8')), c.final()]);
    header.cipher.tag = c.getAuthTag().toString('base64');
    key.fill(0);
    return { ...header, data: data.toString('base64') };
}

const b64 = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(v) ? Buffer.from(v, 'base64') : null);
const isInt = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Throws an Error with a message fit for the user. */
export async function decryptBackup(text: string, passphrase: string): Promise<any> {
    let f: any;
    try {
        f = JSON.parse(text);
    } catch {
        throw new Error('This is not a ShellLeap backup file');
    }
    if (!f || typeof f !== 'object' || f.format !== BACKUP_FORMAT) throw new Error('This is not a ShellLeap backup file');
    if (f.version !== BACKUP_VERSION) {
        throw new Error(
            typeof f.version === 'number' && f.version > BACKUP_VERSION
                ? `This backup was made by a newer version of ShellLeap (format ${f.version}). Update ShellLeap to import it.`
                : `Unsupported backup format version: ${String(f.version)}`
        );
    }
    const kdf = f.kdf || {};
    const cipher = f.cipher || {};
    if (kdf.name !== 'scrypt' || cipher.name !== 'aes-256-gcm') throw new Error('Unsupported encryption in this backup file');
    // Refuse parameters that would hang or exhaust memory: N a power of two up to 2^20
    if (!isInt(kdf.N, 2, 2 ** 20) || (kdf.N & (kdf.N - 1)) !== 0 || !isInt(kdf.r, 1, 32) || !isInt(kdf.p, 1, 16) || 128 * kdf.N * kdf.r * kdf.p > 1024 * 1024 * 1024) {
        throw new Error(DAMAGED);
    }
    const salt = b64(kdf.salt);
    const iv = b64(cipher.iv);
    const tag = b64(cipher.tag);
    const data = b64(f.data);
    if (!salt || salt.length < 8 || !iv || iv.length !== 12 || !tag || tag.length !== 16 || !data || typeof f.createdAt !== 'string') throw new Error(DAMAGED);

    const key = await deriveKey(passphrase, salt, kdf.N, kdf.r, kdf.p);
    let plain: Buffer;
    try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
        d.setAAD(aad(f));
        d.setAuthTag(tag);
        plain = Buffer.concat([d.update(data), d.final()]);
    } catch {
        throw new Error(DAMAGED);
    } finally {
        key.fill(0);
    }
    let payload: any;
    try {
        payload = JSON.parse(plain.toString('utf8'));
    } catch {
        throw new Error(DAMAGED);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(DAMAGED);
    return { payload, createdAt: f.createdAt };
}

const looksLikeKeyText = (s: string) => s.includes('-----BEGIN') || s.trim().startsWith('PuTTY-User-Key-File');

/**
 * For key identities that point at a key file, read the file so the backup works on
 * another computer. `secret` keeps the path; the contents go in `keyFiles[identityId]`.
 */
function embedKeyFiles(payload: any, home: string) {
    const keyFiles: Record<string, string> = {};
    const unreadable: string[] = [];
    const identities: any[] = Array.isArray(payload?.identities) ? payload.identities : [];
    for (const i of identities) {
        if (!i || i.type !== 'key' || typeof i.secret !== 'string' || !i.secret.trim() || looksLikeKeyText(i.secret)) continue;
        let p = i.secret.trim();
        if (p === '~' || p.startsWith('~/')) p = path.join(home, p.slice(1));
        try {
            const st = fs.statSync(p);
            if (!st.isFile() || st.size > 1024 * 1024) throw new Error('not a key');
            const text = fs.readFileSync(p, 'utf8');
            if (!looksLikeKeyText(text)) throw new Error('not a key');
            // A PuTTY key only works byte for byte, comment included, and this one is not UTF-8
            if (text.trim().startsWith('PuTTY-User-Key-File') && text.includes('\uFFFD')) throw new Error('cannot be kept as text');
            keyFiles[i.id] = text;
        } catch {
            unreadable.push(i.secret); // reported to the person as a key that wasn't included
        }
    }
    return { keyFiles, unreadable };
}

const today = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function setupBackupHandlers() {
    ipcMain.handle('backup-export', async (event, args: { payload?: any; passphrase?: string; embedKeyFiles?: boolean } = {}) => {
        try {
            const { payload, passphrase } = args;
            if (!payload || typeof payload !== 'object') return { success: false, error: 'Nothing to export' };
            if (typeof passphrase !== 'string' || passphrase.length < 8) return { success: false, error: 'The passphrase must be at least 8 characters' };

            const win = BrowserWindow.fromWebContents(event.sender);
            const opts = {
                title: 'Save backup',
                defaultPath: path.join(app.getPath('documents'), `shellleap-backup-${today()}.slbackup`),
                filters: [{ name: 'ShellLeap backup', extensions: ['slbackup'] }],
            };
            const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
            if (res.canceled || !res.filePath) return { success: false, cancelled: true };
            let file = res.filePath;
            if (!path.extname(file)) file += '.slbackup';

            let unreadableKeyFiles: string[] = [];
            let body = payload;
            if (args.embedKeyFiles) {
                const { keyFiles, unreadable } = embedKeyFiles(payload, app.getPath('home'));
                unreadableKeyFiles = unreadable;
                if (Object.keys(keyFiles).length) body = { ...payload, keyFiles };
            }

            const out = await encryptBackup(body, passphrase);
            fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
            // mode only applies when the file is created; tighten an overwritten one too
            try {
                fs.chmodSync(file, 0o600);
            } catch {
                /* e.g. a FAT volume */
            }
            return { success: true, path: file, embeddedKeyFiles: body.keyFiles ? Object.keys(body.keyFiles).length : 0, unreadableKeyFiles };
        } catch (e: any) {
            return { success: false, error: `Could not write the backup: ${e?.message || e}` };
        }
    });

    ipcMain.handle('backup-import', async (event, args: { passphrase?: string; path?: string } = {}) => {
        try {
            let file = args.path;
            if (!file) {
                const win = BrowserWindow.fromWebContents(event.sender);
                const opts = {
                    title: 'Choose a backup',
                    defaultPath: app.getPath('documents'),
                    filters: [
                        { name: 'ShellLeap backup', extensions: ['slbackup'] },
                        { name: 'All files', extensions: ['*'] },
                    ],
                    properties: ['openFile' as const],
                };
                const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
                if (res.canceled || !res.filePaths[0]) return { success: false, cancelled: true };
                file = res.filePaths[0];
            }
            // Choosing a file without a passphrase: just return the path
            if (typeof args.passphrase !== 'string' || !args.passphrase) return { success: false, path: file, error: 'Enter the passphrase' };

            let text: string;
            try {
                const st = fs.statSync(file);
                if (st.size > 64 * 1024 * 1024) return { success: false, path: file, error: 'This is not a ShellLeap backup file' };
                text = fs.readFileSync(file, 'utf8');
            } catch (e: any) {
                return { success: false, path: file, error: e?.code === 'ENOENT' ? 'File not found' : `Could not read the file: ${e?.message || e}` };
            }
            const { payload, createdAt } = await decryptBackup(text, args.passphrase);
            return { success: true, path: file, payload, createdAt };
        } catch (e: any) {
            return { success: false, path: args.path, error: e?.message || DAMAGED };
        }
    });

}
