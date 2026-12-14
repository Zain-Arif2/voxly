import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MEETING_DETECTION_APPS } from "../shared/contracts.ts";
import type {
  MeetingAppId,
  MeetingDetectionConfidence,
  MeetingDetectionLog,
  MeetingDetectionPollDetails,
  MeetingDetectionReason,
  MeetingDetectionSettings,
} from "../shared/contracts";

const execFileAsync = promisify(execFile);
const FAST_POLL_INTERVAL_MS = 750;
const SLOW_POLL_INTERVAL_MS = 3_500;
const WINDOW_REFRESH_MS = 3_000;
const PROCESS_REFRESH_MS = 3_500;
const CALL_IDLE_MS = 20_000;
const KEEP_RECORDING_SUPPRESSION_MS = 5 * 60_000;
const SNOOZE_MS = 60 * 60_000;
const MAX_LOG_ENTRIES = 100;
let lastUiAutomationDiagnostic: string | null = null;
type MeetWindow = {
  processId: string;
  title: string;
  activeCall: boolean;
  browserAppId?: BrowserMeetingAppId;
};
type BrowserMeetingAppId = Extract<MeetingAppId, "chrome" | "edge" | "brave" | "firefox">;

export interface MeetingDetectionUsageSnapshot {
  sessions: ActiveMicrophoneSession[];
  microphoneApps: MeetingDetectionPollDetails["microphoneApps"];
  windowTitleChecks: MeetingDetectionPollDetails["windowTitleChecks"];
  runningApps?: MeetingAppId[];
}

const appAliases: Record<MeetingAppId, string[]> = {
  zoom: ["zoom.exe", "zoom.us"],
  teams: ["teams.exe", "ms-teams.exe", "msteams.exe", "microsoftteams"],
  webex: ["webex.exe", "ciscocollabhost.exe", "webex"],
  slack: ["slack.exe"],
  discord: ["discord.exe"],
  chrome: ["chrome.exe"],
  edge: ["msedge.exe"],
  brave: ["brave.exe"],
  firefox: ["firefox.exe"],
};

export interface ActiveMicrophoneSession {
  sessionId: string;
  sessionGroupId?: string;
  startedAtMs?: number;
  appId: MeetingAppId;
  appName: string;
  confidence: MeetingDetectionConfidence;
  source?: "windows-ui-automation";
}

