export type MeetingStatus = "upcoming" | "live" | "completed" | "processing" | "failed";
export const MEETING_DETECTION_APPS = [
  { id: "zoom", label: "Zoom", confidence: "high" },
  { id: "teams", label: "Microsoft Teams", confidence: "high" },
  { id: "webex", label: "Webex", confidence: "high" },
  { id: "slack", label: "Slack", confidence: "high" },
  { id: "discord", label: "Discord", confidence: "high" },
  { id: "chrome", label: "Chrome", confidence: "low" },
  { id: "edge", label: "Microsoft Edge", confidence: "low" },
  { id: "brave", label: "Brave", confidence: "low" },
  { id: "firefox", label: "Firefox", confidence: "low" },
] as const;
export type MeetingAppId = (typeof MEETING_DETECTION_APPS)[number]["id"];
export type MeetingDetectionConfidence = "high" | "low";
export type MeetingPlatform =
  | "Google Meet"
  | "Zoom"
  | "Microsoft Teams"
  | "Webex"
  | "Slack"
  | "Discord"
  | "Chrome"
  | "Microsoft Edge"
  | "Brave"
  | "Firefox"
  | "In person";
export const DEFAULT_MEETING_DETECTION_APPS = MEETING_DETECTION_APPS.map(({ id }) => id);
export type VoiceMode = "dictation" | "assistant" | "prompt";
export type VoiceProcessingMode = VoiceMode | "shortcut" | "selection-rewrite";
export type HistoryMode = VoiceMode | "meeting";
export type HistoryFilter = "all" | "assistant" | "meeting";
export type AssistantIntent =
  | "greeting"
  | "email_draft"
  | "short_message"
  | "document"
  | "rewrite"
  | "summary"
  | "code_prompt"
  | "prompt_request"
  | "capabilities"
  | "question";
export type AssistantAppCategory = "email" | "chat" | "code" | "document" | "notes" | "other";

export interface AssistantAppContext {
  appName: string;
  category: AssistantAppCategory;
}

export interface AssistantResult {
  intent: AssistantIntent;
  text: string;
  email?: GmailEmailDraft;
  recipientNote?: string;
  selectionRewrite?: boolean;
}

export interface AssistantCapabilityState {
  meetingDetectionEnabled: boolean;
  calendarConnected: boolean;
  gmailConnected: boolean;
  googleReconnectNeeded: boolean;
}

export type HistoryChangedSource =
  | "voice-session"
  | "meeting-session"
  | "gmail-draft"
  | "history-entry";

export interface HistoryChangedEvent {
  source: HistoryChangedSource;
}

export type VoiceShortcutPresetId =
  | "ctrl-shift"
  | "ctrl-alt"
  | "ctrl-shift-space"
  | "ctrl-alt-space";

export type SpeechLanguage = "auto" | "english" | "roman-urdu-english" | "urdu";

export type ShortcutDismissReason =
  | "manual"
  | "escape"
  | "auto-timeout"
  | "action-complete"
  | "error-timeout";

export interface MeetingDetectionLog {
  id: string;
  timestamp: string;
  level: "debug" | "info" | "warning" | "error";
  appName?: string;
  message: string;
  timing?: {
    pollDurationMs?: number;
    microphoneStartedAt?: string | null;
    promptLatencyMs?: number | null;
  };
  poll?: MeetingDetectionPollDetails;
}

export type MeetingDetectionReason =
  | "accepted"
  | "pending confirmation"
  | "suppressed"
  | "snoozed"
  | "no active call detected"
  | "detection disabled"
  | "no watched app"
  | "recording active"
  | "call-end prompt"
  | "call-end suppressed"
  | "lookup error"
  | "prompt already shown";

