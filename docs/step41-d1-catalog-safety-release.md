# STEP 41-D1 catalog safety release procedure

This procedure is preparatory only. Do not execute production migration, PM2 restart, or deployment without separate owner approval.

## Production identity, read-only

Run only after owner approval. These commands print the deployed SHA and whether `JWT_SECRET` is set. They do not print secret values.

```bash
# Deployed release identity
readlink -f /opt/goldencreation/current
basename "$(readlink -f /opt/goldencreation/current)"
tr -d '\n' < /opt/goldencreation/current/.deploy-sha 2>/dev/null || true
git -C /opt/goldencreation/current rev-parse HEAD 2>/dev/null || true

# JWT_SECRET presence and minimum length only
python3 - <<'PY'
from pathlib import Path
text = Path("/opt/goldencreation/shared/.env").read_text(encoding="utf-8", errors="replace")
value = ""
for line in text.splitlines():
    if line.startswith("JWT_SECRET="):
        value = line.split("=", 1)[1].strip().strip('"').strip("'")
        break
print("jwt_secret_configured=" + ("yes" if value else "no"))
print("jwt_secret_length_ok=" + ("yes" if len(value) >= 32 else "no"))
print("jwt_secret_is_default=" + ("yes" if value == "local_dev_secret_change_before_deploy" else "no"))
PY
```

Select a security-only rollback baseline only after the live SHA is known. Do not roll back to `1d21c64`, `92c42a9`, or `5229158`; those releases expose variant purchase cost on public catalog reads.

## Guarded product_categories migration

1. Obtain explicit owner approval.
2. Confirm the target database is `goldencreation_db`.
3. Freeze catalog writes: stop admin product create/update/import/delete for the migration window.
4. Take a production backup with `mariadb-dump --single-transaction` and verify SHA-256.
5. Run read-only preflight: `products` and `categories` exist; record whether `product_categories` already exists and which foreign keys are present.
6. Execute `backend/scripts/product-categories-production-migrate.js` only with:
   - `GC_OWNER_APPROVAL=STEP41-D1-APPROVED`
   - `GC_TARGET_DB=goldencreation_db`
   - `GC_CATALOG_WRITES_FROZEN=yes`
   - `GC_BACKUP_FILE` and matching `GC_BACKUP_SHA256`
7. Confirm valid primary membership counts, no duplicate primaries, no primary mismatches, and preserved additional memberships.
8. If the script fails after creating the table, leave catalog writes frozen, inspect membership counts, and rerun the idempotent migration. Do not drop product or category rows.
9. Restart PM2 for `goldencreation-api` so membership readiness is probed again.
10. Check `/api/health`, storefront, and admin. Unfreeze catalog writes only after those checks pass.

Application startup must not run this migration.

## Rollback

- Code rollback restores the previous release symlink only. It does not restore the database.
- After this catalog SHA is live, rollback must keep purchase-cost stripping. Do not restore a known cost-exposing release.
- If `product_categories` was created, leave the additive table in place. Older code ignores it and continues to use `products.category_id`.
