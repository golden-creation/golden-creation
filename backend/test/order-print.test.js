import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { requireOrderAccess } from "../controllers/delhivery-admin.controller.js";
import {
  getAdminBulkOrderPrint,
  getAdminOrderPrint,
} from "../controllers/order-print.controller.js";
import {
  classifyPrintImageSource,
  loadPrintThumbnail,
} from "../services/order-print-images.js";
import {
  PRINT_FONT_FILES,
  printFontCandidates,
  renderOrderPrintPdf,
} from "../services/order-print-pdf.js";
import {
  isCatalogMutationRequest,
  isMigrationSensitiveRequest,
} from "../services/catalog-write-freeze.service.js";
import { PRINT_IMAGE_MAX_BYTES } from "../services/order-print-images.js";
import {
  ORDER_PRINT_MAX_BULK,
  loadOrderPrintBatch,
  parsePrintOrderIds,
  paymentMethodLabel,
} from "../services/order-print.service.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const routesSource = fs.readFileSync(path.join(here, "../routes/admin.routes.js"), "utf8");
const controllerSource = fs.readFileSync(path.join(here, "../controllers/order-print.controller.js"), "utf8");
const serviceSource = fs.readFileSync(path.join(here, "../services/order-print.service.js"), "utf8");

function sampleOrder(overrides = {}) {
  return {
    id: 11,
    order_number: "GC-TEST-11",
    sequential_order_no: "11",
    customer_name: "Asha Rao",
    customer_email: "asha@example.test",
    customer_phone: "9999900001",
    street_address: "12 Test Street",
    city: "Gurugram",
    state: "Haryana",
    zip_code: "122011",
    payment_method: "Full Online",
    payment_status: "Paid",
    amount_paid: 1250,
    cod_due: 0,
    cod_collected_at: null,
    delivery_method: "Standard",
    partial_advance_percent: null,
    porter_booking_reference: null,
    subtotal: 1200,
    shipping_fee: 50,
    tax_amount: 0,
    discount_code: "SAVE50",
    discount_amount: 50,
    total_amount: 1200,
    order_status: "Processing",
    created_at: "2026-12-21 10:15:00",
    ...overrides,
  };
}

function sampleItem(overrides = {}) {
  return {
    id: 101,
    order_id: 11,
    product_id: 5,
    variant_id: 8,
    variant_sku: "PEN-BLUE",
    variant_title: "Blue",
    item_type: "Product",
    bundle_name: null,
    product_name: "Classic Pen",
    quantity: 2,
    price: 600,
    line_total: 1200,
    gst_inclusive: 1,
    gst_rate: 18,
    gst_amount: 183.05,
    live_product_sku: "LIVE-SKU",
    live_product_image: "",
    live_variant_image: "",
    ...overrides,
  };
}

