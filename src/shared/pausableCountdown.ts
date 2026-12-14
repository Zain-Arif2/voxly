export class PausableCountdown {
  private durationMs: number;
  private remainingMs: number;
  private startedAt: number | null = null;

  constructor(durationMs = 10_000) {
    this.durationMs = durationMs;
    this.remainingMs = durationMs;
  }

  reset(durationMs = this.durationMs): void {
    this.durationMs = durationMs;
    this.remainingMs = this.durationMs;
    this.startedAt = null;
  }

  start(now = Date.now()): void {
    if (this.startedAt === null && this.remainingMs > 0) {
      this.startedAt = now;
    }
  }

  pause(now = Date.now()): number {
    if (this.startedAt !== null) {
      this.remainingMs = this.remaining(now);
      this.startedAt = null;
    }
    return this.remainingMs;
  }

  remaining(now = Date.now()): number {
    if (this.startedAt === null) return this.remainingMs;
    return Math.max(0, this.remainingMs - (now - this.startedAt));
  }
}
