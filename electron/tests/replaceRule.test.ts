import test from 'node:test';
import assert from 'node:assert/strict';
import { judge, type Attrs, type Decision, type Seen } from '../services/replaceRule';

/* The rule itself, for every combination of what a server may leave out or get wrong. */

const REGULAR = 0o100000, FOLDER = 0o040000, LINK = 0o120000, PIPE = 0o010000, NONSENSE = 0o030000;
const PRESENT = { uid: 1, gid: 1, mtime: 5 };

const TYPES: [string, number | undefined][] = [['regular', REGULAR], ['missing', 0], ['folder', FOLDER], ['link', LINK], ['pipe', PIPE], ['nonsense', NONSENSE]];
const BITS: [string, number | undefined][] = [['600', 0o600], ['755', 0o755], ['none', 0], ['no mode at all', undefined]];
const SIZES: [string, number | undefined][] = [['10', 10], ['0', 0], ['missing', undefined], ['negative', -1], ['not a number', NaN]];
/** How the name relates to the file: itself, a link, called a file although it leads elsewhere, or not told. */
const WHERE = ['itself', 'link', 'link, target not told', 'link to nothing', 'called a file but leads elsewhere', 'place not told'] as const;

function seen(where: (typeof WHERE)[number], file: Attrs): Seen {
    const link: Attrs = { mode: LINK | 0o777, size: 4, ...PRESENT };
    switch (where) {
        case 'itself': return { entry: file, file, real: '/a', leads: false };
        case 'link': return { entry: link, file, real: '/b', leads: true };
        case 'link, target not told': return { entry: link, file, real: undefined, leads: true };
        case 'link to nothing': return { entry: link, file: null, real: '/b', leads: true };
        case 'called a file but leads elsewhere': return { entry: file, file, real: '/b', leads: true };
        case 'place not told': return { entry: file, file, real: undefined, leads: false };
    }
}

test('judge: "replace" only when type, size, permissions and place are all there and fit; folders are always refused', () => {
    let replaced = 0, rows = 0;
    for (const where of WHERE) for (const [type, t] of TYPES) for (const [bits, b] of BITS) for (const [size, sz] of SIZES) {
        const mode = b === undefined ? undefined : t! | b;
        const now = seen(where, { mode, size: sz, ...PRESENT });
        const got = judge(now), row = `${where}, type ${type}, permissions ${bits}, size ${size}: ${got}`;
        rows++;
        const typed = b !== undefined && t !== 0;
        let want: Decision;
        if (where === 'link to nothing' || (typed && t !== REGULAR)) want = 'refuse';
        else if ((where === 'itself' || where === 'link') && typed && b && sz !== undefined && sz >= 0) want = 'replace';
        else want = 'ask';
        assert.equal(got, want, row);
        if (got === 'replace') replaced++;
        // The same look twice changes nothing; any single difference ends it
        assert.equal(judge(now, structuredClone(now)), want, row);
        if (now.file) for (const f of ['mode', 'size', 'mtime', 'uid', 'gid'] as const) for (const v of [undefined, 7]) {
            if (Object.is(now.file[f], v)) continue;
            const before = structuredClone(now);
            before.file![f] = v;
            assert.equal(judge(now, before), 'refuse', `${row}, before: ${f} ${v}`);
        }
        assert.equal(judge(now, { ...now, real: '/c' }), 'refuse');
        assert.equal(judge(now, { ...now, leads: !now.leads }), 'refuse');
        assert.equal(judge(now, { entry: null, file: null, real: '/a', leads: false }), 'refuse', `${row}, before: nothing there`);
        assert.equal(judge({ entry: null, file: null, real: '/a', leads: false }, now), 'refuse', `${row}, now: gone`);
    }
    assert.equal(rows, 6 * 6 * 4 * 5);
    assert.equal(replaced, 2 * 2 * 2); // itself or a link, 600 or 755, 10 or 0 bytes
});

test('judge: a free name is new, and stays new only while it is free', () => {
    const none: Seen = { entry: null, file: null, real: '/a', leads: false };
    assert.equal(judge(none), 'new');
    assert.equal(judge(none, none), 'new');
});