function memoryStore(seed = {}) {
  const state = {
    orders: seed.orders || [sampleOrder()],
    items: seed.items || [sampleItem()],
    bills: seed.bills || [],
    gallery: seed.gallery || [],
    statements: [],
  };
  const query = async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ").trim();
    state.statements.push(text);
    if (!/^SELECT /i.test(text)) {
      throw new Error(`Print query attempted a write: ${text}`);
    }
    if (text.includes("FROM orders")) {
      return state.orders.filter((order) => params.includes(order.id));
    }
    if (text.includes("FROM order_items")) {
      return state.items.filter((item) => params.includes(item.order_id));
    }
    if (text.includes("FROM product_images")) {
      return state.gallery.filter((row) => params.includes(row.product_id));
    }
    if (text.includes("FROM manual_bills")) {
      return state.bills.filter((bill) => params.includes(bill.order_id));
    }
    throw new Error(text);
  };
  return { state, query };
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key, value) {
      this.headers[key] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("print ID parser rejects invalid, duplicate, and oversized bulk lists", () => {
  assert.deepEqual(parsePrintOrderIds("4,5"), [4, 5]);
  assert.throws(() => parsePrintOrderIds("4,4"), /Duplicate/);
  assert.throws(() => parsePrintOrderIds("abc"), /positive integers/);
  assert.throws(() => parsePrintOrderIds(Array.from({ length: ORDER_PRINT_MAX_BULK + 1 }, (_, i) => i + 1).join(",")), /maximum of 25/);
});

test("payment labels keep aliases and never invent paid amounts", async () => {
  assert.equal(paymentMethodLabel("Cash on Delivery"), "Full COD");
  assert.equal(paymentMethodLabel("COD"), "Full COD");
  const unpaidOnline = memoryStore({
    orders: [sampleOrder({ payment_status: "Pending", amount_paid: 0, cod_due: 0, order_status: "Pending" })],
  });
  const dto = await loadOrderPrintBatch({ query: unpaidOnline.query, ids: [11], documentType: "order-sheet" });
  assert.equal(dto.orders[0].payment.methodLabel, "Full Online");
  assert.equal(dto.orders[0].payment.amountPaid, 0);
  assert.equal(dto.orders[0].payment.status, "Pending");
});

test("Full COD, Partial COD, collected, cancelled, and refunded orders use stored amounts", async () => {
  const store = memoryStore({
    orders: [
      sampleOrder({ id: 1, payment_method: "Full COD", payment_status: "COD Due", amount_paid: 0, cod_due: 1200, total_amount: 1200 }),
      sampleOrder({ id: 2, payment_method: "Partial COD", payment_status: "Partially Paid", amount_paid: 400, cod_due: 800, partial_advance_percent: 30 }),
      sampleOrder({ id: 3, payment_method: "Full COD", payment_status: "Paid", amount_paid: 1200, cod_due: 0, cod_collected_at: "2026-12-21 18:00:00" }),
      sampleOrder({ id: 4, payment_method: "Full Online", payment_status: "Refunded", amount_paid: 1200, order_status: "Cancelled" }),
    ],
    items: [
      sampleItem({ id: 1, order_id: 1 }),
      sampleItem({ id: 2, order_id: 2 }),
      sampleItem({ id: 3, order_id: 3 }),
      sampleItem({ id: 4, order_id: 4 }),
    ],
  });
  const dto = await loadOrderPrintBatch({ query: store.query, ids: [1, 2, 3, 4], documentType: "order-sheet" });
  assert.equal(dto.orders[0].payment.codDue, 1200);
  assert.equal(dto.orders[0].payment.amountPaid, 0);
  assert.equal(dto.orders[1].payment.amountPaid, 400);
  assert.equal(dto.orders[1].payment.codDue, 800);
  assert.equal(dto.orders[1].payment.partialAdvancePercent, 30);
  assert.equal(dto.orders[2].payment.codDue, 0);
  assert.equal(dto.orders[2].payment.collectedAtIst.includes("IST"), true);
  assert.equal(dto.orders[3].orderStatus, "Cancelled");
  assert.equal(dto.orders[3].payment.status, "Refunded");
  assert.equal(store.state.statements.every((sql) => sql.startsWith("SELECT")), true);
});

test("order sheet uses stored totals, discount, GST, and historical SKU", async () => {
  const store = memoryStore({
    items: [sampleItem({ variant_sku: "SNAP-1", live_product_sku: "CHANGED-SKU", variant_title: "Blue" })],
  });
  const dto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "order-sheet", now: new Date("2026-12-21T12:00:00+05:30") });
  const order = dto.orders[0];
  assert.equal(dto.notTaxInvoice, true);
  assert.equal(order.items[0].sku, "SNAP-1");
  assert.equal(order.items[0].skuSource, "snapshot");
  assert.equal(order.items[0].variantTitle, "Blue");
  assert.equal(order.totals.discountCode, "SAVE50");
  assert.equal(order.totals.discountAmount, 50);
  assert.equal(order.totals.shipping, 50);
  assert.equal(order.totals.grandTotal, 1200);
  assert.equal(order.totals.includedGst, 183.05);
  assert.equal(order.totals.additionalGst, 0);
  assert.match(order.orderDateIst, /IST$/);
  assert.equal(order.billingAddress.note, "Separate billing address not recorded");
});

test("live SKU is an explicit fallback and deleted products still print", async () => {
  const store = memoryStore({
    items: [sampleItem({ variant_sku: "", live_product_sku: "LIVE-SKU", product_name: "Deleted Pen", live_product_image: "" })],
  });
  const dto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "order-sheet" });
  assert.equal(dto.orders[0].items[0].sku, "LIVE-SKU");
  assert.equal(dto.orders[0].items[0].skuSource, "live-product-fallback");
  const missing = memoryStore({
    items: [sampleItem({ product_id: null, variant_sku: "", live_product_sku: null, live_product_image: null, product_name: "Gone" })],
  });
  const gone = await loadOrderPrintBatch({ query: missing.query, ids: [11], documentType: "packing-slip" });
  assert.equal(gone.orders[0].items[0].productName, "Gone");
  assert.equal(gone.orders[0].items[0].thumbnailUrl, "");
});

