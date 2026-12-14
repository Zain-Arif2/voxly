import { useEffect, useState } from "react";
import type { CalendarStateSnapshot } from "../../../shared/contracts";

const EMPTY_CALENDAR_STATE: CalendarStateSnapshot = {
  events: [],
  lastSyncedAt: null,
  syncing: false,
  health: "idle",
  errorMessage: null,
};

function formatUpdatedLabel(lastSyncedAt: string | null, now: number): string {
  if (!lastSyncedAt) return "Not updated yet";
  const updatedAt = Date.parse(lastSyncedAt);
  if (!Number.isFinite(updatedAt)) return "Not updated yet";
  const minutes = Math.max(0, Math.floor((now - updatedAt) / 60_000));
  if (minutes === 0) return "Updated just now";
  return `Updated ${minutes} min ago`;
}

export function useCalendarSync() {
  const [snapshot, setSnapshot] = useState(EMPTY_CALENDAR_STATE);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let active = true;
    let changed = false;
    const unsubscribe = window.voxly.onCalendarChanged((next) => {
      changed = true;
      if (active) setSnapshot(next);
    });
    void window.voxly.getCalendarState().then((next) => {
      if (active && !changed) setSnapshot(next);
    }).catch((error: unknown) => {
      console.error("Could not load cached calendar events.", error);
    });
    const onOnline = () => window.voxly.notifyCalendarOnline();
    window.addEventListener("online", onOnline);
    if (navigator.onLine) onOnline();
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("online", onOnline);
      window.clearInterval(timer);
    };
  }, []);

  async function refresh(): Promise<void> {
    await window.voxly.refreshGoogleCalendar();
  }

  return {
    snapshot,
    refresh,
    updatedLabel: formatUpdatedLabel(snapshot.lastSyncedAt, now),
  };
}
