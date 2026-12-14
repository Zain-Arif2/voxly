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
import { useLocation, useNavigate } from "react-router-dom";
import type { GuideProgressRecord } from "../../../shared/contracts";
import {
  computeAutoCompletedSteps,
  getGuideById,
  type GuideAutoProgressSignals,
  type GuideTryItAction,
} from "../../../shared/guides";
import { useApp } from "../state/AppContext";
import { useToast } from "../components/ToastProvider";
import { mapErrorToToastMessage } from "../../../shared/toastErrors";

export type GuideSignalEvent =
  | { type: "contact-saved" }
  | { type: "contacts-changed"; count: number }
  | { type: "google-connected"; connected: boolean }
  | { type: "share-used" }
  | { type: "display-name-changed" };

const GUIDE_SIGNAL_EVENT = "voxly:guide-signal";

export function emitGuideSignal(detail: GuideSignalEvent): void {
  window.dispatchEvent(new CustomEvent<GuideSignalEvent>(GUIDE_SIGNAL_EVENT, { detail }));
}

interface GuideHighlightRequest {
  target: string;
  tab?: string;
  nonce: number;
}

interface GuideProgressContextValue {
  progress: GuideProgressRecord[];
  loading: boolean;
  highlight: GuideHighlightRequest | null;
  toggleStep: (guideId: string, stepId: string, completed: boolean) => Promise<void>;
  resetGuide: (guideId: string) => Promise<void>;
  triggerTryIt: (action: GuideTryItAction, dynamicRoute?: string) => void;
  clearHighlight: () => void;
}

const GuideProgressContext = createContext<GuideProgressContextValue | null>(null);

