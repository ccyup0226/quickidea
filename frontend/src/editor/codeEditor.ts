import {
  autocompletion,
  Completion,
  CompletionContext,
  CompletionResult,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from '@codemirror/commands';
import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { html } from '@codemirror/lang-html';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import {
  bracketMatching,
  foldGutter,
  HighlightStyle,
  indentOnInput,
  LanguageSupport,
  syntaxHighlighting,
} from '@codemirror/language';
import { Diagnostic as CmDiagnostic, setDiagnostics } from '@codemirror/lint';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  DecorationSet,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  hoverTooltip,
  keymap,
  lineNumbers,
  ViewPlugin,
  ViewUpdate,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { api, Diagnostic, GitLineDiff, IndexedSymbol, QuickFix } from '../api/client';
import { showToast } from '../state/store';

export interface EditorCallbacks {
  onChange: (content: string) => void;
  onCursorChange: (line: number, col: number) => void;
  onSave: () => void;
  onGoToDefinition: (line: number, col: number) => void;
  onFindUsages: () => void;
  onQuickFix: () => void;
  onFormat: () => void;
  onOptimizeImports: () => void;
  onRename: () => void;
  onGenerate: () => void;
  onRunSymbol: (sym: IndexedSymbol) => void;
}

const intelliJHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.moduleKeyword], color: 'var(--syn-keyword)', fontWeight: '500' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.className, t.typeName, t.definition(t.className)], color: 'var(--syn-class)' },
  { tag: [t.function(t.variableName), t.definition(t.function(t.variableName))], color: 'var(--syn-method)' },
  { tag: [t.meta, t.annotation, t.attributeName], color: 'var(--syn-annotation)' },
  { tag: [t.propertyName], color: 'var(--syn-field)' },
  { tag: [t.operator, t.punctuation], color: 'var(--syn-operator)' },
]);

function languageExtension(lang: string): LanguageSupport | [] {
  switch (lang) {
    case 'java':
    case 'kotlin':
      return java();
    case 'typescript':
      return javascript({ typescript: true });
    case 'tsx':
      return javascript({ typescript: true, jsx: true });
    case 'javascript':
      return javascript();
    case 'jsx':
      return javascript({ jsx: true });
    case 'python':
      return python();
    case 'rust':
      return rust();
    case 'go':
      return go();
    case 'json':
      return json();
    case 'xml':
      return xml();
    case 'yaml':
      return yaml();
    case 'sql':
      return sql();
    case 'html':
      return html();
    case 'css':
      return css();
    case 'markdown':
      return markdown();
    default:
      return [];
  }
}

// Built-in Rainbow Brackets plugin (replaces Rainbow Brackets plugin!)
const rainbowBracketsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc.toString();
      let depth = 0;
      let inStr = false;
      let quote = '';
      for (let i = 0; i < doc.length; i++) {
        const ch = doc[i];
        if (inStr) {
          if (ch === '\\') {
            i++;
            continue;
          }
          if (ch === quote) inStr = false;
          continue;
        }
        if (ch === '"' || ch === "'") {
          inStr = true;
          quote = ch;
          continue;
        }
        if (ch === '(' || ch === '{' || ch === '[') {
          const cls = `rb-${depth % 4}`;
          builder.add(i, i + 1, Decoration.mark({ class: cls }));
          depth++;
        } else if (ch === ')' || ch === '}' || ch === ']') {
          depth = Math.max(0, depth - 1);
          const cls = `rb-${depth % 4}`;
          builder.add(i, i + 1, Decoration.mark({ class: cls }));
        }
      }
      return builder.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

// Gutter Play Button Marker (IntelliJ Run / Test icon next to main() and @Test)
class RunPlayMarker extends GutterMarker {
  constructor(private sym: IndexedSymbol, private onRun: (sym: IndexedSymbol) => void) {
    super();
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-run-play-btn';
    el.title = this.sym.is_test
      ? `Run Test ${this.sym.name}() (Zero-Config)`
      : `Run ${this.sym.container || 'Application'}.main()`;
    el.textContent = '▶';
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onRun(this.sym);
    });
    return el;
  }
}

