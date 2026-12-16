import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  screen,
  session,
  safeStorage,
  shell,
  Tray,
} from "electron";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import {
  DEFAULT_MEETING_DETECTION_APPS,
  MEETING_DETECTION_APPS,
} from "../shared/contracts";
import type {
  AccountWorkspaceIdentity,
  AssistantCapabilityState,
  AudioCaptureResult,
  AudioSegment,
  CalendarStateSnapshot,
  ConversationMessage,
  Conversation,
  Contact,
  GmailEmailDraft,
  GmailDraftResult,
  GoogleCalendarEvent,
  HistoryChangedEvent,
  HistoryEntry,
  HistoryFilter,
  Meeting,
  MeetingAppId,
  MeetingPrompt,
  MeetingPromptAction,
  GoogleIntegrationStatus,
  MeetingProcessingRequest,
  MeetingProcessingResponse,
  MeetingStartResponse,
  McpServerInput,
  NotchOverlayState,
  NotchSettings,
  Preferences,
  ShortcutAutoInsertResult,
  ShortcutEvent,
  ThemeMode,
  ToastNotificationEvent,
  VoiceProcessingMode,
  WorkspaceState,
} from "../shared/contracts";
import { GoogleAuthService } from "./auth";
import { AudioCaptureRegistry } from "./audioCaptureRegistry";
import { GroqService } from "./groq";
import { GoogleIntegrationService } from "./google";
import { CalendarSyncService } from "./calendarSync.ts";
import { MeetingReminderService } from "./meetingReminders.ts";
import { processMeetingAfterStop, revealMeetingForUserAction } from "./meetingCompletion.ts";
import { formatEmailDraft } from "../shared/emailDraft";
import { createGmailDraftAfterConfirmation } from "./gmailDraftConfirmation";
import { installBundledEnvironment } from "./bundledEnvironment";
import { configureVoiceShortcutHook } from "./shortcutHook";
import {
  DEFAULT_VOICE_SHORTCUT_PRESET,
  getVoiceShortcutPreset,
  getVoiceShortcutPresetById,
  normalizeVoiceShortcutPreset,
} from "../shared/voiceShortcuts.ts";
import { addTrayIconRepresentations, resolveAppIconPath } from "./appIcon";
import {
  MeetingDetector,
  readWindowsMeetingSnapshot,
  type ActiveMicrophoneSession,
  type MeetingDetectionUsageSnapshot,
} from "./meetingDetector";
import { McpClientManager } from "./mcp";
import { PasteService, ShortcutManager } from "./paste";
import { LocalSqliteStore } from "./store";
import type { SavedWindowBounds } from "./store";
import { clampWindowBounds } from "./windowBounds";
import {
  computeMeetingPromptBounds,
  shouldQueueMeetingPrompt,
} from "../shared/meetingOverlay";
import {
  decideShortcutAutoInsert,
  OncePerSessionOperation,
  skippedShortcutInsert,
} from "../shared/shortcutAutoInsert";

let mainWindow: BrowserWindow | null = null;
let floatingWindow: BrowserWindow | null = null;
let spotlightWindow: BrowserWindow | null = null;
let shortcutOverlayWindow: BrowserWindow | null = null;
let shortcutOverlayReady: Promise<BrowserWindow> | null = null;
let resolveShortcutOverlayReady: (() => void) | null = null;
let shortcutOverlayIsReady = false;
const pendingShortcutEvents: ShortcutEvent[] = [];
let meetingPromptWindow: BrowserWindow | null = null;
let meetingPromptWindowReady = false;
let activeMeetingPrompt: MeetingPrompt | null = null;
let activeDetectedSessionId: string | null = null;
let activeDetectedSession: ActiveMicrophoneSession | null = null;
let activeDetectedPromptShown = false;
const meetingCompletionCards = new Map<string, { enabled: boolean; title: string }>();
const activeMeetingProcessing = new Set<string>();
let activeMeetingAccountKey: string | null = null;
const audioCaptureRegistry = new AudioCaptureRegistry();
const observedAudioOwners = new WeakSet<Electron.WebContents>();
const activeAudioCueOwners = new Map<string, number>();
const audioCueWaiters = new Set<() => void>();
let pendingAudioCaptureStarts = 0;
let tray: Tray | null = null;
let trayCreationAttempted = false;
let trayCreationError: string | null = null;
let windowBoundsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let isQuitting = false;
let closeToTray = true;
let store: LocalSqliteStore;
let themeMode: ThemeMode = "light";
let groq: GroqService;
let mcp: McpClientManager;
let google: GoogleIntegrationService;
let calendarSync: CalendarSyncService;
let meetingReminderService: MeetingReminderService;
let queuedReminderPrompt: MeetingPrompt | null = null;
let googleAuth: GoogleAuthService;
let paste: PasteService;
let shortcuts: ShortcutManager;
let voiceShortcutPresetId = DEFAULT_VOICE_SHORTCUT_PRESET;
let trayIconIsEmpty = true;
let trayMenuLabels: string[] = [];
let meetingDetector: MeetingDetector;
const VOXLY_APP_ID = "com.voxly.app";
const appIconPath = resolveAppIconPath(resolve(__dirname, "../.."));
app.setAppUserModelId(VOXLY_APP_ID);
if (process.env.VOXYLY_SMOKE_USER_DATA && app.isPackaged) {
  app.setPath("userData", resolve(process.env.VOXYLY_SMOKE_USER_DATA));
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });
}
const automaticGmailDraftOperations = new OncePerSessionOperation<GmailDraftResult>();
const retryGmailDraftOperations = new OncePerSessionOperation<GmailDraftResult>();
const shortcutAutoInsertOperations = new OncePerSessionOperation<ShortcutAutoInsertResult>();
const shortcutSessionAccounts = new Map<string, string>();
let holdToTalkEnabled = false;
let shortcutMode: "hold" | "toggle" = "hold";
const DEFAULT_NOTCH_SETTINGS: NotchSettings = {
  enabled: true,
  glowEnabled: true,
  soundEnabled: false,
  dictationCuesEnabled: true,
  meetingCuesEnabled: true,
  popupSoundsEnabled: true,
};
let notchSettings: NotchSettings = { ...DEFAULT_NOTCH_SETTINGS };
let notchState: NotchOverlayState = { phase: "idle" };
let notchEscapeRegistered = false;
let voiceOverlayStartPending = false;
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

interface VoxlyE2ETestHooks {
  getUserDataPath(): string;
  googleStatus: GoogleIntegrationStatus;
  pasteTargetApp: string | null;
  selectionText: string;
  gmailDraftShouldFail: boolean;
  pasteCalls: Array<{ sessionId: string; text: string; automatic: boolean }>;
  copiedTexts: string[];
  mockCopyText(text: string): void;
  getCopiedTexts(): string[];
  gmailDraftCalls: GmailEmailDraft[];
  openedExternalUrls: string[];
  calendarEvents: GoogleCalendarEvent[];
  setGoogleConnected(connected: boolean): void;
  setGmailDraftShouldFail(fail: boolean): void;
  mockPasteResult(sessionId: string, text: string, automatic: boolean): import("../shared/contracts").PasteResult;
  mockGmailDraft(email: GmailEmailDraft): GmailDraftResult;
  setCalendarEvents(events: GoogleCalendarEvent[]): void;
  showMockCalendarReminders(events: GoogleCalendarEvent[]): Promise<string | null>;
}

function e2eTestHooks(): Partial<VoxlyE2ETestHooks> | null {
  if (!process.env.VOXYLY_E2E_USER_DATA) return null;
  return (globalThis as typeof globalThis & { __voxlyE2E?: Partial<VoxlyE2ETestHooks> }).__voxlyE2E ?? null;
}

async function currentGoogleStatus(): Promise<import("../shared/contracts").GoogleIntegrationStatus> {
  return e2eTestHooks()?.googleStatus ?? google.getStatus();
}

async function createGoogleDraft(email: GmailEmailDraft): Promise<GmailDraftResult> {
  const hooks = e2eTestHooks();
  const result = hooks?.mockGmailDraft ? hooks.mockGmailDraft(email) : await google.createDraft(email);
  hooks?.gmailDraftCalls?.push({ ...email });
  return result;
}

function gmailDraftFailure(
  error: unknown,
  reconnectNeeded: boolean,
): { message: string; reconnectNeeded: boolean } {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "";
  const detail = error instanceof Error ? error.message : "";
  if (code === "gmail_api_disabled") {
    return { message: "Gmail API is not enabled for this Google Cloud project", reconnectNeeded: false };
  }
  if (code === "gmail_insufficient_permissions") {
    return { message: "Reconnect Google and allow Gmail access", reconnectNeeded: true };
  }
  if (code === "gmail_not_found") {
    return { message: "Gmail endpoint not found", reconnectNeeded: false };
  }
  if (code === "google_rate_limited") {
    return { message: "Rate limited, try again shortly", reconnectNeeded: false };
  }
  if (code === "no_connection") {
    return { message: "No connection", reconnectNeeded: false };
  }
  if (reconnectNeeded || code === "google_reconnect" || /invalid_grant|token.*expired|revoked/i.test(detail)) {
    return { message: "Gmail access expired. Reconnect Gmail to save this draft.", reconnectNeeded: true };
  }
  if (/recipient|address/i.test(detail)) {
    return { message: "Gmail could not validate the recipient. Check the To field and retry.", reconnectNeeded: false };
  }
  return { message: "Gmail could not save this draft. Please retry.", reconnectNeeded: false };
}

function applyNativeTheme(mode: ThemeMode): void {
  themeMode = mode;
  nativeTheme.themeSource = mode;
}

function shortcutErrorCategory(message: string): string {
  if (/microphone|audio capture|permission/i.test(message)) return "microphone_capture_failed";
  if (/no audio|transcri|speech/i.test(message)) return "speech_transcription_failed";
  if (/groq|language model|network|fetch|timed out/i.test(message)) {
    return "assistant_processing_failed";
  }
  return "shortcut_processing_failed";
}

function broadcastHistoryChanged(event: HistoryChangedEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send("history:changed", event);
    }
  }
}

function broadcastAppToast(notification: ToastNotificationEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send("app:toast", notification);
    }
  }
}

function broadcastCalendarChanged(snapshot: CalendarStateSnapshot): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send("calendar:changed", snapshot);
    }
  }
  void updateReminderCalendarState();
}

async function updateReminderCalendarState(): Promise<void> {
  if (!meetingReminderService) return;
  const status = await currentGoogleStatus().catch(() => null);
  const events = calendarSync?.getState().events ?? [];
  meetingReminderService.updateCalendarState(
    events,
    Boolean(status?.connected && status.calendarEnabled && !status.reconnectNeeded),
  );
}

function updateReminderSettings(preferences: Preferences | undefined): void {
  if (!preferences || !meetingReminderService) return;
  meetingReminderService.updateSettings({
    enabled: preferences.meetingRemindersEnabled ?? true,
    leadMinutes: preferences.meetingReminderLeadMinutes ?? 5,
  });
  void updateReminderCalendarState();
}

function showMeetingCompletionNotification(
  prompt: Extract<MeetingPrompt, { kind: "meeting-feedback" }>,
): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: prompt.stage === "ready" ? "Summary ready" : "Meeting summary",
    body: prompt.stage === "failed" ? "Couldn't finish the summary" : prompt.title,
    icon: appIconPath,
  });
  notification.on("click", () => openMeetingFromUserAction(prompt.meetingId));
  notification.show();
}

function setMeetingCompletionFeedback(
  meetingId: string,
  stage: "saving" | "ready" | "failed",
  title: string,
): void {
  const setting = meetingCompletionCards.get(meetingId);
  if (!setting?.enabled) {
    meetingCompletionCards.delete(meetingId);
    return;
  }
  if (stage !== "saving") {
    if (activeMeetingPrompt?.kind === "recording" || activeMeetingPrompt?.kind === "call-ended") {
      meetingDetector.confirmRecordingStopped();
    } else if (activeMeetingPrompt?.kind === "reminder" && activeMeetingPrompt.recordingActive) {
      meetingReminderService.handleRecordingActionCompleted(activeMeetingPrompt.id);
    }
    meetingCompletionCards.delete(meetingId);
  }
  const prompt: Extract<MeetingPrompt, { kind: "meeting-feedback" }> = {
    id: `meeting-feedback-${meetingId}`,
    kind: "meeting-feedback",
    stage,
    meetingId,
    title,
  };
  setActiveMeetingPrompt(prompt);
}

function showReminderFallback(prompt: Extract<MeetingPrompt, { kind: "reminder" }>): void {
  const message = `${prompt.title} · ${prompt.cueLabel}`;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) {
    broadcastAppToast({ variant: "info", message });
  } else if (Notification.isSupported()) {
    new Notification({
      title: "Voxly meeting reminder",
      body: message,
      icon: appIconPath,
    }).show();
  } else {
    broadcastAppToast({ variant: "info", message });
  }
  setTimeout(() => meetingReminderService?.dismissActiveReminder(prompt.id), 30_000);
}

function positionTopMiddle(window: BrowserWindow, topOffset = 0): void {
  const bounds = window.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  const minX = workArea.x;
  const maxX = Math.max(minX, workArea.x + workArea.width - bounds.width);
  const x = Math.max(minX, Math.min(maxX, Math.round(workArea.x + (workArea.width - bounds.width) / 2)));
  const y = workArea.y + topOffset;
  if (bounds.x !== x || bounds.y !== y) window.setPosition(x, y, false);
}

function isSilentSpeechNotice(state: NotchOverlayState): boolean {
  return state.phase === "error" && state.message === "Didn't catch that. Try speaking a little longer.";
}

