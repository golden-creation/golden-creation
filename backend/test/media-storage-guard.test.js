import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { uploadBufferToSpaces } from "../services/media-storage.service.js";

const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../services/media-storage.service.js"),
  "utf8"
);

const mediaKeys = [
  "GC_LOCAL_MEDIA_ONLY",
  "DO_SPACES_BUCKET",
  "DO_SPACES_ACCESS_KEY_ID",
  "DO_SPACES_SECRET_KEY",
  "DO_SPACES_ENDPOINT",
  "DO_SPACES_REGION",
  "DO_SPACES_PUBLIC_URL",
  "DO_SPACES_CDN_URL",
];

function withMediaEnv(values, run) {
  const previous = new Map(mediaKeys.map((key) => [key, process.env[key]]));
  mediaKeys.forEach((key) => {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  });
  return Promise.resolve()
    .then(run)
    .finally(() => {
      previous.forEach((value, key) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      });
    });
}

test("production storage is unchanged unless isolated mode is explicitly enabled", () => {
  assert.match(source, /GC_LOCAL_MEDIA_ONLY\) === "yes"/);
  assert.match(source, /forcePathStyle: endpointIsLoopback\(endpoint\)/);
  assert.doesNotMatch(source, /forcePathStyle:\s*true/);
  assert.equal(source.includes("digitaloceanspaces.com"), true);
});

test("isolated mode refuses a production endpoint before uploading", async () => {
  await withMediaEnv({
    GC_LOCAL_MEDIA_ONLY: "yes",
    DO_SPACES_BUCKET: "bucket",
    DO_SPACES_ACCESS_KEY_ID: "local-test",
    DO_SPACES_SECRET_KEY: "local-test",
    DO_SPACES_ENDPOINT: "https://nyc3.digitaloceanspaces.com",
  }, async () => {
    await assert.rejects(
      () => uploadBufferToSpaces({ buffer: Buffer.from("x"), originalName: "a.jpg" }),
      /Isolated media mode refuses a non-local storage endpoint/
    );
  });
});

test("isolated mode cannot be bypassed with a lookalike host", async () => {
  await withMediaEnv({
    GC_LOCAL_MEDIA_ONLY: "yes",
    DO_SPACES_BUCKET: "bucket",
    DO_SPACES_ACCESS_KEY_ID: "local-test",
    DO_SPACES_SECRET_KEY: "local-test",
    DO_SPACES_ENDPOINT: "https://127.0.0.1.digitaloceanspaces.com",
  }, async () => {
    await assert.rejects(
      () => uploadBufferToSpaces({ buffer: Buffer.from("x"), originalName: "a.jpg" }),
      /Isolated media mode refuses a non-local storage endpoint/
    );
  });
});

test("isolated mode still allows a loopback endpoint to reach the storage call", async () => {
  await withMediaEnv({
    GC_LOCAL_MEDIA_ONLY: "yes",
    DO_SPACES_BUCKET: "bucket",
    DO_SPACES_ACCESS_KEY_ID: "local-test",
    DO_SPACES_SECRET_KEY: "local-test",
    DO_SPACES_ENDPOINT: "http://127.0.0.1:9",
    DO_SPACES_REGION: "us-east-1",
  }, async () => {
    await assert.rejects(
      () => uploadBufferToSpaces({ buffer: Buffer.from("x"), originalName: "a.jpg" }),
      (error) => !/refuses a non-local storage endpoint/.test(error.message)
    );
  });
});
