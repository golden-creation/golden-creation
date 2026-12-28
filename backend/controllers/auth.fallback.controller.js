import { User } from "../models/user.model.js";
import {
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  checkContactChallenge,
  clearOtpFailures,
  contactChallengeWait,
  createCustomerOtp,
  dropContactChallenge,
  encodeStoredOtp,
  issueContactChallenge,
  otpExpiry,
  otpFailureLimited,
  otpMatches,
  otpScope,
  otpSendLimited,
  parseStoredOtp,
  recordOtpFailure,
  recordOtpSend,
  resendWaitSeconds,
  withOtpLock,
} from "../services/customer-otp.js";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import {
  findMockUser,
  updateMockUser,
  upsertMockEmailOtp,
  upsertMockPhoneOtp,
  verifyMockEmailOtp,
  verifyMockPhoneOtp,
} from "../config/mock-store.js";
import { normalizeSmsPhone, sendOtpSms } from "../services/sms.service.js";
import { sendEmailOtp } from "../services/email.service.js";
import { safelyDeleteMedia } from "../services/media-reference.service.js";
import {
  issueCustomerSession,
  publicUser,
} from "../services/customer-session.service.js";
import { dbQuery } from "../services/commerce.service.js";
import { configuredJwtSecret } from "../config/runtime-safety.js";

export function localDevCustomerLoginAllowed(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || "").trim().toLowerCase();
  const allow = String(env.ALLOW_LOCAL_DEV_LOGIN || "").trim().toLowerCase();
  const host = String(env.DB_HOST || "").trim().toLowerCase();
  const name = String(env.DB_NAME || "").trim();
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const localDatabase = name === "goldencreation_local" || /_(itest|seq)$/.test(name);
  return nodeEnv === "development" && allow === "yes" && loopback && localDatabase;
}

export function requestIsLoopback(req) {
  const addresses = [req?.socket?.localAddress, req?.socket?.remoteAddress, req?.ip];
  return addresses.some((value) => {
    const address = String(value || "").replace(/^::ffff:/, "");
    return address === "127.0.0.1" || address === "::1" || address === "localhost";
  });
}

function cleanString(value) {
  return String(value || "").trim();
}

function getFrontendAppUrl() {
  return (
    cleanString(process.env.FRONTEND_APP_URL) ||
    cleanString(process.env.FRONTEND_URL).split(",")[0] ||
    "http://localhost:5173"
  ).replace(/\/$/, "");
}

function getGoogleRedirectUri() {
  return cleanString(process.env.GOOGLE_REDIRECT_URI) || "http://localhost:5000/api/auth/google/callback";
}

function getGoogleClient() {
  return new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    getGoogleRedirectUri()
  );
}

function signGoogleSession(user) {
  return jwt.sign(
    {
      type: "customer_google_login",
      user,
    },
    configuredJwtSecret(process.env, "JWT_SECRET"),
    { expiresIn: "10m" }
  );
}

function safeRedirectPath(value) {
  const path = cleanString(value);
  if (!path || !path.startsWith("/") || path.startsWith("//")) return "/home";
  return path;
}

function sanitizeUser(user) {
  if (!user) return null;
  const safeUser = { ...user };
  delete safeUser.otp;
  delete safeUser.otp_expires_at;
  delete safeUser.password;
  return safeUser;
}

function sessionMetadata(req) {
  return {
    deviceName: cleanString(req.body?.deviceName),
    deviceId: cleanString(req.body?.deviceId),
    ipAddress: req.ip || req.socket?.remoteAddress,
    userAgent: req.headers["user-agent"],
  };
}

async function loginResponse(req, user, message) {
  const authenticated = await issueCustomerSession(user, sessionMetadata(req));
  return {
    message,
    ...authenticated,
  };
}

