use crate::hardware::HardwareInfo;
use crate::scanner::ScannedGame;
use chrono::{DateTime, Local, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DbError {
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
}

pub struct Database {
    pub(crate) conn: Mutex<Connection>,
    path: PathBuf,
}

pub const DEFAULT_TELEMETRY_FLUSH_S: u32 = 60;

fn default_telemetry_flush_interval_s() -> u32 {
    DEFAULT_TELEMETRY_FLUSH_S
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub language: String,
    pub theme: String,
    pub afk_threshold_minutes: u32,
    pub sample_retention_days: u32,
    #[serde(default = "default_telemetry_flush_interval_s")]
    pub telemetry_flush_interval_s: u32,
    pub start_minimized: bool,
    pub active_playtime_primary: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            language: "auto".to_string(),
            theme: "system".to_string(),
            afk_threshold_minutes: 5,
            sample_retention_days: 14,
            telemetry_flush_interval_s: DEFAULT_TELEMETRY_FLUSH_S,
            start_minimized: true,
            active_playtime_primary: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbStatus {
    pub db_path: String,
    pub schema_version: u32,
    pub games_count: i64,
    pub sessions_count: i64,
    pub samples_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRecord {
    pub id: String,
    pub source: String,
    pub source_id: Option<String>,
    pub name: String,
    pub install_dir: Option<String>,
    pub install_size: i64,
    pub is_installed: bool,
    pub is_hidden: bool,
    pub is_favorite: bool,
    pub is_excluded: bool,
    pub is_completed: bool,
    pub completed_at: Option<String>,
    pub cover_url: Option<String>,
    pub executables: Vec<String>,
    pub total_playtime_s: i64,
    pub active_playtime_s: i64,
    pub sessions_count: i64,
    pub first_played_at: Option<String>,
    pub last_played_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionInfo {
    pub game_id: String,
    pub game_name: String,
    pub is_completed: bool,
    pub total_playtime_s: i64,
    pub sessions_count: i64,
    pub first_played_at: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRecord {
    pub id: String,
    pub game_id: String,
    pub game_name: String,
    pub started_at: String,
    pub duration_s: i64,
    pub graphics_api: Option<String>,
    pub resolution: Option<String>,
    pub cpu_name: Option<String>,
    pub gpu_name: Option<String>,
    pub fps_avg: Option<f64>,
    pub fps_min: Option<f64>,
    pub fps_max: Option<f64>,
    pub fps_low1: Option<f64>,
    pub fps_low01: Option<f64>,
    pub frametime_avg_ms: Option<f64>,
    pub cpu_temp_avg: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_avg: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    pub cpu_power_avg: Option<f64>,
    pub gpu_power_avg: Option<f64>,
    pub vram_max_mb: Option<f64>,
    pub game_ram_max_mb: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sys_ram_max_mb: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub framegen_tech: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_fps_avg: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lsfg_resolution: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub samples_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    pub total_found: usize,
    pub added: usize,
    pub updated: usize,
    pub marked_uninstalled: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreCount {
    pub source: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopPlaytimeGame {
    pub id: String,
    pub name: String,
    pub source: String,
    pub playtime_s: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyActivityPoint {
    pub date: String,
    pub playtime_s: i64,
    pub sessions_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardStats {
    pub total_games: i64,
    pub installed_games: i64,
    pub not_installed_games: i64,
    pub hidden_games: i64,
    pub favorite_games: i64,
    pub played_games: i64,
    pub not_played_games: i64,
    pub total_install_size: i64,
    pub total_playtime_s: i64,
    pub avg_playtime_s: i64,
    pub by_store: Vec<StoreCount>,
    pub top_playtime: Vec<TopPlaytimeGame>,
    pub total_sessions: i64,
    pub avg_session_s: i64,
    pub longest_session_s: i64,
    pub longest_session_game: Option<String>,
    pub avg_fps: Option<f64>,
    pub avg_fps_low1: Option<f64>,
    pub peak_gpu_temp: Option<f64>,
    pub peak_cpu_temp: Option<f64>,
    pub daily_activity: Vec<DailyActivityPoint>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareProfileRecord {
    pub id: String,
    pub cpu_name: String,
    pub cpu_cores: Option<i32>,
    pub cpu_threads: Option<i32>,
    pub gpu_name: String,
    pub gpu_vendor: Option<String>,
    pub gpu_vram_mb: Option<i64>,
    pub gpu_driver: Option<String>,
    pub ram_total_mb: Option<i64>,
    pub ram_speed_mhz: Option<i32>,
    pub os_build: Option<String>,
    pub fingerprint: String,
    pub first_seen: String,
}

#[derive(Debug, Clone)]
pub struct TrackableGame {
    pub id: String,
    pub name: String,
    pub install_dir_lower: Option<String>,
    pub executables: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub id: String,
    pub game_id: String,
    pub game_name: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub duration_s: i64,
    pub active_s: i64,
    pub fps_avg: Option<f64>,
    pub fps_min: Option<f64>,
    pub fps_max: Option<f64>,
    pub fps_low1: Option<f64>,
    pub fps_low01: Option<f64>,
    pub cpu_avg: Option<f64>,
    pub cpu_max: Option<f64>,
    pub gpu_avg: Option<f64>,
    pub gpu_max: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    pub cpu_power_avg: Option<f64>,
    pub gpu_power_avg: Option<f64>,
    pub ram_max: Option<f64>,
    pub game_ram_max: Option<f64>,
    pub vram_max: Option<f64>,
    pub resolution: Option<String>,
    pub refresh_hz: Option<i32>,
}

#[derive(Debug, Clone, Default)]
pub struct SessionStats {
    pub fps_avg: Option<f64>,
    pub fps_min: Option<f64>,
    pub fps_max: Option<f64>,
    pub fps_low1: Option<f64>,
    pub fps_low01: Option<f64>,
    pub cpu_avg: Option<f64>,
    pub cpu_max: Option<f64>,
    pub gpu_avg: Option<f64>,
    pub gpu_max: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    pub cpu_power_avg: Option<f64>,
    pub gpu_power_avg: Option<f64>,
    pub ram_max: Option<f64>,
    pub game_ram_max: Option<f64>,
    pub vram_max: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct SampleInput {
    pub session_id: String,
    pub ts: String,
    pub fps: Option<f64>,
    pub frametime_ms: Option<f64>,
    pub cpu_usage: Option<f64>,
    pub cpu_temp: Option<f64>,
    pub cpu_clock_mhz: Option<f64>,
    pub cpu_power_w: Option<f64>,
    pub gpu_usage: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub gpu_clock_mhz: Option<f64>,
    pub gpu_power_w: Option<f64>,
    pub vram_used_mb: Option<f64>,
    pub ram_used_mb: Option<f64>,
    pub game_ram_used_mb: Option<f64>,
    pub is_afk: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleRecord {
    pub ts: String,
    pub fps: Option<f64>,
    pub frametime_ms: Option<f64>,
    pub cpu_usage: Option<f64>,
    pub cpu_temp: Option<f64>,
    pub cpu_clock_mhz: Option<f64>,
    pub cpu_power_w: Option<f64>,
    pub gpu_usage: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub gpu_clock_mhz: Option<f64>,
    pub gpu_power_w: Option<f64>,
    pub vram_used_mb: Option<f64>,
    pub ram_used_mb: Option<f64>,
    pub game_ram_used_mb: Option<f64>,
    pub is_afk: bool,
}

#[derive(Debug, Clone)]
pub struct SyncStateRecord {
    pub account_id: Option<String>,
    pub device_id: String,
    pub device_name: String,
    pub sync_code_display: Option<String>,
    pub last_sync_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundGame {
    pub id: String,
    pub source: String,
    pub source_id: Option<String>,
    pub name: String,
    pub install_size: i64,
    pub is_favorite: bool,
    pub is_hidden: bool,
    pub is_completed: bool,
    pub completed_at: Option<String>,
    pub cover_url: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundSession {
    pub id: String,
    pub game_id: String,
    pub hardware_profile_id: Option<String>,
    pub started_at: String,
    pub ended_at: String,
    pub duration_s: i64,
    pub active_s: i64,
    pub fps_avg: Option<f64>,
    pub fps_min: Option<f64>,
    pub fps_max: Option<f64>,
    pub fps_low1: Option<f64>,
    pub fps_low01: Option<f64>,
    pub cpu_avg: Option<f64>,
    pub cpu_max: Option<f64>,
    pub gpu_avg: Option<f64>,
    pub gpu_max: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    pub cpu_power_avg: Option<f64>,
    pub gpu_power_avg: Option<f64>,
    pub ram_max: Option<f64>,
    pub game_ram_max: Option<f64>,
    pub vram_max: Option<f64>,
    pub resolution: Option<String>,
    pub refresh_hz: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundGameIdentity {
    pub id: String,
    pub source: String,
    pub source_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundProfileIdentity {
    pub id: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundSyncPayload {
    pub hardware_profiles: Vec<HardwareProfileRecord>,
    pub games: Vec<OutboundGame>,
    pub sessions: Vec<OutboundSession>,
    pub benchmarks: Vec<BenchmarkRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub game_identities: Vec<OutboundGameIdentity>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profile_identities: Vec<OutboundProfileIdentity>,
    pub download: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RemoteProfile {
    pub id: String,
    pub cpu_name: String,
    pub cpu_cores: Option<i32>,
    pub cpu_threads: Option<i32>,
    pub gpu_name: String,
    pub gpu_vendor: Option<String>,
    pub gpu_vram_mb: Option<i64>,
    pub gpu_driver: Option<String>,
    pub ram_total_mb: Option<i64>,
    pub ram_speed_mhz: Option<i32>,
    pub os_build: Option<String>,
    pub fingerprint: String,
    pub first_seen: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RemoteGame {
    pub id: String,
    pub source: String,
    pub source_id: Option<String>,
    pub name: String,
    pub install_size: Option<i64>,
    pub is_favorite: Option<bool>,
    pub is_hidden: Option<bool>,
    #[serde(default)]
    pub is_completed: Option<bool>,
    #[serde(default)]
    pub completed_at: Option<String>,
    pub cover_url: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RemoteSession {
    pub id: String,
    pub game_id: String,
    pub hardware_profile_id: Option<String>,
    pub started_at: String,
    pub ended_at: String,
    pub duration_s: i64,
    pub active_s: i64,
    pub fps_avg: Option<f64>,
    pub fps_min: Option<f64>,
    pub fps_max: Option<f64>,
    pub fps_low1: Option<f64>,
    pub fps_low01: Option<f64>,
    pub cpu_avg: Option<f64>,
    pub cpu_max: Option<f64>,
    pub gpu_avg: Option<f64>,
    pub gpu_max: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    #[serde(default)]
    pub cpu_power_avg: Option<f64>,
    #[serde(default)]
    pub gpu_power_avg: Option<f64>,
    pub ram_max: Option<f64>,
    pub game_ram_max: Option<f64>,
    pub vram_max: Option<f64>,
    pub resolution: Option<String>,
    pub refresh_hz: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RemoteBenchmark {
    pub id: String,
    pub game_id: String,
    pub game_name: String,
    pub started_at: String,
    pub duration_s: i64,
    pub graphics_api: Option<String>,
    pub resolution: Option<String>,
    pub cpu_name: Option<String>,
    pub gpu_name: Option<String>,
    pub fps_avg: Option<f64>,
    pub fps_min: Option<f64>,
    pub fps_max: Option<f64>,
    pub fps_low1: Option<f64>,
    pub fps_low01: Option<f64>,
    pub frametime_avg_ms: Option<f64>,
    pub cpu_temp_avg: Option<f64>,
    pub cpu_temp_max: Option<f64>,
    pub gpu_temp_avg: Option<f64>,
    pub gpu_temp_max: Option<f64>,
    pub cpu_power_avg: Option<f64>,
    pub gpu_power_avg: Option<f64>,
    pub vram_max_mb: Option<f64>,
    pub game_ram_max_mb: Option<f64>,
    #[serde(default)]
    pub sys_ram_max_mb: Option<f64>,
    #[serde(default)]
    pub framegen_tech: Option<String>,
    #[serde(default)]
    pub base_fps_avg: Option<f64>,
    #[serde(default)]
    pub lsfg_resolution: Option<String>,
    #[serde(default)]
    pub samples_json: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSyncPayload {
    pub server_time: String,
    pub hardware_profiles: Vec<RemoteProfile>,
    pub games: Vec<RemoteGame>,
    pub sessions: Vec<RemoteSession>,
    #[serde(default)]
    pub benchmarks: Vec<RemoteBenchmark>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeSummary {
    pub games_merged: usize,
    pub sessions_merged: usize,
    pub samples_merged: usize,
}

const SCHEMA_VERSION: u32 = 11;

const MIGRATION_V1: &str = r#"
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    account_id TEXT,
    device_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    sync_code_display TEXT,
    last_sync_at TEXT
);

CREATE TABLE IF NOT EXISTS hardware_profiles (
    id TEXT PRIMARY KEY,
    cpu_name TEXT NOT NULL,
    cpu_cores INTEGER,
    cpu_threads INTEGER,
    gpu_name TEXT NOT NULL,
    gpu_vendor TEXT,
    gpu_vram_mb INTEGER,
    gpu_driver TEXT,
    ram_total_mb INTEGER,
    ram_speed_mhz INTEGER,
    os_build TEXT,
    fingerprint TEXT UNIQUE NOT NULL,
    first_seen TEXT NOT NULL,
    synced_at TEXT
);

CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    source_id TEXT,
    name TEXT NOT NULL,
    install_dir TEXT,
    install_size INTEGER DEFAULT 0,
    is_installed INTEGER NOT NULL DEFAULT 1,
    is_hidden INTEGER NOT NULL DEFAULT 0,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    is_excluded INTEGER NOT NULL DEFAULT 0,
    cover_url TEXT,
    updated_at TEXT NOT NULL,
    synced_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_games_source ON games(source, source_id);

CREATE TABLE IF NOT EXISTS game_executables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    exe_path TEXT NOT NULL UNIQUE,
    is_primary INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_game_executables_game ON game_executables(game_id);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    hardware_profile_id TEXT REFERENCES hardware_profiles(id),
    started_at TEXT NOT NULL,
    ended_at TEXT,
    last_heartbeat TEXT NOT NULL,
    duration_s INTEGER NOT NULL DEFAULT 0,
    active_s INTEGER NOT NULL DEFAULT 0,
    fps_avg REAL,
    fps_min REAL,
    fps_max REAL,
    fps_low1 REAL,
    fps_low01 REAL,
    cpu_avg REAL,
    cpu_max REAL,
    gpu_avg REAL,
    gpu_max REAL,
    cpu_temp_max REAL,
    gpu_temp_max REAL,
    ram_max REAL,
    vram_max REAL,
    resolution TEXT,
    refresh_hz INTEGER,
    synced_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_game ON sessions(game_id);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);

CREATE TABLE IF NOT EXISTS samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    ts TEXT NOT NULL,
    fps REAL,
    frametime_ms REAL,
    cpu_usage REAL,
    cpu_temp REAL,
    cpu_clock_mhz REAL,
    gpu_usage REAL,
    gpu_temp REAL,
    gpu_clock_mhz REAL,
    vram_used_mb REAL,
    ram_used_mb REAL,
    is_afk INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_samples_session ON samples(session_id);
CREATE INDEX IF NOT EXISTS idx_samples_ts ON samples(ts);
"#;

impl Database {
    pub fn open(app_data_dir: &Path) -> Result<Self, DbError> {
        std::fs::create_dir_all(app_data_dir)?;
        let db_path = app_data_dir.join("igt.db");
        let conn = Connection::open(&db_path)?;

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             PRAGMA synchronous = NORMAL;",
        )?;

        let db = Self {
            conn: Mutex::new(conn),
            path: db_path,
        };
        db.run_migrations()?;
        db.prune_expired_samples()?;
        Ok(db)
    }

    fn run_migrations(&self) -> Result<(), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let current_version: u32 = conn
            .query_row(
                "SELECT value FROM schema_meta WHERE key = 'version'",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);

        if current_version < 1 {
            conn.execute_batch(MIGRATION_V1)?;
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '1')",
                [],
            )?;
        }

        if current_version < 2 {
            let _ = conn.execute("ALTER TABLE sessions ADD COLUMN game_ram_max REAL", []);
            let _ = conn.execute("ALTER TABLE samples ADD COLUMN game_ram_used_mb REAL", []);
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '2')",
                [],
            )?;
        }

        if current_version < 3 {
            let _ = conn.execute(
                "ALTER TABLE games ADD COLUMN is_completed INTEGER NOT NULL DEFAULT 0",
                [],
            );
            let _ = conn.execute("ALTER TABLE games ADD COLUMN completed_at TEXT", []);
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '3')",
                [],
            )?;
        }

        if current_version < 4 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS benchmarks (
                    id TEXT PRIMARY KEY,
                    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                    game_name TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    duration_s INTEGER NOT NULL,
                    graphics_api TEXT,
                    resolution TEXT,
                    cpu_name TEXT,
                    gpu_name TEXT,
                    fps_avg REAL,
                    fps_min REAL,
                    fps_max REAL,
                    fps_low1 REAL,
                    fps_low01 REAL,
                    frametime_avg_ms REAL,
                    cpu_temp_avg REAL,
                    cpu_temp_max REAL,
                    gpu_temp_avg REAL,
                    gpu_temp_max REAL,
                    cpu_power_avg REAL,
                    gpu_power_avg REAL,
                    vram_max_mb REAL,
                    game_ram_max_mb REAL,
                    synced_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_benchmarks_started ON benchmarks(started_at DESC);",
            )?;
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '4')",
                [],
            )?;
        }

        if current_version < 5 {
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN synced_at TEXT", []);
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '5')",
                [],
            )?;
        }

        if current_version < 6 {
            let _ = conn.execute("ALTER TABLE sessions ADD COLUMN cpu_power_avg REAL", []);
            let _ = conn.execute("ALTER TABLE sessions ADD COLUMN gpu_power_avg REAL", []);
            let _ = conn.execute("ALTER TABLE samples ADD COLUMN cpu_power_w REAL", []);
            let _ = conn.execute("ALTER TABLE samples ADD COLUMN gpu_power_w REAL", []);
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN samples_json TEXT", []);
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN video_path TEXT", []);
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '6')",
                [],
            )?;
        }

        if current_version < 7 {
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN sys_ram_max_mb REAL", []);
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '7')",
                [],
            )?;
        }

        if current_version < 8 {
            // Backfill sys_ram_max_mb on legacy benchmarks from the closest recorded session of the same game
            let _ = conn.execute(
                "UPDATE benchmarks
                 SET sys_ram_max_mb = (
                     SELECT s.ram_max
                     FROM sessions s
                     WHERE s.game_id = benchmarks.game_id AND s.ram_max IS NOT NULL
                     ORDER BY ABS(strftime('%s', s.started_at) - strftime('%s', benchmarks.started_at)) ASC
                     LIMIT 1
                 )
                 WHERE sys_ram_max_mb IS NULL",
                [],
            );
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '8')",
                [],
            )?;
        }

        if current_version < 9 {
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_sessions_ended ON sessions(ended_at)",
                [],
            )?;
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '9')",
                [],
            )?;
        }

        if current_version < 10 {
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN framegen_tech TEXT", []);
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN base_fps_avg REAL", []);
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN lsfg_resolution TEXT", []);
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', '10')",
                [],
            )?;
        }

        if current_version < 11 {
            let _ = conn.execute("ALTER TABLE benchmarks ADD COLUMN label TEXT", []);
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?1)",
                params![SCHEMA_VERSION.to_string()],
            )?;
        }

        let device_exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sync_state WHERE id = 1",
            [],
            |row| row.get(0),
        )?;
        if device_exists == 0 {
            let device_id = uuid::Uuid::new_v4().to_string();
            let device_name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows PC".into());
            conn.execute(
                "INSERT INTO sync_state (id, device_id, device_name) VALUES (1, ?1, ?2)",
                params![device_id, device_name],
            )?;
        }

        Ok(())
    }

    pub fn prune_expired_samples(&self) -> Result<usize, DbError> {
        let settings = self.get_settings()?;
        let cutoff = Utc::now() - chrono::Duration::days(i64::from(settings.sample_retention_days));
        let conn = self.conn.lock().expect("db mutex poisoned");
        let deleted = conn.execute(
            "DELETE FROM samples WHERE ts < ?1",
            params![cutoff.to_rfc3339()],
        )?;
        Ok(deleted)
    }

    pub fn get_settings(&self) -> Result<AppSettings, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;

        let mut map = HashMap::new();
        for row in rows {
            let (k, v) = row?;
            map.insert(k, v);
        }

        let defaults = AppSettings::default();
        Ok(AppSettings {
            language: map.get("language").cloned().unwrap_or(defaults.language),
            theme: map.get("theme").cloned().unwrap_or(defaults.theme),
            afk_threshold_minutes: map
                .get("afk_threshold_minutes")
                .and_then(|v| v.parse().ok())
                .unwrap_or(defaults.afk_threshold_minutes),
            sample_retention_days: map
                .get("sample_retention_days")
                .and_then(|v| v.parse().ok())
                .unwrap_or(defaults.sample_retention_days),
            telemetry_flush_interval_s: map
                .get("telemetry_flush_interval_s")
                .and_then(|v| v.parse::<u32>().ok())
                .map(|v| v.clamp(5, 300))
                .unwrap_or(defaults.telemetry_flush_interval_s),
            start_minimized: map
                .get("start_minimized")
                .and_then(|v| v.parse().ok())
                .unwrap_or(defaults.start_minimized),
            active_playtime_primary: map
                .get("active_playtime_primary")
                .and_then(|v| v.parse().ok())
                .unwrap_or(defaults.active_playtime_primary),
        })
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), DbError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let pairs = [
            ("language", settings.language.clone()),
            ("theme", settings.theme.clone()),
            (
                "afk_threshold_minutes",
                settings.afk_threshold_minutes.to_string(),
            ),
            (
                "sample_retention_days",
                settings.sample_retention_days.to_string(),
            ),
            (
                "telemetry_flush_interval_s",
                settings.telemetry_flush_interval_s.clamp(5, 300).to_string(),
            ),
            ("start_minimized", settings.start_minimized.to_string()),
            (
                "active_playtime_primary",
                settings.active_playtime_primary.to_string(),
            ),
        ];

        for (k, v) in pairs {
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
                params![k, v, now],
            )?;
        }
        Ok(())
    }

    pub fn get_status(&self) -> Result<DbStatus, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let games_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM games", [], |row| row.get(0))?;
        let sessions_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))?;
        let samples_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))?;

        Ok(DbStatus {
            db_path: self.path.to_string_lossy().to_string(),
            schema_version: SCHEMA_VERSION,
            games_count,
            sessions_count,
            samples_count,
        })
    }

    pub fn upsert_scanned_games(&self, scanned: &[ScannedGame]) -> Result<ScanSummary, DbError> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;

        let mut added = 0usize;
        let mut updated = 0usize;
        let mut seen_ids = HashSet::new();

        for game in scanned {
            let existing_id: Option<String> = tx
                .query_row(
                    "SELECT id FROM games WHERE source = ?1 AND source_id = ?2",
                    params![game.source, game.source_id],
                    |row| row.get(0),
                )
                .optional()?;

            let game_id = if let Some(id) = existing_id {
                tx.execute(
                    "UPDATE games
                     SET name = ?1, install_dir = ?2, install_size = ?3,
                         is_installed = 1, cover_url = COALESCE(?4, cover_url),
                         updated_at = ?5, synced_at = NULL
                     WHERE id = ?6",
                    params![
                        game.name,
                        game.install_dir,
                        game.install_size,
                        game.cover_url,
                        now,
                        id
                    ],
                )?;
                updated += 1;
                id
            } else {
                let new_id = uuid::Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO games (id, source, source_id, name, install_dir, install_size, is_installed, cover_url, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8)",
                    params![
                        new_id,
                        game.source,
                        game.source_id,
                        game.name,
                        game.install_dir,
                        game.install_size,
                        game.cover_url,
                        now
                    ],
                )?;
                added += 1;
                new_id
            };

            seen_ids.insert(game_id.clone());

            // Refresh executables for this game
            tx.execute(
                "DELETE FROM game_executables WHERE game_id = ?1",
                params![game_id],
            )?;
            for (idx, exe) in game.executables.iter().enumerate() {
                let _ = tx.execute(
                    "INSERT OR IGNORE INTO game_executables (game_id, exe_path, is_primary) VALUES (?1, ?2, ?3)",
                    params![game_id, exe, if idx == 0 { 1 } else { 0 }],
                );
            }
        }

        // Mark auto-scanned (non-manual) games that are no longer installed
        let mut marked_uninstalled = 0usize;
        let auto_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM games WHERE source != 'manual' AND is_installed = 1",
            )?;
            let rows = stmt.query_map([], |row| row.get(0))?;
            rows.filter_map(|r| r.ok()).collect()
        };

        for id in auto_ids {
            if !seen_ids.contains(&id) {
                tx.execute(
                    "UPDATE games SET is_installed = 0, updated_at = ?1, synced_at = NULL WHERE id = ?2",
                    params![now, id],
                )?;
                marked_uninstalled += 1;
            }
        }

        tx.commit()?;

        Ok(ScanSummary {
            total_found: scanned.len(),
            added,
            updated,
            marked_uninstalled,
        })
    }

    pub fn upsert_single_game(&self, game: &ScannedGame) -> Result<String, DbError> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;

        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM games WHERE source = ?1 AND source_id = ?2",
                params![game.source, game.source_id],
                |row| row.get(0),
            )
            .optional()?;

        let game_id = if let Some(id) = existing_id {
            tx.execute(
                "UPDATE games SET name = ?1, install_dir = ?2, install_size = ?3, is_installed = 1, updated_at = ?4, synced_at = NULL WHERE id = ?5",
                params![game.name, game.install_dir, game.install_size, now, id],
            )?;
            id
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO games (id, source, source_id, name, install_dir, install_size, is_installed, cover_url, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8)",
                params![
                    new_id,
                    game.source,
                    game.source_id,
                    game.name,
                    game.install_dir,
                    game.install_size,
                    game.cover_url,
                    now
                ],
            )?;
            new_id
        };

        tx.execute(
            "DELETE FROM game_executables WHERE game_id = ?1",
            params![game_id],
        )?;
        for (idx, exe) in game.executables.iter().enumerate() {
            let _ = tx.execute(
                "INSERT OR IGNORE INTO game_executables (game_id, exe_path, is_primary) VALUES (?1, ?2, ?3)",
                params![game_id, exe, if idx == 0 { 1 } else { 0 }],
            );
        }

        tx.commit()?;
        Ok(game_id)
    }

    pub fn get_existing_cover_map(&self) -> Result<HashMap<(String, String), String>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT source, source_id, cover_url
             FROM games
             WHERE source_id IS NOT NULL AND cover_url IS NOT NULL AND LENGTH(TRIM(cover_url)) > 0",
        )?;
        let mut map = HashMap::new();
        for row in stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })? {
            let (source, source_id, cover_url) = row?;
            map.insert((source, source_id), cover_url);
        }
        Ok(map)
    }

    pub fn list_games(&self, include_hidden: bool) -> Result<Vec<GameRecord>, DbError> {
        self.list_games_inner(include_hidden, true)
    }

    fn list_games_inner(
        &self,
        include_hidden: bool,
        include_executables: bool,
    ) -> Result<Vec<GameRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = if include_hidden {
            "SELECT g.id, g.source, g.source_id, g.name, g.install_dir, g.install_size,
                    g.is_installed, g.is_hidden, g.is_favorite, g.is_excluded,
                    COALESCE(g.is_completed, 0), g.completed_at, g.cover_url,
                    COALESCE(SUM(s.duration_s), 0) AS total_playtime_s,
                    COALESCE(SUM(s.active_s), 0) AS active_playtime_s,
                    COUNT(s.id) AS sessions_count,
                    MIN(s.started_at) AS first_played_at,
                    MAX(s.started_at) AS last_played_at
             FROM games g
             LEFT JOIN sessions s ON s.game_id = g.id
             GROUP BY g.id
             ORDER BY g.is_favorite DESC, active_playtime_s DESC, g.name COLLATE NOCASE ASC"
        } else {
            "SELECT g.id, g.source, g.source_id, g.name, g.install_dir, g.install_size,
                    g.is_installed, g.is_hidden, g.is_favorite, g.is_excluded,
                    COALESCE(g.is_completed, 0), g.completed_at, g.cover_url,
                    COALESCE(SUM(s.duration_s), 0) AS total_playtime_s,
                    COALESCE(SUM(s.active_s), 0) AS active_playtime_s,
                    COUNT(s.id) AS sessions_count,
                    MIN(s.started_at) AS first_played_at,
                    MAX(s.started_at) AS last_played_at
             FROM games g
             LEFT JOIN sessions s ON s.game_id = g.id
             WHERE g.is_hidden = 0
             GROUP BY g.id
             ORDER BY g.is_favorite DESC, active_playtime_s DESC, g.name COLLATE NOCASE ASC"
        };

        let mut stmt = conn.prepare(sql)?;
        let mut games: Vec<GameRecord> = stmt
            .query_map([], |row| {
                Ok(GameRecord {
                    id: row.get(0)?,
                    source: row.get(1)?,
                    source_id: row.get(2)?,
                    name: row.get(3)?,
                    install_dir: row.get(4)?,
                    install_size: row.get::<_, Option<i64>>(5)?.unwrap_or(0),
                    is_installed: row.get::<_, i64>(6)? != 0,
                    is_hidden: row.get::<_, i64>(7)? != 0,
                    is_favorite: row.get::<_, i64>(8)? != 0,
                    is_excluded: row.get::<_, i64>(9)? != 0,
                    is_completed: row.get::<_, i64>(10)? != 0,
                    completed_at: row.get(11)?,
                    cover_url: row.get(12)?,
                    executables: Vec::new(),
                    total_playtime_s: row.get(13)?,
                    active_playtime_s: row.get(14)?,
                    sessions_count: row.get(15)?,
                    first_played_at: row.get(16)?,
                    last_played_at: row.get(17)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        if include_executables {
            let mut exe_stmt = conn.prepare(
                "SELECT game_id, exe_path FROM game_executables ORDER BY is_primary DESC, id ASC",
            )?;
            let mut exe_map: HashMap<String, Vec<String>> = HashMap::new();
            let exe_rows = exe_stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            for r in exe_rows {
                let (gid, path) = r?;
                exe_map.entry(gid).or_default().push(path);
            }

            for g in &mut games {
                if let Some(exes) = exe_map.remove(&g.id) {
                    g.executables = exes;
                }
            }
        }

        Ok(games)
    }

    pub fn get_game_by_id(&self, game_id: &str) -> Result<Option<GameRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut game: Option<GameRecord> = conn
            .query_row(
                "SELECT g.id, g.source, g.source_id, g.name, g.install_dir, g.install_size,
                        g.is_installed, g.is_hidden, g.is_favorite, g.is_excluded,
                        COALESCE(g.is_completed, 0), g.completed_at, g.cover_url,
                        COALESCE(SUM(s.duration_s), 0) AS total_playtime_s,
                        COALESCE(SUM(s.active_s), 0) AS active_playtime_s,
                        COUNT(s.id) AS sessions_count,
                        MIN(s.started_at) AS first_played_at,
                        MAX(s.started_at) AS last_played_at
                 FROM games g
                 LEFT JOIN sessions s ON s.game_id = g.id
                 WHERE g.id = ?1
                 GROUP BY g.id",
                params![game_id],
                |row| {
                    Ok(GameRecord {
                        id: row.get(0)?,
                        source: row.get(1)?,
                        source_id: row.get(2)?,
                        name: row.get(3)?,
                        install_dir: row.get(4)?,
                        install_size: row.get::<_, Option<i64>>(5)?.unwrap_or(0),
                        is_installed: row.get::<_, i64>(6)? != 0,
                        is_hidden: row.get::<_, i64>(7)? != 0,
                        is_favorite: row.get::<_, i64>(8)? != 0,
                        is_excluded: row.get::<_, i64>(9)? != 0,
                        is_completed: row.get::<_, i64>(10)? != 0,
                        completed_at: row.get(11)?,
                        cover_url: row.get(12)?,
                        executables: Vec::new(),
                        total_playtime_s: row.get(13)?,
                        active_playtime_s: row.get(14)?,
                        sessions_count: row.get(15)?,
                        first_played_at: row.get(16)?,
                        last_played_at: row.get(17)?,
                    })
                },
            )
            .optional()?;

        if let Some(ref mut g) = game {
            let mut exe_stmt = conn.prepare(
                "SELECT exe_path FROM game_executables WHERE game_id = ?1 ORDER BY is_primary DESC, id ASC",
            )?;
            g.executables = exe_stmt
                .query_map(params![game_id], |row| row.get(0))?
                .collect::<Result<Vec<String>, _>>()?;
        }

        Ok(game)
    }

    pub fn get_top_played_game_completion_info(&self) -> Result<Option<CompletionInfo>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.query_row(
            "SELECT g.id, g.name, COALESCE(g.is_completed, 0),
                    COALESCE(SUM(s.active_s), 0) AS active_playtime_s,
                    COUNT(s.id),
                    MIN(s.started_at),
                    g.completed_at
             FROM games g
             INNER JOIN sessions s ON s.game_id = g.id
             WHERE g.is_hidden = 0
             GROUP BY g.id
             HAVING active_playtime_s > 0
             ORDER BY g.is_favorite DESC, active_playtime_s DESC
             LIMIT 1",
            [],
            |row| {
                Ok(CompletionInfo {
                    game_id: row.get(0)?,
                    game_name: row.get(1)?,
                    is_completed: row.get::<_, i64>(2)? != 0,
                    total_playtime_s: row.get(3)?,
                    sessions_count: row.get(4)?,
                    first_played_at: row.get(5)?,
                    completed_at: row.get(6)?,
                })
            },
        )
        .optional()
        .map_err(DbError::from)
    }

    pub fn toggle_game_flag(&self, game_id: &str, flag: &str) -> Result<bool, DbError> {
        let col = match flag {
            "favorite" => "is_favorite",
            "hidden" => "is_hidden",
            "excluded" => "is_excluded",
            _ => return Ok(false),
        };
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = format!(
            "UPDATE games SET {0} = CASE WHEN {0} = 0 THEN 1 ELSE 0 END, updated_at = ?1, synced_at = NULL WHERE id = ?2",
            col
        );
        conn.execute(&sql, params![now, game_id])?;
        let next_val: i64 = conn.query_row(
            &format!("SELECT {} FROM games WHERE id = ?1", col),
            params![game_id],
            |row| row.get(0),
        )?;
        Ok(next_val != 0)
    }

    pub fn set_game_completed(
        &self,
        game_id: &str,
        completed: bool,
    ) -> Result<CompletionInfo, DbError> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().expect("db mutex poisoned");
            if completed {
                conn.execute(
                    "UPDATE games
                     SET is_completed = 1,
                         completed_at = COALESCE(completed_at, ?1),
                         updated_at = ?1,
                         synced_at = NULL
                     WHERE id = ?2",
                    params![now, game_id],
                )?;
            } else {
                conn.execute(
                    "UPDATE games
                     SET is_completed = 0,
                         completed_at = NULL,
                         updated_at = ?1,
                         synced_at = NULL
                     WHERE id = ?2",
                    params![now, game_id],
                )?;
            }
        }
        self.get_game_completion_info(game_id)
    }

    pub fn get_game_completion_info(&self, game_id: &str) -> Result<CompletionInfo, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let info = conn.query_row(
            "SELECT g.id, g.name, COALESCE(g.is_completed, 0),
                    COALESCE(SUM(s.active_s), 0),
                    COUNT(s.id),
                    MIN(s.started_at),
                    g.completed_at
             FROM games g
             LEFT JOIN sessions s ON s.game_id = g.id
             WHERE g.id = ?1
             GROUP BY g.id",
            params![game_id],
            |row| {
                Ok(CompletionInfo {
                    game_id: row.get(0)?,
                    game_name: row.get(1)?,
                    is_completed: row.get::<_, i64>(2)? != 0,
                    total_playtime_s: row.get(3)?,
                    sessions_count: row.get(4)?,
                    first_played_at: row.get(5)?,
                    completed_at: row.get(6)?,
                })
            },
        )?;
        Ok(info)
    }

    pub fn insert_benchmark(&self, b: &BenchmarkRecord) -> Result<(), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO benchmarks (
                id, game_id, game_name, started_at, duration_s,
                graphics_api, resolution, cpu_name, gpu_name,
                fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb, sys_ram_max_mb,
                framegen_tech, base_fps_avg, lsfg_resolution,
                samples_json, video_path, label
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13, ?14, ?15,
                ?16, ?17, ?18, ?19,
                ?20, ?21, ?22, ?23, ?24,
                ?25, ?26, ?27,
                ?28, ?29, ?30
            )",
            params![
                b.id,
                b.game_id,
                b.game_name,
                b.started_at,
                b.duration_s,
                b.graphics_api,
                b.resolution,
                b.cpu_name,
                b.gpu_name,
                b.fps_avg,
                b.fps_min,
                b.fps_max,
                b.fps_low1,
                b.fps_low01,
                b.frametime_avg_ms,
                b.cpu_temp_avg,
                b.cpu_temp_max,
                b.gpu_temp_avg,
                b.gpu_temp_max,
                b.cpu_power_avg,
                b.gpu_power_avg,
                b.vram_max_mb,
                b.game_ram_max_mb,
                b.sys_ram_max_mb,
                b.framegen_tech,
                b.base_fps_avg,
                b.lsfg_resolution,
                b.samples_json,
                b.video_path,
                b.label,
            ],
        )?;
        Ok(())
    }

    pub fn list_benchmarks(&self, limit: usize) -> Result<Vec<BenchmarkRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, game_id, game_name, started_at, duration_s,
                    graphics_api, resolution, cpu_name, gpu_name,
                    fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                    cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                    cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb, sys_ram_max_mb,
                    framegen_tech, base_fps_avg, lsfg_resolution,
                    samples_json, video_path, label
             FROM benchmarks
             ORDER BY started_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], |row| {
                Ok(BenchmarkRecord {
                    id: row.get(0)?,
                    game_id: row.get(1)?,
                    game_name: row.get(2)?,
                    started_at: row.get(3)?,
                    duration_s: row.get(4)?,
                    graphics_api: row.get(5)?,
                    resolution: row.get(6)?,
                    cpu_name: row.get(7)?,
                    gpu_name: row.get(8)?,
                    fps_avg: row.get(9)?,
                    fps_min: row.get(10)?,
                    fps_max: row.get(11)?,
                    fps_low1: row.get(12)?,
                    fps_low01: row.get(13)?,
                    frametime_avg_ms: row.get(14)?,
                    cpu_temp_avg: row.get(15)?,
                    cpu_temp_max: row.get(16)?,
                    gpu_temp_avg: row.get(17)?,
                    gpu_temp_max: row.get(18)?,
                    cpu_power_avg: row.get(19)?,
                    gpu_power_avg: row.get(20)?,
                    vram_max_mb: row.get(21)?,
                    game_ram_max_mb: row.get(22)?,
                    sys_ram_max_mb: row.get(23)?,
                    framegen_tech: row.get(24)?,
                    base_fps_avg: row.get(25)?,
                    lsfg_resolution: row.get(26)?,
                    samples_json: row.get(27)?,
                    video_path: row.get(28)?,
                    label: row.get(29)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_benchmark_by_id(&self, id: &str) -> Result<Option<BenchmarkRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.query_row(
            "SELECT id, game_id, game_name, started_at, duration_s,
                    graphics_api, resolution, cpu_name, gpu_name,
                    fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                    cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                    cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb, sys_ram_max_mb,
                    framegen_tech, base_fps_avg, lsfg_resolution,
                    samples_json, video_path, label
             FROM benchmarks
             WHERE id = ?1",
            params![id],
            |row| {
                Ok(BenchmarkRecord {
                    id: row.get(0)?,
                    game_id: row.get(1)?,
                    game_name: row.get(2)?,
                    started_at: row.get(3)?,
                    duration_s: row.get(4)?,
                    graphics_api: row.get(5)?,
                    resolution: row.get(6)?,
                    cpu_name: row.get(7)?,
                    gpu_name: row.get(8)?,
                    fps_avg: row.get(9)?,
                    fps_min: row.get(10)?,
                    fps_max: row.get(11)?,
                    fps_low1: row.get(12)?,
                    fps_low01: row.get(13)?,
                    frametime_avg_ms: row.get(14)?,
                    cpu_temp_avg: row.get(15)?,
                    cpu_temp_max: row.get(16)?,
                    gpu_temp_avg: row.get(17)?,
                    gpu_temp_max: row.get(18)?,
                    cpu_power_avg: row.get(19)?,
                    gpu_power_avg: row.get(20)?,
                    vram_max_mb: row.get(21)?,
                    game_ram_max_mb: row.get(22)?,
                    sys_ram_max_mb: row.get(23)?,
                    framegen_tech: row.get(24)?,
                    base_fps_avg: row.get(25)?,
                    lsfg_resolution: row.get(26)?,
                    samples_json: row.get(27)?,
                    video_path: row.get(28)?,
                    label: row.get(29)?,
                })
            },
        )
        .optional()
        .map_err(DbError::from)
    }

    /// Upsert a benchmark imported from a `.igtbench` package.
    /// If the benchmark ID already exists locally (e.g. from Cloud Sync), enriches missing
    /// `samples_json`, `video_path`, and `label` without duplicating the entry.
    pub fn upsert_imported_benchmark(&self, b: &BenchmarkRecord) -> Result<BenchmarkRecord, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let resolved_game_id: String = conn
            .query_row(
                "SELECT id FROM games WHERE id = ?1 OR LOWER(name) = LOWER(?2) LIMIT 1",
                params![b.game_id, b.game_name],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_else(|| b.game_id.clone());

        conn.execute(
            "INSERT INTO benchmarks (
                id, game_id, game_name, started_at, duration_s,
                graphics_api, resolution, cpu_name, gpu_name,
                fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb, sys_ram_max_mb,
                framegen_tech, base_fps_avg, lsfg_resolution,
                samples_json, video_path, label
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13, ?14, ?15,
                ?16, ?17, ?18, ?19,
                ?20, ?21, ?22, ?23, ?24,
                ?25, ?26, ?27,
                ?28, ?29, ?30
            )
            ON CONFLICT(id) DO UPDATE SET
                samples_json = COALESCE(excluded.samples_json, benchmarks.samples_json),
                video_path = COALESCE(excluded.video_path, benchmarks.video_path),
                label = COALESCE(excluded.label, benchmarks.label)",
            params![
                b.id,
                resolved_game_id,
                b.game_name,
                b.started_at,
                b.duration_s,
                b.graphics_api,
                b.resolution,
                b.cpu_name,
                b.gpu_name,
                b.fps_avg,
                b.fps_min,
                b.fps_max,
                b.fps_low1,
                b.fps_low01,
                b.frametime_avg_ms,
                b.cpu_temp_avg,
                b.cpu_temp_max,
                b.gpu_temp_avg,
                b.gpu_temp_max,
                b.cpu_power_avg,
                b.gpu_power_avg,
                b.vram_max_mb,
                b.game_ram_max_mb,
                b.sys_ram_max_mb,
                b.framegen_tech,
                b.base_fps_avg,
                b.lsfg_resolution,
                b.samples_json,
                b.video_path,
                b.label,
            ],
        )?;

        let mut out = b.clone();
        out.game_id = resolved_game_id;
        Ok(out)
    }

    pub fn update_benchmark_label(
        &self,
        id: &str,
        label: Option<&str>,
    ) -> Result<Option<String>, DbError> {
        let cleaned = label
            .map(|s| s.trim().chars().take(80).collect::<String>())
            .filter(|s| !s.is_empty());
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE benchmarks SET label = ?1, synced_at = NULL WHERE id = ?2",
            params![cleaned, id],
        )?;
        Ok(cleaned)
    }

    pub fn attach_benchmark_video(
        &self,
        id: &str,
        video_path: Option<&str>,
    ) -> Result<bool, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let n = conn.execute(
            "UPDATE benchmarks SET video_path = ?1 WHERE id = ?2",
            params![video_path, id],
        )?;
        Ok(n > 0)
    }

    pub fn list_benchmark_video_paths(&self) -> Result<Vec<String>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT video_path FROM benchmarks WHERE video_path IS NOT NULL AND LENGTH(TRIM(video_path)) > 0",
        )?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_benchmark_video_path(&self, id: &str) -> Result<Option<String>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.query_row(
            "SELECT video_path FROM benchmarks WHERE id = ?1",
            params![id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map(|opt| opt.flatten().filter(|s| !s.trim().is_empty()))
        .map_err(DbError::from)
    }

    pub fn delete_benchmark(&self, id: &str) -> Result<(), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute("DELETE FROM benchmarks WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn delete_game(&self, game_id: &str) -> Result<(), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute("DELETE FROM games WHERE id = ?1", params![game_id])?;
        Ok(())
    }

    pub fn get_dashboard_stats(&self, include_hidden: bool) -> Result<DashboardStats, DbError> {
        let games = self.list_games_inner(include_hidden, false)?;
        let settings = self.get_settings()?;

        let total_games = games.len() as i64;
        let installed_games = games.iter().filter(|g| g.is_installed).count() as i64;
        let not_installed_games = total_games - installed_games;
        let hidden_games = games.iter().filter(|g| g.is_hidden).count() as i64;
        let favorite_games = games.iter().filter(|g| g.is_favorite).count() as i64;

        let playtime_of = |g: &GameRecord| -> i64 {
            if settings.active_playtime_primary {
                g.active_playtime_s
            } else {
                g.total_playtime_s
            }
        };

        let played_games = games.iter().filter(|g| playtime_of(g) > 0).count() as i64;
        let not_played_games = total_games - played_games;
        let total_install_size: i64 = games
            .iter()
            .filter(|g| g.is_installed)
            .map(|g| g.install_size)
            .sum();
        let total_playtime_s: i64 = games.iter().map(playtime_of).sum();
        let avg_playtime_s = if played_games > 0 {
            total_playtime_s / played_games
        } else {
            0
        };

        let mut store_map: HashMap<String, i64> = HashMap::new();
        for g in &games {
            *store_map.entry(g.source.clone()).or_insert(0) += 1;
        }
        let mut by_store: Vec<StoreCount> = store_map
            .into_iter()
            .map(|(source, count)| StoreCount { source, count })
            .collect();
        by_store.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.source.cmp(&b.source)));

        let mut top_playtime: Vec<TopPlaytimeGame> = games
            .iter()
            .map(|g| TopPlaytimeGame {
                id: g.id.clone(),
                name: g.name.clone(),
                source: g.source.clone(),
                playtime_s: playtime_of(g),
            })
            .collect();
        top_playtime.sort_by(|a, b| b.playtime_s.cmp(&a.playtime_s).then_with(|| a.name.cmp(&b.name)));
        top_playtime.truncate(10);

        // Session & performance aggregates + 365-day daily activity heatmap (local timezone)
        let mut total_sessions: i64 = 0;
        let mut total_sess_playtime_s: i64 = 0;
        let mut longest_session_s: i64 = 0;
        let mut longest_session_game: Option<String> = None;
        let mut fps_sum: f64 = 0.0;
        let mut fps_cnt: i64 = 0;
        let mut low1_sum: f64 = 0.0;
        let mut low1_cnt: i64 = 0;
        let mut peak_gpu_temp: Option<f64> = None;
        let mut peak_cpu_temp: Option<f64> = None;
        let mut daily_map: HashMap<String, (i64, i64)> = HashMap::new();

        let cutoff_date = (Local::now() - chrono::Duration::days(370)).date_naive();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let hidden_filter = if include_hidden {
            ""
        } else {
            "AND g.is_hidden = 0"
        };
        let sess_sql = format!(
            "SELECT s.started_at, s.duration_s, s.active_s, s.fps_avg, s.fps_low1,
                    s.gpu_temp_max, s.cpu_temp_max, g.name
             FROM sessions s
             JOIN games g ON g.id = s.game_id
             WHERE s.ended_at IS NOT NULL {}",
            hidden_filter
        );
        let mut stmt = conn.prepare(&sess_sql)?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<f64>>(3)?,
                row.get::<_, Option<f64>>(4)?,
                row.get::<_, Option<f64>>(5)?,
                row.get::<_, Option<f64>>(6)?,
                row.get::<_, String>(7)?,
            ))
        })?;

        for row_res in rows {
            let (started_at, dur_s, act_s, fps_avg, fps_low1, gpu_t, cpu_t, game_name) = row_res?;
            let pt = if settings.active_playtime_primary {
                act_s
            } else {
                dur_s
            };
            total_sessions += 1;
            total_sess_playtime_s += pt;
            if pt > longest_session_s {
                longest_session_s = pt;
                longest_session_game = Some(game_name);
            }
            if let Some(f) = fps_avg {
                if f > 0.0 {
                    fps_sum += f;
                    fps_cnt += 1;
                }
            }
            if let Some(l) = fps_low1 {
                if l > 0.0 {
                    low1_sum += l;
                    low1_cnt += 1;
                }
            }
            if let Some(gt) = gpu_t {
                peak_gpu_temp = Some(peak_gpu_temp.map_or(gt, |c| c.max(gt)));
            }
            if let Some(ct) = cpu_t {
                peak_cpu_temp = Some(peak_cpu_temp.map_or(ct, |c| c.max(ct)));
            }

            if let Ok(dt_utc) = DateTime::parse_from_rfc3339(&started_at) {
                let local_date = dt_utc.with_timezone(&Local).date_naive();
                if local_date >= cutoff_date {
                    let key = local_date.format("%Y-%m-%d").to_string();
                    let entry = daily_map.entry(key).or_insert((0, 0));
                    entry.0 += pt;
                    entry.1 += 1;
                }
            }
        }

        let avg_session_s = if total_sessions > 0 {
            total_sess_playtime_s / total_sessions
        } else {
            0
        };
        let avg_fps = if fps_cnt > 0 {
            Some(fps_sum / (fps_cnt as f64))
        } else {
            None
        };
        let avg_fps_low1 = if low1_cnt > 0 {
            Some(low1_sum / (low1_cnt as f64))
        } else {
            None
        };

        let mut daily_activity: Vec<DailyActivityPoint> = daily_map
            .into_iter()
            .map(|(date, (playtime_s, sessions_count))| DailyActivityPoint {
                date,
                playtime_s,
                sessions_count,
            })
            .collect();
        daily_activity.sort_by(|a, b| a.date.cmp(&b.date));

        Ok(DashboardStats {
            total_games,
            installed_games,
            not_installed_games,
            hidden_games,
            favorite_games,
            played_games,
            not_played_games,
            total_install_size,
            total_playtime_s,
            avg_playtime_s,
            by_store,
            top_playtime,
            total_sessions,
            avg_session_s,
            longest_session_s,
            longest_session_game,
            avg_fps,
            avg_fps_low1,
            peak_gpu_temp,
            peak_cpu_temp,
            daily_activity,
        })
    }

    pub fn upsert_hardware_profile(&self, hw: &HardwareInfo) -> Result<HardwareProfileRecord, DbError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");

        let existing: Option<HardwareProfileRecord> = conn
            .query_row(
                "SELECT id, cpu_name, cpu_cores, cpu_threads, gpu_name, gpu_vendor, gpu_vram_mb, gpu_driver, ram_total_mb, ram_speed_mhz, os_build, fingerprint, first_seen
                 FROM hardware_profiles WHERE fingerprint = ?1",
                params![hw.fingerprint],
                |row| {
                    Ok(HardwareProfileRecord {
                        id: row.get(0)?,
                        cpu_name: row.get(1)?,
                        cpu_cores: row.get(2)?,
                        cpu_threads: row.get(3)?,
                        gpu_name: row.get(4)?,
                        gpu_vendor: row.get(5)?,
                        gpu_vram_mb: row.get(6)?,
                        gpu_driver: row.get(7)?,
                        ram_total_mb: row.get(8)?,
                        ram_speed_mhz: row.get(9)?,
                        os_build: row.get(10)?,
                        fingerprint: row.get(11)?,
                        first_seen: row.get(12)?,
                    })
                },
            )
            .optional()?;

        if let Some(mut profile) = existing {
            // Update driver / RAM speed / OS build if upgraded on same hardware
            if profile.gpu_driver != hw.primary_gpu_driver
                || profile.ram_speed_mhz != hw.ram_speed_mhz
                || profile.os_build.as_deref() != Some(hw.os_build.as_str())
            {
                conn.execute(
                    "UPDATE hardware_profiles SET gpu_driver = ?1, ram_speed_mhz = ?2, os_build = ?3, synced_at = NULL WHERE id = ?4",
                    params![hw.primary_gpu_driver, hw.ram_speed_mhz, hw.os_build, profile.id],
                )?;
                profile.gpu_driver = hw.primary_gpu_driver.clone();
                profile.ram_speed_mhz = hw.ram_speed_mhz;
                profile.os_build = Some(hw.os_build.clone());
            }
            return Ok(profile);
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO hardware_profiles (id, cpu_name, cpu_cores, cpu_threads, gpu_name, gpu_vendor, gpu_vram_mb, gpu_driver, ram_total_mb, ram_speed_mhz, os_build, fingerprint, first_seen)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id,
                hw.cpu_name,
                hw.cpu_cores,
                hw.cpu_threads,
                hw.primary_gpu_name,
                hw.primary_gpu_vendor,
                hw.primary_gpu_vram_mb,
                hw.primary_gpu_driver,
                hw.ram_total_mb,
                hw.ram_speed_mhz,
                hw.os_build,
                hw.fingerprint,
                now
            ],
        )?;

        Ok(HardwareProfileRecord {
            id,
            cpu_name: hw.cpu_name.clone(),
            cpu_cores: Some(hw.cpu_cores),
            cpu_threads: Some(hw.cpu_threads),
            gpu_name: hw.primary_gpu_name.clone(),
            gpu_vendor: Some(hw.primary_gpu_vendor.clone()),
            gpu_vram_mb: Some(hw.primary_gpu_vram_mb),
            gpu_driver: hw.primary_gpu_driver.clone(),
            ram_total_mb: Some(hw.ram_total_mb),
            ram_speed_mhz: hw.ram_speed_mhz,
            os_build: Some(hw.os_build.clone()),
            fingerprint: hw.fingerprint.clone(),
            first_seen: now,
        })
    }

    pub fn list_hardware_profiles(&self) -> Result<Vec<HardwareProfileRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, cpu_name, cpu_cores, cpu_threads, gpu_name, gpu_vendor, gpu_vram_mb, gpu_driver, ram_total_mb, ram_speed_mhz, os_build, fingerprint, first_seen
             FROM hardware_profiles
             ORDER BY first_seen DESC",
        )?;

        let rows = stmt
            .query_map([], |row| {
                Ok(HardwareProfileRecord {
                    id: row.get(0)?,
                    cpu_name: row.get(1)?,
                    cpu_cores: row.get(2)?,
                    cpu_threads: row.get(3)?,
                    gpu_name: row.get(4)?,
                    gpu_vendor: row.get(5)?,
                    gpu_vram_mb: row.get(6)?,
                    gpu_driver: row.get(7)?,
                    ram_total_mb: row.get(8)?,
                    ram_speed_mhz: row.get(9)?,
                    os_build: row.get(10)?,
                    fingerprint: row.get(11)?,
                    first_seen: row.get(12)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Close any sessions left open after a crash/power loss using `last_heartbeat`.
    /// Sessions shorter than 60s are discarded.
    pub fn recover_orphaned_sessions(&self) -> Result<usize, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let deleted = conn.execute(
            "DELETE FROM sessions WHERE ended_at IS NULL AND duration_s < 60",
            [],
        )?;
        let closed = conn.execute(
            "UPDATE sessions SET ended_at = last_heartbeat, synced_at = NULL WHERE ended_at IS NULL",
            [],
        )?;
        Ok(deleted + closed)
    }

    pub fn get_trackable_games(&self) -> Result<Vec<TrackableGame>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, name, install_dir FROM games WHERE is_installed = 1 AND is_excluded = 0",
        )?;
        let mut games: Vec<TrackableGame> = stmt
            .query_map([], |row| {
                let dir: Option<String> = row.get(2)?;
                Ok(TrackableGame {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    install_dir_lower: dir.map(|d| d.to_lowercase()),
                    executables: Vec::new(),
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut exe_stmt = conn.prepare(
            "SELECT game_id, exe_path FROM game_executables ORDER BY is_primary DESC, id ASC",
        )?;
        let mut exe_map: HashMap<String, Vec<String>> = HashMap::new();
        for r in exe_stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })? {
            let (gid, path) = r?;
            exe_map.entry(gid).or_default().push(path);
        }

        for g in &mut games {
            if let Some(exes) = exe_map.remove(&g.id) {
                g.executables = exes;
            }
        }
        Ok(games)
    }

    pub fn start_session(
        &self,
        game_id: &str,
        hardware_profile_id: Option<&str>,
        resolution: Option<&str>,
        refresh_hz: Option<i32>,
    ) -> Result<String, DbError> {
        let id = uuid::Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO sessions (id, game_id, hardware_profile_id, started_at, last_heartbeat, duration_s, active_s, resolution, refresh_hz)
             VALUES (?1, ?2, ?3, ?4, ?4, 0, 0, ?5, ?6)",
            params![id, game_id, hardware_profile_id, now, resolution, refresh_hz],
        )?;
        Ok(id)
    }

    pub fn heartbeat_session(
        &self,
        session_id: &str,
        duration_s: i64,
        active_s: i64,
    ) -> Result<(), DbError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE sessions SET last_heartbeat = ?1, duration_s = ?2, active_s = ?3 WHERE id = ?4",
            params![now, duration_s, active_s, session_id],
        )?;
        Ok(())
    }

    /// Batch insert per-second telemetry samples in a single transaction.
    pub fn insert_samples_batch(&self, samples: &[SampleInput]) -> Result<(), DbError> {
        if samples.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO samples (
                    session_id, ts, fps, frametime_ms,
                    cpu_usage, cpu_temp, cpu_clock_mhz, cpu_power_w,
                    gpu_usage, gpu_temp, gpu_clock_mhz, gpu_power_w,
                    vram_used_mb, ram_used_mb, game_ram_used_mb, is_afk
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            )?;
            for s in samples {
                stmt.execute(params![
                    s.session_id,
                    s.ts,
                    s.fps,
                    s.frametime_ms,
                    s.cpu_usage,
                    s.cpu_temp,
                    s.cpu_clock_mhz,
                    s.cpu_power_w,
                    s.gpu_usage,
                    s.gpu_temp,
                    s.gpu_clock_mhz,
                    s.gpu_power_w,
                    s.vram_used_mb,
                    s.ram_used_mb,
                    s.game_ram_used_mb,
                    if s.is_afk { 1 } else { 0 }
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_session_samples(&self, session_id: &str) -> Result<Vec<SampleRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT ts, fps, frametime_ms, cpu_usage, cpu_temp, cpu_clock_mhz, cpu_power_w,
                    gpu_usage, gpu_temp, gpu_clock_mhz, gpu_power_w,
                    vram_used_mb, ram_used_mb, game_ram_used_mb, is_afk
             FROM samples
             WHERE session_id = ?1
             ORDER BY id ASC",
        )?;
        let rows = stmt
            .query_map(params![session_id], |row| {
                Ok(SampleRecord {
                    ts: row.get(0)?,
                    fps: row.get(1)?,
                    frametime_ms: row.get(2)?,
                    cpu_usage: row.get(3)?,
                    cpu_temp: row.get(4)?,
                    cpu_clock_mhz: row.get(5)?,
                    cpu_power_w: row.get(6)?,
                    gpu_usage: row.get(7)?,
                    gpu_temp: row.get(8)?,
                    gpu_clock_mhz: row.get(9)?,
                    gpu_power_w: row.get(10)?,
                    vram_used_mb: row.get(11)?,
                    ram_used_mb: row.get(12)?,
                    game_ram_used_mb: row.get(13)?,
                    is_afk: row.get::<_, i64>(14)? != 0,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Finalize a session with computed telemetry stats. Sessions shorter than 60s are discarded per plan.md.
    pub fn finish_session(
        &self,
        session_id: &str,
        duration_s: i64,
        active_s: i64,
        stats: Option<&SessionStats>,
    ) -> Result<bool, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        if duration_s < 60 {
            conn.execute("DELETE FROM sessions WHERE id = ?1", params![session_id])?;
            return Ok(false);
        }
        let now = Utc::now().to_rfc3339();
        let st = stats.cloned().unwrap_or_default();
        conn.execute(
            "UPDATE sessions
             SET ended_at = ?1, last_heartbeat = ?1, duration_s = ?2, active_s = ?3,
                 fps_avg = ?4, fps_min = ?5, fps_max = ?6, fps_low1 = ?7, fps_low01 = ?8,
                 cpu_avg = ?9, cpu_max = ?10, gpu_avg = ?11, gpu_max = ?12,
                 cpu_temp_max = ?13, gpu_temp_max = ?14,
                 cpu_power_avg = ?15, gpu_power_avg = ?16,
                 ram_max = ?17, game_ram_max = ?18, vram_max = ?19,
                 synced_at = NULL
             WHERE id = ?20",
            params![
                now,
                duration_s,
                active_s,
                st.fps_avg,
                st.fps_min,
                st.fps_max,
                st.fps_low1,
                st.fps_low01,
                st.cpu_avg,
                st.cpu_max,
                st.gpu_avg,
                st.gpu_max,
                st.cpu_temp_max,
                st.gpu_temp_max,
                st.cpu_power_avg,
                st.gpu_power_avg,
                st.ram_max,
                st.game_ram_max,
                st.vram_max,
                session_id
            ],
        )?;
        Ok(true)
    }

    /// Shared SQL-optimized playtime calculator:
    /// - Computes `all_time_s` with a single SQL `SUM()` aggregate (zero per-row RFC3339 parsing on history).
    /// - Scans only recent sessions (`ended_at >= midnight_utc - 2d`) to prorate sessions crossing local midnight.
    fn get_playtime_totals_for(&self, game_id: Option<&str>) -> Result<(i64, i64), DbError> {
        let settings = self.get_settings()?;
        let now_local = Local::now();
        let midnight_naive = now_local
            .date_naive()
            .and_hms_opt(0, 0, 0)
            .expect("valid midnight");
        let midnight_utc: DateTime<Utc> = Local
            .from_local_datetime(&midnight_naive)
            .earliest()
            .map(|dt| dt.with_timezone(&Utc))
            .unwrap_or_else(Utc::now);
        // 2-day lookback window safely covers every valid RFC3339 timezone offset (-12:00..+14:00)
        let recent_cutoff = (midnight_utc - chrono::Duration::days(2)).to_rfc3339();
        let col = if settings.active_playtime_primary {
            "active_s"
        } else {
            "duration_s"
        };

        let conn = self.conn.lock().expect("db mutex poisoned");
        let all_time_s: i64 = match game_id {
            Some(gid) => conn.query_row(
                &format!(
                    "SELECT COALESCE(SUM({}), 0) FROM sessions WHERE game_id = ?1 AND ended_at IS NOT NULL",
                    col
                ),
                params![gid],
                |r| r.get(0),
            )?,
            None => conn.query_row(
                &format!(
                    "SELECT COALESCE(SUM({}), 0) FROM sessions WHERE ended_at IS NOT NULL",
                    col
                ),
                [],
                |r| r.get(0),
            )?,
        };

        let mut today_s: i64 = 0;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<(String, String, i64)> {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        };

        let recent_rows: Vec<(String, String, i64)> = match game_id {
            Some(gid) => {
                let mut stmt = conn.prepare(&format!(
                    "SELECT started_at, ended_at, {}
                     FROM sessions
                     WHERE game_id = ?1 AND ended_at IS NOT NULL AND ended_at >= ?2",
                    col
                ))?;
                let out = stmt
                    .query_map(params![gid, recent_cutoff], map_row)?
                    .collect::<Result<Vec<_>, _>>()?;
                out
            }
            None => {
                let mut stmt = conn.prepare(&format!(
                    "SELECT started_at, ended_at, {}
                     FROM sessions
                     WHERE ended_at IS NOT NULL AND ended_at >= ?1",
                    col
                ))?;
                let out = stmt
                    .query_map(params![recent_cutoff], map_row)?
                    .collect::<Result<Vec<_>, _>>()?;
                out
            }
        };

        for (start_str, end_str, counted_s) in recent_rows {
            if let (Ok(start_dt), Ok(end_dt)) = (
                DateTime::parse_from_rfc3339(&start_str),
                DateTime::parse_from_rfc3339(&end_str),
            ) {
                let s_utc = start_dt.with_timezone(&Utc);
                let e_utc = end_dt.with_timezone(&Utc);
                if e_utc > midnight_utc {
                    if s_utc >= midnight_utc {
                        today_s += counted_s;
                    } else {
                        // Session crossed local midnight: prorate playtime inside today
                        let total_span = (e_utc - s_utc).num_seconds().max(1);
                        let today_span = (e_utc - midnight_utc).num_seconds().max(0);
                        today_s += (counted_s * today_span) / total_span;
                    }
                }
            }
        }

        Ok((today_s, all_time_s))
    }

    /// Compute `(today_active_s, all_time_active_s)` for a single game,
    /// splitting any session that crosses local midnight (00:00).
    pub fn get_playtime_totals(&self, game_id: &str) -> Result<(i64, i64), DbError> {
        self.get_playtime_totals_for(Some(game_id))
    }

    /// Compute `(today_active_s, all_time_active_s)` across ALL games (for overlay `playtimeScope: "all"`).
    pub fn get_global_playtime_totals(&self) -> Result<(i64, i64), DbError> {
        self.get_playtime_totals_for(None)
    }

    pub fn list_recent_sessions(&self, limit: i64) -> Result<Vec<SessionRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT s.id, s.game_id, g.name, s.started_at, s.ended_at, s.duration_s, s.active_s,
                    s.fps_avg, s.fps_min, s.fps_max, s.fps_low1, s.fps_low01,
                    s.cpu_avg, s.cpu_max, s.gpu_avg, s.gpu_max,
                    s.cpu_temp_max, s.gpu_temp_max, s.cpu_power_avg, s.gpu_power_avg,
                    s.ram_max, s.game_ram_max, s.vram_max,
                    s.resolution, s.refresh_hz
             FROM sessions s
             INNER JOIN games g ON g.id = s.game_id
             WHERE s.ended_at IS NOT NULL
             ORDER BY s.started_at DESC
             LIMIT ?1",
        )?;

        let rows = stmt
            .query_map(params![limit], |row| {
                Ok(SessionRecord {
                    id: row.get(0)?,
                    game_id: row.get(1)?,
                    game_name: row.get(2)?,
                    started_at: row.get(3)?,
                    ended_at: row.get(4)?,
                    duration_s: row.get(5)?,
                    active_s: row.get(6)?,
                    fps_avg: row.get(7)?,
                    fps_min: row.get(8)?,
                    fps_max: row.get(9)?,
                    fps_low1: row.get(10)?,
                    fps_low01: row.get(11)?,
                    cpu_avg: row.get(12)?,
                    cpu_max: row.get(13)?,
                    gpu_avg: row.get(14)?,
                    gpu_max: row.get(15)?,
                    cpu_temp_max: row.get(16)?,
                    gpu_temp_max: row.get(17)?,
                    cpu_power_avg: row.get(18)?,
                    gpu_power_avg: row.get(19)?,
                    ram_max: row.get(20)?,
                    game_ram_max: row.get(21)?,
                    vram_max: row.get(22)?,
                    resolution: row.get(23)?,
                    refresh_hz: row.get(24)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_game_sessions(
        &self,
        game_id: &str,
        limit: i64,
    ) -> Result<Vec<SessionRecord>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT s.id, s.game_id, g.name, s.started_at, s.ended_at, s.duration_s, s.active_s,
                    s.fps_avg, s.fps_min, s.fps_max, s.fps_low1, s.fps_low01,
                    s.cpu_avg, s.cpu_max, s.gpu_avg, s.gpu_max,
                    s.cpu_temp_max, s.gpu_temp_max, s.cpu_power_avg, s.gpu_power_avg,
                    s.ram_max, s.game_ram_max, s.vram_max,
                    s.resolution, s.refresh_hz
             FROM sessions s
             INNER JOIN games g ON g.id = s.game_id
             WHERE s.game_id = ?1 AND s.ended_at IS NOT NULL
             ORDER BY s.started_at DESC
             LIMIT ?2",
        )?;

        let rows = stmt
            .query_map(params![game_id, limit], |row| {
                Ok(SessionRecord {
                    id: row.get(0)?,
                    game_id: row.get(1)?,
                    game_name: row.get(2)?,
                    started_at: row.get(3)?,
                    ended_at: row.get(4)?,
                    duration_s: row.get(5)?,
                    active_s: row.get(6)?,
                    fps_avg: row.get(7)?,
                    fps_min: row.get(8)?,
                    fps_max: row.get(9)?,
                    fps_low1: row.get(10)?,
                    fps_low01: row.get(11)?,
                    cpu_avg: row.get(12)?,
                    cpu_max: row.get(13)?,
                    gpu_avg: row.get(14)?,
                    gpu_max: row.get(15)?,
                    cpu_temp_max: row.get(16)?,
                    gpu_temp_max: row.get(17)?,
                    cpu_power_avg: row.get(18)?,
                    gpu_power_avg: row.get(19)?,
                    ram_max: row.get(20)?,
                    game_ram_max: row.get(21)?,
                    vram_max: row.get(22)?,
                    resolution: row.get(23)?,
                    refresh_hz: row.get(24)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_setting_raw(&self, key: &str) -> Result<Option<String>, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(DbError::from)
    }

    pub fn set_setting_raw(&self, key: &str, value: &str) -> Result<(), DbError> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params![key, value, now],
        )?;
        Ok(())
    }

    // Cloud Sync methods live in `crate::db_sync` (`impl Database`).

    pub fn export_sqlite_snapshot(&self, dest: &Path) -> Result<(), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let dest_str = dest.to_string_lossy().to_string();
        conn.execute("VACUUM INTO ?1", params![dest_str])?;
        Ok(())
    }

    /// Safely merges an untrusted `.igtbackup` SQLite file using an isolated read-only connection
    /// with `PRAGMA trusted_schema = OFF` and strict `type = 'table'` verification (never `ATTACH`es
    /// external SQLite files onto the live connection, preventing malicious VIEW/trigger execution).
    pub fn merge_from_sqlite_file(&self, src: &Path) -> Result<MergeSummary, DbError> {
        let bak_conn = Connection::open_with_flags(
            src,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        bak_conn.execute_batch(
            "PRAGMA trusted_schema = OFF;
             PRAGMA query_only = ON;",
        )?;

        let bak_is_real_table = |table: &str| -> Result<bool, rusqlite::Error> {
            let cnt: i64 = bak_conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |r| r.get(0),
            )?;
            Ok(cnt == 1)
        };

        for required in [
            "hardware_profiles",
            "games",
            "game_executables",
            "sessions",
            "samples",
        ] {
            if !bak_is_real_table(required)? {
                return Err(DbError::Io(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("Backup database is missing valid '{}' table", required),
                )));
            }
        }

        let bak_has_col = |table: &str, col: &str| -> Result<bool, rusqlite::Error> {
            let sql = format!("PRAGMA table_info({})", table);
            let mut stmt = bak_conn.prepare(&sql)?;
            let cols: Vec<String> = stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .filter_map(|r| r.ok())
                .collect();
            Ok(cols.iter().any(|c| c == col))
        };

        let bak_has_game_ram_max = bak_has_col("sessions", "game_ram_max")?;
        let bak_has_session_power = bak_has_col("sessions", "cpu_power_avg")?;
        let bak_has_game_ram_sample = bak_has_col("samples", "game_ram_used_mb")?;
        let bak_has_sample_power = bak_has_col("samples", "cpu_power_w")?;
        let bak_has_completed = bak_has_col("games", "is_completed")?;
        let bak_has_benchmarks = bak_is_real_table("benchmarks")?;
        let bak_has_bench_v6 = if bak_has_benchmarks {
            bak_has_col("benchmarks", "samples_json")?
        } else {
            false
        };
        let bak_has_bench_sys_ram = if bak_has_benchmarks {
            bak_has_col("benchmarks", "sys_ram_max_mb")?
        } else {
            false
        };
        let bak_has_bench_fg = if bak_has_benchmarks {
            bak_has_col("benchmarks", "framegen_tech")?
        } else {
            false
        };
        let bak_has_bench_label = if bak_has_benchmarks {
            bak_has_col("benchmarks", "label")?
        } else {
            false
        };

        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;

        // 1. Hardware profiles
        {
            let mut sel = bak_conn.prepare(
                "SELECT id, cpu_name, cpu_cores, cpu_threads, gpu_name, gpu_vendor, gpu_vram_mb,
                        gpu_driver, ram_total_mb, ram_speed_mhz, os_build, fingerprint, first_seen, synced_at
                 FROM hardware_profiles",
            )?;
            let mut ins = tx.prepare(
                "INSERT OR IGNORE INTO hardware_profiles
                 (id, cpu_name, cpu_cores, cpu_threads, gpu_name, gpu_vendor, gpu_vram_mb,
                  gpu_driver, ram_total_mb, ram_speed_mhz, os_build, fingerprint, first_seen, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            )?;
            let mut rows = sel.query([])?;
            while let Some(r) = rows.next()? {
                ins.execute(params![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<i32>>(2)?,
                    r.get::<_, Option<i32>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<i64>>(8)?,
                    r.get::<_, Option<i32>>(9)?,
                    r.get::<_, Option<String>>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, String>(12)?,
                    r.get::<_, Option<String>>(13)?,
                ])?;
            }
        }

        // 2. Games
        let mut games_merged = 0usize;
        {
            let completed_expr = if bak_has_completed {
                "COALESCE(is_completed, 0), completed_at"
            } else {
                "0, NULL"
            };
            let sel_sql = format!(
                "SELECT id, source, source_id, name, install_dir, install_size, is_installed,
                        is_hidden, is_favorite, is_excluded, {}, cover_url, updated_at, synced_at
                 FROM games",
                completed_expr
            );
            let mut sel = bak_conn.prepare(&sel_sql)?;
            let mut ins = tx.prepare(
                "INSERT OR IGNORE INTO games
                 (id, source, source_id, name, install_dir, install_size, is_installed,
                  is_hidden, is_favorite, is_excluded, is_completed, completed_at, cover_url, updated_at, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            )?;
            let mut rows = sel.query([])?;
            while let Some(r) = rows.next()? {
                games_merged += ins.execute(params![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, i64>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, Option<String>>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, Option<String>>(14)?,
                ])?;
            }
        }

        // 3. Game executables
        {
            let mut sel =
                bak_conn.prepare("SELECT game_id, exe_path, is_primary FROM game_executables")?;
            let mut ins = tx.prepare(
                "INSERT OR IGNORE INTO game_executables (game_id, exe_path, is_primary) VALUES (?1, ?2, ?3)",
            )?;
            let mut rows = sel.query([])?;
            while let Some(r) = rows.next()? {
                let _ = ins.execute(params![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ]);
            }
        }

        // 4. Sessions
        let mut sessions_merged = 0usize;
        {
            let game_ram_max_expr = if bak_has_game_ram_max {
                "game_ram_max"
            } else {
                "NULL"
            };
            let session_power_expr = if bak_has_session_power {
                "cpu_power_avg, gpu_power_avg"
            } else {
                "NULL, NULL"
            };
            let sel_sql = format!(
                "SELECT id, game_id, hardware_profile_id, started_at, ended_at, last_heartbeat,
                        duration_s, active_s, fps_avg, fps_min, fps_max, fps_low1, fps_low01,
                        cpu_avg, cpu_max, gpu_avg, gpu_max, cpu_temp_max, gpu_temp_max,
                        {},
                        ram_max, {}, vram_max, resolution, refresh_hz, synced_at
                 FROM sessions",
                session_power_expr, game_ram_max_expr
            );
            let mut sel = bak_conn.prepare(&sel_sql)?;
            let mut ins = tx.prepare(
                "INSERT OR IGNORE INTO sessions
                 (id, game_id, hardware_profile_id, started_at, ended_at, last_heartbeat,
                  duration_s, active_s, fps_avg, fps_min, fps_max, fps_low1, fps_low01,
                  cpu_avg, cpu_max, gpu_avg, gpu_max, cpu_temp_max, gpu_temp_max,
                  cpu_power_avg, gpu_power_avg,
                  ram_max, game_ram_max, vram_max, resolution, refresh_hz, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27)",
            )?;
            let mut rows = sel.query([])?;
            while let Some(r) = rows.next()? {
                sessions_merged += ins.execute(params![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, Option<f64>>(8)?,
                    r.get::<_, Option<f64>>(9)?,
                    r.get::<_, Option<f64>>(10)?,
                    r.get::<_, Option<f64>>(11)?,
                    r.get::<_, Option<f64>>(12)?,
                    r.get::<_, Option<f64>>(13)?,
                    r.get::<_, Option<f64>>(14)?,
                    r.get::<_, Option<f64>>(15)?,
                    r.get::<_, Option<f64>>(16)?,
                    r.get::<_, Option<f64>>(17)?,
                    r.get::<_, Option<f64>>(18)?,
                    r.get::<_, Option<f64>>(19)?,
                    r.get::<_, Option<f64>>(20)?,
                    r.get::<_, Option<f64>>(21)?,
                    r.get::<_, Option<f64>>(22)?,
                    r.get::<_, Option<f64>>(23)?,
                    r.get::<_, Option<String>>(24)?,
                    r.get::<_, Option<i32>>(25)?,
                    r.get::<_, Option<String>>(26)?,
                ])?;
            }
        }

        // 5. Samples (only for sessions that don't already have samples locally)
        let mut samples_merged = 0usize;
        {
            let existing_sample_sessions: HashSet<String> = {
                let mut stmt = tx.prepare("SELECT DISTINCT session_id FROM samples")?;
                let out = stmt
                    .query_map([], |r| r.get::<_, String>(0))?
                    .filter_map(|r| r.ok())
                    .collect();
                out
            };
            let valid_sessions: HashSet<String> = {
                let mut stmt = tx.prepare("SELECT id FROM sessions")?;
                let out = stmt
                    .query_map([], |r| r.get::<_, String>(0))?
                    .filter_map(|r| r.ok())
                    .collect();
                out
            };

            let sample_game_ram_expr = if bak_has_game_ram_sample {
                "game_ram_used_mb"
            } else {
                "NULL"
            };
            let sample_power_cpu_expr = if bak_has_sample_power {
                "cpu_power_w"
            } else {
                "NULL"
            };
            let sample_power_gpu_expr = if bak_has_sample_power {
                "gpu_power_w"
            } else {
                "NULL"
            };
            let sel_sql = format!(
                "SELECT session_id, ts, fps, frametime_ms, cpu_usage, cpu_temp, cpu_clock_mhz, {},
                        gpu_usage, gpu_temp, gpu_clock_mhz, {},
                        vram_used_mb, ram_used_mb, {}, is_afk
                 FROM samples",
                sample_power_cpu_expr, sample_power_gpu_expr, sample_game_ram_expr
            );
            let mut sel = bak_conn.prepare(&sel_sql)?;
            let mut ins = tx.prepare(
                "INSERT INTO samples
                 (session_id, ts, fps, frametime_ms, cpu_usage, cpu_temp, cpu_clock_mhz, cpu_power_w,
                  gpu_usage, gpu_temp, gpu_clock_mhz, gpu_power_w,
                  vram_used_mb, ram_used_mb, game_ram_used_mb, is_afk)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            )?;
            let mut rows = sel.query([])?;
            while let Some(r) = rows.next()? {
                let sid: String = r.get(0)?;
                if existing_sample_sessions.contains(&sid) || !valid_sessions.contains(&sid) {
                    continue;
                }
                samples_merged += ins.execute(params![
                    sid,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                    r.get::<_, Option<f64>>(4)?,
                    r.get::<_, Option<f64>>(5)?,
                    r.get::<_, Option<f64>>(6)?,
                    r.get::<_, Option<f64>>(7)?,
                    r.get::<_, Option<f64>>(8)?,
                    r.get::<_, Option<f64>>(9)?,
                    r.get::<_, Option<f64>>(10)?,
                    r.get::<_, Option<f64>>(11)?,
                    r.get::<_, Option<f64>>(12)?,
                    r.get::<_, Option<f64>>(13)?,
                    r.get::<_, Option<f64>>(14)?,
                    r.get::<_, i64>(15)?,
                ])?;
            }
        }

        // 6. Benchmarks (optional on v1/v2 legacy backups)
        if bak_has_benchmarks {
            let bench_sys_ram_expr = if bak_has_bench_sys_ram {
                "sys_ram_max_mb"
            } else {
                "NULL"
            };
            let bench_fg_expr = if bak_has_bench_fg {
                "framegen_tech, base_fps_avg, lsfg_resolution"
            } else {
                "NULL, NULL, NULL"
            };
            let bench_v6_expr = if bak_has_bench_v6 {
                "samples_json, video_path"
            } else {
                "NULL, NULL"
            };
            let bench_label_expr = if bak_has_bench_label { "label" } else { "NULL" };
            let sel_sql = format!(
                "SELECT id, game_id, game_name, started_at, duration_s,
                        graphics_api, resolution, cpu_name, gpu_name,
                        fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                        cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                        cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb, {},
                        {}, {}, {}
                 FROM benchmarks",
                bench_sys_ram_expr, bench_fg_expr, bench_v6_expr, bench_label_expr
            );
            let mut sel = bak_conn.prepare(&sel_sql)?;
            let mut ins = tx.prepare(
                "INSERT OR IGNORE INTO benchmarks
                 (id, game_id, game_name, started_at, duration_s,
                  graphics_api, resolution, cpu_name, gpu_name,
                  fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                  cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                  cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb, sys_ram_max_mb,
                  framegen_tech, base_fps_avg, lsfg_resolution,
                  samples_json, video_path, label)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30)",
            )?;
            let mut rows = sel.query([])?;
            while let Some(r) = rows.next()? {
                let _ = ins.execute(params![
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, Option<f64>>(9)?,
                    r.get::<_, Option<f64>>(10)?,
                    r.get::<_, Option<f64>>(11)?,
                    r.get::<_, Option<f64>>(12)?,
                    r.get::<_, Option<f64>>(13)?,
                    r.get::<_, Option<f64>>(14)?,
                    r.get::<_, Option<f64>>(15)?,
                    r.get::<_, Option<f64>>(16)?,
                    r.get::<_, Option<f64>>(17)?,
                    r.get::<_, Option<f64>>(18)?,
                    r.get::<_, Option<f64>>(19)?,
                    r.get::<_, Option<f64>>(20)?,
                    r.get::<_, Option<f64>>(21)?,
                    r.get::<_, Option<f64>>(22)?,
                    r.get::<_, Option<f64>>(23)?,
                    r.get::<_, Option<String>>(24)?,
                    r.get::<_, Option<f64>>(25)?,
                    r.get::<_, Option<String>>(26)?,
                    r.get::<_, Option<String>>(27)?,
                    r.get::<_, Option<String>>(28)?,
                    r.get::<_, Option<String>>(29)?,
                ]);
            }
        }

        tx.commit()?;
        Ok(MergeSummary {
            games_merged,
            sessions_merged,
            samples_merged,
        })
    }
}
