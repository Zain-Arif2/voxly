import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRawGmailDraft, GoogleIntegrationService } from "../src/main/google.ts";
import { buildGmailDraftsUrl, formatEmailDraft, isEmailDraftRequest } from "../src/shared/emailDraft.ts";
import { mapErrorToToastMessage } from "../src/shared/toastErrors.ts";
import {
  parseCalendarEvents,
  parseGmailThread,
  parseGmailThreadDetails,
  googleApiError,
} from "../src/main/googleParsers.ts";

test("recognizes explicit English and Roman Urdu email-drafting requests", () => {
  assert.equal(isEmailDraftRequest("Write an email with subject hello"), true);
  assert.equal(isEmailDraftRequest("Email likho, subject hello"), true);
  assert.equal(isEmailDraftRequest("Email inbox se latest updates"), false);
  assert.equal(
    formatEmailDraft("", "Hello", "A full message."),
    "Subject: Hello\n\nA full message.",
  );
});

test("parses Google Calendar events and Meet links for the Meetings page", () => {
  const events = parseCalendarEvents({
    items: [{
      id: "event-1",
      summary: "Project review",
      start: { dateTime: "2026-12-10T10:00:00Z" },
      end: { dateTime: "2026-12-10T11:00:00Z" },
      hangoutLink: "https://meet.google.com/abc-defg-hij",
      htmlLink: "https://calendar.google.com/event",
      attendees: [{ email: "one@example.com" }, { email: "two@example.com" }],
      status: "confirmed",
    }, {
      id: "cancelled",
      status: "cancelled",
      start: { dateTime: "2026-12-11T10:00:00Z" },
    }],
  });
  assert.equal(events.length, 2);
  assert.equal(events[0].title, "Project review");
  assert.equal(events[0].meetLink, "https://meet.google.com/abc-defg-hij");
  assert.deepEqual(events[0].attendees, ["one@example.com", "two@example.com"]);
});

test("parses Gmail thread metadata without exposing message bodies", () => {
  const thread = parseGmailThread("thread-123", {
    snippet: "Thanks, this is a preview.",
    labelIds: ["INBOX", "UNREAD"],
    messages: [{
      payload: {
        headers: [
          { name: "Subject", value: "Project review" },
          { name: "From", value: "teammate@example.com" },
          { name: "Date", value: "Thu, 10 Dec 2026 10:00:00 +0500" },
        ],
      },
    }],
  });
  assert.equal(thread?.id, "thread-123");
  assert.equal(thread?.subject, "Project review");
  assert.equal(thread?.from, "teammate@example.com");
  assert.deepEqual(thread?.labels, ["INBOX", "UNREAD"]);
});

test("parses selected Gmail messages as bounded plain text only", () => {
  const body = Buffer.from("Plain text reply", "utf8").toString("base64url");
  const details = parseGmailThreadDetails("thread-123", {
    messages: [{
      id: "message-1",
      payload: {
        headers: [
          { name: "Subject", value: "Project review" },
          { name: "From", value: "teammate@example.com" },
          { name: "Date", value: "Thu, 10 Dec 2026 10:00:00 +0500" },
        ],
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/plain", body: { data: body } },
          { mimeType: "text/html", body: { data: Buffer.from("<b>ignored</b>").toString("base64url") } },
        ],
      },
    }],
  });
  assert.equal(details?.messages.length, 1);
  assert.equal(details?.messages[0].body, "Plain text reply");
  assert.equal(details?.messages[0].subject, "Project review");
  assert.throws(
    () => parseGmailThreadDetails("thread-123", {
      messages: [{ payload: { mimeType: "text/plain", body: { data: "not base64!" } } }],
    }),
    /invalid Gmail message body encoding/i,
  );
});

