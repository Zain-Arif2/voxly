# MCP setup

Voxly uses the official `@modelcontextprotocol/sdk` client over stdio.

## Official server presets

Open **Meetings → Connections** and select **Official servers**. Voxly adds:

- **Official Filesystem** using `npx` and `@modelcontextprotocol/server-filesystem`
- **Official Time** using `uvx mcp-server-time`
- **Official Slack** when both `SLACK_BOT_TOKEN` and `SLACK_TEAM_ID` are configured in the main-process `.env`. `SLACK_CHANNEL_IDS` is optional and can restrict exposed channels.

Before connecting, confirm that the external launcher is available:

- Node.js includes `npx` on Windows as `npx.cmd`.
- Install a maintained Python package runner such as `uv` if you want the time server.
- Configure a Slack bot token and team ID if you want the Slack preset. Voxly encrypts these values with Windows secure storage; do not commit real credentials to `.env.example`.
- After rotating Slack credentials, remove the saved **Official Slack** preset and select **Official servers** again to replace its encrypted environment.

The filesystem preset is restricted to `docs/mcp-sandbox`. In development, this resolves inside the project. In packaged builds, it resolves to Voxly's user-data directory so the sandbox remains writable and is not placed inside read-only `app.asar`.

The MCP SDK launches stdio servers without a shell. On Windows, Voxly uses `cmd.exe` to invoke `npx.cmd` because `.cmd` files cannot be spawned directly by Node's shell-free process API.

Every server connection and tool call requires confirmation. Write or destructive tools show a separate approval prompt with tool arguments.

## Groq tool calling

Set `GROQ_API_KEY` in the main-process `.env`. Optional model keys are:

- `GROQ_CHAT_MODEL` (default: `llama-3.3-70b-versatile`)
- `GROQ_FALLBACK_CHAT_MODEL` (default: `openai/gpt-oss-20b`)

The assistant sends connected tool schemas and the conversation to Groq only after the existing voice/audio/Groq approval flow. Groq can request MCP tools, but Voxly still requires user confirmation before each write-capable tool call.

Tool names, arguments, results, server failures, malformed calls, and cancellations remain visible in the MCP tool panel.
