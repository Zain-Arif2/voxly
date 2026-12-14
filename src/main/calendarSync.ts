import type {
  CalendarStateSnapshot,
  GoogleCalendarEvent,
  GoogleIntegrationStatus,
} from "../shared/contracts.ts";
import { GoogleApiError } from "./googleParsers.ts";

export const CALENDAR_NORMAL_INTERVAL_MS = 5 * 60_000;
export const CALENDAR_ADAPTIVE_INTERVAL_MS = 60_000;
export const CALENDAR_ADAPTIVE_LOOKAHEAD_MS = 15 * 60_000;
export const CALENDAR_FOCUS_COOLDOWN_MS = 60_000;
export const CALENDAR_BACKOFF_DELAYS_MS = [30_000, 60_000, 120_000, 300_000] as const;

export interface TimerScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type CalendarRefreshReason = "startup" | "connect" | "interval" | "focus" | "resume" | "online" | "manual";

export interface CalendarSyncOptions {
  now?: () => number;
  scheduler?: TimerScheduler;
  getAccountKey?: () => string | null;
  getGoogleStatus: () => Promise<GoogleIntegrationStatus>;
  fetchUpcomingEvents: () => Promise<GoogleCalendarEvent[]>;
  readCache: (accountKey?: string | null) => Promise<{ events: GoogleCalendarEvent[]; lastSyncedAt: string | null }>;
  writeCache: (events: GoogleCalendarEvent[], lastSyncedAt: string | null, accountKey?: string | null) => Promise<void>;
  clearCache: (accountKey?: string | null) => Promise<void>;
  onStateChanged: (snapshot: CalendarStateSnapshot) => void;
  onReconnectNeeded: (message: string) => void;
  onRepeatedFailure: (message: string) => void;
}

const defaultScheduler: TimerScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function hasNearOrActiveCalendarEvent(
  events: readonly GoogleCalendarEvent[],
  nowMs: number,
): boolean {
  for (const event of events) {
    if (isSkippedCalendarEvent(event)) continue;
    const startMs = Date.parse(event.startsAt);
    if (!Number.isFinite(startMs)) continue;
    const parsedEndMs = event.endsAt ? Date.parse(event.endsAt) : Number.NaN;
    const endMs = Number.isFinite(parsedEndMs) ? parsedEndMs : startMs + 60 * 60_000;
    if (nowMs < endMs && startMs <= nowMs + CALENDAR_ADAPTIVE_LOOKAHEAD_MS) {
      return true;
    }
  }
  return false;
}

export function getCalendarRefreshIntervalMs(
  events: readonly GoogleCalendarEvent[],
  nowMs: number,
): number {
  return hasNearOrActiveCalendarEvent(events, nowMs)
    ? CALENDAR_ADAPTIVE_INTERVAL_MS
    : CALENDAR_NORMAL_INTERVAL_MS;
}

function isSkippedCalendarEvent(event: GoogleCalendarEvent): boolean {
  if (event.isAllDay === true || /^\d{4}-\d{2}-\d{2}$/.test(event.startsAt.trim())) {
    return true;
  }
  if (event.status?.toLowerCase() === "cancelled") {
    return true;
  }
  if (event.selfResponseStatus?.toLowerCase() === "declined") {
    return true;
  }
  return false;
}

function isReconnectError(error: unknown): boolean {
  if (error instanceof GoogleApiError && error.code === "google_reconnect") return true;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "google_reconnect" || code === "invalid_grant") return true;
  const message = error instanceof Error ? error.message : "";
  return /\b(?:401|invalid_grant)\b|authorization expired|reconnect google/i.test(message);
}

function isOfflineError(error: unknown): boolean {
  if (error instanceof GoogleApiError && error.code === "no_connection") return true;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "no_connection" || code === "ENOTFOUND" || code === "ECONNREFUSED" || code === "ETIMEDOUT") {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /\b(no connection|network|failed to fetch|offline|timeout|timed out)\b/i.test(message);
}

function sanitizeSyncErrorMessage(error: unknown, offline: boolean): string {
  if (offline) return "Offline. Showing cached events.";
  if (error instanceof GoogleApiError) {
    if (error.code === "google_rate_limited") return "Calendar rate limited. Retrying shortly.";
    if (error.code === "gmail_api_disabled" || error.code === "google_forbidden") {
      return "Calendar access denied. Check Google permissions.";
    }
  }
  return "Could not refresh Google Calendar. Retrying automatically.";
}

export class CalendarSyncService {
  private readonly now: () => number;
  private readonly scheduler: TimerScheduler;
  private readonly options: CalendarSyncOptions;

  private state: CalendarStateSnapshot = {
    events: [],
    lastSyncedAt: null,
    syncing: false,
    health: "idle",
    errorMessage: null,
  };

