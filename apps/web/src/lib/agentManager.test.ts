import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentManager } from "./agentManager";
import type { AgentTool } from "~/types/agent";

function makeTool(overrides: Partial<AgentTool> = {}): AgentTool {
  return {
    id: "test-tool",
    name: "Test Tool",
    description: "A tool used by tests",
    category: "file-system",
    parameters: [{ name: "path", type: "string", description: "target", required: true }],
    handler: vi.fn(async () => ({ success: true, data: { ok: true } })),
    enabled: true,
    requiresApproval: false,
    ...overrides,
  };
}

describe("AgentManager", () => {
  let manager: AgentManager;

  beforeEach(() => {
    manager = new AgentManager();
  });

  afterEach(() => {
    manager.dispose();
    vi.restoreAllMocks();
  });

  describe("agent lifecycle", () => {
    it("creates an idle agent with conservative default permissions", async () => {
      const agent = await manager.createAgent({ name: "  Reviewer  " });

      expect(agent.name).toBe("Reviewer");
      expect(agent.status).toBe("idle");
      expect(agent.permissions.fileRead).toBe(true);
      expect(agent.permissions.fileWrite).toBe(false);
      expect(agent.permissions.shellExecution).toBe(false);
      expect(agent.permissions.mediaProcessing).toBe(false);
      expect(manager.getAllAgents()).toHaveLength(1);
    });

    it("rejects empty names and duplicate ids", async () => {
      await expect(manager.createAgent({ name: "   " })).rejects.toThrow(/must not be empty/);

      await manager.createAgent({ id: "fixed-id", name: "One" });
      await expect(manager.createAgent({ id: "fixed-id", name: "Two" })).rejects.toThrow(
        /already exists/,
      );
    });

    it("moves busy -> paused -> busy without dropping the assignment", async () => {
      const agent = await manager.createAgent();
      const task = await manager.createTask({ title: "Work" });
      await manager.assignTask(task.id, agent.id);
      expect(manager.getAgent(agent.id)?.status).toBe("busy");

      await manager.pauseAgent(agent.id);
      expect(manager.getAgent(agent.id)?.status).toBe("paused");
      expect(manager.getAgent(agent.id)?.currentTask?.id).toBe(task.id);

      await manager.resumeAgent(agent.id);
      expect(manager.getAgent(agent.id)?.status).toBe("busy");
    });

    it("refuses to pause an offline agent", async () => {
      const agent = await manager.createAgent();
      await manager.stopAgent(agent.id);
      await expect(manager.pauseAgent(agent.id)).rejects.toThrow(/cannot be paused/);
    });

    it("releases the agent and cancels its task on stop", async () => {
      const agent = await manager.createAgent();
      const task = await manager.createTask({ title: "Work" });
      await manager.assignTask(task.id, agent.id);

      await manager.stopAgent(agent.id);

      expect(manager.getAgent(agent.id)?.status).toBe("offline");
      expect(manager.getAgent(agent.id)?.currentTask).toBeUndefined();
      expect(manager.getTask(task.id)?.status).toBe("cancelled");
      expect(manager.getEvents().some((event) => event.type === "task-cancelled")).toBe(true);
    });
  });

  describe("tasks", () => {
    it("blocks assignment on incomplete dependencies", async () => {
      const agent = await manager.createAgent();
      const dependency = await manager.createTask({ title: "Dependency" });
      const dependent = await manager.createTask({
        title: "Dependent",
        dependencies: [dependency.id],
      });

      await expect(manager.assignTask(dependent.id, agent.id)).rejects.toThrow(
        /blocked by dependencies/,
      );
      expect(manager.getTask(dependent.id)?.status).toBe("blocked");
      expect(manager.getAgent(agent.id)?.status).toBe("idle");

      await manager.assignTask(dependency.id, agent.id);
      await manager.completeTask(dependency.id, "done");
      await manager.assignTask(dependent.id, agent.id);
      expect(manager.getTask(dependent.id)?.status).toBe("in-progress");
    });

    it("only auto-assigns to an idle agent", async () => {
      const agentA = await manager.createAgent({ name: "A" });
      const agentB = await manager.createAgent({ name: "B" });
      const blocking = await manager.createTask({ title: "Blocking" });
      await manager.assignTask(blocking.id, agentB.id);

      const next = await manager.createTask({ title: "Next", priority: "high" });
      await manager.completeTask(blocking.id, "done");

      expect(manager.getTask(next.id)?.assignedAgentId).toBe(agentB.id);
      expect(manager.getAgent(agentB.id)?.status).toBe("busy");
      expect(manager.getAgent(agentA.id)?.status).toBe("idle");
    });

    it("computes success rate from successes and failures, not attempts", async () => {
      const agent = await manager.createAgent();
      const first = await manager.createTask({ title: "First" });

      await manager.assignTask(first.id, agent.id);
      await manager.completeTask(first.id, "ok");

      // Created after completion so auto-assign does not claim it first.
      const second = await manager.createTask({ title: "Second" });
      await manager.assignTask(second.id, agent.id);
      await manager.failTask(second.id, "boom");

      const performance = manager.getAgent(agent.id)?.performance;
      expect(performance?.tasksCompleted).toBe(1);
      expect(performance?.tasksSuccessful).toBe(1);
      expect(performance?.tasksFailed).toBe(1);
      expect(performance?.successRate).toBe(0.5);
    });

    it("rejects completing a task that never started", async () => {
      const task = await manager.createTask({ title: "Pending" });
      await expect(manager.completeTask(task.id, "ok")).rejects.toThrow(/cannot be completed/);
    });
  });

  describe("tools, permissions, and approvals", () => {
    it("denies tools whose declared permission is missing", async () => {
      const agent = await manager.createAgent();
      manager.registerTool(makeTool({ id: "write", requiredPermissions: ["fileWrite"] }));

      const result = await manager.executeTool("write", { path: "a.ts" }, agent.id);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/fileWrite/);
    });

    it("requires a one-shot approval token for approval-gated tools", async () => {
      const agent = await manager.createAgent();
      const tool = makeTool({ id: "guarded", requiresApproval: true });
      manager.registerTool(tool);

      const unapproved = await manager.executeTool("guarded", { path: "a.ts" }, agent.id);
      expect(unapproved.success).toBe(false);
      expect(tool.handler).not.toHaveBeenCalled();

      const token = manager.approveToolExecution(agent.id, "guarded");
      const approved = await manager.executeTool("guarded", { path: "a.ts" }, agent.id, {
        approvalToken: token,
      });
      expect(approved.success).toBe(true);
      expect(tool.handler).toHaveBeenCalledTimes(1);

      const replay = await manager.executeTool("guarded", { path: "a.ts" }, agent.id, {
        approvalToken: token,
      });
      expect(replay.success).toBe(false);
    });

    it("validates required params and enum options before invoking handlers", async () => {
      const agent = await manager.createAgent();
      const handler = vi.fn(async () => ({ success: true }));
      manager.registerTool(
        makeTool({
          id: "typed",
          parameters: [
            {
              name: "mode",
              type: "string",
              description: "mode",
              required: true,
              validation: { options: ["a", "b"] },
            },
          ],
          handler,
        }),
      );

      expect((await manager.executeTool("typed", {}, agent.id)).error).toMatch(/Missing required/);
      expect((await manager.executeTool("typed", { mode: "c" }, agent.id)).error).toMatch(
        /must be one of/,
      );
      expect((await manager.executeTool("typed", { mode: "a" }, agent.id)).success).toBe(true);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it("reports handler failures as failed results with an error event", async () => {
      const agent = await manager.createAgent();
      manager.registerTool(
        makeTool({
          id: "throwing",
          handler: async () => {
            throw new Error("native failure");
          },
        }),
      );

      const result = await manager.executeTool("throwing", { path: "a.ts" }, agent.id);

      expect(result).toEqual({ success: false, error: "native failure" });
      const failure = manager.getEvents().find((event) => event.type === "error-occurred");
      expect(failure?.data.error).toBe("native failure");
    });

    it("passes through unsupported results without emitting tool-executed", async () => {
      const agent = await manager.createAgent();
      manager.registerTool(
        makeTool({
          id: "unsupported-tool",
          handler: async () => ({ success: false, unsupported: true, error: "nope" }),
        }),
      );

      const result = await manager.executeTool("unsupported-tool", { path: "a.ts" }, agent.id);

      expect(result.unsupported).toBe(true);
      expect(manager.getEvents().some((event) => event.type === "tool-executed")).toBe(false);
      expect(manager.getEvents().some((event) => event.type === "error-occurred")).toBe(true);
    });

    it("rejects duplicate and empty tool ids", () => {
      manager.registerTool(makeTool({ id: "dup" }));
      expect(() => manager.registerTool(makeTool({ id: "dup" }))).toThrow(/already registered/);
      expect(() => manager.registerTool(makeTool({ id: " " }))).toThrow(/must not be empty/);
    });
  });

  describe("events and subscriptions", () => {
    it("unsubscribes event listeners without leaking", async () => {
      const listener = vi.fn();
      const unsubscribe = manager.onEvent(listener);

      await manager.createAgent({ name: "One" });
      expect(listener).toHaveBeenCalledTimes(1);

      unsubscribe();
      await manager.createAgent({ name: "Two" });
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("unsubscribes change and message listeners", async () => {
      const change = vi.fn();
      const message = vi.fn();
      const offChange = manager.onChange(change);
      const offMessage = manager.onMessage(message);

      const agent = await manager.createAgent();
      manager.sendMessage(agent.id, "status-update", "hello");
      expect(change).toHaveBeenCalled();
      expect(message).toHaveBeenCalledTimes(1);

      offChange();
      offMessage();
      manager.sendMessage(agent.id, "status-update", "bye");
      expect(message).toHaveBeenCalledTimes(1);
    });

    it("drops every listener and record on dispose", async () => {
      const onEvent = vi.fn();
      manager.onEvent(onEvent);
      const agent = await manager.createAgent();

      manager.dispose();
      await manager.createAgent();

      expect(onEvent).toHaveBeenCalledTimes(1);
      expect(manager.getAllAgents()).toHaveLength(1);
      expect(manager.getAgent(agent.id)).toBeUndefined();
    });

    it("caps stored events and messages instead of growing without bound", async () => {
      const agent = await manager.createAgent();
      for (let index = 0; index < 1_100; index += 1) {
        manager.sendMessage(agent.id, "progress-update", `message ${index}`);
      }
      expect(manager.getMessages(agent.id, 5_000)).toHaveLength(1_000);
    });

    it("emits distinct event types for cancel and failure instead of one shared type", async () => {
      const agent = await manager.createAgent();
      const cancelled = await manager.createTask({ title: "Cancel me" });
      const failed = await manager.createTask({ title: "Fail me" });

      await manager.assignTask(cancelled.id, agent.id);
      await manager.cancelTask(cancelled.id);
      await manager.assignTask(failed.id, agent.id);
      await manager.failTask(failed.id, "boom");

      const types = manager.getEvents().map((event) => event.type);
      expect(types).toContain("task-cancelled");
      expect(types).toContain("task-failed");
    });
  });
});
