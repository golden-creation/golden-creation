import PDFDocument from "pdfkit";
import { delhiveryRequest } from "./delhivery-client.js";

export const PACKING_SLIP_PATH = "/api/p/packing_slip";
export const MAX_LABEL_BYTES = 1_000_000;
export const PRINT_SIZES = new Set(["A4", "4x6"]);

function clean(value) {
  return String(value ?? "").trim();
}

export function labelEligibility(shipment = {}) {
  const blocks = [];
  if (clean(shipment.deliveryMethod).toLowerCase() === "porter") blocks.push("Porter shipments cannot use a Delhivery label.");
  if (clean(shipment.bookingStatus) === "cancelled") blocks.push("A cancelled shipment cannot be labelled.");
  else if (clean(shipment.bookingStatus) === "reconciliation_required" || shipment.unresolvedAttempt) blocks.push("An unresolved booking attempt blocks the label.");
  else if (clean(shipment.bookingStatus) !== "booked") blocks.push("A confirmed booking is required.");
  else if (!clean(shipment.awbNumber)) blocks.push("A confirmed AWB is required.");
  return { eligible: blocks.length === 0, blocks };
}

export function renderTestLabel(shipment, { printSize = "A4" } = {}) {
  if (!PRINT_SIZES.has(printSize)) throw Object.assign(new Error("Print size must be A4 or 4x6."), { code: "LABEL_SIZE_INVALID" });
  const decision = labelEligibility(shipment);
  return {
    testOnly: true,
    providerDocument: false,
    printSize,
    eligible: decision.eligible,
    warnings: decision.blocks,
    awb: clean(shipment.awbNumber),
    barcode: "Provider barcode was not supplied.",
    sender: clean(shipment.pickupLocation),
    receiver: {
      name: clean(shipment.customerName),
      address: clean(shipment.address),
      phone: clean(shipment.mobile),
    },
    paymentMode: clean(shipment.paymentMode),
    codAmount: Number(shipment.codAmount || 0),
    changesOrder: false,
  };
}

export function renderMockLabelPdf(shipment) {
  const decision = labelEligibility(shipment);
  if (!decision.eligible) return Promise.reject(Object.assign(new Error(decision.blocks[0]), { code: "LABEL_INELIGIBLE" }));
  if (!clean(shipment.awbNumber).startsWith("MOCK-")) return Promise.reject(Object.assign(new Error("Only a mock AWB can print this test label."), { code: "MOCK_AWB_REQUIRED" }));
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, compress: false });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.fontSize(16).text("Golden Creation");
    doc.fontSize(13).text("INTERNAL TEST SHIPPING LABEL");
    doc.fontSize(10).text("MOCK AWB. This is not a Delhivery label.");
    doc.fontSize(12).text("TEST ONLY — NOT FOR COURIER DISPATCH");
    doc.moveDown();
    doc.text(`Mock AWB: ${shipment.awbNumber}`);
    doc.text(`Order: ${shipment.orderNumber}`);
    doc.text(`Pickup: ${shipment.pickupLocation}`);
    doc.text(`Receiver: ${shipment.customerName}`);
    doc.text(`${shipment.address || ""} ${shipment.city || ""} ${shipment.state || ""} ${shipment.pin || ""}`);
    doc.text(`Phone: ${shipment.mobile || ""}`);
    doc.text(`Payment: ${shipment.paymentMode} COD ${shipment.codAmount}`);
    doc.text(`Packed weight: ${shipment.packedWeightGrams} g`);
    doc.end();
  });
}

