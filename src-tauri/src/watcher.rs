use crate::db::{Database, TrackableGame};
use crate::hardware;
use crate::overlay::{self, OverlayConfig, OverlayState};
use crate::recorder::{BenchmarkCapture, LosslessScalingMonitor, SessionRecorder};
use crate::scanner;
use crate::sensors::{SensorHub, SensorReading};
use crate::sync;
use crate::video_recorder::{self, VideoCodec, VideoRecorder};
use chrono::Utc;
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::{AppHandle, Emitter, Manager};

const IDLE_POLL_INTERVAL: Duration = Duration::from_secs(2);
const ACTIVE_SAMPLE_INTERVAL: Duration = Duration::from_secs(1);
const GAME_CACHE_REFRESH: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveSessionSnapshot {
    pub session_id: String,
    pub game_id: String,
    pub game_name: String,
    pub pid: u32,
    pub exe_path: String,
    pub started_at: String,
    pub duration_s: i64,
    pub active_s: i64,
    pub is_afk: bool,
    pub is_foreground: bool,
    pub today_playtime_s: i64,
    pub all_time_playtime_s: i64,
    pub global_today_playtime_s: i64,
    pub global_all_time_playtime_s: i64,
    pub presentmon_active: bool,
    pub live_fps: Option<f64>,
    pub live_fps_avg: Option<f64>,
    pub live_fps_low1: Option<f64>,
    pub live_fps_low01: Option<f64>,
    pub live_frametime_ms: Option<f64>,
    pub live_gpu_busy_ms: Option<f64>,
    pub live_display_latency_ms: Option<f64>,
    pub live_graphics_api: Option<String>,
    pub live_base_fps: Option<f64>,
    pub live_framegen_tech: Option<String>,
    pub lsfg_active: bool,
    pub lsfg_output_fps: Option<f64>,
    pub lsfg_multiplier: Option<f64>,
    pub lsfg_resolution: Option<String>,
    pub benchmark_remaining_s: Option<i64>,
    pub live_sensors: SensorReading,
}

#[derive(Default)]
pub struct WatcherState {
    pub active: Mutex<Option<ActiveSessionSnapshot>>,
    config_dirty: AtomicBool,
    benchmark_toggle_requested: AtomicBool,
    shutdown_requested: AtomicBool,
    shutdown_done: AtomicBool,
}

impl WatcherState {
    pub fn get_active(&self) -> Option<ActiveSessionSnapshot> {
        self.active.lock().ok().and_then(|g| g.clone())
    }

    fn set_active(&self, snap: Option<ActiveSessionSnapshot>) {
        if let Ok(mut g) = self.active.lock() {
            *g = snap;
        }
    }

    pub fn invalidate_config_cache(&self) {
        self.config_dirty.store(true, Ordering::Release);
    }

    fn take_config_dirty(&self) -> bool {
        self.config_dirty.swap(false, Ordering::AcqRel)
    }

    pub fn request_benchmark_toggle(&self) {
        self.benchmark_toggle_requested.store(true, Ordering::Release);
    }

    fn take_benchmark_toggle(&self) -> bool {
        self.benchmark_toggle_requested.swap(false, Ordering::AcqRel)
    }

    pub fn request_shutdown(&self) {
        self.shutdown_requested.store(true, Ordering::Release);
    }

    pub fn is_shutdown_requested(&self) -> bool {
        self.shutdown_requested.load(Ordering::Acquire)
    }

    fn mark_shutdown_done(&self) {
        self.shutdown_done.store(true, Ordering::Release);
    }

    pub fn wait_for_shutdown(&self, timeout: Duration) {
        let start = Instant::now();
        while !self.shutdown_done.load(Ordering::Acquire) && start.elapsed() < timeout {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

struct RunningSession {
    session_id: String,
    game_id: String,
    game_name: String,
    primary_pid: u32,
    exe_path: String,
    tried_pids: HashSet<u32>,
    last_retarget: Instant,
    started_at: String,
    duration_s: i64,
    active_s: i64,
    today_base_s: i64,
    all_time_base_s: i64,
    global_today_base_s: i64,
    global_all_time_base_s: i64,
    last_tick: Instant,
    last_heartbeat: Instant,
    background_since: Option<Instant>,
    last_controller_input: Instant,
    last_xinput_packets: [u32; 4],
    resolution: String,
    cpu_short: String,
    gpu_short: String,
    ram_short_label: String,
    cpu_core_topology: Vec<Vec<usize>>,
    active_benchmark: Option<BenchmarkCapture>,
    active_video: Option<VideoRecorder>,
    recorder: SessionRecorder,
    lsfg: LosslessScalingMonitor,
}

#[cfg(windows)]
fn keyboard_mouse_idle_seconds() -> u64 {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };

    unsafe {
        if GetLastInputInfo(&mut info).as_bool() {
            let now_ms = GetTickCount();
            let elapsed_ms = now_ms.wrapping_sub(info.dwTime);
            return (elapsed_ms / 1000) as u64;
        }
    }
    0
}

#[cfg(not(windows))]
fn keyboard_mouse_idle_seconds() -> u64 {
    0
}

#[cfg(windows)]
fn poll_controller_activity(last_packets: &mut [u32; 4]) -> bool {
    use windows::Win32::UI::Input::XboxController::{XInputGetState, XINPUT_STATE};

    let mut any_changed = false;
    for idx in 0..4u32 {
        let mut state = XINPUT_STATE::default();
        let res = unsafe { XInputGetState(idx, &mut state) };
        if res == 0 && state.dwPacketNumber != last_packets[idx as usize] {
            if last_packets[idx as usize] != 0 {
                any_changed = true;
            }
            last_packets[idx as usize] = state.dwPacketNumber;
        }
    }
    any_changed
}

#[cfg(not(windows))]
fn poll_controller_activity(_last_packets: &mut [u32; 4]) -> bool {
    false
}

#[cfg(windows)]
#[allow(clippy::type_complexity)]
fn foreground_window_info() -> (Option<u32>, Option<(i32, i32, i32, i32)>, Option<isize>) {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetForegroundWindow, GetWindowThreadProcessId,
    };

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return (None, None, None);
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return (None, None, None);
        }

