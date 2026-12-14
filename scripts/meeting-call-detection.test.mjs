import assert from "node:assert/strict";
import test from "node:test";
import { parseActiveMeetingSessions } from "../src/main/meetingDetector.ts";

test("reports an active-call session only for a Meet window with the live call control", () => {
  const sessions = parseActiveMeetingSessions(JSON.stringify({
    microphone: [],
    googleMeetWindows: [{
      processId: "2468",
      title: "Project sync - Google Meet - Google Chrome",
      activeCall: true,
    }],
  }));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].source, "windows-ui-automation");
  assert.equal(sessions[0].confidence, "high");
});

test("does not treat a generic Chrome page title as a call", () => {
  const sessions = parseActiveMeetingSessions(JSON.stringify({
    microphone: [],
    googleMeetWindows: [{
      processId: "2468",
      title: "Meet planning notes - Google Chrome",
      activeCall: false,
    }],
  }));
  assert.deepEqual(sessions, []);
});
