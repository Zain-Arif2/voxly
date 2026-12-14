import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSqliteStore } from "../src/main/store.ts";

function workspace(identity, consent = false, dismissed = false) {
  return {
    authenticated: true,
    authenticationProvider: identity.provider,
    profile: {
      name: "Meeting test user",
      email: identity.email,
      role: "Tester",
      onboardingComplete: true,
    },
    preferences: {
      launchAtLogin: false,
      closeToTray: true,
      theme: "light",
      speechLanguage: "english",
      notchEnabled: true,
      notchGlowEnabled: true,
      soundEnabled: false,
      dictationCuesEnabled: true,
      meetingCuesEnabled: true,
      popupSoundsEnabled: true,
      holdToTalkEnabled: false,
      shortcutMode: "hold",
      shortcutAccelerator: "Control+Shift",
      meetingDetectionEnabled: false,
      meetingDetectionWatchedApps: ["zoom"],
      meetingRecordingConsentGranted: consent,
      calendarConnectBannerDismissed: dismissed,
      microphonePermission: false,
      notifications: true,
      customInstructions: "",
      writingStyles: [],
      snippets: [],
      dictionary: [],
      integrations: { googleCalendar: false, slack: false, gmail: false },
    },
    meetings: [],
    conversations: [],
  };
}

function processingMeeting(id = "meeting-processing") {
  return {
    id,
    title: "Meeting recording",
    startsAt: "2026-01-10T10:00:00.000Z",
    durationMinutes: 2,
    attendees: [],
    platform: "In person",
    sourceApp: "Voxly",
    status: "processing",
    summaryStatus: "processing",
    notes: "Keep my private notes.",
    isRecording: false,
  };
}

test("meeting consent and calendar-banner dismissal stay scoped to each account", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-meeting-account-settings-"));
  const store = new LocalSqliteStore(directory);
  const first = { provider: "local-preview", email: "meeting-a@example.test" };
  const second = { provider: "local-preview", email: "meeting-b@example.test" };
  try {
    await store.initialize();
    await store.switchAccount(first, null);
    await store.saveWorkspace(workspace(first, true, true));
    const firstKey = store.getActiveAccountKey();

    await store.switchAccount(second, first);
    await store.saveWorkspace(workspace(second));
    assert.equal(store.getActiveAccountKey() === firstKey, false);
    assert.equal((await store.getSnapshot()).workspace.preferences.meetingRecordingConsentGranted, false);
    assert.equal((await store.getSnapshot()).workspace.preferences.calendarConnectBannerDismissed, false);

    const firstSnapshot = await store.switchAccount(first, second);
    assert.equal(firstSnapshot.workspace.preferences.meetingRecordingConsentGranted, true);
    assert.equal(firstSnapshot.workspace.preferences.calendarConnectBannerDismissed, true);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("processing meetings persist transcript and notes, then recover to a retry state after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-meeting-recovery-"));
  const store = new LocalSqliteStore(directory);
  const identity = { provider: "local-preview", email: "recovery@example.test" };
  let accountKey;
  let reopenedStore;
  try {
    await store.initialize();
    await store.switchAccount(identity, null);
    await store.saveWorkspace(workspace(identity, true));
    accountKey = store.getActiveAccountKey();
    await store.saveMeetingProcessing(processingMeeting(), accountKey);
    await store.saveMeetingTranscript(
      "meeting-processing",
      "The team discussed the release plan and agreed to keep the additive migration.",
      accountKey,
    );
    const processingSnapshot = await store.getSnapshot();
    assert.equal(processingSnapshot.workspace.meetings[0].status, "processing");
    assert.equal(processingSnapshot.workspace.meetings[0].sourceApp, "Voxly");
    assert.equal(processingSnapshot.workspace.meetings[0].notes, "Keep my private notes.");

    store.close();
    const legacyDatabase = new DatabaseSync(join(directory, "voxly.db"));
    legacyDatabase.exec("PRAGMA user_version = 11");
    legacyDatabase.close();

    reopenedStore = new LocalSqliteStore(directory);
    await reopenedStore.initialize();
    const recovered = (await reopenedStore.getSnapshot()).workspace.meetings[0];
    assert.equal(recovered.status, "failed");
    assert.equal(recovered.summaryStatus, "failed");
    assert.equal(recovered.transcript, "The team discussed the release plan and agreed to keep the additive migration.");
    assert.equal(recovered.notes, "Keep my private notes.");

    const database = new DatabaseSync(join(directory, "voxly.db"), { readOnly: true });
    try {
      const schema = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'meetings'").get().sql;
      assert.match(schema, /status IN \('upcoming', 'live', 'completed'\)/);
      assert.equal(database.prepare("PRAGMA user_version").get().user_version, 18);
    } finally {
      database.close();
    }
    reopenedStore.close();
  } finally {
    store.close();
    reopenedStore?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
