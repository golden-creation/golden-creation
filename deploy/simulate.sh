#!/bin/bash
# Local simulation of deploy.sh. It does not contact the VPS or a real database.
set -euo pipefail

REAL_NODE="$(command -v node || true)"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
export GC_REAL_NODE="${GC_REAL_NODE:-$REAL_NODE}"
export GC_SCHEMA_SCRIPT="${GC_SCHEMA_SCRIPT:-$REPO/backend/scripts/ensure-admin-modules-schema.js}"
if [ -z "${GC_SCHEMA_DB_NAME:-}" ]; then
  echo "STOP: set GC_SCHEMA_DB_NAME to an isolated database before simulation" >&2
  exit 1
fi
case "$GC_SCHEMA_DB_NAME" in
  goldencreation_db|lekhanmart)
    echo "STOP: schema init database is not isolated" >&2
    exit 1
    ;;
esac

ROOT=$(mktemp -d)
BIN="$ROOT/bin"
SOURCE="$ROOT/source"
export PATH="$BIN:/usr/bin:/bin"
export GC_ROOT="$ROOT/opt"
export GC_SIMULATE=1
export GC_SOURCE="$SOURCE"
export DEPLOY_SHA=0123456789abcdef0123456789abcdef01234567
export GC_TEST_DB_NAME=gc_ci
export GC_TEST_DB_USER=gc_ci_user
export GC_TEST_DB_HOST=127.0.0.1
export GC_FAIL_HEALTH="${GC_FAIL_HEALTH:-0}"

mkdir -p "$BIN" "$GC_ROOT/releases/previous/public/.well-known" "$GC_ROOT/shared" "$SOURCE/backend" "$SOURCE/frontend" "$SOURCE/saas-panel"
printf 'NODE_ENV=production\nDB_NAME=goldencreation_db\nDB_USER=app_user\nPAYMENT_REMINDER_ENABLED=false\n' > "$GC_ROOT/shared/.env"
printf 'DB_PASSWORD=simulate-only\n' > "$GC_ROOT/gc-ci.env"
printf 'ok' > "$GC_ROOT/releases/previous/public/.well-known/assetlinks.json"
printf '%s\n' "$GC_ROOT/releases/previous" > "$GC_ROOT/current.link"
printf 'console.log("test-ok")\n' > "$SOURCE/backend/server.js"
mkdir -p "$SOURCE/backend/test" "$SOURCE/backend/routes"
printf 'export {}\n' > "$SOURCE/backend/routes/order.routes.js"
printf 'test("ok", () => {});\n' > "$SOURCE/backend/test/sample.test.js"
mkdir -p "$SOURCE/backend/test" "$SOURCE/saas-panel/src/lib"
printf 'import "../../saas-panel/src/lib/spreadsheetImport.js";\n' > "$SOURCE/backend/test/product-import.test.js"
printf 'export {}\n' > "$SOURCE/saas-panel/src/lib/spreadsheetImport.js"
printf '{}\n' > "$SOURCE/backend/package.json"
printf '{}\n' > "$SOURCE/frontend/package.json"
mkdir -p "$SOURCE/frontend/src/lib"
printf 'export const publicRecaptchaSiteKey = "6LSimulatedSiteKeyForDeployCheck";\n' > "$SOURCE/frontend/src/lib/publicFrontendConfig.js"
printf '{}\n' > "$SOURCE/saas-panel/package.json"

cat > "$BIN/git" << 'EOF'
#!/bin/bash
if [ "$1" = "-C" ]; then
  echo "$DEPLOY_SHA"
  exit 0
fi
exit 0
EOF

cat > "$BIN/npm" << 'EOF'
#!/bin/bash
if [ "${GC_HANG_TESTS:-}" = 1 ] && [[ "$*" == *test* ]]; then
  sleep 30
  exit 0
fi
dir=$(pwd)
if [[ "$*" == *ci* ]]; then
  mkdir -p "$dir/node_modules/jszip"
  printf '{}\n' > "$dir/node_modules/jszip/package.json"
fi
if [[ "$*" == *build* ]]; then
  mkdir -p "$dir/dist/assets"
  if [[ "$dir" == *saas-panel* ]]; then
    printf '<html><script src="/assets/index-admin.js"></script></html>' > "$dir/dist/index.html"
    printf 'admin' > "$dir/dist/assets/index-admin.js"
  else
    printf '<html><script src="/assets/index-store.js"></script></html>' > "$dir/dist/index.html"
    printf 'store %s\n' "${VITE_RECAPTCHA_SITE_KEY:-}" > "$dir/dist/assets/index-store.js"
  fi