function getShortcutOverlaySize(
  phase: NotchOverlayState["phase"],
  requestedWidth?: number,
  requestedHeight?: number,
  currentBounds?: Electron.Rectangle,
  silentNotice = false,
): { width: number; height: number; workArea: Electron.Rectangle } {
  const display = currentBounds
    ? screen.getDisplayMatching(currentBounds)
    : screen.getPrimaryDisplay();
  const workArea = display.workArea;
  switch (phase) {
    case "idle":
      return { width: 140, height: 38, workArea };
    case "listening":
    case "processing":
      return { width: 220, height: 38, workArea };
    case "result": {
      const maxHeight = Math.max(1, Math.min(380, workArea.height));
      const maxWidth = Math.max(1, Math.min(500, workArea.width));
      const minWidth = Math.min(190, maxWidth);
      const requestedW = typeof requestedWidth === "number" && Number.isFinite(requestedWidth)
        ? requestedWidth
        : 320;
      const requestedH = typeof requestedHeight === "number" && Number.isFinite(requestedHeight)
        ? requestedHeight
        : 96;
      return {
        width: Math.max(minWidth, Math.min(maxWidth, Math.round(requestedW))),
        height: Math.max(Math.min(96, maxHeight), Math.min(maxHeight, Math.round(requestedH))),
        workArea,
      };
    }
    case "error":
      // Leave room below the 53px notice for its rounded accent glow; native
      // transparent window bounds otherwise clip the shadow into a flat edge.
      return { width: 320, height: silentNotice ? 84 : 48, workArea };
  }
}

function resizeShortcutOverlay(
  window: BrowserWindow,
  phase: NotchOverlayState["phase"],
  requestedWidth?: number,
  requestedHeight?: number,
  silentNotice = false,
): void {
  const size = getShortcutOverlaySize(phase, requestedWidth, requestedHeight, window.getBounds(), silentNotice);
  const bounds = window.getBounds();
  const minX = size.workArea.x;
  const maxX = Math.max(minX, size.workArea.x + size.workArea.width - size.width);
  const nextBounds = {
    x: Math.max(minX, Math.min(maxX, Math.round(size.workArea.x + (size.workArea.width - size.width) / 2))),
    y: size.workArea.y,
    width: size.width,
    height: size.height,
  };
  if (
    bounds.x !== nextBounds.x ||
    bounds.y !== nextBounds.y ||
    bounds.width !== nextBounds.width ||
    bounds.height !== nextBounds.height
  ) {
    window.setMinimumSize(1, 1);
    window.setBounds(nextBounds);
  }
}

function loadRenderer(window: BrowserWindow, route = "/") {
  const themedRoute = `${route}?voxlyTheme=${themeMode}`;
  if (process.env.VITE_DEV_SERVER_URL) {
    void window.loadURL(`${process.env.VITE_DEV_SERVER_URL}#${themedRoute}`);
    return;
  }
  void window.loadFile(join(__dirname, "../renderer/index.html"), { hash: themedRoute });
}

function clampMainWindowBounds(bounds: SavedWindowBounds): SavedWindowBounds {
  const { workArea } = screen.getDisplayMatching(bounds);
  const clamped = clampWindowBounds(bounds, workArea, 900, 700);
  if (
    clamped.x !== bounds.x ||
    clamped.y !== bounds.y ||
    clamped.width !== bounds.width ||
    clamped.height !== bounds.height
  ) {
    console.warn("Saved Voxly window bounds were outside the display work area and have been adjusted.");
  }
  return clamped;
}

function defaultMainWindowBounds(): SavedWindowBounds {
  const { workArea } = screen.getPrimaryDisplay();
  const width = Math.min(1440, workArea.width);
  const height = Math.min(920, workArea.height);
  return clampWindowBounds(
    {
      x: workArea.x + (workArea.width - width) / 2,
      y: workArea.y + (workArea.height - height) / 2,
      width,
      height,
    },
    workArea,
    1050,
    700,
  );
}

function saveMainWindowBounds(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  try {
    store.saveMainWindowBounds(window.getBounds());
  } catch {
    console.error("Could not save the Voxly main window position.");
  }
}

function scheduleMainWindowBoundsSave(window: BrowserWindow): void {
  if (windowBoundsSaveTimer) clearTimeout(windowBoundsSaveTimer);
  windowBoundsSaveTimer = setTimeout(() => {
    windowBoundsSaveTimer = null;
    saveMainWindowBounds(window);
  }, 350);
}

function revealMainWindow(window: BrowserWindow, reason: string): void {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
  if (reason !== "ready-to-show") console.info(`Main window shown (${reason}).`);
}

function createMainWindow(savedBounds?: SavedWindowBounds | null): void {
  const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
  if (!isDevelopment) {
    Menu.setApplicationMenu(null);
  }
  const bounds = savedBounds ? clampMainWindowBounds(savedBounds) : defaultMainWindowBounds();
  const window = new BrowserWindow({
    ...bounds,
    minWidth: Math.min(900, bounds.width),
    minHeight: Math.min(700, bounds.height),
    autoHideMenuBar: !isDevelopment,
    show: false,
    title: "Voxly",
    icon: appIconPath,
    backgroundColor: "#fbfbed",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (!isDevelopment) {
    window.setMenuBarVisibility(false);
  }

  mainWindow = window;
  loadRenderer(window);
  window.webContents.once("did-finish-load", () => {
    if (!process.env.GROQ_API_KEY?.trim()) {
      setTimeout(() => {
        if (window.isDestroyed() || window.webContents.isDestroyed()) return;
        window.webContents.send("app:toast", {
          variant: "warning",
          message: "Groq is not configured. Check Settings for help, add GROQ_API_KEY to the user-data .env file, then restart Voxly.",
        });
      }, 1_000);
    }
  });
  const visibilityFallback = setTimeout(() => {
    if (!window.isDestroyed() && !window.isVisible()) {
      console.warn("Main window remained hidden because its ready-to-show event did not arrive; forcing visibility.");
      revealMainWindow(window, "startup visibility fallback");
    }
  }, 8_000);
  window.once("ready-to-show", () => {
    clearTimeout(visibilityFallback);
    revealMainWindow(window, "ready-to-show");
  });
  window.webContents.on("did-fail-load", (_event, errorCode, _description, _validatedUrl, isMainFrame) => {
    if (!isMainFrame) return;
    clearTimeout(visibilityFallback);
    console.error(`Main renderer failed to load (error ${errorCode}); showing the main window.`);
    revealMainWindow(window, "renderer load failure");
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    console.error(`Main renderer process exited (${details.reason}).`);
    if (!window.isVisible()) revealMainWindow(window, "renderer process exit");
  });
  window.on("move", () => scheduleMainWindowBoundsSave(window));
  window.on("resize", () => scheduleMainWindowBoundsSave(window));
  window.on("focus", () => calendarSync?.onWindowFocus());
  window.on("close", (event) => {
    if (isQuitting) return;
    saveMainWindowBounds(window);
    if (activeMeetingProcessing.size > 0) {
      event.preventDefault();
      window.hide();
      return;
    }
    if (!tray) return;
    event.preventDefault();
    if (closeToTray) {
      console.info("Main window hidden because close-to-tray is enabled.");
      window.hide();
    } else {
      isQuitting = true;
      app.quit();
    }
  });
  window.on("closed", () => {
    clearTimeout(visibilityFallback);
    if (windowBoundsSaveTimer) {
      clearTimeout(windowBoundsSaveTimer);
      windowBoundsSaveTimer = null;
    }
    mainWindow = null;
  });
}

async function createMainWindowFromSavedBounds(): Promise<void> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    revealMainWindow(mainWindow, "window restore");
    return;
  }
  let savedBounds: SavedWindowBounds | null = null;
  try {
    savedBounds = await store.getMainWindowBounds();
  } catch {
    console.error("Could not restore saved main-window bounds; using the current display work area.");
  }
  createMainWindow(savedBounds);
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    void createMainWindowFromSavedBounds();
    return;
  }
  revealMainWindow(mainWindow, "user request");
}

function openMeetingFromUserAction(meetingId: string): void {
  const revealAndOpen = (window: BrowserWindow) => {
    revealMeetingForUserAction(window, () => {
      const send = () => {
        if (mainWindow !== window || window.isDestroyed()) return;
        window.webContents.send("meetings:open-detail", meetingId);
      };
      if (window.webContents.isLoading()) window.webContents.once("did-finish-load", send);
      else send();
    });
  };
  if (!mainWindow || mainWindow.isDestroyed()) {
    void createMainWindowFromSavedBounds().then(() => {
      if (mainWindow && !mainWindow.isDestroyed()) revealAndOpen(mainWindow);
    });
    return;
  }
  revealAndOpen(mainWindow);
}

function clampCurrentMainWindowBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const currentBounds = mainWindow.getBounds();
  const clamped = clampMainWindowBounds(currentBounds);
  if (
    clamped.x !== currentBounds.x ||
    clamped.y !== currentBounds.y ||
    clamped.width !== currentBounds.width ||
    clamped.height !== currentBounds.height
  ) {
    mainWindow.setBounds(clamped);
    scheduleMainWindowBoundsSave(mainWindow);
  }
}

function createFloatingWidget() {
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    positionTopMiddle(floatingWindow);
    if (!floatingWindow.isVisible() && !floatingWindow.webContents.isLoading()) {
      floatingWindow.showInactive();
    }
    return;
  }

  floatingWindow = new BrowserWindow({
    width: 320,
    height: 52,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const widget = floatingWindow;
  widget.setAlwaysOnTop(true, "screen-saver");
  widget.setIgnoreMouseEvents(true, { forward: true });
  positionTopMiddle(widget);
  loadRenderer(widget, "/widget");
  widget.once("ready-to-show", () => {
    if (floatingWindow !== widget || widget.isDestroyed()) return;
    positionTopMiddle(widget);
    widget.showInactive();
  });
  widget.on("closed", () => {
    floatingWindow = null;
  });
}

function showSpotlight() {
  if (spotlightWindow && !spotlightWindow.isDestroyed()) {
    spotlightWindow.show();
    spotlightWindow.focus();
    return;
  }

  spotlightWindow = new BrowserWindow({
    width: 510,
    height: 310,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    center: true,
    skipTaskbar: true,
    backgroundColor: "#f8f8fc",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  loadRenderer(spotlightWindow, "/spotlight");
  spotlightWindow.on("closed", () => {
    spotlightWindow = null;
  });
}

function ensureShortcutOverlay(): Promise<BrowserWindow> {
  if (shortcutOverlayWindow && !shortcutOverlayWindow.isDestroyed()) {
    return shortcutOverlayReady ?? Promise.resolve(shortcutOverlayWindow);
  }

  const initialSize = getShortcutOverlaySize(
    notchState.phase,
    notchState.phase === "result" ? notchState.width : undefined,
    notchState.phase === "result" ? notchState.height : undefined,
    undefined,
    isSilentSpeechNotice(notchState),
  );
  const overlay = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  shortcutOverlayWindow = overlay;
  resizeShortcutOverlay(
    overlay,
    notchState.phase,
    notchState.phase === "result" ? notchState.width : undefined,
    notchState.phase === "result" ? notchState.height : undefined,
    isSilentSpeechNotice(notchState),
  );
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.setIgnoreMouseEvents(true, { forward: true });

  const ready = new Promise<BrowserWindow>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      fail(new Error("The shortcut overlay did not become ready."));
    }, 15_000);
    const complete = () => {
      if (settled) return;
      settled = true;
      shortcutOverlayIsReady = true;
      clearTimeout(timer);
      resolveShortcutOverlayReady = null;
      resolve(overlay);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveShortcutOverlayReady = null;
      reject(error);
    };

    resolveShortcutOverlayReady = complete;
    overlay.webContents.once("did-fail-load", (_event, code, description) => {
      fail(new Error(`Could not load the shortcut overlay (${code}): ${description}`));
    });
    overlay.once("closed", () => {
      shortcutOverlayIsReady = false;
      pendingShortcutEvents.length = 0;
      if (shortcutOverlayWindow === overlay) {
        shortcutOverlayWindow = null;
        shortcutOverlayReady = null;
      }
      fail(new Error("The shortcut overlay closed before it was ready."));
    });
  });
  shortcutOverlayReady = ready;
  shortcutOverlayIsReady = false;
  void ready.catch(() => {
    if (shortcutOverlayWindow === overlay) {
      shortcutOverlayWindow = null;
      shortcutOverlayReady = null;
      shortcutOverlayIsReady = false;
    }
    if (!overlay.isDestroyed()) overlay.destroy();
  });
  loadRenderer(overlay, "/shortcut");
  return ready;
}

function presentShortcutOverlay(overlay: BrowserWindow): void {
  resizeShortcutOverlay(
    overlay,
    notchState.phase,
    notchState.phase === "result" ? notchState.width : undefined,
    notchState.phase === "result" ? notchState.height : undefined,
    isSilentSpeechNotice(notchState),
  );
  overlay.showInactive();
  overlay.setIgnoreMouseEvents(true, { forward: true });
}

function flushPendingShortcutEvents(overlay: BrowserWindow): void {
  while (pendingShortcutEvents.length > 0) {
    const event = pendingShortcutEvents.shift();
    if (event) overlay.webContents.send("voice:shortcut-event", event);
  }
}

function dispatchShortcutEvent(event: ShortcutEvent): void {
  const overlay = shortcutOverlayWindow;
  if (overlay && !overlay.isDestroyed() && shortcutOverlayIsReady && !overlay.webContents.isDestroyed()) {
    overlay.webContents.send("voice:shortcut-event", event);
    return;
  }
  pendingShortcutEvents.push(event);
  void ensureShortcutOverlay().then((readyOverlay) => {
    if (voiceOverlayStartPending && !readyOverlay.isVisible()) presentShortcutOverlay(readyOverlay);
    flushPendingShortcutEvents(readyOverlay);
  }).catch((error: unknown) => {
    pendingShortcutEvents.length = 0;
    console.error("Could not deliver the shortcut event to its overlay.", error);
  });
}

function showShortcutOverlay(): void {
  if (!notchSettings.enabled) return;
  voiceOverlayStartPending = true;
  meetingPromptWindow?.hide();
  if (shortcutOverlayWindow && shortcutOverlayIsReady && !shortcutOverlayWindow.isDestroyed()) {
    presentShortcutOverlay(shortcutOverlayWindow);
    return;
  }
  void ensureShortcutOverlay().then((overlay) => {
    presentShortcutOverlay(overlay);
    flushPendingShortcutEvents(overlay);
  }).catch((error: unknown) => {
    voiceOverlayStartPending = false;
    showActiveMeetingPrompt();
    console.error("Could not show the shortcut overlay.", error);
  });
}

