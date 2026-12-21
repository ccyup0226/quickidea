import { FileNode } from '../api/client';
import { showToast, store } from '../state/store';

export interface ProjectTreeHandlers {
  onOpenFile: (path: string) => void;
  onNewJavaFile: (dirPath: string) => void;
  onNewPlainFile: (dirPath: string) => void;
  onNewFolder: (dirPath: string) => void;
  onRenameEntry: (path: string) => void;
  onDeleteEntry: (path: string) => void;
  onToggleCompact: () => void;
  onRefresh: () => void;
}

interface TreeShellRefs {
  handlers: ProjectTreeHandlers;
  compactBtn: HTMLButtonElement;
  filterInput: HTMLInputElement;
  scrollEl: HTMLElement;
  rowsEl: HTMLElement;
}

const shellMap = new WeakMap<HTMLElement, TreeShellRefs>();

function closeContextMenu() {
  document.getElementById('qi-context-menu')?.remove();
}

export function renderProjectTree(container: HTMLElement, h: ProjectTreeHandlers) {
  let refs = shellMap.get(container);
  const existingShell = container.querySelector<HTMLElement>('#project-tree-shell');

  if (!refs || !existingShell) {
    container.innerHTML = `
      <div id="project-tree-shell" style="display:flex;flex-direction:column;height:100%;min-height:0;">
        <div class="panel-header">
          <div class="panel-title">
            <span>Project</span>
          </div>
          <div class="panel-actions">
            <button class="icon-btn" id="btn-tree-new-java" title="New Java Class / Interface / Record (Alt+Shift+N)">+J</button>
            <button class="icon-btn" id="btn-tree-new-file" title="New File">+</button>
            <button class="icon-btn" id="btn-tree-locate" title="Select Opened File (Locate in Tree)">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                <circle cx="8" cy="8" r="4.5"/><path d="M8 1.5v2.5M8 12v2.5M1.5 8h2.5M12 8h2.5"/>
              </svg>
            </button>
            <button class="icon-btn" id="btn-tree-collapse" title="Collapse All Folders">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                <rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 8h5"/>
              </svg>
            </button>
            <button class="icon-btn" id="btn-tree-compact" title="Compact Middle Java Packages">pkg</button>
            <button class="icon-btn" id="btn-tree-refresh" title="Refresh & Re-index">↻</button>
          </div>
        </div>
        <div class="tree-filter-bar">
          <input class="tree-filter-input" id="project-tree-filter" placeholder="Filter files..." value="${escapeAttr(store.state.treeFilter)}" />
          <button class="icon-btn tree-filter-clear" id="btn-tree-filter-clear" title="Clear Filter" style="display:none;">✕</button>
        </div>
        <div class="panel-body project-tree-scroll" id="project-tree-scroll" tabindex="0">
          <div id="project-tree-rows"></div>
        </div>
      </div>
    `;

    const compactBtn = container.querySelector<HTMLButtonElement>('#btn-tree-compact')!;
    const filterInput = container.querySelector<HTMLInputElement>('#project-tree-filter')!;
    const clearFilterBtn = container.querySelector<HTMLButtonElement>('#btn-tree-filter-clear')!;
    const scrollEl = container.querySelector<HTMLElement>('#project-tree-scroll')!;
    const rowsEl = container.querySelector<HTMLElement>('#project-tree-rows')!;

    refs = { handlers: h, compactBtn, filterInput, scrollEl, rowsEl };
    shellMap.set(container, refs);

    container.querySelector('#btn-tree-new-java')?.addEventListener('click', () => {
      shellMap.get(container)?.handlers.onNewJavaFile(inferDefaultTargetDir());
    });
    container.querySelector('#btn-tree-new-file')?.addEventListener('click', () => {
      shellMap.get(container)?.handlers.onNewPlainFile(inferDefaultTargetDir());
    });
    container.querySelector('#btn-tree-locate')?.addEventListener('click', () => {
      locateActiveFile(container);
    });
    container.querySelector('#btn-tree-collapse')?.addEventListener('click', () => {
      store.state.expandedDirs = new Set(['']);
      renderTreeRows(container);
    });
    compactBtn.addEventListener('click', () => {
      shellMap.get(container)?.handlers.onToggleCompact();
    });
    container.querySelector('#btn-tree-refresh')?.addEventListener('click', () => {
      shellMap.get(container)?.handlers.onRefresh();
    });

    filterInput.addEventListener('input', () => {
      store.state.treeFilter = filterInput.value;
      clearFilterBtn.style.display = filterInput.value ? 'inline-flex' : 'none';
      renderTreeRows(container);
    });
    filterInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && filterInput.value) {
        e.stopPropagation();
        filterInput.value = '';
        store.state.treeFilter = '';
        clearFilterBtn.style.display = 'none';
        renderTreeRows(container);
      }
    });
    clearFilterBtn.addEventListener('click', () => {
      filterInput.value = '';
      store.state.treeFilter = '';
      clearFilterBtn.style.display = 'none';
      renderTreeRows(container);
      filterInput.focus();
    });

    // Event delegation on rows container: fast for 10,000+ nodes & never loses scroll position!
    rowsEl.addEventListener('click', (e) => {
      closeContextMenu();
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-row');
      if (!row) return;
      const path = row.dataset.path ?? '';
      const isDir = row.dataset.dir === '1';
      store.state.treeSelectedPath = path;

      if (isDir) {
        if (path !== '') {
          if (store.state.expandedDirs.has(path)) {
            store.state.expandedDirs.delete(path);
          } else {
            store.state.expandedDirs.add(path);
          }
        }
        renderTreeRows(container);
      } else {
        // Highlight immediately without jumping scroll
        syncProjectTreeActiveRow(container, path);
        shellMap.get(container)?.handlers.onOpenFile(path);
      }
    });

    rowsEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-row');
      if (!row) return;
      const path = row.dataset.path ?? '';
      const isDir = row.dataset.dir === '1';
      store.state.treeSelectedPath = path;
      syncSelectedRowClass(rowsEl, path);
      const handlers = shellMap.get(container)?.handlers;
      if (handlers) {
        openTreeContextMenu(e.clientX, e.clientY, path, isDir, handlers);
      }
    });

    // Keyboard navigation (ArrowUp/Down/Left/Right/Enter) like IntelliJ Project View
    scrollEl.addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter'].includes(e.key)) return;
      const allRows = Array.from(rowsEl.querySelectorAll<HTMLElement>('.tree-row'));
      if (allRows.length === 0) return;
      const curPath = store.state.treeSelectedPath ?? store.state.activeTabPath ?? '';
      let idx = allRows.findIndex((r) => (r.dataset.path ?? '') === curPath);
      if (idx < 0) idx = 0;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = allRows[Math.min(allRows.length - 1, idx + 1)];
        if (next) {
          store.state.treeSelectedPath = next.dataset.path ?? '';
          syncSelectedRowClass(rowsEl, store.state.treeSelectedPath);
          next.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = allRows[Math.max(0, idx - 1)];
        if (prev) {
          store.state.treeSelectedPath = prev.dataset.path ?? '';
          syncSelectedRowClass(rowsEl, store.state.treeSelectedPath);
          prev.scrollIntoView({ block: 'nearest' });
        }
      } else if (e.key === 'ArrowRight') {
        const cur = allRows[idx];
        if (cur?.dataset.dir === '1') {
          e.preventDefault();
          const p = cur.dataset.path ?? '';
          if (!store.state.expandedDirs.has(p)) {
            store.state.expandedDirs.add(p);
            renderTreeRows(container);
          }
        }
      } else if (e.key === 'ArrowLeft') {
        const cur = allRows[idx];
        if (cur?.dataset.dir === '1') {
          const p = cur.dataset.path ?? '';
          if (p && store.state.expandedDirs.has(p)) {
            e.preventDefault();
            store.state.expandedDirs.delete(p);
            renderTreeRows(container);
          }
        }
      } else if (e.key === 'Enter') {
        const cur = allRows[idx];
        if (cur) {
          e.preventDefault();
          cur.click();
        }
      }
    });
  } else {
    refs.handlers = h;
  }

  refs.compactBtn.classList.toggle('active', store.state.compactPackages);
  if (refs.filterInput.value !== store.state.treeFilter) {
    refs.filterInput.value = store.state.treeFilter;
  }

  renderTreeRows(container);
}

