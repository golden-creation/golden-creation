import fs from "node:fs";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";

const SOURCE = "gc_48f_inv_itest";
const TARGET = "gc_49b_itest";
const MARIADB_BIN = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
const MARIADB_SECRET = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";

function refuse(database) {
  if (database !== TARGET) throw new Error(`Refusing database ${database}`);
}

async function copyTables(root, port) {
  refuse(TARGET);
  await root.query(`CREATE DATABASE IF NOT EXISTS \`${TARGET}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${TARGET}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(async () => {
    await root.query(`GRANT ALL PRIVILEGES ON \`${TARGET}\`.* TO 'gc_ci_user'@'%'`);
  });
  await root.query("FLUSH PRIVILEGES");
  const [tables] = await root.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
    [SOURCE]
  );
  for (const table of tables) {
    await root.query(`CREATE TABLE IF NOT EXISTS \`${TARGET}\`.\`${table.name}\` LIKE \`${SOURCE}\`.\`${table.name}\``);
  }
  const [created] = await root.query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
    [TARGET]
  );
  const [version] = await root.query("SELECT @@version AS version");
  console.log(JSON.stringify({ port, target: TARGET, tables: Number(created[0].n), version: version[0].version }));
}

async function prepareMysql() {
  const root = await mysql.createConnection({
    host: "127.0.0.1",
    port: 3308,
    user: "root",
    password: "",
    allowPublicKeyRetrieval: true,
  });
  await copyTables(root, 3308);
  await root.end();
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
  const tables = mariadbRoot(
    `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='${SOURCE}' AND TABLE_TYPE='BASE TABLE'`
  ).split(/\r?\n/).filter(Boolean);
  for (const table of tables) {
    mariadbRoot(`CREATE TABLE IF NOT EXISTS \`${TARGET}\`.\`${table}\` LIKE \`${SOURCE}\`.\`${table}\``);
  }
  const count = mariadbRoot(`SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='${TARGET}'`);
  const version = mariadbRoot("SELECT @@version");
  console.log(JSON.stringify({ port: 3312, target: TARGET, tables: Number(count), version }));
}

await prepareMysql();
await prepareMariadb();
