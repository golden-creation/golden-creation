import db from "../config/db.js";
import { applyTrackingEvents, compareTrackingTimestamps, parseTrackingResponse, TRACKING_PATH } from "./delhivery-tracking.js";
import { delhiveryRequest, fetchProviderStoragePdf, DELHIVERY_PRODUCTION_ORIGIN, DELHIVERY_STAGING_ORIGIN } from "./delhivery-client.js";
import {
  PACKING_SLIP_PATH,
  approveOfficialPdfUrl,
  OFFICIAL_PDF_MAX_BYTES,
  officialPdfRequestQuery,
  parseOfficialPdfLabelResponse,
  validateOfficialPdfBytes,
  inspectOfficialPdfEngine,
  observedOfficialPdfPath,
  OFFICIAL_PDF_STORAGE_HOST_OBSERVED,
  OFFICIAL_PDF_STORAGE_HOSTS_VERIFIED,
} from "./delhivery-label.js";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  isMockAwb,
  isProductionBookingOrderBlocked,
} from "./delhivery-live-booking-adapter.js";
import { createServerOwnedProductionFetch, runMysqlStyleTransaction } from "./delhivery-admin-booking-flow.js";
import {
  classifyProviderTrackingStatus,
  detectDeliveredTrackingConflict,
} from "./delhivery-tracking-classification.js";
import { assertHistoricalOrderHold } from "./delhivery-finance-guards.js";
import { isCancellationExecutionEnabled } from "./delhivery-cancellation-execution-gate.js";
import { CANCELLATION_PICKUP_CONFLICT_CODE, findActiveShipmentPickupClaim, pickupConflictMessage } from "./delhivery-pickup-claim-guard.js";
export {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_CANCELLATION_GATE_CLOSED_ENV,
  DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV,
  describeControlledCancellationGateClosure,
  evaluateCancellationExecutionGates,
  isCancellationExecutionEnabled,
  isCancellationGateClosed,
  isCancellationRuntimeEnabled,
} from "./delhivery-cancellation-execution-gate.js";
export const DELHIVERY_LABEL_EXECUTION_ENABLED = true;
export const DELHIVERY_TRACKING_EXECUTION_ENABLED = true;
export const DELHIVERY_CANCELLATION_CONTRACT_VERIFIED = false;
export const DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED = true;
export const DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED = false;
/** Official forward cancel statuses. In Transit/Pending become RT, so live cancel stays Manifested-only. */
export const DELHIVERY_CANCELLATION_OFFICIAL_FORWARD_STATUSES = Object.freeze(["Manifested", "In Transit", "Pending"]);

/**
 * Admin shipment steps. Execution gates stay closed. Packaging Master assignment
 * is not required for a manually measured parcel.
 */
export function describeAdminShipmentWorkflow(context = {}) {
  const mode = cleanText(context.shippingMode).toLowerCase();
  const modeSelected = mode === "surface" || mode === "express";
  const packingSaved = context.packingSaved === true;
  const awb = cleanText(context.awbNumber);
  const mockAwb = awb.startsWith("MOCK-");
  const realAwb = Boolean(awb) && !mockAwb && cleanText(context.bookingStatus) === "booked";
  const allEligibleEnabled = context.allEligibleOrdersBookingEnabled === undefined
    ? DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED === true
    : context.allEligibleOrdersBookingEnabled === true;
  const singleOrderEnabled = context.singleOrderBookingEnabled === undefined
    ? DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === true
    : context.singleOrderBookingEnabled === true;
  const orderNumber = cleanText(context.orderNumber);
  const orderBookingBlocked = isProductionBookingOrderBlocked(orderNumber);
  const authorizedThisOrder = DELHIVERY_LIVE_BOOKING_ENABLED === true
    && !orderBookingBlocked
    && (
      allEligibleEnabled
        ? Boolean(orderNumber)
        : (singleOrderEnabled && orderNumber === DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER)
    );
  const bookingReady = authorizedThisOrder && packingSaved && modeSelected;
  let bookingReason = "";
  if (bookingReady) {
    bookingReason = "";
  } else if (orderBookingBlocked) {
    bookingReason = "Order 106 booking is temporarily blocked until genuine packing is verified and separate owner approval is received.";
  } else if (allEligibleEnabled) {
    bookingReason = "Save packed weight and dimensions and select Surface or Express for an eligible genuine customer order before booking.";
  } else if (!singleOrderEnabled) {
    bookingReason = "Controlled production booking is closed. Single-order and all-eligible-orders booking gates are disabled.";
  } else {
    bookingReason = `Live booking is limited to order ${DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER}. Route authorization is still unresolved for every other order, so a booking gate alone cannot authorize this order.`;
  }
  return {
    packagingAssignmentRequired: false,
    checkoutEnabled: false,
    automaticBooking: false,
    cancellationExecutionEnabled: isCancellationExecutionEnabled(context.env),
    returnsEnabled: false,
    routeVerified: false,
    authorizesShipment: false,
    labelExecutionEnabled: DELHIVERY_LABEL_EXECUTION_ENABLED === true,
    trackingExecutionEnabled: DELHIVERY_TRACKING_EXECUTION_ENABLED === true,
    bookingExecutionEnabled: DELHIVERY_LIVE_BOOKING_ENABLED === true,
    singleOrderBookingEnabled: singleOrderEnabled,
    allEligibleOrdersBookingEnabled: allEligibleEnabled,
    orderBookingBlocked,
    steps: [
      {
        id: "order_received",
        label: "Order received",
        available: context.orderReceived === true,
        reason: context.orderReceived === true ? "" : "Select a received order before packing.",
      },
      {
        id: "packing_saved",
        label: "Parcel measurements saved",
        available: packingSaved,
        packagingAssignmentRequired: false,
        reason: packingSaved
          ? "Saved packed weight and dimensions are used. Packaging Master assignment is not required."
          : "Save packed weight, length, width, and height before booking.",
      },
      {
        id: "mode_selected",
        label: "Surface or Express selected",
        available: modeSelected,
        reason: modeSelected ? "" : "Select Surface or Express before booking.",
      },
      {
        id: "booking",
        label: "Controlled shipment booking",
        available: bookingReady,
        reason: bookingReason,
      },
      {
        id: "awb_persisted",
        label: "AWB persistence",
        available: realAwb,
        reason: realAwb ? "" : mockAwb ? "A mock AWB cannot be used for an official shipment." : "A persisted real AWB is required after a confirmed booking.",
      },
      {
        id: "official_label",
        label: "Official label download and print",
        available: DELHIVERY_LABEL_EXECUTION_ENABLED === true && realAwb,
        sizes: ["4R", "A4"],
        actions: ["download", "preview", "print", "reprint"],
        reason: DELHIVERY_LABEL_EXECUTION_ENABLED !== true
          ? "Official label execution is disabled. Thermal 4R and A4 download, preview, print, and reprint stay unavailable."
          : realAwb ? "" : "An authoritative persisted real AWB is required before an official label.",
      },
      {
        id: "dispatch_preparation",
        label: "Dispatch preparation",
        available: realAwb,
        reason: realAwb
          ? "Internal dispatch preparation does not submit the shipment to Delhivery."
          : "Dispatch preparation waits for a persisted real AWB.",
      },
      {
        id: "tracking",
        label: "Shipment tracking",
        available: DELHIVERY_TRACKING_EXECUTION_ENABLED === true && realAwb,
        reason: DELHIVERY_TRACKING_EXECUTION_ENABLED !== true
          ? "Provider tracking execution is disabled. Stored status can be viewed without a provider refresh."
          : realAwb ? "" : "Tracking requires a persisted real AWB.",
      },
    ],
  };
}
export const CANCELLATION_PATH = "/api/p/edit";
const DOCUMENTED_TRACKING_TYPES = new Set(["UD", "DL", "RT", "RTO", "PP", "CN"]);
const UNSUPPORTED_CANCEL_TYPES = new Set(["PP", "UD", "RT", "RTO", "CN"]);
const ACTIVE_CANCELLATION_STATUSES = new Set(["reserved", "confirmed", "reconciliation_required"]);
const UNRESOLVED_BOOKING_ATTEMPTS = new Set(["reserved", "dispatched", "reconciliation_required", "booking_pending"]);