export interface MeetingDetectorOptions {
  readUsage?: () => Promise<ActiveMicrophoneSession[] | MeetingDetectionUsageSnapshot>;
  now?: () => number;
  onDetected: (session: ActiveMicrophoneSession) => void;
  onRecordingPromptChanged: (
    session: ActiveMicrophoneSession,
    kind: "recording" | "call-ended",
  ) => void;
  onPromptCleared: () => void;
  monotonicNow?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export function createMeetWindowReader(
  read: (onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void) => Promise<MeetWindow[]>,
  now: () => number = Date.now,
  refreshIntervalMs = WINDOW_REFRESH_MS,
): (onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void) => Promise<MeetWindow[]> {
  let cached: MeetWindow[] = [];
  let nextRefreshAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<MeetWindow[]> | null = null;

  return async (onDiagnostic) => {
    if (pending) return pending;
    if (now() < nextRefreshAt) return cached;
    nextRefreshAt = now() + refreshIntervalMs;
    pending = read(onDiagnostic)
      .then((windows) => {
        cached = windows;
        return cached;
      })
      .catch((error: unknown) => {
        onDiagnostic?.(
          "warning",
          `Browser window inspection failed (${getSafeErrorCode(error)}); microphone registry detection continues.`,
        );
        return cached;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}

export function getMeetingDetectionPollInterval(
  snapshot: MeetingDetectionUsageSnapshot,
  recordingActive = false,
): number {
  return recordingActive || snapshot.sessions.length > 0 || (snapshot.runningApps?.length ?? 0) > 0
    ? FAST_POLL_INTERVAL_MS
    : SLOW_POLL_INTERVAL_MS;
}

export function parseMeetingProcessList(output: string): MeetingAppId[] {
  const found = new Set<MeetingAppId>();
  for (const line of output.split(/\r?\n/)) {
    const processName = line.match(/^"([^"]+)"/)?.[1]?.toLowerCase();
    if (!processName) continue;
    const classified = classifyMicrophoneRegistryKey(processName);
    if (classified) found.add(classified.appId);
  }
  return [...found];
}

function isGoogleMeetChromeWindow(
  value: unknown,
): value is { processId: string; title: string } {
  return isRecord(value) &&
    typeof value.processId === "string" &&
    /^\d+$/.test(value.processId) &&
    typeof value.title === "string" &&
    isGoogleMeetTitle(value.title);
}

function isGoogleMeetActiveCallWindow(
  value: unknown,
): value is { processId: string; title: string; activeCall: true; browserAppId?: BrowserMeetingAppId } {
  if (!isRecord(value)) return false;
  return typeof value.processId === "string" &&
    /^\d+$/.test(value.processId) &&
    typeof value.title === "string" &&
  isGoogleMeetTitle(value.title) &&
    value.activeCall === true;
}

function normalizeMeetingText(value: string): string {
  return value.normalize("NFC").replace(/[–—]/g, "-").toLowerCase();
}

function isGoogleMeetTitle(title: string): boolean {
  const normalized = normalizeMeetingText(title);
  return /google meet|meet\.google\.com|\bmeet\s*-/i.test(normalized);
}

function isBrowserMeetingAppId(value: unknown): value is BrowserMeetingAppId {
  return value === "chrome" || value === "edge" || value === "brave" || value === "firefox";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getSessionGroupId(session: ActiveMicrophoneSession): string {
  return session.sessionGroupId ?? session.sessionId;
}

interface RawMicrophoneSession {
  key: string;
  start?: string | number;
  stop?: string | number;
}

export function classifyMicrophoneRegistryKey(
  registryKey: string,
): Omit<ActiveMicrophoneSession, "sessionId"> | null {
  const normalized = normalizeMeetingText(registryKey.replace(/#/g, "\\"));
  const executable = normalized.split("\\").at(-1) ?? "";
  for (const definition of MEETING_DETECTION_APPS) {
    if (appAliases[definition.id].some((alias) => executable === alias || normalized.includes(alias))) {
      return {
        appId: definition.id,
        appName: definition.label,
        confidence: definition.confidence,
      };
    }
  }
  return null;
}

export function parseActiveMicrophoneSessions(output: string): ActiveMicrophoneSession[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch (error) {
    throw new Error("Windows returned malformed microphone-usage data.", { cause: error });
  }
  const entries = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed];
  const sessions: ActiveMicrophoneSession[] = [];
  for (const entry of entries) {
    if (!isRawMicrophoneSession(entry)) continue;
    const start = entry.start === undefined ? null : parseRegistryTimestamp(entry.start);
    const stop = entry.stop === undefined ? 0n : parseRegistryTimestamp(entry.stop);
    if (start === null || start === 0n || stop === null || (stop !== 0n && stop >= start)) continue;
    const app = classifyMicrophoneRegistryKey(entry.key);
    if (!app) continue;
    const sessionId = createHash("sha256")
      .update(`${entry.key}\0${start}`)
      .digest("hex");
    const startedAtMs = start === null ? undefined : windowsFileTimeToUnixMilliseconds(start);
    const sessionGroupId = isBrowserMeetingAppId(app.appId)
      ? `google-meet-${app.appId}`
      : createHash("sha256").update(entry.key.toLowerCase()).digest("hex");
    sessions.push({
      sessionId,
      sessionGroupId,
      ...(startedAtMs === undefined ? {} : { startedAtMs }),
      ...app,
    });
  }

  function windowsFileTimeToUnixMilliseconds(value: bigint): number | undefined {
    const epochOffset = 116_444_736_000_000_000n;
    if (value <= epochOffset) return undefined;
    const milliseconds = Number((value - epochOffset) / 10_000n);
    return milliseconds >= Date.UTC(2000, 0, 1) && milliseconds <= Date.UTC(2100, 0, 1)
      ? milliseconds
      : undefined;
  }
  return sessions;
}

export function parseWindowsRegQuery(output: string): RawMicrophoneSession[] {
  const sessions: RawMicrophoneSession[] = [];
  let currentKey: string | null = null;
  let start: string | number | undefined;
  let stop: string | number | undefined;
  let hasStart = false;
  let hasStop = false;

  const flush = (): void => {
    if (currentKey && (hasStart || hasStop)) {
      sessions.push({
        key: currentKey,
        ...(hasStart ? { start } : {}),
        ...(hasStop ? { stop } : {}),
      });
    }
  };

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^HKEY_(?:CURRENT_USER|LOCAL_MACHINE)\\/i.test(line)) {
      flush();
      currentKey = line;
      start = undefined;
      stop = undefined;
      hasStart = false;
      hasStop = false;
      continue;
    }
    const valueMatch = line.match(
      /^(LastUsedTime(?:Start|Stop))\s+REG_(?:BINARY|QWORD)\s+(.*)$/i,
    );
    if (!valueMatch || !currentKey) continue;
    const valueName = valueMatch[1].toLowerCase();
    const rawValue = valueMatch[2];
    const isQword = /REG_QWORD/i.test(line);
    const timestamp = parseRegTimestamp(rawValue, isQword);
    if (valueName === "lastusedtimestart") {
      start = timestamp === null ? "unavailable" : timestamp.toString();
      hasStart = true;
    } else if (valueName === "lastusedtimestop") {
      stop = timestamp === null ? "unavailable" : timestamp.toString();
      hasStop = true;
    }
  }
  flush();
  return sessions;
}

function parseMicrophoneRegistryDiagnostics(
  entries: RawMicrophoneSession[],
): MeetingDetectionPollDetails["microphoneApps"] {
  return entries.flatMap((entry) => {
    const app = classifyMicrophoneRegistryKey(entry.key);
    const start = entry.start === undefined ? null : parseRegistryTimestamp(entry.start);
    const stop = entry.stop === undefined ? 0n : parseRegistryTimestamp(entry.stop);
    const executable = entry.key.replace(/#/g, "\\").split("\\").at(-1) ?? "unknown";
    return [{
      appId: app?.appId ?? null,
      appName: app?.appName ?? "Other app",
      executable,
      lastUsedTimeStart: start?.toString() ?? "unavailable",
      lastUsedTimeStop: entry.stop === undefined
        ? "0 (missing)"
        : stop?.toString() ?? "unavailable",
      usingMic: start !== null && start > 0n && stop !== null && (stop === 0n || stop < start),
    }];
  });
}

function parseRegTimestamp(value: string, isQword: boolean): bigint | null {
  if (isQword) {
    const hex = value.trim().replace(/^0x/i, "");
    if (!/^[0-9a-f]+$/i.test(hex)) return null;
    try {
      return BigInt(`0x${hex}`);
    } catch {
      return null;
    }
  }
  const hexPairs = value.trim().split(/\s+/).filter((part) => /^[0-9a-f]{2}$/i.test(part));
  if (hexPairs.length === 0) {
    const hex = value.trim().replace(/^0x/i, "");
    if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
    const bytes: number[] = [];
    for (let index = 0; index < hex.length; index += 2) {
      bytes.push(Number.parseInt(hex.slice(index, index + 2), 16));
    }
    bytes.reverse();
    return bytes.reduce((result, byte) => (result << 8n) + BigInt(byte), 0n);
  }
  const bytes = hexPairs.map((pair) => Number.parseInt(pair, 16)).reverse();
  return bytes.reduce((result, byte) => (result << 8n) + BigInt(byte), 0n);
}

export function parseActiveMeetingSessions(output: string): ActiveMicrophoneSession[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch (error) {
    throw new Error("Windows returned malformed meeting-detection data.", { cause: error });
  }
  if (!isRecord(parsed)) throw new Error("Windows returned an invalid meeting-detection snapshot.");
  const microphone = parseActiveMicrophoneSessions(JSON.stringify(parsed.microphone ?? []));
  const windows = Array.isArray(parsed.googleMeetWindows)
    ? parsed.googleMeetWindows
    : parsed.googleMeetWindows === null ? [] : [parsed.googleMeetWindows];
  const liveCallWindow = windows.find(isGoogleMeetActiveCallWindow);
  if (liveCallWindow) {
    const browserAppId = isBrowserMeetingAppId(liveCallWindow.browserAppId)
      ? liveCallWindow.browserAppId
      : "chrome";
    const appName = MEETING_DETECTION_APPS.find((app) => app.id === browserAppId)?.label ?? "Chrome";
    return [
      ...microphone.filter((session) => session.appId !== browserAppId),
      {
        sessionId: `google-meet-${browserAppId}-uia-${liveCallWindow.processId}`,
        sessionGroupId: `google-meet-${browserAppId}`,
        appId: browserAppId,
        appName: `Google Meet in ${appName}`,
        confidence: "high",
        source: "windows-ui-automation",
      },
    ];
  }
  return microphone;
}

export function hasGoogleMeetChromeWindow(value: unknown): boolean {
  const entries = Array.isArray(value) ? value : value === null ? [] : [value];
  return entries.some(isGoogleMeetChromeWindow);
}

export async function readWindowsMeetingSessions(
  onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void,
): Promise<ActiveMicrophoneSession[]> {
  return (await readWindowsMeetingSnapshot(onDiagnostic)).sessions;
}

export async function readWindowsMeetingSnapshot(
  onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void,
): Promise<MeetingDetectionUsageSnapshot> {
  if (process.platform !== "win32") {
    throw new Error("Automatic microphone-use detection is supported on Windows only.");
  }
  const [registryEntries, meetWindows, runningApps] = await Promise.all([
    readMicrophoneRegistryEntries(onDiagnostic),
    readGoogleMeetWindowsCached(onDiagnostic),
    readMeetingAppsCached(onDiagnostic),
  ]);
  const microphoneApps = parseMicrophoneRegistryDiagnostics(registryEntries);
  const microphone = parseActiveMicrophoneSessions(JSON.stringify(registryEntries));
  const snapshot = JSON.stringify({ microphone, googleMeetWindows: meetWindows });
  return {
    sessions: parseActiveMeetingSessions(snapshot),
    microphoneApps,
    windowTitleChecks: meetWindows.map((window) => ({
      browserAppId: isBrowserMeetingAppId(window.browserAppId) ? window.browserAppId : "chrome",
      titleMatched: isGoogleMeetTitle(window.title),
      activeCallControl: window.activeCall,
    })),
    runningApps,
  };
}

async function readMicrophoneRegistryEntries(
  onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void,
): Promise<RawMicrophoneSession[]> {
  try {
    const { stdout } = await execFileAsync(
      "reg.exe",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone",
        "/s",
      ],
      { windowsHide: true, timeout: 5_000, maxBuffer: 1_000_000, encoding: "utf8" },
    );
    return parseWindowsRegQuery(stdout);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
    onDiagnostic?.(
      "error",
      `Windows microphone registry query failed (${getSafeErrorCode(error)}); no microphone snapshot was evaluated.`,
    );
    if (code === "ENOENT") throw new Error("Windows registry query is unavailable.");
    throw new Error("Could not read Windows microphone-use records.", { cause: error });
  }
}

async function readMeetingProcessList(
  onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void,
): Promise<MeetingAppId[]> {
  try {
    const { stdout } = await execFileAsync(
      "tasklist.exe",
      ["/FO", "CSV", "/NH"],
      { windowsHide: true, timeout: 3_000, maxBuffer: 1_000_000, encoding: "utf8" },
    );
    return parseMeetingProcessList(stdout);
  } catch (error) {
    onDiagnostic?.(
      "warning",
      `Meeting process check failed (${getSafeErrorCode(error)}); adaptive polling will use microphone data.`,
    );
    return [];
  }
}

export function createMeetingProcessReader(
  read: (onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void) => Promise<MeetingAppId[]>,
  now: () => number = Date.now,
  refreshIntervalMs = PROCESS_REFRESH_MS,
): (onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void) => Promise<MeetingAppId[]> {
  let cached: MeetingAppId[] = [];
  let nextRefreshAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<MeetingAppId[]> | null = null;
  return async (onDiagnostic) => {
    if (pending) return pending;
    if (now() < nextRefreshAt) return cached;
    nextRefreshAt = now() + refreshIntervalMs;
    pending = read(onDiagnostic)
      .then((apps) => {
        cached = apps;
        return cached;
      })
      .catch(() => cached)
      .finally(() => { pending = null; });
    return pending;
  };
}

async function readGoogleMeetWindows(
  onDiagnostic?: (level: MeetingDetectionLog["level"], message: string) => void,
): Promise<MeetWindow[]> {
  const script = [
    "$uiaError = $null",
    "try { Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop; Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop } catch { $uiaError = 'Windows UI Automation is unavailable.' }",
    "$browsers = @(@{ Name = 'chrome'; AppId = 'chrome' }, @{ Name = 'msedge'; AppId = 'edge' }, @{ Name = 'brave'; AppId = 'brave' }, @{ Name = 'firefox'; AppId = 'firefox' })",
    "$meetWindows = @(",
    "  foreach ($browser in $browsers) {",
    "    Get-Process -Name $browser.Name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {",
    "      $process = $_",
    "      $title = [string]$process.MainWindowTitle",
    "$normalizedTitle = $title.Replace([char]0x2013, [char]0x2d).Replace([char]0x2014, [char]0x2d)",
    "$titleMatched = $normalizedTitle -match '(?i)(google meet|meet\\.google\\.com|\\bmeet\\s*-)'",
    "      $activeCall = $false",
    "      if ($titleMatched -and $null -eq $uiaError) {",
    "        try {",
    "          $window = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$process.MainWindowHandle)",
    "          $nameCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Leave call')",
    "          $buttonCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)",
    "          $callCondition = New-Object System.Windows.Automation.AndCondition($nameCondition, $buttonCondition)",
    "          if ($null -ne $window) { $activeCall = $null -ne $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $callCondition) }",
    "        } catch { $uiaError = 'Windows could not inspect browser call controls.' }",
    "      }",
    "      [pscustomobject]@{ processId = [string]$process.Id; title = $title; activeCall = $activeCall; browserAppId = $browser.AppId }",
    "    }",
    "  }",
    ")",
    "$snapshot = [pscustomobject]@{ googleMeetWindows = @($meetWindows); uiAutomationError = $uiaError }",
    "ConvertTo-Json -InputObject $snapshot -Depth 4 -Compress",
  ].join("\n");
  let stdout: string;
  try {
    // Keep the command in argv so browser titles and paths are never shell-interpolated.
    ({ stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 5_000, maxBuffer: 1_000_000, encoding: "utf8" },
    ));
  } catch (error) {
    onDiagnostic?.(
      "warning",
      `PowerShell browser-title lookup failed (${getSafeErrorCode(error)}); microphone registry detection continues.`,
    );
    return [];
  }
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(stdout);
  } catch (error) {
    throw new Error("PowerShell returned malformed browser-title data.", { cause: error });
  }
  if (!isRecord(snapshot)) throw new Error("Windows returned an invalid meeting-detection snapshot.");
  if (typeof snapshot.uiAutomationError === "string") {
    if (snapshot.uiAutomationError !== lastUiAutomationDiagnostic) {
      onDiagnostic?.(
        "warning",
        "Windows could not inspect browser call controls. Browser microphone detection remains available.",
      );
      lastUiAutomationDiagnostic = snapshot.uiAutomationError;
    }
  } else {
    lastUiAutomationDiagnostic = null;
  }
  const meetWindows = snapshot.googleMeetWindows;
  if (!Array.isArray(meetWindows)) return [];
  return meetWindows
    .filter((window): window is MeetWindow =>
      isRecord(window) &&
      typeof window.processId === "string" &&
      typeof window.title === "string" &&
      typeof window.activeCall === "boolean" &&
      isBrowserMeetingAppId(window.browserAppId),
    );
}

const readGoogleMeetWindowsCached = createMeetWindowReader(readGoogleMeetWindows, Date.now, WINDOW_REFRESH_MS);
const readMeetingAppsCached = createMeetingProcessReader(readMeetingProcessList);

function getSafeErrorCode(error: unknown): string {
  if (!isRecord(error)) return "unknown";
  const errorText = [error.message, error.stderr]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  if (/execution policy|running scripts is disabled/i.test(errorText)) {
    return "execution-policy-blocked";
  }
  if (typeof error.code === "string" || typeof error.code === "number") {
    return String(error.code);
  }
  if (error.killed === true) return "timeout";
  return "unknown";
}

export class MeetingDetector {
  private readonly readUsage: NonNullable<MeetingDetectorOptions["readUsage"]>;
  private readonly now: () => number;
  private readonly monotonicNow: () => number;
  private readonly setTimer: NonNullable<MeetingDetectorOptions["setTimer"]>;
  private readonly clearTimer: NonNullable<MeetingDetectorOptions["clearTimer"]>;
  private readonly onDetected: MeetingDetectorOptions["onDetected"];
  private readonly onRecordingPromptChanged: MeetingDetectorOptions["onRecordingPromptChanged"];
  private readonly onPromptCleared: MeetingDetectorOptions["onPromptCleared"];
  private readonly logs: MeetingDetectionLog[] = [];
  private readonly suppressedSessions = new Set<string>();
  private readonly preferences: MeetingDetectionSettings = {
    enabled: false,
    watchedApps: [],
  };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pollInFlight = false;
  private pendingSession: ActiveMicrophoneSession | null = null;
  private pendingPollCount = 0;
  private pollDurationMs = 0;
  private nextPollDelayMs = SLOW_POLL_INTERVAL_MS;
  private lastObservedStatus: string | null = null;
  private promptShown = false;
  private recordingSession: ActiveMicrophoneSession | null = null;
  private idleSince: number | null = null;
  private endPromptShown = false;
  private keepPromptSuppressedUntil = 0;
  private snoozedUntil = 0;