export function shouldExposeDevOtp(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || "").trim().toLowerCase();
  if (nodeEnv !== "development" && nodeEnv !== "test") return false;
  const value = String(env.EXPOSE_DEV_OTP ?? "").trim().toLowerCase();
  if (!value) return false;
  return ["1", "true", "yes", "on"].includes(value);
}

function otpResponse(payload, otp) {
  if (!shouldExposeDevOtp(process.env)) return payload;
  return {
    ...payload,
    otp,
  };
}

function mockOtpFallbackAllowed() {
  return String(process.env.NODE_ENV || "").trim().toLowerCase() !== "production";
}

function otpStoreUnavailable(res) {
  return res.status(503).json({ message: "Unable to process OTP right now. Please try again shortly." });
}

function isDuplicateUser(error) {
  return error?.code === "ER_DUP_ENTRY";
}

function isOtpExpired(user) {
  const expiresAt = user?.otp_expires_at;
  return !expiresAt || new Date(expiresAt).getTime() <= Date.now();
}

function redactedDeliveryError(error) {
  return String(error?.message || error || "").replace(/\d{6,}/g, "[redacted]").slice(0, 240);
}

async function deliverOtp(res, channel, target, otp, payload, onFailure) {
  const mobile = channel === "phone";
  try {
    await (mobile ? sendOtpSms(target, otp) : sendEmailOtp(target, otp));
    return res.json(otpResponse(payload, otp));
  } catch (error) {
    console.error(mobile ? "Nimbus OTP SMS failed:" : "MailerCloud OTP email failed:", redactedDeliveryError(error));
    if (shouldExposeDevOtp()) {
      return res.json({
        ...payload,
        otp,
        delivery: "development",
        warning: `${mobile ? "SMS" : "Email"} delivery is unavailable; using the development OTP.`,
      });
    }
    if (onFailure) await onFailure().catch(() => {});
    return res.status(502).json({
      message: "Unable to send OTP right now. Please try again shortly.",
    });
  }
}

function cooldownResponse(res, retryAfter) {
  res.set?.("Retry-After", String(retryAfter));
  return res.status(429).json({
    message: `Please wait ${retryAfter} seconds before requesting another OTP.`,
    code: "OTP_RESEND_COOLDOWN",
    retryAfter,
  });
}

function attemptsLimited(res) {
  return res.status(429).json({
    message: "Too many OTP attempts. Please request a new OTP later.",
    code: "OTP_ATTEMPTS_EXCEEDED",
  });
}

const OTP_CHANNELS = {
  email: {
    column: "email",
    sent: "OTP sent successfully",
    verified: "Login successful",
    mockStore: upsertMockEmailOtp,
    mockVerify: verifyMockEmailOtp,
  },
  phone: {
    column: "phone",
    sent: "OTP sent",
    verified: "Login success",
    mockStore: upsertMockPhoneOtp,
    mockVerify: verifyMockPhoneOtp,
  },
};

async function findOtpUser(column, identifier) {
  const rows = await dbQuery(`SELECT * FROM users WHERE ${column} = ? LIMIT 1`, [identifier]);
  return rows[0] || null;
}

async function storeLoginOtp(column, identifier, stored, expiresAt) {
  let user = await findOtpUser(column, identifier);
  if (!user) {
    try {
      const created = await dbQuery(
        `INSERT INTO users (name, ${column}, otp, otp_expires_at, is_verified) VALUES ('User', ?, ?, ?, false)`,
        [identifier, stored, expiresAt]
      );
      return { userId: created.insertId };
    } catch (error) {
      if (!isDuplicateUser(error)) throw error;
      user = await findOtpUser(column, identifier);
      if (!user) throw error;
    }
  }
  if (user.otp) {
    const wait = resendWaitSeconds(user.otp_expires_at);
    if (wait > 0) return { retryAfter: wait };
  }
  const cooldownEdge = new Date(otpExpiry().getTime() - OTP_RESEND_COOLDOWN_SECONDS * 1000);
  const result = await dbQuery(
    `UPDATE users SET otp = ?, otp_expires_at = ?
      WHERE id = ? AND (otp IS NULL OR otp_expires_at IS NULL OR otp_expires_at <= ?)`,
    [stored, expiresAt, user.id, cooldownEdge]
  );
  if (!result.affectedRows) return { retryAfter: OTP_RESEND_COOLDOWN_SECONDS };
  return { userId: user.id };
}

