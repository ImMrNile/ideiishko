use memmap2::Mmap;
use napi::{Error, Result};
use napi_derive::napi;
use rayon::prelude::*;
use std::borrow::Cow;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};
use walkdir::{DirEntry, WalkDir};

const DEFAULT_MAX_DEPTH: u32 = 8;
const DEFAULT_MAX_FILES: u32 = 10_000;
const MAX_FILES_LIMIT: u32 = 100_000;
const MAX_SEARCH_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_ERROR_COUNT: usize = 100;
const MAX_MATCH_LINE_CHARS: usize = 1_000;
const SKIPPED_DIRECTORIES: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".turbo",
    ".cache",
    "coverage",
    "vendor",
];

#[derive(Debug)]
#[napi(object)]
pub struct WorkspaceScanOptions {
    pub root: String,
    pub max_depth: Option<u32>,
    pub max_files: Option<u32>,
    pub include_hidden: Option<bool>,
}

#[derive(Debug)]
#[napi(object)]
pub struct WorkspaceFile {
    pub relative_path: String,
    pub size: f64,
    pub modified_ms: Option<f64>,
    pub extension: Option<String>,
}

#[derive(Debug)]
#[napi(object)]
pub struct WorkspaceIndex {
    pub files: Vec<WorkspaceFile>,
    pub errors: Vec<String>,
    pub truncated: bool,
}

#[derive(Debug)]
#[napi(object)]
pub struct WorkspaceSearchOptions {
    pub root: String,
    pub query: String,
    pub max_files: Option<u32>,
    pub max_results: Option<u32>,
    pub case_sensitive: Option<bool>,
}

#[derive(Debug)]
#[napi(object)]
pub struct WorkspaceSearchMatch {
    pub relative_path: String,
    pub line_number: u32,
    pub column: u32,
    pub line: String,
}

#[derive(Debug)]
#[napi(object)]
pub struct WorkspaceSearchResult {
    pub matches: Vec<WorkspaceSearchMatch>,
    pub errors: Vec<String>,
    pub files_searched: u32,
    pub truncated: bool,
}

#[derive(Debug)]
#[napi(object)]
pub struct SearchFilesOptions {
    pub root: String,
    pub files: Vec<String>,
    pub query: String,
    pub max_results_per_file: Option<u32>,
    pub max_file_bytes: Option<f64>,
    pub time_budget_ms: Option<u32>,
    pub max_line_chars: Option<u32>,
}

#[derive(Debug)]
#[napi(object)]
pub struct SearchFilesResult {
    pub matches: Vec<WorkspaceSearchMatch>,
    pub errors: Vec<String>,
    pub files_searched: u32,
    pub total_matches: u32,
    pub truncated: bool,
}

#[derive(Clone)]
struct ScannedFile {
    absolute_path: PathBuf,
    relative_path: String,
    size: u64,
    modified_ms: Option<f64>,
    extension: Option<String>,
}

impl ScannedFile {
    fn public_entry(&self) -> WorkspaceFile {
        WorkspaceFile {
            relative_path: self.relative_path.clone(),
            size: self.size as f64,
            modified_ms: self.modified_ms,
            extension: self.extension.clone(),
        }
    }
}

fn reason(error: impl std::fmt::Display) -> Error {
    Error::from_reason(error.to_string())
}

fn push_error(errors: &Mutex<Vec<String>>, error: String) {
    let mut guard = errors
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.len() < MAX_ERROR_COUNT {
        guard.push(error);
    }
}

fn should_visit(entry: &DirEntry, include_hidden: bool) -> bool {
    if entry.depth() == 0 || !entry.file_type().is_dir() {
        return true;
    }
    let name = entry.file_name().to_string_lossy();
    if SKIPPED_DIRECTORIES.contains(&name.as_ref()) {
        return false;
    }
    include_hidden || !name.starts_with('.')
}

fn canonical_root(root: &str) -> Result<PathBuf> {
    let path = Path::new(root);
    if !path.is_absolute() {
        return Err(reason("Workspace root must be an absolute path"));
    }
    let canonical = path
        .canonicalize()
        .map_err(|error| reason(format!("Cannot resolve workspace root {root}: {error}")))?;
    if !canonical.is_dir() {
        return Err(reason(format!("Workspace root is not a directory: {root}")));
    }
    Ok(canonical)
}

