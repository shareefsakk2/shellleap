// Writes latest.json for a release: the version, its page and its installers.
// The app's update check reads this file from the latest release. GitHub counts
// downloads of release files, so its count shows roughly how many copies check
// for updates; the request carries no identifier and no version number.
//
// Usage: node scripts/write-latest-json.mjs <tag> <folder with the installers>
import fs from 'node:fs';
import path from 'node:path';

const [tag, dir] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+$/.test(tag || '') || !dir) {
    console.error('usage: write-latest-json.mjs v1.2.3 <folder>');
    process.exit(1);
}

const releases = 'https://github.com/shareefsakk2/shellleap/releases';
const names = fs.readdirSync(dir)
    .filter((n) => /\.(deb|AppImage|dmg|exe)$/.test(n))
    .sort();
if (!names.length) {
    console.error(`no installers in ${dir}`);
    process.exit(1);
}

const body = {
    tag_name: tag,
    html_url: `${releases}/tag/${tag}`,
    assets: names.map((name) => ({ name, browser_download_url: `${releases}/download/${tag}/${encodeURIComponent(name)}` })),
};
fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(body, null, 2) + '\n');
console.log(`latest.json: ${tag}, ${names.length} installers`);
