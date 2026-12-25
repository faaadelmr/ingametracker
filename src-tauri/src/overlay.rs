use crate::celebration_overlay::{BenchmarkToastFrame, CelebrationFrame, NativeCelebrationHost};
use crate::db::{BenchmarkRecord, CompletionInfo, Database};
use crate::hardware::HardwareInfo;
use crate::native_overlay::{FrametimeHistory, NativeOverlayHost, OverlayFrame};
use crate::sensors::SensorReading;
use crate::watcher::ActiveSessionSnapshot;
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

static PREVIEW_TICK: AtomicUsize = AtomicUsize::new(0);

/// Realistic 48-sample looping frametime waveform (ms) for live Preview Overlay animation.
/// Centers around ~11.1ms (~90 FPS) with occasional subtle frame pacing waves and a realistic
/// 17.4ms micro-spike so the 16.7ms (60 FPS) guide line & stutter color-coding can be previewed live.
const PREVIEW_WAVE_MS: [f64; 48] = [
    11.1, 10.9, 11.2, 11.4, 10.8, 11.0, 11.3, 12.1,
    11.2, 10.9, 10.7, 11.1, 11.5, 11.2, 10.8, 11.0,
    11.6, 13.8, 11.9, 11.0, 10.9, 11.2, 11.1, 10.8,
    11.3, 11.5, 11.0, 10.9, 11.1, 11.4, 10.7, 10.9,
    11.2, 12.4, 17.6, 13.2, 11.3, 11.0, 10.8, 11.1,
    11.4, 11.0, 10.9, 11.2, 11.1, 10.8, 11.3, 11.0,
];

pub(crate) fn build_preview_telemetry(phase: usize) -> (Vec<f64>, f64, f64, f64, f64) {
    const WINDOW: usize = 36;
    let n = PREVIEW_WAVE_MS.len();
    let mut hist = Vec::with_capacity(WINDOW);
    for i in 0..WINDOW {
        hist.push(PREVIEW_WAVE_MS[(phase + i) % n]);
    }
    let cur_ft = *hist.last().unwrap_or(&11.1);
    let cur_fps = (1000.0 / cur_ft).clamp(55.0, 110.0);
    // Gentle deterministic low-percentile variance tied to window peaks
    let peak_ft = hist.iter().copied().fold(11.1_f64, f64::max);
    let low1 = if peak_ft > 16.0 { 73.0 } else { 76.0 };
    let low01 = if peak_ft > 16.0 { 59.0 } else { 63.0 };
    (hist, cur_fps, low1, low01, cur_ft)
}

fn default_true() -> bool {
    true
}

fn default_font_family() -> String {
    "Segoe UI".to_string()
}

fn default_benchmark_duration_s() -> u32 {
    60
}

fn default_video_codec() -> String {
    "h264".to_string()
}

fn default_video_quality() -> String {
    "high".to_string()
}

fn default_video_bitrate_mbps() -> u32 {
    24
}

fn default_video_fps() -> u32 {
    60
}

fn default_opacity() -> u8 {
    100
}

pub const MIN_OVERLAY_OPACITY: u8 = 15;

pub const DEFAULT_ROW_ORDER: [&str; 10] = [
    "cpu",
    "gpu",
    "ram",
    "disk",
    "network",
    "fps",
    "bottleneck",
    "lsfg",
    "playtime",
    "graph",
];

pub fn default_row_order() -> Vec<String> {
    DEFAULT_ROW_ORDER.iter().map(|s| (*s).to_string()).collect()
}

/// Keeps valid unique row keys in the user's saved order and appends any missing keys in default order.
pub fn normalize_row_order(order: &[String]) -> Vec<String> {
    normalize_key_order(order, &DEFAULT_ROW_ORDER)
}

fn normalize_key_order(order: &[String], defaults: &[&str]) -> Vec<String> {
    let mut out = Vec::with_capacity(defaults.len());
    for key in order {
        let k = key.trim().to_ascii_lowercase();
        if defaults.contains(&k.as_str()) && !out.contains(&k) {
            out.push(k);
        }
    }
    for &def in defaults {
        if !out.iter().any(|k| k == def) {
            out.push(def.to_string());
        }
    }
    out
}

pub fn default_layout() -> String {
    "horizontal".to_string()
}

pub fn normalize_layout(layout: &str) -> String {
    match layout.trim().to_ascii_lowercase().as_str() {
        "vertical" => "vertical".to_string(),
        _ => "horizontal".to_string(),
    }
}

