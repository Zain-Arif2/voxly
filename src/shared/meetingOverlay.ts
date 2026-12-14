import type {
  MeetingPrompt,
  MeetingOverlayPhase,
  MeetingOverlayState,
  MeetingPromptAction,
} from "./contracts";

export const MEETING_PROMPT_TIMEOUT_MS = 15_000;
export const MEETING_REMINDER_TIMEOUT_MS = 30_000;
export const MEETING_SUMMARY_READY_TIMEOUT_MS = 20_000;

export interface MeetingPromptWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MeetingPromptContentSize {
  width: number;
  height: number;
}

export interface MeetingPromptBounds extends MeetingPromptWorkArea {}

export function computeMeetingPromptBounds(
  kind: MeetingPrompt["kind"],
  content: MeetingPromptContentSize,
  workArea: MeetingPromptWorkArea,
): MeetingPromptBounds {
  const widthLimits = kind === "detected"
    ? { min: 340, max: 460 }
    : kind === "reminder"
      ? { min: 320, max: 540 }
      : kind === "meeting-feedback"
        ? { min: 340, max: 460 }
      : kind === "recording"
        ? { min: 180, max: 280 }
        : { min: 200, max: 360 };
  const width = Math.min(
    Math.max(1, Math.floor(workArea.width)),
    Math.max(Math.min(widthLimits.min, Math.floor(workArea.width)), Math.min(widthLimits.max, Math.ceil(content.width))),
  );
  const height = Math.min(
    Math.max(1, Math.floor(workArea.height)),
    Math.max(36, Math.ceil(content.height)),
  );
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y),
    width,
    height,
  };
}

export type MeetingPromptTimeoutAction = Extract<
  MeetingPromptAction,
  "not-now" | "call-ended-keep" | "reminder-dismiss"
>;

export function getMeetingOverlayPhase(kind: MeetingPrompt["kind"]): MeetingOverlayPhase {
  if (kind === "detected") return "meeting-detected";
  if (kind === "reminder") return "meeting-reminder";
  if (kind === "meeting-feedback") return "meeting-feedback";
  if (kind === "recording") return "recording-meeting";
  return "meeting-end";
}

export function getMeetingOverlayState(prompt: MeetingPrompt): MeetingOverlayState {
  return { phase: getMeetingOverlayPhase(prompt.kind), prompt };
}

export function shouldQueueMeetingPrompt(voicePhase: string, shortcutStartPending = false): boolean {
  return shortcutStartPending || voicePhase !== "idle";
}

export function getMeetingPromptTimeoutAction(
  kind: MeetingPrompt["kind"],
): MeetingPromptTimeoutAction | null {
  if (kind === "detected") return "not-now";
  if (kind === "call-ended") return "call-ended-keep";
  if (kind === "reminder") return "reminder-dismiss";
  return null;
}

export function getMeetingPromptTimeoutMs(kind: MeetingPrompt["kind"]): number {
  return kind === "reminder" ? MEETING_REMINDER_TIMEOUT_MS : MEETING_PROMPT_TIMEOUT_MS;
}

export interface MeetingPromptTimerScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const browserTimerScheduler: MeetingPromptTimerScheduler = {
  setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

export function scheduleMeetingPromptTimeout(
  kind: MeetingPrompt["kind"],
  onTimeout: (action: MeetingPromptTimeoutAction) => void,
  scheduler: MeetingPromptTimerScheduler = browserTimerScheduler,
): (() => void) | null {
  const action = getMeetingPromptTimeoutAction(kind);
  if (!action) return null;
  const handle = scheduler.setTimeout(() => onTimeout(action), getMeetingPromptTimeoutMs(kind));
  return () => scheduler.clearTimeout(handle);
}
