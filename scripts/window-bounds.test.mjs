import assert from "node:assert/strict";
import test from "node:test";
import { clampWindowBounds } from "../src/main/windowBounds.ts";

test("clamps a saved window back into the work area of a removed display", () => {
  assert.deepEqual(
    clampWindowBounds(
      { x: 2200, y: -300, width: 1440, height: 920 },
      { x: 0, y: 0, width: 1920, height: 1040 },
      1050,
      700,
    ),
    { x: 480, y: 0, width: 1440, height: 920 },
  );
});

test("keeps window dimensions within small work areas", () => {
  assert.deepEqual(
    clampWindowBounds(
      { x: -1200, y: 500, width: 1440, height: 920 },
      { x: -800, y: 40, width: 800, height: 560 },
      1050,
      700,
    ),
    { x: -800, y: 40, width: 800, height: 560 },
  );
});

test("rejects malformed dimensions", () => {
  assert.throws(
    () => clampWindowBounds(
      { x: 0, y: 0, width: 0, height: 100 },
      { x: 0, y: 0, width: 800, height: 600 },
      400,
      300,
    ),
    /positive finite dimensions/,
  );
});
