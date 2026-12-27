import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { SecretSet } from '../services/ai/redact';

/*
 * Local terminal tabs: the shell router (services/shells) and AI tasks (ai/agentMode) in a
 * local tab, with Electron, SSH, node-pty, the model and the approval windows replaced by
 * fakes. The rules themselves run for real: the level, the approvals, redaction.
 */

function mock(rel: string, exports: any) {
    const id = require.resolve(rel);
    require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
}

const handlers: Record<string, (...a: any[]) => any> = {};
mock('electron', { ipcMain: { handle: (ch: string, fn: any) => (handlers[ch] = fn), on: () => {} } });
mock('../services/storage', { isVaultUnlocked: () => true, onVaultLock: () => () => {}, onVaultUnlock: () => () => {}, readStore: () => null, writePrivateStore: () => true, originNow: (known = {}) => known, sameOrigin: () => true });

/* ---------- one SSH tab and one local tab ---------- */
const sshTyped: string[] = [];
mock('../services/ssh', {
    openShells: () => [{ id: 'ssh-1', address: '10.0.0.5', port: 22, username: 'tester', label: 'staging' }],
    shellBuffer: (id: string) => (id === 'ssh-1' ? 'remote$ ' : null),
    shellWrite: (id: string, d: string) => (id === 'ssh-1' ? (sshTyped.push(d), true) : false),
    tapShell: () => () => {},
    shellOs: (id: string) => (id === 'ssh-1' ? 'Linux' : undefined),
});
const localTyped: string[] = [];
let localTabs = ['loc-1'];
const localTaps = new Set<(t: string) => void>();
/** What the local shell prints for each command typed into it. */
let localReply = (cmd: string) => `${cmd}\r\nok\r\nme@box:~$ `;
mock('../services/pty', {
    openLocalShells: () => localTabs.map((id) => ({ id, label: 'This computer' })),
    isLocalShell: (id: string) => localTabs.includes(id),
    localShellBuffer: (id: string) => (localTabs.includes(id) ? 'me@box:~$ ' : null),
    localShellWrite: (id: string, d: string) => {
        if (!localTabs.includes(id)) return false;
        localTyped.push(d);
        const cmd = d.replace(/^\u0005\u0015/, '').replace(/\r$/, '');
        setTimeout(() => localTaps.forEach((fn) => fn(localReply(cmd))), 5);
        return true;
    },
    tapLocalShell: (_id: string, fn: (t: string) => void) => (localTaps.add(fn), () => localTaps.delete(fn)),
});

/* ---------- vault, audit, approvals, model ---------- */
mock('../services/ai/vault', {
    hostsAndGroups: () => ({ hosts: [{ id: 'h-stg', label: 'staging', address: '10.0.0.5', username: 'tester' }], groups: [] }),
    hostsForLogin: (t: any) => (t.address === '10.0.0.5' ? [{ id: 'h-stg', label: 'staging', address: '10.0.0.5', username: 'tester' }] : []),
    knownSecrets: () => {
        const s = new SecretSet();
        s.add('secretpw');
        return s;
    },
});
const audits: any[] = [];
mock('../services/ai/audit', { audit: (e: any) => audits.push(e) });
const asks: any[] = [];
let answer = false;
let chosen = 0;
mock('../services/agents/approvals', {
    ask: async (q: any) => (asks.push(q), answer),
    choose: async () => (chosen++, -1),
    fitsOnScreen: () => true,
    visible: (s: string) => s,
});
class Blocked extends Error {}
let taskAccess: Record<string, string> = {};
mock('../services/ai/gateway', {
    gateAll: () => ({ provider: { kind: 'anthropic', model: 'test-model' }, local: false }),
    destinationKey: () => 'test',
    Blocked,
    aiConfig: () => ({ taskAccess }),
    setTaskLevel: () => {},
});
/** The model's replies, in order; and what it was sent. */
let replies: string[] = [];
const sent: { system: string; messages: { role: string; content: string }[] }[] = [];
class ProviderError extends Error {}
mock('../services/ai/providers', {
    complete: async (_p: any, req: any) => {
        sent.push({ system: req.system, messages: req.messages.map((m: any) => ({ ...m })) });
        return { text: replies.shift() ?? 'DONE: nothing more', model: 'test-model' };
    },
    ProviderError,
});

// require, not import: these must load after the mocks above, and imports are hoisted
// eslint-disable-next-line @typescript-eslint/no-var-requires
const shells = require('../services/shells') as typeof import('../services/shells');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { setupAgentModeHandlers } = require('../services/ai/agentMode') as typeof import('../services/ai/agentMode');
setupAgentModeHandlers();

const events: any[] = [];
const sender = { isDestroyed: () => false, send: (_ch: string, ev: any) => events.push(ev) };

async function until(pred: () => boolean, ms = 4000) {
    const end = Date.now() + ms;
    while (!pred()) {
        if (Date.now() > end) throw new Error(`timed out; events: ${JSON.stringify(events)}`);
        await new Promise((r) => setTimeout(r, 10));
    }
}
const finished = () => events.some((e) => e.type === 'end' || e.type === 'done');
async function runTask(sessionId: string, goal: string) {
    const r = await handlers['ai-agent-start']({ sender }, { sessionId, goal });
    if (r.ok) await until(finished);
    return r;
}

beforeEach(() => {
    events.length = 0;
    asks.length = 0;
    audits.length = 0;
    sent.length = 0;
    localTyped.length = 0;
    sshTyped.length = 0;
    replies = [];
    answer = false;
    chosen = 0;
    taskAccess = {};
    localTabs = ['loc-1'];
    localReply = (cmd: string) => `${cmd}\r\nok\r\nme@box:~$ `;
});

