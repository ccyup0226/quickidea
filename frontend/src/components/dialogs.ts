import { Diagnostic, QuickFix } from '../api/client';
import { closeExistingModal } from './searchEverywhere';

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
  backdrop.innerHTML = `
    <div class="modal-card compact">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Open Project / Switch Workspace</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        <label style="font-size:12px;color:var(--text-secondary);">Local Project Directory Path</label>
        <input class="qi-input mono" id="ws-path-input" value="${escapeAttr(currentRoot)}" />
        <div style="font-size:11.5px;color:var(--text-secondary);">
          QuickIDEA automatically detects Maven, Gradle, Spring Boot, Node/TS, Rust, Python & Go with zero plugin setup.
        </div>
      </div>
      <div class="modal-footer">
        <button class="qi-btn" id="btn-cancel">Cancel</button>
        <button class="qi-btn primary" id="btn-open-ws">Open Workspace</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const input = backdrop.querySelector<HTMLInputElement>('#ws-path-input')!;
  const submit = () => {
    const p = input.value.trim();
    if (p) {
      closeExistingModal();
      onOpen(p);
    }
  };
  backdrop.querySelector('#btn-cancel')?.addEventListener('click', closeExistingModal);
  backdrop.querySelector('#btn-open-ws')?.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') closeExistingModal();
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
  input.focus();
}

export function openKeymapModal() {
  closeExistingModal();
  const rows = [
    ['Double Shift', 'Search Everywhere (Classes, Files, Endpoints, Actions)'],
    ['Ctrl+Shift+F', 'Find in Files (Regex + Glob)'],
    ['Ctrl+B / Ctrl+Click', 'Go to Definition across Workspace'],
    ['Alt+F7', 'Find Usages / References'],
    ['Alt+Enter', 'Quick Fixes (Auto-Import, Remove Unused Import, Intentions)'],
    ['Shift+F6', 'Workspace-Wide Rename Refactoring'],
    ['Ctrl+Alt+L', 'Built-in Zero-Plugin Code Formatter'],
    ['Ctrl+Alt+O', 'Optimize Java Imports'],
    ['Alt+Insert', 'Generate Getter/Setter, Constructor, toString, equals'],
    ['Shift+F10', 'Run Active Configuration with Built-in QuickRebel Agent'],
    ['Ctrl+F10', 'QuickRebel HotSwap Running Java App (Zero-Restart JRebel)'],
    ['Ctrl+F9', 'Build / Compile Project with javac Diagnostics'],
    ['Ctrl+D / Ctrl+Y', 'Duplicate Line / Delete Line (IntelliJ Classic)'],
    ['Alt+6 / Alt+F12 / Alt+9', 'Toggle QuickRebel / Terminal / Git'],
  ];

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">QuickIDEA — IntelliJ Keymap & Built-in Zero-Plugin Suite</span>
        <span class="kbd">ESC</span>
      </div>
      <div class="modal-body-pad">
        ${rows
          .map(
            ([k, desc]) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-radius:6px;background:var(--bg-surface-alt);border:1px solid var(--border-subtle);">
            <span>${escapeHtml(desc)}</span>
            <span class="kbd">${escapeHtml(k)}</span>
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
