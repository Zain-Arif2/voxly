export interface AudioSignalSummary {
  durationMs: number;
  rms: number;
  peak: number;
}

export interface OverlayWidthMetrics {
  contentWidth: number;
  actionsWidth: number;
  horizontalPadding: number;
}

export function isWhisperPromptAllowed(signal: AudioSignalSummary): boolean {
  return Number.isFinite(signal.durationMs) &&
    signal.durationMs >= 600 &&
    Number.isFinite(signal.rms) &&
    signal.rms >= 0.005 &&
    Number.isFinite(signal.peak) &&
    signal.peak >= 0.015;
}

export function isInsufficientAudioSignal(signal: AudioSignalSummary): boolean {
  return !Number.isFinite(signal.durationMs) || signal.durationMs < 600 ||
    !Number.isFinite(signal.rms) || signal.rms < 0.005 ||
    !Number.isFinite(signal.peak) || signal.peak < 0.015;
}

export function isNoSpeechTranscript(
  transcript: string,
  whisperPrompt: string,
  signal: AudioSignalSummary,
): boolean {
  const text = normalizeSpeechText(transcript);
  if (!text) return true;

  const prompt = normalizeSpeechText(whisperPrompt);
  if (prompt) {
    if (text === prompt) return true;
    const promptWords = new Set(prompt.split(" "));
    const transcriptWords = text.split(" ");
    const overlap = transcriptWords.filter((word) => promptWords.has(word)).length;
    if (transcriptWords.length > 0 && overlap / transcriptWords.length >= 0.75) return true;
  }

  const shortOrQuiet = signal.durationMs < 1_200 ||
    signal.rms < 0.005 ||
    signal.peak < 0.015;
  return shortOrQuiet && new Set([
    "thank you",
    "thanks for watching",
    "you",
    "preserve names and",
    "preserve names",
  ]).has(text);
}

export function isMetaReply(text: string): boolean {
  return /\b(?:could you please provide|please provide (?:the )?text|i['’]m ready to help|what would you like me to)\b/i
    .test(text.trim());
}

export function shouldSkipDictationCleanup(text: string): boolean {
  return text.trim().split(/\s+/).filter(Boolean).length < 2;
}

export function computeContentFitWidth(
  metrics: OverlayWidthMetrics,
  minimum = 190,
  maximum = 680,
): number {
  const required = Math.max(
    Number.isFinite(metrics.contentWidth) ? metrics.contentWidth : 0,
    Number.isFinite(metrics.actionsWidth) ? metrics.actionsWidth : 0,
  ) + Math.max(0, metrics.horizontalPadding);
  return Math.max(minimum, Math.min(maximum, Math.ceil(required)));
}

function normalizeSpeechText(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}
