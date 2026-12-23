import { app, BrowserWindow, ipcMain, protocol, nativeImage, dialog, shell, session, nativeTheme, Menu, powerMonitor } from 'electron';
import path from 'path';
import fs from 'fs';
import { setupSSHHandlers } from './services/ssh';
import { setupSFTPHandlers, aboutOpenFiles } from './services/sftp';
import { setupStorageHandlers, isVaultUnlocked, onVaultLock } from './services/storage';
import { setupKnownHostsHandlers } from './services/knownHosts';
import { setupPromptHandlers } from './services/prompts';
import { setupSshConfigHandlers } from './services/sshConfig';
import { askToClose, closeCancelled, mayClose } from './services/unsavedAccess';
import { setupBackupHandlers } from './services/backup';
import { setupPtyHandlers } from './services/pty';
import { setupAiHandlers } from './services/ai/gateway';
import { setupAgentModeHandlers } from './services/ai/agentMode';
import { setupAgentHandlers } from './services/agents/ipc';
import { stopServer } from './services/agents/server';
import { setupUpdateHandlers } from './services/updates';
import { tellRestored } from './services/restoredAccess';
import { removeUnfinishedDownloads } from './services/safeReplace';

// One ShellLeap per data folder: agents connect to a socket that only one copy may own
if (!app.requestSingleInstanceLock()) {
    app.quit();
    process.exit(0);
}
app.on('second-instance', () => {
    revealWindow();
});

// With a spelling language set, Electron downloads its dictionary from Google on Linux and Windows,
// even when a window or the session has the checker off. macOS uses its own checker and ignores this.
app.on('session-created', (s) => s.setSpellCheckerLanguages([]));

// Register custom protocol for production
if (app.isPackaged) {
    protocol.registerSchemesAsPrivileged([
        { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }
    ]);
}

// Fix for Linux rendering issues (Wayland/Vulkan)
if (process.platform === 'linux') {
    app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
    app.commandLine.appendSwitch('disable-gpu-vulkan');
    // Fix icon association on Linux
    // Matches the 'name' field in package.json + .desktop
    // Linux-only and missing from Electron's typings
    (app as typeof app & { setDesktopName(name: string): void }).setDesktopName('shell-leap.desktop');
}

const hostname = 'localhost';
const port = 3000;

/**
 * Where the app's own page lives. Only that page may call into the main process,
 * open in a window, or get permissions; anything else (a link from terminal output,
 * a dropped file) goes to the system browser or nowhere.
 */
const APP_ORIGIN = app.isPackaged ? 'app://local' : `http://${hostname}:${port}`;
const fromApp = (url: string | undefined) => {
    try {
        if (!url) return false;
        const u = new URL(url);
        // Not u.origin: for a custom scheme like app:// that is the string "null"
        return `${u.protocol}//${u.host}` === APP_ORIGIN;
    } catch {
        return false;
    }
};

// Every IPC handler checks who called it: a page that isn't the app gets nothing
{
    const senderOk = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => fromApp(e.senderFrame?.url);
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = ((channel: string, fn: (e: Electron.IpcMainInvokeEvent, ...args: any[]) => any) =>
        handle(channel, (e, ...args) => {
            if (!senderOk(e)) throw new Error('Refused: not the ShellLeap window');
            return fn(e, ...args);
        })) as typeof ipcMain.handle;
    const on = ipcMain.on.bind(ipcMain);
    ipcMain.on = ((channel: string, fn: (e: Electron.IpcMainEvent, ...args: any[]) => void) =>
        on(channel, (e, ...args) => {
            if (senderOk(e)) fn(e, ...args);
        })) as typeof ipcMain.on;
}

app.on('web-contents-created', (_e, contents) => {
    // Links open in the system browser (http and https only); no new app windows
    contents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
        return { action: 'deny' };
    });
    const stay = (ev: Electron.Event, url: string) => {
        if (!fromApp(url)) ev.preventDefault();
    };
    contents.on('will-navigate', stay);
    contents.on('will-redirect', stay);
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
});

let mainWindow: BrowserWindow | null = null;

