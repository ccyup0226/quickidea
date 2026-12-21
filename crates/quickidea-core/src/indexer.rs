use crate::models::{
    Diagnostic, IndexStats, IndexedSymbol, SearchEverywhereItem, SpringBean, SpringEndpoint,
    SymbolKind, TodoItem,
};
use crate::workspace::{
    detect_language, list_workspace_files, should_skip_index_file, to_rel_path,
};
use regex::Regex;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Instant;
use tree_sitter::{Language, Node, Parser};

#[derive(Debug, Clone, Default)]
pub struct FileIndexData {
    pub path: String,
    pub language: String,
    pub package_name: Option<String>,
    pub imports: Vec<(String, usize)>, // (import_fqn, 1-based line)
    pub symbols: Vec<IndexedSymbol>,
    pub endpoints: Vec<SpringEndpoint>,
    pub beans: Vec<SpringBean>,
    pub todos: Vec<TodoItem>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Default)]
pub struct WorkspaceIndex {
    pub files: HashMap<String, FileIndexData>,
    pub all_files: Vec<String>,
    pub index_duration_ms: u64,
}

impl WorkspaceIndex {
    pub fn build(root: &Path) -> Self {
        let start = Instant::now();
        let disk_files = list_workspace_files(root);
        let mut all_files: Vec<String> = Vec::with_capacity(disk_files.len());
        let mut work_items: Vec<(String, String, std::path::PathBuf)> = Vec::new();

        for path in disk_files {
            let rel = to_rel_path(root, &path);
            all_files.push(rel.clone());
            if should_skip_index_file(&path) {
                continue;
            }
            if let Some(lang) = detect_language(&path) {
                work_items.push((rel, lang, path));
            }
        }
        all_files.sort();

        // Parallel multi-core AST indexing across available CPU cores (zero extra crate deps!)
        let workers = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8)
            .min(work_items.len().max(1));

