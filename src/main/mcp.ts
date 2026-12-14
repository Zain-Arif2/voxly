import { app, safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import type {
  McpServerInfo,
  McpServerInput,
  McpToolCallResult,
  McpToolDescriptor,
} from "../shared/contracts";
import { LocalSqliteStore, type StoredMcpServer } from "./store";

const MAX_TOOLS_PER_SERVER = 200;
const MAX_ARGUMENT_BYTES = 64_000;

interface ActiveConnection {
  client: Client;
  transport: StdioClientTransport;
  tools: McpToolDescriptor[];
}

export class McpClientManager {
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly connecting = new Map<string, Promise<McpServerInfo>>();
  private readonly errors = new Map<string, string>();

  constructor(private readonly store: LocalSqliteStore) {}

  async configureOfficialServers(): Promise<McpServerInfo[]> {
    const sandboxRoot = app.isPackaged ? app.getPath("userData") : app.getAppPath();
    const sandbox = resolve(sandboxRoot, "docs", "mcp-sandbox");
    await mkdir(sandbox, { recursive: true });
    const npx = createNpxCommand();
    const uvx = process.platform === "win32" ? "uvx.exe" : "uvx";
    const presets: McpServerInput[] = [
      {
        name: "Official Filesystem",
        command: npx.command,
        args: npx.args(["@modelcontextprotocol/server-filesystem", sandbox]),
        environment: {},
      },
      {
        name: "Official Time",
        command: uvx,
        args: ["mcp-server-time"],
        environment: {},
      },
    ];
    const slackToken = process.env.SLACK_BOT_TOKEN?.trim() ?? "";
    const slackTeamId = process.env.SLACK_TEAM_ID?.trim() ?? "";
    if (Boolean(slackToken) !== Boolean(slackTeamId)) {
      throw new Error("Set both SLACK_BOT_TOKEN and SLACK_TEAM_ID to configure the official Slack MCP server.");
    }
    if (slackToken && slackTeamId) {
      presets.push({
        name: "Official Slack",
        command: npx.command,
        args: npx.args(["@modelcontextprotocol/server-slack"]),
        environment: {
          SLACK_BOT_TOKEN: slackToken,
          SLACK_TEAM_ID: slackTeamId,
          ...(process.env.SLACK_CHANNEL_IDS?.trim()
            ? { SLACK_CHANNEL_IDS: process.env.SLACK_CHANNEL_IDS.trim() }
            : {}),
        },
      });
    }
    const existing = await this.listServers();
    const configured: McpServerInfo[] = [];
    for (const preset of presets) {
      const duplicate = existing.find((server) => server.name === preset.name);
      if (duplicate) {
        configured.push(duplicate);
        continue;
      }
      configured.push(await this.addServer(preset));
    }
    return configured;
  }

  async getConnectedToolCatalog(): Promise<Array<{
    serverId: string;
    serverName: string;
    tool: McpToolDescriptor;
    functionName: string;
  }>> {
    const servers = await this.listServers();
    const serverNames = new Map(servers.map((server) => [server.id, server.name]));
    const catalog: Array<{
      serverId: string;
      serverName: string;
      tool: McpToolDescriptor;
      functionName: string;
    }> = [];
    for (const [serverId, connection] of this.connections) {
      const serverName = serverNames.get(serverId) ?? "MCP server";
      for (const tool of connection.tools) {
        catalog.push({
          serverId,
          serverName,
          tool,
          functionName: createGroqToolName(serverId, tool.name),
        });
      }
    }
    return catalog;
  }

  async getServerName(serverId: string): Promise<string> {
    const server = await this.getServer(serverId);
    return server.name;
  }

  async listServers(): Promise<McpServerInfo[]> {
    const servers = await this.store.getMcpServers();
    return servers.map((server) => this.toInfo(server));
  }

  async addServer(input: McpServerInput): Promise<McpServerInfo> {
    validateServerInput(input);
    const environmentKeys = Object.keys(input.environment);
    let encryptedEnvironment: string | null = null;
    if (environmentKeys.length > 0) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        throw new Error("Secure storage is unavailable. Remove environment values and configure secrets in your operating system instead.");
      }
      encryptedEnvironment = (await safeStorage
        .encryptStringAsync(JSON.stringify(input.environment)))
        .toString("base64");
    }
    const server: StoredMcpServer = {
      id: `mcp-${randomUUID()}`,
      name: input.name.trim(),
      command: input.command.trim(),
      args: input.args,
      environmentKeys,
      encryptedEnvironment,
    };
    await this.store.saveMcpServer(server);
    return this.toInfo(server);
  }

  async connectServer(id: string): Promise<McpServerInfo> {
    const pending = this.connecting.get(id);
    if (pending) return pending;
    const operation = this.startServerConnection(id);
    this.connecting.set(id, operation);
    try {
      return await operation;
    } finally {
      if (this.connecting.get(id) === operation) this.connecting.delete(id);
    }
  }

  private async startServerConnection(id: string): Promise<McpServerInfo> {
    const server = await this.getServer(id);
    const existing = this.connections.get(id);
    if (existing) return this.toInfo(server);
    this.errors.delete(id);

    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: {
        ...getDefaultEnvironment(),
        ...await this.decryptEnvironment(server),
      },
      stderr: "inherit",
    });
    const client = new Client({ name: "Voxly", version: app.getVersion() });
    transport.onclose = () => {
      if (!this.connections.has(id)) return;
      this.connections.delete(id);
      this.errors.set(id, "The MCP server closed its connection.");
    };

    try {
      await client.connect(transport, { timeout: 15_000 });
      const { tools } = await client.listTools({}, { timeout: 15_000 });
      if (tools.length > MAX_TOOLS_PER_SERVER) {
        throw new Error(`This server exposes ${tools.length} tools; Voxly supports up to ${MAX_TOOLS_PER_SERVER} per server.`);
      }
      const mappedTools = tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema,
        annotations: tool.annotations
          ? {
              readOnlyHint: tool.annotations.readOnlyHint,
              destructiveHint: tool.annotations.destructiveHint,
              idempotentHint: tool.annotations.idempotentHint,
              openWorldHint: tool.annotations.openWorldHint,
            }
          : undefined,
      }));
      this.connections.set(id, { client, transport, tools: mappedTools });
      return this.toInfo(server);
    } catch (error) {
      const message = errorMessage(error, "Could not connect to the MCP server.");
      await client.close().catch((closeError: unknown) => {
        console.error("Could not close the failed MCP connection.", closeError);
      });
      this.errors.set(id, message);
      throw new Error(message, { cause: error });
    }
  }

  async disconnectServer(id: string): Promise<void> {
    const connection = this.connections.get(id);
    if (!connection) return;
    this.connections.delete(id);
    try {
      await connection.client.close();
      this.errors.delete(id);
    } catch (error) {
      const message = errorMessage(error, "Could not close the MCP server connection.");
      this.errors.set(id, message);
      throw new Error(message, { cause: error });
    }
  }

  async removeServer(id: string): Promise<void> {
    await this.disconnectServer(id);
    await this.store.removeMcpServer(id);
    this.errors.delete(id);
  }

  async callTool(
    serverId: string,
    toolName: string,
    arguments_: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    const connection = this.connections.get(serverId);
    if (!connection) throw new Error("Connect to this MCP server before running its tools.");
    const tool = connection.tools.find((candidate) => candidate.name === toolName);
    if (!tool) throw new Error("That MCP tool is not available on the selected server.");
    const serializedArguments = JSON.stringify(arguments_);
    if (Buffer.byteLength(serializedArguments, "utf8") > MAX_ARGUMENT_BYTES) {
      throw new Error("Tool arguments are too large. Keep them under 64 KB.");
    }

    const result = await connection.client.callTool(
      { name: toolName, arguments: arguments_ },
      undefined,
      { timeout: 60_000 },
    );
    const sections: string[] = [];
    if ("content" in result && Array.isArray(result.content)) {
      for (const item of result.content) {
        if (item.type === "text") sections.push(item.text.slice(0, 20_000));
        else sections.push(`[${item.type} content omitted from the text preview]`);
      }
    }
    if ("structuredContent" in result && result.structuredContent !== undefined) {
      sections.push(JSON.stringify(result.structuredContent, null, 2).slice(0, 20_000));
    }
    return {
      text: sections.join("\n\n") || "The MCP tool returned no displayable content.",
      isError: "isError" in result && result.isError === true,
      serverName: (await this.getServer(serverId)).name,
      arguments: arguments_,
    };
  }

  private async getServer(id: string): Promise<StoredMcpServer> {
    if (!id || id.length > 100) throw new Error("The MCP server identifier is invalid.");
    const servers = await this.store.getMcpServers();
    const server = servers.find((item) => item.id === id);
    if (!server) throw new Error("The configured MCP server was not found.");
    return server;
  }

  private async decryptEnvironment(server: StoredMcpServer): Promise<Record<string, string>> {
    if (!server.encryptedEnvironment) return {};
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error("Secure storage is unavailable; this server's saved credentials cannot be read.");
    }
    try {
      const { result } = await safeStorage.decryptStringAsync(
        Buffer.from(server.encryptedEnvironment, "base64"),
      );
      const parsed: unknown = JSON.parse(result);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.values(parsed).some((value) => typeof value !== "string")
      ) {
        throw new Error("The saved MCP environment has an invalid shape.");
      }
      return parsed as Record<string, string>;
    } catch (error) {
      throw new Error("Could not decrypt this MCP server's saved credentials.", { cause: error });
    }
  }

  private toInfo(server: StoredMcpServer): McpServerInfo {
    const connection = this.connections.get(server.id);
    return {
      id: server.id,
      name: server.name,
      command: server.command,
      args: [...server.args],
      environmentKeys: [...server.environmentKeys],
      connected: Boolean(connection),
      tools: connection?.tools ?? [],
      error: this.errors.get(server.id) ?? null,
    };
  }
}