async function createWindow() {
    // A new window (macOS re-opens one after the last closed) starts without a pending quit
    forceClose = false;
    closeAsked = false;
    promptShown = false;
    rendererHung = false;
    closeCancelled();
    // Handle the custom protocol in production (registered once: a second handle() throws)
    if (app.isPackaged && !protocol.isProtocolHandled('app')) {
        protocol.handle('app', async (request) => {
            const url = new URL(request.url);
            let relativePath = url.pathname;

            // Normalize path
            if (relativePath.startsWith('/')) {
                relativePath = relativePath.substring(1);
            }

            const outDir = path.join(__dirname, '../../out');
            let filePath = path.join(outDir, relativePath);

            // Handle directory paths by appending index.html
            // If trailingSlash is true, Next.js outputs /path/index.html
            // The browser request might be /path/
            try {
                if (fs.existsSync(filePath)) {
                    const stats = fs.statSync(filePath);
                    if (stats.isDirectory()) {
                        filePath = path.join(filePath, 'index.html');
                    }
                } else {
                    // If file doesn't exist, try adding .html or /index.html
                    if (fs.existsSync(filePath + '.html')) {
                        filePath += '.html';
                    } else if (fs.existsSync(path.join(filePath, 'index.html'))) {
                        filePath = path.join(filePath, 'index.html');
                    }
                }

                if (!fs.existsSync(filePath)) {
                    console.error('File not found in protocol handler:', filePath);
                    return new Response('Not Found', { status: 404 });
                }

                const content = fs.readFileSync(filePath);
                const ext = path.extname(filePath).toLowerCase();

                let contentType = 'text/html';
                if (ext === '.js') contentType = 'text/javascript';
                else if (ext === '.css') contentType = 'text/css';
                else if (ext === '.svg') contentType = 'image/svg+xml';
                else if (ext === '.png') contentType = 'image/png';
                else if (ext === '.jpg' || ext === '.jpeg') contentType = 'image/jpeg';
                else if (ext === '.woff2') contentType = 'font/woff2';
                else if (ext === '.json') contentType = 'application/json';
                // Next's route payloads: anything but text/plain makes the router reload the whole page
                else if (ext === '.txt') contentType = 'text/plain; charset=utf-8';
                else if (ext === '.ico') contentType = 'image/x-icon';
                else if (ext === '.webp') contentType = 'image/webp';

                return new Response(content, {
                    headers: { 'Content-Type': contentType }
                });
            } catch (e) {
                console.error('Protocol error:', e, 'Path:', filePath);
                return new Response('Error', { status: 500 });
            }
        });
    }

    // Use the high-quality branding icons from the build folder
    // app.getAppPath() points to project root in dev, and app.asar in prod
    const iconExt = process.platform === 'win32' ? 'ico' : 'png';
    const iconPath = path.join(app.getAppPath(), 'build', `icon.${iconExt}`);
    const appIcon = nativeImage.createFromPath(iconPath);

    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        titleBarStyle: 'hidden',
        frame: false,
        // First paint matches the OS until the window applies the saved theme
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0b' : '#ffffff',
        show: false, // Don't show until ready
        icon: appIcon,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            // No developer tools in a released build, from any shortcut or menu
            devTools: !app.isPackaged,
        },
    });


    // Show once the first frame is ready. ready-to-show is not reliable on Wayland
    // (a window that was never mapped may never paint its first frame), so the
    // finished page load and a timer show it too. Only the first show: never undo
    // a later minimise.
    const win = mainWindow;
    let shownAtStart = false;
    const showAtStart = () => {
        if (shownAtStart || win.isDestroyed()) return;
        shownAtStart = true;
        win.show();
        tellRestored();
    };
    win.once('ready-to-show', showAtStart);
    win.webContents.once('did-finish-load', () => setTimeout(showAtStart, 1000));
    setTimeout(showAtStart, 5000);

    // Window Control IPCs. Registered again for each new window, so drop the old ones first
    // (a second handle() for a channel throws)
    for (const ch of ['window-minimize', 'window-maximize', 'window-close', 'window-show', 'get-app-version', 'pick-path', 'get-home-dir']) ipcMain.removeHandler(ch);
    ipcMain.handle('window-minimize', () => mainWindow?.minimize());
    ipcMain.handle('window-maximize', () => {
        if (mainWindow?.isMaximized()) {
            mainWindow.unmaximize();
        } else {
            mainWindow?.maximize();
        }
    });
    ipcMain.handle('window-close', () => mainWindow?.close());
    // Bring the window back on screen: un-minimise, show, focus. Wayland does not let
    // a page raise itself (CDP Page.bringToFront does nothing there), so automation
    // and the second-instance path use this.
    ipcMain.handle('window-show', () => revealWindow());

    win.webContents.on('unresponsive', () => { rendererHung = true; });
    win.webContents.on('responsive', () => { rendererHung = false; });

    // Close guard: when the renderer says sessions are live and the user wants a
    // warning, intercept the window close and let the renderer ask first. The page
    // can only ask if it can paint: a hidden or minimised window (Wayland stops
    // painting those) or a hung page would swallow the question and the window could
    // never close. So the page must report the question as on screen within a moment,
    // and otherwise (or on a second close attempt) a native dialog asks instead.
    win.on('close', (e) => {
        // Before anything else, also before a close the page already confirmed
        if (!mayClose() && !shuttingDown) {
            e.preventDefault();
            if (askingUnsaved) return;
            askingUnsaved = true;
            void askToClose()
                .then((quit) => {
                    if (win.isDestroyed()) return;
                    if (quit) return win.close();
                    forceClose = false;
                    closeAsked = false;
                    promptShown = false;
                    win.webContents.send('app-close-cancelled');
                })
                .finally(() => (askingUnsaved = false));
            return;
        }
        if (shuttingDown || (!closeGuard && !(confirmClosing && aboutOpenFiles())) || forceClose || win.webContents.isDestroyed()) {
            closeAnyway();
            return;
        }
        e.preventDefault();
        const pageCanAsk = win.isVisible() && !win.isMinimized() && !rendererHung;
        if (!pageCanAsk || closeAsked) {
            void askBeforeClosing();
            return;
        }
        closeAsked = true;
        promptShown = false;
        win.webContents.send('app-close-requested');
        setTimeout(() => {
            if (closeAsked && !promptShown) void askBeforeClosing();
        }, 1500);
    });

    // App info
    ipcMain.handle('get-app-version', () => app.getVersion());

    // Native file/folder picker (key files, log folder, imports)
    ipcMain.handle('pick-path', async (_e, { kind = 'file', title, defaultPath, filters }: any = {}) => {
        const res = await dialog.showOpenDialog(mainWindow!, {
            title,
            defaultPath: defaultPath || undefined,
            filters,
            properties: kind === 'folder' ? ['openDirectory', 'createDirectory'] : ['openFile', 'showHiddenFiles'],
        });
        return res.canceled ? null : res.filePaths[0];
    });
    ipcMain.handle('get-home-dir', () => app.getPath('home'));

    // Load content
    if (!app.isPackaged) {
        // In dev, load the Next.js dev server
        try {
            await mainWindow.loadURL(`http://${hostname}:${port}`);
            mainWindow.webContents.openDevTools();
        } catch (e) {
            console.error('Failed to load local dev server:', e);
        }
    } else {
        // In production, load using our custom app:// protocol
        try {
            // The root, not /index.html: the router treats '/' as home, so the first click doesn't reload
            await mainWindow.loadURL('app://local/');
            // We can leave DevTools open for troubleshooting since you reported issues
            // mainWindow.webContents.openDevTools();
        } catch (e) {
            console.error('Failed to load local file:', e);
        }
    }

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}


