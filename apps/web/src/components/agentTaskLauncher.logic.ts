import { CommandId, MessageId, type RuntimeMode, type ThreadId } from "@iishko/contracts";

import { ensureNativeApi } from "~/nativeApi";

export const IISHKO_OPEN_STUDIO_EVENT = "iishko:open-studio";

export type AgentTaskKind = "review" | "continue";

export function createReviewAgentCommand(threadId: ThreadId, commandId: string, createdAt: string) {
  return {
    type: "thread.turn.start" as const,
    commandId: CommandId.makeUnsafe(commandId),
    threadId,
    message: {
      messageId: MessageId.makeUnsafe(crypto.randomUUID()),
      role: "user" as const,
      text: "Review the current project and report concrete issues. Do not change files.",
      attachments: [],
      skills: [],
      mentions: [],
    },
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    createdAt,
  };
}

export function createContinueAgentCommand(
  threadId: ThreadId,
  commandId: string,
  createdAt: string,
  runtimeMode: RuntimeMode,
) {
  return {
    type: "thread.turn.start" as const,
    commandId: CommandId.makeUnsafe(commandId),
    threadId,
    message: {
      messageId: MessageId.makeUnsafe(crypto.randomUUID()),
      role: "user" as const,
      text: "Continue the current task. Use the existing project context and report the result.",
      attachments: [],
      skills: [],
      mentions: [],
    },
    runtimeMode,
    interactionMode: "default" as const,
    createdAt,
  };
}

export function createAgentPromptCommand(
  threadId: ThreadId,
  commandId: string,
  createdAt: string,
  prompt: string,
  runtimeMode: RuntimeMode,
) {
  const text = prompt.trim();
  if (!text) throw new Error("Agent prompt must not be empty.");
  if (text.length > 16_000) throw new Error("Agent prompt exceeds 16000 characters.");
  return {
    type: "thread.turn.start" as const,
    commandId: CommandId.makeUnsafe(commandId),
    threadId,
    message: {
      messageId: MessageId.makeUnsafe(crypto.randomUUID()),
      role: "user" as const,
      text,
      attachments: [],
      skills: [],
      mentions: [],
    },
    runtimeMode,
    interactionMode: "default" as const,
    createdAt,
  };
}

export async function dispatchAgentPrompt(
  prompt: string,
  threadId: string | null | undefined,
  runtimeMode: RuntimeMode,
): Promise<boolean> {
  if (!threadId) return false;
  await ensureNativeApi().orchestration.dispatchCommand(
    createAgentPromptCommand(
      threadId as ThreadId,
      crypto.randomUUID(),
      new Date().toISOString(),
      prompt,
      runtimeMode,
    ),
  );
  return true;
}

export async function dispatchAgentTask(
  kind: AgentTaskKind,
  threadId: string | null | undefined,
  runtimeMode: RuntimeMode,
): Promise<boolean> {
  if (!threadId) return false;

  const command =
    kind === "review"
      ? createReviewAgentCommand(
          threadId as ThreadId,
          crypto.randomUUID(),
          new Date().toISOString(),
        )
      : createContinueAgentCommand(
          threadId as ThreadId,
          crypto.randomUUID(),
          new Date().toISOString(),
          runtimeMode,
        );

  await ensureNativeApi().orchestration.dispatchCommand(command);
  return true;
}
