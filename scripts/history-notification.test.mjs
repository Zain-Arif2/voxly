import assert from "node:assert/strict";
import test from "node:test";
import { persistHistoryAndNotify } from "../src/main/historyNotification.ts";

test("history refresh notification fires after a saved voice result", async () => {
  const steps = [];
  await persistHistoryAndNotify(
    async () => { steps.push("saved"); },
    () => { steps.push("notified"); },
  );
  assert.deepEqual(steps, ["saved", "notified"]);
});

test("history refresh is not announced when persistence fails", async () => {
  let notified = false;
  await assert.rejects(
    persistHistoryAndNotify(async () => { throw new Error("storage failure"); }, () => { notified = true; }),
    /storage failure/,
  );
  assert.equal(notified, false);
});