async function requestLoginOtp(res, channel, identifier) {
  const config = OTP_CHANNELS[channel];
  const scope = otpScope(channel, identifier);
  return withOtpLock(scope, async () => {
    if (otpFailureLimited(scope) || otpSendLimited(scope)) {
      return res.status(429).json({ message: "Too many OTP requests. Please try again later.", code: "OTP_RATE_LIMITED" });
    }
    const otp = createCustomerOtp();
    const stored = encodeStoredOtp(scope, otp);
    const expiresAt = otpExpiry();
    let saved;
    try {
      saved = await storeLoginOtp(config.column, identifier, stored, expiresAt);
    } catch {
      if (!mockOtpFallbackAllowed()) return otpStoreUnavailable(res);
      const user = sanitizeUser(config.mockStore(identifier, otp, expiresAt));
      return deliverOtp(res, channel, identifier, otp, { message: config.sent, user });
    }
    if (saved.retryAfter) return cooldownResponse(res, saved.retryAfter);
    recordOtpSend(scope);
    return deliverOtp(res, channel, identifier, otp, { message: config.sent }, () =>
      dbQuery("UPDATE users SET otp = NULL, otp_expires_at = NULL WHERE id = ? AND otp = ?", [saved.userId, stored])
    );
  });
}

async function consumeLoginOtp(channel, identifier, otp) {
  const config = OTP_CHANNELS[channel];
  const scope = otpScope(channel, identifier);
  for (let round = 0; round < OTP_MAX_ATTEMPTS + 2; round += 1) {
    const user = await findOtpUser(config.column, identifier);
    if (!user) return { missing: true };
    if (otpFailureLimited(scope)) return { limited: true };
    const stored = parseStoredOtp(user.otp);
    if (!stored) return { status: 400, message: "Invalid OTP" };
    if (stored.attempts >= OTP_MAX_ATTEMPTS) return { limited: true };
    if (!otpMatches(scope, otp, stored.digest)) {
      const attempts = stored.attempts + 1;
      const result = await dbQuery("UPDATE users SET otp = ? WHERE id = ? AND otp = ?", [`${attempts}${stored.digest}`, user.id, user.otp]);
      if (!result.affectedRows) continue;
      recordOtpFailure(scope);
      if (attempts >= OTP_MAX_ATTEMPTS) return { limited: true };
      return { status: 400, message: "Invalid OTP" };
    }
    if (isOtpExpired(user)) return { status: 400, message: "OTP has expired" };
    const consumed = await dbQuery(
      "UPDATE users SET is_verified = true, otp = NULL, otp_expires_at = NULL WHERE id = ? AND otp = ?",
      [user.id, user.otp]
    );
    if (!consumed.affectedRows) continue;
    clearOtpFailures(scope);
    return { user };
  }
  return { status: 400, message: "Invalid OTP" };
}

async function verifyLoginOtp(req, res, channel, identifier, otp) {
  const config = OTP_CHANNELS[channel];
  const mockLogin = () => {
    const fallback = config.mockVerify(identifier, otp);
    if (fallback.error) return res.status(fallback.status).json({ message: fallback.error });
    return res.json({ message: config.verified, user: sanitizeUser(fallback.user) });
  };
  let outcome;
  try {
    outcome = await consumeLoginOtp(channel, identifier, otp);
  } catch {
    return mockOtpFallbackAllowed() ? mockLogin() : otpStoreUnavailable(res);
  }
  if (outcome.missing) {
    return mockOtpFallbackAllowed() ? mockLogin() : res.status(404).json({ message: "User not found" });
  }
  if (outcome.limited) return attemptsLimited(res);
  if (!outcome.user) return res.status(outcome.status).json({ message: outcome.message });
  try {
    return res.json(await loginResponse(req, { ...outcome.user, is_verified: true }, config.verified));
  } catch {
    return res.status(500).json({ message: "Unable to create login session" });
  }
}

