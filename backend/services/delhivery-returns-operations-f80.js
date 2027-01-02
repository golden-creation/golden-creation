/**
 * STEP 29-F80 — Consolidated cancellation / NDR / RTO / reverse / returns operations.
 * Reuses existing cancellation, returns, and lifecycle modules. Execution gates default OFF.
 * No invented provider endpoints. No automatic refund, inventory, COD, or accounts mutation.
 */

import {
  DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED,
  DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED,
  evaluateCancellationPrerequisites,
} from "./delhivery-shipment-lifecycle.js";
import {
  NDR_ACTIONS,
  NDR_UPDATE_PATH,
  buildNdrAction,
  classifyNdrResponse,
  classifyNdrStatusResponse,
  classifyReverseCreateResponse,
  classifyRto,
  returnExpense,
  reverseEligibility,
  submitNdrAction,
  lookupNdrStatus,
  buildReverseShipmentPayload,
  DOCUMENTED_REVERSE_CONTRACT,
  ndrStatusLookupPath,
} from "./delhivery-returns.js";
import {
  evaluateReverseExecutionGates,
  isReverseExecutionEnabled,
} from "./delhivery-reverse-execution-gate.js";
import {
  evaluateCancellationExecutionGates,
  isCancellationExecutionEnabled,
} from "./delhivery-cancellation-execution-gate.js";
import {
  DELHIVERY_NDR_EXECUTION_ENABLED,
  describeControlledNdrGateClosure,
  evaluateNdrExecutionGates,
  isNdrExecutionEnabled,
  isNdrGateClosed,
  isNdrRuntimeEnabled,
} from "./delhivery-ndr-execution-gate.js";
import { evaluateReturnRefundExecutionGates } from "./delhivery-return-refund-execution-gate.js";
import { evaluateReturnStockExecutionGates } from "./delhivery-return-stock-execution-gate.js";

export {
  DELHIVERY_REVERSE_EXECUTION_ENABLED,
  DELHIVERY_REVERSE_GATE_CLOSED_ENV,
  DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV,
  describeControlledReverseGateClosure,
  evaluateReverseExecutionGates,
  isReverseExecutionEnabled,
  isReverseGateClosed,
  isReverseRuntimeEnabled,
} from "./delhivery-reverse-execution-gate.js";

export {
  DELHIVERY_NDR_EXECUTION_ENABLED,
  DELHIVERY_NDR_GATE_CLOSED_ENV,
  DELHIVERY_NDR_RUNTIME_ENABLED_ENV,
  describeControlledNdrGateClosure,
  evaluateNdrExecutionGates,
  isNdrExecutionEnabled,
  isNdrGateClosed,
  isNdrRuntimeEnabled,
} from "./delhivery-ndr-execution-gate.js";

/** Automatic refund / stock restoration / financial posting from returns. Always OFF here. */
export const DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED = false;
export const DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED = false;

export const DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER = "108";
export const DELHIVERY_PROTECTED_LIVE_AWB = "48351010003194";
export const DELHIVERY_PROTECTED_PICKUP_REQUEST_ID = 1;
export const DELHIVERY_BLOCKED_ORDER_NUMBER = "106";

export const RETURN_INSPECTION_OUTCOMES = Object.freeze([
  "accepted",
  "damaged",
  "incomplete",
  "rejected",
]);

export const DOCUMENTED_NDR_CONTRACT = Object.freeze({
  path: NDR_UPDATE_PATH,
  method: "POST",
  actions: Object.freeze([...NDR_ACTIONS]),
  lookupApiAvailable: true,
  statusPathPrefix: "/api/cmu/get_bulk_upl/",
  notes: "Current official NDR actions are RE-ATTEMPT and PICKUP_RESCHEDULE. Status is read from GET /api/cmu/get_bulk_upl/{UPL_ID}?verbose=true. No invented RTO action code on the NDR endpoint.",
});

export const DOCUMENTED_CANCELLATION_CONTRACT = Object.freeze({
  path: "/api/p/edit",
  requestContractVerified: DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED === true,
  responseContractVerified: DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED === true,
  executionEnabled: false,
});

function clean(value) {
  return String(value ?? "").trim();
}

