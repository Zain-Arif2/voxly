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

test("an Assistant result persists one history entry and emits one refresh", async () => {
  const history = [];
  const notifications = [];
  const entry = {
    id: "history-greeting",
    mode: "assistant",
    resultKind: "greeting",
    title: "Voxly · Assistant",
    inputText: "Hello",
    outputText: "Hello Zain! How can I help you today?",
    createdAt: "2026-12-16T00:00:00.000Z",
    durationSeconds: 1,
    wordCount: 8,
  };
  await persistHistoryAndNotify(
    async () => { history.push(entry); },
    () => { notifications.push("voice-session"); },
  );
  assert.deepEqual(history, [entry]);
  assert.deepEqual(notifications, ["voice-session"]);
});

test("history refresh is not announced when persistence fails", async () => {
  let notified = false;
  await assert.rejects(
    persistHistoryAndNotify(async () => { throw new Error("storage failure"); }, () => { notified = true; }),
    /storage failure/,
  );
  assert.equal(notified, false);
});
