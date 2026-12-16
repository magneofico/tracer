import { $, $$, h, uid, clone, debounce, formatBytes, formatMs, timeAgo, b64urlEncode, b64urlDecode, toast, copyText, icon } from './util.js'
import { isCurl, parseCurl } from './curl.js'
import { generators } from './codegen.js'
import { query } from './jsonpath.js'
import { renderJson } from './jsonview.js'
import { SUBJECTS, OPS, needsProp, blankCheck, run as runCheck, label as checkLabel } from './checks.js'
import { load, persist, pushHistory, blankRequest } from './store.js'

/* ================= state ================= */
const data = load()
let req = normalize(data.draft || blankRequest())
let current = null // last normalized response
let lastResults = [] // test results for `current`
let controller = null
let viewMode = 'pretty'

const save = debounce(() => {
  data.draft = req
  persist(data)
}, 250)

function normalize(r) {
  const base = blankRequest()
  return {
    ...base,
    ...r,
    body: { ...base.body, ...(r.body || {}) },
    auth: { ...base.auth, ...(r.auth || {}) },
    settings: { ...base.settings, ...(r.settings || {}) },
    params: r.params || [],
    headers: r.headers || [],
    tests: r.tests || [],
  }
}

function changed({ sidebar = false } = {}) {
  save()
  updateCounts()
  updateDirty()
  updateHint()
  if (sidebar) renderSidebar()
}

/* ================= helpers ================= */
const methodClass = (el, m) => {
  el.className = el.className.replace(/\bm-\w+/g, '').trim()
  el.classList.add(`m-${m}`)
}

function setPressed(group, value) {
  $$('button', group).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === value)))
}

function segment(group, onPick) {
  group.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]')
    if (b) onPick(b.dataset.v)
  })
}

function tabs(container, root, onSwitch) {
  container.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]')
    if (!b) return
    showTab(container, root, b.dataset.tab)
    onSwitch?.(b.dataset.tab)
  })
}
function showTab(container, root, name) {
  $$('[data-tab]', container).forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)))
  $$(':scope > [data-panel]', root).forEach((p) => (p.hidden = p.dataset.panel !== name))
}

function textInput(value, placeholder, extra = {}) {
  const el = h('input', { type: 'text', value: value ?? '', placeholder, ...extra })
  el.spellcheck = false
  el.autocomplete = 'off'
  return el
}

/* ================= key/value editor ================= */
function kvEditor(root, getRows, onChange, { keyPh = 'Key', valPh = 'Value', keyList } = {}) {
  function rowEl(row, index, ghost) {
    let i = index
    const chk = h('input', { type: 'checkbox', class: 'check', 'aria-label': 'Enabled' })
    chk.checked = row.on !== false
    const k = textInput(row.k, keyPh, { 'aria-label': keyPh })
    if (keyList) k.setAttribute('list', keyList)
    const v = textInput(row.v, valPh, { 'aria-label': valPh })
    const del = h('button', { type: 'button', class: 'kv-del', 'aria-label': 'Remove row' }, icon.x())
    const el = h('div', { class: `kv-row${ghost ? ' ghost' : ''}${chk.checked ? '' : ' off'}` }, chk, k, v, del)

    const commit = () => {
      const rows = getRows()
      if (ghost) {
        if (!k.value && !v.value) return
        rows.push({ k: k.value, v: v.value, on: true })
        i = rows.length - 1
        ghost = false
        el.classList.remove('ghost')
        root.append(rowEl({ k: '', v: '', on: true }, rows.length, true))
      } else {
        rows[i] = { k: k.value, v: v.value, on: chk.checked }
      }
      el.classList.toggle('off', !chk.checked)
      onChange()
    }
    k.addEventListener('input', commit)
    v.addEventListener('input', commit)
    chk.addEventListener('change', commit)
    del.addEventListener('click', () => {
      if (ghost) return
      getRows().splice(i, 1)
      onChange()
      render()
    })
    return el
  }
  function render() {
    root.replaceChildren(...getRows().map((r, i) => rowEl(r, i, false)), rowEl({ k: '', v: '', on: true }, getRows().length, true))
  }
  return { render }
}

/* ================= URL <-> params ================= */
function splitUrl(url) {
  const hash = url.indexOf('#')
  const clean = hash === -1 ? url : url.slice(0, hash)
  const q = clean.indexOf('?')
  return q === -1 ? [clean, ''] : [clean.slice(0, q), clean.slice(q + 1)]
}

function paramsFromUrl(url) {
  const [, qs] = splitUrl(url)
  if (!qs) return []
  return qs.split('&').filter(Boolean).map((pair) => {
    const eq = pair.indexOf('=')
    return eq === -1 ? { k: pair, v: '', on: true } : { k: pair.slice(0, eq), v: pair.slice(eq + 1), on: true }
  })
}

function urlFromParams() {
  const [base] = splitUrl(req.url)
  const qs = req.params.filter((p) => p.on && (p.k || p.v)).map((p) => (p.v === '' ? p.k : `${p.k}=${p.v}`)).join('&')
  return qs ? `${base}?${qs}` : base
}

