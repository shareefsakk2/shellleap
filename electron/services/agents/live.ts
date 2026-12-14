import { BrowserWindow } from 'electron';
import { onVaultLock } from '../storage';

/**
 * What agents are doing right now, for the Live activity drawer. Kept in memory only (the
 * activity log is the permanent record) and cleared on lock. Details are already redacted
 * by the caller, as for the activity log.
 */

export interface LiveCall {
    id: number;
    agent: string;
    tool: string;
    title: string;
    host?: string;
    detail?: string;
    startedAt: number;
    endedAt?: number;
    /** Set while an approval window or login prompt waits for the person. */
    waiting?: boolean;
    result?: 'ok' | 'refused' | 'failed';
    reason?: string;
}

const MAX = 200;
let calls: LiveCall[] = [];
let nextId = 1;

/** Every open window (none when run outside Electron, as in tests). */
const windows = () => (BrowserWindow?.getAllWindows?.() ?? []).filter((w) => !w.isDestroyed());

function send(call: LiveCall) {
    for (const w of windows()) w.webContents.send('agents-activity', call);
}

export function callStarted(c: Omit<LiveCall, 'id' | 'startedAt'>): number {
    const call: LiveCall = { ...c, id: nextId++, startedAt: Date.now() };
    calls.push(call);
    if (calls.length > MAX) calls = calls.slice(-MAX);
    send(call);
    return call.id;
}

export function callUpdated(id: number | undefined, patch: Partial<Omit<LiveCall, 'id'>>) {
    if (!id) return;
    const call = calls.find((c) => c.id === id);
    if (!call) return;
    Object.assign(call, patch);
    send(call);
}

export function liveCalls(): LiveCall[] {
    return calls;
}

onVaultLock(() => {
    calls = [];
    for (const w of windows()) w.webContents.send('agents-activity-clear');
});