function toNotchSettings(preferences: Preferences): NotchSettings {
  return {
    enabled: preferences.notchEnabled,
    glowEnabled: preferences.notchGlowEnabled,
    soundEnabled: preferences.soundEnabled,
    dictationCuesEnabled: preferences.dictationCuesEnabled,
    meetingCuesEnabled: preferences.meetingCuesEnabled,
    popupSoundsEnabled: preferences.popupSoundsEnabled,
  };
}

async function applyNotchSettings(settings: NotchSettings): Promise<void> {
  notchSettings = settings;
  meetingPromptWindow?.webContents.send("notch:settings-changed", notchSettings);
  if (!notchSettings.enabled) {
    shortcutOverlayWindow?.hide();
    return;
  }
  const overlay = await ensureShortcutOverlay();
  overlay.webContents.send("notch:settings-changed", notchSettings);
  if (!overlay.isVisible()) {
    resizeShortcutOverlay(
      overlay,
      notchState.phase,
      notchState.phase === "result" ? notchState.width : undefined,
      notchState.phase === "result" ? notchState.height : undefined,
      isSilentSpeechNotice(notchState),
    );
    overlay.showInactive();
  }
}

function updateNotchSettingsForAccount(settings: NotchSettings): void {
  notchSettings = settings;
  meetingPromptWindow?.webContents.send("notch:settings-changed", notchSettings);
  shortcutOverlayWindow?.webContents.send("notch:settings-changed", notchSettings);
  if (!notchSettings.enabled) shortcutOverlayWindow?.hide();
}

function validateNotchOverlayState(value: unknown): NotchOverlayState {
  if (typeof value !== "object" || value === null || !("phase" in value)) {
    throw new Error("The notch overlay state is invalid.");
  }
  const state = value as Record<string, unknown>;
  if (state.phase === "idle" || state.phase === "processing") return { phase: state.phase };
  if (state.phase === "listening" && typeof state.level === "number" && Number.isFinite(state.level)) {
    return { phase: "listening", level: Math.max(0, Math.min(1, state.level)) };
  }
  if (
    state.phase === "result" &&
    typeof state.text === "string" &&
    state.text.length <= 100_000 &&
    (state.width === undefined || (typeof state.width === "number" && Number.isFinite(state.width) && state.width > 0)) &&
    (state.height === undefined || (typeof state.height === "number" && Number.isFinite(state.height) && state.height > 0)) &&
    (state.expanded === undefined || typeof state.expanded === "boolean") &&
    (state.editable === undefined || typeof state.editable === "boolean")
  ) {
    return {
      phase: "result",
      text: state.text,
      ...(typeof state.width === "number" ? { width: state.width } : {}),
      ...(typeof state.height === "number" ? { height: state.height } : {}),
      ...(typeof state.expanded === "boolean" ? { expanded: state.expanded } : {}),
      ...(typeof state.editable === "boolean" ? { editable: state.editable } : {}),
    };
  }
  if (state.phase === "error" && typeof state.message === "string" && state.message.length <= 2_000) {
    return { phase: "error", message: state.message };
  }
  throw new Error("The notch overlay state is invalid.");
}

function updateNotchOverlayState(state: NotchOverlayState, allowIdle = false): void {
  if (state.phase === "idle" && notchState.phase !== "idle" && !allowIdle) return;
  const previousPhase = notchState.phase;
  notchState = state;
  if (shortcutOverlayWindow && !shortcutOverlayWindow.isDestroyed()) {
    const bounds = shortcutOverlayWindow.getBounds();
    const requestedWidth = state.phase === "result" ? state.width : undefined;
    const requestedHeight = state.phase === "result" ? state.height : undefined;
    const expectedSize = getShortcutOverlaySize(
      state.phase,
      requestedWidth,
      requestedHeight,
      bounds,
      isSilentSpeechNotice(state),
    );
    if (
      previousPhase !== state.phase ||
      bounds.width !== expectedSize.width ||
      bounds.height !== expectedSize.height
    ) {
      resizeShortcutOverlay(
        shortcutOverlayWindow,
        state.phase,
        requestedWidth,
        requestedHeight,
        isSilentSpeechNotice(state),
      );
    }
  }
  if (
    state.phase === "error" &&
    state.message !== "Didn't catch that. Try speaking a little longer." &&
    previousPhase !== "error"
  ) {
    console.error(`[shortcut] error_category=${shortcutErrorCategory(state.message)}`);
  }
  if (state.phase !== "idle") voiceOverlayStartPending = false;
  if (state.phase === "result" && !notchEscapeRegistered) {
    notchEscapeRegistered = globalShortcut.register("Escape", () => {
      shortcutOverlayWindow?.webContents.send("notch:dismiss-result", "escape");
    });
    if (!notchEscapeRegistered) {
      console.warn("Escape could not be registered globally to dismiss the notch result card.");
    }
  } else if (state.phase !== "result" && notchEscapeRegistered) {
    globalShortcut.unregister("Escape");
    notchEscapeRegistered = false;
  }
  const editable = state.phase === "result" && state.editable === true;
  shortcutOverlayWindow?.setFocusable(editable);
  shortcutOverlayWindow?.setIgnoreMouseEvents(!editable, { forward: true });
  if (
    (state.phase === "result" || state.phase === "error") &&
    shortcutOverlayWindow &&
    !shortcutOverlayWindow.isDestroyed()
  ) {
    positionTopMiddle(shortcutOverlayWindow);
    if (!shortcutOverlayWindow.isVisible()) shortcutOverlayWindow.showInactive();
  }
  if (activeMeetingPrompt) {
    if (shouldQueueMeetingPrompt(state.phase, voiceOverlayStartPending)) meetingPromptWindow?.hide();
    else showActiveMeetingPrompt();
  }
}

function positionMeetingPromptWindow(window: BrowserWindow): void {
  const bounds = window.getBounds();
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const workArea = cursorDisplay.workArea;
  const kind = activeMeetingPrompt?.kind ?? "detected";
  window.setBounds(computeMeetingPromptBounds(kind, bounds, workArea));
}

function createMeetingPromptWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 460,
    height: 140,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.setAlwaysOnTop(true, "screen-saver");
  meetingPromptWindow = window;
  meetingPromptWindowReady = false;
  window.once("closed", () => {
    if (meetingPromptWindow === window) {
      meetingPromptWindow = null;
      meetingPromptWindowReady = false;
    }
  });
  window.webContents.once("did-finish-load", () => {
    if (meetingPromptWindow !== window) return;
    meetingPromptWindowReady = true;
    showActiveMeetingPrompt();
  });
  window.webContents.once("did-fail-load", (_event, code, _description, _validatedUrl, isMainFrame) => {
    if (!isMainFrame) return;
    console.error(`Could not load the meeting prompt (error ${code}).`);
    if (activeMeetingPrompt?.kind === "reminder") {
      showReminderFallback(activeMeetingPrompt);
    } else if (activeMeetingPrompt?.kind === "meeting-feedback") {
      showMeetingCompletionNotification(activeMeetingPrompt);
    } else {
      meetingDetector.reportDiagnostic(
        "error",
        `Meeting prompt window failed to load (error ${code}); the prompt was not shown.`,
      );
    }
    if (meetingPromptWindow === window) {
      if (activeMeetingPrompt?.kind === "detected") meetingDetector.dismissCurrentPrompt();
      else if (activeMeetingPrompt && activeMeetingPrompt.kind !== "reminder") meetingDetector.confirmRecordingStopped();
      if (!window.isDestroyed()) window.destroy();
    }
  });
  loadRenderer(window, "/meeting-prompt");
  return window;
}

function setActiveMeetingPrompt(prompt: MeetingPrompt | null): void {
  if (
    prompt?.kind === "reminder" &&
    activeMeetingPrompt &&
    activeMeetingPrompt.kind !== "reminder"
  ) {
    queuedReminderPrompt = prompt;
    return;
  }
  if (!prompt && queuedReminderPrompt) {
    prompt = queuedReminderPrompt;
    queuedReminderPrompt = null;
  }
  activeMeetingPrompt = prompt ? { ...prompt } : null;
  if (!prompt) {
    if (meetingPromptWindow && !meetingPromptWindow.isDestroyed()) {
      if (meetingPromptWindowReady) {
        meetingPromptWindow.webContents.send("meeting-detection:prompt-changed", null);
      }
      meetingPromptWindow.hide();
    }
    return;
  }
  if (
    meetingPromptWindow &&
    !meetingPromptWindow.isDestroyed() &&
    meetingPromptWindowReady &&
    (prompt.kind === "recording" || prompt.kind === "call-ended")
  ) {
    positionMeetingPromptWindow(meetingPromptWindow);
  }
  if (shouldQueueMeetingPrompt(notchState.phase, voiceOverlayStartPending)) {
    if (prompt.kind !== "reminder") {
      meetingDetector.reportDiagnostic(
        "debug",
        voiceOverlayStartPending
          ? "Meeting prompt queued because a shortcut overlay is starting."
          : `Meeting prompt queued behind voice overlay state "${notchState.phase}".`,
      );
    }
  }
  showActiveMeetingPrompt();
}

function showActiveMeetingPrompt(): void {
  if (!activeMeetingPrompt || shouldQueueMeetingPrompt(notchState.phase, voiceOverlayStartPending)) return;
  let window = meetingPromptWindow && !meetingPromptWindow.isDestroyed()
    ? meetingPromptWindow
    : null;
  if (!window) {
    try {
      window = createMeetingPromptWindow();
    } catch {
      console.error("Could not create the meeting detection prompt.");
      if (activeMeetingPrompt.kind === "reminder") {
        showReminderFallback(activeMeetingPrompt);
      } else if (activeMeetingPrompt.kind === "meeting-feedback") {
        showMeetingCompletionNotification(activeMeetingPrompt);
      } else {
        meetingDetector.reportDiagnostic("error", "Could not create the meeting prompt window; the prompt was not shown.");
        if (activeMeetingPrompt.kind === "detected") meetingDetector.dismissCurrentPrompt();
        else meetingDetector.confirmRecordingStopped();
      }
      return;
    }
  }
  if (!meetingPromptWindowReady) {
    meetingDetector.reportDiagnostic("debug", "Meeting prompt is waiting for its window to finish loading.");
    return;
  }
  window.webContents.send("meeting-detection:prompt-changed", activeMeetingPrompt);
}

ipcMain.on("meeting-detection:prompt:size", (event, size: unknown) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (
    window !== meetingPromptWindow ||
    !window ||
    window.isDestroyed() ||
    !activeMeetingPrompt ||
    !isMeetingPromptContentSize(size)
  ) return;
  const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const bounds = computeMeetingPromptBounds(activeMeetingPrompt.kind, size, workArea);
  const currentBounds = window.getBounds();
  if (
    bounds.x !== currentBounds.x ||
    bounds.y !== currentBounds.y ||
    bounds.width !== currentBounds.width ||
    bounds.height !== currentBounds.height
  ) window.setBounds(bounds);
  if (!window.isVisible()) window.showInactive();
  if (
    activeMeetingPrompt.kind === "detected" &&
    activeDetectedSession &&
    !activeDetectedPromptShown
  ) {
    activeDetectedPromptShown = true;
    meetingDetector.reportPromptShown(activeDetectedSession);
  }
});

function isMeetingPromptContentSize(value: unknown): value is { width: number; height: number } {
  if (!value || typeof value !== "object") return false;
  const width = Reflect.get(value, "width");
  const height = Reflect.get(value, "height");
  return typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0;
}

function createMeetingDetector(
  readUsage: () => Promise<ActiveMicrophoneSession[] | {
    sessions: ActiveMicrophoneSession[];
    microphoneApps: MeetingDetectionUsageSnapshot["microphoneApps"];
    windowTitleChecks: MeetingDetectionUsageSnapshot["windowTitleChecks"];
    runningApps?: MeetingAppId[];
  }> = () => readWindowsMeetingSnapshot((level, message) => meetingDetector.reportDiagnostic(level, message)),
): MeetingDetector {
  return new MeetingDetector({
    readUsage,
    onDetected: (session) => {
      activeDetectedSessionId = session.sessionId;
      activeDetectedSession = session;
      activeDetectedPromptShown = false;
      activeMeetingAccountKey = store.getActiveAccountKey();
      setActiveMeetingPrompt({
        id: randomUUID(),
        kind: "detected",
        appId: session.appId,
        appName: session.appName,
        confidence: session.confidence,
      });
    },
    onRecordingPromptChanged: (session, kind) => {
      if (!activeMeetingPrompt || activeMeetingPrompt.kind === "reminder") return;
      setActiveMeetingPrompt({
        id: activeMeetingPrompt.id,
        kind,
        appId: session.appId,
        appName: session.appName,
        confidence: session.confidence,
      });
    },
    onPromptCleared: () => {
      activeDetectedSessionId = null;
      activeDetectedSession = null;
      activeDetectedPromptShown = false;
      activeMeetingAccountKey = null;
      setActiveMeetingPrompt(null);
    },
  });
}

function createTray() {
  trayCreationAttempted = true;
  try {
    const source = nativeImage.createFromPath(appIconPath);
    if (source.isEmpty()) throw new Error("The Voxly application icon could not be loaded.");
    const icon = nativeImage.createEmpty();
    addTrayIconRepresentations(source, icon);
    trayIconIsEmpty = icon.isEmpty();
    if (trayIconIsEmpty) throw new Error("The Voxly tray icon could not be loaded.");
    tray = new Tray(icon);
    tray.setToolTip("Voxly");
    updateTrayMenu();
    tray.on("click", showMainWindow);
  } catch (error) {
    trayCreationError = error instanceof Error ? error.message : "Unknown tray initialization error.";
    console.error("Could not create the Voxly system tray icon.", trayCreationError);
  }
}

