use crate::db::{Database, MergeSummary};
use chrono::Utc;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const MAGIC_HEADER: &[u8; 7] = b"IGTBK1\0";
const CURRENT_BACKUP_VERSION: u8 = 2;
const MAX_DECOMPRESSED_BYTES: u64 = 256 * 1024 * 1024; // 256 MB anti-gzip-bomb limit
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const MAX_AUTO_BACKUPS: usize = 4;
const AUTO_BACKUP_INTERVAL: Duration = Duration::from_secs(7 * 24 * 3600);

/// Export a compressed `.igtbackup` snapshot (contains all local data including 14-day samples).
pub fn export_backup(db: &Database, dest_path: &Path) -> Result<u64, String> {
    let temp_sqlite = std::env::temp_dir().join(format!(
        "igt_snapshot_{}.db",
        uuid::Uuid::new_v4()
    ));

    db.export_sqlite_snapshot(&temp_sqlite)
        .map_err(|e| format!("Failed to create SQLite snapshot: {}", e))?;

    let raw_bytes = fs::read(&temp_sqlite).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&temp_sqlite);

    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let mut out = File::create(dest_path).map_err(|e| e.to_string())?;
    out.write_all(MAGIC_HEADER).map_err(|e| e.to_string())?;
    out.write_all(&[CURRENT_BACKUP_VERSION])
        .map_err(|e| e.to_string())?;

    let mut encoder = GzEncoder::new(out, Compression::default());
    encoder.write_all(&raw_bytes).map_err(|e| e.to_string())?;
    let mut file = encoder.finish().map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())?;

    let size = fs::metadata(dest_path).map(|m| m.len()).unwrap_or(0);
    Ok(size)
}

/// Import a `.igtbackup` file (v1 or v2) and merge its contents into the active SQLite database by UUID.
pub fn import_backup(db: &Database, src_path: &Path) -> Result<MergeSummary, String> {
    let mut file = File::open(src_path).map_err(|e| e.to_string())?;
    let mut header = [0u8; 8];
    file.read_exact(&mut header)
        .map_err(|_| "Invalid backup file (too short)".to_string())?;

    if &header[..7] != MAGIC_HEADER {
        return Err("Invalid backup file format (expected .igtbackup)".to_string());
    }
    let version = header[7];
    if version == 0 || version > CURRENT_BACKUP_VERSION {
        return Err(format!(
            "Backup schema version v{} is not supported (max v{})",
            version, CURRENT_BACKUP_VERSION
        ));
    }

    let decoder = GzDecoder::new(file);
    let mut limited = decoder.take(MAX_DECOMPRESSED_BYTES + 1);
    let mut sqlite_bytes = Vec::new();
    limited
        .read_to_end(&mut sqlite_bytes)
        .map_err(|e| format!("Failed to decompress backup: {}", e))?;

    if (sqlite_bytes.len() as u64) > MAX_DECOMPRESSED_BYTES {
        return Err("Backup file exceeds maximum allowed decompressed size (256 MB)".to_string());
    }
    if sqlite_bytes.len() < SQLITE_MAGIC.len() || &sqlite_bytes[..16] != SQLITE_MAGIC {
        return Err("Backup payload is not a valid SQLite database".to_string());
    }

    let temp_sqlite = std::env::temp_dir().join(format!(
        "igt_restore_{}.db",
        uuid::Uuid::new_v4()
    ));
    fs::write(&temp_sqlite, &sqlite_bytes).map_err(|e| e.to_string())?;

    let result = db
        .merge_from_sqlite_file(&temp_sqlite)
        .map_err(|e| format!("Failed to merge backup: {}", e));
    let _ = fs::remove_file(&temp_sqlite);
    result
}

