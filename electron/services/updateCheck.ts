/** Version and release-reading rules for the update check. No Electron here, so tests can load it. */

export const RELEASES = 'https://github.com/shareefsakk2/shellleap/releases';

export interface Release {
    version: string;
    /** The release page. */
    pageUrl: string;
    /** The installer for this computer, when the release has one. */
    downloadUrl?: string;
    fileName?: string;
}

/** 1.2.3 (optionally with a leading v). Pre-releases (1.2.3-beta) are not offered. */
export function parseVersion(v: string): [number, number, number] | null {
    const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(String(v).trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(candidate: string, current: string): boolean {
    const a = parseVersion(candidate);
    const b = parseVersion(current.replace(/[-+].*$/, ''));
    if (!a || !b) return false;
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
}

/**
 * A link into this project's releases. Checked on the raw text (URL parsing would fold
 * "/../" and "%2e%2e" away, so a prefix check alone can be walked out of) and then parsed:
 * https only, github.com exactly, no port or login, and the path under releases/tag/ or
 * releases/download/.
 */
export function isReleaseUrl(u: unknown, sub: 'tag/' | 'download/'): u is string {
    if (typeof u !== 'string' || u.length > 2000) return false;
    if (/[\s"'<>\\]/.test(u) || /%2e|%2f|%5c/i.test(u) || /(^|\/)\.\.?(\/|$|[?#])/.test(u)) return false;
    let url: URL;
    try {
        url = new URL(u);
    } catch {
        return false;
    }
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password) return false;
    const prefix = `/shareefsakk2/shellleap/releases/${sub}`;
    return url.pathname.startsWith(prefix) && url.pathname.length > prefix.length && u.startsWith(`${RELEASES}/${sub}`);
}

export function validRelease(r: any): r is Release {
    return !!r && !!parseVersion(r.version) && isReleaseUrl(r.pageUrl, 'tag/')
        && (r.downloadUrl === undefined || isReleaseUrl(r.downloadUrl, 'download/'));
}

/** Which installer fits this copy of the app. */
export function pickAsset(names: string[], platform = process.platform, arch = process.arch, appImage = !!process.env.APPIMAGE): string | undefined {
    const has = (re: RegExp) => names.find((n) => re.test(n));
    // Only a file built for this processor; otherwise the release page is offered
    if (platform === 'linux') {
        if (appImage) return arch === 'x64' ? has(/^(?!.*(arm64|aarch64)).*\.AppImage$/i) : has(new RegExp(`(${arch}|aarch64).*\\.AppImage$`, 'i'));
        return has(arch === 'arm64' ? /_arm64\.deb$/i : arch === 'x64' ? /_amd64\.deb$/i : /^$/);
    }
    if (platform === 'win32') return arch === 'x64' ? has(/Setup.*\.exe$/i) : undefined;
    if (platform === 'darwin') return has(new RegExp(`-${arch}\\.dmg$`, 'i'));
    return undefined;
}

/** Reads GitHub's answer. Anything unexpected is treated as "nothing to offer". */
export function readRelease(body: any, platform = process.platform, arch = process.arch, appImage = !!process.env.APPIMAGE): Release | null {
    if (!body || body.draft || body.prerelease) return null;
    const version = String(body.tag_name || '').replace(/^v/, '');
    if (!parseVersion(version)) return null;
    const pageUrl = String(body.html_url || '');
    if (!isReleaseUrl(pageUrl, 'tag/')) return null;
    const assets: any[] = Array.isArray(body.assets) ? body.assets : [];
    const names = assets.map((a) => String(a?.name || ''));
    const name = pickAsset(names, platform, arch, appImage);
    const asset = name ? assets.find((a) => a?.name === name) : undefined;
    const downloadUrl = asset && isReleaseUrl(asset.browser_download_url, 'download/') ? String(asset.browser_download_url) : undefined;
    return { version, pageUrl, downloadUrl, fileName: downloadUrl ? name : undefined };
}