/* ---------- the router ---------- */

test('shell routing: each call goes to the tab’s own kind, by session id', () => {
    assert.deepEqual(
        shells.openTerminals().map((t) => [t.kind, t.id]),
        [
            ['ssh', 'ssh-1'],
            ['local', 'loc-1'],
        ]
    );
    assert.equal(shells.shellKind('ssh-1'), 'ssh');
    assert.equal(shells.shellKind('loc-1'), 'local');
    assert.equal(shells.shellKind('nope'), undefined);
    assert.equal(shells.isShellOpen('loc-1'), true);
    assert.equal(shells.isShellOpen('nope'), false);
    assert.equal(shells.terminalBuffer('ssh-1'), 'remote$ ');
    assert.equal(shells.terminalBuffer('loc-1'), 'me@box:~$ ');
    assert.equal(shells.terminalBuffer('nope'), null);
    assert.equal(shells.terminalWrite('loc-1', 'x'), true);
    assert.equal(shells.terminalWrite('ssh-1', 'y'), true);
    assert.equal(shells.terminalWrite('nope', 'z'), false);
    assert.deepEqual(localTyped, ['x']);
    assert.deepEqual(sshTyped, ['y']);
    // A local tab is never looked up as an SSH login
    assert.equal(shells.sshTarget('loc-1'), undefined);
    assert.equal(shells.sshTarget('ssh-1')?.address, '10.0.0.5');
    // OS: detected for SSH, this computer's for local, in the same words
    assert.equal(shells.terminalOs('ssh-1'), 'Linux');
    assert.equal(shells.terminalOs('loc-1'), shells.localOs());
    assert.deepEqual(['linux', 'darwin', 'win32'].map((p) => shells.localOs(p)), ['Linux', 'macOS', 'Windows']);
    assert.match(shells.localTypingRefusal('win32'), /Windows/);
    assert.equal(shells.localTypingRefusal('linux'), '');
    assert.equal(shells.localTypingRefusal('darwin'), '');
});

/* ---------- AI tasks in a local tab ---------- */

// The feature doesn't exist on Windows: PowerShell and cmd don't clear a half-typed line (localTypingRefusal).
// That it is refused there is checked below, on every system.
const skip = process.platform === 'win32' && 'AI tasks don’t type into local tabs on Windows';

test('local task: a change needs your yes, and Deny types nothing', { skip }, async () => {
    // A saved server's level never applies to this computer
    taskAccess = { 'h-stg': 'full' };
    replies = ['RUN: touch ~/notes.txt'];
    const r = await runTask('loc-1', 'make a notes file');
    assert.equal(r.ok, true, r.error);
    assert.equal(chosen, 0, 'no first-use question: this computer is always Ask before changes');
    assert.equal(asks.length, 1);
    assert.equal(asks[0].danger, false);
    assert.match(asks[0].message, /local terminal, on this computer/);
    assert.equal(localTyped.length, 0);
    assert.equal(sshTyped.length, 0);
    assert.match(events.find((e) => e.type === 'end').reason, /denied/);
    // The model is told it's the person's own computer and its OS
    assert.match(sent[0].system, /own computer/);
    assert.ok(sent[0].system.includes(shells.localOs()));
    assert.match(sent[0].messages[0].content, /^Computer: This computer\n/);
    // Audited as This computer
    assert.ok(audits.length > 0);
    assert.ok(audits.every((a) => a.host === 'This computer'), JSON.stringify(audits));
    assert.ok(audits.some((a) => a.action === 'ai-agent:command' && a.decision === 'denied'));
});

test('local task: a destructive command asks in red', { skip }, async () => {
    replies = ['RUN: rm -rf ~/old-builds'];
    await runTask('loc-1', 'clean up');
    assert.equal(asks.length, 1);
    assert.equal(asks[0].danger, true);
    assert.match(asks[0].title, /destructive/);
    assert.match(asks[0].detail, /can’t be undone/);
    assert.equal(localTyped.length, 0);
});

test('local task: an approved change and a read-only command run in the local tab; output is redacted', { skip }, async () => {
    localReply = (cmd) => `${cmd}\r\nPGPASSWORD=secretpw\r\nme@box:~$ `;
    replies = ['RUN: df -h', 'RUN: mkdir ~/tmp-ai', 'DONE: all good'];
    answer = true;
    await runTask('loc-1', 'check disk then make a folder');
    assert.equal(events.find((e) => e.type === 'done')?.text, 'all good', JSON.stringify(events));
    assert.deepEqual(localTyped, ['\u0005\u0015df -h\r', '\u0005\u0015mkdir ~/tmp-ai\r']);
    assert.equal(asks.length, 1, 'only the change asked');
    assert.match(asks[0].detail, /mkdir/);
    const shown = events.filter((e) => e.type === 'output').map((e) => e.text).join('\n');
    assert.doesNotMatch(shown, /secretpw/);
    assert.doesNotMatch(JSON.stringify(sent), /secretpw/, 'no secret went to the model');
});

test('local task: refused on Windows, and in a closed tab', async () => {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
        const r = await handlers['ai-agent-start']({ sender }, { sessionId: 'loc-1', goal: 'x' });
        assert.equal(r.ok, false);
        assert.match(r.error, /Windows/);
    } finally {
        Object.defineProperty(process, 'platform', { value: real });
    }
    localTabs = [];
    const r = await handlers['ai-agent-start']({ sender }, { sessionId: 'loc-1', goal: 'x' });
    assert.equal(r.ok, false);
    assert.match(r.error, /isn’t open/);
    assert.equal(localTyped.length, 0);
});
