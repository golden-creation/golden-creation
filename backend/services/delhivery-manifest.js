import PDFDocument from "pdfkit";
import db from "../config/db.js";
import { buildInternalManifest } from "./delhivery-label.js";

function query(connection, sql, params = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

function transaction(work) {
  return new Promise((resolve, reject) => {
    db.getConnection((error, connection) => {
      if (error) return reject(error);
      connection.beginTransaction((beginError) => {
        if (beginError) {
          connection.release();
          return reject(beginError);
        }
        work(connection).then((result) => {
          connection.commit((commitError) => {
            connection.release();
            if (commitError) reject(commitError);
            else resolve(result);
          });
        }).catch((workError) => {
          connection.rollback(() => {
            connection.release();
            reject(workError);
          });
        });
      });
    });
  });
}

const SHIPMENT_SQL = `SELECT s.id, s.order_number AS orderNumber, s.parcel_reference AS parcelReference, s.awb_number AS awbNumber,
  s.booking_status AS bookingStatus, s.payment_mode AS paymentMode, s.cod_amount AS codAmount, s.shipping_mode AS shippingMode,
  s.pickup_location AS pickupLocation, s.packed_weight_grams AS packedWeightGrams, o.city, o.state, o.zip_code AS pin,
  EXISTS(SELECT 1 FROM delhivery_manifest_entries e WHERE e.shipment_id = s.id AND e.entry_status = 'active') AS activeManifest
  FROM delhivery_shipments s
  LEFT JOIN orders o ON o.id = s.order_id`;

export async function loadManifestShipments(ids) {
  const unique = [...new Set(ids.map(Number).filter((id) => id > 0))];
  if (!unique.length) return [];
  return transaction(async (connection) => {
    const rows = await query(connection, `${SHIPMENT_SQL} WHERE s.id IN (${unique.map(() => "?").join(",")}) FOR UPDATE`, unique);
    return rows.map((row) => ({ ...row, activeManifest: Boolean(row.activeManifest) }));
  });
}

export async function saveInternalManifest(ids, { preparedBy = "", adminId = null, reference = "", testOnly = false } = {}) {
  return transaction(async (connection) => {
    const unique = [...new Set(ids.map(Number).filter((id) => id > 0))];
    const rows = unique.length ? await query(connection, `${SHIPMENT_SQL} WHERE s.booking_status <> 'packing_saved' AND s.id IN (${unique.map(() => "?").join(",")}) FOR UPDATE`, unique) : [];
    const manifest = buildInternalManifest(rows.map((row) => ({ ...row, activeManifest: Boolean(Number(row.activeManifest)) })), { preparedBy, reference, testOnly });
    const inserted = await query(
      connection,
      "INSERT INTO delhivery_manifests (manifest_reference, pickup_location, shipping_mode, manifest_status, prepared_by) VALUES (?, ?, ?, 'active', ?)",
      [manifest.manifestReference, manifest.pickupLocation, manifest.shippingMode, adminId]
    );
    for (const entry of manifest.entries) {
      await query(connection, "INSERT INTO delhivery_manifest_entries (manifest_id, shipment_id, entry_status) VALUES (?, ?, 'active')", [inserted.insertId, entry.shipmentId]);
    }
    await query(connection, "INSERT INTO delhivery_manifest_events (manifest_id, event_type, detail, created_by) VALUES (?, 'created', 'Internal dispatch manifest saved', ?)", [inserted.insertId, adminId]);
    return { status: 201, manifestId: inserted.insertId, ...manifest, providerManifest: false, marksDispatched: false };
  }).catch((error) => {
    if (error?.code === "ER_DUP_ENTRY" || error?.code === "MANIFEST_DUPLICATE") return { status: 409, message: "This shipment is already on an active handover manifest." };
    if (error?.code?.startsWith("MANIFEST_") || error?.code === "MOCK_AWB_BLOCKED" || error?.code === "ORDER_106_BLOCKED" || error?.code === "PROTECTED_LIVE_SHIPMENT") {
      return { status: 422, message: error.message, code: error.code };
    }
    throw error;
  });
}

export async function listManifests() {
  return transaction((connection) => query(connection, "SELECT id, manifest_reference AS manifestReference, pickup_location AS pickupLocation, shipping_mode AS shippingMode, manifest_status AS manifestStatus, created_at AS createdAt FROM delhivery_manifests ORDER BY id DESC LIMIT 50"));
}

export async function manifestDocument(id, { reprint = false, adminId = null } = {}) {
  return transaction(async (connection) => {
    const manifests = await query(connection, "SELECT id, manifest_reference AS manifestReference, pickup_location AS pickupLocation, shipping_mode AS shippingMode, created_at AS createdAt, prepared_by AS preparedBy FROM delhivery_manifests WHERE id = ? LIMIT 1", [id]);
    if (!manifests[0]) return { status: 404, message: "Manifest was not found." };
    const entries = await query(connection, `SELECT s.order_number AS orderNumber, s.awb_number AS awb, s.payment_mode AS paymentMode, s.cod_amount AS codAmount, s.packed_weight_grams AS packedWeightGrams, o.city, o.state, o.zip_code AS pin
      FROM delhivery_manifest_entries e JOIN delhivery_shipments s ON s.id = e.shipment_id LEFT JOIN orders o ON o.id = s.order_id WHERE e.manifest_id = ?`, [id]);
    if (reprint) await query(connection, "INSERT INTO delhivery_manifest_events (manifest_id, event_type, detail, created_by) VALUES (?, 'reprint', 'Internal dispatch manifest reprinted', ?)", [id, adminId]);
    const header = manifests[0];
    return {
      status: 200,
      manifest: {
        manifestReference: header.manifestReference,
        createdAt: header.createdAt,
        pickupLocation: header.pickupLocation,
        shippingMode: header.shippingMode,
        entries,
        totalOrders: new Set(entries.map((entry) => entry.orderNumber)).size,
        totalParcels: entries.length,
        totalPackedWeightGrams: entries.reduce((sum, entry) => sum + Number(entry.packedWeightGrams || 0), 0),
        totalCodAmount: entries.reduce((sum, entry) => sum + Number(entry.codAmount || 0), 0),
        providerManifest: false,
      },
    };
  });
}

export function renderManifestPdf(manifest) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, compress: false });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.fontSize(18).text("Golden Creation");
    doc.fontSize(14).text("INTERNAL DISPATCH MANIFEST");
    doc.fontSize(10).text("This is not an official Delhivery manifest.");
    if ((manifest.entries || []).some((entry) => String(entry.awb || "").startsWith("MOCK-"))) {
      doc.fontSize(12).text("TEST ONLY — NOT FOR COURIER DISPATCH");
    }
    doc.moveDown();
    doc.text(`Manifest number: ${manifest.manifestReference}`);
    doc.text(`Date: ${manifest.createdAt}`);
    doc.text(`Pickup location: ${manifest.pickupLocation}`);
    doc.text(`Shipping mode: ${manifest.shippingMode}`);
    doc.moveDown();
    for (const entry of manifest.entries) {
      doc.text(`${entry.orderNumber} | AWB ${entry.awb} | ${entry.city || ""} ${entry.state || ""} ${entry.pin || ""} | ${entry.paymentMode} COD ${entry.codAmount} | ${entry.packedWeightGrams} g`);
    }
    doc.moveDown();
    doc.text(`Total orders: ${manifest.totalOrders}`);
    doc.text(`Total parcels: ${manifest.totalParcels}`);
    doc.text(`Total packed weight: ${manifest.totalPackedWeightGrams} g`);
    doc.text(`Total COD: ${manifest.totalCodAmount}`);
    doc.moveDown();
    doc.text("Golden Creation signature: ____________________");
    doc.text("Pickup executive signature: ____________________");
    doc.end();
  });
}
