/** Lock ShellLeap now: the vault key is forgotten, sessions close, and the window shows the unlock screen. */
export async function lockApp() {
    await window.electron?.invoke('security-lock');
    window.location.reload();
}

/** Event the sidebar's search button sends to open the command palette. */
export const OPEN_PALETTE_EVENT = 'shellleap:open-palette';
