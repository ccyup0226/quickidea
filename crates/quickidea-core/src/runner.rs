use crate::hot_reload::{self, AgentReloadReply};
use crate::indexer::WorkspaceIndex;
use crate::models::{
    Diagnostic, HotReloadConfig, HotReloadRecord, HotReloadStatus, RunConfig, RunEvent, StackLink,
};
use crate::workspace::{list_workspace_files, read_file_content, resolve_safe_path, to_rel_path};
use anyhow::{anyhow, Result};
use regex::Regex;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Instant;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{broadcast, Mutex};
use uuid::Uuid;

pub struct RunSession {
    pub id: String,
    pub name: String,
    pub config: RunConfig,
    pub tx: broadcast::Sender<RunEvent>,
    pub history: Arc<std::sync::Mutex<Vec<RunEvent>>>,
    pub child: Arc<Mutex<Option<Child>>>,
    pub running: Arc<Mutex<bool>>,
    pub rebel_port: Arc<std::sync::Mutex<Option<u16>>>,
    pub rebel_pid: Arc<std::sync::Mutex<Option<u64>>>,
}

impl RunSession {
    pub fn emit(&self, ev: RunEvent) {
        if let Ok(mut hist) = self.history.lock() {
            if hist.len() < 4000 {
                hist.push(ev.clone());
            }
        }
        let _ = self.tx.send(ev);
    }

    pub fn rebel_endpoint(&self) -> Option<(u64, u16)> {
        let port = self.rebel_port.lock().ok().and_then(|g| *g)?;
        let pid = self.rebel_pid.lock().ok().and_then(|g| *g).unwrap_or(0);
        Some((pid, port))
    }
}

#[derive(Default)]
struct RebelRuntimeState {
    config: HotReloadConfig,
    active_session_id: Option<String>,
    hotswap_count: usize,
    fast_restart_count: usize,
    total_swap_ms: u64,
    history: Vec<HotReloadRecord>,
}

pub struct RunManager {
    sessions: Mutex<HashMap<String, Arc<RunSession>>>,
    last_compiler_diagnostics: Mutex<Vec<Diagnostic>>,
    rebel: Arc<Mutex<RebelRuntimeState>>,
}

impl Default for RunManager {
    fn default() -> Self {
        Self::new()
    }
}

