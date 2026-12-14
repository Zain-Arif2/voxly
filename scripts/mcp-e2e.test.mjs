import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";

test("connects to the real local Voxly MCP server and calls read/write tools", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "voxly-mcp-e2e-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("scripts/mcp-e2e-server.mjs")],
    env: {
      ...getDefaultEnvironment(),
      VOXLY_MCP_E2E_SANDBOX: sandbox,
    },
  });
  const client = new Client({ name: "Voxly E2E", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: 15_000 });
    const listed = await client.listTools({}, { timeout: 15_000 });
    assert.equal(listed.tools.some((tool) => tool.name === "read_status"), true);
    assert.equal(listed.tools.some((tool) => tool.name === "write_note"), true);

    const readResult = await client.callTool(
      { name: "read_status", arguments: {} },
      undefined,
      { timeout: 15_000 },
    );
    assert.equal(readResult.isError, undefined);
    assert.match(JSON.stringify(readResult.content), /Voxly MCP E2E server is ready/);

    const writeResult = await client.callTool(
      {
        name: "write_note",
        arguments: { path: "verification.txt", text: "E2E local write" },
      },
      undefined,
      { timeout: 15_000 },
    );
    assert.equal(writeResult.isError, undefined);
    assert.equal(await readFile(join(sandbox, "verification.txt"), "utf8"), "E2E local write");
  } finally {
    await client.close().catch(() => {});
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("rejects invalid arguments and malformed write paths", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("scripts/mcp-e2e-server.mjs")],
    env: getDefaultEnvironment(),
  });
  const client = new Client({ name: "Voxly E2E Invalid", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: 15_000 });
    const result = await client.callTool(
      { name: "write_note", arguments: { path: "../outside.txt", text: "blocked" } },
      undefined,
      { timeout: 15_000 },
    );
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /simple \.txt filename|only a simple/i);
  } finally {
    await client.close().catch(() => {});
  }
});
