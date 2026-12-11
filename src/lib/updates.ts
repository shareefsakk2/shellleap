'use client';

import { create } from 'zustand';

export interface UpdateState {
    current: string;
    auto: boolean;
    checking: boolean;
    lastChecked?: number;
    available?: { version: string; pageUrl: string; downloadUrl?: string; fileName?: string };
    skipped?: string;
    error?: string;
}

interface Store {
    state: UpdateState | null;
    /** Versions whose notice was closed in this run of the app. */
    closed: string[];
    refresh: () => Promise<void>;
    check: () => Promise<void>;
    setAuto: (on: boolean) => Promise<void>;
    skip: (version: string) => Promise<void>;
    close: (version: string) => void;
    download: (what?: 'file' | 'notes') => void;
}

const invoke = (ch: string, ...a: any[]) => window.electron?.invoke(ch, ...a);

export const useUpdates = create<Store>((set) => ({
    state: null,
    closed: [],
    refresh: async () => set({ state: (await invoke('update-get-state')) ?? null }),
    check: async () => set({ state: (await invoke('update-check')) ?? null }),
    setAuto: async (on) => set({ state: (await invoke('update-set-auto', on)) ?? null }),
    skip: async (version) => set({ state: (await invoke('update-skip', version)) ?? null }),
    close: (version) => set((s) => ({ closed: [...s.closed, version] })),
    download: (what = 'file') => void invoke('update-download', what),
}));

let subscribed = false;
/** Keep the store in step with the main process. Safe to call more than once. */
export function subscribeUpdates() {
    if (subscribed || typeof window === 'undefined' || !window.electron) return;
    subscribed = true;
    useUpdates.getState().refresh().catch(() => {}); /* the update-state event below fills it in */
    window.electron.on('update-state', (_e: any, state: UpdateState) => useUpdates.setState({ state }));
}
