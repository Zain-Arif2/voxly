import { ClipboardItem, clipboard, globalShortcut } from "electron";
import { execFile } from "node:child_process";
import type { UiohookKeyboardEvent } from "uiohook-napi";
import type {
  AssistantAppContext,
  PasteDiagnosticLog,
  PasteResult,
  ShortcutAutoInsertResult,
  PasteSelfTestResult,
  ShortcutEvent,
} from "../shared/contracts";
import { friendlyAppName } from "../shared/appName";
import { categorizeActiveApp } from "../shared/activeAppContext";
import { captureSelectionWithClipboard } from "./clipboardSelection";
import {
  decideShortcutAutoInsert,
  OncePerSessionOperation,
  skippedShortcutInsert,
} from "../shared/shortcutAutoInsert";

interface ForegroundTarget {
  handle: number;
  processName: string;
  appContext: AssistantAppContext;
  wasMaximized: boolean;
}

type ShortcutCallbacks = {
  onStart: (sessionId: string, task: "voice" | "selection-rewrite") => string | null;
  onEvent: (event: ShortcutEvent) => void;
};

const FALLBACK_SHORTCUT = "Control+Shift+Space";
const PASTE_SELF_TEST_ACCELERATOR = "Control+Alt+F24";
const PASTE_SELF_TEST_TIMEOUT_MS = 60_000;
const PASTE_DIAGNOSTIC_LIMIT = 50;
const PASTE_SELF_TEST_TEXT = "Voxly paste self-test: The quick brown fox 123.";

type ModifierName = "ctrlKey" | "shiftKey" | "altKey" | "metaKey";

interface ParsedShortcut {
  accelerator: string;
  modifiers: Set<ModifierName>;
  primaryKey: string | null;
}

export class PasteService {
  private readonly targets = new Map<string, ForegroundTarget | null>();
  private readonly targetCaptures = new Map<string, Promise<string | null>>();
  private readonly selectionCaptures = new Map<string, Promise<string>>();
  private readonly diagnostics: PasteDiagnosticLog[] = [];
  private readonly shortcutInsertOperations = new OncePerSessionOperation<ShortcutAutoInsertResult>();
  private selfTestTimer: ReturnType<typeof setTimeout> | null = null;
  private selfTestRegistered = false;
  private selfTestCallback: ((result: PasteSelfTestResult) => void) | null = null;

  async captureForegroundTarget(sessionId: string): Promise<string | null> {
    const capture = (async () => {
      try {
        const target = await getForegroundTarget();
        this.targets.set(sessionId, target);
        return target?.processName ?? null;
      } catch (error) {
        console.error("Could not identify the foreground application before capture.", error);
        this.targets.set(sessionId, null);
        return null;
      }
    })();
    this.targetCaptures.set(sessionId, capture);
    try {
      return await capture;
    } finally {
      if (this.targetCaptures.get(sessionId) === capture) {
        this.targetCaptures.delete(sessionId);
      }
    }
  }

  async captureSelectedText(sessionId: string): Promise<string> {
    const capture = (async () => {
      await this.targetCaptures.get(sessionId);
      const target = this.targets.get(sessionId);
      if (!target) throw new Error("The selected text could not be captured from the active app.");
      return captureSelectionWithClipboard(
        snapshotClipboard,
        async () => { clipboard.clear(); },
        () => sendCopyShortcutToTarget(target),
        async () => clipboard.readText(),
        restoreClipboard,
      );
    })();
    this.selectionCaptures.set(sessionId, capture);
    try {
      return await capture;
    } catch (error) {
      if (this.selectionCaptures.get(sessionId) === capture) {
        this.selectionCaptures.delete(sessionId);
      }
      throw error;
    }
  }

  async getCapturedSelection(sessionId: string): Promise<string> {
    const capture = this.selectionCaptures.get(sessionId);
    if (!capture) throw new Error("No selected text was captured for this rewrite.");
    try {
      return await capture;
    } finally {
      if (this.selectionCaptures.get(sessionId) === capture) {
        this.selectionCaptures.delete(sessionId);
      }
    }
  }

