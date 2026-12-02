#!/bin/bash
# Step 338 deployment wrapper. Prepared only. Do not run until the owner approves.
# Pinned candidate. This file does not contain the previous production SHA as its target.
set -euo pipefail
set +x

CANDIDATE="2c21b2e2ec41be6b245f577f71b8d92d4ecfb104"
CURRENT_PRODUCTION="a3c14c44b753a0af71af83f580dc4774c7ee3d8b"

echo "candidate=$CANDIDATE"
echo "expected_current_production=$CURRENT_PRODUCTION"
echo "schema_migration=none"
echo "database_import=no"
echo "shared_env_copy=yes"
echo "media_and_customer_data=preserved"
echo "backup=mariadb-dump of goldencreation_db before the symlink switch"
echo "rollback=point current and PM2 back at the previous release; database is not restored"

if [ "${STEP338_EXECUTE:-}" != "yes" ]; then
  echo "STOP: deployment is not approved"
  exit 0
fi

export DEPLOY_SHA="$CANDIDATE"
exec "$(cd "$(dirname "$0")" && pwd)/deploy.sh" "$@"
