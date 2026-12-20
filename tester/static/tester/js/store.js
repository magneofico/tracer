/* Everything is saved in this browser's localStorage. Nothing leaves the machine except the request you send. */
import { uid } from './util.js'

const KEY = 'tracer:v1'
const VERSION = 2
const HISTORY_MAX = 60

export function blankRequest() {
  return {
    id: uid(),
    savedId: null,
    name: 'Untitled request',
    folder: '',
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: { type: 'none', json: '', text: '', form: [], graphql: { query: '', variables: '' } },
    auth: { type: 'none', token: '', username: '', password: '', key: 'X-API-Key', value: '', in: 'header' },
    tests: [],
    captures: [],
    settings: { mode: 'server', follow: true },
  }
}

function example(name, method, url, extra = {}) {
  const r = blankRequest()
  return { ...r, name, method, url, ...extra, body: { ...r.body, ...(extra.body || {}) }, id: uid(), example: true, folder: 'Examples' }
}

const status = (code) => ({ subject: 'status', prop: '', op: 'eq', value: String(code) })

function seeds() {
  return [
    example('Log in (saves {{token}})', 'POST', '{{baseUrl}}/demo/login/', {
      body: { type: 'json', json: '{\n  "username": "neo",\n  "password": "tracer"\n}' },
      tests: [status(200), { subject: 'json', prop: '$.access_token', op: 'exists', value: '' }],
      captures: [{ var: 'token', from: 'json', path: '$.access_token', on: true }],
    }),
    example('Bearer-protected route', 'GET', '{{baseUrl}}/demo/secure/', {
      auth: { ...blankRequest().auth, type: 'bearer', token: '{{token}}' },
      tests: [status(200), { subject: 'json', prop: '$.scopes', op: 'contains', value: 'users:read' }],
    }),
    example('List admin users', 'GET', '{{baseUrl}}/demo/users/?role=admin&limit=10', {
      params: [{ k: 'role', v: 'admin', on: true }, { k: 'limit', v: '10', on: true }],
      tests: [status(200), { subject: 'json', prop: '$.count', op: 'gt', value: '0' }, { subject: 'time', prop: '', op: 'lt', value: '1500' }],
    }),
    example('Create a user', 'POST', '{{baseUrl}}/demo/users/', {
      body: { type: 'json', json: '{\n  "name": "Neo Senyahan",\n  "email": "neo@example.com",\n  "role": "editor"\n}' },
      tests: [status(201), { subject: 'json', prop: '$.role', op: 'eq', value: 'editor' }],
    }),
    example('Echo headers and body', 'PATCH', '{{baseUrl}}/demo/echo/?source=tracer', {
      params: [{ k: 'source', v: 'tracer', on: true }],
      headers: [{ k: 'X-Request-ID', v: 'trace-123', on: true }],
      body: { type: 'json', json: '{\n  "hello": "world"\n}' },
      tests: [{ subject: 'json', prop: '$.headers.X-Request-Id', op: 'eq', value: 'trace-123' }],
    }),
    example('GraphQL: a country', 'POST', 'https://countries.trevorblades.com/', {
      body: { type: 'graphql', graphql: { query: 'query Country($code: ID!) {\n  country(code: $code) {\n    name\n    capital\n    emoji\n    currency\n  }\n}', variables: '{\n  "code": "PH"\n}' } },
      tests: [status(200), { subject: 'json', prop: '$.data.country.capital', op: 'eq', value: 'Manila' }],
    }),
    example('Slow response (800 ms)', 'GET', '{{baseUrl}}/demo/delay/800/', {
      tests: [{ subject: 'time', prop: '', op: 'lt', value: '1000' }],
    }),
    example('GitHub: django/django', 'GET', 'https://api.github.com/repos/django/django', {
      headers: [{ k: 'Accept', v: 'application/vnd.github+json', on: true }],
      tests: [status(200), { subject: 'json', prop: '$.stargazers_count', op: 'gt', value: '50000' }, { subject: 'header', prop: 'content-type', op: 'contains', value: 'json' }],
    }),
  ]
}

function seedEnvs() {
  const id = uid()
  return {
    activeId: id,
    list: [
      { id, name: 'Demo', vars: [{ k: 'baseUrl', v: location.origin, on: true }, { k: 'token', v: '', on: true }] },
    ],
  }
}

function migrate(data) {
  if ((data.version || 1) < 2) {
    // v2: folders, captures and two new examples (login with a token capture, GraphQL)
    for (const s of data.saved) if (s.example && !s.folder) s.folder = 'Examples'
    const names = new Set(data.saved.map((s) => s.name))
    const fresh = seeds().filter((s) => !names.has(s.name) && /Log in|GraphQL/.test(s.name))
    data.saved.unshift(...fresh)
    data.collapsed = data.collapsed || {}
  }
  data.version = VERSION
  return data
}

export function load() {
  let data = null
  try { data = JSON.parse(localStorage.getItem(KEY)) } catch { /* corrupted: start fresh */ }
  if (!data) {
    const saved = seeds()
    data = { version: VERSION, saved, history: [], envs: seedEnvs(), collapsed: {}, draft: { ...structuredClone(saved[0]), savedId: saved[0].id } }
  }
  migrate(data)
  // the demo base URL follows wherever Tracer is hosted
  for (const env of data.envs.list) {
    const base = env.vars.find((v) => v.k === 'baseUrl' && env.name === 'Demo')
    if (base && /^https?:\/\/(localhost|127\.0\.0\.1|[\w-]+\.vercel\.app)/.test(base.v)) base.v = location.origin
  }
  return data
}

export function persist(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data))
  } catch {
    // storage full: drop the oldest history and retry once
    data.history = data.history.slice(0, 10)
    try { localStorage.setItem(KEY, JSON.stringify(data)) } catch { /* give up quietly */ }
  }
}

export function pushHistory(data, request, outcome) {
  data.history.unshift({ id: uid(), at: Date.now(), request: structuredClone(request), ...outcome })
  data.history = data.history.slice(0, HISTORY_MAX)
}
