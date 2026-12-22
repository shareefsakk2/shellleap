import crypto from 'crypto';
import { spawn } from './pool';
import { StreamRedactor } from '../ai/redact';
import { knownSecrets } from '../ai/vault';
import { shellQuote } from '../ai/commands';
import { isVaultUnlocked, onVaultLock } from '../storage';
import { workSource } from '../stopWork';

/**
 * stream_log: follow a log file and hand new lines to the agent from a cursor.
 * Output is redacted as it arrives. A stream ends after 10 minutes, after 4 MB, when
 * stopped, when the agent disconnects, or when ShellLeap locks.
 */

const MAX_AGE_MS = 10 * 60_000;
const MAX_BYTES = 4 * 1024 * 1024;
const KEEP_LINES = 5000;
const PER_AGENT = 3;

interface Stream {
    id: string;
    agentId: string;
    connId: string;
    hostId: string;
    path: string;
    lines: string[];
    /** Line number (from the start of the stream) of lines[0]. */
    base: number;
    partial: string;
    bytes: number;
    started: number;
    ended?: string;
    stop?: () => void;
    timer: NodeJS.Timeout;
    redactor: StreamRedactor;
    /** Throws when the agent may no longer read this. */
    still: () => void;
}

const streams = new Map<string, Stream>();
workSource(() => [...streams.values()].filter((s) => !s.ended).map((s) => ({ allowed: () => (s.still(), true), stop: (why) => end(s, why) })));

/**
 * Use the current secret list (cached for 2 s): a secret saved since the stream began is
 * caught too. Locked, the list would be thinner, so the one it had is kept.
 */
function refreshSecrets(s: Stream) {
    if (isVaultUnlocked()) s.redactor.setSecrets(knownSecrets());
}

function end(s: Stream, why: string) {
    if (s.ended) return;
    s.ended = why;
    clearTimeout(s.timer);
    refreshSecrets(s);
    const rest = s.redactor.flush() + '';
    if (rest) add(s, rest, true);
    try { s.stop?.(); } catch { /* gone */ }
}

function add(s: Stream, text: string, final = false) {
    const all = (s.partial + text).split('\n');
    s.partial = final ? '' : all.pop() ?? '';
    if (final && all.at(-1) === '') all.pop();
    s.lines.push(...all);
    if (s.lines.length > KEEP_LINES) {
        const drop = s.lines.length - KEEP_LINES;
        s.lines.splice(0, drop);
        s.base += drop;
    }
}

export async function openStream(agentId: string, connId: string, hostId: string, realPath: string, still: () => void) {
    const mine = [...streams.values()].filter((s) => s.agentId === agentId && !s.ended);
    if (mine.length >= PER_AGENT) throw new Error(`At most ${PER_AGENT} streams at once. Stop one with stop_stream first.`);
    const s: Stream = {
        id: crypto.randomUUID(),
        agentId,
        connId,
        hostId,
        path: realPath,
        lines: [],
        base: 0,
        partial: '',
        bytes: 0,
        started: Date.now(),
        timer: setTimeout(() => end(s, 'ran for 10 minutes'), MAX_AGE_MS),
        redactor: new StreamRedactor(knownSecrets()),
        still,
    };
    streams.set(s.id, s);
    try {
        s.stop = await spawn(
            agentId,
            hostId,
            // -f follows the file that was checked, not whatever is renamed into its place later
            `tail -n 0 -f -- ${shellQuote(realPath)}`,
            (chunk) => {
                if (s.ended) return;
                s.bytes += Buffer.byteLength(chunk);
                refreshSecrets(s);
                const safe = s.redactor.push(chunk);
                if (safe) add(s, safe);
                if (s.bytes > MAX_BYTES) end(s, 'reached 4 MB');
            },
            () => end(s, 'the server closed it'),
            still
        );
        // Stopped while it was starting: end it now that there is something to end
        if (s.ended) {
            s.stop();
            throw new Error(`Following the log was stopped: ${s.ended}.`);
        }
    } catch (e) {
        end(s, 'could not start');
        streams.delete(s.id);
        throw e;
    }
    return { stream_id: s.id, path: realPath, note: 'Call read_stream with this id to get new lines. It stops after 10 minutes or 4 MB.' };
}

export function readStream(agentId: string, id: string, cursor: number | undefined, maxLines: number) {
    const s = streams.get(id);
    if (!s || s.agentId !== agentId) throw new Error('Unknown stream id');
    if (!s.ended) {
        refreshSecrets(s);
        const ready = s.redactor.drain();
        if (ready) add(s, ready);
    }
    const from = Math.max(cursor ?? s.base, s.base);
    const n = Math.min(Math.max(1, maxLines || 200), 2000);
    const slice = s.lines.slice(from - s.base, from - s.base + n);
    const next = from + slice.length;
    const out = { lines: slice, cursor: next, skipped: cursor !== undefined && cursor < s.base ? s.base - cursor : 0, ended: s.ended ?? null, more: next < s.base + s.lines.length };
    // Forget a finished stream once everything was read
    if (s.ended && !out.more) setTimeout(() => streams.delete(id), 60_000).unref();
    return out;
}

/** Whether this agent may still read from the server its stream follows. Ends the stream when not. */
export function mayReadStream(agentId: string, id: string): boolean {
    const s = streams.get(id);
    if (!s || s.agentId !== agentId) return true; // readStream says it is unknown
    try {
        s.still();
        return true;
    } catch {
        end(s, 'access was taken away');
        return false;
    }
}

export function stopStream(agentId: string, id: string) {
    const s = streams.get(id);
    if (!s || s.agentId !== agentId) throw new Error('Unknown stream id');
    end(s, 'stopped');
    return { stopped: true };
}

export function listStreams(agentId: string) {
    return [...streams.values()].filter((s) => s.agentId === agentId).map((s) => ({ stream_id: s.id, host: s.hostId, path: s.path, ended: s.ended ?? null }));
}

export function endWhere(pred: (s: { agentId: string; connId: string; hostId: string }) => boolean, why: string) {
    for (const s of streams.values()) if (pred(s)) end(s, why);
}

export function activeStreamCount() {
    return [...streams.values()].filter((s) => !s.ended).length;
}

onVaultLock(() => {
    endWhere(() => true, 'ShellLeap locked');
    streams.clear();
});
