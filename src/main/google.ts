import { createHash, randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  GmailDraftResult,
  GmailEmailDraft,
  GmailThreadDetails,
  GmailThreadSummary,
  GoogleCalendarEvent,
  GoogleIntegrationStatus,
} from "../shared/contracts";
import {
  extractGoogleErrorReasons,
  getMessageHeaders,
  googleApiError,
  GoogleApiError,
  isRecord,
  parseCalendarEvents,
  parseGmailThread,
  parseGmailThreadDetails,
} from "./googleParsers.ts";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_CALENDAR_ROOT = "https://www.googleapis.com/calendar/v3";
const GOOGLE_GMAIL_ROOT = "https://gmail.googleapis.com/gmail/v1";
const REQUEST_TIMEOUT_MS = 30_000;
const CALENDAR_REQUEST_TIMEOUT_MS = 12_000;

export interface GoogleIntegrationRuntime {
  userDataPath: string;
  safeStorage: {
    isAsyncEncryptionAvailable(): Promise<boolean>;
    encryptStringAsync(value: string): Promise<Uint8Array>;
    decryptStringAsync(value: Uint8Array): Promise<{ result: string }>;
  };
  openExternal(url: string): Promise<void>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  now(): number;
  e2eAccessToken?: () => string | null;
  e2eAccountEmail?: () => string | null;
  e2eCalendarEvents?: () => GoogleCalendarEvent[] | null;
}

interface StoredGoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  accountEmail: string | null;
  scopes: string[];
  version: 1;
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

export class GoogleIntegrationService {
  private readonly tokenPath: string;
  private readonly reconnectMarkerPath: string;
  private readonly runtime: GoogleIntegrationRuntime;
  private tokens: StoredGoogleTokens | null = null;
  private reconnectNeeded = false;
  private loaded = false;

  constructor(runtime: GoogleIntegrationRuntime) {
    this.runtime = runtime;
    this.tokenPath = join(runtime.userDataPath, "google-auth.safe.bin");
    this.reconnectMarkerPath = join(runtime.userDataPath, "google-reconnect-needed.flag");
  }

  async getStatus(): Promise<GoogleIntegrationStatus> {
    await this.loadTokens();
    return {
      connected: Boolean(this.tokens?.accessToken),
      reconnectNeeded: this.reconnectNeeded,
      calendarEnabled: Boolean(this.tokens?.scopes.includes("https://www.googleapis.com/auth/calendar.readonly")),
      gmailEnabled: Boolean(this.tokens?.scopes.includes("https://www.googleapis.com/auth/gmail.compose")),
      gmailReadEnabled: Boolean(this.tokens?.scopes.includes("https://www.googleapis.com/auth/gmail.readonly")),
      accountEmail: this.tokens?.accountEmail ?? null,
      expiresAt: this.tokens?.expiresAt ?? null,
    };
  }

  async connect(): Promise<GoogleIntegrationStatus> {
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
    if (!clientId) {
      throw new Error("GOOGLE_OAUTH_CLIENT_ID is missing. Add it to the main-process .env and restart Voxly.");
    }
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    const verifier = base64Url(randomBytes(32));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const state = base64Url(randomBytes(24));
    const scopes = [
      "openid",
      "email",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
    ];

    const result = await this.runLoopbackAuthorization(
      clientId,
      state,
      challenge,
      scopes,
    );
    const body = new URLSearchParams({
      code: result.code,
      client_id: clientId,
      redirect_uri: result.redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    });
    if (clientSecret) body.set("client_secret", clientSecret);

    const response = await requestJson(this.runtime.fetch, GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      throw googleOAuthError(response.status, response.payload);
    }
    const payload = response.payload as GoogleTokenResponse;
    if (typeof payload.access_token !== "string") {
      throw new Error("Google did not return an access token.");
    }
    const expiresAt = this.runtime.now() + (typeof payload.expires_in === "number"
      ? payload.expires_in * 1000
      : 3600 * 1000);
    const accountEmail = await this.readAccountEmail(payload.access_token);
    this.tokens = {
      accessToken: payload.access_token,
      refreshToken: typeof payload.refresh_token === "string"
        ? payload.refresh_token
        : this.tokens?.refreshToken ?? null,
      expiresAt,
      accountEmail,
      scopes: typeof payload.scope === "string" && payload.scope.trim()
        ? payload.scope.split(/\s+/).filter(Boolean)
        : scopes,
      version: 1,
    };
    await this.saveTokens();
    await this.setReconnectNeeded(false);
    return this.getStatus();
  }