pub const DEFAULT_CPU_ORDER: [&str; 5] = ["usage", "temp", "clock", "power", "cores"];
pub const DEFAULT_GPU_ORDER: [&str; 5] = ["usage", "temp", "vram", "clock", "power"];
pub const DEFAULT_RAM_ORDER: [&str; 2] = ["game", "system"];
pub const DEFAULT_DISK_ORDER: [&str; 4] = ["speed", "temp", "active", "response"];
pub const DEFAULT_NETWORK_ORDER: [&str; 2] = ["down", "up"];
pub const DEFAULT_FPS_ORDER: [&str; 6] =
    ["framegen", "avg", "low1", "low01", "frametime", "latency"];
pub const DEFAULT_BOTTLENECK_ORDER: [&str; 2] = ["busy", "frametime"];
pub const DEFAULT_LSFG_ORDER: [&str; 2] = ["fps", "res"];

fn default_cpu_order() -> Vec<String> {
    DEFAULT_CPU_ORDER.iter().map(|s| (*s).to_string()).collect()
}
fn default_gpu_order() -> Vec<String> {
    DEFAULT_GPU_ORDER.iter().map(|s| (*s).to_string()).collect()
}
fn default_ram_order() -> Vec<String> {
    DEFAULT_RAM_ORDER.iter().map(|s| (*s).to_string()).collect()
}
fn default_disk_order() -> Vec<String> {
    DEFAULT_DISK_ORDER.iter().map(|s| (*s).to_string()).collect()
}
fn default_network_order() -> Vec<String> {
    DEFAULT_NETWORK_ORDER.iter().map(|s| (*s).to_string()).collect()
}
fn default_fps_order() -> Vec<String> {
    DEFAULT_FPS_ORDER.iter().map(|s| (*s).to_string()).collect()
}
fn default_bottleneck_order() -> Vec<String> {
    DEFAULT_BOTTLENECK_ORDER.iter().map(|s| (*s).to_string()).collect()
}
fn default_lsfg_order() -> Vec<String> {
    DEFAULT_LSFG_ORDER.iter().map(|s| (*s).to_string()).collect()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MetricOrders {
    #[serde(default = "default_cpu_order")]
    pub cpu: Vec<String>,
    #[serde(default = "default_gpu_order")]
    pub gpu: Vec<String>,
    #[serde(default = "default_ram_order")]
    pub ram: Vec<String>,
    #[serde(default = "default_disk_order")]
    pub disk: Vec<String>,
    #[serde(default = "default_network_order")]
    pub network: Vec<String>,
    #[serde(default = "default_fps_order")]
    pub fps: Vec<String>,
    #[serde(default = "default_bottleneck_order")]
    pub bottleneck: Vec<String>,
    #[serde(default = "default_lsfg_order")]
    pub lsfg: Vec<String>,
}

impl Default for MetricOrders {
    fn default() -> Self {
        Self {
            cpu: default_cpu_order(),
            gpu: default_gpu_order(),
            ram: default_ram_order(),
            disk: default_disk_order(),
            network: default_network_order(),
            fps: default_fps_order(),
            bottleneck: default_bottleneck_order(),
            lsfg: default_lsfg_order(),
        }
    }
}

impl MetricOrders {
    pub fn normalized(&self) -> Self {
        let mut cpu = normalize_key_order(&self.cpu, &DEFAULT_CPU_ORDER);
        if let Some(pos) = cpu.iter().position(|k| k == "cores") {
            let c = cpu.remove(pos);
            cpu.push(c);
        }
        Self {
            cpu,
            gpu: normalize_key_order(&self.gpu, &DEFAULT_GPU_ORDER),
            ram: normalize_key_order(&self.ram, &DEFAULT_RAM_ORDER),
            disk: normalize_key_order(&self.disk, &DEFAULT_DISK_ORDER),
            network: normalize_key_order(&self.network, &DEFAULT_NETWORK_ORDER),
            fps: normalize_key_order(&self.fps, &DEFAULT_FPS_ORDER),
            bottleneck: normalize_key_order(&self.bottleneck, &DEFAULT_BOTTLENECK_ORDER),
            lsfg: normalize_key_order(&self.lsfg, &DEFAULT_LSFG_ORDER),
        }
    }
}

pub const DEFAULT_FPS_VERTICAL_KEYS: [&str; 7] =
    ["fps", "framegen", "avg", "low1", "low01", "frametime", "latency"];

fn make_rows(rows: &[&[&str]]) -> Vec<Vec<String>> {
    rows.iter()
        .map(|r| r.iter().map(|s| (*s).to_string()).collect())
        .collect()
}

pub const MAX_VERTICAL_ROW_ITEMS: usize = 3;

fn normalize_vertical_rows(
    rows: &[Vec<String>],
    valid_keys: &[&str],
    default_rows: &[&[&str]],
    solo_keys: &[&str],
) -> Vec<Vec<String>> {
    let mut seen: Vec<String> = Vec::with_capacity(valid_keys.len());
    let mut out: Vec<Vec<String>> = Vec::new();
    for row in rows {
        let mut clean_row = Vec::new();
        let mut saw_solo: Vec<String> = Vec::new();
        for raw in row {
            let k = raw.trim().to_ascii_lowercase();
            if valid_keys.contains(&k.as_str()) && !seen.contains(&k) {
                seen.push(k.clone());
                if solo_keys.contains(&k.as_str()) {
                    saw_solo.push(k);
                } else {
                    clean_row.push(k);
                }
            }
        }
        for chunk in clean_row.chunks(MAX_VERTICAL_ROW_ITEMS) {
            out.push(chunk.to_vec());
        }
        for s in saw_solo {
            out.push(vec![s]);
        }
    }
    if out.is_empty() {
        return make_rows(default_rows);
    }
    for &def in valid_keys {
        if !seen.iter().any(|k| k == def) {
            seen.push(def.to_string());
            out.push(vec![def.to_string()]);
        }
    }
    out
}

fn default_v_cpu() -> Vec<Vec<String>> {
    make_rows(&[&["usage", "temp"], &["clock"], &["power"], &["cores"]])
}
fn default_v_gpu() -> Vec<Vec<String>> {
    make_rows(&[&["usage", "temp"], &["vram", "clock"], &["power"]])
}
fn default_v_ram() -> Vec<Vec<String>> {
    make_rows(&[&["game", "system"]])
}
fn default_v_disk() -> Vec<Vec<String>> {
    make_rows(&[&["speed", "temp"], &["active", "response"]])
}
fn default_v_network() -> Vec<Vec<String>> {
    make_rows(&[&["down", "up"]])
}
fn default_v_fps() -> Vec<Vec<String>> {
    make_rows(&[&["fps", "framegen", "frametime"], &["avg", "low1", "low01"], &["latency"]])
}
fn default_v_bottleneck() -> Vec<Vec<String>> {
    make_rows(&[&["busy", "frametime"]])
}
fn default_v_lsfg() -> Vec<Vec<String>> {
    make_rows(&[&["fps", "res"]])
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VerticalGroups {
    #[serde(default = "default_v_cpu")]
    pub cpu: Vec<Vec<String>>,
    #[serde(default = "default_v_gpu")]
    pub gpu: Vec<Vec<String>>,
    #[serde(default = "default_v_ram")]
    pub ram: Vec<Vec<String>>,
    #[serde(default = "default_v_disk")]
    pub disk: Vec<Vec<String>>,
    #[serde(default = "default_v_network")]
    pub network: Vec<Vec<String>>,
    #[serde(default = "default_v_fps")]
    pub fps: Vec<Vec<String>>,
    #[serde(default = "default_v_bottleneck")]
    pub bottleneck: Vec<Vec<String>>,
    #[serde(default = "default_v_lsfg")]
    pub lsfg: Vec<Vec<String>>,
}

impl Default for VerticalGroups {
    fn default() -> Self {
        Self {
            cpu: default_v_cpu(),
            gpu: default_v_gpu(),
            ram: default_v_ram(),
            disk: default_v_disk(),
            network: default_v_network(),
            fps: default_v_fps(),
            bottleneck: default_v_bottleneck(),
            lsfg: default_v_lsfg(),
        }
    }
}

impl VerticalGroups {
    pub fn normalized(&self) -> Self {
        Self {
            cpu: normalize_vertical_rows(
                &self.cpu,
                &DEFAULT_CPU_ORDER,
                &[&["usage", "temp"], &["clock"], &["power"], &["cores"]],
                &["cores"],
            ),
            gpu: normalize_vertical_rows(
                &self.gpu,
                &DEFAULT_GPU_ORDER,
                &[&["usage", "temp"], &["vram", "clock"], &["power"]],
                &[],
            ),
            ram: normalize_vertical_rows(
                &self.ram,
                &DEFAULT_RAM_ORDER,
                &[&["game", "system"]],
                &[],
            ),
            disk: normalize_vertical_rows(
                &self.disk,
                &DEFAULT_DISK_ORDER,
                &[&["speed"], &["active", "response"]],
                &[],
            ),
            network: normalize_vertical_rows(
                &self.network,
                &DEFAULT_NETWORK_ORDER,
                &[&["down", "up"]],
                &[],
            ),
            fps: normalize_vertical_rows(
                &self.fps,
                &DEFAULT_FPS_VERTICAL_KEYS,
                &[&["fps", "framegen", "frametime"], &["avg", "low1", "low01"], &["latency"]],
                &[],
            ),
            bottleneck: normalize_vertical_rows(
                &self.bottleneck,
                &DEFAULT_BOTTLENECK_ORDER,
                &[&["busy", "frametime"]],
                &[],
            ),
            lsfg: normalize_vertical_rows(
                &self.lsfg,
                &DEFAULT_LSFG_ORDER,
                &[&["fps", "res"]],
                &[],
            ),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayConfig {
    pub enabled: bool,
    pub position: String, // "top-left" | "top-right" | "bottom-left" | "bottom-right"
    pub offset_x: i32,
    pub offset_y: i32,
    pub font_size: u32,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_opacity")]
    pub opacity: u8,
    pub show_background: bool,
    pub show_frametime_graph: bool,
    pub playtime_mode: String,  // "both" | "today" | "all_time" | "off"
    pub playtime_scope: String, // "game" | "all"
    pub custom_gpu_label: String,
    pub custom_cpu_label: String,
    pub show_gpu: bool,
    #[serde(default = "default_true")]
    pub show_gpu_usage: bool,
    #[serde(default = "default_true")]
    pub show_gpu_temp: bool,
    #[serde(default = "default_true")]
    pub show_gpu_vram: bool,
    #[serde(default = "default_true")]
    pub show_gpu_clock: bool,
    #[serde(default = "default_true")]
    pub show_gpu_power: bool,
    pub show_cpu: bool,
    #[serde(default = "default_true")]
    pub show_cpu_usage: bool,
    #[serde(default = "default_true")]
    pub show_cpu_temp: bool,
    #[serde(default = "default_true")]
    pub show_cpu_clock: bool,
    #[serde(default = "default_true")]
    pub show_cpu_power: bool,
    #[serde(default)]
    pub show_cpu_cores: bool,
    pub show_ram: bool,
    #[serde(default = "default_true")]
    pub show_ram_game: bool,
    #[serde(default = "default_true")]
    pub show_ram_system: bool,
    #[serde(default)]
    pub show_disk: bool,
    #[serde(default = "default_true")]
    pub show_disk_speed: bool,
    #[serde(default = "default_true")]
    pub show_disk_active: bool,
    #[serde(default)]
    pub show_disk_response: bool,
    #[serde(default = "default_true")]
    pub show_disk_temp: bool,
    #[serde(default)]
    pub show_network: bool,
    #[serde(default = "default_true")]
    pub show_net_down: bool,
    #[serde(default = "default_true")]
    pub show_net_up: bool,
    #[serde(default = "default_row_order")]
    pub row_order: Vec<String>,
    #[serde(default)]
    pub vertical_row_order: Vec<String>,
    #[serde(default = "default_layout")]
    pub layout: String, // "horizontal" | "vertical" (extensible for future layouts)
    #[serde(default)]
    pub metric_orders: MetricOrders,
    #[serde(default)]
    pub vertical_groups: VerticalGroups,
    pub show_fps: bool,
    #[serde(default = "default_true")]
    pub show_fps_framegen: bool,
    #[serde(default = "default_true")]
    pub show_fps_avg: bool,
    #[serde(default = "default_true")]
    pub show_fps_low1: bool,
    #[serde(default = "default_true")]
    pub show_fps_low01: bool,
    #[serde(default = "default_true")]
    pub show_fps_frametime: bool,
    #[serde(default)]
    pub show_fps_latency: bool,
    #[serde(default)]
    pub show_bottleneck: bool,
    #[serde(default = "default_true")]
    pub show_bottleneck_busy: bool,
    #[serde(default = "default_true")]
    pub show_bottleneck_frametime: bool,
    #[serde(default = "default_true")]
    pub show_lsfg: bool,
    #[serde(default = "default_true")]
    pub show_lsfg_fps: bool,
    #[serde(default = "default_true")]
    pub show_lsfg_res: bool,
    #[serde(default = "default_benchmark_duration_s")]
    pub benchmark_duration_s: u32,
    #[serde(default)]
    pub hide_overlay_during_benchmark: bool,
    #[serde(default)]
    pub record_benchmark_video: bool,
    #[serde(default = "default_video_codec")]
    pub benchmark_video_codec: String,
    #[serde(default = "default_video_quality")]
    pub benchmark_video_quality: String,
    #[serde(default = "default_video_bitrate_mbps")]
    pub benchmark_video_bitrate_mbps: u32,
    #[serde(default = "default_video_fps")]
    pub benchmark_video_fps: u32,
    #[serde(default)]
    pub benchmark_video_dir: String,
}

impl Default for OverlayConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            position: "top-left".to_string(),
            offset_x: 16,
            offset_y: 16,
            font_size: 13,
            font_family: default_font_family(),
            opacity: default_opacity(),
            show_background: true,
            show_frametime_graph: true,
            playtime_mode: "both".to_string(),
            playtime_scope: "game".to_string(),
            custom_gpu_label: String::new(),
            custom_cpu_label: String::new(),
            show_gpu: true,
            show_gpu_usage: true,
            show_gpu_temp: true,
            show_gpu_vram: true,
            show_gpu_clock: true,
            show_gpu_power: true,
            show_cpu: true,
            show_cpu_usage: true,
            show_cpu_temp: true,
            show_cpu_clock: true,
            show_cpu_power: true,
            show_cpu_cores: false,
            show_ram: true,
            show_ram_game: true,
            show_ram_system: true,
            show_disk: false,
            show_disk_speed: true,
            show_disk_active: true,
            show_disk_response: false,
            show_disk_temp: true,
            show_network: false,
            show_net_down: true,
            show_net_up: true,
            row_order: default_row_order(),
            vertical_row_order: default_row_order(),
            layout: default_layout(),
            metric_orders: MetricOrders::default(),
            vertical_groups: VerticalGroups::default(),
            show_fps: true,
            show_fps_framegen: true,
            show_fps_avg: true,
            show_fps_low1: true,
            show_fps_low01: true,
            show_fps_frametime: true,
            show_fps_latency: false,
            show_bottleneck: false,
            show_bottleneck_busy: true,
            show_bottleneck_frametime: true,
            show_lsfg: true,
            show_lsfg_fps: true,
            show_lsfg_res: true,
            benchmark_duration_s: default_benchmark_duration_s(),
            hide_overlay_during_benchmark: false,
            record_benchmark_video: false,
            benchmark_video_codec: default_video_codec(),
            benchmark_video_quality: default_video_quality(),
            benchmark_video_bitrate_mbps: default_video_bitrate_mbps(),
            benchmark_video_fps: default_video_fps(),
            benchmark_video_dir: String::new(),
        }
    }
}

pub struct OverlayState {
    pub user_hidden: Mutex<bool>,
    pub preview_mode: Mutex<bool>,
    pub hw: Mutex<HardwareInfo>,
    pub ft_history: Mutex<FrametimeHistory>,
    pub last_frame: Mutex<Option<OverlayFrame>>,
    pub host: NativeOverlayHost,
    pub celebration_host: NativeCelebrationHost,
}

impl OverlayState {
    pub fn new(hw: HardwareInfo) -> Self {
        Self {
            user_hidden: Mutex::new(false),
            preview_mode: Mutex::new(false),
            hw: Mutex::new(hw),
            ft_history: Mutex::new(FrametimeHistory::default()),
            last_frame: Mutex::new(None),
            host: NativeOverlayHost::new(),
            celebration_host: NativeCelebrationHost::new(),
        }
    }

    pub fn is_user_hidden(&self) -> bool {
        self.user_hidden.lock().map(|g| *g).unwrap_or(false)
    }

    pub fn set_user_hidden(&self, val: bool) {
        if let Ok(mut g) = self.user_hidden.lock() {
            *g = val;
        }
    }

    pub fn is_preview(&self) -> bool {
        self.preview_mode.lock().map(|g| *g).unwrap_or(false)
    }

    pub fn set_preview(&self, val: bool) {
        if let Ok(mut g) = self.preview_mode.lock() {
            *g = val;
        }
    }

    pub fn update_hw(&self, hw: HardwareInfo) {
        if let Ok(mut g) = self.hw.lock() {
            *g = hw;
        }
    }

    pub fn clear_frametime_history(&self) {
        if let Ok(mut g) = self.ft_history.lock() {
            g.clear();
        }
    }
}

impl OverlayConfig {
    /// Returns the normalized row order for the currently active layout (`horizontal` vs `vertical`),
    /// preserving independent arrangements for each layout.
    pub fn active_row_order(&self) -> Vec<String> {
        if self.layout.eq_ignore_ascii_case("vertical") && !self.vertical_row_order.is_empty() {
            normalize_row_order(&self.vertical_row_order)
        } else {
            normalize_row_order(&self.row_order)
        }
    }
}

pub fn load_config(db: &Database) -> OverlayConfig {
    let mut cfg = db
        .get_setting_raw("overlay_config")
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<OverlayConfig>(&raw).ok())
        .unwrap_or_default();
    cfg.opacity = cfg.opacity.clamp(MIN_OVERLAY_OPACITY, 100);
    cfg.row_order = normalize_row_order(&cfg.row_order);
    cfg.vertical_row_order = if cfg.vertical_row_order.is_empty() {
        cfg.row_order.clone()
    } else {
        normalize_row_order(&cfg.vertical_row_order)
    };
    cfg.layout = normalize_layout(&cfg.layout);
    cfg.metric_orders = cfg.metric_orders.normalized();
    cfg.vertical_groups = cfg.vertical_groups.normalized();
    cfg
}

pub fn save_config(db: &Database, cfg: &OverlayConfig) -> Result<(), String> {
    let mut normalized = cfg.clone();
    normalized.opacity = normalized.opacity.clamp(MIN_OVERLAY_OPACITY, 100);
    normalized.row_order = normalize_row_order(&normalized.row_order);
    normalized.vertical_row_order = if normalized.vertical_row_order.is_empty() {
        normalized.row_order.clone()
    } else {
        normalize_row_order(&normalized.vertical_row_order)
    };
    normalized.layout = normalize_layout(&normalized.layout);
    normalized.metric_orders = normalized.metric_orders.normalized();
    normalized.vertical_groups = normalized.vertical_groups.normalized();
    let json = serde_json::to_string(&normalized).map_err(|e| e.to_string())?;
    db.set_setting_raw("overlay_config", &json)
        .map_err(|e| e.to_string())
}

pub fn configure_overlay_window(app: &AppHandle, cfg: &OverlayConfig) {
    let state = app.state::<OverlayState>();
    let updated = state.last_frame.lock().ok().and_then(|mut last| {
        if let Some(ref mut frame) = *last {
            frame.config = cfg.clone();
            Some(frame.clone())
        } else {
            None
        }
    });
    if let Some(frame) = updated {
        if state.host.is_visible() {
            state.host.render(frame);
        }
    }
}

pub fn set_overlay_visible(app: &AppHandle, visible: bool) {
    let state = app.state::<OverlayState>();
    if visible {
        let frame_opt = state.last_frame.lock().ok().and_then(|mut last| {
            if let Some(ref mut frame) = *last {
                frame.visible = true;
                Some(frame.clone())
            } else {
                None
            }
        });
        if let Some(frame) = frame_opt {
            state.host.render(frame);
        }
    } else {
        state.host.hide();
    }
}

/// Push a live in-game session frame directly to the native Win32 overlay (0 WebView2 overhead).
pub fn render_session_frame(
    app: &AppHandle,
    cfg: &OverlayConfig,
    snap: &ActiveSessionSnapshot,
    visible: bool,
    target_rect: Option<(i32, i32, i32, i32)>,
    target_hwnd: Option<isize>,
) {
    let state = app.state::<OverlayState>();
    let hw = state.hw.lock().map(|g| g.clone()).unwrap_or_else(|_| crate::hardware::detect_hardware());
    let ft_hist = if let Ok(mut h) = state.ft_history.lock() {
        if let Some(ft) = snap.live_frametime_ms {
            h.push(ft);
        }
        h.snapshot()
    } else {
        Vec::new()
    };

    let (today_s, all_time_s) = if cfg.playtime_scope == "all" {
        (snap.global_today_playtime_s, snap.global_all_time_playtime_s)
    } else {
        (snap.today_playtime_s, snap.all_time_playtime_s)
    };

    let frame = OverlayFrame {
        visible,
        config: cfg.clone(),
        hw,
        game_name: snap.game_name.clone(),
        fps: snap.live_fps,
        fps_avg: snap.live_fps_avg,
        fps_low1: snap.live_fps_low1,
        fps_low01: snap.live_fps_low01,
        frametime_ms: snap.live_frametime_ms,
        gpu_busy_ms: snap.live_gpu_busy_ms,
        display_latency_ms: snap.live_display_latency_ms,
        graphics_api: snap.live_graphics_api.clone(),
        base_fps: snap.live_base_fps,
        framegen_tech: snap.live_framegen_tech.clone(),
        lsfg_active: snap.lsfg_active,
        lsfg_output_fps: snap.lsfg_output_fps,
        lsfg_multiplier: snap.lsfg_multiplier,
        lsfg_resolution: snap.lsfg_resolution.clone(),
        benchmark_remaining_s: snap.benchmark_remaining_s,
        frametime_history: ft_hist,
        sensors: snap.live_sensors.clone(),
        today_s,
        all_time_s,
        target_rect,
        target_hwnd,
        is_preview: false,
        preview_phase: 0,
    };

    if let Ok(mut last) = state.last_frame.lock() {
        *last = Some(frame.clone());
    }
    if visible {
        state.host.render(frame);
    } else {
        state.host.hide();
    }
}

/// Push a live preview frame (using real current hardware sensors + rolling frametime waveform)
/// when user toggles Preview Overlay.
pub fn render_preview_frame(
    app: &AppHandle,
    cfg: &OverlayConfig,
    sensors: SensorReading,
    today_s: i64,
    all_time_s: i64,
) {
    let state = app.state::<OverlayState>();
    let hw = state.hw.lock().map(|g| g.clone()).unwrap_or_else(|_| crate::hardware::detect_hardware());

    let phase = PREVIEW_TICK.fetch_add(1, Ordering::Relaxed);
    let (preview_hist, cur_fps, low1, low01, cur_ft) = build_preview_telemetry(phase);

    let frame = OverlayFrame {
        visible: true,
        config: cfg.clone(),
        hw,
        game_name: "IGT Preview".to_string(),
        fps: Some(cur_fps),
        fps_avg: Some(88.0),
        fps_low1: Some(low1),
        fps_low01: Some(low01),
        frametime_ms: Some(cur_ft),
        gpu_busy_ms: Some(8.4),
        display_latency_ms: Some(18.2),
        graphics_api: Some("D3D12".to_string()),
        base_fps: Some((cur_fps * 0.5).round()),
        framegen_tech: Some("DLSS".to_string()),
        lsfg_active: true,
        lsfg_output_fps: Some(120.0),
        lsfg_multiplier: Some(2.0),
        lsfg_resolution: Some("720p→1080p".to_string()),
        benchmark_remaining_s: None,
        frametime_history: preview_hist,
        sensors,
        today_s,
        all_time_s,
        target_rect: None,
        target_hwnd: None,
        is_preview: true,
        preview_phase: phase as u32,
    };

    if let Ok(mut last) = state.last_frame.lock() {
        *last = Some(frame.clone());
    }
    state.host.render(frame);
}

pub fn toggle_overlay_hotkey(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    let db = app.state::<Database>();
    let cfg = load_config(&db);
    if !cfg.enabled {
        return;
    }

    if state.host.is_visible() {
        state.set_user_hidden(true);
        state.host.hide();
    } else {
        state.set_user_hidden(false);
        set_overlay_visible(app, true);
    }
}

pub fn toggle_opacity_slider_hotkey(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    if state.host.is_visible() {
        state.host.toggle_opacity_slider();
    }
}

fn format_playtime_short(seconds: i64) -> String {
    if seconds <= 0 {
        return "0M".to_string();
    }
    let h = seconds / 3600;
    let m = (seconds % 3600) / 60;
    let s = seconds % 60;
    if h > 0 {
        format!("{}H {:02}M", h, m)
    } else if m > 0 {
        format!("{}M {:02}S", m, s)
    } else {
        format!("{}S", s)
    }
}

fn format_date_short(iso: Option<&str>) -> String {
    let Some(raw) = iso else {
        return Local::now().format("%d %b %Y").to_string();
    };
    DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.with_timezone(&Local).format("%d %b %Y").to_string())
        .unwrap_or_else(|_| raw.chars().take(10).collect())
}

