import db from "../config/db.js";
import { describeDelhiveryConfig, readDelhiveryConfig } from "../services/delhivery-client.js";
import { checkDelhiveryServiceability } from "../services/delhivery-serviceability.js";
import { quoteDelhiveryShipping } from "../services/delhivery-shipping-cost.js";
import { calculateParcelWeight, readVolumetricDivisor } from "../services/shipping-weight.js";
import { auditCsv, buildAuditRows, filterAuditRows } from "../services/shipping-data-audit.js";
import { shipmentEligibility } from "../services/shipment-eligibility.js";
import { buildInternalManifest, renderTestLabel } from "../services/delhivery-label.js";
import { buildPickupRequest } from "../services/delhivery-pickup.js";
import { applyTrackingEvents, normalizeStatusType, runTrackingCycle } from "../services/delhivery-tracking.js";
import { buildNdrAction, classifyRto, returnExpense, reverseEligibility } from "../services/delhivery-returns.js";
import { codReceivable, courierExpense, previewSettlementImport, settlementCsv } from "../services/delhivery-accounts.js";
import { lifecyclePreview, notificationPreview } from "../services/delhivery-lifecycle.js";
import { checkoutEnabled, customerShippingOffer, stateExpenseReport } from "../services/delhivery-shipping-policy.js";
import { classifyMockBooking, finishShipmentBooking, reserveShipmentBooking } from "../services/delhivery-booking-save.js";
import { cancelShipment, reviewReconciliation, saveMockTracking } from "../services/delhivery-shipment-lifecycle.js";
import { renderMockLabelPdf } from "../services/delhivery-label.js";
import { readOrderPacking, saveOrderPacking } from "../services/order-packing.js";
import { listManifests, manifestDocument, renderManifestPdf, saveInternalManifest } from "../services/delhivery-manifest.js";
import { filterCourierExpenses, insertCourierExpense, mapExpenseRow, expenseReportRows, updateCourierExpense } from "../services/courier-expenses.js";
import ExcelJS from "exceljs";

const calls = new Map();
const FUTURE_MODULES = ["AWB and shipment booking", "Shipping labels", "Multiple orders single manifest", "Pickup scheduling", "Shipment tracking", "NDR and RTO", "COD settlement"];

function privileged(admin) {
  return ["super admin", "technical developer"].includes(String(admin?.role || "").trim().toLowerCase());
}

export function requireShippingAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  const permissions = Array.isArray(req.admin.permissions) ? req.admin.permissions : [];
  if (!privileged(req.admin) && !permissions.includes("shipping")) {
    return res.status(403).json({ message: "You do not have permission to access this module" });
  }
  const now = Date.now();
  const recent = (calls.get(req.admin.id) || []).filter((time) => now - time < 60000);
  if (recent.length >= 30) return res.status(429).json({ message: "Too many Delhivery tool requests" });
  recent.push(now);
  calls.set(req.admin.id, recent);
  return next();
}

export function requireOrderAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  const permissions = Array.isArray(req.admin.permissions) ? req.admin.permissions : [];
  if (!privileged(req.admin) && !permissions.includes("orders")) {
    return res.status(403).json({ message: "You do not have permission to update this order" });
  }
  return next();
}

export function requireFinanceAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  const permissions = Array.isArray(req.admin.permissions) ? req.admin.permissions : [];
  if (!privileged(req.admin) && !permissions.includes("reports")) {
    return res.status(403).json({ message: "You do not have permission to reconcile courier accounts" });
  }
  return next();
}

function safeStatus(env = process.env) {
  const config = readDelhiveryConfig(env);
  const described = describeDelhiveryConfig(config);
  const surface = readVolumetricDivisor(env, "surface");
  const express = readVolumetricDivisor(env, "express");
  return {
    enabled: described.enabled,
    environment: described.environment,
    tokenConfigured: described.tokenConfigured,
    pickupConfigured: described.pickupConfigured,
    volumetricDivisorConfigured: surface.ok && express.ok,
    credentialsEditable: false,
    trackingEnabled: ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_TRACKING_ENABLED || "").trim().toLowerCase()),
    estimate: false,
    futureModules: FUTURE_MODULES.map((name) => ({ name, status: "pending" })),
  };
}