export function describeReturnsLifecycleGates(env = process.env) {
  const reverseGates = evaluateReverseExecutionGates({ env });
  const cancellationGates = evaluateCancellationExecutionGates({ env });
  const ndrGates = evaluateNdrExecutionGates({ env });
  const refundGates = evaluateReturnRefundExecutionGates({ env });
  const stockGates = evaluateReturnStockExecutionGates({ env });
  return Object.freeze({
    cancellationExecutionEnabled: cancellationGates.cancellationExecutionEnabled,
    cancellationSourceGateEnabled: cancellationGates.sourceEnabled,
    cancellationRuntimeEnabled: cancellationGates.runtimeEnabled,
    cancellationGateClosed: cancellationGates.killSwitchClosed,
    ndrExecutionEnabled: ndrGates.ndrExecutionEnabled,
    ndrSourceGateEnabled: ndrGates.sourceEnabled,
    ndrRuntimeEnabled: ndrGates.runtimeEnabled,
    ndrGateClosed: ndrGates.killSwitchClosed,
    reverseExecutionEnabled: reverseGates.reverseExecutionEnabled,
    reverseSourceGateEnabled: reverseGates.sourceEnabled,
    reverseRuntimeEnabled: reverseGates.runtimeEnabled,
    reverseGateClosed: reverseGates.killSwitchClosed,
    refundSourceGateEnabled: refundGates.sourceEnabled,
    refundRuntimeEnabled: refundGates.runtimeEnabled,
    refundGateClosed: refundGates.killSwitchClosed,
    refundExecutionEnabled: refundGates.refundExecutionEnabled,
    stockSourceGateEnabled: stockGates.sourceEnabled,
    stockRuntimeEnabled: stockGates.runtimeEnabled,
    stockGateClosed: stockGates.killSwitchClosed,
    stockExecutionEnabled: stockGates.stockExecutionEnabled,
    returnsFinancialWritesEnabled: DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED === true,
    returnsInventoryWritesEnabled: DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED === true,
    automaticRefundEnabled: false,
    automaticStockRestorationEnabled: false,
  });
}

export function assertNotProtectedProductionMutation(input = {}) {
  const orderNumber = clean(input.orderNumber || input.order_number);
  const awb = clean(input.awb || input.awbNumber || input.awb_number);
  const pickupRequestId = Number(input.pickupRequestId || input.pickup_request_id || 0);
  if (orderNumber === DELHIVERY_BLOCKED_ORDER_NUMBER) {
    return { ok: false, code: "ORDER_106_BLOCKED", message: "Order 106 remains independently blocked." };
  }
  if (orderNumber === DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER || awb === DELHIVERY_PROTECTED_LIVE_AWB) {
    if (input.allowProtectedLiveMutation === true) {
      return { ok: false, code: "PROTECTED_LIVE_SHIPMENT_MUTATION_FORBIDDEN" };
    }
    return {
      ok: false,
      code: "PROTECTED_LIVE_SHIPMENT",
      message: "Order 108 / AWB 48351010003194 cannot be cancelled, rebooked, returned, or refunded from F80 automation.",
    };
  }
  if (pickupRequestId === DELHIVERY_PROTECTED_PICKUP_REQUEST_ID && input.releasePickupClaim === true) {
    return { ok: false, code: "PROTECTED_PICKUP_CLAIM", message: "Pickup request id 1 claim cannot be released from F80." };
  }
  return { ok: true };
}

/**
 * Distinguish unbooked order cancellation (internal order path) from booked shipment cancellation (Delhivery).
 */
export function classifyCancellationKind(input = {}) {
  const bookingStatus = clean(input.bookingStatus || input.booking_status).toLowerCase();
  const orderStatus = clean(input.orderStatus || input.order_status);
  const awb = clean(input.awb || input.awbNumber);
  const hasBookedShipment = bookingStatus === "booked" && Boolean(awb) && !awb.startsWith("MOCK-");
  if (hasBookedShipment) {
    return {
      kind: "booked_shipment_cancellation",
      providerPath: DOCUMENTED_CANCELLATION_CONTRACT.path,
      usesOrderCancellationStore: false,
      requiresProvider: true,
      executionEnabled: isCancellationExecutionEnabled(),
    };
  }
  const orderCancellable = ["Pending", "Processing"].includes(orderStatus);
  return {
    kind: "unbooked_order_cancellation",
    providerPath: null,
    usesOrderCancellationStore: true,
    requiresProvider: false,
    orderCancellable: orderCancellable === true,
    executionEnabled: false,
    note: "Unbooked order cancellation stays on the internal order path; Delhivery provider cancel is not invoked.",
  };
}

