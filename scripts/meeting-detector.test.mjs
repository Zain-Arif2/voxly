import assert from "node:assert/strict";
import test from "node:test";
import {
  MeetingDetector,
  createMeetWindowReader,
  createMeetingProcessReader,
  getMeetingDetectionPollInterval,
  parseMeetingProcessList,
  parseActiveMeetingSessions,
  hasGoogleMeetChromeWindow,
  classifyMicrophoneRegistryKey,
  parseActiveMicrophoneSessions,
  parseWindowsRegQuery,
} from "../src/main/meetingDetector.ts";

const zoomSession = {
  sessionId: "zoom-session-1",
  appId: "zoom",
  appName: "Zoom",
  confidence: "high",
};

function createDetector(now) {
  const detected = [];
  const promptUpdates = [];
  let cleared = 0;
  const detector = new MeetingDetector({
    now: () => now.value,
    readUsage: async () => [],
    onDetected: (session) => detected.push(session),
    onRecordingPromptChanged: (session, kind) => promptUpdates.push({ session, kind }),
    onPromptCleared: () => { cleared += 1; },
  });
  detector.configure({ enabled: true, watchedApps: ["zoom", "chrome"] });
  return {
    detector,
    detected,
    promptUpdates,
    get cleared() { return cleared; },
  };
}

test("classifies supported meeting applications and marks browsers low-confidence", () => {
  assert.equal(classifyMicrophoneRegistryKey(
    "HKEY_CURRENT_USER\\ConsentStore\\microphone\\NonPackaged\\C:#Apps#Zoom#bin#Zoom.exe",
  )?.appId, "zoom");
  assert.equal(classifyMicrophoneRegistryKey(
    "HKEY_CURRENT_USER\\ConsentStore\\microphone\\NonPackaged\\C:#Apps#Microsoft#Edge#msedge.exe",
  )?.confidence, "low");
  assert.equal(classifyMicrophoneRegistryKey(
    "HKEY_CURRENT_USER\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#BraveSoftware#Brave-Browser#Application#BRAVE.EXE",
  )?.appId, "brave");
  assert.equal(classifyMicrophoneRegistryKey(
    "HKEY_CURRENT_USER\\ConsentStore\\microphone\\NonPackaged\\unknown.exe",
  ), null);
  assert.equal(classifyMicrophoneRegistryKey(
    "HKEY_CURRENT_USER\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Microsoft Teams#ms-teams.exe",
  )?.appId, "teams");
});

test("refreshes Google Meet window inspection at most once per three seconds", async () => {
  const now = { value: 100 };
  let reads = 0;
  const readWindows = createMeetWindowReader(async () => {
    reads += 1;
    return [{ processId: String(reads), title: "Google Meet", activeCall: true }];
  }, () => now.value);

  assert.equal((await readWindows())?.[0]?.processId, "1");
  now.value += 1_000;
  assert.equal((await readWindows())?.[0]?.processId, "1");
  assert.equal(reads, 1, "routine registry polls reuse cached UI Automation results");
  now.value += 2_000;
  assert.equal((await readWindows())?.[0]?.processId, "2");
  assert.equal(reads, 2);
});

test("adaptive polling is fast for known apps and slow when none are running", () => {
  assert.equal(getMeetingDetectionPollInterval({
    sessions: [],
    microphoneApps: [],
    windowTitleChecks: [],
    runningApps: [],
  }), 3_500);
  assert.equal(getMeetingDetectionPollInterval({
    sessions: [],
    microphoneApps: [],
    windowTitleChecks: [],
    runningApps: ["chrome"],
  }), 750);
  assert.equal(getMeetingDetectionPollInterval({
    sessions: [zoomSession],
    microphoneApps: [],
    windowTitleChecks: [],
    runningApps: [],
  }), 750);
});

