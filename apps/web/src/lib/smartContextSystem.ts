import type { GitStatusResult, NativeApi, ProjectListDirectoriesResult } from "@iishko/contracts";

import { ensureNativeApi } from "~/nativeApi";
import type {
  ClassInfo,
  DependencyInfo,
  DirectoryInfo,
  FileContext,
  FunctionInfo,
  GitInfo,
  ProjectContext,
  ProjectStructure,
} from "~/types/agent";

/**
 * Smart Context System
 *
 * Builds a project snapshot for agent surfaces from the real host boundaries:
 * `projects.listDirectories`, `projects.readFile`, `projects.searchEntries` and
 * `git.status`. Fields the host cannot answer stay `null`/empty and are marked
 * as such in the context types, instead of being filled with plausible values.
 */

const ANALYZE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "md",
  "css",
  "scss",
]);

const MAX_ANALYZED_FILES = 300;
const MAX_WALK_DEPTH = 8;
const SKIPPED_DIRECTORY_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  "vendor",
]);

function lastSegment(path: string): string {
  return path.split("/").pop() ?? path;
}
const ENTRY_POINT_NAMES = new Set([
  "index.ts",
  "index.tsx",
  "main.ts",
  "main.tsx",
  "app.ts",
  "app.tsx",
  "page.tsx",
]);

/**
 * Bounded recursive directory walk.
 *
 * `projects.listDirectories` lists a single level and ignores the contract's
 * `depth`, so callers that want a tree must walk it themselves. The walk stops
 * at `maxDepth` levels and `MAX_WALKED_DIRECTORIES` directories so a deep or wide
 * repository cannot stall the agent surfaces.
 */
export const MAX_WALKED_DIRECTORIES = 500;

export interface WorkspaceWalkResult {
  files: string[];
  directories: string[];
}

export async function collectWorkspaceEntries(
  api: NativeApi,
  options: {
    cwd: string;
    maxDepth: number;
    includeFiles?: boolean;
    shouldDescend?: (relativePath: string) => boolean;
  },
): Promise<WorkspaceWalkResult> {
  const files: string[] = [];
  const directories: string[] = [];
  let frontier: string[] = [""];

  for (let level = 0; level < Math.max(0, options.maxDepth); level += 1) {
    if (frontier.length === 0 || directories.length >= MAX_WALKED_DIRECTORIES) break;
    const next: string[] = [];

    for (const relativePath of frontier) {
      if (directories.length >= MAX_WALKED_DIRECTORIES) break;
      let listing: ProjectListDirectoriesResult;
      try {
        listing = await api.projects.listDirectories({
          cwd: options.cwd,
          ...(relativePath ? { relativePath } : {}),
          includeFiles: options.includeFiles !== false,
        });
      } catch {
        // An unreadable directory is skipped, not fabricated.
        continue;
      }

      for (const entry of listing.entries) {
        if (entry.kind === "directory") {
          const shouldDescend =
            options.shouldDescend?.(entry.path) ??
            !SKIPPED_DIRECTORY_NAMES.has(lastSegment(entry.path));
          if (!shouldDescend) continue;
          directories.push(entry.path);
          next.push(entry.path);
        } else if (options.includeFiles !== false) {
          files.push(entry.path);
        }
      }
    }
    frontier = next;
  }

  return { files, directories };
}

export interface ContextSuggestion {
  type: string;
  title: string;
  description: string;
  confidence: number;
  action: string;
  data: Record<string, unknown>;
}

export interface SmartContextOptions {
  /** Injected for tests; defaults to the app's `ensureNativeApi`. */
  readonly nativeApi?: NativeApi | undefined;
}

function extensionOf(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase();
}

function languageOf(path: string): string {
  switch (extensionOf(path)) {
    case "ts":
    case "tsx":
      return "typescript";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "javascript";
    case "json":
      return "json";
    case "md":
      return "markdown";
    case "css":
      return "css";
    case "scss":
      return "scss";
    default:
      return "unknown";
  }
}

function fileTypeOf(relativePath: string): FileContext["type"] {
  const lower = relativePath.toLowerCase();
  if (/\.(test|spec)\.[^.]+$/.test(lower) || lower.includes("/__tests__/")) return "test";
  if (lower.endsWith(".json") || lower.includes("config.") || lower.includes("config/")) {
    return "config";
  }
  if (lower.endsWith(".md") || lower.includes("docs/")) return "documentation";
  if (/\.(png|jpe?g|gif|svg|webp|ico|mp4|webm|mp3|wav)$/.test(lower)) return "asset";
  if (lower.startsWith("dist/") || lower.startsWith("build/") || lower.startsWith("out/")) {
    return "build";
  }
  return "source";
}

