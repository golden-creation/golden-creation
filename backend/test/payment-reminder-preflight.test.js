import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const deploy = readFileSync(path.join(root, "deploy/deploy.sh"), "utf8");
const begin = deploy.indexOf("# payment-reminder-preflight:begin");
const end = deploy.indexOf("# payment-reminder-preflight:end");
const checker = deploy.slice(begin, end);
const bash = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";
const blocked = "Deployment blocked: PAYMENT_REMINDER_ENABLED must explicitly be false until payment reminder verification and deduplication are approved.";

function check(contents) {
  const directory = mkdtempSync(path.join(tmpdir(), "gc-reminder-preflight-"));
  const file = path.join(directory, "production.env");
  writeFileSync(file, contents, "utf8");
  const result = spawnSync(bash, ["-s", file], {
    input: `${checker}\nrequire_payment_reminder_disabled "$1"\n`,
    encoding: "utf8",
  });
  rmSync(directory, { recursive: true, force: true });
  return result;
}

test("production preflight accepts only an explicit false payment reminder flag", () => {
  const accepted = check("NODE_ENV=production\nDB_PASSWORD=do-not-print\nPAYMENT_REMINDER_ENABLED=false\n");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.stdout.includes("do-not-print"), false);
  assert.equal(accepted.stderr.includes("do-not-print"), false);

  const quoted = check('PAYMENT_REMINDER_ENABLED="false"\n');
  assert.equal(quoted.status, 0, quoted.stderr);

  for (const contents of [
    "NODE_ENV=production\nPAYMENT_REMINDER_ENABLED=true\n",
    "NODE_ENV=production\nDB_NAME=goldencreation_db\n",
    "PAYMENT_REMINDER_ENABLED=\n",
    "PAYMENT_REMINDER_ENABLED=\"\"\n",
    "PAYMENT_REMINDER_ENABLED=yes\n",
    "PAYMENT_REMINDER_ENABLED=false\nPAYMENT_REMINDER_ENABLED=true\n",
  ]) {
    const rejected = check(contents);
    assert.notEqual(rejected.status, 0, contents);
    assert.match(rejected.stderr, new RegExp(blocked.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(rejected.stdout.includes("PAYMENT_REMINDER_ENABLED="), false);
  }
});

test("deployment preflight shell script parses", () => {
  for (const file of ["deploy/deploy.sh", "deploy/simulate.sh"]) {
    const syntax = spawnSync(bash, ["-n", path.join(root, file)], { encoding: "utf8" });
    assert.equal(syntax.status, 0, syntax.stderr);
  }
});
