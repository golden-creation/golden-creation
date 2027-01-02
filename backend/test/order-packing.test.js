import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePackingMutation, PACKING_FREEZE_PRECEDENCE, parsePackingInput, readOrderPacking, saveOrderPacking } from "../services/order-packing.js";

function packingStore(initial = {}) {
  const state = {
    orders: initial.orders || [{ id: 7, order_number: "GC7", payment_method: "COD" }, { id: 8, order_number: "GC8", payment_method: "Full Online" }],
    rows: initial.rows || [],
    attempts: initial.attempts || [],
    nextId: 1,
  };
  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.startsWith("SET SESSION innodb_lock_wait_timeout")) {
      return { affectedRows: 0 };
    }
    if (text.startsWith("SELECT id, order_number, payment_method FROM orders")) {
      return state.orders.filter((order) => order.id === params[0]);
    }
    if (text.startsWith("SELECT id, order_id, packed_weight_grams")) {
      return state.rows.filter((row) => row.order_id === params[0] && row.booking_status === params[1] && row.booking_reference === params[2]);
    }
    if (text.startsWith("SELECT id, booking_status, awb_number FROM delhivery_shipments")) {
      return state.rows.filter((row) => row.order_id === params[0]).map((row) => ({ id: row.id, booking_status: row.booking_status, awb_number: row.awb_number }));
    }
    if (text.startsWith("SELECT a.attempt_status")) {
      const shipmentIds = new Set(state.rows.filter((row) => row.order_id === params[0]).map((row) => row.id));
      return state.attempts.filter((attempt) => shipmentIds.has(attempt.shipment_id));
    }
    if (text.startsWith("SELECT id FROM delhivery_shipments")) {
      return state.rows.filter((row) => row.order_id === params[0] && row.booking_status === params[1] && row.booking_reference === params[2]).map((row) => ({ id: row.id }));
    }
    if (text.startsWith("INSERT")) {
      const row = {
        id: state.nextId++,
        order_id: params[0],
        order_number: params[1],
        booking_reference: params[2],
        awb_number: null,
        booking_status: "packing_saved",
        packed_weight_grams: params[4],
        length_cm: params[5],
        width_cm: params[6],
        height_cm: params[7],
      };
      state.rows.push(row);
      return { affectedRows: 1, insertId: row.id };
    }
    if (text.startsWith("UPDATE")) {
      const row = state.rows.find((item) => item.id === params[5] && item.order_id === params[6] && item.booking_status === params[7]);
      if (!row) return { affectedRows: 0 };
      row.packed_weight_grams = params[0];
      row.length_cm = params[1];
      row.width_cm = params[2];
      row.height_cm = params[3];
      row.awb_number = null;
      return { affectedRows: 1 };
    }
    throw new Error(text);
  };
  return { state, query };
}

test("packing measurements must be positive", () => {
  assert.equal(parsePackingInput({ packedWeightGrams: "0", lengthCm: "10", widthCm: "5", heightCm: "3" }).ok, false);
  assert.equal(parsePackingInput({ packedWeightGrams: "-2", lengthCm: "10", widthCm: "5", heightCm: "3" }).ok, false);
  assert.equal(parsePackingInput({ packedWeightGrams: "wide", lengthCm: "10", widthCm: "5", heightCm: "3" }).ok, false);
  assert.equal(parsePackingInput({ packedWeightGrams: "500", lengthCm: "12.5", widthCm: "8", heightCm: "4" }).ok, true);
});

