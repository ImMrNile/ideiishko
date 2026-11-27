// FILE: agentRuntimeState.ts
// Purpose: Durable agent process context, schedules, and bounded read-only tool cache.
// Layer: Agent runtime state (no provider execution claims)

import type { Task, ToolParams, ToolResult } from "~/types/agent";

export type AgentProcessStepStatus = "done" | "doing" | "todo";
export interface AgentProcessStep {
  id: string;
  text: string;
  status: AgentProcessStepStatus;
  updatedAt: string;
}
export interface AgentProcessContext {
  agentId: string;
  initialGoal: string;
  currentGoal: string;
  steps: AgentProcessStep[];
  updatedAt: string;
}
export interface AgentSchedule {
  id: string;
  agentId: string;
  prompt: string;
  intervalMinutes: number;
  enabled: boolean;
  createdAt: string;
  nextRunAt: string;
  lastRunAt?: string | undefined;
}
export type AgentToolCacheMode = "auto" | "off" | "refresh";
export interface AgentToolCacheStats {
  entries: number;
  hits: number;
  misses: number;
  writes: number;
}

interface PersistedRuntime {
  version: 1;
  processes: Record<string, AgentProcessContext>;
  schedules: AgentSchedule[];
}
interface CacheEntry {
  value: ToolResult;
  expiresAt: number;
  lastUsed: number;
}

const STORAGE_KEY = "iishko:agent-runtime:v1";
const MAX_SCHEDULES_PER_AGENT = 10;
const MAX_STEPS = 100;
const MAX_CACHE_ENTRIES = 50;
const CACHE_TTL_MS = 60_000;
const CACHEABLE_TOOLS = new Set(["code-analysis", "smart-search", "project-analyzer"]);

