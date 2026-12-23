import test from 'node:test';
import assert from 'node:assert/strict';
import { decideSave, stamp, type OnServer } from '../services/saveDecision';

/* Every combination of what can be known about the file on the server when "Edit remote" has a save to send. */

const A = stamp(10, 1000), OTHER_SIZE = stamp(11, 1000), OTHER_TIME = stamp(10, 2000);
const NO_TIME = stamp(10, undefined), NAN_TIME = stamp(10, NaN), ZERO_TIME = stamp(10, 0), NO_SIZE = stamp(undefined, 1000), NOTHING = stamp(undefined, undefined);
const NOW: Record<string, OnServer> = { A, OTHER_SIZE, OTHER_TIME, NO_TIME, NAN_TIME, ZERO_TIME, NO_SIZE, NOTHING, gone: 'gone', 'no answer': undefined };

test('a save is sent without a question only if the file on the server is surely the same, or gone', () => {
    let sent = 0;
    for (const [b, before] of Object.entries(NOW)) for (const [n, now] of Object.entries(NOW)) {
        const d = decideSave({ connected: true, sameServer: true, before, now });
        const sure = n === 'gone' || (b === n && ['A', 'OTHER_SIZE', 'OTHER_TIME'].includes(n));
        assert.equal(d, sure ? 'send' : 'ask', `before ${b}, now ${n}`);
        if (sure) sent++;
    }
    assert.equal(sent, 13);
});

test('a yes counts only for the file that was there when it was given', () => {
    for (const [a, to] of Object.entries(NOW)) for (const [n, now] of Object.entries(NOW)) {
        const d = decideSave({ connected: true, sameServer: true, before: stamp(1, 1), now, agreed: { to } });
        assert.equal(d, a === n || n === 'gone' ? 'send' : 'ask', `agreed to ${a}, now ${n}`);
    }
});

test('without a connection, or on another server, a save is refused whatever else is known', () => {
    for (const before of Object.values(NOW)) for (const now of Object.values(NOW)) for (const agreed of [undefined, { to: now }]) {
        for (const [connected, sameServer, why] of [[false, false, /no connection/], [false, true, /no connection/], [true, false, /another server/]] as const) {
            const d = decideSave({ connected, sameServer, before, now, agreed });
            assert.ok(typeof d === 'object');
            assert.match(d.refuse, /^Your save was not uploaded/);
            assert.match(d.refuse, why);
        }
    }
});

test('compared contents decide, whatever size and time say; a file that could not be read is a question', () => {
    for (const before of Object.values(NOW)) for (const now of Object.values(NOW)) {
        const d = (content: string | null) => decideSave({ connected: true, sameServer: true, before, now, content, known: ['opened', undefined], last: {}, seen: {} });
        assert.equal(d('opened'), 'send');
        for (const content of ['other', null]) assert.equal(d(content), now === 'gone' ? 'send' : 'ask');
    }
});

test('without a comparison, a save by another tab is a question, also after a yes given before it', () => {
    const one = {}, two = {}, base = { connected: true, sameServer: true, before: A, now: A };
    assert.equal(decideSave({ ...base, last: one, seen: one }), 'send');
    assert.equal(decideSave({ ...base, last: two, seen: one }), 'ask');
    assert.equal(decideSave({ ...base, last: two, seen: one, agreed: { to: A, last: two } }), 'send');
    assert.equal(decideSave({ ...base, last: two, seen: one, agreed: { to: A, last: one } }), 'ask');
    assert.equal(decideSave({ ...base, content: 'b', known: ['a'], agreed: { to: A, content: 'a' } }), 'ask');
});
