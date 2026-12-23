// Shows the last lines of a failed build on the run page, because the log needs a login.
//
//   node .github/trial/build-note.mjs <system> <file with the output of the build>
import fs from 'node:fs';
import { notes, safe } from './results.mjs';

const [system, file] = process.argv.slice(2);
let text = '';
try { text = fs.readFileSync(file, 'utf8'); } catch { /* said below */ }
const lines = safe(text).split('\n').filter((l) => l.trim()).slice(-100);
for (const n of notes(`BUILD FAILED ${system}`, lines.length ? lines : ['No output was kept: it failed before the packages were installed.'])) console.log(n);