/* ================= environments ================= */
function activeEnv() {
  return data.envs.list.find((e) => e.id === data.envs.activeId) || null
}
function envVars() {
  const env = activeEnv()
  const vars = {}
  if (env) for (const v of env.vars) if (v.on !== false && v.k.trim()) vars[v.k.trim()] = v.v
  return vars
}

function utf8b64(str) {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  bytes.forEach((b) => (bin += String.fromCharCode(b)))
  return btoa(bin)
}

/** The request as it will actually go out: variables filled in, auth and body applied. */
function resolve(r = req) {
  const vars = envVars()
  const missing = new Set()
  const sub = (s) => String(s ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, name) => {
    if (name in vars) return vars[name]
    missing.add(name)
    return m
  })

  let url = sub(r.url).trim()
  if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    url = (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(url) ? 'http://' : 'https://') + url
  }
  const headers = r.headers.filter((x) => x.on !== false && x.k.trim()).map((x) => [sub(x.k).trim(), sub(x.v)])
  const has = (name) => headers.some(([k]) => k.toLowerCase() === name)

  const a = r.auth
  if (a.type === 'bearer' && a.token && !has('authorization')) headers.push(['Authorization', `Bearer ${sub(a.token)}`])
  if (a.type === 'basic' && (a.username || a.password) && !has('authorization')) {
    headers.push(['Authorization', `Basic ${utf8b64(`${sub(a.username)}:${sub(a.password)}`)}`])
  }
  if (a.type === 'apikey' && a.key) {
    if (a.in === 'query') url += `${url.includes('?') ? '&' : '?'}${encodeURIComponent(sub(a.key))}=${encodeURIComponent(sub(a.value))}`
    else headers.push([sub(a.key), sub(a.value)])
  }

  let body = ''
  const b = r.body
  if (b.type === 'json' && b.json.trim()) {
    body = sub(b.json)
    if (!has('content-type')) headers.push(['Content-Type', 'application/json'])
  } else if (b.type === 'form') {
    body = b.form.filter((x) => x.on !== false && x.k).map((x) => `${encodeURIComponent(sub(x.k))}=${encodeURIComponent(sub(x.v))}`).join('&')
    if (body && !has('content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded'])
  } else if (b.type === 'text' && b.text) {
    body = sub(b.text)
    if (!has('content-type')) headers.push(['Content-Type', 'text/plain'])
  }
  if (r.method === 'HEAD') body = ''

  try { if (url) url = new URL(url).href } catch { /* leave as typed; the server reports the problem */ }
  return { method: r.method, url, headers, body, missing: [...missing] }
}

/* ================= request editor ================= */
const el = {
  title: $('#title'), method: $('#method'), url: $('#url'), hint: $('#url-hint'), dirty: $('#dirty'),
  bodyType: $('#body-type'), bodyText: $('#body-text'), bodyEditor: $('#body-editor'), bodyNone: $('#body-none'),
  bodyForm: $('#body-form'), bodyError: $('#body-error'), formatJson: $('#format-json'),
  authType: $('#auth-type'), apikeyIn: $('#apikey-in'), mode: $('#mode'), follow: $('#follow'),
  tests: $('#tests-list'), send: $('#send'),
}

const paramsKv = kvEditor($('#params-kv'), () => req.params, () => {
  req.url = urlFromParams()
  el.url.value = req.url
  changed()
}, { keyPh: 'Parameter', valPh: 'Value' })

const headersKv = kvEditor($('#headers-kv'), () => req.headers, () => changed(), { keyPh: 'Header', valPh: 'Value', keyList: 'header-names' })
const formKv = kvEditor($('#form-kv'), () => req.body.form, () => changed(), { keyPh: 'Field', valPh: 'Value' })

function renderRequest() {
  el.title.value = req.name
  el.method.value = req.method
  methodClass(el.method, req.method)
  el.url.value = req.url
  paramsKv.render()
  headersKv.render()
  renderBody()
  renderAuth()
  renderTests()
  setPressed(el.mode, req.settings.mode)
  el.follow.checked = req.settings.follow
  updateCounts()
  updateDirty()
  updateHint()
}

function renderBody() {
  const t = req.body.type
  setPressed(el.bodyType, t)
  el.bodyNone.hidden = t !== 'none'
  el.bodyEditor.hidden = !(t === 'json' || t === 'text')
  el.bodyForm.hidden = t !== 'form'
  el.formatJson.hidden = t !== 'json'
  if (t === 'json' || t === 'text') el.bodyText.value = t === 'json' ? req.body.json : req.body.text
  el.bodyText.placeholder = t === 'json' ? '{\n  "name": "{{name}}"\n}' : 'Plain text body'
  if (t === 'form') formKv.render()
  validateJson()
}

