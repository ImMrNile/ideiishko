import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentToolsPanel } from "./AgentToolsPanel";
import { agentManager } from "~/lib/agentManager";
import { registerEnhancedTools } from "~/lib/enhancedTools";

describe("AgentToolsPanel", () => {
  beforeEach(() => {
    agentManager.dispose();
    registerEnhancedTools();
  });

  afterEach(() => {
    agentManager.dispose();
  });

  it("lists real registered tools and requires an agent identity", async () => {
    const agent = await agentManager.createAgent({ name: "Tool Runner" });
    const markup = renderToStaticMarkup(<AgentToolsPanel agents={[agent]} />);

    expect(markup).toContain("Batch File Operations");
    expect(markup).toContain("Code Analysis");
    expect(markup).toContain("Smart Search");
    expect(markup).toContain("Project Structure Analyzer");
    expect(markup).toContain("Tool Runner");
    expect(markup).toContain("Parameters (JSON)");
    expect(markup).toContain("Approve &amp; Run");
  });

  it("explains why execution is unavailable without an agent", () => {
    const markup = renderToStaticMarkup(<AgentToolsPanel agents={[]} />);

    expect(markup).toContain("Create an agent first");
    expect(markup).toContain("disabled");
  });
});