test("maps Google API 401, 403, 404, 429, and network errors to typed codes and messages", () => {
  const err401 = googleApiError("Calendar", 401, {});
  assert.equal(err401.code, "google_reconnect");
  assert.match(err401.message, /Disconnect and reconnect/);

  const err429 = googleApiError("Gmail", 429, {});
  assert.equal(err429.code, "google_rate_limited");
  assert.equal(err429.message, "Rate limited, try again shortly");
  assert.equal(mapErrorToToastMessage(err429), "Rate limited, try again shortly");

  const err404 = googleApiError("Gmail", 404, { error: { status: "NOT_FOUND" } });
  assert.equal(err404.code, "gmail_not_found");
  assert.equal(err404.message, "Gmail endpoint not found");
  assert.equal(mapErrorToToastMessage(err404), "Gmail endpoint not found");

  const errDisabled = googleApiError("Gmail", 403, {
    error: { details: [{ reason: "SERVICE_DISABLED" }] },
  });
  assert.equal(errDisabled.code, "gmail_api_disabled");
  assert.equal(errDisabled.message, "Gmail API is not enabled for this Google Cloud project");
  assert.equal(mapErrorToToastMessage(errDisabled), "Gmail API is not enabled for this Google Cloud project");

  const errScope = googleApiError("Gmail", 403, {
    error: { errors: [{ reason: "insufficientPermissions" }] },
  });
  assert.equal(errScope.code, "gmail_insufficient_permissions");
  assert.equal(errScope.message, "Reconnect Google and allow Gmail access");
  assert.equal(mapErrorToToastMessage(errScope), "Reconnect Google and allow Gmail access");

  assert.match(
    googleApiError("Calendar", 403, { error: { message: "Access denied" } }).message,
    /Access denied/,
  );
  assert.equal(mapErrorToToastMessage(Object.assign(new Error("No connection"), { code: "no_connection" })), "No connection");
});

