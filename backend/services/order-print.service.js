import db from "../config/db.js";
import { istTimestamp } from "./admin-audit.js";
import { additionalTaxTotal, includedTaxTotal } from "./invoice-tax-display.js";

export const ORDER_PRINT_MAX_BULK = 25;
export const ORDER_PRINT_DOCUMENTS = Object.freeze(["order-sheet", "packing-slip"]);
export const ORDER_PRINT_BUSINESS = Object.freeze({
  name: "Golden Creation",
  gstin: "06AAMPM8579J1ZW",
  addressLines: Object.freeze([
    "G-38, Ground Floor, Baani Address One Shopping Arcade",
    "1, Golf Course Road, Sector 56, Gurugram - 122011",
  ]),
  telephone: "01244141054",
  mobile: "95990 90630",
  email: "goldencreation@lekhanmart.in",
  logoFile: "golden-creation-official-logo.png",
});

const FORBIDDEN_KEY = /cost|purchase|margin|profit|wallet|secret|token|password|credential/i;

function defaultQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

function clean(value) {
  return String(value ?? "").trim();
}

function money(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0;
}

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

export function normalizePrintDocumentType(value) {
  const raw = clean(value).toLowerCase().replace(/_/g, "-");
  if (!raw || raw === "order" || raw === "order-sheet" || raw === "ordersheet") return "order-sheet";
  if (raw === "packing-slip" || raw === "packingslip" || raw === "packing") return "packing-slip";
  throw httpError(400, "Document type must be order-sheet or packing-slip.", "PRINT_DOC_INVALID");
}

export function parsePrintOrderIds(value, { required = true } = {}) {
  const raw = Array.isArray(value) ? value.join(",") : clean(value);
  if (!raw) {
    if (!required) return [];
    throw httpError(400, "Select at least one order to print.", "PRINT_IDS_REQUIRED");
  }
  const parts = raw.split(",").map((part) => part.trim()).filter(Boolean);
  if (!parts.length) throw httpError(400, "Select at least one order to print.", "PRINT_IDS_REQUIRED");
  const ids = [];
  const seen = new Set();
  for (const part of parts) {
    if (!/^[1-9]\d*$/.test(part)) {
      throw httpError(400, "Order IDs must be positive integers.", "PRINT_ID_INVALID");
    }
    const id = Number(part);
    if (seen.has(id)) {
      throw httpError(400, "Duplicate order IDs are not allowed.", "PRINT_ID_DUPLICATE");
    }
    seen.add(id);
    ids.push(id);
  }
  if (ids.length > ORDER_PRINT_MAX_BULK) {
    throw httpError(400, `Print a maximum of ${ORDER_PRINT_MAX_BULK} orders at a time.`, "PRINT_BULK_LIMIT");
  }
  return ids;
}

export function paymentMethodLabel(method) {
  const value = clean(method);
  if (value === "Full Online") return "Full Online";
  if (value === "Partial COD") return "Partial COD";
  if (value === "Full COD" || value === "Cash on Delivery" || value === "COD") return "Full COD";
  return value || "Not specified";
}

