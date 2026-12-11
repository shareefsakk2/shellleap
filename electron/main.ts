import { app, BrowserWindow, ipcMain, protocol, nativeImage, dialog } from 'electron';
import path from 'path';
import fs from 'fs';
import { setupSSHHandlers } from './services/ssh';
import { setupSFTPHandlers } from './services/sftp';
import { setupStorageHandlers } from './services/storage';
import { setupKnownHostsHandlers } from './services/knownHosts';
import { setupPromptHandlers } from './services/prompts';
import { setupSshConfigHandlers } from './services/sshConfig';
import { setupBackupHandlers } from './services/backup';
import { setupPtyHandlers } from './services/pty';
import { setupAiHandlers } from './services/ai/gateway';
import { setupAgentModeHandlers } from './services/ai/agentMode';
import { setupAgentHandlers } from './services/agents/ipc';
import { stopServer } from './services/agents/server';

// One ShellLeap per data folder: agents connect to a socket that only one copy may own
if (!app.requestSingleInstanceLock()) {
    app.quit();
    process.exit(0);
}
app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
});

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
    (app as any).setDesktopName('shell-leap.desktop');
}

const hostname = 'localhost';
const port = 3000;

let mainWindow: BrowserWindow | null = null;

async function createWindow() {
    // Handle the custom protocol in production
    if (app.isPackaged) {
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
        backgroundColor: '#0a0a0b',
        show: false, // Don't show until ready
        icon: appIcon,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
        },
    });

    mainWindow.once('ready-to-show', () => {
        mainWindow?.show();
    });

    // Window Control IPCs
    ipcMain.handle('window-minimize', () => mainWindow?.minimize());
    ipcMain.handle('window-maximize', () => {
        if (mainWindow?.isMaximized()) {
            mainWindow.unmaximize();
        } else {
            mainWindow?.maximize();
        }
    });
    ipcMain.handle('window-close', () => mainWindow?.close());

    // Close guard: when the renderer says sessions are live and the user wants a
    // warning, intercept the window close and let the renderer ask first.
    mainWindow.on('close', (e) => {
        if (closeGuard && !forceClose && mainWindow && !mainWindow.webContents.isDestroyed()) {
            e.preventDefault();
            mainWindow.webContents.send('app-close-requested');
        }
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


// Set by the renderer: true while live sessions exist and close confirmation is on.
let closeGuard = false;
let forceClose = false;
ipcMain.on('set-close-guard', (_e, value: boolean) => {
    closeGuard = !!value;
});
ipcMain.handle('window-force-close', () => {
    forceClose = true;
    mainWindow?.close();
});

app.on('ready', () => {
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

    createWindow();
});

app.on('will-quit', () => {
    stopServer();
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
