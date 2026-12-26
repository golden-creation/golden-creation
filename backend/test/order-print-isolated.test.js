import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { loadOrderPrintBatch } from "../services/order-print.service.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing print fixture database ${name}`);
}

function isolatedReady() {
  try {
    isolatedDatabase(process.env.DB_NAME);
    return ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase());
  } catch {
    return false;
  }
}

async function connection() {
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: isolatedDatabase(process.env.DB_NAME),
  });
}

async function ensurePrintColumns(db) {
  const [columns] = await db.query("SHOW COLUMNS FROM orders");
  const names = new Set(columns.map((column) => column.Field));
  const additions = [
    ["sequential_order_no", "sequential_order_no INT NULL"],
    ["payment_status", "payment_status VARCHAR(40) NULL"],
    ["amount_paid", "amount_paid DECIMAL(10,2) NOT NULL DEFAULT 0"],
    ["cod_due", "cod_due DECIMAL(10,2) NOT NULL DEFAULT 0"],
    ["cod_collected_at", "cod_collected_at DATETIME NULL"],
    ["delivery_method", "delivery_method VARCHAR(40) NULL"],
    ["partial_advance_percent", "partial_advance_percent DECIMAL(5,2) NULL"],
    ["porter_booking_reference", "porter_booking_reference VARCHAR(80) NULL"],
  ];
  for (const [name, definition] of additions) {
    if (!names.has(name)) {
      await db.query(`ALTER TABLE orders ADD COLUMN ${definition}`);
    }
  }
}

test("isolated gc_ci print load is read-only and uses stored payment amounts", async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }
  const db = await connection();
  const marker = `GC-PRINT-${Date.now()}`;
  let orderId = 0;
  try {
    await ensurePrintColumns(db);
    const [orderResult] = await db.query(
      `
        INSERT INTO orders (
          order_number, sequential_order_no, customer_name, customer_email, customer_phone,
          street_address, city, state, zip_code, payment_method, payment_status,
          amount_paid, cod_due, subtotal, shipping_fee, tax_amount, discount_code, discount_amount,
          total_amount, order_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [marker, 42, "Print Fixture", "print-fixture@example.test", "9999900099", "1 Fixture Road", "Gurugram", "Haryana", "122011", "Partial COD", "Partially Paid", 250, 750, 1000, 0, 0, "FIX10", 10, 1000, "Processing"]
    );
    orderId = orderResult.insertId;
    await db.query(
      `
        INSERT INTO order_items (order_id, product_name, quantity, price, line_total, variant_sku, variant_title, gst_inclusive, gst_rate, gst_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [orderId, "Fixture Pen", 1, 1000, 1000, "FIX-SKU", "Black", 1, 18, 152.54]
    );
    const [before] = await db.query("SELECT payment_status, amount_paid, cod_due, order_status, updated_at FROM orders WHERE id = ?", [orderId]);
    const query = async (sql, params = []) => {
      if (!/^\s*SELECT /i.test(String(sql).replace(/\s+/g, " ").trim())) {
        throw new Error("Print fixture query attempted a write");
      }
      const [rows] = await db.query(sql, params);
      return rows;
    };
    const dto = await loadOrderPrintBatch({ query, ids: [orderId], documentType: "order-sheet" });
    const slip = await loadOrderPrintBatch({ query, ids: [orderId], documentType: "packing-slip" });
    const [after] = await db.query("SELECT payment_status, amount_paid, cod_due, order_status, updated_at FROM orders WHERE id = ?", [orderId]);
    assert.equal(dto.orders[0].payment.amountPaid, 250);
    assert.equal(dto.orders[0].payment.codDue, 750);
    assert.equal(dto.orders[0].items[0].sku, "FIX-SKU");
    assert.equal(slip.orders[0].payment, undefined);
    assert.deepEqual(after[0], before[0]);
  } finally {
    if (orderId) {
      await db.query("DELETE FROM order_items WHERE order_id = ?", [orderId]);
      await db.query("DELETE FROM orders WHERE id = ?", [orderId]);
    }
    await db.end();
  }
});
