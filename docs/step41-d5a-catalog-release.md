# STEP 41-D5A catalog release procedure

Preparatory only. Do not execute production freeze, migration, PM2 restart, or deployment without separate owner approval.

These commands stop immediately on any failed prerequisite. They do not print credential values. They do not source `.env` as shell code. They do not read `.deploy-sha`. They do not use `rm -rf` on an existing staging directory.

The current live security baseline `fc6792ba1e08fdbe62ef5d226aea79e3cdc0f2a9` cannot enforce the durable freeze. Deploy the security-baseline follow-up first. That follow-up is the rollback baseline for the later catalog release.

Replace `SECURITY_SHA` and `CATALOG_SHA` with the approved 40-character commits from the D5A report.

## 1. Read-only identity

```bash
set -euo pipefail
set +x

CURRENT=$(readlink -f /opt/goldencreation/current)
test -d "$CURRENT"
echo "current_release=$CURRENT"
basename "$CURRENT"
test -f /opt/goldencreation/current/.env
echo "current_env_present=yes"

# Deployment log evidence for the live release. Do not read .deploy-sha.
ls -1 /opt/goldencreation/logs/deploy-*.log | tail -n 5
grep -h "deployment_status=ok" /opt/goldencreation/logs/deploy-*.log | tail -n 3

# Expected live identity before the security follow-up:
# /opt/goldencreation/releases/20261220T112028Z
# commit fc6792ba1e08fdbe62ef5d226aea79e3cdc0f2a9
```

Confirm the resolved `current` path and the latest successful deployment log match the verified live security baseline. If they do not, stop.

## 2. Confirm deploy configuration without printing secrets

`deploy.sh` currently reads `/opt/goldencreation/shared/.env`. The verified live configuration path is `/opt/goldencreation/current/.env`. Do not assume `shared/.env` exists.

```bash
set -euo pipefail
set +x

test -f /opt/goldencreation/current/.env
if [ ! -f /opt/goldencreation/shared/.env ]; then
  echo "STOP: deploy.sh requires /opt/goldencreation/shared/.env; verified live config is /opt/goldencreation/current/.env"
  exit 1
fi

python3 - <<'PY'
from pathlib import Path

def keys(path):
    values = {}
    for line in Path(path).read_text(encoding="utf-8", errors="replace").splitlines():
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key] = value.strip().strip('"').strip("'")
    return values

current = keys("/opt/goldencreation/current/.env")
shared = keys("/opt/goldencreation/shared/.env")
for label, env in (("current", current), ("shared", shared)):
    print(f"{label}_db_name_ok=" + ("yes" if env.get("DB_NAME") == "goldencreation_db" else "no"))
    print(f"{label}_node_env_production=" + ("yes" if env.get("NODE_ENV") == "production" else "no"))
    print(f"{label}_db_password_set=" + ("yes" if env.get("DB_PASSWORD") else "no"))
if current.get("DB_NAME") != "goldencreation_db" or shared.get("DB_NAME") != "goldencreation_db":
    raise SystemExit("STOP: production DB_NAME is not goldencreation_db")
PY
```

If `shared/.env` is missing, stop. Do not copy or invent a replacement during this procedure.

## 3. Deploy the security-baseline follow-up

This release adds the freeze guard and `product_categories` delete compatibility. It does not add STEP 41 navigation.

```bash
set -euo pipefail
set +x

SECURITY_SHA=REPLACE_WITH_APPROVED_SECURITY_SHA
test "${#SECURITY_SHA}" -eq 40
export DEPLOY_SHA="$SECURITY_SHA"
export GC_TEST_DB_NAME=gc_ci
export GC_TEST_DB_USER=gc_ci_user
bash /opt/goldencreation/deploy.sh --dry-run
bash /opt/goldencreation/deploy.sh
```

Confirm the new `current` path, health, and that `/api/catalog-write-freeze` reports `frozen: false` before continuing.

## 4. Activate the durable freeze and drain in-flight catalog mutations

