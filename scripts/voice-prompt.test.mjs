import assert from "node:assert/strict";
import test from "node:test";
import {
  formatVoicePromptResponse,
  usesCodingPromptTone,
  voicePromptToneInstruction,
} from "../src/shared/voicePrompt.ts";
import { decideShortcutAutoInsert } from "../src/shared/shortcutAutoInsert.ts";

test("formats one English paragraph, uses only provided details, and adds a brief assumption", () => {
  const formatted = formatVoicePromptResponse(JSON.stringify({
    goal: "Make the copy button smaller.",
    context: "The user wants a smaller copy button.",
    requirements: "Reduce the button size.",
    constraints: "",
    doneWhen: "The button is visibly smaller.",
    assumption: "No file or component names were provided; keep those choices open.",
    inventedFile: "Button.tsx",
    preamble: "Here is your prompt.",
  }), false);
  assert.equal(formatted,
    "Make the copy button smaller. The user wants a smaller copy button. Reduce the button size. The button is visibly smaller. Assuming No file or component names were provided; keep those choices open.");
  assert.equal(formatted.includes("\n"), false);
  assert.doesNotMatch(formatted, /(?:^|\s)(?:Goal|Role|Task|Context|Requirements|Constraints|Done when|Output Format):?\s*(?:\n|$)/iu);
  assert.doesNotMatch(formatted, /(?:^|\s)[-*•]\s/u);
  assert.doesNotMatch(formatted, /Button\.tsx|Here is your prompt/u);
});

test("formats direct paragraph content without markdown lists or section labels", () => {
  const formatted = formatVoicePromptResponse(JSON.stringify({
    prompt: "# Goal\n- Resize the button.\n- Keep its current behavior.",
  }), false);
  assert.equal(formatted, "Resize the button. Keep its current behavior.");
  assert.equal(formatted.includes("\n"), false);
  assert.doesNotMatch(formatted, /(?:^|\s)[-*•]\s/u);
});

test("rejects non-English prompt output", () => {
  assert.throws(() => formatVoicePromptResponse(JSON.stringify({
    goal: "\u0628\u0679\u0646 \u0686\u06be\u0648\u0679\u0627 \u06a9\u0631\u06cc\u06ba",
  }), false), /English text/u);
});

test("coding tone applies only for enabled code editor context", () => {
  const code = { appName: "VS Code", category: "code" };
  assert.equal(usesCodingPromptTone({ appContext: code, appAwareToneEnabled: true }), true);
  assert.equal(usesCodingPromptTone({ appContext: code, appAwareToneEnabled: false }), false);
  assert.equal(usesCodingPromptTone({ appContext: { appName: "Terminal", category: "code" }, appAwareToneEnabled: true }), true);
  assert.match(voicePromptToneInstruction({ appContext: code, appAwareToneEnabled: true }), /keep existing behavior/u);
  assert.equal(voicePromptToneInstruction({ appContext: code, appAwareToneEnabled: false }), "");
  const formatted = formatVoicePromptResponse(JSON.stringify({ goal: "Resize the button." }), true);
  assert.match(formatted, /change only what is needed, keep existing behavior, and do not touch unrelated files/iu);
  const normalPrompt = formatVoicePromptResponse(JSON.stringify({ goal: "Resize the button." }), false);
  assert.doesNotMatch(normalPrompt, /change only what is needed/iu);
});

test("prompt auto-insert preference inserts non-empty prompt only when enabled", () => {
  assert.equal(decideShortcutAutoInsert(false, "Goal\nResize button."), "skip");
  assert.equal(decideShortcutAutoInsert(true, "Goal\nResize button."), "insert");
  assert.equal(decideShortcutAutoInsert(true, "  "), "skip");
});
