import PDFDocument from "pdfkit";
import { PDFDocument as OfficialPdfDocument } from "pdf-lib";
import { lookup as dnsLookup } from "node:dns/promises";
import { delhiveryRequest } from "./delhivery-client.js";
import { assertHistoricalOrderHold } from "./delhivery-finance-guards.js";

export const PACKING_SLIP_PATH = "/api/p/packing_slip";
export const MAX_LABEL_BYTES = 1_000_000;
export const OFFICIAL_PDF_MAX_BYTES = 10 * 1024 * 1024;
export const PRINT_SIZES = new Set(["A4", "4x6"]);
export const OFFICIAL_PDF_RESPONSE_CONTRACT_OBSERVED = true;
export const OFFICIAL_PDF_RESPONSE_CONTRACT_VERIFIED = false;
export const OFFICIAL_PDF_STORAGE_HOST_OBSERVED = "express-hq-prod.s3.ap-south-1.amazonaws.com";
export const OFFICIAL_PDF_STORAGE_HOSTS_VERIFIED = true;
export const OFFICIAL_PDF_ABSENT_CONTENT_TYPE_OBSERVED = true;
export const OFFICIAL_PDF_STORAGE_DOWNLOAD_ENABLED = false;
export const VERIFIED_OFFICIAL_PDF_STORAGE_HOSTS = Object.freeze([OFFICIAL_PDF_STORAGE_HOST_OBSERVED]);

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

export function mapOfficialLabelSize(size) {
  const value = clean(size).toUpperCase().replace("×", "X");
  if (!value) return { ok: false, code: "LABEL_SIZE_INVALID" };
  if (value === "A4") {
    return { ok: true, code: "", pdfSize: "A4", printSize: "A4", documentedProviderSize: "8x11", pageDimensionsVerified: false };
  }
  if (value === "4R" || value === "4X6") {
    return { ok: true, code: "", pdfSize: "4R", printSize: "4x6", documentedProviderSize: "4x6", pageDimensionsVerified: false };
  }
  return { ok: false, code: "LABEL_SIZE_INVALID" };
}

export function officialPdfRequestQuery(awb, size) {
  const mapped = mapOfficialLabelSize(size);
  if (!mapped.ok) return mapped;
  const waybill = clean(awb);
  if (!waybill) return { ok: false, code: "AWB_MISSING" };
  return {
    ok: true,
    code: "",
    query: { wbns: waybill, pdf: "true", pdf_size: mapped.pdfSize },
    pdfSize: mapped.pdfSize,
    printSize: mapped.printSize,
    pageDimensionsVerified: false,
  };
}

