import type { AudioCaptureErrorCode } from "./contracts";

export function getAudioCaptureErrorMessage(code: AudioCaptureErrorCode): string {
  switch (code) {
    case "capture_busy":
      return "Recording is already in use. Try again in a moment.";
    case "consent_required":
      return "Approve the meeting recording notice before recording.";
    case "invalid_capture":
    case "capture_start_failed":
      return "Could not start recording. Please try again.";
  }
}

export function getFriendlyAudioError(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    if (
      code === "capture_busy" ||
      code === "consent_required" ||
      code === "invalid_capture" ||
      code === "capture_start_failed"
    ) {
      return getAudioCaptureErrorMessage(code);
    }
  }
  if (error instanceof Error && !/Error invoking remote method/i.test(error.message)) {
    return error.message;
  }
  return "Could not start or finish the recording. Please try again.";
}
