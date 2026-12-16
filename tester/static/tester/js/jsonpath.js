/* A small JSON path: $.a.b, $.a[0], $['a b'], $.items[*].name, $..name (recursive). */

function tokens(path) {
  let p = path.trim()
  if (p.startsWith('$')) p = p.slice(1)
  const out = []
  let i = 0
  while (i < p.length) {
    if (p.startsWith('..', i)) {
      i += 2
      const m = /^[A-Za-z_$][\w$-]*|^\*/.exec(p.slice(i))
      if (!m) throw new Error('Expected a name after ..')
      out.push({ deep: m[0] })
      i += m[0].length
    } else if (p[i] === '.') {
      i++
      const m = /^[A-Za-z_$][\w$-]*|^\*/.exec(p.slice(i))
      if (!m) throw new Error(`Expected a name after "." at ${i}`)
      out.push(m[0] === '*' ? { all: true } : { key: m[0] })
      i += m[0].length
    } else if (p[i] === '[') {
      const end = p.indexOf(']', i)
      if (end === -1) throw new Error('Missing ]')
      const inner = p.slice(i + 1, end).trim()
      if (inner === '*') out.push({ all: true })
      else if (/^-?\d+$/.test(inner)) out.push({ index: Number(inner) })
      else if (/^(['"]).*\1$/.test(inner)) out.push({ key: inner.slice(1, -1) })
      else throw new Error(`Unsupported selector [${inner}]`)
      i = end + 1
    } else if (/[A-Za-z_]/.test(p[i]) && i === 0) {
      const m = /^[A-Za-z_$][\w$-]*/.exec(p)
      out.push({ key: m[0] })
      i += m[0].length
    } else {
      throw new Error(`Unexpected "${p[i]}"`)
    }
  }
  return out
}

function collect(node, name, acc) {
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (name === '*' || k === name) acc.push(v)
      collect(v, name, acc)
    }
  }
  return acc
}

/** Returns { value, multi }. multi is true when a wildcard or recursive step was used. */
export function query(data, path) {
  let current = [data]
  let multi = false
  for (const t of tokens(path)) {
    const next = []
    for (const node of current) {
      if (t.deep) { multi = true; collect(node, t.deep, next) }
      else if (t.all) {
        multi = true
        if (node && typeof node === 'object') next.push(...Object.values(node))
      } else if (t.index !== undefined) {
        if (Array.isArray(node)) {
          const v = node[t.index < 0 ? node.length + t.index : t.index]
          if (v !== undefined) next.push(v)
        }
      } else if (node && typeof node === 'object' && Object.prototype.hasOwnProperty.call(node, t.key)) {
        next.push(node[t.key])
      }
    }
    current = next
  }
  if (multi) return { value: current, multi, found: current.length > 0 }
  return { value: current[0], multi, found: current.length > 0 }
}
