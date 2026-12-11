import path from 'path';

/** What may be sent to a model from a host. */
export type DataPolicy = 'allow' | 'local' | 'never';

/** How far an agent may go on a host. -1 = no access. */
export type Tier = -1 | 0 | 1 | 2 | 3;
export const TIER_NAMES: Record<Tier, string> = {
    [-1]: 'No access',
    0: 'App data only',
    1: 'Read',
    2: 'Change',
    3: 'Destructive',
};

export interface PolicyHost {
    id: string;
    groupId?: string;
    aiPolicy?: DataPolicy;
    production?: boolean;
}
export interface PolicyGroup {
    id: string;
    name: string;
    parentId?: string;
}

const PROD_NAME = /\bprod(uction)?\b/i;

/** Marked Production, or inside a group (at any depth) named Production / prod. */
export function isProduction(host: PolicyHost, groups: PolicyGroup[]): boolean {
    if (host.production) return true;
    const seen = new Set<string>();
    let gid = host.groupId;
    while (gid && !seen.has(gid)) {
        seen.add(gid);
        const g = groups.find((x) => x.id === gid);
        if (!g) break;
        if (PROD_NAME.test(g.name)) return true;
        gid = g.parentId;
    }
    return false;
}

export function dataPolicy(host: PolicyHost | undefined, groups: PolicyGroup[]): DataPolicy {
    if (!host) return 'allow'; // local terminal
    if (host.aiPolicy) return host.aiPolicy;
    return isProduction(host, groups) ? 'never' : 'allow';
}

/**
 * A provider counts as local only when its URL names a loopback address literally.
 * "localhost" is not trusted: a hosts file can point it anywhere.
 */
export function isLoopbackUrl(url: string): boolean {
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return false;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.replace(/^\[|\]$/g, '');
    if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
    const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    return !!m && m.slice(1).every((p) => Number(p) <= 255);
}

/** localhost in a URL the user typed becomes 127.0.0.1, so it can count as local. */
export function normalizeLocalUrl(url: string): string {
    try {
        const u = new URL(url);
        if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
        return u.toString().replace(/\/$/, '');
    } catch {
        return url;
    }
}

/** Files never sent to a model or agent, unless unblocked for that host. */
const DENIED_NAMES: RegExp[] = [
    /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
    /^.*\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx|gpg|asc)$/i,
    /^\.env(\..*)?$/,
    /\.env$/i,
    /^\.netrc$/,
    /^_netrc$/,
    /^\.pgpass$/,
    /^\.my\.cnf$/,
    /^\.git-credentials$/,
    /^\.npmrc$/,
    /^\.pypirc$/,
    /^\.dockercfg$/,
    /^credentials(\.json)?$/,
    /^secrets?\.(ya?ml|json|toml|env)$/i,
    /^shadow-?$/,
    /^gshadow-?$/,
    /^master\.key$/,
    /^vault\.(key|lock)$/,
    // Shell and tool histories often hold passwords typed on the command line
    /^\.(bash|zsh|sh|ash|fish|python|node_repl|psql|mysql|sqlite|rediscli|lesshst|mongo|dbshell)_?history$/,
    /^\.histfile$/,
    /^fish_history$/,
    /^\.envrc$/,
    /^\.vault-token$/,
    /^terraform\.tfstate(\.backup)?$/,
    /^.*\.tfvars(\.json)?$/,
    /^\.htpasswd$/,
    /^rclone\.conf$/,
    /^\.s3cfg$/,
    /^\.boto$/,
    /^\.terraformrc$/,
    /^credentials\.tfrc\.json$/,
    /^\.k5login$/,
    /^\.google_authenticator$/,
    /^.*\.keytab$/,
    /^wp-config\.php$/,
    /^\.dockerconfigjson$/,
    /^service[-_]?account.*\.json$/i,
];
const DENIED_DIRS: RegExp[] = [/(^|\/)\.ssh(\/|$)/, /(^|\/)\.aws(\/|$)/, /(^|\/)\.gnupg(\/|$)/, /(^|\/)\.kube(\/|$)/, /(^|\/)\.docker\/config\.json$/, /(^|\/)\.config\/gcloud(\/|$)/, /(^|\/)\.azure(\/|$)/, /^\/etc\/ssl\/private(\/|$)/, /^\/etc\/ssh\/ssh_host_/, /^\/root\/\.ssh(\/|$)/, /^\/proc\/[^/]+(\/task\/[^/]+)?\/(environ|mem|cmdline)$/, /(^|\/)\.password-store(\/|$)/, /(^|\/)\.config\/(rclone|gh|hub|doctl|op|helm\/repositories)(\/|$)/, /(^|\/)\.local\/share\/keyrings(\/|$)/, /^\/etc\/letsencrypt\/(live|archive|keys)(\/|$)/, /^\/var\/lib\/(docker\/swarm|kubelet\/pki)(\/|$)/];

/** Public keys and known_hosts are fine to read. */
const ALLOWED_IN_DENIED: RegExp[] = [/\.pub$/, /(^|\/)known_hosts(\.old)?$/, /(^|\/)authorized_keys$/, /(^|\/)\.ssh\/config$/];

/**
 * Check a path that has already been resolved to its real path on the server.
 * Returns why it is denied, or null.
 */
export function deniedReason(realPath: string): string | null {
    const p = realPath.replace(/\\/g, '/');
    if (ALLOWED_IN_DENIED.some((r) => r.test(p))) return null;
    const base = path.posix.basename(p);
    if (DENIED_NAMES.some((r) => r.test(base))) return `${base} can hold secrets`;
    if (DENIED_DIRS.some((r) => r.test(p))) return `${p} is in a folder that holds keys or credentials`;
    return null;
}

