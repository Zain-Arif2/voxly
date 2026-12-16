import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, ExternalLink, Mic, MicOff, X } from "lucide-react";
import type {
  AudioCueSettings,
  MeetingPlatform,
  MeetingPrompt,
  NotchSettings,
} from "../../../shared/contracts";
import {
  MEETING_PROMPT_TIMEOUT_MS,
  MEETING_REMINDER_TIMEOUT_MS,
  MEETING_SUMMARY_READY_TIMEOUT_MS,
  getMeetingOverlayState,
  getMeetingPromptTimeoutMs,
  scheduleMeetingPromptTimeout,
} from "../../../shared/meetingOverlay";
import { isAudioCueEnabled } from "../audioCueScheduler";
import { playAudioCue } from "../audioCues";
import { useVoiceCapture } from "../voice/useVoiceCapture";
import { getAudioCaptureErrorMessage, getFriendlyAudioError } from "../../../shared/audioCapture";

const meetingPlatforms: Record<"zoom" | "teams" | "webex" | "slack" | "discord" | "chrome" | "edge" | "brave" | "firefox", MeetingPlatform> = {
  zoom: "Zoom",
  teams: "Microsoft Teams",
  webex: "Webex",
  slack: "Slack",
  discord: "Discord",
  chrome: "Chrome",
  edge: "Microsoft Edge",
  brave: "Brave",
  firefox: "Firefox",
};

const MEETING_CONSENT_SCRIM_PADDING = 16;

function platformFromMeetLink(meetLink: string | null): MeetingPlatform {
  if (!meetLink) return "In person";
  if (/meet\.google\.com/i.test(meetLink)) return "Google Meet";
  if (/zoom\.us/i.test(meetLink)) return "Zoom";
  if (/teams\.microsoft\.com/i.test(meetLink)) return "Microsoft Teams";
  return "Google Meet";
}

