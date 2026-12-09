// Manual only. Not imported by server startup or deployment.
// Additive CREATE TABLE IF NOT EXISTS. Does not update or delete existing rows.
import db from "../config/db.js";

await db.query(`
  CREATE TABLE IF NOT EXISTS free_pen_challenges (
    id INT AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    email_normalized VARCHAR(190) NOT NULL,
    phone_e164 VARCHAR(16) NOT NULL,
    email_otp_hash CHAR(64) NULL,
    phone_otp_hash CHAR(64) NULL,
    email_verified_at DATETIME NULL,
    phone_verified_at DATETIME NULL,
    email_attempts INT NOT NULL DEFAULT 0,
    phone_attempts INT NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL,
    resend_available_at DATETIME NOT NULL,
    marketing_consent TINYINT(1) NOT NULL DEFAULT 0,
    source VARCHAR(40) NOT NULL DEFAULT 'product-popup',
    ip_address VARCHAR(64) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_free_pen_challenge_email (email_normalized),
    UNIQUE KEY uq_free_pen_challenge_phone (phone_e164),
    INDEX idx_free_pen_challenge_expiry (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
`);

await db.query(`
  CREATE TABLE IF NOT EXISTS free_pen_registrations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    full_name VARCHAR(100) NOT NULL,
    email_normalized VARCHAR(190) NOT NULL,
    phone_e164 VARCHAR(16) NOT NULL,
    email_verified TINYINT(1) NOT NULL DEFAULT 1,
    phone_verified TINYINT(1) NOT NULL DEFAULT 1,
    source VARCHAR(40) NOT NULL DEFAULT 'product-popup',
    marketing_consent TINYINT(1) NOT NULL DEFAULT 0,
    reward_status VARCHAR(20) NOT NULL DEFAULT 'Available',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_free_pen_registration_user (user_id),
    UNIQUE KEY uq_free_pen_registration_email (email_normalized),
    UNIQUE KEY uq_free_pen_registration_phone (phone_e164),
    INDEX idx_free_pen_registration_status (reward_status, created_at),
    CONSTRAINT fk_free_pen_registration_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
`);

console.log("Free pen schema ensured");
await db.end();
