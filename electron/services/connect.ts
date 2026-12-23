import { Client, ConnectConfig, type AnyAuthMethod, type AuthHandlerMiddleware, type AuthenticationType, type HostVerifier } from 'ssh2';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { checkHostKey, trustHostKey, hostKeyId, fingerprintOf, keyTypeOf } from './knownHosts';
import type { Prompter } from './prompts';
import { isPuttyKey, openPuttyKey } from './puttyKey';
import { onVaultLock } from './storage';

/**
 * Shared connection layer for terminal and SFTP sessions: credentials, server key
 * checks, keyboard-interactive prompts, timeouts and jump-host chains all live here
 * so both session types behave the same way.
 */

/** What the renderer sends for one hop. */
export interface Target {
    host: string;
    port: number;
    username: string;
    password?: string;
    /** PEM/OpenSSH/PuTTY key text, or a path to a key file. */
    privateKey?: string;
    passphrase?: string;
    /** Authenticate with the running SSH agent. */
    useAgent?: boolean;
    /** Let the remote side use the local agent (git, ssh onward). */
    agentForward?: boolean;
    jumpHost?: Target;
}

export interface Timing {
    readyTimeout: number;
    keepaliveInterval: number;
}

export const DEFAULT_TIMING: Timing = { readyTimeout: 20000, keepaliveInterval: 10000 };

export function timingFrom(options: any): Timing {
    return {
        readyTimeout: options?.readyTimeout > 0 ? options.readyTimeout : DEFAULT_TIMING.readyTimeout,
        // 0 is a real choice ("keep-alive off"); only a missing value falls back
        keepaliveInterval: typeof options?.keepaliveInterval === 'number' && options.keepaliveInterval >= 0 ? options.keepaliveInterval : DEFAULT_TIMING.keepaliveInterval,
    };
}

/** Why a connect failed, when we know better than the library's error text. */
export interface ConnectContext {
    failure?: string;
}

export interface HopOptions {
    timing: Timing;
    prompter: Prompter;
    ctx: ConnectContext;
    sock?: any;
    /** Agent work: never use passwords the person typed for their own sessions. */
    noCache?: boolean;
}

export function agentSocket(): string | undefined {
    if (process.env.SSH_AUTH_SOCK) return process.env.SSH_AUTH_SOCK;
    // Windows' built-in OpenSSH agent
    if (process.platform === 'win32') return '\\\\.\\pipe\\openssh-ssh-agent';
    return undefined;
}

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

async function loadKey(privateKey: string): Promise<string | Buffer> {
    const text = privateKey.trim();
    if (text.includes('-----BEGIN') || text.startsWith('PuTTY-User-Key-File')) return privateKey;
    try {
        return await fs.readFile(expandHome(text));
    } catch (e: any) {
        throw new Error(`Cannot read key file ${text}: ${e.code === 'ENOENT' ? 'file not found' : e.message}`);
    }
}

/**
 * The login deadline. ssh2's own readyTimeout keeps running while a person reads a
 * trust dialog or fetches a one-time code, so it is disabled and this one pauses instead.
 */
export class Deadline {
    private timer: NodeJS.Timeout | null = null;
    private remaining: number;
    private startedAt = 0;
    private paused = 0;
    private done = false;

    constructor(ms: number, private onExpire: () => void) {
        this.remaining = ms;
        this.start();
    }
    private start() {
        if (this.done || this.remaining <= 0) return;
        this.startedAt = Date.now();
        this.timer = setTimeout(() => {
            this.done = true;
            this.onExpire();
        }, this.remaining);
    }
    pause() {
        if (this.done) return;
        if (this.paused++ === 0 && this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
            this.remaining -= Date.now() - this.startedAt;
        }
    }
    resume() {
        if (this.done || this.paused === 0) return;
        if (--this.paused === 0) this.start();
    }
    clear() {
        this.done = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }
}

