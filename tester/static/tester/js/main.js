import { $, $$, h, uid, clone, debounce, formatBytes, formatMs, timeAgo, b64urlEncode, b64urlDecode, toast, copyText, icon } from './util.js'
import { isCurl, parseCurl } from './curl.js'
import { generators } from './codegen.js'
import { query } from './jsonpath.js'
import { renderJson } from './jsonview.js'
import { SUBJECTS, OPS, needsProp, blankCheck, run as runCheck, label as checkLabel } from './checks.js'
import { load, persist, pushHistory, blankRequest } from './store.js'
import { execute, fetchText, parseDocument } from './transport.js'
import { convert, toPostman } from './importers.js'
import { createPalette } from './palette.js'
import { mascot, moodFor, setFavicon } from './mascot.js'

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ================= state ================= */
const data = load()
let req = normalize(data.draft || blankRequest())
let current = null // last normalized response
let lastResults = [] // test results for `current`
let controller = null
let viewMode = 'pretty'
let brandMascot = null

/** CSS zoom on <html> (90% on desktop); divide screen positions by it before using them as CSS lengths. */
const pageZoom = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--z')) || 1

/** The brand cloud and the favicon follow the last response. */
function setMood(mood) {
  brandMascot?.set(mood)
  setFavicon(mood)
}

const save = debounce(() => {
  data.draft = req
  persist(data)
}, 250)

function normalize(r) {
  const base = blankRequest()
  return {
    ...base,
    ...r,
    body: { ...base.body, ...(r.body || {}), graphql: { ...base.body.graphql, ...(r.body?.graphql || {}) } },
    auth: { ...base.auth, ...(r.auth || {}) },
    settings: { ...base.settings, ...(r.settings || {}) },
    params: r.params || [],
    headers: r.headers || [],
    tests: r.tests || [],
    captures: r.captures || [],
    folder: r.folder || '',
  }
}