function rejectInjectedUrl(body) {
  return body && (Object.prototype.hasOwnProperty.call(body, "url") || Object.prototype.hasOwnProperty.call(body, "baseUrl"));
}

function defaultQuery(sql, params) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

export async function getOrderPacking(req, res) {
  try {
    const result = await readOrderPacking(defaultQuery, req.params.id);
    res.status(result.status).json(result);
  } catch {
    res.status(500).json({ message: "Unable to load packing details" });
  }
}

export async function putOrderPacking(req, res) {
  try {
    const result = await saveOrderPacking(defaultQuery, req.params.id, req.body || {}, req.admin?.id);
    res.status(result.status).json(result);
  } catch {
    res.status(500).json({ message: "Unable to save packing details" });
  }
}

async function loadCourierExpenses(filter = {}) {
  const rows = await defaultQuery(
    `SELECT id, state_name, pin, zone_code, shipping_mode, payment_mode, estimated_amount, actual_amount, cod_handling, express_recovered, rto_amount, rto_includes_forward, reverse_amount, gst_amount, gst_included, customer_shipping, expense_date, order_number, shipment_id, parcel_reference, awb_number, expense_source, verified
       FROM delhivery_courier_expenses
      WHERE (? = '' OR state_name = ?)
        AND (? = '' OR pin = ?)
        AND (? = '' OR shipping_mode = ?)
        AND (? = '' OR order_number = ?)
        AND (? IS NULL OR expense_date >= ?)
        AND (? IS NULL OR expense_date <= ?)
      ORDER BY id DESC LIMIT 500`,
    [filter.state || "", filter.state || "", filter.pin || "", filter.pin || "", filter.mode || "", filter.mode || "", filter.orderNumber || "", filter.orderNumber || "", filter.from || null, filter.from || null, filter.to || null, filter.to || null]
  );
  return rows.map(mapExpenseRow);
}

export async function getCourierExpenses(req, res) {
  try {
    const rows = await loadCourierExpenses(req.query || {});
    res.json({ rows, report: expenseReportRows(rows), changesCheckout: false });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to load courier expenses" });
  }
}

export async function putCourierExpense(req, res) {
  try {
    const result = await updateCourierExpense(defaultQuery, req.params.id, req.body || {}, req.admin?.id);
    res.status(result.status).json(result);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to update courier expense" });
  }
}
export async function postCourierExpense(req, res) {
  try {
    const result = await insertCourierExpense(defaultQuery, req.body || {}, req.admin?.id);
    res.status(result.status).json(result);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to save courier expense" });
  }
}

export async function postInternalManifest(req, res) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    if (req.body?.testOnly && (String(process.env.NODE_ENV || "").toLowerCase() === "production" || String(process.env.DELHIVERY_ENV || "").toLowerCase() === "production")) {
      return res.status(403).json({ message: "Test manifests are disabled in production.", providerRequest: false });
    }
    const result = await saveInternalManifest(ids, { preparedBy: req.admin?.name || "Admin", adminId: req.admin?.id, reference: req.body?.reference || "", testOnly: req.body?.testOnly === true });
    res.status(result.status).json({ ...result, providerRequest: false, changesOrder: false, marksDispatched: false });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Manifest storage is not installed." });
    res.status(500).json({ message: "Unable to save the manifest" });
  }
}

