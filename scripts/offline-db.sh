#!/bin/sh
# Sets up a local PostgreSQL for working offline (no Neon).
#
# - starts the local Postgres server (Homebrew)
# - creates the onestopevents_dev and onestopevents_test databases if missing
# - marks onestopevents_test as the test database (required by tests/helpers/assert-test-database.ts)
# - writes .env.local and .env.test.local, which override .env and .env.test, unless they exist
#
# Idempotent: safe to re-run. Never overwrites existing env files.
# To go back to Neon, delete .env.local and .env.test.local.
set -eu

cd "$(dirname "$0")/.."

DEV_DB="${OFFLINE_DEV_DB:-onestopevents_dev}"
TEST_DB="${OFFLINE_TEST_DB:-onestopevents_test}"
PGHOST_ADDR="${OFFLINE_PG_HOST:-localhost}"
PGPORT_NUM="${OFFLINE_PG_PORT:-5432}"
MARKER="onestopevents-test-database"

for cmd in psql createdb pg_isready; do
  command -v "$cmd" >/dev/null 2>&1 || {
    echo "Missing '$cmd'. Install PostgreSQL first (e.g. 'brew install postgresql@17')." >&2
    exit 1
  }
done

# 1. Start the server if it isn't accepting connections.
if ! pg_isready -h "$PGHOST_ADDR" -p "$PGPORT_NUM" -q; then
  echo "Starting PostgreSQL…"
  if command -v brew >/dev/null 2>&1; then
    formula="$(brew list --formula 2>/dev/null | grep -E '^postgresql(@[0-9]+)?$' | sort -V | tail -1 || true)"
    if [ -n "$formula" ]; then
      brew services start "$formula" >/dev/null
    fi
  fi
  i=0
  until pg_isready -h "$PGHOST_ADDR" -p "$PGPORT_NUM" -q; do
    i=$((i + 1))
    if [ "$i" -ge 20 ]; then
      echo "PostgreSQL is not accepting connections on $PGHOST_ADDR:$PGPORT_NUM. Start it and re-run." >&2
      exit 1
    fi
    sleep 0.5
  done
fi
echo "PostgreSQL is running on $PGHOST_ADDR:$PGPORT_NUM."

psql_admin() {
  psql -h "$PGHOST_ADDR" -p "$PGPORT_NUM" -d postgres -v ON_ERROR_STOP=1 -tAc "$1"
}

# 2. Create the databases.
for db in "$DEV_DB" "$TEST_DB"; do
  if [ "$(psql_admin "SELECT 1 FROM pg_database WHERE datname = '$db'")" = "1" ]; then
    echo "Database $db already exists."
  else
    createdb -h "$PGHOST_ADDR" -p "$PGPORT_NUM" "$db"
    echo "Created database $db."
  fi
done

# 3. Mark the test database (and only it).
psql_admin "COMMENT ON DATABASE \"$TEST_DB\" IS '$MARKER'" >/dev/null
echo "Marked $TEST_DB as the test database."

# 4. Env overrides (gitignored by .env*.local).
write_env() {
  file="$1"
  db="$2"
  if [ -f "$file" ]; then
    echo "$file already exists; left unchanged."
    return
  fi
  secret="$(openssl rand -hex 32)"
  umask 077
  cat >"$file" <<EOF
# Local PostgreSQL for offline work (written by scripts/offline-db.sh).
# Overrides the Neon settings; delete this file to go back to Neon.
DATABASE_URL=postgresql://$PGHOST_ADDR:$PGPORT_NUM/$db
PAYLOAD_SECRET=$secret
EOF
  echo "Wrote $file."
}
write_env .env.local "$DEV_DB"
write_env .env.test.local "$TEST_DB"

cat <<EOF

Offline setup done. Next:
  npm run seed     # demo data in $DEV_DB
  npm run dev      # http://localhost:3000 and /admin
  npm test         # runs against $TEST_DB

To go back to Neon: rm .env.local .env.test.local
EOF
