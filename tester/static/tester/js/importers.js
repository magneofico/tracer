/*
 * Import Postman collections (v2.0 / v2.1), OpenAPI 3 and Swagger 2 specs into Tracer requests,
 * and export saved requests as a Postman v2.1 collection.
 */
import { uid } from './util.js'
import { blankRequest } from './store.js'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

function req(fields) {
  const base = blankRequest()
  return {
    ...base,
    ...fields,
    id: uid(),
    body: { ...base.body, ...(fields.body || {}) },
    auth: { ...base.auth, ...(fields.auth || {}) },
  }
}

function paramsFromUrl(url) {
  const q = url.split('#')[0].split('?')[1]
  if (!q) return []
  return q.split('&').filter(Boolean).map((pair) => {
    const i = pair.indexOf('=')
    return i === -1 ? { k: pair, v: '', on: true } : { k: pair.slice(0, i), v: pair.slice(i + 1), on: true }
  })
}

/* ======================= detection ======================= */
export function detect(doc) {
  if (!doc || typeof doc !== 'object') return null
  if (typeof doc.openapi === 'string' && doc.paths) return 'openapi'
  if (doc.swagger === '2.0' && doc.paths) return 'swagger'
  if (doc.info && Array.isArray(doc.item)) return 'postman'
  if (doc.collection?.info && Array.isArray(doc.collection.item)) return 'postman-wrapped'
  if (doc.tracer && Array.isArray(doc.saved)) return 'tracer'
  return null
}

export function convert(doc, sourceUrl) {
  switch (detect(doc)) {
    case 'openapi': return fromOpenApi(doc, sourceUrl)
    case 'swagger': return fromSwagger(doc)
    case 'postman': return fromPostman(doc)
    case 'postman-wrapped': return fromPostman(doc.collection)
    case 'tracer': return { kind: 'Tracer backup', name: 'Tracer backup', requests: doc.saved.map((r) => ({ ...r, id: uid() })), env: null }
    default:
      throw new Error('Not a format Tracer knows. Paste a Postman collection, an OpenAPI 3 or Swagger 2 spec, or a cURL command.')
  }
}

/* ======================= Postman ======================= */
function postmanAuth(auth) {
  if (!auth || !auth.type || auth.type === 'noauth') return null
  const list = auth[auth.type]
  const get = (key) => {
    if (Array.isArray(list)) return list.find((x) => x.key === key)?.value ?? ''
    return list?.[key] ?? ''
  }
  if (auth.type === 'bearer') return { type: 'bearer', token: String(get('token')) }
  if (auth.type === 'basic') return { type: 'basic', username: String(get('username')), password: String(get('password')) }
  if (auth.type === 'apikey') return { type: 'apikey', key: String(get('key') || 'X-API-Key'), value: String(get('value')), in: get('in') === 'query' ? 'query' : 'header' }
  return null
}

function postmanUrl(url) {
  if (!url) return ''
  if (typeof url === 'string') return url
  if (url.raw) return url.raw
  const host = Array.isArray(url.host) ? url.host.join('.') : url.host || ''
  const path = Array.isArray(url.path) ? url.path.join('/') : url.path || ''
  const query = (url.query || []).filter((q) => !q.disabled).map((q) => `${q.key}=${q.value ?? ''}`).join('&')
  return `${url.protocol ? `${url.protocol}://` : ''}${host}${path ? `/${path}` : ''}${query ? `?${query}` : ''}`
}

function postmanBody(body) {
  if (!body || !body.mode || body.disabled) return { type: 'none' }
  if (body.mode === 'raw') {
    const raw = body.raw || ''
    const lang = body.options?.raw?.language
    let isJson = lang === 'json'
    if (!lang) { try { JSON.parse(raw); isJson = true } catch { /* plain text */ } }
    return isJson ? { type: 'json', json: raw } : { type: 'text', text: raw }
  }
  if (body.mode === 'urlencoded' || body.mode === 'formdata') {
    return {
      type: 'form',
      form: (body[body.mode] || []).filter((f) => f.type !== 'file').map((f) => ({ k: f.key, v: String(f.value ?? ''), on: !f.disabled })),
    }
  }
  if (body.mode === 'graphql') {
    return { type: 'graphql', graphql: { query: body.graphql?.query || '', variables: body.graphql?.variables || '' } }
  }
  return { type: 'none' }
}

