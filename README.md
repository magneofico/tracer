# Tracer

**Live: https://tracer-http.vercel.app**

An API client built on **Django** and **Django REST Framework**. Open it, paste a
URL or a cURL command, and send. No sign-in, no install, nothing stored on a server.

Tracer sends the request from its Django backend with the Python standard library,
so it can time every phase of the connection on its own, which a browser cannot do
for another site:

```
DNS lookup      ▏                 2 ms
TCP connect      ▬▬                157 ms
TLS handshake       ▬▬▬            177 ms
Waiting (TTFB)          ▬▬▬▬▬▬▬▬▬  502 ms
Download                        ▏    3 ms
```

## Features

- **Chained requests**: capture a value from a response (JSON path, header or status)
  into the active environment, so a login can save `{{token}}` for every request after it.
- **Collection runner**: run every saved request, or one folder, in order. Captures
  carry between requests and each row shows status, time and checks.
- **Click any JSON value** to copy it or its path, filter to it, turn it into a check,
  or capture it as a variable.
- **Import** Postman collections (v2.0/2.1), OpenAPI 3 and Swagger 2 specs (JSON or
  YAML, by URL, file or paste) into folders, with an environment for the base URL and
  auth. **Export** saved requests as a Postman v2.1 collection.
- **GraphQL bodies** with separate query and variables editors.
- **A cloud that reacts**: its eyes follow your cursor, and its weather shows how the
  last response went (sunny 2xx, sunset 4xx, night 5xx), in the app and the tab icon.
- **Command palette** (⌘K / Ctrl K) for every action and saved request, **bulk edit**
  for params and headers as plain text, and a **dark mode**.
- **Paste a cURL command** into the URL bar and it becomes a request: method,
  headers, body, basic or bearer auth. Works with what browser dev tools copy.
- **Timing breakdown** of DNS, TCP, TLS, server wait and download, plus the remote
  address, protocol, redirect chain, and the TLS certificate's issuer and expiry.
- **No-code tests**: pick a check (status code, response time, header, JSON path,
  body text, size), a comparison and a value. They run after every response.
- **JSON viewer** with collapsible nodes and a JSON path filter (`$.data[*].name`,
  `$..id`), plus raw view and a sandboxed preview for HTML and images.
- **Environments**: `{{baseUrl}}`, `{{token}}` and any other variable, filled in
  everywhere (URL, params, headers, body, auth). The URL bar shows what it resolves to.
- **Code export** to cURL, JavaScript `fetch`, Python `requests` and HTTPie.
- **Share links** that open the same request for anyone, with secrets left out.
- **History and saved requests**, kept in your browser's local storage.
- **Two ways to send**: through the Tracer server (no CORS limits, full timing) or
  straight from your browser (reaches `localhost` and private networks).
- **A built-in demo API** at `/demo/` (users CRUD, echo, status codes, delays, a
  bearer-protected route), so there is always something to try.

## Tracer in the terminal and in CI

The same engine ships as a command-line tool, so the requests you build in the
browser can run in a terminal or a GitHub Actions job.

```bash
pip install git+https://github.com/magneofico/tracer
# no git? pip install https://github.com/magneofico/tracer/archive/main.zip
tracer init                    # writes an example collection to ./api-tests
tracer run api-tests -e demo   # runs it against https://tracer-http.vercel.app
```

```
tracer v0.1.0 · Tracer demo API · env demo · 4 requests

auth
  ✓ POST   Log in          200   312 ms  2/2
      → saved {{token}}
  ✓ GET    Who am I        200    95 ms  2/2
users
  ✓ GET    List admins     200    88 ms  3/3
  ✓ POST   Create a user   201   101 ms  2/2
      → saved {{userId}}

4 requests · 4 passed · 9/9 checks · 0.61 s
```

### Collections are plain files

A collection is a folder you keep in git next to your code. It has one YAML file
per request, and each subfolder is a folder of requests. Changes show up as
readable diffs in review.

```
api-tests/
  tracer.yaml            # name: My API · version: 1 · folders: [auth, users]
  environments/
    local.yaml           # baseUrl: http://localhost:8000
    staging.yaml
  auth/log-in.yaml
  users/create-user.yaml
```

```yaml
# auth/log-in.yaml
name: Log in
method: POST
url: '{{baseUrl}}/api/login/'
body:
  json:
    username: '{{username}}'
    password: '{{password}}'
tests:
  - status == 200
  - time < 1500
  - $.access_token exists
  - header content-type contains json
capture:
  token: $.access_token      # later requests use {{token}}
```

