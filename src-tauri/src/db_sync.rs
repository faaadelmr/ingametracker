use crate::db::{
    BenchmarkRecord, Database, DbError, HardwareProfileRecord, OutboundGame, OutboundGameIdentity,
    OutboundProfileIdentity, OutboundSession, OutboundSyncPayload, RemoteSyncPayload,
    SyncStateRecord,
};
use chrono::DateTime;
use rusqlite::{params, OptionalExtension};
use std::collections::{HashMap, HashSet};

/// Safe byte cap per outbound sync HTTP payload (well below the 256 KB Edge Function limit).
pub const SYNC_PAYLOAD_MAX_BYTES: usize = 175 * 1024;
const SYNC_MAX_ROWS_PER_TABLE: usize = 150;

/// Compares two RFC3339 timestamps by actual UTC instant (handles timezone offsets accurately),
/// falling back to lexicographic order only if either timestamp fails to parse.
pub(crate) fn is_remote_timestamp_newer(remote_iso: &str, local_iso: &str) -> bool {
    match (
        DateTime::parse_from_rfc3339(remote_iso),
        DateTime::parse_from_rfc3339(local_iso),
    ) {
        (Ok(r), Ok(l)) => r.timestamp_nanos_opt() > l.timestamp_nanos_opt(),
        _ => remote_iso > local_iso,
    }
}

fn store_identity_key(source: &str, source_id: Option<&str>) -> Option<(String, String)> {
    if source.eq_ignore_ascii_case("manual") {
        return None;
    }
    let sid = source_id?.trim();
    if sid.is_empty() {
        return None;
    }
    Some((source.to_ascii_lowercase(), sid.to_string()))
}

