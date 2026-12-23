import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { ignoresStop, turn } from '../services/agents/oldServers';

/* Which process on an old server ShellLeap may end, for lists of processes that "ps" could give there. */

/** A server that answers the list with these texts in turn, and the check before the kill with `check`. */
function server(lists: string[], check = '') {
    const sent: string[] = [];
    const exec = (cmd: string, cb: any) => {
        sent.push(cmd);
        const ch: any = new EventEmitter();
        ch.stderr = new EventEmitter();
        ch.close = () => {};
        cb(undefined, ch);
        setImmediate(() => {
            ch.emit('data', Buffer.from((/kill/.test(cmd) ? check : lists.shift()) ?? ''));
            ch.emit('close', 0);
        });
    };
    return { sent, client: { exec } as any };
}
/** Starts one command per entry (true: it has ended by the time of the list), and stops the last one. */
async function stopLast(lists: string[], ended = lists.map(() => false), check = '') {
    const s = server([...lists], check);
    let t!: Awaited<ReturnType<typeof turn>>;
    for (const e of ended) {
        t = await turn(s.client);
        t.started(() => e);
    }
    const left = await t.kill();
    return { left, killed: s.sent.filter((c) => /kill/.test(c)).map((c) => Number(/kill -9 -(\d+)/.exec(c)![1])), lists: s.sent.filter((c) => /comm=/.test(c)).length };
}
const HEAD = '900\n900 50 900 sh\n50 40 50 sshd\n';

test('the one new process under this connection is the command', async () => {
    assert.deepEqual((await stopLast([HEAD + '901 50 901 sleep\n902 901 901 cat\n77 41 77 other\n'])).killed, [901]);
    assert.deepEqual((await stopLast([HEAD + '901 50 901 a\n902 50 902 b\n'])).killed, [], 'two new ones: no guess');
    assert.equal(ignoresStop({ _remoteVer: 'OpenSSH_7.8p1' } as any), true);
    assert.equal(ignoresStop({ _remoteVer: 'OpenSSH_7.9' } as any), false);
    assert.equal(ignoresStop({} as any), false);
});

test('a login that lands inside a container: never process 1, nor another session there', async () => {
    assert.deepEqual((await stopLast(['20\n1 0 1 init\n20 0 20 sh\n'])).killed, []);
    assert.deepEqual((await stopLast(['20\n1 0 1 init\n20 0 20 sh\n', '22\n1 0 1 init\n30 0 30 vim\n22 0 22 sh\n'])).killed, []);
    assert.deepEqual((await stopLast(['20\n20 5 20 sh\n5 1 5 agentd\n21 5 21 sleep\n'])).killed, [], 'the parent is not sshd');
});

test('a command that was missed, or has ended, never makes another one its target', async () => {
    // The first list has no trace of the first command; the second shows one new process, which may be the first
    assert.deepEqual((await stopLast([HEAD, HEAD + '901 50 901 sleep\n'])).killed, []);
    // Two were missed and only one has shown up since: the third may still not be the new one
    assert.deepEqual((await stopLast([HEAD, HEAD + '901 50 901 a\n', HEAD + '901 50 901 a\n902 50 902 b\n'])).killed, []);
    // Once all of them have been seen, the next one is certain again
    assert.deepEqual((await stopLast([HEAD, HEAD + '901 50 901 a\n902 50 902 b\n', HEAD + '901 50 901 a\n902 50 902 b\n903 50 903 c\n'])).killed, [903]);
    assert.deepEqual((await stopLast([HEAD, HEAD + '901 50 901 sleep\n'], [true, false])).killed, [901], 'the first had simply ended');
    assert.deepEqual((await stopLast([HEAD + '901 50 901 sleep\n'], [true])).killed, [], 'the server said it ended');
});

test('a list that fails is not asked for again on that connection', async () => {
    const r = await stopLast(['', HEAD + '901 50 901 sleep\n', HEAD + '902 50 902 sleep\n']);
    assert.deepEqual(r.killed, []);
    assert.equal(r.lists, 1);
});

test('parts of a command that can’t be ended are reported', async () => {
    const list = [HEAD + '901 50 901 bash\n'];
    const rows = (...more: string[]) => `1000\n50 40 50 0\n901 50 901 1000\n902 901 901 1000\n${more.join('\n')}\n`;
    assert.equal((await stopLast(list, [false], rows('77 1 77 0'))).left, false, 'only its own');
    assert.equal((await stopLast(list, [false], rows('903 902 901 0'))).left, true, 'sudo: another user');
    assert.equal((await stopLast(list, [false], rows('903 902 903 1000'))).left, true, 'setsid: another group');
    assert.equal((await stopLast(list, [false], '0\n901 50 901 0\n902 901 901 33\n')).left, false, 'root can end them all');
});
