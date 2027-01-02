/**
 * Pure Delhivery admin UI helpers.
 * Read-only presentation mapping. Does not call providers or mutate gates.
 */

export const EMPTY_PACKING_FORM = Object.freeze({
  packedWeightGrams: "",
  lengthCm: "",
  widthCm: "",
  heightCm: "",
});

export function formatCapabilityStatus(value) {
  if (value === true) return "Enabled";
  if (value === false) return "Disabled";
  return "Not verified";
}

/** Format timestamps for admin display in Asia/Kolkata (IST). */
export function formatIstTimestamp(value) {
  if (value == null || value === "") return "";
  const raw = String(value).trim();
  const date = new Date(raw.includes("T") || /Z|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : raw.replace(" ", "T") + "+05:30");
  if (Number.isNaN(date.getTime())) return raw;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date) + " IST";
}

/** Merge sparse booking response into prior eligibility preview without losing order identity. */
export function mergeBookedPreview(previous = null, booked = null) {
  const prior = previous && typeof previous === "object" ? previous : {};
  const next = booked && typeof booked === "object" ? booked : {};
  return {
    ...prior,
    ...next,
    orderNumber: next.orderNumber || prior.orderNumber || "",
    customerName: next.customerName || prior.customerName || "",
    address: next.address || prior.address || "",
    paymentMethod: next.paymentMethod || prior.paymentMethod || next.paymentMode || prior.paymentMode || "",
    estimatedCourierCost: next.estimatedCourierCost ?? next.estimatedCourierCharge ?? prior.estimatedCourierCost ?? prior.estimatedCourierCharge ?? null,
    shipmentId: next.shipmentId || next.id || prior.shipmentId || null,
    id: next.id || next.shipmentId || prior.id || null,
  };
}

export function describeTrackingCapabilities(status = null) {
  const gates = status?.releaseCandidateGates || {};
  const manual = status?.trackingExecutionEnabled ?? gates.trackingExecutionEnabled;
  const scheduler = gates.trackingSchedulerEnabled;
  const persist = gates.trackingPersistEnabled;
  const orderSync = gates.orderStatusSyncEnabled;
  return {
    manualTrackingExecution: formatCapabilityStatus(manual),
    automaticTrackingScheduler: formatCapabilityStatus(scheduler),
    trackingPersistence: formatCapabilityStatus(persist),
    automaticOrderStatusSync: formatCapabilityStatus(orderSync),
    labelExecution: formatCapabilityStatus(status?.labelExecutionEnabled ?? gates.labelExecutionEnabled),
    pickupExecution: formatCapabilityStatus(status?.pickupExecutionEnabled ?? gates.pickupExecutionEnabled),
    pickupRuntime: formatCapabilityStatus(status?.pickupRuntimeEnabled === true),
    pickupKillSwitch: status?.pickupGateClosed === true ? "Closed" : "Clear",
    automaticPickup: formatCapabilityStatus(status?.automaticPickupEnabled === true),
    pickupReconciliationWrite: formatCapabilityStatus(status?.pickupReconciliationWriteEnabled === true),
    cancellationExecution: formatCapabilityStatus(status?.cancellationExecutionEnabled ?? gates.cancellationExecutionEnabled),
    cancellationRuntime: formatCapabilityStatus(status?.cancellationRuntimeEnabled === true),
    cancellationKillSwitch: status?.cancellationGateClosed === true ? "Closed" : "Clear",
    ndrExecution: formatCapabilityStatus(status?.ndrExecutionEnabled === true),
    ndrRuntime: formatCapabilityStatus(status?.ndrRuntimeEnabled === true),
    ndrKillSwitch: status?.ndrGateClosed === true ? "Closed" : "Clear",
    reverseExecution: formatCapabilityStatus(status?.reverseExecutionEnabled === true),
    reverseRuntime: formatCapabilityStatus(status?.reverseRuntimeEnabled === true),
    reverseKillSwitch: status?.reverseGateClosed === true ? "Closed" : "Clear",
  };
}

/** F80 — Present cancellation / NDR / RTO / reverse / inspection rows with gate reasons. */
export function describeReturnsLifecycleSection(section = {}, status = null) {
  const gates = status?.returnsLifecycleGates || {};
  const id = String(section.id || "");
  const liveMap = {
    cancellation: status?.cancellationExecutionEnabled === true || gates.cancellationExecutionEnabled === true,
    ndr: status?.ndrExecutionEnabled === true || gates.ndrExecutionEnabled === true,
    reverse: status?.reverseExecutionEnabled === true || gates.reverseExecutionEnabled === true,
    rto: false,
    returns: false,
    inspection: false,
    refund: status?.refundExecutionEnabled === true || gates.refundExecutionEnabled === true,
    stock: status?.stockExecutionEnabled === true || gates.stockExecutionEnabled === true,
  };
  const liveEnabled = liveMap[id] === true;
  return {
    id,
    title: section.title || id,
    liveEnabled,
    mode: liveEnabled ? "live" : "preview_only",
    disabledReason: liveEnabled
      ? ""
      : (section.disabledReason || "Live execution is disabled. Preview and mock operations only."),
  };
}

export function evaluateReverseBookingUi({
  reverseExecutionEnabled = false,
  confirm = false,
  reason = "",
  returnRequestId = "",
  items = [],
} = {}) {
  if (reverseExecutionEnabled !== true) {
    return { disabled: true, code: "REVERSE_EXECUTION_DISABLED", reason: "Reverse booking execution is closed." };
  }
  if (!String(returnRequestId || "").trim()) {
    return { disabled: true, code: "RETURN_REQUEST_REQUIRED", reason: "An approved return request id is required." };
  }
  if (!Array.isArray(items) || items.length < 1) {
    return { disabled: true, code: "RETURN_ITEMS_REQUIRED", reason: "Select at least one returned product." };
  }
  if (confirm !== true) {
    return { disabled: true, code: "REVERSE_CONFIRMATION_REQUIRED", reason: "Confirm the reverse pickup before booking." };
  }
  if (!String(reason || "").trim()) {
    return { disabled: true, code: "REVERSE_REASON_REQUIRED", reason: "A reverse booking reason is required." };
  }
  return { disabled: false, code: "", reason: "" };
}

