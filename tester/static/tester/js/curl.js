/* Parse a cURL command (as copied from browser dev tools or API docs) into a Tracer request. */

function tokenize(input) {
  const text = input.replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ')
  const out = []
  let i = 0
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++
    if (i >= text.length) break
    let tok = ''
    while (i < text.length && !/\s/.test(text[i])) {
      const c = text[i]
      if (c === "'") {
        const end = text.indexOf("'", i + 1)
        tok += text.slice(i + 1, end === -1 ? undefined : end)
        i = end === -1 ? text.length : end + 1
      } else if (c === '$' && text[i + 1] === "'") {
        let j = i + 2
        let s = ''
        while (j < text.length && text[j] !== "'") {
          if (text[j] === '\\' && j + 1 < text.length) {
            const n = text[j + 1]
            s += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n
            j += 2
          } else s += text[j++]
        }
        tok += s
        i = j + 1
      } else if (c === '"') {
        let j = i + 1
        while (j < text.length && text[j] !== '"') {
          if (text[j] === '\\' && j + 1 < text.length && '"\\$`'.includes(text[j + 1])) {
            tok += text[j + 1]
            j += 2
          } else tok += text[j++]
        }
        i = j + 1
      } else if (c === '\\' && i + 1 < text.length) {
        tok += text[i + 1]
        i += 2
      } else {
        tok += c
        i++
      }
    }
    out.push(tok)
  }
  return out
}

const WITH_ARG = new Set([
  '-o', '--output', '-m', '--max-time', '--connect-timeout', '-x', '--proxy', '-w', '--write-out',
  '-c', '--cookie-jar', '--retry', '-r', '--range', '-E', '--cert', '--cacert', '--key', '-T', '--upload-file',
  '--resolve', '--limit-rate', '-K', '--config', '--max-redirs',
])

export function isCurl(text) {
  return /^\s*curl(\.exe)?\s/i.test(text)
}

export function parseCurl(text) {
  const tokens = tokenize(text.trim())
  if (!tokens.length || !/^curl(\.exe)?$/i.test(tokens[0])) throw new Error('Not a cURL command')
  const req = { method: null, url: '', headers: [], data: [], user: null, get: false, json: false, follow: false }

  for (let i = 1; i < tokens.length; i++) {
    let t = tokens[i]
    let val = null
    // --flag=value form
    const eq = t.startsWith('--') ? t.indexOf('=') : -1
    if (eq > 0) {
      val = t.slice(eq + 1)
      t = t.slice(0, eq)
    }
    // short flag with its value attached, like -XPOST or -HAccept:json
    if (val === null && /^-[XHdubAe].+/.test(t)) {
      val = t.slice(2)
      t = t.slice(0, 2)
    }
    const next = () => (val !== null ? val : tokens[++i] ?? '')
    // combined short flags like -sSL
    if (/^-[a-zA-Z]{2,}$/.test(t) && !['-X', '-H', '-d', '-u', '-b', '-A', '-e'].includes(t.slice(0, 2))) {
      if (t.includes('L')) req.follow = true
      if (t.includes('I')) req.method = 'HEAD'
      if (t.includes('G')) req.get = true
      continue
    }
    switch (t) {
      case '-X': case '--request': req.method = next().toUpperCase(); break
      case '-H': case '--header': {
        const line = next()
        const idx = line.indexOf(':')
        if (idx > 0) req.headers.push([line.slice(0, idx).trim(), line.slice(idx + 1).trim()])
        break
      }
      case '-d': case '--data': case '--data-raw': case '--data-binary': case '--data-ascii':
        req.data.push(next()); break
      case '--data-urlencode': {
        const v = next()
        const k = v.indexOf('=')
        req.data.push(k > 0 ? `${v.slice(0, k)}=${encodeURIComponent(v.slice(k + 1))}` : encodeURIComponent(v))
        break
      }
      case '--json': req.data.push(next()); req.json = true; break
      case '-u': case '--user': req.user = next(); break
      case '-b': case '--cookie': req.headers.push(['Cookie', next()]); break
      case '-A': case '--user-agent': req.headers.push(['User-Agent', next()]); break
      case '-e': case '--referer': req.headers.push(['Referer', next()]); break
      case '--url': req.url = next(); break
      case '-I': case '--head': req.method = 'HEAD'; break
      case '-G': case '--get': req.get = true; break
      case '-L': case '--location': req.follow = true; break
      default:
        if (WITH_ARG.has(t)) next()
        else if (!t.startsWith('-') && !req.url) req.url = t
    }
  }
  if (!req.url) throw new Error('No URL found in the cURL command')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(req.url) && !req.url.startsWith('{{')) req.url = 'https://' + req.url

  const has = (name) => req.headers.find(([k]) => k.toLowerCase() === name)
  if (req.json) {
    if (!has('content-type')) req.headers.push(['Content-Type', 'application/json'])
    if (!has('accept')) req.headers.push(['Accept', 'application/json'])
  }

  let body = { type: 'none', json: '', text: '', form: [] }
  let url = req.url
  const data = req.data.join('&')
  if (req.data.length && req.get) {
    url += (url.includes('?') ? '&' : '?') + data
  } else if (req.data.length) {
    const ctype = (has('content-type')?.[1] || '').toLowerCase()
    let parsed = null
    try { parsed = JSON.parse(req.data.join('')) } catch { /* not JSON */ }
    if (ctype.includes('json') || (parsed !== null && typeof parsed === 'object')) {
      body = { ...body, type: 'json', json: parsed !== null ? JSON.stringify(parsed, null, 2) : req.data.join('') }
    } else if (ctype.includes('x-www-form-urlencoded') || (!ctype && /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(data))) {
      body = {
        ...body, type: 'form',
        form: data.split('&').map((pair) => {
          const [k, ...v] = pair.split('=')
          const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')) } catch { return s } }
          return { k: dec(k), v: dec(v.join('=')), on: true }
        }),
      }
    } else {
      body = { ...body, type: 'text', text: data }
    }
  }

  let auth = null
  if (req.user) {
    const [username, ...rest] = req.user.split(':')
    auth = { type: 'basic', username, password: rest.join(':') }
  }
  const bearer = has('authorization')
  if (!auth && bearer && /^bearer\s+/i.test(bearer[1])) {
    auth = { type: 'bearer', token: bearer[1].replace(/^bearer\s+/i, '') }
    req.headers = req.headers.filter((h) => h !== bearer)
  }
  // body types set Content-Type themselves, so drop the duplicate header
  if (body.type === 'json' || body.type === 'form') {
    req.headers = req.headers.filter(([k, v]) => !(k.toLowerCase() === 'content-type' &&
      (body.type === 'json' ? /json/i.test(v) : /x-www-form-urlencoded/i.test(v))))
  }

  return {
    method: req.method || (req.data.length && !req.get ? 'POST' : 'GET'),
    url,
    headers: req.headers.map(([k, v]) => ({ k, v, on: true })),
    body,
    auth,
    follow: req.follow,
  }
}
