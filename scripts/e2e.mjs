import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { _electron as electron } from "playwright";

const require = createRequire(import.meta.url);
const projectRoot = process.cwd();
const testRoot = await mkdtemp(join(tmpdir(), "voxly-electron-e2e-"));
const userDataPath = join(testRoot, "user-data");
const databasePath = join(userDataPath, "voxly.db");
const launcherPath = join(projectRoot, "scripts", "e2e-main.cjs");
const e2eSecret = randomBytes(24).toString("hex");
const rendererErrors = [];
const mainErrors = [];
const mainOutput = [];
const monitoredPages = new WeakSet();
let application = null;
let page = null;

await mkdir(userDataPath, { recursive: true });

function monitorPage(target) {
  if (monitoredPages.has(target)) return;
  monitoredPages.add(target);
  target.on("console", (message) => {
    if (message.type() === "error") rendererErrors.push(message.text());
  });
  target.on("pageerror", (error) => rendererErrors.push(error.stack ?? error.message));
}

async function launchApp() {
  const launchEnv = { ...process.env, VOXYLY_E2E_USER_DATA: userDataPath };
  delete launchEnv.ELECTRON_RUN_AS_NODE;
  delete launchEnv.VOXYLY_SMOKE_USER_DATA;
  const instance = await electron.launch({
    executablePath: require("electron"),
    args: [launcherPath],
    cwd: projectRoot,
    env: launchEnv,
    timeout: 30_000,
  });
  instance.on("window", monitorPage);
  instance.on("console", (message) => {
    if (message.type() === "error") mainErrors.push(message.text());
  });
  const child = instance.process();
  child.stdout?.on("data", (chunk) => mainOutput.push(chunk.toString()));
  child.stderr?.on("data", (chunk) => mainOutput.push(chunk.toString()));
  await instance.firstWindow({ timeout: 30_000 });
  const deadline = Date.now() + 30_000;
  let mainPage = null;
  while (Date.now() < deadline) {
    mainPage = instance.windows().find((candidate) => {
      const currentUrl = candidate.url();
      if (currentUrl === "about:blank") return false;
      const route = new URL(currentUrl).hash.slice(1).split("?")[0];
      return !["/widget", "/shortcut", "/spotlight", "/meeting-prompt"].includes(route);
    }) ?? null;
    if (mainPage) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(mainPage, "the main Voxly window should open beside the notch overlay");
  monitorPage(mainPage);
  await mainPage.waitForLoadState("domcontentloaded");
  assert.equal(
    await mainPage.evaluate(() => document.visibilityState),
    "visible",
    "the main Voxly window should be visible on normal startup",
  );
  mainPage.setDefaultTimeout(10_000);
  return { instance, page: mainPage };
}

async function waitForWindowByRoute(route, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const target = application.windows().find((candidate) => candidate.url().includes(`#${route}`));
    if (target) return target;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for the ${route} window.`);
}

async function waitForWorkspace(predicate, description, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await page.evaluate(() => window.voxly.getSnapshot());
    if (predicate(snapshot)) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for persisted workspace state: ${description}`);
}

async function navigate(label, heading) {
  const linkName = label === "Meetings" ? /^Meetings(?:\s|$)/ : label;
  await page.getByRole("link", { name: linkName, exact: label !== "Meetings" }).click();
  await page.getByRole("heading", { name: heading, exact: typeof heading === "string" }).waitFor({ state: "visible" });
}

async function clickAndWaitForPageClose(target, buttonName) {
  const closed = target.waitForEvent("close", { timeout: 10_000 });
  const click = target.getByRole("button", { name: buttonName }).click().catch((error) => {
    if (!target.isClosed()) throw error;
  });
  await Promise.all([closed, click]);
}

async function installMeetingCaptureMocks(target) {
  await target.evaluate(() => {
    let displayCaptureCount = 0;
    let microphoneCaptureCount = 0;
    const makeTrack = () => ({ kind: "audio", stop() {} });
    class MockMediaStream {
      constructor(tracks = []) { this.tracks = tracks; }
      getTracks() { return this.tracks; }
      getAudioTracks() { return this.tracks.filter((track) => track.kind === "audio"); }
    }
    class MockAudioContext {
      createAnalyser() {
        return { fftSize: 256, getByteTimeDomainData(samples) { samples.fill(128); } };
      }
      createMediaStreamSource() { return { connect() {} }; }
      createMediaStreamDestination() { return { stream: new MockMediaStream([makeTrack()]) }; }
      async resume() {}
      async close() {}
    }
    class MockMediaRecorder extends EventTarget {
      static isTypeSupported() { return true; }
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable = null;
      onerror = null;
      onstop = null;
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        const event = new Event("dataavailable");
        Object.defineProperty(event, "data", {
          value: new Blob([window.__voxlyE2EScenario ?? ""], { type: this.mimeType }),
        });
        this.ondataavailable?.(event);
        this.dispatchEvent(new Event("stop"));
        this.onstop?.();
      }
    }
    Object.defineProperty(window, "AudioContext", { configurable: true, value: MockAudioContext });
    Object.defineProperty(window, "MediaStream", { configurable: true, value: MockMediaStream });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: MockMediaRecorder });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        microphoneCaptureCount += 1;
        return new MockMediaStream([makeTrack()]);
      },
    });
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: async () => {
        displayCaptureCount += 1;
        return new MockMediaStream([makeTrack()]);
      },
    });
    Object.defineProperty(window, "__meetingCaptureCounts", {
      configurable: true,
      value: () => ({ displayCaptureCount, microphoneCaptureCount }),
    });
    Object.defineProperty(window, "__resetMeetingCaptureCounts", {
      configurable: true,
      value: () => {
        displayCaptureCount = 0;
        microphoneCaptureCount = 0;
      },
    });
  });
}

async function runFocusedMeetingPromptScenario() {
  assert.equal(await page.evaluate(() => window.voxly.confirmMeetingRecordingConsent()), true);
  const shortcutPage = await waitForWindowByRoute("/shortcut");
  await installMeetingCaptureMocks(shortcutPage);
  await shortcutPage.evaluate(() => { window.__voxlyE2EScenario = "E2E_MEETING_BUSY"; });
  await application.evaluate(() => globalThis.__voxlyE2E.startShortcutSession());
  try {
    await shortcutPage.waitForFunction(
      () => document.querySelector(".shortcut-overlay")?.dataset.state === "listening",
      null,
      { timeout: 10_000 },
    );
  } catch (error) {
    console.log("Focused shortcut state:", {
      renderer: await shortcutPage.evaluate(() => ({
        state: document.querySelector(".shortcut-overlay")?.dataset.state,
        text: document.querySelector(".shortcut-overlay")?.textContent,
      })),
      main: await application.evaluate(() => globalThis.__voxlyE2E.getOverlayStatus()),
    });
    throw error;
  }
  const shortcutCaptureDeadline = Date.now() + 10_000;
  while (
    Date.now() < shortcutCaptureDeadline &&
    await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()) === 0
  ) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()), 1);
  await application.evaluate(() => globalThis.__voxlyE2E.showMockMeetingPrompt("e2e-focused-busy"));
  const promptPage = await waitForWindowByRoute("/meeting-prompt");
  promptPage.setDefaultTimeout(10_000);
  await installMeetingCaptureMocks(promptPage);
  await promptPage.evaluate(() => window.__resetMeetingCaptureCounts());
  assert.deepEqual(
    await promptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 0 },
    "the isolated busy-capture scenario starts with clean mock counters",
  );
  await promptPage.locator(".meeting-prompt-card").waitFor({ state: "visible" });
  await promptPage.locator(".meeting-audio-option input").uncheck();

  const initialGeometry = await promptPage.evaluate(() => {
    const card = document.querySelector(".meeting-prompt-card");
    const button = document.querySelector(".meeting-prompt-record");
    const rect = button?.getBoundingClientRect();
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      card: card ? { width: card.getBoundingClientRect().width, height: card.getBoundingClientRect().height } : null,
      record: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
    };
  });
  assert.ok(initialGeometry.viewport.width >= 340 && initialGeometry.viewport.width <= 460);
  assert.ok(initialGeometry.card);
  assert.ok(initialGeometry.record);

  await promptPage.getByRole("button", { name: "Record" }).click();
  await promptPage.waitForTimeout(500);
  const busyResponse = await promptPage.evaluate(() => ({
    cardText: document.querySelector(".meeting-prompt-card")?.textContent,
    alerts: [...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent),
    captureCounts: typeof window.__meetingCaptureCounts === "function"
      ? window.__meetingCaptureCounts()
      : null,
  }));
  console.log("Focused busy response:", busyResponse);
  await promptPage.locator('.meeting-prompt-feedback[role="alert"]')
    .getByText(/Recording is already in use/i).waitFor({ state: "visible", timeout: 10_000 });
  const settledGeometry = await promptPage.evaluate(async () => {
    const samples = [];
    await new Promise((resolve) => {
      const start = performance.now();
      const sample = () => {
        const button = document.querySelector(".meeting-prompt-close");
        const rect = button?.getBoundingClientRect();
        samples.push(rect ? [rect.x, rect.y, rect.width, rect.height] : []);
        if (performance.now() - start < 300) requestAnimationFrame(sample);
        else resolve();
      };
      requestAnimationFrame(sample);
    });
    const card = document.querySelector(".meeting-prompt-card");
    const button = document.querySelector(".meeting-prompt-close");
    const buttonRect = button?.getBoundingClientRect();
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      card: card ? { width: card.getBoundingClientRect().width, height: card.getBoundingClientRect().height } : null,
      button: buttonRect ? {
        x: buttonRect.x, y: buttonRect.y, width: buttonRect.width, height: buttonRect.height,
      } : null,
      samples,
    };
  });
  const nativeBounds = await application.evaluate(() => globalThis.__voxlyE2E.getMeetingPromptBounds());
  console.log("Focused meeting prompt geometry:", {
    initial: initialGeometry,
    settled: settledGeometry,
    mainBounds: nativeBounds,
  });
  assert.ok(settledGeometry.viewport.width >= 340 && settledGeometry.viewport.width <= 460);
  assert.ok(settledGeometry.card && settledGeometry.button);
  assert.ok(settledGeometry.button.x >= -1);
  assert.ok(settledGeometry.button.x + settledGeometry.button.width <= settledGeometry.viewport.width + 1);
  assert.doesNotMatch(
    await promptPage.locator('[role="alert"]').innerText(),
    /Error invoking remote method/i,
  );
  assert.deepEqual(
    await promptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 0 },
  );
  await promptPage.getByRole("button", { name: "Dismiss meeting prompt" }).click();
  await application.evaluate(() => globalThis.__voxlyE2E.stopShortcutSession());
  const releaseDeadline = Date.now() + 10_000;
  while (
    Date.now() < releaseDeadline &&
    await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()) !== 0
  ) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()), 0);
  console.log("PASS: focused meeting prompt busy-capture interaction");
}