fi
exit 0
EOF

cat > "$BIN/node" << 'EOF'
#!/bin/bash
args="$*"
if [ "${GC_HANG_TESTS:-}" = 1 ]; then
  case "$args" in
    *--test*|*"npm-cli.js"*" test"*)
      sleep 30
      exit 0
      ;;
  esac
fi
if [[ "$args" == *"--test"* ]]; then exit 0; fi
if [ "$1" = "--input-type=module" ]; then
  if [ -t 0 ]; then exit 0; fi
  input=$(cat)
  if [[ "$input" != *"goldencreation-api"* ]]; then exit 0; fi
  cwd=$(cat "$GC_ROOT/current.link")
  [[ "$input" == *"$cwd"* ]]
  exit $?
fi
exit 0
EOF

cat > "$BIN/mariadb" << 'EOF'
#!/bin/bash
if [[ "$*" == *"SELECT 1"* && "$*" == *"goldencreation_db"* ]]; then
  exit 1
fi
if [[ "$*" == *"SELECT DATABASE()"* ]]; then
  echo "$GC_TEST_DB_NAME"
  exit 0
fi
echo 1
exit 0
EOF

cat > "$BIN/mariadb-dump" << 'EOF'
#!/bin/bash
out=""
for arg in "$@"; do
  case "$arg" in
    --result-file=*) out="${arg#--result-file=}" ;;
  esac
done
printf 'CREATE TABLE checkout_attempts (id INT);\nINSERT INTO example VALUES (1);\n' > "$out"
exit 0
EOF

cat > "$BIN/pm2" << 'EOF'
#!/bin/bash
if [ "$1" = "jlist" ]; then
  printf '[{"name":"goldencreation-api","pm2_env":{"pm_cwd":"%s"}}]\n' "$GC_EXPECT_CWD"
  exit 0
fi
exit 0
EOF

cat > "$BIN/curl" << 'EOF'
#!/bin/bash
url="${@: -1}"
if [ "$GC_FAIL_HEALTH" = 1 ]; then exit 1; fi
if [[ "$url" == *health* ]]; then echo '{"status":"ok"}'; exit 0; fi
if [[ "$url" == *admin* ]]; then echo '<html>assets/index-admin.js</html>'; exit 0; fi
echo '<html>assets/index-store.js</html>'
exit 0
EOF

cat > "$BIN/sha256sum" << 'EOF'
#!/bin/bash
if [ "$1" = "-c" ]; then exit 0; fi
file=$(echo "$@" | awk '{print $NF}')
echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  $file"
EOF

cat > "$BIN/flock" << 'EOF'
#!/bin/bash
exit 0
EOF