/** '$.a', '.a', 'a' and '[0]' all mean the same path. */
function normPath(p) {
  const t = (p || '').trim()
  if (!t) return '$'
  return t.startsWith('$') ? t : `$${t.startsWith('.') || t.startsWith('[') ? '' : '.'}${t}`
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
  } else if (b.type === 'graphql' && b.graphql.query.trim()) {
    let variables = {}
    try { variables = b.graphql.variables.trim() ? JSON.parse(sub(b.graphql.variables)) : {} } catch { /* shown in the editor */ }
    body = JSON.stringify({ query: sub(b.graphql.query), variables })
    if (!has('content-type')) headers.push(['Content-Type', 'application/json'])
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
  tests: $('#tests-list'), send: $('#send'), captures: $('#captures-list'), folder: $('#folder'),
  gql: $('#body-graphql'), gqlQuery: $('#gql-query'), gqlVars: $('#gql-vars'), gqlError: $('#gql-error'),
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
  renderCaptures()
  setPressed(el.mode, req.settings.mode)
  el.follow.checked = req.settings.follow
  el.folder.value = req.folder
  exitBulk()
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
  el.gql.hidden = t !== 'graphql'
  el.formatJson.hidden = t !== 'json' && t !== 'graphql'
  if (t === 'graphql') {
    el.gqlQuery.value = req.body.graphql.query
    el.gqlVars.value = req.body.graphql.variables
  }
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
  let gmsg = ''
  if (req.body.type === 'graphql' && req.body.graphql.variables.trim()) {
    try { JSON.parse(req.body.graphql.variables.replace(/\{\{\s*[\w.-]+\s*\}\}/g, '0')) } catch (e) { gmsg = `Variables: ${e.message}` }
  }
  el.gqlError.textContent = gmsg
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

/* ================= captures: response values -> environment variables ================= */
const CAPTURE_FROM = [['json', 'JSON path'], ['header', 'Header'], ['status', 'Status code']]
let lastCaptured = {}

function renderCaptures() {
  el.captures.replaceChildren(...req.captures.map((c, i) => captureRow(c, i)))
  if (!req.captures.length) el.captures.append(h('p', { class: 'empty-note', text: 'Nothing captured yet.' }))
}

function captureRow(c, i) {
  const got = lastCaptured[c.var]
  const dot = h('span', { class: `test-dot${got !== undefined ? ' pass' : ''}`, title: got !== undefined ? 'Captured from the last response' : 'Not captured yet' })
  const name = textInput(c.var, 'token', { 'aria-label': 'Variable name' })
  const [fromWrap, from] = selectEl(CAPTURE_FROM, c.from, 'Take the value from')
  const path = textInput(c.path, c.from === 'header' ? 'x-request-id' : '$.access_token', { 'aria-label': 'JSON path or header name' })
  path.disabled = c.from === 'status'
  const preview = h('span', { class: 'cap-val', text: got ?? '', title: got ?? '' })
  const del = h('button', { type: 'button', class: 'kv-del', 'aria-label': 'Remove capture' }, icon.x())
  const update = () => {
    req.captures[i] = { var: name.value.trim(), from: from.value, path: path.value, on: true }
    path.disabled = from.value === 'status'
    path.placeholder = from.value === 'header' ? 'x-request-id' : '$.access_token'
    changed()
  }
  name.oninput = update
  from.onchange = update
  path.oninput = update
  del.onclick = () => { req.captures.splice(i, 1); changed(); renderCaptures() }
  return h('div', { class: 'cap-row' }, dot, h('span', { class: 'cap-var' }, h('i', { text: '{{' }), name, h('i', { text: '}}' })), h('span', { class: 'cap-arrow', text: '←' }), fromWrap, path, preview, del)
}

$('#add-capture').addEventListener('click', () => {
  req.captures.push({ var: '', from: 'json', path: '', on: true })
  renderCaptures()
  changed()
  el.captures.lastElementChild?.querySelector('input')?.focus()
})

function asText(v) { return typeof v === 'string' ? v : JSON.stringify(v) }

function captureValue(c, res) {
  if (c.from === 'status') return { found: true, value: String(res.status) }
  if (c.from === 'header') {
    const hit = res.headers.find(([k]) => k.toLowerCase() === (c.path || '').trim().toLowerCase())
    return hit ? { found: true, value: hit[1] } : { found: false }
  }
  if (res.json === undefined) return { found: false }
  try {
    const q = query(res.json, normPath(c.path))
    return q.found ? { found: true, value: asText(q.value) } : { found: false }
  } catch {
    return { found: false }
  }
}

function setEnvVar(name, value) {
  let env = activeEnv()
  if (!env) {
    env = { id: uid(), name: 'Default', vars: [] }
    data.envs.list.push(env)
    data.envs.activeId = env.id
  }
  const row = env.vars.find((v) => v.k === name)
  if (row) { row.v = value; row.on = true } else env.vars.push({ k: name, v: value, on: true })
}

/** Run a request's captures against a response; returns { name: value } for what was saved. */
function applyCaptures(r, res) {
  const saved = {}
  for (const c of r.captures || []) {
    if (c.on === false || !c.var?.trim()) continue
    const v = captureValue(c, res)
    if (!v.found) continue
    setEnvVar(c.var.trim(), v.value)
    saved[c.var.trim()] = v.value
  }
  if (Object.keys(saved).length) renderEnvSelect()
  return saved
}

/* ================= bulk edit (params / headers as text) ================= */
const bulk = { params: false, headers: false }
const BULK_SEP = { params: '=', headers: ':' }

function rowsToText(rows, sep) {
  return rows.filter((r) => r.k || r.v).map((r) => `${r.on === false ? '# ' : ''}${r.k}${sep}${sep === ':' ? ' ' : ''}${r.v}`).join('\n')
}
function textToRows(text, sep) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    let on = true
    if (/^(#|\/\/)/.test(line)) { on = false; line = line.replace(/^(#|\/\/)\s*/, '') }
    const i = line.indexOf(sep)
    return i === -1 ? { k: line, v: '', on } : { k: line.slice(0, i).trim(), v: line.slice(i + 1).trim(), on }
  })
}
function setBulk(name, on) {
  bulk[name] = on
  const area = $(`#${name}-bulk`)
  if (on) area.value = rowsToText(req[name], BULK_SEP[name])
  area.hidden = !on
  $(`#${name}-kv`).hidden = on
  $(`[data-bulk="${name}"]`).textContent = on ? 'Key-value edit' : 'Bulk edit'
  if (!on) (name === 'params' ? paramsKv : headersKv).render()
}
function exitBulk() { setBulk('params', false); setBulk('headers', false) }
$$('[data-bulk]').forEach((b) => b.addEventListener('click', () => {
  setBulk(b.dataset.bulk, !bulk[b.dataset.bulk])
  if (bulk[b.dataset.bulk]) $(`#${b.dataset.bulk}-bulk`).focus()
}))
for (const name of ['params', 'headers']) {
  $(`#${name}-bulk`).addEventListener('input', (e) => {
    req[name] = textToRows(e.target.value, BULK_SEP[name])
    if (name === 'params') { req.url = urlFromParams(); el.url.value = req.url }
    changed()
  })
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
  set('capture', req.captures.filter((c) => c.var).length || '')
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
  if (bulk.params) $('#params-bulk').value = rowsToText(req.params, '=')
  else paramsKv.render()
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
  if (req.body.type === 'graphql') {
    try {
      req.body.graphql.variables = JSON.stringify(JSON.parse(req.body.graphql.variables || '{}'), null, 2)
      el.gqlVars.value = req.body.graphql.variables
      validateJson()
      changed()
    } catch { toast('Fix the variables JSON first') }
    return
  }
  try {
    req.body.json = JSON.stringify(JSON.parse(req.body.json), null, 2)
    el.bodyText.value = req.body.json
    validateJson()
    changed()
  } catch {
    toast('Fix the JSON first (variables must be inside quotes to format)')
  }
})

