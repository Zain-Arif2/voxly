import assert from "node:assert/strict";
import { access, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";

const require = createRequire(import.meta.url);
const asar = require("@electron/asar");
const root = process.cwd();
const resourcesPath = join(root, "release", "win-unpacked", "resources");
const archivePath = join(resourcesPath, "app.asar");
const sourceEnvironment = process.env.DEMO_ENV_PATH
  ? resolve(root, process.env.DEMO_ENV_PATH)
  : join(root, ".env");

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function isEnvironmentFile(path) {
  const filename = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  return filename === "bundled.env" || filename === ".env" || filename.startsWith(".env.");
}

const keyNames = new Set([
  "groq_api_key",
  "groq_chat_model",
  "groq_fallback_chat_model",
  "groq_shortcut_chat_model",
  "google_oauth_client_id",
  "google_oauth_client_secret",
  "slack_bot_token",
  "slack_team_id",
  "slack_channel_ids",
]);
function isKeyNameFile(path) {
  return keyNames.has(path.split(/[\\/]/).at(-1)?.toLowerCase() ?? "");
}

const expectedBundledEnvironment = await exists(sourceEnvironment);
assert.equal(await exists(archivePath), true, "normal app.asar exists");
const archiveFiles = asar.listPackage(archivePath).map((path) => path.replace(/^[/\\]+/, ""));
assert.deepEqual(archiveFiles.filter((path) => isEnvironmentFile(path) || isKeyNameFile(path)), [],
  "app.asar never contains environment or key-named files");

const archiveDirectories = new Set();
for (const path of archiveFiles) {
  const normalizedPath = path.replace(/\\/g, "/");
  const segments = normalizedPath.split("/");
  for (let index = 1; index < segments.length; index += 1) {
    archiveDirectories.add(segments.slice(0, index).join("/").toLowerCase());
  }
}
const credentialAssignment = /(?:^|[\r\n])\s*(?:GROQ_API_KEY|GROQ_CHAT_MODEL|GROQ_FALLBACK_CHAT_MODEL|GROQ_SHORTCUT_CHAT_MODEL|GOOGLE_OAUTH_CLIENT_ID|GOOGLE_OAUTH_CLIENT_SECRET|SLACK_BOT_TOKEN|SLACK_TEAM_ID|SLACK_CHANNEL_IDS)\s*=\s*['"]?[^\s'"\r\n]+/m;
const credentialLikeValue = /(?:gsk_[A-Za-z0-9_-]{20,}|GOCSPX-[A-Za-z0-9_-]{20,})/;
for (const path of archiveFiles.filter((entry) =>
  /\.(?:c?js|mjs|json)$/i.test(entry) &&
  !archiveDirectories.has(entry.replace(/\\/g, "/").toLowerCase()),
)) {
  const content = asar.extractFile(archivePath, path).toString("utf8");
  assert.equal(credentialAssignment.test(content), false, "app.asar contains no environment assignments");
  assert.equal(credentialLikeValue.test(content), false, "app.asar contains no credential-shaped values");
}

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const resourceFiles = await listFiles(resourcesPath);
const bundledResource = join(resourcesPath, "bundled.env");
assert.equal(
  await exists(bundledResource),
  expectedBundledEnvironment,
  "resources/bundled.env is present only when a local environment file was available",
);
const unexpectedEnvironmentFiles = resourceFiles
  .filter((path) => isEnvironmentFile(path) || isKeyNameFile(path))
  .filter((path) => resolve(path) !== resolve(bundledResource));
assert.deepEqual(
  unexpectedEnvironmentFiles.map((path) => relative(resourcesPath, path)),
  [],
  "resources contains no unexpected environment files",
);

console.log("PASS: app.asar contains no environment files, environment assignments, or credential-shaped values.");
console.log(`PASS: resources/bundled.env ${expectedBundledEnvironment ? "is present" : "is absent"} as expected.`);