function query(connection, sql, params = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

function transaction(work) {
  return new Promise((resolve, reject) => {
    db.getConnection((error, connection) => {
      if (error) return reject(error);
      connection.beginTransaction((beginError) => {
        if (beginError) {
          connection.release();
          return reject(beginError);
        }
        work(connection).then((result) => {
          connection.commit((commitError) => {
            connection.release();
            if (commitError) reject(commitError);
            else resolve(result);
          });
        }).catch((workError) => {
          connection.rollback(() => {
            connection.release();
            reject(workError);
          });
        });
      });
    });
  });
}

const RAW_RANK = { Manifested: 1, "Picked Up": 2, "In Transit": 3, "Out for Delivery": 4, Delivered: 5, NDR: 3, Cancelled: 3, RTO: 6 };

export function classifyMockCancellation(mock) {
  if (mock?.error === "timeout" || !mock || typeof mock.success !== "boolean") return { outcome: "reconciliation_required", errorCode: "CANCELLATION_AMBIGUOUS" };
  if (mock.success === true) return { outcome: "cancelled", errorCode: "" };
  return { outcome: "failed", errorCode: "CANCELLATION_REJECTED" };
}

export function mapMockTrackingStatus(status) {
  const name = String(status || "").toLowerCase();
  const table = {
    booked: ["UD", "Manifested"],
    "picked up": ["PP", "Picked Up"],
    "in transit": ["UD", "In Transit"],
    "out for delivery": ["UD", "Out for Delivery"],
    delivered: ["DL", "Delivered"],
    cancelled: ["UD", "Cancelled"],
    ndr: ["UD", "NDR"],
    rto: ["RTO", "RTO"],
  };
  const mapped = table[name];
  if (!mapped) throw Object.assign(new Error("Tracking status is not supported."), { code: "TRACKING_STATUS_INVALID" });
  return { statusType: mapped[0], rawStatus: mapped[1] };
}

export function nextTrackingState(existing, incoming) {
  const applied = applyTrackingEvents(existing, incoming);
  const previous = applyTrackingEvents(existing, []).current;
  const next = applyTrackingEvents([], incoming).current;
  const previousRank = RAW_RANK[previous.rawStatus] || 0;
  const nextRank = RAW_RANK[next.rawStatus] || 0;
  if (compareTrackingTimestamps(next.scannedAt, previous.scannedAt) < 0) {
    return { ok: false, code: "TRACKING_REGRESSION" };
  }
  const laterCorrection = previous.statusType === "DL" && next.statusType !== "DL";
  if (!laterCorrection && previousRank && nextRank && nextRank < previousRank && next.statusType !== "RT" && next.statusType !== "RTO") {
    return { ok: false, code: "TRACKING_REGRESSION" };
  }
  return {
    ok: true,
    applied,
    reconciliationRequired: laterCorrection === true,
    reversesOrder: false,
    reversesPayment: false,
    reversesInventory: false,
  };
}

export async function cancelShipment(shipmentId, mock, adminId) {
  const classified = classifyMockCancellation(mock);
  return transaction(async (connection) => {
    const rows = await query(connection, "SELECT id, booking_status, provider_status, awb_number FROM delhivery_shipments WHERE id = ? FOR UPDATE", [shipmentId]);
    const row = rows[0];
    if (!row) return { status: 404, message: "Shipment was not found." };
    if (row.booking_status === "cancelled") return { status: 409, message: "This shipment is already cancelled." };
    if (row.booking_status !== "booked") return { status: 422, message: "Only a booked shipment can be cancelled." };
    if (String(row.provider_status || "").toUpperCase() === "DL") return { status: 422, message: "A delivered shipment cannot be cancelled." };
    await query(connection, "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)", [shipmentId, classified.outcome, classified.errorCode, adminId]);
    if (classified.outcome === "cancelled") {
      await query(connection, "UPDATE delhivery_shipments SET booking_status = 'cancelled', updated_by = ? WHERE id = ?", [adminId, shipmentId]);
    }
    return { status: classified.outcome === "cancelled" ? 200 : 422, bookingStatus: classified.outcome === "cancelled" ? "cancelled" : row.booking_status, outcome: classified.outcome, changesOrder: false, refundsPayment: false, restoresStock: false, providerRequest: false };
  });
}

export async function reviewReconciliation(shipmentId, adminId) {
  return transaction(async (connection) => {
    const rows = await query(connection, "SELECT id, booking_status FROM delhivery_shipments WHERE id = ? FOR UPDATE", [shipmentId]);
    if (!rows[0]) return { status: 404, message: "Shipment was not found." };
    if (rows[0].booking_status !== "reconciliation_required") return { status: 422, message: "This shipment is not waiting for reconciliation." };
    await query(connection, "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, 'reviewed', 'NO_RETRY', ?)", [shipmentId, adminId]);
    return { status: 200, bookingStatus: "reconciliation_required", retried: false, providerRequest: false };
  });
}

export async function saveMockTracking(shipment, event) {
  const mapped = mapMockTrackingStatus(event.status);
  const incoming = [{ awb: shipment.awbNumber, rawStatus: mapped.rawStatus, statusType: mapped.statusType, scannedAt: event.scannedAt, location: event.location || "" }];
  const decision = nextTrackingState(shipment.events || [], incoming);
  if (!decision.ok) return { status: 422, code: decision.code, providerRequest: false };
  return { status: 200, event: incoming[0], current: decision.applied.current, providerRequest: false };
}

function cleanText(value) {
  return String(value ?? "").trim();
}

function providerExecutionAuthorized(enabled, options = {}) {
  return options.injectedTestExecution === true
    || (enabled === true && options.authorizedExecution === true);
}

function approvedLabelOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.origin === DELHIVERY_PRODUCTION_ORIGIN || url.origin === DELHIVERY_STAGING_ORIGIN) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function evaluateLabelPrerequisites(shipment = {}, request = {}) {
  if (request.url || request.baseUrl || request.providerUrl) return { ok: false, code: "PROVIDER_URL_REJECTED", labelAvailable: false };
  if (!shipment || !Number(shipment.id)) return { ok: false, code: "SHIPMENT_NOT_FOUND", labelAvailable: false };
  if (request.orderId != null && Number(request.orderId) !== Number(shipment.orderId)) return { ok: false, code: "SHIPMENT_ORDER_MISMATCH", labelAvailable: false };
  if (cleanText(shipment.bookingStatus) !== "booked") return { ok: false, code: "LABEL_BOOKING_REQUIRED", labelAvailable: false };
  const awb = cleanText(shipment.awbNumber);
  if (!awb) return { ok: false, code: "AWB_MISSING", labelAvailable: false };
  if (!/^[A-Za-z0-9-]{6,40}$/.test(awb)) return { ok: false, code: "AWB_MALFORMED", labelAvailable: false };
  return { ok: true, code: "", awb, mock: isMockAwb(awb), labelAvailable: isMockAwb(awb) };
}

export function interpretProviderLabelResponse(body, awb) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.packages)) {
    return { ok: false, code: "LABEL_INVALID", labelAvailable: false };
  }
  const match = body.packages.find((item) => cleanText(item?.wbn) === cleanText(awb));
  if (!match) return { ok: false, code: "LABEL_AWB_MISMATCH", labelAvailable: false };
  const link = cleanText(match.pdf_download_link);
  if (link && !approvedLabelOrigin(link)) return { ok: false, code: "LABEL_URL_REJECTED", labelAvailable: false };
  return {
    ok: true,
    code: "",
    labelAvailable: true,
    documentKind: "provider-json",
    waybill: cleanText(awb),
    providerUrl: link || "",
    providerUrlFetched: false,
    packages: [{ wbn: cleanText(match.wbn) }],
  };
}

const officialLabelQueues = new Map();

