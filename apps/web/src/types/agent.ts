/**
 * Agent-centric IDE core types and interfaces.
 *
 * These are client-side view models, not wire contracts. Anything that cannot
 * be observed through the native/server API is nullable here instead of being
 * filled with a placeholder value, so UI and tools can tell "unknown" apart
 * from a real zero.
 */

export interface Agent {
  id: string;
  name: string;
  type: AgentType;
  status: AgentStatus;
  capabilities: AgentCapability[];
  currentTask?: Task | undefined;
  performance: AgentPerformance;
  permissions: AgentPermissions;
  createdAt: Date;
  lastActiveAt: Date;
}

export type AgentType =
  | "code-reviewer"
  | "refactorer"
  | "tester"
  | "documenter"
  | "optimizer"
  | "media-processor"
  | "project-analyzer"
  | "custom";

export type AgentStatus = "idle" | "busy" | "error" | "paused" | "offline";

export interface AgentCapability {
  id: string;
  name: string;
  description: string;
  category: CapabilityCategory;
  enabled: boolean;
}

export type CapabilityCategory =
  | "file-operations"
  | "code-analysis"
  | "media-processing"
  | "project-management"
  | "testing"
  | "deployment"
  | "communication";

export interface Task {
  id: string;
  title: string;
  description: string;
  type: TaskType;
  priority: TaskPriority;
  status: TaskStatus;
  assignedAgentId?: string | undefined;
  dependencies: string[];
  estimatedDuration?: number | undefined;
  actualDuration?: number | undefined;
  createdAt: Date;
  startedAt?: Date | undefined;
  completedAt?: Date | undefined;
  result?: TaskResult | undefined;
}

export type TaskType =
  | "code-review"
  | "refactoring"
  | "testing"
  | "documentation"
  | "bug-fix"
  | "feature-implementation"
  | "optimization"
  | "analysis"
  | "media-processing"
  | "deployment";

export type TaskPriority = "low" | "medium" | "high" | "critical";

export type TaskStatus =
  | "pending"
  | "in-progress"
  | "completed"
  | "failed"
  | "cancelled"
  | "blocked";

export interface TaskResult {
  success: boolean;
  output?: string | undefined;
  errors?: string[] | undefined;
  artifacts?: TaskArtifact[] | undefined;
  metrics?: TaskMetrics | undefined;
}

export interface TaskArtifact {
  id: string;
  type: ArtifactType;
  name: string;
  path: string;
  size: number;
  createdAt: Date;
}

export type ArtifactType =
  | "file"
  | "report"
  | "test-result"
  | "documentation"
  | "media"
  | "archive";

export interface TaskMetrics {
  duration: number;
  linesOfCodeChanged?: number | undefined;
  filesModified?: number | undefined;
  testsRun?: number | undefined;
  testsPassed?: number | undefined;
  coverage?: number | undefined;
}

/**
 * Counters the manager can actually maintain. Cost and "efficiency" used to
 * live here as permanently-zero fields, which read as measured values; they are
 * gone until the host reports real numbers.
 */
export interface AgentPerformance {
  tasksCompleted: number;
  tasksSuccessful: number;
  tasksFailed: number;
  averageTaskDuration: number;
  successRate: number;
}

export interface AgentPermissions {
  fileRead: boolean;
  fileWrite: boolean;
  fileDelete: boolean;
  networkAccess: boolean;
  shellExecution: boolean;
  gitOperations: boolean;
  packageManagement: boolean;
  systemCommands: boolean;
  mediaProcessing: boolean;
  databaseAccess: boolean;
}

export type ToolParams = Record<string, unknown>;

export interface AgentTool {
  id: string;
  name: string;
  description: string;
  category: ToolCategory;
  parameters: ToolParameter[];
  handler: ToolHandler;
  enabled: boolean;
  requiresApproval: boolean;
  /**
   * Permissions that must be granted before the handler runs. The manager
   * checks these explicitly instead of guessing from `category`, so a read-only
   * tool can stay available to an agent without write access.
   */
  requiredPermissions?: ReadonlyArray<keyof AgentPermissions> | undefined;
}

export type ToolCategory =
  | "file-system"
  | "code-editor"
  | "terminal"
  | "git"
  | "media"
  | "network"
  | "database"
  | "testing"
  | "deployment"
  | "project-management";

export interface ToolParameter {
  name: string;
  type: ParameterType;
  description: string;
  required: boolean;
  defaultValue?: unknown;
  validation?: ParameterValidation | undefined;
}

export type ParameterType =
  | "string"
  | "number"
  | "boolean"
  | "object"
  | "array"
  | "file-path"
  | "directory-path";

export interface ParameterValidation {
  pattern?: string | undefined;
  min?: number | undefined;
  max?: number | undefined;
  options?: ReadonlyArray<unknown> | undefined;
}

