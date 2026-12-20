/*
 * Collapsible JSON tree. Children render the first time a node is opened, so big responses stay fast.
 * Every key and value knows its JSON path; clicking one calls onPick({ path, value, target }).
 */
import { h } from './util.js'

const AUTO_OPEN_DEPTH = 3
const MAX_CHILDREN = 500

export function childPath(parent, key, isIndex) {
  if (isIndex) return `${parent}[${key}]`
  if (/^[A-Za-z_$][\w$-]*$/.test(key)) return `${parent}.${key}`
  return `${parent}['${String(key).replace(/'/g, '')}']`
}

function primitive(v) {
  if (v === null) return h('span', { class: 'jt-null', text: 'null' })
  switch (typeof v) {
    case 'string': return h('span', { class: 'jt-str', text: JSON.stringify(v) })
    case 'number': return h('span', { class: 'jt-num', text: String(v) })
    case 'boolean': return h('span', { class: 'jt-bool', text: String(v) })
    default: return h('span', { text: String(v) })
  }
}

function pickable(elNode, path, value, onPick) {
  if (!onPick) return elNode
  elNode.classList.add('jt-pick')
  elNode.title = `${path}  (click for actions)`
  elNode.addEventListener('click', (e) => {
    e.stopPropagation()
    onPick({ path, value, target: elNode })
  })
  return elNode
}

function node(key, value, depth, isLast, isIndex, path, onPick) {
  const li = h('li')
  const keyEl = key === undefined ? null : [
    isIndex ? null : pickable(h('span', { class: 'jt-key', text: JSON.stringify(key) }), path, value, onPick),
    isIndex ? null : h('span', { class: 'jt-p', text: ': ' }),
  ]
  const comma = isLast ? null : h('span', { class: 'jt-p', text: ',' })

  if (value === null || typeof value !== 'object') {
    li.append(...[keyEl, pickable(primitive(value), path, value, onPick), comma].flat().filter(Boolean))
    return li
  }

  const isArr = Array.isArray(value)
  const entries = isArr ? value.map((v, i) => [i, v]) : Object.entries(value)
  const [open, close] = isArr ? ['[', ']'] : ['{', '}']
  if (!entries.length) {
    li.append(...[keyEl, h('span', { class: 'jt-p', text: open + close }), comma].flat().filter(Boolean))
    return li
  }

  const toggle = h('button', { class: 'jt-toggle', type: 'button', 'aria-label': 'Toggle' })
  const summary = h('span', {
    class: 'jt-sum',
    text: ` ${entries.length} ${isArr ? (entries.length === 1 ? 'item' : 'items') : entries.length === 1 ? 'key' : 'keys'} `,
  })
  const list = h('ul', { class: 'jt' })
  const closeEl = h('span', { class: 'jt-p', text: close })
  let rendered = false

  const setOpen = (on) => {
    if (on && !rendered) {
      const shown = Math.min(entries.length, MAX_CHILDREN)
      entries.slice(0, MAX_CHILDREN).forEach(([k, v], i) => {
        list.append(node(k, v, depth + 1, i === shown - 1 && entries.length <= MAX_CHILDREN, isArr, childPath(path, k, isArr), onPick))
      })
      if (entries.length > MAX_CHILDREN) {
        list.append(h('li', { class: 'jt-null', text: `… ${entries.length - MAX_CHILDREN} more (see Raw)` }))
      }
      rendered = true
    }
    toggle.textContent = on ? '▾' : '▸'
    toggle.setAttribute('aria-expanded', String(on))
    list.hidden = !on
    summary.hidden = on
    li.dataset.open = on ? '1' : ''
  }
  toggle.onclick = () => setOpen(!li.dataset.open)
  summary.onclick = () => setOpen(true)

  li.append(...[toggle, keyEl, h('span', { class: 'jt-p', text: open }), summary, list, closeEl, comma].flat().filter(Boolean))
  setOpen(depth < AUTO_OPEN_DEPTH && entries.length <= 100)
  return li
}

/** basePath is the JSON path of `value` inside the full response ('$' for the whole body). */
export function renderJson(value, { onPick, basePath = '$' } = {}) {
  return h('ul', { class: 'jt' }, node(undefined, value, 0, true, false, basePath, onPick))
}
