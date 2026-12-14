import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MeetingProcessingResponse,
  VoiceProcessingMode,
  VoiceResult,
} from "../../../shared/contracts";
import { getAudioCaptureErrorMessage, getFriendlyAudioError } from "../../../shared/audioCapture";
import {
  DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED,
  DEFAULT_WEB_SPEECH_PREVIEW_ENABLED,
  getWebSpeechRestartDelay,
  isWebSpeechPreviewAllowed,
} from "../../../shared/speechPreviewPolicy";

interface RecognitionResultEvent extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface RecognitionErrorEvent extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionInstance;
}

type SpeechWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

interface VoiceCaptureOptions {
  onTranscript: (text: string, isFinal: boolean) => void;
  onAudioLevel?: (level: number) => void;
  webSpeechPreviewEnabled?: boolean;
  webSpeechPreviewConsentGranted?: boolean;
}

const SEGMENT_DURATION_MS = 60_000;
const MAX_SEGMENT_BYTES = 24_000_000;

export function useVoiceCapture({
  onTranscript,
  onAudioLevel,
  webSpeechPreviewEnabled = DEFAULT_WEB_SPEECH_PREVIEW_ENABLED,
  webSpeechPreviewConsentGranted = DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED,
}: VoiceCaptureOptions) {
  const [isCapturing, setIsCapturing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [chunkCount, setChunkCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const additionalStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const levelContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const levelFrameRef = useRef<number | null>(null);
  const segmentRmsSumRef = useRef(0);
  const segmentSampleCountRef = useRef(0);
  const segmentPeakRef = useRef(0);
  const audioLevelCallbackRef = useRef(onAudioLevel);
  const transcriptCallbackRef = useRef(onTranscript);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const recognitionRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recognitionRestartCountRef = useRef(0);
  const recognitionAllowedRef = useRef(false);
  const recognitionRecordingRef = useRef(false);
  const recognitionPausedRef = useRef(false);
  const segmentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const sessionIdRef = useRef<string | null>(null);
  const startedAtRef = useRef(0);
  const segmentStartedAtRef = useRef(0);
  const segmentElapsedRef = useRef(0);
  const uploadErrorRef = useRef<string | null>(null);
  const startingRef = useRef(false);
  const cancelledRef = useRef(false);
  const finishingRef = useRef(false);
  const captureActivityReportedRef = useRef(false);

  useEffect(() => {
    audioLevelCallbackRef.current = onAudioLevel;
  }, [onAudioLevel]);

  useEffect(() => {
    transcriptCallbackRef.current = onTranscript;
  }, [onTranscript]);

  const stopLevelMeter = useCallback(() => {
    if (levelFrameRef.current !== null) cancelAnimationFrame(levelFrameRef.current);
    levelFrameRef.current = null;
    analyserRef.current = null;
    if (levelContextRef.current) void levelContextRef.current.close();
    levelContextRef.current = null;
    audioLevelCallbackRef.current?.(0);
  }, []);

  const startLevelMeter = useCallback(async (stream: MediaStream) => {
    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      levelContextRef.current = context;
      analyserRef.current = analyser;
      await context.resume();
      const samples = new Uint8Array(analyser.fftSize);
      const sampleLevel = () => {
        if (analyserRef.current !== analyser) return;
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) {
          const amplitude = (sample - 128) / 128;
          energy += amplitude * amplitude;
          segmentPeakRef.current = Math.max(segmentPeakRef.current, Math.abs(amplitude));
        }
        const rms = Math.sqrt(energy / samples.length);
        segmentRmsSumRef.current += rms * rms;
        segmentSampleCountRef.current += 1;
        audioLevelCallbackRef.current?.(Math.min(1, rms * 4));
        levelFrameRef.current = requestAnimationFrame(sampleLevel);
      };
      sampleLevel();
    } catch (error) {
      console.error("Could not start the notch microphone level meter.", error);
      stopLevelMeter();
    }
  }, [stopLevelMeter]);

  const clearSegmentTimer = useCallback(() => {
    if (segmentTimerRef.current) clearTimeout(segmentTimerRef.current);
    segmentTimerRef.current = null;
  }, []);

  const stopSpeechRecognition = useCallback(() => {
    if (recognitionRestartTimerRef.current) clearTimeout(recognitionRestartTimerRef.current);
    recognitionRestartTimerRef.current = null;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    try {
      recognition.abort();
    } catch (cause) {
      console.error("Could not stop live speech recognition.", cause);
    }
  }, []);

  const startSpeechRecognition = useCallback(() => {
    if (
      !recognitionAllowedRef.current ||
      !recognitionRecordingRef.current ||
      recognitionPausedRef.current
    ) return;
    const speechWindow = window as SpeechWindow;
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) return;

    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "en-US";
    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const text = result[0]?.transcript?.trim();
        if (text) transcriptCallbackRef.current(text, result.isFinal);
      }
    };
    recognition.onerror = (event) => {
      const permissionDenied = event.error === "not-allowed" || event.error === "service-not-allowed";
      if (permissionDenied) {
        recognitionAllowedRef.current = false;
        if (recognitionRestartTimerRef.current) clearTimeout(recognitionRestartTimerRef.current);
        recognitionRestartTimerRef.current = null;
        setWarning("Live preview was denied by Chromium. Recording continues; final transcription uses Groq.");
        return;
      }
      setWarning(`Live preview was interrupted (${event.error}). Recording continues; final transcription uses Groq.`);
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      if (
        !recognitionAllowedRef.current ||
        !recognitionRecordingRef.current ||
        recognitionPausedRef.current
      ) return;
      const nextRestartCount = recognitionRestartCountRef.current + 1;
      const delay = getWebSpeechRestartDelay(nextRestartCount);
      if (delay === null) {
        recognitionAllowedRef.current = false;
        setWarning("Live preview stopped after repeated interruptions. Recording continues; final transcription uses Groq.");
        return;
      }
      recognitionRestartCountRef.current = nextRestartCount;
      recognitionRestartTimerRef.current = setTimeout(() => {
        recognitionRestartTimerRef.current = null;
        startSpeechRecognition();
      }, delay);
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (cause) {
      recognitionRef.current = null;
      setWarning("Live preview could not start in this Electron runtime. Recording continues; final transcription uses Groq.");
    }
  }, []);

  const speechPreviewAllowed = isWebSpeechPreviewAllowed(
    webSpeechPreviewEnabled,
    webSpeechPreviewConsentGranted,
  );
  useEffect(() => {
    if (!recognitionRecordingRef.current) return;
    recognitionAllowedRef.current = speechPreviewAllowed;
    if (!speechPreviewAllowed) {
      stopSpeechRecognition();
      return;
    }
    if (
      !recognitionPausedRef.current &&
      !recognitionRef.current &&
      !recognitionRestartTimerRef.current
    ) {
      startSpeechRecognition();
    }
  }, [speechPreviewAllowed, startSpeechRecognition, stopSpeechRecognition]);

  const stopDevices = useCallback(async (releaseCapture = true) => {
    clearSegmentTimer();
    stopLevelMeter();
    recognitionRecordingRef.current = false;
    recognitionPausedRef.current = false;
    recognitionAllowedRef.current = false;
    stopSpeechRecognition();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    recordingStreamRef.current = null;
    additionalStreamRef.current?.getTracks().forEach((track) => track.stop());
    additionalStreamRef.current = null;
    if (audioContextRef.current) void audioContextRef.current.close();
    audioContextRef.current = null;
    setIsPaused(false);
    setIsCapturing(false);
    if (captureActivityReportedRef.current && sessionIdRef.current) {
      captureActivityReportedRef.current = false;
      if (releaseCapture) {
        await window.voxly.setAudioCaptureActive(sessionIdRef.current, false);
      }
    }
  }, [clearSegmentTimer, stopLevelMeter, stopSpeechRecognition]);

  const queueSegment = useCallback((
    blob: Blob,
    sessionId: string,
    recorderMimeType: string,
    signal: { durationMs: number; rms: number; peak: number },
  ) => {
    if (blob.size === 0) return;
    if (blob.size >= MAX_SEGMENT_BYTES) {
      const message = "An audio segment exceeded the upload limit. Record a shorter session and try again.";
      uploadErrorRef.current = message;
      setError(message);
      return;
    }
    const mimeType = blob.type || recorderMimeType;
    if (!mimeType.startsWith("audio/")) {
      const message = "The microphone recorder returned an unsupported audio format. Restart Voxly and try again.";
      uploadErrorRef.current = message;
      setError(message);
      return;
    }
    setChunkCount((count) => count + 1);
    const upload = async () => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await window.voxly.appendAudioSegment(sessionId, {
        bytes,
        mimeType,
        ...signal,
      });
    };
    uploadQueueRef.current = uploadQueueRef.current.then(upload).catch((cause: unknown) => {
      console.error("Could not upload an audio segment.", cause);
      const message = cause instanceof Error ? cause.message : "Could not upload an audio segment.";
      uploadErrorRef.current = message;
      setError(message);
    });
  }, []);

  const startRecorder = useCallback((sessionId: string) => {
    const stream = recordingStreamRef.current;
    if (!stream || finishingRef.current || cancelledRef.current) return;
    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg"]
      .find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);
    recorderRef.current = recorder;
    recorder.ondataavailable = (event) => {
      queueSegment(event.data, sessionId, recorder.mimeType, {
        durationMs: Math.max(
          0,
          segmentElapsedRef.current + Date.now() - segmentStartedAtRef.current,
        ),
        rms: segmentSampleCountRef.current > 0
          ? Math.sqrt(segmentRmsSumRef.current / segmentSampleCountRef.current)
          : 0,
        peak: segmentPeakRef.current,
      });
    };
    recorder.onerror = (event) => {
      console.error("Audio recorder failed.", event);
      setError("Audio capture stopped unexpectedly. Check your microphone and try again.");
      void window.voxly.cancelAudioSession(sessionId).catch((cause: unknown) => {
        console.error("Could not cancel the failed audio session.", cause);
      });
      void stopDevices().catch((cause: unknown) => {
        console.error("Could not clear audio capture status after a recorder failure.", cause);
      });
    };
    recorder.onstop = () => {
      if (!finishingRef.current && !cancelledRef.current) {
        startRecorder(sessionId);
      }
    };
    recorder.start();
    segmentElapsedRef.current = 0;
    segmentRmsSumRef.current = 0;
    segmentSampleCountRef.current = 0;
    segmentPeakRef.current = 0;
    segmentStartedAtRef.current = Date.now();
    clearSegmentTimer();
    segmentTimerRef.current = setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, SEGMENT_DURATION_MS);
  }, [clearSegmentTimer, queueSegment, stopDevices]);

  const pause = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder?.state !== "recording") return;
    segmentElapsedRef.current += Date.now() - segmentStartedAtRef.current;
    clearSegmentTimer();
    audioLevelCallbackRef.current?.(0);
    recorder.pause();
    recognitionPausedRef.current = true;
    stopSpeechRecognition();
    setIsPaused(true);
  }, [clearSegmentTimer, stopSpeechRecognition]);

  const resume = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder?.state !== "paused") return;
    recorder.resume();
    recognitionPausedRef.current = false;
    startSpeechRecognition();
    segmentStartedAtRef.current = Date.now();
    const remaining = Math.max(0, SEGMENT_DURATION_MS - segmentElapsedRef.current);
    segmentTimerRef.current = setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, remaining);
    setIsPaused(false);
  }, [startSpeechRecognition]);

  const start = useCallback(async (
    requestedSessionId?: string,
    additionalAudioStream?: MediaStream,
    meetingSession = false,
  ) => {
    setError(null);
    setWarning(null);
    setChunkCount(0);
    setIsPaused(false);
    if (startingRef.current || streamRef.current) return false;
    recognitionRestartCountRef.current = 0;
    recognitionPausedRef.current = false;
    recognitionRecordingRef.current = false;
    recognitionAllowedRef.current = isWebSpeechPreviewAllowed(
      webSpeechPreviewEnabled,
      webSpeechPreviewConsentGranted,
    );
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Audio capture is not available in this environment.");
      return false;
    }

    startingRef.current = true;
    cancelledRef.current = false;
    finishingRef.current = false;
    setIsStarting(true);
    const sessionId = requestedSessionId ?? `voice-${crypto.randomUUID()}`;
    sessionIdRef.current = sessionId;
    try {
      // Register capture and its audio session together before opening the microphone.
      const beginResult = await window.voxly.beginAudioSession(sessionId, meetingSession);
      if (!beginResult.ok) {
        setError(getAudioCaptureErrorMessage(beginResult.code));
        if (sessionIdRef.current === sessionId) sessionIdRef.current = null;
        return false;
      }
      captureActivityReportedRef.current = true;
      if (cancelledRef.current) {
        captureActivityReportedRef.current = false;
        await window.voxly.cancelAudioSession(sessionId);
        return false;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelledRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        captureActivityReportedRef.current = false;
        await window.voxly.cancelAudioSession(sessionId);
        return false;
      }
      await startLevelMeter(stream);
      uploadQueueRef.current = Promise.resolve();
      uploadErrorRef.current = null;
      streamRef.current = stream;
      additionalStreamRef.current = additionalAudioStream ?? null;
      if (additionalAudioStream) {
        const audioContext = new AudioContext();
        const destination = audioContext.createMediaStreamDestination();
        audioContext.createMediaStreamSource(stream).connect(destination);
        audioContext.createMediaStreamSource(additionalAudioStream).connect(destination);
        audioContextRef.current = audioContext;
        recordingStreamRef.current = destination.stream;
      } else {
        recordingStreamRef.current = stream;
      }
      startedAtRef.current = Date.now();
      startRecorder(sessionId);
      recognitionRecordingRef.current = true;
      if (recognitionAllowedRef.current) {
        const speechWindow = window as SpeechWindow;
        if (speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition) {
          startSpeechRecognition();
        } else {
          recognitionAllowedRef.current = false;
          setWarning("Live preview is unavailable in this Electron runtime. Recording continues; final transcription uses Groq.");
        }
      } else if (webSpeechPreviewEnabled) {
        setWarning("Live preview needs approval in Settings. Recording continues; final transcription uses Groq.");
      }

      setIsCapturing(true);
      return true;
    } catch (cause) {
      console.error("Could not start microphone capture.", cause);
      setError(cause instanceof Error && cause.name === "NotAllowedError"
        ? "Microphone access was denied. Allow microphone access in system settings and retry."
        : getFriendlyAudioError(cause));
      await stopDevices().catch((stopError: unknown) => {
        console.error("Could not stop audio devices after capture startup failed.", stopError);
      });
      await window.voxly.cancelAudioSession(sessionId).catch(() => {
        console.error("Could not cancel the audio session after startup failed.");
      });
      if (sessionIdRef.current === sessionId) sessionIdRef.current = null;
      return false;
    } finally {
      startingRef.current = false;
      setIsStarting(false);
    }
  }, [
    startLevelMeter,
    startRecorder,
    startSpeechRecognition,
    stopDevices,
    webSpeechPreviewConsentGranted,
    webSpeechPreviewEnabled,
  ]);

  const finalizeRecording = useCallback(async (): Promise<{ sessionId: string; durationSeconds: number }> => {
    const sessionId = sessionIdRef.current;
    if (!sessionId) throw new Error("There is no active audio session.");
    const durationSeconds = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
    finishingRef.current = true;
    recognitionRecordingRef.current = false;
    recognitionAllowedRef.current = false;
    stopSpeechRecognition();
    clearSegmentTimer();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      await new Promise<void>((resolve) => {
        recorder.addEventListener("stop", () => resolve(), { once: true });
        recorder.stop();
      });
    }
    recorderRef.current = null;
    await stopDevices(false);
    setIsProcessing(true);
    await uploadQueueRef.current;
    if (uploadErrorRef.current) {
      await window.voxly.cancelAudioSession(sessionId);
      sessionIdRef.current = null;
      setIsProcessing(false);
      throw new Error(uploadErrorRef.current);
    }
    return { sessionId, durationSeconds };
  }, [clearSegmentTimer, stopDevices, stopSpeechRecognition]);

  const finish = useCallback(async (mode: VoiceProcessingMode): Promise<VoiceResult> => {
    const { sessionId } = await finalizeRecording();
    try {
      const result = await window.voxly.processVoiceSession(sessionId, mode);
      sessionIdRef.current = null;
      return result;
    } finally {
      setIsProcessing(false);
      finishingRef.current = false;
    }
  }, [finalizeRecording]);

  const finishMeeting = useCallback(async (
    meeting: { id: string; title: string; includeDesktopAudio?: boolean },
    onStopped?: (sessionId: string, durationSeconds: number) => Promise<void>,
  ): Promise<MeetingProcessingResponse> => {
    let sessionId: string | null = null;
    try {
      const finalized = await finalizeRecording();
      sessionId = finalized.sessionId;
      await onStopped?.(finalized.sessionId, finalized.durationSeconds);
      const result = await window.voxly.processMeetingSession(finalized.sessionId, {
        ...meeting,
        durationSeconds: finalized.durationSeconds,
      });
      sessionIdRef.current = null;
      return result;
    } catch (cause) {
      if (sessionId) {
        await window.voxly.cancelAudioSession(sessionId).catch(() => {
          console.warn("Could not release a stopped meeting capture.");
        });
      }
      sessionIdRef.current = null;
      setError(getFriendlyAudioError(cause));
      return { ok: false, code: "processing_failed" };
    } finally {
      setIsProcessing(false);
      finishingRef.current = false;
    }
  }, [finalizeRecording]);

  const stop = useCallback(() => {
    cancelledRef.current = true;
    finishingRef.current = true;
    const sessionId = sessionIdRef.current;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    recognitionRecordingRef.current = false;
    recognitionAllowedRef.current = false;
    stopSpeechRecognition();
    if (recorder && recorder.state !== "inactive") {
      recorder.ondataavailable = null;
      recorder.stop();
    }
    void stopDevices().catch((cause: unknown) => {
      console.error("Could not clear audio capture status after stopping.", cause);
    });
    sessionIdRef.current = null;
    if (sessionId) {
      void window.voxly.cancelAudioSession(sessionId).catch((cause: unknown) => {
        console.error("Could not cancel the audio session.", cause);
      });
    }
  }, [stopDevices, stopSpeechRecognition]);

  useEffect(() => () => {
    cancelledRef.current = true;
    clearSegmentTimer();
    recognitionRecordingRef.current = false;
    recognitionAllowedRef.current = false;
    stopSpeechRecognition();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    additionalStreamRef.current?.getTracks().forEach((track) => track.stop());
    void audioContextRef.current?.close();
    const sessionId = sessionIdRef.current;
    if (sessionId) {
      if (captureActivityReportedRef.current) {
        captureActivityReportedRef.current = false;
        void window.voxly.setAudioCaptureActive(sessionId, false).catch((cause: unknown) => {
          console.error("Could not clear audio capture status during cleanup.", cause);
        });
      }
      void window.voxly.cancelAudioSession(sessionId);
    }
  }, [clearSegmentTimer, stopSpeechRecognition]);

  return {
    isCapturing,
    isPaused,
    isStarting,
    isProcessing,
    chunkCount,
    error,
    warning,
    start,
    pause,
    resume,
    finish,
    finishMeeting,
    stop,
  };
}