test("recorded billing address is used and packing slips omit financial fields", async () => {
  const store = memoryStore({
    bills: [{ order_id: 11, billing_address: "Accounts Desk, Delhi 110001" }],
  });
  const sheet = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "order-sheet" });
  assert.equal(sheet.orders[0].billingAddress.recorded, true);
  assert.equal(sheet.orders[0].billingAddress.formatted, "Accounts Desk, Delhi 110001");
  const slip = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "packing-slip" });
  const item = slip.orders[0].items[0];
  assert.equal(slip.orders[0].totals, undefined);
  assert.equal(slip.orders[0].payment, undefined);
  assert.equal(item.unitPrice, undefined);
  assert.equal(item.lineTotal, undefined);
  const encoded = JSON.stringify(slip);
  assert.equal(encoded.includes("cost_price"), false);
  assert.equal(encoded.includes("purchase"), false);
  assert.equal(encoded.includes("amountPaid"), false);
  assert.equal(encoded.includes("codDue"), false);
});

test("print DTO never selects or returns purchase cost or margin", async () => {
  assert.equal(/SELECT[\s\S]*cost_price|SELECT[\s\S]*purchase_price/.test(serviceSource), false);
  const store = memoryStore();
  const dto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "order-sheet" });
  const encoded = JSON.stringify(dto);
  assert.equal(/cost_price|purchase_price|profit|margin|wallet/i.test(encoded), false);
});

const SYNTHETIC_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

test("thumbnail loader blocks SSRF, private networks, and unapproved origins", async () => {
  assert.equal(classifyPrintImageSource("http://127.0.0.1/secret.png").allowed, false);
  assert.equal(classifyPrintImageSource("https://localhost/image.png").reason, "unapproved-origin");
  assert.equal(classifyPrintImageSource("https://evil.example/image.png").reason, "unapproved-origin");
  assert.equal(classifyPrintImageSource("https://user:pass@cdn.example/image.png").allowed, false);
  const blocked = await loadPrintThumbnail("http://169.254.169.254/latest/meta-data");
  assert.equal(blocked.placeholder, true);
  const missing = await loadPrintThumbnail("");
  assert.equal(missing.placeholder, true);
});

test("trusted synthetic thumbnails embed and unsafe images fall back", async () => {
  const dataUrl = `data:image/png;base64,${SYNTHETIC_PNG.toString("base64")}`;
  const local = await loadPrintThumbnail(dataUrl);
  assert.equal(local.ok, true);
  const approvedHost = "gc-print.sgp1.digitaloceanspaces.com";
  const remote = await loadPrintThumbnail(`https://${approvedHost}/thumb.png`, {
    env: { DO_SPACES_BUCKET: "gc-print", DO_SPACES_REGION: "sgp1" },
    assertSafeImpl: async () => true,
    downloadImpl: async () => ({ buffer: SYNTHETIC_PNG }),
  });
  assert.equal(remote.ok, true);
  assert.equal(remote.source, "approved-remote");
  const oversized = await loadPrintThumbnail(`https://${approvedHost}/huge.png`, {
    env: { DO_SPACES_BUCKET: "gc-print", DO_SPACES_REGION: "sgp1" },
    assertSafeImpl: async () => true,
    downloadImpl: async () => ({ buffer: Buffer.alloc(PRINT_IMAGE_MAX_BYTES + 1, 1) }),
  });
  assert.equal(oversized.placeholder, true);
  const malformed = await loadPrintThumbnail(`https://${approvedHost}/bad.png`, {
    env: { DO_SPACES_BUCKET: "gc-print", DO_SPACES_REGION: "sgp1" },
    assertSafeImpl: async () => true,
    downloadImpl: async () => ({ buffer: Buffer.from("not-an-image") }),
  });
  assert.equal(malformed.placeholder, true);
  const unavailable = await loadPrintThumbnail(`https://${approvedHost}/missing.png`, {
    env: { DO_SPACES_BUCKET: "gc-print", DO_SPACES_REGION: "sgp1" },
    assertSafeImpl: async () => true,
    downloadImpl: async () => {
      throw new Error("unavailable");
    },
  });
  assert.equal(unavailable.placeholder, true);
  const store = memoryStore({
    items: [sampleItem({ live_product_image: dataUrl })],
  });
  const dto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "order-sheet" });
  const rendered = await renderOrderPrintPdf(dto, { compress: false });
  const pdfText = rendered.buffer.toString("latin1");
  assert.match(pdfText, /\/Subtype\s*\/Image/);
  const missingDto = await loadOrderPrintBatch({
    query: memoryStore({ items: [sampleItem({ live_product_image: "" })] }).query,
    ids: [11],
    documentType: "packing-slip",
  });
  const missingPdf = await renderOrderPrintPdf(missingDto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  assert.equal((await PDFDocument.load(missingPdf.buffer)).getPageCount(), 1);
});

