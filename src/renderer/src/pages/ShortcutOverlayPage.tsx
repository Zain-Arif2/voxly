import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AudioLines, Check, CircleAlert, ClipboardPaste, Copy, ExternalLink, Info, LoaderCircle, X } from "lucide-react";
import type {
  AssistantResult,
  GmailEmailDraft,
  NotchOverlayState,
  NotchSettings,
  ShortcutEvent,
  VoiceMode,
} from "../../../shared/contracts";
import { playAudioCue } from "../audioCues";
import { useApp } from "../state/AppContext";
import { useVoiceCapture } from "../voice/useVoiceCapture";
import { buildGmailDraftsUrl, formatEmailDraft } from "../../../shared/emailDraft";
import { PausableCountdown } from "../../../shared/pausableCountdown";
import { parseAssistantMarkdown, stripAssistantMarkdown } from "../../../shared/assistantMarkdown";
import type { AssistantMarkdownInline } from "../../../shared/assistantMarkdown";
import { computeContentFitWidth } from "../../../shared/voiceSafety";
import { getVoiceShortcutPreset } from "../../../shared/voiceShortcuts";

type OverlayPhase = "idle" | "listening" | "processing" | "result" | "error";
const PLAIN_RESULT_AUTO_DISMISS_MS = 20_000;
const ACTION_RESULT_AUTO_DISMISS_MS = 120_000;
const RESULT_EXIT_ANIMATION_MS = 220;
const NO_SPEECH_NOTICE_MS = 1_500;

