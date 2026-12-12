'use client';

import { create } from 'zustand';

/**
 * Window side of the AI gateway. Keys, redaction and the calls themselves stay in the
 * main process; this file only asks for things by id and shows what comes back.
 */

export type ProviderKind = 'anthropic' | 'openai' | 'local';
export type Purpose = 'command' | 'explain' | 'summarise' | 'ask' | 'file-explain' | 'file-edit' | 'folder';

export interface AiStatus {
    unlocked: boolean;
    enabled?: boolean;
    configured?: boolean;
    provider?: ProviderKind;
    models?: Partial<Record<ProviderKind, string>>;
    model?: string;
    openaiUrl?: string;
    localUrl?: string;
    hasKey?: Record<ProviderKind, boolean>;
    localOnly?: boolean;
    preview?: boolean;
    /** What AI tasks may do per saved server id; missing means ask on first use. */
    taskAccess?: Record<string, 'off' | 'read' | 'ask' | 'full'>;
    hidden?: boolean;
    whatsNewSeen?: boolean;
    ctrlIHintOff?: boolean;
    isLocal?: boolean;
    destination?: string;
}

export class AiError extends Error {
    constructor(message: string, public blocked = false) {
        super(message);
    }
}

/** Call an AI channel; a refusal becomes an AiError with a message fit to show. */
export async function aiCall<T = Record<string, unknown>>(channel: string, args?: unknown): Promise<T> {
    const res = await window.electron.invoke(channel, args);
    if (!res?.ok) throw new AiError(res?.error || 'Something went wrong', !!res?.blocked);
    return res as T;
}

interface AiState {
    status: AiStatus | null;
    refresh: () => Promise<void>;
    configure: (patch: Partial<Omit<AiStatus, 'unlocked' | 'hasKey'>>) => Promise<void>;
    setStatus: (s: AiStatus) => void;
}

export const useAi = create<AiState>((set) => ({
    status: null,
    refresh: async () => {
        try {
            const r = await aiCall<{ status: AiStatus }>('ai-status');
            set({ status: r.status });
        } catch {
            set({ status: { unlocked: false } }); // main process not ready or locked: show it as locked
        }
    },
    configure: async (patch) => {
        const r = await aiCall<{ status: AiStatus }>('ai-configure', patch);
        set({ status: r.status });
    },
    setStatus: (status) => set({ status }),
}));

/** AI is on and has what it needs to answer. */
export const aiReady = (s: AiStatus | null) => !!s?.unlocked && !!s.enabled && !!s.configured;
/** Show "set up AI" hints: AI is off and the person hasn't hidden it. */
export const aiDiscoverable = (s: AiStatus | null) => !!s?.unlocked && !s.enabled;

export interface Prepared {
    id: string;
    preview: string;
    redactions: Record<string, number>;
    redactionTotal: number;
    destination: string;
    local: boolean;
    model: string;
    needsPreview: boolean;
    /** A follow-up: the earlier turns of its conversation are sent again with it. */
    followUp?: boolean;
}

/** Prose and command blocks of a text answer, split and checked in the main process. */
export type AnswerPart = { t: 'text'; s: string } | { t: 'code'; s: string; insert?: string; danger?: string | null };

export type RunResult =
    | { kind: 'command'; command: string; danger: string | null; model: string }
    | { kind: 'text'; text: string; parts?: AnswerPart[]; threadId?: string; model: string }
    | { kind: 'edit'; editId: string; path: string; original: string; next: string; model: string };

export interface AiRequest {
    purpose: Purpose;
    /** Saved host id; leave out for a local shell. */
    hostId?: string;
    /** The terminal tab or SFTP session the text came from; the main process checks where it connected. */
    sessionId?: string;
    text?: string;
    request?: string;
    file?: { sessionId: string; path: string };
    /** Ask more about an earlier answer in the drawer. */
    followUp?: { threadId: string; question: string };
}

/** The last `lines` lines of an xterm buffer up to the cursor row, trailing blanks dropped. */
export function recentLines(
    term: { buffer: { active: { length: number; baseY: number; cursorY: number; getLine: (i: number) => { translateToString: (trim?: boolean) => string } | undefined } } },
    lines: number
): string {
    const buf = term.buffer.active;
    // Rows below the cursor are empty screen, not output
    const end = Math.min(buf.length, buf.baseY + buf.cursorY + 1);
    const out: string[] = [];
    for (let i = Math.max(0, end - lines); i < end; i++) out.push(buf.getLine(i)?.translateToString(true) ?? '');
    while (out.length && !out[out.length - 1].trim()) out.pop();
    while (out.length && !out[0].trim()) out.shift();
    return out.join('\n');
}
