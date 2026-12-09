import crypto from "node:crypto";
import { dbQuery } from "../services/commerce.service.js";
import { sendEmailOtp } from "../services/email.service.js";
import { sendOtpSms } from "../services/sms.service.js";
import { issueCustomerSession } from "../services/customer-session.service.js";
import {
  campaignEmailValid,
  campaignOtpLimits,
  createCampaignOtp,
  findCampaignRegistration,
  findExistingCustomer,
  hashCampaignOtp,
  challengeWindow,
  normalizeCampaignEmail,
  normalizeCampaignName,
  normalizeCampaignPhone,
  rememberTestOtp,
  freePenCampaignEnabled,
} from "../services/free-pen.service.js";

function campaignDisabled(res) {
  if (freePenCampaignEnabled()) return false;
  res.status(404).json({ message: "Not found" });
  return true;
}

function clientIp(req) {
  return String(req.ip || "").slice(0, 64);
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function deliverOtp(channel, destination, otp) {
  rememberTestOtp(`${channel}:${destination}`, otp);
  if (channel === "email") await sendEmailOtp(destination, otp);
  else await sendOtpSms(destination.slice(3), otp);
}

export async function startFreePenRegistration(req, res) {
  if (campaignDisabled(res)) return;
  try {
    const name = normalizeCampaignName(req.body?.fullName);
    const email = normalizeCampaignEmail(req.body?.email);
    const phone = normalizeCampaignPhone(req.body?.phone);
    if (!campaignEmailValid(email)) return res.status(400).json({ message: "Enter a valid email address" });
    if (await findExistingCustomer(email, phone) || await findCampaignRegistration(email, phone)) {
      return res.status(409).json({
        code: "existing_account",
        message: "This email or mobile number already has an account. Please log in or recover that account.",
      });
    }
    const emailOtp = createCampaignOtp();
    const phoneOtp = createCampaignOtp();
    const window = challengeWindow();
    const result = await dbQuery(
      `INSERT INTO free_pen_challenges
        (full_name, email_normalized, phone_e164, email_otp_hash, phone_otp_hash, expires_at, resend_available_at, marketing_consent, source, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        email,
        phone,
        hashCampaignOtp(emailOtp),
        hashCampaignOtp(phoneOtp),
        window.expiresAt,
        window.resendAt,
        req.body?.marketingConsent === true ? 1 : 0,
        String(req.body?.source || "product-popup").slice(0, 40),
        clientIp(req),
      ]
    );
    await deliverOtp("email", email, emailOtp);
    await deliverOtp("sms", phone, phoneOtp);
    return res.status(201).json({ challengeId: result.insertId, expiresInSeconds: campaignOtpLimits.otpMinutes * 60 });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ message: "A verification is already in progress for these details." });
    }
    if (error?.code === "ER_NO_SUCH_TABLE") {
      return res.status(503).json({ message: "Free pen registration storage is not installed." });
    }
    return res.status(400).json({ message: error.message || "Registration could not be started" });
  }
}

export async function verifyFreePenRegistration(req, res) {
  if (campaignDisabled(res)) return;
  const challengeId = Number(req.body?.challengeId);
  const emailOtp = String(req.body?.emailOtp || "").trim();
  const phoneOtp = String(req.body?.phoneOtp || "").trim();
  if (!challengeId || !/^\d{6}$/.test(emailOtp) || !/^\d{6}$/.test(phoneOtp)) {
    return res.status(400).json({ message: "Enter both six-digit verification codes" });
  }
  const connection = await (await import("../config/db.js")).default.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(
      "SELECT * FROM free_pen_challenges WHERE id = ? FOR UPDATE",
      [challengeId]
    );
    const challenge = rows[0];
    if (!challenge || new Date(challenge.expires_at).getTime() < Date.now()) {
      await connection.rollback();
      return res.status(400).json({ message: "This verification has expired. Request a new code." });
    }
    if (challenge.email_attempts >= campaignOtpLimits.maxAttempts || challenge.phone_attempts >= campaignOtpLimits.maxAttempts) {
      await connection.rollback();
      return res.status(429).json({ message: "Too many verification attempts. Request a new code." });
    }
    const emailOk = safeEqual(challenge.email_otp_hash, hashCampaignOtp(emailOtp));
    const phoneOk = safeEqual(challenge.phone_otp_hash, hashCampaignOtp(phoneOtp));
    if (!emailOk || !phoneOk) {
      await connection.query(
        "UPDATE free_pen_challenges SET email_attempts = email_attempts + 1, phone_attempts = phone_attempts + 1 WHERE id = ?",
        [challengeId]
      );
      await connection.commit();
      return res.status(400).json({ message: "The verification codes are incorrect" });
    }
    const [userResult] = await connection.query(
      `INSERT INTO users (name, email, phone, is_verified, created_at)
       VALUES (?, ?, ?, 1, NOW())`,
      [challenge.full_name, challenge.email_normalized, challenge.phone_e164]
    );
    await connection.query(
      `INSERT INTO free_pen_registrations
        (user_id, full_name, email_normalized, phone_e164, source, marketing_consent, reward_status)
       VALUES (?, ?, ?, ?, ?, ?, 'Available')`,
      [userResult.insertId, challenge.full_name, challenge.email_normalized, challenge.phone_e164, challenge.source, challenge.marketing_consent]
    );
    await connection.query("DELETE FROM free_pen_challenges WHERE id = ?", [challengeId]);
    await connection.commit();
    const session = await issueCustomerSession(
      { id: userResult.insertId, name: challenge.full_name, email: challenge.email_normalized, phone: challenge.phone_e164, is_verified: 1 },
      { ipAddress: clientIp(req), userAgent: req.headers["user-agent"] }
    );
    return res.json({ registered: true, rewardStatus: "Available", user: session.user, session: session.session });
  } catch (error) {
    await connection.rollback();
    if (error?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        code: "existing_account",
        message: "This email or mobile number already has an account. Please log in or recover that account.",
      });
    }
    return res.status(400).json({ message: error.message || "Registration could not be completed" });
  } finally {
    connection.release();
  }
}

export async function listFreePenRegistrations(req, res) {
  if (campaignDisabled(res)) return;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const search = String(req.query.search || "").trim();
  const status = String(req.query.rewardStatus || "").trim();
  const where = ["1=1"];
  const params = [];
  if (search) {
    where.push("(full_name LIKE ? OR email_normalized LIKE ? OR phone_e164 LIKE ?)");
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (status) {
    where.push("reward_status = ?");
    params.push(status);
  }
  if (req.query.from) {
    where.push("created_at >= ?");
    params.push(req.query.from);
  }
  if (req.query.to) {
    where.push("created_at <= ?");
    params.push(req.query.to);
  }
  const filter = where.join(" AND ");
  const [rows, totals] = await Promise.all([
    dbQuery(
      `SELECT id, user_id, full_name, email_normalized, phone_e164, email_verified, phone_verified, created_at, source, reward_status
         FROM free_pen_registrations WHERE ${filter}
        ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    ),
    dbQuery(
      `SELECT COUNT(*) AS total,
              SUM(reward_status = 'Available') AS available,
              SUM(reward_status = 'Redeemed') AS redeemed
         FROM free_pen_registrations WHERE ${filter}`,
      params
    ),
  ]);
  return res.json({
    rows,
    page,
    total: Number(totals[0]?.total || 0),
    available: Number(totals[0]?.available || 0),
    redeemed: Number(totals[0]?.redeemed || 0),
  });
}
