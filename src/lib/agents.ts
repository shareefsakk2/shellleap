import { create } from 'zustand';
import { aiCall } from './ai';

/** -1 hidden, 0 listed, 1 read. */
export type AgentTier = -1 | 0 | 1 | 2 | 3;

export interface AgentGrant {
    tier?: AgentTier;
    approvedAt?: string;
    productionAllowed?: boolean;
    /** What the agent can actually do here, after production and data policy. */
    effective: AgentTier;
}

export interface AgentInfo {
    id: string;
    name: string;
    hint: string;
    createdAt: string;
    lastUsedAt?: string;
    revokedAt?: string;
    defaultTier: -1 | 0;
    approval?: 'every' | 'destructive' | 'never';
    grants: Record<string, AgentGrant>;
}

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
