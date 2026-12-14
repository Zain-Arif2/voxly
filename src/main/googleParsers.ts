import type {
  GmailThreadDetails,
  GmailThreadSummary,
  GoogleCalendarEvent,
} from "../shared/contracts";

export function parseCalendarEvents(payload: unknown): GoogleCalendarEvent[] {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return [];
  return payload.items.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string") return [];
    const hasStartDateTime = isRecord(item.start) && typeof item.start.dateTime === "string";
    const start = isRecord(item.start)
      ? (hasStartDateTime ? item.start.dateTime as string : typeof item.start.date === "string" ? item.start.date : "")
      : "";
    const end = isRecord(item.end)
      ? (typeof item.end.dateTime === "string" ? item.end.dateTime : typeof item.end.date === "string" ? item.end.date : "")
      : "";
    if (!start) return [];
    const conference = isRecord(item.conferenceData) ? item.conferenceData : null;
    let meetLink: string | null =
      typeof item.hangoutLink === "string" ? item.hangoutLink : null;
    if (!meetLink && conference && Array.isArray(conference.entryPoints)) {
      const entry = conference.entryPoints.find((candidate) =>
        isRecord(candidate) &&
        typeof candidate.uri === "string" &&
        candidate.entryPointType === "video",
      );
      if (entry && isRecord(entry) && typeof entry.uri === "string") meetLink = entry.uri;
    }
    const rawAttendees = Array.isArray(item.attendees) ? item.attendees : [];
    const attendees = rawAttendees
      .filter((attendee) => isRecord(attendee) && typeof attendee.email === "string")
      .map((attendee) => (attendee as { email: string }).email);
    const selfAttendee = rawAttendees.find((attendee) => isRecord(attendee) && attendee.self === true);
    const selfResponseStatus =
      selfAttendee && isRecord(selfAttendee) && typeof selfAttendee.responseStatus === "string"
        ? selfAttendee.responseStatus
        : null;
    return [{
      id: item.id,
      title: typeof item.summary === "string" ? item.summary : "Untitled event",
      startsAt: start,
      endsAt: end,
      meetLink,
      htmlLink: typeof item.htmlLink === "string" ? item.htmlLink : null,
      attendees,
      attendeeCount: rawAttendees.length,
      status: typeof item.status === "string" ? item.status : "confirmed",
      isAllDay: !hasStartDateTime,
      selfResponseStatus,
    }];
  });
}

export function parseGmailThread(threadId: string, payload: unknown): GmailThreadSummary | null {
  if (!isRecord(payload)) return null;
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const lastMessage = messages.at(-1);
  const headers = getMessageHeaders(lastMessage);
  return {
    id: threadId,
    subject: headers.subject || "No subject",
    from: headers.from || "Unknown sender",
    snippet: typeof payload.snippet === "string" ? payload.snippet : "",
    date: headers.date || null,
    labels: Array.isArray(payload.labelIds)
      ? payload.labelIds.filter((label): label is string => typeof label === "string")
      : [],
  };
}

export function parseGmailThreadDetails(
  threadId: string,
  payload: unknown,
): GmailThreadDetails | null {
  if (!isRecord(payload) || !Array.isArray(payload.messages)) return null;
  const messages = payload.messages.slice(-25).flatMap((message, index) => {
    if (!isRecord(message)) return [];
    const headers = getMessageHeaders(message);
    return [{
      id: typeof message.id === "string" ? message.id : `${threadId}-${index}`,
      from: headers.from || "Unknown sender",
      date: headers.date || null,
      subject: headers.subject || "No subject",
      body: readPlainTextBody(message).slice(0, 20_000),
    }];
  });
  return { id: threadId, messages };
}

function readPlainTextBody(message: unknown): string {
  if (!isRecord(message) || !isRecord(message.payload)) return "";
  const parts: string[] = [];
  collectPlainTextParts(message.payload, parts);
  return parts.join("\n\n").replace(/\u0000/g, "").trim();
}

function collectPlainTextParts(part: Record<string, unknown>, output: string[]): void {
  if (
    part.mimeType === "text/plain" &&
    isRecord(part.body) &&
    typeof part.body.data === "string"
  ) {
    if (!/^[A-Za-z0-9_-]*={0,2}$/.test(part.body.data)) {
      throw new Error("Google returned an invalid Gmail message body encoding.");
    }
    output.push(Buffer.from(part.body.data.slice(0, 28_000), "base64url").toString("utf8"));
  }
  if (Array.isArray(part.parts)) {
    for (const nested of part.parts) {
      if (isRecord(nested)) collectPlainTextParts(nested, output);
    }
  }
}

