/**
 * Rules about shell commands that an agent or a model proposes. None of these decide on
 * their own that something may run: they decide how much approval it needs.
 */

/** Commands that can destroy data or take a server down. Always shown in red, always asked. */
const DESTRUCTIVE: { re: RegExp; why: string }[] = [
    // GNU rm takes any unambiguous prefix of a long option: --rec, --r, --fo, --no-p
    { re: /\b(rm|rmdir)\b[^\n;|&]*\s(-[a-zA-Z]*[rRf][a-zA-Z]*|--(r|f|n)[a-z-]*)\b/, why: 'deletes files recursively or by force' },
    { re: /\b(shred|srm|wipe)\b/, why: 'destroys file contents' },
    { re: /\bxargs\b[^\n]*\brm\b/, why: 'deletes a list of files' },
    { re: /\bfind\b[^\n]*\s-(delete|exec(dir)?\s+(\S*\/)?(rm|shred|truncate))\b/, why: 'deletes files found by find' },
    { re: /\btruncate\b[^\n]*\s(-s\s*0*0\b|--size[= ]0*0\b|-s0\b)/, why: 'empties files' },
    { re: /(^|[;&|(]\s*)(:|true)?\s*>\s*(?!\/dev\/null(\s|$))[^\s>&|]/, why: 'empties a file' },
    { re: /\bcat\s+\/dev\/null\s*>|\bcp\s+\/dev\/null\s/, why: 'empties a file' },
    { re: /\b(dd)\b[^\n]*\bof=/, why: 'writes raw data to a file or disk' },
    { re: /\bmkfs(\.\w+)?\b|\bmke2fs\b|\bwipefs\b|\bfdisk\b|\bparted\b|\bsgdisk\b|\bblkdiscard\b/, why: 'formats or repartitions a disk' },
    { re: />\s*\/dev\/(sd|nvme|vd|xvd|hd|mmcblk|disk)/, why: 'writes over a disk device' },
    { re: /\b(shutdown|reboot|halt|poweroff)\b|\binit\s+[06]\b|\bsystemctl\s+(reboot|poweroff|halt|kexec|rescue|emergency)\b/, why: 'shuts down or restarts the server' },
    { re: /\b(systemctl|service)\b[^\n]*\b(stop|disable|mask|kill)\b[^\n]*\b(sshd?|ssh\.socket|networking|network-manager|NetworkManager|systemd-networkd|dbus)\b/i, why: 'can cut you off from the server' },
    { re: /\bservice\s+(sshd?|networking)\s+stop\b|\bifdown\b|\bip\s+link\s+set\b[^\n]*\bdown\b|\bnmcli\b[^\n]*\b(down|off)\b/, why: 'can cut you off from the server' },
    { re: /\b(drop|truncate)\s+(table|database|schema|user|role)\b/i, why: 'deletes a database, table or user' },
    { re: /\btruncate\s+(only\s+)?[\w."`]+\s*(,|;|$|cascade|restart)/i, why: 'deletes every row in a table' },
    { re: /\bdelete\s+from\s+[\w."`]+\s*(;|$)/i, why: 'deletes every row in a table' },
    { re: /\b(dropdb|dropuser)\b|\bflush(all|db)\b|\bdropDatabase\b/i, why: 'deletes a database' },
    { re: /\bchmod\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)?0?777\b|\bchmod\s+-[a-zA-Z]*R[a-zA-Z]*\s+0*0{3}\b/, why: 'changes permissions on files broadly' },
    { re: /\bchown\s+-[a-zA-Z]*R/, why: 'changes ownership recursively' },
    { re: /\biptables\b[^\n]*\s(-F|--flush|-X|--delete-chain|-P\s+\w+\s+(DROP|REJECT))\b|\bnft\s+(flush|delete)\b|\bufw\s+(disable|reset|default\s+deny)\b/i, why: 'changes the firewall in a way that can lock you out' },
    { re: /\bgit\s+((-C|-c|--git-dir|--work-tree)[\s=]\S+\s+)*push\b[^\n]*(\s-[a-zA-Z]*f\b|--force|--mirror|--delete|\s-d\b|\s\+\S|\s:\S)/, why: 'rewrites or deletes remote history' },
    { re: /\bunlink\s+\S/, why: 'deletes a file' },
    { re: /\bgit\s+((-C|-c|--git-dir|--work-tree)[\s=]\S+\s+)*(reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+(--\s+)?\.(\s|$)|restore\s+(--\s+)?\.(\s|$)|branch\s+-D|stash\s+(drop|clear))/, why: 'throws away work' },
    { re: /\bkill(all)?\s+(-9\s+|-KILL\s+|-s\s+\w+\s+)?(-1|1)\b|\bpkill\b|\bkillall\b/, why: 'kills processes by name or all of them' },
    { re: /:\(\)\s*\{\s*:\|:&\s*\};:/, why: 'fork bomb' },
    { re: /\bcrontab\s+(-[a-zA-Z]*r|\/dev\/null|-\s*$)/, why: 'removes scheduled jobs' },
    { re: /\b(userdel|deluser|groupdel|delgroup)\b|\bpasswd\s+-[a-zA-Z]*[ld]\b|\busermod\b[^\n]*\s-[a-zA-Z]*L/, why: 'deletes or locks a user' },
    { re: /\bdocker\s+(system\s+prune|volume\s+(rm|prune)|image\s+prune|container\s+prune|rm\s+-[a-zA-Z]*f|rmi\s+-[a-zA-Z]*f)/, why: 'deletes containers, images or volumes' },
    { re: /\bdocker\s+compose\b[^\n]*\bdown\b[^\n]*(-v\b|--volumes)/, why: 'deletes volumes' },
    { re: /\bkubectl\s+(delete|drain|cordon|scale\b[^\n]*--replicas[= ]0)\b|\bhelm\s+(uninstall|delete)\b/, why: 'deletes or stops Kubernetes workloads' },
    { re: />\s*\/etc\/(passwd|shadow|group|gshadow|sudoers|fstab|hosts|resolv\.conf|ssh\/sshd_config)\b/, why: 'overwrites a system file' },
    { re: /\b(mv|cp)\s+[^\n]*\s\/(?:\s|$)|\bmv\s+[^\n]*\s\/dev\/null\b/, why: 'moves files onto the root folder or into nothing' },
    { re: /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da|k|fi)?sh\b|\b(ba)?sh\s+<\s*\(\s*(curl|wget)\b/, why: 'runs a script downloaded from the internet' },
    { re: /\b(apt(-get)?|yum|dnf|zypper|pacman)\b[^\n]*\s(remove|purge|autoremove|erase|-R\w*)\b/, why: 'removes installed software' },
    { re: /\bsed\b[^\n]*\s-i[^\n]*\/etc\/(passwd|shadow|sudoers|fstab|ssh\/sshd_config)\b/, why: 'edits a system file in place' },
    // A one-line program can do anything at all, and what it does can't be read from patterns
    {
        re: /(^|[;&|(`]\s*|\b(sudo|doas|env|exec|nohup|time|nice|setsid|xargs)\s+(-\S+\s+)*|\btimeout\s+(-\S+\s+)*\S+\s+|\s-exec(dir)?\s+|\b[A-Za-z_]\w*=\S*\s+)(\S*\/)?(python[\d.]*|pypy[\d.]*|perl[\d.]*|ruby|node|nodejs|deno|bun|php[\d.]*|lua[\d.]*|Rscript|bash|sh|zsh|dash|ksh|mksh|fish|busybox\s+sh)\s+(-\S+\s+)*-[a-zA-Z]*[ce]/,
        why: 'runs a one-line program, which can change or delete anything',
    },
    { re: /\bphp[\d.]*\s+(-\S+\s+)*-[a-zA-Z]*r\b/, why: 'runs a one-line program, which can change or delete anything' },
    { re: />\|?\s*\/(etc|usr|bin|sbin|boot|lib|lib32|lib64|var\/lib)(\/|\s|$)|\btee\b[^\n;|&]*\s\/(etc|usr|bin|sbin|boot|lib|lib32|lib64|var\/lib)\//, why: 'overwrites a system file' },
];

/**
 * Quotes and backslashes don't change what a shell runs: r''m, "rm" and \rm all run rm.
 * Rules are checked against the command as typed and with those removed.
 */
function unquoted(cmd: string): string {
    return cmd.replace(/\$'([^']*)'/g, '$1').replace(/\\(.)/g, '$1').replace(/['"]/g, '').replace(/\s+/g, ' ');
}

/** Why a command is dangerous, or null. Checked by pattern: a match means "ask harder", never "allowed". */
export function destructiveReason(cmd: string): string | null {
    const forms = [cmd, unquoted(cmd)];
    for (const d of DESTRUCTIVE) if (forms.some((f) => d.re.test(f))) return d.why;
    return null;
}

/** Commands whose effect is hard to read from their text: never remembered, shown with a warning. */
const OBSCURE = /\$\(|`|\beval\b|\bbase64\s+(-d|--decode)\b|\bxxd\s+-r\b|\\x[0-9a-f]{2}|\bsource\b|(^|[;&|(]\s*)\.\s+\S/i;
export const isObscure = (cmd: string) => OBSCURE.test(cmd);

/** Clearer reasons for common changes, shown in the approval window. */
const CHANGES: { re: RegExp; why: string }[] = [
    { re: /\btee\s+(-\S+\s+)*(?!\/dev\/null\b)[^\s|;&]/, why: 'writes to a file' },
    { re: /\|\s*(sudo\s+(-\S+\s+)*)?(\S*\/)?((ba|z|da|k|mk|fi)?sh|python[\d.]*|perl[\d.]*|ruby|node|php[\d.]*|lua[\d.]*)\b/, why: 'passes text to a program that runs it' },
    { re: /\b(sed|perl)\b[^\n;|&]*\s(-[a-zA-Z]*i|--in-place)/, why: 'edits a file in place' },
    { re: /\b(systemctl|service)\b[^\n;|&]*\s(stop|start|restart|reload|disable|enable|mask|unmask|kill|isolate|daemon-reload|set-default)\b/, why: 'changes a running service' },
];

/** Quoted strings can't redirect anything: drop them before looking for ">" */
const withoutQuoted = (cmd: string) => cmd.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");

/** Split at unquoted |, ||, &&, ; and newlines. Null for a lone & (background) or an unclosed quote. */
function pipelineParts(cmd: string): string[] | null {
    const parts: string[] = [];
    let cur = '';
    let q: string | null = null;
    for (let i = 0; i < cmd.length; i++) {
        const c = cmd[i];
        if (q) {
            if (c === '\\' && q === '"') (cur += c + (cmd[i + 1] ?? '')), i++;
            else {
                if (c === q) q = null;
                cur += c;
            }
            continue;
        }
        if (c === "'" || c === '"') (q = c), (cur += c);
        else if (c === '\\') (cur += c + (cmd[i + 1] ?? '')), i++;
        else if (c === '|' || c === ';' || c === '\n') {
            if (cmd[i + 1] === '|') i++;
            parts.push(cur), (cur = '');
        } else if (c === '&') {
            if (cmd[i + 1] !== '&') return null;
            i++, parts.push(cur), (cur = '');
        } else cur += c;
    }
    if (q) return null;
    parts.push(cur);
    return parts;
}

/**
 * True when every part of a pipeline is on the read-only list with allowed options.
 * Output may go to /dev/null or the other stream; a glob is allowed only in a path
 * (it expands to names that start with "/" or "./", so never to an option).
 */
export function readsOnly(cmd: string): boolean {
    const s = cmd.replace(/(^|\s)(\d?|&)>\s*\/dev\/null(?=\s|$)/g, '$1').replace(/(^|\s)\d?>&[12](?=\s|$)/g, '$1');
    if (/[<>`]|\$\(/.test(withoutQuoted(s))) return false;
    const parts = pipelineParts(s);
    if (!parts) return false;
    return parts.every((p) => {
        const w = p.trim().replace(/(^|\s)(\.?\/[^\s'"]*)/g, (_m, a: string, b: string) => a + b.replace(/[*?]/g, 'x'));
        if (!w) return false;
        try {
            checkReadonly(w);
            return true;
        } catch {
            return false;
        }
    });
}

/**
 * Why an AI task must ask before running this command, or null. Only commands the
 * read-only rules accept run without asking; anything else may change something.
 */
export function needsApproval(cmd: string): string | null {
    const danger = destructiveReason(cmd);
    if (danger) return danger;
    if (isObscure(cmd)) return 'hides what it runs';
    if (readsOnly(cmd)) return null;
    const plain = withoutQuoted(cmd);
    if (/>/.test(plain.replace(/(^|\s)(\d?|&)>\s*\/dev\/null(?=\s|$)/g, '').replace(/\d?>&[12]/g, ''))) return 'writes to a file';
    const forms = [plain, unquoted(plain)];
    for (const c of CHANGES) if (forms.some((f) => c.re.test(f))) return c.why;
    return 'may change something: it isn’t on ShellLeap’s list of read-only commands';
}

/** Single-quote one argument for a POSIX shell. */
export function shellQuote(arg: string): string {
    if (/^[A-Za-z0-9_\/.,:=@%+-]+$/.test(arg)) return arg;
    return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** What a model is allowed to type at a prompt: one line, no control characters. */
export function sanitizeForPrompt(cmd: string): string {
    let s = cmd.replace(/^```[a-z]*\s*|\s*```$/g, '').trim();
    // Multi-line answers: join continuation lines, otherwise keep the first command only
    s = s.replace(/\s*\\\r?\n\s*/g, ' ');
    s = s.split(/\r?\n/)[0] ?? '';
    // eslint-disable-next-line no-control-regex
    s = s.replace(/[\x00-\x1f\x7f\x9b]/g, '');
    return s.trim();
}

/**
 * Bash, when interactive, rewrites "!" followed by a word from the history before running
 * a line: `echo hi!ls` runs whatever was last typed starting with ls. A command typed into
 * a person's terminal must run as approved, so a "!" that could expand (outside single
 * quotes, followed by something other than a space, "=", "(" or a closing quote) refuses it.
 */
export function historyExpansionRisk(cmd: string): boolean {
    // ^old^new at the start is history substitution too
    if (/^\s*\^/.test(cmd)) return true;
    // $'...' takes \' inside, which this scan doesn't model: any "!" with it is refused
    if (cmd.includes("$'") && cmd.includes('!')) return true;
    let quote: '' | "'" | '"' = '';
    for (let i = 0; i < cmd.length; i++) {
        const c = cmd[i];
        if (quote === "'") {
            if (c === "'") quote = '';
            continue;
        }
        if (c === '\\') {
            i++;
            continue;
        }
        if (c === "'" && !quote) quote = "'";
        else if (c === '"') quote = quote ? '' : '"';
        else if (c === '!') {
            const next = cmd[i + 1];
            if (next === undefined || /\s/.test(next) || next === '=' || next === '(') continue;
            if (next === '"' && quote === '"') continue;
            return true;
        }
    }
    // Ended inside a quote: the line isn't what it seems, so a "!" anywhere is refused
    return !!quote && cmd.includes('!');
}

export const HISTORY_EXPANSION_MESSAGE = 'The command has a "!" that bash would replace with something from the terminal’s history before running it, so it wouldn’t run as shown. Write it without "!" (for example, put that part in single quotes).';

export type AnswerPart =
    | { t: 'text'; s: string }
    /** `insert` is set when the block is one command that can be typed at a prompt. */
    | { t: 'code'; s: string; insert?: string; danger?: string | null };

/**
 * Splits a model's answer into prose and fenced command blocks. Everything stays plain
 * text; a block is offered for the prompt only when it is a single line once
 * backslash-continuations are joined, so inserting it can never run anything.
 */
export function splitAnswer(text: string): AnswerPart[] {
    const parts: AnswerPart[] = [];
    const fence = /```[^\n`]*\n([\s\S]*?)\n?```/g;
    let last = 0;
    for (let m = fence.exec(text); m; m = fence.exec(text)) {
        if (m.index > last) parts.push({ t: 'text', s: text.slice(last, m.index) });
        // eslint-disable-next-line no-control-regex
        const code = m[1].replace(/[\x00-\x08\x0b-\x1f\x7f\x9b]/g, '').replace(/\s+$/, '');
        if (code.trim()) {
            const joined = code.replace(/\s*\\\r?\n\s*/g, ' ').trim();
            // A "!" bash would expand from history can't be inserted: it wouldn't run as shown
            const one = !/\n/.test(joined) && !historyExpansionRisk(joined) ? sanitizeForPrompt(joined) : '';
            parts.push(one ? { t: 'code', s: code, insert: one, danger: destructiveReason(one) } : { t: 'code', s: code });
        }
        last = fence.lastIndex;
    }
    if (last < text.length) parts.push({ t: 'text', s: text.slice(last) });
    // Trim the blank lines that sat around each block
    return parts
        .map((p) => (p.t === 'text' ? { ...p, s: p.s.replace(/^\s*\n|\n\s*$/g, '') } : p))
        .filter((p) => p.t === 'code' || p.s.trim());
}

export class CommandRejected extends Error {}

/**
 * Split a command into words the way a shell would, refusing anything that could chain,
 * redirect or substitute: ; | & > < ` $ ( ) and newlines outside single quotes.
 */
export function splitWords(cmd: string): string[] {
    const words: string[] = [];
    let cur = '';
    let has = false;
    let i = 0;
    while (i < cmd.length) {
        const c = cmd[i];
        if (c === "'") {
            const end = cmd.indexOf("'", i + 1);
            if (end === -1) throw new CommandRejected('Unclosed quote');
            cur += cmd.slice(i + 1, end);
            has = true;
            i = end + 1;
            continue;
        }
        if (c === '"') {
            let j = i + 1;
            while (j < cmd.length && cmd[j] !== '"') {
                if (cmd[j] === '$' || cmd[j] === '`') throw new CommandRejected('Expansion inside quotes is not allowed');
                if (cmd[j] === '\\' && j + 1 < cmd.length) {
                    cur += cmd[j + 1];
                    j += 2;
                    continue;
                }
                cur += cmd[j];
                j++;
            }
            if (j >= cmd.length) throw new CommandRejected('Unclosed quote');
            has = true;
            i = j + 1;
            continue;
        }
        if (c === '\\') {
            if (i + 1 < cmd.length && cmd[i + 1] !== '\n') cur += cmd[i + 1];
            has = true;
            i += 2;
            continue;
        }
        if (/[;|&><`$()\n\r{}*?\[\]~!]/.test(c)) throw new CommandRejected(`"${c}" is not allowed in a read-only command`);
        if (/\s/.test(c)) {
            if (has) words.push(cur);
            cur = '';
            has = false;
            i++;
            continue;
        }
        cur += c;
        has = true;
        i++;
    }
    if (has) words.push(cur);
    return words;
}

type ArgCheck = (args: string[]) => string | null;

/**
 * The options a read-only command may take, listed exactly. Anything else is refused:
 * GNU tools accept any unambiguous abbreviation of a long option (--compress-prog for
 * --compress-program), so blocking named options can't work; allowing named ones can.
 */
interface Spec {
    /** Short flags that take no value. */
    flags?: string;
    /** Short options that take a value (attached, -n5, or the next word). */
    vals?: string;
    /** Long options without a value. */
    long?: string[];
    /** Long options with a value (--opt=v or --opt v). */
    longVals?: string[];
    /** Legacy -20 counts (head, tail). */
    numeric?: boolean;
    /** Most words that aren't options (undefined: any number). */
    maxPositional?: number;
    /** The first word must be one of these (no options before it). */
    sub?: string[];
    /** Extra checks on the words that aren't options. */
    positional?: (p: string[]) => string | null;
}

function parse(spec: Spec, args: string[]): { positional: string[] } | string {
    const positional: string[] = [];
    let i = 0;
    if (spec.sub) {
        if (!args.length || !spec.sub.includes(args[0])) return `only ${spec.sub.join(', ')} are allowed, as the first word`;
        positional.push(args[0]);
        i = 1;
    }
    let ended = false;
    for (; i < args.length; i++) {
        const a = args[i];
        if (ended || a === '-' || !a.startsWith('-')) {
            positional.push(a);
            continue;
        }
        if (a === '--') {
            ended = true;
            continue;
        }
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const name = a.slice(2, eq < 0 ? undefined : eq);
            if (spec.long?.includes(name) && eq < 0) continue;
            if (spec.longVals?.includes(name)) {
                if (eq < 0) {
                    if (i + 1 >= args.length) return `option ${a} needs a value`;
                    i++;
                }
                continue;
            }
            return `option --${name} is not allowed`;
        }
        if (spec.numeric && /^-\d+$/.test(a)) continue;
        for (let j = 1; j < a.length; j++) {
            const c = a[j];
            if (spec.flags?.includes(c)) continue;
            if (spec.vals?.includes(c)) {
                if (j === a.length - 1) {
                    if (i + 1 >= args.length) return `option -${c} needs a value`;
                    i++;
                }
                break; // the rest of the word is the value
            }
            return `option -${c} is not allowed`;
        }
    }
    if (spec.maxPositional !== undefined && positional.length - (spec.sub ? 1 : 0) > spec.maxPositional) return 'too many arguments';
    return { positional };
}

const opts = (spec: Spec): ArgCheck => (args) => {
    const r = parse(spec, args);
    if (typeof r === 'string') return r;
    return spec.positional ? spec.positional(r.positional) : null;
};
const exactly = (...forms: string[][]): ArgCheck => (args) => (forms.some((f) => f.length === args.length && f.every((x, i) => x === args[i])) ? null : 'only these forms are allowed: ' + forms.map((f) => f.join(' ') || '(no arguments)').join('; '));
const any: ArgCheck = () => null;
const noArgs: ArgCheck = (args) => (args.length ? 'takes no arguments here' : null);

const GREP: Spec = {
    flags: 'iInvlLchHFEwxsaZT',
    vals: 'emABC',
    long: ['ignore-case', 'invert-match', 'files-with-matches', 'files-without-match', 'count', 'with-filename', 'no-filename', 'fixed-strings', 'extended-regexp', 'basic-regexp', 'word-regexp', 'line-regexp', 'no-messages', 'line-number', 'text', 'null'],
    longVals: ['regexp', 'max-count', 'after-context', 'before-context', 'context'],
};
const HEAD_TAIL: Spec = { flags: 'qv', vals: 'n', numeric: true, long: ['quiet', 'silent', 'verbose'], longVals: ['lines'] };
const NUMBERS = (p: string[]) => (p.every((x) => /^\d{1,4}$/.test(x)) ? null : 'only an interval and a count are allowed');

const GIT: Record<string, Spec> = {
    status: { flags: 'sb', long: ['short', 'branch', 'long', 'ignored'], maxPositional: 0 },
    log: { flags: '', vals: 'n', numeric: true, long: ['oneline', 'stat', 'shortstat', 'name-only', 'name-status', 'graph', 'decorate', 'all', 'no-merges', 'first-parent', 'reverse', 'abbrev-commit'], longVals: ['max-count', 'since', 'until', 'after', 'before', 'author', 'committer', 'grep', 'format', 'pretty', 'date'] },
    // Only file names and counts: a diff of a tracked .env would print it
    diff: { long: ['stat', 'shortstat', 'numstat', 'name-only', 'name-status', 'cached', 'staged'] },
    branch: { flags: 'arv', long: ['all', 'remotes', 'verbose', 'list', 'show-current', 'merged', 'no-merged'], maxPositional: 0 },
    tag: { flags: 'l', long: ['list'], longVals: ['sort', 'contains', 'points-at'] },
    remote: { flags: 'v', long: ['verbose'], maxPositional: 0 },
    'rev-parse': { long: ['abbrev-ref', 'show-toplevel', 'git-dir', 'is-inside-work-tree', 'short', 'verify', 'symbolic-full-name', 'show-prefix'] },
    describe: { long: ['tags', 'always', 'dirty', 'all', 'long'], longVals: ['abbrev', 'match'] },
    'ls-files': { flags: 'cdmoz', long: ['cached', 'deleted', 'modified', 'others', 'exclude-standard'] },
    blame: { flags: 'swe', vals: 'L', long: ['show-email', 'date'] },
};
function git(args: string[]): string | null {
    const sub = args[0];
    const spec = GIT[sub];
    if (!spec) return `only git ${Object.keys(GIT).join(', ')} are allowed, as the first word`;
    const r = parse(spec, args.slice(1));
    if (typeof r === 'string') return r;
    // rev:path reads a file around the denied list
    if (r.positional.some((a) => a.includes(':'))) return 'rev:path reads a file around the denied list';
    if (sub === 'diff' && !args.some((a) => /^--(stat|shortstat|numstat|name-only|name-status)$/.test(a))) return 'only git diff --stat, --name-only or --name-status are allowed';
    if (sub === 'tag' && r.positional.length && !args.some((a) => a === '-l' || a === '--list')) return 'git tag with a name creates a tag';
    return null;
}

/** BSD-style ps words, and the dash options, that never print environments. */
function ps(args: string[]): string | null {
    const BSD = new Set(['aux', 'auxf', 'auxww', 'auxwww', 'axu', 'ax', 'axjf', 'faux']);
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (BSD.has(a)) continue;
        if (/^-[eAfFlyHjw]+$/.test(a)) continue;
        if (/^-[eAfFlyHjw]*[opuUCgGq]$/.test(a) || /^--(sort|pid|ppid|user|format)$/.test(a)) {
            const v = args[++i];
            if (v === undefined) return `option ${a} needs a value`;
            if (/environ/i.test(v)) return 'showing process environments is not allowed';
            continue;
        }
        return `option ${a} is not allowed`;
    }
    return null;
}

/**
 * iproute2 takes any prefix of an object or command word (`ip link s` is `ip link set`,
 * `ip r fl` is `ip route flush`), so writes can't be blocked by name. Only these exact
 * object spellings are allowed, followed by nothing or by one exact read verb. Objects are
 * resolved by prefix in iproute2's own table order, which is why `a`, `l`, `r` and `n`
 * mean address, link, route and neighbour. xfrm is left out: its state lists keys.
 */
const IP_OBJECTS = new Set([
    'a', 'ad', 'addr', 'addre', 'addres', 'address',
    'l', 'li', 'lin', 'link',
    'r', 'ro', 'rou', 'rout', 'route',
    'ru', 'rul', 'rule',
    'n', 'ne', 'nei', 'neig', 'neigh', 'neighbor', 'neighbour',
    'maddr', 'maddress',
]);
const IP_OPTIONS = ['-4', '-6', '-s', '-d', '-c', '-br', '-brief', '-j', '-json', '-p', '-pretty', '-o', '-oneline', '-details', '-stats', '-color'];
function ip(args: string[]): string | null {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
        if (!IP_OPTIONS.includes(args[i])) return `option ${args[i]} is not allowed`;
        i++;
    }
    if (i >= args.length) return 'name what to show: ip addr, ip link, ip route';
    if (!IP_OBJECTS.has(args[i])) return `only ip address, link, route, rule, neigh and maddress are allowed, spelled out`;
    const verb = args[i + 1];
    if (verb === undefined) return null;
    if (!['show', 'list', 'get'].includes(verb)) return 'only show, list and get are allowed, spelled out';
    // Filters after the verb; an option there would be read by iproute2 as a global one
    if (args.slice(i + 2).some((a) => a.startsWith('-'))) return 'options go before the object';
    return null;
}

const KUBE_SECRET = /^secrets?$|^secrets?\/|(^|,)secrets?(,|\/|$)/i;

/** Read-only commands an agent may run with tier 1 access, with exactly the options allowed. */
const READONLY: Record<string, ArgCheck> = {
    ls: opts({ flags: 'aAlhrtSRdF1iInsgGoucXvp', long: ['all', 'almost-all', 'human-readable', 'reverse', 'recursive', 'directory', 'classify', 'inode', 'numeric-uid-gid', 'size', 'full-time'], longVals: ['sort', 'time-style', 'time'] }),
    cat: opts({ flags: 'nbAvETse', long: ['number', 'number-nonblank', 'show-all', 'show-ends', 'show-tabs', 'squeeze-blank', 'show-nonprinting'] }),
    // Byte and character slicing would let an agent read a secret a few characters at a
    // time, past redaction (which needs to see the whole value or its name)
    head: opts(HEAD_TAIL),
    tail: opts(HEAD_TAIL),
    wc: opts({ flags: 'lwcmL', long: ['lines', 'words', 'bytes', 'chars', 'max-line-length'] }),
    // No recursion (it reads files the denied-path check never sees), no -o or -P (slicing)
    grep: opts(GREP),
    egrep: opts(GREP),
    fgrep: opts(GREP),
    zgrep: opts(GREP),
    // find's expression isn't getopt: its words are matched exactly
    find: (args) => {
        const bad = ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls', '-files0-from', '-D'];
        const a = args.find((x) => bad.includes(x) || /^-(f|exec|ok)/.test(x) && !['-false', '-fstype'].includes(x));
        return a ? `${a} is not allowed` : null;
    },
    stat: opts({ flags: 'Lft', vals: 'c', long: ['dereference', 'file-system', 'terse'], longVals: ['format', 'printf'] }),
    file: opts({ flags: 'bLiNkzhs', long: ['brief', 'dereference', 'mime', 'mime-type', 'no-pad', 'keep-going'] }),
    du: opts({ flags: 'ahsxcLkmb', vals: 'd', long: ['all', 'human-readable', 'summarize', 'one-file-system', 'total', 'apparent-size'], longVals: ['max-depth'] }),
    df: opts({ flags: 'hTiHkPal', vals: 'tx', long: ['human-readable', 'print-type', 'inodes', 'all', 'local', 'si'], longVals: ['type', 'exclude-type', 'output'] }),
    free: opts({ flags: 'hmgkbtwl', long: ['human', 'mega', 'giga', 'kilo', 'total', 'wide'], maxPositional: 0 }),
    uptime: opts({ flags: 'ps', long: ['pretty', 'since'], maxPositional: 0 }),
    uname: opts({ flags: 'asnrvmpio', long: ['all'], maxPositional: 0 }),
    whoami: noArgs,
    id: opts({ flags: 'ugGnr', maxPositional: 1 }),
    hostname: noArgs,
    hostnamectl: exactly([], ['status']),
    ps,
    pgrep: opts({ flags: 'lafinxv', vals: 'uUgPs', maxPositional: 1 }),
    top: (args) => {
        const r = parse({ flags: 'bcHi', vals: 'npuw' }, args);
        if (typeof r === 'string') return r;
        return args.includes('-b') && args.some((a) => /^-[bcHi]*n/.test(a)) && !r.positional.length ? null : 'use top -b -n 1';
    },
    ss: opts({ flags: 'tulnpasx46eimoHrw', long: ['tcp', 'udp', 'listening', 'numeric', 'processes', 'all', 'summary', 'unix', 'extended', 'info', 'memory', 'options', 'no-header', 'resolve', 'raw'] }),
    netstat: opts({ flags: 'tulnpasrie46gW', long: ['tcp', 'udp', 'listening', 'numeric', 'program', 'all', 'statistics', 'route', 'interfaces', 'extend', 'groups', 'wide'] }),
    ip,
    lsblk: opts({ flags: 'afmpbdlJnS', vals: 'o', long: ['all', 'fs', 'perms', 'paths', 'bytes', 'nodeps', 'list', 'json', 'noheadings'], longVals: ['output'] }),
    lscpu: opts({ flags: 'J', long: ['json'], maxPositional: 0 }),
    lsof: opts({ flags: 'nPlRtUVwa', vals: 'pucig', long: [] }),
    mount: noArgs,
    findmnt: opts({ flags: 'lnrJDaAbu', vals: 'tTSO', long: ['list', 'noheadings', 'raw', 'json', 'df', 'all', 'ascii', 'bytes'], longVals: ['types', 'target', 'source', 'options', 'output'] }),
    date: opts({ flags: 'uR', vals: 'd', long: ['utc', 'rfc-email'], longVals: ['date'], positional: (p) => (p.every((x) => x.startsWith('+')) ? null : 'only a +FORMAT is allowed') }),
    timedatectl: exactly([], ['status'], ['show']),
    pwd: noArgs,
    which: opts({ flags: 'a' }),
    whereis: opts({ flags: 'bms' }),
    echo: opts({ flags: 'neE' }),
    journalctl: opts({
        flags: 'krxqaeb',
        vals: 'unpSUtgo',
        long: ['no-pager', 'reverse', 'catalog', 'quiet', 'all', 'pager-end', 'dmesg', 'boot', 'utc', 'no-hostname', 'list-boots', 'disk-usage', 'system', 'user', 'merge', 'no-full', 'full'],
        longVals: ['unit', 'user-unit', 'lines', 'since', 'until', 'priority', 'identifier', 'output', 'grep', 'facility'],
        maxPositional: 0,
    }),
    // No --host / --machine: those reach other servers with this one's keys
    systemctl: opts({ sub: ['status', 'is-active', 'is-enabled', 'is-failed', 'list-units', 'list-unit-files', 'list-timers', 'show', 'cat'], flags: 'alq', vals: 'pnt', long: ['all', 'no-pager', 'full', 'plain', 'no-legend', 'failed', 'user', 'system', 'quiet', 'value'], longVals: ['type', 'state', 'property', 'lines', 'output'] }),
    dmesg: opts({ flags: 'Ttkxr', vals: 'l', long: ['ctime', 'human', 'kernel', 'decode', 'raw', 'notime'], longVals: ['level', 'facility'], maxPositional: 0 }),
    docker: (args) => {
        const r = opts({ sub: ['ps', 'images', 'logs', 'stats', 'version', 'info', 'top', 'port'], flags: 'aqt', vals: 'n', long: ['all', 'quiet', 'no-trunc', 'timestamps', 'no-stream', 'details'], longVals: ['tail', 'since', 'until', 'format', 'filter', 'last'] })(args);
        if (r) return r;
        return args[0] === 'stats' && !args.includes('--no-stream') ? 'use docker stats --no-stream' : null;
    },
    kubectl: opts({
        sub: ['get', 'describe', 'logs', 'top', 'version', 'explain', 'api-resources'],
        flags: 'A',
        vals: 'nolc',
        long: ['all-namespaces', 'show-labels', 'no-headers', 'previous', 'timestamps', 'show-kind'],
        longVals: ['namespace', 'output', 'selector', 'container', 'tail', 'since', 'sort-by', 'field-selector', 'label-columns'],
        positional: (p) => (p.some((x) => KUBE_SECRET.test(x)) ? 'secrets are not allowed' : null),
    }),
    git,
    'dpkg-query': opts({ flags: 'lWLs', vals: 'f', long: ['list', 'show', 'listfiles', 'status', 'search'], longVals: ['showformat'] }),
    dpkg: (args) => (args.every((a) => /^-(l|L|s|S|p)$|^--(list|listfiles|status|search|print-avail)$/.test(a) || !a.startsWith('-')) && args.some((a) => a.startsWith('-')) ? null : 'only query options are allowed'),
    // Query letters only; rpm's long options include --eval and --pipe, which run code
    rpm: (args) => (args.length && /^-q[aifliRcdsp]*$/.test(args[0]) && args.slice(1).every((a) => !a.startsWith('-')) ? null : 'only rpm -q (with query letters, then package names) is allowed'),
    apt: opts({ sub: ['list', 'show', 'policy', 'search'], long: ['installed', 'upgradable', 'all-versions'] }),
    'apt-cache': opts({ sub: ['show', 'policy', 'search', 'depends', 'rdepends', 'showpkg', 'madison', 'stats'], long: ['names-only', 'full', 'installed'] }),
    nginx: exactly(['-t'], ['-T'], ['-v'], ['-V']),
    sort: opts({ flags: 'nrhubfVMgdi', vals: 'kt', long: ['numeric-sort', 'reverse', 'human-numeric-sort', 'unique', 'ignore-case', 'version-sort', 'month-sort', 'general-numeric-sort', 'stable', 'ignore-leading-blanks', 'dictionary-order'], longVals: ['key', 'field-separator'] }),
    uniq: opts({ flags: 'cduiz', vals: 'fsw', long: ['count', 'repeated', 'unique', 'ignore-case'], maxPositional: 1 }),
    md5sum: opts({ flags: 'bt' }),
    sha256sum: opts({ flags: 'bt' }),
    sha1sum: opts({ flags: 'bt' }),
    readlink: opts({ flags: 'femnqsvz' }),
    realpath: opts({ flags: 'eLPmsqz' }),
    basename: opts({ flags: 'az', vals: 's' }),
    dirname: opts({ flags: 'z' }),
    getent: (args) => (args.length >= 1 && args.length <= 2 && ['passwd', 'group', 'hosts', 'services', 'protocols', 'networks', 'ahosts', 'ahostsv4', 'ahostsv6'].includes(args[0]) && !args.slice(1).some((a) => a.startsWith('-')) ? null : 'only getent passwd, group, hosts and similar are allowed'),
    last: opts({ flags: 'aiFwx', vals: 'n', numeric: true }),
    w: opts({ flags: 'hsi', maxPositional: 1 }),
    who: opts({ flags: 'abHlmqruT', maxPositional: 0 }),
    vmstat: opts({ flags: 'aSsdDtw', vals: 'S', positional: NUMBERS }),
    iostat: opts({ flags: 'cdhkmNtxyz', positional: NUMBERS }),
    nproc: noArgs,
    lsmod: noArgs,
    sysctl: opts({ flags: 'anNe', long: ['all', 'values', 'names'], positional: (p) => (p.some((x) => x.includes('=')) ? 'only reading sysctl values is allowed' : null) }),
    zcat: opts({}),
    tac: opts({}),
    nl: opts({}),
    column: opts({ flags: 'tx', vals: 's' }),
    openssl: (args) => {
        if (args.length === 1 && args[0] === 'version') return null;
        if (args[0] !== 'x509') return 'only openssl x509 and version are allowed';
        const ok = ['-noout', '-text', '-dates', '-subject', '-issuer', '-fingerprint', '-serial', '-enddate', '-startdate', '-ext', '-nameopt', '-sha256'];
        for (let i = 1; i < args.length; i++) {
            if (args[i] === '-in' || args[i] === '-inform' || args[i] === '-ext' || args[i] === '-nameopt') i++;
            else if (!ok.includes(args[i])) return `option ${args[i]} is not allowed`;
        }
        return null;
    },
};

/** Check a command for tier 1. Returns the quoted command to run, or throws why not. */
export function checkReadonly(cmd: string): string {
    const words = splitWords(cmd.trim());
    if (!words.length) throw new CommandRejected('Empty command');
    let [prog, ...args] = words;
    if (prog === 'sudo') throw new CommandRejected('sudo is not allowed in a read-only command');
    const name = prog.split('/').pop() || prog;
    if (prog.includes('/') && !/^\/(usr\/)?(s)?bin\//.test(prog)) throw new CommandRejected('Run programs by name, not by path');
    const rule = READONLY[name];
    if (!rule) throw new CommandRejected(`${name} is not on the read-only list`);
    const why = rule(args);
    if (why) throw new CommandRejected(`${name}: ${why}`);
    return [name, ...args].map(shellQuote).join(' ');
}

export const READONLY_COMMANDS = Object.keys(READONLY).sort();

/**
 * Words of a checked command that might name files, for the denied-path check: every
 * argument, the value of --opt=value, and the value attached to a short option (-fFILE).
 * Words that don't name an existing file are skipped by the check, so this can be generous.
 */
export function pathArguments(cmd: string): string[] {
    const [, ...args] = splitWords(cmd.trim());
    const out: string[] = [];
    for (const a of args) {
        if (!a.startsWith('-')) out.push(a);
        else if (a.startsWith('--')) {
            if (a.includes('=')) out.push(a.slice(a.indexOf('=') + 1));
        } else if (a.length > 2) out.push(a.slice(2));
    }
    return out.filter(Boolean);
}
