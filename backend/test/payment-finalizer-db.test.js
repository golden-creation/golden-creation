import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import test from "node:test";
import { applyCapturedPayment } from "../services/payment-finalizer.js";
import { assertDestructiveTarget } from "./destructive-target.js";

const enabled = process.env.GC_PAY_DB_TEST === "1";

function captured(orderId, paymentId, amount) {
  return {
    providerOrderId: orderId,
    providerPaymentId: paymentId,
    amount,
    eventType: "payment.captured",
    payload: { id: paymentId, order_id: orderId, status: "captured", currency: "INR" },
  };
}

async function schema(conn) {
  await conn.query("DROP TABLE IF EXISTS payment_transactions, orders, products, sequential_order_counters");
  await conn.query(`CREATE TABLE products (id INT PRIMARY KEY, stock_quantity DECIMAL(12,3) NOT NULL)`);
  await conn.query(`CREATE TABLE orders (
    id INT PRIMARY KEY,
    razorpay_order_id VARCHAR(100),
    razorpay_payment_id VARCHAR(100) NULL,
    payment_status VARCHAR(30),
    order_status VARCHAR(30),
    payment_method VARCHAR(40),
    total_amount DECIMAL(12,2),
    amount_paid DECIMAL(12,2) DEFAULT 0,
    cod_due DECIMAL(12,2) DEFAULT 0,
    stock_restored_at DATETIME NULL,
    payment_completed_at DATETIME NULL,
    payment_expires_at DATETIME NULL,
    sequential_order_no BIGINT UNSIGNED NULL,
    UNIQUE KEY uq_orders_sequential_order_no (sequential_order_no)
  )`);
  await conn.query(`CREATE TABLE payment_transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    order_id INT NOT NULL,
    provider VARCHAR(40) NOT NULL,
    provider_order_id VARCHAR(120) NULL,
    provider_payment_id VARCHAR(120) NULL,
    event_type VARCHAR(80) NOT NULL,
    status VARCHAR(40) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    payload_json LONGTEXT NULL,
    UNIQUE KEY uq_payment_transaction_event (provider, provider_order_id, provider_payment_id, event_type)
  )`);
  await conn.query(`CREATE TABLE sequential_order_counters (
    counter_name VARCHAR(32) PRIMARY KEY,
    next_value BIGINT UNSIGNED NOT NULL
  )`);
  await conn.query("INSERT INTO sequential_order_counters (counter_name, next_value) VALUES ('confirmed_order', 16)");
  await conn.query("INSERT INTO products (id, stock_quantity) VALUES (1, 10)");
  await conn.query(`INSERT INTO orders
    (id, razorpay_order_id, payment_status, order_status, payment_method, total_amount, amount_paid, cod_due)
    VALUES
    (33, 'order_33', 'Failed', 'Delivered', 'Razorpay', 2400, 0, 0),
    (42, 'order_42', 'Failed', 'Processing', 'Partial COD', 1395, 0, 1255.50),
    (43, 'order_43', 'Failed', 'Cancelled', 'Razorpay', 100, 0, 0)`);
  await conn.query("UPDATE orders SET stock_restored_at = NOW() WHERE id = 43");
}

async function withTransaction(pool, fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const query = async (sql, values = []) => {
      const [rows] = await conn.query(sql, values);
      return rows;
    };
    const result = await fn(query);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

test("synthetic orders 33 and 42 record payment without reopening fulfilment or changing stock", { skip: enabled ? false : "isolated payment database is required" }, async () => {
  const pool = mysql.createPool({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME,
  });
  const [identity] = await pool.query("SELECT VERSION() AS version, DATABASE() AS databaseName, @@port AS port, @@datadir AS datadir, CURRENT_USER() AS user");
  assertDestructiveTarget({
    purpose: "payment",
    identity: {
      version: identity[0].version,
      database: identity[0].databaseName,
      port: identity[0].port,
      datadir: identity[0].datadir,
      host: process.env.DB_HOST,
      user: identity[0].user,
    },
  });
  await schema(pool);
  const queryable = async (sql, values = []) => {
    const [rows] = await pool.query(sql, values);
    return rows;
  };

  const delivered = await withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_33", "pay_33", 2400)));
  assert.equal(delivered.plan.preserveFulfilment, true);
  const repeat = await withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_33", "pay_33", 2400)));
  assert.equal(repeat.plan.action, "already_paid");
  await assert.rejects(
    () => withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_33", "pay_other", 2400))),
    (error) => error.code === "PAYMENT_REJECTED"
  );

  const partial = await withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_42", "pay_42", 139.5)));
  assert.equal(partial.plan.paymentStatus, "Partially Paid");
  await withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_42", "pay_42", 139.5)));

  const flagged = await withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_43", "pay_43", 100)));
  assert.equal(flagged.flagged, true);
  await withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_43", "pay_43", 100)));
  await assert.rejects(
    () => withTransaction(pool, (query) => applyCapturedPayment(query, { ...captured("order_33", "pay_bad", 100), payload: { id: "pay_bad", order_id: "order_33", status: "captured", currency: "USD" } })),
    /INR|currency|match|captured/i
  );

  await Promise.all([
    withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_42", "pay_42", 139.5))),
    withTransaction(pool, (query) => applyCapturedPayment(query, captured("order_42", "pay_42", 139.5))),
  ]);

  const [orders] = await pool.query("SELECT id, order_status, payment_status, amount_paid, cod_due, sequential_order_no FROM orders ORDER BY id");
  const byId = Object.fromEntries(orders.map((row) => [row.id, row]));
  assert.equal(byId[33].order_status, "Delivered");
  assert.equal(byId[33].payment_status, "Paid");
  assert.equal(Number(byId[33].amount_paid), 2400);
  assert.equal(String(byId[33].sequential_order_no), "16");
  assert.equal(byId[42].order_status, "Processing");
  assert.equal(byId[42].payment_status, "Partially Paid");
  assert.equal(Number(byId[42].amount_paid), 139.5);
  assert.equal(Number(byId[42].cod_due), 1255.5);
  assert.equal(String(byId[42].sequential_order_no), "17");
  assert.equal(byId[43].payment_status, "Failed");
  assert.equal(byId[43].order_status, "Cancelled");
  const [stock] = await pool.query("SELECT stock_quantity FROM products WHERE id = 1");
  assert.equal(Number(stock[0].stock_quantity), 10);
  const [payments] = await pool.query("SELECT order_id, COUNT(*) AS n, SUM(amount) AS amount FROM payment_transactions WHERE status = 'Paid' GROUP BY order_id");
  const paid = Object.fromEntries(payments.map((row) => [row.order_id, row]));
  assert.equal(Number(paid[33].n), 1);
  assert.equal(Number(paid[33].amount), 2400);
  assert.equal(Number(paid[42].n), 1);
  assert.equal(Number(paid[42].amount), 139.5);
  await queryable("SELECT 1");
  await pool.end();
});
