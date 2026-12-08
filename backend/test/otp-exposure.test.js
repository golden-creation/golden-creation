import assert from "node:assert/strict";
import test from "node:test";
import { shouldExposeDevOtp } from "../controllers/auth.fallback.controller.js";

test("OTP stays hidden unless exposure is explicitly enabled", () => {
  assert.equal(shouldExposeDevOtp({ NODE_ENV: "development" }), false);
  assert.equal(shouldExposeDevOtp({ NODE_ENV: "production" }), false);
  assert.equal(shouldExposeDevOtp({ EXPOSE_DEV_OTP: "false", NODE_ENV: "development" }), false);
  assert.equal(shouldExposeDevOtp({ EXPOSE_DEV_OTP: "true", NODE_ENV: "development" }), true);
});
