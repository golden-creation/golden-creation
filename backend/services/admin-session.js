import crypto from "crypto";
import db from "../config/db.js";

const PURPOSE = "session_revoked";
const revoked = new Map();

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function missingStore(error) {
  return error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR";
}

function production() {
  return String(process.env.NODE_ENV || "").trim().toLowerCase() === "production";
}

export function adminBearerToken(req) {
  const header = String(req?.headers?.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

export async function revokeAdminSession(token, admin) {
  const hash = tokenHash(token);
  const expiresAt = admin?.exp ? new Date(Number(admin.exp) * 1000) : new Date(Date.now() + 8 * 60 * 60 * 1000);
  const now = Date.now();
  for (const [key, expiry] of revoked) if (expiry <= now) revoked.delete(key);
  revoked.set(hash, expiresAt.getTime());
  try {
    await dbQuery(
      `INSERT INTO admin_auth_otps (admin_id, purpose, otp_hash, challenge_token_hash, expires_at, consumed_at)
       VALUES (?, ?, 'revoked', ?, ?, NOW())`,
      [admin.id, PURPOSE, hash, expiresAt]
    );
    await dbQuery(
      "DELETE FROM admin_auth_otps WHERE admin_id = ? AND purpose = ? AND expires_at < ?",
      [admin.id, PURPOSE, new Date(now)]
    );
  } catch (error) {
    if (production() || !missingStore(error)) throw error;
  }
}

export async function adminSessionRevoked(token) {
  const hash = tokenHash(token);
  if ((revoked.get(hash) || 0) > Date.now()) return true;
  try {
    const rows = await dbQuery(
      "SELECT id FROM admin_auth_otps WHERE challenge_token_hash = ? AND purpose = ? LIMIT 1",
      [hash, PURPOSE]
    );
    return rows.length > 0;
  } catch (error) {
    if (!production() && missingStore(error)) return false;
    throw error;
  }
}
