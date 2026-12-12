// Fails the build on a broken internal link: every /docs/ href, src and poster in dist/,
// anchors included, plus any root-relative link that forgot the /docs base.
import fs from 'fs'; import path from 'path';
const dist = process.argv[2]; let bad = 0, n = 0;
const files = []; (function walk(d){ for (const f of fs.readdirSync(d)) { const p = path.join(d,f); fs.statSync(p).isDirectory() ? walk(p) : p.endsWith('.html') && files.push(p); } })(dist);
const ids = (file) => new Set([...fs.readFileSync(file,'utf8').matchAll(/\sid="([^"]+)"/g)].map(m=>m[1]));
for (const f of files) {
  const html = fs.readFileSync(f,'utf8');
  for (const m of html.matchAll(/(?:href|src|poster)="(\/docs\/[^"#?]*)(#[^"]*)?"/g)) {
    n++; let p = path.join(dist, decodeURI(m[1]).replace(/^\/docs\/?/, ''));
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p,'index.html');
    if (!fs.existsSync(p)) { bad++; console.log('MISSING', path.relative(dist,f), m[1]); continue; }
    if (m[2] && m[2].length > 1 && p.endsWith('.html') && !ids(p).has(decodeURIComponent(m[2].slice(1)))) { bad++; console.log('ANCHOR', path.relative(dist,f), m[1]+m[2]); }
  }
  for (const m of html.matchAll(/href="(\/(?!docs)[^"\/][^"]*)"/g)) { bad++; console.log('NO-BASE', path.relative(dist,f), m[1]); }
}
console.log(`${n} links checked, ${bad} problems`); process.exit(bad ? 1 : 0);
