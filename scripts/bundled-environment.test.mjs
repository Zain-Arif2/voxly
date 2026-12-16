import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installBundledEnvironment } from "../src/main/bundledEnvironment.ts";

test("installs the bundled environment as bytes only when userData has no .env", async () => {
  const root = await mkdtemp(join(tmpdir(), "voxly-bundled-env-"));
  try {
    const resources = join(root, "resources");
    const userData = join(root, "user-data");
    await mkdir(resources);
    const fixture = Buffer.from("MOCK_CONFIG=value-for-test-only\n");
    await writeFile(join(resources, "bundled.env"), fixture);

    assert.equal(await installBundledEnvironment(resources, userData), true);
    assert.deepEqual(await readFile(join(userData, ".env")), fixture);
    assert.equal(await installBundledEnvironment(resources, userData), false);
    assert.deepEqual(await readFile(join(userData, ".env")), fixture);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not overwrite an existing userData .env and tolerates a normal package without a resource", async () => {
  const root = await mkdtemp(join(tmpdir(), "voxly-bundled-env-"));
  try {
    const resources = join(root, "resources");
    const userData = join(root, "user-data");
    await mkdir(resources);
    await mkdir(userData);
    const existing = Buffer.from("USER_CONFIG=keep-this-test-fixture\n");
    await writeFile(join(userData, ".env"), existing);
    await writeFile(join(resources, "bundled.env"), Buffer.from("BUNDLED_CONFIG=mock\n"));

    assert.equal(await installBundledEnvironment(resources, userData), false);
    assert.deepEqual(await readFile(join(userData, ".env")), existing);
    assert.equal(await installBundledEnvironment(join(root, "empty-resources"), userData), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
