import assert from "node:assert/strict";
import test from "node:test";
import { PausableCountdown } from "../src/shared/pausableCountdown.ts";

test("pausing the result countdown preserves its remaining time until resumed", () => {
  const countdown = new PausableCountdown();
  countdown.start(1_000);
  assert.equal(countdown.remaining(3_500), 7_500);
  assert.equal(countdown.pause(3_500), 7_500);
  assert.equal(countdown.remaining(60_000), 7_500);
  countdown.start(60_000);
  assert.equal(countdown.remaining(62_000), 5_500);
});

test("plain results expire after twenty active seconds", () => {
  const countdown = new PausableCountdown();
  countdown.reset(20_000);
  countdown.start(0);
  assert.equal(countdown.remaining(19_999), 1);
  assert.equal(countdown.remaining(20_000), 0);
  assert.equal(countdown.pause(20_000), 0);
});

test("action results have a two-minute safety timeout", () => {
  const countdown = new PausableCountdown();
  countdown.reset(120_000);
  countdown.start(0);
  assert.equal(countdown.remaining(119_999), 1);
  assert.equal(countdown.pause(119_999), 1);
  countdown.start(500_000);
  assert.equal(countdown.remaining(500_001), 0);
});