el.gqlQuery.addEventListener('input', () => { req.body.graphql.query = el.gqlQuery.value; changed() })
el.gqlVars.addEventListener('input', () => { req.body.graphql.variables = el.gqlVars.value; validateJson(); changed() })
for (const ta of [el.gqlQuery, el.gqlVars]) {
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault()
      ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end')
      ta.dispatchEvent(new Event('input'))
    }
  })
}
el.folder.addEventListener('input', () => { req.folder = el.folder.value.trim(); changed() })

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
    const res = await execute(r, req.settings, controller.signal)
    current = res
    lastCaptured = applyCaptures(req, res)
    renderResponse()
    renderCaptures()
    const names = Object.keys(lastCaptured)
    if (names.length) toast(`Saved ${names.map((n) => `{{${n}}}`).join(', ')} to ${activeEnv()?.name || 'the environment'}`)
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
  const mood = ['blocked', 'cors', 'request', 'url', 'rate', 'var'].includes(err.kind) ? 'warn' : 'error'
  errorMascot.set(mood)
  setMood(mood)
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
  setMood(moodFor(res.status))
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
        const q = query(res.json, normPath(path))
        if (!q.found) {
          viewer.append(h('p', { class: 'empty-note', text: 'Nothing matches this path.' }))
          return
        }
        viewer.append(renderJson(q.value, q.multi ? {} : { onPick, basePath: normPath(path) }))
      } catch (e) {
        $('#jp-error').textContent = e.message
        viewer.append(renderJson(res.json, { onPick }))
      }
      return
    }
    viewer.append(renderJson(res.json, { onPick }))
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

