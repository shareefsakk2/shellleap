import { create } from 'zustand';

/**
 * Live connection state for each open tab, keyed by session id.
 * Deliberately NOT persisted: after a restart nothing is connected.
 */
export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error';

export interface ConnectionInfo {
    state: ConnectionState;
    /** Human-readable reason for 'disconnected' / 'error'. */
    message?: string;
    /** Epoch ms when the current connection became ready. */
    connectedAt?: number;
}

export interface TunnelStatus {
    type: 'local' | 'remote' | 'dynamic';
    srcPort: number;
    dstHost?: string;
    dstPort?: number;
    state: 'starting' | 'active' | 'error';
    message?: string;
}

interface ConnectionStore {
    connections: Record<string, ConnectionInfo>;
    /** Live port-forward state per terminal session. */
    tunnels: Record<string, TunnelStatus[]>;
    setTunnels: (id: string, tunnels: TunnelStatus[]) => void;
    /** Bumped to ask a tab's view to reconnect. */
    reconnectRequests: Record<string, number>;
    setConnection: (id: string, info: ConnectionInfo) => void;
    clearConnection: (id: string) => void;
    requestReconnect: (id: string) => void;
}

export const useConnectionStore = create<ConnectionStore>()((set) => ({
    connections: {},
    tunnels: {},
    setTunnels: (id, tunnels) => set((s) => ({ tunnels: { ...s.tunnels, [id]: tunnels } })),
    reconnectRequests: {},
    requestReconnect: (id) =>
        set((s) => ({ reconnectRequests: { ...s.reconnectRequests, [id]: (s.reconnectRequests[id] || 0) + 1 } })),
    setConnection: (id, info) =>
        set((s) => ({ connections: { ...s.connections, [id]: info } })),
    clearConnection: (id) =>
        set((s) => {
            const next = { ...s.connections };
            delete next[id];
            const requests = { ...s.reconnectRequests };
            delete requests[id];
            const tunnels = { ...s.tunnels };
            delete tunnels[id];
            return { connections: next, reconnectRequests: requests, tunnels };
        }),
}));

export const isLive = (info?: ConnectionInfo) =>
    info?.state === 'connected' || info?.state === 'connecting';

export const stateLabel: Record<ConnectionState, string> = {
    idle: 'Not connected',
    connecting: 'Connecting',
    connected: 'Connected',
    disconnected: 'Disconnected',
    error: 'Connection failed',
};