  constructor(options: MeetingDetectorOptions) {
    this.readUsage = options.readUsage ?? readWindowsMeetingSessions;
    this.now = options.now ?? Date.now;
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
    this.onDetected = options.onDetected;
    this.onRecordingPromptChanged = options.onRecordingPromptChanged;
    this.onPromptCleared = options.onPromptCleared;
  }

  configure(settings: MeetingDetectionSettings): void {
    this.preferences.enabled = settings.enabled;
    this.preferences.watchedApps = [...new Set(settings.watchedApps)];
    this.lastObservedStatus = null;
    if (!settings.enabled) {
      this.clearPendingPrompt();
      if (this.recordingSession) this.startPolling();
      else this.stopPolling();
      this.logPoll(
        "disabled",
        "detection disabled",
        "detection disabled; microphone polling is stopped",
        [],
        { microphoneApps: [], windowTitleChecks: [] },
      );
      return;
    }
    if (
      this.pendingSession &&
      !this.preferences.watchedApps.includes(this.pendingSession.appId)
    ) {
      this.clearPendingPrompt();
    }
    this.startPolling();
  }

  getLogs(): MeetingDetectionLog[] {
    return this.logs.map((entry) => ({
      ...entry,
      ...(entry.poll
        ? {
            poll: {
              ...entry.poll,
              microphoneApps: entry.poll.microphoneApps.map((app) => ({ ...app })),
              windowTitleChecks: entry.poll.windowTitleChecks.map((check) => ({ ...check })),
            },
          }
        : {}),
    })).reverse();
  }

