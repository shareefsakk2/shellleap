/**
 * The one place that stops agent and AI work when access is taken away.
 *
 * Every kind of work (calls with their windows, commands, transfers and typing; server
 * connections; followed logs; port forwards; remembered approvals; agents' own connections;
 * AI tasks and requests) registers itself here once, and says for each piece whether what is
 * set right now still allows it. Every setting that can lower access holds the lower setting
 * in memory, calls stopWork, and only then saves. So a save that fails still stops the work,
 * and a new kind of setting can't forget one kind of work.
 *
 * The person's own terminals and transfers never register, so nothing here can stop them.
 */

export interface Work {
    /** Read fresh: may this go on with the access set now? */
    allowed: () => boolean;
    stop: (why: string) => void;
}

const sources: (() => Iterable<Work>)[] = [];

/** Register one kind of work: a function that lists what is running now. */
export function workSource(list: () => Iterable<Work>) {
    sources.push(list);
}

/** Stop everything the access set now no longer allows, and leave the rest alone. */
export function stopWork(why: string) {
    for (const list of sources)
        for (const w of [...list()]) {
            let ok = false;
            try {
                ok = w.allowed();
            } catch {
                /* can't tell: stop it */
            }
            if (ok) continue;
            try {
                w.stop(why);
            } catch (e) {
                console.error('[Agents] Could not stop something:', (e as Error)?.message);
            }
        }
}

/** The same, when ShellLeap could keep a note of it (accessNote.ts). */
const NOTED =
    'The change is in force, and the work it affects was stopped, but it could not be saved in the settings. ShellLeap kept a note of it, to use the lower setting after a restart too. Check that the disk isn’t full. ShellLeap tries to save it again every minute and when it closes.';

/** The lower access is in force although it could not be saved: what the person is told. */
export const notSaved = (noted: boolean) => (noted ? NOTED : NOT_SAVED);
const NOT_SAVED =
    'The change is in force until ShellLeap closes, and the work it affects was stopped, but it could not be saved. After a restart the old setting would be back. Check that the disk isn’t full. ShellLeap tries to save it again every minute and when it closes.';