/* ---- actions for a clicked JSON key or value ---- */
const pickMenu = $('#pick-menu')
let picked = null
function onPick({ path, value, target }) {
  picked = { path, value }
  $('#pick-path').textContent = path
  const last = /(?:\.|\[')([A-Za-z_$][\w$-]*)'?\]?$/.exec(path)
  $('#pick-var').value = last ? last[1].replace(/-/g, '_') : ''
  pickMenu.hidden = false
  const z = pageZoom()
  const b = target.getBoundingClientRect()
  const r = { left: b.left / z, top: b.top / z, bottom: b.bottom / z }
  const vw = innerWidth / z
  const vh = innerHeight / z
  const w = pickMenu.offsetWidth
  const ht = pickMenu.offsetHeight
  pickMenu.style.left = `${Math.max(8, Math.min(r.left, vw - w - 8))}px`
  pickMenu.style.top = `${r.bottom + ht + 8 > vh ? Math.max(8, r.top - ht - 4) : r.bottom + 4}px`
}
function closePick() { pickMenu.hidden = true; picked = null }
document.addEventListener('mousedown', (e) => { if (!pickMenu.hidden && !pickMenu.contains(e.target)) closePick() })
viewer.addEventListener('scroll', closePick)
function capturePicked() {
  const name = $('#pick-var').value.trim()
  if (!/^[\w.-]+$/.test(name)) { toast('Give the variable a name (letters, numbers, _ . -)'); $('#pick-var').focus(); return }
  req.captures = req.captures.filter((c) => c.var !== name)
  req.captures.push({ var: name, from: 'json', path: picked.path, on: true })
  setEnvVar(name, asText(picked.value))
  renderEnvSelect()
  lastCaptured[name] = asText(picked.value)
  renderCaptures()
  changed()
  toast(`Saved as {{${name}}}. Updates after every send.`)
  closePick()
}
pickMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]')
  if (!b || !picked) return
  const { path, value } = picked
  const isObj = value !== null && typeof value === 'object'
  switch (b.dataset.act) {
    case 'copy-value': copyText(typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'Value copied'); break
    case 'copy-path': copyText(path, 'Path copied'); break
    case 'filter': jpInput.value = path; renderViewer(); break
    case 'test':
      req.tests.push(isObj
        ? { subject: 'json', prop: path, op: 'exists', value: '' }
        : { subject: 'json', prop: path, op: 'eq', value: value === null ? 'null' : String(value) })
      renderTests()
      changed()
      refreshTestResults()
      toast('Check added')
      break
    case 'capture': capturePicked(); return
  }
  closePick()
})
$('#pick-var').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); capturePicked() } })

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
  const item = (s) => sideItem({
    method: s.method, name: s.name, title: s.url, active: req.savedId === s.id,
    onOpen: () => openRequest({ ...clone(s), id: uid(), savedId: s.id }),
    onDelete: () => {
      data.saved = data.saved.filter((x) => x.id !== s.id)
      if (req.savedId === s.id) req.savedId = null
      changed({ sidebar: true })
      toast(`Deleted “${s.name}”`)
    },
  })
  const groups = new Map([['', []]])
  for (const r of saved) {
    if (!groups.has(r.folder || '')) groups.set(r.folder || '', [])
    groups.get(r.folder || '').push(r)
  }
  data.collapsed = data.collapsed || {}
  const nodes = []
  for (const [folder, items] of groups) {
    if (!folder) { nodes.push(...items.map(item)); continue }
    const collapsed = !q && !!data.collapsed[folder]
    nodes.push(h('li', { class: 'folder' },
      h('div', { class: 'folder-head' },
        h('button', {
          type: 'button', class: 'folder-toggle', 'aria-expanded': String(!collapsed), title: folder,
          onclick: () => { data.collapsed[folder] = !collapsed; save(); renderSidebar() },
        }, h('span', { class: 'chev', text: collapsed ? '▸' : '▾' }), h('span', { class: 'folder-name', text: folder }), h('span', { class: 'folder-count', text: String(items.length) })),
        h('button', { type: 'button', class: 'folder-run', title: `Run “${folder}”`, 'aria-label': `Run ${folder}`, text: '▶', onclick: () => openRunner(folder) })),
      collapsed ? null : h('ul', { class: 'folder-items' }, ...items.map(item))))
  }
  savedList.replaceChildren(...nodes)
  $('#folder-names').replaceChildren(...folderNames().map((f) => h('option', { value: f })))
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
  lastCaptured = {}
  setMood('idle')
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
  $('#run-all').hidden = name !== 'saved'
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
  const payload = { name: r.name, method: r.method, url: r.url, params: r.params, headers: r.headers, body: r.body, auth, tests: r.tests, captures: r.captures, settings: r.settings }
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

/* ================= collection runner ================= */
const runDialog = $('#run-dialog')
let running = null

function folderNames() { return [...new Set(data.saved.map((s) => s.folder).filter(Boolean))] }
function runTargets() {
  const f = $('#run-folder').value
  return data.saved.filter((s) => !f || s.folder === f || s.folder.startsWith(`${f} / `))
}
const shortMethod = (m) => (m === 'DELETE' ? 'DEL' : m === 'OPTIONS' ? 'OPT' : m)

