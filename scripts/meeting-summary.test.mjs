import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  generateMeetingSummary,
  hasUnsupportedSummaryScript,
  isMeetingTranscriptSummarizable,
  parseMeetingSummary,
  summarizeWithValidationRetry,
} from "../src/shared/meetingSummary.ts";
import { groupMeetingTranscriptTurns } from "../src/shared/meetingTranscript.ts";

const longTranscript = [
  "The team discussed the SQLite migration plan for the next release.",
  "They agreed to keep the additive schema changes and protect existing account data.",
  "Arif will prepare the migration tests by Friday.",
  "The group will review compatibility issues before the release.",
  "They also agreed to keep notes available while summaries are generated and retry safely after a failure.",
].join(" ");

const validSummary = JSON.stringify({
  title: "SQLite Migration Plan Review",
  tldr: "The team agreed to keep the additive migration and protect existing account data.",
  keyPoints: ["The migration remains additive."],
  decisions: ["Existing account data will be preserved."],
  actionItems: [{ task: "Prepare migration tests by Friday.", owner: "Arif" }],
  openQuestions: [],
  noteOnTranscriptQuality: "",
});

test("short, mostly filler, and repeated echo transcripts skip summarization", async () => {
  let requests = 0;
  const result = await generateMeetingSummary(
    "Hello, yes, um.",
    async () => {
      requests += 1;
      return validSummary;
    },
  );

  assert.equal(isMeetingTranscriptSummarizable(longTranscript), true);
  assert.equal(isMeetingTranscriptSummarizable("um ".repeat(35)), false);
  assert.equal(isMeetingTranscriptSummarizable("hello team, ".repeat(45)), false);
  assert.equal(result.tldr, "Not enough speech to summarize.");
  assert.equal(requests, 0);
});

test("Roman Urdu transcript produces English summary output without changing the transcript", async () => {
  const transcript = "Aaj team ne release plan discuss kiya aur additive migration par agree kiya. Arif Friday tak migration tests prepare karega. Sab log compatibility issues review karenge before release. Team ne existing account data protect karne ka decision liya aur notes ko available rakhne par bhi baat ki. Summary baad mein retry ho sakti hai agar processing fail ho.";
  const originalTranscript = transcript;
  const prompts = [];
  const result = await generateMeetingSummary(transcript, async (kind) => {
    prompts.push(kind);
    return validSummary;
  });

  const groqSource = await readFile(new URL("../src/main/groq.ts", import.meta.url), "utf8");
  assert.match(
    groqSource,
    /Write the summary in English\. Translate from the spoken language if needed\. Use ONLY information in the transcript; never invent topics, people, decisions, dates or action items\. If the transcript is unclear, say so in the transcript-quality note instead of guessing\./,
  );
  assert.match(groqSource, /That response did not match the required JSON schema or English-only requirement\. English only\./);
  assert.deepEqual(prompts, ["json"]);
  assert.equal(result.title, "SQLite Migration Plan Review");
  assert.equal(hasUnsupportedSummaryScript(result), false);
  assert.equal(transcript, originalTranscript);
  assert.equal(result.actionItems[0].owner, "Arif");
});

test("manual and detected processing use the same English summary function", async () => {
  const groqSource = await readFile(new URL("../src/main/groq.ts", import.meta.url), "utf8");
  assert.equal((groqSource.match(/this\.summarizeMeeting\(transcript\)/g) ?? []).length, 2);
});

test("structured summaries preserve spoken owners and omit empty sections", () => {
  const summary = parseMeetingSummary(validSummary);
  assert.equal(summary.title, "SQLite Migration Plan Review");
  assert.deepEqual(summary.actionItems, [
    { task: "Prepare migration tests by Friday.", owner: "Arif" },
  ]);
  assert.deepEqual(summary.openQuestions, []);
  assert.equal("transcriptQualityNote" in summary, false);
});

test("invalid structured output is retried once before accepting a plain TLDR fallback", async () => {
  const kinds = [];
  const result = await summarizeWithValidationRetry(
    longTranscript,
    async (kind) => {
      kinds.push(kind);
      if (kind === "json") return "not JSON";
      if (kind === "retry-json") return "{";
      return "The team agreed to keep the additive migration.";
    },
    "SQLite Migration Plan Review",
  );

  assert.deepEqual(kinds, ["json", "retry-json", "plain-tldr"]);
  assert.equal(result.title, "SQLite Migration Plan Review");
  assert.equal(result.tldr, "The team agreed to keep the additive migration.");
  assert.deepEqual(result.keyPoints, []);
  assert.deepEqual(result.decisions, []);
  assert.deepEqual(result.actionItems, []);
  assert.deepEqual(result.openQuestions, []);
});

test("Arabic or Devanagari output retries once and falls back to English", async () => {
  const invalidSummary = JSON.stringify({
    title: "اجتماع خطة الترحيل",
    tldr: "टीम ने माइग्रेशन पर सहमति दी।",
    keyPoints: [],
    decisions: [],
    actionItems: [],
    openQuestions: [],
    noteOnTranscriptQuality: "",
  });
  const kinds = [];
  const result = await summarizeWithValidationRetry(
    longTranscript,
    async (kind) => {
      kinds.push(kind);
      if (kind === "plain-tldr") return "The team agreed to keep the additive migration.";
      return invalidSummary;
    },
    "Meeting Discussion Summary",
  );
  assert.deepEqual(kinds, ["json", "retry-json", "plain-tldr"]);
  assert.equal(result.title, "Meeting Discussion Summary");
  assert.equal(result.tldr, "The team agreed to keep the additive migration.");
  assert.equal(hasUnsupportedSummaryScript(result), false);
});

test("speaker turns merge adjacent segments and keep source labels", () => {
  const turns = groupMeetingTranscriptTurns([
    { speaker: "You", text: "Aaj meeting ka plan." },
    { speaker: "You", text: "Arif tests prepare karega." },
    { speaker: "Them", text: "Migration Friday tak ho sakti hai." },
  ]);
  assert.deepEqual(turns, [
    { speaker: "You", text: "Aaj meeting ka plan. Arif tests prepare karega." },
    { speaker: "Them", text: "Migration Friday tak ho sakti hai." },
  ]);
});

test("single-source transcript grouping uses only You", () => {
  const turns = groupMeetingTranscriptTurns([
    { speaker: "You", text: "ہم نے اس ہفتے کا منصوبہ بنایا۔" },
  ]);
  assert.deepEqual(turns, [{ speaker: "You", text: "ہم نے اس ہفتے کا منصوبہ بنایا۔" }]);
});
