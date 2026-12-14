import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  defaultToastDuration,
  enqueueToast,
  MAX_VISIBLE_TOASTS,
  pauseToasts,
  resumeToasts,
  TOAST_DEDUP_WINDOW_MS,
  TOAST_DURATIONS_MS,
  updateToastInQueue,
} from "../src/shared/toastQueue.ts";
import { mapErrorToToastMessage, sanitizeToastMessage } from "../src/shared/toastErrors.ts";

test("toast queue enforces max 3 visible, newest on top, and deduplicates within 1.5s", () => {
  let queue = [];
  queue = enqueueToast(queue, { id: "1", variant: "success", message: "Copied" }, 1000);
  assert.equal(queue.length, 1);

  // Duplicate within 1500ms is ignored
  queue = enqueueToast(queue, { id: "2", variant: "success", message: "Copied" }, 2000);
  assert.equal(queue.length, 1);

  // Allowed after 1500ms
  queue = enqueueToast(queue, { id: "3", variant: "info", message: "Settings saved" }, 2100);
  queue = enqueueToast(queue, { id: "4", variant: "warning", message: "Check mic" }, 2200);
  queue = enqueueToast(queue, { id: "5", variant: "error", message: "Network error" }, 2300);

  assert.equal(queue.length, MAX_VISIBLE_TOASTS);
  assert.deepEqual(queue.map((item) => item.id), ["5", "4", "3"]);

  // After dedup window expires, identical message can be queued again
  queue = enqueueToast(queue, { id: "6", variant: "success", message: "Copied" }, 1000 + TOAST_DEDUP_WINDOW_MS + 1);
  assert.equal(queue[0].id, "6");
});

test("toast durations, pause on hover/blur, resume, and promise updates work with fake clock", () => {
  assert.equal(TOAST_DURATIONS_MS.success, 3500);
  assert.equal(TOAST_DURATIONS_MS.info, 3500);
  assert.equal(TOAST_DURATIONS_MS.warning, 5000);
  assert.equal(TOAST_DURATIONS_MS.error, 7000);
  assert.equal(defaultToastDuration("success"), 3500);

  let queue = enqueueToast([], { id: "t1", variant: "success", message: "Summary downloaded" }, 1000);
  assert.equal(queue[0].remainingMs, 3500);

  queue = pauseToasts(queue, 2000);
  assert.equal(queue[0].paused, true);
  assert.equal(queue[0].remainingMs, 2500);

  queue = resumeToasts(queue, 5000);
  assert.equal(queue[0].paused, false);
  assert.equal(queue[0].lastResumedAt, 5000);

  let loadingQueue = enqueueToast([], { id: "p1", variant: "info", message: "Generating summary…", durationMs: null, loading: true }, 1000);
  assert.equal(loadingQueue[0].durationMs, null);
  loadingQueue = updateToastInQueue(loadingQueue, "p1", { variant: "success", message: "Summary ready" }, 2500);
  assert.equal(loadingQueue[0].variant, "success");
  assert.equal(loadingQueue[0].durationMs, 3500);
  assert.equal(loadingQueue[0].loading, false);
});

test("error mapping converts typed codes and IPC errors into friendly messages without sensitive text", () => {
  assert.equal(mapErrorToToastMessage({ code: "capture_busy" }), "Recording is already in use.");
  assert.equal(mapErrorToToastMessage(new Error("invalid_grant: token expired")), "Google access expired. Reconnect Google in Settings.");
  assert.equal(mapErrorToToastMessage({ code: "not_connected" }), "Connect Google in Settings to continue.");
  assert.equal(mapErrorToToastMessage(new Error("fetch failed: ETIMEDOUT")), "Network error. Check your connection and try again.");
  assert.equal(mapErrorToToastMessage(new Error("SQLite save_failed")), "Could not save changes. Please try again.");
  assert.equal(
    mapErrorToToastMessage(new Error("Error invoking remote method 'audio:begin': secret internal detail"), "Could not start recording."),
    "Could not start recording.",
  );
  assert.doesNotMatch(
    sanitizeToastMessage("Failed sending to arifzain2499@gmail.com\n    at Object.<anonymous> (index.js:10:2)"),
    /arifzain2499@gmail\.com|index\.js/,
  );
});

test("variant classes, no-sensitive-toast checks, and separate-window isolation hold", async () => {
  const [provider, meetings, shortcutOverlay, meetingPrompt, floatingWidget, spotlight] = await Promise.all([
    readFile(new URL("../src/renderer/src/components/ToastProvider.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/renderer/src/pages/MeetingsPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/renderer/src/pages/ShortcutOverlayPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/renderer/src/pages/MeetingPromptPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/renderer/src/pages/FloatingWidgetPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/renderer/src/pages/SpotlightPage.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(provider, /toast-card--\$\{item\.variant\}/);
  assert.match(meetings, /downloadTextFile\(text,\s*"summary",\s*"Summary downloaded"\)/);
  assert.match(meetings, /toast\.success\(toastMessage\)/);
  assert.doesNotMatch(meetings, /Summary downloaded as a text file/);
  assert.doesNotMatch(meetings, /toast\.\w+\([^)]*(?:meeting\.transcript|meeting\.summary\.tldr|accountEmail)/);

  for (const separateWindow of [shortcutOverlay, meetingPrompt, floatingWidget, spotlight]) {
    assert.doesNotMatch(separateWindow, /useToast|ToastViewport|ToastProvider/);
  }
});
