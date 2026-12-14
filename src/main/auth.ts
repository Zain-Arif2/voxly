import { createHash, randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { GoogleAuthSession } from "../shared/contracts";
import type { LocalSqliteStore } from "./store";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const REQUEST_TIMEOUT_MS = 30_000;

interface StoredAuthSession extends GoogleAuthSession {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  version: 1;
}

export interface GoogleAuthRuntime {
  safeStorage: {
    isAsyncEncryptionAvailable(): Promise<boolean>;
    encryptStringAsync(value: string): Promise<Uint8Array>;
    decryptStringAsync(value: Uint8Array): Promise<{ result: string }>;
  };
  openExternal(url: string): Promise<void>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  now(): number;
}

export class GoogleAuthService {
  private readonly store: LocalSqliteStore;
  private readonly runtime: GoogleAuthRuntime;

  constructor(store: LocalSqliteStore, runtime: GoogleAuthRuntime) {
    this.store = store;
    this.runtime = runtime;
  }

  async getSession(): Promise<GoogleAuthSession | null> {
    const stored = await this.loadSession();
    if (!stored) return null;
    const refreshed = this.runtime.now() >= stored.expiresAt - 60_000
      ? await this.refreshSession(stored)
      : stored;
    return { email: refreshed.email, name: refreshed.name };
  }

  async connect(): Promise<GoogleAuthSession> {
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
    if (!clientId) {
      throw new Error("GOOGLE_OAUTH_CLIENT_ID is missing. Add it to the main-process .env and restart Voxly.");
    }

    const verifier = base64Url(randomBytes(32));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const state = base64Url(randomBytes(24));
    const result = await this.runLoopbackAuthorization(clientId, state, challenge);
    const body = new URLSearchParams({
      code: result.code,
      client_id: clientId,
      redirect_uri: result.redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    });
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (clientSecret) body.set("client_secret", clientSecret);
    const response = await requestJson(this.runtime.fetch, GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) throw googleAuthError(response.status, response.payload);
    const token = readTokenResponse(response.payload, "Google did not return an access token.");
    const identity = await readGoogleIdentity(this.runtime.fetch, token.accessToken);
    const session: StoredAuthSession = {
      ...identity,
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      expiresAt: this.runtime.now() + token.expiresInMs,
      version: 1,
    };
    await this.saveSession(session);
    return identity;
  }

  async signOut(): Promise<{ revoked: boolean }> {
    let stored: StoredAuthSession | null;
    try {
      stored = await this.loadSession();
    } catch {
      await this.store.clearAuthSession();
      return { revoked: false };
    }
    await this.store.clearAuthSession();
    if (!stored?.accessToken) return { revoked: true };
    try {
      const response = await requestJson(
        this.runtime.fetch,
        GOOGLE_REVOKE_URL,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: stored.accessToken }),
        },
      );
      return { revoked: response.ok };
    } catch {
      return { revoked: false };
    }
  }

  private async loadSession(): Promise<StoredAuthSession | null> {
    const encryptedPayload = await this.store.getEncryptedAuthSession();
    if (!encryptedPayload) return null;
    if (!(await this.runtime.safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error("Secure storage is unavailable. The saved Google sign-in cannot be opened.");
    }
    let parsed: unknown;
    try {
      const decrypted = await this.runtime.safeStorage.decryptStringAsync(
        Buffer.from(encryptedPayload, "base64"),
      );
      parsed = JSON.parse(decrypted.result);
    } catch (error) {
      throw new Error("The encrypted Google sign-in could not be read.", { cause: error });
    }
    if (!isStoredAuthSession(parsed)) {
      throw new Error("The saved Google sign-in has an invalid format. Sign out and connect again.");
    }
    return parsed;
  }

  private async saveSession(session: StoredAuthSession): Promise<void> {
    if (!(await this.runtime.safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error("Secure storage is unavailable. Google sign-in cannot be saved.");
    }
    const encrypted = await this.runtime.safeStorage.encryptStringAsync(JSON.stringify(session));
    await this.store.saveEncryptedAuthSession(Buffer.from(encrypted).toString("base64"));
  }

  private async refreshSession(
    stored: StoredAuthSession,
  ): Promise<StoredAuthSession> {
    if (!stored.refreshToken) {
      throw new Error("Google sign-in expired. Sign in again to continue.");
    }
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
    if (!clientId) throw new Error("GOOGLE_OAUTH_CLIENT_ID is missing.");
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    const body = new URLSearchParams({
      refresh_token: stored.refreshToken,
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
      if (response.status === 400 || response.status === 401) {
        await this.store.clearAuthSession();
        throw new Error("Google sign-in expired or was revoked. Sign in again to continue.");
      }
      throw googleAuthError(response.status, response.payload);
    }
    const token = readTokenResponse(response.payload, "Google did not refresh the sign-in token.");
    const refreshed: StoredAuthSession = {
      ...stored,
      accessToken: token.accessToken,
      refreshToken: token.refreshToken ?? stored.refreshToken,
      expiresAt: this.runtime.now() + token.expiresInMs,
    };
    await this.saveSession(refreshed);
    return refreshed;
  }

  private runLoopbackAuthorization(
    clientId: string,
    state: string,
    challenge: string,
  ): Promise<{ code: string; redirectUri: string }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let port = 0;
      const finish = (error: Error | null, value?: { code: string; redirectUri: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (server.listening) server.close();
        if (error) reject(error);
        else if (value) resolve(value);
      };
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const error = url.searchParams.get("error");
        if (error) {
          replyLoopback(response, "Voxly could not complete Google sign-in.");
          finish(new Error(`Google sign-in failed: ${error}.`));
          return;
        }
        const code = url.searchParams.get("code");
        if (url.pathname !== "/" || url.searchParams.get("state") !== state || !code) {
          response.writeHead(400);
          response.end("Invalid OAuth callback.");
          finish(new Error("Google returned an invalid sign-in callback."));
          return;
        }
        replyLoopback(response, "Google sign-in completed. You can close this window.");
        finish(null, { code, redirectUri: `http://127.0.0.1:${port}` });
      });
      const timer = setTimeout(
        () => finish(new Error("Google sign-in timed out. Try again.")),
        5 * 60_000,
      );
      server.once("error", (error) => finish(error));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          finish(new Error("Could not open the localhost Google sign-in callback."));
          return;
        }
        port = address.port;
        const redirectUri = `http://127.0.0.1:${port}`;
        const url = new URL(GOOGLE_AUTH_URL);
        url.searchParams.set("client_id", clientId);
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("scope", "openid email profile");
        url.searchParams.set("state", state);
        url.searchParams.set("code_challenge", challenge);
        url.searchParams.set("code_challenge_method", "S256");
        url.searchParams.set("access_type", "offline");
        url.searchParams.set("prompt", "consent");
        void this.runtime.openExternal(url.toString()).catch((error: unknown) => {
          finish(error instanceof Error ? error : new Error("Could not open Google sign-in."));
        });
      });
    });
  }
}

