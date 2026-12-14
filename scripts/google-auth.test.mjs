import assert from "node:assert/strict";
import test from "node:test";
import { get as httpGet } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GoogleAuthService } from "../src/main/auth.ts";
import { LocalSqliteStore } from "../src/main/store.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const previousClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
const previousClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
process.env.GOOGLE_OAUTH_CLIENT_ID = "voxly-mocked-client.apps.googleusercontent.com";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "voxly-mocked-client-secret";

test.after(() => {
  if (previousClientId === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  else process.env.GOOGLE_OAUTH_CLIENT_ID = previousClientId;
  if (previousClientSecret === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  else process.env.GOOGLE_OAUTH_CLIENT_SECRET = previousClientSecret;
});

function createHarness({ userinfoStatus = 200, tokenError, store: suppliedStore } = {}) {
  let now = 1_000_000;
  const calls = [];
  const memoryStore = {
    encryptedPayload: null,
    async getEncryptedAuthSession() {
      return this.encryptedPayload;
    },
    async saveEncryptedAuthSession(payload) {
      this.encryptedPayload = payload;
    },
    async clearAuthSession() {
      this.encryptedPayload = null;
    },
  };
  const store = suppliedStore ?? memoryStore;
  const key = Buffer.from("voxly-test-safe-storage-key");
  const safeStorage = {
    async isAsyncEncryptionAvailable() {
      return true;
    },
    async encryptStringAsync(value) {
      return Buffer.from([...Buffer.from(value)].map((byte, index) => byte ^ key[index % key.length]));
    },
    async decryptStringAsync(value) {
      const decoded = Buffer.from(value).map((byte, index) => byte ^ key[index % key.length]);
      return { result: decoded.toString("utf8") };
    },
  };
  const openExternal = async (value) => {
    const url = new URL(value);
    assert.equal(url.searchParams.get("scope"), "openid email profile");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.ok(url.searchParams.get("code_challenge"));
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    await new Promise((resolve, reject) => {
      httpGet(`${redirectUri}/?code=mock-code&state=${encodeURIComponent(state)}`, (response) => {
        response.resume();
        response.on("end", resolve);
      }).on("error", reject);
    });
  };
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url === TOKEN_URL) {
      const params = new URLSearchParams(init.body);
      if (tokenError) {
        return Response.json(
          { error: "invalid_request", error_description: tokenError },
          { status: 400 },
        );
      }
      if (params.get("grant_type") === "authorization_code") {
        assert.equal(params.get("code"), "mock-code");
        assert.ok(params.get("code_verifier"));
        assert.equal(params.get("client_secret"), "voxly-mocked-client-secret");
        return Response.json({
          access_token: "mock-access-token",
          refresh_token: "mock-refresh-token",
          expires_in: 3600,
        });
      }
      assert.equal(params.get("grant_type"), "refresh_token");
      assert.equal(params.get("refresh_token"), "mock-refresh-token");
      assert.equal(params.get("client_secret"), "voxly-mocked-client-secret");
      return Response.json({ access_token: "refreshed-access-token", expires_in: 3600 });
    }
    if (url === USERINFO_URL) {
      return Response.json(
        userinfoStatus === 200
          ? { email: "voxly.user@example.test", email_verified: true, name: "Voxly User" }
          : { error: { message: "Profile access denied" } },
        { status: userinfoStatus },
      );
    }
    if (url === REVOKE_URL) {
      assert.equal(new URLSearchParams(init.body).get("token"), "refreshed-access-token");
      return new Response(null, { status: 200 });
    }
    throw new Error(`Unexpected mocked Google URL: ${url}`);
  };
  const service = new GoogleAuthService(store, {
    safeStorage,
    openExternal,
    fetch,
    now: () => now,
  });
  return {
    service,
    store,
    calls,
    advanceTime(milliseconds) {
      now += milliseconds;
    },
    createService() {
      return new GoogleAuthService(store, { safeStorage, openExternal, fetch, now: () => now });
    },
  };
}

test("Google PKCE sign-in persists encrypted session, refreshes it, restores it, and signs out", async () => {
  const harness = createHarness();
  const identity = await harness.service.connect();
  assert.deepEqual(identity, {
    email: "voxly.user@example.test",
    name: "Voxly User",
  });
  assert.ok(harness.store.encryptedPayload);
  assert.ok(!harness.store.encryptedPayload.includes("mock-access-token"));

  harness.advanceTime(3_600_000);
  assert.deepEqual(await harness.createService().getSession(), identity);
  assert.ok(harness.calls.some(({ url }) => url === TOKEN_URL));

  assert.deepEqual(await harness.service.signOut(), { revoked: true });
  assert.equal(harness.store.encryptedPayload, null);
});

test("Google profile errors are surfaced without persisting an incomplete session", async () => {
  const harness = createHarness({ userinfoStatus: 403 });
  await assert.rejects(harness.service.connect(), /Profile access denied/);
  assert.equal(harness.store.encryptedPayload, null);
});

test("Google token exchange errors preserve Google's OAuth description", async () => {
  const harness = createHarness({ tokenError: "client_secret is missing." });
  await assert.rejects(
    harness.service.connect(),
    /Google sign-in failed: client_secret is missing\./,
  );
  assert.equal(harness.store.encryptedPayload, null);
});

test("Google sign-in tokens persist encrypted in the SQLite auth_sessions table", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voxly-google-auth-"));
  const store = new LocalSqliteStore(directory);
  try {
    await store.initialize();
    const harness = createHarness({ store });
    await harness.service.connect();
    const encryptedPayload = await store.getEncryptedAuthSession();
    assert.ok(encryptedPayload);
    assert.ok(!encryptedPayload.includes("mock-access-token"));
    assert.deepEqual(await harness.createService().getSession(), {
      email: "voxly.user@example.test",
      name: "Voxly User",
    });

    const database = new DatabaseSync(join(directory, "voxly.db"), { readOnly: true });
    try {
      const row = database.prepare(
        "SELECT encrypted_payload FROM auth_sessions WHERE id = 'google'",
      ).get();
      assert.equal(row?.encrypted_payload, encryptedPayload);
    } finally {
      database.close();
    }

    await harness.service.signOut();
    assert.equal(await store.getEncryptedAuthSession(), null);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
