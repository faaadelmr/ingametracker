use crate::backup;
use crate::db::{
    AppSettings, BenchmarkRecord, CompletionInfo, DashboardStats, Database, DbStatus, GameRecord,
    HardwareProfileRecord, MergeSummary, SampleRecord, ScanSummary, SessionRecord,
};
use crate::hardware::{self, HardwareInfo};
use crate::overlay::{self, OverlayConfig, OverlayState};
use crate::permissions::{self, PermissionStatus};
use crate::recorder::{self, RecorderCapabilities};
use crate::scanner;
use crate::sensors::{SensorHub, SensorReading};
use crate::sync::{self, SyncResult, SyncStatus};
use crate::video_recorder;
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
    let existing_covers = db.get_existing_cover_map().unwrap_or_default();
    scanner::resolve_missing_covers(&mut scanned, &existing_covers).await;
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
    let (enabled, pipe_active, sidecar_active) = hub
        .lock()
        .map(|mut h| {
            let enabled = h.is_sidecar_enabled();
            let pipe = if enabled {
                h.try_reconnect_pipe()
            } else {
                false
            };
            let sidecar = h.is_local_sidecar_running();
            (enabled, pipe, sidecar)
        })
        .unwrap_or((true, false, false));
    permissions::check_permissions(pipe_active, sidecar_active, enabled)
}

#[tauri::command]
pub fn setup_permissions() -> Result<(), String> {
    permissions::request_setup_permissions()
}

#[tauri::command]
pub fn enable_cpu_temp_service(
    db: State<'_, Database>,
    hub: State<'_, Arc<Mutex<SensorHub>>>,
) -> Result<PermissionStatus, String> {
    let pipe_already = hub
        .lock()
        .map(|mut h| h.try_reconnect_pipe())
        .unwrap_or(false);
    let cur = permissions::check_permissions(pipe_already, false, true);

    // If running non-elevated from Program Files and the Scheduled Task is missing or its pipe isn't active yet,
    // (re-)register and start it via UAC. When already elevated (requireAdministrator), run the local sidecar directly.
    let expect_pipe = !cur.is_elevated && cur.can_install_sensor_service;
    if expect_pipe && (!cur.sensor_task_installed || !pipe_already) {
        permissions::enable_cpu_temp_service()?;
    }

    db.set_setting_raw("cpu_sensor_enabled", "true")
        .map_err(|e| e.to_string())?;

    if let Ok(mut h) = hub.lock() {
        // Defer local child sidecar spawn while waiting for the elevated Named Pipe to come up
        h.set_sidecar_enabled_with_spawn(true, !expect_pipe);
    }

    // Give the background pipe helper a short window to initialize LibreHardwareMonitor & open the pipe
    let mut pipe_active = pipe_already;
    if expect_pipe || cur.sensor_task_installed {
        let attempts = if expect_pipe { 18 } else { 4 };
        for _ in 0..attempts {
            if hub
                .lock()
                .map(|mut h| h.try_reconnect_pipe())
                .unwrap_or(false)
            {
                pipe_active = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(350));
        }
    }

    let (pipe_now, sidecar_now) = hub
        .lock()
        .map(|mut h| {
            let p = pipe_active || h.is_pipe_connected();
            if !p && !h.is_local_sidecar_running() {
                let _ = h.has_sidecar();
            }
            let s = h.is_local_sidecar_running();
            (p, s)
        })
        .unwrap_or((pipe_active, false));

    Ok(permissions::check_permissions(pipe_now, sidecar_now, true))
}

