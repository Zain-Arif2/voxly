import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSqliteStore } from "../src/main/store.ts";

test("the preload bridge and main process expose no workflow IPC channel", async () => {
  const [mainSource, preloadSource] = await Promise.all([
    readFile(new URL("../src/main/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/preload/index.ts", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(mainSource, /\bipcMain\.handle\(\s*["'][^"']*workflow[^"']*["']/i);
  assert.doesNotMatch(preloadSource, /\bipcRenderer\.(?:invoke|send|on)\(\s*["'][^"']*workflow[^"']*["']/i);
  assert.doesNotMatch(preloadSource, /\brunWorkflow\b/);
});

test("an existing SQLite workflow table and its rows survive startup untouched", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-legacy-workflows-"));
  const databasePath = join(directory, "voxly.db");
  const store = new LocalSqliteStore(directory);
  try {
    await store.initialize();
    await store.saveWorkspace({
      authenticated: false,
      authenticationProvider: null,
      profile: { name: "", email: "", role: "", onboardingComplete: false },
      preferences: {
        launchAtLogin: false,
        closeToTray: true,
        theme: "light",
        speechLanguage: "roman-urdu-english",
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

    const legacyDatabase = new DatabaseSync(databasePath);
    legacyDatabase.exec(`
      CREATE TABLE workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        trigger TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        runs INTEGER NOT NULL
      );
      INSERT INTO workflows VALUES (
        'legacy-workflow', 'Legacy row', 'Keep this row unchanged', 'manual', 1, 7
      );
      UPDATE profile_and_settings SET notch_sound_volume = 72 WHERE id = 1;
    `);
    legacyDatabase.close();

    const reopenedStore = new LocalSqliteStore(directory);
    await reopenedStore.initialize();
    const snapshot = await reopenedStore.getSnapshot();
    assert.ok(snapshot.workspace);
    assert.equal("workflows" in snapshot.workspace, false);
    await reopenedStore.saveWorkspace(snapshot.workspace);
    const volumeDatabase = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        volumeDatabase.prepare(
          "SELECT notch_sound_volume FROM profile_and_settings WHERE id = 1",
        ).get().notch_sound_volume,
        72,
      );
    } finally {
      volumeDatabase.close();
    }
    await reopenedStore.switchAccount(
      { provider: "local-preview", email: "legacy@example.test" },
      null,
    );
    reopenedStore.close();

    const reopenedDatabase = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.deepEqual(
        { ...reopenedDatabase.prepare("SELECT * FROM workflows").get() },
        {
          id: "legacy-workflow",
          name: "Legacy row",
          description: "Keep this row unchanged",
          trigger: "manual",
          enabled: 1,
          runs: 7,
        },
      );
    } finally {
      reopenedDatabase.close();
    }
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
