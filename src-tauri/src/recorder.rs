use crate::db::{SampleInput, SessionStats};
use crate::sensors::{find_sidecar_binary, SensorHub, SensorReading};
use chrono::Utc;
use serde::Serialize;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const MAX_STORED_FRAMETIMES: usize = 360_000; // ~2.8 MB reservoir cap for long sessions
const ROLLING_WINDOW_MS: f64 = 2000.0; // RTSS-style 2-second rolling window for responsive live 1% low overlay

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderCapabilities {
    pub presentmon_available: bool,
    pub presentmon_path: Option<String>,
    pub nvml_available: bool,
    pub sensor_sidecar_available: bool,
}

pub fn check_capabilities(hub: &mut SensorHub) -> RecorderCapabilities {
    let pm = find_presentmon();
    RecorderCapabilities {
        presentmon_available: pm.is_some(),
        presentmon_path: pm.map(|p| p.to_string_lossy().to_string()),
        nvml_available: hub.has_nvml(),
        sensor_sidecar_available: hub.has_sidecar(),
    }
}

fn find_presentmon() -> Option<std::path::PathBuf> {
    for name in [
        "PresentMon.exe",
        "PresentMon-x86_64-pc-windows-msvc.exe",
        "PresentMon-2.6.0-x64.exe",
        "PresentMon-2.3.0-x64.exe",
    ] {
        if let Some(p) = find_sidecar_binary(name) {
            return Some(p);
        }
    }
    None
}

/// Manages a running Intel PresentMon CLI process for a specific PID,
/// parsing frametimes (`msBetweenPresents` / `FrameTime`) and graphics API (`Runtime`) from stdout CSV.
struct PresentMonHandle {
    child: Child,
    bucket_frametimes_ms: Arc<Mutex<Vec<f64>>>,
    graphics_api: Arc<Mutex<Option<String>>>,
    alive: Arc<AtomicBool>,
}

fn normalize_runtime_api(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("other") || t.eq_ignore_ascii_case("unknown") {
        return None;
    }
    if t.eq_ignore_ascii_case("d3d12") {
        Some("D3D12".to_string())
    } else if t.eq_ignore_ascii_case("d3d11") {
        Some("D3D11".to_string())
    } else if t.eq_ignore_ascii_case("d3d10") {
        Some("D3D10".to_string())
    } else if t.eq_ignore_ascii_case("d3d9") {
        Some("D3D9".to_string())
    } else if t.eq_ignore_ascii_case("vulkan") {
        Some("Vulkan".to_string())
    } else if t.eq_ignore_ascii_case("opengl") {
        Some("OpenGL".to_string())
    } else if t.eq_ignore_ascii_case("dxgi") {
        Some("DXGI".to_string())
    } else {
        Some(t.to_string())
    }
}

