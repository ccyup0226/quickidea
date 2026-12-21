use crate::indexer::{get_tree_sitter_language, WorkspaceIndex};
use crate::models::{
    CompletionItem, Diagnostic, HoverInfo, Location, QuickFix, RenameResult, SymbolKind, TextEdit,
};
use crate::workspace::{read_file_content, write_file_content};
use anyhow::Result;
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use tree_sitter::{Node, Parser};

/// Extract identifier word around 1-based (line, col).
pub fn word_at_position(source: &str, line: usize, col: usize) -> Option<(String, usize, usize)> {
    let line_str = source.lines().nth(line.saturating_sub(1))?;
    let chars: Vec<char> = line_str.chars().collect();
    if chars.is_empty() {
        return None;
    }
    let idx = col.saturating_sub(1).min(chars.len().saturating_sub(1));
    let is_ident = |c: char| c.is_alphanumeric() || c == '_' || c == '$';

    let mut pos = idx;
    if !is_ident(chars[pos]) {
        if pos > 0 && is_ident(chars[pos - 1]) {
            pos -= 1;
        } else {
            return None;
        }
    }
    let mut start = pos;
    while start > 0 && is_ident(chars[start - 1]) {
        start -= 1;
    }
    let mut end = pos;
    while end + 1 < chars.len() && is_ident(chars[end + 1]) {
        end += 1;
    }
    let word: String = chars[start..=end].iter().collect();
    Some((word, start + 1, end + 2))
}