function fromPostman(col) {
  const name = col.info?.name || 'Postman collection'
  const requests = []
  const walk = (items, path, inheritedAuth) => {
    for (const item of items || []) {
      const auth = item.auth || inheritedAuth
      if (Array.isArray(item.item)) {
        walk(item.item, [...path, item.name], auth)
        continue
      }
      const r = typeof item.request === 'string' ? { url: item.request, method: 'GET' } : item.request || {}
      const url = postmanUrl(r.url)
      const method = METHODS.includes((r.method || 'GET').toUpperCase()) ? r.method.toUpperCase() : 'GET'
      requests.push(req({
        name: item.name || `${method} ${url}`,
        folder: [name, ...path].join(' / '),
        method,
        url,
        params: paramsFromUrl(url),
        headers: (r.header || []).filter((x) => x.key).map((x) => ({ k: x.key, v: String(x.value ?? ''), on: !x.disabled })),
        body: postmanBody(r.body),
        auth: postmanAuth(r.auth || auth) || {},
      }))
    }
  }
  walk(col.item, [], col.auth)
  const vars = (col.variable || []).filter((v) => v.key).map((v) => ({ k: v.key, v: String(v.value ?? ''), on: !v.disabled }))
  return { kind: 'Postman collection', name, requests, env: vars.length ? { name, vars } : null }
}

/* ======================= OpenAPI / Swagger ======================= */
function resolveRef(spec, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return {}
  return ref.slice(2).split('/').reduce((node, part) => node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], spec) || {}
}
const deref = (spec, x) => (x && x.$ref ? resolveRef(spec, x.$ref) : x)

function exampleFrom(schema, spec, depth = 0, seen = new Set()) {
  if (!schema || depth > 7) return null
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return {}
    return exampleFrom(resolveRef(spec, schema.$ref), spec, depth + 1, new Set([...seen, schema.$ref]))
  }
  if (schema.example !== undefined) return schema.example
  if (schema.examples && Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0]
  if (schema.default !== undefined) return schema.default
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0]
  if (schema.allOf) {
    return Object.assign({}, ...schema.allOf.map((s) => exampleFrom(s, spec, depth + 1, seen)).filter((o) => o && typeof o === 'object'))
  }
  if (schema.oneOf || schema.anyOf) return exampleFrom((schema.oneOf || schema.anyOf)[0], spec, depth + 1, seen)
  let type = schema.type || (schema.properties ? 'object' : schema.items ? 'array' : 'string')
  if (Array.isArray(type)) type = type.find((t) => t !== 'null') || 'string'
  switch (type) {
    case 'object': {
      const out = {}
      for (const [k, v] of Object.entries(schema.properties || {})) {
        if (v.readOnly) continue
        out[k] = exampleFrom(v, spec, depth + 1, seen)
      }
      return out
    }
    case 'array': return [exampleFrom(schema.items, spec, depth + 1, seen)]
    case 'integer': return schema.minimum ?? 0
    case 'number': return schema.minimum ?? 0
    case 'boolean': return true
    default:
      return {
        'date-time': '2026-01-01T00:00:00Z', date: '2026-01-01', email: 'user@example.com',
        uuid: '00000000-0000-0000-0000-000000000000', uri: 'https://example.com', password: 'secret',
      }[schema.format] || 'string'
  }
}

function paramValue(p, spec) {
  if (p.example !== undefined) return String(p.example)
  if (p.examples) {
    const first = Object.values(p.examples)[0]
    const ex = deref(spec, first)?.value
    if (ex !== undefined) return String(ex)
  }
  const fromSchema = exampleFrom(p.schema || (p.type ? p : null), spec)
  return fromSchema === null || typeof fromSchema === 'object' || fromSchema === 'string' ? '' : String(fromSchema)
}

