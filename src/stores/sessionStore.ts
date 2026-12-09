import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import electronStorage from '@/utils/electronStorage';

export type SessionType = 'ssh' | 'sftp' | 'local';

/** Hosts id used by local terminal tabs (no saved host behind them). */
export const LOCAL_HOST_ID = 'local';

/** A second pane shown beside (or below) a tab's main view. */
export interface SplitPane {
    id: string;
    type: SessionType;
    hostId: string;
    direction: 'right' | 'down';
}

export interface Session {
    id: string;
    type: SessionType;
    hostId: string;
    /** Host label at the time the tab was opened. */
    label: string;
    /** Name the user gave the tab, shown instead of `label`. */
    customLabel?: string;
    pinned?: boolean;
    split?: SplitPane;
    /** Typing in one terminal pane of this tab goes to all of them. */
    broadcast?: boolean;
}

export interface RecentEntry {
    hostId: string;
    type: 'ssh' | 'sftp';
    /** Epoch ms of the last time this host was opened with this type. */
    at: number;
}

interface SessionState {
    sessions: Session[];
    activeSessionId: string | null;
    /** Recently closed tabs, newest last. Not persisted. */
    closedStack: Session[];
    /** Hosts opened recently, newest first. Persisted. */
    recent: RecentEntry[];

    addSession: (session: Session) => void;
    removeSession: (id: string) => void;
    removeSessions: (ids: string[]) => void;
    reopenClosed: () => void;
    setActiveSession: (id: string) => void;
    reorderSessions: (fromIndex: number, toIndex: number) => void;
    renameSession: (id: string, name: string) => void;
    togglePin: (id: string) => void;
    setSplit: (id: string, split: SplitPane | undefined) => void;
    toggleBroadcast: (id: string) => void;
}

const CLOSED_LIMIT = 20;
const RECENT_LIMIT = 8;

/** Move this host+type to the front of the recent list. */
const touchRecent = (list: RecentEntry[] | undefined, s: Pick<Session, 'hostId' | 'type'>): RecentEntry[] =>
    s.type === 'local'
        ? list || []
        : [{ hostId: s.hostId, type: s.type, at: Date.now() }, ...(list || []).filter((r) => !(r.hostId === s.hostId && r.type === s.type))].slice(0, RECENT_LIMIT);

/** Pinned tabs always sit before unpinned ones; order is otherwise kept. */
const sortPinned = (list: Session[]) => [...list.filter((s) => s.pinned), ...list.filter((s) => !s.pinned)];

/** "just now", "5 min ago", "3 h ago", "2 d ago" */
export function timeAgo(at: number) {
    const s = Math.max(0, (Date.now() - at) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
}

export const newSessionId = (type: SessionType, hostId: string) =>
    `${type}-${hostId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export const useSessionStore = create<SessionState>()(
    persist(
        (set) => ({
            sessions: [],
            activeSessionId: null,
            closedStack: [],
            recent: [],

            addSession: (session) =>
                set((state) => ({
                    sessions: [...state.sessions, session],
                    activeSessionId: session.id,
                    recent: touchRecent(state.recent, session),
                })),

            removeSession: (id) =>
                set((state) => {
                    const index = state.sessions.findIndex((s) => s.id === id);
                    if (index === -1) return state;
                    const closed = state.sessions[index];
                    const sessions = state.sessions.filter((s) => s.id !== id);
                    let activeSessionId = state.activeSessionId;
                    if (activeSessionId === id) {
                        // Activate the neighbour: the tab that slides into this slot, else the one before it.
                        const next = sessions[index] ?? sessions[index - 1];
                        activeSessionId = next ? next.id : null;
                    }
                    return {
                        sessions,
                        activeSessionId,
                        closedStack: [...state.closedStack, closed].slice(-CLOSED_LIMIT),
                    };
                }),

            removeSessions: (ids) =>
                set((state) => {
                    const drop = new Set(ids);
                    if (!state.sessions.some((s) => drop.has(s.id))) return state;
                    const closed = state.sessions.filter((s) => drop.has(s.id));
                    const sessions = state.sessions.filter((s) => !drop.has(s.id));
                    let activeSessionId = state.activeSessionId;
                    if (activeSessionId && drop.has(activeSessionId)) {
                        // Nearest surviving tab to the left of the old active tab, else the first one.
                        const oldIndex = state.sessions.findIndex((s) => s.id === activeSessionId);
                        const left = state.sessions.slice(0, oldIndex).reverse().find((s) => !drop.has(s.id));
                        activeSessionId = (left ?? sessions[0])?.id ?? null;
                    }
                    return {
                        sessions,
                        activeSessionId,
                        closedStack: [...state.closedStack, ...closed].slice(-CLOSED_LIMIT),
                    };
                }),

            reopenClosed: () =>
                set((state) => {
                    const stack = [...state.closedStack];
                    const last = stack.pop();
                    if (!last) return state;
                    // Reopen as a fresh connection under a new id
                    const reopened: Session = {
                        ...last,
                        id: newSessionId(last.type, last.hostId),
                        split: last.split ? { ...last.split, id: newSessionId(last.split.type, last.split.hostId) } : undefined,
                    };
                    return {
                        closedStack: stack,
                        recent: touchRecent(state.recent, reopened),
                        sessions: sortPinned([...state.sessions, reopened]),
                        activeSessionId: reopened.id,
                    };
                }),

            setActiveSession: (id) => set({ activeSessionId: id }),

            reorderSessions: (fromIndex, toIndex) =>
                set((state) => {
                    const sessions = [...state.sessions];
                    const [moved] = sessions.splice(fromIndex, 1);
                    sessions.splice(toIndex, 0, moved);
                    return { sessions: sortPinned(sessions) };
                }),

            renameSession: (id, name) =>
                set((state) => ({
                    sessions: state.sessions.map((s) =>
                        s.id === id ? { ...s, customLabel: name.trim() || undefined } : s
                    ),
                })),

            setSplit: (id, split) =>
                set((state) => ({ sessions: state.sessions.map((s) => (s.id === id ? { ...s, split, broadcast: split ? s.broadcast : false } : s)) })),

            toggleBroadcast: (id) =>
                set((state) => ({ sessions: state.sessions.map((s) => (s.id === id ? { ...s, broadcast: !s.broadcast } : s)) })),

            togglePin: (id) =>
                set((state) => ({
                    sessions: sortPinned(state.sessions.map((s) => (s.id === id ? { ...s, pinned: !s.pinned } : s))),
                })),
        }),
        {
            name: 'session-storage',
            storage: createJSONStorage(() => electronStorage),
            partialize: (state) => ({ sessions: state.sessions, activeSessionId: state.activeSessionId, recent: state.recent }),
        }
    )
);

/** Display name for a tab: custom name, else host label, numbered when several tabs share it. */
export function tabTitle(session: Session, all: Session[]): string {
    if (session.customLabel) return session.customLabel;
    const base = session.label.replace(/^SFTP: /, '');
    const same = all.filter((s) => !s.customLabel && s.type === session.type && s.label.replace(/^SFTP: /, '') === base);
    if (same.length < 2) return base;
    return `${base} (${same.indexOf(session) + 1})`;
}
