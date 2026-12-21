use anyhow::Result;
use clap::Parser;
use std::path::PathBuf;
use tracing_subscriber::EnvFilter;

#[derive(Parser, Debug)]
#[command(
    name = "quickidea",
    version,
    about = "QuickIDEA — Ultra-fast, low-memory, zero-plugin JetBrains IDEA-style IDE in Rust"
)]
struct Cli {
    /// Workspace directory to open (defaults to bundled examples/spring-demo if present, else current dir)
    #[arg(value_name = "WORKSPACE")]
    workspace: Option<PathBuf>,

    /// Bind host address
    #[arg(long, default_value = "127.0.0.1")]
    host: String,

    /// Bind port
    #[arg(short, long, default_value_t = 17890)]
    port: u16,

    /// Path to built frontend/dist directory
    #[arg(long)]
    frontend_dir: Option<PathBuf>,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    let cwd = std::env::current_dir()?;

    let workspace = match cli.workspace {
        Some(p) => p,
        None => {
            let demo = cwd.join("examples/spring-demo");
            if demo.is_dir() {
                demo
            } else {
                cwd.clone()
            }
        }
    };

    let frontend_dir = cli.frontend_dir.or_else(|| {
        let candidates = [
            cwd.join("frontend/dist"),
            std::env::current_exe()
                .ok()
                .and_then(|e| e.parent().map(|p| p.join("frontend-dist")))
                .unwrap_or_default(),
        ];
        candidates.into_iter().find(|p| p.is_dir())
    });

    let started = std::time::Instant::now();
    let (handle, join) =
        quickidea_server::start_server(workspace.clone(), frontend_dir.clone(), &cli.host, cli.port)
            .await?;

    let stats = handle.engine.index_snapshot().await.stats();
    let metrics = handle.engine.metrics_snapshot().await;

    // Warm toolchain discovery cache asynchronously without delaying startup
    tokio::task::spawn_blocking(|| {
        let _ = quickidea_core::project::discover_toolchains();
    });

    println!();
    println!("  QuickIDEA v{} — Zero-Plugin Rust IDE Engine", env!("CARGO_PKG_VERSION"));
    println!("  -----------------------------------------------------------");
    println!("  URL        : http://{}", handle.addr);
    println!("  Workspace  : {}", workspace.display());
    println!(
        "  Indexed    : {} files, {} symbols, {} endpoints in {} ms",
        stats.files_indexed, stats.symbols_indexed, stats.endpoints_found, stats.index_duration_ms
    );
    println!(
        "  Startup    : {} ms | Memory (RSS): {:.1} MB",
        started.elapsed().as_millis(),
        metrics.rss_mb
    );
    if let Some(ref fdir) = frontend_dir {
        println!("  UI Bundle  : {}", fdir.display());
    }
    println!("  -----------------------------------------------------------");
    println!();

    join.await?;
    Ok(())
}
