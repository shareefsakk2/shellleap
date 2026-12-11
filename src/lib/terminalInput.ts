import { useSessionStore } from '@/stores/sessionStore';

/**
 * One place that sends keystrokes to a terminal session, so typing, broadcast and
 * snippets all take the same path. Local shells and SSH shells use different channels.
 */
export const isLocalSession = (id: string) => id.startsWith('local-');

export function sendInput(sessionId: string, data: string) {
    window.electron?.send(isLocalSession(sessionId) ? 'pty-input' : 'ssh-input', { id: sessionId, data });
}

/** The terminal panes of the tab that holds this pane (the tab itself plus its split). */
export function panesOfTab(paneId: string): string[] {
    const tab = useSessionStore.getState().sessions.find((s) => s.id === paneId || s.split?.id === paneId);
    if (!tab) return [paneId];
    return [tab, tab.split].filter((p): p is NonNullable<typeof p> => !!p && p.type !== 'sftp').map((p) => p.id);
}

/** Where typing in this pane goes: just here, or to every pane of the tab when broadcast is on. */
export function inputTargets(paneId: string): string[] {
    const tab = useSessionStore.getState().sessions.find((s) => s.id === paneId || s.split?.id === paneId);
    return tab?.broadcast ? panesOfTab(paneId) : [paneId];
}

/** Every open terminal pane, for "send to several tabs". */
export function allTerminalPanes(sessions = useSessionStore.getState().sessions): { id: string; tabId: string; hostId: string; type: 'ssh' | 'local' }[] {
    const out: { id: string; tabId: string; hostId: string; type: 'ssh' | 'local' }[] = [];
    for (const s of sessions) {
        if (s.type !== 'sftp') out.push({ id: s.id, tabId: s.id, hostId: s.hostId, type: s.type });
        if (s.split && s.split.type !== 'sftp') out.push({ id: s.split.id, tabId: s.id, hostId: s.split.hostId, type: s.split.type });
    }
    return out;
}
