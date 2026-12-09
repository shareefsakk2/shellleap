import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import electronStorage from '@/utils/electronStorage';

export interface Snippet {
    id: string;
    name: string;
    /** May span several lines; each line is sent as if typed and followed by Enter. */
    command: string;
    /** Hosts this snippet is offered for. Empty or missing means every host. */
    hostIds?: string[];
    /** Press Enter after the command. */
    runImmediately: boolean;
    createdAt: number;
    lastUsedAt?: number;
}

export type SnippetInput = Omit<Snippet, 'id' | 'createdAt' | 'lastUsedAt'>;

interface SnippetState {
    snippets: Snippet[];
    /** Adds a snippet and returns it. */
    add: (snippet: SnippetInput) => Snippet;
    update: (id: string, patch: Partial<SnippetInput>) => void;
    remove: (id: string) => void;
    markUsed: (id: string) => void;
}

export const useSnippetStore = create<SnippetState>()(
    persist(
        (set) => ({
            snippets: [],
            add: (input) => {
                const snippet: Snippet = { ...input, id: crypto.randomUUID(), createdAt: Date.now() };
                set((state) => ({ snippets: [...state.snippets, snippet] }));
                return snippet;
            },
            update: (id, patch) =>
                set((state) => ({ snippets: state.snippets.map((s) => (s.id === id ? { ...s, ...patch } : s)) })),
            remove: (id) => set((state) => ({ snippets: state.snippets.filter((s) => s.id !== id) })),
            markUsed: (id) =>
                set((state) => ({ snippets: state.snippets.map((s) => (s.id === id ? { ...s, lastUsedAt: Date.now() } : s)) })),
        }),
        {
            name: 'snippet-storage',
            storage: createJSONStorage(() => electronStorage),
        }
    )
);

export const isGlobalSnippet = (s: Snippet) => !s.hostIds || s.hostIds.length === 0;

/** Most recently used first, then newest first. */
export const byRecentUse = (a: Snippet, b: Snippet) =>
    (b.lastUsedAt || 0) - (a.lastUsedAt || 0) || b.createdAt - a.createdAt;

/** Snippets available on any of these hosts (global ones plus host-specific), most recently used first. */
export function snippetsForHosts(hostIds: string[], list: Snippet[] = useSnippetStore.getState().snippets): Snippet[] {
    return list.filter((s) => isGlobalSnippet(s) || s.hostIds!.some((h) => hostIds.includes(h))).sort(byRecentUse);
}

/** Snippets available on this host (global ones plus host-specific), most recently used first. */
export function snippetsForHost(hostId: string, list?: Snippet[]): Snippet[] {
    return snippetsForHosts([hostId], list);
}

/** The keystrokes a snippet sends: lines joined with Enter, plus a final Enter when it runs immediately. */
export function snippetPayload(snippet: Pick<Snippet, 'command' | 'runImmediately'>): string {
    const body = snippet.command.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n').join('\r');
    return snippet.runImmediately ? body + '\r' : body;
}
