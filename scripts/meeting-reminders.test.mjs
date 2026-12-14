import assert from "node:assert/strict";
import test from "node:test";
import {
  MeetingReminderService,
  formatReminderCueLabel,
  makeMeetingReminderKey,
  sanitizeHttpsMeetingUrl,
} from "../src/main/meetingReminders.ts";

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
      this._setNow(next[1].at);
      next[1].callback();
      await settle();
    }
    this._setNow(end);
    await settle();
  }

  _setNow(value) {
    this.setNow(value);
  }
}

function createClock(start = Date.parse("2026-05-01T10:00:00.000Z")) {
  let current = start;
  const scheduler = new FakeScheduler(() => current);
  scheduler.setNow = (value) => { current = value; };
  return { now: () => current, scheduler, advance: (ms) => scheduler.advance(ms) };
}

function event(id, startsAt, overrides = {}) {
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
    ...overrides,
  };
}

function makeService(clock, fired = new Set(), recordingActive = false) {
  const shown = [];
  const cleared = [];
  const service = new MeetingReminderService({
    now: clock.now,
    scheduler: clock.scheduler,
    hasFired: async (key) => fired.has(key),
    markFired: async (key) => { fired.add(key); },
    isRecordingActive: () => recordingActive,
    onShowReminder: (prompt) => shown.push(prompt),
    onClearReminder: (id) => cleared.push(id),
  });
  return { service, shown, cleared, fired };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("meeting reminders fire at lead and start stages, with each stage persisted once", async () => {
  const clock = createClock();
  const { service, shown, fired } = makeService(clock);
  const start = clock.now() + 5 * 60_000;
  service.updateCalendarState([event("review", start)], true);
  await service.flushEvaluationForTest();
  assert.equal(shown[0].cueLabel, "Starts in 5 min");
  assert.ok(fired.has(makeMeetingReminderKey("review", start, "lead")));

  service.dismissActiveReminder();
  await clock.advance(5 * 60_000);
  await service.flushEvaluationForTest();
  assert.equal(shown.at(-1).cueLabel, "Starting now");
  assert.ok(fired.has(makeMeetingReminderKey("review", start, "start")));

  service.dismissActiveReminder();
  service.updateCalendarState([event("review", start)], true);
  await service.flushEvaluationForTest();
  assert.equal(shown.length, 2, "persisted stages are not shown a second time");
  service.dispose();

  const restarted = makeService(clock, fired);
  restarted.service.updateCalendarState([event("review", start)], true);
  await restarted.service.flushEvaluationForTest();
  assert.equal(restarted.shown.length, 0, "persisted reminder stages are not repeated after restart");
  restarted.service.dispose();
});

test("reminders skip all-day, declined, cancelled, and ended events", async () => {
  const clock = createClock();
  const { service, shown } = makeService(clock);
  const now = clock.now();
  service.updateCalendarState([
    event("all-day", now + 60_000, { isAllDay: true }),
    event("declined", now + 60_000, { selfResponseStatus: "declined" }),
    event("cancelled", now + 60_000, { status: "cancelled" }),
    event("ended", now - 60_000, { endsAt: new Date(now - 1).toISOString() }),
  ], true);
  await service.flushEvaluationForTest();
  assert.equal(shown.length, 0);
  assert.equal(service.getScheduledDelayMs(), null);
  service.dispose();
});

test("snooze schedules the same reminder again after two minutes and disabling clears timers", async () => {
  const clock = createClock();
  const { service, shown, cleared } = makeService(clock);
  const start = clock.now() + 5 * 60_000;
  service.updateCalendarState([event("snooze", start)], true);
  await service.flushEvaluationForTest();
  const originalId = shown[0].id;
  service.snoozeActiveReminder(originalId);
  await service.flushEvaluationForTest();
  assert.ok(cleared.includes(originalId));
  assert.equal(service.getScheduledDelayMs(), 2 * 60_000);
  await clock.advance(2 * 60_000);
  await service.flushEvaluationForTest();
  assert.equal(shown.length, 2);
  assert.equal(shown[1].eventId, "snooze");
  service.updateSettings({ enabled: false, leadMinutes: 5 });
  assert.equal(service.getScheduledDelayMs(), null);
  assert.equal(service.getActiveReminder(), null);
  service.dispose();
});

test("moved and deleted events clear stale prompts and late startup reminders are labeled", async () => {
  const clock = createClock();
  const { service, shown, cleared } = makeService(clock);
  const start = clock.now() + 5 * 60_000;
  service.updateCalendarState([event("move", start)], true);
  await service.flushEvaluationForTest();
  const oldPrompt = shown[0];
  const movedStart = start + 60 * 60_000;
  service.updateCalendarState([event("move", movedStart)], true);
  await service.flushEvaluationForTest();
  assert.ok(cleared.includes(oldPrompt.id));
  service.updateCalendarState([], true);
  await service.flushEvaluationForTest();
  assert.equal(service.getActiveReminder(), null);
  assert.equal(formatReminderCueLabel(clock.now(), clock.now() - 3 * 60_000, "late"), "Started 3 min ago");
  service.dispose();
});

test("reminders stay off while disconnected and only safe HTTPS meeting links are retained", async () => {
  const clock = createClock();
  const { service, shown } = makeService(clock);
  service.updateCalendarState([event("meeting", clock.now() + 5 * 60_000)], false);
  await service.flushEvaluationForTest();
  assert.equal(shown.length, 0);
  assert.equal(service.getScheduledDelayMs(), null);
  assert.equal(sanitizeHttpsMeetingUrl("https://meet.example.test/room"), "https://meet.example.test/room");
  assert.equal(sanitizeHttpsMeetingUrl("http://meet.example.test/room"), null);
  assert.equal(sanitizeHttpsMeetingUrl("https://user:pass@meet.example.test/room"), null);
  service.dispose();
});

test("meeting reminder lead time accepts only the 1, 5, and 10 minute choices", async () => {
  for (const leadMinutes of [1, 5, 10]) {
    const clock = createClock();
    const { service, shown } = makeService(clock);
    service.updateSettings({ enabled: true, leadMinutes });
    service.updateCalendarState([event("lead", clock.now() + leadMinutes * 60_000)], true);
    await service.flushEvaluationForTest();
    assert.equal(shown[0].cueLabel, `Starts in ${leadMinutes} min`);
    service.dispose();
  }
});