function withOfficialLabelSequence(awb, work) {
  const key = cleanText(awb);
  const previous = officialLabelQueues.get(key) || Promise.resolve();
  const next = previous.then(work, work);
  officialLabelQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

export async function requestProviderPdfLabel(shipment, options = {}) {
  const prerequisites = evaluateLabelPrerequisites(shipment, options);
  if (!prerequisites.ok) return { ...prerequisites, providerRequest: false, mock: false, pdf: null };
  if (prerequisites.mock) return { ok: false, code: "MOCK_AWB_REAL_LABEL_REJECTED", providerRequest: false, mock: true, labelAvailable: true, pdf: null };
  const requestedSize = options.size != null && String(options.size).trim() !== "" ? options.size : options.pdfSize;
  if (options.size != null && options.pdfSize != null && String(options.size).trim() && String(options.pdfSize).trim()) {
    const sizeMapped = officialPdfRequestQuery(prerequisites.awb, options.size);
    const pdfSizeMapped = officialPdfRequestQuery(prerequisites.awb, options.pdfSize);
    if (!sizeMapped.ok || !pdfSizeMapped.ok || sizeMapped.pdfSize !== pdfSizeMapped.pdfSize) {
      return { ok: false, code: "LABEL_SIZE_INVALID", providerRequest: false, labelAvailable: false, pdf: null };
    }
  }
  const mapped = officialPdfRequestQuery(prerequisites.awb, requestedSize);
  if (!mapped.ok) return { ok: false, code: mapped.code, providerRequest: false, labelAvailable: false, pdf: null };
  if (!providerExecutionAuthorized(DELHIVERY_LABEL_EXECUTION_ENABLED, options)) {
    return { ok: false, code: "LABEL_EXECUTION_DISABLED", providerRequest: false, labelAvailable: false, pdf: null, mock: false };
  }
  return withOfficialLabelSequence(prerequisites.awb, () => executeProviderPdfLabel(prerequisites, mapped, options));
}

function officialExecutionFetch(fetchImpl, env) {
  if (typeof fetchImpl === "function" && fetchImpl !== globalThis.fetch) return fetchImpl;
  return createServerOwnedProductionFetch(env);
}

async function executeProviderPdfLabel(prerequisites, mapped, options = {}) {
  let labelFetch = options.fetchImpl;
  if (typeof labelFetch !== "function" || labelFetch === globalThis.fetch) {
    if (DELHIVERY_LABEL_EXECUTION_ENABLED !== true) {
      return { ok: false, code: "TRANSPORT_INVALID", providerRequest: false, labelAvailable: false, pdf: null };
    }
    try {
      labelFetch = officialExecutionFetch(null, options.env);
    } catch (error) {
      return { ok: false, code: cleanText(error?.code) || "DELHIVERY_PRODUCTION_TOKEN_MISSING", providerRequest: false, labelAvailable: false, pdf: null };
    }
  }
  let calls = 0;
  const fetchImpl = async (url, init = {}) => {
    calls += 1;
    const target = new URL(String(url));
    if (target.searchParams.has("token") || /token=/i.test(String(url))) {
      const error = new Error("A label URL cannot carry an API token.");
      error.code = "LABEL_URL_REJECTED";
      throw error;
    }
    const response = await labelFetch(url, { ...init, method: "GET", redirect: "error" });
    if (response?.url) {
      const finalUrl = new URL(String(response.url));
      if (finalUrl.origin !== target.origin) {
        const error = new Error("Delhivery response left the approved host.");
        error.code = "DELHIVERY_REDIRECT_BLOCKED";
        throw error;
      }
    }
    return response;
  };
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: PACKING_SLIP_PATH,
      method: "GET",
      query: mapped.query,
      fetchImpl,
      retry: false,
    });
    const parsed = parseOfficialPdfLabelResponse(response.body, prerequisites.awb, { status: response.status });
    if (!parsed.ok) {
      return { ...parsed, providerRequest: calls > 0, requestCount: calls, labelAvailable: false, pdf: null, mock: false, providerUrl: undefined };
    }
    const approved = await approveOfficialPdfUrl(parsed.providerUrl, {
      awb: prerequisites.awb,
      lookup: options.lookup,
    });
    if (!approved.ok) {
      return { ok: false, code: approved.code, providerRequest: calls > 0, requestCount: calls, labelAvailable: false, pdf: null, mock: false, providerUrl: undefined };
    }
    const downloaded = await fetchProviderStoragePdf({
      url: approved.url,
      connectImpl: options.storageConnectImpl,
      timeoutMs: options.timeoutMs,
      maxBytes: OFFICIAL_PDF_MAX_BYTES,
      lookup: options.lookup,
      pinnedAddress: approved.pinnedAddress,
      downloadEnabled: DELHIVERY_LABEL_EXECUTION_ENABLED === true
        || (options.injectedTestExecution === true && typeof options.storageConnectImpl === "function"),
    });
    const officialStorageContract = OFFICIAL_PDF_STORAGE_HOSTS_VERIFIED === true
      && approved.hostname === OFFICIAL_PDF_STORAGE_HOST_OBSERVED
      && approved.pathname === observedOfficialPdfPath(prerequisites.awb);
    const valid = validateOfficialPdfBytes(downloaded.bytes, downloaded.contentType, OFFICIAL_PDF_MAX_BYTES, downloaded.contentLength, {
      allowAbsentOfficialContentType: officialStorageContract,
    });
    if (!valid.ok) {
      return { ok: false, code: valid.code, providerRequest: true, requestCount: calls, labelAvailable: false, pdf: null, mock: false };
    }
    const engine = await inspectOfficialPdfEngine(valid.bytes, { pdfSize: mapped.pdfSize });
    if (!engine.ok) {
      return { ok: false, code: engine.code, providerRequest: true, requestCount: calls, labelAvailable: false, pdf: null, mock: false };
    }
    return {
      ok: true,
      code: "",
      labelAvailable: true,
      documentKind: "provider-pdf",
      waybill: prerequisites.awb,
      pdfSize: mapped.pdfSize,
      printSize: mapped.printSize,
      pageCount: engine.pageCount,
      pages: engine.pages,
      pageDimensionsVerified: engine.pageDimensionsVerified === true,
      contentTypeAbsent: valid.contentTypeAbsent === true,
      completePdfVerified: true,
      barcodeVerified: false,
      brandingVerified: false,
      pdfEncoding: parsed.pdfEncoding,
      pdfEncodingAuthorizesLabel: false,
      pdf: valid.bytes,
      providerRequest: true,
      requestCount: calls,
      mock: false,
      changesOrder: false,
      bookingCreated: false,
      shipmentMutated: false,
      providerUrl: undefined,
    };
  } catch (error) {
    return {
      ok: false,
      code: cleanText(error?.code) || "LABEL_UNAVAILABLE",
      providerRequest: calls > 0,
      requestCount: calls,
      labelAvailable: false,
      pdf: null,
      mock: false,
      providerUrl: undefined,
    };
  }
}

export async function requestProviderLabel(shipment, options = {}) {
  const prerequisites = evaluateLabelPrerequisites(shipment, options);
  if (!prerequisites.ok) return { ...prerequisites, providerRequest: false, mock: false };
  if (prerequisites.mock) return { ok: false, code: "MOCK_LABEL_ONLY", providerRequest: false, mock: true, labelAvailable: true };
  if (!providerExecutionAuthorized(DELHIVERY_LABEL_EXECUTION_ENABLED, options)) {
    return { ok: false, code: "LABEL_EXECUTION_DISABLED", providerRequest: false, labelAvailable: false };
  }
  if (typeof options.fetchImpl !== "function" || options.fetchImpl === globalThis.fetch) {
    return { ok: false, code: "TRANSPORT_INVALID", providerRequest: false, labelAvailable: false };
  }
  let calls = 0;
  const fetchImpl = async (url, init = {}) => {
    calls += 1;
    const target = new URL(String(url));
    if (target.searchParams.has("token") || /token=/i.test(String(url))) {
      const error = new Error("A label URL cannot carry an API token.");
      error.code = "LABEL_URL_REJECTED";
      throw error;
    }
    if (init.redirect && init.redirect !== "error") {
      const error = new Error("Cross-origin redirects are not allowed.");
      error.code = "DELHIVERY_REDIRECT_BLOCKED";
      throw error;
    }
    const response = await options.fetchImpl(url, { ...init, method: "GET", redirect: "error" });
    if (response?.url) {
      const finalUrl = new URL(String(response.url));
      if (finalUrl.origin !== target.origin) {
        const error = new Error("Delhivery response left the approved host.");
        error.code = "DELHIVERY_REDIRECT_BLOCKED";
        throw error;
      }
    }
    return response;
  };
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: PACKING_SLIP_PATH,
      method: "GET",
      query: { wbns: prerequisites.awb },
      fetchImpl,
      retry: false,
    });
    const interpreted = interpretProviderLabelResponse(response.body, prerequisites.awb);
    return { ...interpreted, providerRequest: calls === 1, requestCount: calls, mock: false };
  } catch (error) {
    return {
      ok: false,
      code: cleanText(error?.code) || "LABEL_UNAVAILABLE",
      providerRequest: calls > 0,
      requestCount: calls,
      labelAvailable: false,
      mock: false,
    };
  }
}

export function evaluateTrackingPrerequisites(shipment = {}, request = {}) {
  if (request.url || request.baseUrl || request.providerUrl || request.awb) {
    return { ok: false, code: request.awb ? "CLIENT_AWB_REJECTED" : "PROVIDER_URL_REJECTED" };
  }
  if (!shipment || !Number(shipment.id)) return { ok: false, code: "SHIPMENT_NOT_FOUND" };
  if (request.orderId != null && Number(request.orderId) !== Number(shipment.orderId)) return { ok: false, code: "SHIPMENT_ORDER_MISMATCH" };
  const awb = cleanText(shipment.awbNumber);
  if (!awb) return { ok: false, code: "AWB_MISSING" };
  if (isMockAwb(awb)) return { ok: false, code: "MOCK_AWB_PROVIDER_TRACKING_REJECTED", mock: true };
  if (cleanText(shipment.bookingStatus) !== "booked" && cleanText(shipment.bookingStatus) !== "cancelled") {
    return { ok: false, code: "TRACKING_BOOKING_REQUIRED" };
  }
  return { ok: true, code: "", awb };
}