  async peekCapturedSelection(sessionId: string): Promise<string> {
    const capture = this.selectionCaptures.get(sessionId);
    if (!capture) throw new Error("No selected text was captured for this rewrite.");
    return capture;
  }

  discardCapturedSelection(sessionId: string): void {
    this.selectionCaptures.delete(sessionId);
  }

  getCapturedAppContext(sessionId: string): AssistantAppContext | null {
    return this.targets.get(sessionId)?.appContext ?? null;
  }

  async pasteText(sessionId: string, text: string): Promise<PasteResult> {
    await this.targetCaptures.get(sessionId);
    const action = sessionId.startsWith("paste-self-test-") ? "self-test" : "paste";
    const target = this.targets.get(sessionId) ?? null;
    this.targets.delete(sessionId);
    if (!text.trim()) {
      this.recordDiagnostic(action, "failed", target?.processName ?? null, "There is no text to paste.");
      throw new Error("There is no text to paste.");
    }

    let previousClipboard: ClipboardSnapshot | null = null;
    try {
      previousClipboard = await snapshotClipboard();
    } catch (error) {
      console.error("Could not capture the current clipboard; Voxly will leave its text on the clipboard.", error);
      this.recordDiagnostic(
        action,
        "warning",
        target?.processName ?? null,
        "The previous clipboard could not be read; Voxly will leave its text on the clipboard.",
      );
    }
    try {
      await clipboard.writeText(text);
    } catch (error) {
      console.error("Could not write the paste text to the clipboard.", error);
      this.recordDiagnostic(action, "failed", target?.processName ?? null, "Could not write to the clipboard.");
      throw error;
    }
    if (!target) {
      const result = {
        status: "copied",
        foregroundApp: null,
        message: "Copied. Choose a destination app and paste it.",
      } satisfies PasteResult;
      this.recordDiagnostic(action, result.status, result.foregroundApp, result.message);
      return result;
    }

    try {
      await sendPasteToTarget(target);
      await delay(650);
      try {
        if (previousClipboard && (await clipboard.readText()) === text) {
          await restoreClipboard(previousClipboard);
        }
      } catch (error) {
        console.error("Text was pasted, but the previous clipboard could not be restored.", error);
        this.recordDiagnostic(
          action,
          "warning",
          target.processName,
          "Text was pasted, but the previous clipboard could not be restored.",
        );
      }
      const result = {
        status: "pasted",
        foregroundApp: target.processName,
        message: `Inserted into ${friendlyAppName(target.processName) ?? "the destination app"}.`,
      } satisfies PasteResult;
      this.recordDiagnostic(action, result.status, result.foregroundApp, result.message);
      return result;
    } catch (error) {
      console.error("Could not paste into the original foreground application.", error);
      const result = {
        status: "copied",
        foregroundApp: target.processName,
        message: "Copied. Paste it into the destination app manually.",
      } satisfies PasteResult;
      this.recordDiagnostic(action, result.status, result.foregroundApp, result.message);
      return result;
    }
  }

  autoInsertShortcutResult(
    sessionId: string,
    text: string,
    enabled: boolean,
  ): Promise<ShortcutAutoInsertResult> {
    if (decideShortcutAutoInsert(enabled, text) === "skip") {
      return Promise.resolve(skippedShortcutInsert(
        text.trim() ? "Automatic insertion is turned off. Use Copy when you are ready." : "There is no result to insert.",
      ));
    }
    return this.shortcutInsertOperations.run(sessionId, async () => this.pasteText(sessionId, text));
  }

  async copyText(text: string): Promise<void> {
    if (!text.trim()) {
      this.recordDiagnostic("copy", "failed", null, "There is no text to copy.");
      throw new Error("There is no text to copy.");
    }

    try {
      clipboard.writeText(text);
      this.recordDiagnostic("copy", "copied", null, "Result copied to the clipboard.");
    } catch (error) {
      console.error("Could not copy the shortcut result to the clipboard.", error);
      this.recordDiagnostic("copy", "failed", null, "Could not write to the clipboard.");
      throw error;
    }
  }

  async getForegroundAppName(): Promise<string | null> {
    return (await getForegroundTarget())?.processName ?? null;
  }

