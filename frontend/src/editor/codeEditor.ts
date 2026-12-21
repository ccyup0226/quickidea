import {
  autocompletion,
  Completion,
  CompletionContext,
  CompletionResult,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  moveLineDown,
  moveLineUp,
  toggleBlockComment,
  toggleComment,
} from '@codemirror/commands';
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
import {
  Diagnostic as CmDiagnostic,
  nextDiagnostic,
  previousDiagnostic,
  setDiagnostics,
} from '@codemirror/lint';
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search';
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
  onGoToLine: () => void;
  onQuickDoc: (line: number, col: number) => void;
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
      if (update.docChanged) {
        this.decorations = this.build(update.view);
      }
    }
    build(view: EditorView): DecorationSet {
      if (view.state.doc.length > 150_000) {
        return Decoration.none;
      }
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
  private selectionHistory: { from: number; to: number }[] = [];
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
        // Classic IntelliJ Ctrl+G: Go to Line:Column
        key: 'Mod-g',
        run: () => {
          callbacks.onGoToLine();
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Q: Quick Documentation
        key: 'Mod-q',
        run: (v) => {
          const pos = v.state.selection.main.head;
          const l = v.state.doc.lineAt(pos);
          callbacks.onQuickDoc(l.number, pos - l.from + 1);
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+R: Replace in File (focus replace input)
        key: 'Mod-r',
        run: (v) => {
          openSearchPanel(v);
          setTimeout(() => {
            const replaceInput = v.dom.querySelector<HTMLInputElement>('input[name="replace"]');
            replaceInput?.focus();
            replaceInput?.select();
          }, 20);
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+D: Duplicate selection or current line
        key: 'Mod-d',
        run: (v) => {
          const sel = v.state.selection.main;
          if (!sel.empty) {
            const selected = v.state.doc.sliceString(sel.from, sel.to);
            v.dispatch({
              changes: { from: sel.to, insert: selected },
              selection: { anchor: sel.to, head: sel.to + selected.length },
            });
            return true;
          }
          const l = v.state.doc.lineAt(sel.head);
          v.dispatch({
            changes: { from: l.to, insert: '\n' + l.text },
            selection: { anchor: l.to + 1 + (sel.head - l.from) },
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
        // Classic IntelliJ Ctrl+Shift+Up / Alt+Shift+Up: Move line/statement up
        key: 'Mod-Shift-ArrowUp',
        run: moveLineUp,
      },
      {
        key: 'Alt-Shift-ArrowUp',
        run: moveLineUp,
      },
      {
        // Classic IntelliJ Ctrl+Shift+Down / Alt+Shift+Down: Move line/statement down
        key: 'Mod-Shift-ArrowDown',
        run: moveLineDown,
      },
      {
        key: 'Alt-Shift-ArrowDown',
        run: moveLineDown,
      },
      {
        // Classic IntelliJ Shift+Enter: Start new indented line below without splitting current line
        key: 'Shift-Enter',
        run: (v) => {
          const l = v.state.doc.lineAt(v.state.selection.main.head);
          const indent = l.text.match(/^(\s*)/)?.[1] || '';
          const extra = l.text.trimEnd().endsWith('{') ? '    ' : '';
          const insert = '\n' + indent + extra;
          v.dispatch({
            changes: { from: l.to, insert },
            selection: { anchor: l.to + insert.length },
          });
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Alt+Enter: Start new indented line above
        key: 'Mod-Alt-Enter',
        run: (v) => {
          const l = v.state.doc.lineAt(v.state.selection.main.head);
          const indent = l.text.match(/^(\s*)/)?.[1] || '';
          v.dispatch({
            changes: { from: l.from, insert: indent + '\n' },
            selection: { anchor: l.from + indent.length },
          });
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Shift+Enter: Complete Current Statement (add ; or { })
        key: 'Mod-Shift-Enter',
        run: (v) => {
          const l = v.state.doc.lineAt(v.state.selection.main.head);
          const trimmed = l.text.trim();
          const indent = l.text.match(/^(\s*)/)?.[1] || '';
          if (!trimmed) return false;

          const isBlockHeader =
            /^(if|for|while|switch|try|catch|finally|else|public|private|protected|class|interface|record|enum)\b/.test(
              trimmed,
            ) && !trimmed.endsWith(';') && !trimmed.endsWith('{');

          if (isBlockHeader) {
            const closeParen =
              /^(if|for|while|switch|catch)\s*\(/.test(trimmed) && !trimmed.endsWith(')')
                ? ')'
                : '';
            const suffix = `${closeParen} {\n${indent}    \n${indent}}`;
            const cursorPos = l.to + closeParen.length + 3 + indent.length + 4;
            v.dispatch({
              changes: { from: l.to, insert: suffix },
              selection: { anchor: cursorPos },
            });
            return true;
          }

          if (!trimmed.endsWith(';') && !trimmed.endsWith('{') && !trimmed.endsWith('}')) {
            const insert = `;\n${indent}`;
            v.dispatch({
              changes: { from: l.to, insert },
              selection: { anchor: l.to + insert.length },
            });
            return true;
          }

          const insert = `\n${indent}`;
          v.dispatch({
            changes: { from: l.to, insert },
            selection: { anchor: l.to + insert.length },
          });
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Shift+U: Toggle UPPERCASE / lowercase
        key: 'Mod-Shift-u',
        run: (v) => {
          const sel = v.state.selection.main;
          let from = sel.from;
          let to = sel.to;
          if (sel.empty) {
            const l = v.state.doc.lineAt(sel.head);
            const rel = sel.head - l.from;
            const isId = (c: string) => /[A-Za-z0-9_$]/.test(c);
            let s = rel;
            let e = rel;
            while (s > 0 && isId(l.text[s - 1])) s--;
            while (e < l.text.length && isId(l.text[e])) e++;
            from = l.from + s;
            to = l.from + e;
          }
          if (from === to) return false;
          const text = v.state.doc.sliceString(from, to);
          const next = text === text.toUpperCase() ? text.toLowerCase() : text.toUpperCase();
          v.dispatch({
            changes: { from, to, insert: next },
            selection: { anchor: from, head: to },
          });
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+W: Semantic Extend Selection
        key: 'Mod-w',
        run: (v) => {
          const sel = v.state.selection.main;
          const next = computeExpandedSelection(v.state.doc.toString(), sel.from, sel.to);
          if (next.from === sel.from && next.to === sel.to) return true;
          this.selectionHistory.push({ from: sel.from, to: sel.to });
          v.dispatch({ selection: { anchor: next.from, head: next.to } });
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Shift+W: Shrink Selection
        key: 'Mod-Shift-w',
        run: (v) => {
          const prev = this.selectionHistory.pop();
          if (!prev) return true;
          const max = v.state.doc.length;
          v.dispatch({
            selection: { anchor: Math.min(prev.from, max), head: Math.min(prev.to, max) },
          });
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Alt+V: Extract Local Variable
        key: 'Mod-Alt-v',
        run: (v) => {
          const sel = v.state.selection.main;
          const l = v.state.doc.lineAt(sel.from);
          const indent = l.text.match(/^(\s*)/)?.[1] || '';
          const isJsTs = /\.(ts|tsx|js|jsx)$/.test(this.currentPath);
          const kw = isJsTs ? 'const' : 'var';

          let exprFrom = sel.from;
          let exprTo = sel.to;
          if (sel.empty) {
            const trimmed = l.text.trim();
            if (!trimmed || trimmed.startsWith('return ') === false) {
              showToast('Select an expression (or place cursor on a return line) to extract variable', 'info');
              return true;
            }
            const retIdx = l.text.indexOf('return ');
            exprFrom = l.from + retIdx + 7;
            exprTo = l.text.trimEnd().endsWith(';') ? l.from + l.text.trimEnd().length - 1 : l.to;
          }

          const expr = v.state.doc.sliceString(exprFrom, exprTo).trim();
          if (!expr) return false;
          const varName = 'extracted';
          const decl = `${indent}${kw} ${varName} = ${expr};\n`;
          v.dispatch({
            changes: [
              { from: l.from, to: l.from, insert: decl },
              { from: exprFrom, to: exprTo, insert: varName },
            ],
            selection: {
              anchor: l.from + indent.length + kw.length + 1,
              head: l.from + indent.length + kw.length + 1 + varName.length,
            },
          });
          showToast(`Extracted local variable '${varName}' (Ctrl+Alt+V)`, 'success');
          return true;
        },
      },
      {
        // Classic IntelliJ Ctrl+Shift+J: Smart Join Lines
        key: 'Mod-Shift-j',
        run: (v) => {
          const l = v.state.doc.lineAt(v.state.selection.main.head);
          if (l.number >= v.state.doc.lines) return true;
          const nextLine = v.state.doc.line(l.number + 1);
          const joiner = l.text.trimEnd().length > 0 && nextLine.text.trimStart().length > 0 ? ' ' : '';
          const leadSpaces = nextLine.text.length - nextLine.text.trimStart().length;
          const trailSpaces = l.text.length - l.text.trimEnd().length;
          v.dispatch({
            changes: {
              from: l.to - trailSpaces,
              to: nextLine.from + leadSpaces,
              insert: joiner,
            },
          });
          return true;
        },
      },
      {
        // Classic IntelliJ F2 / Shift+F2: Next / Previous Highlighted Error
        key: 'F2',
        run: nextDiagnostic,
      },
      {
        key: 'Shift-F2',
        run: previousDiagnostic,
      },
      {
        key: 'Mod-/',
        run: toggleComment,
      },
      {
        key: 'Mod-Shift-/',
        run: toggleBlockComment,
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

function computeExpandedSelection(doc: string, from: number, to: number): { from: number; to: number } {
  const len = doc.length;
  const isWord = (c: string) => /[A-Za-z0-9_$]/.test(c);

  // 1. Expand to identifier word under cursor
  let ws = from;
  let we = to;
  while (ws > 0 && isWord(doc[ws - 1])) ws--;
  while (we < len && isWord(doc[we])) we++;
  if (ws < from || we > to) {
    return { from: ws, to: we };
  }

  // 2. Expand to enclosing string literal or dotted expression (e.g. a.b.c)
  let exprS = from;
  let exprE = to;
  const isExprChar = (c: string) => /[A-Za-z0-9_$.]/.test(c);
  while (exprS > 0 && isExprChar(doc[exprS - 1])) exprS--;
  while (exprE < len && isExprChar(doc[exprE])) exprE++;
  if (exprS < from || exprE > to) {
    return { from: exprS, to: exprE };
  }

  // 3. Expand to smallest enclosing delimiter pair (), [], {}, "", ''
  const pairs: [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ];
  let best: { from: number; to: number } | null = null;
  for (const [open, close] of pairs) {
    if (open === close) {
      const lineStart = doc.lastIndexOf('\n', from - 1) + 1;
      const lineEnd = doc.indexOf('\n', to);
      const endBound = lineEnd === -1 ? len : lineEnd;
      let left = -1;
      for (let i = from - 1; i >= lineStart; i--) {
        if (doc[i] === open && doc[i - 1] !== '\\') {
          left = i;
          break;
        }
      }
      if (left >= 0) {
        let right = -1;
        for (let i = to; i < endBound; i++) {
          if (doc[i] === close && doc[i - 1] !== '\\') {
            right = i + 1;
            break;
          }
        }
        if (right > to) {
          const innerFrom = left + 1;
          const innerTo = right - 1;
          const candidate =
            from > innerFrom || to < innerTo
              ? { from: innerFrom, to: innerTo }
              : { from: left, to: right };
          if (!best || candidate.to - candidate.from < best.to - best.from) {
            best = candidate;
          }
        }
      }
    } else {
      let depth = 0;
      let left = -1;
      for (let i = from - 1; i >= 0; i--) {
        if (doc[i] === close) depth++;
        else if (doc[i] === open) {
          if (depth === 0) {
            left = i;
            break;
          }
          depth--;
        }
      }
      if (left >= 0) {
        depth = 0;
        let right = -1;
        for (let i = to; i < len; i++) {
          if (doc[i] === open) depth++;
          else if (doc[i] === close) {
            if (depth === 0) {
              right = i + 1;
              break;
            }
            depth--;
          }
        }
        if (right > to) {
          const innerFrom = left + 1;
          const innerTo = right - 1;
          const candidate =
            from > innerFrom || to < innerTo
              ? { from: innerFrom, to: innerTo }
              : { from: left, to: right };
          if (!best || candidate.to - candidate.from < best.to - best.from) {
            best = candidate;
          }
        }
      }
    }
  }

  // 4. Also consider trimmed current line if smaller than outer block
  const lineStart = doc.lastIndexOf('\n', from - 1) + 1;
  const rawLineEnd = doc.indexOf('\n', to);
  const lineEnd = rawLineEnd === -1 ? len : rawLineEnd;
  let trimS = lineStart;
  while (trimS < lineEnd && (doc[trimS] === ' ' || doc[trimS] === '\t')) trimS++;
  if ((trimS < from || lineEnd > to) && (!best || lineEnd - trimS < best.to - best.from)) {
    return { from: trimS, to: lineEnd };
  }
  if (best && (best.from < from || best.to > to)) {
    return best;
  }
  if (lineStart < from || lineEnd > to) {
    return { from: lineStart, to: lineEnd };
  }
  return { from: 0, to: len };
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

