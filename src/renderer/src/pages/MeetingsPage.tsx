import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Clock3,
  Copy,
  Download,
  FileAudio,
  LoaderCircle,
  Mail,
  MessageSquare,
  Mic,
  MoreHorizontal,
  Pause,
  Play,
  Video,
  X,
} from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type {
  GoogleIntegrationStatus,
  Meeting,
  MeetingProcessingRequest,
  MeetingStatus,
  McpServerInfo,
  GoogleCalendarEvent,
} from "../../../shared/contracts";
import { groupMeetingsByDate, meetingSummaryPreview } from "../../../shared/meetingList";
import { buildGmailDraftsUrl } from "../../../shared/emailDraft";
import { mapErrorToToastMessage } from "../../../shared/toastErrors";
import { useApp } from "../state/AppContext";
import { useToast } from "../components/ToastProvider";
import { emitGuideSignal, useGuideHighlight } from "../guides/GuideProgressContext";
import { useVoiceCapture } from "../voice/useVoiceCapture";
import { SkeletonList } from "../components/Skeletons";
import { useCalendarSync } from "../state/useCalendarSync";

const MEETING_RECORDING_CONSENT =
  "Voxly records audio from your microphone and sends it to Groq to be transcribed and summarized. Recording starts only when you click Record.";

function formatTime(date: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(date));
}

function formatDate(date: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(date));
}

function StatusTag({ status }: { status: MeetingStatus }) {
  const label = status === "live"
    ? "Live now"
    : status === "processing"
      ? "Generating"
      : status === "failed"
        ? "Needs retry"
        : status;
  return <span className={`status-tag ${status}`}>{status === "live" && <span className="status-live-dot" />}{label}</span>;
}


