import type { ShortcutAutoInsertResult } from "./contracts";

export type ShortcutInsertDecision = "insert" | "skip";

export function decideShortcutAutoInsert(
  enabled: boolean,
  text: string,
): ShortcutInsertDecision {
  return enabled && Boolean(text.trim()) ? "insert" : "skip";
}

export class OncePerSessionOperation<T> {
  private readonly operations = new Map<string, Promise<T>>();

  run(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.operations.get(sessionId);
    if (existing) return existing;
    const pending = Promise.resolve().then(operation);
    this.operations.set(sessionId, pending);
    while (this.operations.size > 512) {
      const oldest = this.operations.keys().next().value;
      if (typeof oldest !== "string") break;
      this.operations.delete(oldest);
    }
    return pending;
  }
}

export function skippedShortcutInsert(message: string): ShortcutAutoInsertResult {
  return { status: "skipped", foregroundApp: null, message };
}