fn scan_files(
    root: &Path,
    max_depth: u32,
    max_files: u32,
    include_hidden: bool,
) -> (Vec<ScannedFile>, Vec<String>, bool) {
    let errors = Mutex::new(Vec::new());
    let files = Mutex::new(Vec::new());
    let truncated = AtomicBool::new(false);

    let walker = WalkDir::new(root)
        .max_depth(max_depth.max(1).min(64) as usize)
        .follow_links(false)
        .into_iter()
        .filter_entry(move |entry| should_visit(entry, include_hidden));

    for entry in walker {
        let files_guard = files
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if files_guard.len() >= max_files as usize {
            truncated.store(true, Ordering::Relaxed);
            break;
        }
        drop(files_guard);

        match entry {
            Ok(entry) if entry.file_type().is_file() => {
                let absolute_path = entry.path().to_path_buf();
                let metadata = match entry.metadata() {
                    Ok(metadata) => metadata,
                    Err(error) => {
                        push_error(
                            &errors,
                            format!("Cannot stat {}: {error}", absolute_path.display()),
                        );
                        continue;
                    }
                };
                let relative_path = absolute_path
                    .strip_prefix(root)
                    .unwrap_or(&absolute_path)
                    .to_string_lossy()
                    .replace('\\', "/");
                let modified_ms = metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_secs_f64() * 1_000.0);
                let extension = absolute_path
                    .extension()
                    .map(|extension| extension.to_string_lossy().to_lowercase());
                let mut files_guard = files
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if files_guard.len() < max_files as usize {
                    files_guard.push(ScannedFile {
                        absolute_path,
                        relative_path,
                        size: metadata.len(),
                        modified_ms,
                        extension,
                    });
                } else {
                    truncated.store(true, Ordering::Relaxed);
                    break;
                }
            }
            Ok(_) => {}
            Err(error) => push_error(&errors, error.to_string()),
        }
    }

    let mut files = files
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    files.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    let errors = errors
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    (files, errors, truncated.load(Ordering::Relaxed))
}

fn index_workspace_sync(options: WorkspaceScanOptions) -> Result<WorkspaceIndex> {
    let root = canonical_root(&options.root)?;
    let max_files = options
        .max_files
        .unwrap_or(DEFAULT_MAX_FILES)
        .max(1)
        .min(MAX_FILES_LIMIT);
    let (files, errors, truncated) = scan_files(
        &root,
        options.max_depth.unwrap_or(DEFAULT_MAX_DEPTH),
        max_files,
        options.include_hidden.unwrap_or(false),
    );
    Ok(WorkspaceIndex {
        files: files.iter().map(ScannedFile::public_entry).collect(),
        errors,
        truncated,
    })
}

fn search_workspace_sync(options: WorkspaceSearchOptions) -> Result<WorkspaceSearchResult> {
    if options.query.is_empty() {
        return Err(reason("Search query must not be empty"));
    }
    if options.query.len() > 1_024 {
        return Err(reason("Search query exceeds 1024 bytes"));
    }
    let root = canonical_root(&options.root)?;
    let max_files = options
        .max_files
        .unwrap_or(DEFAULT_MAX_FILES)
        .max(1)
        .min(MAX_FILES_LIMIT);
    let (files, scan_errors, scan_truncated) =
        scan_files(&root, DEFAULT_MAX_DEPTH, max_files, false);
    let max_results = options.max_results.unwrap_or(200).max(1).min(10_000) as usize;
    let case_sensitive = options.case_sensitive.unwrap_or(false);
    let query = if case_sensitive {
        options.query.clone()
    } else {
        options.query.to_lowercase()
    };

    let errors = Mutex::new(scan_errors);
    let matches = Mutex::new(Vec::new());
    let files_searched = AtomicU32::new(0);
    let match_count = AtomicUsize::new(0);
    let truncated = AtomicBool::new(scan_truncated);
    let stop = AtomicBool::new(false);

    files.par_iter().for_each(|file| {
        if stop.load(Ordering::Relaxed) || file.size > MAX_SEARCH_FILE_BYTES {
            return;
        }
        let bytes = match fs::read(&file.absolute_path) {
            Ok(bytes) => bytes,
            Err(error) => {
                push_error(
                    &errors,
                    format!("Cannot read {}: {error}", file.absolute_path.display()),
                );
                return;
            }
        };
        if bytes.iter().take(8_000).any(|byte| *byte == 0) {
            return;
        }
        let text = String::from_utf8_lossy(&bytes);
        files_searched.fetch_add(1, Ordering::Relaxed);

        for (line_index, line) in text.lines().enumerate() {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            let haystack = if case_sensitive {
                Cow::Borrowed(line)
            } else {
                Cow::Owned(line.to_lowercase())
            };
            if let Some(byte_column) = haystack.find(&query) {
                let result_index = match_count.fetch_add(1, Ordering::Relaxed);
                if result_index >= max_results {
                    truncated.store(true, Ordering::Relaxed);
                    stop.store(true, Ordering::Relaxed);
                    break;
                }
                let column = haystack[..byte_column].chars().count() as u32 + 1;
                let public_match = WorkspaceSearchMatch {
                    relative_path: file.relative_path.clone(),
                    line_number: line_index as u32 + 1,
                    column,
                    line: line.trim_end().chars().take(MAX_MATCH_LINE_CHARS).collect(),
                };
                matches
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .push(public_match);
                if result_index + 1 >= max_results {
                    truncated.store(true, Ordering::Relaxed);
                    stop.store(true, Ordering::Relaxed);
                    break;
                }
            }
        }
    });

    let mut matches = matches
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    matches.sort_by(|left, right| {
        left.relative_path
            .cmp(&right.relative_path)
            .then(left.line_number.cmp(&right.line_number))
            .then(left.column.cmp(&right.column))
    });
    if matches.len() > max_results {
        matches.truncate(max_results);
        truncated.store(true, Ordering::Relaxed);
    }
    let errors = errors
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    Ok(WorkspaceSearchResult {
        matches,
        errors,
        files_searched: files_searched.load(Ordering::Relaxed),
        truncated: truncated.load(Ordering::Relaxed),
    })
}

