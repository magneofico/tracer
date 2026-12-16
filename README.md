# Quality Gate API

**Live demo: https://quality-gate-api.vercel.app** (try the playground)

A small **Django REST Framework** service that checks incoming records against
data quality rules and **blocks the export until enough of them pass**.

It is a compact version of the quality gates I built in a production ETL pipeline:
load records into a dataset, run validation, and only hand the data on when the
pass rate meets the dataset's threshold (95% by default).

## What it does

- **Datasets** declare their rules: required fields (completeness), expected
  field types (schema conformity), and a pass-rate threshold.
- **Records** are loaded one at a time or in batches of up to 5,000 as JSON.
- **Validate** checks every record, stores a run with the pass rate and a count
  of each failure reason (for example `missing:name: 3`, `type:id: 1`).
- **Export** returns the records only when the latest run passed the gate, and
  refuses if new records arrived since that run.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/check/` | Check rules + records in one call, nothing saved (the playground uses this) |
| `GET, POST` | `/api/datasets/` | List or create datasets |
| `GET, PUT, PATCH, DELETE` | `/api/datasets/{id}/` | Read, update or delete one |
| `GET, POST` | `/api/datasets/{id}/records/` | List records, or load one or many |
| `POST` | `/api/datasets/{id}/validate/` | Run the checks and store the result |
| `GET` | `/api/datasets/{id}/export/` | Records, only if the gate passed (else `409`) |
| `GET` | `/api/runs/?dataset={id}` | Validation history |

The home page (`/`) is a playground for `/api/check/`: pick a sample batch or paste
your own JSON, change the rules, and watch the gate pass or block. It is a Django
template with plain CSS and JavaScript, served by WhiteNoise. The browsable API is
at `/api/` and the Django admin at `/admin/`.

## Deploying on Vercel

`vercel.json` runs the app on Vercel's Python runtime through `config/wsgi.py`.
Set `DJANGO_SECRET_KEY` and `DJANGO_DEBUG=0` in the project's environment variables.
Without `DATABASE_URL`, each instance keeps a throwaway SQLite database in `/tmp`,
so the dataset endpoints work but their data resets; set `DATABASE_URL` to a
hosted PostgreSQL to keep it.

## Example

```bash
curl -X POST localhost:8000/api/datasets/ -H 'Content-Type: application/json' \
  -d '{"name":"businesses","required_fields":["id","name"],"field_types":{"id":"str"}}'

curl -X POST localhost:8000/api/datasets/1/records/ -H 'Content-Type: application/json' \
  -d '[{"id":"1","name":"Acme"},{"id":"2","name":""}]'

curl -X POST localhost:8000/api/datasets/1/validate/
# {"total": 2, "passed": 1, "pass_rate": "50.00", "gate_passed": false,
#  "failures": {"missing:name": 1}, ...}

curl localhost:8000/api/datasets/1/export/
# 409 {"detail": "Export blocked: pass rate 50.00% is below 95.00%.", ...}
```

`sh scripts/demo.sh` runs the same walk-through against a local server.

## Run it

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver
```

It uses SQLite by default. Set `DATABASE_URL=postgres://...` for PostgreSQL, or
run both with Docker:

```bash
docker compose up --build
```

## Tests

```bash
python manage.py test
```

GitHub Actions runs the tests against PostgreSQL on every push and pull request,
and fails if a model change is missing its migration.

## Project layout

```
config/            settings (environment-driven), URLs
quality/checks.py  the rules, plain Python with no Django imports
quality/models.py  Dataset, Record, ValidationRun (indexed for recent-run lookups)
quality/views.py   DRF viewsets: CRUD, bulk load, validate, gated export, check
quality/templates/ the playground page (static CSS and JS in quality/static/)
quality/tests/     unit tests for the rules, API tests for each endpoint
```

## Stack

Python, Django 4.2 LTS, Django REST Framework, PostgreSQL, Docker, GitHub Actions, Vercel.
