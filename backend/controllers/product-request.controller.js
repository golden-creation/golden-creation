import db from "../config/db.js";
import {
  findOpenDuplicate,
  isAvailableOnRequestFlag,
  loadRequestTarget,
  requestStatuses,
  validateProductRequestInput,
} from "../services/available-on-request.service.js";

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

function clean(value) {
  return String(value || "").trim();
}

function clientIp(req) {
  const forwardedFor = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwardedFor || req.ip || req.socket?.remoteAddress || "";
}

export async function createProductRequest(req, res) {
  const productId = Number(req.body?.productId || req.body?.product_id);
  const variantId = Number(req.body?.variantId || req.body?.variant_id) || null;
  if (!productId) {
    return res.status(400).json({ message: "Product is required" });
  }

  const validated = validateProductRequestInput(req.body || {});
  if (!validated.ok) {
    return res.status(validated.status).json({ message: validated.message });
  }

  try {
    const target = await loadRequestTarget(dbQuery, { productId, variantId });
    if (!target.ok) {
      return res.status(target.status).json({ message: target.message });
    }

    const duplicate = await findOpenDuplicate(dbQuery, {
      productId,
      variantId: target.variant?.id || null,
      email: validated.value.email,
      mobile: validated.value.mobile,
    });
    if (duplicate) {
      return res.status(409).json({
        message: "A request for this product is already open. Our team will contact you after review.",
      });
    }

    const recent = await dbQuery(
      `SELECT COUNT(*) AS total
         FROM product_requests
        WHERE (email = ? OR mobile = ? OR request_ip = ?)
          AND created_at >= DATE_SUB(NOW(), INTERVAL 15 MINUTE)`,
      [validated.value.email, validated.value.mobile, clientIp(req)]
    );
    if (Number(recent[0]?.total || 0) >= 5) {
      return res.status(429).json({ message: "Too many requests. Please wait and try again." });
    }

    const result = await dbQuery(
      `INSERT INTO product_requests
        (product_id, variant_id, product_name, sku, variant_label, customer_name, mobile, email, quantity, remarks, status, request_ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New', ?)`,
      [
        productId,
        target.variant?.id || null,
        target.product.name,
        target.sku,
        target.variantLabel,
        validated.value.customerName,
        validated.value.mobile,
        validated.value.email,
        validated.value.quantity,
        validated.value.remarks || null,
        clientIp(req) || null,
      ]
    );

    await dbQuery(
      `INSERT INTO admin_notifications (type, title, message, reference_id, is_read)
       VALUES ('Product Request', 'New product request', ?, ?, FALSE)`,
      [`${validated.value.customerName} requested ${target.product.name}`, result.insertId]
    ).catch(() => {});

    return res.status(201).json({
      message: "Your request has been received. Our team will contact you after checking availability. This is not a reservation or order.",
      requestId: Number(result.insertId),
    });
  } catch (error) {
    console.error("Product request submission failed:", error);
    return res.status(500).json({ message: "Unable to submit request" });
  }
}

export async function getAdminProductRequests(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 50));
  const offset = (page - 1) * limit;
  const q = clean(req.query.q);
  const status = clean(req.query.status);
  const conditions = [];
  const values = [];

  if (q) {
    conditions.push("(customer_name LIKE ? OR email LIKE ? OR mobile LIKE ? OR product_name LIKE ? OR sku LIKE ? OR remarks LIKE ?)");
    const term = `%${q}%`;
    values.push(term, term, term, term, term, term);
  }
  if (status) {
    conditions.push("status = ?");
    values.push(status);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  try {
    const [rows, countRows] = await Promise.all([
      dbQuery(
        `SELECT * FROM product_requests ${where}
         ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...values, limit, offset]
      ),
      dbQuery(`SELECT COUNT(*) AS total FROM product_requests ${where}`, values),
    ]);
    return res.json({
      requests: rows,
      pagination: {
        page,
        limit,
        total: Number(countRows[0]?.total || 0),
        totalPages: Math.max(1, Math.ceil(Number(countRows[0]?.total || 0) / limit)),
      },
    });
  } catch (error) {
    return res.status(500).json({ message: "Unable to load product requests" });
  }
}

export async function updateAdminProductRequest(req, res) {
  const id = Number(req.params.id);
  const status = clean(req.body?.status);
  const adminNotes = clean(req.body?.adminNotes || req.body?.admin_notes);
  if (!id || !requestStatuses().includes(status)) {
    return res.status(400).json({ message: "A valid product request status is required" });
  }

  try {
    const result = await dbQuery(
      `UPDATE product_requests
          SET status = ?, admin_notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [status, adminNotes || null, id]
    );
    if (!result.affectedRows) {
      return res.status(404).json({ message: "Product request not found" });
    }
    return res.json({ message: "Product request updated" });
  } catch (error) {
    return res.status(500).json({ message: "Unable to update product request" });
  }
}

export async function bulkSetAvailableOnRequest(req, res) {
  const ids = [...new Set((req.body?.ids || []).map(Number).filter(Boolean))];
  const enabled = isAvailableOnRequestFlag(req.body?.enabled);
  if (!ids.length) {
    return res.status(400).json({ message: "Select products first" });
  }

  try {
    const placeholders = ids.map(() => "?").join(", ");
    const result = await dbQuery(
      `UPDATE products
          SET available_on_request = ?
        WHERE id IN (${placeholders})
          AND deleted_at IS NULL`,
      [enabled ? 1 : 0, ...ids]
    );
    return res.json({
      message: enabled ? "Available on Request enabled" : "Available on Request disabled",
      updated: Number(result.affectedRows || 0),
      enabled,
    });
  } catch (error) {
    return res.status(500).json({ message: "Unable to update Available on Request" });
  }
}