function runRow(s) {
  return h('button', { type: 'button', class: 'run-row', disabled: true },
    h('span', { class: 'run-state', 'aria-hidden': 'true' }),
    h('span', { class: `m m-${s.method}`, text: shortMethod(s.method) }),
    h('span', { class: 'run-name', text: s.name }),
    h('span', { class: 'run-tests' }),
    h('span', { class: 'run-status' }),
    h('span', { class: 'run-time' }))
}
const COLLECTION_DIR = 'tracer-collection'
function cliCommand() {
  const q = (s) => (/^[\w./-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`)
  const env = activeEnv()
  const folder = $('#run-folder').value
  return ['tracer run', COLLECTION_DIR, env ? `-e ${q(env.name)}` : '', folder ? `--folder ${q(folder)}` : '', $('#run-stop').checked ? '--bail' : '']
    .filter(Boolean).join(' ')
}
function renderRunPreview() {
  $('#run-cli-cmd').textContent = cliCommand()
  const targets = runTargets()
  $('#run-list').replaceChildren(...targets.map(runRow))
  if (!targets.length) $('#run-list').append(h('p', { class: 'empty-note', text: 'No saved requests here yet.' }))
  $('#run-start').textContent = `Run ${targets.length}`
  $('#run-start').disabled = !targets.length
  $('#run-summary').hidden = true
}
function openRunner(folder = '') {
  const sel = $('#run-folder')
  sel.replaceChildren(new Option(`All saved requests (${data.saved.length})`, ''), ...folderNames().map((f) => new Option(f, f)))
  sel.value = folderNames().includes(folder) ? folder : ''
  renderRunPreview()
  closeSide()
  runDialog.showModal()
}
$('#run-folder').addEventListener('change', () => { if (!running) renderRunPreview() })
$('#run-stop').addEventListener('change', () => { $('#run-cli-cmd').textContent = cliCommand() })
$('#run-cli-copy').addEventListener('click', () => copyText(cliCommand(), 'Command copied'))
$('#run-cli-export').addEventListener('click', () => exportTracer())
$('#run-close').addEventListener('click', () => runDialog.close())
runDialog.addEventListener('close', () => running?.abort())
runDialog.addEventListener('click', (e) => { if (e.target === runDialog) runDialog.close() })
$('#run-all').addEventListener('click', () => openRunner())

async function startRun() {
  if (running) { running.abort(); return }
  const targets = runTargets()
  if (!targets.length) return
  const rows = targets.map(runRow)
  $('#run-list').replaceChildren(...rows)
  const summary = $('#run-summary')
  summary.hidden = false
  summary.className = 'run-summary'
  running = new AbortController()
  const { signal } = running
  $('#run-start').textContent = 'Stop'
  $('#run-folder').disabled = true
  const stopOnFail = $('#run-stop').checked
  let passed = 0
  let failed = 0
  let checks = 0
  let checksOk = 0
  const t0 = performance.now()

  for (let i = 0; i < targets.length; i++) {
    if (signal.aborted) break
    const saved = targets[i]
    const r0 = normalize(clone(saved))
    const row = rows[i]
    row.classList.add('running')
    row.scrollIntoView({ block: 'nearest' })
    summary.textContent = `Running ${i + 1} of ${targets.length}…`
    const r = resolve(r0)
    let res = null
    let err = null
    if (!r.url) err = { kind: 'url', message: 'No URL' }
    else if (r.missing.length) err = { kind: 'var', message: `Unknown variable {{${r.missing[0]}}}` }
    else {
      try { res = await execute(r, r0.settings, signal) } catch (e) {
        if (e?.name === 'AbortError') { row.classList.remove('running'); break }
        err = e?.kind ? e : { kind: 'network', message: e?.message || 'Request failed' }
      }
    }
    let results = []
    if (res) {
      applyCaptures(r0, res)
      results = r0.tests.map((t) => runCheck(t, res))
    }
    const okChecks = results.filter((x) => x.pass).length
    checks += results.length
    checksOk += okChecks
    const ok = !!res && (r0.tests.length ? okChecks === r0.tests.length : res.status < 400)
    ok ? passed++ : failed++
    row.classList.remove('running')
    row.classList.add(ok ? 'pass' : 'fail')
    $('.run-state', row).textContent = ok ? '✓' : '✕'
    $('.run-tests', row).textContent = res ? (r0.tests.length ? `${okChecks}/${r0.tests.length} checks` : 'no checks') : err.message
    $('.run-tests', row).title = res ? results.filter((x) => !x.pass).map((x) => x.detail).join('\n') : err.message
    const st = $('.run-status', row)
    st.textContent = res ? String(res.status) : 'ERR'
    st.className = `run-status status-pill s${res ? String(res.status)[0] : '5'}`
    $('.run-time', row).textContent = res ? formatMs(res.timings.total) : ''
    row.disabled = false
    row.title = 'Open this request with its response'
    row.onclick = () => {
      runDialog.close()
      openRequest({ ...clone(saved), id: uid(), savedId: saved.id })
      if (res) { current = res; renderResponse() } else showError(err)
    }
    pushHistory(data, r0, { status: res ? res.status : 'ERR', time: res ? res.timings.total : null })
    if (!ok && stopOnFail) break
    if (i < targets.length - 1) await sleep(150)
  }

  const ran = passed + failed
  const secs = formatMs(performance.now() - t0)
  summary.className = `run-summary ${failed ? 'bad' : 'ok'}`
  summary.replaceChildren(
    mascot({ size: 22, mood: failed ? 'error' : 'ok', label: failed ? 'Some requests failed' : 'All passed' }).el,
    h('b', { text: failed ? `${failed} failed` : 'All passed' }),
    ` · ${passed}/${ran} requests passed${checks ? ` · ${checksOk}/${checks} checks` : ''} · ${secs}${ran < targets.length ? ` · ${targets.length - ran} not run` : ''}`)
  running = null
  $('#run-start').textContent = 'Run again'
  $('#run-folder').disabled = false
  save()
  renderSidebar()
}
$('#run-start').addEventListener('click', startRun)

/* ================= import & export ================= */
const importDialog = $('#import-dialog')
const importText = $('#import-text')
const importPreview = $('#import-preview')
const importGo = $('#import-go')
let pendingImport = null
let importToken = 0

async function analyzeImport(text, sourceUrl) {
  const token = ++importToken
  pendingImport = null
  importGo.disabled = true
  importPreview.className = 'import-preview'
  const t = text.trim()
  if (!t) { importPreview.textContent = ''; return }
  try {
    let out
    if (isCurl(t)) {
      out = { kind: 'cURL command', curl: t, requests: [], env: null }
      importPreview.textContent = 'A cURL command. It opens as a new request.'
    } else {
      importPreview.textContent = 'Reading…'
      const doc = await parseDocument(t)
      out = convert(doc, sourceUrl)
      if (token !== importToken) return
      const n = out.requests.length
      if (!n) throw new Error(`That ${out.kind} has no requests in it.`)
      const folders = new Set(out.requests.map((r) => r.folder).filter(Boolean)).size
      importPreview.textContent = `${out.kind} “${out.name}”: ${n} request${n === 1 ? '' : 's'}${folders > 1 ? ` in ${folders} folders` : ''}${out.env ? `, plus an environment with ${out.env.vars.length} variable${out.env.vars.length === 1 ? '' : 's'}` : ''}.`
    }
    if (token !== importToken) return
    pendingImport = out
    importGo.disabled = false
    importPreview.classList.add('ok')
  } catch (e) {
    if (token !== importToken) return
    importPreview.textContent = e.message || String(e)
    importPreview.classList.add('bad')
  }
}
importText.addEventListener('input', debounce(() => analyzeImport(importText.value, ''), 300))
$('#import-fetch').addEventListener('click', async () => {
  const url = $('#import-url').value.trim()
  if (!url) { $('#import-url').focus(); return }
  const btn = $('#import-fetch')
  btn.disabled = true
  importPreview.className = 'import-preview'
  importPreview.textContent = 'Fetching…'
  try {
    const { text, url: finalUrl } = await fetchText(/^https?:\/\//i.test(url) ? url : `https://${url}`)
    importText.value = text
    await analyzeImport(text, finalUrl)
  } catch (e) {
    importPreview.textContent = e.message || 'Could not fetch that URL.'
    importPreview.className = 'import-preview bad'
  } finally {
    btn.disabled = false
  }
})
$('#import-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#import-fetch').click() } })
async function importCollection(payload, label) {
  const token = ++importToken
  pendingImport = null
  importGo.disabled = true
  importPreview.className = 'import-preview'
  importPreview.textContent = `Reading ${label}…`
  try {
    const res = await fetch('/api/collection/import/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const out = await res.json().catch(() => ({}))
    if (token !== importToken) return
    if (!res.ok) throw new Error(out.detail || `The server answered ${res.status}.`)
    const n = out.requests.length
    const folders = new Set(out.requests.map((r) => r.folder).filter(Boolean)).size
    const envs = out.environments.length
    pendingImport = { kind: 'Tracer collection', name: out.name, requests: out.requests.map(({ file, ...r }) => r), envs: out.environments, env: null }
    importPreview.textContent = `Tracer collection “${out.name}”: ${n} request${n === 1 ? '' : 's'}${folders ? ` in ${folders} folder${folders === 1 ? '' : 's'}` : ''}${envs ? `, plus ${envs} environment${envs === 1 ? '' : 's'}` : ''}.`
    importPreview.classList.add('ok')
    importGo.disabled = false
  } catch (err) {
    if (token !== importToken) return
    importPreview.textContent = err.message
    importPreview.classList.add('bad')
  }
}
function bufferToBase64(buf) {
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
$('#import-folder').addEventListener('change', async (e) => {
  const picked = [...e.target.files].filter((f) => /\.ya?ml$/i.test(f.name) && !/(^|\/)\./.test(f.webkitRelativePath))
  e.target.value = ''
  if (!picked.length) { importPreview.textContent = 'That folder has no .yaml files.'; importPreview.className = 'import-preview bad'; return }
  const files = {}
  for (const f of picked) files[f.webkitRelativePath || f.name] = await f.text()
  importText.value = ''
  importCollection({ files, name: (picked[0].webkitRelativePath || '').split('/')[0] }, `${picked.length} files`)
})
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0]
  if (!file) return
  if (/\.zip$/i.test(file.name)) {
    e.target.value = ''
    importText.value = ''
    importCollection({ zip: bufferToBase64(await file.arrayBuffer()), name: file.name.replace(/\.zip$/i, '') }, file.name)
    return
  }
  importText.value = await file.text()
  analyzeImport(importText.value, '')
  e.target.value = ''
})
importGo.addEventListener('click', () => {
  const out = pendingImport
  if (!out) return
  importDialog.close()
  if (out.curl) { importCurl(out.curl); return }
  const reqs = out.requests.map((r) => ({ ...normalize(r), id: uid(), savedId: null, example: false }))
  data.saved.unshift(...reqs)
  const envs = out.envs || (out.env ? [out.env] : [])
  envs.forEach((e, i) => {
    const env = { id: uid(), name: e.name || 'Imported', vars: e.vars }
    data.envs.list.push(env)
    if (i === 0) data.envs.activeId = env.id
  })
  if (envs.length) renderEnvSelect()
  showList('saved')
  openRequest({ ...clone(reqs[0]), id: uid(), savedId: reqs[0].id })
  toast(`Imported ${reqs.length} request${reqs.length === 1 ? '' : 's'}${envs.length ? ` · switched to the “${envs[0].name}” environment` : ''}`)
})
function openImport() {
  importText.value = ''
  importPreview.textContent = ''
  importPreview.className = 'import-preview'
  importGo.disabled = true
  pendingImport = null
  closeSide()
  importDialog.showModal()
  $('#import-url').focus()
}
$('#open-import').addEventListener('click', openImport)

