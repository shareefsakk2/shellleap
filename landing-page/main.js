import './style.css'

// The file links in the page are direct links to the version set by scripts/set-version.mjs,
// so they work without this script. When GitHub answers, swap in the newest release.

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

// What to know before the first start, shown under the main button
const install = '/docs/getting-started/install/'
const firstLaunch = {
  deb: ['For Debian, Ubuntu and their relatives, on 64-bit Intel or AMD. On Ubuntu, use this file: the AppImage doesn’t start on 24.04 or later. The AppImage is for other distributions.', 'How to install', `${install}#linux`],
  exe: ['The installer isn’t signed, so Windows may warn you before it runs.', 'What to click', `${install}#first-launch-on-windows`],
  dmg: ['The app isn’t notarized by Apple, so macOS asks you to allow it the first time.', 'What to click', `${install}#first-launch-on-a-mac`],
  phone: ['ShellLeap runs on Linux, Windows and Apple silicon Macs, not on phones or tablets.', 'What to know before you install', install],
}

function isPhoneOrTablet() {
  // iPadOS reports itself as a Mac; a touch screen gives it away
  return /android|iphone|ipad/i.test(navigator.userAgent) || (/mac/i.test(navigator.platform || '') && navigator.maxTouchPoints > 1)
}

function setFirstLaunch() {
  const note = document.getElementById('first-launch')
  const [text, linkText, href] = firstLaunch[isPhoneOrTablet() ? 'phone' : detectPlatform()] || []
  if (!note || !text) return
  const link = document.createElement('a')
  link.href = href
  link.textContent = linkText
  note.replaceChildren(`${text} `, link)
}

function detectPlatform() {
  const ua = navigator.userAgent
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || ''
  if (isPhoneOrTablet()) return null
  if (/win/i.test(platform) || /windows/i.test(ua)) return 'exe'
  if (/mac/i.test(platform) || /mac os/i.test(ua)) return 'dmg'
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

  setMainButtons()
}

// Point the two big buttons at this system's file, taken from the table of files
function setMainButtons() {
  if (isPhoneOrTablet()) {
    const button = document.getElementById('primary-download')
    if (button) button.textContent = 'See files for your computer'
    return
  }
  const platform = detectPlatform()
  const file = platform && document.querySelector(`[data-asset="${platform}"]`)
  if (!file) return
  for (const id of ['primary-download', 'download-primary']) {
    const button = document.getElementById(id)
    if (!button) continue
    button.href = file.href
    button.textContent = labels[platform]
  }
}

setMainButtons()
setFirstLaunch()
useLatestRelease()

// Recordings: no autoplay attribute, so nothing downloads until a loop scrolls into view.
// Reduced motion: the poster stays and the pause button stays hidden.
function setUpClips() {
  const clips = document.querySelectorAll('.clip')
  if (!clips.length) return

  // Phones get a tighter crop of each recording; match the box size to it so nothing
  // jumps when playback starts (or never starts, under reduced motion).
  const phone = window.matchMedia('(max-width: 640px)').matches
  const posterOf = (video) => (phone && video.dataset.phonePoster) || video.dataset.poster
  clips.forEach((figure) => {
    const video = figure.querySelector('video')
    if (!video || !phone || !video.dataset.phonePoster) return
    const [w, h] = (video.dataset.phoneSize || '').split(' ')
    if (w && h) {
      video.width = Number(w)
      video.height = Number(h)
    }
  })

  // Posters load only as a clip comes near the screen, and only the one this screen
  // size shows, so they don't compete with the top of the page.
  const showPoster = (video) => {
    const src = posterOf(video)
    if (src && video.getAttribute('poster') !== src) video.poster = src
  }
  if ('IntersectionObserver' in window) {
    const near = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          showPoster(entry.target)
          near.unobserve(entry.target)
        }
      },
      { rootMargin: '800px 0px' },
    )
    clips.forEach((figure) => {
      const video = figure.querySelector('video')
      if (video) near.observe(video)
    })
  } else {
    clips.forEach((figure) => {
      const video = figure.querySelector('video')
      if (video) showPoster(video)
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