  getDiagnosticLogs(): PasteDiagnosticLog[] {
    return this.diagnostics.map((entry) => ({ ...entry }));
  }

  clearDiagnosticLogs(): void {
    this.diagnostics.length = 0;
  }

  armPasteSelfTest(onResult: (result: PasteSelfTestResult) => void): void {
    if (this.selfTestRegistered) throw new Error("A paste self-test is already armed.");
    const registered = globalShortcut.register(PASTE_SELF_TEST_ACCELERATOR, () => {
      void this.runPasteSelfTest();
    });
    if (!registered) {
      const message = `Could not register ${PASTE_SELF_TEST_ACCELERATOR} for the paste self-test.`;
      this.recordDiagnostic("self-test", "failed", null, message);
      throw new Error(message);
    }

    this.selfTestRegistered = true;
    this.selfTestCallback = onResult;
    this.selfTestTimer = setTimeout(() => {
      this.clearPasteSelfTestRegistration();
      const message = "Paste self-test expired before the shortcut was pressed.";
      this.recordDiagnostic("self-test", "expired", null, message);
      this.selfTestCallback?.({ status: "failed", foregroundApp: null, message });
      this.selfTestCallback = null;
    }, PASTE_SELF_TEST_TIMEOUT_MS);
    this.recordDiagnostic(
      "self-test",
      "armed",
      null,
      `Waiting up to 60 seconds for ${PASTE_SELF_TEST_ACCELERATOR}.`,
    );
  }

  cancelPasteSelfTest(): void {
    if (!this.selfTestRegistered && !this.selfTestTimer) return;
    this.clearPasteSelfTestRegistration();
    this.selfTestCallback = null;
    this.recordDiagnostic("self-test", "cancelled", null, "Paste self-test cancelled.");
  }

  dispose(): void {
    this.cancelPasteSelfTest();
    this.targets.clear();
    this.targetCaptures.clear();
    this.selectionCaptures.clear();
  }

  private async runPasteSelfTest(): Promise<void> {
    const callback = this.selfTestCallback;
    this.clearPasteSelfTestRegistration();
    this.selfTestCallback = null;
    const sessionId = `paste-self-test-${crypto.randomUUID()}`;
    try {
      await this.captureForegroundTarget(sessionId);
      const result = await this.pasteText(sessionId, PASTE_SELF_TEST_TEXT);
      callback?.(result);
    } catch (error) {
      console.error("Paste self-test failed.", error);
      const result: PasteSelfTestResult = {
        status: "failed",
        foregroundApp: null,
        message: "Paste self-test failed. Review the diagnostics log and try again.",
      };
      this.recordDiagnostic("self-test", "failed", null, result.message);
      callback?.(result);
    }
  }

  private clearPasteSelfTestRegistration(): void {
    if (this.selfTestTimer) clearTimeout(this.selfTestTimer);
    this.selfTestTimer = null;
    if (this.selfTestRegistered) {
      globalShortcut.unregister(PASTE_SELF_TEST_ACCELERATOR);
      this.selfTestRegistered = false;
    }
  }

  private recordDiagnostic(
    action: PasteDiagnosticLog["action"],
    status: PasteDiagnosticLog["status"],
    foregroundApp: string | null,
    message: string,
  ): void {
    this.diagnostics.unshift({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      action,
      status,
      foregroundApp,
      message,
    });
    if (this.diagnostics.length > PASTE_DIAGNOSTIC_LIMIT) {
      this.diagnostics.length = PASTE_DIAGNOSTIC_LIMIT;
    }
  }
}

export class ShortcutManager {
  private enabled = false;
  private mode: "hold" | "toggle" = "hold";
  private activeSessionId: string | null = null;
  private activeTask: "voice" | "selection-rewrite" | null = null;
  private configurationQueue: Promise<void> = Promise.resolve();
  private hook: typeof import("uiohook-napi").uIOhook | null = null;
  private keys: typeof import("uiohook-napi").UiohookKey | null = null;
  private keyDownListener: ((event: UiohookKeyboardEvent) => void) | null = null;
  private keyUpListener: ((event: UiohookKeyboardEvent) => void) | null = null;
  private shortcut: ParsedShortcut | null = null;
  private registeredFallbacks: string[] = [];
  private lastToggleAt = 0;
  private lastRewriteToggleAt = 0;
  private rewriteShortcut: ParsedShortcut | null = null;

