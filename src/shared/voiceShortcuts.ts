export const VOICE_SHORTCUT_PRESETS = [
  { id: "ctrl-shift", accelerator: "Control+Shift", label: "Ctrl + Shift" },
  { id: "ctrl-alt", accelerator: "Control+Alt", label: "Ctrl + Alt" },
  { id: "ctrl-shift-space", accelerator: "Control+Shift+Space", label: "Ctrl + Shift + Space" },
  { id: "ctrl-alt-space", accelerator: "Control+Alt+Space", label: "Ctrl + Alt + Space" },
] as const;

export type VoiceShortcutPresetId = (typeof VOICE_SHORTCUT_PRESETS)[number]["id"];

export const DEFAULT_VOICE_SHORTCUT_PRESET: VoiceShortcutPresetId = "ctrl-shift";

export function isVoiceShortcutPresetId(value: unknown): value is VoiceShortcutPresetId {
  return typeof value === "string" &&
    VOICE_SHORTCUT_PRESETS.some((preset) => preset.id === value);
}

export function assertVoiceShortcutPresetId(value: unknown): VoiceShortcutPresetId {
  if (!isVoiceShortcutPresetId(value)) {
    throw new Error("Choose one of the supported voice shortcut presets.");
  }
  return value;
}

export function normalizeVoiceShortcutPreset(value: unknown): VoiceShortcutPresetId {
  if (isVoiceShortcutPresetId(value)) return value;
  if (typeof value !== "string") return DEFAULT_VOICE_SHORTCUT_PRESET;

  const normalized = value.trim().toLowerCase().replace(/\s+/g, "");
  const legacyPreset = VOICE_SHORTCUT_PRESETS.find((preset) =>
    preset.accelerator.toLowerCase() === normalized ||
    preset.accelerator.toLowerCase().replace("control", "ctrl") === normalized,
  );
  return legacyPreset?.id ?? DEFAULT_VOICE_SHORTCUT_PRESET;
}

export function getVoiceShortcutPreset(value: unknown) {
  const id = normalizeVoiceShortcutPreset(value);
  return VOICE_SHORTCUT_PRESETS.find((preset) => preset.id === id)!;
}

export function getVoiceShortcutPresetById(value: unknown) {
  if (!isVoiceShortcutPresetId(value)) {
    throw new Error("Choose one of the supported voice shortcut presets.");
  }
  return VOICE_SHORTCUT_PRESETS.find((preset) => preset.id === value)!;
}
