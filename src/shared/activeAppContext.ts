import type { AssistantAppCategory, AssistantAppContext } from "./contracts.ts";
import { friendlyAppName } from "./appName.ts";

const appNameCategories: Record<string, AssistantAppCategory> = {
  chrome: "other",
  code: "code",
  "code-insiders": "code",
  discord: "chat",
  edge: "other",
  msedge: "other",
  notepad: "notes",
  outlook: "email",
  slack: "chat",
  voxly: "other",
  winword: "document",
  word: "document",
  whatsapp: "chat",
};

export function categorizeActiveApp(
  processName: string | null,
  windowTitle: string,
): AssistantAppContext {
  const executable = processName?.trim().toLowerCase().replace(/\.exe$/i, "") ?? "";
  const appName = friendlyAppName(processName) ?? "Unknown app";
  const nativeCategory = appNameCategories[executable];
  if (nativeCategory && nativeCategory !== "other") return { appName, category: nativeCategory };

  const title = windowTitle.toLowerCase();
  const category: AssistantAppCategory = /(?:gmail|outlook|inbox|mailbox|mail app)/i.test(title)
    ? "email"
    : /(?:slack|discord|whatsapp|teams|chat|direct message)/i.test(title)
      ? "chat"
      : /(?:visual studio code|vs code|\.tsx?\b|\.py\b|\.js\b|\.json\b|\.html\b|\.css\b)/i.test(title)
        ? "code"
        : /(?:microsoft word|word document|\.docx?\b|google docs)/i.test(title)
          ? "document"
          : /(?:notepad|text editor|\.txt\b)/i.test(title)
            ? "notes"
            : "other";
  return { appName, category };
}