function httpsUrlsIn(value, found = []) {
  if (typeof value === "string" && /^https:\/\//i.test(value.trim())) found.push(value.trim());
  else if (Array.isArray(value)) value.forEach((item) => httpsUrlsIn(item, found));
  else if (value && typeof value === "object") Object.values(value).forEach((item) => httpsUrlsIn(item, found));
  return found;
}

export function parseOfficialPdfLabelResponse(body, awb, options = {}) {
  if (options.status != null && (Number(options.status) < 200 || Number(options.status) >= 300)) {
    return { ok: false, code: "LABEL_HTTP_ERROR", providerUrl: "" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, code: "LABEL_INVALID", providerUrl: "" };
  }
  if (OFFICIAL_PDF_RESPONSE_CONTRACT_OBSERVED !== true) {
    return { ok: false, code: "LABEL_PDF_CONTRACT_UNVERIFIED", providerUrl: "" };
  }
  const waybill = clean(awb);
  if (!waybill) return { ok: false, code: "AWB_MISSING", providerUrl: "" };
  if (waybill.startsWith("MOCK-")) return { ok: false, code: "MOCK_AWB_REAL_LABEL_REJECTED", providerUrl: "" };
  if (!Array.isArray(body.packages)) return { ok: false, code: "LABEL_INVALID", providerUrl: "" };
  if (Number(body.packages_found) !== 1 || body.packages.length !== 1) {
    return { ok: false, code: body.packages.length > 1 ? "LABEL_PACKAGES_AMBIGUOUS" : "LABEL_PDF_URL_MISSING", providerUrl: "" };
  }
  const match = body.packages[0];
  if (!match || typeof match !== "object" || Array.isArray(match)) return { ok: false, code: "LABEL_INVALID", providerUrl: "" };
  const observedAwb = clean(match.wbn);
  if (!observedAwb) return { ok: false, code: "LABEL_AWB_MISMATCH", providerUrl: "" };
  if (observedAwb !== waybill) return { ok: false, code: "LABEL_AWB_MISMATCH", providerUrl: "" };
  const providerUrl = clean(match.pdf_download_link);
  if (!providerUrl) return { ok: false, code: "LABEL_PDF_URL_MISSING", providerUrl: "" };
  let parsed;
  try {
    parsed = new URL(providerUrl);
  } catch {
    return { ok: false, code: "LABEL_URL_REJECTED", providerUrl: "" };
  }
  if (parsed.protocol !== "https:") return { ok: false, code: "LABEL_URL_REJECTED", providerUrl: "" };
  const candidates = [...new Set(httpsUrlsIn(body))];
  if (candidates.length !== 1 || candidates[0] !== providerUrl) {
    return { ok: false, code: "LABEL_URL_AMBIGUOUS", providerUrl: "" };
  }
  return {
    ok: true,
    code: "",
    providerUrl,
    waybill,
    packagesFound: 1,
    pdfEncoding: match.pdf_encoding === undefined ? "" : match.pdf_encoding,
    pdfEncodingAuthorizesLabel: false,
    observedContract: true,
    universalContractVerified: OFFICIAL_PDF_RESPONSE_CONTRACT_VERIFIED === true,
  };
}

function ipv4Parts(value) {
  const parts = String(value || "").split(".");
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return numbers;
}

export function normalizeNetworkAddress(value) {
  const host = clean(value).toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  return mapped ? mapped[1] : host;
}

export function isUnsafeNetworkAddress(value) {
  const host = normalizeNetworkAddress(value);
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "metadata.google.internal") return true;
  const ipv4 = ipv4Parts(host);
  if (ipv4) {
    const [a, b, c] = ipv4;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    return false;
  }
  if (host === "::1" || host === "::") return true;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:") || host.startsWith("ff")) return true;
  if (host.startsWith("2001:db8:") || host.startsWith("2001:db8")) return true;
  return false;
}

export function observedOfficialPdfPath(awb) {
  return `/packing-slip/${clean(awb)}.pdf`;
}

function rawPathname(value) {
  const text = clean(value);
  const scheme = text.indexOf("://");
  if (scheme < 0) return "";
  const start = text.indexOf("/", scheme + 3);
  if (start < 0) return "/";
  const endCandidates = [text.indexOf("?", start), text.indexOf("#", start)].filter((index) => index >= 0);
  const end = endCandidates.length ? Math.min(...endCandidates) : text.length;
  return text.slice(start, end);
}

function hostAllowed(hostname, allowlist) {
  const host = clean(hostname).toLowerCase();
  return allowlist.some((entry) => {
    const allowed = typeof entry === "string" ? { hostname: entry } : entry || {};
    return clean(allowed.hostname).toLowerCase() === host;
  });
}

function pathAllowed(pathname, hostname, allowlist) {
  const host = clean(hostname).toLowerCase();
  const entry = allowlist.find((item) => clean((typeof item === "string" ? { hostname: item } : item || {}).hostname).toLowerCase() === host);
  const prefix = clean(typeof entry === "object" ? entry.pathPrefix : "");
  return !prefix || clean(pathname).startsWith(prefix);
}