  reportDiagnostic(level: MeetingDetectionLog["level"], message: string): void {
    this.log(level, message);
  }

  reportPromptShown(session: ActiveMicrophoneSession): void {
    const latency = session.startedAtMs === undefined
      ? null
      : Math.max(0, this.now() - session.startedAtMs);
    this.log("info", "Meeting prompt shown.", session.appName, undefined, {
      pollDurationMs: this.pollDurationMs,
      microphoneStartedAt: session.startedAtMs === undefined
        ? null
        : new Date(session.startedAtMs).toISOString(),
      promptLatencyMs: latency,
    });
  }

  clearLogs(): void {
    this.logs.length = 0;
  }

  snoozeForOneHour(): number {
    this.snoozedUntil = this.now() + SNOOZE_MS;
    if (!this.recordingSession) this.clearPendingPrompt();
    this.log("info", "Meeting detection snoozed for one hour.");
    return this.snoozedUntil;
  }

  dismissCurrentPrompt(): void {
    if (!this.pendingSession || !this.promptShown) return;
    this.suppressedSessions.add(getSessionGroupId(this.pendingSession));
    this.log("info", "Meeting prompt dismissed until this microphone session ends.", this.pendingSession.appName);
    this.clearPendingPrompt();
  }

  confirmRecordingStarted(sessionId: string): boolean {
    if (!this.pendingSession || this.pendingSession.sessionId !== sessionId || !this.promptShown) {
      return false;
    }
    this.recordingSession = this.pendingSession;
    this.pendingSession = null;
    this.pendingPollCount = 0;
    this.promptShown = false;
    this.idleSince = null;
    this.endPromptShown = false;
    this.keepPromptSuppressedUntil = 0;
    this.log("info", "Detection-started recording confirmed.", this.recordingSession.appName);
    this.onRecordingPromptChanged(this.recordingSession, "recording");
    return true;
  }