/** Accept known keys, ask about new ones, refuse changed ones. */
function hostVerifier(t: Target, opts: HopOptions, deadline: Deadline): HostVerifier {
    return (key: Buffer, verify: (ok: boolean) => void) => {
        const id = hostKeyId(t.host, t.port);
        let state;
        try {
            state = checkHostKey(id, key);
        } catch (e: any) {
            opts.ctx.failure = e.message;
            return verify(false);
        }
        if (state.status === 'known') return verify(true);

        const fingerprint = fingerprintOf(key);
        deadline.pause();
        opts.prompter
            .hostKey({
                host: t.host,
                port: t.port,
                keyType: keyTypeOf(key),
                fingerprint,
                status: state.status,
                previousFingerprint: state.status === 'changed' ? state.previous.fingerprint : undefined,
            })
            .then((ok) => {
                if (state.status === 'changed') {
                    // Never accepted from the dialog: the user removes the old key on purpose first
                    opts.ctx.failure = `The server key for ${t.host} has changed. If you expected this, remove the old key in Keychain → Trusted hosts and connect again.`;
                    return verify(false);
                }
                if (!ok) {
                    opts.ctx.failure = `Server key for ${t.host} was not trusted`;
                    return verify(false);
                }
                try {
                    trustHostKey(id, key);
                } catch (e: any) {
                    console.warn('[SSH] Could not save trusted key:', e.message);
                }
                verify(true);
            })
            .catch(() => verify(false))
            .finally(() => deadline.resume());
    };
}

/**
 * Keyboard-interactive: the saved password answers one hidden "password" prompt once;
 * anything else (one-time codes, PAM questions, a second try) goes to the user.
 */
export function attachKeyboard(client: Client, t: Target, opts: HopOptions, deadline: Deadline) {
    let passwordUsed = false;
    let cacheTried = false;
    let answeredPassword = false;
    const key = cacheKey(t);
    client.on('keyboard-interactive', (name, instructions, _lang, prompts, finish) => {
        if (prompts.length === 0) return finish([]);
        const isPassword = prompts.length === 1 && !prompts[0].echo && /password/i.test(prompts[0].prompt);
        if (!passwordUsed && t.password && isPassword) {
            passwordUsed = true;
            return finish([t.password]);
        }
        // Asked again after a password went in: it was wrong, forget it
        if (isPassword && (cacheTried || answeredPassword)) typedPasswords.delete(key);
        const cached = typedPasswords.get(key);
        if (isPassword && !t.password && !cacheTried && cached !== undefined && !opts.noCache) {
            cacheTried = true;
            return finish([cached]);
        }
        deadline.pause();
        opts.prompter
            .keyboard({
                host: t.host,
                username: t.username,
                name: name || undefined,
                instructions: instructions || undefined,
                prompts: prompts.map((p) => ({ prompt: p.prompt, echo: !!p.echo })),
            })
            .then((answers) => {
                if (!answers) {
                    opts.ctx.failure = 'Login cancelled';
                    client.end();
                    return;
                }
                if (isPassword && !t.password && !opts.noCache) {
                    answeredPassword = true;
                    typedPasswords.set(key, answers[0] ?? '');
                }
                finish(answers);
            })
            .catch(() => client.end())
            .finally(() => deadline.resume());
    });
}

/**
 * Passwords typed at a prompt, kept in memory until the app quits, so a second tab or a
 * split to the same server doesn't ask again. Never written to disk. A rejected one is dropped.
 */
const typedPasswords = new Map<string, string>();
// Remembered passwords go with the lock, like everything else that came from the person
onVaultLock(() => typedPasswords.clear());
/** For the redactor only: passwords typed this session must never reach a model. */
export function typedPasswordValues(): string[] {
    return [...typedPasswords.values()];
}
const cacheKey = (t: Target) => `${t.username}@${t.host}:${Number(t.port) || 22}`;