function exportPostman() {
  if (!data.saved.length) { toast('Nothing saved to export'); return }
  const doc = toPostman(data.saved, activeEnv()?.vars || [])
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })
  const a = h('a', { href: URL.createObjectURL(blob), download: 'tracer.postman_collection.json' })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  toast(`Exported ${data.saved.length} requests`)
}
$('#export-postman').addEventListener('click', exportPostman)

async function exportTracer() {
  if (!data.saved.length) { toast('Nothing saved to export'); return }
  const environments = Object.fromEntries(data.envs.list.map((e) => [
    e.name, Object.fromEntries(e.vars.filter((v) => v.on !== false && v.k.trim()).map((v) => [v.k.trim(), v.v])),
  ]))
  try {
    const res = await fetch('/api/collection/export/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: COLLECTION_DIR, requests: data.saved, environments }),
    })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `The server answered ${res.status}.`)
    const blob = await res.blob()
    const a = h('a', { href: URL.createObjectURL(blob), download: `${COLLECTION_DIR}.zip` })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    toast(`Exported ${data.saved.length} requests · secret-looking variables left empty`)
  } catch (err) {
    toast(err.message)
  }
}
$('#export-tracer').addEventListener('click', exportTracer)

/* ================= theme ================= */
function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = t
  try { localStorage.setItem('tracer:theme', t) } catch { /* private mode */ }
}
$('#theme').addEventListener('click', toggleTheme)

