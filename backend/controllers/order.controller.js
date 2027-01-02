import db from "../config/db.js";
import PDFDocument from "pdfkit";
import {
  recordDiscountUsage,
  validateDiscountCart,
} from "../services/discount.service.js";
import { findVariantForCart } from "../services/variant.service.js";
import { refreshLowStockNotifications } from "./expansion.controller.js";
import { sendOrderConfirmationSms } from "../services/sms.service.js";
import { createCodOrder } from "./checkout.controller.js";
import { includedTaxTotal } from "../services/invoice-tax-display.js";
import {
  beginTransaction,
  commit,
  connectionQuery,
  getConnection,
  rollback,
} from "../services/commerce.service.js";
import { allocateCustomerOrderNumber, withOrderTransaction } from "../services/order-number.service.js";
import { trackingUrl } from "../services/delhivery-lifecycle.js";
import { eligiblePinSet, pinIsCodEligible } from "../services/ncr-pins.js";

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(results);
    });
  });
}

function cleanString(value) {
  return String(value || "").trim();
}

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

function parseJsonArray(value) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value || "[]") : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function queueOrderConfirmationSms({ phone, customerName, orderNumber, totalAmount }) {
  if (!cleanString(phone)) return;

  void sendOrderConfirmationSms({
    phone,
    customerName,
    orderNumber,
    totalAmount,
  }).catch((error) => {
    console.error(`Order confirmation SMS failed for ${orderNumber}:`, error.message);
  });
}

export async function createOrder(req, res) {
  try {
    const requestedMethod = cleanString(req.body?.customer?.paymentMethod);
    if (
      requestedMethod &&
      !["Cash on Delivery", "Full COD", "COD"].includes(requestedMethod)
    ) {
      return res.status(400).json({
        message: "Online and partial COD orders must be started through checkout",
      });
    }
    const zip = cleanString(req.body?.customer?.zipCode || req.body?.customer?.zip_code || req.body?.zipCode);
    const settings = await dbQuery("SELECT eligible_pins FROM payment_settings WHERE id = 1");
    if (!pinIsCodEligible(zip, eligiblePinSet(settings[0]?.eligible_pins))) {
      return res.status(422).json({
        message: "Cash on Delivery is available only for a verified Delhi-NCR COD PIN. Full online payment remains available.",
        code: "NCR_COD_REJECTED",
      });
    }
    const order = await createCodOrder({
      ...(req.body || {}),
      userId: Number(req.customer?.id) || Number(req.body?.userId) || 0,
      idempotencyKey: req.get("Idempotency-Key") || req.body?.idempotencyKey || req.body?.idempotency_key,
    });
    res.status(201).json({ order });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      message: error.message || "Failed to place order",
    });
  }
}

