import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import "../config/load-env.js";

const { default: orderRoutes } = await import("../routes/order.routes.js");
const { default: checkoutRoutes } = await import("../routes/checkout.routes.js");
const { default: expansionRoutes } = await import("../routes/expansion.routes.js");
const { default: productRoutes } = await import("../routes/product.routes.js");
const { default: adminRoutes } = await import("../routes/admin.routes.js");
const { default: customerRoutes } = await import("../routes/customer.routes.js");
const { issueCustomerSession } = await import("../services/customer-session.service.js");
const { dbQuery } = await import("../services/commerce.service.js");
const { refreshLowStockNotifications } = await import("../controllers/expansion.controller.js");

const app = express();
app.use(express.json());
app.use("/api/orders", orderRoutes);
app.use("/api/checkout", checkoutRoutes);
app.use("/api/products", productRoutes);
app.use("/api/customer", customerRoutes);
app.use("/api", expansionRoutes);
app.use("/api/admin", adminRoutes);
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;

async function call(method, path, body, token) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get("content-type") || "";
  if (type.includes("pdf")) return { status: response.status, body: { pdf: (await response.arrayBuffer()).byteLength } };
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function customer(name, email, phone) {
  const created = await dbQuery("INSERT INTO users (name, email, phone, is_verified) VALUES (?, ?, ?, 1)", [name, email, phone]);
  const session = await issueCustomerSession({ id: created.insertId, name, email, phone });
  return { id: created.insertId, email, phone, token: session.session.accessToken };
}

const owner = await customer("Owner", "owner@goldencreation.test", "9876510001");
const other = await customer("Other", "other@goldencreation.test", "9876510002");
await dbQuery(
  `INSERT INTO orders (order_number, user_id, customer_name, customer_email, customer_phone, order_status, payment_status,
     total_amount, razorpay_order_id, created_at, delivered_at)
   VALUES ('GC-OWN-1', ?, 'Owner', ?, ?, 'Delivered', 'Paid', 100, 'order_own', NOW(), NOW())`,
  [owner.id, owner.email, owner.phone]
);
const contact = `email=${encodeURIComponent(owner.email)}&phone=${owner.phone}`;

for (const [method, path] of [
  ["GET", `/api/orders?${contact}`],
  ["GET", `/api/orders/GC-OWN-1/invoice?${contact}`],
  ["POST", "/api/orders"],
  ["POST", "/api/checkout/quote"],
  ["POST", "/api/checkout/payments/razorpay/order"],
  ["POST", "/api/checkout/payments/razorpay/verify"],
  ["GET", `/api/checkout/payments/GC-OWN-1/status?${contact}`],
  ["GET", `/api/returns?${contact}`],
  ["POST", "/api/returns"],
  ["POST", "/api/products/1/reviews"],
]) {
  const result = await call(method, path, method === "POST" ? { email: owner.email, phone: owner.phone, orderNumber: "GC-OWN-1" } : undefined);
  assert.equal(result.status, 401, `${method} ${path}`);
}

assert.notEqual((await call("POST", "/api/checkout/payment-preview", { items: [] })).status, 401);

const mine = await call("GET", "/api/orders", undefined, owner.token);
assert.equal(mine.status, 200);
assert.deepEqual(mine.body.orders.map((order) => order.orderNumber), ["GC-OWN-1"]);
const theirs = await call("GET", `/api/orders?${contact}`, undefined, other.token);
assert.deepEqual(theirs.body.orders, []);
assert.deepEqual((await call("GET", `/api/customer/orders?${contact}`, undefined, other.token)).body.orders, []);

const invoice = await call("GET", "/api/orders/GC-OWN-1/invoice", undefined, owner.token);
assert.equal(invoice.status, 200);
assert.ok(invoice.body.pdf > 0);
assert.equal((await call("GET", `/api/orders/GC-OWN-1/invoice?${contact}`, undefined, other.token)).status, 404);
assert.equal((await call("GET", `/api/customer/orders/GC-OWN-1/invoice?${contact}`, undefined, other.token)).status, 404);

assert.equal((await call("GET", "/api/checkout/payments/GC-OWN-1/status", undefined, owner.token)).status, 200);
assert.equal((await call("GET", `/api/checkout/payments/GC-OWN-1/status?${contact}`, undefined, other.token)).status, 404);
const signature = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update("order_own|pay_own").digest("hex");
const verifyBody = { razorpay_order_id: "order_own", razorpay_payment_id: "pay_own", razorpay_signature: signature };
assert.equal((await call("POST", "/api/checkout/payments/razorpay/verify", verifyBody, other.token)).status, 404);

const returnBody = { orderNumber: "GC-OWN-1", requestType: "Return", reason: "Test", email: owner.email, phone: owner.phone };
assert.equal((await call("POST", "/api/returns", returnBody, other.token)).status, 404);
assert.equal((await call("POST", "/api/returns", returnBody, owner.token)).status, 201);
assert.equal((await call("GET", "/api/returns", undefined, owner.token)).body.requests.length, 1);
assert.equal((await call("GET", `/api/returns?${contact}`, undefined, other.token)).body.requests.length, 0);

const cod = await call("POST", "/api/orders", { customer: { paymentMethod: "Online" } }, owner.token);
assert.equal(cod.status, 400);