function validateJson() {
  let msg = ''
  if (req.body.type === 'json' && req.body.json.trim()) {
    // variables may stand in for values, so check with them swapped for a placeholder
    try { JSON.parse(req.body.json.replace(/\{\{\s*[\w.-]+\s*\}\}/g, '0')) } catch (e) { msg = `JSON: ${e.message}` }
  }
  el.bodyError.textContent = msg
  el.bodyEditor.classList.toggle('invalid', !!msg)
}

function renderAuth() {
  setPressed(el.authType, req.auth.type)
  $$('[data-auth]').forEach((p) => (p.hidden = p.dataset.auth !== req.auth.type))
  $$('[data-auth-field]').forEach((inp) => (inp.value = req.auth[inp.dataset.authField] ?? ''))
  setPressed(el.apikeyIn, req.auth.in)
}

function renderTests(results = lastResultsFor()) {
  el.tests.replaceChildren(...req.tests.map((t, i) => testRow(t, i, results[i])))
  if (!req.tests.length) el.tests.append(h('p', { class: 'empty-note', text: 'No checks yet. Add one to verify every response automatically.' }))
}
function lastResultsFor() {
  return current ? req.tests.map((t) => runCheck(t, current)) : []
}

function selectEl(options, value, label) {
  const wrap = h('label', { class: 'select-wrap' })
  const s = h('select', { 'aria-label': label })
  for (const [v, text] of options) s.add(new Option(text, v, false, v === value))
  wrap.append(s)
  return [wrap, s]
}

function testRow(t, i, result) {
  const dot = h('span', { class: `test-dot${result ? (result.pass ? ' pass' : ' fail') : ''}`, title: result ? result.detail : 'Not run yet' })
  const [subjWrap, subj] = selectEl(SUBJECTS, t.subject, 'What to check')
  const prop = textInput(t.prop, t.subject === 'header' ? 'content-type' : '$.data[0].id', { 'aria-label': 'Header name or JSON path' })
  prop.disabled = !needsProp(t.subject)
  if (prop.disabled) prop.placeholder = ''
  const [opWrap, op] = selectEl(OPS, t.op, 'Comparison')
  const val = textInput(t.value, 'value', { 'aria-label': 'Expected value' })
  val.disabled = t.op === 'exists'
  const del = h('button', { type: 'button', class: 'kv-del', 'aria-label': 'Remove check' }, icon.x())

  const update = () => {
    req.tests[i] = { subject: subj.value, prop: prop.value, op: op.value, value: val.value }
    prop.disabled = !needsProp(subj.value)
    prop.placeholder = prop.disabled ? '' : subj.value === 'header' ? 'content-type' : '$.data[0].id'
    val.disabled = op.value === 'exists'
    changed()
    if (current) refreshTestResults()
  }
  subj.onchange = update
  op.onchange = update
  prop.oninput = update
  val.oninput = update
  del.onclick = () => {
    req.tests.splice(i, 1)
    changed()
    renderTests()
    if (current) refreshTestResults()
  }
  return h('div', { class: 'test-row' }, dot, subjWrap, prop, opWrap, val, del)
}

function updateCounts() {
  const set = (name, text, cls = '') => {
    const i = $(`[data-count="${name}"]`)
    i.textContent = text
    i.className = cls
  }
  const n = (rows) => rows.filter((r) => r.on !== false && (r.k || r.v)).length || ''
  set('params', n(req.params))
  set('headers', n(req.headers))
  set('body', '', req.body.type !== 'none' ? 'dot' : '')
  set('auth', '', req.auth.type !== 'none' ? 'dot' : '')
  if (current && req.tests.length) {
    const passed = lastResults.filter((r) => r.pass).length
    set('tests', `${passed}/${req.tests.length}`, passed === req.tests.length ? 'ok' : 'bad')
  } else set('tests', req.tests.length || '')
}

function savedCopy(id) {
  return data.saved.find((s) => s.id === id)
}
const comparable = (r) => JSON.stringify({ ...r, id: 0, savedId: 0, example: 0 })
function updateDirty() {
  const saved = req.savedId && savedCopy(req.savedId)
  el.dirty.hidden = saved ? comparable(saved) === comparable(req) : !req.url
  el.dirty.title = saved ? 'Unsaved changes' : 'Not saved yet'
}