function formatIst(value) {
  if (value == null || value === "") return "";
  const raw = String(value).trim();
  const date = new Date(raw.includes("T") || /Z|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw.replace(" ", "T")}+05:30`);
  if (Number.isNaN(date.getTime())) return raw;
  return `${istTimestamp(date)} IST`;
}

function addressParts(order) {
  return {
    street: clean(order.street_address),
    city: clean(order.city),
    state: clean(order.state),
    pin: clean(order.zip_code),
    formatted: [order.street_address, order.city, order.state, order.zip_code].map(clean).filter(Boolean).join(", "),
  };
}

function skuForItem(item) {
  const snapshot = clean(item.variant_sku);
  if (snapshot) return { sku: snapshot, skuSource: "snapshot" };
  const live = clean(item.live_product_sku);
  if (live) return { sku: live, skuSource: "live-product-fallback" };
  return { sku: "", skuSource: "unavailable" };
}

function thumbnailForItem(item, galleryByProduct) {
  const variantImage = clean(item.live_variant_image);
  if (variantImage) {
    return { thumbnailUrl: variantImage, thumbnailNote: "Current product thumbnail, not a historical snapshot." };
  }
  const productImage = clean(item.live_product_image);
  if (productImage) {
    return { thumbnailUrl: productImage, thumbnailNote: "Current product thumbnail, not a historical snapshot." };
  }
  const gallery = galleryByProduct.get(Number(item.product_id)) || "";
  if (gallery) {
    return { thumbnailUrl: gallery, thumbnailNote: "Current product thumbnail, not a historical snapshot." };
  }
  return { thumbnailUrl: "", thumbnailNote: "Image unavailable." };
}

function collectForbiddenKeys(value, found = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectForbiddenKeys(item, found));
    return found;
  }
  if (!value || typeof value !== "object") return found;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_KEY.test(key)) found.push(key);
    collectForbiddenKeys(nested, found);
  }
  return found;
}

export function assertPrintDtoSafe(dto) {
  const found = collectForbiddenKeys(dto);
  if (found.length) {
    throw httpError(500, "Print document contained a forbidden field.", "PRINT_DTO_UNSAFE");
  }
  return dto;
}

function placeholders(count) {
  return Array.from({ length: count }, () => "?").join(", ");
}

async function optionalQuery(query, sql, values) {
  try {
    return await query(sql, values);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") return [];
    throw error;
  }
}

export async function loadOrderPrintBatch({
  query = defaultQuery,
  ids,
  documentType,
  now = new Date(),
} = {}) {
  const type = normalizePrintDocumentType(documentType);
  const orderIds = Array.isArray(ids) ? parsePrintOrderIds(ids) : parsePrintOrderIds(ids);
  const orders = await query(
    `
      SELECT
        id,
        order_number,
        CAST(sequential_order_no AS CHAR) AS sequential_order_no,
        customer_name,
        customer_email,
        customer_phone,
        street_address,
        city,
        state,
        zip_code,
        payment_method,
        payment_status,
        amount_paid,
        cod_due,
        cod_collected_at,
        delivery_method,
        partial_advance_percent,
        porter_booking_reference,
        subtotal,
        shipping_fee,
        tax_amount,
        discount_code,
        discount_amount,
        total_amount,
        order_status,
        created_at
      FROM orders
      WHERE id IN (${placeholders(orderIds.length)})
    `,
    orderIds
  );
  const byId = new Map(orders.map((order) => [Number(order.id), order]));
  const missing = orderIds.filter((id) => !byId.has(id));
  if (missing.length) {
    throw httpError(404, `Order not found: ${missing.join(", ")}`, "PRINT_ORDER_MISSING");
  }

  let items;
  try {
    items = await query(
      `
        SELECT
          oi.id,
          oi.order_id,
          oi.product_id,
          oi.variant_id,
          oi.variant_sku,
          oi.variant_title,
          oi.item_type,
          oi.bundle_name,
          oi.product_name,
          oi.quantity,
          oi.price,
          oi.line_total,
          oi.gst_inclusive,
          oi.gst_rate,
          oi.gst_amount,
          p.sku AS live_product_sku,
          p.image AS live_product_image,
          pv.image AS live_variant_image
        FROM order_items oi
        LEFT JOIN products p ON p.id = oi.product_id
        LEFT JOIN product_variants pv ON pv.id = oi.variant_id
        WHERE oi.order_id IN (${placeholders(orderIds.length)})
        ORDER BY oi.order_id, oi.id
      `,
      orderIds
    );
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.code !== "ER_BAD_FIELD_ERROR") throw error;
    items = await query(
      `
        SELECT
          oi.id,
          oi.order_id,
          oi.product_id,
          oi.variant_sku,
          oi.variant_title,
          oi.item_type,
          oi.bundle_name,
          oi.product_name,
          oi.quantity,
          oi.price,
          oi.line_total,
          oi.gst_inclusive,
          oi.gst_rate,
          oi.gst_amount,
          p.sku AS live_product_sku,
          p.image AS live_product_image
        FROM order_items oi
        LEFT JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id IN (${placeholders(orderIds.length)})
        ORDER BY oi.order_id, oi.id
      `,
      orderIds
    );
  }

  const productIds = [...new Set(items.map((item) => Number(item.product_id)).filter((id) => id > 0))];
  const galleryRows = productIds.length
    ? await optionalQuery(
      query,
      `SELECT product_id, image_url FROM product_images WHERE product_id IN (${placeholders(productIds.length)}) ORDER BY id`,
      productIds
    )
    : [];
  const galleryByProduct = new Map();
  for (const row of galleryRows) {
    const productId = Number(row.product_id);
    if (!galleryByProduct.has(productId) && clean(row.image_url)) {
      galleryByProduct.set(productId, clean(row.image_url));
    }
  }

  const bills = await optionalQuery(
    query,
    `
      SELECT order_id, billing_address
      FROM manual_bills
      WHERE order_id IN (${placeholders(orderIds.length)})
        AND billing_address IS NOT NULL
        AND TRIM(billing_address) <> ''
      ORDER BY id DESC
    `,
    orderIds
  );
  const billingByOrder = new Map();
  for (const bill of bills) {
    const orderId = Number(bill.order_id);
    if (!billingByOrder.has(orderId)) billingByOrder.set(orderId, clean(bill.billing_address));
  }

  const itemsByOrder = new Map(orderIds.map((id) => [id, []]));
  for (const item of items) {
    const list = itemsByOrder.get(Number(item.order_id));
    if (list) list.push(item);
  }

  const printedAtIst = formatIst(now);
  const documents = orderIds.map((id) => {
    const order = byId.get(id);
    const orderItems = itemsByOrder.get(id) || [];
    const shippingAddress = addressParts(order);
    const recordedBilling = billingByOrder.get(id) || "";
    const packingSlip = type === "packing-slip";
    const dtoItems = orderItems.map((item) => {
      const sku = skuForItem(item);
      const thumbnail = thumbnailForItem(item, galleryByProduct);
      const line = {
        id: Number(item.id),
        productName: clean(item.product_name) || "Product",
        sku: sku.sku,
        skuSource: sku.skuSource,
        variantTitle: clean(item.variant_title),
        quantity: Number(item.quantity || 0),
        itemType: clean(item.item_type) || "Product",
        bundleName: clean(item.bundle_name),
        thumbnailUrl: thumbnail.thumbnailUrl,
        thumbnailNote: thumbnail.thumbnailNote,
        productMissing: !item.live_product_sku && !item.live_product_image && !item.product_id,
      };
      if (!packingSlip) {
        line.unitPrice = money(item.price);
        line.lineTotal = money(item.line_total != null ? item.line_total : Number(item.price || 0) * Number(item.quantity || 0));
      }
      return line;
    });

    const document = {
      id: Number(order.id),
      sequentialOrderNo: order.sequential_order_no ? String(order.sequential_order_no).padStart(2, "0") : "",
      orderNumber: clean(order.order_number),
      orderDateIst: formatIst(order.created_at),
      printedAtIst,
      orderStatus: clean(order.order_status) || "Pending",
      customer: {
        name: clean(order.customer_name) || "Guest Customer",
        phone: clean(order.customer_phone),
        email: clean(order.customer_email),
      },
      shippingAddress,
      billingAddress: recordedBilling
        ? { recorded: true, formatted: recordedBilling, note: "" }
        : { recorded: false, formatted: "", note: "Separate billing address not recorded" },
      items: dtoItems,
      deliveryMethod: clean(order.delivery_method),
      porterNote: clean(order.delivery_method) === "Porter"
        ? "Local Delivery via Porter — At Buyer's Cost. Porter's delivery charge is paid by the buyer to Porter and is not included in this document."
        : "",
      porterBookingReference: clean(order.porter_booking_reference),
      signatures: {
        packedBy: "Packed by",
        checkedBy: "Checked by",
        date: "Date",
      },
    };

    if (!packingSlip) {
      const additionalGst = money(order.tax_amount);
      const includedGst = includedTaxTotal(orderItems);
      document.totals = {
        subtotal: money(order.subtotal),
        discountCode: clean(order.discount_code),
        discountAmount: money(order.discount_amount),
        shipping: money(order.shipping_fee),
        includedGst,
        additionalGst,
        additionalGstFromItems: additionalTaxTotal(orderItems),
        gstLabel: additionalGst > 0 ? "Additional GST" : "GST included in product prices",
        grandTotal: money(order.total_amount),
      };
      document.payment = {
        method: clean(order.payment_method),
        methodLabel: paymentMethodLabel(order.payment_method),
        status: clean(order.payment_status) || "Pending",
        amountPaid: money(order.amount_paid),
        codDue: money(order.cod_due),
        partialAdvancePercent: order.partial_advance_percent == null || order.partial_advance_percent === ""
          ? null
          : Number(order.partial_advance_percent),
        collectedAtIst: formatIst(order.cod_collected_at),
      };
    }

    return document;
  });

  return assertPrintDtoSafe({
    documentType: type,
    documentTitle: type === "packing-slip" ? "Packing Slip" : "Order Sheet",
    notTaxInvoice: type === "order-sheet",
    business: { ...ORDER_PRINT_BUSINESS, addressLines: [...ORDER_PRINT_BUSINESS.addressLines] },
    printedAtIst,
    readOnly: true,
    orders: documents,
  });
}

export function defaultOrderPrintQuery(sql, values) {
  return defaultQuery(sql, values);
}