        let mut files = HashMap::with_capacity(work_items.len());
        if workers <= 1 || work_items.len() < 16 {
            for (rel, lang, path) in work_items {
                if let Ok(meta) = fs::metadata(&path) {
                    if meta.len() > 512_000 {
                        continue;
                    }
                }
                if let Ok(source) = fs::read_to_string(&path) {
                    let data = index_source_file(&rel, &lang, &source);
                    files.insert(rel, data);
                }
            }
        } else {
            let chunk_size = work_items.len().div_ceil(workers);
            let chunks: Vec<Vec<(String, FileIndexData)>> = std::thread::scope(|s| {
                let handles: Vec<_> = work_items
                    .chunks(chunk_size)
                    .map(|slice| {
                        s.spawn(move || {
                            let mut local = Vec::with_capacity(slice.len());
                            for (rel, lang, path) in slice {
                                if let Ok(meta) = fs::metadata(path) {
                                    if meta.len() > 512_000 {
                                        continue;
                                    }
                                }
                                if let Ok(source) = fs::read_to_string(path) {
                                    let data = index_source_file(rel, lang, &source);
                                    local.push((rel.clone(), data));
                                }
                            }
                            local
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .filter_map(|h| h.join().ok())
                    .collect()
            });
            for chunk in chunks {
                for (rel, data) in chunk {
                    files.insert(rel, data);
                }
            }
        }

        WorkspaceIndex {
            files,
            all_files,
            index_duration_ms: start.elapsed().as_millis() as u64,
        }
    }

    pub fn reindex_file(&mut self, rel: &str, lang: &str, source: &str) {
        let data = index_source_file(rel, lang, source);
        self.files.insert(rel.to_string(), data);
        if !self.all_files.iter().any(|f| f == rel) {
            self.all_files.push(rel.to_string());
            self.all_files.sort();
        }
    }

    pub fn remove_file(&mut self, rel: &str) {
        self.files.remove(rel);
        self.all_files.retain(|f| f != rel);
    }

    pub fn all_symbols(&self) -> Vec<IndexedSymbol> {
        let mut out = Vec::new();
        for f in self.files.values() {
            out.extend(f.symbols.iter().cloned());
        }
        out.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.line.cmp(&b.line)));
        out
    }

    pub fn file_symbols(&self, rel: &str) -> Vec<IndexedSymbol> {
        self.files
            .get(rel)
            .map(|f| f.symbols.clone())
            .unwrap_or_default()
    }

    pub fn all_endpoints(&self) -> Vec<SpringEndpoint> {
        let mut out = Vec::new();
        for f in self.files.values() {
            out.extend(f.endpoints.iter().cloned());
        }
        out.sort_by(|a, b| a.url_path.cmp(&b.url_path).then_with(|| a.http_method.cmp(&b.http_method)));
        out
    }

    pub fn all_beans(&self) -> Vec<SpringBean> {
        let mut out = Vec::new();
        for f in self.files.values() {
            out.extend(f.beans.iter().cloned());
        }
        out.sort_by(|a, b| a.class_name.cmp(&b.class_name));
        out
    }

    pub fn all_todos(&self) -> Vec<TodoItem> {
        let mut out = Vec::new();
        for f in self.files.values() {
            out.extend(f.todos.iter().cloned());
        }
        out.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.line.cmp(&b.line)));
        out
    }

    pub fn all_cached_diagnostics(&self) -> Vec<Diagnostic> {
        let mut out = Vec::new();
        for f in self.files.values() {
            out.extend(f.diagnostics.iter().cloned());
            if out.len() >= 500 {
                break;
            }
        }
        out.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.line.cmp(&b.line)));
        out
    }

    pub fn stats(&self) -> IndexStats {
        self.stats_with_flag(false)
    }

    pub fn stats_with_flag(&self, indexing: bool) -> IndexStats {
        let symbols_indexed: usize = self.files.values().map(|f| f.symbols.len()).sum();
        let endpoints_found: usize = self.files.values().map(|f| f.endpoints.len()).sum();
        let beans_found: usize = self.files.values().map(|f| f.beans.len()).sum();
        let todos_found: usize = self.files.values().map(|f| f.todos.len()).sum();
        IndexStats {
            files_indexed: self.all_files.len(),
            symbols_indexed,
            endpoints_found,
            beans_found,
            todos_found,
            index_duration_ms: self.index_duration_ms,
            indexing,
        }
    }

    /// Blazing-fast IntelliJ Search Everywhere (Double Shift) across Classes, Files, Symbols,
    /// Spring Endpoints, and built-in IDE Actions.
    pub fn search_everywhere(&self, query: &str, scope: &str, limit: usize) -> Vec<SearchEverywhereItem> {
        let q = query.trim();
        let mut results: Vec<SearchEverywhereItem> = Vec::new();

        // 1. Classes / Types
        if scope == "all" || scope == "classes" {
            for f in self.files.values() {
                for sym in &f.symbols {
                    if matches!(
                        sym.kind,
                        SymbolKind::Class
                            | SymbolKind::Interface
                            | SymbolKind::Enum
                            | SymbolKind::Record
                            | SymbolKind::Struct
                            | SymbolKind::Trait
                    ) {
                        if let Some(score) = fuzzy_score(q, &sym.name, &sym.qualified_name) {
                            results.push(SearchEverywhereItem {
                                category: "class".to_string(),
                                title: sym.name.clone(),
                                subtitle: sym
                                    .package_name
                                    .clone()
                                    .filter(|p| !p.is_empty())
                                    .unwrap_or_else(|| sym.path.clone()),
                                path: Some(sym.path.clone()),
                                line: Some(sym.line),
                                col: Some(sym.col),
                                badge: format!("{:?}", sym.kind),
                                score: score + 30,
                                action_id: None,
                            });
                        }
                    }
                }
            }
        }

        // 2. Spring Endpoints
        if scope == "all" || scope == "endpoints" {
            for ep in self.all_endpoints() {
                let combined = format!("{} {} {}", ep.http_method, ep.url_path, ep.handler_method);
                if let Some(score) = fuzzy_score(q, &ep.url_path, &combined) {
                    results.push(SearchEverywhereItem {
                        category: "endpoint".to_string(),
                        title: format!("{} {}", ep.http_method, ep.url_path),
                        subtitle: format!("{}.{}()", ep.handler_class, ep.handler_method),
                        path: Some(ep.file_path.clone()),
                        line: Some(ep.line),
                        col: Some(1),
                        badge: ep.http_method.clone(),
                        score: score + 25,
                        action_id: None,
                    });
                }
            }
        }

        // 3. Files
        if scope == "all" || scope == "files" {
            for path in &self.all_files {
                let file_name = Path::new(path)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| path.clone());
                if let Some(score) = fuzzy_score(q, &file_name, path) {
                    results.push(SearchEverywhereItem {
                        category: "file".to_string(),
                        title: file_name,
                        subtitle: path.clone(),
                        path: Some(path.clone()),
                        line: Some(1),
                        col: Some(1),
                        badge: "File".to_string(),
                        score: score + 15,
                        action_id: None,
                    });
                }
            }
        }

        // 4. Symbols (methods, fields, functions)
        if scope == "all" || scope == "symbols" {
            for f in self.files.values() {
                for sym in &f.symbols {
                    if matches!(
                        sym.kind,
                        SymbolKind::Method
                            | SymbolKind::Constructor
                            | SymbolKind::Field
                            | SymbolKind::Function
                    ) {
                        if let Some(score) = fuzzy_score(q, &sym.name, &sym.qualified_name) {
                            results.push(SearchEverywhereItem {
                                category: "symbol".to_string(),
                                title: sym.name.clone(),
                                subtitle: format!(
                                    "{} ({})",
                                    sym.container.as_deref().unwrap_or(""),
                                    sym.path
                                ),
                                path: Some(sym.path.clone()),
                                line: Some(sym.line),
                                col: Some(sym.col),
                                badge: format!("{:?}", sym.kind),
                                score: score + 10,
                                action_id: None,
                            });
                        }
                    }
                }
            }
        }

        // 5. Built-in IDE Actions
        if scope == "all" || scope == "actions" {
            for (id, title, shortcut) in BUILTIN_ACTIONS {
                if let Some(score) = fuzzy_score(q, title, id) {
                    results.push(SearchEverywhereItem {
                        category: "action".to_string(),
                        title: (*title).to_string(),
                        subtitle: (*shortcut).to_string(),
                        path: None,
                        line: None,
                        col: None,
                        badge: "Action".to_string(),
                        score: score + 5,
                        action_id: Some((*id).to_string()),
                    });
                }
            }
        }

        results.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
        results.truncate(limit);
        results
    }
}