function updateHint() {
  const r = resolve()
  el.hint.replaceChildren()
  if (r.missing.length) {
    el.hint.append(h('span', { class: 'warn', text: `Unknown variable ${r.missing.map((m) => `{{${m}}}`).join(', ')}. ` }), 'Add it in Environments, bottom left.')
  } else if (/\{\{/.test(req.url) && r.url) {
    el.hint.append('Resolves to ', h('code', { text: r.url }))
  }
  updateMode()
}

/* status bar: where requests are sent from */
const modeToggle = $('#mode-toggle')
function updateMode() {
  const browser = req.settings.mode === 'browser'
  modeToggle.classList.toggle('browser', browser)
  $('#mode-label').textContent = browser ? 'browser' : 'server'
  modeToggle.title = browser
    ? 'Sending from your browser (reaches localhost; the API must allow CORS). Click to send through the Tracer server.'
    : 'Sending through the Tracer server (no CORS limits, full timing). Click to send from your browser.'
}
modeToggle.addEventListener('click', () => {
  req.settings.mode = req.settings.mode === 'browser' ? 'server' : 'browser'
  setPressed(el.mode, req.settings.mode)
  changed()
  toast(req.settings.mode === 'browser' ? 'Sending from your browser' : 'Sending through the Tracer server')
})

/* ---- wire up request editor ---- */
el.title.addEventListener('input', () => { req.name = el.title.value; changed() })
el.title.addEventListener('blur', () => {
  if (!el.title.value.trim()) { req.name = 'Untitled request'; el.title.value = req.name; changed() }
})
el.method.addEventListener('change', () => { req.method = el.method.value; methodClass(el.method, req.method); changed() })

function applyUrl(value) {
  req.url = value
  req.params = [...paramsFromUrl(value), ...req.params.filter((p) => p.on === false)]
  paramsKv.render()
  changed()
}
el.url.addEventListener('input', () => {
  if (isCurl(el.url.value)) return // handled on paste / send
  applyUrl(el.url.value)
})
el.url.addEventListener('paste', (e) => {
  const text = e.clipboardData?.getData('text') || ''
  if (!isCurl(text)) return
  e.preventDefault()
  importCurl(text)
})

function importCurl(text) {
  try {
    const parsed = parseCurl(text)
    const fresh = blankRequest()
    let name = `${parsed.method} request`
    try { name = `${parsed.method} ${new URL(parsed.url).pathname}` } catch { /* keep the generic name */ }
    openRequest({
      ...fresh,
      name,
      method: parsed.method,
      url: parsed.url,
      params: paramsFromUrl(parsed.url),
      headers: parsed.headers,
      body: { ...fresh.body, ...parsed.body },
      auth: { ...fresh.auth, ...(parsed.auth || {}) },
      settings: { ...req.settings, follow: parsed.follow || req.settings.follow },
    })
    toast('Imported from cURL')
    return true
  } catch (e) {
    toast(e.message)
    return false
  }
}

segment(el.bodyType, (v) => {
  req.body.type = v
  renderBody()
  changed()
})
el.bodyText.addEventListener('input', () => {
  if (req.body.type === 'json') req.body.json = el.bodyText.value
  else req.body.text = el.bodyText.value
  validateJson()
  changed()
})
el.bodyText.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey) {
    e.preventDefault()
    el.bodyText.setRangeText('  ', el.bodyText.selectionStart, el.bodyText.selectionEnd, 'end')
    el.bodyText.dispatchEvent(new Event('input'))
  }
})
el.formatJson.addEventListener('click', () => {
  try {
    req.body.json = JSON.stringify(JSON.parse(req.body.json), null, 2)
    el.bodyText.value = req.body.json
    validateJson()
    changed()
  } catch {
    toast('Fix the JSON first (variables must be inside quotes to format)')
  }
})

segment(el.authType, (v) => { req.auth.type = v; renderAuth(); changed() })
segment(el.apikeyIn, (v) => { req.auth.in = v; setPressed(el.apikeyIn, v); changed() })
$$('[data-auth-field]').forEach((inp) => inp.addEventListener('input', () => { req.auth[inp.dataset.authField] = inp.value; changed() }))

$('#add-test').addEventListener('click', () => {
  req.tests.push(blankCheck())
  renderTests()
  changed()
  if (current) refreshTestResults()
})

segment(el.mode, (v) => { req.settings.mode = v; setPressed(el.mode, v); changed() })
el.follow.addEventListener('change', () => { req.settings.follow = el.follow.checked; changed() })

tabs($('#req-tabs'), $('#req-tabs').parentElement)

/* ================= sending ================= */
const resEls = {
  empty: $('#res-empty'), loading: $('#res-loading'), error: $('#res-error'), body: $('#res-body'),
}
function showRes(which) {
  for (const [k, node] of Object.entries(resEls)) node.hidden = k !== which
}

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