class GitDiffMarker extends GutterMarker {
  constructor(private kind: 'added' | 'modified' | 'deleted') {
    super();
  }
  toDOM() {
    const el = document.createElement('div');
    el.className = `cm-git-${this.kind}`;
    el.title = `Git: ${this.kind}`;
    return el;
  }
}

const setRunSymbolsEffect = StateEffect.define<IndexedSymbol[]>();
const setGitDiffsEffect = StateEffect.define<GitLineDiff[]>();

const runSymbolsField = StateField.define<IndexedSymbol[]>({
  create: () => [],
  update(val, tr) {
    for (const e of tr.effects) {
      if (e.is(setRunSymbolsEffect)) return e.value;
    }
    return val;
  },
});

const gitDiffsField = StateField.define<GitLineDiff[]>({
  create: () => [],
  update(val, tr) {
    for (const e of tr.effects) {
      if (e.is(setGitDiffsEffect)) return e.value;
    }
    return val;
  },
});

export class QuickCodeEditor {
  private view: EditorView;
  private langCompartment = new Compartment();
  private currentPath = '';
  private suppressChange = false;
  private callbacks: EditorCallbacks;

  constructor(parent: HTMLElement, callbacks: EditorCallbacks) {
    this.callbacks = callbacks;

    const runGutter = gutter({
      class: 'cm-run-gutter',
      lineMarker: (view, line) => {
        const lineNo = view.state.doc.lineAt(line.from).number;
        const syms = view.state.field(runSymbolsField);
        const hit = syms.find((s) => (s.is_main || s.is_test) && s.line === lineNo);
        return hit ? new RunPlayMarker(hit, callbacks.onRunSymbol) : null;
      },
    });

    const gitGutter = gutter({
      class: 'cm-git-gutter',
      lineMarker: (view, line) => {
        const lineNo = view.state.doc.lineAt(line.from).number;
        const diffs = view.state.field(gitDiffsField);
        const hit = diffs.find((d) => d.line === lineNo);
        return hit ? new GitDiffMarker(hit.kind) : null;
      },
    });

    const intelliJKeymap = keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          callbacks.onSave();
          return true;
        },
      },
      {
        key: 'Mod-b',
        run: (v) => {
          const pos = v.state.selection.main.head;
          const l = v.state.doc.lineAt(pos);
          callbacks.onGoToDefinition(l.number, pos - l.from + 1);
          return true;
        },
      },
      {
        key: 'F12',
        run: (v) => {
          const pos = v.state.selection.main.head;
          const l = v.state.doc.lineAt(pos);
          callbacks.onGoToDefinition(l.number, pos - l.from + 1);
          return true;
        },
      },
      {
        key: 'Alt-F7',
        run: () => {
          callbacks.onFindUsages();
          return true;
        },
      },
      {
        key: 'Alt-Enter',
        run: () => {
          callbacks.onQuickFix();
          return true;
        },
      },
      {
        key: 'Mod-Alt-l',
        run: () => {
          callbacks.onFormat();
          return true;
        },
      },
      {
        key: 'Mod-Alt-o',
        run: () => {
          callbacks.onOptimizeImports();
          return true;
        },
      },
      {
        key: 'Shift-F6',
        run: () => {
          callbacks.onRename();
          return true;
        },
      },
      {
        key: 'Alt-Insert',
        run: () => {
          callbacks.onGenerate();
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+D: Duplicate current line
        key: 'Mod-d',
        run: (v) => {
          const pos = v.state.selection.main.head;
          const l = v.state.doc.lineAt(pos);
          v.dispatch({
            changes: { from: l.to, insert: '\n' + l.text },
            selection: { anchor: l.to + 1 + (pos - l.from) },
          });
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Y: Delete current line
        key: 'Mod-y',
        run: (v) => {
          const pos = v.state.selection.main.head;
          const l = v.state.doc.lineAt(pos);
          const from = l.from;
          const to = Math.min(v.state.doc.length, l.to + 1);
          v.dispatch({ changes: { from, to, insert: '' } });
          return true;
        },
      },
      {
        key: 'Mod-/',
        run: toggleComment,
      },
    ]);

    const completionSource = async (context: CompletionContext): Promise<CompletionResult | null> => {
      if (!this.currentPath) return null;
      const word = context.matchBefore(/[@A-Za-z0-9_]*$/);
      if (!word) return null;
      const charBefore = context.state.doc.sliceString(Math.max(0, context.pos - 1), context.pos);
      if (word.from === word.to && !context.explicit && charBefore !== '.' && charBefore !== '@') {
        return null;
      }
      const lineObj = context.state.doc.lineAt(context.pos);
      const line = lineObj.number;
      const col = context.pos - lineObj.from + 1;
      try {
        const items = await api.complete(this.currentPath, context.state.doc.toString(), line, col);
        if (!items.length) return null;
        const from = charBefore === '@' ? word.from + 1 : word.from;
        const options: Completion[] = items.map((item) => ({
          label: item.label,
          type: item.kind,
          detail: item.auto_import ? `${item.detail} (Auto-Import)` : item.detail,
          info: item.documentation || undefined,
          boost: item.priority,
          apply: (view, _comp, applyFrom, applyTo) => {
            const changes: { from: number; to: number; insert: string }[] = [];
            if (item.auto_import && this.currentPath.endsWith('.java')) {
              const docStr = view.state.doc.toString();
              const importLine = `import ${item.auto_import};`;
              if (!docStr.includes(importLine)) {
                const insertOffset = findJavaImportInsertOffset(docStr);
                changes.push({ from: insertOffset, to: insertOffset, insert: `${importLine}\n` });
                showToast(`Auto-imported ${item.auto_import}`, 'success');
              }
            }
            changes.push({ from: applyFrom, to: applyTo, insert: item.insert_text });
            view.dispatch({ changes });
          },
        }));
        return { from, options, validFor: /^[A-Za-z0-9_]*$/ };
      } catch {
        return null;
      }
    };

    const quickHover = hoverTooltip(async (view, pos) => {
      if (!this.currentPath) return null;
      const l = view.state.doc.lineAt(pos);
      const col = pos - l.from + 1;
      try {
        const info = await api.hover(this.currentPath, view.state.doc.toString(), l.number, col);
        if (!info) return null;
        return {
          pos,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.style.padding = '8px 11px';
            dom.style.maxWidth = '420px';
            dom.style.fontSize = '12px';
            dom.innerHTML = `
              <div style="font-weight:600;color:var(--text-bright);margin-bottom:4px;font-family:'JetBrains Mono',monospace;">
                <span style="color:var(--accent-blue);margin-right:6px;">${escapeHtml(info.kind)}</span>${escapeHtml(info.title)}
              </div>
              <pre style="margin:0 0 5px;padding:5px 7px;border-radius:5px;background:var(--bg-canvas);font-size:11.5px;overflow:auto;">${escapeHtml(info.signature)}</pre>
              ${info.documentation ? `<div style="color:var(--text-secondary);white-space:pre-wrap;">${escapeHtml(info.documentation)}</div>` : ''}
            `;
            return { dom };
          },
        };
      } catch {
        return null;
      }
    });

    const ctrlClickHandler = EditorView.domEventHandlers({
      mousedown: (e, view) => {
        if (e.ctrlKey || e.metaKey) {
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos != null) {
            const l = view.state.doc.lineAt(pos);
            callbacks.onGoToDefinition(l.number, pos - l.from + 1);
            e.preventDefault();
            return true;
          }
        }
        return false;
      },
    });

    const state = EditorState.create({
      doc: '',
      extensions: [
        lineNumbers(),
        runGutter,
        gitGutter,
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        foldGutter(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        syntaxHighlighting(intelliJHighlight),
        rainbowBracketsPlugin,
        runSymbolsField,
        gitDiffsField,
        this.langCompartment.of([]),
        autocompletion({ override: [completionSource], activateOnTyping: true }),
        quickHover,
        ctrlClickHandler,
        intelliJKeymap,
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !this.suppressChange) {
            this.callbacks.onChange(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const l = update.state.doc.lineAt(head);
            this.callbacks.onCursorChange(l.number, head - l.from + 1);
          }
        }),
      ],
    });

    this.view = new EditorView({ state, parent });
  }

  setDocument(
    path: string,
    lang: string,
    content: string,
    symbols: IndexedSymbol[],
    diagnostics: Diagnostic[],
    lineDiffs: GitLineDiff[],
    onApplyQuickFix: (fix: QuickFix) => void,
  ) {
    this.currentPath = path;
    this.suppressChange = true;
    const docLen = this.view.state.doc.length;
    this.view.dispatch({
      changes: { from: 0, to: docLen, insert: content },
      effects: [
        this.langCompartment.reconfigure(languageExtension(lang)),
        setRunSymbolsEffect.of(symbols),
        setGitDiffsEffect.of(lineDiffs),
      ],
    });
    this.suppressChange = false;
    this.setDiagnostics(diagnostics, onApplyQuickFix);
  }

  replaceContentPreservingCursor(newContent: string) {
    const pos = Math.min(this.view.state.selection.main.head, newContent.length);
    this.suppressChange = true;
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: newContent },
      selection: { anchor: pos },
    });
    this.suppressChange = false;
  }

  insertAtClassEnd(snippet: string) {
    const doc = this.view.state.doc.toString();
    const lastBrace = doc.lastIndexOf('}');
    const pos = lastBrace >= 0 ? lastBrace : doc.length;
    this.view.dispatch({
      changes: { from: pos, to: pos, insert: snippet + '\n' },
      selection: { anchor: pos + snippet.length },
    });
    this.view.focus();
  }

  setMarkers(symbols: IndexedSymbol[], lineDiffs: GitLineDiff[]) {
    this.view.dispatch({
      effects: [setRunSymbolsEffect.of(symbols), setGitDiffsEffect.of(lineDiffs)],
    });
  }

  setDiagnostics(diagnostics: Diagnostic[], onApplyQuickFix: (fix: QuickFix) => void) {
    const doc = this.view.state.doc;
    const cmDiags: CmDiagnostic[] = [];
    for (const d of diagnostics) {
      if (d.line < 1 || d.line > doc.lines) continue;
      const lineObj = doc.line(d.line);
      const from = Math.min(lineObj.to, lineObj.from + Math.max(0, d.col - 1));
      const to = Math.min(lineObj.to, Math.max(from + 1, lineObj.from + Math.max(1, d.end_col - 1)));
      cmDiags.push({
        from,
        to,
        severity: d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'info',
        message: `[${d.source}] ${d.message}`,
        actions: d.quick_fixes.map((qf) => ({
          name: qf.title,
          apply: () => onApplyQuickFix(qf),
        })),
      });
    }
    this.view.dispatch(setDiagnostics(this.view.state, cmDiags));
  }

  revealLine(line: number, col = 1) {
    const doc = this.view.state.doc;
    const safeLine = Math.max(1, Math.min(line, doc.lines));
    const lineObj = doc.line(safeLine);
    const pos = Math.min(lineObj.to, lineObj.from + Math.max(0, col - 1));
    this.view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    this.view.focus();
  }

  wordAtCursor(): string {
    const pos = this.view.state.selection.main.head;
    const line = this.view.state.doc.lineAt(pos);
    const text = line.text;
    let i = pos - line.from;
    const isId = (c: string) => /[A-Za-z0-9_$]/.test(c);
    if (i > 0 && !isId(text[i] || '')) i--;
    let start = i;
    while (start > 0 && isId(text[start - 1])) start--;
    let end = i;
    while (end < text.length && isId(text[end])) end++;
    return text.slice(start, end);
  }

  getContent(): string {
    return this.view.state.doc.toString();
  }

  focus() {
    this.view.focus();
  }
}

function findJavaImportInsertOffset(doc: string): number {
  const lines = doc.split('\n');
  let offset = 0;
  let best = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    offset += line.length + 1;
    if (trimmed.startsWith('package ') || trimmed.startsWith('import ')) {
      best = offset;
    }
  }
  return Math.min(best, doc.length);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
