/* No-code tests: each check reads one value from the response and compares it. */
import { query } from './jsonpath.js'

export const SUBJECTS = [
  ['status', 'Status code'],
  ['time', 'Response time (ms)'],
  ['header', 'Header'],
  ['json', 'JSON path'],
  ['body', 'Body text'],
  ['size', 'Size (bytes)'],
]
export const OPS = [
  ['eq', 'equals'],
  ['neq', 'does not equal'],
  ['lt', 'is less than'],
  ['gt', 'is greater than'],
  ['contains', 'contains'],
  ['exists', 'exists'],
  ['matches', 'matches regex'],
]
export const needsProp = (subject) => subject === 'header' || subject === 'json'

export const blankCheck = () => ({ subject: 'status', prop: '', op: 'eq', value: '200' })

function actual(check, res) {
  switch (check.subject) {
    case 'status': return { found: true, value: res.status }
    case 'time': return { found: true, value: Math.round(res.timings.total) }
    case 'size': return { found: true, value: res.size }
    case 'body': return { found: true, value: res.body }
    case 'header': {
      const hit = res.headers.find(([k]) => k.toLowerCase() === check.prop.trim().toLowerCase())
      return { found: !!hit, value: hit?.[1] }
    }
    case 'json': {
      if (res.json === undefined) return { found: false, value: undefined, error: 'The body is not JSON' }
      try {
        return query(res.json, check.prop || '$')
      } catch (e) {
        return { found: false, error: e.message }
      }
    }
  }
  return { found: false }
}

function coerce(expected, value) {
  if (typeof value === 'number') return Number(expected)
  if (typeof value === 'boolean') return expected === 'true'
  if (value === null) return expected === 'null' ? null : expected
  return expected
}

const show = (v) => (typeof v === 'string' ? JSON.stringify(v.length > 120 ? v.slice(0, 120) + '…' : v) : JSON.stringify(v))

export function label(check) {
  const subj = SUBJECTS.find(([k]) => k === check.subject)?.[1] ?? check.subject
  const op = OPS.find(([k]) => k === check.op)?.[1] ?? check.op
  const prop = needsProp(check.subject) ? ` ${check.prop || '$'}` : ''
  return `${subj}${prop} ${op}${check.op === 'exists' ? '' : ` ${check.value}`}`
}

export function run(check, res) {
  const a = actual(check, res)
  if (a.error) return { pass: false, detail: a.error }
  const v = a.value
  let pass = false
  switch (check.op) {
    case 'exists': pass = a.found && v !== undefined; break
    case 'eq': pass = a.found && (typeof v === 'object' && v !== null ? JSON.stringify(v) === check.value.trim() : v === coerce(check.value, v)); break
    case 'neq': pass = !(a.found && (typeof v === 'object' && v !== null ? JSON.stringify(v) === check.value.trim() : v === coerce(check.value, v))); break
    case 'lt': pass = a.found && Number(v) < Number(check.value); break
    case 'gt': pass = a.found && Number(v) > Number(check.value); break
    case 'contains':
      pass = a.found && (Array.isArray(v)
        ? v.some((x) => String(x) === check.value)
        : String(typeof v === 'object' ? JSON.stringify(v) : v).includes(check.value))
      break
    case 'matches':
      try { pass = a.found && new RegExp(check.value).test(String(v)) } catch { return { pass: false, detail: 'Invalid regex' } }
      break
  }
  return { pass, detail: a.found ? `Got ${show(v)}` : 'Not found in the response' }
}