test("bundled Noto Sans fonts support the rupee sign without Windows font paths", async () => {
  const pdfSource = fs.readFileSync(path.join(here, "../services/order-print-pdf.js"), "utf8");
  assert.equal(pdfSource.includes("C:/Windows/Fonts"), false);
  assert.equal(fs.existsSync(PRINT_FONT_FILES.regular), true);
  assert.equal(fs.existsSync(PRINT_FONT_FILES.bold), true);
  assert.match(fs.readFileSync(PRINT_FONT_FILES.license, "utf8"), /SIL OPEN FONT LICENSE Version 1.1/);
  assert.equal(printFontCandidates().regular[0], PRINT_FONT_FILES.regular);
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const fontkit = require("fontkit");
  for (const file of [PRINT_FONT_FILES.regular, PRINT_FONT_FILES.bold]) {
    const font = fontkit.openSync(file);
    assert.equal(font.hasGlyphForCodePoint(0x20b9), true);
  }
  const store = memoryStore();
  const dto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "order-sheet" });
  const rendered = await renderOrderPrintPdf(dto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  assert.equal(rendered.fontsEmbedded, true);
  assert.equal(rendered.fontFiles.regular, PRINT_FONT_FILES.regular);
  assert.match(rendered.buffer.toString("latin1"), /NotoSans/);
});

test("catalog freeze leaves read-only print routes available", () => {
  for (const url of ["/api/admin/orders/print", "/api/admin/orders/print.pdf", "/api/admin/orders/11/print", "/api/admin/orders/11/print.pdf"]) {
    assert.equal(isCatalogMutationRequest({ method: "GET", originalUrl: url }), false);
    assert.equal(isMigrationSensitiveRequest({ method: "GET", originalUrl: url }), false);
  }
});

