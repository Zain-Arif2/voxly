import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CalendarSyncService } from "../src/main/calendarSync.ts";
import { LocalSqliteStore } from "../src/main/store.ts";

class FakeScheduler {
  constructor(now) {
    this.now = now;
    this.nextId = 0;
    this.tasks = new Map();
  }

  setTimeout(callback, delayMs) {
    const id = ++this.nextId;
    this.tasks.set(id, { callback, at: this.now() + delayMs });
    return id;
  }

  clearTimeout(id) {
    this.tasks.delete(id);
  }

  async advance(ms) {
    const end = this.now() + ms;
    while (true) {
      const next = [...this.tasks.entries()]
        .filter(([, task]) => task.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.tasks.delete(next[0]);
      this.setNow(next[1].at);
      next[1].callback();
      await settle();
    }
    this.setNow(end);
    await settle();
  }

  setNow(value) {
    this._now = value;
  }
}

function createClock(start = Date.parse("2026-05-01T10:00:00.000Z")) {
  let now = start;
  const scheduler = new FakeScheduler(() => now);
  scheduler.setNow = (value) => { now = value; };
  return { now: () => now, scheduler, setNow: (value) => { now = value; } };
}

function calendarEvent(id, startsAt) {
  return {
    id,
    title: `Event ${id}`,
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(startsAt + 30 * 60_000).toISOString(),
    meetLink: null,
    htmlLink: null,
    attendees: [],
    attendeeCount: 0,
    status: "confirmed",
    isAllDay: false,
    selfResponseStatus: "accepted",
  };
}

function status(connected = true, reconnectNeeded = false) {
  return {
    connected,
    reconnectNeeded,
    calendarEnabled: connected,
    gmailEnabled: false,
    gmailReadEnabled: false,
    accountEmail: "calendar@example.test",
    expiresAt: null,
  };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("calendar sync refreshes at startup and adapts to 60 seconds near a meeting", async () => {
  const clock = createClock();
  let calls = 0;
  const service = new CalendarSyncService({
    now: clock.now,
    scheduler: clock.scheduler,
    getGoogleStatus: async () => status(),
    fetchUpcomingEvents: async () => {
      calls += 1;
      return [calendarEvent("soon", clock.now() + 10 * 60_000)];
    },
    readCache: async () => ({ events: [], lastSyncedAt: null }),
    writeCache: async () => {},
    clearCache: async () => {},
    onStateChanged: () => {},
    onReconnectNeeded: () => {},
    onRepeatedFailure: () => {},
  });

  await service.start();
  assert.equal(calls, 1, "startup refreshes once");
  assert.equal(service.getScheduledDelayMs(), 60_000, "a meeting within 15 minutes selects the adaptive interval");
  service.dispose();
});

test("calendar refreshes are single-flight and focus refresh is throttled for 60 seconds", async () => {
  const clock = createClock();
  let calls = 0;
  let resolveFetch;
  const service = new CalendarSyncService({
    now: clock.now,
    scheduler: clock.scheduler,
    getGoogleStatus: async () => status(),
    fetchUpcomingEvents: () => {
      calls += 1;
      if (calls === 1) return Promise.resolve([]);
      return new Promise((resolve) => { resolveFetch = resolve; });
    },
    readCache: async () => ({ events: [], lastSyncedAt: null }),
    writeCache: async () => {},
    clearCache: async () => {},
    onStateChanged: () => {},
    onReconnectNeeded: () => {},
    onRepeatedFailure: () => {},
  });
  await service.start();
  service.onWindowFocus();
  assert.equal(calls, 1, "focus inside one minute does not refresh");
  clock.setNow(clock.now() + 60_001);
  service.onWindowFocus();
  const first = service.refreshNow("manual");
  service.refreshNow("manual");
  await settle();
  assert.equal(calls, 2, "focus and manual refresh issue only one request");
  resolveFetch([]);
  await first;
  service.dispose();
});

test("calendar retries use bounded exponential backoff and disconnected status schedules nothing", async () => {
  const clock = createClock();
  let connected = true;
  let calls = 0;
  const service = new CalendarSyncService({
    now: clock.now,
    scheduler: clock.scheduler,
    getGoogleStatus: async () => status(connected),
    fetchUpcomingEvents: async () => {
      calls += 1;
      throw Object.assign(new Error("network timeout"), { code: "no_connection" });
    },
    readCache: async () => ({ events: [], lastSyncedAt: null }),
    writeCache: async () => {},
    clearCache: async () => {},
    onStateChanged: () => {},
    onReconnectNeeded: () => {},
    onRepeatedFailure: () => {},
  });
  await service.start();
  const retryDelays = [30_000, 60_000, 120_000, 300_000];
  for (let index = 0; index < retryDelays.length; index += 1) {
    assert.equal(service.getScheduledDelayMs(), retryDelays[index]);
    await clock.scheduler.advance(retryDelays[index]);
    assert.equal(
      service.getScheduledDelayMs(),
      retryDelays[Math.min(index + 1, retryDelays.length - 1)],
      "backoff grows to and then caps at five minutes",
    );
  }
  assert.equal(calls, 5);
  service.dispose();

  connected = false;
  const disconnected = new CalendarSyncService({
    now: clock.now,
    scheduler: clock.scheduler,
    getGoogleStatus: async () => status(false),
    fetchUpcomingEvents: async () => { throw new Error("must not fetch"); },
    readCache: async () => ({ events: [], lastSyncedAt: null }),
    writeCache: async () => {},
    clearCache: async () => {},
    onStateChanged: () => {},
    onReconnectNeeded: () => {},
    onRepeatedFailure: () => {},
  });
  await disconnected.start();
  assert.equal(disconnected.getScheduledDelayMs(), null);
  assert.equal(disconnected.getState().health, "idle");
  disconnected.dispose();
});

test("invalid Google credentials stop refreshes and notify reconnect exactly once", async () => {
  const clock = createClock();
  let reconnectToasts = 0;
  let fetchCalls = 0;
  const service = new CalendarSyncService({
    now: clock.now,
    scheduler: clock.scheduler,
    getGoogleStatus: async () => status(),
    fetchUpcomingEvents: async () => {
      fetchCalls += 1;
      throw Object.assign(new Error("invalid_grant"), { code: "invalid_grant" });
    },
    readCache: async () => ({ events: [], lastSyncedAt: null }),
    writeCache: async () => {},
    clearCache: async () => {},
    onStateChanged: () => {},
    onReconnectNeeded: () => { reconnectToasts += 1; },
    onRepeatedFailure: () => {},
  });
  await service.start();
  await service.refreshNow();
  assert.equal(service.getScheduledDelayMs(), null);
  assert.equal(reconnectToasts, 1);
  assert.equal(fetchCalls, 1, "invalid credentials never trigger an automatic retry");
  service.dispose();
});

test("cached events are emitted before revalidation and removed events disappear on refresh", async () => {
  const clock = createClock();
  const cachedEvent = calendarEvent("removed-event", clock.now() + 60_000);
  const snapshots = [];
  let resolveFetch;
  let writtenEvents = null;
  let cleared = false;
  const service = new CalendarSyncService({
    now: clock.now,
    scheduler: clock.scheduler,
    getGoogleStatus: async () => status(),
    fetchUpcomingEvents: () => new Promise((resolve) => { resolveFetch = resolve; }),
    readCache: async () => ({ events: [cachedEvent], lastSyncedAt: "2026-05-01T09:00:00.000Z" }),
    writeCache: async (events) => { writtenEvents = events; },
    clearCache: async () => { cleared = true; },
    onStateChanged: (snapshot) => snapshots.push(snapshot),
    onReconnectNeeded: () => {},
    onRepeatedFailure: () => {},
  });
  const start = service.start();
  await settle();
  assert.ok(snapshots.some((snapshot) => snapshot.events[0]?.id === "removed-event"));
  resolveFetch([]);
  await start;
  assert.deepEqual(writtenEvents, [], "the API response replaces cached deleted events");
  assert.deepEqual(service.getState().events, []);
  await service.onGoogleDisconnected();
  assert.equal(cleared, true);
  service.dispose();
});

test("calendar event cache is isolated by account and cleared only for the active account", async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), "voxly-calendar-cache-"));
  const store = new LocalSqliteStore(userDataPath);
  const alice = { provider: "local-preview", email: "alice@example.test" };
  const bob = { provider: "local-preview", email: "bob@example.test" };
  try {
    await store.initialize();
    await store.switchAccount(alice, null);
    const aliceEvent = calendarEvent("alice-event", Date.now() + 60_000);
    await store.saveCalendarCache([aliceEvent], "2026-05-01T10:00:00.000Z");
    await store.switchAccount(bob, alice);
    assert.deepEqual((await store.getCalendarCache()).events, []);
    const bobEvent = calendarEvent("bob-event", Date.now() + 60_000);
    await store.saveCalendarCache([bobEvent], "2026-05-01T10:00:00.000Z");
    await store.switchAccount(alice, bob);
    assert.deepEqual((await store.getCalendarCache()).events.map((event) => event.id), ["alice-event"]);
    await store.clearCalendarCache();
    assert.deepEqual((await store.getCalendarCache()).events, []);
    await store.switchAccount(bob, alice);
    assert.deepEqual((await store.getCalendarCache()).events.map((event) => event.id), ["bob-event"]);
  } finally {
    store.close();
    await rm(userDataPath, { recursive: true, force: true });
  }
});