/// Inspects loaded DLLs of `pid` to distinguish `D3D12`, `D3D11`, `Vulkan`, `D3D9`, or `OpenGL`
/// when PresentMon attaches mid-game and reports generic `DXGI`.
/// Gracefully returns `None` if an anti-cheat blocks module inspection.
#[cfg(windows)]
fn detect_graphics_api_from_pid(pid: u32) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, MODULEENTRY32W,
        TH32CS_SNAPMODULE, TH32CS_SNAPMODULE32,
    };

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid).ok()?;
        let mut entry = MODULEENTRY32W {
            dwSize: std::mem::size_of::<MODULEENTRY32W>() as u32,
            ..Default::default()
        };

        let mut has_d3d12 = false;
        let mut has_d3d11 = false;
        let mut has_vulkan = false;
        let mut has_d3d9 = false;
        let mut has_opengl = false;

        if Module32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szModule
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szModule.len());
                let name = String::from_utf16_lossy(&entry.szModule[..len]).to_ascii_lowercase();
                match name.as_str() {
                    "d3d12.dll" | "d3d12core.dll" => has_d3d12 = true,
                    "d3d11.dll" => has_d3d11 = true,
                    "vulkan-1.dll" => has_vulkan = true,
                    "d3d9.dll" => has_d3d9 = true,
                    "opengl32.dll" => has_opengl = true,
                    _ => {}
                }
                if Module32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);

        if has_vulkan && !has_d3d12 && !has_d3d11 {
            Some("Vulkan".to_string())
        } else if has_d3d12 {
            Some("D3D12".to_string())
        } else if has_d3d11 {
            Some("D3D11".to_string())
        } else if has_vulkan {
            Some("Vulkan".to_string())
        } else if has_d3d9 {
            Some("D3D9".to_string())
        } else if has_opengl {
            Some("OpenGL".to_string())
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
fn detect_graphics_api_from_pid(_pid: u32) -> Option<String> {
    None
}

impl PresentMonHandle {
    fn try_spawn_pid(pid: u32) -> Option<Self> {
        Self::try_spawn_target("--process_id", &pid.to_string(), true)
    }

    fn try_spawn_name(exe_name: &str) -> Option<Self> {
        Self::try_spawn_target("--process_name", exe_name, false)
    }

    fn try_spawn_target(
        target_flag: &str,
        target_value: &str,
        terminate_on_proc_exit: bool,
    ) -> Option<Self> {
        let exe = find_presentmon()?;

        // First clean up any stale ETW trace session left over from a previous crash/hard-kill
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new(&exe)
                .args([
                    "--session_name",
                    "IGT_PresentMon",
                    "--terminate_existing_session",
                ])
                .creation_flags(0x0800_0000)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }

        #[cfg(windows)]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let mut c = Command::new(&exe);
            c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            c
        };
        #[cfg(not(windows))]
        let mut cmd = Command::new(&exe);

        let mut args = vec![
            target_flag,
            target_value,
            "--output_stdout",
            "--no_console_stats",
            "--v1_metrics",
            "--session_name",
            "IGT_PresentMon",
        ];
        if terminate_on_proc_exit {
            args.push("--terminate_on_proc_exit");
        }

        let mut child = cmd
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .ok()?;

        let stdout = child.stdout.take()?;
        if let Some(stderr) = child.stderr.take() {
            let _ = std::thread::Builder::new()
                .name("igt-presentmon-stderr".to_string())
                .spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() {
                            log::warn!("[PresentMon] {}", trimmed);
                        }
                    }
                });
        }

        let bucket = Arc::new(Mutex::new(Vec::<f64>::with_capacity(256)));
        let bucket_clone = Arc::clone(&bucket);
        let graphics_api: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let api_clone = Arc::clone(&graphics_api);
        let alive = Arc::new(AtomicBool::new(true));
        let alive_clone = Arc::clone(&alive);

        std::thread::Builder::new()
            .name("igt-presentmon-reader".to_string())
            .spawn(move || {
                let reader = BufReader::new(stdout);
                let mut ms_col: Option<usize> = None;
                let mut runtime_col: Option<usize> = None;

                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim().trim_start_matches('\u{feff}');
                    if trimmed.is_empty() {
                        continue;
                    }
                    if ms_col.is_none() {
                        // Support PresentMon 1.x (`MsBetweenPresents`) and 2.x (`FrameTime`) + `Runtime`
                        for (idx, col) in trimmed.split(',').enumerate() {
                            let c = col.trim();
                            if ms_col.is_none()
                                && (c.eq_ignore_ascii_case("msbetweenpresents")
                                    || c.eq_ignore_ascii_case("frametime"))
                            {
                                ms_col = Some(idx);
                                log::info!(
                                    "[PresentMon] Found frametime column '{}' at index {}",
                                    c,
                                    idx
                                );
                            } else if runtime_col.is_none() && c.eq_ignore_ascii_case("runtime") {
                                runtime_col = Some(idx);
                            }
                        }
                        continue;
                    }

                    if let Some(col_idx) = ms_col {
                        let cols: Vec<&str> = trimmed.split(',').collect();
                        if let Some(rt_idx) = runtime_col {
                            if let Some(rt_raw) = cols.get(rt_idx) {
                                if let Some(api) = normalize_runtime_api(rt_raw) {
                                    if let Ok(mut guard) = api_clone.lock() {
                                        if guard.as_deref() != Some(api.as_str()) {
                                            *guard = Some(api);
                                        }
                                    }
                                }
                            }
                        }
                        if let Some(val_str) = cols.get(col_idx) {
                            if let Ok(ft_ms) = val_str.trim().parse::<f64>() {
                                if ft_ms > 0.1 && ft_ms < 5000.0 {
                                    if let Ok(mut guard) = bucket_clone.lock() {
                                        guard.push(ft_ms);
                                    }
                                }
                            }
                        }
                    }
                }
                alive_clone.store(false, Ordering::Relaxed);
            })
            .ok()?;

        Some(Self {
            child,
            bucket_frametimes_ms: bucket,
            graphics_api,
            alive,
        })
    }

    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Relaxed)
    }

    fn graphics_api(&self) -> Option<String> {
        self.graphics_api.lock().ok().and_then(|g| g.clone())
    }

    fn drain_frametimes(&self) -> Vec<f64> {
        self.bucket_frametimes_ms
            .lock()
            .map(|mut v| std::mem::take(&mut *v))
            .unwrap_or_default()
    }
}

