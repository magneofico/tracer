/*
 * Tracer's mascot: a glassy cloud whose eyes follow the pointer. It blinks, squishes when
 * clicked, and its weather tells you how the last response went:
 *   idle    clear sky, waiting
 *   loading eyes scanning while the request is in flight
 *   ok      sunny (2xx / 3xx)
 *   warn    sunset, one eyebrow raised (4xx: check the request)
 *   error   night, sleepy (5xx or the request never got an answer)
 */
const NS = 'http://www.w3.org/2000/svg'

export const MOODS = {
  idle: { bg: ['#47a9ff', '#a9d2ff'], cloud: ['#ffffff', '#d4e9ff'], lid: '#e3f0ff', shadow: '#1b5fc4', glow: 'rgba(71, 160, 255, .5)' },
  loading: { bg: ['#47a9ff', '#a9d2ff'], cloud: ['#ffffff', '#d4e9ff'], lid: '#e3f0ff', shadow: '#1b5fc4', glow: 'rgba(71, 160, 255, .5)' },
  ok: { bg: ['#ffe46b', '#b9efc9'], cloud: ['#ffffff', '#fff3c4'], lid: '#fff8dc', shadow: '#b7791f', glow: 'rgba(250, 204, 60, .55)' },
  warn: { bg: ['#ffb27a', '#ff92b8'], cloud: ['#ffffff', '#ffe1d3'], lid: '#ffece4', shadow: '#c2416b', glow: 'rgba(255, 130, 150, .5)' },
  error: { bg: ['#1d3f91', '#0b1631'], cloud: ['#eef2ff', '#8a9bd0'], lid: '#c9d3f2', shadow: '#020617', glow: 'rgba(60, 90, 200, .5)' },
}

const EYES = [44, 78] // x of each eye, in the 120 x 120 viewBox
const EYE_Y = 86

function eye(x, id, lid, side) {
  return `
    <g class="m-eye m-eye-${side}" transform="translate(${x} ${EYE_Y})">
      <ellipse cx="0" cy="3" rx="12" ry="12.5" fill="#0b1b3a" opacity=".13"/>
      <g clip-path="url(#${id}-ec)">
        <ellipse rx="11.5" ry="12.5" fill="#fff"/>
        <g class="m-look"><g class="m-scan">
          <circle class="m-pupil" r="6.6" fill="#0b0b10"/>
          <circle cx="-2.3" cy="-2.5" r="1.8" fill="#fff"/>
        </g></g>
        <rect class="m-lid" x="-15" y="-41" width="30" height="28" fill="${lid}"/>
        <rect class="m-cheek" x="-15" y="13" width="30" height="22" rx="11" fill="${lid}"/>
      </g>
      <ellipse rx="11.5" ry="12.5" fill="none" stroke="#0b1b3a" stroke-opacity=".08"/>
    </g>`
}