export function describeRtoPhaseLabel(phase = "") {
  const value = String(phase || "").trim().toLowerCase();
  if (value === "rto_initiated") return "RTO initiated";
  if (value === "rto_in_transit") return "RTO in transit";
  if (value === "rto_delivered" || value === "rto_delivered_to_origin") return "RTO delivered to origin (not customer delivery)";
  if (value === "not_rto") return "Not RTO";
  return value || "Unknown";
}

/**
 * F79 — Present pickup reconciliation row for admin UI (IST schedule, evidence, next actions).
 */
export function describePickupReconciliationRow(row = {}) {
  const status = String(row.requestStatus || "").trim() || "unknown";
  const actions = row.actions || {};
  const attempts = Array.isArray(row.attempts) ? row.attempts : [];
  return {
    id: row.id,
    requestReference: row.requestReference || "",
    status,
    statusLabel: status === "reconciliation_required"
      ? "Reconciliation required"
      : status === "requested"
        ? "Provider pickup recorded"
        : status === "resolved_absent"
          ? "Confirmed absent (claim released)"
          : status,
    manifestReference: row.manifestReference || "",
    providerReference: row.providerReference || "",
    packageCount: row.expectedPackageCount ?? "",
    scheduleIst: [row.pickupDate, row.pickupTime].filter(Boolean).join(" ") || "",
    timezone: row.timezone || "Asia/Kolkata",
    awbs: (Array.isArray(row.shipments) ? row.shipments : []).map((s) => s.awbNumber).filter(Boolean),
    orderNumbers: (Array.isArray(row.shipments) ? row.shipments : []).map((s) => s.orderNumber).filter(Boolean),
    evidence: {
      outcome: row.reconciliationOutcome || "",
      type: row.reconciliationEvidenceType || "",
      ref: row.reconciliationEvidenceRef || "",
      reason: row.reconciliationReason || "",
      by: row.reconciledBy || "",
      at: row.reconciledAt || "",
    },
    attemptSummary: attempts.map((a) => `${a.attemptStatus || ""}${a.errorCode ? ` (${a.errorCode})` : ""}`).join(" · ") || "none",
    nextActions: Array.isArray(actions.nextActions) ? actions.nextActions : [],
    canPersist: actions.canPersistReconciliation === true,
    portalWorkflowRequired: actions.portalWorkflowRequired !== false,
    retryAllowed: false,
  };
}

export function evaluatePickupReconciliationUi({
  pending = false,
  pickupReconciliationWriteEnabled = false,
  requestStatus = "",
  outcome = "",
  evidenceType = "",
  evidenceRef = "",
  reason = "",
  protectedHold = false,
  authorizedReconciliationTarget = true,
} = {}) {
  const blocked = (code, message) => ({ disabled: true, code, reason: message });
  if (pending) return blocked("PENDING", "A reconciliation action is already in progress.");
  if (protectedHold === true) {
    return blocked("PICKUP_HISTORICAL_HOLD", "Order 108 and pickup request 1 are on owner HOLD; reconciliation may be viewed only.");
  }
  if (authorizedReconciliationTarget === false) {
    return blocked(
      "PICKUP_RECONCILIATION_NOT_AUTHORIZED",
      "Production pickup reconciliation is authorized only for failed claim PU-1798875745887-1.",
    );
  }
  if (String(requestStatus || "").trim() !== "reconciliation_required") {
    return blocked("PICKUP_NOT_AWAITING_RECONCILIATION", "Only reconciliation_required pickup requests can be reconciled.");
  }
  if (!String(outcome || "").trim()) return blocked("OUTCOME_REQUIRED", "Select a reconciliation outcome.");
  if (!String(evidenceType || "").trim()) return blocked("EVIDENCE_TYPE_REQUIRED", "Select an evidence type.");
  if (!String(reason || "").trim() || String(reason).trim().length < 8) {
    return blocked("RECONCILIATION_REASON_REQUIRED", "Enter a reconciliation reason (at least 8 characters).");
  }
  if (outcome === "provider_confirmed_exists" && !String(evidenceRef || "").trim()) {
    return blocked("PROVIDER_REFERENCE_REQUIRED", "Provider pickup_id / portal pickup id is required when confirming existence.");
  }
  if (outcome === "provider_confirmed_absent") {
    const type = String(evidenceType || "").trim();
    if (type !== "portal_screen_ref" && type !== "portal_support_ticket") {
      return blocked(
        "ABSENCE_EVIDENCE_TYPE_REQUIRED",
        "Confirming absence requires a portal screen or support ticket reference — not attestation alone.",
      );
    }
    if (!String(evidenceRef || "").trim() || String(evidenceRef).trim().length < 8) {
      return blocked(
        "ABSENCE_EVIDENCE_NOT_AUTHORITATIVE",
        "Absence evidence must be an authoritative, request-specific portal screen or ticket reference.",
      );
    }
  }
  if (pickupReconciliationWriteEnabled !== true) {
    return blocked(
      "PICKUP_RECONCILIATION_WRITE_DISABLED",
      "Reconciliation persistence is disabled. Preview only — use Delhivery One portal evidence; do not duplicate pickup.",
    );
  }
  return {
    disabled: false,
    code: "",
    reason: "Server will re-check evidence, concurrency, and write gate on submit.",
  };
}

export function emptyPackingForm() {
  return { ...EMPTY_PACKING_FORM };
}

export function mapPackingResponseToForm(response = null) {
  const packing = response?.packing;
  if (!packing || typeof packing !== "object") {
    return {
      form: emptyPackingForm(),
      hasSavedPacking: false,
      statusLabel: "No saved packing",
      orderId: response?.orderId ?? null,
      orderNumber: response?.orderNumber ?? null,
      packingFrozen: response?.packingFrozen === true,
      packingLockMessage: response?.packingLockMessage || "",
    };
  }
  return {
    form: {
      packedWeightGrams: packing.packedWeightGrams == null || packing.packedWeightGrams === ""
        ? ""
        : String(packing.packedWeightGrams),
      lengthCm: packing.lengthCm == null || packing.lengthCm === "" ? "" : String(packing.lengthCm),
      widthCm: packing.widthCm == null || packing.widthCm === "" ? "" : String(packing.widthCm),
      heightCm: packing.heightCm == null || packing.heightCm === "" ? "" : String(packing.heightCm),
    },
    hasSavedPacking: true,
    statusLabel: response?.packingFrozen === true ? "Saved packing (read-only after booking)" : "Saved packing loaded",
    orderId: response?.orderId ?? null,
    orderNumber: response?.orderNumber ?? null,
    packingFrozen: response?.packingFrozen === true,
    packingLockMessage: response?.packingLockMessage || "",
  };
}