/// Weekly automatic backup to `<app_data_dir>/backups/`, keeping the 4 newest files.
pub fn run_weekly_auto_backup(db: &Database, app_data_dir: &Path) -> Result<Option<PathBuf>, String> {
    let backups_dir = app_data_dir.join("backups");
    fs::create_dir_all(&backups_dir).map_err(|e| e.to_string())?;

    let mut existing: Vec<(SystemTime, PathBuf)> = fs::read_dir(&backups_dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("igtbackup"))
        .filter_map(|p| {
            let mtime = fs::metadata(&p).ok()?.modified().ok()?;
            Some((mtime, p))
        })
        .collect();

    existing.sort_by_key(|a| std::cmp::Reverse(a.0)); // newest first

    if let Some((newest_time, _)) = existing.first() {
        if let Ok(age) = SystemTime::now().duration_since(*newest_time) {
            if age < AUTO_BACKUP_INTERVAL {
                return Ok(None);
            }
        }
    }

    let filename = format!("igt_auto_{}.igtbackup", Utc::now().format("%Y%m%d_%H%M%S"));
    let dest = backups_dir.join(filename);
    export_backup(db, &dest)?;

    // Prune older auto-backups beyond MAX_AUTO_BACKUPS
    if existing.len() >= MAX_AUTO_BACKUPS {
        for (_, old_path) in existing.into_iter().skip(MAX_AUTO_BACKUPS - 1) {
            let _ = fs::remove_file(old_path);
        }
    }

    Ok(Some(dest))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{SampleInput, SessionStats};
    use crate::scanner::ScannedGame;

    #[test]
    fn roundtrip_v2_backup_preserves_game_ram_and_rejects_bad_files() {
        let base = std::env::temp_dir().join(format!("igt_bak_test_{}", uuid::Uuid::new_v4()));
        let dir_a = base.join("a");
        let dir_b = base.join("b");
        let backup_file = base.join("test.igtbackup");

        let db_a = Database::open(&dir_a).unwrap();
        let game_id = db_a
            .upsert_single_game(&ScannedGame {
                source: "steam".into(),
                source_id: "9999".into(),
                name: "Backup Test Game".into(),
                install_dir: r"C:\Games\Test".into(),
                install_size: 1024,
                executables: vec![r"C:\Games\Test\test.exe".into()],
                cover_url: None,
            })
            .unwrap();
        let sid = db_a.start_session(&game_id, None, Some("1920x1080"), Some(60)).unwrap();
        db_a.insert_samples_batch(&[SampleInput {
            session_id: sid.clone(),
            ts: Utc::now().to_rfc3339(),
            fps: Some(120.0),
            frametime_ms: Some(8.3),
            cpu_usage: Some(30.0),
            cpu_temp: Some(55.0),
            cpu_clock_mhz: Some(3600.0),
            cpu_power_w: Some(42.0),
            gpu_usage: Some(70.0),
            gpu_temp: Some(62.0),
            gpu_clock_mhz: Some(1800.0),
            gpu_power_w: Some(138.0),
            vram_used_mb: Some(2048.0),
            ram_used_mb: Some(10240.0),
            game_ram_used_mb: Some(1536.0),
            is_afk: false,
        }])
        .unwrap();
        db_a.finish_session(
            &sid,
            120,
            120,
            Some(&SessionStats {
                fps_avg: Some(120.0),
                fps_min: Some(100.0),
                fps_max: Some(140.0),
                fps_low1: Some(95.0),
                fps_low01: Some(85.0),
                cpu_avg: Some(30.0),
                cpu_max: Some(40.0),
                gpu_avg: Some(70.0),
                gpu_max: Some(80.0),
                cpu_temp_max: Some(55.0),
                gpu_temp_max: Some(62.0),
                cpu_power_avg: Some(42.0),
                gpu_power_avg: Some(138.0),
                ram_max: Some(10240.0),
                game_ram_max: Some(1536.0),
                vram_max: Some(2048.0),
            }),
        )
        .unwrap();

        db_a.set_game_completed(&game_id, true).unwrap();
        db_a.insert_benchmark(&crate::db::BenchmarkRecord {
            id: uuid::Uuid::new_v4().to_string(),
            game_id: game_id.clone(),
            game_name: "Backup Test Game".into(),
            started_at: Utc::now().to_rfc3339(),
            duration_s: 60,
            graphics_api: Some("D3D12".into()),
            resolution: Some("1920x1080".into()),
            cpu_name: Some("i5-12400".into()),
            gpu_name: Some("RTX 4060".into()),
            fps_avg: Some(88.4),
            fps_min: Some(61.0),
            fps_max: Some(112.0),
            fps_low1: Some(72.1),
            fps_low01: Some(58.3),
            frametime_avg_ms: Some(11.3),
            cpu_temp_avg: Some(62.0),
            cpu_temp_max: Some(68.0),
            gpu_temp_avg: Some(69.0),
            gpu_temp_max: Some(72.0),
            cpu_power_avg: Some(45.0),
            gpu_power_avg: Some(142.0),
            vram_max_mb: Some(4371.0),
            game_ram_max_mb: Some(3200.0),
            sys_ram_max_mb: Some(15800.0),
            framegen_tech: Some("DLSS".into()),
            base_fps_avg: Some(44.2),
            lsfg_resolution: None,
            samples_json: Some("[{\"t\":1,\"fps\":88.4}]".into()),
            video_path: None,
            label: Some("High · DLSS Q".into()),
        })
        .unwrap();

        export_backup(&db_a, &backup_file).unwrap();

        let db_b = Database::open(&dir_b).unwrap();
        let summary = import_backup(&db_b, &backup_file).unwrap();
        assert_eq!(summary.games_merged, 1);
        assert_eq!(summary.sessions_merged, 1);
        assert_eq!(summary.samples_merged, 1);

        let restored_sessions = db_b.list_game_sessions(&game_id, 10).unwrap();
        assert_eq!(restored_sessions[0].game_ram_max, Some(1536.0));
        let restored_samples = db_b.get_session_samples(&sid).unwrap();
        assert_eq!(restored_samples[0].game_ram_used_mb, Some(1536.0));
        let restored_games = db_b.list_games(true).unwrap();
        assert!(restored_games[0].is_completed);
        let restored_benches = db_b.list_benchmarks(10).unwrap();
        assert_eq!(restored_benches.len(), 1);
        assert_eq!(restored_benches[0].fps_avg, Some(88.4));
        assert_eq!(restored_benches[0].gpu_power_avg, Some(142.0));

        // Corrupt non-SQLite payload should be rejected
        let bad_file = base.join("bad.igtbackup");
        {
            let mut f = File::create(&bad_file).unwrap();
            f.write_all(MAGIC_HEADER).unwrap();
            f.write_all(&[2u8]).unwrap();
            let mut enc = GzEncoder::new(f, Compression::default());
            enc.write_all(b"not a sqlite file at all").unwrap();
            enc.finish().unwrap();
        }
        assert!(import_backup(&db_b, &bad_file).is_err());

        // Malicious SQLite backup spoofing `games` as a VIEW instead of a real TABLE must be rejected
        let spoof_db_path = base.join("spoof.db");
        {
            let spoof_conn = rusqlite::Connection::open(&spoof_db_path).unwrap();
            spoof_conn
                .execute_batch(
                    "CREATE TABLE hardware_profiles(id TEXT);
                     CREATE VIEW games AS SELECT 'x' AS id;
                     CREATE TABLE game_executables(game_id TEXT);
                     CREATE TABLE sessions(id TEXT);
                     CREATE TABLE samples(session_id TEXT);",
                )
                .unwrap();
        }
        let spoof_bak = base.join("spoof.igtbackup");
        {
            let raw = fs::read(&spoof_db_path).unwrap();
            let mut f = File::create(&spoof_bak).unwrap();
            f.write_all(MAGIC_HEADER).unwrap();
            f.write_all(&[2u8]).unwrap();
            let mut enc = GzEncoder::new(f, Compression::default());
            enc.write_all(&raw).unwrap();
            enc.finish().unwrap();
        }
        assert!(import_backup(&db_b, &spoof_bak).is_err());

        let _ = fs::remove_dir_all(&base);
    }
}