function updateTrayMenu() {
  const shortcutLabel = getVoiceShortcutPreset(voiceShortcutPresetId).label;
  trayMenuLabels = ["Open Voxly", `Voice shortcut: ${shortcutLabel}`, "Quit Voxly"];
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: trayMenuLabels[0], click: showMainWindow },
      {
        label: trayMenuLabels[1],
        enabled: false,
      },
      { type: "separator" },
      {
        label: trayMenuLabels[2],
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
}

ipcMain.handle("app:get-version", () => app.getVersion());
ipcMain.handle("app:open-widget", createFloatingWidget);
ipcMain.handle("app:open-external", async (_event, value: string) => {
  const rawUrl = assertString(value, "external URL");
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch (error) {
    throw new Error("The external URL is invalid.", { cause: error });
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Only credential-free HTTPS links can be opened.");
  }
  const hooks = e2eTestHooks();
  if (hooks) {
    hooks.openedExternalUrls?.push(url.toString());
    return;
  }
  await shell.openExternal(url.toString());
});
ipcMain.handle("app:show-spotlight", showSpotlight);
ipcMain.handle("app:hide-shortcut-overlay", (event, _value?: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) return;
  updateNotchOverlayState({ phase: "idle" }, true);
  shortcutOverlayWindow?.webContents.send("notch:dismiss-result");
});
ipcMain.handle("voice:cancel-shortcut-session", (event, sessionId: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Shortcut cancellation is available only in the overlay.");
  }
  const id = assertString(sessionId, "session identifier");
  shortcuts.cancelActiveSession(id);
  paste.discardCapturedSelection(id);
});
ipcMain.on("notch:state", (event, value: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Notch overlay state updates are available only in the notch window.");
  }
  updateNotchOverlayState(validateNotchOverlayState(value));
});
ipcMain.on("notch:pointer-mode", (event, mode: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Notch pointer settings are available only in the notch window.");
  }
  if (mode === "copy" && notchState.phase === "result") {
    shortcutOverlayWindow?.setIgnoreMouseEvents(false);
    return;
  }
  if (mode !== "copy" && mode !== "passthrough") {
    throw new Error("The notch pointer mode is invalid.");
  }
  if (notchState.phase === "result" && notchState.editable === true) {
    shortcutOverlayWindow?.setIgnoreMouseEvents(false);
    return;
  }
  shortcutOverlayWindow?.setIgnoreMouseEvents(true, { forward: true });
});
ipcMain.handle("notch:set-editable", (event, editable: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Notch editing is available only in the shortcut overlay.");
  }
  if (typeof editable !== "boolean") throw new Error("The overlay editing state is invalid.");
  shortcutOverlayWindow?.setFocusable(editable);
  shortcutOverlayWindow?.setIgnoreMouseEvents(!editable, { forward: true });
  if (editable) {
    shortcutOverlayWindow?.show();
    shortcutOverlayWindow?.focus();
  }
});
ipcMain.on("voice:shortcut-overlay-ready", (event) => {
  if (BrowserWindow.fromWebContents(event.sender) === shortcutOverlayWindow) {
    resolveShortcutOverlayReady?.();
  }
});
ipcMain.handle("app:begin-dictation", () => {
  mainWindow?.webContents.send("voice:dictation-requested");
  showMainWindow();
  spotlightWindow?.close();
});
ipcMain.handle("app:close-spotlight", () => spotlightWindow?.close());
ipcMain.handle("app:open-conversations", async (event, value: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Opening a saved shortcut conversation is available only from its result card.");
  }
  const conversationId = assertString(value, "conversation identifier");
  const snapshot = await store.getSnapshot();
  if (!snapshot.workspace?.conversations.some((conversation) => conversation.id === conversationId)) {
    throw new Error("That shortcut conversation is no longer available.");
  }
  await createMainWindowFromSavedBounds();
  const window = mainWindow;
  if (!window || window.isDestroyed()) throw new Error("The Voxly window is not available.");
  const send = () => {
    if (mainWindow === window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send("navigation:open-conversation", conversationId);
    }
  };
  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", () => setTimeout(send, 0));
  } else {
    send();
  }
});
ipcMain.handle("app:minimize", (event) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (senderWindow === floatingWindow) floatingWindow?.hide();
  else mainWindow?.minimize();
});
ipcMain.handle("store:get-snapshot", () => store.getSnapshot());
ipcMain.handle("account:switch", async (_event, identity: unknown, expectedIdentity: unknown) => {
  const accountIdentity = parseAccountWorkspaceIdentity(identity);
  const expectedAccountIdentity = parseAccountWorkspaceIdentity(expectedIdentity);
  const snapshot = await store.switchAccount(accountIdentity, expectedAccountIdentity);
  const preferences = snapshot.workspace?.preferences;
  groq.clearAssistantRequestCache();
  groq.updatePreferences(preferences);
  meetingReminderService?.onAccountChanged();
  updateReminderSettings(preferences);
  void calendarSync?.onAccountChanged();
  applyNativeTheme(preferences?.theme ?? "light");
  updateNotchSettingsForAccount(
    preferences ? toNotchSettings(preferences) : { ...DEFAULT_NOTCH_SETTINGS },
  );
  const payload = { identity: accountIdentity, snapshot };
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send("account:changed", payload);
  }
  return snapshot;
});
ipcMain.handle("store:save-workspace", async (event, workspace: WorkspaceState) => {
  if (!isWorkspaceState(workspace)) throw new Error("The workspace data is invalid.");
  await store.saveWorkspace(workspace);
  groq.updatePreferences(workspace.preferences);
  updateReminderSettings(workspace.preferences);
  applyNativeTheme(workspace.preferences.theme);
  await applyNotchSettings(toNotchSettings(workspace.preferences));
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  for (const window of BrowserWindow.getAllWindows()) {
    if (window !== senderWindow && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send("workspace:preferences-changed", workspace.preferences);
    }
  }
});
ipcMain.handle("contacts:list", (event) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Contacts are available only in the main Voxly window.");
  }
  return store.getContacts(store.getActiveAccountKey());
});
ipcMain.handle("contacts:save", (event, contact: Contact) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Contacts are available only in the main Voxly window.");
  }
  return store.saveContact(contact, store.getActiveAccountKey());
});
ipcMain.handle("contacts:delete", (event, contactId: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Contacts are available only in the main Voxly window.");
  }
  return store.deleteContact(assertString(contactId, "contact identifier"), store.getActiveAccountKey());
});
ipcMain.handle("guides:get-progress", (event) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Guides are available only in the main Voxly window.");
  }
  return store.getGuideProgress(store.getActiveAccountKey());
});
ipcMain.handle("guides:set-step", (event, guideId: unknown, stepId: unknown, completed: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Guides are available only in the main Voxly window.");
  }
  if (typeof completed !== "boolean") throw new Error("The guide completion state is invalid.");
  return store.setGuideStepCompleted(
    assertString(guideId, "guide identifier"),
    assertString(stepId, "step identifier"),
    completed,
    store.getActiveAccountKey(),
  );
});
ipcMain.handle("guides:reset", (event, guideId: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Guides are available only in the main Voxly window.");
  }
  return store.resetGuideProgress(assertString(guideId, "guide identifier"), store.getActiveAccountKey());
});
ipcMain.handle("store:append-history", async (_event, entry: HistoryEntry, identity: unknown) => {
  if (!isHistoryEntry(entry)) throw new Error("The history entry is invalid.");
  const accountIdentity = parseAccountWorkspaceIdentity(identity);
  if (!accountIdentity) throw new Error("Sign in before saving account history.");
  await store.appendHistoryForAccount(entry, accountIdentity);
  broadcastHistoryChanged({ source: "history-entry" });
});
ipcMain.handle("store:clear-history", async (_event, filter: HistoryFilter, identity: unknown) => {
  if (filter !== "all" && filter !== "assistant" && filter !== "meeting") {
    throw new Error("The history filter is invalid.");
  }
  const accountIdentity = parseAccountWorkspaceIdentity(identity);
  if (!accountIdentity) throw new Error("Sign in before clearing account history.");
  await store.clearHistory(filter, accountIdentity);
});
ipcMain.handle("mcp:list-servers", () => mcp.listServers());
ipcMain.handle("mcp:add-server", (_event, server: McpServerInput) => {
  if (!isMcpServerInput(server)) throw new Error("The MCP server configuration is invalid.");
  return mcp.addServer(server);
});
ipcMain.handle("mcp:connect-server", async (_event, id: string) => {
  const serverId = assertString(id, "MCP server identifier");
  const server = (await mcp.listServers()).find((item) => item.id === serverId);
  if (!server) throw new Error("The configured MCP server was not found.");
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Connect to MCP server?",
    message: `Allow "${server.name}" to start?`,
    detail: `This runs the configured local command:\n${server.command} ${server.args.join(" ")}\n\nOnly connect to MCP servers you trust.`,
    buttons: ["Connect", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) return null;
  return mcp.connectServer(serverId);
});
ipcMain.handle("mcp:disconnect-server", (_event, id: string) => {
  return mcp.disconnectServer(assertString(id, "MCP server identifier"));
});
ipcMain.handle("mcp:remove-server", (_event, id: string) => {
  return mcp.removeServer(assertString(id, "MCP server identifier"));
});
ipcMain.handle("mcp:configure-official-servers", () => mcp.configureOfficialServers());
ipcMain.handle("auth:get-session", () => googleAuth.getSession());
ipcMain.handle("auth:google:connect", async () => {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Sign in with Google?",
    message: "Allow Voxly to use your Google account to sign in?",
    detail: "This sign-in requests only your Google identity and verified email. Voxly stores session tokens encrypted in its local SQLite database.",
    buttons: ["Continue in browser", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) return null;
  return googleAuth.connect();
});
ipcMain.handle("auth:sign-out", () => googleAuth.signOut());
ipcMain.handle("google:get-status", () => currentGoogleStatus());
ipcMain.handle("google:connect", async () => {
  const hooks = e2eTestHooks();
  if (hooks?.setGoogleConnected) {
    hooks.setGoogleConnected(true);
    const status = await currentGoogleStatus();
    if (status.connected && status.calendarEnabled) void calendarSync.onGoogleConnected();
    return status;
  }
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Connect Google account?",
    message: "Allow Voxly to read your Google Calendar and Gmail?",
    detail: "Voxly will request read-only Calendar access and Gmail read/compose access. It will never send an email or modify Calendar events automatically.",
    buttons: ["Continue in browser", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) return currentGoogleStatus();
  const status = await google.connect();
  if (status.connected && status.calendarEnabled) void calendarSync.onGoogleConnected();
  return status;
});
ipcMain.handle("google:disconnect", async () => {
  await calendarSync.onGoogleDisconnected();
  meetingReminderService.onAccountChanged();
  const hooks = e2eTestHooks();
  if (hooks?.setGoogleConnected) {
    hooks.setGoogleConnected(false);
    return currentGoogleStatus();
  }
  return google.disconnect();
});
ipcMain.handle("google:calendar:state", (event) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Calendar events are available only in the main Voxly window.");
  }
  return calendarSync.getState();
});
ipcMain.handle("google:calendar:list", (event) => {
  if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
    throw new Error("Calendar refresh is available only in the main Voxly window.");
  }
  return calendarSync.refreshNow("manual");
});
ipcMain.on("calendar:online", (event) => {
  if (BrowserWindow.fromWebContents(event.sender) === mainWindow) {
    calendarSync?.onNetworkOnline();
  }
});
ipcMain.handle("google:gmail:list", async (_event, query: string | undefined) => {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "question",
    title: "Read Gmail?",
    message: "Send a Gmail read request to Google?",
    detail: "Voxly will read thread metadata and snippets. Selected thread content is only used after your explicit Gmail read action.",
    buttons: ["Read Gmail", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) throw new Error("Gmail reading was cancelled.");
  return google.listGmailThreads(typeof query === "string" ? query : "in:inbox");
});
ipcMain.handle("google:gmail:read-thread", async (_event, threadId: string) => {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  const safeThreadId = assertString(threadId, "Gmail thread identifier");
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "question",
    title: "Read this Gmail thread?",
    message: "Send a Gmail request to read the selected thread?",
    detail: "Voxly will retrieve the thread's plain-text message bodies for display. It will not send or modify any email.",
    buttons: ["Read thread", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) throw new Error("Gmail thread reading was cancelled.");
  return google.readGmailThread(safeThreadId);
});
ipcMain.handle("google:gmail:draft-reply", async (_event, threadId: string, body: string) => {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  if (typeof threadId !== "string" || typeof body !== "string") {
    throw new Error("Gmail draft details are invalid.");
  }
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Create Gmail draft?",
    message: "Create a draft reply in Gmail?",
    detail: "Voxly will send the selected reply text to Google only as a draft. No email will be sent automatically.",
    buttons: ["Create draft", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) throw new Error("Gmail draft creation was cancelled.");
  return google.draftReply(threadId, body);
});
ipcMain.handle("google:gmail:create-from-prompt", async (_event, prompt: unknown) => {
  const request = assertString(prompt, "email request").trim();
  if (!request || request.length > 12_000) {
    throw new Error("The email request must contain 1–12,000 characters.");
  }
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  const accountKey = store.getActiveAccountKey();
  if (!accountKey) throw new Error("Sign in before creating account history.");
  const status = await currentGoogleStatus();
  if (!status.connected || !status.gmailEnabled) {
    throw new Error("Connect Gmail with compose access before creating an email draft.");
  }

  const email = await groq.composeEmailDraft(
    request,
    store.getActiveAccountEmail() ?? "",
    false,
    store.getActiveProfileName(),
    accountKey,
  );
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Create Gmail draft?",
    message: "Create this email as a Gmail draft?",
    detail: `To: ${email.to || "(not specified)"}\nSubject: ${email.subject}\n\n${email.body}`,
    buttons: ["Create draft", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) {
    return { email, draftId: null, cancelled: true };
  }

  if (store.getActiveAccountKey() !== accountKey) {
    throw new Error("The active account changed while composing the Gmail draft. Try again.");
  }
  const gmailDraft = await createGoogleDraft(email);
  const createdAt = new Date().toISOString();
  const outputText = formatEmailDraft(email.to, email.subject, email.body);
  const historyEntry: HistoryEntry = {
    id: `history-${randomUUID()}`,
    mode: "assistant",
    title: `Gmail draft: ${email.subject}`,
    inputText: request,
    outputText,
    createdAt,
    durationSeconds: 0,
    wordCount: outputText.trim().split(/\s+/).filter(Boolean).length,
  };
  await store.appendHistory(historyEntry, accountKey);
  broadcastHistoryChanged({ source: "gmail-draft" });
  return { email, draftId: gmailDraft.id, cancelled: false };
});
ipcMain.handle("google:gmail:create-from-email", async (_event, value: unknown) => {
  if (!isGmailEmailDraft(value)) throw new Error("The email draft fields are invalid.");
  const senderWindow = BrowserWindow.fromWebContents(_event.sender);
  if (senderWindow !== mainWindow && senderWindow !== shortcutOverlayWindow) {
    throw new Error("Email draft creation is available only in the main window or shortcut overlay.");
  }
  const ownerWindow = senderWindow === shortcutOverlayWindow ? senderWindow : mainWindow;
  if (!ownerWindow || ownerWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
  const accountKey = store.getActiveAccountKey();
  const accountEmail = store.getActiveAccountEmail()?.toLowerCase() ?? "";
  if (!accountKey) throw new Error("Sign in before creating account history.");
  if (value.to.split(/[;,]/).some((item) => item.trim().toLowerCase() === accountEmail && accountEmail)) {
    throw new Error("The signed-in account cannot be used as the email recipient.");
  }
  const status = await currentGoogleStatus();
  if (!status.connected || !status.gmailEnabled) {
    throw new Error("Connect Gmail with compose access before creating an email draft.");
  }
  const result = await createGmailDraftAfterConfirmation(
    value,
    async (email) => {
      const confirmation = await dialog.showMessageBox(ownerWindow, {
        type: "warning",
        title: "Create Gmail draft?",
        message: "Create this email as a Gmail draft?",
        detail: `To: ${email.to || "(not specified)"}\nSubject: ${email.subject}\n\n${email.body}\n\nVoxly will save a draft only. It will not send or modify any email.`,
        buttons: ["Create draft", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      return confirmation.response === 0;
    },
    async (email) => {
      if (store.getActiveAccountKey() !== accountKey) {
        throw new Error("The active account changed while confirming the Gmail draft.");
      }
      return createGoogleDraft(email);
    },
  );
  if (!result.cancelled) {
    const outputText = formatEmailDraft(value.to, value.subject, value.body);
    const historyEntry: HistoryEntry = {
      id: `history-${randomUUID()}`,
      mode: "assistant",
      title: `Gmail draft: ${value.subject}`,
      inputText: outputText,
      outputText,
      createdAt: new Date().toISOString(),
      durationSeconds: 0,
      wordCount: outputText.trim().split(/\s+/).filter(Boolean).length,
    };
    await store.appendHistory(historyEntry, accountKey);
    broadcastHistoryChanged({ source: "gmail-draft" });
  }
  return result;
});
ipcMain.handle("google:gmail:retry-auto-draft", async (event, sessionId: unknown, value: unknown, grantConsent: unknown = false) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    return { ok: false as const, code: "draft_failed" as const, message: "The Gmail draft could not be retried." };
  }
  const id = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!id || !isGmailEmailDraft(value)) {
    return { ok: false as const, code: "draft_failed" as const, message: "The Gmail draft details are invalid." };
  }
  const accountKey = shortcutSessionAccounts.get(id);
  if (!accountKey || store.getActiveAccountKey() !== accountKey) {
    return { ok: false as const, code: "draft_failed" as const, message: "The active account changed. Start a new email request." };
  }
  const preferences = (await store.getSnapshot()).workspace?.preferences;
  const isFirstTimeConsentGrant = grantConsent === true && !preferences?.gmailAutoDraftConsentGranted;
  if (!preferences?.gmailAutoDraftConsentGranted && grantConsent !== true) {
    return { ok: false as const, code: "draft_failed" as const, message: "Confirm Gmail draft consent in Settings before retrying." };
  }
  const status = await currentGoogleStatus();
  if (!status.connected || !status.gmailEnabled) {
    const failure = gmailDraftFailure(new Error(status.reconnectNeeded ? "invalid_grant" : "gmail_unavailable"), status.reconnectNeeded);
    return {
      ok: false as const,
      code: failure.reconnectNeeded ? "gmail_reconnect" as const : "gmail_unavailable" as const,
      message: failure.message,
    };
  }
  try {
    const email = { to: value.to, subject: value.subject, body: value.body };
    const runner = isFirstTimeConsentGrant ? automaticGmailDraftOperations : retryGmailDraftOperations;
    const saved = await runner.run(id, () => createGoogleDraft(email));
    return {
      ok: true as const,
      result: {
        ...saved,
        accountEmail: saved.accountEmail ?? status.accountEmail ?? null,
      },
    };
  } catch (error) {
    const latestStatus = await currentGoogleStatus().catch(() => null);
    const failure = gmailDraftFailure(error, latestStatus?.reconnectNeeded === true);
    return {
      ok: false as const,
      code: failure.reconnectNeeded ? "gmail_reconnect" as const : "draft_failed" as const,
      message: failure.message,
    };
  }
});
ipcMain.handle(
  "mcp:call-tool",
  async (_event, serverId: string, toolName: string, arguments_: Record<string, unknown>) => {
    const safeServerId = assertString(serverId, "MCP server identifier");
    const safeToolName = assertString(toolName, "MCP tool name");
    if (!isPlainObject(arguments_)) throw new Error("MCP tool arguments must be a JSON object.");
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The Voxly window is not available.");
    const server = (await mcp.listServers()).find((item) => item.id === safeServerId);
    if (!server) throw new Error("The configured MCP server was not found.");
    const argsPreview = JSON.stringify(arguments_, null, 2).slice(0, 3_000);
    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Run MCP tool?",
      message: `Run "${safeToolName}" on "${server.name}"?`,
      detail: `The tool may read or change data in connected services.\n\nArguments:\n${argsPreview}`,
      buttons: ["Run tool", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (confirmation.response !== 0) {
      return { text: "The tool call was cancelled.", isError: false, cancelled: true };
    }
    return mcp.callTool(safeServerId, safeToolName, arguments_);
  },
);
ipcMain.handle(
  "assistant:conversation-reply",
  async (_event, messages: ConversationMessage[]) => {
    if (!isConversationMessages(messages)) {
      throw new Error("The conversation messages are invalid.");
    }
    const catalog = await mcp.getConnectedToolCatalog();
    if (catalog.length === 0) {
      return groq.generateConversationReply(messages);
    }
    return groq.generateConversationReplyWithTools(
      messages,
      catalog.map(({ functionName, tool }) => ({
        type: "function",
        function: {
          name: functionName,
          description: tool.description || `MCP tool ${functionName}`,
          parameters: tool.inputSchema,
        },
      })),
      async (functionName, arguments_) => {
        const entry = catalog.find((candidate) => candidate.functionName === functionName);
        if (!entry) {
          return { text: "The requested MCP tool was not found.", isError: true };
        }
        if (!mainWindow || mainWindow.isDestroyed()) {
          return { text: "The Voxly window is not available.", isError: true };
        }
        const argsPreview = JSON.stringify(arguments_, null, 2).slice(0, 3_000);
        const mutating = entry.tool.annotations?.readOnlyHint === false ||
          entry.tool.annotations?.destructiveHint === true;
        const confirmation = await dialog.showMessageBox(mainWindow, {
          type: mutating ? "warning" : "question",
          title: mutating ? "Approve MCP write operation?" : "Run MCP tool?",
          message: mutating
            ? `Allow "${entry.tool.name}" to modify data through "${entry.serverName}"?`
            : `Run "${entry.tool.name}" on "${entry.serverName}"?`,
          detail: `Arguments:\n${argsPreview}\n\nVoxly sends these arguments only to the selected local MCP server.`,
          buttons: mutating ? ["Approve write", "Cancel"] : ["Run tool", "Cancel"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (confirmation.response !== 0) {
          return { text: "The MCP tool call was cancelled.", isError: false, cancelled: true };
        }
        return mcp.callTool(entry.serverId, entry.tool.name, arguments_);
      },
    );
  },
);
function releaseAudioCaptureOwner(ownerId: number): void {
  audioCaptureRegistry.releaseOwner(ownerId, (id) => groq.cancelAudioSession(id));
  for (const [reservationId, reservationOwner] of activeAudioCueOwners) {
    if (reservationOwner === ownerId) activeAudioCueOwners.delete(reservationId);
  }
  if (activeAudioCueOwners.size === 0) {
    for (const resolve of audioCueWaiters) resolve();
    audioCueWaiters.clear();
  }
}

function observeAudioCaptureOwner(window: BrowserWindow): void {
  const contents = window.webContents;
  if (observedAudioOwners.has(contents)) return;
  observedAudioOwners.add(contents);
  const release = () => releaseAudioCaptureOwner(contents.id);
  contents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) release();
  });
  contents.on("render-process-gone", release);
  contents.once("destroyed", release);
}

async function waitForAudioCues(): Promise<void> {
  pendingAudioCaptureStarts += 1;
  try {
    while (activeAudioCueOwners.size > 0) {
      await new Promise<void>((resolve) => audioCueWaiters.add(resolve));
    }
  } finally {
    pendingAudioCaptureStarts -= 1;
  }
}

function audioOwnerFor(window: BrowserWindow): { id: number; isDestroyed: () => boolean } {
  return {
    id: window.webContents.id,
    isDestroyed: () => window.isDestroyed() || window.webContents.isDestroyed(),
  };
}

ipcMain.handle(
  "audio:begin-session",
  async (event, sessionId: unknown, meetingSession: unknown): Promise<AudioCaptureResult> => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (
      !isVoxlyWindow(senderWindow) ||
      typeof sessionId !== "string" ||
      (meetingSession !== undefined && typeof meetingSession !== "boolean")
    ) return { ok: false, code: "invalid_capture" };
    const id = sessionId;
    const owner = audioOwnerFor(senderWindow);
    try {
      if (meetingSession === true) {
        const workspace = (await store.getSnapshot()).workspace;
        if (!workspace?.preferences.meetingRecordingConsentGranted) {
          return { ok: false, code: "consent_required" };
        }
      }
      observeAudioCaptureOwner(senderWindow);
      if (
        !audioCaptureRegistry.hasSession(id) &&
        audioCaptureRegistry.hasActiveCapture((captureId) => groq.cancelAudioSession(captureId))
      ) {
        return { ok: false, code: "capture_busy" };
      }
      await waitForAudioCues();
      if (owner.isDestroyed()) return { ok: false, code: "invalid_capture" };
      if (
        !audioCaptureRegistry.hasSession(id) &&
        groq.getAudioSessionAccountKey(id) !== undefined
      ) {
        groq.cancelAudioSession(id);
      }
      const result = audioCaptureRegistry.begin(
        id,
        owner,
        (captureId) => groq.beginAudioSession(captureId),
        (captureId) => groq.cancelAudioSession(captureId),
      );
      if (!result.ok || result.reused) return result;
      if (senderWindow === mainWindow && !e2eTestHooks()) {
        try {
          await paste.captureForegroundTarget(id);
        } catch {
          audioCaptureRegistry.release(id, owner.id, (captureId) => groq.cancelAudioSession(captureId));
          console.warn("Could not prepare the capture target (capture_start_failed).");
          return { ok: false, code: "capture_start_failed" };
        }
      }
      return result;
    } catch {
      audioCaptureRegistry.release(id, owner.id, (captureId) => groq.cancelAudioSession(captureId));
      console.warn("Could not begin capture (capture_start_failed).");
      return { ok: false, code: "capture_start_failed" };
    }
  },
);
function isVoxlyWindow(window: BrowserWindow | null): window is BrowserWindow {
  return Boolean(
    window &&
    [mainWindow, floatingWindow, spotlightWindow, shortcutOverlayWindow, meetingPromptWindow].includes(window),
  );
}
ipcMain.handle("audio:set-capture-active", async (event, sessionId: unknown, active: unknown): Promise<AudioCaptureResult> => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!isVoxlyWindow(senderWindow) || typeof sessionId !== "string" || typeof active !== "boolean") {
    return { ok: false, code: "invalid_capture" };
  }
  observeAudioCaptureOwner(senderWindow);
  const owner = audioOwnerFor(senderWindow);
  if (!active) {
    audioCaptureRegistry.release(sessionId, owner.id, (id) => groq.cancelAudioSession(id));
    return { ok: true, reused: false };
  }
  await waitForAudioCues();
  if (owner.isDestroyed()) return { ok: false, code: "invalid_capture" };
  return audioCaptureRegistry.reserve(sessionId, owner, (id) => groq.cancelAudioSession(id));
});
ipcMain.handle("audio:reserve-cue", (event) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!isVoxlyWindow(senderWindow)) return null;
  observeAudioCaptureOwner(senderWindow);
  if (
    audioCaptureRegistry.hasActiveCapture((id) => groq.cancelAudioSession(id)) ||
    pendingAudioCaptureStarts > 0
  ) return null;
  const reservationId = randomUUID();
  activeAudioCueOwners.set(reservationId, senderWindow.webContents.id);
  return reservationId;
});
ipcMain.handle("audio:release-cue", (event, reservationId: unknown) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!isVoxlyWindow(senderWindow) || typeof reservationId !== "string") return;
  if (activeAudioCueOwners.get(reservationId) !== senderWindow.webContents.id) return;
  activeAudioCueOwners.delete(reservationId);
  if (activeAudioCueOwners.size === 0) {
    for (const resolve of audioCueWaiters) resolve();
    audioCueWaiters.clear();
  }
});
ipcMain.handle(
  "audio:append-segment",
  (_event, sessionId: string, segment: AudioSegment) => {
    if (
      !segment ||
      !(segment.bytes instanceof Uint8Array) ||
      typeof segment.mimeType !== "string" ||
      (segment.durationMs !== undefined &&
        (typeof segment.durationMs !== "number" || !Number.isFinite(segment.durationMs) || segment.durationMs < 0)) ||
      (segment.rms !== undefined &&
        (typeof segment.rms !== "number" || !Number.isFinite(segment.rms) || segment.rms < 0 || segment.rms > 1)) ||
      (segment.peak !== undefined &&
        (typeof segment.peak !== "number" || !Number.isFinite(segment.peak) || segment.peak < 0 || segment.peak > 1))
    ) {
      throw new Error("The audio segment is invalid.");
    }
    groq.appendAudioSegment(assertString(sessionId, "session identifier"), segment);
  },
);
ipcMain.handle("audio:cancel-session", (event, sessionId: unknown) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!isVoxlyWindow(senderWindow) || typeof sessionId !== "string") return;
  audioCaptureRegistry.release(
    sessionId,
    senderWindow.webContents.id,
    (id) => groq.cancelAudioSession(id),
  );
});
ipcMain.handle("audio:process-voice-session", async (event, sessionId: string, mode: VoiceProcessingMode) => {
  if (mode !== "dictation" && mode !== "assistant" && mode !== "prompt" &&
      mode !== "shortcut" && mode !== "selection-rewrite") {
    throw new Error("The voice mode is invalid.");
  }
  const id = assertString(sessionId, "session identifier");
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!isVoxlyWindow(senderWindow)) {
    throw new Error("Audio processing is available only to Voxly windows.");
  }
  audioCaptureRegistry.release(id, senderWindow.webContents.id);
  const sessionAccountKey = groq.getAudioSessionAccountKey(id) ?? null;
  const workspaceAtStart = mode === "shortcut" ? (await store.getSnapshot()).workspace : null;
  if (mode === "selection-rewrite" && senderWindow !== shortcutOverlayWindow) {
    throw new Error("Selection rewrite is available only through the shortcut overlay.");
  }
  const onAssistantToken = mode === "shortcut" && senderWindow === shortcutOverlayWindow
    ? (token: string) => {
        if (!event.sender.isDestroyed()) event.sender.send("audio:assistant-token", id, token);
      }
    : undefined;
  const context = mode === "selection-rewrite"
    ? {
        selectedText: e2eTestHooks()?.selectionText ??
          await paste.getCapturedSelection(id),
        appContext: (await store.getSnapshot()).workspace?.preferences.appAwareToneEnabled === false
          ? null
          : e2eTestHooks()?.pasteTargetApp
            ? { appName: e2eTestHooks()?.pasteTargetApp ?? "Notepad", category: "other" as const }
            : paste.getCapturedAppContext(id),
        beforeSelectionRewrite: async (): Promise<boolean> =>
          (await store.getSnapshot()).workspace?.preferences.rewriteSelectionConsentGranted === true,
        getCapabilities: async (): Promise<AssistantCapabilityState> => {
          const [snapshot, status] = await Promise.all([store.getSnapshot(), google.getStatus()]);
          return {
            meetingDetectionEnabled: snapshot.workspace?.preferences.meetingDetectionEnabled === true,
            calendarConnected: status.connected && status.calendarEnabled,
            gmailConnected: status.connected && status.gmailEnabled,
            googleReconnectNeeded: status.reconnectNeeded,
          };
        },
      }
    : mode === "shortcut" || mode === "assistant" || mode === "prompt"
      ? {
          appContext: (await store.getSnapshot()).workspace?.preferences.appAwareToneEnabled === false
            ? null
            : paste.getCapturedAppContext(id),
          getCapabilities: async (): Promise<AssistantCapabilityState> => {
            const [snapshot, status] = await Promise.all([store.getSnapshot(), google.getStatus()]);
            return {
              meetingDetectionEnabled: snapshot.workspace?.preferences.meetingDetectionEnabled === true,
              calendarConnected: status.connected && status.calendarEnabled,
              gmailConnected: status.connected && status.gmailEnabled,
              googleReconnectNeeded: status.reconnectNeeded,
            };
          },
        }
      : {};
  const result = await groq.processVoiceSession(id, mode, onAssistantToken, context);
  if (mode === "shortcut" && sessionAccountKey) shortcutSessionAccounts.set(id, sessionAccountKey);
  if (
    mode === "shortcut" &&
    result.mode === "assistant" &&
    result.assistantResult &&
    result.assistantResult.intent !== "greeting" &&
    sessionAccountKey
  ) {
    const conversationId = `shortcut-${id}`;
    const title = result.inputText.slice(0, 42);
    const conversation: Conversation = {
      id: conversationId,
      title,
      updatedAt: result.createdAt,
      messages: [
        {
          id: `${conversationId}-user`,
          role: "user",
          content: result.inputText,
          createdAt: result.createdAt,
        },
        {
          id: `${conversationId}-assistant`,
          role: "assistant",
          content: result.outputText,
          createdAt: result.createdAt,
        },
      ],
    };
    await store.saveShortcutAssistantConversation(conversation, sessionAccountKey);
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send("workspace:shortcut-conversation-saved", conversation);
      }
    }
  }
  const emailDraft = result.assistantResult?.email;
  if (mode === "shortcut" && emailDraft) {
    if (emailDraft.compositionError) {
      emailDraft.gmailDraftSkipReason = "Auto-draft skipped: could not write the email body.";
    } else if (sessionAccountKey) {
      const accountKey = sessionAccountKey;
      const status = await currentGoogleStatus().catch(() => null);
      if (!status) {
        emailDraft.gmailDraftSkipReason = "Auto-draft skipped: could not read Google status.";
      } else if (status.reconnectNeeded) {
        emailDraft.gmailReconnectNeeded = true;
        emailDraft.gmailDraftError = "Google access expired. Reconnect Google in Settings.";
        emailDraft.gmailDraftSkipReason = "Reconnect Google in Settings to save drafts.";
      } else if (!status.connected) {
        emailDraft.gmailDraftSkipReason = "Connect Google to save drafts.";
      } else if (!status.gmailEnabled) {
        emailDraft.gmailReconnectNeeded = true;
        emailDraft.gmailDraftError = "Reconnect Google and allow Gmail access";
        emailDraft.gmailDraftSkipReason = "Reconnect Google and allow Gmail access";
      } else if (workspaceAtStart?.preferences.gmailAutoDraftConsentGranted !== true) {
        emailDraft.gmailDraftSkipReason = workspaceAtStart?.preferences.gmailAutoDraftConsentDeclined
          ? "Auto-draft off: Gmail draft consent declined."
          : "Confirm Gmail draft consent to save drafts automatically.";
      } else if (workspaceAtStart.preferences.autoCreateGmailDraft !== true) {
        emailDraft.gmailDraftSkipReason = "Auto-draft is off in Settings.";
      } else {
        try {
          if (store.getActiveAccountKey() !== accountKey) throw new Error("account_changed");
          const saved = await automaticGmailDraftOperations.run(id, async () => {
            if (store.getActiveAccountKey() !== accountKey) throw new Error("account_changed");
            return createGoogleDraft(emailDraft);
          });
          if (!saved.id) {
            throw new Error("Gmail draft verification did not confirm a draft ID.");
          }
          emailDraft.gmailDraftId = saved.id;
          emailDraft.gmailAccountEmail = saved.accountEmail ?? status.accountEmail ?? undefined;
          emailDraft.gmailDraftError = undefined;
          emailDraft.gmailDraftSkipReason = undefined;
          emailDraft.gmailReconnectNeeded = false;
        } catch (error) {
          const latestStatus = await currentGoogleStatus().catch(() => null);
          const failure = gmailDraftFailure(error, latestStatus?.reconnectNeeded === true);
          emailDraft.gmailDraftError = failure.message;
          emailDraft.gmailReconnectNeeded = failure.reconnectNeeded;
        }
      }
    }
  }
  return result;
});
ipcMain.handle("assistant:regenerate-result", (event, sessionId: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Assistant result regeneration is available only in the shortcut overlay.");
  }
  return groq.regenerateAssistantResult(assertString(sessionId, "session identifier"));
});
ipcMain.handle("paste:capture-selection", async (event, sessionId: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Selection capture is available only in the shortcut overlay.");
  }
  const id = assertString(sessionId, "session identifier");
  const hooks = e2eTestHooks();
  if (hooks) {
    return {
      selectedText: hooks.selectionText ?? "",
      appContext: hooks.pasteTargetApp
        ? { appName: hooks.pasteTargetApp, category: "other" as const }
        : null,
    };
  }
  const selectedText = await paste.captureSelectedText(id);
  return { selectedText, appContext: paste.getCapturedAppContext(id) };
});
ipcMain.handle("assistant:selection-rewrite-consent", async (event, sessionId: unknown, selectedText: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    throw new Error("Selection rewrite approval is available only in the shortcut overlay.");
  }
  const id = assertString(sessionId, "session identifier");
  const selection = assertString(selectedText, "selected text");
  if (selection.length === 0 || selection.length > 50_000 || await paste.peekCapturedSelection(id) !== selection) {
    throw new Error("The selected text changed. Capture it again before rewriting.");
  }
  const snapshot = await store.getSnapshot();
  const preferences = snapshot.workspace?.preferences;
  if (!preferences) throw new Error("Sign in before using selection rewrite.");
  if (preferences.rewriteSelectionConsentGranted) return true;
  if (!shortcutOverlayWindow || shortcutOverlayWindow.isDestroyed()) {
    throw new Error("The shortcut overlay is not available.");
  }
  const appContext = paste.getCapturedAppContext(id);
  const appContextNote = preferences.appAwareToneEnabled && appContext
    ? `\n\nVoxly will also include the active app name and category: ${appContext.appName} (${appContext.category}).`
    : "";
  const confirmation = await dialog.showMessageBox(shortcutOverlayWindow, {
    type: "warning",
    title: "Approve selection rewrite?",
    message: "Voxly will send the selected text and your spoken instruction to Groq.",
    detail: `The microphone recording will be sent to Groq for transcription. The transcribed instruction and this selected text will be sent to Groq to create a rewrite.${appContextNote}\n\nSelected text:\n${selection}`,
    buttons: ["Approve and continue", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) return false;
  const workspace = snapshot.workspace;
  if (!workspace) throw new Error("The active workspace is unavailable.");
  const updatedWorkspace = {
    ...workspace,
    preferences: { ...preferences, rewriteSelectionConsentGranted: true },
  };
  await store.saveWorkspace(updatedWorkspace);
  groq.updatePreferences(updatedWorkspace.preferences);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("settings:rewrite-selection-consent-changed", true);
  }
  return true;
});
ipcMain.handle(
  "meetings:process-session",
  async (
    event,
    sessionId: string,
    meeting: { id: string; title: string; durationSeconds: number; includeDesktopAudio?: boolean },
  ): Promise<MeetingProcessingResponse> => {
    const id = typeof sessionId === "string" ? sessionId : "";
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (
      !meeting ||
      typeof meeting.id !== "string" ||
      typeof meeting.title !== "string" ||
      !Number.isFinite(meeting.durationSeconds) ||
      meeting.durationSeconds < 0 ||
      (meeting.includeDesktopAudio !== undefined && typeof meeting.includeDesktopAudio !== "boolean")
    ) return { ok: false, code: "processing_failed" };
    if (!isVoxlyWindow(senderWindow)) {
      return { ok: false, code: "capture_unavailable" };
    }
    if (!audioCaptureRegistry.owns(id, senderWindow.webContents.id)) {
      return { ok: false, code: "capture_unavailable" };
    }
    audioCaptureRegistry.release(id, senderWindow.webContents.id);
    try {
      const result = await processMeetingAfterStop(
        () => groq.processMeetingSession(id, meeting),
        (completed) => {
          setMeetingCompletionFeedback(
            meeting.id,
            "ready",
            completed.summary.title,
          );
        },
      );
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("meetings:changed");
      return result;
    } catch {
      setMeetingCompletionFeedback(
        meeting.id,
        "failed",
        meetingCompletionCards.get(meeting.id)?.title ?? meeting.title,
      );
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("meetings:changed");
      console.warn("Meeting processing failed (processing_failed).");
      return { ok: false, code: "processing_failed" };
    } finally {
      activeMeetingProcessing.delete(meeting.id);
    }
  },
);
ipcMain.handle("paste:text", (_event, sessionId: string, text: string) => {
  const hooks = e2eTestHooks();
  if (hooks?.mockPasteResult) return hooks.mockPasteResult(sessionId, text, false);
  return paste.pasteText(
    assertString(sessionId, "session identifier"),
    assertString(text, "text"),
  );
});
ipcMain.handle("paste:auto-insert-shortcut-result", async (event, sessionId: unknown, text: unknown, kind?: unknown) => {
  if (BrowserWindow.fromWebContents(event.sender) !== shortcutOverlayWindow) {
    return skippedShortcutInsert("The shortcut result could not be inserted.");
  }
  const id = assertString(sessionId, "session identifier");
  const value = assertString(text, "text");
  if (kind !== undefined && kind !== "prompt") return skippedShortcutInsert("The shortcut result could not be inserted.");
  const preferences = (await store.getSnapshot()).workspace?.preferences;
  if (!preferences) return skippedShortcutInsert("Sign in before inserting a shortcut result.");
  const autoInsertEnabled = kind === "prompt"
    ? preferences.promptResultsAutoInsert ?? false
    : preferences.insertResultsAutomatically ?? true;
  if (decideShortcutAutoInsert(autoInsertEnabled, value) === "skip") {
    return skippedShortcutInsert(
      !value.trim()
        ? "There is no result to insert."
        : kind === "prompt"
          ? "Prompt ready. Use Paste here or Copy."
          : "Automatic insertion is turned off. Use Copy when you are ready.",
    );
  }
  return shortcutAutoInsertOperations.run(id, async () => {
    const hooks = e2eTestHooks();
    if (hooks?.mockPasteResult) return hooks.mockPasteResult(id, value, true);
    try {
      return await paste.autoInsertShortcutResult(id, value, true);
    } catch {
      return skippedShortcutInsert("The result could not be inserted or copied. Use Copy from the card.");
    }
  });
});
ipcMain.handle("paste:copy-text", (_event, text) => {
  const value = assertString(text, "text");
  const hooks = e2eTestHooks();
  if (hooks?.mockCopyText) return hooks.mockCopyText(value);
  return paste.copyText(value);
});
ipcMain.handle("paste:foreground-app", () => {
  const hooks = e2eTestHooks();
  return hooks ? hooks.pasteTargetApp ?? null : paste.getForegroundAppName();
});
ipcMain.handle("settings:set-launch-at-login", (_event, enabled: boolean) => {
  app.setLoginItemSettings({ openAtLogin: enabled });
});
ipcMain.handle("settings:set-close-to-tray", (_event, enabled: boolean) => {
  closeToTray = enabled;
});
ipcMain.handle(
  "settings:set-shortcut-preferences",
  async (
    _event,
    enabled: boolean,
    mode: "hold" | "toggle",
    presetId: unknown,
    rewriteAccelerator: string,
  ) => {
    if (typeof enabled !== "boolean") throw new Error("The hold-to-talk setting is invalid.");
    if (mode !== "hold" && mode !== "toggle") throw new Error("The shortcut mode is invalid.");
    const preset = getVoiceShortcutPresetById(presetId);
    if (typeof rewriteAccelerator !== "string" || rewriteAccelerator.length > 64) {
      throw new Error("The selection rewrite shortcut is invalid.");
    }
    holdToTalkEnabled = enabled;
    shortcutMode = mode;
    voiceShortcutPresetId = preset.id;
    updateTrayMenu();
    await configureVoiceShortcutHook(
      shortcuts,
      holdToTalkEnabled,
      shortcutMode,
      preset.id,
      rewriteAccelerator,
    );
  },
);
ipcMain.handle(
  "settings:set-meeting-detection",
  (event, enabled: boolean, watchedApps: MeetingAppId[]) => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) {
      throw new Error("Meeting detection settings are available only in the main Voxly window.");
    }
    if (typeof enabled !== "boolean" || !Array.isArray(watchedApps) || !watchedApps.every(isMeetingAppId)) {
      throw new Error("The meeting detection settings are invalid.");
    }
    meetingDetector.configure({ enabled, watchedApps: [...new Set(watchedApps)] });
  },
);
ipcMain.handle("meeting-detection:snooze", (event) => {
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (sender !== mainWindow && sender !== meetingPromptWindow) {
    throw new Error("Meeting detection controls are available only in the main Voxly window.");
  }
  return meetingDetector.snoozeForOneHour();
});
ipcMain.handle("meeting-detection:prompt:get", (event) => {
  if (BrowserWindow.fromWebContents(event.sender) !== meetingPromptWindow) {
    throw new Error("Meeting prompts are available only in the meeting prompt window.");
  }
  return activeMeetingPrompt ? { ...activeMeetingPrompt } : null;
});
ipcMain.handle(
  "meeting-detection:prompt:respond",
  (event, promptId: string, action: unknown) => {
    if (BrowserWindow.fromWebContents(event.sender) !== meetingPromptWindow) {
      throw new Error("Meeting prompt actions are available only in the meeting prompt window.");
    }
    if (!isMeetingPromptAction(action)) {
      throw new Error("The meeting prompt action is invalid.");
    }
    if (!activeMeetingPrompt || activeMeetingPrompt.id !== promptId) {
      throw new Error("This meeting prompt is no longer active.");
    }
    if (activeMeetingPrompt.kind === "reminder") {
      if (action === "reminder-dismiss") {
        meetingReminderService.dismissActiveReminder(promptId);
        return;
      }
      if (action === "reminder-snooze") {
        meetingReminderService.snoozeActiveReminder(promptId);
        return;
      }
      if (action === "reminder-record") {
        meetingReminderService.setRecordingActive(true, promptId);
        return;
      }
      if (action === "record-failed") {
        meetingReminderService.setRecordingActive(false, promptId);
        return;
      }
      if (action === "recording-stopped") {
        meetingReminderService.handleRecordingActionCompleted(promptId);
        return;
      }
      throw new Error("The meeting prompt action is invalid for its current state.");
    }
    if (activeMeetingPrompt.kind === "meeting-feedback") {
      if (action === "meeting-dismiss") {
        setActiveMeetingPrompt(null);
        return;
      }
      if (action === "meeting-open" && activeMeetingPrompt.stage === "ready") {
        const meetingId = activeMeetingPrompt.meetingId;
        setActiveMeetingPrompt(null);
        openMeetingFromUserAction(meetingId);
        return;
      }
      throw new Error("The meeting prompt action is invalid for its current state.");
    }
    if (action === "not-now" && activeMeetingPrompt.kind === "detected") {
      meetingDetector.dismissCurrentPrompt();
      return;
    }
    if (action === "record-started" && activeMeetingPrompt.kind === "detected") {
      if (!activeDetectedSessionId || !meetingDetector.confirmRecordingStarted(activeDetectedSessionId)) {
        throw new Error("The microphone session is no longer available for recording.");
      }
      return;
    }
    if (action === "record-failed" && activeMeetingPrompt.kind === "detected") {
      meetingDetector.recordStartFailed();
      return;
    }
    if (action === "call-ended-keep" && activeMeetingPrompt.kind === "call-ended") {
      meetingDetector.keepRecording();
      return;
    }
    if (
      action === "recording-stopped" &&
      (activeMeetingPrompt.kind === "recording" || activeMeetingPrompt.kind === "call-ended")
    ) {
      meetingDetector.confirmRecordingStopped();
      return;
    }
    throw new Error("The meeting prompt action is invalid for its current state.");
  },
);
ipcMain.handle("meeting-detection:meeting:save", async (event, meeting: Meeting) => {
  if (
    BrowserWindow.fromWebContents(event.sender) !== meetingPromptWindow ||
    !activeMeetingPrompt ||
    (activeMeetingPrompt.kind !== "recording" && activeMeetingPrompt.kind !== "call-ended")
  ) {
    throw new Error("A detection-started meeting recording is required.");
  }
  await store.saveDetectedMeeting(meeting, activeMeetingAccountKey);
  mainWindow?.webContents.send("meeting-detection:meeting:saved");
});
ipcMain.handle(
  "meetings:begin-processing",
  async (
    event,
    sessionId: unknown,
    request: MeetingProcessingRequest,
  ): Promise<MeetingStartResponse> => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (
      !isVoxlyWindow(senderWindow) ||
      (senderWindow !== mainWindow && senderWindow !== meetingPromptWindow) ||
      typeof sessionId !== "string" ||
      !request ||
      typeof request.id !== "string" ||
      !request.id.trim() ||
      typeof request.title !== "string" ||
      typeof request.startsAt !== "string" ||
      Number.isNaN(Date.parse(request.startsAt)) ||
      !Number.isFinite(request.durationSeconds) ||
      request.durationSeconds < 0 ||
      !isMeetingPlatform(request.platform) ||
      typeof request.sourceApp !== "string" ||
      !request.sourceApp.trim() ||
      (request.attendees !== undefined &&
        (!Array.isArray(request.attendees) || !request.attendees.every((item) => typeof item === "string"))) ||
      (request.notes !== undefined && typeof request.notes !== "string")
    ) return { ok: false, code: "capture_unavailable" };

    const ownerId = senderWindow.webContents.id;
    const accountKey = groq.getAudioSessionAccountKey(sessionId);
    if (
      !accountKey ||
      accountKey !== store.getActiveAccountKey() ||
      !audioCaptureRegistry.owns(sessionId, ownerId)
    ) return { ok: false, code: "capture_unavailable" };
    const snapshot = await store.getSnapshot();
    if (!snapshot.workspace?.preferences.meetingRecordingConsentGranted) {
      return { ok: false, code: "consent_required" };
    }

    const meeting: Meeting = {
      id: request.id,
      title: request.title.trim() || "Meeting recording",
      startsAt: request.startsAt,
      durationMinutes: Math.max(1, Math.ceil(request.durationSeconds / 60)),
      attendees: request.attendees ?? [],
      platform: request.platform,
      sourceApp: request.sourceApp.trim(),
      status: "processing",
      summaryStatus: "processing",
      notes: request.notes ?? "",
      isRecording: false,
    };
    meetingCompletionCards.set(meeting.id, {
      enabled: snapshot.workspace.preferences.showMeetingSummaryReadyCard ?? true,
      title: meeting.title,
    });
    try {
      await store.saveMeetingProcessing(meeting, accountKey);
    } catch {
      meetingCompletionCards.delete(meeting.id);
      return { ok: false, code: "capture_unavailable" };
    }
    activeMeetingProcessing.add(meeting.id);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("meetings:changed");
    setMeetingCompletionFeedback(meeting.id, "saving", meeting.title);
    return { ok: true, meeting };
  },
);
ipcMain.handle("meetings:confirm-recording-consent", async (event): Promise<boolean> => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (
    !isVoxlyWindow(senderWindow) ||
    (senderWindow !== mainWindow && senderWindow !== meetingPromptWindow)
  ) return false;
  const snapshot = await store.getSnapshot();
  if (!snapshot.workspace || !store.getActiveAccountKey()) return false;
  if (snapshot.workspace.preferences.meetingRecordingConsentGranted) return true;
  const workspace = {
    ...snapshot.workspace,
    preferences: {
      ...snapshot.workspace.preferences,
      meetingRecordingConsentGranted: true,
    },
  };
  await store.saveWorkspace(workspace);
  groq.updatePreferences(workspace.preferences);
  return true;
});
ipcMain.handle(
  "meetings:retry-summary",
  async (event, meetingId: unknown): Promise<MeetingProcessingResponse> => {
    if (
      BrowserWindow.fromWebContents(event.sender) !== mainWindow ||
      typeof meetingId !== "string" ||
      !meetingId.trim()
    ) return { ok: false, code: "processing_failed" };
    const result = await groq.retryMeetingSummary(meetingId).catch(() => ({
      ok: false as const,
      code: "processing_failed" as const,
    }));
    mainWindow?.webContents.send("meetings:changed");
    return result;
  },
);
app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  try {
    await installBundledEnvironment(process.resourcesPath, app.getPath("userData"));
  } catch {
    console.error("[config] bundled_environment_install_failed");
  }
  app.setAppLogsPath();
  screen.on("display-metrics-changed", () => {
    clampCurrentMainWindowBounds();
    if (shortcutOverlayWindow && !shortcutOverlayWindow.isDestroyed()) {
      positionTopMiddle(shortcutOverlayWindow);
    }
    if (floatingWindow && !floatingWindow.isDestroyed()) positionTopMiddle(floatingWindow);
    if (meetingPromptWindow && !meetingPromptWindow.isDestroyed()) {
      positionMeetingPromptWindow(meetingPromptWindow);
    }
  });
  screen.on("display-added", () => {
    clampCurrentMainWindowBounds();
    if (shortcutOverlayWindow && !shortcutOverlayWindow.isDestroyed()) positionTopMiddle(shortcutOverlayWindow);
    if (meetingPromptWindow && !meetingPromptWindow.isDestroyed()) {
      positionMeetingPromptWindow(meetingPromptWindow);
    }
  });
  screen.on("display-removed", () => {
    clampCurrentMainWindowBounds();
    if (shortcutOverlayWindow && !shortcutOverlayWindow.isDestroyed()) positionTopMiddle(shortcutOverlayWindow);
    if (meetingPromptWindow && !meetingPromptWindow.isDestroyed()) {
      positionMeetingPromptWindow(meetingPromptWindow);
    }
  });
  store = new LocalSqliteStore(app.getPath("userData"));
  let startupWorkspace: WorkspaceState | null = null;
  try {
    const snapshot = await store.getSnapshot();
    startupWorkspace = snapshot.workspace;
    applyNativeTheme(startupWorkspace?.preferences.theme ?? "light");
  } catch (error) {
    console.error("Could not load Voxly's saved theme before opening its windows.", error);
    applyNativeTheme("light");
  }
  groq = new GroqService(
    store,
    startupWorkspace?.preferences,
    broadcastHistoryChanged,
    () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("meetings:changed");
    },
  );
  try {
    groq.initializeEnvironment();
  } catch (error) {
    console.error(
      "Could not load main-process .env settings.",
      error instanceof Error ? error.message : "Unknown environment loading error.",
    );
  }
  mcp = new McpClientManager(store);
  google = new GoogleIntegrationService({
    userDataPath: app.getPath("userData"),
    safeStorage,
    openExternal: (url) => shell.openExternal(url),
    fetch: (url, init) => fetch(url, init),
    now: () => Date.now(),
    e2eAccessToken: process.env.VOXYLY_E2E_USER_DATA
      ? () => (e2eTestHooks()?.googleStatus?.connected ? "voxly-e2e-mock-google-token" : null)
      : undefined,
    e2eAccountEmail: process.env.VOXYLY_E2E_USER_DATA
      ? () => e2eTestHooks()?.googleStatus?.accountEmail ?? null
      : undefined,
    e2eCalendarEvents: process.env.VOXYLY_E2E_USER_DATA
      ? () => e2eTestHooks()?.calendarEvents ?? []
      : undefined,
  });
  calendarSync = new CalendarSyncService({
    getAccountKey: () => store.getActiveAccountKey(),
    getGoogleStatus: currentGoogleStatus,
    fetchUpcomingEvents: () => google.listUpcomingCalendarEvents(),
    readCache: (accountKey) => store.getCalendarCache(accountKey),
    writeCache: (events, lastSyncedAt, accountKey) =>
      store.saveCalendarCache(events, lastSyncedAt, accountKey),
    clearCache: (accountKey) => store.clearCalendarCache(accountKey),
    onStateChanged: broadcastCalendarChanged,
    onReconnectNeeded: (message) => broadcastAppToast({ variant: "warning", message }),
    onRepeatedFailure: (message) => broadcastAppToast({ variant: "warning", message }),
  });
  meetingReminderService = new MeetingReminderService({
    hasFired: (key) => store.hasFiredMeetingReminder(key),
    markFired: (key) => store.markMeetingReminderFired(key),
    isRecordingActive: () => audioCaptureRegistry.size > 0,
    onShowReminder: (prompt) => {
      if (
        activeMeetingPrompt?.kind === "reminder" &&
        activeMeetingPrompt.id === prompt.id
      ) {
        setActiveMeetingPrompt(prompt);
        return;
      }
      const mainWindowFocused = Boolean(
        mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.isVisible() &&
        !mainWindow.isMinimized() &&
        mainWindow.isFocused(),
      );
      if (mainWindowFocused || !notchSettings.enabled) showReminderFallback(prompt);
      else setActiveMeetingPrompt(prompt);
    },
    onClearReminder: (promptId) => {
      if (queuedReminderPrompt?.id === promptId) queuedReminderPrompt = null;
      if (activeMeetingPrompt?.kind === "reminder" && (!promptId || activeMeetingPrompt.id === promptId)) {
        setActiveMeetingPrompt(null);
      }
    },
  });
  updateReminderSettings(startupWorkspace?.preferences);
  googleAuth = new GoogleAuthService(store, {
    safeStorage,
    openExternal: (url) => shell.openExternal(url),
    fetch: (url, init) => fetch(url, init),
    now: () => Date.now(),
  });
  paste = new PasteService();
  meetingDetector = createMeetingDetector();
  shortcuts = new ShortcutManager({
    onStart: (sessionId) => {
      if (!e2eTestHooks()) void paste.captureForegroundTarget(sessionId);
      showShortcutOverlay();
      return null;
    },
    onEvent: dispatchShortcutEvent,
  });
  if (process.env.VOXYLY_E2E_USER_DATA) {
    Object.defineProperty(globalThis, "__voxlyE2E", {
      configurable: true,
      value: {
        getUserDataPath() {
          return app.getPath("userData");
        },
        googleStatus: {
          connected: false,
          reconnectNeeded: false,
          calendarEnabled: false,
          gmailEnabled: false,
          gmailReadEnabled: false,
          accountEmail: null,
          expiresAt: null,
        },
        pasteTargetApp: "Notepad",
        selectionText: "A mocked selected sentence for rewrite.",
        gmailDraftShouldFail: false,
        pasteCalls: [],
        copiedTexts: [],
        gmailDraftCalls: [],
        openedExternalUrls: [],
        calendarEvents: [],
        mockPasteResult(sessionId: string, text: string, automatic: boolean) {
          const hooks = e2eTestHooks();
          hooks?.pasteCalls?.push({ sessionId, text, automatic });
          const appName = hooks?.pasteTargetApp ?? null;
          return appName
            ? { status: "pasted" as const, foregroundApp: appName, message: `Inserted into ${appName}.` }
            : { status: "copied" as const, foregroundApp: null, message: "Copied. Choose a destination app and paste it." };
        },
        setGmailDraftShouldFail(fail: boolean) {
          this.gmailDraftShouldFail = fail;
          (globalThis as typeof globalThis & { __voxlyE2EGmailDraftShouldFail?: boolean }).__voxlyE2EGmailDraftShouldFail = fail;
        },
        setGoogleConnected(connected: boolean) {
          this.googleStatus = {
            connected,
            reconnectNeeded: false,
            calendarEnabled: connected,
            gmailEnabled: connected,
            gmailReadEnabled: connected,
            accountEmail: connected ? "mock@example.test" : null,
            expiresAt: connected ? Date.now() + 60_000 : null,
          };
          if (connected) void calendarSync.onGoogleConnected();
          else void calendarSync.onGoogleDisconnected();
        },
        setCalendarEvents(events: GoogleCalendarEvent[]) {
          this.calendarEvents = [...events];
          if (this.googleStatus.connected) void calendarSync.refreshNow("manual");
        },
        async showMockCalendarReminders(events: GoogleCalendarEvent[]) {
          notchSettings = { ...notchSettings, enabled: true };
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
          voiceOverlayStartPending = false;
          updateNotchOverlayState({ phase: "idle" }, true);
          queuedReminderPrompt = null;
          setActiveMeetingPrompt(null);
          meetingReminderService.updateSettings({ enabled: true, leadMinutes: 5 });
          meetingReminderService.updateCalendarState([...events], true);
          await meetingReminderService.flushEvaluationForTest();
          const prompt = meetingReminderService.getActiveReminder();
          if (prompt) setActiveMeetingPrompt(prompt);
          return prompt?.title ?? null;
        },
        setPasteTargetApp(appName: string | null) {
          this.pasteTargetApp = appName;
        },
        setSelectionText(text: string) {
          this.selectionText = text;
        },
        getPasteCalls() {
          return [...this.pasteCalls];
        },
        mockCopyText(text: string) {
          this.copiedTexts.push(text);
        },
        getCopiedTexts() {
          return [...this.copiedTexts];
        },
        getGmailDraftCallCount() {
          return this.gmailDraftCalls.length;
        },
        getOpenedExternalUrls() {
          return [...this.openedExternalUrls];
        },
        getGmailApiCalls() {
          const calls = (globalThis as typeof globalThis & {
            __voxlyE2EGmailCalls?: Array<{ method: string; url: string; body: unknown }>;
          }).__voxlyE2EGmailCalls;
          return [...(calls ?? [])];
        },
        minimizeMainWindow() {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
        },
        isMainWindowMinimized() {
          return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMinimized());
        },
        async startShortcutSession() {
          await configureVoiceShortcutHook(shortcuts, true, "hold", "ctrl-alt");
          shortcuts["beginSession"]("voice");
        },
        stopShortcutSession() {
          shortcuts["finishActiveSession"]();
        },
        showMockMeetingPrompt(sessionId: string) {
          meetingDetector.stop();
          notchState = { phase: "idle" };
          shortcutOverlayWindow?.hide();
          meetingDetector = createMeetingDetector(() => new Promise(() => undefined));
          meetingDetector.configure({ enabled: true, watchedApps: ["zoom"] });
          meetingDetector.processUsageSnapshot([{
            sessionId,
            sessionGroupId: sessionId,
            startedAtMs: Date.now() - 500,
            appId: "zoom",
            appName: "Zoom",
            confidence: "high",
          }]);
        },
        seedStaleAudioCapture() {
          audioCaptureRegistry.begin(
            "e2e-stale-capture",
            { id: -1, isDestroyed: () => true },
            (id) => groq.beginAudioSession(id),
            (id) => groq.cancelAudioSession(id),
          );
        },
        getAudioCaptureCount() {
          return audioCaptureRegistry.size;
        },
        getTrayStatus() {
          return {
            creationAttempted: trayCreationAttempted,
            created: tray !== null,
            error: trayCreationError,
            iconPath: appIconPath,
            iconIsEmpty: trayIconIsEmpty,
            tooltip: tray ? "Voxly" : null,
            menuLabels: [...trayMenuLabels],
          };
        },
        getOverlayStatus() {
          const bounds = shortcutOverlayWindow && !shortcutOverlayWindow.isDestroyed()
            ? shortcutOverlayWindow.getBounds()
            : null;
          return {
            phase: notchState.phase,
            visible: Boolean(shortcutOverlayWindow && !shortcutOverlayWindow.isDestroyed() &&
              shortcutOverlayWindow.isVisible()),
            bounds: bounds ? { width: bounds.width, height: bounds.height } : null,
          };
        },
        getMeetingPromptBounds() {
          if (!meetingPromptWindow || meetingPromptWindow.isDestroyed()) return null;
          const bounds = meetingPromptWindow.getBounds();
          return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
        },
      },
    });
  }
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (process.platform === "win32" && request.audioRequested) {
      void desktopCapturer.getSources({ types: ["screen"] }).then((sources) => {
        const source = sources[0];
        if (!source) {
          callback(null);
          return;
        }
        callback({
          ...(request.videoRequested ? { video: source } : {}),
          audio: "loopback",
        });
      }).catch((error: unknown) => {
        console.error("Could not choose a desktop source for loopback audio.", error);
        callback(null);
      });
      return;
    }
    callback(null);
  });
  createTray();
  await createMainWindowFromSavedBounds();
  void ensureShortcutOverlay().catch((error: unknown) => {
    console.error("Could not prewarm the shortcut overlay.", error);
  });
  try {
    const preferences = startupWorkspace?.preferences;
    await applyNotchSettings(preferences ? toNotchSettings(preferences) : notchSettings);
    closeToTray = preferences?.closeToTray ?? closeToTray;
    holdToTalkEnabled = preferences?.holdToTalkEnabled ?? false;
    shortcutMode = preferences?.shortcutMode ?? "hold";
    const meetingDetectionEnabled = preferences?.meetingDetectionEnabled ?? false;
    const meetingDetectionWatchedApps =
      preferences?.meetingDetectionWatchedApps ?? [...DEFAULT_MEETING_DETECTION_APPS];
    meetingDetector.configure({
      enabled: meetingDetectionEnabled,
      watchedApps: meetingDetectionWatchedApps,
    });
    voiceShortcutPresetId = normalizeVoiceShortcutPreset(preferences?.shortcutAccelerator);
    const rewriteShortcutAccelerator = preferences?.rewriteShortcutAccelerator ?? "";
    updateTrayMenu();
    if (preferences?.holdToTalkEnabled || rewriteShortcutAccelerator) {
      void configureVoiceShortcutHook(
        shortcuts,
        holdToTalkEnabled,
        shortcutMode,
        voiceShortcutPresetId,
        rewriteShortcutAccelerator,
      ).catch((error: unknown) => {
        console.error("Could not enable the saved hold-to-talk shortcut.", error);
      });
    }
    void calendarSync.start();
  } catch (error) {
    console.error("Could not initialize Voxly's local data store.", error);
  }
  powerMonitor.on("resume", () => {
    calendarSync.onSystemResume();
    meetingReminderService.onSystemResume();
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindowFromSavedBounds();
    } else {
      showMainWindow();
    }
  });
});

