import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import db from "../config/db.js";
import { listFreePenRegistrations, startFreePenRegistration } from "../controllers/free-pen.controller.js";
import { freePenCampaignEnabled } from "../services/free-pen.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function response() {
  return {
    statusCode: 0,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("free pen API and export stay closed without free pen tables", async () => {
  const previous = process.env.FREE_PEN_CAMPAIGN_ENABLED;
  process.env.FREE_PEN_CAMPAIGN_ENABLED = "false";
  try {
    assert.equal(freePenCampaignEnabled(), false);
    const start = response();
    await startFreePenRegistration({ body: { fullName: "Test", email: "a@example.com", phone: "9999999999" }, ip: "203.0.113.10" }, start);
    assert.equal(start.statusCode, 404);
    const list = response();
    await listFreePenRegistrations({ query: {} }, list);
    assert.equal(list.statusCode, 404);
  } finally {
    if (previous === undefined) delete process.env.FREE_PEN_CAMPAIGN_ENABLED;
    else process.env.FREE_PEN_CAMPAIGN_ENABLED = previous;
  }
});

test.after(() => {
  db.end(() => {});
});

test("storefront and admin only expose free pen when the flag is exactly true", () => {
  const product = fs.readFileSync(path.join(root, "frontend/src/pages/ConnectedProductDetail.jsx"), "utf8");
  const sidebar = fs.readFileSync(path.join(root, "saas-panel/src/components/Sidebar.jsx"), "utf8");
  const adminApp = fs.readFileSync(path.join(root, "saas-panel/src/App.jsx"), "utf8");
  const expansion = fs.readFileSync(path.join(root, "backend/controllers/expansion.controller.js"), "utf8");
  assert.match(product, /VITE_FREE_PEN_CAMPAIGN_ENABLED !== "true"/);
  assert.match(sidebar, /VITE_FREE_PEN_CAMPAIGN_ENABLED === "true"/);
  assert.match(adminApp, /VITE_FREE_PEN_CAMPAIGN_ENABLED === "true"/);
  assert.match(expansion, /free-pen-registrations/);
  assert.match(expansion, /FREE_PEN_CAMPAIGN_ENABLED/);
});
