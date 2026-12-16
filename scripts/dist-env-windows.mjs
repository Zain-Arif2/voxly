import { constants } from "node:fs";
import { access, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

if (process.platform !== "win32") {
  throw new Error("Windows packaging requires Windows.");
}

const root = process.cwd();
const target = process.argv[2] ?? "nsis";
if (!["nsis", "dir"].includes(target)) {
  throw new Error("Windows packaging target must be 'nsis' or 'dir'.");
}
const buildDirectory = join(root, ".build-env");
const bundledEnvironment = join(buildDirectory, "bundled.env");
const builderConfig = join(buildDirectory, "electron-builder.yml");
let createdBuildDirectory = false;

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

try {
  await mkdir(buildDirectory);
  createdBuildDirectory = true;
  const sourceEnvironment = process.env.DEMO_ENV_PATH
    ? resolve(root, process.env.DEMO_ENV_PATH)
    : join(root, ".env");
  const hasEnvironment = await exists(sourceEnvironment);
  let baseConfiguration = await readFile(join(root, "electron-builder.yml"), "utf8");

  if (hasEnvironment) {
    await copyFile(sourceEnvironment, bundledEnvironment, constants.COPYFILE_EXCL);
    const yamlPath = JSON.stringify(bundledEnvironment.replace(/\\/g, "/"));
    baseConfiguration += `\nextraResources:\n  - from: ${yamlPath}\n    to: bundled.env\n`;
  } else {
    console.log("No local .env found; building an installer without bundled configuration.");
  }

  await writeFile(builderConfig, baseConfiguration, "utf8");
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts", "dist-windows.mjs"), target, join(".build-env", "electron-builder.yml")],
    { cwd: root, stdio: "inherit", windowsHide: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  if (createdBuildDirectory) {
    await rm(buildDirectory, { recursive: true, force: true });
  }
}
