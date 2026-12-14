const friendlyNames: Record<string, string> = {
  chrome: "Chrome",
  code: "VS Code",
  "code-insiders": "VS Code",
  discord: "Discord",
  edge: "Edge",
  msedge: "Edge",
  notepad: "Notepad",
  slack: "Slack",
  voxly: "Voxly",
  winword: "Word",
  word: "Word",
};

export function friendlyAppName(executableName: string | null): string | null {
  if (!executableName?.trim()) return null;
  const fileName = executableName.trim().split(/[\\/]/).pop() ?? "";
  const name = fileName.replace(/\.exe$/i, "").replace(/[._-]+/g, " ").trim();
  if (!name) return null;
  return friendlyNames[name.toLowerCase()] ??
    name.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}
