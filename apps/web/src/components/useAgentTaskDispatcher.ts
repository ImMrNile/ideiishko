import { useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";

import type { RuntimeMode, ThreadId } from "@iishko/contracts";

import { useComposerDraftStore } from "~/composerDraftStore";

import {
  dispatchAgentPrompt,
  dispatchAgentTask,
  type AgentTaskKind,
} from "./agentTaskLauncher.logic";

export type AgentDispatchStatus = "idle" | "dispatching" | "accepted" | "error";

/** Shared real orchestrator dispatch used by both the island launcher and /agents. */
export function useAgentTaskDispatcher() {
  const params = useParams({ strict: false, select: (value) => value });
  const search = useSearch({ strict: false }) as { threadId?: unknown };
  const threadId =
    typeof search.threadId === "string"
      ? search.threadId
      : "threadId" in params && typeof params.threadId === "string"
        ? params.threadId
        : undefined;
  const runtimeMode = useComposerDraftStore((state) => {
    if (!threadId) return "full-access" as RuntimeMode;
    return (state.draftsByThreadId?.[threadId as ThreadId]?.runtimeMode ??
      "full-access") as RuntimeMode;
  });
  const [status, setStatus] = useState<AgentDispatchStatus>("idle");

  const dispatch = async (kind: AgentTaskKind) => {
    if (status === "dispatching") return false;
    setStatus("dispatching");
    try {
      const accepted = await dispatchAgentTask(kind, threadId, runtimeMode);
      setStatus(accepted ? "accepted" : "idle");
      return accepted;
    } catch {
      setStatus("error");
      return false;
    }
  };

  const dispatchPrompt = async (prompt: string) => {
    if (status === "dispatching") return false;
    setStatus("dispatching");
    try {
      const accepted = await dispatchAgentPrompt(prompt, threadId, runtimeMode);
      setStatus(accepted ? "accepted" : "idle");
      return accepted;
    } catch {
      setStatus("error");
      return false;
    }
  };

  return { dispatch, dispatchPrompt, status, threadId };
}
