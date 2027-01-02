/**
 * STEP 29-F55 / F72 — Manual live tracking fetch composition.
 * Keeps mock preview separate. Persist and order-status sync follow lifecycle
 * effective gates (source open; closed by DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED).
 */

import {
  ISOLATED_FAKE_LIFECYCLE,
  applyLifecycleStatusChange,
  isOrderStatusSyncEnabled,
  isTrackingPersistEnabled,
  lifecyclePreview,
} from "./delhivery-lifecycle.js";
import {
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
  describeDocumentedTrackingStatus,
  requestProviderTracking,
} from "./delhivery-shipment-lifecycle.js";
import { mapProviderStatusToLifecycleEvent } from "./delhivery-tracking-scheduler.js";
import { createTrackingShipmentRepository } from "./delhivery-tracking-repository.js";
import { applyTrackingEvents } from "./delhivery-tracking.js";
import {
  classifyProviderTrackingStatus,
  detectDeliveredTrackingConflict,
} from "./delhivery-tracking-classification.js";

function clean(value) {
  return String(value ?? "").trim();
}

function normalizeStoredEvents(events = []) {
  return (Array.isArray(events) ? events : []).map((event) => ({
    awb: clean(event.awb || event.awbNumber || event.awb_number),
    rawStatus: clean(event.rawStatus || event.status || event.raw_status),
    status: clean(event.rawStatus || event.status || event.raw_status),
    statusType: clean(event.statusType || event.status_type),
    scannedAt: clean(event.scannedAt || event.scanned_at),
    location: clean(event.location),
  })).filter((event) => event.rawStatus || event.statusType);
}

/**
 * Builds a stored-tracking view from persisted events. Never calls the provider.
 */
export function buildStoredTrackingResponse({
  shipment = {},
  events = [],
  orderStatus = "",
} = {}) {
  const normalized = normalizeStoredEvents(events);
  const merged = applyTrackingEvents([], normalized.map((event) => ({
    awb: event.awb || clean(shipment.awbNumber || shipment.awb_number),
    rawStatus: event.rawStatus,
    statusType: event.statusType,
    scannedAt: event.scannedAt,
    location: event.location,
  })));
  const timeline = (Array.isArray(merged.events) ? merged.events : normalized).map((event) => ({
    awb: clean(event.awb),
    rawStatus: clean(event.rawStatus),
    status: clean(event.rawStatus || event.status),
    statusType: clean(event.statusType),
    scannedAt: clean(event.scannedAt),
    location: clean(event.location),
  }));
  const latest = merged.current || {};
  const rawStatus = clean(latest.rawStatus);
  const statusType = clean(latest.statusType || shipment.providerStatus || shipment.provider_status);
  const classified = classifyProviderTrackingStatus(statusType, rawStatus, {
    shipmentType: shipment.shipmentType || shipment.shipment_type,
  });
  const described = describeDocumentedTrackingStatus(rawStatus, statusType);
  let sawDelivered = false;
  for (const event of timeline) {
    const eventClass = classifyProviderTrackingStatus(event.statusType, event.rawStatus, {
      shipmentType: shipment.shipmentType || shipment.shipment_type,
    });
    if (eventClass.customerDelivered) sawDelivered = true;
  }
  const previousDelivered = [...timeline].reverse().find((event) => (
    classifyProviderTrackingStatus(event.statusType, event.rawStatus).customerDelivered
  )) || {};
  const conflict = detectDeliveredTrackingConflict({
    orderStatus,
    previousStatusType: sawDelivered ? (previousDelivered.statusType || "DL") : "",
    previousRawStatus: sawDelivered ? (previousDelivered.rawStatus || "Delivered") : "",
    currentStatusType: statusType,
    currentRawStatus: rawStatus,
    context: { shipmentType: shipment.shipmentType || shipment.shipment_type },
  });
  const reconciliationRequired = conflict.reconciliationRequired === true
    || classified.reviewRequired === true
    || described.reconciliationRequired === true
    || (sawDelivered && classified.customerDelivered !== true);
  return {
    ok: true,
    orderNumber: shipment.orderNumber || shipment.order_number,
    awb: clean(shipment.awbNumber || shipment.awb_number),
    currentStatus: rawStatus || statusType || "",
    statusType,
    displayStatus: described.displayStatus,
    lastUpdate: latest.scannedAt || shipment.lastUpdate || "",
    timeline,
    storedTracking: true,
    liveFetch: false,
    providerRefresh: false,
    providerRequest: false,
    mock: false,
    classification: classified.classification,
    customerDelivered: classified.customerDelivered === true,
    reviewRequired: classified.reviewRequired === true,
    reconciliationRequired,
    reconciliationReason: conflict.reason || classified.reason || "",
    reversesOrder: false,
    reversesPayment: false,
    reversesInventory: false,
    returnInProgress: described.returnInProgress === true,
    cancellationConfirmed: false,
    ndr: classified.classification === "ndr",
    rto: classified.classification === "rto",
  };
}

