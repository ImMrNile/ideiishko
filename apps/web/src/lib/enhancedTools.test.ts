import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nativeApiMock = vi.hoisted(() => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  searchContent: vi.fn(),
  searchEntries: vi.fn(),
  listDirectories: vi.fn(),
  discoverScripts: vi.fn(),
  gitStatus: vi.fn(),
  mediaListModels: vi.fn(),
  mediaGenerate: vi.fn(),
  mediaGetGeneration: vi.fn(),
  startAgentCall: vi.fn(),
}));

vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({
    projects: {
      readFile: nativeApiMock.readFile,
      writeFile: nativeApiMock.writeFile,
      searchContent: nativeApiMock.searchContent,
      searchEntries: nativeApiMock.searchEntries,
      listDirectories: nativeApiMock.listDirectories,
      discoverScripts: nativeApiMock.discoverScripts,
    },
    git: { status: nativeApiMock.gitStatus },
    media: {
      listModels: nativeApiMock.mediaListModels,
      generate: nativeApiMock.mediaGenerate,
      getGeneration: nativeApiMock.mediaGetGeneration,
    },
    server: {
      prewarmVoice: vi.fn(),
      transcribeVoice: vi.fn(),
      startAgentCall: nativeApiMock.startAgentCall,
    },
  }),
}));

import {
  batchFileOperationsTool,
  agentCommunicationTool,
  codeAnalysisTool,
  enhancedTools,
  mediaGenerationTool,
  mediaProcessingTool,
  projectAnalyzerTool,
  registerEnhancedTools,
  smartSearchTool,
  testGenerationTool,
} from "./enhancedTools";
import { agentManager } from "./agentManager";
import type { ToolParams } from "~/types/agent";

const CWD = "/workspace";

