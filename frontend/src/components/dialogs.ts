import { api, Diagnostic, HoverInfo, IndexedSymbol, QuickFix } from '../api/client';
import { loadRecentWorkspaces } from '../state/store';
import { closeExistingModal, closeModalAndRun } from './searchEverywhere';

export function openQuickFixModal(
  lineDiagnostics: Diagnostic[],
  handlers: {
    onApplyQuickFix: (fix: QuickFix) => void;
    onOptimizeImports: () => void;
    onFormat: () => void;
    onGenerate: () => void;
    onRename: () => void;
  },
) {
  closeExistingModal();
  const fixes: { label: string; detail: string; badge: string; run: () => void }[] = [];

  for (const d of lineDiagnostics) {
    for (const qf of d.quick_fixes) {
      fixes.push({
        label: qf.title,
        detail: d.message,
        badge: 'Quick Fix',
        run: () => handlers.onApplyQuickFix(qf),
      });
    }
  }

  fixes.push(
    { label: 'Optimize Imports', detail: 'Remove unused imports & sort declarations', badge: 'Intention', run: handlers.onOptimizeImports },
    { label: 'Reformat Code (Built-in)', detail: 'Format active file without external plugins', badge: 'Intention', run: handlers.onFormat },
    { label: 'Generate Code (Getter/Setter/Constructor/toString)', detail: 'Alt+Insert Java boilerplate generator', badge: 'Generate', run: handlers.onGenerate },
    { label: 'Rename Symbol Across Workspace', detail: 'Shift+F6 safe workspace rename', badge: 'Refactor', run: handlers.onRename },
  );

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Context Actions & Quick Fixes (Alt+Enter)</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-results">
        ${fixes
          .map(
            (f, i) => `
          <div class="modal-row" data-qf-idx="${i}">
            <div style="min-width:0;flex:1;">
              <div style="font-weight:500;">${escapeHtml(f.label)}</div>
              <div style="font-size:11px;color:var(--text-secondary);">${escapeHtml(f.detail)}</div>
            </div>
            <span class="pill-ok">${escapeHtml(f.badge)}</span>
          </div>
        `,
          )
          .join('')}
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  backdrop.querySelectorAll<HTMLElement>('[data-qf-idx]').forEach((row) => {
    row.addEventListener('click', () => {
      const idx = Number(row.dataset.qfIdx);
      closeExistingModal();
      fixes[idx]?.run();
    });
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
}

export function openRenameModal(currentSymbol: string, onConfirm: (oldName: string, newName: string) => void) {
  closeExistingModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Refactor: Rename Symbol (Shift+F6)</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        <label style="font-size:12px;color:var(--text-secondary);">Current symbol</label>
        <input class="qi-input mono" id="rename-old" value="${escapeAttr(currentSymbol)}" />
        <label style="font-size:12px;color:var(--text-secondary);">New name (applies across all workspace files)</label>
        <input class="qi-input mono" id="rename-new" value="${escapeAttr(currentSymbol)}" />
      </div>
      <div class="modal-footer">
        <button class="qi-btn" id="btn-cancel">Cancel</button>
        <button class="qi-btn primary" id="btn-apply">Refactor Rename</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const oldEl = backdrop.querySelector<HTMLInputElement>('#rename-old')!;
  const newEl = backdrop.querySelector<HTMLInputElement>('#rename-new')!;
  const submit = () => {
    const o = oldEl.value.trim();
    const n = newEl.value.trim();
    if (o && n && o !== n) {
      closeExistingModal();
      onConfirm(o, n);
    }
  };
  backdrop.querySelector('#btn-cancel')?.addEventListener('click', closeExistingModal);
  backdrop.querySelector('#btn-apply')?.addEventListener('click', submit);
  newEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') closeExistingModal();
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
  newEl.focus();
  newEl.select();
}

export function openGenerateModal(onSelect: (kind: string) => void) {
  closeExistingModal();
  const opts = [
    ['getters_setters', 'Getters & Setters', 'Generate public getX()/setX() for all instance fields'],
    ['constructor', 'Constructor', 'Generate constructor initializing all instance fields'],
    ['to_string', 'toString()', 'Generate readable @Override toString() method'],
    ['equals_hashcode', 'equals() and hashCode()', 'Generate Java 21 pattern-matching equals & Objects.hash'],
  ];

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Generate Java Code (Alt+Insert)</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-results">
        ${opts
          .map(
            ([id, title, desc]) => `
          <div class="modal-row" data-gen-kind="${id}">
            <div>
              <div style="font-weight:500;">${title}</div>
              <div style="font-size:11px;color:var(--text-secondary);">${desc}</div>
            </div>
          </div>
        `,
          )
          .join('')}
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  backdrop.querySelectorAll<HTMLElement>('[data-gen-kind]').forEach((row) => {
    row.addEventListener('click', () => {
      const k = row.dataset.genKind!;
      closeExistingModal();
      onSelect(k);
    });
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
}

export function openNewJavaFileModal(
  defaultDir: string,
  onCreate: (relPath: string, template?: string) => void,
) {
  closeExistingModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">New Java Type / File</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        <label style="font-size:12px;color:var(--text-secondary);">Directory</label>
        <input class="qi-input mono" id="nj-dir" value="${escapeAttr(defaultDir)}" />
        <label style="font-size:12px;color:var(--text-secondary);">Class or File Name</label>
        <input class="qi-input mono" id="nj-name" placeholder="OrderService" />
        <label style="font-size:12px;color:var(--text-secondary);">Template</label>
        <select class="qi-select" id="nj-tpl">
          <option value="class">Java Class</option>
          <option value="interface">Java Interface</option>
          <option value="record">Java Record</option>
          <option value="enum">Java Enum</option>
          <option value="controller">Spring @RestController</option>
          <option value="service">Spring @Service</option>
          <option value="test">Java @Test Class</option>
          <option value="plain">Plain Empty File</option>
        </select>
      </div>
      <div class="modal-footer">
        <button class="qi-btn" id="btn-cancel">Cancel</button>
        <button class="qi-btn primary" id="btn-create">Create</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const dirEl = backdrop.querySelector<HTMLInputElement>('#nj-dir')!;
  const nameEl = backdrop.querySelector<HTMLInputElement>('#nj-name')!;
  const tplEl = backdrop.querySelector<HTMLSelectElement>('#nj-tpl')!;

  const submit = () => {
    let name = nameEl.value.trim();
    if (!name) return;
    const tpl = tplEl.value;
    if (tpl !== 'plain' && !name.endsWith('.java')) {
      name += '.java';
    }
    const dir = dirEl.value.trim().replace(/\/+$/, '');
    const rel = dir ? `${dir}/${name}` : name;
    closeExistingModal();
    onCreate(rel, tpl === 'plain' ? undefined : tpl);
  };

  backdrop.querySelector('#btn-cancel')?.addEventListener('click', closeExistingModal);
  backdrop.querySelector('#btn-create')?.addEventListener('click', submit);
  nameEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') closeExistingModal();
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
  nameEl.focus();
}

export function openWorkspaceModal(currentRoot: string, onOpen: (path: string) => void) {
  closeExistingModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';

  let browseCurrent = currentRoot;
  let browseParent: string | null = null;
  let browseEntries: { name: string; path: string; is_project: boolean }[] = [];
  let loadingBrowse = false;
  let browseErr = '';

  const recents = loadRecentWorkspaces().filter((p) => p !== currentRoot);

  backdrop.innerHTML = `
    <div class="modal-card" style="width:620px;max-width:92vw;">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Open Project / Switch Workspace</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad" style="gap:10px;">
        <div>
          <label style="font-size:12px;color:var(--text-secondary);display:block;margin-bottom:4px;">Project Path (直接输入路径或下方点选文件夹)</label>
          <div style="display:flex;gap:6px;">
            <input class="qi-input mono" id="ws-path-input" style="flex:1;" value="${escapeAttr(currentRoot)}" placeholder="D:\\work\\code\\my-project" />
            <button class="qi-btn" id="btn-ws-go" title="Browse this path">Browse</button>
          </div>
        </div>
        ${
          recents.length
            ? `<div>
                 <div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">Recent Projects</div>
                 <div class="recent-ws-list">
                   ${recents
                     .slice(0, 5)
                     .map(
                       (r) =>
                         `<button class="mini-pill-btn mono recent-ws-btn" data-recent-ws="${escapeAttr(r)}" title="${escapeAttr(r)}">${escapeHtml(r)}</button>`,
                     )
                     .join('')}
                 </div>
               </div>`
            : ''
        }
        <div class="dir-browser-wrap">
          <div class="dir-browser-bar">
            <button class="mini-pill-btn" id="btn-dir-up" title="Parent Directory">↑ Up</button>
            <button class="mini-pill-btn" id="btn-dir-drives" title="Show Drives / Home">Drives</button>
            <span class="mono dir-browser-cur" id="dir-browser-cur">${escapeHtml(currentRoot || 'Drives')}</span>
          </div>
          <div class="dir-browser-list" id="dir-browser-list">
            <div style="padding:12px;color:var(--text-muted);font-size:12px;">Loading folders...</div>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="qi-btn" id="btn-cancel">Cancel</button>
        <button class="qi-btn primary" id="btn-open-ws">Open Selected Folder</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const input = backdrop.querySelector<HTMLInputElement>('#ws-path-input')!;
  const listEl = backdrop.querySelector<HTMLElement>('#dir-browser-list')!;
  const curEl = backdrop.querySelector<HTMLElement>('#dir-browser-cur')!;
  const upBtn = backdrop.querySelector<HTMLButtonElement>('#btn-dir-up')!;

  const submit = (targetPath?: string) => {
    const p = (targetPath ?? input.value).trim();
    if (p) {
      closeExistingModal();
      onOpen(p);
    }
  };

  const renderBrowser = () => {
    curEl.textContent = browseCurrent || 'Drives';
    upBtn.disabled = browseParent === null;
    if (loadingBrowse) {
      listEl.innerHTML = `<div style="padding:12px;color:var(--text-muted);font-size:12px;">Loading...</div>`;
      return;
    }
    if (browseErr) {
      listEl.innerHTML = `<div style="padding:12px;color:var(--accent-red);font-size:12px;">${escapeHtml(browseErr)}</div>`;
      return;
    }
    if (browseEntries.length === 0) {
      listEl.innerHTML = `<div style="padding:12px;color:var(--text-muted);font-size:12px;">No subfolders in this directory. Click "Open Selected Folder" to open it.</div>`;
      return;
    }
    listEl.innerHTML = browseEntries
      .map(
        (en, i) => `
        <div class="dir-browser-row" data-dir-idx="${i}">
          <span class="dir-browser-icon">📁</span>
          <span class="dir-browser-name mono">${escapeHtml(en.name)}</span>
          ${en.is_project ? '<span class="pill-ok" style="font-size:10px;padding:1px 6px;">Project</span>' : ''}
          <button class="mini-pill-btn dir-open-now" data-dir-open="${i}">Open</button>
        </div>
      `,
      )
      .join('');
  };

  const loadDir = async (target?: string) => {
    loadingBrowse = true;
    browseErr = '';
    renderBrowser();
    try {
      const res = await api.browseDirs(target);
      browseCurrent = res.current;
      browseParent = res.parent;
      browseEntries = res.entries;
      if (res.current) {
        input.value = res.current;
      }
    } catch (err) {
      browseErr = String(err);
      browseEntries = [];
    } finally {
      loadingBrowse = false;
      renderBrowser();
    }
  };

  listEl.addEventListener('click', (e) => {
    const openBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-dir-open]');
    if (openBtn) {
      e.stopPropagation();
      const en = browseEntries[Number(openBtn.dataset.dirOpen)];
      if (en) submit(en.path);
      return;
    }
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-dir-idx]');
    if (row) {
      const en = browseEntries[Number(row.dataset.dirIdx)];
      if (en) loadDir(en.path);
    }
  });

  backdrop.querySelectorAll<HTMLElement>('[data-recent-ws]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.recentWs;
      if (p) submit(p);
    });
  });

  upBtn.addEventListener('click', () => {
    if (browseParent !== null) loadDir(browseParent);
  });
  backdrop.querySelector('#btn-dir-drives')?.addEventListener('click', () => loadDir(''));
  backdrop.querySelector('#btn-ws-go')?.addEventListener('click', () => loadDir(input.value.trim()));
  backdrop.querySelector('#btn-cancel')?.addEventListener('click', closeExistingModal);
  backdrop.querySelector('#btn-open-ws')?.addEventListener('click', () => submit());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
    if (e.key === 'Escape') closeExistingModal();
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });

  input.focus();
  input.select();
  loadDir(currentRoot || '');
}

export function openConfirmModal(
  title: string,
  message: string,
  confirmLabel: string,
  danger: boolean,
  onConfirm: () => void,
) {
  closeExistingModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">${escapeHtml(title)}</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        <div style="font-size:12.5px;color:var(--text-primary);line-height:1.5;word-break:break-all;">${escapeHtml(message)}</div>
      </div>
      <div class="modal-footer">
        <button class="qi-btn" id="btn-cancel">Cancel</button>
        <button class="qi-btn ${danger ? 'danger' : 'primary'}" id="btn-confirm">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  const confirmBtn = backdrop.querySelector<HTMLButtonElement>('#btn-confirm')!;
  backdrop.querySelector('#btn-cancel')?.addEventListener('click', closeExistingModal);
  confirmBtn.addEventListener('click', () => {
    closeExistingModal();
    onConfirm();
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
  confirmBtn.focus();
}

export function openPromptModal(
  title: string,
  label: string,
  initialValue: string,
  placeholder: string,
  confirmLabel: string,
  onConfirm: (value: string) => void,
) {
  closeExistingModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">${escapeHtml(title)}</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        <label style="font-size:12px;color:var(--text-secondary);">${escapeHtml(label)}</label>
        <input class="qi-input mono" id="qi-prompt-input" value="${escapeAttr(initialValue)}" placeholder="${escapeAttr(placeholder)}" />
      </div>
      <div class="modal-footer">
        <button class="qi-btn" id="btn-cancel">Cancel</button>
        <button class="qi-btn primary" id="btn-ok">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  const input = backdrop.querySelector<HTMLInputElement>('#qi-prompt-input')!;
  const submit = () => {
    const val = input.value.trim();
    if (val) {
      closeExistingModal();
      onConfirm(val);
    }
  };
  backdrop.querySelector('#btn-cancel')?.addEventListener('click', closeExistingModal);
  backdrop.querySelector('#btn-ok')?.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
    if (e.key === 'Escape') closeExistingModal();
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
  input.focus();
  input.select();
}

export function openRecentFilesModal(
  recentPaths: string[],
  title: string,
  handlers: {
    onOpenFile: (path: string) => void;
    onOpenTool: (actionId: string) => void;
  },
) {
  closeExistingModal();
  let filter = '';
  let selectedIdx = 0;

  const toolWindows = [
    ['view.rebel', '⚡ QuickRebel', 'Alt+6'],
    ['view.terminal', 'Terminal', 'Alt+F12'],
    ['view.git', 'Git', 'Alt+9'],
    ['view.endpoints', 'Spring Endpoints', 'Alt+8'],
    ['view.structure', 'Structure', 'Alt+7'],
    ['view.http', 'HTTP Client', 'Ctrl+Alt+H'],
    ['view.database', 'Database (SQLite)', 'Ctrl+Alt+D'],
    ['view.zero_plugin', 'Zero-Plugin Engine', 'Ctrl+Alt+S'],
  ];

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card" id="recent-files-modal">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">${escapeHtml(title)}</span>
        <span class="kbd">ESC</span>
      </div>
      <input class="modal-search-input" id="rf-input" placeholder="Type to filter recent files..." autocomplete="off" />
      <div style="display:flex;min-height:260px;max-height:380px;overflow:hidden;">
        <div style="width:205px;border-right:1px solid var(--border-subtle);overflow:auto;padding:6px 0;background:var(--bg-surface-alt);">
          <div class="section-label" style="padding:4px 12px;"><span>Tool Windows</span></div>
          ${toolWindows
            .map(
              ([id, label, kbd]) => `
            <div class="modal-row" data-rf-tool="${id}" style="padding:5px 12px;font-size:12px;">
              <span>${label}</span>
              <span class="kbd">${kbd}</span>
            </div>
          `,
            )
            .join('')}
        </div>
        <div style="flex:1;overflow:auto;padding:6px 0;" id="rf-list"></div>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  const input = backdrop.querySelector<HTMLInputElement>('#rf-input')!;
  const listEl = backdrop.querySelector<HTMLElement>('#rf-list')!;

  const filtered = () => {
    const q = filter.trim().toLowerCase();
    return q ? recentPaths.filter((p) => p.toLowerCase().includes(q)) : recentPaths;
  };

  const renderList = () => {
    const items = filtered();
    if (selectedIdx >= items.length) selectedIdx = Math.max(0, items.length - 1);
    if (!items.length) {
      listEl.innerHTML = '<div style="padding:16px;color:var(--text-muted);text-align:center;">No matching recent files</div>';
      return;
    }
    listEl.innerHTML = `
      <div class="section-label" style="padding:4px 12px;"><span>Files (${items.length})</span></div>
      ${items
        .map((p, i) => {
          const name = p.split('/').pop() || p;
          return `
            <div class="modal-row ${i === selectedIdx ? 'selected' : ''}" data-rf-idx="${i}">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:500;">${escapeHtml(name)}</div>
                <div class="mono" style="font-size:11px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p)}</div>
              </div>
            </div>
          `;
        })
        .join('')}
    `;
    listEl.querySelectorAll<HTMLElement>('[data-rf-idx]').forEach((row) => {
      row.addEventListener('click', () => {
        const target = items[Number(row.dataset.rfIdx)];
        if (target) {
          closeExistingModal();
          handlers.onOpenFile(target);
        }
      });
    });
  };

  backdrop.querySelectorAll<HTMLElement>('[data-rf-tool]').forEach((row) => {
    row.addEventListener('click', () => {
      const actionId = row.dataset.rfTool!;
      closeExistingModal();
      handlers.onOpenTool(actionId);
    });
  });

  input.addEventListener('input', () => {
    filter = input.value;
    selectedIdx = 0;
    renderList();
  });
  input.addEventListener('keydown', (e) => {
    const items = filtered();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeExistingModal();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIdx = Math.min(items.length - 1, selectedIdx + 1);
      renderList();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIdx = Math.max(0, selectedIdx - 1);
      renderList();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const target = items[selectedIdx];
      if (target) {
        closeModalAndRun(() => handlers.onOpenFile(target));
      }
    }
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });

  renderList();
  input.focus();
}

export function openFileStructureModal(
  fileName: string,
  symbols: IndexedSymbol[],
  onJump: (line: number, col: number) => void,
) {
  closeExistingModal();
  let filter = '';
  let selectedIdx = 0;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card" id="file-structure-modal">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">File Structure — ${escapeHtml(fileName)} (Ctrl+F12)</span>
        <span class="kbd">ESC</span>
      </div>
      <input class="modal-search-input" id="fs-input" placeholder="Filter classes, methods, constructors, and fields..." autocomplete="off" />
      <div class="modal-results" id="fs-results"></div>
    </div>
  `;

  document.body.appendChild(backdrop);
  const input = backdrop.querySelector<HTMLInputElement>('#fs-input')!;
  const resultsEl = backdrop.querySelector<HTMLElement>('#fs-results')!;

  const filtered = () => {
    const q = filter.trim().toLowerCase();
    return q
      ? symbols.filter(
          (s) => s.name.toLowerCase().includes(q) || s.signature.toLowerCase().includes(q),
        )
      : symbols;
  };

  const render = () => {
    const list = filtered();
    if (selectedIdx >= list.length) selectedIdx = Math.max(0, list.length - 1);
    if (!list.length) {
      resultsEl.innerHTML = '<div style="padding:16px;color:var(--text-muted);text-align:center;">No matching members</div>';
      return;
    }
    resultsEl.innerHTML = list
      .map(
        (s, i) => `
        <div class="modal-row ${i === selectedIdx ? 'selected' : ''}" data-fs-idx="${i}">
          <div style="display:flex;align-items:center;gap:9px;min-width:0;flex:1;">
            <span class="pill-muted mono" style="font-size:10px;">${escapeHtml(s.kind)}</span>
            <div style="min-width:0;flex:1;">
              <div style="font-weight:500;">${escapeHtml(s.name)}</div>
              <div class="mono" style="font-size:11px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.signature)}</div>
            </div>
          </div>
          <span class="mono" style="font-size:11px;color:var(--text-muted);">:${s.line}</span>
        </div>
      `,
      )
      .join('');
    resultsEl.querySelectorAll<HTMLElement>('[data-fs-idx]').forEach((row) => {
      row.addEventListener('click', () => {
        const sym = list[Number(row.dataset.fsIdx)];
        if (sym) {
          closeModalAndRun(() => onJump(sym.line, sym.col));
        }
      });
    });
  };

  input.addEventListener('input', () => {
    filter = input.value;
    selectedIdx = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    const list = filtered();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeExistingModal();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIdx = Math.min(list.length - 1, selectedIdx + 1);
      render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIdx = Math.max(0, selectedIdx - 1);
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const sym = list[selectedIdx];
      if (sym) {
        closeModalAndRun(() => onJump(sym.line, sym.col));
      }
    }
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });

  render();
  input.focus();
}

export function openGoToLineModal(
  currentLine: number,
  currentCol: number,
  onJump: (line: number, col: number) => void,
) {
  closeExistingModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact" id="goto-line-modal">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Go to Line:Column (Ctrl+G)</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        <label style="font-size:12px;color:var(--text-secondary);">Enter line[:column]</label>
        <input class="qi-input mono" id="gtl-input" value="${currentLine}:${currentCol}" placeholder="42 or 42:10" />
      </div>
      <div class="modal-footer">
        <button class="qi-btn" id="btn-cancel">Cancel</button>
        <button class="qi-btn primary" id="btn-jump">Go</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const input = backdrop.querySelector<HTMLInputElement>('#gtl-input')!;
  const submit = () => {
    const parts = input.value.trim().split(':');
    const line = parseInt(parts[0], 10);
    const col = parts[1] ? parseInt(parts[1], 10) : 1;
    if (!Number.isNaN(line) && line >= 1) {
      const targetCol = Number.isNaN(col) ? 1 : Math.max(1, col);
      closeModalAndRun(() => onJump(line, targetCol));
    }
  };
  backdrop.querySelector('#btn-cancel')?.addEventListener('click', closeExistingModal);
  backdrop.querySelector('#btn-jump')?.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      submit();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeExistingModal();
    }
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
  input.focus();
  input.select();
}

export function openQuickDocModal(info: HoverInfo, onJump?: (path: string, line: number) => void) {
  closeExistingModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card compact" id="quick-doc-modal">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Quick Documentation (Ctrl+Q)</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        <div class="mono" style="font-weight:600;color:var(--text-bright);">
          <span style="color:var(--accent-blue);margin-right:6px;">${escapeHtml(info.kind)}</span>${escapeHtml(info.title)}
        </div>
        <pre class="mono" style="margin:0;padding:8px 10px;border-radius:6px;background:var(--bg-canvas);border:1px solid var(--border-subtle);overflow:auto;font-size:12px;">${escapeHtml(info.signature)}</pre>
        ${
          info.documentation
            ? `<div style="color:var(--text-secondary);white-space:pre-wrap;font-size:12.5px;">${escapeHtml(info.documentation)}</div>`
            : '<div style="color:var(--text-muted);font-size:12px;">No Javadoc comment attached.</div>'
        }
        ${
          info.file_path
            ? `<div class="mono" style="font-size:11px;color:var(--text-muted);">Declared in ${escapeHtml(info.file_path)}:${info.line || 1}</div>`
            : ''
        }
      </div>
      <div class="modal-footer">
        ${
          info.file_path && onJump
            ? '<button class="qi-btn" id="btn-doc-jump">Jump to Source</button>'
            : ''
        }
        <button class="qi-btn primary" id="btn-ok">Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#btn-ok')?.addEventListener('click', closeExistingModal);
  backdrop.querySelector('#btn-doc-jump')?.addEventListener('click', () => {
    closeExistingModal();
    if (info.file_path && onJump) onJump(info.file_path, info.line || 1);
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
}

export function openKeymapModal() {
  closeExistingModal();
  const rows = [
    ['Double Shift', 'Search Everywhere (Classes, Files, Symbols, Endpoints, Actions)'],
    ['Ctrl+N / Ctrl+Shift+N', 'Go to Class / Go to File'],
    ['Ctrl+Alt+Shift+N', 'Go to Symbol across Workspace'],
    ['Ctrl+E / Ctrl+Shift+E', 'Recent Files & Tool Windows / Recently Edited Files'],
    ['Ctrl+F12', 'File Structure Popup (Current Class Methods & Fields)'],
    ['Ctrl+G', 'Go to Line:Column'],
    ['Ctrl+B / Ctrl+Click / F12', 'Go to Definition across Workspace'],
    ['Ctrl+Alt+← / Ctrl+Alt+→', 'Navigate Back / Navigate Forward'],
    ['Ctrl+Shift+Backspace', 'Navigate to Last Edit Location'],
    ['Ctrl+Q', 'Quick Documentation Popup'],
    ['Alt+F7', 'Find Usages / References'],
    ['Ctrl+Shift+F / Ctrl+F / Ctrl+R', 'Find in Files / Find / Replace in File'],
    ['Alt+Enter', 'Quick Fixes (Auto-Import, Remove Unused Import, Intentions)'],
    ['Shift+F6 / Ctrl+Alt+V', 'Rename Symbol / Extract Local Variable'],
    ['Ctrl+Alt+L / Ctrl+Alt+O', 'Reformat Code / Optimize Imports'],
    ['Alt+Insert', 'Generate Getter/Setter, Constructor, toString, equals'],
    ['Ctrl+W / Ctrl+Shift+W', 'Extend Selection / Shrink Selection'],
    ['Ctrl+D / Ctrl+Y', 'Duplicate Line or Selection / Delete Line'],
    ['Ctrl+Shift+↑↓ / Alt+Shift+↑↓', 'Move Line / Statement Up & Down'],
    ['Shift+Enter / Ctrl+Alt+Enter', 'Start New Line Below / Above'],
    ['Ctrl+Shift+Enter', 'Complete Current Statement (; or { })'],
    ['Ctrl+Shift+U / Ctrl+Shift+J', 'Toggle Case (UPPER/lower) / Smart Join Lines'],
    ['Ctrl+/ / Ctrl+Shift+/', 'Toggle Line Comment / Toggle Block Comment'],
    ['F2 / Shift+F2', 'Next / Previous Highlighted Error or Warning'],
    ['Shift+F10 / Ctrl+F9', 'Run with QuickRebel Agent / Build Project'],
    ['Ctrl+F10', 'QuickRebel HotSwap Running Java App (Zero-Restart JRebel)'],
    ['Alt+1 / 6 / 7 / 8 / 9 / F12', 'Project / QuickRebel / Structure / Spring / Git / Terminal'],
  ];

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">QuickIDEA — Full JetBrains IntelliJ IDEA Keymap</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        ${rows
          .map(
            ([k, desc]) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-radius:6px;background:var(--bg-surface-alt);border:1px solid var(--border-subtle);gap:10px;">
            <span>${escapeHtml(desc)}</span>
            <span class="kbd" style="white-space:nowrap;">${escapeHtml(k)}</span>
          </div>
        `,
          )
          .join('')}
      </div>
      <div class="modal-footer">
        <button class="qi-btn primary" id="btn-ok">Got it</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#btn-ok')?.addEventListener('click', closeExistingModal);
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