test("fake-clock polling detects a newly active mic within one fast interval and records latency", async () => {
  const now = { value: Date.UTC(2026, 11, 11) };
  const monotonic = { value: 0 };
  const timers = new Map();
  let nextTimerId = 0;
  let snapshot = {
    sessions: [],
    microphoneApps: [],
    windowTitleChecks: [],
    runningApps: ["zoom"],
  };
  const detected = [];
  const detector = new MeetingDetector({
    now: () => now.value,
    monotonicNow: () => monotonic.value,
    setTimer: (callback, delayMs) => {
      const handle = { id: ++nextTimerId, unref() {} };
      timers.set(handle, { callback, delayMs });
      return handle;
    },
    clearTimer: (handle) => timers.delete(handle),
    readUsage: async () => {
      monotonic.value += 12;
      return snapshot;
    },
    onDetected: (session) => detected.push(session),
    onRecordingPromptChanged: () => undefined,
    onPromptCleared: () => undefined,
  });
  detector.configure({ enabled: true, watchedApps: ["zoom"] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal([...timers.values()][0].delayMs, 750);

  now.value += 750;
  snapshot = {
    ...snapshot,
    sessions: [{ ...zoomSession, startedAtMs: now.value }],
  };
  const [next] = [...timers.entries()];
  timers.delete(next[0]);
  next[1].callback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(detected.length, 1);
  assert.ok(now.value - detected[0].startedAtMs <= 1_500);
  const poll = detector.getLogs().find((entry) => entry.poll)?.poll;
  assert.equal(poll?.pollDurationMs, 12);
  assert.equal(poll?.promptLatencyMs, 0);
  detector.reportPromptShown(detected[0]);
  const promptShown = detector.getLogs().find((entry) => entry.message === "Meeting prompt shown.");
  assert.equal(promptShown?.timing?.promptLatencyMs, 0);
  assert.equal(promptShown?.timing?.pollDurationMs, 12);
  detector.stop();
});

test("meeting process lookup uses the cached process list instead of spawning on every poll", async () => {
  const now = { value: 0 };
  let processReads = 0;
  const readApps = createMeetingProcessReader(async () => {
    processReads += 1;
    return parseMeetingProcessList('"Zoom.exe","123","Console","1","1,000 K"');
  }, () => now.value, 3_500);

  assert.deepEqual(await readApps(), ["zoom"]);
  now.value += 1_000;
  assert.deepEqual(await readApps(), ["zoom"]);
  assert.equal(processReads, 1);
  now.value += 2_500;
  assert.deepEqual(await readApps(), ["zoom"]);
  assert.equal(processReads, 2);
});

test("continues with cached meeting-window results when UI Automation fails", async () => {
  const now = { value: 100 };
  let shouldFail = false;
  const diagnostics = [];
  const readWindows = createMeetWindowReader(async () => {
    if (shouldFail) throw new Error("UI Automation is unavailable");
    return [{ processId: "1234", title: "Google Meet", activeCall: true }];
  }, () => now.value);

  const original = await readWindows();
  now.value += 15_000;
  shouldFail = true;
  const fallback = await readWindows((level, message) => diagnostics.push({ level, message }));

  assert.deepEqual(fallback, original);
  assert.equal(diagnostics.length, 1);
  assert.match(diagnostics[0].message, /registry detection continues/);
});

test("records a changed no-session diagnostic once and reports a watched active app", () => {
  const now = { value: 0 };
  const { detector } = createDetector(now);
  detector.processUsageSnapshot([]);
  detector.processUsageSnapshot([]);
  assert.equal(
    detector.getLogs().filter((entry) => entry.message.includes("No active microphone use")).length,
    1,
  );
  assert.equal(detector.getLogs().find((entry) => entry.poll)?.poll.reason, "no active call detected");

  detector.processUsageSnapshot([zoomSession]);
  assert.ok(detector.getLogs().some((entry) =>
    entry.appName === "Zoom" && entry.message.includes("matched a watched app"),
  ));
});

test("parses active registry sessions while ignoring stopped and unsupported entries", () => {
  const sessions = parseActiveMicrophoneSessions(JSON.stringify([
    { key: "C:#Apps#Zoom#bin#Zoom.exe", start: "100", stop: "90" },
    { key: "C:#Apps#Zoom#bin#Zoom.exe", start: "80", stop: "90" },
    { key: "C:#Apps#other.exe", start: "100", stop: "90" },
  ]));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].appId, "zoom");
});

