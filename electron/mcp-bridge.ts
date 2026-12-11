/**
 * ShellLeap MCP bridge. An agent's MCP client starts this as a stdio server:
 *   ELECTRON_RUN_AS_NODE=1 <ShellLeap executable> <data folder>/mcp-bridge.js
 * with SHELLLEAP_TOKEN and SHELLLEAP_SOCKET set. It connects to the running app, sends
 * the token, then passes JSON-RPC lines both ways. It loads nothing but `net`, so it
 * runs the same in the packaged app and in development.
 */
import net from 'net';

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
                /* ignore */
            }
        }
        if (buf.length > 1024 * 1024) buf = '';
    });
    process.stdin.on('end', () => process.exit(0));
}

if (!token || !where) {
    offline('ShellLeap bridge is missing SHELLLEAP_TOKEN or SHELLLEAP_SOCKET. Copy the setup again from ShellLeap → Settings → AI and agents.');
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
