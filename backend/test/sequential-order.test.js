import assert from "node:assert/strict";
import test from "node:test";
import {
  assignSequentialOrderNo,
  backfillSequentialOrderNumbers,
  formatSequentialOrderNo,
} from "../services/sequential-order.service.js";

function memoryDatabase(seed = []) {
  const state = {
    orders: seed.map((order) => ({ ...order })),
    next: 1n,
    releases: [],
  };
  let tail = Promise.resolve();
  const acquireCounter = () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const previous = tail;
    tail = gate;
    return previous.then(() => release);
  };
  const query = async (sql, values = []) => {
    const run = async () => {
      if (sql.includes("FROM orders") && sql.includes("FOR UPDATE") && sql.includes("WHERE id")) {
        const order = state.orders.find((item) => item.id === values[0]);
        return order ? [{ ...order, sequential_order_no: order.sequential_order_no?.toString() ?? null }] : [];
      }
      if (sql.includes("FROM sequential_order_counters")) {
        state.releases.push(await acquireCounter());
        return [{ next_value: state.next.toString() }];
      }
      if (sql.includes("WHERE sequential_order_no = ?")) {
        return state.orders.filter((order) => String(order.sequential_order_no) === String(values[0]) && order.id !== values[1]);
      }
      if (sql.startsWith("UPDATE orders")) {
        const order = state.orders.find((item) => item.id === values[1] && item.sequential_order_no == null);
        if (!order) return { affectedRows: 0 };
        order.sequential_order_no = values[0];
        return { affectedRows: 1 };
      }
      if (sql.startsWith("UPDATE sequential_order_counters")) {
        const release = state.releases.shift();
        if (state.next > BigInt(values[2])) {
          release?.();
          return { affectedRows: 0 };
        }
        state.next = BigInt(values[0]);
        release?.();
        return { affectedRows: 1 };
      }
      if (sql.includes("sequential_order_no IS NULL") && sql.includes("ORDER BY")) {
        return state.orders
          .filter((order) => order.sequential_order_no == null && ["Paid", "Partially Paid", "COD Due", "Refunded"].includes(order.payment_status) && !["Cancelled", "Failed", "Payment Failed"].includes(order.order_status))
          .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)) || left.id - right.id)
          .map((order) => ({ id: order.id }));
      }
      if (sql.includes("FROM orders WHERE id = ?")) {
        const order = state.orders.find((item) => item.id === values[0]);
        return [{ sequential_order_no: order?.sequential_order_no ?? null }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    };
    return run();
  };
  return { query, state };
}

test("sequential numbers render as 01 and keep longer values", () => {
  assert.equal(formatSequentialOrderNo(1), "01");
  assert.equal(formatSequentialOrderNo("12"), "12");
  assert.equal(formatSequentialOrderNo(null), "");
});

test("pending and failed orders stay unnumbered until confirmed", async () => {
  const db = memoryDatabase([
    { id: 1, payment_status: "Pending", order_status: "Processing", sequential_order_no: null, created_at: "2026-01-01" },
    { id: 2, payment_status: "Failed", order_status: "Failed", sequential_order_no: null, created_at: "2026-01-02" },
  ]);
  assert.equal(await assignSequentialOrderNo(db.query, 1), null);
  assert.equal(await assignSequentialOrderNo(db.query, 2), null);
  assert.equal(db.state.next, 1n);
});

test("confirmed orders are numbered oldest first and a second migration does not renumber", async () => {
  const db = memoryDatabase([
    { id: 8, payment_status: "COD Due", order_status: "Processing", sequential_order_no: null, created_at: "2026-02-02" },
    { id: 3, payment_status: "Paid", order_status: "Processing", sequential_order_no: null, created_at: "2026-01-01" },
    { id: 4, payment_status: "Pending", order_status: "Processing", sequential_order_no: null, created_at: "2026-01-01" },
  ]);
  assert.deepEqual(await backfillSequentialOrderNumbers(db.query), ["01", "02"]);
  assert.equal(db.state.orders.find((order) => order.id === 3).sequential_order_no, "1");
  assert.equal(db.state.orders.find((order) => order.id === 8).sequential_order_no, "2");
  const before = db.state.next;
  assert.deepEqual(await backfillSequentialOrderNumbers(db.query), []);
  assert.equal(db.state.next, before);
});

test("cancellation and refund keep the assigned number and repeated confirmation does not allocate another", async () => {
  const db = memoryDatabase([
    { id: 5, payment_status: "COD Due", order_status: "Processing", sequential_order_no: null, created_at: "2026-03-01" },
  ]);
  assert.equal(await assignSequentialOrderNo(db.query, 5), "01");
  const order = db.state.orders[0];
  order.order_status = "Cancelled";
  order.payment_status = "Refunded";
  assert.equal(await assignSequentialOrderNo(db.query, 5), "01");
  assert.equal(db.state.next, 2n);
});

test("concurrent confirmation assigns distinct numbers", async () => {
  const db = memoryDatabase([
    { id: 11, payment_status: "Paid", order_status: "Processing", sequential_order_no: null, created_at: "2026-04-01" },
    { id: 12, payment_status: "Partially Paid", order_status: "Processing", sequential_order_no: null, created_at: "2026-04-01" },
  ]);
  const numbers = await Promise.all([
    assignSequentialOrderNo(db.query, 11),
    assignSequentialOrderNo(db.query, 12),
  ]);
  assert.deepEqual(numbers.sort(), ["01", "02"]);
  assert.equal(new Set(db.state.orders.map((order) => order.sequential_order_no)).size, 2);
});
