'use client';

import { useState, useEffect, useRef } from 'react';
import clsx from 'clsx';
import { useHostStore } from '@/stores/hostStore';
import { useIdentityStore } from '@/stores/identityStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useConnectionStore, type ConnectionState } from '@/stores/connectionStore';
import { FileText, Folder, ArrowUp, RefreshCw, Upload, Download, Edit2, Trash2, Key, Pencil, ExternalLink, HardDrive, Server, Unplug, AlertCircle, FolderPlus, FilePlus, X } from 'lucide-react';
import { useSftpAi } from './ai/SftpAi';
import { Button, Dialog, ConfirmDialog, IconButton, Menu, MenuEntry, Input, Field, Toggle, inputClass, cn, Select } from './ui';
import { buildTarget } from '@/lib/connectConfig';

interface FileEntry {
    name: string;
    type: '-' | 'd';
    size: number;
    modifyTime: number;
}

type Pane = 'local' | 'remote';
type Direction = 'upload' | 'download';

interface SftpViewProps {
    initialHostId?: string;
    /** Whether this tab is the visible one. Auto-connect waits for the first activation. */
    active?: boolean;
}

/** Auto-reconnect backoff after an unexpected drop (ms), same as the terminal. */
const RETRY_DELAYS = [2000, 4000, 8000, 15000, 30000];

interface MenuState {
    visible: boolean;
    x: number;
    y: number;
    /** null: the menu for the pane's empty space. */
    file: FileEntry | null;
    type: Pane;
}

/** One file to transfer. Sources and destinations are full paths. */
interface TransferJob {
    transferId: string;
    type: Direction;
    name: string;
    src: string;
    dst: string;
    dstDir: string;
}

interface TransferRow extends TransferJob {
    transferred: number;
    total: number;
    status: 'queued' | 'active' | 'cancelling' | 'done' | 'error' | 'cancelled';
    error?: string;
}

interface ConflictQuestion {
    type: Direction;
    existing: FileEntry;
    incoming: FileEntry;
    /** Conflicts left in this batch, including this one. */
    remaining: number;
    /** Files in the whole batch. */
    batchSize: number;
}

type ConflictAnswer = { choice: 'replace' | 'skip' | 'cancel'; applyAll: boolean };

interface CreateDialogState {
    pane: Pane;
    kind: 'folder' | 'file';
    value: string;
    error: string | null;
    busy: boolean;
}

const remoteJoinPath = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`);

const newTransferId = () =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `t-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Checks a new file or folder name against the rules and the current listing. */
function validateName(name: string, files: FileEntry[]): string | null {
    if (!name.trim()) return 'Enter a name.';
    if (name.includes('/')) return 'Names can’t contain “/”.';
    if (name === '.' || name === '..') return '“.” and “..” can’t be used as names.';
    if (files.some((f) => f.name === name)) return `“${name}” already exists in this folder. Choose another name.`;
    return null;
}

/**
 * Path bar: an input showing the current folder. Typing edits a draft; Enter navigates
 * (the listing only changes if the folder opens), Escape or leaving the field reverts.
 */
function PathBar({ path, label, error, onNavigate, onClearError }: {
    path: string;
    label: string;
    error: string | null;
    onNavigate: (path: string) => Promise<boolean>;
    onClearError: () => void;
}) {
    const [draft, setDraft] = useState(path);
    const [editing, setEditing] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!editing) setDraft(path);
    }, [path, editing]);

    const revert = () => {
        setEditing(false);
        setDraft(path);
        onClearError();
    };

    return (
        <input
            ref={inputRef}
            value={editing ? draft : path}
            onFocus={() => { setEditing(true); setDraft(path); }}
            onChange={(e) => {
                setDraft(e.target.value);
                if (error) onClearError();
            }}
            onKeyDown={async (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const target = draft.trim() || path;
                    if (await onNavigate(target)) {
                        setEditing(false);
                        inputRef.current?.blur();
                    }
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    revert();
                    inputRef.current?.blur();
                }
            }}
            onBlur={() => { if (editing) revert(); }}
            className={cn(inputClass, 'h-7 flex-1 min-w-0 font-mono text-xs', error && 'border-danger/70 focus:border-danger/70')}
            spellCheck={false}
            aria-label={label}
            aria-invalid={!!error}
            title="Type a path and press Enter. Esc goes back."
        />
    );
}

