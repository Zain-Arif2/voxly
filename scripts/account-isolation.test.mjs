import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSqliteStore } from "../src/main/store.ts";

function workspaceFor(identity, text) {
  return {
    authenticated: true,
    authenticationProvider: identity.provider,
    profile: {
      name: `${identity.provider} user`,
      email: identity.email,
      role: "Tester",
      onboardingComplete: true,
    },
    preferences: {
      launchAtLogin: false,
      closeToTray: true,
      theme: "system",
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
    conversations: [{
      id: `conversation-${identity.provider}`,
      title: text,
      updatedAt: "2026-01-01T00:00:00.000Z",
      messages: [{
        id: `message-${identity.provider}`,
        role: "user",
        content: text,
        createdAt: "2026-01-01T00:00:00.000Z",
      }],
    }],
  };
}

function historyFor(id, text) {
  return {
    id,
    mode: "dictation",
    title: id,
    inputText: text,
    outputText: text,
    createdAt: "2026-01-01T00:00:00.000Z",
    durationSeconds: 1,
    wordCount: 1,
  };
}

test("switching accounts restores only that account's workspace and history", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-account-isolation-"));
  const store = new LocalSqliteStore(directory);
  const accountA = { provider: "local-preview", email: "a@example.test" };
  const accountB = { provider: "google", email: "a@example.test" };
  try {
    await store.initialize();
    await store.switchAccount(null, null);

    let snapshot = await store.switchAccount(accountA, null);
    assert.deepEqual(snapshot.history, []);
    assert.equal(snapshot.workspace, null);
    await store.saveWorkspace(workspaceFor(accountA, "private conversation A"));
    assert.equal(store.getActiveProfileName(), "local-preview user");
    await store.appendHistory(historyFor("history-a", "private transcript A"));
    const accountAKey = store.getActiveAccountKey();

    snapshot = await store.switchAccount(accountB, accountA);
    assert.equal(snapshot.workspace, null);
    assert.deepEqual(snapshot.history, []);
    await store.saveWorkspace(workspaceFor(accountB, "private conversation B"));
    assert.equal(store.getActiveProfileName(), "google user");
    await store.appendHistory(historyFor("history-b", "private transcript B"));
    const accountBKey = store.getActiveAccountKey();

    await assert.rejects(
      store.saveWorkspace(workspaceFor(accountA, "stale conversation")),
      /different signed-in account/,
    );
    await assert.rejects(
      store.appendHistory(historyFor("stale-history", "stale transcript"), accountAKey),
      /different signed-in account/,
    );
    await assert.rejects(
      store.appendHistoryForAccount(historyFor("stale-identity-history", "stale identity transcript"), accountA),
      /different signed-in account/,
    );
    snapshot = await store.getSnapshot();
    assert.equal(snapshot.workspace?.conversations[0]?.messages[0]?.content, "private conversation B");
    assert.deepEqual(snapshot.history.map((entry) => entry.inputText), ["private transcript B"]);

    snapshot = await store.switchAccount(accountA, accountB);
    assert.equal(store.getActiveProfileName(), "local-preview user");
    assert.equal(snapshot.workspace?.conversations[0]?.messages[0]?.content, "private conversation A");
    assert.deepEqual(snapshot.history.map((entry) => entry.inputText), ["private transcript A"]);

    snapshot = await store.switchAccount(accountB, accountA);
    assert.equal(store.getActiveProfileName(), "google user");
    assert.equal(snapshot.workspace?.conversations[0]?.messages[0]?.content, "private conversation B");
    assert.deepEqual(snapshot.history.map((entry) => entry.inputText), ["private transcript B"]);
    assert.notEqual(accountAKey, accountBKey);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy unscoped workspace data is quarantined instead of shown to the first account", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-legacy-account-isolation-"));
  const store = new LocalSqliteStore(directory);
  const nextAccount = { provider: "local-preview", email: "new@example.test" };
  try {
    await store.initialize();
    const legacy = workspaceFor(
      { provider: "local-preview", email: "legacy@example.test" },
      "unassigned legacy conversation",
    );
    legacy.authenticated = false;
    legacy.authenticationProvider = null;
    await store.saveWorkspace(legacy);

    const snapshot = await store.switchAccount(nextAccount, null);
    assert.equal(snapshot.workspace, null);
    assert.deepEqual(snapshot.history, []);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
