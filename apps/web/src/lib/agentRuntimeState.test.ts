import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Task } from "~/types/agent";
import { agentManager } from "./agentManager";
import { AgentRuntimeState } from "./agentRuntimeState";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  clear() {
    this.values.clear();
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

const task = { id: "task-1" } as Task;

describe("AgentRuntimeState", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    agentManager.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("persists goals, done/doing/todo steps and exports process.md without secrets", () => {
    const storage = new MemoryStorage();
    const options = { storage, onChange: vi.fn(), enqueue: vi.fn(async () => task) };
    const runtime = new AgentRuntimeState(options);
    runtime.updateProcess("agent-1", {
      initialGoal: "Build the project with sk-1234567890123456",
      currentGoal: "Finish Settings",
    });
    const step = runtime.addProcessStep("agent-1", "Restore providers");
    runtime.setProcessStepStatus("agent-1", step.id, "done");
    runtime.addProcessStep("agent-1", "Verify mobile layout");
    runtime.dispose({ clearStorage: false });

    const restored = new AgentRuntimeState(options);
    expect(restored.getProcess("agent-1").currentGoal).toBe("Finish Settings");
    expect(restored.getProcess("agent-1").steps.map((item) => item.status)).toEqual([
      "done",
      "todo",
    ]);
    const markdown = restored.getProcessMarkdown("agent-1");
    expect(markdown).toContain("Initial goal");
    expect(markdown).toContain("[redacted]");
    expect(markdown).not.toContain("sk-1234567890123456");
    restored.dispose();
  });

  it("queues one catch-up after a missed schedule instead of replaying every interval", async () => {
    const storage = new MemoryStorage();
    const options = { storage, onChange: vi.fn(), enqueue: vi.fn(async () => task) };
    const first = new AgentRuntimeState(options);
    first.createSchedule("agent-1", "Review current goal", 1);
    first.dispose({ clearStorage: false });

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const restored = new AgentRuntimeState(options);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(options.enqueue).toHaveBeenCalledTimes(1);
    expect(restored.getSchedules("agent-1")[0]?.lastRunAt).toBeDefined();
    restored.dispose();
  });

  it("honors schedule disable and per-agent limit", async () => {
    const runtime = new AgentRuntimeState({
      storage: new MemoryStorage(),
      onChange: vi.fn(),
      enqueue: vi.fn(async () => task),
    });
    const schedule = runtime.createSchedule("agent-1", "Check status", 1);
    runtime.setScheduleEnabled(schedule.id, false);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(runtime.getSchedules("agent-1")[0]?.lastRunAt).toBeUndefined();
    for (let index = 0; index < 9; index += 1)
      runtime.createSchedule("agent-1", `Task ${index}`, 15);
    expect(() => runtime.createSchedule("agent-1", "Overflow", 15)).toThrow("limit");
    runtime.dispose();
  });

  it("clones cached results, expires them and respects off/refresh modes", () => {
    vi.useRealTimers();
    const runtime = new AgentRuntimeState({
      storage: new MemoryStorage(),
      onChange: vi.fn(),
      enqueue: vi.fn(async () => task),
    });
    const params = { cwd: "/workspace", query: "agent" };
    runtime.storeToolResult("smart-search", "agent-1", params, {
      success: true,
      data: { count: 1 },
    });
    const cached = runtime.getCachedToolResult("smart-search", "agent-1", params);
    expect(cached).toEqual({ success: true, data: { count: 1 } });
    cached!.data = { count: 99 };
    expect(runtime.getCachedToolResult("smart-search", "agent-1", params)).toEqual({
      success: true,
      data: { count: 1 },
    });

    runtime.setCacheMode("off");
    expect(runtime.getCachedToolResult("smart-search", "agent-1", params)).toBeNull();
    runtime.setCacheMode("refresh");
    expect(runtime.getCachedToolResult("smart-search", "agent-1", params)).toBeNull();
    runtime.storeToolResult("smart-search", "agent-1", params, {
      success: true,
      data: { count: 2 },
    });
    expect(runtime.getCachedToolResult("smart-search", "agent-1", params)).toBeNull();
    runtime.dispose();
  });
});

describe("AgentManager tool cache integration", () => {
  afterEach(() => agentManager.dispose());

  it("hits read-only tools once and invalidates after a mutation", async () => {
    const agent = await agentManager.createAgent({ name: "Cached" });
    const handler = vi.fn(async () => ({ success: true, data: { value: 1 } }));
    agentManager.registerTool({
      id: "code-analysis",
      name: "Analysis",
      description: "test",
      category: "code-editor",
      parameters: [],
      handler,
      enabled: true,
      requiresApproval: false,
    });
    agentManager.registerTool({
      id: "file-write",
      name: "Write",
      description: "test",
      category: "file-system",
      parameters: [],
      handler: async () => ({ success: true }),
      enabled: true,
      requiresApproval: false,
    });

    const first = await agentManager.executeTool("code-analysis", {}, agent.id);
    const second = await agentManager.executeTool("code-analysis", {}, agent.id);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(agentManager.runtime.getCacheStats().hits).toBe(1);

    await agentManager.executeTool("file-write", {}, agent.id);
    await agentManager.executeTool("code-analysis", {}, agent.id);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