/** The SVG's inner markup. Colours are attributes so the same markup works as a standalone favicon. */
function markup(id, mood) {
  const m = MOODS[mood] || MOODS.idle
  return `
  <defs>
    <linearGradient id="${id}-bg" x1="0" y1="0" x2="1" y2="1">
      <stop class="m-bg1" offset="0" stop-color="${m.bg[0]}"/><stop class="m-bg2" offset="1" stop-color="${m.bg[1]}"/>
    </linearGradient>
    <linearGradient id="${id}-cl" gradientUnits="userSpaceOnUse" x1="0" y1="40" x2="0" y2="124">
      <stop class="m-cl1" offset="0" stop-color="${m.cloud[0]}"/><stop class="m-cl2" offset="1" stop-color="${m.cloud[1]}"/>
    </linearGradient>
    <radialGradient id="${id}-sun" cx=".42" cy=".4" r=".62">
      <stop offset="0" stop-color="#fffbd1"/><stop offset=".55" stop-color="#ffd84a"/><stop offset="1" stop-color="#ffae1f"/>
    </radialGradient>
    <clipPath id="${id}-tile"><rect width="120" height="120" rx="30"/></clipPath>
    <clipPath id="${id}-ec"><ellipse rx="11.5" ry="12.5"/></clipPath>
    <mask id="${id}-moon"><rect width="120" height="120" fill="#fff"/><circle cx="50" cy="27" r="15" fill="#000"/></mask>
    <filter id="${id}-soft" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="5"/></filter>
    <filter id="${id}-cs" x="-30%" y="-40%" width="160%" height="180%"><feGaussianBlur stdDeviation="6.5"/></filter>
    <filter id="${id}-shine" x="-40%" y="-80%" width="180%" height="260%"><feGaussianBlur stdDeviation="2.6"/></filter>
  </defs>
  <g clip-path="url(#${id}-tile)">
    <rect width="120" height="120" fill="url(#${id}-bg)"/>
    <ellipse cx="96" cy="18" rx="34" ry="20" fill="#fff" opacity=".16" filter="url(#${id}-soft)"/>
    <g class="m-sun" opacity="${mood === 'ok' || mood === 'warn' ? 1 : 0}">
      <circle cx="33" cy="37" r="27" fill="#fff2a1" opacity=".55" filter="url(#${id}-soft)"/>
      <circle cx="33" cy="37" r="18" fill="url(#${id}-sun)"/>
    </g>
    <g class="m-moon" opacity="${mood === 'error' ? 1 : 0}">
      <circle cx="40" cy="34" r="22" fill="#c7d2fe" opacity=".25" filter="url(#${id}-soft)"/>
      <circle cx="40" cy="34" r="16" fill="#eef1ff" mask="url(#${id}-moon)"/>
      <circle class="m-star" cx="86" cy="22" r="1.6" fill="#fff"/>
      <circle class="m-star" cx="104" cy="40" r="1.1" fill="#fff"/>
      <circle class="m-star" cx="70" cy="12" r="1" fill="#fff"/>
    </g>
    <g class="m-body">
      <g class="m-cshadow" fill="${m.shadow}" opacity=".6" filter="url(#${id}-cs)" transform="translate(0 9)">
        <circle cx="28" cy="82" r="24"/>
        <circle cx="61" cy="66" r="31"/>
        <circle cx="97" cy="81" r="23"/>
        <rect x="-10" y="82" width="140" height="50"/>
      </g>
      <g class="m-cloud" fill="url(#${id}-cl)" opacity=".95">
        <circle cx="28" cy="82" r="24"/>
        <circle cx="61" cy="66" r="31"/>
        <circle cx="97" cy="81" r="23"/>
        <rect x="-10" y="82" width="140" height="50"/>
      </g>
      <ellipse cx="50" cy="52" rx="19" ry="7" fill="#fff" opacity=".7" filter="url(#${id}-shine)"/>
      ${EYES.map((x, i) => eye(x, id, m.lid, i ? 'r' : 'l')).join('')}
    </g>
  </g>`
}

/** A standalone SVG string, for the favicon. */
export function mascotSvg(mood = 'idle') {
  return `<svg xmlns="${NS}" viewBox="0 0 120 120">${markup('f', mood)}</svg>`
}

/* ---------------- live mascots ---------------- */
const live = new Set()
let seq = 0
let pointer = null
let lastMove = 0
let frame = 0