impl Database {
    pub fn get_sync_state(&self) -> Result<SyncStateRecord, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.query_row(
            "SELECT account_id, device_id, device_name, sync_code_display, last_sync_at FROM sync_state WHERE id = 1",
            [],
            |row| {
                Ok(SyncStateRecord {
                    account_id: row.get(0)?,
                    device_id: row.get(1)?,
                    device_name: row.get(2)?,
                    sync_code_display: row.get(3)?,
                    last_sync_at: row.get(4)?,
                })
            },
        )
        .map_err(DbError::from)
    }

    pub fn save_sync_account(
        &self,
        account_id: &str,
        sync_code_display: Option<&str>,
    ) -> Result<(), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE sync_state SET account_id = ?1, sync_code_display = ?2 WHERE id = 1",
            params![account_id, sync_code_display],
        )?;
        Ok(())
    }

    pub fn clear_sync_account(&self) -> Result<(), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE sync_state SET account_id = NULL, sync_code_display = NULL, last_sync_at = NULL WHERE id = 1",
            [],
        )?;
        conn.execute("UPDATE hardware_profiles SET synced_at = NULL", [])?;
        conn.execute("UPDATE games SET synced_at = NULL", [])?;
        conn.execute("UPDATE sessions SET synced_at = NULL", [])?;
        conn.execute("UPDATE benchmarks SET synced_at = NULL", [])?;
        Ok(())
    }

    pub fn count_unsynced(&self) -> Result<i64, DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let p: i64 = conn.query_row(
            "SELECT COUNT(*) FROM hardware_profiles WHERE synced_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let g: i64 = conn.query_row("SELECT COUNT(*) FROM games WHERE synced_at IS NULL", [], |r| {
            r.get(0)
        })?;
        let s: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sessions WHERE ended_at IS NOT NULL AND synced_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let b: i64 = conn.query_row(
            "SELECT COUNT(*) FROM benchmarks WHERE synced_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        Ok(p + g + s + b)
    }

    /// Builds one byte-budgeted outbound sync batch guaranteeing:
    /// 1. Parent rows (`hardware_profiles` & `games`) are always uploaded before child rows
    ///    (`sessions` & `benchmarks`) so foreign-key ownership checks on the server never drop children.
    /// 2. Serialized JSON size stays safely below `max_bytes` (preventing permanent HTTP 413 deadlocks).
    ///
    /// Returns `(payload, has_more_unsynced_after_this_batch)`.
    pub fn get_unsynced_payload_chunked(
        &self,
        max_bytes: usize,
        download: bool,
    ) -> Result<(OutboundSyncPayload, bool), DbError> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let limit = (SYNC_MAX_ROWS_PER_TABLE + 1) as i64;

        let mut p_stmt = conn.prepare(
            "SELECT id, cpu_name, cpu_cores, cpu_threads, gpu_name, gpu_vendor, gpu_vram_mb, gpu_driver, ram_total_mb, ram_speed_mhz, os_build, fingerprint, first_seen
             FROM hardware_profiles WHERE synced_at IS NULL LIMIT ?1",
        )?;
        let mut profiles_all = p_stmt
            .query_map(params![limit], |row| {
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

        let mut g_stmt = conn.prepare(
            "SELECT id, source, source_id, name, install_size, is_favorite, is_hidden,
                    COALESCE(is_completed, 0), completed_at, cover_url, updated_at
             FROM games WHERE synced_at IS NULL LIMIT ?1",
        )?;
        let mut games_all = g_stmt
            .query_map(params![limit], |row| {
                Ok(OutboundGame {
                    id: row.get(0)?,
                    source: row.get(1)?,
                    source_id: row.get(2)?,
                    name: row.get(3)?,
                    install_size: row.get::<_, Option<i64>>(4)?.unwrap_or(0),
                    is_favorite: row.get::<_, i64>(5)? != 0,
                    is_hidden: row.get::<_, i64>(6)? != 0,
                    is_completed: row.get::<_, i64>(7)? != 0,
                    completed_at: row.get(8)?,
                    cover_url: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let more_profiles_in_db = profiles_all.len() > SYNC_MAX_ROWS_PER_TABLE;
        if more_profiles_in_db {
            profiles_all.truncate(SYNC_MAX_ROWS_PER_TABLE);
        }
        let more_games_in_db = games_all.len() > SYNC_MAX_ROWS_PER_TABLE;
        if more_games_in_db {
            games_all.truncate(SYNC_MAX_ROWS_PER_TABLE);
        }

        // Count pending children to know whether another batch will be required after parents
        let pending_children: i64 = conn.query_row(
            "SELECT
                (SELECT COUNT(*) FROM sessions WHERE ended_at IS NOT NULL AND synced_at IS NULL) +
                (SELECT COUNT(*) FROM benchmarks WHERE synced_at IS NULL)",
            [],
            |r| r.get(0),
        )?;

        let mut payload = OutboundSyncPayload {
            hardware_profiles: Vec::new(),
            games: Vec::new(),
            sessions: Vec::new(),
            benchmarks: Vec::new(),
            game_identities: Vec::new(),
            profile_identities: Vec::new(),
            download,
        };
        let mut cur_bytes: usize = 96; // outer JSON keys overhead
        let mut truncated_parents = more_profiles_in_db || more_games_in_db;

        for p in profiles_all {
            let item_bytes = serde_json::to_vec(&p).map(|v| v.len() + 2).unwrap_or(512);
            if !payload.hardware_profiles.is_empty() && cur_bytes + item_bytes > max_bytes {
                truncated_parents = true;
                break;
            }
            cur_bytes += item_bytes;
            payload.hardware_profiles.push(p);
        }

        for g in games_all {
            let item_bytes = serde_json::to_vec(&g).map(|v| v.len() + 2).unwrap_or(512);
            if (!payload.games.is_empty() || !payload.hardware_profiles.is_empty())
                && cur_bytes + item_bytes > max_bytes
            {
                truncated_parents = true;
                break;
            }
            cur_bytes += item_bytes;
            payload.games.push(g);
        }

        // Only attach child sessions/benchmarks once ALL parent profiles & games are included in this batch
        // (or already synced), ensuring 100% FK ownership integrity across multi-batch uploads.
        if truncated_parents {
            return Ok((payload, true));
        }

        if pending_children == 0 {
            return Ok((payload, false));
        }

        let mut s_stmt = conn.prepare(
            "SELECT id, game_id, hardware_profile_id, started_at, ended_at, duration_s, active_s,
                    fps_avg, fps_min, fps_max, fps_low1, fps_low01,
                    cpu_avg, cpu_max, gpu_avg, gpu_max,
                    cpu_temp_max, gpu_temp_max, cpu_power_avg, gpu_power_avg,
                    ram_max, game_ram_max, vram_max, resolution, refresh_hz
             FROM sessions WHERE ended_at IS NOT NULL AND synced_at IS NULL LIMIT ?1",
        )?;
        let mut sessions_all = s_stmt
            .query_map(params![limit], |row| {
                Ok(OutboundSession {
                    id: row.get(0)?,
                    game_id: row.get(1)?,
                    hardware_profile_id: row.get(2)?,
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

        let mut b_stmt = conn.prepare(
            "SELECT id, game_id, game_name, started_at, duration_s,
                    graphics_api, resolution, cpu_name, gpu_name,
                    fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                    cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                    cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb,
                    sys_ram_max_mb, framegen_tech, base_fps_avg, lsfg_resolution,
                    samples_json, label
             FROM benchmarks WHERE synced_at IS NULL LIMIT ?1",
        )?;
        const MAX_SYNC_SAMPLES_JSON_BYTES: usize = 96_000;
        let fit_samples_for_sync = |raw: Option<String>| -> Option<String> {
            let s = raw.filter(|v| !v.is_empty())?;
            if s.len() <= MAX_SYNC_SAMPLES_JSON_BYTES {
                return Some(s);
            }
            // For very long runs on high-thread CPUs, strip per-thread arrays on cloud copy
            // so the core timeline still syncs while local SQLite & .igtbench keep full threads.
            if let Ok(mut arr) = serde_json::from_str::<Vec<serde_json::Value>>(&s) {
                for item in &mut arr {
                    if let Some(obj) = item.as_object_mut() {
                        obj.remove("cpuPerCoreUsage");
                        obj.remove("cpuCoreTopology");
                    }
                }
                if let Ok(compact) = serde_json::to_string(&arr) {
                    if compact.len() <= MAX_SYNC_SAMPLES_JSON_BYTES {
                        return Some(compact);
                    }
                }
            }
            None
        };
        let mut benchmarks_all = b_stmt
            .query_map(params![limit], |row| {
                let raw_samples: Option<String> = row.get(27)?;
                let samples_json = fit_samples_for_sync(raw_samples);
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
                    samples_json,
                    video_path: None,
                    label: row.get(28)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut has_more_children =
            sessions_all.len() > SYNC_MAX_ROWS_PER_TABLE || benchmarks_all.len() > SYNC_MAX_ROWS_PER_TABLE;
        if sessions_all.len() > SYNC_MAX_ROWS_PER_TABLE {
            sessions_all.truncate(SYNC_MAX_ROWS_PER_TABLE);
        }
        if benchmarks_all.len() > SYNC_MAX_ROWS_PER_TABLE {
            benchmarks_all.truncate(SYNC_MAX_ROWS_PER_TABLE);
        }

        for s in sessions_all {
            let item_bytes = serde_json::to_vec(&s).map(|v| v.len() + 2).unwrap_or(512);
            let has_any = !payload.hardware_profiles.is_empty()
                || !payload.games.is_empty()
                || !payload.sessions.is_empty();
            if has_any && cur_bytes + item_bytes > max_bytes {
                has_more_children = true;
                break;
            }
            cur_bytes += item_bytes;
            payload.sessions.push(s);
        }

        for b in benchmarks_all {
            let item_bytes = serde_json::to_vec(&b).map(|v| v.len() + 2).unwrap_or(512);
            let has_any = !payload.hardware_profiles.is_empty()
                || !payload.games.is_empty()
                || !payload.sessions.is_empty()
                || !payload.benchmarks.is_empty();
            if has_any && cur_bytes + item_bytes > max_bytes {
                has_more_children = true;
                break;
            }
            cur_bytes += item_bytes;
            payload.benchmarks.push(b);
        }

        // Attach lightweight canonical identities for any already-synced parent games or hardware
        // profiles referenced by child rows in this batch so multi-PC / multi-batch sync never
        // drops sessions or benchmarks when local UUIDs differ from server canonical UUIDs.
        let games_in_batch: HashSet<&str> = payload.games.iter().map(|g| g.id.as_str()).collect();
        let mut needed_game_ids: HashSet<String> = HashSet::new();
        for s in &payload.sessions {
            if !games_in_batch.contains(s.game_id.as_str()) {
                needed_game_ids.insert(s.game_id.clone());
            }
        }
        for b in &payload.benchmarks {
            if !games_in_batch.contains(b.game_id.as_str()) {
                needed_game_ids.insert(b.game_id.clone());
            }
        }
        if !needed_game_ids.is_empty() {
            let mut id_stmt = conn.prepare(
                "SELECT id, source, source_id FROM games WHERE id = ?1",
            )?;
            for gid in needed_game_ids {
                if let Some((id, source, source_id)) = id_stmt
                    .query_row(params![gid], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                        ))
                    })
                    .optional()?
                {
                    if let Some((_, sid)) = store_identity_key(&source, source_id.as_deref()) {
                        payload.game_identities.push(OutboundGameIdentity {
                            id,
                            source,
                            source_id: sid,
                        });
                    }
                }
            }
        }

        let profiles_in_batch: HashSet<&str> = payload
            .hardware_profiles
            .iter()
            .map(|p| p.id.as_str())
            .collect();
        let mut needed_profile_ids: HashSet<String> = HashSet::new();
        for s in &payload.sessions {
            if let Some(ref pid) = s.hardware_profile_id {
                if !profiles_in_batch.contains(pid.as_str()) {
                    needed_profile_ids.insert(pid.clone());
                }
            }
        }
        if !needed_profile_ids.is_empty() {
            let mut pid_stmt =
                conn.prepare("SELECT id, fingerprint FROM hardware_profiles WHERE id = ?1")?;
            for pid in needed_profile_ids {
                if let Some((id, fingerprint)) = pid_stmt
                    .query_row(params![pid], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })
                    .optional()?
                {
                    payload
                        .profile_identities
                        .push(OutboundProfileIdentity { id, fingerprint });
                }
            }
        }

        Ok((payload, has_more_children))
    }

    pub fn mark_synced(
        &self,
        profile_ids: &[String],
        game_ids: &[String],
        session_ids: &[String],
        benchmark_ids: &[String],
        synced_at: &str,
    ) -> Result<(), DbError> {
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;
        for id in profile_ids {
            tx.execute(
                "UPDATE hardware_profiles SET synced_at = ?1 WHERE id = ?2",
                params![synced_at, id],
            )?;
        }
        for id in game_ids {
            tx.execute(
                "UPDATE games SET synced_at = ?1 WHERE id = ?2",
                params![synced_at, id],
            )?;
        }
        for id in session_ids {
            tx.execute(
                "UPDATE sessions SET synced_at = ?1 WHERE id = ?2",
                params![synced_at, id],
            )?;
        }
        for id in benchmark_ids {
            tx.execute(
                "UPDATE benchmarks SET synced_at = ?1 WHERE id = ?2",
                params![synced_at, id],
            )?;
        }
        tx.execute(
            "UPDATE sync_state SET last_sync_at = ?1 WHERE id = 1",
            params![synced_at],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Merges remote Cloud Sync data cleanly into SQLite:
    /// - Deduplicates hardware profiles by `fingerprint` and remaps session references.
    /// - Deduplicates non-manual store games by `(source, source_id)` when two PCs scanned the
    ///   same Steam/Epic/Ubisoft/Xbox game under different UUIDs, remapping remote sessions &
    ///   benchmarks onto the canonical local game ID so playtime never splits across duplicate entries.
    /// - Uses parsed RFC3339 instant comparison for Last-Write-Wins flag updates.
    pub fn merge_remote_sync_data(
        &self,
        remote: &RemoteSyncPayload,
    ) -> Result<(usize, usize), DbError> {
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;

        // 1. Hardware profiles (dedup by fingerprint + build remote_id -> local_id map)
        let mut profile_id_map: HashMap<String, String> = HashMap::new();
        for p in &remote.hardware_profiles {
            let existing_by_fp: Option<String> = tx
                .query_row(
                    "SELECT id FROM hardware_profiles WHERE fingerprint = ?1 LIMIT 1",
                    params![p.fingerprint],
                    |r| r.get(0),
                )
                .optional()?;

            if let Some(local_pid) = existing_by_fp {
                profile_id_map.insert(p.id.clone(), local_pid);
            } else {
                let _ = tx.execute(
                    "INSERT OR IGNORE INTO hardware_profiles
                     (id, cpu_name, cpu_cores, cpu_threads, gpu_name, gpu_vendor, gpu_vram_mb, gpu_driver, ram_total_mb, ram_speed_mhz, os_build, fingerprint, first_seen, synced_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                    params![
                        p.id,
                        p.cpu_name,
                        p.cpu_cores,
                        p.cpu_threads,
                        p.gpu_name,
                        p.gpu_vendor,
                        p.gpu_vram_mb,
                        p.gpu_driver,
                        p.ram_total_mb,
                        p.ram_speed_mhz,
                        p.os_build,
                        p.fingerprint,
                        p.first_seen,
                        remote.server_time
                    ],
                );
                profile_id_map.insert(p.id.clone(), p.id.clone());
            }
        }

        // 2. Games (dedup by id OR canonical store identity (source, source_id))
        let mut game_id_map: HashMap<String, String> = HashMap::new();
        let mut merged_games = 0usize;

        for g in &remote.games {
            let existing_by_id: Option<(String, String)> = tx
                .query_row(
                    "SELECT id, updated_at FROM games WHERE id = ?1",
                    params![g.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;

            let existing = if existing_by_id.is_some() {
                existing_by_id
            } else if let Some((src_lower, ref sid)) =
                store_identity_key(&g.source, g.source_id.as_deref())
            {
                tx.query_row(
                    "SELECT id, updated_at FROM games WHERE LOWER(source) = ?1 AND source_id = ?2 LIMIT 1",
                    params![src_lower, sid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
            } else {
                None
            };

            match existing {
                None => {
                    tx.execute(
                        "INSERT INTO games (id, source, source_id, name, install_size, is_installed, is_favorite, is_hidden, is_completed, completed_at, cover_url, updated_at, synced_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                        params![
                            g.id,
                            g.source,
                            g.source_id,
                            g.name,
                            g.install_size.unwrap_or(0),
                            if g.is_favorite.unwrap_or(false) { 1 } else { 0 },
                            if g.is_hidden.unwrap_or(false) { 1 } else { 0 },
                            if g.is_completed.unwrap_or(false) { 1 } else { 0 },
                            g.completed_at,
                            g.cover_url,
                            g.updated_at,
                            remote.server_time
                        ],
                    )?;
                    game_id_map.insert(g.id.clone(), g.id.clone());
                    merged_games += 1;
                }
                Some((local_id, local_updated)) if local_id != g.id => {
                    // Two PCs scanned the same store game under different UUIDs.
                    // Converge local storage onto the canonical server UUID `g.id` while preserving
                    // this PC's install_dir, is_installed, is_excluded, executables, sessions & benchmarks.
                    struct LocalGameMergeRow {
                        install_dir: Option<String>,
                        install_size: Option<i64>,
                        is_installed: i64,
                        is_hidden: i64,
                        is_favorite: i64,
                        is_excluded: i64,
                        is_completed: i64,
                        completed_at: Option<String>,
                        cover_url: Option<String>,
                    }
                    let local_row = tx.query_row(
                        "SELECT install_dir, install_size, is_installed, is_hidden, is_favorite,
                                is_excluded, COALESCE(is_completed, 0), completed_at, cover_url
                         FROM games WHERE id = ?1",
                        params![local_id],
                        |r| {
                            Ok(LocalGameMergeRow {
                                install_dir: r.get(0)?,
                                install_size: r.get(1)?,
                                is_installed: r.get(2)?,
                                is_hidden: r.get(3)?,
                                is_favorite: r.get(4)?,
                                is_excluded: r.get(5)?,
                                is_completed: r.get(6)?,
                                completed_at: r.get(7)?,
                                cover_url: r.get(8)?,
                            })
                        },
                    )?;

                    let remote_newer = is_remote_timestamp_newer(&g.updated_at, &local_updated);
                    let final_favorite = if remote_newer {
                        if g.is_favorite.unwrap_or(false) { 1 } else { 0 }
                    } else {
                        local_row.is_favorite
                    };
                    let final_hidden = if remote_newer {
                        if g.is_hidden.unwrap_or(false) { 1 } else { 0 }
                    } else {
                        local_row.is_hidden
                    };
                    let final_completed = if remote_newer {
                        if g.is_completed.unwrap_or(false) { 1 } else { 0 }
                    } else {
                        local_row.is_completed
                    };
                    let final_completed_at = if remote_newer {
                        g.completed_at.clone()
                    } else {
                        local_row.completed_at
                    };
                    let final_cover = if remote_newer {
                        g.cover_url.clone().or(local_row.cover_url)
                    } else {
                        local_row.cover_url.or_else(|| g.cover_url.clone())
                    };
                    let final_updated = if remote_newer {
                        g.updated_at.clone()
                    } else {
                        local_updated
                    };
                    let final_install_size = local_row
                        .install_size
                        .filter(|&sz| sz > 0)
                        .or(g.install_size)
                        .unwrap_or(0);

                    tx.execute(
                        "INSERT INTO games
                         (id, source, source_id, name, install_dir, install_size, is_installed,
                          is_hidden, is_favorite, is_excluded, is_completed, completed_at, cover_url, updated_at, synced_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                        params![
                            g.id,
                            g.source,
                            g.source_id,
                            g.name,
                            local_row.install_dir,
                            final_install_size,
                            local_row.is_installed,
                            final_hidden,
                            final_favorite,
                            local_row.is_excluded,
                            final_completed,
                            final_completed_at,
                            final_cover,
                            final_updated,
                            remote.server_time,
                        ],
                    )?;
                    tx.execute(
                        "UPDATE game_executables SET game_id = ?1 WHERE game_id = ?2",
                        params![g.id, local_id],
                    )?;
                    tx.execute(
                        "UPDATE sessions SET game_id = ?1 WHERE game_id = ?2",
                        params![g.id, local_id],
                    )?;
                    tx.execute(
                        "UPDATE benchmarks SET game_id = ?1 WHERE game_id = ?2",
                        params![g.id, local_id],
                    )?;
                    tx.execute("DELETE FROM games WHERE id = ?1", params![local_id])?;

                    game_id_map.insert(g.id.clone(), g.id.clone());
                    merged_games += 1;
                }
                Some((local_id, local_updated)) => {
                    game_id_map.insert(g.id.clone(), local_id.clone());
                    if is_remote_timestamp_newer(&g.updated_at, &local_updated) {
                        tx.execute(
                            "UPDATE games SET is_favorite = ?1, is_hidden = ?2, is_completed = ?3, completed_at = ?4, cover_url = COALESCE(?5, cover_url), updated_at = ?6, synced_at = ?7 WHERE id = ?8",
                            params![
                                if g.is_favorite.unwrap_or(false) { 1 } else { 0 },
                                if g.is_hidden.unwrap_or(false) { 1 } else { 0 },
                                if g.is_completed.unwrap_or(false) { 1 } else { 0 },
                                g.completed_at,
                                g.cover_url,
                                g.updated_at,
                                remote.server_time,
                                local_id
                            ],
                        )?;
                        merged_games += 1;
                    }
                }
            }
        }

        // 3. Sessions (remap game_id & hardware_profile_id onto canonical local rows)
        let mut merged_sessions = 0usize;
        for s in &remote.sessions {
            let local_game_id = game_id_map
                .get(&s.game_id)
                .map(|v| v.as_str())
                .unwrap_or(&s.game_id);
            let local_profile_id = s.hardware_profile_id.as_deref().map(|pid| {
                profile_id_map
                    .get(pid)
                    .map(|v| v.as_str())
                    .unwrap_or(pid)
            });

            let inserted = tx.execute(
                "INSERT OR IGNORE INTO sessions
                 (id, game_id, hardware_profile_id, started_at, ended_at, last_heartbeat, duration_s, active_s,
                  fps_avg, fps_min, fps_max, fps_low1, fps_low01,
                  cpu_avg, cpu_max, gpu_avg, gpu_max,
                  cpu_temp_max, gpu_temp_max, cpu_power_avg, gpu_power_avg,
                  ram_max, game_ram_max, vram_max, resolution, refresh_hz, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)",
                params![
                    s.id,
                    local_game_id,
                    local_profile_id,
                    s.started_at,
                    s.ended_at,
                    s.duration_s,
                    s.active_s,
                    s.fps_avg,
                    s.fps_min,
                    s.fps_max,
                    s.fps_low1,
                    s.fps_low01,
                    s.cpu_avg,
                    s.cpu_max,
                    s.gpu_avg,
                    s.gpu_max,
                    s.cpu_temp_max,
                    s.gpu_temp_max,
                    s.cpu_power_avg,
                    s.gpu_power_avg,
                    s.ram_max,
                    s.game_ram_max,
                    s.vram_max,
                    s.resolution,
                    s.refresh_hz,
                    remote.server_time
                ],
            )?;
            if inserted > 0 {
                merged_sessions += 1;
            }
        }

        // 4. Benchmarks (remap game_id onto canonical local rows)
        for b in &remote.benchmarks {
            let local_game_id = game_id_map
                .get(&b.game_id)
                .map(|v| v.as_str())
                .unwrap_or(&b.game_id);

            let _ = tx.execute(
                "INSERT INTO benchmarks
                 (id, game_id, game_name, started_at, duration_s,
                  graphics_api, resolution, cpu_name, gpu_name,
                  fps_avg, fps_min, fps_max, fps_low1, fps_low01, frametime_avg_ms,
                  cpu_temp_avg, cpu_temp_max, gpu_temp_avg, gpu_temp_max,
                  cpu_power_avg, gpu_power_avg, vram_max_mb, game_ram_max_mb,
                  sys_ram_max_mb, framegen_tech, base_fps_avg, lsfg_resolution,
                  samples_json, label, synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30)
                 ON CONFLICT(id) DO UPDATE SET
                  samples_json = COALESCE(benchmarks.samples_json, excluded.samples_json),
                  label = COALESCE(excluded.label, benchmarks.label),
                  synced_at = excluded.synced_at",
                params![
                    b.id,
                    local_game_id,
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
                    b.label,
                    remote.server_time
                ],
            );
        }

        tx.commit()?;
        Ok((merged_games, merged_sessions))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{RemoteBenchmark, RemoteGame, RemoteProfile, RemoteSession};
    use crate::scanner::ScannedGame;

    fn temp_db(tag: &str) -> (Database, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "igt-db-sync-test-{}-{}",
            tag,
            uuid::Uuid::new_v4()
        ));
        let db = Database::open(&dir).expect("open temp db");
        (db, dir)
    }

    #[test]
    fn compares_rfc3339_timestamps_across_timezones_accurately() {
        // 12:00+07:00 == 05:00Z, which is EARLIER than 06:00Z even though "12" > "06" lexicographically
        assert!(is_remote_timestamp_newer(
            "2026-11-28T06:00:00Z",
            "2026-11-28T12:00:00+07:00"
        ));
        assert!(!is_remote_timestamp_newer(
            "2026-11-28T12:00:00+07:00",
            "2026-11-28T06:00:00Z"
        ));
    }

    #[test]
    fn deduplicates_store_games_by_source_and_remaps_sessions_and_benchmarks() {
        let (db, dir) = temp_db("dedup");

        // PC B scans Cyberpunk 2077 locally first (gets local UUID_B)
        db.upsert_scanned_games(&[ScannedGame {
            source: "steam".into(),
            source_id: "1091500".into(),
            name: "Cyberpunk 2077".into(),
            install_dir: r"D:\Steam\Cyberpunk".into(),
            install_size: 70_000_000_000,
            cover_url: None,
            executables: vec![r"D:\Steam\Cyberpunk\Cyberpunk2077.exe".into()],
        }])
        .unwrap();

        let local_games = db.list_games(true).unwrap();
        assert_eq!(local_games.len(), 1);
        let local_game_id = local_games[0].id.clone();

        // Add a local session on PC B before first sync to verify rekeying preserves local sessions too
        let local_sess_id = db
            .start_session(&local_game_id, None, Some("1920x1080"), Some(144))
            .unwrap();
        db.finish_session(&local_sess_id, 600, 600, None).unwrap();

        // PC A previously synced the same Steam game under UUID_A with a completed badge, session & benchmark
        let remote_game_id = uuid::Uuid::new_v4().to_string();
        let remote_prof_id = uuid::Uuid::new_v4().to_string();
        let remote_sess_id = uuid::Uuid::new_v4().to_string();
        let remote_bench_id = uuid::Uuid::new_v4().to_string();

        let remote = RemoteSyncPayload {
            server_time: "2026-11-28T10:00:00Z".into(),
            hardware_profiles: vec![RemoteProfile {
                id: remote_prof_id.clone(),
                cpu_name: "Ryzen 7".into(),
                cpu_cores: Some(8),
                cpu_threads: Some(16),
                gpu_name: "RTX 4070".into(),
                gpu_vendor: Some("NVIDIA".into()),
                gpu_vram_mb: Some(12288),
                gpu_driver: Some("566.36".into()),
                ram_total_mb: Some(32768),
                ram_speed_mhz: Some(6000),
                os_build: Some("Win11".into()),
                fingerprint: "fp-pc-a".into(),
                first_seen: "2026-11-01T00:00:00Z".into(),
            }],
            games: vec![RemoteGame {
                id: remote_game_id.clone(),
                source: "steam".into(),
                source_id: Some("1091500".into()),
                name: "Cyberpunk 2077".into(),
                install_size: Some(70_000_000_000),
                is_favorite: Some(true),
                is_hidden: Some(false),
                is_completed: Some(true),
                completed_at: Some("2026-11-27T12:00:00Z".into()),
                cover_url: Some("https://cdn.akamai.steamstatic.com/1091500.jpg".into()),
                updated_at: "2099-01-01T00:00:00Z".into(),
            }],
            sessions: vec![RemoteSession {
                id: remote_sess_id,
                game_id: remote_game_id.clone(),
                hardware_profile_id: Some(remote_prof_id),
                started_at: "2026-11-26T10:00:00Z".into(),
                ended_at: "2026-11-26T11:30:00Z".into(),
                duration_s: 5400,
                active_s: 5100,
                fps_avg: Some(92.4),
                fps_min: Some(60.0),
                fps_max: Some(120.0),
                fps_low1: Some(72.0),
                fps_low01: Some(58.0),
                cpu_avg: Some(45.0),
                cpu_max: Some(78.0),
                gpu_avg: Some(95.0),
                gpu_max: Some(99.0),
                cpu_temp_max: Some(72.0),
                gpu_temp_max: Some(68.0),
                cpu_power_avg: Some(55.0),
                gpu_power_avg: Some(190.0),
                ram_max: Some(16384.0),
                game_ram_max: Some(6400.0),
                vram_max: Some(8200.0),
                resolution: Some("1920x1080".into()),
                refresh_hz: Some(144),
            }],
            benchmarks: vec![RemoteBenchmark {
                id: remote_bench_id,
                game_id: remote_game_id.clone(),
                game_name: "Cyberpunk 2077".into(),
                started_at: "2026-11-26T11:00:00Z".into(),
                duration_s: 60,
                graphics_api: Some("D3D12".into()),
                resolution: Some("1920x1080".into()),
                cpu_name: Some("Ryzen 7".into()),
                gpu_name: Some("RTX 4070".into()),
                fps_avg: Some(94.0),
                fps_min: Some(64.0),
                fps_max: Some(118.0),
                fps_low1: Some(75.0),
                fps_low01: Some(61.0),
                frametime_avg_ms: Some(10.6),
                cpu_temp_avg: Some(68.0),
                cpu_temp_max: Some(73.0),
                gpu_temp_avg: Some(65.0),
                gpu_temp_max: Some(69.0),
                cpu_power_avg: Some(54.0),
                gpu_power_avg: Some(188.0),
                vram_max_mb: Some(8100.0),
                game_ram_max_mb: Some(6100.0),
                sys_ram_max_mb: Some(16200.0),
                framegen_tech: Some("DLSS".into()),
                base_fps_avg: Some(47.0),
                lsfg_resolution: None,
                samples_json: None,
                label: Some("High · Native".into()),
            }],
        };

        let (merged_g, merged_s) = db.merge_remote_sync_data(&remote).unwrap();
        assert_eq!(merged_g, 1);
        assert_eq!(merged_s, 1);

        // Must STILL be exactly 1 game, now converged to canonical `remote_game_id` with PC B's
        // install info, executables, local session (600s), AND remote session (5100s) intact!
        let after = db.list_games(true).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].id, remote_game_id);
        assert!(after[0].is_installed);
        assert_eq!(after[0].install_dir.as_deref(), Some(r"D:\Steam\Cyberpunk"));
        assert_eq!(after[0].executables, vec![r"D:\Steam\Cyberpunk\Cyberpunk2077.exe"]);
        assert!(after[0].is_favorite);
        assert!(after[0].is_completed);
        assert_eq!(after[0].active_playtime_s, 5700);
        assert_eq!(after[0].sessions_count, 2);

        let benches = db.list_benchmarks(10).unwrap();
        assert_eq!(benches.len(), 1);
        assert_eq!(benches[0].game_id, remote_game_id);

        // Next sync batch with ONLY a newly recorded session must include `game_identities`
        let (outbound, _) = db.get_unsynced_payload_chunked(SYNC_PAYLOAD_MAX_BYTES, true).unwrap();
        assert!(outbound.games.is_empty());
        assert_eq!(outbound.sessions.len(), 1);
        assert_eq!(outbound.sessions[0].game_id, remote_game_id);
        assert_eq!(outbound.game_identities.len(), 1);
        assert_eq!(outbound.game_identities[0].id, remote_game_id);
        assert_eq!(outbound.game_identities[0].source, "steam");
        assert_eq!(outbound.game_identities[0].source_id, "1091500");

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn chunked_payload_respects_byte_budget_and_orders_parents_before_children() {
        let (db, dir) = temp_db("chunk");

        let scanned: Vec<ScannedGame> = (0..12)
            .map(|i| ScannedGame {
                source: "steam".into(),
                source_id: format!("{}", 1000 + i),
                name: format!("Long Game Title Number {} Extended Edition", i),
                install_dir: format!(r"D:\Games\G{}", i),
                install_size: 10_000,
                cover_url: Some(format!("https://cdn.akamai.steamstatic.com/{}.jpg", i)),
                executables: vec![format!(r"D:\Games\G{}\game.exe", i)],
            })
            .collect();
        db.upsert_scanned_games(&scanned).unwrap();
        let games = db.list_games(true).unwrap();

        // Add a finished session referencing the last game
        let sid = db
            .start_session(&games[11].id, None, Some("1920x1080"), Some(144))
            .unwrap();
        db.finish_session(&sid, 120, 120, None).unwrap();

        // Tight byte budget forces parent games to split into multiple chunks;
        // sessions MUST NOT be included until all parent games are drained.
        let (chunk1, has_more1) = db.get_unsynced_payload_chunked(1200, false).unwrap();
        assert!(has_more1);
        assert!(!chunk1.games.is_empty());
        assert!(chunk1.games.len() < 12);
        assert!(chunk1.sessions.is_empty());
        let json1 = serde_json::to_vec(&chunk1).unwrap();
        assert!(json1.len() <= 1600);

        // Drain all remaining batches with a normal cap
        let mut batches = 0;
        loop {
            batches += 1;
            let (chunk, more) = db.get_unsynced_payload_chunked(1200, !more_hint(batches)).unwrap();
            let pids: Vec<String> = chunk.hardware_profiles.iter().map(|p| p.id.clone()).collect();
            let gids: Vec<String> = chunk.games.iter().map(|g| g.id.clone()).collect();
            let sids: Vec<String> = chunk.sessions.iter().map(|s| s.id.clone()).collect();
            let bids: Vec<String> = chunk.benchmarks.iter().map(|b| b.id.clone()).collect();
            db.mark_synced(&pids, &gids, &sids, &bids, "2026-11-28T10:00:00Z")
                .unwrap();
            if !more {
                break;
            }
            assert!(batches < 20, "batch loop did not terminate");
        }
        assert_eq!(db.count_unsynced().unwrap(), 0);

        let _ = std::fs::remove_dir_all(dir);
    }

    fn more_hint(batch: usize) -> bool {
        batch < 2
    }
}
