import { contextBridge, ipcRenderer } from "electron";
import type {
  Conversation,
  ConversationMessage,
  AssistantAppContext,
  AssistantResult,
  Contact,
  GmailEmailDraft,
  HistoryEntry,
  HistoryChangedEvent,
  HistoryFilter,
  Meeting,
  MeetingAppId,
  MeetingProcessingRequest,
  MeetingProcessingResponse,
  MeetingStartResponse,
  MeetingPrompt,
  McpServerInfo,
  McpServerInput,
  McpToolCallResult,
  NotchOverlayState,
  NotchSettings,
  Preferences,
  GoogleIntegrationStatus,
  GoogleAuthSession,
  AccountWorkspaceIdentity,
  GuideProgressRecord,
  CalendarStateSnapshot,
  GoogleCalendarEvent,
  ToastNotificationEvent,
  GmailThreadSummary,
  GmailThreadDetails,
  GmailDraftAutoRetryResponse,
  GmailDraftCreationResult,
  GmailDraftResult,
  AudioCaptureResult,
  PersistedSnapshot,
  ShortcutAutoInsertResult,
  ShortcutDismissReason,
  VoxlyApi,
  WorkspaceState,
} from "../shared/contracts";

const api: VoxlyApi = {
  getVersion: () => ipcRenderer.invoke("app:get-version") as Promise<string>,
  getSnapshot: () => ipcRenderer.invoke("store:get-snapshot") as Promise<PersistedSnapshot>,
  switchAccount: (
    identity: AccountWorkspaceIdentity | null,
    expectedIdentity: AccountWorkspaceIdentity | null,
  ) => ipcRenderer.invoke("account:switch", identity, expectedIdentity) as Promise<PersistedSnapshot>,
  saveWorkspace: (workspace: WorkspaceState) => ipcRenderer.invoke("store:save-workspace", workspace),
  listContacts: () => ipcRenderer.invoke("contacts:list") as Promise<Contact[]>,
  saveContact: (contact: Contact) => ipcRenderer.invoke("contacts:save", contact) as Promise<Contact[]>,
  deleteContact: (contactId: string) => ipcRenderer.invoke("contacts:delete", contactId) as Promise<Contact[]>,
  getGuideProgress: () => ipcRenderer.invoke("guides:get-progress") as Promise<GuideProgressRecord[]>,
  setGuideStepCompleted: (guideId: string, stepId: string, completed: boolean) =>
    ipcRenderer.invoke("guides:set-step", guideId, stepId, completed) as Promise<GuideProgressRecord[]>,
  resetGuideProgress: (guideId: string) =>
    ipcRenderer.invoke("guides:reset", guideId) as Promise<GuideProgressRecord[]>,
  appendHistory: (entry: HistoryEntry, identity: AccountWorkspaceIdentity) =>
    ipcRenderer.invoke("store:append-history", entry, identity),
  clearHistory: (filter: HistoryFilter, identity: AccountWorkspaceIdentity | null) =>
    ipcRenderer.invoke("store:clear-history", filter, identity),
  listMcpServers: () => ipcRenderer.invoke("mcp:list-servers") as Promise<McpServerInfo[]>,
  addMcpServer: (server: McpServerInput) =>
    ipcRenderer.invoke("mcp:add-server", server) as Promise<McpServerInfo>,
  connectMcpServer: (id: string) =>
    ipcRenderer.invoke("mcp:connect-server", id) as Promise<McpServerInfo | null>,
  disconnectMcpServer: (id: string) => ipcRenderer.invoke("mcp:disconnect-server", id),
  removeMcpServer: (id: string) => ipcRenderer.invoke("mcp:remove-server", id),
  configureOfficialMcpServers: () =>
    ipcRenderer.invoke("mcp:configure-official-servers") as Promise<McpServerInfo[]>,
  getGoogleAuthSession: () =>
    ipcRenderer.invoke("auth:get-session") as Promise<GoogleAuthSession | null>,
  signInWithGoogle: () =>
    ipcRenderer.invoke("auth:google:connect") as Promise<GoogleAuthSession | null>,
  signOut: () =>
    ipcRenderer.invoke("auth:sign-out") as Promise<{ revoked: boolean }>,
  onAccountChanged(callback) {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { identity: AccountWorkspaceIdentity | null; snapshot: PersistedSnapshot },
    ) => callback(payload.identity, payload.snapshot);
    ipcRenderer.on("account:changed", listener);
    return () => ipcRenderer.removeListener("account:changed", listener);
  },
  getGoogleStatus: () =>
    ipcRenderer.invoke("google:get-status") as Promise<GoogleIntegrationStatus>,
  connectGoogle: () =>
    ipcRenderer.invoke("google:connect") as Promise<GoogleIntegrationStatus>,
  disconnectGoogle: () =>
    ipcRenderer.invoke("google:disconnect") as Promise<GoogleIntegrationStatus>,
  getCalendarState: () =>
    ipcRenderer.invoke("google:calendar:state") as Promise<CalendarStateSnapshot>,
  refreshGoogleCalendar: () =>
    ipcRenderer.invoke("google:calendar:list") as Promise<GoogleCalendarEvent[]>,
  onCalendarChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: CalendarStateSnapshot) => callback(snapshot);
    ipcRenderer.on("calendar:changed", listener);
    return () => ipcRenderer.removeListener("calendar:changed", listener);
  },
  notifyCalendarOnline: () => ipcRenderer.send("calendar:online"),
  onToastNotification(callback) {
    const listener = (_event: Electron.IpcRendererEvent, notification: ToastNotificationEvent) => callback(notification);
    ipcRenderer.on("app:toast", listener);
    return () => ipcRenderer.removeListener("app:toast", listener);
  },
  listGmailThreads: (query?: string) =>
    ipcRenderer.invoke("google:gmail:list", query) as Promise<GmailThreadSummary[]>,
  readGmailThread: (threadId: string) =>
    ipcRenderer.invoke("google:gmail:read-thread", threadId) as Promise<GmailThreadDetails>,
  draftGmailReply: (threadId: string, body: string) =>
    ipcRenderer.invoke("google:gmail:draft-reply", threadId, body) as Promise<GmailDraftResult>,
  createGmailDraftFromPrompt: (prompt: string) =>
    ipcRenderer.invoke("google:gmail:create-from-prompt", prompt) as Promise<GmailDraftCreationResult>,
  createGmailDraftFromEmail: (email: GmailEmailDraft) =>
    ipcRenderer.invoke("google:gmail:create-from-email", email) as Promise<GmailDraftCreationResult>,
  retryAutomaticGmailDraft: (sessionId: string, email: GmailEmailDraft, grantConsent?: boolean) =>
    ipcRenderer.invoke("google:gmail:retry-auto-draft", sessionId, email, grantConsent) as Promise<GmailDraftAutoRetryResponse>,
  regenerateAssistantResult: (sessionId: string) =>
    ipcRenderer.invoke("assistant:regenerate-result", sessionId) as Promise<AssistantResult>,
  captureSelectedText: (sessionId: string) =>
    ipcRenderer.invoke("paste:capture-selection", sessionId) as Promise<{
      selectedText: string;
      appContext: AssistantAppContext | null;
    }>,
  requestSelectionRewriteConsent: (sessionId: string, selectedText: string) =>
    ipcRenderer.invoke("assistant:selection-rewrite-consent", sessionId, selectedText) as Promise<boolean>,
  onRewriteSelectionConsentChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, granted: boolean) => callback(granted);
    ipcRenderer.on("settings:rewrite-selection-consent-changed", listener);
    return () => ipcRenderer.removeListener("settings:rewrite-selection-consent-changed", listener);
  },
  onWorkspacePreferencesChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, preferences: Preferences) => callback(preferences);
    ipcRenderer.on("workspace:preferences-changed", listener);
    return () => ipcRenderer.removeListener("workspace:preferences-changed", listener);
  },
  onShortcutConversationSaved(callback) {
    const listener = (_event: Electron.IpcRendererEvent, conversation: Conversation) => callback(conversation);
    ipcRenderer.on("workspace:shortcut-conversation-saved", listener);
    return () => ipcRenderer.removeListener("workspace:shortcut-conversation-saved", listener);
  },
  onOpenConversationRequested(callback) {
    const listener = (_event: Electron.IpcRendererEvent, conversationId: string) => callback(conversationId);
    ipcRenderer.on("navigation:open-conversation", listener);
    return () => ipcRenderer.removeListener("navigation:open-conversation", listener);
  },
  onHistoryChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, payload: HistoryChangedEvent) => callback(payload);
    ipcRenderer.on("history:changed", listener);
    return () => ipcRenderer.removeListener("history:changed", listener);
  },
  callMcpTool: (serverId, toolName, arguments_) =>
    ipcRenderer.invoke("mcp:call-tool", serverId, toolName, arguments_) as Promise<McpToolCallResult>,
  generateConversationReply: (messages: ConversationMessage[]) =>
    ipcRenderer.invoke("assistant:conversation-reply", messages) as Promise<string>,
  openFloatingWidget: () => ipcRenderer.invoke("app:open-widget") as Promise<void>,
  openExternal: (url: string) => ipcRenderer.invoke("app:open-external", url) as Promise<void>,
  showSpotlight: () => ipcRenderer.invoke("app:show-spotlight") as Promise<void>,
  beginDictation: () => ipcRenderer.invoke("app:begin-dictation") as Promise<void>,
  closeSpotlight: () => ipcRenderer.invoke("app:close-spotlight") as Promise<void>,
  hideShortcutOverlay: (reason?: ShortcutDismissReason) =>
    ipcRenderer.invoke("app:hide-shortcut-overlay", reason) as Promise<void>,
  cancelShortcutSession: (sessionId) =>
    ipcRenderer.invoke("voice:cancel-shortcut-session", sessionId) as Promise<void>,
  notifyShortcutOverlayReady: () => ipcRenderer.send("voice:shortcut-overlay-ready"),
  reportNotchState: (state: NotchOverlayState) => ipcRenderer.send("notch:state", state),
  reportMeetingPromptSize: (size) => ipcRenderer.send("meeting-detection:prompt:size", size),
  setNotchPointerMode: (mode: "copy" | "passthrough") => ipcRenderer.send("notch:pointer-mode", mode),
  onNotchSettingsChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, settings: NotchSettings) => callback(settings);
    ipcRenderer.on("notch:settings-changed", listener);
    return () => ipcRenderer.removeListener("notch:settings-changed", listener);
  },
  onNotchDismissResult(callback) {
    const listener = (_event: Electron.IpcRendererEvent, reason?: ShortcutDismissReason) => callback(reason);
    ipcRenderer.on("notch:dismiss-result", listener);
    return () => ipcRenderer.removeListener("notch:dismiss-result", listener);
  },
  minimizeWindow: () => ipcRenderer.invoke("app:minimize") as Promise<void>,
  setLaunchAtLogin: (enabled) => ipcRenderer.invoke("settings:set-launch-at-login", enabled) as Promise<void>,
  setCloseToTray: (enabled) => ipcRenderer.invoke("settings:set-close-to-tray", enabled) as Promise<void>,
  setShortcutPreferences: (enabled, mode, presetId, rewriteAccelerator = "") =>
    ipcRenderer.invoke(
      "settings:set-shortcut-preferences",
      enabled,
      mode,
      presetId,
      rewriteAccelerator,
    ) as Promise<void>,
  openConversations: (conversationId: string) =>
    ipcRenderer.invoke("app:open-conversations", conversationId) as Promise<void>,
  setShortcutOverlayEditable: (editable) =>
    ipcRenderer.invoke("notch:set-editable", editable) as Promise<void>,
  setMeetingDetectionPreferences: (enabled: boolean, watchedApps: MeetingAppId[]) =>
    ipcRenderer.invoke("settings:set-meeting-detection", enabled, watchedApps) as Promise<void>,
  snoozeMeetingDetection: () =>
    ipcRenderer.invoke("meeting-detection:snooze") as Promise<number>,
  getMeetingPrompt: () =>
    ipcRenderer.invoke("meeting-detection:prompt:get") as Promise<MeetingPrompt | null>,
  onMeetingPromptChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, prompt: MeetingPrompt | null) => callback(prompt);
    ipcRenderer.on("meeting-detection:prompt-changed", listener);
    return () => ipcRenderer.removeListener("meeting-detection:prompt-changed", listener);
  },
  respondToMeetingPrompt: (promptId, action) =>
    ipcRenderer.invoke("meeting-detection:prompt:respond", promptId, action) as Promise<void>,
  saveDetectedMeeting: (meeting: Meeting) =>
    ipcRenderer.invoke("meeting-detection:meeting:save", meeting) as Promise<void>,
  onDetectedMeetingSaved(callback) {
    const listener = () => callback();
    ipcRenderer.on("meeting-detection:meeting:saved", listener);
    return () => ipcRenderer.removeListener("meeting-detection:meeting:saved", listener);
  },
  beginAudioSession: (sessionId, meetingSession = false) =>
    ipcRenderer.invoke("audio:begin-session", sessionId, meetingSession) as Promise<AudioCaptureResult>,
  setAudioCaptureActive: (sessionId, active) =>
    ipcRenderer.invoke("audio:set-capture-active", sessionId, active) as Promise<AudioCaptureResult>,
  reserveAudioCue: () => ipcRenderer.invoke("audio:reserve-cue") as Promise<string | null>,
  releaseAudioCue: (reservationId) =>
    ipcRenderer.invoke("audio:release-cue", reservationId) as Promise<void>,
  appendAudioSegment: (sessionId, segment) => ipcRenderer.invoke("audio:append-segment", sessionId, segment),
  cancelAudioSession: (sessionId) => ipcRenderer.invoke("audio:cancel-session", sessionId),
  processVoiceSession: (sessionId, mode) => ipcRenderer.invoke("audio:process-voice-session", sessionId, mode),
  processMeetingSession: (sessionId, meeting) =>
    ipcRenderer.invoke("meetings:process-session", sessionId, meeting) as Promise<MeetingProcessingResponse>,
  beginMeetingProcessing: (sessionId, meeting: MeetingProcessingRequest) =>
    ipcRenderer.invoke("meetings:begin-processing", sessionId, meeting) as Promise<MeetingStartResponse>,
  confirmMeetingRecordingConsent: () =>
    ipcRenderer.invoke("meetings:confirm-recording-consent") as Promise<boolean>,
  retryMeetingSummary: (meetingId) =>
    ipcRenderer.invoke("meetings:retry-summary", meetingId) as Promise<MeetingProcessingResponse>,
  onMeetingsChanged(callback) {
    const listener = () => callback();
    ipcRenderer.on("meetings:changed", listener);
    return () => ipcRenderer.removeListener("meetings:changed", listener);
  },
  onMeetingDetailRequested(callback) {
    const listener = (_event: Electron.IpcRendererEvent, meetingId: string) => callback(meetingId);
    ipcRenderer.on("meetings:open-detail", listener);
    return () => ipcRenderer.removeListener("meetings:open-detail", listener);
  },
  pasteText: (sessionId, text) => ipcRenderer.invoke("paste:text", sessionId, text),
  autoInsertShortcutResult: (sessionId, text, kind) =>
    ipcRenderer.invoke("paste:auto-insert-shortcut-result", sessionId, text, kind) as Promise<ShortcutAutoInsertResult>,
  copyText: (text) => ipcRenderer.invoke("paste:copy-text", text) as Promise<void>,
  getForegroundAppName: () => ipcRenderer.invoke("paste:foreground-app"),
  onDictationRequested(callback) {
    const listener = () => callback();
    ipcRenderer.on("voice:dictation-requested", listener);
    return () => ipcRenderer.removeListener("voice:dictation-requested", listener);
  },
  onShortcutEvent(callback) {
    const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
    ipcRenderer.on("voice:shortcut-event", listener);
    return () => ipcRenderer.removeListener("voice:shortcut-event", listener);
  },
  onAssistantToken(callback) {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string, token: string) =>
      callback(sessionId, token);
    ipcRenderer.on("audio:assistant-token", listener);
    return () => ipcRenderer.removeListener("audio:assistant-token", listener);
  },
};

contextBridge.exposeInMainWorld("voxly", api);
