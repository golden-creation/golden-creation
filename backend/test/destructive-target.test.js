import assert from "node:assert/strict";
import test from "node:test";
import { assertDestructiveTarget } from "./destructive-target.js";

const mysql = {
  host: "127.0.0.1",
  port: 3308,
  database: "gc_pay_359",
  datadir: "C:\\Users\\nainc\\AppData\\Local\\Temp\\gc-reg-mysql8-20261202b\\",
  version: "8.0.46",
  user: "root",
};

test("payment setup refuses gc_ci, the populated catalog, the wrong port, and a foreign data directory", () => {
  assert.throws(() => assertDestructiveTarget({ purpose: "payment", env: { GC_PAY_DB_TEST: "1", DB_NAME: "gc_ci" }, identity: { ...mysql, database: "gc_ci" } }), /refuses database gc_ci/);
  assert.throws(() => assertDestructiveTarget({ purpose: "payment", env: { GC_PAY_DB_TEST: "1" }, identity: { ...mysql, database: "goldencreation_local" } }), /refuses database goldencreation_local/);
  assert.throws(() => assertDestructiveTarget({ purpose: "payment", env: { GC_PAY_DB_TEST: "1" }, identity: { ...mysql, port: 3306 } }), /refuses port/);
  assert.throws(() => assertDestructiveTarget({ purpose: "payment", env: { GC_PAY_DB_TEST: "1" }, identity: { ...mysql, datadir: "C:\\ProgramData\\MySQL\\MySQL Server 8.0\\Data\\" } }), /refuses data directory/);
  assert.throws(() => assertDestructiveTarget({ purpose: "payment", env: {}, identity: mysql }), /not authorized/);
});

test("a general suite does not treat an inherited payment flag as authorization for gc_ci", () => {
  const env = { GC_PAY_DB_TEST: "1", DB_NAME: "gc_ci", DB_HOST: "127.0.0.1", DB_PORT: "3312" };
  assert.throws(() => assertDestructiveTarget({ purpose: "payment", env, identity: { ...mysql, port: 3312, database: "gc_ci", datadir: "D:\\gc-test-environments\\mariadb-10.11.14-step370\\data\\", version: "10.11.14-MariaDB" } }), /gc_ci/);
});

test("the approved payment database is accepted only with the payment flag", () => {
  assert.equal(assertDestructiveTarget({ purpose: "payment", env: { GC_PAY_DB_TEST: "1" }, identity: mysql }), true);
  assert.equal(assertDestructiveTarget({
    purpose: "import",
    env: { GC_IMPORT_DB_TEST: "1" },
    identity: { ...mysql, database: "gc_import_359" },
  }), true);
  assert.equal(assertDestructiveTarget({
    purpose: "sequence",
    env: { ORDER_NUMBER_SEQUENCE_REQUIRED: "1" },
    identity: { ...mysql, database: "gc_359_seq" },
  }), true);
  assert.equal(assertDestructiveTarget({
    purpose: "sequence",
    env: { ORDER_NUMBER_SEQUENCE_REQUIRED: "1" },
    identity: { host: "127.0.0.1", port: 3306, database: "gc_ci_seq", datadir: "/var/lib/mysql/", version: "8.0.46", user: "gc_ci_seq" },
  }), true);
  assert.throws(() => assertDestructiveTarget({
    purpose: "sequence",
    env: { ORDER_NUMBER_SEQUENCE_REQUIRED: "1" },
    identity: { host: "127.0.0.1", port: 3306, database: "gc_ci_seq", datadir: "C:\\ProgramData\\MySQL\\MySQL Server 8.0\\Data\\", version: "8.0.46", user: "root" },
  }), /CI database location/);
});
