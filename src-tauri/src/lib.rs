use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn copy_dir_if_missing(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_if_missing(&from, &to)?;
        } else if !to.exists() {
            let _ = fs::copy(&from, &to);
        }
    }
    Ok(())
}

fn resolve_initial_workspace(resource_dir: Option<PathBuf>) -> PathBuf {
    // 1. Explicit CLI folder argument (`QuickIDEA.exe D:\work\code\my-app`)
    if let Some(arg) = std::env::args().nth(1).map(PathBuf::from) {
        if arg.is_dir() {
            return arg;
        }
    }

    // 2. Local development checkout (`examples/spring-demo`)
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    for cand in [
        cwd.join("examples/spring-demo"),
        cwd.parent()
            .map(|p| p.join("examples/spring-demo"))
            .unwrap_or_default(),
    ] {
        if cand.is_dir() {
            return cand;
        }
    }

    // 3. Installed / portable Windows exe: prepare a safe writable user workspace
    //    and seed it with the bundled Spring Boot + QuickRebel demo on first launch.
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let demo_dir = home.join("QuickIDEA-Demo");

    if !demo_dir.join("pom.xml").exists() {
        let mut bundled_sources = Vec::new();
        if let Some(res) = resource_dir {
            bundled_sources.push(res.join("spring-demo"));
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                bundled_sources.push(exe_dir.join("spring-demo"));
                bundled_sources.push(exe_dir.join("examples/spring-demo"));
            }
        }
        if let Some(src) = bundled_sources.into_iter().find(|p| p.is_dir()) {
            let _ = copy_dir_if_missing(&src, &demo_dir);
        } else {
            let _ = fs::create_dir_all(&demo_dir);
        }
    }

    demo_dir
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let resource_dir = app.path().resource_dir().ok();
            let workspace = resolve_initial_workspace(resource_dir);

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