  constructor(private readonly callbacks: ShortcutCallbacks) {}

  configure(
    enabled: boolean,
    mode = this.mode,
    accelerator = "Control+Shift",
    rewriteAccelerator = "",
  ): Promise<void> {
    const operation = this.configurationQueue.then(() =>
      this.applyConfiguration(enabled, mode, accelerator, rewriteAccelerator),
    );
    this.configurationQueue = operation.catch(() => undefined);
    return operation;
  }

  private async applyConfiguration(
    enabled: boolean,
    mode: "hold" | "toggle",
    accelerator: string,
    rewriteAccelerator: string,
  ): Promise<void> {
    const shortcut = parseShortcut(accelerator);
    const rewrite = rewriteAccelerator.trim() ? parseShortcut(rewriteAccelerator) : null;
    if (rewrite && !rewrite.primaryKey) {
      throw new Error("The rewrite shortcut must include a regular key, such as Control+Alt+R.");
    }
    if (rewrite && rewrite.accelerator === shortcut.accelerator) {
      throw new Error("The rewrite shortcut must be different from the voice shortcut.");
    }
    this.mode = mode;
    this.enabled = enabled;
    this.shortcut = shortcut;
    this.rewriteShortcut = rewrite;
    this.stopListeners();
    if (!enabled && !rewrite) return;

    try {
      const { uIOhook, UiohookKey } = await import("uiohook-napi");
      this.hook = uIOhook;
      this.keys = UiohookKey;
      this.keyDownListener = (event) => this.onKeyDown(event);
      this.keyUpListener = (event) => this.onKeyUp(event);
      uIOhook.on("keydown", this.keyDownListener);
      uIOhook.on("keyup", this.keyUpListener);
      uIOhook.start();
    } catch (error) {
      console.error("Global hold-to-talk hook is unavailable; using the toggle shortcut.", error);
      this.detachHook();
      this.registerFallback();
    }
  }

  stop(): void {
    this.enabled = false;
    this.stopListeners();
  }

  cancelActiveSession(sessionId: string): void {
    if (this.activeSessionId !== sessionId) return;
    this.activeSessionId = null;
    this.activeTask = null;
  }

  private onKeyDown(event: UiohookKeyboardEvent): void {
    if (!this.keys) return;
    if (this.rewriteShortcut && matchesKeyDown(event, this.rewriteShortcut, this.keys)) {
      const now = Date.now();
      if (now - this.lastRewriteToggleAt < 400) return;
      this.lastRewriteToggleAt = now;
      if (this.activeTask === "selection-rewrite") this.finishActiveSession();
      else if (!this.activeSessionId) this.beginSession("selection-rewrite");
      return;
    }
    if (!this.enabled || !this.shortcut || !matchesKeyDown(event, this.shortcut, this.keys)) return;
    if (this.mode === "toggle") {
      const now = Date.now();
      if (now - this.lastToggleAt < 400) return;
      this.lastToggleAt = now;
      if (this.activeSessionId && this.activeTask === "voice") this.finishActiveSession();
      else if (!this.activeSessionId) this.beginSession("voice");
    } else if (!this.activeSessionId) {
      this.beginSession("voice");
    }
  }

  private onKeyUp(event: UiohookKeyboardEvent): void {
    if (
      this.enabled &&
      this.mode === "hold" &&
      this.activeTask === "voice" &&
      this.activeSessionId &&
      this.shortcut &&
      this.keys &&
      endsHoldChord(event, this.shortcut, this.keys)
    ) {
      void this.finishActiveSession();
    }
  }

  private beginSession(task: "voice" | "selection-rewrite"): void {
    if (this.activeSessionId) return;
    const sessionId = `hotkey-${crypto.randomUUID()}`;
    this.activeSessionId = sessionId;
    this.activeTask = task;
    try {
      const sourceApp = this.callbacks.onStart(sessionId, task);
      this.callbacks.onEvent({ phase: "start", sessionId, sourceApp, task });
    } catch (error) {
      console.error("Could not start hold-to-talk capture.", error);
      this.activeSessionId = null;
      this.activeTask = null;
    }
  }