app.on("before-quit", () => {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) saveMainWindowBounds(mainWindow);
  if (windowBoundsSaveTimer) {
    clearTimeout(windowBoundsSaveTimer);
    windowBoundsSaveTimer = null;
  }
  if (notchEscapeRegistered) {
    globalShortcut.unregister("Escape");
    notchEscapeRegistered = false;
  }
  shortcuts?.stop();
  meetingDetector?.stop();
  calendarSync?.dispose();
  meetingReminderService?.dispose();
  if (meetingPromptWindow && !meetingPromptWindow.isDestroyed()) meetingPromptWindow.close();
  audioCaptureRegistry.releaseAll((id) => groq.cancelAudioSession(id));
  activeAudioCueOwners.clear();
  audioCueWaiters.clear();
  paste?.dispose();
  store?.close();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && isQuitting) app.quit();
});

function assertString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 100_000) {
    throw new Error(`The ${label} is invalid.`);
  }
  return value;
}

function isMeetingPlatform(value: unknown): value is Meeting["platform"] {
  return [
    "Google Meet",
    "Zoom",
    "Microsoft Teams",
    "Webex",
    "Slack",
    "Discord",
    "Chrome",
    "Microsoft Edge",
    "Brave",
    "Firefox",
    "In person",
  ].includes(String(value));
}

