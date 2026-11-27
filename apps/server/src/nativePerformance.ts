// FILE: nativePerformance.ts
// Purpose: Optional Rust N-API accelerator with a safe JavaScript fallback.
// Layer: Server native performance boundary

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface NativeSearchMatch {
  relativePath: string;
  lineNumber: number;
  column: number;
  line: string;
}

export interface NativeSearchFilesResult {
  matches: NativeSearchMatch[];
  errors: string[];
  filesSearched: number;
  totalMatches: number;
  truncated: boolean;
}

export interface NativePerformance {
  searchFiles(options: {
    root: string;
    files: string[];
    query: string;
    maxResultsPerFile?: number;
    maxFileBytes?: number;
    timeBudgetMs?: number;
    maxLineChars?: number;
  }): Promise<NativeSearchFilesResult>;
}

let cached: NativePerformance | null | undefined;
let override: NativePerformance | null | undefined;

export function setNativePerformanceForTests(value: NativePerformance | null | undefined): void {
  override = value;
  cached = undefined;
}

export function getNativePerformance(): NativePerformance | null {
  if (override !== undefined) return override;
  if (cached !== undefined) return cached;
  if (process.env.IISHKO_DISABLE_NATIVE_SEARCH === "1") {
    cached = null;
    return cached;
  }

  const require = createRequire(import.meta.url);
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const resourcesPath = Reflect.get(process, "resourcesPath");
  const candidates = [
    process.env.IISHKO_NATIVE_PERFORMANCE_PATH,
    ...(typeof resourcesPath === "string"
      ? [path.join(resourcesPath, "native/iishko-performance")]
      : []),
    path.resolve(moduleDir, "../../../rust"),
    path.resolve(process.cwd(), "rust"),
  ].filter(
    (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
  );

  for (const candidate of candidates) {
    try {
      const addon = require(candidate) as Partial<NativePerformance>;
      if (typeof addon.searchFiles === "function") {
        cached = addon as NativePerformance;
        return cached;
      }
    } catch {
      // Optional native addon: packaged and source builds can both use the JS fallback.
    }
  }
  cached = null;
  return cached;
}