export function GuideProgressProvider({ children }: { children: ReactNode }) {
  const { state, history } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [progress, setProgress] = useState<GuideProgressRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [highlight, setHighlight] = useState<GuideHighlightRequest | null>(null);
  const [hasContact, setHasContact] = useState(false);
  const [isGoogleConnected, setIsGoogleConnected] = useState(false);
  const [shareMenuUsed, setShareMenuUsed] = useState(false);
  const [displayNameChanged, setDisplayNameChanged] = useState(false);

  const highlightTimerRef = useRef<number | null>(null);
  const baselineAccountRef = useRef<string | null>(null);
  const baselineProfileNameRef = useRef<string>("");
  const prevSignalsRef = useRef<GuideAutoProgressSignals | null>(null);
  const progressRef = useRef<GuideProgressRecord[]>([]);
  const inFlightKeysRef = useRef<Set<string>>(new Set());

  const accountKey = state.authenticated && state.profile.email
    ? `${state.authenticationProvider ?? "local-preview"}:${state.profile.email.toLowerCase()}`
    : null;

  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);

  // Reload guide progress & reset transition baselines whenever signed-in account changes.
  useEffect(() => {
    let active = true;
    if (!accountKey || !state.profile.onboardingComplete) {
      setProgress([]);
      setLoading(false);
      baselineAccountRef.current = null;
      prevSignalsRef.current = null;
      return;
    }

    baselineAccountRef.current = accountKey;
    baselineProfileNameRef.current = state.profile.name.trim();
    setShareMenuUsed(false);
    setDisplayNameChanged(false);
    setLoading(true);
    prevSignalsRef.current = null;

    void Promise.all([
      window.voxly.getGuideProgress(),
      window.voxly.listContacts().catch(() => []),
      window.voxly.getGoogleStatus().catch(() => null),
    ]).then(([records, contacts, googleStatus]) => {
      if (!active || baselineAccountRef.current !== accountKey) return;
      progressRef.current = records;
      setProgress(records);
      const nextHasContact = contacts.length > 0;
      const nextGoogleConnected = Boolean(googleStatus?.connected);
      setHasContact(nextHasContact);
      setIsGoogleConnected(nextGoogleConnected);
      prevSignalsRef.current = {
        hasHistoryEntry: history.length > 0,
        hasContact: nextHasContact,
        isGoogleConnected: nextGoogleConnected,
        hasMeeting: state.meetings.length > 0,
        hasMeetingSummary: state.meetings.some((meeting) => Boolean(meeting.summary)),
        shareMenuUsed: false,
        displayNameChanged: false,
      };
    }).catch((error: unknown) => {
      console.error("Could not load guide progress.", error);
    }).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [accountKey, state.profile.onboardingComplete]);

  // Detect profile name changes locally after account hydration.
  useEffect(() => {
    if (!accountKey || !baselineAccountRef.current) return;
    const currentName = state.profile.name.trim();
    if (
      baselineProfileNameRef.current &&
      currentName &&
      currentName !== baselineProfileNameRef.current
    ) {
      setDisplayNameChanged(true);
    }
  }, [accountKey, state.profile.name]);

  // Listen for local user actions (contact added, Google connected, Share menu used, name changed).
  useEffect(() => {
    const handleSignal = (event: Event) => {
      const detail = (event as CustomEvent<GuideSignalEvent>).detail;
      if (!detail) return;
      switch (detail.type) {
        case "contact-saved":
          setHasContact(true);
          break;
        case "contacts-changed":
          setHasContact(detail.count > 0);
          break;
        case "google-connected":
          setIsGoogleConnected(detail.connected);
          break;
        case "share-used":
          setShareMenuUsed(true);
          break;
        case "display-name-changed":
          setDisplayNameChanged(true);
          break;
      }
    };
    window.addEventListener(GUIDE_SIGNAL_EVENT, handleSignal);
    return () => window.removeEventListener(GUIDE_SIGNAL_EVENT, handleSignal);
  }, []);

  const currentSignals = useMemo<GuideAutoProgressSignals>(() => ({
    hasHistoryEntry: history.length > 0,
    hasContact,
    isGoogleConnected,
    hasMeeting: state.meetings.length > 0,
    hasMeetingSummary: state.meetings.some((meeting) => Boolean(meeting.summary)),
    shareMenuUsed,
    displayNameChanged,
  }), [
    displayNameChanged,
    hasContact,
    history.length,
    isGoogleConnected,
    shareMenuUsed,
    state.meetings,
  ]);

  // Auto-complete steps when any tracked local signal transitions from false -> true.
  useEffect(() => {
    if (loading || !accountKey || !state.profile.onboardingComplete) return;
    const previous = prevSignalsRef.current;
    if (!previous) {
      prevSignalsRef.current = currentSignals;
      return;
    }

    const transitionedSignals: GuideAutoProgressSignals = {
      hasHistoryEntry: !previous.hasHistoryEntry && currentSignals.hasHistoryEntry,
      hasContact: !previous.hasContact && currentSignals.hasContact,
      isGoogleConnected: !previous.isGoogleConnected && currentSignals.isGoogleConnected,
      hasMeeting: !previous.hasMeeting && currentSignals.hasMeeting,
      hasMeetingSummary: !previous.hasMeetingSummary && currentSignals.hasMeetingSummary,
      shareMenuUsed: !previous.shareMenuUsed && currentSignals.shareMenuUsed,
      displayNameChanged: !previous.displayNameChanged && currentSignals.displayNameChanged,
    };
    prevSignalsRef.current = currentSignals;

    const toComplete = computeAutoCompletedSteps(transitionedSignals, progressRef.current)
      .filter((item) => !inFlightKeysRef.current.has(`${item.guideId}:${item.stepId}`));
    if (toComplete.length === 0) return;

    for (const item of toComplete) {
      inFlightKeysRef.current.add(`${item.guideId}:${item.stepId}`);
    }

    void (async () => {
      let latest = progressRef.current;
      const completedNames: string[] = [];
      for (const item of toComplete) {
        try {
          latest = await window.voxly.setGuideStepCompleted(item.guideId, item.stepId, true);
          completedNames.push(item.title);
        } catch (error) {
          console.error("Could not persist automatic guide step completion.", error);
        } finally {
          inFlightKeysRef.current.delete(`${item.guideId}:${item.stepId}`);
        }
      }
      progressRef.current = latest;
      setProgress(latest);
      if (completedNames.length === 1) {
        toast.success(`Guide step completed: ${completedNames[0]}`);
      } else if (completedNames.length > 1) {
        toast.success(`${completedNames.length} guide steps completed`);
      }
    })();
  }, [accountKey, currentSignals, loading, state.profile.onboardingComplete, toast]);

  const toggleStep = useCallback(async (guideId: string, stepId: string, completed: boolean) => {
    try {
      const updated = await window.voxly.setGuideStepCompleted(guideId, stepId, completed);
      progressRef.current = updated;
      setProgress(updated);
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Could not update guide step."));
    }
  }, [toast]);

  const resetGuide = useCallback(async (guideId: string) => {
    if (!getGuideById(guideId)) return;
    try {
      const updated = await window.voxly.resetGuideProgress(guideId);
      progressRef.current = updated;
      setProgress(updated);
      toast.info("Guide progress reset");
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Could not reset guide progress."));
    }
  }, [toast]);

  const clearHighlight = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlight(null);
  }, []);

  const triggerTryIt = useCallback((action: GuideTryItAction, dynamicRoute?: string) => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    const nextHighlight: GuideHighlightRequest = {
      target: action.highlightTarget,
      tab: action.tab,
      nonce: Date.now(),
    };
    setHighlight(nextHighlight);
    navigate(dynamicRoute ?? action.route, {
      state: {
        guideHighlight: action.highlightTarget,
        guideTab: action.tab,
        guideNonce: nextHighlight.nonce,
      },
    });
    toast.info(action.toastHint);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlight(null);
      highlightTimerRef.current = null;
    }, 2000);
  }, [navigate, toast]);

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
  }, []);

  const value = useMemo<GuideProgressContextValue>(() => ({
    progress,
    loading,
    highlight,
    toggleStep,
    resetGuide,
    triggerTryIt,
    clearHighlight,
  }), [clearHighlight, highlight, loading, progress, resetGuide, toggleStep, triggerTryIt]);

  return (
    <GuideProgressContext.Provider value={value}>
      {children}
    </GuideProgressContext.Provider>
  );
}

export function useGuideProgress(): GuideProgressContextValue {
  const ctx = useContext(GuideProgressContext);
  if (!ctx) {
    throw new Error("useGuideProgress must be used inside GuideProgressProvider.");
  }
  return ctx;
}

export function useOptionalGuideProgress(): GuideProgressContextValue | null {
  return useContext(GuideProgressContext);
}

export function useGuideHighlight<T extends HTMLElement = HTMLElement>(targetId: string) {
  const ctx = useOptionalGuideProgress();
  const location = useLocation();
  const ref = useRef<T | null>(null);
  const routeState = location.state as { guideHighlight?: string; guideNonce?: number } | null;
  const active = ctx?.highlight?.target === targetId || routeState?.guideHighlight === targetId;

  useEffect(() => {
    if (!active || !ref.current) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current.scrollIntoView({
      block: "center",
      behavior: reduced ? "auto" : "smooth",
    });
  }, [active, ctx?.highlight?.nonce, routeState?.guideNonce]);

  return {
    ref,
    isHighlighted: active && ctx?.highlight?.target === targetId,
    className: active && ctx?.highlight?.target === targetId ? "guide-target-pulse" : "",
  };
}