  async disconnect(): Promise<GoogleIntegrationStatus> {
    await this.loadTokens();
    let revoked = true;
    if (this.tokens?.accessToken) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await this.runtime.fetch(GOOGLE_REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: this.tokens.accessToken }),
          signal: controller.signal,
        });
        revoked = response.ok;
      } catch {
        revoked = false;
      } finally {
        clearTimeout(timer);
      }
    }
    this.tokens = null;
    this.loaded = true;
    await unlink(this.tokenPath).catch((error: unknown) => {
      if (!isNotFoundError(error)) throw error;
    });
    await this.setReconnectNeeded(false);
    if (!revoked) {
      throw new Error("Google integration tokens were removed locally, but Google revocation could not be confirmed.");
    }
    return this.getStatus();
  }

  async listUpcomingCalendarEvents(): Promise<GoogleCalendarEvent[]> {
    if (this.runtime.e2eAccessToken?.()) {
      return [...(this.runtime.e2eCalendarEvents?.() ?? [])];
    }
    const accessToken = await this.ensureAccessToken();
    const nowMs = this.runtime.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const url = new URL(`${GOOGLE_CALENDAR_ROOT}/calendars/primary/events`);
    url.searchParams.set("timeMin", new Date(nowMs).toISOString());
    url.searchParams.set("timeMax", new Date(nowMs + sevenDaysMs).toISOString());
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("maxResults", "50");
    url.searchParams.set(
      "fields",
      "items(id,status,summary,htmlLink,hangoutLink,start,end,conferenceData(entryPoints),attendees(self,responseStatus))",
    );
    const response = await googleRequest(
      this.runtime.fetch,
      url.toString(),
      accessToken,
      {},
      CALENDAR_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      if (response.status === 401) {
        await this.clearGoogleSessionForReconnect();
      }
      throw googleApiError("Calendar", response.status, response.payload);
    }
    return parseCalendarEvents(response.payload);
  }

  async listGmailThreads(query = "in:inbox"): Promise<GmailThreadSummary[]> {
    const accessToken = await this.ensureAccessToken();
    if (query.length > 500) throw new Error("The Gmail search query is too long.");
    const listUrl = new URL(`${GOOGLE_GMAIL_ROOT}/users/me/threads`);
    listUrl.searchParams.set("q", query);
    listUrl.searchParams.set("maxResults", "25");
    const listResponse = await googleRequest(this.runtime.fetch, listUrl.toString(), accessToken);
    if (!listResponse.ok) throw googleApiError("Gmail", listResponse.status, listResponse.payload);
    const payload = listResponse.payload as { threads?: Array<{ id?: string }> };
    const summaries: GmailThreadSummary[] = [];
    for (const thread of (payload.threads ?? []).slice(0, 25)) {
      if (!thread.id) continue;
      const detailUrl = new URL(`${GOOGLE_GMAIL_ROOT}/users/me/threads/${encodeURIComponent(thread.id)}`);
      detailUrl.searchParams.set("format", "metadata");
      detailUrl.searchParams.append("metadataHeaders", "Subject");
      detailUrl.searchParams.append("metadataHeaders", "From");
      detailUrl.searchParams.append("metadataHeaders", "Date");
      const detail = await googleRequest(this.runtime.fetch, detailUrl.toString(), accessToken);
      if (!detail.ok) throw googleApiError("Gmail", detail.status, detail.payload);
      const parsed = parseGmailThread(thread.id, detail.payload);
      if (parsed) summaries.push(parsed);
    }
    return summaries;
  }

  async readGmailThread(threadId: string): Promise<GmailThreadDetails> {
    if (!/^[A-Za-z0-9_-]+$/.test(threadId) || threadId.length > 200) {
      throw new Error("The Gmail thread identifier is invalid.");
    }
    const accessToken = await this.ensureAccessToken();
    const url = new URL(`${GOOGLE_GMAIL_ROOT}/users/me/threads/${encodeURIComponent(threadId)}`);
    url.searchParams.set("format", "full");
    const response = await googleRequest(this.runtime.fetch, url.toString(), accessToken);
    if (!response.ok) throw googleApiError("Gmail", response.status, response.payload);
    const details = parseGmailThreadDetails(threadId, response.payload);
    if (!details) throw new Error("Google returned an invalid Gmail thread.");
    return details;
  }

  async draftReply(threadId: string, body: string): Promise<GmailDraftResult> {
    if (!/^[A-Za-z0-9_-]+$/.test(threadId) || threadId.length > 200) {
      throw new Error("The Gmail thread identifier is invalid.");
    }
    if (!body.trim() || body.length > 20_000) {
      throw new Error("The reply must contain 1–20,000 characters.");
    }
    const accessToken = await this.ensureAccessToken();
    const detailUrl = new URL(`${GOOGLE_GMAIL_ROOT}/users/me/threads/${encodeURIComponent(threadId)}`);
    detailUrl.searchParams.set("format", "metadata");
    detailUrl.searchParams.append("metadataHeaders", "Subject");
    detailUrl.searchParams.append("metadataHeaders", "From");
    detailUrl.searchParams.append("metadataHeaders", "To");
    detailUrl.searchParams.append("metadataHeaders", "Message-ID");
    const detail = await googleRequest(this.runtime.fetch, detailUrl.toString(), accessToken);
    if (!detail.ok) throw googleApiError("Gmail", detail.status, detail.payload);
    const thread = detail.payload as Record<string, unknown>;
    const messages = Array.isArray(thread.messages) ? thread.messages : [];
    const lastMessage = messages.at(-1);
    const headers = getMessageHeaders(lastMessage);
    const accountEmail = this.tokens?.accountEmail?.toLowerCase() ?? this.runtime.e2eAccountEmail?.()?.toLowerCase() ?? null;
    const sender = extractEmailAddresses(headers.from ?? "")[0] ?? null;
    const to = sender && sender.toLowerCase() !== accountEmail
      ? sender
      : extractEmailAddresses(headers.to ?? "").find((address) =>
          address.toLowerCase() !== accountEmail,
        ) ?? null;
    if (!to) throw new Error("The selected Gmail thread has no reply recipient.");
    const originalSubject = sanitizeHeaderValue(headers.subject || "No subject");
    const subject = /^Re:/i.test(originalSubject) ? originalSubject : `Re: ${originalSubject}`;
    const messageId = sanitizeHeaderValue(headers["message-id"] ?? "");
    const raw = buildRawGmailDraft({
      to: [to],
      subject,
      body,
      extraHeaders: messageId ? [`In-Reply-To: ${messageId}`, `References: ${messageId}`] : [],
    });
    const draftResponse = await googleRequest(
      this.runtime.fetch,
      `${GOOGLE_GMAIL_ROOT}/users/me/drafts`,
      accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: { threadId, raw } }),
      },
    );
    if (!draftResponse.ok) throw googleApiError("Gmail draft", draftResponse.status, draftResponse.payload);
    const payload = draftResponse.payload as { id?: string; message?: { id?: string } };
    if (!payload.id) throw new Error("Google did not return a Gmail draft identifier.");
    const verified = await this.verifyDraft(accessToken, payload.id);
    return {
      id: verified.id,
      threadId: verified.threadId ?? threadId,
      messageId: verified.messageId ?? payload.message?.id ?? null,
      accountEmail: this.tokens?.accountEmail ?? this.runtime.e2eAccountEmail?.() ?? null,
    };
  }

  async createDraft(email: GmailEmailDraft): Promise<GmailDraftResult> {
    const addresses = extractEmailAddresses(email.to);
    if (email.to.trim() && addresses.length === 0) {
      throw new Error("The draft recipient must contain a valid email address.");
    }
    const body = email.body.trim();
    if (!body || body.length > 20_000) {
      throw new Error("The email draft subject or body is invalid.");
    }

    const accessToken = await this.ensureAccessToken();
    const raw = buildRawGmailDraft({
      to: addresses,
      subject: email.subject,
      body,
    });
    const response = await googleRequest(
      this.runtime.fetch,
      `${GOOGLE_GMAIL_ROOT}/users/me/drafts`,
      accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: { raw } }),
      },
    );
    if (!response.ok) throw googleApiError("Gmail draft", response.status, response.payload);
    const payload = response.payload as { id?: string; message?: { id?: string; threadId?: string } };
    if (!payload.id) throw new Error("Google did not return a Gmail draft identifier.");
    const verified = await this.verifyDraft(accessToken, payload.id);
    return {
      id: verified.id,
      threadId: verified.threadId ?? payload.message?.threadId ?? null,
      messageId: verified.messageId ?? payload.message?.id ?? null,
      accountEmail: this.tokens?.accountEmail ?? this.runtime.e2eAccountEmail?.() ?? null,
    };
  }

  private async verifyDraft(
    accessToken: string,
    draftId: string,
  ): Promise<{ id: string; threadId: string | null; messageId: string | null }> {
    const response = await googleRequest(
      this.runtime.fetch,
      `${GOOGLE_GMAIL_ROOT}/users/me/drafts/${encodeURIComponent(draftId)}`,
      accessToken,
      { method: "GET" },
    );
    if (!response.ok) throw googleApiError("Gmail draft", response.status, response.payload);
    const verified = response.payload as { id?: string; message?: { id?: string; threadId?: string } } | null;
    if (!verified || typeof verified.id !== "string" || verified.id !== draftId) {
      throw new Error("Gmail draft verification did not confirm the created draft.");
    }
    return {
      id: verified.id,
      threadId: typeof verified.message?.threadId === "string" ? verified.message.threadId : null,
      messageId: typeof verified.message?.id === "string" ? verified.message.id : null,
    };
  }

  private async loadTokens(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      this.reconnectNeeded = (await readFile(this.reconnectMarkerPath, "utf8")).trim() === "1";
    } catch (error) {
      if (!isNotFoundError(error)) {
        this.loaded = false;
        throw new Error("Could not read Google connection status.", { cause: error });
      }
    }
    if (!(await this.runtime.safeStorage.isAsyncEncryptionAvailable())) {
      this.tokens = null;
      return;
    }
    try {
      const encoded = await readFile(this.tokenPath);
      const decrypted = await this.runtime.safeStorage.decryptStringAsync(encoded);
      const parsed: unknown = JSON.parse(decrypted.result);
      if (!isStoredGoogleTokens(parsed)) throw new Error("Google token data has an invalid shape.");
      this.tokens = parsed;
    } catch (error) {
      if (!isNotFoundError(error)) throw new Error("Could not read encrypted Google tokens.", { cause: error });
      this.tokens = null;
    }
  }

  private async saveTokens(): Promise<void> {
    if (!this.tokens) throw new Error("There are no Google tokens to save.");
    if (!(await this.runtime.safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error("secureStorage is unavailable. Google tokens cannot be saved securely.");
    }
    const encrypted = await this.runtime.safeStorage.encryptStringAsync(JSON.stringify(this.tokens));
    await writeFile(this.tokenPath, encrypted, { flag: "w" });
  }

  private async ensureAccessToken(): Promise<string> {
    const e2eToken = this.runtime.e2eAccessToken?.();
    if (e2eToken) return e2eToken;
    await this.loadTokens();
    if (!this.tokens) throw new Error("Connect Google first.");
    if (this.runtime.now() < this.tokens.expiresAt - 60_000) return this.tokens.accessToken;
    if (!this.tokens.refreshToken) {
      await this.clearGoogleSessionForReconnect();
      throw googleReconnectError();
    }
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
    if (!clientId) throw new Error("GOOGLE_OAUTH_CLIENT_ID is missing.");
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    const body = new URLSearchParams({
      refresh_token: this.tokens.refreshToken,
      client_id: clientId,
      grant_type: "refresh_token",
    });
    if (clientSecret) body.set("client_secret", clientSecret);
    const response = await requestJson(this.runtime.fetch, GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      if (isRecord(response.payload) && response.payload.error === "invalid_grant") {
        await this.clearGoogleSessionForReconnect();
        throw googleReconnectError();
      }
      throw googleOAuthError(response.status, response.payload);
    }
    const payload = response.payload as GoogleTokenResponse;
    if (typeof payload.access_token !== "string") throw new Error("Google did not refresh the access token.");
    this.tokens.accessToken = payload.access_token;
    this.tokens.expiresAt = this.runtime.now() +
      (typeof payload.expires_in === "number" ? payload.expires_in * 1000 : 3600 * 1000);
    if (typeof payload.scope === "string" && payload.scope.trim()) {
      this.tokens.scopes = payload.scope.split(/\s+/).filter(Boolean);
    }
    await this.saveTokens();
    return this.tokens.accessToken;
  }

  private async clearGoogleSessionForReconnect(): Promise<void> {
    this.tokens = null;
    await unlink(this.tokenPath).catch((error: unknown) => {
      if (!isNotFoundError(error)) throw error;
    });
    await this.setReconnectNeeded(true);
  }

  private async setReconnectNeeded(value: boolean): Promise<void> {
    this.reconnectNeeded = value;
    if (value) {
      await writeFile(this.reconnectMarkerPath, "1", { flag: "w" });
      return;
    }
    await unlink(this.reconnectMarkerPath).catch((error: unknown) => {
      if (!isNotFoundError(error)) throw error;
    });
  }

  private async readAccountEmail(accessToken: string): Promise<string | null> {
    const response = await googleRequest(this.runtime.fetch, "https://openidconnect.googleapis.com/v1/userinfo", accessToken);
    if (!response.ok) return null;
    const payload = response.payload as { email?: unknown };
    return typeof payload.email === "string" ? payload.email : null;
  }

  private runLoopbackAuthorization(
    clientId: string,
    state: string,
    challenge: string,
    scopes: string[],
  ): Promise<{ code: string; redirectUri: string }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const error = url.searchParams.get("error");
        if (error) {
          replyLoopback(response, "Voxly could not complete Google authorization.");
          finish(new Error(`Google authorization failed: ${error}.`));
          return;
        }
        const returnedState = url.searchParams.get("state");
        const code = url.searchParams.get("code");
        if (returnedState !== state || !code) {
          response.writeHead(400);
          response.end("Invalid OAuth callback.");
          finish(new Error("Google returned an invalid OAuth callback."));
          return;
        }
        replyLoopback(response, "Google authorization completed. You can close this window.");
        finish(null, { code, redirectUri: `http://127.0.0.1:${port}` });
      });
      let port = 0;
      const timer = setTimeout(() => finish(
        new Error("Google authorization timed out. Try connecting again."),
      ), 5 * 60_000);
      const finish = (error: Error | null, value?: { code: string; redirectUri: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (server.listening) server.close();
        if (error) reject(error);
        else if (value) resolve(value);
      };
      server.once("error", (error) => finish(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          finish(new Error("Could not open a localhost OAuth callback."));
          return;
        }
        port = address.port;
        const redirectUri = `http://127.0.0.1:${port}`;
        const url = new URL(GOOGLE_AUTH_URL);
        url.searchParams.set("client_id", clientId);
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("scope", scopes.join(" "));
        url.searchParams.set("state", state);
        url.searchParams.set("code_challenge", challenge);
        url.searchParams.set("code_challenge_method", "S256");
        url.searchParams.set("access_type", "offline");
        url.searchParams.set("prompt", "consent");
        void this.runtime.openExternal(url.toString()).catch((error: unknown) => {
          finish(error instanceof Error ? error : new Error("Could not open Google authorization."));
        });
      });
    });
  }
}