async function createOrderLegacy(req, res) {
  const customer = req.body?.customer || {};
  const items = Array.isArray(req.body?.items) ? req.body.items : [];

  if (!items.length) {
    return res.status(400).json({
      message: "Order must contain at least one item",
    });
  }

  const normalizedItems = [];

  for (const item of items) {
      const quantity = Math.max(1, Number(item.quantity) || 1);
      const isBundle = Boolean(item.isBundle || item.itemType === "Bundle" || item.item_type === "Bundle");
      const productId = isBundle ? null : Number(item.productId || item.product_id || item.id) || null;
      const variantId = Number(item.variantId || item.variant_id) || null;
      let price = toMoney(item.price);
      let variant = null;
      let product = null;

      if (productId && variantId) {
        variant = await findVariantForCart(productId, variantId);

        if (!variant || variant.status !== "Active" || variant.visibility === "Hidden") {
          return res.status(400).json({
            message: `${cleanString(item.name || item.product_name) || "Product"} variant is unavailable`,
          });
        }

        if (Number(variant.stock || 0) < quantity) {
          return res.status(400).json({
            message: `${cleanString(item.name || item.product_name) || "Product"} has only ${variant.stock} unit(s) available for the selected variant`,
          });
        }

        price = toMoney(variant.price);
      } else if (productId) {
        const products = await dbQuery(
          "SELECT id, name, price, stock_quantity, status FROM products WHERE id=? AND deleted_at IS NULL LIMIT 1",
          [productId]
        );
        product = products[0];

        if (!product || product.status !== "Active") {
          return res.status(400).json({
            message: `${cleanString(item.name || item.product_name) || "Product"} is unavailable`,
          });
        }

        if (Number(product.stock_quantity || 0) < quantity) {
          return res.status(400).json({
            message: `${product.name} has only ${product.stock_quantity} unit(s) available`,
          });
        }

        price = toMoney(product.price);
      }

      normalizedItems.push({
        productId,
        variantId,
        variantSku: variant?.sku || cleanString(item.variantSku || item.variant_sku),
        variantTitle: variant?.optionSummary || cleanString(item.variantTitle || item.variant_title),
        variantOptions: variant?.options || item.variantOptions || item.variant_options || [],
        productName: cleanString(item.name || item.product_name) || "Product",
        itemType: isBundle ? "Bundle" : "Product",
        bundleName: isBundle ? cleanString(item.bundleName || item.name) : null,
        bundleItems: isBundle && Array.isArray(item.bundleItems) ? item.bundleItems : [],
        quantity,
        price,
        lineTotal: toMoney(price * quantity),
      });
  }

  const validItems = normalizedItems.filter((item) => item.quantity > 0);

  if (!validItems.length) {
    return res.status(400).json({
      message: "Order items are invalid",
    });
  }

  const subtotal = toMoney(
    req.body?.subtotal ??
      validItems.reduce((sum, item) => sum + item.lineTotal, 0)
  );
  let shippingFee = toMoney(req.body?.shippingFee);
  const taxAmount = toMoney(req.body?.taxAmount);
  let discountAmount = 0;
  let productDiscountAmount = 0;
  let discountCode = cleanString(req.body?.discountCode || req.body?.couponCode);
  let discountId = null;
  let appliedDiscounts = [];

  try {
    const discountResult = await validateDiscountCart({
      code: discountCode,
      items: validItems,
      subtotal,
      shippingFee,
      taxAmount,
      customer,
      paymentMethod: customer.paymentMethod,
      state: customer.state,
    });

    if (discountResult.valid) {
      discountAmount = toMoney(discountResult.totals?.discountAmount);
      productDiscountAmount = toMoney(discountResult.totals?.productDiscountAmount ?? discountAmount);
      shippingFee = toMoney(discountResult.totals?.shippingFee ?? shippingFee);
      appliedDiscounts = discountResult.appliedDiscounts || [];
      discountId = appliedDiscounts[0]?.id || null;
      discountCode = appliedDiscounts[0]?.code || discountCode || null;
    } else if (discountCode) {
      return res.status(400).json({
        message: discountResult.message || "Coupon code is invalid",
      });
    }
  } catch (discountError) {
    console.log("Discount calculation skipped:", discountError.message);
  }

  const totalAmount = toMoney(subtotal + shippingFee + taxAmount - productDiscountAmount);

  const firstName = cleanString(customer.firstName);
  const lastName = cleanString(customer.lastName);
  const customerName =
    cleanString(customer.name) ||
    [firstName, lastName].filter(Boolean).join(" ") ||
    "Guest Customer";

  try {
    const placed = await withOrderTransaction(async (query) => {
      const orderNumber = await allocateCustomerOrderNumber(query);
      const orderResult = await query(
        `
          INSERT INTO orders (
            order_number,
            user_id,
            customer_name,
            customer_email,
            customer_phone,
            street_address,
            city,
            state,
            zip_code,
            payment_method,
            subtotal,
            shipping_fee,
            tax_amount,
            discount_id,
            discount_code,
            discount_amount,
            total_amount,
            order_status
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          orderNumber,
          Number(req.body?.userId || customer.userId) || null,
          customerName,
          cleanString(customer.email) || null,
          cleanString(customer.phoneNumber || customer.phone) || null,
          cleanString(customer.streetAddress) || null,
          cleanString(customer.city) || null,
          cleanString(customer.state) || null,
          cleanString(customer.zipCode) || null,
          cleanString(customer.paymentMethod) || "Cash on Delivery",
          subtotal,
          shippingFee,
          taxAmount,
          discountId,
          discountCode,
          discountAmount,
          totalAmount,
          "Processing",
        ]
      );
      const orderId = orderResult.insertId;

      for (const item of validItems) {
        await query(
          `
            INSERT INTO order_items (
              order_id,
              product_id,
              variant_id,
              variant_sku,
              variant_title,
              variant_options,
              item_type,
              bundle_name,
              bundle_items,
              product_name,
              quantity,
              price,
              line_total
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            orderId,
            item.productId,
            item.variantId,
            item.variantSku || null,
            item.variantTitle || null,
            item.variantOptions?.length ? JSON.stringify(item.variantOptions) : null,
            item.itemType || "Product",
            item.bundleName || null,
            item.bundleItems?.length ? JSON.stringify(item.bundleItems) : null,
            item.productName,
            item.quantity,
            item.price,
            item.lineTotal,
          ]
        );
        if (item.variantId) {
          const deducted = await query(
            "UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ?",
            [item.quantity, item.variantId, item.quantity]
          );
          if (!Number(deducted?.affectedRows || 0)) {
            const error = new Error("Not enough stock");
            error.statusCode = 409;
            throw error;
          }
        } else if (item.productId) {
          const deducted = await query(
            "UPDATE products SET stock_quantity=stock_quantity-? WHERE id=? AND stock_quantity>=?",
            [item.quantity, item.productId, item.quantity]
          );
          if (!Number(deducted?.affectedRows || 0)) {
            const error = new Error("Not enough stock");
            error.statusCode = 409;
            throw error;
          }
        }
      }
      return { orderId, orderNumber };
    }, {
      connect: getConnection,
      begin: beginTransaction,
      commit,
      rollback,
      query: connectionQuery,
    });
    const { orderId, orderNumber } = placed;

    try {
      await refreshLowStockNotifications();
    } catch (stockAlertError) {
      console.log("Low-stock alert refresh skipped:", stockAlertError.message);
    }

    if (appliedDiscounts.length) {
      await recordDiscountUsage({
        discounts: appliedDiscounts,
        orderId,
        customer: {
          ...customer,
          userId: Number(req.body?.userId || customer.userId) || null,
        },
        subtotal,
      });
    }

    try {
      await dbQuery(
        `
          INSERT INTO admin_notifications (type, title, message, link)
          VALUES ('new_order', 'New order received', ?, '/orders')
        `,
        [`${orderNumber} placed by ${customerName} for Rs. ${totalAmount}`]
      );
    } catch (notificationError) {
      console.log("Order notification skipped:", notificationError.message);
    }

    queueOrderConfirmationSms({
      phone: customer.phoneNumber || customer.phone,
      customerName,
      orderNumber,
      totalAmount,
    });

    res.status(201).json({
      order: {
        id: orderNumber,
        databaseId: orderId,
        createdAt: new Date().toISOString(),
        status: "Processing",
        subtotal,
        shippingFee,
        taxAmount,
        discountAmount,
        discountCode,
        total: totalAmount,
        customer,
        items: validItems,
      },
    });
  } catch (error) {
    console.log("Create Order Error:", error);
    const status = Number(error.statusCode) || 500;
    res.status(status).json({
      message: status === 500 ? "Failed to place order" : error.message,
    });
  }
}

