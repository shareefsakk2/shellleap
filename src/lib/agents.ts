import { create } from 'zustand';
import { aiCall } from './ai';

/** What an agent may do on one server. */
/** 'unset': not decided yet; the agent's first request naming the server asks you. */
export type AccessLevel = 'unset' | 'off' | 'read' | 'ask' | 'full';

export interface AgentInfo {
    id: string;
    name: string;
    hint: string;
    createdAt: string;
    lastUsedAt?: string;
    revokedAt?: string;
    /** Level per server id; a server not listed is Off. */
    access: Record<string, AccessLevel>;
}

/** The id under which an agent's level for this computer (local terminal tabs) is stored. */
export const AGENT_LOCAL_ID = '@local';

export interface AgentHost {
    id: string;
    label: string;
    address: string;
    production: boolean;
    policy: 'allow' | 'local' | 'never';
}

export interface AgentsStatus {
    locked: boolean;
    enabled?: boolean;
    paused?: boolean;
    agents?: AgentInfo[];
    hosts?: AgentHost[];
    connected?: { agentId: string; name: string; since: number; calls: number; busy: number }[];
    hostConnections?: { agentId: string; hostId: string; busy: number }[];
    streams?: number;
}

export interface PairResult {
    agentId: string;
    token: string;
    setup: { claude: string; json: string };
}

interface AgentsState {
    status: AgentsStatus | null;
    refresh: () => Promise<void>;
    /** Call an agents-* channel; every answer carries the new status. */
    act: <T = Record<string, unknown>>(channel: string, args?: unknown) => Promise<T>;
}

export const useAgents = create<AgentsState>((set) => ({
    status: null,
    refresh: async () => {
        try {
            const r = await aiCall<{ status: AgentsStatus }>('agents-status');
            set({ status: r.status });
        } catch {
            /* keep the last status */
        }
    },
    act: async (channel, args) => {
        const r = await aiCall<{ status: AgentsStatus }>(channel, args);
        set({ status: r.status });
        return r as never;
    },
}));

let subscribed = false;
/** Follow live changes (connections, streams, lock) pushed from the main process. */
export function subscribeAgents() {
    if (subscribed || typeof window === 'undefined' || !window.electron) return;
    subscribed = true;
    window.electron.on('agents-changed', (_e: unknown, status: AgentsStatus) => useAgents.setState({ status }));
    useAgents.getState().refresh();
}

/** One agent tool call, as the Live activity drawer shows it. Details are already redacted. */
export interface LiveCall {
    id: number;
    agent: string;
    tool: string;
    title: string;
    host?: string;
    detail?: string;
    startedAt: number;
    endedAt?: number;
    /** An approval window or question is waiting for you. */
    waiting?: boolean;
    result?: 'ok' | 'refused' | 'failed';
    reason?: string;
}

interface ActivityState {
    calls: LiveCall[];
    open: boolean;
    setOpen: (open: boolean) => void;
}

export const useAgentActivity = create<ActivityState>((set) => ({
    calls: [],
    open: false,
    setOpen: (open) => set({ open }),
}));

let followingActivity = false;
/** Follow agent calls as they start, wait on you and finish. Kept in memory only; cleared on lock. */
export function subscribeActivity() {
    if (followingActivity || typeof window === 'undefined' || !window.electron) return;
    followingActivity = true;
    window.electron.on('agents-activity', (_e: unknown, call: LiveCall) =>
        useAgentActivity.setState((s) => {
            const i = s.calls.findIndex((c) => c.id === call.id);
            const calls = i === -1 ? [...s.calls, call].slice(-200) : s.calls.map((c, j) => (j === i ? call : c));
            return { calls };
        })
    );
    window.electron.on('agents-activity-clear', () => useAgentActivity.setState({ calls: [] }));
    aiCall<{ calls: LiveCall[] }>('agents-activity')
        .then((r) => useAgentActivity.setState((s) => (s.calls.length ? s : { calls: r.calls ?? [] })))
        .catch(() => {}); /* locked or agents off: starts empty */
}