function loginEmail(value) {
  return typeof value === "string" ? value.trim() : "";
}

export const sendOtp = (req, res) => {
  const email = loginEmail(req.body?.email);
  if (!email) {
    return res.status(400).json({ message: "Email is required" });
  }
  return requestLoginOtp(res, "email", email);
};

export const verifyOtp = (req, res) => {
  const email = loginEmail(req.body?.email);
  const otp = req.body?.otp;
  if (!email || !otp) {
    return res.status(400).json({ message: "Email & OTP required" });
  }
  return verifyLoginOtp(req, res, "email", email, otp);
};

export const sendOtpMobile = (req, res) => {
  let phone;
  try {
    phone = normalizeSmsPhone(req.body?.phone);
  } catch {
    return res.status(400).json({ message: "A valid 10-digit mobile number is required" });
  }
  return requestLoginOtp(res, "phone", phone);
};

export const verifyOtpMobile = (req, res) => {
  const otp = req.body?.otp;
  let phone;
  try {
    phone = normalizeSmsPhone(req.body?.phone);
  } catch {
    return res.status(400).json({ message: "Phone & OTP required" });
  }
  if (!otp) {
    return res.status(400).json({ message: "Phone & OTP required" });
  }
  return verifyLoginOtp(req, res, "phone", phone, otp);
};

export const getProfile = (req, res) => {
  const { email, phone } = req.body;

  if (!email && !phone) {
    return res.status(400).json({ message: "Email or phone is required" });
  }

  const fallbackUser = findMockUser({ email, phone });

  const respondFromPhone = () => {
    if (!phone) {
      if (fallbackUser) {
        return res.json({ user: fallbackUser });
      }

      return res.status(404).json({ message: "User not found" });
    }

    User.findByPhone(phone, (phoneError, phoneResults) => {
      if (phoneError || !phoneResults.length) {
        if (fallbackUser) {
          return res.json({ user: fallbackUser });
        }

        return res.status(404).json({ message: "User not found" });
      }

      return res.json({ user: phoneResults[0] });
    });
  };

  if (email) {
    User.findByEmail(email, (emailError, emailResults) => {
      if (!emailError && emailResults.length) {
        return res.json({ user: emailResults[0] });
      }

      return respondFromPhone();
    });

    return;
  }

  respondFromPhone();
};

export const updateProfile = (req, res) => {
  const { id, name, email, phone } = req.body;
  const hasProfileImage = Object.prototype.hasOwnProperty.call(req.body || {}, "profileImage");
  const profileImage = hasProfileImage ? cleanString(req.body?.profileImage) || null : undefined;

  if (!id) {
    return res.status(400).json({ message: "User id is required" });
  }

  if (!String(name || "").trim()) {
    return res.status(400).json({ message: "Name is required" });
  }

  const normalizedEmail = String(email || "").trim() || null;
  const normalizedPhone = String(phone || "").trim() || null;
  const normalizedName = String(name || "").trim();

  User.updateProfile(
    id,
    {
      name: normalizedName,
      email: normalizedEmail,
      phone: normalizedPhone,
      hasProfileImage,
      profileImage,
    },
    (updateError) => {
      if (updateError) {
        const fallbackUser = updateMockUser({
          id,
          name: normalizedName,
          email: normalizedEmail,
          phone: normalizedPhone,
          hasProfileImage,
          profileImage,
        });

        if (!fallbackUser) {
          return res.status(404).json({ message: "User not found" });
        }

        return res.json({ message: "Profile updated", user: fallbackUser });
      }

      User.findById(id, (findError, results) => {
        if (findError || !results.length) {
          const fallbackUser = updateMockUser({
            id,
            name: normalizedName,
            email: normalizedEmail,
            phone: normalizedPhone,
            hasProfileImage,
            profileImage,
          });

          if (!fallbackUser) {
            return res.status(404).json({ message: "User not found" });
          }

          return res.json({ message: "Profile updated", user: fallbackUser });
        }

        return res.json({ message: "Profile updated", user: results[0] });
      });
    }
  );
};

