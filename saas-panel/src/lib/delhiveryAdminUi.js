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
    cancellationExecution: formatCapabilityStatus(status?.cancellationExecutionEnabled ?? gates.cancellationExecutionEnabled),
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

export function describeBookingAuthorization({
  status = null,
  orderNumber = "",
  preview = null,
} = {}) {
  const blocked = Array.isArray(status?.blockedBookingOrderNumbers)
    ? status.blockedBookingOrderNumbers.map(String)
    : [];
  const orderText = String(orderNumber || "").trim();
  if (orderText && blocked.includes(orderText)) {
    return {
      label: "Not authorized",
      reason: "Order 106 booking is temporarily blocked until genuine packing is verified.",
      authorized: false,
      blocked: true,
    };
  }
  if (preview && preview.bookingAuthorized === true) {
    return { label: "Authorized", reason: "", authorized: true, blocked: false };
  }
  if (preview && preview.bookingAuthorized === false) {
    const detail = Array.isArray(preview.blockingReasons) && preview.blockingReasons[0]
      ? preview.blockingReasons[0]
      : (preview.message || "Shipment booking is not authorized.");
    return { label: "Not authorized", reason: detail, authorized: false, blocked: false };
  }
  if (status == null) {
    return { label: "Not verified", reason: "Booking authorization has not been verified.", authorized: false, blocked: false };
  }
  const pathOpen = status.productionBookingPathOpen === true;
  const allEligible = status.allEligibleOrdersBookingEnabled === true;
  const single = status.singleOrderBookingEnabled === true;
  if (!pathOpen) {
    return {
      label: "Not authorized",
      reason: "Controlled production booking is currently closed.",
      authorized: false,
      blocked: false,
    };
  }
  if (allEligible) {
    return {
      label: orderText ? "Not verified" : "Not authorized",
      reason: orderText
        ? "Server authorization for this order has not been verified."
        : "An order number is required for booking authorization.",
      authorized: false,
      blocked: false,
    };
  }
  if (single) {
    const authorizedNumber = String(status.authorizedBookingOrderNumber || "");
    if (orderText && authorizedNumber && orderText === authorizedNumber) {
      return {
        label: "Not verified",
        reason: "Server authorization for this order has not been verified.",
        authorized: false,
        blocked: false,
      };
    }
    return {
      label: "Not authorized",
      reason: `Real booking is restricted to order number ${authorizedNumber || "106"}.`,
      authorized: false,
      blocked: false,
    };
  }
  return {
    label: "Not authorized",
    reason: "Controlled production booking is currently closed.",
    authorized: false,
    blocked: false,
  };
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

export function isBookShipmentUiDisabled({
  productionClosed = true,
  previewOrderAuthorized = false,
  pending = false,
  authorization = null,
} = {}) {
  if (pending) return true;
  if (productionClosed) return true;
  if (!previewOrderAuthorized) return true;
  if (authorization && authorization.authorized !== true && authorization.label !== "Authorized") {
    // Keep button disabled when authorization is explicitly denied/unresolved.
    // previewOrderAuthorized already encodes gate + block checks for the selected order.
  }
  if (authorization?.blocked === true) return true;
  if (authorization?.label === "Not verified") return true;
  if (authorization?.authorized === false && authorization?.label === "Not authorized") return true;
  return !previewOrderAuthorized;
}

/**
 * Request-generation + selection identity guard for packing loads.
 * Used by DelhiveryManagement View packing to ignore stale async responses.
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
    begin(orderId) {
      generation += 1;
      return { generation, orderId: Number(orderId) };
    },
    isCurrent(token, currentOrderId) {
      if (!token || token.generation !== generation) return false;
      if (currentOrderId == null || currentOrderId === "") return false;
      return Number(token.orderId) === Number(currentOrderId);
    },
  };
}

export async function executeGuardedPackingLoad({
  guard,
  orderId,
  getCurrentOrderId,
  load,
  onApply,
  onFailure,
  onIgnored,
  onSettled,
} = {}) {
  if (!guard || typeof load !== "function" || typeof getCurrentOrderId !== "function") {
    throw new Error("A packing load guard, loader, and current-order reader are required.");
  }
  const token = guard.begin(orderId);
  try {
    const response = await load(orderId);
    if (!guard.isCurrent(token, getCurrentOrderId())) {
      onIgnored?.({ reason: "stale-success", token, response });
      return { applied: false, reason: "stale-success", token, response };
    }
    onApply?.(response);
    return { applied: true, reason: "", token, response };
  } catch (error) {
    if (!guard.isCurrent(token, getCurrentOrderId())) {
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
 * Component wiring used by DelhiveryManagement View packing.
 * Tests exercise this same session so async event handling matches production.
 */
export function createDelhiveryPackingViewSession({
  guard = createPackingLoadGuard(),
  getSelectedOrderId,
  loadPacking,
  applyPacking,
  clearPacking,
  setViewPackingPending,
  onIgnored,
} = {}) {
  if (typeof getSelectedOrderId !== "function" || typeof loadPacking !== "function") {
    throw new Error("Packing view session requires getSelectedOrderId and loadPacking.");
  }

  return {
    guard,
    invalidateOutstanding() {
      const generation = guard.invalidate();
      setViewPackingPending?.(false);
      return generation;
    },
    async viewPacking(orderId = getSelectedOrderId()) {
      if (orderId == null || orderId === "") {
        throw new Error("Select a shipment to view packing.");
      }
      setViewPackingPending?.(true);
      return executeGuardedPackingLoad({
        guard,
        orderId,
        getCurrentOrderId: getSelectedOrderId,
        load: loadPacking,
        onApply: (response) => {
          applyPacking?.(response);
        },
        onFailure: () => {
          clearPacking?.();
        },
        onIgnored,
        onSettled: () => {
          setViewPackingPending?.(false);
        },
      });
    },
  };
}

/** Read-only check used by Save packing while a view-packing load is outstanding. */
export function isPackingSaveBlocked({ pending = "", packingFrozen = false } = {}) {
  if (packingFrozen === true) return true;
  return pending === "view-packing" || pending === "packing";
}
