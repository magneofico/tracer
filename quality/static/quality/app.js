/* Playground for the Quality Gate API: builds the rules, posts to /api/check/, draws the result. */
(() => {
  const $ = (s) => document.querySelector(s)
  const CIRC = 2 * Math.PI * 52

  const PRESETS = {
    clean: [
      { id: 'BIZ-1001', name: 'Acme Trading', state: 'CA', revenue: 128000 },
      { id: 'BIZ-1002', name: 'Globex Foods', state: 'TX', revenue: 94500 },
      { id: 'BIZ-1003', name: 'Initech Labs', state: 'NY', revenue: 310250.5 },
      { id: 'BIZ-1004', name: 'Umbrella Supply', state: 'FL', revenue: 56000 },
      { id: 'BIZ-1005', name: 'Hooli Retail', state: 'WA', revenue: 87300 },
      { id: 'BIZ-1006', name: 'Stark Hardware', state: 'NV', revenue: 142900 },
    ],
    messy: [
      { id: 'BIZ-2001', name: 'Northwind Co', state: 'OR', revenue: 45000 },
      { id: 'BIZ-2002', name: 'Blue Harbor', state: 'ME', revenue: 72100 },
      { id: 'BIZ-2003', name: '  ', state: 'GA', revenue: 33000 },
      { id: 'BIZ-2004', name: 'Pine & Oak', state: 'CO', revenue: '61,000' },
      { id: 'BIZ-2005', name: 'Summit Goods', state: 'UT', revenue: 98000 },
      { id: 'BIZ-2006', name: 'Redline Auto', revenue: 120400 },
      { id: 'BIZ-2007', name: 'Lumen Studio', state: 'IL', revenue: 54700 },
      { id: 'BIZ-2008', name: 'Cedar Market', state: 'AZ', revenue: 40300 },
    ],
    broken: [
      { id: 3001, name: 'Echo Partners', state: 'TX' },
      { name: 'Nameless Ltd', state: 'CA', revenue: 'n/a' },
      { id: 'BIZ-3003', name: '', state: '', revenue: null },
      { id: 'BIZ-3004', name: 'Vertex', state: 'NY', revenue: 15000 },
      'not even an object',
    ],
  }

  const state = {
    required: ['id', 'name', 'state'],
    types: [
      ['id', 'str'],
      ['revenue', 'number'],
    ],
  }

  /* ---------- required-field chips ---------- */
  const chips = $('#req-chips')
  const reqInput = $('#req-input')
  function drawChips() {
    chips.querySelectorAll('.chip').forEach((c) => c.remove())
    state.required.forEach((f, i) => {
      const chip = document.createElement('span')
      chip.className = 'chip'
      chip.textContent = f
      const x = document.createElement('button')
      x.type = 'button'
      x.setAttribute('aria-label', `Remove ${f}`)
      x.textContent = '×'
      x.onclick = () => { state.required.splice(i, 1); drawChips(); schedule() }
      chip.append(x)
      chips.insertBefore(chip, reqInput)
    })
  }
  reqInput.addEventListener('keydown', (e) => {
    const v = reqInput.value.trim().replace(/,$/, '')
    if ((e.key === 'Enter' || e.key === ',') && v) {
      e.preventDefault()
      if (!state.required.includes(v)) state.required.push(v)
      reqInput.value = ''
      drawChips(); schedule()
    } else if (e.key === 'Enter') {
      e.preventDefault()
    } else if (e.key === 'Backspace' && !reqInput.value && state.required.length) {
      state.required.pop(); drawChips(); schedule()
    }
  })
  chips.addEventListener('click', () => reqInput.focus())

  /* ---------- type rules ---------- */
  const typesBox = $('#types')
  function drawTypes() {
    typesBox.innerHTML = ''
    state.types.forEach(([field, type], i) => {
      const row = document.createElement('div')
      row.className = 'type-row'
      const input = document.createElement('input')
      input.value = field
      input.placeholder = 'field'
      input.setAttribute('aria-label', 'Field name')
      input.oninput = () => { state.types[i][0] = input.value.trim(); schedule() }
      const sel = document.createElement('select')
      sel.setAttribute('aria-label', 'Expected type')
      for (const t of ['str', 'int', 'number', 'bool']) sel.add(new Option(t, t, false, t === type))
      sel.onchange = () => { state.types[i][1] = sel.value; schedule() }
      const del = document.createElement('button')
      del.type = 'button'
      del.textContent = '×'
      del.setAttribute('aria-label', `Remove type rule for ${field || 'field'}`)
      del.onclick = () => { state.types.splice(i, 1); drawTypes(); schedule() }
      row.append(input, sel, del)
      typesBox.append(row)
    })
  }
  $('#add-type').onclick = () => {
    state.types.push(['', 'str'])
    drawTypes()
    typesBox.lastElementChild.querySelector('input').focus()
  }

  /* ---------- threshold ---------- */
  const range = $('#threshold')
  const out = $('#threshold-out')
  function drawThreshold() {
    out.textContent = `${range.value}%`
    range.style.setProperty('--p', `${range.value}%`)
    $('#g-tick').style.transform = `rotate(${range.value * 3.6}deg)`
  }
  range.oninput = () => { drawThreshold(); schedule() }

  /* ---------- records + presets ---------- */
  const area = $('#records')
  const editor = area.parentElement
  const jsonError = $('#json-error')
  const segButtons = document.querySelectorAll('.seg button')
  function loadPreset(name) {
    area.value = JSON.stringify(PRESETS[name], null, 2)
    segButtons.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.preset === name)))
    run()
  }
  segButtons.forEach((b) => (b.onclick = () => loadPreset(b.dataset.preset)))
  area.addEventListener('input', () => {
    segButtons.forEach((b) => b.setAttribute('aria-selected', 'false'))
    schedule(700)
  })
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault()
      area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end')
    }
  })

  function parseRecords() {
    let data
    try {
      data = JSON.parse(area.value)
    } catch (err) {
      return { error: `Invalid JSON: ${err.message.replace(/^JSON\.parse: /, '')}` }
    }
    if (!Array.isArray(data)) data = [data]
    if (!data.length) return { error: 'Add at least one record.' }
    if (data.length > 5000) return { error: 'The playground takes up to 5,000 records.' }
    return { data }
  }

  /* ---------- run ---------- */
  let timer
  let controller
  function schedule(ms = 350) {
    clearTimeout(timer)
    timer = setTimeout(run, ms)
  }

  async function run() {
    clearTimeout(timer)
    const parsed = parseRecords()
    editor.classList.toggle('invalid', !!parsed.error)
    jsonError.textContent = parsed.error || ''
    if (parsed.error) return

    const field_types = Object.fromEntries(state.types.filter(([f]) => f))
    const body = {
      required_fields: state.required,
      field_types,
      threshold: Number(range.value),
      records: parsed.data,
    }

    controller?.abort()
    controller = new AbortController()
    const btn = $('#run')
    btn.classList.add('loading')
    try {
      const res = await fetch('/api/check/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      const json = await res.json()
      if (!res.ok) {
        const msg = Object.entries(json).map(([k, v]) => `${k}: ${[].concat(v).join(' ')}`).join(' · ')
        editor.classList.add('invalid')
        jsonError.textContent = msg || `Request failed (${res.status})`
        return
      }
      draw(json, parsed.data)
    } catch (err) {
      if (err.name !== 'AbortError') jsonError.textContent = 'Could not reach the API. Try again in a moment.'
    } finally {
      btn.classList.remove('loading')
    }
  }

  $('#rules').addEventListener('submit', (e) => { e.preventDefault(); run() })
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); run() }
  })

  /* ---------- draw result ---------- */
  function countUp(el, to, decimals = 0, suffix = '') {
    const from = parseFloat(el.dataset.v || 0)
    const start = performance.now()
    const dur = 700
    el.dataset.v = to
    const step = (now) => {
      const t = Math.min(1, (now - start) / dur)
      const k = 1 - Math.pow(1 - t, 3)
      el.textContent = (from + (to - from) * k).toFixed(decimals) + suffix
      if (t < 1) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }

  function preview(rec) {
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) return JSON.stringify(rec)
    return Object.entries(rec).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')
  }

  function draw(r, records) {
    const result = $('#result')
    const rate = parseFloat(r.pass_rate)
    const ok = r.gate_passed
    result.classList.toggle('is-ok', ok)
    result.classList.toggle('is-bad', !ok)

    $('#g-fill').style.strokeDashoffset = String(CIRC * (1 - rate / 100))
    countUp($('#rate'), rate, rate % 1 ? 1 : 0, '%')
    countUp($('#s-total'), r.total)
    countUp($('#s-passed'), r.passed)
    countUp($('#s-failed'), r.total - r.passed)
    $('#s-needs').textContent = `≥${parseFloat(r.threshold)}%`

    const status = $('#status')
    status.textContent = ok ? '200 · export open' : '409 · export blocked'
    status.className = `status ${ok ? 'ok' : 'bad'}`

    const verdict = $('#verdict')
    $('#verdict-title').textContent = ok ? 'Gate passed: data can ship' : 'Gate closed: export blocked'
    const gap = (parseFloat(r.threshold) - rate).toFixed(2)
    $('#verdict-sub').textContent = ok
      ? `${rate}% of records passed, meeting the ${parseFloat(r.threshold)}% threshold.`
      : `${rate}% passed, ${gap} points short of ${parseFloat(r.threshold)}%. Fix the failures below and run again.`
    verdict.classList.remove('flash'); void verdict.offsetWidth; verdict.classList.add('flash')

    const bars = $('#bars')
    const entries = Object.entries(r.failures)
    bars.innerHTML = ''
    if (!entries.length) {
      bars.innerHTML = '<li class="empty">No failures. Every record met the rules.</li>'
    } else {
      const max = Math.max(...entries.map(([, n]) => n))
      for (const [reason, n] of entries) {
        const li = document.createElement('li')
        li.className = 'bar'
        const kind = reason.split(':')[0]
        li.innerHTML = `<span class="bar-name"></span><span class="bar-track"><span class="bar-fill ${kind === 'type' ? 'type' : ''}"></span></span><span class="bar-n">${n}</span>`
        li.querySelector('.bar-name').textContent = reason
        li.title = `${reason}: ${n} record${n === 1 ? '' : 's'}`
        bars.append(li)
        requestAnimationFrame(() => requestAnimationFrame(() => {
          li.querySelector('.bar-fill').style.width = `${(n / max) * 100}%`
        }))
      }
    }

    const rows = $('#rows')
    rows.innerHTML = ''
    r.records.forEach(({ index, problems }) => {
      const li = document.createElement('li')
      li.className = 'row'
      li.style.animationDelay = `${Math.min(index, 30) * 25}ms`
      const i = document.createElement('span'); i.className = 'row-i'; i.textContent = String(index + 1).padStart(2, '0')
      const p = document.createElement('span'); p.className = 'row-preview'; p.textContent = preview(records[index]); p.title = p.textContent
      const tags = document.createElement('span'); tags.className = 'row-tags'
      if (!problems.length) {
        tags.innerHTML = '<span class="tag ok">pass</span>'
      } else {
        for (const prob of problems) {
          const t = document.createElement('span')
          const kind = prob.split(':')[0]
          t.className = `tag ${kind === 'type' ? 'type' : 'missing'}`
          t.textContent = prob
          tags.append(t)
        }
      }
      li.append(i, p, tags)
      rows.append(li)
    })
  }

  /* ---------- curl snippet ---------- */
  const origin = location.origin
  const curl = `curl -X POST ${origin}/api/check/ \\
  -H 'Content-Type: application/json' \\
  -d '{
    "required_fields": ["id", "name"],
    "threshold": 95,
    "records": [
      {"id": "1", "name": "Acme"},
      {"id": "2", "name": ""}
    ]
  }'`
  $('#curl-code').textContent = curl
  $('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(curl); $('#copy').textContent = 'Copied' }
    catch { $('#copy').textContent = 'Select & copy' }
    setTimeout(() => ($('#copy').textContent = 'Copy'), 1600)
  }

  drawChips()
  drawTypes()
  drawThreshold()
  loadPreset('messy')
})()
