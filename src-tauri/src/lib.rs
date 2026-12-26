mod updater;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const ICON_GRAPHITE: &[u8] = include_bytes!("../icons/variants/graphite.png");
const ICON_PORCELAIN: &[u8] = include_bytes!("../icons/variants/porcelain.png");
const ICON_COBALT: &[u8] = include_bytes!("../icons/variants/cobalt.png");
const ICON_AURORA: &[u8] = include_bytes!("../icons/variants/aurora.png");
const ICON_SUNSET: &[u8] = include_bytes!("../icons/variants/sunset.png");
const ICON_MIDNIGHT: &[u8] = include_bytes!("../icons/variants/midnight.png");
#[cfg(target_os = "macos")]
const TRAY_TEMPLATE_ICON: &[u8] = include_bytes!("../icons/tray-template.png");

fn resolve_icon_bytes(icon_id: &str) -> &'static [u8] {
    match icon_id {
        "porcelain" => ICON_PORCELAIN,
        "cobalt" => ICON_COBALT,
        "aurora" => ICON_AURORA,
        "sunset" => ICON_SUNSET,
        "midnight" => ICON_MIDNIGHT,
        _ => ICON_GRAPHITE,
    }
}

#[cfg(target_os = "macos")]
fn set_macos_dock_icon(app: &AppHandle, bytes: &'static [u8]) {
    let _ = app.run_on_main_thread(move || {
        use objc2::{AnyThread, MainThreadMarker};
        use objc2_app_kit::{NSApplication, NSImage};
        use objc2_foundation::NSData;

        if let Some(mtm) = MainThreadMarker::new() {
            let data = NSData::with_bytes(bytes);
            if let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) {
                let ns_app = NSApplication::sharedApplication(mtm);
                unsafe {
                    ns_app.setApplicationIconImage(Some(&image));
                }
            }
        }
    });
}

#[tauri::command]
fn set_app_icon(app: AppHandle, icon_id: String) -> Result<(), String> {
    let bytes = resolve_icon_bytes(&icon_id);
    let image = Image::from_bytes(bytes).map_err(|e| format!("加载图标失败: {}", e))?;

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_icon(image.clone());
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_icon(Some(image));
    }

    #[cfg(target_os = "macos")]
    set_macos_dock_icon(&app, bytes);

    Ok(())
}

// 全局持有 Node.js 子进程句柄
static SERVER_PROCESS: Mutex<Option<std::process::Child>> = Mutex::new(None);
// 仅在托盘点击「彻底退出」或自动更新重启时置为 true
static SHOULD_QUIT: AtomicBool = AtomicBool::new(false);

pub(crate) fn prepare_for_update_shutdown() {
    SHOULD_QUIT.store(true, Ordering::SeqCst);
    kill_server_process();
}

pub(crate) fn reset_quit_flag() {
    SHOULD_QUIT.store(false, Ordering::SeqCst);
}

fn kill_server_process() {
    if let Ok(mut guard) = SERVER_PROCESS.lock() {
        if let Some(mut child) = guard.take() {
            #[cfg(target_os = "windows")]
            {
                let pid = child.id().to_string();
                let _ = std::process::Command::new("taskkill")
                    .args(["/PID", &pid, "/T", "/F"])
                    .output();
                let _ = child.kill();
            }
            #[cfg(not(target_os = "windows"))]
            {
                // 先发 SIGTERM 让 Node.js 的 process.once('SIGTERM') 钩子级联优雅关闭 WeKnora Go 子进程
                let pid = child.id().to_string();
                let _ = std::process::Command::new("kill")
                    .args(["-TERM", &pid])
                    .output();
                for _ in 0..15 {
                    if let Ok(Some(_)) = child.try_wait() {
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                let _ = child.kill();
            }
        }
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 轮询等待服务器端口就绪（25ms 高频检测，消除 500ms 冷启动空等）
#[cfg(not(debug_assertions))]
fn wait_for_server(port: u16, max_attempts: u32) -> bool {
    let attempts = max_attempts.saturating_mul(20);
    for _ in 0..attempts {
        if std::net::TcpStream::connect(format!("127.0.0.1:{}", port)).is_ok() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    false
}

/// 在 macOS / Linux 上查找可用的 Node.js 可执行文件路径
/// macOS 从 Finder / 应用程序启动 .app 时 PATH 极简，不包含 Homebrew / nvm 等路径
#[cfg(all(not(debug_assertions), not(target_os = "windows")))]
fn resolve_node_binary() -> std::path::PathBuf {
    use std::path::{Path, PathBuf};

    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin/node"),
        PathBuf::from("/usr/local/bin/node"),
        PathBuf::from("/opt/local/bin/node"),
    ];

    if let Ok(home) = std::env::var("HOME") {
        let home_path = Path::new(&home);
        candidates.push(home_path.join(".volta/bin/node"));
        candidates.push(home_path.join(".fnm/current/bin/node"));
        candidates.push(home_path.join(".asdf/shims/node"));
        candidates.push(home_path.join(".nodenv/shims/node"));

        // 扫描 ~/.nvm/versions/node/*/bin/node，按版本号降序优先选择最新版本
        let nvm_dir = home_path.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
            let mut nvm_nodes: Vec<(Vec<u32>, PathBuf)> = entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().to_string_lossy().to_string();
                    let bin = entry.path().join("bin/node");
                    if !bin.is_file() {
                        return None;
                    }
                    let ver: Vec<u32> = name
                        .trim_start_matches('v')
                        .split('.')
                        .map(|s| s.parse::<u32>().unwrap_or(0))
                        .collect();
                    Some((ver, bin))
                })
                .collect();
            nvm_nodes.sort_by(|a, b| b.0.cmp(&a.0));
            for (_, bin) in nvm_nodes {
                candidates.push(bin);
            }
        }
    }

    for candidate in candidates {
        if candidate.is_file() {
            return candidate;
        }
    }

    // 兜底：通过登录 Shell 解析用户自定义的 PATH
    for shell in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
        if let Ok(output) = std::process::Command::new(shell)
            .args(["-lc", "command -v node"])
            .output()
        {
            if output.status.success() {
                let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !resolved.is_empty() && Path::new(&resolved).is_file() {
                    return PathBuf::from(resolved);
                }
            }
        }
    }

    PathBuf::from("node")
}