function createNpxCommand(): {
  command: string;
  args: (packageAndArguments: string[]) => string[];
} {
  if (process.platform !== "win32") {
    return { command: "npx", args: (items) => ["-y", ...items] };
  }
  const command = process.env.ComSpec?.trim() || "cmd.exe";
  return {
    command,
    args: (items) => [
      "/d",
      "/s",
      "/c",
      `npx.cmd -y ${items.map(quoteCmdArgument).join(" ")}`,
    ],
  };
}

function quoteCmdArgument(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function validateServerInput(input: McpServerInput): void {
  if (
    !input ||
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 100 ||
    typeof input.command !== "string" ||
    !input.command.trim() ||
    input.command.length > 500 ||
    !Array.isArray(input.args) ||
    input.args.length > 50 ||
    input.args.some((argument) => typeof argument !== "string" || argument.length > 4_000)
  ) {
    throw new Error("Enter a server name, executable command, and valid argument list.");
  }
  if (
    typeof input.environment !== "object" ||
    input.environment === null ||
    Array.isArray(input.environment) ||
    Object.keys(input.environment).length > 50
  ) {
    throw new Error("MCP environment variables must be a JSON object with at most 50 entries.");
  }
  let totalEnvironmentBytes = 0;
  for (const [key, value] of Object.entries(input.environment)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string") {
      throw new Error("MCP environment variables must use valid names and string values.");
    }
    totalEnvironmentBytes += Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8");
  }
  if (totalEnvironmentBytes > 32_000) {
    throw new Error("MCP environment variables are too large.");
  }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function createGroqToolName(serverId: string, toolName: string): string {
  const normalized = `${serverId}_${toolName}`
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 64);
  return normalized || "mcp_tool";
}