function securityAuth(spec, op, schemes) {
  const reqs = op.security ?? spec.security ?? []
  for (const entry of reqs) {
    for (const name of Object.keys(entry)) {
      const s = deref(spec, schemes?.[name])
      if (!s) continue
      if ((s.type === 'http' && /bearer/i.test(s.scheme || '')) || s.type === 'oauth2' || s.type === 'openIdConnect') return { auth: { type: 'bearer', token: '{{token}}' }, vars: ['token'] }
      if (s.type === 'http' && /basic/i.test(s.scheme || '')) return { auth: { type: 'basic', username: '{{username}}', password: '{{password}}' }, vars: ['username', 'password'] }
      if (s.type === 'basic') return { auth: { type: 'basic', username: '{{username}}', password: '{{password}}' }, vars: ['username', 'password'] }
      if (s.type === 'apiKey' && s.in !== 'cookie') return { auth: { type: 'apikey', key: s.name, value: '{{apiKey}}', in: s.in === 'query' ? 'query' : 'header' }, vars: ['apiKey'] }
    }
  }
  return { auth: null, vars: [] }
}

function buildOperations(spec, schemes, makeBody) {
  const title = spec.info?.title || 'API'
  const requests = []
  const varNames = new Set()
  for (const [path, item] of Object.entries(spec.paths || {})) {
    const shared = (item.parameters || []).map((p) => deref(spec, p))
    for (const method of Object.keys(item)) {
      const M = method.toUpperCase()
      if (!METHODS.includes(M)) continue
      const op = item[method] || {}
      const params = [...shared, ...(op.parameters || []).map((p) => deref(spec, p))]
      const byKey = new Map(params.map((p) => [`${p.in}:${p.name}`, p])) // operation overrides path-level
      const query = []
      const headers = []
      let url = `{{baseUrl}}${path.replace(/\{([^}]+)\}/g, (_, n) => { varNames.add(n); return `{{${n}}}` })}`
      for (const p of byKey.values()) {
        if (p.in === 'query') query.push({ k: p.name, v: paramValue(p, spec), on: !!p.required })
        else if (p.in === 'header' && !/^(accept|content-type|authorization)$/i.test(p.name)) headers.push({ k: p.name, v: paramValue(p, spec), on: !!p.required })
      }
      const on = query.filter((q) => q.on)
      if (on.length) url += `?${on.map((q) => `${q.k}=${q.v}`).join('&')}`
      const { auth, vars } = securityAuth(spec, op, schemes)
      vars.forEach((v) => varNames.add(v))
      requests.push(req({
        name: op.summary || op.operationId || `${M} ${path}`,
        folder: op.tags?.[0] ? `${title} / ${op.tags[0]}` : title,
        method: M,
        url,
        params: query,
        headers,
        body: makeBody(op, params),
        auth: auth || {},
      }))
    }
  }
  return { requests, varNames }
}

function fromOpenApi(spec, sourceUrl) {
  const title = spec.info?.title || 'API'
  const server = spec.servers?.[0]
  let baseUrl = server?.url || '/'
  for (const [name, v] of Object.entries(server?.variables || {})) baseUrl = baseUrl.replace(`{${name}}`, v.default ?? '')
  if (!/^https?:\/\//i.test(baseUrl)) {
    try { baseUrl = new URL(baseUrl, sourceUrl || 'https://api.example.com').href } catch { /* keep as is */ }
  }
  baseUrl = baseUrl.replace(/\/$/, '')

  const makeBody = (op) => {
    const rb = deref(spec, op.requestBody)
    const content = rb?.content || {}
    const jsonType = Object.keys(content).find((t) => /json/i.test(t))
    if (jsonType) {
      const media = content[jsonType]
      let ex = media.example
      if (ex === undefined && media.examples) ex = deref(spec, Object.values(media.examples)[0])?.value
      if (ex === undefined) ex = exampleFrom(media.schema, spec)
      return { type: 'json', json: JSON.stringify(ex ?? {}, null, 2) }
    }
    const formType = Object.keys(content).find((t) => /x-www-form-urlencoded|form-data/i.test(t))
    if (formType) {
      const schema = deref(spec, content[formType].schema) || {}
      return { type: 'form', form: Object.entries(schema.properties || {}).map(([k, v]) => ({ k, v: String(exampleFrom(v, spec) ?? ''), on: true })) }
    }
    return { type: 'none' }
  }
  const { requests, varNames } = buildOperations(spec, spec.components?.securitySchemes, makeBody)
  return {
    kind: `OpenAPI ${spec.openapi}`,
    name: title,
    requests,
    env: { name: title, vars: [{ k: 'baseUrl', v: baseUrl, on: true }, ...[...varNames].map((k) => ({ k, v: '', on: true }))] },
  }
}