/// 定位内嵌 Next.js standalone server.js
/// 兼容 Windows 便携目录（exe 同级 server/）与 macOS .app 包（Contents/Resources/server/）
#[cfg(not(debug_assertions))]
fn resolve_server_js(app: &AppHandle) -> std::path::PathBuf {
    let exe_dir = std::env::current_exe()
        .expect("无法获取 exe 路径")
        .parent()
        .expect("无法获取 exe 目录")
        .to_path_buf();

    let mut candidates = vec![exe_dir.join("server").join("server.js")];

    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("server").join("server.js"));
    }

    candidates.push(exe_dir.join("../Resources/server/server.js"));

    for path in &candidates {
        if path.is_file() {
            return path.clone();
        }
    }

    candidates.remove(0)
}

/// 定位内嵌 WeKnora Lite 运行时目录（兼容 Windows 便携目录与 macOS .app Resources）
#[cfg(not(debug_assertions))]
fn resolve_weknora_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));

    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Some(ref dir) = exe_dir {
        candidates.push(dir.join("weknora"));
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("weknora"));
    }
    if let Some(ref dir) = exe_dir {
        candidates.push(dir.join("../Resources/weknora"));
    }

    for path in candidates {
        if path.is_dir() {
            return Some(path);
        }
    }
    None
}