const BUILTIN_ACTIONS: &[(&str, &str, &str)] = &[
    ("run.current", "Run Active Configuration", "Shift+F10"),
    ("rebel.reload", "QuickRebel: HotSwap Running Java App (JRebel)", "Ctrl+F10"),
    ("view.rebel", "Toggle QuickRebel Hot Reload Panel", "Alt+6"),
    ("build.project", "Build / Compile Project (javac)", "Ctrl+F9"),
    ("nav.recent_files", "Recent Files & Tool Windows", "Ctrl+E"),
    ("nav.file_structure", "File Structure Popup (Members)", "Ctrl+F12"),
    ("nav.goto_line", "Go to Line:Column", "Ctrl+G"),
    ("nav.back", "Navigate Back", "Ctrl+Alt+Left"),
    ("nav.forward", "Navigate Forward", "Ctrl+Alt+Right"),
    ("nav.last_edit", "Navigate to Last Edit Location", "Ctrl+Shift+Backspace"),
    ("editor.format", "Reformat Code (Built-in)", "Ctrl+Alt+L"),
    ("editor.optimize_imports", "Optimize Imports", "Ctrl+Alt+O"),
    ("editor.rename", "Refactor: Rename Symbol", "Shift+F6"),
    ("editor.generate", "Generate Code (Getter/Setter/Constructor/toString)", "Alt+Insert"),
    ("editor.quick_fix", "Show Context Actions / Quick Fixes", "Alt+Enter"),
    ("search.find_in_files", "Find in Files", "Ctrl+Shift+F"),
    ("view.terminal", "Toggle Built-in Terminal", "Alt+F12"),
    ("view.git", "Toggle Git Tool Window", "Alt+9"),
    ("view.endpoints", "Toggle Spring Endpoints & Beans", "Alt+8"),
    ("view.structure", "Toggle File Structure Outline", "Alt+7"),
    ("view.http", "Open Built-in HTTP Client", "Ctrl+Alt+H"),
    ("view.database", "Open Built-in Database Explorer", "Ctrl+Alt+D"),
    ("view.zero_plugin", "Inspect Zero-Plugin Engine & Toolchains", "Ctrl+Alt+S"),
    ("view.theme", "Switch Theme (JetBrains Dark / Light)", "Ctrl+`"),
    ("file.new_java", "New Java Class / Interface / Record", "Alt+Shift+N"),
    ("workspace.open", "Open Project / Switch Workspace", "Ctrl+Alt+P"),
];

