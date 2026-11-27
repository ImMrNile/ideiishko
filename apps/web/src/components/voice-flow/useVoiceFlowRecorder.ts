// FILE: useVoiceFlowRecorder.ts
// Purpose: Reusable MediaRecorder-based voice recorder with cleanup and WAV PCM16 transcription payloads.
// Layer: Voice flow hook
// Exports: useVoiceFlowRecorder, VoiceFlowRecorderError

import { useCallback, useEffect, useRef, useState } from "react";

import { encodePcm16Wav } from "./wav";

export type VoiceFlowRecorderStatus = "idle" | "recording" | "processing" | "error";

export interface VoiceFlowRecording {
  readonly bytes: Uint8Array;
  readonly mimeType: "audio/wav";
  readonly sampleRate: number;
  readonly durationMs: number;
}

export interface UseVoiceFlowRecorderOptions {
  readonly onError?: (error: Error) => void;
}

export class VoiceFlowRecorderError extends Error {
  readonly code: string;

  constructor(code: string, message: string, cause?: unknown) {
    super(message);
    this.name = "VoiceFlowRecorderError";
    this.code = code;
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

interface RecorderRuntime {
  readonly stream: MediaStream;
  readonly recorder: MediaRecorder;
  readonly audioContext: AudioContext;
  readonly sourceNode: MediaStreamAudioSourceNode;
  readonly processorNode: ScriptProcessorNode;
  readonly silentGainNode: GainNode;
  readonly chunks: Float32Array[];
  sampleRate: number;
  startedAt: number;
  stopped: boolean;
}

function getMediaRecorder(): typeof MediaRecorder | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return MediaRecorder;
}

function getAudioContextCtor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as Window & { webkitAudioContext?: typeof AudioContext };
  return globalThis.AudioContext ?? w.webkitAudioContext;
}