/** The key as ssh2 can read it. A PuTTY key is unlocked here, in memory only. */
async function keyLogin(t: Target): Promise<Pick<ConnectConfig, 'privateKey' | 'passphrase'>> {
    const passphrase = t.passphrase || undefined;
    if (!t.privateKey) return { privateKey: undefined, passphrase };
    const key = await loadKey(t.privateKey);
    if (isPuttyKey(key)) return { privateKey: await openPuttyKey(key, passphrase), passphrase: undefined };
    return { privateKey: key.toString(), passphrase };
}

/** Everything ssh2 needs for one hop. `readyTimeout: 0` because Deadline replaces it. */
export async function hopConfig(t: Target, opts: HopOptions, deadline: Deadline): Promise<ConnectConfig> {
    const agent = t.useAgent || t.agentForward ? agentSocket() : undefined;
    if (t.useAgent && !agent) throw new Error('No SSH agent found (SSH_AUTH_SOCK is not set)');
    const cfg: ConnectConfig = {
        host: t.host,
        port: Number(t.port) || 22,
        username: t.username,
        password: t.password || undefined,
        ...(await keyLogin(t)),
        agent,
        agentForward: !!(t.agentForward && agent),
        tryKeyboard: true,
        readyTimeout: 0,
        keepaliveInterval: opts.timing.keepaliveInterval,
        keepaliveCountMax: 3,
        hostVerifier: hostVerifier(t, opts, deadline),
    };
    // ssh2 first calls the handler with null and accepts next(false); @types/ssh2 leaves both out
    if (!t.password && !t.privateKey && !t.useAgent) cfg.authHandler = askingAuth(t, opts, deadline, agentSocket()) as unknown as AuthHandlerMiddleware;
    if (opts.sock) cfg.sock = opts.sock;
    return cfg;
}

/**
 * Nothing saved for this host (quick connect, imported host without a key): do what
 * `ssh` does. Try the running agent, then the server's own prompts (one-time codes,
 * PAM), then ask for a password, up to three times.
 */
function askingAuth(t: Target, opts: HopOptions, deadline: Deadline, agent: string | undefined) {
    let step = 0;
    let passwordTries = 0;
    let cacheTried = false;
    const key = cacheKey(t);
    return (methodsLeft: AuthenticationType[] | null, _partial: boolean, next: (auth: AuthenticationType | AnyAuthMethod | false) => void) => {
        const username = t.username;
        if (!methodsLeft) return next({ type: 'none', username });
        if (step < 1) {
            step = 1;
            if (agent && methodsLeft.includes('publickey')) return next({ type: 'agent', username, agent });
        }
        if (step < 2) {
            step = 2;
            if (methodsLeft.includes('keyboard-interactive')) return next('keyboard-interactive');
        }
        if (methodsLeft.includes('password')) {
            // Back here after a password went in: it was wrong, forget it
            if (!opts.noCache && (cacheTried || passwordTries > 0)) typedPasswords.delete(key);
            const cached = typedPasswords.get(key);
            if (!cacheTried && cached !== undefined && !opts.noCache) {
                cacheTried = true;
                return next({ type: 'password', username, password: cached });
            }
            cacheTried = true;
        }
        if (methodsLeft.includes('password') && passwordTries < 3) {
            passwordTries++;
            deadline.pause();
            opts.prompter
                .keyboard({
                    host: t.host,
                    username,
                    name: passwordTries > 1 ? 'Wrong password, try again' : 'Password',
                    prompts: [{ prompt: `Password for ${username}@${t.host}`, echo: false }],
                })
                .then((answers) => {
                    if (!answers) {
                        opts.ctx.failure = 'Login cancelled';
                        return next(false);
                    }
                    if (!opts.noCache) typedPasswords.set(key, answers[0] ?? '');
                    next({ type: 'password', username, password: answers[0] ?? '' });
                })
                .catch(() => next(false))
                .finally(() => deadline.resume());
            return;
        }
        next(false);
    };
}

