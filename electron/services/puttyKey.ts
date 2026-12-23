import crypto from 'crypto';
import { utils } from 'ssh2';

/**
 * PuTTY private key files (.ppk), versions 2 and 3, turned into an OpenSSH key in memory.
 * ssh2 itself reads only version 2 files, and of those no Ed25519 or ECDSA keys.
 * Format: https://the.earth.li/~sgtatham/putty/latest/htmldoc/AppendixC.html
 *
 * The file is untrusted: its integrity value is checked before the key is used, and the memory
 * and time it may ask for are limited. Error texts never contain anything from the private part.
 */

const MAX_FILE = 64 * 1024;
/** PuTTYgen asks for 8 MB, and for as many passes as fit in 0.1 s. This leaves room for stricter choices. */
const MAX_MEMORY_KIB = 256 * 1024;
const MAX_WORK_KIB = 1024 * 1024;
const MAX_LANES = 16;

const INCOMPLETE = 'This PuTTY key is incomplete. Copy the whole key again from the original file.';
const DAMAGED = 'This PuTTY key is damaged. Copy it again from the original file.';
const TOO_COSTLY = 'This PuTTY key asks for too much memory or time to unlock. Open it in PuTTYgen and save it again with the default key file parameters.';
const NEEDS_PASSPHRASE = 'This PuTTY key is protected by a passphrase. Enter it in the Passphrase field of this key in Keychain.';
const WRONG_PASSPHRASE = 'The passphrase of this PuTTY key is wrong, or the key is damaged. Check the Passphrase field of this key in Keychain.';

const CURVES: Record<string, { curve: string; size: number }> = {
    'ecdsa-sha2-nistp256': { curve: 'nistp256', size: 32 },
    'ecdsa-sha2-nistp384': { curve: 'nistp384', size: 48 },
    'ecdsa-sha2-nistp521': { curve: 'nistp521', size: 66 },
};

/** Spaces, or the mark some editors put at the start of a UTF-8 file, as latin1 */
const START = /^(?:\xEF\xBB\xBF|\s)*/;
export const isPuttyKey = (key: string | Buffer) => (typeof key === 'string' ? key : key.toString('latin1', 0, 256)).replace(START, '').startsWith('PuTTY-User-Key-File');

const uint32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
};
/** An SSH string: length, then the bytes. */
const str = (data: Buffer | string) => {
    const b = typeof data === 'string' ? Buffer.from(data, 'latin1') : data;
    return Buffer.concat([uint32(b.length), b]);
};
const hash = (name: string, ...parts: Buffer[]) => crypto.createHash(name).update(Buffer.concat(parts)).digest();

/** Reads `count` SSH strings from the start of `data`. */
function strings(data: Buffer, count: number): Buffer[] {
    const out: Buffer[] = [];
    let at = 0;
    for (let i = 0; i < count; i++) {
        const end = at + 4 <= data.length ? at + 4 + data.readUInt32BE(at) : Infinity;
        if (end > data.length) throw new Error(DAMAGED);
        out.push(data.subarray(at + 4, end));
        at = end;
    }
    return out;
}

/** The lines of the file, read in the fixed order the format requires. */
class Lines {
    private at = 0;
    constructor(private readonly lines: string[]) {}

    field(name: string): string {
        const line = this.lines[this.at++];
        // The last line may be cut in the middle of the name
        if (line === undefined || (this.at >= this.lines.length && !line.includes(': '))) throw new Error(INCOMPLETE);
        if (!line.startsWith(`${name}: `)) throw new Error(DAMAGED);
        return line.slice(name.length + 2);
    }
    number(name: string): number {
        const value = this.field(name);
        if (!/^\d{1,10}$/.test(value)) throw new Error(DAMAGED);
        return Number(value);
    }
    base64(name: string): Buffer {
        this.number(name);
        // Up to the next field rather than by the count: copied keys can have extra spaces or empty lines
        let text = '';
        while (this.at < this.lines.length && !this.lines[this.at].includes(':')) text += this.lines[this.at++].trim();
        if (this.at === this.lines.length) throw new Error(INCOMPLETE);
        if (text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error(DAMAGED);
        return Buffer.from(text, 'base64');
    }
    hex(name: string, size = 0): Buffer {
        const value = this.field(name);
        if (value.length < size * 2) throw new Error(INCOMPLETE);
        if (value.length % 2 || !/^[0-9a-f]*$/i.test(value)) throw new Error(DAMAGED);
        return Buffer.from(value, 'hex');
    }
}

/** One unlock at a time: each can hold a lot of memory and keeps the main process busy. */
let unlocking: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = unlocking.then(() => new Promise((r) => setImmediate(r))).then(work);
    unlocking = result.catch(() => {});
    return result;
}

