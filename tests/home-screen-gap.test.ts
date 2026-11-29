import assert from "node:assert/strict";
import { test } from "node:test";
import { homeScreenGap } from "../src/lib/home-screen-gap.ts";

const phone = { screenWidth: 430, screenHeight: 932 };

test("a Home Screen app whose box stops short of the screen gets the shortfall", () => {
  // Dynamic Island phone: box 59 pt shorter than the 932 pt screen.
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 430, innerHeight: 873, ...phone }), 59);
  // iPhone 12 Pro report: 797 of 844.
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 390, innerHeight: 797, screenWidth: 390, screenHeight: 844 }), 47);
});

test("no gap when the box fills the screen, in Safari, or in landscape", () => {
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 430, innerHeight: 932, ...phone }), 0);
  // A Safari tab is shorter because of Safari's own bars; that is not this bug.
  assert.equal(homeScreenGap({ standalone: false, innerWidth: 430, innerHeight: 873, ...phone }), 0);
  // Landscape: iOS still reports the screen in portrait.
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 932, innerHeight: 430, ...phone }), 0);
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 932, innerHeight: 400, ...phone }), 30);
});

test("a much smaller window is not mistaken for the bug", () => {
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 700, innerHeight: 900, screenWidth: 1024, screenHeight: 1366 }), 0);
  // An iPad app in a resized landscape window: 34 px shorter, but also narrower.
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 1150, innerHeight: 800, screenWidth: 834, screenHeight: 1194 }), 0);
  // The same iPad full width keeps a measured strip; a fractional width still counts as full.
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 1194, innerHeight: 800, screenWidth: 834, screenHeight: 1194 }), 34);
  assert.equal(homeScreenGap({ standalone: true, innerWidth: 429.5, innerHeight: 873, ...phone }), 59);
});
