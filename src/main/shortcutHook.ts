import { getVoiceShortcutPresetById } from "../shared/voiceShortcuts.ts";

type ShortcutHook = {
  configure(
    enabled: boolean,
    mode: "hold" | "toggle",
    accelerator: string,
    rewriteAccelerator: string,
  ): Promise<void>;
};

export function configureVoiceShortcutHook(
  hook: ShortcutHook,
  enabled: boolean,
  mode: "hold" | "toggle",
  presetId: unknown,
  rewriteAccelerator = "",
): Promise<void> {
  const preset = getVoiceShortcutPresetById(presetId);
  return hook.configure(enabled, mode, preset.accelerator, rewriteAccelerator);
}