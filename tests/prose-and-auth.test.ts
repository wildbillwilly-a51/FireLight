import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, readGuardConfig, type GuardConfig } from "../src/lib/auth/guard.ts";
import { createSessionValue, verifySessionValue } from "../src/lib/auth/session.ts";
import { parseInline, toBlocks, withoutDuplicateHeading } from "../src/lib/text/prose.ts";

// --- prose -------------------------------------------------------------------

test("hides a first line that repeats the chapter title", () => {
  const text = "# Chapter 3: The Ferry\n\nShe waited.\n";
  assert.equal(withoutDuplicateHeading(text, "Chapter 3: The Ferry"), "She waited.\n");
  assert.equal(withoutDuplicateHeading("**Chapter 3: The Ferry**\nShe waited.", "Chapter 3: The Ferry"), "She waited.");
  assert.equal(withoutDuplicateHeading(text, "Chapter 4"), text);
});

test("splits paragraphs and scene breaks", () => {
  const blocks = toBlocks("* * *\nOne.\n\n***\n\n---\nTwo.\r\nThree.\n* * *\n");
  assert.deepEqual(
    blocks.map((block) => (block.kind === "break" ? "|" : block.text)),
    ["One.", "|", "Two.", "Three."],
  );
  assert.deepEqual(blocks.map((block) => block.index), [0, 1, 2, 3]);
});

test("parses italic and bold, leaving stray markers as text", () => {
  assert.deepEqual(parseInline("She *never* said **that**."), [
    { text: "She " },
    { text: "never", em: true },
    { text: " said " },
    { text: "that", strong: true },
    { text: "." },
  ]);
  assert.deepEqual(parseInline("2 * 3 = 6 and snake_case_name"), [{ text: "2 * 3 = 6 and snake_case_name" }]);
  assert.deepEqual(parseInline("<b>not html</b>"), [{ text: "<b>not html</b>" }]);
});

// --- auth --------------------------------------------------------------------

const SECRET = "test-session-secret";

function config(overrides: Partial<GuardConfig> = {}): GuardConfig {
  return {
    ...readGuardConfig({ FIRELIGHT_AUTH_MODE: "proxy", FIRELIGHT_ALLOWED_USERS: "owner, owner@example.test" }, SECRET),
    ...overrides,
  };
}

function request(pathname: string, headers: Record<string, string> = {}, sessionCookie?: string) {
  return { pathname, headers: new Headers(headers), sessionCookie };
}

test("session cookies verify, and tampered or expired ones do not", async () => {
  const value = await createSessionValue(SECRET, "owner", "proxy", 1_000);
  assert.equal((await verifySessionValue(SECRET, value, 2_000))?.user, "owner");
  assert.equal(await verifySessionValue("other-secret", value, 2_000), null);
  assert.equal(await verifySessionValue(SECRET, value.replace(/.$/, "x"), 2_000), null);
  assert.equal(await verifySessionValue(SECRET, value, 1_000 + 31 * 24 * 3600 * 1000), null);
});

test("health and static files are public", async () => {
  assert.equal((await decide(request("/api/health"), config())).kind, "public");
  assert.equal((await decide(request("/fonts/literata.woff2"), config())).kind, "public");
});

test("the owner is admitted through the sign-in proxy and gets a session cookie", async () => {
  const decision = await decide(request("/", { "Remote-User": "owner" }), config());
  assert.equal(decision.kind, "allow");
  assert.ok(decision.kind === "allow" && decision.setCookie);
});

test("a fresh cookie for the same user is not reissued", async () => {
  const now = Date.now();
  const cookie = await createSessionValue(SECRET, "owner", "proxy", now);
  const decision = await decide(request("/", { "Remote-User": "owner" }, cookie), config(), now + 1000);
  assert.ok(decision.kind === "allow" && decision.setCookie === null);
});

test("other accounts are refused", async () => {
  const decision = await decide(request("/", { "Remote-User": "someone" }), config());
  assert.deepEqual(decision, { kind: "deny", status: 403, message: "This account cannot use FireLight.", json: false });
});

test("missing identity headers give APIs a 401 JSON answer", async () => {
  const decision = await decide(request("/api/library"), config());
  assert.ok(decision.kind === "deny" && decision.status === 401 && decision.json);
});

test("a cookie alone does not admit anyone without the sign-in proxy's headers", async () => {
  const cookie = await createSessionValue(SECRET, "owner", "proxy");
  const decision = await decide(request("/", {}, cookie), config());
  assert.equal(decision.kind, "deny");
});

test("the development bypass works locally and never in production", async () => {
  const local = readGuardConfig({ FIRELIGHT_AUTH_MODE: "dev", NODE_ENV: "development" }, "");
  assert.equal((await decide(request("/"), local)).kind, "allow");
  const production = readGuardConfig({ FIRELIGHT_AUTH_MODE: "dev", NODE_ENV: "production" }, SECRET);
  const decision = await decide(request("/"), production);
  assert.ok(decision.kind === "deny" && decision.status === 503);
});

test("an unknown mode or a missing secret fails closed", async () => {
  const unknown = readGuardConfig({ FIRELIGHT_AUTH_MODE: "none" }, SECRET);
  assert.equal((await decide(request("/"), unknown)).kind, "deny");
  const noSecret = readGuardConfig({ FIRELIGHT_ALLOWED_USERS: "owner" }, "");
  assert.equal((await decide(request("/", { "Remote-User": "owner" }), noSecret)).kind, "deny");
});
