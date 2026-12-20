/* Sending: through the Tracer server (full timing, no CORS) or straight from the browser. */

function decodeBody(buf, contentType) {
  const bytes = new Uint8Array(buf)
  if (bytes.slice(0, 2048).includes(0)) {
    let bin = ''
    bytes.forEach((b) => (bin += String.fromCharCode(b)))
    return { body: btoa(bin), bodyEncoding: 'base64' }
  }
  const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim()
  let decoder
  try { decoder = new TextDecoder(charset || 'utf-8') } catch { decoder = new TextDecoder() }
  return { body: decoder.decode(bytes), bodyEncoding: 'text' }
}

async function viaServer(r, settings, signal) {
  const res = await fetch('/api/send/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ method: r.method, url: r.url, headers: r.headers, body: r.body, follow_redirects: settings.follow }),
    signal,
  })
  let out
  try { out = await res.json() } catch { throw { kind: 'server', message: `Tracer's server answered ${res.status}. Try again in a moment.` } }
  if (res.status === 400) {
    const msg = Object.entries(out).map(([k, v]) => `${k}: ${[].concat(v).flat(3).join(' ')}`).join(' · ')
    throw { kind: 'request', message: msg }
  }
  if (!out.ok) throw out.error
  return {
    mode: 'server', status: out.status, reason: out.reason, httpVersion: out.http_version, url: out.url,
    headers: out.headers, body: out.body, bodyEncoding: out.body_encoding, size: out.size, truncated: out.truncated,
    contentType: out.content_type, timings: out.timings, redirects: out.redirects, remote: out.remote_address, tls: out.tls,
  }
}

async function viaBrowser(r, settings, signal) {
  const init = { method: r.method, headers: r.headers, redirect: settings.follow ? 'follow' : 'manual', signal }
  if (r.body && !['GET', 'HEAD'].includes(r.method)) init.body = r.body
  const t0 = performance.now()
  let res
  try {
    res = await fetch(r.url, init)
  } catch (e) {
    if (e.name === 'AbortError') throw e
    throw {
      kind: 'cors',
      message: 'The browser could not complete this request. Usually the API does not allow cross-origin (CORS) calls, or it is not reachable from this machine. Public APIs work best through the Tracer server.',
    }
  }
  const t1 = performance.now()
  const buf = await res.arrayBuffer()
  const t2 = performance.now()
  const contentType = res.headers.get('content-type') || ''
  return {
    mode: 'browser', status: res.status, reason: res.statusText, httpVersion: '', url: res.url || r.url,
    headers: [...res.headers.entries()], ...decodeBody(buf, contentType), size: buf.byteLength, truncated: false,
    contentType, timings: { wait: t1 - t0, download: t2 - t1, total: t2 - t0 },
    redirects: res.redirected ? [{ status: 'redirect', url: r.url }] : [], remote: '', tls: null,
  }
}

/** Send a resolved request ({method, url, headers, body}) and return a normalized response. */
export async function execute(r, settings, signal) {
  const res = settings.mode === 'browser' ? await viaBrowser(r, settings, signal) : await viaServer(r, settings, signal)
  if (res.bodyEncoding === 'text' && (/json/i.test(res.contentType) || /^\s*[[{]/.test(res.body))) {
    try { res.json = JSON.parse(res.body) } catch { /* not JSON after all */ }
  }
  return res
}

/** Fetch a document (a spec or collection) by URL through the server, so CORS never blocks it. */
export async function fetchText(url) {
  const res = await viaServer({ method: 'GET', url, headers: [['Accept', 'application/json, application/yaml, text/yaml, */*']], body: '' }, { follow: true })
  if (res.status >= 400) throw { kind: 'http', message: `The server answered ${res.status} ${res.reason}.` }
  if (res.bodyEncoding !== 'text') throw { kind: 'http', message: 'That URL returned a binary file, not JSON or YAML.' }
  return { text: res.body, url: res.url }
}

/** Parse JSON, or YAML on the server (safe_load). */
export async function parseDocument(text) {
  try {
    return JSON.parse(text)
  } catch { /* try YAML */ }
  const res = await fetch('/api/parse/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out.detail || 'Could not read that document.')
  return out.data
}
