export interface NavigationHistoryEntry {
  key: string;
  pathname: string;
  search: string;
}

export type NavigationHistoryAction = "POP" | "PUSH" | "REPLACE";

export function updateNavigationHistory(
  history: NavigationHistoryEntry[],
  action: NavigationHistoryAction,
  current: NavigationHistoryEntry,
): NavigationHistoryEntry[] {
  if (action === "POP") {
    const currentIndex = history.findIndex((entry) => entry.key === current.key);
    return currentIndex >= 0 ? history.slice(0, currentIndex + 1) : [current];
  }
  if (action === "REPLACE" && history.length > 0) {
    return [...history.slice(0, -1), current];
  }
  if (history.at(-1)?.key === current.key) return history;
  return [...history, current];
}