function inspectDatabase() {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const integrity = database.prepare("PRAGMA integrity_check").get();
    assert.equal(integrity?.integrity_check, "ok", "SQLite integrity check");
    const tables = new Set(database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all().map((row) => row.name));
    for (const name of [
      "profile_and_settings", "history_entries", "meetings", "conversations",
      "messages", "personalization_rules", "mcp_servers",
      "auth_sessions",
    ]) {
      assert.ok(tables.has(name), `SQLite table ${name} exists`);
    }
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

async function run() {
  ({ instance: application, page } = await launchApp());

  const bridge = await page.evaluate(async () => ({
    available: typeof window.voxly?.getSnapshot === "function",
    webSpeechRecognitionAvailable:
      typeof window.SpeechRecognition === "function" ||
      typeof window.webkitSpeechRecognition === "function",
    version: await window.voxly.getVersion(),
    snapshot: await window.voxly.getSnapshot(),
  }));
  assert.equal(bridge.available, true, "preload bridge is exposed");
  console.log(`Electron Web Speech Recognition API exposed: ${bridge.webSpeechRecognitionAvailable}`);
  assert.ok(bridge.version, "version IPC responds");
  assert.equal(
    await application.evaluate(() => globalThis.__voxlyE2E.getUserDataPath()),
    userDataPath,
    "the E2E app uses its temporary userData directory",
  );
  assert.ok(bridge.snapshot.workspace, "first-run workspace is saved after renderer hydration");
  assert.deepEqual(bridge.snapshot.workspace.meetings, [], "new database starts without meetings");
  assert.deepEqual(bridge.snapshot.workspace.conversations, [], "new database starts without conversations");
  assert.equal(bridge.snapshot.workspace.profile.name, "", "new profile starts blank");
  assert.equal(bridge.snapshot.workspace.preferences.theme, "light", "new workspaces default to light theme");
  assert.equal(
    bridge.snapshot.workspace.preferences.shortcutAccelerator,
    "ctrl-shift",
    "a fresh profile defaults to Ctrl + Shift",
  );
  assert.equal(
    bridge.snapshot.workspace.preferences.speechLanguage,
    "roman-urdu-english",
    "new workspaces default to Roman Urdu and English in Latin script",
  );
  assert.equal(bridge.snapshot.workspace.preferences.notchEnabled, true);
  assert.equal(bridge.snapshot.workspace.preferences.notchGlowEnabled, true);
  let trayStatus = await application.evaluate(() => globalThis.__voxlyE2E.getTrayStatus());
  assert.equal(trayStatus.creationAttempted, true, "tray initialization runs during startup");
  const trayDeadline = Date.now() + 5_000;
  while (!trayStatus.created && Date.now() < trayDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    trayStatus = await application.evaluate(() => globalThis.__voxlyE2E.getTrayStatus());
  }
  assert.equal(trayStatus.created, true, `the native Voxly tray is created at startup: ${JSON.stringify(trayStatus)}`);
  assert.equal(trayStatus.iconIsEmpty, false, "the native Voxly tray uses a non-empty image");
  assert.equal(trayStatus.tooltip, "Voxly");
  assert.deepEqual(trayStatus.menuLabels, [
    "Open Voxly",
    "Voice shortcut: Ctrl + Shift",
    "Quit Voxly",
  ]);
  assert.equal(bridge.snapshot.workspace.preferences.soundEnabled, false);
  assert.equal(bridge.snapshot.workspace.preferences.dictationCuesEnabled, true);
  assert.equal(bridge.snapshot.workspace.preferences.meetingCuesEnabled, true);
  assert.equal(bridge.snapshot.workspace.preferences.popupSoundsEnabled, true);
  assert.deepEqual(bridge.snapshot.history, [], "new database starts without history");
  const loginIconStyle = await page.locator(".login-icon svg").evaluate((icon) => {
    const style = getComputedStyle(icon);
    return { width: style.width, height: style.height, strokeWidth: style.strokeWidth, color: style.color };
  });
  assert.deepEqual(loginIconStyle, {
    width: "26px",
    height: "26px",
    strokeWidth: "2.2px",
    color: "rgb(26, 26, 23)",
  });
  console.log("PASS: isolated startup, native modules, preload bridge, and initial SQLite snapshot");

  await page.getByLabel("Local preview only · Work email").fill("voxly-e2e@example.test");
  await page.getByRole("button", { name: "Continue with local preview" }).click();
  await page.getByRole("heading", { name: /What should we call you/ }).waitFor({ state: "visible" });
  await page.getByLabel("Your name").fill("Voxly E2E User");
  await page.getByLabel("What do you do?").fill("E2E tester");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: /Open my workspace/ }).click();
  await page.getByText("Words written", { exact: true }).waitFor({ state: "visible" });
  await page.getByText("Local preview · device only", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await page.getByRole("button", { name: "Back" }).count(), 0, "Back is hidden when workspace history is empty");
  if (process.env.VOXYLY_E2E_MEETING_PROMPT_ONLY === "1") {
    await runFocusedMeetingPromptScenario();
    return;
  }

  assert.equal(await page.locator(".sidebar-shortcut-hint kbd").innerText(), "Ctrl + Shift");
  assert.equal(
    await page.locator(".sidebar-shortcut-hint").getAttribute("title"),
    "Voice shortcut: Ctrl + Shift",
  );
  await navigate("Settings", "Settings");
  assert.equal(
    await page.getByRole("combobox", { name: "Global voice shortcut" }).inputValue(),
    "ctrl-shift",
    "the fresh Settings dropdown defaults to Ctrl + Shift",
  );
  assert.equal(await page.locator(".sidebar-shortcut-hint kbd").innerText(), "Ctrl + Shift");
  await navigate("Home", /A good day to think/);

  const appliedFonts = await page.evaluate(async () => {
    await document.fonts.ready;
    const heading = document.querySelector(".welcome-strip h1");
    return {
      headingFamily: heading ? getComputedStyle(heading).fontFamily : "",
      bodyFamily: getComputedStyle(document.body).fontFamily,
      displayLoaded: document.fonts.check('400 24px "Instrument Serif"'),
      sansLoaded: document.fonts.check('400 14px "Inter Variable"'),
    };
  });
  assert.ok(appliedFonts.headingFamily.includes("Instrument Serif"), "dashboard headline uses the bundled display font");
  assert.ok(appliedFonts.bodyFamily.includes("Inter Variable"), "body copy uses the bundled sans font");
  assert.equal(appliedFonts.displayLoaded, true, "Instrument Serif font face is available offline");
  assert.equal(appliedFonts.sansLoaded, true, "Inter Variable font face is available offline");

  const navIconStyle = await page.locator(".nav-link.active svg").evaluate((icon) => {
    const style = getComputedStyle(icon);
    return { width: style.width, height: style.height, strokeWidth: style.strokeWidth };
  });
  assert.deepEqual(navIconStyle, { width: "20px", height: "20px", strokeWidth: "2.15px" });
  const planIconStyle = await page.locator(".sidebar-plan .plan-icon svg").evaluate((icon) => {
    const style = getComputedStyle(icon);
    return { width: style.width, height: style.height, strokeWidth: style.strokeWidth, color: style.color };
  });
  assert.deepEqual(planIconStyle, {
    width: "20px",
    height: "20px",
    strokeWidth: "2.2px",
    color: "rgb(26, 26, 23)",
  });

  const statCards = page.locator(".stat-card");
  assert.equal(await statCards.nth(0).locator("strong").innerText(), "0");
  assert.equal(await statCards.nth(1).locator("strong").innerText(), "0 min");
  assert.equal(await statCards.nth(2).locator("strong").innerText(), "0");
  assert.equal(await statCards.nth(3).locator("strong").innerText(), "0.0×");
  const initialDashboardText = await page.locator("body").innerText();
  for (const seed of ["Alex Morgan", "Product planning", "Design critique", "A thoughtful follow-up"]) {
    assert.ok(!initialDashboardText.includes(seed), `sample data "${seed}" is absent`);
  }
  assert.equal(await page.getByRole("button", { name: "Refresh Google Calendar" }).isVisible(), true);
  console.log("PASS: clean onboarding and empty Dashboard metrics/data");

  await navigate("Meetings", "Meetings");
  await page.getByText("Bring your calendar into the picture").waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Dismiss calendar connection banner" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.calendarConnectBannerDismissed === true,
    "calendar banner dismissal saved",
  );
  await page.getByRole("tab", { name: "Integrations" }).click();
  await page.getByRole("heading", { name: "Connected", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("heading", { name: "Available", exact: true }).waitFor({ state: "visible" });
  await page.getByText("Google Calendar", { exact: true }).first().waitFor({ state: "visible" });
  await page.getByText("Not connected", { exact: true }).waitFor({ state: "visible" });
  await page.getByRole("tab", { name: /All meetings/ }).click();
  await page.reload();
  await page.getByRole("heading", { name: "Meetings" }).waitFor({ state: "visible" });
  assert.equal(await page.getByRole("button", { name: "Dismiss calendar connection banner" }).count(), 0);
  await navigate("Settings", "Settings");
  const summaryReadyToggle = page.getByRole("switch", { name: "Show a card when a meeting summary is ready" });
  assert.equal(await summaryReadyToggle.getAttribute("aria-checked"), "true");
  await navigate("Meetings", "Meetings");
  await installMeetingCaptureMocks(page);
  await page.evaluate(() => { window.__voxlyE2EScenario = "E2E_MEETING_LONG"; });
  await page.getByRole("button", { name: "Start recording" }).first().click();
  const consentDialog = page.getByRole("dialog", { name: "Recording consent" });
  await consentDialog.getByText(
    "Voxly records audio from your microphone and sends it to Groq to be transcribed and summarized. Recording starts only when you click Record.",
    { exact: true },
  ).waitFor({ state: "visible" });
  assert.deepEqual(await page.evaluate(() => window.__meetingCaptureCounts()), {
    displayCaptureCount: 0,
    microphoneCaptureCount: 0,
  });
  await consentDialog.getByRole("button", { name: "I understand" }).click();
  const recordingDetail = page.locator(".meeting-detail-page");
  await recordingDetail.getByRole("status").filter({ hasText: "Recording" }).waitFor({ state: "visible" });
  assert.deepEqual(await page.evaluate(() => window.__meetingCaptureCounts()), {
    displayCaptureCount: 0,
    microphoneCaptureCount: 1,
  });
  await application.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((candidate) =>
      !candidate.webContents.getURL().includes("#/meeting-prompt") &&
      !candidate.webContents.getURL().includes("#/shortcut") &&
      !candidate.webContents.getURL().includes("#/widget") &&
      !candidate.webContents.getURL().includes("#/spotlight"),
    );
    main?.minimize();
  });
  await recordingDetail.getByRole("button", { name: "Stop recording" }).evaluate((button) => button.click());
  const completionNotch = await waitForWindowByRoute("/meeting-prompt");
  monitorPage(completionNotch);
  await completionNotch.getByText("Saving meeting...", { exact: true }).waitFor({ state: "visible" });
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.some((item) => item.status === "processing"),
    "meeting row is persisted as processing at stop time",
  );
  const savingLayout = await completionNotch.evaluate(() => {
    const card = document.querySelector(".meeting-prompt-card");
    const surface = document.querySelector(".meeting-notch-surface");
    const status = document.querySelector(".meeting-feedback-heading");
    if (!card || !surface || !status) return null;
    const cardRect = card.getBoundingClientRect();
    const statusRect = status.getBoundingClientRect();
    return {
      width: window.innerWidth,
      inside: statusRect.left >= cardRect.left &&
        statusRect.right <= cardRect.right &&
        statusRect.top >= cardRect.top &&
        statusRect.bottom <= cardRect.bottom,
      text: status.textContent,
    };
  });
  assert.ok(savingLayout);
  assert.ok(savingLayout.width >= 220 && savingLayout.width <= 360);
  assert.equal(savingLayout.inside, true, "saving status stays inside the measured card");
  assert.equal(savingLayout.text, "Saving meeting...");
  await completionNotch.getByText("Summary ready", { exact: true }).waitFor({ state: "visible" });
  assert.equal(
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((candidate) =>
      !candidate.webContents.getURL().includes("#/meeting-prompt") &&
      !candidate.webContents.getURL().includes("#/shortcut") &&
      !candidate.webContents.getURL().includes("#/widget") &&
      !candidate.webContents.getURL().includes("#/spotlight"),
    )?.isMinimized() ?? false),
    true,
    "meeting stop and summary completion leave the main window minimized",
  );
  const readyLayout = await completionNotch.evaluate(() => {
    const card = document.querySelector(".meeting-prompt-card");
    const surface = document.querySelector(".meeting-notch-surface");
    const copy = document.querySelector(".meeting-feedback-copy");
    const actions = document.querySelector(".meeting-feedback-actions");
    const title = document.querySelector(".meeting-feedback-title");
    if (!card || !surface || !copy || !actions || !title) return null;
    const box = card.getBoundingClientRect();
    const texts = [...copy.children].map((element) => {
      const rect = element.getBoundingClientRect();
      return { text: element.textContent, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    });
    const buttons = [...actions.querySelectorAll("button")].map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        text: element.innerText,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        position: getComputedStyle(element).position,
      };
    });
    const overlaps = texts.some((text) => buttons.some((button) =>
      text.left < button.right && text.right > button.left &&
      text.top < button.bottom && text.bottom > button.top,
    ));
    const inside = [...texts, ...buttons].every((item) =>
      item.left >= box.left && item.right <= box.right &&
      item.top >= box.top && item.bottom <= box.bottom,
    );
    const titleStyle = getComputedStyle(title);
    const contrast = (foreground, background) => {
      const channels = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      const [r1, g1, b1] = channels(foreground);
      const [r2, g2, b2] = channels(background);
      const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const first = luminance(r1, g1, b1);
      const second = luminance(r2, g2, b2);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    title.textContent = "A very long roadmap review title that must remain readable and end with an ellipsis";
    const longTitleTruncates = title.scrollWidth > title.clientWidth &&
      titleStyle.textOverflow === "ellipsis" &&
      titleStyle.whiteSpace === "nowrap";
    return {
      width: window.innerWidth,
      inside,
      overlaps,
      textPosition: getComputedStyle(copy).position,
      actionsPosition: getComputedStyle(actions).position,
      buttonPositions: buttons.map((button) => button.position),
      buttonGap: Number.parseFloat(getComputedStyle(actions).gap),
      titleColor: titleStyle.color,
      backgroundColor: getComputedStyle(surface).backgroundColor,
      titleContrast: contrast(titleStyle.color, getComputedStyle(surface).backgroundColor),
      longTitleTruncates,
      buttonCount: buttons.length,
      order: {
        brand: texts[0]?.top,
        heading: texts[1]?.top,
        meetingTitle: texts[2]?.top,
        actions: actions.getBoundingClientRect().top,
      },
    };
  });
  assert.ok(readyLayout);
  assert.ok(readyLayout.width >= 220 && readyLayout.width <= 360);
  assert.equal(readyLayout.inside, true, "all feedback text and buttons fit inside the card");
  assert.equal(readyLayout.overlaps, false, "feedback text and buttons do not overlap");
  assert.equal(readyLayout.textPosition, "static");
  assert.equal(readyLayout.actionsPosition, "static");
  assert.deepEqual(readyLayout.buttonPositions, ["static", "static"]);
  assert.equal(readyLayout.buttonGap, 8);
  assert.ok(readyLayout.order.brand < readyLayout.order.heading);
  assert.ok(readyLayout.order.heading < readyLayout.order.meetingTitle);
  assert.ok(readyLayout.order.meetingTitle < readyLayout.order.actions);
  assert.equal(readyLayout.longTitleTruncates, true);
  const scaleSession = await completionNotch.context().newCDPSession(completionNotch);
  const scaledLayouts = [];
  try {
    const viewport = await completionNotch.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    for (const deviceScaleFactor of [1, 1.25, 1.5]) {
      await scaleSession.send("Emulation.setDeviceMetricsOverride", {
        ...viewport,
        deviceScaleFactor,
        mobile: false,
      });
      await completionNotch.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
      scaledLayouts.push(await completionNotch.evaluate(() => {
        const card = document.querySelector(".meeting-prompt-card");
        const copy = document.querySelector(".meeting-feedback-copy");
        const actions = document.querySelector(".meeting-feedback-actions");
        const box = card?.getBoundingClientRect();
        const blocks = [
          ...[...(copy?.children ?? [])],
          ...[...(actions?.querySelectorAll("button") ?? [])],
        ].map((element) => element.getBoundingClientRect());
        return {
          width: window.innerWidth,
          fits: Boolean(card && card.scrollWidth <= card.clientWidth),
          inside: Boolean(box && blocks.every((rect) =>
            rect.left >= box.left && rect.right <= box.right &&
            rect.top >= box.top && rect.bottom <= box.bottom,
          )),
        };
      }));
    }
  } finally {
    await scaleSession.send("Emulation.clearDeviceMetricsOverride");
    await scaleSession.detach();
  }
  assert.ok(scaledLayouts.every((layout) =>
    layout.width >= 220 && layout.width <= 360 && layout.fits && layout.inside,
  ), `feedback card stays within bounds at 100%, 125%, and 150% display scaling: ${JSON.stringify(scaledLayouts)}`);
  for (const theme of ["light", "dark"]) {
    const themeContrast = await completionNotch.evaluate((nextTheme) => {
      document.documentElement.setAttribute("data-theme", nextTheme);
      const title = document.querySelector(".meeting-feedback-title");
      const surface = document.querySelector(".meeting-notch-surface");
      const style = getComputedStyle(title);
      const background = getComputedStyle(surface).backgroundColor;
      const channels = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      const luminance = (color) => {
        const [r, g, b] = channels(color);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const foreground = luminance(style.color);
      const backdrop = luminance(background);
      return (Math.max(foreground, backdrop) + 0.05) / (Math.min(foreground, backdrop) + 0.05);
    }, theme);
    assert.ok(themeContrast >= 4.5, `${theme} theme summary title contrast is readable`);
  }
  await completionNotch.getByRole("button", { name: "Open meeting" }).click();
  await page.waitForFunction(() => window.location.hash.includes("/meetings/"), null, { timeout: 10_000 });
  await recordingDetail.getByRole("tab", { name: "Transcript" }).click();
  await recordingDetail.getByText(/Aaj team ne SQLite migration ka plan discuss kiya/).waitFor({ state: "visible" });
  assert.equal(await recordingDetail.locator(".meeting-transcript-turn p").first().getAttribute("dir"), "auto");
  await recordingDetail.getByRole("tab", { name: "Notes" }).click();
  await page.locator(".meeting-notes-input").fill("Keep this E2E note while the summary runs.");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.some((item) =>
      item.notes.includes("Keep this E2E note"),
    ),
    "meeting notes saved while summary processing continues",
  );
  await recordingDetail.getByRole("tab", { name: "Summary" }).click();
  await recordingDetail.getByText(/Prepare migration tests by Friday\./).waitFor({ state: "visible" });
  assert.equal(await recordingDetail.getByRole("button", { name: "Share" }).isEnabled(), true);
  await recordingDetail.getByRole("button", { name: "Share" }).click();
  await recordingDetail.getByRole("menuitem", { name: "Copy summary" }).waitFor({ state: "visible" });
  await recordingDetail.getByRole("menuitem", { name: "Download .txt" }).waitFor({ state: "visible" });
  await recordingDetail.getByRole("menuitem", { name: "Copy summary" }).click();
  const copiedToast = page.locator('[data-testid="toast-item"][data-variant="success"]').filter({ hasText: "Copied" });
  await copiedToast.waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await copiedToast.waitFor({ state: "detached" });

  await recordingDetail.getByRole("button", { name: "Share" }).waitFor({ state: "visible" });
  await recordingDetail.getByRole("button", { name: "Share" }).click();
  await recordingDetail.getByRole("menuitem", { name: "Download .txt" }).click();
  const downloadedToast = page.locator('[data-testid="toast-item"][data-variant="success"]').filter({ hasText: "Summary downloaded" });
  await downloadedToast.waitFor({ state: "visible" });
  assert.equal(await recordingDetail.locator(".inline-alert.error").count(), 0, "Download summary shows a green success toast and no pink error banner");
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("heading", { name: "Today" }).waitFor({ state: "visible" });
  const generatedRow = page.getByRole("button", { name: /SQLite Migration Plan Review/ });
  await generatedRow.waitFor({ state: "visible" });
  await generatedRow.getByText("The team agreed to keep the additive migration and protect existing account data.").waitFor({ state: "visible" });
  assert.equal(await page.getByRole("button", { name: "Dismiss calendar connection banner" }).count(), 0);

  await page.evaluate(() => { window.__voxlyE2EScenario = "E2E_MEETING_SHORT"; });
  await page.getByRole("button", { name: "Start recording" }).first().click();
  await page.getByRole("button", { name: "Stop recording" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Stop recording" }).click();
  await page.getByText("Not enough speech to summarize.", { exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: /Not enough speech to summarize/ }).waitFor({ state: "visible" });
  console.log("PASS: meeting banner persistence, consent gating, manual recording, generating state, short transcript, summary, and list preview");

  await navigate("Conversations", "Conversations");
  await page.locator(".page-intro").getByRole("button", { name: "New conversation" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.conversations.some((item) => item.title === "New conversation"),
    "conversation created",
  );
  await page.evaluate(async () => {
    const snapshot = await window.voxly.getSnapshot();
    const conversation = snapshot.workspace.conversations.find((item) => item.title === "New conversation");
    conversation.title = "E2E conversation";
    conversation.messages = [
      { id: "e2e-user-message", role: "user", content: "Remember the database migration.", createdAt: new Date().toISOString() },
      { id: "e2e-assistant-message", role: "assistant", content: "The migration is saved locally.", createdAt: new Date().toISOString() },
    ];
    await window.voxly.saveWorkspace(snapshot.workspace);
  });
  await page.reload();
  await page.locator(".thread-messages").getByText("The migration is saved locally.", { exact: true })
    .waitFor({ state: "visible" });
  const messageBox = page.getByPlaceholder("Write a thought or question…");
  const messageCountBefore = await page.locator(".thread-message").count();
  await messageBox.fill("   ");
  await messageBox.press("Enter");
  assert.equal(await page.locator(".thread-message").count(), messageCountBefore, "whitespace Enter does not send");
  await messageBox.fill("E2E_CONVERSATION_SEND first line");
  await messageBox.press("Shift+Enter");
  await messageBox.type("second line");
  assert.equal(
    await messageBox.inputValue(),
    "E2E_CONVERSATION_SEND first line\nsecond line",
    "Shift+Enter inserts a newline without sending",
  );
  await messageBox.press("Enter");
  await messageBox.press("Enter");
  await page.waitForFunction(
    () => document.querySelector(".message-composer button[type='submit']")?.disabled === true,
    null,
    { timeout: 10_000 },
  );
  assert.equal(await messageBox.inputValue(), "", "successful submission clears the composer");
  assert.equal(await page.locator(".thread-message").count(), messageCountBefore + 1);
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.conversations.find((item) => item.title === "E2E conversation")
      ?.messages.some((item) => item.role === "assistant" && item.content === "Dictation smoke test"),
    "conversation reply arrives once",
  );
  assert.equal(
    await page.locator(".thread-message.user").filter({ hasText: "E2E_CONVERSATION_SEND" }).count(),
    1,
    "fast Enter presses do not send the same message twice",
  );
  assert.equal(await page.locator(".thread-message").count(), messageCountBefore + 2);
  assert.equal(await messageBox.evaluate((element) => document.activeElement === element), true);
  await messageBox.fill("E2E_CTRL_ENTER_SEND");
  await messageBox.press("Control+Enter");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.conversations.find((item) => item.title === "E2E conversation")
      ?.messages.filter((item) => item.content === "E2E_CTRL_ENTER_SEND").length === 1,
    "Ctrl+Enter sends one conversation message",
  );
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.conversations.find((item) => item.title === "E2E conversation")
      ?.messages.length === messageCountBefore + 4,
    "Ctrl+Enter reply completes",
  );

  const backToHome = page.getByRole("button", { name: "Back to Home" });
  assert.equal(await backToHome.count(), 0, "Conversations does not show a Back to Home control");
  await navigate("Home", /A good day to think/);
  await navigate("Conversations", "Conversations");
  assert.equal(await backToHome.count(), 0, "Back to Home remains absent after returning to Conversations");
  await navigate("Home", /A good day to think/);
  await navigate("Conversations", "Conversations");
  console.log("PASS: conversation and messages persist through SQLite IPC");

  await navigate("Personalization", "Personalization");
  await page.getByLabel("What should Voxly keep in mind?").fill("Use concise E2E test language.");
  await page.getByRole("button", { name: "Save instructions" }).click();
  await page.getByRole("button", { name: "Writing styles" }).click();
  await page.getByPlaceholder("Add a style, e.g. Warm and direct").fill("Warm and focused");
  await page.getByRole("button", { name: /Add$/ }).click();
  await page.getByRole("button", { name: "Snippets" }).click();
  await page.getByLabel("Shortcut label").fill("E2E greeting");
  await page.getByLabel("Expands to").fill("Hello from the Voxly E2E suite.");
  await page.getByRole("button", { name: "Add snippet" }).click();
  await page.getByRole("button", { name: "Dictionary" }).click();
  await page.getByPlaceholder("Add a word or name").fill("VoxlyE2ETerm");
  await page.getByRole("button", { name: "Add word" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.customInstructions === "Use concise E2E test language." &&
      snapshot.workspace.preferences.snippets.some((item) => item.label === "E2E greeting") &&
      snapshot.workspace.preferences.dictionary.includes("VoxlyE2ETerm") &&
      snapshot.workspace.preferences.writingStyles.includes("Warm and focused"),
    "personalization rules persisted",
  );
  console.log("PASS: custom instructions, writing styles, snippets, and dictionary");

  const historyEntry = {
    id: "e2e-history-entry",
    mode: "dictation",
    title: "E2E history",
    inputText: "spoken words",
    outputText: "verified history result",
    targetApp: "E2E test target",
    createdAt: new Date().toISOString(),
    durationSeconds: 60,
    wordCount: 80,
  };
  const historyIdentity = { provider: "local-preview", email: "voxly-e2e@example.test" };
  await page.evaluate((identity) => window.voxly.clearHistory("meeting", identity), historyIdentity);
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await page.getByRole("heading", { name: /A good day to think/ }).waitFor({ state: "visible" });
  const historyRefresh = await page.evaluate(({ entry, identity }) => new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    unsubscribe = window.voxly.onHistoryChanged((event) => {
      unsubscribe();
      resolve(event);
    });
    void window.voxly.appendHistory(entry, identity).catch((error) => {
      unsubscribe();
      reject(error);
    });
  }), {
    entry: historyEntry,
    identity: historyIdentity,
  });
  assert.deepEqual(historyRefresh, { source: "history-entry" }, "saved history emits a typed refresh event");
  await page.waitForFunction(() => document.querySelector(".stat-card strong")?.textContent === "80");
  assert.equal(await statCards.nth(0).locator("strong").innerText(), "80");
  assert.equal(await statCards.nth(1).locator("strong").innerText(), "1 min");
  assert.equal(await statCards.nth(2).locator("strong").innerText(), "1");
  assert.equal(await statCards.nth(3).locator("strong").innerText(), "2.0×");
  const updateHistoryRefresh = await page.evaluate(({ entry, identity }) => new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    unsubscribe = window.voxly.onHistoryChanged((event) => {
      unsubscribe();
      resolve(event);
    });
    void window.voxly.appendHistory({
    ...entry,
    outputText: "updated persisted history",
    wordCount: 120,
    }, identity).catch((error) => {
      unsubscribe();
      reject(error);
    });
  }), { entry: historyEntry, identity: historyIdentity });
  assert.deepEqual(updateHistoryRefresh, { source: "history-entry" });
  await page.waitForFunction(() => document.querySelector(".stat-card strong")?.textContent === "120");
  assert.equal(await statCards.nth(0).locator("strong").innerText(), "120");
  assert.equal(await statCards.nth(1).locator("strong").innerText(), "2 min");
  assert.equal(await statCards.nth(2).locator("strong").innerText(), "1");
  assert.equal(await statCards.nth(3).locator("strong").innerText(), "3.0×");
  console.log("PASS: history insert/update and dashboard metric calculations");

  await navigate("Settings", "Settings");
  const themeControl = page.getByRole("combobox", { name: "Theme" });
  const speechLanguageControl = page.getByRole("combobox", { name: "Speech language" });
  assert.equal(await speechLanguageControl.inputValue(), "roman-urdu-english");
  await speechLanguageControl.selectOption("english");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.speechLanguage === "english",
    "speech language setting saved",
  );
  await speechLanguageControl.selectOption("roman-urdu-english");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.speechLanguage === "roman-urdu-english",
    "Roman Urdu and English speech language restored",
  );
  await themeControl.selectOption("dark");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.theme === "dark",
    "dark theme saved",
  );
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.evaluate(() => { window.location.hash = "#/onboarding"; });
  await page.getByRole("heading", { name: /What should we call you/ }).waitFor({ state: "visible" });
  const darkOnboardingSurface = await page.evaluate(() => ({
    card: getComputedStyle(document.querySelector(".onboarding-card")).backgroundColor,
    input: getComputedStyle(document.querySelector(".onboarding-fields input")).backgroundColor,
    text: getComputedStyle(document.querySelector(".onboarding-card")).color,
  }));
  assert.deepEqual(darkOnboardingSurface, {
    card: "rgb(32, 34, 31)",
    input: "rgb(26, 28, 25)",
    text: "rgb(242, 240, 232)",
  });
  await page.evaluate(() => { window.location.hash = "#/settings"; });
  await page.getByRole("heading", { name: "General preferences" }).waitFor({ state: "visible" });
  await themeControl.selectOption("system");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.theme === "system",
    "system theme restored after onboarding appearance check",
  );
  await page.waitForFunction(() => document.documentElement.dataset.theme ===
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  assert.equal(
    await page.getByRole("switch", { name: "Switch to light mode" }).getAttribute("aria-checked"),
    "true",
    "sidebar theme toggle follows the system dark theme",
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  assert.equal(
    await page.getByRole("switch", { name: "Switch to dark mode" }).getAttribute("aria-checked"),
    "false",
    "sidebar theme toggle follows the system light theme",
  );
  await page.emulateMedia({ colorScheme: "no-preference" });
  assert.equal(
    await page.getByRole("switch", { name: "Show voice notch" }).getAttribute("aria-checked"),
    "true",
  );
  assert.equal(
    await page.getByRole("switch", { name: "Notch glow" }).getAttribute("aria-checked"),
    "true",
  );
  const soundToggle = page.getByRole("switch", { name: "Master sound" });
  assert.equal(await soundToggle.getAttribute("aria-checked"), "false");
  await soundToggle.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.soundEnabled === true,
    "master sound setting saved",
  );
  assert.equal(await page.getByRole("switch", { name: "Dictation cues" }).getAttribute("aria-checked"), "true");
  assert.equal(await page.getByRole("switch", { name: "Meeting cues" }).getAttribute("aria-checked"), "true");
  assert.equal(await page.getByRole("switch", { name: "Pop-up sounds" }).getAttribute("aria-checked"), "true");
  assert.equal(await page.getByRole("button", { name: "Test sound" }).count(), 0);
  assert.equal(await page.getByRole("slider").count(), 0, "Settings has no audio volume slider");
  assert.equal(await page.getByText("Sound volume", { exact: true }).count(), 0);
  await soundToggle.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.soundEnabled === false,
    "master sound setting disabled",
  );
  await page.getByRole("button", { name: "Permissions" }).click();
  await page.getByRole("heading", { name: "Permissions" }).waitFor({ state: "visible" });
  const liveSpeechPreviewToggle = page.getByRole("switch", { name: "Live speech preview (Chromium)" });
  assert.equal(await liveSpeechPreviewToggle.getAttribute("aria-checked"), "false");
  let speechPreferences = await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.webSpeechPreviewEnabled === false &&
      snapshot.workspace?.preferences.webSpeechPreviewConsentGranted === false,
    "Web Speech preview is off and unapproved by default",
  );
  await liveSpeechPreviewToggle.click();
  await page.getByRole("dialog", { name: "Approve live audio processing?" }).waitFor({ state: "visible" });
  assert.equal(
    await page.getByText(/raw microphone audio—not just transcript text/i).isVisible(),
    true,
    "the consent dialog identifies the audio data being shared",
  );
  speechPreferences = await page.evaluate(() => window.voxly.getSnapshot());
  assert.equal(speechPreferences.workspace?.preferences.webSpeechPreviewEnabled, false);
  assert.equal(speechPreferences.workspace?.preferences.webSpeechPreviewConsentGranted, false);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await liveSpeechPreviewToggle.getAttribute("aria-checked"), "false");
  await liveSpeechPreviewToggle.click();
  await page.getByRole("button", { name: "I approve and enable" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.webSpeechPreviewEnabled === true &&
      snapshot.workspace?.preferences.webSpeechPreviewConsentGranted === true,
    "explicit Web Speech approval is persisted",
  );
  await liveSpeechPreviewToggle.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.webSpeechPreviewEnabled === false,
    "Web Speech preview can be switched off",
  );
  await page.getByRole("button", { name: "Revoke approval" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.webSpeechPreviewConsentGranted === false,
    "Web Speech approval can be revoked",
  );
  await page.getByRole("button", { name: "Meeting detection" }).click();
  await page.getByRole("heading", { name: "Meeting detection" }).waitFor({ state: "visible" });
  assert.equal(
    await page.getByText(/confirmed browser microphone use still prompts when no title or call control matches/).isVisible(),
    true,
    "meeting settings explain browser microphone fallback",
  );
  assert.equal(
    await page.getByRole("switch", { name: "Detect meetings automatically" }).getAttribute("aria-checked"),
    "false",
    "meeting detection defaults to off",
  );
  const zoomDetection = page.getByLabel("Zoom", { exact: true });
  await zoomDetection.click();
  await waitForWorkspace(
    (snapshot) => !snapshot.workspace?.preferences.meetingDetectionWatchedApps.includes("zoom"),
    "meeting detection app preferences persisted while detection remains off",
  );
  await zoomDetection.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.meetingDetectionWatchedApps.includes("zoom"),
    "meeting detection app preference restored",
  );
  assert.equal(await page.getByRole("button", { name: "Diagnostics" }).count(), 0, "Settings has no Diagnostics section");
  console.log("PASS: speech-language preference and Diagnostics removal verified");
  await page.getByRole("button", { name: "Account & plan" }).click();
  await page.getByRole("heading", { name: "Your Voxly profile" }).waitFor({ state: "visible" });
  await navigate("Guides", "Guides for the curious.");
  await navigate("Explore plans", "Room for what’s next.");
  await page.getByText("Billing not configured", { exact: true }).waitFor({ state: "visible" });
  await navigate("History", "History");
  await page.getByRole("heading", { name: "E2E history" }).waitFor({ state: "visible" });
  console.log("PASS: route navigation for Settings, Tutorials, Plans, and History");

  await navigate("Conversations", "Conversations");
  await page.getByRole("button", { name: "MCP tools" }).click();
  const officialServers = await page.evaluate(() => window.voxly.configureOfficialMcpServers());
  const officialNames = officialServers.map((server) => server.name);
  assert.ok(officialNames.includes("Official Filesystem"));
  assert.ok(officialNames.includes("Official Time"));
  const filesystemServer = officialServers.find((server) => server.name === "Official Filesystem");
  assert.match(filesystemServer.args.join(" "), /@modelcontextprotocol\/server-filesystem/i);
  assert.match(filesystemServer.args.join(" "), /docs[\\/]+mcp-sandbox/i);
  for (const server of officialServers) {
    await page.evaluate((id) => window.voxly.removeMcpServer(id), server.id);
  }
  await page.getByRole("button", { name: "Refresh MCP servers" }).click();
  await page.waitForFunction(async () => (await window.voxly.listMcpServers()).length === 0);
  console.log("PASS: official MCP presets include a bounded filesystem sandbox and time server");
  await page.getByRole("button", { name: "Add server" }).click();
  const secretObject = { VOXYLY_E2E_TOKEN: e2eSecret };
  const environmentJson = JSON.stringify(secretObject);
  await page.getByLabel("Server name").fill("Voxly E2E MCP");
  await page.getByLabel("Command").fill("node");
  await page.getByLabel("Arguments (JSON array)").fill("[]");
  await page.getByLabel("Environment variables (JSON object, optional)").fill(environmentJson);
  await page.getByRole("button", { name: "Save server" }).click();
  const mcpCard = page.locator(".mcp-server-card").filter({ hasText: "Voxly E2E MCP" });
  await mcpCard.waitFor({ state: "visible" });
  await page.getByText("1 encrypted variables", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await page.getByText(e2eSecret, { exact: false }).count(), 0, "secret is not shown in the renderer");
  const mcpInfo = await page.evaluate(() => window.voxly.listMcpServers());
  assert.equal(mcpInfo.length, 1);
  assert.deepEqual(mcpInfo[0].environmentKeys, ["VOXYLY_E2E_TOKEN"]);
  assert.ok(!JSON.stringify(mcpInfo).includes(e2eSecret), "preload does not expose secret values");
  console.log("PASS: MCP server configuration IPC and renderer secret isolation");
  const conversationsHashBeforeEscape = await page.evaluate(() => window.location.hash);
  await page.keyboard.press("Escape");
  await page.locator(".mcp-modal-backdrop").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.location.hash), conversationsHashBeforeEscape);

  const firstDatabase = inspectDatabase();
  const encryptedBeforeRestart = firstDatabase.prepare(
    "SELECT encrypted_environment FROM mcp_servers WHERE name = ?",
  ).get("Voxly E2E MCP")?.encrypted_environment;
  assert.equal(typeof encryptedBeforeRestart, "string");
  assert.ok(!String(encryptedBeforeRestart).includes(e2eSecret), "SQLite stores encrypted environment data");
  firstDatabase.close();
  await navigate("Settings", "Settings");
  await page.getByRole("combobox", { name: "Theme" }).selectOption("dark");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.theme === "dark",
    "explicit dark theme saved before restart",
  );
  await page.evaluate(() => localStorage.removeItem("voxly.theme.v1"));
  await application.close();
  application = null;
  ({ instance: application, page } = await launchApp());
  await page.getByText("Words written", { exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  assert.equal(
    await page.locator("html").getAttribute("data-theme"),
    "dark",
    "saved explicit dark theme survives restart even without the renderer cache",
  );
  assert.equal(await page.locator(".stat-card").nth(0).locator("strong").innerText(), "120");
  assert.equal(await page.locator(".stat-card").nth(1).locator("strong").innerText(), "2 min");
  const restored = await page.evaluate(() => window.voxly.getSnapshot());
  assert.ok(restored.workspace.meetings.some((item) =>
    item.title === "SQLite Migration Plan Review" &&
    item.notes.includes("Keep this E2E note") &&
    item.summary.actionItems.some((action) => action.task === "Prepare migration tests by Friday." && action.owner === "Arif"),
  ));
  const restoredConversation = restored.workspace.conversations.find((item) =>
    item.title === "E2E conversation",
  );
  assert.ok(restoredConversation);
  assert.equal(restoredConversation.messages.length, 6, "both submitted messages and replies persist once");
  assert.equal(
    restoredConversation.messages.filter((item) => item.role === "user" &&
      item.content.includes("E2E_CONVERSATION_SEND")).length,
    1,
  );
  assert.equal(
    restoredConversation.messages.filter((item) => item.role === "user" &&
      item.content === "E2E_CTRL_ENTER_SEND").length,
    1,
  );
  assert.ok(restored.workspace.preferences.snippets.some((item) => item.label === "E2E greeting"));
  assert.ok(restored.workspace.preferences.dictionary.includes("VoxlyE2ETerm"));
  assert.equal(restored.workspace.preferences.customInstructions, "Use concise E2E test language.");
  assert.equal(restored.workspace.authenticationProvider, "local-preview");
  assert.equal(restored.history[0].targetApp, "E2E test target");
  const persistedMcp = await page.evaluate(() => window.voxly.listMcpServers());
  assert.equal(persistedMcp[0].name, "Voxly E2E MCP");
  assert.equal(persistedMcp[0].connected, false);
  const decryptedEnvironment = await application.evaluate(
    async ({ safeStorage }, encoded) => safeStorage.decryptStringAsync(Buffer.from(encoded, "base64")),
    encryptedBeforeRestart,
  );
  assert.equal(decryptedEnvironment.result, JSON.stringify(secretObject), "safeStorage secret decrypts only in main process");
  console.log("PASS: restart persistence and safeStorage-encrypted MCP environment");

  await navigate("Settings", "Settings");
  await page.getByRole("combobox", { name: "Theme" }).selectOption("system");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.theme === "system",
    "system theme restored after restart appearance check",
  );
  await navigate("Meetings", "Meetings");
  await page.getByRole("button", { name: /SQLite Migration Plan Review/ }).click();
  await page.getByRole("button", { name: "More meeting actions" }).click();
  await page.getByRole("button", { name: "Remove meeting" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.length === 1,
    "completed meeting deleted",
  );
  await page.getByRole("button", { name: /Not enough speech to summarize/ }).click();
  await page.getByRole("button", { name: "More meeting actions" }).click();
  await page.getByRole("button", { name: "Remove meeting" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.length === 0,
    "short-transcript meeting deleted",
  );
  await navigate("Conversations", "Conversations");
  await page.getByRole("button", { name: "MCP tools" }).click();
  await page.locator(".mcp-server-card").filter({ hasText: "Voxly E2E MCP" })
    .getByRole("button", { name: "Remove Voxly E2E MCP" }).waitFor({ state: "visible" });
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(".mcp-server-card").filter({ hasText: "Voxly E2E MCP" })
    .getByRole("button", { name: "Remove Voxly E2E MCP" }).click();
  await page.getByText("No MCP servers configured", { exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Close MCP tools" }).click();
  await page.waitForFunction(async () => (await window.voxly.listMcpServers()).length === 0);

  await navigate("Conversations", "Conversations");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete conversation" }).click();
  await waitForWorkspace((snapshot) => snapshot.workspace?.conversations.length === 0, "conversation deleted");

  await navigate("Personalization", "Personalization");
  await page.getByRole("button", { name: "Snippets" }).click();
  await page.getByRole("button", { name: "Remove E2E greeting" }).click();
  await page.getByRole("button", { name: "Dictionary" }).click();
  await page.getByRole("button", { name: "Remove VoxlyE2ETerm" }).click();
  await page.getByRole("button", { name: "Writing styles" }).click();
  await page.getByRole("button", { name: "Remove Warm and focused" }).click();
  await page.getByRole("button", { name: "Custom instructions" }).click();
  await page.getByLabel("What should Voxly keep in mind?").fill("");
  await page.getByRole("button", { name: "Save instructions" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.customInstructions === "" &&
      snapshot.workspace.preferences.snippets.length === 0 &&
      snapshot.workspace.preferences.dictionary.length === 0 &&
      snapshot.workspace.preferences.writingStyles.length === 0,
    "personalization data deleted",
  );

  await navigate("History", "History");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Clear history" }).click();
  await page.getByText("No saved history yet").waitFor({ state: "visible" });
  await navigate("Home", /A good day to think/);
  await page.getByText("Words written", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await page.locator(".stat-card").nth(0).locator("strong").innerText(), "0");
  assert.equal(await page.locator(".stat-card").nth(1).locator("strong").innerText(), "0 min");
  assert.equal(await page.locator(".stat-card").nth(2).locator("strong").innerText(), "0");
  assert.equal(await page.locator(".stat-card").nth(3).locator("strong").innerText(), "0.0×");
  await waitForWorkspace((snapshot) => snapshot.history.length === 0, "history cleared");

  await page.evaluate(async () => {
    await window.voxly.setShortcutPreferences(true, "toggle", "ctrl-alt");
    await window.voxly.setShortcutPreferences(false, "toggle", "ctrl-alt");
    await window.voxly.setShortcutPreferences(false, "toggle", "ctrl-shift");
  });
  await application.evaluate(async () => {
    const expected = "Voice shortcut: Ctrl + Shift";
    const deadline = Date.now() + 5_000;
    while (globalThis.__voxlyE2E.getTrayStatus().menuLabels[1] !== expected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (globalThis.__voxlyE2E.getTrayStatus().menuLabels[1] !== expected) {
      throw new Error("Shortcut registration scenario did not restore the default tray label.");
    }
  });
  console.log("PASS: shortcut registration IPC and teardown");

  await navigate("Home", /A good day to think/);
  await page.getByRole("button", { name: "Open floating voice widget" }).click();
  const widget = await waitForWindowByRoute("/widget");
  monitorPage(widget);
  const widgetGeometry = await widget.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    top: window.screenY,
  }));
  assert.equal(widgetGeometry.width, 320, "resting widget content has bounded width");
  assert.ok(
    widgetGeometry.height >= 50 && widgetGeometry.height <= 56,
    "resting widget window remains within its compact height bound",
  );
  assert.ok(widgetGeometry.top >= 0 && widgetGeometry.top < 40, "resting widget is top-aligned");
  await widget.getByTestId("floating-widget-resting-line").waitFor({ state: "visible" });
  const widgetSurfaceStyles = await widget.evaluate(() => ({
    html: getComputedStyle(document.documentElement).backgroundColor,
    body: getComputedStyle(document.body).backgroundColor,
    widget: getComputedStyle(document.querySelector(".floating-widget")).backgroundColor,
    pill: getComputedStyle(document.querySelector(".floating-widget-resting-line")).backgroundColor,
    pillWidth: getComputedStyle(document.querySelector(".floating-widget-resting-line")).width,
    pillHeight: getComputedStyle(document.querySelector(".floating-widget-resting-line")).height,
  }));
  assert.deepEqual(widgetSurfaceStyles, {
    html: "rgba(0, 0, 0, 0)",
    body: "rgba(0, 0, 0, 0)",
    widget: "rgba(0, 0, 0, 0)",
    pill: "rgba(17, 17, 18, 0.96)",
    pillWidth: "180px",
    pillHeight: "24px",
  });
  await widget.getByTestId("floating-widget").hover();
  assert.equal(await widget.locator(".floating-widget--expanded").count(), 0, "hover does not open the capture UI");
  await widget.close();

  const keyboardOverlayPromise = application.waitForEvent("window", { timeout: 10_000 });
  await page.keyboard.press("Control+k");
  const keyboardOverlay = await keyboardOverlayPromise;
  monitorPage(keyboardOverlay);
  await keyboardOverlay.getByText(/What.s on your mind/).waitFor({ state: "visible" });
  await clickAndWaitForPageClose(keyboardOverlay, "Close quick capture");
  console.log("PASS: transparent resting widget, spotlight overlay, and Ctrl+K quick capture");

  const shortcutPage = await waitForWindowByRoute("/shortcut");
  const shortcutSurface = shortcutPage.getByTestId("shortcut-overlay");
  await shortcutSurface.waitFor({ state: "visible" });
  await shortcutPage.evaluate(() => window.voxly.reportNotchState({
    phase: "result",
    text: "Captured text",
    height: 180,
  }));
  await shortcutPage.waitForFunction(() =>
    window.innerWidth > 200 &&
    window.innerWidth <= 680 &&
    window.innerHeight === 180,
  );
  const shortcutViewport = await shortcutPage.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const shortcutTransitions = await shortcutPage.evaluate(() => {
    const overlay = document.querySelector(".shortcut-overlay");
    if (!overlay) throw new Error("Shortcut overlay is missing.");
    const transitionOverride = document.createElement("style");
    transitionOverride.textContent = ".shortcut-overlay::before { transition: none !important; animation: none !important; } .shortcut-overlay--result { animation: none !important; }";
    document.head.append(transitionOverride);
    const before = getComputedStyle(overlay).visibility;
    const idleSurface = getComputedStyle(overlay, "::before");
    const idle = {
      visibility: before,
      background: idleSurface.backgroundColor,
      width: idleSurface.width,
      height: idleSurface.height,
      radius: idleSurface.borderBottomLeftRadius,
    };
    overlay.className = "shortcut-overlay shortcut-overlay--listening";
    const listeningSurface = getComputedStyle(overlay, "::before");
    const listeningStyle = {
      visibility: getComputedStyle(overlay).visibility,
      background: listeningSurface.backgroundColor,
      width: listeningSurface.width,
      height: listeningSurface.height,
    };
    overlay.className = "shortcut-overlay shortcut-overlay--processing";
    const processingSurface = getComputedStyle(overlay, "::before");
    const processingStyle = {
      width: processingSurface.width,
      height: processingSurface.height,
    };
    overlay.className = "shortcut-overlay shortcut-overlay--result";
    const resultSurface = getComputedStyle(overlay, "::before");
    const resultStyle = {
      visibility: getComputedStyle(overlay).visibility,
      background: resultSurface.backgroundColor,
      width: resultSurface.width,
      height: resultSurface.height,
      topRadius: resultSurface.borderTopLeftRadius,
      bottomRadius: resultSurface.borderBottomLeftRadius,
      boxShadow: resultSurface.boxShadow,
    };
    overlay.className = "shortcut-overlay shortcut-overlay--error";
    const errorSurface = getComputedStyle(overlay, "::before");
    const errorStyle = {
      width: errorSurface.width,
      height: errorSurface.height,
      boxShadow: errorSurface.boxShadow,
    };
    overlay.className = "shortcut-overlay shortcut-overlay--idle";
    transitionOverride.remove();
    return { idle, listening: listeningStyle, processing: processingStyle, result: resultStyle, error: errorStyle };
  });
  assert.deepEqual(shortcutTransitions, {
    idle: {
      visibility: "visible",
      background: "rgb(5, 5, 5)",
      width: "140px",
      height: "8px",
      radius: "10px",
    },
    listening: {
      visibility: "visible",
      background: "rgb(5, 5, 5)",
      width: "220px",
      height: "30px",
    },
    processing: { width: "220px", height: "30px" },
    result: {
      visibility: "visible",
      background: "rgb(5, 5, 5)",
      width: `${shortcutViewport.width}px`,
      height: `${shortcutViewport.height}px`,
      topRadius: "0px",
      bottomRadius: "16px",
      boxShadow: "rgba(0, 0, 0, 0.3) 0px 10px 28px 0px",
    },
    error: {
      width: "320px",
      height: "48px",
      boxShadow: "rgba(233, 95, 95, 0.25) 0px 5px 16px 0px",
    },
  });
  const shortcutIconColor = await shortcutPage.locator(".shortcut-overlay").evaluate((overlay) => {
    const icon = overlay.querySelector(".shortcut-overlay-mark svg");
    return icon ? getComputedStyle(icon).color : null;
  });
  assert.equal(shortcutIconColor, "rgb(241, 216, 106)");
  const resultCardStates = await shortcutPage.evaluate(() => {
    const overlay = document.querySelector(".shortcut-overlay");
    if (!overlay) throw new Error("Shortcut overlay is missing.");
    overlay.style.width = "680px";
    overlay.style.height = "320px";
    overlay.style.minHeight = "0";
    overlay.className = "shortcut-overlay shortcut-overlay--result";
    const fixture = document.createElement("section");
    fixture.className = "shortcut-overlay-result";
    fixture.innerHTML = `
      <div class="shortcut-overlay-result-body">
        <div class="shortcut-assistant-email">
          <label><span>To</span><strong>arifzain2499@gmail.com</strong></label>
          <label><span>Subject</span><strong>Hello</strong></label>
          <label class="shortcut-assistant-email-body"><span>Body</span><p>${"A long email body sentence. ".repeat(24)}</p></label>
        </div>
      </div>
      <footer class="shortcut-overlay-result-footer">
        <div class="shortcut-overlay-result-status">Inserted into Chrome</div>
        <div class="shortcut-overlay-result-actions">
          <button class="shortcut-overlay-copy" type="button"><span>Copied</span></button>
          <button class="shortcut-overlay-expand" type="button">Paste here</button>
        </div>
      </footer>
      <div class="shortcut-overlay-result-countdown"><span style="transform: scaleX(.5)"></span></div>`;
    overlay.append(fixture);
    const text = fixture.querySelector(".shortcut-assistant-email-body > p");
    const copy = fixture.querySelector(".shortcut-overlay-copy");
    const countdown = fixture.querySelector(".shortcut-overlay-result-countdown > span");
    if (!text || !copy || !countdown) throw new Error("Result card fixture did not mount.");
    const collapsed = {
      fontSize: getComputedStyle(text).fontSize,
      selection: getComputedStyle(text).userSelect,
      copyMinHeight: getComputedStyle(copy).minHeight,
      copyLabel: copy.textContent?.trim(),
      status: fixture.querySelector(".shortcut-overlay-result-status")?.textContent,
      countdownTransform: getComputedStyle(countdown).transform,
    };
    const body = fixture.querySelector(".shortcut-overlay-result-body");
    if (!body) throw new Error("The result body did not mount.");
    const layout = {
      frameHasNoHorizontalOverflow: overlay.scrollWidth <= overlay.clientWidth,
      cardHasNoHorizontalOverflow: fixture.scrollWidth <= fixture.clientWidth,
      cardDoesNotScroll: getComputedStyle(fixture).overflow === "hidden",
      bodyScrollsVertically: getComputedStyle(body).overflowY === "auto",
      actionRowWraps: getComputedStyle(
        fixture.querySelector(".shortcut-overlay-result-actions"),
      ).flexWrap === "wrap",
      actionRowHasNoHorizontalOverflow:
        fixture.querySelector(".shortcut-overlay-result-actions").scrollWidth <=
        fixture.querySelector(".shortcut-overlay-result-actions").clientWidth,
      buttonsKeepLabelsOnOneLine: [...fixture.querySelectorAll("button")].every((button) =>
        getComputedStyle(button).whiteSpace === "nowrap" &&
        Number.parseFloat(getComputedStyle(button).minHeight) >= 32 &&
        button.scrollWidth <= button.clientWidth),
      buttonMetrics: [...fixture.querySelectorAll("button")].map((button) => ({
        label: button.textContent?.trim(),
        minHeight: getComputedStyle(button).minHeight,
        whiteSpace: getComputedStyle(button).whiteSpace,
        scrollWidth: button.scrollWidth,
        clientWidth: button.clientWidth,
      })),
      overflowingButtons: [...fixture.querySelectorAll("button")]
        .filter((button) => button.scrollWidth > button.clientWidth)
        .map((button) => ({
          label: button.textContent?.trim(),
          scrollWidth: button.scrollWidth,
          clientWidth: button.clientWidth,
        })),
      emailRecipient: fixture.querySelector(".shortcut-assistant-email label strong")?.textContent,
      hasManualInsertAction: [...fixture.querySelectorAll("button")].some((button) =>
        /insert at cursor|edit before inserting/i.test(button.textContent ?? "")),
      footerPosition: getComputedStyle(fixture.querySelector(".shortcut-overlay-result-footer")).position,
      countdownPosition: getComputedStyle(fixture.querySelector(".shortcut-overlay-result-countdown")).position,
    };
    overlay.classList.add("shortcut-overlay--dismissing");
    const dismissing = getComputedStyle(overlay).animationName;
    const selection = {
      body: getComputedStyle(document.body).userSelect,
      button: getComputedStyle(copy).userSelect,
    };
    fixture.remove();
    overlay.style.removeProperty("width");
    overlay.style.removeProperty("height");
    overlay.style.removeProperty("min-height");
    overlay.className = "shortcut-overlay shortcut-overlay--idle";
    return { collapsed, layout, dismissing, selection };
  });
  assert.equal(resultCardStates.collapsed.fontSize, "15px");
  assert.equal(resultCardStates.collapsed.selection, "text");
  assert.ok(Number.parseFloat(resultCardStates.collapsed.copyMinHeight) >= 32);
  assert.equal(resultCardStates.collapsed.copyLabel, "Copied");
  assert.equal(resultCardStates.collapsed.status, "Inserted into Chrome");
  assert.equal(resultCardStates.collapsed.countdownTransform, "matrix(0.5, 0, 0, 1, 0, 0)");
  assert.equal(resultCardStates.layout.frameHasNoHorizontalOverflow, true);
  assert.equal(resultCardStates.layout.cardHasNoHorizontalOverflow, true);
  assert.equal(resultCardStates.layout.cardDoesNotScroll, true);
  assert.equal(resultCardStates.layout.bodyScrollsVertically, true);
  assert.equal(resultCardStates.layout.actionRowWraps, true);
  assert.equal(resultCardStates.layout.actionRowHasNoHorizontalOverflow, true);
  assert.equal(
    resultCardStates.layout.buttonsKeepLabelsOnOneLine,
    true,
    JSON.stringify(resultCardStates.layout.buttonMetrics),
  );
  assert.deepEqual(resultCardStates.layout.overflowingButtons, []);
  assert.equal(resultCardStates.layout.emailRecipient, "arifzain2499@gmail.com");
  assert.equal(resultCardStates.layout.hasManualInsertAction, false);
  assert.equal(resultCardStates.layout.footerPosition, "static");
  assert.equal(resultCardStates.layout.countdownPosition, "relative");
  assert.equal(resultCardStates.dismissing, "voice-result-slide-up");
  assert.deepEqual(resultCardStates.selection, { body: "none", button: "none" });
  await shortcutPage.emulateMedia({ reducedMotion: "reduce" });
  await shortcutPage.locator(".shortcut-overlay").evaluate((overlay) => {
    overlay.className = "shortcut-overlay shortcut-overlay--result shortcut-overlay--dismissing";
  });
  const reducedMotionDuration = await shortcutPage.locator(".shortcut-overlay").evaluate((overlay) =>
    Number.parseFloat(getComputedStyle(overlay).animationDuration),
  );
  assert.ok(reducedMotionDuration <= 0.001, "result motion should respect reduced-motion preferences");
  await shortcutPage.emulateMedia({ reducedMotion: "no-preference" });
  await shortcutPage.locator(".shortcut-overlay").evaluate((overlay) => {
    overlay.className = "shortcut-overlay shortcut-overlay--idle";
  });
  const shortcutWindowFocusable = await application.evaluate(({ BrowserWindow }) => {
    const overlay = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().includes("#/shortcut"),
    );
    return overlay?.isFocusable() ?? null;
  });
  assert.equal(shortcutWindowFocusable, false, "the voice notch must not take keyboard focus");
  const overlayWindowStates = [
    { state: { phase: "idle" }, width: 140, height: 38 },
    { state: { phase: "listening", level: 0.5 }, width: 220, height: 38 },
    { state: { phase: "processing" }, width: 220, height: 38 },
    { state: { phase: "result", text: "Captured text", height: 96 }, width: shortcutViewport.width, height: 96 },
    { state: { phase: "result", text: "A longer captured transcript", height: 238, expanded: true }, width: shortcutViewport.width, height: 238 },
    { state: { phase: "result", text: "Clamped result height", height: 900 }, width: shortcutViewport.width, height: 380 },
    // Intentional fixture: exercise the shortcut error state and safe error-category log.
    { state: { phase: "error", message: "Capture failed" }, width: 320, height: 48 },
    { state: { phase: "error", message: "Didn't catch that. Try speaking a little longer." }, width: 320, height: 84 },
  ];
  for (const { state, width, height } of overlayWindowStates) {
    if (state.phase === "idle") {
      await shortcutPage.evaluate(() => window.voxly.hideShortcutOverlay());
    } else {
      await shortcutPage.evaluate((nextState) => window.voxly.reportNotchState(nextState), state);
    }
    try {
      await shortcutPage.waitForFunction(
        ([expectedWidth, expectedHeight]) =>
          window.innerWidth === expectedWidth && window.innerHeight === expectedHeight,
        [width, height],
        { timeout: 3_000 },
      );
    } catch (cause) {
      const actual = await shortcutPage.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
      }));
      throw new Error(
        `Notch window size for ${state.phase} was ${actual.width}x${actual.height}, expected ${width}x${height}.`,
        { cause },
      );
    }
  }
  await shortcutPage.evaluate(() => window.voxly.hideShortcutOverlay());
  await shortcutPage.waitForFunction(() => window.innerWidth === 140 && window.innerHeight === 38);
  console.log("PASS: voice result card states, friendly status, reduced motion, focus safety, and notch geometry");

  await page.evaluate(() => {
    window.__voxlyE2EHistoryEvents = [];
    window.voxly.onHistoryChanged((event) => window.__voxlyE2EHistoryEvents.push(event.source));
  });
  await shortcutPage.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => ({ getTracks: () => [{ stop() {} }] }),
    });
    class MockAudioContext {
      createAnalyser() {
        return {
          fftSize: 256,
          getByteTimeDomainData(samples) {
            samples.fill(128);
            if (window.__voxlyE2EScenario !== "E2E_SILENT") {
              for (let index = 0; index < samples.length; index += 1) {
                samples[index] = index % 2 === 0 ? 112 : 144;
              }
            }
          },
        };
      }
      createMediaStreamSource() { return { connect() {} }; }
      async resume() {}
      async close() {}
    }
    Object.defineProperty(window, "AudioContext", { configurable: true, value: MockAudioContext });
    class MockMediaRecorder extends EventTarget {
      static isTypeSupported() { return true; }
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable = null;
      onerror = null;
      onstop = null;
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        const event = new Event("dataavailable");
        Object.defineProperty(event, "data", {
          value: new Blob([window.__voxlyE2EScenario ?? ""], { type: this.mimeType }),
        });
        this.ondataavailable?.(event);
        this.dispatchEvent(new Event("stop"));
        this.onstop?.();
      }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: MockMediaRecorder });
  });

  async function runShortcutPipelineScenario(marker, expectedText, expectedHistoryCount, verifyCard, longResult = false) {
    await shortcutPage.evaluate((value) => { window.__voxlyE2EScenario = value; }, marker);
    await application.evaluate(() => globalThis.__voxlyE2E.startShortcutSession());
    await shortcutSurface.waitFor({ state: "visible" });
    await shortcutPage.waitForFunction(() => document.querySelector(".shortcut-overlay")?.dataset.state === "listening");
    await new Promise((resolve) => setTimeout(resolve, 700));
    await application.evaluate(() => globalThis.__voxlyE2E.stopShortcutSession());
    await shortcutPage.waitForFunction(
      () => document.querySelector(".shortcut-overlay")?.dataset.state === "result",
      null,
      { timeout: 15_000 },
    );
    const resultCard = shortcutPage.locator(".shortcut-overlay-result");
    assert.equal(await resultCard.getByRole("button", { name: /Insert at cursor/i }).count(), 0);
    assert.equal(await resultCard.getByRole("button", { name: /Edit before inserting/i }).count(), 0);
    try {
      await resultCard.waitFor({ state: "visible", timeout: 1_000 });
    } catch (error) {
      const state = await shortcutPage.evaluate(() => {
        const overlay = document.querySelector(".shortcut-overlay");
        const card = document.querySelector(".shortcut-overlay-result");
        const style = card ? getComputedStyle(card) : null;
        const rect = card?.getBoundingClientRect();
        const overlayRect = overlay?.getBoundingClientRect();
        return {
          phase: overlay?.getAttribute("data-state"),
          className: overlay?.className,
          cardDisplay: style?.display,
          cardPosition: style?.position,
          cardTop: style?.top,
          cardBottom: style?.bottom,
          cardHeight: style?.height,
          cardMaxHeight: style?.maxHeight,
          cardVisibility: style?.visibility,
          cardOpacity: style?.opacity,
          cardRect: rect ? { width: rect.width, height: rect.height, top: rect.top } : null,
          overlayRect: overlayRect ? { width: overlayRect.width, height: overlayRect.height } : null,
          resultText: card?.textContent,
        };
      });
      console.error(
        "Shortcut result visibility diagnostics:",
        { renderer: state, main: await application.evaluate(() => globalThis.__voxlyE2E.getOverlayStatus()) },
      );
      throw error;
    }
    await shortcutPage.waitForFunction((expectLongBody) => {
      const overlay = document.querySelector(".shortcut-overlay");
      const body = document.querySelector(".shortcut-overlay-result-body");
      const status = document.querySelector(".shortcut-overlay-result-status");
      const actions = document.querySelector(".shortcut-overlay-result-actions");
      const buttons = [...(actions?.querySelectorAll("button") ?? [])];
      if (!overlay || !body || !status || !actions) return false;
      const statusRect = status.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      const buttonsFit = buttons.every((button) => {
        const rect = button.getBoundingClientRect();
        return rect.top >= -1 &&
          rect.bottom <= window.innerHeight + 1 &&
          button.scrollWidth <= button.clientWidth + 1;
      });
      return window.innerHeight >= 96 &&
        window.innerHeight <= 380 &&
        buttonsFit &&
        statusRect.bottom <= actionsRect.top + 1 &&
        (!expectLongBody || body.scrollHeight > body.clientHeight + 1);
    }, longResult, { timeout: 5_000 });
    const widthDeadline = Date.now() + 3_000;
    let overlayWidthsMatch = false;
    while (Date.now() < widthDeadline) {
      const rendererWidth = await shortcutPage.evaluate(() => window.innerWidth);
      const mainState = await application.evaluate(() => globalThis.__voxlyE2E.getOverlayStatus());
      if (typeof mainState.bounds?.width === "number" &&
        Math.abs(mainState.bounds.width - rendererWidth) <= 1) {
        overlayWidthsMatch = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(overlayWidthsMatch, true, "renderer content width and native overlay width settle within one pixel");
    try {
      await shortcutPage.waitForFunction(() => {
        const overlay = document.querySelector(".shortcut-overlay");
        const card = document.querySelector(".shortcut-overlay-result");
        const footer = document.querySelector(".shortcut-overlay-result-footer");
        return Boolean(
          overlay &&
          card &&
          footer &&
          Math.abs(overlay.getBoundingClientRect().height - window.innerHeight) < 1 &&
          card.getBoundingClientRect().height >= footer.getBoundingClientRect().height,
        );
      }, null, { timeout: 3_000 });
    } catch (cause) {
      const geometry = await shortcutPage.evaluate(() => {
        const overlay = document.querySelector(".shortcut-overlay");
        const card = document.querySelector(".shortcut-overlay-result");
        const footer = document.querySelector(".shortcut-overlay-result-footer");
        return {
          state: overlay?.getAttribute("data-state"),
          viewportHeight: window.innerHeight,
          overlayHeight: overlay?.getBoundingClientRect().height,
          cardHeight: card?.getBoundingClientRect().height,
          footerHeight: footer?.getBoundingClientRect().height,
          footerScrollHeight: footer?.scrollHeight,
        };
      });
      throw new Error(`Shortcut result card geometry did not settle for ${marker}: ${JSON.stringify(geometry)}`, { cause });
    }
    const cardGeometry = await shortcutPage.evaluate(() => {
      const overlay = document.querySelector(".shortcut-overlay");
      const card = document.querySelector(".shortcut-overlay-result");
      const body = document.querySelector(".shortcut-overlay-result-body");
      const status = document.querySelector(".shortcut-overlay-result-status");
      const actions = document.querySelector(".shortcut-overlay-result-actions");
      const header = document.querySelector(".shortcut-overlay-header");
      const footer = document.querySelector(".shortcut-overlay-result-footer");
      const countdown = document.querySelector(".shortcut-overlay-result-countdown");
      const cardStyle = card ? getComputedStyle(card) : null;
      const lastContent = body?.lastElementChild;
      const lastText = lastContent?.lastElementChild;
      return {
        overlayHeight: overlay?.getBoundingClientRect().height ?? 0,
        cardHeight: card?.getBoundingClientRect().height ?? 0,
        headerHeight: header?.getBoundingClientRect().height ?? 0,
        footerHeight: footer?.getBoundingClientRect().height ?? 0,
        footerScrollHeight: footer?.scrollHeight ?? 0,
        countdownHeight: countdown?.getBoundingClientRect().height ?? 0,
        cardPaddingTop: cardStyle?.paddingTop,
        cardPaddingBottom: cardStyle?.paddingBottom,
        footerMarginTop: footer ? getComputedStyle(footer).marginTop : null,
        viewportHeight: window.innerHeight,
        width: window.innerWidth,
        bodyScrollHeight: body?.scrollHeight ?? 0,
        bodyClientHeight: body?.clientHeight ?? 0,
        bodyRect: body ? {
          top: body.getBoundingClientRect().top,
          bottom: body.getBoundingClientRect().bottom,
          height: body.getBoundingClientRect().height,
        } : null,
        contentRect: lastContent ? {
          top: lastContent.getBoundingClientRect().top,
          bottom: lastContent.getBoundingClientRect().bottom,
          height: lastContent.getBoundingClientRect().height,
        } : null,
        lastTextRect: lastText ? {
          top: lastText.getBoundingClientRect().top,
          bottom: lastText.getBoundingClientRect().bottom,
          height: lastText.getBoundingClientRect().height,
        } : null,
        frameHasNoHorizontalOverflow: (overlay?.scrollWidth ?? 0) <= (overlay?.clientWidth ?? 0),
        statusBottom: status?.getBoundingClientRect().bottom ?? 0,
        actionsTop: actions?.getBoundingClientRect().top ?? 0,
        contentGap: Math.max(0,
          (status?.getBoundingClientRect().top ?? 0) -
          (lastContent?.getBoundingClientRect().bottom ?? 0)),
        buttonBounds: [...(actions?.querySelectorAll("button") ?? [])].map((button) => {
          const rect = button.getBoundingClientRect();
          return {
            top: rect.top,
            bottom: rect.bottom,
            minHeight: Number.parseFloat(getComputedStyle(button).minHeight),
            whiteSpace: getComputedStyle(button).whiteSpace,
          };
        }),
      };
    });
    assert.ok(
      cardGeometry.overlayHeight >= 96 && cardGeometry.overlayHeight <= 380,
      `overlay height is outside the result clamp: ${JSON.stringify(cardGeometry)}`,
    );
    assert.ok(cardGeometry.cardHeight > 0, "the result card has visible layout height");
    if (marker === "E2E_DICTATION") {
      assert.ok(cardGeometry.width >= 190 && cardGeometry.width <= 440, "short dictation uses a compact content-fit width");
    } else if (longResult) {
      assert.equal(cardGeometry.width, 500, "long assistant content uses the maximum result width");
    }
    assert.equal(cardGeometry.frameHasNoHorizontalOverflow, true);
    assert.ok(cardGeometry.statusBottom <= cardGeometry.actionsTop + 1, "status and actions occupy separate rows");
    assert.ok(cardGeometry.buttonBounds.every((button) =>
      button.top >= -1 &&
      button.bottom <= cardGeometry.viewportHeight + 1 &&
      button.minHeight >= 28 &&
      button.whiteSpace === "nowrap"));
    if (marker === "E2E_EMAIL") {
      assert.equal(cardGeometry.buttonBounds.length, 0, "assistant email results have no footer action buttons");
      assert.equal(await shortcutPage.locator(".shortcut-overlay-assistant-copy").count(), 1);
    }
    if (longResult) {
      assert.ok(cardGeometry.bodyScrollHeight > cardGeometry.bodyClientHeight, "long result content scrolls inside the body");
    } else if (marker === "E2E_DICTATION") {
      assert.ok(
        cardGeometry.contentGap <= 24,
        `short results do not leave a large blank gap before the footer: ${JSON.stringify(cardGeometry)}`,
      );
    }
    if (marker === "E2E_EMAIL") {
      await resultCard.getByLabel("Email recipient").waitFor({ state: "visible" });
      assert.equal(await resultCard.getByLabel("Email recipient").inputValue(), expectedText);
    } else {
      await resultCard.getByText(expectedText, { exact: false }).waitFor({ state: "visible" });
    }
    await page.waitForFunction((count) =>
      window.__voxlyE2EHistoryEvents.filter((source) => source === "voice-session").length >= count,
    expectedHistoryCount);
    await waitForWorkspace(
      (snapshot) => snapshot.history.length === expectedHistoryCount,
      `shortcut history entry ${expectedHistoryCount} saved`,
    );
    const mainOverlay = await application.evaluate(() => globalThis.__voxlyE2E.getOverlayStatus());
    assert.equal(mainOverlay.phase, "result");
    assert.equal(mainOverlay.visible, true);
    assert.ok(
      Math.abs(mainOverlay.bounds.width - cardGeometry.width) <= 1,
      `native overlay and renderer widths differ by at most one pixel: ${mainOverlay.bounds.width} vs ${cardGeometry.width}`,
    );
    assert.ok(mainOverlay.bounds.height >= 96 && mainOverlay.bounds.height <= 380);
    assert.equal(
      await shortcutPage.locator(".shortcut-overlay").getAttribute("data-state"),
      "result",
      "history:changed must not reset or hide the result card",
    );
    await verifyCard(resultCard);
  }

  const conversationsBeforeDictation = (await page.evaluate(() => window.voxly.getSnapshot()))
    .workspace.conversations.length;
  await runShortcutPipelineScenario("E2E_DICTATION", "Dictation smoke test", 1, async (card) => {
    assert.equal(await card.getByRole("button", { name: "Open in Conversations" }).count(), 0);
  });
  assert.equal(
    (await page.evaluate(() => window.voxly.getSnapshot())).workspace.conversations.length,
    conversationsBeforeDictation,
    "shortcut Dictation creates History only",
  );
  await navigate("Home", /A good day to think/);
  const shortcutConversationsBeforeAssistant = (await page.evaluate(() => window.voxly.getSnapshot()))
    .workspace.conversations.filter((item) => item.id.startsWith("shortcut-")).length;
  await application.evaluate(() => globalThis.__voxlyE2E.minimizeMainWindow());
  await runShortcutPipelineScenario("E2E_LONG_LIST", "Choose one priority", 2, async (card) => {
    assert.equal(await card.locator(".shortcut-assistant-markdown strong").count(), 10);
    assert.doesNotMatch(await card.locator(".shortcut-assistant-markdown").innerText(), /\*\*/);
    await shortcutPage.locator(".shortcut-overlay-assistant-copy").waitFor({ state: "visible" });
    assert.equal(await card.locator(".shortcut-overlay-result-actions .shortcut-overlay-copy").count(), 0);
    await waitForWorkspace(
      (snapshot) => snapshot.workspace?.conversations.filter((item) => item.id.startsWith("shortcut-")).length ===
        shortcutConversationsBeforeAssistant + 1,
      "shortcut Assistant conversation arrives while the main window is minimized",
    );
    assert.equal(
      await application.evaluate(() => globalThis.__voxlyE2E.isMainWindowMinimized()),
      true,
      "saving a shortcut Assistant result does not restore or focus the main window",
    );
    assert.equal(await card.getByRole("button", { name: "Open in Conversations" }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "Regenerate" }).count(), 0);
    await page.waitForFunction(() => [...document.querySelectorAll(".recent-conversation")]
      .some((item) => item.textContent?.includes("Choose one priority")));
    const recentlyInMotion = await page.locator(".recent-conversation").allInnerTexts();
    assert.ok(
      recentlyInMotion.some((text) => text.includes("Choose one priority")),
      "Home Recently in motion updates while the main window stays minimized",
    );
  }, true);
  assert.equal(
    await application.evaluate(() => globalThis.__voxlyE2E.isMainWindowMinimized()),
    true,
    "the result card has no control that restores the main window",
  );
  const savedShortcutConversation = (await page.evaluate(() => window.voxly.getSnapshot()))
    .workspace.conversations.filter((item) => item.id.startsWith("shortcut-"));
  assert.equal(savedShortcutConversation.length, shortcutConversationsBeforeAssistant + 1);
  assert.equal(
    savedShortcutConversation.at(-1).title,
    "What are 10 useful tips for staying focused?".slice(0, 42),
    "shortcut Assistant uses the same first-42-character title rule as Conversations",
  );
  assert.equal(savedShortcutConversation.at(-1).messages.length, 2);
  await runShortcutPipelineScenario("E2E_EMAIL", "arifzain2499@gmail.com", 3, async (card) => {
    assert.equal(await card.getByLabel("Email recipient").inputValue(), "arifzain2499@gmail.com");
    await card.getByText("Connect Google to save drafts.", { exact: true }).first().waitFor({ state: "visible" });
  });
  await runShortcutPipelineScenario("E2E_CAPABILITIES", "Voxly can:", 4, async (card) => {
    await card.getByText(/Use voice dictation/).waitFor({ state: "visible" });
  });
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.conversations.filter((item) => item.id.startsWith("shortcut-")).length ===
      shortcutConversationsBeforeAssistant + 3,
    "each shortcut Assistant result creates one saved conversation",
  );
  const automaticPasteCalls = await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls());
  assert.equal(automaticPasteCalls.length, 4, "dictation, assistant, email, and capability results are each auto-inserted");
  assert.equal(new Set(automaticPasteCalls.map(({ sessionId }) => sessionId)).size, 4);
  assert.ok(automaticPasteCalls.every(({ automatic }) => automatic));
  assert.match(automaticPasteCalls[2].text, /^To: arifzain2499@gmail\.com\nSubject:/);
  assert.equal(await shortcutPage.locator(".shortcut-overlay-result-status").innerText(), "Inserted into Notepad.");

  await page.evaluate(() => { window.location.hash = "#/settings"; });
  await page.getByRole("heading", { name: "Settings" }).waitFor({ state: "visible" });
  const autoInsertSwitch = page.getByRole("switch", { name: "Insert results automatically" });
  assert.equal(await autoInsertSwitch.getAttribute("aria-checked"), "true");
  await autoInsertSwitch.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.insertResultsAutomatically === false,
    "automatic shortcut insertion disabled",
  );
  await page.locator('[data-testid="toast-item"][data-variant="success"]').filter({ hasText: "Settings saved" }).first().waitFor({ state: "visible" });
  assert.equal(await shortcutPage.locator('[data-testid="toast-viewport"]').count(), 0, "toasts do not appear in the shortcut overlay window");
  await runShortcutPipelineScenario("E2E_DICTATION", "Dictation smoke test", 5, async (card) => {
    await card.getByRole("button", { name: "Copy" }).waitFor({ state: "visible" });
    await card.getByText(/Automatic insertion is turned off/).waitFor({ state: "visible" });
  });
  assert.equal(
    (await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls())).length,
    4,
    "the OFF setting prevents insertion while retaining a Copy action",
  );
  await autoInsertSwitch.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.insertResultsAutomatically === true,
    "automatic shortcut insertion restored",
  );
  await application.evaluate(() => globalThis.__voxlyE2E.setGoogleConnected(true));
  const autoDraftSwitch = page.getByRole("switch", {
    name: "Automatically save email drafts to Gmail",
  });
  assert.equal(await autoDraftSwitch.getAttribute("aria-checked"), "false");
  await runShortcutPipelineScenario("E2E_EMAIL", "arifzain2499@gmail.com", 6, async (card) => {
    assert.equal(await card.getByRole("button", { name: "Create Gmail draft" }).count(), 0);
    const consentDialog = card.getByRole("dialog", { name: "Confirm automatic Gmail drafts" });
    await consentDialog.getByText(
      "Voxly will send the recipient, subject and body of emails you dictate to Gmail to save them as a DRAFT in your Drafts folder. Voxly never sends, deletes or edits existing emails.",
      { exact: true },
    ).waitFor({ state: "visible" });
    await consentDialog.getByRole("button", { name: "Save drafts automatically" }).click();
    await card.getByText("Draft saved in mock@example.test", { exact: true }).first().waitFor({ state: "visible" });
    const openBtn = card.getByRole("button", { name: "Open in Gmail" });
    await openBtn.waitFor({ state: "visible" });
    await openBtn.click();
  });
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.autoCreateGmailDraft === true &&
      snapshot.workspace?.preferences.gmailAutoDraftConsentGranted === true,
    "automatic Gmail drafts enabled after first-use consent",
  );
  assert.equal(
    await application.evaluate(() => globalThis.__voxlyE2E.getGmailDraftCallCount()),
    1,
    "automatic Gmail draft creation happens once for the shortcut session",
  );
  const firstDraftApiCalls = await application.evaluate(() => globalThis.__voxlyE2E.getGmailApiCalls());
  assert.equal(firstDraftApiCalls.length, 2, "exactly one drafts.create then one drafts.get verification");
  assert.equal(firstDraftApiCalls[0].method, "POST");
  assert.equal(firstDraftApiCalls[0].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
  assert.equal(firstDraftApiCalls[1].method, "GET");
  assert.equal(firstDraftApiCalls[1].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts/e2e-draft-1");
  const firstMime = Buffer.from(firstDraftApiCalls[0].body.message.raw, "base64url").toString("utf8");
  assert.match(firstMime, /^To: arifzain2499@gmail\.com\r\nSubject:/);
  assert.match(firstMime, /MIME-Version: 1\.0\r\nContent-Type: text\/plain; charset="UTF-8"/);
  const openedUrls = await application.evaluate(() => globalThis.__voxlyE2E.getOpenedExternalUrls());
  assert.equal(openedUrls.at(-1), "https://mail.google.com/mail/u/mock@example.test/#drafts");

  await application.evaluate(() => globalThis.__voxlyE2E.setGmailDraftShouldFail(true));
  await runShortcutPipelineScenario("E2E_EMAIL", "arifzain2499@gmail.com", 7, async (card) => {
    assert.equal(await card.getByText(/Draft saved in/i).count(), 0, "failed create must never show saved status");
    const tryAgainButton = card.getByRole("button", { name: "Try again" });
    await tryAgainButton.waitFor({ state: "visible" });
    await application.evaluate(() => globalThis.__voxlyE2E.setGmailDraftShouldFail(false));
    await tryAgainButton.click();
    await card.getByText("Draft saved in mock@example.test", { exact: true }).first().waitFor({ state: "visible" });
    await card.getByRole("button", { name: "Open in Gmail" }).waitFor({ state: "visible" });
  });

  await autoDraftSwitch.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.autoCreateGmailDraft === false,
    "automatic Gmail drafts disabled for skipped-reason check",
  );
  await runShortcutPipelineScenario("E2E_EMAIL", "arifzain2499@gmail.com", 8, async (card) => {
    await card.getByText("Auto-draft is off in Settings.", { exact: true }).first().waitFor({ state: "visible" });
  });
  await autoDraftSwitch.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.autoCreateGmailDraft === true,
    "automatic Gmail drafts restored",
  );

  await page.evaluate(async () => {
    const snapshot = await window.voxly.getSnapshot();
    snapshot.workspace.profile.name = "Zain Arif";
    await window.voxly.saveWorkspace(snapshot.workspace);
  });
  await waitForWorkspace((snapshot) => snapshot.workspace?.profile.name === "Zain Arif", "personalized greeting profile name saved");
  const pasteCountBeforeGreeting = await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls().length);
  const conversationsBeforeGreeting = (await page.evaluate(() => window.voxly.getSnapshot())).workspace.conversations.length;
  await application.evaluate(() => globalThis.__voxlyE2E.minimizeMainWindow());
  await runShortcutPipelineScenario("E2E_GREETING", "Hello Zain! How can I help you today?", 9, async (card) => {
    await card.getByTestId("assistant-text-result").getByText("Hello Zain! How can I help you today?", { exact: true }).waitFor({ state: "visible" });
    await shortcutPage.getByRole("button", { name: "Copy result" }).waitFor({ state: "visible" });
    assert.equal(await shortcutPage.locator(".shortcut-overlay-assistant-copy").count(), 1);
    await card.locator(".shortcut-overlay-result-footer").waitFor({ state: "hidden" });
    assert.equal(await card.getByRole("button", { name: "Regenerate" }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "Open in Conversations" }).count(), 0);
    assert.equal(await card.getByText(/Inserted into Explorer/).count(), 0);
    assert.match(await shortcutPage.locator(".shortcut-overlay-brand").innerText(), /Voxly/);
  });
  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.isMainWindowMinimized()), true, "greeting result keeps the main window minimized");
  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls().length), pasteCountBeforeGreeting, "greeting is not pasted into the active cursor");
  assert.equal((await page.evaluate(() => window.voxly.getSnapshot())).workspace.conversations.length, conversationsBeforeGreeting);
  const greetingHistory = await page.evaluate(() => window.voxly.getSnapshot()).then((snapshot) =>
    snapshot.history.filter((entry) => entry.inputText.trim().toLowerCase() === "hello"),
  );
  assert.equal(greetingHistory.length, 1, "one Assistant history entry is saved for the greeting");
  assert.equal(greetingHistory[0].mode, "assistant");
  assert.equal(greetingHistory[0].title, "Voxly · Assistant");
  assert.equal(greetingHistory[0].outputText, "Hello Zain! How can I help you today?");
  await runShortcutPipelineScenario("E2E_DEVANAGARI", "Assalam o alaikum, yeh ek Urdu test hai.", 10, async (card) => {
    const text = await card.innerText();
    assert.doesNotMatch(text, /[\u0900-\u097F]/u, "Devanagari transcript is never shown to the user");
  });
  const promptPasteCount = await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls().length);
  const promptCopyCount = await application.evaluate(() => globalThis.__voxlyE2E.getCopiedTexts().length);
  await application.evaluate(() => globalThis.__voxlyE2E.minimizeMainWindow());
  await runShortcutPipelineScenario("E2E_PROMPT_REQUEST", "Make the copy button smaller.", 11, async (card) => {
    const resultText = await card.locator(".shortcut-overlay-result-body").innerText();
    assert.equal(resultText.includes("\n"), false, "prompt result is one paragraph");
    assert.doesNotMatch(resultText, /(?:^|\s)(?:Goal|Role|Task|Context|Requirements|Constraints|Done when|Output Format):?\s*(?:\n|$)/iu);
    assert.doesNotMatch(resultText, /(?:^|\s)[-*•]\s/u);
    assert.match(resultText, /Assuming no file or component names were provided/u);
    assert.doesNotMatch(resultText, /Button\.tsx|Here is your prompt/u);
    const copyButton = card.getByRole("button", { name: "Copy result" });
    await copyButton.click();
    assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getCopiedTexts().length), promptCopyCount + 1);
    const copiedPrompt = await application.evaluate(() => globalThis.__voxlyE2E.getCopiedTexts().at(-1));
    const savedPrompt = await page.evaluate(async () => (await window.voxly.getSnapshot()).history.find((entry) => entry.mode === "prompt")?.outputText);
    assert.equal(copiedPrompt === savedPrompt, true, "Copy places the generated prompt on the clipboard");
    await card.getByRole("button", { name: "Paste here" }).click();
    const pasteCalls = await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls());
    assert.equal(pasteCalls.length, promptPasteCount + 1);
    assert.equal(pasteCalls.at(-1).automatic, false, "Paste here uses the cursor insertion path manually");
    assert.equal(pasteCalls.at(-1).text === savedPrompt, true, "Paste here inserts the generated prompt");
    assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.isMainWindowMinimized()), true,
      "Copy and Paste here keep the main window minimized");
  });
  let promptHistory = await page.evaluate(() => window.voxly.getSnapshot()).then((snapshot) =>
    snapshot.history.filter((entry) => entry.mode === "prompt" && entry.inputText === "Write me a prompt to make the copy button smaller"),
  );
  assert.equal(promptHistory.length, 1, "one Prompt history entry is saved for one voice request");
  assert.equal(promptHistory[0].resultKind, "prompt_request");

  await page.evaluate(() => { window.location.hash = "#/settings"; });
  await page.getByRole("heading", { name: "Settings" }).waitFor({ state: "visible" });
  const promptAutoInsertSwitch = page.getByRole("switch", { name: "Automatically insert voice prompts" });
  assert.equal(await promptAutoInsertSwitch.getAttribute("aria-checked"), "false", "prompt auto-insert is off by default");
  await promptAutoInsertSwitch.click();
  await waitForWorkspace((snapshot) => snapshot.workspace?.preferences.promptResultsAutoInsert === true, "prompt auto-insert enabled");
  const automaticPromptPasteCount = await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls().length);
  await runShortcutPipelineScenario("E2E_PROMPT_REQUEST", "Make the copy button smaller.", 12, async (card) => {
    await card.getByRole("button", { name: "Paste here" }).waitFor({ state: "visible" });
    const calls = await application.evaluate(() => globalThis.__voxlyE2E.getPasteCalls());
    assert.equal(calls.length, automaticPromptPasteCount + 1);
    assert.equal(calls.at(-1).automatic, true, "enabled prompt auto-insert uses the captured cursor target");
    assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.isMainWindowMinimized()), true,
      "automatic insertion does not focus the main window");
  });
  await promptAutoInsertSwitch.click();
  await waitForWorkspace((snapshot) => snapshot.workspace?.preferences.promptResultsAutoInsert === false, "prompt auto-insert returned to off");
  promptHistory = await page.evaluate(() => window.voxly.getSnapshot()).then((snapshot) =>
    snapshot.history.filter((entry) => entry.mode === "prompt" && entry.inputText === "Write me a prompt to make the copy button smaller"),
  );
  assert.equal(promptHistory.length, 2, "each Prompt shortcut adds one history row with no duplicate saves");
  const chatsBeforeSilentCapture = await application.evaluate(() => globalThis.__voxlyE2EGroqChatCalls);
  const transcriptionsBeforeSilentCapture = await application.evaluate(() => globalThis.__voxlyE2ETranscriptionPrompts.length);
  await shortcutPage.evaluate((value) => { window.__voxlyE2EScenario = value; }, "E2E_SILENT");
  await application.evaluate(() => globalThis.__voxlyE2E.startShortcutSession());
  await shortcutSurface.waitFor({ state: "visible" });
  try {
    await shortcutPage.waitForFunction(() => document.querySelector(".shortcut-overlay")?.dataset.state === "listening");
  } catch (error) {
    console.error("Silent-capture startup diagnostics:", {
      renderer: await shortcutPage.evaluate(() => ({
        state: document.querySelector(".shortcut-overlay")?.dataset.state,
        text: document.querySelector(".shortcut-overlay")?.textContent,
      })),
      main: await application.evaluate(() => globalThis.__voxlyE2E.getOverlayStatus()),
    });
    throw error;
  }
  await application.evaluate(() => globalThis.__voxlyE2E.stopShortcutSession());
  const silentNotice = shortcutPage.locator(".shortcut-overlay-error");
  await silentNotice.getByText("No speech heard", { exact: true }).waitFor({ state: "visible" });
  await silentNotice.getByText("Try speaking a little longer", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await silentNotice.locator(":scope > svg").count(), 1, "silent notice has exactly one icon");
  assert.equal(await shortcutPage.locator(".shortcut-overlay-header").count(), 0, "silent notice has no Needs attention header");
  assert.equal(await shortcutPage.locator(".shortcut-overlay-result").count(), 0, "near-silent audio shows a notice, not a result card");
  assert.equal(await page.evaluate(() => window.voxly.getSnapshot()).then((snapshot) => snapshot.history.length), 12);
  assert.equal(
    await application.evaluate(() => globalThis.__voxlyE2EGroqChatCalls),
    chatsBeforeSilentCapture,
    "near-silent audio does not call an LLM",
  );
  assert.equal(
    await application.evaluate(() => globalThis.__voxlyE2ETranscriptionPrompts.length),
    transcriptionsBeforeSilentCapture,
    "near-silent audio is rejected before any Groq transcription request",
  );
  await shortcutPage.waitForFunction(() => document.querySelector(".shortcut-overlay")?.dataset.state === "idle", null, { timeout: 4_000 });
  await application.evaluate(() => globalThis.__voxlyE2E.stopShortcutSession());
  await shortcutPage.evaluate(() => window.voxly.hideShortcutOverlay());
  await page.evaluate(() => { window.location.hash = "#/settings"; });
  await page.getByRole("heading", { name: "Settings" }).waitFor({ state: "visible" });
  assert.equal(await page.getByRole("button", { name: "Diagnostics" }).count(), 0, "Settings has no Diagnostics tab");
  assert.doesNotMatch(await page.getByLabel("Speech language").innerText(), /Hindi/i, "Settings has no Hindi option");
  const meetingRemindersSwitch = page.getByRole("switch", { name: "Meeting reminders" });
  assert.equal(await meetingRemindersSwitch.getAttribute("aria-checked"), "true");
  await meetingRemindersSwitch.click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.meetingRemindersEnabled === false,
    "meeting reminders can be disabled",
  );
  await meetingRemindersSwitch.click();
  await page.getByLabel("Meeting reminder lead time").selectOption("1");
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.preferences.meetingRemindersEnabled === true &&
      snapshot.workspace?.preferences.meetingReminderLeadMinutes === 1,
    "meeting reminder settings persist",
  );
  await page.getByLabel("Meeting reminder lead time").selectOption("5");
  const shortcutSelect = page.getByRole("combobox", { name: "Global voice shortcut" });
  assert.equal(await shortcutSelect.evaluate((element) => element.tagName), "SELECT");
  const shortcutOptions = await shortcutSelect.locator("option").evaluateAll((options) =>
    options.map((option) => option.value),
  );
  assert.deepEqual(shortcutOptions, [
    "ctrl-shift",
    "ctrl-alt",
    "ctrl-shift-space",
    "ctrl-alt-space",
  ]);
  const shortcutBeforeTyping = await shortcutSelect.inputValue();
  assert.equal(shortcutBeforeTyping, "ctrl-shift", "preset tests start from the default shortcut");
  await shortcutSelect.focus();
  await shortcutSelect.press("z");
  assert.equal(await shortcutSelect.inputValue(), shortcutBeforeTyping, "preset selector does not accept free text");
  for (const [index, preset] of shortcutOptions.entries()) {
    await shortcutSelect.selectOption(preset);
    await waitForWorkspace(
      (snapshot) => snapshot.workspace?.preferences.shortcutAccelerator === preset,
      `voice shortcut preset ${preset} persists`,
    );
    const labels = ["Ctrl + Shift", "Ctrl + Alt", "Ctrl + Shift + Space", "Ctrl + Alt + Space"];
    assert.equal(await page.locator(".sidebar-shortcut-hint kbd").innerText(), labels[index]);
    assert.equal(
      await page.locator(".sidebar-shortcut-hint").getAttribute("title"),
      `Voice shortcut: ${labels[index]}`,
    );
    let updatedTray = await application.evaluate(() => globalThis.__voxlyE2E.getTrayStatus());
    const trayLabelDeadline = Date.now() + 5_000;
    while (updatedTray.menuLabels[1] !== `Voice shortcut: ${labels[index]}` &&
      Date.now() < trayLabelDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      updatedTray = await application.evaluate(() => globalThis.__voxlyE2E.getTrayStatus());
    }
    assert.equal(updatedTray.menuLabels[1], `Voice shortcut: ${labels[index]}`);
    await shortcutSelect.selectOption("ctrl-shift");
    await waitForWorkspace(
      (snapshot) => snapshot.workspace?.preferences.shortcutAccelerator === "ctrl-shift",
      `voice shortcut preset ${preset} resets to default`,
    );
    assert.equal(await page.locator(".sidebar-shortcut-hint kbd").innerText(), "Ctrl + Shift");
    assert.equal(
      await page.locator(".sidebar-shortcut-hint").getAttribute("title"),
      "Voice shortcut: Ctrl + Shift",
    );
    let resetTray = await application.evaluate(() => globalThis.__voxlyE2E.getTrayStatus());
    const resetTrayDeadline = Date.now() + 5_000;
    while (resetTray.menuLabels[1] !== "Voice shortcut: Ctrl + Shift" && Date.now() < resetTrayDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      resetTray = await application.evaluate(() => globalThis.__voxlyE2E.getTrayStatus());
    }
    assert.equal(resetTray.menuLabels[1], "Voice shortcut: Ctrl + Shift");
  }
  await navigate("Guides", "Guides for the curious.");
  await page.locator('.tutorial-card[data-guide-id="first-voice-note"]').click();
  await page.getByRole("checkbox", {
    name: 'Mark "Use Ctrl + Shift hold-to-talk dictation" complete',
  }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Back" }).click();
  await navigate("Settings", "Settings");
  await page.evaluate(async () => {
    await window.voxly.setShortcutPreferences(false, "hold", "ctrl-shift");
  });
  await page.evaluate(() => { window.location.hash = "#/history"; });
  await page.getByRole("heading", { name: "History" }).waitFor({ state: "visible" });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Clear history" }).click();
  await page.getByText("No saved history yet").waitFor({ state: "visible" });

  await application.evaluate(() => globalThis.__voxlyE2E.showMockMeetingPrompt("e2e-meeting-prime"));
  const meetingPromptPage = await waitForWindowByRoute("/meeting-prompt");
  monitorPage(meetingPromptPage);
  await meetingPromptPage.locator(".meeting-prompt-card").waitFor({ state: "visible" });
  const detectedNotchLayout = await meetingPromptPage.evaluate(() => {
    const card = document.querySelector(".meeting-prompt-card");
    const heading = card?.querySelector(".meeting-prompt-heading");
    const controls = card?.querySelector(".meeting-prompt-controls");
    const buttons = [...(card?.querySelectorAll("button") ?? [])];
    const headingRect = heading?.getBoundingClientRect();
    const controlsRect = controls?.getBoundingClientRect();
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      cardFits: Boolean(card && card.scrollWidth <= card.clientWidth),
      textAndControlsDoNotOverlap: Boolean(
        headingRect && controlsRect &&
        (headingRect.right <= controlsRect.left ||
          controlsRect.right <= headingRect.left ||
          headingRect.bottom <= controlsRect.top ||
          controlsRect.bottom <= headingRect.top),
      ),
      buttonBounds: buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
      }),
    };
  });
  assert.ok(detectedNotchLayout.width >= 340 && detectedNotchLayout.width <= 460);
  assert.equal(detectedNotchLayout.cardFits, true);
  assert.equal(detectedNotchLayout.textAndControlsDoNotOverlap, true);
  assert.ok(detectedNotchLayout.buttonBounds.every((rect) =>
    rect.top >= -1 && rect.bottom <= detectedNotchLayout.height + 1 && rect.left >= 0 && rect.right <= detectedNotchLayout.width + 1));
  assert.ok(detectedNotchLayout.buttonBounds.every((rect, index, list) =>
    list.slice(index + 1).every((other) =>
      rect.right <= other.left || other.right <= rect.left || rect.bottom <= other.top || other.bottom <= rect.top)));
  await meetingPromptPage.evaluate(() => {
    let displayCaptureCount = 0;
    let microphoneCaptureCount = 0;
    const makeTrack = () => ({ kind: "audio", stop() {} });
    class MockMediaStream {
      constructor(tracks = []) { this.tracks = tracks; }
      getTracks() { return this.tracks; }
      getAudioTracks() { return this.tracks.filter((track) => track.kind === "audio"); }
    }
    class MockAudioContext {
      createAnalyser() {
        return { fftSize: 256, getByteTimeDomainData(samples) { samples.fill(128); } };
      }
      createMediaStreamSource() { return { connect() {} }; }
      createMediaStreamDestination() { return { stream: new MockMediaStream([makeTrack()]) }; }
      async resume() {}
      async close() {}
    }
    class MockMediaRecorder extends EventTarget {
      static isTypeSupported() { return true; }
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable = null;
      onerror = null;
      onstop = null;
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        const event = new Event("dataavailable");
        Object.defineProperty(event, "data", {
          value: new Blob([window.__voxlyE2EScenario ?? "E2E_MEETING_BUSY"], { type: this.mimeType }),
        });
        this.ondataavailable?.(event);
        this.dispatchEvent(new Event("stop"));
        this.onstop?.();
      }
    }
    Object.defineProperty(window, "AudioContext", { configurable: true, value: MockAudioContext });
    Object.defineProperty(window, "MediaStream", { configurable: true, value: MockMediaStream });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: MockMediaRecorder });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        microphoneCaptureCount += 1;
        return new MockMediaStream([makeTrack()]);
      },
    });
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: async () => {
        displayCaptureCount += 1;
        return new MockMediaStream([makeTrack()]);
      },
    });
    Object.defineProperty(window, "__meetingCaptureCounts", {
      configurable: true,
      value: () => ({ displayCaptureCount, microphoneCaptureCount }),
    });
    Object.defineProperty(window, "__resetMeetingCaptureCounts", {
      configurable: true,
      value: () => {
        displayCaptureCount = 0;
        microphoneCaptureCount = 0;
      },
    });
  });
  assert.deepEqual(
    await meetingPromptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 0 },
    "showing a possible-meeting prompt never starts a capture",
  );
  await meetingPromptPage.getByRole("button", { name: "Dismiss meeting prompt" }).evaluate((button) => button.click());

  const consentStateBeforeTest = await page.evaluate(async () => {
    const snapshot = await window.voxly.getSnapshot();
    if (!snapshot.workspace) throw new Error("The E2E workspace is unavailable.");
    const meetingIds = snapshot.workspace.meetings.map((meeting) => meeting.id);
    const consentGranted = snapshot.workspace.preferences.meetingRecordingConsentGranted === true;
    snapshot.workspace.preferences.meetingRecordingConsentGranted = false;
    await window.voxly.saveWorkspace(snapshot.workspace);
    return { meetingIds, consentGranted };
  });
  await meetingPromptPage.reload();
  await application.evaluate(() => globalThis.__voxlyE2E.showMockMeetingPrompt("e2e-meeting-consent"));
  await meetingPromptPage.locator(".meeting-prompt-card").waitFor({ state: "visible" });
  await installMeetingCaptureMocks(meetingPromptPage);
  await meetingPromptPage.evaluate(() => window.__resetMeetingCaptureCounts());
  await meetingPromptPage.evaluate(() => { window.__voxlyE2EScenario = "E2E_MEETING_SHORT"; });
  await meetingPromptPage.getByLabel("System audio").uncheck();
  const consentRecordButton = meetingPromptPage.getByRole("button", { name: "Record" });
  await consentRecordButton.click();
  const notchConsentDialog = meetingPromptPage.getByRole("dialog", { name: "Before recording" });
  await notchConsentDialog.waitFor({ state: "visible" });
  await meetingPromptPage.waitForFunction(() => {
    const dialog = document.querySelector(".meeting-consent-card");
    const rect = dialog?.getBoundingClientRect();
    return rect &&
      rect.left >= 0 &&
      rect.top >= 0 &&
      rect.right <= window.innerWidth + 1 &&
      rect.bottom <= window.innerHeight + 1;
  });
  const consentLayout = await meetingPromptPage.evaluate(() => {
    const dialog = document.querySelector(".meeting-consent-card");
    if (!dialog) return null;
    const cardRect = dialog.getBoundingClientRect();
    const rectOf = (element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    };
    const inside = (rect, bounds) =>
      rect.left >= bounds.left - 1 &&
      rect.top >= bounds.top - 1 &&
      rect.right <= bounds.right + 1 &&
      rect.bottom <= bounds.bottom + 1;
    const text = [...dialog.querySelectorAll(".meeting-prompt-brand, h2, p")];
    const buttons = [...dialog.querySelectorAll("button")];
    const textRects = text.map(rectOf);
    const buttonRects = buttons.map(rectOf);
    const viewport = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      dialogInside: inside(rectOf(dialog), viewport),
      textInside: textRects.every((rect) => inside(rect, cardRect) && inside(rect, viewport)),
      buttonsInside: buttonRects.every((rect) => inside(rect, cardRect) && inside(rect, viewport)),
      textAndButtonsDoNotOverlap: textRects.every((textRect) => buttonRects.every((buttonRect) =>
        textRect.right <= buttonRect.left ||
        buttonRect.right <= textRect.left ||
        textRect.bottom <= buttonRect.top ||
        buttonRect.bottom <= textRect.top,
      )),
      contentFits: dialog.scrollWidth <= dialog.clientWidth + 1 &&
        text.every((element) =>
          element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight <= element.clientHeight + 1,
        ),
      buttonNames: buttons.map((button) => button.innerText.trim()),
    };
  });
  assert.ok(consentLayout, "the consent card is rendered");
  assert.ok(consentLayout.height > 125, `consent phase expands the notch window: ${consentLayout.height}px`);
  assert.equal(consentLayout.dialogInside, true, "consent card stays inside the window bounds");
  assert.equal(consentLayout.textInside, true, "consent text stays fully inside the card and window");
  assert.equal(consentLayout.buttonsInside, true, "both consent buttons stay fully inside the card and window");
  assert.equal(consentLayout.textAndButtonsDoNotOverlap, true);
  assert.equal(consentLayout.contentFits, true, "consent copy is not clipped");
  assert.deepEqual(consentLayout.buttonNames, ["Not now", "I understand"]);
  const consentNativeBounds = await application.evaluate(() =>
    globalThis.__voxlyE2E.getMeetingPromptBounds(),
  );
  assert.ok(consentNativeBounds);
  assert.ok(Math.abs(consentNativeBounds.height - consentLayout.height) <= 2);

  await notchConsentDialog.getByRole("button", { name: "Not now" }).click();
  await notchConsentDialog.waitFor({ state: "hidden" });
  assert.deepEqual(
    await meetingPromptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 0 },
    "Not now does not start recording",
  );
  await meetingPromptPage.waitForFunction(
    (previousHeight) => window.innerHeight < previousHeight,
    consentLayout.height,
  );
  await consentRecordButton.click();
  await notchConsentDialog.waitFor({ state: "visible" });
  await notchConsentDialog.getByRole("button", { name: "I understand" }).click();
  await meetingPromptPage.getByTestId("meeting-recording-timer").waitFor({ state: "visible" });
  assert.deepEqual(
    await meetingPromptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 1 },
    "I understand is mouse-clickable and starts only the mocked microphone capture",
  );
  await meetingPromptPage.getByRole("button", { name: "Stop" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.some((meeting) =>
      !consentStateBeforeTest.meetingIds.includes(meeting.id) && meeting.summaryStatus !== "processing",
    ),
    "notch consent test recording finishes processing",
  );
  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()), 0);
  await page.evaluate(async ({ meetingIds, consentGranted }) => {
    const snapshot = await window.voxly.getSnapshot();
    if (!snapshot.workspace) throw new Error("The E2E workspace is unavailable.");
    snapshot.workspace.meetings = snapshot.workspace.meetings.filter((meeting) => meetingIds.includes(meeting.id));
    snapshot.workspace.preferences.meetingRecordingConsentGranted = consentGranted;
    await window.voxly.saveWorkspace(snapshot.workspace);
  }, consentStateBeforeTest);
  await waitForWorkspace(
    (snapshot) => {
      const currentIds = snapshot.workspace?.meetings.map((meeting) => meeting.id).sort() ?? [];
      const originalIds = [...consentStateBeforeTest.meetingIds].sort();
      return currentIds.length === originalIds.length &&
        currentIds.every((id, index) => id === originalIds[index]);
    },
    "notch consent test meeting is removed from the mocked workspace",
  );
  const consentHistoryIdentity = { provider: "local-preview", email: "voxly-e2e@example.test" };
  await page.evaluate((identity) => window.voxly.clearHistory("all", identity), consentHistoryIdentity);
  await waitForWorkspace((snapshot) => snapshot.history.length === 0, "consent test history is removed");
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  const consentDismissButton = meetingPromptPage.getByRole("button", { name: "Dismiss" }).first();
  if (await consentDismissButton.isVisible()) await consentDismissButton.click();
  console.log("PASS: notch consent card resizes to fit, shrinks after dismissal, and both actions are mouse-clickable");

  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()), 0);
  await meetingPromptPage.evaluate(() => window.__resetMeetingCaptureCounts());
  assert.deepEqual(
    await meetingPromptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 0 },
    "the busy-capture scenario starts with clean mock counters after the consent recording",
  );
  await application.evaluate(() => globalThis.__voxlyE2E.startShortcutSession());
  await shortcutPage.waitForFunction(() => document.querySelector(".shortcut-overlay")?.dataset.state === "listening");
  await new Promise((resolve) => setTimeout(resolve, 100));
  await application.evaluate(() => globalThis.__voxlyE2E.showMockMeetingPrompt("e2e-meeting-busy"));
  await meetingPromptPage.getByRole("button", { name: "Record" }).waitFor({ state: "visible" });
  await meetingPromptPage.getByRole("button", { name: "Record" }).evaluate((button) => button.click());
  await meetingPromptPage.locator('.meeting-prompt-feedback[role="alert"]')
    .getByText(/Recording is already in use/i).waitFor({ state: "visible" });
  assert.doesNotMatch(
    await meetingPromptPage.locator('[role="alert"]').innerText(),
    /Error invoking remote method/i,
  );
  assert.deepEqual(
    await meetingPromptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 0 },
    "a busy capture is reported before either mocked recording source opens",
  );
  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()), 1);
  await meetingPromptPage.getByRole("button", { name: "Dismiss meeting prompt" }).evaluate((button) => button.click());
  await application.evaluate(() => globalThis.__voxlyE2E.stopShortcutSession());
  const captureReleaseDeadline = Date.now() + 10_000;
  while (
    Date.now() < captureReleaseDeadline &&
    await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()) !== 0
  ) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()), 0);
  await shortcutPage.evaluate(() => window.voxly.hideShortcutOverlay());
  assert.equal(
    (await page.evaluate(() => window.voxly.getSnapshot())).history.length,
    0,
    "the busy meeting attempt does not save a shortcut result",
  );
  await page.evaluate(() => window.voxly.setShortcutPreferences(false, "hold", "ctrl-shift"));

  await application.evaluate(() => globalThis.__voxlyE2E.seedStaleAudioCapture());
  await application.evaluate(() => globalThis.__voxlyE2E.showMockMeetingPrompt("e2e-meeting-stale"));
  const recordButton = meetingPromptPage.getByRole("button", { name: "Record" });
  await recordButton.waitFor({ state: "visible" });
  await meetingPromptPage.getByLabel("System audio").check();
  await meetingPromptPage.evaluate(() => { window.__voxlyE2EScenario = "E2E_MEETING_AUTO_URDU"; });
  await recordButton.evaluate((button) => {
    button.click();
    button.click();
  });
  await meetingPromptPage.locator('[data-state="recording-meeting"]').waitFor({ state: "visible" });
  await meetingPromptPage.waitForFunction(
    () => window.innerWidth >= 180 && window.innerWidth <= 280,
    null,
    { timeout: 5_000 },
  ).catch(async (error) => {
    console.log("Recording notch width diagnostics:", await meetingPromptPage.evaluate(() => ({
      viewport: { width: window.innerWidth, height: window.innerHeight },
      card: document.querySelector(".meeting-prompt-card")?.getBoundingClientRect().toJSON(),
      surface: document.querySelector(".meeting-notch-surface")?.getBoundingClientRect().toJSON(),
      state: document.querySelector(".meeting-prompt-card")?.dataset.state,
    })));
    throw error;
  });
  const recordingNotchLayout = await meetingPromptPage.evaluate(() => {
    const card = document.querySelector(".meeting-prompt-card");
    const timer = document.querySelector("[data-testid='meeting-recording-timer']");
    const stop = card?.querySelector("button");
    if (!card || !timer || !stop) return null;
    const timerRect = timer.getBoundingClientRect();
    const stopRect = stop.getBoundingClientRect();
    return {
      width: window.innerWidth,
      cardFits: card.scrollWidth <= card.clientWidth,
      timer: { top: timerRect.top, bottom: timerRect.bottom, left: timerRect.left, right: timerRect.right },
      stop: { top: stopRect.top, bottom: stopRect.bottom, left: stopRect.left, right: stopRect.right },
    };
  });
  assert.ok(recordingNotchLayout);
  assert.ok(recordingNotchLayout.width >= 160 && recordingNotchLayout.width <= 240);
  assert.equal(recordingNotchLayout.cardFits, true);
  assert.ok(recordingNotchLayout.timer.left >= 0 && recordingNotchLayout.stop.right <= recordingNotchLayout.width + 1);
  assert.ok(
    recordingNotchLayout.timer.right <= recordingNotchLayout.stop.left ||
      recordingNotchLayout.stop.right <= recordingNotchLayout.timer.left,
    "recording timer and Stop control do not overlap",
  );
  assert.deepEqual(
    await meetingPromptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 1, microphoneCaptureCount: 1 },
    "two rapid Record clicks create only one system-audio and microphone capture",
  );
  assert.equal(
    await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()),
    1,
    "the stale session is removed and exactly one meeting capture remains active",
  );
  assert.equal(await meetingPromptPage.locator('[role="alert"]').count(), 0);
  assert.equal(await meetingPromptPage.locator('[data-testid="toast-viewport"]').count(), 0, "toasts do not appear in the meeting prompt window");
  await page.evaluate(() => { window.location.hash = "#/meetings"; });
  await page.getByRole("button", { name: "Start recording" }).first().click();
  const busyToast = page.locator('[data-testid="toast-item"][data-variant="error"]').filter({ hasText: "Recording is already in use." });
  await busyToast.waitFor({ state: "visible" });
  await busyToast.getByRole("button", { name: "Dismiss notification" }).click();
  await page.getByRole("button", { name: "More meeting actions" }).click();
  await page.getByRole("button", { name: "Remove meeting" }).click();
  const hashBeforeDetectedStop = await page.evaluate(() => window.location.hash);
  await meetingPromptPage.getByRole("button", { name: "Stop" }).evaluate((button) => button.click());
  await meetingPromptPage.getByText("Summary ready", { exact: true }).waitFor({ state: "visible" });
  assert.equal(
    await page.evaluate(() => window.location.hash),
    hashBeforeDetectedStop,
    "stopping an auto-detected recording does not navigate the main window",
  );
  await meetingPromptPage.getByRole("button", { name: "Open meeting" }).click();
  const detectedMeetingDetail = page.locator(".meeting-detail-page");
  await detectedMeetingDetail.locator("h1").getByText("SQLite Migration Plan Review", { exact: true }).waitFor({ state: "visible" });
  await detectedMeetingDetail.getByRole("tab", { name: "Transcript" }).click();
  await detectedMeetingDetail.getByText(/Aaj team ne SQLite migration ka plan discuss kiya/).waitFor({ state: "visible" });
  assert.equal(await detectedMeetingDetail.locator(".meeting-transcript-turn p").first().getAttribute("dir"), "auto");
  await detectedMeetingDetail.getByRole("tab", { name: "Summary" }).click();
  await detectedMeetingDetail.locator("h1").getByText("SQLite Migration Plan Review", { exact: true }).waitFor({ state: "visible" });
  await detectedMeetingDetail.getByRole("button", { name: "Share" }).waitFor({ state: "visible" });
  assert.equal(await detectedMeetingDetail.getByRole("button", { name: "Share" }).isEnabled(), true);
  assert.doesNotMatch(
    await detectedMeetingDetail.locator(".meeting-summary-card").innerText(),
    /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F]/u,
    "auto-detected meeting summary stays English while the transcript stays Roman Urdu",
  );
  const detectedMeetingHash = await page.evaluate(() => window.location.hash);
  assert.equal(await page.getByRole("button", { name: "Back" }).count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(
    await page.evaluate(() => window.location.hash),
    detectedMeetingHash,
    "Escape does not navigate away from a page",
  );
  await page.getByRole("button", { name: "Back" }).click();
  await page.waitForFunction(() => window.location.hash === "#/meetings");
  await page.getByRole("heading", { name: "Today" }).waitFor({ state: "visible" });
  const meetingsBeforeBackTest = await page.evaluate(() => window.voxly.getSnapshot())
    .then((snapshot) => snapshot.workspace.meetings);
  await page.evaluate(async () => {
    const snapshot = await window.voxly.getSnapshot();
    const base = snapshot.workspace.meetings[0];
    if (!base) throw new Error("The mocked meeting fixture is unavailable.");
    snapshot.workspace.meetings.push(...Array.from({ length: 12 }, (_, index) => ({
      ...base,
      id: `back-navigation-${index}`,
      title: `Back navigation fixture ${index}`,
      startsAt: new Date(Date.now() - index * 60_000).toISOString(),
      attendees: [...base.attendees],
      summary: "Mock summary for navigation testing.",
      transcript: "Mock transcript for navigation testing.",
      notes: "",
    })));
    await window.voxly.saveWorkspace(snapshot.workspace);
  });
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.length === meetingsBeforeBackTest.length + 12,
    "temporary meeting rows for scroll restoration",
  );
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("heading", { name: "Today" }).waitFor({ state: "visible" });
  const scrollRegion = page.locator(".page-scroll");
  await scrollRegion.evaluate((element) => { element.scrollTop = 260; });
  const backFixtureRow = page.locator(".meeting-list-row").filter({ hasText: "Back navigation fixture 4" });
  await backFixtureRow.scrollIntoViewIfNeeded();
  const meetingsScrollBeforeDetail = await scrollRegion.evaluate((element) => element.scrollTop);
  assert.ok(meetingsScrollBeforeDetail > 0, "the populated Meetings list is scrolled before opening a detail");
  await backFixtureRow.click();
  await page.getByRole("button", { name: "More meeting actions" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Back" }).click();
  await page.waitForFunction(() => window.location.hash === "#/meetings");
  await page.getByRole("heading", { name: "Today" }).waitFor({ state: "visible" });
  await page.waitForFunction(
    (expectedScrollTop) => document.querySelector(".page-scroll")?.scrollTop === expectedScrollTop,
    meetingsScrollBeforeDetail,
  );
  assert.equal(await scrollRegion.evaluate((element) => element.scrollTop), meetingsScrollBeforeDetail);
  assert.equal(await page.getByRole("tab", { name: /All meetings/ }).getAttribute("aria-selected"), "true");
  await page.evaluate(async (meetings) => {
    const snapshot = await window.voxly.getSnapshot();
    snapshot.workspace.meetings = meetings;
    await window.voxly.saveWorkspace(snapshot.workspace);
  }, meetingsBeforeBackTest);
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.length === meetingsBeforeBackTest.length,
    "temporary navigation meetings removed",
  );
  const notchOpenedMeetingRow = page.getByRole("button", { name: /SQLite Migration Plan Review/ });
  await notchOpenedMeetingRow.waitFor({ state: "visible" });
  await notchOpenedMeetingRow.click();
  await page.waitForFunction((hash) => window.location.hash === hash, detectedMeetingHash);
  await page.locator(".meeting-detail-page h1").getByText("SQLite Migration Plan Review", { exact: true })
    .waitFor({ state: "visible" });
  await page.keyboard.press("Alt+ArrowLeft");
  await page.waitForFunction(() => window.location.hash === "#/meetings");
  await page.getByRole("heading", { name: "Today" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: /SQLite Migration Plan Review/ }).click();
  await page.waitForFunction((hash) => window.location.hash === hash, detectedMeetingHash);
  await page.evaluate(() => window.dispatchEvent(new MouseEvent("auxclick", {
    button: 3,
    bubbles: true,
    cancelable: true,
  })));
  await page.waitForFunction(() => window.location.hash === "#/meetings");
  await page.getByRole("heading", { name: "Today" }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: /SQLite Migration Plan Review/ }).click();
  await page.waitForFunction((hash) => window.location.hash === hash, detectedMeetingHash);

  const hasAppMenu = await application.evaluate(({ Menu }) => Menu.getApplicationMenu() !== null);
  assert.equal(hasAppMenu, false, "application menu bar is absent in production mode");

  const cdp = await page.context().newCDPSession(page);
  try {
    const layoutRoutes = [
      "#/",
      "#/meetings",
      detectedMeetingHash,
      "#/conversations",
      "#/history",
      "#/tutorials",
      "#/tutorials/write-emails-by-voice",
      "#/personalization",
      "#/settings",
    ];
    for (const width of [1024, 1280, 1920]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 820,
        deviceScaleFactor: 1,
        mobile: false,
      });
      for (const route of layoutRoutes) {
        await page.evaluate((hash) => { window.location.hash = hash; }, route);
        await page.waitForFunction((expectedHash) => window.location.hash === expectedHash, route);
        await page.waitForTimeout(60);
        const metrics = await page.evaluate(() => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const sidebar = document.querySelector(".sidebar");
          const brand = document.querySelector(".brand-lockup");
          const profile = document.querySelector(".profile-menu");
          const pageScroll = document.querySelector(".page-scroll");
          const primaryButtons = [...document.querySelectorAll(".page-content .button-primary")];
          const intro = document.querySelector(".page-intro");
          const introCopy = intro?.querySelector("div");
          const introAction = intro?.querySelector(".button, .personalization-mark");
          const detailHeader = document.querySelector(".meeting-detail-header");
          const detailCopy = detailHeader?.children[0];
          const detailActions = detailHeader?.querySelector(".meeting-detail-actions");
          const detailTabs = document.querySelector(".meeting-detail-tabs");

          const rect = (el) => el ? el.getBoundingClientRect().toJSON() : null;
          const overlaps = (a, b) => Boolean(a && b && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1);
          const tutorialCardHeights = [...document.querySelectorAll(".tutorial-card")].map((card) =>
            card.getBoundingClientRect().height,
          );
          return {
            vw,
            vh,
            docOverflow: document.documentElement.scrollWidth > vw + 1,
            scrollAreaOverflow: pageScroll ? pageScroll.scrollWidth > pageScroll.clientWidth + 1 : false,
            sidebarRect: rect(sidebar),
            brandRect: rect(brand),
            profileRect: rect(profile),
            buttonsInViewport: primaryButtons.every((btn) => {
              const r = btn.getBoundingClientRect();
              return r.width === 0 || (r.left >= -1 && r.right <= vw + 1);
            }),
            pageHeaderOverlap: overlaps(rect(introCopy), rect(introAction)),
            detailHeaderOverlap: overlaps(rect(detailCopy), rect(detailActions)) || overlaps(rect(detailHeader), rect(detailTabs)),
            tutorialCardHeights,
          };
        });
        assert.equal(metrics.docOverflow, false, `${route} at ${width}px has no document horizontal overflow`);
        assert.equal(metrics.scrollAreaOverflow, false, `${route} at ${width}px has no scroll-area horizontal overflow`);
        if (route === "#/tutorials") {
          assert.equal(metrics.tutorialCardHeights.length, 5, `Guides at ${width}px renders 5 cards`);
          const minCardH = Math.min(...metrics.tutorialCardHeights);
          const maxCardH = Math.max(...metrics.tutorialCardHeights);
          assert.ok(maxCardH - minCardH <= 1, `Guides cards at ${width}px have equal height (${minCardH}..${maxCardH})`);
        }
        assert.ok(metrics.sidebarRect && metrics.sidebarRect.left >= 0 && metrics.sidebarRect.top >= 0 && metrics.sidebarRect.bottom <= metrics.vh + 1, `${route} at ${width}px sidebar is fixed and unclipped`);
        assert.ok(metrics.brandRect && metrics.brandRect.top >= 0, `${route} at ${width}px brand logo not clipped`);
        assert.ok(metrics.profileRect && metrics.profileRect.bottom <= metrics.vh + 1, `${route} at ${width}px account row not clipped`);
        assert.equal(metrics.buttonsInViewport, true, `${route} at ${width}px primary buttons inside viewport`);
        assert.equal(metrics.pageHeaderOverlap, false, `${route} at ${width}px page header has no overlapping elements`);
        assert.equal(metrics.detailHeaderOverlap, false, `${route} at ${width}px meeting details header/tabs do not overlap`);
      }

      // Verify Home (#/) and all Settings sub-tabs at width: no child overflow, >= 16px card inner padding, >= 16px vertical card/section gaps
      await page.evaluate(() => { window.location.hash = "#/"; });
      await page.waitForFunction(() => window.location.hash === "#/");
      await page.waitForTimeout(50);
      const homeSpacing = await page.evaluate(() => {
        const container = document.querySelector(".page-content");
        const containerRect = container.getBoundingClientRect();
        const welcome = document.querySelector(".welcome-strip");
        const statRow = document.querySelector(".dashboard-stat-row");
        const grid = document.querySelector(".dashboard-grid");
        const statCards = [...document.querySelectorAll(".stat-card")];
        const voiceConsole = document.querySelector(".voice-console.card");
        const overflowers = [...container.querySelectorAll("*")]
          .filter((el) => {
            const style = getComputedStyle(el);
            if (style.display === "none" || style.position === "fixed") return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.right > containerRect.right + 1;
          })
          .map((el) => el.className || el.tagName);
        const minCardPadding = [voiceConsole, ...statCards]
          .filter(Boolean)
          .every((card) => {
            const cs = getComputedStyle(card);
            return parseFloat(cs.paddingLeft) >= 15.5 && parseFloat(cs.paddingRight) >= 15.5;
          });
        return {
          overflowers,
          minCardPadding,
          welcomeToStatsGap: welcome && statRow ? statRow.getBoundingClientRect().top - welcome.getBoundingClientRect().bottom : 0,
          statsToGridGap: statRow && grid ? grid.getBoundingClientRect().top - statRow.getBoundingClientRect().bottom : 0,
          speedCardFits: statCards.at(-1) ? statCards.at(-1).getBoundingClientRect().right <= statRow.getBoundingClientRect().right + 1 : true,
        };
      });
      assert.deepEqual(homeSpacing.overflowers, [], `Home at ${width}px has no elements exceeding container right edge`);
      assert.equal(homeSpacing.minCardPadding, true, `Home at ${width}px cards have >= 16px inner padding`);
      assert.ok(homeSpacing.welcomeToStatsGap >= 15.5, `Home at ${width}px vertical gap >= 16px (${homeSpacing.welcomeToStatsGap})`);
      assert.ok(homeSpacing.statsToGridGap >= 15.5, `Home at ${width}px stats-to-grid gap >= 16px (${homeSpacing.statsToGridGap})`);
      assert.equal(homeSpacing.speedCardFits, true, `Home at ${width}px Speed stat card fits within stat row`);

      await page.evaluate(() => { window.location.hash = "#/settings"; });
      await page.getByRole("heading", { name: "Settings" }).waitFor({ state: "visible" });
      for (const tabLabel of ["General", "Permissions", "Meeting detection", "Account & plan"]) {
        await page.locator(".settings-nav").getByRole("button", { name: tabLabel }).click();
        await page.waitForTimeout(40);
        const tabLayout = await page.evaluate((label) => {
          const panel = document.querySelector(".settings-panel");
          const panelRect = panel.getBoundingClientRect();
          const pageScroll = document.querySelector(".page-scroll");
          const overflowers = [...panel.querySelectorAll("*")]
            .filter((el) => {
              const style = getComputedStyle(el);
              if (style.display === "none" || style.position === "fixed") return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.right > panelRect.right + 1;
            })
            .map((el) => el.className || el.tagName);
          const panelStyle = getComputedStyle(panel);
          const nestedCards = [...panel.querySelectorAll(".google-integration, .permission-setting, .meeting-detection-apps, .plan-status-row")];
          const nestedCardPaddingOk = nestedCards.every((el) => {
            const cs = getComputedStyle(el);
            return parseFloat(cs.paddingLeft) >= 15.5 && parseFloat(cs.paddingRight) >= 15.5;
          });
          let accountGapsOk = true;
          if (label === "Account & plan") {
            const profile = panel.querySelector(".profile-form");
            const google = panel.querySelector(".google-integration");
            const plan = panel.querySelector(".plan-status-row");
            const version = panel.querySelector(".app-version-row");
            accountGapsOk = Boolean(
              profile && google && plan && version &&
              google.getBoundingClientRect().top - profile.getBoundingClientRect().bottom >= 15.5 &&
              plan.getBoundingClientRect().top - google.getBoundingClientRect().bottom >= 15.5 &&
              version.getBoundingClientRect().top - plan.getBoundingClientRect().bottom >= 15.5
            );
          }
          return {
            scrollOverflow: pageScroll.scrollWidth > pageScroll.clientWidth + 1 || panel.scrollWidth > panel.clientWidth + 1,
            overflowers,
            panelPaddingOk: parseFloat(panelStyle.paddingLeft) >= 15.5 && parseFloat(panelStyle.paddingRight) >= 15.5,
            nestedCardPaddingOk,
            accountGapsOk,
          };
        }, tabLabel);
        assert.equal(tabLayout.scrollOverflow, false, `Settings (${tabLabel}) at ${width}px has no horizontal scrollbar`);
        assert.deepEqual(tabLayout.overflowers, [], `Settings (${tabLabel}) at ${width}px has no overflowing child elements`);
        assert.equal(tabLayout.panelPaddingOk, true, `Settings (${tabLabel}) at ${width}px panel has >= 16px inner padding`);
        assert.equal(tabLayout.nestedCardPaddingOk, true, `Settings (${tabLabel}) at ${width}px nested cards have >= 16px inner padding`);
        assert.equal(tabLayout.accountGapsOk, true, `Settings (${tabLabel}) at ${width}px cards/sections have >= 16px vertical gap`);
      }
    }
    const themeToggle = page.locator(".sidebar-theme-toggle");
    const originalDark = (await themeToggle.getAttribute("aria-checked")) === "true";
    for (const theme of ["light", "dark"]) {
      const desiredDark = theme === "dark";
      if (((await themeToggle.getAttribute("aria-checked")) === "true") !== desiredDark) {
        await themeToggle.click();
      }
      for (const width of [920, 1024, 1280, 1920]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 820,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await page.evaluate(() => { window.location.hash = "#/conversations"; });
        await page.waitForFunction(() => window.location.hash === "#/conversations");
        await page.waitForTimeout(60);
        const layout = await page.evaluate(() => {
          const back = document.querySelector(".conversations-page-heading .app-back-button");
          const intro = document.querySelector(".conversations-page-heading .page-intro");
          const title = intro?.querySelector("h1");
          const newButton = intro?.querySelector("button");
          const threadList = document.querySelector(".conversation-workspace");
          const scrollArea = document.querySelector(".page-scroll");
          const overlaps = (a, b) => Boolean(
            a && b && a.left < b.right - 1 && a.right > b.left + 1 &&
            a.top < b.bottom - 1 && a.bottom > b.top + 1,
          );
          const rect = (element) => element?.getBoundingClientRect() ?? null;
          const backRect = rect(back);
          const titleRect = rect(title);
          const buttonRect = rect(newButton);
          const threadRect = rect(threadList);
          return {
            theme: document.documentElement.getAttribute("data-theme"),
            documentOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            scrollOverflow: scrollArea.scrollWidth > scrollArea.clientWidth + 1,
            backCount: document.querySelectorAll(".conversations-page-heading .app-back-button").length,
            backWithinViewport: Boolean(backRect && backRect.left >= -1 && backRect.right <= window.innerWidth + 1),
            backTitleOverlap: overlaps(backRect, titleRect),
            backButtonOverlap: overlaps(backRect, buttonRect),
            backThreadOverlap: overlaps(backRect, threadRect),
          };
        });
        assert.equal(layout.theme, theme, `Conversations uses the ${theme} theme at ${width}px`);
        assert.equal(layout.documentOverflow, false, `Conversations at ${width}px has no document overflow`);
        assert.equal(layout.scrollOverflow, false, `Conversations at ${width}px has no page-scroll overflow`);
        assert.equal(layout.backCount, 1, `Conversations has one Back to Home button at ${width}px`);
        assert.equal(layout.backWithinViewport, true, `Back to Home stays inside the viewport at ${width}px`);
        assert.equal(layout.backTitleOverlap, false, `Back to Home does not overlap the title at ${width}px`);
        assert.equal(layout.backButtonOverlap, false, `Back to Home does not overlap New conversation at ${width}px`);
        assert.equal(layout.backThreadOverlap, false, `Back to Home does not overlap the thread list at ${width}px`);
      }
    }
    if (((await themeToggle.getAttribute("aria-checked")) === "true") !== originalDark) {
      await themeToggle.click();
    }
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 920,
      height: 820,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.evaluate(() => { window.location.hash = "#/"; });
    await page.waitForTimeout(60);
    const collapsed = await page.evaluate(() => ({
      sidebarWidth: document.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0,
      docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }));
    assert.ok(collapsed.sidebarWidth > 0 && collapsed.sidebarWidth <= 84, `sidebar collapses below 1000px (${collapsed.sidebarWidth}px)`);
    assert.equal(collapsed.docOverflow, false, "no horizontal overflow at 920px");
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
  await page.evaluate((hash) => { window.location.hash = hash; }, detectedMeetingHash);
  await page.getByRole("button", { name: "Back" }).waitFor({ state: "visible" });
  console.log("PASS: layout assertions at 920/1024/1280/1920 px and production menu bar removal");

  await page.getByRole("button", { name: "Back" }).click();
  const detectedMeetingRow = page.getByRole("button", { name: /SQLite Migration Plan Review/ });
  await detectedMeetingRow.waitFor({ state: "visible" });
  await detectedMeetingRow.getByText(/The team agreed to keep the additive migration/).waitFor({ state: "visible" });
  await detectedMeetingRow.click();
  await page.getByRole("button", { name: "More meeting actions" }).click();
  await page.getByRole("button", { name: "Remove meeting" }).click();
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.meetings.length === 0,
    "auto-detected meeting removed after the E2E summary check",
  );
  const cleanupIdentity = { provider: "local-preview", email: "voxly-e2e@example.test" };
  await page.evaluate((identity) => window.voxly.clearHistory("all", identity), cleanupIdentity);

  // Interactive Guides onboarding, "Try it" navigation without opening mic, contact auto-progress, reload persistence & per-account isolation
  const primaryGuidesProgress = await page.evaluate(() => window.voxly.getGuideProgress());
  assert.ok(primaryGuidesProgress.length > 0, "primary account accumulated auto-completed guide steps during workflow checks");

  await page.getByRole("button", { name: /^Sign out/ }).click();
  await page.getByLabel("Local preview only · Work email").fill("guides-e2e@example.test");
  await page.getByRole("button", { name: "Continue with local preview" }).click();
  await page.getByRole("heading", { name: /What should we call you/ }).waitFor({ state: "visible" });
  await page.getByLabel("Your name").fill("Guides Tester");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: /Open my workspace/ }).click();
  await page.getByText("Words written", { exact: true }).waitFor({ state: "visible" });

  // Spy on browser media capture APIs so "Try it" never requests the microphone
  await page.evaluate(() => {
    window.__voxlyMicCalls = 0;
    const bump = () => {
      window.__voxlyMicCalls += 1;
      throw new Error("Microphone must not open on Guide navigation.");
    };
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = bump;
      navigator.mediaDevices.getDisplayMedia = bump;
    }
  });

  await navigate("Guides", "Guides for the curious.");
  assert.equal(await page.getByTestId("guides-hero-progress").innerText(), "0 of 5 guides complete");

  const guidesOverviewMetrics = await page.evaluate(() => {
    const cards = [...document.querySelectorAll(".tutorial-card")];
    const arts = [...document.querySelectorAll(".tutorial-card-art")];
    const text = document.querySelector(".guides-page")?.innerText ?? "";
    return {
      cardCount: cards.length,
      cardHeights: cards.map((card) => card.getBoundingClientRect().height),
      artHeights: arts.map((art) => art.getBoundingClientRect().height),
      hasBannedTopic: /\b(hindi|workflows?|diagnostics?|sound volume)\b/i.test(text),
    };
  });
  assert.equal(guidesOverviewMetrics.cardCount, 5, "Guides shows 5 cards");
  assert.ok(
    Math.max(...guidesOverviewMetrics.cardHeights) - Math.min(...guidesOverviewMetrics.cardHeights) <= 1,
    "all 5 guide cards share equal height",
  );
  assert.ok(
    Math.max(...guidesOverviewMetrics.artHeights) - Math.min(...guidesOverviewMetrics.artHeights) <= 1,
    "all 5 guide card illustrations share equal height",
  );
  assert.equal(guidesOverviewMetrics.hasBannedTopic, false, "Guides copy omits Hindi, Workflows, Diagnostics, and sound volume");

  await page.getByRole("button", { name: "Try a voice capture" }).click();
  await page.waitForFunction(() => window.location.hash === "#/");
  await page.locator('[data-testid="toast-item"][data-variant="info"]').filter({ hasText: /Voice Studio is focused/ }).waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.__voxlyMicCalls), 0, "Try a voice capture never opens microphone");
  assert.equal(await page.getByRole("button", { name: "Start capture" }).isVisible(), true);

  await navigate("Guides", "Guides for the curious.");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForFunction(() => window.location.hash === "#/tutorials/first-voice-note");
  await page.getByRole("heading", { name: "Find your first voice note" }).waitFor({ state: "visible" });
  assert.equal(await page.locator(".guide-step-card").count(), 3);

  await page.getByRole("checkbox", {
    name: 'Mark "Use Ctrl + Alt + Space hold-to-talk dictation" complete',
  }).click();
  await page.locator(".guide-status-pill").getByText("1/3 steps").waitFor({ state: "visible" });

  await page.getByRole("button", { name: /Next: Write emails by voice/ }).click();
  await page.waitForFunction(() => window.location.hash === "#/tutorials/write-emails-by-voice");
  await page.locator('[data-testid="guide-step-saved-contacts"]').getByRole("button", { name: "Try it" }).click();
  await page.waitForFunction(() => window.location.hash === "#/personalization");
  await page.getByLabel("Display name").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.__voxlyMicCalls), 0, "Try it never opens microphone");

  await page.getByLabel("Display name").fill("Sara Khan");
  await page.getByLabel("Email address").fill("sara@example.test");
  await page.getByLabel("Spoken names and aliases").fill("Sara");
  await page.getByRole("button", { name: "Add contact" }).click();
  await page.locator('[data-testid="toast-item"][data-variant="success"]').filter({ hasText: /guide steps? completed/i }).waitFor({ state: "visible" });

  await navigate("Guides", "Guides for the curious.");
  await page.locator('.tutorial-card[data-guide-id="write-emails-by-voice"]').click();
  assert.equal(
    await page.getByRole("checkbox", { name: 'Mark "Match saved contacts locally" complete' }).getAttribute("aria-checked"),
    "true",
    "adding a contact auto-completes the write-emails contact step",
  );
  await page.getByRole("button", { name: /Previous: Find your first voice note/ }).click();
  await page.getByRole("checkbox", { name: 'Mark "Check automatic cursor insertion" complete' }).click();
  await page.getByRole("checkbox", { name: 'Mark "Copy results anytime from History" complete' }).click();
  await page.locator(".guide-status-pill").getByText("Completed").waitFor({ state: "visible" });

  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.getByTestId("guides-hero-progress").innerText(), "1 of 5 guides complete");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForFunction(
    () => window.location.hash === "#/tutorials/write-emails-by-voice",
    undefined,
  );

  // Cold restart Electron app to verify guide progress persists per account in SQLite
  await application.close();
  application = null;
  ({ instance: application, page } = await launchApp());
  await navigate("Guides", "Guides for the curious.");
  assert.equal(
    (await page.evaluate(() => window.voxly.getSnapshot())).workspace.preferences.shortcutAccelerator,
    "ctrl-alt-space",
    "the selected voice shortcut preset persists across a cold restart",
  );
  assert.equal(await page.locator(".sidebar-shortcut-hint kbd").innerText(), "Ctrl + Alt + Space");
  await page.locator('.tutorial-card[data-guide-id="first-voice-note"]').click();
  await page.getByRole("checkbox", {
    name: 'Mark "Use Ctrl + Alt + Space hold-to-talk dictation" complete',
  }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.getByTestId("guides-hero-progress").innerText(), "1 of 5 guides complete");
  assert.equal(
    await page.locator('.tutorial-card[data-guide-id="write-emails-by-voice"] .tutorial-step-count').innerText(),
    "1/4 steps",
  );

  await page.locator('.tutorial-card[data-guide-id="first-voice-note"]').click();
  await page.getByRole("button", { name: "Reset guide" }).click();
  await page.locator('[data-testid="toast-item"][data-variant="info"]').filter({ hasText: "Guide progress reset" }).waitFor({ state: "visible" });
  await page.locator(".guide-status-pill").getByText("0/3 steps").waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.getByTestId("guides-hero-progress").innerText(), "0 of 5 guides complete");

  // Switching back to the primary account preserves its own isolated guide progress
  await page.getByRole("button", { name: /^Sign out/ }).click();
  await page.getByLabel("Local preview only · Work email").fill("voxly-e2e@example.test");
  await page.getByRole("button", { name: "Continue with local preview" }).click();
  await page.getByText("Words written", { exact: true }).waitFor({ state: "visible" });
  const restoredPrimaryGuides = await page.evaluate(() => window.voxly.getGuideProgress());
  assert.equal(
    restoredPrimaryGuides.length,
    primaryGuidesProgress.length,
    "resetting second account does not affect first account guide progress",
  );
  console.log("PASS: Guides page (5 equal cards, Try it without mic, contact auto-progress, reset, reload persistence & per-account isolation)");

  assert.equal(
    await application.evaluate(() => globalThis.__voxlyE2E.getAudioCaptureCount()),
    0,
    "calendar reminder Record action is available when no meeting capture is active",
  );
  await page.evaluate(async () => {
    const snapshot = await window.voxly.getSnapshot();
    snapshot.workspace.preferences.notchEnabled = true;
    await window.voxly.saveWorkspace(snapshot.workspace);
  });
  await application.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((candidate) =>
      !candidate.webContents.getURL().includes("#/meeting-prompt") &&
      !candidate.webContents.getURL().includes("#/shortcut") &&
      !candidate.webContents.getURL().includes("#/widget") &&
      !candidate.webContents.getURL().includes("#/spotlight"),
    );
    main?.minimize();
  });
  const activeReminderTitle = await application.evaluate(() => {
    const startsAt = Date.now() + 5 * 60_000;
    const makeEvent = (id, title) => ({
      id,
      title,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(startsAt + 30 * 60_000).toISOString(),
      meetLink: null,
      htmlLink: null,
      attendees: [],
      attendeeCount: 0,
      status: "confirmed",
      isAllDay: false,
      selfResponseStatus: "accepted",
    });
    const events = [
      makeEvent("dismiss-event", "Dismiss reminder event"),
      makeEvent("snooze-event", "Snooze reminder event"),
      makeEvent("record-event", "Record reminder event"),
    ];
    return globalThis.__voxlyE2E.showMockCalendarReminders(events);
  });
  assert.equal(activeReminderTitle, "Dismiss reminder event", "the mocked reminder is active before asserting the notch UI");
  const reminderPromptPage = await waitForWindowByRoute("/meeting-prompt");
  monitorPage(reminderPromptPage);
  const firstReminderHeading = reminderPromptPage.getByRole("heading", { name: "Dismiss reminder event" });
  await firstReminderHeading.waitFor({ state: "visible" });
  await reminderPromptPage.getByRole("button", { name: "Record meeting" }).waitFor({ state: "visible" });
  const reminderCardState = await reminderPromptPage.evaluate(async () => ({
    text: document.querySelector(".calendar-reminder-content")?.textContent,
    buttons: [...document.querySelectorAll(".calendar-reminder-content button")].map((button) => ({
      text: button.innerText,
      display: getComputedStyle(button).display,
      visibility: getComputedStyle(button).visibility,
      rect: button.getBoundingClientRect().toJSON(),
    })),
    recordingStatus: document.querySelector(".calendar-reminder-content [role='status']")?.textContent,
    bodyText: document.body.innerText,
    currentPrompt: await window.voxly.getMeetingPrompt(),
  }));
  assert.ok(
    reminderCardState.buttons.some((button) => button.text.includes("Record meeting")),
    `reminder card should expose its Record button: ${JSON.stringify(reminderCardState)}`,
  );
  const reminderLayout = await reminderPromptPage.evaluate(() => {
    const card = document.querySelector(".meeting-prompt-card");
    const textBlocks = [...(card?.querySelectorAll(".calendar-reminder-copy h1, .calendar-reminder-cue") ?? [])];
    const buttons = [...(card?.querySelectorAll(".calendar-reminder-actions button") ?? [])];
    if (!card || textBlocks.length === 0 || buttons.length === 0) return null;
    const cardRect = card.getBoundingClientRect();
    const textRects = textBlocks.map((element) => element.getBoundingClientRect());
    const buttonRects = buttons.map((element) => element.getBoundingClientRect());
    return {
      inside: [...textRects, ...buttonRects].every((rect) =>
        rect.left >= cardRect.left && rect.right <= cardRect.right &&
        rect.top >= cardRect.top && rect.bottom <= cardRect.bottom,
      ),
      noOverlap: textRects.every((text) => buttonRects.every((button) =>
        text.right <= button.left || button.right <= text.left ||
        text.bottom <= button.top || button.bottom <= text.top,
      )),
    };
  });
  assert.ok(reminderLayout);
  assert.equal(reminderLayout.inside, true);
  assert.equal(reminderLayout.noOverlap, true, "reminder text and actions remain in separate rows");
  await reminderPromptPage.getByRole("button", { name: "Record meeting" }).waitFor({ state: "visible" });
  await reminderPromptPage.getByRole("button", { name: "Dismiss reminder" }).click();
  await reminderPromptPage.getByRole("heading", { name: "Snooze reminder event" }).waitFor({ state: "visible" });
  await reminderPromptPage.getByRole("button", { name: "Snooze 2 min" }).click();
  await reminderPromptPage.getByRole("heading", { name: "Record reminder event" }).waitFor({ state: "visible" });
  await installMeetingCaptureMocks(reminderPromptPage);
  await reminderPromptPage.evaluate(() => { window.__voxlyE2EScenario = "E2E_MEETING_AUTO_URDU"; });
  await reminderPromptPage.getByLabel("Desktop audio").uncheck({ force: true });
  await reminderPromptPage.getByRole("button", { name: "Record meeting" }).click();
  await reminderPromptPage.getByText("Recording in progress", { exact: true }).waitFor({ state: "visible" });
  assert.deepEqual(
    await reminderPromptPage.evaluate(() => window.__meetingCaptureCounts()),
    { displayCaptureCount: 0, microphoneCaptureCount: 1 },
    "calendar reminder starts capture only after the Record meeting click",
  );
  console.log("PASS: mocked calendar reminders support real mouse Dismiss, Snooze, and Record actions");

  console.log("PASS: mocked Groq shortcut pipeline inserts dictation, assistant, and email results exactly once; OFF setting preserves Copy");
  console.log("PASS: meeting notch widths, busy/stale capture recovery, and English summary with original Roman Urdu transcript");

  await page.evaluate(async () => {
    const snapshot = await window.voxly.getSnapshot();
    snapshot.workspace.conversations = [];
    await window.voxly.saveWorkspace(snapshot.workspace);
  });
  await waitForWorkspace(
    (snapshot) => snapshot.workspace?.conversations.length === 0,
    "temporary shortcut conversations cleaned up",
  );
  await application.close();
  application = null;
  const legacyShortcutDatabase = new DatabaseSync(databasePath);
  legacyShortcutDatabase.prepare(
    "UPDATE profile_and_settings SET shortcut_accelerator = ? WHERE id = 1",
  ).run("Control+Alt+F9");
  legacyShortcutDatabase.exec("PRAGMA user_version = 18");
  legacyShortcutDatabase.close();
  ({ instance: application, page } = await launchApp());
  const migratedShortcut = await page.evaluate(() => window.voxly.getSnapshot());
  assert.equal(
    migratedShortcut.workspace.preferences.shortcutAccelerator,
    "ctrl-shift",
    "a legacy free-text shortcut migrates to the default preset on startup",
  );
  assert.deepEqual(migratedShortcut.workspace.conversations, []);
  await application.close();
  application = null;
  const finalDatabase = inspectDatabase();
  assert.equal(finalDatabase.prepare("SELECT COUNT(*) AS count FROM history_entries").get().count, 0);
  assert.equal(finalDatabase.prepare("SELECT COUNT(*) AS count FROM meetings").get().count, 0);
  assert.equal(finalDatabase.prepare("SELECT COUNT(*) AS count FROM conversations").get().count, 0);
  assert.equal(finalDatabase.prepare("SELECT COUNT(*) AS count FROM mcp_servers").get().count, 0);
  finalDatabase.close();
  await access(databasePath);
  assert.equal(rendererErrors.length, 0, `renderer errors: ${rendererErrors.join("\n")}`);
  const fatalMainErrors = mainErrors.filter((message) =>
    /uncaught|unhandled|Could not initialize|SQLITE_ERROR|ERR_REQUIRE_ESM|specified module could not be found/i.test(message),
  );
  assert.equal(fatalMainErrors.length, 0, `main-process errors: ${fatalMainErrors.join("\n")}`);
  console.log("PASS: SQLite integrity, full CRUD cleanup, and zero renderer/main startup errors");
  if (mainErrors.length > 0) console.log("Main-process log events:", mainErrors.join("\n"));
  if (mainOutput.length > 0) console.log("Electron process output:", mainOutput.join(""));
  console.log("Electron E2E verification passed.");
}

try {
  await run();
} catch (error) {
  console.error("Electron E2E verification failed:", error);
  if (mainErrors.length > 0) console.error("Main-process console errors:", mainErrors.join("\n"));
  if (mainOutput.length > 0) console.error("Electron process output:", mainOutput.join(""));
  process.exitCode = 1;
} finally {
  if (application) await application.close().catch((error) => console.error("Electron cleanup failed:", error));
  await rm(testRoot, { recursive: true, force: true });
}