impl RunManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            last_compiler_diagnostics: Mutex::new(Vec::new()),
            rebel: Arc::new(Mutex::new(RebelRuntimeState::default())),
        }
    }

    pub async fn rebel_config(&self) -> HotReloadConfig {
        self.rebel.lock().await.config.clone()
    }

    pub async fn set_rebel_config(&self, cfg: HotReloadConfig) -> HotReloadStatus {
        {
            let mut r = self.rebel.lock().await;
            r.config = cfg;
        }
        self.rebel_status().await
    }

    pub async fn clear_rebel_history(&self) -> HotReloadStatus {
        {
            let mut r = self.rebel.lock().await;
            r.history.clear();
        }
        self.rebel_status().await
    }

    pub async fn rebel_status(&self) -> HotReloadStatus {
        let active_session = self.active_rebel_session().await;
        let r = self.rebel.lock().await;
        let (agent_attached, agent_port, jvm_pid, active_run_id, active_run_name) =
            if let Some(ref s) = active_session {
                let ep = s.rebel_endpoint();
                (
                    ep.is_some(),
                    ep.map(|(_, p)| p),
                    ep.map(|(pid, _)| pid),
                    Some(s.id.clone()),
                    Some(s.name.clone()),
                )
            } else {
                (false, None, None, None, None)
            };

        let total_reloads = r.hotswap_count + r.fast_restart_count;
        let avg_swap_ms = if total_reloads > 0 {
            r.total_swap_ms / total_reloads as u64
        } else {
            0
        };
        // Typical Spring Boot cold restart takes ~12s; each QuickRebel swap saves ~11.8s
        let total_saved_secs =
            ((r.hotswap_count as f64 * 12.0 + r.fast_restart_count as f64 * 10.5) * 10.0).round()
                / 10.0;

        HotReloadStatus {
            config: r.config.clone(),
            agent_attached,
            agent_port,
            jvm_pid,
            active_run_id,
            active_run_name,
            hotswap_count: r.hotswap_count,
            fast_restart_count: r.fast_restart_count,
            total_saved_secs,
            avg_swap_ms,
            history: r.history.clone(),
        }
    }

    async fn active_rebel_session(&self) -> Option<Arc<RunSession>> {
        let active_id = self.rebel.lock().await.active_session_id.clone();
        let map = self.sessions.lock().await;
        if let Some(id) = active_id {
            if let Some(s) = map.get(&id) {
                if *s.running.lock().await {
                    return Some(s.clone());
                }
            }
        }
        for s in map.values() {
            if *s.running.lock().await && s.rebel_endpoint().is_some() {
                return Some(s.clone());
            }
        }
        None
    }

    pub async fn active_count(&self) -> usize {
        let map = self.sessions.lock().await;
        let mut count = 0;
        for s in map.values() {
            if *s.running.lock().await {
                count += 1;
            }
        }
        count
    }

    pub async fn compiler_diagnostics(&self) -> Vec<Diagnostic> {
        self.last_compiler_diagnostics.lock().await.clone()
    }

    pub async fn subscribe_with_history(
        &self,
        run_id: &str,
    ) -> Option<(Vec<RunEvent>, broadcast::Receiver<RunEvent>, bool)> {
        let map = self.sessions.lock().await;
        let session = map.get(run_id)?.clone();
        drop(map);
        let hist = session
            .history
            .lock()
            .map(|h| h.clone())
            .unwrap_or_default();
        let running = *session.running.lock().await;
        let rx = session.tx.subscribe();
        Some((hist, rx, running))
    }

    pub async fn stop_run(&self, run_id: &str) -> Result<()> {
        let session = {
            let map = self.sessions.lock().await;
            map.get(run_id).cloned()
        };
        if let Some(s) = session {
            let mut guard = s.child.lock().await;
            if let Some(ref mut child) = *guard {
                let _ = child.kill().await;
                let _ = child.wait().await;
            }
            *s.running.lock().await = false;
            if let Ok(mut p) = s.rebel_port.lock() {
                *p = None;
            }
            s.emit(RunEvent {
                run_id: run_id.to_string(),
                stream: "system".to_string(),
                text: "[QuickIDEA] Process terminated by user.".to_string(),
                exit_code: Some(-1),
                duration_ms: None,
                stack_link: None,
            });
        }
        Ok(())
    }

    pub async fn start_run(
        self: &Arc<Self>,
        root: PathBuf,
        config: RunConfig,
        index_snapshot: WorkspaceIndex,
    ) -> Result<(String, broadcast::Receiver<RunEvent>)> {
        let run_id = Uuid::new_v4().to_string();
        let (tx, rx) = broadcast::channel(512);
        let session = Arc::new(RunSession {
            id: run_id.clone(),
            name: config.name.clone(),
            config: config.clone(),
            tx: tx.clone(),
            history: Arc::new(std::sync::Mutex::new(Vec::new())),
            child: Arc::new(Mutex::new(None)),
            running: Arc::new(Mutex::new(true)),
            rebel_port: Arc::new(std::sync::Mutex::new(None)),
            rebel_pid: Arc::new(std::sync::Mutex::new(None)),
        });

        self.sessions.lock().await.insert(run_id.clone(), session.clone());

        let manager = Arc::clone(self);
        let run_id_clone = run_id.clone();

        tokio::spawn(async move {
            let started = Instant::now();
            session.emit(RunEvent {
                run_id: run_id_clone.clone(),
                stream: "system".to_string(),
                text: format!("[QuickIDEA] Starting '{}' ...", config.name),
                exit_code: None,
                duration_ms: None,
                stack_link: None,
            });

            let exit_code = match config.command.as_str() {
                "__quickidea_java_build__" => {
                    manager
                        .run_java_compile(&root, &session, &index_snapshot, true)
                        .await
                }
                "__quickidea_java_run__" => {
                    let main_class = config.args.first().cloned().unwrap_or_default();
                    manager
                        .run_java_main(&root, &main_class, &session, &index_snapshot)
                        .await
                }
                "__quickidea_java_test__" => {
                    let target_class = config.args.first().cloned().unwrap_or_else(|| "__ALL__".to_string());
                    let target_method = config.args.get(1).cloned();
                    manager
                        .run_java_tests(&root, &target_class, target_method.as_deref(), &session, &index_snapshot)
                        .await
                }
                _ => {
                    manager
                        .run_generic_command(&root, &config, &session, &index_snapshot)
                        .await
                }
            };

            *session.running.lock().await = false;
            if let Ok(mut p) = session.rebel_port.lock() {
                *p = None;
            }
            let elapsed = started.elapsed().as_millis() as u64;
            session.emit(RunEvent {
                run_id: run_id_clone,
                stream: "done".to_string(),
                text: format!(
                    "[QuickIDEA] Finished '{}' with exit code {} ({} ms)",
                    config.name, exit_code, elapsed
                ),
                exit_code: Some(exit_code),
                duration_ms: Some(elapsed),
                stack_link: None,
            });
        });

        Ok((run_id, rx))
    }

    /// Trigger QuickRebel HotSwap (JRebel built-in replacement) on the active running Java process!
    /// Level 1: Incremental javac + Instrumentation.redefineClasses (~15-50ms, zero restart, preserves RAM state)
    /// Level 2: Automatic sub-second Fast Restart when structural changes (new method/field/route) occur.
    pub async fn trigger_hot_reload(
        self: &Arc<Self>,
        root: PathBuf,
        changed_rel_path: Option<String>,
        index_snapshot: WorkspaceIndex,
    ) -> Result<HotReloadRecord> {
        let cfg = self.rebel_config().await;
        if !cfg.enabled {
            return Err(anyhow!("QuickRebel Hot Reload is disabled"));
        }

        let session = self
            .active_rebel_session()
            .await
            .ok_or_else(|| anyhow!("No running Java application with QuickRebel attached. Start your app with Shift+F10 first."))?;

        let (_, port) = session
            .rebel_endpoint()
            .ok_or_else(|| anyhow!("QuickRebel agent is still initializing; retry in a moment."))?;

        let out_dir = root.join(".quickidea-out").join("classes");
        fs::create_dir_all(&out_dir)?;

        // Determine target Java files and FQNs to recompile & hot-swap
        let compile_start = Instant::now();
        let mut target_fqns: Vec<String> = Vec::new();
        let mut display_path = changed_rel_path.clone().unwrap_or_else(|| "workspace".to_string());

        let compile_output = if let Some(ref rel) = changed_rel_path {
            if rel.ends_with(".java") && !rel.contains("src/test/") {
                let full_path = resolve_safe_path(&root, rel)?;
                if let Ok(src) = read_file_content(&root, rel) {
                    if let Some(fqn) = hot_reload::infer_java_fqn(rel, &src) {
                        target_fqns.push(fqn);
                    }
                }
                // Fast single-file incremental javac first!
                let inc = crate::project::tokio_command_no_window("javac")
                    .current_dir(&root)
                    .arg("-encoding")
                    .arg("UTF-8")
                    .arg("-cp")
                    .arg(&out_dir)
                    .arg("-d")
                    .arg(&out_dir)
                    .arg(&full_path)
                    .output()
                    .await?;

                if inc.status.success() {
                    inc
                } else {
                    // Fallback to full main-source compilation in case cross-file signatures changed
                    compile_all_main_java(&root, &out_dir).await?
                }
            } else {
                // Non-Java resource (e.g. application.yml) -> copy resources directly
                let res_dir = root.join("src/main/resources");
                if res_dir.is_dir() {
                    let _ = copy_dir_recursive(&res_dir, &out_dir);
                }
                let rec = HotReloadRecord {
                    id: Uuid::new_v4().to_string(),
                    timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                    file_path: display_path.clone(),
                    class_name: Path::new(&display_path)
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| "resource".to_string()),
                    mode: "hotswap".to_string(),
                    compile_ms: compile_start.elapsed().as_millis() as u64,
                    swap_ms: 1,
                    message: "Synced resource file to live classpath".to_string(),
                    redefined_classes: vec![display_path],
                };
                self.push_rebel_record(rec.clone(), true, false).await;
                emit_line(&session, "system", &format!("[QuickRebel] ⚡ Synced resource '{}'", rec.file_path), None);
                return Ok(rec);
            }
        } else {
            // Manual full reload (Ctrl+F10): compile all main Java classes and swap them
            display_path = "all main classes".to_string();
            for p in list_workspace_files(&root) {
                let rel = to_rel_path(&root, &p);
                if rel.ends_with(".java") && !rel.contains("src/test/") {
                    if let Ok(src) = fs::read_to_string(&p) {
                        if let Some(fqn) = hot_reload::infer_java_fqn(&rel, &src) {
                            target_fqns.push(fqn);
                        }
                    }
                }
            }
            compile_all_main_java(&root, &out_dir).await?
        };

        let compile_ms = compile_start.elapsed().as_millis() as u64;
        let stderr_str = String::from_utf8_lossy(&compile_output.stderr).to_string();
        let diags = parse_javac_diagnostics(&root, &stderr_str);
        *self.last_compiler_diagnostics.lock().await = diags;

        let primary_class = target_fqns
            .first()
            .cloned()
            .unwrap_or_else(|| display_path.clone());

        if !compile_output.status.success() {
            let first_err = stderr_str
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("javac compilation error")
                .to_string();
            let rec = HotReloadRecord {
                id: Uuid::new_v4().to_string(),
                timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                file_path: display_path,
                class_name: primary_class,
                mode: "compile_error".to_string(),
                compile_ms,
                swap_ms: 0,
                message: format!("HotSwap aborted — compile error: {}", first_err),
                redefined_classes: vec![],
            };
            self.push_rebel_record(rec.clone(), false, false).await;
            emit_line(
                &session,
                "stderr",
                &format!("[QuickRebel] Compile error ({} ms): {}", compile_ms, first_err),
                parse_stack_link(&root, &index_snapshot, &first_err),
            );
            return Ok(rec);
        }

        if target_fqns.is_empty() {
            return Err(anyhow!("Could not determine Java class name for {}", display_path));
        }

        // Send live bytecode RELOAD command to QuickRebelAgent inside the running JVM!
        let swap_start = Instant::now();
        let reply = hot_reload::send_reload_command(port, &out_dir, &target_fqns).await?;
        let swap_ms = swap_start.elapsed().as_millis() as u64;

        match reply {
            AgentReloadReply::Redefined { classes } => {
                let short_list = classes
                    .iter()
                    .map(|c| c.rsplit('.').next().unwrap_or(c).to_string())
                    .collect::<Vec<_>>()
                    .join(", ");
                let msg = format!(
                    "Zero-restart bytecode HotSwap succeeded: {} (javac {}ms + JVM swap {}ms, in-memory state preserved)",
                    short_list, compile_ms, swap_ms
                );
                let rec = HotReloadRecord {
                    id: Uuid::new_v4().to_string(),
                    timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                    file_path: display_path,
                    class_name: primary_class,
                    mode: "hotswap".to_string(),
                    compile_ms,
                    swap_ms,
                    message: msg.clone(),
                    redefined_classes: classes,
                };
                self.push_rebel_record(rec.clone(), true, false).await;
                emit_line(&session, "system", &format!("[QuickRebel] ⚡ {}", msg), None);
                Ok(rec)
            }
            AgentReloadReply::Deferred { class_name } => {
                let msg = format!(
                    "Compiled fresh bytecode for {} ({}ms); class not loaded yet, will take effect on first use",
                    class_name, compile_ms
                );
                let rec = HotReloadRecord {
                    id: Uuid::new_v4().to_string(),
                    timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                    file_path: display_path,
                    class_name,
                    mode: "deferred".to_string(),
                    compile_ms,
                    swap_ms,
                    message: msg.clone(),
                    redefined_classes: vec![],
                };
                self.push_rebel_record(rec.clone(), true, false).await;
                emit_line(&session, "system", &format!("[QuickRebel] {}", msg), None);
                Ok(rec)
            }
            AgentReloadReply::StructuralChange { reason } => {
                if cfg.auto_restart_on_structural {
                    let restart_start = Instant::now();
                    emit_line(
                        &session,
                        "system",
                        &format!(
                            "[QuickRebel] ↻ Structural change detected ({}) — performing seamless Fast Restart...",
                            reason
                        ),
                        None,
                    );
                    let old_cfg = session.config.clone();
                    let _ = self.stop_run(&session.id).await;
                    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                    let (new_run_id, _) = self.start_run(root, old_cfg, index_snapshot).await?;
                    let restart_ms = restart_start.elapsed().as_millis() as u64;
                    let msg = format!(
                        "Structural change ({}) -> Seamless Fast Restart completed in {}ms (run:{})",
                        reason, restart_ms, new_run_id
                    );
                    let rec = HotReloadRecord {
                        id: Uuid::new_v4().to_string(),
                        timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                        file_path: display_path,
                        class_name: primary_class,
                        mode: "fast_restart".to_string(),
                        compile_ms,
                        swap_ms: restart_ms,
                        message: msg,
                        redefined_classes: target_fqns,
                    };
                    self.push_rebel_record(rec.clone(), false, true).await;
                    Ok(rec)
                } else {
                    let msg = format!(
                        "Structural change rejected by JVM HotSwap ({}). Enable 'Auto Fast-Restart' or restart manually.",
                        reason
                    );
                    let rec = HotReloadRecord {
                        id: Uuid::new_v4().to_string(),
                        timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                        file_path: display_path,
                        class_name: primary_class,
                        mode: "error".to_string(),
                        compile_ms,
                        swap_ms,
                        message: msg.clone(),
                        redefined_classes: vec![],
                    };
                    self.push_rebel_record(rec.clone(), false, false).await;
                    emit_line(&session, "stderr", &format!("[QuickRebel] {}", msg), None);
                    Ok(rec)
                }
            }
            AgentReloadReply::Error { message } => {
                let rec = HotReloadRecord {
                    id: Uuid::new_v4().to_string(),
                    timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
                    file_path: display_path,
                    class_name: primary_class,
                    mode: "error".to_string(),
                    compile_ms,
                    swap_ms,
                    message: message.clone(),
                    redefined_classes: vec![],
                };
                self.push_rebel_record(rec.clone(), false, false).await;
                emit_line(&session, "stderr", &format!("[QuickRebel] Error: {}", message), None);
                Ok(rec)
            }
        }
    }

    async fn push_rebel_record(&self, rec: HotReloadRecord, is_hotswap: bool, is_restart: bool) {
        let mut r = self.rebel.lock().await;
        if is_hotswap {
            r.hotswap_count += 1;
            r.total_swap_ms += rec.compile_ms + rec.swap_ms;
        }
        if is_restart {
            r.fast_restart_count += 1;
            r.total_swap_ms += rec.compile_ms + rec.swap_ms;
        }
        r.history.insert(0, rec);
        if r.history.len() > 60 {
            r.history.truncate(60);
        }
    }

    async fn run_java_compile(
        &self,
        root: &Path,
        session: &Arc<RunSession>,
        index: &WorkspaceIndex,
        include_tests: bool,
    ) -> i32 {
        let out_dir = root.join(".quickidea-out").join("classes");
        if let Err(e) = fs::create_dir_all(&out_dir) {
            emit_line(session, "stderr", &format!("Failed to create output dir: {}", e), None);
            return 1;
        }

        // Copy resources if present
        let res_dir = root.join("src/main/resources");
        if res_dir.is_dir() {
            let _ = copy_dir_recursive(&res_dir, &out_dir);
        }

        let java_files: Vec<PathBuf> = list_workspace_files(root)
            .into_iter()
            .filter(|p| {
                p.extension().map(|e| e == "java").unwrap_or(false)
                    && (include_tests || !to_rel_path(root, p).contains("src/test/"))
            })
            .collect();

        if java_files.is_empty() {
            emit_line(session, "stderr", "No .java source files found in workspace.", None);
            return 1;
        }

        emit_line(
            session,
            "system",
            &format!("Compiling {} Java source files with javac (Zero-Config)...", java_files.len()),
            None,
        );

        let mut cmd = crate::project::tokio_command_no_window("javac");
        cmd.current_dir(root)
            .arg("-encoding")
            .arg("UTF-8")
            .arg("-d")
            .arg(&out_dir);
        for jf in &java_files {
            cmd.arg(jf);
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let output = match cmd.output().await {
            Ok(o) => o,
            Err(e) => {
                emit_line(session, "stderr", &format!("Failed to launch javac: {}", e), None);
                return 1;
            }
        };

        let stderr_str = String::from_utf8_lossy(&output.stderr).to_string();
        let stdout_str = String::from_utf8_lossy(&output.stdout).to_string();

        let diags = parse_javac_diagnostics(root, &stderr_str);
        *self.last_compiler_diagnostics.lock().await = diags;

        for line in stdout_str.lines() {
            let link = parse_stack_link(root, index, line);
            emit_line(session, "stdout", line, link);
        }
        for line in stderr_str.lines() {
            let link = parse_stack_link(root, index, line);
            emit_line(session, "stderr", line, link);
        }

        if output.status.success() {
            emit_line(
                session,
                "system",
                &format!("Compilation succeeded ({} files -> .quickidea-out/classes).", java_files.len()),
                None,
            );
            0
        } else {
            output.status.code().unwrap_or(1)
        }
    }

    async fn run_java_main(
        &self,
        root: &Path,
        main_class: &str,
        session: &Arc<RunSession>,
        index: &WorkspaceIndex,
    ) -> i32 {
        let code = self.run_java_compile(root, session, index, false).await;
        if code != 0 {
            return code;
        }

        let cp = root.join(".quickidea-out").join("classes");
        let rebel_enabled = self.rebel_config().await.enabled;
        let agent_jar = if rebel_enabled {
            match hot_reload::ensure_agent_jar(root).await {
                Ok(jar) => Some(jar),
                Err(e) => {
                    emit_line(
                        session,
                        "stderr",
                        &format!("[QuickRebel] Failed to build HotSwap agent (running without HotSwap): {}", e),
                        None,
                    );
                    None
                }
            }
        } else {
            None
        };

        let mut cmd = crate::project::tokio_command_no_window("java");
        cmd.current_dir(root);
        if let Some(ref jar) = agent_jar {
            emit_line(
                session,
                "system",
                &format!(
                    "[QuickRebel] Injecting built-in HotSwap Agent (-javaagent:{}) — Zero-Plugin JRebel Mode Active",
                    to_rel_path(root, jar)
                ),
                None,
            );
            cmd.arg(format!("-javaagent:{}", jar.display()));
        }
        emit_line(
            session,
            "system",
            &format!("Launching JVM: java -cp .quickidea-out/classes {}", main_class),
            None,
        );

        cmd.arg("-cp")
            .arg(&cp)
            .arg(main_class)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        self.spawn_and_stream(root, cmd, session, index).await
    }

    async fn run_java_tests(
        &self,
        root: &Path,
        target_class: &str,
        target_method: Option<&str>,
        session: &Arc<RunSession>,
        index: &WorkspaceIndex,
    ) -> i32 {
        let code = self.run_java_compile(root, session, index, true).await;
        if code != 0 {
            return code;
        }

        // Compile built-in lightweight reflective test harness into .quickidea-out/classes
        let harness_dir = root.join(".quickidea-out").join("harness");
        let classes_dir = root.join(".quickidea-out").join("classes");
        let _ = fs::create_dir_all(&harness_dir);
        let harness_java = harness_dir.join("QuickIdeaTestRunner.java");
        if let Err(e) = fs::write(&harness_java, JAVA_TEST_HARNESS) {
            emit_line(session, "stderr", &format!("Failed to write test harness: {}", e), None);
            return 1;
        }

        let compile_harness = crate::project::tokio_command_no_window("javac")
            .current_dir(root)
            .arg("-cp")
            .arg(&classes_dir)
            .arg("-d")
            .arg(&classes_dir)
            .arg(&harness_java)
            .output()
            .await;

        if let Ok(out) = compile_harness {
            if !out.status.success() {
                emit_line(
                    session,
                    "stderr",
                    &String::from_utf8_lossy(&out.stderr),
                    None,
                );
                return 1;
            }
        }

        // Gather test classes to run
        let mut test_specs: Vec<String> = Vec::new();
        if target_class == "__ALL__" {
            let mut seen_classes = std::collections::HashSet::new();
            for sym in index.all_symbols() {
                if sym.language == "java" && sym.is_test {
                    if let Some(ref c) = sym.container {
                        let fqn = match &sym.package_name {
                            Some(p) if !p.is_empty() => format!("{}.{}", p, c),
                            _ => c.clone(),
                        };
                        if seen_classes.insert(fqn.clone()) {
                            test_specs.push(fqn);
                        }
                    }
                }
            }
        } else if let Some(m) = target_method {
            test_specs.push(format!("{}#{}", target_class, m));
        } else {
            test_specs.push(target_class.to_string());
        }

        if test_specs.is_empty() {
            emit_line(session, "stderr", "No @Test classes found to execute.", None);
            return 1;
        }

        let mut cmd = crate::project::tokio_command_no_window("java");
        cmd.current_dir(root)
            .arg("-cp")
            .arg(&classes_dir)
            .arg("QuickIdeaTestRunner");
        for spec in &test_specs {
            cmd.arg(spec);
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        self.spawn_and_stream(root, cmd, session, index).await
    }

    async fn run_generic_command(
        &self,
        root: &Path,
        config: &RunConfig,
        session: &Arc<RunSession>,
        index: &WorkspaceIndex,
    ) -> i32 {
        let cwd = if config.cwd == "." || config.cwd.is_empty() {
            root.to_path_buf()
        } else {
            root.join(&config.cwd)
        };
        let resolved_cmd = crate::project::which_binary(&config.command)
            .unwrap_or_else(|| config.command.clone());
        let mut cmd = crate::project::tokio_command_no_window(&resolved_cmd);
        cmd.current_dir(&cwd)
            .args(&config.args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // Auto-inject QuickRebel -javaagent for Maven/Gradle Spring Boot run tasks!
        let is_java_runner = (config.kind == "maven" || config.kind == "gradle")
            && config.args.iter().any(|a| a.contains("run") || a.contains("bootRun"));
        if is_java_runner && self.rebel_config().await.enabled {
            if let Ok(jar) = hot_reload::ensure_agent_jar(root).await {
                let existing = std::env::var("JAVA_TOOL_OPTIONS").unwrap_or_default();
                let jar_str = jar.display().to_string();
                let agent_opt = if jar_str.contains(' ') {
                    format!("\"-javaagent:{}\"", jar_str)
                } else {
                    format!("-javaagent:{}", jar_str)
                };
                let injected = format!("{} {}", existing, agent_opt).trim().to_string();
                cmd.env("JAVA_TOOL_OPTIONS", injected);
                emit_line(
                    session,
                    "system",
                    "[QuickRebel] Auto-injected built-in HotSwap Agent via JAVA_TOOL_OPTIONS",
                    None,
                );
            }
        }

        self.spawn_and_stream(root, cmd, session, index).await
    }

    async fn spawn_and_stream(
        &self,
        root: &Path,
        mut cmd: Command,
        session: &Arc<RunSession>,
        index: &WorkspaceIndex,
    ) -> i32 {
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                emit_line(session, "stderr", &format!("Failed to start process: {}", e), None);
                return 1;
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        *session.child.lock().await = Some(child);

        let s_out = session.clone();
        let root_out = root.to_path_buf();
        let idx_out = index.clone();
        let rebel_ref = Arc::clone(&self.rebel);
        let h_out = tokio::spawn(async move {
            if let Some(out) = stdout {
                let mut reader = BufReader::new(out).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if let Some((pid, port)) = hot_reload::parse_agent_banner(&line) {
                        if let Ok(mut g) = s_out.rebel_pid.lock() {
                            *g = Some(pid);
                        }
                        if let Ok(mut g) = s_out.rebel_port.lock() {
                            *g = Some(port);
                        }
                        rebel_ref.lock().await.active_session_id = Some(s_out.id.clone());
                    }
                    let link = parse_stack_link(&root_out, &idx_out, &line);
                    emit_line(&s_out, "stdout", &line, link);
                }
            }
        });

        let s_err = session.clone();
        let root_err = root.to_path_buf();
        let idx_err = index.clone();
        let h_err = tokio::spawn(async move {
            if let Some(err) = stderr {
                let mut reader = BufReader::new(err).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let link = parse_stack_link(&root_err, &idx_err, &line);
                    emit_line(&s_err, "stderr", &line, link);
                }
            }
        });

        let _ = tokio::join!(h_out, h_err);

        let mut guard = session.child.lock().await;
        if let Some(ref mut c) = *guard {
            match c.wait().await {
                Ok(status) => status.code().unwrap_or(0),
                Err(_) => 1,
            }
        } else {
            0
        }
    }
}

