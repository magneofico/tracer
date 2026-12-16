#!/usr/bin/env sh
# Walks through the API: create a dataset, load records, validate, try to export.
# Start the server first (python manage.py runserver), then: sh scripts/demo.sh
set -e
API=${API:-http://127.0.0.1:8000/api}
J='Content-Type: application/json'

echo "1. Create a dataset that needs id and name, with a 95% gate"
ID=$(curl -s -X POST "$API/datasets/" -H "$J" \
  -d '{"name":"demo-'$(date +%s)'","required_fields":["id","name"],"field_types":{"id":"str"},"threshold":95}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')

echo "2. Load 3 records (one is missing its name)"
curl -s -X POST "$API/datasets/$ID/records/" -H "$J" \
  -d '[{"id":"1","name":"Acme"},{"id":"2","name":"Globex"},{"id":"3","name":""}]'; echo

echo "3. Validate"
curl -s -X POST "$API/datasets/$ID/validate/"; echo

echo "4. Try to export (blocked: 66.67% is below 95%)"
curl -s "$API/datasets/$ID/export/"; echo