        let mut rc = RECT::default();
        let rect = if GetClientRect(hwnd, &mut rc).is_ok() {
            let mut tl = POINT {
                x: rc.left,
                y: rc.top,
            };
            let mut br = POINT {
                x: rc.right,
                y: rc.bottom,
            };
            if ClientToScreen(hwnd, &mut tl).as_bool() && ClientToScreen(hwnd, &mut br).as_bool() {
                let w = br.x - tl.x;
                let h = br.y - tl.y;
                if w >= 200 && h >= 150 {
                    Some((tl.x, tl.y, br.x, br.y))
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        (Some(pid), rect, Some(hwnd.0 as isize))
    }
}

#[cfg(not(windows))]
#[allow(clippy::type_complexity)]
fn foreground_window_info() -> (Option<u32>, Option<(i32, i32, i32, i32)>, Option<isize>) {
    (None, None, None)
}

fn match_process_to_game<'a>(
    exe_path_norm: &str,
    exe_path_lower: &str,
    games: &'a [TrackableGame],
) -> Option<&'a TrackableGame> {
    if scanner::is_ignored_executable(Path::new(exe_path_norm)) {
        return None;
    }

    for g in games {
        if g.executables
            .iter()
            .any(|e| e.eq_ignore_ascii_case(exe_path_norm))
        {
            return Some(g);
        }
    }

    for g in games {
        if let Some(ref dir_lower) = g.install_dir_lower {
            if !dir_lower.is_empty() && exe_path_lower.starts_with(dir_lower) {
                let rest = &exe_path_lower[dir_lower.len()..];
                if rest.starts_with('\\') {
                    return Some(g);
                }
            }
        }
    }

    None
}

/// Fallback matcher for kernel anti-cheat protected processes (e.g. Easy Anti-Cheat / BattlEye)
/// where Windows strips `OpenProcess` / `QueryFullProcessImageNameW` so `proc_info.exe()` is `None`,
/// while the process image filename (`proc_info.name()`) remains visible.
fn match_process_name_to_game<'a>(
    proc_name: &str,
    games: &'a [TrackableGame],
) -> Option<(&'a TrackableGame, String)> {
    if proc_name.is_empty() || scanner::is_ignored_executable(Path::new(proc_name)) {
        return None;
    }

    for g in games {
        for exe_path in &g.executables {
            if let Some(fname) = Path::new(exe_path).file_name().and_then(|n| n.to_str()) {
                if fname.eq_ignore_ascii_case(proc_name) {
                    return Some((g, exe_path.clone()));
                }
            }
        }
    }

    None
}

/// Decides whether PresentMon should retarget to another running process belonging to the same game
/// (for example Unreal Engine `b1.exe` bootstrapper -> `b1-Win64-Shipping.exe`, or a store/game
/// launcher stub -> main 3D game engine).
fn select_retarget_candidate<'a>(
    current_pid: u32,
    fg_pid: Option<u32>,
    primary_exe: Option<&str>,
    pids: &'a [(u32, String, u64)],
    has_received_frames: bool,
    consecutive_empty_ticks: u32,
    tried_pids: &HashSet<u32>,
) -> Option<(u32, &'a str, bool)> {
    let matches_primary = |path: &str| {
        primary_exe
            .map(|prim| path.eq_ignore_ascii_case(prim))
            .unwrap_or(false)
    };

    let current_entry = pids.iter().find(|(p, _, _)| *p == current_pid);

    // 1. Current tracked PID exited while a child/sibling process of the same game is still running
    if current_entry.is_none() {
        if let Some(fpid) = fg_pid {
            if let Some((p, path, _)) = pids.iter().find(|(p, _, _)| *p == fpid) {
                return Some((*p, path.as_str(), true));
            }
        }
        if let Some((p, path, _)) = pids.iter().find(|(_, path, _)| matches_primary(path)) {
            return Some((*p, path.as_str(), true));
        }
        if let Some((p, path, _)) = pids.iter().max_by_key(|(_, _, mem)| *mem) {
            return Some((*p, path.as_str(), true));
        }
        return None;
    }

    // 2. Foreground window belongs to a DIFFERENT process of the same game
    if let Some(fpid) = fg_pid {
        if fpid != current_pid {
            if let Some((p, path, _)) = pids.iter().find(|(p, _, _)| *p == fpid) {
                if !has_received_frames
                    || consecutive_empty_ticks >= 2
                    || matches_primary(path)
                {
                    return Some((*p, path.as_str(), false));
                }
            }
        }
    }

    // 3. Game's primary (largest) executable spawned while bootstrapper has produced 0 frames
    if !has_received_frames {
        if let Some((p, path, _)) = pids
            .iter()
            .find(|(p, path, _)| *p != current_pid && !tried_pids.contains(p) && matches_primary(path))
        {
            return Some((*p, path.as_str(), false));
        }
    }

    // 4. Fallback after 3 empty seconds: try highest-RAM untried sibling process (real 3D engines
    //    use far more memory than bootstrap stubs, catching games with non-default primary exe names)
    if !has_received_frames && consecutive_empty_ticks >= 3 {
        let current_mem = current_entry.map(|(_, _, m)| *m).unwrap_or(0);
        if let Some((p, path, mem)) = pids
            .iter()
            .filter(|(p, _, _)| *p != current_pid && !tried_pids.contains(p))
            .max_by_key(|(_, _, m)| *m)
        {
            if *mem > current_mem {
                return Some((*p, path.as_str(), false));
            }
        }
    }

    None
}