function track() {
  frame = 0
  const idle = Date.now() - lastMove > 6000
  for (const m of live) {
    if (!m.el.isConnected) { live.delete(m); continue }
    const r = m.el.getBoundingClientRect()
    if (!r.width) continue
    m.looks.forEach((look, i) => {
      let tx = 0
      let ty = 0
      if (m.mood !== 'loading') {
        let target = pointer
        if (!target || idle) target = m.wander ? { x: r.left + r.width / 2 + m.wander.x * 400, y: r.top + r.height / 2 + m.wander.y * 300 } : null
        if (target) {
          const cx = r.left + (r.width * EYES[i]) / 120
          const cy = r.top + (r.height * EYE_Y) / 120
          const dx = target.x - cx
          const dy = target.y - cy
          const dist = Math.hypot(dx, dy) || 1
          const reach = Math.min(1, dist / (r.width * 2 + 60))
          tx = (dx / dist) * 4.6 * reach
          ty = (dy / dist) * 4.2 * reach
        }
      }
      look.style.transform = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px)`
    })
  }
}
const schedule = () => { if (!frame) frame = requestAnimationFrame(track) }

addEventListener('pointermove', (e) => {
  pointer = { x: e.clientX, y: e.clientY }
  lastMove = Date.now()
  schedule()
}, { passive: true })
addEventListener('scroll', schedule, { passive: true, capture: true })
document.addEventListener('pointerleave', () => { pointer = null; schedule() })

// when the pointer rests, glance around now and then
setInterval(() => {
  if (Date.now() - lastMove < 6000) return
  for (const m of live) m.wander = Math.random() < 0.35 ? null : { x: Math.random() * 2 - 1, y: Math.random() * 1.4 - 0.5 }
  schedule()
}, 2600)

function blink(m, twice = false) {
  m.el.classList.add('blink')
  setTimeout(() => {
    m.el.classList.remove('blink')
    if (twice) setTimeout(() => blink(m), 120)
  }, 130)
}
function blinkLoop(m) {
  setTimeout(() => {
    if (!m.el.isConnected && !live.has(m)) return
    if (m.mood !== 'loading') blink(m, Math.random() < 0.2)
    blinkLoop(m)
  }, 2400 + Math.random() * 3800)
}

/**
 * Create a mascot. Returns { el, set(mood) }.
 * Clicking it makes it squish and blink; pass onClick to add your own behaviour.
 */
export function mascot({ size = 96, mood = 'idle', label = 'Tracer', className = '', onClick } = {}) {
  const id = `tm${++seq}`
  const el = document.createElementNS(NS, 'svg')
  el.setAttribute('viewBox', '0 0 120 120')
  el.setAttribute('width', size)
  el.setAttribute('height', size)
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', label)
  el.setAttribute('class', `mascot ${className}`.trim())
  el.style.width = `${size}px`
  el.style.height = `${size}px`
  el.innerHTML = markup(id, mood)
  const m = { el, mood: null, looks: [...el.querySelectorAll('.m-look')], wander: null }

  m.set = (next) => {
    const mood = MOODS[next] ? next : 'idle'
    if (mood === m.mood) return m
    const c = MOODS[mood]
    m.mood = mood
    el.dataset.mood = mood
    el.style.setProperty('--bg1', c.bg[0])
    el.style.setProperty('--bg2', c.bg[1])
    el.style.setProperty('--cl1', c.cloud[0])
    el.style.setProperty('--cl2', c.cloud[1])
    el.style.setProperty('--lidc', c.lid)
    el.style.setProperty('--csh', c.shadow)
    el.style.setProperty('--glow', c.glow)
    schedule()
    return m
  }
  el.addEventListener('click', (e) => {
    el.classList.remove('boop')
    void el.getBoundingClientRect() // restart the animation
    el.classList.add('boop')
    blink(m)
    onClick?.(e, m)
  })
  el.addEventListener('animationend', (e) => { if (e.animationName === 'm-boop') el.classList.remove('boop') })

  m.set(mood)
  live.add(m)
  blinkLoop(m)
  return m
}

/** Which mood fits an HTTP status (or a failed request). */
export function moodFor(status) {
  if (typeof status !== 'number') return 'error'
  if (status >= 500) return 'error'
  if (status >= 400) return 'warn'
  return 'ok'
}

/** Point the tab's favicon at a mascot in the given mood. */
export function setFavicon(mood) {
  let link = document.querySelector('link[rel=icon]')
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.append(link) }
  link.type = 'image/svg+xml'
  link.href = `data:image/svg+xml,${encodeURIComponent(mascotSvg(mood))}`
}