export function previewCancellationOperation(input = {}) {
  const protectedCheck = assertNotProtectedProductionMutation(input);
  if (!protectedCheck.ok) {
    return {
      ok: false,
      code: protectedCheck.code,
      message: protectedCheck.message,
      providerRequest: false,
      cancelled: false,
      refunded: false,
      stockRestored: false,
      gates: describeReturnsLifecycleGates(),
    };
  }
  const kind = classifyCancellationKind(input);
  if (kind.kind === "booked_shipment_cancellation") {
    const prerequisites = evaluateCancellationPrerequisites({
      id: Number(input.shipmentId || input.id || 1),
      orderId: Number(input.orderId || 0) || undefined,
      bookingStatus: input.bookingStatus || "booked",
      awbNumber: input.awb || input.awbNumber,
      shipmentType: input.shipmentType || "forward",
      providerStatus: input.providerStatus || "",
      rawStatus: input.rawStatus || "",
      providerRawStatus: input.rawStatus || "",
    }, {
      confirm: input.confirm === true,
      orderId: input.orderId,
    });
    const reasonOk = Boolean(clean(input.reason));
    let code = prerequisites.code || "";
    if (prerequisites.ok && input.confirm !== true) code = "CANCELLATION_CONFIRMATION_REQUIRED";
    else if (prerequisites.ok && !reasonOk) code = "CANCELLATION_REASON_REQUIRED";
    return {
      ok: prerequisites.ok === true && input.confirm === true && reasonOk,
      code,
      kind,
      prerequisites,
      reason: clean(input.reason),
      providerRequest: false,
      cancelled: false,
      retried: false,
      refunded: false,
      stockRestored: false,
      codUnchanged: true,
      gates: describeReturnsLifecycleGates(),
      contract: DOCUMENTED_CANCELLATION_CONTRACT,
    };
  }
  return {
    ok: kind.orderCancellable === true && input.confirm === true && Boolean(clean(input.reason)),
    code: kind.orderCancellable
      ? (input.confirm === true ? (clean(input.reason) ? "" : "CANCELLATION_REASON_REQUIRED") : "CANCELLATION_CONFIRMATION_REQUIRED")
      : "UNBOOKED_ORDER_NOT_CANCELLABLE",
    kind,
    providerRequest: false,
    cancelled: false,
    refunded: false,
    stockRestored: false,
    gates: describeReturnsLifecycleGates(),
  };
}

export function previewNdrOperation(input = {}) {
  const protectedCheck = assertNotProtectedProductionMutation(input);
  if (!protectedCheck.ok) {
    return { ok: false, code: protectedCheck.code, message: protectedCheck.message, providerRequest: false, gates: describeReturnsLifecycleGates() };
  }
  try {
    const payload = buildNdrAction(input);
    return {
      ok: true,
      payload,
      act: payload.data?.[0]?.act || "",
      statusLookupPath: ndrStatusLookupPath(input.uplId || input.requestId || ""),
      contract: DOCUMENTED_NDR_CONTRACT,
      executionEnabled: isNdrExecutionEnabled(input.env || process.env),
      providerRequest: false,
      notifiesCustomer: false,
      changesOrder: false,
      duplicateBlocked: input.pendingOpenAction === true,
      gates: describeReturnsLifecycleGates(),
    };
  } catch (error) {
    return {
      ok: false,
      code: error?.code || "NDR_PREVIEW_FAILED",
      message: error?.message || "NDR preview failed",
      providerRequest: false,
      gates: describeReturnsLifecycleGates(),
      contract: DOCUMENTED_NDR_CONTRACT,
    };
  }
}

