use crate::models::{FileNode, SearchMatch};
use anyhow::{anyhow, Context, Result};
use ignore::WalkBuilder;
use regex::RegexBuilder;
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Detect programming language from file extension or filename.
pub fn detect_language(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_string_lossy().to_lowercase();
    if name == "pom.xml" || name.ends_with(".xml") {
        return Some("xml".to_string());
    }
    if name == "dockerfile" {
        return Some("dockerfile".to_string());
    }
    if name == "makefile" {
        return Some("makefile".to_string());
    }
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    let lang = match ext.as_str() {
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "tsx",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "jsx",
        "py" => "python",
        "rs" => "rust",
        "go" => "go",
        "json" | "jsonc" => "json",
        "yml" | "yaml" => "yaml",
        "toml" => "toml",
        "properties" => "properties",
        "sql" => "sql",
        "html" | "htm" => "html",
        "css" | "scss" => "css",
        "md" | "markdown" => "markdown",
        "sh" | "bash" | "zsh" => "shell",
        "gradle" => "gradle",
        "http" => "http",
        _ => return None,
    };
    Some(lang.to_string())
}

/// Safely resolve a relative path inside the workspace root, preventing path traversal.
pub fn resolve_safe_path(root: &Path, rel: &str) -> Result<PathBuf> {
    let trimmed = rel.trim_start_matches('/');
    let rel_path = Path::new(trimmed);
    for comp in rel_path.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err(anyhow!("Path traversal rejected: {}", rel));
        }
    }
    let full = root.join(rel_path);
    Ok(full)
}

/// Normalize path to forward-slash workspace-relative string.
pub fn to_rel_path(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .unwrap_or(full)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Build a sorted IntelliJ-style file tree respecting .gitignore and hiding heavy build dirs.
pub fn build_file_tree(
    root: &Path,
    git_statuses: &HashMap<String, String>,
    compact_packages: bool,
) -> Result<FileNode> {
    let root_name = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| root.to_string_lossy().to_string());

    let mut remaining = 15_000usize;
    let mut node = build_dir_node(root, root, &root_name, git_statuses, 0, &mut remaining)?;
    if compact_packages {
        compact_java_packages(&mut node);
    }
    Ok(node)
}

pub fn should_skip_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | ".svn"
            | ".hg"
            | "target"
            | "node_modules"
            | ".idea"
            | ".vscode"
            | ".quickidea"
            | ".quickidea-out"
            | "build"
            | ".gradle"
            | ".mvn"
            | "out"
            | "bin"
            | "obj"
            | "logs"
            | "log"
            | "vendor"
            | "__pycache__"
            | ".venv"
            | "venv"
            | "dist"
            | ".next"
            | ".nuxt"
            | ".cache"
            | ".parcel-cache"
            | ".turbo"
            | "coverage"
            | "tmp"
            | "temp"
    )
}

pub fn should_skip_index_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_lowercase();
    lower.ends_with(".min.js")
        || lower.ends_with(".min.css")
        || lower.ends_with(".bundle.js")
        || lower.ends_with(".map")
        || matches!(
            lower.as_str(),
            "package-lock.json" | "yarn.lock" | "pnpm-lock.yaml" | "cargo.lock"
        )
}

fn build_dir_node(
    root: &Path,
    dir: &Path,
    name: &str,
    git_statuses: &HashMap<String, String>,
    depth: usize,
    remaining: &mut usize,
) -> Result<FileNode> {
    let rel = to_rel_path(root, dir);
    let mut children = Vec::new();

    if depth < 12 && *remaining > 0 {
        let mut entries: Vec<_> = fs::read_dir(dir)
            .with_context(|| format!("Failed to read directory {}", dir.display()))?
            .filter_map(|e| e.ok())
            .collect();

        entries.sort_by(|a, b| {
            let a_dir = a.file_type().map(|t| t.is_dir()).unwrap_or(false);
            let b_dir = b.file_type().map(|t| t.is_dir()).unwrap_or(false);
            b_dir
                .cmp(&a_dir)
                .then_with(|| a.file_name().to_string_lossy().to_lowercase().cmp(&b.file_name().to_string_lossy().to_lowercase()))
        });

        for entry in entries {
            if *remaining == 0 {
                break;
            }
            let file_name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            let ft = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                if should_skip_dir(&file_name) {
                    continue;
                }
                *remaining = remaining.saturating_sub(1);
                if let Ok(child) = build_dir_node(root, &path, &file_name, git_statuses, depth + 1, remaining) {
                    children.push(child);
                }
            } else {
                *remaining = remaining.saturating_sub(1);
                let child_rel = to_rel_path(root, &path);
                let extension = path.extension().map(|e| e.to_string_lossy().to_string());
                let language = detect_language(&path);
                let git_status = git_statuses.get(&child_rel).cloned();
                children.push(FileNode {
                    name: file_name,
                    path: child_rel,
                    is_dir: false,
                    extension,
                    language,
                    size_bytes: 0,
                    git_status,
                    children: Vec::new(),
                });
            }
        }
    }

    Ok(FileNode {
        name: name.to_string(),
        path: rel,
        is_dir: true,
        extension: None,
        language: None,
        size_bytes: 0,
        git_status: None,
        children,
    })
}