fn sleep_interruptible(dur: Duration, watcher_state: &WatcherState) -> bool {
    let start = Instant::now();
    while start.elapsed() < dur {
        if watcher_state.is_shutdown_requested() {
            return true;
        }
        let remaining = dur.saturating_sub(start.elapsed());
        std::thread::sleep(remaining.min(Duration::from_millis(200)));
    }
    watcher_state.is_shutdown_requested()
}

fn finalize_session(
    app: &AppHandle,
    db: &Database,
    watcher_state: &WatcherState,
    sess: &mut RunningSession,
    trigger_auto_sync: bool,
) {
    // Save any active benchmark capture if the game closes after >= 3s of recording
    sess.lsfg.shutdown();
    let video_path = sess.active_video.take().and_then(|v| v.stop());
    if let Some(bench) = sess.active_benchmark.take() {
        if bench.elapsed_s >= 3 {
            let rec = bench.finish(video_path);
            let _ = db.insert_benchmark(&rec);
            overlay::show_benchmark_toast(app, &rec);
            let _ = app.emit("benchmark-completed", rec);
        } else if let Some(path) = video_path {
            let _ = std::fs::remove_file(path);
        }
    }

    let remaining = sess.recorder.flush_remaining();
    let _ = db.insert_samples_batch(&remaining);
    let summary = sess.recorder.compute_summary();
    log::info!(
        "Game exited: {} (duration={}s, active={}s, avg_fps={:?}, 1%_low={:?})",
        sess.game_name,
        sess.duration_s,
        sess.active_s,
        summary.fps_avg,
        summary.fps_low1
    );
    let _ = db.finish_session(
        &sess.session_id,
        sess.duration_s,
        sess.active_s,
        Some(&summary),
    );
    watcher_state.set_active(None);
    let ov_state = app.state::<OverlayState>();
    ov_state.set_user_hidden(false);
    if !ov_state.is_preview() {
        overlay::set_overlay_visible(app, false);
    }
    let _ = app.emit("session-ended", ());

    // Non-blocking background auto-sync after a valid (>= 60s) session completes while idle
    if trigger_auto_sync && sess.duration_s >= 60 {
        let sync_enabled = db
            .get_sync_state()
            .ok()
            .and_then(|s| s.account_id)
            .is_some();
        if sync_enabled && sync::resolve_supabase_url(db).is_some() {
            let app_clone = app.clone();
            let _ = std::thread::Builder::new()
                .name("igt-autosync".to_string())
                .spawn(move || {
                    // Brief settle delay so immediate relaunches don't trigger mid-game sync
                    std::thread::sleep(Duration::from_secs(3));
                    let ws = app_clone.state::<Arc<WatcherState>>();
                    if ws.get_active().is_some() || ws.is_shutdown_requested() {
                        return;
                    }
                    let db_state = app_clone.state::<Database>();
                    match tauri::async_runtime::block_on(sync::sync_now(&db_state)) {
                        Ok(res) => {
                            log::info!(
                                "Auto-sync completed: {} games / {} sessions up, {} games / {} sessions merged",
                                res.uploaded_games,
                                res.uploaded_sessions,
                                res.merged_games,
                                res.merged_sessions
                            );
                        }
                        Err(err) => {
                            log::warn!("Auto-sync skipped/failed: {}", err);
                        }
                    }
                });
        }
    }
}

