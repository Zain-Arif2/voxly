import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computeAutoCompletedSteps,
  getGuideById,
  getGuideProgressSummary,
  getNextIncompleteGuide,
  getOverallGuidesProgress,
  GUIDES,
} from "../src/shared/guides.ts";
import { LocalSqliteStore } from "../src/main/store.ts";

test("guides catalog contains 6 authentic guides with 3-5 steps each and excludes deprecated topics", async () => {
  assert.equal(GUIDES.length, 6);
  const disallowedPattern = /\b(hindi|workflows?|diagnostics?|sound volume)\b/i;

  for (const guide of GUIDES) {
    assert.ok(guide.steps.length >= 3 && guide.steps.length <= 5, `${guide.id} has 3-5 steps`);
    assert.ok(guide.estimatedMinutes >= 1 && /^\d+\s+MIN$/.test(guide.timeLabel), `${guide.id} has time estimate`);
    assert.doesNotMatch(guide.title, disallowedPattern);
    assert.doesNotMatch(guide.summary, disallowedPattern);
    for (const step of guide.steps) {
      assert.doesNotMatch(step.title, disallowedPattern);
      assert.doesNotMatch(step.description, disallowedPattern);
      if (step.tryIt) {
        assert.doesNotMatch(step.tryIt.toastHint, disallowedPattern);
      }
    }
  }

  const expectedTitles = [
    "Find your first voice note",
    "Write emails by voice",
    "Turn a meeting into a recap",
    "Make Voxly sound like you",
    "Privacy and shortcuts",
    "Create coding prompts by voice",
  ];
  assert.deepEqual(GUIDES.map((g) => g.title), expectedTitles);

  const pageSource = await readFile(new URL("../src/renderer/src/pages/GuidesPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(pageSource, disallowedPattern);
});

test("computeAutoCompletedSteps completes matching rules once from mocked state", () => {
  const emptySignals = {
    hasHistoryEntry: false,
    hasContact: false,
    isGoogleConnected: false,
    hasMeeting: false,
    hasMeetingSummary: false,
    shareMenuUsed: false,
    displayNameChanged: false,
  };
  assert.deepEqual(computeAutoCompletedSteps(emptySignals, []), []);

  const contactOnly = computeAutoCompletedSteps({ ...emptySignals, hasContact: true }, []);
  assert.deepEqual(
    contactOnly.map((item) => `${item.guideId}:${item.stepId}`),
    [
      "write-emails-by-voice:saved-contacts",
      "make-voxly-sound-like-you:personal-contacts",
    ],
  );

  // Already completed steps are not emitted again
  const existing = contactOnly.map((item) => ({
    guideId: item.guideId,
    stepId: item.stepId,
    completedAt: "2026-01-01T00:00:00.000Z",
  }));
  assert.deepEqual(computeAutoCompletedSteps({ ...emptySignals, hasContact: true }, existing), []);

  const allCompleted = computeAutoCompletedSteps({
    hasHistoryEntry: true,
    hasContact: true,
    isGoogleConnected: true,
    hasMeeting: true,
    hasMeetingSummary: true,
    shareMenuUsed: true,
    displayNameChanged: true,
  }, []);
  assert.deepEqual(
    allCompleted.map((item) => item.stepId),
    [
      "hold-to-talk",
      "saved-contacts",
      "auto-gmail-draft",
      "start-or-detect-meeting",
      "english-summary",
      "use-share-menu",
      "display-name",
      "personal-contacts",
    ],
  );
});

test("getOverallGuidesProgress, getNextIncompleteGuide, and reset helper compute next guide cleanly", () => {
  assert.deepEqual(getOverallGuidesProgress([]), { completedGuides: 0, totalGuides: 6 });
  assert.equal(getNextIncompleteGuide([]).id, GUIDES[0].id);

  // Complete all steps of guide 1 -> next incomplete is guide 2
  const records = GUIDES[0].steps.map((step) => ({
    guideId: GUIDES[0].id,
    stepId: step.id,
    completedAt: "2026-01-01T00:00:00.000Z",
  }));
  assert.deepEqual(getOverallGuidesProgress(records), { completedGuides: 1, totalGuides: 6 });
  assert.equal(getNextIncompleteGuide(records).id, GUIDES[1].id);
  assert.equal(getGuideProgressSummary(GUIDES[0], records).isCompleted, true);

  // Complete all 5 guides -> fallback to first guide
  const allRecords = GUIDES.flatMap((guide) =>
    guide.steps.map((step) => ({
      guideId: guide.id,
      stepId: step.id,
      completedAt: "2026-01-01T00:00:00.000Z",
    })),
  );
  assert.deepEqual(getOverallGuidesProgress(allRecords), { completedGuides: 6, totalGuides: 6 });
  assert.equal(getNextIncompleteGuide(allRecords).id, GUIDES[0].id);
});

test("guide_progress storage persists, resets per guide, migrates additively from v15, and is isolated per account", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-guides-store-"));
  const dbPath = join(directory, "voxly.db");
  const accountA = { provider: "local-preview", email: "alice@example.test" };
  const accountB = { provider: "google", email: "bob@example.test" };
  let activeStore = null;

  try {
    // Initialize a v15 database (without guide_progress) containing an existing workspace row
    activeStore = new LocalSqliteStore(directory);
    await activeStore.initialize();
    await activeStore.switchAccount(accountA, null);
    await activeStore.saveWorkspace({
      authenticated: true,
      authenticationProvider: "local-preview",
      profile: { name: "Alice", email: "alice@example.test", role: "", onboardingComplete: true },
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
    activeStore.close();
    activeStore = null;

    const legacyDb = new DatabaseSync(dbPath);
    try {
      legacyDb.exec("DROP TABLE IF EXISTS guide_progress; PRAGMA user_version = 15;");
    } finally {
      legacyDb.close();
    }

    const store = new LocalSqliteStore(directory);
    activeStore = store;
    await store.initialize();
    const accountAKey = store.getActiveAccountKey();
    assert.ok(accountAKey && accountAKey.startsWith("account:"));

    // Account A starts with empty progress
    assert.deepEqual(await store.getGuideProgress(), []);
    const firstGuide = getGuideById("first-voice-note");
    assert.ok(firstGuide);

    for (const step of firstGuide.steps) {
      await store.setGuideStepCompleted(firstGuide.id, step.id, true);
    }
    const progressA = await store.getGuideProgress();
    assert.equal(progressA.length, firstGuide.steps.length);
    assert.equal(getOverallGuidesProgress(progressA).completedGuides, 1);

    // Reject unknown guide/step IDs
    await assert.rejects(
      store.setGuideStepCompleted("unknown-guide", "step-1", true),
      /guide step identifier is invalid/,
    );

    // Switching to Account B starts fresh and cannot be polluted by Account A
    await store.switchAccount(accountB, accountA);
    assert.deepEqual(await store.getGuideProgress(), []);
    await store.setGuideStepCompleted("write-emails-by-voice", "saved-contacts", true);
    assert.deepEqual(
      (await store.getGuideProgress()).map((r) => `${r.guideId}:${r.stepId}`),
      ["write-emails-by-voice:saved-contacts"],
    );

    // Account-scoped guard rejects stale Account A key while Account B is active
    await assert.rejects(
      store.resetGuideProgress("first-voice-note", accountAKey),
      /different signed-in account/,
    );

    // Resetting Account B clears Account B only; closing and reopening preserves Account A
    await store.resetGuideProgress("write-emails-by-voice");
    assert.deepEqual(await store.getGuideProgress(), []);
    store.close();
    activeStore = null;

    const reopenedStore = new LocalSqliteStore(directory);
    activeStore = reopenedStore;
    await reopenedStore.initialize();
    await reopenedStore.switchAccount(accountA, accountB);
    const restoredA = await reopenedStore.getGuideProgress();
    assert.equal(restoredA.length, firstGuide.steps.length);

    // Existing legacy workspace row stayed intact through v15 -> v16 migration
    const snapA = await reopenedStore.getSnapshot();
    assert.equal(snapA.workspace?.profile.name, "Alice");

    await reopenedStore.resetGuideProgress(firstGuide.id);
    assert.deepEqual(await reopenedStore.getGuideProgress(), []);
    reopenedStore.close();
    activeStore = null;
  } finally {
    activeStore?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