/** Connect one hop with a plain ssh2 client. */
export async function connectClient(t: Target, opts: HopOptions): Promise<Client> {
    const conn = new Client();
    let fail: (err: Error) => void = () => {};
    const deadline = new Deadline(opts.timing.readyTimeout, () => {
        opts.ctx.failure ||= `Timed out: ${t.host} did not finish logging in`;
        fail(new Error('Timed out'));
        conn.destroy();
    });
    let cfg: ConnectConfig;
    try {
        cfg = await hopConfig(t, opts, deadline);
    } catch (e) {
        deadline.clear();
        throw e;
    }
    return new Promise((resolve, reject) => {
        let done = false;
        fail = (err: Error) => {
            if (done) return;
            done = true;
            deadline.clear();
            try { conn.end(); } catch { /* not open */ }
            reject(err);
        };
        attachKeyboard(conn, t, opts, deadline);
        conn.on('ready', () => {
            if (done) return;
            done = true;
            deadline.clear();
            resolve(conn);
        })
            // Stays attached: an unhandled 'error' would crash the main process
            .on('error', fail)
            .on('close', () => fail(new Error('Connection closed during login')))
            .connect(cfg);
    });
}

/**
 * Connect every jump host in the chain (a jump host may itself have one) and return a
 * stream to the final target plus the jump connections, outermost first.
 */
export async function openChain(t: Target, base: Omit<HopOptions, 'sock'>): Promise<{ sock?: any; jumps: Client[] }> {
    if (!t.jumpHost) return { jumps: [] };
    const jump = t.jumpHost;
    const parent = await openChain(jump, base);
    const jumps = [...parent.jumps];
    try {
        let jumpConn: Client;
        try {
            jumpConn = await connectClient(jump, { ...base, sock: parent.sock });
        } catch (e: any) {
            throw new Error(`Jump host ${jump.host}: ${describeError(e, base.ctx)}`);
        }
        jumps.push(jumpConn);
        const sock = await new Promise((resolve, reject) =>
            jumpConn.forwardOut('127.0.0.1', 0, t.host, Number(t.port) || 22, (err, stream) =>
                err ? reject(new Error(`Jump host ${jump.host} could not reach ${t.host}:${t.port} (${err.message})`)) : resolve(stream)
            )
        );
        return { sock, jumps };
    } catch (e) {
        jumps.reverse().forEach((j) => { try { j.end(); } catch { /* closed */ } });
        // Already explained; don't let the outer hop overwrite it
        base.ctx.failure = undefined;
        throw e;
    }
}

/** Turn library error text into something a person can act on. */
export function describeError(err: any, ctx?: ConnectContext): string {
    if (ctx?.failure) return ctx.failure;
    const raw: string = err?.message || String(err);
    const code = err?.code || '';
    if (/ECONNREFUSED/.test(raw) || code === 'ECONNREFUSED') return 'Connection refused: is SSH running on that port?';
    if (/ENOTFOUND|EAI_AGAIN/.test(raw)) return 'Host not found: check the address';
    if (/ETIMEDOUT|Timed out while waiting for handshake/i.test(raw)) return 'Timed out: the host did not answer';
    if (/EHOSTUNREACH|ENETUNREACH/.test(raw)) return 'Host unreachable: check the network';
    if (/All configured authentication methods failed/i.test(raw)) return 'Authentication failed: check the username and login';
    if (/Encrypted private OpenSSH key detected|no passphrase given|Bad passphrase|bad decrypt/i.test(raw)) return 'The private key needs its passphrase (or the passphrase is wrong)';
    if (/Cannot parse privateKey|Unsupported key format/i.test(raw)) return 'Cannot read the private key: unsupported or damaged key';
    // ssh2-sftp-client prefixes messages with the method chain ("connect: getConnection: ...")
    return raw.replace(/^(\w+: )+/, '');
}