pub fn show_celebration(app: &AppHandle, _cfg: &OverlayConfig, info: &CompletionInfo, is_preview: bool) {
    let state = app.state::<OverlayState>();
    let end_iso = info
        .completed_at
        .clone()
        .unwrap_or_else(|| Utc::now().to_rfc3339());
    let start_iso = info
        .first_played_at
        .clone()
        .unwrap_or_else(|| end_iso.clone());

    let started_label = format_date_short(Some(&start_iso));
    let finished_label = format_date_short(Some(&end_iso));
    let journey_days = match (
        DateTime::parse_from_rfc3339(&start_iso),
        DateTime::parse_from_rfc3339(&end_iso),
    ) {
        (Ok(s), Ok(e)) => {
            let s_date = s.with_timezone(&Local).date_naive();
            let e_date = e.with_timezone(&Local).date_naive();
            (e_date.signed_duration_since(s_date).num_days() + 1).max(1)
        }
        _ => 1,
    };

    let frame = CelebrationFrame {
        game_name: info.game_name.clone(),
        total_playtime_label: format_playtime_short(info.total_playtime_s),
        sessions_count: info.sessions_count.max(1),
        started_label,
        finished_label,
        journey_days,
        is_preview,
    };
    state.celebration_host.show(frame);
}

pub fn hide_celebration(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    state.celebration_host.hide();
}

