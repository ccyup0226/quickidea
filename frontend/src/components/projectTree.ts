import { FileNode } from '../api/client';
import { store } from '../state/store';

export interface ProjectTreeHandlers {
  onOpenFile: (path: string) => void;
  onNewJavaFile: (dirPath: string) => void;
  onNewFile: (dirPath: string) => void;
  onDeleteEntry: (path: string) => void;
  onToggleCompact: () => void;
  onRefresh: () => void;
}

export function renderProjectTree(container: HTMLElement, h: ProjectTreeHandlers) {
  const { tree, activeTabPath, expandedDirs, compactPackages } = store.state;

  const header = `
    <div class="panel-header">
      <div class="panel-title">
        <span>Project</span>
      </div>
      <div class="panel-actions">
        <button class="icon-btn" id="btn-tree-new-java" title="New Java Class / Interface / Record (Alt+Shift+N)">+J</button>
        <button class="icon-btn" id="btn-tree-new-file" title="New File">+</button>
        <button class="icon-btn ${compactPackages ? 'active' : ''}" id="btn-tree-compact" title="Compact Middle Java Packages">pkg</button>
        <button class="icon-btn" id="btn-tree-refresh" title="Refresh & Re-index">↻</button>
      </div>
    </div>
  `;

  if (!tree) {
    container.innerHTML = `${header}<div class="panel-body" style="padding:12px;color:var(--text-muted);">Loading project files...</div>`;
    return;
  }

  const rows: string[] = [];
  const walk = (node: FileNode, depth: number) => {
    const isExpanded = expandedDirs.has(node.path) || depth === 0;
    const isSelected = !node.is_dir && node.path === activeTabPath;
    const padLeft = 8 + depth * 14;
    const badge = fileBadge(node);
    const gitMark = node.git_status
      ? `<span class="git-dot git-${node.git_status === '?' ? 'Q' : node.git_status}">${node.git_status}</span>`
      : '';

    rows.push(`
      <div class="tree-row ${isSelected ? 'active' : ''}" data-path="${escapeAttr(node.path)}" data-dir="${node.is_dir ? '1' : '0'}" style="padding-left:${padLeft}px;">
        <span class="tree-chevron">${node.is_dir ? (isExpanded ? '▾' : '▸') : ''}</span>
        ${badge}
        <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(node.name)}</span>
        ${gitMark}
      </div>
    `);

    if (node.is_dir && isExpanded) {
      for (const child of node.children) {
        walk(child, depth + 1);
      }
    }
  };
  walk(tree, 0);

  container.innerHTML = `${header}<div class="panel-body" id="project-tree-scroll">${rows.join('')}</div>`;

  container.querySelector('#btn-tree-new-java')?.addEventListener('click', () => {
    h.onNewJavaFile(inferDefaultJavaDir());
  });
  container.querySelector('#btn-tree-new-file')?.addEventListener('click', () => {
    h.onNewFile('');
  });
  container.querySelector('#btn-tree-compact')?.addEventListener('click', h.onToggleCompact);
  container.querySelector('#btn-tree-refresh')?.addEventListener('click', h.onRefresh);

  container.querySelectorAll<HTMLElement>('.tree-row').forEach((el) => {
    el.addEventListener('click', () => {
      const path = el.dataset.path || '';
      const isDir = el.dataset.dir === '1';
      if (isDir) {
        if (store.state.expandedDirs.has(path)) {
          store.state.expandedDirs.delete(path);
        } else {
          store.state.expandedDirs.add(path);
        }
        renderProjectTree(container, h);
      } else {
        h.onOpenFile(path);
      }
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const path = el.dataset.path || '';
      const isDir = el.dataset.dir === '1';
      if (!path) return;
      if (isDir) {
        h.onNewJavaFile(path);
      } else if (confirm(`Delete '${path}'?`)) {
        h.onDeleteEntry(path);
      }
    });
  });
}

function inferDefaultJavaDir(): string {
  const active = store.state.activeTabPath;
  if (active && active.includes('/')) {
    return active.slice(0, active.lastIndexOf('/'));
  }
  return 'src/main/java/com/quickidea/demo';
}

function fileBadge(node: FileNode): string {
  if (node.is_dir) {
    const isPkg = node.name.includes('.') || node.path.includes('src/main/java') || node.path.includes('src/test/java');
    return `<span class="file-badge ${isPkg ? 'fb-pkg' : 'fb-dir'}">${isPkg ? '◫' : '▸'}</span>`;
  }
  const ext = (node.extension || '').toLowerCase();
  if (ext === 'java') return '<span class="file-badge fb-java">C</span>';
  if (ext === 'xml') return '<span class="file-badge fb-xml">X</span>';
  if (ext === 'yml' || ext === 'yaml' || ext === 'properties') return '<span class="file-badge fb-yml">Y</span>';
  if (ext === 'ts' || ext === 'tsx' || ext === 'js') return '<span class="file-badge fb-ts">TS</span>';
  if (ext === 'rs') return '<span class="file-badge fb-rs">RS</span>';
  if (ext === 'db' || ext === 'sqlite' || ext === 'sql') return '<span class="file-badge fb-db">DB</span>';
  return '<span class="file-badge fb-default">F</span>';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