/** Version 3: the AES key, IV and integrity key that Argon2 makes from the passphrase. */
async function argon2(file: Lines) {
    const kind = file.field('Key-Derivation');
    const memorySize = file.number('Argon2-Memory');
    const iterations = file.number('Argon2-Passes');
    const parallelism = file.number('Argon2-Parallelism');
    const salt = file.hex('Argon2-Salt');
    if (!['Argon2id', 'Argon2i', 'Argon2d'].includes(kind) || iterations < 1 || parallelism < 1 || memorySize < 8 * parallelism || salt.length < 8) throw new Error(DAMAGED);
    if (memorySize > MAX_MEMORY_KIB || memorySize * iterations > MAX_WORK_KIB || parallelism > MAX_LANES) throw new Error(TOO_COSTLY);
    return async (password: Buffer): Promise<Buffer> => {
        const lib = await import('hash-wasm');
        const derive = { Argon2id: lib.argon2id, Argon2i: lib.argon2i, Argon2d: lib.argon2d }[kind]!;
        return Buffer.from(await inTurn(() => derive({ password, salt, memorySize, iterations, parallelism, hashLength: 80, outputType: 'binary' })));
    };
}

/** The private fields of an OpenSSH key file for this key. */
function openSshFields(type: string, pub: Buffer, priv: Buffer): Buffer[] {
    if (type === 'ssh-rsa') {
        const [, e, n] = strings(pub, 3);
        const [d, p, q, iqmp] = strings(priv, 4);
        return [n, e, d, iqmp, p, q];
    }
    if (type === 'ssh-ed25519') {
        const [, point] = strings(pub, 2);
        const [seed] = strings(priv, 1);
        if (point.length !== 32 || seed.length > 32) throw new Error(DAMAGED);
        // Little-endian, so zeros that were left out belong at the end
        return [point, Buffer.concat([seed, Buffer.alloc(32 - seed.length), point])];
    }
    const { curve, size } = CURVES[type];
    const [, name, point] = strings(pub, 3);
    let [d] = strings(priv, 1);
    while (d.length > size && d[0] === 0) d = d.subarray(1);
    if (name.toString('latin1') !== curve || d.length > size) throw new Error(DAMAGED);
    return [name, point, Buffer.concat([Buffer.alloc(size - d.length), d])];
}

/** The integrity value of a key without a passphrase proves little: anyone can make one. So try the key. */
function works(openSsh: string): boolean {
    try {
        const parsed = utils.parseKey(openSsh);
        const key: any = Array.isArray(parsed) ? parsed[0] : parsed;
        return key.verify(Buffer.from('test'), key.sign(Buffer.from('test'))) === true;
    } catch {
        return false;
    }
}

/**
 * Checks and unlocks a .ppk key, and returns it as an unencrypted OpenSSH key for ssh2.
 * Keep the result in memory only. Pass a file as its bytes: the comment is part of the
 * integrity check and can be in any encoding.
 */
