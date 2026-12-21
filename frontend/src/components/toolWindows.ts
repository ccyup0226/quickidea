import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { api, HotReloadConfig, QuickFix, RunConfig, SpringEndpoint, wsBase } from '../api/client';
import { showToast, store } from '../state/store';

export interface ToolWindowHandlers {
  onJumpTo: (path: string, line: number, col?: number) => void;
  onRunConfig: (config: RunConfig) => void;
  onStopRun: () => void;
  onClearRunLogs: () => void;
  onTryEndpoint: (ep: SpringEndpoint) => void;
  onApplyQuickFix: (path: string, fix: QuickFix) => void;
  onRefreshGit: () => void;
  onReindex: () => void;
  onSendHttp: () => void;
  onSelectDb: (db: string) => void;
  onRunSql: (sql: string) => void;
  onHotReload: () => void;
  onUpdateRebelConfig: (cfg: HotReloadConfig) => void;
  onClearRebelHistory: () => void;
}

// Persistent xterm instance so switching bottom tabs doesn't kill the shell!
let terminalInstance: Terminal | null = null;
let fitAddon: FitAddon | null = null;
let terminalSocket: WebSocket | null = null;
let terminalHostEl: HTMLElement | null = null;
let resizeBound = false;

/** Dispose active PTY session so opening a new workspace starts terminal in the new folder. */
export function resetTerminalSession() {
  try {
    terminalSocket?.close();
  } catch {
    // ignore
  }
  terminalSocket = null;
  try {
    terminalInstance?.dispose();
  } catch {
    // ignore
  }
  terminalInstance = null;
  fitAddon = null;
  terminalHostEl?.remove();
  terminalHostEl = null;
}

export function mountOrFocusTerminal(container: HTMLElement, shouldFocus = false) {
  if (!terminalHostEl) {
    terminalHostEl = document.createElement('div');
    terminalHostEl.className = 'terminal-wrap';
    terminalHostEl.id = 'pty-terminal-host';
  }
  if (terminalHostEl.parentElement !== container) {
    container.innerHTML = '';
    container.appendChild(terminalHostEl);
  }

  if (!terminalInstance) {
    terminalInstance = new Terminal({
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: 12.5,
      lineHeight: 1.4,
      cursorBlink: true,
      theme: {
        background: '#18191c',
        foreground: '#dfe1e5',
        cursor: '#3574f0',
        selectionBackground: 'rgba(53, 116, 240, 0.35)',
        green: '#5fad65',
        blue: '#56a8f5',
        yellow: '#e0a53e',
        red: '#db5c5c',
        cyan: '#2aacb8',
      },
    });
    fitAddon = new FitAddon();
    terminalInstance.loadAddon(fitAddon);
    terminalInstance.open(terminalHostEl);

    const connectWs = () => {
      terminalSocket = new WebSocket(`${wsBase()}/api/terminal/ws`);
      terminalSocket.onopen = () => {
        setTimeout(() => {
          fitAddon?.fit();
          if (terminalInstance && terminalSocket?.readyState === WebSocket.OPEN) {
            terminalSocket.send(
              JSON.stringify({
                type: 'resize',
                cols: terminalInstance.cols,
                rows: terminalInstance.rows,
              }),
            );
          }
        }, 60);
      };
      terminalSocket.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'output' && typeof msg.data === 'string') {
            terminalInstance?.write(msg.data);
          }
        } catch {
          terminalInstance?.write(String(ev.data));
        }
      };
      terminalSocket.onclose = () => {
        terminalInstance?.writeln('\r\n\x1b[33m[QuickIDEA Terminal disconnected — reopen tab to reconnect]\x1b[0m');
      };
    };

    terminalInstance.onData((data) => {
      if (terminalSocket?.readyState === WebSocket.OPEN) {
        terminalSocket.send(JSON.stringify({ type: 'input', data }));
      }
    });

    if (!resizeBound) {
      resizeBound = true;
      window.addEventListener('resize', () => {
        if (store.state.bottomPanel === 'terminal' && fitAddon && terminalInstance) {
          fitAddon.fit();
          if (terminalSocket?.readyState === WebSocket.OPEN) {
            terminalSocket.send(
              JSON.stringify({
                type: 'resize',
                cols: terminalInstance.cols,
                rows: terminalInstance.rows,
              }),
            );
          }
        }
      });
    }

    connectWs();
  }

  setTimeout(() => {
    fitAddon?.fit();
    if (shouldFocus) {
      terminalInstance?.focus();
    }
  }, 40);
}

export function renderLeftToolWindow(container: HTMLElement, h: ToolWindowHandlers) {
  const kind = store.state.leftPanel;
  const prevKind = container.dataset.leftKind;
  const prevScroll = prevKind === kind ? container.querySelector<HTMLElement>('.panel-body')?.scrollTop ?? 0 : 0;
  container.dataset.leftKind = kind || '';
  if (kind === 'structure') {
    renderStructurePanel(container, h);
  } else if (kind === 'spring') {
    renderSpringPanel(container, h);
  } else if (kind === 'maven') {
    renderMavenPanel(container, h);
  }
  const body = container.querySelector<HTMLElement>('.panel-body');
  if (body && prevScroll > 0) {
    body.scrollTop = prevScroll;
  }
}

function renderStructurePanel(container: HTMLElement, h: ToolWindowHandlers) {
  const tab = store.activeTab();
  const syms = tab?.symbols || [];
  container.innerHTML = `
    <div class="panel-header">
      <div class="panel-title">Structure <span class="tab-count">${syms.length}</span></div>
    </div>
    <div class="panel-body">
      ${
        !tab
          ? '<div style="padding:12px;color:var(--text-muted);">Open a file to view its AST structure.</div>'
          : syms.length === 0
            ? '<div style="padding:12px;color:var(--text-muted);">No symbols found in this file.</div>'
            : syms
                .map(
                  (s, i) => `
              <div class="list-item" data-sym-idx="${i}">
                <span class="file-badge ${symBadgeClass(s.kind)}">${symBadgeLetter(s.kind)}</span>
                <div class="list-item-col">
                  <span class="list-item-title">${escapeHtml(s.name)}</span>
                  <span class="list-item-sub mono">${escapeHtml(s.signature)}</span>
                </div>
                <span style="color:var(--text-muted);font-size:11px;">:${s.line}</span>
              </div>
            `,
                )
                .join('')
      }
    </div>
  `;

  container.querySelectorAll<HTMLElement>('[data-sym-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      const s = syms[Number(el.dataset.symIdx)];
      if (s) h.onJumpTo(s.path, s.line, s.col);
    });
  });
}