fn hash_file_sync(path: &str) -> Result<String> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(reason("File path must be absolute"));
    }
    let path = path
        .canonicalize()
        .map_err(|error| reason(format!("Cannot resolve file {}: {error}", path.display())))?;
    let metadata = path
        .metadata()
        .map_err(|error| reason(format!("Cannot stat file {}: {error}", path.display())))?;
    if !metadata.is_file() {
        return Err(reason(format!("Path is not a file: {}", path.display())));
    }
    if metadata.len() == 0 {
        return Ok(blake3::hash(b"").to_hex().to_string());
    }
    let file = fs::File::open(&path)
        .map_err(|error| reason(format!("Cannot open file {}: {error}", path.display())))?;
    // SAFETY: the file is opened read-only and kept alive for the entire mapping.
    // Hashing completes before either the map or file is dropped.
    let map = unsafe { Mmap::map(&file) }.map_err(|error| {
        reason(format!(
            "Cannot memory-map file {}: {error}",
            path.display()
        ))
    })?;
    Ok(blake3::hash(&map).to_hex().to_string())
}

fn safe_candidate(root: &Path, relative: &str) -> Option<(PathBuf, u64)> {
    if relative.is_empty() || relative.contains('\0') {
        return None;
    }
    let relative_path = Path::new(relative);
    if relative_path.is_absolute() {
        return None;
    }
    for component in relative_path.components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    let candidate = root.join(relative_path).canonicalize().ok()?;
    if !candidate.starts_with(root) {
        return None;
    }
    let metadata = candidate.metadata().ok()?;
    metadata.is_file().then_some((candidate, metadata.len()))
}

fn display_line(line: &str, max_chars: usize) -> String {
    let trimmed = line.trim_end();
    let units: Vec<u16> = trimmed.encode_utf16().collect();
    if units.len() > max_chars {
        format!(
            "{}…",
            String::from_utf16_lossy(&units[..max_chars.saturating_sub(1)])
        )
    } else {
        trimmed.to_string()
    }
}

