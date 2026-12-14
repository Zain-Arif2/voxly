import type { AudioCaptureResult } from "../shared/contracts";

export interface AudioCaptureOwner {
  id: number;
  isDestroyed(): boolean;
}

interface AudioCaptureEntry {
  owner: AudioCaptureOwner;
  sessionStarted: boolean;
  startedAt: number;
}

const MAX_CAPTURE_AGE_MS = 4 * 60 * 60 * 1_000;

export class AudioCaptureRegistry {
  private readonly entries = new Map<string, AudioCaptureEntry>();
  private readonly now: () => number;
  private readonly maxAgeMs: number;

  constructor(now: () => number = Date.now, maxAgeMs = MAX_CAPTURE_AGE_MS) {
    this.now = now;
    this.maxAgeMs = maxAgeMs;
  }

  begin(
    sessionId: string,
    owner: AudioCaptureOwner,
    beginSession: (id: string) => void,
    cancelSession: (id: string) => void,
  ): AudioCaptureResult {
    if (!isValidSessionId(sessionId)) return { ok: false, code: "invalid_capture" };
    this.removeStale(cancelSession);

    const existing = this.entries.get(sessionId);
    if (existing && existing.owner.id !== owner.id) {
      return { ok: false, code: "capture_busy" };
    }
    if (existing?.sessionStarted) return { ok: true, reused: true };

    if (this.hasOtherOwner(sessionId)) return { ok: false, code: "capture_busy" };

    try {
      beginSession(sessionId);
      this.entries.set(sessionId, {
        owner,
        sessionStarted: true,
        startedAt: existing?.startedAt ?? this.now(),
      });
      return { ok: true, reused: Boolean(existing) };
    } catch {
      this.entries.delete(sessionId);
      cancelSession(sessionId);
      return { ok: false, code: "capture_start_failed" };
    }
  }

  reserve(
    sessionId: string,
    owner: AudioCaptureOwner,
    cancelSession: (id: string) => void,
  ): AudioCaptureResult {
    if (!isValidSessionId(sessionId)) return { ok: false, code: "invalid_capture" };
    this.removeStale(cancelSession);

    const existing = this.entries.get(sessionId);
    if (existing) {
      return existing.owner.id === owner.id
        ? { ok: true, reused: true }
        : { ok: false, code: "capture_busy" };
    }
    if (this.hasOtherOwner(sessionId)) return { ok: false, code: "capture_busy" };
    this.entries.set(sessionId, { owner, sessionStarted: false, startedAt: this.now() });
    return { ok: true, reused: false };
  }

  release(sessionId: string, ownerId?: number, cancelSession?: (id: string) => void): boolean {
    const entry = this.entries.get(sessionId);
    if (!entry || (ownerId !== undefined && entry.owner.id !== ownerId)) return false;
    this.entries.delete(sessionId);
    if (entry.sessionStarted) cancelSession?.(sessionId);
    return true;
  }

  releaseOwner(ownerId: number, cancelSession: (id: string) => void): void {
    for (const [sessionId, entry] of this.entries) {
      if (entry.owner.id === ownerId) this.release(sessionId, ownerId, cancelSession);
    }
  }

  releaseAll(cancelSession: (id: string) => void): void {
    for (const [sessionId, entry] of this.entries) {
      this.release(sessionId, entry.owner.id, cancelSession);
    }
  }

  hasActiveCapture(cancelSession: (id: string) => void): boolean {
    this.removeStale(cancelSession);
    return this.entries.size > 0;
  }

  get size(): number {
    return this.entries.size;
  }

  owns(sessionId: string, ownerId: number): boolean {
    return this.entries.get(sessionId)?.owner.id === ownerId;
  }

  hasSession(sessionId: string): boolean {
    return this.entries.has(sessionId);
  }

  private hasOtherOwner(sessionId: string): boolean {
    for (const [activeId, entry] of this.entries) {
      if (activeId !== sessionId && !entry.owner.isDestroyed()) return true;
    }
    return false;
  }

  private removeStale(cancelSession: (id: string) => void): void {
    const now = this.now();
    for (const [sessionId, entry] of this.entries) {
      if (entry.owner.isDestroyed() || now - entry.startedAt > this.maxAgeMs) {
        this.release(sessionId, entry.owner.id, cancelSession);
      }
    }
  }
}

function isValidSessionId(sessionId: string): boolean {
  return typeof sessionId === "string" && sessionId.trim().length > 0 && sessionId.length <= 200;
}
