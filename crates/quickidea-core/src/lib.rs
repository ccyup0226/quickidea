pub mod database;
pub mod git;
pub mod hot_reload;
pub mod http_client;
pub mod indexer;
pub mod intelligence;
pub mod lsp_bridge;
pub mod metrics;
pub mod models;
pub mod project;
pub mod runner;
pub mod terminal;
pub mod workspace;

use anyhow::{anyhow, Result};
use indexer::WorkspaceIndex;
use metrics::MetricsCollector;
use models::*;
use runner::RunManager;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use terminal::TerminalManager;
use tokio::sync::RwLock;

/// Unified facade for the QuickIDEA zero-plugin Rust engine.
/// Shared directly by both `quickidea-server` (CLI / Web / Remote) and `src-tauri` (Native Desktop).
pub struct QuickIdeaEngine {
    root: RwLock<PathBuf>,
    index: Arc<RwLock<WorkspaceIndex>>,
    indexing: Arc<AtomicBool>,
    index_gen: Arc<AtomicU64>,
    pub runner: Arc<RunManager>,
    pub terminal: Arc<TerminalManager>,
    pub metrics: MetricsCollector,
}

fn normalize_root(path: PathBuf) -> PathBuf {
    let canonical = path.canonicalize().unwrap_or(path);
    #[cfg(windows)]
    {
        let s = canonical.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    canonical
}

impl QuickIdeaEngine {
    pub fn new(workspace_root: PathBuf) -> Result<Self> {
        let canonical = normalize_root(workspace_root);
        let index = WorkspaceIndex::build(&canonical);
        Ok(Self {
            root: RwLock::new(canonical),
            index: Arc::new(RwLock::new(index)),
            indexing: Arc::new(AtomicBool::new(false)),
            index_gen: Arc::new(AtomicU64::new(1)),
            runner: Arc::new(RunManager::new()),
            terminal: Arc::new(TerminalManager::new()),
            metrics: MetricsCollector::new(),
        })
    }

    pub async fn workspace_root(&self) -> PathBuf {
        self.root.read().await.clone()
    }

    pub fn is_indexing(&self) -> bool {
        self.indexing.load(Ordering::Relaxed)
    }

    fn spawn_background_index(&self, canonical: PathBuf) {
        let gen = self.index_gen.fetch_add(1, Ordering::SeqCst) + 1;
        self.indexing.store(true, Ordering::SeqCst);
        let index_arc = Arc::clone(&self.index);
        let indexing_arc = Arc::clone(&self.indexing);
        let gen_arc = Arc::clone(&self.index_gen);

        tokio::spawn(async move {
            let built = tokio::task::spawn_blocking(move || WorkspaceIndex::build(&canonical)).await;
            if let Ok(new_index) = built {
                if gen_arc.load(Ordering::SeqCst) == gen {
                    *index_arc.write().await = new_index;
                    indexing_arc.store(false, Ordering::SeqCst);
                }
            } else if gen_arc.load(Ordering::SeqCst) == gen {
                indexing_arc.store(false, Ordering::SeqCst);
            }
        });
    }

    /// Instant workspace switch (< 30ms UI response): updates root immediately and runs parallel AST indexing in background.
    pub async fn switch_workspace(&self, new_root: PathBuf) -> Result<ProjectProfile> {
        if !new_root.is_dir() {
            return Err(anyhow!("Workspace directory does not exist: {}", new_root.display()));
        }
        let canonical = normalize_root(new_root);
        *self.root.write().await = canonical.clone();
        *self.index.write().await = WorkspaceIndex::default();
        self.spawn_background_index(canonical);
        Ok(self.project_profile().await)
    }

    pub async fn reindex_all(&self) -> IndexStats {
        let root = self.root.read().await.clone();
        let gen = self.index_gen.fetch_add(1, Ordering::SeqCst) + 1;
        self.indexing.store(true, Ordering::SeqCst);
        let built = tokio::task::spawn_blocking(move || WorkspaceIndex::build(&root)).await;
        if let Ok(new_index) = built {
            let stats = new_index.stats_with_flag(false);
            if self.index_gen.load(Ordering::SeqCst) == gen {
                *self.index.write().await = new_index;
                self.indexing.store(false, Ordering::SeqCst);
            }
            stats
        } else {
            self.indexing.store(false, Ordering::SeqCst);
            self.index.read().await.stats_with_flag(false)
        }
    }

    pub async fn project_profile(&self) -> ProjectProfile {
        let root = self.root.read().await.clone();
        let indexing = self.is_indexing();
        let (symbols, stats) = {
            let index = self.index.read().await;
            (index.all_symbols(), index.stats_with_flag(indexing))
        };
        tokio::task::spawn_blocking(move || project::analyze_project(&root, &symbols, stats))
            .await
            .unwrap_or_else(|_| project::analyze_project(Path::new("."), &[], IndexStats {
                files_indexed: 0,
                symbols_indexed: 0,
                endpoints_found: 0,
                beans_found: 0,
                todos_found: 0,
                index_duration_ms: 0,
                indexing,
            }))
    }

    pub async fn file_tree(&self, compact_packages: bool) -> Result<FileNode> {
        let root = self.root.read().await.clone();
        tokio::task::spawn_blocking(move || {
            // Do not block tree rendering on spawning `git status`; frontend overlays git badges asynchronously!
            let empty_git = HashMap::new();
            workspace::build_file_tree(&root, &empty_git, compact_packages)
        })
        .await
        .map_err(|e| anyhow!("Tree task join error: {}", e))?
    }

    pub async fn discover_databases(&self) -> Vec<String> {
        let index = self.index.read().await;
        if !index.all_files.is_empty() {
            return index
                .all_files
                .iter()
                .filter(|rel| {
                    let lower = rel.to_lowercase();
                    lower.ends_with(".db") || lower.ends_with(".sqlite") || lower.ends_with(".sqlite3")
                })
                .cloned()
                .collect();
        }
        drop(index);
        let root = self.root.read().await.clone();
        tokio::task::spawn_blocking(move || database::discover_sqlite_databases_shallow(&root))
            .await
            .unwrap_or_default()
    }

    pub async fn read_file(&self, rel: &str) -> Result<String> {
        let root = self.root.read().await.clone();
        workspace::read_file_content(&root, rel)
    }

    pub async fn write_file(
        &self,
        rel: &str,
        content: &str,
    ) -> Result<(Vec<Diagnostic>, Option<HotReloadRecord>)> {
        let root = self.root.read().await.clone();
        workspace::write_file_content(&root, rel, content)?;
        let lang = workspace::detect_language(Path::new(rel)).unwrap_or_default();
        let (diags, idx_snap) = {
            let mut index = self.index.write().await;
            index.reindex_file(rel, &lang, content);
            let d = intelligence::diagnose_file(&index, rel, &lang, content);
            (d, index.clone())
        };

        // QuickRebel built-in Auto-HotSwap on Ctrl+S when a Java app is running!
        let mut hot_reload = None;
        let is_hot_target = (rel.ends_with(".java") && !rel.contains("src/test/"))
            || rel.contains("src/main/resources/");
        if is_hot_target {
            let st = self.runner.rebel_status().await;
            if st.config.enabled && st.config.auto_reload_on_save && st.agent_attached {
                if let Ok(rec) = self
                    .runner
                    .trigger_hot_reload(root, Some(rel.to_string()), idx_snap)
                    .await
                {
                    hot_reload = Some(rec);
                }
            }
        }

        Ok((diags, hot_reload))
    }

    pub async fn rebel_status(&self) -> HotReloadStatus {
        self.runner.rebel_status().await
    }

    pub async fn set_rebel_config(&self, cfg: HotReloadConfig) -> HotReloadStatus {
        self.runner.set_rebel_config(cfg).await
    }

    pub async fn clear_rebel_history(&self) -> HotReloadStatus {
        self.runner.clear_rebel_history().await
    }

    pub async fn trigger_hot_reload(&self, path: Option<String>) -> Result<HotReloadRecord> {
        let root = self.root.read().await.clone();
        let idx = self.index.read().await.clone();
        self.runner.trigger_hot_reload(root, path, idx).await
    }

    pub async fn create_entry(
        &self,
        rel: &str,
        is_dir: bool,
        java_template: Option<&str>,
    ) -> Result<String> {
        let root = self.root.read().await.clone();
        let content = workspace::create_entry(&root, rel, is_dir, java_template)?;
        if !is_dir {
            let lang = workspace::detect_language(Path::new(rel)).unwrap_or_default();
            self.index.write().await.reindex_file(rel, &lang, &content);
        }
        Ok(content)
    }

    pub async fn rename_entry(&self, old_rel: &str, new_rel: &str) -> Result<()> {
        let root = self.root.read().await.clone();
        workspace::rename_entry(&root, old_rel, new_rel)?;
        let _ = self.reindex_all().await;
        Ok(())
    }

    pub async fn delete_entry(&self, rel: &str) -> Result<()> {
        let root = self.root.read().await.clone();
        workspace::delete_entry(&root, rel)?;
        self.index.write().await.remove_file(rel);
        Ok(())
    }

    pub async fn search_everywhere(&self, query: &str, scope: &str) -> Vec<SearchEverywhereItem> {
        self.index.read().await.search_everywhere(query, scope, 40)
    }

    pub async fn find_in_files(
        &self,
        query: &str,
        case_sensitive: bool,
        use_regex: bool,
        glob: Option<&str>,
    ) -> Result<Vec<SearchMatch>> {
        let root = self.root.read().await.clone();
        workspace::find_in_files(&root, query, case_sensitive, use_regex, glob, 250)
    }

    pub async fn file_symbols(&self, rel: &str) -> Vec<IndexedSymbol> {
        self.index.read().await.file_symbols(rel)
    }

    pub async fn all_endpoints(&self) -> Vec<SpringEndpoint> {
        self.index.read().await.all_endpoints()
    }

    pub async fn all_beans(&self) -> Vec<SpringBean> {
        self.index.read().await.all_beans()
    }

    pub async fn all_todos(&self) -> Vec<TodoItem> {
        self.index.read().await.all_todos()
    }

    pub async fn complete(
        &self,
        rel: &str,
        source: &str,
        line: usize,
        col: usize,
    ) -> Vec<CompletionItem> {
        let lang = workspace::detect_language(Path::new(rel)).unwrap_or_default();
        let index = self.index.read().await;
        intelligence::complete(&index, rel, &lang, source, line, col)
    }

    pub async fn go_to_definition(
        &self,
        rel: &str,
        source: &str,
        line: usize,
        col: usize,
    ) -> Vec<Location> {
        let index = self.index.read().await;
        intelligence::go_to_definition(&index, rel, source, line, col)
    }

    pub async fn find_usages(&self, symbol: &str) -> Vec<Location> {
        let root = self.root.read().await.clone();
        let index = self.index.read().await;
        intelligence::find_usages(&root, &index, symbol)
    }

    pub async fn hover(
        &self,
        rel: &str,
        source: &str,
        line: usize,
        col: usize,
    ) -> Option<HoverInfo> {
        let index = self.index.read().await;
        intelligence::hover_info(&index, rel, source, line, col)
    }

    pub async fn diagnose_file(&self, rel: &str, source: &str) -> Vec<Diagnostic> {
        let lang = workspace::detect_language(Path::new(rel)).unwrap_or_default();
        let index = self.index.read().await;
        let mut diags = intelligence::diagnose_file(&index, rel, &lang, source);
        let javac_diags = self.runner.compiler_diagnostics().await;
        for d in javac_diags {
            if d.path == rel {
                diags.push(d);
            }
        }
        diags
    }

    pub async fn all_diagnostics(&self) -> Vec<Diagnostic> {
        let mut all = self.index.read().await.all_cached_diagnostics();
        all.extend(self.runner.compiler_diagnostics().await);
        all
    }

    pub async fn rename_symbol(
        &self,
        old_name: &str,
        new_name: &str,
        apply: bool,
    ) -> Result<RenameResult> {
        let root = self.root.read().await.clone();
        let res = {
            let index = self.index.read().await;
            intelligence::rename_symbol(&root, &index, old_name, new_name, apply)?
        };
        if apply {
            let _ = self.reindex_all().await;
        }
        Ok(res)
    }

    pub async fn index_snapshot(&self) -> WorkspaceIndex {
        self.index.read().await.clone()
    }

    pub async fn metrics_snapshot(&self) -> SystemMetrics {
        let indexing = self.is_indexing();
        let stats = self.index.read().await.stats_with_flag(indexing);
        let runs = self.runner.active_count().await;
        let terms = self.terminal.active_count().await;
        self.metrics.snapshot(&stats, runs, terms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::indexer::index_source_file;
    use crate::intelligence::{
        complete, diagnose_file, format_code, generate_java_boilerplate, go_to_definition,
        optimize_java_imports,
    };

    #[test]
    fn test_java_indexing_and_spring_endpoint_extraction() {
        let src = r#"
package com.example.shop;

/** Product REST API */
@RestController
@RequestMapping("/api/products")
public class ProductController {
    private final ProductService productService;

    @GetMapping("/{id}")
    public String getProduct(Long id) {
        // TODO: add caching
        return "ok";
    }

    @PostMapping
    public String createProduct() {
        return "created";
    }
}
"#;
        let data = index_source_file("src/main/java/com/example/shop/ProductController.java", "java", src);
        assert_eq!(data.package_name.as_deref(), Some("com.example.shop"));
        assert_eq!(data.beans.len(), 1);
        assert_eq!(data.beans[0].stereotype, "RestController");
        assert_eq!(data.endpoints.len(), 2);
        assert_eq!(data.endpoints[0].http_method, "GET");
        assert_eq!(data.endpoints[0].url_path, "/api/products/{id}");
        assert_eq!(data.endpoints[1].http_method, "POST");
        assert_eq!(data.endpoints[1].url_path, "/api/products");
        assert_eq!(data.todos.len(), 1);
        assert_eq!(data.todos[0].tag, "TODO");
    }

    #[test]
    fn test_auto_import_diagnostics_and_completion() {
        let mut idx = WorkspaceIndex::default();
        let model_src = "package com.demo.model;\npublic class Product { public String getName() { return \"x\"; } }\n";
        idx.reindex_file("src/main/java/com/demo/model/Product.java", "java", model_src);

        let svc_src = "package com.demo.service;\nimport java.util.UUID;\npublic class Demo {\n    Product p;\n}\n";
        idx.reindex_file("src/main/java/com/demo/service/Demo.java", "java", svc_src);

        let diags = diagnose_file(&idx, "src/main/java/com/demo/service/Demo.java", "java", svc_src);
        assert!(diags.iter().any(|d| d.code.as_deref() == Some("UNRESOLVED_IMPORT") && d.message.contains("Product")));
        assert!(diags.iter().any(|d| d.code.as_deref() == Some("UNUSED_IMPORT") && d.message.contains("UUID")));

        // Verify go-to-definition resolves Product across packages
        let defs = go_to_definition(&idx, "src/main/java/com/demo/service/Demo.java", svc_src, 4, 6);
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].path, "src/main/java/com/demo/model/Product.java");

        // Verify completion proposes Product with auto_import
        let comps = complete(&idx, "src/main/java/com/demo/service/Demo.java", "java", "Prod", 1, 5);
        let prod_comp = comps.iter().find(|c| c.label == "Product").expect("Product completion");
        assert_eq!(prod_comp.auto_import.as_deref(), Some("com.demo.model.Product"));
    }

    #[test]
    fn test_java_formatter_optimize_imports_and_codegen() {
        let messy = "package com.a;\nimport java.util.Set;\nimport java.util.List;\npublic class Foo {\nprivate String name;\nprivate int age;\nList<String> items;\n}\n";
        let optimized = optimize_java_imports(messy);
        assert!(!optimized.contains("java.util.Set"));
        assert!(optimized.contains("import java.util.List;"));

        let formatted = format_code("java", "public class A {\nvoid run() {\nint x = 1;\n}\n}");
        assert!(formatted.contains("    void run() {"));
        assert!(formatted.contains("        int x = 1;"));

        let gen = generate_java_boilerplate(messy, "getters_setters");
        assert!(gen.contains("public String getName()"));
        assert!(gen.contains("public void setAge(int age)"));
    }
}
