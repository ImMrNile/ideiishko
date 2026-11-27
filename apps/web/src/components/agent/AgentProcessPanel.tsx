// FILE: AgentProcessPanel.tsx
// Purpose: Edit durable goals/steps, export process.md, and manage agent-created schedules.
// Layer: Agent process UI

import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { agentManager } from "~/lib/agentManager";
import type { AgentProcessStepStatus } from "~/lib/agentRuntimeState";
import type { Agent } from "~/types/agent";

export function AgentProcessPanel({ agents }: { agents: readonly Agent[] }) {
  const [agentId, setAgentId] = useState(() => agents[0]?.id ?? "");
  const [initialGoal, setInitialGoal] = useState("");
  const [currentGoal, setCurrentGoal] = useState("");
  const [step, setStep] = useState("");
  const [prompt, setPrompt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState(15);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!agents.some((agent) => agent.id === agentId)) setAgentId(agents[0]?.id ?? "");
  }, [agentId, agents]);

  useEffect(() => {
    if (!agentId) return;
    const process = agentManager.runtime.getProcess(agentId);
    setInitialGoal(process.initialGoal);
    setCurrentGoal(process.currentGoal);
  }, [agentId]);

  const process = agentId ? agentManager.runtime.getProcess(agentId) : null;
  const schedules = agentId ? agentManager.runtime.getSchedules(agentId) : [];

  const saveGoals = () => {
    if (!agentId) return;
    agentManager.runtime.updateProcess(agentId, { initialGoal, currentGoal });
  };
  const addStep = () => {
    if (!agentId || !step.trim()) return;
    try {
      agentManager.runtime.addProcessStep(agentId, step);
      setStep("");
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const addSchedule = () => {
    if (!agentId || !prompt.trim()) return;
    try {
      agentManager.runtime.createSchedule(agentId, prompt, intervalMinutes);
      setPrompt("");
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const download = () => {
    if (!agentId) return;
    const blob = new Blob([agentManager.runtime.getProcessMarkdown(agentId)], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${agentId}-process.md`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <div className="flex flex-col gap-5">
      <label className="flex max-w-md flex-col gap-1.5 text-ui-sm font-medium">
        Agent
        <select
          className="h-9 rounded-md border border-border bg-background px-3 text-ui"
          value={agentId}
          onChange={(event) => setAgentId(event.target.value)}
        >
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </select>
      </label>
      {!agentId ? <p className="text-ui-sm text-muted-foreground">Create an agent first.</p> : null}

      {agentId && process ? (
        <>
          <div className="grid gap-3 lg:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
              Initial goal
              <Textarea
                value={initialGoal}
                onChange={(event) => setInitialGoal(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
              Current goal
              <Textarea
                value={currentGoal}
                onChange={(event) => setCurrentGoal(event.target.value)}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={saveGoals}>
              Save goals
            </Button>
            <Button size="sm" variant="outline" onClick={download}>
              Download process.md
            </Button>
          </div>

          <div className="rounded-lg border border-border p-3">
            <h3 className="text-ui-sm font-semibold">Done / doing / not done</h3>
            <div className="mt-3 flex flex-col gap-2">
              {process.steps.map((item) => (
                <div key={item.id} className="flex flex-wrap items-center gap-2 text-ui-sm">
                  <select
                    aria-label={`Status for ${item.text}`}
                    className="h-8 rounded-md border border-border bg-background px-2"
                    value={item.status}
                    onChange={(event) =>
                      agentManager.runtime.setProcessStepStatus(
                        agentId,
                        item.id,
                        event.target.value as AgentProcessStepStatus,
                      )
                    }
                  >
                    <option value="done">done</option>
                    <option value="doing">doing</option>
                    <option value="todo">todo</option>
                  </select>
                  <span>{item.text}</span>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Input
                aria-label="New process step"
                value={step}
                onChange={(event) => setStep(event.target.value)}
                placeholder="What was done or remains?"
              />
              <Button size="sm" variant="outline" onClick={addStep}>
                Add step
              </Button>
            </div>
          </div>

          <div className="rounded-lg border border-border p-3">
            <h3 className="text-ui-sm font-semibold">Agent-created cron tasks</h3>
            <p className="mt-1 text-ui-xs text-muted-foreground">
              Minimum 1 minute. A missed schedule queues once; tasks wait for a real executor.
            </p>
            <Textarea
              aria-label="Schedule prompt"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Review progress and queue the next concrete step"
              className="mt-3"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select
                aria-label="Schedule interval"
                className="h-9 rounded-md border border-border bg-background px-3"
                value={intervalMinutes}
                onChange={(event) => setIntervalMinutes(Number(event.target.value))}
              >
                {[1, 5, 15, 30, 60].map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} minutes
                  </option>
                ))}
              </select>
              <Button size="sm" onClick={addSchedule}>
                Create schedule
              </Button>
            </div>
            <div className="mt-3 flex flex-col gap-2">
              {schedules.map((schedule) => (
                <div key={schedule.id} className="flex flex-wrap items-center gap-2 text-ui-sm">
                  <input
                    aria-label={`Enable schedule ${schedule.prompt}`}
                    type="checkbox"
                    checked={schedule.enabled}
                    onChange={(event) =>
                      agentManager.runtime.setScheduleEnabled(schedule.id, event.target.checked)
                    }
                  />
                  <span>
                    Every {schedule.intervalMinutes}m · {schedule.prompt}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => agentManager.runtime.deleteSchedule(schedule.id)}
                  >
                    Delete
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <pre className="max-h-96 overflow-auto rounded-lg bg-muted/30 p-3 whitespace-pre-wrap font-chat-code text-ui-xs">
            {agentManager.runtime.getProcessMarkdown(agentId)}
          </pre>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
