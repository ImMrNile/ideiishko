import type { NativeApi } from "@iishko/contracts";

import { agentManager } from "~/lib/agentManager";
import { ensureNativeApi } from "~/nativeApi";
import { collectWorkspaceEntries } from "~/lib/smartContextSystem";
import type { AgentTool, ToolParams, ToolResult } from "~/types/agent";

/**
 * Enhanced agent tool set.
 *
 * Every handler either calls a real `NativeApi` boundary (`projects.readFile`,
 * `projects.writeFile`, `projects.searchContent`, `projects.listDirectories`,
 * `git.status`) or returns `unsupported: true` when the host exposes no such
 * capability. No handler synthesises a plausible-looking result.
 */

const READ_TOOL_PERMISSIONS = ["fileRead"] as const;
const WRITE_TOOL_PERMISSIONS = ["fileRead", "fileWrite"] as const;

const CONTENT_SEARCH_MIN_QUERY_LENGTH = 2;
const CONTENT_SEARCH_MAX_LIMIT = 100;
const DIRECTORY_LIST_MAX_DEPTH = 32;
const SEARCH_ENTRIES_MAX_LIMIT = 200;
const MAX_FILES_PER_BATCH = 50;

function unsupported(tool: string, detail?: string): ToolResult {
  return {
    success: false,
    unsupported: true,
    error: detail
      ? `${tool} is not supported by this host: ${detail}`
      : `${tool} is not supported by this host`,
  };
}

function failure(error: unknown): ToolResult {
  return {
    success: false,
    error: error instanceof Error ? error.message : String(error),
  };
}

