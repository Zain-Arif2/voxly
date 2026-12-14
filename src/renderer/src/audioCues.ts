import type { AudioCueName, AudioCueSettings } from "../../shared/contracts";
import { createAudioCueScheduler } from "./audioCueScheduler";

const cueNotes: Record<AudioCueName, { frequencies: number[]; noteMs: number; gapMs: number }> = {
  "dictation-start": { frequencies: [740], noteMs: 90, gapMs: 0 },
  "dictation-stop": { frequencies: [587, 440], noteMs: 85, gapMs: 35 },
  "meeting-detected": { frequencies: [523, 659], noteMs: 100, gapMs: 40 },
  "meeting-end": { frequencies: [659, 494, 370], noteMs: 105, gapMs: 35 },
  error: { frequencies: [294, 220], noteMs: 105, gapMs: 35 },
  "result-card": { frequencies: [784], noteMs: 70, gapMs: 0 },
};

async function playWebAudioCue(cue: AudioCueName, volume: number): Promise<void> {
  const context = new AudioContext();
  try {
    await context.resume();
    const { frequencies, noteMs, gapMs } = cueNotes[cue];
    const startAt = context.currentTime + 0.015;
    frequencies.forEach((frequency, index) => {
      const start = startAt + ((noteMs + gapMs) * index) / 1000;
      const end = start + noteMs / 1000;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime((volume / 100) * 0.12, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(end + 0.01);
    });
    const durationMs = frequencies.length * noteMs + Math.max(0, frequencies.length - 1) * gapMs;
    await new Promise<void>((resolve) => window.setTimeout(resolve, durationMs + 30));
  } finally {
    await context.close();
  }
}

const scheduleAudioCue = createAudioCueScheduler(
  () => window.voxly.reserveAudioCue(),
  (reservationId) => window.voxly.releaseAudioCue(reservationId),
  playWebAudioCue,
);

export function playAudioCue(cue: AudioCueName, settings: AudioCueSettings): Promise<boolean> {
  return scheduleAudioCue(cue, settings);
}
