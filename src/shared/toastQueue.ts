export type ToastVariant = "success" | "error" | "info" | "warning";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  action?: ToastAction;
  durationMs?: number | null;
}

export interface ToastItem {
  id: string;
  variant: ToastVariant;
  message: string;
  createdAt: number;
  durationMs: number | null;
  remainingMs: number | null;
  lastResumedAt: number | null;
  paused: boolean;
  loading?: boolean;
  exiting?: boolean;
  action?: ToastAction;
}

export const MAX_VISIBLE_TOASTS = 3;
export const TOAST_DEDUP_WINDOW_MS = 1500;
export const TOAST_EXIT_ANIMATION_MS = 140;

export const TOAST_DURATIONS_MS: Record<ToastVariant, number> = {
  success: 3500,
  info: 3500,
  warning: 5000,
  error: 7000,
};

export function defaultToastDuration(variant: ToastVariant): number {
  return TOAST_DURATIONS_MS[variant];
}

export function isDuplicateToast(
  existing: readonly ToastItem[],
  variant: ToastVariant,
  message: string,
  now: number,
): boolean {
  return existing.some(
    (item) =>
      !item.exiting &&
      item.variant === variant &&
      item.message === message &&
      now - item.createdAt < TOAST_DEDUP_WINDOW_MS,
  );
}

export function enqueueToast(
  current: readonly ToastItem[],
  next: Omit<ToastItem, "createdAt" | "remainingMs" | "lastResumedAt" | "paused" | "durationMs"> & {
    durationMs?: number | null;
  },
  now: number,
  maxVisible = MAX_VISIBLE_TOASTS,
): ToastItem[] {
  if (isDuplicateToast(current, next.variant, next.message, now)) {
    return [...current];
  }
  const durationMs = next.durationMs === undefined ? defaultToastDuration(next.variant) : next.durationMs;
  const item: ToastItem = {
    ...next,
    createdAt: now,
    durationMs,
    remainingMs: durationMs,
    lastResumedAt: durationMs === null ? null : now,
    paused: false,
  };
  return [item, ...current].slice(0, maxVisible);
}

export function pauseToasts(current: readonly ToastItem[], now: number, targetId?: string): ToastItem[] {
  return current.map((item) => {
    if (targetId && item.id !== targetId) return item;
    if (item.paused || item.remainingMs === null || item.lastResumedAt === null) return item;
    const elapsed = Math.max(0, now - item.lastResumedAt);
    return {
      ...item,
      paused: true,
      remainingMs: Math.max(0, item.remainingMs - elapsed),
      lastResumedAt: null,
    };
  });
}

export function resumeToasts(current: readonly ToastItem[], now: number, targetId?: string): ToastItem[] {
  return current.map((item) => {
    if (targetId && item.id !== targetId) return item;
    if (!item.paused || item.remainingMs === null) return item;
    return {
      ...item,
      paused: false,
      lastResumedAt: now,
    };
  });
}

export function updateToastInQueue(
  current: readonly ToastItem[],
  id: string,
  patch: {
    variant: ToastVariant;
    message: string;
    loading?: boolean;
    action?: ToastAction;
    durationMs?: number | null;
  },
  now: number,
): ToastItem[] {
  const durationMs = patch.durationMs === undefined ? defaultToastDuration(patch.variant) : patch.durationMs;
  return current.map((item) => {
    if (item.id !== id) return item;
    return {
      ...item,
      variant: patch.variant,
      message: patch.message,
      loading: patch.loading ?? false,
      action: patch.action,
      createdAt: now,
      durationMs,
      remainingMs: durationMs,
      lastResumedAt: item.paused || durationMs === null ? null : now,
    };
  });
}