/// Collapse single-child intermediate Java package directories (IntelliJ's "Compact Middle Packages").
fn compact_java_packages(node: &mut FileNode) {
    for child in &mut node.children {
        if child.is_dir {
            compact_java_packages(child);
        }
    }
    let in_java_src = node.path.contains("src/main/java") || node.path.contains("src/test/java");
    if in_java_src {
        for child in &mut node.children {
            while child.is_dir
                && child.children.len() == 1
                && child.children[0].is_dir
                && !child.name.is_empty()
            {
                let sub = child.children.remove(0);
                child.name = format!("{}.{}", child.name, sub.name);
                child.path = sub.path;
                child.children = sub.children;
            }
        }
    }
}

/// Collect all source files in workspace using ripgrep's `ignore` walker.
pub fn list_workspace_files(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .filter_entry(|e| {
            if let Some(name) = e.file_name().to_str() {
                if e.file_type().map(|t| t.is_dir()).unwrap_or(false) && should_skip_dir(name) {
                    return false;
                }
            }
            true
        })
        .build();

    for entry in walker.flatten() {
        if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            files.push(entry.into_path());
        }
    }
    files
}

/// Read UTF-8 text file safely.
pub fn read_file_content(root: &Path, rel: &str) -> Result<String> {
    let full = resolve_safe_path(root, rel)?;
    let bytes = fs::read(&full).with_context(|| format!("Failed to read {}", rel))?;
    if bytes.len() > 5 * 1024 * 1024 {
        return Err(anyhow!("File exceeds 5MB editor limit: {}", rel));
    }
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

/// Write UTF-8 text file safely, creating parent directories if needed.
pub fn write_file_content(root: &Path, rel: &str, content: &str) -> Result<()> {
    let full = resolve_safe_path(root, rel)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&full, content).with_context(|| format!("Failed to write {}", rel))?;
    Ok(())
}

/// Create a new file, directory, or templated Java type (class/interface/enum/record).
pub fn create_entry(
    root: &Path,
    rel: &str,
    is_dir: bool,
    java_template: Option<&str>,
) -> Result<String> {
    let full = resolve_safe_path(root, rel)?;
    if full.exists() {
        return Err(anyhow!("Already exists: {}", rel));
    }
    if is_dir {
        fs::create_dir_all(&full)?;
        return Ok(String::new());
    }
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }
    let content = if let Some(kind) = java_template {
        generate_java_template(rel, kind)
    } else {
        String::new()
    };
    fs::write(&full, &content)?;
    Ok(content)
}

fn generate_java_template(rel: &str, kind: &str) -> String {
    let path = Path::new(rel);
    let class_name = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Main".to_string());

    let pkg = infer_java_package(rel);
    let pkg_line = if pkg.is_empty() {
        String::new()
    } else {
        format!("package {};\n\n", pkg)
    };

    match kind {
        "interface" => format!("{}public interface {} {{\n\n}}\n", pkg_line, class_name),
        "enum" => format!("{}public enum {} {{\n\n}}\n", pkg_line, class_name),
        "record" => format!("{}public record {}(String id) {{\n\n}}\n", pkg_line, class_name),
        "controller" => format!(
            "{}import com.quickidea.demo.framework.*;\n\n@RestController\n@RequestMapping(\"/api/{}\")\npublic class {} {{\n\n    @GetMapping\n    public String index() {{\n        return \"ok\";\n    }}\n}}\n",
            pkg_line,
            class_name.to_lowercase().replace("controller", ""),
            class_name
        ),
        "service" => format!(
            "{}@Service\npublic class {} {{\n\n}}\n",
            pkg_line, class_name
        ),
        "test" => format!(
            "{}public class {} {{\n\n    @Test\n    public void shouldWork() {{\n        // Arrange & Assert\n    }}\n}}\n",
            pkg_line, class_name
        ),
        _ => format!("{}public class {} {{\n\n}}\n", pkg_line, class_name),
    }
}

pub fn infer_java_package(rel: &str) -> String {
    let normalized = rel.replace('\\', "/");
    for marker in ["src/main/java/", "src/test/java/", "src/"] {
        if let Some(idx) = normalized.find(marker) {
            let after = &normalized[idx + marker.len()..];
            if let Some(last_slash) = after.rfind('/') {
                return after[..last_slash].replace('/', ".");
            }
        }
    }
    String::new()
}