async function sendViaServer(r, signal) {
  const res = await fetch('/api/send/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ method: r.method, url: r.url, headers: r.headers, body: r.body, follow_redirects: req.settings.follow }),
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

async function sendViaBrowser(r, signal) {
  const init = { method: r.method, headers: r.headers, redirect: req.settings.follow ? 'follow' : 'manual', signal }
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
    contentType, timings: { wait: t1 - t0, download: t2 - t1, total: t2 - t0 }, redirects: res.redirected ? [{ status: 'redirect', url: r.url }] : [], remote: '', tls: null,
  }
}

async function send() {
  if (isCurl(el.url.value) && !importCurl(el.url.value)) return
  const r = resolve()
  if (!r.url) {
    el.url.focus()
    toast('Enter a URL first')
    return
  }
  if (r.missing.length) {
    toast(`Unknown variable {{${r.missing[0]}}}`)
    return
  }
  controller?.abort()
  controller = new AbortController()
  el.send.classList.add('loading')
  let host = r.url
  try { host = new URL(r.url).host } catch { /* show as typed */ }
  $('#loading-host').textContent = host
  showRes('loading')

  const snapshot = clone(req)
  try {
    const res = req.settings.mode === 'browser' ? await sendViaBrowser(r, controller.signal) : await sendViaServer(r, controller.signal)
    if (res.bodyEncoding === 'text' && (/json/i.test(res.contentType) || /^\s*[[{]/.test(res.body))) {
      try { res.json = JSON.parse(res.body) } catch { /* not JSON after all */ }
    }
    current = res
    renderResponse()
    pushHistory(data, snapshot, { status: res.status, time: res.timings.total })
  } catch (e) {
    if (e?.name === 'AbortError') return
    current = null
    showError(e?.kind ? e : { kind: 'network', message: e?.message || 'Something went wrong.' })
    pushHistory(data, snapshot, { status: 'ERR', time: null })
  } finally {
    el.send.classList.remove('loading')
    save()
    renderSidebar()
    if (!$('#history-list').hidden) $('#clear-history').hidden = !data.history.length
  }
}

const ERR_TITLES = {
  blocked: 'Private address blocked', dns: 'Host not found', timeout: 'Timed out', tls: 'TLS problem',
  connect: 'Could not connect', cors: 'The browser blocked this request', rate: 'Slow down a little',
  url: 'Check the URL', request: 'Request not valid', redirect: 'Too many redirects',
}
function showError(err) {
  $('#err-title').textContent = ERR_TITLES[err.kind] || 'Request failed'
  $('#err-msg').textContent = err.message
  const sw = $('#err-switch')
  sw.hidden = !(err.kind === 'blocked' || err.kind === 'cors')
  sw.textContent = err.kind === 'blocked' ? 'Send from my browser instead' : 'Send through the Tracer server'
  sw.onclick = () => {
    req.settings.mode = err.kind === 'blocked' ? 'browser' : 'server'
    setPressed(el.mode, req.settings.mode)
    changed()
    send()
  }
  showRes('error')
  updateCounts()
  renderTests([])
}

$('#reqbar').addEventListener('submit', (e) => { e.preventDefault(); send() })

/* ================= response ================= */
const viewer = $('#viewer')
const jpInput = $('#jp')

function isHtml(res) { return /html/i.test(res.contentType) }
function isImage(res) { return /^image\//i.test(res.contentType) && res.bodyEncoding === 'base64' || /svg/i.test(res.contentType) }

function renderResponse() {
  const res = current
  showRes('body')
  const pill = $('#r-status')
  pill.textContent = `${res.status} ${res.reason || ''}`.trim()
  pill.className = `status-pill s${String(res.status)[0]}`
  $('#r-time').textContent = formatMs(res.timings.total)
  $('#r-size').textContent = formatBytes(res.size)
  $('#r-mode').textContent = res.mode === 'server' ? `sent via server · ${res.httpVersion}` : 'sent via browser'
  $('#r-hcount').textContent = res.headers.length

  // pick a sensible view for this kind of body
  const views = { pretty: true, raw: true, preview: isHtml(res) || isImage(res) }
  $$('#view-mode button').forEach((b) => (b.hidden = !views[b.dataset.v]))
  if (!views[viewMode]) viewMode = 'pretty'
  if (isImage(res)) viewMode = 'preview'
  setPressed($('#view-mode'), viewMode)

  renderViewer()
  renderHeaders()
  refreshTestResults()
  renderTiming()
}

function renderViewer() {
  const res = current
  viewer.replaceChildren()
  $('#jp-wrap').hidden = res.json === undefined || viewMode !== 'pretty'
  $('#jp-error').textContent = ''
  if (res.truncated) viewer.append(h('p', { class: 'note', text: `The body was larger than 5 MB, so only the first ${formatBytes(res.size)} is shown.` }))

  if (viewMode === 'preview') {
    if (isImage(res)) {
      const src = res.bodyEncoding === 'base64' ? `data:${res.contentType.split(';')[0]};base64,${res.body}` : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.body)}`
      viewer.append(h('img', { src, alt: 'Response image' }))
    } else {
      // sandbox with no permissions: no scripts, no forms, no same-origin access
      const frame = h('iframe', { title: 'HTML preview' })
      frame.setAttribute('sandbox', '')
      frame.srcdoc = res.body
      viewer.append(frame)
    }
    return
  }
  if (viewMode === 'pretty' && res.json !== undefined) {
    const path = jpInput.value.trim()
    if (path) {
      try {
        const q = query(res.json, path.startsWith('$') ? path : `$${path.startsWith('.') || path.startsWith('[') ? '' : '.'}${path}`)
        if (!q.found) {
          viewer.append(h('p', { class: 'empty-note', text: 'Nothing matches this path.' }))
          return
        }
        viewer.append(renderJson(q.value))
      } catch (e) {
        $('#jp-error').textContent = e.message
        viewer.append(renderJson(res.json))
      }
      return
    }
    viewer.append(renderJson(res.json))
    return
  }
  if (res.bodyEncoding === 'base64') {
    viewer.append(h('p', { class: 'note', text: `Binary body (${formatBytes(res.size)}), shown as base64.` }), h('pre', { text: res.body.slice(0, 20000) }))
    return
  }
  if (!res.body) {
    viewer.append(h('p', { class: 'empty-note', text: res.status === 204 || res.status === 304 ? 'No content, as expected for this status.' : 'The response has no body.' }))
    return
  }
  viewer.append(h('pre', { text: res.body }))
}

segment($('#view-mode'), (v) => {
  viewMode = v
  setPressed($('#view-mode'), v)
  if (current) renderViewer()
})
jpInput.addEventListener('input', debounce(() => current && renderViewer(), 180))
$('#copy-body').addEventListener('click', () => {
  if (!current) return
  copyText(current.json !== undefined ? JSON.stringify(current.json, null, 2) : current.body, 'Body copied')
})

function renderHeaders() {
  $('#r-headers').replaceChildren(...current.headers.map(([k, v]) => h('tr', {}, h('td', { text: k }), h('td', { text: v }))))
  if (current.mode === 'browser') {
    $('#r-headers').append(h('tr', {}, h('td', { colSpan: 2, class: 'empty-note', text: 'Browsers only expose headers the API allows through CORS. Use the Tracer server to see them all.' })))
  }
}

function refreshTestResults() {
  if (!current) return
  lastResults = req.tests.map((t) => runCheck(t, current))
  const list = $('#r-tests')
  if (!req.tests.length) {
    list.replaceChildren(h('li', { class: 'empty-note', text: 'No checks on this request. Add some in the Tests tab on the left.' }))
  } else {
    list.replaceChildren(...req.tests.map((t, i) => {
      const r = lastResults[i]
      return h('li', { class: `result ${r.pass ? 'pass' : 'fail'}` },
        h('span', { class: 'ico', text: r.pass ? '✓' : '✕' }),
        h('div', {}, h('b', { text: checkLabel(t) }), h('p', { text: r.detail })))
    }))
  }
  const passed = lastResults.filter((r) => r.pass).length
  const tc = $('#r-tcount')
  tc.textContent = req.tests.length ? `${passed}/${req.tests.length}` : ''
  tc.className = req.tests.length ? (passed === req.tests.length ? 'ok' : 'bad') : ''
  // dots in the editor
  $$('.test-row .test-dot', el.tests).forEach((d, i) => {
    const r = lastResults[i]
    d.className = `test-dot${r ? (r.pass ? ' pass' : ' fail') : ''}`
    d.title = r ? r.detail : ''
  })
  updateCounts()
}

const PHASES = [
  ['dns', 'DNS lookup'], ['connect', 'TCP connect'], ['tls', 'TLS handshake'], ['wait', 'Waiting (TTFB)'], ['download', 'Download'],
]
function renderTiming() {
  const res = current
  const wf = $('#waterfall')
  wf.replaceChildren()
  const t = res.timings
  const phases = PHASES.filter(([k]) => t[k] !== undefined)
  const sum = phases.reduce((a, [k]) => a + t[k], 0) || 1
  let offset = 0
  for (const [k, name] of phases) {
    const left = (offset / sum) * 100
    const width = (t[k] / sum) * 100
    offset += t[k]
    wf.append(h('div', { class: 'wf-row' },
      h('span', { class: 'lbl', text: name }),
      h('span', { class: 'wf-track' }, h('span', { class: `wf-bar c-${k}`, style: `left:${left}%;width:${width}%` })),
      h('span', { class: 'ms', text: formatMs(t[k]) })))
  }
  wf.append(h('div', { class: 'wf-row total' },
    h('span', { class: 'lbl', text: 'Total' }),
    h('span', { class: 'wf-track' }, h('span', { class: 'wf-bar c-total', style: 'left:0;width:100%' })),
    h('span', { class: 'ms', text: formatMs(t.total) })))
  if (res.mode === 'browser') {
    wf.append(h('p', { class: 'wf-note', text: 'Browsers hide DNS, TCP and TLS timing for other sites. Send through the Tracer server for the full breakdown.' }))
  }

  const facts = []
  const fact = (k, v, cls) => v != null && v !== '' && facts.push(h('div', {}, h('dt', { text: k }), h('dd', { class: cls || '', text: String(v) })))
  fact('Final URL', res.url)
  fact('Remote address', res.remote)
  fact('Protocol', res.httpVersion)
  if (res.redirects?.length) fact('Redirects', res.redirects.map((x) => `${x.status} ${x.url}`).join('  →  '))
  if (res.tls) {
    fact('TLS', [res.tls.version, res.tls.cipher].filter(Boolean).join(' · '))
    fact('Certificate', res.tls.subject)
    fact('Issued by', res.tls.issuer)
    if (res.tls.days_left != null) {
      const d = res.tls.days_left
      fact('Expires', `${new Date(res.tls.expires).toLocaleDateString()} (${d} days)`, d < 14 ? 'bad' : d < 30 ? 'warn' : 'ok')
    }
  }
  $('#facts').replaceChildren(...facts)
}

tabs($('#res-tabs'), $('#res-body'))

/* ================= sidebar ================= */
const savedList = $('#saved-list')
const historyList = $('#history-list')
const search = $('#search')

function sideItem({ method, name, sub, active, onOpen, onDelete, title }) {
  const del = onDelete && h('span', { class: 'del', role: 'button', tabIndex: 0, 'aria-label': `Delete ${name}` }, icon.trash())
  if (del) {
    const go = (e) => { e.stopPropagation(); onDelete() }
    del.addEventListener('click', go)
    del.addEventListener('keydown', (e) => e.key === 'Enter' && go(e))
  }
  return h('li', {}, h('button', { type: 'button', class: `side-item${active ? ' active' : ''}`, title, onclick: onOpen },
    h('span', { class: `m m-${method}`, text: method === 'DELETE' ? 'DEL' : method === 'OPTIONS' ? 'OPT' : method }),
    h('span', { class: 'name', text: name }),
    sub ? h('span', { class: 'sub', text: sub }) : null,
    del || null))
}

function shortUrl(url) {
  const [base] = splitUrl(url.replace(/\{\{\s*baseUrl\s*\}\}/, ''))
  return base.replace(/^https?:\/\//, '') || url
}

function renderSidebar() {
  const q = search.value.trim().toLowerCase()
  const match = (r) => !q || r.name.toLowerCase().includes(q) || r.url.toLowerCase().includes(q)

  const saved = data.saved.filter(match)
  savedList.replaceChildren(...saved.map((s) => sideItem({
    method: s.method, name: s.name, title: s.url, active: req.savedId === s.id,
    onOpen: () => openRequest({ ...clone(s), id: uid(), savedId: s.id }),
    onDelete: () => {
      data.saved = data.saved.filter((x) => x.id !== s.id)
      if (req.savedId === s.id) req.savedId = null
      changed({ sidebar: true })
      toast(`Deleted “${s.name}”`)
    },
  })))
  if (!saved.length) savedList.append(h('li', { class: 'side-empty', text: q ? 'No matches.' : 'Save a request with ⌘S.' }))

  const hist = data.history.filter((x) => match(x.request))
  historyList.replaceChildren(...hist.slice(0, 40).map((x) => sideItem({
    method: x.request.method,
    name: x.request.name !== 'Untitled request' ? x.request.name : shortUrl(x.request.url),
    sub: `${x.status} · ${timeAgo(x.at)}`,
    title: x.request.url,
    onOpen: () => openRequest({ ...clone(x.request), id: uid(), savedId: x.request.savedId && savedCopy(x.request.savedId) ? x.request.savedId : null }),
  })))
  if (!hist.length) historyList.append(h('li', { class: 'side-empty', text: q ? 'No matches.' : 'Requests you send show up here.' }))
}

function openRequest(r) {
  req = normalize(r)
  current = null
  lastResults = []
  jpInput.value = ''
  renderRequest()
  showRes('empty')
  $('#r-mode').textContent = ''
  changed({ sidebar: true })
  closeSide()
}

search.addEventListener('input', debounce(renderSidebar, 120))
function showList(name) {
  $$('#side-tabs [data-list]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.list === name)))
  $$('[data-list-panel]').forEach((l) => (l.hidden = l.dataset.listPanel !== name))
  $('#clear-history').hidden = name !== 'history' || !data.history.length
}
$('#side-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-list]')
  if (b) showList(b.dataset.list)
})
$('#clear-history').addEventListener('click', () => {
  data.history = []
  changed({ sidebar: true })
  showList('history')
  toast('History cleared')
})
$('#new-request').addEventListener('click', () => {
  openRequest(blankRequest())
  el.url.focus()
})

function saveRequest() {
  const existing = req.savedId && savedCopy(req.savedId)
  if (existing) {
    Object.assign(existing, clone({ ...req, id: existing.id, savedId: null }))
  } else {
    const id = uid()
    data.saved.unshift(clone({ ...req, id, savedId: null, example: false }))
    req.savedId = id
  }
  changed({ sidebar: true })
  toast(existing ? 'Saved' : `Saved “${req.name}”`)
}
$('#save').addEventListener('click', saveRequest)

/* ================= share & code ================= */
$('#share').addEventListener('click', () => {
  const r = clone(req)
  const auth = r.auth
  let stripped = false
  for (const f of ['token', 'password', 'value']) {
    if (auth[f] && !/^\s*\{\{[\w.-]+\}\}\s*$/.test(auth[f])) { auth[f] = ''; stripped = true }
  }
  const payload = { name: r.name, method: r.method, url: r.url, params: r.params, headers: r.headers, body: r.body, auth, tests: r.tests, settings: r.settings }
  const link = `${location.origin}/#r=${b64urlEncode(JSON.stringify(payload))}`
  copyText(link, stripped ? 'Link copied (secrets left out)' : 'Share link copied')
})

const codeDialog = $('#code-dialog')
let codeLang = 'curl'
function renderCode() {
  const r = resolve()
  setPressed($('#code-lang'), codeLang)
  $('#code-out').textContent = r.url ? generators[codeLang](r) : 'Enter a URL first.'
}
$('#open-code').addEventListener('click', () => { renderCode(); codeDialog.showModal() })
segment($('#code-lang'), (v) => { codeLang = v; renderCode() })
$('#copy-code').addEventListener('click', () => copyText($('#code-out').textContent, 'Code copied'))

/* ================= environments ================= */
const envSelect = $('#env-select')
const envDialog = $('#env-dialog')
let editingEnvId = null

function renderEnvSelect() {
  envSelect.replaceChildren(new Option('No environment', ''), ...data.envs.list.map((e) => new Option(e.name, e.id)))
  envSelect.value = data.envs.activeId || ''
}
envSelect.addEventListener('change', () => {
  data.envs.activeId = envSelect.value || null
  changed()
})

const envKv = kvEditor($('#env-kv'), () => editingEnv()?.vars || [], () => changed(), { keyPh: 'Variable', valPh: 'Value' })
function editingEnv() { return data.envs.list.find((e) => e.id === editingEnvId) }

function renderEnvDialog() {
  const tabsEl = $('#env-tabs')
  tabsEl.replaceChildren(
    ...data.envs.list.map((e) => {
      const b = h('button', { type: 'button', class: 'chip', text: e.name || 'Untitled' })
      b.setAttribute('aria-pressed', String(e.id === editingEnvId))
      b.onclick = () => {
        editingEnvId = e.id
        data.envs.activeId = e.id // picking an environment here also makes it active
        renderEnvSelect()
        renderEnvDialog()
        changed()
      }
      return b
    }),
    h('button', {
      type: 'button', class: 'chip', text: '+ New',
      onclick: () => {
        const env = { id: uid(), name: `Environment ${data.envs.list.length + 1}`, vars: [] }
        data.envs.list.push(env)
        editingEnvId = env.id
        data.envs.activeId = env.id
        renderEnvSelect()
        renderEnvDialog()
        changed()
        $('#env-name').select()
      },
    }),
  )
  const env = editingEnv()
  $('#env-name').disabled = !env
  $('#env-name').value = env?.name || ''
  $('#delete-env').disabled = !env
  envKv.render()
}
$('#env-name').addEventListener('input', () => {
  const env = editingEnv()
  if (!env) return
  env.name = $('#env-name').value
  renderEnvSelect()
  $$('#env-tabs .chip[aria-pressed=true]').forEach((c) => (c.textContent = env.name || 'Untitled'))
  changed()
})
$('#delete-env').addEventListener('click', () => {
  data.envs.list = data.envs.list.filter((e) => e.id !== editingEnvId)
  if (data.envs.activeId === editingEnvId) data.envs.activeId = data.envs.list[0]?.id || null
  editingEnvId = data.envs.list[0]?.id || null
  renderEnvSelect()
  renderEnvDialog()
  changed()
})
$('#manage-env').addEventListener('click', () => {
  editingEnvId = data.envs.activeId || data.envs.list[0]?.id || null
  renderEnvDialog()
  envDialog.showModal()
})
envDialog.addEventListener('close', () => { renderEnvSelect(); changed() })

/* ================= mobile sidebar ================= */
const side = $('#side')
const scrim = $('#scrim')
function closeSide() { side.classList.remove('open'); scrim.hidden = true }
$('#menu').addEventListener('click', () => { side.classList.add('open'); scrim.hidden = false })
scrim.addEventListener('click', closeSide)

/* ================= keyboard ================= */
document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey
  if (mod && e.key === 'Enter') { e.preventDefault(); send() }
  else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveRequest() }
  else if (e.key === 'Escape' && side.classList.contains('open')) closeSide()
})
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $$('kbd').forEach((k) => (k.textContent = k.textContent.replace('⌘', 'Ctrl ')))

/* ================= quick start ================= */
function renderQuick() {
  const picks = data.saved.filter((s) => s.example).slice(0, 5)
  $('#quick').replaceChildren(...picks.map((s) => h('button', {
    type: 'button', class: 'chip',
    onclick: () => { openRequest({ ...clone(s), id: uid(), savedId: s.id }); send() },
  }, h('span', { class: `m m-${s.method}`, text: s.method }), h('span', { text: s.name }))))
  if (!picks.length) $('#quick').append(h('span', { class: 'side-empty', text: 'Paste a URL above and press Send.' }))
}

/* ================= shared links ================= */
if (location.hash.startsWith('#r=')) {
  try {
    const shared = JSON.parse(b64urlDecode(location.hash.slice(3)))
    req = normalize({ ...blankRequest(), ...shared, id: uid(), savedId: null })
    toast('Opened a shared request')
  } catch {
    toast('That share link is broken')
  }
  history.replaceState(null, '', location.pathname)
}

/* ================= boot ================= */
renderEnvSelect()
renderRequest()
renderSidebar()
renderQuick()
showRes('empty')
save()
