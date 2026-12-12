import { ipcMain, WebContents, app } from 'electron';
import os from 'os';
import fs from 'fs';
import { OutputPipe } from './outputPipe';
import { onVaultLock, noteSessionActivity } from './storage';

/**
 * Local terminal tabs: a shell on this computer through node-pty. Same shape as the SSH
 * terminal (connect/input/resize/disconnect, buffer for reattach) on `pty-*` channels.
 */

type Pty = import('node-pty').IPty;

interface LocalSession {
    pty: Pty;
    pipe: OutputPipe;
    closed: boolean;
}

const BUFFER_LIMIT = 2 * 1024 * 1024;
const sessions = new Map<string, LocalSession>();

let ptyModule: typeof import('node-pty') | null | undefined;
function loadPty() {
    if (ptyModule !== undefined) return ptyModule;
    try {
        ptyModule = require('node-pty');
    } catch (e: any) {
        console.error('[PTY] node-pty failed to load:', e.message);
        ptyModule = null;
    }
    return ptyModule;
}

/** True for an open local terminal tab. */
export function isLocalShell(id: string): boolean {
    const s = sessions.get(id);
    return !!s && !s.closed;
}

/** The open local terminal tabs (for AI tasks and agent terminal tools). */
export function openLocalShells(): { id: string; label: string }[] {
    return [...sessions.entries()].filter(([, s]) => !s.closed).map(([id]) => ({ id, label: 'This computer' }));
}

/** What a local tab has printed recently (the reattach buffer), or null when it isn't open. */
export function localShellBuffer(id: string): string | null {
    const s = sessions.get(id);
    return s && !s.closed ? s.pipe.buffer() : null;
}

/** Listen to one local tab's output as it arrives (AI tasks). Returns the unsubscribe. */
const taps = new Map<string, Set<(text: string) => void>>();
export function tapLocalShell(id: string, fn: (text: string) => void): () => void {
    if (!taps.has(id)) taps.set(id, new Set());
    taps.get(id)!.add(fn);
    return () => {
        taps.get(id)?.delete(fn);
        if (!taps.get(id)?.size) taps.delete(id);
    };
}
const tapped = (id: string, data: string) => {
    const fns = taps.get(id);
    if (fns) for (const fn of fns) try { fn(data); } catch { /* listener */ }
};

/** Type into a local tab, as if the person typed it. False when the tab isn't open. */
export function localShellWrite(id: string, data: string): boolean {
    const s = sessions.get(id);
    if (!s || s.closed) return false;
    s.pty.write(data);
    return true;
}

export function defaultShell(): { file: string; args: string[] } {
    if (process.platform === 'win32') {
        const ps = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
        return { file: fs.existsSync(ps) ? ps : process.env.COMSPEC || 'cmd.exe', args: [] };
    }
    const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
    // Login shell, so profile files set PATH the way a normal terminal would
    return { file: shell, args: process.platform === 'darwin' || /bash|zsh|fish/.test(shell) ? ['-l'] : [] };
}

function close(id: string, reason: 'exit' | 'lost', message: string) {
    const s = sessions.get(id);
    if (!s || s.closed) return;
    s.closed = true;
    sessions.delete(id);
    s.pipe.close();
    try { s.pty.kill(); } catch { /* already gone */ }
    if (!s.pipe.sender.isDestroyed()) s.pipe.sender.send(`pty-closed-${id}`, { reason, message });
}

export function setupPtyHandlers() {
    onVaultLock(() => {
        for (const [id, s] of [...sessions]) {
            s.closed = true;
            sessions.delete(id);
            s.pipe.close();
            try { s.pty.kill(); } catch { /* gone */ }
        }
    });
    ipcMain.handle('pty-connect', (event, { id, options = {} }: { id: string; options?: { rows?: number; cols?: number; cwd?: string } }) => {
        const existing = sessions.get(id);
        if (existing && !existing.closed) {
            // The tab's view remounted (split, moved): keep the running shell
            existing.pipe.reattach(event.sender);
            return { success: true, reattached: true };
        }
        const pty = loadPty();
        if (!pty) return { success: false, error: 'Local terminals are not available in this build (node-pty did not load).' };
        const { file, args } = defaultShell();
        const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : os.homedir();
        try {
            const p = pty.spawn(file, args, {
                name: 'xterm-256color',
                cols: options.cols || 80,
                rows: options.rows || 24,
                cwd,
                env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: app.getName() } as Record<string, string>,
            });
            const pipe = new OutputPipe(`pty-data-${id}`, event.sender, { pause: () => p.pause(), resume: () => p.resume() }, BUFFER_LIMIT);
            const s: LocalSession = { pty: p, pipe, closed: false };
            sessions.set(id, s);
            p.onData((data) => (noteSessionActivity(), pipe.push(data), tapped(id, data)));
            p.onExit(({ exitCode }) => close(id, 'exit', exitCode ? `Shell exited with code ${exitCode}` : 'Shell exited'));
            return { success: true, shell: file };
        } catch (e: any) {
            return { success: false, error: `Could not start ${file}: ${e.message}` };
        }
    });

    ipcMain.on('pty-input', (_e, { id, data }) => {
        const s = sessions.get(id);
        if (s && !s.closed) s.pty.write(data);
    });

    ipcMain.on('pty-resize', (_e, { id, size }) => {
        const s = sessions.get(id);
        if (s && !s.closed && size?.cols > 0 && size?.rows > 0) {
            try { s.pty.resize(size.cols, size.rows); } catch { /* exited */ }
        }
    });

    ipcMain.handle('pty-get-buffer', (_e, { id }) => sessions.get(id)?.pipe.buffer() ?? '');

    ipcMain.on('pty-ack', (_e, { id, bytes }) => sessions.get(id)?.pipe.ack(bytes));

    ipcMain.handle('pty-disconnect', (_e, { id }) => {
        const s = sessions.get(id);
        if (!s) return { success: true };
        s.closed = true;
        sessions.delete(id);
        s.pipe.close();
        try { s.pty.kill(); } catch { /* already gone */ }
        return { success: true };
    });

    app.on('before-quit', () => {
        for (const id of [...sessions.keys()]) {
            const s = sessions.get(id)!;
            s.closed = true;
            try { s.pty.kill(); } catch { /* gone */ }
        }
        sessions.clear();
    });
}