pub fn fuzzy_score(query: &str, primary: &str, secondary: &str) -> Option<i32> {
    if query.is_empty() {
        return Some(10);
    }
    let ql = query.to_lowercase();
    let pl = primary.to_lowercase();
    let sl = secondary.to_lowercase();

    if pl == ql {
        return Some(200);
    }
    if pl.starts_with(&ql) {
        return Some(150 - (pl.len() as i32 - ql.len() as i32).min(40));
    }
    // CamelCase matching (e.g. "PC" -> "ProductController", "QSA" -> "QuickShopApplication")
    let initials: String = primary
        .chars()
        .filter(|c| c.is_uppercase())
        .collect::<String>()
        .to_lowercase();
    if !initials.is_empty() && initials.starts_with(&ql) {
        return Some(140);
    }
    if let Some(pos) = pl.find(&ql) {
        return Some(110 - (pos as i32).min(40));
    }
    if let Some(pos) = sl.find(&ql) {
        return Some(70 - (pos as i32).min(30));
    }
    // Subsequence match on primary
    let mut qi = ql.chars().peekable();
    for ch in pl.chars() {
        if qi.peek() == Some(&ch) {
            qi.next();
        }
    }
    if qi.peek().is_none() {
        return Some(45);
    }
    None
}

pub fn get_tree_sitter_language(lang: &str) -> Option<Language> {
    match lang {
        "java" => Some(tree_sitter_java::LANGUAGE.into()),
        "javascript" | "jsx" => Some(tree_sitter_javascript::LANGUAGE.into()),
        "typescript" => Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()),
        "tsx" => Some(tree_sitter_typescript::LANGUAGE_TSX.into()),
        "python" => Some(tree_sitter_python::LANGUAGE.into()),
        "rust" => Some(tree_sitter_rust::LANGUAGE.into()),
        "go" => Some(tree_sitter_go::LANGUAGE.into()),
        "json" => Some(tree_sitter_json::LANGUAGE.into()),
        _ => None,
    }
}

pub fn index_source_file(rel: &str, lang: &str, source: &str) -> FileIndexData {
    let mut data = FileIndexData {
        path: rel.to_string(),
        language: lang.to_string(),
        ..Default::default()
    };

    // Fast TODO / FIXME scan with ASCII prefilter & OnceLock compiled regex
    extract_todos(rel, source, &mut data.todos);

    // Skip AST parse for JSON during bulk workspace indexing (no symbol table entries)
    if lang == "json" {
        return data;
    }

    let Some(ts_lang) = get_tree_sitter_language(lang) else {
        return data;
    };

    let mut parser = Parser::new();
    if parser.set_language(&ts_lang).is_err() {
        return data;
    }
    let Some(tree) = parser.parse(source, None) else {
        return data;
    };
    let root = tree.root_node();

    if root.has_error() {
        collect_index_syntax_errors(rel, root, &mut data.diagnostics);
    }

    match lang {
        "java" => index_java_ast(rel, source, root, &mut data),
        "typescript" | "tsx" | "javascript" | "jsx" => index_js_ts_ast(rel, lang, source, root, &mut data),
        "python" => index_python_ast(rel, source, root, &mut data),
        "rust" => index_rust_ast(rel, source, root, &mut data),
        "go" => index_go_ast(rel, source, root, &mut data),
        _ => {}
    }

    data
}

fn collect_index_syntax_errors(path: &str, node: Node, diags: &mut Vec<Diagnostic>) {
    if diags.len() >= 12 {
        return;
    }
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
            collect_index_syntax_errors(path, child, diags);
        }
    }
}

fn extract_todos(rel: &str, source: &str, out: &mut Vec<TodoItem>) {
    // Ultra-fast prefilter avoids regex overhead on 95%+ of source files
    if !source.contains("TODO")
        && !source.contains("FIXME")
        && !source.contains("HACK")
        && !source.contains("BUG")
        && !source.contains("todo")
        && !source.contains("fixme")
    {
        return;
    }
    static TODO_RE: OnceLock<Regex> = OnceLock::new();
    let re = TODO_RE.get_or_init(|| {
        Regex::new(r"(?i)(?://|#|/\*+|\*)\s*(TODO|FIXME|HACK|BUG)\b[:\s-]*(.*)").unwrap()
    });
    for (idx, line) in source.lines().enumerate() {
        if let Some(cap) = re.captures(line) {
            let tag = cap[1].to_uppercase();
            let text = cap[2].trim().trim_end_matches("*/").trim().to_string();
            out.push(TodoItem {
                tag,
                text,
                path: rel.to_string(),
                line: idx + 1,
            });
        }
    }
}

fn node_text<'a>(node: Node, src: &'a str) -> &'a str {
    node.utf8_text(src.as_bytes()).unwrap_or("")
}