export async function openPuttyKey(key: string | Buffer, passphrase?: string): Promise<string> {
    if (key.length > MAX_FILE) throw new Error('This PuTTY key file is too large to be a private key. Choose the .ppk file that PuTTYgen saved.');
    const text = (typeof key === 'string' ? Buffer.from(key, 'utf8') : key).toString('latin1').replace(START, '');
    const file = new Lines(text.split(/\r\n|\r|\n/));

    const first = /^PuTTY-User-Key-File-(\d+): (.*)$/.exec(text.split(/[\r\n]/, 1)[0]);
    if (!first) throw new Error(INCOMPLETE);
    const version = Number(first[1]);
    if (version !== 2 && version !== 3) throw new Error('This version of the PuTTY key file is not supported. Open the key in PuTTYgen and save it again as version 3.');
    const type = file.field(`PuTTY-User-Key-File-${version}`);
    const encryption = file.field('Encryption');
    // DSA too: Electron's crypto library cannot sign with it
    if (!['ssh-rsa', 'ssh-ed25519'].includes(type) && !Object.hasOwn(CURVES, type)) {
        throw new Error('This type of PuTTY key is not supported. Use an Ed25519, RSA or ECDSA key.');
    }
    if (encryption !== 'none' && encryption !== 'aes256-cbc') throw new Error(DAMAGED);
    const encrypted = encryption !== 'none';
    const comment = file.field('Comment');
    const pub = file.base64('Public-Lines');
    const derive = encrypted && version === 3 ? await argon2(file) : undefined;
    let priv = file.base64('Private-Lines');
    const algorithm = version === 3 ? 'sha256' : 'sha1';
    const mac = file.hex('Private-MAC', version === 3 ? 32 : 20);
    if (encrypted && !passphrase) throw new Error(NEEDS_PASSPHRASE);
    if (encrypted && (!priv.length || priv.length % 16)) throw new Error(DAMAGED);

    const password = Buffer.from(encrypted ? passphrase! : '', 'utf8');
    let macKey: Buffer = version === 3 ? Buffer.alloc(0) : hash('sha1', Buffer.from('putty-private-key-file-mac-key'), password);
    if (encrypted) {
        let cipherKey: Buffer;
        let iv: Buffer = Buffer.alloc(16);
        if (derive) {
            const secret = await derive(password);
            cipherKey = secret.subarray(0, 32);
            iv = secret.subarray(32, 48);
            macKey = secret.subarray(48, 80);
        } else {
            cipherKey = Buffer.concat([hash('sha1', uint32(0), password), hash('sha1', uint32(1), password)]).subarray(0, 32);
        }
        const aes = crypto.createDecipheriv('aes-256-cbc', cipherKey, iv).setAutoPadding(false);
        priv = Buffer.concat([aes.update(priv), aes.final()]);
    }
    // Pasted text has lost its encoding: the comment was UTF-8, or latin1 from an older Windows
    const comments = [str(comment), ...(typeof key === 'string' ? [str(Buffer.from(comment, 'latin1').toString('utf8'))] : [])];
    const intact = comments.some((c) => {
        const expected = crypto.createHmac(algorithm, macKey).update(Buffer.concat([str(type), str(encryption), c, str(pub), str(priv)])).digest();
        return mac.length === expected.length && crypto.timingSafeEqual(mac, expected);
    });
    if (!intact) throw new Error(encrypted ? WRONG_PASSPHRASE : DAMAGED);
    if (strings(pub, 1)[0].toString('latin1') !== type) throw new Error(DAMAGED);

    const check = crypto.randomBytes(4);
    const body = Buffer.concat([check, check, ...[type, ...openSshFields(type, pub, priv), ''].map(str)]);
    const padding = Buffer.from(Array.from({ length: (8 - (body.length % 8)) % 8 }, (_, i) => i + 1));
    const out = Buffer.concat([Buffer.from('openssh-key-v1\0'), str('none'), str('none'), str(''), uint32(1), str(pub), str(Buffer.concat([body, padding]))]);
    const openSsh = `-----BEGIN OPENSSH PRIVATE KEY-----\n${out.toString('base64').replace(/.{70}/g, '$&\n').trimEnd()}\n-----END OPENSSH PRIVATE KEY-----\n`;
    if (!works(openSsh)) throw new Error(DAMAGED);
    return openSsh;
}