/** Who may log in or become root: agents may read these but never change them. */
const ACCESS_CONTROL: RegExp[] = [/(^|\/)\.ssh(\/|$)/, /^\/etc\/ssh(\/|$)/, /^\/etc\/sudoers(\.d(\/|$)|$)/, /^\/etc\/(passwd|group|shadow|gshadow)-?$/, /^\/etc\/pam\.d(\/|$)/, /^\/etc\/security(\/|$)/, /^\/etc\/polkit-1(\/|$)/, /^\/etc\/doas\.conf$/, /^\/etc\/nsswitch\.conf$/, /^\/etc\/(sudo\.conf|pam\.conf|hosts\.equiv|shells|login\.defs)$/, /(^|\/)\.(k5login|google_authenticator|rhosts|shosts)$/, /^\/usr\/share\/polkit-1\/rules\.d(\/|$)/];
/** Files that make something run later (at login, at boot, on a timer): changing them needs destructive access. */
const RUNS_LATER: RegExp[] = [
    /^\/etc\/(cron|anacrontab)/,
    /^\/var\/spool\/cron(\/|$)/,
    /^\/etc\/systemd(\/|$)/,
    /^\/(usr\/)?lib\/systemd(\/|$)/,
    /(^|\/)\.config\/(systemd|autostart)(\/|$)/,
    /^\/etc\/(profile|bash\.bashrc|environment|ld\.so\.preload|rc\.local|zshenv|zprofile|zshrc)$/,
    /^\/etc\/(profile\.d|init\.d|rc\d\.d|update-motd\.d|xdg\/autostart)(\/|$)/,
    /(^|\/)\.(bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|zlogout)$/,
    /(^|\/)\.config\/fish(\/|$)/,
    /(^|\/)\.git\/hooks(\/|$)/,
    /^\/etc\/(logrotate\.conf|inittab|ld\.so\.conf)$/,
    /^\/etc\/(logrotate\.d|ld\.so\.conf\.d|rc\.d|udev\/rules\.d|modprobe\.d|modules-load\.d|apt\/apt\.conf\.d|sysctl\.d|tmpfiles\.d|NetworkManager\/dispatcher\.d|network\/if-[a-z-]+\.d|bash_completion\.d|X11\/xinit)(\/|$)/,
    /^\/var\/spool\/(at|anacron)(\/|$)/,
    /^\/usr\/share\/bash-completion(\/|$)/,
    /^\/etc\/(bash_completion|inputrc|zlogin|zlogout|environment\.d)$/,
    // Runs as the user later: git config can set hooks and pagers, editors and tmux run commands, ~/.local/bin is on PATH
    /(^|\/)\.gitconfig$/,
    /(^|\/)\.config\/git\/config$/,
    /(^|\/)\.git\/config$/,
    /(^|\/)\.local\/bin(\/|$)/,
    /(^|\/)\.(vimrc|exrc|nanorc|tmux\.conf|screenrc|inputrc|xinitrc|xprofile|xsession|xsessionrc|pam_environment|Xresources|npmrc|wgetrc|curlrc|pythonrc)$/,
    /(^|\/)\.(vim|config\/nvim|config\/tmux)(\/|$)/,
    /(^|\/)\.config\/environment\.d(\/|$)/,
    /(^|\/)\.ssh\/rc$/,
    /^\/etc\/ssh\/sshrc$/,
    // macOS and Windows: login items
    /(^|\/)Library\/(LaunchAgents|LaunchDaemons)(\/|$)/,
    /\/Start Menu\/Programs\/Startup(\/|$)/i,
    /(^|\/)\.claude\/(settings(\.local)?\.json|hooks)(\/|$)?/,
    // Programs on everyone's PATH: replacing one runs the new one the next time anybody uses it
    /^\/usr\/local\/(s)?bin(\/|$)/,
    /^\/usr\/(s)?bin(\/|$)/,
    /^\/(s)?bin(\/|$)/,
];

/**
 * Check a resolved path an agent wants to create, change, move or delete. `refuse` means
 * never; `destructive` means it needs destructive access and is asked in red.
 */
export function changeRisk(realPath: string, unblocked = false): { refuse?: string; destructive?: string } {
    const p = realPath.replace(/\\/g, '/');
    // The person's "unblock" lets agents read a file the denied list covers; it never
    // lifts the login-control or runs-later rules below
    const denied = unblocked ? null : deniedReason(p);
    if (denied) return { refuse: `${denied}. Agents can’t change files that can hold secrets` };
    if (ACCESS_CONTROL.some((r) => r.test(p))) return { refuse: `${p} controls who can log in or become root. Agents can’t change it` };
    if (RUNS_LATER.some((r) => r.test(p))) return { destructive: `${p} makes something run later (at login, at boot or on a timer)` };
    return {};
}

/**
 * A local path that names another computer: \\server\share, //server/share, or the
 * \\?\ and \\.\ device forms (which can reach a share too). On Windows, merely looking
 * at one (realpath, stat) connects to that server and offers it the person's login hash,
 * so these are refused before any file call. Checked on every system, in any mix of slashes.
 */
export function isNetworkPath(p: string): boolean {
    return /^[\\/]{2}/.test(p) || /^\\\?\?\\/.test(p);
}

/** File names that look like secrets, for the upload warning (local files). */
export function looksLikeSecretFile(name: string): boolean {
    return deniedReason(name) !== null || /^(id_|.*_rsa$)/.test(name);
}