fn extract_doc_comment(source: &str, start_line_0: usize) -> Option<String> {
    let lines: Vec<&str> = source.lines().collect();
    if start_line_0 == 0 || start_line_0 > lines.len() {
        return None;
    }
    let mut i = start_line_0 as isize - 1;
    // Skip blank lines or annotation lines directly above declaration
    while i >= 0 {
        let t = lines[i as usize].trim();
        if t.is_empty() || t.starts_with('@') {
            i -= 1;
        } else {
            break;
        }
    }
    if i < 0 {
        return None;
    }
    let last = lines[i as usize].trim();
    if last.ends_with("*/") {
        let mut collected = Vec::new();
        while i >= 0 {
            let line = lines[i as usize].trim();
            collected.push(line);
            if line.starts_with("/**") || line.starts_with("/*") {
                break;
            }
            i -= 1;
        }
        collected.reverse();
        let cleaned = collected
            .into_iter()
            .map(|l| {
                l.trim_start_matches("/**")
                    .trim_start_matches("/*")
                    .trim_end_matches("*/")
                    .trim_start_matches('*')
                    .trim()
            })
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
    } else if last.starts_with("//") {
        let mut collected = Vec::new();
        while i >= 0 {
            let line = lines[i as usize].trim();
            if line.starts_with("//") {
                collected.push(line.trim_start_matches("//").trim());
                i -= 1;
            } else {
                break;
            }
        }
        collected.reverse();
        let cleaned = collected.join("\n");
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
    }
    None
}

fn collect_java_annotations(node: Node, src: &str) -> Vec<String> {
    let mut anns = Vec::new();
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.kind() == "modifiers" {
            let mut mcursor = child.walk();
            for mchild in child.children(&mut mcursor) {
                if mchild.kind() == "marker_annotation" || mchild.kind() == "annotation" {
                    anns.push(node_text(mchild, src).trim().to_string());
                }
            }
        }
    }
    anns
}

fn parse_annotation_path(ann: &str) -> String {
    if let Ok(re) = Regex::new(r#""([^"]*)""#) {
        if let Some(cap) = re.captures(ann) {
            return cap[1].to_string();
        }
    }
    String::new()
}

fn join_url_paths(base: &str, sub: &str) -> String {
    let b = base.trim_end_matches('/');
    let s = sub.trim_start_matches('/');
    if b.is_empty() && s.is_empty() {
        "/".to_string()
    } else if s.is_empty() {
        if b.starts_with('/') {
            b.to_string()
        } else {
            format!("/{}", b)
        }
    } else if b.is_empty() {
        format!("/{}", s)
    } else if b.starts_with('/') {
        format!("{}/{}", b, s)
    } else {
        format!("/{}/{}", b, s)
    }
}

fn index_java_ast(rel: &str, src: &str, root: Node, data: &mut FileIndexData) {
    let mut cursor = root.walk();
    for child in root.children(&mut cursor) {
        match child.kind() {
            "package_declaration" => {
                let text = node_text(child, src)
                    .trim()
                    .trim_start_matches("package")
                    .trim_end_matches(';')
                    .trim()
                    .to_string();
                data.package_name = Some(text);
            }
            "import_declaration" => {
                let raw = node_text(child, src)
                    .trim()
                    .trim_start_matches("import")
                    .trim()
                    .trim_start_matches("static")
                    .trim()
                    .trim_end_matches(';')
                    .trim()
                    .to_string();
                data.imports.push((raw, child.start_position().row + 1));
            }
            "class_declaration"
            | "interface_declaration"
            | "enum_declaration"
            | "record_declaration" => {
                visit_java_type(rel, src, child, None, data);
            }
            _ => {}
        }
    }
}

