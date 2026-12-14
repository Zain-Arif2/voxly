import type { Meeting } from "./contracts";

export interface MeetingDateGroup {
  label: string;
  meetings: Meeting[];
}

export function groupMeetingsByDate(
  meetings: Meeting[],
  now = new Date(),
  locale?: string,
): MeetingDateGroup[] {
  const today = localDateKey(now);
  const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = localDateKey(yesterdayDate);
  const grouped = new Map<string, Meeting[]>();

  for (const meeting of [...meetings].sort((a, b) => b.startsAt.localeCompare(a.startsAt))) {
    const date = new Date(meeting.startsAt);
    if (Number.isNaN(date.getTime())) continue;
    const key = localDateKey(date);
    const current = grouped.get(key) ?? [];
    current.push(meeting);
    grouped.set(key, current);
  }

  return [...grouped].map(([key, items]) => ({
    label: key === today
      ? "Today"
      : key === yesterday
        ? "Yesterday"
        : new Date(`${key}T00:00:00`).toLocaleDateString(locale, {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric",
          }),
    meetings: items,
  }));
}

export function meetingSummaryPreview(meeting: Meeting): string {
  return meeting.summary?.tldr.trim() || "No summary yet.";
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
