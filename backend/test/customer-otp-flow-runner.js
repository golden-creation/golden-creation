import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import "../config/load-env.js";

const delivered = [];
let providerBody = "Success";
const provider = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const message = url.searchParams.get("Msg") || "";
  delivered.push({ phone: url.searchParams.get("Phno"), otp: message.match(/\b(\d{6})\b/)?.[1], template: url.searchParams.get("TemplateID") });
  res.end(providerBody);
});
await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));

Object.assign(process.env, {
  NIMBUS_SMS_ENABLED: "true",
  NIMBUS_SMS_BASE_URL: `http://127.0.0.1:${provider.address().port}/sms`,
  NIMBUS_SMS_USER_ID: "mock-user",
  NIMBUS_SMS_PASSWORD: "mock-password",
  NIMBUS_SMS_SENDER_ID: "MOCKGC",
  NIMBUS_SMS_ENTITY_ID: "mock-entity",
  NIMBUS_SMS_OTP_TEMPLATE_ID: "mock-otp-template",
  EXPOSE_DEV_OTP: "false",
  RECAPTCHA_SECRET_KEY: "",
  CUSTOMER_JWT_SECRET: "customer-otp-flow-test-secret",
});

const { default: authRoutes } = await import("../routes/auth.routes.js");
const { default: customerRoutes } = await import("../routes/customer.routes.js");
const { rateLimit } = await import("../middleware/rate-limit.js");
const { dbQuery } = await import("../services/commerce.service.js");

