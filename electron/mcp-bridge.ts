/**
 * ShellLeap MCP bridge. An agent's MCP client starts this as a stdio server:
 *   ELECTRON_RUN_AS_NODE=1 <ShellLeap executable> <data folder>/mcp-bridge.js
 * with SHELLLEAP_TOKEN and SHELLLEAP_SOCKET set. It connects to the running app, sends
 * the token, then passes JSON-RPC lines both ways. It loads nothing but Node's own `net`,
 * `fs` and `path`, so it runs the same in the packaged app and in development.
 */
import net from 'net';
import fs from 'fs';
import path from 'path';

const token = process.env.SHELLLEAP_TOKEN || '';
const where = process.env.SHELLLEAP_SOCKET || '';

/** Answer requests ourselves when the app can't be reached, so the agent gets a reason. */
function offline(reason: string) {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            try {
                const msg = JSON.parse(line);
                if (msg && msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
                    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: reason } }) + '\n');
                }
            } catch {
                /* not a JSON-RPC line: nothing to answer */
            }
        }
        if (buf.length > 1024 * 1024) buf = '';
    });
    process.stdin.on('end', () => process.exit(0));
}

/**
 * The token goes only to a socket in a folder that is ours alone. When the app falls back
 * to /tmp, another user could otherwise make that folder first and listen for the token.
 * Returns why not, or null.
 */
function unsafeSocket(where: string): string | null {
    // TODO(windows): a named pipe has no folder to check; verifying the pipe server's owner
    // needs GetNamedPipeServerProcessId and a token lookup, which plain Node can't do.
    if (process.platform === 'win32' || typeof process.getuid !== 'function') return null;
    const uid = process.getuid();
    try {
        const dir = fs.lstatSync(path.dirname(where));
        if (!dir.isDirectory() || dir.isSymbolicLink()) return `${path.dirname(where)} is not a folder`;
        if (dir.uid !== uid) return `${path.dirname(where)} belongs to another user`;
        if (dir.mode & 0o022) return `${path.dirname(where)} can be written by other users`;
        const sock = fs.lstatSync(where);
        if (sock.uid !== uid) return `${where} belongs to another user`;
    } catch {
        return null; // not there: the connection fails and says so
    }
    return null;
}

const unsafe = token && where ? unsafeSocket(where) : null;
if (!token || !where) {
    offline('ShellLeap bridge is missing SHELLLEAP_TOKEN or SHELLLEAP_SOCKET. Copy the setup again from ShellLeap → Settings → AI and agents.');
} else if (unsafe) {
    offline(`ShellLeap bridge won’t send its token: ${unsafe}. Restart ShellLeap, or set XDG_RUNTIME_DIR to a private folder.`);
} else {
    const sock = net.connect(where);
    let open = false;
    sock.once('connect', () => {
        open = true;
        sock.write(JSON.stringify({ token }) + '\n');
        process.stdin.pipe(sock);
        sock.pipe(process.stdout);
    });
    sock.on('error', () => {
        if (!open) offline('ShellLeap isn’t running, or agent access is off. Open ShellLeap and unlock it, then try again.');
    });
    sock.on('close', () => {
        if (open) process.exit(0);
    });
    process.stdin.on('end', () => sock.end());
}
