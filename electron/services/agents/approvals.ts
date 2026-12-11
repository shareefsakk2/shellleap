import { BrowserWindow, dialog } from 'electron';
import { onVaultLock } from '../storage';

/**
 * Questions for the person, asked with a native dialog owned by the main process. The
 * window's own code can't answer these, so nothing running in a page (or anything a
 * model wrote into one) can approve agent access.
 */

const TIMEOUT_MS = 2 * 60_000;
let queue: Promise<unknown> = Promise.resolve();
/** Recent "Deny" answers, so a looping agent can't keep popping the same question. */
const recentDenials = new Map<string, number>();

/** Make control and direction-changing characters visible, so what's shown is what runs. */
export function visible(s: string): string {
    return String(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, (c) => `\\u{${c.charCodeAt(0).toString(16)}}`);
}

function mainWindow(): BrowserWindow | null {
    return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible()) ?? null;
}

export interface Question {
    /** Same key within a minute after a Deny is denied without asking again. */
    key: string;
    title: string;
    message: string;
    detail: string;
    allowLabel: string;
    danger?: boolean;
    /** Closes the dialog (as Deny) when the call is cancelled or its agent is cut off. */
    signal?: AbortSignal;
    /** A third button: allow this exact request again without asking for 15 minutes. */
    remember?: { label: string };
}

const REMEMBER_MS = 15 * 60_000;
/** Exact requests (agent, host, command hash) the person allowed for a while. */
const remembered = new Map<string, number>();

/** Forget every remembered approval (lock, Stop all, revoke, grant change). */
export function forgetApprovals(prefix = '') {
    for (const k of [...remembered.keys()]) if (k.startsWith(prefix)) remembered.delete(k);
}

/** True only when the person clicked the allow button. No window, a timeout or closing all deny. */
export function ask(q: Question): Promise<boolean> {
    if (q.remember) {
        const until = remembered.get(q.key);
        if (until && until > Date.now()) return Promise.resolve(true);
        remembered.delete(q.key);
    }
    if (q.signal?.aborted) return Promise.resolve(false);
    const denied = recentDenials.get(q.key);
    if (denied && Date.now() - denied < 60_000) return Promise.resolve(false);
    const run = async () => {
        const win = mainWindow();
        if (!win) return false;
        if (win.isMinimized()) win.restore();
        win.flashFrame(true);
        if (q.signal?.aborted) return false;
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
        const onAbort = () => ctl.abort();
        q.signal?.addEventListener('abort', onAbort);
        try {
            const res = await dialog.showMessageBox(win, {
                type: q.danger ? 'warning' : 'question',
                title: q.title,
                message: visible(q.message),
                detail: visible(q.detail),
                buttons: q.remember ? ['Deny', q.allowLabel, q.remember.label] : ['Deny', q.allowLabel],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
                signal: ctl.signal,
            });
            if (q.signal?.aborted) return false;
            const ok = res.response === 1 || (!!q.remember && res.response === 2);
            if (q.remember && res.response === 2) remembered.set(q.key, Date.now() + REMEMBER_MS);
            if (!ok) recentDenials.set(q.key, Date.now());
            return ok;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
            q.signal?.removeEventListener('abort', onAbort);
            if (!win.isDestroyed()) win.flashFrame(false);
        }
    };
    // One dialog at a time
    const p = queue.then(run, run);
    queue = p.catch(() => undefined);
    return p;
}

onVaultLock(() => forgetApprovals());
