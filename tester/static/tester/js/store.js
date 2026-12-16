/* Everything is saved in this browser's localStorage. Nothing leaves the machine except the request you send. */
import { uid } from './util.js'

const KEY = 'tracer:v1'
const HISTORY_MAX = 60

export function blankRequest() {
  return {
    id: uid(),
    savedId: null,
    name: 'Untitled request',
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: { type: 'none', json: '', text: '', form: [] },
    auth: { type: 'none', token: '', username: '', password: '', key: 'X-API-Key', value: '', in: 'header' },
    tests: [],
    settings: { mode: 'server', follow: true },
  }
}

function example(name, method, url, extra = {}) {
  const r = blankRequest()
  return { ...r, name, method, url, ...extra, id: uid(), example: true }
}

const status = (code) => ({ subject: 'status', prop: '', op: 'eq', value: String(code) })

function seeds() {
  return [
    example('List admin users', 'GET', '{{baseUrl}}/demo/users/?role=admin&limit=10', {
      params: [{ k: 'role', v: 'admin', on: true }, { k: 'limit', v: '10', on: true }],
      tests: [status(200), { subject: 'json', prop: '$.count', op: 'gt', value: '0' }, { subject: 'time', prop: '', op: 'lt', value: '1500' }],
    }),
    example('Create a user', 'POST', '{{baseUrl}}/demo/users/', {
      body: { type: 'json', json: '{\n  "name": "Neo Senyahan",\n  "email": "neo@example.com",\n  "role": "editor"\n}', text: '', form: [] },
      tests: [status(201), { subject: 'json', prop: '$.role', op: 'eq', value: 'editor' }],
    }),
    example('Bearer-protected route', 'GET', '{{baseUrl}}/demo/secure/', {
      auth: { ...blankRequest().auth, type: 'bearer', token: '{{token}}' },
      tests: [status(200), { subject: 'json', prop: '$.scopes', op: 'contains', value: 'users:read' }],
    }),
    example('Echo headers and body', 'PATCH', '{{baseUrl}}/demo/echo/?source=tracer', {
      params: [{ k: 'source', v: 'tracer', on: true }],
      headers: [{ k: 'X-Request-ID', v: 'trace-123', on: true }],
      body: { type: 'json', json: '{\n  "hello": "world"\n}', text: '', form: [] },
      tests: [{ subject: 'json', prop: '$.headers.X-Request-Id', op: 'eq', value: 'trace-123' }],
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
      { id, name: 'Demo', vars: [{ k: 'baseUrl', v: location.origin, on: true }, { k: 'token', v: 'demo-token', on: true }] },
    ],
  }
}

export function load() {
  let data = null
  try { data = JSON.parse(localStorage.getItem(KEY)) } catch { /* corrupted: start fresh */ }
  if (!data) {
    const saved = seeds()
    data = { saved, history: [], envs: seedEnvs(), draft: { ...structuredClone(saved[0]), savedId: saved[0].id } }
  }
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
