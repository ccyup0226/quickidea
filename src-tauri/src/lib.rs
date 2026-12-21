use std::path::PathBuf;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let workspace = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| {
            let demo = cwd.join("examples/spring-demo");
            if demo.is_dir() {
                demo
            } else {
                cwd
            }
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
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.eval(&init_script);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running QuickIDEA desktop application");
}
