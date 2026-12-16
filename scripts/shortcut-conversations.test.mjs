import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSqliteStore } from "../src/main/store.ts";

function workspace(identity) {
  return {
    authenticated: true,
    authenticationProvider: identity.provider,
    profile: {
      name: "Shortcut test user",
      email: identity.email,
      role: "Tester",
      onboardingComplete: true,
    },
    preferences: {
      launchAtLogin: false,
      closeToTray: true,
      theme: "system",
      speechLanguage: "english",
      notchEnabled: true,
      notchGlowEnabled: true,
      soundEnabled: false,
      dictationCuesEnabled: true,
      meetingCuesEnabled: true,
      popupSoundsEnabled: true,
      holdToTalkEnabled: false,
      shortcutMode: "hold",
      shortcutAccelerator: "ctrl-shift",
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
  };
}

function conversation(id) {
  const timestamp = "2026-03-01T10:00:00.000Z";
  return {
    id,
    title: "Shortcut assistant result",
    updatedAt: timestamp,
    messages: [
      { id: `${id}-user`, role: "user", content: "Mock request", createdAt: timestamp },
      { id: `${id}-assistant`, role: "assistant", content: "Mock response", createdAt: timestamp },
    ],
  };
}

function historyEntry(id) {
  return {
    id,
    mode: "assistant",
    title: "Shortcut assistant result",
    inputText: "Mock request",
    outputText: "Mock response",
    createdAt: "2026-03-01T10:00:00.000Z",
    durationSeconds: 1,
    wordCount: 2,
  };
}

test("shortcut Assistant conversation persistence is idempotent and account-isolated", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-shortcut-conversation-"));
  const store = new LocalSqliteStore(directory);
  const first = { provider: "local-preview", email: "shortcut-a@example.test" };
  const second = { provider: "local-preview", email: "shortcut-b@example.test" };
  try {
    await store.initialize();
    await store.switchAccount(first, null);
    await store.saveWorkspace(workspace(first));
    const firstKey = store.getActiveAccountKey();

    await store.appendHistory(historyEntry("shortcut-history"));
    await store.saveShortcutAssistantConversation(conversation("shortcut-result"), firstKey);
    await store.saveShortcutAssistantConversation(conversation("shortcut-result"), firstKey);
    let snapshot = await store.getSnapshot();
    assert.equal(snapshot.history.filter(({ id }) => id === "shortcut-history").length, 1);
    assert.equal(snapshot.workspace.conversations.filter(({ id }) => id === "shortcut-result").length, 1);

    await store.switchAccount(second, first);
    await store.saveWorkspace(workspace(second));
    assert.deepEqual((await store.getSnapshot()).workspace.conversations, []);
    await assert.rejects(
      store.saveShortcutAssistantConversation(conversation("stale-result"), firstKey),
      /different signed-in account/,
    );

    snapshot = await store.switchAccount(first, second);
    assert.equal(snapshot.workspace.conversations.filter(({ id }) => id === "shortcut-result").length, 1);
    assert.equal(snapshot.history.filter(({ id }) => id === "shortcut-history").length, 1);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy free-text shortcut settings migrate to the default preset", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-shortcut-migration-"));
  const store = new LocalSqliteStore(directory);
  const identity = { provider: "local-preview", email: "shortcut-migration@example.test" };
  let reopenedStore;
  try {
    await store.initialize();
    await store.switchAccount(identity, null);
    await store.saveWorkspace(workspace(identity));
    store.close();

    const database = new DatabaseSync(join(directory, "voxly.db"));
    database.prepare(
      "UPDATE profile_and_settings SET shortcut_accelerator = ? WHERE id = 1",
    ).run("Control+Alt+F9");
    database.exec("PRAGMA user_version = 18");
    database.close();

    reopenedStore = new LocalSqliteStore(directory);
    const snapshot = await reopenedStore.getSnapshot();
    assert.equal(snapshot.workspace.preferences.shortcutAccelerator, "ctrl-shift");

    const migratedDatabase = new DatabaseSync(join(directory, "voxly.db"), { readOnly: true });
    try {
      assert.equal(migratedDatabase.prepare("PRAGMA user_version").get().user_version, 20);
      assert.equal(
        migratedDatabase.prepare(
          "SELECT shortcut_accelerator FROM profile_and_settings WHERE id = 1",
        ).get().shortcut_accelerator,
        "ctrl-shift",
      );
    } finally {
      migratedDatabase.close();
    }
  } finally {
    store.close();
    reopenedStore?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
