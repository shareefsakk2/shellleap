// The checks each system must report, and where their results are kept.
//
//   node .github/trial/results.mjs <windows | mac> <app | unit>
//
// shows one note per expected check on the run page. A check without a result is shown as
// NOT RUN. Ends with 1 unless every one of them is a PASS.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXPECTED = {
    windows: { app: ['dictionary', 'download-complete', 'download-cancel', 'download-drop', 'file-in-use', 'read-only', 'path-letters'], unit: ['unit-tests'] },
    mac: { app: ['dictionary', 'download-complete', 'download-cancel', 'download-drop', 'permissions'], unit: ['unit-tests'] },
};
const FOLDER = path.resolve(process.env.TRIAL_RESULTS || 'trial-results');

/** One line that is safe for anyone to read: no key, no long random text. */
const clean = (text) => String(text)
    .replace(/-----BEGIN[\s\S]*?(-----END[^-]*-----|$)/g, '[removed]')
    .replace(/[A-Za-z0-9+/=]{60,}/g, '[removed]')
    .replace(/\s+/g, ' ').trim().slice(0, 4000);

/** result: PASS, FAIL or NOT RUN */
export function record(id, result, reason) {
    fs.mkdirSync(FOLDER, { recursive: true });
    fs.writeFileSync(path.join(FOLDER, `${id}.json`), JSON.stringify({ result, reason: clean(reason) }));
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
    }
    process.exit(good ? 0 : 1);
}