Run these from the flattened live backend so Node loads `/opt/goldencreation/current/.env`.

```bash
set -euo pipefail
set +x

cd /opt/goldencreation/current
test -f .env
test -f scripts/catalog-write-freeze.js
test -f services/catalog-write-freeze.service.js

node scripts/catalog-write-freeze.js status
GC_OWNER_APPROVAL=STEP41-D5A-FREEZE node scripts/catalog-write-freeze.js freeze
PORT=5000 GC_OWNER_APPROVAL=STEP41-D5A-FREEZE node scripts/catalog-write-freeze.js drain
node scripts/catalog-write-freeze.js status
curl -fsS http://127.0.0.1:5000/api/catalog-write-freeze
curl -fsS http://127.0.0.1:5000/api/health | grep -q '"status":"ok"'
```

The status output must show `frozen: true` and `drained: true`. Catalog mutations must return HTTP 503. Public reads, checkout, payments, orders, and Delhivery remain available.

## 5. Fresh verified database backup after the freeze

```bash
set -euo pipefail
set +x

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BACKUP_DIR=/opt/goldencreation/backups/db
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
DUMP="$BACKUP_DIR/goldencreation_db-d5a-$STAMP.sql"
DEFAULTS=$(mktemp)
chmod 600 "$DEFAULTS"

python3 - <<PY
from pathlib import Path
env = {}
for line in Path("/opt/goldencreation/current/.env").read_text(encoding="utf-8", errors="replace").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    env[key] = value.strip().strip('"').strip("'")
if env.get("DB_NAME") != "goldencreation_db":
    raise SystemExit("STOP: DB_NAME is not goldencreation_db")
Path("$DEFAULTS").write_text(
    "[client]\n"
    f"host={env.get('DB_HOST', '127.0.0.1')}\n"
    f"port={env.get('DB_PORT', '3306')}\n"
    f"user={env['DB_USER']}\n"
    f"password={env['DB_PASSWORD']}\n",
    encoding="utf-8",
)
PY

mariadb-dump --defaults-file="$DEFAULTS" --single-transaction --quick --routines --triggers --events --skip-add-drop-table --default-character-set=utf8mb4 --hex-blob --result-file="$DUMP" goldencreation_db
rm -f "$DEFAULTS"
test -s "$DUMP"
sha256sum "$DUMP" | tee "$DUMP.sha256"
sha256sum -c "$DUMP.sha256"
chmod 600 "$DUMP" "$DUMP.sha256"
echo "backup_file=$DUMP"
```

Keep the dump checksum for the migration step. Do not print database passwords.

## 6. Stage the catalog candidate in a new unique directory

```bash
set -euo pipefail
set +x

CATALOG_SHA=REPLACE_WITH_APPROVED_CATALOG_SHA
test "${#CATALOG_SHA}" -eq 40
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
STAGE="/opt/goldencreation/staging/d5a-catalog-$STAMP"
test ! -e "$STAGE"
mkdir -p "$STAGE"
git init -q "$STAGE/src"
git -C "$STAGE/src" remote add origin https://github.com/golden-creation/golden-creation.git
git -C "$STAGE/src" fetch --depth 1 origin "$CATALOG_SHA"
git -C "$STAGE/src" checkout --detach FETCH_HEAD
test "$(git -C "$STAGE/src" rev-parse HEAD)" = "$CATALOG_SHA"

cd "$STAGE/src/backend"
test -f scripts/product-categories-production-migrate.js
test -f scripts/product-categories-b8-schema.js
test -f scripts/product-categories-b8-migration.sql
test -f scripts/catalog-write-freeze.js
test -f services/catalog-write-freeze.service.js
npm ci
node --input-type=module -e 'import "mysql2/promise"; console.log("migration_dependency_mysql2=ok")'
echo "staged_catalog_sha=$CATALOG_SHA"
echo "staging_directory=$STAGE"
```

Do not reuse or delete an older staging directory in this procedure.

