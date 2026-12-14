import { randomUUID } from "node:crypto";
import type { MeetingPrompt, GoogleCalendarEvent } from "../shared/contracts.ts";
import type { TimerScheduler } from "./calendarSync.ts";

export type MeetingReminderLeadMinutes = 1 | 5 | 10;
export type MeetingReminderStage = "lead" | "start" | "late";

export const REMINDER_LATE_WINDOW_MS = 10 * 60_000;
export const REMINDER_SNOOZE_MS = 2 * 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export type MeetingReminderPromptPayload = Extract<MeetingPrompt, { kind: "reminder" }>;

export interface MeetingReminderSettings {
  enabled: boolean;
  leadMinutes: MeetingReminderLeadMinutes;
}

export interface MeetingReminderServiceOptions {
  now?: () => number;
  scheduler?: TimerScheduler;
  hasFired: (reminderKey: string) => Promise<boolean>;
  markFired: (reminderKey: string) => Promise<void>;
  isRecordingActive: () => boolean;
  onShowReminder: (prompt: MeetingReminderPromptPayload) => void;
  onClearReminder: (promptId?: string) => void;
}

interface PendingReminderCandidate {
  event: GoogleCalendarEvent;
  startMs: number;
  endMs: number;
  stage: MeetingReminderStage;
  cueLabel: string;
  key: string | null;
}

interface SnoozedReminderEntry {
  eventId: string;
  startMs: number;
  fireAtMs: number;
}

const defaultScheduler: TimerScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function makeMeetingReminderKey(
  eventId: string,
  startMs: number,
  stage: MeetingReminderStage,
): string {
  return `${eventId}::${startMs}::${stage}`;
}

export function formatReminderCueLabel(
  nowMs: number,
  startMs: number,
  stage: MeetingReminderStage,
): string {
  if (stage === "lead") {
    const minsLeft = Math.max(1, Math.ceil((startMs - nowMs) / 60_000));
    return `Starts in ${minsLeft} min`;
  }
  const elapsedMs = Math.max(0, nowMs - startMs);
  if (stage === "start" || elapsedMs < 60_000) {
    return "Starting now";
  }
  const minsAgo = Math.max(1, Math.floor(elapsedMs / 60_000));
  return `Started ${minsAgo} min ago`;
}

export function sanitizeHttpsMeetingUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function isEligibleCalendarEvent(
  event: GoogleCalendarEvent,
  nowMs: number,
): { startMs: number; endMs: number } | null {
  if (event.isAllDay === true || /^\d{4}-\d{2}-\d{2}$/.test(event.startsAt.trim())) {
    return null;
  }
  if (event.status?.toLowerCase() === "cancelled") {
    return null;
  }
  if (event.selfResponseStatus?.toLowerCase() === "declined") {
    return null;
  }
  const startMs = Date.parse(event.startsAt);
  if (!Number.isFinite(startMs)) return null;
  const parsedEndMs = event.endsAt ? Date.parse(event.endsAt) : Number.NaN;
  const endMs = Number.isFinite(parsedEndMs) ? parsedEndMs : startMs + 60 * 60_000;
  if (endMs <= nowMs) return null;
  return { startMs, endMs };
}

export class MeetingReminderService {
  private readonly now: () => number;
  private readonly scheduler: TimerScheduler;
  private readonly options: MeetingReminderServiceOptions;

  private connected = false;
  private settings: MeetingReminderSettings = { enabled: true, leadMinutes: 5 };
  private events: GoogleCalendarEvent[] = [];
  private snoozes: SnoozedReminderEntry[] = [];
  private queue: PendingReminderCandidate[] = [];
  private activePrompt: MeetingReminderPromptPayload | null = null;
  private timerHandle: unknown = null;
  private scheduledDelayMs: number | null = null;
  private evaluateChain: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(options: MeetingReminderServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.scheduler = options.scheduler ?? defaultScheduler;
  }

  getActiveReminder(): MeetingReminderPromptPayload | null {
    return this.activePrompt ? { ...this.activePrompt } : null;
  }

  getScheduledDelayMs(): number | null {
    return this.scheduledDelayMs;
  }

  updateSettings(settings: MeetingReminderSettings): void {
    this.settings = {
      enabled: settings.enabled !== false,
      leadMinutes: settings.leadMinutes === 1 || settings.leadMinutes === 10 ? settings.leadMinutes : 5,
    };
    if (!this.settings.enabled) {
      this.resetTransientState();
      return;
    }
    this.requestEvaluate();
  }

  updateCalendarState(events: GoogleCalendarEvent[], connected: boolean): void {
    this.connected = connected;
    this.events = [...events];
    if (!connected) {
      this.resetTransientState();
      return;
    }
    this.requestEvaluate();
  }

  onAccountChanged(): void {
    this.connected = false;
    this.events = [];
    this.resetTransientState();
  }

