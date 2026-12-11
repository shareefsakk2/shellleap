import { BrowserWindow, dialog } from 'electron';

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
}

/** True only when the person clicked the allow button. No window, a timeout or closing all deny. */
export function ask(q: Question): Promise<boolean> {
    const denied = recentDenials.get(q.key);
    if (denied && Date.now() - denied < 60_000) return Promise.resolve(false);
    const run = async () => {
        const win = mainWindow();
        if (!win) return false;
        if (win.isMinimized()) win.restore();
        win.flashFrame(true);
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
        try {
            const res = await dialog.showMessageBox(win, {
                type: q.danger ? 'warning' : 'question',
                title: q.title,
                message: visible(q.message),
                detail: visible(q.detail),
                buttons: ['Deny', q.allowLabel],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
                signal: ctl.signal,
            });
            const ok = res.response === 1;
            if (!ok) recentDenials.set(q.key, Date.now());
            return ok;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
            if (!win.isDestroyed()) win.flashFrame(false);
        }
    };
    // One dialog at a time
    const p = queue.then(run, run);
    queue = p.catch(() => undefined);
    return p;
}