function renderSpringPanel(container: HTMLElement, h: ToolWindowHandlers) {
  const { endpoints, beans, project } = store.state;
  const port = project?.detected_port || 8085;

  container.innerHTML = `
    <div class="panel-header">
      <div class="panel-title">Spring Endpoints & Beans</div>
      <div class="panel-actions">
        <span class="pill-ok">Built-in</span>
      </div>
    </div>
    <div class="panel-body">
      <div class="section-label">
        <span>REST Endpoints (${endpoints.length})</span>
        <span class="mono">:${port}</span>
      </div>
      ${
        endpoints.length === 0
          ? '<div style="padding:8px 12px;color:var(--text-muted);font-size:12px;">No @RestController endpoints discovered yet.</div>'
          : endpoints
              .map(
                (ep, i) => `
            <div class="list-item" data-ep-jump="${i}">
              <span class="http-badge http-${escapeHtml(ep.http_method)}">${escapeHtml(ep.http_method)}</span>
              <div class="list-item-col">
                <span class="list-item-title mono">${escapeHtml(ep.url_path)}</span>
                <span class="list-item-sub">${escapeHtml(ep.handler_class)}.${escapeHtml(ep.handler_method)}()</span>
              </div>
              <button class="mini-pill-btn" data-ep-try="${i}" title="Open in Built-in HTTP Client">Try</button>
            </div>
          `,
              )
              .join('')
      }
      <div class="section-label" style="margin-top:8px;">
        <span>Spring Beans (${beans.length})</span>
      </div>
      ${beans
        .map(
          (b, i) => `
          <div class="list-item" data-bean-idx="${i}">
            <span class="file-badge fb-db">B</span>
            <div class="list-item-col">
              <span class="list-item-title">${escapeHtml(b.class_name)}</span>
              <span class="list-item-sub">@${escapeHtml(b.stereotype)} · ${escapeHtml(b.name)}</span>
            </div>
          </div>
        `,
        )
        .join('')}
    </div>
  `;

  container.querySelectorAll<HTMLElement>('[data-ep-try]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ep = endpoints[Number(btn.dataset.epTry)];
      if (ep) h.onTryEndpoint(ep);
    });
  });
  container.querySelectorAll<HTMLElement>('[data-ep-jump]').forEach((el) => {
    el.addEventListener('click', () => {
      const ep = endpoints[Number(el.dataset.epJump)];
      if (ep) h.onJumpTo(ep.file_path, ep.line, 1);
    });
  });
  container.querySelectorAll<HTMLElement>('[data-bean-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      const b = beans[Number(el.dataset.beanIdx)];
      if (b) h.onJumpTo(b.file_path, b.line, 1);
    });
  });
}

function renderMavenPanel(container: HTMLElement, h: ToolWindowHandlers) {
  const project = store.state.project;
  const deps = project?.dependencies || [];
  const runs = project?.run_configs || [];

  container.innerHTML = `
    <div class="panel-header">
      <div class="panel-title">${escapeHtml(project?.build_tool || 'Build')} & Dependencies</div>
      <div class="panel-actions">
        <button class="icon-btn" id="btn-maven-reload" title="Reload Project">↻</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="engine-card">
        <div class="engine-card-row">
          <span style="font-weight:600;">Project Stack</span>
          <span class="pill-ok">${escapeHtml(project?.project_types.join(' · ') || 'Workspace')}</span>
        </div>
        <div style="font-size:11.5px;color:var(--text-secondary);">
          Java: <span class="mono">${escapeHtml(project?.java_version || 'Auto JDK')}</span>
          ${project?.spring_boot_version ? ` · Spring Boot: <span class="mono">${escapeHtml(project.spring_boot_version)}</span>` : ''}
        </div>
      </div>

      <div class="section-label"><span>Quick Run & Lifecycle (${runs.length})</span></div>
      ${runs
        .map(
          (rc, i) => `
          <div class="list-item" data-run-idx="${i}">
            <span style="color:var(--accent-green-bright);font-size:11px;">▶</span>
            <div class="list-item-col">
              <span class="list-item-title">${escapeHtml(rc.name)}</span>
              <span class="list-item-sub">${escapeHtml(rc.description)}</span>
            </div>
          </div>
        `,
        )
        .join('')}

      <div class="section-label" style="margin-top:8px;"><span>Dependencies (${deps.length})</span></div>
      ${
        deps.length === 0
          ? '<div style="padding:8px 12px;color:var(--text-muted);font-size:12px;">No external dependencies declared.</div>'
          : deps
              .map(
                (d) => `
            <div class="list-item">
              <span class="file-badge fb-xml">L</span>
              <div class="list-item-col">
                <span class="list-item-title mono">${escapeHtml(d.artifact_id)}</span>
                <span class="list-item-sub">${escapeHtml(d.group_id)}:${escapeHtml(d.version)} (${escapeHtml(d.scope)})</span>
              </div>
            </div>
          `,
              )
              .join('')
      }
    </div>
  `;

  container.querySelector('#btn-maven-reload')?.addEventListener('click', h.onReindex);
  container.querySelectorAll<HTMLElement>('[data-run-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      const rc = runs[Number(el.dataset.runIdx)];
      if (rc) h.onRunConfig(rc);
    });
  });
}

