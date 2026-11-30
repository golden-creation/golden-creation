import assert from "node:assert/strict";
import fs from "node:fs";
import mysql from "mysql2";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { allocateCustomerOrderNumber, ensureOrderNumberCounter, orderCounterMigrationAllowed, withOrderTransaction } from "../services/order-number.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function fakeAllocator(existing = []) {
  const taken = new Set(existing.map(String));
  let next = 1;
  return async (sql, values = []) => {
    const statement = sql.trim();
    if (statement.startsWith("UPDATE order_number_counters")) {
      const reserved = Number(values[0]) - 1;
      taken.add(String(reserved));
      next = Number(values[0]);
      return { affectedRows: 1 };
    }
    if (sql.includes("SELECT next_value")) return [{ next_value: next }];
    if (sql.includes("floor_value")) {
      const numeric = [...taken].filter((value) => /^[0-9]+$/.test(value)).map(Number);
      return [{ floor_value: numeric.length ? Math.max(...numeric) : 0 }];
    }
    if (sql.includes("SELECT id")) {
      const candidate = String(values[0]);
      const numericHit = [...taken].some((value) => /^[0-9]+$/.test(value) && Number(value) === Number(values[1]));
      return taken.has(candidate) || numericHit ? [{ id: 1 }] : [];
    }
    return { affectedRows: 1 };
  };
}

test("production database is refused by the order number migration", async () => {
  assert.equal(orderCounterMigrationAllowed({ DB_NAME: "goldencreation_db" }), false);
  await assert.rejects(
    () => allocateCustomerOrderNumber(async () => {
      throw new Error("query should not run");
    }, { DB_NAME: "goldencreation_db" }),
    /not approved/
  );
});

test("allocation skips existing numeric order numbers above the current id", async () => {
  const query = fakeAllocator(["GC-100", "5000", "009"]);
  const first = await allocateCustomerOrderNumber(query, { DB_NAME: "gc_safe_itest" });
  const second = await allocateCustomerOrderNumber(query, { DB_NAME: "gc_safe_itest" });
  assert.equal(first, "5001");
  assert.equal(second, "5002");
});

test("order transaction rolls back at every critical stage and does not notify", async () => {
  for (const stage of ["number", "order", "item", "stock", "commit"]) {
    const events = [];
    let notified = false;
    const deps = {
      connect: async () => ({ release() { events.push("release"); } }),
      begin: async () => events.push("begin"),
      commit: async () => {
        if (stage === "commit") throw new Error("commit failed");
        events.push("commit");
      },
      rollback: async () => events.push("rollback"),
      query: async (_connection, sql, values = []) => {
        if (stage === "number" && sql.includes("SELECT next_value")) throw new Error("number failed");
        if (sql.includes("SELECT next_value")) return [{ next_value: 8 }];
        if (sql.includes("floor_value")) return [{ floor_value: 1 }];
        if (sql.includes("SELECT id")) return [];
        if (sql.includes("INSERT INTO orders")) {
          if (stage === "order") throw new Error("order failed");
          return { insertId: 4 };
        }
        if (sql.includes("INSERT INTO order_items")) {
          if (stage === "item") throw new Error("item failed");
          return { affectedRows: 1 };
        }
        if (sql.includes("UPDATE products")) {
          if (stage === "stock") return { affectedRows: 0 };
          return { affectedRows: 1 };
        }
        return { affectedRows: 1 };
      },
    };
    await assert.rejects(() => withOrderTransaction(async (query) => {
      const orderNumber = await allocateCustomerOrderNumber(query, { DB_NAME: "gc_safe_itest" });
      const order = await query(
        "INSERT INTO orders (order_number) VALUES (?)",
        [orderNumber]
      );
      await query("INSERT INTO order_items (order_id) VALUES (?)", [order.insertId]);
      const stock = await query(
        "UPDATE products SET stock_quantity=stock_quantity-? WHERE id=? AND stock_quantity>=?",
        [1, 10, 1]
      );
      if (!Number(stock.affectedRows || 0)) {
        const error = new Error("Not enough stock");
        error.statusCode = 409;
        throw error;
      }
      return orderNumber;
    }, deps).then(() => {
      notified = true;
    }), stage === "stock" ? /Not enough stock/ : /failed/);
    assert.equal(notified, false, stage);
    assert.equal(events.includes("rollback"), true, stage);
    assert.equal(events.includes("commit"), false, stage);
  }
});

test("deploy and server startup do not apply the order number migration", () => {
  const deploy = fs.readFileSync(path.join(root, "deploy/deploy.sh"), "utf8");
  const server = fs.readFileSync(path.join(root, "backend/server.js"), "utf8");
  assert.equal(deploy.includes("order-number-counter"), false);
  assert.equal(server.includes("order-number-counter"), false);
  assert.equal(deploy.includes("ensure-free-pen-schema"), false);
});

test("synthetic collisions and concurrent allocation on the isolated database", async (t) => {
  if (!String(process.env.DB_NAME || "").endsWith("_seq")) {
    t.skip("isolated sequence database is required");
    return;
  }
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    connectionLimit: 6,
  });
  const queryPool = (sql, values) => new Promise((resolve, reject) => {
    pool.query(sql, values, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
  try {
    await queryPool("DROP TABLE IF EXISTS orders");
    await queryPool("DROP TABLE IF EXISTS order_number_counters");
    await queryPool(`CREATE TABLE orders (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      order_number VARCHAR(40) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_orders_order_number (order_number)
    ) ENGINE=InnoDB`);
    await queryPool("INSERT INTO orders (order_number) VALUES ('GC-100'), ('5000'), ('009')");
    await ensureOrderNumberCounter((sql, values = []) => queryPool(sql, values), { DB_NAME: process.env.DB_NAME });
    const allocate = () => new Promise((resolve, reject) => {
      pool.getConnection((error, connection) => {
        if (error) return reject(error);
        connection.beginTransaction((beginError) => {
          if (beginError) {
            connection.release();
            reject(beginError);
            return;
          }
          const query = (sql, values = []) => new Promise((resolveQuery, rejectQuery) => {
            connection.query(sql, values, (queryError, rows) => (queryError ? rejectQuery(queryError) : resolveQuery(rows)));
          });
          allocateCustomerOrderNumber(query)
            .then(async (orderNumber) => {
              await query("INSERT INTO orders (order_number) VALUES (?)", [orderNumber]);
              connection.commit((commitError) => {
                connection.release();
                if (commitError) reject(commitError);
                else resolve(orderNumber);
              });
            })
            .catch((allocateError) => {
              connection.rollback(() => {
                connection.release();
                reject(allocateError);
              });
            });
        });
      });
    });
    const numbers = await Promise.all([allocate(), allocate(), allocate(), allocate()]);
    assert.equal(new Set(numbers).size, numbers.length);
    for (const number of numbers) {
      assert.match(number, /^[0-9]+$/);
      assert.ok(Number(number) > 5000);
    }
    const rows = await queryPool("SELECT order_number FROM orders");
    assert.equal(rows.some((row) => row.order_number === "GC-100"), true);
    assert.equal(rows.some((row) => row.order_number === "5000"), true);
  } finally {
    await queryPool("DROP TABLE IF EXISTS orders").catch(() => {});
    await queryPool("DROP TABLE IF EXISTS order_number_counters").catch(() => {});
    await new Promise((resolve) => pool.end(resolve));
  }
});