function parseAccountWorkspaceIdentity(value: unknown): AccountWorkspaceIdentity | null {
  if (value === null) return null;
  if (!isPlainObject(value)) throw new Error("The account identity is invalid.");
  if (value.provider !== "google" && value.provider !== "local-preview") {
    throw new Error("The account provider is invalid.");
  }
  const email = assertString(value.email, "account email").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("The account email is invalid.");
  }
  const identity: AccountWorkspaceIdentity = {
    provider: value.provider,
    email,
  };
  if (typeof value.name === "string" && value.name.trim()) {
    identity.name = value.name.trim().slice(0, 200);
  }
  return identity;
}

function isMeetingAppId(value: unknown): value is MeetingAppId {
  return MEETING_DETECTION_APPS.some((app) => app.id === value);
}

function isMeetingPromptAction(value: unknown): value is MeetingPromptAction {
  return value === "not-now" ||
    value === "record-started" ||
    value === "record-failed" ||
    value === "call-ended-keep" ||
    value === "recording-stopped" ||
    value === "reminder-dismiss" ||
    value === "reminder-snooze" ||
    value === "reminder-record" ||
    value === "meeting-open" ||
    value === "meeting-dismiss";
}

function isWorkspaceState(value: unknown): value is WorkspaceState {
  return (
    typeof value === "object" &&
    value !== null &&
    "profile" in value &&
    "preferences" in value &&
    "meetings" in value &&
    "conversations" in value
  );
}