export async function approveOfficialPdfUrl(value, options = {}) {
  const awb = clean(options.awb);
  if (!awb || awb.startsWith("MOCK-")) return { ok: false, code: awb.startsWith("MOCK-") ? "MOCK_AWB_REAL_LABEL_REJECTED" : "AWB_MISSING" };
  const original = clean(value);
  let url;
  try {
    url = new URL(original);
  } catch {
    return { ok: false, code: "LABEL_URL_REJECTED" };
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    return { ok: false, code: "LABEL_URL_REJECTED" };
  }
  if (url.port && url.port !== "443") return { ok: false, code: "LABEL_URL_REJECTED" };
  if (url.hostname !== OFFICIAL_PDF_STORAGE_HOST_OBSERVED) return { ok: false, code: "LABEL_URL_REJECTED" };
  const rawPath = rawPathname(original);
  const expectedPath = observedOfficialPdfPath(awb);
  if (rawPath !== expectedPath || url.pathname !== expectedPath) return { ok: false, code: "LABEL_URL_REJECTED" };
  if (rawPath.includes("..") || rawPath.includes("//") || /%2e|%2f|%5c/i.test(rawPath)) {
    return { ok: false, code: "LABEL_URL_REJECTED" };
  }
  if (isUnsafeNetworkAddress(url.hostname)) return { ok: false, code: "LABEL_URL_REJECTED" };
  const resolver = typeof options.lookup === "function" ? options.lookup : (host) => dnsLookup(host, { all: true });
  let records;
  try {
    records = await resolver(url.hostname);
  } catch {
    return { ok: false, code: "LABEL_STORAGE_DNS_FAILED" };
  }
  const addresses = (Array.isArray(records) ? records : [records]).map((item) => normalizeNetworkAddress(item?.address || item)).filter(Boolean);
  if (!addresses.length || addresses.some((address) => isUnsafeNetworkAddress(address))) {
    return { ok: false, code: "LABEL_URL_REJECTED" };
  }
  const queryIndex = original.indexOf("?");
  const preserved = queryIndex >= 0
    ? `https://${OFFICIAL_PDF_STORAGE_HOST_OBSERVED}${expectedPath}${original.slice(queryIndex)}`
    : `https://${OFFICIAL_PDF_STORAGE_HOST_OBSERVED}${expectedPath}`;
  return {
    ok: true,
    code: "",
    url: preserved,
    hostname: OFFICIAL_PDF_STORAGE_HOST_OBSERVED,
    pathname: expectedPath,
    addresses,
    pinnedAddress: addresses[0],
    storageDownloadEnabled: OFFICIAL_PDF_STORAGE_DOWNLOAD_ENABLED === true,
  };
}

export function officialPdfContentTypeState(contentType) {
  const type = clean(contentType).toLowerCase();
  if (!type) return "absent";
  if (/^application\/pdf(?:\s*;.*)?$/.test(type)) return "application/pdf";
  return "unexpected";
}

export function validateOfficialPdfBytes(bytes, contentType, maxBytes = OFFICIAL_PDF_MAX_BYTES, expectedLength = 0, options = {}) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buffer.length > maxBytes) return { ok: false, code: "LABEL_TOO_LARGE" };
  if (buffer.length < 5) return { ok: false, code: "LABEL_PDF_INCOMPLETE" };
  if (expectedLength > 0 && buffer.length !== expectedLength) return { ok: false, code: "LABEL_PDF_INCOMPLETE" };
  const contentTypeState = officialPdfContentTypeState(contentType);
  if (contentTypeState === "unexpected") return { ok: false, code: "LABEL_CONTENT_TYPE_MISMATCH" };
  if (contentTypeState === "absent" && options.allowAbsentOfficialContentType !== true) {
    return { ok: false, code: "LABEL_CONTENT_TYPE_MISMATCH" };
  }
  if (buffer.subarray(0, 5).toString("utf8") !== "%PDF-") {
    return { ok: false, code: "LABEL_SIGNATURE_MISMATCH" };
  }
  return {
    ok: true,
    code: "",
    bytes: buffer,
    contentTypeAbsent: contentTypeState === "absent",
    signatureOnly: true,
    completePdfVerified: false,
  };
}

const OFFICIAL_PDF_PAGE_ROTATIONS = new Set([0, 90, 180, 270]);
const OFFICIAL_THERMAL_4R_POINTS = Object.freeze({ width: 288, height: 432, tolerance: 1 });
const OFFICIAL_A4_POINTS = Object.freeze({ width: 595.28, height: 841.89, tolerance: 1.5 });

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0;
}

function nearPoints(actual, expected, tolerance) {
  return Math.abs(Number(actual) - expected) <= tolerance;
}

function dimensionsMatchOfficialSize(width, height, spec) {
  return nearPoints(width, spec.width, spec.tolerance) && nearPoints(height, spec.height, spec.tolerance);
}

