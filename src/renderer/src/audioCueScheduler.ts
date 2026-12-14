import type { AudioCueName, AudioCueSettings } from "../../shared/contracts";

export const DEFAULT_AUDIO_CUE_VOLUME = 35;

export type AudioCueOutput = (cue: AudioCueName, volume: number) => Promise<void>;

export function isAudioCueEnabled(cue: AudioCueName, settings: AudioCueSettings): boolean {
  if (!settings.soundEnabled) return false;
  if (cue.startsWith("dictation-")) return settings.dictationCuesEnabled;
  if (cue.startsWith("meeting-")) return settings.meetingCuesEnabled;
  return settings.popupSoundsEnabled;
}

export function createAudioCueScheduler(
  reserve: () => Promise<string | null>,
  release: (reservationId: string) => Promise<void>,
  output: AudioCueOutput,
): (cue: AudioCueName, settings: AudioCueSettings) => Promise<boolean> {
  return async (cue, settings) => {
    if (!isAudioCueEnabled(cue, settings)) return false;
    const reservationId = await reserve();
    if (!reservationId) return false;
    try {
      await output(cue, DEFAULT_AUDIO_CUE_VOLUME);
      return true;
    } finally {
      await release(reservationId);
    }
  };
}
