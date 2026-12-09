import type { Host } from '@/stores/hostStore';
import type { Identity } from '@/stores/identityStore';

/**
 * Build what the main process needs to connect to a host: credentials from the
 * keychain, and the jump-host chain (a jump host may have its own jump host).
 */
export function buildTarget(host: Host, hosts: Host[], identities: Identity[], seen: Set<string> = new Set()): any {
    const target: any = {
        host: host.address,
        port: host.port || 22,
        username: host.username || 'root',
    };
    const identity = host.identityId ? identities.find((i) => i.id === host.identityId) : undefined;
    if (identity) {
        if (identity.type === 'password') target.password = identity.secret;
        else if (identity.type === 'key') {
            target.privateKey = identity.secret;
            if (identity.passphrase) target.passphrase = identity.passphrase;
        } else if (identity.type === 'agent') target.useAgent = true;
    }
    if (host.agentForward) target.agentForward = true;

    seen.add(host.id);
    if (host.jumpHostId && !seen.has(host.jumpHostId)) {
        const jump = hosts.find((h) => h.id === host.jumpHostId);
        if (!jump) throw new Error('Jump host not found: edit this host');
        target.jumpHost = buildTarget(jump, hosts, identities, seen);
    } else if (host.jumpHostId) {
        throw new Error('Jump hosts form a loop: edit this host');
    }
    return target;
}

/** Terminal sessions also carry tunnels, the startup command, env vars and logging. */
export function buildShellConfig(host: Host, hosts: Host[], identities: Identity[], logging: { enabled: boolean; dir: string }) {
    const env: Record<string, string> = {};
    (host.env || []).forEach(({ key, value }) => {
        if (key.trim()) env[key.trim()] = value;
    });
    return {
        ...buildTarget(host, hosts, identities),
        tunnels: host.tunnels || [],
        startupCommand: host.startupCommand || undefined,
        env,
        label: host.label,
        log: logging,
    };
}