export const removeProfileImage = (req, res) => {
  const id = Number(req.body?.id);
  const imageUrl = cleanString(req.body?.imageUrl);
  if (!id || !imageUrl) {
    return res.status(400).json({ message: "User id and image URL are required" });
  }

  User.findById(id, (findError, rows) => {
    const user = rows?.[0];
    if (findError || !user) {
      return res.status(404).json({ message: "User not found" });
    }
    if (cleanString(user.profile_image) !== imageUrl) {
      return res.status(409).json({ message: "Profile image has changed; refresh and try again" });
    }

    User.updateProfile(
      id,
      {
        name: user.name,
        email: user.email,
        phone: user.phone,
        hasProfileImage: true,
        profileImage: null,
      },
      async (updateError) => {
        if (updateError) {
          return res.status(500).json({ message: "Unable to remove profile image" });
        }
        await safelyDeleteMedia(imageUrl).catch(() => {});
        User.findById(id, (refreshError, refreshedRows) => {
          if (refreshError || !refreshedRows.length) {
            return res.json({ message: "Profile image removed", user: { ...user, profile_image: null } });
          }
          return res.json({ message: "Profile image removed", user: refreshedRows[0] });
        });
      }
    );
  });
};

export const startGoogleLogin = (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return res.status(500).json({ message: "Google login is not configured" });
  }

  const client = getGoogleClient();
  const state = Buffer.from(
    JSON.stringify({
      redirectTo: safeRedirectPath(req.query.redirectTo),
    })
  ).toString("base64url");
  const url = client.generateAuthUrl({
    access_type: "offline",
    prompt: "select_account",
    scope: ["openid", "email", "profile"],
    state,
  });

  res.redirect(url);
};

export const googleCallback = async (req, res) => {
  const frontendUrl = getFrontendAppUrl();

  try {
    const code = cleanString(req.query.code);
    const state = cleanString(req.query.state);

    if (!code) {
      return res.redirect(`${frontendUrl}/login?google_error=missing_code`);
    }

    let redirectTo = "/home";
    try {
      const parsedState = JSON.parse(Buffer.from(state, "base64url").toString("utf8"));
      redirectTo = safeRedirectPath(parsedState.redirectTo);
    } catch {
      redirectTo = "/home";
    }

    const client = getGoogleClient();
    const { tokens } = await client.getToken(code);
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const profile = ticket.getPayload();
    const googleId = cleanString(profile?.sub);
    const email = cleanString(profile?.email).toLowerCase();
    const name = cleanString(profile?.name) || "Google User";

    if (!googleId || !email) {
      return res.redirect(`${frontendUrl}/login?google_error=profile_missing`);
    }

    const user = await new Promise((resolve, reject) => {
      User.findByGoogleId(googleId, (googleError, googleRows) => {
        if (googleError) {
          reject(googleError);
          return;
        }

        if (googleRows.length) {
          resolve(googleRows[0]);
          return;
        }

        User.findByEmail(email, (emailError, emailRows) => {
          if (emailError) {
            reject(emailError);
            return;
          }

          if (emailRows.length) {
            User.updateGoogleIdByEmail(email, googleId, name, (updateError) => {
              if (updateError) {
                reject(updateError);
                return;
              }

              User.findByGoogleId(googleId, (findError, updatedRows) => {
                if (findError) reject(findError);
                else resolve(updatedRows[0] || emailRows[0]);
              });
            });
            return;
          }

          User.createGoogleUser({ name, email, google_id: googleId }, (createError) => {
            if (createError) {
              reject(createError);
              return;
            }

            User.findByGoogleId(googleId, (findError, createdRows) => {
              if (findError) reject(findError);
              else resolve(createdRows[0]);
            });
          });
        });
      });
    });

    const token = signGoogleSession(sanitizeUser(user));
    const params = new URLSearchParams({
      google_token: token,
      redirectTo,
    });
    return res.redirect(`${frontendUrl}/login?${params.toString()}`);
  } catch (error) {
    console.log("Google OAuth Error:", error);
    return res.redirect(`${frontendUrl}/login?google_error=oauth_failed`);
  }
};