test("parses lightweight reg.exe output for active NonPackaged sessions", () => {
  const sessions = parseWindowsRegQuery(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Users#Test#AppData#Local#Zoom#Zoom.exe
    LastUsedTimeStart    REG_BINARY    64 00 00 00 00 00 00 00
    LastUsedTimeStop     REG_BINARY    32 00 00 00 00 00 00 00

HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe
    LastUsedTimeStart    REG_QWORD    0x0000000000000064
    LastUsedTimeStop     REG_QWORD    0x0000000000000032
`);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].key.includes("Zoom.exe"), true);
  assert.equal(sessions[0].start, "100");
  assert.equal(sessions[0].stop, "50");
  assert.equal(sessions[1].start, "100");
  assert.equal(sessions[1].stop, "50");
});

test("treats a missing stop timestamp as active but rejects a missing start timestamp", () => {
  const parsed = parseWindowsRegQuery(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe
    LastUsedTimeStart    REG_QWORD    0x0000000000000064

HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Microsoft#Edge#Application#msedge.exe
    LastUsedTimeStop     REG_QWORD    0x0000000000000000

HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#BraveSoftware#Brave-Browser#Application#brave.exe
    LastUsedTimeStart    REG_QWORD    0x0000000000000000
    LastUsedTimeStop     REG_QWORD    0x0000000000000000
`);
  assert.equal(parseActiveMicrophoneSessions(JSON.stringify(parsed)).length, 1);
  assert.equal(parsed[0].stop, undefined);
  assert.equal(parsed[1].start, undefined);
  assert.equal(parsed[2].start, "0");
});

test("keeps browser microphone fallback when the Meet title is present but no live-call control is found", () => {
  const googleMeetWindows = [
    { processId: "1234", title: "Meet - abc-defg-hij - Google Chrome", activeCall: false },
    { processId: "5678", title: "Inbox - Google Chrome", activeCall: false },
  ];
  assert.equal(hasGoogleMeetChromeWindow(googleMeetWindows), true);
  const sessions = parseActiveMeetingSessions(JSON.stringify({
    microphone: [{
      key: "C:#Program Files#Google#Chrome#Application#chrome.exe",
      start: "100",
      stop: "90",
    }],
    googleMeetWindows,
  }));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].appId, "chrome");
  assert.equal(sessions[0].confidence, "low");
});

test("detects a live Google Meet call from a Meet-dash title and the accessibility call control", () => {
  const sessions = parseActiveMeetingSessions(JSON.stringify({
    microphone: [],
    googleMeetWindows: [
      {
        processId: "1234",
        title: "Meet - abc-defg-hij - Google Chrome",
        activeCall: true,
        browserAppId: "chrome",
      },
    ],
  }));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].appName, "Google Meet in Chrome");
  assert.equal(sessions[0].confidence, "high");
  assert.equal(sessions[0].sessionGroupId, "google-meet-chrome");
  assert.equal(sessions[0].source, "windows-ui-automation");
});

test("matches Google Meet titles with ASCII, en, and em dashes case-insensitively", () => {
  for (const dash of ["-", "–", "—"]) {
    assert.equal(
      hasGoogleMeetChromeWindow([{
        processId: "1234",
        title: `mEeT ${dash} abc-defg-hij - Google Chrome`,
        activeCall: false,
      }]),
      true,
      `expected Meet title with ${dash} to match`,
    );
  }
});

