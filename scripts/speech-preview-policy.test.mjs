import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSqliteStore } from "../src/main/store.ts";
import {
  DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED,
  DEFAULT_WEB_SPEECH_PREVIEW_ENABLED,
  MAX_WEB_SPEECH_RESTARTS_PER_RECORDING,
  getWebSpeechRestartDelay,
  isWebSpeechPreviewAllowed,
} from "../src/shared/speechPreviewPolicy.ts";

test("Web Speech preview is off by default and cannot run without explicit consent", () => {
  assert.equal(DEFAULT_WEB_SPEECH_PREVIEW_ENABLED, false);
  assert.equal(DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED, false);
  assert.equal(isWebSpeechPreviewAllowed(DEFAULT_WEB_SPEECH_PREVIEW_ENABLED, true), false);
  assert.equal(isWebSpeechPreviewAllowed(true, DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED), false);
  assert.equal(isWebSpeechPreviewAllowed(true, true), true);
});

test("Web Speech restarts use increasing backoff and stop after the per-recording limit", () => {
  assert.deepEqual(
    Array.from({ length: MAX_WEB_SPEECH_RESTARTS_PER_RECORDING }, (_, index) =>
      getWebSpeechRestartDelay(index + 1)),
    [1_000, 2_000, 4_000, 8_000, 8_000],
  );
  assert.equal(getWebSpeechRestartDelay(MAX_WEB_SPEECH_RESTARTS_PER_RECORDING + 1), null);
  assert.equal(getWebSpeechRestartDelay(0), null);
});

test("migrating a v9 database keeps Web Speech preview and consent disabled", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-speech-preview-v9-"));
  const identity = { provider: "local-preview", email: "speech@example.test" };
  const store = new LocalSqliteStore(directory);
  try {
    await store.initialize();
    await store.switchAccount(identity, null);
    await store.saveWorkspace({
      authenticated: true,
      authenticationProvider: "local-preview",
      profile: {
        name: "Speech test",
        email: identity.email,
        role: "Tester",
        onboardingComplete: true,
      },
      preferences: {
        launchAtLogin: false,
        closeToTray: true,
        theme: "light",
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
        webSpeechPreviewEnabled: false,
        webSpeechPreviewConsentGranted: false,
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
    });
    store.close();

    const database = new DatabaseSync(store.databasePath);
    database.exec(`
      ALTER TABLE profile_and_settings DROP COLUMN web_speech_preview_enabled;
      ALTER TABLE profile_and_settings DROP COLUMN web_speech_preview_consent_granted;
      ALTER TABLE profile_and_settings DROP COLUMN speech_language;
      PRAGMA user_version = 9;
    `);
    database.close();

    const migratedStore = new LocalSqliteStore(directory);
    await migratedStore.initialize();
    const migrated = await migratedStore.getSnapshot();
    assert.equal(migrated.workspace?.preferences.webSpeechPreviewEnabled, false);
    assert.equal(migrated.workspace?.preferences.webSpeechPreviewConsentGranted, false);
    assert.equal(migrated.workspace?.preferences.speechLanguage, "roman-urdu-english");
    assert.equal(migrated.workspace?.profile.email, identity.email);
    migratedStore.close();
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
