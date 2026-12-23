import { BrowserWindow, dialog, screen } from 'electron';
import { screenLines } from './diff';
import { onVaultLock } from '../storage';
import { delay } from '../delay';

/**
 * Questions for the person, asked with a native dialog owned by the main process. The
 * window's own code can't answer these, so nothing running in a page (or anything a
 * model wrote into one) can approve agent access.
 */

const TIMEOUT_MS = 2 * 60_000;
/** A click meant for one window mustn't land on the next one: wait this long between them. */
const GAP_MS = 700;
/** Questions waiting their turn; past this, new ones are denied without asking. */
const MAX_WAITING = 6;
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;
let lastClosed = 0;
/** Recent "Deny" answers, so a looping agent can't keep popping the same question. */
const recentDenials = new Map<string, number>();

/** Make control and direction-changing characters visible, so what's shown is what runs. */
export function visible(s: string): string {
    // Control characters, bidi and zero-width marks, line/paragraph separators, soft hyphen,
    // Hangul fillers, variation selectors and tag characters: shown as \u{..} so nothing
    // hides in, reorders or pushes down the text a person approves.
    return String(s)
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202e\u205f-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]|\udb40[\udc00-\udc7f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)
        // Runs of blank lines could push the real payload below the fold
        .replace(/\n{3,}/g, (m) => `\n\n[${m.length - 1} blank lines]\n`);
}

function mainWindow(): BrowserWindow | null {
    return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible()) ?? null;
}

/**
 * Text lines (80 columns) a question window can hold on this screen with its buttons
 * still visible. About 20px a line, plus room for the title, message and buttons.
 */
export function dialogLineBudget(): number {
    let height = 768;
    try {
        const win = mainWindow();
        height = (win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()).workArea.height;
    } catch {
        /* no screen module (tests): assume a small laptop */
    }
    return Math.max(10, Math.min(40, Math.floor((height - 280) / 20)));
}

/** True when the whole question fits on screen, buttons included. */
export function fitsOnScreen(message: string, detail: string): boolean {
    return screenLines(visible(message)) + screenLines(visible(detail)) <= dialogLineBudget();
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

export const rememberedApprovals = () => [...remembered.keys()];

/**
 * Tell the person something that must not be missed, in a native window. Waits its turn. The signal closes it
 * once it is no longer true. Resolves to false if the signal ended it before the person did.
 */
export function notice(message: string, detail: string, signal?: AbortSignal): Promise<boolean> {
    const shown = queue.then(async () => {
        if (signal?.aborted) return;
        const win = mainWindow();
        const box = { type: 'warning' as const, title: 'ShellLeap', message: visible(message), detail: visible(detail), buttons: ['OK'], noLink: true, signal };
        await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box));
        lastClosed = Date.now();
    }).catch((e) => console.warn('[Agents] Could not show a notice:', (e as Error)?.message));
    queue = shown;
    return shown.then(() => !signal?.aborted);
}

/**
 * How a question ended. Only 'allowed' lets anything happen; the rest tell the agent why
 * not, so "nobody was there" isn't mistaken for "the person said no".
 */
export type Answer = 'allowed' | 'denied' | 'recently-denied' | 'no-answer' | 'busy' | 'no-window' | 'too-big' | 'cancelled';

/** What to tell the agent for each answer that isn't 'allowed'. */
export const ANSWER_MESSAGE: Record<Exclude<Answer, 'allowed'>, string> = {
    denied: 'The person using ShellLeap clicked Deny.',
    'recently-denied': 'The person denied this same request less than a minute ago, so it wasn’t asked again. Ask them in chat before retrying.',
    'no-answer': 'Nobody answered the ShellLeap window within 2 minutes; the person may be away. Nothing was done. Try again later, or ask them in chat.',
    busy: 'Too many questions are already waiting for the person in ShellLeap, so this one wasn’t shown. Wait for them to answer, then try again.',
    'no-window': 'ShellLeap’s window isn’t open, so the person couldn’t be asked. Ask them to open ShellLeap, then try again.',
    'too-big': 'This is too long to show the person in one window. Split it up.',
    cancelled: 'Cancelled.',
};

