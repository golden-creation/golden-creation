import fs from "node:fs";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

const TARGET = "gc_49f4_itest";
const MARIADB_BIN = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
const MARIADB_SECRET = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";

function refuse(database) {
  if (database !== TARGET) throw new Error(`Refusing database ${database}`);
  return refuseInventorySchemaTarget(database);
}

async function prepareMysql() {
  refuse(TARGET);
  const root = await mysql.createConnection({
    host: "127.0.0.1",
    port: 3308,
    user: "root",
    password: "",
    allowPublicKeyRetrieval: true,
  });
  await root.query(`CREATE DATABASE IF NOT EXISTS \`${TARGET}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${TARGET}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(async () => {
    await root.query(`GRANT ALL PRIVILEGES ON \`${TARGET}\`.* TO 'gc_ci_user'@'%'`);
  });
  await root.query("FLUSH PRIVILEGES");
  const [version] = await root.query("SELECT @@version AS version");
  await root.end();
  console.log(JSON.stringify({ port: 3308, target: TARGET, version: version[0].version }));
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

async function prepareMariadb() {
  refuse(TARGET);
  mariadbRoot(`CREATE DATABASE IF NOT EXISTS \`${TARGET}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  mariadbRoot(`GRANT ALL PRIVILEGES ON \`${TARGET}\`.* TO 'gc_ci_user'@'127.0.0.1'`);
  mariadbRoot("FLUSH PRIVILEGES");
  const version = mariadbRoot("SELECT @@version");
  console.log(JSON.stringify({ port: 3312, target: TARGET, version }));
}

await prepareMysql();
await prepareMariadb();