test("packing save updates one order and does not create an AWB", async () => {
  const { state, query } = packingStore();
  const created = await saveOrderPacking(query, 7, { packedWeightGrams: "500", lengthCm: "12.5", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(created.orderId, 7);
  assert.equal(created.shipmentCreated, false);
  assert.equal(created.awbNumber, null);
  assert.equal(created.packing.packedWeightGrams, 500);
  assert.equal(created.packingFrozen, false);
  const edited = await saveOrderPacking(query, 7, { packedWeightGrams: "650", lengthCm: "13", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(state.rows.filter((row) => row.order_id === 7).length, 1);
  assert.equal(edited.packing.packedWeightGrams, 650);
  const loaded = await readOrderPacking(query, 7);
  assert.equal(loaded.packing.heightCm, 4);
  const missing = await saveOrderPacking(query, 9, { packedWeightGrams: "500", lengthCm: "1", widthCm: "1", heightCm: "1" }, 3);
  assert.equal(missing.status, 404);
});

test("active reservation, booked shipment, AWB, and reconciliation freeze packing", async () => {
  assert.deepEqual(PACKING_FREEZE_PRECEDENCE, ["PACKING_RECONCILIATION_REQUIRED", "PACKING_AWB_PRESENT", "PACKING_BOOKED", "PACKING_RESERVATION_ACTIVE"]);
  const packingSource = await import("node:fs").then((fs) => fs.readFileSync(new URL("../services/order-packing.js", import.meta.url), "utf8"));
  assert.equal(packingSource.includes("FROM delhivery_shipments WHERE order_id = ? ORDER BY id FOR UPDATE"), true);
  assert.equal(packingSource.includes("WHERE s.order_id = ? ORDER BY a.id FOR UPDATE"), true);
  const saveSource = packingSource.slice(packingSource.indexOf("export async function saveOrderPacking"));
  assert.equal(saveSource.indexOf("FROM orders WHERE id = ? LIMIT 1 FOR UPDATE") < saveSource.indexOf("readPackingLockState(query, id, { lock: true })"), true);
  assert.equal(evaluatePackingMutation([{ booking_status: "booking_pending", awb_number: null }]).code, "PACKING_RESERVATION_ACTIVE");
  assert.equal(evaluatePackingMutation([{ booking_status: "booked", awb_number: null }]).code, "PACKING_BOOKED");
  assert.equal(evaluatePackingMutation([{ booking_status: "booked", awb_number: "MOCK-B36-1" }]).code, "PACKING_AWB_PRESENT");
  assert.equal(evaluatePackingMutation([{ booking_status: "reconciliation_required", awb_number: null }]).code, "PACKING_RECONCILIATION_REQUIRED");
  assert.equal(evaluatePackingMutation([{ booking_status: "booking_pending", awb_number: null }], [{ attempt_status: "in_flight" }]).code, "PACKING_RECONCILIATION_REQUIRED");

  const reserved = packingStore({
    rows: [
      { id: 1, order_id: 7, booking_reference: "packing-7", booking_status: "packing_saved", awb_number: null, packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
      { id: 2, order_id: 7, booking_reference: "GC7-1", booking_status: "booking_pending", awb_number: null, packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
    ],
  });
  reserved.state.nextId = 3;
  const reservedSave = await saveOrderPacking(reserved.query, 7, { packedWeightGrams: "700", lengthCm: "13", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(reservedSave.status, 409);
  assert.equal(reservedSave.code, "PACKING_RESERVATION_ACTIVE");
  assert.equal(reserved.state.rows[0].packed_weight_grams, 500);

  const booked = packingStore({
    rows: [
      { id: 1, order_id: 7, booking_reference: "packing-7", booking_status: "packing_saved", awb_number: null, packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
      { id: 2, order_id: 7, booking_reference: "GC7-1", booking_status: "booked", awb_number: "MOCK-B36-1", packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
    ],
  });
  const bookedSave = await saveOrderPacking(booked.query, 7, { packedWeightGrams: "700", lengthCm: "13", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(bookedSave.code, "PACKING_AWB_PRESENT");
  assert.equal(booked.state.rows[0].packed_weight_grams, 500);

  const reconcile = packingStore({
    rows: [
      { id: 1, order_id: 7, booking_reference: "packing-7", booking_status: "packing_saved", awb_number: null, packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
      { id: 2, order_id: 7, booking_reference: "GC7-1", booking_status: "reconciliation_required", awb_number: null, packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
    ],
  });
  const reconcileSave = await saveOrderPacking(reconcile.query, 7, { packedWeightGrams: "700", lengthCm: "13", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(reconcileSave.code, "PACKING_RECONCILIATION_REQUIRED");
});

test("packing freeze does not change another order", async () => {
  const { state, query } = packingStore({
    rows: [
      { id: 1, order_id: 7, booking_reference: "packing-7", booking_status: "packing_saved", awb_number: null, packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
      { id: 2, order_id: 7, booking_reference: "GC7-1", booking_status: "booked", awb_number: "MOCK-B36-1", packed_weight_grams: 500, length_cm: 12, width_cm: 8, height_cm: 4 },
    ],
  });
  state.nextId = 3;
  const blocked = await saveOrderPacking(query, 7, { packedWeightGrams: "900", lengthCm: "13", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(blocked.status, 409);
  const other = await saveOrderPacking(query, 8, { packedWeightGrams: "420", lengthCm: "10", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(other.status, 200);
  assert.equal(other.packing.packedWeightGrams, 420);
  assert.equal(state.rows.find((row) => row.order_id === 7 && row.booking_status === "packing_saved").packed_weight_grams, 500);
});

test("concurrent packing save observes a reservation inserted before the lock check", async () => {
  const { state, query } = packingStore();
  await saveOrderPacking(query, 7, { packedWeightGrams: "500", lengthCm: "12", widthCm: "8", heightCm: "4" }, 3);
  const original = query;
  let inserted = false;
  const racingQuery = async (sql, params) => {
    if (!inserted && String(sql).includes("FOR UPDATE") && String(sql).includes("FROM orders")) {
      state.rows.push({
        id: 99,
        order_id: 7,
        booking_reference: "GC7-1",
        booking_status: "booking_pending",
        awb_number: null,
        packed_weight_grams: 500,
        length_cm: 12,
        width_cm: 8,
        height_cm: 4,
      });
      inserted = true;
    }
    return original(sql, params);
  };
  const result = await saveOrderPacking(racingQuery, 7, { packedWeightGrams: "800", lengthCm: "14", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(result.status, 409);
  assert.equal(result.code, "PACKING_RESERVATION_ACTIVE");
  assert.equal(state.rows.find((row) => row.booking_status === "packing_saved").packed_weight_grams, 500);
});
