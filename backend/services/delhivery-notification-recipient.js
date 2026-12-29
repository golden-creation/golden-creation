/**
 * Loads shipment-notification recipient fields from stored order/shipment rows.
 * Does not invent customer consent. Missing verified permission stays unverified.
 */

import { trackingUrl } from "./delhivery-lifecycle.js";

const EMAIL_CONSENT_COLUMNS = Object.freeze([
  "shipment_email_updates",
  "customer_email_consent",
  "email_consent",
  "shipment_email_consent",
  "transactional_email_consent",
]);
const SMS_CONSENT_COLUMNS = Object.freeze([
  "shipment_sms_updates",
  "customer_sms_consent",
  "sms_consent",
  "shipment_sms_consent",
  "transactional_sms_consent",
]);

function clean(value) {
  return String(value ?? "").trim();
}

function truthyConsent(value) {
  if (value === true || value === 1) return true;
  const text = clean(value).toLowerCase();
  return text === "1" || text === "true" || text === "yes" || text === "on";
}

function firstPresent(row, keys) {
  for (const key of keys) {
    if (row && Object.prototype.hasOwnProperty.call(row, key) && row[key] != null && clean(row[key]) !== "") {
      return row[key];
    }
  }
  return null;
}

export function readVerifiedCommunicationPermission(source = {}) {
  const emailRaw = firstPresent(source, [
    "shipment_email_updates",
    "emailConsent",
    "customer_email_consent",
    "consentEmail",
    ...EMAIL_CONSENT_COLUMNS,
  ]);
  const smsRaw = firstPresent(source, [
    "shipment_sms_updates",
    "smsConsent",
    "customer_sms_consent",
    "consentSms",
    ...SMS_CONSENT_COLUMNS,
  ]);
  return Object.freeze({
    emailConsent: truthyConsent(emailRaw),
    smsConsent: truthyConsent(smsRaw),
    emailPermissionVerified: emailRaw != null,
    smsPermissionVerified: smsRaw != null,
    inventedConsent: false,
  });
}

async function loadConsentColumns(query) {
  if (typeof query !== "function") return { order: [], user: [] };
  try {
    const rows = await query(
      `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('orders', 'users')
          AND COLUMN_NAME IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...EMAIL_CONSENT_COLUMNS, ...SMS_CONSENT_COLUMNS]
    );
    const order = [];
    const user = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const table = clean(row.tableName || row.TABLE_NAME).toLowerCase();
      const column = clean(row.columnName || row.COLUMN_NAME);
      if (!column) continue;
      if (table === "orders") order.push(column);
      if (table === "users") user.push(column);
    }
    return { order, user };
  } catch {
    return { order: [], user: [] };
  }
}

function consentSelect(columns, alias) {
  return columns.map((column) => `${alias}.${column} AS ${column}`).join(", ");
}

/**
 * Hydrates one claimed outbox row with stored recipient, identity, AWB and tracking URL.
 * Consent is copied only from stored verified permission columns.
 */
export async function hydrateNotificationDispatchRow(row = {}, deps = {}) {
  const query = deps.query;
  const orderId = Number(row.order_id || row.orderId);
  const shipmentId = Number(row.shipment_id || row.shipmentId);
  const hydrated = {
    ...row,
    inventedConsent: false,
  };

  if (typeof query !== "function" || !Number.isInteger(orderId) || orderId <= 0) {
    const permission = readVerifiedCommunicationPermission(hydrated);
    return {
      ...hydrated,
      emailConsent: permission.emailConsent,
      smsConsent: permission.smsConsent,
      customer_email_consent: permission.emailConsent,
      customer_sms_consent: permission.smsConsent,
    };
  }

  const consentColumns = deps.consentColumns || await loadConsentColumns(query);
  const orderConsentSql = consentSelect(consentColumns.order, "o");
  const userConsentSql = consentSelect(consentColumns.user, "u");
  const extraSelect = [orderConsentSql, userConsentSql].filter(Boolean).join(", ");
  const userJoin = consentColumns.user.length
    ? "LEFT JOIN users u ON u.id = o.user_id"
    : "";

  const orders = await query(
    `SELECT o.id, o.order_number, o.customer_name, o.customer_email, o.customer_phone, o.user_id
            ${extraSelect ? `, ${extraSelect}` : ""}
       FROM orders o
       ${userJoin}
      WHERE o.id = ?
      LIMIT 1`,
    [orderId]
  );
  const order = Array.isArray(orders) ? orders[0] : null;

  let shipment = null;
  if (Number.isInteger(shipmentId) && shipmentId > 0) {
    const shipments = await query(
      `SELECT id, order_id, order_number, awb_number, cod_amount
         FROM delhivery_shipments
        WHERE id = ?
        LIMIT 1`,
      [shipmentId]
    );
    shipment = Array.isArray(shipments) ? shipments[0] : null;
  }

  const awb = clean(shipment?.awb_number || row.awb_number || row.awbNumber || row.awb);
  let link = "";
  try {
    if (awb) link = trackingUrl(awb);
  } catch {
    link = "";
  }

  const permissionSource = {
    ...(order || {}),
    emailConsent: row.emailConsent,
    smsConsent: row.smsConsent,
    customer_email_consent: row.customer_email_consent,
    customer_sms_consent: row.customer_sms_consent,
  };
  const permission = readVerifiedCommunicationPermission(permissionSource);

  return {
    ...hydrated,
    order_id: orderId,
    orderId,
    shipment_id: Number.isInteger(shipmentId) && shipmentId > 0 ? shipmentId : (row.shipment_id || row.shipmentId || null),
    order_number: clean(order?.order_number || shipment?.order_number || row.order_number || row.orderNumber),
    orderNumber: clean(order?.order_number || shipment?.order_number || row.order_number || row.orderNumber),
    customer_name: clean(order?.customer_name || row.customer_name || row.customerName),
    customerName: clean(order?.customer_name || row.customer_name || row.customerName),
    recipient_email: clean(order?.customer_email || row.recipient_email || row.recipientEmail),
    recipientEmail: clean(order?.customer_email || row.recipient_email || row.recipientEmail),
    recipient_phone: clean(order?.customer_phone || row.recipient_phone || row.recipientPhone),
    recipientPhone: clean(order?.customer_phone || row.recipient_phone || row.recipientPhone),
    awb_number: awb,
    awb,
    tracking_url: link,
    trackingUrl: link,
    cod_due: shipment?.cod_amount ?? row.cod_due ?? row.codDue ?? null,
    emailConsent: permission.emailConsent,
    smsConsent: permission.smsConsent,
    customer_email_consent: permission.emailConsent,
    customer_sms_consent: permission.smsConsent,
    emailPermissionVerified: permission.emailPermissionVerified,
    smsPermissionVerified: permission.smsPermissionVerified,
    inventedConsent: false,
  };
}

export async function hydrateNotificationDispatchRows(rows = [], deps = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const consentColumns = typeof deps.query === "function"
    ? await loadConsentColumns(deps.query)
    : { order: [], user: [] };
  const hydrated = [];
  for (const row of list) {
    hydrated.push(await hydrateNotificationDispatchRow(row, { ...deps, consentColumns }));
  }
  return hydrated;
}
