import { api, SearchEverywhereItem, SearchMatch } from '../api/client';

export interface SearchModalHandlers {
  onJumpTo: (path: string, line: number, col?: number) => void;
  onExecuteAction: (actionId: string) => void;
}

export function openSearchEverywhereModal(initialScope: string, h: SearchModalHandlers) {
  closeExistingModal();
  let scope = initialScope || 'all';
  let items: SearchEverywhereItem[] = [];
  let selectedIdx = 0;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';

  backdrop.innerHTML = `
    <div class="modal-card" id="search-everywhere-modal">
      <div class="modal-head">
        <div class="modal-tabs">
          ${[
            ['all', 'All'],
            ['classes', 'Classes'],
            ['files', 'Files'],
            ['symbols', 'Symbols'],
            ['endpoints', 'Endpoints'],
            ['actions', 'Actions'],
          ]
            .map(
              ([id, label]) =>
                `<button class="modal-tab ${id === scope ? 'active' : ''}" data-scope="${id}">${label}</button>`,
            )
            .join('')}
        </div>
        <span class="kbd">ESC</span>
      </div>
      <input class="modal-search-input" id="se-input" placeholder="Search classes, files, Spring endpoints, symbols, or IDE actions..." autocomplete="off" />
      <div class="modal-results" id="se-results"></div>
    </div>
  `;

  document.body.appendChild(backdrop);
  const input = backdrop.querySelector<HTMLInputElement>('#se-input')!;
  const resultsEl = backdrop.querySelector<HTMLElement>('#se-results')!;

  const renderResults = () => {
    if (!items.length) {
      resultsEl.innerHTML = '<div style="padding:16px;color:var(--text-muted);text-align:center;">No matching results</div>';
      return;
    }
    resultsEl.innerHTML = items
      .map(
        (it, i) => `
        <div class="modal-row ${i === selectedIdx ? 'selected' : ''}" data-se-idx="${i}">
          <div style="display:flex;align-items:center;gap:9px;min-width:0;flex:1;">
            <span class="pill-muted mono" style="font-size:10px;">${escapeHtml(it.badge)}</span>
            <div style="min-width:0;flex:1;">
              <div style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.title)}</div>
              <div style="font-size:11px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.subtitle)}</div>
            </div>
          </div>
          <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(it.category)}</span>
        </div>
      `,
      )
      .join('');

    resultsEl.querySelectorAll<HTMLElement>('[data-se-idx]').forEach((row) => {
      row.addEventListener('click', () => activate(Number(row.dataset.seIdx)));
    });
  };

  const activate = (idx: number) => {
    const item = items[idx];
    if (!item) return;
    closeModalAndRun(() => {
      if (item.action_id) {
        h.onExecuteAction(item.action_id);
      } else if (item.path) {
        h.onJumpTo(item.path, item.line || 1, item.col || 1);
      }
    });
  };

  const fetchItems = async () => {
    try {
      items = await api.searchEverywhere(input.value, scope);
      selectedIdx = 0;
      renderResults();
    } catch {
      items = [];
      renderResults();
    }
  };

  backdrop.querySelectorAll<HTMLElement>('[data-scope]').forEach((tab) => {
    tab.addEventListener('click', () => {
      scope = tab.dataset.scope || 'all';
      backdrop.querySelectorAll('.modal-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      fetchItems();
      input.focus();
    });
  });

  input.addEventListener('input', () => {
    fetchItems();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeExistingModal();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIdx = Math.min(items.length - 1, selectedIdx + 1);
      renderResults();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIdx = Math.max(0, selectedIdx - 1);
      renderResults();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      activate(selectedIdx);
    }
  });

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });

  input.focus();
  fetchItems();
}

