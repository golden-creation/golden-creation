import test from "node:test";
import assert from "node:assert/strict";
import { parsePackingInput, readOrderPacking, saveOrderPacking } from "../services/order-packing.js";

test("packing measurements must be positive", () => {
  assert.equal(parsePackingInput({ packedWeightGrams: "0", lengthCm: "10", widthCm: "5", heightCm: "3" }).ok, false);
  assert.equal(parsePackingInput({ packedWeightGrams: "-2", lengthCm: "10", widthCm: "5", heightCm: "3" }).ok, false);
  assert.equal(parsePackingInput({ packedWeightGrams: "wide", lengthCm: "10", widthCm: "5", heightCm: "3" }).ok, false);
  assert.equal(parsePackingInput({ packedWeightGrams: "500", lengthCm: "12.5", widthCm: "8", heightCm: "4" }).ok, true);
});

test("packing save updates one order and does not create an AWB", async () => {
  const state = { orders: [{ id: 7, order_number: "GC7", payment_method: "COD" }], rows: [] };
  const query = async (sql, params) => {
    if (sql.startsWith("SELECT id, order_number")) return state.orders.filter((order) => order.id === params[0]);
    if (sql.startsWith("SELECT id, order_id")) return state.rows.filter((row) => row.order_id === params[0] && row.booking_status === params[1]);
    if (sql.startsWith("SELECT id FROM")) return state.rows.filter((row) => row.order_id === params[0] && row.booking_status === params[1]).map((row) => ({ id: row.id }));
    if (sql.startsWith("INSERT")) {
      state.rows.push({ id: 1, order_id: params[0], booking_status: "packing_saved", booking_reference: params[2], awb_number: null, packed_weight_grams: params[4], length_cm: params[5], width_cm: params[6], height_cm: params[7] });
      return { affectedRows: 1 };
    }
    if (sql.startsWith("UPDATE")) {
      state.rows[0].packed_weight_grams = params[0];
      state.rows[0].length_cm = params[1];
      state.rows[0].width_cm = params[2];
      state.rows[0].height_cm = params[3];
      state.rows[0].awb_number = null;
      return { affectedRows: 1 };
    }
    throw new Error(sql);
  };
  const created = await saveOrderPacking(query, 7, { packedWeightGrams: "500", lengthCm: "12.5", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(created.orderId, 7);
  assert.equal(created.shipmentCreated, false);
  assert.equal(created.awbNumber, null);
  assert.equal(created.packing.packedWeightGrams, 500);
  const edited = await saveOrderPacking(query, 7, { packedWeightGrams: "650", lengthCm: "13", widthCm: "8", heightCm: "4" }, 3);
  assert.equal(state.rows.length, 1);
  assert.equal(edited.packing.packedWeightGrams, 650);
  const loaded = await readOrderPacking(query, 7);
  assert.equal(loaded.packing.heightCm, 4);
  const missing = await saveOrderPacking(query, 8, { packedWeightGrams: "500", lengthCm: "1", widthCm: "1", heightCm: "1" }, 3);
  assert.equal(missing.status, 404);
});
