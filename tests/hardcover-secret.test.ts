import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readHardcoverSecret, writeHardcoverSecret } from "../src/lib/server/connection-secret.ts";

test("Hardcover credentials fail closed after rotation or tampering", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "firelight-credential-test-"));
  const file = path.join(dir, "hardcover-catalog.enc");
  t.after(() => { rmSync(file, { force: true }); rmdirSync(dir); });
  const key = "fixture-session-key-for-encryption";
  writeHardcoverSecret(file, key, "initial-fixture-token");
  assert.equal(readHardcoverSecret(file, key), "initial-fixture-token");
  assert.equal(readHardcoverSecret(file, "rotated-fixture-session-key"), null);
  writeHardcoverSecret(file, key, "replacement-fixture-token");
  assert.equal(readHardcoverSecret(file, key), "replacement-fixture-token");
  const envelope = readFileSync(file, "utf8");
  assert.ok(!envelope.includes("replacement-fixture-token"));
  const payload = envelope.lastIndexOf(".") + 1;
  writeFileSync(file, envelope.slice(0, payload) + (envelope[payload] === "A" ? "B" : "A") + envelope.slice(payload + 1));
  assert.equal(readHardcoverSecret(file, key), null);
});
