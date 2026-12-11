'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { useHostStore } from '@/stores/hostStore';
import { useIdentityStore } from '@/stores/identityStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { OutputHighlighter } from '@/lib/highlight';
import { useConnectionStore } from '@/stores/connectionStore';
import { useAppTheme, terminalThemes } from '@/hooks/useAppTheme';
import { Autosuggest } from '@/utils/Autosuggest';
import { ChevronUp, ChevronDown, X, RotateCw } from 'lucide-react';
import { Button, IconButton } from './ui';
import { buildShellConfig } from '@/lib/connectConfig';
import { isLocalSession, sendInput, inputTargets } from '@/lib/terminalInput';
import clsx from 'clsx';
import { TerminalAi, TerminalAiHandle } from './ai/TerminalAi';

interface TerminalProps {
    hostId: string;
    sessionId: string;
    /** True while this tab is the one on screen. */
    active?: boolean;
    /** Take keyboard focus when shown (false for the second pane of a split). */
    autoFocus?: boolean;
    /** Called when this pane gets keyboard focus. */
    onFocus?: () => void;
}

/** xterm's private renderer sizes: `css.cell` in xterm 5+, `actualCell*` before. */
type XtermInternals = {
    _core: { _renderService: { dimensions: { css?: { cell?: { width: number; height: number } }; actualCellWidth: number; actualCellHeight: number } } };
};

/** Auto-reconnect backoff after an unexpected drop (ms). */
const RETRY_DELAYS = [2000, 4000, 8000, 15000, 30000];

const DIM = '\x1b[90m';
const RED = '\x1b[31m';
const RESET = '\x1b[0m';