const app = express();
app.use(express.json());
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, max: 60 }), authRoutes);
app.use("/api/customer", customerRoutes);
app.use("/limited", rateLimit({ windowMs: 60_000, max: 3 }), (_req, res) => res.json({ ok: true }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;

async function call(method, path, body, token) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
const send = (phone) => call("POST", "/api/auth/send-otp-mobile", { phone });
const verify = (phone, otp) => call("POST", "/api/auth/verify-otp-mobile", { phone, otp });
const lastOtp = () => delivered.at(-1).otp;
const wrong = (otp) => (otp === "111111" ? "222222" : "111111");

const phone = "9876500001";
assert.equal((await send("12345")).status, 400);
const requested = await send(`+91 ${phone}`);
assert.equal(requested.status, 200);
assert.equal(requested.body.otp, undefined);
assert.equal(delivered.at(-1).phone, phone);
assert.equal(delivered.at(-1).template, "mock-otp-template");
const first = lastOtp();
assert.match(first, /^\d{6}$/);
const [created] = await dbQuery("SELECT * FROM users WHERE phone = ?", [phone]);
assert.equal(Number(created.is_verified), 0);

assert.equal((await verify(phone, wrong(first))).body.message, "Invalid OTP");
await dbQuery("UPDATE users SET otp_expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE phone = ?", [phone]);
assert.equal((await verify(phone, first)).body.message, "OTP has expired");

assert.equal((await send(phone)).status, 200);
const resent = lastOtp();
const login = await verify(phone, resent);
assert.equal(login.status, 200);
assert.equal(login.body.user.id, created.id);
assert.equal(login.body.user.otp, undefined);
const { accessToken, refreshToken } = login.body.session;
assert.ok(accessToken && refreshToken);
assert.equal((await verify(phone, resent)).status, 400);

assert.equal((await call("GET", "/api/auth/me")).status, 401);
assert.equal((await call("GET", "/api/customer/cart")).status, 401);
assert.equal((await call("POST", "/api/customer/checkout/quote", {})).status, 401);
assert.equal((await call("POST", "/api/customer/orders", {})).status, 401);
assert.equal((await call("GET", "/api/auth/me", undefined, "invalid")).status, 401);
const expired = jwt.sign({ type: "customer_access", sub: String(created.id), sid: jwt.decode(accessToken).sid }, process.env.CUSTOMER_JWT_SECRET, { expiresIn: -10 });
assert.equal((await call("GET", "/api/auth/me", undefined, expired)).status, 401);

const me = await call("GET", "/api/auth/me", undefined, accessToken);
assert.equal(me.body.user.phone, phone);
assert.equal(me.body.user.is_verified, true);
const updated = await call("PUT", "/api/auth/me", { name: "Isolated Customer", phone }, accessToken);
assert.equal(updated.body.user.name, "Isolated Customer");

const product = await dbQuery("INSERT INTO products (name, sku, price, stock_quantity, status) VALUES ('OTP Pen', 'OTP-PEN', 100, 5, 'Active')");
const cartKey = `product-${product.insertId}`;
const cart = await call("PUT", `/api/customer/cart/items/${cartKey}`, { productId: product.insertId, name: "OTP Pen", price: 100, quantity: 2 }, accessToken);
assert.equal(cart.status, 200, JSON.stringify(cart.body));
const home = await call("POST", "/api/customer/addresses", { name: "Isolated Customer", line1: "1 Test Road", city: "Delhi", state: "Delhi", postalCode: "110001", phone }, accessToken);
const office = await call("POST", "/api/customer/addresses", { name: "Isolated Customer", tag: "OFFICE", line1: "2 Test Road", city: "Delhi", state: "Delhi", postalCode: "110002", phone }, accessToken);
assert.equal(home.body.address.isPrimary, true);
assert.equal((await call("PUT", `/api/customer/addresses/${office.body.address.id}/default`, {}, accessToken)).status, 200);
const state = await call("GET", "/api/customer/state", undefined, accessToken);
assert.equal(state.body.cart[0].quantity, 2);
assert.equal(state.body.addresses[0].id, office.body.address.id);

const refreshed = await call("POST", "/api/customer/session/refresh", { refreshToken });
assert.equal(refreshed.status, 200);
assert.equal((await call("POST", "/api/customer/session/refresh", { refreshToken })).status, 401);
const next = refreshed.body.session;
assert.equal((await call("POST", "/api/customer/session/logout", { refreshToken: next.refreshToken }, next.accessToken)).status, 200);
assert.equal((await call("GET", "/api/auth/me", undefined, next.accessToken)).status, 401);
assert.equal((await call("POST", "/api/customer/session/refresh", { refreshToken: next.refreshToken })).status, 401);

assert.equal((await send(phone)).status, 200);
const again = await verify(phone, lastOtp());
assert.equal(again.body.user.id, created.id);
assert.equal(again.body.user.name, "Isolated Customer");
const restored = await call("GET", "/api/customer/cart", undefined, again.body.session.accessToken);
assert.equal(restored.body.items[0].cartKey, cartKey);
await dbQuery("UPDATE customer_sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE user_id = ?", [created.id]);
assert.equal((await call("GET", "/api/auth/me", undefined, again.body.session.accessToken)).status, 401);
assert.equal((await call("POST", "/api/customer/session/refresh", { refreshToken: again.body.session.refreshToken })).status, 401);

const duplicatePhone = "9876500002";
const duplicates = await Promise.all([send(duplicatePhone), send(duplicatePhone)]);
assert.deepEqual(duplicates.map((row) => row.status), [200, 200]);
const rows = await dbQuery("SELECT id FROM users WHERE phone = ?", [duplicatePhone]);
assert.equal(rows.length, 1);
assert.deepEqual(duplicates.map((row) => Object.keys(row.body)), [["message"], ["message"]]);
const [stored] = await dbQuery("SELECT otp FROM users WHERE phone = ?", [duplicatePhone]);
assert.ok(delivered.filter((row) => row.phone === duplicatePhone).some((row) => row.otp === stored.otp));
assert.equal((await verify(duplicatePhone, stored.otp)).status, 200);

providerBody = "Error: invalid credentials";
assert.equal((await send("9876500003")).status, 502);
providerBody = "Success";

const limited = [];
for (let i = 0; i < 4; i += 1) limited.push((await call("POST", "/limited", {})).status);
assert.deepEqual(limited, [200, 200, 200, 429]);

console.log("OTP_FLOW_OK");
process.exit(0);
