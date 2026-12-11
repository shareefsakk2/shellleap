/**
 * Rules about shell commands that an agent or a model proposes. None of these decide on
 * their own that something may run: they decide how much approval it needs.
 */

/** Commands that can destroy data or take a server down. Always shown in red, always asked. */
const DESTRUCTIVE: { re: RegExp; why: string }[] = [
    { re: /\brm\s+(-[a-zA-Z]*[rRf][a-zA-Z]*\s+|--recursive\b|--force\b)/, why: 'deletes files recursively or by force' },
    { re: /\bfind\b[^\n]*\s-(delete|exec\s+rm)\b/, why: 'deletes files found by find' },
    { re: /\b(dd)\b[^\n]*\bof=/, why: 'writes raw data to a file or disk' },
    { re: /\bmkfs(\.\w+)?\b|\bmke2fs\b|\bwipefs\b|\bfdisk\b|\bparted\b|\bsgdisk\b/, why: 'formats or repartitions a disk' },
    { re: />\s*\/dev\/(sd|nvme|vd|xvd|hd|mmcblk)/, why: 'writes over a disk device' },
    { re: /\b(shutdown|reboot|halt|poweroff)\b|\binit\s+[06]\b|\bsystemctl\s+(reboot|poweroff|halt|kexec)\b/, why: 'shuts down or restarts the server' },
    { re: /\b(drop|truncate)\s+(table|database|schema)\b/i, why: 'deletes a database or table' },
    { re: /\bdelete\s+from\s+\w+\s*(;|$)/i, why: 'deletes every row in a table' },
    { re: /\bchmod\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)?0?777\b/, why: 'makes files writable by everyone' },
    { re: /\bchown\s+-[a-zA-Z]*R/, why: 'changes ownership recursively' },
    { re: /\biptables\s+(-F|--flush)\b|\bnft\s+flush\b|\bufw\s+(disable|reset)\b/, why: 'removes firewall rules' },
    { re: /\bgit\s+push\b[^\n]*(\s-f\b|--force)/, why: 'force-pushes over remote history' },
    { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f)/, why: 'throws away uncommitted work' },
    { re: /\bkill(all)?\s+(-9\s+|-KILL\s+)?(-1|1)\b/, why: 'kills every process or init' },
    { re: /:\(\)\s*\{\s*:\|:&\s*\};:/, why: 'fork bomb' },
    { re: /\bcrontab\s+-r\b/, why: 'removes all scheduled jobs' },
    { re: /\b(userdel|deluser|groupdel)\b/, why: 'deletes a user or group' },
    { re: /\bdocker\s+(system\s+prune|volume\s+(rm|prune)|rm\s+-f)/, why: 'deletes containers or volumes' },
    { re: /\bkubectl\s+delete\b/, why: 'deletes Kubernetes resources' },
    { re: />\s*\/etc\/(passwd|shadow|sudoers|fstab|hosts)\b/, why: 'overwrites a system file' },
    { re: /\bmv\s+[^\n]*\s\/(?:\s|$)/, why: 'moves files onto the root folder' },
    { re: /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, why: 'runs a script downloaded from the internet' },
];