fn search_files_sync(options: SearchFilesOptions) -> Result<SearchFilesResult> {
    if options.query.is_empty() || options.query.len() > 1_024 {
        return Err(reason(
            "Search query length must be between 1 and 1024 bytes",
        ));
    }
    if options.files.len() > 25_000 {
        return Err(reason(
            "Native search accepts at most 25000 indexed candidates",
        ));
    }
    let root = canonical_root(&options.root)?;
    let max_per_file = options.max_results_per_file.unwrap_or(5).max(1).min(1_000) as usize;
    let max_file_bytes = options
        .max_file_bytes
        .unwrap_or(512.0 * 1024.0)
        .max(1.0)
        .min(MAX_SEARCH_FILE_BYTES as f64) as u64;
    let max_line_chars = options.max_line_chars.unwrap_or(240).max(1).min(4_000) as usize;
    let budget =
        Duration::from_millis(options.time_budget_ms.unwrap_or(4_000).max(1).min(60_000) as u64);
    let started = Instant::now();
    let query = options.query.to_lowercase();
    let errors = Mutex::new(Vec::new());
    let matches = Mutex::new(Vec::new());
    let files_searched = AtomicU32::new(0);
    let stop = AtomicBool::new(false);

    options.files.par_iter().for_each(|relative| {
        if stop.load(Ordering::Relaxed) || started.elapsed() >= budget {
            stop.store(true, Ordering::Relaxed);
            return;
        }
        files_searched.fetch_add(1, Ordering::Relaxed);
        let Some((absolute_path, file_size)) = safe_candidate(&root, relative) else {
            return;
        };
        if file_size == 0 || file_size > max_file_bytes {
            return;
        }
        let bytes = match fs::read(&absolute_path) {
            Ok(bytes) => bytes,
            Err(error) => {
                push_error(&errors, format!("Cannot read {relative}: {error}"));
                return;
            }
        };
        if bytes.iter().take(8_000).any(|byte| *byte == 0) {
            return;
        }
        let text = String::from_utf8_lossy(&bytes);
        let mut file_matches = Vec::new();
        for (line_index, line) in text.lines().enumerate() {
            if started.elapsed() >= budget {
                stop.store(true, Ordering::Relaxed);
                break;
            }
            let haystack = line.to_lowercase();
            if let Some(byte_column) = haystack.find(&query) {
                file_matches.push(WorkspaceSearchMatch {
                    relative_path: relative.clone(),
                    line_number: line_index as u32 + 1,
                    column: haystack[..byte_column].chars().count() as u32 + 1,
                    line: display_line(line, max_line_chars),
                });
                if file_matches.len() >= max_per_file {
                    break;
                }
            }
        }
        matches
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .extend(file_matches);
    });

    let mut matches = matches
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    matches.sort_by(|left, right| {
        left.relative_path
            .cmp(&right.relative_path)
            .then(left.line_number.cmp(&right.line_number))
            .then(left.column.cmp(&right.column))
    });
    let total_matches = matches.len();
    let total_truncated = total_matches > 100_000;
    if total_truncated {
        matches.truncate(100_000);
    }
    let scanned = files_searched.load(Ordering::Relaxed);
    let truncated = stop.load(Ordering::Relaxed)
        || total_truncated
        || scanned < options.files.len() as u32
        || started.elapsed() >= budget;
    Ok(SearchFilesResult {
        matches,
        errors: errors
            .into_inner()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        files_searched: scanned,
        total_matches: total_matches as u32,
        truncated,
    })
}

async fn run_blocking<T, F>(job: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(job)
        .await
        .map_err(|error| reason(format!("Native worker failed: {error}")))?
}

#[napi(js_name = "indexWorkspace")]
pub async fn index_workspace(options: WorkspaceScanOptions) -> Result<WorkspaceIndex> {
    run_blocking(move || index_workspace_sync(options)).await
}

#[napi(js_name = "searchWorkspace")]
pub async fn search_workspace(options: WorkspaceSearchOptions) -> Result<WorkspaceSearchResult> {
    run_blocking(move || search_workspace_sync(options)).await
}

#[napi(js_name = "searchFiles")]
pub async fn search_files(options: SearchFilesOptions) -> Result<SearchFilesResult> {
    run_blocking(move || search_files_sync(options)).await
}