/**
 * Production manual tracking dependency composition.
 */
export function buildProductionManualTrackingDeps({
  env = process.env,
  query,
  providerTransport,
  trackingExecutionEnabled = DELHIVERY_TRACKING_EXECUTION_ENABLED,
  trackingPersistEnabled = isTrackingPersistEnabled(env),
  orderStatusSyncEnabled = isOrderStatusSyncEnabled(env),
  updateOrderStatus,
} = {}) {
  const repository = typeof query === "function" ? createTrackingShipmentRepository(query) : null;
  return {
    env,
    query,
    providerTransport,
    trackingExecutionEnabled: trackingExecutionEnabled === true,
    trackingPersistEnabled: trackingPersistEnabled === true,
    orderStatusSyncEnabled: orderStatusSyncEnabled === true,
    repository,
    updateOrderStatus: typeof updateOrderStatus === "function"
      ? updateOrderStatus
      : undefined,
  };
}

/**
 * Fetch live provider tracking for a persisted real AWB.
 * Persistence and order sync follow deps (production defaults = effective lifecycle gates).
 */
export async function runManualLiveTracking(shipment, deps = {}) {
  const awb = clean(shipment?.awbNumber || shipment?.awb_number);
  if (!shipment || !Number(shipment.id)) {
    return {
      ok: false,
      httpStatus: 404,
      code: "SHIPMENT_NOT_FOUND",
      providerRequest: false,
      mock: false,
      liveFetch: true,
      persisted: false,
      changesOrder: false,
    };
  }
  if (!awb || awb.startsWith("MOCK-")) {
    return {
      ok: false,
      httpStatus: 422,
      code: "LIVE_TRACKING_REQUIRES_REAL_AWB",
      message: "Fetch Live Tracking requires a persisted real AWB.",
      providerRequest: false,
      mock: false,
      liveFetch: true,
      persisted: false,
      changesOrder: false,
    };
  }

  if (deps.trackingExecutionEnabled !== true) {
    return {
      ok: false,
      httpStatus: 409,
      code: "TRACKING_EXECUTION_DISABLED",
      message: "Manual live tracking execution is disabled.",
      providerRequest: false,
      mock: false,
      liveFetch: true,
      persisted: false,
      changesOrder: false,
      orderNumber: shipment.orderNumber || shipment.order_number,
      awb,
    };
  }

  const tracked = await requestProviderTracking({
    id: Number(shipment.id),
    orderId: shipment.orderId || shipment.order_id,
    orderNumber: shipment.orderNumber || shipment.order_number,
    awbNumber: awb,
    bookingStatus: shipment.bookingStatus || shipment.booking_status,
  }, {
    authorizedExecution: true,
    env: deps.env,
    fetchImpl: deps.providerTransport,
  });

  if (!tracked.ok) {
    return {
      ok: false,
      httpStatus: tracked.code === "TRACKING_EXECUTION_DISABLED" ? 409 : 422,
      code: tracked.code || "TRACKING_UNAVAILABLE",
      message: "Provider tracking is unavailable.",
      providerRequest: tracked.providerRequest === true,
      mock: false,
      liveFetch: true,
      persisted: false,
      changesOrder: false,
      orderNumber: shipment.orderNumber || shipment.order_number,
      awb,
    };
  }

  const beforeEvents = deps.repository && typeof deps.repository.loadExistingEvents === "function"
    ? await deps.repository.loadExistingEvents(awb)
    : [];
  let persisted = false;
  let duplicateProtected = false;
  if (deps.trackingPersistEnabled === true && deps.repository) {
    const beforeCount = Array.isArray(beforeEvents) ? beforeEvents.length : 0;
    await deps.repository.persistEvents({
      awb,
      events: Array.isArray(tracked.events) ? tracked.events : [],
    });
    const after = await deps.repository.loadExistingEvents(awb);
    const afterCount = Array.isArray(after) ? after.length : 0;
    persisted = true;
    duplicateProtected = afterCount === beforeCount
      && Array.isArray(tracked.events)
      && tracked.events.length > 0;
  }

  const mergedLive = applyTrackingEvents(
    Array.isArray(beforeEvents) ? beforeEvents : [],
    Array.isArray(tracked.events) ? tracked.events : [],
  );
  const currentType = mergedLive.current?.statusType || tracked.statusType;
  const currentRaw = mergedLive.current?.rawStatus || tracked.rawStatus;
  const classified = classifyProviderTrackingStatus(currentType, currentRaw, {
    shipmentType: shipment.shipmentType || shipment.shipment_type,
    returnedDate: tracked.returnedDate,
  });
  let order = null;
  if (deps.repository && typeof deps.repository.loadOrderByAwb === "function") {
    order = await deps.repository.loadOrderByAwb(awb);
  }
  const previousEvents = Array.isArray(beforeEvents) ? beforeEvents : [];
  const previousLatest = previousEvents.length
    ? applyTrackingEvents(previousEvents, []).current
    : {};
  const conflict = detectDeliveredTrackingConflict({
    orderStatus: order?.orderStatus || shipment.orderStatus || shipment.order_status,
    previousStatusType: previousLatest.statusType || shipment.providerStatus || shipment.provider_status,
    previousRawStatus: previousLatest.rawStatus || "",
    currentStatusType: currentType,
    currentRawStatus: currentRaw,
    context: {
      shipmentType: shipment.shipmentType || shipment.shipment_type,
      returnedDate: tracked.returnedDate,
    },
  });

  let orderSync = { applied: false, code: "ORDER_STATUS_SYNC_DISABLED" };
  if (deps.orderStatusSyncEnabled === true) {
    try {
      const event = mapProviderStatusToLifecycleEvent(currentType, currentRaw, {
        shipmentType: shipment.shipmentType || shipment.shipment_type,
        returnedDate: tracked.returnedDate,
      });
      const preview = lifecyclePreview({
        event,
        order: {
          orderStatus: order?.orderStatus || shipment.orderStatus || shipment.order_status || "Processing",
          deliveryMethod: order?.deliveryMethod || shipment.deliveryMethod || shipment.delivery_method,
          codDue: order?.codDue ?? shipment.codDue ?? shipment.cod_due,
        },
        parcels: Array.isArray(order?.parcels) && order.parcels.length
          ? order.parcels.map((parcel) => (
            clean(parcel.awb) && clean(parcel.awb) === awb
              ? { ...parcel, status: classified.customerDelivered ? "delivered" : (parcel.status || "in_transit") }
              : parcel
          ))
          : [{ status: classified.customerDelivered ? "delivered" : "in_transit" }],
      });
      if (event === "delivered" && (order?.parcelsUnknown === true || !Array.isArray(order?.parcels) || order.parcels.length === 0)) {
        orderSync = {
          applied: false,
          code: "TRACKING_PARCELS_UNKNOWN",
          changesOrder: false,
          proposedStatus: null,
        };
      } else if (classified.reviewRequired === true || (conflict.reconciliationRequired && String(order?.orderStatus || shipment.orderStatus || "") === "Delivered")) {
        orderSync = {
          applied: false,
          code: "TRACKING_RECONCILIATION_REQUIRED",
          changesOrder: false,
          proposedStatus: null,
        };
      } else {
        const updater = typeof deps.updateOrderStatus === "function"
          ? deps.updateOrderStatus
          : (deps.repository && order
            ? (status) => deps.repository.updateOrderStatus({ order, status })
            : undefined);
        orderSync = await applyLifecycleStatusChange(preview, {
          isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
          syncEnabledOverride: true,
          updateOrderStatus: updater,
        });
      }
    } catch (error) {
      orderSync = { applied: false, code: clean(error?.code) || "ORDER_STATUS_SYNC_FAILED" };
    }
  }

  return {
    ok: true,
    httpStatus: 200,
    orderNumber: shipment.orderNumber || shipment.order_number,
    awb,
    currentStatus: currentRaw || tracked.rawStatus || "",
    statusType: currentType || tracked.statusType || "",
    lastUpdate: mergedLive.current?.scannedAt || tracked.scannedAt || "",
    timeline: Array.isArray(mergedLive.events) && mergedLive.events.length
      ? mergedLive.events
      : (Array.isArray(tracked.events) ? tracked.events : []),
    providerRequest: tracked.providerRequest === true,
    providerRefresh: tracked.providerRequest === true,
    mock: false,
    liveFetch: true,
    storedTracking: persisted === true,
    persisted,
    duplicateProtected,
    changesOrder: orderSync?.applied === true,
    orderSync,
    classification: classified.classification,
    customerDelivered: classified.customerDelivered === true,
    reviewRequired: classified.reviewRequired === true,
    reconciliationRequired: conflict.reconciliationRequired === true,
    reconciliationReason: conflict.reason || classified.reason || "",
    reversesOrder: false,
    reversesPayment: false,
    reversesInventory: false,
    trackingPersistEnabled: deps.trackingPersistEnabled === true,
    orderStatusSyncEnabled: deps.orderStatusSyncEnabled === true,
  };
}