function isStoredGoogleTokens(value: unknown): value is StoredGoogleTokens {
  return isRecord(value) &&
    value.version === 1 &&
    typeof value.accessToken === "string" &&
    (value.refreshToken === null || typeof value.refreshToken === "string") &&
    typeof value.expiresAt === "number" &&
    (value.accountEmail === null || typeof value.accountEmail === "string") &&
    Array.isArray(value.scopes) &&
    value.scopes.every((scope) => typeof scope === "string");
}

function isNotFoundError(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function base64Url(value: Buffer | Uint8Array): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function extractEmailAddresses(value: string): string[] {
  return value.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+/gi) ?? [];
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim().slice(0, 998);
}

export function encodeRfc2047HeaderValue(value: string): string {
  const clean = sanitizeHeaderValue(value);
  if (!clean || !/[^\x20-\x7E]/.test(clean)) return clean;
  const chunks: string[] = [];
  let current = "";
  for (const char of clean) {
    const next = current + char;
    if (Buffer.byteLength(next, "utf8") > 42 && current) {
      chunks.push(`=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`);
      current = char;
    } else {
      current = next;
    }
  }
  if (current) {
    chunks.push(`=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`);
  }
  return chunks.join("\r\n ");
}

export function buildRawGmailDraft(options: {
  to: string[];
  subject: string;
  body: string;
  extraHeaders?: string[];
}): string {
  const cleanAddresses = options.to
    .map((item) => sanitizeHeaderValue(item))
    .filter(Boolean);
  const encodedSubject = encodeRfc2047HeaderValue(options.subject);
  const normalizedBody = options.body.trim().replace(/\r\n|\r|\n/g, "\r\n");
  const mimeHeaders = [
    ...(cleanAddresses.length > 0 ? [`To: ${cleanAddresses.join(", ")}`] : []),
    `Subject: ${encodedSubject}`,
    ...(options.extraHeaders ?? []).map((header) => sanitizeHeaderValue(header)).filter(Boolean),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  return base64Url(Buffer.from(`${mimeHeaders.join("\r\n")}\r\n\r\n${normalizedBody}`, "utf8"));
}

interface JsonResponse {
  ok: boolean;
  status: number;
  payload: unknown;
}

async function googleRequest(
  fetcher: GoogleIntegrationRuntime["fetch"],
  url: string,
  accessToken: string,
  init: RequestInit = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<JsonResponse> {
  return requestJson(
    fetcher,
    url,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(init.headers instanceof Headers
          ? Object.fromEntries(init.headers.entries())
          : init.headers as Record<string, string> | undefined),
      },
    },
    timeoutMs,
  );
}