export interface MeetingDetectionPollDetails {
  detectionEnabled: boolean;
  lastPollTime: string;
  pollDurationMs?: number;
  microphoneStartedAt?: string | null;
  promptLatencyMs?: number | null;
  microphoneApps: Array<{
    appId: MeetingAppId | null;
    appName: string;
    executable: string;
    lastUsedTimeStart: string;
    lastUsedTimeStop: string;
    usingMic: boolean;
  }>;
  windowTitleChecks: Array<{
    browserAppId: Extract<MeetingAppId, "chrome" | "edge" | "brave" | "firefox">;
    titleMatched: boolean;
    activeCallControl: boolean | null;
  }>;
  browserMicDetected: boolean;
  meetTitleMatched: boolean;
  browserCallDetected: boolean;
  browserActivityDetected: boolean;
  matchedService: string | null;
  confidence: MeetingDetectionConfidence | null;
  reason: MeetingDetectionReason;
  detectorState: "disabled" | "idle" | "confirming" | "prompted" | "recording" | "call-ended" | "snoozed";
  promptNotShownReason: string;
}

export type MeetingPrompt =
  | {
      id: string;
      kind: "detected" | "recording" | "call-ended";
      appId: MeetingAppId;
      appName: string;
      confidence: MeetingDetectionConfidence;
    }
  | {
      id: string;
      kind: "reminder";
      eventId: string;
      title: string;
      startsAt: string;
      endsAt: string;
      stage: "lead" | "start" | "late";
      leadMinutes: number;
      meetLink: string | null;
      htmlLink: string | null;
      attendeeCount: number;
      recordingActive: boolean;
      cueLabel: string;
    }
  | {
      id: string;
      kind: "meeting-feedback";
      stage: "saving" | "ready" | "failed";
      meetingId: string;
      title: string;
    };

export type MeetingPromptAction =
  | "not-now"
  | "record-started"
  | "record-failed"
  | "call-ended-keep"
  | "recording-stopped"
  | "reminder-dismiss"
  | "reminder-snooze"
  | "reminder-record"
  | "meeting-open"
  | "meeting-dismiss";

export type MeetingOverlayPhase =
  | "meeting-detected"
  | "recording-meeting"
  | "meeting-end"
  | "meeting-reminder"
  | "meeting-feedback";

export interface MeetingOverlayState {
  phase: MeetingOverlayPhase;
  prompt: MeetingPrompt;
}

export interface MeetingDetectionSettings {
  enabled: boolean;
  watchedApps: MeetingAppId[];
}

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ConversationMessage[];
  updatedAt: string;
}

export interface MeetingSummary {
  title: string;
  tldr: string;
  keyPoints: Array<string | MeetingKeyDiscussionPoint>;
  decisions: string[];
  actionItems: Array<{ task: string; owner?: string; dueDate?: string }>;
  openQuestions: string[];
  transcriptQualityNote?: string;
}

export interface MeetingKeyDiscussionPoint {
  topic: string;
  takeaway: string;
  subBullets?: string[];
}

export interface MeetingTranscriptTurn {
  speaker: "You" | "Them";
  text: string;
}

export interface Meeting {
  id: string;
  title: string;
  startsAt: string;
  durationMinutes: number;
  attendees: string[];
  platform: MeetingPlatform;
  joinUrl?: string;
  status: MeetingStatus;
  sourceApp?: string;
  summaryStatus?: "ready" | "processing" | "failed";
  notes: string;
  isRecording: boolean;
  transcript?: string;
  transcriptTurns?: MeetingTranscriptTurn[];
  includeDesktopAudio?: boolean;
  summary?: MeetingSummary;
}

export interface HistoryEntry {
  id: string;
  mode: HistoryMode;
  resultKind?: AssistantIntent;
  title: string;
  inputText: string;
  outputText: string;
  targetApp?: string;
  createdAt: string;
  durationSeconds: number;
  wordCount: number;
  meetingId?: string;
}

export interface Profile {
  name: string;
  email: string;
  role: string;
  onboardingComplete: boolean;
}

export type ThemeMode = "light" | "dark" | "system";

