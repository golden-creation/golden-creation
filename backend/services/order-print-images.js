import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertSafeRemoteImageUrl,
  downloadPublicImage,
  isApprovedLocalMediaPath,
} from "./remote-image-policy.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = path.join(here, "..");
const REPO_ROOT = path.join(BACKEND_ROOT, "..");

export const PRINT_IMAGE_MAX_BYTES = 512 * 1024;
export const PRINT_IMAGE_TIMEOUT_MS = 3000;
export const PRINT_IMAGE_MAX_REDIRECTS = 2;

const LOCAL_ROOTS = [
  path.join(BACKEND_ROOT, "assets"),
  path.join(BACKEND_ROOT, "uploads"),
  path.join(BACKEND_ROOT, "images"),
  path.join(BACKEND_ROOT, "media"),
  path.join(REPO_ROOT, "frontend", "public"),
  path.join(REPO_ROOT, "saas-panel", "public"),
  path.join(REPO_ROOT, "saas-panel", "src", "assets"),
];

function clean(value) {
  return String(value ?? "").trim();
}

function hostnameOf(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function approvedPrintImageHosts(env = process.env) {
  const hosts = new Set();
  for (const raw of [
    env.DO_SPACES_CDN_URL,
    env.DO_SPACES_PUBLIC_URL,
    env.DO_SPACES_ENDPOINT,
  ]) {
    const host = hostnameOf(clean(raw));
    if (host) hosts.add(host);
  }
  const bucket = clean(env.DO_SPACES_BUCKET);
  const region = clean(env.DO_SPACES_REGION) || "sgp1";
  if (bucket) hosts.add(`${bucket}.${region}.digitaloceanspaces.com`);
  return hosts;
}

function imageKind(buffer) {
  if (!buffer?.length) return "";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  return "";
}

function decodeDataUrl(value) {
  const match = /^data:(image\/(?:png|jpeg|jpg));base64,([A-Za-z0-9+/=\s]+)$/i.exec(value);
  if (!match) return null;
  const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (!buffer.length || buffer.length > PRINT_IMAGE_MAX_BYTES) return null;
  const contentType = imageKind(buffer);
  if (!contentType) return null;
  return { buffer, contentType, source: "data-url" };
}

function resolveLocalFile(value) {
  const input = clean(value);
  if (!input) return "";
  let relative = "";
  if (isApprovedLocalMediaPath(input)) {
    relative = input.replace(/^\/+/, "");
  } else if (/^(?:assets|uploads|images|media)\//i.test(input) && !input.includes("..") && !input.includes("\\")) {
    relative = input;
  } else {
    return "";
  }
  for (const root of LOCAL_ROOTS) {
    const resolved = path.resolve(root, relative.replace(/^(?:assets|uploads|images|media)\//i, ""));
    const rooted = path.resolve(root);
    if (!resolved.startsWith(rooted + path.sep) && resolved !== rooted) continue;
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
    const nested = path.resolve(root, relative);
    if (nested.startsWith(rooted + path.sep) && fs.existsSync(nested) && fs.statSync(nested).isFile()) return nested;
  }
  return "";
}

function readLocalImage(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size <= 0 || stat.size > PRINT_IMAGE_MAX_BYTES) return null;
  const buffer = fs.readFileSync(filePath);
  const contentType = imageKind(buffer);
  if (!contentType) return null;
  return { buffer, contentType, source: "local" };
}

export function classifyPrintImageSource(value, env = process.env) {
  const input = clean(value);
  if (!input) return { allowed: false, reason: "missing" };
  if (input.startsWith("data:")) {
    return decodeDataUrl(input) ? { allowed: true, kind: "data-url" } : { allowed: false, reason: "invalid-data-url" };
  }
  if (resolveLocalFile(input)) return { allowed: true, kind: "local" };
  if (!/^https?:\/\//i.test(input)) return { allowed: false, reason: "unsupported" };
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { allowed: false, reason: "invalid-url" };
  }
  if (parsed.username || parsed.password) return { allowed: false, reason: "credentials" };
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { allowed: false, reason: "protocol" };
  const host = parsed.hostname.toLowerCase();
  if (!approvedPrintImageHosts(env).has(host)) return { allowed: false, reason: "unapproved-origin" };
  return { allowed: true, kind: "approved-remote", url: parsed.toString() };
}

export async function loadPrintThumbnail(value, options = {}) {
  const env = options.env || process.env;
  const classified = classifyPrintImageSource(value, env);
  if (!classified.allowed) {
    return { ok: false, placeholder: true, reason: classified.reason };
  }
  try {
    if (classified.kind === "data-url") {
      const decoded = decodeDataUrl(clean(value));
      return decoded ? { ok: true, ...decoded } : { ok: false, placeholder: true, reason: "invalid-data-url" };
    }
    if (classified.kind === "local") {
      const filePath = resolveLocalFile(value);
      const local = filePath ? readLocalImage(filePath) : null;
      return local ? { ok: true, ...local } : { ok: false, placeholder: true, reason: "local-unreadable" };
    }
    const download = options.downloadImpl || downloadPublicImage;
    const assertSafe = options.assertSafeImpl || assertSafeRemoteImageUrl;
    await assertSafe(classified.url, options.lookupImpl ? { lookupImpl: options.lookupImpl } : {});
    const downloaded = await download(classified.url, {
      timeoutMs: PRINT_IMAGE_TIMEOUT_MS,
      maxBytes: PRINT_IMAGE_MAX_BYTES,
      maxRedirects: PRINT_IMAGE_MAX_REDIRECTS,
      lookupImpl: options.lookupImpl,
      requestImpl: options.requestImpl,
    });
    if (!downloaded?.buffer || downloaded.buffer.length > PRINT_IMAGE_MAX_BYTES) {
      return { ok: false, placeholder: true, reason: "too-large" };
    }
    const contentType = imageKind(downloaded.buffer);
    if (!contentType) return { ok: false, placeholder: true, reason: "unsupported-type" };
    return { ok: true, buffer: downloaded.buffer, contentType, source: "approved-remote" };
  } catch (error) {
    return { ok: false, placeholder: true, reason: error?.message || "image-load-failed" };
  }
}
