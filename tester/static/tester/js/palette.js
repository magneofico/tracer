/* ⌘K command palette: type to filter actions and saved requests, arrows to move, Enter to run. */
import { $, h } from './util.js'

function score(text, q) {
  if (!q) return 1
  const t = text.toLowerCase()
  const idx = t.indexOf(q)
  if (idx !== -1) return 100 - idx // plain substring wins, earlier is better
  // otherwise every typed letter must appear in order
  let i = 0
  for (const c of t) if (c === q[i]) i++
  return i === q.length ? 10 : 0
}

export function createPalette(getItems) {
  const dialog = $('#palette')
  const input = $('#palette-input')
  const list = $('#palette-list')
  let items = []
  let active = 0

  function render() {
    const q = input.value.trim().toLowerCase()
    items = getItems()
      .map((it) => ({ ...it, s: score(`${it.group} ${it.label} ${it.hint || ''}`, q) }))
      .filter((it) => it.s > 0)
      .sort((a, b) => (q ? b.s - a.s : 0))
      .slice(0, 40)
    active = Math.min(active, Math.max(items.length - 1, 0))
    let lastGroup = null
    const nodes = []
    items.forEach((it, i) => {
      if (!q && it.group !== lastGroup) {
        nodes.push(h('li', { class: 'pal-group', text: it.group, role: 'presentation' }))
        lastGroup = it.group
      }
      nodes.push(h('li', {
        class: `pal-item${i === active ? ' active' : ''}`,
        role: 'option',
        'aria-selected': String(i === active),
        onmousemove: () => { if (active !== i) { active = i; highlight() } },
        onclick: () => choose(i),
      },
      it.method ? h('span', { class: `m m-${it.method}`, text: it.method }) : h('span', { class: 'pal-ico', text: it.icon || '›' }),
      h('span', { class: 'pal-label', text: it.label }),
      it.hint ? h('span', { class: 'pal-hint', text: it.hint }) : null,
      it.keys ? h('kbd', { text: it.keys }) : null))
    })
    if (!items.length) nodes.push(h('li', { class: 'pal-empty', text: 'Nothing matches.' }))
    list.replaceChildren(...nodes)
  }

  function highlight() {
    list.querySelectorAll('.pal-item').forEach((n, i) => {
      n.classList.toggle('active', i === active)
      n.setAttribute('aria-selected', String(i === active))
      if (i === active) n.scrollIntoView({ block: 'nearest' })
    })
  }

  function choose(i) {
    const it = items[i]
    if (!it) return
    dialog.close()
    it.run()
  }

  input.addEventListener('input', () => { active = 0; render() })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); highlight() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); highlight() }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active) }
  })
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close() })

  return {
    open() {
      input.value = ''
      active = 0
      render()
      dialog.showModal()
      input.focus()
    },
  }
}
