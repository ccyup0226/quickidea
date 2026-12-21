declare global {
  interface Window {
    __QUICKIDEA_API_BASE__?: string;
  }
}

export function apiBase(): string {
  return window.__QUICKIDEA_API_BASE__ ? window.__QUICKIDEA_API_BASE__.replace(/\/$/, '') : '';
}

export function wsBase(): string {
  if (window.__QUICKIDEA_API_BASE__) {
    return window.__QUICKIDEA_API_BASE__.replace(/^http/, 'ws').replace(/\/$/, '');
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}`;
}

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  extension: string | null;
  language: string | null;
  size_bytes: number;
  git_status: string | null;
  children: FileNode[];
}

export interface IndexedSymbol {
  name: string;
  qualified_name: string;
  kind: string;
  path: string;
  line: number;
  col: number;
  end_line: number;
  signature: string;
  container: string | null;
  package_name: string | null;
  annotations: string[];
  doc_comment: string | null;
  language: string;
  is_main: boolean;
  is_test: boolean;
}

export interface TextEdit {
  path: string;
  start_line: number;
  start_col: number;
  end_line: number;
  end_col: number;
  new_text: string;
}

export interface QuickFix {
  title: string;
  kind: string;
  edits: TextEdit[];
}

export interface Diagnostic {
  path: string;
  line: number;
  col: number;
  end_col: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  code: string | null;
  source: string;
  quick_fixes: QuickFix[];
}

export interface CompletionItem {
  label: string;
  kind: string;
  detail: string;
  insert_text: string;
  documentation: string | null;
  auto_import: string | null;
  priority: number;
  is_snippet: boolean;
}

export interface Location {
  path: string;
  line: number;
  col: number;
  preview: string;
  container: string | null;
}

export interface HoverInfo {
  title: string;
  signature: string;
  documentation: string | null;
  file_path: string | null;
  line: number | null;
  kind: string;
}

export interface SpringEndpoint {
  http_method: string;
  url_path: string;
  handler_class: string;
  handler_method: string;
  file_path: string;
  line: number;
  sample_body: string | null;
}

export interface SpringBean {
  name: string;
  class_name: string;
  stereotype: string;
  file_path: string;
  line: number;
}

export interface TodoItem {
  tag: string;
  text: string;
  path: string;
  line: number;
}

export interface DependencyInfo {
  group_id: string;
  artifact_id: string;
  version: string;
  scope: string;
  source_file: string;
}

export interface RunConfig {
  id: string;
  name: string;
  kind: string;
  command: string;
  args: string[];
  cwd: string;
  file_path: string | null;
  line: number | null;
  main_class: string | null;
  description: string;
}

export interface ToolchainInfo {
  name: string;
  available: boolean;
  version: string | null;
  binary_path: string | null;
  category: string;
}

export interface LspStatus {
  language: string;
  builtin_engine: string;
  builtin_ready: boolean;
  external_server: string;
  external_detected: boolean;
  external_path: string | null;
  mode: string;
}

export interface IndexStats {
  files_indexed: number;
  symbols_indexed: number;
  endpoints_found: number;
  beans_found: number;
  todos_found: number;
  index_duration_ms: number;
  indexing?: boolean;
}

export interface ProjectProfile {
  root: string;
  name: string;
  project_types: string[];
  build_tool: string | null;
  java_version: string | null;
  spring_boot_version: string | null;
  detected_port: number | null;
  dependencies: DependencyInfo[];
  modules: string[];
  run_configs: RunConfig[];
  toolchains: ToolchainInfo[];
  lsp_statuses: LspStatus[];
  index_stats: IndexStats;
}

export interface SearchEverywhereItem {
  category: string;
  title: string;
  subtitle: string;
  path: string | null;
  line: number | null;
  col: number | null;
  badge: string;
  score: number;
  action_id: string | null;
}

export interface SearchMatch {
  path: string;
  line: number;
  col: number;
  line_text: string;
  match_text: string;
}

export interface GitFileChange {
  path: string;
  status: string;
  staged: boolean;
}

export interface GitCommitInfo {
  hash: string;
  short_hash: string;
  author: string;
  relative_date: string;
  message: string;
}

export interface GitStatusResponse {
  is_repo: boolean;
  branch: string;
  branches: string[];
  changes: GitFileChange[];
  recent_commits: GitCommitInfo[];
}

export interface GitLineDiff {
  line: number;
  kind: 'added' | 'modified' | 'deleted';
}

export interface GitBlameInfo {
  line: number;
  commit_hash: string;
  author: string;
  date: string;
  summary: string;
}

export interface HttpResponseData {
  status: number;
  status_text: string;
  duration_ms: number;
  size_bytes: number;
  headers: Record<string, string>;
  body: string;
  content_type: string | null;
}

export interface DbColumnInfo {
  name: string;
  col_type: string;
  not_null: boolean;
  primary_key: boolean;
}

export interface DbTableInfo {
  name: string;
  row_count: number;
  columns: DbColumnInfo[];
}

export interface DbQueryResult {
  columns: string[];
  rows: unknown[][];
  rows_affected: number;
  duration_ms: number;
}

export interface SystemMetrics {
  rss_mb: number;
  total_system_mb: number;
  cpu_percent: number;
  uptime_secs: number;
  indexed_files: number;
  indexed_symbols: number;
  index_duration_ms: number;
  indexing?: boolean;
  active_runs: number;
  active_terminals: number;
  zero_plugin_mode: boolean;
}

export interface DirBrowseEntry {
  name: string;
  path: string;
  is_project: boolean;
}

export interface DirBrowseResponse {
  current: string;
  parent: string | null;
  entries: DirBrowseEntry[];
}

export interface RunEvent {
  run_id: string;
  stream: 'stdout' | 'stderr' | 'system' | 'done';
  text: string;
  exit_code: number | null;
  duration_ms: number | null;
  stack_link: { path: string; line: number } | null;
}

export interface HotReloadConfig {
  enabled: boolean;
  auto_reload_on_save: boolean;
  auto_restart_on_structural: boolean;
}

export interface HotReloadRecord {
  id: string;
  timestamp: string;
  file_path: string;
  class_name: string;
  mode: 'hotswap' | 'deferred' | 'fast_restart' | 'compile_error' | 'error';
  compile_ms: number;
  swap_ms: number;
  message: string;
  redefined_classes: string[];
}

export interface HotReloadStatus {
  config: HotReloadConfig;
  agent_attached: boolean;
  agent_port: number | null;
  jvm_pid: number | null;
  active_run_id: string | null;
  active_run_name: string | null;
  hotswap_count: number;
  fast_restart_count: number;
  total_saved_secs: number;
  avg_swap_ms: number;
  history: HotReloadRecord[];
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getProject: () => req<ProjectProfile>('/api/project'),
  openWorkspace: (path: string) =>
    req<ProjectProfile>('/api/workspace/open', { method: 'POST', body: JSON.stringify({ path }) }),
  reindex: () => req<IndexStats>('/api/workspace/reindex', { method: 'POST' }),
  browseDirs: (path?: string) =>
    req<DirBrowseResponse>(`/api/fs/browse?path=${encodeURIComponent(path || '')}`),
  getFileTree: (compact = true) => req<FileNode>(`/api/files/tree?compact=${compact}`),
  readFile: (path: string) =>
    req<{
      path: string;
      language: string | null;
      content: string;
      symbols: IndexedSymbol[];
      diagnostics: Diagnostic[];
      line_diffs: GitLineDiff[];
    }>(`/api/files/read?path=${encodeURIComponent(path)}`),
  writeFile: (path: string, content: string) =>
    req<{
      ok: boolean;
      diagnostics: Diagnostic[];
      symbols: IndexedSymbol[];
      line_diffs: GitLineDiff[];
      hot_reload: HotReloadRecord | null;
      rebel_status: HotReloadStatus;
    }>('/api/files/write', { method: 'POST', body: JSON.stringify({ path, content }) }),
  createFile: (path: string, is_dir = false, java_template?: string) =>
    req<{ ok: boolean; path: string; content: string }>('/api/files/create', {
      method: 'POST',
      body: JSON.stringify({ path, is_dir, java_template }),
    }),
  renameFile: (old_path: string, new_path: string) =>
    req<{ ok: boolean }>('/api/files/rename', {
      method: 'POST',
      body: JSON.stringify({ old_path, new_path }),
    }),
  deleteFile: (path: string) =>
    req<{ ok: boolean }>('/api/files/delete', { method: 'POST', body: JSON.stringify({ path }) }),
  searchEverywhere: (q: string, scope = 'all') =>
    req<SearchEverywhereItem[]>(
      `/api/search/everywhere?q=${encodeURIComponent(q)}&scope=${encodeURIComponent(scope)}`,
    ),
  findInFiles: (query: string, case_sensitive = false, use_regex = false, glob?: string) =>
    req<SearchMatch[]>('/api/search/files', {
      method: 'POST',
      body: JSON.stringify({ query, case_sensitive, use_regex, glob }),
    }),
  getEndpoints: () => req<SpringEndpoint[]>('/api/spring/endpoints'),
  getBeans: () => req<SpringBean[]>('/api/spring/beans'),
  getTodos: () => req<TodoItem[]>('/api/todos'),
  complete: (path: string, content: string, line: number, col: number) =>
    req<CompletionItem[]>('/api/intel/complete', {
      method: 'POST',
      body: JSON.stringify({ path, content, line, col }),
    }),
  definition: (path: string, content: string, line: number, col: number) =>
    req<Location[]>('/api/intel/definition', {
      method: 'POST',
      body: JSON.stringify({ path, content, line, col }),
    }),
  usages: (symbol: string) =>
    req<Location[]>(`/api/intel/usages?symbol=${encodeURIComponent(symbol)}`),
  hover: (path: string, content: string, line: number, col: number) =>
    req<HoverInfo | null>('/api/intel/hover', {
      method: 'POST',
      body: JSON.stringify({ path, content, line, col }),
    }),
  diagnostics: (path: string, content: string) =>
    req<Diagnostic[]>('/api/intel/diagnostics', {
      method: 'POST',
      body: JSON.stringify({ path, content }),
    }),
  allDiagnostics: () => req<Diagnostic[]>('/api/intel/diagnostics/all'),
  formatCode: (path: string, content: string) =>
    req<{ content: string }>('/api/intel/format', {
      method: 'POST',
      body: JSON.stringify({ path, content }),
    }),
  optimizeImports: (content: string) =>
    req<{ content: string }>('/api/intel/optimize-imports', {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  generateCode: (content: string, kind: string) =>
    req<{ snippet: string }>('/api/intel/generate', {
      method: 'POST',
      body: JSON.stringify({ content, kind }),
    }),
  renameSymbol: (old_name: string, new_name: string, apply = true) =>
    req<{ old_name: string; new_name: string; files_changed: string[]; occurrences: number }>(
      '/api/intel/rename',
      { method: 'POST', body: JSON.stringify({ old_name, new_name, apply }) },
    ),
  startRun: (config: RunConfig) =>
    req<{ run_id: string }>('/api/run/start', { method: 'POST', body: JSON.stringify(config) }),
  stopRun: (run_id: string) =>
    req<{ ok: boolean }>('/api/run/stop', { method: 'POST', body: JSON.stringify({ run_id }) }),
  gitStatus: () => req<GitStatusResponse>('/api/git/status'),
  gitDiff: (path?: string, staged = false) =>
    req<{ diff: string }>(
      `/api/git/diff?path=${encodeURIComponent(path || '')}&staged=${staged}`,
    ),
  gitBlame: (path: string, line: number) =>
    req<GitBlameInfo | null>(`/api/git/blame?path=${encodeURIComponent(path)}&line=${line}`),
  gitStage: (paths: string[]) =>
    req<{ ok: boolean }>('/api/git/stage', { method: 'POST', body: JSON.stringify({ paths }) }),
  gitUnstage: (paths: string[]) =>
    req<{ ok: boolean }>('/api/git/unstage', { method: 'POST', body: JSON.stringify({ paths }) }),
  gitCommit: (message: string) =>
    req<{ ok: boolean; output: string }>('/api/git/commit', {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  gitCheckout: (branch: string) =>
    req<{ ok: boolean }>('/api/git/checkout', { method: 'POST', body: JSON.stringify({ branch }) }),
  sendHttp: (method: string, url: string, headers: Record<string, string>, body?: string) =>
    req<HttpResponseData>('/api/http/send', {
      method: 'POST',
      body: JSON.stringify({ method, url, headers, body: body || null }),
    }),
  dbList: () => req<string[]>('/api/db/list'),
  dbSchema: (db: string) => req<DbTableInfo[]>(`/api/db/schema?db=${encodeURIComponent(db)}`),
  dbQuery: (db: string, sql: string) =>
    req<DbQueryResult>('/api/db/query', { method: 'POST', body: JSON.stringify({ db, sql }) }),
  getMetrics: () => req<SystemMetrics>('/api/metrics'),
  rebelStatus: () => req<HotReloadStatus>('/api/rebel/status'),
  rebelConfig: (cfg: HotReloadConfig) =>
    req<HotReloadStatus>('/api/rebel/config', { method: 'POST', body: JSON.stringify(cfg) }),
  rebelReload: (path?: string) =>
    req<{ record: HotReloadRecord; status: HotReloadStatus }>('/api/rebel/reload', {
      method: 'POST',
      body: JSON.stringify({ path: path || null }),
    }),
  rebelClear: () => req<HotReloadStatus>('/api/rebel/clear', { method: 'POST' }),
};