export interface Preferences {
  launchAtLogin: boolean;
  closeToTray: boolean;
  theme: ThemeMode;
  speechLanguage: SpeechLanguage;
  notchEnabled: boolean;
  notchGlowEnabled: boolean;
  soundEnabled: boolean;
  notchSoundEnabled?: boolean;
  dictationCuesEnabled: boolean;
  meetingCuesEnabled: boolean;
  popupSoundsEnabled: boolean;
  holdToTalkEnabled: boolean;
  shortcutMode: "hold" | "toggle";
  shortcutAccelerator: VoiceShortcutPresetId;
  meetingDetectionEnabled: boolean;
  meetingDetectionWatchedApps: MeetingAppId[];
  meetingRemindersEnabled?: boolean;
  meetingReminderLeadMinutes?: 1 | 5 | 10;
  showMeetingSummaryReadyCard?: boolean;
  meetingRecordingConsentGranted?: boolean;
  calendarConnectBannerDismissed?: boolean;
  appAwareToneEnabled?: boolean;
  rewriteShortcutAccelerator?: string;
  rewriteSelectionConsentGranted?: boolean;
  insertResultsAutomatically?: boolean;
  promptResultsAutoInsert?: boolean;
  autoCreateGmailDraft?: boolean;
  gmailAutoDraftConsentGranted?: boolean;
  gmailAutoDraftConsentDeclined?: boolean;
  webSpeechPreviewEnabled?: boolean;
  webSpeechPreviewConsentGranted?: boolean;
  microphonePermission: boolean;
  notifications: boolean;
  customInstructions: string;
  writingStyles: string[];
  snippets: { id: string; label: string; content: string }[];
  dictionary: string[];
  integrations: { googleCalendar: boolean; slack: boolean; gmail: boolean };
}

export interface WorkspaceState {
  authenticated: boolean;
  authenticationProvider: "google" | "local-preview" | null;
  profile: Profile;
  preferences: Preferences;
  meetings: Meeting[];
  conversations: Conversation[];
  contacts?: Contact[];
}

export interface Contact {
  id: string;
  displayName: string;
  email: string;
  aliases: string[];
}

export interface GuideProgressRecord {
  guideId: string;
  stepId: string;
  completedAt: string;
}

export interface PersistedSnapshot {
  workspace: WorkspaceState | null;
  history: HistoryEntry[];
}

export interface AccountWorkspaceIdentity {
  provider: "google" | "local-preview";
  email: string;
  name?: string;
}

export interface AudioSegment {
  bytes: Uint8Array;
  mimeType: string;
  durationMs?: number;
  rms?: number;
  peak?: number;
}

export type AudioCaptureErrorCode =
  | "capture_busy"
  | "invalid_capture"
  | "capture_start_failed"
  | "consent_required";

export type AudioCaptureResult =
  | { ok: true; reused: boolean }
  | { ok: false; code: AudioCaptureErrorCode };

export interface VoiceResult {
  mode: VoiceMode;
  title: string;
  inputText: string;
  outputText: string;
  createdAt: string;
  durationSeconds: number;
  historyEntry?: HistoryEntry;
  noSpeech?: true;
  assistantResult?: AssistantResult;
}

export interface MeetingResult {
  ok: true;
  transcript: string;
  transcriptTurns?: MeetingTranscriptTurn[];
  summary: MeetingSummary;
  historyEntry: HistoryEntry;
}

export interface MeetingProcessingRequest {
  id: string;
  title: string;
  startsAt: string;
  durationSeconds: number;
  platform: MeetingPlatform;
  sourceApp: string;
  attendees?: string[];
  notes?: string;
  includeDesktopAudio?: boolean;
}

export type MeetingProcessingFailureCode =
  | "capture_busy"
  | "capture_unavailable"
  | "consent_required"
  | "transcript_unavailable"
  | "processing_failed";

export type MeetingProcessingResponse =
  | MeetingResult
  | { ok: false; code: MeetingProcessingFailureCode };

export type MeetingStartResponse =
  | { ok: true; meeting: Meeting }
  | { ok: false; code: "capture_unavailable" | "consent_required" };

export interface PasteResult {
  status: "pasted" | "copied";
  foregroundApp: string | null;
  message: string;
}

export type ShortcutAutoInsertResult = Omit<PasteResult, "status"> & {
  status: PasteResult["status"] | "skipped";
};

export interface PasteDiagnosticLog {
  id: string;
  timestamp: string;
  action: "paste" | "copy" | "self-test";
  status: "pasted" | "copied" | "failed" | "warning" | "armed" | "cancelled" | "expired";
  foregroundApp: string | null;
  message: string;
}

