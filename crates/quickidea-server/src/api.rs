use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path as AxumPath, Query, State,
    },
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use quickidea_core::{
    database, git, http_client, intelligence, models::*, runner, workspace, QuickIdeaEngine,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub type SharedEngine = Arc<QuickIdeaEngine>;

#[derive(Serialize)]
struct ErrorBody {
    error: String,
}

fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<ErrorBody>) {
    (status, Json(ErrorBody { error: msg.into() }))
}

pub fn api_router(engine: SharedEngine) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/project", get(get_project))
        .route("/workspace/open", post(open_workspace))
        .route("/workspace/reindex", post(reindex_workspace))
        .route("/fs/browse", get(fs_browse))
        .route("/files/tree", get(get_file_tree))
        .route("/files/read", get(read_file))
        .route("/files/write", post(write_file))
        .route("/files/create", post(create_file))
        .route("/files/rename", post(rename_file))
        .route("/files/delete", post(delete_file))
        .route("/search/everywhere", get(search_everywhere))
        .route("/search/files", post(find_in_files))
        .route("/symbols/file", get(file_symbols))
        .route("/spring/endpoints", get(spring_endpoints))
        .route("/spring/beans", get(spring_beans))
        .route("/todos", get(all_todos))
        .route("/intel/complete", post(intel_complete))
        .route("/intel/definition", post(intel_definition))
        .route("/intel/usages", get(intel_usages))
        .route("/intel/hover", post(intel_hover))
        .route("/intel/diagnostics", post(intel_diagnostics))
        .route("/intel/diagnostics/all", get(intel_diagnostics_all))
        .route("/intel/format", post(intel_format))
        .route("/intel/optimize-imports", post(intel_optimize_imports))
        .route("/intel/generate", post(intel_generate))
        .route("/intel/rename", post(intel_rename))
        .route("/run/start", post(run_start))
        .route("/run/stop", post(run_stop))
        .route("/run/ws/{run_id}", get(run_ws))
        .route("/rebel/status", get(rebel_status))
        .route("/rebel/config", post(rebel_config))
        .route("/rebel/reload", post(rebel_reload))
        .route("/rebel/clear", post(rebel_clear))
        .route("/git/status", get(git_status))
        .route("/git/diff", get(git_diff))
        .route("/git/line-diffs", get(git_line_diffs))
        .route("/git/blame", get(git_blame))
        .route("/git/stage", post(git_stage))
        .route("/git/unstage", post(git_unstage))
        .route("/git/commit", post(git_commit))
        .route("/git/checkout", post(git_checkout))
        .route("/terminal/ws", get(terminal_ws))
        .route("/http/send", post(http_send))
        .route("/db/list", get(db_list))
        .route("/db/schema", get(db_schema))
        .route("/db/query", post(db_query))
        .route("/metrics", get(get_metrics))
        .with_state(engine)
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "status": "ok",
        "engine": "quickidea-core",
        "version": env!("CARGO_PKG_VERSION"),
        "zero_plugin_mode": true,
        "quickrebel_builtin": true
    }))
}

async fn get_project(State(engine): State<SharedEngine>) -> Json<ProjectProfile> {
    Json(engine.project_profile().await)
}

#[derive(Deserialize)]
struct OpenWorkspaceReq {
    path: String,
}

