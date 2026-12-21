use std::path::PathBuf;
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let workspace = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| {
            let candidates = [
                cwd.join("examples/spring-demo"),
                cwd.parent()
                    .map(|p| p.join("examples/spring-demo"))
                    .unwrap_or_default(),
            ];
            candidates
                .into_iter()
                .find(|p| p.is_dir())
                .unwrap_or(cwd)
        });

    // Boot embedded Rust IDE core on an ephemeral loopback port before opening WebView.
    let api_base = std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("Failed to create QuickIDEA Tokio runtime");
        let (handle, join) = rt
            .block_on(quickidea_server::start_server(
                workspace,
                None,
                "127.0.0.1",
                0,
            ))
            .expect("Failed to start embedded QuickIDEA core engine");
        let base = format!("http://{}", handle.addr);
        std::thread::spawn(move || {
            let _ = rt.block_on(join);
        });
        base
    })
    .join()
    .expect("Failed to initialize QuickIDEA backend");

    let init_script = format!(
        "window.__QUICKIDEA_API_BASE__ = {};",
        serde_json::to_string(&api_base).unwrap()
    );

    tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("QuickIDEA — Zero-Plugin Fast IDE")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1024.0, 640.0)
                .resizable(true)
                .center()
                .initialization_script(&init_script)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running QuickIDEA desktop application");
}