export function preserveDocumentedStatusType(value) {
  const type = cleanText(value).toUpperCase();
  return DOCUMENTED_TRACKING_TYPES.has(type) ? type : "unknown";
}

export function describeDocumentedTrackingStatus(rawStatus, statusType) {
  const raw = cleanText(rawStatus);
  const type = preserveDocumentedStatusType(statusType);
  const classified = classifyProviderTrackingStatus(type === "unknown" ? statusType : type, raw);
  if (classified.customerDelivered) {
    return { displayStatus: "Delivered", cancellationConfirmed: false, returnCompleted: false, returnInProgress: false, reconciliationRequired: false };
  }
  if (classified.classification === "ndr") {
    return { displayStatus: classified.reason === "undelivered_or_not_delivered" ? "Undelivered / Not Delivered" : "NDR", cancellationConfirmed: false, returnCompleted: false, returnInProgress: false, reconciliationRequired: true };
  }
  if (classified.classification === "lost" || classified.classification === "damaged" || classified.classification === "missing") {
    return { displayStatus: `${classified.classification[0].toUpperCase()}${classified.classification.slice(1)} — admin reconciliation required`, cancellationConfirmed: false, returnCompleted: false, returnInProgress: false, reconciliationRequired: true };
  }
  if (classified.classification === "cancelled") {
    return { displayStatus: "Cancellation status reported by provider", cancellationConfirmed: false, returnCompleted: false, returnInProgress: false, reconciliationRequired: true };
  }
  if (classified.classification === "rto") {
    return { displayStatus: classified.lifecycleEvent === "rto_completed" ? "Return to Origin completed" : "Return to Origin in progress", cancellationConfirmed: false, returnCompleted: classified.lifecycleEvent === "rto_completed", returnInProgress: classified.lifecycleEvent !== "rto_completed", reconciliationRequired: true };
  }
  if (classified.reviewRequired) {
    return { displayStatus: "Tracking status requires review", cancellationConfirmed: false, returnCompleted: false, returnInProgress: false, reconciliationRequired: true };
  }
  const rawKey = raw.toLowerCase();
  if (rawKey === "manifested" && type === "UD") {
    return { displayStatus: "Manifested / Undelivered", cancellationConfirmed: false, returnCompleted: false, returnInProgress: false, reconciliationRequired: false };
  }
  return {
    displayStatus: raw || type || "unknown",
    cancellationConfirmed: false,
    returnCompleted: false,
    returnInProgress: type === "RT" || type === "RTO",
    reconciliationRequired: false,
  };
}

function restoreDocumentedTracking(body, parsed) {
  const source = Array.isArray(body?.ShipmentData) ? body.ShipmentData : [];
  return parsed.map((row) => {
    const shipment = source.find((item) => cleanText(item?.Shipment?.AWB) === row.awb)?.Shipment || {};
    const statusType = preserveDocumentedStatusType(shipment.Status?.StatusType || row.statusType);
    const scans = Array.isArray(shipment.Scans) ? shipment.Scans : [];
    const events = row.events.map((event) => {
      const scan = scans.find((item) => cleanText(item?.ScanDetail?.ScanDateTime || item?.ScanDetail?.StatusDateTime) === event.scannedAt && cleanText(item?.ScanDetail?.Scan) === event.rawStatus);
      return { ...event, statusType: preserveDocumentedStatusType(scan?.ScanDetail?.ScanType || event.statusType) };
    });
    return { ...row, rawStatus: cleanText(shipment.Status?.Status) || row.rawStatus, statusType, events };
  });
}

export function interpretProviderTracking(body, awb, previous = null) {
  let rows;
  try {
    rows = restoreDocumentedTracking(body, parseTrackingResponse(body));
  } catch (error) {
    return { ok: false, code: error?.code || "TRACKING_INVALID" };
  }
  if (!rows.length) return { ok: false, code: "TRACKING_SHIPMENT_MISSING" };
  if (rows.length !== 1) return { ok: false, code: "TRACKING_AWB_AMBIGUOUS" };
  if (rows.some((row) => row.awb && row.awb !== cleanText(awb))) return { ok: false, code: "TRACKING_AWB_MISMATCH" };
  const match = rows.find((row) => row.awb === cleanText(awb));
  if (!match) return { ok: false, code: "TRACKING_AWB_MISMATCH" };
  const applied = applyTrackingEvents([], match.events);
  const eventIdentity = (event) => `${cleanText(event.awb)}|${cleanText(event.scannedAt)}|${cleanText(event.rawStatus)}|${cleanText(event.location)}`;
  const seenEvents = new Set((Array.isArray(previous?.events) ? previous.events : []).map(eventIdentity));
  const mergedEvents = [...(Array.isArray(previous?.events) ? previous.events : [])];
  for (const event of match.events) {
    const key = eventIdentity(event);
    if (seenEvents.has(key)) continue;
    seenEvents.add(key);
    mergedEvents.push(event);
  }
  const described = describeDocumentedTrackingStatus(match.rawStatus, match.statusType);
  const latest = match.latestScan || applied.current;
  const incomingAt = cleanText(latest.scannedAt || match.statusDateTime);
  const previousAt = cleanText(previous?.scannedAt || previous?.lastUpdate);
  const previousType = cleanText(previous?.statusType || previous?.currentStatus).toUpperCase();
  if (previousAt && incomingAt && compareTrackingTimestamps(incomingAt, previousAt) < 0) {
    const previousEvents = Array.isArray(previous?.events) ? previous.events : [];
    const previousApplied = applyTrackingEvents(previousEvents, []);
    const previousCurrent = previousApplied.current || {};
    const staleConflict = detectDeliveredTrackingConflict({
      previousStatusType: previousCurrent.statusType || previousType,
      previousRawStatus: previousCurrent.rawStatus || previous?.rawStatus || previous?.currentStatus || "",
      currentStatusType: previousCurrent.statusType || previousType,
      currentRawStatus: previousCurrent.rawStatus || previous?.rawStatus || previous?.currentStatus || "",
    });
    const sawDeliveredThenException = previousEvents.some((event) => (
      classifyProviderTrackingStatus(event.statusType, event.rawStatus).customerDelivered
    )) && classifyProviderTrackingStatus(
      previousCurrent.statusType || previousType,
      previousCurrent.rawStatus || previous?.rawStatus || ""
    ).customerDelivered !== true;
    return {
      ok: true,
      code: "TRACKING_STALE",
      stale: true,
      awb: match.awb,
      rawStatus: previous?.rawStatus || previous?.currentStatus || "",
      statusType: previousType || "unknown",
      scannedAt: previousAt,
      events: previousEvents,
      preserved: true,
      displayStatus: previous?.displayStatus || previous?.rawStatus || previousType,
      cancellationConfirmed: false,
      returnCompleted: false,
      returnInProgress: previousType === "RT" || previousType === "RTO",
      reconciliationRequired: staleConflict.reconciliationRequired === true || sawDeliveredThenException === true,
      reversesOrder: false,
      reversesPayment: false,
      reversesInventory: false,
    };
  }
  const conflict = detectDeliveredTrackingConflict({
    previousStatusType: previousType,
    previousRawStatus: previous?.rawStatus || previous?.currentStatus || "",
    currentStatusType: match.statusType,
    currentRawStatus: match.rawStatus,
  });
  return {
    ok: true,
    code: conflict.reconciliationRequired && previousType === "DL" ? "TRACKING_TERMINAL_CORRECTION" : "",
    stale: false,
    preserved: false,
    awb: match.awb,
    rawStatus: match.rawStatus,
    statusType: match.statusType,
    rawStatusType: match.rawStatusType,
    statusCode: match.statusCode,
    displayStatus: described.displayStatus,
    cancellationConfirmed: false,
    returnCompleted: false,
    returnInProgress: described.returnInProgress,
    scannedAt: incomingAt,
    timezoneResolved: match.timezoneResolved === true,
    expectedDeliveryDate: match.expectedDeliveryDate,
    reconciliationRequired: conflict.reconciliationRequired === true || described.reconciliationRequired === true,
    reviewRequired: described.reconciliationRequired === true,
    reversesOrder: false,
    reversesPayment: false,
    reversesInventory: false,
    events: mergedEvents.map((event) => ({
      awb: event.awb,
      rawStatus: event.rawStatus,
      statusType: event.statusType,
      rawStatusType: event.rawStatusType,
      scannedAt: event.scannedAt,
      timezoneResolved: event.timezoneResolved === true,
    })),
  };
}

