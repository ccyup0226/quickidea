import {
  api,
  FileNode,
  HotReloadConfig,
  HotReloadRecord,
  IndexedSymbol,
  QuickFix,
  RunConfig,
  RunEvent,
  SpringEndpoint,
  wsBase,
} from './api/client';
import {
  openConfirmModal,
  openFileStructureModal,
  openGenerateModal,
  openGoToLineModal,
  openKeymapModal,
  openNewJavaFileModal,
  openPromptModal,
  openQuickDocModal,
  openQuickFixModal,
  openRecentFilesModal,
  openRenameModal,
  openWorkspaceModal,
} from './components/dialogs';
import { renderProjectTree, syncProjectTreeActiveRow } from './components/projectTree';
import {
  closeExistingModal,
  openFindInFilesModal,
  openSearchEverywhereModal,
} from './components/searchEverywhere';
import { renderTitleBar } from './components/titleBar';
import {
  renderBottomToolWindow,
  renderLeftToolWindow,
  renderRightToolWindow,
  renderRunLogsOnly,
  resetTerminalSession,
} from './components/toolWindows';
import { QuickCodeEditor } from './editor/codeEditor';
import {
  BottomPanelKind,
  LeftPanelKind,
  OpenTab,
  rememberRecentWorkspace,
  RightPanelKind,
  showToast,
  store,
  UiScope,
} from './state/store';

interface NavPoint {
  path: string;
  line: number;
  col: number;
}