export function openFindInFilesModal(h: SearchModalHandlers) {
  closeExistingModal();
  let matches: SearchMatch[] = [];
  let timer: number | undefined;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'qi-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card" id="find-in-files-modal">
      <div class="modal-head">
        <span style="font-weight:600;color:var(--text-bright);">Find in Files</span>
        <div style="display:flex;align-items:center;gap:8px;font-size:11.5px;">
          <label><input type="checkbox" id="fif-case" /> Match Case</label>
          <label><input type="checkbox" id="fif-regex" /> Regex</label>
          <input class="qi-input mono" id="fif-glob" style="width:90px;padding:2px 6px;font-size:11px;" placeholder="*.java" />
        </div>
      </div>
      <input class="modal-search-input" id="fif-input" placeholder="Search text across workspace..." autocomplete="off" />
      <div class="modal-results" id="fif-results">
        <div style="padding:16px;color:var(--text-muted);text-align:center;">Type to search across all project files</div>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  const input = backdrop.querySelector<HTMLInputElement>('#fif-input')!;
  const caseEl = backdrop.querySelector<HTMLInputElement>('#fif-case')!;
  const regexEl = backdrop.querySelector<HTMLInputElement>('#fif-regex')!;
  const globEl = backdrop.querySelector<HTMLInputElement>('#fif-glob')!;
  const resultsEl = backdrop.querySelector<HTMLElement>('#fif-results')!;

  const runSearch = async () => {
    const q = input.value.trim();
    if (!q) {
      resultsEl.innerHTML = '<div style="padding:16px;color:var(--text-muted);text-align:center;">Type to search across all project files</div>';
      return;
    }
    try {
      matches = await api.findInFiles(q, caseEl.checked, regexEl.checked, globEl.value.trim() || undefined);
      if (!matches.length) {
        resultsEl.innerHTML = '<div style="padding:16px;color:var(--text-muted);text-align:center;">No matches found</div>';
        return;
      }
      resultsEl.innerHTML = matches
        .map(
          (m, i) => `
          <div class="modal-row" data-fif-idx="${i}">
            <div style="min-width:0;flex:1;">
              <div class="mono" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(m.line_text.trim())}</div>
              <div class="mono" style="font-size:11px;color:var(--text-secondary);">${escapeHtml(m.path)}:${m.line}:${m.col}</div>
            </div>
          </div>
        `,
        )
        .join('');
      resultsEl.querySelectorAll<HTMLElement>('[data-fif-idx]').forEach((row) => {
        row.addEventListener('click', () => {
          const m = matches[Number(row.dataset.fifIdx)];
          if (m) {
            closeExistingModal();
            h.onJumpTo(m.path, m.line, m.col);
          }
        });
      });
    } catch (err) {
      resultsEl.innerHTML = `<div style="padding:14px;color:var(--accent-red);">${escapeHtml(String(err))}</div>`;
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = window.setTimeout(runSearch, 140);
  };

  input.addEventListener('input', schedule);
  caseEl.addEventListener('change', runSearch);
  regexEl.addEventListener('change', runSearch);
  globEl.addEventListener('input', schedule);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeExistingModal();
  });
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeExistingModal();
  });
  input.focus();
}

export function closeExistingModal() {
  document.getElementById('qi-modal-backdrop')?.remove();
}

/**
 * Close modal immediately, suppress any trailing Enter keypress/beforeinput events
 * from leaking into a freshly focused CodeMirror editor, and run the jump action after keyup.
 */
export function closeModalAndRun(fn: () => void) {
  closeExistingModal();
  let ran = false;

  const blockEnter = (ev: Event) => {
    const ke = ev as KeyboardEvent;
    const ie = ev as InputEvent;
    if (
      ke.key === 'Enter' ||
      ie.inputType === 'insertLineBreak' ||
      ie.inputType === 'insertParagraph'
    ) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  const finish = () => {
    if (ran) return;
    ran = true;
    window.removeEventListener('keyup', onKeyUp, true);
    fn();
    setTimeout(() => {
      window.removeEventListener('keypress', blockEnter, true);
      window.removeEventListener('beforeinput', blockEnter, true);
    }, 60);
  };

  const onKeyUp = (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      finish();
    }
  };

  window.addEventListener('keypress', blockEnter, true);
  window.addEventListener('beforeinput', blockEnter, true);
  window.addEventListener('keyup', onKeyUp, true);
  setTimeout(finish, 45);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
