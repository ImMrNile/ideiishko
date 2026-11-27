// FILE: index.ts
// Purpose: Public exports for the reusable voice flow module.
// Layer: Voice flow barrel

export { VoiceFlowButton } from "./VoiceFlowButton";
export type { VoiceFlowButtonProps } from "./VoiceFlowButton";
export { useVoiceFlowRecorder, VoiceFlowRecorderError } from "./useVoiceFlowRecorder";
export type {
  UseVoiceFlowRecorderOptions,
  VoiceFlowRecorderStatus,
  VoiceFlowRecording,
} from "./useVoiceFlowRecorder";
export { transcribeVoiceFlowRecording, bytesToBase64 } from "./transcribe";
export type { VoiceFlowTranscriptionInput, VoiceFlowTranscriptionResult } from "./transcribe";
export { encodePcm16Wav, floatToPcm16, mergeFloat32Chunks, writeWavHeader } from "./wav";
export type { Pcm16WavResult } from "./wav";