/// Instant Go-to-Definition across same file, imports, package, and entire workspace.
pub fn go_to_definition(
    index: &WorkspaceIndex,
    file_path: &str,
    source: &str,
    line: usize,
    col: usize,
) -> Vec<Location> {
    let Some((word, _, _)) = word_at_position(source, line, col) else {
        return Vec::new();
    };

    let file_data = index.files.get(file_path);
    let current_pkg = file_data.and_then(|f| f.package_name.as_deref());
    let imported_fqns: HashSet<&str> = file_data
        .map(|f| f.imports.iter().map(|(imp, _)| imp.as_str()).collect())
        .unwrap_or_default();

    let mut scored: Vec<(i32, Location)> = Vec::new();

    for f in index.files.values() {
        for sym in &f.symbols {
            if sym.name != word {
                continue;
            }
            let mut score = 50;
            if sym.path == file_path {
                score += 60;
            }
            if imported_fqns.contains(sym.qualified_name.as_str()) {
                score += 80;
            }
            if current_pkg.is_some() && sym.package_name.as_deref() == current_pkg {
                score += 40;
            }
            if matches!(
                sym.kind,
                SymbolKind::Class
                    | SymbolKind::Interface
                    | SymbolKind::Enum
                    | SymbolKind::Record
                    | SymbolKind::Struct
                    | SymbolKind::Trait
            ) {
                score += 20;
            }
            scored.push((
                score,
                Location {
                    path: sym.path.clone(),
                    line: sym.line,
                    col: sym.col,
                    preview: sym.signature.clone(),
                    container: sym.container.clone().or_else(|| sym.package_name.clone()),
                },
            ));
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.into_iter().map(|(_, loc)| loc).take(15).collect()
}

/// Instant Find Usages / References (Alt+F7) across workspace files.
pub fn find_usages(
    root: &Path,
    index: &WorkspaceIndex,
    symbol_name: &str,
) -> Vec<Location> {
    if symbol_name.is_empty() {
        return Vec::new();
    }
    let pattern = format!(r"\b{}\b", regex::escape(symbol_name));
    let Ok(re) = Regex::new(&pattern) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for path in &index.all_files {
        let Ok(content) = read_file_content(root, path) else {
            continue;
        };
        for (idx, line_str) in content.lines().enumerate() {
            for m in re.find_iter(line_str) {
                let container = index.files.get(path).and_then(|fd| {
                    fd.symbols
                        .iter()
                        .find(|s| idx + 1 >= s.line && idx + 1 <= s.end_line)
                        .map(|s| s.name.clone())
                });
                out.push(Location {
                    path: path.clone(),
                    line: idx + 1,
                    col: m.start() + 1,
                    preview: line_str.trim().chars().take(160).collect(),
                    container,
                });
                if out.len() >= 200 {
                    return out;
                }
            }
        }
    }
    out
}

/// Hover documentation (Quick Documentation Ctrl+Q).
pub fn hover_info(
    index: &WorkspaceIndex,
    file_path: &str,
    source: &str,
    line: usize,
    col: usize,
) -> Option<HoverInfo> {
    let (word, _, _) = word_at_position(source, line, col)?;

    // 1. Check workspace symbols
    let mut best = None;
    for f in index.files.values() {
        for sym in &f.symbols {
            if sym.name == word {
                if sym.path == file_path || best.is_none() {
                    best = Some(HoverInfo {
                        title: sym.qualified_name.clone(),
                        signature: sym.signature.clone(),
                        documentation: sym.doc_comment.clone().or_else(|| {
                            if !sym.annotations.is_empty() {
                                Some(format!("Annotations: {}", sym.annotations.join(" ")))
                            } else {
                                None
                            }
                        }),
                        file_path: Some(sym.path.clone()),
                        line: Some(sym.line),
                        kind: format!("{:?}", sym.kind),
                    });
                }
            }
        }
    }
    if best.is_some() {
        return best;
    }

    // 2. Built-in JDK & Spring standard docs
    for &(name, fqn, doc) in JDK_COMMON_TYPES {
        if name == word {
            return Some(HoverInfo {
                title: fqn.to_string(),
                signature: format!("JDK / Standard Library class {}", fqn),
                documentation: Some(doc.to_string()),
                file_path: None,
                line: None,
                kind: "Class".to_string(),
            });
        }
    }
    None
}

/// Zero-Plugin Smart Autocomplete (member dot-completion, Spring annotations, workspace classes with Auto-Import,
/// JDK standard library, and IntelliJ live templates).
pub fn complete(
    index: &WorkspaceIndex,
    file_path: &str,
    lang: &str,
    source: &str,
    line: usize,
    col: usize,
) -> Vec<CompletionItem> {
    let lines: Vec<&str> = source.lines().collect();
    let cur_line = lines.get(line.saturating_sub(1)).copied().unwrap_or("");
    let prefix_slice: String = cur_line.chars().take(col.saturating_sub(1)).collect();
    let trimmed = prefix_slice.trim_end();

    let mut items = Vec::new();
    let mut seen = HashSet::new();

    // Case A: Annotation completion (@...)
    if let Some(at_pos) = trimmed.rfind('@') {
        let after_at = &trimmed[at_pos + 1..];
        if after_at.chars().all(|c| c.is_alphanumeric() || c == '_') {
            let ql = after_at.to_lowercase();
            for &(ann, detail, doc) in SPRING_AND_JAVA_ANNOTATIONS {
                if ann.to_lowercase().starts_with(&ql) {
                    items.push(CompletionItem {
                        label: format!("@{}", ann),
                        kind: "annotation".to_string(),
                        detail: detail.to_string(),
                        insert_text: ann.to_string(),
                        documentation: Some(doc.to_string()),
                        auto_import: None,
                        priority: 100,
                        is_snippet: false,
                    });
                }
            }
            return items;
        }
    }

    // Case B: Member completion (receiver.prefix)
    if let Some(dot_pos) = prefix_slice.rfind('.') {
        let after_dot = &prefix_slice[dot_pos + 1..];
        if after_dot.chars().all(|c| c.is_alphanumeric() || c == '_') {
            let before_dot = prefix_slice[..dot_pos].trim_end();
            let receiver: String = before_dot
                .chars()
                .rev()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect::<String>()
                .chars()
                .rev()
                .collect();

            if !receiver.is_empty() {
                let target_type = infer_receiver_type(source, &receiver).unwrap_or(receiver.clone());
                let ql = after_dot.to_lowercase();

                // Workspace class members
                for f in index.files.values() {
                    for sym in &f.symbols {
                        if sym.container.as_deref() == Some(target_type.as_str())
                            && matches!(sym.kind, SymbolKind::Method | SymbolKind::Field)
                            && sym.name.to_lowercase().starts_with(&ql)
                        {
                            let key = format!("member:{}", sym.name);
                            if seen.insert(key) {
                                let insert = if sym.kind == SymbolKind::Method {
                                    format!("{}()", sym.name)
                                } else {
                                    sym.name.clone()
                                };
                                items.push(CompletionItem {
                                    label: sym.name.clone(),
                                    kind: format!("{:?}", sym.kind).to_lowercase(),
                                    detail: sym.signature.clone(),
                                    insert_text: insert,
                                    documentation: sym.doc_comment.clone(),
                                    auto_import: None,
                                    priority: 120,
                                    is_snippet: false,
                                });
                            }
                        }
                    }
                }

                // Built-in JDK members (String, List, Map, Optional, Stream, System)
                for &(owner, method, sig, doc) in JDK_MEMBERS {
                    if (owner == target_type || owner == "Object")
                        && method.to_lowercase().starts_with(&ql)
                    {
                        let key = format!("jdk:{}", method);
                        if seen.insert(key) {
                            items.push(CompletionItem {
                                label: method.to_string(),
                                kind: "method".to_string(),
                                detail: sig.to_string(),
                                insert_text: if sig.contains('(') {
                                    format!("{}()", method)
                                } else {
                                    method.to_string()
                                },
                                documentation: Some(doc.to_string()),
                                auto_import: None,
                                priority: 90,
                                is_snippet: false,
                            });
                        }
                    }
                }
                if !items.is_empty() {
                    items.sort_by(|a, b| b.priority.cmp(&a.priority).then_with(|| a.label.cmp(&b.label)));
                    return items;
                }
            }
        }
    }

    // Current word prefix
    let prefix: String = prefix_slice
        .chars()
        .rev()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    let ql = prefix.to_lowercase();

    let file_data = index.files.get(file_path);
    let current_pkg = file_data.and_then(|f| f.package_name.as_deref());
    let imported: HashSet<&str> = file_data
        .map(|f| f.imports.iter().map(|(s, _)| s.as_str()).collect())
        .unwrap_or_default();

    // 1. IntelliJ Live Templates (Java)
    if lang == "java" {
        for &(trigger, desc, body) in JAVA_LIVE_TEMPLATES {
            if ql.is_empty() || trigger.starts_with(&ql) {
                items.push(CompletionItem {
                    label: trigger.to_string(),
                    kind: "snippet".to_string(),
                    detail: format!("Live Template: {}", desc),
                    insert_text: body.to_string(),
                    documentation: Some(format!("IntelliJ Live Template `{}`\n```java\n{}\n```", trigger, body)),
                    auto_import: None,
                    priority: 130,
                    is_snippet: true,
                });
            }
        }
    }

    // 2. Workspace classes/types (with Automatic Auto-Import!)
    for f in index.files.values() {
        for sym in &f.symbols {
            if !sym.name.to_lowercase().contains(&ql) && !ql.is_empty() {
                continue;
            }
            if matches!(
                sym.kind,
                SymbolKind::Class
                    | SymbolKind::Interface
                    | SymbolKind::Enum
                    | SymbolKind::Record
                    | SymbolKind::Struct
                    | SymbolKind::Trait
            ) {
                let key = format!("type:{}", sym.qualified_name);
                if !seen.insert(key) {
                    continue;
                }
                let needs_import = lang == "java"
                    && sym.path != file_path
                    && sym.package_name.as_deref() != current_pkg
                    && !imported.contains(sym.qualified_name.as_str())
                    && sym.qualified_name.contains('.');

                items.push(CompletionItem {
                    label: sym.name.clone(),
                    kind: format!("{:?}", sym.kind).to_lowercase(),
                    detail: sym.qualified_name.clone(),
                    insert_text: sym.name.clone(),
                    documentation: sym.doc_comment.clone(),
                    auto_import: if needs_import {
                        Some(sym.qualified_name.clone())
                    } else {
                        None
                    },
                    priority: if sym.name.to_lowercase().starts_with(&ql) { 110 } else { 85 },
                    is_snippet: false,
                });
            } else if sym.path == file_path {
                let key = format!("local:{}", sym.name);
                if seen.insert(key) {
                    items.push(CompletionItem {
                        label: sym.name.clone(),
                        kind: format!("{:?}", sym.kind).to_lowercase(),
                        detail: sym.signature.clone(),
                        insert_text: if sym.kind == SymbolKind::Method {
                            format!("{}()", sym.name)
                        } else {
                            sym.name.clone()
                        },
                        documentation: sym.doc_comment.clone(),
                        auto_import: None,
                        priority: 115,
                        is_snippet: false,
                    });
                }
            }
        }
    }

    // 3. Built-in JDK classes with Auto-Import
    if lang == "java" {
        for &(name, fqn, doc) in JDK_COMMON_TYPES {
            if ql.is_empty() || name.to_lowercase().starts_with(&ql) {
                let key = format!("jdktype:{}", name);
                if seen.insert(key) {
                    let needs_import = !fqn.starts_with("java.lang.")
                        && !imported.contains(fqn)
                        && !source.contains(&format!("import {};", fqn));
                    items.push(CompletionItem {
                        label: name.to_string(),
                        kind: "class".to_string(),
                        detail: fqn.to_string(),
                        insert_text: name.to_string(),
                        documentation: Some(doc.to_string()),
                        auto_import: if needs_import {
                            Some(fqn.to_string())
                        } else {
                            None
                        },
                        priority: 95,
                        is_snippet: false,
                    });
                }
            }
        }
    }

    // 4. Language keywords
    let keywords: &[&str] = match lang {
        "java" => &[
            "public", "private", "protected", "class", "interface", "record", "enum", "extends",
            "implements", "return", "static", "final", "void", "new", "try", "catch", "finally",
            "throw", "throws", "if", "else", "for", "while", "switch", "case", "var", "import",
            "package", "this", "super", "boolean", "int", "long", "double", "true", "false", "null",
        ],
        "typescript" | "javascript" | "tsx" | "jsx" => &[
            "const", "let", "function", "async", "await", "return", "export", "import", "interface",
            "type", "class", "extends", "new", "try", "catch", "if", "else", "for", "of", "in",
        ],
        "rust" => &[
            "pub", "fn", "struct", "enum", "impl", "trait", "let", "mut", "match", "if", "else",
            "for", "while", "return", "async", "await", "use", "mod", "Result", "Option",
        ],
        "python" => &[
            "def", "class", "return", "import", "from", "async", "await", "if", "elif", "else",
            "for", "while", "try", "except", "with", "yield", "lambda", "True", "False", "None",
        ],
        _ => &[],
    };
    for &kw in keywords {
        if (ql.is_empty() || kw.starts_with(&ql)) && seen.insert(format!("kw:{}", kw)) {
            items.push(CompletionItem {
                label: kw.to_string(),
                kind: "keyword".to_string(),
                detail: "keyword".to_string(),
                insert_text: kw.to_string(),
                documentation: None,
                auto_import: None,
                priority: 50,
                is_snippet: false,
            });
        }
    }

    items.sort_by(|a, b| b.priority.cmp(&a.priority).then_with(|| a.label.cmp(&b.label)));
    items.truncate(40);
    items
}

fn infer_receiver_type(source: &str, receiver: &str) -> Option<String> {
    if receiver == "System" {
        return Some("System".to_string());
    }
    if receiver.chars().next().map(|c| c.is_uppercase()).unwrap_or(false) {
        return Some(receiver.to_string());
    }
    let pattern = format!(r"\b([A-Z][A-Za-z0-9_]*)(?:<[^>]+>)?\s+{}\b", regex::escape(receiver));
    if let Ok(re) = Regex::new(&pattern) {
        if let Some(cap) = re.captures(source) {
            return Some(cap[1].to_string());
        }
    }
    None
}

/// Real-time Tree-sitter + Semantic Diagnostics with actionable Alt+Enter Quick Fixes!
pub fn diagnose_file(
    index: &WorkspaceIndex,
    file_path: &str,
    lang: &str,
    source: &str,
) -> Vec<Diagnostic> {
    let mut diags = Vec::new();

    // 1. Tree-sitter instant syntax error detection
    if let Some(ts_lang) = get_tree_sitter_language(lang) {
        let mut parser = Parser::new();
        if parser.set_language(&ts_lang).is_ok() {
            if let Some(tree) = parser.parse(source, None) {
                collect_syntax_errors(file_path, tree.root_node(), &mut diags);
            }
        }
    }

    // 2. JSON deep validation
    if lang == "json" {
        if let Err(err) = serde_json::from_str::<serde_json::Value>(source) {
            diags.push(Diagnostic {
                path: file_path.to_string(),
                line: err.line().max(1),
                col: err.column().max(1),
                end_col: err.column().max(1) + 4,
                severity: "error".to_string(),
                message: format!("Invalid JSON: {}", err),
                code: Some("JSON001".to_string()),
                source: "QuickIDEA Built-in JSON Engine".to_string(),
                quick_fixes: vec![],
            });
        }
    }

    // 3. Java Built-in Zero-Plugin Semantic Inspections & Alt+Enter Quick Fixes
    if lang == "java" {
        inspect_java_semantics(index, file_path, source, &mut diags);
    }

    diags
}

fn collect_syntax_errors(path: &str, node: Node, diags: &mut Vec<Diagnostic>) {
    if node.is_error() || node.is_missing() {
        let s = node.start_position();
        let e = node.end_position();
        let msg = if node.is_missing() {
            format!("Syntax error: expected `{}`", node.kind())
        } else {
            "Syntax error: unexpected token or malformed expression".to_string()
        };
        diags.push(Diagnostic {
            path: path.to_string(),
            line: s.row + 1,
            col: s.column + 1,
            end_col: if e.row == s.row {
                (e.column + 1).max(s.column + 2)
            } else {
                s.column + 8
            },
            severity: "error".to_string(),
            message: msg,
            code: Some("SYNTAX".to_string()),
            source: "QuickIDEA AST".to_string(),
            quick_fixes: vec![],
        });
        return;
    }
    if node.has_error() {
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            collect_syntax_errors(path, child, diags);
        }
    }
}

fn inspect_java_semantics(
    index: &WorkspaceIndex,
    file_path: &str,
    source: &str,
    diags: &mut Vec<Diagnostic>,
) {
    let lines: Vec<&str> = source.lines().collect();
    let mut imports: Vec<(String, String, usize)> = Vec::new(); // (fqn, simple_name, 1-based line)
    let mut wildcard_pkgs: HashSet<String> = HashSet::new();
    let mut current_pkg = String::new();
    let mut insert_import_line = 1usize;

    for (idx, line) in lines.iter().enumerate() {
        let t = line.trim();
        if t.starts_with("package ") {
            current_pkg = t
                .trim_start_matches("package ")
                .trim_end_matches(';')
                .trim()
                .to_string();
            insert_import_line = idx + 2;
        } else if t.starts_with("import ") {
            let fqn = t
                .trim_start_matches("import ")
                .trim_start_matches("static ")
                .trim_end_matches(';')
                .trim()
                .to_string();
            if fqn.ends_with(".*") {
                wildcard_pkgs.insert(fqn.trim_end_matches(".*").to_string());
            } else if let Some(simple) = fqn.rsplit('.').next() {
                imports.push((fqn.clone(), simple.to_string(), idx + 1));
            }
            insert_import_line = idx + 2;
        }

        // Inspection A: Spring @Autowired field injection hint
        if t == "@Autowired" {
            if let Some(next_line) = lines.get(idx + 1) {
                let nt = next_line.trim();
                if !nt.contains('(') && nt.ends_with(';') {
                    diags.push(Diagnostic {
                        path: file_path.to_string(),
                        line: idx + 1,
                        col: 1,
                        end_col: line.len().max(2),
                        severity: "warning".to_string(),
                        message: "Spring Inspection: Field injection with @Autowired is discouraged; prefer constructor injection".to_string(),
                        code: Some("SPRING_FIELD_INJECT".to_string()),
                        source: "QuickIDEA Spring Inspector".to_string(),
                        quick_fixes: vec![],
                    });
                }
            }
        }

        // Inspection B: Empty catch block
        if t.starts_with("catch") && t.contains("{}") {
            diags.push(Diagnostic {
                path: file_path.to_string(),
                line: idx + 1,
                col: 1,
                end_col: line.len().max(2),
                severity: "warning".to_string(),
                message: "Empty catch block swallows exceptions silently".to_string(),
                code: Some("EMPTY_CATCH".to_string()),
                source: "QuickIDEA Java Inspector".to_string(),
                quick_fixes: vec![],
            });
        }
    }

    // Build body text without import/package lines for unused-import analysis
    let body_without_imports: String = lines
        .iter()
        .filter(|l| {
            let t = l.trim();
            !t.starts_with("import ") && !t.starts_with("package ")
        })
        .copied()
        .collect::<Vec<_>>()
        .join("\n");

    // Inspection C: Unused imports -> Alt+Enter Remove Import Quick Fix!
    for (fqn, simple, line_no) in &imports {
        let pat = format!(r"\b{}\b", regex::escape(simple));
        if let Ok(re) = Regex::new(&pat) {
            if !re.is_match(&body_without_imports) {
                let line_len = lines.get(line_no - 1).map(|l| l.len()).unwrap_or(1);
                diags.push(Diagnostic {
                    path: file_path.to_string(),
                    line: *line_no,
                    col: 1,
                    end_col: line_len + 1,
                    severity: "warning".to_string(),
                    message: format!("Unused import '{}'", fqn),
                    code: Some("UNUSED_IMPORT".to_string()),
                    source: "QuickIDEA Java Inspector".to_string(),
                    quick_fixes: vec![QuickFix {
                        title: format!("Remove unused import '{}'", fqn),
                        kind: "quickfix".to_string(),
                        edits: vec![TextEdit {
                            path: file_path.to_string(),
                            start_line: *line_no,
                            start_col: 1,
                            end_line: *line_no + 1,
                            end_col: 1,
                            new_text: String::new(),
                        }],
                    }],
                });
            }
        }
    }

    // Inspection D: Missing imports for known Workspace classes & JDK classes -> Auto-Import Quick Fix!
    let mut known_types: HashMap<String, String> = HashMap::new();
    for &(name, fqn, _) in JDK_COMMON_TYPES {
        if !fqn.starts_with("java.lang.") {
            known_types.insert(name.to_string(), fqn.to_string());
        }
    }
    let mut same_pkg_types: HashSet<String> = HashSet::new();
    for f in index.files.values() {
        for sym in &f.symbols {
            if sym.language == "java"
                && matches!(
                    sym.kind,
                    SymbolKind::Class | SymbolKind::Interface | SymbolKind::Enum | SymbolKind::Record
                )
            {
                if sym.package_name.as_deref() == Some(current_pkg.as_str()) {
                    same_pkg_types.insert(sym.name.clone());
                } else if sym.qualified_name.contains('.') {
                    known_types.insert(sym.name.clone(), sym.qualified_name.clone());
                }
            }
        }
    }

    let imported_simples: HashSet<&str> = imports.iter().map(|(_, s, _)| s.as_str()).collect();
    let Ok(type_re) = Regex::new(r"\b([A-Z][A-Za-z0-9_]{2,})\b") else {
        return;
    };
    let mut reported_missing: HashSet<String> = HashSet::new();

    for (idx, line) in lines.iter().enumerate() {
        let t = line.trim();
        if t.starts_with("package ")
            || t.starts_with("import ")
            || t.starts_with("//")
            || t.starts_with('*')
            || t.starts_with("/*")
        {
            continue;
        }
        // Strip string literals before matching type identifiers
        let stripped = strip_string_literals(line);
        for cap in type_re.captures_iter(&stripped) {
            let m = cap.get(1).unwrap();
            let ident = m.as_str();
            if same_pkg_types.contains(ident)
                || imported_simples.contains(ident)
                || reported_missing.contains(ident)
            {
                continue;
            }
            if let Some(fqn) = known_types.get(ident) {
                let pkg = fqn.rsplit_once('.').map(|(p, _)| p).unwrap_or("");
                if wildcard_pkgs.contains(pkg) {
                    continue;
                }
                reported_missing.insert(ident.to_string());
                diags.push(Diagnostic {
                    path: file_path.to_string(),
                    line: idx + 1,
                    col: m.start() + 1,
                    end_col: m.end() + 1,
                    severity: "error".to_string(),
                    message: format!("Cannot resolve symbol '{}' (auto-import available)", ident),
                    code: Some("UNRESOLVED_IMPORT".to_string()),
                    source: "QuickIDEA Java Inspector".to_string(),
                    quick_fixes: vec![QuickFix {
                        title: format!("Import '{}' (Alt+Enter)", fqn),
                        kind: "quickfix".to_string(),
                        edits: vec![TextEdit {
                            path: file_path.to_string(),
                            start_line: insert_import_line,
                            start_col: 1,
                            end_line: insert_import_line,
                            end_col: 1,
                            new_text: format!("import {};\n", fqn),
                        }],
                    }],
                });
            }
        }
    }
}

fn strip_string_literals(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_str = false;
    let mut esc = false;
    for ch in line.chars() {
        if esc {
            esc = false;
            out.push(' ');
            continue;
        }
        if ch == '\\' && in_str {
            esc = true;
            out.push(' ');
            continue;
        }
        if ch == '"' {
            in_str = !in_str;
            out.push(' ');
            continue;
        }
        if in_str {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

/// Optimize Imports (Ctrl+Alt+O): removes unused imports, deduplicates, and sorts cleanly.
pub fn optimize_java_imports(source: &str) -> String {
    let lines: Vec<&str> = source.lines().collect();
    let mut pkg_line: Option<String> = None;
    let mut import_lines: Vec<String> = Vec::new();
    let mut body_lines: Vec<String> = Vec::new();

    for line in &lines {
        let t = line.trim();
        if t.starts_with("package ") && pkg_line.is_none() {
            pkg_line = Some((*line).to_string());
        } else if t.starts_with("import ") {
            import_lines.push(t.to_string());
        } else {
            body_lines.push((*line).to_string());
        }
    }

    let body_text = body_lines.join("\n");
    let mut kept_third_party = Vec::new();
    let mut kept_jdk = Vec::new();
    let mut seen = HashSet::new();

    for imp in import_lines {
        if !seen.insert(imp.clone()) {
            continue;
        }
        let fqn = imp
            .trim_start_matches("import ")
            .trim_start_matches("static ")
            .trim_end_matches(';')
            .trim();
        let keep = if fqn.ends_with(".*") {
            true
        } else if let Some(simple) = fqn.rsplit('.').next() {
            Regex::new(&format!(r"\b{}\b", regex::escape(simple)))
                .map(|re| re.is_match(&body_text))
                .unwrap_or(true)
        } else {
            true
        };
        if keep {
            if fqn.starts_with("java.") || fqn.starts_with("javax.") {
                kept_jdk.push(imp);
            } else {
                kept_third_party.push(imp);
            }
        }
    }

    kept_third_party.sort();
    kept_jdk.sort();

    // Trim leading blank lines in body
    let first_non_empty = body_lines
        .iter()
        .position(|l| !l.trim().is_empty())
        .unwrap_or(body_lines.len());
    let clean_body = &body_lines[first_non_empty..];

    let mut out = Vec::new();
    if let Some(pkg) = pkg_line {
        out.push(pkg);
        out.push(String::new());
    }
    if !kept_third_party.is_empty() {
        out.extend(kept_third_party);
        if !kept_jdk.is_empty() {
            out.push(String::new());
        }
    }
    if !kept_jdk.is_empty() {
        out.extend(kept_jdk);
    }
    if !out.is_empty() && !out.last().map(|s| s.is_empty()).unwrap_or(false) {
        out.push(String::new());
    }
    out.extend(clean_body.iter().cloned());
    format!("{}\n", out.join("\n").trim_end())
}

/// Built-in Zero-Plugin Code Formatter (Ctrl+Alt+L).
pub fn format_code(lang: &str, source: &str) -> String {
    match lang {
        "json" => match serde_json::from_str::<serde_json::Value>(source) {
            Ok(val) => serde_json::to_string_pretty(&val).unwrap_or_else(|_| source.to_string()),
            Err(_) => source.to_string(),
        },
        "java" | "javascript" | "typescript" | "tsx" | "jsx" | "rust" | "go" | "css" => {
            format_brace_language(source, 4)
        }
        _ => {
            let cleaned: Vec<&str> = source.lines().map(|l| l.trim_end()).collect();
            format!("{}\n", cleaned.join("\n").trim_end())
        }
    }
}

fn format_brace_language(source: &str, indent_size: usize) -> String {
    let mut out = Vec::new();
    let mut indent: usize = 0;
    let mut prev_blank = false;

    for raw_line in source.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            if !prev_blank && !out.is_empty() {
                out.push(String::new());
                prev_blank = true;
            }
            continue;
        }
        prev_blank = false;

        let starts_closing = trimmed.starts_with('}') || trimmed.starts_with(']');
        if starts_closing {
            indent = indent.saturating_sub(1);
        }

        let extra_doc_space = if trimmed.starts_with('*') { " " } else { "" };
        let spaces = " ".repeat(indent * indent_size);
        out.push(format!("{}{}{}", spaces, extra_doc_space, trimmed));

        // Count net braces outside strings/comments
        let stripped = strip_string_literals(trimmed);
        let code_only = strip_line_comment(&stripped);
        let opens = code_only.chars().filter(|&c| c == '{').count();
        let closes = code_only.chars().filter(|&c| c == '}').count();

        if starts_closing {
            // We already decremented 1 for the leading closing brace
            if opens > closes.saturating_sub(1) {
                indent += opens - closes.saturating_sub(1);
            } else {
                indent = indent.saturating_sub(closes.saturating_sub(1) - opens);
            }
        } else if opens > closes {
            indent += opens - closes;
        } else {
            indent = indent.saturating_sub(closes - opens);
        }
    }

    format!("{}\n", out.join("\n").trim_end())
}

fn strip_line_comment(s: &str) -> &str {
    s.split("//").next().unwrap_or(s)
}

/// Workspace-wide Rename Refactoring (Shift+F6).
pub fn rename_symbol(
    root: &Path,
    index: &WorkspaceIndex,
    old_name: &str,
    new_name: &str,
    apply: bool,
) -> Result<RenameResult> {
    let pattern = format!(r"\b{}\b", regex::escape(old_name));
    let re = Regex::new(&pattern)?;

    let mut files_changed = Vec::new();
    let mut edits = Vec::new();
    let mut occurrences = 0usize;

    for rel in &index.all_files {
        let Ok(content) = read_file_content(root, rel) else {
            continue;
        };
        if !re.is_match(&content) {
            continue;
        }
        let mut file_hits = 0usize;
        for (idx, line) in content.lines().enumerate() {
            for m in re.find_iter(line) {
                file_hits += 1;
                occurrences += 1;
                edits.push(TextEdit {
                    path: rel.clone(),
                    start_line: idx + 1,
                    start_col: m.start() + 1,
                    end_line: idx + 1,
                    end_col: m.end() + 1,
                    new_text: new_name.to_string(),
                });
            }
        }
        if file_hits > 0 {
            files_changed.push(rel.clone());
            if apply {
                let updated = re.replace_all(&content, new_name).to_string();
                write_file_content(root, rel, &updated)?;
            }
        }
    }

    Ok(RenameResult {
        old_name: old_name.to_string(),
        new_name: new_name.to_string(),
        files_changed,
        occurrences,
        edits,
    })
}

/// Built-in IntelliJ Alt+Insert Code Generator for Java (Getters/Setters, Constructor, toString, equals/hashCode).
pub fn generate_java_boilerplate(source: &str, kind: &str) -> String {
    let mut class_name = "MyClass".to_string();
    let mut fields: Vec<(String, String)> = Vec::new();

    if let Ok(cls_re) = Regex::new(r"\bclass\s+([A-Z][A-Za-z0-9_]*)") {
        if let Some(cap) = cls_re.captures(source) {
            class_name = cap[1].to_string();
        }
    }
    if let Ok(fld_re) = Regex::new(r"(?m)^\s*(?:private|protected|public)\s+(?:final\s+)?([A-Za-z0-9_<>, ?\[\]]+?)\s+([a-z][A-Za-z0-9_]*)\s*(?:=.*)?;") {
        for cap in fld_re.captures_iter(source) {
            let ty = cap[1].trim().to_string();
            let name = cap[2].trim().to_string();
            if !ty.contains("static") {
                fields.push((ty, name));
            }
        }
    }

    match kind {
        "getters_setters" => {
            let mut out = String::new();
            for (ty, name) in &fields {
                let cap_name = capitalize(name);
                out.push_str(&format!(
                    "\n    public {} get{}() {{\n        return this.{};\n    }}\n\n    public void set{}({} {}) {{\n        this.{} = {};\n    }}\n",
                    ty, cap_name, name, cap_name, ty, name, name, name
                ));
            }
            out
        }
        "constructor" => {
            let params: Vec<String> = fields
                .iter()
                .map(|(ty, n)| format!("{} {}", ty, n))
                .collect();
            let assigns: Vec<String> = fields
                .iter()
                .map(|(_, n)| format!("        this.{} = {};", n, n))
                .collect();
            format!(
                "\n    public {}({}) {{\n{}\n    }}\n",
                class_name,
                params.join(", "),
                assigns.join("\n")
            )
        }
        "to_string" => {
            let parts: Vec<String> = fields
                .iter()
                .map(|(_, n)| format!("\"{}=\" + {}", n, n))
                .collect();
            let joined = if parts.is_empty() {
                "\"\"".to_string()
            } else {
                parts.join(" + \", \" + ")
            };
            format!(
                "\n    @Override\n    public String toString() {{\n        return \"{}{{\" + {} + \"}}\";\n    }}\n",
                class_name, joined
            )
        }
        "equals_hashcode" => {
            let eq_checks: Vec<String> = fields
                .iter()
                .map(|(_, n)| format!("java.util.Objects.equals({}, that.{})", n, n))
                .collect();
            let eq_expr = if eq_checks.is_empty() {
                "true".to_string()
            } else {
                eq_checks.join(" && ")
            };
            let hash_args: Vec<&str> = fields.iter().map(|(_, n)| n.as_str()).collect();
            format!(
                "\n    @Override\n    public boolean equals(Object o) {{\n        if (this == o) return true;\n        if (!(o instanceof {} that)) return false;\n        return {};\n    }}\n\n    @Override\n    public int hashCode() {{\n        return java.util.Objects.hash({});\n    }}\n",
                class_name,
                eq_expr,
                hash_args.join(", ")
            )
        }
        _ => String::new(),
    }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
    }
}

const JAVA_LIVE_TEMPLATES: &[(&str, &str, &str)] = &[
    (
        "psvm",
        "public static void main(String[] args)",
        "public static void main(String[] args) {\n    \n}",
    ),
    ("sout", "System.out.println()", "System.out.println();"),
    ("serr", "System.err.println()", "System.err.println();"),
    (
        "fori",
        "Indexed for loop",
        "for (int i = 0; i < n; i++) {\n    \n}",
    ),
    (
        "iter",
        "Enhanced for-each loop",
        "for (var item : items) {\n    \n}",
    ),
    ("ifn", "if (x == null)", "if (value == null) {\n    \n}"),
    ("inn", "if (x != null)", "if (value != null) {\n    \n}"),
    (
        "getm",
        "Spring @GetMapping handler",
        "@GetMapping(\"/\")\npublic Object getItems() {\n    return null;\n}",
    ),
    (
        "postm",
        "Spring @PostMapping handler",
        "@PostMapping(\"/\")\npublic Object createItem(@RequestBody Object body) {\n    return body;\n}",
    ),
    (
        "test",
        "JUnit @Test method",
        "@Test\npublic void shouldWork() {\n    \n}",
    ),
];

const SPRING_AND_JAVA_ANNOTATIONS: &[(&str, &str, &str)] = &[
    ("SpringBootApplication", "Spring Boot entrypoint", "Marks the main Spring Boot application bootstrap class."),
    ("RestController", "Spring Web MVC", "Marks a class as a REST controller returning JSON responses."),
    ("Controller", "Spring Web MVC", "Marks a class as an MVC web controller."),
    ("Service", "Spring Stereotype", "Marks a business-logic service component."),
    ("Repository", "Spring Stereotype", "Marks a data-access repository component."),
    ("Component", "Spring Stereotype", "Marks a generic Spring-managed bean."),
    ("Configuration", "Spring Core", "Declares a Spring @Bean configuration class."),
    ("Bean", "Spring Core", "Indicates that a method produces a Spring-managed bean."),
    ("Autowired", "Spring DI", "Injects a Spring dependency (prefer constructor injection)."),
    ("RequestMapping", "Spring Web", "Maps HTTP requests to handler classes or methods."),
    ("GetMapping", "Spring Web", "Maps HTTP GET requests onto handler methods."),
    ("PostMapping", "Spring Web", "Maps HTTP POST requests onto handler methods."),
    ("PutMapping", "Spring Web", "Maps HTTP PUT requests onto handler methods."),
    ("DeleteMapping", "Spring Web", "Maps HTTP DELETE requests onto handler methods."),
    ("PatchMapping", "Spring Web", "Maps HTTP PATCH requests onto handler methods."),
    ("PathVariable", "Spring Web", "Binds a URI template variable to a method parameter."),
    ("RequestParam", "Spring Web", "Binds a query parameter to a method parameter."),
    ("RequestBody", "Spring Web", "Binds HTTP request JSON body to a parameter."),
    ("Value", "Spring Core", "Injects values from application.yml / properties."),
    ("Transactional", "Spring TX", "Wraps method execution in a database transaction."),
    ("Override", "java.lang.Override", "Indicates a method overrides a superclass declaration."),
    ("Test", "JUnit / QuickTest", "Marks a method as an executable unit test."),
    ("Deprecated", "java.lang.Deprecated", "Marks an element as deprecated."),
];

const JDK_COMMON_TYPES: &[(&str, &str, &str)] = &[
    ("String", "java.lang.String", "Immutable UTF-16 character sequence."),
    ("Integer", "java.lang.Integer", "Wrapper class for primitive int."),
    ("Long", "java.lang.Long", "Wrapper class for primitive long."),
    ("Double", "java.lang.Double", "Wrapper class for primitive double."),
    ("Boolean", "java.lang.Boolean", "Wrapper class for primitive boolean."),
    ("Object", "java.lang.Object", "Root of the Java class hierarchy."),
    ("System", "java.lang.System", "Standard I/O, environment variables, and JVM utilities."),
    ("StringBuilder", "java.lang.StringBuilder", "Mutable sequence of characters."),
    ("List", "java.util.List", "Ordered collection (sequence) interface."),
    ("ArrayList", "java.util.ArrayList", "Resizable-array implementation of List."),
    ("Map", "java.util.Map", "Key-value mapping interface."),
    ("HashMap", "java.util.HashMap", "Hash table based Map implementation."),
    ("ConcurrentHashMap", "java.util.concurrent.ConcurrentHashMap", "Thread-safe high-concurrency hash map."),
    ("Set", "java.util.Set", "Collection containing no duplicate elements."),
    ("HashSet", "java.util.HashSet", "Hash table backed Set implementation."),
    ("Optional", "java.util.Optional", "Container object which may or may not contain a non-null value."),
    ("Objects", "java.util.Objects", "Null-safe utility methods for operating on objects."),
    ("Collections", "java.util.Collections", "Static utility methods operating on collections."),
    ("Arrays", "java.util.Arrays", "Static methods for manipulating arrays."),
    ("UUID", "java.util.UUID", "Immutable universally unique identifier (UUID)."),
    ("Stream", "java.util.stream.Stream", "Sequence of elements supporting sequential and parallel aggregate operations."),
    ("Collectors", "java.util.stream.Collectors", "Implementations of Collector for common stream reductions."),
    ("CompletableFuture", "java.util.concurrent.CompletableFuture", "Asynchronous computation stage."),
    ("LocalDate", "java.time.LocalDate", "ISO-8601 date without time-zone."),
    ("LocalDateTime", "java.time.LocalDateTime", "ISO-8601 date-time without time-zone."),
    ("Instant", "java.time.Instant", "Instantaneous point on the UTC time-line."),
    ("BigDecimal", "java.math.BigDecimal", "Immutable arbitrary-precision signed decimal number."),
    ("Path", "java.nio.file.Path", "Filesystem path representation."),
    ("Files", "java.nio.file.Files", "Static methods for file and directory operations."),
];

const JDK_MEMBERS: &[(&str, &str, &str, &str)] = &[
    ("System", "out", "PrintStream out", "Standard output stream."),
    ("System", "err", "PrintStream err", "Standard error stream."),
    ("System", "currentTimeMillis", "long currentTimeMillis()", "Current time in milliseconds since epoch."),
    ("System", "getenv", "String getenv(String name)", "Gets the value of an environment variable."),
    ("String", "length", "int length()", "Returns the length of this string."),
    ("String", "isEmpty", "boolean isEmpty()", "Returns true if length() is 0."),
    ("String", "isBlank", "boolean isBlank()", "Returns true if empty or whitespace only."),
    ("String", "trim", "String trim()", "Removes leading and trailing whitespace."),
    ("String", "toLowerCase", "String toLowerCase()", "Converts all characters to lowercase."),
    ("String", "toUpperCase", "String toUpperCase()", "Converts all characters to uppercase."),
    ("String", "contains", "boolean contains(CharSequence s)", "Returns true if this string contains s."),
    ("String", "split", "String[] split(String regex)", "Splits this string around matches of regex."),
    ("String", "format", "static String format(String fmt, Object... args)", "Formats a string."),
    ("List", "add", "boolean add(E e)", "Appends element to list."),
    ("List", "get", "E get(int index)", "Returns element at index."),
    ("List", "size", "int size()", "Returns number of elements."),
    ("List", "stream", "Stream<E> stream()", "Returns a sequential Stream."),
    ("List", "isEmpty", "boolean isEmpty()", "Returns true if list contains no elements."),
    ("List", "of", "static List<E> of(E... elements)", "Returns an unmodifiable list."),
    ("Map", "put", "V put(K key, V value)", "Associates value with key."),
    ("Map", "get", "V get(Object key)", "Returns value mapped to key or null."),
    ("Map", "getOrDefault", "V getOrDefault(Object key, V defaultValue)", "Returns value or default."),
    ("Map", "containsKey", "boolean containsKey(Object key)", "Checks whether key exists."),
    ("Map", "values", "Collection<V> values()", "Returns a Collection view of values."),
    ("Optional", "of", "static Optional<T> of(T value)", "Creates an Optional with non-null value."),
    ("Optional", "ofNullable", "static Optional<T> ofNullable(T value)", "Creates an Optional allowing null."),
    ("Optional", "orElse", "T orElse(T other)", "Returns value if present, otherwise other."),
    ("Optional", "orElseThrow", "T orElseThrow()", "Returns value or throws NoSuchElementException."),
    ("Optional", "map", "Optional<U> map(Function<T, U> mapper)", "Transforms the value if present."),
    ("Optional", "isPresent", "boolean isPresent()", "Returns true if a value is present."),
    ("Stream", "filter", "Stream<T> filter(Predicate<T> predicate)", "Keeps elements matching predicate."),
    ("Stream", "map", "Stream<R> map(Function<T, R> mapper)", "Maps each element."),
    ("Stream", "toList", "List<T> toList()", "Collects elements into an unmodifiable List."),
    ("Stream", "collect", "R collect(Collector collector)", "Performs a mutable reduction."),
    ("Object", "toString", "String toString()", "Returns string representation."),
    ("Object", "equals", "boolean equals(Object obj)", "Indicates whether some other object is equal."),
    ("Object", "hashCode", "int hashCode()", "Returns hash code value."),
];
