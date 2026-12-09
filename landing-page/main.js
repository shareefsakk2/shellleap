import './style.css'

// Every download link already points at the latest release page, so the page works
// without this script. When GitHub answers, swap in the direct file links.

const API = 'https://api.github.com/repos/shareefsakk2/shellleap/releases/latest'

const matchers = {
  deb: (n) => n.endsWith('.deb'),
  appimage: (n) => n.endsWith('.AppImage'),
  exe: (n) => /^ShellLeap-Setup-.*\.exe$/.test(n),
  dmg: (n) => n.endsWith('.dmg'),
}

const labels = {
  deb: 'Download for Linux (.deb)',
  exe: 'Download for Windows',
  dmg: 'Download for macOS (Apple silicon)',
}

function detectPlatform() {
  const ua = navigator.userAgent
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || ''
  if (/android|iphone|ipad/i.test(ua)) return null
  if (/win/i.test(platform) || /windows/i.test(ua)) return 'exe'
  // iPadOS reports itself as a Mac; a touch screen gives it away
  if (/mac/i.test(platform) || /mac os/i.test(ua)) return navigator.maxTouchPoints > 1 ? null : 'dmg'
  if (/linux/i.test(platform) || /linux/i.test(ua)) return 'deb'
  return null
}

async function useLatestRelease() {
  let release
  try {
    const res = await fetch(API, { headers: { Accept: 'application/vnd.github+json' } })
    if (!res.ok) return
    release = await res.json()
  } catch {
    return
  }

  const assets = Array.isArray(release.assets) ? release.assets : []
  const urls = {}
  for (const [key, test] of Object.entries(matchers)) {
    const asset = assets.find((a) => test(a.name))
    if (asset) urls[key] = asset.browser_download_url
  }

  document.querySelectorAll('[data-asset]').forEach((link) => {
    const url = urls[link.dataset.asset]
    if (url) link.href = url
  })

  const line = document.getElementById('release-line')
  if (line && release.tag_name) {
    const date = release.published_at
      ? new Date(release.published_at).toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' })
      : ''
    line.textContent = `Version ${release.tag_name.replace(/^v/, '')}${date ? `, released ${date}` : ''}.`
  }

  const platform = detectPlatform()
  const primary = document.getElementById('primary-download')
  if (primary && platform && urls[platform]) {
    primary.href = urls[platform]
    primary.textContent = labels[platform]
  }
}

useLatestRelease()