export class QuickIdeaApp {
  private root: HTMLElement;
  private editor: QuickCodeEditor | null = null;
  private editorMountEl!: HTMLElement;
  private titleBarEl!: HTMLElement;
  private leftRailEl!: HTMLElement;
  private rightRailEl!: HTMLElement;
  private leftPanelEl!: HTMLElement;
  private rightPanelEl!: HTMLElement;
  private bottomPanelEl!: HTMLElement;
  private resizerLeftEl!: HTMLElement;
  private resizerRightEl!: HTMLElement;
  private resizerBottomEl!: HTMLElement;
  private tabsBarEl!: HTMLElement;
  private subBarEl!: HTMLElement;
  private statusBarEl!: HTMLElement;
  private runSocket: WebSocket | null = null;
  private lastShiftTime = 0;
  private blameTimer: number | undefined;
  private diagTimer: number | undefined;
  private indexPollTimer: number | undefined;
  private recentFiles: string[] = [];
  private recentEditedFiles: string[] = [];
  private navHistory: NavPoint[] = [];
  private navIndex = -1;
  private navigatingHistory = false;
  private lastEditLocation: NavPoint | null = null;
  private pendingFocusTerminal = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.buildShell();
    this.bindGlobalShortcuts();
    this.bindResizers();
    store.subscribe((scopes) => this.renderChrome(scopes));
  }

  async init() {
    await this.loadWorkspaceData(true);
    // Auto-open key Java entry files when inside the bundled spring-demo
    const preferred = [
      'src/main/java/com/quickidea/demo/QuickShopApplication.java',
      'src/main/java/com/quickidea/demo/controller/ProductController.java',
      'src/test/java/com/quickidea/demo/ProductServiceTest.java',
    ];
    for (const rel of preferred) {
      try {
        await this.openFile(rel, undefined, false);
      } catch {
        // Ignore if workspace is not spring-demo
      }
    }
    if (store.state.tabs.length > 0) {
      this.activateTab(store.state.tabs[0].path);
    }

    // Periodic real-time Rust RSS memory & performance HUD refresh
    this.pollMetrics();
    window.setInterval(() => this.pollMetrics(), 4000);
  }

  private buildShell() {
    this.root.innerHTML = `
      <div class="ide-shell">
        <header class="title-bar" id="title-bar"></header>
        <div class="ide-body">
          <nav class="tool-rail left" id="left-rail" aria-label="Left Tool Windows"></nav>
          <aside class="side-panel left" id="left-panel"></aside>
          <div class="resizer-v" id="resizer-left"></div>

          <main class="center-stack">
            <section class="editor-region">
              <div class="tabs-bar" id="tabs-bar"></div>
              <div class="editor-subbar" id="editor-subbar"></div>
              <div class="editor-mount" id="editor-mount"></div>
            </section>
            <div class="resizer-h" id="resizer-bottom"></div>
            <section class="bottom-panel" id="bottom-panel"></section>
          </main>

          <div class="resizer-v" id="resizer-right"></div>
          <aside class="side-panel right" id="right-panel"></aside>
          <nav class="tool-rail right" id="right-rail" aria-label="Right Tool Windows"></nav>
        </div>
        <footer class="status-bar" id="status-bar"></footer>
      </div>
    `;

    this.titleBarEl = this.root.querySelector('#title-bar')!;
    this.leftRailEl = this.root.querySelector('#left-rail')!;
    this.rightRailEl = this.root.querySelector('#right-rail')!;
    this.leftPanelEl = this.root.querySelector('#left-panel')!;
    this.rightPanelEl = this.root.querySelector('#right-panel')!;
    this.bottomPanelEl = this.root.querySelector('#bottom-panel')!;
    this.resizerLeftEl = this.root.querySelector('#resizer-left')!;
    this.resizerRightEl = this.root.querySelector('#resizer-right')!;
    this.resizerBottomEl = this.root.querySelector('#resizer-bottom')!;
    this.tabsBarEl = this.root.querySelector('#tabs-bar')!;
    this.subBarEl = this.root.querySelector('#editor-subbar')!;
    this.editorMountEl = this.root.querySelector('#editor-mount')!;
    this.statusBarEl = this.root.querySelector('#status-bar')!;

    // Smooth horizontal mouse-wheel scrolling on editor tabs bar
    this.tabsBarEl.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          this.tabsBarEl.scrollLeft += e.deltaY;
        }
      },
      { passive: false },
    );
  }

  private ensureEditor() {
    if (this.editor) return;
    this.editorMountEl.innerHTML = '';
    this.editor = new QuickCodeEditor(this.editorMountEl, {
      onChange: (content) => this.handleEditorChange(content),
      onCursorChange: (line, col) => this.handleCursorChange(line, col),
      onSave: () => this.saveActiveTab(),
      onGoToDefinition: (line, col) => this.handleGoToDefinition(line, col),
      onFindUsages: () => this.handleFindUsages(),
      onQuickFix: () => this.handleQuickFix(),
      onFormat: () => this.handleFormatCode(),
      onOptimizeImports: () => this.handleOptimizeImports(),
      onRename: () => this.handleRenameDialog(),
      onGenerate: () => this.handleGenerateDialog(),
      onGoToLine: () => this.openGoToLineDialog(),
      onQuickDoc: (line, col) => this.handleQuickDoc(line, col),
      onRunSymbol: (sym) => this.handleRunSymbol(sym),
    });
  }

  private autoExpandSmartDirs(tree: FileNode) {
    const expanded = new Set<string>(['']);
    const walkExpand = (node: FileNode, depth: number) => {
      if (!node.is_dir || depth > 4) return;
      if (
        node.path === 'src' ||
        node.path === 'src/main' ||
        node.path === 'src/main/java' ||
        node.path === 'src/test' ||
        node.path === 'src/test/java'
      ) {
        expanded.add(node.path);
      }
      // Expand first compacted Java package directly under src/main/java
      if ((node.path === 'src/main/java' || node.path === 'src/test/java') && node.children.length === 1 && node.children[0].is_dir) {
        expanded.add(node.children[0].path);
      }
      for (const ch of node.children) {
        if (ch.is_dir) walkExpand(ch, depth + 1);
      }
    };
    walkExpand(tree, 0);
    store.state.expandedDirs = expanded;
  }

  /**
   * Two-phase progressive workspace load:
   * Phase 1 (< 60ms): File tree + project manifest render immediately so UI never freezes.
   * Phase 2 (background): Git, Endpoints, Beans, TODOs, Diagnostics, DBs, and background indexing completion.
   */
  private async loadWorkspaceData(resetExpanded = false) {
    try {
      // Phase 1: Instant critical path (Project Profile + File Tree)
      const [project, tree] = await Promise.all([
        api.getProject(),
        api.getFileTree(store.state.compactPackages),
      ]);

      store.state.project = project;
      store.state.tree = tree;
      store.state.workspaceSwitching = false;
      rememberRecentWorkspace(project.root);

      if (resetExpanded) {
        this.autoExpandSmartDirs(tree);
      }
      if (!store.state.selectedRunId && project.run_configs.length > 0) {
        store.state.selectedRunId = project.run_configs[0].id;
      }
      if (project.detected_port) {
        store.state.httpUrl = `http://127.0.0.1:${project.detected_port}/api/products`;
      }

      store.emit('title', 'left', 'rails', 'status');

      // Phase 2: Non-blocking secondary metadata (never blocks browsing/opening files!)
      this.loadSecondaryWorkspaceData(project.root);

      if (project.index_stats.indexing) {
        this.watchBackgroundIndexing(project.root);
      }
    } catch (err) {
      store.state.workspaceSwitching = false;
      store.emit('left', 'title');
      showToast(`Failed to connect to QuickIDEA backend: ${err}`, 'error');
    }
  }

  private async loadSecondaryWorkspaceData(expectedRoot: string) {
    const results = await Promise.allSettled([
      api.getEndpoints(),
      api.getBeans(),
      api.getTodos(),
      api.allDiagnostics(),
      api.gitStatus(),
      api.dbList(),
      api.getMetrics(),
      api.rebelStatus(),
    ]);

    // Discard stale results if user already switched to another workspace
    if (store.state.project?.root !== expectedRoot) return;

    if (results[0].status === 'fulfilled') store.state.endpoints = results[0].value;
    if (results[1].status === 'fulfilled') store.state.beans = results[1].value;
    if (results[2].status === 'fulfilled') store.state.todos = results[2].value;
    if (results[3].status === 'fulfilled') store.state.allDiagnostics = results[3].value;
    if (results[4].status === 'fulfilled') store.state.git = results[4].value;
    if (results[5].status === 'fulfilled') {
      store.state.databases = results[5].value;
      if (store.state.databases.length > 0 && !store.state.selectedDb) {
        store.state.selectedDb = store.state.databases[0];
        api
          .dbSchema(store.state.selectedDb)
          .then((tables) => {
            if (store.state.project?.root === expectedRoot) {
              store.state.dbTables = tables;
              if (store.state.rightPanel === 'database') store.emit('right');
            }
          })
          .catch(() => {
            store.state.dbTables = [];
          });
      }
    }
    if (results[6].status === 'fulfilled') store.state.metrics = results[6].value;
    if (results[7].status === 'fulfilled') store.state.rebel = results[7].value;

    // Emit targeted scopes (left preserves scrollTop; never touches active editor!)
    store.emit('title', 'rails', 'left', 'right', 'bottom', 'status');
  }

  private watchBackgroundIndexing(expectedRoot: string) {
    clearInterval(this.indexPollTimer);
    this.indexPollTimer = window.setInterval(async () => {
      if (store.state.project?.root !== expectedRoot) {
        clearInterval(this.indexPollTimer);
        return;
      }
      try {
        const metrics = await api.getMetrics();
        if (store.state.project?.root !== expectedRoot) {
          clearInterval(this.indexPollTimer);
          return;
        }
        store.state.metrics = metrics;
        this.renderStatusBar();
        if (!metrics.indexing) {
          clearInterval(this.indexPollTimer);
          const project = await api.getProject();
          if (store.state.project?.root !== expectedRoot) return;
          store.state.project = project;
          if (!store.state.selectedRunId && project.run_configs.length > 0) {
            store.state.selectedRunId = project.run_configs[0].id;
          }
          await this.loadSecondaryWorkspaceData(expectedRoot);
        }
      } catch {
        clearInterval(this.indexPollTimer);
      }
    }, 400);
  }

  private async pollMetrics() {
    try {
      const [metrics, rebel] = await Promise.all([api.getMetrics(), api.rebelStatus()]);
      const prevAttached = store.state.rebel?.agent_attached;
      store.state.metrics = metrics;
      store.state.rebel = rebel;
      this.renderStatusBar();
      if (prevAttached !== rebel.agent_attached) {
        store.emit('title', 'rails', 'bottom');
      } else if (store.state.rightPanel === 'engine') {
        renderRightToolWindow(this.rightPanelEl, this.toolHandlers());
      }
    } catch {
      // Ignore transient network poll errors
    }
  }

  private async openFile(path: string, line?: number, activate = true) {
    let tab = store.state.tabs.find((t) => t.path === path);
    if (!tab) {
      const data = await api.readFile(path);
      const name = path.split('/').pop() || path;
      tab = {
        path,
        name,
        language: data.language || 'text',
        content: data.content,
        savedContent: data.content,
        symbols: data.symbols,
        diagnostics: data.diagnostics,
        lineDiffs: data.line_diffs,
        cursorLine: line || 1,
        cursorCol: 1,
      };
      store.state.tabs.push(tab);
    }
    if (activate) {
      this.activateTab(path, line);
    }
  }

  private activateTab(path: string, jumpLine?: number, jumpCol = 1) {
    const tab = store.state.tabs.find((t) => t.path === path);
    if (!tab) return;
    store.state.activeTabPath = path;
    store.state.activeBlame = null;
    this.touchRecentFile(this.recentFiles, path);

    this.ensureEditor();
    this.editor!.setDocument(
      tab.path,
      tab.language,
      tab.content,
      tab.symbols,
      tab.diagnostics,
      tab.lineDiffs,
      (fix) => this.applyQuickFix(tab.path, fix),
    );
    const targetLine = jumpLine || tab.cursorLine;
    const targetCol = jumpLine ? jumpCol : tab.cursorCol;
    this.editor!.revealLine(targetLine, targetCol);
    this.recordNavPoint(path, targetLine, targetCol);
    // Scoped update: updates tabs, breadcrumbs, status bar, and active row highlight WITHOUT touching Project Tree scroll or other panels!
    const scopes: UiScope[] = ['tabs', 'subbar', 'status'];
    if (store.state.leftPanel === 'structure') scopes.push('left');
    store.emit(...scopes);
  }

  private touchRecentFile(list: string[], path: string) {
    const idx = list.indexOf(path);
    if (idx >= 0) list.splice(idx, 1);
    list.unshift(path);
    if (list.length > 40) list.pop();
  }

  private recordNavPoint(path: string, line: number, col: number) {
    if (this.navigatingHistory) return;
    const cur = this.navHistory[this.navIndex];
    if (cur && cur.path === path && Math.abs(cur.line - line) <= 3) {
      cur.line = line;
      cur.col = col;
      return;
    }
    if (this.navIndex < this.navHistory.length - 1) {
      this.navHistory = this.navHistory.slice(0, this.navIndex + 1);
    }
    this.navHistory.push({ path, line, col });
    if (this.navHistory.length > 80) {
      this.navHistory.shift();
    }
    this.navIndex = this.navHistory.length - 1;
  }

  private async navigateHistory(delta: -1 | 1) {
    const nextIdx = this.navIndex + delta;
    if (nextIdx < 0 || nextIdx >= this.navHistory.length) {
      showToast(delta < 0 ? 'At oldest navigation location' : 'At newest navigation location');
      return;
    }
    this.navIndex = nextIdx;
    const pt = this.navHistory[nextIdx];
    this.navigatingHistory = true;
    try {
      await this.openFile(pt.path, pt.line);
      this.editor?.revealLine(pt.line, pt.col);
    } finally {
      this.navigatingHistory = false;
    }
  }

  private async navigateLastEdit() {
    if (!this.lastEditLocation) {
      showToast('No recent edit location recorded yet');
      return;
    }
    const pt = this.lastEditLocation;
    await this.openFile(pt.path, pt.line);
    this.editor?.revealLine(pt.line, pt.col);
  }

  private openRecentFilesDialog(editedOnly: boolean) {
    const list = editedOnly
      ? this.recentEditedFiles
      : this.recentFiles.length
        ? this.recentFiles
        : store.state.tabs.map((t) => t.path);
    openRecentFilesModal(
      list,
      editedOnly ? 'Recently Changed Files (Ctrl+Shift+E)' : 'Recent Files & Tool Windows (Ctrl+E)',
      {
        onOpenFile: (path) => this.openFile(path),
        onOpenTool: (actionId) => this.executeAction(actionId),
      },
    );
  }

  private openFileStructureDialog() {
    const tab = store.activeTab();
    if (!tab) {
      showToast('Open a source file first');
      return;
    }
    openFileStructureModal(tab.name, tab.symbols, (line, col) => {
      this.recordNavPoint(tab.path, tab.cursorLine, tab.cursorCol);
      this.editor?.revealLine(line, col);
      this.recordNavPoint(tab.path, line, col);
    });
  }

  private openGoToLineDialog() {
    const tab = store.activeTab();
    if (!tab) return;
    openGoToLineModal(tab.cursorLine, tab.cursorCol, (line, col) => {
      this.recordNavPoint(tab.path, tab.cursorLine, tab.cursorCol);
      this.editor?.revealLine(line, col);
      this.recordNavPoint(tab.path, line, col);
    });
  }

  private async handleQuickDoc(line: number, col: number) {
    const tab = store.activeTab();
    if (!tab) return;
    try {
      const info = await api.hover(tab.path, tab.content, line, col);
      if (!info) {
        showToast('No documentation found for symbol under cursor');
        return;
      }
      openQuickDocModal(info, (path, targetLine) => {
        this.openFile(path, targetLine);
      });
    } catch (err) {
      showToast(String(err), 'error');
    }
  }

  private closeTab(path: string) {
    const idx = store.state.tabs.findIndex((t) => t.path === path);
    if (idx < 0) return;
    store.state.tabs.splice(idx, 1);
    if (store.state.activeTabPath === path) {
      const next = store.state.tabs[Math.max(0, idx - 1)];
      if (next) {
        this.activateTab(next.path);
      } else {
        store.state.activeTabPath = null;
        this.editor = null;
        this.renderWelcome();
        store.emit('tabs', 'subbar', 'status');
      }
    } else {
      store.emit('tabs');
    }
  }

  private closeOtherTabs(keepPath: string) {
    store.state.tabs = store.state.tabs.filter((t) => t.path === keepPath);
    if (store.state.activeTabPath !== keepPath) {
      this.activateTab(keepPath);
    } else {
      store.emit('tabs');
    }
  }

  private closeAllTabs() {
    store.state.tabs = [];
    store.state.activeTabPath = null;
    this.editor = null;
    this.renderWelcome();
    store.emit('tabs', 'subbar', 'status');
  }

  private handleEditorChange(content: string) {
    const tab = store.activeTab();
    if (!tab) return;
    const wasDirty = tab.content !== tab.savedContent;
    tab.content = content;
    const isDirty = tab.content !== tab.savedContent;
    this.lastEditLocation = { path: tab.path, line: tab.cursorLine, col: tab.cursorCol };
    this.touchRecentFile(this.recentEditedFiles, tab.path);
    if (wasDirty !== isDirty) {
      this.renderTabsBar();
    }

    // Debounced live zero-plugin diagnostics as you type!
    clearTimeout(this.diagTimer);
    this.diagTimer = window.setTimeout(async () => {
      try {
        const diags = await api.diagnostics(tab.path, content);
        tab.diagnostics = diags;
        if (store.state.activeTabPath === tab.path && this.editor) {
          this.editor.setDiagnostics(diags, (fix) => this.applyQuickFix(tab.path, fix));
          this.renderSubBar();
        }
      } catch {
        // ignore
      }
    }, 260);
  }

  private handleCursorChange(line: number, col: number) {
    const tab = store.activeTab();
    if (!tab) return;
    const prevLine = tab.cursorLine;
    tab.cursorLine = line;
    tab.cursorCol = col;
    if (Math.abs(line - prevLine) > 6) {
      this.recordNavPoint(tab.path, line, col);
    }
    this.renderStatusBar();

    // Debounced inline Git Blame on current line (skip when not in a Git repo!)
    clearTimeout(this.blameTimer);
    if (!store.state.git?.is_repo) return;
    this.blameTimer = window.setTimeout(async () => {
      try {
        const blame = await api.gitBlame(tab.path, line);
        if (store.state.activeTabPath === tab.path) {
          store.state.activeBlame = blame;
          this.renderSubBar();
        }
      } catch {
        // ignore
      }
    }, 320);
  }

  private async saveActiveTab() {
    const tab = store.activeTab();
    if (!tab) return;
    try {
      const res = await api.writeFile(tab.path, tab.content);
      tab.savedContent = tab.content;
      tab.diagnostics = res.diagnostics;
      tab.symbols = res.symbols;
      tab.lineDiffs = res.line_diffs;
      if (res.rebel_status) {
        store.state.rebel = res.rebel_status;
      }
      this.editor?.setMarkers(tab.symbols, tab.lineDiffs);
      this.editor?.setDiagnostics(tab.diagnostics, (fix) => this.applyQuickFix(tab.path, fix));
      this.renderTabsBar();
      this.renderSubBar();

      // Refresh metadata asynchronously without blocking save toast
      const [project, endpoints, beans, todos, allDiags, git] = await Promise.all([
        api.getProject(),
        api.getEndpoints(),
        api.getBeans(),
        api.getTodos(),
        api.allDiagnostics(),
        api.gitStatus(),
      ]);
      store.state.project = project;
      store.state.endpoints = endpoints;
      store.state.beans = beans;
      store.state.todos = todos;
      store.state.allDiagnostics = allDiags;
      store.state.git = git;
      store.emit('title', 'rails', 'left', 'bottom', 'status');

      if (res.hot_reload) {
        this.handleHotReloadFeedback(res.hot_reload, res.rebel_status?.active_run_id || null);
      } else {
        showToast(`Saved ${tab.name}`, 'success');
      }
    } catch (err) {
      showToast(`Save failed: ${err}`, 'error');
    }
  }

  private handleHotReloadFeedback(rec: HotReloadRecord, activeRunId: string | null) {
    if (rec.mode === 'hotswap') {
      showToast(
        `⚡ QuickRebel HotSwap: ${rec.class_name.split('.').pop()} (${rec.compile_ms + rec.swap_ms}ms, 0 restarts)`,
        'success',
      );
    } else if (rec.mode === 'fast_restart') {
      showToast(`⚡ QuickRebel Structural Fast-Restart (${rec.swap_ms}ms)`, 'success');
      const m = rec.message.match(/run:([0-9a-f-]+)/);
      const nextRunId = m?.[1] || activeRunId;
      if (nextRunId && nextRunId !== store.state.activeRunSessionId) {
        this.attachRunSocket(nextRunId, false);
      }
    } else if (rec.mode === 'deferred') {
      showToast(`⚡ QuickRebel compiled ${rec.class_name} (${rec.compile_ms}ms)`, 'info');
    } else {
      showToast(rec.message, 'error');
    }
  }

  private async handleManualHotReload() {
    const tab = store.activeTab();
    if (tab && tab.content !== tab.savedContent) {
      await this.saveActiveTab();
      return;
    }
    try {
      const targetPath = tab && tab.path.endsWith('.java') ? tab.path : undefined;
      const res = await api.rebelReload(targetPath);
      store.state.rebel = res.status;
      store.emit();
      this.handleHotReloadFeedback(res.record, res.status.active_run_id);
    } catch (err) {
      showToast(`QuickRebel: ${err}`, 'error');
      store.state.bottomPanel = 'rebel';
      store.emit();
    }
  }

  private async handleGoToDefinition(line: number, col: number) {
    const tab = store.activeTab();
    if (!tab) return;
    try {
      const locs = await api.definition(tab.path, tab.content, line, col);
      if (!locs.length) {
        showToast('No workspace definition found for symbol under cursor');
        return;
      }
      const target = locs[0];
      await this.openFile(target.path, target.line);
      this.editor?.revealLine(target.line, target.col);
    } catch (err) {
      showToast(String(err), 'error');
    }
  }

  private async handleFindUsages() {
    const word = this.editor?.wordAtCursor() || '';
    if (!word) {
      showToast('Place cursor on an identifier first');
      return;
    }
    try {
      const list = await api.usages(word);
      store.state.usagesSymbol = word;
      store.state.usagesList = list;
      store.state.bottomPanel = 'usages';
      store.emit();
    } catch (err) {
      showToast(String(err), 'error');
    }
  }

  private handleQuickFix() {
    const tab = store.activeTab();
    if (!tab) return;
    const lineDiags = tab.diagnostics.filter((d) => d.line === tab.cursorLine);
    openQuickFixModal(lineDiags, {
      onApplyQuickFix: (fix) => this.applyQuickFix(tab.path, fix),
      onOptimizeImports: () => this.handleOptimizeImports(),
      onFormat: () => this.handleFormatCode(),
      onGenerate: () => this.handleGenerateDialog(),
      onRename: () => this.handleRenameDialog(),
    });
  }

  private async applyQuickFix(path: string, fix: QuickFix) {
    await this.openFile(path);
    const tab = store.state.tabs.find((t) => t.path === path);
    if (!tab) return;
    let lines = tab.content.split('\n');
    // Apply edits from bottom to top
    const sorted = [...fix.edits].sort((a, b) => b.start_line - a.start_line);
    for (const ed of sorted) {
      const sLine = Math.max(0, ed.start_line - 1);
      const eLine = Math.max(0, ed.end_line - 1);
      if (ed.new_text === '' && ed.end_line > ed.start_line && ed.start_col === 1 && ed.end_col === 1) {
        lines.splice(sLine, eLine - sLine);
      } else if (ed.start_line === ed.end_line && ed.start_col === ed.end_col) {
        lines.splice(sLine, 0, ed.new_text.replace(/\n$/, ''));
      } else {
        const prefix = (lines[sLine] || '').slice(0, ed.start_col - 1);
        const suffix = (lines[eLine] || '').slice(ed.end_col - 1);
        lines.splice(sLine, eLine - sLine + 1, prefix + ed.new_text + suffix);
      }
    }
    const updated = lines.join('\n');
    tab.content = updated;
    this.editor?.replaceContentPreservingCursor(updated);
    await this.saveActiveTab();
    showToast(`Applied: ${fix.title}`, 'success');
  }

  private async handleFormatCode() {
    const tab = store.activeTab();
    if (!tab) return;
    try {
      const res = await api.formatCode(tab.path, tab.content);
      tab.content = res.content;
      this.editor?.replaceContentPreservingCursor(res.content);
      await this.saveActiveTab();
      showToast('Formatted code (Built-in Zero-Plugin Formatter)', 'success');
    } catch (err) {
      showToast(String(err), 'error');
    }
  }

  private async handleOptimizeImports() {
    const tab = store.activeTab();
    if (!tab) return;
    try {
      const res = await api.optimizeImports(tab.content);
      tab.content = res.content;
      this.editor?.replaceContentPreservingCursor(res.content);
      await this.saveActiveTab();
      showToast('Optimized Java imports', 'success');
    } catch (err) {
      showToast(String(err), 'error');
    }
  }

  private handleRenameDialog() {
    const word = this.editor?.wordAtCursor() || '';
    openRenameModal(word, async (oldName, newName) => {
      try {
        const res = await api.renameSymbol(oldName, newName, true);
        // Reload open tabs from disk
        for (const tab of store.state.tabs) {
          if (res.files_changed.includes(tab.path)) {
            const fresh = await api.readFile(tab.path);
            tab.content = fresh.content;
            tab.savedContent = fresh.content;
            tab.symbols = fresh.symbols;
            tab.diagnostics = fresh.diagnostics;
            if (store.state.activeTabPath === tab.path) {
              this.editor?.replaceContentPreservingCursor(fresh.content);
            }
          }
        }
        await this.loadWorkspaceData();
        showToast(`Renamed '${oldName}' -> '${newName}' (${res.occurrences} occurrences in ${res.files_changed.length} files)`, 'success');
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  }

  private handleGenerateDialog() {
    const tab = store.activeTab();
    if (!tab) return;
    openGenerateModal(async (kind) => {
      try {
        const res = await api.generateCode(tab.content, kind);
        if (!res.snippet.trim()) {
          showToast('No instance fields detected in current class');
          return;
        }
        this.editor?.insertAtClassEnd(res.snippet);
        tab.content = this.editor?.getContent() || tab.content;
        await this.saveActiveTab();
        showToast(`Generated ${kind}`, 'success');
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  }

  private handleRunSymbol(sym: IndexedSymbol) {
    const configs = store.state.project?.run_configs || [];
    const match = configs.find(
      (c) =>
        (c.file_path === sym.path && c.line === sym.line) ||
        (sym.is_test && c.name.includes(sym.name)) ||
        (sym.is_main && c.kind === 'java_main' && c.file_path === sym.path),
    );
    if (match) {
      store.state.selectedRunId = match.id;
      this.startRunConfig(match);
    } else {
      showToast(`No run config matched ${sym.name}`);
    }
  }

  private async startRunConfig(config: RunConfig) {
    // Save active dirty tab first so javac compiles latest code
    const active = store.activeTab();
    if (active && active.content !== active.savedContent) {
      await this.saveActiveTab();
    }

    // Stop any previous run if still running
    if (store.state.activeRunSessionId && store.state.runRunning) {
      try {
        await api.stopRun(store.state.activeRunSessionId);
      } catch {
        // ignore
      }
    }
    this.runSocket?.close();

    store.state.bottomPanel = 'run';
    store.state.runLogs = [];
    store.state.runRunning = true;
    store.emit('title', 'rails', 'bottom');

    try {
      const { run_id } = await api.startRun(config);
      this.attachRunSocket(run_id, true);
    } catch (err) {
      store.state.runRunning = false;
      showToast(`Run failed: ${err}`, 'error');
      store.emit('title', 'bottom');
    }
  }

  private attachRunSocket(run_id: string, clearLogs: boolean) {
    this.runSocket?.close();
    store.state.activeRunSessionId = run_id;
    store.state.runRunning = true;
    if (clearLogs) {
      store.state.runLogs = [];
    }
    const ws = new WebSocket(`${wsBase()}/api/run/ws/${run_id}`);
    this.runSocket = ws;
    ws.onmessage = (ev) => {
      try {
        const runEv: RunEvent = JSON.parse(ev.data);
        store.state.runLogs.push(runEv);
        if (runEv.text.includes('[QuickRebel] HotSwap Agent attached')) {
          api.rebelStatus().then((st) => {
            store.state.rebel = st;
            store.emit('title', 'rails', 'status');
          });
        }
        if (runEv.stream === 'done') {
          store.state.runRunning = false;
          Promise.all([api.allDiagnostics(), api.rebelStatus()]).then(([diags, st]) => {
            store.state.allDiagnostics = diags;
            store.state.rebel = st;
            store.emit('title', 'rails', 'bottom', 'status');
          });
          store.emit('run-logs', 'title');
          return;
        }
        // Incremental Run log append ONLY — NEVER touches Project Tree, Title Bar dropdown, or Editor!
        store.emit('run-logs');
      } catch {
        // ignore
      }
    };
    ws.onclose = () => {
      if (store.state.activeRunSessionId === run_id) {
        store.state.runRunning = false;
        api.rebelStatus().then((st) => {
          store.state.rebel = st;
          store.emit('title', 'rails', 'bottom', 'status');
        });
      }
    };
  }

  private async stopCurrentRun() {
    if (!store.state.activeRunSessionId) return;
    try {
      await api.stopRun(store.state.activeRunSessionId);
      store.state.runRunning = false;
      store.state.rebel = await api.rebelStatus();
      store.emit('title', 'rails', 'bottom', 'status');
    } catch (err) {
      showToast(String(err), 'error');
    }
  }

  private executeAction(actionId: string) {
    switch (actionId) {
      case 'run.current': {
        const cfg = store.selectedRunConfig();
        if (cfg) this.startRunConfig(cfg);
        break;
      }
      case 'rebel.reload':
        this.handleManualHotReload();
        break;
      case 'view.rebel':
        this.toggleBottom('rebel');
        break;
      case 'build.project': {
        const build = store.state.project?.run_configs.find((c) => c.id === 'java:compile');
        if (build) this.startRunConfig(build);
        break;
      }
      case 'nav.recent_files':
        this.openRecentFilesDialog(false);
        break;
      case 'nav.file_structure':
        this.openFileStructureDialog();
        break;
      case 'nav.goto_line':
        this.openGoToLineDialog();
        break;
      case 'nav.back':
        this.navigateHistory(-1);
        break;
      case 'nav.forward':
        this.navigateHistory(1);
        break;
      case 'nav.last_edit':
        this.navigateLastEdit();
        break;
      case 'editor.format':
        this.handleFormatCode();
        break;
      case 'editor.optimize_imports':
        this.handleOptimizeImports();
        break;
      case 'editor.rename':
        this.handleRenameDialog();
        break;
      case 'editor.generate':
        this.handleGenerateDialog();
        break;
      case 'editor.quick_fix':
        this.handleQuickFix();
        break;
      case 'search.find_in_files':
        openFindInFilesModal(this.searchHandlers());
        break;
      case 'view.terminal':
        this.toggleBottom('terminal');
        break;
      case 'view.git':
        this.toggleBottom('git');
        break;
      case 'view.endpoints':
        this.toggleLeft('spring');
        break;
      case 'view.structure':
        this.toggleLeft('structure');
        break;
      case 'view.http':
        this.toggleRight('http');
        break;
      case 'view.database':
        this.toggleRight('database');
        break;
      case 'view.zero_plugin':
        this.toggleRight('engine');
        break;
      case 'view.theme':
        this.toggleTheme();
        break;
      case 'file.new_java':
        this.openNewJavaDialog('');
        break;
      case 'workspace.open':
        this.openWorkspaceDialog();
        break;
    }
  }

  private openNewJavaDialog(defaultDir: string) {
    openNewJavaFileModal(defaultDir, async (relPath, template) => {
      try {
        await api.createFile(relPath, false, template);
        const parent = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
        if (parent) store.state.expandedDirs.add(parent);
        await this.loadWorkspaceData(false);
        await this.openFile(relPath, 1);
        showToast(`Created ${relPath}`, 'success');
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  }

  private openNewPlainFileDialog(defaultDir: string) {
    const prefix = defaultDir ? `${defaultDir.replace(/\/+$/, '')}/` : '';
    openPromptModal('New File', 'File path (relative to project root)', prefix, `${prefix}README.md`, 'Create', async (rel) => {
      try {
        await api.createFile(rel, false);
        if (defaultDir) store.state.expandedDirs.add(defaultDir);
        await this.loadWorkspaceData(false);
        await this.openFile(rel, 1);
        showToast(`Created ${rel}`, 'success');
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  }

  private openNewFolderDialog(defaultDir: string) {
    const prefix = defaultDir ? `${defaultDir.replace(/\/+$/, '')}/` : '';
    openPromptModal('New Folder', 'Folder path (relative to project root)', prefix, `${prefix}utils`, 'Create Folder', async (rel) => {
      try {
        await api.createFile(rel, true);
        if (defaultDir) store.state.expandedDirs.add(defaultDir);
        store.state.expandedDirs.add(rel);
        await this.loadWorkspaceData(false);
        showToast(`Created folder ${rel}`, 'success');
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  }

  private openRenameEntryDialog(oldPath: string) {
    openPromptModal('Rename', 'New path (relative to project root)', oldPath, oldPath, 'Rename', async (nextPath) => {
      if (nextPath === oldPath) return;
      try {
        await api.renameFile(oldPath, nextPath);
        const tab = store.state.tabs.find((t) => t.path === oldPath);
        if (tab) {
          tab.path = nextPath;
          tab.name = nextPath.split('/').pop() || nextPath;
          if (store.state.activeTabPath === oldPath) {
            store.state.activeTabPath = nextPath;
          }
        }
        await this.loadWorkspaceData(false);
        store.emit('tabs', 'subbar');
        showToast(`Renamed to ${nextPath}`, 'success');
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  }

  private openWorkspaceDialog() {
    openWorkspaceModal(store.state.project?.root || '', async (newPath) => {
      const t0 = performance.now();
      try {
        // Stop old running process & reset old terminal cleanly
        if (store.state.activeRunSessionId && store.state.runRunning) {
          api.stopRun(store.state.activeRunSessionId).catch(() => {});
        }
        this.runSocket?.close();
        clearInterval(this.indexPollTimer);
        resetTerminalSession();

        store.state.workspaceSwitching = true;
        store.state.tabs = [];
        store.state.activeTabPath = null;
        store.state.selectedRunId = null;
        store.state.activeRunSessionId = null;
        store.state.runRunning = false;
        store.state.runLogs = [];
        store.state.selectedDb = null;
        store.state.dbTables = [];
        store.state.dbResult = null;
        store.state.git = null;
        store.state.gitDiffText = '';
        store.state.endpoints = [];
        store.state.beans = [];
        store.state.todos = [];
        store.state.allDiagnostics = [];
        store.state.usagesList = [];
        store.state.tree = null;
        store.state.treeFilter = '';
        store.state.treeSelectedPath = null;
        store.state.expandedDirs = new Set(['']);
        this.recentFiles = [];
        this.recentEditedFiles = [];
        this.navHistory = [];
        this.navIndex = -1;
        this.lastEditLocation = null;
        this.editor = null;
        this.renderWelcome();
        store.emit('left', 'tabs', 'subbar', 'bottom', 'status');

        await api.openWorkspace(newPath);
        await this.loadWorkspaceData(true);
        const ms = Math.round(performance.now() - t0);
        showToast(`Opened workspace in ${ms} ms (indexing symbols in background)`, 'success');
      } catch (err) {
        store.state.workspaceSwitching = false;
        store.emit('left', 'title');
        showToast(String(err), 'error');
      }
    });
  }

  private toggleLeft(kind: Exclude<LeftPanelKind, null>) {
    store.state.leftPanel = store.state.leftPanel === kind ? null : kind;
    store.emit('left', 'rails');
  }

  private toggleRight(kind: Exclude<RightPanelKind, null>) {
    store.state.rightPanel = store.state.rightPanel === kind ? null : kind;
    store.emit('right', 'rails');
  }

  private toggleBottom(kind: Exclude<BottomPanelKind, null>) {
    const next = store.state.bottomPanel === kind ? null : kind;
    store.state.bottomPanel = next;
    if (next === 'terminal') {
      this.pendingFocusTerminal = true;
    }
    store.emit('bottom', 'rails');
  }

  private toggleTheme() {
    store.state.theme = store.state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', store.state.theme);
    store.emit('title');
  }

  private searchHandlers() {
    return {
      onJumpTo: (path: string, line: number, col = 1) => {
        this.openFile(path, line).then(() => this.editor?.revealLine(line, col));
      },
      onExecuteAction: (actionId: string) => this.executeAction(actionId),
    };
  }

  private toolHandlers() {
    return {
      onJumpTo: (path: string, line: number, col = 1) => {
        this.openFile(path, line).then(() => this.editor?.revealLine(line, col));
      },
      onRunConfig: (cfg: RunConfig) => {
        store.state.selectedRunId = cfg.id;
        this.startRunConfig(cfg);
      },
      onStopRun: () => this.stopCurrentRun(),
      onClearRunLogs: () => {
        store.state.runLogs = [];
        store.emit('run-logs');
      },
      onTryEndpoint: (ep: SpringEndpoint) => {
        const port = store.state.project?.detected_port || 8085;
        store.state.httpMethod = ep.http_method;
        store.state.httpUrl = `http://127.0.0.1:${port}${ep.url_path.replace('{id}', '101')}`;
        store.state.httpBody = ep.sample_body || '';
        store.state.rightPanel = 'http';
        store.emit('right', 'rails');
      },
      onApplyQuickFix: (path: string, fix: QuickFix) => this.applyQuickFix(path, fix),
      onRefreshGit: async () => {
        store.state.git = await api.gitStatus();
        store.state.tree = await api.getFileTree(store.state.compactPackages);
        store.emit('title', 'left', 'bottom', 'rails');
      },
      onReindex: async () => {
        const stats = await api.reindex();
        await this.loadWorkspaceData(false);
        showToast(`Re-indexed ${stats.files_indexed} files (${stats.symbols_indexed} symbols) in ${stats.index_duration_ms} ms`, 'success');
      },
      onSendHttp: async () => {
        store.state.httpLoading = true;
        store.emit('right');
        const headers: Record<string, string> = {};
        for (const line of store.state.httpHeaders.split('\n')) {
          const idx = line.indexOf(':');
          if (idx > 0) {
            headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
          }
        }
        try {
          store.state.httpResponse = await api.sendHttp(
            store.state.httpMethod,
            store.state.httpUrl,
            headers,
            store.state.httpMethod === 'GET' || store.state.httpMethod === 'DELETE'
              ? undefined
              : store.state.httpBody,
          );
        } catch (err) {
          showToast(`HTTP Request failed: ${err}`, 'error');
        } finally {
          store.state.httpLoading = false;
          store.emit('right');
        }
      },
      onSelectDb: async (db: string) => {
        store.state.selectedDb = db;
        store.state.dbError = null;
        try {
          store.state.dbTables = await api.dbSchema(db);
        } catch (err) {
          store.state.dbError = String(err);
        }
        store.emit('right');
      },
      onRunSql: async (sql: string) => {
        const db = store.state.selectedDb;
        if (!db) return;
        store.state.dbError = null;
        try {
          store.state.dbResult = await api.dbQuery(db, sql);
          store.state.dbTables = await api.dbSchema(db);
        } catch (err) {
          store.state.dbError = String(err);
        }
        store.emit('right');
      },
      onHotReload: () => this.handleManualHotReload(),
      onUpdateRebelConfig: async (cfg: HotReloadConfig) => {
        try {
          store.state.rebel = await api.rebelConfig(cfg);
          store.emit('title', 'bottom', 'status');
          showToast(`QuickRebel config updated`, 'success');
        } catch (err) {
          showToast(String(err), 'error');
        }
      },
      onClearRebelHistory: async () => {
        try {
          store.state.rebel = await api.rebelClear();
          store.emit('bottom', 'rails');
        } catch (err) {
          showToast(String(err), 'error');
        }
      },
    };
  }

  private renderChrome(scopes: ReadonlySet<UiScope> = new Set(['all'])) {
    const all = scopes.has('all');

    if (all || scopes.has('title')) {
      renderTitleBar(this.titleBarEl, {
        onOpenWorkspace: () => this.openWorkspaceDialog(),
        onSelectRunConfig: (id) => {
          store.state.selectedRunId = id;
          store.emit('title');
        },
        onRunActive: () => {
          const cfg = store.selectedRunConfig();
          if (cfg) this.startRunConfig(cfg);
        },
        onStopRun: () => this.stopCurrentRun(),
        onHotReload: () => this.handleManualHotReload(),
        onOpenRebel: () => this.toggleBottom('rebel'),
        onBuildProject: () => this.executeAction('build.project'),
        onOpenSearch: () => openSearchEverywhereModal('all', this.searchHandlers()),
        onToggleGit: () => this.toggleBottom('git'),
        onToggleEngine: () => this.toggleRight('engine'),
        onToggleTheme: () => this.toggleTheme(),
        onOpenKeymap: () => openKeymapModal(),
      });
    }

    if (all || scopes.has('rails')) {
      this.renderRails();
    }

    // Left panel + resizer
    if (all || scopes.has('left')) {
      if (store.state.leftPanel === null) {
        this.leftPanelEl.classList.add('hidden');
        this.resizerLeftEl.classList.add('hidden');
      } else {
        this.leftPanelEl.classList.remove('hidden');
        this.resizerLeftEl.classList.remove('hidden');
        if (store.state.leftPanel === 'project') {
          renderProjectTree(this.leftPanelEl, {
            onOpenFile: (path) => this.openFile(path),
            onNewJavaFile: (dir) => this.openNewJavaDialog(dir),
            onNewPlainFile: (dir) => this.openNewPlainFileDialog(dir),
            onNewFolder: (dir) => this.openNewFolderDialog(dir),
            onRenameEntry: (path) => this.openRenameEntryDialog(path),
            onDeleteEntry: (path) => {
              openConfirmModal(
                'Confirm Delete',
                `Permanently delete '${path}' from disk?`,
                'Delete',
                true,
                async () => {
                  try {
                    await api.deleteFile(path);
                    this.closeTab(path);
                    await this.loadWorkspaceData(false);
                    showToast(`Deleted ${path}`);
                  } catch (err) {
                    showToast(String(err), 'error');
                  }
                },
              );
            },
            onToggleCompact: async () => {
              store.state.compactPackages = !store.state.compactPackages;
              store.state.tree = await api.getFileTree(store.state.compactPackages);
              store.emit('left');
            },
            onRefresh: () => this.toolHandlers().onReindex(),
          });
        } else {
          renderLeftToolWindow(this.leftPanelEl, this.toolHandlers());
        }
      }
    }

    // Right panel + resizer
    if (all || scopes.has('right')) {
      if (store.state.rightPanel === null) {
        this.rightPanelEl.classList.add('hidden');
        this.resizerRightEl.classList.add('hidden');
      } else {
        this.rightPanelEl.classList.remove('hidden');
        this.resizerRightEl.classList.remove('hidden');
        renderRightToolWindow(this.rightPanelEl, this.toolHandlers());
      }
    }

    // Bottom panel + resizer
    if (all || scopes.has('bottom')) {
      if (store.state.bottomPanel === null) {
        this.bottomPanelEl.classList.add('hidden');
        this.resizerBottomEl.classList.add('hidden');
      } else {
        this.bottomPanelEl.classList.remove('hidden');
        this.resizerBottomEl.classList.remove('hidden');
        const focusTerm = this.pendingFocusTerminal;
        this.pendingFocusTerminal = false;
        renderBottomToolWindow(this.bottomPanelEl, this.toolHandlers(), focusTerm);
      }
    } else if (scopes.has('run-logs')) {
      if (store.state.bottomPanel === 'run') {
        renderRunLogsOnly(this.bottomPanelEl, this.toolHandlers());
      }
    }

    if (all || scopes.has('tabs')) {
      this.renderTabsBar();
      if (store.state.leftPanel === 'project') {
        syncProjectTreeActiveRow(this.leftPanelEl, store.state.activeTabPath);
      }
    }
    if (all || scopes.has('subbar')) {
      this.renderSubBar();
      if (!store.state.activeTabPath && !this.editor) {
        this.renderWelcome();
      }
    }
    if (all || scopes.has('status')) {
      this.renderStatusBar();
    }
  }

  private renderRails() {
    const { leftPanel, rightPanel, bottomPanel, endpoints, allDiagnostics, git } = store.state;
    const errCount = allDiagnostics.filter((d) => d.severity === 'error').length;

    this.leftRailEl.innerHTML = `
      <button class="rail-btn ${leftPanel === 'project' ? 'active' : ''}" data-l="project" title="Project Explorer (Alt+1)">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M2 3.5h4l1.5 1.8H14v7.2H2z"/>
        </svg>
      </button>
      <button class="rail-btn ${leftPanel === 'structure' ? 'active' : ''}" data-l="structure" title="Structure Outline (Alt+7)">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <circle cx="4" cy="4" r="1.5"/><circle cx="12" cy="8" r="1.5"/><circle cx="12" cy="12" r="1.5"/>
          <path d="M5.5 4h2.5v8h2.5M8 8h2.5"/>
        </svg>
      </button>
      <button class="rail-btn ${leftPanel === 'spring' ? 'active' : ''}" data-l="spring" title="Spring Endpoints & Beans (Alt+8)">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M8 2C4.7 2 2 4.7 2 8s2.7 6 6 6 6-2.7 6-6-2.7-6-6-6z"/><path d="M5.5 9.5c1-2.5 3.5-3.5 5.5-3.5-.5 2.5-2 4.5-4.5 5"/>
        </svg>
        ${endpoints.length ? `<span class="rail-badge">${endpoints.length}</span>` : ''}
      </button>
      <button class="rail-btn ${leftPanel === 'maven' ? 'active' : ''}" data-l="maven" title="Maven / Gradle & Run Configs">
        <span class="mono" style="font-size:11px;font-weight:700;">M</span>
      </button>
      <div class="rail-spacer"></div>
      <button class="rail-btn ${bottomPanel === 'run' ? 'active' : ''}" data-b="run" title="Run / Test Output">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor"><path d="M4.5 3l8.5 5-8.5 5z"/></svg>
      </button>
      <button class="rail-btn ${bottomPanel === 'rebel' ? 'active' : ''}" data-b="rebel" title="QuickRebel Built-in HotSwap (Alt+6)">
        <span style="font-size:13px;color:var(--accent-amber);">⚡</span>
        ${store.state.rebel?.hotswap_count ? `<span class="rail-badge amber">${store.state.rebel.hotswap_count}</span>` : ''}
      </button>
      <button class="rail-btn ${bottomPanel === 'terminal' ? 'active' : ''}" data-b="terminal" title="Built-in Terminal (Alt+F12)">
        <span class="mono" style="font-size:11px;font-weight:700;">&gt;_</span>
      </button>
      <button class="rail-btn ${bottomPanel === 'problems' ? 'active' : ''}" data-b="problems" title="Problems & Quick Fixes">
        <span style="font-size:12px;font-weight:700;">!</span>
        ${allDiagnostics.length ? `<span class="rail-badge ${errCount ? 'danger' : 'amber'}">${allDiagnostics.length}</span>` : ''}
      </button>
      <button class="rail-btn ${bottomPanel === 'git' ? 'active' : ''}" data-b="git" title="Git Tool Window (Alt+9)">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="6" r="1.7"/>
          <path d="M4.5 5.2v5.6M11.5 7.7c0 2.2-2.5 3-7 3"/>
        </svg>
        ${git?.changes.length ? `<span class="rail-badge">${git.changes.length}</span>` : ''}
      </button>
    `;

    this.rightRailEl.innerHTML = `
      <button class="rail-btn ${rightPanel === 'engine' ? 'active' : ''}" data-r="engine" title="Zero-Plugin Engine & Memory Inspector (Ctrl+Alt+S)">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M9 1.5L3.5 9h4.5L7 14.5 12.5 7H8z"/>
        </svg>
      </button>
      <button class="rail-btn ${rightPanel === 'http' ? 'active' : ''}" data-r="http" title="Built-in HTTP Client (Ctrl+Alt+H)">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <circle cx="8" cy="8" r="6"/><path d="M2.5 8h11M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>
        </svg>
      </button>
      <button class="rail-btn ${rightPanel === 'database' ? 'active' : ''}" data-r="database" title="Built-in SQLite Database Explorer (Ctrl+Alt+D)">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4"/><path d="M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>
        </svg>
      </button>
    `;

    this.leftRailEl.querySelectorAll<HTMLElement>('[data-l]').forEach((b) => {
      b.addEventListener('click', () => this.toggleLeft(b.dataset.l as Exclude<LeftPanelKind, null>));
    });
    this.leftRailEl.querySelectorAll<HTMLElement>('[data-b]').forEach((b) => {
      b.addEventListener('click', () => this.toggleBottom(b.dataset.b as Exclude<BottomPanelKind, null>));
    });
    this.rightRailEl.querySelectorAll<HTMLElement>('[data-r]').forEach((b) => {
      b.addEventListener('click', () => this.toggleRight(b.dataset.r as Exclude<RightPanelKind, null>));
    });
  }

  private renderTabsBar() {
    const { tabs, activeTabPath } = store.state;
    const prevScrollLeft = this.tabsBarEl.scrollLeft;

    this.tabsBarEl.innerHTML = tabs
      .map((tab) => {
        const dirty = tab.content !== tab.savedContent;
        const active = tab.path === activeTabPath;
        return `
          <div class="editor-tab ${active ? 'active' : ''}" data-tab-path="${escapeAttr(tab.path)}" title="${escapeAttr(tab.path)}">
            <span class="file-badge ${tab.language === 'java' ? 'fb-java' : tab.language === 'xml' ? 'fb-xml' : 'fb-default'}">${tab.language === 'java' ? 'C' : 'F'}</span>
            <span>${escapeHtml(tab.name)}</span>
            ${dirty ? '<span class="tab-dirty" title="Unsaved changes"></span>' : ''}
            <button class="tab-close" data-tab-close="${escapeAttr(tab.path)}" title="Close Tab (Middle Click)">×</button>
          </div>
        `;
      })
      .join('');

    this.tabsBarEl.scrollLeft = prevScrollLeft;

    this.tabsBarEl.querySelectorAll<HTMLElement>('[data-tab-path]').forEach((el) => {
      const p = el.dataset.tabPath!;
      el.addEventListener('click', () => this.activateTab(p));
      el.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          this.closeTab(p);
        }
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.openTabContextMenu(e.clientX, e.clientY, p);
      });
    });
    this.tabsBarEl.querySelectorAll<HTMLElement>('[data-tab-close]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeTab(btn.dataset.tabClose!);
      });
    });

    const activeEl = this.tabsBarEl.querySelector<HTMLElement>('.editor-tab.active');
    activeEl?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }

  private openTabContextMenu(x: number, y: number, tabPath: string) {
    document.getElementById('qi-context-menu')?.remove();
    const menu = document.createElement('div');
    menu.id = 'qi-context-menu';
    menu.className = 'context-menu';
    const items = [
      { label: 'Close Tab', run: () => this.closeTab(tabPath) },
      { label: 'Close Other Tabs', run: () => this.closeOtherTabs(tabPath) },
      { label: 'Close All Tabs', run: () => this.closeAllTabs() },
      {
        label: 'Copy Relative Path',
        run: () => {
          navigator.clipboard?.writeText(tabPath).catch(() => {});
          showToast(`Copied: ${tabPath}`);
        },
      },
    ];
    menu.innerHTML = items
      .map((it, i) => `<button class="context-menu-item" data-tcm="${i}">${escapeHtml(it.label)}</button>`)
      .join('');
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    menu.querySelectorAll<HTMLElement>('[data-tcm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.tcm);
        menu.remove();
        items[idx]?.run();
      });
    });
    const dismiss = (ev: MouseEvent) => {
      if (!menu.contains(ev.target as Node)) {
        menu.remove();
        window.removeEventListener('mousedown', dismiss);
      }
    };
    setTimeout(() => window.addEventListener('mousedown', dismiss), 0);
  }

  private renderSubBar() {
    const tab = store.activeTab();
    if (!tab) {
      this.subBarEl.innerHTML = '';
      return;
    }
    const parts = tab.path.split('/');
    const crumbs = parts
      .map((p, i) => `<span>${escapeHtml(p)}</span>${i < parts.length - 1 ? '<span class="crumb-sep">›</span>' : ''}`)
      .join('');

    const blame = store.state.activeBlame;
    const blameHtml = blame
      ? `<span class="blame-inline" title="${escapeAttr(blame.summary)}">${escapeHtml(blame.author)} · ${escapeHtml(blame.date)} · ${escapeHtml(blame.summary)}</span>`
      : '';

    const fixCount = tab.diagnostics.reduce((acc, d) => acc + d.quick_fixes.length, 0);

    this.subBarEl.innerHTML = `
      <div class="breadcrumbs">${crumbs}</div>
      <div class="editor-quick-actions">
        ${blameHtml}
        ${
          fixCount > 0
            ? `<button class="mini-pill-btn amber" id="btn-sub-quickfix" title="Show Quick Fixes (Alt+Enter)">💡 ${fixCount} Quick Fix</button>`
            : ''
        }
        <button class="mini-pill-btn" id="btn-sub-format" title="Reformat Code (Ctrl+Alt+L)">Format</button>
        ${
          tab.language === 'java'
            ? `<button class="mini-pill-btn" id="btn-sub-imports" title="Optimize Imports (Ctrl+Alt+O)">Imports</button>
               <button class="mini-pill-btn" id="btn-sub-gen" title="Generate Getter/Setter/Constructor (Alt+Insert)">Generate</button>`
            : ''
        }
      </div>
    `;

    this.subBarEl.querySelector('#btn-sub-quickfix')?.addEventListener('click', () => this.handleQuickFix());
    this.subBarEl.querySelector('#btn-sub-format')?.addEventListener('click', () => this.handleFormatCode());
    this.subBarEl.querySelector('#btn-sub-imports')?.addEventListener('click', () => this.handleOptimizeImports());
    this.subBarEl.querySelector('#btn-sub-gen')?.addEventListener('click', () => this.handleGenerateDialog());
  }

  private renderWelcome() {
    this.editorMountEl.innerHTML = `
      <div class="editor-welcome">
        <img class="welcome-logo" src="/logo.png" alt="QuickIDEA Logo" />
        <h1 class="welcome-title">QuickIDEA — Zero-Plugin Rust IDE</h1>
        <p class="welcome-sub">
          JetBrains IDEA 的操作习惯、毫秒级启动与极低内存占用，所有高频能力开箱即用，彻底告别繁琐插件配置。
        </p>
        <div class="shortcut-grid">
          <div class="shortcut-row"><span>Search Everywhere</span><span class="kbd">Double Shift</span></div>
          <div class="shortcut-row"><span>Find in Files</span><span class="kbd">Ctrl+Shift+F</span></div>
          <div class="shortcut-row"><span>Go to Definition</span><span class="kbd">Ctrl+B</span></div>
          <div class="shortcut-row"><span>Quick Fixes & Auto-Import</span><span class="kbd">Alt+Enter</span></div>
          <div class="shortcut-row"><span>Run Active Config</span><span class="kbd">Shift+F10</span></div>
          <div class="shortcut-row"><span>Built-in Terminal</span><span class="kbd">Alt+F12</span></div>
        </div>
      </div>
    `;
  }

  private renderStatusBar() {
    const tab: OpenTab | undefined = store.activeTab();
    const { metrics, allDiagnostics, project } = store.state;
    const errs = allDiagnostics.filter((d) => d.severity === 'error').length;
    const warns = allDiagnostics.length - errs;
    const rss = metrics?.rss_mb ?? 0;
    const memBarPct = Math.min(100, Math.max(6, (rss / 256) * 100));
    const isIndexing = Boolean(metrics?.indexing || project?.index_stats?.indexing);

    this.statusBarEl.innerHTML = `
      <div class="status-left">
        <span class="status-chip" id="sb-problems" title="Open Problems Panel">
          <span style="color:${errs ? 'var(--accent-red)' : 'var(--accent-green-bright)'};">✕ ${errs}</span>
          <span style="color:${warns ? 'var(--accent-amber)' : 'var(--text-muted)'};">▲ ${warns}</span>
        </span>
        <span class="status-chip" id="sb-index" title="Click to Re-index Workspace">
          ${
            isIndexing
              ? `<span class="indexing-dot"></span>Indexing workspace in background...`
              : `Indexed ${metrics?.indexed_files ?? 0} files · ${metrics?.indexed_symbols ?? 0} symbols (${metrics?.index_duration_ms ?? 0}ms)`
          }
        </span>
        <span style="color:var(--text-muted);">${escapeHtml(project?.project_types.join(' · ') || '')}</span>
      </div>
      <div class="status-right">
        ${
          tab
            ? `<span class="mono">Ln ${tab.cursorLine}, Col ${tab.cursorCol}</span>
               <span>UTF-8</span>
               <span>${escapeHtml(tab.language.toUpperCase())}</span>`
            : ''
        }
        <span class="status-chip" id="sb-rebel" title="QuickRebel Built-in HotSwap (Alt+6)" style="color:${store.state.rebel?.agent_attached ? 'var(--accent-amber)' : 'var(--text-secondary)'};">
          ⚡ ${store.state.rebel?.agent_attached ? `QuickRebel Attached (PID ${store.state.rebel.jvm_pid})` : 'QuickRebel Ready'}
        </span>
        <span class="mem-hud" id="sb-mem-hud" title="Real-time Rust Core RSS Memory Usage — Click for Engine Inspector">
          <span>RAM ${rss.toFixed(1)} MB</span>
          <span class="mem-bar"><span class="mem-bar-fill" style="width:${memBarPct}%;"></span></span>
        </span>
      </div>
    `;

    this.statusBarEl.querySelector('#sb-problems')?.addEventListener('click', () => this.toggleBottom('problems'));
    this.statusBarEl.querySelector('#sb-index')?.addEventListener('click', () => this.toolHandlers().onReindex());
    this.statusBarEl.querySelector('#sb-rebel')?.addEventListener('click', () => this.toggleBottom('rebel'));
    this.statusBarEl.querySelector('#sb-mem-hud')?.addEventListener('click', () => this.toggleRight('engine'));
  }

  private bindGlobalShortcuts() {
    window.addEventListener('keydown', (e) => {
      // Double Shift -> Search Everywhere (classic JetBrains IDEA!)
      if (e.key === 'Shift' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const now = Date.now();
        if (now - this.lastShiftTime < 340) {
          this.lastShiftTime = 0;
          e.preventDefault();
          openSearchEverywhereModal('all', this.searchHandlers());
          return;
        }
        this.lastShiftTime = now;
        return;
      }

      if (e.key === 'Escape') {
        document.getElementById('qi-context-menu')?.remove();
        closeExistingModal();
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && e.shiftKey && !e.altKey && (key === 'f' || key === 'r')) {
        e.preventDefault();
        openFindInFilesModal(this.searchHandlers());
      } else if (mod && e.shiftKey && !e.altKey && key === 'a') {
        e.preventDefault();
        openSearchEverywhereModal('actions', this.searchHandlers());
      } else if (mod && e.altKey && e.shiftKey && key === 'n') {
        e.preventDefault();
        openSearchEverywhereModal('symbols', this.searchHandlers());
      } else if (mod && !e.shiftKey && !e.altKey && key === 'n') {
        e.preventDefault();
        openSearchEverywhereModal('classes', this.searchHandlers());
      } else if (mod && e.shiftKey && !e.altKey && key === 'n') {
        e.preventDefault();
        openSearchEverywhereModal('files', this.searchHandlers());
      } else if (mod && !e.shiftKey && !e.altKey && key === 'e') {
        e.preventDefault();
        this.openRecentFilesDialog(false);
      } else if (mod && e.shiftKey && !e.altKey && key === 'e') {
        e.preventDefault();
        this.openRecentFilesDialog(true);
      } else if (mod && !e.shiftKey && !e.altKey && e.key === 'F12') {
        e.preventDefault();
        this.openFileStructureDialog();
      } else if (mod && e.altKey && !e.shiftKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        this.navigateHistory(-1);
      } else if (mod && e.altKey && !e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault();
        this.navigateHistory(1);
      } else if (mod && e.shiftKey && !e.altKey && e.key === 'Backspace') {
        e.preventDefault();
        this.navigateLastEdit();
      } else if (mod && !e.shiftKey && !e.altKey && key === 'g') {
        e.preventDefault();
        this.openGoToLineDialog();
      } else if (mod && e.key === 'F10') {
        e.preventDefault();
        this.handleManualHotReload();
      } else if (e.shiftKey && e.key === 'F10') {
        e.preventDefault();
        this.executeAction('run.current');
      } else if (mod && e.key === 'F9') {
        e.preventDefault();
        this.executeAction('build.project');
      } else if (e.altKey && e.key === '6') {
        e.preventDefault();
        this.toggleBottom('rebel');
      } else if (e.altKey && e.key === 'F12') {
        e.preventDefault();
        this.toggleBottom('terminal');
      } else if (e.altKey && e.key === '1') {
        e.preventDefault();
        this.toggleLeft('project');
      } else if (e.altKey && e.key === '7') {
        e.preventDefault();
        this.toggleLeft('structure');
      } else if (e.altKey && e.key === '8') {
        e.preventDefault();
        this.toggleLeft('spring');
      } else if (e.altKey && e.key === '9') {
        e.preventDefault();
        this.toggleBottom('git');
      } else if (mod && e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        this.toggleRight('http');
      } else if (mod && e.altKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        this.toggleRight('database');
      } else if (mod && e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        this.toggleRight('engine');
      } else if (mod && e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        this.openWorkspaceDialog();
      } else if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        this.openNewJavaDialog('src/main/java/com/quickidea/demo');
      }
    });
  }

  private bindResizers() {
    const setupH = (resizer: HTMLElement, target: HTMLElement, dir: 1 | -1) => {
      resizer.addEventListener('mousedown', (e) => {
        e.preventDefault();
        resizer.classList.add('dragging');
        const startX = e.clientX;
        const startW = target.getBoundingClientRect().width;
        const onMove = (ev: MouseEvent) => {
          const next = Math.max(190, Math.min(540, startW + (ev.clientX - startX) * dir));
          target.style.width = `${next}px`;
        };
        const onUp = () => {
          resizer.classList.remove('dragging');
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    };

    setupH(this.root.querySelector('#resizer-left')!, this.leftPanelEl, 1);
    setupH(this.root.querySelector('#resizer-right')!, this.rightPanelEl, -1);

    const bottomResizer = this.root.querySelector<HTMLElement>('#resizer-bottom')!;
    bottomResizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      bottomResizer.classList.add('dragging');
      const startY = e.clientY;
      const startH = this.bottomPanelEl.getBoundingClientRect().height;
      const onMove = (ev: MouseEvent) => {
        const next = Math.max(130, Math.min(window.innerHeight * 0.65, startH - (ev.clientY - startY)));
        this.bottomPanelEl.style.height = `${next}px`;
      };
      const onUp = () => {
        bottomResizer.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