export type GoogleApiErrorCode =
  | "google_reconnect"
  | "gmail_api_disabled"
  | "gmail_insufficient_permissions"
  | "gmail_not_found"
  | "google_rate_limited"
  | "google_forbidden"
  | "google_api_error"
  | "no_connection";

export class GoogleApiError extends Error {
  readonly code: GoogleApiErrorCode;
  readonly status: number;
  readonly reason: string | null;

  constructor(
    code: GoogleApiErrorCode,
    message: string,
    status: number,
    reason: string | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "GoogleApiError";
    this.code = code;
    this.status = status;
    this.reason = reason;
  }
}

export function extractGoogleErrorReasons(payload: unknown): string[] {
  if (!isRecord(payload)) return [];
  const reasons: string[] = [];
  const error = isRecord(payload.error) ? payload.error : null;
  if (error) {
    if (Array.isArray(error.errors)) {
      for (const item of error.errors) {
        if (isRecord(item) && typeof item.reason === "string" && item.reason.trim()) {
          reasons.push(item.reason.trim());
        }
      }
    }
    if (Array.isArray(error.details)) {
      for (const detail of error.details) {
        if (isRecord(detail) && typeof detail.reason === "string" && detail.reason.trim()) {
          reasons.push(detail.reason.trim());
        }
      }
    }
    if (typeof error.status === "string" && error.status.trim()) {
      reasons.push(error.status.trim());
    }
  } else if (typeof payload.error === "string" && payload.error.trim()) {
    reasons.push(payload.error.trim());
  }
  return [...new Set(reasons)];
}

export function googleApiError(service: string, status: number, payload: unknown): GoogleApiError {
  const reasons = extractGoogleErrorReasons(payload);
  const primaryReason = reasons[0] ?? null;
  const message = isRecord(payload) && isRecord(payload.error)
    ? (typeof payload.error.message === "string" ? payload.error.message : null)
    : null;

  if (status === 401) {
    return new GoogleApiError(
      "google_reconnect",
      `${service} authorization expired. Disconnect and reconnect Google.`,
      status,
      primaryReason,
    );
  }
  if (status === 403) {
    if (reasons.some((reason) => /^(?:accessNotConfigured|SERVICE_DISABLED)$/i.test(reason))) {
      return new GoogleApiError(
        "gmail_api_disabled",
        "Gmail API is not enabled for this Google Cloud project",
        status,
        reasons.find((reason) => /^(?:accessNotConfigured|SERVICE_DISABLED)$/i.test(reason)) ?? primaryReason,
      );
    }
    if (
      reasons.some((reason) => /^insufficientPermissions$/i.test(reason)) ||
      (message && /insufficient\s+(?:authentication\s+scopes|permissions)/i.test(message))
    ) {
      return new GoogleApiError(
        "gmail_insufficient_permissions",
        "Reconnect Google and allow Gmail access",
        status,
        reasons.find((reason) => /^insufficientPermissions$/i.test(reason)) ?? primaryReason,
      );
    }
    return new GoogleApiError(
      "google_forbidden",
      message ? `${service}: ${message}` : `${service} request failed with status ${status}.`,
      status,
      primaryReason,
    );
  }
  if (status === 404) {
    return new GoogleApiError(
      "gmail_not_found",
      /gmail/i.test(service) ? "Gmail endpoint not found" : `${service} endpoint not found`,
      status,
      primaryReason,
    );
  }
  if (status === 429) {
    return new GoogleApiError(
      "google_rate_limited",
      "Rate limited, try again shortly",
      status,
      primaryReason,
    );
  }
  return new GoogleApiError(
    "google_api_error",
    message ? `${service}: ${message}` : `${service} request failed with status ${status}.`,
    status,
    primaryReason,
  );
}

export function getMessageHeaders(message: unknown): Record<string, string> {
  if (!isRecord(message) || !isRecord(message.payload) || !Array.isArray(message.payload.headers)) {
    return {};
  }
  const headers: Record<string, string> = {};
  for (const header of message.payload.headers) {
    if (isRecord(header) && typeof header.name === "string" && typeof header.value === "string") {
      headers[header.name.toLowerCase()] = header.value;
    }
  }
  return headers;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
