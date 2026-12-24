import test from "node:test";
import assert from "node:assert/strict";
import { withPaymentHoldLock } from "../services/payment-hold-lock.js";
import { expirePendingPayments } from "../controllers/checkout.controller.js";

function connection() {
  return {
    releaseCount: 0,
    destroyCount: 0,
    release() {
      this.releaseCount += 1;
    },
    destroy() {
      this.destroyCount += 1;
    },
  };
}

function queryFor(lockResult, releaseResult) {
  const calls = [];
  const run = async (_connection, sql) => {
    calls.push(sql);
    if (String(sql).includes("GET_LOCK")) {
      if (lockResult instanceof Error) throw lockResult;
      return [{ locked: lockResult }];
    }
    if (String(sql).includes("RELEASE_LOCK")) {
      if (releaseResult instanceof Error) throw releaseResult;
      return [{ released: releaseResult }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  };
  return { calls, run };
}

test("a successful named lock is released on the same connection", async () => {
  const session = connection();
  const gateway = queryFor(1, 1);
  let seen;
  const outcome = await withPaymentHoldLock(
    async () => session,
    async () => {
      seen = session;
      return 4;
    },
    gateway.run
  );
  assert.equal(outcome.locked, true);
  assert.equal(outcome.result, 4);
  assert.equal(seen, session);
  assert.equal(session.releaseCount, 1);
  assert.equal(session.destroyCount, 0);
  assert.equal(gateway.calls.filter((sql) => sql.includes("RELEASE_LOCK")).length, 1);
});

test("an unavailable lock returns the connection without releasing a lock it does not own", async () => {
  const session = connection();
  const gateway = queryFor(0, 1);
  let worked = false;
  const outcome = await withPaymentHoldLock(async () => session, async () => {
    worked = true;
    return 1;
  }, gateway.run);
  assert.equal(outcome.locked, false);
  assert.equal(outcome.result, 0);
  assert.equal(worked, false);
  assert.equal(session.releaseCount, 1);
  assert.equal(session.destroyCount, 0);
  assert.equal(gateway.calls.some((sql) => sql.includes("RELEASE_LOCK")), false);
});

test("GET_LOCK NULL does not count as ownership and still returns the connection", async () => {
  const session = connection();
  const gateway = queryFor(null, 1);
  const outcome = await withPaymentHoldLock(async () => session, async () => 1, gateway.run);
  assert.equal(outcome.locked, false);
  assert.equal(session.releaseCount, 1);
  assert.equal(session.destroyCount, 0);
  assert.equal(gateway.calls.some((sql) => sql.includes("RELEASE_LOCK")), false);
});

test("GET_LOCK throws and the connection is still released once", async () => {
  const session = connection();
  const gateway = queryFor(new Error("lock failed"), 1);
  await assert.rejects(
    () => withPaymentHoldLock(async () => session, async () => 1, gateway.run),
    /lock failed/
  );
  assert.equal(session.releaseCount, 1);
  assert.equal(session.destroyCount, 0);
  assert.equal(gateway.calls.some((sql) => sql.includes("RELEASE_LOCK")), false);
});

test("RELEASE_LOCK throws and the locked session is destroyed instead of pooled", async () => {
  const session = connection();
  const gateway = queryFor(1, new Error("release failed"));
  const outcome = await withPaymentHoldLock(async () => session, async () => 2, gateway.run);
  assert.equal(outcome.result, 2);
  assert.equal(session.releaseCount, 0);
  assert.equal(session.destroyCount, 1);
});

test("an unexpected RELEASE_LOCK result destroys the locked session", async () => {
  for (const released of [0, null, 2]) {
    const session = connection();
    const gateway = queryFor(1, released);
    await withPaymentHoldLock(async () => session, async () => 1, gateway.run);
    assert.equal(session.releaseCount, 0, `released ${released}`);
    assert.equal(session.destroyCount, 1, `released ${released}`);
  }
});

test("a processing error still clears the lock and the connection once", async () => {
  const session = connection();
  const gateway = queryFor(1, 1);
  await assert.rejects(
    () => withPaymentHoldLock(async () => session, async () => {
      throw new Error("expiry failed");
    }, gateway.run),
    /expiry failed/
  );
  assert.equal(session.releaseCount, 1);
  assert.equal(session.destroyCount, 0);
  assert.equal(gateway.calls.filter((sql) => sql.includes("RELEASE_LOCK")).length, 1);
});

test("overlapping expiry jobs each return their own connection exactly once", async () => {
  const sessions = [];
  let held = false;
  let markHeld;
  const heldPromise = new Promise((resolve) => {
    markHeld = resolve;
  });
  const openConnection = async () => {
    const session = connection();
    sessions.push(session);
    return session;
  };
  const query = async (_session, sql) => {
    if (String(sql).includes("GET_LOCK")) {
      if (held) return [{ locked: 0 }];
      held = true;
      markHeld();
      return [{ locked: 1 }];
    }
    held = false;
    return [{ released: 1 }];
  };
  let finishFirst;
  const first = withPaymentHoldLock(openConnection, () => new Promise((resolve) => {
    finishFirst = () => resolve(3);
  }), query);
  await heldPromise;
  const second = await withPaymentHoldLock(openConnection, async () => 9, query);
  finishFirst();
  const firstOutcome = await first;
  assert.equal(firstOutcome.result, 3);
  assert.equal(second.result, 0);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].releaseCount, 1);
  assert.equal(sessions[1].releaseCount, 1);
  assert.equal(sessions[0].destroyCount + sessions[1].destroyCount, 0);
});

test("expiry uses the injected connection and cleans it up once when work throws", async () => {
  const session = connection();
  const gateway = queryFor(1, 1);
  await assert.rejects(
    () => expirePendingPayments({
      openConnection: async () => session,
      connectionQuery: gateway.run,
      query: async () => {
        throw new Error("order read failed");
      },
      remind: async () => {},
    }),
    /order read failed/
  );
  assert.equal(session.releaseCount, 1);
  assert.equal(session.destroyCount, 0);
  assert.equal(gateway.calls.filter((sql) => sql.includes("GET_LOCK")).length, 1);
  assert.equal(gateway.calls.filter((sql) => sql.includes("RELEASE_LOCK")).length, 1);
});
