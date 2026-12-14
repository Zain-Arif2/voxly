import type { MeetingTranscriptTurn } from "./contracts";

export interface TranscriptSegmentInput {
  speaker: "You" | "Them";
  text: string;
}

export function groupMeetingTranscriptTurns(
  segments: TranscriptSegmentInput[],
): MeetingTranscriptTurn[] {
  const turns: MeetingTranscriptTurn[] = [];
  for (const segment of segments) {
    const text = segment.text.trim();
    if (!text) continue;
    const previous = turns.at(-1);
    if (previous?.speaker === segment.speaker) {
      previous.text = `${previous.text} ${text}`.trim();
    } else {
      turns.push({ speaker: segment.speaker, text });
    }
  }
  return turns;
}

export function transcriptTurnsFromText(
  transcript: string,
  includeDesktopAudio = false,
): MeetingTranscriptTurn[] {
  const text = transcript.trim();
  if (!text) return [];
  void includeDesktopAudio;
  return [{ speaker: "You", text }];
}
