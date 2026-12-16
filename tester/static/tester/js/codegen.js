/* Turn a resolved request ({method, url, headers: [[k, v]], body}) into code. */

const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
const js = (s) => JSON.stringify(String(s))
const py = (s) => JSON.stringify(String(s))

function isJson(req) {
  const ct = req.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] || ''
  if (!/json/i.test(ct) || !req.body) return null
  try { return JSON.parse(req.body) } catch { return null }
}

export function toCurl(req) {
  const parts = [`curl${req.method === 'GET' ? '' : ` -X ${req.method}`} ${sq(req.url)}`]
  for (const [k, v] of req.headers) parts.push(`-H ${sq(`${k}: ${v}`)}`)
  if (req.body) parts.push(`--data-raw ${sq(req.body)}`)
  return parts.join(' \\\n  ')
}

export function toFetch(req) {
  const lines = [`const response = await fetch(${js(req.url)}, {`, `  method: ${js(req.method)},`]
  if (req.headers.length) {
    lines.push('  headers: {')
    for (const [k, v] of req.headers) lines.push(`    ${js(k)}: ${js(v)},`)
    lines.push('  },')
  }
  if (req.body) {
    const json = isJson(req)
    lines.push(json !== null ? `  body: JSON.stringify(${JSON.stringify(json, null, 2).replace(/\n/g, '\n  ')}),` : `  body: ${js(req.body)},`)
  }
  lines.push('})', '', 'console.log(response.status)', 'console.log(await response.text())')
  return lines.join('\n')
}

function pyLiteral(v, indent = '') {
  if (v === null) return 'None'
  if (v === true) return 'True'
  if (v === false) return 'False'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'string') return py(v)
  const next = indent + '    '
  if (Array.isArray(v)) {
    if (!v.length) return '[]'
    return `[\n${v.map((x) => next + pyLiteral(x, next)).join(',\n')},\n${indent}]`
  }
  const entries = Object.entries(v)
  if (!entries.length) return '{}'
  return `{\n${entries.map(([k, x]) => `${next}${py(k)}: ${pyLiteral(x, next)}`).join(',\n')},\n${indent}}`
}

export function toPython(req) {
  const lines = ['import requests', '']
  const json = isJson(req)
  const headers = json !== null ? req.headers.filter(([k]) => k.toLowerCase() !== 'content-type') : req.headers
  lines.push('response = requests.request(', `    ${py(req.method)},`, `    ${py(req.url)},`)
  if (headers.length) lines.push(`    headers=${pyLiteral(Object.fromEntries(headers), '    ')},`)
  if (req.body) lines.push(json !== null ? `    json=${pyLiteral(json, '    ')},` : `    data=${py(req.body)},`)
  lines.push('    timeout=30,', ')', '', 'print(response.status_code)', 'print(response.text)')
  return lines.join('\n')
}

export function toHttpie(req) {
  const parts = [`http ${req.method} ${sq(req.url)}`]
  for (const [k, v] of req.headers) parts.push(sq(`${k}:${v}`))
  let cmd = parts.join(' \\\n  ')
  if (req.body) cmd = `printf %s ${sq(req.body)} | ${cmd}`
  return cmd
}

export const generators = { curl: toCurl, fetch: toFetch, python: toPython, httpie: toHttpie }
