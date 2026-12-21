import {
  DbQueryResult,
  DbTableInfo,
  Diagnostic,
  FileNode,
  GitBlameInfo,
  GitLineDiff,
  GitStatusResponse,
  HotReloadStatus,
  HttpResponseData,
  IndexedSymbol,
  Location,
  ProjectProfile,
  RunConfig,
  RunEvent,
  SpringBean,
  SpringEndpoint,
  SystemMetrics,
  TodoItem,
} from '../api/client';

export interface OpenTab {
  path: string;
  name: string;
  language: string;
  content: string;
  savedContent: string;
  symbols: IndexedSymbol[];
  diagnostics: Diagnostic[];
  lineDiffs: GitLineDiff[];
  cursorLine: number;
  cursorCol: number;
}

export type LeftPanelKind = 'project' | 'structure' | 'spring' | 'maven' | null;
export type RightPanelKind = 'http' | 'database' | 'engine' | null;
export type BottomPanelKind = 'run' | 'rebel' | 'terminal' | 'problems' | 'git' | 'usages' | 'todos' | null;
export type UiScope =
  | 'all'
  | 'title'
  | 'rails'
  | 'left'
  | 'right'
  | 'bottom'
  | 'run-logs'
  | 'tabs'
  | 'subbar'
  | 'status';

export interface IdeState {
  theme: 'dark' | 'light';
  project: ProjectProfile | null;
  tree: FileNode | null;
  compactPackages: boolean;
  expandedDirs: Set<string>;
  treeFilter: string;
  treeSelectedPath: string | null;
  workspaceSwitching: boolean;

  tabs: OpenTab[];
  activeTabPath: string | null;

  leftPanel: LeftPanelKind;
  rightPanel: RightPanelKind;
  bottomPanel: BottomPanelKind;

  selectedRunId: string | null;
  activeRunSessionId: string | null;
  runRunning: boolean;
  runLogs: RunEvent[];
  rebel: HotReloadStatus | null;

  endpoints: SpringEndpoint[];
  beans: SpringBean[];
  todos: TodoItem[];
  allDiagnostics: Diagnostic[];
  usagesSymbol: string;
  usagesList: Location[];

  git: GitStatusResponse | null;
  gitDiffText: string;
  gitSelectedFile: string | null;
  gitCommitMsg: string;
  activeBlame: GitBlameInfo | null;

  httpMethod: string;
  httpUrl: string;
  httpHeaders: string;
  httpBody: string;
  httpResponse: HttpResponseData | null;
  httpLoading: boolean;

  databases: string[];
  selectedDb: string | null;
  dbTables: DbTableInfo[];
  dbSql: string;
  dbResult: DbQueryResult | null;
  dbError: string | null;

  metrics: SystemMetrics | null;
}

type Listener = (scopes: ReadonlySet<UiScope>) => void;

class Store {
  state: IdeState = {
    theme: 'dark',
    project: null,
    tree: null,
    compactPackages: true,
    expandedDirs: new Set(['']),
    treeFilter: '',
    treeSelectedPath: null,
    workspaceSwitching: false,

    tabs: [],
    activeTabPath: null,

    leftPanel: 'project',
    rightPanel: 'engine',
    bottomPanel: 'run',

    selectedRunId: null,
    activeRunSessionId: null,
    runRunning: false,
    runLogs: [],
    rebel: null,

    endpoints: [],
    beans: [],
    todos: [],
    allDiagnostics: [],
    usagesSymbol: '',
    usagesList: [],

    git: null,
    gitDiffText: '',
    gitSelectedFile: null,
    gitCommitMsg: '',
    activeBlame: null,

    httpMethod: 'GET',
    httpUrl: 'http://127.0.0.1:8085/api/products',
    httpHeaders: 'Content-Type: application/json',
    httpBody: '',
    httpResponse: null,
    httpLoading: false,

    databases: [],
    selectedDb: null,
    dbTables: [],
    dbSql: 'SELECT * FROM products ORDER BY price DESC;',
    dbResult: null,
    dbError: null,

    metrics: null,
  };

  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(...scopes: UiScope[]) {
    const scopeSet = new Set<UiScope>(scopes.length > 0 ? scopes : ['all']);
    for (const fn of this.listeners) {
      fn(scopeSet);
    }
  }

  activeTab(): OpenTab | undefined {
    return this.state.tabs.find((t) => t.path === this.state.activeTabPath);
  }

  selectedRunConfig(): RunConfig | undefined {
    const configs = this.state.project?.run_configs || [];
    return configs.find((c) => c.id === this.state.selectedRunId) || configs[0];
  }
}

export const store = new Store();

const RECENT_WS_KEY = 'quickidea.recentWorkspaces.v1';

export function loadRecentWorkspaces(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_WS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberRecentWorkspace(path: string) {
  const clean = path.trim();
  if (!clean) return;
  const list = [clean, ...loadRecentWorkspaces().filter((p) => p !== clean)].slice(0, 10);
  try {
    localStorage.setItem(RECENT_WS_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

export function showToast(message: string, kind: 'info' | 'success' | 'error' = 'info') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 3000);
}
