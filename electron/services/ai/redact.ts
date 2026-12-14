/**
 * Everything that leaves ShellLeap for a model or an agent passes through here first.
 *
 * Two layers:
 *  1. Exact secrets the app knows: saved passwords, passphrases, private keys, AI keys and
 *     passwords typed this session, plus their base64 and URL-encoded forms.
 *  2. Patterns for secrets the app doesn't hold (cloud keys, tokens, env files...).
 *
 * Matches are found as ranges in the original text and merged, then replaced, so two
 * rules never fight over the same characters.
 */

export const REDACTED = '[REDACTED]';

/** Shorter secrets are matched only as whole tokens, so "admin" doesn't wreck output. */
const MIN_SUBSTRING = 6;

interface Range {
    start: number;
    end: number;
    kind: string;
}

interface Pattern {
    kind: string;
    re: RegExp;
    /** Capture group holding the secret value; the whole match when absent. */
    group?: number;
}

const PATTERNS: Pattern[] = [
    { kind: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g },
    { kind: 'private-key', re: /PuTTY-User-Key-File-\d[\s\S]*?(?:Private-MAC: [0-9a-f]+|$)/g },
    { kind: 'aws-key', re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g },
    { kind: 'aws-secret', re: /(aws_secret_access_key|aws_session_token)(\s*[=:]\s*)(["']?)([A-Za-z0-9/+=]{16,})\3/gi, group: 4 },
    { kind: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
    { kind: 'gitlab-token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
    { kind: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
    { kind: 'api-key', re: /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{20,}\b/g },
    { kind: 'google-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    { kind: 'stripe-key', re: /\b[rsp]k_(?:live|test)_[0-9A-Za-z]{16,}\b/g },
    { kind: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
    { kind: 'agent-token', re: /\bslk_[A-Za-z0-9_-]{43}\b/g },
    { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
    { kind: 'auth-header', re: /(authorization\s*:\s*(?:bearer|basic|token|digest)\s+)([^\s"',]+)/gi, group: 2 },
    { kind: 'auth-header', re: /\b(x-api-key|api-key|x-auth-token)(\s*:\s*)([^\s"',]+)/gi, group: 3 },
    { kind: 'url-password', re: /([a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:)([^\s@/'"]+)(@)/gi, group: 2 },
    {
        kind: 'secret-value',
        re: /\b([A-Za-z0-9_.-]*(?:password|passwd|passphrase|pwd|(?<![A-Za-z])pass(?![A-Za-z])|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|auth[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]*)(\s*[=:]\s*)(["']?)([^\s"']{3,})\3/gi,
        group: 4,
    },
    {
        kind: 'secret-value',
        re: /"([A-Za-z0-9_.-]*(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]*|auth|identitytoken)"\s*:\s*"([^"]{3,})"/gi,
        group: 2,
    },
    // Passwords given as command-line options: --password x, mysql -pX, sshpass -p x
    { kind: 'secret-value', re: /(--(?:password|passwd|pass|passphrase|token|secret|api-key|apikey|auth-token)\s+)(["']?)([^\s"'-][^\s"']{2,})\2/gi, group: 3 },
    { kind: 'secret-value', re: /(\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b[^\n]*?\s-p)(["']?)([^\s"']{3,})\2/g, group: 3 },
    { kind: 'secret-value', re: /(\bsshpass\s+-p\s*)(["']?)([^\s"']{3,})\2/g, group: 3 },
];

/** Long, mixed-case, random-looking strings: likely keys even when nothing names them. */
const RANDOM_TOKEN = /[A-Za-z0-9+/_=-]{32,}/g;

function entropy(s: string): number {
    const counts = new Map<string, number>();
    for (const ch of s) counts.set(ch, (counts.get(ch) || 0) + 1);
    let h = 0;
    for (const n of counts.values()) {
        const p = n / s.length;
        h -= p * Math.log2(p);
    }
    return h;
}

function looksRandom(s: string): boolean {
    if (!/[a-z]/.test(s) || !/[A-Z]/.test(s) || !/[0-9]/.test(s)) return false;
    // Paths and identifiers made of words ("SomeLongJavaClassNameFactory1") have low entropy
    if (/^[A-Za-z]+[0-9]{0,4}$/.test(s)) return false;
    return entropy(s) >= 4.2;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The secrets the app knows. Built in the main process from the decrypted vault;
 * never sent anywhere itself.
 */
export class SecretSet {
    private long: string[] = [];
    private short: RegExp[] = [];

    constructor(secrets: Iterable<string | undefined | null> = []) {
        for (const s of secrets) this.add(s);
    }

    add(secret: string | undefined | null) {
        if (!secret) return;
        const value = String(secret);
        const forms = new Set<string>();
        const trimmed = value.trim();
        if (!trimmed) return;
        forms.add(trimmed);
        if (trimmed.includes('\n')) {
            // Key text: also catch any single long line of it shown on its own
            for (const line of trimmed.split(/\r?\n/)) {
                const l = line.trim();
                if (l.length >= 16 && !/^-----/.test(l)) forms.add(l);
            }
        } else {
            forms.add(Buffer.from(trimmed, 'utf8').toString('base64'));
            forms.add(Buffer.from(trimmed, 'utf8').toString('base64').replace(/=+$/, ''));
            forms.add(encodeURIComponent(trimmed));
        }
        for (const f of forms) {
            if (f.length >= MIN_SUBSTRING) {
                if (!this.long.includes(f)) this.long.push(f);
            } else if (f.length >= 3) {
                this.short.push(new RegExp(`(?<![A-Za-z0-9_])${escapeRe(f)}(?![A-Za-z0-9_])`, 'g'));
            }
        }
        // Longest first, so a secret that contains another is removed whole
        this.long.sort((a, b) => b.length - a.length);
    }

    get size() {
        return this.long.length + this.short.length;
    }

    /** Longest secret, for the stream overlap buffer. */
    get maxLength() {
        return this.long.reduce((m, s) => Math.max(m, s.length), 0);
    }

    ranges(text: string): Range[] {
        const out: Range[] = [];
        for (const s of this.long) {
            let i = text.indexOf(s);
            while (i !== -1) {
                out.push({ start: i, end: i + s.length, kind: 'saved-secret' });
                i = text.indexOf(s, i + s.length);
            }
        }
        for (const re of this.short) {
            re.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = re.exec(text))) out.push({ start: m.index, end: m.index + m[0].length, kind: 'saved-secret' });
        }
        return out;
    }
}

function patternRanges(text: string): Range[] {
    const out: Range[] = [];
    for (const p of PATTERNS) {
        const re = new RegExp(p.re.source, p.re.flags.includes('d') ? p.re.flags : p.re.flags + 'd');
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) {
            if (m[0].length === 0) {
                re.lastIndex++;
                continue;
            }
            const idx = p.group ? m.indices?.[p.group] : [m.index, m.index + m[0].length];
            if (idx && idx[1] > idx[0]) out.push({ start: idx[0], end: idx[1], kind: p.kind });
        }
    }
    RANDOM_TOKEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RANDOM_TOKEN.exec(text))) {
        const run = m[0];
        // A run with both "/" and "-" or "_" is a path, not a key: base64 uses "+/" and
        // base64url "-_", never both. Judge each folder name in it on its own instead.
        if (run.includes('/') && /[-_]/.test(run)) {
            let at = m.index;
            for (const part of run.split('/')) {
                if (part.length >= 32 && looksRandom(part)) out.push({ start: at, end: at + part.length, kind: 'random-token' });
                at += part.length + 1;
            }
            continue;
        }
        if (looksRandom(run)) out.push({ start: m.index, end: m.index + run.length, kind: 'random-token' });
    }
    return out;
}

const rank = (kind: string) => (kind === 'saved-secret' ? 2 : kind === 'random-token' ? 0 : 1);

function merge(ranges: Range[]): Range[] {
    if (!ranges.length) return [];
    const sorted = [...ranges].sort((a, b) => a.start - b.start || b.end - a.end);
    const out: Range[] = [{ ...sorted[0] }];
    for (const r of sorted.slice(1)) {
        const last = out[out.length - 1];
        if (r.start <= last.end) {
            if (r.end > last.end) last.end = r.end;
            // Name the overlap by its most specific match: saved secret, then a known format, then "looks random"
            if (rank(r.kind) > rank(last.kind)) last.kind = r.kind;
        } else out.push({ ...r });
    }
    return out;
}

export interface RedactResult {
    text: string;
    /** How many of each kind were removed, for the preview and the audit log. */
    counts: Record<string, number>;
    total: number;
}

function findAll(text: string, secrets?: SecretSet): Range[] {
    return merge([...(secrets ? secrets.ranges(text) : []), ...patternRanges(text)]);
}

function apply(text: string, ranges: Range[]): RedactResult {
    const counts: Record<string, number> = {};
    let out = '';
    let at = 0;
    for (const r of ranges) {
        out += text.slice(at, r.start) + REDACTED;
        at = r.end;
        counts[r.kind] = (counts[r.kind] || 0) + 1;
    }
    out += text.slice(at);
    return { text: out, counts, total: ranges.length };
}

export function redact(text: string, secrets?: SecretSet): RedactResult {
    return apply(text, findAll(text, secrets));
}

/**
 * Terminal text: a shell wraps a long line it echoes (a typed command) with a real line
 * break, which can fall inside a secret. Matches are also looked for with the line
 * breaks taken out; a match that crosses one is removed from every line it touches.
 */
export function redactTerminal(text: string, secrets?: SecretSet): RedactResult {
    const ranges = findAll(text, secrets);
    // Two ways a shell breaks a long line: plain CR/LF, or (bash readline) the last
    // character, CR, then that character again at the start of the next row
    for (const dedupe of [false, true]) {
        const map: number[] = [];
        let joined = '';
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (c === '\n' || c === '\r') {
                if (dedupe && c === '\r' && text[i + 1] !== '\n' && i > 0 && text[i + 1] === text[i - 1]) i++;
                continue;
            }
            map.push(i);
            joined += c;
        }
        for (const r of findAll(joined, secrets)) {
            const start = map[r.start];
            const end = map[r.end - 1] + 1;
            const piece = text.slice(start, end);
            if (!/[\r\n]/.test(piece)) continue; // the plain pass already has it
            // A "looks random" run made of two short lines is more likely two values than one
            if (r.kind === 'random-token' && piece.split(/[\r\n]+/).some((p) => p.length < 24)) continue;
            let at = start;
            for (const part of piece.split(/([\r\n]+)/)) {
                if (part && !/^[\r\n]+$/.test(part)) ranges.push({ start: at, end: at + part.length, kind: r.kind });
                at += part.length;
            }
        }
    }
    return apply(text, merge(ranges));
}

/**
 * Redacts a stream (log follow, long command output). Holds back the tail of each chunk
 * so a secret split across two chunks is still seen whole.
 */
export class StreamRedactor {
    private carry = '';
    private hold: number;
    total = 0;

    constructor(private secrets?: SecretSet, private readonly minHold?: number) {
        // Enough for any known secret and for a full PEM header line
        this.hold = Math.min(Math.max(minHold ?? 0, (secrets?.maxLength ?? 0) + 8, 256), 8192);
    }

    /**
     * Use the current secret list from now on (a stream can run for minutes, and a secret
     * saved meanwhile must be caught too). Held text is checked against the new list.
     */
    setSecrets(secrets: SecretSet | undefined) {
        this.secrets = secrets;
        this.hold = Math.min(Math.max(this.minHold ?? 0, (secrets?.maxLength ?? 0) + 8, 256), 8192);
    }

    push(chunk: string): string {
        const text = this.carry + chunk;
        let cut = Math.max(0, text.length - this.hold);
        const ranges = findAll(text, this.secrets);
        // Never cut through a match: keep the whole match for the next round
        for (const r of ranges) if (r.start < cut && r.end > cut) cut = r.start;
        // A private key block still open at the cut is held until it ends
        const open = text.lastIndexOf('-----BEGIN', cut);
        if (open !== -1 && open < cut && !/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(text.slice(open, cut)) && /PRIVATE KEY/.test(text.slice(open, open + 64))) {
            cut = open;
        }
        // A block that never ends must not grow memory forever: redact what we have
        if (text.length - cut > 65536) cut = text.length - this.hold;
        this.carry = text.slice(cut);
        // Re-scan the part being sent on its own: an open key block then runs to its end
        const res = redact(text.slice(0, cut), this.secrets);
        this.total += res.total;
        return res.text;
    }

    /**
     * Release held text up to the last complete line, for a reader that is waiting on a
     * quiet stream. A line that has ended can't gain more of a secret; an open private
     * key block and anything still matching across the cut stay held.
     */
    drain(): string {
        let cut = this.carry.lastIndexOf('\n') + 1;
        if (cut <= 0) return '';
        const open = this.carry.lastIndexOf('-----BEGIN', cut);
        if (open !== -1 && /PRIVATE KEY/.test(this.carry.slice(open, open + 64)) && !/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(this.carry.slice(open, cut))) cut = open;
        for (const r of findAll(this.carry, this.secrets)) if (r.start < cut && r.end > cut) cut = r.start;
        if (cut <= 0) return '';
        const res = redact(this.carry.slice(0, cut), this.secrets);
        this.carry = this.carry.slice(cut);
        this.total += res.total;
        return res.text;
    }

    flush(): string {
        const res = redact(this.carry, this.secrets);
        this.carry = '';
        this.total += res.total;
        return res.text;
    }
}

/**
 * A host's environment values and startup command, which people use for tokens
 * (API_TOKEN=..., `export VAULT_TOKEN=...`). Short or obviously plain values are left out:
 * each one becomes text that is masked everywhere, and "production" or "true" would mask
 * ordinary words in every file and log.
 */
export function hostSecretValues(h: { env?: unknown; startupCommand?: unknown }): string[] {
    const out: string[] = [];
    const plain = /^(true|false|yes|no|on|off|null|none|production|development|staging|test|debug|info|warn|error|localhost|utf-?8|en_[A-Z]{2}(\.utf-?8)?)$/i;
    const keep = (v: unknown) => {
        const s = typeof v === 'string' ? v.trim() : '';
        if (s.length < 6 || plain.test(s) || /^[\d.:,-]+$/.test(s) || /^\/[\w./-]*$/.test(s)) return;
        out.push(s);
    };
    if (Array.isArray(h.env)) for (const e of h.env) keep(e && typeof e === 'object' ? (e as { value?: unknown }).value : undefined);
    keep(h.startupCommand);
    return out;
}
