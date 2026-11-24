use crate::hardware::HardwareInfo;
use crate::overlay::OverlayConfig;
use crate::sensors::SensorReading;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::{Arc, Mutex};

/// Complete snapshot rendered by the native Win32 layered overlay window (0 WebView2 processes).
#[derive(Debug, Clone)]
pub struct OverlayFrame {
    pub visible: bool,
    pub config: OverlayConfig,
    pub hw: HardwareInfo,
    pub game_name: String,
    pub fps: Option<f64>,
    pub fps_low1: Option<f64>,
    pub frametime_ms: Option<f64>,
    pub graphics_api: Option<String>,
    pub frametime_history: Vec<f64>,
    pub sensors: SensorReading,
    pub today_s: i64,
    pub all_time_s: i64,
    /// Inner client rectangle `(left, top, right, bottom)` of the active game window in screen coords.
    /// Falls back to the primary monitor rect when `None` (e.g. Preview mode).
    pub target_rect: Option<(i32, i32, i32, i32)>,
    /// Raw HWND of the active game window for smooth 60 Hz position tracking without repainting.
    pub target_hwnd: Option<isize>,
}

#[cfg(windows)]
mod win32_impl {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        ClientToScreen, CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject,
        GdiFlush, GetTextExtentPoint32W, SelectObject, SetBkMode, SetTextColor, TextOutW,
        AC_SRC_ALPHA, AC_SRC_OVER, ANTIALIASED_QUALITY, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        BLENDFUNCTION, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DIB_RGB_COLORS, FW_BOLD, FW_SEMIBOLD,
        HDC, OUT_DEFAULT_PRECIS, TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect,
        GetForegroundWindow, GetMessageW, GetSystemMetrics, KillTimer, PostMessageW,
        RegisterClassExW, SetTimer, SetWindowPos, ShowWindow, TranslateMessage,
        UpdateLayeredWindow, CS_HREDRAW, CS_VREDRAW, HWND_TOPMOST, MSG, SM_CXSCREEN, SM_CYSCREEN,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WM_APP,
        WM_DESTROY, WM_TIMER, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const WM_APP_RENDER: u32 = WM_APP + 1;
    const WM_APP_HIDE: u32 = WM_APP + 2;
    const WM_APP_SHUTDOWN: u32 = WM_APP + 3;
    const TIMER_TRACK_POS: usize = 1;

    pub struct NativeOverlayHost {
        hwnd_raw: Arc<AtomicIsize>,
        pending: Arc<Mutex<Option<OverlayFrame>>>,
        visible: Arc<std::sync::atomic::AtomicBool>,
    }

    impl NativeOverlayHost {
        pub fn new() -> Self {
            let hwnd_raw = Arc::new(AtomicIsize::new(0));
            let pending: Arc<Mutex<Option<OverlayFrame>>> = Arc::new(Mutex::new(None));
            let visible = Arc::new(std::sync::atomic::AtomicBool::new(false));

            let hwnd_clone = Arc::clone(&hwnd_raw);
            let pending_clone = Arc::clone(&pending);
            let visible_clone = Arc::clone(&visible);

            let _ = std::thread::Builder::new()
                .name("igt-native-overlay".to_string())
                .spawn(move || {
                    run_overlay_loop(hwnd_clone, pending_clone, visible_clone);
                });

            Self {
                hwnd_raw,
                pending,
                visible,
            }
        }

        pub fn render(&self, frame: OverlayFrame) {
            let show = frame.visible;
            if let Ok(mut guard) = self.pending.lock() {
                *guard = Some(frame);
            }
            let raw = self.hwnd_raw.load(Ordering::Acquire);
            if raw != 0 {
                let hwnd = HWND(raw as *mut std::ffi::c_void);
                let msg = if show { WM_APP_RENDER } else { WM_APP_HIDE };
                unsafe {
                    let _ = PostMessageW(Some(hwnd), msg, WPARAM(0), LPARAM(0));
                }
            }
        }

