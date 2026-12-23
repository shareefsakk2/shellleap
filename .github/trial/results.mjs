// The checks each system must report, and where their results are kept.
//
//   node .github/trial/results.mjs <windows | mac> <app | unit>
//
// shows one note per expected check on the run page. A check without a result is shown as
// NOT RUN. Ends with 1 unless every one of them is a PASS.
// A result with a long list, such as the names of all failed tests, gets more notes after it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXPECTED = {
    windows: { app: ['dictionary', 'download-complete', 'download-cancel', 'download-drop', 'file-in-use', 'read-only', 'path-letters'], unit: ['unit-tests'] },
    mac: { app: ['dictionary', 'download-complete', 'download-cancel', 'download-drop', 'permissions'], unit: ['unit-tests'] },
};
const FOLDER = path.resolve(process.env.TRIAL_RESULTS || 'trial-results');

/** Safe for anyone to read: no key, no long random text, no name of the account in a path. */
export const safe = (text) => String(text)
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '')
    .replace(/-----BEGIN[\s\S]*?(-----END[^-]*-----|$)/g, '[removed]')
    .replaceAll(os.homedir().length > 3 ? os.homedir() : '\0', '~')
    .replace(/([A-Za-z]:)?([\\/]+)(Users|home)[\\/]+[^\\/\s:'"]+/gi, '~')
    .replace(/\b(gh[a-z]_|github_pat_|npm_|sk-)[A-Za-z0-9_-]{10,}/g, '[removed]')
    .replace(/[A-Za-z0-9+/=]{60,}/g, '[removed]');
/** The same on one line. */
const clean = (text) => safe(text).replace(/\s+/g, ' ').trim().slice(0, 3500);

const SIZE = 3500; // GitHub's notes were cut at 4,000 characters
const LEVELS = ['error', 'warning', 'notice'];
/** Puts lines into as many notes as they need. GitHub shows 10 of each level per step: `used` of the first are taken. */
export function notes(title, lines, used = 0) {
    const pages = [''];
    for (const l of lines) {
        const line = safe(l).slice(0, SIZE);
        if (pages.at(-1).length + line.length + 1 > SIZE) pages.push('');
        pages[pages.length - 1] += `${line}\n`;
    }
    const room = LEVELS.length * 10 - used;
    if (pages.length > room) pages.splice(room - 1, Infinity, `${pages.length - room + 1} more notes don't fit here. The rest is in the log.`);
    return pages.map((p, i) => `::${LEVELS[Math.floor((i + used) / 10)]} title=${title} (${i + 1} of ${pages.length})::${p.trimEnd().replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
}

/** result: PASS, FAIL or NOT RUN. `list` is shown in full, in notes of its own. */
export function record(id, result, reason, list = []) {
    fs.mkdirSync(FOLDER, { recursive: true });
    fs.writeFileSync(path.join(FOLDER, `${id}.json`), JSON.stringify({ result, reason: clean(reason), list: list.map(clean) }));
    console.log(`${result.padEnd(7)} ${id}: ${clean(reason)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [system, part] = process.argv.slice(2);
    let good = true;
    for (const id of EXPECTED[system][part]) {
        let r;
        try { r = JSON.parse(fs.readFileSync(path.join(FOLDER, `${id}.json`), 'utf8')); } catch { /* handled below */ }
        if (!r || !['PASS', 'FAIL', 'NOT RUN'].includes(r.result)) r = { result: 'NOT RUN', reason: 'the check left no result: it did not start, or was stopped before this point' };
        if (r.result !== 'PASS') good = false;
        const level = { PASS: 'notice', FAIL: 'error', 'NOT RUN': 'warning' }[r.result];
        console.log(`::${level} title=CHECK ${system} ${id}::${r.result}: ${clean(r.reason).replace(/%/g, '%25')}`);
        if (r.list?.length) for (const n of notes(`LIST ${system} ${id}`, r.list, 1)) console.log(n);
    }
    process.exit(good ? 0 : 1);
}
