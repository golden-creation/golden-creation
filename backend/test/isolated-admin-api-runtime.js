import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isolatedServerEnv(extra = {}) {
  const env = {
    ...process.env,
    NODE_ENV: "development",
    RUN_STARTUP_JOBS: "false",
    ALLOW_DATA_SEED: "no",
    MAILER_CLOUD_ENABLED: "false",
    NIMBUS_SMS_ENABLED: "false",
    ...extra,
  };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

let isolatedInventoryEnvFile = "";

export function ensureIsolatedInventoryEnvFile() {
  const existing = String(process.env.DOTENV_CONFIG_PATH || "").trim();
  if (existing && path.basename(existing) !== ".env" && fs.existsSync(existing)) return existing;
  if (isolatedInventoryEnvFile && fs.existsSync(isolatedInventoryEnvFile)) return isolatedInventoryEnvFile;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-inventory-ci-"));
  isolatedInventoryEnvFile = path.join(dir, ".env.gc-ci-isolated");
  const lines = [
    "GC_ISOLATED_TEST=true",
    `DB_HOST=${process.env.DB_HOST || "127.0.0.1"}`,
    `DB_PORT=${process.env.DB_PORT || "3306"}`,
    `DB_USER=${process.env.DB_USER || ""}`,
    `DB_PASSWORD=${process.env.DB_PASSWORD || ""}`,
    `DB_NAME=${process.env.DB_NAME || ""}`,
    "RUN_STARTUP_JOBS=false",
    "ALLOW_DATA_SEED=no",
    "MAILER_CLOUD_ENABLED=false",
    "NIMBUS_SMS_ENABLED=false",
    "RAZORPAY_KEY_ID=",
    "RAZORPAY_KEY_SECRET=",
    "RAZORPAY_WEBHOOK_SECRET=",
    `JWT_SECRET=${process.env.JWT_SECRET || "gc-ci-isolated-jwt"}`,
  ];
  fs.writeFileSync(isolatedInventoryEnvFile, `${lines.join("\n")}\n`);
  return isolatedInventoryEnvFile;
}

export function inventoryIsolatedServerEnv(extra = {}) {
  return isolatedServerEnv({
    GC_ISOLATED_TEST: "true",
    DOTENV_CONFIG_PATH: ensureIsolatedInventoryEnvFile(),
    JWT_SECRET: process.env.JWT_SECRET || extra.JWT_SECRET || "gc-ci-isolated-jwt",
    ...extra,
  });
}

export const INVENTORY_FIXTURE_LOCK = "step43_inventory_fixture";

export async function acquireInventoryFixtureLock(connection, timeoutSeconds = 180) {
  const [lockRows] = await connection.query("SELECT GET_LOCK(?, ?) AS locked", [
    INVENTORY_FIXTURE_LOCK,
    timeoutSeconds,
  ]);
  if (Number(lockRows[0]?.locked) !== 1) {
    throw new Error("inventory fixture lock was not acquired");
  }
}

export async function releaseInventoryFixtureLock(connection) {
  if (!connection) return;
  try {
    await connection.query("SELECT RELEASE_LOCK(?)", [INVENTORY_FIXTURE_LOCK]);
  } catch {
    // Ending the same session also releases GET_LOCK.
  }
}

export async function closeInventoryFixtureConnection(connection) {
  if (!connection) return;
  try {
    await releaseInventoryFixtureLock(connection);
  } finally {
    await connection.end().catch(() => {});
  }
}

export function listeningPids(port) {
  const pids = new Set();
  if (process.platform === "win32") {
    const output = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8" });
    for (const line of output.split(/\r?\n/)) {
      if (!/LISTENING/i.test(line)) continue;
      if (!new RegExp(`:${port}\\s`).test(line) && !line.includes(`:${port} `)) continue;
      const parts = line.trim().split(/\s+/);
      const pid = Number(parts[parts.length - 1]);
      if (pid) pids.add(pid);
    }
    return [...pids];
  }

  try {
    const output = execFileSync("ss", ["-ltnp"], { encoding: "utf8" });
    const pattern = new RegExp(`:${port}\\b`);
    for (const line of output.split(/\n/)) {
      if (!pattern.test(line)) continue;
      for (const match of line.matchAll(/pid=(\d+)/g)) {
        pids.add(Number(match[1]));
      }
    }
    return [...pids];
  } catch (ssError) {
    try {
      const output = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
      return output.split(/\s+/).map((value) => Number(value)).filter(Boolean);
    } catch (lsofError) {
      throw new Error(`unable to inspect listeners on port ${port}: ${ssError.message}; ${lsofError.message}`);
    }
  }
}

export function portAcceptsConnections(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
}

export async function waitForListenPort(child, readOutput, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`isolated admin API exited before listening\n${readOutput()}`);
    }
    const output = readOutput();
    const match = output.match(/Server running on 127\.0\.0\.1:(\d+)/) || output.match(/Server running on port (\d+)/);
    if (match) return Number(match[1]);
    await sleep(50);
  }
  throw new Error(`isolated admin API did not report a listener\n${readOutput()}`);
}

export async function waitForOwnedHealth(child, port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "health check did not run";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`isolated admin API exited before becoming healthy\nexit=${child.exitCode}`);
    }
    const owners = listeningPids(port);
    if (owners.length && !owners.includes(child.pid)) {
      lastError = `port ${port} is owned by ${owners.join(",")} instead of child ${child.pid}`;
      await sleep(100);
      continue;
    }
    try {
      const health = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (health.ok) {
        const ownersAfter = listeningPids(port);
        if (!ownersAfter.includes(child.pid)) {
          throw new Error(`health responded on port ${port} but child ${child.pid} is not the listener (${ownersAfter.join(",") || "none"})`);
        }
        if (child.exitCode !== null) {
          throw new Error(`isolated admin API exited after health check\nexit=${child.exitCode}`);
        }
        return health;
      }
      lastError = `health status ${health.status}`;
    } catch (error) {
      if (/not the listener|exited after health/.test(error.message)) throw error;
      lastError = error?.cause?.code || error.message;
    }
    await sleep(100);
  }
  throw new Error(`isolated admin API did not become healthy on port ${port} for child ${child.pid}: ${lastError}`);
}

export async function stopIsolatedApi(child, port) {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`isolated admin API child ${child.pid} did not exit after kill`));
      }, 5000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (port) await waitForPortReleased(port);
}

export async function waitForPortReleased(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const owners = listeningPids(port);
    const accepting = await portAcceptsConnections(port);
    if (!owners.length && !accepting) return;
    await sleep(50);
  }
  throw new Error(`port ${port} was not released; listeners=${listeningPids(port).join(",") || "none"}`);
}