export function destructiveReason(cmd: string): string | null {
    for (const d of DESTRUCTIVE) if (d.re.test(cmd)) return d.why;
    return null;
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

const noneOf = (...bad: (string | RegExp)[]): ArgCheck => (args) => {
    for (const a of args) {
        for (const b of bad) {
            if (typeof b === 'string' ? a === b || a.startsWith(b + '=') : b.test(a)) return `option ${a} is not allowed`;
        }
    }
    return null;
};
const firstIn = (...ok: string[]): ArgCheck => (args) => {
    const sub = args.find((a) => !a.startsWith('-'));
    return sub && ok.includes(sub) ? null : `only ${ok.join(', ')} are allowed`;
};
const all = (...checks: ArgCheck[]): ArgCheck => (args) => {
    for (const c of checks) {
        const r = c(args);
        if (r) return r;
    }
    return null;
};
const any: ArgCheck = () => null;
const noArgs: ArgCheck = (args) => (args.length ? 'takes no arguments here' : null);

const NO_RECURSE: (string | RegExp)[] = ['-r', '-R', '--recursive', '--dereference-recursive', /^-[a-zA-Z]*[rR]/, /^(-d|--directories)(=recurse)?$/, '--include', '--exclude-dir'];

/** Read-only commands an agent may run with tier 1 access, with their argument rules. */
const READONLY: Record<string, ArgCheck> = {
    ls: any,
    cat: any,
    // Byte and character slicing would let an agent read a secret a few characters at a
    // time, past redaction (which needs to see the whole value or its name)
    head: noneOf('-c', '--bytes', /^-[a-zA-Z]*c/),
    tail: noneOf('-f', '-F', '--follow', /^-[a-zA-Z]*[fF]/, '-c', '--bytes', /^-[a-zA-Z]*c/),
    wc: any,
    // Recursive search would read files the denied-path check never sees
    grep: noneOf(...NO_RECURSE, '-o', '--only-matching', '-P', '--perl-regexp', /^-[a-zA-Z]*[oP]/),
    egrep: noneOf(...NO_RECURSE, '-o', '--only-matching', '-P', '--perl-regexp', /^-[a-zA-Z]*[oP]/),
    fgrep: noneOf(...NO_RECURSE, '-o', '--only-matching', '-P', '--perl-regexp', /^-[a-zA-Z]*[oP]/),
    zgrep: noneOf(...NO_RECURSE, '-o', '--only-matching', '-P', '--perl-regexp', /^-[a-zA-Z]*[oP]/),
    find: noneOf('-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls'),
    stat: any,
    file: noneOf('-C', '--compile'),
    du: any,
    df: any,
    free: any,
    uptime: any,
    uname: any,
    whoami: noArgs,
    id: any,
    hostname: noArgs,
    hostnamectl: firstIn('status'),
    // BSD-style "e" prints each process's environment
    ps: (args) => ((args[0] && !args[0].startsWith('-') && /e/.test(args[0])) || args.some((a) => /^-[a-zA-Z]*E|environ/.test(a)) ? 'showing process environments is not allowed' : null),
    pgrep: any,
    top: (args) => (args.includes('-b') ? null : 'use top -b -n 1'),
    ss: noneOf('-K', '--kill'),
    netstat: any,
    ip: (args) => (args.some((a) => /^(add|del|delete|set|flush|change|replace|append|prepend|exec|netns)$/.test(a)) ? 'only show commands are allowed' : null),
    lsblk: any,
    lscpu: any,
    lsof: any,
    mount: noArgs,
    findmnt: any,
    date: noneOf('-s', '--set'),
    timedatectl: firstIn('status', 'show'),
    pwd: noArgs,
    which: any,
    whereis: any,
    echo: any,
    journalctl: noneOf('--vacuum-size', '--vacuum-time', '--vacuum-files', '--rotate', '--flush', '--relinquish-var', '--smart-relinquish-var', '--setup-keys', '--update-catalog', '-f', '--follow'),
    systemctl: firstIn('status', 'is-active', 'is-enabled', 'is-failed', 'list-units', 'list-unit-files', 'list-timers', 'show', 'cat'),
    dmesg: noneOf('-c', '-C', '--clear', '--read-clear', '-D', '--console-off', '-E', '--console-on', '-n', '--console-level', '-w', '--follow'),
    docker: all(firstIn('ps', 'images', 'logs', 'stats', 'version', 'info', 'top', 'port'), noneOf('-f', '--follow')),
    kubectl: all(firstIn('get', 'describe', 'logs', 'top', 'version', 'explain', 'api-resources'), noneOf('-f', '--follow', '-w', '--watch', /^secrets?(\/|$)/i, /(^|,)secrets?(,|$)/i)),
    git: all(firstIn('status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse', 'describe', 'tag', 'ls-files', 'blame'), noneOf('-c', '--exec-path', '-d', '-D', '-m', '-M', '--delete', '--move', 'add', 'remove', 'rm', 'rename', 'set-url', '--output', /^--ext-diff/, /^--textconv/), (args) => (args.some((a) => !a.startsWith('-') && a.includes(':')) ? 'rev:path reads a file around the denied list' : null)),
    'dpkg-query': any,
    dpkg: (args) => (args.every((a) => /^-(l|L|s|S|p)$|^--(list|listfiles|status|search|print-avail)$/.test(a) || !a.startsWith('-')) && args.some((a) => a.startsWith('-')) ? null : 'only query options are allowed'),
    rpm: (args) => (args.some((a) => /^-q/.test(a)) && !args.some((a) => /^-(e|i|U|F)|^--(erase|install|upgrade|freshen|import|rebuilddb)/.test(a)) ? null : 'only rpm -q is allowed'),
    apt: firstIn('list', 'show', 'policy', 'search'),
    'apt-cache': any,
    nginx: (args) => (args.length === 1 && (args[0] === '-t' || args[0] === '-T' || args[0] === '-v' || args[0] === '-V') ? null : 'only nginx -t, -T, -v are allowed'),
    sort: noneOf('-o', '--output', '--compress-program'),
    uniq: (args) => (args.filter((a) => !a.startsWith('-')).length > 1 ? 'uniq with an output file is not allowed' : null),
    md5sum: any,
    sha256sum: any,
    sha1sum: any,
    readlink: any,
    realpath: any,
    basename: any,
    dirname: any,
    getent: noneOf('shadow', 'gshadow'),
    last: any,
    w: any,
    who: any,
    vmstat: any,
    iostat: any,
    nproc: noArgs,
    lsmod: noArgs,
    sysctl: (args) => (args.some((a) => a.includes('=') || a === '-w' || a === '--write' || a === '-p' || a === '--load' || a === '--system') ? 'only reading sysctl values is allowed' : null),
    zcat: any,
    tac: any,
    nl: any,
    column: any,
    jq: noneOf('--rawfile', '--slurpfile', '-L'),
    openssl: (args) => (args[0] === 'x509' || (args[0] === 's_client' && args.includes('-connect')) || args[0] === 'version' ? (args.includes('-out') ? 'writing output files is not allowed' : null) : 'only openssl x509, s_client and version are allowed'),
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
 * argument that isn't an option, plus the value of --opt=value.
 */
export function pathArguments(cmd: string): string[] {
    const [, ...args] = splitWords(cmd.trim());
    const out: string[] = [];
    for (const a of args) {
        if (!a.startsWith('-')) out.push(a);
        else if (a.includes('=')) out.push(a.slice(a.indexOf('=') + 1));
    }
    return out.filter(Boolean);
}
