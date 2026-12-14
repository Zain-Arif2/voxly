import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("the meeting consent check runs before microphone access can begin", async () => {
  const [main, capture] = await Promise.all([
    readFile(new URL("../src/main/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/renderer/src/voice/useVoiceCapture.ts", import.meta.url), "utf8"),
  ]);
  const consentCheck = main.indexOf("if (meetingSession === true)");
  const sessionStart = main.indexOf("audioCaptureRegistry.begin(", consentCheck);
  const ipcBegin = capture.indexOf("window.voxly.beginAudioSession(sessionId, meetingSession)");
  const openMicrophone = capture.indexOf("navigator.mediaDevices.getUserMedia({ audio: true })", ipcBegin);

  assert.ok(consentCheck >= 0 && sessionStart > consentCheck);
  assert.ok(ipcBegin >= 0 && openMicrophone > ipcBegin);
});