export function SftpView({ initialHostId, sessionId: propSessionId, active = true }: SftpViewProps & { sessionId: string }) {
    const hosts = useHostStore((state: any) => state.hosts);
    const identities = useIdentityStore((state: any) => state.identities);
    const sftpSettings = useSettingsStore((state) => state.settings.sftp);
    const connectionSettings = useSettingsStore((state) => state.settings.connection);
    const setConnection = useConnectionStore((state) => state.setConnection);

    const [activeHostId, setActiveHostId] = useState(initialHostId || '');
    // Remove local sessionId state, use prop
    const sessionId = propSessionId;

    const [localPath, setLocalPath] = useState(sftpSettings.defaultLocalPath || ''); // Use setting
    const [remotePath, setRemotePath] = useState('.'); // Actual current valid path
    const [pathError, setPathError] = useState<{ local: string | null; remote: string | null }>({ local: null, remote: null });

    const [localFiles, setLocalFiles] = useState<FileEntry[]>([]);
    const [remoteFiles, setRemoteFiles] = useState<FileEntry[]>([]);

    // Async work (the transfer queue) reads the latest values through these
    const localPathRef = useRef(localPath);
    localPathRef.current = localPath;
    const remotePathRef = useRef(remotePath);
    remotePathRef.current = remotePath;
    const sftpAi = useSftpAi({ sessionId, hostId: activeHostId, remotePath: () => remotePathRef.current, onEdited: () => refreshRemote() });
    const localFilesRef = useRef(localFiles);
    localFilesRef.current = localFiles;
    const remoteFilesRef = useRef(remoteFiles);
    remoteFilesRef.current = remoteFiles;

    // `conn` is the connection itself; `status` is just the latest activity text
    // ("Upload complete", "Synced: x"). Keeping them apart means a transfer message
    // can never make a live session look disconnected.
    const [conn, setConn] = useState<ConnectionState>('idle');
    const connRef = useRef<ConnectionState>('idle');
    const [status, setStatus] = useState('Not connected');
    const [retryIn, setRetryIn] = useState<number | null>(null);
    const connectGen = useRef(0);
    const retryCount = useRef(0);
    const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const mounted = useRef(true);
    const reconnectRequest = useConnectionStore((s) => s.reconnectRequests[sessionId] || 0);
    const [showHidden, setShowHidden] = useState(sftpSettings.showHiddenFiles); // Use setting

    // Context Menu State
    const [menu, setMenu] = useState<MenuState>({ visible: false, x: 0, y: 0, file: null, type: 'local' });
    // Selection is per pane; ctrl/cmd-click toggles, shift-click selects a range
    const [selected, setSelected] = useState<{ pane: Pane; names: string[] }>({ pane: 'local', names: [] });
    /** Pane a drag started in, and the pane it is over: drives the drop highlight. */
    const dragFrom = useRef<Pane | null>(null);
    const [dropOn, setDropOn] = useState<Pane | null>(null);
    const selectionAnchor = useRef<string | null>(null);

    const [dialog, setDialog] = useState<{
        type: 'rename' | 'chmod' | 'delete',
        title: string,
        value?: string,
        callback: (value?: string) => void
    } | null>(null);

    const [createDialog, setCreateDialog] = useState<CreateDialogState | null>(null);

    // Replace / skip question for one conflicting file; answered through `conflictResolve`
    const [conflict, setConflict] = useState<ConflictQuestion | null>(null);
    const [conflictApplyAll, setConflictApplyAll] = useState(false);
    const conflictResolve = useRef<((answer: ConflictAnswer) => void) | null>(null);

    // Transfer State: rows for the panel; the queue itself lives in refs
    const [transfers, setTransfers] = useState<Map<string, TransferRow>>(new Map());
    const queue = useRef<string[]>([]);
    const jobs = useRef<Map<string, TransferJob>>(new Map());
    const running = useRef<string | null>(null);

    const patchTransfer = (transferId: string, patch: Partial<TransferRow>) => {
        setTransfers((prev) => {
            const row = prev.get(transferId);
            if (!row) return prev;
            const next = new Map(prev);
            next.set(transferId, { ...row, ...patch });
            return next;
        });
    };

    const removeTransfer = (transferId: string) => {
        setTransfers((prev) => {
            if (!prev.has(transferId)) return prev;
            const next = new Map(prev);
            next.delete(transferId);
            return next;
        });
    };

    /** Finished rows clear themselves after a moment; failed ones stay until dismissed. */
    const removeLater = (transferId: string) => {
        setTimeout(() => {
            if (!mounted.current) return;
            setTransfers((prev) => {
                const row = prev.get(transferId);
                if (!row || (row.status !== 'done' && row.status !== 'cancelled')) return prev;
                const next = new Map(prev);
                next.delete(transferId);
                return next;
            });
        }, 3000);
    };

    useEffect(() => {
        const handleProgress = (_: any, data: any) => {
            // data: { id, transferId, type, file, transferred, total, status? }
            if (data?.id !== sessionId || !data.transferId) return;
            // The final state comes from the transfer's own result; events only move the bar
            if (data.status) return;
            setTransfers((prev) => {
                const row = prev.get(data.transferId);
                // Late events after a cancel are ignored
                if (!row || row.status !== 'active') return prev;
                const next = new Map(prev);
                next.set(data.transferId, { ...row, transferred: data.transferred, total: data.total || row.total });
                return next;
            });
        };

        const unsubscribe = window.electron.on('sftp-transfer-progress', handleProgress);
        return () => unsubscribe?.();
    }, [sessionId]);

    const formatBytes = (bytes: number) => {
        if (!bytes) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    };

    // Report "idle" until this tab is first shown (must run before the auto-connect effect)
    useEffect(() => {
        if (sessionId) setConnection(sessionId, { state: 'idle' });
    }, [sessionId, setConnection]);

    useEffect(() => {
        mounted.current = true;
        return () => {
            // `mounted` alone discards late results; bumping connectGen here would also
            // discard the first connect after StrictMode's dev remount and leave it stuck
            mounted.current = false;
            if (retryTimer.current) clearTimeout(retryTimer.current);
            retryTimer.current = null;
            // An open replace/skip question stops its batch
            conflictResolve.current?.({ choice: 'cancel', applyAll: false });
            conflictResolve.current = null;
        };
    }, []);

    // Auto-connect lazily, once, the first time the tab is shown, so restored tabs
    // don't all connect at startup. Host changes connect from the host picker.
    const autoConnected = useRef(false);
    useEffect(() => {
        if (!active || autoConnected.current || !activeHostId || !sessionId) return;
        autoConnected.current = true;
        if (connRef.current === 'idle') connectRef.current();
    }, [active, activeHostId, sessionId]);

    // "Reconnect" from the tab's context menu
    useEffect(() => {
        if (reconnectRequest > 0) reconnectRef.current();
    }, [reconnectRequest]);

    // The main process tells us when the link drops (server gone, network lost, jump host closed)
    useEffect(() => {
        if (!sessionId) return;
        const handleClosed = (_: any, info?: { message?: string }) => {
            if (!mounted.current) return;
            markLostRef.current(info?.message || 'Connection lost');
        };
        const unsubscribe = window.electron.on(`sftp-closed-${sessionId}`, handleClosed);
        return () => unsubscribe?.();
    }, [sessionId]);

    useEffect(() => {
        // Initial local list only on mount; a default folder that is gone falls back to home
        const initialPath = localPathRef.current;
        listLocalRef.current(initialPath).then((res) => {
            if (!res.success && initialPath) listLocalRef.current('');
        });

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.ctrlKey && (e.key === 'h' || e.key === 'H')) {
                e.preventDefault();
                setShowHidden((prev) => !prev);
            }
        };

        window.addEventListener('keydown', handleKeyDown);

        return () => {
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    useEffect(() => {
        const handleSyncStatus = (_: any, data: any) => {
            if (data.id === sessionId) {
                if (data.status === 'synced') {
                    setStatus(`Synced: ${data.remotePath.split('/').pop()}`);
                    listRemoteRef.current(sessionId, remotePath); // Refresh to show new mtime/size
                } else if (data.status === 'error') {
                    setStatus(`Sync error: ${data.error}`);
                }
            }
        };

        const unsubscribe = window.electron.on('sftp-sync-status', handleSyncStatus);
        return () => unsubscribe?.();
    }, [sessionId, remotePath]);

    /** List a local folder. On failure the current listing stays and the error is returned. */
    const listLocal = async (path: string): Promise<{ success: boolean; error?: string }> => {
        try {
            const res = await window.electron.invoke('sftp-list-local', { path });
            if (res.success) {
                setLocalFiles(res.data);
                setLocalPath(res.currentPath);
                setPathError((p) => (p.local ? { ...p, local: null } : p));
                return { success: true };
            }
            return { success: false, error: res.error || 'Could not open that folder' };
        } catch (e: any) {
            console.error(e);
            return { success: false, error: e?.message || 'Could not open that folder' };
        }
    };

    /** List a remote folder. On failure the current listing stays and the error is returned. */
    const listRemote = async (id: string, path: string): Promise<{ success: boolean; error?: string; disconnected?: boolean }> => {
        try {
            const res = await window.electron.invoke('sftp-list-remote', { id, path });
            if (res.success) {
                setRemoteFiles(res.data);
                setRemotePath(res.path || path);
                setPathError((p) => (p.remote ? { ...p, remote: null } : p));
                return { success: true };
            }
            if (res.disconnected) {
                // Only a live session can be "lost"; an idle or failed one stays as it is
                if (connRef.current === 'connected') markLost(res.error || 'Connection lost');
            } else {
                setStatus('Error: ' + res.error);
            }
            return { success: false, error: res.error, disconnected: res.disconnected };
        } catch (e) {
            console.error(e);
            setStatus('Error: Failed to list remote path');
            return { success: false, error: 'Failed to list remote path' };
        }
    };

    const refreshLocal = async () => {
        const res = await listLocal(localPathRef.current);
        if (!res.success) setStatus(`Could not refresh the local folder: ${res.error}`);
    };

    const refreshRemote = () => {
        if (sessionId && connRef.current === 'connected') listRemote(sessionId, remotePathRef.current);
    };

    /** Set the connection state here and in the shared store (tab dot, sidebar, status bar). */
    const report = (state: ConnectionState, message?: string) => {
        connRef.current = state;
        setConn(state);
        setConnection(sessionId, state === 'connected' ? { state, connectedAt: Date.now() } : { state, message });
    };

    const clearRetry = () => {
        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = null;
        setRetryIn(null);
    };

    const scheduleRetry = () => {
        if (!useSettingsStore.getState().settings.connection.autoReconnect || !mounted.current) return;
        const attempt = retryCount.current;
        if (attempt >= RETRY_DELAYS.length) {
            setRetryIn(null);
            setStatus(`Gave up reconnecting after ${attempt} attempts`);
            return;
        }
        const delay = RETRY_DELAYS[attempt];
        retryCount.current = attempt + 1;
        setRetryIn(Math.round(delay / 1000));
        retryTimer.current = setTimeout(() => {
            retryTimer.current = null;
            setRetryIn(null);
            connect(undefined, 'auto');
        }, delay);
    };

    /** The live link went away. Keep the listing on screen (dimmed) so the user keeps their place. */
    const markLost = (message: string) => {
        if (connRef.current !== 'connected') return;
        setStatus(message);
        report('disconnected', message);
        retryCount.current = 0;
        scheduleRetry();
    };
    // Count the retry delay down on screen
    useEffect(() => {
        if (retryIn === null || retryIn <= 1) return;
        const t = setTimeout(() => setRetryIn((r) => (r !== null && r > 1 ? r - 1 : r)), 1000);
        return () => clearTimeout(t);
    }, [retryIn]);

    const markLostRef = useRef(markLost);
    markLostRef.current = markLost;

    const disconnect = async () => {
        if (!sessionId) return;
        clearRetry();
        connectGen.current++; // ignore a connect that is still in flight
        // Set before awaiting: an operation cut off by this disconnect must not look like a drop
        connRef.current = 'disconnected';
        setStatus('Disconnecting…');
        await window.electron.invoke('sftp-disconnect', { id: sessionId });
        if (!mounted.current) return;
        setStatus('Disconnected');
        report('disconnected', 'Disconnected');
        setRemoteFiles([]);
        setRemotePath('.');
        setPathError((p) => ({ ...p, remote: null }));
    };

    const connect = async (hostId: string = activeHostId, mode: 'manual' | 'auto' = 'manual') => {
        if (!hostId || !hosts || !sessionId) return;
        const host = hosts.find((h: any) => h.id === hostId);
        if (!host) {
            setStatus('This host no longer exists');
            report('error', 'Host not found');
            return;
        }
        if (mode === 'manual') {
            clearRetry();
            retryCount.current = 0;
        }

        let config: any;
        try {
            config = buildTarget(host, hosts, identities);
        } catch (e: any) {
            setStatus(e.message);
            report('error', e.message);
            return;
        }

        const gen = ++connectGen.current;
        setStatus(mode === 'auto' ? 'Reconnecting…' : 'Connecting…');
        report('connecting');

        let res: any;
        try {
            res = await window.electron.invoke('sftp-connect', {
                id: sessionId,
                config,
                options: {
                    readyTimeout: connectionSettings.timeout * 1000,
                    keepaliveInterval: connectionSettings.keepAliveInterval * 1000,
                }
            });
        } catch (e: any) {
            res = { success: false, error: e?.message || 'Connection failed' };
        }
        // Disconnected, switched host or closed meanwhile: this result is stale
        if (!mounted.current || gen !== connectGen.current || res?.cancelled) return;

        if (res.success) {
            retryCount.current = 0;
            setStatus('Connected');
            report('connected');
            // Re-list the current folder after a reconnect, otherwise start at the default
            const current = remotePathRef.current;
            const keepPlace = res.reattached || (mode === 'auto' && current !== '.');
            const initialPath = keepPlace ? current : (host.defaultPath ? host.defaultPath : (res.cwd || '.'));
            setRemotePath(initialPath);
            listRemote(sessionId, initialPath);
        } else {
            setStatus(res.error);
            report('error', res.error);
            if (mode === 'auto') scheduleRetry();
        }
    };

    /** Reconnect keeps the current folder; the user asked for it, so retries restart. */
    const reconnect = async () => {
        clearRetry();
        retryCount.current = 0;
        if (connRef.current === 'connected' || connRef.current === 'connecting') {
            connectGen.current++;
            connRef.current = 'disconnected';
            await window.electron.invoke('sftp-disconnect', { id: sessionId });
            if (!mounted.current) return;
        }
        connect(activeHostId, remotePathRef.current !== '.' ? 'auto' : 'manual');
    };

    // Latest versions for effects declared above that must not re-run when these change
    const connectRef = useRef(connect);
    connectRef.current = connect;
    const reconnectRef = useRef(reconnect);
    reconnectRef.current = reconnect;
    const listLocalRef = useRef(listLocal);
    listLocalRef.current = listLocal;
    const listRemoteRef = useRef(listRemote);
    listRemoteRef.current = listRemote;

    /** Show a failed remote action in the status line; true when it succeeded. */
    const reportResult = (res: any, what: string) => {
        if (res?.success) return true;
        setStatus(`${what}: ${res?.error || 'unknown error'}`);
        if (res?.disconnected) markLost(res.error);
        return false;
    };

    // Path bar navigation: keep the old listing and explain when the folder can't be opened
    const navigateLocal = async (path: string) => {
        const res = await listLocal(path);
        if (!res.success) setPathError((p) => ({ ...p, local: `${res.error}. Check the path, or press Esc to go back.` }));
        return res.success;
    };

    const navigateRemote = async (path: string) => {
        if (!sessionId || connRef.current !== 'connected') {
            setPathError((p) => ({ ...p, remote: 'Not connected. Connect first, then enter a path.' }));
            return false;
        }
        const res = await listRemote(sessionId, path);
        if (!res.success && !res.disconnected) {
            setPathError((p) => ({ ...p, remote: `Can’t open ${path}: ${res.error}. Check the path, or press Esc to go back.` }));
        }
        return res.success;
    };

    const goUp = () => {
        if (!sessionId) return;
        // Simple parent resolution
        const parts = remotePath.split('/').filter(Boolean);
        parts.pop();
        const parent = parts.length > 0 ? '/' + parts.join('/') : '/';
        listRemote(sessionId, parent);
    };

    const goLocalUp = async () => {
        const parent = await window.electron.invoke('local-path-parent', localPath);
        listLocal(parent);
    };

    /* -------------------------------------------------------------- */
    /* Selection                                                       */
    /* -------------------------------------------------------------- */

    const visibleFiles = (files: FileEntry[]) => files.filter((f) => showHidden || !f.name.startsWith('.'));

    const selectionFor = (pane: Pane) => (selected.pane === pane ? selected.names : []);

    const onRowClick = (e: React.MouseEvent, file: FileEntry, pane: Pane) => {
        const current = selectionFor(pane);
        if (e.shiftKey && selectionAnchor.current && selected.pane === pane) {
            const list = visibleFiles(pane === 'local' ? localFiles : remoteFiles).map((f) => f.name);
            const a = list.indexOf(selectionAnchor.current);
            const b = list.indexOf(file.name);
            if (a !== -1 && b !== -1) {
                const [from, to] = a < b ? [a, b] : [b, a];
                setSelected({ pane, names: list.slice(from, to + 1) });
                return;
            }
        }
        selectionAnchor.current = file.name;
        if (e.ctrlKey || e.metaKey) {
            setSelected({
                pane,
                names: current.includes(file.name) ? current.filter((n) => n !== file.name) : [...current, file.name],
            });
        } else {
            setSelected({ pane, names: [file.name] });
        }
    };

    /* -------------------------------------------------------------- */
    /* Transfers: conflict check, queue, cancel                        */
    /* -------------------------------------------------------------- */

    const askConflict = (question: ConflictQuestion) =>
        new Promise<ConflictAnswer>((resolve) => {
            setConflictApplyAll(false);
            conflictResolve.current = resolve;
            setConflict(question);
        });

    const answerConflict = (choice: ConflictAnswer['choice']) => {
        const resolve = conflictResolve.current;
        conflictResolve.current = null;
        setConflict(null);
        resolve?.({ choice, applyAll: conflictApplyAll });
    };

    /**
     * Transfer the named files from one pane's folder to the other's. The destination is
     * listed first; files that would replace something are asked about one by one.
     */
    const startTransfer = async (direction: Direction, names: string[]) => {
        if (!sessionId) return;
        if (connRef.current !== 'connected') {
            setStatus('Connect first to transfer files');
            return;
        }
        const srcFiles = direction === 'upload' ? localFilesRef.current : remoteFilesRef.current;
        const srcDir = direction === 'upload' ? localPathRef.current : remotePathRef.current;
        const dstDir = direction === 'upload' ? remotePathRef.current : localPathRef.current;

        const picked = names.map((n) => srcFiles.find((f) => f.name === n)).filter(Boolean) as FileEntry[];
        const files = picked.filter((f) => f.type !== 'd');
        const folders = picked.length - files.length;
        if (files.length === 0) {
            setStatus(folders ? 'Folders can’t be transferred yet. Select files instead.' : 'Nothing to transfer');
            return;
        }

        // A fresh listing of the destination, not whatever is on screen
        const dest = direction === 'upload'
            ? await window.electron.invoke('sftp-list-remote', { id: sessionId, path: dstDir })
            : await window.electron.invoke('sftp-list-local', { path: dstDir });
        if (!mounted.current) return;
        if (!dest?.success) {
            reportResult(dest, 'Could not check the destination folder');
            return;
        }
        const existing = new Map<string, FileEntry>((dest.data as FileEntry[]).map((f) => [f.name, f]));
        const conflicts = files.filter((f) => existing.has(f.name) && existing.get(f.name)!.type !== 'd');

        let policy: 'replace' | 'skip' | null = null;
        let asked = 0;
        let skipped = 0;
        const blockedByFolder: string[] = [];
        const batch: TransferJob[] = [];
        for (const f of files) {
            const there = existing.get(f.name);
            if (there?.type === 'd') {
                blockedByFolder.push(f.name);
                continue;
            }
            if (there) {
                let choice = policy;
                if (!choice) {
                    const answer = await askConflict({
                        type: direction,
                        existing: there,
                        incoming: f,
                        remaining: conflicts.length - asked,
                        batchSize: files.length,
                    });
                    if (!mounted.current) return;
                    if (answer.choice === 'cancel') {
                        setStatus(direction === 'upload' ? 'Upload cancelled' : 'Download cancelled');
                        return;
                    }
                    choice = answer.choice;
                    if (answer.applyAll) policy = answer.choice;
                }
                asked++;
                if (choice === 'skip') {
                    skipped++;
                    continue;
                }
            }
            const src = direction === 'upload'
                ? await window.electron.invoke('local-path-join', srcDir, f.name)
                : remoteJoinPath(srcDir, f.name);
            const dst = direction === 'upload'
                ? remoteJoinPath(dstDir, f.name)
                : await window.electron.invoke('local-path-join', dstDir, f.name);
            batch.push({ transferId: newTransferId(), type: direction, name: f.name, src, dst, dstDir });
        }
        if (!mounted.current) return;
        // Warn before putting keys, .env files or tokens on a server
        if (direction === 'upload' && batch.length && !(await sftpAi.checkUpload(batch.map((j) => j.src)))) {
            if (mounted.current) setStatus('Upload cancelled');
            return;
        }
        if (!mounted.current) return;

        const notes: string[] = [];
        if (skipped) notes.push(`skipped ${skipped}`);
        if (folders) notes.push(`${folders} folder${folders > 1 ? 's' : ''} left out (folders can’t be transferred yet)`);
        if (blockedByFolder.length) notes.push(`a folder named “${blockedByFolder[0]}”${blockedByFolder.length > 1 ? ` and ${blockedByFolder.length - 1} more` : ''} is in the way`);
        if (batch.length === 0) {
            setStatus(`Nothing transferred: ${notes.join(', ') || 'no files'}`);
            return;
        }
        const what = `${direction === 'upload' ? 'Uploading' : 'Downloading'} ${batch.length} file${batch.length > 1 ? 's' : ''}`;
        setStatus(notes.length ? `${what}; ${notes.join(', ')}` : `${what}…`);

        const sizes = new Map(files.map((f) => [f.name, f.size]));
        setTransfers((prev) => {
            const next = new Map(prev);
            for (const job of batch) {
                next.set(job.transferId, { ...job, transferred: 0, total: sizes.get(job.name) || 0, status: 'queued' });
            }
            return next;
        });
        for (const job of batch) {
            jobs.current.set(job.transferId, job);
            queue.current.push(job.transferId);
        }
        void pump();
    };

    /** Run queued transfers one at a time. */
    const pump = async () => {
        if (running.current || !mounted.current) return;
        const transferId = queue.current.shift();
        if (!transferId) return;
        const job = jobs.current.get(transferId);
        if (!job) return pump();

        running.current = transferId;
        patchTransfer(transferId, { status: 'active' });
        let res: any;
        try {
            res = job.type === 'upload'
                ? await window.electron.invoke('sftp-upload', { id: sessionId, localPath: job.src, remotePath: job.dst, transferId })
                : await window.electron.invoke('sftp-download', { id: sessionId, remotePath: job.src, localPath: job.dst, transferId });
        } catch (e: any) {
            res = { success: false, error: e?.message || 'Transfer failed' };
        }
        running.current = null;
        jobs.current.delete(transferId);
        if (!mounted.current) return;

        const verb = job.type === 'upload' ? 'Upload' : 'Download';
        if (res?.success) {
            setTransfers((prev) => {
                const row = prev.get(transferId);
                if (!row) return prev;
                const next = new Map(prev);
                next.set(transferId, { ...row, status: 'done', transferred: row.total });
                return next;
            });
            removeLater(transferId);
            setStatus(`${verb} complete: ${job.name}`);
        } else if (res?.cancelled) {
            patchTransfer(transferId, { status: 'cancelled' });
            removeLater(transferId);
            setStatus(`${verb} cancelled: ${job.name}`);
        } else {
            patchTransfer(transferId, { status: 'error', error: res?.error || 'Transfer failed' });
            setStatus(`${verb} failed: ${job.name}: ${res?.error || 'unknown error'}`);
            if (res?.disconnected) {
                markLost(res.error || 'Connection lost');
                // The rest can't run without a connection
                for (const id of queue.current) {
                    jobs.current.delete(id);
                    patchTransfer(id, { status: 'error', error: 'Not connected' });
                }
                queue.current = [];
            }
        }

        // Refresh the destination once nothing more is headed for it
        const moreForSameFolder = queue.current.some((id) => {
            const j = jobs.current.get(id);
            return j && j.type === job.type && j.dstDir === job.dstDir;
        });
        if (!moreForSameFolder && (res?.success || res?.cancelled)) {
            if (job.type === 'upload' && remotePathRef.current === job.dstDir) refreshRemote();
            if (job.type === 'download' && localPathRef.current === job.dstDir) refreshLocal();
        }
        void pump();
    };

    /** Cancel one transfer: a queued one is dropped, a running one is stopped in the main process. */
    const cancelTransfer = (transferId: string) => {
        if (running.current === transferId) {
            patchTransfer(transferId, { status: 'cancelling' });
            window.electron.invoke('sftp-cancel-transfer', { transferId });
            return;
        }
        if (queue.current.includes(transferId)) {
            queue.current = queue.current.filter((id) => id !== transferId);
            jobs.current.delete(transferId);
            patchTransfer(transferId, { status: 'cancelled' });
            removeLater(transferId);
        }
    };

    const cancelAllTransfers = () => {
        for (const id of [...queue.current]) cancelTransfer(id);
        if (running.current) cancelTransfer(running.current);
    };

    const clearFinishedTransfers = () => {
        setTransfers((prev) => {
            const next = new Map(prev);
            for (const [id, row] of prev) {
                if (row.status === 'done' || row.status === 'cancelled' || row.status === 'error') next.delete(id);
            }
            return next;
        });
    };

    /* -------------------------------------------------------------- */
    /* Drag and drop                                                   */
    /* -------------------------------------------------------------- */

    const handleDragStart = (e: React.DragEvent, file: FileEntry, source: Pane) => {
        // Dragging a selected row drags the whole selection
        const current = selectionFor(source);
        const names = current.includes(file.name) ? current : [file.name];
        if (!current.includes(file.name)) {
            selectionAnchor.current = file.name;
            // Re-rendering the dragged row inside dragstart can abort the drag in Chromium
            setTimeout(() => setSelected({ pane: source, names }), 0);
        }
        e.dataTransfer.setData('source', source);
        e.dataTransfer.setData('names', JSON.stringify(names));
        e.dataTransfer.setData('sessionId', sessionId);
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setDragImage(dragChip(names, source), 12, 12);
        dragFrom.current = source;
    };

    const endDrag = () => {
        dragFrom.current = null;
        setDropOn(null);
    };

    const handleDrop = (e: React.DragEvent, target: Pane) => {
        e.preventDefault();
        endDrag();
        const source = e.dataTransfer.getData('source');
        // Only drags from this tab's other pane
        if (!source || source === target || e.dataTransfer.getData('sessionId') !== sessionId) return;
        let names: string[] = [];
        try {
            names = JSON.parse(e.dataTransfer.getData('names') || '[]');
        } catch {
            return;
        }
        if (names.length) void startTransfer(target === 'remote' ? 'upload' : 'download', names);
    };

    const handleDragOver = (e: React.DragEvent, target: Pane) => {
        e.preventDefault();
        const ok = dragFrom.current !== null && dragFrom.current !== target && (target === 'local' || isConnected);
        e.dataTransfer.dropEffect = ok ? 'copy' : 'none';
        if (ok && dropOn !== target) setDropOn(target);
    };

    const handleDragLeave = (e: React.DragEvent, target: Pane) => {
        // Leaving for a child of the same pane is not leaving the pane
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        if (dropOn === target) setDropOn(null);
    };

    const dropHint = (target: Pane) =>
        dropOn === target && (
            <div className="pointer-events-none absolute inset-1.5 z-10 rounded-lg border-2 border-dashed border-sftp/70 bg-sftp/10 flex items-end justify-center pb-6">
                <span className="flex items-center gap-2 rounded-lg bg-raised border border-line px-3 py-1.5 text-[13px] text-fg shadow-lg">
                    {target === 'remote' ? <Upload size={14} className="text-sftp" /> : <Download size={14} className="text-sftp" />}
                    {target === 'remote' ? 'Drop to upload to ' : 'Drop to download to '}
                    <span className="font-mono text-xs text-muted truncate max-w-[220px]">{target === 'remote' ? remotePath : localPath}</span>
                </span>
            </div>
        );

    const onContextMenu = (e: React.MouseEvent, file: FileEntry, type: Pane) => {
        e.preventDefault();
        e.stopPropagation();
        // Right-clicking outside the selection selects just that row
        if (!selectionFor(type).includes(file.name)) {
            selectionAnchor.current = file.name;
            setSelected({ pane: type, names: [file.name] });
        }
        setMenu({
            visible: true,
            x: e.clientX,
            y: e.clientY,
            file,
            type
        });
    };

    const onBlankContextMenu = (e: React.MouseEvent, type: Pane) => {
        e.preventDefault();
        setSelected({ pane: type, names: [] });
        setMenu({ visible: true, x: e.clientX, y: e.clientY, file: null, type });
    };

    const remoteJoin = (name: string) => remoteJoinPath(remotePath, name);

    const openFile = async (file: FileEntry, type: Pane) => {
        if (type === 'local') {
            const path = await window.electron.invoke('local-path-join', localPath, file.name);
            window.electron.invoke('open-path', { path });
        } else {
            setStatus('Opening for edit…');
            const res = await window.electron.invoke('sftp-open-remote', {
                id: sessionId,
                remotePath: remoteJoin(file.name),
                fileName: file.name
            });
            if (res.success) {
                setStatus('Editing: ' + file.name);
            } else {
                setStatus('Failed to open: ' + res.error);
                if (res.disconnected) markLost(res.error);
            }
        }
    };

    const renameFile = (file: FileEntry, type: Pane) => {
        const oldName = file.name;
        setDialog({
            type: 'rename',
            title: 'Rename',
            value: oldName,
            callback: async (newName) => {
                if (newName && newName !== oldName) {
                    if (type === 'local') {
                        const oldPath = await window.electron.invoke('local-path-join', localPath, oldName);
                        const newPath = await window.electron.invoke('local-path-join', localPath, newName);
                        await window.electron.invoke('local-rename', {
                            oldPath,
                            newPath
                        });
                        listLocal(localPath);
                    } else {
                        const res = await window.electron.invoke('sftp-rename', {
                            id: sessionId,
                            oldPath: remoteJoin(oldName),
                            newPath: remoteJoin(newName)
                        });
                        if (!reportResult(res, 'Rename failed')) return;
                        listRemote(sessionId, remotePath);
                    }
                }
            }
        });
    };

    const chmodFile = (file: FileEntry, type: Pane) => {
        setDialog({
            type: 'chmod',
            title: 'Change permissions (octal)',
            value: '755',
            callback: async (mode) => {
                if (mode) {
                    if (type === 'local') {
                        const path = await window.electron.invoke('local-path-join', localPath, file.name);
                        window.electron.invoke('local-chmod', { path, mode });
                    } else {
                        const res = await window.electron.invoke('sftp-chmod', { id: sessionId, path: remoteJoin(file.name), mode });
                        if (reportResult(res, 'Permissions change failed')) setStatus(`Permissions set to ${mode}`);
                    }
                }
            }
        });
    };

    const deleteFile = async (file: FileEntry, type: Pane) => {
        const performDelete = async () => {
            if (type === 'local') {
                const path = await window.electron.invoke('local-path-join', localPath, file.name);
                await window.electron.invoke('local-delete', { path });
                listLocal(localPath);
            } else {
                const res = await window.electron.invoke('sftp-delete', { id: sessionId, path: remoteJoin(file.name), isDir: file.type === 'd' });
                if (!reportResult(res, 'Delete failed')) return;
                listRemote(sessionId, remotePath);
            }
        };

        // Check if confirmation is required
        if (sftpSettings.confirmBeforeDelete) {
            setDialog({
                type: 'delete',
                title: 'Delete',
                value: file.name,
                callback: performDelete
            });
        } else {
            await performDelete();
        }
    };

    /* -------------------------------------------------------------- */
    /* New folder / new file                                           */
    /* -------------------------------------------------------------- */

    const openCreate = (pane: Pane, kind: 'folder' | 'file') => {
        if (pane === 'remote' && connRef.current !== 'connected') {
            setStatus('Connect first to create files on the server');
            return;
        }
        setCreateDialog({ pane, kind, value: '', error: null, busy: false });
    };

    const submitCreate = async () => {
        const d = createDialog;
        if (!d || d.busy) return;
        const name = d.value;
        const files = d.pane === 'local' ? localFilesRef.current : remoteFilesRef.current;
        const invalid = validateName(name, files);
        if (invalid) {
            setCreateDialog({ ...d, error: invalid });
            return;
        }
        setCreateDialog({ ...d, busy: true, error: null });
        const channel = d.pane === 'local'
            ? (d.kind === 'folder' ? 'local-mkdir' : 'local-new-file')
            : (d.kind === 'folder' ? 'sftp-mkdir' : 'sftp-new-file');
        const dir = d.pane === 'local' ? localPathRef.current : remotePathRef.current;
        let res: any;
        try {
            res = await window.electron.invoke(channel, d.pane === 'local' ? { dir, name } : { id: sessionId, dir, name });
        } catch (e: any) {
            res = { success: false, error: e?.message || 'Could not create it' };
        }
        if (!mounted.current) return;
        if (res?.success) {
            setCreateDialog(null);
            if (d.pane === 'local') await listLocal(localPathRef.current);
            else await listRemote(sessionId, remotePathRef.current);
            selectionAnchor.current = name;
            setSelected({ pane: d.pane, names: [name] });
            setStatus(`Created ${d.kind === 'folder' ? 'folder' : 'file'} ${name}`);
        } else if (res?.disconnected) {
            setCreateDialog(null);
            reportResult(res, `Could not create ${name}`);
        } else {
            setCreateDialog((cur) => (cur ? { ...cur, busy: false, error: res?.error || 'Could not create it' } : cur));
        }
    };

    /* -------------------------------------------------------------- */
    /* Menus                                                           */
    /* -------------------------------------------------------------- */

    const transferEntry = (type: Pane): MenuEntry => {
        const names = selectionFor(type);
        const files = (type === 'local' ? localFiles : remoteFiles).filter((f) => names.includes(f.name) && f.type !== 'd');
        const count = files.length;
        const label = type === 'local'
            ? (count > 1 ? `Upload ${count} files` : 'Upload')
            : (count > 1 ? `Download ${count} files` : 'Download');
        return {
            label,
            icon: type === 'local' ? <Upload size={14} /> : <Download size={14} />,
            disabled: count === 0 || conn !== 'connected',
            onSelect: () => void startTransfer(type === 'local' ? 'upload' : 'download', names),
        };
    };

    const menuItems = (file: FileEntry, type: Pane): MenuEntry[] => {
        const items: MenuEntry[] = [];
        if (type === 'local') {
            items.push({ label: 'Open', icon: <ExternalLink size={14} />, onSelect: () => openFile(file, type) });
        } else if (file.type === '-') {
            items.push({ label: 'Edit remote', icon: <Edit2 size={14} />, onSelect: () => openFile(file, type) });
        }
        items.push(
            transferEntry(type),
            ...(type === 'remote' ? sftpAi.fileEntries(file) : []),
            'separator',
            { label: 'Rename', icon: <Pencil size={14} />, onSelect: () => renameFile(file, type) },
            { label: 'Permissions', icon: <Key size={14} />, onSelect: () => chmodFile(file, type) },
            'separator',
            { label: 'New folder', icon: <FolderPlus size={14} />, onSelect: () => openCreate(type, 'folder') },
            { label: 'New file', icon: <FilePlus size={14} />, onSelect: () => openCreate(type, 'file') },
            'separator',
            { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onSelect: () => deleteFile(file, type) }
        );
        return items;
    };

    const blankMenuItems = (type: Pane): MenuEntry[] => {
        const offline = type === 'remote' && conn !== 'connected';
        return [
            { label: 'New folder', icon: <FolderPlus size={14} />, disabled: offline, onSelect: () => openCreate(type, 'folder') },
            { label: 'New file', icon: <FilePlus size={14} />, disabled: offline, onSelect: () => openCreate(type, 'file') },
            'separator',
            { label: 'Refresh', icon: <RefreshCw size={14} />, disabled: offline, onSelect: () => (type === 'local' ? refreshLocal() : refreshRemote()) },
            ...(type === 'remote' && !offline ? sftpAi.folderEntries(remoteFiles) : []),
        ];
    };

    const formatDate = (ms: number) => {
        if (!ms) return '';
        const d = new Date(ms);
        return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' }) +
            ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    };

    const isConnected = conn === 'connected';
    const isConnecting = conn === 'connecting';
    const isDown = conn === 'disconnected' || conn === 'error';
    const isProblem = /failed|error/i.test(status);
    const statusDot =
        isConnecting ? 'bg-warning'
            : conn === 'error' ? 'bg-danger'
                : isConnected ? (isProblem ? 'bg-warning' : 'bg-success')
                    : 'bg-subtle';
    // When the link is down the remote pane's banner carries the detail; the toolbar just names the state
    const baseText = isDown ? (conn === 'error' ? 'Connection failed' : 'Disconnected') : status;
    const statusText = retryIn !== null ? `${baseText} · retrying in ${retryIn}s` : baseText;

    const rowClass = (isSelected: boolean) =>
        clsx(
            'flex items-center gap-2 h-7 px-3 text-[14px] text-fg cursor-default select-none transition-colors',
            isSelected ? 'bg-accent-soft' : 'hover:bg-hover'
        );

    const columnHeader = (
        <div className="flex items-center gap-2 h-7 px-3 border-b border-line text-xs text-subtle shrink-0 select-none">
            <span className="w-3.5 shrink-0" />
            <span className="flex-1">Name</span>
            <span className="w-20 text-right">Size</span>
            <span className="w-36 text-right">Modified</span>
        </div>
    );

    const renderRows = (files: FileEntry[], pane: Pane, onOpenDir: (f: FileEntry) => void, onUp: () => void, showUp: boolean) => {
        const names = selectionFor(pane);
        return (
            <>
                {showUp && (
                    <div className={rowClass(false)} onDoubleClick={onUp}>
                        <Folder size={14} className="text-sftp shrink-0" />
                        <span className="truncate flex-1">..</span>
                    </div>
                )}
                {visibleFiles(files).map((f) => (
                    <div
                        key={f.name}
                        draggable
                        onDragStart={(e) => handleDragStart(e, f, pane)}
                        onDragEnd={endDrag}
                        onContextMenu={(e) => onContextMenu(e, f, pane)}
                        onClick={(e) => onRowClick(e, f, pane)}
                        className={rowClass(names.includes(f.name))}
                        onDoubleClick={() => (f.type === 'd' ? onOpenDir(f) : undefined)}
                    >
                        {f.type === 'd' ? <Folder size={14} className="text-sftp shrink-0" /> : <FileText size={14} className="text-subtle shrink-0" />}
                        <span className="truncate flex-1">{f.name}</span>
                        <span className="w-20 text-right text-xs text-muted font-mono tabular-nums shrink-0">{f.type === 'd' ? '' : formatBytes(f.size)}</span>
                        <span className="w-36 text-right text-xs text-subtle tabular-nums shrink-0 truncate">{formatDate(f.modifyTime)}</span>
                    </div>
                ))}
            </>
        );
    };

    const pathErrorLine = (message: string | null) =>
        message ? (
            <div role="alert" className="shrink-0 flex items-center gap-2 px-3 py-1.5 border-b border-line text-xs text-danger">
                <AlertCircle size={13} className="shrink-0" />
                <span className="min-w-0 truncate" title={message}>{message}</span>
            </div>
        ) : null;

    const dialogFormId = `sftp-dialog-${sessionId}`;
    const createFormId = `sftp-create-${sessionId}`;

    const transferRows = Array.from(transfers.values());
    const pendingCount = transferRows.filter((t) => t.status === 'queued' || t.status === 'active' || t.status === 'cancelling').length;
    const transferStatusText = (t: TransferRow) => {
        switch (t.status) {
            case 'queued': return 'Queued';
            case 'cancelling': return 'Cancelling…';
            case 'cancelled': return 'Cancelled';
            case 'done': return formatBytes(t.total);
            case 'error': return 'Failed';
            default: return `${formatBytes(t.transferred)} / ${formatBytes(t.total)}`;
        }
    };

    const fileFacts = (f: FileEntry) => [formatBytes(f.size), formatDate(f.modifyTime)].filter(Boolean).join(' · ');

    return (
        <div className="flex flex-col h-full relative bg-canvas text-fg">
            {/* Toolbar */}
            <div className="h-10 shrink-0 border-b border-line bg-surface flex items-center px-2 gap-2">
                <Select
                    aria-label="Host"
                    size="sm"
                    className="w-56"
                    placeholder="Select host…"
                    value={activeHostId}
                    onChange={async (newId) => {
                        if (newId === activeHostId) return;
                        if (conn !== 'idle') await disconnect();
                        setActiveHostId(newId);
                        setRemoteFiles([]);
                        setRemotePath('.');
                        setPathError((p) => ({ ...p, remote: null }));
                        autoConnected.current = true;
                        connect(newId);
                    }}
                    options={hosts.map((h: any) => ({ value: h.id, label: h.label, hint: h.address }))}
                />
                <Button
                    size="sm"
                    variant={isConnected ? 'secondary' : 'primary'}
                    onClick={() => (isConnected || isConnecting || retryIn !== null ? disconnect() : isDown ? reconnect() : connect())}
                    disabled={!activeHostId}
                >
                    {isConnecting || retryIn !== null ? 'Cancel' : isConnected ? 'Disconnect' : isDown ? 'Reconnect' : 'Connect'}
                </Button>
                <div className="ml-auto flex items-center gap-2 min-w-0 pr-1">
                    <span className={clsx('w-2 h-2 rounded-full shrink-0', statusDot, isConnecting && 'animate-pulse')} />
                    <span className="text-xs text-muted truncate" title={statusText}>{statusText}</span>
                </div>
            </div>

            {/* Panes */}
            <div className="flex-1 flex min-h-0 divide-x divide-line">
                {/* Local Pane */}
                <div
                    className="relative flex-1 min-w-0 flex flex-col"
                    onDragOver={(e) => handleDragOver(e, 'local')}
                    onDragLeave={(e) => handleDragLeave(e, 'local')}
                    onDrop={(e) => handleDrop(e, 'local')}
                >
                    {dropHint('local')}
                    <div className="h-10 shrink-0 px-2 border-b border-line bg-surface flex items-center gap-1.5">
                        <span className="flex items-center gap-1.5 px-1 text-xs font-medium text-muted shrink-0">
                            <HardDrive size={14} className="text-subtle" />
                            Local
                        </span>
                        <IconButton label="Up one level" onClick={goLocalUp}>
                            <ArrowUp size={14} />
                        </IconButton>
                        <PathBar
                            path={localPath}
                            label="Local path"
                            error={pathError.local}
                            onNavigate={navigateLocal}
                            onClearError={() => setPathError((p) => ({ ...p, local: null }))}
                        />
                        <IconButton label="New folder" onClick={() => openCreate('local', 'folder')}>
                            <FolderPlus size={14} />
                        </IconButton>
                        <IconButton label="New file" onClick={() => openCreate('local', 'file')}>
                            <FilePlus size={14} />
                        </IconButton>
                        <IconButton label="Refresh" onClick={refreshLocal}>
                            <RefreshCw size={14} />
                        </IconButton>
                    </div>
                    {pathErrorLine(pathError.local)}
                    {columnHeader}
                    <div
                        className="flex-1 overflow-y-auto py-0.5 custom-scrollbar"
                        onContextMenu={(e) => onBlankContextMenu(e, 'local')}
                        onClick={(e) => { if (e.target === e.currentTarget) setSelected({ pane: 'local', names: [] }); }}
                    >
                        {renderRows(
                            localFiles,
                            'local',
                            async (f) => {
                                const newPath = await window.electron.invoke('local-path-join', localPath, f.name);
                                listLocal(newPath);
                            },
                            goLocalUp,
                            localPath !== '/'
                        )}
                    </div>
                </div>

                {/* Remote Pane */}
                <div
                    className="relative flex-1 min-w-0 flex flex-col"
                    onDragOver={(e) => handleDragOver(e, 'remote')}
                    onDragLeave={(e) => handleDragLeave(e, 'remote')}
                    onDrop={(e) => handleDrop(e, 'remote')}
                >
                    {dropHint('remote')}
                    <div className="h-10 shrink-0 px-2 border-b border-line bg-surface flex items-center gap-1.5">
                        <span className="flex items-center gap-1.5 px-1 text-xs font-medium text-muted shrink-0">
                            <Server size={14} className="text-sftp" />
                            Remote
                        </span>
                        <IconButton label="Up one level" onClick={goUp}>
                            <ArrowUp size={14} />
                        </IconButton>
                        <PathBar
                            path={remotePath}
                            label="Remote path"
                            error={pathError.remote}
                            onNavigate={navigateRemote}
                            onClearError={() => setPathError((p) => ({ ...p, remote: null }))}
                        />
                        <IconButton label="New folder" onClick={() => openCreate('remote', 'folder')} disabled={!isConnected} className="disabled:opacity-50 disabled:pointer-events-none">
                            <FolderPlus size={14} />
                        </IconButton>
                        <IconButton label="New file" onClick={() => openCreate('remote', 'file')} disabled={!isConnected} className="disabled:opacity-50 disabled:pointer-events-none">
                            <FilePlus size={14} />
                        </IconButton>
                        <IconButton label="Refresh" onClick={refreshRemote}>
                            <RefreshCw size={14} />
                        </IconButton>
                    </div>
                    {pathErrorLine(pathError.remote)}
                    {columnHeader}
                    {isDown && (
                        <div className={clsx(
                            'shrink-0 flex items-center gap-2.5 px-3 py-2 border-b border-line text-[13px]',
                            conn === 'error' ? 'bg-danger/10 text-danger' : 'bg-warning/10 text-warning'
                        )}>
                            {conn === 'error' ? <AlertCircle size={15} className="shrink-0" /> : <Unplug size={15} className="shrink-0" />}
                            <span className="flex-1 min-w-0 truncate text-fg" title={status}>
                                {conn === 'error' ? 'Could not connect: ' : ''}{status}
                                {retryIn !== null && <span className="text-muted"> · retrying in {retryIn}s</span>}
                            </span>
                            <Button size="sm" variant="secondary" onClick={reconnect}>
                                <RefreshCw size={13} />
                                Reconnect
                            </Button>
                        </div>
                    )}
                    <div
                        className={clsx('flex-1 overflow-y-auto py-0.5 custom-scrollbar', !isConnected && remoteFiles.length > 0 && 'opacity-50 pointer-events-none')}
                        onContextMenu={(e) => onBlankContextMenu(e, 'remote')}
                        onClick={(e) => { if (e.target === e.currentTarget) setSelected({ pane: 'remote', names: [] }); }}
                    >
                        {isConnected || remoteFiles.length > 0 ? (
                            renderRows(
                                remoteFiles,
                                'remote',
                                (f) => listRemote(sessionId, remoteJoin(f.name)),
                                goUp,
                                remotePath !== '/'
                            )
                        ) : (
                            <div className="flex flex-col items-center justify-center h-full text-subtle gap-2">
                                <Folder size={16} />
                                <span className="text-[14px]">{isConnecting ? 'Connecting…' : 'Not connected'}</span>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Transfer queue */}
            {transferRows.length > 0 && (
                <div className="absolute bottom-3 right-3 w-96 max-w-[calc(100%-1.5rem)] bg-overlay border border-line-strong shadow-pop rounded-lg overflow-hidden">
                    <div className="h-9 pl-3 pr-1.5 flex items-center gap-2 border-b border-line text-xs font-medium text-muted">
                        <span>Transfers</span>
                        <span className="tabular-nums text-subtle">{pendingCount > 0 ? `${pendingCount} left` : transferRows.length}</span>
                        <span className="ml-auto" />
                        {pendingCount > 0 ? (
                            <Button size="sm" variant="ghost" onClick={cancelAllTransfers}>Cancel all</Button>
                        ) : (
                            <Button size="sm" variant="ghost" onClick={clearFinishedTransfers}>Clear</Button>
                        )}
                    </div>
                    <div className="max-h-48 overflow-y-auto custom-scrollbar divide-y divide-line">
                        {transferRows.map((t) => {
                            const stoppable = t.status === 'queued' || t.status === 'active';
                            return (
                                <div key={t.transferId} className="pl-3 pr-1.5 py-2">
                                    <div className="flex items-center gap-2 mb-1.5">
                                        {t.type === 'upload'
                                            ? <Upload size={14} className="text-sftp shrink-0" />
                                            : <Download size={14} className="text-ssh shrink-0" />}
                                        <span className="truncate flex-1 text-[13px] text-fg" title={t.dst}>{t.name}</span>
                                        <span className={clsx('text-xs font-mono tabular-nums shrink-0', t.status === 'error' ? 'text-danger' : 'text-muted')}>
                                            {transferStatusText(t)}
                                        </span>
                                        <IconButton
                                            size="sm"
                                            label={stoppable ? `Cancel ${t.type} of ${t.name}` : 'Dismiss'}
                                            onClick={() => (stoppable ? cancelTransfer(t.transferId) : removeTransfer(t.transferId))}
                                            disabled={t.status === 'cancelling'}
                                            className="disabled:opacity-50 disabled:pointer-events-none"
                                        >
                                            <X size={12} />
                                        </IconButton>
                                    </div>
                                    <div className="h-1 bg-raised rounded-full overflow-hidden">
                                        <div
                                            className={clsx(
                                                'h-full rounded-full transition-[width,background-color] duration-300 ease-out',
                                                t.status === 'done' ? 'bg-success'
                                                    : t.status === 'error' ? 'bg-danger'
                                                        : t.status === 'cancelled' || t.status === 'cancelling' ? 'bg-subtle'
                                                            : 'bg-accent'
                                            )}
                                            style={{ width: `${t.status === 'done' ? 100 : t.total ? Math.min(100, (t.transferred / t.total) * 100) : 0}%` }}
                                        />
                                    </div>
                                    {t.status === 'error' && t.error && (
                                        <div className="mt-1 text-xs text-danger truncate" title={t.error}>{t.error}</div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Context menu */}
            {menu.visible && (
                <Menu
                    x={menu.x}
                    y={menu.y}
                    minWidth={180}
                    items={menu.file ? menuItems(menu.file, menu.type) : blankMenuItems(menu.type)}
                    onClose={() => setMenu(prev => ({ ...prev, visible: false }))}
                />
            )}

            {/* Rename / permissions */}
            <Dialog
                open={!!dialog && (dialog.type === 'rename' || dialog.type === 'chmod')}
                onClose={() => setDialog(null)}
                title={dialog?.title || ''}
                width={380}
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
                        <Button variant="primary" type="submit" form={dialogFormId}>
                            {dialog?.type === 'rename' ? 'Rename' : 'Apply'}
                        </Button>
                    </>
                }
            >
                {dialog && (
                    <form
                        id={dialogFormId}
                        onSubmit={(e) => {
                            e.preventDefault();
                            dialog.callback(dialog.value);
                            setDialog(null);
                        }}
                    >
                        <Input
                            type="text"
                            value={dialog.value}
                            onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                            className="font-mono"
                            spellCheck={false}
                        />
                    </form>
                )}
            </Dialog>

            {/* New folder / new file */}
            <Dialog
                open={!!createDialog}
                onClose={() => setCreateDialog(null)}
                title={createDialog?.kind === 'folder' ? 'New folder' : 'New file'}
                width={400}
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setCreateDialog(null)}>Cancel</Button>
                        <Button variant="primary" type="submit" form={createFormId} disabled={createDialog?.busy}>
                            {createDialog?.busy ? 'Creating…' : 'Create'}
                        </Button>
                    </>
                }
            >
                {createDialog && (
                    <form
                        id={createFormId}
                        onSubmit={(e) => {
                            e.preventDefault();
                            void submitCreate();
                        }}
                    >
                        <Field
                            label={createDialog.kind === 'folder' ? 'Folder name' : 'File name'}
                            hint={`In ${createDialog.pane === 'local' ? localPath : remotePath} (${createDialog.pane === 'local' ? 'this computer' : 'server'})`}
                        >
                            <Input
                                type="text"
                                value={createDialog.value}
                                onChange={(e) => setCreateDialog({ ...createDialog, value: e.target.value, error: null })}
                                className={cn('font-mono', createDialog.error && 'border-danger/70 focus:border-danger/70')}
                                placeholder={createDialog.kind === 'folder' ? 'new-folder' : 'notes.txt'}
                                spellCheck={false}
                                aria-invalid={!!createDialog.error}
                            />
                        </Field>
                        {createDialog.error && (
                            <p role="alert" className="mt-2 text-xs text-danger">{createDialog.error}</p>
                        )}
                    </form>
                )}
            </Dialog>

            {/* Replace / skip */}
            {sftpAi.element}
            <Dialog
                open={!!conflict}
                onClose={() => answerConflict('cancel')}
                title="Replace file?"
                width={460}
                footer={
                    <>
                        <Button variant="ghost" onClick={() => answerConflict('cancel')}>Cancel</Button>
                        <Button variant="secondary" onClick={() => answerConflict('skip')}>Skip</Button>
                        <Button variant="primary" onClick={() => answerConflict('replace')} data-autofocus>Replace</Button>
                    </>
                }
            >
                {conflict && (
                    <div className="space-y-4 text-[14px]">
                        <p className="text-muted leading-relaxed">
                            <span className="font-mono text-fg break-all">{conflict.incoming.name}</span> already exists
                            {conflict.type === 'upload' ? ' on the server' : ' on this computer'}. Replace it with the one you are {conflict.type === 'upload' ? 'uploading' : 'downloading'}?
                        </p>
                        <div className="rounded-lg border border-line divide-y divide-line text-[13px]">
                            <div className="flex items-center gap-3 px-3 py-2">
                                <span className="w-28 shrink-0 text-muted">Existing</span>
                                <span className="text-fg tabular-nums">{fileFacts(conflict.existing)}</span>
                            </div>
                            <div className="flex items-center gap-3 px-3 py-2">
                                <span className="w-28 shrink-0 text-muted">{conflict.type === 'upload' ? 'Uploading' : 'Downloading'}</span>
                                <span className="text-fg tabular-nums">{fileFacts(conflict.incoming)}</span>
                            </div>
                        </div>
                        {conflict.remaining > 1 && (
                            <div className="flex items-center gap-3">
                                <Toggle checked={conflictApplyAll} onChange={setConflictApplyAll} label="Apply to all remaining" />
                                <span className="text-[13px] text-fg cursor-default select-none" onClick={() => setConflictApplyAll((v) => !v)}>
                                    Apply to all remaining ({conflict.remaining - 1} more)
                                </span>
                            </div>
                        )}
                        {conflict.batchSize > 1 && (
                            <p className="text-xs text-subtle">Cancel stops this whole transfer; nothing more is copied.</p>
                        )}
                    </div>
                )}
            </Dialog>

            {/* Delete confirmation */}
            <ConfirmDialog
                open={dialog?.type === 'delete'}
                title="Delete"
                message={<>Delete <span className="font-mono text-fg">{dialog?.value}</span>? This cannot be undone.</>}
                confirmLabel="Delete"
                danger
                onConfirm={() => {
                    dialog?.callback();
                    setDialog(null);
                }}
                onCancel={() => setDialog(null)}
            />
        </div>
    );
}

/**
 * A compact chip used as the drag image: the file name (or a count) with an arrow
 * showing which way it will go. The browser's default is a faint copy of the whole row.
 */
function dragChip(names: string[], source: Pane): HTMLElement {
    const el = document.createElement('div');
    const label = names.length === 1 ? names[0] : `${names.length} items`;
    el.textContent = `${source === 'local' ? '\u2191' : '\u2193'}  ${label}`;
    Object.assign(el.style, {
        position: 'fixed', top: '-1000px', left: '-1000px', padding: '6px 12px', borderRadius: '8px',
        font: '500 13px/1.3 system-ui, sans-serif', whiteSpace: 'nowrap', maxWidth: '320px', overflow: 'hidden', textOverflow: 'ellipsis',
        background: getComputedStyle(document.documentElement).getPropertyValue('--sftp').trim() || '#5fb2ff', color: '#0a0a0b',
        boxShadow: '0 6px 20px rgba(0,0,0,.35)',
    });
    document.body.appendChild(el);
    // The browser snapshots it during dragstart; remove it right after
    setTimeout(() => el.remove(), 0);
    return el;
}