export function packingFormsEqual(a = {}, b = {}) {
  return String(a.packedWeightGrams || "") === String(b.packedWeightGrams || "")
    && String(a.lengthCm || "") === String(b.lengthCm || "")
    && String(a.widthCm || "") === String(b.widthCm || "")
    && String(a.heightCm || "") === String(b.heightCm || "");
}

export function describeAwbDisplay({ awbNumber, bookingStatus, verified = true } = {}) {
  if (verified !== true) return "Unknown";
  const awb = String(awbNumber || "").trim();
  if (awb) return awb;
  const status = String(bookingStatus || "").trim().toLowerCase();
  if (!status || status === "not booked" || status === "packing_saved" || status === "booking_pending") {
    return "Not generated";
  }
  return "Not generated";
}

/**
 * Controlled booking permission vs final execution authorization.
 *
 * - Shipping eligibility comes from preview.eligible (separate helper).
 * - Controlled permission comes from authoritative status gates + order identity.
 * - Final execution authorization is server-side at booking time.
 *
 * Preview intentionally returns bookingAuthorized:false. That alone must NOT be
 * treated as controlled-order denial. Only preview.bookingAuthorized === true
 * may mark executionAuthorized.
 */
export function describeBookingAuthorization({
  status = null,
  orderNumber = "",
  preview = null,
} = {}) {
  const blocked = Array.isArray(status?.blockedBookingOrderNumbers)
    ? status.blockedBookingOrderNumbers.map(String)
    : [];
  const orderText = String(orderNumber || "").trim();
  const denied = ({
    label = "Not authorized",
    reason = "",
    blocked: isBlocked = false,
  } = {}) => ({
    label,
    reason,
    authorized: false,
    permitted: false,
    blocked: isBlocked === true,
    executionAuthorized: false,
  });
  const permitted = (reason) => ({
    label: "Permitted for controlled booking",
    reason: reason || "Final shipment authorization is checked by the server when booking is requested.",
    authorized: false,
    permitted: true,
    blocked: false,
    executionAuthorized: false,
  });

  if (orderText && blocked.includes(orderText)) {
    return denied({
      reason: "Order 106 booking is temporarily blocked until genuine packing is verified.",
      blocked: true,
    });
  }

  // Explicit execution grant only (preview never sends this today; keep fail-closed otherwise).
  if (preview && preview.bookingAuthorized === true) {
    return {
      label: "Authorized",
      reason: "",
      authorized: true,
      permitted: true,
      blocked: false,
      executionAuthorized: true,
    };
  }

  // preview.bookingAuthorized === false is intentional for read-only review.
  // Continue with status-gate controlled permission below.

  if (status == null || typeof status !== "object") {
    return denied({
      label: "Not verified",
      reason: "Booking authorization has not been verified.",
    });
  }

  // productionBookingPathOpen = any controlled path (single-order or all-eligible) is open.
  // productionBookingClosed = legacy hard-closure (live + pilot both off). Distinct fields.
  const pathOpen = status.productionBookingPathOpen === true;
  const allEligible = status.allEligibleOrdersBookingEnabled === true;
  const single = status.singleOrderBookingEnabled === true;
  if (!pathOpen) {
    return denied({
      reason: "Controlled production booking is currently closed.",
    });
  }
  if (allEligible) {
    if (!orderText) {
      return denied({
        reason: "An order number is required for booking authorization.",
      });
    }
    return permitted();
  }
  if (single) {
    const authorizedNumber = String(status.authorizedBookingOrderNumber || "");
    if (orderText && authorizedNumber && orderText === authorizedNumber) {
      return permitted();
    }
    return denied({
      reason: `Real booking is restricted to order number ${authorizedNumber || "108"}.`,
    });
  }
  return denied({
    reason: "Controlled production booking is currently closed.",
  });
}

export function describeShippingEligibility(preview = null) {
  if (!preview || preview.eligible == null) {
    return { label: "Not verified", eligible: null };
  }
  return {
    label: preview.eligible ? "Eligible" : "Not eligible",
    eligible: preview.eligible === true,
  };
}

export function describeBookingStatus(preview = null, shipment = null) {
  const status = String(preview?.bookingStatus || shipment?.bookingStatus || "").trim();
  if (!status) return "Not booked";
  if (status === "packing_saved") return "Not booked";
  if (status === "reconciliation_required") return "Reconciliation required";
  if (status === "booked") return "Booked";
  if (status === "booking_pending") return "Booking pending";
  return status;
}

/**
 * Fail-closed Book Shipment enablement with an exact blocking reason.
 * Controlled permission (gates) is required but not sufficient.
 * Preview bookingAuthorized:false alone must not disable a permitted order.
 */