  private finishActiveSession(): void {
    const sessionId = this.activeSessionId;
    if (!sessionId) return;
    const task = this.activeTask ?? "voice";
    this.activeSessionId = null;
    this.activeTask = null;
    this.callbacks.onEvent({ phase: "stop", sessionId, sourceApp: null, task });
  }

  private stopListeners(): void {
    for (const accelerator of this.registeredFallbacks) globalShortcut.unregister(accelerator);
    this.registeredFallbacks = [];
    this.detachHook();
    if (this.activeSessionId) void this.finishActiveSession();
  }

  private detachHook(): void {
    if (!this.hook) return;
    if (this.keyDownListener) this.hook.removeListener("keydown", this.keyDownListener);
    if (this.keyUpListener) this.hook.removeListener("keyup", this.keyUpListener);
    try {
      this.hook.stop();
    } catch (error) {
      console.error("Could not stop the global keyboard hook.", error);
    }
    this.hook = null;
    this.keys = null;
    this.keyDownListener = null;
    this.keyUpListener = null;
  }

  private registerFallback(): void {
    const registrations: Array<{ accelerator: string; callback: () => void }> = [];
    if (this.enabled && this.shortcut) {
      const fallback = this.shortcut.primaryKey ? this.shortcut.accelerator : FALLBACK_SHORTCUT;
      registrations.push({
        accelerator: fallback,
        callback: () => {
          if (this.activeSessionId && this.activeTask === "voice") this.finishActiveSession();
          else if (!this.activeSessionId) this.beginSession("voice");
        },
      });
    }
    if (this.rewriteShortcut) {
      registrations.push({
        accelerator: this.rewriteShortcut.accelerator,
        callback: () => {
          if (this.activeTask === "selection-rewrite") this.finishActiveSession();
          else if (!this.activeSessionId) this.beginSession("selection-rewrite");
        },
      });
    }
    for (const { accelerator, callback } of registrations) {
      if (!globalShortcut.register(accelerator, callback)) {
        for (const registered of this.registeredFallbacks) globalShortcut.unregister(registered);
        this.registeredFallbacks = [];
        throw new Error(`Could not register the ${accelerator} fallback shortcut.`);
      }
      this.registeredFallbacks.push(accelerator);
    }
  }
}

function parseShortcut(value: string): ParsedShortcut {
  const tokens = value.split("+").map((token) => token.trim()).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 4) {
    throw new Error("Enter a shortcut such as Control+Shift, Control+Escape, or Control+Shift+Space.");
  }
  const modifiers = new Set<ModifierName>();
  const primaryKeys: string[] = [];
  const modifierAliases: Record<string, ModifierName> = {
    control: "ctrlKey",
    ctrl: "ctrlKey",
    shift: "shiftKey",
    alt: "altKey",
    meta: "metaKey",
    win: "metaKey",
    windows: "metaKey",
  };
  for (const token of tokens) {
    const modifier = modifierAliases[token.toLowerCase()];
    if (modifier) {
      if (modifiers.has(modifier)) throw new Error("A modifier cannot appear twice in a shortcut.");
      modifiers.add(modifier);
      continue;
    }
    const normalized = normalizePrimaryKey(token);
    if (!normalized) throw new Error(`Unsupported shortcut key: ${token}.`);
    primaryKeys.push(normalized);
  }
  if (modifiers.size === 0 || primaryKeys.length > 1) {
    throw new Error("A shortcut needs at least one modifier and no more than one regular key.");
  }

  const canonicalModifiers: Array<[ModifierName, string]> = [
    ["ctrlKey", "Control"],
    ["shiftKey", "Shift"],
    ["altKey", "Alt"],
    ["metaKey", "Meta"],
  ];
  const parts = canonicalModifiers
    .filter(([key]) => modifiers.has(key))
    .map(([, label]) => label);
  if (primaryKeys.length) parts.push(primaryKeys[0]);
  return { accelerator: parts.join("+"), modifiers, primaryKey: primaryKeys[0] ?? null };
}

