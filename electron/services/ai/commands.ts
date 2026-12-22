/**
 * Rules about shell commands that an agent or a model proposes. None of these decide on
 * their own that something may run: they decide how much approval it needs.
 */

import { posix } from 'path';
import { deniedReason, leadsElsewhere } from './policy';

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

/** Wildcards that can match nothing but logs and well-known settings without secrets. */
const READABLE_GLOB = /\/(?!\.)[^/]*\.log$|^\/var\/log\/|^\/etc\/[a-z-]*[*?][a-z-]*release$|^\/etc\/((nginx|apache2|httpd)\/(sites-enabled|sites-available|conf\.d|conf-enabled|mods-enabled)|cron\.[a-z]+|logrotate\.d|apt\/sources\.list\.d)\/(?!\.)[^/]*$/;

/**
 * True when every part of a pipeline is on the read-only list with allowed options.
 * Output may go to /dev/null; a glob is allowed only in a path
 * (it expands to names that start with "/" or "./", so never to an option).
 */
export function readsOnly(cmd: string): boolean {
    const toNull = /(^|\s)(?:(\d?)|&)>\s*\/dev\/null(?=\s|$)/g;
    const s = cmd.replace(toNull, '$1');
    // csh reads 2>/dev/null as the word "2" and then a redirect (and 2>&1 as writing to a file named 1)
    const inCsh = pipelineParts(cmd.replace(toNull, (_m, a: string, n = '') => a + n));
    if (/[<>`]|\$\(/.test(withoutQuoted(s))) return false;
    const parts = pipelineParts(s);
    if (!parts || !inCsh) return false;
    return parts.every((p, i) => {
        const globs: string[] = [];
        const w = p.replace(/^ +| +$/g, '').replace(/(^|\s)(\.?\/[^\s'"]*)/g, (_m, a: string, b: string) => {
            if (/[*?]/.test(b)) globs.push(b);
            return a + b.replace(/[*?]/g, 'x');
        });
        if (!w) return false;
        // This text is typed as it is, not quoted again: only what every Unix shell reads the same way
        if (/\\["'$`\\!]/.test(w) || /(^|\s)=/.test(w) || !/^[\p{L}\p{M}\p{N}_/.,:=@%+\-' ]*$/u.test(withoutQuoted(w))) return false;
        try {
            checkReadonly(w);
            // There is no server to ask here, so names decide: nothing that can hold secrets, and
            // a wildcard for a command that prints contents only when it can match nothing but logs
            // An extra word changes what these do: they would set the name or the clock
            if (/^\s*(hostname|date)\s/.test(inCsh[i])) checkReadonly(inCsh[i].trim());
            // In a person's tab these two can open a pager, which is another program
            if (/^(journalctl|systemctl)( |$)/.test(w) && !splitWords(w).includes('--no-pager')) return false;
            // Names, sizes and dates of a file aren't its contents
            if (/^(ls|stat|du|df|find)( |$)/.test(w)) return true;
            for (const a of pathArguments(w)) {
                const full = posix.join('/', a);
                if (deniedReason(full)) return false;
                if (!listsOnly(w) && (leadsElsewhere(full) || a.split('/').includes('..'))) return false;
            }
            return listsOnly(w) || globs.every((g) => READABLE_GLOB.test(g));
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
    // zsh and tcsh replace a leading "="
    if (/^(?!=)[A-Za-z0-9_\/.,:=@%+-]+$/.test(arg)) return arg;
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
 * Text that shellQuote keeps whole in every Unix shell: sh, bash, zsh, dash, BusyBox, csh, fish.
 * They differ on a backslash before a quote or at the end, a line break and "!", so those are out.
 */
export function quotesHold(word: string): boolean {
    return /^[\p{L}\p{M}\p{N}\p{S} _/.,:=@%+\-"'#$&()*;<>?[\]^`{|}~\\]*$/u.test(word) && !/\\('|$)/.test(word);
}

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
        if (c === ' ' || c === '\t') {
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

/**
 * A word that isn't an option: plain ASCII letters, digits, spaces and _ / . , : = @ % + -
 * It never starts with "-" (an option), or with "=" or "%" (which some shells replace).
 */
const PLAIN = /^(?![-=%])[A-Za-z0-9 _/.,:=@%+-]+$/;
const COUNT = /^\d{1,6}$/;

/**
 * What one read-only command accepts. Everything not named here is refused. To keep this list
 * safe, a command belongs in it only if no option or word given here can make it write a file,
 * start another program, or read its options or settings from a file named in the command.
 */
interface Rule {
    /** Letters that take no value. They may be joined: -la. */
    flags?: string;
    /** Options that take a value, and what the value must look like: "-n 5", "-n5" (numbers only) or "--since=today". */
    values?: Record<string, RegExp>;
    /** Long options that take no value, spelled in full. */
    long?: string[];
    /** The first word must be one of these. */
    sub?: string[];
    /** Accepts -20 as a number of lines. */
    dashCount?: boolean;
    /** Most words that aren't options. None unless set. */
    words?: number;
    /** What those words must look like, when not PLAIN. */
    word?: RegExp;
}
const ANY = Infinity;

/** Every read-only command, with everything it accepts. */
const READONLY: Record<string, Rule> = {
    // Names, sizes and dates
    ls: { flags: 'aAlhrtSRd1Fins', words: ANY },
    stat: { words: ANY },
    du: { flags: 'ahsxckm', values: { '-d': COUNT, '--max-depth': COUNT }, words: ANY },
    df: { flags: 'hTikP', words: ANY },
    find: { values: { '-maxdepth': COUNT, '-type': /^[fdl]$/, '-name': PLAIN, '-iname': PLAIN, '-size': /^[+-]?\d{1,6}[ckMG]?$/, '-mtime': /^[+-]?\d{1,6}$/, '-mmin': /^[+-]?\d{1,6}$/ }, words: ANY },
    // What is in a file. No option prints part of a line: that could cut a secret so redaction misses it
    cat: { flags: 'n', words: ANY },
    head: { flags: 'q', values: { '-n': COUNT }, dashCount: true, words: ANY },
    tail: { flags: 'q', values: { '-n': COUNT }, dashCount: true, words: ANY },
    wc: { flags: 'lwc', words: ANY },
    grep: { flags: 'ivnclwHhxsF', values: { '-A': COUNT, '-B': COUNT, '-C': COUNT, '-m': COUNT }, words: ANY },
    // The system
    free: { flags: 'hmgk' },
    uptime: { flags: 'ps' },
    uname: { flags: 'asrmn' },
    nproc: {},
    lscpu: {},
    lsblk: { flags: 'fp' },
    hostname: {},
    // Only +FORMAT: a bare number sets the clock
    date: { flags: 'u', words: 1, word: /^\+[A-Za-z0-9 _/.,:%+-]+$/ },
    pwd: {},
    whoami: {},
    id: { flags: 'ugGn', words: 1 },
    w: {},
    who: {},
    last: { values: { '-n': COUNT }, dashCount: true },
    // Network
    ss: { flags: 'tulnpas' },
    netstat: { flags: 'tulnpar' },
    // Services and logs. No systemctl show or cat: units can hold passwords
    systemctl: { sub: ['status', 'is-active', 'is-enabled', 'is-failed', 'list-units', 'list-timers'], flags: 'al', values: { '-n': COUNT, '--lines': COUNT, '--type': /^[a-z]+$/, '--state': /^[a-z]+$/ }, long: ['--no-pager', '--all', '--full', '--failed'], words: ANY },
    journalctl: { flags: 'rkx', values: { '-u': PLAIN, '--unit': PLAIN, '-n': COUNT, '--lines': COUNT, '--since': PLAIN, '--until': PLAIN, '-p': /^[a-z0-7]+$/, '--priority': /^[a-z0-7]+$/ }, long: ['--no-pager', '--reverse'] },
    dmesg: { flags: 'T' },
};

/** Commands accepted only word for word: their options are words, or can print environments. */
const EXACT = new Set([
    'ps aux', 'ps auxww', 'ps ax', 'ps -e', 'ps -ef',
    ...['ip', 'ip -br', 'ip -4', 'ip -6'].flatMap((ip) => ['a', 'addr', 'address', 'link', 'r', 'route', 'neigh'].flatMap((x) => [`${ip} ${x}`, `${ip} ${x} show`])),
]);

/** Why these arguments aren't accepted, or null. Each argument is looked at once, from left to right. */
function refusedArgument(rule: Rule, args: string[]): string | null {
    let i = 0;
    let words = 0;
    if (rule.sub && !rule.sub.includes(args[i++] ?? '')) return `only ${rule.sub.join(', ')} are allowed, as the first word`;
    for (; i < args.length; i++) {
        const a = args[i];
        if (!a.startsWith('-')) {
            if (!(rule.word ?? PLAIN).test(a)) return 'only plain letters, digits, spaces and _ / . , : = @ % + - are allowed in a read-only command';
            if (++words > (rule.words ?? 0)) return 'too many arguments';
            continue;
        }
        if (rule.long?.includes(a) || (rule.dashCount && COUNT.test(a.slice(1)))) continue;
        if (/^-[A-Za-z0-9]+$/.test(a) && [...a.slice(1)].every((c) => rule.flags?.includes(c))) continue;
        // An option with a value: "--opt=value", "-n5", or the next argument
        const m = /^(--[a-z-]+)=(.*)$/.exec(a) ?? /^(-[A-Za-z])(\d+)$/.exec(a);
        const name = m ? m[1] : a;
        const shape = rule.values && Object.hasOwn(rule.values, name) ? rule.values[name] : undefined;
        if (!shape) return `option ${name} is not allowed`;
        const value = m ? m[2] : args[++i];
        if (value === undefined || !shape.test(value)) return `option ${name} needs a plain value`;
    }
    return null;
}

/** Check a command for tier 1. Returns the quoted command to run, or throws why not. */
export function checkReadonly(cmd: string): string {
    if (cmd.includes('\\')) throw new CommandRejected('A read-only command can’t have a backslash');
    const words = splitWords(cmd.trim());
    if (!words.length) throw new CommandRejected('Empty command');
    const [name, ...args] = words;
    if (words.some((w) => w.includes(' ')) || !EXACT.has(words.join(' '))) {
        if (!Object.hasOwn(READONLY, name)) throw new CommandRejected(name === 'ps' || name === 'ip' ? `only these forms of ${name} are allowed: ${[...EXACT].filter((x) => x.startsWith(name + ' ')).join(', ')}` : `${name} is not on the read-only list`);
        const why = refusedArgument(READONLY[name], args);
        if (why) throw new CommandRejected(`${name}: ${why}`);
    }
    // Always true for what was accepted above; kept so a later change to the rules can't loosen it
    if (!words.every(quotesHold)) throw new CommandRejected('That text is not allowed in a read-only command');
    return words.map(shellQuote).join(' ');
}

/** Programs that show names, sizes and states, never what is inside a file. */
const LISTS_ONLY = new Set(['ls', 'find', 'stat', 'du', 'df', 'wc']);
export const listsOnly = (cmd: string): boolean => LISTS_ONLY.has((splitWords(cmd.trim())[0] ?? '').split('/').pop() ?? '');

/** On the BSDs, ps -e adds each process's environment instead of listing every process. */
export const printsEnvironmentOnBsd = (cmd: string): boolean => {
    const [prog, ...args] = splitWords(cmd.trim());
    return prog?.split('/').pop() === 'ps' && args.some((a) => /^-[a-zA-Z]*e/.test(a));
};

export const READONLY_COMMANDS = [...Object.keys(READONLY), 'ps', 'ip'].sort();

/**
 * Words of a checked command that might name files, for the denied-path check: every
 * argument, the value of --opt=value, and the value attached to a short option (-fFILE).
 * Words that don't name an existing file are skipped by the check, so this can be generous.
 */
export function pathArguments(cmd: string): string[] {
    const [, ...args] = splitWords(cmd.trim());
    const out: string[] = [];
    let ended = false;
    for (const a of args) {
        if (ended || !a.startsWith('-')) out.push(a);
        else if (a === '--') ended = true;
        else if (a.startsWith('--')) {
            if (a.includes('=')) out.push(a.slice(a.indexOf('=') + 1));
        } else if (a.length > 2) out.push(a.slice(2));
    }
    return out.filter(Boolean);
}