test("mocked Calendar and Gmail APIs use exact v1 URLs, verify drafts.get, and avoid forbidden methods", async () => {
  const { directory, service, calls } = await createGoogleApiHarness();
  try {
    const status = await service.getStatus();
    assert.equal(status.gmailEnabled, true);
    assert.equal(status.gmailReadEnabled, true);
    assert.equal(buildGmailDraftsUrl(status.accountEmail), "https://mail.google.com/mail/u/voxly.user@example.test/#drafts");

    const events = await service.listUpcomingCalendarEvents();
    assert.equal(events[0].title, "Mock calendar event");
    const calendarUrl = new URL(calls.find((call) => call.url.includes("/calendar/v3/"))?.url);
    assert.equal(calendarUrl.searchParams.get("singleEvents"), "true");
    assert.equal(calendarUrl.searchParams.get("orderBy"), "startTime");

    const threads = await service.listGmailThreads("from:teammate@example.test");
    assert.equal(threads[0].subject, "Mock thread");
    const listThreadsCall = calls.find((call) => call.url.includes("/threads?"));
    assert.equal(listThreadsCall.init.method ?? "GET", "GET");
    assert.equal(new URL(listThreadsCall.url).origin + new URL(listThreadsCall.url).pathname, "https://gmail.googleapis.com/gmail/v1/users/me/threads");
    assert.equal(new URL(listThreadsCall.url).searchParams.get("q"), "from:teammate@example.test");

    const details = await service.readGmailThread("thread-123");
    assert.equal(details.messages[0].body, "Plain-text Gmail body");

    const draft = await service.draftReply("thread-123", "A draft response.");
    assert.equal(draft.id, "draft-123");
    const draftRequest = calls.find((call) => call.url === "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
    assert.equal(draftRequest.init.method, "POST");
    const raw = JSON.parse(draftRequest.init.body).message.raw;
    const mime = Buffer.from(raw, "base64url").toString("utf8");
    assert.match(mime, /To: teammate@example\.test/);
    assert.match(mime, /Content-Type: text\/plain; charset="UTF-8"/);
    assert.match(mime, /MIME-Version: 1\.0/);
    assert.match(mime, /A draft response\./);

    const callsBeforeCreate = calls.length;
    const newDraft = await service.createDraft({
      to: "new-recipient@example.test",
      subject: "A complete email",
      body: "Hello,\n\nHere is the complete message.",
    });
    assert.equal(newDraft.id, "draft-123");
    assert.equal(newDraft.accountEmail, "voxly.user@example.test");
    const createCalls = calls.slice(callsBeforeCreate);
    assert.equal(createCalls.length, 2, "createDraft performs drafts.create then drafts.get verification");
    assert.equal(createCalls[0].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
    assert.equal(createCalls[0].init.method, "POST");
    assert.equal(createCalls[1].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts/draft-123");
    assert.equal(createCalls[1].init.method, "GET");

    const createMime = Buffer.from(
      JSON.parse(createCalls[0].init.body).message.raw,
      "base64url",
    ).toString("utf8");
    assert.match(createMime, /To: new-recipient@example\.test/);
    assert.match(createMime, /Subject: A complete email/);
    assert.match(createMime, /MIME-Version: 1\.0/);
    assert.match(createMime, /Content-Type: text\/plain; charset="UTF-8"/);
    assert.match(createMime, /Here is the complete message\./);

    await assert.rejects(
      service.createDraft({ to: "not-an-email", subject: "Hello", body: "Message" }),
      /valid email address/i,
    );
    assert.equal(calls.some((call) => /\/v1\/v1\//.test(call.url)), false);
    assert.equal(calls.some((call) => /\/(?:send|delete|trash|modify)\b/i.test(call.url)), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("RFC 822 MIME builder supports UTF-8 RFC 2047 subjects, empty To, and Roman Urdu bodies", () => {
  const raw = buildRawGmailDraft({
    to: [],
    subject: "Salam 👋 Zaroori update",
    body: "Assalam o alaikum, kal meeting 10 baje hogi.",
  });
  const mime = Buffer.from(raw, "base64url").toString("utf8");
  assert.doesNotMatch(mime, /^To:/m);
  assert.match(mime, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(mime, /^MIME-Version: 1\.0\r\nContent-Type: text\/plain; charset="UTF-8"\r\n\r\nAssalam o alaikum, kal meeting 10 baje hogi\.$/m);
});

test("createDraft fails when drafts.get verification fails and logs no tokens, query values, or body", async () => {
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));

  let callCount = 0;
  const { directory, service } = await createGoogleApiHarness({
    fetch: async (url, init) => {
      callCount += 1;
      if (url.endsWith("/drafts") && init.method === "POST") {
        return Response.json({ id: "draft-unverified", message: { id: "msg-1" } });
      }
      if (url.endsWith("/drafts/draft-unverified") && init.method === "GET") {
        return Response.json({ error: { code: 404, status: "NOT_FOUND", message: "Draft secret-body@example.com missing" } }, { status: 404 });
      }
      return Response.json({ error: { message: "Unexpected" } }, { status: 500 });
    },
  });
  try {
    await assert.rejects(
      service.createDraft({
        to: "recipient-secret@example.com",
        subject: "Secret Subject",
        body: "TOP_SECRET_EMAIL_BODY_12345",
      }),
      { message: "Gmail endpoint not found" },
    );
    assert.equal(callCount, 2);
    const joined = logged.join("\n");
    assert.match(joined, /404/);
    assert.match(joined, /NOT_FOUND/);
    assert.match(joined, /\/gmail\/v1\/users\/me\/drafts\/draft-unverified/);
    assert.doesNotMatch(joined, /TOP_SECRET_EMAIL_BODY_12345|recipient-secret|mock-google-access-token|secret-body/);
  } finally {
    console.error = originalError;
    await rm(directory, { recursive: true, force: true });
  }
});

test("safe Google error logging strips query parameters and tokens on listGmailThreads", async () => {
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));

  const { directory, service } = await createGoogleApiHarness({
    fetch: async () => Response.json(
      { error: { code: 403, details: [{ reason: "SERVICE_DISABLED" }] } },
      { status: 403 },
    ),
  });
  try {
    await assert.rejects(
      service.listGmailThreads("from:private.user@example.com"),
      { code: "gmail_api_disabled", message: "Gmail API is not enabled for this Google Cloud project" },
    );
    const joined = logged.join("\n");
    assert.match(joined, /403/);
    assert.match(joined, /SERVICE_DISABLED/);
    assert.match(joined, /\/gmail\/v1\/users\/me\/threads/);
    assert.doesNotMatch(joined, /private\.user|maxResults|mock-google-access-token/);
  } finally {
    console.error = originalError;
    await rm(directory, { recursive: true, force: true });
  }
});

test("mocked Google API rate limits and authorization failures remain explicit", async () => {
  for (const [status, message] of [[401, /authorization expired/i], [429, /Rate limited/i]]) {
    const { directory, service } = await createGoogleApiHarness({
      fetch: async () => Response.json(
        { error: { message: "Mocked API failure" } },
        { status },
      ),
    });
    try {
      await assert.rejects(service.listUpcomingCalendarEvents(), message);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("invalid_grant clears only the Google session and persists reconnect-needed status", async () => {
  const previousClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  process.env.GOOGLE_OAUTH_CLIENT_ID = "mock-client-id";
  const { directory, service, runtime } = await createGoogleApiHarness({
    expiredTokens: true,
    fetch: async () => Response.json({
      error: "invalid_grant",
      error_description: "Token has been expired or revoked.",
    }, { status: 400 }),
  });
  const unrelatedDataPath = join(directory, "unrelated-data");
  await writeFile(unrelatedDataPath, "preserve");
  try {
    await assert.rejects(
      service.listUpcomingCalendarEvents(),
      { message: "Google access expired. Reconnect Google in Settings." },
    );
    const status = await service.getStatus();
    assert.equal(status.connected, false);
    assert.equal(status.reconnectNeeded, true);
    assert.equal(await readFile(unrelatedDataPath, "utf8"), "preserve");

    const restartedService = new GoogleIntegrationService(runtime);
    const restartedStatus = await restartedService.getStatus();
    assert.equal(restartedStatus.connected, false);
    assert.equal(restartedStatus.reconnectNeeded, true);
  } finally {
    if (previousClientId === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    else process.env.GOOGLE_OAUTH_CLIENT_ID = previousClientId;
    await rm(directory, { recursive: true, force: true });
  }
});

async function createGoogleApiHarness({ fetch: fetchOverride, expiredTokens = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "voxly-google-api-"));
  const key = Buffer.from("voxly-google-test-storage-key");
  const safeStorage = {
    async isAsyncEncryptionAvailable() {
      return true;
    },
    async encryptStringAsync(value) {
      return Buffer.from([...Buffer.from(value)].map((byte, index) => byte ^ key[index % key.length]));
    },
    async decryptStringAsync(value) {
      return {
        result: Buffer.from(value).map((byte, index) => byte ^ key[index % key.length]).toString("utf8"),
      };
    },
  };
  const storedTokens = {
    accessToken: "mock-google-access-token",
    refreshToken: "mock-google-refresh-token",
    expiresAt: expiredTokens ? Date.now() - 1000 : Date.now() + 60 * 60 * 1000,
    accountEmail: "voxly.user@example.test",
    scopes: [
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
    ],
    version: 1,
  };
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(storedTokens));
  await writeFile(join(directory, "google-auth.safe.bin"), encrypted);
  const calls = [];
  const fetch = fetchOverride ?? (async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/calendar/v3/")) {
      return Response.json({
        items: [{
          id: "event-123",
          summary: "Mock calendar event",
          start: { dateTime: "2026-12-10T10:00:00Z" },
          end: { dateTime: "2026-12-10T11:00:00Z" },
          hangoutLink: "https://meet.google.com/mock-event",
        }],
      });
    }
    if (url.includes("/threads?")) {
      return Response.json({ threads: [{ id: "thread-123" }] });
    }
    if (url.includes("/threads/thread-123?format=metadata")) {
      return Response.json({
        snippet: "Mock snippet",
        messages: [{
          payload: {
            headers: [
              { name: "Subject", value: "Mock thread" },
              { name: "From", value: "teammate@example.test" },
              { name: "To", value: "voxly.user@example.test" },
              { name: "Message-ID", value: "<mock-message@example.test>" },
            ],
          },
        }],
      });
    }
    if (url.includes("/threads/thread-123?format=full")) {
      const body = Buffer.from("Plain-text Gmail body").toString("base64url");
      return Response.json({
        messages: [{
          id: "message-123",
          payload: {
            headers: [
              { name: "Subject", value: "Mock thread" },
              { name: "From", value: "teammate@example.test" },
              { name: "Date", value: "Thu, 10 Dec 2026 10:00:00 +0000" },
            ],
            mimeType: "text/plain",
            body: { data: body },
          },
        }],
      });
    }
    if (url.endsWith("/drafts") && init.method === "POST") {
      return Response.json({ id: "draft-123", message: { id: "draft-message-123" } });
    }
    if (url.endsWith("/drafts/draft-123") && (init.method ?? "GET") === "GET") {
      return Response.json({ id: "draft-123", message: { id: "draft-message-123", threadId: "thread-123" } });
    }
    throw new Error(`Unexpected mocked Google API URL: ${url} ${init.method ?? "GET"}`);
  });
  const runtime = {
    userDataPath: directory,
    safeStorage,
    openExternal: async () => {},
    fetch,
    now: () => Date.now(),
  };
  const service = new GoogleIntegrationService(runtime);
  return { directory, service, calls, runtime };
}