export async function postBookShipment(req, res) {
  try {
    if (req.body?.providerUrl || req.body?.url) return res.status(400).json({ message: "A provider URL is not accepted" });
    if (String(process.env.NODE_ENV || "").toLowerCase() === "production" || String(process.env.DELHIVERY_ENV || "").toLowerCase() === "production") {
      return res.status(403).json({ message: "Mock booking is disabled in production.", providerRequest: false });
    }
    const mode = String(req.body?.mode || "").toLowerCase();
    const orders = await defaultQuery(
      `SELECT id, order_number, customer_name, customer_phone, customer_email, street_address, city, state, zip_code,
              payment_method, payment_status, amount_paid, cod_due, order_status, delivery_method
         FROM orders WHERE order_number = ? LIMIT 1`,
      [String(req.body?.orderNumber || "")]
    );
    const order = orders[0];
    if (!order) return res.status(404).json({ message: "Order not found", providerRequest: false });
    const packing = await defaultQuery("SELECT packed_weight_grams, length_cm, width_cm, height_cm FROM delhivery_shipments WHERE order_id = ? AND booking_status = 'packing_saved' LIMIT 1", [order.id]);
    const bookings = await defaultQuery("SELECT parcel_reference, booking_status FROM delhivery_shipments WHERE order_id = ? AND booking_status <> 'packing_saved'", [order.id]);
    const attempts = await defaultQuery("SELECT a.attempt_status FROM delhivery_booking_attempts a JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ? AND a.attempt_status IN ('reconciliation_required','in_flight')", [order.id]);
    const settings = await defaultQuery("SELECT eligible_pins FROM payment_settings WHERE id = 1");
    const reserved = await reserveShipmentBooking({
      order: { ...order, requestedMode: mode, eligiblePins: settings[0]?.eligible_pins, serviceability: req.body?.serviceability },
      packing: packing[0],
      bookings,
      attempts,
      pickupLocation: readDelhiveryConfig().pickupLocation,
      originPin: readDelhiveryConfig().originPin,
      adminId: req.admin?.id,
    });
    if (reserved.status !== 201) return res.status(reserved.status).json({ ...reserved, providerRequest: false, changesOrder: false });
    const classified = req.body?.mock?.local === true
      ? { outcome: "booked", awbs: [`MOCK-${reserved.shipmentId}`], errorCode: "" }
      : req.body?.mock ? classifyMockBooking(req.body.mock) : { outcome: "not_sent", awbs: [], errorCode: "DELHIVERY_LIVE_BLOCKED" };
    const finished = await finishShipmentBooking(reserved.shipmentId, classified, req.admin?.id);
    res.status(finished.bookingStatus === "booked" ? 201 : 422).json({
      shipmentId: reserved.shipmentId,
      ...finished,
      paymentMode: reserved.decision.paymentMode,
      codAmount: reserved.decision.codAmount,
      packedWeightGrams: packing[0].packed_weight_grams,
      pickupVerified: false,
      mock: true,
      changesOrder: false,
    });
  } catch (error) {
    res.status(500).json({ message: "Unable to book the shipment" });
  }
}

export async function postCancelShipment(req, res) {
  try {
    if (String(process.env.NODE_ENV || "").toLowerCase() === "production") return res.status(403).json({ message: "Mock cancellation is disabled in production.", providerRequest: false });
    const result = await cancelShipment(Number(req.params.id), req.body?.mock, req.admin?.id);
    res.status(result.status).json(result);
  } catch (error) {
    res.status(500).json({ message: "Unable to cancel the shipment" });
  }
}

export async function postMockTracking(req, res) {
  try {
    if (String(process.env.NODE_ENV || "").toLowerCase() === "production") return res.status(403).json({ message: "Mock tracking is disabled in production.", providerRequest: false });
    const rows = await defaultQuery("SELECT id, awb_number AS awbNumber, booking_status AS bookingStatus FROM delhivery_shipments WHERE id = ? LIMIT 1", [Number(req.params.id)]);
    if (!rows[0] || !String(rows[0].awbNumber || "").startsWith("MOCK-")) return res.status(422).json({ message: "Only a mock AWB can receive mock tracking.", providerRequest: false });
    let events = [];
    try {
      events = await defaultQuery("SELECT awb_number AS awb, raw_status AS rawStatus, status_type AS statusType, scanned_at AS scannedAt, location FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at", [rows[0].awbNumber]);
    } catch (error) {
      if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Tracking storage is not installed.", providerRequest: false });
      throw error;
    }
    const saved = await saveMockTracking({ ...rows[0], events }, req.body?.event || {});
    if (saved.status !== 200) return res.status(saved.status).json(saved);
    await defaultQuery("INSERT INTO delhivery_tracking_events (awb_number, raw_status, status_type, scanned_at, location) VALUES (?, ?, ?, ?, ?)", [saved.event.awb, saved.event.rawStatus, saved.event.statusType, saved.event.scannedAt, saved.event.location]);
    await defaultQuery("UPDATE delhivery_shipments SET provider_status = ? WHERE id = ?", [saved.current.statusType, rows[0].id]);
    res.json({ ...saved, changesOrder: false });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "This tracking event is already stored.", providerRequest: false });
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Tracking storage is not installed.", providerRequest: false });
    res.status(500).json({ message: "Unable to store tracking" });
  }
}

