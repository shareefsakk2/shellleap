import fs from 'fs';
import path from 'path';
import { dataDir, flush, flushStore, isVaultUnlocked, openText, sealText } from './storage';

/*
 * A note of lowered access that could not be saved, for the case that ShellLeap ends before
 * it can: the next start then uses the lower access instead of the old one on disk.
 *
 * Settings are saved as a new file that replaces the old one, which fails on a full disk or in
 * a folder ShellLeap may not write to. This file is made in advance at its full size and written
 * over in place, which on most file systems needs neither free space nor a writable folder. It
 * can't help on a disk that has become read-only, or on one that writes every change to a new
 * place (btrfs, ZFS) and is completely full. Then `keep` says so and the person is asked on closing.
 *
 * It is encrypted like the other settings, names agents and servers by id only, and holds no
 * logins, keys or tokens. Whoever reads it may only lower access with it (see registry.ts and
 * ai/gateway.ts), so an old, copied or edited note can never give more. It is blank when
 * nothing waits. Versions before 1.2.7 don't know the file and leave it alone.
 */

const FILE = () => path.join(dataDir(), 'agent-unsaved.json');
const SIZE = 64 * 1024;

type Part = 'agents' | 'ai';
let parts: Partial<Record<Part, any>> | undefined;
/** Parts whose own store is saved, with its name: their note must still go. */
const settled = new Map<Part, string>();
/** The file holds what was last written to it whole, not half of a write that failed. */
let intact = true;
/** There was a note and it can't be read: something was lowered, but not what. */
let damaged = false;

/** Write over the whole file in place, and wait until it is on the disk. */
function put(text: string): boolean {
    const buf = Buffer.alloc(SIZE, ' ');
    if (Buffer.byteLength(text) > SIZE) return false;
    buf.write(text);
    let fd: number | undefined;
    try {
        if (fs.lstatSync(FILE(), { throwIfNoEntry: false })?.isFile() === false) throw new Error('not a file');
        try {
            fd = fs.openSync(FILE(), 'r+');
        } catch (e: any) {
            if (e?.code !== 'ENOENT') throw e;
            fd = fs.openSync(FILE(), 'wx', 0o600);
        }
        fs.fchmodSync(fd, 0o600);
        if (fs.fstatSync(fd).size > SIZE) fs.ftruncateSync(fd, SIZE);
        intact = false;
        for (let at = 0; at < SIZE; ) at += fs.writeSync(fd, buf, at, SIZE - at, at);
        flush(fd);
        return (intact = true);
    } catch (e) {
        console.error('[Access] Could not write the note:', (e as Error)?.message);
        return false;
    } finally {
        if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ }
    }
}

function load() {
    if (parts || !isVaultUnlocked()) return;
    parts = {};
    let raw = '';
    try {
        if (!fs.lstatSync(FILE()).isFile()) throw new Error('not a file');
        const fd = fs.openSync(FILE(), 'r');
        try {
            const buf = Buffer.alloc(SIZE + 1);
            raw = buf.toString('latin1', 0, fs.readSync(fd, buf, 0, buf.length, 0));
        } finally {
            fs.closeSync(fd);
        }
    } catch (e: any) {
        if (e?.code !== 'ENOENT') return void console.error('[Access] Could not read the note:', e?.message);
    }
    const text = raw.replace(/[\s\0]+$/, '');
    if (!text) {
        if (raw.length < SIZE) put('');
        return;
    }
    try {
        const v = JSON.parse(openText(text));
        if (!v || typeof v !== 'object' || '_store' in v) throw new Error('not a note'); // a settings file put in its place
        for (const k of ['agents', 'ai'] as Part[]) if (v[k] && typeof v[k] === 'object') parts[k] = v[k];
    } catch (e) {
        damaged = true;
        console.error('[Access] The note can’t be read:', (e as Error)?.message);
    }
}

function write(): boolean {
    if (!Object.keys(parts!).length) return put('');
    const text = sealText(JSON.stringify(parts));
    return !!text && put(text);
}

/** What was lowered and not saved, from this run or an earlier one. Undefined: nothing. */
export function noted(part: Part): any {
    load();
    return parts?.[part];
}

/** Note what was lowered and is not saved. False: that failed too. */
export function keep(part: Part, lowered: object): boolean {
    load();
    if (!parts) return false;
    parts[part] = lowered;
    settled.delete(part);
    return write();
}

/** False: a write failed halfway, so no part can be counted on until the next one works. */
export const noteIntact = () => intact;

/** It is saved in its own store now: once that is really on the disk, the note goes. */
export function drop(part: Part, store: string): boolean {
    load();
    if (parts?.[part]) settled.set(part, store);
    return settle();
}

/** Clear what is saved from the note. False: not possible now, try again later (unsavedAccess.ts). */
export function settle(): boolean {
    if (!settled.size) return true;
    if (!isVaultUnlocked()) return false;
    const old = parts!;
    const left = { ...old };
    for (const [part, store] of settled) if (flushStore(store)) delete left[part];
    parts = left;
    if (!write()) {
        parts = old;
        return false;
    }
    for (const part of [...settled.keys()]) if (!left[part]) settled.delete(part);
    return !settled.size;
}

/** Whether a note was there that can't be read. True once; the note is blanked then. */
export function takeDamaged(): boolean {
    load();
    if (!damaged) return false;
    damaged = false;
    write();
    return true;
}
