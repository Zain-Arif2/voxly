export interface MeetingActionWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  isVisible(): boolean;
  show(): void;
  focus(): void;
}

export async function processMeetingAfterStop<T>(
  process: () => Promise<T>,
  onComplete: (result: T) => void,
): Promise<T> {
  const result = await process();
  onComplete(result);
  return result;
}

export function revealMeetingForUserAction(
  window: MeetingActionWindow,
  openMeeting: () => void,
): boolean {
  if (window.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
  openMeeting();
  return true;
}