export async function executeNdrOperationGuarded(input = {}, deps = {}) {
  if (!isNdrExecutionEnabled(deps.env || process.env) && deps.isolatedFake !== true) {
    return {
      outcome: "not_sent",
      errorCode: "NDR_EXECUTION_DISABLED",
      providerRequest: false,
      notifiesCustomer: false,
      changesOrder: false,
      gates: describeReturnsLifecycleGates(deps.env || process.env),
    };
  }
  if (deps.isolatedFake === true && deps.ndrExecutionOverride !== true) {
    return {
      outcome: "not_sent",
      errorCode: "NDR_EXECUTION_DISABLED",
      providerRequest: false,
      notifiesCustomer: false,
      changesOrder: false,
    };
  }
  const protectedCheck = assertNotProtectedProductionMutation(input);
  if (!protectedCheck.ok) {
    return { outcome: "not_sent", errorCode: protectedCheck.code, providerRequest: false, changesOrder: false };
  }
  if (!(Number(deps.adminId) > 0)) {
    return { outcome: "not_sent", errorCode: "ADMIN_UNAUTHORIZED", providerRequest: false, changesOrder: false };
  }
  return submitNdrAction(input, deps);
}

export function refineRtoPhase(tracking = {}) {
  const base = classifyRto(tracking);
  const type = clean(tracking.statusType).toUpperCase();
  const raw = clean(tracking.rawStatus || tracking.status || "").toLowerCase();
  if (base.phase === "not_rto") return { ...base, customerDelivery: false };
  if (base.phase === "rto_delivered_to_origin") {
    return {
      ...base,
      phase: "rto_delivered",
      customerDelivery: false,
      inspectionRequired: true,
      stockRestored: false,
      refunded: false,
      financialPosting: false,
    };
  }
  if (raw.includes("initiated") || raw.includes("rto created") || (type === "RT" && !raw.includes("transit"))) {
    return { phase: "rto_initiated", stockRestored: false, refunded: false, customerDelivery: false };
  }
  return { ...base, phase: "rto_in_transit", customerDelivery: false };
}

export function previewReversePickupOperation(input = {}) {
  const protectedCheck = assertNotProtectedProductionMutation({
    orderNumber: input.order?.orderNumber || input.orderNumber,
    awb: input.forwardAwb || input.forward_awb || input.order?.awb,
  });
  if (!protectedCheck.ok) {
    return { ok: false, code: protectedCheck.code, message: protectedCheck.message, providerRequest: false, gates: describeReturnsLifecycleGates() };
  }
  const eligibility = reverseEligibility(input);
  const cost = returnExpense(input.cost || {});
  let reversePayload = null;
  if (eligibility.eligible) {
    try {
      reversePayload = buildReverseShipmentPayload(input);
    } catch {
      reversePayload = null;
    }
  }
  return {
    ok: eligibility.eligible === true,
    eligibility,
    reversePayload,
    pickupRequestRequired: false,
    reverseAwb: "",
    cost,
    forwardAwb: clean(input.forwardAwb || input.forward_awb || ""),
    reverseIdentitySeparate: true,
    parcel: {
      weightGrams: Number(input.packedWeightGrams || input.weightGrams || 0) || null,
      lengthCm: Number(input.lengthCm || 0) || null,
      widthCm: Number(input.widthCm || 0) || null,
      heightCm: Number(input.heightCm || 0) || null,
    },
    duplicateBlocked: input.activeReverseRequest === true,
    executionEnabled: isReverseExecutionEnabled(input.env || process.env),
    providerRequest: false,
    authorizesBooking: false,
    stockRestored: false,
    refunded: false,
    changesForwardShipment: false,
    gates: describeReturnsLifecycleGates(),
    contractNote: "Official reverse create uses /api/cmu/create.json with payment_mode Pickup. Reverse pickup is scheduled automatically. Response/AWB contract is verified, but execution stays independently gated. Physical receipt and financial posting are separate gates.",
    contract: DOCUMENTED_REVERSE_CONTRACT,
  };
}

export function previewReturnInspection(input = {}) {
  const outcome = clean(input.outcome || input.inspectionStatus).toLowerCase();
  const physicalReceived = input.physicalReceived === true;
  if (!physicalReceived) {
    return {
      ok: false,
      code: "PHYSICAL_RECEIPT_REQUIRED",
      message: "Physical return receipt is required before inspection outcomes.",
      stockRestored: false,
      refundEligible: false,
      refunded: false,
      inventoryWrite: false,
      financialWrite: false,
      gates: describeReturnsLifecycleGates(),
    };
  }
  if (!RETURN_INSPECTION_OUTCOMES.includes(outcome)) {
    return {
      ok: false,
      code: "INSPECTION_OUTCOME_INVALID",
      message: "Inspection outcome must be accepted, damaged, incomplete, or rejected.",
      stockRestored: false,
      refundEligible: false,
      gates: describeReturnsLifecycleGates(),
    };
  }
  const refundEligible = outcome === "accepted" && input.refundApproved !== true;
  return {
    ok: true,
    outcome,
    physicalReceived: true,
    inspectionComplete: true,
    refundEligible: outcome === "accepted",
    refundApproved: input.refundApproved === true,
    refunded: false,
    stockRestored: false,
    inventoryWriteEnabled: DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED === true,
    financialWriteEnabled: DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED === true,
    requiresSeparateRefundStep: refundEligible || outcome === "accepted",
    requiresSeparateInventoryStep: outcome === "accepted",
    razorpayUntouched: true,
    busyAccountsUntouched: true,
    gates: describeReturnsLifecycleGates(),
  };
}