pub fn show_benchmark_toast(app: &AppHandle, rec: &BenchmarkRecord) {
    let state = app.state::<OverlayState>();
    let fmt1 = |v: Option<f64>| v.map(|x| format!("{:.1}", x)).unwrap_or_else(|| "--".to_string());
    let fmt_hw = |temp: Option<f64>, power: Option<f64>| -> String {
        match (temp, power) {
            (Some(t), Some(w)) if w >= 0.5 => {
                format!("{}°C \u{00B7} {}W", t.round() as i64, w.round() as i64)
            }
            (Some(t), _) => format!("{}°C", t.round() as i64),
            (None, Some(w)) if w >= 0.5 => format!("{}W", w.round() as i64),
            _ => "--".to_string(),
        }
    };
    let vram_summary = rec
        .vram_max_mb
        .map(|v| format!("{} MB", v.round() as i64))
        .unwrap_or_else(|| "--".to_string());

    state.celebration_host.show_benchmark(BenchmarkToastFrame {
        game_name: rec.game_name.clone(),
        duration_s: rec.duration_s,
        graphics_api: rec.graphics_api.clone(),
        fps_avg: fmt1(rec.fps_avg),
        fps_low1: fmt1(rec.fps_low1),
        fps_low01: fmt1(rec.fps_low01),
        cpu_summary: fmt_hw(rec.cpu_temp_max, rec.cpu_power_avg),
        gpu_summary: fmt_hw(rec.gpu_temp_max, rec.gpu_power_avg),
        vram_summary,
        has_video: rec.video_path.is_some(),
    });
}

