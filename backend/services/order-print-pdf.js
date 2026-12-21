import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { loadPrintThumbnail } from "./order-print-images.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const LOGO_PATH = path.join(here, "..", "assets", "golden-creation-official-logo.png");
const FONT_DIR = path.join(here, "..", "assets", "fonts");
const GREEN = "#1B332F";
const GOLD = "#A68B5B";
const RULE = "#C8C2B4";
const MUTED = "#4B5563";

export const PRINT_FONT_FILES = Object.freeze({
  regular: path.join(FONT_DIR, "NotoSans-Regular.ttf"),
  bold: path.join(FONT_DIR, "NotoSans-Bold.ttf"),
  license: path.join(FONT_DIR, "OFL.txt"),
});

function money(value) {
  return `₹${Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function printFontCandidates() {
  return {
    regular: [
      PRINT_FONT_FILES.regular,
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ],
    bold: [
      PRINT_FONT_FILES.bold,
      "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ],
  };
}

function registerFonts(doc) {
  const candidates = printFontCandidates();
  const registered = {};
  for (const [name, paths] of Object.entries(candidates)) {
    const file = paths.find((candidate) => fs.existsSync(candidate));
    if (file) {
      doc.registerFont(name, file);
      registered[name] = file;
    }
  }
  return {
    regular: registered.regular ? "regular" : "Helvetica",
    bold: registered.bold ? "bold" : "Helvetica-Bold",
    embedded: Boolean(registered.regular),
    regularFile: registered.regular || "",
    boldFile: registered.bold || "",
  };
}

function wrapHeight(doc, text, width, font, size) {
  doc.font(font).fontSize(size);
  return Math.max(size + 2, doc.heightOfString(String(text || ""), { width }));
}

async function thumbnailBuffer(item, cache, loader) {
  const key = item.thumbnailUrl || "";
  if (!key) return null;
  if (cache.has(key)) return cache.get(key);
  const loaded = await loader(key);
  const buffer = loaded?.ok ? loaded.buffer : null;
  cache.set(key, buffer);
  return buffer;
}

function drawHeader(doc, fonts, dto, order, { continued = false } = {}) {
  const left = 36;
  const right = doc.page.width - 36;
  const top = 28;
  doc.rect(0, 0, doc.page.width, 10).fill(GREEN);
  if (!continued && fs.existsSync(LOGO_PATH)) {
    try {
      doc.image(LOGO_PATH, left, top, { height: 36 });
    } catch {
      doc.fillColor(GREEN).font(fonts.bold).fontSize(14).text(dto.business.name, left, top);
    }
  } else {
    doc.fillColor(GREEN).font(fonts.bold).fontSize(12).text(dto.business.name, left, top);
  }
  doc.fillColor(GREEN).font(fonts.bold).fontSize(continued ? 11 : 16)
    .text(continued ? `${dto.documentTitle} · continued` : dto.documentTitle, left, top, { width: right - left, align: "right" });
  if (dto.notTaxInvoice) {
    doc.fillColor(GOLD).font(fonts.bold).fontSize(9)
      .text("Not a tax invoice", left, top + 18, { width: right - left, align: "right" });
  } else {
    doc.fillColor(MUTED).font(fonts.regular).fontSize(9)
      .text("Internal packing document", left, top + 18, { width: right - left, align: "right" });
  }
  let y = top + 42;
  if (!continued) {
    doc.fillColor(MUTED).font(fonts.regular).fontSize(8);
    for (const line of dto.business.addressLines) {
      doc.text(line, left, y, { width: 320 });
      y += 11;
    }
    doc.text(`Tel. ${dto.business.telephone}  Mobile ${dto.business.mobile}  ${dto.business.email}`, left, y, { width: 360 });
    y += 11;
    doc.text(`GSTIN ${dto.business.gstin}`, left, y);
    y += 14;
  }
  doc.fillColor(GREEN).font(fonts.bold).fontSize(10)
    .text(`Order ${order.sequentialOrderNo || order.orderNumber}  ·  ${order.orderNumber}`, left, y);
  y += 14;
  doc.moveTo(left, y).lineTo(right, y).strokeColor(GOLD).lineWidth(1).stroke();
  return y + 10;
}

function drawTableHeader(doc, fonts, y, packingSlip) {
  const left = 36;
  const right = doc.page.width - 36;
  doc.rect(left, y, right - left, 18).fill("#F4F1EA");
  doc.fillColor(GREEN).font(fonts.bold).fontSize(8);
  doc.text("Item", left + 40, y + 5, { width: packingSlip ? 250 : 190 });
  doc.text("SKU", packingSlip ? 330 : 270, y + 5, { width: 70 });
  doc.text("Variant", packingSlip ? 400 : 340, y + 5, { width: 70 });
  doc.text("Qty", packingSlip ? 500 : 412, y + 5, { width: 30, align: "right" });
  if (!packingSlip) {
    doc.text("Price", 448, y + 5, { width: 50, align: "right" });
    doc.text("Total", 502, y + 5, { width: 52, align: "right" });
  }
  return y + 22;
}

function ensureSpace(doc, y, needed, state) {
  if (y + needed <= doc.page.height - 42) return y;
  doc.addPage();
  state.continued = true;
  let next = drawHeader(doc, state.fonts, state.dto, state.order, { continued: true });
  next = drawTableHeader(doc, state.fonts, next, state.packingSlip);
  return next;
}

function drawFooter(doc, fonts, order, pageNumber) {
  const previousBottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  const y = doc.page.height - 28;
  doc.fillColor(MUTED).font(fonts.regular).fontSize(8)
    .text(`${order.orderNumber}  ·  Page ${pageNumber}`, 36, y, {
      width: doc.page.width - 72,
      align: "center",
      lineBreak: false,
    });
  doc.page.margins.bottom = previousBottom;
}

export async function renderOrderPrintPdf(dto, options = {}) {
  const loader = options.imageLoader || loadPrintThumbnail;
  const cache = new Map();
  const doc = new PDFDocument({
    size: "A4",
    margin: 36,
    compress: options.compress !== false,
    bufferPages: true,
    info: {
      Title: `${dto.documentTitle} ${dto.orders.map((order) => order.orderNumber).join(", ")}`,
      Author: "Golden Creation",
      Subject: dto.notTaxInvoice ? "Not a tax invoice" : "Internal packing slip",
      Keywords: dto.documentType,
    },
  });
  const chunks = [];
  doc.on("data", (chunk) => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const fonts = registerFonts(doc);
  const packingSlip = dto.documentType === "packing-slip";
  let pageStart = 0;

  for (let index = 0; index < dto.orders.length; index += 1) {
    const order = dto.orders[index];
    if (index > 0) doc.addPage();
    const state = { dto, order, fonts, packingSlip, continued: false };
    let y = drawHeader(doc, fonts, dto, order);
    doc.fillColor("#111827").font(fonts.regular).fontSize(9);
    doc.text(`Order date: ${order.orderDateIst || "Unavailable"}`, 36, y);
    doc.text(`Printed: ${order.printedAtIst || dto.printedAtIst}`, 300, y, { width: 259, align: "right" });
    y += 13;
    doc.text(`Status: ${order.orderStatus}`, 36, y);
    y += 16;

    doc.font(fonts.bold).fillColor(GREEN).fontSize(10).text("Customer", 36, y);
    doc.text("Shipping address", 300, y);
    y += 14;
    doc.font(fonts.regular).fillColor("#111827").fontSize(9);
    const customerLines = [order.customer.name, order.customer.phone, order.customer.email].filter(Boolean);
    const shipLines = [
      order.shippingAddress.street,
      [order.shippingAddress.city, order.shippingAddress.state].filter(Boolean).join(", "),
      order.shippingAddress.pin ? `PIN ${order.shippingAddress.pin}` : "",
    ].filter(Boolean);
    const blockHeight = Math.max(customerLines.length, shipLines.length, 1) * 12;
    customerLines.forEach((line, lineIndex) => doc.text(line, 36, y + lineIndex * 12, { width: 250 }));
    shipLines.forEach((line, lineIndex) => doc.text(line, 300, y + lineIndex * 12, { width: 259 }));
    y += blockHeight + 8;
    doc.font(fonts.bold).fillColor(GREEN).fontSize(10).text("Billing address", 36, y);
    y += 13;
    doc.font(fonts.regular).fillColor("#111827").fontSize(9)
      .text(order.billingAddress.recorded ? order.billingAddress.formatted : order.billingAddress.note, 36, y, { width: 523 });
    y += wrapHeight(doc, order.billingAddress.recorded ? order.billingAddress.formatted : order.billingAddress.note, 523, fonts.regular, 9) + 10;

    y = drawTableHeader(doc, fonts, y, packingSlip);
    for (const item of order.items) {
      const name = item.bundleName ? `${item.productName} (${item.bundleName})` : item.productName;
      const nameHeight = wrapHeight(doc, name, packingSlip ? 250 : 190, fonts.regular, 8);
      const rowHeight = Math.max(32, nameHeight + 10);
      y = ensureSpace(doc, y, rowHeight + 4, state);
      const image = await thumbnailBuffer(item, cache, loader);
      if (image) {
        try {
          doc.image(image, 38, y + 2, { fit: [28, 28] });
        } catch {
          doc.rect(38, y + 2, 28, 28).strokeColor(RULE).stroke();
        }
      } else {
        doc.rect(38, y + 2, 28, 28).strokeColor(RULE).stroke();
        doc.fillColor(MUTED).font(fonts.regular).fontSize(6).text("No image", 39, y + 12, { width: 26, align: "center" });
      }
      doc.fillColor("#111827").font(fonts.regular).fontSize(8);
      doc.text(name, 76, y + 4, { width: packingSlip ? 250 : 190 });
      const skuLabel = item.sku
        ? (item.skuSource === "live-product-fallback" ? `${item.sku} *` : item.sku)
        : "—";
      doc.text(skuLabel, packingSlip ? 330 : 270, y + 4, { width: 70 });
      doc.text(item.variantTitle || "—", packingSlip ? 400 : 340, y + 4, { width: 70 });
      doc.text(String(item.quantity || 0), packingSlip ? 500 : 412, y + 4, { width: 30, align: "right" });
      if (!packingSlip) {
        doc.text(money(item.unitPrice), 448, y + 4, { width: 50, align: "right" });
        doc.text(money(item.lineTotal), 502, y + 4, { width: 52, align: "right" });
      }
      y += rowHeight;
      doc.moveTo(36, y).lineTo(doc.page.width - 36, y).strokeColor(RULE).lineWidth(0.4).stroke();
    }

    y += 8;
    if (order.items.some((item) => item.skuSource === "live-product-fallback")) {
      y = ensureSpace(doc, y, 16, state);
      doc.fillColor(MUTED).font(fonts.regular).fontSize(7)
        .text("* Live product SKU fallback; historical SKU was not stored on the order item.", 36, y, { width: 523 });
      y += 12;
    }

    if (!packingSlip && order.totals && order.payment) {
      const totals = [
        ["Subtotal", money(order.totals.subtotal)],
        order.totals.discountAmount > 0
          ? [`Discount${order.totals.discountCode ? ` (${order.totals.discountCode})` : ""}`, `-${money(order.totals.discountAmount)}`]
          : null,
        ["Shipping", money(order.totals.shipping)],
        order.totals.includedGst > 0 ? ["Included GST", money(order.totals.includedGst)] : null,
        [order.totals.gstLabel, order.totals.additionalGst > 0 ? money(order.totals.additionalGst) : "Included"],
        ["Grand total", money(order.totals.grandTotal)],
        ["Payment method", order.payment.methodLabel],
        ["Payment status", order.payment.status],
        ["Amount paid", money(order.payment.amountPaid)],
        ["COD due", money(order.payment.codDue)],
      ].filter(Boolean);
      if (order.payment.partialAdvancePercent != null && order.payment.methodLabel === "Partial COD") {
        totals.push(["Advance locked at order", `${order.payment.partialAdvancePercent}%`]);
      }
      if (order.payment.collectedAtIst) totals.push(["COD collected", order.payment.collectedAtIst]);
      y = ensureSpace(doc, y, totals.length * 13 + 16, state);
      for (const [label, value] of totals) {
        doc.font(label === "Grand total" ? fonts.bold : fonts.regular).fillColor("#111827").fontSize(9);
        doc.text(label, 320, y, { width: 120 });
        doc.text(String(value), 440, y, { width: 119, align: "right" });
        y += 13;
      }
    }

    if (order.porterNote) {
      y = ensureSpace(doc, y, 28, state);
      doc.fillColor(MUTED).font(fonts.regular).fontSize(8).text(order.porterNote, 36, y, { width: 523 });
      y += wrapHeight(doc, order.porterNote, 523, fonts.regular, 8) + 8;
    }

    y = ensureSpace(doc, y, 54, state);
    y += 10;
    doc.fillColor(GREEN).font(fonts.bold).fontSize(9).text("Packing and checking", 36, y);
    y += 16;
    doc.fillColor("#111827").font(fonts.regular).fontSize(9);
    doc.text("Packed by: ____________________", 36, y);
    doc.text("Checked by: ____________________", 230, y);
    doc.text("Date: ______________", 430, y);

    const range = doc.bufferedPageRange();
    for (let pageIndex = pageStart; pageIndex < range.start + range.count; pageIndex += 1) {
      doc.switchToPage(pageIndex);
      drawFooter(doc, fonts, order, pageIndex - pageStart + 1);
    }
    pageStart = range.start + range.count;
  }

  doc.end();
  const buffer = await finished;
  return {
    buffer,
    fontsEmbedded: fonts.embedded,
    fontFiles: { regular: fonts.regularFile, bold: fonts.boldFile },
  };
}
