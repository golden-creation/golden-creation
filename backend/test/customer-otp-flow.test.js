import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mysql from "mysql2/promise";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const DB = "gc_otp_flow_itest";
const TABLES = [
  `CREATE TABLE users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160), email VARCHAR(190) UNIQUE,
    phone VARCHAR(40) UNIQUE, google_id VARCHAR(190), otp VARCHAR(12), otp_expires_at DATETIME,
    is_verified TINYINT(1) NOT NULL DEFAULT 0, profile_image LONGTEXT) ENGINE=InnoDB`,
  "CREATE TABLE categories (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160)) ENGINE=InnoDB",
  `CREATE TABLE products (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255), sku VARCHAR(80), price DECIMAL(12,2),
    stock_quantity INT DEFAULT 0, status VARCHAR(30), category_id INT, deleted_at DATETIME NULL) ENGINE=InnoDB`,
  `CREATE TABLE product_variants (id INT AUTO_INCREMENT PRIMARY KEY, product_id INT, stock INT, status VARCHAR(30),
    visibility VARCHAR(30)) ENGINE=InnoDB`,
  "CREATE TABLE product_images (id INT AUTO_INCREMENT PRIMARY KEY, product_id INT, image_url TEXT) ENGINE=InnoDB",
];

function ready() {
  const port = String(process.env.DB_PORT || "");
  if (process.env.DB_NAME !== "gc_ci") return false;
  if (["3308", "3312"].includes(port)) return true;
  return process.env.GITHUB_ACTIONS === "true" && port === "3306" && process.env.DB_USER === "root";
}

function rootPassword(port) {
  if (port === 3312) return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  return port === 3306 ? process.env.DB_PASSWORD || "" : "";
}

test("mocked mobile OTP registration, login, session, cart and address flow", { skip: !ready(), timeout: 90000 }, async () => {
  const port = Number(process.env.DB_PORT);
  const password = rootPassword(port);
  const admin = await mysql.createConnection({ host: "127.0.0.1", port, user: "root", password, allowPublicKeyRetrieval: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-otp-flow-"));
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${DB}\``);
    await admin.query(`CREATE DATABASE \`${DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await admin.query(`USE \`${DB}\``);
    for (const table of TABLES) await admin.query(table);
    const envFile = path.join(dir, "otp-flow.env");
    const values = {
      NODE_ENV: "development",
      DB_HOST: "127.0.0.1",
      DB_PORT: String(port),
      DB_USER: "root",
      DB_PASSWORD: password,
      DB_NAME: DB,
      RUN_STARTUP_JOBS: "false",
      ALLOW_DATA_SEED: "no",
      MAILER_CLOUD_ENABLED: "false",
      NIMBUS_SMS_ENABLED: "false",
      JWT_SECRET: "otp-flow-admin-secret",
      DOTENV_CONFIG_PATH: envFile,
    };
    fs.writeFileSync(envFile, Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n"));
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, ...values };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    const cwd = path.join(here, "..");
    await run(process.execPath, ["scripts/ensure-customer-mobile-schema.js"], { cwd, env });
    const result = await run(process.execPath, ["test/customer-otp-flow-runner.js"], { cwd, env, timeout: 60000 })
      .catch((error) => { throw new Error(`${error.stdout}\n${error.stderr}`); });
    assert.match(result.stdout, /OTP_FLOW_OK/);
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS \`${DB}\``);
    await admin.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