export function ShortcutOverlayPage() {
  const { state, updatePreferences } = useApp();
  const [phase, setPhase] = useState<OverlayPhase>("idle");
  const [transcript, setTranscript] = useState("");
  const [interim, setInterim] = useState("");
  const [resultText, setResultText] = useState("");
  const [resultMode, setResultMode] = useState<VoiceMode>("dictation");
  const [assistantResult, setAssistantResult] = useState<AssistantResult | null>(null);
  const [resultMessage, setResultMessage] = useState("");
  const [resultSessionId, setResultSessionId] = useState<string | null>(null);
  const [isAssistantActionBusy, setIsAssistantActionBusy] = useState(false);
  const [gmailConsentOpen, setGmailConsentOpen] = useState(false);
  const [googleAccountEmail, setGoogleAccountEmail] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [isPromptPasteBusy, setIsPromptPasteBusy] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [isStreamingAssistant, setIsStreamingAssistant] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isExpandable, setIsExpandable] = useState(false);
  const [isResultHovered, setIsResultHovered] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);
  const [countdownLifetimeMs, setCountdownLifetimeMs] = useState(PLAIN_RESULT_AUTO_DISMISS_MS);
  const [countdownMs, setCountdownMs] = useState(PLAIN_RESULT_AUTO_DISMISS_MS);
  const [resultHeight, setResultHeight] = useState(96);
  const [resultWidth, setResultWidth] = useState(320);
  const [countdownClock] = useState(() => new PausableCountdown(PLAIN_RESULT_AUTO_DISMISS_MS));
  const [notchSettings, setNotchSettings] = useState<NotchSettings>(() => ({
    enabled: state.preferences.notchEnabled,
    glowEnabled: state.preferences.notchGlowEnabled,
    soundEnabled: state.preferences.soundEnabled,
    dictationCuesEnabled: state.preferences.dictationCuesEnabled,
    meetingCuesEnabled: state.preferences.meetingCuesEnabled,
    popupSoundsEnabled: state.preferences.popupSoundsEnabled,
  }));
  const pendingStartRef = useRef<{
    sessionId: string;
    task: "voice" | "selection-rewrite";
    promise: Promise<boolean>;
  } | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const activeTaskRef = useRef<"voice" | "selection-rewrite">("voice");
  const processingSessionRef = useRef<string | null>(null);
  const overlayRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const resultBodyRef = useRef<HTMLDivElement | null>(null);
  const resultFooterRef = useRef<HTMLElement | null>(null);
  const countdownRef = useRef<HTMLDivElement | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  const resetResultCountdown = useCallback((durationMs = PLAIN_RESULT_AUTO_DISMISS_MS) => {
    countdownClock.reset(durationMs);
    setCountdownLifetimeMs(durationMs);
    setCountdownMs(durationMs);
  }, [countdownClock]);

  const dismissResult = useCallback((reason: "manual" | "escape" | "auto-timeout" | "action-complete" = "manual") => {
    if (phase !== "result" || isDismissing) return;
    setIsDismissing(true);
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setPhase("idle");
      setTranscript("");
      setInterim("");
      setResultText("");
      setResultMode("dictation");
      setAssistantResult(null);
      setResultMessage("");
      setErrorMessage("");
      setIsExpanded(false);
      setIsExpandable(false);
      setIsResultHovered(false);
      setIsDismissing(false);
      void window.voxly.hideShortcutOverlay(reason).catch((error: unknown) => {
        console.error("Could not hide the completed notch.", error);
      });
    }, RESULT_EXIT_ANIMATION_MS);
  }, [isDismissing, phase]);

  const onTranscript = useCallback((text: string, isFinal: boolean) => {
    if (isFinal) {
      setTranscript((current) => `${current}${current ? " " : ""}${text}`);
      setInterim("");
    } else {
      setInterim(text);
    }
  }, []);
  const onAudioLevel = useCallback((level: number) => setAudioLevel(level), []);
  const capture = useVoiceCapture({
    onTranscript,
    onAudioLevel,
    webSpeechPreviewEnabled: state.preferences.webSpeechPreviewEnabled ?? false,
    webSpeechPreviewConsentGranted: state.preferences.webSpeechPreviewConsentGranted ?? false,
  });
  const shortcutLabel = getVoiceShortcutPreset(state.preferences.shortcutAccelerator).label;
  const assistantOutput = assistantResult?.email
    ? formatEmailDraft(
        assistantResult.email.to,
        assistantResult.email.subject,
        assistantResult.email.body,
      )
    : stripAssistantMarkdown(assistantResult?.text ?? resultText);
  const isAssistantResult = phase === "result" && assistantResult !== null;
  const isGreetingResult = isAssistantResult && assistantResult?.intent === "greeting";
  const isNoSpeechNotice = phase === "error" && errorMessage === "Didn't catch that. Try speaking a little longer.";

  const playStartCue = useCallback(async () => {
    try {
      await playAudioCue("dictation-start", notchSettings);
    } catch (error) {
      console.error("Could not play the notch recording-start cue.", error);
    }
  }, [notchSettings]);

  const finishCapture = useCallback(async (
    sessionId: string,
    task: "voice" | "selection-rewrite",
  ) => {
    if (activeSessionRef.current !== sessionId) return;
    activeSessionRef.current = null;
    processingSessionRef.current = sessionId;
    setPhase("processing");
    setErrorMessage("");
    setResultText("");
    setAssistantResult(null);
    setIsStreamingAssistant(false);
    try {
      const result = await capture.finish(task === "selection-rewrite" ? "selection-rewrite" : "shortcut");
      processingSessionRef.current = null;
      if (result.noSpeech) {
        setAssistantResult(null);
        setErrorMessage("Didn't catch that. Try speaking a little longer.");
        setAudioLevel(0);
        setPhase("error");
        return;
      }
      let isGmailConnected = false;
      let connectedEmail: string | null = null;
      if (result.assistantResult?.intent === "email_draft") {
        try {
          const status = await window.voxly.getGoogleStatus();
          isGmailConnected = status.connected && status.gmailEnabled;
          connectedEmail = status.accountEmail ?? null;
          setGoogleAccountEmail(connectedEmail);
        } catch (error) {
          console.error("Could not check Gmail draft availability.", error);
        }
      }
      void playAudioCue("dictation-stop", notchSettings).catch((error: unknown) => {
        console.error("Could not play the notch recording-stop cue.", error);
      });
      setIsStreamingAssistant(false);
      setAssistantResult(result.assistantResult ?? null);
      setResultText(result.outputText);
      setResultMode(result.mode);
      setResultSessionId(sessionId);
      setAudioLevel(0);
      if (result.assistantResult?.email) {
        const email = result.assistantResult.email;
        const accountLabel = email.gmailAccountEmail || connectedEmail;
        if (email.compositionError) {
          setResultMessage(email.compositionError);
        } else if (email.gmailDraftId) {
          setResultMessage(accountLabel ? `Draft saved in ${accountLabel}` : "Draft saved in Gmail");
        } else if (email.gmailDraftError) {
          setResultMessage(email.gmailDraftError);
        } else if (email.gmailDraftSkipReason) {
          setResultMessage(email.gmailDraftSkipReason);
        } else if (!isGmailConnected) {
          setResultMessage("Connect Google to save drafts");
        }
        if (
          isGmailConnected &&
          !email.gmailDraftId &&
          !email.compositionError &&
          !state.preferences.gmailAutoDraftConsentGranted &&
          !state.preferences.gmailAutoDraftConsentDeclined
        ) {
          setGmailConsentOpen(true);
        }
      }
      if (result.assistantResult?.intent === "greeting") {
        setResultMessage("");
      } else {
      const pasteResult = await window.voxly.autoInsertShortcutResult(
        sessionId,
        result.outputText,
        result.mode === "prompt" ? "prompt" : undefined,
      );
        if (!result.assistantResult?.email) setResultMessage(pasteResult.message);
      }
      if (result.assistantResult) {
        setIsExpanded(true);
        setIsExpandable(false);
        const actionCard = ["email_draft", "short_message", "rewrite"].includes(result.assistantResult.intent);
        resetResultCountdown(actionCard ? ACTION_RESULT_AUTO_DISMISS_MS : PLAIN_RESULT_AUTO_DISMISS_MS);
        setPhase("result");
        return;
      }
      setIsExpanded(false);
      setIsExpandable(false);
      resetResultCountdown(result.mode === "prompt" ? ACTION_RESULT_AUTO_DISMISS_MS : PLAIN_RESULT_AUTO_DISMISS_MS);
      setPhase("result");
    } catch (error) {
      processingSessionRef.current = null;
      setIsStreamingAssistant(false);
      console.error("Could not finish shortcut dictation.", error);
      setErrorMessage(error instanceof Error ? error.message : "Could not process this recording.");
      setAudioLevel(0);
      setPhase("error");
    }
  }, [capture.finish, notchSettings, resetResultCountdown]);

  const handleShortcutEvent = useCallback((event: ShortcutEvent) => {
    if (event.phase === "start") {
      if (pendingStartRef.current || activeSessionRef.current) return;
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      const task = event.task ?? "voice";
      setTranscript("");
      setInterim("");
      setResultText("");
      setResultMode("dictation");
      setAssistantResult(null);
      setResultMessage("");
      setResultSessionId(null);
      setGmailConsentOpen(false);
      setErrorMessage("");
      setCopyState("idle");
      setAudioLevel(0);
      setIsStreamingAssistant(false);
      setIsExpanded(false);
      setIsExpandable(false);
      setIsResultHovered(false);
      setResultHeight(96);
      setIsDismissing(false);
      resetResultCountdown();
      processingSessionRef.current = null;
      setPhase("listening");
      activeTaskRef.current = task;
      const starting = (async () => {
        if (task === "selection-rewrite") {
          const selection = await window.voxly.captureSelectedText(event.sessionId);
          if (!selection.selectedText.trim()) throw new Error("Select text in the target app before using rewrite.");
          const approved = await window.voxly.requestSelectionRewriteConsent(
            event.sessionId,
            selection.selectedText,
          );
          if (!approved) throw new Error("Selection rewrite cancelled.");
        }
        await playStartCue();
        return capture.start(event.sessionId);
      })();
      const pending = { sessionId: event.sessionId, task, promise: starting };
      pendingStartRef.current = pending;
      void starting.then((started) => {
        if (pendingStartRef.current === pending) pendingStartRef.current = null;
        if (started) {
          activeSessionRef.current = event.sessionId;
        } else {
          void window.voxly.cancelShortcutSession(event.sessionId).catch((error: unknown) => {
            console.error("Could not cancel the unavailable shortcut session.", error);
          });
          setErrorMessage("Microphone access is unavailable. Check Voxly's microphone permission.");
          setPhase("error");
        }
      }).catch((error: unknown) => {
        if (pendingStartRef.current === pending) pendingStartRef.current = null;
        void window.voxly.cancelShortcutSession(event.sessionId).catch((cancelError: unknown) => {
          console.error("Could not cancel the rejected shortcut session.", cancelError);
        });
        console.error("Could not start shortcut dictation.", error);
        setErrorMessage(error instanceof Error ? error.message : "Could not start recording.");
        setPhase("error");
      });
      return;
    }

    const pending = pendingStartRef.current;
    if (pending?.sessionId === event.sessionId) {
      void pending.promise.then((started) => {
        if (pendingStartRef.current === pending) pendingStartRef.current = null;
        if (started) {
          activeSessionRef.current = event.sessionId;
          void finishCapture(event.sessionId, pending.task);
        }
      }).catch((error: unknown) => {
        if (pendingStartRef.current === pending) pendingStartRef.current = null;
        console.error("Could not start shortcut dictation.", error);
        setErrorMessage(error instanceof Error ? error.message : "Could not start recording.");
        setPhase("error");
      });
    } else if (activeSessionRef.current === event.sessionId) {
      void finishCapture(event.sessionId, activeTaskRef.current);
    }
  }, [capture.start, finishCapture, playStartCue, resetResultCountdown]);

  useEffect(() => {
    const unsubscribe = window.voxly.onShortcutEvent(handleShortcutEvent);
    const unsubscribeAssistant = window.voxly.onAssistantToken((sessionId, token) => {
      if (processingSessionRef.current !== sessionId) return;
      setIsStreamingAssistant(true);
      setResultText((current) => current + token);
      setPhase("result");
    });
    const unsubscribeSettings = window.voxly.onNotchSettingsChanged(setNotchSettings);
    const unsubscribeDismiss = window.voxly.onNotchDismissResult((reason) => {
      dismissResult(reason === "escape" ? "escape" : "manual");
    });
    window.voxly.notifyShortcutOverlayReady();
    return () => {
      unsubscribe();
      unsubscribeAssistant();
      unsubscribeSettings();
      unsubscribeDismiss();
    };
  }, [dismissResult, handleShortcutEvent]);

  useEffect(() => {
    const notchState: NotchOverlayState = phase === "listening"
      ? { phase, level: audioLevel }
      : phase === "processing"
        ? { phase }
        : phase === "result"
          ? {
              phase,
              text: assistantOutput,
              width: resultWidth,
              expanded: isExpanded || Boolean(assistantResult),
              editable: false,
              height: resultHeight,
            }
          : phase === "error"
            ? { phase, message: errorMessage || capture.error || "Could not complete recording." }
            : { phase: "idle" };
    window.voxly.reportNotchState(notchState);
  }, [assistantOutput, assistantResult, audioLevel, capture.error, errorMessage, isExpanded, phase, resultHeight, resultWidth]);

  useEffect(() => {
    if (phase === "error") {
      const timer = window.setTimeout(() => {
        if (isNoSpeechNotice) {
          setIsDismissing(true);
          window.setTimeout(() => {
            setPhase("idle");
            setIsDismissing(false);
            void window.voxly.hideShortcutOverlay("error-timeout").catch((error: unknown) => {
              console.error("Could not collapse the failed notch.", error);
            });
          }, 180);
        } else {
          setPhase("idle");
          void window.voxly.hideShortcutOverlay("error-timeout").catch((error: unknown) => {
            console.error("Could not collapse the failed notch.", error);
          });
        }
      }, isNoSpeechNotice ? NO_SPEECH_NOTICE_MS : 3_000);
      return () => window.clearTimeout(timer);
    }
    if (phase !== "result" || isStreamingAssistant || isResultHovered || isDismissing) return;

    countdownClock.start();
    const timer = window.setInterval(() => {
      const remaining = countdownClock.remaining();
      setCountdownMs(remaining);
      if (remaining === 0) {
        countdownClock.pause();
        dismissResult("auto-timeout");
      }
    }, 50);
    return () => {
      window.clearInterval(timer);
      countdownClock.pause();
    };
  }, [countdownClock, dismissResult, isDismissing, isNoSpeechNotice, isResultHovered, isStreamingAssistant, phase]);

  useLayoutEffect(() => {
    if (phase !== "result") return;
    const root = overlayRef.current;
    const header = headerRef.current;
    const body = resultBodyRef.current;
    const footer = resultFooterRef.current;
    const countdown = countdownRef.current;
    const card = body?.parentElement;
    if (!root || !header || !body || !footer || !countdown || !card) return;

    const measure = () => {
      const naturalRoot = root.cloneNode(true) as HTMLElement;
      naturalRoot.style.cssText += ";position:fixed;left:-10000px;top:0;width:max-content;min-width:0;max-width:none;height:auto;min-height:0;max-height:none;overflow:visible;transition:none;pointer-events:none;";
      const naturalCard = naturalRoot.querySelector<HTMLElement>(".shortcut-overlay-result");
      const naturalBody = naturalRoot.querySelector<HTMLElement>(".shortcut-overlay-result-body");
      const naturalHeader = naturalRoot.querySelector<HTMLElement>(".shortcut-overlay-header");
      const naturalStatus = naturalRoot.querySelector<HTMLElement>(".shortcut-overlay-result-status");
      const naturalActions = naturalRoot.querySelector<HTMLElement>(".shortcut-overlay-result-actions");
      if (naturalCard && naturalBody && naturalHeader && naturalStatus && naturalActions) {
        naturalCard.style.cssText += ";position:relative;inset:auto;width:max-content;min-width:0;max-width:none;height:auto;min-height:0;max-height:none;flex:none;overflow:visible;";
        naturalBody.style.cssText += ";width:max-content;min-width:0;max-width:none;height:auto;min-height:0;max-height:none;flex:none;overflow:visible;";
        for (const element of naturalBody.querySelectorAll<HTMLElement>("*")) {
          element.style.whiteSpace = "nowrap";
          element.style.maxWidth = "none";
          element.style.overflowWrap = "normal";
        }
        naturalHeader.style.width = "max-content";
        naturalHeader.style.maxWidth = "none";
        naturalStatus.style.width = "max-content";
        naturalStatus.style.whiteSpace = "nowrap";
        naturalActions.style.width = "max-content";
        naturalActions.style.flexWrap = "nowrap";
        document.body.appendChild(naturalRoot);
        const naturalContentWidth = Math.max(
          naturalBody.scrollWidth,
          naturalStatus.scrollWidth,
          Math.max(0, naturalHeader.scrollWidth - 36),
        );
        setResultWidth((current) => {
          const next = computeContentFitWidth({
            contentWidth: naturalContentWidth,
            actionsWidth: naturalActions.scrollWidth,
            horizontalPadding: 36,
          }, 190, 500);
          return current === next ? current : next;
        });
        naturalRoot.remove();
      }

      const rootStyle = getComputedStyle(root);
      const cardStyle = getComputedStyle(card);
      const footerStyle = getComputedStyle(footer);
      const pixels = (value: string) => Number.parseFloat(value) || 0;
      const bodyContent = body.firstElementChild;
      const naturalBodyHeight = bodyContent
        ? bodyContent.getBoundingClientRect().height
        : body.scrollHeight;
      const naturalHeight =
        header.getBoundingClientRect().height +
        naturalBodyHeight +
        footer.scrollHeight +
        countdown.getBoundingClientRect().height +
        pixels(rootStyle.paddingTop) +
        pixels(rootStyle.paddingBottom) +
        pixels(cardStyle.paddingTop) +
        pixels(cardStyle.paddingBottom) +
        pixels(cardStyle.gap) +
        pixels(footerStyle.marginTop);
      const nextHeight = Math.max(96, Math.min(380, Math.ceil(naturalHeight)));
      setResultHeight((current) => current === nextHeight ? current : nextHeight);
      setIsExpandable(body.scrollHeight > body.clientHeight + 1);
    };

    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(header);
    observer.observe(body);
    observer.observe(footer);
    observer.observe(countdown);
    observer.observe(footer.querySelector(".shortcut-overlay-result-status") as Element);
    observer.observe(footer.querySelector(".shortcut-overlay-result-actions") as Element);
    for (const child of body.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [
    assistantOutput,
    assistantResult,
    gmailConsentOpen,
    isExpanded,
    isStreamingAssistant,
    phase,
    resultMessage,
    resultText,
  ]);

  useEffect(() => () => {
    if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
  }, []);

  useEffect(() => {
    if (phase !== "result" && phase !== "error") return;
    if (phase === "result" && isStreamingAssistant) return;
    if (isNoSpeechNotice) return;
    const cue = phase === "result" ? "result-card" : "error";
    void playAudioCue(cue, notchSettings).catch((error: unknown) => {
      console.error(`Could not play the ${cue} cue.`, error);
    });
  }, [isNoSpeechNotice, isStreamingAssistant, notchSettings, phase]);

  async function copyResult() {
    try {
      await window.voxly.copyText(assistantOutput);
      setCopyState("copied");
      if (assistantResult && assistantResult.intent !== "greeting") dismissResult("action-complete");
    } catch (error) {
      console.error("Could not copy the shortcut result.", error);
      setCopyState("error");
    }
  }

  async function pastePromptHere() {
    if (!resultSessionId || !assistantOutput.trim() || isPromptPasteBusy) return;
    setIsPromptPasteBusy(true);
    try {
      const result = await window.voxly.pasteText(resultSessionId, assistantOutput);
      setResultMessage(result.message);
    } catch {
      setResultMessage("The prompt could not be inserted. Use Copy to keep it ready.");
    } finally {
      setIsPromptPasteBusy(false);
    }
  }

  function updateEmailDraft(patch: Partial<GmailEmailDraft>) {
    setAssistantResult((current) => current?.email
      ? {
          ...current,
          email: {
            ...current.email,
            ...patch,
            ...(patch.to !== undefined
              ? { heardAddress: undefined, recipientNote: undefined, recipientCandidates: undefined }
              : {}),
          },
        }
      : current);
  }

  async function retryAutomaticDraft(grantConsent = false) {
    if (!resultSessionId || !assistantResult?.email) return;
    setIsAssistantActionBusy(true);
    setResultMessage("Saving draft to Gmail...");
    try {
      const response = await window.voxly.retryAutomaticGmailDraft(resultSessionId, assistantResult.email, grantConsent);
      if (!response.ok) {
        setAssistantResult((current) => current?.email
          ? {
              ...current,
              email: {
                ...current.email,
                gmailDraftError: response.message,
                gmailReconnectNeeded: response.code === "gmail_reconnect",
              },
            }
          : current);
        setResultMessage(response.message);
        return;
      }
      const saved = response.result;
      const savedAccount = saved.accountEmail ?? googleAccountEmail ?? undefined;
      if (savedAccount) setGoogleAccountEmail(savedAccount);
      setAssistantResult((current) => current?.email
        ? {
            ...current,
            email: {
              ...current.email,
              gmailDraftId: saved.id,
              gmailAccountEmail: savedAccount,
              gmailDraftError: undefined,
              gmailDraftSkipReason: undefined,
              gmailReconnectNeeded: false,
            },
          }
        : current);
      setResultMessage(savedAccount ? `Draft saved in ${savedAccount}` : "Draft saved in Gmail");
    } catch (error) {
      console.error("Could not retry the Gmail draft.", error);
      const message = error instanceof Error ? error.message : "The Gmail draft could not be saved.";
      setAssistantResult((current) => current?.email
        ? { ...current, email: { ...current.email, gmailDraftError: message } }
        : current);
      setResultMessage(message);
    } finally {
      setIsAssistantActionBusy(false);
    }
  }

  async function confirmGmailConsent() {
    setGmailConsentOpen(false);
    updatePreferences({
      gmailAutoDraftConsentGranted: true,
      gmailAutoDraftConsentDeclined: false,
      autoCreateGmailDraft: true,
    });
    await retryAutomaticDraft(true);
  }

  function declineGmailConsent() {
    setGmailConsentOpen(false);
    updatePreferences({
      gmailAutoDraftConsentGranted: false,
      gmailAutoDraftConsentDeclined: true,
      autoCreateGmailDraft: false,
    });
    const skipReason = "Auto-draft off: Gmail draft consent declined.";
    setAssistantResult((current) => current?.email
      ? { ...current, email: { ...current.email, gmailDraftSkipReason: skipReason } }
      : current);
    setResultMessage(skipReason);
  }

  async function reconnectGmail() {
    try {
      const status = await window.voxly.connectGoogle();
      if (!status.connected || !status.gmailEnabled) {
        setResultMessage("Gmail could not be reconnected. Please try again from Settings.");
      }
    } catch (error) {
      console.error("Could not reconnect Gmail.", error);
      setResultMessage(error instanceof Error ? error.message : "Gmail could not be reconnected.");
    }
  }

  async function hideOverlay() {
    try {
      await window.voxly.hideShortcutOverlay();
    } catch (error) {
      console.error("Could not hide the shortcut overlay.", error);
    }
  }

  const displayedTranscript = [transcript, interim].filter(Boolean).join(" ");
  const isBusy = phase === "listening" || phase === "processing" || isStreamingAssistant || isAssistantActionBusy;

  return (
    <main
      ref={overlayRef}
      className={`shortcut-overlay shortcut-overlay--${phase}${isGreetingResult ? " shortcut-overlay--greeting" : ""}${isNoSpeechNotice ? " shortcut-overlay--notice" : ""}${isExpanded ? " shortcut-overlay--expanded" : ""}${isDismissing ? " shortcut-overlay--dismissing" : ""}${notchSettings.glowEnabled ? "" : " shortcut-overlay--no-glow"}`}
      data-testid="shortcut-overlay"
      data-state={phase}
      role="status"
      aria-live="polite"
    >
      {phase !== "error" && <header ref={headerRef} className="shortcut-overlay-header">
        <div className="shortcut-overlay-brand">
            <span className="shortcut-overlay-mark"><AudioLines size={17} /></span>
          <span>Voxly</span>
        </div>
        <span className="shortcut-overlay-mode">
          {state.preferences.shortcutMode === "hold" ? "Hold" : "Toggle"} {shortcutLabel}
        </span>
        <div className="shortcut-overlay-state" data-testid="shortcut-overlay-state">
          {phase === "listening" && <><span className="shortcut-listening-dot" /> Listening</>}
          {phase === "processing" && <><LoaderCircle className="shortcut-overlay-spinner" size={15} /> Processing</>}
          {phase === "result" && isStreamingAssistant && <><LoaderCircle className="shortcut-overlay-spinner" size={15} /> Answering</>}
          {phase === "result" && !isStreamingAssistant && <><Check size={16} /> Ready</>}
          {phase === "idle" && "Ready for your shortcut"}
        </div>
        <button
          className="shortcut-overlay-close"
          type="button"
          onClick={() => void hideOverlay()}
          disabled={isBusy}
          aria-label="Hide shortcut overlay"
        >
          <X size={18} />
        </button>
        {isAssistantResult && (
          <button
            className="shortcut-overlay-assistant-copy"
            type="button"
            onClick={() => void copyResult()}
            aria-label={copyState === "copied" ? "Copied" : copyState === "error" ? "Copy failed" : "Copy result"}
            title={copyState === "copied" ? "Copied" : "Copy result"}
            disabled={!assistantOutput.trim()}
          >
            {copyState === "copied" ? <Check size={16} /> : <Copy size={16} />}
          </button>
        )}
      </header>}

      {phase === "listening" && (
        <section className="shortcut-overlay-live">
          <span className="shortcut-overlay-wave" aria-label="Microphone input level">
            {[0.55, 0.9, 1, 0.72, 0.42].map((scale, index) => (
              <i
                key={index}
                aria-hidden="true"
                style={{ height: `${Math.max(3, Math.round(audioLevel * 25 * scale))}px` }}
              />
            ))}
          </span>
          <p>{displayedTranscript || capture.warning || "Listening"}</p>
        </section>
      )}
      {phase === "processing" && (
        <section className="shortcut-overlay-live">
          <span className="notch-loading-dots" aria-label="Processing"><i /><i /><i /></span>
          <p>Processing</p>
        </section>
      )}
      {phase === "result" && (
        <section
          className="shortcut-overlay-result"
          onMouseEnter={() => {
            setIsResultHovered(true);
            setCountdownMs(countdownClock.pause());
            void window.voxly.setNotchPointerMode("copy");
          }}
          onMouseLeave={() => {
            setIsResultHovered(false);
            void window.voxly.setNotchPointerMode("passthrough");
          }}
        >
          <div className="shortcut-overlay-result-body" data-testid="shortcut-result-body" ref={resultBodyRef}>
            {assistantResult?.email ? (
              <div className="shortcut-assistant-email" data-testid="assistant-email-result">
                <label className="shortcut-assistant-email-recipient">
                  <span>To</span>
                  <input
                    value={assistantResult.email.to}
                    placeholder={assistantResult.email.heardAddress
                      ? "Check address"
                      : "Type an email address"}
                    onMouseDown={() => void window.voxly.setShortcutOverlayEditable(true)}
                    onFocus={() => void window.voxly.setShortcutOverlayEditable(true)}
                    onBlur={() => void window.voxly.setShortcutOverlayEditable(false)}
                    onChange={(event) => updateEmailDraft({ to: event.target.value })}
                    aria-label="Email recipient"
                  />
                </label>
                {assistantResult.email.heardAddress && <small className="shortcut-email-heard-note">Check address: heard “{assistantResult.email.heardAddress}”</small>}
                {assistantResult.email.recipientNote && <small className="shortcut-email-recipient-note">{assistantResult.email.recipientNote}</small>}
                {(assistantResult.email.recipientCandidates ?? []).length > 0 && (
                  <div className="shortcut-email-contact-choices" role="group" aria-label="Choose a recipient contact">
                    {assistantResult.email.recipientCandidates?.map((contact) => (
                      <button key={contact.id} type="button" onClick={() => updateEmailDraft({ to: contact.email })}>
                        {contact.displayName} · {contact.email}
                      </button>
                    ))}
                  </div>
                )}
                <label><span>Subject</span><strong>{assistantResult.email.subject || "(no subject)"}</strong></label>
                <label className="shortcut-assistant-email-body"><span>Body</span><p>{assistantResult.email.body}</p></label>
                {assistantResult.email.gmailDraftId && (
                  <div className="shortcut-email-gmail-status" role="status">
                    <span>
                      {assistantResult.email.gmailAccountEmail || googleAccountEmail
                        ? `Draft saved in ${assistantResult.email.gmailAccountEmail || googleAccountEmail}`
                        : "Draft saved in Gmail"}
                    </span>
                    <button
                      type="button"
                      onClick={() => void window.voxly.openExternal(
                        buildGmailDraftsUrl(assistantResult.email?.gmailAccountEmail || googleAccountEmail),
                      )}
                    >
                      <ExternalLink size={13} /> Open in Gmail
                    </button>
                  </div>
                )}
                {assistantResult.email.gmailDraftError && (
                  <div className="shortcut-email-gmail-error" role="alert">
                    <span>{assistantResult.email.gmailDraftError}</span>
                    {assistantResult.email.gmailReconnectNeeded
                      ? <button type="button" onClick={() => void reconnectGmail()}>Reconnect Google</button>
                      : <button type="button" onClick={() => void retryAutomaticDraft()} disabled={isAssistantActionBusy}>Try again</button>}
                  </div>
                )}
                {!assistantResult.email.gmailDraftId &&
                  !assistantResult.email.gmailDraftError &&
                  assistantResult.email.gmailDraftSkipReason &&
                  !gmailConsentOpen && (
                  <div className="shortcut-email-gmail-skip" role="status">
                    <span>{assistantResult.email.gmailDraftSkipReason}</span>
                  </div>
                )}
                {gmailConsentOpen && !assistantResult.email.compositionError && (
                  <div className="shortcut-email-gmail-consent" role="dialog" aria-label="Confirm automatic Gmail drafts">
                    <p>
                      Voxly will send the recipient, subject and body of emails you dictate to Gmail to save them as a DRAFT in your Drafts folder. Voxly never sends, deletes or edits existing emails.
                    </p>
                    <div className="shortcut-email-gmail-consent-actions">
                      <button type="button" onClick={() => void confirmGmailConsent()} disabled={isAssistantActionBusy}>
                        Save drafts automatically
                      </button>
                      <button type="button" onClick={declineGmailConsent} disabled={isAssistantActionBusy}>
                        No thanks
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : assistantResult ? (
              <div className="shortcut-assistant-text" data-testid="assistant-text-result">
                <AssistantMarkdown text={assistantResult.text} />
              </div>
            ) : (
              <AssistantMarkdown text={resultText || "No text was returned."} />
            )}
          </div>
          {!isStreamingAssistant && (
            <footer className="shortcut-overlay-result-footer" ref={resultFooterRef}>
              <div className="shortcut-overlay-result-status" data-testid="shortcut-result-status">
                {resultMessage}
              </div>
              <div className="shortcut-overlay-result-actions">
                {!assistantResult && (isExpandable || isExpanded) && (
                  <button
                    className="shortcut-overlay-expand"
                    type="button"
                    onClick={() => setIsExpanded((expanded) => !expanded)}
                    aria-expanded={isExpanded}
                  >
                    {isExpanded ? "Collapse" : "Expand"}
                  </button>
                )}
                {!assistantResult && <button
                  type="button"
                  className="shortcut-overlay-copy"
                  onClick={() => void copyResult()}
                  aria-label={copyState === "copied" ? "Copied" : copyState === "error" ? "Copy failed" : "Copy result"}
                  disabled={!assistantOutput.trim()}
                >
                  {copyState === "copied" ? <Check size={16} /> : <Copy size={16} />}
                  {copyState === "copied" ? "Copied" : copyState === "error" ? "Copy failed" : "Copy"}
                </button>}
                {resultMode === "prompt" && (
                  <button
                    type="button"
                    className="shortcut-overlay-expand"
                    onClick={() => void pastePromptHere()}
                    disabled={isPromptPasteBusy || !assistantOutput.trim()}
                  >
                    <ClipboardPaste size={15} /> {isPromptPasteBusy ? "Pasting…" : "Paste here"}
                  </button>
                )}
              </div>
            </footer>
          )}
          {!isStreamingAssistant && (
            <div className="shortcut-overlay-result-countdown" aria-hidden="true" ref={countdownRef}>
              <span style={{ transform: `scaleX(${countdownMs / countdownLifetimeMs})` }} />
            </div>
          )}
        </section>
      )}
      {phase === "error" && (
        <section className="shortcut-overlay-error" role={isNoSpeechNotice ? "status" : "alert"}>
          {isNoSpeechNotice ? <Info size={18} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
          <div className="shortcut-overlay-error-copy">
            <p>{isNoSpeechNotice ? "No speech heard" : errorMessage || capture.error || "Could not complete recording."}</p>
            {isNoSpeechNotice && <small>Try speaking a little longer</small>}
          </div>
        </section>
      )}
    </main>
  );
}

function renderMarkdownInline(children: AssistantMarkdownInline[], keyPrefix: string) {
  return children.map((child, index) => child.type === "bold"
    ? <strong key={`${keyPrefix}-${index}`}>{child.text}</strong>
    : <span key={`${keyPrefix}-${index}`}>{child.text}</span>);
}

function AssistantMarkdown({ text }: { text: string }) {
  return (
    <div className="shortcut-assistant-markdown" data-testid="assistant-markdown">
      {parseAssistantMarkdown(text).map((block, index) => {
        if (block.type === "paragraph") {
          return <p key={`paragraph-${index}`}>{renderMarkdownInline(block.children, `paragraph-${index}`)}</p>;
        }
        const List = block.type === "ordered-list" ? "ol" : "ul";
        return (
          <List key={`${block.type}-${index}`}>
            {block.items.map((item, itemIndex) => (
              <li key={`item-${itemIndex}`}>{renderMarkdownInline(item, `list-${index}-${itemIndex}`)}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
