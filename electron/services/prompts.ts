import { ipcMain, WebContents } from 'electron';
import { randomUUID } from 'crypto';

/**
 * Questions the connection layer needs a person to answer mid-handshake:
 * trusting a server key, or keyboard-interactive prompts (one-time codes, PAM).
 */
export interface HostKeyQuestion {
    host: string;
    port: number;
    keyType: string;
    fingerprint: string;
    status: 'new' | 'changed';
    previousFingerprint?: string;
}

export interface KeyboardQuestion {
    host: string;
    username: string;
    name?: string;
    instructions?: string;
    prompts: { prompt: string; echo: boolean }[];
    /** Set when an agent's connection needs the login: shown so the person knows who asked. */
    agent?: string;
}

export interface Prompter {
    hostKey(q: HostKeyQuestion): Promise<boolean>;
    /** Answers in prompt order, or null when the user cancelled. */
    keyboard(q: KeyboardQuestion): Promise<string[] | null>;
}

interface Pending {
    sessionId: string;
    resolve: (answer: any) => void;
    /** Present for questions shown in a window, so the dialog can be closed on cancel. */
    sender?: WebContents;
}

const pending = new Map<string, Pending>();

function ask(sender: WebContents, sessionId: string, kind: 'hostkey' | 'keyboard', question: any, cancelled: any): Promise<any> {
    if (sender.isDestroyed()) return Promise.resolve(cancelled);
    const requestId = randomUUID();
    return new Promise((resolve) => {
        pending.set(requestId, { sessionId, resolve, sender });
        sender.send('auth-prompt', { requestId, sessionId, kind, ...question });
    });
}

/** A prompter that asks the window that started the connection. */
export function rendererPrompter(sender: WebContents, sessionId: string): Prompter {
    return {
        hostKey: (q) => ask(sender, sessionId, 'hostkey', q, false),
        keyboard: (q) => ask(sender, sessionId, 'keyboard', q, null),
    };
}

let override: ((sessionId: string) => Prompter) | null = null;
/** Tests (no renderer) supply their own answers. */
export function __setPrompter(factory: ((sessionId: string) => Prompter) | null) {
    override = factory;
}

/** Make any answer cancellable by cancelPrompts(sessionId). */
function cancellable<T>(sessionId: string, answer: Promise<T>): Promise<T | null> {
    const id = randomUUID();
    return new Promise((resolve) => {
        pending.set(id, { sessionId, resolve });
        answer.then(
            (v) => { if (pending.delete(id)) resolve(v); },
            () => { if (pending.delete(id)) resolve(null); }
        );
    });
}

/** The prompter for a connection started from this window. */
export function promptsFor(sender: WebContents, sessionId: string): Prompter {
    if (!override) return rendererPrompter(sender, sessionId);
    const inner = override(sessionId);
    return {
        hostKey: async (q) => !!(await cancellable(sessionId, inner.hostKey(q))),
        keyboard: (q) => cancellable(sessionId, inner.keyboard(q)),
    };
}

/** Dismiss open questions for a session (its connect was cancelled or the tab closed). */
export function cancelPrompts(sessionId: string) {
    for (const [requestId, p] of pending) {
        if (p.sessionId !== sessionId) continue;
        pending.delete(requestId);
        if (p.sender && !p.sender.isDestroyed()) p.sender.send('auth-prompt-cancel', { requestId });
        p.resolve(null);
    }
}

export function setupPromptHandlers() {
    ipcMain.handle('auth-prompt-reply', (_e, { requestId, answer }) => {
        const p = pending.get(requestId);
        if (!p) return false;
        pending.delete(requestId);
        p.resolve(answer);
        return true;
    });
}