function readString(params: ToolParams, key: string): string | null {
  const value = params[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readStringArray(params: ToolParams, key: string): string[] | null {
  const value = params[key];
  if (!Array.isArray(value)) return null;
  const strings = value.filter((item): item is string => typeof item === "string");
  return strings.length === value.length ? strings : null;
}

function nativeApi(): NativeApi {
  return ensureNativeApi();
}

function relativize(path: string, cwd: string): string {
  const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function countDecisionPoints(content: string): number {
  const patterns = [
    /\bif\s*\(/g,
    /\bfor\s*\(/g,
    /\bwhile\s*\(/g,
    /\bcase\s+/g,
    /\bcatch\s*\(/g,
    /&&/g,
    /\|\|/g,
    /\?\?/g,
  ];
  return patterns.reduce((total, pattern) => total + (content.match(pattern)?.length ?? 0), 0);
}

// ── Batch file operations ────────────────────────────────────────────────

interface BatchFileEntry {
  path: string;
  content?: string;
}

function readBatchEntries(value: unknown): BatchFileEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: BatchFileEntry[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const path = item.trim();
      if (!path) return null;
      entries.push({ path });
      continue;
    }
    if (typeof item !== "object" || item === null) return null;
    const record = item as Record<string, unknown>;
    const path = typeof record.path === "string" ? record.path.trim() : "";
    if (!path) return null;
    const content = typeof record.content === "string" ? record.content : undefined;
    entries.push(content === undefined ? { path } : { path, content });
  }
  return entries;
}

export const batchFileOperationsTool: AgentTool = {
  id: "batch-file-operations",
  name: "Batch File Operations",
  description: "Read, write, or find-and-replace across multiple workspace files",
  category: "file-system",
  requiredPermissions: WRITE_TOOL_PERMISSIONS,
  parameters: [
    {
      name: "cwd",
      type: "directory-path",
      description: "Absolute workspace root",
      required: true,
    },
    {
      name: "operation",
      type: "string",
      description: "Operation to perform",
      required: true,
      validation: {
        options: ["read", "write", "find-replace", "delete", "copy", "move"],
      },
    },
    {
      name: "files",
      type: "array",
      description: "Workspace-relative file paths, or { path, content } objects for writes",
      required: true,
    },
    {
      name: "options",
      type: "object",
      description: "find-replace: { find, replace, flags? }",
      required: false,
    },
  ],
  handler: async (params): Promise<ToolResult> => {
    const cwd = readString(params, "cwd");
    const operation = readString(params, "operation");
    const files = readBatchEntries(params.files);
    if (!cwd || !operation || !files) {
      return { success: false, error: "cwd, operation, and files are required" };
    }
    if (files.length > MAX_FILES_PER_BATCH) {
      return { success: false, error: `At most ${MAX_FILES_PER_BATCH} files per call` };
    }

    // The host exposes read/write only. Claiming a delete, move, or copy that
    // cannot run would leave the caller believing the filesystem changed.
    if (operation === "delete" || operation === "copy" || operation === "move") {
      return unsupported(
        `Batch "${operation}"`,
        "the native API has no delete/copy/rename boundary; only read, write and find-replace are available",
      );
    }
    if (operation !== "read" && operation !== "write" && operation !== "find-replace") {
      return { success: false, error: `Unknown operation: ${operation}` };
    }

    const options = params.options;
    let find: string | null = null;
    let replace = "";
    let flags = "g";
    if (operation === "find-replace") {
      if (typeof options !== "object" || options === null) {
        return { success: false, error: "find-replace requires options { find, replace }" };
      }
      const record = options as Record<string, unknown>;
      find = typeof record.find === "string" ? record.find : null;
      replace = typeof record.replace === "string" ? record.replace : "";
      flags = typeof record.flags === "string" ? record.flags : "g";
      if (!find) return { success: false, error: "options.find must be a non-empty string" };
    }

    const api = nativeApi();
    const results: Array<Record<string, unknown>> = [];

    for (const entry of files) {
      const relativePath = relativize(entry.path, cwd);
      try {
        if (operation === "read") {
          const read = await api.projects.readFile({ cwd, relativePath });
          results.push({
            path: relativePath,
            success: true,
            contents: read.contents,
            truncated: read.truncated,
          });
          continue;
        }

        if (operation === "write") {
          if (entry.content === undefined) {
            results.push({ path: relativePath, success: false, error: "content is required" });
            continue;
          }
          const written = await api.projects.writeFile({
            cwd,
            relativePath,
            contents: entry.content,
          });
          results.push({ path: written.relativePath, success: true, version: written.version });
          continue;
        }

        const read = await api.projects.readFile({ cwd, relativePath });
        const pattern = new RegExp(find as string, flags);
        const replacements = read.contents.match(pattern)?.length ?? 0;
        if (replacements === 0) {
          results.push({ path: relativePath, success: true, replacements: 0 });
          continue;
        }
        await api.projects.writeFile({
          cwd,
          relativePath,
          contents: read.contents.replace(pattern, replace),
          ...(read.version === null ? {} : { expectedVersion: read.version }),
        });
        results.push({ path: relativePath, success: true, replacements });
      } catch (error) {
        results.push({
          path: relativePath,
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const failed = results.filter((result) => result.success === false);
    return {
      success: failed.length === 0,
      data: {
        operation,
        totalFiles: files.length,
        successful: results.length - failed.length,
        failed: failed.length,
        results,
      },
    };
  },
  enabled: true,
  requiresApproval: true,
};

// ── Code analysis ────────────────────────────────────────────────────────

export const codeAnalysisTool: AgentTool = {
  id: "code-analysis",
  name: "Code Analysis",
  description: "Measure file complexity and dependency metadata through the workspace API",
  category: "code-editor",
  requiredPermissions: READ_TOOL_PERMISSIONS,
  parameters: [
    {
      name: "cwd",
      type: "directory-path",
      description: "Absolute workspace root",
      required: true,
    },
    {
      name: "analysisType",
      type: "string",
      description: "Type of analysis to perform",
      required: true,
      validation: { options: ["complexity", "dependencies", "structure"] },
    },
    {
      name: "files",
      type: "array",
      description: "Workspace-relative files (complexity only; defaults to none)",
      required: false,
    },
  ],
  handler: async (params): Promise<ToolResult> => {
    const cwd = readString(params, "cwd");
    const analysisType = readString(params, "analysisType");
    if (!cwd || !analysisType) {
      return { success: false, error: "cwd and analysisType are required" };
    }

    if (
      analysisType !== "complexity" &&
      analysisType !== "dependencies" &&
      analysisType !== "structure"
    ) {
      // "quality" and "security" used to return invented scores.
      return unsupported(
        `Analysis "${analysisType}"`,
        "the host exposes no quality or security analysis boundary",
      );
    }

    try {
      const api = nativeApi();
      if (analysisType === "dependencies") {
        const packageFile = await api.projects.readFile({ cwd, relativePath: "package.json" });
        const parsed: unknown = JSON.parse(packageFile.contents);
        if (typeof parsed !== "object" || parsed === null) {
          return { success: false, error: "package.json is not an object" };
        }
        const manifest = parsed as Record<string, unknown>;
        const dependencies = Object.keys(
          (manifest.dependencies as Record<string, unknown> | undefined) ?? {},
        );
        const devDependencies = Object.keys(
          (manifest.devDependencies as Record<string, unknown> | undefined) ?? {},
        );
        return {
          success: true,
          data: {
            analysisType,
            dependencies,
            devDependencies,
            totalDependencies: dependencies.length + devDependencies.length,
          },
        };
      }

      if (analysisType === "structure") {
        const walk = await collectWorkspaceEntries(api, {
          cwd,
          maxDepth: 3,
          includeFiles: true,
        });
        return {
          success: true,
          data: {
            analysisType,
            directories: walk.directories,
            fileCount: walk.files.length,
          },
        };
      }

      const files = readStringArray(params, "files") ?? [];
      if (files.length === 0) {
        return { success: false, error: "complexity analysis requires a non-empty files array" };
      }
      const perFile = [];
      for (const file of files) {
        const read = await api.projects.readFile({ cwd, relativePath: relativize(file, cwd) });
        perFile.push({
          path: relativize(file, cwd),
          decisionPoints: countDecisionPoints(read.contents),
          bytes: read.contents.length,
          truncated: read.truncated,
        });
      }
      const total = perFile.reduce((sum, entry) => sum + entry.decisionPoints, 0);
      return {
        success: true,
        data: {
          analysisType,
          files: perFile,
          totalDecisionPoints: total,
          averageDecisionPoints: perFile.length === 0 ? 0 : total / perFile.length,
        },
      };
    } catch (error) {
      return failure(error);
    }
  },
  enabled: true,
  requiresApproval: false,
};

// ── Smart search ─────────────────────────────────────────────────────────

export const smartSearchTool: AgentTool = {
  id: "smart-search",
  name: "Smart Search",
  description: "Search workspace file names and text content through the host search index",
  category: "code-editor",
  requiredPermissions: READ_TOOL_PERMISSIONS,
  parameters: [
    {
      name: "cwd",
      type: "directory-path",
      description: "Absolute workspace root",
      required: true,
    },
    {
      name: "query",
      type: "string",
      description: "Text to search for",
      required: true,
    },
    {
      name: "searchType",
      type: "string",
      description: "Type of search",
      required: false,
      defaultValue: "content",
      validation: { options: ["content", "entries", "semantic", "regex", "fuzzy"] },
    },
    {
      name: "limit",
      type: "number",
      description: `Maximum results (1-${CONTENT_SEARCH_MAX_LIMIT})`,
      required: false,
      validation: { min: 1, max: CONTENT_SEARCH_MAX_LIMIT },
    },
  ],
  handler: async (params): Promise<ToolResult> => {
    const cwd = readString(params, "cwd");
    const query = readString(params, "query");
    const searchType = readString(params, "searchType") ?? "content";
    if (!cwd || !query) {
      return { success: false, error: "cwd and query are required" };
    }

    if (searchType === "semantic" || searchType === "regex" || searchType === "fuzzy") {
      // No embedding index or regex search endpoint exists; content search is a
      // literal, case-insensitive substring scan on the server.
      return unsupported(
        `Search type "${searchType}"`,
        "the host only offers literal content and file-name search",
      );
    }

    const rawLimit = params.limit;
    const limit =
      typeof rawLimit === "number"
        ? Math.min(CONTENT_SEARCH_MAX_LIMIT, Math.max(1, Math.trunc(rawLimit)))
        : undefined;

    try {
      const api = nativeApi();
      if (searchType === "entries") {
        const result = await api.projects.searchEntries({
          cwd,
          query,
          limit: Math.min(limit ?? SEARCH_ENTRIES_MAX_LIMIT, SEARCH_ENTRIES_MAX_LIMIT),
        });
        return {
          success: true,
          data: { query, searchType, entries: result.entries, truncated: result.truncated },
        };
      }

      if (query.length < CONTENT_SEARCH_MIN_QUERY_LENGTH) {
        return {
          success: false,
          error: `Content search needs at least ${CONTENT_SEARCH_MIN_QUERY_LENGTH} characters`,
        };
      }
      const result = await api.projects.searchContent({
        cwd,
        query,
        ...(limit === undefined ? {} : { limit }),
      });
      return {
        success: true,
        data: { query, searchType, matches: result.matches, truncated: result.truncated },
      };
    } catch (error) {
      return failure(error);
    }
  },
  enabled: true,
  requiresApproval: false,
};

// ── Project analyzer ─────────────────────────────────────────────────────

export const projectAnalyzerTool: AgentTool = {
  id: "project-analyzer",
  name: "Project Structure Analyzer",
  description: "Summarize workspace directories and manifest-declared scripts/dependencies",
  category: "project-management",
  requiredPermissions: READ_TOOL_PERMISSIONS,
  parameters: [
    {
      name: "cwd",
      type: "directory-path",
      description: "Absolute workspace root",
      required: true,
    },
    {
      name: "analysisDepth",
      type: "string",
      description: "Directory recursion depth",
      required: false,
      defaultValue: "medium",
      validation: { options: ["shallow", "medium", "deep"] },
    },
  ],
  handler: async (params): Promise<ToolResult> => {
    const cwd = readString(params, "cwd");
    const analysisDepth = readString(params, "analysisDepth") ?? "medium";
    if (!cwd) return { success: false, error: "cwd is required" };

    const depth = analysisDepth === "shallow" ? 1 : analysisDepth === "deep" ? 8 : 3;
    const boundedDepth = Math.min(DIRECTORY_LIST_MAX_DEPTH, depth);

    try {
      const api = nativeApi();
      const walk = await collectWorkspaceEntries(api, {
        cwd,
        maxDepth: boundedDepth,
        includeFiles: true,
      });

      const scripts = await api.projects.discoverScripts({ cwd }).catch(() => null);

      return {
        success: true,
        data: {
          root: cwd,
          analysisDepth,
          maxDepth: boundedDepth,
          directoryCount: walk.directories.length,
          fileCount: walk.files.length,
          directories: walk.directories,
          scripts:
            scripts?.targets.flatMap((target) =>
              target.scripts.map((script) => `${script.name}: ${script.command}`),
            ) ?? [],
        },
      };
    } catch (error) {
      return failure(error);
    }
  },
  enabled: true,
  requiresApproval: false,
};

// ── Media generation ──────────────────────────────────────────────────────

function isMediaKind(value: string): value is "image" | "video" | "audio" {
  return value === "image" || value === "video" || value === "audio";
}

export const mediaGenerationTool: AgentTool = {
  id: "media-generation",
  name: "Media Generation",
  description: "List media models, generate image/video/audio, or poll a provider job",
  category: "media",
  requiredPermissions: ["mediaProcessing"],
  parameters: [
    {
      name: "operation",
      type: "string",
      description: "Provider operation",
      required: true,
      validation: { options: ["list-models", "generate", "get-generation"] },
    },
    {
      name: "providerInstanceId",
      type: "string",
      description: "Provider instance from list-models",
      required: false,
    },
    {
      name: "modelId",
      type: "string",
      description: "Model id for generation",
      required: false,
    },
    {
      name: "kind",
      type: "string",
      description: "Media kind",
      required: false,
      validation: { options: ["image", "video", "audio"] },
    },
    {
      name: "prompt",
      type: "string",
      description: "Generation or edit prompt",
      required: false,
    },
    {
      name: "attachments",
      type: "array",
      description: "Up to four { name, mimeType, dataBase64 } image/video attachments",
      required: false,
    },
    {
      name: "jobId",
      type: "string",
      description: "Provider job id for get-generation",
      required: false,
    },
    { name: "size", type: "string", description: "Optional provider size", required: false },
    {
      name: "resolution",
      type: "string",
      description: "Optional video resolution from the model capabilities",
      required: false,
    },
    {
      name: "format",
      type: "string",
      description: "Optional output format from the model capabilities",
      required: false,
      validation: { options: ["png", "jpeg", "webp", "gif", "mp4", "webm", "mp3", "wav"] },
    },
    {
      name: "durationSeconds",
      type: "number",
      description: "Optional duration up to 120 seconds",
      required: false,
      validation: { min: 0, max: 120 },
    },
  ],
  handler: async (params): Promise<ToolResult> => {
    const operation = readString(params, "operation");
    if (!operation) return { success: false, error: "operation is required" };

    try {
      const api = nativeApi();
      const providerInstanceId = readString(params, "providerInstanceId");
      const kindValue = readString(params, "kind");
      const kind = kindValue && isMediaKind(kindValue) ? kindValue : undefined;

      if (operation === "list-models") {
        const result = await api.media.listModels({});
        const models = result.models.filter(
          (model) =>
            (!providerInstanceId || model.providerInstanceId === providerInstanceId) &&
            (!kind || model.kind === kind),
        );
        return { success: true, data: { models, errors: result.errors } };
      }

      if (!providerInstanceId || !kind) {
        return {
          success: false,
          error: "providerInstanceId and a valid kind (image/video/audio) are required",
        };
      }

      if (operation === "get-generation") {
        const jobId = readString(params, "jobId");
        if (!jobId) return { success: false, error: "jobId is required for get-generation" };
        const result = await api.media.getGeneration({ providerInstanceId, kind, jobId });
        return { success: true, data: result };
      }

      if (operation !== "generate") {
        return { success: false, error: `Unknown media operation: ${operation}` };
      }
      const modelId = readString(params, "modelId");
      if (!modelId) return { success: false, error: "modelId is required for generate" };
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      const attachments = Array.isArray(params.attachments) ? params.attachments : [];
      if (!prompt.trim() && attachments.length === 0) {
        return { success: false, error: "generate requires a prompt or at least one attachment" };
      }
      const durationSeconds = params.durationSeconds;
      const size = readString(params, "size");
      const resolution = readString(params, "resolution");
      const format = readString(params, "format");
      const result = await api.media.generate({
        providerInstanceId,
        modelId,
        kind,
        prompt,
        attachments: attachments as Parameters<NativeApi["media"]["generate"]>[0]["attachments"],
        ...(size ? { size } : {}),
        ...(resolution ? { resolution } : {}),
        ...(format
          ? { format: format as "png" | "jpeg" | "webp" | "gif" | "mp4" | "webm" | "mp3" | "wav" }
          : {}),
        ...(typeof durationSeconds === "number" ? { durationSeconds } : {}),
      });
      // The provider may legitimately return processing/unknown. Preserve that
      // exact status instead of claiming the media is ready.
      return { success: true, data: result };
    } catch (error) {
      return failure(error);
    }
  },
  enabled: true,
  requiresApproval: true,
};

// ── Agent contact calls/messages ───────────────────────────────────────────

export const agentCommunicationTool: AgentTool = {
  id: "agent-communication",
  name: "Agent Contact Call",
  description:
    "Start an approved voice-gateway call or send a Telegram task through server secrets",
  category: "network",
  requiredPermissions: ["networkAccess"],
  parameters: [
    {
      name: "channel",
      type: "string",
      description: "Contact channel",
      required: true,
      validation: { options: ["whatsapp", "telegram", "custom"] },
    },
    {
      name: "recipient",
      type: "string",
      description: "Phone number, chat id, or @username",
      required: true,
    },
    {
      name: "task",
      type: "string",
      description: "Task to discuss with the contact",
      required: true,
    },
  ],
  handler: async (params): Promise<ToolResult> => {
    const channel = readString(params, "channel");
    const recipient = readString(params, "recipient");
    const task = readString(params, "task");
    if (!channel || !["whatsapp", "telegram", "custom"].includes(channel)) {
      return { success: false, error: "A valid channel (whatsapp/telegram/custom) is required" };
    }
    if (!recipient || !task) return { success: false, error: "recipient and task are required" };
    const startAgentCall = nativeApi().server.startAgentCall;
    if (!startAgentCall) return unsupported("Agent calls");
    try {
      // AgentManager issues a single-use approval token before invoking this handler.
      // The raw model cannot reach this server method without that owner approval.
      const result = await startAgentCall({
        channel: channel as "whatsapp" | "telegram" | "custom",
        recipient,
        task,
        approved: true,
      });
      return { success: true, data: result };
    } catch (error) {
      return failure(error);
    }
  },
  enabled: true,
  requiresApproval: true,
};

// ── Media processing ─────────────────────────────────────────────────────

export const mediaProcessingTool: AgentTool = {
  id: "media-processing",
  name: "Media Processing",
  description: "Resize, convert, or transcode media files",
  category: "media",
  requiredPermissions: ["mediaProcessing"],
  parameters: [
    {
      name: "operation",
      type: "string",
      description: "Media operation to perform",
      required: true,
      validation: {
        options: ["resize", "convert", "compress", "extract-frames", "generate-thumbnail"],
      },
    },
    {
      name: "input",
      type: "object",
      description: "Input media file information",
      required: true,
    },
  ],
  handler: async (params): Promise<ToolResult> => {
    const operation = readString(params, "operation");
    // `media.generate` creates new media from a model; it cannot transform an
    // existing file, so treating it as image/video processing would be false.
    return unsupported(
      `Media "${operation ?? "processing"}"`,
      "the native API exposes media generation, not file resize/convert/transcode",
    );
  },
  enabled: true,
  requiresApproval: true,
};

// ── Test generation ──────────────────────────────────────────────────────

export const testGenerationTool: AgentTool = {
  id: "test-generation",
  name: "Test Generation",
  description: "Generate test files for target sources",
  category: "testing",
  requiredPermissions: WRITE_TOOL_PERMISSIONS,
  parameters: [
    {
      name: "targetFiles",
      type: "array",
      description: "Files to generate tests for",
      required: true,
    },
  ],
  handler: async (): Promise<ToolResult> => {
    // There is no test-generation boundary, and a plausible-looking generated
    // test would be a fabricated artifact.
    return unsupported(
      "Test generation",
      "the host exposes no test-generation capability; use the agent thread to author tests",
    );
  },
  enabled: true,
  requiresApproval: true,
};

export const enhancedTools: readonly AgentTool[] = [
  batchFileOperationsTool,
  codeAnalysisTool,
  smartSearchTool,
  projectAnalyzerTool,
  mediaGenerationTool,
  agentCommunicationTool,
  mediaProcessingTool,
  testGenerationTool,
];

/**
 * Registers any enhanced tool the manager does not already hold. Checking the
 * live registry (rather than a module-level flag) keeps this correct after a
 * manager reset and still makes duplicate imports/fast refresh a no-op.
 */
export function registerEnhancedTools(): void {
  for (const tool of enhancedTools) {
    if (agentManager.getTool(tool.id)) continue;
    agentManager.registerTool(tool);
  }
}