impl Drop for PresentMonHandle {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Per-session recorder collecting 1-second samples and computing final summary metrics.
pub struct SessionRecorder {
    session_id: String,
    pid: u32,
    exe_name: Option<String>,
    detected_api: Option<String>,
    api_probed: bool,
    presentmon: Option<PresentMonHandle>,
    ticks_without_frames: u32,
    used_name_fallback: bool,
    pending_batch: Vec<SampleInput>,
    /// Dedicated time-based rolling ring buffer (2s, RTSS-style) so live 1% low responds immediately.
    recent_frametimes_ms: VecDeque<f64>,
    recent_frametime_sum_ms: f64,
    /// Reservoir-sampled frametimes for bounded-RAM session-wide 1% / 0.1% low percentiles.
    all_frametimes_ms: Vec<f64>,
    total_frames_seen: u64,
    total_frametime_sum_ms: f64,
    rng_state: u64,
    // Running non-AFK aggregates
    fps_samples: Vec<f64>,
    cpu_sum: f64,
    cpu_count: u64,
    cpu_max: Option<f64>,
    gpu_sum: f64,
    gpu_count: u64,
    gpu_max: Option<f64>,
    cpu_temp_max: Option<f64>,
    gpu_temp_max: Option<f64>,
    ram_max: Option<f64>,
    game_ram_max: Option<f64>,
    vram_max: Option<f64>,
}

fn update_max(slot: &mut Option<f64>, val: Option<f64>) {
    if let Some(v) = val {
        *slot = Some(slot.map_or(v, |curr| curr.max(v)));
    }
}

impl SessionRecorder {
    pub fn start(session_id: String, pid: u32, exe_name: Option<String>) -> Self {
        let presentmon = PresentMonHandle::try_spawn_pid(pid);
        if presentmon.is_some() {
            log::info!("PresentMon attached to PID {}", pid);
        } else {
            log::info!("PresentMon not available; recording hardware sensors only");
        }

        Self::with_presentmon(session_id, pid, exe_name, presentmon)
    }

    fn with_presentmon(
        session_id: String,
        pid: u32,
        exe_name: Option<String>,
        presentmon: Option<PresentMonHandle>,
    ) -> Self {
        Self {
            session_id,
            pid,
            exe_name,
            detected_api: None,
            api_probed: false,
            presentmon,
            ticks_without_frames: 0,
            used_name_fallback: false,
            pending_batch: Vec::with_capacity(16),
            recent_frametimes_ms: VecDeque::with_capacity(300),
            recent_frametime_sum_ms: 0.0,
            all_frametimes_ms: Vec::new(),
            total_frames_seen: 0,
            total_frametime_sum_ms: 0.0,
            rng_state: 0x9e37_79b9_7f4a_7c15_u64 ^ u64::from(pid).max(1),
            fps_samples: Vec::new(),
            cpu_sum: 0.0,
            cpu_count: 0,
            cpu_max: None,
            gpu_sum: 0.0,
            gpu_count: 0,
            gpu_max: None,
            cpu_temp_max: None,
            gpu_temp_max: None,
            ram_max: None,
            game_ram_max: None,
            vram_max: None,
        }
    }