export const completeGoogleLogin = async (req, res) => {
  try {
    const token = cleanString(req.body?.token || req.query?.token);
    const payload = jwt.verify(
      token,
      configuredJwtSecret(process.env, "JWT_SECRET")
    );

    if (payload.type !== "customer_google_login" || !payload.user) {
      return res.status(400).json({ message: "Invalid Google login session" });
    }

    const user = sanitizeUser({
      ...payload.user,
      loginMethod: "google",
    });
    res.json(await loginResponse(req, user, "Google login successful"));
  } catch {
    res.status(400).json({ message: "Google login session expired" });
  }
};

function findOrCreateGoogleUser({ googleId, email, name }) {
  return new Promise((resolve, reject) => {
    User.findByGoogleId(googleId, (googleError, googleRows) => {
      if (googleError) return reject(googleError);
      if (googleRows.length) return resolve(googleRows[0]);

      User.findByEmail(email, (emailError, emailRows) => {
        if (emailError) return reject(emailError);
        if (emailRows.length) {
          User.updateGoogleIdByEmail(email, googleId, name, (updateError) => {
            if (updateError) return reject(updateError);
            User.findByGoogleId(googleId, (findError, updatedRows) => {
              if (findError) reject(findError);
              else resolve(updatedRows[0] || emailRows[0]);
            });
          });
          return;
        }
        User.createGoogleUser({ name, email, google_id: googleId }, (createError) => {
          if (createError) return reject(createError);
          User.findByGoogleId(googleId, (findError, createdRows) => {
            if (findError) reject(findError);
            else resolve(createdRows[0]);
          });
        });
      });
    });
  });
}

export const nativeGoogleLogin = async (req, res) => {
  try {
    const idToken = cleanString(req.body?.idToken);
    const androidAudiences = [
      process.env.GOOGLE_ANDROID_CLIENT_ID,
      process.env.GOOGLE_ANDROID_CLIENT_IDS,
    ]
      .flatMap((value) => cleanString(value).split(","))
      .map(cleanString);
    const audiences = [
      process.env.GOOGLE_WEB_CLIENT_ID,
      ...androidAudiences,
      process.env.GOOGLE_CLIENT_ID,
    ]
      .map(cleanString)
      .filter(Boolean);
    const uniqueAudiences = [...new Set(audiences)];
    if (!idToken || !uniqueAudiences.length) {
      return res.status(503).json({ message: "Google mobile login is not configured" });
    }
    const ticket = await new OAuth2Client(uniqueAudiences[0]).verifyIdToken({
      idToken,
      audience: uniqueAudiences,
    });
    const profile = ticket.getPayload();
    if (!profile?.email_verified || !profile?.sub || !profile?.email) {
      return res.status(401).json({ message: "Google account could not be verified" });
    }
    const user = await findOrCreateGoogleUser({
      googleId: cleanString(profile.sub),
      email: cleanString(profile.email).toLowerCase(),
      name: cleanString(profile.name) || "Google User",
    });
    res.json(await loginResponse(req, user, "Google login successful"));
  } catch (error) {
    console.error("Native Google login failed:", error.message);
    res.status(401).json({ message: "Google login failed" });
  }
};

