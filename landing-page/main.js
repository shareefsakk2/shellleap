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

  if (release.tag_name) {
    const version = release.tag_name.replace(/^v/, '')
    document.querySelectorAll('[data-version]').forEach((el) => { el.textContent = version })
    if (release.html_url) document.querySelectorAll('[data-notes]').forEach((a) => { a.href = release.html_url })
  }

  const platform = detectPlatform()
  if (platform && urls[platform]) {
    for (const id of ['primary-download', 'download-primary']) {
      const button = document.getElementById(id)
      if (!button) continue
      button.href = urls[platform]
      button.textContent = labels[platform]
    }
  }
}

useLatestRelease()

// Recordings: no autoplay attribute, so nothing downloads until a loop scrolls into view.
// Reduced motion: the poster stays and the pause button stays hidden.
function setUpClips() {
  const clips = document.querySelectorAll('.clip')
  if (!clips.length) return

  // Phones get a tighter crop of each recording; match the poster and box size to it
  // so nothing jumps when playback starts (or never starts, under reduced motion).
  if (window.matchMedia('(max-width: 640px)').matches) {
    clips.forEach((figure) => {
      const video = figure.querySelector('video')
      if (!video || !video.dataset.phonePoster) return
      const [w, h] = (video.dataset.phoneSize || '').split(' ')
      if (w && h) {
        video.width = Number(w)
        video.height = Number(h)
      }
      video.poster = video.dataset.phonePoster
    })
  }
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (reduce.matches || !('IntersectionObserver' in window)) return

  const state = new Map()
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const clip = state.get(entry.target)
        if (!clip) continue
        clip.visible = entry.isIntersecting
        sync(clip)
      }
    },
    { threshold: 0.35 },
  )

  function sync(clip) {
    const { video } = clip
    if (clip.visible && !clip.paused && !reduce.matches) {
      video.play().catch(() => {})
    } else if (!video.paused) {
      video.pause()
    }
  }

  function label(clip) {
    clip.button.textContent = clip.paused ? 'Play' : 'Pause'
  }

  clips.forEach((figure) => {
    const video = figure.querySelector('video')
    const button = figure.querySelector('.clip-toggle')
    if (!video || !button) return
    const clip = { video, button, visible: false, paused: false }
    state.set(video, clip)
    button.hidden = false
    label(clip)
    button.addEventListener('click', () => {
      clip.paused = !clip.paused
      label(clip)
      sync(clip)
    })
    observer.observe(video)
  })

  reduce.addEventListener?.('change', () => {
    for (const clip of state.values()) {
      if (reduce.matches) {
        clip.video.pause()
        clip.button.hidden = true
      } else {
        clip.button.hidden = false
        sync(clip)
      }
    }
  })
}

setUpClips()