/** Fast in-place highlight update when switching editor tabs without rebuilding tree DOM or moving scroll. */
export function syncProjectTreeActiveRow(container: HTMLElement, activePath: string | null) {
  const refs = shellMap.get(container);
  if (!refs) return;
  refs.rowsEl.querySelectorAll<HTMLElement>('.tree-row.active').forEach((el) => {
    el.classList.remove('active');
  });
  if (!activePath) return;
  const rows = refs.rowsEl.querySelectorAll<HTMLElement>('.tree-row[data-dir="0"]');
  for (const r of rows) {
    if (r.dataset.path === activePath) {
      r.classList.add('active');
      break;
    }
  }
}

function syncSelectedRowClass(rowsEl: HTMLElement, selectedPath: string | null) {
  rowsEl.querySelectorAll<HTMLElement>('.tree-row.tree-focused').forEach((el) => {
    el.classList.remove('tree-focused');
  });
  if (selectedPath === null) return;
  const rows = rowsEl.querySelectorAll<HTMLElement>('.tree-row');
  for (const r of rows) {
    if ((r.dataset.path ?? '') === selectedPath) {
      r.classList.add('tree-focused');
      break;
    }
  }
}

/** Expand parent folders for the currently active tab and smoothly scroll it into view. */
export function locateActiveFile(container: HTMLElement) {
  const active = store.state.activeTabPath;
  const tree = store.state.tree;
  if (!active || !tree) return;

  // Walk tree to find exact ancestor chain (handles compact middle Java packages cleanly!)
  const expandChain = (node: FileNode): boolean => {
    if (!node.is_dir) return node.path === active;
    for (const child of node.children) {
      if (expandChain(child)) {
        store.state.expandedDirs.add(node.path);
        return true;
      }
    }
    return false;
  };

  if (expandChain(tree)) {
    store.state.treeSelectedPath = active;
    renderTreeRows(container);
    const refs = shellMap.get(container);
    if (refs) {
      const target = Array.from(refs.rowsEl.querySelectorAll<HTMLElement>('.tree-row')).find(
        (el) => el.dataset.path === active,
      );
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }
}

function buildGitMaps(): { fileStatus: Map<string, string>; dirtyDirs: Set<string> } {
  const fileStatus = new Map<string, string>();
  const dirtyDirs = new Set<string>();
  const changes = store.state.git?.changes || [];
  for (const ch of changes) {
    const normalized = ch.path.replace(/\\/g, '/');
    if (!fileStatus.has(normalized)) {
      fileStatus.set(normalized, ch.status);
    }
    const parts = normalized.split('/');
    let acc = '';
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      dirtyDirs.add(acc);
    }
  }
  return { fileStatus, dirtyDirs };
}

