import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, CheckCircle2, CircleAlert, Info, LoaderCircle, X } from "lucide-react";
import {
  enqueueToast,
  pauseToasts,
  resumeToasts,
  TOAST_EXIT_ANIMATION_MS,
  updateToastInQueue,
  type ToastAction,
  type ToastItem,
  type ToastOptions,
  type ToastVariant,
} from "../../../shared/toastQueue";
import { mapErrorToToastMessage, sanitizeToastMessage } from "../../../shared/toastErrors";

export interface ToastPromiseMessages<T> {
  loading: string;
  success: string | ((value: T) => string);
  error: string | ((error: unknown) => string);
}

export interface ToastApi {
  success: (message: string, options?: ToastOptions) => string;
  error: (message: string, options?: ToastOptions) => string;
  info: (message: string, options?: ToastOptions) => string;
  warning: (message: string, options?: ToastOptions) => string;
  promise: <T>(
    operation: Promise<T>,
    messages: ToastPromiseMessages<T>,
    options?: ToastOptions,
  ) => Promise<T>;
  dismiss: (id: string) => void;
}

interface ToastContextValue {
  api: ToastApi;
  toasts: ToastItem[];
  pauseAll: () => void;
  resumeAll: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const counterRef = useRef(0);
  const exitTimersRef = useRef<Map<string, number>>(new Map());

  const removeToast = useCallback((id: string) => {
    const existingExit = exitTimersRef.current.get(id);
    if (existingExit !== undefined) {
      window.clearTimeout(existingExit);
      exitTimersRef.current.delete(id);
    }
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const dismiss = useCallback((id: string) => {
    if (prefersReducedMotion()) {
      removeToast(id);
      return;
    }
    setToasts((current) =>
      current.map((item) => (item.id === id ? { ...item, exiting: true } : item)),
    );
    if (!exitTimersRef.current.has(id)) {
      const timer = window.setTimeout(() => removeToast(id), TOAST_EXIT_ANIMATION_MS);
      exitTimersRef.current.set(id, timer);
    }
  }, [removeToast]);

  const show = useCallback((
    variant: ToastVariant,
    message: string,
    options?: ToastOptions & { loading?: boolean },
  ): string => {
    const safeMessage = sanitizeToastMessage(message, "Done");
    const id = `toast-${Date.now()}-${++counterRef.current}`;
    setToasts((current) =>
      enqueueToast(
        current,
        {
          id,
          variant,
          message: safeMessage,
          loading: options?.loading,
          action: options?.action,
          durationMs: options?.durationMs,
        },
        Date.now(),
      ),
    );
    return id;
  }, []);

  const promise = useCallback(async <T,>(
    operation: Promise<T>,
    messages: ToastPromiseMessages<T>,
    options?: ToastOptions,
  ): Promise<T> => {
    const id = show("info", messages.loading, { ...options, durationMs: null, loading: true });
    try {
      const result = await operation;
      const successMessage = typeof messages.success === "function"
        ? messages.success(result)
        : messages.success;
      setToasts((current) =>
        updateToastInQueue(
          current,
          id,
          {
            variant: "success",
            message: sanitizeToastMessage(successMessage, "Done"),
            loading: false,
            action: options?.action,
          },
          Date.now(),
        ),
      );
      return result;
    } catch (error) {
      const errorMessage = typeof messages.error === "function"
        ? messages.error(error)
        : mapErrorToToastMessage(error, messages.error);
      setToasts((current) =>
        updateToastInQueue(
          current,
          id,
          {
            variant: "error",
            message: sanitizeToastMessage(errorMessage, "Something went wrong."),
            loading: false,
          },
          Date.now(),
        ),
      );
      throw error;
    }
  }, [show]);

  const pauseAll = useCallback(() => {
    setToasts((current) => pauseToasts(current, Date.now()));
  }, []);

  const resumeAll = useCallback(() => {
    setToasts((current) => resumeToasts(current, Date.now()));
  }, []);

  useEffect(() => {
    const timers: number[] = [];
    const now = Date.now();
    for (const item of toasts) {
      if (item.exiting || item.paused || item.remainingMs === null || item.lastResumedAt === null) {
        continue;
      }
      const delay = Math.max(0, item.remainingMs - (now - item.lastResumedAt));
      timers.push(window.setTimeout(() => dismiss(item.id), delay));
    }
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [dismiss, toasts]);

  useEffect(() => {
    const handleBlur = () => pauseAll();
    const handleFocus = () => resumeAll();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setToasts((current) => {
        const newest = current.find((item) => !item.exiting);
        if (!newest) return current;
        window.setTimeout(() => dismiss(newest.id), 0);
        return current;
      });
    };
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [dismiss, pauseAll, resumeAll]);

  useEffect(() => () => {
    for (const timer of exitTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    exitTimersRef.current.clear();
  }, []);

  useEffect(() => window.voxly.onToastNotification((notification) => {
    show(notification.variant, notification.message);
  }), [show]);

  const api = useMemo<ToastApi>(() => ({
    success: (message, options) => show("success", message, options),
    error: (message, options) => show("error", message, options),
    info: (message, options) => show("info", message, options),
    warning: (message, options) => show("warning", message, options),
    promise,
    dismiss,
  }), [dismiss, promise, show]);

  const value = useMemo<ToastContextValue>(() => ({
    api,
    toasts,
    pauseAll,
    resumeAll,
  }), [api, pauseAll, resumeAll, toasts]);

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within a ToastProvider.");
  }
  return context.api;
}

function ToastIcon({ variant, loading }: { variant: ToastVariant; loading?: boolean }) {
  if (loading) return <LoaderCircle size={16} className="toast-spinner" aria-hidden="true" />;
  switch (variant) {
    case "success":
      return <CheckCircle2 size={16} aria-hidden="true" />;
    case "error":
      return <CircleAlert size={16} aria-hidden="true" />;
    case "warning":
      return <AlertTriangle size={16} aria-hidden="true" />;
    default:
      return <Info size={16} aria-hidden="true" />;
  }
}

function ToastActionButton({
  action,
  onDismiss,
}: {
  action: ToastAction;
  onDismiss: () => void;
}) {
  return (
    <button
      type="button"
      className="toast-action-button"
      onClick={() => {
        action.onClick();
        onDismiss();
      }}
    >
      {action.label}
    </button>
  );
}

export function ToastViewport() {
  const context = useContext(ToastContext);
  if (!context || context.toasts.length === 0) return null;
  const { toasts, api, pauseAll, resumeAll } = context;

  return (
    <div
      className="toast-viewport"
      data-testid="toast-viewport"
      onMouseEnter={pauseAll}
      onMouseLeave={resumeAll}
    >
      {toasts.map((item) => {
        const isError = item.variant === "error";
        return (
          <div
            key={item.id}
            className={`toast-card toast-card--${item.variant}${item.exiting ? " is-exiting" : ""}`}
            data-testid="toast-item"
            data-variant={item.variant}
            role={isError ? "alert" : "status"}
            aria-live={isError ? "assertive" : "polite"}
            aria-atomic="true"
          >
            <span className="toast-icon">
              <ToastIcon variant={item.variant} loading={item.loading} />
            </span>
            <span className="toast-message">{item.message}</span>
            {item.action && (
              <ToastActionButton action={item.action} onDismiss={() => api.dismiss(item.id)} />
            )}
            <button
              type="button"
              className="toast-close-button"
              onClick={() => api.dismiss(item.id)}
              aria-label="Dismiss notification"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

