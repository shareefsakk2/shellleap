import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export interface Tunnel {
    /** local: this machine → server side. remote: server port → this machine. dynamic: SOCKS proxy. */
    type: 'local' | 'remote' | 'dynamic';
    /** local/dynamic: port on this computer. remote: port opened on the server. */
    srcPort: number;
    dstHost?: string;
    dstPort?: number;
}

/** Colour tags for telling environments apart at a glance. */
export const HOST_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;
export type HostColor = (typeof HOST_COLORS)[number];

export interface Host {
    id: string;
    label: string;
    address: string;
    username: string;
    identityId?: string; // Reference to Identity store
    groupId?: string;
    port?: number;
    jumpHostId?: string; // ID of another Host to use as a jump server
    tunnels?: Tunnel[];
    defaultPath?: string;
    /** Let the server use this computer's SSH agent (git, onward ssh). */
    agentForward?: boolean;
    /** Typed into the shell right after login. */
    startupCommand?: string;
    /** Environment variables sent with the shell (the server must allow them via AcceptEnv). */
    env?: { key: string; value: string }[];
    color?: HostColor;
    /** Production: blocked for AI and agents unless changed here. Also implied by a group named prod/production. */
    production?: boolean;
    /** Where this host's terminal output and files may be sent. Unset: allow, or never for production. */
    aiPolicy?: 'allow' | 'local' | 'never';
    /** A separate saved login used only when an agent works on this host. */
    agentIdentityId?: string;
}

export interface Group {
    id: string;
    name: string;
    parentId?: string;
}

interface HostState {
    hosts: Host[];
    groups: Group[];
    addHost: (host: Host) => void;
    updateHost: (id: string, host: Partial<Host>) => void;
    removeHost: (id: string) => void;
    addGroup: (group: Group) => void;
    updateGroup: (id: string, group: Partial<Group>) => void;
    removeGroup: (id: string) => void;
    updateHosts: (ids: string[], updated: Partial<Host>) => void;
}

import electronStorage from '@/utils/electronStorage';

/** The host last added or edited here, so its card can flash once. Not saved. */
export const hostTouched = { id: '', at: 0 };
function touchHost(id: string): false {
    hostTouched.id = id;
    hostTouched.at = Date.now();
    return false;
}

export const useHostStore = create<HostState>()(
    persist(
        (set) => ({
            hosts: [],
            groups: [],
            addHost: (host) => {
                touchHost(host.id);
                set((state) => ({ hosts: [...state.hosts, host] }));
            },
            updateHost: (id, updated) =>
                touchHost(id) ||
                set((state) => ({
                    hosts: state.hosts.map((h) => (h.id === id ? { ...h, ...updated } : h)),
                })),
            updateHosts: (ids, updated) =>
                set((state) => ({
                    hosts: state.hosts.map((h) => (ids.includes(h.id) ? { ...h, ...updated } : h)),
                })),
            removeHost: (id) =>
                set((state) => ({ hosts: state.hosts.filter((h) => h.id !== id) })),
            addGroup: (group) => set((state) => ({ groups: [...state.groups, group] })),
            updateGroup: (id, updated) =>
                set((state) => ({
                    groups: state.groups.map((g) => (g.id === id ? { ...g, ...updated } : g)),
                })),
            removeGroup: (id) =>
                set((state) => {
                    const groupToRemove = state.groups.find(g => g.id === id);
                    return {
                        groups: state.groups.filter((g) => g.id !== id),
                        // Reset hosts in this group
                        hosts: state.hosts.map(h => h.groupId === id ? { ...h, groupId: undefined } : h)
                    };
                }),
        }),
        {
            name: 'host-storage',
            storage: createJSONStorage(() => electronStorage),
        }
    )
);
