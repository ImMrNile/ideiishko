import type {
  Agent,
  AgentCapability,
  AgentEvent,
  AgentMessage,
  AgentPermissions,
  AgentTool,
  AgentWorkspace,
  EventType,
  ProjectContext,
  Task,
  ToolParams,
  ToolResult,
} from "~/types/agent";
import { AgentRuntimeState } from "./agentRuntimeState";

/**
 * Central Agent Manager - coordinates agent lifecycle, task management, tool
 * execution and messaging for the agent-centric surfaces.
 *
 * The manager is pure client state: it never claims to reach the filesystem or
 * a provider on its own. Tools either use the native/server boundary injected by
 * their implementation or report `unsupported`, and subscriptions return their
 * own disposer so React effects cannot leak listeners.
 */

const MAX_EVENTS = 1_000;
const MAX_MESSAGES = 1_000;

/** One-shot authorization for a tool that declares `requiresApproval`. */
interface ToolApproval {
  token: string;
  agentId: string;
  toolId: string;
}

function createId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  // Deterministic-enough fallback for environments without WebCrypto.
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function elapsedMs(startedAt: Date | undefined): number {
  return startedAt ? Math.max(0, Date.now() - startedAt.getTime()) : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class AgentManager {
  private readonly agents = new Map<string, Agent>();
  private readonly tasks = new Map<string, Task>();
  private readonly workspaces = new Map<string, AgentWorkspace>();
  private readonly tools = new Map<string, AgentTool>();
  private messages: AgentMessage[] = [];
  private events: AgentEvent[] = [];
  private projectContext: ProjectContext | null = null;
  private readonly approvals = new Map<string, ToolApproval>();

  private readonly eventListeners = new Set<(event: AgentEvent) => void>();
  private readonly messageListeners = new Set<(message: AgentMessage) => void>();
  private readonly contextListeners = new Set<(context: ProjectContext) => void>();
  private readonly changeListeners = new Set<() => void>();
  readonly runtime: AgentRuntimeState;

  constructor() {
    this.runtime = new AgentRuntimeState({
      onChange: () => this.emitChange(),
      enqueue: async ({ agentId, prompt, scheduleId }) => {
        const task = await this.createTask({
          title: "Scheduled agent task",
          description: prompt,
        });
        this.emitEvent("scheduled-task-queued", { agentId, scheduleId, taskId: task.id });
        return task;
      },
    });
  }

  // --- Subscriptions -----------------------------------------------------

  /** Subscribes to every emitted agent event. Returns an unsubscribe function. */
  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onMessage(listener: (message: AgentMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  onContext(listener: (context: ProjectContext) => void): () => void {
    this.contextListeners.add(listener);
    return () => {
      this.contextListeners.delete(listener);
    };
  }

  /** Subscribes to store-level changes (agent/task/tool registration). */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /** Drops every subscription, approval, and stored record. */
  dispose(): void {
    this.runtime.dispose();
    this.agents.clear();
    this.tasks.clear();
    this.workspaces.clear();
    this.tools.clear();
    this.approvals.clear();
    this.messages = [];
    this.events = [];
    this.projectContext = null;
    this.eventListeners.clear();
    this.messageListeners.clear();
    this.contextListeners.clear();
    this.changeListeners.clear();
  }

  // --- Agent lifecycle ---------------------------------------------------

  async createAgent(config: Partial<Agent> = {}): Promise<Agent> {
    const name = config.name?.trim();
    if (config.name !== undefined && !name) {
      throw new Error("Agent name must not be empty");
    }

    const agent: Agent = {
      id: config.id?.trim() || createId(),
      name: name || `Agent-${this.agents.size + 1}`,
      type: config.type ?? "custom",
      status: config.status ?? "idle",
      capabilities: config.capabilities ?? [],
      performance: config.performance ?? {
        tasksCompleted: 0,
        tasksSuccessful: 0,
        tasksFailed: 0,
        averageTaskDuration: 0,
        successRate: 0,
      },
      permissions: config.permissions ?? this.getDefaultPermissions(),
      createdAt: new Date(),
      lastActiveAt: new Date(),
    };

    if (this.agents.has(agent.id)) {
      throw new Error(`Agent ${agent.id} already exists`);
    }

    this.agents.set(agent.id, agent);
    this.emitEvent("agent-created", { agentId: agent.id });
    this.emitChange();
    return agent;
  }

  async startAgent(agentId: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    if (agent.status === "busy") return;

    agent.status = agent.currentTask ? "busy" : "idle";
    agent.lastActiveAt = new Date();
    this.emitEvent("agent-started", { agentId });
    this.emitChange();
  }

  async stopAgent(agentId: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    const current = agent.currentTask;

    if (current && current.status === "in-progress") {
      await this.cancelTask(current.id);
    }
    agent.currentTask = undefined;
    agent.status = "offline";
    agent.lastActiveAt = new Date();
    this.emitEvent("agent-stopped", { agentId });
    this.emitChange();
  }

  async pauseAgent(agentId: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    if (agent.status !== "idle" && agent.status !== "busy") {
      throw new Error(`Agent ${agent.id} cannot be paused from ${agent.status}`);
    }
    agent.status = "paused";
    this.emitEvent("agent-paused", { agentId });
    this.emitChange();
  }

  async resumeAgent(agentId: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    if (agent.status !== "paused") {
      throw new Error(`Agent ${agent.id} is not paused`);
    }
    agent.status = agent.currentTask ? "busy" : "idle";
    agent.lastActiveAt = new Date();
    this.emitEvent("agent-resumed", { agentId });
    this.emitChange();
  }

  // --- Task management ---------------------------------------------------

  async createTask(config: Partial<Task> = {}): Promise<Task> {
    const task: Task = {
      id: config.id?.trim() || createId(),
      title: config.title?.trim() || "Untitled Task",
      description: config.description ?? "",
      type: config.type ?? "analysis",
      priority: config.priority ?? "medium",
      status: "pending",
      dependencies: config.dependencies ?? [],
      createdAt: new Date(),
    };

    if (config.estimatedDuration !== undefined) {
      task.estimatedDuration = config.estimatedDuration;
    }
    if (this.tasks.has(task.id)) {
      throw new Error(`Task ${task.id} already exists`);
    }

    this.tasks.set(task.id, task);
    this.emitChange();
    return task;
  }

  async assignTask(taskId: string, agentId?: string): Promise<void> {
    const task = this.requireTask(taskId);
    if (task.status !== "pending" && task.status !== "blocked") {
      throw new Error(`Task ${task.id} is ${task.status} and cannot be assigned`);
    }

    const targetAgent = agentId
      ? this.requireAgent(agentId)
      : await this.findBestAgentForTask(task);

    if (targetAgent.status !== "idle") {
      throw new Error(`Agent ${targetAgent.id} is not available (${targetAgent.status})`);
    }

    const pendingDependencies = task.dependencies.filter((dependencyId) => {
      const dependency = this.tasks.get(dependencyId);
      return !dependency || dependency.status !== "completed";
    });
    if (pendingDependencies.length > 0) {
      task.status = "blocked";
      this.emitChange();
      throw new Error(`Task blocked by dependencies: ${pendingDependencies.join(", ")}`);
    }

    task.assignedAgentId = targetAgent.id;
    task.status = "in-progress";
    task.startedAt = new Date();

    targetAgent.currentTask = task;
    targetAgent.status = "busy";
    targetAgent.lastActiveAt = new Date();

    this.emitEvent("task-assigned", { taskId, agentId: targetAgent.id });
    this.emitEvent("task-started", { taskId, agentId: targetAgent.id });
    this.emitChange();
  }

  async completeTask(taskId: string, output?: string): Promise<void> {
    const task = this.requireTask(taskId);
    if (task.status !== "in-progress") {
      throw new Error(`Task ${task.id} is ${task.status} and cannot be completed`);
    }

    const agent = task.assignedAgentId ? this.agents.get(task.assignedAgentId) : undefined;
    const duration = elapsedMs(task.startedAt);

    task.status = "completed";
    task.completedAt = new Date();
    task.actualDuration = duration;
    task.result = {
      success: true,
      ...(output === undefined ? {} : { output }),
      metrics: { duration },
    };

    if (agent) {
      this.releaseAgent(agent);
      agent.performance.tasksCompleted += 1;
      agent.performance.tasksSuccessful += 1;
      agent.performance.averageTaskDuration =
        (agent.performance.averageTaskDuration * (agent.performance.tasksCompleted - 1) +
          duration) /
        agent.performance.tasksCompleted;
      agent.performance.successRate = this.computeSuccessRate(agent.performance);
    }

    this.emitEvent("task-completed", {
      taskId,
      ...(agent ? { agentId: agent.id } : {}),
      output,
    });
    this.emitChange();

    if (agent) {
      await this.autoAssignNextTask(agent.id);
    }
  }

  async failTask(taskId: string, error: string): Promise<void> {
    const task = this.requireTask(taskId);
    if (task.status !== "in-progress") {
      throw new Error(`Task ${task.id} is ${task.status} and cannot fail`);
    }

    const agent = task.assignedAgentId ? this.agents.get(task.assignedAgentId) : undefined;

    task.status = "failed";
    task.completedAt = new Date();
    task.actualDuration = elapsedMs(task.startedAt);
    task.result = { success: false, errors: [error] };

    if (agent) {
      this.releaseAgent(agent);
      agent.performance.tasksFailed += 1;
      agent.performance.successRate = this.computeSuccessRate(agent.performance);
    }

    this.emitEvent("task-failed", {
      taskId,
      ...(agent ? { agentId: agent.id } : {}),
      error,
    });
    this.emitEvent("error-occurred", {
      taskId,
      ...(agent ? { agentId: agent.id } : {}),
      error,
    });
    this.emitChange();
  }

  async cancelTask(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") {
      return;
    }

    const agent = task.assignedAgentId ? this.agents.get(task.assignedAgentId) : undefined;

    task.status = "cancelled";
    task.completedAt = new Date();

    if (agent) {
      this.releaseAgent(agent);
    }

    this.emitEvent("task-cancelled", {
      taskId,
      ...(agent ? { agentId: agent.id } : {}),
    });
    this.emitChange();
  }

  // --- Tools -------------------------------------------------------------

  registerTool(tool: AgentTool): void {
    if (!tool.id.trim()) throw new Error("Tool id must not be empty");
    if (this.tools.has(tool.id)) {
      throw new Error(`Tool ${tool.id} is already registered`);
    }
    this.tools.set(tool.id, tool);
    this.emitChange();
  }

  getTool(toolId: string): AgentTool | undefined {
    return this.tools.get(toolId);
  }

  getTools(): AgentTool[] {
    return Array.from(this.tools.values());
  }

  /**
   * Grants a one-shot approval for `toolId` to `agentId`. The returned token
   * must be passed to `executeTool`; the approval is consumed on use.
   */
  approveToolExecution(agentId: string, toolId: string): string {
    this.requireAgent(agentId);
    this.requireTool(toolId);
    const token = createId();
    this.approvals.set(`${agentId}:${toolId}`, { token, agentId, toolId });
    this.emitEvent("approval-requested", { agentId, toolId, token });
    return token;
  }

  async executeTool(
    toolId: string,
    params: ToolParams = {},
    agentId?: string,
    options: { approvalToken?: string } = {},
  ): Promise<ToolResult> {
    const tool = this.requireTool(toolId);

    if (!tool.enabled) {
      return { success: false, error: `Tool ${toolId} is disabled` };
    }

    const agent = agentId ? this.agents.get(agentId) : undefined;
    if (agentId && !agent) {
      return { success: false, error: `Agent ${agentId} not found` };
    }

    if (agent) {
      const denied = this.findMissingPermission(agent.permissions, tool);
      if (denied) {
        const error = `Agent ${agent.id} lacks the "${denied}" permission required by ${toolId}`;
        this.emitEvent("error-occurred", { toolId, agentId: agent.id, error });
        return { success: false, error };
      }
    }

    if (tool.requiresApproval) {
      if (!agent) {
        return {
          success: false,
          error: `Tool ${toolId} requires approval and an agent identity to record it`,
        };
      }
      const approval = this.approvals.get(`${agent.id}:${toolId}`);
      if (!approval || approval.token !== options.approvalToken) {
        const error = `Tool ${toolId} requires approval; call approveToolExecution first`;
        this.emitEvent("approval-requested", { toolId, agentId: agent.id, error });
        return { success: false, error };
      }
      this.approvals.delete(`${agent.id}:${toolId}`);
    }

    const paramError = this.validateToolParams(tool, params);
    if (paramError) {
      return { success: false, error: paramError };
    }

    const cacheAgentId = agent?.id ?? "anonymous";
    const cached = this.runtime.getCachedToolResult(toolId, cacheAgentId, params);
    if (cached) {
      this.emitEvent("tool-executed", {
        toolId,
        ...(agent ? { agentId: agent.id } : {}),
        cache: "hit",
      });
      return cached;
    }

    let result: ToolResult;
    try {
      result = await tool.handler(params);
    } catch (error) {
      result = {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (result.success && !result.unsupported) {
      this.runtime.storeToolResult(toolId, cacheAgentId, params, result);
    }
    if (this.isMutatingToolExecution(toolId, params)) {
      this.runtime.invalidateAfterMutation();
    }

    if (!result.success || result.unsupported) {
      this.emitEvent("error-occurred", {
        toolId,
        ...(agent ? { agentId: agent.id } : {}),
        error: result.error ?? (result.unsupported ? "unsupported" : "tool failed"),
      });
    } else {
      this.emitEvent("tool-executed", {
        toolId,
        ...(agent ? { agentId: agent.id } : {}),
        params,
      });
    }
    return result;
  }

  // --- Communication -----------------------------------------------------

  sendMessage(
    agentId: string,
    type: AgentMessage["type"],
    content: string,
    metadata?: Record<string, unknown>,
  ): AgentMessage {
    this.requireAgent(agentId);
    const message: AgentMessage = {
      id: createId(),
      agentId,
      type,
      content,
      ...(metadata === undefined ? {} : { metadata }),
      timestamp: new Date(),
    };

    this.messages.push(message);
    if (this.messages.length > MAX_MESSAGES) {
      this.messages = this.messages.slice(-MAX_MESSAGES);
    }
    for (const listener of this.messageListeners) listener(message);
    return message;
  }

  getMessages(agentId?: string, limit = 100): AgentMessage[] {
    const filtered = agentId
      ? this.messages.filter((message) => message.agentId === agentId)
      : this.messages;
    return [...filtered]
      .toSorted((left, right) => right.timestamp.getTime() - left.timestamp.getTime())
      .slice(0, limit);
  }

  // --- Context -----------------------------------------------------------

  updateProjectContext(context: ProjectContext): void {
    this.projectContext = context;
    for (const listener of this.contextListeners) listener(context);
    this.emitChange();
  }

  getProjectContext(): ProjectContext | null {
    return this.projectContext;
  }

  // --- Workspaces --------------------------------------------------------

  createWorkspace(
    config: Partial<AgentWorkspace> & { defaultPermissions?: AgentPermissions } = {},
  ): AgentWorkspace {
    const workspace: AgentWorkspace = {
      id: config.id?.trim() || createId(),
      name: config.name?.trim() || "Workspace",
      description: config.description ?? "",
      agents: config.agents ?? [],
      sharedState: config.sharedState ?? {},
      activeTasks: config.activeTasks ?? [],
      completedTasks: config.completedTasks ?? [],
      settings: config.settings ?? {
        maxConcurrentAgents: 4,
        autoAssignTasks: true,
        requireApprovalFor: [],
        defaultPermissions: config.defaultPermissions ?? this.getDefaultPermissions(),
        notifications: {
          taskCompleted: true,
          taskFailed: true,
          agentError: true,
          approvalRequired: true,
          dailyReport: false,
        },
      },
      createdAt: new Date(),
      lastModifiedAt: new Date(),
    };
    this.workspaces.set(workspace.id, workspace);
    this.emitChange();
    return workspace;
  }

  getWorkspace(workspaceId: string): AgentWorkspace | undefined {
    return this.workspaces.get(workspaceId);
  }

  getWorkspaces(): AgentWorkspace[] {
    return Array.from(this.workspaces.values());
  }

  // --- Getters -----------------------------------------------------------

  getAgent(agentId: string): Agent | undefined {
    return this.agents.get(agentId);
  }

  getAllAgents(): Agent[] {
    return Array.from(this.agents.values());
  }

  getTask(taskId: string): Task | undefined {
    return this.tasks.get(taskId);
  }

  getAllTasks(): Task[] {
    return Array.from(this.tasks.values());
  }

  getActiveTasks(): Task[] {
    return this.getAllTasks().filter((task) => task.status === "in-progress");
  }

  getPendingTasks(): Task[] {
    return this.getAllTasks().filter((task) => task.status === "pending");
  }

  getAvailableAgents(): Agent[] {
    return this.getAllAgents().filter((agent) => agent.status === "idle");
  }

  getEvents(limit = 100): AgentEvent[] {
    return [...this.events]
      .toSorted((left, right) => right.timestamp.getTime() - left.timestamp.getTime())
      .slice(0, limit);
  }

  // --- Private -----------------------------------------------------------

  private requireAgent(agentId: string): Agent {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`Agent ${agentId} not found`);
    return agent;
  }

  private requireTask(taskId: string): Task {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);
    return task;
  }

  private requireTool(toolId: string): AgentTool {
    const tool = this.tools.get(toolId);
    if (!tool) throw new Error(`Tool ${toolId} not found`);
    return tool;
  }

  private releaseAgent(agent: Agent): void {
    agent.currentTask = undefined;
    // A paused agent stays paused; otherwise it is ready for more work.
    if (agent.status !== "paused") {
      agent.status = "idle";
    }
    agent.lastActiveAt = new Date();
  }

  private computeSuccessRate(performance: Agent["performance"]): number {
    const attempts = performance.tasksSuccessful + performance.tasksFailed;
    return attempts === 0 ? 0 : performance.tasksSuccessful / attempts;
  }

  private isMutatingToolExecution(toolId: string, params: ToolParams): boolean {
    if (toolId === "batch-file-operations") return params.operation !== "read";
    if (toolId === "media-generation") return params.operation === "generate";
    return ["file-write", "test-generation", "media-processing", "agent-communication"].includes(
      toolId,
    );
  }

  private findMissingPermission(
    permissions: AgentPermissions,
    tool: AgentTool,
  ): keyof AgentPermissions | undefined {
    return tool.requiredPermissions?.find((permission) => !permissions[permission]);
  }

  private validateToolParams(tool: AgentTool, params: ToolParams): string | null {
    for (const parameter of tool.parameters) {
      const value = params[parameter.name];
      if (value === undefined || value === null) {
        if (parameter.required) {
          return `Missing required parameter "${parameter.name}"`;
        }
        continue;
      }

      const typeError = this.validateParamType(parameter, value);
      if (typeError) return typeError;

      const validationError = this.validateParamValue(parameter, value);
      if (validationError) return validationError;
    }
    return null;
  }

  private validateParamType(
    parameter: AgentTool["parameters"][number],
    value: unknown,
  ): string | null {
    switch (parameter.type) {
      case "string":
      case "file-path":
      case "directory-path":
        return typeof value === "string" ? null : `Parameter "${parameter.name}" must be a string`;
      case "number":
        return typeof value === "number" && Number.isFinite(value)
          ? null
          : `Parameter "${parameter.name}" must be a finite number`;
      case "boolean":
        return typeof value === "boolean"
          ? null
          : `Parameter "${parameter.name}" must be a boolean`;
      case "array":
        return Array.isArray(value) ? null : `Parameter "${parameter.name}" must be an array`;
      case "object":
        return isRecord(value) ? null : `Parameter "${parameter.name}" must be an object`;
      default:
        return null;
    }
  }

  private validateParamValue(
    parameter: AgentTool["parameters"][number],
    value: unknown,
  ): string | null {
    const validation = parameter.validation;
    if (!validation) return null;

    if (validation.options && !validation.options.includes(value)) {
      return `Parameter "${parameter.name}" must be one of: ${validation.options.join(", ")}`;
    }

    if (typeof value === "string" && validation.pattern) {
      // A caller-supplied pattern is treated as data, and a malformed one is a
      // schema error rather than a reason to skip validation silently.
      try {
        if (!new RegExp(validation.pattern).test(value)) {
          return `Parameter "${parameter.name}" does not match the required pattern`;
        }
      } catch {
        return `Parameter "${parameter.name}" has an invalid validation pattern`;
      }
    }

    if (typeof value === "number") {
      if (validation.min !== undefined && value < validation.min) {
        return `Parameter "${parameter.name}" must be >= ${validation.min}`;
      }
      if (validation.max !== undefined && value > validation.max) {
        return `Parameter "${parameter.name}" must be <= ${validation.max}`;
      }
    }

    return null;
  }

  private async findBestAgentForTask(task: Task): Promise<Agent> {
    const availableAgents = this.getAvailableAgents();
    const fallback = availableAgents[0];
    if (!fallback) {
      throw new Error("No available agents");
    }

    let bestAgent = fallback;
    let bestScore = -1;

    for (const agent of availableAgents) {
      let score = 0;
      const relevantCapabilities = agent.capabilities.filter(
        (capability) => capability.enabled && this.isCapabilityRelevantForTask(capability, task),
      );
      score += relevantCapabilities.length * 10;
      score += agent.performance.successRate * 20;
      score += Math.max(0, 10 - agent.performance.tasksCompleted * 0.1);

      if (score > bestScore) {
        bestScore = score;
        bestAgent = agent;
      }
    }

    return bestAgent;
  }

  private isCapabilityRelevantForTask(capability: AgentCapability, task: Task): boolean {
    const requiredCategories: Partial<Record<Task["type"], AgentCapability["category"][]>> = {
      "code-review": ["code-analysis"],
      refactoring: ["code-analysis", "file-operations"],
      testing: ["testing"],
      documentation: ["file-operations"],
      "media-processing": ["media-processing"],
      deployment: ["deployment"],
    };
    const required = requiredCategories[task.type];
    return required?.includes(capability.category) ?? false;
  }

  private async autoAssignNextTask(agentId: string): Promise<void> {
    const pendingTasks = this.getPendingTasks();
    const next = pendingTasks
      .toSorted((left, right) => {
        const priorityOrder: Record<Task["priority"], number> = {
          critical: 4,
          high: 3,
          medium: 2,
          low: 1,
        };
        const byPriority = priorityOrder[right.priority] - priorityOrder[left.priority];
        return byPriority !== 0 ? byPriority : left.createdAt.getTime() - right.createdAt.getTime();
      })
      .at(0);
    if (!next) return;

    const agent = this.agents.get(agentId);
    if (!agent || agent.status !== "idle") return;

    try {
      await this.assignTask(next.id, agentId);
    } catch {
      // A blocked or no-longer-assignable task must not break task completion.
    }
  }

  private getDefaultPermissions(): AgentPermissions {
    return {
      fileRead: true,
      fileWrite: false,
      fileDelete: false,
      networkAccess: false,
      shellExecution: false,
      gitOperations: false,
      packageManagement: false,
      systemCommands: false,
      mediaProcessing: false,
      databaseAccess: false,
    };
  }

  private emitEvent(type: EventType, data: Record<string, unknown>): AgentEvent {
    const event: AgentEvent = {
      id: createId(),
      type,
      agentId: typeof data.agentId === "string" ? data.agentId : undefined,
      taskId: typeof data.taskId === "string" ? data.taskId : undefined,
      data,
      timestamp: new Date(),
    };

    this.events.push(event);
    if (this.events.length > MAX_EVENTS) {
      this.events = this.events.slice(-MAX_EVENTS);
    }
    for (const listener of this.eventListeners) listener(event);
    return event;
  }

  private emitChange(): void {
    for (const listener of this.changeListeners) listener();
  }
}

/** Process-wide manager shared by agent-centric web surfaces. */
export const agentManager = new AgentManager();
