import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { MeetingDetector } from "../src/main/meetingDetector.ts";
import {
  computeMeetingPromptBounds,
  getMeetingOverlayPhase,
  getMeetingPromptTimeoutAction,
  MEETING_PROMPT_TIMEOUT_MS,
  scheduleMeetingPromptTimeout,
  shouldQueueMeetingPrompt,
} from "../src/shared/meetingOverlay.ts";
import { createAudioCueScheduler } from "../src/renderer/src/audioCueScheduler.ts";

const zoomSession = {
  sessionId: "zoom-session-1",
  appId: "zoom",
  appName: "Zoom",
  confidence: "high",
};

test("meeting notch bounds fit measured content, clamp widths, and stay at the work-area top", () => {
  const workArea = { x: 120, y: 30, width: 1_280, height: 800 };
  const recording = computeMeetingPromptBounds("recording", { width: 410, height: 42 }, workArea);
  assert.equal(recording.width, 240);
  assert.equal(recording.height, 42);
  assert.equal(recording.y, workArea.y);
  assert.equal(recording.x, workArea.x + (workArea.width - recording.width) / 2);

  const detected = computeMeetingPromptBounds("detected", { width: 620, height: 112 }, workArea);
  assert.equal(detected.width, 460);
  assert.equal(detected.height, 112);
  assert.equal(detected.y, workArea.y);

  const callEnded = computeMeetingPromptBounds("call-ended", { width: 260, height: 60 }, workArea);
  assert.equal(callEnded.width, 260);
  assert.equal(callEnded.height, 60);

  const feedback = computeMeetingPromptBounds("meeting-feedback", { width: 220, height: 104 }, workArea);
  assert.equal(feedback.width, 220);
  assert.equal(feedback.height, 104);

  const wideFeedback = computeMeetingPromptBounds("meeting-feedback", { width: 620, height: 132 }, workArea);
  assert.equal(wideFeedback.width, 360);
  assert.equal(wideFeedback.height, 132);
});