export async function downloadOrderInvoice(req, res) {
  const orderNumber = cleanString(req.params.orderNumber);
  const userId = Number(req.customer?.id || 0);
  const email = cleanString(req.query.email);
  const phone = cleanString(req.query.phone);

  if (!orderNumber) {
    return res.status(400).json({ message: "Order number is required" });
  }
  if (!userId) return res.status(401).json({ message: "Authentication is required" });

  try {
    const rows = await dbQuery(
      `
        SELECT
          o.id,
          o.order_number,
          CAST(o.sequential_order_no AS CHAR) AS sequential_order_no,
          o.customer_name,
          o.customer_email,
          o.customer_phone,
          o.street_address,
          o.city,
          o.state,
          o.zip_code,
          o.payment_method,
          o.subtotal,
          o.shipping_fee,
          o.tax_amount,
          o.discount_code,
          o.discount_amount,
          o.total_amount,
          o.payment_status,
          o.amount_paid,
          o.cod_due,
          o.delivery_method,
          o.partial_advance_percent,
          o.porter_booking_reference,
          o.porter_status,
          o.order_status,
          o.tracking_url,
          o.logistics_provider,
          o.delivered_at,
          o.created_at,
          oi.variant_sku,
          oi.variant_title,
          oi.item_type,
          oi.bundle_name,
          oi.bundle_items,
          oi.product_name,
          oi.quantity,
          oi.price,
          oi.line_total,
          oi.gst_inclusive,
          oi.gst_rate,
          oi.gst_amount
        FROM orders o
        LEFT JOIN order_items oi ON o.id = oi.order_id
        WHERE o.order_number = ?
          AND (
            (? > 0 AND o.user_id = ?)
            OR (
              ? = 0
              AND ? <> ''
              AND (o.customer_email = ? OR o.customer_phone = ?)
            )
          )
        ORDER BY oi.id
      `,
      [orderNumber, userId, userId, userId, email || phone, email, phone]
    );

    if (!rows.length) {
      return res.status(404).json({ message: "Order not found" });
    }

    const order = rows[0];
    const doc = new PDFDocument({ margin: 48 });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${order.order_number}-invoice.pdf"`
    );

    doc.pipe(res);

    doc.fontSize(22).text("Golden Creation", { continued: true });
    doc.fontSize(12).text(" Invoice", { align: "right" });
    doc.moveDown();
    doc.fontSize(11).text(`Invoice / Order: ${order.order_number}`);
    doc.text(`Date: ${new Date(order.created_at).toLocaleDateString("en-IN")}`);
    doc.text(`Status: ${order.order_status}`);
    doc.moveDown();

    doc.fontSize(13).text("Bill To", { underline: true });
    doc.fontSize(10).text(order.customer_name || "Customer");
    doc.text(order.customer_email || "");
    doc.text(order.customer_phone || "");
    doc.text(
      [order.street_address, order.city, order.state, order.zip_code]
        .filter(Boolean)
        .join(", ")
    );
    doc.moveDown();

    doc.fontSize(13).text("Items", { underline: true });
    doc.moveDown(0.4);
    rows.forEach((item) => {
      if (!item.product_name) return;
      const productLabel = item.variant_title
        ? `${item.product_name} (${item.variant_title})`
        : item.product_name;
      doc
        .fontSize(10)
        .text(`${productLabel} x ${item.quantity}${Number(item.gst_inclusive) ? " (Inclusive of GST)" : ""}`, { continued: true })
        .text(`Rs. ${Number(item.line_total || item.price * item.quantity || 0).toFixed(2)}`, {
          align: "right",
        });
    });

    doc.moveDown();
    doc.text(`Subtotal: Rs. ${Number(order.subtotal || 0).toFixed(2)}`, { align: "right" });
    if (Number(order.discount_amount || 0) > 0) {
      doc.text(`Discount${order.discount_code ? ` (${order.discount_code})` : ""}: -Rs. ${Number(order.discount_amount || 0).toFixed(2)}`, { align: "right" });
    }
    doc.text(`Shipping: Rs. ${Number(order.shipping_fee || 0).toFixed(2)}`, { align: "right" });
    const includedGst = includedTaxTotal(rows);
    if (includedGst > 0) {
      doc.text(`Included GST: Rs. ${includedGst.toFixed(2)}`, { align: "right" });
    }
    doc.text(
      Number(order.tax_amount || 0) > 0
        ? `Additional GST: Rs. ${Number(order.tax_amount || 0).toFixed(2)}`
        : "GST: Included in product prices",
      { align: "right" }
    );
    doc.fontSize(13).text(`Total: Rs. ${Number(order.total_amount || 0).toFixed(2)}`, {
      align: "right",
    });
    doc.text(`Online / collected: Rs. ${Number(order.amount_paid || 0).toFixed(2)}`, {
      align: "right",
    });
    doc.text(`COD amount due: Rs. ${Number(order.cod_due || 0).toFixed(2)}`, {
      align: "right",
    });
    doc.moveDown();
    doc.fontSize(10).text(`Payment Method: ${order.payment_method || "Not specified"}`);
    if (order.delivery_method === "Porter") {
      doc.moveDown(0.4);
      doc.fontSize(10).text("Delivery: Local Delivery via Porter — At Buyer's Cost");
      doc.fontSize(10).text("Porter's delivery charge is paid by the buyer to Porter and is not included in this invoice.");
      if (order.porter_booking_reference) {
        doc.fontSize(10).text(`Porter booking: ${order.porter_booking_reference}`);
      }
    }
    doc.text(`Payment Status: ${order.payment_status || "Pending"}`);
    doc.moveDown(2);
    doc.fontSize(9).fillColor("#666").text("Thank you for shopping with Golden Creation.");

    doc.end();
  } catch (error) {
    console.log("Invoice Error:", error);
    res.status(500).json({ message: "Failed to generate invoice" });
  }
}

