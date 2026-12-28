use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
static PENDING_UPDATE: Mutex<Option<Update>> = Mutex::new(None);
static IS_INSTALLING: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        return Ok(UpdateCheckResult {
            available: false,
            current_version,
            version: None,
            body: None,
            date: None,
        });
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let updater = app.updater().map_err(|e| {
            eprintln!("[updater] init failed: {}", e);
            "暂时无法检查更新，请重启应用后重试".to_string()
        })?;

        let update = updater.check().await.map_err(|e| {
            eprintln!("[updater] check failed: {}", e);
            "检查更新失败，请检查网络连接后重试".to_string()
        })?;

        match update {
            Some(found) => {
                let result = UpdateCheckResult {
                    available: true,
                    current_version: found.current_version.clone(),
                    version: Some(found.version.clone()),
                    body: found.body.clone(),
                    date: found.date.map(|d| d.to_string()),
                };
                if let Ok(mut guard) = PENDING_UPDATE.lock() {
                    *guard = Some(found);
                }
                Ok(result)
            }
            None => {
                if let Ok(mut guard) = PENDING_UPDATE.lock() {
                    *guard = None;
                }
                Ok(UpdateCheckResult {
                    available: false,
                    current_version,
                    version: None,
                    body: None,
                    date: None,
                })
            }
        }
    }
}

#[tauri::command]
pub async fn install_available_update(app: AppHandle) -> Result<(), String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = app;
        return Err("当前平台暂不支持应用内自动更新".to_string());
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if IS_INSTALLING.swap(true, Ordering::SeqCst) {
            return Err("更新正在下载或安装中，请稍候".to_string());
        }

        let result = run_install_flow(&app).await;
        if result.is_err() {
            IS_INSTALLING.store(false, Ordering::SeqCst);
        }
        result
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
async fn run_install_flow(app: &AppHandle) -> Result<(), String> {
    let cached = PENDING_UPDATE
        .lock()
        .ok()
        .and_then(|mut guard| guard.take());

    let update = match cached {
        Some(u) => u,
        None => {
            let updater = app.updater().map_err(|e| {
                eprintln!("[updater] init failed during install: {}", e);
                "暂时无法检查更新，请重启应用后重试".to_string()
            })?;
            updater
                .check()
                .await
                .map_err(|e| {
                    eprintln!("[updater] fetch metadata failed: {}", e);
                    "获取更新信息失败，请检查网络连接后重试".to_string()
                })?
                .ok_or_else(|| "当前已是最新版本".to_string())?
        }
    };

    let _ = app.emit(
        "updater://progress",
        UpdateProgressEvent {
            stage: "downloading".to_string(),
            downloaded: 0,
            total: None,
            percent: Some(0),
        },
    );

    let app_for_progress = app.clone();
    let app_for_finish = app.clone();
    let mut downloaded: u64 = 0;
    let mut total_size: Option<u64> = None;
    let mut last_emit: Option<Instant> = None;

    let bytes = update
        .download(
            move |chunk_length, content_length| {
                downloaded = downloaded.saturating_add(chunk_length as u64);
                if content_length.is_some() {
                    total_size = content_length;
                }
                let now = Instant::now();
                let reached_end = total_size.map(|t| downloaded >= t).unwrap_or(false);
                let interval_elapsed = last_emit
                    .map(|prev| now.duration_since(prev) >= Duration::from_millis(120))
                    .unwrap_or(true);
                if reached_end || interval_elapsed {
                    last_emit = Some(now);
                    let percent = total_size.and_then(|t| {
                        if t == 0 {
                            None
                        } else {
                            Some(((downloaded.saturating_mul(100)) / t).min(100) as u8)
                        }
                    });
                    let _ = app_for_progress.emit(
                        "updater://progress",
                        UpdateProgressEvent {
                            stage: "downloading".to_string(),
                            downloaded,
                            total: total_size,
                            percent,
                        },
                    );
                }
            },
            move || {
                let _ = app_for_finish.emit(
                    "updater://progress",
                    UpdateProgressEvent {
                        stage: "verifying".to_string(),
                        downloaded: 0,
                        total: None,
                        percent: Some(100),
                    },
                );
            },
        )
        .await
        .map_err(|e| {
            eprintln!("[updater] download/verify failed: {}", e);
            "更新包下载失败或文件不完整，请检查网络后重试".to_string()
        })?;

    let _ = app.emit(
        "updater://progress",
        UpdateProgressEvent {
            stage: "installing".to_string(),
            downloaded: bytes.len() as u64,
            total: Some(bytes.len() as u64),
            percent: Some(100),
        },
    );

    // 关键步骤：下载与签名校验全部通过后，先优雅终止内嵌 Node.js + WeKnora Lite 子进程，
    // 释放 38749/38750 端口与 Windows 文件锁，再执行原子替换并重启应用。
    crate::prepare_for_update_shutdown();

    if let Err(err) = update.install(bytes) {
        eprintln!("[updater] install failed: {}", err);
        crate::reset_quit_flag();
        let app_for_recover = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::restart_backend_server_after_failed_update(&app_for_recover);
        })
        .await;
        return Err("安装更新失败，已自动恢复本地服务，请稍后重试".to_string());
    }

    app.restart();
}
