use crate::backup;
use crate::db::{
    AppSettings, CompletionInfo, DashboardStats, Database, DbStatus, GameRecord,
    HardwareProfileRecord, MergeSummary, SampleRecord, ScanSummary, SessionRecord,
};
use crate::hardware::{self, HardwareInfo};
use crate::overlay::{self, OverlayConfig, OverlayState};
use crate::permissions::{self, PermissionStatus};
use crate::recorder::{self, RecorderCapabilities};
use crate::scanner;
use crate::sensors::{SensorHub, SensorReading};
use crate::sync::{self, SyncResult, SyncStatus};
use crate::watcher::{ActiveSessionSnapshot, WatcherState};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub phase: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareSnapshot {
    pub live: HardwareInfo,
    pub active_profile: HardwareProfileRecord,
    pub profiles: Vec<HardwareProfileRecord>,
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "IGT: In Game Tracker".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        phase: "Windows x64".to_string(),
    }
}

#[tauri::command]
pub fn get_settings(db: State<'_, Database>) -> Result<AppSettings, String> {
    db.get_settings().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_settings(
    db: State<'_, Database>,
    watcher: State<'_, Arc<WatcherState>>,
    settings: AppSettings,
) -> Result<(), String> {
    db.save_settings(&settings).map_err(|e| e.to_string())?;
    watcher.invalidate_config_cache();
    Ok(())
}

#[tauri::command]
pub fn get_db_status(db: State<'_, Database>) -> Result<DbStatus, String> {
    db.get_status().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn scan_libraries(db: State<'_, Database>) -> Result<ScanSummary, String> {
    let mut scanned = scanner::scan_all_libraries();
    scanner::resolve_missing_covers(&mut scanned).await;
    db.upsert_scanned_games(&scanned).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_games(db: State<'_, Database>, include_hidden: bool) -> Result<Vec<GameRecord>, String> {
    db.list_games(include_hidden).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_manual_game(
    db: State<'_, Database>,
    name: String,
    exe_path: String,
) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("Game name cannot be empty".to_string());
    }
    let mut game = scanner::build_manual_game(name, &exe_path)?;
    if game.cover_url.is_none() {
        game.cover_url = scanner::fetch_cover_for_name(&game.name).await;
    }
    db.upsert_single_game(&game).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn toggle_game_flag(
    db: State<'_, Database>,
    game_id: String,
    flag: String,
) -> Result<bool, String> {
    db.toggle_game_flag(&game_id, &flag)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_game(db: State<'_, Database>, game_id: String) -> Result<(), String> {
    db.delete_game(&game_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_dashboard_stats(
    db: State<'_, Database>,
    include_hidden: bool,
) -> Result<DashboardStats, String> {
    db.get_dashboard_stats(include_hidden)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn detect_hardware(db: State<'_, Database>) -> Result<HardwareSnapshot, String> {
    let live = hardware::detect_hardware();
    let active_profile = db
        .upsert_hardware_profile(&live)
        .map_err(|e| e.to_string())?;
    let profiles = db.list_hardware_profiles().map_err(|e| e.to_string())?;
    Ok(HardwareSnapshot {
        live,
        active_profile,
        profiles,
    })
}

#[tauri::command]
pub fn get_active_session(
    watcher: State<'_, Arc<WatcherState>>,
) -> Option<ActiveSessionSnapshot> {
    watcher.get_active()
}

#[tauri::command]
pub fn list_recent_sessions(
    db: State<'_, Database>,
    limit: Option<i64>,
) -> Result<Vec<SessionRecord>, String> {
    db.list_recent_sessions(limit.unwrap_or(20))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_game_sessions(
    db: State<'_, Database>,
    game_id: String,
    limit: Option<i64>,
) -> Result<Vec<SessionRecord>, String> {
    db.list_game_sessions(&game_id, limit.unwrap_or(50))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_session_samples(
    db: State<'_, Database>,
    session_id: String,
) -> Result<Vec<SampleRecord>, String> {
    db.get_session_samples(&session_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_live_sensors(hub: State<'_, Arc<Mutex<SensorHub>>>) -> SensorReading {
    hub.lock().map(|mut h| h.sample()).unwrap_or_default()
}

#[tauri::command]
pub fn get_recorder_capabilities(hub: State<'_, Arc<Mutex<SensorHub>>>) -> RecorderCapabilities {
    hub.lock()
        .map(|mut h| recorder::check_capabilities(&mut h))
        .unwrap_or(RecorderCapabilities {
            presentmon_available: false,
            presentmon_path: None,
            nvml_available: false,
            sensor_sidecar_available: false,
        })
}

// --- Phase 5: Cloud Sync & Local Backup ---

#[tauri::command]
pub fn get_sync_status(db: State<'_, Database>) -> Result<SyncStatus, String> {
    sync::get_status(&db)
}

#[tauri::command]
pub fn set_supabase_url(db: State<'_, Database>, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        db.set_setting_raw("supabase_url", "")
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    let validated = sync::validate_supabase_url(trimmed)?;
    db.set_setting_raw("supabase_url", &validated)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn enable_cloud_sync(
    db: State<'_, Database>,
    watcher: State<'_, Arc<WatcherState>>,
) -> Result<SyncStatus, String> {
    if watcher.get_active().is_some() {
        return Err("Cannot sync while a game is running".to_string());
    }
    sync::enable_sync(&db).await
}

#[tauri::command]
pub async fn restore_with_code(
    db: State<'_, Database>,
    watcher: State<'_, Arc<WatcherState>>,
    sync_code: String,
) -> Result<SyncResult, String> {
    if watcher.get_active().is_some() {
        return Err("Cannot restore while a game is running".to_string());
    }
    sync::restore_with_code(&db, &sync_code).await
}

#[tauri::command]
pub async fn sync_now(
    db: State<'_, Database>,
    watcher: State<'_, Arc<WatcherState>>,
) -> Result<SyncResult, String> {
    if watcher.get_active().is_some() {
        return Err("Sync paused while a game is running".to_string());
    }
    sync::sync_now(&db).await
}

#[tauri::command]
pub async fn rotate_sync_code(db: State<'_, Database>) -> Result<String, String> {
    sync::rotate_code(&db).await
}

#[tauri::command]
pub async fn delete_cloud_data(db: State<'_, Database>) -> Result<(), String> {
    sync::delete_cloud_data(&db).await
}

#[tauri::command]
pub fn export_local_backup(db: State<'_, Database>, dest_path: String) -> Result<u64, String> {
    backup::export_backup(&db, &PathBuf::from(dest_path))
}

#[tauri::command]
pub fn import_local_backup(
    db: State<'_, Database>,
    src_path: String,
) -> Result<MergeSummary, String> {
    backup::import_backup(&db, &PathBuf::from(src_path))
}

#[tauri::command]
pub fn check_permissions(hub: State<'_, Arc<Mutex<SensorHub>>>) -> PermissionStatus {
    let pipe_active = hub
        .lock()
        .map(|mut h| h.try_reconnect_pipe())
        .unwrap_or(false);
    permissions::check_permissions(pipe_active)
}

#[tauri::command]
pub fn setup_permissions() -> Result<(), String> {
    permissions::request_setup_permissions()
}

#[tauri::command]
pub fn enable_cpu_temp_service(
    hub: State<'_, Arc<Mutex<SensorHub>>>,
) -> Result<PermissionStatus, String> {
    permissions::enable_cpu_temp_service()?;
    let mut connected = false;
    for _ in 0..15 {
        std::thread::sleep(std::time::Duration::from_millis(400));
        if hub
            .lock()
            .map(|mut h| h.try_reconnect_pipe())
            .unwrap_or(false)
        {
            connected = true;
            break;
        }
    }
    Ok(permissions::check_permissions(connected))
}

#[tauri::command]
pub fn disable_cpu_temp_service(
    hub: State<'_, Arc<Mutex<SensorHub>>>,
) -> Result<PermissionStatus, String> {
    permissions::disable_cpu_temp_service()?;
    if let Ok(mut h) = hub.lock() {
        h.shutdown();
    }
    Ok(permissions::check_permissions(false))
}

// --- Phase 7: Overlay FPS ---

#[tauri::command]
pub fn get_overlay_config(db: State<'_, Database>) -> OverlayConfig {
    overlay::load_config(&db)
}

#[tauri::command]
pub fn save_overlay_config(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    watcher: State<'_, Arc<WatcherState>>,
    config: OverlayConfig,
) -> Result<(), String> {
    overlay::save_config(&db, &config)?;
    watcher.invalidate_config_cache();
    overlay::configure_overlay_window(&app, &config);
    if !config.enabled {
        overlay::set_overlay_visible(&app, false);
    }
    Ok(())
}

#[tauri::command]
pub fn set_overlay_preview(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    hub: State<'_, Arc<Mutex<SensorHub>>>,
    ov_state: State<'_, OverlayState>,
    enabled: bool,
) {
    ov_state.set_preview(enabled);
    if enabled {
        let cfg = overlay::load_config(&db);
        let sensors = hub.lock().map(|mut h| h.sample()).unwrap_or_default();
        let (today_s, all_time_s) = db.get_global_playtime_totals().unwrap_or((0, 0));
        overlay::render_preview_frame(&app, &cfg, sensors, today_s, all_time_s);
    } else {
        overlay::set_overlay_visible(&app, false);
    }
}

#[tauri::command]
pub fn set_game_completed(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    game_id: String,
    completed: bool,
) -> Result<CompletionInfo, String> {
    let info = db
        .set_game_completed(&game_id, completed)
        .map_err(|e| e.to_string())?;
    if info.is_completed {
        let cfg = overlay::load_config(&db);
        overlay::show_celebration(&app, &cfg, &info, false);
    }
    Ok(info)
}

#[tauri::command]
pub fn show_game_celebration(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    game_id: String,
) -> Result<(), String> {
    let info = db
        .get_game_completion_info(&game_id)
        .map_err(|e| e.to_string())?;
    let cfg = overlay::load_config(&db);
    overlay::show_celebration(&app, &cfg, &info, false);
    Ok(())
}

#[tauri::command]
pub fn set_celebration_preview(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    enabled: bool,
) {
    if enabled {
        let cfg = overlay::load_config(&db);
        let preview_info = db
            .list_games(false)
            .ok()
            .and_then(|games| {
                games
                    .into_iter()
                    .find(|g| g.active_playtime_s > 0)
                    .map(|g| CompletionInfo {
                        game_id: g.id,
                        game_name: g.name,
                        is_completed: true,
                        total_playtime_s: g.active_playtime_s,
                        sessions_count: g.sessions_count,
                        first_played_at: g.first_played_at,
                        completed_at: g
                            .completed_at
                            .or_else(|| Some(chrono::Utc::now().to_rfc3339())),
                    })
            })
            .unwrap_or_else(|| CompletionInfo {
                game_id: "preview".to_string(),
                game_name: "Black Myth: Wukong".to_string(),
                is_completed: true,
                total_playtime_s: 42 * 3600 + 18 * 60,
                sessions_count: 24,
                first_played_at: Some(
                    (chrono::Utc::now() - chrono::Duration::days(18)).to_rfc3339(),
                ),
                completed_at: Some(chrono::Utc::now().to_rfc3339()),
            });
        overlay::show_celebration(&app, &cfg, &preview_info, true);
    } else {
        overlay::hide_celebration(&app);
    }
}

#[tauri::command]
pub fn get_global_playtime(db: State<'_, Database>) -> Result<(i64, i64), String> {
    db.get_global_playtime_totals().map_err(|e| e.to_string())
}

/// Validates store `source_id` strictly and builds an official launcher URI.
/// Rejects any shell metacharacters, whitespace, or unexpected characters.
fn build_safe_store_uri(source: &str, source_id: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw_id) = source_id else {
        return Ok(None);
    };
    let id = raw_id.trim();
    if id.is_empty() {
        return Ok(None);
    }

    match source {
        "steam" => {
            if id.len() <= 32 && id.bytes().all(|b| b.is_ascii_digit()) {
                Ok(Some(format!("steam://rungameid/{}", id)))
            } else {
                Err("Invalid Steam AppID".to_string())
            }
        }
        "ubisoft" => {
            if id.len() <= 32 && id.bytes().all(|b| b.is_ascii_digit()) {
                Ok(Some(format!("uplay://launch/{}/0", id)))
            } else {
                Err("Invalid Ubisoft game ID".to_string())
            }
        }
        "epic" => {
            if id.len() <= 128
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':'))
            {
                Ok(Some(format!(
                    "com.epicgames.launcher://apps/{}?action=launch&silent=true",
                    id
                )))
            } else {
                Err("Invalid Epic Games app identifier".to_string())
            }
        }
        _ => Ok(None),
    }
}

#[cfg(windows)]
fn open_uri_shell_execute(uri: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let wide: Vec<u16> = OsStr::new(uri)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let res = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (res.0 as isize) <= 32 {
        return Err(format!(
            "Failed to launch store protocol (ShellExecuteW code {})",
            res.0 as isize
        ));
    }
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://")
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Only valid https:// URLs are allowed".to_string());
    }
    #[cfg(windows)]
    {
        open_uri_shell_execute(trimmed)
    }
    #[cfg(not(windows))]
    {
        Err("Opening external URLs is supported on Windows only".to_string())
    }
}

#[tauri::command]
pub fn launch_game(db: State<'_, Database>, game_id: String) -> Result<(), String> {
    let games = db.list_games(true).map_err(|e| e.to_string())?;
    let game = games
        .into_iter()
        .find(|g| g.id == game_id)
        .ok_or_else(|| "Game not found".to_string())?;

    if !game.is_installed {
        return Err("Game is not installed".to_string());
    }

    let uri = build_safe_store_uri(&game.source, game.source_id.as_deref())?;

    #[cfg(windows)]
    {
        use std::process::Command;

        if let Some(target_uri) = uri {
            open_uri_shell_execute(&target_uri)?;
            return Ok(());
        }

        let exe = game
            .executables
            .first()
            .ok_or_else(|| "No executable found for this game".to_string())?;
        let exe_path = std::path::Path::new(exe);
        if !exe_path.exists() || !exe_path.is_file() {
            return Err(format!("Executable not found: {}", exe));
        }

        let mut cmd = Command::new(exe_path);
        if let Some(parent) = exe_path.parent() {
            cmd.current_dir(parent);
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to launch executable: {}", e))?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = uri;
        Err("Game launching is supported on Windows only".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_store_uris_and_blocks_injection() {
        assert_eq!(
            build_safe_store_uri("steam", Some("2868840")).unwrap(),
            Some("steam://rungameid/2868840".to_string())
        );
        assert_eq!(
            build_safe_store_uri("ubisoft", Some("569")).unwrap(),
            Some("uplay://launch/569/0".to_string())
        );
        assert_eq!(
            build_safe_store_uri("epic", Some("Curry:1234abcd:MyGame")).unwrap(),
            Some(
                "com.epicgames.launcher://apps/Curry:1234abcd:MyGame?action=launch&silent=true"
                    .to_string()
            )
        );
        assert!(build_safe_store_uri("steam", Some("123 & calc.exe")).is_err());
        assert!(build_safe_store_uri("ubisoft", Some("569|powershell")).is_err());
        assert!(build_safe_store_uri("epic", Some("app&start cmd")).is_err());
        assert!(build_safe_store_uri("epic", Some("app?redirect=evil")).is_err());
    }
}