    fn next_rand(&mut self) -> u64 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.rng_state = x;
        x
    }

    fn record_frametimes(&mut self, frametimes: &[f64]) {
        for &ft in frametimes {
            self.recent_frametimes_ms.push_back(ft);
            self.recent_frametime_sum_ms += ft;
            while self.recent_frametime_sum_ms > ROLLING_WINDOW_MS
                && self.recent_frametimes_ms.len() > 10
            {
                if let Some(old) = self.recent_frametimes_ms.pop_front() {
                    self.recent_frametime_sum_ms = (self.recent_frametime_sum_ms - old).max(0.0);
                }
            }

            self.total_frames_seen += 1;
            self.total_frametime_sum_ms += ft;

            if self.all_frametimes_ms.len() < MAX_STORED_FRAMETIMES {
                self.all_frametimes_ms.push(ft);
            } else {
                // Algorithm R reservoir sampling: uniform distribution across arbitrary session lengths
                let slot = (self.next_rand() % self.total_frames_seen) as usize;
                if slot < MAX_STORED_FRAMETIMES {
                    self.all_frametimes_ms[slot] = ft;
                }
            }
        }
    }

    pub fn is_presentmon_active(&self) -> bool {
        self.presentmon
            .as_ref()
            .map(|p| p.is_alive())
            .unwrap_or(false)
    }

    pub fn graphics_api(&self) -> Option<String> {
        let pm_api = self.presentmon.as_ref().and_then(|p| p.graphics_api());
        match pm_api.as_deref() {
            Some("DXGI") => self.detected_api.clone().or(pm_api),
            Some(_) => pm_api,
            None => self.detected_api.clone(),
        }
    }

    /// Fast RTSS-style rolling 1% low FPS computed over the most recent 2 seconds of frames.
    pub fn rolling_low1_fps(&self) -> Option<f64> {
        if self.recent_frametimes_ms.len() < 10 {
            return None;
        }
        let mut slice: Vec<f64> = self.recent_frametimes_ms.iter().copied().collect();
        slice.sort_by(|a, b| b.total_cmp(a));
        let count = ((slice.len() as f64) * 0.01).ceil().max(1.0) as usize;
        let avg_ft = slice[..count.min(slice.len())].iter().sum::<f64>()
            / (count.min(slice.len()) as f64);
        if avg_ft > 0.0 {
            Some(1000.0 / avg_ft)
        } else {
            None
        }
    }