function normalizePrimaryKey(value: string): string | null {
  const key = value.toLowerCase();
  if (key === "esc" || key === "escape") return "Escape";
  if (key === "space" || key === "spacebar") return "Space";
  if (key === "return") return "Enter";
  if (/^[a-z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(key)) return key.toUpperCase();
  const namedKeys: Record<string, string> = {
    enter: "Enter",
    tab: "Tab",
    backspace: "Backspace",
    delete: "Delete",
    insert: "Insert",
    home: "Home",
    end: "End",
    pageup: "PageUp",
    pagedown: "PageDown",
    arrowup: "ArrowUp",
    arrowdown: "ArrowDown",
    arrowleft: "ArrowLeft",
    arrowright: "ArrowRight",
  };
  return namedKeys[key] ?? null;
}

function matchesKeyDown(
  event: UiohookKeyboardEvent,
  shortcut: ParsedShortcut,
  keys: typeof import("uiohook-napi").UiohookKey,
): boolean {
  if (!hasRequiredModifiers(event, shortcut)) return false;
  if (shortcut.primaryKey) return event.keycode === keycodeFor(shortcut.primaryKey, keys);
  const modifierKeycodes: number[] = [
    keys.Ctrl,
    keys.CtrlRight,
    keys.Shift,
    keys.ShiftRight,
    keys.Alt,
    keys.AltRight,
    keys.Meta,
    keys.MetaRight,
  ];
  return modifierKeycodes
    .includes(event.keycode);
}

function endsHoldChord(
  event: UiohookKeyboardEvent,
  shortcut: ParsedShortcut,
  keys: typeof import("uiohook-napi").UiohookKey,
): boolean {
  return (
    !hasRequiredModifiers(event, shortcut) ||
    (shortcut.primaryKey !== null && event.keycode === keycodeFor(shortcut.primaryKey, keys))
  );
}

function hasRequiredModifiers(
  event: UiohookKeyboardEvent,
  shortcut: ParsedShortcut,
): boolean {
  return [...shortcut.modifiers].every((modifier) => event[modifier]);
}

function keycodeFor(
  key: string,
  keys: typeof import("uiohook-napi").UiohookKey,
): number {
  const keycode = keys[key as keyof typeof keys];
  if (typeof keycode !== "number") throw new Error(`The shortcut key ${key} is unavailable.`);
  return keycode;
}

async function getForegroundTarget(): Promise<ForegroundTarget | null> {
  const script = [
    "Add-Type -TypeDefinition @'",
    "using System;",
    "using System.Text;",
    "using System.Runtime.InteropServices;",
    "public static class VoxlyForegroundWindow {",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
    "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);",
    "  [DllImport(\"user32.dll\")] public static extern bool IsZoomed(IntPtr hWnd);",
    "  [DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);",
    "}",
    "'@",
    "$handle = [VoxlyForegroundWindow]::GetForegroundWindow()",
    "if ($handle -eq [IntPtr]::Zero) { exit 0 }",
    "$processId = [uint32]0",
    "[void][VoxlyForegroundWindow]::GetWindowThreadProcessId($handle, [ref]$processId)",
    "try { $processName = (Get-Process -Id $processId -ErrorAction Stop).ProcessName } catch { $processName = 'Unknown' }",
    "$titleBuffer = New-Object System.Text.StringBuilder 1024",
    "[void][VoxlyForegroundWindow]::GetWindowText($handle, $titleBuffer, $titleBuffer.Capacity)",
    "[pscustomobject]@{ handle = $handle.ToInt64(); processName = $processName; windowTitle = $titleBuffer.ToString(); wasMaximized = [VoxlyForegroundWindow]::IsZoomed($handle) } | ConvertTo-Json -Compress",
  ].join("\n");
  const output = await runPowerShell(script);
  if (!output.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch (error) {
    throw new Error("Windows returned an invalid foreground-window response.", { cause: error });
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("handle" in parsed) ||
    !("processName" in parsed) ||
    !("windowTitle" in parsed)
  ) {
    throw new Error("Windows did not return a foreground-window target.");
  }
  const handle = Number(parsed.handle);
  const processName = String(parsed.processName);
  if (/^(?:voxly|electron)$/i.test(processName)) return null;
  if (!Number.isSafeInteger(handle) || handle <= 0) return null;
  const appContext = categorizeActiveApp(processName, String(parsed.windowTitle));
  return {
    handle,
    processName,
    appContext,
    wasMaximized: "wasMaximized" in parsed && parsed.wasMaximized === true,
  };
}

async function sendPasteToTarget(target: ForegroundTarget): Promise<void> {
  await sendKeyboardShortcutToTarget(target, "^v", "PASTED");
}

async function sendCopyShortcutToTarget(target: ForegroundTarget): Promise<void> {
  await sendKeyboardShortcutToTarget(target, "^c", "COPIED");
}

async function sendKeyboardShortcutToTarget(
  target: ForegroundTarget,
  shortcut: "^v" | "^c",
  confirmation: "PASTED" | "COPIED",
): Promise<void> {
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -TypeDefinition @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class VoxlyPasteWindow {",
    "  [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd);",
    "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int command);",
    "  [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr hWnd);",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
    "  [DllImport(\"user32.dll\")] public static extern bool IsWindow(IntPtr hWnd);",
    "}",
    "'@",
    `$handle = [IntPtr]::new([long]${target.handle})`,
    "if (-not [VoxlyPasteWindow]::IsWindow($handle)) { throw 'The destination window is no longer available.' }",
    // Restore only if the target was minimized during capture, preserving its original maximized state.
    `if ([VoxlyPasteWindow]::IsIconic($handle)) { [void][VoxlyPasteWindow]::ShowWindow($handle, ${target.wasMaximized ? 3 : 9}) }`,
    "if (-not [VoxlyPasteWindow]::SetForegroundWindow($handle)) { throw 'Windows could not focus the destination window.' }",
    "Start-Sleep -Milliseconds 180",
    "if ([VoxlyPasteWindow]::GetForegroundWindow() -ne $handle) { throw 'The destination window did not receive focus; text was not pasted.' }",
    `Start-Sleep -Milliseconds ${shortcut === "^c" ? "60" : "180"}`,
    `[System.Windows.Forms.SendKeys]::SendWait('${shortcut}')`,
    ...(shortcut === "^c" ? ["Start-Sleep -Milliseconds 140"] : []),
    `Write-Output '${confirmation}'`,
  ].join("\n");
  const output = await runPowerShell(script);
  if (!output.includes(confirmation)) {
    throw new Error(shortcut === "^c"
      ? "Windows did not confirm copying the selected text."
      : "Windows did not confirm the paste action.");
  }
}

function runPowerShell(script: string): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encoded,
      ],
      { windowsHide: true, timeout: 8000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || "The Windows PowerShell operation failed.", { cause: error }));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

interface ClipboardSnapshot {
  text: string;
  items: Array<Record<string, Blob | Electron.ClipboardBookmark>>;
}

async function snapshotClipboard(): Promise<ClipboardSnapshot> {
  const text = await clipboard.readText();
  const items: Array<Record<string, Blob | Electron.ClipboardBookmark>> = [];
  for (const item of await clipboard.read()) {
    const data: Record<string, Blob | Electron.ClipboardBookmark> = {};
    for (const type of item.types) {
      data[type] = await item.getType(type);
    }
    if (Object.keys(data).length > 0) items.push(data);
  }
  return { text, items };
}

async function restoreClipboard(snapshot: ClipboardSnapshot): Promise<void> {
  if (snapshot.items.length === 0) {
    if (snapshot.text) {
      await clipboard.writeText(snapshot.text);
    } else {
      clipboard.clear();
    }
    return;
  }

  try {
    await clipboard.write(snapshot.items.map((item) => new ClipboardItem(item)));
  } catch (error) {
    console.error("Rich clipboard restoration failed; restoring plain text only.", error);
    if (snapshot.text) await clipboard.writeText(snapshot.text);
    else clipboard.clear();
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
