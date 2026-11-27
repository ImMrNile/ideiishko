import type { ServerVoiceTranscriptionResult } from "@iishko/contracts";
import { useCallback, useState, type ComponentProps } from "react";

import { Button } from "~/components/ui/button";
import { Loader2Icon, MicIcon, StopFilledIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import { transcribeVoiceFlowRecording, type VoiceFlowTranscriptionInput } from "./transcribe";
import { useVoiceFlowRecorder } from "./useVoiceFlowRecorder";

export interface VoiceFlowButtonProps extends Omit<
  ComponentProps<typeof Button>,
  "onClick" | "children" | "type"
> {
  readonly transcription: VoiceFlowTranscriptionInput;
  readonly onTranscription?: (text: string, raw: ServerVoiceTranscriptionResult) => void;
  readonly onTranscriptionError?: (error: Error) => void;
  readonly onRecordingChange?: (isRecording: boolean) => void;
  readonly idleLabel?: string;
  readonly recordingLabel?: string;
  readonly processingLabel?: string;
  readonly showLabel?: boolean;
}

export function VoiceFlowButton({
  transcription,
  onTranscription,
  onTranscriptionError,
  onRecordingChange,
  idleLabel = "Record voice",
  recordingLabel = "Stop recording",
  processingLabel = "Transcribing",
  showLabel = false,
  className,
  disabled,
  ...buttonProps
}: VoiceFlowButtonProps) {
  const [isTranscribing, setIsTranscribing] = useState(false);
  const recorder = useVoiceFlowRecorder({
    onError: (error) => onTranscriptionError?.(error),
  });
  const busy = recorder.isProcessing || isTranscribing;

  const handleClick = useCallback(async () => {
    if (busy) return;
    if (recorder.isRecording) {
      setIsTranscribing(true);
      onRecordingChange?.(false);
      try {
        const recording = await recorder.stop();
        if (!recording) return;
        const result = await transcribeVoiceFlowRecording(recording, transcription);
        onTranscription?.(result.text, result.raw);
      } catch (cause) {
        onTranscriptionError?.(
          cause instanceof Error ? cause : new Error("Voice transcription failed."),
        );
      } finally {
        setIsTranscribing(false);
      }
      return;
    }
    try {
      await recorder.start();
      onRecordingChange?.(true);
    } catch (cause) {
      onTranscriptionError?.(
        cause instanceof Error ? cause : new Error("Could not start voice recording."),
      );
    }
  }, [busy, onRecordingChange, onTranscription, onTranscriptionError, recorder, transcription]);

  const label = busy ? processingLabel : recorder.isRecording ? recordingLabel : idleLabel;
  const Icon = busy ? Loader2Icon : recorder.isRecording ? StopFilledIcon : MicIcon;
  return (
    <Button
      type="button"
      aria-label={label}
      title={label}
      data-voice-flow-state={busy ? "processing" : recorder.isRecording ? "recording" : "idle"}
      className={cn(showLabel ? "gap-2" : undefined, className)}
      disabled={disabled || busy}
      onClick={() => void handleClick()}
      {...buttonProps}
    >
      <Icon aria-hidden="true" className={cn("size-4", busy ? "animate-spin" : undefined)} />
      {showLabel ? <span>{label}</span> : null}
    </Button>
  );
}
