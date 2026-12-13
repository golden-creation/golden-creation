/**
 * Packaging Master MySQL admin HTTP gate (Step 352A).
 * Default OFF — local JSON admin store remains authoritative until explicitly enabled.
 */

export const PACKAGING_MASTER_MYSQL_ADMIN_FLAG = "PACKAGING_MASTER_MYSQL_ADMIN_ENABLED";

export function packagingMasterMysqlAdminEnabled(env = process.env) {
  return ["1", "true", "yes", "on"].includes(
    String(env[PACKAGING_MASTER_MYSQL_ADMIN_FLAG] ?? "false").trim().toLowerCase()
  );
}