export const getAuthenticatedProfile = (req, res) => {
  res.json({ user: publicUser(req.customer) });
};

function comparableContact(channel, value) {
  const text = cleanString(value);
  if (!text) return "";
  if (channel === "email") return text.toLowerCase();
  try {
    return normalizeSmsPhone(text);
  } catch {
    return text;
  }
}

function validContact(channel, value) {
  if (channel === "email") {
    const email = cleanString(value).toLowerCase();
    return email.length <= 190 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
  }
  try {
    return normalizeSmsPhone(value);
  } catch {
    return "";
  }
}

function contactLabel(channel) {
  return channel === "email" ? "email address" : "mobile number";
}

async function contactTaken(channel, value, id) {
  const rows = await dbQuery(`SELECT id FROM users WHERE ${channel} = ? AND id <> ? LIMIT 1`, [value, id]);
  return rows.length > 0;
}

function planContactChange(channel, current, requested) {
  const existing = cleanString(current);
  const next = cleanString(requested);
  if (comparableContact(channel, existing) === comparableContact(channel, next)) {
    return { value: current || null };
  }
  if (!next) return { value: null, target: comparableContact(channel, existing), changed: true };
  const value = validContact(channel, next);
  if (!value) return { error: `Enter a valid ${contactLabel(channel)}` };
  return { value, target: value, changed: true };
}

export async function requestContactChangeOtp(req, res) {
  const id = Number(req.customer?.id);
  const channel = cleanString(req.body?.channel).toLowerCase();
  if (channel !== "email" && channel !== "phone") {
    return res.status(400).json({ message: "Choose email or mobile number" });
  }
  const plan = planContactChange(channel, req.customer?.[channel], req.body?.value);
  if (plan.error) return res.status(400).json({ message: plan.error });
  if (!plan.changed) return res.status(400).json({ message: `This ${contactLabel(channel)} is unchanged` });
  const target = validContact(channel, plan.target);
  if (!target) return res.status(400).json({ message: `Enter a valid ${contactLabel(channel)}` });
  const scope = otpScope(`contact:${id}:${channel}`, plan.target);
  return withOtpLock(`contact:${id}:${channel}`, async () => {
    try {
      if (plan.value && (await contactTaken(channel, plan.value, id))) {
        return res.status(409).json({ message: `This ${contactLabel(channel)} is already linked to another account` });
      }
    } catch {
      return otpStoreUnavailable(res);
    }
    const wait = contactChallengeWait(id, channel);
    if (wait > 0) return cooldownResponse(res, wait);
    if (otpFailureLimited(scope) || otpSendLimited(scope)) {
      return res.status(429).json({ message: "Too many OTP requests. Please try again later.", code: "OTP_RATE_LIMITED" });
    }
    const otp = issueContactChallenge(id, channel, plan.target);
    recordOtpSend(scope);
    return deliverOtp(
      res,
      channel,
      target,
      otp,
      { message: "Verification code sent", channel, retryAfter: OTP_RESEND_COOLDOWN_SECONDS },
      async () => dropContactChallenge(id, channel)
    );
  });
}

