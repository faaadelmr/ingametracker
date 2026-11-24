use crate::celebration_overlay::{CelebrationFrame, NativeCelebrationHost};
use crate::db::{CompletionInfo, Database};
use crate::hardware::HardwareInfo;
use crate::native_overlay::{FrametimeHistory, NativeOverlayHost, OverlayFrame};
use crate::sensors::SensorReading;
use crate::watcher::ActiveSessionSnapshot;
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

fn default_true() -> bool {
    true
}

fn default_font_family() -> String {
    "Segoe UI".to_string()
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
    pub show_cpu: bool,
    #[serde(default = "default_true")]
    pub show_cpu_usage: bool,
    #[serde(default = "default_true")]
    pub show_cpu_temp: bool,
    #[serde(default = "default_true")]
    pub show_cpu_clock: bool,
    #[serde(default)]
    pub show_cpu_cores: bool,
    pub show_ram: bool,
    #[serde(default = "default_true")]
    pub show_ram_game: bool,
    #[serde(default = "default_true")]
    pub show_ram_system: bool,
    pub show_fps: bool,
    #[serde(default = "default_true")]
    pub show_fps_low1: bool,
    #[serde(default = "default_true")]
    pub show_fps_frametime: bool,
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
            show_cpu: true,
            show_cpu_usage: true,
            show_cpu_temp: true,
            show_cpu_clock: true,
            show_cpu_cores: false,
            show_ram: true,
            show_ram_game: true,
            show_ram_system: true,
            show_fps: true,
            show_fps_low1: true,
            show_fps_frametime: true,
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

pub fn load_config(db: &Database) -> OverlayConfig {
    db.get_setting_raw("overlay_config")
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<OverlayConfig>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_config(db: &Database, cfg: &OverlayConfig) -> Result<(), String> {
    let json = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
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
        fps_low1: snap.live_fps_low1,
        frametime_ms: snap.live_frametime_ms,
        graphics_api: snap.live_graphics_api.clone(),
        frametime_history: ft_hist,
        sensors: snap.live_sensors.clone(),
        today_s,
        all_time_s,
        target_rect,
        target_hwnd,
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

/// Push a live preview frame (using real current hardware sensors) when user toggles Preview Overlay.
pub fn render_preview_frame(
    app: &AppHandle,
    cfg: &OverlayConfig,
    sensors: SensorReading,
    today_s: i64,
    all_time_s: i64,
) {
    let state = app.state::<OverlayState>();
    let hw = state.hw.lock().map(|g| g.clone()).unwrap_or_else(|_| crate::hardware::detect_hardware());

    // Synthetic smooth sparkline for preview
    let preview_hist = vec![
        11.2, 11.0, 11.4, 10.8, 11.1, 12.6, 11.0, 10.9, 11.3, 11.1, 10.7, 11.5, 11.2, 10.9,
        11.0, 13.4, 11.1, 10.8, 11.2, 11.0, 10.9, 11.1, 11.3, 10.8, 11.0, 11.1,
    ];

    let frame = OverlayFrame {
        visible: true,
        config: cfg.clone(),
        hw,
        game_name: "IGT Preview".to_string(),
        fps: Some(90.0),
        fps_low1: Some(74.0),
        frametime_ms: Some(11.1),
        graphics_api: Some("D3D12".to_string()),
        frametime_history: preview_hist,
        sensors,
        today_s,
        all_time_s,
        target_rect: None,
        target_hwnd: None,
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

/// Global hotkey `Ctrl+Shift+C`: marks the currently running game as Completed and displays
/// the celebration overlay over the game (e.g. during credits) with live total playtime & start->end dates.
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
    if let Ok(mut info) = db.set_game_completed(&snap.game_id, true) {
        // Include the active ongoing session's playtime right up to the credit scene
        info.total_playtime_s = snap.all_time_playtime_s.max(info.total_playtime_s);
        if info.first_played_at.is_none() {
            info.first_played_at = Some(snap.started_at.clone());
        }
        show_celebration(app, &cfg, &info, false);
    }
}

pub fn shutdown_overlay(app: &AppHandle) {
    let state = app.state::<OverlayState>();
    state.host.shutdown();
    state.celebration_host.shutdown();
}
