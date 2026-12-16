import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { addTrayIconRepresentations, resolveAppIconPath } from "../src/main/appIcon.ts";
import { configureVoiceShortcutHook } from "../src/main/shortcutHook.ts";
import {
  assertVoiceShortcutPresetId,
  DEFAULT_VOICE_SHORTCUT_PRESET,
  getVoiceShortcutPreset,
  isVoiceShortcutPresetId,
  normalizeVoiceShortcutPreset,
  VOICE_SHORTCUT_PRESETS,
} from "../src/shared/voiceShortcuts.ts";
import { updateNavigationHistory } from "../src/shared/navigationHistory.ts";

test("voice shortcuts accept only preset IDs and migrate supported legacy accelerators", () => {
  assert.deepEqual(
    VOICE_SHORTCUT_PRESETS.map(({ id }) => id),
    ["ctrl-shift", "ctrl-alt", "ctrl-shift-space", "ctrl-alt-space"],
  );
  for (const preset of VOICE_SHORTCUT_PRESETS) {
    assert.equal(isVoiceShortcutPresetId(preset.id), true);
    assert.equal(assertVoiceShortcutPresetId(preset.id), preset.id);
    assert.equal(normalizeVoiceShortcutPreset(preset.accelerator), preset.id);
  }
  for (const invalid of ["", "Control+Shift", "Control+Alt+F9", "Ctrl+C", null, undefined]) {
    assert.equal(isVoiceShortcutPresetId(invalid), false);
    assert.throws(() => assertVoiceShortcutPresetId(invalid));
    assert.equal(normalizeVoiceShortcutPreset(invalid), DEFAULT_VOICE_SHORTCUT_PRESET);
  }
  assert.equal(normalizeVoiceShortcutPreset("Control+Alt+Space"), "ctrl-alt-space");
  assert.equal(getVoiceShortcutPreset("ctrl-alt").label, "Ctrl + Alt");
});

test("main shortcut configuration validates IDs and reconfigures the hook for each preset", async () => {
  const calls = [];
  const hook = {
    async configure(...args) {
      calls.push(args);
    },
  };
  for (const preset of VOICE_SHORTCUT_PRESETS) {
    await configureVoiceShortcutHook(hook, true, "hold", preset.id);
  }
  assert.deepEqual(calls.map(([, , accelerator]) => accelerator),
    VOICE_SHORTCUT_PRESETS.map(({ accelerator }) => accelerator));
  assert.ok(calls.every(([enabled, mode]) => enabled === true && mode === "hold"));
  assert.throws(() => configureVoiceShortcutHook(hook, true, "hold", "Control+Alt+F9"));
  assert.equal(calls.length, VOICE_SHORTCUT_PRESETS.length);
});

test("navigation history preserves pushed origins and resolves POP and REPLACE", () => {
  const home = { key: "home", pathname: "/", search: "" };
  const meetings = { key: "meetings", pathname: "/meetings", search: "?group=upcoming" };
  const detail = { key: "detail", pathname: "/meetings/42", search: "" };
  let history = updateNavigationHistory([], "POP", home);
  history = updateNavigationHistory(history, "PUSH", meetings);
  history = updateNavigationHistory(history, "PUSH", detail);
  assert.deepEqual(updateNavigationHistory(history, "POP", meetings), [home, meetings]);
  assert.deepEqual(updateNavigationHistory(history, "REPLACE", {
    key: "home-replaced",
    pathname: "/",
    search: "",
  }), [home, meetings, { key: "home-replaced", pathname: "/", search: "" }]);
  assert.deepEqual(updateNavigationHistory([], "POP", detail), [detail]);
});

test("icon paths resolve from dev and packaged app roots and tray representations are non-empty", () => {
  const devRoot = resolve("C:/voxly");
  const packagedRoot = resolve("C:/Program Files/Voxly/resources/app.asar");
  assert.equal(resolveAppIconPath(devRoot), resolve(devRoot, "build", "icon.ico"));
  assert.equal(resolveAppIconPath(packagedRoot), resolve(packagedRoot, "build", "icon.ico"));

  const sizes = [];
  const source = { resize: ({ width, height }) => ({ toPNG: () => Buffer.from(`${width}x${height}`) }) };
  const target = {
    addRepresentation: (representation) => sizes.push(representation),
    isEmpty: () => sizes.length === 0,
  };
  addTrayIconRepresentations(source, target);
  assert.deepEqual(sizes.map(({ width, height }) => [width, height]), [
    [16, 16], [20, 20], [24, 24], [32, 32],
  ]);
  assert.ok(sizes.every(({ buffer }) => buffer.length > 0));
});