#[napi(js_name = "hashFileBlake3")]
pub async fn hash_file_blake3(path: String) -> Result<String> {
    run_blocking(move || hash_file_sync(&path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(name: &str) -> Self {
            let nonce = std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!(
                "iishko-performance-{name}-{}-{nonce}",
                std::process::id()
            ));
            fs::create_dir_all(&root).unwrap();
            Self { root }
        }

        fn path(&self, relative: &str) -> PathBuf {
            self.root.join(relative)
        }

        fn write(&self, relative: &str, contents: &[u8]) {
            let path = self.path(relative);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(path, contents).unwrap();
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn indexes_files_and_skips_heavy_directories() {
        let temp = TestDir::new("index");
        temp.write("src/main.ts", b"export const value = 1;");
        temp.write("node_modules/pkg/index.js", b"ignored");
        temp.write(".hidden/secret.txt", b"ignored");

        let result = index_workspace_sync(WorkspaceScanOptions {
            root: temp.root.to_string_lossy().into_owned(),
            max_depth: Some(8),
            max_files: Some(10),
            include_hidden: Some(false),
        })
        .unwrap();

        assert_eq!(result.files.len(), 1);
        assert_eq!(result.files[0].relative_path, "src/main.ts");
        assert_eq!(result.files[0].extension.as_deref(), Some("ts"));
        assert!(result.errors.is_empty());
    }

    #[test]
    fn searches_unicode_text_in_parallel_and_skips_binary_files() {
        let temp = TestDir::new("search");
        temp.write("src/a.ts", "const city = \"Москва\";\n".as_bytes());
        temp.write("src/b.ts", b"const city = 'London';\n");
        temp.write("src/blob.bin", b"abc\0def");

        let result = search_workspace_sync(WorkspaceSearchOptions {
            root: temp.root.to_string_lossy().into_owned(),
            query: "москва".to_string(),
            max_files: Some(10),
            max_results: Some(10),
            case_sensitive: Some(false),
        })
        .unwrap();

        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].relative_path, "src/a.ts");
        assert_eq!(result.matches[0].line_number, 1);
        assert!(result.files_searched >= 1);
    }

    #[test]
    fn caps_search_results() {
        let temp = TestDir::new("limit");
        temp.write("a.txt", b"match\nmatch\nmatch\n");
        let result = search_workspace_sync(WorkspaceSearchOptions {
            root: temp.root.to_string_lossy().into_owned(),
            query: "match".to_string(),
            max_files: Some(10),
            max_results: Some(2),
            case_sensitive: Some(true),
        })
        .unwrap();
        assert_eq!(result.matches.len(), 2);
        assert!(result.truncated);
    }

    #[test]
    fn hashes_real_file_contents() {
        let temp = TestDir::new("hash");
        temp.write("hello.txt", b"hello");
        let hash = hash_file_sync(&temp.path("hello.txt").to_string_lossy()).unwrap();
        assert_eq!(hash, blake3::hash(b"hello").to_hex().to_string());
    }

    #[test]
    fn explicit_candidates_preserve_per_file_cap_and_cold_matches() {
        let temp = TestDir::new("explicit-search");
        temp.write(
            "hot.ts",
            "needle\nneedle\nneedle\nneedle\nneedle\nneedle\n".as_bytes(),
        );
        temp.write("cold.ts", b"needle in cold file\n");
        temp.write("unlisted.ts", b"unlisted needle\n");

        let result = search_files_sync(SearchFilesOptions {
            root: temp.root.to_string_lossy().into_owned(),
            files: vec!["hot.ts".to_string(), "cold.ts".to_string()],
            query: "needle".to_string(),
            max_results_per_file: Some(5),
            max_file_bytes: Some(512_000.0),
            time_budget_ms: Some(1_000),
            max_line_chars: Some(240),
        })
        .unwrap();

        assert_eq!(result.total_matches, 6);
        assert_eq!(
            result
                .matches
                .iter()
                .filter(|item| item.relative_path == "hot.ts")
                .count(),
            5
        );
        assert_eq!(
            result
                .matches
                .iter()
                .filter(|item| item.relative_path == "cold.ts")
                .count(),
            1
        );
        assert!(!result.truncated);
    }

    #[cfg(unix)]
    #[test]
    fn explicit_candidates_reject_symlink_escape() {
        let temp = TestDir::new("explicit-symlink");
        let outside = TestDir::new("explicit-outside");
        outside.write("secret.txt", b"outside needle\n");
        std::os::unix::fs::symlink(outside.path("secret.txt"), temp.path("linked.txt")).unwrap();

        let result = search_files_sync(SearchFilesOptions {
            root: temp.root.to_string_lossy().into_owned(),
            files: vec!["linked.txt".to_string()],
            query: "needle".to_string(),
            max_results_per_file: Some(5),
            max_file_bytes: Some(512_000.0),
            time_budget_ms: Some(1_000),
            max_line_chars: Some(240),
        })
        .unwrap();

        assert!(result.matches.is_empty());
        assert_eq!(result.files_searched, 1);
    }

    #[test]
    fn rejects_relative_paths() {
        let error = index_workspace_sync(WorkspaceScanOptions {
            root: "relative".to_string(),
            max_depth: None,
            max_files: None,
            include_hidden: None,
        })
        .unwrap_err();
        assert!(error.to_string().contains("absolute"));
    }
}
