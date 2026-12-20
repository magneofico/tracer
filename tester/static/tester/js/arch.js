/*
 * Tracer architecture page: a workflow-style diagram of every part of Tracer,
 * a detail drawer with a plain-words explanation, an animated request trace,
 * plus the stack list and a glossary. No framework: data below, DOM built by hand.
 */
import { mascot } from './mascot.js'

const REPO = 'https://github.com/magneofico/tracer/blob/main/'

/* ---------------------------------------------------------------- icons (24px, stroked) */
const ICONS = {
  send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="2.5"/><path d="M4 5.5v6c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-6M4 11.5v6c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-6"/>',
  swap: '<path d="M7 4 3 8l4 4M3 8h13M17 12l4 4-4 4M21 16H8"/>',
  braces: '<path d="M8 3H7a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-1"/>',
  sparkle: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3ZM19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7L19 16Z"/>',
  triangle: '<path d="M12 4 21 20H3L12 4Z"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="1"/><rect x="3" y="13" width="18" height="7" rx="1"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  gauge: '<path d="M4.9 19a9 9 0 1 1 14.2 0"/><path d="m12 13 4-4"/>',
  shield: '<path d="M12 21s7-3.5 7-9.5V5.5L12 3 5 5.5v6C5 17.5 12 21 12 21Z"/><path d="m9 12 2 2 4-4"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8l-5-5Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4.4l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.5 1.5"/><path d="M14 10a4.5 4.5 0 0 0-6.4-.4l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.5-1.5"/>',
  check: '<path d="m9 11 3 3 9-9"/><path d="M20 12.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 6-7"/>',
  branch: '<circle cx="6" cy="18" r="2.5"/><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5a7 7 0 0 1-7 7H8.5"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6l3.5-7Z"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  bad: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
}
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`

/* ---------------------------------------------------------------- the parts */
const COLS = {
  web: { label: 'In the browser', tone: 'green', where: 'Browser app' },
  srv: { label: 'On the server', tone: 'blue', where: 'Django server' },
  cli: { label: 'In the terminal and CI', tone: 'purple', where: 'tracer CLI' },
}

const NODES = [
  // ---- top
  {
    id: 'root', kind: 'root', icon: 'send', title: 'You send a request',
    short: 'Triggered when you press Send, run a collection, or type tracer run',
    where: 'Start',
    plain: 'Everything in Tracer starts with one request: a method (GET, POST …), a URL, some headers and maybe a body. You can send it from the website, or save it in a file and send it from a terminal. Both paths end up in the same request engine, so the timings and test results mean the same thing everywhere.',
    used: [['HTTP', 'The language browsers and APIs use to talk to each other.']],
    files: ['README.md'],
  },

  // ---- browser
  {
    id: 'w-edit', col: 'web', icon: 'edit', color: 'orange', title: 'Request editor',
    short: 'Where you type the URL, headers and body. {{variables}} are filled in before sending',
    built: 'Vanilla JavaScript', tags: ['main.js', 'curl.js'],
    plain: 'This is the form you fill in. Paste a cURL command and it splits it into the right fields for you. Before anything is sent, every {{name}} in the request is replaced with its value from the active environment, so the same request can point at your laptop, staging or production.',
    used: [
      ['JavaScript ES modules', 'Plain JavaScript split into small files the browser loads directly. No React, no build step.'],
      ['cURL parser', 'Reads a copied curl command and turns it into method, URL, headers and body.'],
    ],
    files: ['tester/static/tester/js/main.js', 'tester/static/tester/js/curl.js', 'tester/templates/tester/index.html'],
  },
  {
    id: 'w-store', col: 'web', icon: 'db', color: 'teal', title: 'Saved in your browser',
    short: 'Requests, history and environments stay on this device. No sign-in',
    built: 'localStorage', tags: ['store.js', 'no database'],
    plain: 'Tracer has no accounts and no database. Your saved requests, history and environments are kept in your own browser (localStorage), like a notebook that never leaves your computer. Only the request you choose to send goes out.',
    used: [['localStorage', 'A small key-value store every browser has, private to this site and this device.']],
    files: ['tester/static/tester/js/store.js'],
  },
  {
    id: 'w-io', col: 'web', icon: 'swap', color: 'blue', title: 'Import and export',
    short: 'Reads Postman, OpenAPI, Swagger and cURL. Writes code and Tracer folders',
    built: 'JavaScript + Django', tags: ['importers.js', 'codegen.js'],
    plain: 'Bring your existing work in: a Postman collection, an OpenAPI or Swagger file, or a Tracer folder from git. Take it out again as a Postman file, a Tracer folder (zip) for the CLI, or as ready-to-paste code in curl, JavaScript fetch, Python or HTTPie.',
    used: [
      ['Importers', 'Convert Postman v2, OpenAPI 3 and Swagger 2 into Tracer requests in the browser.'],
      ['Code generator', 'Writes the same request as curl, fetch, Python requests or HTTPie.'],
      ['/api/parse/ and /api/collection/', 'Server endpoints that read YAML safely and build or unpack Tracer zips.'],
    ],
    files: ['tester/static/tester/js/importers.js', 'tester/static/tester/js/codegen.js', 'tester/views.py'],
  },
  {
    id: 'w-look', col: 'web', icon: 'sparkle', color: 'pink', title: 'Look and feel',
    short: 'White and light-gray UI, ⌘K command palette, and the cloud mascot',
    built: 'Hand-written CSS', tags: ['app.css', 'mascot.js', 'palette.js'],
    plain: 'The interface is plain HTML and CSS: white and light gray, the Geist fonts, light and dark themes. Press ⌘K to search every action. The cloud mascot follows your pointer and changes mood with the result: sunny for success, a moon for errors.',
    used: [
      ['CSS', 'All styling, including the dark theme and the 90% zoom on large screens.'],
      ['Geist and Geist Mono', 'The fonts, loaded from Google Fonts.'],
      ['SVG', 'The mascot is drawn in SVG and animated with CSS.'],
    ],
    files: ['tester/static/tester/css/app.css', 'tester/static/tester/js/mascot.js', 'tester/static/tester/js/palette.js'],
  },
  {
    id: 'w-view', col: 'web', icon: 'braces', color: 'purple', title: 'Response viewer and tests',
    short: 'A clickable JSON tree, the timing waterfall, and no-code tests',
    built: 'Vanilla JavaScript', tags: ['jsonview.js', 'checks.js', 'jsonpath.js'],
    plain: 'When the answer comes back you see the status, the headers, the body as a tree you can fold, and a bar chart of where the time went. Click any value to test it or save it into a variable for the next request (that is how a login token gets reused).',
    used: [
      ['JSON tree', 'Draws big responses quickly by only building the parts you open.'],
      ['JSONPath', 'A short way to point at a value, like $.user.email.'],
      ['Checks', 'Simple tests such as status == 200 or time < 500, with no code.'],
    ],
    files: ['tester/static/tester/js/jsonview.js', 'tester/static/tester/js/checks.js', 'tester/static/tester/js/jsonpath.js'],
  },

  // ---- server
  {
    id: 's-host', col: 'srv', icon: 'triangle', color: 'slate', title: 'Hosted on Vercel',
    short: 'Serverless Python. Static files served by WhiteNoise. No database',
    built: 'Vercel', tags: ['vercel.json', 'wsgi.py'],
    plain: 'The Django app runs as a serverless function on Vercel: it wakes up when a request arrives, and you pay nothing while it sleeps. Pushing to GitHub deploys a new version automatically. Because nothing is stored on the server, there is no database to run.',
    used: [
      ['Vercel (@vercel/python)', 'Runs Django on demand and gives it the tracer-http.vercel.app address.'],
      ['WhiteNoise', 'Lets Django serve its own CSS, JavaScript and images, compressed.'],
      ['WSGI', 'The standard plug that connects a Python web app to a web server.'],
    ],
    files: ['vercel.json', 'config/wsgi.py', 'config/settings.py'],
  },
  {
    id: 's-api', col: 'srv', icon: 'server', color: 'blue', title: 'Django REST API',
    short: 'Receives the request as JSON and checks every field',
    built: 'Django REST Framework', tags: ['views.py', 'serializers.py'],
    plain: 'The browser cannot time someone else\'s server, and many APIs block browsers anyway (CORS). So the browser hands the request to Tracer\'s server at POST /api/send/. A serializer checks it first: a valid method, a URL that isn\'t too long, at most 100 headers.',
    used: [
      ['Django 4.2', 'The Python web framework: URLs, views, settings and security headers.'],
      ['Django REST Framework', 'Adds JSON endpoints and serializers that validate input.'],
      ['Demo API', 'Practice endpoints under /demo/ (login, users, echo, delay) so you can try Tracer straight away.'],
    ],
    files: ['tester/views.py', 'tester/serializers.py', 'tester/urls.py', 'tester/demo.py'],
  },
  {
    id: 's-rate', col: 'srv', icon: 'gauge', color: 'amber', title: 'Rate limit',
    short: '60 requests a minute per visitor, so nobody can flood the server',
    built: 'Django cache', tags: ['views.py'],
    plain: 'Each visitor gets 60 requests a minute. The server keeps a tiny counter per IP address in memory, and once it passes the limit you get a friendly "wait a minute" instead of the request being sent.',
    used: [['Django cache (local memory)', 'A fast in-memory counter that forgets itself after a minute.']],
    files: ['tester/views.py', 'config/settings.py'],
  },
  {
    id: 's-guard', col: 'srv', icon: 'shield', color: 'green', title: 'Safety gate (SSRF guard)',
    short: 'Refuses private, loopback and cloud-metadata addresses',
    built: 'Python ipaddress', tags: ['engine.py'],
    plain: 'A public tool that fetches any URL could be tricked into reaching places it shouldn\'t, like the hosting company\'s internal network. Tracer looks up the address first, refuses anything private or internal, and then connects to exactly the IP it checked, so a DNS trick can\'t swap it at the last second.',
    used: [
      ['ipaddress', 'Python\'s built-in tool for telling private addresses from public ones.'],
      ['Pinned connect', 'The socket connects to the checked IP, which blocks DNS rebinding.'],
      ['Size and time caps', 'Responses over 5 MB are cut off and slow servers time out.'],
    ],
    files: ['tracerkit/engine.py'],
  },
  {
    id: 's-engine', col: 'srv', icon: 'bolt', color: 'orange', title: 'Request engine',
    short: 'Opens the connection itself and times DNS, TCP, TLS, wait and download',
    built: 'Python standard library', tags: ['tracerkit/engine.py'],
    plain: 'Instead of using a ready-made HTTP library, the engine does each step by hand so it can put a stopwatch on each one: find the server\'s address (DNS), connect (TCP), set up encryption (TLS), wait for the first byte, then download. It also reads the TLS certificate. The same file powers the website and the CLI.',
    used: [
      ['socket', 'Opens the raw network connection.'],
      ['ssl', 'Adds HTTPS encryption and reads the certificate.'],
      ['http.client', 'Writes the request and reads the response.'],
    ],
    files: ['tracerkit/engine.py', 'tester/engine.py'],
  },

  // ---- cli
  {
    id: 'c-files', col: 'cli', icon: 'file', color: 'teal', title: 'Collection files',
    short: 'One YAML file per request, folders as folders, kept in git',
    built: 'PyYAML', tags: ['collection.py', 'tracer.yaml'],
    plain: 'A collection is just a folder: one small text file per request, and an environments folder for values like baseUrl. Because they are plain files, they live in git next to your code, and changes show up as readable diffs in pull requests. Typos get a helpful message, like "did you mean tests?".',
    used: [
      ['YAML', 'A tidy text format for settings, easier to read than JSON.'],
      ['PyYAML (safe loader)', 'Reads YAML without running code, with a guard against "billion laughs" files.'],
    ],
    files: ['tracerkit/collection.py', 'examples/api-tests/tracer.yaml', 'examples/api-tests/auth/log-in.yaml'],
  },
  {
    id: 'c-run', col: 'cli', icon: 'link', color: 'purple', title: 'Runner and chaining',
    short: 'Runs requests in order and passes saved values to the next one',
    built: 'Python', tags: ['runner.py', 'cli.py'],
    plain: 'tracer run sends the requests one after another. Values are filled in from, in order: things captured earlier in the run, --var flags, the environment file, then your shell. That last one is how secrets stay out of git. If the login request captures a token, every later request can use {{token}}.',
    used: [
      ['argparse', 'Python\'s built-in tool for commands and flags (run, send, init, ls).'],
      ['Dynamic values', '{{$uuid}}, {{$timestamp}} and {{$randomInt}} give fresh values each run.'],
    ],
    files: ['tracerkit/runner.py', 'tracerkit/cli.py'],
  },
  {
    id: 'c-checks', col: 'cli', icon: 'check', color: 'green', title: 'Checks',
    short: 'The same tests as the browser, one line each',
    built: 'Python', tags: ['checks.py', 'jsonpath.py'],
    plain: 'Tests are short sentences: status == 200, time < 1500, $.items[0].id exists. They follow exactly the same rules as the browser version (a Python copy of the same logic), so a test that passes in the website passes in CI too.',
    used: [['JSONPath (Python port)', 'The same $.path syntax as the browser, rewritten in Python.']],
    files: ['tracerkit/checks.py', 'tracerkit/jsonpath.py'],
  },
  {
    id: 'c-report', col: 'cli', icon: 'chart', color: 'blue', title: 'Reports',
    short: 'Live terminal output, JUnit XML, JSON and GitHub annotations',
    built: 'Python', tags: ['report.py'],
    plain: 'Results print as they happen, with a reason under anything that failed. The same results can be saved as JUnit XML (which almost every CI tool can display) or JSON. On GitHub, a failure is pinned to the exact request file, and a summary table is added to the job page.',
    used: [
      ['xml.etree', 'Python\'s built-in XML writer, used for JUnit reports.'],
      ['Exit codes', '0 means everything passed, 1 means something failed, 2 means a mistake in the command or files.'],
    ],
    files: ['tracerkit/report.py'],
  },
  {
    id: 'c-ci', col: 'cli', icon: 'branch', color: 'slate', title: 'GitHub Actions',
    short: '55 tests plus the example collection on every push',
    built: 'GitHub Actions', tags: ['ci.yml', 'pyproject.toml'],
    plain: 'Every push runs Tracer\'s own 55 tests, checks the JavaScript, then installs the CLI the way a user would and runs the example collection against a live dev server. If anything breaks, the commit gets a red cross before it can reach users.',
    used: [
      ['GitHub Actions', 'Runs the checks on GitHub\'s machines for every push and pull request.'],
      ['pyproject.toml', 'Makes the CLI installable with pip install and adds the tracer command.'],
      ['Django test runner', 'Runs the engine, SSRF, API, collection and CLI tests.'],
    ],
    files: ['.github/workflows/ci.yml', 'pyproject.toml', 'tracerkit/tests/test_runner_cli.py'],
  },

  // ---- bottom
  {
    id: 'resp', kind: 'merge', icon: 'inbox', title: 'Response comes back',
    short: 'Status, headers, body and a timing waterfall',
    where: 'Result',
    plain: 'Whichever way the request was sent, you get the same thing back: the status code, the headers, the body, its size, and how long each phase took. The browser draws it; the CLI prints it.',
    used: [['Result object', 'One shape for every response, shared by the website and the CLI.']],
    files: ['tracerkit/engine.py', 'tracerkit/runner.py'],
  },
  { id: 'p-check', kind: 'decision', title: 'Do the checks pass?' },
  {
    id: 'pass', kind: 'end', tone: 'ok', icon: 'ok', title: 'Passed',
    short: 'Green ticks in the browser, exit code 0 in CI',
    where: 'Outcome',
    plain: 'Every test passed. In the browser the tests turn green and the mascot gets its sun. In CI the run ends with exit code 0, so the job is green.',
    used: [['Exit code 0', 'How a program tells CI "all good".']],
    files: ['tracerkit/cli.py'],
  },
  {
    id: 'fail', kind: 'end', tone: 'bad', icon: 'bad', title: 'Failed',
    short: 'Shows which check failed and why; exit 1 fails the job',
    where: 'Outcome',
    plain: 'At least one test failed. Tracer shows which one and what it actually got (for example "expected 200, got 401"). In CI the run ends with exit code 1, which turns the job red and blocks the pull request until it\'s fixed.',
    used: [['Exit code 1', 'How a program tells CI "something is wrong".']],
    files: ['tracerkit/report.py'],
  },
]
const BY_ID = Object.fromEntries(NODES.map((n) => [n.id, n]))

/* ---------------------------------------------------------------- the wiring */
const colIds = (col) => NODES.filter((n) => n.col === col).map((n) => n.id)

function edges(mobile) {
  const out = []
  const add = (from, to, kind = 'line', label = '') => out.push({ id: `${from}${kind === 'dash' ? '~' : '>'}${to}`, from, to, kind, label })
  const cols = Object.keys(COLS)
  if (mobile) {
    // one long column: root, then each group in turn, then the result
    let prev = 'root'
    for (const c of cols) {
      add(prev, `p-${c}`)
      const ids = colIds(c)
      add(`p-${c}`, ids[0])
      ids.slice(1).forEach((id, i) => add(ids[i], id))
      prev = ids[ids.length - 1]
    }
    add(prev, 'resp')
  } else {
    for (const c of cols) {
      add('root', `p-${c}`)
      const ids = colIds(c)
      add(`p-${c}`, ids[0])
      ids.slice(1).forEach((id, i) => add(ids[i], id))
      add(ids[ids.length - 1], 'resp')
    }
    add('w-edit', 's-api', 'dash', 'POST /api/send/')
    add('c-run', 's-engine', 'dash', 'same engine, no server')
  }
  add('resp', 'p-check')
  add('p-check', 'pass')
  add('p-check', 'fail')
  return out
}

/* ---------------------------------------------------------------- the traces */
const TRACES = {
  web: [
    { path: ['root>p-web', 'p-web>w-edit'], focus: 'w-edit', text: 'You press Send. The editor swaps every {{variable}} for its value from the active environment.' },
    { path: ['w-edit~s-api'], focus: 's-api', text: 'The browser hands the finished request to Tracer\'s server as JSON (POST /api/send/). A serializer checks every field.' },
    { path: ['s-api>s-rate'], focus: 's-rate', text: 'The server checks you haven\'t sent more than 60 requests this minute.' },
    { path: ['s-rate>s-guard'], focus: 's-guard', text: 'The safety gate looks up the address and refuses private or internal ones, then pins the IP it checked.' },
    { path: ['s-guard>s-engine'], focus: 's-engine', text: 'The engine connects by hand and times each step: DNS, TCP, TLS, waiting for the first byte, download.' },
    { path: ['s-engine>resp'], focus: 'resp', also: ['w-view'], text: 'The response and its timings go back to the browser, which shows the body as a tree and a waterfall of the timings.' },
    { path: ['resp>p-check'], focus: 'p-check', also: ['w-view'], text: 'Your tests run on the response: status == 200, $.token exists, and so on.' },
    { path: ['p-check>pass'], focus: 'pass', text: 'All green, and the mascot gets its sun. A failed test would say exactly what it expected and what it got.' },
  ],
  cli: [
    { path: ['root>p-cli', 'p-cli>c-files'], focus: 'c-files', text: 'In CI, tracer run reads the collection: one YAML file per request, plus the environment you picked with -e.' },
    { path: ['c-files>c-run'], focus: 'c-run', text: 'The runner orders the requests and fills in variables. Secrets come from the CI job\'s environment, never from git.' },
    { path: ['c-run~s-engine'], focus: 's-engine', text: 'It calls the very same engine as the website, directly in Python, with no server in between.' },
    { path: ['s-engine>resp'], focus: 'resp', text: 'The response comes back with its timings. A captured value, like a login token, is saved for the next request.' },
    { path: [], focus: 'c-checks', text: 'The checks written in the file run, with the same rules as in the browser.' },
    { path: ['c-checks>c-report'], focus: 'c-report', text: 'Results print live, and can be saved as JUnit XML or JSON for the CI dashboard.' },
    { path: ['c-report>c-ci'], focus: 'c-ci', text: 'On GitHub, a failure is pinned to the request file that failed, and a summary table is added to the job.' },
    { path: ['resp>p-check', 'p-check>fail'], focus: 'fail', text: 'If any check fails, the run exits with code 1: the job turns red and the pull request waits for a fix.' },
  ],
}

/* ---------------------------------------------------------------- stack + glossary data */
const STACK = [
  {
    layer: 'Browser app', tone: 'green', items: [
      ['HTML and CSS', 'Hand-written. White and light gray, a dark theme, 90% zoom on big screens.'],
      ['JavaScript (ES modules)', 'Twelve small modules loaded straight by the browser. No framework and no build step.'],
      ['localStorage', 'Keeps your requests, history and environments on your own device.'],
      ['Geist and Geist Mono', 'The fonts, from Google Fonts.'],
      ['SVG', 'Icons and the animated cloud mascot.'],
    ],
  },
  {
    layer: 'Server', tone: 'blue', items: [
      ['Python 3', 'The language for the server, the engine and the CLI.'],
      ['Django 4.2', 'Web framework: URLs, views, templates, security headers.'],
      ['Django REST Framework', 'JSON endpoints and serializers that validate input.'],
      ['WhiteNoise', 'Serves the static files from Django itself.'],
      ['socket, ssl, http.client, ipaddress', 'The standard library pieces the engine and the SSRF guard are built from.'],
      ['Django cache', 'In-memory counters for the rate limit.'],
    ],
  },
  {
    layer: 'CLI (tracerkit)', tone: 'purple', items: [
      ['tracerkit package', 'Engine, collections, runner, checks and reports in one installable package.'],
      ['PyYAML', 'Reads and writes collection files, with a safe loader.'],
      ['argparse', 'The tracer command and its flags.'],
      ['xml.etree', 'Writes JUnit XML reports.'],
      ['pyproject.toml', 'pip install support and the tracer command.'],
    ],
  },
  {
    layer: 'Hosting and quality', tone: 'slate', items: [
      ['Vercel', 'Runs Django as a serverless function and deploys on every push.'],
      ['GitHub', 'Source code, at magneofico/tracer.'],
      ['GitHub Actions', '55 tests, a JavaScript syntax check, and the example collection on every push.'],
    ],
  },
]

const GLOSSARY = [
  ['API', 'A way for programs to talk to each other. You send a request, it sends back a response.'],
  ['HTTP request', 'One message to a server: a method (GET, POST …), a URL, headers and sometimes a body.'],
  ['Endpoint', 'One URL of an API that does one job, like /users/.'],
  ['JSON', 'The most common text format for API data: { "name": "Neo" }.'],
  ['YAML', 'A tidier text format for settings. Tracer collections are written in it.'],
  ['DNS', 'The internet\'s phone book: turns a name like example.com into an IP address.'],
  ['TCP', 'The step where your computer and the server open a reliable connection.'],
  ['TLS / HTTPS', 'The encryption step that keeps the connection private and proves the server is who it says.'],
  ['TTFB', 'Time to first byte: how long the server thinks before it starts answering.'],
  ['Timing waterfall', 'A bar chart of a request\'s phases, so you can see where the time went.'],
  ['CORS', 'A browser rule that stops one site reading another site\'s responses unless it allows it.'],
  ['SSRF', 'Server-side request forgery: tricking a server into fetching something private for you. Tracer blocks it.'],
  ['DNS rebinding', 'A trick where a name points somewhere safe when checked, then somewhere private when used.'],
  ['Rate limit', 'A cap on how many requests one visitor can send in a period of time.'],
  ['Serializer', 'Code that checks incoming data is the right shape before it is used.'],
  ['Variable', 'A {{name}} placeholder that is filled in when the request is sent.'],
  ['Environment', 'A set of variable values, like local, staging or production.'],
  ['Capture / chaining', 'Saving a value from one response (like a token) to use in the next request.'],
  ['JSONPath', 'A short way to point at a value in JSON, like $.items[0].id.'],
  ['Collection', 'A group of saved requests that can be run together.'],
  ['CLI', 'Command-line interface: a program you use by typing in a terminal.'],
  ['CI', 'Continuous integration: a service that tests your code automatically on every push.'],
  ['Exit code', 'The number a program ends with. 0 means success, anything else means a problem.'],
  ['JUnit XML', 'A standard test-report format that most CI tools can display.'],
  ['Serverless', 'Code that runs only when a request arrives, so there is no server to manage.'],
  ['WSGI', 'The standard plug between a Python web app and the web server in front of it.'],
  ['localStorage', 'Private storage in your browser for one site.'],
  ['OpenAPI / Swagger', 'A file that describes every endpoint of an API. Tracer can import it.'],
  ['Postman collection', 'Postman\'s export format. Tracer can import and export it.'],
  ['cURL', 'A popular command-line tool for sending HTTP requests, often used in API docs.'],
]

/* ---------------------------------------------------------------- DOM helpers */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'html') el.innerHTML = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid)
  return el
}
const $ = (s, r = document) => r.querySelector(s)
const $$ = (s, r = document) => [...r.querySelectorAll(s)]

/* ---------------------------------------------------------------- build the diagram */
const flow = $('#flow')
const canvas = $('#canvas')
const wires = $('#wires')

function card(n) {
  if (n.kind === 'decision') {
    return h('div', { class: 'node decision', 'data-id': n.id }, n.title)
  }
  const head = h('div', { class: 'card-head' },
    h('span', { class: `ic ${n.kind === 'root' ? 'ic-dark' : ''} ${n.color ? `c-${n.color}` : ''} ${n.tone ? `t-${n.tone}` : ''}`, html: icon(n.icon) }),
    h('span', { class: 'card-text' },
      h('span', { class: 'card-title' }, n.title),
      h('span', { class: 'card-short' }, n.short)))
  const kids = [head]
  if (n.built) {
    kids.push(h('div', { class: 'card-foot' },
      h('div', { class: 'built' }, h('span', { class: 'built-k' }, 'Built with:'),
        h('span', { class: 'chip' }, h('span', { class: `av c-${n.color || 'slate'}` }, n.built[0]), n.built)),
      h('div', { class: 'tags' }, n.tags.map((t) => h('code', {}, t)))))
  }
  const el = h('button', {
    type: 'button', class: `node card ${n.kind ? `k-${n.kind}` : ''} ${n.tone ? `t-${n.tone}` : ''}`,
    'data-id': n.id, 'aria-label': `${n.title}: ${n.short}. Open details`,
    onclick: () => openDrawer(n.id),
  }, kids)
  if (n.col) el.append(h('span', { class: 'live', title: 'Live at tracer-http.vercel.app' }))
  return el
}

function build() {
  const top = h('div', { class: 'row' }, card(BY_ID.root))
  const cols = h('div', { class: 'cols' }, Object.entries(COLS).map(([key, c]) =>
    h('div', { class: 'col', 'data-col': key },
      h('div', { class: `node pill p-${c.tone}`, 'data-id': `p-${key}` }, c.label),
      NODES.filter((n) => n.col === key).map(card))))
  const merge = h('div', { class: 'row' }, card(BY_ID.resp))
  const decide = h('div', { class: 'row' }, card(BY_ID['p-check']))
  const ends = h('div', { class: 'row ends' }, card(BY_ID.pass), card(BY_ID.fail))
  flow.replaceChildren(top, cols, merge, decide, ends)
}

/* ---------------------------------------------------------------- draw the wires */
const SVG = 'http://www.w3.org/2000/svg'
const svg = (tag, attrs) => {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}
// position in the canvas's own coordinates (unaffected by page zoom)
function box(el) {
  let x = 0, y = 0, n = el
  while (n && n !== canvas) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight }
}
const nodeEl = (id) => flow.querySelector(`[data-id="${id}"]`)
let current = []
const mq = matchMedia('(max-width: 820px)')

function draw() {
  const W = canvas.offsetWidth, H = canvas.offsetHeight
  wires.setAttribute('width', W)
  wires.setAttribute('height', H)
  wires.setAttribute('viewBox', `0 0 ${W} ${H}`)
  wires.replaceChildren()
  $$('.wire-label', canvas).forEach((l) => l.remove())
  current = edges(mq.matches)
  const dots = svg('g', { class: 'dots' })
  for (const e of current) {
    const a = box(nodeEl(e.from)), b = box(nodeEl(e.to))
    let d, p1, p2
    if (e.kind === 'dash') {
      const leftToRight = a.x < b.x
      p1 = [leftToRight ? a.x + a.w : a.x, a.y + a.h / 2]
      p2 = [leftToRight ? b.x : b.x + b.w, b.y + b.h / 2]
      const dx = (p2[0] - p1[0]) / 2
      d = `M${p1[0]},${p1[1]} C${p1[0] + dx},${p1[1]} ${p2[0] - dx},${p2[1]} ${p2[0]},${p2[1]}`
    } else {
      p1 = [a.x + a.w / 2, a.y + a.h]
      p2 = [b.x + b.w / 2, b.y]
      const k = (p2[1] - p1[1]) * 0.55
      d = Math.abs(p1[0] - p2[0]) < 1
        ? `M${p1[0]},${p1[1]} L${p2[0]},${p2[1]}`
        : `M${p1[0]},${p1[1]} C${p1[0]},${p1[1] + k} ${p2[0]},${p2[1] - k} ${p2[0]},${p2[1]}`
    }
    wires.append(svg('path', { d, class: `wire ${e.kind}`, 'data-edge': e.id, 'data-from': e.from, 'data-to': e.to }))
    for (const [x, y] of [p1, p2]) dots.append(svg('circle', { cx: x, cy: y, r: 3, class: 'end', 'data-from': e.from, 'data-to': e.to }))
    if (e.label) {
      const mid = wires.lastChild.getPointAtLength(wires.lastChild.getTotalLength() / 2)
      canvas.append(h('span', { class: 'wire-label', style: `left:${mid.x}px;top:${mid.y}px` }, e.label))
    }
  }
  wires.append(dots, svg('circle', { r: 5, class: 'packet', id: 'packet', cx: -20, cy: -20 }))
}

/* hover: light up a node's own wires and neighbours */
flow.addEventListener('pointerover', (e) => {
  const n = e.target.closest('.node')
  if (!n || document.body.classList.contains('tracing')) return
  const id = n.dataset.id
  $$('.wire, .end', wires).forEach((w) => w.classList.toggle('lit', w.dataset.from === id || w.dataset.to === id))
  const near = new Set(current.filter((x) => x.from === id || x.to === id).flatMap((x) => [x.from, x.to]))
  $$('.node', flow).forEach((el) => el.classList.toggle('near', near.has(el.dataset.id) && el !== n))
})
flow.addEventListener('pointerleave', () => {
  if (document.body.classList.contains('tracing')) return
  $$('.lit', wires).forEach((w) => w.classList.remove('lit'))
  $$('.near', flow).forEach((el) => el.classList.remove('near'))
})

/* ---------------------------------------------------------------- the trace animation */
let traceRun = 0
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

function moveAlong(path, ms, run) {
  const packet = $('#packet')
  const len = path.getTotalLength()
  return new Promise((resolve) => {
    const t0 = performance.now()
    const tick = (now) => {
      if (run !== traceRun) return resolve()
      const t = Math.min(1, (now - t0) / ms)
      const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
      const p = path.getPointAtLength(len * ease)
      packet.setAttribute('cx', p.x)
      packet.setAttribute('cy', p.y)
      t < 1 ? requestAnimationFrame(tick) : resolve()
    }
    requestAnimationFrame(tick)
  })
}

function clearTrace() {
  $$('.on, .done', flow).forEach((el) => el.classList.remove('on', 'done'))
  $$('.lit, .walked', wires).forEach((w) => w.classList.remove('lit', 'walked'))
  const p = $('#packet')
  if (p) { p.setAttribute('cx', -20); p.setAttribute('cy', -20) }
}

function stopTrace() {
  traceRun++
  document.body.classList.remove('tracing')
  $('#caption').hidden = true
  $$('[data-trace]').forEach((b) => b.removeAttribute('aria-pressed'))
  clearTrace()
}

async function trace(name) {
  stopTrace()
  const run = traceRun
  const steps = TRACES[name]
  document.body.classList.add('tracing')
  $(`[data-trace="${name}"]`).setAttribute('aria-pressed', 'true')
  const cap = $('#caption')
  cap.hidden = false
  cap.dataset.tone = name === 'web' ? 'green' : 'purple'
  nodeEl('root').classList.add('on')
  for (const [i, step] of steps.entries()) {
    if (run !== traceRun) return
    $('#caption-step').textContent = `${i + 1}/${steps.length}`
    $('#caption-text').textContent = step.text
    const target = nodeEl(step.focus)
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: reduced ? 'auto' : 'smooth' })
    for (const id of step.path) {
      const path = wires.querySelector(`[data-edge="${id}"]`)
      if (!path) continue // not drawn in the phone layout
      path.classList.add('lit')
      if (!reduced) await moveAlong(path, 650, run)
      path.classList.replace('lit', 'walked')
      nodeEl(path.dataset.to)?.classList.add('done')
    }
    if (run !== traceRun) return
    $$('.on', flow).forEach((el) => el.classList.replace('on', 'done'))
    for (const id of [step.focus, ...(step.also || [])]) nodeEl(id).classList.add('on')
    await sleep(reduced ? 2600 : 2200)
  }
  if (run === traceRun) {
    $('#caption-step').textContent = 'Done'
    $('#caption-text').textContent = name === 'web'
      ? 'That is one request, start to finish. Try "Trace a CI run" to see the CLI path.'
      : 'That is a CI run. Click any box to read more about that part.'
    $('#packet').setAttribute('cx', -20)
  }
}
$$('[data-trace]').forEach((b) => b.addEventListener('click', () =>
  b.getAttribute('aria-pressed') === 'true' ? stopTrace() : trace(b.dataset.trace)))
$('#caption-x').addEventListener('click', stopTrace)

/* ---------------------------------------------------------------- detail drawer */
const drawer = $('#drawer')
const scrim = $('#scrim')
let lastFocus = null

function openDrawer(id) {
  const n = BY_ID[id]
  if (!n?.plain) return
  lastFocus = document.activeElement
  const ic = $('#d-icon')
  ic.className = `d-icon ic ${n.kind === 'root' ? 'ic-dark' : ''} ${n.color ? `c-${n.color}` : ''} ${n.tone ? `t-${n.tone}` : ''}`
  ic.innerHTML = icon(n.icon)
  $('#d-where').textContent = n.col ? COLS[n.col].where : n.where
  $('#d-title').textContent = n.title
  $('#d-plain').textContent = n.plain
  $('#d-used').replaceChildren(...n.used.map(([k, v]) => h('li', {}, h('b', {}, k), h('span', {}, v))))
  $('#d-files').replaceChildren(...n.files.map((f) =>
    h('li', {}, h('a', { href: REPO + f, target: '_blank', rel: 'noopener' }, h('code', {}, f),
      h('span', { html: '<svg viewBox="0 0 24 24"><path d="M7 17 17 7M8 7h9v9"/></svg>' })))))
  scrim.hidden = false
  drawer.setAttribute('aria-hidden', 'false')
  requestAnimationFrame(() => { drawer.classList.add('open'); scrim.classList.add('open') })
  drawer.focus({ preventScroll: true })
  $$('.node.sel', flow).forEach((el) => el.classList.remove('sel'))
  nodeEl(id)?.classList.add('sel')
}
function closeDrawer() {
  if (!drawer.classList.contains('open')) return
  drawer.classList.remove('open')
  scrim.classList.remove('open')
  drawer.setAttribute('aria-hidden', 'true')
  $$('.node.sel', flow).forEach((el) => el.classList.remove('sel'))
  setTimeout(() => { scrim.hidden = true }, 200)
  lastFocus?.focus({ preventScroll: true })
}
$('#d-x').addEventListener('click', closeDrawer)
scrim.addEventListener('click', closeDrawer)
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (drawer.classList.contains('open')) closeDrawer()
  else stopTrace()
})

/* ---------------------------------------------------------------- stack + glossary */
$('#stack').replaceChildren(...STACK.map((g) =>
  h('section', { class: 'stack-group' },
    h('header', {}, h('span', { class: `pill p-${g.tone}` }, g.layer), h('span', { class: 'count' }, `${g.items.length} parts`)),
    h('dl', {}, g.items.map(([k, v]) => h('div', { class: 'stack-row' }, h('dt', {}, k), h('dd', {}, v)))))))

$('#gloss').replaceChildren(...GLOSSARY.map(([k, v]) =>
  h('div', { class: 'term' }, h('dt', {}, k), h('dd', {}, v))))

/* ---------------------------------------------------------------- views (hash routing) */
function show() {
  const view = ['architecture', 'stack', 'glossary'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'architecture'
  $$('.view').forEach((v) => { v.hidden = v.dataset.view !== view })
  $$('[data-view]:not(.view)').forEach((a) => a.setAttribute('aria-current', a.dataset.view === view ? 'page' : 'false'))
  $$('.seg [role=tab]').forEach((a) => a.setAttribute('aria-selected', a.dataset.view === view))
  if (view === 'architecture') requestAnimationFrame(draw)
  else stopTrace()
}
addEventListener('hashchange', show)

/* ---------------------------------------------------------------- theme + mascot */
$('#theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = next
  try { localStorage.setItem('tracer:theme', next) } catch (e) { /* private mode */ }
})
$('#rail-logo').append(mascot({ size: 30, label: 'Tracer', onClick: (e) => e.preventDefault() }).el)
$('#brand').prepend(mascot({ size: 22, label: 'Tracer', onClick: (e) => e.preventDefault() }).el)

/* ---------------------------------------------------------------- go */
build()
show()
new ResizeObserver(() => { if (!$('#view-architecture').hidden) draw() }).observe(canvas)
mq.addEventListener('change', draw)
document.fonts?.ready.then(draw)
