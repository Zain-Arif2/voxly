import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, ChevronDown, ChevronRight, Plug, Plus, RefreshCw, ShieldAlert, Trash2, Unplug, Wrench } from "lucide-react";
import type { McpServerInfo, McpServerInput, McpToolCallResult } from "../../../shared/contracts";
import { mapErrorToToastMessage } from "../../../shared/toastErrors";
import { useToast } from "./ToastProvider";
import { SkeletonList } from "./Skeletons";

interface McpToolsPanelProps {
  onToolResult?: (toolName: string, result: McpToolCallResult) => void;
}

export function McpToolsPanel({ onToolResult }: McpToolsPanelProps) {
  const toast = useToast();
  const [servers, setServers] = useState<McpServerInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [serverName, setServerName] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("[]");
  const [environmentText, setEnvironmentText] = useState("{}");
  const [selectedTool, setSelectedTool] = useState<{ serverId: string; name: string } | null>(null);
  const [argumentsText, setArgumentsText] = useState("{}");
  const [running, setRunning] = useState(false);
  const [toolResult, setToolResult] = useState<{ name: string; result: McpToolCallResult } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setServers(await window.voxly.listMcpServers());
    } catch (cause) {
      console.error("Could not load MCP servers.", cause);
      toast.error(mapErrorToToastMessage(cause, "Could not load MCP servers."));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function addServer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const args: unknown = JSON.parse(argsText);
      const environment: unknown = JSON.parse(environmentText);
      if (!isStringArray(args)) {
        throw new Error("Arguments must be a JSON array of strings.");
      }
      if (!isStringRecord(environment)) {
        throw new Error("Environment must be a JSON object with string values.");
      }
      const input: McpServerInput = {
        name: serverName.trim(),
        command: command.trim(),
        args,
        environment,
      };
      setSaving(true);
      await window.voxly.addMcpServer(input);
      setServerName("");
      setCommand("");
      setArgsText("[]");
      setEnvironmentText("{}");
      setShowAdd(false);
      await refresh();
      toast.success("MCP server added");
    } catch (cause) {
      console.error("Could not save MCP server configuration.", cause);
      toast.error(mapErrorToToastMessage(cause, "Could not save MCP server configuration."));
    } finally {
      setSaving(false);
    }
  }

  async function connect(server: McpServerInfo) {
    try {
      await window.voxly.connectMcpServer(server.id);
      await refresh();
      toast.success(`${server.name} connected`);
    } catch (cause) {
      console.error(`Could not connect to MCP server "${server.name}".`, cause);
      toast.error(mapErrorToToastMessage(cause, `Could not connect to ${server.name}.`));
      await refresh();
    }
  }

  async function disconnect(server: McpServerInfo) {
    try {
      await window.voxly.disconnectMcpServer(server.id);
      await refresh();
      toast.info(`${server.name} disconnected`);
    } catch (cause) {
      console.error(`Could not disconnect MCP server "${server.name}".`, cause);
      toast.error(mapErrorToToastMessage(cause, `Could not disconnect ${server.name}.`));
    }
  }

  async function remove(server: McpServerInfo) {
    if (!window.confirm(`Remove the saved configuration for "${server.name}"?`)) return;
    try {
      await window.voxly.removeMcpServer(server.id);
      setSelectedTool((current) => current?.serverId === server.id ? null : current);
      await refresh();
      toast.info(`${server.name} removed`);
    } catch (cause) {
      console.error(`Could not remove MCP server "${server.name}".`, cause);
      toast.error(mapErrorToToastMessage(cause, `Could not remove ${server.name}.`));
    }
  }

  async function configureOfficialServers() {
    setSaving(true);
    try {
      await window.voxly.configureOfficialMcpServers();
      await refresh();
      toast.success("Official MCP servers configured");
    } catch (cause) {
      console.error("Could not configure official MCP servers.", cause);
      toast.error(mapErrorToToastMessage(cause, "Could not configure the official MCP servers."));
    } finally {
      setSaving(false);
    }
  }

  async function runTool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTool || running) return;
    setRunning(true);
    try {
      const parsed: unknown = JSON.parse(argumentsText);
      if (!isRecord(parsed)) {
        throw new Error("Tool arguments must be a JSON object.");
      }
      const result = await window.voxly.callMcpTool(
        selectedTool.serverId,
        selectedTool.name,
        parsed,
      );
      setToolResult({ name: selectedTool.name, result });
      if (!result.cancelled) onToolResult?.(selectedTool.name, result);
    } catch (cause) {
      console.error(`Could not run MCP tool "${selectedTool.name}".`, cause);
      toast.error(mapErrorToToastMessage(cause, "The MCP tool could not be run."));
    } finally {
      setRunning(false);
    }
  }

  return <section className="mcp-tools-panel">
    <div className="mcp-panel-heading">
      <div><span className="eyebrow">USER-CONFIGURED TOOLS</span><h2>MCP connections</h2><p>Connect trusted stdio servers. Each connection and tool call requires confirmation. Official Slack is added when its bot token and team ID are configured in the main-process .env.</p></div>
      <div className="mcp-panel-actions"><button className="icon-button" onClick={() => void refresh()} disabled={loading} aria-label="Refresh MCP servers"><RefreshCw size={15} /></button><button className="button button-secondary button-small" onClick={() => void configureOfficialServers()} disabled={saving}>Official servers</button><button className="button button-primary button-small" onClick={() => setShowAdd((value) => !value)}><Plus size={14} /> Add server</button></div>
    </div>
    <div className="inline-alert warning mcp-safety-note"><ShieldAlert size={15} /> A configured server can access its own connected services. Never connect a command or credentials you do not trust.</div>
    {showAdd && <form className="mcp-add-form card" onSubmit={(event) => void addServer(event)}>
      <div className="mcp-form-heading"><div><strong>New stdio server</strong><span>Commands run in the main process. Secret values are encrypted with Windows secure storage.</span></div><button type="button" className="icon-button subtle" onClick={() => setShowAdd(false)} aria-label="Close form"><ChevronDown size={16} /></button></div>
      <label>Server name<input value={serverName} onChange={(event) => setServerName(event.target.value)} placeholder="e.g. Google Workspace" maxLength={100} required /></label>
      <label>Command<input value={command} onChange={(event) => setCommand(event.target.value)} placeholder="npx" maxLength={500} required /></label>
      <label>Arguments (JSON array)<textarea value={argsText} onChange={(event) => setArgsText(event.target.value)} placeholder='["-y", "your-mcp-package"]' rows={2} spellCheck={false} /></label>
      <label>Environment variables (JSON object, optional)<input type="password" autoComplete="new-password" value={environmentText} onChange={(event) => setEnvironmentText(event.target.value)} spellCheck={false} /></label>
      <div className="mcp-form-footer"><span>For example, set OAuth or API values required by your provider's MCP server.</span><button className="button button-primary button-small" disabled={saving || !serverName.trim() || !command.trim()}>{saving ? "Saving…" : "Save server"}</button></div>
    </form>}
    {loading && servers.length === 0 && <SkeletonList count={2} />}
    {!loading && servers.length === 0 && <div className="mcp-empty-state"><span><Plug size={18} /></span><strong>No MCP servers configured</strong><p>Add a trusted server to expose tools for calendar, email, notes, or messaging.</p></div>}
    <div className="mcp-server-list">
      {servers.map((server) => <article className="mcp-server-card card" key={server.id}>
        <div className="mcp-server-header">
          <div className="mcp-server-identity"><span className={`mcp-status-dot${server.connected ? " connected" : ""}`} /><div><strong>{server.name}</strong><small>{server.command} {server.args.join(" ")}</small></div></div>
          <div className="mcp-server-actions">
            {server.connected
              ? <button className="button button-secondary button-small" onClick={() => void disconnect(server)}><Unplug size={13} /> Disconnect</button>
              : <button className="button button-primary button-small" onClick={() => void connect(server)}><Plug size={13} /> Connect</button>}
            <button className="icon-button subtle danger-hover" onClick={() => void remove(server)} aria-label={`Remove ${server.name}`}><Trash2 size={15} /></button>
          </div>
        </div>
        <div className="mcp-server-meta"><span>{server.connected ? <><Check size={12} /> Connected</> : "Disconnected"}</span><span>{server.tools.length} tools</span>{server.environmentKeys.length > 0 && <span>{server.environmentKeys.length} encrypted variables</span>}</div>
        {server.error && <div className="inline-alert error" role="alert">{server.error}</div>}
        {server.connected && server.tools.length > 0 && <div className="mcp-tool-list">
          {server.tools.map((tool) => {
            const key = `${server.id}:${tool.name}`;
            const selected = selectedTool?.serverId === server.id && selectedTool.name === tool.name;
            return <div className="mcp-tool-item" key={key}>
              <button className="mcp-tool-toggle" onClick={() => { setSelectedTool(selected ? null : { serverId: server.id, name: tool.name }); setArgumentsText("{}"); setToolResult(null); }}>
                <Wrench size={14} /><span><strong>{tool.name}</strong><small>{tool.description || "No description provided."}</small></span>{tool.annotations?.destructiveHint && <span className="mcp-destructive-tag">May change data</span>}{selected ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {selected && <form className="mcp-tool-form" onSubmit={(event) => void runTool(event)}>
                <details><summary>Input schema</summary><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>
                <label>Arguments (JSON object)<textarea value={argumentsText} onChange={(event) => setArgumentsText(event.target.value)} rows={4} spellCheck={false} /></label>
                <button className="button button-primary button-small" disabled={running}>{running ? "Running…" : "Review and run"}</button>
              </form>}
            </div>;
          })}
        </div>}
      </article>)}
    </div>
    {toolResult && <section className={`mcp-tool-result card${toolResult.result.isError ? " failed" : ""}`}>
      <div><span className="eyebrow">{toolResult.result.cancelled ? "CANCELLED" : toolResult.result.isError ? "TOOL ERROR" : "TOOL RESULT"} · {toolResult.result.serverName ? `${toolResult.result.serverName} / ` : ""}{toolResult.name}</span><button className="text-button" onClick={() => setToolResult(null)}>Dismiss</button></div>
      {toolResult.result.arguments && <details open><summary>Arguments</summary><pre>{JSON.stringify(toolResult.result.arguments, null, 2)}</pre></details>}
      <pre>{toolResult.result.text}</pre>
    </section>}
  </section>;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