/** True only when the person clicked the allow button. No window, a timeout or closing all deny. */
export function ask(q: Question): Promise<boolean> {
    return askWhy(q).then((a) => a === 'allowed');
}

/** Like ask, but says how the question ended. */
export function askWhy(q: Question): Promise<Answer> {
    if (q.remember) {
        const until = remembered.get(q.key);
        if (until && until > Date.now()) return Promise.resolve('allowed');
        remembered.delete(q.key);
    }
    if (q.signal?.aborted) return Promise.resolve('cancelled');
    const denied = recentDenials.get(q.key);
    if (denied && Date.now() - denied < 60_000) return Promise.resolve('recently-denied');
    if (waiting >= MAX_WAITING) return Promise.resolve('busy');
    waiting++;
    const run = async (): Promise<Answer> => {
        waiting--;
        // Backstop: a window taller than the screen hides its end and its buttons
        if (!fitsOnScreen(q.message, q.detail)) return 'too-big';
        const gap = lastClosed + GAP_MS - Date.now();
        if (gap > 0) await delay(gap);
        const win = mainWindow();
        if (!win) return 'no-window';
        if (win.isMinimized()) win.restore();
        win.flashFrame(true);
        if (q.signal?.aborted) return 'cancelled';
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
            if (q.signal?.aborted) return 'cancelled';
            // The 2-minute timer closed it: no one answered, which isn't a Deny
            if (ctl.signal.aborted) return 'no-answer';
            const ok = res.response === 1 || (!!q.remember && res.response === 2);
            if (q.remember && res.response === 2) remembered.set(q.key, Date.now() + REMEMBER_MS);
            if (!ok) recentDenials.set(q.key, Date.now());
            return ok ? 'allowed' : 'denied';
        } catch (e) {
            if (q.signal?.aborted) return 'cancelled';
            if (ctl.signal.aborted) return 'no-answer';
            console.warn('[Agents] Approval dialog failed, treating it as denied:', (e as Error)?.message);
            return 'no-window';
        } finally {
            clearTimeout(timer);
            lastClosed = Date.now();
            q.signal?.removeEventListener('abort', onAbort);
            if (!win.isDestroyed()) win.flashFrame(false);
        }
    };
    // One dialog at a time
    const p = queue.then(run, run);
    queue = p.catch(() => undefined); // the caller gets the rejection from p; the queue just moves on
    return p;
}

/**
 * One question with several answers, in the same queue as approvals. Resolves to the
 * index of the button clicked (closing it counts as the first), or -1 for a timeout, a
 * cancelled call or no window.
 */
export function choose(q: { title: string; message: string; detail: string; buttons: string[]; signal?: AbortSignal }): Promise<number> {
    const run = async () => {
        const gap = lastClosed + GAP_MS - Date.now();
        if (gap > 0) await delay(gap);
        const win = mainWindow();
        if (!win || q.signal?.aborted) return -1;
        if (win.isMinimized()) win.restore();
        win.flashFrame(true);
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
        const onAbort = () => ctl.abort();
        q.signal?.addEventListener('abort', onAbort);
        try {
            const res = await dialog.showMessageBox(win, { type: 'question', title: q.title, message: visible(q.message), detail: visible(q.detail), buttons: q.buttons, defaultId: 0, cancelId: 0, noLink: true, signal: ctl.signal });
            return q.signal?.aborted || ctl.signal.aborted ? -1 : res.response;
        } catch (e) {
            console.warn('[Agents] Question dialog failed, treating it as cancelled:', (e as Error)?.message);
            return -1;
        } finally {
            clearTimeout(timer);
            lastClosed = Date.now();
            q.signal?.removeEventListener('abort', onAbort);
            if (!win.isDestroyed()) win.flashFrame(false);
        }
    };
    const p = queue.then(run, run);
    queue = p.catch(() => undefined); // the caller gets the rejection from p; the queue just moves on
    // A cancelled question doesn't wait for its turn
    return new Promise((resolve, reject) => {
        p.then(resolve, reject);
        q.signal?.addEventListener('abort', () => resolve(-1), { once: true });
    });
}

onVaultLock(() => forgetApprovals());
