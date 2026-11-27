export interface WorkspaceScanOptions {
  root: string;
  maxDepth?: number;
  maxFiles?: number;
  includeHidden?: boolean;
}

export interface WorkspaceFile {
  relativePath: string;
  size: number;
  modifiedMs?: number;
  extension?: string;
}

export interface WorkspaceIndex {
  files: WorkspaceFile[];
  errors: string[];
  truncated: boolean;
}

export interface WorkspaceSearchOptions {
  root: string;
  query: string;
  maxFiles?: number;
  maxResults?: number;
  caseSensitive?: boolean;
}

export interface WorkspaceSearchMatch {
  relativePath: string;
  lineNumber: number;
  column: number;
  line: string;
}

export interface WorkspaceSearchResult {
  matches: WorkspaceSearchMatch[];
  errors: string[];
  filesSearched: number;
  truncated: boolean;
}

export function indexWorkspace(options: WorkspaceScanOptions): Promise<WorkspaceIndex>;
export function searchWorkspace(options: WorkspaceSearchOptions): Promise<WorkspaceSearchResult>;
export interface SearchFilesOptions {
  root: string;
  files: string[];
  query: string;
  maxResultsPerFile?: number;
  maxFileBytes?: number;
  timeBudgetMs?: number;
  maxLineChars?: number;
}

export interface SearchFilesResult {
  matches: WorkspaceSearchMatch[];
  errors: string[];
  filesSearched: number;
  totalMatches: number;
  truncated: boolean;
}

export function searchFiles(options: SearchFilesOptions): Promise<SearchFilesResult>;
export function hashFileBlake3(path: string): Promise<string>;
