use crate::lsp_bridge::detect_lsp_statuses;
use crate::models::{
    DependencyInfo, IndexStats, IndexedSymbol, ProjectProfile, RunConfig, SymbolKind,
    ToolchainInfo,
};
use regex::Regex;
use std::fs;
use std::path::Path;
use std::process::Command;

/// Zero-Config Project Detector: inspects project manifests, discovers installed toolchains,
/// parses Maven/Gradle/npm/Cargo dependencies, and automatically generates runnable configurations.
pub fn analyze_project(
    root: &Path,
    symbols: &[IndexedSymbol],
    index_stats: IndexStats,
) -> ProjectProfile {
    let name = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "workspace".to_string());

    let mut project_types = Vec::new();
    let mut build_tool = None;
    let mut java_version = None;
    let mut spring_boot_version = None;
    let mut dependencies = Vec::new();
    let mut modules = Vec::new();
    let mut run_configs = Vec::new();

    // 1. Maven (pom.xml)
    let pom_path = root.join("pom.xml");
    if pom_path.exists() {
        project_types.push("Java / Maven".to_string());
        build_tool = Some("Maven".to_string());
        if let Ok(pom) = fs::read_to_string(&pom_path) {
            let (jv, sbv, deps, mods) = parse_pom_xml(&pom);
            java_version = jv;
            spring_boot_version = sbv;
            if spring_boot_version.is_some() || pom.contains("spring-boot") {
                project_types.push("Spring Boot".to_string());
            }
            dependencies.extend(deps);
            modules.extend(mods);
        }

        // Add built-in Maven lifecycle goals
        for (goal, desc) in [
            ("compile", "Maven: Compile main sources"),
            ("test", "Maven: Run unit tests"),
            ("package", "Maven: Build JAR/WAR artifact"),
            ("clean", "Maven: Clean target outputs"),
        ] {
            run_configs.push(RunConfig {
                id: format!("mvn:{}", goal),
                name: format!("Maven {}", goal),
                kind: "maven".to_string(),
                command: "mvn".to_string(),
                args: vec![goal.to_string()],
                cwd: ".".to_string(),
                file_path: Some("pom.xml".to_string()),
                line: None,
                main_class: None,
                description: desc.to_string(),
            });
        }
    }

    // 2. Gradle (build.gradle / build.gradle.kts)
    for gradle_file in ["build.gradle", "build.gradle.kts"] {
        let gp = root.join(gradle_file);
        if gp.exists() {
            project_types.push("Java / Gradle".to_string());
            build_tool = Some("Gradle".to_string());
            if let Ok(text) = fs::read_to_string(&gp) {
                if text.contains("org.springframework.boot") {
                    if !project_types.iter().any(|t| t == "Spring Boot") {
                        project_types.push("Spring Boot".to_string());
                    }
                }
                dependencies.extend(parse_gradle_dependencies(&text, gradle_file));
            }
            let cmd = if cfg!(windows) && root.join("gradlew.bat").exists() {
                "gradlew.bat"
            } else if !cfg!(windows) && root.join("gradlew").exists() {
                "./gradlew"
            } else {
                "gradle"
            };
            for task in ["build", "test", "clean"] {
                run_configs.push(RunConfig {
                    id: format!("gradle:{}", task),
                    name: format!("Gradle {}", task),
                    kind: "gradle".to_string(),
                    command: cmd.to_string(),
                    args: vec![task.to_string()],
                    cwd: ".".to_string(),
                    file_path: Some(gradle_file.to_string()),
                    line: None,
                    main_class: None,
                    description: format!("Gradle task: {}", task),
                });
            }
        }
    }

    // 3. Detect Spring Boot annotations even without Maven/Gradle Spring parent
    let has_spring_symbols = symbols.iter().any(|s| {
        s.annotations.iter().any(|a| {
            a.contains("SpringBootApplication")
                || a.contains("RestController")
                || a.contains("Service")
        })
    });
    if has_spring_symbols && !project_types.iter().any(|t| t == "Spring Boot") {
        project_types.push("Spring Boot".to_string());
    }

    // 4. Detect server port from application.yml / application.properties
    let detected_port = detect_spring_port(root);

    // 5. Auto-discover Java main() classes and @Test classes/methods!
    // Prepend Java direct run configs so they appear first in the Run dropdown like IntelliJ IDEA.
    let mut java_runs = Vec::new();
    let has_maven_deps_requiring_mvn = dependencies
        .iter()
        .any(|d| d.scope != "quickidea-builtin" && !d.group_id.starts_with("com.quickidea"));

    for sym in symbols {
        if sym.language == "java" && sym.is_main && sym.kind == SymbolKind::Method {
            let class_fqn = sym
                .container
                .as_ref()
                .map(|c| {
                    if let Some(ref pkg) = sym.package_name {
                        if pkg.is_empty() {
                            c.clone()
                        } else {
                            format!("{}.{}", pkg, c)
                        }
                    } else {
                        c.clone()
                    }
                })
                .unwrap_or_else(|| "Main".to_string());

            let short_class = sym
                .container
                .clone()
                .unwrap_or_else(|| class_fqn.clone());

            java_runs.push(RunConfig {
                id: format!("java:main:{}", class_fqn),
                name: format!("Run {}", short_class),
                kind: "java_main".to_string(),
                command: "__quickidea_java_run__".to_string(),
                args: vec![
                    class_fqn.clone(),
                    if has_maven_deps_requiring_mvn {
                        "prefer_mvn".to_string()
                    } else {
                        "fast_javac".to_string()
                    },
                ],
                cwd: ".".to_string(),
                file_path: Some(sym.path.clone()),
                line: Some(sym.line),
                main_class: Some(class_fqn),
                description: format!("Compile & Run {} (Zero-Config JDK Runner)", short_class),
            });
        } else if sym.language == "java" && sym.is_test && sym.kind == SymbolKind::Method {
            let class_fqn = sym
                .container
                .as_ref()
                .map(|c| {
                    if let Some(ref pkg) = sym.package_name {
                        if pkg.is_empty() {
                            c.clone()
                        } else {
                            format!("{}.{}", pkg, c)
                        }
                    } else {
                        c.clone()
                    }
                })
                .unwrap_or_else(|| "Test".to_string());
            let short_class = sym.container.clone().unwrap_or_else(|| class_fqn.clone());

            java_runs.push(RunConfig {
                id: format!("java:test:{}#{}", class_fqn, sym.name),
                name: format!("Test {}.{}()", short_class, sym.name),
                kind: "java_test".to_string(),
                command: "__quickidea_java_test__".to_string(),
                args: vec![class_fqn.clone(), sym.name.clone()],
                cwd: ".".to_string(),
                file_path: Some(sym.path.clone()),
                line: Some(sym.line),
                main_class: Some(class_fqn),
                description: format!("Run Java test method {}#{}", short_class, sym.name),
            });
        }
    }

    // Add "Run All Java Tests" if test methods exist
    if java_runs.iter().any(|r| r.kind == "java_test") {
        java_runs.push(RunConfig {
            id: "java:test:all".to_string(),
            name: "Run All Java Tests".to_string(),
            kind: "java_test".to_string(),
            command: "__quickidea_java_test__".to_string(),
            args: vec!["__ALL__".to_string()],
            cwd: ".".to_string(),
            file_path: None,
            line: None,
            main_class: None,
            description: "Compile and execute every @Test method in workspace".to_string(),
        });
    }

    // Add fast javac compile check config for any Java project
    if symbols.iter().any(|s| s.language == "java") {
        java_runs.push(RunConfig {
            id: "java:compile".to_string(),
            name: "Build Project (javac)".to_string(),
            kind: "java_build".to_string(),
            command: "__quickidea_java_build__".to_string(),
            args: vec![],
            cwd: ".".to_string(),
            file_path: None,
            line: None,
            main_class: None,
            description: "Fast zero-config javac compilation & diagnostics check".to_string(),
        });
    }

    // 6. Node / TypeScript (package.json)
    let pkg_json = root.join("package.json");
    if pkg_json.exists() {
        project_types.push("Node / TypeScript".to_string());
        if build_tool.is_none() {
            build_tool = Some("npm".to_string());
        }
        if let Ok(text) = fs::read_to_string(&pkg_json) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(scripts) = val.get("scripts").and_then(|s| s.as_object()) {
                    for (script_name, _) in scripts {
                        run_configs.push(RunConfig {
                            id: format!("npm:{}", script_name),
                            name: format!("npm run {}", script_name),
                            kind: "npm".to_string(),
                            command: "npm".to_string(),
                            args: vec!["run".to_string(), script_name.clone()],
                            cwd: ".".to_string(),
                            file_path: Some("package.json".to_string()),
                            line: None,
                            main_class: None,
                            description: format!("Run npm script '{}'", script_name),
                        });
                    }
                }
                for dep_key in ["dependencies", "devDependencies"] {
                    if let Some(deps) = val.get(dep_key).and_then(|d| d.as_object()) {
                        let scope = if dep_key == "dependencies" {
                            "runtime"
                        } else {
                            "dev"
                        };
                        for (k, v) in deps {
                            dependencies.push(DependencyInfo {
                                group_id: "npm".to_string(),
                                artifact_id: k.clone(),
                                version: v.as_str().unwrap_or("*").to_string(),
                                scope: scope.to_string(),
                                source_file: "package.json".to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    // 7. Rust (Cargo.toml)
    if root.join("Cargo.toml").exists() {
        project_types.push("Rust / Cargo".to_string());
        if build_tool.is_none() {
            build_tool = Some("Cargo".to_string());
        }
        for sub in ["check", "test", "run"] {
            run_configs.push(RunConfig {
                id: format!("cargo:{}", sub),
                name: format!("cargo {}", sub),
                kind: "rust".to_string(),
                command: "cargo".to_string(),
                args: vec![sub.to_string()],
                cwd: ".".to_string(),
                file_path: Some("Cargo.toml".to_string()),
                line: None,
                main_class: None,
                description: format!("Cargo {}", sub),
            });
        }
    }

    // 8. Python
    if root.join("pyproject.toml").exists() || root.join("requirements.txt").exists() {
        project_types.push("Python".to_string());
        run_configs.push(RunConfig {
            id: "python:pytest".to_string(),
            name: "pytest".to_string(),
            kind: "python".to_string(),
            command: "python3".to_string(),
            args: vec!["-m".to_string(), "pytest".to_string()],
            cwd: ".".to_string(),
            file_path: None,
            line: None,
            main_class: None,
            description: "Run Python pytest suite".to_string(),
        });
    }

    // 9. Go
    if root.join("go.mod").exists() {
        project_types.push("Go".to_string());
        run_configs.push(RunConfig {
            id: "go:test".to_string(),
            name: "go test ./...".to_string(),
            kind: "go".to_string(),
            command: "go".to_string(),
            args: vec!["test".to_string(), "./...".to_string()],
            cwd: ".".to_string(),
            file_path: Some("go.mod".to_string()),
            line: None,
            main_class: None,
            description: "Run Go test suite".to_string(),
        });
    }

    java_runs.extend(run_configs);

    if project_types.is_empty() {
        project_types.push("General Workspace".to_string());
    }

    let toolchains = discover_toolchains();
    let lsp_statuses = detect_lsp_statuses();

    ProjectProfile {
        root: root.to_string_lossy().to_string(),
        name,
        project_types,
        build_tool,
        java_version,
        spring_boot_version,
        detected_port,
        dependencies,
        modules,
        run_configs: java_runs,
        toolchains,
        lsp_statuses,
        index_stats,
    }
}

fn parse_pom_xml(pom: &str) -> (Option<String>, Option<String>, Vec<DependencyInfo>, Vec<String>) {
    let tag_re = |tag: &str| {
        Regex::new(&format!(r"<{0}>([^<]+)</{0}>", tag)).ok()
    };

    let java_version = tag_re("java.version")
        .and_then(|re| re.captures(pom))
        .or_else(|| tag_re("maven.compiler.release").and_then(|re| re.captures(pom)))
        .or_else(|| tag_re("maven.compiler.source").and_then(|re| re.captures(pom)))
        .map(|c| c[1].trim().to_string());

    let mut spring_boot_version = None;
    if let Ok(parent_re) = Regex::new(r"(?s)<parent>(.*?)</parent>") {
        if let Some(cap) = parent_re.captures(pom) {
            let block = &cap[1];
            if block.contains("spring-boot-starter-parent") {
                spring_boot_version = tag_re("version")
                    .and_then(|re| re.captures(block))
                    .map(|c| c[1].trim().to_string());
            }
        }
    }

    let mut deps = Vec::new();
    if let Ok(dep_re) = Regex::new(r"(?s)<dependency>(.*?)</dependency>") {
        let g_re = tag_re("groupId");
        let a_re = tag_re("artifactId");
        let v_re = tag_re("version");
        let s_re = tag_re("scope");
        for cap in dep_re.captures_iter(pom) {
            let block = &cap[1];
            let group_id = g_re
                .as_ref()
                .and_then(|r| r.captures(block))
                .map(|c| c[1].trim().to_string())
                .unwrap_or_default();
            let artifact_id = a_re
                .as_ref()
                .and_then(|r| r.captures(block))
                .map(|c| c[1].trim().to_string())
                .unwrap_or_default();
            let version = v_re
                .as_ref()
                .and_then(|r| r.captures(block))
                .map(|c| c[1].trim().to_string())
                .unwrap_or_else(|| "managed".to_string());
            let scope = s_re
                .as_ref()
                .and_then(|r| r.captures(block))
                .map(|c| c[1].trim().to_string())
                .unwrap_or_else(|| "compile".to_string());
            if !artifact_id.is_empty() {
                deps.push(DependencyInfo {
                    group_id,
                    artifact_id,
                    version,
                    scope,
                    source_file: "pom.xml".to_string(),
                });
            }
        }
    }

    let mut modules = Vec::new();
    if let Ok(mod_re) = Regex::new(r"<module>([^<]+)</module>") {
        for cap in mod_re.captures_iter(pom) {
            modules.push(cap[1].trim().to_string());
        }
    }

    (java_version, spring_boot_version, deps, modules)
}

fn parse_gradle_dependencies(text: &str, file: &str) -> Vec<DependencyInfo> {
    let mut deps = Vec::new();
    if let Ok(re) = Regex::new(
        r#"(implementation|api|testImplementation|compileOnly|runtimeOnly)\s*\(?\s*['"]([^:'"]+):([^:'"]+)(?::([^'"]+))?['"]"#,
    ) {
        for cap in re.captures_iter(text) {
            deps.push(DependencyInfo {
                group_id: cap[2].to_string(),
                artifact_id: cap[3].to_string(),
                version: cap.get(4).map(|m| m.as_str()).unwrap_or("managed").to_string(),
                scope: cap[1].to_string(),
                source_file: file.to_string(),
            });
        }
    }
    deps
}

fn detect_spring_port(root: &Path) -> Option<u16> {
    let candidates = [
        "src/main/resources/application.yml",
        "src/main/resources/application.yaml",
        "src/main/resources/application.properties",
    ];
    for rel in candidates {
        let p = root.join(rel);
        if let Ok(text) = fs::read_to_string(&p) {
            if let Ok(re) = Regex::new(r"(?:server\.port\s*=\s*|port\s*:\s*)(\d{2,5})") {
                if let Some(cap) = re.captures(&text) {
                    if let Ok(port) = cap[1].parse::<u16>() {
                        return Some(port);
                    }
                }
            }
        }
    }
    None
}

/// Zero-config system toolchain discovery (parallel + cached in OnceLock so startup stays <50ms).
pub fn discover_toolchains() -> Vec<ToolchainInfo> {
    static CACHE: std::sync::OnceLock<Vec<ToolchainInfo>> = std::sync::OnceLock::new();
    CACHE
        .get_or_init(|| {
            let python_bin = if cfg!(windows) { "python" } else { "python3" };
            let probes: &[(&str, &str, &[&str], &str)] = &[
                ("JDK (java)", "java", &["-version"], "Java"),
                ("Java Compiler (javac)", "javac", &["-version"], "Java"),
                ("Maven (mvn)", "mvn", &["-version"], "Build"),
                ("Gradle", "gradle", &["--version"], "Build"),
                ("Node.js", "node", &["--version"], "Web"),
                ("Python 3", python_bin, &["--version"], "Python"),
                ("Rust (rustc)", "rustc", &["--version"], "Systems"),
                ("Go", "go", &["version"], "Systems"),
                ("Git", "git", &["--version"], "VCS"),
            ];

            std::thread::scope(|s| {
                let handles: Vec<_> = probes
                    .iter()
                    .map(|&(name, bin, args, category)| {
                        s.spawn(move || {
                            let binary_path = which_binary(bin);
                            let (available, version) = if let Some(ref resolved) = binary_path {
                                match std_command_no_window(resolved).args(args).output() {
                                    Ok(out) => {
                                        let raw = if !out.stdout.is_empty() {
                                            String::from_utf8_lossy(&out.stdout).to_string()
                                        } else {
                                            String::from_utf8_lossy(&out.stderr).to_string()
                                        };
                                        let first_line = raw
                                            .lines()
                                            .find(|l| !l.trim().is_empty())
                                            .map(|l| l.trim().to_string());
                                        (true, first_line)
                                    }
                                    Err(_) => (false, None),
                                }
                            } else {
                                (false, None)
                            };

                            ToolchainInfo {
                                name: name.to_string(),
                                available,
                                version,
                                binary_path,
                                category: category.to_string(),
                            }
                        })
                    })
                    .collect();

                handles
                    .into_iter()
                    .filter_map(|h| h.join().ok())
                    .collect()
            })
        })
        .clone()
}

/// Create a `std::process::Command` that suppresses console window flashes in Windows GUI apps.
pub fn std_command_no_window(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

/// Create a `tokio::process::Command` that suppresses console window flashes in Windows GUI apps.
pub fn tokio_command_no_window(program: impl AsRef<std::ffi::OsStr>) -> tokio::process::Command {
    #[allow(unused_mut)]
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

pub fn which_binary(bin: &str) -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let cand = dir.join(format!("{}.{}", bin, ext));
                if cand.is_file() {
                    return Some(cand.to_string_lossy().to_string());
                }
            }
        }
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    None
}
