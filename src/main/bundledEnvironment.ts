import { constants } from "node:fs";
import { access, copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function installBundledEnvironment(
  resourcesPath: string,
  userDataPath: string,
): Promise<boolean> {
  const bundledPath = join(resourcesPath, "bundled.env");
  try {
    await access(bundledPath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }

  await mkdir(userDataPath, { recursive: true });
  try {
    await copyFile(bundledPath, join(userDataPath, ".env"), constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      return false;
    }
    throw error;
  }
}