export function evaluateBookShipmentUi({
  productionClosed = true,
  previewOrderAuthorized = false,
  pending = false,
  authorization = null,
  preview = null,
  selectedOrderNumber = "",
  shippingMode = "",
  hasSavedPacking = false,
} = {}) {
  const blocked = (code, reason) => ({ disabled: true, code, reason });

  if (pending) {
    return blocked("PENDING", "A booking or related action is already in progress. Repeated submission is blocked.");
  }
  if (productionClosed) {
    return blocked("PRODUCTION_CLOSED", "Controlled production booking is currently closed.");
  }
  if (!previewOrderAuthorized) {
    return blocked("ORDER_NOT_PERMITTED", "This order is not permitted by the current controlled booking gates.");
  }
  if (authorization == null || typeof authorization !== "object") {
    return blocked("STATUS_UNAVAILABLE", "Booking status is missing or invalid. Refresh status before booking.");
  }
  if (authorization.blocked === true) {
    return blocked(
      "ORDER_106_BLOCKED",
      authorization.reason || "Order 106 booking is temporarily blocked until genuine packing is verified.",
    );
  }
  if (authorization.label === "Not verified" && authorization.permitted !== true) {
    return blocked("NOT_VERIFIED", authorization.reason || "Booking authorization has not been verified.");
  }
  if (authorization.label === "Not authorized" && authorization.permitted !== true) {
    return blocked("NOT_AUTHORIZED", authorization.reason || "Shipment booking is not authorized for this order.");
  }

  const controlledOk = authorization.permitted === true
    || authorization.executionAuthorized === true
    || authorization.authorized === true
    || authorization.label === "Authorized"
    || authorization.label === "Permitted for controlled booking";
  if (!controlledOk) {
    return blocked("CONTROLLED_PERMISSION_DENIED", authorization.reason || "Controlled booking permission is not available.");
  }

  if (!preview || typeof preview !== "object") {
    return blocked("PREVIEW_REQUIRED", "Run Preview eligibility for this order before booking.");
  }
  if (preview.eligible !== true) {
    return blocked("NOT_ELIGIBLE", "Shipping eligibility is false or unverified. Booking stays disabled.");
  }

  const selected = String(selectedOrderNumber || "").trim();
  const previewOrder = String(preview.orderNumber || "").trim();
  if (!selected) {
    return blocked("ORDER_REQUIRED", "Enter the order number before booking.");
  }
  if (!previewOrder || selected !== previewOrder) {
    return blocked("PREVIEW_IDENTITY_MISMATCH", "Selected order does not match the current eligibility preview. Re-run Preview eligibility.");
  }

  const mode = String(shippingMode || "").trim().toLowerCase();
  if (mode !== "surface" && mode !== "express") {
    return blocked("MODE_REQUIRED", "Select Surface or Express before booking.");
  }

  const weight = preview.parcel?.weightGrams ?? preview.actualPackedWeightGrams ?? preview.packedWeightGrams;
  const packingPresent = hasSavedPacking === true
    || (weight != null && weight !== "" && Number(weight) > 0);
  if (!packingPresent) {
    return blocked("PACKING_REQUIRED", "Saved packed weight and dimensions are required before booking.");
  }

  const awb = String(preview.awbNumber || "").trim();
  if (awb) {
    return blocked("EXISTING_AWB", "An existing AWB is present. Duplicate booking is blocked.");
  }
  const bookingStatus = String(preview.bookingStatus || "").trim().toLowerCase();
  if (bookingStatus === "booked"
    || bookingStatus === "reconciliation_required"
    || bookingStatus === "booking_pending"
    || bookingStatus === "in_flight") {
    return blocked("ACTIVE_BOOKING", "An existing or unresolved booking attempt blocks a new booking.");
  }

  // Preview never grants execution by itself; server re-checks on POST /bookings.
  if (preview.bookingAuthorized === true && authorization.executionAuthorized !== true) {
    return blocked("PREVIEW_EXECUTION_MISMATCH", "Preview execution authorization is inconsistent. Refresh and retry.");
  }

  return {
    disabled: false,
    code: "",
    reason: "Final shipment authorization is checked by the server when booking is requested.",
  };
}

export function isBookShipmentUiDisabled(input = {}) {
  return evaluateBookShipmentUi(input).disabled === true;
}

/** Normalize HH:MM or HH:MM:SS to Delhivery contract HH:MM:SS. Empty when invalid. */
export function normalizePickupTime(value) {
  const raw = String(value ?? "").trim();
  if (/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(raw)) return raw;
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw)) return `${raw}:00`;
  return "";
}

/** Preview and submit send identifiers only. The server loads shipment facts itself. */
export function buildPickupRequestPayload({ pickup = {}, selectedShipments = [] } = {}) {
  const shipments = Array.isArray(selectedShipments) ? selectedShipments.filter(Boolean) : [];
  return {
    pickupLocation: shipments[0]?.pickupLocation || "",
    pickupDate: String(pickup.pickupDate || "").trim(),
    pickupTime: normalizePickupTime(pickup.pickupTime) || String(pickup.pickupTime || "").trim(),
    manifestReference: String(pickup.manifestReference || "").trim(),
    shipmentIds: shipments.map((item) => item.id),
  };
}

/**
 * Submit Pickup UI gate. Preview never grants execution.
 * Server re-checks authorized scope, facility, duplicates, and kill-switch on POST.
 */
export function evaluateSubmitPickupUi({
  pending = false,
  pickupExecutionEnabled = false,
  pickupFacilityMatched = null,
  pickupDate = "",
  pickupTime = "",
  manifestReference = "",
  selectedShipments = [],
} = {}) {
  const blocked = (code, reason) => ({
    disabled: true,
    code,
    reason,
    normalizedPickupTime: normalizePickupTime(pickupTime),
  });

  if (pending) {
    return blocked("PENDING", "A pickup or related action is already in progress. Repeated submission is blocked.");
  }
  if (pickupExecutionEnabled !== true) {
    return blocked(
      "PICKUP_EXECUTION_DISABLED",
      "Pickup execution is disabled (runtime OFF, source gate closed, or emergency kill-switch active).",
    );
  }
  if (pickupFacilityMatched !== true) {
    return blocked(
      "PICKUP_FACILITY_UNVERIFIED",
      pickupFacilityMatched === false
        ? "Registered pickup facility does not match. Pickup submission stays blocked."
        : "Registered pickup facility has not been verified. Refresh status before submitting pickup.",
    );
  }

  const date = String(pickupDate || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return blocked("PICKUP_DATE_REQUIRED", "Enter the authorized pickup date (YYYY-MM-DD) before submitting.");
  }
  const normalizedPickupTime = normalizePickupTime(pickupTime);
  if (!normalizedPickupTime) {
    return blocked("PICKUP_TIME_REQUIRED", "Enter the authorized pickup time as HH:MM or HH:MM:SS.");
  }
  if (!String(manifestReference || "").trim()) {
    return blocked("MANIFEST_REQUIRED", "Enter the saved internal manifest reference before submitting pickup.");
  }

  const shipments = Array.isArray(selectedShipments) ? selectedShipments.filter(Boolean) : [];
  if (shipments.length < 1) {
    return blocked(
      "SHIPMENT_SELECTION_REQUIRED",
      "Select one or more booked shipments with persisted real AWBs before submitting pickup.",
    );
  }

  const pickupLocations = new Set();
  for (const shipment of shipments) {
    const hold = describeHistoricalHold(shipment);
    if (hold.held) {
      return blocked(hold.code, hold.reason);
    }
    const awb = String(shipment.awbNumber || "").trim();
    if (!awb) {
      return blocked("AWB_REQUIRED", "A selected shipment has no persisted AWB.");
    }
    if (awb.startsWith("MOCK-")) {
      return blocked("MOCK_AWB", "A mock AWB cannot be submitted for live pickup.");
    }
    if (String(shipment.bookingStatus || "").trim() !== "booked") {
      return blocked("BOOKING_REQUIRED", "Pickup requires a booked shipment with a persisted real AWB.");
    }
    const location = String(shipment.pickupLocation || "").trim();
    if (location) pickupLocations.add(location);
  }
  if (pickupLocations.size > 1) {
    return blocked("PICKUP_LOCATION_MISMATCH", "Pickup accepts shipments from one registered facility only.");
  }

  return {
    disabled: false,
    code: "",
    reason: "Server will re-check authorized scope, duplicates, and provider acceptance on submit.",
    normalizedPickupTime,
  };
}