fn visit_java_type(
    rel: &str,
    src: &str,
    node: Node,
    outer_class: Option<&str>,
    data: &mut FileIndexData,
) {
    let kind = match node.kind() {
        "class_declaration" => SymbolKind::Class,
        "interface_declaration" => SymbolKind::Interface,
        "enum_declaration" => SymbolKind::Enum,
        "record_declaration" => SymbolKind::Record,
        _ => return,
    };
    let name = node
        .child_by_field_name("name")
        .map(|n| node_text(n, src).to_string())
        .unwrap_or_default();
    if name.is_empty() {
        return;
    }
    let start = node.start_position();
    let end = node.end_position();
    let annotations = collect_java_annotations(node, src);
    let doc_comment = extract_doc_comment(src, start.row);

    let qualified_name = match (&data.package_name, outer_class) {
        (Some(pkg), Some(outer)) if !pkg.is_empty() => format!("{}.{}.{}", pkg, outer, name),
        (Some(pkg), None) if !pkg.is_empty() => format!("{}.{}", pkg, name),
        (_, Some(outer)) => format!("{}.{}", outer, name),
        _ => name.clone(),
    };

    let first_line = node_text(node, src)
        .lines()
        .find(|l| !l.trim().starts_with('@') && !l.trim().is_empty())
        .unwrap_or("")
        .trim()
        .trim_end_matches('{')
        .trim()
        .to_string();

    data.symbols.push(IndexedSymbol {
        name: name.clone(),
        qualified_name: qualified_name.clone(),
        kind,
        path: rel.to_string(),
        line: start.row + 1,
        col: start.column + 1,
        end_line: end.row + 1,
        signature: first_line,
        container: outer_class.map(|s| s.to_string()),
        package_name: data.package_name.clone(),
        annotations: annotations.clone(),
        doc_comment,
        language: "java".to_string(),
        is_main: false,
        is_test: false,
    });

    // Check Spring stereotypes -> register SpringBean
    let mut base_url = String::new();
    let mut is_controller = false;
    for ann in &annotations {
        for stereo in [
            "@RestController",
            "@Controller",
            "@Service",
            "@Repository",
            "@Component",
            "@Configuration",
            "@SpringBootApplication",
        ] {
            if ann.starts_with(stereo) {
                if stereo == "@RestController" || stereo == "@Controller" {
                    is_controller = true;
                }
                let bean_name = {
                    let mut chars = name.chars();
                    match chars.next() {
                        Some(c) => format!("{}{}", c.to_lowercase(), chars.as_str()),
                        None => name.clone(),
                    }
                };
                data.beans.push(SpringBean {
                    name: bean_name,
                    class_name: name.clone(),
                    stereotype: stereo.trim_start_matches('@').to_string(),
                    file_path: rel.to_string(),
                    line: start.row + 1,
                });
            }
        }
        if ann.starts_with("@RequestMapping") {
            base_url = parse_annotation_path(ann);
        }
    }

    // Visit class body members
    if let Some(body) = node.child_by_field_name("body") {
        let mut cursor = body.walk();
        for member in body.children(&mut cursor) {
            match member.kind() {
                "method_declaration" | "constructor_declaration" => {
                    let m_name = member
                        .child_by_field_name("name")
                        .map(|n| node_text(n, src).to_string())
                        .unwrap_or_default();
                    if m_name.is_empty() {
                        continue;
                    }
                    let m_start = member.start_position();
                    let m_end = member.end_position();
                    let m_anns = collect_java_annotations(member, src);
                    let m_doc = extract_doc_comment(src, m_start.row);
                    let m_params = member
                        .child_by_field_name("parameters")
                        .map(|n| node_text(n, src).to_string())
                        .unwrap_or_else(|| "()".to_string());
                    let m_ret = member
                        .child_by_field_name("type")
                        .map(|n| node_text(n, src).to_string())
                        .unwrap_or_default();
                    let sig = if m_ret.is_empty() {
                        format!("{}{}", m_name, m_params)
                    } else {
                        format!("{} {}{}", m_ret, m_name, m_params)
                    };
                    let raw_text = node_text(member, src);
                    let is_main = m_name == "main"
                        && raw_text.contains("static")
                        && raw_text.contains("String");
                    let is_test = m_anns.iter().any(|a| a.starts_with("@Test"));

                    data.symbols.push(IndexedSymbol {
                        name: m_name.clone(),
                        qualified_name: format!("{}.{}", qualified_name, m_name),
                        kind: if member.kind() == "constructor_declaration" {
                            SymbolKind::Constructor
                        } else {
                            SymbolKind::Method
                        },
                        path: rel.to_string(),
                        line: m_start.row + 1,
                        col: m_start.column + 1,
                        end_line: m_end.row + 1,
                        signature: sig,
                        container: Some(name.clone()),
                        package_name: data.package_name.clone(),
                        annotations: m_anns.clone(),
                        doc_comment: m_doc,
                        language: "java".to_string(),
                        is_main,
                        is_test,
                    });

                    // Discover Spring HTTP endpoints!
                    for ann in &m_anns {
                        let http_method = if ann.starts_with("@GetMapping") {
                            Some("GET")
                        } else if ann.starts_with("@PostMapping") {
                            Some("POST")
                        } else if ann.starts_with("@PutMapping") {
                            Some("PUT")
                        } else if ann.starts_with("@DeleteMapping") {
                            Some("DELETE")
                        } else if ann.starts_with("@PatchMapping") {
                            Some("PATCH")
                        } else if ann.starts_with("@RequestMapping") && is_controller {
                            if ann.contains("POST") {
                                Some("POST")
                            } else if ann.contains("PUT") {
                                Some("PUT")
                            } else if ann.contains("DELETE") {
                                Some("DELETE")
                            } else {
                                Some("GET")
                            }
                        } else {
                            None
                        };

                        if let Some(verb) = http_method {
                            let sub_path = parse_annotation_path(ann);
                            let full_url = join_url_paths(&base_url, &sub_path);
                            let sample_body = if verb == "POST" || verb == "PUT" || verb == "PATCH" {
                                Some("{\n  \"name\": \"QuickIDEA Mechanical Keyboard\",\n  \"category\": \"Hardware\",\n  \"price\": 129.99,\n  \"stock\": 42\n}".to_string())
                            } else {
                                None
                            };
                            data.endpoints.push(SpringEndpoint {
                                http_method: verb.to_string(),
                                url_path: full_url,
                                handler_class: name.clone(),
                                handler_method: m_name.clone(),
                                file_path: rel.to_string(),
                                line: m_start.row + 1,
                                sample_body,
                            });
                        }
                    }
                }
                "field_declaration" => {
                    let f_type = member
                        .child_by_field_name("type")
                        .map(|n| node_text(n, src).to_string())
                        .unwrap_or_default();
                    let f_anns = collect_java_annotations(member, src);
                    let mut fc = member.walk();
                    for fchild in member.children(&mut fc) {
                        if fchild.kind() == "variable_declarator" {
                            if let Some(id_node) = fchild.child_by_field_name("name") {
                                let fname = node_text(id_node, src).to_string();
                                let fs = id_node.start_position();
                                data.symbols.push(IndexedSymbol {
                                    name: fname.clone(),
                                    qualified_name: format!("{}.{}", qualified_name, fname),
                                    kind: SymbolKind::Field,
                                    path: rel.to_string(),
                                    line: fs.row + 1,
                                    col: fs.column + 1,
                                    end_line: member.end_position().row + 1,
                                    signature: format!("{} {}", f_type, fname),
                                    container: Some(name.clone()),
                                    package_name: data.package_name.clone(),
                                    annotations: f_anns.clone(),
                                    doc_comment: None,
                                    language: "java".to_string(),
                                    is_main: false,
                                    is_test: false,
                                });
                            }
                        }
                    }
                }
                "class_declaration"
                | "interface_declaration"
                | "enum_declaration"
                | "record_declaration" => {
                    visit_java_type(rel, src, member, Some(&name), data);
                }
                _ => {}
            }
        }
    }
}