export interface PasteSelfTestResult {
  status: "pasted" | "copied" | "failed";
  foregroundApp: string | null;
  message: string;
}

export interface PasteSelfTestArmResult {
  status: "armed" | "unavailable";
  message: string;
}

export interface ShortcutEvent {
  phase: "start" | "stop";
  sessionId: string;
  sourceApp: string | null;
  task?: "voice" | "selection-rewrite";
}

export interface NotchSettings {
  enabled: boolean;
  glowEnabled: boolean;
  soundEnabled: boolean;
  dictationCuesEnabled: boolean;
  meetingCuesEnabled: boolean;
  popupSoundsEnabled: boolean;
}

export type AudioCueName =
  | "dictation-start"
  | "dictation-stop"
  | "meeting-detected"
  | "meeting-end"
  | "error"
  | "result-card";

export interface AudioCueSettings {
  soundEnabled: boolean;
  dictationCuesEnabled: boolean;
  meetingCuesEnabled: boolean;
  popupSoundsEnabled: boolean;
}

export type NotchOverlayState =
  | { phase: "idle" }
  | { phase: "listening"; level: number }
  | { phase: "processing" }
  | { phase: "result"; text: string; width?: number; height?: number; expanded?: boolean; editable?: boolean }
  | { phase: "error"; message: string };

