#!/usr/bin/env bash
# Run migrations + RLS tests on a throw-away local Postgres (needs postgres 14+ binaries; run as a non-root user,
# or as root — the script then drops to the `postgres` OS user).
#   supabase/tests/run-local.sh                       (every test)
#   ONLY="supabase/tests/x.test.sql" supabase/tests/run-local.sh   (some tests)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
WORK="$(mktemp -d)"
chmod 755 "$WORK" "$HERE" "$HERE/../migrations" 2>/dev/null || true
if [ "$(id -u)" = 0 ]; then
  chown postgres "$WORK"
  RUN=(su postgres -c)
else
  RUN=(bash -c)
fi
run() { "${RUN[@]}" "$1"; }
PORT=54999
run "$PGBIN/initdb -D $WORK/data -U postgres --auth=trust >/dev/null"
run "$PGBIN/pg_ctl -D $WORK/data -o '-p $PORT -k $WORK' -l $WORK/log -w start >/dev/null"
trap 'run "$PGBIN/pg_ctl -D $WORK/data -m immediate stop >/dev/null" || true; rm -rf "$WORK"' EXIT
PSQL="psql -h $WORK -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
# The stub + ALL migrations are applied ONCE into a template database (this also tests that every migration applies
# cleanly in order); every test file then gets its own fresh copy of it, so no test sees another test's rows.
run "$PSQL -d postgres -c 'create database t_template' >/dev/null"
run "$PSQL -d t_template -f $HERE/local_stub.sql"
for f in "$HERE"/../migrations/*.sql; do run "$PSQL -d t_template -f $f"; done
for t in ${ONLY:-"$HERE"/*.test.sql}; do
  db="t_$(basename "$t" .test.sql)"
  run "$PSQL -d postgres -c 'create database $db template t_template' >/dev/null"
  out="$(run "$PSQL -d $db -f $t" 2>&1)" || { echo "$out"; echo "DB TESTS FAILED: $(basename "$t")"; exit 1; }
  echo "$out" | grep -E "PASS|ALL" | sed -E 's/^psql:[^ ]+ NOTICE:  //'
done
