import type { ThreadId } from "@iishko/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createContinueAgentCommand,
  createReviewAgentCommand,
  dispatchAgentTask,
} from "./agentTaskLauncher.logic";

const threadId = "thread-e2e" as ThreadId;
const nativeApiMocks = vi.hoisted(() => ({
  dispatchCommand: vi.fn(),
  ensureNativeApi: vi.fn(),
}));

vi.mock("~/nativeApi", () => ({ ensureNativeApi: nativeApiMocks.ensureNativeApi }));

beforeEach(() => {
  nativeApiMocks.dispatchCommand.mockReset().mockResolvedValue({ sequence: 1 });
  nativeApiMocks.ensureNativeApi.mockReset().mockReturnValue({
    orchestration: { dispatchCommand: nativeApiMocks.dispatchCommand },
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("agent task launcher commands", () => {
  it("requires approval for project review", () => {
    const command = createReviewAgentCommand(
      threadId,
      "review-command",
      "2026-01-01T00:00:00.000Z",
    );
    expect(command).toMatchObject({
      type: "thread.turn.start",
      threadId,
      runtimeMode: "approval-required",
      message: { role: "user", attachments: [] },
    });
  });

  it("preserves the current thread runtime mode for continuation", () => {
    const command = createContinueAgentCommand(
      threadId,
      "continue-command",
      "2026-01-01T00:00:00.000Z",
      "approval-required",
    );
    expect(command.runtimeMode).toBe("approval-required");
    expect(command.threadId).toBe(threadId);
  });

  it("dispatches review through native API with approval required", async () => {
    await expect(dispatchAgentTask("review", threadId, "full-access")).resolves.toBe(true);

    expect(nativeApiMocks.ensureNativeApi).toHaveBeenCalledTimes(1);
    expect(nativeApiMocks.dispatchCommand).toHaveBeenCalledWith({
      type: "thread.turn.start",
      commandId: expect.any(String),
      threadId,
      message: {
        messageId: expect.any(String),
        role: "user",
        text: "Review the current project and report concrete issues. Do not change files.",
        attachments: [],
        skills: [],
        mentions: [],
      },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdAt: expect.any(String),
    });
  });

  it("dispatches continuation through native API without changing runtime mode", async () => {
    await expect(dispatchAgentTask("continue", threadId, "auto")).resolves.toBe(true);

    expect(nativeApiMocks.ensureNativeApi).toHaveBeenCalledTimes(1);
    expect(nativeApiMocks.dispatchCommand).toHaveBeenCalledWith({
      type: "thread.turn.start",
      commandId: expect.any(String),
      threadId,
      message: {
        messageId: expect.any(String),
        role: "user",
        text: "Continue the current task. Use the existing project context and report the result.",
        attachments: [],
        skills: [],
        mentions: [],
      },
      runtimeMode: "auto",
      interactionMode: "default",
      createdAt: expect.any(String),
    });
  });

  it.each(["review", "continue"] as const)(
    "does not call native API for %s without a thread id",
    async (kind) => {
      await expect(dispatchAgentTask(kind, undefined, "auto")).resolves.toBe(false);

      expect(nativeApiMocks.ensureNativeApi).not.toHaveBeenCalled();
      expect(nativeApiMocks.dispatchCommand).not.toHaveBeenCalled();
    },
  );
});
