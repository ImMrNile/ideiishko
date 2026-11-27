// FILE: AgentToolsPanel.tsx
// Purpose: Inspect and execute registered agent tools through the real host boundaries.
// Layer: Agent UI component

import { useEffect, useMemo, useState } from "react";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { agentManager } from "~/lib/agentManager";
import type { Agent, AgentTool, ToolResult } from "~/types/agent";

function exampleParams(tool: AgentTool | undefined): string {
  if (!tool) return "{}";
  switch (tool.id) {
    case "batch-file-operations":
      return JSON.stringify(
        {
          cwd: "/path/to/project",
          operation: "read",
          files: ["package.json"],
        },
        null,
        2,
      );
    case "code-analysis":
      return JSON.stringify({ cwd: "/path/to/project", analysisType: "structure" }, null, 2);
    case "smart-search":
      return JSON.stringify(
        { cwd: "/path/to/project", query: "agentManager", searchType: "content", limit: 20 },
        null,
        2,
      );
    case "project-analyzer":
      return JSON.stringify({ cwd: "/path/to/project", analysisDepth: "medium" }, null, 2);
    case "media-generation":
      return JSON.stringify({ operation: "list-models" }, null, 2);
    case "agent-communication":
      return JSON.stringify(
        { channel: "whatsapp", recipient: "+15551234567", task: "Confirm the requirements" },
        null,
        2,
      );
    case "media-processing":
      return JSON.stringify({ operation: "convert", input: { path: "input.mp4" } }, null, 2);
    case "test-generation":
      return JSON.stringify({ targetFiles: ["src/example.ts"] }, null, 2);
    default:
      return "{}";
  }
}

export function AgentToolsPanel({ agents }: { agents: readonly Agent[] }) {
  const tools = agentManager.getTools();
  const [selectedToolId, setSelectedToolId] = useState(() => tools[0]?.id ?? "");
  const [selectedAgentId, setSelectedAgentId] = useState(() => agents[0]?.id ?? "");
  const [paramsText, setParamsText] = useState(() => exampleParams(tools[0]));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);
  const [cacheMode, setCacheModeState] = useState(agentManager.runtime.getCacheMode());
  const [cacheOutcome, setCacheOutcome] = useState<"hit" | "miss" | "bypassed" | null>(null);
  const cacheStats = agentManager.runtime.getCacheStats();

  const selectedTool = useMemo(
    () => tools.find((tool) => tool.id === selectedToolId) ?? tools[0],
    [selectedToolId, tools],
  );

  useEffect(() => {
    if (!tools.some((tool) => tool.id === selectedToolId)) {
      setSelectedToolId(tools[0]?.id ?? "");
      setParamsText(exampleParams(tools[0]));
    }
  }, [selectedToolId, tools]);

  useEffect(() => {
    if (!agents.some((agent) => agent.id === selectedAgentId)) {
      setSelectedAgentId(agents[0]?.id ?? "");
    }
  }, [agents, selectedAgentId]);

  const execute = async () => {
    if (!selectedTool || !selectedAgentId || pending) return;
    setError(null);
    setResult(null);
    setCacheOutcome(null);
    let params: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(paramsText);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("Parameters must be a JSON object");
      }
      params = parsed as Record<string, unknown>;
    } catch (parseError) {
      setError(parseError instanceof Error ? parseError.message : String(parseError));
      return;
    }

    const hitsBefore = agentManager.runtime.getCacheStats().hits;
    setPending(true);
    try {
      const approvalToken = selectedTool.requiresApproval
        ? agentManager.approveToolExecution(selectedAgentId, selectedTool.id)
        : undefined;
      const nextResult = await agentManager.executeTool(
        selectedTool.id,
        params,
        selectedAgentId,
        approvalToken === undefined ? {} : { approvalToken },
      );
      setResult(nextResult);
      setCacheOutcome(
        agentManager.runtime.getCacheStats().hits > hitsBefore
          ? "hit"
          : cacheMode === "auto"
            ? "miss"
            : "bypassed",
      );
    } catch (executeError) {
      setError(executeError instanceof Error ? executeError.message : String(executeError));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 lg:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-ui-sm font-medium text-foreground">
          Tool
          <select
            className="h-9 rounded-md border border-border bg-background px-3 text-ui"
            value={selectedTool?.id ?? ""}
            onChange={(event) => {
              const nextTool = tools.find((tool) => tool.id === event.target.value);
              setSelectedToolId(event.target.value);
              setParamsText(exampleParams(nextTool));
              setResult(null);
              setError(null);
            }}
          >
            {tools.map((tool) => (
              <option key={tool.id} value={tool.id}>
                {tool.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-ui-sm font-medium text-foreground">
          Agent identity
          <select
            className="h-9 rounded-md border border-border bg-background px-3 text-ui"
            value={selectedAgentId}
            onChange={(event) => setSelectedAgentId(event.target.value)}
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {selectedTool ? (
        <div className="rounded-lg border border-border p-3">
          <p className="text-ui-sm text-muted-foreground">{selectedTool.description}</p>
          <p className="mt-1 text-ui-xs capitalize text-muted-foreground">
            {selectedTool.category}
            {selectedTool.requiredPermissions?.length
              ? ` · Requires ${selectedTool.requiredPermissions.join(", ")}`
              : " · No special permissions"}
          </p>
        </div>
      ) : null}

      <label className="flex flex-col gap-1.5 text-ui-sm font-medium text-foreground">
        Parameters (JSON)
        <Textarea
          value={paramsText}
          onChange={(event) => setParamsText(event.target.value)}
          className="min-h-40 font-chat-code"
          spellCheck={false}
        />
      </label>

      {agents.length === 0 ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          Create an agent first. Tool execution records permissions and audit events against that
          agent identity.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3">
        <label className="flex items-center gap-2 text-ui-sm font-medium">
          Tool result cache
          <select
            className="h-8 rounded-md border border-border bg-background px-2"
            value={cacheMode}
            onChange={(event) => {
              const mode = event.target.value as typeof cacheMode;
              agentManager.runtime.setCacheMode(mode);
              setCacheModeState(mode);
              setCacheOutcome(null);
            }}
          >
            <option value="auto">Auto (60s TTL)</option>
            <option value="off">Off</option>
            <option value="refresh">Refresh</option>
          </select>
        </label>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            agentManager.runtime.clearCache();
            setCacheOutcome(null);
          }}
        >
          Clear cache
        </Button>
        <span className="text-ui-xs text-muted-foreground">
          {cacheStats.entries} entries · {cacheStats.hits} hits · {cacheStats.misses} misses
        </span>
        {cacheOutcome ? (
          <span className="text-ui-xs capitalize text-muted-foreground">Cache {cacheOutcome}</span>
        ) : null}
      </div>

      <div>
        <Button
          onClick={() => void execute()}
          disabled={!selectedTool || !selectedAgentId || pending}
        >
          {pending ? "Running…" : selectedTool?.requiresApproval ? "Approve & Run" : "Run tool"}
        </Button>
      </div>

      {result ? (
        <div
          role="status"
          className="rounded-lg border border-border bg-muted/30 p-3"
          data-result={result.success ? "success" : result.unsupported ? "unsupported" : "error"}
        >
          <p className="text-ui-sm font-medium text-foreground">
            {result.success
              ? "Completed"
              : result.unsupported
                ? "Not supported by this host"
                : "Failed"}
          </p>
          {result.error ? <p className="mt-1 text-ui-sm text-destructive">{result.error}</p> : null}
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words font-chat-code text-ui-xs text-muted-foreground">
            {JSON.stringify(result.data ?? result, null, 2)}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