chmod +x "$BIN"/*

SCRIPT=$(cd "$(dirname "$0")" && pwd)/deploy.sh
bash "$SCRIPT" --dry-run | tee "$ROOT/dry-run.txt" | grep -q "dry_run_status=ok"

cat > "$BIN/pm2" << 'EOF'
#!/bin/bash
if [ "$1" = "jlist" ]; then
  cwd=$(cat "$GC_ROOT/current.link")
  printf '[{"name":"goldencreation-api","pm2_env":{"pm_cwd":"%s"}}]\n' "$cwd"
  exit 0
fi
if [ "$1" = "restart" ] && [ "${GC_PM2_RESTART_FAIL:-}" = 1 ]; then
  echo "pm2 restart failed" >&2
  exit 1
fi
echo "pm2 $*" >> "$GC_ROOT/pm2.log"
exit 0
EOF
chmod +x "$BIN/pm2"

bash "$SCRIPT" > "$ROOT/success.txt"
grep -q "preflight_payment_reminder=ok" "$ROOT/dry-run.txt"
grep -q "preflight_payment_columns=ok" "$ROOT/dry-run.txt"
grep -q "preflight_audit=ok" "$ROOT/dry-run.txt"
grep -q "preflight_audit_triggers=ok" "$ROOT/dry-run.txt"
grep -q "preflight_audit_chain=ok" "$ROOT/dry-run.txt"
grep -q "preflight_audit_outbox=ok" "$ROOT/dry-run.txt"
grep -q "deployment_status=ok" "$ROOT/success.txt"
grep -q "preflight_payment_reminder=ok" "$ROOT/success.txt"
grep -q "preflight_payment_columns=ok" "$ROOT/success.txt"
grep -q "preflight_audit=ok" "$ROOT/success.txt"
grep -q "preflight_audit_triggers=ok" "$ROOT/success.txt"
grep -q "preflight_audit_chain=ok" "$ROOT/success.txt"
grep -q "preflight_audit_outbox=ok" "$ROOT/success.txt"
for column in cod_min_amount cod_max_amount cod_pin_restricted cod_pins porter_enabled porter_pins porter_collects_cod cod_max_distance_km partial_cod_above porter_max_distance_km porter_requires_full_payment porter_customer_pays_delivery eligibility_mode eligible_pins delivery_method partial_advance_percent porter_booking_reference porter_status; do
  grep -q "$column" "$SCRIPT"
done
grep -q "schema_init_mode=real" "$ROOT/success.txt"
grep -q "schema_init_finished=ensure-admin-modules-schema" "$ROOT/success.txt"
grep -q "schema_init_exit=0" "$ROOT/success.txt"
grep -q "schema_init_phase=closed" "$ROOT/success.txt"
grep -q "schema_init_cwd=" "$ROOT/success.txt"
grep -q "schema_init_script=" "$ROOT/success.txt"
grep -q "production_recaptcha_site_key=present" "$ROOT/success.txt"
test "$(cat "$GC_ROOT/current.link")" != "$GC_ROOT/releases/previous"
test -s "$GC_ROOT/backups/db/"*.sql
if grep -R "CREATE DATABASE" "$GC_ROOT/backups/db" >/dev/null; then
  echo "simulation found a database create statement" >&2
  exit 1
fi
echo "simulation_success=ok release=$(cat "$GC_ROOT/current.link")"

printf '%s\n' "$GC_ROOT/releases/previous" > "$GC_ROOT/current.link"
export GC_FAIL_HEALTH=1
set +e
bash "$SCRIPT" > "$ROOT/rollback.txt"
status=$?
set -e
test "$status" -ne 0
grep -q "code_rollback=" "$ROOT/rollback.txt"
test "$(cat "$GC_ROOT/current.link")" = "$GC_ROOT/releases/previous"
echo "simulation_rollback=ok"
if grep -q "code_rollback=failed" "$ROOT/rollback.txt"; then
  echo "simulation reported a successful rollback as a failure" >&2
  exit 1
fi

export GC_PM2_RESTART_FAIL=1
set +e
bash "$SCRIPT" > "$ROOT/rollback-failed.txt"
failed_status=$?
set -e
test "$failed_status" -ne 0
grep -q "code_rollback=failed" "$ROOT/rollback-failed.txt"
test "$(cat "$GC_ROOT/current.link")" = "$GC_ROOT/releases/previous"
echo "simulation_rollback_failure_reported=ok"
unset GC_PM2_RESTART_FAIL

pm2_lines=$(wc -l < "$GC_ROOT/pm2.log" | tr -d ' ')
release_before=$(cat "$GC_ROOT/current.link")
export GC_HANG_TESTS=1
export TEST_TIMEOUT_SECONDS=3
set +e
bash "$SCRIPT" > "$ROOT/interrupted.txt" 2>&1
interrupt_status=$?
set -e
unset GC_HANG_TESTS
test "$interrupt_status" -ne 0
if ! grep -q "isolated backend tests exceeded" "$ROOT/interrupted.txt"; then
  echo "interrupted deployment did not report the test timeout" >&2
  exit 1
fi
test "$(cat "$GC_ROOT/current.link")" = "$release_before"
test "$(wc -l < "$GC_ROOT/pm2.log" | tr -d ' ')" = "$pm2_lines"
if grep -q "deployment_status=ok" "$ROOT/interrupted.txt"; then
  echo "interrupted deployment switched the release" >&2
  exit 1
fi
echo "simulation_interrupted_cleanup=ok"

if grep -q "defaults-extra-file" "$SCRIPT"; then
  echo "simulation found a MariaDB client that can inherit root defaults" >&2
  exit 1
fi
if grep -q "simulate-only" "$ROOT/dry-run.txt" "$ROOT/success.txt" "$ROOT/rollback.txt" "$ROOT/rollback-failed.txt" "$ROOT/interrupted.txt"; then
  echo "simulation printed the test password" >&2
  exit 1
fi
echo "simulation_secret_not_printed=ok"
echo "simulation_root=$ROOT"