export async function requestProviderTracking(shipment, options = {}) {
  const prerequisites = evaluateTrackingPrerequisites(shipment, options);
  if (!prerequisites.ok) return { ...prerequisites, providerRequest: false, trackingAvailable: false };
  if (!providerExecutionAuthorized(DELHIVERY_TRACKING_EXECUTION_ENABLED, options)) {
    return { ok: false, code: "TRACKING_EXECUTION_DISABLED", providerRequest: false, trackingAvailable: false };
  }
  let trackingFetch = options.fetchImpl;
  if (typeof trackingFetch !== "function" || trackingFetch === globalThis.fetch) {
    if (DELHIVERY_TRACKING_EXECUTION_ENABLED !== true) {
      return { ok: false, code: "TRANSPORT_INVALID", providerRequest: false, trackingAvailable: false };
    }
    try {
      trackingFetch = officialExecutionFetch(null, options.env);
    } catch (error) {
      return { ok: false, code: cleanText(error?.code) || "DELHIVERY_PRODUCTION_TOKEN_MISSING", providerRequest: false, trackingAvailable: false };
    }
  }
  let calls = 0;
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: TRACKING_PATH,
      method: "GET",
      query: { waybill: prerequisites.awb },
      retry: false,
      fetchImpl: async (url, init = {}) => {
        calls += 1;
        return trackingFetch(url, { ...init, method: "GET", redirect: "error" });
      },
    });
    const interpreted = interpretProviderTracking(response.body, prerequisites.awb, options.previous || null);
    return {
      ...interpreted,
      providerRequest: calls === 1,
      requestCount: calls,
      trackingAvailable: interpreted.ok === true,
      changesOrder: false,
      paymentChanged: false,
      stockChanged: false,
      notificationSent: false,
      bookingCreated: false,
      cancellationRequested: false,
    };
  } catch (error) {
    return {
      ok: false,
      code: cleanText(error?.code) || "TRACKING_UNAVAILABLE",
      providerRequest: calls > 0,
      requestCount: calls,
      trackingAvailable: false,
      changesOrder: false,
      paymentChanged: false,
      stockChanged: false,
    };
  }
}

export function evaluateCancellationPrerequisites(shipment = {}, request = {}) {
  if (request.url || request.baseUrl || request.providerUrl) return { ok: false, code: "PROVIDER_URL_REJECTED" };
  if (request.awb || request.waybill || request.awbNumber) return { ok: false, code: "CLIENT_AWB_REJECTED" };
  if (!shipment || !Number(shipment.id)) return { ok: false, code: "SHIPMENT_NOT_FOUND" };
  const historicalHold = assertHistoricalOrderHold(shipment);
  if (!historicalHold.ok) return historicalHold;
  if (request.orderId != null && Number(request.orderId) !== Number(shipment.orderId)) return { ok: false, code: "SHIPMENT_ORDER_MISMATCH" };
  if (request.confirm !== true) return { ok: false, code: "CANCELLATION_CONFIRMATION_REQUIRED" };
  const awb = cleanText(shipment.awbNumber);
  if (!awb) return { ok: false, code: "AWB_MISSING" };
  if (cleanText(shipment.bookingStatus) === "cancelled") return { ok: false, code: "CANCELLATION_DUPLICATE" };
  if (shipment.cancellationAcknowledged === true || shipment.cancellation_acknowledged === true) {
    return { ok: false, code: "CANCELLATION_DUPLICATE" };
  }
  if (cleanText(shipment.bookingStatus) === "reconciliation_required" || cleanText(shipment.bookingStatus) === "booking_pending") {
    return { ok: false, code: "CANCELLATION_OPERATION_UNRESOLVED" };
  }
  if (cleanText(shipment.bookingStatus) !== "booked") return { ok: false, code: "CANCELLATION_STATE_INVALID" };
  const shipmentType = cleanText(shipment.shipmentType || shipment.shipment_type).toLowerCase();
  // Fail closed for unclassified historical rows. Do not treat NULL/empty as forward.
  if (!shipmentType) return { ok: false, code: "CANCELLATION_SHIPMENT_TYPE_UNRESOLVED" };
  if (shipmentType !== "forward") return { ok: false, code: "CANCELLATION_SHIPMENT_TYPE_UNSUPPORTED" };
  const providerStatus = cleanText(shipment.providerStatus).toUpperCase();
  const rawStatus = cleanText(shipment.rawStatus || shipment.providerRawStatus);
  if (providerStatus === "DL" || rawStatus.toLowerCase() === "delivered") return { ok: false, code: "CANCELLATION_DELIVERED" };
  if (UNSUPPORTED_CANCEL_TYPES.has(providerStatus) && rawStatus.toLowerCase() !== "manifested") {
    return { ok: false, code: "CANCELLATION_STATE_UNSUPPORTED" };
  }
  if (rawStatus && rawStatus.toLowerCase() !== "manifested") return { ok: false, code: "CANCELLATION_STATE_UNSUPPORTED" };
  if (!rawStatus) return { ok: false, code: "CANCELLATION_STATE_UNRESOLVED" };
  return { ok: true, code: "", awb, mock: isMockAwb(awb), rawStatus, providerStatus };
}

const CANCELLATION_SIDE_EFFECTS = Object.freeze({
  changesOrder: false,
  refundsPayment: false,
  restoresStock: false,
  busyChanged: false,
  notificationSent: false,
  paymentChanged: false,
});

function cancellationClosed(shipment, prerequisites, code) {
  return {
    ok: false,
    code,
    providerRequest: false,
    cancelled: false,
    retried: false,
    outcome: "unavailable",
    bookingStatus: shipment.bookingStatus,
    awbNumber: prerequisites.awb,
    bookingReference: cleanText(shipment.bookingReference),
    requestContractVerified: DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED === true,
    responseContractVerified: DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED === true,
    executionEnabled: isCancellationExecutionEnabled(),
    durableDuplicateProtection: false,
    reservationWritten: false,
    credentialResolved: false,
    ...CANCELLATION_SIDE_EFFECTS,
  };
}

function positiveAdminId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

function isDuplicateKeyError(error) {
  return Boolean(error && (error.code === "ER_DUP_ENTRY" || error.errno === 1062));
}

function cancellationBinding(operation, shipment, ownerAdminId) {
  return {
    operationId: Number(operation?.id || operation?.operationId || 0),
    shipmentId: Number(shipment?.id || 0),
    awb: cleanText(shipment?.awbNumber || shipment?.awb_number),
    bookingReference: cleanText(shipment?.bookingReference || shipment?.booking_reference),
    ownerAdminId: positiveAdminId(ownerAdminId),
  };
}

function operationMatchesBinding(row, binding, expectedStatus) {
  if (!row) return false;
  if (Number(row.id) !== Number(binding.operationId)) return false;
  if (Number(row.shipment_id) !== Number(binding.shipmentId)) return false;
  if (cleanText(row.awb_number) !== binding.awb) return false;
  if (cleanText(row.booking_reference) !== binding.bookingReference) return false;
  if (Number(row.owner_admin_id) !== Number(binding.ownerAdminId)) return false;
  if (expectedStatus && cleanText(row.operation_status) !== expectedStatus) return false;
  return true;
}

function publicOperation(row, viewerAdminId) {
  if (!row) return null;
  const sameOwner = Number(row.owner_admin_id) === Number(viewerAdminId);
  return {
    operationId: sameOwner ? Number(row.id) : null,
    operationStatus: cleanText(row.operation_status),
    ownerMatched: sameOwner,
  };
}

function classifyCancellationFinalization(request = {}) {
  const trusted = request.syntheticTrustedResult;
  const fakeOnly = request.injectedTestExecution === true
    && request.fetchImpl
    && request.fetchImpl !== globalThis.fetch
    && trusted
    && trusted.source === "fake-only";
  if (fakeOnly && trusted.confirmed === true && DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED !== true) {
    return {
      operationStatus: "confirmed",
      code: "CANCELLATION_SYNTHETIC_CONFIRMED",
      confirmed: true,
      cancelled: false,
      outcome: "confirmed",
    };
  }
  if (fakeOnly && trusted.definitiveRejection === true) {
    return {
      operationStatus: "rejected",
      code: "CANCELLATION_SYNTHETIC_REJECTED",
      confirmed: false,
      cancelled: false,
      outcome: "rejected",
    };
  }
  return {
    operationStatus: "reconciliation_required",
    code: "CANCELLATION_RESPONSE_CONTRACT_UNVERIFIED",
    confirmed: false,
    cancelled: false,
    outcome: "reconciliation_required",
  };
}