/** Decision-point count — the same measure the code-analysis tool reports. */
export function countComplexity(content: string): number {
  const patterns = [/\bif\s*\(/g, /\bfor\s*\(/g, /\bwhile\s*\(/g, /\bcase\s+/g, /\bcatch\s*\(/g];
  let complexity = 1;
  for (const pattern of patterns) complexity += content.match(pattern)?.length ?? 0;
  // Ternary `?` without counting optional chaining (`?.`) or nullish coalescing (`??`).
  const ternaries = content.match(/\?(?![.?])/g)?.length ?? 0;
  return complexity + ternaries;
}

export function extractImports(content: string, language: string): string[] {
  if (language !== "typescript" && language !== "javascript") return [];
  const imports: string[] = [];
  const staticImport = /import\s+[^'"]*?from\s+['"]([^'"]+)['"]/g;
  const sideEffectImport = /import\s+['"]([^'"]+)['"]/g;
  for (const pattern of [staticImport, sideEffectImport]) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
      const specifier = match[1];
      if (specifier) imports.push(specifier);
    }
  }
  return [...new Set(imports)];
}

export function extractExports(content: string, language: string): string[] {
  if (language !== "typescript" && language !== "javascript") return [];
  const exports = new Set<string>();
  const patterns = [
    /export\s+(?:default\s+)?(?:async\s+)?function\s+(\w+)/g,
    /export\s+(?:default\s+)?class\s+(\w+)/g,
    /export\s+(?:const|let|var)\s+(\w+)/g,
    /export\s+(?:type|interface|enum)\s+(\w+)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
      if (match[1]) exports.add(match[1]);
    }
  }
  return [...exports];
}

export function extractFunctions(content: string): FunctionInfo[] {
  const functions: FunctionInfo[] = [];
  const lines = content.split("\n");
  const patterns = [
    /^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/,
    /^\s*(?:export\s+)?(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(/,
  ];
  lines.forEach((line, index) => {
    for (const pattern of patterns) {
      const match = pattern.exec(line);
      if (match?.[1]) {
        functions.push({
          name: match[1],
          parameters: [],
          returnType: "unknown",
          lineStart: index + 1,
          lineEnd: index + 1,
        });
        return;
      }
    }
  });
  return functions;
}

export function extractClasses(content: string): ClassInfo[] {
  const classes: ClassInfo[] = [];
  content.split("\n").forEach((line, index) => {
    const match = /^\s*(?:export\s+)?class\s+(\w+)/.exec(line);
    if (match?.[1]) {
      classes.push({
        name: match[1],
        methods: [],
        properties: [],
        lineStart: index + 1,
        lineEnd: index + 1,
      });
    }
  });
  return classes;
}

function toGitInfo(status: GitStatusResult): GitInfo {
  return {
    branch: status.branch,
    commit: null,
    remoteUrl: null,
    hasUncommittedChanges: status.hasWorkingTreeChanges,
    modifiedFiles: status.workingTree.files.map((file) => file.path),
    stagedFiles: [],
  };
}

function toDirectoryPurpose(relativePath: string): DirectoryInfo["purpose"] {
  const lower = relativePath.toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (base === "test" || base === "tests" || base === "__tests__") return "test";
  if (base === "docs" || base === "documentation") return "documentation";
  if (base === "assets" || base === "public" || base === "static") return "assets";
  if (base === "dist" || base === "build" || base === "out") return "build";
  if (base === "tmp" || base === "temp" || base === ".cache") return "temp";
  if (base === "config" || base === "configs") return "config";
  return "source";
}

export class SmartContextSystem {
  private context: ProjectContext | null = null;
  private readonly nativeApiOverride: NativeApi | undefined;
  private readonly contextListeners = new Set<(context: ProjectContext) => void>();
  private analyzing: Promise<ProjectContext> | null = null;

  constructor(options: SmartContextOptions = {}) {
    this.nativeApiOverride = options.nativeApi;
  }

  onContext(listener: (context: ProjectContext) => void): () => void {
    this.contextListeners.add(listener);
    return () => {
      this.contextListeners.delete(listener);
    };
  }

  /**
   * Analyzes `projectPath`. Concurrent calls share the in-flight analysis rather
   * than rejecting or starting a second full scan.
   */
  async initialize(projectPath: string): Promise<ProjectContext> {
    if (this.analyzing) return this.analyzing;

    const run = this.analyzeProject(projectPath);
    this.analyzing = run;
    try {
      const context = await run;
      this.context = context;
      for (const listener of this.contextListeners) listener(context);
      return context;
    } finally {
      this.analyzing = null;
    }
  }

  /** Drops the cached snapshot and any subscriptions. */
  dispose(): void {
    this.context = null;
    this.analyzing = null;
    this.contextListeners.clear();
  }

  getContext(): ProjectContext | null {
    return this.context;
  }

  getFileContext(filePath: string): FileContext | null {
    if (!this.context) return null;
    return this.context.files.find((file) => file.path === filePath) ?? null;
  }

  getRelevantFiles(query: string, limit = 10): FileContext[] {
    if (!this.context) return [];
    return this.context.files
      .map((file) => ({ file, relevance: this.calculateRelevance(file, query) }))
      .filter((item) => item.relevance > 0.1)
      .toSorted((left, right) => right.relevance - left.relevance)
      .slice(0, limit)
      .map((item) => item.file);
  }

  getSuggestions(currentFile?: string, selectedText?: string): ContextSuggestion[] {
    if (!this.context) return [];
    const suggestions: ContextSuggestion[] = [];

    if (currentFile) {
      const fileContext = this.getFileContext(currentFile);
      if (fileContext) suggestions.push(...this.getFileSuggestions(fileContext));
    }
    if (selectedText) suggestions.push(...this.getTextSuggestions(selectedText));
    suggestions.push(...this.getProjectSuggestions());

    return suggestions.toSorted((left, right) => right.confidence - left.confidence);
  }

  private api(): NativeApi {
    return this.nativeApiOverride ?? ensureNativeApi();
  }

  private async analyzeProject(projectPath: string): Promise<ProjectContext> {
    const api = this.api();
    const [files, gitInfo] = await Promise.all([
      this.analyzeFiles(api, projectPath),
      this.readGit(api, projectPath),
    ]);
    const structure = this.buildStructure(files);
    return {
      rootPath: projectPath,
      files,
      dependencies: await this.analyzeDependencies(api, projectPath),
      gitInfo,
      structure,
      lastAnalyzed: new Date(),
    };
  }

  private async analyzeFiles(api: NativeApi, projectPath: string): Promise<FileContext[]> {
    const walk = await collectWorkspaceEntries(api, {
      cwd: projectPath,
      maxDepth: MAX_WALK_DEPTH,
      includeFiles: true,
      shouldDescend: (path) => !SKIPPED_DIRECTORY_NAMES.has(lastSegment(path)),
    });

    const candidates = walk.files
      .filter((path) => ANALYZE_EXTENSIONS.has(extensionOf(path)))
      .slice(0, MAX_ANALYZED_FILES);

    const files: FileContext[] = [];
    for (const relativePath of candidates) {
      try {
        const read = await api.projects.readFile({ cwd: projectPath, relativePath });
        const language = languageOf(relativePath);
        files.push({
          path: relativePath,
          relativePath,
          type: fileTypeOf(relativePath),
          language,
          size: read.contents.length,
          lastModified: null,
          truncated: read.truncated,
          complexity: countComplexity(read.contents),
          imports: extractImports(read.contents, language),
          exports: extractExports(read.contents, language),
          functions: extractFunctions(read.contents),
          classes: extractClasses(read.contents),
        });
      } catch {
        // A file the host refuses to read (binary, permission, race) is skipped,
        // not replaced with a synthetic entry.
      }
    }
    return files;
  }

  private async analyzeDependencies(
    api: NativeApi,
    projectPath: string,
  ): Promise<DependencyInfo[]> {
    try {
      const manifestFile = await api.projects.readFile({
        cwd: projectPath,
        relativePath: "package.json",
      });
      const parsed: unknown = JSON.parse(manifestFile.contents);
      if (typeof parsed !== "object" || parsed === null) return [];
      const manifest = parsed as Record<string, unknown>;
      const dependencies: DependencyInfo[] = [];
      const collect = (source: unknown, type: DependencyInfo["type"]): void => {
        if (typeof source !== "object" || source === null) return;
        for (const [name, version] of Object.entries(source as Record<string, unknown>)) {
          dependencies.push({
            name,
            version: typeof version === "string" ? version : String(version),
            type,
          });
        }
      };
      collect(manifest.dependencies, "production");
      collect(manifest.devDependencies, "development");
      collect(manifest.peerDependencies, "peer");
      collect(manifest.optionalDependencies, "optional");
      return dependencies;
    } catch {
      return [];
    }
  }

  private async readGit(api: NativeApi, projectPath: string): Promise<GitInfo | null> {
    try {
      const status = await api.git.status({ cwd: projectPath });
      return toGitInfo(status);
    } catch {
      // Non-git folder or host without git: the caller sees "unknown", not a
      // fake branch name.
      return null;
    }
  }

  private buildStructure(files: FileContext[]): ProjectStructure {
    const directories = new Map<string, DirectoryInfo>();
    for (const file of files) {
      const segments = file.relativePath.split("/");
      const directory = segments.length > 1 ? segments.slice(0, -1).join("/") : ".";
      const existing = directories.get(directory);
      if (existing) {
        existing.fileCount += 1;
        continue;
      }
      directories.set(directory, {
        path: directory,
        fileCount: 1,
        subdirectories: [],
        purpose: toDirectoryPurpose(directory),
      });
    }

    for (const path of directories.keys()) {
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null;
      const parentInfo = parent ? directories.get(parent) : undefined;
      if (parentInfo && !parentInfo.subdirectories.includes(path)) {
        parentInfo.subdirectories.push(path);
      }
    }

    return {
      directories: [...directories.values()].toSorted((left, right) =>
        left.path.localeCompare(right.path),
      ),
      entryPoints: files
        .map((file) => file.relativePath)
        .filter((path) => ENTRY_POINT_NAMES.has(path.split("/").pop() ?? path)),
      testFiles: files.filter((file) => file.type === "test").map((file) => file.relativePath),
      configFiles: files.filter((file) => file.type === "config").map((file) => file.relativePath),
      documentation: files
        .filter((file) => file.type === "documentation")
        .map((file) => file.relativePath),
    };
  }

  private calculateRelevance(file: FileContext, query: string): number {
    const needle = query.toLowerCase();
    if (!needle) return 0;
    let relevance = 0;
    if (file.relativePath.toLowerCase().includes(needle)) relevance += 0.8;
    if (file.functions.some((fn) => fn.name.toLowerCase().includes(needle))) relevance += 0.6;
    if (file.classes.some((cls) => cls.name.toLowerCase().includes(needle))) relevance += 0.6;
    if (file.imports.some((specifier) => specifier.toLowerCase().includes(needle)))
      relevance += 0.4;
    if (file.exports.some((name) => name.toLowerCase().includes(needle))) relevance += 0.4;
    return Math.min(relevance, 1);
  }

  private getFileSuggestions(file: FileContext): ContextSuggestion[] {
    const suggestions: ContextSuggestion[] = [];
    if (file.complexity > 10) {
      suggestions.push({
        type: "refactor",
        title: "Consider refactoring",
        description: `File has high complexity (${file.complexity}). Consider breaking it down.`,
        confidence: 0.8,
        action: "refactor-file",
        data: { filePath: file.path },
      });
    }
    if (file.type === "source" && !this.hasCorrespondingTest(file)) {
      suggestions.push({
        type: "test",
        title: "Add tests",
        description: "No corresponding test file was found in the analyzed set.",
        confidence: 0.7,
        action: "generate-tests",
        data: { filePath: file.path },
      });
    }
    if (file.size > 100_000) {
      suggestions.push({
        type: "split",
        title: "Consider splitting",
        description: "Large file detected. Consider splitting into smaller modules.",
        confidence: 0.6,
        action: "split-file",
        data: { filePath: file.path },
      });
    }
    return suggestions;
  }

  private getTextSuggestions(text: string): ContextSuggestion[] {
    const suggestions: ContextSuggestion[] = [];
    if (/TODO|FIXME|HACK|XXX/i.test(text)) {
      suggestions.push({
        type: "todo",
        title: "Address TODO",
        description: "Found TODO/FIXME comment. Consider addressing it.",
        confidence: 0.9,
        action: "create-task",
        data: { text },
      });
    }
    if (/console\.log/.test(text)) {
      suggestions.push({
        type: "cleanup",
        title: "Remove console.log",
        description: "Consider removing debug console.log statements.",
        confidence: 0.8,
        action: "remove-debug",
        data: { text },
      });
    }
    return suggestions;
  }

  private getProjectSuggestions(): ContextSuggestion[] {
    if (!this.context) return [];
    const suggestions: ContextSuggestion[] = [];
    const sourceFiles = this.context.files.filter((file) => file.type === "source");
    if (sourceFiles.length === 0) return suggestions;
    const testRatio = this.context.structure.testFiles.length / sourceFiles.length;
    if (testRatio < 0.5) {
      suggestions.push({
        type: "testing",
        title: "Improve test coverage",
        description: `Only ${Math.round(testRatio * 100)}% of analyzed source files have a sibling test.`,
        confidence: 0.6,
        action: "improve-coverage",
        data: { ratio: testRatio },
      });
    }
    return suggestions;
  }

  private hasCorrespondingTest(file: FileContext): boolean {
    if (!this.context) return false;
    const testPath = file.relativePath.replace(/\.(ts|tsx|js|jsx)$/, ".test.$1");
    return this.context.files.some((candidate) => candidate.relativePath === testPath);
  }
}

/** Process-wide context snapshot shared by agent surfaces. */
export const smartContextSystem = new SmartContextSystem();