// Set by the renderer: how many live sessions to warn about when closing (0 = no
// warning). Older renderers send true/false.
let closeGuard = false;
/** The setting "Confirm before closing". While locked the window doesn't know it, so the last known value counts. */
let confirmClosing = false;
/** The computer shuts down, or something asked ShellLeap to end: no question may hold that up. */
let shuttingDown = false;
let liveSessions = 0;
let forceClose = false;
let rendererHung = false;
let closeAsked = false;   // the page was asked to show its quit question
let promptShown = false;  // ...and reported it on screen
let askingNatively = false;
let askingUnsaved = false;
ipcMain.on('set-close-guard', (_e, value: boolean | number, confirm?: boolean) => {
    if (isVaultUnlocked()) confirmClosing = !!confirm;
    liveSessions = typeof value === 'number' ? Math.max(0, Math.floor(value)) : value ? 1 : 0;
    closeGuard = liveSessions > 0;
});
ipcMain.on('close-prompt', (_e, state: 'shown' | 'closed') => {
    if (state === 'shown') promptShown = true;
    if (state === 'closed') {
        closeAsked = false;
        promptShown = false;
        if (!forceClose) closeCancelled();
    }
});
ipcMain.handle('window-force-close', () => {
    forceClose = true;
    mainWindow?.close();
});