function requestedOfficialPdfSize(pdfSize) {
  const mapped = mapOfficialLabelSize(pdfSize);
  if (!mapped.ok) return null;
  if (mapped.pdfSize === "4R") return OFFICIAL_THERMAL_4R_POINTS;
  if (mapped.pdfSize === "A4") return OFFICIAL_A4_POINTS;
  return null;
}

function pageMatchesOfficialPdfSize(page, requested) {
  return dimensionsMatchOfficialSize(page.mediaWidthPoints, page.mediaHeightPoints, requested)
    && dimensionsMatchOfficialSize(page.cropWidthPoints, page.cropHeightPoints, requested);
}

export async function inspectOfficialPdfEngine(bytes, options = {}) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buffer.length < 5 || buffer.subarray(0, 5).toString("utf8") !== "%PDF-") {
    return { ok: false, code: "LABEL_PDF_ENGINE_INVALID" };
  }
  const settings = options && typeof options === "object" ? options : {};
  const requested = requestedOfficialPdfSize(settings.pdfSize);
  if (!requested) return { ok: false, code: "LABEL_SIZE_INVALID" };
  let document;
  try {
    document = await OfficialPdfDocument.load(buffer, { ignoreEncryption: false, updateMetadata: false });
  } catch (error) {
    const name = error && error.name ? String(error.name) : "";
    const message = error && error.message ? String(error.message) : "";
    if (name === "EncryptedPDFError" || /encrypted/i.test(message)) {
      return { ok: false, code: "LABEL_PDF_ENCRYPTED" };
    }
    return { ok: false, code: "LABEL_PDF_ENGINE_INVALID" };
  }
  if (document.isEncrypted) return { ok: false, code: "LABEL_PDF_ENCRYPTED" };
  let pageCount = 0;
  const pages = [];
  try {
    pageCount = document.getPageCount();
    if (!Number.isInteger(pageCount) || pageCount < 1) return { ok: false, code: "LABEL_PDF_ENGINE_INVALID" };
    for (let index = 0; index < pageCount; index += 1) {
      const page = document.getPage(index);
      const media = page.getMediaBox();
      const crop = page.getCropBox();
      const rotation = ((Math.round(Number(page.getRotation()?.angle || 0)) % 360) + 360) % 360;
      const entry = {
        page: index + 1,
        rotationDegrees: rotation,
        mediaWidthPoints: Number(media.width),
        mediaHeightPoints: Number(media.height),
        cropWidthPoints: Number(crop.width),
        cropHeightPoints: Number(crop.height),
      };
      if (
        !OFFICIAL_PDF_PAGE_ROTATIONS.has(rotation)
        || !finitePositive(entry.mediaWidthPoints)
        || !finitePositive(entry.mediaHeightPoints)
        || !finitePositive(entry.cropWidthPoints)
        || !finitePositive(entry.cropHeightPoints)
        || entry.cropWidthPoints - entry.mediaWidthPoints > 0.01
        || entry.cropHeightPoints - entry.mediaHeightPoints > 0.01
        || !pageMatchesOfficialPdfSize(entry, requested)
      ) {
        return { ok: false, code: "LABEL_PDF_ENGINE_INVALID" };
      }
      pages.push(entry);
    }
  } catch {
    return { ok: false, code: "LABEL_PDF_ENGINE_INVALID" };
  }
  if (pages.length !== pageCount) return { ok: false, code: "LABEL_PDF_ENGINE_INVALID" };
  return {
    ok: true,
    code: "",
    pageCount,
    pages,
    pageDimensionsVerified: true,
    completePdfVerified: true,
    barcodeVerified: false,
    brandingVerified: false,
  };
}

export function safeOfficialLabelFilename(shipmentId, pdfSize) {
  const id = String(shipmentId || "").replace(/[^A-Za-z0-9_-]/g, "");
  const mapped = mapOfficialLabelSize(pdfSize);
  const size = mapped.ok ? mapped.pdfSize : "INVALID";
  return `delhivery-label-${id || "shipment"}-${size}.pdf`;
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
    const historicalHold = assertHistoricalOrderHold(shipment);
    if (!historicalHold.ok) throw Object.assign(new Error(historicalHold.message), { code: historicalHold.code });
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
