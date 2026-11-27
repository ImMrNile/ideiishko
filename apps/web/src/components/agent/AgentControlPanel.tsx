// FILE: AgentControlPanel.tsx
// Purpose: The agent-centric control surface: overview counters, the agent roster with
//          start/pause/resume/stop controls, the task queue with cancel, recent events, and
//          per-agent completion stats — all read from the in-process AgentManager.
// Layer: Agent UI component
// Exports: AgentControlPanel

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Separator } from "~/components/ui/separator";
import { StatusChip } from "~/components/ui/status-chip";
import { agentManager } from "~/lib/agentManager";
import { registerEnhancedTools } from "~/lib/enhancedTools";
import { useAgentTaskDispatcher } from "~/components/useAgentTaskDispatcher";
import { AgentBuilderDialog, type AgentBuilderConfig } from "./AgentBuilderDialog";
import { AgentProcessPanel } from "./AgentProcessPanel";
import { AgentToolsPanel } from "./AgentToolsPanel";
import { AgentVoicePanel } from "./AgentVoicePanel";
import {
  PlayIcon,
  PauseIcon,
  StopIcon,
  AddPlusIcon,
  CircleCheckIcon,
  TriangleAlertIcon,
  UsersIcon,
  ZapIcon,
  ClockIcon,
  UsageGaugeIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";
import type { Agent, AgentStatus, Task, TaskPriority, TaskStatus } from "~/types/agent";

type PanelTab = "agents" | "tasks" | "process" | "tools" | "voice" | "activity" | "performance";

/** Pending key for roster-level actions that are not tied to one agent row. */
const ROSTER_ACTION_PENDING_ID = "create-agent";

const TABS: ReadonlyArray<{ id: PanelTab; label: string }> = [
  { id: "agents", label: "Agents" },
  { id: "tasks", label: "Tasks" },
  { id: "process", label: "Process" },
  { id: "tools", label: "Tools" },
  { id: "voice", label: "Voice" },
  { id: "activity", label: "Activity" },
  { id: "performance", label: "Performance" },
];

const STATUS_PRESENTATION: Record<
  AgentStatus,
  { label: string; dot: string; tone: "success" | "info" | "failure" | "warning" | "neutral" }
> = {
  idle: { label: "Idle", dot: "bg-status-success", tone: "success" },
  busy: { label: "Busy", dot: "bg-status-open", tone: "info" },
  error: { label: "Error", dot: "bg-status-failure", tone: "failure" },
  paused: { label: "Paused", dot: "bg-warning", tone: "warning" },
  offline: { label: "Offline", dot: "bg-status-neutral", tone: "neutral" },
};

const PRIORITY_VARIANT: Record<TaskPriority, "destructive" | "default" | "secondary"> = {
  critical: "destructive",
  high: "destructive",
  medium: "default",
  low: "secondary",
};

const TASK_STATUS_VARIANT: Record<TaskStatus, "outline" | "success" | "error" | "warning"> = {
  pending: "outline",
  "in-progress": "outline",
  completed: "success",
  failed: "error",
  cancelled: "warning",
  blocked: "warning",
};

function percent(value: number): string {
  return `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
}

function seconds(value: number): string {
  return `${Math.round(value / 1000)}s`;
}

function StatCard({ label, value, icon }: { label: string; value: ReactNode; icon: ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-ui-sm text-muted-foreground">{label}</p>
          <p className="text-ui-lg font-semibold text-foreground">{value}</p>
        </div>
        <span aria-hidden className="shrink-0 text-muted-foreground [&_svg]:size-5">
          {icon}
        </span>
      </div>
    </div>
  );
}

function SectionCard({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card">
      {title ? (
        <header className="border-b border-border px-4 py-3">
          <h3 className="text-ui-lg font-medium text-foreground">{title}</h3>
        </header>
      ) : null}
      <div className="p-4">{children}</div>
    </section>
  );
}

function AgentStatusChip({ status }: { status: AgentStatus }) {
  const presentation = STATUS_PRESENTATION[status];
  return (
    <StatusChip
      variant="pill"
      className={cn("bg-muted text-foreground")}
      dotClassName={presentation.dot}
    >
      {presentation.label}
    </StatusChip>
  );
}

export function AgentControlPanel({ className }: { className?: string }) {
  const [agents, setAgents] = useState<Agent[]>(() => agentManager.getAllAgents());
  const [tasks, setTasks] = useState<Task[]>(() => agentManager.getAllTasks());
  const [events, setEvents] = useState(() => agentManager.getEvents(50));
  const [tab, setTab] = useState<PanelTab>("agents");
  const [builderOpen, setBuilderOpen] = useState(false);
  const [pendingAgentIds, setPendingAgentIds] = useState<ReadonlySet<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const { dispatch, status: dispatchStatus, threadId } = useAgentTaskDispatcher();

  useEffect(() => {
    // Idempotent: registering here keeps the manager's tool catalog in sync with
    // the surface that renders it, even if the module was imported lazily.
    registerEnhancedTools();
    const sync = () => {
      setAgents(agentManager.getAllAgents());
      setTasks(agentManager.getAllTasks());
      setEvents(agentManager.getEvents(50));
    };
    sync();
    const unsubscribeChange = agentManager.onChange(sync);
    const unsubscribeEvent = agentManager.onEvent(sync);
    return () => {
      unsubscribeChange();
      unsubscribeEvent();
    };
  }, []);

  const runAction = useCallback(async (agentId: string, action: () => Promise<void>) => {
    setActionError(null);
    setPendingAgentIds((current) => new Set(current).add(agentId));
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setPendingAgentIds((current) => {
        const next = new Set(current);
        next.delete(agentId);
        return next;
      });
    }
  }, []);

  const handleCreateAgent = useCallback(() => {
    setActionError(null);
    setBuilderOpen(true);
  }, []);

  const handleBuilderCreate = useCallback(
    async (config: AgentBuilderConfig) => {
      await runAction(ROSTER_ACTION_PENDING_ID, async () => {
        await agentManager.createAgent(config);
      });
    },
    [runAction],
  );

  const handleCreateTask = useCallback(() => {
    void runAction(ROSTER_ACTION_PENDING_ID, async () => {
      // Stays pending: no in-process executor runs agent tasks, so assigning it
      // here would show work that is not actually happening.
      await agentManager.createTask({
        title: "New analysis task",
        description: "Analyze the current project structure and report findings",
        type: "analysis",
        priority: "medium",
      });
    });
  }, [runAction]);

  const handleTaskCancel = useCallback(
    (taskId: string) => {
      void runAction(taskId, () => agentManager.cancelTask(taskId));
    },
    [runAction],
  );

  const agentNameById = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent.name])),
    [agents],
  );

  const activeAgents = agents.filter((agent) => agent.status === "busy");
  const completedTasks = tasks.filter((task) => task.status === "completed");
  const failedTasks = tasks.filter((task) => task.status === "failed");
  const averageSuccessRate =
    agents.length === 0
      ? 0
      : agents.reduce((sum, agent) => sum + agent.performance.successRate, 0) / agents.length;

  return (
    <div className={cn("flex flex-col gap-6", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-ui-xl font-semibold text-foreground">Agent Control Center</h2>
          <p className="text-ui-sm text-muted-foreground">Manage and monitor your agents</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={handleCreateAgent} size="sm">
            <AddPlusIcon aria-hidden />
            New Agent
          </Button>
          <Button onClick={handleCreateTask} size="sm" variant="outline">
            <AddPlusIcon aria-hidden />
            New Task
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!threadId || dispatchStatus === "dispatching"}
            onClick={() => void dispatch("review")}
          >
            Review project
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!threadId || dispatchStatus === "dispatching"}
            onClick={() => void dispatch("continue")}
          >
            Continue task
          </Button>
        </div>
      </div>

      {!threadId ? (
        <p className="text-ui-sm text-muted-foreground">
          Open this page from a chat to dispatch live orchestrator tasks.
        </p>
      ) : null}
      {dispatchStatus === "accepted" ? (
        <p role="status" className="text-ui-sm text-status-success">
          Task accepted by the orchestrator.
        </p>
      ) : dispatchStatus === "error" ? (
        <p role="alert" className="text-ui-sm text-destructive">
          Could not start the agent task.
        </p>
      ) : null}

      {actionError ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/8 px-3 py-2 text-ui-sm text-destructive"
        >
          {actionError}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Active agents" value={activeAgents.length} icon={<UsersIcon />} />
        <StatCard
          label="Completed tasks"
          value={completedTasks.length}
          icon={<CircleCheckIcon />}
        />
        <StatCard
          label="Success rate"
          value={percent(averageSuccessRate)}
          icon={<UsageGaugeIcon />}
        />
        <StatCard label="Failed tasks" value={failedTasks.length} icon={<TriangleAlertIcon />} />
      </div>

      <div
        role="tablist"
        aria-label="Agent control sections"
        className="flex flex-wrap gap-1 rounded-lg bg-muted/50 p-1"
      >
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            aria-controls={`agent-panel-${entry.id}`}
            id={`agent-tab-${entry.id}`}
            onClick={() => setTab(entry.id)}
            className={cn(
              "h-8 rounded-md px-3 text-ui font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === entry.id
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {tab === "agents" ? (
        <div
          role="tabpanel"
          id="agent-panel-agents"
          aria-labelledby="agent-tab-agents"
          className="flex flex-col gap-3"
        >
          {agents.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <UsersIcon />
                </EmptyMedia>
                <EmptyTitle>No agents yet</EmptyTitle>
                <EmptyDescription>Create your first agent to get started.</EmptyDescription>
              </EmptyHeader>
              <Button onClick={handleCreateAgent}>
                <AddPlusIcon aria-hidden />
                Create Agent
              </Button>
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {agents.map((agent) => {
                const pending = pendingAgentIds.has(agent.id);
                return (
                  <SectionCard key={agent.id}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-ui-lg font-medium text-foreground">
                          {agent.name}
                        </p>
                        <p className="text-ui-sm capitalize text-muted-foreground">{agent.type}</p>
                      </div>
                      <AgentStatusChip status={agent.status} />
                    </div>

                    {agent.currentTask ? (
                      <div className="mt-3 rounded-lg bg-[var(--color-background-button-secondary)] p-3">
                        <p className="text-ui-sm font-medium text-foreground">Current task</p>
                        <p className="truncate text-ui-sm text-muted-foreground">
                          {agent.currentTask.title}
                        </p>
                        <p className="mt-1 text-ui-xs capitalize text-muted-foreground">
                          {agent.currentTask.status}
                        </p>
                      </div>
                    ) : null}

                    <div className="mt-3 grid grid-cols-3 gap-3 text-center">
                      <div>
                        <p className="text-ui-lg font-semibold text-foreground">
                          {agent.performance.tasksCompleted}
                        </p>
                        <p className="text-ui-xs text-muted-foreground">Completed</p>
                      </div>
                      <div>
                        <p className="text-ui-lg font-semibold text-foreground">
                          {percent(agent.performance.successRate)}
                        </p>
                        <p className="text-ui-xs text-muted-foreground">Success</p>
                      </div>
                      <div>
                        <p className="text-ui-lg font-semibold text-foreground">
                          {seconds(agent.performance.averageTaskDuration)}
                        </p>
                        <p className="text-ui-xs text-muted-foreground">Avg time</p>
                      </div>
                    </div>

                    <Separator className="my-3" />

                    <div className="flex gap-2">
                      {agent.status === "offline" || agent.status === "error" ? (
                        <Button
                          size="sm"
                          disabled={pending}
                          onClick={() =>
                            void runAction(agent.id, () => agentManager.startAgent(agent.id))
                          }
                        >
                          <PlayIcon aria-hidden />
                          Start
                        </Button>
                      ) : null}
                      {agent.status === "idle" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() =>
                            void runAction(agent.id, () => agentManager.pauseAgent(agent.id))
                          }
                        >
                          <PauseIcon aria-hidden />
                          Pause
                        </Button>
                      ) : null}
                      {agent.status === "paused" ? (
                        <Button
                          size="sm"
                          disabled={pending}
                          onClick={() =>
                            void runAction(agent.id, () => agentManager.resumeAgent(agent.id))
                          }
                        >
                          <PlayIcon aria-hidden />
                          Resume
                        </Button>
                      ) : null}
                      {agent.status === "busy" || agent.status === "paused" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() =>
                            void runAction(agent.id, () => agentManager.stopAgent(agent.id))
                          }
                        >
                          <StopIcon aria-hidden />
                          Stop
                        </Button>
                      ) : null}
                    </div>
                  </SectionCard>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {tab === "tasks" ? (
        <div
          role="tabpanel"
          id="agent-panel-tasks"
          aria-labelledby="agent-tab-tasks"
          className="flex flex-col gap-3"
        >
          {tasks.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ZapIcon />
                </EmptyMedia>
                <EmptyTitle>No tasks yet</EmptyTitle>
                <EmptyDescription>Create a task to see it here.</EmptyDescription>
              </EmptyHeader>
              <Button onClick={handleCreateTask}>
                <AddPlusIcon aria-hidden />
                Create Task
              </Button>
            </Empty>
          ) : (
            tasks.map((task) => {
              const cancellable = task.status === "pending" || task.status === "in-progress";
              return (
                <SectionCard key={task.id}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex flex-wrap items-center gap-2">
                        <h4 className="truncate text-ui font-medium text-foreground">
                          {task.title}
                        </h4>
                        <Badge variant={PRIORITY_VARIANT[task.priority]} size="sm">
                          {task.priority}
                        </Badge>
                        <Badge variant={TASK_STATUS_VARIANT[task.status]} size="sm">
                          {task.status}
                        </Badge>
                      </div>
                      {task.description ? (
                        <p className="text-ui-sm text-muted-foreground">{task.description}</p>
                      ) : null}
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-ui-xs text-muted-foreground">
                        <span>Type: {task.type}</span>
                        <span>Created: {task.createdAt.toLocaleDateString()}</span>
                        {task.assignedAgentId ? (
                          <span>Agent: {agentNameById.get(task.assignedAgentId) ?? "unknown"}</span>
                        ) : null}
                      </div>
                    </div>
                    {cancellable ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={pendingAgentIds.has(task.id)}
                        onClick={() => handleTaskCancel(task.id)}
                      >
                        Cancel
                      </Button>
                    ) : null}
                  </div>
                </SectionCard>
              );
            })
          )}
        </div>
      ) : null}

      {tab === "process" ? (
        <div role="tabpanel" id="agent-panel-process" aria-labelledby="agent-tab-process">
          <SectionCard title="Agent process and schedules">
            <AgentProcessPanel agents={agents} />
          </SectionCard>
        </div>
      ) : null}

      {tab === "tools" ? (
        <div role="tabpanel" id="agent-panel-tools" aria-labelledby="agent-tab-tools">
          <SectionCard title="Agent tools">
            <AgentToolsPanel agents={agents} />
          </SectionCard>
        </div>
      ) : null}

      {tab === "voice" ? (
        <div role="tabpanel" id="agent-panel-voice" aria-labelledby="agent-tab-voice">
          <SectionCard title="Voice conversation">
            <AgentVoicePanel />
          </SectionCard>
        </div>
      ) : null}

      {tab === "activity" ? (
        <div role="tabpanel" id="agent-panel-activity" aria-labelledby="agent-tab-activity">
          <SectionCard title="Recent activity">
            <ScrollArea className="h-96">
              {events.length === 0 ? (
                <p className="text-ui-sm text-muted-foreground">No activity yet.</p>
              ) : (
                <ol className="flex flex-col gap-2 pr-3">
                  {events.map((event) => (
                    <li
                      key={event.id}
                      className="rounded-lg bg-[var(--color-background-button-secondary)] p-3"
                    >
                      <p className="text-ui-sm font-medium capitalize text-foreground">
                        {event.type.replaceAll("-", " ")}
                      </p>
                      <p className="text-ui-xs text-muted-foreground">
                        {event.timestamp.toLocaleString()}
                      </p>
                      {event.agentId ? (
                        <p className="text-ui-xs text-muted-foreground">
                          Agent: {agentNameById.get(event.agentId) ?? event.agentId}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </ScrollArea>
          </SectionCard>
        </div>
      ) : null}

      {tab === "performance" ? (
        <div
          role="tabpanel"
          id="agent-panel-performance"
          aria-labelledby="agent-tab-performance"
          className="grid grid-cols-1 gap-3 lg:grid-cols-2"
        >
          {agents.length === 0 ? (
            <p className="text-ui-sm text-muted-foreground">No agents to report on yet.</p>
          ) : (
            agents.map((agent) => (
              <SectionCard key={agent.id} title={`${agent.name} performance`}>
                <div className="space-y-3">
                  <div>
                    <div className="flex justify-between text-ui-sm">
                      <span className="text-muted-foreground">Success rate</span>
                      <span className="text-foreground">
                        {percent(agent.performance.successRate)}
                      </span>
                    </div>
                    <div
                      className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted"
                      role="progressbar"
                      aria-label={`${agent.name} success rate`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(agent.performance.successRate * 100)}
                    >
                      <div
                        className="h-full rounded-full bg-status-success"
                        style={{
                          width: `${Math.min(100, Math.max(0, agent.performance.successRate * 100))}%`,
                        }}
                      />
                    </div>
                  </div>

                  <Separator />

                  <div className="grid grid-cols-2 gap-3 text-ui-sm">
                    <div>
                      <p className="text-muted-foreground">Total tasks</p>
                      <p className="text-foreground">{agent.performance.tasksCompleted}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Failed tasks</p>
                      <p className="text-foreground">{agent.performance.tasksFailed}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Avg duration</p>
                      <p className="text-foreground">
                        {seconds(agent.performance.averageTaskDuration)}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Status</p>
                      <p className="text-foreground capitalize">{agent.status}</p>
                    </div>
                  </div>

                  <p className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
                    <ClockIcon aria-hidden />
                    Last active {agent.lastActiveAt.toLocaleString()}
                  </p>
                </div>
              </SectionCard>
            ))
          )}
        </div>
      ) : null}

      <AgentBuilderDialog
        open={builderOpen}
        onOpenChange={setBuilderOpen}
        onCreate={handleBuilderCreate}
      />
    </div>
  );
}