export function describeHistoricalHold(shipment = {}) {
  const orderNumber = String(shipment.orderNumber || shipment.order_number || "").trim();
  const awb = String(shipment.awbNumber || shipment.awb_number || "").trim();
  if (orderNumber === "106") {
    return { held: true, code: "ORDER_106_BLOCKED", reason: "Order 106 remains independently blocked." };
  }
  if (orderNumber === "108" || awb === "48351010003194") {
    return {
      held: true,
      code: "PROTECTED_LIVE_SHIPMENT",
      reason: "Order 108 / AWB 48351010003194 is on HOLD and cannot be cancelled, remanifested, picked up, returned, or refunded.",
    };
  }
  return { held: false, code: "", reason: "" };
}

export function evaluateNdrActionUi({
  pending = false,
  shipment = null,
  ndrExecutionEnabled = false,
  action = "",
  confirm = false,
} = {}) {
  if (pending) {
    return { disabled: true, code: "PENDING", reason: "A pickup or related action is already in progress. Repeated submission is blocked." };
  }
  if (!shipment) {
    return { disabled: true, code: "SHIPMENT_SELECTION_REQUIRED", reason: "Select a booked shipment before requesting an NDR action." };
  }
  const hold = describeHistoricalHold(shipment);
  if (hold.held) {
    return { disabled: true, code: hold.code, reason: hold.reason };
  }
  if (String(shipment.orderNumber || "").trim() === "106") {
    return { disabled: true, code: "ORDER_106_BLOCKED", reason: "Order 106 remains independently blocked." };
  }
  const awb = String(shipment.awbNumber || "").trim();
  if (!awb) {
    return { disabled: true, code: "AWB_REQUIRED", reason: "NDR requires a persisted AWB." };
  }
  if (awb.startsWith("MOCK-")) {
    return { disabled: true, code: "MOCK_AWB", reason: "NDR actions are not available for TEST ONLY AWBs." };
  }
  if (String(shipment.bookingStatus || "").trim() !== "booked") {
    return { disabled: true, code: "BOOKING_REQUIRED", reason: "NDR requires a booked shipment." };
  }
  if (!["RE-ATTEMPT", "PICKUP_RESCHEDULE"].includes(String(action || "").trim())) {
    return { disabled: true, code: "NDR_ACTION_UNSUPPORTED", reason: "Choose RE-ATTEMPT or PICKUP_RESCHEDULE." };
  }
  if (confirm !== true) {
    return { disabled: true, code: "NDR_CONFIRMATION_REQUIRED", reason: "Confirm the NDR action before submission." };
  }
  if (ndrExecutionEnabled !== true) {
    return {
      disabled: true,
      code: "NDR_EXECUTION_DISABLED",
      reason: "NDR execution stays closed until the runtime gate is enabled. Submission acknowledgement is not final success.",
    };
  }
  return {
    disabled: false,
    code: "",
    reason: "Submission acknowledgement is not final success. UPL status reconciliation is required.",
  };
}

export function evaluateCancelShipmentUi({
  pending = false,
  shipment = null,
  cancellationExecutionEnabled = false,
} = {}) {
  if (pending) {
    return { disabled: true, code: "PENDING", reason: "A pickup or related action is already in progress. Repeated submission is blocked." };
  }
  if (!shipment) {
    return { disabled: true, code: "SHIPMENT_SELECTION_REQUIRED", reason: "Select a booked shipment before requesting cancellation." };
  }
  const hold = describeHistoricalHold(shipment);
  if (hold.held) {
    return { disabled: true, code: hold.code, reason: hold.reason };
  }
  const awb = String(shipment.awbNumber || "").trim();
  if (!awb) {
    return { disabled: true, code: "AWB_REQUIRED", reason: "Cancellation requires a persisted AWB." };
  }
  if (awb.startsWith("MOCK-")) {
    return { disabled: true, code: "MOCK_AWB", reason: "Use Cancel mock shipment for a TEST ONLY AWB." };
  }
  if (String(shipment.bookingStatus || "").trim() !== "booked") {
    return { disabled: true, code: "BOOKING_REQUIRED", reason: "Cancellation requires a booked shipment." };
  }
  const rawStatus = String(shipment.rawStatus || "").trim();
  if (rawStatus && rawStatus.toLowerCase() !== "manifested") {
    return { disabled: true, code: "CANCELLATION_STATE_UNSUPPORTED", reason: "Live cancellation is limited to Manifested shipments." };
  }
  if (cancellationExecutionEnabled !== true) {
    return {
      disabled: true,
      code: "CANCELLATION_EXECUTION_DISABLED",
      reason: "Cancellation execution stays closed until the runtime gate is enabled. Acknowledgement is not terminal cancellation. Refunds and stock restoration stay OFF.",
    };
  }
  return {
    disabled: false,
    code: "",
    reason: "Provider acknowledgement is not terminal cancellation. Tracking reconciliation is required. Refunds and stock restoration stay OFF.",
  };
}