export async function getMockTracking(req, res) {
  try {
    const rows = await defaultQuery("SELECT order_number AS orderNumber, awb_number AS awbNumber, provider_status AS currentStatus, updated_at AS lastUpdate FROM delhivery_shipments WHERE id = ? LIMIT 1", [Number(req.params.id)]);
    if (!rows[0]) return res.status(404).json({ message: "Shipment was not found." });
    const events = await defaultQuery("SELECT raw_status AS status, status_type AS statusType, scanned_at AS scannedAt, location FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at", [rows[0].awbNumber]);
    res.json({ orderNumber: rows[0].orderNumber, awb: rows[0].awbNumber, currentStatus: rows[0].currentStatus, lastUpdate: rows[0].lastUpdate, timeline: events, ndr: events.some((event) => event.status === "NDR"), rto: events.some((event) => event.statusType === "RTO"), providerRequest: false });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Tracking storage is not installed.", providerRequest: false });
    res.status(500).json({ message: "Unable to load tracking" });
  }
}

export async function getReconciliation(req, res) {
  try {
    const rows = await defaultQuery("SELECT s.id, s.order_number AS orderNumber, s.awb_number AS awbNumber, s.booking_status AS bookingStatus, a.attempt_status AS latestAttempt FROM delhivery_shipments s LEFT JOIN delhivery_booking_attempts a ON a.id = (SELECT MAX(id) FROM delhivery_booking_attempts WHERE shipment_id = s.id) WHERE s.booking_status = 'reconciliation_required' ORDER BY s.id DESC LIMIT 50");
    const ids = rows.map((row) => row.id);
    const attempts = ids.length ? await defaultQuery(`SELECT shipment_id AS shipmentId, attempt_status AS attemptStatus, error_code AS errorCode FROM delhivery_booking_attempts WHERE shipment_id IN (${ids.map(() => "?").join(",")}) ORDER BY id`, ids) : [];
    res.json({ rows: rows.map((row) => ({ ...row, attempts: attempts.filter((attempt) => attempt.shipmentId === row.id) })), providerRequest: false, retriesBooking: false });
  } catch (error) {
    res.status(500).json({ message: "Unable to load reconciliation" });
  }
}

export async function postReviewReconciliation(req, res) {
  try {
    const result = await reviewReconciliation(Number(req.params.id), req.admin?.id);
    res.status(result.status).json(result);
  } catch (error) {
    res.status(500).json({ message: "Unable to review reconciliation" });
  }
}

export async function downloadMockLabel(req, res) {
  try {
    const rows = await defaultQuery(
      `SELECT s.order_number AS orderNumber, s.awb_number AS awbNumber, s.booking_status AS bookingStatus, s.payment_mode AS paymentMode,
              s.cod_amount AS codAmount, s.pickup_location AS pickupLocation, s.packed_weight_grams AS packedWeightGrams,
              o.customer_name AS customerName, o.customer_phone AS mobile, o.street_address AS address, o.city, o.state, o.zip_code AS pin
         FROM delhivery_shipments s JOIN orders o ON o.id = s.order_id WHERE s.id = ? LIMIT 1`,
      [Number(req.params.id)]
    );
    if (!rows[0]) return res.status(404).json({ message: "Shipment was not found." });
    const pdf = await renderMockLabelPdf(rows[0]);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdf);
  } catch (error) {
    res.status(422).json({ message: error.message, code: error.code });
  }
}

export async function getManifestHistory(req, res) {
  try {
    res.json({ rows: await listManifests(), providerManifest: false });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Manifest storage is not installed." });
    res.status(500).json({ message: "Unable to load manifest history" });
  }
}