/// 优先定位应用内置的便携 Node.js（与编译 sqlite3 原生模块的 ABI 严格一致，开箱即用无需用户预装）
#[cfg(not(debug_assertions))]
fn resolve_bundled_node_binary(app: &AppHandle) -> Option<std::path::PathBuf> {
    let bin_name = if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "node"
    };
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));

    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Some(ref dir) = exe_dir {
        candidates.push(dir.join("runtime").join(bin_name));
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("runtime").join(bin_name));
    }
    if let Some(ref dir) = exe_dir {
        candidates.push(dir.join("../Resources/runtime").join(bin_name));
    }

    for path in candidates {
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

/// 启动 Next.js Node.js 子进程
/// Windows 下使用 CREATE_NO_WINDOW 标志隐藏控制台窗口
#[cfg(not(debug_assertions))]
fn spawn_node_server(
    app: &AppHandle,
    server_js: &std::path::Path,
    port: u16,
    db_path: &str,
    weknora_dir: Option<&std::path::Path>,
) -> Option<std::process::Child> {
    let server_dir = server_js.parent().unwrap_or(std::path::Path::new("."));
    let bundled_node = resolve_bundled_node_binary(app);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let node_bin = bundled_node.unwrap_or_else(|| std::path::PathBuf::from("node.exe"));
        let mut cmd = std::process::Command::new(&node_bin);
        cmd.arg(server_js)
            .env("PORT", port.to_string())
            .env("HOSTNAME", "127.0.0.1")
            .env("DATABASE_PATH", db_path)
            .env("WEKNORA_PORT", "38750")
            .current_dir(server_dir)
            .creation_flags(0x08000000); // CREATE_NO_WINDOW：不弹出黑色控制台
        if let Some(wk_dir) = weknora_dir {
            cmd.env("WEKNORA_RUNTIME_DIR", wk_dir);
        }
        cmd.spawn()
            .map_err(|e| eprintln!("启动 Node.js ({}) 失败: {}", node_bin.display(), e))
            .ok()
    }

    #[cfg(not(target_os = "windows"))]
    {
        let node_bin = bundled_node.unwrap_or_else(resolve_node_binary);
        let mut cmd = std::process::Command::new(&node_bin);
        if let Some(node_dir) = node_bin.parent() {
            let current_path = std::env::var("PATH").unwrap_or_default();
            let merged_path = if current_path.is_empty() {
                node_dir.to_string_lossy().to_string()
            } else {
                format!("{}:{}", node_dir.to_string_lossy(), current_path)
            };
            cmd.env("PATH", merged_path);
        }
        cmd.arg(server_js)
            .env("PORT", port.to_string())
            .env("HOSTNAME", "127.0.0.1")
            .env("DATABASE_PATH", db_path)
            .env("WEKNORA_PORT", "38750")
            .current_dir(server_dir);
        if let Some(wk_dir) = weknora_dir {
            cmd.env("WEKNORA_RUNTIME_DIR", wk_dir);
        }
        cmd.spawn()
            .map_err(|e| {
                eprintln!(
                    "启动 Node.js ({}) 失败: {}，请确认已内置或安装 Node.js 20+",
                    node_bin.display(),
                    e
                )
            })
            .ok()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 开发模式用 3000，生产用 38749（避免与 Next.js dev 端口冲突）
    let port: u16 = if cfg!(debug_assertions) { 3000 } else { 38749 };

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init());

    // 桌面端单实例锁 + 自动更新插件
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                show_main_window(app);
            }))
            .plugin(tauri_plugin_updater::Builder::new().build());
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            set_app_icon,
            updater::get_app_version,
            updater::check_for_update,
            updater::install_available_update
        ])
        .setup(move |app| {
            // ── 生产模式：启动内嵌 Next.js 服务器 ─────────────────────────
            #[cfg(not(debug_assertions))]
            {
                // 数据库存储路径（AppData\Roaming\com.newmind.app\ on Windows）
                let data_dir = app.path().app_data_dir()?;
                std::fs::create_dir_all(&data_dir).ok();
                let db_path = data_dir.join("database.sqlite");
                let db_path_str = db_path.to_string_lossy().to_string();

                // 定位内嵌 Next.js standalone server.js 与 WeKnora Lite 运行时目录
                let server_js = resolve_server_js(app.handle());
                let weknora_dir = resolve_weknora_dir(app.handle());

                if let Some(child) =
                    spawn_node_server(app.handle(), &server_js, port, &db_path_str, weknora_dir.as_deref())
                {
                    *SERVER_PROCESS.lock().unwrap() = Some(child);
                    // 等待服务器就绪，最多 15 秒
                    if !wait_for_server(port, 30) {
                        eprintln!("警告：Next.js 服务器未在预期时间内就绪，继续尝试加载...");
                    }
                }
            }

            // ── 系统托盘：常驻保活提醒、剪切板与 MCP 服务 ────────────────
            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let update_item = MenuItem::with_id(app, "check_update", "检查更新...", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "彻底退出", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &update_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("NewMind")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "show" => show_main_window(app_handle),
                    "check_update" => {
                        show_main_window(app_handle);
                        let _ = app_handle.emit("updater://open-check", ());
                    }
                    "quit" => {
                        SHOULD_QUIT.store(true, Ordering::SeqCst);
                        kill_server_process();
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            #[cfg(target_os = "macos")]
            if let Ok(tray_icon) = Image::from_bytes(TRAY_TEMPLATE_ICON) {
                tray_builder = tray_builder.icon_templated(tray_icon);
            }

            #[cfg(not(target_os = "macos"))]
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            // ── 创建主窗口 ─────────────────────────────────────────────────
            let url = format!("http://127.0.0.1:{}", port);
            let window_builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(url.parse().expect("无效的 URL")),
            );

            #[cfg(target_os = "windows")]
            let window_builder = window_builder.disable_drag_drop_handler();

            #[cfg(target_os = "macos")]
            let window_builder = window_builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);

            window_builder
                .title("NewMind")
                .inner_size(1240.0, 840.0)
                .min_inner_size(920.0, 600.0)
                .center()
                .build()?;

            Ok(())
        })
        // 关闭窗口时隐藏到系统托盘，保持后台服务运行
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !SHOULD_QUIT.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("构建 Tauri 应用失败");

    app.run(|app_handle, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                show_main_window(app_handle);
            }
        }
        RunEvent::Exit => {
            kill_server_process();
        }
        _ => {
            let _ = app_handle;
        }
    });
}