  onSystemResume(): void {
    if (!this.connected || !this.settings.enabled) return;
    this.requestEvaluate();
  }

  dismissActiveReminder(promptId?: string): void {
    if (!this.activePrompt) return;
    if (promptId && this.activePrompt.id !== promptId) return;
    const removedId = this.activePrompt.id;
    this.activePrompt = null;
    this.options.onClearReminder(removedId);
    this.presentNextFromQueueOrSchedule();
  }

  snoozeActiveReminder(promptId?: string): void {
    if (!this.activePrompt) return;
    if (promptId && this.activePrompt.id !== promptId) return;
    const current = this.activePrompt;
    const parsedStart = Date.parse(current.startsAt);
    this.activePrompt = null;
    this.options.onClearReminder(current.id);
    if (Number.isFinite(parsedStart)) {
      this.snoozes = this.snoozes.filter((entry) => entry.eventId !== current.eventId);
      this.snoozes.push({
        eventId: current.eventId,
        startMs: parsedStart,
        fireAtMs: this.now() + REMINDER_SNOOZE_MS,
      });
    }
    this.presentNextFromQueueOrSchedule();
    this.requestEvaluate();
  }

  handleRecordingActionCompleted(promptId?: string): void {
    this.dismissActiveReminder(promptId);
  }

  setRecordingActive(recordingActive: boolean, promptId?: string): void {
    if (!this.activePrompt || (promptId && this.activePrompt.id !== promptId)) return;
    this.activePrompt = { ...this.activePrompt, recordingActive };
    this.options.onShowReminder({ ...this.activePrompt });
  }

  dispose(): void {
    this.generation += 1;
    this.clearTimer();
    this.queue = [];
    this.snoozes = [];
    this.activePrompt = null;
  }

  async flushEvaluationForTest(): Promise<void> {
    await this.evaluateChain;
  }

  private resetTransientState(): void {
    this.generation += 1;
    this.clearTimer();
    this.queue = [];
    this.snoozes = [];
    if (this.activePrompt) {
      const removedId = this.activePrompt.id;
      this.activePrompt = null;
      this.options.onClearReminder(removedId);
    }
  }

  private requestEvaluate(): void {
    const gen = this.generation;
    this.evaluateChain = this.evaluateChain
      .then(() => this.evaluate(gen))
      .catch((error: unknown) => {
        console.error("Meeting reminder evaluation failed.", error);
      });
  }