export function MeetingPromptPage() {
  const [prompt, setPrompt] = useState<MeetingPrompt | null>(null);
  const [includeSystemAudio, setIncludeSystemAudio] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recordingFinishedWithError, setRecordingFinishedWithError] = useState(false);
  const [meetingConsentGranted, setMeetingConsentGranted] = useState(false);
  const [showMeetingConsent, setShowMeetingConsent] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [cueSettings, setCueSettings] = useState<AudioCueSettings>({
    soundEnabled: true,
    dictationCuesEnabled: true,
    meetingCuesEnabled: true,
    popupSoundsEnabled: true,
  });
  const [remainingMs, setRemainingMs] = useState(MEETING_PROMPT_TIMEOUT_MS);
  const [pointerHovered, setPointerHovered] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const consentCardRef = useRef<HTMLElement | null>(null);
  const displayStreamRef = useRef<MediaStream | null>(null);
  const meetingIdRef = useRef<string | null>(null);
  const meetingTitleRef = useRef<string>("Meeting recording");
  const meetingPlatformRef = useRef<MeetingPlatform>("In person");
  const meetingSourceAppRef = useRef<string>("Voxly");
  const consentRecordSourceRef = useRef<"detected" | "reminder">("detected");
  const startingMeetingRef = useRef(false);
  const startedAtRef = useRef("");
  const pendingMeetingEndCueRef = useRef(false);
  const lastDetectedCueIdRef = useRef<string | null>(null);
  const timeoutRespondRef = useRef<(action: "not-now" | "call-ended-keep" | "reminder-dismiss") => void>(() => undefined);
  const reminderRemainingRef = useRef<number>(MEETING_REMINDER_TIMEOUT_MS);
  const capture = useVoiceCapture({ onTranscript: () => undefined });

  const stopDisplayStream = useCallback(() => {
    displayStreamRef.current?.getTracks().forEach((track) => track.stop());
    displayStreamRef.current = null;
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.voxly.onMeetingPromptChanged((nextPrompt) => {
      if (active) setPrompt(nextPrompt);
    });
    void window.voxly.getMeetingPrompt().then((currentPrompt) => {
      if (active) setPrompt(currentPrompt);
    }).catch((cause: unknown) => {
      console.error("Could not load the current meeting prompt.", cause);
      if (active) setError(cause instanceof Error ? cause.message : "Could not load the meeting prompt.");
    });
    void window.voxly.getSnapshot().then((snapshot) => {
      if (!active || !snapshot.workspace) return;
      const preferences = snapshot.workspace.preferences;
      setMeetingConsentGranted(preferences.meetingRecordingConsentGranted ?? false);
      setCueSettings({
        soundEnabled: preferences.soundEnabled,
        dictationCuesEnabled: preferences.dictationCuesEnabled,
        meetingCuesEnabled: preferences.meetingCuesEnabled,
        popupSoundsEnabled: preferences.popupSoundsEnabled,
      });
    }).catch((cause: unknown) => {
      console.error("Could not load meeting sound settings.", cause);
      if (active) setError(cause instanceof Error ? cause.message : "Could not load sound settings.");
    });
    const unsubscribeSettings = window.voxly.onNotchSettingsChanged((settings: NotchSettings) => {
      setCueSettings({
        soundEnabled: settings.soundEnabled,
        dictationCuesEnabled: settings.dictationCuesEnabled,
        meetingCuesEnabled: settings.meetingCuesEnabled,
        popupSoundsEnabled: settings.popupSoundsEnabled,
      });
    });
    return () => {
      active = false;
      unsubscribe();
      unsubscribeSettings();
      capture.stop();
      stopDisplayStream();
    };
  }, [capture.stop, stopDisplayStream]);

  useEffect(() => {
    if (
      capture.error &&
      (prompt?.kind === "recording" || prompt?.kind === "call-ended")
    ) {
      setRecordingFinishedWithError(true);
    }
  }, [capture.error, prompt?.kind]);

  useEffect(() => {
    setPointerHovered(false);
    if (!prompt) return;
    if (prompt.kind === "reminder") {
      reminderRemainingRef.current = MEETING_REMINDER_TIMEOUT_MS;
      setRemainingMs(MEETING_REMINDER_TIMEOUT_MS);
      if (prompt.recordingActive) return;
      return;
    }
    if (prompt.kind === "meeting-feedback" && prompt.stage === "ready") {
      reminderRemainingRef.current = MEETING_SUMMARY_READY_TIMEOUT_MS;
      setRemainingMs(MEETING_SUMMARY_READY_TIMEOUT_MS);
      return;
    }
    const timeoutMs = getMeetingPromptTimeoutMs(prompt.kind);
    const action = scheduleMeetingPromptTimeout(prompt.kind, (timeoutAction) => {
      timeoutRespondRef.current(timeoutAction);
    });
    if (!action) return;
    const startedAt = Date.now();
    setRemainingMs(timeoutMs);
    const interval = window.setInterval(() => {
      setRemainingMs(Math.max(0, timeoutMs - (Date.now() - startedAt)));
    }, 50);
    return () => {
      action();
      window.clearInterval(interval);
    };
  }, [prompt?.id, prompt?.kind, prompt?.kind === "reminder" ? prompt.recordingActive : false]);

  useEffect(() => {
    const activePrompt = prompt;
    const shouldAutoDismiss = activePrompt?.kind === "reminder"
      ? !activePrompt.recordingActive
      : activePrompt?.kind === "meeting-feedback" && activePrompt.stage === "ready";
    if (!activePrompt || !shouldAutoDismiss) return;
    if (pointerHovered) return;
    let lastTick = Date.now();
    const interval = window.setInterval(() => {
      const now = Date.now();
      const delta = Math.max(0, now - lastTick);
      lastTick = now;
      const nextRemaining = Math.max(0, reminderRemainingRef.current - delta);
      reminderRemainingRef.current = nextRemaining;
      setRemainingMs(nextRemaining);
      if (nextRemaining <= 0) {
        window.clearInterval(interval);
        if (activePrompt.kind === "meeting-feedback") {
          void window.voxly.respondToMeetingPrompt(activePrompt.id, "meeting-dismiss");
        } else {
          timeoutRespondRef.current("reminder-dismiss");
        }
      }
    }, 50);
    return () => window.clearInterval(interval);
  }, [
    pointerHovered,
    prompt?.id,
    prompt?.kind,
    prompt?.kind === "reminder" ? prompt.recordingActive : false,
    prompt?.kind === "meeting-feedback" ? prompt.stage : undefined,
  ]);

  useLayoutEffect(() => {
    if (!prompt || !surfaceRef.current) return;
    const surface = surfaceRef.current;
    const consentCard = showMeetingConsent ? consentCardRef.current : null;
    const reportSize = () => {
      const cardBounds = consentCard?.getBoundingClientRect();
      const width = Math.ceil(consentCard
        ? Math.max(consentCard.scrollWidth, cardBounds?.width ?? 0) + MEETING_CONSENT_SCRIM_PADDING * 2
        : surface.scrollWidth);
      const height = Math.ceil(consentCard
        ? Math.max(consentCard.scrollHeight, cardBounds?.height ?? 0) + MEETING_CONSENT_SCRIM_PADDING * 2
        : surface.scrollHeight);
      if (width > 0 && height > 0) {
        window.voxly.reportMeetingPromptSize({ width, height });
      }
    };
    const observer = new ResizeObserver(reportSize);
    observer.observe(surface);
    if (consentCard) observer.observe(consentCard);
    reportSize();
    return () => {
      observer.disconnect();
    };
  }, [
    prompt,
    showMeetingConsent,
    busy,
    error,
    recordingFinishedWithError,
  ]);

  useEffect(() => {
    if (prompt?.kind !== "recording" || !startedAtRef.current) {
      setElapsedSeconds(0);
      return;
    }
    const updateElapsed = () => {
      const startedAt = Date.parse(startedAtRef.current);
      if (Number.isFinite(startedAt)) {
        setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
      }
    };
    updateElapsed();
    const interval = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(interval);
  }, [prompt?.kind, prompt?.id]);

  useEffect(() => {
    if (prompt?.kind !== "detected" || lastDetectedCueIdRef.current === prompt.id) return;
    if (!isAudioCueEnabled("meeting-detected", cueSettings)) return;
    lastDetectedCueIdRef.current = prompt.id;
    void playAudioCue("meeting-detected", cueSettings).catch((cause: unknown) => {
      console.error("Could not play the meeting-detected cue.", cause);
    });
  }, [cueSettings, prompt?.id, prompt?.kind]);

  useEffect(() => {
    if (prompt?.kind !== "call-ended" || !isAudioCueEnabled("meeting-end", cueSettings)) return;
    void playAudioCue("meeting-end", cueSettings).then((played) => {
      if (!played) pendingMeetingEndCueRef.current = true;
    }).catch((cause: unknown) => {
      console.error("Could not play the meeting-end cue.", cause);
    });
  }, [cueSettings, prompt?.id, prompt?.kind]);

  const reportStartFailure = useCallback(async (promptId: string, reason: unknown) => {
    const message = getFriendlyAudioError(reason);
    setError(message);
    try {
      await window.voxly.respondToMeetingPrompt(promptId, "record-failed");
    } catch (cause) {
      console.error("Could not report the failed meeting recording start.", cause);
    }
  }, []);

  async function startRecording() {
    if (!prompt || prompt.kind !== "detected" || busy || startingMeetingRef.current) return;
    if (!meetingConsentGranted) {
      consentRecordSourceRef.current = "detected";
      setShowMeetingConsent(true);
      return;
    }
    await beginPromptRecording();
  }

  async function startReminderRecording() {
    if (!prompt || prompt.kind !== "reminder" || prompt.recordingActive || busy || startingMeetingRef.current) return;
    if (!meetingConsentGranted) {
      consentRecordSourceRef.current = "reminder";
      setShowMeetingConsent(true);
      return;
    }
    await beginPromptRecording();
  }

  async function beginPromptRecording() {
    if (
      !prompt ||
      (prompt.kind !== "detected" && prompt.kind !== "reminder") ||
      busy ||
      startingMeetingRef.current
    ) return;
    const activePrompt = prompt;
    const isReminder = activePrompt.kind === "reminder";
    startingMeetingRef.current = true;
    setBusy(true);
    setError(null);
    const meetingId = `detected-meeting-${crypto.randomUUID()}`;
    const sessionId = `meeting-audio-${meetingId}`;
    meetingTitleRef.current = isReminder ? activePrompt.title : `${activePrompt.appName} meeting`;
    meetingPlatformRef.current = isReminder
      ? platformFromMeetLink(activePrompt.meetLink)
      : meetingPlatforms[activePrompt.appId];
    meetingSourceAppRef.current = isReminder ? "Voxly" : `${activePrompt.appId}.exe`;
    let captureReservation = false;
    try {
      const reservation = await window.voxly.setAudioCaptureActive(sessionId, true);
      if (!reservation.ok) {
        throw new Error(getAudioCaptureErrorMessage(reservation.code));
      }
      captureReservation = true;
      let additionalAudio: MediaStream | undefined;
      if (includeSystemAudio) {
        if (!navigator.mediaDevices.getDisplayMedia) {
          throw new Error("Windows loopback audio is not available in this environment.");
        }
        const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        if (displayStream.getAudioTracks().length === 0) {
          displayStream.getTracks().forEach((track) => track.stop());
          throw new Error("Windows did not provide computer audio. Try microphone-only recording.");
        }
        displayStreamRef.current = displayStream;
        additionalAudio = new MediaStream(displayStream.getAudioTracks());
      }

      if (captureReservation) await captureReservation;
      const started = await capture.start(sessionId, additionalAudio, true);
      if (!started) {
        throw new Error(capture.error ?? "Could not access a microphone. Check its permission and retry.");
      }
      startedAtRef.current = new Date().toISOString();
      try {
        await window.voxly.respondToMeetingPrompt(
          activePrompt.id,
          isReminder ? "reminder-record" : "record-started",
        );
      } catch (cause) {
        capture.stop();
        stopDisplayStream();
        throw cause;
      }
      meetingIdRef.current = meetingId;
    } catch (cause) {
      stopDisplayStream();
      await reportStartFailure(activePrompt.id, cause);
      if (captureReservation) {
        await window.voxly.setAudioCaptureActive(sessionId, false);
      }
      if (isReminder) meetingTitleRef.current = activePrompt.title;
      await playAudioCue("error", cueSettings).catch((soundError: unknown) => {
        console.error("Could not play the meeting recording error cue.", soundError);
      });
    } finally {
      startingMeetingRef.current = false;
      setBusy(false);
    }
  }

  async function confirmMeetingConsent() {
    setConsentBusy(true);
    setError(null);
    try {
      const confirmed = await window.voxly.confirmMeetingRecordingConsent();
      if (!confirmed) {
        setError("Recording consent could not be saved for this account.");
        return;
      }
      setMeetingConsentGranted(true);
      setShowMeetingConsent(false);
      await beginPromptRecording();
    } catch {
      setError("Recording consent could not be saved. Please try again.");
    } finally {
      setConsentBusy(false);
    }
  }

  async function stopRecording() {
    if (!prompt || busy || (!capture.isCapturing && !capture.isPaused)) return;
    setBusy(true);
    setError(null);
    try {
      const meetingId = meetingIdRef.current;
      if (!meetingId) throw new Error("The meeting recording session is unavailable.");
      const result = await capture.finishMeeting(
        { id: meetingId, title: meetingTitleRef.current, includeDesktopAudio: includeSystemAudio },
        async (sessionId, durationSeconds) => {
          const saved = await window.voxly.beginMeetingProcessing(sessionId, {
            id: meetingId,
            title: meetingTitleRef.current,
            startsAt: startedAtRef.current || new Date().toISOString(),
            durationSeconds,
            attendees: prompt.kind === "reminder" ? [] : [],
            platform: meetingPlatformRef.current,
            sourceApp: meetingSourceAppRef.current,
            notes: "",
          });
          if (!saved.ok) {
            throw new Error(saved.code === "consent_required"
              ? "Approve the meeting recording notice before recording."
              : "The recording could not be saved. Please try again.");
          }
        },
      );
      if (!result.ok) {
        setError(result.code === "transcript_unavailable"
          ? "No transcript was saved for this recording."
          : "Voxly couldn’t complete the summary. Your recording can be retried.");
        setRecordingFinishedWithError(true);
        return;
      }
      if (pendingMeetingEndCueRef.current) {
        pendingMeetingEndCueRef.current = false;
        await playAudioCue("meeting-end", cueSettings);
      } else {
        await playAudioCue("dictation-stop", cueSettings);
      }
      meetingIdRef.current = null;
      setRecordingFinishedWithError(false);
    } catch (cause) {
      console.error("Could not finish the detected meeting recording.", cause);
      setError(cause instanceof Error ? cause.message : "Could not finish meeting recording.");
      setRecordingFinishedWithError(true);
      await playAudioCue("error", cueSettings).catch((soundError: unknown) => {
        console.error("Could not play the meeting recording error cue.", soundError);
      });
    } finally {
      stopDisplayStream();
      setBusy(false);
    }
  }

  async function respond(action: "not-now" | "call-ended-keep") {
    if (!prompt || busy) return;
    setBusy(true);
    setError(null);
    try {
      await window.voxly.respondToMeetingPrompt(prompt.id, action);
    } catch (cause) {
      console.error("Could not update the meeting detection prompt.", cause);
      setError(cause instanceof Error ? cause.message : "Could not update the meeting prompt.");
    } finally {
      setBusy(false);
    }
  }

  async function dismissReminder(action: "reminder-dismiss" | "reminder-snooze") {
    if (!prompt || prompt.kind !== "reminder" || busy) return;
    setBusy(true);
    setError(null);
    try {
      await window.voxly.respondToMeetingPrompt(prompt.id, action);
    } catch (cause) {
      console.error("Could not update the calendar reminder.", cause);
      setError(cause instanceof Error ? cause.message : "Could not update the reminder.");
    } finally {
      setBusy(false);
    }
  }

  async function snoozeDetectedPrompt() {
    if (!prompt || prompt.kind !== "detected" || busy) return;
    setBusy(true);
    setError(null);
    try {
      await window.voxly.snoozeMeetingDetection();
      await window.voxly.respondToMeetingPrompt(prompt.id, "not-now");
    } catch (cause) {
      console.error("Could not snooze the meeting prompt.", cause);
      setError(cause instanceof Error ? cause.message : "Could not snooze the meeting prompt.");
    } finally {
      setBusy(false);
    }
  }
  timeoutRespondRef.current = (action) => {
    if (action === "reminder-dismiss") void dismissReminder(action);
    else void respond(action);
  };

  async function dismissFinishedRecording() {
    if (!prompt || busy) return;
    setBusy(true);
    try {
      await window.voxly.respondToMeetingPrompt(prompt.id, "recording-stopped");
    } catch (cause) {
      console.error("Could not dismiss the stopped meeting recording.", cause);
      setError(cause instanceof Error ? cause.message : "Could not dismiss the meeting prompt.");
    } finally {
      setBusy(false);
    }
  }

  const meetingOverlayState = prompt ? getMeetingOverlayState(prompt) : null;
  const overlayPhase = meetingOverlayState?.phase ?? "meeting-detected";
  const countdownVisible = prompt?.kind === "detected" || prompt?.kind === "call-ended" ||
    (prompt?.kind === "reminder" && !prompt.recordingActive);
  const countdownDuration = prompt?.kind === "reminder"
    ? MEETING_REMINDER_TIMEOUT_MS
    : prompt?.kind === "meeting-feedback"
      ? MEETING_SUMMARY_READY_TIMEOUT_MS
      : MEETING_PROMPT_TIMEOUT_MS;

  return (
    <>
    <main
      className={`meeting-prompt-card meeting-prompt-card--${overlayPhase}`}
      data-testid="meeting-overlay"
      data-state={overlayPhase}
      aria-live="polite"
      onMouseEnter={() => setPointerHovered(true)}
      onMouseLeave={() => setPointerHovered(false)}
    >
      <div ref={surfaceRef} className="meeting-notch-surface" key={`${prompt?.id ?? "empty"}-${overlayPhase}`}>
        <div className="meeting-prompt-row">
          {prompt && prompt.kind !== "recording" && prompt.kind !== "reminder" && prompt.kind !== "meeting-feedback" && (
            <div className="meeting-prompt-heading">
              <span className="meeting-prompt-icon"><Mic size={16} /></span>
              <div className="meeting-prompt-heading-copy">
                <span className="meeting-prompt-brand">Voxly</span>
                <h1>
                  {prompt?.kind === "call-ended"
                    ? "Meeting end detected, stop recording?"
                    : (prompt?.confidence === "low" ||
                      prompt?.appId === "chrome" ||
                      prompt?.appId === "edge" ||
                      prompt?.appId === "brave" ||
                      prompt?.appId === "firefox")
                      ? "Possible meeting detected"
                      : "Meeting detected"}
                </h1>
                {prompt?.kind === "detected" && prompt.appName && (
                  <span className="meeting-prompt-app">{prompt.appName}</span>
                )}
              </div>
            </div>
          )}

          {prompt?.kind === "detected" && (
            <div className="meeting-prompt-controls">
              <label
                className="meeting-audio-option"
                title="Include computer audio in the meeting recording."
              >
                <input
                  type="checkbox"
                  checked={includeSystemAudio}
                  onChange={(event) => setIncludeSystemAudio(event.target.checked)}
                />
                <span>System audio</span>
              </label>
              {capture.isStarting && <span className="meeting-prompt-feedback">Starting…</span>}
              {error && <span className="meeting-prompt-feedback" role="alert" title={error}>{error}</span>}
              <button
                className="button button-primary meeting-prompt-record"
                onClick={() => void startRecording()}
                disabled={busy || capture.isStarting}
                title="Voxly records only after you choose Record. Confirm everyone on the call has agreed."
              >
                <Mic size={14} /> {busy ? "Starting…" : "Record"}
              </button>
              <button
                className="meeting-prompt-close"
                type="button"
                onClick={() => void respond("not-now")}
                disabled={busy}
                aria-label="Dismiss meeting prompt"
                title="Dismiss"
              >
                <X size={16} />
              </button>
              <button
                className="button button-secondary meeting-prompt-snooze"
                type="button"
                onClick={() => void snoozeDetectedPrompt()}
                disabled={busy}
              >
                Snooze
              </button>
            </div>
          )}

          {prompt?.kind === "reminder" && (
            <section className="calendar-reminder-content" aria-label="Meeting reminder">
              <div className="calendar-reminder-copy">
                <span className="meeting-prompt-icon"><CalendarDays size={16} /></span>
                <div>
                  <span className="meeting-prompt-brand">Voxly</span>
                  <h1 title={prompt.title}>{prompt.title}</h1>
                  <span className="calendar-reminder-cue">{prompt.cueLabel}</span>
                </div>
              </div>
              <div className="calendar-reminder-actions">
                {!prompt.recordingActive && <label className="meeting-audio-option" title="Include computer audio in the meeting recording.">
                  <input type="checkbox" checked={includeSystemAudio} onChange={(event) => setIncludeSystemAudio(event.target.checked)} />
                  <span>Desktop audio</span>
                </label>}
                {prompt.recordingActive
                  ? <span className="meeting-prompt-feedback" role="status">Recording in progress</span>
                  : <button className="button button-primary" type="button" onClick={() => void startReminderRecording()} disabled={busy || capture.isStarting}>
                      <Mic size={14} /> {busy || capture.isStarting ? "Starting…" : "Record meeting"}
                    </button>}
                {prompt.meetLink && <button className="button button-secondary" type="button" onClick={() => {
                  try {
                    const url = new URL(prompt.meetLink!);
                    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid meeting link.");
                    void window.voxly.openExternal(url.toString()).catch((cause: unknown) => {
                      setError(cause instanceof Error ? cause.message : "Could not open this meeting link.");
                    });
                  } catch {
                    setError("This meeting link is not secure and cannot be opened.");
                  }
                }}><ExternalLink size={14} /> Join</button>}
                {error && <span className="meeting-prompt-feedback" role="alert" title={error}>{error}</span>}
                {!prompt.recordingActive && <>
                  <button className="button button-secondary" type="button" onClick={() => void dismissReminder("reminder-snooze")} disabled={busy}>Snooze 2 min</button>
                  <button className="meeting-prompt-close" type="button" onClick={() => void dismissReminder("reminder-dismiss")} disabled={busy} aria-label="Dismiss reminder" title="Dismiss"><X size={16} /></button>
                </>}
                {prompt.recordingActive && <button className="button button-danger" type="button" onClick={() => void stopRecording()} disabled={busy || capture.isProcessing || (!capture.isCapturing && !capture.isPaused)}><MicOff size={14} /> {busy ? "Saving…" : "Stop"}</button>}
              </div>
            </section>
          )}

          {prompt?.kind === "meeting-feedback" && (
            <section className="meeting-feedback-content" aria-label="Meeting summary status">
              <div className="meeting-feedback-copy">
                <span className="meeting-prompt-brand">Voxly</span>
                <strong className="meeting-feedback-heading" role={prompt.stage === "saving" ? "status" : undefined}>
                  {prompt.stage === "saving"
                    ? "Saving meeting..."
                    : prompt.stage === "ready"
                      ? "Summary ready"
                      : "Couldn't finish the summary"}
                </strong>
                {prompt.stage === "ready" && (
                  <span className="meeting-feedback-title" title={prompt.title}>{prompt.title}</span>
                )}
              </div>
              {prompt.stage !== "saving" && (
                <div className="meeting-feedback-actions">
                  {prompt.stage === "ready" && (
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => void window.voxly.respondToMeetingPrompt(prompt.id, "meeting-open")}
                    >
                      Open meeting
                    </button>
                  )}
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => void window.voxly.respondToMeetingPrompt(prompt.id, "meeting-dismiss")}
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </section>
          )}

          {prompt?.kind === "recording" && (
            <section
              className="meeting-prompt-recording"
              aria-label="Meeting recording"
            >
              <div className="meeting-prompt-actions">
                <span className="meeting-recording-status" data-testid="meeting-recording-timer">
                  <span className="meeting-recording-dot" aria-hidden="true" />
                  REC {formatRecordingTime(elapsedSeconds)}
                </span>
                {recordingFinishedWithError ? (
                  <button className="button button-secondary" onClick={() => void dismissFinishedRecording()} disabled={busy}>
                    Dismiss
                  </button>
                ) : (
                  <button
                    className="button button-danger"
                    onClick={() => void stopRecording()}
                    disabled={busy || capture.isProcessing || (!capture.isCapturing && !capture.isPaused)}
                  >
                    <MicOff size={14} /> {busy ? "Saving…" : "Stop"}
                  </button>
                )}
              </div>
            </section>
          )}

          {prompt?.kind === "call-ended" && (
            <section className="meeting-prompt-actions meeting-prompt-end">
              {(error || capture.error || capture.isProcessing) && (
                <span
                  className="meeting-prompt-feedback"
                  role={error || capture.error ? "alert" : "status"}
                  title={error || capture.error || "Transcribing and summarizing…"}
                >
                  {error || capture.error || "Processing…"}
                </span>
              )}
              {recordingFinishedWithError ? (
                <button className="button button-secondary" onClick={() => void dismissFinishedRecording()} disabled={busy}>
                  Dismiss
                </button>
              ) : (
                <>
                  <button
                    className="button button-secondary"
                    onClick={() => void respond("call-ended-keep")}
                    disabled={busy}
                    title="Keep recording and suppress this prompt for five minutes."
                  >
                    No
                  </button>
                  <button
                    className="button button-danger"
                    onClick={() => void stopRecording()}
                    disabled={busy || capture.isProcessing || (!capture.isCapturing && !capture.isPaused)}
                  >
                    {busy ? "Saving…" : "Yes"}
                  </button>
                </>
              )}
            </section>
          )}
        </div>

        {countdownVisible && (
          <div className="meeting-prompt-countdown" aria-label={`${Math.ceil(remainingMs / 1000)} seconds remaining`}>
            <span style={{ transform: `scaleX(${remainingMs / countdownDuration})` }} />
          </div>
        )}
      </div>
    </main>
    {showMeetingConsent && <div className="meeting-consent-scrim">
      <section ref={consentCardRef} className="meeting-consent-card" role="dialog" aria-modal="true" aria-labelledby="meeting-consent-heading">
        <span className="meeting-prompt-brand">Voxly</span>
        <h2 id="meeting-consent-heading">Before recording</h2>
        <p>Voxly records audio from your microphone and sends it to Groq to be transcribed and summarized. Recording starts only when you click Record.</p>
        <div className="meeting-consent-actions">
          <button className="button button-secondary" onClick={() => setShowMeetingConsent(false)} disabled={consentBusy}>Not now</button>
          <button className="button button-primary" onClick={() => void confirmMeetingConsent()} disabled={consentBusy}>{consentBusy ? "Saving…" : "I understand"}</button>
        </div>
      </section>
    </div>}
    </>
  );
}

function formatRecordingTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
  const remainder = (seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}