/// Global hotkey `Ctrl+Shift+C`: displays the Ancient Scroll celebration overlay over the currently
/// running game (e.g. during credits) with live total playtime & start->end dates without forcing
/// the game's Completed badge in Library (user toggles Completed manually in Library).
pub fn trigger_celebration_hotkey(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    if state.celebration_host.is_visible() {
        state.celebration_host.hide();
        return;
    }

    let ws = app.state::<std::sync::Arc<crate::watcher::WatcherState>>();
    let Some(snap) = ws.get_active() else {
        return;
    };

    let db = app.state::<Database>();
    let cfg = load_config(&db);
    if let Ok(mut info) = db.get_game_completion_info(&snap.game_id) {
        // Include the active ongoing session's playtime right up to the credit scene
        info.total_playtime_s = snap.all_time_playtime_s.max(info.total_playtime_s);
        if info.first_played_at.is_none() {
            info.first_played_at = Some(snap.started_at.clone());
        }
        info.completed_at = Some(Utc::now().to_rfc3339());
        show_celebration(app, &cfg, &info, false);
    }
}

pub fn shutdown_overlay(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    state.host.shutdown();
    state.celebration_host.shutdown();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_telemetry_rolls_smoothly_across_ticks() {
        let (h0, fps0, _, _, _) = build_preview_telemetry(0);
        let (h1, fps1, _, _, _) = build_preview_telemetry(1);
        assert_eq!(h0.len(), 36);
        assert_eq!(h1.len(), 36);
        assert_ne!(h0, h1);
        assert!((55.0..=110.0).contains(&fps0));
        assert!((55.0..=110.0).contains(&fps1));
    }
}