test("uses active Meet call controls when Chrome registry stop time is stale", async () => {
  const registry = parseWindowsRegQuery(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe
    LastUsedTimeStart    REG_QWORD    0x0000000000000064
    LastUsedTimeStop     REG_QWORD    0x00000000000000c8
`);
  assert.equal(parseActiveMicrophoneSessions(JSON.stringify(registry)).length, 0);

  const googleMeetWindows = [{
    processId: "1234",
    title: "Meet — abc-defg-hij - Google Chrome",
    activeCall: true,
    browserAppId: "chrome",
  }];
  const sessions = parseActiveMeetingSessions(JSON.stringify({
    microphone: registry,
    googleMeetWindows,
  }));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].source, "windows-ui-automation");
  assert.equal(sessions[0].confidence, "high");

  const now = { value: 0 };
  const detected = [];
  const detector = new MeetingDetector({
    now: () => now.value,
    readUsage: async () => [],
    onDetected: (session) => detected.push(session),
    onRecordingPromptChanged: () => undefined,
    onPromptCleared: () => undefined,
  });
  detector.configure({ enabled: true, watchedApps: ["chrome"] });
  await new Promise((resolve) => setImmediate(resolve));
  detector.processUsageSnapshot(sessions, {
    microphoneApps: [{
      appId: "chrome",
      appName: "Chrome",
      executable: "chrome.exe",
      lastUsedTimeStart: "100",
      lastUsedTimeStop: "200",
      usingMic: false,
    }],
    windowTitleChecks: [{
      browserAppId: "chrome",
      titleMatched: true,
      activeCallControl: true,
    }],
  });
  let poll = detector.getLogs().find((entry) => entry.poll)?.poll;
  assert.equal(detected.length, 1, "an accessibility-confirmed call needs no timed debounce");
  assert.equal(poll?.reason, "accepted");
  assert.equal(poll?.browserMicDetected, false);
  assert.equal(poll?.meetTitleMatched, true);
  assert.equal(poll?.browserCallDetected, true);
  assert.equal(poll?.browserActivityDetected, true);

  assert.equal(detected[0].appId, "chrome");
  assert.equal(poll?.reason, "accepted");
  assert.equal(poll?.detectorState, "prompted");
  detector.stop();
});

test("emits a low-confidence Record prompt for Chrome NonPackaged mic use with a Meet title", () => {
  const registry = parseWindowsRegQuery(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe
    LastUsedTimeStart    REG_QWORD    0x0000000000000064
    LastUsedTimeStop     REG_QWORD    0x0000000000000000
`);
  const sessions = parseActiveMeetingSessions(JSON.stringify({
    microphone: registry,
    googleMeetWindows: [{
      processId: "1234",
      title: "Meet - abc-defg-hij",
      activeCall: false,
      browserAppId: "chrome",
    }],
  }));
  const now = { value: 0 };
  const detected = [];
  let recordingStarted = false;
  const pollSources = {
    microphoneApps: [{
      appId: "chrome",
      appName: "Chrome",
      executable: "chrome.exe",
      lastUsedTimeStart: "100",
      lastUsedTimeStop: "0",
      usingMic: true,
    }],
    windowTitleChecks: [{ browserAppId: "chrome", titleMatched: true, activeCallControl: false }],
  };
  const detector = new MeetingDetector({
    now: () => now.value,
    readUsage: async () => ({ sessions, microphoneApps: [], windowTitleChecks: [] }),
    onDetected: (session) => detected.push(session),
    onRecordingPromptChanged: () => { recordingStarted = true; },
    onPromptCleared: () => undefined,
  });
  detector.configure({ enabled: true, watchedApps: ["chrome"] });

  detector.processUsageSnapshot(sessions, pollSources);
  assert.equal(detected.length, 0, "browser microphone use waits for one confirmation");
  now.value = 1_000;
  detector.processUsageSnapshot(sessions, pollSources);

  assert.equal(detected.length, 1);
  assert.equal(detected[0].appId, "chrome");
  assert.equal(detected[0].confidence, "low");
  assert.equal(recordingStarted, false, "detection must not start recording");
  const poll = detector.getLogs().find((entry) => entry.poll)?.poll;
  assert.equal(poll?.detectionEnabled, true);
  assert.equal(poll?.microphoneApps[0].lastUsedTimeStop, "0");
  assert.equal(poll?.windowTitleChecks[0].titleMatched, true);
  assert.equal(poll?.matchedService, "Chrome");
  assert.equal(poll?.confidence, "low");
  assert.equal(poll?.detectorState, "prompted");
});

test("emits a possible browser prompt when mic use persists without a matching title", () => {
  const sessions = parseActiveMeetingSessions(JSON.stringify({
    microphone: [{
      key: "C:#Program Files#Microsoft#Edge#Application#msedge.exe",
      start: "100",
      stop: "0",
    }],
    googleMeetWindows: [{
      processId: "1234",
      title: "Calendar - Microsoft Edge",
      activeCall: false,
      browserAppId: "edge",
    }],
  }));
  const now = { value: 0 };
  const detected = [];
  const detector = new MeetingDetector({
    now: () => now.value,
    readUsage: async () => sessions,
    onDetected: (session) => detected.push(session),
    onRecordingPromptChanged: () => undefined,
    onPromptCleared: () => undefined,
  });
  detector.configure({ enabled: true, watchedApps: ["edge"] });
  detector.processUsageSnapshot(sessions);
  now.value = 1_000;
  detector.processUsageSnapshot(sessions);

  assert.equal(detected.length, 1);
  assert.equal(detected[0].appId, "edge");
  assert.equal(detected[0].confidence, "low");
});

