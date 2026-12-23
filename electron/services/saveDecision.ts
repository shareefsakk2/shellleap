/**
 * The one place that decides what happens to a save from "Edit remote": send it, ask first, or refuse.
 * Whatever isn't known for certain is a question, never a silent yes.
 */

/** What the server said about the file. `complete`: with both its size and its time. */
export interface Stamp { key: string; complete: boolean }
/** 'gone' if the server says there is no such file; undefined if it didn't answer the question. */
export type OnServer = Stamp | 'gone' | undefined;

export const stamp = (size: unknown, time: unknown): Stamp => {
    const known = (n: unknown, least: number) => typeof n === 'number' && Number.isFinite(n) && n >= least;
    return { key: `${size}:${time}`, complete: known(size, 0) && known(time, 1) };
};

const keyOf = (s: OnServer) => (typeof s === 'object' ? s.key : String(s));

export function decideSave(save: {
    connected: boolean;
    sameServer: boolean;
    /** The file as this copy was made from it, or as the last save from here left it. */
    before: OnServer;
    /** The file right now. */
    now: OnServer;
    /** The file as it was when the person agreed to replace it. */
    agreed?: { to: OnServer; content?: string | null; last?: unknown };
    /** What is in the file right now, as a hash; null if it couldn't be read, undefined if it wasn't compared (too large). */
    content?: string | null;
    /** The contents that can be replaced without losing anything: what this copy was made from, and the save itself. */
    known?: (string | undefined)[];
    /** The last save to this file by any tab, now and when this copy last knew the file. */
    last?: unknown;
    seen?: unknown;
}): 'send' | 'ask' | { refuse: string } {
    if (!save.connected) return { refuse: 'Your save was not uploaded: no connection. Reconnect, then save again.' };
    if (!save.sameServer) return { refuse: 'Your save was not uploaded: this tab is now connected to another server.' };
    // Agreed, but only to what was there then
    if (save.agreed && keyOf(save.agreed.to) === keyOf(save.now) && save.agreed.content === save.content && save.agreed.last === save.last) return 'send';
    if (save.now === 'gone') return 'send'; // nothing there that could be lost
    if (save.content !== undefined) return save.content !== null && save.known?.includes(save.content) ? 'send' : 'ask';
    // Not compared: another tab's save may have left the same size and time, as servers give whole seconds
    if (save.last !== save.seen) return 'ask';
    if (typeof save.now !== 'object' || typeof save.before !== 'object') return 'ask';
    return save.now.complete && save.before.complete && save.now.key === save.before.key ? 'send' : 'ask';
}
