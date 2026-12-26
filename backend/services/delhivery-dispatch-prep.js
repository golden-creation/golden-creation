/**
 * B108 — Local dispatch preparation checklist.
 * Does not call Delhivery, change stock, or submit a pickup.
 */

function clean(value) {
  return String(value ?? "").trim();
}

function isMockAwb(awb) {
  return clean(awb).toUpperCase().startsWith("MOCK-");
}

/**
 * Evaluates whether a booked shipment is ready for internal handover / dispatch prep.
 * Official provider pickup and stock deduction stay outside this checklist.
 */
export function evaluateDispatchPreparation(input = {}) {
  const blocks = [];
  const awb = clean(input.awbNumber || input.awb);
  const bookingStatus = clean(input.bookingStatus || input.booking_status).toLowerCase();
  const mock = isMockAwb(awb) || input.mock === true;

  if (bookingStatus !== "booked") blocks.push({ code: "BOOKING_NOT_CONFIRMED", message: "A confirmed booked shipment is required." });
  if (!awb) blocks.push({ code: "AWB_MISSING", message: "A persisted AWB is required." });
  if (mock) blocks.push({ code: "MOCK_AWB_DISPATCH_BLOCKED", message: "A mock AWB cannot enter production dispatch preparation." });

  const labelPrinted = input.labelPrinted === true || input.officialLabelPrinted === true;
  const thermalPrinted = input.thermalLabelPrinted === true;
  const a4Printed = input.a4LabelPrinted === true;
  if (!labelPrinted && !thermalPrinted && !a4Printed) {
    blocks.push({ code: "LABEL_NOT_PRINTED", message: "Print an official A4 or thermal label before dispatch preparation." });
  }

  const manifestSaved = input.manifestSaved === true || Boolean(clean(input.manifestReference));
  if (!manifestSaved) blocks.push({ code: "MANIFEST_MISSING", message: "Save an internal handover manifest before dispatch preparation." });

  const packingFrozen = input.packingFrozen === true || input.packing_frozen === true;
  if (!packingFrozen) blocks.push({ code: "PACKING_NOT_FROZEN", message: "Packing must be frozen after booking." });

  const ready = blocks.length === 0;
  return Object.freeze({
    ready,
    blocks: Object.freeze(blocks.slice()),
    mock,
    submitsPickup: false,
    changesOrder: false,
    changesStock: false,
    providerRequest: false,
    checklist: Object.freeze({
      bookingConfirmed: bookingStatus === "booked",
      awbPersisted: Boolean(awb) && !mock,
      labelPrinted: labelPrinted || thermalPrinted || a4Printed,
      manifestSaved,
      packingFrozen,
    }),
  });
}
