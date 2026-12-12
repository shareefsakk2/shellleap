import { openShells, shellBuffer, shellOs, shellWrite, tapShell } from './ssh';
import { isLocalShell, localShellBuffer, localShellWrite, openLocalShells, tapLocalShell } from './pty';

/**
 * One way to reach any open terminal tab, SSH or local, by its session id. AI tasks and the
 * agents' terminal tools go through here, so a local tab gets exactly the same buffer, tap and
 * write as an SSH one. Which kind a tab is comes from where the main process opened it, never
 * from the window.
 *
 * A local tab is never matched against saved hosts by login: a saved host at localhost with the
 * same user name must not decide what may happen in it.
 */

/** The label every local tab carries in prompts, approval windows and the activity log. */
export const LOCAL_LABEL = 'This computer';

export type ShellKind = 'ssh' | 'local';

/** The SSH login of an open SSH tab. */
export type SshTarget = ReturnType<typeof openShells>[number];

export type OpenTerminal = { kind: 'ssh'; id: string; ssh: SshTarget } | { kind: 'local'; id: string; label: string };

/** Every open terminal tab: SSH tabs with their login, local tabs labelled "This computer". */
export function openTerminals(): OpenTerminal[] {
    return [
        ...openShells().map((ssh) => ({ kind: 'ssh' as const, id: ssh.id, ssh })),
        ...openLocalShells().map((l) => ({ kind: 'local' as const, id: l.id, label: LOCAL_LABEL })),
    ];
}

/** Which kind an open tab is, or undefined when no such tab is open. */
export function shellKind(id: string): ShellKind | undefined {
    if (openShells().some((x) => x.id === id)) return 'ssh';
    if (isLocalShell(id)) return 'local';
    return undefined;
}

export function isShellOpen(id: string): boolean {
    return shellKind(id) !== undefined;
}

/** The SSH login of an open SSH tab; undefined for local tabs and closed ones. */
export function sshTarget(id: string): SshTarget | undefined {
    return openShells().find((x) => x.id === id);
}

export function terminalBuffer(id: string): string | null {
    const kind = shellKind(id);
    return kind === 'ssh' ? shellBuffer(id) : kind === 'local' ? localShellBuffer(id) : null;
}

export function tapTerminal(id: string, fn: (text: string) => void): () => void {
    return shellKind(id) === 'local' ? tapLocalShell(id, fn) : tapShell(id, fn);
}

export function terminalWrite(id: string, data: string): boolean {
    const kind = shellKind(id);
    return kind === 'ssh' ? shellWrite(id, data) : kind === 'local' ? localShellWrite(id, data) : false;
}

/** This computer's OS, in the words shellOs uses for servers. */
export function localOs(platform: string = process.platform): string {
    return platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform;
}

/** The OS of an open tab: detected for SSH (undefined until known), this computer's for local. */
export function terminalOs(id: string): string | undefined {
    const kind = shellKind(id);
    return kind === 'ssh' ? shellOs(id) : kind === 'local' ? localOs() : undefined;
}

/**
 * Typing into a local tab clears the line with Ctrl-E Ctrl-U and waits for a prompt that ends
 * like a POSIX one. PowerShell and cmd do neither reliably, so on Windows nothing types into a
 * local tab on its own: the reason, or '' when typing is fine.
 */
export function localTypingRefusal(platform: string = process.platform): string {
    return platform === 'win32'
        ? 'AI can’t type into local terminals on Windows yet: PowerShell and cmd don’t clear a half-typed line the way ShellLeap needs, so an approved command could run with other text. Use an SSH tab, or run the command yourself.'
        : '';
}