fn index_js_ts_ast(rel: &str, lang: &str, src: &str, node: Node, data: &mut FileIndexData) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        match child.kind() {
            "class_declaration" => {
                if let Some(n) = child.child_by_field_name("name") {
                    let name = node_text(n, src).to_string();
                    data.symbols.push(IndexedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: SymbolKind::Class,
                        path: rel.to_string(),
                        line: child.start_position().row + 1,
                        col: child.start_position().column + 1,
                        end_line: child.end_position().row + 1,
                        signature: format!("class {}", node_text(n, src)),
                        container: None,
                        package_name: None,
                        annotations: vec![],
                        doc_comment: extract_doc_comment(src, child.start_position().row),
                        language: lang.to_string(),
                        is_main: false,
                        is_test: false,
                    });
                }
            }
            "interface_declaration" => {
                if let Some(n) = child.child_by_field_name("name") {
                    let name = node_text(n, src).to_string();
                    data.symbols.push(IndexedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: SymbolKind::Interface,
                        path: rel.to_string(),
                        line: child.start_position().row + 1,
                        col: child.start_position().column + 1,
                        end_line: child.end_position().row + 1,
                        signature: format!("interface {}", node_text(n, src)),
                        container: None,
                        package_name: None,
                        annotations: vec![],
                        doc_comment: extract_doc_comment(src, child.start_position().row),
                        language: lang.to_string(),
                        is_main: false,
                        is_test: false,
                    });
                }
            }
            "function_declaration" | "method_definition" => {
                if let Some(n) = child.child_by_field_name("name") {
                    let name = node_text(n, src).to_string();
                    data.symbols.push(IndexedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: SymbolKind::Function,
                        path: rel.to_string(),
                        line: child.start_position().row + 1,
                        col: child.start_position().column + 1,
                        end_line: child.end_position().row + 1,
                        signature: format!("function {}()", node_text(n, src)),
                        container: None,
                        package_name: None,
                        annotations: vec![],
                        doc_comment: extract_doc_comment(src, child.start_position().row),
                        language: lang.to_string(),
                        is_main: false,
                        is_test: false,
                    });
                }
            }
            _ => {}
        }
        if child.child_count() > 0 {
            index_js_ts_ast(rel, lang, src, child, data);
        }
    }
}