/* ================= command palette ================= */
const k = (s) => (isMac ? s : s.replace('⌘', 'Ctrl '))
const palette = createPalette(() => [
  { group: 'Actions', label: 'Send request', keys: k('⌘↵'), icon: '↵', run: send },
  { group: 'Actions', label: 'Save request', keys: k('⌘S'), icon: '⤓', run: saveRequest },
  { group: 'Actions', label: 'New request', icon: '+', run: () => { openRequest(blankRequest()); el.url.focus() } },
  { group: 'Actions', label: 'Run collection…', icon: '▶', run: () => openRunner() },
  { group: 'Actions', label: 'Import Postman, OpenAPI or cURL…', icon: '⇣', run: openImport },
  { group: 'Actions', label: 'Export as Tracer folder (for git and the CLI)', icon: '⇡', run: exportTracer },
  { group: 'Actions', label: 'Export saved requests as Postman', icon: '⇡', run: exportPostman },
  { group: 'Actions', label: 'Generate code…', icon: '</>', run: () => $('#open-code').click() },
  { group: 'Actions', label: 'How Tracer works (architecture docs)', icon: '◇', run: () => { location.href = '/architecture/' } },
  { group: 'Actions', label: 'Copy share link', icon: '⧉', run: () => $('#share').click() },
  { group: 'Actions', label: 'Manage environments…', icon: '{}', run: () => $('#manage-env').click() },
  { group: 'Actions', label: req.settings.mode === 'browser' ? 'Send through the Tracer server' : 'Send from my browser', icon: '⇄', run: () => modeToggle.click() },
  { group: 'Actions', label: 'Toggle dark mode', icon: '◐', run: toggleTheme },
  ...data.envs.list.map((e) => ({
    group: 'Environments', label: `Use ${e.name}`, icon: e.id === data.envs.activeId ? '●' : '○',
    run: () => { data.envs.activeId = e.id; renderEnvSelect(); changed(); toast(`Environment: ${e.name}`) },
  })),
  ...data.saved.map((s) => ({
    group: 'Saved requests', label: s.name, hint: s.folder || shortUrl(s.url), method: s.method,
    run: () => openRequest({ ...clone(s), id: uid(), savedId: s.id }),
  })),
])
$('#open-palette').addEventListener('click', () => palette.open())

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
  else if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (!document.querySelector('dialog[open]')) palette.open()
  }
  else if (e.key === 'Escape' && !pickMenu.hidden) closePick()
  else if (e.key === 'Escape' && side.classList.contains('open')) closeSide()
})
if (!isMac) $$('kbd').forEach((k) => (k.textContent = k.textContent.replace('⌘', 'Ctrl ')))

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

