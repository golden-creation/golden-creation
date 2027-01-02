import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mysql from "mysql2/promise";
import {
  checkContactChallenge,
  encodeStoredOtp,
  issueContactChallenge,
  otpExpiry,
  otpMatches,
  otpScope,
  parseStoredOtp,
  resendWaitSeconds,
} from "../services/customer-otp.js";
import { staffChangeDenied } from "../services/staff-role-guard.js";
import { createSchemaProbeCache } from "../services/schema-probe-cache.js";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const DB = "gc_closure_itest";

const ORDER_COLUMNS = "sequential_order_no,customer_name,customer_email,customer_phone,street_address,city,state,zip_code,payment_method,subtotal,shipping_fee,tax_amount,discount_code,discount_amount,total_amount,payment_status,amount_paid,cod_due,delivery_method,partial_advance_percent,porter_booking_reference,porter_status,order_status,tracking_url,logistics_provider,razorpay_order_id";
const ITEM_COLUMNS = "variant_sku,variant_title,item_type,bundle_name,bundle_items,product_name,quantity,price,line_total,gst_inclusive,gst_rate,gst_amount,variant_options";
const columns = (list) => list.split(",").map((name) => `${name} VARCHAR(190) NULL`).join(", ");

const TABLES = [
  `CREATE TABLE users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160), email VARCHAR(190) UNIQUE,
    phone VARCHAR(40) UNIQUE, google_id VARCHAR(190), otp VARCHAR(12), otp_expires_at DATETIME,
    is_verified TINYINT(1) NOT NULL DEFAULT 0, profile_image LONGTEXT)`,
  `CREATE TABLE orders (id INT AUTO_INCREMENT PRIMARY KEY, order_number VARCHAR(40), user_id INT,
    ${columns(ORDER_COLUMNS)}, delivered_at DATETIME, created_at DATETIME, payment_expires_at DATETIME)`,
  `CREATE TABLE order_items (id INT AUTO_INCREMENT PRIMARY KEY, order_id INT, product_id INT, variant_id INT, ${columns(ITEM_COLUMNS)})`,
  `CREATE TABLE return_requests (id INT AUTO_INCREMENT PRIMARY KEY, order_id INT, request_type VARCHAR(40),
    status VARCHAR(40) DEFAULT 'Requested', reason TEXT, internal_remarks TEXT, requested_by VARCHAR(190),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE return_request_history (id INT AUTO_INCREMENT PRIMARY KEY, request_id INT, status VARCHAR(40),
    internal_remarks TEXT, changed_by VARCHAR(190))`,
  `CREATE TABLE admins (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160), email VARCHAR(190) UNIQUE,
    password VARCHAR(255), role VARCHAR(80), phone VARCHAR(40), location VARCHAR(190), profile_image LONGTEXT,
    two_factor_enabled TINYINT(1) DEFAULT 0, status VARCHAR(40), permissions LONGTEXT, last_login_at DATETIME,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE admin_auth_otps (id INT AUTO_INCREMENT PRIMARY KEY, admin_id INT NOT NULL, purpose VARCHAR(40) NOT NULL,
    otp_hash VARCHAR(255) NOT NULL, challenge_token_hash VARCHAR(128), attempts INT NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL, consumed_at DATETIME, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE admin_activity (id INT AUTO_INCREMENT PRIMARY KEY, admin_id INT, actor VARCHAR(160),
    action VARCHAR(160), module VARCHAR(80), detail VARCHAR(255), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE TABLE products (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255), stock_quantity INT DEFAULT 0,
    reorder_level INT DEFAULT 0, deleted_at DATETIME NULL)`,
  `CREATE TABLE product_stock_counts (id INT AUTO_INCREMENT PRIMARY KEY, product_id INT, bucket VARCHAR(30),
    stock_on_hand INT DEFAULT 0, reserved_stock INT DEFAULT 0, reorder_level INT DEFAULT 0)`,
  `CREATE TABLE low_stock_alert_state (id INT AUTO_INCREMENT PRIMARY KEY, catalog VARCHAR(40), product_id INT,
    is_low BOOLEAN NOT NULL DEFAULT FALSE, last_alerted_at DATETIME, UNIQUE KEY uq_low_stock_alert (catalog, product_id))`,
  `CREATE TABLE admin_notifications (id INT AUTO_INCREMENT PRIMARY KEY, type VARCHAR(60), title VARCHAR(255),
    message TEXT, link VARCHAR(255), dedupe_key VARCHAR(190) UNIQUE)`,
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

test("customer OTP is stored as a scoped keyed digest", () => {
  const scope = otpScope("phone", "9876500000");
  const stored = encodeStoredOtp(scope, "123456");
  assert.equal(stored.length, 12);
  assert.equal(stored.includes("123456"), false);
  const { attempts, digest } = parseStoredOtp(stored);
  assert.equal(attempts, 0);
  assert.equal(otpMatches(scope, "123456", digest), true);
  assert.equal(otpMatches(scope, "654321", digest), false);
  assert.equal(otpMatches(otpScope("email", "9876500000"), "123456", digest), false);
  assert.equal(parseStoredOtp("123456"), null);
});

test("OTP resend cooldown is derived from the stored expiry", () => {
  const now = Date.UTC(2026, 0, 1);
  const expiry = otpExpiry(now);
  assert.equal(resendWaitSeconds(expiry, now), 30);
  assert.equal(resendWaitSeconds(expiry, now + 10_000), 20);
  assert.equal(resendWaitSeconds(expiry, now + 30_000), 0);
  assert.equal(resendWaitSeconds(null, now), 0);
});

test("contact change challenges are bound to the target and limited", () => {
  const code = issueContactChallenge(77, "email", "a@goldencreation.test");
  assert.equal(checkContactChallenge(77, "email", "b@goldencreation.test", code).ok, false);
  assert.equal(checkContactChallenge(77, "email", "a@goldencreation.test", code).ok, true);
  const wrong = code === "111111" ? "222222" : "111111";
  for (let i = 0; i < 5; i += 1) assert.equal(checkContactChallenge(77, "email", "a@goldencreation.test", wrong).status, 400);
  assert.equal(checkContactChallenge(77, "email", "a@goldencreation.test", code).status, 429);
});

test("staff role guard protects Super Admin without removing Technical Developer access", () => {
  const superAdmin = { role: "Super Admin" };
  const developer = { role: "Technical Developer" };
  const manager = { role: "Store Manager" };
  assert.equal(staffChangeDenied({ actor: superAdmin, target: manager, nextRole: "Technical Developer" }), "");
  assert.equal(staffChangeDenied({ actor: developer, target: manager, nextRole: "Store Manager" }), "");
  assert.equal(staffChangeDenied({ actor: developer, target: developer, nextRole: "Technical Developer" }), "");
  assert.ok(staffChangeDenied({ actor: developer, target: superAdmin }));
  assert.ok(staffChangeDenied({ actor: developer, nextRole: "Technical Developer" }));
  assert.ok(staffChangeDenied({ actor: manager, target: manager, nextRole: "technical developer" }));
  assert.ok(staffChangeDenied({ actor: manager, target: developer }));
});

test("schema probe cache reuses metadata reads only", async () => {
  const seen = [];
  const query = createSchemaProbeCache()(async (sql) => { seen.push(sql); return [{ present: 1 }]; });
  const probe = "SELECT 1 AS present FROM information_schema.TABLES WHERE TABLE_NAME = ?";
  const first = await query(probe, ["products"]);
  first[0].present = 0;
  assert.equal((await query(probe, ["products"]))[0].present, 1);
  await query("SELECT id FROM products WHERE id = ?", [1]);
  await query("SELECT id FROM products WHERE id = ?", [1]);
  await query("ALTER TABLE products ADD COLUMN x INT");
  await query(probe, ["products"]);
  assert.equal(seen.filter((sql) => sql === probe).length, 2);
  assert.equal(seen.filter((sql) => sql.startsWith("SELECT id")).length, 2);
});

test("order ownership, admin logout revocation and scoped low-stock refresh", { skip: !ready(), timeout: 120000 }, async () => {
  const port = Number(process.env.DB_PORT);
  const password = rootPassword(port);
  const admin = await mysql.createConnection({ host: "127.0.0.1", port, user: "root", password, allowPublicKeyRetrieval: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-closure-"));
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${DB}\``);
    await admin.query(`CREATE DATABASE \`${DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await admin.query(`USE \`${DB}\``);
    for (const table of TABLES) await admin.query(`${table} ENGINE=InnoDB`);
    const envFile = path.join(dir, "closure.env");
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
      RECAPTCHA_SECRET_KEY: "",
      JWT_SECRET: "closure-admin-secret",
      CUSTOMER_JWT_SECRET: "closure-customer-secret",
      RAZORPAY_KEY_SECRET: "closure-razorpay-secret",
      DOTENV_CONFIG_PATH: envFile,
    };
    fs.writeFileSync(envFile, Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n"));
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, ...values };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    const cwd = path.join(here, "..");
    await run(process.execPath, ["scripts/ensure-customer-mobile-schema.js"], { cwd, env });
    const result = await run(process.execPath, ["test/release-closure-security-runner.js"], { cwd, env, timeout: 90000 })
      .catch((error) => { throw new Error(`${error.stdout}\n${error.stderr}`); });
    assert.match(result.stdout, /CLOSURE_SECURITY_OK/);
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS \`${DB}\``);
    await admin.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
