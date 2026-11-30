import http from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import net from "node:net";

export const IMAGE_DOWNLOAD_TIMEOUT_MS = 8000;
export const IMAGE_MAX_REDIRECTS = 3;
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;

const APPROVED_LOCAL_MEDIA = /^\/(?:images|uploads|media)\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.internal",
]);

function ipv4ToInt(address) {
  return address.split(".").reduce((total, part) => (total * 256) + Number(part), 0) >>> 0;
}

function inRange(address, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(address) & mask) === (ipv4ToInt(base) & mask);
}

export function isBlockedIpAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    return inRange(address, "0.0.0.0", 8)
      || inRange(address, "10.0.0.0", 8)
      || inRange(address, "100.64.0.0", 10)
      || inRange(address, "127.0.0.0", 8)
      || inRange(address, "169.254.0.0", 16)
      || inRange(address, "172.16.0.0", 12)
      || inRange(address, "192.0.2.0", 24)
      || inRange(address, "192.168.0.0", 16)
      || inRange(address, "198.18.0.0", 15)
      || inRange(address, "198.51.100.0", 24)
      || inRange(address, "203.0.113.0", 24)
      || inRange(address, "224.0.0.0", 4)
      || address === "255.255.255.255";
  }
  if (version === 6) {
    const value = address.toLowerCase();
    if (value === "::" || value === "::1") return true;
    if (value.startsWith("::ffff:")) {
      const mapped = value.slice(7);
      return net.isIP(mapped) !== 4 || isBlockedIpAddress(mapped);
    }
    const first = Number.parseInt(value.split(":")[0] || "0", 16);
    if (Number.isNaN(first)) return true;
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xffc0) === 0xfec0) return true;
    if ((first & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

function blockedHostname(hostname) {
  const host = String(hostname || "").replace(/\.+$/, "").toLowerCase();
  if (!host || BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){1,2}$/.test(host)) return true;
  return false;
}

export function isApprovedLocalMediaPath(value) {
  const path = String(value || "");
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("\0")) return false;
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (decoded.includes("..") || decoded.includes("\\") || decoded.includes("\0")) return false;
  return APPROVED_LOCAL_MEDIA.test(decoded);
}

export async function assertSafeRemoteImageUrl(rawUrl, { lookupImpl = dns.lookup } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch {
    throw new Error("Image URL is not valid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Image URL must use HTTP or HTTPS");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Image URL must not contain credentials");
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (blockedHostname(hostname)) {
    throw new Error("Image URL host is not allowed");
  }
  const addresses = net.isIP(hostname)
    ? [hostname]
    : (await lookupImpl(hostname, { all: true, verbatim: true })).map((record) => record.address);
  if (!addresses.length) throw new Error("Image host did not resolve");
  for (const address of addresses) {
    if (isBlockedIpAddress(address)) {
      throw new Error("Image URL resolves to a blocked network");
    }
  }
  return { url: parsed, addresses };
}

function imageKind(buffer, mimeType) {
  const mime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return mime === "image/jpeg" || mime === "image/jpg" ? "image/jpeg" : "";
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return mime === "image/png" ? "image/png" : "";
  }
  if (buffer.length >= 6 && (buffer.subarray(0, 6).toString("ascii") === "GIF87a" || buffer.subarray(0, 6).toString("ascii") === "GIF89a")) {
    return mime === "image/gif" ? "image/gif" : "";
  }
  if (
    buffer.length >= 12
    && buffer.subarray(0, 4).toString("ascii") === "RIFF"
    && buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return mime === "image/webp" ? "image/webp" : "";
  }
  return "";
}

function pinnedRequest(url, address, { timeoutMs, maxBytes }) {
  const parsed = new URL(url);
  const lib = parsed.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      host: address,
      servername: parsed.hostname,
      port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: "GET",
      timeout: timeoutMs,
      headers: {
        Host: parsed.host,
        Accept: "image/png,image/jpeg,image/gif,image/webp",
        "User-Agent": "GoldenCreationImageImport/1.0",
      },
    }, (res) => {
      const declared = Number(res.headers["content-length"] || 0);
      if (declared > maxBytes) {
        res.resume();
        reject(new Error("Image exceeds the download size limit"));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy();
          reject(new Error("Image exceeds the download size limit"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        buffer: Buffer.concat(chunks),
      }));
    });
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Image download timed out"));
    });
    req.on("error", reject);
    req.end();
  });
}

export async function downloadPublicImage(rawUrl, options = {}) {
  const lookupImpl = options.lookupImpl || dns.lookup;
  const requestImpl = options.requestImpl || ((url, address) => pinnedRequest(url, address, {
    timeoutMs: options.timeoutMs || IMAGE_DOWNLOAD_TIMEOUT_MS,
    maxBytes: options.maxBytes || IMAGE_MAX_BYTES,
  }));
  const maxRedirects = options.maxRedirects || IMAGE_MAX_REDIRECTS;
  let current = String(rawUrl || "");
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const safe = await assertSafeRemoteImageUrl(current, { lookupImpl });
    const response = await requestImpl(safe.url.toString(), safe.addresses[0]);
    const status = Number(response?.status || 0);
    if ([301, 302, 303, 307, 308].includes(status)) {
      if (hop === maxRedirects) throw new Error("Image URL redirected too many times");
      const location = response.headers?.location || response.headers?.Location;
      if (!location) throw new Error("Image redirect is missing a destination");
      current = new URL(location, safe.url).toString();
      continue;
    }
    if (status !== 200) throw new Error("Image download was rejected");
    const maxBytes = options.maxBytes || IMAGE_MAX_BYTES;
    const declared = Number(response.headers?.["content-length"] || 0);
    if (declared > maxBytes || (response.buffer?.length || 0) > maxBytes) {
      throw new Error("Image exceeds the download size limit");
    }
    const mimeType = imageKind(response.buffer || Buffer.alloc(0), response.headers?.["content-type"]);
    if (!mimeType) throw new Error("Downloaded file is not a supported image");
    return { buffer: response.buffer, contentType: mimeType };
  }
  throw new Error("Image URL redirected too many times");
}