export interface McpServerInput {
  name: string;
  command: string;
  args: string[];
  environment: Record<string, string>;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export interface McpServerInfo {
  id: string;
  name: string;
  command: string;
  args: string[];
  environmentKeys: string[];
  connected: boolean;
  tools: McpToolDescriptor[];
  error: string | null;
}

export interface McpToolCallResult {
  text: string;
  isError: boolean;
  cancelled?: boolean;
  serverName?: string;
  arguments?: Record<string, unknown>;
}

export interface GoogleIntegrationStatus {
  connected: boolean;
  reconnectNeeded: boolean;
  calendarEnabled: boolean;
  gmailEnabled: boolean;
  gmailReadEnabled: boolean;
  accountEmail: string | null;
  expiresAt: number | null;
}

export interface GoogleAuthSession {
  email: string;
  name: string;
}

export interface GoogleCalendarEvent {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  meetLink: string | null;
  htmlLink: string | null;
  attendees: string[];
  attendeeCount?: number;
  status: string;
  isAllDay?: boolean;
  selfResponseStatus?: string | null;
}

export type CalendarSyncHealth =
  | "idle"
  | "syncing"
  | "ready"
  | "offline"
  | "error"
  | "reconnect_needed";

export interface CalendarStateSnapshot {
  events: GoogleCalendarEvent[];
  lastSyncedAt: string | null;
  syncing: boolean;
  health: CalendarSyncHealth;
  errorMessage: string | null;
}

export interface ToastNotificationEvent {
  variant: "success" | "error" | "info" | "warning";
  message: string;
  actionLabel?: string;
  actionRoute?: string;
}

export interface GmailThreadSummary {
  id: string;
  subject: string;
  from: string;
  snippet: string;
  date: string | null;
  labels: string[];
}

export interface GmailThreadMessage {
  id: string;
  from: string;
  date: string | null;
  subject: string;
  body: string;
}

export interface GmailThreadDetails {
  id: string;
  messages: GmailThreadMessage[];
}

export interface GmailDraftResult {
  id: string;
  threadId: string | null;
  messageId: string | null;
  accountEmail?: string | null;
}

export type GmailDraftAutoRetryResponse =
  | { ok: true; result: GmailDraftResult }
  | { ok: false; code: "gmail_reconnect" | "gmail_unavailable" | "draft_failed"; message: string };

export interface GmailEmailDraft {
  to: string;
  subject: string;
  body: string;
  recipientCandidates?: Contact[];
  recipientNote?: string;
  heardAddress?: string;
  gmailDraftId?: string;
  gmailAccountEmail?: string;
  gmailDraftError?: string;
  gmailDraftSkipReason?: string;
  gmailReconnectNeeded?: boolean;
  compositionError?: string;
}

export interface GmailDraftCreationResult {
  email: GmailEmailDraft;
  draftId: string | null;
  cancelled: boolean;
}

export type AppRoute =
  | "/"
  | "/login"
  | "/onboarding"
  | "/widget"
  | "/spotlight"
  | "/shortcut"
  | "/meeting-prompt"
  | "/meetings"
  | "/history"
  | "/conversations"
  | "/tutorials"
  | "/settings"
  | "/personalization"
  | "/plans";

export interface VoxlyApi {
  getVersion(): Promise<string>;
  getSnapshot(): Promise<PersistedSnapshot>;
  switchAccount(
    identity: AccountWorkspaceIdentity | null,
    expectedIdentity: AccountWorkspaceIdentity | null,
  ): Promise<PersistedSnapshot>;
  saveWorkspace(workspace: WorkspaceState): Promise<void>;
  listContacts(): Promise<Contact[]>;
  saveContact(contact: Contact): Promise<Contact[]>;
  deleteContact(contactId: string): Promise<Contact[]>;
  getGuideProgress(): Promise<GuideProgressRecord[]>;
  setGuideStepCompleted(guideId: string, stepId: string, completed: boolean): Promise<GuideProgressRecord[]>;
  resetGuideProgress(guideId: string): Promise<GuideProgressRecord[]>;
  appendHistory(entry: HistoryEntry, identity: AccountWorkspaceIdentity): Promise<void>;
  clearHistory(filter: HistoryFilter, identity: AccountWorkspaceIdentity | null): Promise<void>;
  listMcpServers(): Promise<McpServerInfo[]>;
  addMcpServer(server: McpServerInput): Promise<McpServerInfo>;
  connectMcpServer(id: string): Promise<McpServerInfo | null>;
  disconnectMcpServer(id: string): Promise<void>;
  removeMcpServer(id: string): Promise<void>;
  configureOfficialMcpServers(): Promise<McpServerInfo[]>;
  getGoogleAuthSession(): Promise<GoogleAuthSession | null>;
  signInWithGoogle(): Promise<GoogleAuthSession | null>;
  signOut(): Promise<{ revoked: boolean }>;
  onAccountChanged(
    callback: (identity: AccountWorkspaceIdentity | null, snapshot: PersistedSnapshot) => void,
  ): () => void;
  getGoogleStatus(): Promise<GoogleIntegrationStatus>;
  connectGoogle(): Promise<GoogleIntegrationStatus>;
  disconnectGoogle(): Promise<GoogleIntegrationStatus>;
  getCalendarState(): Promise<CalendarStateSnapshot>;
  refreshGoogleCalendar(): Promise<GoogleCalendarEvent[]>;
  onCalendarChanged(callback: (snapshot: CalendarStateSnapshot) => void): () => void;
  notifyCalendarOnline(): void;
  onToastNotification(callback: (notification: ToastNotificationEvent) => void): () => void;
  listGmailThreads(query?: string): Promise<GmailThreadSummary[]>;
  readGmailThread(threadId: string): Promise<GmailThreadDetails>;
  draftGmailReply(threadId: string, body: string): Promise<GmailDraftResult>;
  createGmailDraftFromPrompt(prompt: string): Promise<GmailDraftCreationResult>;
  createGmailDraftFromEmail(email: GmailEmailDraft): Promise<GmailDraftCreationResult>;
  retryAutomaticGmailDraft(
    sessionId: string,
    email: GmailEmailDraft,
    grantConsent?: boolean,
  ): Promise<GmailDraftAutoRetryResponse>;
  regenerateAssistantResult(sessionId: string): Promise<AssistantResult>;
  captureSelectedText(sessionId: string): Promise<{
    selectedText: string;
    appContext: AssistantAppContext | null;
  }>;
  requestSelectionRewriteConsent(sessionId: string, selectedText: string): Promise<boolean>;
  onRewriteSelectionConsentChanged(callback: (granted: boolean) => void): () => void;
  onWorkspacePreferencesChanged(callback: (preferences: Preferences) => void): () => void;
  onShortcutConversationSaved(callback: (conversation: Conversation) => void): () => void;
  onOpenConversationRequested(callback: (conversationId: string) => void): () => void;
  onHistoryChanged(callback: (event: HistoryChangedEvent) => void): () => void;
  callMcpTool(
    serverId: string,
    toolName: string,
    arguments_: Record<string, unknown>,
  ): Promise<McpToolCallResult>;
  generateConversationReply(messages: ConversationMessage[]): Promise<string>;
  openFloatingWidget(): Promise<void>;
  openExternal(url: string): Promise<void>;
  openConversations(conversationId: string): Promise<void>;
  showSpotlight(): Promise<void>;
  beginDictation(): Promise<void>;
  closeSpotlight(): Promise<void>;
  hideShortcutOverlay(reason?: ShortcutDismissReason): Promise<void>;
  cancelShortcutSession(sessionId: string): Promise<void>;
  notifyShortcutOverlayReady(): void;
  reportNotchState(state: NotchOverlayState): void;
  setNotchPointerMode(mode: "copy" | "passthrough"): void;
  onNotchSettingsChanged(callback: (settings: NotchSettings) => void): () => void;
  onNotchDismissResult(callback: (reason?: ShortcutDismissReason) => void): () => void;
  minimizeWindow(): Promise<void>;
  setLaunchAtLogin(enabled: boolean): Promise<void>;
  setCloseToTray(enabled: boolean): Promise<void>;
  setShortcutPreferences(
    enabled: boolean,
    mode: "hold" | "toggle",
    presetId: VoiceShortcutPresetId,
    rewriteAccelerator?: string,
  ): Promise<void>;
  setShortcutOverlayEditable(editable: boolean): Promise<void>;
  setMeetingDetectionPreferences(
    enabled: boolean,
    watchedApps: MeetingAppId[],
  ): Promise<void>;
  snoozeMeetingDetection(): Promise<number>;
  getMeetingPrompt(): Promise<MeetingPrompt | null>;
  onMeetingPromptChanged(callback: (prompt: MeetingPrompt | null) => void): () => void;
  respondToMeetingPrompt(
    promptId: string,
    action: MeetingPromptAction,
  ): Promise<void>;
  saveDetectedMeeting(meeting: Meeting): Promise<void>;
  onDetectedMeetingSaved(callback: () => void): () => void;
  beginAudioSession(sessionId: string, meetingSession?: boolean): Promise<AudioCaptureResult>;
  setAudioCaptureActive(sessionId: string, active: boolean): Promise<AudioCaptureResult>;
  reserveAudioCue(): Promise<string | null>;
  releaseAudioCue(reservationId: string): Promise<void>;
  appendAudioSegment(sessionId: string, segment: AudioSegment): Promise<void>;
  cancelAudioSession(sessionId: string): Promise<void>;
  processVoiceSession(sessionId: string, mode: VoiceProcessingMode): Promise<VoiceResult>;
  processMeetingSession(
    sessionId: string,
    meeting: { id: string; title: string; durationSeconds: number; includeDesktopAudio?: boolean },
  ): Promise<MeetingProcessingResponse>;
  beginMeetingProcessing(sessionId: string, meeting: MeetingProcessingRequest): Promise<MeetingStartResponse>;
  confirmMeetingRecordingConsent(): Promise<boolean>;
  retryMeetingSummary(meetingId: string): Promise<MeetingProcessingResponse>;
  onMeetingsChanged(callback: () => void): () => void;
  onMeetingDetailRequested(callback: (meetingId: string) => void): () => void;
  pasteText(sessionId: string, text: string): Promise<PasteResult>;
  autoInsertShortcutResult(sessionId: string, text: string, kind?: "prompt"): Promise<ShortcutAutoInsertResult>;
  reportMeetingPromptSize(size: { width: number; height: number }): void;
  copyText(text: string): Promise<void>;
  getForegroundAppName(): Promise<string | null>;
  onDictationRequested(callback: () => void): () => void;
  onShortcutEvent(callback: (event: ShortcutEvent) => void): () => void;
  onAssistantToken(callback: (sessionId: string, token: string) => void): () => void;
}

declare global {
  interface Window {
    voxly: VoxlyApi;
  }
}
