pub mod api;

use anyhow::Result;
use axum::Router;
use quickidea_core::QuickIdeaEngine;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

pub struct ServerHandle {
    pub addr: SocketAddr,
    pub engine: Arc<QuickIdeaEngine>,
}

/// Build full Axum router with REST/WS API and optional static frontend bundle.
pub fn build_app(engine: Arc<QuickIdeaEngine>, frontend_dir: Option<PathBuf>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let mut router = Router::new().nest("/api", api::api_router(engine));

    if let Some(dir) = frontend_dir {
        if dir.is_dir() {
            let index = dir.join("index.html");
            let static_service = ServeDir::new(&dir).not_found_service(ServeFile::new(index));
            router = router.fallback_service(static_service);
        }
    }

    router.layer(cors)
}

/// Start QuickIDEA server on the given host/port (use port 0 for ephemeral desktop port).
pub async fn start_server(
    workspace_root: PathBuf,
    frontend_dir: Option<PathBuf>,
    host: &str,
    port: u16,
) -> Result<(ServerHandle, tokio::task::JoinHandle<()>)> {
    let engine = Arc::new(QuickIdeaEngine::new(workspace_root)?);
    let app = build_app(Arc::clone(&engine), frontend_dir);
    let listener = TcpListener::bind(format!("{}:{}", host, port)).await?;
    let addr = listener.local_addr()?;

    let join = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok((ServerHandle { addr, engine }, join))
}
