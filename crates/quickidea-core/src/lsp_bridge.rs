use crate::models::LspStatus;
use crate::project::which_binary;

/// Silent Zero-Click LSP Bridge Detector.
/// Unlike plugin-heavy IDEs that nag users to browse marketplaces and install language plugins,
/// QuickIDEA ships a built-in native Tree-sitter + Semantic Engine for every major language,
/// and silently augments it with any system-installed LSP server when detected.
pub fn detect_lsp_statuses() -> Vec<LspStatus> {
    let specs = [
        ("Java / Spring Boot", "Tree-sitter Java + Spring/JDK Semantic Engine", "jdtls"),
        ("QuickRebel HotSwap (JRebel)", "Built-in JVM -javaagent Bytecode Redefine + Smart Fast-Restart", "built-in"),
        ("TypeScript / JavaScript", "Tree-sitter TS/JS Engine", "typescript-language-server"),
        ("Rust", "Tree-sitter Rust Engine", "rust-analyzer"),
        ("Python", "Tree-sitter Python Engine", "pyright-langserver"),
        ("Go", "Tree-sitter Go Engine", "gopls"),
        ("JSON / YAML / XML / SQL", "Built-in Schema & Syntax Validator", "built-in"),
    ];

    specs
        .iter()
        .map(|(language, builtin_engine, server_bin)| {
            let external_path = if *server_bin == "built-in" {
                None
            } else {
                which_binary(server_bin)
            };
            let external_detected = external_path.is_some();
            let mode = if external_detected {
                "Hybrid (Built-in + External LSP)".to_string()
            } else {
                "Built-in Native (Zero-Plugin Ready)".to_string()
            };
            LspStatus {
                language: (*language).to_string(),
                builtin_engine: (*builtin_engine).to_string(),
                builtin_ready: true,
                external_server: (*server_bin).to_string(),
                external_detected,
                external_path,
                mode,
            }
        })
        .collect()
}