function text(value: unknown, max = 4_000): string {
  return typeof value === "string"
    ? value
        .replace(/sk-[a-z0-9-]{12,}/giu, "[redacted]")
        .replace(/bearer\s+[a-z0-9._-]+/giu, "Bearer [redacted]")
        .trim()
        .slice(0, max)
    : "";
}
function id(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `runtime-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}
function clone<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
function status(value: unknown): AgentProcessStepStatus {
  return value === "done" || value === "doing" ? value : "todo";
}

export class AgentRuntimeState {
  private processes = new Map<string, AgentProcessContext>();
  private schedules = new Map<string, AgentSchedule>();
  private cache = new Map<string, CacheEntry>();
  private cacheMode: AgentToolCacheMode = "auto";
  private cacheStats = { hits: 0, misses: 0, writes: 0 };
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(
    private readonly options: {
      onChange: () => void;
      enqueue: (config: { agentId: string; prompt: string; scheduleId: string }) => Promise<Task>;
      storage?: Storage | null;
    },
  ) {
    this.restore();
    this.timer = setInterval(() => void this.tick(), 1_000);
  }

  private storage(): Storage | null {
    if (this.options.storage !== undefined) return this.options.storage;
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  }

  private restore(): void {
    try {
      const raw = this.storage()?.getItem(STORAGE_KEY);
      if (!raw || raw.length > 512_000) return;
      const parsed = JSON.parse(raw) as Partial<PersistedRuntime>;
      if (parsed.version !== 1) return;
      for (const candidate of Object.values(parsed.processes ?? {})) {
        if (!candidate || typeof candidate.agentId !== "string") continue;
        this.processes.set(candidate.agentId, {
          agentId: candidate.agentId,
          initialGoal: text(candidate.initialGoal),
          currentGoal: text(candidate.currentGoal),
          updatedAt: candidate.updatedAt || new Date().toISOString(),
          steps: (candidate.steps ?? []).slice(0, MAX_STEPS).map((step) => ({
            id: text(step.id, 128) || id(),
            text: text(step.text, 1_000),
            status: status(step.status),
            updatedAt: step.updatedAt || new Date().toISOString(),
          })),
        });
      }
      const now = Date.now();
      for (const candidate of parsed.schedules ?? []) {
        if (
          !candidate ||
          typeof candidate.id !== "string" ||
          typeof candidate.agentId !== "string"
        ) {
          continue;
        }
        const intervalMinutes = Math.max(
          1,
          Math.min(1_440, Math.floor(Number(candidate.intervalMinutes) || 15)),
        );
        const next = Number(new Date(candidate.nextRunAt).getTime());
        this.schedules.set(candidate.id, {
          id: candidate.id,
          agentId: candidate.agentId,
          prompt: text(candidate.prompt),
          intervalMinutes,
          enabled: candidate.enabled === true,
          createdAt: candidate.createdAt || new Date().toISOString(),
          // A missed schedule gets one catch-up tick, never an interval replay storm.
          nextRunAt: new Date(
            candidate.enabled && Number.isFinite(next) && next > now
              ? next
              : now + (candidate.enabled ? 1_000 : intervalMinutes * 60_000),
          ).toISOString(),
          ...(candidate.lastRunAt ? { lastRunAt: candidate.lastRunAt } : {}),
        });
      }
    } catch {
      this.processes.clear();
      this.schedules.clear();
    }
  }

  private persist(): void {
    if (this.disposed) return;
    const value: PersistedRuntime = {
      version: 1,
      processes: Object.fromEntries(this.processes),
      schedules: [...this.schedules.values()],
    };
    try {
      this.storage()?.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
      // Storage quota/privacy errors do not stop in-memory operation.
    }
    this.options.onChange();
  }

  updateProcess(
    agentId: string,
    patch: Partial<Pick<AgentProcessContext, "initialGoal" | "currentGoal">>,
  ): AgentProcessContext {
    const previous = this.processes.get(agentId);
    const next: AgentProcessContext = {
      agentId,
      initialGoal:
        patch.initialGoal !== undefined ? text(patch.initialGoal) : (previous?.initialGoal ?? ""),
      currentGoal:
        patch.currentGoal !== undefined ? text(patch.currentGoal) : (previous?.currentGoal ?? ""),
      steps: previous?.steps ?? [],
      updatedAt: new Date().toISOString(),
    };
    this.processes.set(agentId, next);
    this.persist();
    return next;
  }

  addProcessStep(agentId: string, stepText: string): AgentProcessStep {
    const value = text(stepText, 1_000);
    if (!value) throw new Error("Process step must not be empty");
    const context = this.updateProcess(agentId, {});
    if (context.steps.length >= MAX_STEPS) throw new Error("Process step limit reached");
    const step = {
      id: id(),
      text: value,
      status: "todo" as const,
      updatedAt: new Date().toISOString(),
    };
    this.processes.set(agentId, {
      ...context,
      steps: [...context.steps, step],
      updatedAt: step.updatedAt,
    });
    this.persist();
    return step;
  }

  setProcessStepStatus(agentId: string, stepId: string, nextStatus: AgentProcessStepStatus): void {
    const context = this.processes.get(agentId);
    if (!context) return;
    this.processes.set(agentId, {
      ...context,
      steps: context.steps.map((step) =>
        step.id === stepId
          ? { ...step, status: nextStatus, updatedAt: new Date().toISOString() }
          : step,
      ),
      updatedAt: new Date().toISOString(),
    });
    this.persist();
  }

  getProcess(agentId: string): AgentProcessContext {
    return (
      this.processes.get(agentId) ?? {
        agentId,
        initialGoal: "",
        currentGoal: "",
        steps: [],
        updatedAt: new Date().toISOString(),
      }
    );
  }

  getProcessMarkdown(agentId: string): string {
    const context = this.getProcess(agentId);
    const schedules = this.getSchedules(agentId);
    return [
      "# Agent process",
      "",
      `Agent: ${context.agentId}`,
      `Updated: ${context.updatedAt}`,
      "",
      "## Initial goal",
      context.initialGoal || "Not set",
      "",
      "## Current goal",
      context.currentGoal || "Not set",
      "",
      "## Steps",
      ...(context.steps.length
        ? context.steps.map((step) => `- [${step.status}] ${step.text} (${step.updatedAt})`)
        : ["- [todo] No steps recorded"]),
      "",
      "## Scheduled tasks",
      ...(schedules.length
        ? schedules.map(
            (schedule) =>
              `- [${schedule.enabled ? "enabled" : "disabled"}] every ${schedule.intervalMinutes}m: ${schedule.prompt} (next ${schedule.nextRunAt})`,
          )
        : ["- None"]),
      "",
    ].join("\n");
  }

  createSchedule(agentId: string, prompt: string, intervalMinutes: number): AgentSchedule {
    const value = text(prompt);
    if (!value) throw new Error("Schedule prompt must not be empty");
    if (this.getSchedules(agentId).length >= MAX_SCHEDULES_PER_AGENT) {
      throw new Error("Schedule limit reached for this agent");
    }
    const interval = Math.max(1, Math.min(1_440, Math.floor(intervalMinutes)));
    const schedule: AgentSchedule = {
      id: id(),
      agentId,
      prompt: value,
      intervalMinutes: interval,
      enabled: true,
      createdAt: new Date().toISOString(),
      nextRunAt: new Date(Date.now() + interval * 60_000).toISOString(),
    };
    this.schedules.set(schedule.id, schedule);
    this.persist();
    return schedule;
  }

  setScheduleEnabled(scheduleId: string, enabled: boolean): void {
    const schedule = this.schedules.get(scheduleId);
    if (!schedule) return;
    this.schedules.set(scheduleId, {
      ...schedule,
      enabled,
      nextRunAt: new Date(
        Date.now() + (enabled ? schedule.intervalMinutes * 60_000 : 0),
      ).toISOString(),
    });
    this.persist();
  }

  deleteSchedule(scheduleId: string): void {
    this.schedules.delete(scheduleId);
    this.persist();
  }

  getSchedules(agentId?: string): AgentSchedule[] {
    return [...this.schedules.values()].filter(
      (schedule) => !agentId || schedule.agentId === agentId,
    );
  }

  private async tick(): Promise<void> {
    if (this.disposed || (typeof document !== "undefined" && document.hidden)) return;
    const now = Date.now();
    for (const schedule of this.schedules.values()) {
      if (!schedule.enabled || Number(new Date(schedule.nextRunAt).getTime()) > now) continue;
      const nextRunAt = new Date(now + schedule.intervalMinutes * 60_000).toISOString();
      this.schedules.set(schedule.id, {
        ...schedule,
        lastRunAt: new Date(now).toISOString(),
        nextRunAt,
      });
      this.persist();
      try {
        await this.options.enqueue({
          agentId: schedule.agentId,
          prompt: schedule.prompt,
          scheduleId: schedule.id,
        });
      } catch {
        // Queue failures stay visible as an unexecuted timestamp, never as success.
      }
    }
  }

  setCacheMode(mode: AgentToolCacheMode): void {
    this.cacheMode = mode;
    if (mode === "off") this.cache.clear();
    this.options.onChange();
  }
  getCacheMode(): AgentToolCacheMode {
    return this.cacheMode;
  }
  clearCache(): void {
    this.cache.clear();
    this.options.onChange();
  }
  getCacheStats(): AgentToolCacheStats {
    return { entries: this.cache.size, ...this.cacheStats };
  }

  getCachedToolResult(toolId: string, agentId: string, params: ToolParams): ToolResult | null {
    if (this.cacheMode !== "auto" || !CACHEABLE_TOOLS.has(toolId)) return null;
    const key = `${toolId}:${agentId}:${stable(params)}`;
    const entry = this.cache.get(key);
    if (!entry) {
      this.cacheStats.misses += 1;
      return null;
    }
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      this.cacheStats.misses += 1;
      return null;
    }
    entry.lastUsed = Date.now();
    this.cacheStats.hits += 1;
    return clone(entry.value);
  }

  storeToolResult(toolId: string, agentId: string, params: ToolParams, result: ToolResult): void {
    if (
      this.cacheMode === "off" ||
      !CACHEABLE_TOOLS.has(toolId) ||
      !result.success ||
      result.unsupported
    ) {
      return;
    }
    const key = `${toolId}:${agentId}:${stable(params)}`;
    this.cache.set(key, {
      value: clone(result),
      expiresAt: Date.now() + CACHE_TTL_MS,
      lastUsed: Date.now(),
    });
    this.cacheStats.writes += 1;
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = [...this.cache.entries()].sort(
        ([, left], [, right]) => left.lastUsed - right.lastUsed,
      )[0];
      if (!oldest) break;
      this.cache.delete(oldest[0]);
    }
  }

  invalidateAfterMutation(): void {
    this.cache.clear();
  }

  dispose(options: { clearStorage?: boolean } = {}): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cache.clear();
    this.processes.clear();
    this.schedules.clear();
    if (options.clearStorage !== false) {
      try {
        this.storage()?.removeItem(STORAGE_KEY);
      } catch {
        // Ignore storage teardown failures.
      }
    }
  }
}