function safeCustomerTrackingUrl(awb) {
  try {
    return trackingUrl(awb);
  } catch {
    return "";
  }
}

function customerShipmentSummary(shipment, scans = []) {
  const awb = String(shipment?.awb_number || "").trim();
  const mock = awb.startsWith("MOCK-");
  if (!shipment) return null;
  if (mock) {
    return {
      testOnly: true,
      shipmentStatus: "TEST ONLY",
      awb: null,
      trackingUrl: "",
      scans: [],
      lastUpdated: shipment.updated_at || null,
      realShipment: false,
    };
  }
  return {
    testOnly: false,
    shipmentStatus: String(shipment.provider_status || shipment.booking_status || "").trim() || "Unavailable",
    awb: awb || null,
    trackingUrl: awb ? safeCustomerTrackingUrl(awb) : "",
    scans: scans.map((scan) => ({
      status: String(scan.raw_status || "").trim(),
      scannedAt: String(scan.scanned_at || "").trim(),
      location: String(scan.location || "").trim(),
    })).filter((scan) => scan.status && scan.scannedAt),
    lastUpdated: shipment.updated_at || scans[0]?.scanned_at || null,
    realShipment: Boolean(awb),
  };
}

async function attachCustomerShipments(ordersById) {
  const ids = [...ordersById.keys()];
  if (!ids.length) return;
  try {
    const placeholders = ids.map(() => "?").join(",");
    const shipments = await dbQuery(
      `SELECT order_id, booking_status, awb_number, provider_status, updated_at
         FROM delhivery_shipments
        WHERE order_id IN (${placeholders})
          AND booking_status <> 'packing_saved'
        ORDER BY id DESC`,
      ids
    );
    const latest = new Map();
    for (const row of Array.isArray(shipments) ? shipments : []) {
      if (!latest.has(row.order_id)) latest.set(row.order_id, row);
    }
    const awbs = [...latest.values()]
      .map((row) => String(row.awb_number || "").trim())
      .filter((awb) => awb && !awb.startsWith("MOCK-"));
    const scansByAwb = new Map();
    if (awbs.length) {
      const scanRows = await dbQuery(
        `SELECT awb_number, raw_status, scanned_at, location
           FROM delhivery_tracking_events
          WHERE awb_number IN (${awbs.map(() => "?").join(",")})
          ORDER BY scanned_at DESC`,
        awbs
      );
      for (const scan of Array.isArray(scanRows) ? scanRows : []) {
        const list = scansByAwb.get(scan.awb_number) || [];
        if (list.length < 8) list.push(scan);
        scansByAwb.set(scan.awb_number, list);
      }
    }
    for (const [orderId, order] of ordersById.entries()) {
      const shipment = latest.get(orderId) || null;
      order.shipment = customerShipmentSummary(shipment, scansByAwb.get(String(shipment?.awb_number || "")) || []);
    }
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE") throw error;
    for (const order of ordersById.values()) order.shipment = null;
  }
}