function persistenceFailure(error, fallbackCode) {
  const indeterminate = error?.persistenceIndeterminate === true
    || error?.commitAmbiguous === true
    || error?.rollbackFailed === true
    || error?.connectionUnreleased === true;
  return {
    ok: false,
    code: indeterminate ? "CANCELLATION_PERSISTENCE_INDETERMINATE" : (cleanText(error?.code) || fallbackCode),
    persistenceIndeterminate: indeterminate,
    commitAmbiguous: error?.commitAmbiguous === true,
    rollbackConfirmed: error?.rollbackConfirmed === true,
    providerRequest: false,
    cancelled: false,
    retried: false,
    reservationWritten: false,
    credentialResolved: false,
    durableDuplicateProtection: indeterminate,
    outcome: indeterminate ? "reconciliation_required" : "unavailable",
    ...CANCELLATION_SIDE_EFFECTS,
  };
}

async function withCancellationTransaction(persistence, work) {
  if (!persistence || typeof persistence.getConnection !== "function") {
    const error = new Error("Cancellation persistence is required.");
    error.code = "CANCELLATION_PERSISTENCE_REQUIRED";
    throw error;
  }
  return runMysqlStyleTransaction(persistence.getConnection, work);
}

export async function reserveDurableCancellation(shipment, request = {}, persistence) {
  const ownerAdminId = positiveAdminId(request.adminId ?? request.ownerAdminId);
  if (!ownerAdminId) return { ok: false, code: "CANCELLATION_OWNER_INVALID", reservationWritten: false, providerRequest: false, ...CANCELLATION_SIDE_EFFECTS };
  if (request.confirm !== true) return { ok: false, code: "CANCELLATION_CONFIRMATION_REQUIRED", reservationWritten: false, providerRequest: false, ...CANCELLATION_SIDE_EFFECTS };
  try {
    const reserved = await withCancellationTransaction(persistence, async (connection) => {
      const shipmentId = Number(request.shipmentId || shipment?.id);
      if (!Number.isInteger(shipmentId) || shipmentId <= 0) {
        const error = new Error("Shipment identity is invalid.");
        error.code = "SHIPMENT_NOT_FOUND";
        throw error;
      }
      const rows = await query(
        connection,
        `SELECT id, order_id, awb_number, booking_reference, booking_status, provider_status, shipment_type, order_number
           FROM delhivery_shipments WHERE id = ? FOR UPDATE`,
        [shipmentId]
      );
      const row = rows[0];
      if (!row) {
        const error = new Error("Shipment was not found.");
        error.code = "SHIPMENT_NOT_FOUND";
        throw error;
      }
      let trackedRawStatus = "";
      try {
        const events = await query(
          connection,
          `SELECT raw_status FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at DESC LIMIT 1`,
          [cleanText(row.awb_number)]
        );
        trackedRawStatus = cleanText(events[0]?.raw_status || events[0]?.rawStatus);
      } catch (trackingError) {
        if (trackingError?.code !== "ER_NO_SUCH_TABLE" && trackingError?.code !== "ER_BAD_FIELD_ERROR") throw trackingError;
      }
      const authoritative = {
        id: Number(row.id),
        orderId: Number(row.order_id),
        orderNumber: cleanText(row.order_number || row.orderNumber),
        awbNumber: cleanText(row.awb_number),
        bookingReference: cleanText(row.booking_reference),
        bookingStatus: cleanText(row.booking_status),
        providerStatus: cleanText(row.provider_status),
        rawStatus: trackedRawStatus || cleanText(shipment?.rawStatus || shipment?.providerRawStatus),
        shipmentType: cleanText(row.shipment_type),
      };
      if (request.shipmentId != null && Number(request.shipmentId) !== authoritative.id) {
        const error = new Error("Shipment identity does not match.");
        error.code = "CANCELLATION_SHIPMENT_MISMATCH";
        throw error;
      }
      if (request.orderId != null && Number(request.orderId) !== authoritative.orderId) {
        const error = new Error("Shipment order does not match.");
        error.code = "SHIPMENT_ORDER_MISMATCH";
        throw error;
      }
      if (!authoritative.awbNumber || isMockAwb(authoritative.awbNumber)) {
        const error = new Error("Stored non-mock AWB is required.");
        error.code = isMockAwb(authoritative.awbNumber) ? "MOCK_AWB_PROVIDER_CANCELLATION_REJECTED" : "AWB_MISSING";
        throw error;
      }
      if (shipment?.awbNumber && cleanText(shipment.awbNumber) !== authoritative.awbNumber) {
        const error = new Error("Stored AWB does not match.");
        error.code = "CANCELLATION_AWB_MISMATCH";
        throw error;
      }
      if (!authoritative.bookingReference) {
        const error = new Error("Original booking reference is required.");
        error.code = "CANCELLATION_BOOKING_REFERENCE_MISSING";
        throw error;
      }
      if (shipment?.bookingReference && cleanText(shipment.bookingReference) !== authoritative.bookingReference) {
        const error = new Error("Booking reference does not match.");
        error.code = "CANCELLATION_BOOKING_REFERENCE_MISMATCH";
        throw error;
      }
      const prerequisites = evaluateCancellationPrerequisites(authoritative, { confirm: true, orderId: request.orderId });
      if (!prerequisites.ok) {
        const error = new Error("Cancellation prerequisites failed.");
        error.code = prerequisites.code;
        throw error;
      }
      if (cleanText(authoritative.rawStatus).toLowerCase() !== "manifested") {
        const error = new Error("Pre-pickup evidence is missing.");
        error.code = "CANCELLATION_PREPICKUP_EVIDENCE_MISSING";
        throw error;
      }
      const attempts = await query(
        connection,
        `SELECT id, attempt_status FROM delhivery_booking_attempts WHERE shipment_id = ? FOR UPDATE`,
        [authoritative.id]
      );
      const unresolvedBooking = (attempts || []).some((attempt) => UNRESOLVED_BOOKING_ATTEMPTS.has(cleanText(attempt.attempt_status)) || cleanText(attempt.attempt_status) === "in_flight");
      if (unresolvedBooking || authoritative.bookingStatus === "booking_pending" || authoritative.bookingStatus === "reconciliation_required") {
        const error = new Error("An unresolved booking operation exists.");
        error.code = "CANCELLATION_BOOKING_UNRESOLVED";
        throw error;
      }
      const existing = await query(
        connection,
        `SELECT id, shipment_id, awb_number, booking_reference, owner_admin_id, operation_status
           FROM delhivery_cancellation_operations
          WHERE shipment_id = ? AND operation_status IN ('reserved', 'confirmed', 'reconciliation_required')
          FOR UPDATE`,
        [authoritative.id]
      );
      if (existing[0]) {
        const conflict = new Error("An active cancellation operation already exists.");
        conflict.code = Number(existing[0].owner_admin_id) === ownerAdminId
          && cleanText(existing[0].awb_number) === authoritative.awbNumber
          && cleanText(existing[0].booking_reference) === authoritative.bookingReference
          ? "CANCELLATION_OPERATION_EXISTS"
          : "CANCELLATION_RESERVATION_CONFLICT";
        conflict.existingOperation = publicOperation(existing[0], ownerAdminId);
        throw conflict;
      }
      // The shipment lock above serializes this check with pickup claiming.
      const pickupClaim = await findActiveShipmentPickupClaim((sql, params) => query(connection, sql, params), authoritative.id);
      if (pickupClaim) {
        const conflict = new Error(pickupConflictMessage(pickupClaim));
        conflict.code = CANCELLATION_PICKUP_CONFLICT_CODE;
        conflict.pickupClaim = pickupClaim;
        throw conflict;
      }
      let inserted;
      try {
        inserted = await query(
          connection,
          `INSERT INTO delhivery_cancellation_operations
            (shipment_id, awb_number, booking_reference, owner_admin_id, operation_status, provider_outcome, error_code)
           VALUES (?, ?, ?, ?, 'reserved', NULL, NULL)`,
          [authoritative.id, authoritative.awbNumber, authoritative.bookingReference, ownerAdminId]
        );
      } catch (insertError) {
        if (!isDuplicateKeyError(insertError)) throw insertError;
        const raced = await query(
          connection,
          `SELECT id, shipment_id, awb_number, booking_reference, owner_admin_id, operation_status
             FROM delhivery_cancellation_operations
            WHERE shipment_id = ? AND operation_status IN ('reserved', 'confirmed', 'reconciliation_required')
            LIMIT 1`,
          [authoritative.id]
        );
        const conflict = new Error("Cancellation reservation lost the uniqueness race.");
        conflict.code = raced[0] && Number(raced[0].owner_admin_id) === ownerAdminId
          ? "CANCELLATION_OPERATION_EXISTS"
          : "CANCELLATION_RESERVATION_CONFLICT";
        conflict.existingOperation = publicOperation(raced[0], ownerAdminId);
        throw conflict;
      }
      if (!inserted || Number(inserted.affectedRows) !== 1 || !Number(inserted.insertId)) {
        const error = new Error("Cancellation reservation did not affect exactly one row.");
        error.code = "CANCELLATION_RESERVATION_AFFECTED_ROWS";
        throw error;
      }
      return {
        ok: true,
        code: "CANCELLATION_RESERVED",
        operationId: Number(inserted.insertId),
        operationStatus: "reserved",
        shipmentId: authoritative.id,
        orderId: authoritative.orderId,
        awbNumber: authoritative.awbNumber,
        bookingReference: authoritative.bookingReference,
        ownerAdminId,
        reservationWritten: true,
        providerRequest: false,
        cancelled: false,
        durableDuplicateProtection: true,
        ...CANCELLATION_SIDE_EFFECTS,
      };
    });
    if (reserved?.cleanupFailed === true && reserved.ok === true) {
      return { ...reserved, cleanupFailed: true };
    }
    return reserved;
  } catch (error) {
    if (error?.code === "CANCELLATION_OPERATION_EXISTS" || error?.code === "CANCELLATION_RESERVATION_CONFLICT") {
      return {
        ok: false,
        code: error.code,
        existingOperation: error.existingOperation || null,
        reservationWritten: false,
        providerRequest: false,
        cancelled: false,
        durableDuplicateProtection: true,
        outcome: cleanText(error.existingOperation?.operationStatus) || "unavailable",
        ...CANCELLATION_SIDE_EFFECTS,
      };
    }
    if (error?.code && !error.persistenceIndeterminate && !error.commitAmbiguous && error.rollbackConfirmed !== false) {
      return {
        ok: false,
        code: error.code,
        ...(error.code === CANCELLATION_PICKUP_CONFLICT_CODE ? { message: error.message, pickupClaim: error.pickupClaim, retried: false } : {}),
        reservationWritten: false,
        providerRequest: false,
        cancelled: false,
        durableDuplicateProtection: false,
        ...CANCELLATION_SIDE_EFFECTS,
      };
    }
    return persistenceFailure(error, "CANCELLATION_RESERVATION_FAILED");
  }
}