export const Terminal: React.FC<TerminalProps> = ({ hostId, sessionId, active = true, autoFocus = true, onFocus }) => {
    // Local shells use the same flow on `pty-*` channels
    const local = isLocalSession(sessionId);
    const ch = local ? 'pty' : 'ssh';
    const autoFocusRef = useRef(autoFocus);
    autoFocusRef.current = autoFocus;
    const containerRef = useRef<HTMLDivElement>(null);
    const terminalRef = useRef<XTerm | null>(null);
    const fitAddonRef = useRef<FitAddon | null>(null);
    const searchAddonRef = useRef<SearchAddon | null>(null);
    const aiRef = useRef<TerminalAiHandle>(null);

    const [aiBarOpen, setAiBarOpen] = useState(false);
    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [suggestionPos, setSuggestionPos] = useState({ x: 0, y: 0 });
    const autosuggestRef = useRef<Autosuggest>(new Autosuggest());
    const inputBufferRef = useRef('');

    const [isSearchOpen, setIsSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [matchIndex, setMatchIndex] = useState(-1);
    const [matchCount, setMatchCount] = useState(0);

    // The xterm key handler is created once, so it reads live values through refs.
    const suggestionsRef = useRef<string[]>([]);
    const searchOpenRef = useRef(false);
    suggestionsRef.current = suggestions;
    searchOpenRef.current = isSearchOpen;

    const terminalSettings = useSettingsStore((state) => state.settings.terminal);
    /** Colours keywords in plain output; keeps escape-sequence state across chunks. */
    const highlighter = useRef(new OutputHighlighter(terminalSettings.highlightKeywords));
    highlighter.current.enabled = terminalSettings.highlightKeywords;
    const theme = useAppTheme();

    const connection = useConnectionStore((s) => s.connections[sessionId]);
    const reconnectRequest = useConnectionStore((s) => s.reconnectRequests[sessionId] || 0);
    const setConnection = useConnectionStore((s) => s.setConnection);
    const connState = connection?.state ?? 'idle';
    const connStateRef = useRef(connState);
    connStateRef.current = connState;

    const hasBeenActive = useRef(false);
    const retryCount = useRef(0);
    const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const mountedRef = useRef(true);
    const [retryIn, setRetryIn] = useState<number | null>(null);

    const fit = useCallback(() => {
        const el = containerRef.current;
        // Skip while hidden or zero-sized; fitting then would shrink the remote pty
        if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
        try {
            fitAddonRef.current?.fit();
        } catch {
            /* renderer not ready */
        }
    }, []);

    useEffect(() => {
        // StrictMode runs mount, cleanup, mount: set it back on every mount or a
        // pending connect sees "unmounted" and leaves the tab stuck in connecting.
        mountedRef.current = true;
        autosuggestRef.current.loadDefaults([
            'ls', 'cd', 'git', 'docker', 'kubectl', 'npm', 'yarn', 'pnpm', 'node', 'python',
            'ssh', 'scp', 'grep', 'find', 'htop', 'systemctl', 'journalctl', 'tail', 'cat', 'vi', 'nano',
        ]);
        return () => {
            mountedRef.current = false;
            if (retryTimer.current) clearTimeout(retryTimer.current);
        };
    }, []);

    /* ---------------- connect ---------------- */

    const connect = useCallback(
        async (mode: 'initial' | 'manual' | 'auto') => {
            if (retryTimer.current) {
                clearTimeout(retryTimer.current);
                retryTimer.current = null;
            }
            setRetryIn(null);
            const term = terminalRef.current;
            if (local) {
                if (mode !== 'auto') {
                    if (mode === 'initial') term?.reset();
                    setConnection(sessionId, { state: 'connecting' });
                }
                try {
                    const dims = fitAddonRef.current?.proposeDimensions();
                    const res = await window.electron.invoke('pty-connect', { id: sessionId, options: { rows: dims?.rows || 24, cols: dims?.cols || 80 } });
                    if (!mountedRef.current) return;
                    if (!res.success) {
                        term?.writeln(`${RED}${res.error}${RESET}`);
                        setConnection(sessionId, { state: 'error', message: res.error });
                        return;
                    }
                    setConnection(sessionId, { state: 'connected', connectedAt: Date.now() });
                    if (res.reattached) {
                        const buffer = await window.electron.invoke('pty-get-buffer', { id: sessionId });
                        if (mountedRef.current && term) {
                            term.reset();
                            highlighter.current.reset();
                            term.write(highlighter.current.process(buffer));
                        }
                    }
                    if (autoFocusRef.current) term?.focus();
                } catch (e: any) {
                    if (!mountedRef.current) return;
                    term?.writeln(`${RED}Error: ${e.message}${RESET}`);
                    setConnection(sessionId, { state: 'error', message: e.message });
                }
                return;
            }
            const hosts = useHostStore.getState().hosts;
            const identities = useIdentityStore.getState().identities;
            const { timeout, keepAliveInterval, sessionLogging, sessionLogDir } = useSettingsStore.getState().settings.connection;

            const host = hosts.find((h) => h.id === hostId);
            if (!host) {
                term?.writeln(`${RED}This host no longer exists.${RESET}`);
                setConnection(sessionId, { state: 'error', message: 'Host was deleted' });
                return;
            }

            if (mode === 'initial') term?.reset();
            term?.writeln(`${DIM}${mode === 'initial' ? 'Connecting to' : 'Reconnecting to'} ${host.label} (${host.username}@${host.address})…${RESET}`);
            setConnection(sessionId, { state: 'connecting' });

            try {
                const dims = fitAddonRef.current?.proposeDimensions();
                const options = {
                    rows: dims?.rows || 24,
                    cols: dims?.cols || 80,
                    term: 'xterm-256color',
                    readyTimeout: timeout * 1000,
                    keepaliveInterval: keepAliveInterval * 1000,
                };
                const config = buildShellConfig(host, hosts, identities, { enabled: sessionLogging, dir: sessionLogDir });
                const res = await window.electron.invoke('ssh-connect', { id: sessionId, config, options });
                if (!mountedRef.current) return;
                // Disconnected (or the tab closed) while connecting: nothing to report
                if (res.cancelled) return;

                if (!res.success) {
                    term?.writeln(`${RED}Connection failed: ${res.error}${RESET}`);
                    setConnection(sessionId, { state: 'error', message: res.error });
                    // Keep retrying only if this was an auto-reconnect after a drop
                    if (mode === 'auto') scheduleRetryRef.current();
                    return;
                }

                retryCount.current = 0;
                setConnection(sessionId, { state: 'connected', connectedAt: Date.now() });

                if (res.reattached) {
                    const buffer = await window.electron.invoke('ssh-get-buffer', { id: sessionId });
                    if (mountedRef.current && term) {
                        term.reset();
                        highlighter.current.reset();
                        term.write(highlighter.current.process(buffer));
                    }
                }
                if (autoFocusRef.current) term?.focus();
            } catch (e: any) {
                if (!mountedRef.current) return;
                term?.writeln(`${RED}Error: ${e.message}${RESET}`);
                setConnection(sessionId, { state: 'error', message: e.message });
                if (mode === 'auto') scheduleRetryRef.current();
            }
        },
        [hostId, sessionId, setConnection, local]
    );

    const scheduleRetry = () => {
        if (!useSettingsStore.getState().settings.connection.autoReconnect) return;
        const attempt = retryCount.current;
        if (attempt >= RETRY_DELAYS.length) {
            terminalRef.current?.writeln(`${DIM}Gave up reconnecting after ${attempt} attempts. Press Enter to try again.${RESET}`);
            return;
        }
        const delay = RETRY_DELAYS[attempt];
        retryCount.current = attempt + 1;
        setRetryIn(Math.round(delay / 1000));
        retryTimer.current = setTimeout(() => connect('auto'), delay);
    };
    const scheduleRetryRef = useRef(scheduleRetry);
    scheduleRetryRef.current = scheduleRetry;

    const connectRef = useRef(connect);
    connectRef.current = connect;

    /* ---------------- xterm setup (once per session) ---------------- */

    useEffect(() => {
        if (!containerRef.current) return;
        const s = useSettingsStore.getState().settings.terminal;

        const term = new XTerm({
            theme: terminalThemes[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'],
            fontFamily: s.fontFamily,
            fontSize: s.fontSize,
            cursorBlink: s.cursorBlink,
            cursorStyle: s.cursorStyle,
            scrollback: 10000,
            allowProposedApi: true,
        });

        const fitAddon = new FitAddon();
        const searchAddon = new SearchAddon();
        term.loadAddon(fitAddon);
        term.loadAddon(new WebLinksAddon());
        term.loadAddon(searchAddon);

        searchAddon.onDidChangeResults((e: { resultIndex: number; resultCount: number }) => {
            setMatchIndex(e.resultIndex);
            setMatchCount(e.resultCount);
        });

        term.open(containerRef.current);
        // GPU renderer: the DOM renderer is what makes heavy output stall the window.
        // Falls back to the DOM renderer if WebGL is unavailable or its context is lost.
        try {
            const webgl = new WebglAddon();
            webgl.onContextLoss(() => webgl.dispose());
            term.loadAddon(webgl);
        } catch {
            /* no WebGL: keep the default renderer */
        }
        terminalRef.current = term;
        fitAddonRef.current = fitAddon;
        searchAddonRef.current = searchAddon;
        fit();

        term.attachCustomKeyEventHandler((arg) => {
            if (arg.type !== 'keydown') return true;

            // Find (Ctrl+F)
            if (arg.ctrlKey && !arg.shiftKey && arg.code === 'KeyF') {
                setIsSearchOpen((prev) => !prev);
                return false;
            }
            if (arg.code === 'Escape' && searchOpenRef.current) {
                setIsSearchOpen(false);
                searchAddon.clearDecorations();
                return false;
            }

            // Write a command with AI (Ctrl+I). Plain Tab is a different key, so tab completion is untouched.
            if (arg.ctrlKey && !arg.shiftKey && !arg.altKey && arg.code === 'KeyI' && aiRef.current?.commandBar()) {
                arg.preventDefault();
                return false;
            }

            // Copy (Ctrl+Shift+C)
            if (arg.ctrlKey && arg.shiftKey && arg.code === 'KeyC') {
                const selection = term.getSelection();
                if (selection) {
                    navigator.clipboard.writeText(selection);
                    return false;
                }
            }

            // Enter on a dead session reconnects
            const st = connStateRef.current;
            if ((st === 'disconnected' || st === 'error') && arg.code === 'Enter') {
                retryCount.current = 0;
                connectRef.current('manual');
                return false;
            }

            if (term.hasSelection()) return true;

            // Accept suggestion with →
            const current = suggestionsRef.current;
            if (arg.code === 'ArrowRight' && current.length > 0) {
                const typed = inputBufferRef.current.split(' ').pop() || '';
                const rest = current[0].slice(typed.length);
                if (rest) {
                    inputTargets(sessionId).forEach((id) => sendInput(id, rest));
                    inputBufferRef.current += rest;
                    setSuggestions([]);
                    return false;
                }
            }

            if (arg.code === 'Enter' || arg.ctrlKey) {
                if (arg.code === 'Enter') {
                    const cmd = inputBufferRef.current.trim();
                    if (cmd) autosuggestRef.current.insert(cmd.split(' ')[0]);
                    inputBufferRef.current = '';
                }
                setSuggestions([]);
            }
            return true;
        });

        term.onData((data) => {
            // Drop input only for a dead session (Enter there reconnects instead)
            const st = connStateRef.current;
            if (st === 'disconnected' || st === 'error') return;
            // Broadcast: typing here goes to every pane of the tab
            inputTargets(sessionId).forEach((id) => sendInput(id, data));

            if (data === '\u007F') {
                inputBufferRef.current = inputBufferRef.current.slice(0, -1);
            } else if (data.length === 1 && data.charCodeAt(0) >= 32) {
                inputBufferRef.current += data;
            }

            const currentWord = inputBufferRef.current.split(' ').pop() || '';
            const results = autosuggestRef.current.search(currentWord);
            if (results.length > 0 && currentWord.length > 0 && results[0] !== currentWord && !searchOpenRef.current && !term.hasSelection()) {
                setSuggestions(results);
                if (term.buffer.active.cursorY < term.rows - 1) {
                    const dims = (term as unknown as XtermInternals)._core._renderService.dimensions;
                    const cellW = dims.css?.cell?.width ?? dims.actualCellWidth;
                    const cellH = dims.css?.cell?.height ?? dims.actualCellHeight;
                    setSuggestionPos({
                        x: term.buffer.active.cursorX * cellW + 20,
                        y: (term.buffer.active.cursorY + 1) * cellH + 12,
                    });
                }
            } else {
                setSuggestions([]);
            }
        });

        term.onResize((size) => {
            window.electron.send(`${ch}-resize`, { id: sessionId, size });
        });

        // Acknowledge output once drawn, so the main process pauses the shell when we fall behind
        const handleData = (_: any, data: string) => {
            const bytes = data.length;
            // Ack the bytes the shell sent, not the highlighted length
            term.write(highlighter.current.process(data), () => window.electron.send(`${ch}-ack`, { id: sessionId, bytes }));
        };
        const offData = window.electron.on(`${ch}-data-${sessionId}`, handleData);

        // The remote side ended the session or the connection dropped
        const handleClosed = (_: any, info?: { reason: 'exit' | 'lost'; message?: string }) => {
            const reason = info?.reason ?? 'exit';
            const message = info?.message || (reason === 'exit' ? (local ? 'Shell exited' : 'Session ended') : 'Connection lost');
            setSuggestions([]);
            inputBufferRef.current = '';
            term.writeln(`\r\n${DIM}${message}. Press Enter to ${local ? 'start a new shell' : 'reconnect'}.${RESET}`);
            useConnectionStore.getState().setConnection(sessionId, { state: 'disconnected', message });
            useConnectionStore.getState().setTunnels(sessionId, []);
            // Only unexpected drops are retried automatically; a clean exit is left alone
            if (reason === 'lost' && !local) scheduleRetryRef.current();
        };
        const offClosed = window.electron.on(`${ch}-closed-${sessionId}`, handleClosed);
        const offTunnels = window.electron.on(`ssh-tunnels-${sessionId}`, (_: any, list: any[]) =>
            useConnectionStore.getState().setTunnels(sessionId, list || [])
        );

        // Refit whenever the container changes size (sidebar drag, window resize, tab shown)
        const ro = new ResizeObserver(() => fit());
        ro.observe(containerRef.current);

        return () => {
            ro.disconnect();
            offData?.();
            offClosed?.();
            offTunnels?.();
            term.dispose();
            terminalRef.current = null;
        };
    }, [sessionId, fit, ch, local]);

    /* ---------------- settings and theme apply live ---------------- */

    useEffect(() => {
        const term = terminalRef.current;
        if (!term) return;
        term.options.fontSize = terminalSettings.fontSize;
        term.options.fontFamily = terminalSettings.fontFamily;
        term.options.cursorBlink = terminalSettings.cursorBlink;
        term.options.cursorStyle = terminalSettings.cursorStyle;
        fit();
    }, [terminalSettings, fit]);

    useEffect(() => {
        if (terminalRef.current) terminalRef.current.options.theme = terminalThemes[theme];
    }, [theme]);

    /* ---------------- lazy connect, focus ---------------- */

    useEffect(() => {
        if (!active) return;
        if (!hasBeenActive.current) {
            // First time on screen: connect now (restored tabs wait until viewed).
            // The flag is set inside the timer so a cancelled run (StrictMode) retries.
            const t = setTimeout(() => {
                hasBeenActive.current = true;
                connectRef.current('initial');
            }, 50);
            return () => clearTimeout(t);
        }
    }, [active]);

    useEffect(() => {
        if (active) {
            fit();
            if (!isSearchOpen && autoFocusRef.current) terminalRef.current?.focus();
        }
    }, [active, isSearchOpen, fit]);

    // Mark untouched tabs as idle so the UI can tell them apart
    useEffect(() => {
        if (!useConnectionStore.getState().connections[sessionId]) setConnection(sessionId, { state: 'idle' });
    }, [sessionId, setConnection]);

    // Reconnect requested from the tab menu
    useEffect(() => {
        if (reconnectRequest > 0) {
            retryCount.current = 0;
            connectRef.current('manual');
        }
    }, [reconnectRequest]);

    /* ---------------- search ---------------- */

    useEffect(() => {
        const search = searchAddonRef.current;
        if (!search) return;
        if (searchQuery) {
            search.findPrevious(searchQuery, {
                decorations: {
                    matchOverviewRuler: '#9aa3b2',
                    activeMatchColorOverviewRuler: '#f0b14a',
                    matchBackground: '#3a4254',
                    activeMatchBackground: '#f0b14a',
                },
            });
        } else {
            search.clearDecorations();
            setMatchIndex(-1);
            setMatchCount(0);
        }
    }, [searchQuery]);

    const closeSearch = () => {
        setIsSearchOpen(false);
        setSearchQuery('');
        searchAddonRef.current?.clearDecorations();
        terminalRef.current?.focus();
    };

    const dead = connState === 'disconnected' || connState === 'error';

    return (
        <div className="h-full w-full flex flex-col overflow-hidden bg-canvas">
            {/* Connection banner: only when the session is not usable */}
            {dead && (
                <div className={clsx('flex items-center gap-3 h-9 px-3 border-b shrink-0 text-[14px]', connState === 'error' ? 'bg-danger-soft border-danger/30' : 'bg-surface border-line')}>
                    <span className={clsx('w-[7px] h-[7px] rounded-full', connState === 'error' ? 'bg-danger' : 'bg-subtle')} />
                    <span className="text-fg">{connState === 'error' ? (local ? 'Could not start shell' : 'Connection failed') : local ? 'Shell exited' : 'Disconnected'}</span>
                    {connection?.message && <span className="text-muted truncate">{connection.message}</span>}
                    {retryIn !== null && <span className="text-subtle">Retrying in {retryIn}s</span>}
                    <div className="flex-1" />
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                            retryCount.current = 0;
                            connect('manual');
                        }}
                    >
                        <RotateCw size={12} /> {local ? 'New shell' : 'Reconnect'}
                    </Button>
                </div>
            )}

            <div className="relative flex-1 min-h-0">
                <div
                    ref={containerRef}
                    className="absolute inset-x-0 top-0 overflow-hidden"
                    // Shrink the terminal above the AI bar so the prompt (and any inserted command) stays visible
                    style={{ bottom: aiBarOpen ? 60 : 0 }}
                    onFocusCapture={onFocus}
                    onContextMenu={(e) => {
                        e.preventDefault();
                        aiRef.current?.contextMenu(e.clientX, e.clientY);
                    }}
                />
                <TerminalAi
                    ref={aiRef}
                    term={terminalRef}
                    sessionId={sessionId}
                    hostId={local ? undefined : hostId}
                    paste={(t) => terminalRef.current?.paste(t)}
                    onBarChange={setAiBarOpen}
                />

                {suggestions.length > 0 && (
                    <div
                        className="absolute z-30 rounded-md bg-overlay border border-line-strong shadow-pop px-2 py-1.5 flex flex-col gap-0.5"
                        style={{ left: suggestionPos.x, top: suggestionPos.y }}
                    >
                        {suggestions.map((s, i) => (
                            <div key={s} className={clsx('flex items-center gap-2 text-xs font-mono', i === 0 ? 'text-fg' : 'text-muted')}>
                                <span>{s}</span>
                                {i === 0 && <span className="font-sans text-[12px] text-subtle">→ to accept</span>}
                            </div>
                        ))}
                    </div>
                )}

                {isSearchOpen && (
                    <div className="absolute top-2 right-3 z-40 flex items-center gap-1 rounded-lg bg-overlay border border-line-strong shadow-pop p-1 animate-pop">
                        <div className="relative">
                            <input
                                autoFocus
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                        e.stopPropagation();
                                        closeSearch();
                                    } else if (e.key === 'Enter') {
                                        if (e.shiftKey) searchAddonRef.current?.findNext(searchQuery);
                                        else searchAddonRef.current?.findPrevious(searchQuery);
                                    }
                                }}
                                placeholder="Find"
                                aria-label="Find in terminal"
                                className="h-7 w-52 rounded-md bg-raised border border-line-strong pl-2 pr-16 text-xs text-fg placeholder:text-subtle outline-none focus:border-accent"
                            />
                            {searchQuery && (
                                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[12px] text-subtle tabular-nums">
                                    {matchCount > 0 ? `${matchIndex + 1}/${matchCount}` : 'No results'}
                                </span>
                            )}
                        </div>
                        <IconButton size="sm" label="Previous match (Enter)" onClick={() => searchAddonRef.current?.findPrevious(searchQuery)}>
                            <ChevronUp size={14} />
                        </IconButton>
                        <IconButton size="sm" label="Next match (Shift+Enter)" onClick={() => searchAddonRef.current?.findNext(searchQuery)}>
                            <ChevronDown size={14} />
                        </IconButton>
                        <IconButton size="sm" label="Close (Esc)" onClick={closeSearch}>
                            <X size={14} />
                        </IconButton>
                    </div>
                )}
            </div>
        </div>
    );
};
