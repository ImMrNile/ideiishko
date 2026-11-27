import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeApi } from "@iishko/contracts";

import {
  SmartContextSystem,
  collectWorkspaceEntries,
  countComplexity,
  extractExports,
  extractFunctions,
  extractImports,
} from "./smartContextSystem";

const CWD = "/workspace";

function makeApi(overrides: Partial<Record<string, unknown>> = {}): NativeApi {
  const api = {
    projects: {
      listDirectories: vi.fn(async () => ({ entries: [] })),
      readFile: vi.fn(async ({ relativePath }: { relativePath: string }) => ({
        relativePath,
        contents: "",
        truncated: false,
        version: null,
        encoding: null,
        lineEnding: null,
      })),
      writeFile: vi.fn(),
      searchContent: vi.fn(),
      searchEntries: vi.fn(),
      discoverScripts: vi.fn(),
      ...(overrides.projects as object | undefined),
    },
    git: {
      status: vi.fn(async () => {
        throw new Error("not a git repository");
      }),
      ...(overrides.git as object | undefined),
    },
  } as unknown as NativeApi;
  return api;
}

/**
 * `projects.listDirectories` is single-level: it returns the direct children of
 * the requested `relativePath` (or the root). This helper mirrors that so the
 * walker is exercised the way the host actually behaves.
 */
function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