  recordStartFailed(): void {
    this.log("warning", "Could not start the detection-requested recording.", this.pendingSession?.appName);
  }

  keepRecording(): void {
    if (!this.recordingSession || !this.endPromptShown) return;
    this.keepPromptSuppressedUntil = this.now() + KEEP_RECORDING_SUPPRESSION_MS;
    this.endPromptShown = false;
    this.log("info", "End-of-call prompt suppressed for five minutes.", this.recordingSession.appName);
    this.onRecordingPromptChanged(this.recordingSession, "recording");
  }

  confirmRecordingStopped(): void {
    if (!this.recordingSession) return;
    this.log("info", "Detection-started recording stopped.", this.recordingSession.appName);
    this.suppressedSessions.add(getSessionGroupId(this.recordingSession));
    this.recordingSession = null;
    this.idleSince = null;
    this.endPromptShown = false;
    this.keepPromptSuppressedUntil = 0;
    this.onPromptCleared();
  }

  async pollNow(): Promise<void> {
    if ((!this.preferences.enabled && !this.recordingSession) || this.pollInFlight) return;
    this.pollInFlight = true;
    const pollStartedAt = this.monotonicNow();
    try {
      const usage = await this.readUsage();
      const snapshot: MeetingDetectionUsageSnapshot = Array.isArray(usage)
        ? { sessions: usage, microphoneApps: [], windowTitleChecks: [] }
        : usage;
      this.pollDurationMs = Math.max(0, Math.round(this.monotonicNow() - pollStartedAt));
      this.nextPollDelayMs = getMeetingDetectionPollInterval(snapshot, Boolean(this.recordingSession));
      this.processUsageSnapshot(snapshot.sessions, snapshot);
    } catch (error) {
      this.pollDurationMs = Math.max(0, Math.round(this.monotonicNow() - pollStartedAt));
      this.nextPollDelayMs = this.recordingSession ? FAST_POLL_INTERVAL_MS : SLOW_POLL_INTERVAL_MS;
      this.log("error", `Microphone-use check failed (${getSafeErrorCode(error)}).`);
      this.logPoll(
        this.preferences.enabled ? "idle" : "recording",
        "lookup error",
        "microphone registry or browser-title lookup failed; no prompt decision was made",
        [],
        { microphoneApps: [], windowTitleChecks: [] },
      );
    } finally {
      this.pollInFlight = false;
      this.scheduleNextPoll();
    }
  }