  private started = false;
  private active = false;
  private generation = 0;
  private timerHandle: unknown = null;
  private scheduledDelayMs: number | null = null;
  private inFlight: Promise<GoogleCalendarEvent[]> | null = null;
  private lastAttemptAtMs = 0;
  private lastSuccessAtMs = 0;
  private consecutiveFailures = 0;
  private reconnectNotified = false;
  private repeatedFailureNotified = false;

  constructor(options: CalendarSyncOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.scheduler = options.scheduler ?? defaultScheduler;
  }

  getState(): CalendarStateSnapshot {
    return {
      ...this.state,
      events: [...this.state.events],
    };
  }

  getScheduledDelayMs(): number | null {
    return this.scheduledDelayMs;
  }

  async start(): Promise<void> {
    this.started = true;
    const gen = ++this.generation;
    const accountKey = this.options.getAccountKey?.();
    this.clearTimer();
    this.inFlight = null;

    const cached = await this.options.readCache(accountKey).catch(() => ({ events: [], lastSyncedAt: null }));
    if (gen !== this.generation) return;

    const status = await this.options.getGoogleStatus().catch(() => null);
    if (gen !== this.generation) return;

    if (!status || !status.connected || !status.calendarEnabled || status.reconnectNeeded) {
      this.active = false;
      this.state = {
        events: status?.reconnectNeeded ? cached.events : [],
        lastSyncedAt: status?.reconnectNeeded ? cached.lastSyncedAt : null,
        syncing: false,
        health: status?.reconnectNeeded ? "reconnect_needed" : "idle",
        errorMessage: status?.reconnectNeeded
          ? "Google access expired. Reconnect Google in Settings."
          : null,
      };
      this.lastSuccessAtMs = status?.reconnectNeeded && cached.lastSyncedAt
        ? Date.parse(cached.lastSyncedAt) || 0
        : 0;
      this.emit();
      if (status?.reconnectNeeded) this.notifyReconnectOnce();
      return;
    }

    this.active = true;
    this.reconnectNotified = false;
    this.consecutiveFailures = 0;
    this.repeatedFailureNotified = false;

    if (cached.events.length > 0 || cached.lastSyncedAt) {
      this.state = {
        events: cached.events,
        lastSyncedAt: cached.lastSyncedAt,
        syncing: false,
        health: "ready",
        errorMessage: null,
      };
      this.lastSuccessAtMs = cached.lastSyncedAt ? Date.parse(cached.lastSyncedAt) || 0 : 0;
      this.emit();
    }

    await this.refreshNow("startup");
  }

  async onGoogleConnected(): Promise<void> {
    this.reconnectNotified = false;
    this.consecutiveFailures = 0;
    this.repeatedFailureNotified = false;
    this.active = true;
    this.started = true;
    if (this.state.health === "reconnect_needed") {
      this.state = {
        ...this.state,
        health: "idle",
        errorMessage: null,
      };
      this.emit();
    }
    await this.refreshNow("connect");
  }

  async onGoogleDisconnected(): Promise<void> {
    const accountKey = this.options.getAccountKey?.();
    this.generation += 1;
    this.clearTimer();
    this.inFlight = null;
    this.active = false;
    this.lastAttemptAtMs = 0;
    this.lastSuccessAtMs = 0;
    this.consecutiveFailures = 0;
    this.reconnectNotified = false;
    this.repeatedFailureNotified = false;
    this.state = {
      events: [],
      lastSyncedAt: null,
      syncing: false,
      health: "idle",
      errorMessage: null,
    };
    await this.options.clearCache(accountKey).catch(() => undefined);
    this.emit();
  }

  async onAccountChanged(): Promise<void> {
    this.generation += 1;
    this.clearTimer();
    this.inFlight = null;
    this.active = false;
    this.lastAttemptAtMs = 0;
    this.lastSuccessAtMs = 0;
    this.consecutiveFailures = 0;
    this.reconnectNotified = false;
    this.repeatedFailureNotified = false;
    this.state = {
      events: [],
      lastSyncedAt: null,
      syncing: false,
      health: "idle",
      errorMessage: null,
    };
    this.emit();
    if (this.started) {
      await this.start();
    }
  }

  onWindowFocus(): void {
    if (!this.started || !this.active) return;
    if (!this.isStaleForFocusOrResume()) return;
    void this.refreshNow("focus");
  }

  onSystemResume(): void {
    if (!this.started || !this.active) return;
    if (!this.isStaleForFocusOrResume()) return;
    void this.refreshNow("resume");
  }

  onNetworkOnline(): void {
    if (!this.started || !this.active) return;
    if (this.state.health !== "offline" && this.consecutiveFailures === 0) return;
    void this.refreshNow("online");
  }

  async refreshNow(_reason: CalendarRefreshReason = "manual"): Promise<GoogleCalendarEvent[]> {
    if (this.state.health === "reconnect_needed") return this.state.events;
    if (this.inFlight) {
      return this.inFlight;
    }
    const gen = this.generation;
    const promise = this.performRefresh(gen).finally(() => {
      if (this.inFlight === promise) {
        this.inFlight = null;
      }
    });
    this.inFlight = promise;
    return promise;
  }