export function canReconcileCourierAccounts(admin = null) {
  const role = String(admin?.role || "").trim().toLowerCase();
  if (role === "super admin" || role === "technical developer") return true;
  const permissions = Array.isArray(admin?.permissions) ? admin.permissions.map((item) => String(item?.key || item || "").trim()) : [];
  return permissions.includes("reports");
}

export function isSubmitPickupUiDisabled(input = {}) {
  return evaluateSubmitPickupUi(input).disabled === true;
}

/** Explicit busy-guard feedback; never silently ignore a repeated click. */
export function describeBusyActionFeedback(pendingKey = "", requestedKey = "") {
  if (!requestedKey || !pendingKey) return "";
  return "This action is already in progress. Repeated submission is blocked.";
}

/**
 * Exact Book Shipment click handler used by DelhiveryManagement.
 * Transport is injected (production: bookDelhiveryShipment → POST /admin/delhivery/bookings).
 * UI enablement is evaluated separately via evaluateBookShipmentUi before this runs.
 */
export async function executeBookShipmentHandler({
  bookingMode = "",
  previewOrderBlocked = false,
  previewOrderAuthorized = false,
  previewOrder = "",
  bookShipment,
} = {}) {
  if (!bookingMode) throw new Error("Select Surface or Express.");
  if (previewOrderBlocked) {
    throw new Error("Order 106 booking is temporarily blocked until genuine packing is verified.");
  }
  if (!previewOrderAuthorized) {
    throw new Error("Controlled production booking is unavailable for this order.");
  }
  if (typeof bookShipment !== "function") {
    throw new Error("Booking transport is required.");
  }
  const booked = await bookShipment(previewOrder, bookingMode);
  if (booked?.bookingStatus !== "booked" || !booked?.awbNumber) {
    throw new Error(booked?.code || booked?.message || "Booking was not confirmed.");
  }
  return booked;
}

export function normalizeOrderNumber(value) {
  return String(value ?? "").trim();
}

/**
 * Exact unique order_number match only.
 * Never matches sequential_order_no / sequentialOrderNo alone.
 * Never assumes order number equals database id.
 */
export function resolveReadOnlyOrderIdentity({
  typedOrderNumber = "",
  selectedShipment = null,
  orders = [],
} = {}) {
  const typed = normalizeOrderNumber(typedOrderNumber);
  const shipmentOrderId = selectedShipment?.orderId != null && selectedShipment?.orderId !== ""
    ? Number(selectedShipment.orderId)
    : null;
  const shipmentOrderNumber = normalizeOrderNumber(
    selectedShipment?.orderNumber ?? selectedShipment?.order_number ?? ""
  );

  if (typed && shipmentOrderId != null && Number.isFinite(shipmentOrderId)) {
    if (shipmentOrderNumber && shipmentOrderNumber !== typed) {
      return {
        ok: false,
        code: "ORDER_IDENTITY_CONFLICT",
        message: `Entered order number ${typed} does not match the selected shipment order ${shipmentOrderNumber}. Clear the selection or correct the order number.`,
        orderId: null,
        orderNumber: typed,
        source: "",
      };
    }
  }

  if (typed) {
    const rows = Array.isArray(orders) ? orders : [];
    const matches = rows.filter((row) => normalizeOrderNumber(row?.orderNumber ?? row?.order_number) === typed);
    if (matches.length === 0) {
      return {
        ok: false,
        code: "ORDER_NOT_FOUND",
        message: `No order found for order number ${typed}.`,
        orderId: null,
        orderNumber: typed,
        source: "order-number",
      };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        code: "ORDER_NUMBER_AMBIGUOUS",
        message: `Order number ${typed} matched more than one order. Refusing ambiguous lookup.`,
        orderId: null,
        orderNumber: typed,
        source: "order-number",
      };
    }
    const orderId = Number(matches[0]?.id ?? matches[0]?.orderId);
    if (!Number.isFinite(orderId) || orderId <= 0) {
      return {
        ok: false,
        code: "ORDER_ID_UNRESOLVED",
        message: `Order number ${typed} did not resolve to a valid database order id.`,
        orderId: null,
        orderNumber: typed,
        source: "order-number",
      };
    }
    if (shipmentOrderId != null && shipmentOrderId !== orderId) {
      return {
        ok: false,
        code: "ORDER_IDENTITY_CONFLICT",
        message: `Entered order number ${typed} resolves to order id ${orderId}, which does not match the selected shipment order id ${shipmentOrderId}.`,
        orderId: null,
        orderNumber: typed,
        source: "",
      };
    }
    return {
      ok: true,
      code: "",
      message: "",
      orderId,
      orderNumber: typed,
      source: shipmentOrderId != null ? "order-number+shipment" : "order-number",
    };
  }

  if (shipmentOrderId != null && Number.isFinite(shipmentOrderId) && shipmentOrderId > 0) {
    return {
      ok: true,
      code: "",
      message: "",
      orderId: shipmentOrderId,
      orderNumber: shipmentOrderNumber || "",
      source: "shipment",
    };
  }

  return {
    ok: false,
    code: "ORDER_IDENTITY_REQUIRED",
    message: "Enter an order number or select a shipment to view order details and packing.",
    orderId: null,
    orderNumber: "",
    source: "",
  };
}

/**
 * Request-generation + selection identity guard for packing/order loads.
 * Used by DelhiveryManagement View order / View packing to ignore stale async responses.
 */
export function createPackingLoadGuard() {
  let generation = 0;
  return {
    currentGeneration() {
      return generation;
    },
    invalidate() {
      generation += 1;
      return generation;
    },
    begin(orderId, orderNumber = "") {
      generation += 1;
      return {
        generation,
        orderId: Number(orderId),
        orderNumber: normalizeOrderNumber(orderNumber),
      };
    },
    isCurrent(token, currentOrderId, currentOrderNumber = undefined) {
      if (!token || token.generation !== generation) return false;
      if (currentOrderId == null || currentOrderId === "") return false;
      if (Number(token.orderId) !== Number(currentOrderId)) return false;
      if (currentOrderNumber !== undefined && token.orderNumber) {
        const liveNumber = normalizeOrderNumber(currentOrderNumber);
        if (liveNumber && liveNumber !== token.orderNumber) return false;
      }
      return true;
    },
  };
}

