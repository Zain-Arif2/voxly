import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({
  name: "Voxly E2E MCP",
  version: "1.0.0",
});

server.tool(
  "read_status",
  "Returns a read-only status value for E2E verification.",
  {},
  { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  async () => ({
    content: [{ type: "text", text: "Voxly MCP E2E server is ready." }],
  }),
);

server.tool(
  "write_note",
  "Writes a note only to the caller-provided local sandbox path.",
  {
    path: z.string().describe("Relative path inside the E2E sandbox."),
    text: z.string().describe("Note text."),
  },
  { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  async ({ path, text }) => {
    if (typeof path !== "string" || typeof text !== "string") {
      throw new Error("path and text must be strings.");
    }
    const normalized = path.replace(/\\/g, "/");
    if (!/^[A-Za-z0-9_.-]+\.txt$/.test(normalized) || normalized.includes("..")) {
      throw new Error("Only a simple .txt filename is allowed.");
    }
    const fs = await import("node:fs/promises");
    const sandbox = process.env.VOXLY_MCP_E2E_SANDBOX;
    if (!sandbox) throw new Error("Voxly MCP E2E sandbox is not configured.");
    await fs.mkdir(sandbox, { recursive: true });
    await fs.writeFile(`${sandbox}/${normalized}`, text, "utf8");
    return {
      content: [{ type: "text", text: `Wrote ${normalized} in the local E2E sandbox.` }],
    };
  },
);

await server.connect(new StdioServerTransport());
