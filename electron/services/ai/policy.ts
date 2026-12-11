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
];
const DENIED_DIRS: RegExp[] = [/(^|\/)\.ssh(\/|$)/, /(^|\/)\.aws(\/|$)/, /(^|\/)\.gnupg(\/|$)/, /(^|\/)\.kube(\/|$)/, /(^|\/)\.docker\/config\.json$/, /(^|\/)\.config\/gcloud(\/|$)/, /(^|\/)\.azure(\/|$)/, /^\/etc\/ssl\/private(\/|$)/, /^\/etc\/ssh\/ssh_host_/, /^\/root\/\.ssh(\/|$)/, /^\/proc\/[^/]+\/environ$/];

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

/** File names that look like secrets, for the upload warning (local files). */
export function looksLikeSecretFile(name: string): boolean {
    return deniedReason(name) !== null || /^(id_|.*_rsa$)/.test(name);
}