    /// Record one sample tick (called every ~1s). Returns `(fps, frametime_ms)`.
    pub fn tick(&mut self, sensors: &SensorReading, is_afk: bool) -> (Option<f64>, Option<f64>) {
        let frametimes = self
            .presentmon
            .as_ref()
            .map(|pm| pm.drain_frametimes())
            .unwrap_or_default();

        // Probe loaded graphics DLLs once when PresentMon reports generic DXGI (e.g. mid-game attach)
        if !self.api_probed {
            let is_generic = matches!(
                self.presentmon
                    .as_ref()
                    .and_then(|p| p.graphics_api())
                    .as_deref(),
                Some("DXGI") | None
            );
            if is_generic && !frametimes.is_empty() {
                self.api_probed = true;
                self.detected_api = detect_graphics_api_from_pid(self.pid);
            }
        }

        let (fps, frametime_ms) = if !frametimes.is_empty() {
            self.ticks_without_frames = 0;
            let avg_ft: f64 = frametimes.iter().sum::<f64>() / (frametimes.len() as f64);
            let fps_val = if avg_ft > 0.0 { 1000.0 / avg_ft } else { 0.0 };
            (Some(fps_val), Some(avg_ft))
        } else {
            // If --process_id yielded 0 frames after 4s (e.g. multi-process engine/Chromium GPU child),
            // automatically switch PresentMon to --process_name so FPS is captured across sibling processes.
            if self.total_frames_seen == 0 && !self.used_name_fallback && self.presentmon.is_some()
            {
                self.ticks_without_frames += 1;
                if self.ticks_without_frames >= 4 {
                    self.used_name_fallback = true;
                    if let Some(ref name) = self.exe_name {
                        log::info!(
                            "PresentMon PID yielded 0 frames; switching to --process_name {}",
                            name
                        );
                        self.presentmon = None;
                        self.presentmon = PresentMonHandle::try_spawn_name(name);
                    }
                }
            }
            (None, None)
        };

        if !is_afk {
            if let Some(f) = fps {
                self.fps_samples.push(f);
            }
            if !frametimes.is_empty() {
                self.record_frametimes(&frametimes);
            }
            if let Some(c) = sensors.cpu_usage {
                self.cpu_sum += c;
                self.cpu_count += 1;
                update_max(&mut self.cpu_max, Some(c));
            }
            if let Some(g) = sensors.gpu_usage {
                self.gpu_sum += g;
                self.gpu_count += 1;
                update_max(&mut self.gpu_max, Some(g));
            }
            update_max(&mut self.cpu_temp_max, sensors.cpu_temp);
            update_max(&mut self.gpu_temp_max, sensors.gpu_temp);
            update_max(&mut self.ram_max, sensors.ram_used_mb);
            update_max(&mut self.game_ram_max, sensors.game_ram_used_mb);
            update_max(&mut self.vram_max, sensors.vram_used_mb);
        }

        self.pending_batch.push(SampleInput {
            session_id: self.session_id.clone(),
            ts: Utc::now().to_rfc3339(),
            fps,
            frametime_ms,
            cpu_usage: sensors.cpu_usage,
            cpu_temp: sensors.cpu_temp,
            cpu_clock_mhz: sensors.cpu_clock_mhz,
            gpu_usage: sensors.gpu_usage,
            gpu_temp: sensors.gpu_temp,
            gpu_clock_mhz: sensors.gpu_clock_mhz,
            vram_used_mb: sensors.vram_used_mb,
            ram_used_mb: sensors.ram_used_mb,
            game_ram_used_mb: sensors.game_ram_used_mb,
            is_afk,
        });

        (fps, frametime_ms)
    }

    pub fn take_batch_if_ready(&mut self, min_len: usize) -> Option<Vec<SampleInput>> {
        if self.pending_batch.len() >= min_len {
            Some(std::mem::take(&mut self.pending_batch))
        } else {
            None
        }
    }

    pub fn flush_remaining(&mut self) -> Vec<SampleInput> {
        std::mem::take(&mut self.pending_batch)
    }

    /// Compute final session summary statistics including 1% low and 0.1% low FPS.
    pub fn compute_summary(&self) -> SessionStats {
        let (mut fps_avg, fps_min, fps_max, fps_low1, fps_low01) =
            compute_fps_stats(&self.all_frametimes_ms, &self.fps_samples);

        // Use exact total frametime sum across the entire session (even past reservoir cap)
        if self.total_frames_seen > 0 && self.total_frametime_sum_ms > 0.0 {
            fps_avg = Some(1000.0 * (self.total_frames_seen as f64) / self.total_frametime_sum_ms);
        }

        SessionStats {
            fps_avg,
            fps_min,
            fps_max,
            fps_low1,
            fps_low01,
            cpu_avg: if self.cpu_count > 0 {
                Some(self.cpu_sum / (self.cpu_count as f64))
            } else {
                None
            },
            cpu_max: self.cpu_max,
            gpu_avg: if self.gpu_count > 0 {
                Some(self.gpu_sum / (self.gpu_count as f64))
            } else {
                None
            },
            gpu_max: self.gpu_max,
            cpu_temp_max: self.cpu_temp_max,
            gpu_temp_max: self.gpu_temp_max,
            ram_max: self.ram_max,
            game_ram_max: self.game_ram_max,
            vram_max: self.vram_max,
        }
    }
}