export const updateAuthenticatedProfile = async (req, res) => {
  const id = Number(req.customer?.id);
  const body = req.body || {};
  const name = cleanString(body.name);
  if (!name) return res.status(400).json({ message: "Name is required" });
  const plans = {};
  for (const channel of ["email", "phone"]) {
    const current = req.customer?.[channel] || null;
    plans[channel] = Object.prototype.hasOwnProperty.call(body, channel)
      ? planContactChange(channel, current, body[channel])
      : { value: current };
    if (plans[channel].error) return res.status(400).json({ message: plans[channel].error });
  }
  const changed = ["email", "phone"].filter((channel) => plans[channel].changed);
  if (changed.length && !plans.email.value && !plans.phone.value) {
    return res.status(400).json({ message: "Keep at least one email address or mobile number" });
  }
  try {
    for (const channel of changed) {
      if (plans[channel].value && (await contactTaken(channel, plans[channel].value, id))) {
        return res.status(409).json({ message: `This ${contactLabel(channel)} is already linked to another account` });
      }
    }
  } catch {
    return res.status(500).json({ message: "Unable to update profile" });
  }
  const unverified = changed.filter((channel) => !cleanString(body[`${channel}Otp`]));
  if (unverified.length) {
    return res.status(403).json({
      message: `Verify the ${unverified.map(contactLabel).join(" and ")} before saving`,
      code: "CONTACT_VERIFICATION_REQUIRED",
      channels: unverified,
    });
  }
  for (const channel of changed) {
    const result = checkContactChallenge(id, channel, plans[channel].target, body[`${channel}Otp`]);
    if (!result.ok) {
      return res.status(result.status).json({
        message: `${result.message} for ${contactLabel(channel)}`,
        code: "CONTACT_VERIFICATION_FAILED",
        channels: [channel],
      });
    }
  }
  for (const channel of changed) dropContactChallenge(id, channel);
  User.updateProfile(
    id,
    {
      name,
      email: plans.email.value,
      phone: plans.phone.value,
      hasProfileImage: Object.prototype.hasOwnProperty.call(body, "profileImage"),
      profileImage: cleanString(body.profileImage) || null,
    },
    (error) => {
      if (isDuplicateUser(error)) return res.status(409).json({ message: "This contact is already linked to another account" });
      if (error) return res.status(500).json({ message: "Unable to update profile" });
      User.findById(id, (findError, rows) => {
        if (findError || !rows.length) return res.status(404).json({ message: "User not found" });
        res.json({ user: publicUser(rows[0]) });
      });
    }
  );
};

export async function devCustomerLogin(req, res) {
  if (!localDevCustomerLoginAllowed() || !requestIsLoopback(req)) {
    return res.status(404).json({ message: "Not found" });
  }
  const email = cleanString(req.body?.email).toLowerCase();
  const name = cleanString(req.body?.name) || "Local Customer";
  if (!/^[a-z0-9._+-]+@goldencreation\.test$/.test(email)) {
    return res.status(400).json({
      message: "Local development login only accepts @goldencreation.test addresses",
    });
  }
  try {
    const existing = await dbQuery("SELECT * FROM users WHERE email = ? LIMIT 1", [email]);
    let user = existing[0];
    if (!user) {
      const created = await dbQuery(
        "INSERT INTO users (name, email, is_verified) VALUES (?, ?, TRUE)",
        [name, email]
      );
      const rows = await dbQuery("SELECT * FROM users WHERE id = ? LIMIT 1", [created.insertId]);
      user = rows[0];
    }
    const session = await issueCustomerSession(user, sessionMetadata(req));
    res.json({ message: "Local development login successful", ...session });
  } catch {
    res.status(500).json({ message: "Unable to create local development login" });
  }
}

export const removeAuthenticatedProfileImage = (req, res) => {
  const id = Number(req.customer?.id);
  const imageUrl = cleanString(req.customer?.profile_image);
  User.updateProfile(
    id,
    {
      name: req.customer.name,
      email: req.customer.email || null,
      phone: req.customer.phone || null,
      hasProfileImage: true,
      profileImage: null,
    },
    async (error) => {
      if (error) {
        return res.status(500).json({ message: "Unable to remove profile image" });
      }
      if (imageUrl) await safelyDeleteMedia(imageUrl).catch(() => {});
      User.findById(id, (findError, rows) => {
        if (findError || !rows.length) {
          return res.status(404).json({ message: "User not found" });
        }
        res.json({ user: publicUser(rows[0]) });
      });
    }
  );
};
