// Keeps version numbers and download file names in step with a release.
//
//   node scripts/set-version.mjs notes 1.2.6   before the release: RELEASE_NOTES.md
//   node scripts/set-version.mjs site 1.2.6    after the files are on GitHub: home page and docs
//   node scripts/set-version.mjs check 1.2.6   changes nothing; fails if anything is behind
//
// The home page asks GitHub for the newest files when it opens. The links written
// here are what visitors get when GitHub does not answer.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const [mode, version] = process.argv.slice(2);
if (!['notes', 'site', 'check'].includes(mode) || !/^\d+\.\d+\.\d+$/.test(version || '')) {
    console.error('usage: set-version.mjs notes|site|check 1.2.3');
    process.exit(1);
}

const files = {
    notes: ['RELEASE_NOTES.md'],
    site: [
        'landing-page/index.html',
        'docs/src/content/docs/getting-started/install.md',
        'docs/src/content/docs/guides/linux-ssh-client.md',
    ],
};
files.check = [...files.notes, ...files.site];

// Only file names, release links and marked version labels. Sentences about older
// versions ("Version 1.2.5 and earlier...") are left alone.
const v = '\\d+\\.\\d+\\.\\d+';
const patterns = [
    [`shell-leap_${v}_amd64\\.deb`, `shell-leap_${version}_amd64.deb`],
    [`ShellLeap-${v}\\.AppImage`, `ShellLeap-${version}.AppImage`],
    [`ShellLeap-${v}-arm64\\.dmg`, `ShellLeap-${version}-arm64.dmg`],
    [`ShellLeap-Setup-${v}\\.exe`, `ShellLeap-Setup-${version}.exe`],
    [`releases/download/v${v}/`, `releases/download/v${version}/`],
    [`releases/tag/v${v}`, `releases/tag/v${version}`],
    [`data-version>${v}<`, `data-version>${version}<`],
    [`^# ShellLeap ${v}$`, `# ShellLeap ${version}`],
];

let behind = 0;
for (const name of files[mode]) {
    const file = path.join(root, name);
    const before = fs.readFileSync(file, 'utf8');
    let after = before;
    for (const [from, to] of patterns) after = after.replace(new RegExp(from, 'gm'), to);
    if (after === before) {
        console.log(`ok       ${name}`);
    } else if (mode === 'check') {
        behind++;
        console.log(`BEHIND   ${name}`);
    } else {
        fs.writeFileSync(file, after);
        console.log(`updated  ${name}`);
    }
}

if (behind) process.exit(1);