test("meeting notch styling uses a short transition and respects reduced motion", async () => {
  const css = await readFile(new URL("../src/renderer/src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.meeting-notch-surface\s*\{[^}]*transition:\s*width 140ms ease,\s*height 140ms ease/s);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.meeting-notch-surface\s*\{[^}]*transition-duration:\s*\.01ms/s);
});

function createDetector(now) {
  const updates = [];
  let cleared = 0;
  const detector = new MeetingDetector({
    now: () => now.value,
    readUsage: async () => [],
    onDetected: (session) => updates.push({ session, kind: "detected" }),
    onRecordingPromptChanged: (session, kind) => updates.push({ session, kind }),
    onPromptCleared: () => { cleared += 1; },
  });
  detector.configure({ enabled: true, watchedApps: ["zoom"] });
  detector.processUsageSnapshot([zoomSession]);
  now.value = 4_000;
  detector.processUsageSnapshot([zoomSession]);
  return { detector, updates, get cleared() { return cleared; } };
}

function createTimer() {
  const timer = { callback: null, delay: 0, cleared: false };
  return {
    timer,
    scheduler: {
      setTimeout(callback, delay) {
        timer.callback = callback;
        timer.delay = delay;
        return timer;
      },
      clearTimeout(handle) {
        handle.cleared = true;
      },
    },
    fire() {
      timer.callback?.();
    },
  };
}

test("Record transitions a detected meeting into the recording notch state", () => {
  const now = { value: 0 };
  const { detector, updates } = createDetector(now);
  assert.equal(getMeetingOverlayPhase(updates.at(-1).kind), "meeting-detected");
  assert.equal(detector.confirmRecordingStarted(zoomSession.sessionId), true);
  assert.equal(getMeetingOverlayPhase(updates.at(-1).kind), "recording-meeting");
});

test("X dismisses a detected meeting and suppresses that microphone session", () => {
  const now = { value: 0 };
  const { detector, updates } = createDetector(now);
  assert.equal(getMeetingPromptTimeoutAction("detected"), "not-now");
  detector.dismissCurrentPrompt();
  now.value += 3_000;
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(updates.filter((entry) => entry.kind === "detected").length, 1);
});

test("detected prompt timeout is exactly fifteen seconds and dismisses without recording", () => {
  const now = { value: 0 };
  const { detector, updates } = createDetector(now);
  const clock = createTimer();
  let action = null;
  scheduleMeetingPromptTimeout("detected", (nextAction) => { action = nextAction; }, clock.scheduler);
  assert.equal(clock.timer.delay, MEETING_PROMPT_TIMEOUT_MS);
  clock.fire();
  assert.equal(action, "not-now");
  detector.dismissCurrentPrompt();
  assert.equal(updates.some((entry) => entry.kind === "recording"), false);
});

test("Yes stops a detection-started recording after an end prompt", () => {
  const now = { value: 0 };
  const context = createDetector(now);
  const { detector, updates } = context;
  detector.confirmRecordingStarted(zoomSession.sessionId);
  now.value = 5_000;
  detector.processUsageSnapshot([]);
  now.value = 25_000;
  detector.processUsageSnapshot([]);
  assert.equal(getMeetingOverlayPhase(updates.at(-1).kind), "meeting-end");
  detector.confirmRecordingStopped();
  assert.equal(context.cleared, 1);
  assert.equal(detector.getLogs().some((entry) => entry.message.includes("recording stopped")), true);
});

test("No suppresses end prompts for five minutes and keeps recording active", () => {
  const now = { value: 0 };
  const { detector, updates } = createDetector(now);
  detector.confirmRecordingStarted(zoomSession.sessionId);
  now.value = 5_000;
  detector.processUsageSnapshot([]);
  now.value = 25_000;
  detector.processUsageSnapshot([]);
  assert.equal(getMeetingPromptTimeoutAction("call-ended"), "call-ended-keep");
  detector.keepRecording();
  assert.equal(getMeetingOverlayPhase(updates.at(-1).kind), "recording-meeting");
  now.value = 300_000;
  detector.processUsageSnapshot([]);
  assert.equal(updates.at(-1).kind, "recording");
});

test("meeting-end timeout keeps recording and never invokes the stop action", () => {
  const now = { value: 0 };
  const { detector, updates } = createDetector(now);
  detector.confirmRecordingStarted(zoomSession.sessionId);
  now.value = 5_000;
  detector.processUsageSnapshot([]);
  now.value = 25_000;
  detector.processUsageSnapshot([]);
  const clock = createTimer();
  let action = null;
  scheduleMeetingPromptTimeout("call-ended", (nextAction) => { action = nextAction; }, clock.scheduler);
  clock.fire();
  assert.equal(action, "call-ended-keep");
  detector.keepRecording();
  assert.equal(updates.some((entry) => entry.kind === "recording-stopped"), false);
  assert.equal(getMeetingOverlayPhase(updates.at(-1).kind), "recording-meeting");
});

test("meeting prompts queue while listening and result cards are visible", () => {
  assert.equal(shouldQueueMeetingPrompt("listening"), true);
  assert.equal(shouldQueueMeetingPrompt("result"), true);
  assert.equal(shouldQueueMeetingPrompt("idle", true), true);
  assert.equal(shouldQueueMeetingPrompt("idle"), false);
});

test("cue scheduler reserves output and releases its reservation after playback", async () => {
  const calls = [];
  let available = false;
  const scheduler = createAudioCueScheduler(
    async () => available ? "cue-reservation" : null,
    async (reservationId) => { calls.push(["release", reservationId]); },
    async (cue, volume) => { calls.push(["play", cue, volume]); },
  );
  const settings = {
    soundEnabled: true,
    dictationCuesEnabled: true,
    meetingCuesEnabled: true,
    popupSoundsEnabled: true,
  };
  assert.equal(await scheduler("meeting-detected", settings), false);
  assert.deepEqual(calls, []);
  available = true;
  assert.equal(await scheduler("meeting-detected", settings), true);
  assert.deepEqual(calls, [
    ["play", "meeting-detected", 35],
    ["release", "cue-reservation"],
  ]);
  assert.equal(await scheduler("result-card", { ...settings, popupSoundsEnabled: false }), false);
  assert.equal(calls.length, 2);

  const failedScheduler = createAudioCueScheduler(
    async () => "failed-cue-reservation",
    async (reservationId) => { calls.push(["release", reservationId]); },
    async () => { throw new Error("Audio output failed"); },
  );
  await assert.rejects(() => failedScheduler("error", settings), /Audio output failed/);
  assert.deepEqual(calls.at(-1), ["release", "failed-cue-reservation"]);
});