pub fn rename_entry(root: &Path, old_rel: &str, new_rel: &str) -> Result<()> {
    let from = resolve_safe_path(root, old_rel)?;
    let to = resolve_safe_path(root, new_rel)?;
    if !from.exists() {
        return Err(anyhow!("Source does not exist: {}", old_rel));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(from, to)?;
    Ok(())
}

pub fn delete_entry(root: &Path, rel: &str) -> Result<()> {
    let target = resolve_safe_path(root, rel)?;
    if !target.exists() {
        return Err(anyhow!("Path does not exist: {}", rel));
    }
    if target.is_dir() {
        fs::remove_dir_all(target)?;
    } else {
        fs::remove_file(target)?;
    }
    Ok(())
}

/// Fast full-text Find in Files (Ctrl+Shift+F) supporting plain text & regex.
pub fn find_in_files(
    root: &Path,
    query: &str,
    case_sensitive: bool,
    use_regex: bool,
    file_glob: Option<&str>,
    max_results: usize,
) -> Result<Vec<SearchMatch>> {
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let pattern = if use_regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .context("Invalid search regex")?;

    let glob_ext = file_glob
        .map(|g| g.trim().trim_start_matches('*').trim_start_matches('.').to_lowercase())
        .filter(|g| !g.is_empty());

    let files = list_workspace_files(root);
    let mut matches = Vec::new();

    for path in files {
        if matches.len() >= max_results {
            break;
        }
        if let Some(ref ext_filter) = glob_ext {
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let fname = path
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if ext != *ext_filter && !fname.contains(ext_filter.as_str()) {
                continue;
            }
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if meta.len() > 2 * 1024 * 1024 {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        // Skip binary files
        if bytes.iter().take(512).any(|&b| b == 0) {
            continue;
        }
        let Ok(content) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let rel = to_rel_path(root, &path);
        for (idx, line) in content.lines().enumerate() {
            if let Some(m) = re.find(line) {
                matches.push(SearchMatch {
                    path: rel.clone(),
                    line: idx + 1,
                    col: m.start() + 1,
                    line_text: line.chars().take(240).collect(),
                    match_text: m.as_str().to_string(),
                });
                if matches.len() >= max_results {
                    break;
                }
            }
        }
    }

    Ok(matches)
}

/// Fast local directory browser for the Open Project dialog (supports Windows drives & Unix paths).
pub fn browse_directories(path: Option<&str>) -> Result<crate::models::DirBrowseResponse> {
    use crate::models::{DirBrowseEntry, DirBrowseResponse};

    let trimmed = path.unwrap_or("").trim();
    if trimmed.is_empty() {
        #[cfg(windows)]
        {
            let mut entries = Vec::new();
            for letter in b'A'..=b'Z' {
                let drive = format!("{}:\\", letter as char);
                let p = PathBuf::from(&drive);
                if p.exists() {
                    entries.push(DirBrowseEntry {
                        name: drive.clone(),
                        path: drive,
                        is_project: false,
                    });
                }
            }
            return Ok(DirBrowseResponse {
                current: String::new(),
                parent: None,
                entries,
            });
        }
        #[cfg(not(windows))]
        {
            let home = std::env::var("HOME").unwrap_or_else(|_| "/".to_string());
            return browse_directories(Some(&home));
        }
    }

    let dir = PathBuf::from(trimmed);
    if !dir.is_dir() {
        return Err(anyhow!("Directory does not exist: {}", trimmed));
    }

    let parent = dir
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .or_else(|| {
            #[cfg(windows)]
            {
                Some(String::new())
            }
            #[cfg(not(windows))]
            {
                None
            }
        });

    let mut entries = Vec::new();
    if let Ok(rd) = fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if !ft.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name == "$RECYCLE.BIN" || name == "System Volume Information" {
                continue;
            }
            let full = entry.path();
            let is_project = full.join("pom.xml").exists()
                || full.join("build.gradle").exists()
                || full.join("build.gradle.kts").exists()
                || full.join("package.json").exists()
                || full.join("Cargo.toml").exists()
                || full.join("go.mod").exists()
                || full.join("pyproject.toml").exists()
                || full.join(".git").exists();
            entries.push(DirBrowseEntry {
                name,
                path: full.to_string_lossy().to_string(),
                is_project,
            });
        }
    }

    entries.sort_by(|a, b| {
        b.is_project
            .cmp(&a.is_project)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries.truncate(300);

    Ok(DirBrowseResponse {
        current: dir.to_string_lossy().to_string(),
        parent,
        entries,
    })
}