  processUsageSnapshot(
    sessions: ActiveMicrophoneSession[],
    sources: Pick<MeetingDetectionUsageSnapshot, "microphoneApps" | "windowTitleChecks"> = {
      microphoneApps: [],
      windowTitleChecks: [],
    },
  ): void {
    const now = this.now();
    const activeSessionGroups = new Set(sessions.map(getSessionGroupId));
    for (const sessionId of this.suppressedSessions) {
      if (!activeSessionGroups.has(sessionId)) this.suppressedSessions.delete(sessionId);
    }

    if (this.recordingSession) {
      const recordingSourceIsActive = activeSessionGroups.has(getSessionGroupId(this.recordingSession));
      if (recordingSourceIsActive) {
        this.idleSince = null;
        if (this.endPromptShown) {
          this.endPromptShown = false;
          this.log("info", "Microphone activity resumed.", this.recordingSession.appName);
          this.onRecordingPromptChanged(this.recordingSession, "recording");
        }
        this.logPoll(
          "recording",
          "recording active",
          "recording is active; a detection prompt is not expected",
          sessions,
          sources,
          this.recordingSession,
        );
        return;
      }

      if (this.idleSince === null) this.idleSince = now;
      if (
        !this.endPromptShown &&
        now - this.idleSince >= CALL_IDLE_MS &&
        now >= this.keepPromptSuppressedUntil
      ) {
        this.endPromptShown = true;
        this.log("warning", "Call microphone activity has been idle for 20 seconds.", this.recordingSession.appName);
        this.onRecordingPromptChanged(this.recordingSession, "call-ended");
      }
      this.logPoll(
        this.endPromptShown ? "call-ended" : "recording",
        this.endPromptShown
          ? "call-end prompt"
          : now < this.keepPromptSuppressedUntil
            ? "call-end suppressed"
            : "recording active",
        this.endPromptShown
          ? "call-end prompt is active"
          : now < this.keepPromptSuppressedUntil
            ? "end prompt suppressed for five minutes"
            : "microphone inactivity has not reached the 20-second threshold",
        sessions,
        sources,
        this.recordingSession,
      );
      return;
    }

    if (!this.preferences.enabled) {
      this.logPoll("disabled", "detection disabled", "detection disabled", sessions, sources);
      return;
    }
    if (now < this.snoozedUntil) {
      this.clearPendingPrompt();
      this.logPoll("snoozed", "snoozed", "detection snoozed for one hour", sessions, sources);
      return;
    }

    const watchedSessions = sessions.filter((session) => this.preferences.watchedApps.includes(session.appId));
    const candidate = watchedSessions
      .filter((session) => !this.suppressedSessions.has(getSessionGroupId(session)))
      .sort((left, right) => Number(left.confidence === "low") - Number(right.confidence === "low"))[0];
    const suppressedCandidate = watchedSessions.find((session) =>
      this.suppressedSessions.has(getSessionGroupId(session)),
    );
    const observedStatus = candidate
      ? `active:${candidate.appId}:${candidate.source ?? "windows"}`
      : suppressedCandidate
        ? `suppressed:${suppressedCandidate.appId}`
        : "none";
    if (observedStatus !== this.lastObservedStatus) {
      this.lastObservedStatus = observedStatus;
      this.log(
        "info",
        candidate
          ? candidate.source === "windows-ui-automation"
            ? "Google Meet's active-call control was detected through Windows UI Automation."
            : "Active microphone use matched a watched app."
          : suppressedCandidate
            ? "Microphone session is suppressed until activity ends."
            : "No active microphone use matched a watched app.",
        candidate?.appName,
      );
    }
    if (!candidate) {
      this.clearPendingPrompt();
      this.logPoll(
        "idle",
        suppressedCandidate
          ? "suppressed"
          : sessions.length === 0
            ? "no active call detected"
            : "no watched app",
        suppressedCandidate
          ? "suppressed session"
          : sessions.length === 0
            ? "microphone not in use"
            : "no watched app microphone session",
        sessions,
        sources,
        suppressedCandidate,
      );
      return;
    }
    const newCandidate =
      !this.pendingSession ||
      getSessionGroupId(this.pendingSession) !== getSessionGroupId(candidate);
    if (newCandidate) {
      this.clearPendingPrompt();
      this.pendingSession = candidate;
      this.pendingPollCount = 1;
      this.log("info", "Confirming microphone activity.", candidate.appName);
    } else if (!this.promptShown) {
      this.pendingSession = candidate;
      this.pendingPollCount += 1;
    }
    const requiresBrowserConfirmation =
      candidate.confidence === "low" && candidate.source !== "windows-ui-automation";
    if (!this.promptShown && (!requiresBrowserConfirmation || this.pendingPollCount >= 2)) {
      this.promptShown = true;
      this.log("info", "Meeting microphone activity confirmed.", candidate.appName);
      this.onDetected(candidate);
      this.logPoll(
        "prompted",
        "accepted",
        "prompt emitted; window visibility or queue status is logged by the prompt controller",
        sessions,
        sources,
        candidate,
      );
      return;
    }
    this.logPoll(
      this.promptShown ? "prompted" : "confirming",
      this.promptShown ? "accepted" : "pending confirmation",
      this.promptShown
        ? "prompt already emitted for this microphone session"
        : "waiting for one confirming browser microphone poll",
      sessions,
      sources,
      candidate,
    );
  }