async fn open_workspace(
    State(engine): State<SharedEngine>,
    Json(req): Json<OpenWorkspaceReq>,
) -> impl IntoResponse {
    match engine.switch_workspace(PathBuf::from(req.path)).await {
        Ok(profile) => Ok(Json(profile)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn reindex_workspace(State(engine): State<SharedEngine>) -> Json<IndexStats> {
    Json(engine.reindex_all().await)
}

#[derive(Deserialize)]
struct BrowseQuery {
    path: Option<String>,
}

async fn fs_browse(Query(q): Query<BrowseQuery>) -> impl IntoResponse {
    let target = q.path;
    let res = tokio::task::spawn_blocking(move || workspace::browse_directories(target.as_deref()))
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    match res {
        Ok(listing) => Ok(Json(listing)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct TreeQuery {
    compact: Option<bool>,
}

async fn get_file_tree(
    State(engine): State<SharedEngine>,
    Query(q): Query<TreeQuery>,
) -> impl IntoResponse {
    match engine.file_tree(q.compact.unwrap_or(true)).await {
        Ok(tree) => Ok(Json(tree)),
        Err(e) => Err(err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
}

#[derive(Deserialize)]
struct PathQuery {
    path: String,
}

async fn read_file(
    State(engine): State<SharedEngine>,
    Query(q): Query<PathQuery>,
) -> impl IntoResponse {
    match engine.read_file(&q.path).await {
        Ok(content) => {
            let lang = workspace::detect_language(Path::new(&q.path));
            let symbols = engine.file_symbols(&q.path).await;
            let diagnostics = engine.diagnose_file(&q.path, &content).await;
            let root = engine.workspace_root().await;
            let rel_for_git = q.path.clone();
            let line_diffs = if git::has_git_repo(&root) {
                tokio::task::spawn_blocking(move || git::git_line_diffs(&root, &rel_for_git))
                    .await
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            Ok(Json(serde_json::json!({
                "path": q.path,
                "language": lang,
                "content": content,
                "symbols": symbols,
                "diagnostics": diagnostics,
                "line_diffs": line_diffs,
            })))
        }
        Err(e) => Err(err_resp(StatusCode::NOT_FOUND, e.to_string())),
    }
}

#[derive(Deserialize)]
struct WriteFileReq {
    path: String,
    content: String,
}

async fn write_file(
    State(engine): State<SharedEngine>,
    Json(req): Json<WriteFileReq>,
) -> impl IntoResponse {
    match engine.write_file(&req.path, &req.content).await {
        Ok((diagnostics, hot_reload)) => {
            let symbols = engine.file_symbols(&req.path).await;
            let root = engine.workspace_root().await;
            let line_diffs = git::git_line_diffs(&root, &req.path);
            let rebel_status = engine.rebel_status().await;
            Ok(Json(serde_json::json!({
                "ok": true,
                "diagnostics": diagnostics,
                "symbols": symbols,
                "line_diffs": line_diffs,
                "hot_reload": hot_reload,
                "rebel_status": rebel_status,
            })))
        }
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct CreateFileReq {
    path: String,
    is_dir: Option<bool>,
    java_template: Option<String>,
}

async fn create_file(
    State(engine): State<SharedEngine>,
    Json(req): Json<CreateFileReq>,
) -> impl IntoResponse {
    match engine
        .create_entry(
            &req.path,
            req.is_dir.unwrap_or(false),
            req.java_template.as_deref(),
        )
        .await
    {
        Ok(content) => Ok(Json(serde_json::json!({
            "ok": true,
            "path": req.path,
            "content": content,
        }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct RenameFileReq {
    old_path: String,
    new_path: String,
}

async fn rename_file(
    State(engine): State<SharedEngine>,
    Json(req): Json<RenameFileReq>,
) -> impl IntoResponse {
    match engine.rename_entry(&req.old_path, &req.new_path).await {
        Ok(()) => Ok(Json(serde_json::json!({ "ok": true }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct DeleteFileReq {
    path: String,
}

async fn delete_file(
    State(engine): State<SharedEngine>,
    Json(req): Json<DeleteFileReq>,
) -> impl IntoResponse {
    match engine.delete_entry(&req.path).await {
        Ok(()) => Ok(Json(serde_json::json!({ "ok": true }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct SearchEverywhereQuery {
    q: Option<String>,
    scope: Option<String>,
}

async fn search_everywhere(
    State(engine): State<SharedEngine>,
    Query(q): Query<SearchEverywhereQuery>,
) -> Json<Vec<SearchEverywhereItem>> {
    Json(
        engine
            .search_everywhere(
                q.q.as_deref().unwrap_or(""),
                q.scope.as_deref().unwrap_or("all"),
            )
            .await,
    )
}

#[derive(Deserialize)]
struct FindInFilesReq {
    query: String,
    case_sensitive: Option<bool>,
    use_regex: Option<bool>,
    glob: Option<String>,
}

async fn find_in_files(
    State(engine): State<SharedEngine>,
    Json(req): Json<FindInFilesReq>,
) -> impl IntoResponse {
    match engine
        .find_in_files(
            &req.query,
            req.case_sensitive.unwrap_or(false),
            req.use_regex.unwrap_or(false),
            req.glob.as_deref(),
        )
        .await
    {
        Ok(matches) => Ok(Json(matches)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn file_symbols(
    State(engine): State<SharedEngine>,
    Query(q): Query<PathQuery>,
) -> Json<Vec<IndexedSymbol>> {
    Json(engine.file_symbols(&q.path).await)
}

async fn spring_endpoints(State(engine): State<SharedEngine>) -> Json<Vec<SpringEndpoint>> {
    Json(engine.all_endpoints().await)
}

async fn spring_beans(State(engine): State<SharedEngine>) -> Json<Vec<SpringBean>> {
    Json(engine.all_beans().await)
}

async fn all_todos(State(engine): State<SharedEngine>) -> Json<Vec<TodoItem>> {
    Json(engine.all_todos().await)
}

#[derive(Deserialize)]
struct CursorReq {
    path: String,
    content: String,
    line: usize,
    col: usize,
}

async fn intel_complete(
    State(engine): State<SharedEngine>,
    Json(req): Json<CursorReq>,
) -> Json<Vec<CompletionItem>> {
    Json(engine.complete(&req.path, &req.content, req.line, req.col).await)
}

async fn intel_definition(
    State(engine): State<SharedEngine>,
    Json(req): Json<CursorReq>,
) -> Json<Vec<Location>> {
    Json(
        engine
            .go_to_definition(&req.path, &req.content, req.line, req.col)
            .await,
    )
}

#[derive(Deserialize)]
struct SymbolQuery {
    symbol: String,
}

async fn intel_usages(
    State(engine): State<SharedEngine>,
    Query(q): Query<SymbolQuery>,
) -> Json<Vec<Location>> {
    Json(engine.find_usages(&q.symbol).await)
}

async fn intel_hover(
    State(engine): State<SharedEngine>,
    Json(req): Json<CursorReq>,
) -> Json<Option<HoverInfo>> {
    Json(engine.hover(&req.path, &req.content, req.line, req.col).await)
}

#[derive(Deserialize)]
struct DiagReq {
    path: String,
    content: String,
}

async fn intel_diagnostics(
    State(engine): State<SharedEngine>,
    Json(req): Json<DiagReq>,
) -> Json<Vec<Diagnostic>> {
    Json(engine.diagnose_file(&req.path, &req.content).await)
}

async fn intel_diagnostics_all(State(engine): State<SharedEngine>) -> Json<Vec<Diagnostic>> {
    Json(engine.all_diagnostics().await)
}

#[derive(Deserialize)]
struct FormatReq {
    path: String,
    content: String,
}

async fn intel_format(Json(req): Json<FormatReq>) -> Json<serde_json::Value> {
    let lang = workspace::detect_language(Path::new(&req.path)).unwrap_or_default();
    let formatted = intelligence::format_code(&lang, &req.content);
    Json(serde_json::json!({ "content": formatted }))
}

#[derive(Deserialize)]
struct ContentOnlyReq {
    content: String,
}

async fn intel_optimize_imports(Json(req): Json<ContentOnlyReq>) -> Json<serde_json::Value> {
    let updated = intelligence::optimize_java_imports(&req.content);
    Json(serde_json::json!({ "content": updated }))
}

#[derive(Deserialize)]
struct GenerateReq {
    content: String,
    kind: String,
}

async fn intel_generate(Json(req): Json<GenerateReq>) -> Json<serde_json::Value> {
    let snippet = intelligence::generate_java_boilerplate(&req.content, &req.kind);
    Json(serde_json::json!({ "snippet": snippet }))
}

#[derive(Deserialize)]
struct RenameSymbolReq {
    old_name: String,
    new_name: String,
    apply: Option<bool>,
}

async fn intel_rename(
    State(engine): State<SharedEngine>,
    Json(req): Json<RenameSymbolReq>,
) -> impl IntoResponse {
    match engine
        .rename_symbol(&req.old_name, &req.new_name, req.apply.unwrap_or(true))
        .await
    {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn run_start(
    State(engine): State<SharedEngine>,
    Json(config): Json<RunConfig>,
) -> impl IntoResponse {
    if let Err(e) = runner::validate_run_config(&config) {
        return Err(err_resp(StatusCode::BAD_REQUEST, e.to_string()));
    }
    let root = engine.workspace_root().await;
    let idx = engine.index_snapshot().await;
    match engine.runner.start_run(root, config, idx).await {
        Ok((run_id, _rx)) => Ok(Json(serde_json::json!({ "run_id": run_id }))),
        Err(e) => Err(err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
}

#[derive(Deserialize)]
struct StopRunReq {
    run_id: String,
}

async fn run_stop(
    State(engine): State<SharedEngine>,
    Json(req): Json<StopRunReq>,
) -> impl IntoResponse {
    match engine.runner.stop_run(&req.run_id).await {
        Ok(()) => Ok(Json(serde_json::json!({ "ok": true }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn run_ws(
    State(engine): State<SharedEngine>,
    AxumPath(run_id): AxumPath<String>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_run_socket(engine, run_id, socket))
}

async fn handle_run_socket(engine: SharedEngine, run_id: String, mut socket: WebSocket) {
    let Some((history, mut rx, still_running)) = engine.runner.subscribe_with_history(&run_id).await else {
        let _ = socket
            .send(Message::Text(
                serde_json::json!({ "stream": "stderr", "text": "Run session not found" })
                    .to_string()
                    .into(),
            ))
            .await;
        return;
    };

    let mut sent_done = false;
    for ev in history {
        if ev.stream == "done" {
            sent_done = true;
        }
        if let Ok(json) = serde_json::to_string(&ev) {
            if socket.send(Message::Text(json.into())).await.is_err() {
                return;
            }
        }
    }

    if !still_running && sent_done {
        return;
    }

    while let Ok(ev) = rx.recv().await {
        let is_done = ev.stream == "done";
        if let Ok(json) = serde_json::to_string(&ev) {
            if socket.send(Message::Text(json.into())).await.is_err() {
                break;
            }
        }
        if is_done {
            break;
        }
    }
}

async fn git_status(State(engine): State<SharedEngine>) -> Json<GitStatusResponse> {
    let root = engine.workspace_root().await;
    let res = tokio::task::spawn_blocking(move || git::git_status(&root))
        .await
        .unwrap_or(GitStatusResponse {
            is_repo: false,
            branch: "no-git".to_string(),
            branches: vec![],
            changes: vec![],
            recent_commits: vec![],
        });
    Json(res)
}

#[derive(Deserialize)]
struct GitDiffQuery {
    path: Option<String>,
    staged: Option<bool>,
}

async fn git_diff(
    State(engine): State<SharedEngine>,
    Query(q): Query<GitDiffQuery>,
) -> impl IntoResponse {
    let root = engine.workspace_root().await;
    match git::git_diff(&root, q.path.as_deref(), q.staged.unwrap_or(false)) {
        Ok(diff) => Ok(Json(serde_json::json!({ "diff": diff }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn git_line_diffs(
    State(engine): State<SharedEngine>,
    Query(q): Query<PathQuery>,
) -> Json<Vec<GitLineDiff>> {
    let root = engine.workspace_root().await;
    Json(git::git_line_diffs(&root, &q.path))
}

#[derive(Deserialize)]
struct GitBlameQuery {
    path: String,
    line: usize,
}

async fn git_blame(
    State(engine): State<SharedEngine>,
    Query(q): Query<GitBlameQuery>,
) -> Json<Option<GitBlameInfo>> {
    let root = engine.workspace_root().await;
    Json(git::git_blame_line(&root, &q.path, q.line))
}

#[derive(Deserialize)]
struct GitPathsReq {
    paths: Vec<String>,
}

async fn git_stage(
    State(engine): State<SharedEngine>,
    Json(req): Json<GitPathsReq>,
) -> impl IntoResponse {
    let root = engine.workspace_root().await;
    match git::git_stage(&root, &req.paths) {
        Ok(_) => Ok(Json(serde_json::json!({ "ok": true }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn git_unstage(
    State(engine): State<SharedEngine>,
    Json(req): Json<GitPathsReq>,
) -> impl IntoResponse {
    let root = engine.workspace_root().await;
    match git::git_unstage(&root, &req.paths) {
        Ok(_) => Ok(Json(serde_json::json!({ "ok": true }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct GitCommitReq {
    message: String,
}

async fn git_commit(
    State(engine): State<SharedEngine>,
    Json(req): Json<GitCommitReq>,
) -> impl IntoResponse {
    let root = engine.workspace_root().await;
    match git::git_commit(&root, &req.message) {
        Ok(out) => Ok(Json(serde_json::json!({ "ok": true, "output": out }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct GitCheckoutReq {
    branch: String,
}

async fn git_checkout(
    State(engine): State<SharedEngine>,
    Json(req): Json<GitCheckoutReq>,
) -> impl IntoResponse {
    let root = engine.workspace_root().await;
    match git::git_checkout(&root, &req.branch) {
        Ok(out) => Ok(Json(serde_json::json!({ "ok": true, "output": out }))),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct TermClientMsg {
    #[serde(rename = "type")]
    msg_type: String,
    data: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
}

async fn terminal_ws(
    State(engine): State<SharedEngine>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_terminal_socket(engine, socket))
}

async fn handle_terminal_socket(engine: SharedEngine, mut socket: WebSocket) {
    let cwd = engine.workspace_root().await;
    let Ok((term_id, mut rx)) = engine.terminal.create_session(&cwd, 110, 24).await else {
        let _ = socket
            .send(Message::Text(
                serde_json::json!({ "type": "output", "data": "Failed to open PTY session\r\n" })
                    .to_string()
                    .into(),
            ))
            .await;
        return;
    };

    let Some(session) = engine.terminal.get(&term_id).await else {
        return;
    };

    loop {
        tokio::select! {
            out = rx.recv() => {
                match out {
                    Ok(chunk) => {
                        let payload = serde_json::json!({ "type": "output", "data": chunk }).to_string();
                        if socket.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(msg) = serde_json::from_str::<TermClientMsg>(&txt) {
                            match msg.msg_type.as_str() {
                                "input" => {
                                    if let Some(d) = msg.data {
                                        let _ = session.write_input(&d);
                                    }
                                }
                                "resize" => {
                                    let _ = session.resize(msg.cols.unwrap_or(100), msg.rows.unwrap_or(24));
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }

    engine.terminal.close(&term_id).await;
}

async fn http_send(Json(spec): Json<HttpRequestSpec>) -> impl IntoResponse {
    match http_client::send_http_request(spec).await {
        Ok(resp) => Ok(Json(resp)),
        Err(e) => Err(err_resp(StatusCode::BAD_GATEWAY, e.to_string())),
    }
}

async fn db_list(State(engine): State<SharedEngine>) -> Json<Vec<String>> {
    Json(engine.discover_databases().await)
}

#[derive(Deserialize)]
struct DbSchemaQuery {
    db: String,
}

async fn db_schema(
    State(engine): State<SharedEngine>,
    Query(q): Query<DbSchemaQuery>,
) -> impl IntoResponse {
    let root = engine.workspace_root().await;
    match database::inspect_sqlite_schema(&root, &q.db) {
        Ok(tables) => Ok(Json(tables)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

#[derive(Deserialize)]
struct DbQueryReq {
    db: String,
    sql: String,
}

async fn db_query(
    State(engine): State<SharedEngine>,
    Json(req): Json<DbQueryReq>,
) -> impl IntoResponse {
    let root = engine.workspace_root().await;
    match database::execute_sqlite_query(&root, &req.db, &req.sql) {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn get_metrics(State(engine): State<SharedEngine>) -> Json<SystemMetrics> {
    Json(engine.metrics_snapshot().await)
}

async fn rebel_status(State(engine): State<SharedEngine>) -> Json<HotReloadStatus> {
    Json(engine.rebel_status().await)
}

async fn rebel_config(
    State(engine): State<SharedEngine>,
    Json(cfg): Json<HotReloadConfig>,
) -> Json<HotReloadStatus> {
    Json(engine.set_rebel_config(cfg).await)
}

#[derive(Deserialize)]
struct RebelReloadReq {
    path: Option<String>,
}

async fn rebel_reload(
    State(engine): State<SharedEngine>,
    Json(req): Json<RebelReloadReq>,
) -> impl IntoResponse {
    match engine.trigger_hot_reload(req.path).await {
        Ok(record) => {
            let status = engine.rebel_status().await;
            Ok(Json(serde_json::json!({
                "record": record,
                "status": status,
            })))
        }
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e.to_string())),
    }
}

async fn rebel_clear(State(engine): State<SharedEngine>) -> Json<HotReloadStatus> {
    Json(engine.clear_rebel_history().await)
}

