import { RunConfig } from '../api/client';
import { store } from '../state/store';

export interface TitleBarHandlers {
  onOpenWorkspace: () => void;
  onSelectRunConfig: (id: string) => void;
  onRunActive: () => void;
  onStopRun: () => void;
  onHotReload: () => void;
  onOpenRebel: () => void;
  onBuildProject: () => void;
  onOpenSearch: () => void;
  onToggleGit: () => void;
  onToggleEngine: () => void;
  onToggleTheme: () => void;
  onOpenKeymap: () => void;
}

export function renderTitleBar(container: HTMLElement, h: TitleBarHandlers) {
  const { project, git, selectedRunId, runRunning, rebel, theme } = store.state;
  const projectName = project?.name || 'QuickIDEA';
  const initials = projectName.slice(0, 2).toUpperCase();
  const branch = git?.is_repo ? git.branch : 'local';
  const configs: RunConfig[] = project?.run_configs || [];
  const activeRunId = selectedRunId || configs[0]?.id || '';
  const rebelAttached = !!rebel?.agent_attached;
  const rebelEnabled = rebel ? rebel.config.enabled : true;

  container.innerHTML = `
    <div class="title-left">
      <div class="brand-chip" id="btn-brand-home" title="QuickIDEA — Zero-Plugin Fast IDE">
        <img src="/logo.png" alt="QuickIDEA" />
        <span class="brand-name">QuickIDEA</span>
      </div>
      <button class="project-pill" id="btn-open-workspace" title="Switch Workspace (Ctrl+Alt+P)">
        <span class="project-avatar">${escapeHtml(initials)}</span>
        <span>${escapeHtml(projectName)}</span>
        <span style="color:var(--text-muted);font-size:10px;">▾</span>
      </button>
      <button class="branch-pill" id="btn-branch-pill" title="Git Tool Window (Alt+9)">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <circle cx="4.5" cy="3.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><circle cx="11.5" cy="5.5" r="1.8"/>
          <path d="M4.5 5.3v5.4M11.5 7.3c0 2.5-2.5 3.2-7 3.2"/>
        </svg>
        <span>${escapeHtml(branch)}</span>
      </button>
      <button class="zero-plugin-badge" id="btn-zero-plugin" title="Zero-Plugin Native Engine Ready — Click to inspect toolchains">
        <span>●</span>
        <span>Zero-Plugin Ready</span>
      </button>
    </div>

    <div class="title-center">
      <div class="run-widget">
        <select class="run-select" id="select-run-config" aria-label="Run Configuration">
          ${
            configs.length
              ? configs
                  .map(
                    (c) =>
                      `<option value="${escapeHtml(c.id)}" ${c.id === activeRunId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`,
                  )
                  .join('')
              : '<option value="">No Run Config</option>'
          }
        </select>
        <button class="icon-btn run-play" id="btn-run-active" title="Run with QuickRebel Agent (Shift+F10)">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5l10 5.5-10 5.5z"/></svg>
        </button>
        ${
          runRunning
            ? `<button class="icon-btn run-stop" id="btn-stop-run" title="Stop Running Process">
                 <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="3" width="10" height="10" rx="1.5"/></svg>
               </button>`
            : ''
        }
        <button class="icon-btn rebel-btn ${rebelAttached ? 'attached' : ''}" id="btn-rebel-hotswap" title="${
          rebelAttached
            ? 'QuickRebel Attached — Click to HotSwap classes now (Ctrl+F10)'
            : 'QuickRebel Built-in JRebel Mode — Click to configure (Alt+6)'
        }">
          <span>⚡</span>
          <span style="font-size:11px;">${rebelAttached ? 'HotSwap' : rebelEnabled ? 'Rebel' : 'Rebel Off'}</span>
        </button>
        <button class="icon-btn" id="btn-build-project" title="Build / Compile Project (Ctrl+F9)">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M9.5 3.5l3 3-7 7H2.5v-3l7-7z"/><path d="M8 5l3 3"/>
          </svg>
        </button>
      </div>
    </div>

    <div class="title-right">
      <button class="search-trigger" id="btn-search-everywhere" title="Search Everywhere (Double Shift)">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6">
            <circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>
          </svg>
          Search Everywhere...
        </span>
        <span class="kbd">⇧⇧</span>
      </button>
      <button class="icon-btn" id="btn-keymap-help" title="IntelliJ Shortcuts & Built-in Features">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><path d="M4 6.5h1M7 6.5h1M10 6.5h2M4.5 9.5h7"/>
        </svg>
      </button>
      <button class="icon-btn" id="btn-theme-toggle" title="Toggle Dark / Light Theme">
        ${theme === 'dark' ? '☀' : '☾'}
      </button>
    </div>
  `;

  container.querySelector('#btn-open-workspace')?.addEventListener('click', h.onOpenWorkspace);
  container.querySelector('#btn-branch-pill')?.addEventListener('click', h.onToggleGit);
  container.querySelector('#btn-zero-plugin')?.addEventListener('click', h.onToggleEngine);
  container.querySelector('#select-run-config')?.addEventListener('change', (e) => {
    h.onSelectRunConfig((e.target as HTMLSelectElement).value);
  });
  container.querySelector('#btn-run-active')?.addEventListener('click', h.onRunActive);
  container.querySelector('#btn-stop-run')?.addEventListener('click', h.onStopRun);
  container.querySelector('#btn-rebel-hotswap')?.addEventListener('click', () => {
    if (rebelAttached) h.onHotReload();
    else h.onOpenRebel();
  });
  container.querySelector('#btn-build-project')?.addEventListener('click', h.onBuildProject);
  container.querySelector('#btn-search-everywhere')?.addEventListener('click', h.onOpenSearch);
  container.querySelector('#btn-theme-toggle')?.addEventListener('click', h.onToggleTheme);
  container.querySelector('#btn-keymap-help')?.addEventListener('click', h.onOpenKeymap);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
