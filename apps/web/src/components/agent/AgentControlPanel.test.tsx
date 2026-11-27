import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentControlPanel } from "./AgentControlPanel";
import { agentManager } from "~/lib/agentManager";
import type { AgentPermissions } from "~/types/agent";

vi.mock("~/components/useAgentTaskDispatcher", () => ({
  useAgentTaskDispatcher: () => ({ dispatch: vi.fn(), status: "idle", threadId: undefined }),
}));

const FULL_PERMISSIONS: AgentPermissions = {
  fileRead: true,
  fileWrite: true,
  fileDelete: true,
  networkAccess: true,
  shellExecution: true,
  gitOperations: true,
  packageManagement: true,
  systemCommands: true,
  mediaProcessing: true,
  databaseAccess: true,
};

describe("AgentControlPanel", () => {
  beforeEach(() => {
    agentManager.dispose();
  });

  afterEach(() => {
    agentManager.dispose();
  });

  it("shows the empty roster state and both create actions", () => {
    const markup = renderToStaticMarkup(<AgentControlPanel />);

    expect(markup).toContain("Agent Control Center");
    expect(markup).toContain("No agents yet");
    expect(markup).toContain("Create Agent");
    expect(markup).toContain("New Agent");
    expect(markup).toContain("New Task");
  });

  it("renders counters and lifecycle controls from manager state", async () => {
    const idle = await agentManager.createAgent({
      name: "Idle One",
      permissions: FULL_PERMISSIONS,
    });
    const offline = await agentManager.createAgent({ name: "Offline One" });
    await agentManager.stopAgent(offline.id);
    const paused = await agentManager.createAgent({ name: "Paused One" });
    await agentManager.pauseAgent(paused.id);

    const task = await agentManager.createTask({ title: "Running analysis" });
    await agentManager.assignTask(task.id, idle.id);
    await agentManager.completeTask(task.id, "done");

    const markup = renderToStaticMarkup(<AgentControlPanel />);

    expect(markup).toContain("Active agents");
    expect(markup).toContain("Completed tasks");
    expect(markup).toContain("Success rate");
    expect(markup).toContain("Idle One");
    expect(markup).toContain("Offline");
    expect(markup).toContain("Paused");
    // Offline offers Start; paused offers Resume + Stop.
    expect(markup).toContain("Start");
    expect(markup).toContain("Resume");
    expect(markup).toContain("Stop");
  });

  it("does not claim a fabricated completion percentage for a running task", async () => {
    const agent = await agentManager.createAgent({
      name: "Busy One",
      permissions: FULL_PERMISSIONS,
    });
    const task = await agentManager.createTask({ title: "In flight" });
    await agentManager.assignTask(task.id, agent.id);

    const markup = renderToStaticMarkup(<AgentControlPanel />);

    expect(markup).toContain("Current task");
    expect(markup).toContain("In flight");
    expect(markup).toContain("in-progress");
    // The card reports the real status word instead of a made-up progress bar.
    expect(markup).not.toContain('aria-label="Task progress"');
  });

  it("labels each section tab as a tabpanel control", () => {
    const markup = renderToStaticMarkup(<AgentControlPanel />);

    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('role="tab"');
    expect(markup).toContain('aria-controls="agent-panel-agents"');
    expect(markup).toContain('role="tabpanel"');
  });
});