| Key | What it holds |
| --- | --- |
| `method`, `url` | Any method. `{{variables}}` work anywhere. |
| `params`, `headers` | Mappings. Use `params_disabled` / `headers_disabled` for entries that are switched off. |
| `body` | One of `json:` (YAML or a string), `form:`, `text:`, or `graphql: {query, variables}`. |
| `auth` | One of `bearer: '{{token}}'`, `basic: {username, password}`, or `apikey: {key, value, in: header\|query}`. |
| `tests` | Checks such as `status == 200`, `time < 800`, `size > 0`, `body contains ok`, `header X contains y`, `$.items[0].id exists`, `$.role == "admin"`, or `$.email matches @`. |
| `capture` | Saves values for later requests: `var: $.json.path`, `var: header name`, or `var: status`. |
| `seq` | Order within a folder (otherwise files run by name). |

Mistakes are reported with the file name and what to fix, for example
`auth/log-in.yaml: unknown key 'test' (did you mean 'tests'?)`.

**Variables** are resolved in this order:
1. values captured earlier in the run
2. `--var key=value`
3. the environment file
4. the process environment

Secrets stay out of git: leave them empty in the environment file (`password: ''`),
and Tracer reads `PASSWORD` or `password` from the environment instead. You can
also use `{{$uuid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}` and `{{$randomInt}}`.

### Commands

| Command | What it does |
| --- | --- |
| `tracer run PATH [-e ENV]` | Runs a collection folder or a single request file. Flags: `--folder auth`, `--grep login`, `--bail`, `--var k=v`, `--env-file .env`, `--timeout 30`, `--delay 200`, `--junit out.xml`, `--json out.json`, `-v`. |
| `tracer send [METHOD] URL` | A curl you can read: prints the timing waterfall, TLS details and status to stderr, and the body to stdout. Flags: `-H 'K: v'`, `-d @body.json`, `--json '{...}'`, `-i`, `-q`, `--no-follow`, and `-e ENV --collection PATH` to use variables. |
| `tracer init [DIR]` | Writes a working example collection and a GitHub Actions snippet. |
| `tracer ls PATH` | Lists the requests and environments. |

Exit codes: `0` everything passed, `1` a request or check failed, `2` a usage
or collection error.

### GitHub Actions

```yaml
- uses: actions/setup-python@v5
  with: { python-version: "3.12" }
- run: pip install git+https://github.com/magneofico/tracer
- run: tracer run api-tests -e staging --junit reports/api.xml
  env:
    PASSWORD: ${{ secrets.API_PASSWORD }}
```

On GitHub Actions a failed check shows up as an annotation on the request file
that failed. A results table is added to the job summary. This repository's own
CI runs [`examples/api-tests`](examples/api-tests) against a dev server on every
push.

### Moving between the browser and the CLI

- **Export as Tracer folder** in the import dialog (or from ⌘K) downloads your
  saved requests and environments as a zip in this format. Secret-looking values
  are blanked.
- **Import** accepts the folder (Open folder) or its zip, so changes made in git
  come back to the browser.
- The collection runner shows the matching `tracer run` command, ready to copy
  into CI.

## How it is built

| Part | What it does |
|---|---|
| `tester/engine.py` | Sends one request with `socket`, `ssl` and `http.client`, timing each phase. Follows redirects, decodes gzip/deflate, caps bodies at 5 MB. |
| `tester/views.py` | `POST /api/send/`: a DRF view that validates the request, rate-limits by IP and calls the engine. `POST /api/parse/` reads YAML specs with `yaml.safe_load`. |
| `tester/demo.py` | The demo API, written with DRF function views and serializers. |
| `tester/static/tester/js/` | The interface: plain ES modules, no framework and no build step. |

### Safety

A server that fetches any URL can be abused to reach internal networks (SSRF).
On the hosted version Tracer resolves the host once, refuses if **any** address is
private, loopback, link-local or multicast (including cloud metadata at
`169.254.169.254` and IPv4-mapped IPv6), then connects to that checked address
directly, so DNS rebinding cannot swap in another one. Only `http` and `https` are
allowed, credentials are dropped on cross-host redirects, bodies are capped, and
requests are rate-limited. HTML previews render in an iframe with every sandbox
permission off.

## Run it

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python manage.py runserver
```

In development (`DJANGO_DEBUG=1`, the default) Tracer can call `localhost`, so you
can test your own APIs. In production set `DJANGO_DEBUG=0` and `DJANGO_SECRET_KEY`;
private addresses are then blocked. With Docker:

```bash
docker build -t tracer . && docker run -p 8000:8000 tracer
```

## Tests

```bash
python manage.py test
```

The engine is tested against a real local HTTP server (JSON, gzip, binary, HEAD,
redirects and redirect loops, truncation, refused connections), the SSRF guard
against private and metadata addresses, and the API, YAML parser and demo endpoints
(including the login used for chained requests) with DRF's test client. GitHub Actions runs them on every push.

## Stack

Python, Django 4.2 LTS, Django REST Framework, WhiteNoise, vanilla JavaScript (ES modules), Vercel.
