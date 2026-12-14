import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { groupMeetingsByDate, meetingSummaryPreview } from "../src/shared/meetingList.ts";

function meeting(id, startsAt, summary) {
  return {
    id,
    title: `Meeting ${id}`,
    startsAt,
    durationMinutes: 12,
    attendees: [],
    platform: "In person",
    status: "completed",
    notes: "",
    isRecording: false,
    ...(summary ? { summary } : {}),
  };
}

test("meetings group into Today, Yesterday, then formatted dates in descending order", () => {
  const now = new Date(2026, 0, 10, 12, 0);
  const groups = groupMeetingsByDate([
    meeting("older", new Date(2026, 0, 8, 9).toISOString()),
    meeting("today-late", new Date(2026, 0, 10, 11).toISOString()),
    meeting("yesterday", new Date(2026, 0, 9, 14).toISOString()),
    meeting("today-early", new Date(2026, 0, 10, 8).toISOString()),
  ], now, "en-US");

  assert.deepEqual(groups.map(({ label }) => label), [
    "Today",
    "Yesterday",
    "Thursday, January 8, 2026",
  ]);
  assert.deepEqual(groups[0].meetings.map(({ id }) => id), ["today-late", "today-early"]);
});

test("meeting previews use the summary TLDR or the exact empty-state text", () => {
  assert.equal(meetingSummaryPreview(meeting("empty", new Date().toISOString())), "No summary yet.");
  assert.equal(
    meetingSummaryPreview(meeting("ready", new Date().toISOString(), {
      title: "Team reviewed the plan",
      tldr: "The team agreed to keep the additive migration.",
      keyPoints: [],
      decisions: [],
      actionItems: [],
      openQuestions: [],
    })),
    "The team agreed to keep the additive migration.",
  );
});

test("Meetings integrations expose only existing Google and MCP connections", async () => {
  const source = await readFile(new URL("../src/renderer/src/pages/MeetingsPage.tsx", import.meta.url), "utf8");
  assert.match(source, /<h2>Connected<\/h2>/);
  assert.match(source, /<h2>Available<\/h2>/);
  assert.match(source, /Google Calendar/);
  assert.match(source, /Gmail drafts/);
  assert.match(source, /listMcpServers/);
  assert.doesNotMatch(source, /Slack OAuth|addNewSlack|createSlack/i);
});
