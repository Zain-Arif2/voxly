const IPC_PREFIX_PATTERN = /^Error invoking remote method ['"][^'"]+['"]:\s*/i;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const STACK_LINE_PATTERN = /\r?\n\s*at\s+.*/s;

/**
 * Strips raw Electron IPC wrappers, stack traces, and email addresses from toast copy.
 */
export function sanitizeToastMessage(raw: string, fallback = "Something went wrong. Please try again."): string {
  const cleaned = raw
    .replace(IPC_PREFIX_PATTERN, "")
    .replace(STACK_LINE_PATTERN, "")
    .replace(EMAIL_PATTERN, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 140 ? `${cleaned.slice(0, 137)}…` : cleaned;
}

/**
 * Maps typed error codes and main/IPC errors to short, friendly toast messages.
 */
export function mapErrorToToastMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "";
  const rawMessage = error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "";
  const combined = `${code} ${rawMessage}`.trim();

  if (!combined) return fallback;

  if (/capture_busy|already in use|another recording is active/i.test(combined)) {
    return "Recording is already in use.";
  }
  if (/gmail_api_disabled|accessnotconfigured|service_disabled/i.test(combined)) {
    return "Gmail API is not enabled for this Google Cloud project";
  }
  if (/gmail_insufficient_permissions|insufficientpermissions/i.test(combined)) {
    return "Reconnect Google and allow Gmail access";
  }
  if (/gmail_not_found|gmail endpoint not found/i.test(combined)) {
    return "Gmail endpoint not found";
  }
  if (/google_rate_limited|rate limited, try again shortly/i.test(combined)) {
    return "Rate limited, try again shortly";
  }
  if (/no_connection|\bno connection\b/i.test(combined)) {
    return "No connection";
  }
  if (/google_reconnect|invalid_grant|gmail_reconnect|reconnect|token.*expired|revoked/i.test(combined)) {
    return "Google access expired. Reconnect Google in Settings.";
  }
  if (/not_connected|not connected|gmail_unavailable|calendar_unavailable|connect google|connect gmail/i.test(combined)) {
    return "Connect Google in Settings to continue.";
  }
  if (/transcript_unavailable/i.test(combined)) {
    return "No transcript is available for this meeting yet.";
  }
  if (/network|fetch|enotfound|econnrefused|etimedout|timed out|offline/i.test(combined)) {
    return "Network error. Check your connection and try again.";
  }
  if (/unique|constraint/i.test(combined)) {
    return "That entry is already saved.";
  }
  if (/sqlite|database|save_failed|could not save/i.test(combined)) {
    return "Could not save changes. Please try again.";
  }
  if (/permission|microphone/i.test(combined)) {
    return "Microphone permission is required.";
  }
  if (/clipboard|copy/i.test(combined)) {
    return "Could not copy to clipboard.";
  }
  if (IPC_PREFIX_PATTERN.test(rawMessage)) {
    return fallback;
  }
  return sanitizeToastMessage(rawMessage, fallback);
}