pub fn spawn_watcher(app: AppHandle, startup_delay: Duration) {
    std::thread::Builder::new()
        .name("igt-watcher".to_string())
        .spawn(move || {
            let watcher_state = app.state::<Arc<WatcherState>>().inner().clone();

            if !startup_delay.is_zero() {
                log::info!("Watcher delaying startup by {:?}", startup_delay);
                if sleep_interruptible(startup_delay, &watcher_state) {
                    watcher_state.mark_shutdown_done();
                    return;
                }
            }

            let mut sys = System::new();
            let refresh_kind = ProcessRefreshKind::nothing()
                .with_exe(UpdateKind::OnlyIfNotSet)
                .with_memory();
            let mut cached_games: Vec<TrackableGame> = Vec::new();
            let mut cached_afk_threshold_s: u64 = 300;
            let mut cached_flush_interval_s: u32 = crate::db::DEFAULT_TELEMETRY_FLUSH_S;
            let mut cached_overlay_cfg: OverlayConfig = OverlayConfig::default();
            let mut last_cache_refresh = Instant::now() - GAME_CACHE_REFRESH;
            let mut cached_preview_playtime: (i64, i64) = (0, 0);
            let mut last_preview_pt_refresh = Instant::now() - Duration::from_secs(60);
            let mut active: Option<RunningSession> = None;
            let mut next_tick = Instant::now() + IDLE_POLL_INTERVAL;
            let mut was_active = false;

            loop {
                let is_active = active.is_some();
                let target_interval = if is_active {
                    ACTIVE_SAMPLE_INTERVAL
                } else {
                    IDLE_POLL_INTERVAL
                };
                if is_active != was_active {
                    next_tick = Instant::now() + target_interval;
                    was_active = is_active;
                }
                let sleep_dur = next_tick.saturating_duration_since(Instant::now());
                if !sleep_dur.is_zero() && sleep_interruptible(sleep_dur, &watcher_state) {
                    let db = app.state::<Database>();
                    if let Some(mut sess) = active.take() {
                        finalize_session(&app, &db, &watcher_state, &mut sess, false);
                        drop(sess); // Ensures PresentMon child is terminated cleanly
                    }
                    watcher_state.mark_shutdown_done();
                    return;
                }
                // Fixed-rate deadline advancement (eliminates ~59ms/tick cumulative phase drift
                // against Windows ETW's 1,000ms PresentMon flush cadence).
                next_tick += target_interval;
                let after_wake = Instant::now();
                if next_tick + target_interval < after_wake {
                    next_tick = after_wake + target_interval;
                }

                let db = app.state::<Database>();
                let sensor_hub = app.state::<Arc<Mutex<SensorHub>>>();

                if last_cache_refresh.elapsed() >= GAME_CACHE_REFRESH
                    || watcher_state.take_config_dirty()
                {
                    if let Ok(list) = db.get_trackable_games() {
                        cached_games = list;
                    }
                    if let Ok(settings) = db.get_settings() {
                        cached_afk_threshold_s =
                            u64::from(settings.afk_threshold_minutes.max(1)) * 60;
                        cached_flush_interval_s = settings.telemetry_flush_interval_s.clamp(5, 300);
                    }
                    cached_overlay_cfg = overlay::load_config(&db);
                    last_cache_refresh = Instant::now();
                }

                sys.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh_kind);

                let mut matched_pids_by_game: Vec<(&TrackableGame, Vec<(u32, String)>)> =
                    Vec::new();

                for (pid, proc_info) in sys.processes() {
                    let matched: Option<(&TrackableGame, String)> = if let Some(exe) =
                        proc_info.exe()
                    {
                        let norm = scanner::normalize_path(exe);
                        let lower = norm.to_lowercase();
                        match_process_to_game(&norm, &lower, &cached_games).map(|g| (g, norm))
                    } else if let Some(name) = proc_info.name().to_str() {
                        match_process_name_to_game(name, &cached_games)
                    } else {
                        None
                    };

                    if let Some((game, norm)) = matched {
                        let pid_u32 = pid.as_u32();
                        if let Some((_, list)) = matched_pids_by_game
                            .iter_mut()
                            .find(|(g, _)| g.id == game.id)
                        {
                            list.push((pid_u32, norm));
                        } else {
                            matched_pids_by_game.push((game, vec![(pid_u32, norm)]));
                        }
                    }
                }

                if let Some(ref mut sess) = active {
                    let still_running = matched_pids_by_game
                        .iter()
                        .find(|(g, _)| g.id == sess.game_id);

                    if let Some((matched_game, pids)) = still_running {
                        let now_inst = Instant::now();
                        let elapsed = now_inst.duration_since(sess.last_tick);
                        // 50ms tolerance prevents Windows timer jitter (e.g. 994ms) from skipping a 1s tick
                        let delta_s = ((elapsed.as_millis() + 50) / 1000) as i64;
                        if delta_s > 0 {
                            sess.last_tick += Duration::from_secs(delta_s as u64);
                            if now_inst.duration_since(sess.last_tick) > Duration::from_secs(2) {
                                sess.last_tick = now_inst;
                            }
                            sess.duration_s += delta_s;

                            let (fg_pid, fg_rect, fg_hwnd) = foreground_window_info();
                            let pid_set: HashSet<u32> = pids.iter().map(|(p, _)| *p).collect();
                            let is_foreground = fg_pid
                                .map(|p| pid_set.contains(&p) || sess.lsfg.is_pid(p))
                                .unwrap_or(false);
                            let game_rect = if is_foreground { fg_rect } else { None };
                            let game_hwnd = if is_foreground { fg_hwnd } else { None };

                            // Auto-retarget PresentMon when the real game engine spawns after a
                            // launcher/bootstrapper stub (e.g. Unreal Engine `b1.exe` -> `b1-Win64-Shipping.exe`)
                            let pids_with_mem: Vec<(u32, String, u64)> = pids
                                .iter()
                                .map(|(p, path)| {
                                    let mem = sys
                                        .process(Pid::from_u32(*p))
                                        .map(|pi| pi.memory())
                                        .unwrap_or(0);
                                    (*p, path.clone(), mem)
                                })
                                .collect();
                            if let Some((new_pid, new_path_ref, primary_exited)) =
                                select_retarget_candidate(
                                    sess.primary_pid,
                                    fg_pid,
                                    matched_game.executables.first().map(|s| s.as_str()),
                                    &pids_with_mem,
                                    sess.recorder.has_received_frames(),
                                    sess.recorder.consecutive_empty_ticks(),
                                    &sess.tried_pids,
                                )
                            {
                                if primary_exited
                                    || sess.last_retarget.elapsed() >= Duration::from_secs(2)
                                {
                                    let new_exe_path = new_path_ref.to_string();
                                    let new_exe_name = Path::new(&new_exe_path)
                                        .file_name()
                                        .and_then(|n| n.to_str())
                                        .map(|s| s.to_string());
                                    sess.primary_pid = new_pid;
                                    sess.exe_path = new_exe_path.clone();
                                    sess.tried_pids.insert(new_pid);
                                    sess.last_retarget = now_inst;
                                    sess.recorder.retarget(
                                        new_pid,
                                        new_exe_name,
                                        Some(new_exe_path),
                                    );
                                }
                            }

                            if is_foreground {
                                sess.background_since = None;
                            } else if sess.background_since.is_none() {
                                sess.background_since = Some(now_inst);
                            }

                            if poll_controller_activity(&mut sess.last_xinput_packets) {
                                sess.last_controller_input = now_inst;
                            }

                            let km_idle_s = keyboard_mouse_idle_seconds();
                            let ctrl_idle_s =
                                now_inst.duration_since(sess.last_controller_input).as_secs();
                            let input_idle_s = km_idle_s.min(ctrl_idle_s);
                            let bg_s = sess
                                .background_since
                                .map(|t| now_inst.duration_since(t).as_secs())
                                .unwrap_or(0);

                            let is_afk = input_idle_s >= cached_afk_threshold_s
                                || bg_s >= cached_afk_threshold_s;
                            if !is_afk {
                                sess.active_s += delta_s;
                            }

                            // Sample hardware sensors + PresentMon FPS (disk counters target the game's install drive)
                            let mut sensors = sensor_hub
                                .lock()
                                .map(|mut h| h.sample_for_drive(Some(&sess.exe_path)))
                                .unwrap_or_default();

                            // Measure RAM used specifically by this game's processes (in MB)
                            let game_ram_bytes: u64 = pids
                                .iter()
                                .filter_map(|(p, _)| sys.process(Pid::from_u32(*p)))
                                .map(|proc_info| proc_info.memory())
                                .sum();
                            if game_ram_bytes > 0 {
                                sensors.game_ram_used_mb =
                                    Some((game_ram_bytes as f64) / (1024.0 * 1024.0));
                            }

                            let (live_fps, live_frametime_ms) = sess.recorder.tick(&sensors, is_afk);
                            let live_framegen_tech = sess.recorder.framegen_tech();
                            let live_base_fps = sess.recorder.base_fps();
                            let lsfg_snap = sess.lsfg.tick(sess.primary_pid, live_fps);
                            sess.recorder.set_occluded_bypass(lsfg_snap.active);

                            // Handle Ctrl+Shift+B Benchmark Recorder toggle & capture ticks
                            if watcher_state.take_benchmark_toggle() {
                                if let Some(bench) = sess.active_benchmark.take() {
                                    let video_path = sess.active_video.take().and_then(|v| v.stop());
                                    let rec = bench.finish(video_path);
                                    if let Err(err) = db.insert_benchmark(&rec) {
                                        log::warn!("Failed to save benchmark: {}", err);
                                    }
                                    overlay::show_benchmark_toast(&app, &rec);
                                    let _ = app.emit("benchmark-completed", rec);
                                } else {
                                    let dur_s =
                                        i64::from(cached_overlay_cfg.benchmark_duration_s.clamp(5, 3600));
                                    log::info!(
                                        "Started {}s benchmark capture for {}",
                                        dur_s,
                                        sess.game_name
                                    );
                                    sess.active_benchmark = Some(
                                        BenchmarkCapture::start(
                                            sess.game_id.clone(),
                                            sess.game_name.clone(),
                                            Some(sess.resolution.clone()),
                                            Some(sess.cpu_short.clone()),
                                            Some(sess.gpu_short.clone()),
                                            dur_s,
                                        )
                                        .with_ram_label(Some(sess.ram_short_label.clone()))
                                        .with_cpu_topology(sess.cpu_core_topology.clone()),
                                    );
                                    if cached_overlay_cfg.record_benchmark_video {
                                        let out_path = video_recorder::build_benchmark_video_path(
                                            &sess.game_name,
                                            Some(cached_overlay_cfg.benchmark_video_dir.as_str()),
                                        );
                                        let codec = VideoCodec::from_str_opt(
                                            &cached_overlay_cfg.benchmark_video_codec,
                                        );
                                        let bitrate_mbps = cached_overlay_cfg
                                            .benchmark_video_bitrate_mbps
                                            .clamp(
                                                video_recorder::MIN_VIDEO_BITRATE_MBPS,
                                                video_recorder::MAX_VIDEO_BITRATE_MBPS,
                                            );
                                        let fps = cached_overlay_cfg.benchmark_video_fps;
                                        match VideoRecorder::start(
                                            out_path,
                                            codec,
                                            bitrate_mbps,
                                            fps,
                                            game_hwnd,
                                        ) {
                                            Ok(vr) => {
                                                sess.active_video = Some(vr);
                                                log::info!(
                                                    "Started hardware video recording ({}, {} Mbps, {}fps)",
                                                    codec.as_str(),
                                                    bitrate_mbps,
                                                    fps
                                                );
                                            }
                                            Err(err) => {
                                                log::warn!(
                                                    "Benchmark video recording skipped: {}",
                                                    err
                                                );
                                            }
                                        }
                                    }
                                }
                            }

                            if let Some(ref mut bench) = sess.active_benchmark {
                                let (bench_fg_tech, bench_base_fps, bench_lsfg_res) =
                                    if let Some(ref tech) = live_framegen_tech {
                                        (Some(tech.clone()), live_base_fps, lsfg_snap.resolution.clone())
                                    } else if lsfg_snap.active {
                                        let label = match lsfg_snap.multiplier {
                                            Some(m) => {
                                                if (m - m.round()).abs() < 0.05 {
                                                    format!("LSFG {}x", m.round() as u32)
                                                } else {
                                                    format!("LSFG {:.1}x", m)
                                                }
                                            }
                                            None => "LSFG".to_string(),
                                        };
                                        (Some(label), None, lsfg_snap.resolution.clone())
                                    } else {
                                        (None, None, None)
                                    };
                                bench.push_tick(
                                    delta_s,
                                    sess.recorder.last_tick_frametimes(),
                                    live_fps,
                                    sess.recorder.graphics_api(),
                                    bench_fg_tech,
                                    bench_base_fps,
                                    lsfg_snap.output_fps,
                                    bench_lsfg_res,
                                    sess.recorder.gpu_busy_ms(),
                                    sess.recorder.display_latency_ms(),
                                    &sensors,
                                );
                                if bench.is_complete() {
                                    let video_path = sess.active_video.take().and_then(|v| v.stop());
                                    if let Some(done_bench) = sess.active_benchmark.take() {
                                        let rec = done_bench.finish(video_path);
                                        log::info!(
                                            "Benchmark complete for {}: avg={:?} 1%={:?} 0.1%={:?}",
                                            rec.game_name,
                                            rec.fps_avg,
                                            rec.fps_low1,
                                            rec.fps_low01
                                        );
                                        if let Err(err) = db.insert_benchmark(&rec) {
                                            log::warn!("Failed to save benchmark: {}", err);
                                        }
                                        overlay::show_benchmark_toast(&app, &rec);
                                        let _ = app.emit("benchmark-completed", rec);
                                    }
                                }
                            }

                            let flush_batch_size = cached_flush_interval_s.clamp(5, 300) as usize;
                            if let Some(batch) = sess.recorder.take_batch_if_ready(flush_batch_size)
                            {
                                if let Err(err) = db.insert_samples_batch(&batch) {
                                    log::warn!("Failed to insert sample batch: {}", err);
                                }
                            }

                            let heartbeat_interval =
                                Duration::from_secs(u64::from(cached_flush_interval_s.clamp(5, 300)));
                            if sess.last_heartbeat.elapsed() >= heartbeat_interval {
                                let _ = db.heartbeat_session(
                                    &sess.session_id,
                                    sess.duration_s,
                                    sess.active_s,
                                );
                                sess.last_heartbeat = now_inst;
                            }

                            let snap = ActiveSessionSnapshot {
                                session_id: sess.session_id.clone(),
                                game_id: sess.game_id.clone(),
                                game_name: sess.game_name.clone(),
                                pid: sess.primary_pid,
                                exe_path: sess.exe_path.clone(),
                                started_at: sess.started_at.clone(),
                                duration_s: sess.duration_s,
                                active_s: sess.active_s,
                                is_afk,
                                is_foreground,
                                today_playtime_s: sess.today_base_s + sess.active_s,
                                all_time_playtime_s: sess.all_time_base_s + sess.active_s,
                                global_today_playtime_s: sess.global_today_base_s + sess.active_s,
                                global_all_time_playtime_s: sess.global_all_time_base_s
                                    + sess.active_s,
                                presentmon_active: sess.recorder.is_presentmon_active(),
                                live_fps,
                                live_fps_avg: sess.recorder.avg_fps(),
                                live_fps_low1: sess.recorder.rolling_low1_fps(),
                                live_fps_low01: sess.recorder.rolling_low01_fps(),
                                live_frametime_ms,
                                live_gpu_busy_ms: sess.recorder.gpu_busy_ms(),
                                live_display_latency_ms: sess.recorder.display_latency_ms(),
                                live_graphics_api: sess.recorder.graphics_api(),
                                live_base_fps,
                                live_framegen_tech,
                                lsfg_active: lsfg_snap.active,
                                lsfg_output_fps: lsfg_snap.output_fps,
                                lsfg_multiplier: lsfg_snap.multiplier,
                                lsfg_resolution: lsfg_snap.resolution,
                                benchmark_remaining_s: sess
                                    .active_benchmark
                                    .as_ref()
                                    .map(|b| b.remaining_s()),
                                live_sensors: sensors,
                            };
                            watcher_state.set_active(Some(snap.clone()));
                            let _ = app.emit("session-update", snap.clone());

                            // Render directly to the native Win32 overlay (0 WebView2 processes)
                            let ov_state = app.state::<OverlayState>();
                            if !ov_state.is_preview() {
                                let hide_for_bench = cached_overlay_cfg.hide_overlay_during_benchmark
                                    && sess.active_benchmark.is_some();
                                let should_show = cached_overlay_cfg.enabled
                                    && is_foreground
                                    && !ov_state.is_user_hidden()
                                    && !hide_for_bench;
                                overlay::render_session_frame(
                                    &app,
                                    &cached_overlay_cfg,
                                    &snap,
                                    should_show,
                                    game_rect,
                                    game_hwnd,
                                );
                            }
                        }
                    } else if let Some(mut finished_sess) = active.take() {
                        finalize_session(&app, &db, &watcher_state, &mut finished_sess, true);
                        // Force preview playtime cache refresh after a session completes
                        last_preview_pt_refresh = Instant::now() - Duration::from_secs(60);
                    }
                }

                if active.is_none() {
                    // Keep native preview overlay live with real sensors while Preview mode is on
                    let ov_state = app.state::<OverlayState>();
                    if ov_state.is_preview() {
                        let sensors = sensor_hub
                            .lock()
                            .map(|mut h| h.sample())
                            .unwrap_or_default();
                        if last_preview_pt_refresh.elapsed() >= Duration::from_secs(30) {
                            if let Ok(totals) = db.get_global_playtime_totals() {
                                cached_preview_playtime = totals;
                            }
                            last_preview_pt_refresh = Instant::now();
                        }
                        overlay::render_preview_frame(
                            &app,
                            &cached_overlay_cfg,
                            sensors,
                            cached_preview_playtime.0,
                            cached_preview_playtime.1,
                        );
                    }

                    if let Some((game, pids)) = matched_pids_by_game.first() {
                        // Prefer foreground PID, then primary executable (largest .exe), then highest-RAM PID
                        let (fg_pid_now, _, _) = foreground_window_info();
                        let (primary_pid, exe_path) = fg_pid_now
                            .and_then(|fp| pids.iter().find(|(p, _)| *p == fp).cloned())
                            .or_else(|| {
                                game.executables.first().and_then(|prim| {
                                    pids.iter()
                                        .find(|(_, p)| p.eq_ignore_ascii_case(prim))
                                        .cloned()
                                })
                            })
                            .or_else(|| {
                                pids.iter()
                                    .max_by_key(|(p, _)| {
                                        sys.process(Pid::from_u32(*p))
                                            .map(|pi| pi.memory())
                                            .unwrap_or(0)
                                    })
                                    .cloned()
                            })
                            .unwrap_or_else(|| pids[0].clone());
                        let hw = hardware::detect_hardware();
                        let profile_id = db.upsert_hardware_profile(&hw).ok().map(|p| p.id);
                        let (today_base_s, all_time_base_s) =
                            db.get_playtime_totals(&game.id).unwrap_or((0, 0));
                        let (global_today_base_s, global_all_time_base_s) =
                            db.get_global_playtime_totals().unwrap_or((0, 0));

                        match db.start_session(
                            &game.id,
                            profile_id.as_deref(),
                            Some(&hw.resolution),
                            Some(hw.refresh_hz),
                        ) {
                            Ok(session_id) => {
                                let started_at = Utc::now().to_rfc3339();
                                log::info!(
                                    "Detected game start: {} (pid={}, exe={})",
                                    game.name,
                                    primary_pid,
                                    exe_path
                                );
                                let exe_name = Path::new(&exe_path)
                                    .file_name()
                                    .and_then(|n| n.to_str())
                                    .map(|s| s.to_string());
                                let recorder = SessionRecorder::start(
                                    session_id.clone(),
                                    primary_pid,
                                    exe_name,
                                    Some(exe_path.clone()),
                                );
                                let pm_active = recorder.is_presentmon_active();
                                let now_inst = Instant::now();
                                let snap = ActiveSessionSnapshot {
                                    session_id: session_id.clone(),
                                    game_id: game.id.clone(),
                                    game_name: game.name.clone(),
                                    pid: primary_pid,
                                    exe_path: exe_path.clone(),
                                    started_at: started_at.clone(),
                                    duration_s: 0,
                                    active_s: 0,
                                    is_afk: false,
                                    is_foreground: true,
                                    today_playtime_s: today_base_s,
                                    all_time_playtime_s: all_time_base_s,
                                    global_today_playtime_s: global_today_base_s,
                                    global_all_time_playtime_s: global_all_time_base_s,
                                    presentmon_active: pm_active,
                                    live_fps: None,
                                    live_fps_avg: None,
                                    live_fps_low1: None,
                                    live_fps_low01: None,
                                    live_frametime_ms: None,
                                    live_gpu_busy_ms: None,
                                    live_display_latency_ms: None,
                                    live_graphics_api: None,
                                    live_base_fps: None,
                                    live_framegen_tech: None,
                                    lsfg_active: false,
                                    lsfg_output_fps: None,
                                    lsfg_multiplier: None,
                                    lsfg_resolution: None,
                                    benchmark_remaining_s: None,
                                    live_sensors: SensorReading::default(),
                                };
                                watcher_state.set_active(Some(snap.clone()));
                                let _ = app.emit("session-update", snap.clone());

                                let ov_state = app.state::<OverlayState>();
                                ov_state.update_hw(hw.clone());
                                ov_state.clear_frametime_history();
                                cached_overlay_cfg = overlay::load_config(&db);
                                if cached_overlay_cfg.enabled {
                                    let (_, initial_rect, initial_hwnd) = foreground_window_info();
                                    overlay::render_session_frame(
                                        &app,
                                        &cached_overlay_cfg,
                                        &snap,
                                        true,
                                        initial_rect,
                                        initial_hwnd,
                                    );
                                }

                                let mut tried_pids = HashSet::new();
                                tried_pids.insert(primary_pid);
                                active = Some(RunningSession {
                                    session_id,
                                    game_id: game.id.clone(),
                                    game_name: game.name.clone(),
                                    primary_pid,
                                    exe_path,
                                    tried_pids,
                                    last_retarget: now_inst,
                                    started_at,
                                    duration_s: 0,
                                    active_s: 0,
                                    today_base_s,
                                    all_time_base_s,
                                    global_today_base_s,
                                    global_all_time_base_s,
                                    last_tick: now_inst,
                                    last_heartbeat: now_inst,
                                    background_since: None,
                                    last_controller_input: now_inst,
                                    last_xinput_packets: [0; 4],
                                    resolution: hw.resolution.clone(),
                                    cpu_short: hw.cpu_short_name.clone(),
                                    gpu_short: hw.primary_gpu_short_name.clone(),
                                    ram_short_label: hw.ram_short_label.clone(),
                                    cpu_core_topology: hw.cpu_core_topology.clone(),
                                    active_benchmark: None,
                                    active_video: None,
                                    recorder,
                                    lsfg: LosslessScalingMonitor::new(),
                                });
                            }
                            Err(err) => {
                                log::error!("Failed to start session for {}: {}", game.name, err);
                            }
                        }
                    }
                }
            }
        })
        .expect("failed to spawn watcher thread");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_game_by_install_dir_and_ignores_crash_handler() {
        let games = vec![TrackableGame {
            id: "g1".into(),
            name: "Black Myth: Wukong".into(),
            install_dir_lower: Some(r"d:\steamlibrary\steamapps\common\blackmythwukong".into()),
            executables: vec![
                r"D:\SteamLibrary\steamapps\common\BlackMythWukong\b1\Binaries\Win64\b1-Win64-Shipping.exe".into(),
            ],
        }];

        let exe = r"D:\SteamLibrary\steamapps\common\BlackMythWukong\b1\Binaries\Win64\b1-Win64-Shipping.exe";
        assert_eq!(
            match_process_to_game(exe, &exe.to_lowercase(), &games).map(|g| g.id.as_str()),
            Some("g1")
        );

        let crash = r"D:\SteamLibrary\steamapps\common\BlackMythWukong\Engine\Binaries\Win64\CrashReportClient.exe";
        assert!(match_process_to_game(crash, &crash.to_lowercase(), &games).is_none());

        let unrelated = r"C:\Windows\System32\notepad.exe";
        assert!(match_process_to_game(unrelated, &unrelated.to_lowercase(), &games).is_none());
    }

    #[test]
    fn retargets_from_unreal_bootstrapper_to_shipping_process() {
        let bootstrap = r"D:\SteamLibrary\steamapps\common\BlackMythWukong\b1.exe";
        let shipping =
            r"D:\SteamLibrary\steamapps\common\BlackMythWukong\b1\Binaries\Win64\b1-Win64-Shipping.exe";
        let pids = vec![
            (1556_u32, bootstrap.to_string(), 25_000_000_u64),
            (10320_u32, shipping.to_string(), 3_200_000_000_u64),
        ];
        let mut tried = HashSet::new();
        tried.insert(1556);

        // Case 1: Shipping engine spawns and takes foreground while b1.exe has 0 frames
        let cand = select_retarget_candidate(
            1556,
            Some(10320),
            Some(shipping),
            &pids,
            false,
            1,
            &tried,
        );
        assert_eq!(cand, Some((10320, shipping, false)));

        // Case 2: Shipping engine spawns in background (user is on Discord) while b1.exe has 0 frames
        let cand_bg = select_retarget_candidate(
            1556,
            Some(9999),
            Some(shipping),
            &pids,
            false,
            1,
            &tried,
        );
        assert_eq!(cand_bg, Some((10320, shipping, false)));

        // Case 3: Once locked on shipping PID with live frames, alt-tabbing to Discord must NOT flap
        tried.insert(10320);
        let no_flap = select_retarget_candidate(
            10320,
            Some(9999),
            Some(shipping),
            &pids,
            true,
            0,
            &tried,
        );
        assert_eq!(no_flap, None);

        // Case 4: Launcher rendered menu frames (has_received_frames=true), then real game takes foreground
        let launcher_to_game = select_retarget_candidate(
            1556,
            Some(10320),
            Some(shipping),
            &pids,
            true,
            2,
            &HashSet::from([1556]),
        );
        assert_eq!(launcher_to_game, Some((10320, shipping, false)));

        // Case 5: Bootstrapper exits while shipping child continues running
        let only_shipping = vec![(10320_u32, shipping.to_string(), 3_200_000_000_u64)];
        let after_exit = select_retarget_candidate(
            1556,
            None,
            Some(shipping),
            &only_shipping,
            false,
            0,
            &HashSet::from([1556]),
        );
        assert_eq!(after_exit, Some((10320, shipping, true)));
    }
}