const hash = await bcrypt.hash("closure-pass", 4);
const superAdmin = (await dbQuery("INSERT INTO admins (name, email, password, role, status, permissions) VALUES ('Super', 'super@goldencreation.test', ?, 'Super Admin', 'Active', '[]')", [hash])).insertId;
const developer = (await dbQuery("INSERT INTO admins (name, email, password, role, status, permissions) VALUES ('Dev', 'dev@goldencreation.test', ?, 'Technical Developer', 'Active', '[]')", [hash])).insertId;
const staff = (await dbQuery("INSERT INTO admins (name, email, password, role, status, permissions) VALUES ('Staff', 'staff@goldencreation.test', ?, 'Store Manager', 'Active', '[\"users\"]')", [hash])).insertId;
const login = async (email) => (await call("POST", "/api/admin/login", { email, password: "closure-pass" })).body.token;

const first = await login("super@goldencreation.test");
const second = await login("super@goldencreation.test");
assert.notEqual(first, second);
assert.equal((await call("GET", "/api/admin/profile", undefined, first)).status, 200);
assert.equal((await call("POST", "/api/admin/logout", {}, first)).status, 200);
assert.equal((await call("GET", "/api/admin/profile", undefined, first)).status, 401);
assert.equal((await call("PUT", "/api/products/1", {}, first)).status, 401);
assert.equal((await call("DELETE", "/api/products/1", undefined, first)).status, 401);
assert.equal((await call("GET", "/api/admin/profile", undefined, second)).status, 200);
const [revocation] = await dbQuery("SELECT challenge_token_hash FROM admin_auth_otps WHERE purpose = 'session_revoked'");
assert.equal(revocation.challenge_token_hash, crypto.createHash("sha256").update(first).digest("hex"));

const legacy = jwt.sign({ id: developer, role: "Technical Developer", type: "admin" }, process.env.JWT_SECRET, { expiresIn: "1h" });
await dbQuery(
  "INSERT INTO admin_auth_otps (admin_id, purpose, otp_hash, challenge_token_hash, expires_at, consumed_at) VALUES (?, 'session_revoked', 'revoked', ?, DATE_ADD(NOW(), INTERVAL 1 HOUR), NOW())",
  [developer, crypto.createHash("sha256").update(legacy).digest("hex")]
);
assert.equal((await call("GET", "/api/admin/profile", undefined, legacy)).status, 401);

const devToken = await login("dev@goldencreation.test");
assert.equal((await call("GET", "/api/admin/profile", undefined, devToken)).status, 200);
assert.equal((await call("PUT", `/api/admin/staff/${superAdmin}`, { status: "Inactive" }, devToken)).status, 403);
assert.equal((await call("POST", "/api/admin/staff", { name: "New", email: "new@goldencreation.test", role: "Technical Developer" }, devToken)).status, 403);
const staffToken = await login("staff@goldencreation.test");
assert.equal((await call("PUT", `/api/admin/staff/${staff}`, { role: "Technical Developer" }, staffToken)).status, 403);
assert.equal((await call("PUT", `/api/admin/staff/${developer}`, { status: "Inactive" }, staffToken)).status, 403);
const [superRow] = await dbQuery("SELECT role, status FROM admins WHERE id = ?", [superAdmin]);
assert.deepEqual({ ...superRow }, { role: "Super Admin", status: "Active" });

const one = (await dbQuery("INSERT INTO products (name, stock_quantity, reorder_level) VALUES ('One', 10, 2)")).insertId;
const two = (await dbQuery("INSERT INTO products (name, stock_quantity, reorder_level) VALUES ('Two', 0, 2)")).insertId;
await dbQuery("INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reorder_level) VALUES (?, 'shop', 1, 2), (?, 'warehouse', 9, 2)", [one, one]);
await refreshLowStockNotifications(one);
let states = await dbQuery("SELECT catalog, product_id, is_low FROM low_stock_alert_state ORDER BY catalog");
assert.deepEqual(states.map((row) => [row.catalog, row.product_id, Number(row.is_low)]), [["store", one, 1], ["warehouse", one, 0], ["website", one, 0]]);
const alerts = async () => Number((await dbQuery("SELECT COUNT(*) n FROM admin_notifications WHERE type = 'low_stock'"))[0].n);
assert.equal(await alerts(), 1);
await Promise.all([refreshLowStockNotifications(one), refreshLowStockNotifications(one)]);
assert.equal(await alerts(), 1);
await dbQuery("UPDATE product_stock_counts SET stock_on_hand = 8 WHERE product_id = ? AND bucket = 'shop'", [one]);
await refreshLowStockNotifications([one]);
await dbQuery("UPDATE product_stock_counts SET stock_on_hand = 0 WHERE product_id = ? AND bucket = 'shop'", [one]);
await Promise.all([refreshLowStockNotifications(one), refreshLowStockNotifications()]);
assert.equal(await alerts(), 5);
states = await dbQuery("SELECT DISTINCT product_id FROM low_stock_alert_state ORDER BY product_id");
assert.deepEqual(states.map((row) => row.product_id), [one, two]);

console.log("CLOSURE_SECURITY_OK");
process.exit(0);