function filterTree(node: FileNode, query: string): FileNode | null {
  if (!query) return node;
  const q = query.toLowerCase();
  if (!node.is_dir) {
    return node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q) ? node : null;
  }
  const matchedChildren: FileNode[] = [];
  for (const ch of node.children) {
    const res = filterTree(ch, query);
    if (res) matchedChildren.push(res);
  }
  if (matchedChildren.length > 0 || node.name.toLowerCase().includes(q)) {
    return { ...node, children: matchedChildren };
  }
  return null;
}

function renderTreeRows(container: HTMLElement) {
  const refs = shellMap.get(container);
  if (!refs) return;

  const { tree, activeTabPath, expandedDirs, treeFilter, treeSelectedPath, workspaceSwitching } = store.state;
  const { scrollEl, rowsEl } = refs;

  // Strictly preserve scroll position across EVERY folder toggle and store refresh!
  const prevTop = scrollEl.scrollTop;
  const prevLeft = scrollEl.scrollLeft;

  if (workspaceSwitching) {
    rowsEl.innerHTML = `<div style="padding:14px 12px;color:var(--text-secondary);font-size:12px;">Opening workspace...</div>`;
    return;
  }

  if (!tree) {
    rowsEl.innerHTML = `<div style="padding:14px 12px;color:var(--text-muted);font-size:12px;">Loading project files...</div>`;
    return;
  }

  const filterText = treeFilter.trim();
  const displayTree = filterText ? filterTree(tree, filterText) : tree;

  if (!displayTree) {
    rowsEl.innerHTML = `<div style="padding:14px 12px;color:var(--text-muted);font-size:12px;">No files matching "${escapeHtml(filterText)}"</div>`;
    return;
  }

  const { fileStatus, dirtyDirs } = buildGitMaps();
  const rows: string[] = [];

  const walk = (node: FileNode, depth: number) => {
    const isExpanded = Boolean(filterText) || expandedDirs.has(node.path) || depth === 0;
    const isActive = !node.is_dir && node.path === activeTabPath;
    const isFocused = treeSelectedPath !== null && node.path === treeSelectedPath;
    const padLeft = 8 + depth * 14;
    const icon = fileIcon(node, isExpanded);

    const status = !node.is_dir
      ? fileStatus.get(node.path) || node.git_status
      : null;
    const gitMark = status
      ? `<span class="git-dot git-${status === '?' ? 'Q' : status}">${escapeHtml(status)}</span>`
      : node.is_dir && dirtyDirs.has(node.path)
        ? `<span class="git-dir-dot" title="Contains modified files"></span>`
        : '';

    const chevron = node.is_dir
      ? `<span class="tree-chevron">${isExpanded ? '▾' : '▸'}</span>`
      : `<span class="tree-chevron"></span>`;

    const nameColor =
      status === 'M'
        ? 'color:var(--accent-blue);'
        : status === 'A' || status === '?'
          ? 'color:var(--accent-green-bright);'
          : '';

    rows.push(`
      <div class="tree-row ${isActive ? 'active' : ''} ${isFocused ? 'tree-focused' : ''}" data-path="${escapeAttr(node.path)}" data-dir="${node.is_dir ? '1' : '0'}" style="padding-left:${padLeft}px;" title="${escapeAttr(node.path || node.name)}">
        ${chevron}
        ${icon}
        <span class="tree-label" style="${nameColor}">${escapeHtml(node.name)}</span>
        ${gitMark}
      </div>
    `);

    if (node.is_dir && isExpanded) {
      for (const child of node.children) {
        walk(child, depth + 1);
      }
    }
  };

  walk(displayTree, 0);
  rowsEl.innerHTML = rows.join('');

  // Restore scroll immediately (sync + next animation frame guard against WebView reflow)
  scrollEl.scrollTop = prevTop;
  scrollEl.scrollLeft = prevLeft;
  requestAnimationFrame(() => {
    scrollEl.scrollTop = prevTop;
    scrollEl.scrollLeft = prevLeft;
  });
}