async function readGoogleIdentity(
  fetcher: GoogleAuthRuntime["fetch"],
  accessToken: string,
): Promise<GoogleAuthSession> {
  const response = await requestJson(fetcher, GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw googleAuthError(response.status, response.payload);
  if (!isRecord(response.payload) || response.payload.email_verified !== true) {
    throw new Error("Google did not return a verified account email.");
  }
  const email = response.payload.email;
  const name = response.payload.name;
  if (typeof email !== "string" || !email.trim() || typeof name !== "string" || !name.trim()) {
    throw new Error("Google returned incomplete profile information.");
  }
  return { email: email.trim(), name: name.trim() };
}

function readTokenResponse(payload: unknown, missingTokenMessage: string): {
  accessToken: string;
  refreshToken: string | null;
  expiresInMs: number;
} {
  if (!isRecord(payload) || typeof payload.access_token !== "string" || !payload.access_token) {
    throw new Error(missingTokenMessage);
  }
  if (
    typeof payload.expires_in !== "number" ||
    !Number.isFinite(payload.expires_in) ||
    payload.expires_in <= 0
  ) {
    throw new Error("Google returned an invalid token expiry.");
  }
  return {
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null,
    expiresInMs: payload.expires_in * 1000,
  };
}

function isStoredAuthSession(value: unknown): value is StoredAuthSession {
  return isRecord(value) &&
    value.version === 1 &&
    typeof value.accessToken === "string" &&
    (value.refreshToken === null || typeof value.refreshToken === "string") &&
    typeof value.expiresAt === "number" &&
    typeof value.email === "string" &&
    typeof value.name === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function base64Url(value: Buffer | Uint8Array): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function googleAuthError(status: number, payload: unknown): Error {
  const details = isRecord(payload) && isRecord(payload.error)
    ? payload.error.message
    : isRecord(payload) ? payload.error_description : null;
  if (status === 429) return new Error("Google sign-in is being rate limited. Wait and try again.");
  if (status >= 500) return new Error("Google sign-in is temporarily unavailable. Try again later.");
  return new Error(
    typeof details === "string" && details.trim()
      ? `Google sign-in failed: ${details}`
      : `Google sign-in failed with HTTP ${status}.`,
  );
}

async function requestJson(
  fetcher: GoogleAuthRuntime["fetch"],
  url: string,
  init: RequestInit,
): Promise<{ ok: boolean; status: number; payload: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetcher(url, { ...init, signal: controller.signal });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    return { ok: response.ok, status: response.status, payload };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Google sign-in request timed out. Check your connection and try again.");
    }
    throw new Error("Could not reach Google sign-in. Check your connection and try again.", {
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }
}

function replyLoopback(response: ServerResponse, message: string): void {
  response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(message);
}
