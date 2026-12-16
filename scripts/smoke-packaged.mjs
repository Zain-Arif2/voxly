import assert from "node:assert/strict";
import { access, mkdtemp, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { _electron as electron } from "playwright";

const root = process.cwd();
const executablePath = resolve(root, "release", "win-unpacked", "Voxly.exe");
const smokeRoot = await mkdtemp(join(tmpdir(), "voxly-packaged-smoke-"));
const userDataPath = join(smokeRoot, "user-data");
let application;

async function waitForFile(path, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await access(path);
      return;
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Timed out waiting for packaged smoke-test file: ${path}`);
}

try {
  const env = { ...process.env, VOXYLY_SMOKE_USER_DATA: resolve(userDataPath) };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.GROQ_API_KEY;
  delete env.GROQ_CHAT_MODEL;
  delete env.GROQ_FALLBACK_CHAT_MODEL;
  delete env.GROQ_SHORTCUT_CHAT_MODEL;
  delete env.GOOGLE_OAUTH_CLIENT_ID;
  delete env.GOOGLE_OAUTH_CLIENT_SECRET;
  application = await electron.launch({
    executablePath,
    args: [],
    cwd: root,
    env,
    timeout: 30_000,
  });
  const page = await application.firstWindow({ timeout: 30_000 });
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(() => document.readyState === "complete");
  await waitForFile(join(userDataPath, "voxly.db"));
  const userEnvironment = join(userDataPath, ".env");
  await waitForFile(userEnvironment);
  const environmentStats = await stat(userEnvironment);
  assert.ok(environmentStats.isFile());
  assert.ok(environmentStats.size > 0, "the bundled configuration was copied to userData");
  assert.match(page.url(), /#\//, "the packaged Voxly window is visible");
  console.log(`PASS: packaged window opened; userData database and configuration exist (${environmentStats.size} bytes).`);
} finally {
  if (application) await application.close();
  await rm(smokeRoot, { recursive: true, force: true });
}
