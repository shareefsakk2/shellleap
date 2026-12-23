import { dialog } from 'electron';
import { isVaultUnlocked } from './storage';
import { notice } from './agents/approvals';
import { settle } from './accessNote';

/*
 * Access that was taken away but could not be saved is in force only until ShellLeap closes:
 * after a restart the old, wider setting would be back. So saving is tried again every minute
 * and when the window closes, and if it still can't be saved the person is asked before the
 * lower setting is lost. A note that could be kept (accessNote.ts) brings the lower setting back
 * at the next start, however ShellLeap ends; then there is nothing to ask.
 */

const RETRY_MS = 60_000;

interface Store {
    /** The lower setting is in force but not on disk. Read fresh. */
    unsaved: () => boolean;
    /** Try once more. Left out where only the window can save again (the servers). */
    save?: () => void;
    /** The next start will use the lower setting although it isn't saved. */
    noted?: () => boolean;
}
const stores: Store[] = [];
let timer: NodeJS.Timeout | undefined;
/** The person chose to close without it; asked again after the next save that fails. */
let accepted = false;

export function accessStore(s: Store) {
    stores.push(s);
}

const pending = () => stores.filter((s) => s.unsaved());

function stopTimer() {
    clearInterval(timer);
    timer = undefined;
}

/** Try to save what is still unsaved, and tell the person when it worked (not while closing). */
export function retryUnsaved(tell = true) {
    const tried = pending().filter((s) => s.save);
    // Locked, nothing can be encrypted: it waits for the unlock
    if (tried.length && isVaultUnlocked()) {
        for (const s of tried)
            try {
                s.save!();
            } catch (e) {
                console.error('[Access] Still not saved:', (e as Error)?.message);
            }
        if (tell && tried.every((s) => !s.unsaved())) notice('The lower access is saved now', 'Earlier ShellLeap could not save a change that lowers what agents or AI may do. It is saved now, and stays after a restart.');
    }
    if (settle() && !pending().some((s) => s.save)) stopTimer();
}

/** A lower setting could not be saved, or its note not cleared: keep trying. */
export function notSavedYet() {
    accepted = false;
    if (!timer) (timer = setInterval(() => retryUnsaved(), RETRY_MS)).unref();
}

/** Whether the window may close without a question. Tries to save first. */
export function mayClose(): boolean {
    settle(); // a note left behind would lower access again that was given since
    if (pending().length) retryUnsaved(false);
    return accepted || pending().every((s) => s.noted?.());
}

/** ShellLeap stays open after all (another question on closing was cancelled): ask again next time. */
export function closeCancelled() {
    accepted = false;
}

/** Ask before the lower setting is lost. True: close anyway. */
export async function askToClose(): Promise<boolean> {
    const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: 'Quit ShellLeap?',
        message: 'A change to what agents or AI may do is not saved',
        detail: 'You changed a setting that can limit agents or AI, but it could not be saved. If ShellLeap closes now, the old setting is back when it starts again.\n\nTo keep the change: check that the disk isn’t full, unlock ShellLeap if it is locked, then close it again. If you changed a server (Production, its data setting, or deleted it), make that change again first.',
        buttons: ['Keep ShellLeap open', 'Quit without saving'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
    });
    accepted = response === 1;
    return accepted;
}
