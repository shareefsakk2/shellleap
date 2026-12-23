// A small SFTP server for the trial, on this machine only. It serves one made-up file under any
// name, read only, and can stop halfway through it. Its keys are made here and never written down.
//
// Runs inside ShellLeap's own program (ELECTRON_RUN_AS_NODE=1), because this job installs no npm
// packages: argv[2] is the app's app.asar, which holds the ssh2 library.
const crypto = require('node:crypto');
const path = require('node:path');
const readline = require('node:readline');
const { Server, utils } = require(path.join(process.argv[2], 'node_modules', 'ssh2'));

const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const newKey = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey;
const { STATUS_CODE: C } = utils.sftp;

const file = crypto.randomBytes(3 * 1024 * 1024);
const hostKey = newKey();
const loginKey = newKey();
const allowed = utils.parseKey(loginKey);

/** With hold on, the second half of the file never comes until the next connection. */
let hold = false;
let told = false;
let connections = new Set();

const server = new Server({ hostKeys: [hostKey] }, (c) => {
    connections.add(c);
    c.on('error', () => {}).on('close', () => connections.delete(c));
    c.on('authentication', (a) => {
        if (a.method !== 'publickey' || !a.key.data.equals(allowed.getPublicSSH())) return a.reject(['publickey']);
        if (a.signature && allowed.verify(a.blob, a.signature, a.hashAlgo) !== true) return a.reject(['publickey']);
        a.accept();
    });
    c.on('ready', () => c.on('session', (accept) => accept().on('sftp', (acceptSftp) => {
        const s = acceptSftp();
        const attrs = { mode: 0o100644, uid: 1000, gid: 1000, size: file.length, atime: 0, mtime: 0 };
        const stat = (id) => s.attrs(id, attrs);
        s.on('REALPATH', (id, p) => s.name(id, [{ filename: p === '.' ? '/' : p, longname: '', attrs: {} }]));
        s.on('STAT', stat).on('LSTAT', stat).on('FSTAT', stat);
        s.on('OPEN', (id, p, flags) => (utils.sftp.flagsToString(flags) === 'r' ? s.handle(id, Buffer.from([1])) : s.status(id, C.PERMISSION_DENIED)));
        s.on('READ', (id, handle, offset, length) => {
            if (hold && offset >= file.length / 2) {
                if (!told) { told = true; say({ event: 'holding' }); }
                return;
            }
            if (offset >= file.length) s.status(id, C.EOF); else s.data(id, file.subarray(offset, offset + length));
        });
        s.on('CLOSE', (id) => s.status(id, C.OK));
    })));
});
server.on('error', (e) => { say({ event: 'error', message: e.message }); process.exit(1); });
server.listen(0, '127.0.0.1', () => say({ event: 'ready', port: server.address().port, loginKey, size: file.length, sha256: crypto.createHash('sha256').update(file).digest('hex') }));

readline.createInterface({ input: process.stdin }).on('line', (line) => {
    if (line === 'hold') { hold = true; told = false; }
    if (line === 'serve') hold = false;
    // As when a cable is pulled: no goodbye
    if (line === 'drop') for (const c of connections) c._sock.destroy();
}).on('close', () => process.exit(0));
