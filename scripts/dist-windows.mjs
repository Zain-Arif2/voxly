import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const target = process.argv[2];
const configPath = process.argv[3];
if (process.platform !== "win32" || !["nsis", "dir"].includes(target)) {
  throw new Error("Windows packaging requires Windows and target 'nsis' or 'dir'.");
}

const root = process.cwd();
const run = (command, args, cwd = root) => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  return result.status === 0;
};

if (!run("cmd.exe", ["/d", "/s", "/c", "npm run build"])) process.exit(process.exitCode);

const listedDrives = spawnSync("subst.exe", [], { encoding: "utf8", windowsHide: true });
if (listedDrives.error) throw listedDrives.error;
const usedDrives = new Set([...listedDrives.stdout.matchAll(/([A-Z]):\\/g)].map((match) => match[1]));
const letter = [..."ZYXWVUTSRQP"].find((candidate) =>
  !usedDrives.has(candidate) && !existsSync(`${candidate}:\\`),
);
if (!letter) throw new Error("Could not find a free drive letter for native dependency rebuild.");

const drive = `${letter}:`;
if (!run("subst.exe", [drive, resolve(root)])) process.exit(process.exitCode);
try {
  const builder = `${drive}\\node_modules\\.bin\\electron-builder.cmd`;
  const configArg = configPath ? ` --config ${configPath}` : "";
  const packaged = run("cmd.exe", ["/d", "/s", "/c", `cd /d ${drive}\\ && ${builder} --win ${target}${configArg}`]);
  if (packaged) {
    run(process.execPath, [join(root, "scripts", "check-normal-package.mjs")]);
  }
} finally {
  run("subst.exe", [drive, "/d"]);
}