function ConsentDialog({
  busy,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return <div className="modal-backdrop" role="presentation">
    <section className="modal-card meeting-consent-dialog" role="dialog" aria-modal="true" aria-labelledby="meeting-consent-title">
      <div className="modal-heading"><div><span className="eyebrow">BEFORE YOUR FIRST RECORDING</span><h2 id="meeting-consent-title">Recording consent</h2></div></div>
      <p>{MEETING_RECORDING_CONSENT}</p>
      <div className="modal-actions">
        <button className="button button-secondary" onClick={onCancel} disabled={busy}>Not now</button>
        <button className="button button-primary" onClick={onConfirm} disabled={busy}>{busy ? "Saving consent…" : "I understand"}</button>
      </div>
    </section>
  </div>;
}

function MeetingDetails({ meeting }: { meeting: Meeting }) {
  const { state, updateMeeting, updatePreferences, removeMeeting, refreshHistory } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [activeTab, setActiveTab] = useState<"summary" | "transcript" | "notes">(() => {
    const routeTab = (location.state as { guideTab?: string } | null)?.guideTab;
    return routeTab === "transcript" || routeTab === "notes" ? routeTab : "summary";
  });
  const summaryHighlight = useGuideHighlight<HTMLElement>("meeting-summary");
  const transcriptHighlight = useGuideHighlight<HTMLElement>("meeting-transcript");
  const shareHighlight = useGuideHighlight<HTMLDivElement>("meeting-share");
  const [notes, setNotes] = useState(meeting.notes);
  const [elapsed, setElapsed] = useState(0);
  const toast = useToast();

  useEffect(() => {
    const routeTab = (location.state as { guideTab?: string } | null)?.guideTab;
    if (routeTab === "summary" || routeTab === "transcript" || routeTab === "notes") {
      setActiveTab(routeTab);
    }
  }, [location.state]);
  const [showConsent, setShowConsent] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const lastCaptureErrorRef = useRef<string | null>(null);
  const lastSavedNotesRef = useRef(meeting.notes);
  const capture = useVoiceCapture({
    onTranscript: () => undefined,
    webSpeechPreviewEnabled: state.preferences.webSpeechPreviewEnabled ?? false,
    webSpeechPreviewConsentGranted: state.preferences.webSpeechPreviewConsentGranted ?? false,
  });

  useEffect(() => {
    setNotes(meeting.notes);
    lastSavedNotesRef.current = meeting.notes;
  }, [meeting.id, meeting.notes]);
  useEffect(() => {
    if (!capture.error) {
      lastCaptureErrorRef.current = null;
      return;
    }
    if (capture.error !== lastCaptureErrorRef.current) {
      lastCaptureErrorRef.current = capture.error;
      toast.error(mapErrorToToastMessage(capture.error));
    }
  }, [capture.error, toast]);
  useEffect(() => {
    if (!shareMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShareMenuOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [shareMenuOpen]);
  useEffect(() => {
    if (!meeting.isRecording) return undefined;
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [meeting.isRecording]);
  useEffect(() => () => capture.stop(), [capture.stop]);

  const beginRecording = useCallback(async () => {
    if (meeting.isRecording || capture.isStarting || capture.isProcessing) return;
    const started = await capture.start(
      `meeting-audio-${meeting.id}-${crypto.randomUUID()}`,
      undefined,
      true,
    );
    if (!started) return;
    setElapsed(0);
    updateMeeting(meeting.id, {
      status: "live",
      isRecording: true,
      sourceApp: meeting.sourceApp ?? "Voxly",
    });
  }, [
    capture.isProcessing,
    capture.isStarting,
    capture.start,
    meeting.id,
    meeting.isRecording,
    meeting.sourceApp,
    updateMeeting,
  ]);

  const startRecording = useCallback(async () => {
    if (!state.preferences.meetingRecordingConsentGranted) {
      setShowConsent(true);
      return;
    }
    await beginRecording();
  }, [beginRecording, state.preferences.meetingRecordingConsentGranted]);

  useEffect(() => {
    const routeState = location.state as { startRecording?: boolean } | null;
    if (!routeState?.startRecording) return;
    navigate(location.pathname, { replace: true, state: null });
    void startRecording();
  }, [location.pathname, location.state, navigate, startRecording]);

  async function confirmConsent() {
    setConsentBusy(true);
    try {
      const confirmed = await window.voxly.confirmMeetingRecordingConsent();
      if (!confirmed) {
        toast.error("Recording consent could not be saved.");
        return;
      }
      updatePreferences({ meetingRecordingConsentGranted: true });
      setShowConsent(false);
      await beginRecording();
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Recording consent could not be saved."));
    } finally {
      setConsentBusy(false);
    }
  }

  async function finishRecording() {
    const result = await capture.finishMeeting(
      { id: meeting.id, title: meeting.title, includeDesktopAudio: false },
      async (sessionId, durationSeconds) => {
        const request: MeetingProcessingRequest = {
          id: meeting.id,
          title: meeting.title,
          startsAt: meeting.startsAt,
          durationSeconds,
          platform: meeting.platform,
          sourceApp: meeting.sourceApp ?? "Voxly",
          attendees: meeting.attendees,
          notes,
        };
        const saved = await window.voxly.beginMeetingProcessing(sessionId, request);
        if (!saved.ok) {
          throw new Error(saved.code === "consent_required"
            ? "Approve the meeting recording notice before recording."
            : "The recording could not be saved. Please try again.");
        }
      },
    );
    if (!result.ok) {
      toast.error(result.code === "transcript_unavailable"
        ? "No transcript was saved for this recording."
        : "Summary could not be generated.");
      updateMeeting(meeting.id, {
        status: "failed",
        summaryStatus: "failed",
        isRecording: false,
      });
    } else {
      updateMeeting(meeting.id, {
        title: result.summary.title,
        status: "completed",
        summaryStatus: "ready",
        transcript: result.transcript,
        summary: result.summary,
        transcriptTurns: result.transcriptTurns,
        isRecording: false,
        durationMinutes: Math.max(1, Math.ceil(result.historyEntry.durationSeconds / 60)),
      });
      await refreshHistory();
      toast.success("Summary ready");
    }
    setElapsed(0);
  }

  async function retrySummary() {
    setRetrying(true);
    updateMeeting(meeting.id, { status: "processing", summaryStatus: "processing" });
    try {
      const result = await toast.promise(
        window.voxly.retryMeetingSummary(meeting.id).then((res) => {
          if (!res.ok) {
            throw Object.assign(new Error(res.code), { code: res.code });
          }
          return res;
        }),
        {
          loading: "Generating summary…",
          success: "Summary ready",
          error: (err) => mapErrorToToastMessage(err, "Summary could not be generated."),
        },
      );
      updateMeeting(meeting.id, {
        title: result.summary.title,
        summary: result.summary,
        transcript: result.transcript,
        transcriptTurns: result.transcriptTurns,
        status: "completed",
        summaryStatus: "ready",
        durationMinutes: Math.max(1, Math.ceil(result.historyEntry.durationSeconds / 60)),
      });
      await refreshHistory();
    } catch {
      updateMeeting(meeting.id, { status: "failed", summaryStatus: "failed" });
    } finally {
      setRetrying(false);
    }
  }

  function buildShareText(): string {
    if (!meeting.summary) return "";
    const summary = meeting.summary;
    return [
      summary.title,
      "",
      "TL;DR",
      summary.tldr,
      ...(summary.keyPoints.length ? [
        "",
        "Key discussion points",
        ...summary.keyPoints.flatMap((point) =>
          typeof point === "string"
            ? [point]
            : [
                point.topic,
                point.takeaway,
                ...(point.subBullets ?? []).map((bullet) => `  • ${bullet}`),
              ],
        ),
      ] : []),
      ...(summary.decisions.length ? ["", "Decisions", ...summary.decisions.map((item) => `• ${item}`)] : []),
      ...(summary.actionItems.length ? [
        "",
        "Action items",
        ...summary.actionItems.map(({ task, owner, dueDate }) =>
          `• ${task}${owner ? ` — ${owner}` : ""}${dueDate ? ` — due ${dueDate}` : ""}`,
        ),
      ] : []),
      ...(summary.openQuestions.length ? ["", "Open questions", ...summary.openQuestions.map((item) => `• ${item}`)] : []),
      ...(summary.transcriptQualityNote ? ["", "Note on transcript quality", summary.transcriptQualityNote] : []),
    ].join("\n");
  }

  async function copySummary() {
    const text = buildShareText();
    if (!text) return;
    try {
      await window.voxly.copyText(text);
      setShareCopied(true);
      toast.success("Copied");
      emitGuideSignal({ type: "share-used" });
      window.setTimeout(() => setShareCopied(false), 2_000);
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Could not copy to clipboard."));
    } finally {
      setShareMenuOpen(false);
    }
  }

  function downloadTextFile(content: string, suffix: string, toastMessage: string) {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeTitle = meeting.title
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase();
    link.href = url;
    link.download = `${safeTitle || "voxly-meeting"}-${suffix}.txt`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setShareMenuOpen(false);
    emitGuideSignal({ type: "share-used" });
    toast.success(toastMessage);
  }

  function downloadSummary() {
    const text = buildShareText();
    if (!text) return;
    downloadTextFile(text, "summary", "Summary downloaded");
  }

  function downloadTranscript() {
    if (!meeting.transcript?.trim()) return;
    downloadTextFile(meeting.transcript, "transcript", "Transcript downloaded");
  }

  async function draftSummaryEmailInGmail() {
    const body = buildShareText();
    if (!body || !meeting.summary) return;
    setShareMenuOpen(false);
    try {
      const status = await window.voxly.getGoogleStatus();
      if (!status.connected || !status.gmailEnabled) {
        toast.warning(status.reconnectNeeded
          ? "Google access expired. Reconnect Google in Settings."
          : "Connect Google in Settings to draft emails.");
        return;
      }
      const result = await window.voxly.createGmailDraftFromEmail({
        to: "",
        subject: meeting.summary.title || "Meeting summary",
        body,
      });
      if (result.cancelled) {
        toast.info("Draft cancelled");
        return;
      }
      emitGuideSignal({ type: "share-used" });
      toast.success("Draft saved in Gmail", {
        action: {
          label: "Open in Gmail",
          onClick: () => void window.voxly.openExternal(buildGmailDraftsUrl(status.accountEmail)),
        },
      });
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Could not create Gmail draft."));
    }
  }

  async function sendSummaryToSlackDm() {
    const text = buildShareText();
    if (!text) return;
    setShareMenuOpen(false);
    try {
      const servers = await window.voxly.listMcpServers();
      const slackServer = servers.find((server) =>
        server.connected && /slack/i.test(server.name),
      );
      if (!slackServer) {
        toast.warning("Connect Slack in MCP tools to send a DM.");
        return;
      }
      await window.voxly.copyText(text);
      toast.info("Summary copied. Choose a Slack DM recipient in Conversations.");
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Could not prepare Slack DM."));
    }
  }

  const processing = meeting.status === "processing" || meeting.summaryStatus === "processing";
  const failed = meeting.status === "failed" || meeting.summaryStatus === "failed";
  const durationLabel = meeting.isRecording
    ? `${Math.floor(elapsed / 60).toString().padStart(2, "0")}:${(elapsed % 60).toString().padStart(2, "0")}`
    : `${meeting.durationMinutes} min`;

  return <div className="page-content meeting-detail-page">
    <div className="meeting-detail-sticky">
      <button className="back-link" onClick={() => navigate("/meetings")}><ArrowRight className="back-arrow" size={15} /> All meetings</button>
      <div className="meeting-detail-header">
        <div>
          <div className="detail-eyebrow"><span className="platform-mark"><Video size={15} /></span>{meeting.sourceApp ?? meeting.platform} <span>·</span> {formatDate(meeting.startsAt)}</div>
          <h1 title={meeting.title}>{meeting.title}</h1>
          <div className="meeting-detail-meta"><StatusTag status={meeting.status} /><span><Clock3 size={14} /> {formatTime(meeting.startsAt)}</span><span>{durationLabel}</span></div>
        </div>
        <div className="meeting-detail-actions">
          <div ref={shareHighlight.ref} className={`meeting-share-menu-wrap${shareHighlight.className ? ` ${shareHighlight.className}` : ""}`}>
            <button
              className="button button-secondary"
              onClick={() => setShareMenuOpen((open) => !open)}
              disabled={processing || !meeting.summary}
              aria-haspopup="menu"
              aria-expanded={shareMenuOpen}
            >
              {shareCopied ? "Copied" : "Share"} <ChevronDown size={14} />
            </button>
            {shareMenuOpen && <div className="meeting-share-menu" role="menu" aria-label="Share meeting summary">
              <button type="button" role="menuitem" onClick={() => void copySummary()}>
                <Copy size={15} /> Copy summary
              </button>
              <button type="button" role="menuitem" onClick={downloadSummary}>
                <Download size={15} /> Download .txt
              </button>
              {meeting.transcript?.trim() && (
                <button type="button" role="menuitem" onClick={downloadTranscript}>
                  <Download size={15} /> Download transcript
                </button>
              )}
              <button type="button" role="menuitem" onClick={() => void draftSummaryEmailInGmail()}>
                <Mail size={15} /> Draft email in Gmail
              </button>
              <button type="button" role="menuitem" onClick={() => void sendSummaryToSlackDm()}>
                <MessageSquare size={15} /> Send to Slack DM
              </button>
            </div>}
          </div>
          <button className="icon-button" onClick={() => setConfirmDelete(true)} aria-label="More meeting actions" title="More meeting actions"><MoreHorizontal size={19} /></button>
        </div>
      </div>
      {confirmDelete && <div className="inline-alert warning delete-confirm">Remove this meeting from your workspace? <button className="text-button" onClick={() => setConfirmDelete(false)}>Cancel</button><button className="text-button danger-text" onClick={() => { removeMeeting(meeting.id); navigate("/meetings"); }}>Remove meeting</button></div>}
      <div className="meeting-action-row">
        <button className={`button ${meeting.isRecording ? "button-danger" : "button-primary"}`} onClick={() => meeting.isRecording ? void finishRecording() : void startRecording()} disabled={capture.isStarting || capture.isProcessing || processing}>
          <span className={`record-dot${meeting.isRecording ? " recording" : ""}`} />
          {meeting.isRecording ? "Stop recording" : capture.isStarting ? "Requesting audio…" : capture.isProcessing ? "Preparing summary…" : "Start recording"}
        </button>
        {meeting.isRecording && <span className="recording-time" role="status">Recording · {durationLabel}</span>}
        {meeting.isRecording && capture.isPaused && <button className="button button-secondary" onClick={capture.resume}><Play size={15} /> Resume</button>}
        {meeting.isRecording && !capture.isPaused && <button className="button button-secondary" onClick={capture.pause}><Pause size={15} /> Pause</button>}
        {capture.warning && meeting.isRecording && <span className="inline-alert warning" role="status">{capture.warning}</span>}
      </div>
      <div className="meeting-detail-tabs" role="tablist" aria-label="Meeting details">
        <button role="tab" aria-selected={activeTab === "summary"} className={activeTab === "summary" ? "active" : ""} onClick={() => setActiveTab("summary")}>Summary</button>
        <button role="tab" aria-selected={activeTab === "transcript"} className={activeTab === "transcript" ? "active" : ""} onClick={() => setActiveTab("transcript")}>Transcript</button>
        <button role="tab" aria-selected={activeTab === "notes"} className={activeTab === "notes" ? "active" : ""} onClick={() => setActiveTab("notes")}>Notes</button>
      </div>
    </div>
    {activeTab === "summary" && <section ref={summaryHighlight.ref} className={`meeting-summary-card card${summaryHighlight.className ? ` ${summaryHighlight.className}` : ""}`} aria-label="Meeting summary">
      {processing
        ? <div className="meeting-generating" role="status"><SkeletonList count={3} /><h2>Voxly is putting your summary together.</h2><p>This usually takes under a minute.</p></div>
        : failed
          ? <div className="meeting-failure"><h2>Summary not ready yet</h2><p>Your transcript and notes are safe. Generate the summary again when you’re ready.</p><button className="button button-secondary" onClick={() => void retrySummary()} disabled={retrying}>{retrying ? "Generating summary…" : "Retry"}</button></div>
          : meeting.summary
            ? <div className="meeting-summary-reading"><div className="meeting-summary-heading"><div><span className="eyebrow">MEETING SUMMARY</span><h2>{meeting.summary.title}</h2></div><button className="button button-secondary button-small" onClick={() => void retrySummary()} disabled={retrying}>Regenerate summary</button></div><div className="summary-section"><h3>TL;DR</h3><p>{meeting.summary.tldr}</p></div>
              {meeting.summary.keyPoints.length > 0 && <div className="summary-section"><h3>Key discussion points</h3><div className="summary-topic-list">{meeting.summary.keyPoints.map((point, index) =>
                typeof point === "string"
                  ? <article className="summary-topic" key={`${index}-${point}`}><p>{point}</p></article>
                  : <article className="summary-topic" key={`${index}-${point.topic}`}><h4>{point.topic}</h4><p>{point.takeaway}</p>{point.subBullets?.length ? <ul>{point.subBullets.map((bullet, bulletIndex) => <li key={`${bulletIndex}-${bullet}`}>{bullet}</li>)}</ul> : null}</article>
              )}</div></div>}
              {meeting.summary.decisions.length > 0 && <div className="summary-section"><h3>Decisions</h3><ul>{meeting.summary.decisions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>}
              {meeting.summary.actionItems.length > 0 && <div className="summary-section"><h3>Action items</h3><ul>{meeting.summary.actionItems.map((item, index) => <li key={`${index}-${item.task}`}>{item.task}{item.owner ? ` · ${item.owner}` : ""}{item.dueDate ? ` · ${item.dueDate}` : ""}</li>)}</ul></div>}
              {meeting.summary.openQuestions.length > 0 && <div className="summary-section"><h3>Open questions</h3><ul>{meeting.summary.openQuestions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>}
              {meeting.summary.transcriptQualityNote && <div className="summary-section"><h3>Note on transcript quality</h3><p>{meeting.summary.transcriptQualityNote}</p></div>}
            </div>
            : <div className="empty-state"><span className="empty-state-icon"><FileAudio size={22} /></span><h3>Your meeting summary will appear here</h3><p>Start a recording to keep the conversation and its useful details together.</p><button className="button button-primary" onClick={() => void startRecording()}>Start recording</button></div>}
    </section>}
    {activeTab === "transcript" && <section ref={transcriptHighlight.ref} className={`meeting-transcript-card card${transcriptHighlight.className ? ` ${transcriptHighlight.className}` : ""}`} aria-label="Meeting transcript">
      <h2>Transcript</h2>
      {meeting.transcript
        ? <div className="meeting-transcript-turns">
            {(meeting.transcriptTurns?.length
              ? meeting.transcriptTurns
              : [{ speaker: "You" as const, text: meeting.transcript }]).map((turn, index) =>
                <article className={`meeting-transcript-turn ${turn.speaker === "Them" ? "them" : "you"}`} key={`${turn.speaker}-${index}`}>
                  <span className="meeting-transcript-speaker">{turn.speaker}</span>
                  <p dir="auto">{turn.text}</p>
                </article>
              )}
          </div>
        : processing
          ? <p className="transcript-placeholder">The transcript will appear here as soon as it’s ready.</p>
          : failed
            ? <p className="transcript-placeholder">No transcript is available for this recording.</p>
            : <p className="transcript-placeholder">A transcript will appear here after you record a meeting.</p>}
    </section>}
    {activeTab === "notes" && <section className="meeting-notes-card card">
      <div className="card-title-row"><div><span className="eyebrow">YOUR NOTES</span><h2>Keep your own notes</h2></div><FileAudio size={19} /></div>
      <textarea
        className="meeting-notes-input"
        value={notes}
        onChange={(event) => { setNotes(event.target.value); updateMeeting(meeting.id, { notes: event.target.value }); }}
        onBlur={() => {
          if (notes !== lastSavedNotesRef.current) {
            lastSavedNotesRef.current = notes;
            toast.success("Notes saved");
          }
        }}
        placeholder="Add your observations, questions, or follow-ups…"
      />
      <div className="meeting-notes-footer"><span>{notes.length} characters · saved to this account</span><button className="text-button" onClick={() => { setNotes(""); lastSavedNotesRef.current = ""; updateMeeting(meeting.id, { notes: "" }); toast.info("Notes cleared"); }}>Clear notes</button></div>
    </section>}
    {showConsent && <ConsentDialog busy={consentBusy} onConfirm={() => void confirmConsent()} onCancel={() => setShowConsent(false)} />}
  </div>;
}

export function MeetingsPage() {
  const { state, addMeeting, updateMeeting, updatePreferences } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const { meetingId } = useParams();
  const [activeTab, setActiveTab] = useState<"meetings" | "integrations">("meetings");
  const [showConsent, setShowConsent] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [calendarDismissed, setCalendarDismissed] = useState(
    state.preferences.calendarConnectBannerDismissed ?? false,
  );
  const [calendarStatus, setCalendarStatus] = useState<GoogleIntegrationStatus | null>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const calendar = useCalendarSync();
  const [calendarActionError, setCalendarActionError] = useState<string | null>(null);
  const startHighlight = useGuideHighlight<HTMLButtonElement>("meeting-start");
  const meeting = meetingId ? state.meetings.find((item) => item.id === meetingId) : undefined;
  const groups = useMemo(() => groupMeetingsByDate(state.meetings), [state.meetings]);

  useEffect(() => setCalendarDismissed(state.preferences.calendarConnectBannerDismissed ?? false), [
    state.preferences.calendarConnectBannerDismissed,
  ]);
  useEffect(() => {
    let active = true;
    void window.voxly.getGoogleStatus().then((status) => {
      if (active) setCalendarStatus(status);
    }).catch((error) => {
      if (active) toast.error(mapErrorToToastMessage(error, "Google Calendar status could not be loaded."));
    });
    return () => { active = false; };
  }, [toast]);
  useEffect(() => {
    const routeState = location.state as { startManualRecording?: boolean } | null;
    if (!routeState?.startManualRecording) return;
    navigate("/meetings", { replace: true, state: null });
    window.setTimeout(() => {
      if (!state.preferences.meetingRecordingConsentGranted) setShowConsent(true);
      else startManualRecording();
    }, 0);
  }, [location.state, navigate, state.preferences.meetingRecordingConsentGranted]);

  function startManualRecording() {
    const created = addMeeting({
      title: "Meeting recording",
      startsAt: new Date().toISOString(),
      durationMinutes: 0,
      attendees: [],
      platform: "In person",
      sourceApp: "Voxly",
      notes: "",
    });
    updateMeeting(created.id, { status: "live", sourceApp: "Voxly" });
    navigate(`/meetings/${created.id}`, { state: { startRecording: true } });
  }

  async function requestRecording() {
    if (!state.preferences.meetingRecordingConsentGranted) {
      setShowConsent(true);
      return;
    }
    startManualRecording();
  }

  async function confirmConsent() {
    setConsentBusy(true);
    try {
      const confirmed = await window.voxly.confirmMeetingRecordingConsent();
      if (!confirmed) {
        toast.error("Recording consent could not be saved.");
        return;
      }
      updatePreferences({ meetingRecordingConsentGranted: true });
      setShowConsent(false);
      startManualRecording();
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Recording consent could not be saved."));
    } finally {
      setConsentBusy(false);
    }
  }

  async function connectCalendar() {
    setCalendarBusy(true);
    try {
      const next = await window.voxly.connectGoogle();
      setCalendarStatus(next);
      emitGuideSignal({ type: "google-connected", connected: next.connected });
      if (next.connected && next.calendarEnabled) {
        toast.success("Google Calendar connected");
      } else if (next.reconnectNeeded) {
        toast.warning("Google access expired. Reconnect Google in Settings.");
      }
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Google Calendar could not be connected."));
    } finally {
      setCalendarBusy(false);
    }
  }

  async function disconnectCalendar() {
    setCalendarBusy(true);
    try {
      setCalendarStatus(await window.voxly.disconnectGoogle());
      emitGuideSignal({ type: "google-connected", connected: false });
      toast.info("Google Calendar disconnected");
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, "Google Calendar could not be disconnected."));
    } finally {
      setCalendarBusy(false);
    }
  }

  async function refreshCalendarEvents() {
    setCalendarActionError(null);
    try {
      await calendar.refresh();
    } catch (error) {
      setCalendarActionError(mapErrorToToastMessage(error, "Could not refresh Google Calendar."));
    }
  }

  async function openCalendarEvent(event: GoogleCalendarEvent) {
    const url = event.meetLink || event.htmlLink;
    if (!url) return;
    try {
      await window.voxly.openExternal(url);
    } catch (error) {
      setCalendarActionError(mapErrorToToastMessage(error, "Could not open this calendar event."));
    }
  }

  if (meetingId) {
    if (!meeting) return <div className="page-content"><div className="inline-alert error">That meeting is no longer in this workspace. <Link to="/meetings">Return to meetings</Link>.</div></div>;
    return <MeetingDetails meeting={meeting} />;
  }

  return <div className="page-content">
    <div className="page-intro"><div><span className="eyebrow">YOUR CONVERSATIONS</span><h1>Meetings</h1><p>Record a conversation, then keep the transcript and its useful details close.</p></div><button ref={startHighlight.ref} className={`button button-primary${startHighlight.className ? ` ${startHighlight.className}` : ""}`} onClick={() => void requestRecording()}><Mic size={16} /> Start recording</button></div>
    <div className="tab-bar meeting-page-tabs" role="tablist" aria-label="Meetings sections">
      <button className={activeTab === "meetings" ? "active" : ""} role="tab" aria-selected={activeTab === "meetings"} onClick={() => setActiveTab("meetings")}>All meetings <span>{state.meetings.length}</span></button>
      <button className={activeTab === "integrations" ? "active" : ""} role="tab" aria-selected={activeTab === "integrations"} onClick={() => setActiveTab("integrations")}>Integrations</button>
    </div>
    {activeTab === "meetings" && <>
      {!calendarDismissed && !calendarStatus?.calendarEnabled && <aside className="calendar-connect-banner">
        <div><strong>Bring your calendar into the picture</strong><span>Connect Google Calendar to check your upcoming schedule.</span></div>
        <button className="button button-secondary button-small" onClick={() => void connectCalendar()} disabled={calendarBusy}>{calendarBusy ? "Connecting…" : calendarStatus?.reconnectNeeded ? "Reconnect" : "Connect Google Calendar"}</button>
        <button className="icon-button" aria-label="Dismiss calendar connection banner" onClick={() => { setCalendarDismissed(true); updatePreferences({ calendarConnectBannerDismissed: true }); toast.info("Calendar banner hidden"); }}><X size={16} /></button>
      </aside>}
      <section className="calendar-upcoming-panel card" aria-label="Upcoming Google Calendar events">
        <div className="calendar-upcoming-heading">
          <div><span className="eyebrow">COMING UP</span><h2>Google Calendar</h2><span className="calendar-updated-label">{calendar.snapshot.syncing && <LoaderCircle size={12} className="calendar-sync-spinner" />}{calendar.snapshot.syncing ? "Updating…" : calendar.updatedLabel}</span></div>
          <button className="button button-secondary button-small" type="button" onClick={() => void refreshCalendarEvents()} disabled={calendar.snapshot.syncing}>Refresh upcoming events</button>
        </div>
        {(calendarActionError || calendar.snapshot.errorMessage) && <div className="inline-alert error" role="alert">{calendarActionError ?? calendar.snapshot.errorMessage}</div>}
        {calendar.snapshot.syncing && calendar.snapshot.events.length === 0 && <SkeletonList count={2} />}
        {calendar.snapshot.events.map((event) => <button className="calendar-upcoming-row" type="button" key={event.id} onClick={() => void openCalendarEvent(event)} disabled={!event.meetLink && !event.htmlLink}>
          <span className="calendar-upcoming-time">{formatTime(event.startsAt)}</span>
          <span className="calendar-upcoming-copy"><strong title={event.title}>{event.title}</strong><small>{formatDate(event.startsAt)} · Google Calendar · {event.attendeeCount ?? event.attendees.length} people</small></span>
          {(event.meetLink || event.htmlLink) && <ArrowRight size={15} aria-hidden="true" />}
        </button>)}
        {!calendar.snapshot.syncing && calendar.snapshot.events.length === 0 && <div className="empty-inline">{calendar.snapshot.health === "idle" ? "Connect Google Calendar to see upcoming events." : "No upcoming Google Calendar events."}</div>}
      </section>
      {groups.length > 0
        ? <div className="meeting-groups">{groups.map((group) => <section className="meeting-date-group" key={group.label}>
            <h2>{group.label}</h2>
            <div className="meeting-list card">{group.meetings.map((item) => <button className="meeting-list-row" key={item.id} title={item.title} onClick={() => navigate(`/meetings/${item.id}`)}>
              <span className="meeting-list-copy"><strong title={item.title}>{item.title}</strong><span>{formatTime(item.startsAt)} · {item.sourceApp ?? item.platform}</span><small title={meetingSummaryPreview(item)}>{meetingSummaryPreview(item)}</small></span>
              <span className="meeting-duration-pill">{item.durationMinutes} min</span><ChevronRight size={17} className="row-chevron" aria-hidden="true" />
            </button>)}</div>
          </section>)}</div>
        : <div className="empty-state meetings-empty-state"><span className="empty-state-icon"><CalendarDays size={22} /></span><h3>A little room for your next conversation</h3><p>Your recordings, transcripts, and notes will gather here.</p><button className="button button-primary" onClick={() => void requestRecording()}><Mic size={15} /> Start recording</button></div>}
    </>}
    {activeTab === "integrations" && <MeetingsIntegrationsPanel
      status={calendarStatus}
      busy={calendarBusy}
      onConnect={() => void connectCalendar()}
      onDisconnect={() => void disconnectCalendar()}
    />}
    {showConsent && <ConsentDialog busy={consentBusy} onConfirm={() => void confirmConsent()} onCancel={() => setShowConsent(false)} />}
  </div>;
}

function MeetingsIntegrationsPanel({
  status,
  busy,
  onConnect,
  onDisconnect,
}: {
  status: GoogleIntegrationStatus | null;
  busy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const toast = useToast();
  const connected = status?.connected === true && status.calendarEnabled;
  const gmailConnected = Boolean(status?.connected && status.gmailEnabled);
  const [servers, setServers] = useState<McpServerInfo[]>([]);
  const [serversLoading, setServersLoading] = useState(true);
  const [serversError, setServersError] = useState<string | null>(null);
  const [serverBusy, setServerBusy] = useState<string | null>(null);

  const loadServers = useCallback(async () => {
    setServersLoading(true);
    setServersError(null);
    try {
      setServers(await window.voxly.listMcpServers());
    } catch (error) {
      const msg = mapErrorToToastMessage(error, "MCP connections could not be loaded.");
      setServersError(msg);
      toast.error(msg);
    } finally {
      setServersLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  async function connectServer(server: McpServerInfo) {
    setServerBusy(server.id);
    try {
      await window.voxly.connectMcpServer(server.id);
      setServers(await window.voxly.listMcpServers());
      toast.success(`${server.name} connected`);
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, `${server.name} could not be connected.`));
    } finally {
      setServerBusy(null);
    }
  }

  async function disconnectServer(server: McpServerInfo) {
    setServerBusy(server.id);
    try {
      await window.voxly.disconnectMcpServer(server.id);
      setServers(await window.voxly.listMcpServers());
      toast.info(`${server.name} disconnected`);
    } catch (error) {
      toast.error(mapErrorToToastMessage(error, `${server.name} could not be disconnected.`));
    } finally {
      setServerBusy(null);
    }
  }

  const connectedServers = servers.filter((server) => server.connected);
  const availableServers = servers.filter((server) => !server.connected);

  return <div className="meetings-integrations-panel">
    {serversLoading && <SkeletonList count={2} />}
    {serversError && <div className="inline-error-retry" role="alert"><span>{serversError}</span><button className="button button-secondary button-small" type="button" onClick={() => void loadServers()}>Retry</button></div>}
    <section className="integration-section card">
      <h2>Connected</h2>
      {connected
        ? <div className="google-integration-actions"><div><strong>Google Calendar</strong><span>{status.accountEmail || "Connected"} · Calendar access is ready.</span></div><button className="button button-secondary button-small" onClick={onDisconnect} disabled={busy}>Disconnect</button></div>
        : null}
      {gmailConnected
        ? <div className="google-integration-actions"><div><strong>Gmail drafts</strong><span>{status?.accountEmail || "Connected"} · Gmail draft access is ready.</span></div></div>
        : null}
      {connectedServers.map((server) => <div className="google-integration-actions" key={server.id}><div><strong>{server.name}</strong><span>Connected MCP service · {server.tools.length} tools available.</span></div><button className="button button-secondary button-small" onClick={() => void disconnectServer(server)} disabled={serverBusy === server.id}>{serverBusy === server.id ? "Disconnecting…" : "Disconnect"}</button></div>)}
      {!connected && !gmailConnected && connectedServers.length === 0 && <p className="integration-empty">No integrations are currently connected.</p>}
    </section>
    <section className="integration-section card">
      <h2>Available</h2>
      <div className="google-integration-actions"><div><strong>Google Calendar</strong>{connected ? <span>Already connected.</span> : status?.reconnectNeeded ? <span>Reconnect Google access.</span> : <span><strong>Not connected</strong> · Connect Google Calendar.</span>}</div>{connected ? null : <button className="button button-primary button-small" onClick={onConnect} disabled={busy}>{busy ? "Connecting…" : status?.reconnectNeeded || status?.connected ? "Reconnect" : "Connect"}</button>}</div>
      {!gmailConnected && <div className="google-integration-actions"><div><strong>Gmail drafts</strong><span>Google sign-in is required for Gmail drafts.</span></div>{status?.connected ? null : <button className="button button-primary button-small" onClick={onConnect} disabled={busy}>Connect</button>}</div>}
      {availableServers.map((server) => <div className="google-integration-actions" key={server.id}><div><strong>{server.name}</strong><span>{server.error ? "Reconnect this MCP service." : "Available MCP service."}</span></div><button className="button button-primary button-small" onClick={() => void connectServer(server)} disabled={serverBusy === server.id}>{serverBusy === server.id ? "Connecting…" : server.error ? "Reconnect" : "Connect"}</button></div>)}
    </section>
  </div>;
}