export async function getCustomerOrders(req, res) {
  const userId = Number(req.customer?.id || 0);
  const email = cleanString(req.query.email);
  const phone = cleanString(req.query.phone);

  if (!userId) return res.status(401).json({ message: "Authentication is required" });

  try {
    const rows = await dbQuery(
      `
        SELECT
          o.id,
          o.order_number,
          CAST(o.sequential_order_no AS CHAR) AS sequential_order_no,
          o.customer_name,
          o.customer_email,
          o.customer_phone,
          o.street_address,
          o.city,
          o.state,
          o.zip_code,
          o.payment_method,
          o.subtotal,
          o.shipping_fee,
          o.tax_amount,
          o.discount_code,
          o.discount_amount,
          o.total_amount,
          o.payment_status,
          o.amount_paid,
          o.cod_due,
          o.delivery_method,
          o.partial_advance_percent,
          o.porter_booking_reference,
          o.porter_status,
          o.order_status,
          o.tracking_url,
          o.logistics_provider,
          o.delivered_at,
          o.created_at,
          oi.product_id,
          oi.variant_id,
          oi.variant_sku,
          oi.variant_title,
          oi.variant_options,
          oi.item_type,
          oi.bundle_name,
          oi.bundle_items,
          oi.product_name,
          oi.quantity,
          oi.price
        FROM orders o
        LEFT JOIN order_items oi
        ON o.id = oi.order_id
        WHERE (? > 0 AND o.user_id = ?)
           OR (
             ? = 0
             AND (
               (? <> '' AND o.customer_email = ?)
               OR (? <> '' AND o.customer_phone = ?)
             )
           )
        ORDER BY o.created_at DESC
      `,
      [userId, userId, userId, email, email, phone, phone]
    );

    const ordersById = new Map();

    rows.forEach((row) => {
      if (!ordersById.has(row.id)) {
        ordersById.set(row.id, {
          id: row.order_number,
          orderNumber: row.order_number,
          sequentialOrderNo: row.sequential_order_no
            ? String(row.sequential_order_no).padStart(2, "0")
            : "",
          createdAt: row.created_at,
          status: row.order_status,
          trackingUrl: row.tracking_url || "",
          logisticsProvider: row.logistics_provider || "",
          deliveredAt: row.delivered_at || null,
          subtotal: Number(row.subtotal) || 0,
          shippingFee: Number(row.shipping_fee) || 0,
          taxAmount: Number(row.tax_amount) || 0,
          discountCode: row.discount_code || "",
          discountAmount: Number(row.discount_amount) || 0,
          total: Number(row.total_amount) || 0,
          paymentStatus: row.payment_status || "Pending",
          amountPaid: Number(row.amount_paid) || 0,
          codDue: Number(row.cod_due) || 0,
          customer: {
            name: row.customer_name,
            email: row.customer_email,
            phoneNumber: row.customer_phone,
            streetAddress: row.street_address,
            city: row.city,
            state: row.state,
            zipCode: row.zip_code,
            paymentMethod: row.payment_method,
          },
          items: [],
        });
      }

      if (row.product_name) {
        let variantOptions = [];

        try {
          variantOptions =
            typeof row.variant_options === "string"
              ? JSON.parse(row.variant_options || "[]")
              : row.variant_options || [];
        } catch {
          variantOptions = [];
        }

        ordersById.get(row.id).items.push({
          id: row.product_id,
          productId: row.product_id,
          variantId: row.variant_id,
          variantSku: row.variant_sku || "",
          variantTitle: row.variant_title || "",
          variantOptions,
          itemType: row.item_type || "Product",
          isBundle: row.item_type === "Bundle",
          bundleName: row.bundle_name || "",
          bundleItems: parseJsonArray(row.bundle_items),
          name: row.product_name,
          quantity: Number(row.quantity) || 1,
          price: Number(row.price) || 0,
        });
      }
    });

    const orders = Array.from(ordersById.values());
    await attachCustomerShipments(ordersById);
    res.json({
      orders,
    });
  } catch (error) {
    console.log("Customer Orders Error:", error);

    res.status(500).json({
      message: "Failed to load orders",
    });
  }
}