export async function executeGuardedPackingLoad({
  guard,
  orderId,
  orderNumber = "",
  getCurrentOrderId,
  getCurrentOrderNumber,
  load,
  onApply,
  onFailure,
  onIgnored,
  onSettled,
} = {}) {
  if (!guard || typeof load !== "function" || typeof getCurrentOrderId !== "function") {
    throw new Error("A packing load guard, loader, and current-order reader are required.");
  }
  const token = guard.begin(orderId, orderNumber);
  try {
    const response = await load(orderId);
    const liveNumber = typeof getCurrentOrderNumber === "function" ? getCurrentOrderNumber() : undefined;
    if (!guard.isCurrent(token, getCurrentOrderId(), liveNumber)) {
      onIgnored?.({ reason: "stale-success", token, response });
      return { applied: false, reason: "stale-success", token, response };
    }
    onApply?.(response);
    return { applied: true, reason: "", token, response };
  } catch (error) {
    const liveNumber = typeof getCurrentOrderNumber === "function" ? getCurrentOrderNumber() : undefined;
    if (!guard.isCurrent(token, getCurrentOrderId(), liveNumber)) {
      onIgnored?.({ reason: "stale-error", token, error });
      return { applied: false, reason: "stale-error", token, error };
    }
    onFailure?.(error);
    throw error;
  } finally {
    // Only the latest outstanding generation may clear its own pending indicator.
    if (guard.currentGeneration() === token.generation) {
      onSettled?.(token);
    }
  }
}

/**
 * Component wiring used by DelhiveryManagement View order / View packing.
 * Tests exercise this same session so async event handling matches production.
 */
export function createDelhiveryPackingViewSession({
  guard = createPackingLoadGuard(),
  getSelectedOrderId = null,
  getTypedOrderNumber = () => "",
  getSelectedShipment = null,
  listOrders = async () => [],
  loadOrderDetail = null,
  loadPacking,
  applyOrder,
  applyPacking,
  clearPacking,
  clearOrder,
  clearPreviewAuthorization,
  setViewPackingPending,
  setViewOrderPending,
  onIgnored,
} = {}) {
  const readShipment = typeof getSelectedShipment === "function"
    ? getSelectedShipment
    : () => {
      const orderId = typeof getSelectedOrderId === "function" ? getSelectedOrderId() : null;
      return orderId == null || orderId === "" ? null : { orderId };
    };
  if (typeof loadPacking !== "function") {
    throw new Error("Order read session requires loadPacking.");
  }

  let ordersCache = [];

  function liveIdentity(orders = ordersCache) {
    return resolveReadOnlyOrderIdentity({
      typedOrderNumber: getTypedOrderNumber(),
      selectedShipment: readShipment(),
      orders,
    });
  }

  function currentGuardIds() {
    const current = liveIdentity();
    if (!current.ok) return { orderId: null, orderNumber: normalizeOrderNumber(getTypedOrderNumber()) };
    return { orderId: current.orderId, orderNumber: current.orderNumber };
  }

  function throwIfUnresolved(identity) {
    if (identity?.ok) return identity;
    const error = new Error(identity?.message || "Unable to resolve order.");
    error.code = identity?.code || "ORDER_IDENTITY_REQUIRED";
    throw error;
  }

  async function resolveAuthoritativeIdentity() {
    const typed = normalizeOrderNumber(getTypedOrderNumber());
    const selectedShipment = readShipment();
    if (typed) {
      const payload = await listOrders();
      const orders = Array.isArray(payload)
        ? payload
        : (Array.isArray(payload?.orders) ? payload.orders : []);
      ordersCache = orders;
      return throwIfUnresolved(resolveReadOnlyOrderIdentity({
        typedOrderNumber: typed,
        selectedShipment,
        orders,
      }));
    }
    return throwIfUnresolved(resolveReadOnlyOrderIdentity({
      typedOrderNumber: "",
      selectedShipment,
      orders: ordersCache,
    }));
  }

  return {
    guard,
    invalidateOutstanding() {
      const generation = guard.invalidate();
      setViewPackingPending?.(false);
      setViewOrderPending?.(false);
      return generation;
    },
    clearIdentityState() {
      clearPacking?.();
      clearOrder?.();
      clearPreviewAuthorization?.();
    },
    async viewOrder() {
      if (typeof loadOrderDetail !== "function") {
        throw new Error("Order detail loader is required.");
      }
      setViewOrderPending?.(true);
      const startedTyped = normalizeOrderNumber(getTypedOrderNumber());
      const startedShipmentId = readShipment()?.id ?? null;
      try {
        const identity = await resolveAuthoritativeIdentity();
        if (
          normalizeOrderNumber(getTypedOrderNumber()) !== startedTyped
          || (readShipment()?.id ?? null) !== startedShipmentId
        ) {
          onIgnored?.({ reason: "stale-resolve", identity });
          setViewOrderPending?.(false);
          return { applied: false, reason: "stale-resolve", identity };
        }
        return executeGuardedPackingLoad({
          guard,
          orderId: identity.orderId,
          orderNumber: identity.orderNumber,
          getCurrentOrderId: () => currentGuardIds().orderId,
          getCurrentOrderNumber: () => currentGuardIds().orderNumber,
          load: loadOrderDetail,
          onApply: (response) => applyOrder?.(response),
          onFailure: () => clearOrder?.(),
          onIgnored,
          onSettled: () => setViewOrderPending?.(false),
        });
      } catch (error) {
        setViewOrderPending?.(false);
        throw error;
      }
    },
    async viewPacking(explicitOrderId) {
      // Legacy tests may pass an explicit order id; production uses typed/shipment resolution.
      if (explicitOrderId != null && explicitOrderId !== "") {
        setViewPackingPending?.(true);
        return executeGuardedPackingLoad({
          guard,
          orderId: explicitOrderId,
          orderNumber: normalizeOrderNumber(getTypedOrderNumber()),
          getCurrentOrderId: () => {
            const live = currentGuardIds().orderId;
            if (live != null) return live;
            return typeof getSelectedOrderId === "function" ? getSelectedOrderId() : Number(explicitOrderId);
          },
          getCurrentOrderNumber: () => currentGuardIds().orderNumber,
          load: loadPacking,
          onApply: (response) => applyPacking?.(response),
          onFailure: () => clearPacking?.(),
          onIgnored,
          onSettled: () => setViewPackingPending?.(false),
        });
      }

      setViewPackingPending?.(true);
      const startedTyped = normalizeOrderNumber(getTypedOrderNumber());
      const startedShipmentId = readShipment()?.id ?? null;
      try {
        const identity = await resolveAuthoritativeIdentity();
        if (
          normalizeOrderNumber(getTypedOrderNumber()) !== startedTyped
          || (readShipment()?.id ?? null) !== startedShipmentId
        ) {
          onIgnored?.({ reason: "stale-resolve", identity });
          setViewPackingPending?.(false);
          return { applied: false, reason: "stale-resolve", identity };
        }
        return executeGuardedPackingLoad({
          guard,
          orderId: identity.orderId,
          orderNumber: identity.orderNumber,
          getCurrentOrderId: () => currentGuardIds().orderId,
          getCurrentOrderNumber: () => currentGuardIds().orderNumber,
          load: loadPacking,
          onApply: (response) => applyPacking?.(response),
          onFailure: () => clearPacking?.(),
          onIgnored,
          onSettled: () => setViewPackingPending?.(false),
        });
      } catch (error) {
        setViewPackingPending?.(false);
        throw error;
      }
    },
  };
}