export async function downloadManifest(req, res) {
  try {
    const result = await manifestDocument(Number(req.params.id), { reprint: req.query.reprint === "1", adminId: req.admin?.id });
    if (result.status !== 200) return res.status(result.status).json(result);
    const pdf = await renderManifestPdf(result.manifest);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=${result.manifest.manifestReference}.pdf`);
    res.send(pdf);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Manifest storage is not installed." });
    res.status(500).json({ message: "Unable to download the manifest" });
  }
}

export async function exportCourierExpenses(req, res) {
  try {
    const rows = await loadCourierExpenses(req.query || {});
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("State expenses");
    sheet.addRow(["State", "PIN", "Zone", "Mode", "Estimated", "Actual", "Difference", "COD handling", "GST", "Customer shipping", "Net expense", "Shipping surplus"]);
    const report = expenseReportRows(rows);
    for (const row of report) sheet.addRow([row.state, row.pin, row.zone, row.mode, row.estimated, row.actual, row.estimateDifference, row.codHandling, row.gst, row.customerShipping, row.netExpense, row.shippingSurplus]);
    const sum = (key) => report.reduce((total, row) => total + Number(row[key] || 0), 0).toFixed(2);
    sheet.addRow(["Total", "", "", "", sum("estimated"), sum("actual"), sum("estimateDifference"), sum("codHandling"), sum("gst"), sum("customerShipping"), sum("netExpense"), sum("shippingSurplus")]);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", "attachment; filename=courier-expenses.xlsx");
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to export courier expenses" });
  }
}

export function createDelhiveryAdminHandlers({ query = defaultQuery, fetchImpl, env = process.env } = {}) {
  return {
    status(req, res) {
      res.json(safeStatus(env));
    },
    async serviceability(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const result = await checkDelhiveryServiceability(req.body?.pins ?? req.body?.pin, { env, fetchImpl });
        res.json({ ...result, estimate: Boolean(result.results?.every((row) => row.ok)), mock: Boolean(fetchImpl), providerResponse: undefined });
      } catch (error) {
        res.status(400).json({ message: error.message || "PIN code could not be checked" });
      }
    },
    weight(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const mode = String(req.body?.mode || "surface").toLowerCase() === "express" ? "express" : "surface";
      const divisor = readVolumetricDivisor(env, mode);
      const result = calculateParcelWeight({ ...(req.body || {}), divisor: divisor.ok ? divisor.divisor : "" });
      res.json({ ...result, volumetricDivisorConfigured: divisor.ok, estimate: false });
    },
    async quote(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const quote = await quoteDelhiveryShipping(req.body || {}, { env, fetchImpl });
      const codWarning = ["cod", "partial-cod"].includes(String(req.body?.paymentMode || "").toLowerCase())
        ? "COD amount-dependent charges are not verified. The documented invoice API does not accept an outstanding COD amount."
        : "";
      const reverseWarning = String(req.body?.shipmentType || "").toLowerCase() === "reverse"
        ? "DTO means Deliver to Origin, a customer return estimate. It is not a booked reverse pickup."
        : "";
      res.json({ ...quote, estimate: quote.ok, mock: Boolean(fetchImpl), codWarning, reverseWarning, providerResponse: undefined });
    },
    async preview(req, res) {
      const orderNumber = String(req.query.orderNumber || "").trim();
      const orders = await query(
        `SELECT id, order_number, customer_name, customer_phone, street_address, city, state, zip_code,
                payment_method, payment_status, amount_paid, cod_due, order_status, delivery_method
           FROM orders WHERE order_number = ? LIMIT 1`,
        [orderNumber]
      );
      const order = orders[0];
      if (!order) return res.status(404).json({ message: "Order not found", bookingEnabled: false });
      const settings = await query("SELECT eligible_pins FROM payment_settings WHERE id = 1");
      let serviceability = { ok: false };
      try {
        const checked = await checkDelhiveryServiceability(order.zip_code, { env, fetchImpl });
        const row = checked.results?.[0];
        if (row && row.ok !== false && !row.errorCode) {
          serviceability = {
            ok: true,
            checkedAt: row.checkedAt,
            prepaid: row.prepaid === true,
            cod: row.cod === true,
            embargo: row.embargo === true,
            temporaryRestriction: row.temporaryRestriction === true,
          };
        }
      } catch {
        serviceability = { ok: false };
      }
      const bookings = await query(
        `SELECT parcel_reference, booking_status FROM delhivery_shipments WHERE order_id = ? AND booking_status <> 'packing_saved'`,
        [order.id]
      ).catch((error) => {
        if (error?.code === "ER_NO_SUCH_TABLE") return [];
        throw error;
      });
      const parcel = {
        reference: String(req.query.parcel || "1"),
        shippingMode: String(req.query.mode || ""),
        weightGrams: req.query.weightGrams,
        lengthCm: req.query.lengthCm,
        widthCm: req.query.widthCm,
        heightCm: req.query.heightCm,
      };
      const decision = shipmentEligibility({
        order,
        parcel,
        pickupLocation: readDelhiveryConfig(env).pickupLocation,
        originPin: readDelhiveryConfig(env).originPin,
        eligiblePins: settings[0]?.eligible_pins,
        serviceability,
        bookings,
        attempts: [],
        requestedCodAmount: req.query.codAmount,
      });
      res.json({
        orderNumber: order.order_number,
        customerName: order.customer_name,
        mobile: order.customer_phone,
        address: [order.street_address, order.city, order.state, order.zip_code].filter(Boolean).join(", "),
        paymentMode: decision.paymentMode,
        paymentMethod: order.payment_method,
        codAmount: decision.codAmount,
        parcel,
        serviceability: serviceability.ok ? "Fresh" : "Unavailable",
        estimatedCourierCost: null,
        estimate: false,
        warnings: decision.blocks.map((item) => item.message),
        eligible: decision.eligible,
        bookingEnabled: false,
        changesOrder: false,
      });
    },
    async audit(req, res) {
      const products = await query(
        `SELECT p.id, p.name, p.sku, p.barcode, p.weight, p.weight_unit AS weightUnit, p.dimensions,
                b.name AS brand, c.name AS category
           FROM products p
           LEFT JOIN brands b ON b.id = p.brand_id
           LEFT JOIN categories c ON c.id = p.category_id
          WHERE p.deleted_at IS NULL`
      );
      const variants = await query(
        `SELECT v.id, v.product_id, v.sku, v.barcode, v.weight, v.weight_unit AS weightUnit, v.dimensions,
                p.name AS productName, b.name AS brand, c.name AS category
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
           LEFT JOIN brands b ON b.id = p.brand_id
           LEFT JOIN categories c ON c.id = p.category_id`
      );
      const filtered = filterAuditRows(buildAuditRows(products, variants), { q: req.query.q, issue: req.query.issue });
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 25));
      const start = (page - 1) * limit;
      if (req.query.format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.send(auditCsv(filtered));
        return;
      }
      res.json({ total: filtered.length, page, limit, rows: filtered.slice(start, start + limit) });
    },
    async shipments(req, res) {
      if (rejectInjectedUrl(req.query)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const rows = await query(
        `SELECT id, order_number AS orderNumber, parcel_reference AS parcelReference, awb_number AS awbNumber,
                booking_status AS bookingStatus, payment_mode AS paymentMode, cod_amount AS codAmount,
                shipping_mode AS shippingMode, pickup_location AS pickupLocation, packed_weight_grams AS packedWeightGrams
           FROM delhivery_shipments
          WHERE (? = '' OR order_number LIKE ? OR awb_number LIKE ?)
            AND (? = '' OR booking_status = ?)
            AND booking_status <> 'packing_saved'
          ORDER BY id DESC LIMIT 50`,
        [String(req.query.q || ""), `%${req.query.q || ""}%`, `%${req.query.q || ""}%`, String(req.query.status || ""), String(req.query.status || "")]
      );
      res.json({ rows, providerEnabled: false });
    },
    async labelPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((id) => id > 0) : [];
      const rows = ids.length ? await query(`SELECT id, order_number AS orderNumber, parcel_reference AS parcelReference, awb_number AS awbNumber, booking_status AS bookingStatus, payment_mode AS paymentMode, cod_amount AS codAmount, shipping_mode AS shippingMode, pickup_location AS pickupLocation FROM delhivery_shipments WHERE booking_status <> 'packing_saved' AND id IN (${ids.map(() => "?").join(",")})`, ids) : [];
      if (ids.length && !rows.length) return res.status(400).json({ message: "Packing details cannot generate a label or AWB." });
      res.json({ labels: rows.map((row) => renderTestLabel(row, { printSize: req.body?.printSize || "A4" })), providerRequest: false, changesOrder: false });
    },
    async manifestPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((id) => id > 0) : [];
      const rows = ids.length ? await query(`SELECT id, order_number AS orderNumber, parcel_reference AS parcelReference, awb_number AS awbNumber, booking_status AS bookingStatus, payment_mode AS paymentMode, cod_amount AS codAmount, shipping_mode AS shippingMode, pickup_location AS pickupLocation, packed_weight_grams AS packedWeightGrams FROM delhivery_shipments WHERE booking_status <> 'packing_saved' AND id IN (${ids.map(() => "?").join(",")})`, ids) : [];
      if (ids.length && !rows.length) return res.status(400).json({ message: "Packing details cannot generate a manifest or shipment." });
      try {
        const manifest = buildInternalManifest(rows, { preparedBy: req.admin?.name || "Admin", reference: "PREVIEW" });
        res.json({ ...manifest, providerRequest: false, changesOrder: false });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false });
      }
    },
    async pickupPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const payload = buildPickupRequest({ ...req.body, pickupLocation: readDelhiveryConfig(env).pickupLocation, activeRequest: false });
        res.json({ ...payload, manifestReference: req.body?.manifestReference || "", providerRequest: false, pickedUp: false, changesOrder: false });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, providerRequest: false, pickedUp: false, changesOrder: false });
      }
    },
    async trackingPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const events = Array.isArray(req.body?.events) ? req.body.events : [];
      const applied = applyTrackingEvents([], events.map((event) => ({ ...event, statusType: normalizeStatusType(event.statusType) })));
      const cycle = await runTrackingCycle({ env });
      res.json({ ...applied, mock: true, providerRequest: false, scheduler: cycle, changesOrder: false });
    },
    requireFinance: requireFinanceAccess,
    accountsPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const cod = codReceivable(req.body?.cod || {});
        const expense = courierExpense(req.body?.expense || {});
        const imported = previewSettlementImport(req.body?.rows || [], req.body?.knownAwbs || []);
        res.json({ cod, expense, imported, mock: true, providerRequest: false, changesOrder: false, marksPaid: false });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false, marksPaid: false });
      }
    },
    policyPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const offer = customerShippingOffer(req.body || {}, env);
      res.json({ ...offer, checkoutEnabled: checkoutEnabled(env), providerRequest: false, changesOrder: false });
    },
    expenseReport(req, res) {
      res.json({ rows: stateExpenseReport(req.body?.rows || []), mock: true, changesAccounting: false });
    },
    lifecyclePreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const lifecycle = lifecyclePreview(req.body?.lifecycle || {});
        const notification = req.body?.notification ? notificationPreview(req.body.notification) : null;
        res.json({ lifecycle, notification, applied: false, sent: false, changesOrder: false, stockDeducted: false, paymentChanged: false });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false, sent: false });
      }
    },
    accountsCsv(req, res) {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.send(settlementCsv(Array.isArray(req.body?.rows) ? req.body.rows : []));
    },
    async returnsPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const ndr = req.body?.ndr ? buildNdrAction(req.body.ndr) : null;
        const reverse = reverseEligibility(req.body?.reverse || {});
        const rto = classifyRto(req.body?.tracking || {});
        const cost = returnExpense(req.body?.cost || {});
        res.json({ ndr, reverse, rto, cost, providerRequest: false, stockRestored: false, refunded: false, changesOrder: false });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false, stockRestored: false, refunded: false });
      }
    },
  };
}

const handlers = createDelhiveryAdminHandlers();
export const getDelhiveryStatus = handlers.status;
export const checkAdminServiceability = handlers.serviceability;
export const calculateAdminWeight = handlers.weight;
export const quoteAdminShipping = handlers.quote;
export const getShippingDataAudit = handlers.audit;
export const previewDelhiveryBooking = handlers.preview;
export const listDelhiveryShipments = handlers.shipments;
export const previewDelhiveryLabels = handlers.labelPreview;
export const previewDelhiveryManifest = handlers.manifestPreview;
export const previewDelhiveryPickup = handlers.pickupPreview;
export const previewDelhiveryTracking = handlers.trackingPreview;
export const previewDelhiveryReturns = handlers.returnsPreview;
export const previewDelhiveryAccounts = handlers.accountsPreview;
export const exportDelhiveryAccounts = handlers.accountsCsv;
export const previewDelhiveryLifecycle = handlers.lifecyclePreview;
export const previewDelhiveryPolicy = handlers.policyPreview;
export const reportDelhiveryExpenses = handlers.expenseReport;