function revealWindow() {
    const w = mainWindow;
    if (!w || w.isDestroyed()) return false;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    return true;
}

/** The window is closing for real: if the page is hung and never lets it go, end it. */
function closeAnyway() {
    const w = mainWindow;
    if (!w) return;
    setTimeout(() => { if (!w.isDestroyed()) w.destroy(); }, 3000);
}

/** Ask with a native dialog, which shows even when the page cannot paint. */
async function askBeforeClosing() {
    const w = mainWindow;
    if (!w || w.isDestroyed() || askingNatively) return;
    askingNatively = true;
    try {
        const ask = (signal: AbortSignal) => {
            const n = liveSessions, files = aboutOpenFiles();
            return dialog.showMessageBox({
                type: 'warning',
                title: 'Quit ShellLeap?',
                message: 'Quit ShellLeap?',
                detail: [
                    n > 1 ? `${n} sessions are still connected. Quitting ends them.` : n || !files ? 'A session is still connected. Quitting ends it.' : '',
                    files,
                ].filter(Boolean).join('\n\n'),
                buttons: ['Quit', 'Cancel'],
                defaultId: 1,
                cancelId: 1,
                noLink: true,
                signal,
            });
        };
        // It names the files opened with "Edit remote": a lock closes it, and it is asked again without the names
        let response = 1;
        for (let locked = true; locked; ) {
            const ctl = new AbortController(), off = onVaultLock(() => ctl.abort());
            response = (await ask(ctl.signal)).response;
            off();
            locked = ctl.signal.aborted && !w.isDestroyed();
        }
        if (w.isDestroyed()) return;
        if (response === 0) {
            forceClose = true;
            w.close();
        } else {
            closeAsked = false;
            promptShown = false;
            closeCancelled();
            w.webContents.send('app-close-cancelled');
        }
    } finally {
        askingNatively = false;
    }
}

app.on('ready', () => {
    // No default menu: it binds Ctrl+R / Ctrl+Shift+R to reload and Ctrl+Shift+I to developer
    // tools. macOS keeps the App, Edit and Window menus, which copy, paste and quit need there.
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
    // Clipboard for the app's page; every other permission (camera, location...) is refused
    const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write']);
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => cb(allowed.has(permission) && fromApp(details.requestingUrl || wc.getURL())));
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && fromApp(origin));

    // Initialize IPC handlers once app is ready
    setupSSHHandlers();
    setupSFTPHandlers();
    setupStorageHandlers();
    setupKnownHostsHandlers();
    setupPromptHandlers();
    setupSshConfigHandlers();
    setupBackupHandlers();
    setupPtyHandlers();
    setupAiHandlers();
    setupAgentModeHandlers();
    setupAgentHandlers();
    setupUpdateHandlers();

    createWindow();
    // Linux and macOS; Windows ends a program at shutdown without closing its window first
    powerMonitor.on('shutdown', () => { shuttingDown = true; });
    // Also how a Linux desktop ends its programs when logging out. Set any earlier, Chromium's own handler replaces it
    process.on('SIGTERM', () => { shuttingDown = true; app.quit(); });
});

app.on('will-quit', () => {
    stopServer();
    removeUnfinishedDownloads();
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('activate', () => {
    if (mainWindow === null) {
        createWindow();
    }
});