  dispose(): void {
    this.generation += 1;
    this.clearTimer();
    this.inFlight = null;
    this.active = false;
    this.started = false;
  }

  private isStaleForFocusOrResume(): boolean {
    const nowMs = this.now();
    if (this.lastAttemptAtMs > 0 && nowMs - this.lastAttemptAtMs < CALENDAR_FOCUS_COOLDOWN_MS) {
      return false;
    }
    if (this.lastSuccessAtMs > 0 && nowMs - this.lastSuccessAtMs < CALENDAR_FOCUS_COOLDOWN_MS) {
      return false;
    }
    return true;
  }

  private async performRefresh(gen: number): Promise<GoogleCalendarEvent[]> {
    const accountKey = this.options.getAccountKey?.();
    const status = await this.options.getGoogleStatus().catch(() => null);
    if (gen !== this.generation) return this.state.events;

    if (!status || !status.connected || !status.calendarEnabled || status.reconnectNeeded) {
      this.clearTimer();
      this.active = false;
      if (status?.reconnectNeeded) {
        this.state = {
          ...this.state,
          syncing: false,
          health: "reconnect_needed",
          errorMessage: "Google access expired. Reconnect Google in Settings.",
        };
        this.emit();
        this.notifyReconnectOnce();
        this.notifyReconnectOnce();
      } else {
        this.state = {
          events: [],
          lastSyncedAt: null,
          syncing: false,
          health: "idle",
          errorMessage: null,
        };
        this.emit();
      }
      return this.state.events;
    }

    this.active = true;
    this.lastAttemptAtMs = this.now();
    this.state = {
      ...this.state,
      syncing: true,
    };
    this.emit();

    try {
      const events = await this.options.fetchUpcomingEvents();
      if (gen !== this.generation) return this.state.events;

      const syncedMs = this.now();
      const lastSyncedAt = new Date(syncedMs).toISOString();
      this.lastSuccessAtMs = syncedMs;
      this.consecutiveFailures = 0;
      this.repeatedFailureNotified = false;
      this.reconnectNotified = false;
      this.state = {
        events,
        lastSyncedAt,
        syncing: false,
        health: "ready",
        errorMessage: null,
      };
      await this.options.writeCache(events, lastSyncedAt, accountKey);
      if (gen !== this.generation) return this.state.events;
      this.emit();
      this.scheduleNext(getCalendarRefreshIntervalMs(events, syncedMs), gen);
      return events;
    } catch (error) {
      if (gen !== this.generation) return this.state.events;

      const latestStatus = await this.options.getGoogleStatus().catch(() => null);
      if (gen !== this.generation) return this.state.events;

      if (isReconnectError(error) || latestStatus?.reconnectNeeded) {
        this.clearTimer();
        this.active = false;
        this.state = {
          ...this.state,
          syncing: false,
          health: "reconnect_needed",
          errorMessage: "Google access expired. Reconnect Google in Settings.",
        };
        this.emit();
        this.notifyReconnectOnce();
        return this.state.events;
      }

      this.consecutiveFailures += 1;
      const offline = isOfflineError(error);
      const message = sanitizeSyncErrorMessage(error, offline);
      this.state = {
        ...this.state,
        syncing: false,
        health: offline ? "offline" : "error",
        errorMessage: message,
      };
      this.emit();

      if (this.consecutiveFailures >= 2 && !this.repeatedFailureNotified) {
        this.repeatedFailureNotified = true;
        this.options.onRepeatedFailure(message);
      }

      const backoffIndex = Math.min(
        this.consecutiveFailures - 1,
        CALENDAR_BACKOFF_DELAYS_MS.length - 1,
      );
      this.scheduleNext(CALENDAR_BACKOFF_DELAYS_MS[backoffIndex], gen);
      return this.state.events;
    }
  }

  private notifyReconnectOnce(): void {
    if (this.reconnectNotified) return;
    this.reconnectNotified = true;
    this.options.onReconnectNeeded("Google access expired. Reconnect Google in Settings.");
  }

  private scheduleNext(delayMs: number, gen: number): void {
    if (gen !== this.generation || !this.active) return;
    this.clearTimer();
    this.scheduledDelayMs = delayMs;
    this.timerHandle = this.scheduler.setTimeout(() => {
      if (gen !== this.generation || !this.active) return;
      this.scheduledDelayMs = null;
      this.timerHandle = null;
      void this.refreshNow("interval");
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timerHandle !== null) {
      this.scheduler.clearTimeout(this.timerHandle);
      this.timerHandle = null;
    }
    this.scheduledDelayMs = null;
  }

  private emit(): void {
    this.options.onStateChanged(this.getState());
  }
}