/// Industry-standard FPS summary calculation from raw frametimes (ms):
/// - `1% low` = `1000 / avg(slowest 1% of frametimes)`
/// - `0.1% low` = `1000 / avg(slowest 0.1% of frametimes)`
pub fn compute_fps_stats(
    frametimes_ms: &[f64],
    per_sec_fps: &[f64],
) -> (Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>) {
    if frametimes_ms.is_empty() && per_sec_fps.is_empty() {
        return (None, None, None, None, None);
    }

    let fps_min = per_sec_fps.iter().copied().reduce(f64::min);
    let fps_max = per_sec_fps.iter().copied().reduce(f64::max);

    if frametimes_ms.is_empty() {
        let avg = per_sec_fps.iter().sum::<f64>() / (per_sec_fps.len() as f64);
        return (Some(avg), fps_min, fps_max, None, None);
    }

    let mut sorted = frametimes_ms.to_vec();
    sorted.sort_by(|a, b| b.total_cmp(a)); // descending: slowest (longest) frametimes first

    let total_ft: f64 = sorted.iter().sum();
    let fps_avg = if total_ft > 0.0 {
        Some(1000.0 * (sorted.len() as f64) / total_ft)
    } else {
        None
    };

    let low1_count = ((sorted.len() as f64) * 0.01).ceil().max(1.0) as usize;
    let low1_avg_ft = sorted[..low1_count.min(sorted.len())].iter().sum::<f64>()
        / (low1_count.min(sorted.len()) as f64);
    let fps_low1 = if low1_avg_ft > 0.0 {
        Some(1000.0 / low1_avg_ft)
    } else {
        None
    };

    let low01_count = ((sorted.len() as f64) * 0.001).ceil().max(1.0) as usize;
    let low01_avg_ft = sorted[..low01_count.min(sorted.len())].iter().sum::<f64>()
        / (low01_count.min(sorted.len()) as f64);
    let fps_low01 = if low01_avg_ft > 0.0 {
        Some(1000.0 / low01_avg_ft)
    } else {
        None
    };

    (fps_avg, fps_min, fps_max, fps_low1, fps_low01)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_avg_and_low_percentiles_accurately() {
        // 990 frames at 10ms (100 FPS) + 10 frames at 25ms (40 FPS)
        let mut fts = vec![10.0; 990];
        fts.extend(vec![25.0; 10]);
        let per_sec = vec![98.0, 100.0, 95.0];

        let (avg, min, max, low1, low01) = compute_fps_stats(&fts, &per_sec);
        assert!((avg.unwrap() - 98.52).abs() < 0.1);
        assert_eq!(min, Some(95.0));
        assert_eq!(max, Some(100.0));
        // Slowest 1% (10 frames) are all 25ms -> 40.0 FPS
        assert!((low1.unwrap() - 40.0).abs() < 0.01);
        // Slowest 0.1% (1 frame) is 25ms -> 40.0 FPS
        assert!((low01.unwrap() - 40.0).abs() < 0.01);
    }

    #[test]
    fn rolling_low1_updates_past_reservoir_cap() {
        let mut rec = SessionRecorder::with_presentmon("s1".into(), 42, None, None);
        // Fill reservoir past MAX_STORED_FRAMETIMES with 10ms (100 FPS) frames
        let chunk = vec![10.0; 60_000];
        for _ in 0..7 {
            rec.record_frametimes(&chunk);
        }
        assert_eq!(rec.all_frametimes_ms.len(), MAX_STORED_FRAMETIMES);
        assert!((rec.rolling_low1_fps().unwrap() - 100.0).abs() < 0.1);

        // Now feed 2s worth of 20ms (50 FPS) frames — rolling 1% low must update immediately to 50 FPS
        let slower = vec![20.0; 110];
        rec.record_frametimes(&slower);
        assert!((rec.rolling_low1_fps().unwrap() - 50.0).abs() < 0.1);
    }
}