        pub fn hide(&self) {
            self.visible.store(false, Ordering::Release);
            let raw = self.hwnd_raw.load(Ordering::Acquire);
            if raw != 0 {
                let hwnd = HWND(raw as *mut std::ffi::c_void);
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_APP_HIDE, WPARAM(0), LPARAM(0));
                }
            }
        }

        pub fn is_visible(&self) -> bool {
            self.visible.load(Ordering::Acquire)
        }

        pub fn shutdown(&self) {
            let raw = self.hwnd_raw.load(Ordering::Acquire);
            if raw != 0 {
                let hwnd = HWND(raw as *mut std::ffi::c_void);
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_APP_SHUTDOWN, WPARAM(0), LPARAM(0));
                }
            }
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_DESTROY => LRESULT(0),
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn run_overlay_loop(
        hwnd_raw: Arc<AtomicIsize>,
        pending: Arc<Mutex<Option<OverlayFrame>>>,
        visible: Arc<std::sync::atomic::AtomicBool>,
    ) {
        unsafe {
            let hmodule = match GetModuleHandleW(None) {
                Ok(m) => m,
                Err(_) => return,
            };
            let hinst = HINSTANCE(hmodule.0);
            let class_name = w!("IGTNativeOverlayWnd");

            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinst,
                lpszClassName: class_name,
                ..Default::default()
            };
            let _ = RegisterClassExW(&wc);

            let ex_style = WS_EX_LAYERED
                | WS_EX_TRANSPARENT
                | WS_EX_TOPMOST
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE;

            let hwnd = match CreateWindowExW(
                ex_style,
                class_name,
                w!("In Game Tracker Overlay"),
                WS_POPUP,
                16,
                16,
                420,
                180,
                None,
                None,
                Some(hinst),
                None,
            ) {
                Ok(h) => h,
                Err(e) => {
                    log::warn!("Failed to create native overlay window: {}", e);
                    return;
                }
            };

            hwnd_raw.store(hwnd.0 as isize, Ordering::Release);

            // Live tracking state for smooth 60 Hz window-move / instant Alt-Tab hide without repainting
            let mut tracked_hwnd: isize = 0;
            let mut last_rect: Option<(i32, i32, i32, i32)> = None;
            let mut last_win_size: (i32, i32) = (420, 180);
            let mut last_pos_cfg: (String, i32, i32) = ("top-left".to_string(), 16, 16);
            let mut timer_active = false;

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                match msg.message {
                    WM_APP_RENDER => {
                        let frame_opt = pending.lock().ok().and_then(|mut g| g.take());
                        if let Some(frame) = frame_opt {
                            if frame.visible {
                                let (w, h, rect_used) = paint_frame(hwnd, &frame);
                                last_win_size = (w, h);
                                last_rect = Some(rect_used);
                                last_pos_cfg = (
                                    frame.config.position.clone(),
                                    frame.config.offset_x,
                                    frame.config.offset_y,
                                );
                                tracked_hwnd = frame.target_hwnd.unwrap_or(0);

                                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                                let _ = SetWindowPos(
                                    hwnd,
                                    Some(HWND_TOPMOST),
                                    0,
                                    0,
                                    0,
                                    0,
                                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                                );
                                visible.store(true, Ordering::Release);

                                if tracked_hwnd != 0 && !timer_active {
                                    let _ = SetTimer(Some(hwnd), TIMER_TRACK_POS, 16, None);
                                    timer_active = true;
                                } else if tracked_hwnd == 0 && timer_active {
                                    let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                    timer_active = false;
                                }
                            } else {
                                if timer_active {
                                    let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                    timer_active = false;
                                }
                                tracked_hwnd = 0;
                                let _ = ShowWindow(hwnd, SW_HIDE);
                                visible.store(false, Ordering::Release);
                            }
                        }
                    }
                    WM_TIMER => {
                        if msg.wParam.0 == TIMER_TRACK_POS && tracked_hwnd != 0 {
                            let target = HWND(tracked_hwnd as *mut std::ffi::c_void);
                            let fg = GetForegroundWindow();
                            if fg != target {
                                // User Alt-Tabbed away -> hide immediately without waiting 1s
                                let _ = ShowWindow(hwnd, SW_HIDE);
                                visible.store(false, Ordering::Release);
                                let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                timer_active = false;
                                continue;
                            }
                            if let Some(cur_rect) = query_client_rect(target) {
                                if last_rect != Some(cur_rect) {
                                    last_rect = Some(cur_rect);
                                    let (pos_x, pos_y) = compute_corner_pos(
                                        cur_rect,
                                        last_win_size.0,
                                        last_win_size.1,
                                        &last_pos_cfg.0,
                                        last_pos_cfg.1,
                                        last_pos_cfg.2,
                                    );
                                    let _ = SetWindowPos(
                                        hwnd,
                                        Some(HWND_TOPMOST),
                                        pos_x,
                                        pos_y,
                                        0,
                                        0,
                                        SWP_NOACTIVATE | SWP_NOSIZE,
                                    );
                                }
                            }
                        }
                    }
                    WM_APP_HIDE => {
                        if timer_active {
                            let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                            timer_active = false;
                        }
                        tracked_hwnd = 0;
                        let _ = ShowWindow(hwnd, SW_HIDE);
                        visible.store(false, Ordering::Release);
                    }
                    WM_APP_SHUTDOWN => {
                        if timer_active {
                            let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                        }
                        let _ = DestroyWindow(hwnd);
                        hwnd_raw.store(0, Ordering::Release);
                        visible.store(false, Ordering::Release);
                        break;
                    }
                    _ => {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            }
        }
    }

    unsafe fn query_client_rect(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
        let mut rc = RECT::default();
        if GetClientRect(hwnd, &mut rc).is_ok() {
            let mut tl = POINT {
                x: rc.left,
                y: rc.top,
            };
            let mut br = POINT {
                x: rc.right,
                y: rc.bottom,
            };
            if ClientToScreen(hwnd, &mut tl).as_bool() && ClientToScreen(hwnd, &mut br).as_bool() {
                if br.x - tl.x >= 200 && br.y - tl.y >= 150 {
                    return Some((tl.x, tl.y, br.x, br.y));
                }
            }
        }
        None
    }

    fn compute_corner_pos(
        rect: (i32, i32, i32, i32),
        win_w: i32,
        win_h: i32,
        position: &str,
        offset_x: i32,
        offset_y: i32,
    ) -> (i32, i32) {
        let (area_l, area_t, area_r, area_b) = rect;
        let pos_x = match position {
            "top-right" | "bottom-right" => (area_r - win_w - offset_x).max(area_l),
            _ => area_l + offset_x,
        };
        let pos_y = match position {
            "bottom-left" | "bottom-right" => (area_b - win_h - offset_y).max(area_t),
            _ => area_t + offset_y,
        };
        (pos_x, pos_y)
    }

    #[derive(Clone)]
    struct TextSpan {
        text: String,
        rgb: (u8, u8, u8),
    }

    struct HudRow {
        label: String,
        label_rgb: (u8, u8, u8),
        spans: Vec<TextSpan>,
    }

    fn fmt_playtime(secs: i64) -> String {
        let s = secs.max(0);
        let h = s / 3600;
        let m = (s % 3600) / 60;
        let rem = s % 60;
        if h > 0 {
            format!("{}H {}M {}S", h, m, rem)
        } else {
            format!("{}M {}S", m, rem)
        }
    }

    fn build_rows(frame: &OverlayFrame) -> Vec<HudRow> {
        let cfg = &frame.config;
        let hw = &frame.hw;
        let s = &frame.sensors;
        let mut rows = Vec::new();

        // Colors matching OverlayView.tsx Tailwind palette
        const CYAN: (u8, u8, u8) = (56, 189, 248);
        const EMERALD: (u8, u8, u8) = (52, 211, 153);
        const PURPLE: (u8, u8, u8) = (192, 132, 252);
        const AMBER: (u8, u8, u8) = (251, 191, 36);
        const WHITE: (u8, u8, u8) = (244, 244, 245);
        const ZINC: (u8, u8, u8) = (161, 161, 170);
        const ORANGE: (u8, u8, u8) = (251, 146, 60);
        const RED: (u8, u8, u8) = (248, 113, 113);

        // 1. CPU row
        if cfg.show_cpu {
            let label = if !cfg.custom_cpu_label.trim().is_empty() {
                cfg.custom_cpu_label.trim().to_string()
            } else {
                hw.cpu_short_name.clone()
            };
            let mut spans = Vec::new();
            if cfg.show_cpu_usage {
                let txt = s
                    .cpu_usage
                    .map(|v| format!("{}%", v.round() as i64))
                    .unwrap_or_else(|| "--%".to_string());
                spans.push(TextSpan { text: txt, rgb: WHITE });
            }
            if cfg.show_cpu_temp {
                if let Some(t) = s.cpu_temp {
                    let rgb = if t >= 85.0 {
                        RED
                    } else if t >= 75.0 {
                        ORANGE
                    } else {
                        WHITE
                    };
                    spans.push(TextSpan {
                        text: format!("{}°C", t.round() as i64),
                        rgb,
                    });
                }
            }
            if cfg.show_cpu_clock {
                if let Some(clk) = s.cpu_clock_mhz {
                    spans.push(TextSpan {
                        text: format!("{}MHz", clk.round() as i64),
                        rgb: ZINC,
                    });
                }
            }
            if !spans.is_empty() {
                rows.push(HudRow {
                    label,
                    label_rgb: CYAN,
                    spans,
                });
            }
        }

        // 1b. Optional CPU Per-Core rows grouped by physical core topology
        //     e.g. 2C/4T -> "C1: 50/53%  C2: 56/59%", hybrid 4C/6T -> "C1: 50/53%  C2: 56/59%  C3: 53%  C4: 59%"
        if cfg.show_cpu && cfg.show_cpu_cores && !s.cpu_per_core_usage.is_empty() {
            let cores_label = format!("Cores ({}C/{}T)", hw.cpu_cores, hw.cpu_threads);
            let entries = format_physical_core_entries(
                &s.cpu_per_core_usage,
                &hw.cpu_core_topology,
                hw.cpu_cores,
            );
            let has_smt = entries.iter().any(|(txt, _)| txt.contains('/'));
            let per_row = if has_smt && entries.len() > 4 { 3 } else { 4 };
            for (chunk_idx, chunk) in entries.chunks(per_row).enumerate() {
                let mut spans = Vec::new();
                for (text, max_pct) in chunk {
                    let rgb = if *max_pct >= 90 {
                        RED
                    } else if *max_pct >= 70 {
                        AMBER
                    } else {
                        WHITE
                    };
                    spans.push(TextSpan {
                        text: text.clone(),
                        rgb,
                    });
                }
                rows.push(HudRow {
                    label: if chunk_idx == 0 {
                        cores_label.clone()
                    } else {
                        String::new()
                    },
                    label_rgb: CYAN,
                    spans,
                });
            }
        }

        // 2. GPU row
        if cfg.show_gpu {
            let label = if !cfg.custom_gpu_label.trim().is_empty() {
                cfg.custom_gpu_label.trim().to_string()
            } else {
                hw.primary_gpu_short_name.clone()
            };
            let mut spans = Vec::new();
            if cfg.show_gpu_usage {
                let txt = s
                    .gpu_usage
                    .map(|v| format!("{}%", v.round() as i64))
                    .unwrap_or_else(|| "--%".to_string());
                spans.push(TextSpan { text: txt, rgb: WHITE });
            }
            if cfg.show_gpu_temp {
                if let Some(t) = s.gpu_temp {
                    let rgb = if t >= 83.0 {
                        RED
                    } else if t >= 74.0 {
                        ORANGE
                    } else {
                        WHITE
                    };
                    spans.push(TextSpan {
                        text: format!("{}°C", t.round() as i64),
                        rgb,
                    });
                }
            }
            if cfg.show_gpu_vram {
                if let Some(vram) = s.vram_used_mb {
                    spans.push(TextSpan {
                        text: format!("{}MB", vram.round() as i64),
                        rgb: WHITE,
                    });
                }
            }
            if cfg.show_gpu_clock {
                if let Some(clk) = s.gpu_clock_mhz {
                    spans.push(TextSpan {
                        text: format!("{}MHz", clk.round() as i64),
                        rgb: ZINC,
                    });
                }
            }
            if !spans.is_empty() {
                rows.push(HudRow {
                    label,
                    label_rgb: EMERALD,
                    spans,
                });
            }
        }

        // 3. RAM row (Option A: `1255MB (12.4/32GB)`)
        if cfg.show_ram && (cfg.show_ram_game || cfg.show_ram_system) {
            let total_gb = (hw.ram_total_mb as f64 / 1024.0).round() as i64;
            let mut spans = Vec::new();
            if cfg.show_ram_game {
                if let Some(g_mb) = s.game_ram_used_mb {
                    spans.push(TextSpan {
                        text: format!("{}MB", g_mb.round() as i64),
                        rgb: WHITE,
                    });
                }
            }
            if cfg.show_ram_system {
                if let Some(sys_mb) = s.ram_used_mb {
                    let sys_gb = sys_mb / 1024.0;
                    let txt = if cfg.show_ram_game && s.game_ram_used_mb.is_some() {
                        format!("({:.1}/{}GB)", sys_gb, total_gb)
                    } else {
                        format!("{:.1}/{}GB", sys_gb, total_gb)
                    };
                    spans.push(TextSpan {
                        text: txt,
                        rgb: if cfg.show_ram_game && s.game_ram_used_mb.is_some() {
                            ZINC
                        } else {
                            WHITE
                        },
                    });
                }
            }
            if !spans.is_empty() {
                rows.push(HudRow {
                    label: hw.ram_short_label.clone(),
                    label_rgb: PURPLE,
                    spans,
                });
            }
        }

        // 4. FPS row (`D3D12  90 FPS  43(1%)  11.1ms`)
        if cfg.show_fps {
            let mut spans = Vec::new();
            if let Some(ref api) = frame.graphics_api {
                spans.push(TextSpan {
                    text: api.clone(),
                    rgb: CYAN,
                });
            }
            let fps_txt = frame
                .fps
                .map(|v| format!("{} FPS", v.round() as i64))
                .unwrap_or_else(|| "-- FPS".to_string());
            spans.push(TextSpan {
                text: fps_txt,
                rgb: EMERALD,
            });
            if cfg.show_fps_low1 {
                if let Some(low1) = frame.fps_low1 {
                    spans.push(TextSpan {
                        text: format!("{}(1%)", low1.round() as i64),
                        rgb: AMBER,
                    });
                }
            }
            if cfg.show_fps_frametime {
                if let Some(ft) = frame.frametime_ms {
                    spans.push(TextSpan {
                        text: format!("{:.1}ms", ft),
                        rgb: ZINC,
                    });
                }
            }
            rows.push(HudRow {
                label: frame.game_name.clone(),
                label_rgb: AMBER,
                spans,
            });
        }

        // 5. Playtime rows
        let show_today = cfg.playtime_mode == "both" || cfg.playtime_mode == "today";
        let show_all = cfg.playtime_mode == "both" || cfg.playtime_mode == "all_time";
        if show_today {
            rows.push(HudRow {
                label: "Today".to_string(),
                label_rgb: ZINC,
                spans: vec![TextSpan {
                    text: fmt_playtime(frame.today_s),
                    rgb: WHITE,
                }],
            });
        }
        if show_all {
            rows.push(HudRow {
                label: "All Time".to_string(),
                label_rgb: ZINC,
                spans: vec![TextSpan {
                    text: fmt_playtime(frame.all_time_s),
                    rgb: WHITE,
                }],
            });
        }

        rows
    }

    #[inline]
    fn blend_pixel(buf: &mut [u32], w: i32, h: i32, x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) {
        if x < 0 || y < 0 || x >= w || y >= h || a == 0 {
            return;
        }
        let idx = (y * w + x) as usize;
        let sa = u32::from(a);
        let sr = (u32::from(r) * sa + 127) / 255;
        let sg = (u32::from(g) * sa + 127) / 255;
        let sb = (u32::from(b) * sa + 127) / 255;

        let dst = buf[idx];
        let da = (dst >> 24) & 0xFF;
        let dr = (dst >> 16) & 0xFF;
        let dg = (dst >> 8) & 0xFF;
        let db = dst & 0xFF;

        let inv_sa = 255 - sa;
        let out_a = sa + (da * inv_sa + 127) / 255;
        let out_r = (sr + (dr * inv_sa + 127) / 255).min(255);
        let out_g = (sg + (dg * inv_sa + 127) / 255).min(255);
        let out_b = (sb + (db * inv_sa + 127) / 255).min(255);

        buf[idx] = (out_a << 24) | (out_r << 16) | (out_g << 8) | out_b;
    }

    fn fill_rounded_rect(buf: &mut [u32], w: i32, h: i32, radius: i32) {
        let rad = radius.max(1) as f32;
        for y in 0..h {
            for x in 0..w {
                let dx = if x < radius {
                    rad - (x as f32 + 0.5)
                } else if x >= w - radius {
                    (x as f32 + 0.5) - (w - radius) as f32
                } else {
                    0.0
                };
                let dy = if y < radius {
                    rad - (y as f32 + 0.5)
                } else if y >= h - radius {
                    (y as f32 + 0.5) - (h - radius) as f32
                } else {
                    0.0
                };
                let dist = (dx * dx + dy * dy).sqrt();
                if dist <= rad {
                    // Subtle 1px light border at the outer edge
                    let is_border = x == 0
                        || y == 0
                        || x == w - 1
                        || y == h - 1
                        || (dx > 0.0 && dy > 0.0 && dist >= rad - 1.2);
                    if is_border {
                        blend_pixel(buf, w, h, x, y, 255, 255, 255, 34);
                    } else {
                        blend_pixel(buf, w, h, x, y, 10, 10, 14, 206);
                    }
                }
            }
        }
    }

    fn draw_line(buf: &mut [u32], w: i32, h: i32, x0: i32, y0: i32, x1: i32, y1: i32, rgb: (u8, u8, u8), a: u8) {
        let mut x0 = x0;
        let mut y0 = y0;
        let dx = (x1 - x0).abs();
        let sx = if x0 < x1 { 1 } else { -1 };
        let dy = -(y1 - y0).abs();
        let sy = if y0 < y1 { 1 } else { -1 };
        let mut err = dx + dy;
        loop {
            blend_pixel(buf, w, h, x0, y0, rgb.0, rgb.1, rgb.2, a);
            blend_pixel(buf, w, h, x0, y0 + 1, rgb.0, rgb.1, rgb.2, a / 2);
            if x0 == x1 && y0 == y1 {
                break;
            }
            let e2 = 2 * err;
            if e2 >= dy {
                err += dy;
                x0 += sx;
            }
            if e2 <= dx {
                err += dx;
                y0 += sy;
            }
        }
    }

    unsafe fn measure_text(hdc: HDC, text: &str) -> (i32, i32) {
        let wide: Vec<u16> = OsStr::new(text).encode_wide().collect();
        if wide.is_empty() {
            return (0, 0);
        }
        let mut sz = SIZE::default();
        let _ = GetTextExtentPoint32W(hdc, &wide, &mut sz);
        (sz.cx, sz.cy)
    }

    /// Renders anti-aliased text onto a scratch black DIB, extracts exact glyph coverage,
    /// and composites with optional dark drop-shadow onto `dst_buf` (premultiplied BGRA).
    #[allow(clippy::too_many_arguments)]
    unsafe fn draw_text_aa(
        dst_buf: &mut [u32],
        scratch_dc: HDC,
        scratch_buf: &mut [u32],
        buf_w: i32,
        buf_h: i32,
        x: i32,
        y: i32,
        text: &str,
        rgb: (u8, u8, u8),
        shadow: bool,
    ) -> i32 {
        let wide: Vec<u16> = OsStr::new(text).encode_wide().collect();
        if wide.is_empty() {
            return 0;
        }
        let mut sz = SIZE::default();
        let _ = GetTextExtentPoint32W(scratch_dc, &wide, &mut sz);

        let rx0 = x.max(0);
        let ry0 = y.max(0);
        let rx1 = (x + sz.cx + 2).min(buf_w);
        let ry1 = (y + sz.cy + 2).min(buf_h);

        // Clear only the text bounding box in scratch buffer
        for py in ry0..ry1 {
            let row_start = (py * buf_w + rx0) as usize;
            let row_end = (py * buf_w + rx1) as usize;
            scratch_buf[row_start..row_end].fill(0);
        }

        let _ = TextOutW(scratch_dc, x, y, &wide);
        let _ = GdiFlush();

        for py in ry0..ry1 {
            for px in rx0..rx1 {
                let pixel = scratch_buf[(py * buf_w + px) as usize];
                let cov = ((pixel >> 8) & 0xFF) as u8; // grayscale AA coverage from green channel
                if cov > 0 {
                    if shadow {
                        let sh_a = ((u32::from(cov) * 215) / 255) as u8;
                        blend_pixel(dst_buf, buf_w, buf_h, px + 1, py + 1, 0, 0, 0, sh_a);
                    }
                    blend_pixel(dst_buf, buf_w, buf_h, px, py, rgb.0, rgb.1, rgb.2, cov);
                }
            }
        }

        sz.cx
    }

    unsafe fn paint_frame(hwnd: HWND, frame: &OverlayFrame) -> (i32, i32, (i32, i32, i32, i32)) {
        let rows = build_rows(frame);
        let font_px = (frame.config.font_size.clamp(10, 24) as i32) + 2;
        let line_h = (font_px as f32 * 1.38).round() as i32;
        let pad_x = 12;
        let pad_y = 9;
        let col_gap = 14;
        let span_gap = (font_px / 2).max(6);
        let show_graph = frame.config.show_frametime_graph && frame.frametime_history.len() >= 2;
        let graph_h = if show_graph { 28 } else { 0 };
        let graph_gap = if show_graph { 6 } else { 0 };

        // Create temporary measurement DC + fonts
        let dc_mem = CreateCompatibleDC(None);
        let dc_scratch = CreateCompatibleDC(None);

        let font_name_str = {
            let trimmed = frame.config.font_family.trim();
            if trimmed.is_empty() {
                "Segoe UI"
            } else {
                trimmed
            }
        };
        let font_wide: Vec<u16> = OsStr::new(font_name_str)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let font_bold = CreateFontW(
            -font_px,
            0,
            0,
            0,
            FW_BOLD.0 as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            0,
            PCWSTR(font_wide.as_ptr()),
        );
        let font_reg = CreateFontW(
            -font_px,
            0,
            0,
            0,
            FW_SEMIBOLD.0 as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            0,
            PCWSTR(font_wide.as_ptr()),
        );

        let old_font = SelectObject(dc_scratch, font_bold.into());
        let mut max_label_w = 0;
        let mut max_val_w = 0;

        for row in &rows {
            let (lw, _) = measure_text(dc_scratch, &row.label);
            max_label_w = max_label_w.max(lw);
        }

        SelectObject(dc_scratch, font_reg.into());
        for row in &rows {
            let mut vw = 0;
            for (idx, sp) in row.spans.iter().enumerate() {
                let (sw, _) = measure_text(dc_scratch, &sp.text);
                vw += sw;
                if idx + 1 < row.spans.len() {
                    vw += span_gap;
                }
            }
            max_val_w = max_val_w.max(vw);
        }

        // Stable minimum width (~40ch) so the dark box never jitters horizontally as numbers change
        let (char_w, _) = measure_text(dc_scratch, "0");
        let min_content_w = char_w.max(7) * 40;
        let content_w = (max_label_w + col_gap + max_val_w).max(min_content_w);
        let win_w = (content_w + pad_x * 2).max(260);
        let win_h = (pad_y * 2 + (rows.len() as i32) * line_h + graph_gap + graph_h).max(40);

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: win_w,
                biHeight: -win_h, // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut dst_bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let mut scratch_bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let Ok(hbmp_dst) = CreateDIBSection(Some(dc_mem), &bmi, DIB_RGB_COLORS, &mut dst_bits, None, 0) else {
            SelectObject(dc_scratch, old_font);
            let _ = DeleteObject(font_bold.into());
            let _ = DeleteObject(font_reg.into());
            let _ = DeleteDC(dc_scratch);
            let _ = DeleteDC(dc_mem);
            return (win_w, win_h, (0, 0, win_w, win_h));
        };
        let Ok(hbmp_scratch) = CreateDIBSection(Some(dc_scratch), &bmi, DIB_RGB_COLORS, &mut scratch_bits, None, 0) else {
            let _ = DeleteObject(hbmp_dst.into());
            SelectObject(dc_scratch, old_font);
            let _ = DeleteObject(font_bold.into());
            let _ = DeleteObject(font_reg.into());
            let _ = DeleteDC(dc_scratch);
            let _ = DeleteDC(dc_mem);
            return (win_w, win_h, (0, 0, win_w, win_h));
        };

        let old_dst_bmp = SelectObject(dc_mem, hbmp_dst.into());
        let old_scr_bmp = SelectObject(dc_scratch, hbmp_scratch.into());
        SetBkMode(dc_scratch, TRANSPARENT);
        SetTextColor(dc_scratch, COLORREF(0x00FFFFFF));

        let pixel_count = (win_w * win_h) as usize;
        let dst_buf = std::slice::from_raw_parts_mut(dst_bits as *mut u32, pixel_count);
        let scratch_buf = std::slice::from_raw_parts_mut(scratch_bits as *mut u32, pixel_count);
        dst_buf.fill(0);
        scratch_buf.fill(0);

        if frame.config.show_background {
            fill_rounded_rect(dst_buf, win_w, win_h, 9);
        }

        let shadow = !frame.config.show_background;
        let mut cur_y = pad_y;
        let val_x = pad_x + max_label_w + col_gap;

        for row in &rows {
            if !row.label.is_empty() {
                SelectObject(dc_scratch, font_bold.into());
                draw_text_aa(
                    dst_buf,
                    dc_scratch,
                    scratch_buf,
                    win_w,
                    win_h,
                    pad_x,
                    cur_y,
                    &row.label,
                    row.label_rgb,
                    shadow,
                );
            }

            SelectObject(dc_scratch, font_reg.into());
            let mut sx = val_x;
            for sp in &row.spans {
                let adv = draw_text_aa(
                    dst_buf,
                    dc_scratch,
                    scratch_buf,
                    win_w,
                    win_h,
                    sx,
                    cur_y,
                    &sp.text,
                    sp.rgb,
                    shadow,
                );
                sx += adv + span_gap;
            }
            cur_y += line_h;
        }

        // Draw mini frametime sparkline graph
        if show_graph {
            let gx = pad_x;
            let gy = cur_y + graph_gap;
            let gw = win_w - pad_x * 2;
            let gh = graph_h;

            // Subtle graph background strip
            for y in gy..(gy + gh) {
                for x in gx..(gx + gw) {
                    blend_pixel(dst_buf, win_w, win_h, x, y, 255, 255, 255, 14);
                }
            }

            let pts = &frame.frametime_history;
            let max_ft = pts.iter().copied().fold(33.3_f64, f64::max).min(100.0);
            let min_ft = 0.0_f64;
            let n = pts.len();
            let mut prev: Option<(i32, i32)> = None;
            for (i, &ft) in pts.iter().enumerate() {
                let px = gx + ((i as f64 / (n - 1) as f64) * (gw - 1) as f64).round() as i32;
                let norm = ((ft.clamp(min_ft, max_ft) - min_ft) / (max_ft - min_ft)).clamp(0.0, 1.0);
                let py = gy + gh - 2 - (norm * (gh - 4) as f64).round() as i32;

                // Subtle vertical translucent emerald fill below curve
                for fy in py..(gy + gh - 1) {
                    blend_pixel(dst_buf, win_w, win_h, px, fy, 16, 185, 129, 36);
                }

                if let Some((ox, oy)) = prev {
                    draw_line(dst_buf, win_w, win_h, ox, oy, px, py, (52, 211, 153), 235);
                }
                prev = Some((px, py));
            }
        }

        // Anchor to active game window's inner client area (supports Windowed & Multi-Monitor),
        // falling back to primary monitor for Preview mode.
        let rect_used = frame.target_rect.unwrap_or_else(|| {
            let scr_w = GetSystemMetrics(SM_CXSCREEN).max(800);
            let scr_h = GetSystemMetrics(SM_CYSCREEN).max(600);
            (0, 0, scr_w, scr_h)
        });
        let (pos_x, pos_y) = compute_corner_pos(
            rect_used,
            win_w,
            win_h,
            &frame.config.position,
            frame.config.offset_x,
            frame.config.offset_y,
        );

        let pt_dst = POINT { x: pos_x, y: pos_y };
        let pt_src = POINT { x: 0, y: 0 };
        let size = SIZE { cx: win_w, cy: win_h };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };

        let _ = UpdateLayeredWindow(
            hwnd,
            None,
            Some(&pt_dst),
            Some(&size),
            Some(dc_mem),
            Some(&pt_src),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        );

        // Clean up GDI objects (zero handle leaks)
        SelectObject(dc_mem, old_dst_bmp);
        SelectObject(dc_scratch, old_scr_bmp);
        SelectObject(dc_scratch, old_font);
        let _ = DeleteObject(hbmp_dst.into());
        let _ = DeleteObject(hbmp_scratch.into());
        let _ = DeleteObject(font_bold.into());
        let _ = DeleteObject(font_reg.into());
        let _ = DeleteDC(dc_scratch);
        let _ = DeleteDC(dc_mem);

        (win_w, win_h, rect_used)
    }
}