test("print routes are authenticated GET handlers registered before parameterized order routes", () => {
  const bulk = routesSource.indexOf('"/orders/print"');
  const detail = routesSource.indexOf('"/orders/:id"');
  assert.equal(bulk > 0 && bulk < detail, true);
  assert.match(routesSource, /router\.get\(\s*"\/orders\/print"/);
  assert.match(routesSource, /router\.get\(\s*"\/orders\/:id\/print"/);
  assert.match(routesSource, /requireOrderAccess,\s*getAdminBulkOrderPrint/);
  assert.equal(routesSource.includes('router.post(\n  "/orders/print"'), false);
  assert.match(controllerSource, /Cache-Control", "private, no-store"/);
  assert.equal(controllerSource.includes("downloadOrderInvoice"), false);
  assert.equal(serviceSource.includes("INSERT "), false);
  assert.equal(serviceSource.includes("UPDATE "), false);
});

test("order-level access rejects admins without orders permission", () => {
  const denied = mockRes();
  requireOrderAccess({ admin: { role: "Staff", permissions: ["products"] } }, denied, () => {
    throw new Error("should not continue");
  });
  assert.equal(denied.statusCode, 403);
  let allowed = false;
  requireOrderAccess({ admin: { role: "Staff", permissions: ["orders"] } }, mockRes(), () => {
    allowed = true;
  });
  assert.equal(allowed, true);
  const unauthenticated = mockRes();
  requireOrderAccess({}, unauthenticated, () => {
    throw new Error("should not continue");
  });
  assert.equal(unauthenticated.statusCode, 401);
});

test("missing orders return 404 and bulk controller validates IDs before querying", async () => {
  const store = memoryStore();
  await assert.rejects(
    () => loadOrderPrintBatch({ query: store.query, ids: [99], documentType: "order-sheet" }),
    /Order not found/
  );
  const res = mockRes();
  await getAdminBulkOrderPrint({ query: { ids: "1,1", doc: "order-sheet" } }, res);
  assert.equal(res.statusCode, 400);
  const single = mockRes();
  await getAdminOrderPrint({ params: { id: "abc" }, query: {} }, single);
  assert.equal(single.statusCode, 400);
});

test("short order PDFs stay on one page without a blank trailing page", async () => {
  const store = memoryStore();
  const sheetDto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "order-sheet" });
  const sheet = await renderOrderPrintPdf(sheetDto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  const sheetPdf = await PDFDocument.load(sheet.buffer);
  assert.equal(sheetPdf.getPageCount(), 1);
  const slipDto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "packing-slip" });
  const slip = await renderOrderPrintPdf(slipDto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  const slipPdf = await PDFDocument.load(slip.buffer);
  assert.equal(slipPdf.getPageCount(), 1);
  const bulkStore = memoryStore({
    orders: [sampleOrder({ id: 11 }), sampleOrder({ id: 12, order_number: "GC-TEST-12", sequential_order_no: "12" })],
    items: [sampleItem({ id: 101, order_id: 11 }), sampleItem({ id: 102, order_id: 12 })],
  });
  const bulkDto = await loadOrderPrintBatch({ query: bulkStore.query, ids: [11, 12], documentType: "order-sheet" });
  const bulk = await renderOrderPrintPdf(bulkDto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  const bulkPdf = await PDFDocument.load(bulk.buffer);
  assert.equal(bulkPdf.getPageCount(), 2);
});

test("A4 PDFs paginate long orders and start each bulk order on a new page", async () => {
  const items = Array.from({ length: 28 }, (_, index) => sampleItem({
    id: 200 + index,
    product_name: `Long product name for wrapping ${index} ${"Pen ".repeat(12)}`,
    variant_sku: `SKU-${index}`,
  }));
  const store = memoryStore({
    orders: [sampleOrder({ id: 11 }), sampleOrder({ id: 12, order_number: "GC-TEST-12", sequential_order_no: "12" })],
    items: [...items, sampleItem({ id: 300, order_id: 12 })],
  });
  const dto = await loadOrderPrintBatch({ query: store.query, ids: [11, 12], documentType: "order-sheet" });
  const rendered = await renderOrderPrintPdf(dto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  const pdf = await PDFDocument.load(rendered.buffer);
  assert.equal(pdf.getPageCount() >= 3, true);
  const size = pdf.getPage(0).getSize();
  assert.equal(Math.round(size.width), 595);
  assert.equal(Math.round(size.height), 842);
  const text = rendered.buffer.toString("latin1");
  assert.match(text, /Not a tax invoice/);
  assert.match(text, /GC-TEST-11/);
  assert.match(text, /GC-TEST-12/);
  const slipDto = await loadOrderPrintBatch({ query: store.query, ids: [11], documentType: "packing-slip" });
  assert.equal(slipDto.orders[0].totals, undefined);
  assert.equal(slipDto.orders[0].payment, undefined);
  const slip = await renderOrderPrintPdf(slipDto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  const slipPdf = await PDFDocument.load(slip.buffer);
  assert.equal(slipPdf.getPageCount() >= 1, true);
  const slipText = slip.buffer.toString("latin1");
  assert.match(slipText, /Internal packing slip/);
  assert.equal(rendered.fontsEmbedded, true);
  const longAddressStore = memoryStore({
    orders: [sampleOrder({
      street_address: `Long shipping address ${"Sector 56 Golf Course Road ".repeat(18)}`,
    })],
  });
  const longDto = await loadOrderPrintBatch({ query: longAddressStore.query, ids: [11], documentType: "order-sheet" });
  const longPdf = await renderOrderPrintPdf(longDto, {
    compress: false,
    imageLoader: async () => ({ ok: false, placeholder: true }),
  });
  assert.equal((await PDFDocument.load(longPdf.buffer)).getPageCount() >= 1, true);
});

test("print implementation does not call courier or payment providers", () => {
  const pdfSource = fs.readFileSync(path.join(here, "../services/order-print-pdf.js"), "utf8");
  const imageSource = fs.readFileSync(path.join(here, "../services/order-print-images.js"), "utf8");
  for (const source of [serviceSource, controllerSource, pdfSource, imageSource]) {
    assert.equal(/delhiveryRequest|razorpay|api\.razorpay/i.test(source), false);
    assert.equal(/console\.(log|info|debug|warn|error)/.test(source), false);
  }
});