describe("enhanced tools", () => {
  beforeEach(() => {
    nativeApiMock.readFile.mockReset().mockResolvedValue({
      relativePath: "a.ts",
      contents: "export function a() { if (x) { return 1; } return 2; }\n",
      truncated: false,
      version: "v1",
      encoding: "utf8",
      lineEnding: "lf",
    });
    nativeApiMock.writeFile.mockReset().mockResolvedValue({ relativePath: "a.ts", version: "v2" });
    nativeApiMock.searchContent.mockReset().mockResolvedValue({ matches: [], truncated: false });
    nativeApiMock.searchEntries.mockReset().mockResolvedValue({ entries: [], truncated: false });
    nativeApiMock.listDirectories.mockReset().mockResolvedValue({ entries: [] });
    nativeApiMock.discoverScripts.mockReset().mockResolvedValue({ targets: [] });
    nativeApiMock.gitStatus.mockReset();
    nativeApiMock.mediaListModels.mockReset().mockResolvedValue({ models: [], errors: [] });
    nativeApiMock.mediaGenerate.mockReset();
    nativeApiMock.mediaGetGeneration.mockReset();
    nativeApiMock.startAgentCall.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("batch file operations", () => {
    it("reads workspace files through projects.readFile", async () => {
      const result = await batchFileOperationsTool.handler({
        cwd: CWD,
        operation: "read",
        files: ["a.ts"],
      });

      expect(result.success).toBe(true);
      expect(nativeApiMock.readFile).toHaveBeenCalledWith({ cwd: CWD, relativePath: "a.ts" });
      expect(result.data).toMatchObject({ totalFiles: 1, successful: 1, failed: 0 });
    });

    it("replaces only with a real version guard and reports replacement counts", async () => {
      const result = await batchFileOperationsTool.handler({
        cwd: CWD,
        operation: "find-replace",
        files: ["a.ts"],
        options: { find: "return", replace: "yield" },
      });

      expect(result.success).toBe(true);
      expect(nativeApiMock.writeFile).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: CWD, relativePath: "a.ts", expectedVersion: "v1" }),
      );
      expect(result.data).toMatchObject({ results: [{ replacements: 2 }] });
    });

    it("reports delete/move/copy as unsupported rather than claiming success", async () => {
      for (const operation of ["delete", "move", "copy"]) {
        const result = await batchFileOperationsTool.handler({
          cwd: CWD,
          operation,
          files: ["a.ts"],
        });
        expect(result.unsupported).toBe(true);
        expect(result.success).toBe(false);
      }
      expect(nativeApiMock.writeFile).not.toHaveBeenCalled();
    });

    it("collects per-file errors without failing the whole batch", async () => {
      nativeApiMock.readFile
        .mockResolvedValueOnce({
          relativePath: "a.ts",
          contents: "ok",
          truncated: false,
          version: null,
          encoding: null,
          lineEnding: null,
        })
        .mockRejectedValueOnce(new Error("EACCES"));

      const result = await batchFileOperationsTool.handler({
        cwd: CWD,
        operation: "read",
        files: ["a.ts", "b.ts"],
      });

      expect(result.success).toBe(false);
      expect(result.data).toMatchObject({ successful: 1, failed: 1 });
    });

    it("rejects malformed file entries", async () => {
      const result = await batchFileOperationsTool.handler({
        cwd: CWD,
        operation: "read",
        files: [{}],
      } satisfies ToolParams);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/required/);
    });
  });

  describe("code analysis", () => {
    it("counts decision points from the real file contents", async () => {
      const result = await codeAnalysisTool.handler({
        cwd: CWD,
        analysisType: "complexity",
        files: ["a.ts"],
      });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({
        files: [{ path: "a.ts", decisionPoints: 1 }],
      });
    });

    it("derives dependency names from the manifest", async () => {
      nativeApiMock.readFile.mockResolvedValueOnce({
        relativePath: "package.json",
        contents: JSON.stringify({
          dependencies: { react: "^19.0.0" },
          devDependencies: { vitest: "^3.0.0" },
        }),
        truncated: false,
        version: null,
        encoding: null,
        lineEnding: null,
      });

      const result = await codeAnalysisTool.handler({ cwd: CWD, analysisType: "dependencies" });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({
        totalDependencies: 2,
        dependencies: ["react"],
        devDependencies: ["vitest"],
      });
    });

    it("returns unsupported for quality/security instead of inventing scores", async () => {
      for (const analysisType of ["quality", "security"]) {
        const result = await codeAnalysisTool.handler({ cwd: CWD, analysisType });
        expect(result.unsupported).toBe(true);
      }
      expect(nativeApiMock.readFile).not.toHaveBeenCalled();
    });
  });

  describe("smart search", () => {
    it("uses the content search index for literal queries", async () => {
      nativeApiMock.searchContent.mockResolvedValue({
        matches: [{ path: "a.ts", lineNumber: 1, lineText: "export function a" }],
        truncated: false,
      });

      const result = await smartSearchTool.handler({ cwd: CWD, query: "export" });

      expect(result.success).toBe(true);
      expect(nativeApiMock.searchContent).toHaveBeenCalledWith({ cwd: CWD, query: "export" });
    });

    it("uses the entries index for file-name search", async () => {
      await smartSearchTool.handler({ cwd: CWD, query: "a", searchType: "entries" });

      expect(nativeApiMock.searchEntries).toHaveBeenCalled();
      expect(nativeApiMock.searchContent).not.toHaveBeenCalled();
    });

    it("marks semantic/regex/fuzzy search unsupported", async () => {
      for (const searchType of ["semantic", "regex", "fuzzy"]) {
        const result = await smartSearchTool.handler({ cwd: CWD, query: "abc", searchType });
        expect(result.unsupported).toBe(true);
      }
    });

    it("rejects too-short content queries before calling the host", async () => {
      const result = await smartSearchTool.handler({ cwd: CWD, query: "a" });
      expect(result.success).toBe(false);
      expect(nativeApiMock.searchContent).not.toHaveBeenCalled();
    });
  });

  describe("project analyzer", () => {
    it("summarises real directory entries and discovered scripts", async () => {
      const entries = [
        { path: "src", name: "src", kind: "directory", hasChildren: true },
        { path: "src/a.ts", name: "a.ts", kind: "file" },
      ];
      nativeApiMock.listDirectories.mockImplementation(
        async (input: { relativePath?: string } = {}) => {
          const requested = input.relativePath ?? "";
          return {
            entries: entries.filter((entry) => {
              const parent = entry.path.includes("/")
                ? entry.path.slice(0, entry.path.lastIndexOf("/"))
                : "";
              return parent === requested;
            }),
          };
        },
      );
      nativeApiMock.discoverScripts.mockResolvedValue({
        targets: [
          {
            cwd: CWD,
            relativePath: "",
            packageJsonPath: "package.json",
            scripts: [{ name: "test", command: "vitest" }],
          },
        ],
      });

      const result = await projectAnalyzerTool.handler({ cwd: CWD, analysisDepth: "deep" });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({
        directoryCount: 1,
        fileCount: 1,
        scripts: ["test: vitest"],
      });
    });
  });

  describe("media generation", () => {
    it("lists and filters real provider models", async () => {
      nativeApiMock.mediaListModels.mockResolvedValue({
        models: [
          {
            providerInstanceId: "pi_media",
            providerName: "Media",
            modelId: "video-model",
            name: "Video model",
            kind: "video",
            acceptsImages: true,
            acceptsVideo: false,
            status: "listed",
          },
          {
            providerInstanceId: "pi_media",
            providerName: "Media",
            modelId: "image-model",
            name: "Image model",
            kind: "image",
            acceptsImages: false,
            acceptsVideo: false,
            status: "listed",
          },
        ],
        errors: [],
      });

      const result = await mediaGenerationTool.handler({
        operation: "list-models",
        providerInstanceId: "pi_media",
        kind: "video",
      });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ models: [{ modelId: "video-model" }], errors: [] });
    });

    it("passes generation input to the provider and preserves processing status", async () => {
      nativeApiMock.mediaGenerate.mockResolvedValue({
        providerInstanceId: "pi_media",
        modelId: "video-model",
        kind: "video",
        jobId: "job-1",
        status: "processing",
        assets: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      });

      const result = await mediaGenerationTool.handler({
        operation: "generate",
        providerInstanceId: "pi_media",
        modelId: "video-model",
        kind: "video",
        prompt: "A city at sunrise",
        attachments: [],
        durationSeconds: 5,
        resolution: "720p",
        format: "mp4",
      });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ status: "processing", jobId: "job-1" });
      expect(nativeApiMock.mediaGenerate).toHaveBeenCalledWith({
        providerInstanceId: "pi_media",
        modelId: "video-model",
        kind: "video",
        prompt: "A city at sunrise",
        attachments: [],
        durationSeconds: 5,
        resolution: "720p",
        format: "mp4",
      });
    });

    it("polls a real provider job without claiming completion", async () => {
      nativeApiMock.mediaGetGeneration.mockResolvedValue({
        providerInstanceId: "pi_media",
        modelId: "",
        kind: "video",
        jobId: "job-1",
        status: "unknown",
        assets: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      });

      const result = await mediaGenerationTool.handler({
        operation: "get-generation",
        providerInstanceId: "pi_media",
        kind: "video",
        jobId: "job-1",
      });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ status: "unknown", jobId: "job-1" });
      expect(nativeApiMock.mediaGetGeneration).toHaveBeenCalledWith({
        providerInstanceId: "pi_media",
        kind: "video",
        jobId: "job-1",
      });
    });
  });

  describe("agent communication", () => {
    it("uses only the owner-approved server boundary and never accepts credentials", async () => {
      nativeApiMock.startAgentCall.mockResolvedValue({
        channel: "telegram",
        mode: "message",
        status: "sent",
        externalId: "42",
      });
      const result = await agentCommunicationTool.handler({
        channel: "telegram",
        recipient: "123456",
        task: "Confirm the requirements",
      });

      expect(result.success).toBe(true);
      expect(nativeApiMock.startAgentCall).toHaveBeenCalledWith({
        channel: "telegram",
        recipient: "123456",
        task: "Confirm the requirements",
        approved: true,
      });
      expect(agentCommunicationTool.requiresApproval).toBe(true);
      expect(
        agentCommunicationTool.parameters.some((parameter) =>
          /token|secret|key/iu.test(parameter.name),
        ),
      ).toBe(false);
    });
  });

  describe("unsupported capabilities", () => {
    it("reports media transformation as unsupported", async () => {
      const result = await mediaProcessingTool.handler({
        operation: "resize",
        input: { path: "a.png" },
      });
      expect(result.unsupported).toBe(true);
    });

    it("reports test generation as unsupported and writes nothing", async () => {
      const result = await testGenerationTool.handler({ targetFiles: ["a.ts"] });
      expect(result.unsupported).toBe(true);
      expect(nativeApiMock.writeFile).not.toHaveBeenCalled();
    });
  });

  describe("registration", () => {
    it("registers every enhanced tool once, idempotently", () => {
      agentManager.dispose();
      registerEnhancedTools();
      registerEnhancedTools();

      for (const tool of enhancedTools) {
        expect(agentManager.getTool(tool.id)).toBeDefined();
      }
      // A second call must not throw on the already-registered ids.
      expect(agentManager.getTools().length).toBe(enhancedTools.length);
    });
  });
});