#[cfg(not(windows))]
mod win32_impl {
    use super::*;
    pub struct NativeOverlayHost;
    impl NativeOverlayHost {
        pub fn new() -> Self {
            Self
        }
        pub fn render(&self, _frame: OverlayFrame) {}
        pub fn hide(&self) {}
        pub fn is_visible(&self) -> bool {
            false
        }
        pub fn shutdown(&self) {}
    }
}

pub use win32_impl::NativeOverlayHost;

/// Groups logical thread utilization percentages into physical core entries:
/// - SMT/HT core (2 threads): `"C1: 50/53%"`
/// - Single-thread / E-core (1 thread): `"C3: 53%"`
/// Returns `(label, max_thread_pct)` for color-threshold highlighting.
pub fn format_physical_core_entries(
    usage: &[u8],
    topology: &[Vec<usize>],
    cpu_cores: i32,
) -> Vec<(String, u8)> {
    if usage.is_empty() {
        return Vec::new();
    }

    let valid_topology = !topology.is_empty()
        && topology
            .iter()
            .all(|core| !core.is_empty() && core.iter().all(|&idx| idx < usage.len()));

    if valid_topology {
        return topology
            .iter()
            .enumerate()
            .map(|(core_idx, threads)| {
                let core_num = core_idx + 1;
                let vals: Vec<u8> = threads.iter().map(|&idx| usage[idx]).collect();
                let max_pct = vals.iter().copied().max().unwrap_or(0);
                let joined = vals
                    .iter()
                    .map(|v| v.to_string())
                    .collect::<Vec<_>>()
                    .join("/");
                (format!("C{}: {}%", core_num, joined), max_pct)
            })
            .collect();
    }

    // Fallback when topology is unavailable: pair consecutive threads if exact 2x SMT ratio
    let cores_usize = cpu_cores.max(1) as usize;
    if usage.len() == cores_usize * 2 {
        usage
            .chunks_exact(2)
            .enumerate()
            .map(|(i, pair)| {
                let max_pct = pair[0].max(pair[1]);
                (format!("C{}: {}/{}%", i + 1, pair[0], pair[1]), max_pct)
            })
            .collect()
    } else {
        usage
            .iter()
            .enumerate()
            .map(|(i, &pct)| (format!("C{}: {}%", i + 1, pct), pct))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_smt_hybrid_and_single_thread_cores_accurately() {
        // 2C/4T symmetric HT (e.g. i3-7100)
        let res_2c4t = format_physical_core_entries(&[50, 53, 56, 59], &[vec![0, 1], vec![2, 3]], 2);
        assert_eq!(
            res_2c4t,
            vec![
                ("C1: 50/53%".to_string(), 53),
                ("C2: 56/59%".to_string(), 59),
            ]
        );

        // 4C/6T hybrid (2 P-cores HT + 2 E-cores)
        let res_4c6t = format_physical_core_entries(
            &[50, 53, 56, 59, 53, 59],
            &[vec![0, 1], vec![2, 3], vec![4], vec![5]],
            4,
        );
        assert_eq!(
            res_4c6t,
            vec![
                ("C1: 50/53%".to_string(), 53),
                ("C2: 56/59%".to_string(), 59),
                ("C3: 53%".to_string(), 53),
                ("C4: 59%".to_string(), 59),
            ]
        );

        // 4C/4T non-SMT
        let res_4c4t = format_physical_core_entries(
            &[50, 53, 56, 59],
            &[vec![0], vec![1], vec![2], vec![3]],
            4,
        );
        assert_eq!(
            res_4c4t,
            vec![
                ("C1: 50%".to_string(), 50),
                ("C2: 53%".to_string(), 53),
                ("C3: 56%".to_string(), 56),
                ("C4: 59%".to_string(), 59),
            ]
        );

        // Fallback when topology is empty on 2C/4T
        let res_fallback = format_physical_core_entries(&[40, 80, 20, 95], &[], 2);
        assert_eq!(
            res_fallback,
            vec![
                ("C1: 40/80%".to_string(), 80),
                ("C2: 20/95%".to_string(), 95),
            ]
        );
    }
}

/// Keeps a rolling history of the last 40 frametime samples for the mini sparkline graph.
#[derive(Default)]
pub struct FrametimeHistory {
    buf: VecDeque<f64>,
}

impl FrametimeHistory {
    pub fn push(&mut self, ft_ms: f64) {
        if self.buf.len() >= 40 {
            self.buf.pop_front();
        }
        self.buf.push_back(ft_ms);
    }

    pub fn clear(&mut self) {
        self.buf.clear();
    }

    pub fn snapshot(&self) -> Vec<f64> {
        self.buf.iter().copied().collect()
    }
}
