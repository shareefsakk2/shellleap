import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { dataDir, deriveVaultKey, onVaultLock } from '../storage';

/**
 * Append-only record of every model call and agent action. Each line is encrypted on its
 * own (AES-256-GCM, key derived once from the master password and this file's salt) and
 * carries the hash of the line before it, so an edited or removed line breaks the chain.
 */

export interface AuditEntry {
    /** ISO time */
    at: string;
    /** "You", or the paired agent's name. */
    actor: string;
    /** model:explain, model:command, tool:run_command, agent:paired... */
    action: string;
    host?: string;
    /** Short description: the command, the path, the provider. Already redacted. */
    detail?: string;
    decision: 'allowed' | 'approved' | 'denied' | 'failed' | 'info';
    reason?: string;
    /** Bytes sent to a model or returned to an agent. */
    bytes?: number;
    redactions?: number;
}

interface Stored extends AuditEntry {
    prev: string;
    hash: string;
}

const FILE = () => path.join(dataDir(), 'audit-log.jsonl');
const MAX_BYTES = 20 * 1024 * 1024;

let key: Buffer | null = null;
let lastHash = '';
let loaded = false;

onVaultLock(() => {
    key = null;
    loaded = false;
    lastHash = '';
});

function header(): { salt: Buffer } {
    const file = FILE();
    if (fs.existsSync(file)) {
        const first = fs.readFileSync(file, 'utf8').split('\n', 1)[0];
        try {
            const h = JSON.parse(first);
            if (h.salt) return { salt: Buffer.from(h.salt, 'hex') };
        } catch {
            /* damaged: start a new file below */
        }
        fs.renameSync(file, `${file}.damaged-${Date.now()}`);
    }
    const salt = crypto.randomBytes(16);
    fs.writeFileSync(file, JSON.stringify({ v: 1, salt: salt.toString('hex') }) + '\n', { mode: 0o600 });
    return { salt };
}

function ensureKey(): Buffer | null {
    if (key) return key;
    const { salt } = header();
    key = deriveVaultKey(salt);
    return key;
}

function seal(k: Buffer, text: string) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function open(k: Buffer, line: any): string {
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(line.iv, 'base64'));
    d.setAuthTag(Buffer.from(line.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(line.data, 'base64')), d.final()]).toString('utf8');
}

const hashOf = (prev: string, entry: AuditEntry) => crypto.createHash('sha256').update(prev).update(JSON.stringify(entry)).digest('hex');

function rotateIfLarge() {
    const file = FILE();
    try {
        if (fs.statSync(file).size > MAX_BYTES) {
            fs.renameSync(file, file.replace(/\.jsonl$/, `-${new Date().toISOString().slice(0, 10)}-${Date.now()}.jsonl`));
            key = null;
            lastHash = '';
            loaded = true;
        }
    } catch (e: any) {
        // No file yet, or it was removed while ShellLeap runs: begin a new one, with its own key
        if (e?.code === 'ENOENT' && key) {
            key = null;
            lastHash = '';
            loaded = true;
        }
    }
}

/** Whether the last line was cut off, for example by a crash: a new entry must not be glued to it. */
function cutOff(size: number): boolean {
    const fd = fs.openSync(FILE(), 'r');
    try {
        const last = Buffer.alloc(1);
        return size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * Record one event. False when it could not be written: a change by an agent or an AI task
 * must not go ahead then. Also false while locked (nothing can run then anyway).
 */
export function audit(entry: Omit<AuditEntry, 'at'>): boolean {
    let size: number | undefined;
    try {
        rotateIfLarge();
        const k = ensureKey();
        if (!k) return false;
        if (!loaded) {
            lastHash = readAll().entries.at(-1)?.hash ?? '';
            loaded = true;
        }
        const full: AuditEntry = { at: new Date().toISOString(), ...entry };
        const stored: Stored = { ...full, prev: lastHash, hash: hashOf(lastHash, full) };
        size = fs.statSync(FILE()).size;
        fs.appendFileSync(FILE(), (cutOff(size) ? '\n' : '') + JSON.stringify(seal(k, JSON.stringify(stored))) + '\n', { mode: 0o600 });
        lastHash = stored.hash;
        return true;
    } catch (e: any) {
        console.error('[Audit] write failed:', e.message);
        // A full disk can take half a line, which would also spoil the next one: remove it
        if (size !== undefined) try { fs.truncateSync(FILE(), size); } catch { /* still can't write */ }
        return false;
    }
}

export interface AuditRead {
    entries: Stored[];
    /** Index of the first entry whose chain doesn't hold, or -1 when intact. */
    brokenAt: number;
}

export function readAll(): AuditRead {
    const k = ensureKey();
    if (!k) return { entries: [], brokenAt: -1 };
    const lines = fs.readFileSync(FILE(), 'utf8').split('\n').slice(1).filter(Boolean);
    const entries: Stored[] = [];
    let brokenAt = -1;
    let prev = '';
    for (const raw of lines) {
        let s: Stored;
        try {
            s = JSON.parse(open(k, JSON.parse(raw)));
        } catch {
            if (brokenAt === -1) brokenAt = entries.length;
            continue;
        }
        const { prev: p, hash, ...entry } = s;
        if (brokenAt === -1 && (p !== prev || hash !== hashOf(p, entry as AuditEntry))) brokenAt = entries.length;
        entries.push(s);
        prev = hash;
    }
    return { entries, brokenAt };
}
