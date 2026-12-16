import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSqliteStore } from "../src/main/store.ts";

const assistantKinds = [
  "greeting",
  "email_draft",
  "short_message",
  "document",
  "rewrite",
  "summary",
  "code_prompt",
  "capabilities",
  "question",
];
const historyModes = ["dictation", "assistant", "prompt", "meeting"];

function historyEntry(id, mode, resultKind) {
  return {
    id,
    mode,
    ...(resultKind ? { resultKind } : {}),
    title: id,
    inputText: `input ${id}`,
    outputText: `output ${id}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    durationSeconds: 1,
    wordCount: 2,
  };
}

test("stores every supported history mode and assistant result kind", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-history-kinds-"));
  const store = new LocalSqliteStore(directory);
  const identity = { provider: "local-preview", email: "history@example.test" };
  try {
    await store.initialize();
    await store.switchAccount(identity, null);
    for (const mode of historyModes) {
      await store.appendHistory(historyEntry(`${mode}-plain`, mode), store.getActiveAccountKey());
      for (const resultKind of assistantKinds) {
        await store.appendHistory(
          historyEntry(`${mode}-${resultKind}`, mode, resultKind),
          store.getActiveAccountKey(),
        );
      }
    }

    const entries = (await store.getSnapshot()).history;
    assert.equal(entries.length, historyModes.length * (assistantKinds.length + 1));
    for (const mode of historyModes) {
      for (const resultKind of assistantKinds) {
        assert.ok(entries.some((entry) => entry.mode === mode && entry.resultKind === resultKind));
      }
      assert.ok(entries.some((entry) => entry.mode === mode && entry.resultKind === undefined));
    }
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("migrates schema v8 history rows additively without losing data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-history-v8-"));
  const store = new LocalSqliteStore(directory);
  const identity = { provider: "local-preview", email: "history@example.test" };
  try {
    await store.initialize();
    await store.switchAccount(identity, null);
    await store.appendHistory(
      historyEntry("existing-v8-row", "assistant", "rewrite"),
      store.getActiveAccountKey(),
    );
    store.close();

    const database = new DatabaseSync(store.databasePath);
    database.exec("ALTER TABLE history_entries DROP COLUMN result_kind; PRAGMA user_version = 8;");
    database.close();

    const migratedStore = new LocalSqliteStore(directory);
    await migratedStore.initialize();
    const migratedHistory = (await migratedStore.getSnapshot()).history;
    assert.equal(migratedHistory.length, 1);
    assert.equal(migratedHistory[0].id, "existing-v8-row");
    assert.equal(migratedHistory[0].mode, "assistant");
    assert.equal(migratedHistory[0].inputText, "input existing-v8-row");
    assert.equal(migratedHistory[0].resultKind, undefined);
    migratedStore.close();
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
