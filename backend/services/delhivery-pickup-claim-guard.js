/**
 * Keeps cancellation from invalidating an active pickup claim.
 * Callers must already hold a row lock that pickup claiming also takes:
 * the shipment row, or the order row.
 */

const clean = (value) => String(value ?? "").trim();

export const CANCELLATION_PICKUP_CONFLICT_CODE = "CANCELLATION_PICKUP_CLAIM_ACTIVE";

// Mirrors pickup eligibility: only claims that never reached the provider,
// or were confirmed absent, are released. Unknown statuses count as active.
const CLAIM_SQL = `SELECT pr.id, pr.request_reference, pr.request_status,
       (SELECT COUNT(*) FROM delhivery_pickup_attempts pa
         WHERE pa.pickup_request_id = pr.id AND pa.error_code LIKE 'PICKUP_DUPLICATE%') AS provider_duplicates
  FROM delhivery_pickup_shipments ps
  JOIN delhivery_pickup_requests pr ON pr.id = ps.pickup_request_id`;

function isActiveClaim(row) {
  const status = clean(row?.request_status);
  if (status === "resolved_absent") return false;
  if (status === "failed") return Number(row.provider_duplicates) > 0;
  return true;
}

async function findActiveClaim(query, where, id) {
  let rows;
  try {
    rows = await query(`${CLAIM_SQL} WHERE ${where} ORDER BY pr.id`, [id]);
  } catch (error) {
    // Without pickup storage no claim can exist. Every other failure is fatal.
    if (error?.code === "ER_NO_SUCH_TABLE") return null;
    throw error;
  }
  if (!Array.isArray(rows)) {
    throw Object.assign(new Error("Pickup claims could not be verified."), { code: "CANCELLATION_PICKUP_CHECK_FAILED" });
  }
  const claim = rows.find(isActiveClaim);
  return claim ? { requestReference: clean(claim.request_reference), requestStatus: clean(claim.request_status) } : null;
}

export function findActiveShipmentPickupClaim(query, shipmentId) {
  return findActiveClaim(query, "ps.shipment_id = ?", Number(shipmentId));
}

export function findActiveOrderPickupClaim(query, orderId) {
  return findActiveClaim(query, "ps.shipment_id IN (SELECT s.id FROM delhivery_shipments s WHERE s.order_id = ?)", Number(orderId));
}

export function pickupConflictMessage(claim) {
  return `Cancellation is blocked by active pickup request ${claim.requestReference} (${claim.requestStatus}). Nothing was cancelled. An authorized operator must resolve the pickup claim before cancellation.`;
}

/**
 * Pre-dispatch order cancellation is refused while a claim is active.
 * Claims stay recorded after collection, so a shipped order may still be
 * cancelled with an explicit carrier interception or received return.
 */
export async function orderCancellationPickupConflict(query, plan) {
  if (["Dispatched", "In Transit"].includes(plan.previousStatus) && plan.resolution) return null;
  const claim = await findActiveOrderPickupClaim(query, plan.orderId);
  if (!claim) return null;
  return {
    ok: false,
    statusCode: 409,
    code: CANCELLATION_PICKUP_CONFLICT_CODE,
    message: pickupConflictMessage(claim),
    pickupClaim: claim,
  };
}
