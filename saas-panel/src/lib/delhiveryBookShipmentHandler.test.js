import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  describeBookingAuthorization,
  evaluateBookShipmentUi,
  executeBookShipmentHandler,
} from "./delhiveryAdminUi.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const managementSource = fs.readFileSync(
  path.join(here, "../pages/DelhiveryManagement.jsx"),
  "utf8",
);

function eligiblePreview108(extra = {}) {
  return {
    orderNumber: "108",
    eligible: true,
    bookingAuthorized: false,
    shippingMode: "surface",
    parcel: { weightGrams: 300, shippingMode: "surface" },
    actualPackedWeightGrams: 300,
    bookingStatus: null,
    awbNumber: null,
    ...extra,
  };
}

function openSingleOrderStatus() {
  return {
    productionBookingPathOpen: true,
    productionBookingClosed: false,
    singleOrderBookingEnabled: true,
    allEligibleOrdersBookingEnabled: false,
    authorizedBookingOrderNumber: "108",
    blockedBookingOrderNumbers: ["106"],
  };
}

function eligibleUiInput(extra = {}) {
  const preview = eligiblePreview108(extra.previewExtra);
  const authorization = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview,
  });
  return {
    productionClosed: false,
    previewOrderAuthorized: true,
    pending: false,
    authorization,
    preview,
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
    ...extra,
    preview: extra.preview || preview,
  };
}

test("F10 Management Book shipment wires executeBookShipmentHandler to bookDelhiveryShipment", () => {
  assert.equal(managementSource.includes("executeBookShipmentHandler"), true);
  assert.equal(managementSource.includes("bookShipment: bookDelhiveryShipment"), true);
  assert.match(
    managementSource,
    /executeBookShipmentHandler\(\{\s*bookingMode,\s*previewOrderBlocked,\s*previewOrderAuthorized,\s*previewOrder,\s*bookShipment:\s*bookDelhiveryShipment\s*\}\)/,
  );
  assert.equal(managementSource.includes("book-shipment-feedback"), true);
});

test("F10 eligible permitted Order 108 with packing posts exactly one booking POST (fake-only handler)", async () => {
  const posts = [];
  async function fakeBookDelhiveryShipment(orderNumber, mode) {
    posts.push({
      method: "POST",
      path: "/admin/delhivery/bookings",
      body: { orderNumber, mode, bookingMode: "live" },
    });
    return {
      orderNumber: "108",
      bookingStatus: "booked",
      awbNumber: "FAKE108AWB-F10",
      bookingAuthorized: false,
    };
  }

  const ui = evaluateBookShipmentUi(eligibleUiInput());
  assert.equal(ui.disabled, false);
  assert.equal(eligiblePreview108().bookingAuthorized, false);

  const booked = await executeBookShipmentHandler({
    bookingMode: "surface",
    previewOrderBlocked: false,
    previewOrderAuthorized: true,
    previewOrder: "108",
    bookShipment: fakeBookDelhiveryShipment,
  });

  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0], {
    method: "POST",
    path: "/admin/delhivery/bookings",
    body: { orderNumber: "108", mode: "surface", bookingMode: "live" },
  });
  assert.equal(booked.bookingStatus, "booked");
  assert.equal(booked.awbNumber, "FAKE108AWB-F10");
  assert.equal(booked.bookingAuthorized, false);

  // Existing AWB after success keeps UI disabled; handler must not be invoked again.
  const after = evaluateBookShipmentUi(eligibleUiInput({
    preview: eligiblePreview108({ awbNumber: "FAKE108AWB-F10", bookingStatus: "booked" }),
  }));
  assert.equal(after.disabled, true);
  assert.equal(after.code, "EXISTING_AWB");
  assert.equal(posts.length, 1);
});

test("F10 closed gates and blocked Order 106 never reach the booking POST", async () => {
  const posts = [];
  const bookShipment = async () => {
    posts.push({ method: "POST" });
    throw new Error("should not post");
  };

  assert.equal(evaluateBookShipmentUi(eligibleUiInput({
    productionClosed: true,
    previewOrderAuthorized: false,
  })).code, "PRODUCTION_CLOSED");

  await assert.rejects(
    () => executeBookShipmentHandler({
      bookingMode: "surface",
      previewOrderBlocked: true,
      previewOrderAuthorized: false,
      previewOrder: "106",
      bookShipment,
    }),
    /Order 106/,
  );
  await assert.rejects(
    () => executeBookShipmentHandler({
      bookingMode: "surface",
      previewOrderBlocked: false,
      previewOrderAuthorized: false,
      previewOrder: "108",
      bookShipment,
    }),
    /unavailable for this order/,
  );
  assert.equal(posts.length, 0);
});