/** Read-only check used by Save packing while a view-packing load is outstanding. */
export function isPackingSaveBlocked({ pending = "", packingFrozen = false } = {}) {
  if (packingFrozen === true) return true;
  return pending === "view-packing" || pending === "view-order" || pending === "packing";
}

/** F76 — Present notification outbox rows for admin management (no credentials). */
export function describeNotificationRow(row = {}) {
  const status = String(row.deliveryStatus || row.delivery_status || "pending").toLowerCase();
  const label = {
    pending: "Pending",
    sent: "Sent",
    failed: "Failed",
    blocked: "Blocked",
    reconciliation_required: "Reconciliation Required",
  }[status] || status || "Unknown";
  return {
    orderNumber: row.orderNumber || row.order_number || row.orderId || "",
    awb: row.awb || row.awbNumber || row.awb_number || "",
    event: row.eventType || row.event_type || row.event || "",
    channel: row.channel || "",
    template: row.templateReference || row.template_reference || "",
    status: label,
    statusCode: status,
    attemptCount: Number(row.attemptCount ?? row.attempt_count ?? 0),
    lastAttemptAt: formatIstTimestamp(row.lastAttemptAtIstHint || row.updatedAt || row.updated_at || row.lastAttemptAt || ""),
    failureReason: row.failureReason || row.lastErrorDetail || "",
    providerAcceptance: row.providerAcceptance || (status === "sent" ? "accepted_by_provider" : "not_accepted"),
    deliveryConfirmed: row.deliveryConfirmed === true,
    retryAllowed: ["failed", "reconciliation_required"].includes(status),
  };
}

export function filterNotificationRows(rows = [], { channel = "", status = "" } = {}) {
  const channelFilter = String(channel || "").trim().toLowerCase();
  const statusFilter = String(status || "").trim().toLowerCase();
  return (Array.isArray(rows) ? rows : [])
    .map((row) => ({ id: row.id, ...describeNotificationRow(row) }))
    .filter((row) => (!channelFilter || row.channel === channelFilter)
      && (!statusFilter || row.statusCode === statusFilter));
}

export function describeNotificationCapabilities(status = null) {
  const gates = status?.notificationGates || status?.releaseCandidateGates?.notificationEffective || {};
  return {
    enqueue: formatCapabilityStatus(gates.enqueueEffective ?? gates.notificationEnqueueEnabled),
    worker: formatCapabilityStatus(gates.workerEffective ?? gates.notificationWorkerEnabled),
    email: formatCapabilityStatus(gates.emailEffective ?? gates.notificationEmailEnabled),
    sms: formatCapabilityStatus(gates.smsEffective ?? gates.notificationSmsEnabled),
    whatsapp: formatCapabilityStatus(gates.whatsappEffective ?? gates.notificationWhatsappEnabled),
  };
}

export function describeWalletReportUploadFeedback({
  loading = false,
  filename = "",
  error = null,
  preview = null,
} = {}) {
  const validationErrors = [];
  const rawErrors = Array.isArray(error?.validationErrors)
    ? error.validationErrors
    : (Array.isArray(preview?.validationErrors) ? preview.validationErrors : []);
  for (const item of rawErrors) {
    if (!item) continue;
    if (typeof item === "string") validationErrors.push(item);
    else validationErrors.push(item.message || item.code || "WalletReport validation failed.");
  }
  if (error && !validationErrors.length) {
    validationErrors.push(error.code ? `${error.code}: ${error.message || "WalletReport preview failed."}` : (error.message || "WalletReport preview failed."));
  }
  const reconciliation = preview?.reconciliation || preview?.report?.reconciliation || null;
  return {
    loading: loading === true,
    filename: String(filename || preview?.sourceFilename || "").trim(),
    loadingText: loading === true
      ? `Reading ${String(filename || "WalletReport").trim() || "WalletReport"}…`
      : "",
    validationErrors,
    success: preview?.ok === true && loading !== true && !error,
    successText: preview?.ok === true
      ? `WalletReport preview succeeded for ${preview.sourceFilename || filename || "uploaded workbook"}. Persist remains OFF.`
      : "",
    uniqueTransactions: preview?.uniqueTransactions ?? reconciliation?.uniqueTransactions ?? null,
    duplicateCount: preview?.duplicateCount ?? null,
    deductions: reconciliation?.deductions ?? null,
    refunds: reconciliation?.refunds ?? null,
    recharge: reconciliation?.recharge ?? null,
    closingBalance: reconciliation?.closingBalance ?? preview?.summary?.closingBalance ?? null,
    reconciliationDifference: reconciliation?.reconciliationDifference ?? null,
    summarySheetDifference: reconciliation?.summarySheetDifference ?? null,
    persistEnabled: preview?.persistEnabled === true,
    providerFormatVerified: preview?.providerFormatVerified === true,
  };
}