  private async evaluate(gen: number): Promise<void> {
    if (gen !== this.generation) return;
    this.clearTimer();
    if (!this.connected || !this.settings.enabled) return;

    const nowMs = this.now();
    const leadMs = this.settings.leadMinutes * 60_000;
    const candidates: PendingReminderCandidate[] = [];
    const activeEventIds = new Set<string>();
    let earliestNextWakeMs: number | null = null;

    const noteWake = (timestampMs: number) => {
      if (timestampMs > nowMs && (earliestNextWakeMs === null || timestampMs < earliestNextWakeMs)) {
        earliestNextWakeMs = timestampMs;
      }
    };

    const sortedEvents = [...this.events].sort((a, b) => {
      const diff = Date.parse(a.startsAt) - Date.parse(b.startsAt);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

    for (const event of sortedEvents) {
      const bounds = isEligibleCalendarEvent(event, nowMs);
      if (!bounds) continue;
      const { startMs, endMs } = bounds;
      activeEventIds.add(`${event.id}::${startMs}`);

      const leadAtMs = startMs - leadMs;
      const dueSnoozeIndex = this.snoozes.findIndex((entry) =>
        entry.eventId === event.id && entry.startMs === startMs && entry.fireAtMs <= nowMs,
      );
      if (dueSnoozeIndex !== -1) {
        this.snoozes.splice(dueSnoozeIndex, 1);
        const stage: MeetingReminderStage = nowMs < startMs
          ? "lead"
          : nowMs - startMs < 60_000
            ? "start"
            : "late";
        candidates.push({
          event,
          startMs,
          endMs,
          stage,
          cueLabel: formatReminderCueLabel(nowMs, startMs, stage),
          key: null,
        });
      }

      for (const snooze of this.snoozes) {
        if (snooze.eventId === event.id && snooze.startMs === startMs && snooze.fireAtMs > nowMs) {
          noteWake(snooze.fireAtMs);
        }
      }

      if (nowMs < startMs) {
        noteWake(startMs);
        if (nowMs >= leadAtMs) {
          const key = makeMeetingReminderKey(event.id, startMs, "lead");
          if (
            !this.isCurrentlyQueuedOrActive(event.id, startMs, key) &&
            !(await this.options.hasFired(key))
          ) {
            if (gen !== this.generation) return;
            candidates.push({
              event,
              startMs,
              endMs,
              stage: "lead",
              cueLabel: formatReminderCueLabel(nowMs, startMs, "lead"),
              key,
            });
          }
        } else {
          noteWake(leadAtMs);
        }
      } else if (nowMs - startMs < REMINDER_LATE_WINDOW_MS) {
        const elapsedMs = nowMs - startMs;
        const stage: MeetingReminderStage = elapsedMs < 60_000 ? "start" : "late";
        const startKey = makeMeetingReminderKey(event.id, startMs, "start");
        const lateKey = makeMeetingReminderKey(event.id, startMs, "late");
        const activeKey = stage === "start" ? startKey : lateKey;
        const alreadyFired =
          (await this.options.hasFired(startKey)) ||
          (await this.options.hasFired(lateKey));
        if (gen !== this.generation) return;
        if (
          !alreadyFired &&
          !this.isCurrentlyQueuedOrActive(event.id, startMs, startKey) &&
          !this.isCurrentlyQueuedOrActive(event.id, startMs, lateKey)
        ) {
          candidates.push({
            event,
            startMs,
            endMs,
            stage,
            cueLabel: formatReminderCueLabel(nowMs, startMs, stage),
            key: activeKey,
          });
        }
      }
    }

    // Prune deleted, cancelled, moved, or ended events from pending queue/snoozes
    this.snoozes = this.snoozes.filter((entry) => activeEventIds.has(`${entry.eventId}::${entry.startMs}`));
    this.queue = this.queue.filter((item) => activeEventIds.has(`${item.event.id}::${item.startMs}`));
    if (this.activePrompt) {
      const parsedActiveStart = Date.parse(this.activePrompt.startsAt);
      if (!activeEventIds.has(`${this.activePrompt.eventId}::${parsedActiveStart}`)) {
        const staleId = this.activePrompt.id;
        this.activePrompt = null;
        this.options.onClearReminder(staleId);
      }
    }

    for (const candidate of candidates) {
      if (candidate.key) {
        await this.options.markFired(candidate.key);
        if (gen !== this.generation) return;
        if (candidate.stage === "late") {
          await this.options.markFired(makeMeetingReminderKey(candidate.event.id, candidate.startMs, "start"));
          if (gen !== this.generation) return;
        }
      }
      this.queue.push(candidate);
    }

    if (!this.activePrompt && this.queue.length > 0) {
      await this.presentNextFromQueue();
    }

    if (earliestNextWakeMs !== null && gen === this.generation && this.connected && this.settings.enabled) {
      const delayMs = Math.min(Math.max(1, earliestNextWakeMs - this.now()), MAX_TIMEOUT_MS);
      this.scheduledDelayMs = delayMs;
      this.timerHandle = this.scheduler.setTimeout(() => {
        if (gen !== this.generation) return;
        this.scheduledDelayMs = null;
        this.timerHandle = null;
        this.requestEvaluate();
      }, delayMs);
    }
  }

  private isCurrentlyQueuedOrActive(eventId: string, startMs: number, key: string): boolean {
    if (
      this.activePrompt &&
      this.activePrompt.eventId === eventId &&
      Date.parse(this.activePrompt.startsAt) === startMs &&
      (this.activePrompt.stage === "lead"
        ? key.endsWith("::lead")
        : key.endsWith("::start") || key.endsWith("::late"))
    ) {
      return true;
    }
    return this.queue.some((item) => item.key === key);
  }

  private async presentNextFromQueue(): Promise<void> {
    if (!this.connected || !this.settings.enabled || this.activePrompt) return;
    const next = this.queue.shift();
    if (!next) return;
    const nowMs = this.now();
    if (next.endMs <= nowMs) {
      await this.presentNextFromQueue();
      return;
    }
    const prompt: MeetingReminderPromptPayload = {
      id: `reminder-${randomUUID()}`,
      kind: "reminder",
      eventId: next.event.id,
      title: next.event.title,
      startsAt: next.event.startsAt,
      endsAt: next.event.endsAt,
      stage: next.stage,
      leadMinutes: this.settings.leadMinutes,
      meetLink: sanitizeHttpsMeetingUrl(next.event.meetLink),
      htmlLink: sanitizeHttpsMeetingUrl(next.event.htmlLink),
      attendeeCount: next.event.attendeeCount ?? next.event.attendees.length,
      recordingActive: this.options.isRecordingActive(),
      cueLabel: formatReminderCueLabel(nowMs, next.startMs, next.stage),
    };
    this.activePrompt = prompt;
    this.options.onShowReminder({ ...prompt });
  }

  private presentNextFromQueueOrSchedule(): void {
    if (this.queue.length > 0 && !this.activePrompt && this.connected && this.settings.enabled) {
      void this.presentNextFromQueue();
    }
  }

  private clearTimer(): void {
    if (this.timerHandle !== null) {
      this.scheduler.clearTimeout(this.timerHandle);
      this.timerHandle = null;
    }
    this.scheduledDelayMs = null;
  }
}