function fromSwagger(spec) {
  const title = spec.info?.title || 'API'
  const scheme = spec.schemes?.includes('https') ? 'https' : spec.schemes?.[0] || 'https'
  const baseUrl = `${scheme}://${spec.host || 'api.example.com'}${spec.basePath || ''}`.replace(/\/$/, '')
  const makeBody = (op, params) => {
    const bodyParam = params.find((p) => p.in === 'body')
    if (bodyParam) return { type: 'json', json: JSON.stringify(exampleFrom(bodyParam.schema, spec) ?? {}, null, 2) }
    const form = params.filter((p) => p.in === 'formData' && p.type !== 'file')
    if (form.length) return { type: 'form', form: form.map((p) => ({ k: p.name, v: paramValue(p, spec), on: !!p.required })) }
    return { type: 'none' }
  }
  const { requests, varNames } = buildOperations(spec, spec.securityDefinitions, makeBody)
  return {
    kind: 'Swagger 2.0',
    name: title,
    requests,
    env: { name: title, vars: [{ k: 'baseUrl', v: baseUrl, on: true }, ...[...varNames].map((k) => ({ k, v: '', on: true }))] },
  }
}

/* ======================= export ======================= */
function toPostmanItem(r) {
  const request = {
    method: r.method,
    header: r.headers.filter((x) => x.k).map((x) => ({ key: x.k, value: x.v, disabled: x.on === false || undefined })),
    url: { raw: r.url },
  }
  const b = r.body
  if (b.type === 'json') request.body = { mode: 'raw', raw: b.json, options: { raw: { language: 'json' } } }
  else if (b.type === 'text') request.body = { mode: 'raw', raw: b.text }
  else if (b.type === 'form') request.body = { mode: 'urlencoded', urlencoded: b.form.map((f) => ({ key: f.k, value: f.v, disabled: f.on === false || undefined })) }
  else if (b.type === 'graphql') request.body = { mode: 'graphql', graphql: { query: b.graphql?.query || '', variables: b.graphql?.variables || '' } }
  const a = r.auth
  if (a.type === 'bearer') request.auth = { type: 'bearer', bearer: [{ key: 'token', value: a.token, type: 'string' }] }
  if (a.type === 'basic') request.auth = { type: 'basic', basic: [{ key: 'username', value: a.username }, { key: 'password', value: a.password }] }
  if (a.type === 'apikey') request.auth = { type: 'apikey', apikey: [{ key: 'key', value: a.key }, { key: 'value', value: a.value }, { key: 'in', value: a.in }] }
  return { name: r.name, request }
}

export function toPostman(saved, envVars = []) {
  const top = []
  const folders = new Map()
  for (const r of saved) {
    const item = toPostmanItem(r)
    if (!r.folder) { top.push(item); continue }
    if (!folders.has(r.folder)) folders.set(r.folder, [])
    folders.get(r.folder).push(item)
  }
  return {
    info: {
      _postman_id: uid(),
      name: 'Tracer export',
      description: 'Exported from Tracer',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: [...top, ...[...folders].map(([name, item]) => ({ name, item }))],
    variable: envVars.filter((v) => v.k).map((v) => ({ key: v.k, value: v.v })),
  }
}