export function renderRightToolWindow(container: HTMLElement, h: ToolWindowHandlers) {
  const kind = store.state.rightPanel;
  const prevKind = container.dataset.rightKind;
  // Never wipe an input/textarea while the user is actively typing inside HTTP Client or SQL Console
  if (
    prevKind === kind &&
    (kind === 'http' || kind === 'database') &&
    document.activeElement instanceof HTMLElement &&
    container.contains(document.activeElement) &&
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
  ) {
    return;
  }
  const prevScroll = prevKind === kind ? container.querySelector<HTMLElement>('.panel-body')?.scrollTop ?? 0 : 0;
  container.dataset.rightKind = kind || '';
  if (kind === 'http') {
    renderHttpClientPanel(container, h);
  } else if (kind === 'database') {
    renderDatabasePanel(container, h);
  } else if (kind === 'engine') {
    renderZeroPluginEnginePanel(container, h);
  }
  const body = container.querySelector<HTMLElement>('.panel-body');
  if (body && prevScroll > 0) {
    body.scrollTop = prevScroll;
  }
}

function renderHttpClientPanel(container: HTMLElement, h: ToolWindowHandlers) {
  const { httpMethod, httpUrl, httpHeaders, httpBody, httpResponse, httpLoading } = store.state;
  container.innerHTML = `
    <div class="panel-header">
      <div class="panel-title">HTTP Client <span class="pill-ok">Built-in</span></div>
    </div>
    <div class="panel-body" style="padding:10px;display:flex;flex-direction:column;gap:8px;">
      <div style="display:flex;gap:5px;">
        <select class="qi-select" id="http-method" style="width:84px;font-weight:600;">
          ${['GET', 'POST', 'PUT', 'DELETE', 'PATCH']
            .map((m) => `<option value="${m}" ${m === httpMethod ? 'selected' : ''}>${m}</option>`)
            .join('')}
        </select>
        <input class="qi-input mono" id="http-url" style="flex:1;min-width:0;" value="${escapeAttr(httpUrl)}" placeholder="http://127.0.0.1:8085/api/products" />
      </div>
      <div style="display:flex;gap:6px;">
        <button class="qi-btn primary" id="btn-http-send" style="flex:1;">${httpLoading ? 'Sending...' : 'Send Request'}</button>
        <button class="qi-btn" id="btn-http-health" title="Quick Health Check">/health</button>
      </div>
      <label style="font-size:11px;color:var(--text-secondary);">Headers (Key: Value)</label>
      <textarea class="qi-textarea" id="http-headers" rows="2">${escapeHtml(httpHeaders)}</textarea>
      ${
        httpMethod !== 'GET' && httpMethod !== 'DELETE'
          ? `
        <label style="font-size:11px;color:var(--text-secondary);">Request Body (JSON)</label>
        <textarea class="qi-textarea" id="http-body" rows="5">${escapeHtml(httpBody)}</textarea>
      `
          : ''
      }
      <div class="section-label" style="padding:4px 0 0;">
        <span>Response</span>
        ${
          httpResponse
            ? `<span class="${httpResponse.status < 400 ? 'pill-ok' : 'tab-count error'} mono">${httpResponse.status} ${escapeHtml(httpResponse.status_text)} · ${httpResponse.duration_ms}ms · ${httpResponse.size_bytes}B</span>`
            : ''
        }
      </div>
      <pre class="mono" style="margin:0;flex:1;min-height:140px;overflow:auto;padding:8px;border-radius:6px;background:var(--bg-canvas);border:1px solid var(--border-subtle);font-size:11.5px;user-select:text;white-space:pre-wrap;">${
        httpResponse
          ? escapeHtml(httpResponse.body)
          : '// Click Send Request (or click "Try" on any Spring Endpoint).\n// Tip: Start QuickShopApplication first with Shift+F10!'
      }</pre>
    </div>
  `;

  container.querySelector('#http-method')?.addEventListener('change', (e) => {
    store.state.httpMethod = (e.target as HTMLSelectElement).value;
    renderHttpClientPanel(container, h);
  });
  container.querySelector('#http-url')?.addEventListener('input', (e) => {
    store.state.httpUrl = (e.target as HTMLInputElement).value;
  });
  container.querySelector('#http-headers')?.addEventListener('input', (e) => {
    store.state.httpHeaders = (e.target as HTMLTextAreaElement).value;
  });
  container.querySelector('#http-body')?.addEventListener('input', (e) => {
    store.state.httpBody = (e.target as HTMLTextAreaElement).value;
  });
  container.querySelector('#btn-http-send')?.addEventListener('click', h.onSendHttp);
  container.querySelector('#btn-http-health')?.addEventListener('click', () => {
    const port = store.state.project?.detected_port || 8085;
    store.state.httpMethod = 'GET';
    store.state.httpUrl = `http://127.0.0.1:${port}/api/products/health`;
    h.onSendHttp();
  });
}

