use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub extension: Option<String>,
    pub language: Option<String>,
    pub size_bytes: u64,
    pub git_status: Option<String>,
    pub children: Vec<FileNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchMatch {
    pub path: String,
    pub line: usize,
    pub col: usize,
    pub line_text: String,
    pub match_text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SymbolKind {
    Package,
    Class,
    Interface,
    Enum,
    Record,
    Method,
    Constructor,
    Field,
    Function,
    Struct,
    Trait,
    Constant,
    Endpoint,
    Variable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexedSymbol {
    pub name: String,
    pub qualified_name: String,
    pub kind: SymbolKind,
    pub path: String,
    pub line: usize,
    pub col: usize,
    pub end_line: usize,
    pub signature: String,
    pub container: Option<String>,
    pub package_name: Option<String>,
    pub annotations: Vec<String>,
    pub doc_comment: Option<String>,
    pub language: String,
    pub is_main: bool,
    pub is_test: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpringEndpoint {
    pub http_method: String,
    pub url_path: String,
    pub handler_class: String,
    pub handler_method: String,
    pub file_path: String,
    pub line: usize,
    pub sample_body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpringBean {
    pub name: String,
    pub class_name: String,
    pub stereotype: String,
    pub file_path: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoItem {
    pub tag: String,
    pub text: String,
    pub path: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextEdit {
    pub path: String,
    pub start_line: usize,
    pub start_col: usize,
    pub end_line: usize,
    pub end_col: usize,
    pub new_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuickFix {
    pub title: String,
    pub kind: String,
    pub edits: Vec<TextEdit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Diagnostic {
    pub path: String,
    pub line: usize,
    pub col: usize,
    pub end_col: usize,
    pub severity: String, // "error" | "warning" | "info"
    pub message: String,
    pub code: Option<String>,
    pub source: String,
    pub quick_fixes: Vec<QuickFix>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompletionItem {
    pub label: String,
    pub kind: String,
    pub detail: String,
    pub insert_text: String,
    pub documentation: Option<String>,
    pub auto_import: Option<String>,
    pub priority: i32,
    pub is_snippet: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Location {
    pub path: String,
    pub line: usize,
    pub col: usize,
    pub preview: String,
    pub container: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HoverInfo {
    pub title: String,
    pub signature: String,
    pub documentation: Option<String>,
    pub file_path: Option<String>,
    pub line: Option<usize>,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenameResult {
    pub old_name: String,
    pub new_name: String,
    pub files_changed: Vec<String>,
    pub occurrences: usize,
    pub edits: Vec<TextEdit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DependencyInfo {
    pub group_id: String,
    pub artifact_id: String,
    pub version: String,
    pub scope: String,
    pub source_file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunConfig {
    pub id: String,
    pub name: String,
    pub kind: String, // "java_main" | "java_test" | "maven" | "gradle" | "npm" | "python" | "rust" | "go" | "shell"
    pub command: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub file_path: Option<String>,
    pub line: Option<usize>,
    pub main_class: Option<String>,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolchainInfo {
    pub name: String,
    pub available: bool,
    pub version: Option<String>,
    pub binary_path: Option<String>,
    pub category: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspStatus {
    pub language: String,
    pub builtin_engine: String,
    pub builtin_ready: bool,
    pub external_server: String,
    pub external_detected: bool,
    pub external_path: Option<String>,
    pub mode: String, // "Built-in Native (Zero-Plugin)" | "Hybrid (Built-in + External LSP)"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexStats {
    pub files_indexed: usize,
    pub symbols_indexed: usize,
    pub endpoints_found: usize,
    pub beans_found: usize,
    pub todos_found: usize,
    pub index_duration_ms: u64,
    #[serde(default)]
    pub indexing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectProfile {
    pub root: String,
    pub name: String,
    pub project_types: Vec<String>,
    pub build_tool: Option<String>,
    pub java_version: Option<String>,
    pub spring_boot_version: Option<String>,
    pub detected_port: Option<u16>,
    pub dependencies: Vec<DependencyInfo>,
    pub modules: Vec<String>,
    pub run_configs: Vec<RunConfig>,
    pub toolchains: Vec<ToolchainInfo>,
    pub lsp_statuses: Vec<LspStatus>,
    pub index_stats: IndexStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchEverywhereItem {
    pub category: String, // "class" | "file" | "symbol" | "endpoint" | "action"
    pub title: String,
    pub subtitle: String,
    pub path: Option<String>,
    pub line: Option<usize>,
    pub col: Option<usize>,
    pub badge: String,
    pub score: i32,
    pub action_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitFileChange {
    pub path: String,
    pub status: String, // "M" | "A" | "D" | "?" | "R"
    pub staged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitCommitInfo {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub relative_date: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitStatusResponse {
    pub is_repo: bool,
    pub branch: String,
    pub branches: Vec<String>,
    pub changes: Vec<GitFileChange>,
    pub recent_commits: Vec<GitCommitInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitBlameInfo {
    pub line: usize,
    pub commit_hash: String,
    pub author: String,
    pub date: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitLineDiff {
    pub line: usize,
    pub kind: String, // "added" | "modified" | "deleted"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpRequestSpec {
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpResponseData {
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbColumnInfo {
    pub name: String,
    pub col_type: String,
    pub not_null: bool,
    pub primary_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbTableInfo {
    pub name: String,
    pub row_count: i64,
    pub columns: Vec<DbColumnInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbQueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub rows_affected: usize,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemMetrics {
    pub rss_mb: f64,
    pub total_system_mb: f64,
    pub cpu_percent: f32,
    pub uptime_secs: u64,
    pub indexed_files: usize,
    pub indexed_symbols: usize,
    pub index_duration_ms: u64,
    #[serde(default)]
    pub indexing: bool,
    pub active_runs: usize,
    pub active_terminals: usize,
    pub zero_plugin_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirBrowseEntry {
    pub name: String,
    pub path: String,
    pub is_project: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirBrowseResponse {
    pub current: String,
    pub parent: Option<String>,
    pub entries: Vec<DirBrowseEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunEvent {
    pub run_id: String,
    pub stream: String, // "stdout" | "stderr" | "system" | "done" | "diagnostic"
    pub text: String,
    pub exit_code: Option<i32>,
    pub duration_ms: Option<u64>,
    pub stack_link: Option<StackLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StackLink {
    pub path: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HotReloadConfig {
    pub enabled: bool,
    pub auto_reload_on_save: bool,
    pub auto_restart_on_structural: bool,
}

impl Default for HotReloadConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            auto_reload_on_save: true,
            auto_restart_on_structural: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HotReloadRecord {
    pub id: String,
    pub timestamp: String,
    pub file_path: String,
    pub class_name: String,
    pub mode: String, // "hotswap" | "deferred" | "fast_restart" | "compile_error" | "error"
    pub compile_ms: u64,
    pub swap_ms: u64,
    pub message: String,
    pub redefined_classes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HotReloadStatus {
    pub config: HotReloadConfig,
    pub agent_attached: bool,
    pub agent_port: Option<u16>,
    pub jvm_pid: Option<u64>,
    pub active_run_id: Option<String>,
    pub active_run_name: Option<String>,
    pub hotswap_count: usize,
    pub fast_restart_count: usize,
    pub total_saved_secs: f64,
    pub avg_swap_ms: u64,
    pub history: Vec<HotReloadRecord>,
}

