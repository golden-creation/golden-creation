import fs from "node:fs";
import crypto from "node:crypto";

const sqlPath = new URL("./step49f5-production-readonly-preflight.sql", import.meta.url);
const outPath = new URL("../../outputs/step49-inventory/STEP49F5-vps-preflight-command.sh", import.meta.url);
const sql = fs.readFileSync(sqlPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
const expected = crypto.createHash("sha256").update(sql, "utf8").digest("hex");
const command = `# STEP49-F5 read-only production preflight. Owner-authorized execution only.
# No migration, posting, commit, push, or deployment.
# Old STEP49-D migration is superseded and must not be executed.
# Proposed F4 migration checksum: fbedb793b7ba83a3bc6a890fc5398f1e58dd30044af400ea2aef03131fdc8871
set +x
set -euo pipefail
umask 077
WORKDIR=$(mktemp -d /tmp/step49f5-preflight.XXXXXX)
cleanup() { rm -rf "$WORKDIR"; }
trap cleanup EXIT
SQL_FILE="$WORKDIR/step49f5-production-readonly-preflight.sql"
cat > "$SQL_FILE" <<'STEP49F5_SQL'
${sql}STEP49F5_SQL
EXPECTED='${expected}'
ACTUAL=$(sha256sum "$SQL_FILE" | awk '{print $1}')
echo "preflight_sha256=$ACTUAL"
if [ "$ACTUAL" != "$EXPECTED" ]; then
  echo 'FAIL checksum mismatch; aborting before SQL execution'
  exit 1
fi
echo 'PASS checksum'
IDENTITY=$(mysql --protocol=socket --database=goldencreation_db --batch --raw --skip-column-names -e "SELECT CONCAT(DATABASE(), ' ', VERSION())")
echo "identity=$IDENTITY"
case "$IDENTITY" in
  "goldencreation_db 10.11."*) ;;
  *) echo 'FAIL database identity or MariaDB version; aborting'; exit 1 ;;
esac
mysql --protocol=socket --database=goldencreation_db --batch --raw < "$SQL_FILE"
echo 'STEP49-F5 read-only preflight completed. Review every PASS/FAIL row. Do not migrate.'
`;
fs.writeFileSync(outPath, command.replace(/\r\n/g, "\n"));
console.log(JSON.stringify({ expected, bytes: Buffer.byteLength(sql), out: outPath.pathname }));