export function describeF80AdminSections() {
  const gates = describeReturnsLifecycleGates();
  return Object.freeze([
    {
      id: "cancellation",
      title: "Cancellation",
      liveEnabled: gates.cancellationExecutionEnabled,
      disabledReason: gates.cancellationExecutionEnabled ? "" : "Cancellation execution gate is closed.",
    },
    {
      id: "ndr",
      title: "NDR cases and actions",
      liveEnabled: gates.ndrExecutionEnabled,
      disabledReason: gates.ndrExecutionEnabled ? "" : "NDR execution gate is closed. Documented actions available as preview only. Submission acknowledgement is not final success.",
    },
    {
      id: "rto",
      title: "RTO shipments",
      liveEnabled: false,
      disabledReason: "RTO is tracking-derived. Stock restoration and refunds stay off until inspection + separate approval.",
    },
    {
      id: "returns",
      title: "Customer return requests",
      liveEnabled: false,
      disabledReason: "Return request persistence/execution stays preview-only.",
    },
    {
      id: "reverse",
      title: "Reverse pickup",
      liveEnabled: gates.reverseExecutionEnabled,
      disabledReason: gates.reverseExecutionEnabled ? "" : "Reverse provider execution gate is closed.",
    },
    {
      id: "inspection",
      title: "Return inspection",
      liveEnabled: false,
      disabledReason: "Physical receipt and item-wise inspection are recorded separately. Refund and stock restoration stay independently gated.",
    },
    {
      id: "refund",
      title: "Return refunds",
      liveEnabled: gates.refundExecutionEnabled,
      disabledReason: gates.refundExecutionEnabled ? "" : "Refund runtime stays OFF until separately approved. Razorpay acknowledgement is not a completed refund until reconciliation.",
    },
    {
      id: "stock",
      title: "Stock restoration",
      liveEnabled: gates.stockExecutionEnabled,
      disabledReason: gates.stockExecutionEnabled ? "" : "Stock restoration runtime stays OFF. RTO or delivery status does not restore stock.",
    },
  ]);
}

export function consolidateReturnsPreview(body = {}) {
  const ndr = body.ndr ? previewNdrOperation(body.ndr) : null;
  const rto = refineRtoPhase(body.tracking || body.rto || {});
  const reverse = previewReversePickupOperation(body.reverse || {});
  const inspection = body.inspection ? previewReturnInspection(body.inspection) : null;
  const cancellation = body.cancellation ? previewCancellationOperation(body.cancellation) : null;
  const cost = returnExpense(body.cost || {});
  return {
    ndr,
    rto,
    reverse,
    inspection,
    cancellation,
    cost,
    sections: describeF80AdminSections(),
    gates: describeReturnsLifecycleGates(),
    contracts: {
      ndr: DOCUMENTED_NDR_CONTRACT,
      cancellation: DOCUMENTED_CANCELLATION_CONTRACT,
      reverseBooking: { ...DOCUMENTED_REVERSE_CONTRACT, verified: DOCUMENTED_REVERSE_CONTRACT.responseContractVerified === true, executionEnabled: false },
    },
    providerRequest: false,
    stockRestored: false,
    refunded: false,
    changesOrder: false,
    changesPayment: false,
    changesAccounts: false,
  };
}

// Re-export classifiers used by tests/UI.
export {
  buildNdrAction,
  classifyNdrResponse,
  classifyNdrStatusResponse,
  classifyReverseCreateResponse,
  classifyRto,
  lookupNdrStatus,
  returnExpense,
  reverseEligibility,
};
