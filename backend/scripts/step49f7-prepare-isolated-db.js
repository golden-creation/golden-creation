import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

const TARGETS = ["gc_49f7_itest", "gc_49f7_conflict_itest", "gc_49f7_partial_itest"];
const MARIADB_BIN = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
const MARIADB_SECRET = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";

function refuse(database) {
  if (!TARGETS.includes(database)) throw new Error(`Refusing database ${database}`);
  return refuseInventorySchemaTarget(database);
}

function mariadbRoot(sql) {
  if (!fs.existsSync(MARIADB_BIN) || !fs.existsSync(MARIADB_SECRET)) {
    throw new Error("Isolated MariaDB client or root secret is missing");
  }
  const password = fs.readFileSync(MARIADB_SECRET, "utf8").trim();
  const result = spawnSync(MARIADB_BIN, ["-h", "127.0.0.1", "-P", "3312", "-u", "root", "-N", "-e", sql], {
    env: { ...process.env, MYSQL_PWD: password },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || "MariaDB isolated prepare failed");
  }
  return String(result.stdout || "").trim();
}

for (const database of TARGETS) {
  refuse(database);
  mariadbRoot(`DROP DATABASE IF EXISTS \`${database}\``);
  mariadbRoot(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  mariadbRoot(`GRANT ALL PRIVILEGES ON \`${database}\`.* TO 'gc_ci_user'@'127.0.0.1'`);
}
mariadbRoot("FLUSH PRIVILEGES");
const version = mariadbRoot("SELECT @@version");
console.log(JSON.stringify({ port: 3312, targets: TARGETS, version }));
