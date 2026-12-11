/**
 * Ports on this computer that matter to the "local model" promise. A model counts as local
 * when its URL is a loopback address, but a loopback port can be a forward that carries
 * everything to a server: an agent's open_forward, or a host's own tunnel. These rules keep
 * the two apart. No Electron here, so tests can load it.
 */

/** Ollama's port: refused for agent forwards even when another local URL is set. */
export const DEFAULT_LOCAL_MODEL_PORT = 11434;

let modelUrl: () => string | undefined = () => undefined;
const sources: (() => number[])[] = [];

/** The AI settings say where the local model is. */
export function setLocalModelUrl(fn: () => string | undefined) {
    modelUrl = fn;
}

/** Each kind of forward ShellLeap listens with registers its ports here. */
export function registerForwardedPorts(fn: () => number[]) {
    sources.push(fn);
}

/** The port of a loopback URL, with the scheme's default when none is written. */
export function urlPort(url: string | undefined): number | null {
    if (!url) return null;
    try {
        const u = new URL(url);
        if (u.port) return Number(u.port);
        return u.protocol === 'https:' ? 443 : u.protocol === 'http:' ? 80 : null;
    } catch {
        return null;
    }
}

/** Ports an agent may not listen on: the local model's, and Ollama's default. */
export function reservedModelPorts(): number[] {
    const out = new Set<number>([DEFAULT_LOCAL_MODEL_PORT]);
    let p: number | null = null;
    try {
        p = urlPort(modelUrl());
    } catch {
        /* settings unreadable: the default still counts */
    }
    if (p) out.add(p);
    return [...out];
}

/** Every port ShellLeap itself forwards from this computer right now. */
export function forwardedPorts(): number[] {
    const out = new Set<number>();
    for (const fn of sources) {
        try {
            for (const p of fn()) if (Number.isInteger(p) && p > 0) out.add(p);
        } catch {
            /* a source that fails lists nothing */
        }
    }
    return [...out];
}

/** Whether a "local" model URL actually leads into one of ShellLeap's own forwards. */
export function isForwardedUrl(url: string | undefined): boolean {
    const p = urlPort(url);
    return p !== null && forwardedPorts().includes(p);
}