export function useVoiceFlowRecorder(options: UseVoiceFlowRecorderOptions = {}) {
  const [status, setStatus] = useState<VoiceFlowRecorderStatus>("idle");
  const [durationMs, setDurationMs] = useState(0);
  const [error, setError] = useState<Error | null>(null);
  const runtimeRef = useRef<RecorderRuntime | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const onErrorRef = useRef(options.onError);
  onErrorRef.current = options.onError;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null && typeof window !== "undefined") {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cleanupRuntime = useCallback(
    async (runtime: RecorderRuntime | null) => {
      if (!runtime) return;
      runtime.stopped = true;
      clearTimer();

      try {
        runtime.processorNode.disconnect();
      } catch {
        // ignore
      }
      try {
        runtime.sourceNode.disconnect();
      } catch {
        // ignore
      }
      try {
        runtime.silentGainNode.disconnect();
      } catch {
        // ignore
      }

      for (const track of runtime.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }

      if (runtime.audioContext.state !== "closed") {
        try {
          await runtime.audioContext.close();
        } catch {
          // ignore
        }
      }
    },
    [clearTimer],
  );

  const setSafeError = useCallback((err: Error) => {
    if (!mountedRef.current) return;
    setError(err);
    setStatus("error");
    onErrorRef.current?.(err);
  }, []);

  const stopMediaRecorder = useCallback(async (recorder: MediaRecorder) => {
    if (recorder.state === "inactive") return;
    await new Promise<void>((resolve) => {
      const done = () => {
        recorder.removeEventListener("stop", done);
        recorder.removeEventListener("error", done);
        resolve();
      };
      recorder.addEventListener("stop", done, { once: true });
      recorder.addEventListener("error", done, { once: true });
      try {
        recorder.stop();
      } catch {
        done();
      }
    });
  }, []);

  const cancel = useCallback(async () => {
    const runtime = runtimeRef.current;
    runtimeRef.current = null;
    if (runtime) {
      try {
        await stopMediaRecorder(runtime.recorder);
      } catch {
        // ignore
      }
      await cleanupRuntime(runtime);
    }
    clearTimer();
    if (mountedRef.current) {
      setStatus("idle");
      setDurationMs(0);
      setError(null);
    }
  }, [cleanupRuntime, clearTimer, stopMediaRecorder]);

  const start = useCallback(async () => {
    if (runtimeRef.current) return;
    setError(null);
    setDurationMs(0);

    const MR = getMediaRecorder();
    const AC = getAudioContextCtor();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      const err = new VoiceFlowRecorderError(
        "unsupported",
        "Microphone recording is not supported in this environment.",
      );
      setSafeError(err);
      throw err;
    }
    if (!MR || !AC) {
      const err = new VoiceFlowRecorderError(
        "unsupported",
        "MediaRecorder or AudioContext is unavailable.",
      );
      setSafeError(err);
      throw err;
    }

    let stream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioContext = new AC();
      const sourceNode = audioContext.createMediaStreamSource(stream);
      const processorNode = audioContext.createScriptProcessor(4096, 1, 1);
      const silentGainNode = audioContext.createGain();
      silentGainNode.gain.value = 0;

      const runtime: RecorderRuntime = {
        stream,
        recorder: new MR(stream),
        audioContext,
        sourceNode,
        processorNode,
        silentGainNode,
        chunks: [],
        sampleRate: audioContext.sampleRate,
        startedAt: Date.now(),
        stopped: false,
      };

      processorNode.onaudioprocess = (event) => {
        if (runtime.stopped) return;
        const channel = event.inputBuffer.getChannelData(0);
        runtime.chunks.push(new Float32Array(channel));
      };

      sourceNode.connect(processorNode);
      processorNode.connect(silentGainNode);
      silentGainNode.connect(audioContext.destination);

      runtime.recorder.onerror = () => {
        const err = new VoiceFlowRecorderError("recorder_error", "MediaRecorder failed.");
        setSafeError(err);
      };

      runtime.recorder.start();
      runtimeRef.current = runtime;
      setStatus("recording");

      clearTimer();
      timerRef.current = window.setInterval(() => {
        if (!mountedRef.current || !runtimeRef.current) return;
        setDurationMs(Date.now() - runtime.startedAt);
      }, 100);
    } catch (cause) {
      clearTimer();
      if (audioContext && audioContext.state !== "closed") {
        try {
          await audioContext.close();
        } catch {
          // ignore
        }
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
      }
      const err =
        cause instanceof VoiceFlowRecorderError
          ? cause
          : new VoiceFlowRecorderError("start_failed", "Could not start recording.", cause);
      setSafeError(err);
      throw err;
    }
  }, [clearTimer, setSafeError]);

  const stop = useCallback(async (): Promise<VoiceFlowRecording | null> => {
    const runtime = runtimeRef.current;
    runtimeRef.current = null;
    if (!runtime) return null;

    setStatus("processing");
    clearTimer();
    try {
      await stopMediaRecorder(runtime.recorder);
      await cleanupRuntime(runtime);
      const wav = encodePcm16Wav(runtime.chunks, runtime.sampleRate);
      if (mountedRef.current) {
        setDurationMs(wav.durationMs);
        setStatus("idle");
      }
      return {
        bytes: wav.bytes,
        mimeType: "audio/wav",
        sampleRate: wav.sampleRate,
        durationMs: wav.durationMs,
      };
    } catch (cause) {
      await cleanupRuntime(runtime);
      const err =
        cause instanceof VoiceFlowRecorderError
          ? cause
          : new VoiceFlowRecorderError("stop_failed", "Could not finalize recording.", cause);
      setSafeError(err);
      throw err;
    }
  }, [cleanupRuntime, clearTimer, setSafeError, stopMediaRecorder]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const runtime = runtimeRef.current;
      runtimeRef.current = null;
      clearTimer();
      if (runtime) {
        void stopMediaRecorder(runtime.recorder).finally(() => {
          void cleanupRuntime(runtime);
        });
      }
    };
  }, [cleanupRuntime, clearTimer, stopMediaRecorder]);

  return {
    status,
    durationMs,
    error,
    isRecording: status === "recording",
    isProcessing: status === "processing",
    start,
    stop,
    cancel,
  };
}