test("native microphone activity prompts immediately and dismissal suppresses that session", () => {
  const now = { value: 0 };
  const { detector, detected } = createDetector(now);
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(detected.length, 1);
  detector.dismissCurrentPrompt();
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(detected.length, 1);

  detector.processUsageSnapshot([]);
  now.value = 1_000;
  detector.processUsageSnapshot([{ ...zoomSession, sessionId: "zoom-session-2" }]);
  assert.equal(detected.length, 2);
});

test("confirmation elapsed time does not reset when a registry session id changes across polls", () => {
  const now = { value: 0 };
  const { detector, detected } = createDetector(now);
  const session = (sessionId) => ({
    ...zoomSession,
    sessionId,
    sessionGroupId: "zoom-registry-key",
  });
  detector.processUsageSnapshot([session("session-1")]);
  now.value = 2_000;
  detector.processUsageSnapshot([session("session-2")]);
  now.value = 4_000;
  detector.processUsageSnapshot([session("session-3")]);
  assert.equal(detected.length, 1);
});

test("browser dismissal clears when its mic session ends and does not persist", () => {
  const now = { value: 0 };
  const { detector, detected } = createDetector(now);
  const browserSession = { ...zoomSession, appId: "chrome", appName: "Chrome", confidence: "low", sessionGroupId: "google-meet-chrome" };
  detector.processUsageSnapshot([browserSession]);
  now.value = 1_000;
  detector.processUsageSnapshot([browserSession]);
  detector.dismissCurrentPrompt();
  detector.processUsageSnapshot([browserSession]);
  assert.equal(detected.length, 1);

  detector.processUsageSnapshot([]);
  now.value = 2_000;
  detector.processUsageSnapshot([browserSession]);
  now.value = 3_000;
  detector.processUsageSnapshot([browserSession]);
  assert.equal(detected.length, 2);
});

test("one-hour snooze suppresses new detection prompts until it expires", () => {
  const now = { value: 0 };
  const { detector, detected } = createDetector(now);
  const snoozedUntil = detector.snoozeForOneHour();
  detector.processUsageSnapshot([zoomSession]);
  now.value = snoozedUntil - 1;
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(detected.length, 0);

  now.value = snoozedUntil;
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(detected.length, 1);
});

test("prompts after twenty seconds of source-app inactivity and resets when activity resumes", () => {
  const now = { value: 0 };
  const { detector, detected, promptUpdates } = createDetector(now);
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(detector.confirmRecordingStarted(zoomSession.sessionId), true);

  now.value = 1_000;
  detector.processUsageSnapshot([]);
  now.value = 20_999;
  detector.processUsageSnapshot([]);
  assert.equal(promptUpdates.at(-1).kind, "recording");
  now.value = 21_000;
  detector.processUsageSnapshot([]);
  assert.equal(promptUpdates.at(-1).kind, "call-ended");

  now.value = 22_000;
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(promptUpdates.at(-1).kind, "recording");
  now.value = 23_000;
  detector.processUsageSnapshot([]);
  now.value = 43_000;
  detector.processUsageSnapshot([]);
  assert.equal(promptUpdates.at(-1).kind, "call-ended");

  detector.keepRecording();
  now.value = 100_000;
  detector.processUsageSnapshot([]);
  assert.equal(promptUpdates.at(-1).kind, "recording");
  assert.equal(detected.length, 1);
});

test("stopping a detection-started recording suppresses that source until its microphone session ends", () => {
  const now = { value: 0 };
  const { detector, detected } = createDetector(now);
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(detector.confirmRecordingStarted(zoomSession.sessionId), true);

  detector.confirmRecordingStopped();
  detector.processUsageSnapshot([zoomSession]);
  assert.equal(detected.length, 1);

  detector.processUsageSnapshot([]);
  now.value = 1_000;
  detector.processUsageSnapshot([{ ...zoomSession, sessionId: "zoom-session-2" }]);
  assert.equal(detected.length, 2);
});
