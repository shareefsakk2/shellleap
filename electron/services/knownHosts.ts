import { ipcMain, app } from 'electron';
import { createHash } from 'crypto';
import path from 'path';
import fs from 'fs';

/**
 * Trusted server keys, keyed by the logical target "[host]:port" (also for hosts
 * reached through a jump host, since that is the name the user connects to).
 */
export interface KnownHost {
    keyType: string;
    fingerprint: string; // "SHA256:..." like OpenSSH prints it
    addedAt: number;
}

let filePath: string | null = null;
let cache: Record<string, KnownHost> | null = null;

function storePath() {
    if (!filePath) filePath = path.join(app.getPath('userData'), 'known-hosts.json');
    return filePath;
}

/** Tests point the store at a scratch file. */
export function __setKnownHostsPath(p: string) {
    filePath = p;
    cache = null;
}

function load(): Record<string, KnownHost> {
    if (cache) return cache;
    try {
        cache = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
    } catch (e: any) {
        if (e?.code !== 'ENOENT') {
            // Unreadable file: never silently trust everything again by starting over
            throw new Error(`Cannot read the trusted host keys file (${storePath()}): ${e.message}`);
        }
        cache = {};
    }
    return cache!;
}

function save() {
    const tmp = storePath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, storePath());
}

export const hostKeyId = (host: string, port: number) => `[${host}]:${port}`;

export function fingerprintOf(key: Buffer) {
    return 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
}

/** The algorithm name is the first length-prefixed string of the SSH wire-format key. */
export function keyTypeOf(key: Buffer) {
    try {
        const len = key.readUInt32BE(0);
        return key.subarray(4, 4 + len).toString('ascii');
    } catch {
        return 'unknown';
    }
}

export type HostKeyStatus = { status: 'known' } | { status: 'new' } | { status: 'changed'; previous: KnownHost };

export function checkHostKey(id: string, key: Buffer): HostKeyStatus {
    const entry = load()[id];
    if (!entry) return { status: 'new' };
    return entry.fingerprint === fingerprintOf(key) ? { status: 'known' } : { status: 'changed', previous: entry };
}

export function trustHostKey(id: string, key: Buffer) {
    load()[id] = { keyType: keyTypeOf(key), fingerprint: fingerprintOf(key), addedAt: Date.now() };
    save();
}

export function setupKnownHostsHandlers() {
    ipcMain.handle('known-hosts-list', () => {
        try {
            return { success: true, data: Object.entries(load()).map(([id, v]) => ({ id, ...v })) };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });
    ipcMain.handle('known-hosts-remove', (_e, { id }) => {
        try {
            delete load()[id];
            save();
            return { success: true };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });
}