export async function finalizeDurableCancellation(binding, nextStatus, request = {}, persistence) {
  const ownerAdminId = positiveAdminId(binding?.ownerAdminId);
  if (!ownerAdminId) return { ok: false, code: "CANCELLATION_OWNER_INVALID", providerRequest: false, ...CANCELLATION_SIDE_EFFECTS };
  if (!ACTIVE_CANCELLATION_STATUSES.has(cleanText(binding?.expectedStatus)) && cleanText(binding?.expectedStatus) !== "reserved") {
    return { ok: false, code: "CANCELLATION_PRIOR_STATE_INVALID", providerRequest: false, ...CANCELLATION_SIDE_EFFECTS };
  }
  if (!["confirmed", "rejected", "reconciliation_required"].includes(nextStatus)) {
    return { ok: false, code: "CANCELLATION_PRIOR_STATE_INVALID", providerRequest: false, ...CANCELLATION_SIDE_EFFECTS };
  }
  if (nextStatus === "confirmed" && request.syntheticTrustedResult?.source !== "fake-only") {
    return {
      ok: false,
      code: "CANCELLATION_RESPONSE_CONTRACT_UNVERIFIED",
      confirmed: false,
      cancelled: false,
      providerRequest: false,
      ...CANCELLATION_SIDE_EFFECTS,
    };
  }
  if (nextStatus === "rejected" && request.syntheticTrustedResult?.definitiveRejection !== true) {
    return {
      ok: false,
      code: "CANCELLATION_REJECTION_UNVERIFIED",
      providerRequest: false,
      durableDuplicateProtection: true,
      ...CANCELLATION_SIDE_EFFECTS,
    };
  }
  try {
    return await withCancellationTransaction(persistence, async (connection) => {
      const rows = await query(
        connection,
        `SELECT id, shipment_id, awb_number, booking_reference, owner_admin_id, operation_status
           FROM delhivery_cancellation_operations WHERE id = ? FOR UPDATE`,
        [Number(binding.operationId)]
      );
      const row = rows[0];
      if (!operationMatchesBinding(row, { ...binding, ownerAdminId }, cleanText(binding.expectedStatus))) {
        const code = !row
          ? "CANCELLATION_OPERATION_MISSING"
          : Number(row.owner_admin_id) !== ownerAdminId
            ? "CANCELLATION_OWNER_MISMATCH"
            : Number(row.shipment_id) !== Number(binding.shipmentId)
              ? "CANCELLATION_SHIPMENT_MISMATCH"
              : cleanText(row.awb_number) !== cleanText(binding.awb)
                ? "CANCELLATION_AWB_MISMATCH"
                : cleanText(row.booking_reference) !== cleanText(binding.bookingReference)
                  ? "CANCELLATION_BOOKING_REFERENCE_MISMATCH"
                  : "CANCELLATION_PRIOR_STATE_INVALID";
        const error = new Error("Cancellation finalization binding failed.");
        error.code = code;
        throw error;
      }
      const updated = await query(
        connection,
        `UPDATE delhivery_cancellation_operations
            SET operation_status = ?, provider_outcome = ?, error_code = ?, resolved_at = CURRENT_TIMESTAMP
          WHERE id = ? AND shipment_id = ? AND awb_number = ? AND booking_reference = ? AND owner_admin_id = ? AND operation_status = ?`,
        [
          nextStatus,
          cleanText(request.providerOutcome) || nextStatus,
          cleanText(request.errorCode) || null,
          Number(binding.operationId),
          Number(binding.shipmentId),
          cleanText(binding.awb),
          cleanText(binding.bookingReference),
          ownerAdminId,
          cleanText(binding.expectedStatus),
        ]
      );
      if (!updated || Number(updated.affectedRows) !== 1) {
        const error = new Error("Cancellation finalization did not affect exactly one row.");
        error.code = "CANCELLATION_FINALIZATION_AFFECTED_ROWS";
        throw error;
      }
      return {
        ok: nextStatus !== "reconciliation_required",
        code: nextStatus === "confirmed"
          ? "CANCELLATION_SYNTHETIC_CONFIRMED"
          : nextStatus === "rejected"
            ? "CANCELLATION_SYNTHETIC_REJECTED"
            : "CANCELLATION_RECONCILIATION_REQUIRED",
        operationId: Number(binding.operationId),
        operationStatus: nextStatus,
        confirmed: nextStatus === "confirmed",
        cancelled: false,
        providerRequest: false,
        retried: false,
        durableDuplicateProtection: nextStatus !== "rejected",
        activeKeyRetained: nextStatus !== "rejected",
        awbNumber: cleanText(binding.awb),
        bookingReference: cleanText(binding.bookingReference),
        ...CANCELLATION_SIDE_EFFECTS,
      };
    });
  } catch (error) {
    if (error?.persistenceIndeterminate || error?.commitAmbiguous || error?.rollbackFailed) {
      return persistenceFailure(error, "CANCELLATION_FINALIZATION_FAILED");
    }
    if (error?.code) {
      return { ok: false, code: error.code, providerRequest: false, cancelled: false, retried: false, durableDuplicateProtection: true, ...CANCELLATION_SIDE_EFFECTS };
    }
    return persistenceFailure(error, "CANCELLATION_FINALIZATION_FAILED");
  }
}

