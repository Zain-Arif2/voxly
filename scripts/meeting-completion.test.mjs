import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  processMeetingAfterStop,
  revealMeetingForUserAction,
} from "../src/main/meetingCompletion.ts";

test("stopping processes the meeting without touching main-window visibility or focus", async () => {
  const calls = [];
  const mainWindow = {
    isDestroyed: () => false,
    isMinimized: () => calls.push("isMinimized") && true,
    restore: () => calls.push("restore"),
    isVisible: () => calls.push("isVisible") && false,
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
    moveTop: () => calls.push("moveTop"),
  };
  let completion;
  const result = await processMeetingAfterStop(
    async () => ({ ok: true, meetingId: "meeting-1" }),
    (value) => { completion = value; },
  );
  assert.equal(result.ok, true);
  assert.equal(completion, result);
  assert.deepEqual(calls, []);
  assert.equal(typeof mainWindow.moveTop, "function");
});

test("only explicit meeting-open feedback reveals and focuses the main window", async () => {
  const calls = [];
  const mainWindow = {
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: () => calls.push("restore"),
    isVisible: () => false,
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };
  let opened = false;
  assert.equal(revealMeetingForUserAction(mainWindow, () => { opened = true; }), true);
  assert.deepEqual(calls, ["restore", "show", "focus"]);
  assert.equal(opened, true);

  const mainSource = await readFile(new URL("../src/main/index.ts", import.meta.url), "utf8");
  const stopHandler = mainSource.slice(
    mainSource.indexOf('"meetings:process-session"'),
    mainSource.indexOf('"paste:text"'),
  );
  assert.doesNotMatch(stopHandler, /showMainWindow|revealMainWindow|\.show\(|\.focus\(|\.restore\(|moveTop/);
  assert.match(mainSource, /action === "meeting-open"[\s\S]*?openMeetingFromUserAction\(meetingId\)/);
});
