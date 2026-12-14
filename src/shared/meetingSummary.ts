import type { MeetingSummary } from "./contracts";

const FILLER_WORDS = new Set([
  "ah", "alright", "and", "eh", "erm", "hmm", "uh", "um", "yeah", "yes", "you", "know",
]);

export type MeetingSummaryResponseKind = "json" | "retry-json" | "plain-tldr";

const ENGLISH_FALLBACK_TITLE = "Meeting Discussion Summary";
const ENGLISH_FALLBACK_TLDR = "The transcript could not be summarized clearly in English.";
const NON_ENGLISH_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F]/u;

export function hasUnsupportedSummaryScript(summary: MeetingSummary): boolean {
  const keyPointValues = summary.keyPoints.flatMap((point) =>
    typeof point === "string"
      ? [point]
      : [point.topic, point.takeaway, ...(point.subBullets ?? [])],
  );
  const values = [
    summary.title,
    summary.tldr,
    ...keyPointValues,
    ...summary.decisions,
    ...summary.actionItems.flatMap(({ task, owner, dueDate }) => [
      task,
      ...(owner ? [owner] : []),
      ...(dueDate ? [dueDate] : []),
    ]),
    ...summary.openQuestions,
    ...(summary.transcriptQualityNote ? [summary.transcriptQualityNote] : []),
  ];
  return values.some((value) => NON_ENGLISH_SCRIPT.test(value));
}

export function isMeetingTranscriptSummarizable(transcript: string): boolean {
  const words = transcript.toLowerCase().match(/[\p{L}\p{N}'-]+/gu) ?? [];
  if (words.length < 30) return false;
  const meaningful = words.filter((word) => !FILLER_WORDS.has(word));
  if (meaningful.length < 20 || meaningful.length / words.length < 0.6) return false;
  const phraseWords = meaningful.slice(0, 4);
  if (phraseWords.length === 4) {
    let repeats = 0;
    for (let index = 0; index <= words.length - phraseWords.length; index += 1) {
      if (phraseWords.every((word, offset) => words[index + offset] === word)) repeats += 1;
    }
    if (repeats >= 4) return false;
  }
  return true;
}

export function parseMeetingSummary(value: string): MeetingSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripMarkdownFence(value));
  } catch {
    throw new Error("invalid_json");
  }
  if (!isRecord(parsed)) throw new Error("invalid_shape");
  const title = nonEmptyString(parsed.title);
  const tldr = nonEmptyString(parsed.tldr);
  const titleWords = title?.split(/\s+/).length ?? 0;
  if (!title || titleWords < 3 || titleWords > 8 || !tldr) {
    throw new Error("invalid_required_fields");
  }

  const keyPoints = keyPointList(parsed.keyPoints);
  const decisions = stringList(parsed.decisions, "decisions");
  const actionItems = actionItemList(parsed.actionItems);
  const openQuestions = stringList(parsed.openQuestions, "openQuestions");
  const transcriptQualityNote = nonEmptyString(parsed.noteOnTranscriptQuality);
  const summary = {
    title,
    tldr,
    keyPoints,
    decisions,
    actionItems,
    openQuestions,
    ...(transcriptQualityNote ? { transcriptQualityNote } : {}),
  };
  if (hasUnsupportedSummaryScript(summary)) throw new Error("non_english_script");
  return summary;
}

export async function generateMeetingSummary(
  transcript: string,
  request: (kind: MeetingSummaryResponseKind, previousResponse?: string) => Promise<string>,
): Promise<MeetingSummary> {
  if (!isMeetingTranscriptSummarizable(transcript)) {
    return {
      title: ENGLISH_FALLBACK_TITLE,
      tldr: "Not enough speech to summarize.",
      keyPoints: [],
      decisions: [],
      actionItems: [],
      openQuestions: [],
    };
  }
  return summarizeWithValidationRetry(transcript, request, ENGLISH_FALLBACK_TITLE);
}

export async function summarizeWithValidationRetry(
  transcript: string,
  request: (kind: MeetingSummaryResponseKind, previousResponse?: string) => Promise<string>,
  fallbackTitle: string,
): Promise<MeetingSummary> {
  let firstResponse = await request("json");
  try {
    return parseMeetingSummary(firstResponse);
  } catch {
    const retryResponse = await request("retry-json", firstResponse);
    try {
      return parseMeetingSummary(retryResponse);
    } catch {
      const plainTldr = (await request("plain-tldr", retryResponse)).trim();
      const tldr = plainTldr && !NON_ENGLISH_SCRIPT.test(plainTldr)
        ? plainTldr
        : extractiveTldr(transcript);
      return {
        title: NON_ENGLISH_SCRIPT.test(fallbackTitle) ? ENGLISH_FALLBACK_TITLE : fallbackTitle,
        tldr,
        keyPoints: [],
        decisions: [],
        actionItems: [],
        openQuestions: [],
      };
    }
  }
}

function extractiveTldr(transcript: string): string {
  const extractive = transcript.trim().split(/(?<=[.!?])\s+/).filter(Boolean).slice(0, 2).join(" ");
  return extractive && !NON_ENGLISH_SCRIPT.test(extractive) ? extractive : ENGLISH_FALLBACK_TLDR;
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`invalid_${field}`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

function keyPointList(value: unknown): MeetingSummary["keyPoints"] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("invalid_keyPoints");
  return value.map((item) => {
    if (typeof item === "string") {
      const text = item.trim();
      if (!text) throw new Error("invalid_keyPoint");
      return text;
    }
    if (!isRecord(item) || typeof item.topic !== "string" || typeof item.takeaway !== "string") {
      throw new Error("invalid_keyPoint");
    }
    const topic = item.topic.trim();
    const takeaway = item.takeaway.trim();
    if (!topic || !takeaway) throw new Error("invalid_keyPoint");
    const subBullets = item.subBullets === undefined
      ? undefined
      : stringList(item.subBullets, "subBullets");
    return { topic, takeaway, ...(subBullets?.length ? { subBullets } : {}) };
  });
}

function actionItemList(value: unknown): MeetingSummary["actionItems"] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("invalid_actionItems");
  return value.map((item) => {
    if (!isRecord(item) || typeof item.task !== "string") {
      throw new Error("invalid_action_item");
    }
    const task = item.task.trim();
    if (!task) throw new Error("invalid_action_item");
    const owner = item.owner === null || item.owner === undefined
      ? undefined
      : nonEmptyString(item.owner);
    if (item.owner !== null && item.owner !== undefined && !owner) {
      throw new Error("invalid_action_item_owner");
    }
    const dueDate = item.dueDate === null || item.dueDate === undefined
      ? undefined
      : nonEmptyString(item.dueDate);
    if (item.dueDate !== null && item.dueDate !== undefined && !dueDate) {
      throw new Error("invalid_action_item_dueDate");
    }
    return { task, ...(owner ? { owner } : {}), ...(dueDate ? { dueDate } : {}) };
  });
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripMarkdownFence(value: string): string {
  return value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}