## 7. Guarded product_categories migration

The migration verifies durable freeze and drain state. `GC_CATALOG_WRITES_FROZEN=yes` is only an owner acknowledgement.

Checkout and stock-changing order writes pause only while the migration lock is held.

```bash
set -euo pipefail
set +x

STAGE=REPLACE_WITH_STAGING_DIRECTORY_FROM_STEP_6
DUMP=REPLACE_WITH_BACKUP_FILE_FROM_STEP_5
export DUMP
test -d "$STAGE/src/backend"
test -s "$DUMP"
test -s "$DUMP.sha256"

cd "$STAGE/src/backend"
python3 - <<'PY'
from pathlib import Path
import os, subprocess, hashlib

env = os.environ.copy()
for line in Path("/opt/goldencreation/current/.env").read_text(encoding="utf-8", errors="replace").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    env[key] = value.strip().strip('"').strip("'")
if env.get("DB_NAME") != "goldencreation_db":
    raise SystemExit("STOP: DB_NAME is not goldencreation_db")
dump = Path(os.environ["DUMP"])
checksum = hashlib.sha256(dump.read_bytes()).hexdigest()
expected = Path(str(dump) + ".sha256").read_text(encoding="utf-8").split()[0].lower()
if checksum != expected:
    raise SystemExit("STOP: backup SHA-256 checksum mismatch")
env["GC_OWNER_APPROVAL"] = "STEP41-D1-APPROVED"
env["GC_TARGET_DB"] = "goldencreation_db"
env["GC_CATALOG_WRITES_FROZEN"] = "yes"
env["GC_BACKUP_FILE"] = str(dump)
env["GC_BACKUP_SHA256"] = checksum
raise SystemExit(subprocess.call(["node", "scripts/product-categories-production-migrate.js"], env=env))
PY
```

Export `DUMP` in the shell before the Python block, or substitute the absolute dump path into the script. If the migration fails, leave catalog writes frozen. Do not unfreeze.

## 8. Deploy the catalog candidate

```bash
set -euo pipefail
set +x

CATALOG_SHA=REPLACE_WITH_APPROVED_CATALOG_SHA
test "${#CATALOG_SHA}" -eq 40
export DEPLOY_SHA="$CATALOG_SHA"
export GC_TEST_DB_NAME=gc_ci
export GC_TEST_DB_USER=gc_ci_user
bash /opt/goldencreation/deploy.sh --dry-run
bash /opt/goldencreation/deploy.sh
```

Automatic code rollback restores the freeze-capable security follow-up and leaves `product_categories` in place. Catalog writes stay frozen after a failed deployment.

## 9. Post-deploy checks and explicit unfreeze

```bash
set -euo pipefail
set +x

cd /opt/goldencreation/current
curl -fsS http://127.0.0.1:5000/api/health | grep -q '"status":"ok"'
curl -fsS http://127.0.0.1:5000/api/catalog-write-freeze
node scripts/catalog-write-freeze.js status
```

Confirm storefront browsing, admin reads, checkout quote, and membership readiness. Unfreeze only after those checks pass:

```bash
set -euo pipefail
set +x
cd /opt/goldencreation/current
GC_OWNER_APPROVAL=STEP41-D5A-FREEZE node scripts/catalog-write-freeze.js unfreeze
node scripts/catalog-write-freeze.js status
```

## Failure recovery

- Failed freeze, drain, backup, staging, migration, or deployment: stop. Leave catalog writes frozen.
- Failed migration after `product_categories` exists: leave the additive table in place, keep writes frozen, inspect membership counts, and rerun the idempotent migration only after freeze and drain are confirmed again.
- Code rollback: restore the previous freeze-capable release symlink only. Do not drop `product_categories`. Do not restore a cost-exposing release.
- Unfreeze is never automatic.

## Checkout conflict

Catalog freeze leaves checkout available. `CREATE TABLE product_categories` takes metadata locks on `products` and `categories`, so checkout and order stock writes pause only during the migration lock.
