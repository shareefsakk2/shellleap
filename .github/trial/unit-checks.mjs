// Runs the unit tests and keeps one result: how many passed, and a list with the name and the
// first line of the error of every test that didn't.
// Tests the source code of this commit, not the package.
//
// Not `npm test`: on Windows, npm hands the quotes in that line to the tests as part of the name.
import { spawnSync } from 'node:child_process';
import { record } from './results.mjs';

const run = (args, ms) => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', maxBuffer: 1 << 28 });

const built = run(['node_modules/typescript/bin/tsc', '-p', 'electron/tsconfig.test.json'], 180_000);
if (built.status !== 0) {
    record('unit-tests', 'NOT RUN', `the tests could not be compiled: ${built.error?.message ?? ''} ${(built.stdout ?? '').slice(0, 600)}`);
} else {
    const r = run(['--test', '--test-reporter=tap', '--test-timeout=1200000', 'dist-test/electron/tests/*.test.js'], 1_440_000);
    const text = r.stdout ?? '';
    console.log(text.slice(-200_000));
    const count = (name) => Number(new RegExp(`^# ${name} (\\d+)`, 'm').exec(text)?.[1] ?? NaN);
    const [tests, pass, fail, cancelled, skipped] = ['tests', 'pass', 'fail', 'cancelled', 'skipped'].map(count);
    // Each name with the first words of its error, because the log needs a login
    const names = [...text.matchAll(/^ *not ok \d+ - (.*)$/gm)].map((m, i) => {
        const block = text.slice(m.index, m.index + 3_000).split(/^ *\.\.\.$/m)[0];
        const error = /^ *error: (?:[|>][-+]?\s*\n)?\s*(.*)$/m.exec(block)?.[1] ?? '';
        return `${i + 1}. ${m[1].slice(0, 200)} [${error.slice(0, 200) || 'no error text'}]`;
    });
    // Edit remote, a server that stops answering during a save: these must have run, not been skipped
    const hung = [...text.matchAll(/^ *ok \d+ - (a save that hangs in one tab|a save that stands still after Disconnect|a slow save after Disconnect that still moves)(?!.*# SKIP)/gm)].length;
    const counts = `${pass} of ${tests} passed, ${skipped} skipped, hung-save tests ${hung} of 4, on Node ${process.version}`;
    if (r.error || Number.isNaN(tests)) record('unit-tests', 'FAIL', `the tests did not finish (${r.error?.code ?? `ended with ${r.status ?? r.signal}`}). Failed before that: ${names.length}`, names);
    else if (!tests) record('unit-tests', 'NOT RUN', 'no tests were found');
    else if (r.status !== 0 || fail || cancelled || hung !== 4) record('unit-tests', 'FAIL', `${counts}. Did not pass: ${names.length}, each named in the notes LIST`, names);
    else record('unit-tests', 'PASS', counts);
}
