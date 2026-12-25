# STEP49-E read-only VPS preflight

Do not run these commands until the owner separately authorizes a read-only production session.

This package does not authorize migration, posting, website synchronization, commit, push, or deployment.

The last known production SHA is `64e952215b0b6c1812e83e3d602892a54c0a4055`. Treat it as unverified until this preflight records the live release pointer.

## Host checks

Use the Hostinger browser terminal. Do not print environment values, credentials, customer rows, or payment identifiers.

```bash
# STEP49-E read-only VPS preflight. No writes.
set +x
echo "=== current release pointer ==="
readlink -f /opt/goldencreation/current || true
ls -ld /opt/goldencreation/current /opt/goldencreation/releases 2>/dev/null || true
echo "=== deployed commit markers, no env values ==="
if [ -f /opt/goldencreation/current/package.json ]; then
  node -e "const p=require('/opt/goldencreation/current/package.json'); console.log('package_name', p.name||'');"
fi
if [ -d /opt/goldencreation/releases ]; then
  ls -1 /opt/goldencreation/releases | tail -n 20
fi
echo "=== production env presence, values hidden ==="
python3 - <<'PY'
from pathlib import Path
paths = [Path("/opt/goldencreation/shared/.env"), Path("/opt/goldencreation/current/.env")]
env = {}
used = None
for path in paths:
    if path.is_file():
        used = str(path)
        for raw in path.read_text(errors="ignore").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            env[key.strip()] = value.strip().strip('"').strip("'")
        break
print("env_file", used or "missing")
print("NODE_ENV", env.get("NODE_ENV", ""))
print("DB_NAME", env.get("DB_NAME", ""))
print("GC_ISOLATED_TEST_state", "unset" if env.get("GC_ISOLATED_TEST", "") == "" else "set")
print("BUSY_API_network_flag_present", "BUSY_API" in "".join(env.keys()) or "BUSY_NETWORK" in "".join(env.keys()))
PY
echo "=== record live SHA separately from the release directory name if a SHA file exists ==="
for f in /opt/goldencreation/current/COMMIT /opt/goldencreation/current/.commit /opt/goldencreation/shared/DEPLOY_SHA; do
  if [ -f "$f" ]; then echo "sha_file=$f"; tr -d '\n' < "$f"; echo; fi
done
```

## Database checks

Copy `backend/scripts/step49e-production-readonly-preflight.sql` to the VPS only after owner approval.

```bash
# Use the production socket client. Do not echo DB_PASSWORD.
# Stop if required inventory tables or columns are missing.
# Stop if duplicate movement_key rows, negative physical stock, or reserved overcommit rows are non-zero.
# If the table listing shows product_unit_conversions or inventory_verified_uom_conversions,
# run the commented count queries at the end of the SQL file as separate read-only statements.
mysql --protocol=socket --database=goldencreation_db --batch --raw < /path/to/step49e-production-readonly-preflight.sql
```

Do not run `step49d-inventory-migration.sql` or `step49d-inventory-migration-runner.js` on production in this step.

## Stop conditions

- Live SHA is not the owner-approved inventory baseline.
- Schema kind is historical, mixed, incomplete, or unknown.
- `inventory_order_movements` is missing or lacks unique `movement_key`.
- Historical `product_unit_conversions` shape is incompatible and no verified conversion source exists.
- Duplicate keys, negative stock, or reserved overcommit rows are present.