export type ToolHandler = (params: ToolParams) => Promise<ToolResult>;

export interface ToolResult {
  success: boolean;
  data?: unknown;
  error?: string | undefined;
  /**
   * True when the requested capability has no supported host/server boundary.
   * Callers must surface this as "not supported" instead of treating `data` as
   * a result.
   */
  unsupported?: boolean | undefined;
  artifacts?: TaskArtifact[] | undefined;
}

export interface AgentMessage {
  id: string;
  agentId: string;
  type: MessageType;
  content: string;
  metadata?: Record<string, unknown> | undefined;
  timestamp: Date;
}

export type MessageType =
  | "status-update"
  | "task-completed"
  | "error"
  | "request-approval"
  | "collaboration-request"
  | "progress-update";

export interface AgentWorkspace {
  id: string;
  name: string;
  description: string;
  agents: Agent[];
  sharedState: Record<string, unknown>;
  activeTasks: Task[];
  completedTasks: Task[];
  settings: WorkspaceSettings;
  createdAt: Date;
  lastModifiedAt: Date;
}

export interface WorkspaceSettings {
  maxConcurrentAgents: number;
  autoAssignTasks: boolean;
  requireApprovalFor: ToolCategory[];
  defaultPermissions: AgentPermissions;
  notifications: NotificationSettings;
}

export interface NotificationSettings {
  taskCompleted: boolean;
  taskFailed: boolean;
  agentError: boolean;
  approvalRequired: boolean;
  dailyReport: boolean;
}

export interface AgentEvent {
  id: string;
  type: EventType;
  agentId?: string | undefined;
  taskId?: string | undefined;
  data: Record<string, unknown>;
  timestamp: Date;
}

export type EventType =
  | "agent-created"
  | "agent-started"
  | "agent-stopped"
  | "agent-paused"
  | "agent-resumed"
  | "task-assigned"
  | "task-started"
  | "task-completed"
  | "task-failed"
  | "task-cancelled"
  | "tool-executed"
  | "scheduled-task-queued"
  | "approval-requested"
  | "collaboration-started"
  | "error-occurred";

// Context awareness interfaces. Every field that the native API cannot answer
// is nullable; see apps/web/src/lib/smartContextSystem.ts for the sources.
export interface ProjectContext {
  rootPath: string;
  files: FileContext[];
  dependencies: DependencyInfo[];
  /** Null when `git.status` is unavailable (non-git folder, older host). */
  gitInfo: GitInfo | null;
  structure: ProjectStructure;
  lastAnalyzed: Date;
}

export interface FileContext {
  path: string;
  relativePath: string;
  type: FileType;
  language: string;
  size: number;
  /** Null when the host does not report mtime for the read. */
  lastModified: Date | null;
  /** True when the read hit the byte cap, so the derived data is partial. */
  truncated: boolean;
  complexity: number;
  imports: string[];
  exports: string[];
  functions: FunctionInfo[];
  classes: ClassInfo[];
}

export type FileType = "source" | "test" | "config" | "documentation" | "asset" | "build";

export interface FunctionInfo {
  name: string;
  parameters: ParameterInfo[];
  returnType: string;
  complexity?: number | undefined;
  lineStart: number;
  lineEnd: number;
}

export interface ClassInfo {
  name: string;
  methods: FunctionInfo[];
  properties: PropertyInfo[];
  lineStart: number;
  lineEnd: number;
}

export interface ParameterInfo {
  name: string;
  type: string;
  optional: boolean;
  defaultValue?: string | undefined;
}

export interface PropertyInfo {
  name: string;
  type: string;
  visibility: "public" | "private" | "protected";
}

export interface DependencyInfo {
  name: string;
  version: string;
  type: DependencyType;
  /** Omitted when import-usage scanning was not run for this analysis. */
  usage?: DependencyUsage[] | undefined;
}

export type DependencyType = "production" | "development" | "peer" | "optional";

export interface DependencyUsage {
  file: string;
  imports: string[];
}

export interface GitInfo {
  branch: string | null;
  /** Not exposed by `git.status`; null until a commit-boundary API is used. */
  commit: string | null;
  remoteUrl: string | null;
  hasUncommittedChanges: boolean;
  modifiedFiles: string[];
  /** `git.status` does not separate staged from unstaged, so this stays empty. */
  stagedFiles: string[];
}

export interface ProjectStructure {
  directories: DirectoryInfo[];
  entryPoints: string[];
  testFiles: string[];
  configFiles: string[];
  documentation: string[];
}

export interface DirectoryInfo {
  path: string;
  fileCount: number;
  subdirectories: string[];
  purpose: DirectoryPurpose;
}

export type DirectoryPurpose =
  | "source"
  | "test"
  | "config"
  | "documentation"
  | "assets"
  | "build"
  | "temp";
