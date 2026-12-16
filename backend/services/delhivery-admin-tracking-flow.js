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
  requestProviderTracking,
} from "./delhivery-shipment-lifecycle.js";
import { mapProviderStatusToLifecycleEvent } from "./delhivery-tracking-scheduler.js";
import { createTrackingShipmentRepository } from "./delhivery-tracking-repository.js";

function clean(value) {
  return String(value ?? "").trim();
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

  let persisted = false;
  let duplicateProtected = false;
  if (deps.trackingPersistEnabled === true && deps.repository) {
    const before = await deps.repository.loadExistingEvents(awb);
    const beforeCount = Array.isArray(before) ? before.length : 0;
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

  let orderSync = { applied: false, code: "ORDER_STATUS_SYNC_DISABLED" };
  if (deps.orderStatusSyncEnabled === true) {
    try {
      const event = mapProviderStatusToLifecycleEvent(tracked.statusType, tracked.rawStatus);
      let order = null;
      if (deps.repository && typeof deps.repository.loadOrderByAwb === "function") {
        order = await deps.repository.loadOrderByAwb(awb);
      }
      const preview = lifecyclePreview({
        event,
        order: {
          orderStatus: order?.orderStatus || shipment.orderStatus || shipment.order_status || "Processing",
          deliveryMethod: order?.deliveryMethod || shipment.deliveryMethod || shipment.delivery_method,
          codDue: order?.codDue ?? shipment.codDue ?? shipment.cod_due,
        },
        parcels: Array.isArray(order?.parcels) && order.parcels.length
          ? order.parcels
          : [{ status: String(tracked.statusType || "").toUpperCase() === "DL" ? "delivered" : "in_transit" }],
      });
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
    } catch (error) {
      orderSync = { applied: false, code: clean(error?.code) || "ORDER_STATUS_SYNC_FAILED" };
    }
  }

  return {
    ok: true,
    httpStatus: 200,
    orderNumber: shipment.orderNumber || shipment.order_number,
    awb,
    currentStatus: tracked.rawStatus || "",
    statusType: tracked.statusType || "",
    lastUpdate: tracked.scannedAt || "",
    timeline: Array.isArray(tracked.events) ? tracked.events : [],
    providerRequest: tracked.providerRequest === true,
    providerRefresh: tracked.providerRequest === true,
    mock: false,
    liveFetch: true,
    storedTracking: persisted === true,
    persisted,
    duplicateProtected,
    changesOrder: orderSync?.applied === true,
    orderSync,
    trackingPersistEnabled: deps.trackingPersistEnabled === true,
    orderStatusSyncEnabled: deps.orderStatusSyncEnabled === true,
  };
}
