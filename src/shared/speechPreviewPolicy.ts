export const DEFAULT_WEB_SPEECH_PREVIEW_ENABLED = false;
export const DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED = false;
export const MAX_WEB_SPEECH_RESTARTS_PER_RECORDING = 5;

const WEB_SPEECH_RESTART_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 8_000] as const;

export function isWebSpeechPreviewAllowed(enabled: boolean, consentGranted: boolean): boolean {
  return enabled && consentGranted;
}

export function getWebSpeechRestartDelay(restartCount: number): number | null {
  if (
    !Number.isInteger(restartCount) ||
    restartCount < 1 ||
    restartCount > MAX_WEB_SPEECH_RESTARTS_PER_RECORDING
  ) return null;
  return WEB_SPEECH_RESTART_DELAYS_MS[restartCount - 1] ?? null;
}
