import type {
  ProviderInstanceId,
  ProviderKind,
  ServerVoiceTranscriptionResult,
  ThreadId,
} from "@iishko/contracts";

import { ensureNativeApi } from "~/nativeApi";

import type { VoiceFlowRecording } from "./useVoiceFlowRecorder";

export interface VoiceFlowTranscriptionInput {
  readonly provider: ProviderKind;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly cwd: string;
  readonly threadId?: ThreadId;
}

export interface VoiceFlowTranscriptionResult {
  readonly text: string;
  readonly raw: ServerVoiceTranscriptionResult;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  if (typeof btoa === "undefined") {
    throw new Error("Base64 encoding unavailable in this environment.");
  }
  return btoa(binary);
}

export async function transcribeVoiceFlowRecording(
  recording: VoiceFlowRecording,
  input: VoiceFlowTranscriptionInput,
): Promise<VoiceFlowTranscriptionResult> {
  const transcribe = ensureNativeApi().server?.transcribeVoice;
  if (!transcribe)
    throw new Error("Voice transcription is unavailable: server.transcribeVoice missing.");
  const raw = await transcribe({
    audioBase64: bytesToBase64(recording.bytes),
    mimeType: recording.mimeType,
    sampleRateHz: recording.sampleRate,
    durationMs: recording.durationMs,
    provider: input.provider,
    cwd: input.cwd,
    ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
    ...(input.threadId ? { threadId: input.threadId } : {}),
  });
  const text = raw.text.trim();
  if (!text) throw new Error("Voice transcription returned an empty transcript.");
  return { text, raw };
}
