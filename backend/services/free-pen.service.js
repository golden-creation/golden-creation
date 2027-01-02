import crypto from "node:crypto";
import { configuredJwtSecret } from "../config/runtime-safety.js";
import { dbQuery } from "./commerce.service.js";
import { normalizeSmsPhone } from "./sms.service.js";

export function freePenCampaignEnabled() {
  return String(process.env.FREE_PEN_CAMPAIGN_ENABLED || "").toLowerCase() === "true";
}

const otpMinutes = 5;
const maxAttempts = 5;
const resendSeconds = 60;

export function normalizeCampaignEmail(value) {
  return String(value || "").trim().toLowerCase();
}

export function normalizeCampaignName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if ([...name].some((character) => character.charCodeAt(0) < 32)) {
    throw new Error("Enter a valid full name");
  }
  if ([...name].length < 2 || [...name].length > 100) {
    throw new Error("Full name must be between 2 and 100 characters");
  }
  return name;
}

export function normalizeCampaignPhone(value) {
  return `+91${normalizeSmsPhone(value)}`;
}

export function campaignEmailValid(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 190;
}

function otpSecret() {
  return process.env.FREE_PEN_OTP_SECRET || configuredJwtSecret(process.env, ["CUSTOMER_JWT_SECRET", "JWT_SECRET"]);
}

export function hashCampaignOtp(otp) {
  return crypto.createHmac("sha256", otpSecret()).update(String(otp)).digest("hex");
}

export function createCampaignOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}

const testSink = new Map();

export function rememberTestOtp(key, otp) {
  if (process.env.NODE_ENV === "test") testSink.set(key, otp);
}

export function readTestOtp(key) {
  if (process.env.NODE_ENV !== "test") return "";
  return testSink.get(key) || "";
}

export async function findExistingCustomer(email, phone) {
  const rows = await dbQuery(
    `SELECT id FROM users
      WHERE LOWER(email) = ?
         OR phone IN (?, ?)
         OR RIGHT(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), 10) = ?
      LIMIT 1`,
    [email, phone, phone.slice(3), phone.slice(3)]
  );
  return rows[0] || null;
}

export async function findCampaignRegistration(email, phone) {
  const rows = await dbQuery(
    "SELECT id FROM free_pen_registrations WHERE email_normalized = ? OR phone_e164 = ? LIMIT 1",
    [email, phone]
  );
  return rows[0] || null;
}

export function challengeWindow() {
  const now = Date.now();
  return {
    expiresAt: new Date(now + otpMinutes * 60 * 1000),
    resendAt: new Date(now + resendSeconds * 1000),
  };
}

export const campaignOtpLimits = { maxAttempts, resendSeconds, otpMinutes };