export async function inspectCancellationRecovery(persistence, filter = {}) {
  if (!persistence || typeof persistence.read !== "function") {
    return { ok: false, code: "CANCELLATION_PERSISTENCE_REQUIRED", autoRelease: false, autoResend: false, providerRequest: false };
  }
  const shipmentId = Number(filter.shipmentId || 0);
  const rows = await persistence.read(
    `SELECT id, shipment_id, awb_number, booking_reference, owner_admin_id, operation_status, created_at
       FROM delhivery_cancellation_operations
      WHERE (? = 0 OR shipment_id = ?)
        AND operation_status IN ('reserved', 'confirmed', 'reconciliation_required')`,
    [shipmentId, shipmentId]
  );
  return {
    ok: true,
    readOnly: true,
    autoRelease: false,
    autoResend: false,
    ageBasedRelease: false,
    operations: (rows || []).map((row) => ({
      operationId: Number(row.id),
      shipmentId: Number(row.shipment_id),
      operationStatus: cleanText(row.operation_status),
      dispatchAssumedAbsent: false,
      protected: ACTIVE_CANCELLATION_STATUSES.has(cleanText(row.operation_status)),
    })),
    providerRequest: false,
    ...CANCELLATION_SIDE_EFFECTS,
  };
}

export async function reconcileReservedCancellationAfterRestart(binding, persistence) {
  return finalizeDurableCancellation(
    { ...binding, expectedStatus: "reserved" },
    "reconciliation_required",
    { providerOutcome: "restart_unknown", errorCode: "CANCELLATION_RESTART_UNRESOLVED" },
    persistence
  );
}

export function interpretCancellationResponse(status, body, awb) {
  const expectedAwb = cleanText(awb);
  const waybill = cleanText(body?.waybill);
  const remark = cleanText(body?.remark).toLowerCase();
  const acknowledged = Number(status) === 200
    && body && typeof body === "object" && !Array.isArray(body)
    && body.status === true
    && remark.includes("cancelled")
    && Boolean(waybill)
    && (!expectedAwb || waybill === expectedAwb);
  if (acknowledged) {
    return {
      ok: true,
      acknowledged: true,
      confirmed: false,
      cancelled: false,
      terminalTracking: false,
      code: "CANCELLATION_ACKNOWLEDGED",
      outcome: "acknowledged",
      responseContractVerified: false,
      refundsPayment: false,
      restoresStock: false,
      duplicateBlocked: true,
    };
  }
  return {
    ok: false,
    acknowledged: false,
    confirmed: false,
    cancelled: false,
    terminalTracking: false,
    code: "CANCELLATION_OUTCOME_UNCONFIRMED",
    outcome: "reconciliation_required",
    responseContractVerified: false,
    refundsPayment: false,
    restoresStock: false,
  };
}

async function dispatchInjectedCancellation(shipment, prerequisites, request) {
  if (typeof request.fetchImpl !== "function" || request.fetchImpl === globalThis.fetch) {
    return cancellationClosed(shipment, prerequisites, "TRANSPORT_INVALID");
  }
  let calls = 0;
  try {
    const response = await delhiveryRequest({
      env: request.env,
      path: CANCELLATION_PATH,
      method: "POST",
      body: { waybill: prerequisites.awb, cancellation: "true" },
      retry: false,
      fetchImpl: async (url, init = {}) => {
        calls += 1;
        const target = new URL(String(url));
        if (target.origin !== DELHIVERY_PRODUCTION_ORIGIN && target.origin !== DELHIVERY_STAGING_ORIGIN) {
          const error = new Error("Delhivery cancellation destination is not approved.");
          error.code = "DELHIVERY_HOST_INVALID";
          throw error;
        }
        return request.fetchImpl(url, { ...init, method: "POST", redirect: "error" });
      },
    });
    const interpreted = interpretCancellationResponse(response.status, response.body, prerequisites.awb);
    return {
      ...cancellationClosed(shipment, prerequisites, interpreted.code),
      ok: interpreted.acknowledged === true,
      providerRequest: calls === 1,
      requestCount: calls,
      outcome: interpreted.outcome,
      acknowledged: interpreted.acknowledged === true,
      cancelled: false,
      confirmed: false,
      terminalTracking: false,
      httpStatus: response.status,
      responseBody: response.body,
      refundsPayment: false,
      restoresStock: false,
    };
  } catch (error) {
    return {
      ...cancellationClosed(shipment, prerequisites, cleanText(error?.code) === "DELHIVERY_TIMEOUT" ? "CANCELLATION_OUTCOME_UNRESOLVED" : "CANCELLATION_OUTCOME_UNCONFIRMED"),
      providerRequest: calls > 0,
      requestCount: calls,
      outcome: "reconciliation_required",
    };
  }
}

export async function requestProviderCancellation(shipment, request = {}) {
  const prerequisites = evaluateCancellationPrerequisites(shipment, request);
  if (!prerequisites.ok) {
    return { ...prerequisites, providerRequest: false, cancelled: false, retried: false, outcome: "unavailable", durableDuplicateProtection: false, reservationWritten: false, credentialResolved: false };
  }
  if (prerequisites.mock) {
    return cancellationClosed(shipment, prerequisites, "MOCK_AWB_PROVIDER_CANCELLATION_REJECTED");
  }
  if (shipment.cancellationInFlight === true) {
    return cancellationClosed(shipment, prerequisites, "CANCELLATION_DUPLICATE");
  }
  if (!isCancellationExecutionEnabled(request.env) && request.injectedTestExecution !== true) {
    return cancellationClosed(shipment, prerequisites, "CANCELLATION_EXECUTION_DISABLED");
  }
  if (request.persistence) {
    return runDurableProviderCancellation(shipment, request);
  }
  return dispatchInjectedCancellation(shipment, prerequisites, request);
}

export async function runDurableProviderCancellation(shipment, request = {}) {
  const prerequisites = evaluateCancellationPrerequisites(shipment, request);
  if (!prerequisites.ok) {
    return { ...prerequisites, providerRequest: false, cancelled: false, retried: false, outcome: "unavailable", reservationWritten: false, credentialResolved: false, ...CANCELLATION_SIDE_EFFECTS };
  }
  if (!isCancellationExecutionEnabled(request.env) && request.injectedTestExecution !== true) {
    return cancellationClosed(shipment, prerequisites, "CANCELLATION_EXECUTION_DISABLED");
  }
  if (prerequisites.mock) {
    return cancellationClosed(shipment, prerequisites, "MOCK_AWB_PROVIDER_CANCELLATION_REJECTED");
  }
  const reservation = await reserveDurableCancellation(shipment, request, request.persistence);
  if (!reservation.ok) {
    return {
      ...reservation,
      awbNumber: prerequisites.awb,
      bookingReference: cleanText(shipment.bookingReference),
      credentialResolved: false,
      requestContractVerified: true,
      responseContractVerified: false,
      executionEnabled: isCancellationExecutionEnabled(request.env),
    };
  }
  if (reservation.cleanupFailed === true && reservation.commitConfirmed !== true && reservation.ok !== true) {
    return {
      ...reservation,
      code: "CANCELLATION_PERSISTENCE_INDETERMINATE",
      providerRequest: false,
      credentialResolved: false,
    };
  }
  const dispatched = await dispatchInjectedCancellation(shipment, prerequisites, request);
  const classification = classifyCancellationFinalization({
    ...request,
    transportCode: dispatched.code,
  });
  const ambiguous = dispatched.outcome === "reconciliation_required" && classification.operationStatus === "reconciliation_required";
  const nextStatus = ambiguous && classification.operationStatus !== "confirmed" && classification.operationStatus !== "rejected"
    ? "reconciliation_required"
    : classification.operationStatus;
  const binding = {
    operationId: reservation.operationId,
    shipmentId: reservation.shipmentId,
    awb: reservation.awbNumber,
    bookingReference: reservation.bookingReference,
    ownerAdminId: reservation.ownerAdminId,
    expectedStatus: "reserved",
  };
  const finalized = await finalizeDurableCancellation(binding, nextStatus, {
    ...request,
    providerOutcome: nextStatus,
    errorCode: dispatched.code,
  }, request.persistence);
  if (finalized.persistenceIndeterminate) {
    return {
      ...finalized,
      operationId: reservation.operationId,
      operationStatus: "reserved",
      providerRequest: dispatched.providerRequest === true,
      requestCount: dispatched.requestCount || 0,
      credentialResolved: dispatched.providerRequest === true,
      reservationWritten: true,
      durableDuplicateProtection: true,
      retried: false,
      cancelled: false,
      confirmed: false,
    };
  }
  return {
    ...finalized,
    providerRequest: dispatched.providerRequest === true,
    requestCount: dispatched.requestCount || 0,
    credentialResolved: dispatched.providerRequest === true,
    reservationWritten: true,
    httpStatus: dispatched.httpStatus,
    retried: false,
    cancelled: false,
    confirmed: finalized.confirmed === true && request.syntheticTrustedResult?.source === "fake-only",
    requestContractVerified: true,
    responseContractVerified: false,
    executionEnabled: isCancellationExecutionEnabled(request.env),
    awbNumber: reservation.awbNumber,
    bookingReference: reservation.bookingReference,
  };
}