  stop(): void {
    this.stopPolling();
    const hadPendingPrompt = this.promptShown;
    const hadRecordingPrompt = this.recordingSession !== null;
    this.recordingSession = null;
    this.clearPendingPrompt();
    if (hadRecordingPrompt && !hadPendingPrompt) this.onPromptCleared();
  }

  private startPolling(): void {
    if (this.timer) return;
    void this.pollNow();
  }

  private stopPolling(): void {
    if (!this.timer) return;
    this.clearTimer(this.timer);
    this.timer = null;
  }

  private scheduleNextPoll(): void {
    if ((!this.preferences.enabled && !this.recordingSession) || this.timer) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.pollNow();
    }, this.nextPollDelayMs);
    this.timer.unref?.();
  }

  private clearPendingPrompt(): void {
    if (this.promptShown) this.onPromptCleared();
    this.pendingSession = null;
    this.pendingPollCount = 0;
    this.promptShown = false;
  }

  private log(
    level: MeetingDetectionLog["level"],
    message: string,
    appName?: string,
    poll?: MeetingDetectionPollDetails,
    timing?: MeetingDetectionLog["timing"],
  ): void {
    this.logs.push({
      id: createHash("sha256").update(`${this.now()}-${this.logs.length}-${message}`).digest("hex").slice(0, 16),
      timestamp: new Date(this.now()).toISOString(),
      level,
      ...(appName ? { appName } : {}),
      message,
      ...(timing ? { timing } : {}),
      ...(poll ? { poll } : {}),
    });
    if (this.logs.length > MAX_LOG_ENTRIES) this.logs.splice(0, this.logs.length - MAX_LOG_ENTRIES);
  }

  private logPoll(
    detectorState: MeetingDetectionPollDetails["detectorState"],
    reason: MeetingDetectionReason,
    promptNotShownReason: string,
    sessions: ActiveMicrophoneSession[],
    sources: Pick<MeetingDetectionUsageSnapshot, "microphoneApps" | "windowTitleChecks">,
    matchedSession?: ActiveMicrophoneSession,
  ): void {
    const matched = matchedSession ?? this.recordingSession ?? this.pendingSession ??
      sessions.find((session) => this.preferences.watchedApps.includes(session.appId));
    const browserMicDetected = sources.microphoneApps.some(
      (app) => isBrowserMeetingAppId(app.appId) && app.usingMic,
    ) || sessions.some((session) =>
      isBrowserMeetingAppId(session.appId) && session.source !== "windows-ui-automation",
    );
    const meetTitleMatched = sources.windowTitleChecks.some((check) => check.titleMatched);
    const browserCallDetected = sources.windowTitleChecks.some((check) => check.activeCallControl === true) ||
      sessions.some((session) => session.source === "windows-ui-automation");
    this.log("debug", "Meeting detection poll completed.", matched?.appName, {
      detectionEnabled: this.preferences.enabled,
      lastPollTime: new Date(this.now()).toISOString(),
      pollDurationMs: this.pollDurationMs,
      microphoneStartedAt: matched?.startedAtMs === undefined
        ? null
        : new Date(matched.startedAtMs).toISOString(),
      promptLatencyMs: matched?.startedAtMs === undefined
        ? null
        : Math.max(0, this.now() - matched.startedAtMs),
      microphoneApps: sources.microphoneApps,
      windowTitleChecks: sources.windowTitleChecks,
      browserMicDetected,
      meetTitleMatched,
      browserCallDetected,
      browserActivityDetected: browserMicDetected || browserCallDetected,
      matchedService: matched?.appName ?? null,
      confidence: matched?.confidence ?? null,
      reason,
      detectorState,
      promptNotShownReason,
    });
  }
}

function isRawMicrophoneSession(value: unknown): value is RawMicrophoneSession {
  return (
    typeof value === "object" &&
    value !== null &&
    "key" in value &&
    typeof value.key === "string" &&
    (!("start" in value) || typeof value.start === "string" || typeof value.start === "number") &&
    (!("stop" in value) || typeof value.stop === "string" || typeof value.stop === "number")
  );
}

function parseRegistryTimestamp(value: string | number): bigint | null {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;
  try {
    return BigInt(text);
  } catch {
    return null;
  }
}