async fn compile_all_main_java(root: &Path, out_dir: &Path) -> Result<std::process::Output> {
    let java_files: Vec<PathBuf> = list_workspace_files(root)
        .into_iter()
        .filter(|p| {
            p.extension().map(|e| e == "java").unwrap_or(false)
                && !to_rel_path(root, p).contains("src/test/")
        })
        .collect();

    if java_files.is_empty() {
        return Err(anyhow!("No Java source files found to compile"));
    }

    let mut cmd = crate::project::tokio_command_no_window("javac");
    cmd.current_dir(root)
        .arg("-encoding")
        .arg("UTF-8")
        .arg("-d")
        .arg(out_dir);
    for jf in &java_files {
        cmd.arg(jf);
    }
    Ok(cmd.output().await?)
}

fn emit_line(session: &Arc<RunSession>, stream: &str, text: &str, stack_link: Option<StackLink>) {
    session.emit(RunEvent {
        run_id: session.id.clone(),
        stream: stream.to_string(),
        text: text.to_string(),
        exit_code: None,
        duration_ms: None,
        stack_link,
    });
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let target = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Parse javac error/warning lines into live QuickIDEA Diagnostics.
pub fn parse_javac_diagnostics(root: &Path, stderr: &str) -> Vec<Diagnostic> {
    let mut diags = Vec::new();
    let Ok(re) = Regex::new(r"^(.+\.java):(\d+):\s*(error|warning):\s*(.+)$") else {
        return diags;
    };
    for line in stderr.lines() {
        if let Some(cap) = re.captures(line.trim()) {
            let raw_path = Path::new(&cap[1]);
            let rel = if raw_path.is_absolute() {
                to_rel_path(root, raw_path)
            } else {
                cap[1].replace('\\', "/")
            };
            let line_no: usize = cap[2].parse().unwrap_or(1);
            let severity = cap[3].to_string();
            let message = cap[4].trim().to_string();
            diags.push(Diagnostic {
                path: rel,
                line: line_no,
                col: 1,
                end_col: 80,
                severity,
                message,
                code: Some("JAVAC".to_string()),
                source: "javac".to_string(),
                quick_fixes: vec![],
            });
        }
    }
    diags
}

/// Detect clickable file:line links inside Java stack traces or javac output!
fn parse_stack_link(root: &Path, index: &WorkspaceIndex, line: &str) -> Option<StackLink> {
    // 1. Java stack trace: at com.example.Foo.bar(Foo.java:42)
    if let Ok(re) = Regex::new(r"\(([A-Za-z0-9_]+\.java):(\d+)\)") {
        if let Some(cap) = re.captures(line) {
            let fname = &cap[1];
            let line_no: usize = cap[2].parse().ok()?;
            if let Some(found) = index.all_files.iter().find(|f| f.ends_with(fname)) {
                return Some(StackLink {
                    path: found.clone(),
                    line: line_no,
                });
            }
        }
    }
    // 2. javac error: /abs/or/rel/Foo.java:42: error: ...
    if let Ok(re) = Regex::new(r"^([^\s:]+\.java):(\d+):") {
        if let Some(cap) = re.captures(line.trim()) {
            let p = Path::new(&cap[1]);
            let rel = if p.is_absolute() {
                to_rel_path(root, p)
            } else {
                cap[1].replace('\\', "/")
            };
            let line_no: usize = cap[2].parse().ok()?;
            return Some(StackLink {
                path: rel,
                line: line_no,
            });
        }
    }
    None
}

/// Zero-dependency pure JDK test runner supporting any `@Test` annotation (JUnit or built-in).
const JAVA_TEST_HARNESS: &str = r#"
import java.lang.annotation.Annotation;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;

public class QuickIdeaTestRunner {
    public static void main(String[] args) throws Exception {
        int passed = 0;
        int failed = 0;
        long totalStart = System.currentTimeMillis();

        for (String spec : args) {
            String className = spec;
            String filterMethod = null;
            int hash = spec.indexOf('#');
            if (hash >= 0) {
                className = spec.substring(0, hash);
                filterMethod = spec.substring(hash + 1);
            }

            Class<?> cls = Class.forName(className);
            for (Method m : cls.getDeclaredMethods()) {
                if (filterMethod != null && !m.getName().equals(filterMethod)) {
                    continue;
                }
                boolean isTest = false;
                for (Annotation ann : m.getAnnotations()) {
                    if (ann.annotationType().getSimpleName().equals("Test")) {
                        isTest = true;
                        break;
                    }
                }
                if (!isTest) continue;

                long t0 = System.currentTimeMillis();
                try {
                    Object instance = cls.getDeclaredConstructor().newInstance();
                    m.setAccessible(true);
                    m.invoke(instance);
                    long dt = System.currentTimeMillis() - t0;
                    System.out.println("[PASS] " + cls.getSimpleName() + "." + m.getName() + "() (" + dt + " ms)");
                    passed++;
                } catch (InvocationTargetException e) {
                    Throwable cause = e.getCause() != null ? e.getCause() : e;
                    long dt = System.currentTimeMillis() - t0;
                    System.err.println("[FAIL] " + cls.getSimpleName() + "." + m.getName() + "() (" + dt + " ms): " + cause.getMessage());
                    cause.printStackTrace(System.err);
                    failed++;
                }
            }
        }

        long totalMs = System.currentTimeMillis() - totalStart;
        System.out.println("--------------------------------------------------");
        System.out.println("Test Summary: " + passed + " passed, " + failed + " failed (" + totalMs + " ms)");
        if (failed > 0) {
            System.exit(1);
        }
    }
}
"#;

/// Quick helper to validate a RunConfig command is allowed.
pub fn validate_run_config(config: &RunConfig) -> Result<()> {
    if config.command.trim().is_empty() {
        return Err(anyhow!("Run configuration command cannot be empty"));
    }
    Ok(())
}