fn index_python_ast(rel: &str, src: &str, node: Node, data: &mut FileIndexData) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        match child.kind() {
            "class_definition" => {
                if let Some(n) = child.child_by_field_name("name") {
                    let name = node_text(n, src).to_string();
                    data.symbols.push(IndexedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: SymbolKind::Class,
                        path: rel.to_string(),
                        line: child.start_position().row + 1,
                        col: child.start_position().column + 1,
                        end_line: child.end_position().row + 1,
                        signature: format!("class {}", node_text(n, src)),
                        container: None,
                        package_name: None,
                        annotations: vec![],
                        doc_comment: None,
                        language: "python".to_string(),
                        is_main: false,
                        is_test: false,
                    });
                }
            }
            "function_definition" => {
                if let Some(n) = child.child_by_field_name("name") {
                    let name = node_text(n, src).to_string();
                    let is_test = name.starts_with("test_");
                    data.symbols.push(IndexedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: SymbolKind::Function,
                        path: rel.to_string(),
                        line: child.start_position().row + 1,
                        col: child.start_position().column + 1,
                        end_line: child.end_position().row + 1,
                        signature: format!("def {}()", node_text(n, src)),
                        container: None,
                        package_name: None,
                        annotations: vec![],
                        doc_comment: None,
                        language: "python".to_string(),
                        is_main: false,
                        is_test,
                    });
                }
            }
            _ => {}
        }
        if child.child_count() > 0 {
            index_python_ast(rel, src, child, data);
        }
    }
}

fn index_rust_ast(rel: &str, src: &str, node: Node, data: &mut FileIndexData) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        let kind = match child.kind() {
            "struct_item" => Some(SymbolKind::Struct),
            "enum_item" => Some(SymbolKind::Enum),
            "trait_item" => Some(SymbolKind::Trait),
            "function_item" => Some(SymbolKind::Function),
            _ => None,
        };
        if let Some(sk) = kind {
            if let Some(n) = child.child_by_field_name("name") {
                let name = node_text(n, src).to_string();
                let is_main = name == "main";
                data.symbols.push(IndexedSymbol {
                    name: name.clone(),
                    qualified_name: name,
                    kind: sk,
                    path: rel.to_string(),
                    line: child.start_position().row + 1,
                    col: child.start_position().column + 1,
                    end_line: child.end_position().row + 1,
                    signature: node_text(child, src)
                        .lines()
                        .next()
                        .unwrap_or("")
                        .trim_end_matches('{')
                        .trim()
                        .to_string(),
                    container: None,
                    package_name: None,
                    annotations: vec![],
                    doc_comment: extract_doc_comment(src, child.start_position().row),
                    language: "rust".to_string(),
                    is_main,
                    is_test: false,
                });
            }
        }
        if child.child_count() > 0 {
            index_rust_ast(rel, src, child, data);
        }
    }
}

fn index_go_ast(rel: &str, src: &str, node: Node, data: &mut FileIndexData) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        match child.kind() {
            "function_declaration" | "method_declaration" => {
                if let Some(n) = child.child_by_field_name("name") {
                    let name = node_text(n, src).to_string();
                    let is_main = name == "main";
                    let is_test = name.starts_with("Test");
                    data.symbols.push(IndexedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: SymbolKind::Function,
                        path: rel.to_string(),
                        line: child.start_position().row + 1,
                        col: child.start_position().column + 1,
                        end_line: child.end_position().row + 1,
                        signature: format!("func {}()", node_text(n, src)),
                        container: None,
                        package_name: None,
                        annotations: vec![],
                        doc_comment: extract_doc_comment(src, child.start_position().row),
                        language: "go".to_string(),
                        is_main,
                        is_test,
                    });
                }
            }
            "type_spec" => {
                if let Some(n) = child.child_by_field_name("name") {
                    let name = node_text(n, src).to_string();
                    data.symbols.push(IndexedSymbol {
                        name: name.clone(),
                        qualified_name: name,
                        kind: SymbolKind::Struct,
                        path: rel.to_string(),
                        line: child.start_position().row + 1,
                        col: child.start_position().column + 1,
                        end_line: child.end_position().row + 1,
                        signature: format!("type {}", node_text(n, src)),
                        container: None,
                        package_name: None,
                        annotations: vec![],
                        doc_comment: None,
                        language: "go".to_string(),
                        is_main: false,
                        is_test: false,
                    });
                }
            }
            _ => {}
        }
        if child.child_count() > 0 {
            index_go_ast(rel, src, child, data);
        }
    }
}