function renderDatabasePanel(container: HTMLElement, h: ToolWindowHandlers) {
  const { databases, selectedDb, dbTables, dbSql, dbResult, dbError } = store.state;
  container.innerHTML = `
    <div class="panel-header">
      <div class="panel-title">Database (SQLite) <span class="pill-ok">Built-in</span></div>
    </div>
    <div class="panel-body" style="padding:10px;display:flex;flex-direction:column;gap:8px;">
      <select class="qi-select mono" id="db-select">
        ${
          databases.length
            ? databases
                .map(
                  (db) =>
                    `<option value="${escapeAttr(db)}" ${db === selectedDb ? 'selected' : ''}>${escapeHtml(db)}</option>`,
                )
                .join('')
            : '<option value="">No .db / .sqlite files found</option>'
        }
      </select>

      <div class="section-label" style="padding:2px 0;"><span>Tables (${dbTables.length})</span></div>
      <div style="max-height:145px;overflow:auto;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-surface-alt);">
        ${
          dbTables.length === 0
            ? '<div style="padding:8px;color:var(--text-muted);font-size:12px;">Select a SQLite database to inspect tables.</div>'
            : dbTables
                .map(
                  (tb) => `
              <div class="list-item" data-db-table="${escapeAttr(tb.name)}" style="padding:5px 8px;">
                <span class="file-badge fb-db">T</span>
                <div class="list-item-col">
                  <span class="list-item-title mono">${escapeHtml(tb.name)}</span>
                  <span class="list-item-sub">${tb.columns.map((c) => c.name).join(', ')}</span>
                </div>
                <span class="pill-muted">${tb.row_count}</span>
              </div>
            `,
                )
                .join('')
        }
      </div>

      <label style="font-size:11px;color:var(--text-secondary);">SQL Console</label>
      <textarea class="qi-textarea" id="db-sql-input" rows="3">${escapeHtml(dbSql)}</textarea>
      <button class="qi-btn primary" id="btn-db-run">Execute SQL (Ctrl+Enter)</button>

      ${dbError ? `<div style="color:var(--accent-red);font-size:12px;">${escapeHtml(dbError)}</div>` : ''}
      ${
        dbResult
          ? `
        <div class="section-label" style="padding:2px 0;">
          <span>Result (${dbResult.rows_affected} rows · ${dbResult.duration_ms}ms)</span>
        </div>
        <div style="flex:1;min-height:130px;overflow:auto;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-canvas);">
          <table class="sql-table">
            <thead><tr>${dbResult.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>
            <tbody>
              ${dbResult.rows
                .map(
                  (row) =>
                    `<tr>${row.map((v) => `<td>${escapeHtml(v === null ? 'NULL' : String(v))}</td>`).join('')}</tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `
          : ''
      }
    </div>
  `;

  container.querySelector('#db-select')?.addEventListener('change', (e) => {
    h.onSelectDb((e.target as HTMLSelectElement).value);
  });
  container.querySelectorAll<HTMLElement>('[data-db-table]').forEach((el) => {
    el.addEventListener('click', () => {
      const table = el.dataset.dbTable || '';
      const sql = `SELECT * FROM "${table}" LIMIT 50;`;
      store.state.dbSql = sql;
      h.onRunSql(sql);
    });
  });
  const sqlEl = container.querySelector<HTMLTextAreaElement>('#db-sql-input');
  sqlEl?.addEventListener('input', () => {
    store.state.dbSql = sqlEl.value;
  });
  sqlEl?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      h.onRunSql(sqlEl.value);
    }
  });
  container.querySelector('#btn-db-run')?.addEventListener('click', () => {
    h.onRunSql(store.state.dbSql);
  });
}

function renderZeroPluginEnginePanel(container: HTMLElement, h: ToolWindowHandlers) {
  const { project, metrics } = store.state;
  const lsps = project?.lsp_statuses || [];
  const tools = project?.toolchains || [];
  const rss = metrics?.rss_mb ?? 0;

  container.innerHTML = `
    <div class="panel-header">
      <div class="panel-title">Zero-Plugin Engine</div>
      <div class="panel-actions">
        <button class="icon-btn" id="btn-engine-reindex" title="Re-index Workspace">↻</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="engine-card">
        <div class="engine-card-row">
          <span style="font-weight:700;color:var(--text-bright);">零插件开箱即用引擎</span>
          <span class="pill-ok">0 Plugins Required</span>
        </div>
        <div style="font-size:11.5px;color:var(--text-secondary);">
          无需翻找插件市场或手动装包。Tree-sitter 语法解析、Java/Spring 自动导包、端点扫描、编译运行、Git、终端、HTTP、SQLite 全部原生内置于 Rust 核心。
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px;">
          <div style="padding:6px 8px;border-radius:5px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div style="font-size:10px;color:var(--text-muted);">Rust 核心内存 (RSS)</div>
            <div class="mono" style="font-size:14px;font-weight:700;color:var(--accent-green-bright);">${rss.toFixed(1)} MB</div>
            <div style="font-size:10px;color:var(--text-muted);">对比 IDEA ~2000 MB</div>
          </div>
          <div style="padding:6px 8px;border-radius:5px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div style="font-size:10px;color:var(--text-muted);">全量索引耗时</div>
            <div class="mono" style="font-size:14px;font-weight:700;color:var(--accent-blue);">${metrics?.index_duration_ms ?? 0} ms</div>
            <div style="font-size:10px;color:var(--text-muted);">${metrics?.indexed_files ?? 0} 文件 · ${metrics?.indexed_symbols ?? 0} 符号</div>
          </div>
        </div>
      </div>

      <div class="section-label"><span>Built-in Language Engines</span></div>
      ${lsps
        .map(
          (l) => `
          <div class="engine-card">
            <div class="engine-card-row">
              <span style="font-weight:600;font-size:12px;">${escapeHtml(l.language)}</span>
              <span class="pill-ok">${l.external_detected ? 'Hybrid' : 'Built-in'}</span>
            </div>
            <div style="font-size:11px;color:var(--text-secondary);">${escapeHtml(l.builtin_engine)}</div>
          </div>
        `,
        )
        .join('')}

      <div class="section-label"><span>Auto-Detected Toolchains</span></div>
      ${tools
        .map(
          (t) => `
          <div class="list-item" style="cursor:default;padding:4px 10px;">
            <span style="color:${t.available ? 'var(--accent-green-bright)' : 'var(--text-muted)'};">●</span>
            <div class="list-item-col">
              <span class="list-item-title">${escapeHtml(t.name)}</span>
              <span class="list-item-sub mono">${escapeHtml(t.version || 'Not installed on host')}</span>
            </div>
          </div>
        `,
        )
        .join('')}
    </div>
  `;

  container.querySelector('#btn-engine-reindex')?.addEventListener('click', h.onReindex);
}

function formatRunLineHtml(ev: { stream: string; text: string; stack_link: { path: string; line: number } | null }, idx: number): string {
  let cls: string = ev.stream;
  if (ev.text.includes('[PASS]') || ev.text.includes('[QuickRebel] ⚡')) cls = 'pass';
  if (ev.text.includes('[FAIL]')) cls = 'fail';
  const linkHtml = ev.stack_link
    ? ` <span class="stack-link" data-run-link="${idx}">(${escapeHtml(ev.stack_link.path)}:${ev.stack_link.line})</span>`
    : '';
  return `<div class="console-line ${cls}">${escapeHtml(ev.text)}${linkHtml}</div>`;
}

/** Fast incremental Run console updater: never wipes tabs, tree, or inputs while logs stream! */
export function renderRunLogsOnly(container: HTMLElement, h: ToolWindowHandlers) {
  if (store.state.bottomPanel !== 'run') return;
  const sc = container.querySelector<HTMLElement>('#run-console-scroll');
  if (!sc) {
    renderBottomToolWindow(container, h, false);
    return;
  }
  const runLogs = store.state.runLogs;
  const wasAtBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 36;
  const renderedCount = Number(sc.dataset.renderedCount || '0');

  if (runLogs.length === 0) {
    sc.dataset.renderedCount = '0';
    sc.innerHTML =
      '<div style="color:var(--text-muted);">Ready. Press Shift+F10 or click any green ▶ icon in the gutter to compile & run Java classes with Built-in QuickRebel HotSwap automatically attached.</div>';
    return;
  }

  if (renderedCount > 0 && runLogs.length >= renderedCount) {
    const frag = document.createDocumentFragment();
    const tmp = document.createElement('div');
    for (let i = renderedCount; i < runLogs.length; i++) {
      tmp.innerHTML = formatRunLineHtml(runLogs[i], i);
      const node = tmp.firstElementChild;
      if (node) frag.appendChild(node);
    }
    sc.appendChild(frag);
    sc.dataset.renderedCount = String(runLogs.length);
  } else {
    sc.innerHTML = runLogs.map((ev, i) => formatRunLineHtml(ev, i)).join('');
    sc.dataset.renderedCount = String(runLogs.length);
  }

  if (wasAtBottom) {
    sc.scrollTop = sc.scrollHeight;
  }
}

export function renderBottomToolWindow(container: HTMLElement, h: ToolWindowHandlers, focusTerminal = false) {
  const { bottomPanel, runLogs, runRunning, rebel, allDiagnostics, todos, usagesList, usagesSymbol, git } =
    store.state;
  const errCount = allDiagnostics.filter((d) => d.severity === 'error').length;
  const warnCount = allDiagnostics.length - errCount;
  const gitCount = git?.changes.length || 0;
  const rebelCount = (rebel?.hotswap_count || 0) + (rebel?.fast_restart_count || 0);

  // Preserve scroll positions of existing scrollable panes inside bottom panel
  const prevScrolls = new Map<string, number>();
  container.querySelectorAll<HTMLElement>('[data-keep-scroll]').forEach((el) => {
    const k = el.dataset.keepScroll;
    if (k) prevScrolls.set(k, el.scrollTop);
  });
  const prevRunScroll = container.querySelector<HTMLElement>('#run-console-scroll');
  const prevRunAtBottom = prevRunScroll
    ? prevRunScroll.scrollHeight - prevRunScroll.scrollTop - prevRunScroll.clientHeight < 36
    : true;
  const prevRunTop = prevRunScroll ? prevRunScroll.scrollTop : 0;

  // Keep existing mounted terminal node detached cleanly before rebuilding chrome header
  const preserveTerminal = bottomPanel === 'terminal' && terminalHostEl && terminalHostEl.parentElement;
  if (preserveTerminal && terminalHostEl) {
    terminalHostEl.remove();
  }

  const tabsHtml = `
    <div class="bottom-tabs">
      <div class="bottom-tab-list">
        <button class="bottom-tab ${bottomPanel === 'run' ? 'active' : ''}" data-btab="run">
          Run ${runRunning ? '<span style="color:var(--accent-green-bright);">●</span>' : ''}
        </button>
        <button class="bottom-tab ${bottomPanel === 'rebel' ? 'active' : ''}" data-btab="rebel">
          ⚡ QuickRebel
          ${rebel?.agent_attached ? '<span style="color:var(--accent-amber);">●</span>' : ''}
          ${rebelCount ? `<span class="tab-count">${rebelCount}</span>` : ''}
        </button>
        <button class="bottom-tab ${bottomPanel === 'terminal' ? 'active' : ''}" data-btab="terminal">
          Terminal
        </button>
        <button class="bottom-tab ${bottomPanel === 'problems' ? 'active' : ''}" data-btab="problems">
          Problems
          ${allDiagnostics.length ? `<span class="tab-count ${errCount ? 'error' : ''}">${allDiagnostics.length}</span>` : ''}
        </button>
        <button class="bottom-tab ${bottomPanel === 'git' ? 'active' : ''}" data-btab="git">
          Git ${gitCount ? `<span class="tab-count">${gitCount}</span>` : ''}
        </button>
        <button class="bottom-tab ${bottomPanel === 'usages' ? 'active' : ''}" data-btab="usages">
          Find Usages ${usagesList.length ? `<span class="tab-count">${usagesList.length}</span>` : ''}
        </button>
        <button class="bottom-tab ${bottomPanel === 'todos' ? 'active' : ''}" data-btab="todos">
          TODO ${todos.length ? `<span class="tab-count">${todos.length}</span>` : ''}
        </button>
      </div>
      <div class="panel-actions">
        ${
          bottomPanel === 'run'
            ? `${runRunning ? '<button class="mini-pill-btn amber" id="btn-bottom-hotswap" title="QuickRebel HotSwap (Ctrl+F10)">⚡ HotSwap</button><button class="mini-pill-btn" id="btn-bottom-stop" style="color:var(--accent-red);">Stop</button>' : ''}
               <button class="mini-pill-btn" id="btn-bottom-clear">Clear</button>`
            : ''
        }
        ${
          bottomPanel === 'rebel'
            ? `<button class="mini-pill-btn amber" id="btn-rebel-now">⚡ HotSwap Now (Ctrl+F10)</button>
               <button class="mini-pill-btn" id="btn-rebel-clear">Clear</button>`
            : ''
        }
        ${bottomPanel === 'git' ? '<button class="mini-pill-btn" id="btn-git-refresh">Refresh</button>' : ''}
        <button class="icon-btn" id="btn-bottom-close" title="Hide Bottom Tool Window">✕</button>
      </div>
    </div>
  `;

  container.innerHTML = `${tabsHtml}<div class="bottom-content" id="bottom-content-host"></div>`;

  container.querySelectorAll<HTMLElement>('[data-btab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.btab as typeof store.state.bottomPanel;
      store.state.bottomPanel = target;
      renderBottomToolWindow(container, h, target === 'terminal');
      store.emit('rails');
    });
  });
  container.querySelector('#btn-bottom-close')?.addEventListener('click', () => {
    store.state.bottomPanel = null;
    store.emit('bottom', 'rails');
  });
  container.querySelector('#btn-bottom-stop')?.addEventListener('click', h.onStopRun);
  container.querySelector('#btn-bottom-clear')?.addEventListener('click', h.onClearRunLogs);
  container.querySelector('#btn-bottom-hotswap')?.addEventListener('click', h.onHotReload);
  container.querySelector('#btn-rebel-now')?.addEventListener('click', h.onHotReload);
  container.querySelector('#btn-rebel-clear')?.addEventListener('click', h.onClearRebelHistory);
  container.querySelector('#btn-git-refresh')?.addEventListener('click', h.onRefreshGit);

  const host = container.querySelector<HTMLElement>('#bottom-content-host');
  if (!host) return;

  if (bottomPanel === 'terminal') {
    mountOrFocusTerminal(host, focusTerminal);
  } else if (bottomPanel === 'rebel') {
    renderRebelPanel(host, h);
  } else if (bottomPanel === 'run') {
    const html =
      runLogs.length === 0
        ? '<div style="color:var(--text-muted);">Ready. Press Shift+F10 or click any green ▶ icon in the gutter to compile & run Java classes with Built-in QuickRebel HotSwap automatically attached.</div>'
        : runLogs.map((ev, i) => formatRunLineHtml(ev, i)).join('');
    host.innerHTML = `<div class="run-console" id="run-console-scroll" data-rendered-count="${runLogs.length}">${html}</div>`;
    const sc = host.querySelector<HTMLElement>('#run-console-scroll');
    if (sc) {
      sc.addEventListener('click', (e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>('[data-run-link]');
        if (!link) return;
        const ev = store.state.runLogs[Number(link.dataset.runLink)];
        if (ev?.stack_link) h.onJumpTo(ev.stack_link.path, ev.stack_link.line, 1);
      });
      sc.scrollTop = prevRunAtBottom ? sc.scrollHeight : prevRunTop;
    }
  } else if (bottomPanel === 'problems') {
    host.innerHTML = `
      <div style="overflow:auto;flex:1;" data-keep-scroll="problems">
        <div class="section-label">
          <span>Workspace Inspections (${errCount} errors, ${warnCount} warnings)</span>
        </div>
        ${
          allDiagnostics.length === 0
            ? '<div style="padding:12px;color:var(--accent-green-bright);">✓ Zero problems found across the entire workspace.</div>'
            : allDiagnostics
                .map(
                  (d, i) => `
              <div class="list-item" data-diag-idx="${i}">
                <span style="color:${d.severity === 'error' ? 'var(--accent-red)' : 'var(--accent-amber)'};font-weight:700;">
                  ${d.severity === 'error' ? '✕' : '▲'}
                </span>
                <div class="list-item-col">
                  <span class="list-item-title">${escapeHtml(d.message)}</span>
                  <span class="list-item-sub mono">${escapeHtml(d.path)}:${d.line}:${d.col} · ${escapeHtml(d.source)}</span>
                </div>
                ${
                  d.quick_fixes.length
                    ? `<button class="mini-pill-btn amber" data-diag-fix="${i}">${escapeHtml(d.quick_fixes[0].title)}</button>`
                    : ''
                }
              </div>
            `,
                )
                .join('')
        }
      </div>
    `;
    host.querySelectorAll<HTMLElement>('[data-diag-fix]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const d = allDiagnostics[Number(btn.dataset.diagFix)];
        if (d?.quick_fixes[0]) h.onApplyQuickFix(d.path, d.quick_fixes[0]);
      });
    });
    host.querySelectorAll<HTMLElement>('[data-diag-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const d = allDiagnostics[Number(el.dataset.diagIdx)];
        if (d) h.onJumpTo(d.path, d.line, d.col);
      });
    });
  } else if (bottomPanel === 'git') {
    renderGitPanel(host, h);
  } else if (bottomPanel === 'usages') {
    host.innerHTML = `
      <div style="overflow:auto;flex:1;" data-keep-scroll="usages">
        <div class="section-label"><span>Usages of "${escapeHtml(usagesSymbol || '...')}" (${usagesList.length})</span></div>
        ${
          usagesList.length === 0
            ? '<div style="padding:12px;color:var(--text-muted);">Place cursor on a symbol and press Alt+F7 to find all usages across workspace.</div>'
            : usagesList
                .map(
                  (u, i) => `
              <div class="list-item" data-usage-idx="${i}">
                <span class="file-badge fb-java">U</span>
                <div class="list-item-col">
                  <span class="list-item-title mono">${escapeHtml(u.preview)}</span>
                  <span class="list-item-sub mono">${escapeHtml(u.path)}:${u.line}:${u.col}${u.container ? ` (${escapeHtml(u.container)})` : ''}</span>
                </div>
              </div>
            `,
                )
                .join('')
        }
      </div>
    `;
    host.querySelectorAll<HTMLElement>('[data-usage-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const u = usagesList[Number(el.dataset.usageIdx)];
        if (u) h.onJumpTo(u.path, u.line, u.col);
      });
    });
  } else if (bottomPanel === 'todos') {
    host.innerHTML = `
      <div style="overflow:auto;flex:1;" data-keep-scroll="todos">
        <div class="section-label"><span>TODO / FIXME Items (${todos.length})</span></div>
        ${
          todos.length === 0
            ? '<div style="padding:12px;color:var(--text-muted);">No TODO or FIXME annotations found.</div>'
            : todos
                .map(
                  (td, i) => `
              <div class="list-item" data-todo-idx="${i}">
                <span class="pill-muted mono" style="color:var(--accent-amber);">${escapeHtml(td.tag)}</span>
                <div class="list-item-col">
                  <span class="list-item-title">${escapeHtml(td.text || '(no description)')}</span>
                  <span class="list-item-sub mono">${escapeHtml(td.path)}:${td.line}</span>
                </div>
              </div>
            `,
                )
                .join('')
        }
      </div>
    `;
    host.querySelectorAll<HTMLElement>('[data-todo-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const td = todos[Number(el.dataset.todoIdx)];
        if (td) h.onJumpTo(td.path, td.line, 1);
      });
    });
  }

  // Restore scroll positions of bottom panes
  container.querySelectorAll<HTMLElement>('[data-keep-scroll]').forEach((el) => {
    const k = el.dataset.keepScroll;
    if (k && prevScrolls.has(k)) {
      el.scrollTop = prevScrolls.get(k)!;
    }
  });
}

function renderGitPanel(host: HTMLElement, h: ToolWindowHandlers) {
  const { git, gitDiffText, gitCommitMsg } = store.state;
  if (!git?.is_repo) {
    host.innerHTML = '<div style="padding:14px;color:var(--text-muted);">Current workspace is not a Git repository.</div>';
    return;
  }

  const diffLines = (gitDiffText || '// Select a changed file to inspect its unified diff.').split('\n');
  const diffHtml = diffLines
    .map((line) => {
      let cls = '';
      if (line.startsWith('+') && !line.startsWith('+++')) cls = 'diff-add';
      else if (line.startsWith('-') && !line.startsWith('---')) cls = 'diff-del';
      else if (line.startsWith('@@')) cls = 'diff-hunk';
      return `<div class="diff-line ${cls}">${escapeHtml(line)}</div>`;
    })
    .join('');

  host.innerHTML = `
    <div class="split-pane">
      <div class="split-left" data-keep-scroll="git-left">
        <div style="padding:8px;border-bottom:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;gap:5px;align-items:center;">
            <select class="qi-select" id="git-branch-sel" style="flex:1;padding:3px 6px;font-size:11.5px;">
              ${git.branches.map((b) => `<option value="${escapeAttr(b)}" ${b === git.branch ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}
            </select>
            <button class="mini-pill-btn" id="btn-git-stage-all">Stage All</button>
          </div>
          <div style="display:flex;gap:5px;">
            <input class="qi-input" id="git-commit-msg" style="flex:1;padding:4px 7px;font-size:12px;" placeholder="Commit message..." value="${escapeAttr(gitCommitMsg)}" />
            <button class="qi-btn primary" id="btn-git-commit" style="height:26px;padding:0 10px;">Commit</button>
          </div>
        </div>
        <div class="section-label"><span>Changes (${git.changes.length})</span></div>
        ${
          git.changes.length === 0
            ? '<div style="padding:8px 10px;color:var(--text-muted);font-size:12px;">Working tree clean.</div>'
            : git.changes
                .map(
                  (c, i) => `
              <div class="list-item" data-git-change="${i}" style="padding:4px 10px;">
                <span class="git-dot git-${c.status === '?' ? 'Q' : c.status}" style="margin-left:0;">${escapeHtml(c.status)}</span>
                <span class="list-item-title mono" style="font-size:11.5px;">${escapeHtml(c.path)}</span>
                <button class="mini-pill-btn" data-git-toggle="${i}">${c.staged ? 'Unstage' : 'Stage'}</button>
              </div>
            `,
                )
                .join('')
        }
        <div class="section-label" style="margin-top:6px;"><span>Recent Commits</span></div>
        ${git.recent_commits
          .slice(0, 10)
          .map(
            (cm) => `
            <div class="list-item" style="cursor:default;padding:4px 10px;">
              <span class="mono" style="color:var(--accent-blue);font-size:11px;">${escapeHtml(cm.short_hash)}</span>
              <div class="list-item-col">
                <span class="list-item-title" style="font-size:11.5px;">${escapeHtml(cm.message)}</span>
                <span class="list-item-sub">${escapeHtml(cm.author)} · ${escapeHtml(cm.relative_date)}</span>
              </div>
            </div>
          `,
          )
          .join('')}
      </div>
      <div class="split-right" data-keep-scroll="git-right">${diffHtml}</div>
    </div>
  `;

  host.querySelector('#git-commit-msg')?.addEventListener('input', (e) => {
    store.state.gitCommitMsg = (e.target as HTMLInputElement).value;
  });

  host.querySelector('#git-branch-sel')?.addEventListener('change', async (e) => {
    const branch = (e.target as HTMLSelectElement).value;
    try {
      await api.gitCheckout(branch);
      showToast(`Switched to branch ${branch}`, 'success');
      h.onRefreshGit();
    } catch (err) {
      showToast(String(err), 'error');
    }
  });

  host.querySelector('#btn-git-stage-all')?.addEventListener('click', async () => {
    try {
      await api.gitStage([]);
      h.onRefreshGit();
    } catch (err) {
      showToast(String(err), 'error');
    }
  });

  host.querySelector('#btn-git-commit')?.addEventListener('click', async () => {
    const msg = store.state.gitCommitMsg || (host.querySelector('#git-commit-msg') as HTMLInputElement)?.value || '';
    if (!msg.trim()) {
      showToast('Please enter a commit message', 'error');
      return;
    }
    try {
      await api.gitCommit(msg);
      store.state.gitCommitMsg = '';
      showToast('Committed changes', 'success');
      h.onRefreshGit();
    } catch (err) {
      showToast(String(err), 'error');
    }
  });

  host.querySelectorAll<HTMLElement>('[data-git-toggle]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ch = git.changes[Number(btn.dataset.gitToggle)];
      if (!ch) return;
      try {
        if (ch.staged) await api.gitUnstage([ch.path]);
        else await api.gitStage([ch.path]);
        h.onRefreshGit();
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  });

  host.querySelectorAll<HTMLElement>('[data-git-change]').forEach((el) => {
    el.addEventListener('click', async () => {
      const ch = git.changes[Number(el.dataset.gitChange)];
      if (!ch) return;
      store.state.gitSelectedFile = ch.path;
      try {
        const res = await api.gitDiff(ch.path, ch.staged);
        store.state.gitDiffText = res.diff || '(Untracked or empty diff)';
        store.emit('bottom');
      } catch (err) {
        showToast(String(err), 'error');
      }
    });
  });
}

function renderRebelPanel(host: HTMLElement, h: ToolWindowHandlers) {
  const rebel = store.state.rebel;
  const cfg = rebel?.config || {
    enabled: true,
    auto_reload_on_save: true,
    auto_restart_on_structural: true,
  };
  const attached = !!rebel?.agent_attached;
  const history = rebel?.history || [];

  host.innerHTML = `
    <div class="split-pane">
      <div class="split-left" style="width:310px;padding:8px 10px;gap:8px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span style="font-weight:700;color:var(--text-bright);">⚡ QuickRebel (Built-in JRebel)</span>
          <span class="${attached ? 'pill-ok' : 'pill-muted'}">${attached ? 'Agent Attached' : 'Standby'}</span>
        </div>
        <div style="font-size:11.5px;color:var(--text-secondary);">
          ${
            attached
              ? `JVM PID <span class="mono" style="color:var(--text-bright);">${rebel?.jvm_pid}</span> · Port <span class="mono" style="color:var(--text-bright);">${rebel?.agent_port}</span> · <span style="color:var(--accent-green-bright);">Can-Redefine-Classes=true</span>`
              : '启动任意 Java / Spring 应用（Shift+F10）后自动注入内置 -javaagent，无需任何 JRebel 插件或 License。'
          }
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <div style="padding:6px 8px;border-radius:6px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div style="font-size:10px;color:var(--text-muted);">零重启热替换 (HotSwap)</div>
            <div class="mono" style="font-size:15px;font-weight:700;color:var(--accent-green-bright);">${rebel?.hotswap_count ?? 0}</div>
          </div>
          <div style="padding:6px 8px;border-radius:6px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div style="font-size:10px;color:var(--text-muted);">已节省重启耗时</div>
            <div class="mono" style="font-size:15px;font-weight:700;color:var(--accent-amber);">${(rebel?.total_saved_secs ?? 0).toFixed(1)} s</div>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;font-size:12px;margin-top:2px;">
          <label style="display:flex;align-items:center;gap:7px;cursor:pointer;">
            <input type="checkbox" id="rebel-chk-enabled" ${cfg.enabled ? 'checked' : ''} />
            <span>启用内置 QuickRebel Agent (-javaagent)</span>
          </label>
          <label style="display:flex;align-items:center;gap:7px;cursor:pointer;">
            <input type="checkbox" id="rebel-chk-save" ${cfg.auto_reload_on_save ? 'checked' : ''} />
            <span>Ctrl+S 保存时自动秒级热替换</span>
          </label>
          <label style="display:flex;align-items:center;gap:7px;cursor:pointer;">
            <input type="checkbox" id="rebel-chk-restart" ${cfg.auto_restart_on_structural ? 'checked' : ''} />
            <span>新增方法/字段/路由时自动亚秒热重启</span>
          </label>
        </div>
      </div>

      <div class="split-right" style="padding:0;">
        <div class="section-label">
          <span>HotSwap Timeline (${history.length})</span>
          <span class="mono">${rebel?.avg_swap_ms ? `Avg ${rebel.avg_swap_ms}ms` : 'Zero-Plugin Bytecode Swap'}</span>
        </div>
        ${
          history.length === 0
            ? '<div style="padding:14px;color:var(--text-muted);font-size:12px;">暂无热更新记录。启动 QuickShopApplication 后，修改 ProductController.java 或 ProductService.java 并按 Ctrl+S，即可体验毫秒级零重启热生效！</div>'
            : history
                .map(
                  (rec, i) => `
              <div class="list-item" data-rebel-rec="${i}">
                <span class="http-badge ${
                  rec.mode === 'hotswap'
                    ? 'http-GET'
                    : rec.mode === 'fast_restart'
                      ? 'http-POST'
                      : rec.mode === 'deferred'
                        ? 'http-PUT'
                        : 'http-DELETE'
                }" style="min-width:86px;">${
                  rec.mode === 'hotswap'
                    ? 'HOTSWAP'
                    : rec.mode === 'fast_restart'
                      ? 'FAST RESTART'
                      : rec.mode === 'deferred'
                        ? 'DEFERRED'
                        : 'ERROR'
                }</span>
                <div class="list-item-col">
                  <span class="list-item-title">${escapeHtml(rec.message)}</span>
                  <span class="list-item-sub mono">${escapeHtml(rec.timestamp)} · ${escapeHtml(rec.class_name)} · javac ${rec.compile_ms}ms + swap ${rec.swap_ms}ms</span>
                </div>
              </div>
            `,
                )
                .join('')
        }
      </div>
    </div>
  `;

  const emitCfg = () => {
    const enabled = (host.querySelector('#rebel-chk-enabled') as HTMLInputElement)?.checked ?? true;
    const auto_reload_on_save = (host.querySelector('#rebel-chk-save') as HTMLInputElement)?.checked ?? true;
    const auto_restart_on_structural = (host.querySelector('#rebel-chk-restart') as HTMLInputElement)?.checked ?? true;
    h.onUpdateRebelConfig({ enabled, auto_reload_on_save, auto_restart_on_structural });
  };
  host.querySelector('#rebel-chk-enabled')?.addEventListener('change', emitCfg);
  host.querySelector('#rebel-chk-save')?.addEventListener('change', emitCfg);
  host.querySelector('#rebel-chk-restart')?.addEventListener('change', emitCfg);

  host.querySelectorAll<HTMLElement>('[data-rebel-rec]').forEach((el) => {
    el.addEventListener('click', () => {
      const rec = history[Number(el.dataset.rebelRec)];
      if (rec?.file_path && rec.file_path !== 'all main classes') {
        h.onJumpTo(rec.file_path, 1, 1);
      }
    });
  });
}

function symBadgeClass(kind: string): string {
  if (kind === 'class' || kind === 'record' || kind === 'struct') return 'fb-java';
  if (kind === 'interface' || kind === 'trait') return 'fb-yml';
  if (kind === 'method' || kind === 'function' || kind === 'constructor') return 'fb-ts';
  return 'fb-default';
}

function symBadgeLetter(kind: string): string {
  switch (kind) {
    case 'class': return 'C';
    case 'interface': return 'I';
    case 'enum': return 'E';
    case 'record': return 'R';
    case 'method':
    case 'function': return 'M';
    case 'constructor': return 'K';
    case 'field': return 'F';
    default: return 'S';
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
