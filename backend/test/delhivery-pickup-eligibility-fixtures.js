/** Synthetic rows for pickup eligibility tests. No production data. */
import { REGISTERED_DELHIVERY_PICKUP_FACILITY as FACILITY } from "../services/delhivery-serviceability.js";

const MEASURES = { packed_weight_grams: 250, length_cm: "20.00", width_cm: "10.00", height_cm: "5.00" };

export function fixtureOrder(id, orderNumber = String(id), overrides = {}) {
  return {
    id, order_number: String(orderNumber), order_status: "Processing",
    payment_method: "Full Online", payment_status: "Paid", amount_paid: "500.00", cod_due: "0.00",
    customer_name: "Fixture Buyer", customer_phone: "9876500000", customer_email: "buyer@example.com",
    street_address: "1 Fixture Road", city: "Gurugram", state: "Haryana", zip_code: "122011",
    delivery_method: "Standard", delivered_at: null, stock_restored_at: null, cod_collected_at: null,
    ...overrides,
  };
}

export function createEligibilityDb() {
  return {
    orders: [], items: [], shipments: [], attempts: [], cancellations: [], manifests: [], entries: [], events: [],
    pickups: [], pickupShipments: [], pickupAttempts: [], eligiblePins: "122011", statements: [],
  };
}

export function addFixtureManifest(db, id, reference, overrides = {}) {
  const row = { id, manifest_reference: reference, pickup_location: FACILITY, shipping_mode: "surface", manifest_status: "active", ...overrides };
  db.manifests.push(row);
  return row;
}

export function addFixtureShipment(db, { id, orderId = 1000 + id, orderNumber = String(orderId), awb = `4835101000${String(id).padStart(4, "0")}`, manifestId = 1, ...overrides }) {
  const order = fixtureOrder(orderId, orderNumber);
  const shipment = {
    id, order_id: orderId, order_number: order.order_number, awb_number: awb, parcel_reference: "1", provider: "delhivery",
    shipping_mode: "surface", payment_mode: "prepaid", cod_amount: "0.00", pickup_location: FACILITY, ...MEASURES,
    booking_status: "booked", provider_status: "UD", shipment_type: "forward", ...overrides,
  };
  const packing = { ...shipment, id: 100000 + id, awb_number: null, parcel_reference: "packing", pickup_location: "", booking_status: "packing_saved", provider_status: null, shipment_type: null, ...MEASURES };
  db.orders.push(order);
  db.items.push({ order_id: orderId, product_name: "Fixture pen", quantity: 1 });
  db.shipments.push(shipment, packing);
  db.attempts.push({ id: db.attempts.length + 1, shipment_id: id, attempt_status: "booked" });
  if (manifestId) db.entries.push({ id: db.entries.length + 1, manifest_id: manifestId, shipment_id: id, entry_status: "active" });
  db.events.push({ awb_number: awb, raw_status: "Manifested", status_type: "UD", scanned_at: "2026-12-30T10:00:00" });
  return { order, shipment, packing };
}

/** Answers eligibility reads, or returns undefined for any other statement. */
export function eligibilityRows(db, sql, params = []) {
  const text = String(sql).trim();
  const ids = params.map(Number);
  let rows;
  if (text.startsWith("SELECT * FROM orders")) rows = db.orders.filter((r) => ids.includes(r.id));
  else if (text.includes("FROM delhivery_shipments WHERE order_id IN")) rows = db.shipments.filter((r) => ids.includes(r.order_id));
  else if (text.includes("FROM delhivery_booking_attempts a")) {
    rows = db.attempts.filter((a) => db.shipments.some((s) => s.id === a.shipment_id && ids.includes(s.order_id)));
  } else if (text.includes("FROM delhivery_cancellation_operations")) rows = db.cancellations.filter((r) => ids.includes(r.shipment_id));
  else if (text.includes("manifest_status") && text.includes("FROM delhivery_manifests")) rows = db.manifests.filter((r) => r.manifest_reference === params[0]);
  else if (text.includes("entry_status FROM delhivery_manifest_entries")) rows = db.entries.filter((r) => r.manifest_id === ids[0]);
  else if (text.includes("FROM order_items")) rows = db.items.filter((r) => ids.includes(r.order_id));
  else if (text.includes("FROM delhivery_tracking_events")) rows = db.events.filter((r) => params.includes(r.awb_number));
  else if (text.includes("AS provider_duplicates")) {
    rows = db.pickupShipments.filter((l) => ids.includes(l.shipment_id)).flatMap((l) => {
      const claim = db.pickups.find((p) => p.id === l.pickup_request_id);
      if (!claim) return [];
      const duplicates = db.pickupAttempts.filter((a) => a.pickup_request_id === claim.id && a.error_code === "PICKUP_DUPLICATE").length;
      return [{ shipment_id: l.shipment_id, id: claim.id, request_reference: claim.request_reference, request_status: claim.request_status, provider_duplicates: duplicates }];
    });
  } else if (text.includes("FROM payment_settings")) rows = [{ eligible_pins: db.eligiblePins }];
  else return undefined;
  db.statements.push(text);
  return rows.map((r) => ({ ...r }));
}

/** Supplies eligible supporting rows for older harnesses that only model shipments and claims. */
export function legacyEligibilityRows(state, sql, params) {
  const db = createEligibilityDb();
  for (const m of state.manifests) addFixtureManifest(db, m.id, m.manifest_reference);
  for (const s of state.shipments) {
    addFixtureShipment(db, {
      id: s.id, orderId: s.order_id, orderNumber: s.order_number, awb: s.awb_number, manifestId: 0,
      booking_status: s.booking_status, pickup_location: s.pickup_location, parcel_reference: s.parcel_reference,
    });
    for (const m of state.manifests) db.entries.push({ id: db.entries.length + 1, manifest_id: m.id, shipment_id: s.id, entry_status: "active" });
  }
  db.pickups = state.pickups;
  db.pickupShipments = state.pickupShipments;
  db.pickupAttempts = state.pickupAttempts;
  return eligibilityRows(db, sql, params);
}

export const FIXTURE_ORDER_TABLES = `
  CREATE TABLE orders (id INT PRIMARY KEY, order_number VARCHAR(40), order_status VARCHAR(40), payment_method VARCHAR(40),
    payment_status VARCHAR(40), amount_paid DECIMAL(12,2), cod_due DECIMAL(12,2), customer_name VARCHAR(80),
    customer_phone VARCHAR(20), customer_email VARCHAR(80), street_address VARCHAR(120), city VARCHAR(60), state VARCHAR(60),
    zip_code VARCHAR(10), delivery_method VARCHAR(40), delivered_at DATETIME NULL, stock_restored_at DATETIME NULL,
    cod_collected_at DATETIME NULL) ENGINE=InnoDB;
  CREATE TABLE order_items (id INT AUTO_INCREMENT PRIMARY KEY, order_id INT, product_name VARCHAR(80), quantity INT) ENGINE=InnoDB;
  CREATE TABLE payment_settings (id INT PRIMARY KEY, eligible_pins TEXT) ENGINE=InnoDB;
  INSERT INTO payment_settings VALUES (1, '122011');`;

export async function insertFixtureOrder(query, order) {
  await query("INSERT INTO orders SET ?", [order]);
  await query("INSERT INTO order_items (order_id, product_name, quantity) VALUES (?, 'Fixture pen', 1)", [order.id]);
}