function isHistoryEntry(value: unknown): value is HistoryEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<HistoryEntry>;
  return (
    typeof entry.id === "string" &&
    typeof entry.title === "string" &&
    typeof entry.inputText === "string" &&
    typeof entry.outputText === "string" &&
    typeof entry.createdAt === "string" &&
    typeof entry.durationSeconds === "number" &&
    typeof entry.wordCount === "number" &&
    (entry.resultKind === undefined || [
      "email_draft",
      "short_message",
      "document",
      "rewrite",
      "summary",
      "code_prompt",
      "capabilities",
      "question",
    ].includes(String(entry.resultKind))) &&
    ["dictation", "assistant", "prompt", "meeting"].includes(entry.mode ?? "")
  );
}

function isMcpServerInput(value: unknown): value is McpServerInput {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.name === "string" &&
    typeof value.command === "string" &&
    Array.isArray(value.args) &&
    value.args.every((argument) => typeof argument === "string") &&
    isPlainObject(value.environment) &&
    Object.values(value.environment).every((item) => typeof item === "string")
  );
}

function isGmailEmailDraft(value: unknown): value is GmailEmailDraft {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.to !== "string" ||
    typeof value.subject !== "string" ||
    typeof value.body !== "string" ||
    value.to.length > 2_000 ||
    value.subject.length > 500 ||
    value.body.trim().length === 0 ||
    value.body.length > 20_000
  ) return false;
  const recipients = value.to.trim() ? value.to.split(/[;,]/).map((part) => part.trim()) : [];
  return recipients.every((address) =>
    /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(address),
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isConversationMessages(value: unknown): value is ConversationMessage[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 80 &&
    value.every(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        (message.role === "user" || message.role === "assistant") &&
        typeof message.content === "string" &&
        message.content.trim().length > 0 &&
        message.content.length <= 20_000,
    )
  );
}