/* ================= mascots ================= */
brandMascot = mascot({ size: 22, label: 'Tracer', onClick: (e) => e.preventDefault() })
$('#brand-mascot').append(brandMascot.el)
const loadingMascot = mascot({ size: 92, mood: 'loading', className: 'mascot-lg', label: 'Waiting for the response' })
$('#m-loading').append(loadingMascot.el)
const errorMascot = mascot({ size: 92, mood: 'error', className: 'mascot-lg', label: 'The request failed' })
$('#m-error').append(errorMascot.el)

// the empty state: click the cloud, or hover the legend, to see what each kind of weather means
const MOOD_INFO = {
  idle: ['idle', 'waiting for a request'],
  ok: ['2xx', 'sunny, it worked'],
  warn: ['4xx', 'sunset, check the request'],
  error: ['5xx', 'night, the server is down or asleep'],
}
const MOOD_ORDER = Object.keys(MOOD_INFO)
let emptyMood = 'idle'
const emptyMascot = mascot({
  size: 116, className: 'mascot-lg', label: 'Tracer cloud. Click to change the weather.',
  onClick: () => showMood(MOOD_ORDER[(MOOD_ORDER.indexOf(emptyMood) + 1) % MOOD_ORDER.length]),
})
emptyMascot.el.setAttribute('tabindex', '0')
emptyMascot.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); emptyMascot.el.dispatchEvent(new MouseEvent('click')) } })
$('#m-empty').append(emptyMascot.el)
function showMood(mood, sticky = true) {
  if (sticky) emptyMood = mood
  emptyMascot.set(mood)
  const [code, text] = MOOD_INFO[mood]
  $('#mood-caption').replaceChildren(h('code', { text: code }), text)
  $$('#moods .mood').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mood === emptyMood)))
}
$('#moods').replaceChildren(...MOOD_ORDER.map((mood) => h('button', {
  type: 'button', class: 'mood', 'data-mood': mood, title: MOOD_INFO[mood][1], 'aria-pressed': String(mood === emptyMood),
  onmouseenter: () => showMood(mood, false), onfocus: () => showMood(mood, false),
  onmouseleave: () => showMood(emptyMood, false), onblur: () => showMood(emptyMood, false),
  onclick: () => showMood(mood),
}, mascot({ size: 30, mood, label: MOOD_INFO[mood][1] }).el, h('span', { text: MOOD_INFO[mood][0] }))))

/* ================= boot ================= */
renderEnvSelect()
renderRequest()
renderSidebar()
renderQuick()
showRes('empty')
setFavicon('idle')
save()