#[tauri::command]
pub fn disable_cpu_temp_service(
    db: State<'_, Database>,
    hub: State<'_, Arc<Mutex<SensorHub>>>,
) -> Result<PermissionStatus, String> {
    let pipe_connected = hub
        .lock()
        .map(|h| h.is_pipe_connected())
        .unwrap_or(false);
    let cur = permissions::check_permissions(pipe_connected, false, true);

    // Only invoke privileged task cleanup if the SYSTEM Scheduled Task or pipe helper is actually installed/running
    if cur.sensor_task_installed || cur.sensor_pipe_active {
        permissions::disable_cpu_temp_service()?;
    }

    db.set_setting_raw("cpu_sensor_enabled", "false")
        .map_err(|e| e.to_string())?;

    if let Ok(mut h) = hub.lock() {
        h.set_sidecar_enabled(false);
    }

    Ok(permissions::check_permissions(false, false, false))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestReleaseInfo {
    pub tag_name: String,
    pub name: String,
    pub body: String,
    pub published_at: Option<String>,
    pub current_version: String,
}

#[derive(serde::Deserialize)]
struct GithubReleaseResponse {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
}

/// Fetches the latest published GitHub release metadata (tag & full release notes) without downloading binaries.
#[tauri::command]
pub async fn get_latest_release_info() -> Result<LatestReleaseInfo, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .get("https://api.github.com/repos/faaadelmr/ingametracker/releases/latest")
        .header("User-Agent", "ingametracker")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("GitHub API HTTP {}", res.status()));
    }
    let gh: GithubReleaseResponse = res.json().await.map_err(|e| e.to_string())?;
    let name = gh
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| gh.tag_name.clone());
    Ok(LatestReleaseInfo {
        tag_name: gh.tag_name,
        name,
        body: gh.body.unwrap_or_default(),
        published_at: gh.published_at,
        current_version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

// --- Phase 7: Overlay FPS ---

#[tauri::command]
pub fn get_overlay_config(db: State<'_, Database>) -> OverlayConfig {
    overlay::load_config(&db)
}

#[tauri::command]
pub fn get_compare_osd_config(db: State<'_, Database>) -> Option<String> {
    db.get_setting_raw("compare_osd_config").ok().flatten()
}

#[tauri::command]
pub fn save_compare_osd_config(db: State<'_, Database>, json: String) -> Result<(), String> {
    if json.len() > 64 * 1024 {
        return Err("Compare OSD config payload too large".to_string());
    }
    serde_json::from_str::<serde_json::Value>(&json)
        .map_err(|e| format!("Invalid Compare OSD config JSON: {e}"))?;
    db.set_setting_raw("compare_osd_config", &json)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn resolve_disk_labels(paths: Vec<String>) -> std::collections::HashMap<String, String> {
    let mut drive_cache: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    let mut out = std::collections::HashMap::new();
    for path in paths.into_iter().take(16) {
        let Some(drv) = crate::sensors::extract_drive_letter(&path) else {
            continue;
        };
        let label = drive_cache.entry(drv).or_insert_with(|| {
            crate::sensors::resolve_disk_label_for_path(&path)
                .unwrap_or_else(|| "Disk".to_string())
        });
        out.insert(path, label.clone());
    }
    out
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
    db: State<'_, Database>,
    game_id: String,
    completed: bool,
) -> Result<CompletionInfo, String> {
    db.set_game_completed(&game_id, completed)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_benchmarks(
    db: State<'_, Database>,
    limit: Option<usize>,
) -> Result<Vec<BenchmarkRecord>, String> {
    db.list_benchmarks(limit.unwrap_or(100))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_benchmark(db: State<'_, Database>, id: String) -> Result<(), String> {
    db.delete_benchmark(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_benchmark_label(
    db: State<'_, Database>,
    id: String,
    label: Option<String>,
) -> Result<Option<String>, String> {
    db.update_benchmark_label(&id, label.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_csv_file(dest_path: String, content: String) -> Result<usize, String> {
    let path = PathBuf::from(&dest_path);
    let is_csv = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("csv"))
        .unwrap_or(false);
    if !is_csv {
        return Err("Destination file must have a .csv extension".to_string());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(content.len())
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let raw = input
        .split_once("base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(input);
    let mut out = Vec::with_capacity(raw.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in raw.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            break;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("Invalid base64 character".to_string()),
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 { u32::from(chunk[1]) } else { 0 };
        let b2 = if chunk.len() > 2 { u32::from(chunk[2]) } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Exact CDN allowlist matching `tauri.conf.json` CSP `img-src` to eliminate SSRF.
const ALLOWED_COVER_HOSTS: &[&str] = &[
    "shared.fastly.steamstatic.com",
    "cdn.akamai.steamstatic.com",
    "cdn.cloudflare.steamstatic.com",
];
const MAX_COVER_IMAGE_BYTES: usize = 5 * 1024 * 1024;

fn validate_cover_image_url(raw: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Invalid cover image URL".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "Invalid cover image URL".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Only https:// cover image URLs are allowed".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Credentials are not allowed in cover image URLs".to_string());
    }
    if parsed.port().is_some() && parsed.port() != Some(443) {
        return Err("Non-standard ports are not allowed for cover image URLs".to_string());
    }
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .ok_or_else(|| "Missing cover image host".to_string())?;
    if !ALLOWED_COVER_HOSTS.contains(&host.as_str()) {
        return Err("Cover image host is not in the allowed CDN list".to_string());
    }
    Ok(parsed)
}

/// Fetches a remote game cover image from an allowlisted Steam CDN over HTTPS (no redirects,
/// streaming 5 MiB cap) and returns a data URL so HTML5 `<canvas>` Share Card PNG export never
/// hits WebView2 cross-origin canvas tainting.
#[tauri::command]
pub async fn fetch_image_data_url(url: String) -> Result<String, String> {
    let parsed = validate_cover_image_url(&url)?;
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let mut resp = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Image HTTP status {}", resp.status()));
    }
    if let Some(len) = resp.content_length() {
        if len == 0 || len > MAX_COVER_IMAGE_BYTES as u64 {
            return Err("Image size out of bounds".to_string());
        }
    }
    let mut bytes = Vec::with_capacity(
        resp.content_length()
            .map(|n| (n as usize).min(MAX_COVER_IMAGE_BYTES))
            .unwrap_or(64 * 1024),
    );
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len().saturating_add(chunk.len()) > MAX_COVER_IMAGE_BYTES {
            return Err("Image size out of bounds".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err("Image size out of bounds".to_string());
    }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xFF\xD8\xFF") {
        "image/jpeg"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        return Err("Unsupported image format".to_string());
    };
    Ok(format!("data:{};base64,{}", mime, encode_base64(&bytes)))
}

#[tauri::command]
pub fn save_png_file(dest_path: String, base64_png: String) -> Result<usize, String> {
    let path = PathBuf::from(&dest_path);
    let is_png = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("png"))
        .unwrap_or(false);
    if !is_png {
        return Err("Destination file must have a .png extension".to_string());
    }
    let bytes = decode_base64(&base64_png)?;
    const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 8 || &bytes[..8] != PNG_MAGIC {
        return Err("Invalid PNG image data".to_string());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(bytes.len())
}

#[tauri::command]
pub fn save_video_export_chunk(
    dest_path: String,
    chunk_base64: String,
    append: bool,
) -> Result<usize, String> {
    use std::io::Write;

    let path = PathBuf::from(&dest_path);
    let is_video = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("mp4") || e.eq_ignore_ascii_case("webm"))
        .unwrap_or(false);
    if !is_video {
        return Err("Destination file must have a .mp4 or .webm extension".to_string());
    }
    let bytes = decode_base64(&chunk_base64)?;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).write(true);
    if append {
        opts.append(true);
    } else {
        opts.truncate(true);
    }
    let mut file = opts
        .open(&path)
        .map_err(|e| format!("Failed to open video export file: {}", e))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Failed to write video chunk: {}", e))?;
    Ok(bytes.len())
}

#[tauri::command]
pub fn reveal_exported_video(path: String) -> Result<(), String> {
    let file_path = PathBuf::from(&path);
    let is_video = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("mp4") || e.eq_ignore_ascii_case("webm"))
        .unwrap_or(false);
    if !is_video || !file_path.exists() || !file_path.is_file() {
        return Err("Exported video file not found".to_string());
    }
    let canon = std::fs::canonicalize(&file_path)
        .map_err(|e| format!("Could not resolve video path: {}", e))?;
    let display = canon.to_string_lossy();
    let clean = display.strip_prefix(r"\\?\").unwrap_or(&display);
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", clean))
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = clean;
        Err("Revealing exported videos is supported on Windows only".to_string())
    }
}

pub(crate) fn validate_benchmark_video_path(
    raw: &str,
    custom_dir: Option<&str>,
    recorded_paths: &[String],
) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Video path is empty".to_string());
    }
    let file_path = PathBuf::from(trimmed);
    let is_mp4 = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("mp4"))
        .unwrap_or(false);
    if !is_mp4 {
        return Err("Only .mp4 benchmark recordings are allowed".to_string());
    }
    if !file_path.exists() || !file_path.is_file() {
        return Err("Benchmark video file not found".to_string());
    }
    let canon_file = std::fs::canonicalize(&file_path)
        .map_err(|e| format!("Could not resolve video path: {}", e))?;

    let mut allowed = false;
    for dir in [
        video_recorder::benchmark_videos_dir(),
        video_recorder::resolve_benchmark_videos_dir(custom_dir),
    ] {
        if let Ok(canon_dir) = std::fs::canonicalize(&dir) {
            if canon_file.starts_with(&canon_dir) {
                allowed = true;
                break;
            }
        }
    }
    if !allowed {
        allowed = recorded_paths.iter().any(|rec| {
            std::fs::canonicalize(rec)
                .map(|c| c == canon_file)
                .unwrap_or(false)
        });
    }
    if !allowed {
        return Err("Video path is outside the allowed benchmark recordings folder".to_string());
    }
    Ok(canon_file)
}

#[tauri::command]
pub fn open_benchmark_video(db: State<'_, Database>, path: String) -> Result<(), String> {
    let cfg = overlay::load_config(&db);
    let recorded = db.list_benchmark_video_paths().unwrap_or_default();
    let canon = validate_benchmark_video_path(&path, Some(&cfg.benchmark_video_dir), &recorded)?;
    let display = canon.to_string_lossy();
    let clean = display.strip_prefix(r"\\?\").unwrap_or(&display);
    #[cfg(windows)]
    {
        open_uri_shell_execute(clean)
    }
    #[cfg(not(windows))]
    {
        let _ = clean;
        Err("Opening benchmark videos is supported on Windows only".to_string())
    }
}

#[tauri::command]
pub fn reveal_benchmark_video(db: State<'_, Database>, path: String) -> Result<(), String> {
    let cfg = overlay::load_config(&db);
    let recorded = db.list_benchmark_video_paths().unwrap_or_default();
    let canon = validate_benchmark_video_path(&path, Some(&cfg.benchmark_video_dir), &recorded)?;
    let display = canon.to_string_lossy();
    let clean = display.strip_prefix(r"\\?\").unwrap_or(&display);
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", clean))
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = clean;
        Err("Revealing benchmark videos is supported on Windows only".to_string())
    }
}

const IGTBENCH_MAGIC: &[u8; 8] = b"IGTBENCH";
const IGTBENCH_VERSION: u8 = 1;
const MAX_IGTBENCH_META_BYTES: usize = 16 * 1024 * 1024;

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BenchmarkPackManifest {
    format_version: u8,
    benchmark: BenchmarkRecord,
    has_video: bool,
}

#[tauri::command]
pub fn export_benchmark_pack(
    db: State<'_, Database>,
    benchmark_id: String,
    dest_path: String,
    include_video: bool,
) -> Result<u64, String> {
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;

    let path = PathBuf::from(&dest_path);
    let is_pack = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("igtbench"))
        .unwrap_or(false);
    if !is_pack {
        return Err("Destination file must have a .igtbench extension".to_string());
    }

    let mut bench = db
        .get_benchmark_by_id(&benchmark_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Benchmark not found".to_string())?;

    let video_src = if include_video {
        if let Some(ref raw_vp) = bench.video_path {
            let cfg = overlay::load_config(&db);
            let recorded = db.list_benchmark_video_paths().unwrap_or_default();
            validate_benchmark_video_path(raw_vp, Some(&cfg.benchmark_video_dir), &recorded).ok()
        } else {
            None
        }
    } else {
        None
    };

    // Strip machine-local path before serializing into portable pack
    bench.video_path = None;

    let manifest = BenchmarkPackManifest {
        format_version: IGTBENCH_VERSION,
        benchmark: bench,
        has_video: video_src.is_some(),
    };
    let manifest_json = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    let mut gz = GzEncoder::new(Vec::new(), Compression::default());
    gz.write_all(&manifest_json).map_err(|e| e.to_string())?;
    let compressed_meta = gz.finish().map_err(|e| e.to_string())?;

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }

    let mut out = std::fs::File::create(&path)
        .map_err(|e| format!("Failed to create benchmark pack: {}", e))?;
    out.write_all(IGTBENCH_MAGIC).map_err(|e| e.to_string())?;
    out.write_all(&[IGTBENCH_VERSION])
        .map_err(|e| e.to_string())?;
    out.write_all(&(compressed_meta.len() as u32).to_le_bytes())
        .map_err(|e| e.to_string())?;
    out.write_all(&compressed_meta).map_err(|e| e.to_string())?;

    let mut total_written = 8 + 1 + 4 + compressed_meta.len() as u64 + 8;
    if let Some(vpath) = video_src {
        let mut vf = std::fs::File::open(&vpath)
            .map_err(|e| format!("Failed to read benchmark video: {}", e))?;
        let vlen = vf.metadata().map_err(|e| e.to_string())?.len();
        out.write_all(&vlen.to_le_bytes())
            .map_err(|e| e.to_string())?;
        let copied = std::io::copy(&mut vf, &mut out)
            .map_err(|e| format!("Failed to copy video into pack: {}", e))?;
        total_written += copied;
    } else {
        out.write_all(&0u64.to_le_bytes())
            .map_err(|e| e.to_string())?;
    }

    Ok(total_written)
}

#[tauri::command]
pub fn import_benchmark_pack(
    db: State<'_, Database>,
    src_path: String,
) -> Result<BenchmarkRecord, String> {
    use flate2::read::GzDecoder;
    use std::io::Read;

    let path = PathBuf::from(&src_path);
    if !path.exists() || !path.is_file() {
        return Err("Benchmark pack file not found".to_string());
    }
    let mut file = std::fs::File::open(&path)
        .map_err(|e| format!("Failed to open benchmark pack: {}", e))?;

    let mut magic = [0u8; 8];
    file.read_exact(&mut magic)
        .map_err(|_| "Invalid benchmark pack header".to_string())?;
    if &magic != IGTBENCH_MAGIC {
        return Err("File is not a valid .igtbench package".to_string());
    }

    let mut ver = [0u8; 1];
    file.read_exact(&mut ver)
        .map_err(|_| "Truncated benchmark pack".to_string())?;
    if ver[0] != IGTBENCH_VERSION {
        return Err(format!("Unsupported .igtbench version: {}", ver[0]));
    }

    let mut meta_len_buf = [0u8; 4];
    file.read_exact(&mut meta_len_buf)
        .map_err(|_| "Truncated benchmark pack metadata length".to_string())?;
    let meta_len = u32::from_le_bytes(meta_len_buf) as usize;
    if meta_len == 0 || meta_len > MAX_IGTBENCH_META_BYTES {
        return Err("Benchmark pack metadata size out of bounds".to_string());
    }

    let mut compressed_meta = vec![0u8; meta_len];
    file.read_exact(&mut compressed_meta)
        .map_err(|_| "Truncated benchmark pack metadata".to_string())?;

    let mut decoder = GzDecoder::new(&compressed_meta[..]);
    let mut json_buf = Vec::new();
    decoder
        .by_ref()
        .take((MAX_IGTBENCH_META_BYTES as u64) + 1)
        .read_to_end(&mut json_buf)
        .map_err(|e| format!("Failed to decompress benchmark pack: {}", e))?;
    if json_buf.len() > MAX_IGTBENCH_META_BYTES {
        return Err("Benchmark pack metadata too large".to_string());
    }

    let manifest: BenchmarkPackManifest = serde_json::from_slice(&json_buf)
        .map_err(|e| format!("Invalid benchmark pack JSON: {}", e))?;

    let mut vlen_buf = [0u8; 8];
    file.read_exact(&mut vlen_buf)
        .map_err(|_| "Truncated benchmark pack video header".to_string())?;
    let vlen = u64::from_le_bytes(vlen_buf);

    let mut rec = manifest.benchmark;
    rec.video_path = None;

    if vlen > 0 {
        let cfg = overlay::load_config(&db);
        let dir = video_recorder::resolve_benchmark_videos_dir(Some(&cfg.benchmark_video_dir));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

        let safe_game: String = rec
            .game_name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect::<String>()
            .trim_matches('_')
            .chars()
            .take(32)
            .collect();
        let short_id: String = rec
            .id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(8)
            .collect();
        let out_name = format!(
            "IGT_Imported_{}_{}.mp4",
            if safe_game.is_empty() { "Benchmark" } else { &safe_game },
            if short_id.is_empty() { "clip" } else { &short_id }
        );
        let out_video_path = dir.join(out_name);
        let mut out_video = std::fs::File::create(&out_video_path)
            .map_err(|e| format!("Failed to extract video clip: {}", e))?;
        let mut limited = file.take(vlen);
        let copied = std::io::copy(&mut limited, &mut out_video)
            .map_err(|e| format!("Failed to write extracted video: {}", e))?;
        if copied < vlen {
            let _ = std::fs::remove_file(&out_video_path);
            return Err("Benchmark pack video data was truncated".to_string());
        }
        rec.video_path = Some(out_video_path.to_string_lossy().to_string());
    }

    db.upsert_imported_benchmark(&rec).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn attach_benchmark_video(
    db: State<'_, Database>,
    benchmark_id: String,
    video_path: String,
) -> Result<String, String> {
    let trimmed = video_path.trim();
    if trimmed.is_empty() {
        return Err("Empty video path".to_string());
    }
    let file_path = PathBuf::from(trimmed);
    let is_mp4 = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("mp4"))
        .unwrap_or(false);
    if !is_mp4 {
        return Err("Only .mp4 video files can be attached".to_string());
    }
    if !file_path.exists() || !file_path.is_file() {
        return Err("Selected MP4 file not found".to_string());
    }
    let canon = std::fs::canonicalize(&file_path)
        .map_err(|e| format!("Could not resolve video path: {}", e))?;
    let display = canon.to_string_lossy();
    let clean = display.strip_prefix(r"\\?\").unwrap_or(&display).to_string();

    let updated = db
        .attach_benchmark_video(&benchmark_id, Some(&clean))
        .map_err(|e| e.to_string())?;
    if !updated {
        return Err("Benchmark not found".to_string());
    }
    Ok(clean)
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
            .get_top_played_game_completion_info()
            .ok()
            .flatten()
            .map(|mut info| {
                info.is_completed = true;
                if info.completed_at.is_none() {
                    info.completed_at = Some(chrono::Utc::now().to_rfc3339());
                }
                info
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
    let game = db
        .get_game_by_id(&game_id)
        .map_err(|e| e.to_string())?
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

#[cfg(windows)]
fn post_close_to_pid(pid: u32) -> bool {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, PostMessageW, WM_CLOSE,
    };

    struct Ctx {
        target_pid: u32,
        sent: bool,
    }

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        let mut win_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut win_pid));
        if win_pid == ctx.target_pid {
            let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
            ctx.sent = true;
        }
        BOOL(1)
    }

    let mut ctx = Ctx {
        target_pid: pid,
        sent: false,
    };
    unsafe {
        let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.sent
}

#[tauri::command]
pub fn stop_game(
    watcher: State<'_, Arc<WatcherState>>,
    game_id: String,
) -> Result<(), String> {
    let snap = watcher
        .get_active()
        .filter(|s| s.game_id == game_id)
        .ok_or_else(|| "Game is not currently running".to_string())?;
    let pid = snap.pid;
    let game_name = snap.game_name.clone();

    #[cfg(windows)]
    {
        std::thread::Builder::new()
            .name("igt-stop-game".to_string())
            .spawn(move || {
                use std::os::windows::process::CommandExt;
                use std::process::{Command, Stdio};
                use std::time::{Duration, Instant};
                use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

                log::info!("Stopping game '{}' (PID {}) via WM_CLOSE", game_name, pid);
                let sent_close = post_close_to_pid(pid);

                // Wait up to 3.5s for graceful exit so the game can flush saves cleanly
                let mut sys = System::new();
                let target = [Pid::from_u32(pid)];
                let deadline = Instant::now()
                    + Duration::from_millis(if sent_close { 3500 } else { 400 });
                while Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(250));
                    sys.refresh_processes_specifics(
                        ProcessesToUpdate::Some(&target),
                        true,
                        ProcessRefreshKind::nothing(),
                    );
                    if sys.process(target[0]).is_none() {
                        log::info!("Game '{}' (PID {}) exited gracefully", game_name, pid);
                        return;
                    }
                }

                // Fallback: force-terminate the process tree if still running
                log::info!(
                    "Game '{}' (PID {}) still running after WM_CLOSE; terminating process tree",
                    game_name,
                    pid
                );
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .creation_flags(0x0800_0000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            })
            .map_err(|e| format!("Failed to spawn stop thread: {}", e))?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (pid, game_name);
        Err("Stopping games is supported on Windows only".to_string())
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

    #[test]
    fn decodes_base64_and_rejects_invalid_video_paths() {
        let png_hdr_b64 = "data:image/png;base64,iVBORw0KGgo=";
        let decoded = decode_base64(png_hdr_b64).unwrap();
        assert_eq!(&decoded, b"\x89PNG\r\n\x1a\n");
        assert!(validate_benchmark_video_path(r"C:\Windows\System32\cmd.exe", None, &[]).is_err());
        assert!(validate_benchmark_video_path(r"C:\Temp\evil.mp4", None, &[]).is_err());
    }

    #[test]
    fn blocks_ssrf_and_unlisted_hosts_in_cover_image_urls() {
        assert!(validate_cover_image_url(
            "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1091500/header.jpg"
        )
        .is_ok());
        assert!(validate_cover_image_url(
            "https://cdn.akamai.steamstatic.com/steam/apps/1091500/header.jpg"
        )
        .is_ok());
        assert!(validate_cover_image_url("https://127.0.0.1/secret.png").is_err());
        assert!(validate_cover_image_url("https://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_cover_image_url("https://[::1]/img.png").is_err());
        assert!(validate_cover_image_url("https://evil.example/header.jpg").is_err());
        assert!(
            validate_cover_image_url("https://cdn.akamai.steamstatic.com@evil.example/header.jpg")
                .is_err()
        );
        assert!(
            validate_cover_image_url("http://cdn.akamai.steamstatic.com/steam/apps/1/header.jpg")
                .is_err()
        );
        assert!(validate_cover_image_url(
            "https://shared.fastly.steamstatic.com:8443/header.jpg"
        )
        .is_err());
    }
}
