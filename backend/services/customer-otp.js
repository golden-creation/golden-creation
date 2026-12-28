import crypto from "crypto";
import { configuredJwtSecret } from "../config/runtime-safety.js";

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 30;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const FAILURE_WINDOW_LIMIT = 15;
const SEND_WINDOW_LIMIT = 8;

function otpKey() {
  const secret = configuredJwtSecret(process.env, ["CUSTOMER_JWT_SECRET", "JWT_SECRET"]);
  return crypto.createHmac("sha256", secret).update("golden-creation:customer-otp:v1").digest();
}

export function createCustomerOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

export function otpExpiry(now = Date.now()) {
  return new Date(Math.floor((now + OTP_TTL_MS) / 1000) * 1000);
}

export function otpScope(channel, identifier) {
  return `${channel}:${String(identifier || "").trim().toLowerCase()}`;
}

export function otpDigest(scope, otp) {
  const mac = crypto.createHmac("sha256", otpKey()).update(`${scope}\n${String(otp ?? "").trim()}`).digest();
  return BigInt(`0x${mac.subarray(0, 12).toString("hex")}`).toString(36).padStart(11, "0").slice(-11);
}

export function encodeStoredOtp(scope, otp, attempts = 0) {
  return `${attempts}${otpDigest(scope, otp)}`;
}

export function parseStoredOtp(value) {
  const stored = String(value || "");
  if (!/^[0-5][0-9a-z]{11}$/.test(stored)) return null;
  return { attempts: Number(stored[0]), digest: stored.slice(1) };
}

export function otpMatches(scope, otp, digest) {
  const candidate = Buffer.from(otpDigest(scope, otp));
  const expected = Buffer.from(String(digest || ""));
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export function resendWaitSeconds(expiresAt, now = Date.now()) {
  const expiry = expiresAt ? new Date(expiresAt).getTime() : NaN;
  if (!Number.isFinite(expiry)) return 0;
  const remaining = expiry - OTP_TTL_MS + OTP_RESEND_COOLDOWN_SECONDS * 1000 - now;
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}

const windows = new Map();

function windowFor(kind, scope, now) {
  const key = `${kind}|${scope}`;
  const current = windows.get(key);
  if (current && current.resetAt > now) return current;
  if (windows.size > 5000) {
    for (const [entryKey, entry] of windows) if (entry.resetAt <= now) windows.delete(entryKey);
  }
  const next = { count: 0, resetAt: now + FAILURE_WINDOW_MS };
  windows.set(key, next);
  return next;
}

export function otpFailureLimited(scope, now = Date.now()) {
  const current = windows.get(`fail|${scope}`);
  return Boolean(current && current.resetAt > now && current.count >= FAILURE_WINDOW_LIMIT);
}

export function recordOtpFailure(scope, now = Date.now()) {
  windowFor("fail", scope, now).count += 1;
}

export function clearOtpFailures(scope) {
  windows.delete(`fail|${scope}`);
}

export function otpSendLimited(scope, now = Date.now()) {
  const current = windows.get(`send|${scope}`);
  return Boolean(current && current.resetAt > now && current.count >= SEND_WINDOW_LIMIT);
}

export function recordOtpSend(scope, now = Date.now()) {
  windowFor("send", scope, now).count += 1;
}

const queues = new Map();

export function withOtpLock(scope, task) {
  const previous = queues.get(scope) || Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.catch(() => {});
  queues.set(scope, settled);
  settled.then(() => {
    if (queues.get(scope) === settled) queues.delete(scope);
  });
  return run;
}

const contactChallenges = new Map();

function challengeKey(userId, channel) {
  return `${Number(userId)}:${channel}`;
}

export function contactChallengeWait(userId, channel, now = Date.now()) {
  const challenge = contactChallenges.get(challengeKey(userId, channel));
  return challenge ? resendWaitSeconds(challenge.expiresAt, now) : 0;
}

export function issueContactChallenge(userId, channel, target, now = Date.now()) {
  for (const [key, challenge] of contactChallenges) {
    if (challenge.expiresAt <= now) contactChallenges.delete(key);
  }
  const otp = createCustomerOtp();
  const scope = otpScope(`contact:${Number(userId)}:${channel}`, target);
  contactChallenges.set(challengeKey(userId, channel), {
    target,
    scope,
    digest: otpDigest(scope, otp),
    attempts: 0,
    expiresAt: now + OTP_TTL_MS,
  });
  return otp;
}

export function dropContactChallenge(userId, channel) {
  contactChallenges.delete(challengeKey(userId, channel));
}

export function checkContactChallenge(userId, channel, target, otp, now = Date.now()) {
  const challenge = contactChallenges.get(challengeKey(userId, channel));
  if (!challenge || challenge.target !== target) return { ok: false, status: 403, message: "Verification code required" };
  if (challenge.expiresAt <= now) return { ok: false, status: 400, message: "Verification code has expired" };
  if (challenge.attempts >= OTP_MAX_ATTEMPTS || otpFailureLimited(challenge.scope, now)) {
    return { ok: false, status: 429, message: "Too many verification attempts. Request a new code." };
  }
  if (!otpMatches(challenge.scope, otp, challenge.digest)) {
    challenge.attempts += 1;
    recordOtpFailure(challenge.scope, now);
    return { ok: false, status: 400, message: "Invalid verification code" };
  }
  return { ok: true };
}