function openTreeContextMenu(
  x: number,
  y: number,
  path: string,
  isDir: boolean,
  h: ProjectTreeHandlers,
) {
  closeContextMenu();
  const menu = document.createElement('div');
  menu.id = 'qi-context-menu';
  menu.className = 'context-menu';

  const parentDir = isDir ? path : path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const items: { label: string; danger?: boolean; sep?: boolean; run?: () => void }[] = isDir
    ? [
        { label: 'New Java Class / Type...', run: () => h.onNewJavaFile(path) },
        { label: 'New File...', run: () => h.onNewPlainFile(path) },
        { label: 'New Folder...', run: () => h.onNewFolder(path) },
        { label: '', sep: true },
        {
          label: 'Copy Relative Path',
          run: () => {
            navigator.clipboard?.writeText(path || '.').catch(() => {});
            showToast(`Copied: ${path || '.'}`);
          },
        },
        ...(path
          ? [
              { label: 'Rename...', run: () => h.onRenameEntry(path) },
              { label: 'Delete Folder...', danger: true, run: () => h.onDeleteEntry(path) },
            ]
          : []),
      ]
    : [
        { label: 'Open File', run: () => h.onOpenFile(path) },
        { label: 'New Java Class in Directory...', run: () => h.onNewJavaFile(parentDir) },
        { label: '', sep: true },
        { label: 'Rename...', run: () => h.onRenameEntry(path) },
        {
          label: 'Copy Relative Path',
          run: () => {
            navigator.clipboard?.writeText(path).catch(() => {});
            showToast(`Copied: ${path}`);
          },
        },
        { label: '', sep: true },
        { label: 'Delete File...', danger: true, run: () => h.onDeleteEntry(path) },
      ];

  menu.innerHTML = items
    .map((it, i) =>
      it.sep
        ? '<div class="context-menu-sep"></div>'
        : `<button class="context-menu-item ${it.danger ? 'danger' : ''}" data-cm-idx="${i}">${escapeHtml(it.label)}</button>`,
    )
    .join('');

  document.body.appendChild(menu);

  // Keep menu inside viewport bounds
  const rect = menu.getBoundingClientRect();
  const clampedX = Math.min(x, window.innerWidth - rect.width - 8);
  const clampedY = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(4, clampedX)}px`;
  menu.style.top = `${Math.max(4, clampedY)}px`;

  menu.querySelectorAll<HTMLElement>('[data-cm-idx]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.cmIdx);
      closeContextMenu();
      items[idx]?.run?.();
    });
  });

  const dismiss = (ev: MouseEvent) => {
    if (!menu.contains(ev.target as Node)) {
      closeContextMenu();
      window.removeEventListener('mousedown', dismiss);
    }
  };
  setTimeout(() => window.addEventListener('mousedown', dismiss), 0);
}

function inferDefaultTargetDir(): string {
  const sel = store.state.treeSelectedPath;
  if (sel) {
    const node = findNodeByPath(store.state.tree, sel);
    if (node) {
      if (node.is_dir) return node.path;
      return sel.includes('/') ? sel.slice(0, sel.lastIndexOf('/')) : '';
    }
  }
  const active = store.state.activeTabPath;
  if (active && active.includes('/')) {
    return active.slice(0, active.lastIndexOf('/'));
  }
  return '';
}

function findNodeByPath(node: FileNode | null, target: string): FileNode | null {
  if (!node) return null;
  if (node.path === target) return node;
  for (const ch of node.children) {
    const found = findNodeByPath(ch, target);
    if (found) return found;
  }
  return null;
}

function fileIcon(node: FileNode, isExpanded: boolean): string {
  if (node.is_dir) {
    const isJavaSrc = node.path.endsWith('src/main/java') || node.path.endsWith('src/test/java');
    const isPkg =
      !isJavaSrc &&
      (node.name.includes('.') || node.path.includes('src/main/java/') || node.path.includes('src/test/java/'));
    if (isPkg) {
      return `<span class="file-badge fb-pkg" title="Java Package">◫</span>`;
    }
    const color = isJavaSrc ? 'var(--accent-blue)' : 'var(--text-secondary)';
    return isExpanded
      ? `<svg class="tree-folder-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="${color}" stroke-width="1.35"><path d="M1.8 4.2h4.2l1.4 1.6h6.8v6.8H1.8z" fill="${isJavaSrc ? 'rgba(53,116,240,0.16)' : 'rgba(157,160,168,0.12)'}"/></svg>`
      : `<svg class="tree-folder-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="${color}" stroke-width="1.35"><path d="M1.8 3.6h4.2l1.4 1.5h6.8v7.3H1.8z"/></svg>`;
  }
  const ext = (node.extension || '').toLowerCase();
  if (ext === 'java') return '<span class="file-badge fb-java">C</span>';
  if (ext === 'kt' || ext === 'kts') return '<span class="file-badge fb-ts">K</span>';
  if (ext === 'xml') return '<span class="file-badge fb-xml">X</span>';
  if (ext === 'yml' || ext === 'yaml' || ext === 'properties') return '<span class="file-badge fb-yml">Y</span>';
  if (ext === 'ts' || ext === 'tsx') return '<span class="file-badge fb-ts">TS</span>';
  if (ext === 'js' || ext === 'jsx') return '<span class="file-badge fb-yml">JS</span>';
  if (ext === 'rs') return '<span class="file-badge fb-rs">RS</span>';
  if (ext === 'go') return '<span class="file-badge fb-ts">GO</span>';
  if (ext === 'py') return '<span class="file-badge fb-java">PY</span>';
  if (ext === 'json') return '<span class="file-badge fb-yml">{}</span>';
  if (ext === 'md') return '<span class="file-badge fb-default">M</span>';
  if (ext === 'db' || ext === 'sqlite' || ext === 'sql') return '<span class="file-badge fb-db">DB</span>';
  return '<span class="file-badge fb-default">F</span>';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