function logGoogleHttpFailure(url: string, status: number | string, reason: string | null): void {
  let path = "/unknown";
  try {
    path = new URL(url).pathname;
  } catch {
    path = "/invalid-url";
  }
  console.error("[Voxly] Google API request failed", {
    path,
    status,
    reason,
  });
}

async function requestJson(
  fetcher: GoogleIntegrationRuntime["fetch"],
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<JsonResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, { ...init, signal: controller.signal });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const reason = extractGoogleErrorReasons(payload)[0] ?? null;
      logGoogleHttpFailure(url, response.status, reason);
    }
    return { ok: response.ok, status: response.status, payload };
  } catch (error) {
    const aborted = controller.signal.aborted;
    logGoogleHttpFailure(url, aborted ? "timeout" : "network", aborted ? "TIMEOUT" : "NETWORK_ERROR");
    if (aborted) throw new GoogleApiError("no_connection", "No connection", 0, "TIMEOUT", { cause: error });
    throw new GoogleApiError("no_connection", "No connection", 0, "NETWORK_ERROR", { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

function googleOAuthError(status: number, payload: unknown): Error {
  if (status === 429) return new Error("Google OAuth is rate-limited. Try again later.");
  if (isRecord(payload) && typeof payload.error_description === "string") {
    return new Error(`Google OAuth: ${payload.error_description}`);
  }
  if (isRecord(payload) && typeof payload.error === "string") {
    return new Error(`Google OAuth: ${payload.error}`);
  }
  return new Error(`Google OAuth failed with status ${status}.`);
}

function googleReconnectError(): Error {
  return new Error("Google access expired. Reconnect Google in Settings.");
}

function replyLoopback(response: ServerResponse, message: string): void {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><html><body><p>${message}</p></body></html>`);
}
