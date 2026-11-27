// FILE: AgentVoicePanel.tsx
// Purpose: Real microphone-to-orchestrator conversation with spoken assistant responses.
// Layer: Agent voice UI

import type { ProviderKind, ThreadId } from "@iishko/contracts";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { AgentCallGatewayPanel } from "./AgentCallGatewayPanel";
import { Switch } from "~/components/ui/switch";
import { useAgentTaskDispatcher } from "~/components/useAgentTaskDispatcher";
import { VoiceFlowButton } from "~/components/voice-flow";
import { speakAgentText, stopAgentSpeech } from "~/lib/agentSpeech";
import { PlayIcon, StopIcon } from "~/lib/icons";
import { useStore } from "~/store";
import { useWorkspacePathsStore } from "~/workspacePathsStore";

export function AgentVoicePanel({ provider = "codex" }: { provider?: ProviderKind }) {
  const { dispatchPrompt, status, threadId } = useAgentTaskDispatcher();
  const cwd = useWorkspacePathsStore(
    (state) => state.chatWorkspaceRoot ?? state.studioWorkspaceRoot,
  );
  const messageIds = useStore((state) =>
    threadId ? state.messageIdsByThreadId?.[threadId as ThreadId] : undefined,
  );
  const messagesById = useStore((state) =>
    threadId ? state.messageByThreadId?.[threadId as ThreadId] : undefined,
  );
  const [speakResponses, setSpeakResponses] = useState(true);
  const [lastTranscript, setLastTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const spokenMessageIdRef = useRef<string | null>(null);

  const latestAssistant = useMemo(() => {
    if (!messageIds || !messagesById) return null;
    for (let index = messageIds.length - 1; index >= 0; index -= 1) {
      const message = messagesById[messageIds[index]!];
      if (message?.role === "assistant" && !message.streaming && message.text.trim()) {
        return { id: message.id, text: message.text };
      }
    }
    return null;
  }, [messageIds, messagesById]);

  useEffect(() => {
    if (!speakResponses || !latestAssistant) return;
    if (spokenMessageIdRef.current === null) {
      spokenMessageIdRef.current = latestAssistant.id;
      return;
    }
    if (spokenMessageIdRef.current === latestAssistant.id) return;
    spokenMessageIdRef.current = latestAssistant.id;
    speakAgentText(latestAssistant.text);
  }, [latestAssistant, speakResponses]);

  useEffect(() => () => stopAgentSpeech(), []);

  const sendTranscript = async (text: string) => {
    setLastTranscript(text);
    setError(null);
    if (!threadId) {
      setError("Open Agent Control Center from a chat to talk to its agent.");
      return;
    }
    const accepted = await dispatchPrompt(text);
    if (!accepted) setError("The agent did not accept the voice task.");
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-ui-sm text-muted-foreground">
        Record a task. It is transcribed by the configured provider and sent to the real chat
        orchestrator. New assistant responses can be spoken aloud.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <VoiceFlowButton
          transcription={{
            provider,
            cwd: cwd ?? "/",
            ...(threadId ? { threadId: threadId as ThreadId } : {}),
          }}
          onTranscription={(text) => void sendTranscript(text)}
          onTranscriptionError={(cause) => setError(cause.message)}
          idleLabel="Talk to agent"
          recordingLabel="Send voice task"
          processingLabel="Transcribing"
          showLabel
          disabled={!threadId || status === "dispatching"}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!latestAssistant}
          onClick={() => latestAssistant && speakAgentText(latestAssistant.text)}
        >
          <PlayIcon aria-hidden />
          Replay response
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => stopAgentSpeech()}>
          <StopIcon aria-hidden />
          Stop speaking
        </Button>
      </div>

      <label className="flex items-center gap-2 text-ui-sm text-foreground">
        <Switch
          checked={speakResponses}
          onCheckedChange={(checked) => setSpeakResponses(!!checked)}
        />
        Speak new responses automatically
      </label>

      {!threadId ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          Open this page from a chat to start a voice conversation.
        </p>
      ) : null}
      {status === "accepted" ? (
        <p role="status" className="text-ui-sm text-status-success">
          Voice task accepted. Waiting for the agent response.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      {lastTranscript ? (
        <div className="rounded-lg border border-border p-3">
          <p className="text-ui-xs text-muted-foreground">Last voice task</p>
          <p className="mt-1 whitespace-pre-wrap text-ui-sm text-foreground">{lastTranscript}</p>
        </div>
      ) : null}
      {latestAssistant ? (
        <div className="rounded-lg border border-border bg-muted/20 p-3">
          <p className="text-ui-xs text-muted-foreground">Latest assistant response</p>
          <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-ui-sm text-foreground">
            {latestAssistant.text}
          </p>
        </div>
      ) : null}
      <AgentCallGatewayPanel />
    </div>
  );
}
