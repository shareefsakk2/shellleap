import test from 'node:test';
import assert from 'node:assert/strict';
import { isNewer, parseVersion, pickAsset, readRelease } from '../services/updateCheck';

const assets = ['shell-leap_1.1.0_amd64.deb', 'ShellLeap-1.1.0-arm64.dmg', 'ShellLeap-1.1.0.AppImage', 'ShellLeap-Setup-1.1.0.exe'];
const release = (over: any = {}) => ({
    tag_name: 'v1.1.0',
    html_url: 'https://github.com/shareefsakk2/shellleap/releases/tag/v1.1.0',
    draft: false,
    prerelease: false,
    assets: assets.map((name) => ({ name, browser_download_url: `https://github.com/shareefsakk2/shellleap/releases/download/v1.1.0/${name}` })),
    ...over,
});

test('versions compare by number, not text', () => {
    assert.ok(isNewer('1.10.0', '1.9.9'));
    assert.ok(isNewer('v2.0.0', '1.99.99'));
    assert.ok(!isNewer('1.0.2', '1.0.2'));
    assert.ok(!isNewer('1.0.1', '1.0.2'));
    assert.ok(!isNewer('1.1.0-beta.1', '1.0.0'), 'pre-releases are not offered');
    assert.ok(!isNewer('garbage', '1.0.0'));
    assert.equal(parseVersion('1.2'), null);
});

test('the installer offered fits this computer, or none is', () => {
    assert.equal(pickAsset(assets, 'linux', 'x64', false), 'shell-leap_1.1.0_amd64.deb');
    assert.equal(pickAsset(assets, 'linux', 'x64', true), 'ShellLeap-1.1.0.AppImage');
    assert.equal(pickAsset(assets, 'linux', 'arm64', false), undefined);
    assert.equal(pickAsset(assets, 'win32', 'x64', false), 'ShellLeap-Setup-1.1.0.exe');
    assert.equal(pickAsset(assets, 'darwin', 'arm64', false), 'ShellLeap-1.1.0-arm64.dmg');
    assert.equal(pickAsset(assets, 'darwin', 'x64', false), undefined, 'no Intel build: offer the release page');
});

test('only well-formed GitHub releases of this repo are read', () => {
    const r = readRelease(release(), 'linux', 'x64', false);
    assert.deepEqual(r, {
        version: '1.1.0',
        pageUrl: 'https://github.com/shareefsakk2/shellleap/releases/tag/v1.1.0',
        downloadUrl: 'https://github.com/shareefsakk2/shellleap/releases/download/v1.1.0/shell-leap_1.1.0_amd64.deb',
        fileName: 'shell-leap_1.1.0_amd64.deb',
    });
    assert.equal(readRelease(release({ draft: true })), null);
    assert.equal(readRelease(release({ prerelease: true })), null);
    assert.equal(readRelease(release({ tag_name: 'nightly' })), null);
    assert.equal(readRelease(release({ html_url: 'https://evil.example/releases/tag/v1.1.0' })), null);
    assert.equal(readRelease(release({ html_url: 'https://github.com/someone/else/releases/tag/v1.1.0' })), null);
    // A download link pointing elsewhere is dropped; the release page is still offered
    const odd = readRelease(release({ assets: [{ name: 'shell-leap_1.1.0_amd64.deb', browser_download_url: 'https://evil.example/x.deb' }] }), 'linux', 'x64', false);
    assert.equal(odd?.downloadUrl, undefined);
    assert.equal(odd?.pageUrl, 'https://github.com/shareefsakk2/shellleap/releases/tag/v1.1.0');
    assert.equal(readRelease(null), null);
});

test('latest.json written by the release workflow reads like the API answer', async () => {
    const { execFileSync } = await import('node:child_process');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'latest-json-'));
    for (const name of [...assets.map((n) => n.replace(/1\.1\.0/g, '1.2.0')), 'notes.txt']) fs.writeFileSync(path.join(dir, name), '');
    const root = path.resolve(__dirname, '../../..');
    execFileSync(process.execPath, [path.join(root, 'scripts/write-latest-json.mjs'), 'v1.2.0', dir]);
    const body = JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'));
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(body.assets.length, 4, 'installers only');
    const r = readRelease(body, 'darwin', 'arm64', false);
    assert.deepEqual(r, {
        version: '1.2.0',
        pageUrl: 'https://github.com/shareefsakk2/shellleap/releases/tag/v1.2.0',
        downloadUrl: 'https://github.com/shareefsakk2/shellleap/releases/download/v1.2.0/ShellLeap-1.2.0-arm64.dmg',
        fileName: 'ShellLeap-1.2.0-arm64.dmg',
    });
});