export async function fetchPackingSlip(awb, options = {}) {
  const waybill = clean(awb);
  if (!waybill) throw Object.assign(new Error("A confirmed AWB is required."), { code: "AWB_MISSING" });
  const limitedFetch = async (url, init) => {
    const address = String(url);
    if (/token=/i.test(address)) throw Object.assign(new Error("A label URL cannot carry an API token."), { code: "LABEL_URL_REJECTED" });
    const response = await options.fetchImpl(url, init);
    const text = await response.text();
    if (text.length > MAX_LABEL_BYTES) throw Object.assign(new Error("The provider label response is too large."), { code: "LABEL_TOO_LARGE" });
    return { ok: response.ok, status: response.status, text: async () => text };
  };
  const response = await delhiveryRequest({
    env: options.env,
    path: PACKING_SLIP_PATH,
    method: "GET",
    query: { wbns: waybill },
    fetchImpl: limitedFetch,
  });
  const body = response.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Delhivery returned an invalid label response."), { code: "LABEL_INVALID" });
  }
  return { waybill, providerDocument: true, body, token: undefined };
}

export function buildInternalManifest(shipments, { preparedBy = "", reference = "", createdAt = new Date().toISOString(), testOnly = false } = {}) {
  const rows = Array.isArray(shipments) ? shipments : [];
  if (rows.length < 1) throw Object.assign(new Error("Select at least one shipment."), { code: "MANIFEST_EMPTY" });
  const awbs = new Set();
  const pickups = new Set();
  const modes = new Set();
  const entries = [];
  for (const shipment of rows) {
    const decision = labelEligibility(shipment);
    if (!decision.eligible) throw Object.assign(new Error(decision.blocks[0]), { code: "MANIFEST_INELIGIBLE" });
    if (shipment.activeManifest) throw Object.assign(new Error("This shipment is already on an active handover manifest."), { code: "MANIFEST_DUPLICATE" });
    const awb = clean(shipment.awbNumber);
    if (testOnly && !awb.startsWith("MOCK-")) throw Object.assign(new Error("The test manifest accepts mock AWBs only."), { code: "MANIFEST_TEST_ONLY" });
    if (!testOnly && awb.startsWith("MOCK-")) throw Object.assign(new Error("A mock AWB cannot enter a dispatch manifest."), { code: "MOCK_AWB_BLOCKED" });
    if (awbs.has(awb)) throw Object.assign(new Error("The same AWB cannot appear twice."), { code: "MANIFEST_DUPLICATE_AWB" });
    awbs.add(awb);
    pickups.add(clean(shipment.pickupLocation));
    modes.add(clean(shipment.shippingMode).toLowerCase());
    entries.push({
      shipmentId: shipment.id,
      orderNumber: clean(shipment.orderNumber),
      parcelReference: clean(shipment.parcelReference),
      awb,
      shippingMode: clean(shipment.shippingMode),
      paymentMode: clean(shipment.paymentMode),
      codAmount: Number(shipment.codAmount || 0),
      packedWeightGrams: Number(shipment.packedWeightGrams || 0),
      city: clean(shipment.city),
      state: clean(shipment.state),
      pin: clean(shipment.pin),
    });
  }
  if (pickups.size > 1) throw Object.assign(new Error("A handover manifest cannot mix pickup locations."), { code: "MANIFEST_PICKUP_MISMATCH" });
  if (modes.size > 1) throw Object.assign(new Error("A handover manifest cannot mix Surface and Express."), { code: "MANIFEST_MODE_MISMATCH" });
  const orders = new Set(entries.map((entry) => entry.orderNumber));
  return {
    manifestReference: clean(reference) || `GC-MF-${createdAt.replace(/\W/g, "").slice(0, 14)}`,
    createdAt,
    pickupLocation: [...pickups][0],
    shippingMode: [...modes][0],
    entries,
    totalOrders: orders.size,
    totalParcels: entries.length,
    totalPackedWeightGrams: entries.reduce((sum, entry) => sum + entry.packedWeightGrams, 0),
    totalCodAmount: Math.round(entries.reduce((sum, entry) => sum + entry.codAmount, 0) * 100) / 100,
    preparedBy: clean(preparedBy),
    acknowledgement: "Courier handover acknowledgement is blank until the courier signs.",
    marksDispatched: false,
    providerManifest: false,
  };
}