function parentOf(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

function listingOf(entries: Array<{ path: string; kind: "file" | "directory" }>) {
  return (input: { relativePath?: string } = {}) => {
    const requested = input.relativePath ?? "";
    return {
      entries: entries
        .filter((entry) => parentOf(entry.path) === requested)
        .map((entry) => ({
          path: entry.path,
          name: baseName(entry.path),
          kind: entry.kind,
          hasChildren: true,
        })),
    };
  };
}

describe("smart context system", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("parsers", () => {
    it("counts decision points including else-if and ternaries", () => {
      expect(countComplexity("const a = x ? 1 : 2;")).toBe(2);
      expect(countComplexity("function f() { if (a) {} else if (b) {} }")).toBe(3);
    });

    it("extracts static and side-effect imports without duplicates", () => {
      const source = [
        'import { a } from "~/a";',
        'import "~/side-effect";',
        'import b from "~/b";',
      ].join("\n");
      expect(extractImports(source, "typescript").toSorted()).toEqual([
        "~/a",
        "~/b",
        "~/side-effect",
      ]);
    });

    it("ignores imports for non-JS languages", () => {
      expect(extractImports('@import "x";', "css")).toEqual([]);
    });

    it("extracts exported functions, classes, consts, and types", () => {
      const source = [
        "export function alpha() {}",
        "export default class Beta {}",
        "export const gamma = 1;",
        "export type Delta = string;",
      ].join("\n");
      expect(extractExports(source, "typescript").toSorted()).toEqual([
        "Beta",
        "Delta",
        "alpha",
        "gamma",
      ]);
    });

    it("records function and class line positions", () => {
      const source = ["const a = 1;", "export function foo() {}", "export class Bar {}"].join("\n");
      expect(extractFunctions(source)).toMatchObject([{ name: "foo", lineStart: 2 }]);
      expect(extractFunctions(source)[0]?.parameters).toEqual([]);
    });
  });

  describe("collectWorkspaceEntries", () => {
    function treeApi() {
      return makeApi({
        projects: {
          listDirectories: vi.fn(async (input: { relativePath?: string } = {}) =>
            listingOf([
              { path: "src", kind: "directory" },
              { path: "src/deep", kind: "directory" },
              { path: "src/a.ts", kind: "file" },
              { path: "src/deep/b.ts", kind: "file" },
              { path: "node_modules", kind: "directory" },
              { path: "node_modules/c.ts", kind: "file" },
            ])(input),
          ),
        },
      });
    }

    it("walks one level per call because the host ignores contract depth", async () => {
      const api = treeApi();
      const walk = await collectWorkspaceEntries(api, {
        cwd: CWD,
        maxDepth: 3,
        includeFiles: true,
        shouldDescend: (path) => path !== "node_modules",
      });

      expect(walk.files.toSorted()).toEqual(["src/a.ts", "src/deep/b.ts"]);
      expect(walk.directories.toSorted()).toEqual(["src", "src/deep"]);
      // One call for the root, one for `src`, one for `src/deep`.
      expect(api.projects.listDirectories).toHaveBeenCalledTimes(3);
    });

    it("honours maxDepth", async () => {
      const walk = await collectWorkspaceEntries(treeApi(), {
        cwd: CWD,
        maxDepth: 1,
        includeFiles: true,
      });

      expect(walk.directories).toContain("src");
      expect(walk.files).toEqual([]);
    });

    it("skips unreadable directories instead of failing the whole walk", async () => {
      let calls = 0;
      const api = makeApi({
        projects: {
          listDirectories: vi.fn(async () => {
            calls += 1;
            if (calls === 1) {
              return listingOf([
                { path: "src", kind: "directory" },
                { path: "root.ts", kind: "file" },
              ])({});
            }
            throw new Error("EACCES");
          }),
        },
      });

      const walk = await collectWorkspaceEntries(api, {
        cwd: CWD,
        maxDepth: 3,
        includeFiles: true,
      });

      expect(walk.files).toEqual(["root.ts"]);
      expect(walk.directories).toEqual(["src"]);
    });
  });

  describe("initialize", () => {
    it("builds the snapshot from listDirectories, readFile, and git.status", async () => {
      const projects = {
        listDirectories: vi.fn(async (input: { relativePath?: string } = {}) =>
          listingOf([
            { path: "src", kind: "directory" },
            { path: "src/a.ts", kind: "file" },
            { path: "src/a.test.ts", kind: "file" },
            { path: "package.json", kind: "file" },
            { path: "README.md", kind: "file" },
            { path: "assets/logo.png", kind: "file" },
          ])(input),
        ),
        readFile: vi.fn(async ({ relativePath }: { relativePath: string }) => ({
          relativePath,
          contents:
            relativePath === "package.json"
              ? JSON.stringify({ dependencies: { effect: "3.0.0" } })
              : relativePath === "README.md"
                ? "# Title\n"
                : 'import { x } from "effect";\nexport function a() {}\n',
          truncated: false,
          version: null,
          encoding: null,
          lineEnding: null,
        })),
      };
      const git = {
        status: vi.fn(async () => ({
          branch: "main",
          hasWorkingTreeChanges: true,
          workingTree: {
            files: [{ path: "src/a.ts", insertions: 1, deletions: 0 }],
            insertions: 1,
            deletions: 0,
          },
          hasUpstream: false,
          upstreamBranch: null,
          aheadCount: 0,
          behindCount: 0,
          pr: null,
        })),
      };
      const system = new SmartContextSystem({ nativeApi: makeApi({ projects, git }) });

      const context = await system.initialize(CWD);

      expect(context.rootPath).toBe(CWD);
      expect(context.files.map((file) => file.relativePath).toSorted()).toEqual([
        "README.md",
        "package.json",
        "src/a.test.ts",
        "src/a.ts",
      ]);
      const sourceFile = context.files.find((file) => file.relativePath === "src/a.ts");
      expect(sourceFile).toMatchObject({ language: "typescript", type: "source" });
      expect(sourceFile?.imports).toEqual(["effect"]);
      expect(sourceFile?.exports).toEqual(["a"]);
      expect(context.structure.testFiles).toContain("src/a.test.ts");
      expect(context.structure.documentation).toContain("README.md");
      expect(context.dependencies).toMatchObject([{ name: "effect", type: "production" }]);
      expect(context.gitInfo).toMatchObject({
        branch: "main",
        hasUncommittedChanges: true,
        commit: null,
        stagedFiles: [],
      });
    });

    it("leaves gitInfo null and mtime unknown instead of fabricating them", async () => {
      const system = new SmartContextSystem({ nativeApi: makeApi() });

      const context = await system.initialize(CWD);

      expect(context.gitInfo).toBeNull();
      expect(context.files).toEqual([]);
    });

    it("returns an empty snapshot when the directory listing fails", async () => {
      const projects = { listDirectories: vi.fn(async () => Promise.reject(new Error("denied"))) };
      const system = new SmartContextSystem({ nativeApi: makeApi({ projects }) });

      await expect(system.initialize(CWD)).resolves.toMatchObject({ files: [], dependencies: [] });
    });

    it("skips files the host refuses to read rather than inventing entries", async () => {
      const projects = {
        listDirectories: vi.fn(async (input: { relativePath?: string } = {}) =>
          listingOf([
            { path: "ok.ts", kind: "file" },
            { path: "broken.ts", kind: "file" },
          ])(input),
        ),
        readFile: vi.fn(async ({ relativePath }: { relativePath: string }) => {
          if (relativePath === "broken.ts") throw new Error("EACCES");
          return {
            relativePath,
            contents: "export const ok = 1;\n",
            truncated: false,
            version: null,
            encoding: null,
            lineEnding: null,
          };
        }),
      };
      const system = new SmartContextSystem({ nativeApi: makeApi({ projects }) });

      const context = await system.initialize(CWD);

      expect(context.files.map((file) => file.relativePath)).toEqual(["ok.ts"]);
    });

    it("shares one in-flight analysis for concurrent initialize calls", async () => {
      let resolveListing: ((value: unknown) => void) | undefined;
      const listDirectories = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveListing = resolve;
          }),
      );
      const system = new SmartContextSystem({
        nativeApi: makeApi({ projects: { listDirectories } }),
      });

      const first = system.initialize(CWD);
      const second = system.initialize(CWD);
      expect(listDirectories).toHaveBeenCalledTimes(1);

      resolveListing?.({ entries: [] });
      await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    });

    it("notifies context subscribers and stops after unsubscribe", async () => {
      const system = new SmartContextSystem({ nativeApi: makeApi() });
      const listener = vi.fn();
      const unsubscribe = system.onContext(listener);

      await system.initialize(CWD);
      expect(listener).toHaveBeenCalledTimes(1);

      unsubscribe();
      await system.initialize(CWD);
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  describe("queries", () => {
    async function analyzedSystem() {
      const projects = {
        listDirectories: vi.fn(async (input: { relativePath?: string } = {}) =>
          listingOf([
            { path: "src", kind: "directory" },
            { path: "src/alpha.ts", kind: "file" },
            { path: "src/beta.ts", kind: "file" },
          ])(input),
        ),
        readFile: vi.fn(async ({ relativePath }: { relativePath: string }) => ({
          relativePath,
          contents:
            relativePath === "src/alpha.ts"
              ? "export function alpha() { if (a) { if (b) {} } }\n// TODO fix\n"
              : "export const beta = 1;\n",
          truncated: false,
          version: null,
          encoding: null,
          lineEnding: null,
        })),
      };
      const system = new SmartContextSystem({ nativeApi: makeApi({ projects }) });
      await system.initialize(CWD);
      return system;
    }

    it("ranks files by name, export, and import relevance", async () => {
      const system = await analyzedSystem();
      const relevant = system.getRelevantFiles("alpha");
      expect(relevant[0]?.relativePath).toBe("src/alpha.ts");
    });

    it("returns only file contexts that exist", async () => {
      const system = await analyzedSystem();
      expect(system.getFileContext("src/alpha.ts")?.relativePath).toBe("src/alpha.ts");
      expect(system.getFileContext("src/missing.ts")).toBeNull();
    });

    it("suggests tests only for source files without a sibling test", async () => {
      const system = await analyzedSystem();
      const suggestions = system.getSuggestions("src/alpha.ts");
      expect(suggestions.some((entry) => entry.action === "generate-tests")).toBe(true);
    });

    it("flags TODO and console.log in selected text", async () => {
      const system = await analyzedSystem();
      const suggestions = system.getSuggestions(undefined, "// TODO\nconsole.log(x);");
      expect(suggestions.map((entry) => entry.action)).toEqual(
        expect.arrayContaining(["create-task", "remove-debug"]),
      );
    });
  });

  describe("dispose", () => {
    it("clears the snapshot and listeners", async () => {
      const system = new SmartContextSystem({ nativeApi: makeApi() });
      await system.initialize(CWD);
      expect(system.getContext()).not.toBeNull();

      system.dispose();
      expect(system.getContext()).toBeNull();
      expect(system.onContext(() => undefined)).toBeTypeOf("function");
    });
  });
});
