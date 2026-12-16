import type { AssistantAppContext } from "./contracts.ts";

export interface VoicePromptToneOptions {
  appContext?: AssistantAppContext | null;
  appAwareToneEnabled?: boolean;
}

export function usesCodingPromptTone({ appContext, appAwareToneEnabled = true }: VoicePromptToneOptions): boolean {
  return appAwareToneEnabled && appContext?.category === "code";
}

export function voicePromptToneInstruction(options: VoicePromptToneOptions): string {
  if (!usesCodingPromptTone(options)) return "";
  return "Use concise coding-prompt style. Naturally include this constraint in the paragraph: change only what is needed, keep existing behavior, and do not touch unrelated files.";
}

export function formatVoicePromptResponse(raw: string, codingTone: boolean): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error("The prompt generator returned an invalid structured result.", { cause: error });
  }
  if (!isRecord(parsed)) throw new Error("The prompt generator returned an invalid structured result.");

  const get = (...keys: string[]): string => {
    for (const key of keys) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim()) return cleanPromptText(value);
      if (Array.isArray(value)) {
        const items = value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
        if (items.length) return cleanPromptText(items.join("; "));
      }
    }
    return "";
  };

  const directPrompt = get("prompt", "paragraph", "text");
  const parts = directPrompt ? [directPrompt] : [
    get("goal", "Goal", "task", "Task"),
    get("context", "Context"),
    get("requirements", "Requirements"),
    get("constraints", "Constraints"),
    get("doneWhen", "done_when", "Done when", "outputFormat", "Output Format"),
  ].filter(Boolean);
  let prompt = joinPromptParts(parts);
  const assumption = typeof parsed.assumption === "string" ? cleanPromptText(parsed.assumption) : "";
  if (assumption) {
    const assumptionText = assumption.replace(/^(?:assumption|assuming)\s*:?\s*/i, "");
    prompt = joinPromptParts([prompt, `Assuming ${assumptionText}`]);
  }
  if (codingTone) {
    const required = "change only what is needed, keep existing behavior, and do not touch unrelated files";
    if (!prompt.toLocaleLowerCase().includes(required)) {
      prompt = joinPromptParts([prompt, "Change only what is needed, keep existing behavior, and do not touch unrelated files"]);
    }
  }
  if (!prompt) throw new Error("The prompt generator returned an empty result.");
  if (/[\u0600-\u06FF]/u.test(prompt)) {
    throw new Error("The prompt generator did not return English text. Please try again.");
  }
  return prompt;
}

function cleanPromptText(value: string): string {
  return value
    .replace(/(?:^|\n)\s*(?:#{1,6}\s*)?(?:Goal|Role|Task|Context|Requirements|Constraints|Done when|Output Format)\s*:?\s*/giu, " ")
    .replace(/\r?\n+/gu, " ")
    .replace(/(?:^|\s)(?:[-*•]|\d+[.)])\s+/gu, " ")
    .replace(/\*\*(.*?)\*\*/gu, "$1")
    .replace(/[*_`#]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function joinPromptParts(parts: string[]): string {
  const joined = parts.map((part) => cleanPromptText(part)).filter(Boolean).join(" ");
  if (!joined) return "";
  return /[.!?]$/u.test(joined) ? joined : `${joined}.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
