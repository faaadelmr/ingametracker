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
    pub fps_avg: Option<f64>,
    pub fps_low1: Option<f64>,
    pub fps_low01: Option<f64>,
    pub frametime_ms: Option<f64>,
    pub gpu_busy_ms: Option<f64>,
    pub display_latency_ms: Option<f64>,
    pub graphics_api: Option<String>,
    pub base_fps: Option<f64>,
    pub framegen_tech: Option<String>,
    pub lsfg_active: bool,
    pub lsfg_output_fps: Option<f64>,
    pub lsfg_multiplier: Option<f64>,
    pub lsfg_resolution: Option<String>,
    pub benchmark_remaining_s: Option<i64>,
    pub frametime_history: Vec<f64>,
    pub sensors: SensorReading,
    pub today_s: i64,
    pub all_time_s: i64,
    /// Inner client rectangle `(left, top, right, bottom)` of the active game window in screen coords.
    /// Falls back to the primary monitor rect when `None` (e.g. Preview mode).
    pub target_rect: Option<(i32, i32, i32, i32)>,
    /// Raw HWND of the active game window for smooth 60 Hz position tracking without repainting.
    pub target_hwnd: Option<isize>,
    /// True when rendered via Settings -> Preview Overlay.
    pub is_preview: bool,
    /// Monotonic preview tick counter used for subtle live status dot pulse.
    pub preview_phase: u32,
}

pub type PositionChangedCallback = Arc<dyn Fn(String, i32, i32) + Send + Sync>;
pub type OpacityChangedCallback = Arc<dyn Fn(u8) + Send + Sync>;
pub type FontSizeChangedCallback = Arc<dyn Fn(u32) + Send + Sync>;

pub(crate) fn step_hud_font_size(cur: u32, wheel_delta: i16) -> u32 {
    let base = cur.clamp(10, 24) as i32;
    let dir = if wheel_delta > 0 {
        1
    } else if wheel_delta < 0 {
        -1
    } else {
        0
    };
    (base + dir).clamp(10, 24) as u32
}

pub(crate) fn scale_premultiplied_alpha(buf: &mut [u32], opacity_pct: u8) {
    let pct = u32::from(opacity_pct.clamp(15, 100));
    if pct >= 100 {
        return;
    }
    for px in buf.iter_mut() {
        let v = *px;
        if v == 0 {
            continue;
        }
        let a = ((v >> 24) & 0xFF) * pct / 100;
        let r = ((v >> 16) & 0xFF) * pct / 100;
        let g = ((v >> 8) & 0xFF) * pct / 100;
        let b = (v & 0xFF) * pct / 100;
        *px = (a << 24) | (r << 16) | (g << 8) | b;
    }
}

pub(crate) fn compute_slider_opacity(client_x: i32, track_x0: i32, track_x1: i32) -> u8 {
    let span = (track_x1 - track_x0).max(1) as f32;
    let frac = ((client_x - track_x0) as f32 / span).clamp(0.0, 1.0);
    (15.0 + frac * 85.0).round().clamp(15.0, 100.0) as u8
}

pub(crate) fn compute_corner_pos(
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

/// Clamps `(x, y)` inside `rect` and computes the nearest corner anchor (`top-left`, `top-right`,
/// `bottom-left`, `bottom-right`) with non-negative `(offset_x, offset_y)` pixels from that corner.
/// Returns `(position, offset_x, offset_y, clamped_x, clamped_y)`.
pub(crate) fn snap_rect_to_corner(
    rect: (i32, i32, i32, i32),
    x: i32,
    y: i32,
    win_w: i32,
    win_h: i32,
) -> (String, i32, i32, i32, i32) {
    let (area_l, area_t, area_r, area_b) = rect;
    let area_w = (area_r - area_l).max(win_w);
    let area_h = (area_b - area_t).max(win_h);
    let max_x = area_l + (area_w - win_w).max(0);
    let max_y = area_t + (area_h - win_h).max(0);
    let cx = x.clamp(area_l, max_x);
    let cy = y.clamp(area_t, max_y);

    let mid_x = cx + win_w / 2;
    let mid_y = cy + win_h / 2;
    let rect_mid_x = area_l + area_w / 2;
    let rect_mid_y = area_t + area_h / 2;

    let right_half = mid_x > rect_mid_x;
    let bottom_half = mid_y > rect_mid_y;

    let position = match (right_half, bottom_half) {
        (false, false) => "top-left",
        (true, false) => "top-right",
        (false, true) => "bottom-left",
        (true, true) => "bottom-right",
    };

    let offset_x = if right_half {
        (area_r - (cx + win_w)).max(0)
    } else {
        (cx - area_l).max(0)
    };
    let offset_y = if bottom_half {
        (area_b - (cy + win_h)).max(0)
    } else {
        (cy - area_t).max(0)
    };

    (position.to_string(), offset_x, offset_y, cx, cy)
}

#[cfg(windows)]
mod win32_impl {
    use super::*;
    use std::cell::RefCell;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::time::{Duration, Instant};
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
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, ReleaseCapture, SetCapture, VK_CONTROL, VK_LBUTTON, VK_SHIFT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect,
        GetCursorPos, GetForegroundWindow, GetMessageW, GetSystemMetrics, GetWindowLongPtrW,
        GetWindowRect, KillTimer, LoadCursorW, PostMessageW, RegisterClassExW, SetCursor, SetTimer,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, TranslateMessage, UpdateLayeredWindow,
        CS_HREDRAW, CS_VREDRAW, GWL_EXSTYLE, HWND_TOPMOST, IDC_HAND, IDC_SIZEALL, MA_NOACTIVATE, MSG,
        SM_CXSCREEN, SM_CYSCREEN, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WM_APP, WM_CAPTURECHANGED,
        WM_DESTROY, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_MOUSEWHEEL,
        WM_SETCURSOR, WM_TIMER, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const WM_APP_RENDER: u32 = WM_APP + 1;
    const WM_APP_HIDE: u32 = WM_APP + 2;
    const WM_APP_SHUTDOWN: u32 = WM_APP + 3;
    const WM_APP_TOGGLE_OPACITY: u32 = WM_APP + 4;
    const TIMER_TRACK_POS: usize = 1;
    const OPACITY_BAR_IDLE: Duration = Duration::from_secs(5);

    struct OverlayLoopState {
        tracked_hwnd: isize,
        last_rect: (i32, i32, i32, i32),
        last_win_size: (i32, i32),
        last_pos_cfg: (String, i32, i32),
        last_frame: Option<OverlayFrame>,
        timer_interval_ms: u32,
        draggable_style: bool,
        dragging: bool,
        drag_cursor_offset: (i32, i32),
        drag_current_tl: (i32, i32),
        on_position_changed: Arc<Mutex<Option<PositionChangedCallback>>>,
        opacity_bar_open: bool,
        opacity_bar_activity: Option<Instant>,
        opacity_dragging: bool,
        opacity_pct: u8,
        last_synced_opacity: u8,
        opacity_override_until: Option<(u8, Instant)>,
        opacity_track_rect: (i32, i32, i32, i32),
        opacity_bar_rect: (i32, i32, i32, i32),
        on_opacity_changed: Arc<Mutex<Option<OpacityChangedCallback>>>,
        font_size_override_until: Option<(u32, Instant)>,
        pending_font_size_save: Option<(u32, Instant)>,
        on_font_size_changed: Arc<Mutex<Option<FontSizeChangedCallback>>>,
    }

    thread_local! {
        static LOOP_STATE: RefCell<Option<OverlayLoopState>> = const { RefCell::new(None) };
    }

    pub struct NativeOverlayHost {
        hwnd_raw: Arc<AtomicIsize>,
        pending: Arc<Mutex<Option<OverlayFrame>>>,
        visible: Arc<std::sync::atomic::AtomicBool>,
        on_position_changed: Arc<Mutex<Option<PositionChangedCallback>>>,
        on_opacity_changed: Arc<Mutex<Option<OpacityChangedCallback>>>,
        on_font_size_changed: Arc<Mutex<Option<FontSizeChangedCallback>>>,
    }

    impl NativeOverlayHost {
        pub fn new() -> Self {
            let hwnd_raw = Arc::new(AtomicIsize::new(0));
            let pending: Arc<Mutex<Option<OverlayFrame>>> = Arc::new(Mutex::new(None));
            let visible = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let on_position_changed: Arc<Mutex<Option<PositionChangedCallback>>> =
                Arc::new(Mutex::new(None));
            let on_opacity_changed: Arc<Mutex<Option<OpacityChangedCallback>>> =
                Arc::new(Mutex::new(None));
            let on_font_size_changed: Arc<Mutex<Option<FontSizeChangedCallback>>> =
                Arc::new(Mutex::new(None));

            let hwnd_clone = Arc::clone(&hwnd_raw);
            let pending_clone = Arc::clone(&pending);
            let visible_clone = Arc::clone(&visible);
            let cb_clone = Arc::clone(&on_position_changed);
            let op_cb_clone = Arc::clone(&on_opacity_changed);
            let fs_cb_clone = Arc::clone(&on_font_size_changed);

            let _ = std::thread::Builder::new()
                .name("igt-native-overlay".to_string())
                .spawn(move || {
                    run_overlay_loop(
                        hwnd_clone,
                        pending_clone,
                        visible_clone,
                        cb_clone,
                        op_cb_clone,
                        fs_cb_clone,
                    );
                });

            Self {
                hwnd_raw,
                pending,
                visible,
                on_position_changed,
                on_opacity_changed,
                on_font_size_changed,
            }
        }

        pub fn set_on_font_size_changed<F>(&self, cb: F)
        where
            F: Fn(u32) + Send + Sync + 'static,
        {
            if let Ok(mut guard) = self.on_font_size_changed.lock() {
                *guard = Some(Arc::new(cb));
            }
        }

        pub fn set_on_position_changed<F>(&self, cb: F)
        where
            F: Fn(String, i32, i32) + Send + Sync + 'static,
        {
            if let Ok(mut guard) = self.on_position_changed.lock() {
                *guard = Some(Arc::new(cb));
            }
        }

        pub fn set_on_opacity_changed<F>(&self, cb: F)
        where
            F: Fn(u8) + Send + Sync + 'static,
        {
            if let Ok(mut guard) = self.on_opacity_changed.lock() {
                *guard = Some(Arc::new(cb));
            }
        }

        pub fn toggle_opacity_slider(&self) {
            if !self.visible.load(Ordering::Acquire) {
                return;
            }
            let raw = self.hwnd_raw.load(Ordering::Acquire);
            if raw != 0 {
                let hwnd = HWND(raw as *mut std::ffi::c_void);
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_APP_TOGGLE_OPACITY, WPARAM(0), LPARAM(0));
                }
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

    unsafe fn is_ctrl_shift_down() -> bool {
        let ctrl = (GetAsyncKeyState(i32::from(VK_CONTROL.0)) as u16) & 0x8000 != 0;
        let shift = (GetAsyncKeyState(i32::from(VK_SHIFT.0)) as u16) & 0x8000 != 0;
        ctrl && shift
    }

    unsafe fn is_lbutton_down() -> bool {
        (GetAsyncKeyState(i32::from(VK_LBUTTON.0)) as u16) & 0x8000 != 0
    }

    unsafe fn set_draggable_ex_style(hwnd: HWND, draggable: bool) {
        let cur = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let transparent_bit = WS_EX_TRANSPARENT.0 as isize;
        let next = if draggable {
            cur & !transparent_bit
        } else {
            cur | transparent_bit
        };
        if next != cur {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    fn point_in_rect(pt: (i32, i32), rc: (i32, i32, i32, i32)) -> bool {
        pt.0 >= rc.0 && pt.0 <= rc.2 && pt.1 >= rc.1 && pt.1 <= rc.3
    }

    unsafe fn sync_interactive_style(hwnd: HWND) {
        let want_interactive = LOOP_STATE.with(|cell| {
            cell.borrow()
                .as_ref()
                .map(|st| st.draggable_style || st.dragging || st.opacity_bar_open || st.opacity_dragging)
                .unwrap_or(false)
        });
        set_draggable_ex_style(hwnd, want_interactive);
    }

    unsafe fn repaint_loop_state(hwnd: HWND) {
        let snap = LOOP_STATE.with(|cell| {
            let opt = cell.borrow();
            let st = opt.as_ref()?;
            let mut frame = st.last_frame.clone()?;
            if st.opacity_dragging || st.opacity_bar_open {
                frame.config.opacity = st.opacity_pct;
            } else if let Some((ov, until)) = st.opacity_override_until {
                if Instant::now() < until {
                    frame.config.opacity = ov;
                }
            }
            if let Some((ov_fs, until)) = st.font_size_override_until {
                if Instant::now() < until {
                    frame.config.font_size = ov_fs;
                }
            }
            let drag_ov = if st.dragging {
                Some(st.drag_current_tl)
            } else {
                None
            };
            let highlight = st.dragging || st.draggable_style;
            let bar_opt = if st.opacity_bar_open {
                Some(st.opacity_pct)
            } else {
                None
            };
            Some((frame, drag_ov, highlight, bar_opt))
        });

        if let Some((frame, drag_ov, highlight, bar_opt)) = snap {
            let (w, h, rect_used, track_r, bar_r) =
                paint_frame(hwnd, &frame, drag_ov, highlight, bar_opt);
            LOOP_STATE.with(|cell| {
                if let Some(st) = cell.borrow_mut().as_mut() {
                    st.last_win_size = (w, h);
                    st.last_rect = rect_used;
                    st.opacity_track_rect = track_r;
                    st.opacity_bar_rect = bar_r;
                }
            });
        }
    }

    unsafe fn finish_opacity_drag(hwnd: HWND, release: bool) {
        let committed = LOOP_STATE.with(|cell| {
            let mut opt = cell.borrow_mut();
            let st = opt.as_mut()?;
            if !st.opacity_dragging {
                return None;
            }
            st.opacity_dragging = false;
            st.opacity_bar_activity = Some(Instant::now());
            let pct = st.opacity_pct.clamp(15, 100);
            st.opacity_pct = pct;
            st.last_synced_opacity = pct;
            st.opacity_override_until = Some((pct, Instant::now() + Duration::from_millis(600)));
            if let Some(ref mut f) = st.last_frame {
                f.config.opacity = pct;
            }
            let cb = st.on_opacity_changed.lock().ok().and_then(|g| g.clone());
            Some((pct, cb))
        });

        if release {
            let _ = ReleaseCapture();
        }
        sync_interactive_style(hwnd);

        if let Some((pct, Some(cb))) = committed {
            std::thread::spawn(move || {
                cb(pct);
            });
        }
    }

    unsafe fn flush_pending_font_size(force: bool) {
        let ready = LOOP_STATE.with(|cell| {
            let mut opt = cell.borrow_mut();
            let st = opt.as_mut()?;
            let (sz, touched) = st.pending_font_size_save?;
            if !force && touched.elapsed() < Duration::from_millis(220) {
                return None;
            }
            st.pending_font_size_save = None;
            let cb = st.on_font_size_changed.lock().ok().and_then(|g| g.clone());
            Some((sz, cb))
        });

        if let Some((sz, Some(cb))) = ready {
            std::thread::spawn(move || {
                cb(sz);
            });
        }
    }

    unsafe fn sync_drag_highlight(hwnd: HWND, want_drag: bool) {
        let (frame_opt, override_tl, cur_draggable, bar_opt) = LOOP_STATE.with(|cell| {
            let mut opt = cell.borrow_mut();
            let Some(st) = opt.as_mut() else {
                return (None, None, false, None);
            };
            if want_drag == st.draggable_style {
                return (None, None, st.draggable_style, None);
            }
            st.draggable_style = want_drag;
            let ov = if st.dragging {
                Some(st.drag_current_tl)
            } else {
                None
            };
            let mut frame = st.last_frame.clone();
            if let Some(ref mut f) = frame {
                if st.opacity_dragging || st.opacity_bar_open {
                    f.config.opacity = st.opacity_pct;
                }
            }
            let bar = if st.opacity_bar_open {
                Some(st.opacity_pct)
            } else {
                None
            };
            (frame, ov, want_drag, bar)
        });

        sync_interactive_style(hwnd);
        if let Some(frame) = frame_opt {
            let (w, h, rect_used, track_r, bar_r) =
                paint_frame(hwnd, &frame, override_tl, cur_draggable, bar_opt);
            LOOP_STATE.with(|cell| {
                if let Some(st) = cell.borrow_mut().as_mut() {
                    st.last_win_size = (w, h);
                    st.last_rect = rect_used;
                    st.opacity_track_rect = track_r;
                    st.opacity_bar_rect = bar_r;
                }
            });
        }
    }

    unsafe fn finish_drag(hwnd: HWND, release: bool) {
        let committed = LOOP_STATE.with(|cell| {
            let mut opt = cell.borrow_mut();
            let st = opt.as_mut()?;
            if !st.dragging {
                return None;
            }
            st.dragging = false;
            let (pos, off_x, off_y, final_x, final_y) = snap_rect_to_corner(
                st.last_rect,
                st.drag_current_tl.0,
                st.drag_current_tl.1,
                st.last_win_size.0,
                st.last_win_size.1,
            );
            st.last_pos_cfg = (pos.clone(), off_x, off_y);
            if let Some(ref mut f) = st.last_frame {
                f.config.position = pos.clone();
                f.config.offset_x = off_x;
                f.config.offset_y = off_y;
            }
            let cb = st.on_position_changed.lock().ok().and_then(|g| g.clone());
            Some((pos, off_x, off_y, final_x, final_y, cb))
        });

        if release {
            let _ = ReleaseCapture();
        }

        if let Some((pos, off_x, off_y, final_x, final_y, cb_opt)) = committed {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                final_x,
                final_y,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE,
            );
            let keep_highlight = is_ctrl_shift_down();
            sync_drag_highlight(hwnd, keep_highlight);
            if let Some(cb) = cb_opt {
                std::thread::spawn(move || {
                    cb(pos, off_x, off_y);
                });
            }
        }
    }

    unsafe fn step_drag_cursor(hwnd: HWND) {
        let mut pt = POINT::default();
        if !GetCursorPos(&mut pt).is_ok() {
            return;
        }
        let move_to = LOOP_STATE.with(|cell| {
            let mut opt = cell.borrow_mut();
            let st = opt.as_mut()?;
            if !st.dragging {
                return None;
            }
            let raw_x = pt.x - st.drag_cursor_offset.0;
            let raw_y = pt.y - st.drag_cursor_offset.1;
            let (_, _, _, cx, cy) = snap_rect_to_corner(
                st.last_rect,
                raw_x,
                raw_y,
                st.last_win_size.0,
                st.last_win_size.1,
            );
            if st.drag_current_tl == (cx, cy) {
                return None;
            }
            st.drag_current_tl = (cx, cy);
            Some((cx, cy))
        });
        if let Some((cx, cy)) = move_to {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                cx,
                cy,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE,
            );
        }
    }

    unsafe fn step_opacity_cursor(hwnd: HWND) {
        let mut pt = POINT::default();
        let mut wr = RECT::default();
        if !GetCursorPos(&mut pt).is_ok() || !GetWindowRect(hwnd, &mut wr).is_ok() {
            return;
        }
        let cx = pt.x - wr.left;
        let changed = LOOP_STATE.with(|cell| {
            let mut opt = cell.borrow_mut();
            let Some(st) = opt.as_mut() else {
                return false;
            };
            if !st.opacity_dragging {
                return false;
            }
            st.opacity_bar_activity = Some(Instant::now());
            let next_pct =
                compute_slider_opacity(cx, st.opacity_track_rect.0, st.opacity_track_rect.2);
            if next_pct == st.opacity_pct {
                return false;
            }
            st.opacity_pct = next_pct;
            true
        });
        if changed {
            repaint_loop_state(hwnd);
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
            WM_SETCURSOR => {
                let mut pt = POINT::default();
                let mut wr = RECT::default();
                let cursor_mode = if GetCursorPos(&mut pt).is_ok() && GetWindowRect(hwnd, &mut wr).is_ok() {
                    let local = (pt.x - wr.left, pt.y - wr.top);
                    LOOP_STATE.with(|cell| {
                        cell.borrow()
                            .as_ref()
                            .map(|s| {
                                if s.opacity_dragging
                                    || (s.opacity_bar_open && point_in_rect(local, s.opacity_bar_rect))
                                {
                                    2
                                } else if s.dragging || s.draggable_style {
                                    1
                                } else {
                                    0
                                }
                            })
                            .unwrap_or(0)
                    })
                } else {
                    0
                };
                if cursor_mode == 2 {
                    if let Ok(cur) = LoadCursorW(None, IDC_HAND) {
                        let _ = SetCursor(Some(cur));
                        return LRESULT(1);
                    }
                } else if cursor_mode == 1 {
                    if let Ok(cur) = LoadCursorW(None, IDC_SIZEALL) {
                        let _ = SetCursor(Some(cur));
                        return LRESULT(1);
                    }
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_LBUTTONDOWN => {
                let mut pt = POINT::default();
                let mut wr = RECT::default();
                if GetCursorPos(&mut pt).is_ok() && GetWindowRect(hwnd, &mut wr).is_ok() {
                    let local = (pt.x - wr.left, pt.y - wr.top);
                    let hit_opacity = LOOP_STATE.with(|cell| {
                        let mut opt = cell.borrow_mut();
                        let st = opt.as_mut()?;
                        if st.opacity_bar_open && point_in_rect(local, st.opacity_bar_rect) {
                            st.opacity_dragging = true;
                            st.opacity_bar_activity = Some(Instant::now());
                            let next_pct = compute_slider_opacity(
                                local.0,
                                st.opacity_track_rect.0,
                                st.opacity_track_rect.2,
                            );
                            let changed = next_pct != st.opacity_pct;
                            st.opacity_pct = next_pct;
                            let old = st.timer_interval_ms;
                            st.timer_interval_ms = 16;
                            Some((changed, old))
                        } else {
                            None
                        }
                    });
                    if let Some((changed, prev_ms)) = hit_opacity {
                        if prev_ms != 16 {
                            if prev_ms != 0 {
                                let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                            }
                            let _ = SetTimer(Some(hwnd), TIMER_TRACK_POS, 16, None);
                        }
                        if changed {
                            repaint_loop_state(hwnd);
                        }
                        SetCapture(hwnd);
                        if let Ok(cur) = LoadCursorW(None, IDC_HAND) {
                            let _ = SetCursor(Some(cur));
                        }
                        return LRESULT(0);
                    }

                    if is_ctrl_shift_down() {
                        let prev_ms = LOOP_STATE.with(|cell| {
                            let mut opt = cell.borrow_mut();
                            let Some(st) = opt.as_mut() else {
                                return 0;
                            };
                            st.dragging = true;
                            st.drag_cursor_offset = (pt.x - wr.left, pt.y - wr.top);
                            st.drag_current_tl = (wr.left, wr.top);
                            let old = st.timer_interval_ms;
                            st.timer_interval_ms = 16;
                            old
                        });
                        if prev_ms != 16 {
                            if prev_ms != 0 {
                                let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                            }
                            let _ = SetTimer(Some(hwnd), TIMER_TRACK_POS, 16, None);
                        }
                        sync_drag_highlight(hwnd, true);
                        SetCapture(hwnd);
                        if let Ok(cur) = LoadCursorW(None, IDC_SIZEALL) {
                            let _ = SetCursor(Some(cur));
                        }
                        return LRESULT(0);
                    }
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_MOUSEMOVE => {
                let (card_drag, op_drag, op_open) = LOOP_STATE.with(|cell| {
                    let mut opt = cell.borrow_mut();
                    let Some(s) = opt.as_mut() else {
                        return (false, false, false);
                    };
                    if s.opacity_bar_open {
                        s.opacity_bar_activity = Some(Instant::now());
                    }
                    (s.dragging, s.opacity_dragging, s.opacity_bar_open)
                });
                if op_drag {
                    step_opacity_cursor(hwnd);
                    return LRESULT(0);
                }
                if card_drag {
                    step_drag_cursor(hwnd);
                    return LRESULT(0);
                }
                if op_open {
                    return LRESULT(0);
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_LBUTTONUP => {
                let op_drag = LOOP_STATE.with(|cell| {
                    cell.borrow().as_ref().map(|s| s.opacity_dragging).unwrap_or(false)
                });
                if op_drag {
                    finish_opacity_drag(hwnd, true);
                } else {
                    finish_drag(hwnd, true);
                }
                LRESULT(0)
            }
            WM_CAPTURECHANGED => {
                let op_drag = LOOP_STATE.with(|cell| {
                    cell.borrow().as_ref().map(|s| s.opacity_dragging).unwrap_or(false)
                });
                if op_drag {
                    finish_opacity_drag(hwnd, false);
                } else {
                    finish_drag(hwnd, false);
                }
                LRESULT(0)
            }
            WM_MOUSEWHEEL => {
                if is_ctrl_shift_down() {
                    let delta = (wparam.0 >> 16) as i16;
                    let changed = LOOP_STATE.with(|cell| {
                        let mut opt = cell.borrow_mut();
                        let Some(st) = opt.as_mut() else {
                            return false;
                        };
                        let cur = st
                            .last_frame
                            .as_ref()
                            .map(|f| f.config.font_size.clamp(10, 24))
                            .unwrap_or(13);
                        let next = step_hud_font_size(cur, delta);
                        if next == cur {
                            return false;
                        }
                        st.font_size_override_until =
                            Some((next, Instant::now() + Duration::from_millis(900)));
                        st.pending_font_size_save = Some((next, Instant::now()));
                        if let Some(ref mut f) = st.last_frame {
                            f.config.font_size = next;
                        }
                        true
                    });
                    if changed {
                        repaint_loop_state(hwnd);
                    }
                    return LRESULT(0);
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_DESTROY => LRESULT(0),
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn run_overlay_loop(
        hwnd_raw: Arc<AtomicIsize>,
        pending: Arc<Mutex<Option<OverlayFrame>>>,
        visible: Arc<std::sync::atomic::AtomicBool>,
        on_position_changed: Arc<Mutex<Option<PositionChangedCallback>>>,
        on_opacity_changed: Arc<Mutex<Option<OpacityChangedCallback>>>,
        on_font_size_changed: Arc<Mutex<Option<FontSizeChangedCallback>>>,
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

            LOOP_STATE.with(|cell| {
                *cell.borrow_mut() = Some(OverlayLoopState {
                    tracked_hwnd: 0,
                    last_rect: (0, 0, 1920, 1080),
                    last_win_size: (420, 180),
                    last_pos_cfg: ("top-left".to_string(), 16, 16),
                    last_frame: None,
                    timer_interval_ms: 0,
                    draggable_style: false,
                    dragging: false,
                    drag_cursor_offset: (0, 0),
                    drag_current_tl: (16, 16),
                    on_position_changed,
                    opacity_bar_open: false,
                    opacity_bar_activity: None,
                    opacity_dragging: false,
                    opacity_pct: 100,
                    last_synced_opacity: 100,
                    opacity_override_until: None,
                    opacity_track_rect: (0, 0, 0, 0),
                    opacity_bar_rect: (0, 0, 0, 0),
                    on_opacity_changed,
                    font_size_override_until: None,
                    pending_font_size_save: None,
                    on_font_size_changed,
                });
            });

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                match msg.message {
                    WM_APP_TOGGLE_OPACITY => {
                        if !visible.load(Ordering::Acquire) {
                            continue;
                        }
                        let (closing_drag, prev_ms, desired_ms) = LOOP_STATE.with(|cell| {
                            let mut opt = cell.borrow_mut();
                            let Some(st) = opt.as_mut() else {
                                return (false, 0, 0);
                            };
                            let next_open = !st.opacity_bar_open;
                            let was_drag = st.opacity_dragging;
                            st.opacity_bar_open = next_open;
                            st.opacity_bar_activity = if next_open {
                                Some(Instant::now())
                            } else {
                                None
                            };
                            if !next_open {
                                st.opacity_dragging = false;
                            }
                            let want_ms = if next_open || st.dragging || st.tracked_hwnd != 0 {
                                16
                            } else {
                                50
                            };
                            let old_ms = st.timer_interval_ms;
                            st.timer_interval_ms = want_ms;
                            (was_drag && !next_open, old_ms, want_ms)
                        });
                        if closing_drag {
                            let _ = ReleaseCapture();
                        }
                        if prev_ms != desired_ms {
                            if prev_ms != 0 {
                                let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                            }
                            let _ = SetTimer(Some(hwnd), TIMER_TRACK_POS, desired_ms, None);
                        }
                        sync_interactive_style(hwnd);
                        repaint_loop_state(hwnd);
                    }
                    WM_APP_RENDER => {
                        let frame_opt = pending.lock().ok().and_then(|mut g| g.take());
                        if let Some(mut frame) = frame_opt {
                            if frame.visible {
                                let (drag_override, cur_highlight, bar_opt, eff_opacity, eff_font_size) = LOOP_STATE.with(|cell| {
                                    let mut opt = cell.borrow_mut();
                                    let Some(st) = opt.as_mut() else {
                                        return (
                                            None,
                                            false,
                                            None,
                                            frame.config.opacity.clamp(15, 100),
                                            frame.config.font_size.clamp(10, 24),
                                        );
                                    };
                                    let incoming_op = frame.config.opacity.clamp(15, 100);
                                    if st.opacity_dragging {
                                        // Keep live knob value while user drags slider
                                    } else if let Some((ov, until)) = st.opacity_override_until {
                                        if incoming_op == ov || Instant::now() >= until {
                                            st.opacity_override_until = None;
                                            st.opacity_pct = incoming_op;
                                            st.last_synced_opacity = incoming_op;
                                        }
                                    } else if incoming_op != st.last_synced_opacity || !st.opacity_bar_open {
                                        st.opacity_pct = incoming_op;
                                        st.last_synced_opacity = incoming_op;
                                    }
                                    let incoming_fs = frame.config.font_size.clamp(10, 24);
                                    let eff_fs = if let Some((ov_fs, until)) = st.font_size_override_until {
                                        if incoming_fs == ov_fs || Instant::now() >= until {
                                            st.font_size_override_until = None;
                                            incoming_fs
                                        } else {
                                            ov_fs
                                        }
                                    } else {
                                        incoming_fs
                                    };
                                    let eff_op = st.opacity_pct;
                                    (
                                        if st.dragging {
                                            Some(st.drag_current_tl)
                                        } else {
                                            None
                                        },
                                        st.dragging || st.draggable_style,
                                        if st.opacity_bar_open {
                                            Some(eff_op)
                                        } else {
                                            None
                                        },
                                        eff_op,
                                        eff_fs,
                                    )
                                });
                                frame.config.opacity = eff_opacity;
                                frame.config.font_size = eff_font_size;
                                let (w, h, rect_used, track_r, bar_r) =
                                    paint_frame(hwnd, &frame, drag_override, cur_highlight, bar_opt);
                                let next_tracked = frame.target_hwnd.unwrap_or(0);

                                let (prev_ms, desired_ms) = LOOP_STATE.with(|cell| {
                                    let mut opt = cell.borrow_mut();
                                    let Some(st) = opt.as_mut() else {
                                        return (0, 0);
                                    };
                                    st.last_win_size = (w, h);
                                    st.last_rect = rect_used;
                                    st.opacity_track_rect = track_r;
                                    st.opacity_bar_rect = bar_r;
                                    if !st.dragging {
                                        st.last_pos_cfg = (
                                            frame.config.position.clone(),
                                            frame.config.offset_x,
                                            frame.config.offset_y,
                                        );
                                    }
                                    st.last_frame = Some(frame);
                                    st.tracked_hwnd = next_tracked;
                                    let next_ms = if st.dragging || st.opacity_bar_open || next_tracked != 0 {
                                        16
                                    } else {
                                        50
                                    };
                                    let old_ms = st.timer_interval_ms;
                                    st.timer_interval_ms = next_ms;
                                    (old_ms, next_ms)
                                });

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

                                if prev_ms != desired_ms {
                                    if prev_ms != 0 {
                                        let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                    }
                                    let _ = SetTimer(Some(hwnd), TIMER_TRACK_POS, desired_ms, None);
                                }
                            } else {
                                let (was_capture, had_timer, was_interactive) = LOOP_STATE.with(|cell| {
                                    let mut opt = cell.borrow_mut();
                                    let Some(st) = opt.as_mut() else {
                                        return (false, false, false);
                                    };
                                    let cap = st.dragging || st.opacity_dragging;
                                    let t = st.timer_interval_ms != 0;
                                    let ia = st.draggable_style || st.dragging || st.opacity_bar_open || st.opacity_dragging;
                                    st.dragging = false;
                                    st.draggable_style = false;
                                    st.opacity_bar_open = false;
                                    st.opacity_bar_activity = None;
                                    st.opacity_dragging = false;
                                    st.timer_interval_ms = 0;
                                    st.tracked_hwnd = 0;
                                    (cap, t, ia)
                                });
                                if was_capture {
                                    let _ = ReleaseCapture();
                                }
                                if was_interactive {
                                    set_draggable_ex_style(hwnd, false);
                                }
                                if had_timer {
                                    let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                }
                                let _ = ShowWindow(hwnd, SW_HIDE);
                                visible.store(false, Ordering::Release);
                            }
                        }
                    }
                    WM_TIMER => {
                        if msg.wParam.0 == TIMER_TRACK_POS && visible.load(Ordering::Acquire) {
                            let (tracked, dragging, cur_draggable, op_open, op_dragging, prev_rect, win_size, pos_cfg) =
                                LOOP_STATE.with(|cell| {
                                    let opt = cell.borrow();
                                    let Some(st) = opt.as_ref() else {
                                        return (0, false, false, false, false, (0, 0, 0, 0), (0, 0), (String::new(), 16, 16));
                                    };
                                    (
                                        st.tracked_hwnd,
                                        st.dragging,
                                        st.draggable_style,
                                        st.opacity_bar_open,
                                        st.opacity_dragging,
                                        st.last_rect,
                                        st.last_win_size,
                                        st.last_pos_cfg.clone(),
                                    )
                                });

                            if !dragging && tracked != 0 {
                                let target = HWND(tracked as *mut std::ffi::c_void);
                                if GetForegroundWindow() != target {
                                    if cur_draggable || op_open || op_dragging {
                                        set_draggable_ex_style(hwnd, false);
                                    }
                                    if op_dragging {
                                        let _ = ReleaseCapture();
                                    }
                                    LOOP_STATE.with(|cell| {
                                        if let Some(st) = cell.borrow_mut().as_mut() {
                                            st.draggable_style = false;
                                            st.opacity_bar_open = false;
                                            st.opacity_bar_activity = None;
                                            st.opacity_dragging = false;
                                            st.timer_interval_ms = 0;
                                        }
                                    });
                                    let _ = ShowWindow(hwnd, SW_HIDE);
                                    visible.store(false, Ordering::Release);
                                    let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                    continue;
                                }
                                if let Some(cur_rect) = query_client_rect(target) {
                                    if prev_rect != cur_rect {
                                        LOOP_STATE.with(|cell| {
                                            if let Some(st) = cell.borrow_mut().as_mut() {
                                                st.last_rect = cur_rect;
                                            }
                                        });
                                        let (pos_x, pos_y) = compute_corner_pos(
                                            cur_rect,
                                            win_size.0,
                                            win_size.1,
                                            &pos_cfg.0,
                                            pos_cfg.1,
                                            pos_cfg.2,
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

                            if op_dragging {
                                if !is_lbutton_down() {
                                    finish_opacity_drag(hwnd, true);
                                    continue;
                                }
                                step_opacity_cursor(hwnd);
                                continue;
                            }

                            if dragging {
                                if !is_lbutton_down() {
                                    finish_drag(hwnd, true);
                                    let want_ms = if tracked != 0 || op_open { 16 } else { 50 };
                                    if want_ms != 16 {
                                        LOOP_STATE.with(|cell| {
                                            if let Some(st) = cell.borrow_mut().as_mut() {
                                                st.timer_interval_ms = want_ms;
                                            }
                                        });
                                        let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                        let _ = SetTimer(Some(hwnd), TIMER_TRACK_POS, want_ms, None);
                                    }
                                    continue;
                                }
                                step_drag_cursor(hwnd);
                                continue;
                            }

                            let mut cursor_in_win = false;
                            let mut pt = POINT::default();
                            let mut wr = RECT::default();
                            if GetCursorPos(&mut pt).is_ok()
                                && GetWindowRect(hwnd, &mut wr).is_ok()
                                && pt.x >= wr.left
                                && pt.x <= wr.right
                                && pt.y >= wr.top
                                && pt.y <= wr.bottom
                            {
                                cursor_in_win = true;
                            }

                            if op_open {
                                let timed_out = LOOP_STATE.with(|cell| {
                                    let mut opt = cell.borrow_mut();
                                    let Some(st) = opt.as_mut() else {
                                        return false;
                                    };
                                    if cursor_in_win {
                                        st.opacity_bar_activity = Some(Instant::now());
                                        return false;
                                    }
                                    if st
                                        .opacity_bar_activity
                                        .map(|t| t.elapsed() >= OPACITY_BAR_IDLE)
                                        .unwrap_or(true)
                                    {
                                        st.opacity_bar_open = false;
                                        st.opacity_bar_activity = None;
                                        return true;
                                    }
                                    false
                                });
                                if timed_out {
                                    sync_interactive_style(hwnd);
                                    repaint_loop_state(hwnd);
                                    let want_ms = if tracked != 0 { 16 } else { 50 };
                                    if want_ms != 16 {
                                        LOOP_STATE.with(|cell| {
                                            if let Some(st) = cell.borrow_mut().as_mut() {
                                                st.timer_interval_ms = want_ms;
                                            }
                                        });
                                        let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                                        let _ = SetTimer(Some(hwnd), TIMER_TRACK_POS, want_ms, None);
                                    }
                                }
                            }

                            let want_drag = is_ctrl_shift_down() && cursor_in_win;
                            flush_pending_font_size(!want_drag);
                            if want_drag != cur_draggable {
                                sync_drag_highlight(hwnd, want_drag);
                            }
                        }
                    }
                    WM_APP_HIDE => {
                        flush_pending_font_size(true);
                        let (was_capture, had_timer, was_interactive) = LOOP_STATE.with(|cell| {
                            let mut opt = cell.borrow_mut();
                            let Some(st) = opt.as_mut() else {
                                return (false, false, false);
                            };
                            let cap = st.dragging || st.opacity_dragging;
                            let t = st.timer_interval_ms != 0;
                            let ia = st.draggable_style || st.dragging || st.opacity_bar_open || st.opacity_dragging;
                            st.dragging = false;
                            st.draggable_style = false;
                            st.opacity_bar_open = false;
                            st.opacity_bar_activity = None;
                            st.opacity_dragging = false;
                            st.timer_interval_ms = 0;
                            st.tracked_hwnd = 0;
                            (cap, t, ia)
                        });
                        if was_capture {
                            let _ = ReleaseCapture();
                        }
                        if was_interactive {
                            set_draggable_ex_style(hwnd, false);
                        }
                        if had_timer {
                            let _ = KillTimer(Some(hwnd), TIMER_TRACK_POS);
                        }
                        let _ = ShowWindow(hwnd, SW_HIDE);
                        visible.store(false, Ordering::Release);
                    }
                    WM_APP_SHUTDOWN => {
                        flush_pending_font_size(true);
                        let had_timer = LOOP_STATE.with(|cell| {
                            cell.borrow_mut()
                                .take()
                                .map(|st| st.timer_interval_ms != 0)
                                .unwrap_or(false)
                        });
                        if had_timer {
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
            if ClientToScreen(hwnd, &mut tl).as_bool()
                && ClientToScreen(hwnd, &mut br).as_bool()
                && br.x - tl.x >= 200
                && br.y - tl.y >= 150
            {
                return Some((tl.x, tl.y, br.x, br.y));
            }
        }
        None
    }

    #[derive(Clone)]
    pub(super) struct TextSpan {
        pub(super) text: String,
        pub(super) rgb: (u8, u8, u8),
        pub(super) bold: bool,
    }

    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    pub(super) enum RowKind {
        BenchmarkRec,
        Hardware,
        CoreGrid,
        FpsHero,
        Playtime,
        FrametimeGraph,
    }

    pub(super) struct HudRow {
        pub(super) label: String,
        pub(super) label_rgb: (u8, u8, u8),
        pub(super) spans: Vec<TextSpan>,
        pub(super) kind: RowKind,
        pub(super) separator_before: bool,
        pub(super) dot_rgb: Option<(u8, u8, u8)>,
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

    fn span(text: String, rgb: (u8, u8, u8)) -> TextSpan {
        TextSpan {
            text,
            rgb,
            bold: false,
        }
    }

    fn span_bold(text: String, rgb: (u8, u8, u8)) -> TextSpan {
        TextSpan {
            text,
            rgb,
            bold: true,
        }
    }

    pub(super) fn format_disk_speed(mb_s: f64) -> String {
        let mb = mb_s.max(0.0);
        if mb >= 100.0 {
            format!("{}MB/s", mb.round() as i64)
        } else if mb >= 1.0 {
            format!("{:.1}MB/s", mb)
        } else {
            let kb = (mb * 1024.0).round() as i64;
            format!("{}KB/s", kb)
        }
    }

    pub(super) fn format_net_speed(kb_s: f64) -> String {
        let kb = kb_s.max(0.0);
        if kb >= 1024.0 {
            let mb = kb / 1024.0;
            if mb >= 100.0 {
                format!("{}MB/s", mb.round() as i64)
            } else {
                format!("{:.1}MB/s", mb)
            }
        } else {
            format!("{}KB/s", kb.round() as i64)
        }
    }

    struct MetricEntry {
        key: &'static str,
        short_label: &'static str,
        spans: Vec<TextSpan>,
        solo_spans: Option<Vec<TextSpan>>,
    }

    impl MetricEntry {
        fn single(key: &'static str, short_label: &'static str, sp: TextSpan) -> Self {
            Self {
                key,
                short_label,
                spans: vec![sp],
                solo_spans: None,
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn push_horizontal_row(
        rows: &mut Vec<HudRow>,
        primary_label: String,
        label_rgb: (u8, u8, u8),
        kind: RowKind,
        primary_dot: Option<(u8, u8, u8)>,
        entries: Vec<MetricEntry>,
        take_bench_sep: &mut impl FnMut() -> bool,
    ) {
        if entries.is_empty() {
            return;
        }
        let mut spans = Vec::new();
        for e in entries {
            spans.extend(e.spans);
        }
        rows.push(HudRow {
            label: primary_label,
            label_rgb,
            spans,
            kind,
            separator_before: take_bench_sep(),
            dot_rgb: primary_dot,
        });
    }

    /// Renders user-defined vertical sub-rows (1..N values per line, no artificial 2-item cap).
    /// - When `primary_label` is `Some(lbl)`, the sub-row containing `primary_key` (or the first
    ///   non-empty sub-row if no `primary_key` match exists) gets `lbl`, and subsequent sub-rows
    ///   use `multi_fallback_label` (if 2+ entries and provided) or `first.short_label`.
    /// - When `primary_label` is `None`, each sub-row uses `multi_fallback_label` when 2+ entries
    ///   share the row, otherwise `first.short_label` with `solo_spans` (clean value formatting).
    #[allow(clippy::too_many_arguments)]
    fn push_vertical_subrows(
        rows: &mut Vec<HudRow>,
        primary_label: Option<String>,
        primary_key: Option<&'static str>,
        multi_fallback_label: Option<&str>,
        label_rgb: (u8, u8, u8),
        kind: RowKind,
        primary_dot: Option<(u8, u8, u8)>,
        sub_rows: Vec<Vec<MetricEntry>>,
        take_bench_sep: &mut impl FnMut() -> bool,
    ) {
        let has_primary_key_row = primary_key.is_some_and(|pk| {
            sub_rows
                .iter()
                .any(|g| g.iter().any(|e| e.key == pk))
        });
        let mut row_idx = 0usize;
        for group_entries in sub_rows {
            if group_entries.is_empty() {
                continue;
            }
            let first = &group_entries[0];
            let is_primary_row = primary_label.is_some()
                && match primary_key {
                    Some(pk) if has_primary_key_row => group_entries.iter().any(|e| e.key == pk),
                    _ => row_idx == 0,
                };
            let primary_lbl = if is_primary_row {
                primary_label.as_deref()
            } else {
                None
            };
            let multi_lbl = if !is_primary_row && group_entries.len() > 1 {
                multi_fallback_label
            } else {
                None
            };
            let mut line_spans = Vec::new();
            let row_label = if let Some(lbl) = primary_lbl {
                line_spans.extend(first.spans.iter().cloned());
                lbl.to_string()
            } else if let Some(lbl) = multi_lbl {
                line_spans.extend(first.spans.iter().cloned());
                lbl.to_string()
            } else {
                if let Some(ref solo) = first.solo_spans {
                    line_spans.extend(solo.iter().cloned());
                } else {
                    line_spans.extend(first.spans.iter().cloned());
                }
                first.short_label.to_string()
            };
            for entry in group_entries.iter().skip(1) {
                line_spans.extend(entry.spans.iter().cloned());
            }
            rows.push(HudRow {
                label: row_label,
                label_rgb,
                spans: line_spans,
                kind,
                separator_before: take_bench_sep(),
                dot_rgb: if is_primary_row { primary_dot } else { None },
            });
            row_idx += 1;
        }
    }

    fn classify_bottleneck(gpu_busy_ms: f64, frametime_ms: f64) -> Option<(&'static str, (u8, u8, u8))> {
        if frametime_ms <= 0.1 || gpu_busy_ms < 0.0 {
            return None;
        }
        let ratio = gpu_busy_ms / frametime_ms;
        if ratio >= 0.90 {
            Some(("GPU Bound", (52, 211, 153)))
        } else if ratio >= 0.78 {
            Some(("Balanced", (251, 191, 36)))
        } else {
            Some(("CPU Bound", (248, 113, 113)))
        }
    }

    pub(super) fn build_rows(frame: &OverlayFrame) -> Vec<HudRow> {
        let cfg = &frame.config;
        let hw = &frame.hw;
        let s = &frame.sensors;
        let mut rows: Vec<HudRow> = Vec::new();

        // Precision Telemetry Instrument palette aligned with IGT Carbon Graphite tokens
        const SKY: (u8, u8, u8) = (56, 189, 248);       // CPU channel & Graphics API
        const AMBER: (u8, u8, u8) = (245, 158, 11);     // GPU channel & 1% Low
        const AMBER_SOFT: (u8, u8, u8) = (251, 191, 36);// Power Watts
        const VIOLET: (u8, u8, u8) = (167, 139, 250);   // RAM channel
        const TEAL: (u8, u8, u8) = (45, 212, 191);      // DISK channel
        const BLUE_NET: (u8, u8, u8) = (96, 165, 250);  // NET channel (#60a5fa)
        const ROSE: (u8, u8, u8) = (244, 114, 182);     // LSFG channel (#f472b6)
        const CYAN_FG: (u8, u8, u8) = (103, 232, 249);  // In-game FrameGen tech badge
        const EMERALD: (u8, u8, u8) = (52, 211, 153);   // Primary FPS hero signal
        const EMERALD_SOFT: (u8, u8, u8) = (110, 231, 183); // Avg FPS signal
        const INK_PRIMARY: (u8, u8, u8) = (241, 245, 249);
        const INK_MUTED: (u8, u8, u8) = (148, 163, 184);
        const ORANGE: (u8, u8, u8) = (251, 146, 60);    // 0.1% Low & warm temp
        const RED: (u8, u8, u8) = (248, 113, 113);      // Critical temp & REC

        // 0. Active Benchmark Recorder banner (if Ctrl+Shift+B is recording)
        if let Some(rem) = frame.benchmark_remaining_s {
            rows.push(HudRow {
                label: "Benchmark".to_string(),
                label_rgb: RED,
                spans: vec![
                    span_bold(format!("REC {}s", rem), AMBER_SOFT),
                    span("(Ctrl+Shift+B)".to_string(), INK_MUTED),
                ],
                kind: RowKind::BenchmarkRec,
                separator_before: false,
                dot_rgb: Some(RED),
            });
        }

        let mut pending_bench_sep = !rows.is_empty();
        let mut take_bench_sep = || std::mem::take(&mut pending_bench_sep);
        let is_vertical = cfg.layout.eq_ignore_ascii_case("vertical");
        let orders = cfg.metric_orders.normalized();
        let vgroups = cfg.vertical_groups.normalized();

        for section in cfg.active_row_order() {
            match section.as_str() {
                "cpu" => {
                    let cpu_entry = |key: &str| -> Option<MetricEntry> {
                        match key {
                            "usage" if cfg.show_cpu_usage => {
                                let txt = s
                                    .cpu_usage
                                    .map(|v| format!("{}%", v.round() as i64))
                                    .unwrap_or_else(|| "--%".to_string());
                                Some(MetricEntry::single("usage", "CPU Usage", span(txt, INK_PRIMARY)))
                            }
                            "temp" if cfg.show_cpu_temp => s.cpu_temp.map(|t| {
                                let rgb = if t >= 85.0 {
                                    RED
                                } else if t >= 75.0 {
                                    ORANGE
                                } else {
                                    INK_PRIMARY
                                };
                                MetricEntry::single(
                                    "temp",
                                    "CPU Temp",
                                    span(format!("{}°C", t.round() as i64), rgb),
                                )
                            }),
                            "clock" if cfg.show_cpu_clock => s.cpu_clock_mhz.map(|clk| {
                                MetricEntry::single(
                                    "clock",
                                    "CPU Clock",
                                    span(format!("{}MHz", clk.round() as i64), INK_MUTED),
                                )
                            }),
                            "power" if cfg.show_cpu_power => {
                                s.cpu_power_w.filter(|&w| w >= 0.5).map(|w| {
                                    MetricEntry::single(
                                        "power",
                                        "CPU Power",
                                        span(format!("{}W", w.round() as i64), AMBER_SOFT),
                                    )
                                })
                            }
                            _ => None,
                        }
                    };

                    let push_core_rows = |rows: &mut Vec<HudRow>,
                                          take_sep: &mut dyn FnMut() -> bool| {
                        if !(cfg.show_cpu && cfg.show_cpu_cores && !s.cpu_per_core_usage.is_empty())
                        {
                            return;
                        }
                        let cores_label = if is_vertical {
                            "CPU Cores".to_string()
                        } else {
                            format!("Cores ({}C/{}T)", hw.cpu_cores, hw.cpu_threads)
                        };
                        let entries = format_physical_core_entries(
                            &s.cpu_per_core_usage,
                            &hw.cpu_core_topology,
                            hw.cpu_cores,
                        );
                        let has_smt = entries.iter().any(|(txt, _)| txt.contains('/'));
                        let per_row = if is_vertical {
                            2
                        } else if has_smt && entries.len() > 4 {
                            3
                        } else {
                            4
                        };
                        for (chunk_idx, chunk) in entries.chunks(per_row).enumerate() {
                            let mut spans = Vec::new();
                            for (text, max_pct) in chunk {
                                let rgb = if *max_pct >= 90 {
                                    RED
                                } else if *max_pct >= 70 {
                                    AMBER_SOFT
                                } else {
                                    INK_PRIMARY
                                };
                                spans.push(span(text.clone(), rgb));
                            }
                            rows.push(HudRow {
                                label: if chunk_idx == 0 {
                                    cores_label.clone()
                                } else {
                                    String::new()
                                },
                                label_rgb: SKY,
                                spans,
                                kind: RowKind::CoreGrid,
                                separator_before: chunk_idx == 0 && take_sep(),
                                dot_rgb: None,
                            });
                        }
                    };

                    if cfg.show_cpu {
                        let label = if !cfg.custom_cpu_label.trim().is_empty() {
                            cfg.custom_cpu_label.trim().to_string()
                        } else {
                            hw.cpu_short_name.clone()
                        };
                        if is_vertical {
                            let has_usage_row = cfg.show_cpu_usage
                                && vgroups.cpu.iter().any(|r| {
                                    r.iter().any(|k| k == "usage" && cpu_entry(k).is_some())
                                });
                            let mut cpu_row_idx = 0usize;
                            for r in &vgroups.cpu {
                                let has_cores = r.iter().any(|k| k == "cores");
                                let group_entries: Vec<MetricEntry> =
                                    r.iter().filter_map(|k| cpu_entry(k)).collect();
                                if !group_entries.is_empty() {
                                    let first = &group_entries[0];
                                    let is_primary = if has_usage_row {
                                        group_entries.iter().any(|e| e.key == "usage")
                                    } else {
                                        cpu_row_idx == 0
                                    };
                                    let row_label = if is_primary {
                                        label.clone()
                                    } else {
                                        first.short_label.to_string()
                                    };
                                    let mut line_spans = Vec::new();
                                    for e in &group_entries {
                                        line_spans.extend(e.spans.iter().cloned());
                                    }
                                    rows.push(HudRow {
                                        label: row_label,
                                        label_rgb: SKY,
                                        spans: line_spans,
                                        kind: RowKind::Hardware,
                                        separator_before: take_bench_sep(),
                                        dot_rgb: None,
                                    });
                                    cpu_row_idx += 1;
                                }
                                if has_cores {
                                    push_core_rows(&mut rows, &mut take_bench_sep);
                                }
                            }
                        } else {
                            let entries: Vec<MetricEntry> =
                                orders.cpu.iter().filter_map(|k| cpu_entry(k)).collect();
                            push_horizontal_row(
                                &mut rows,
                                label,
                                SKY,
                                RowKind::Hardware,
                                None,
                                entries,
                                &mut take_bench_sep,
                            );
                            push_core_rows(&mut rows, &mut take_bench_sep);
                        }
                    }
                }
                "gpu" => {
                    if cfg.show_gpu {
                        let gpu_entry = |key: &str| -> Option<MetricEntry> {
                            match key {
                                "usage" if cfg.show_gpu_usage => {
                                    let txt = s
                                        .gpu_usage
                                        .map(|v| format!("{}%", v.round() as i64))
                                        .unwrap_or_else(|| "--%".to_string());
                                    Some(MetricEntry::single(
                                        "usage",
                                        "GPU Usage",
                                        span(txt, INK_PRIMARY),
                                    ))
                                }
                                "temp" if cfg.show_gpu_temp => s.gpu_temp.map(|t| {
                                    let rgb = if t >= 83.0 {
                                        RED
                                    } else if t >= 74.0 {
                                        ORANGE
                                    } else {
                                        INK_PRIMARY
                                    };
                                    MetricEntry::single(
                                        "temp",
                                        "GPU Temp",
                                        span(format!("{}°C", t.round() as i64), rgb),
                                    )
                                }),
                                "vram" if cfg.show_gpu_vram => s.vram_used_mb.map(|vram| {
                                    let used = vram.round() as i64;
                                    let vram_txt = if hw.primary_gpu_vram_mb >= 512
                                        && (used as f64) <= (hw.primary_gpu_vram_mb as f64) * 1.15
                                    {
                                        format!("{}/{}MB", used, hw.primary_gpu_vram_mb)
                                    } else {
                                        format!("{}MB", used)
                                    };
                                    MetricEntry::single("vram", "VRAM", span(vram_txt, INK_PRIMARY))
                                }),
                                "clock" if cfg.show_gpu_clock => s.gpu_clock_mhz.map(|clk| {
                                    MetricEntry::single(
                                        "clock",
                                        "GPU Clock",
                                        span(format!("{}MHz", clk.round() as i64), INK_MUTED),
                                    )
                                }),
                                "power" if cfg.show_gpu_power => {
                                    s.gpu_power_w.filter(|&w| w >= 0.5).map(|w| {
                                        MetricEntry::single(
                                            "power",
                                            "GPU Power",
                                            span(format!("{}W", w.round() as i64), AMBER_SOFT),
                                        )
                                    })
                                }
                                _ => None,
                            }
                        };
                        let label = if !cfg.custom_gpu_label.trim().is_empty() {
                            cfg.custom_gpu_label.trim().to_string()
                        } else {
                            hw.primary_gpu_short_name.clone()
                        };
                        if is_vertical {
                            let sub_rows: Vec<Vec<MetricEntry>> = vgroups
                                .gpu
                                .iter()
                                .map(|r| r.iter().filter_map(|k| gpu_entry(k)).collect())
                                .collect();
                            push_vertical_subrows(
                                &mut rows,
                                Some(label),
                                Some("usage"),
                                None,
                                AMBER,
                                RowKind::Hardware,
                                None,
                                sub_rows,
                                &mut take_bench_sep,
                            );
                        } else {
                            let entries: Vec<MetricEntry> =
                                orders.gpu.iter().filter_map(|k| gpu_entry(k)).collect();
                            push_horizontal_row(
                                &mut rows,
                                label,
                                AMBER,
                                RowKind::Hardware,
                                None,
                                entries,
                                &mut take_bench_sep,
                            );
                        }
                    }
                }
                "ram" => {
                    if cfg.show_ram && (cfg.show_ram_game || cfg.show_ram_system) {
                        let total_gb = (hw.ram_total_mb as f64 / 1024.0).round() as i64;
                        let has_game = cfg.show_ram_game && s.game_ram_used_mb.is_some();
                        let ram_entry = |key: &str| -> Option<MetricEntry> {
                            match key {
                                "game" if cfg.show_ram_game => s.game_ram_used_mb.map(|g_mb| {
                                    MetricEntry::single(
                                        "game",
                                        "Game RAM",
                                        span(format!("{}MB", g_mb.round() as i64), INK_PRIMARY),
                                    )
                                }),
                                "system" if cfg.show_ram_system => s.ram_used_mb.map(|sys_mb| {
                                    let sys_gb = sys_mb / 1024.0;
                                    let txt = if has_game {
                                        format!("({:.1}/{}GB)", sys_gb, total_gb)
                                    } else {
                                        format!("{:.1}/{}GB", sys_gb, total_gb)
                                    };
                                    MetricEntry {
                                        key: "system",
                                        short_label: "Sys RAM",
                                        spans: vec![span(
                                            txt,
                                            if has_game { INK_MUTED } else { INK_PRIMARY },
                                        )],
                                        solo_spans: Some(vec![span(
                                            format!("{:.1}/{}GB", sys_gb, total_gb),
                                            INK_PRIMARY,
                                        )]),
                                    }
                                }),
                                _ => None,
                            }
                        };
                        if is_vertical {
                            let sub_rows: Vec<Vec<MetricEntry>> = vgroups
                                .ram
                                .iter()
                                .map(|r| r.iter().filter_map(|k| ram_entry(k)).collect())
                                .collect();
                            push_vertical_subrows(
                                &mut rows,
                                None,
                                None,
                                Some(hw.ram_short_label.as_str()),
                                VIOLET,
                                RowKind::Hardware,
                                None,
                                sub_rows,
                                &mut take_bench_sep,
                            );
                        } else {
                            let entries: Vec<MetricEntry> =
                                orders.ram.iter().filter_map(|k| ram_entry(k)).collect();
                            push_horizontal_row(
                                &mut rows,
                                hw.ram_short_label.clone(),
                                VIOLET,
                                RowKind::Hardware,
                                None,
                                entries,
                                &mut take_bench_sep,
                            );
                        }
                    }
                }
                "disk" => {
                    if cfg.show_disk
                        && (cfg.show_disk_speed
                            || cfg.show_disk_temp
                            || cfg.show_disk_active
                            || cfg.show_disk_response)
                    {
                        let disk_entry = |key: &str| -> Option<MetricEntry> {
                            match key {
                                "speed" if cfg.show_disk_speed => {
                                    let mut sp = Vec::new();
                                    if let Some(r_mb) = s.disk_read_mb_s {
                                        sp.push(span(
                                            format!("R {}", format_disk_speed(r_mb)),
                                            INK_PRIMARY,
                                        ));
                                    }
                                    if let Some(w_mb) = s.disk_write_mb_s {
                                        sp.push(span(
                                            format!("W {}", format_disk_speed(w_mb)),
                                            INK_PRIMARY,
                                        ));
                                    }
                                    if sp.is_empty() {
                                        None
                                    } else {
                                        Some(MetricEntry {
                                            key: "speed",
                                            short_label: "Disk I/O",
                                            spans: sp,
                                            solo_spans: None,
                                        })
                                    }
                                }
                                "active" if cfg.show_disk_active => s.disk_active_pct.map(|act| {
                                    let col = if act >= 95.0 {
                                        RED
                                    } else if act >= 80.0 {
                                        AMBER_SOFT
                                    } else {
                                        INK_MUTED
                                    };
                                    MetricEntry::single(
                                        "active",
                                        "Disk Active",
                                        span(format!("{}%", act.round() as i64), col),
                                    )
                                }),
                                "response" if cfg.show_disk_response => {
                                    s.disk_response_ms.map(|ms| {
                                        let col = if ms >= 100.0 {
                                            RED
                                        } else if ms >= 30.0 {
                                            AMBER_SOFT
                                        } else {
                                            INK_MUTED
                                        };
                                        let txt = if ms >= 10.0 || ms < 0.05 {
                                            format!("{}ms", ms.round() as i64)
                                        } else {
                                            format!("{:.1}ms", ms)
                                        };
                                        MetricEntry::single("response", "Disk Lat", span(txt, col))
                                    })
                                }
                                "temp" if cfg.show_disk_temp => {
                                    let val = s.disk_temp.or(if frame.is_preview {
                                        Some(42.0)
                                    } else {
                                        None
                                    })?;
                                    let col = if val >= 70.0 {
                                        RED
                                    } else if val >= 58.0 {
                                        AMBER_SOFT
                                    } else {
                                        INK_PRIMARY
                                    };
                                    Some(MetricEntry::single(
                                        "temp",
                                        "Disk Temp",
                                        span(format!("{}°C", val.round() as i64), col),
                                    ))
                                }
                                _ => None,
                            }
                        };
                        let disk_label = crate::sensors::format_disk_label(
                            s.disk_drive.as_deref(),
                            s.disk_media_type.as_deref(),
                        );
                        if is_vertical {
                            let sub_rows: Vec<Vec<MetricEntry>> = vgroups
                                .disk
                                .iter()
                                .map(|r| r.iter().filter_map(|k| disk_entry(k)).collect())
                                .collect();
                            push_vertical_subrows(
                                &mut rows,
                                Some(disk_label),
                                Some("speed"),
                                None,
                                TEAL,
                                RowKind::Hardware,
                                None,
                                sub_rows,
                                &mut take_bench_sep,
                            );
                        } else {
                            let entries: Vec<MetricEntry> =
                                orders.disk.iter().filter_map(|k| disk_entry(k)).collect();
                            push_horizontal_row(
                                &mut rows,
                                disk_label,
                                TEAL,
                                RowKind::Hardware,
                                None,
                                entries,
                                &mut take_bench_sep,
                            );
                        }
                    }
                }
                "network" => {
                    if cfg.show_network && (cfg.show_net_down || cfg.show_net_up) {
                        let net_entry = |key: &str| -> Option<MetricEntry> {
                            match key {
                                "down" if cfg.show_net_down => {
                                    let val = s.net_down_kb_s.or(if frame.is_preview {
                                        Some(1433.6)
                                    } else {
                                        None
                                    })?;
                                    Some(MetricEntry::single(
                                        "down",
                                        "Download",
                                        span(format!("↓ {}", format_net_speed(val)), INK_PRIMARY),
                                    ))
                                }
                                "up" if cfg.show_net_up => {
                                    let val = s.net_up_kb_s.or(if frame.is_preview {
                                        Some(240.0)
                                    } else {
                                        None
                                    })?;
                                    Some(MetricEntry::single(
                                        "up",
                                        "Upload",
                                        span(format!("↑ {}", format_net_speed(val)), INK_MUTED),
                                    ))
                                }
                                _ => None,
                            }
                        };
                        if is_vertical {
                            let sub_rows: Vec<Vec<MetricEntry>> = vgroups
                                .network
                                .iter()
                                .map(|r| r.iter().filter_map(|k| net_entry(k)).collect())
                                .collect();
                            push_vertical_subrows(
                                &mut rows,
                                None,
                                None,
                                Some("Network"),
                                BLUE_NET,
                                RowKind::Hardware,
                                None,
                                sub_rows,
                                &mut take_bench_sep,
                            );
                        } else {
                            let entries: Vec<MetricEntry> =
                                orders.network.iter().filter_map(|k| net_entry(k)).collect();
                            push_horizontal_row(
                                &mut rows,
                                "Network".to_string(),
                                BLUE_NET,
                                RowKind::Hardware,
                                None,
                                entries,
                                &mut take_bench_sep,
                            );
                        }
                    }
                }
                "fps" => {
                    if cfg.show_fps {
                        let fps_entry = |key: &str| -> Option<MetricEntry> {
                            match key {
                                "fps" => {
                                    let mut primary_spans = Vec::new();
                                    if let Some(ref api) = frame.graphics_api {
                                        primary_spans.push(span_bold(api.clone(), SKY));
                                    }
                                    let fps_txt = frame
                                        .fps
                                        .map(|v| format!("{} FPS", v.round() as i64))
                                        .unwrap_or_else(|| "-- FPS".to_string());
                                    primary_spans.push(span_bold(fps_txt, EMERALD));
                                    Some(MetricEntry {
                                        key: "fps",
                                        short_label: "FPS",
                                        spans: primary_spans,
                                        solo_spans: None,
                                    })
                                }
                                "framegen" if cfg.show_fps_framegen => {
                                    if let (Some(ref tech), Some(base), Some(out)) =
                                        (&frame.framegen_tech, frame.base_fps, frame.fps)
                                    {
                                        let b = base.round() as i64;
                                        let o = out.round() as i64;
                                        Some(MetricEntry {
                                            key: "framegen",
                                            short_label: "FrameGen",
                                            spans: vec![
                                                span_bold(tech.clone(), CYAN_FG),
                                                span_bold(format!("{b}→{o}"), EMERALD),
                                            ],
                                            solo_spans: Some(vec![
                                                span_bold(tech.clone(), CYAN_FG),
                                                span_bold(format!("{b}→{o} FPS"), EMERALD),
                                            ]),
                                        })
                                    } else {
                                        None
                                    }
                                }
                                "avg" if cfg.show_fps_avg => frame.fps_avg.map(|avg| {
                                    let n = avg.round() as i64;
                                    MetricEntry {
                                        key: "avg",
                                        short_label: "Avg FPS",
                                        spans: vec![span(format!("{n}(Avg)"), EMERALD_SOFT)],
                                        solo_spans: Some(vec![span(
                                            format!("{n} FPS"),
                                            EMERALD_SOFT,
                                        )]),
                                    }
                                }),
                                "low1" if cfg.show_fps_low1 => frame.fps_low1.map(|low1| {
                                    let n = low1.round() as i64;
                                    MetricEntry {
                                        key: "low1",
                                        short_label: "1% Low",
                                        spans: vec![span(format!("{n}(1%)"), AMBER_SOFT)],
                                        solo_spans: Some(vec![span(
                                            format!("{n} FPS"),
                                            AMBER_SOFT,
                                        )]),
                                    }
                                }),
                                "low01" if cfg.show_fps_low01 => frame.fps_low01.map(|low01| {
                                    let n = low01.round() as i64;
                                    MetricEntry {
                                        key: "low01",
                                        short_label: "0.1% Low",
                                        spans: vec![span(format!("{n}(0.1%)"), ORANGE)],
                                        solo_spans: Some(vec![span(format!("{n} FPS"), ORANGE)]),
                                    }
                                }),
                                "frametime" if cfg.show_fps_frametime => {
                                    frame.frametime_ms.map(|ft| {
                                        MetricEntry::single(
                                            "frametime",
                                            "Frametime",
                                            span(format!("{:.1}ms", ft), INK_MUTED),
                                        )
                                    })
                                }
                                "latency" if cfg.show_fps_latency => {
                                    frame.display_latency_ms.map(|lat| MetricEntry {
                                        key: "latency",
                                        short_label: "Latency",
                                        spans: vec![span(format!("{:.1}ms(Lat)", lat), SKY)],
                                        solo_spans: Some(vec![span(format!("{:.1}ms", lat), SKY)]),
                                    })
                                }
                                _ => None,
                            }
                        };

                        let live_dot = if frame.is_preview {
                            Some(if frame.preview_phase.is_multiple_of(2) {
                                EMERALD
                            } else {
                                (110, 231, 183)
                            })
                        } else {
                            None
                        };

                        if is_vertical {
                            let sub_rows: Vec<Vec<MetricEntry>> = vgroups
                                .fps
                                .iter()
                                .map(|r| r.iter().filter_map(|k| fps_entry(k)).collect())
                                .collect();
                            push_vertical_subrows(
                                &mut rows,
                                Some(frame.game_name.clone()),
                                Some("fps"),
                                None,
                                INK_PRIMARY,
                                RowKind::FpsHero,
                                live_dot,
                                sub_rows,
                                &mut take_bench_sep,
                            );
                        } else {
                            let mut entries = Vec::new();
                            if let Some(e) = fps_entry("fps") {
                                entries.push(e);
                            }
                            entries.extend(orders.fps.iter().filter_map(|k| fps_entry(k)));
                            push_horizontal_row(
                                &mut rows,
                                frame.game_name.clone(),
                                INK_PRIMARY,
                                RowKind::FpsHero,
                                live_dot,
                                entries,
                                &mut take_bench_sep,
                            );
                        }
                    }
                }
                "bottleneck" => {
                    if cfg.show_bottleneck
                        && (cfg.show_bottleneck_busy || cfg.show_bottleneck_frametime)
                    {
                        let status = frame
                            .gpu_busy_ms
                            .zip(frame.frametime_ms)
                            .and_then(|(b, ft)| classify_bottleneck(b, ft));
                        let make_pair_spans = |busy: f64, ft: f64| -> Vec<TextSpan> {
                            let mut sp = Vec::new();
                            if let Some((lbl, col)) = status {
                                sp.push(span_bold(lbl.to_string(), col));
                            }
                            sp.push(span(format!("{busy:.1}/{ft:.1}ms"), INK_PRIMARY));
                            sp
                        };
                        let make_busy_spans = |busy: f64| -> Vec<TextSpan> {
                            if let Some((lbl, col)) = status {
                                vec![
                                    span_bold(lbl.to_string(), col),
                                    span(format!("{busy:.1}ms"), INK_PRIMARY),
                                ]
                            } else {
                                vec![span(format!("{busy:.1}ms"), AMBER_SOFT)]
                            }
                        };
                        let make_ft_spans = |ft: f64| -> Vec<TextSpan> {
                            vec![span(format!("{ft:.1}ms"), INK_PRIMARY)]
                        };

                        if is_vertical {
                            for r in &vgroups.bottleneck {
                                let row_busy = if cfg.show_bottleneck_busy
                                    && r.iter().any(|k| k == "busy")
                                {
                                    frame.gpu_busy_ms
                                } else {
                                    None
                                };
                                let row_ft = if cfg.show_bottleneck_frametime
                                    && r.iter().any(|k| k == "frametime")
                                {
                                    frame.frametime_ms
                                } else {
                                    None
                                };
                                match (row_busy, row_ft) {
                                    (Some(b), Some(ft)) => rows.push(HudRow {
                                        label: "Bottleneck".to_string(),
                                        label_rgb: ORANGE,
                                        spans: make_pair_spans(b, ft),
                                        kind: RowKind::Hardware,
                                        separator_before: take_bench_sep(),
                                        dot_rgb: None,
                                    }),
                                    (Some(b), None) => rows.push(HudRow {
                                        label: "GPU Busy".to_string(),
                                        label_rgb: ORANGE,
                                        spans: make_busy_spans(b),
                                        kind: RowKind::Hardware,
                                        separator_before: take_bench_sep(),
                                        dot_rgb: None,
                                    }),
                                    (None, Some(ft)) => rows.push(HudRow {
                                        label: "Frametime".to_string(),
                                        label_rgb: ORANGE,
                                        spans: make_ft_spans(ft),
                                        kind: RowKind::Hardware,
                                        separator_before: take_bench_sep(),
                                        dot_rgb: None,
                                    }),
                                    (None, None) => {}
                                }
                            }
                        } else {
                            let busy_opt = if cfg.show_bottleneck_busy {
                                frame.gpu_busy_ms
                            } else {
                                None
                            };
                            let ft_opt = if cfg.show_bottleneck_frametime {
                                frame.frametime_ms
                            } else {
                                None
                            };
                            let spans = match (busy_opt, ft_opt) {
                                (Some(b), Some(ft)) => make_pair_spans(b, ft),
                                (Some(b), None) => make_busy_spans(b),
                                (None, Some(ft)) => make_ft_spans(ft),
                                (None, None) => Vec::new(),
                            };
                            if !spans.is_empty() {
                                rows.push(HudRow {
                                    label: "Bottleneck".to_string(),
                                    label_rgb: ORANGE,
                                    spans,
                                    kind: RowKind::Hardware,
                                    separator_before: take_bench_sep(),
                                    dot_rgb: None,
                                });
                            }
                        }
                    }
                }
                "lsfg" => {
                    if cfg.show_lsfg
                        && (frame.lsfg_active || frame.is_preview)
                        && (cfg.show_lsfg_fps || cfg.show_lsfg_res)
                    {
                        let lsfg_entry = |key: &str| -> Option<MetricEntry> {
                            match key {
                                "fps" if cfg.show_lsfg_fps => {
                                    let out = frame.lsfg_output_fps?;
                                    let out_i = out.round() as i64;
                                    let base_opt = if frame.is_preview {
                                        Some(60.0)
                                    } else {
                                        frame.fps
                                    };
                                    let mult_str = frame.lsfg_multiplier.map(|m| {
                                        if (m - m.round()).abs() < 0.05 {
                                            format!("{}x", m.round() as i64)
                                        } else {
                                            format!("{:.1}x", m)
                                        }
                                    });
                                    let mut sp = Vec::new();
                                    let fps_str = match base_opt {
                                        Some(b) => format!("{}→{} FPS", b.round() as i64, out_i),
                                        None => format!("{} FPS", out_i),
                                    };
                                    sp.push(span_bold(fps_str, EMERALD));
                                    if let Some(ms) = mult_str {
                                        sp.push(span_bold(ms, ROSE));
                                    }
                                    Some(MetricEntry {
                                        key: "fps",
                                        short_label: "LSFG FPS",
                                        spans: sp,
                                        solo_spans: None,
                                    })
                                }
                                "res" if cfg.show_lsfg_res => {
                                    frame.lsfg_resolution.as_ref().map(|res| {
                                        MetricEntry::single(
                                            "res",
                                            "LSFG Res",
                                            span(res.clone(), INK_PRIMARY),
                                        )
                                    })
                                }
                                _ => None,
                            }
                        };
                        if is_vertical {
                            let sub_rows: Vec<Vec<MetricEntry>> = vgroups
                                .lsfg
                                .iter()
                                .map(|r| r.iter().filter_map(|k| lsfg_entry(k)).collect())
                                .collect();
                            push_vertical_subrows(
                                &mut rows,
                                Some("LSFG".to_string()),
                                Some("fps"),
                                None,
                                ROSE,
                                RowKind::Hardware,
                                None,
                                sub_rows,
                                &mut take_bench_sep,
                            );
                        } else {
                            let entries: Vec<MetricEntry> =
                                orders.lsfg.iter().filter_map(|k| lsfg_entry(k)).collect();
                            push_horizontal_row(
                                &mut rows,
                                "LSFG".to_string(),
                                ROSE,
                                RowKind::Hardware,
                                None,
                                entries,
                                &mut take_bench_sep,
                            );
                        }
                    }
                }
                "playtime" => {
                    let show_today = cfg.playtime_mode == "both" || cfg.playtime_mode == "today";
                    let show_all = cfg.playtime_mode == "both" || cfg.playtime_mode == "all_time";
                    if show_today {
                        rows.push(HudRow {
                            label: "Today".to_string(),
                            label_rgb: INK_MUTED,
                            spans: vec![span(fmt_playtime(frame.today_s), INK_PRIMARY)],
                            kind: RowKind::Playtime,
                            separator_before: take_bench_sep(),
                            dot_rgb: None,
                        });
                    }
                    if show_all {
                        rows.push(HudRow {
                            label: "All Time".to_string(),
                            label_rgb: INK_MUTED,
                            spans: vec![span(fmt_playtime(frame.all_time_s), INK_PRIMARY)],
                            kind: RowKind::Playtime,
                            separator_before: take_bench_sep(),
                            dot_rgb: None,
                        });
                    }
                }
                "graph" if cfg.show_frametime_graph && frame.frametime_history.len() >= 2 => {
                    rows.push(HudRow {
                        label: String::new(),
                        label_rgb: INK_PRIMARY,
                        spans: Vec::new(),
                        kind: RowKind::FrametimeGraph,
                        separator_before: take_bench_sep(),
                        dot_rgb: None,
                    });
                }
                _ => {}
            }
        }

        rows
    }

    #[inline]
    #[allow(clippy::too_many_arguments)]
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

    #[inline]
    fn rounded_rect_sdf(px: f32, py: f32, x0: f32, y0: f32, rw: f32, rh: f32, rad: f32) -> f32 {
        let half_w = rw * 0.5;
        let half_h = rh * 0.5;
        let r = rad.min(half_w).min(half_h);
        let cx = x0 + half_w;
        let cy = y0 + half_h;
        let qx = (px - cx).abs() - (half_w - r);
        let qy = (py - cy).abs() - (half_h - r);
        let ox = qx.max(0.0);
        let oy = qy.max(0.0);
        (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - r
    }

    /// Renders a smooth SDF anti-aliased Carbon Graphite telemetry card with soft outer drop-shadow,
    /// subtle vertical graphite gradient, crisp hairline perimeter border, and top inner highlight sheen.
    #[allow(clippy::too_many_arguments)]
    fn fill_telemetry_card(
        buf: &mut [u32],
        buf_w: i32,
        buf_h: i32,
        x0: i32,
        y0: i32,
        card_w: i32,
        card_h: i32,
        radius: f32,
    ) {
        let fx0 = x0 as f32;
        let fy0 = y0 as f32;
        let fw = card_w as f32;
        let fh = card_h as f32;

        // 1. Soft ambient drop-shadow cast beneath the card
        let sh_spread = 5.5_f32;
        let sy_start = (y0 - 2).max(0);
        let sy_end = (y0 + card_h + 7).min(buf_h);
        let sx_start = (x0 - 5).max(0);
        let sx_end = (x0 + card_w + 5).min(buf_w);
        for y in sy_start..sy_end {
            let py = y as f32 + 0.5;
            for x in sx_start..sx_end {
                let px = x as f32 + 0.5;
                let sd_card = rounded_rect_sdf(px, py, fx0, fy0, fw, fh, radius);
                if sd_card <= -0.5 {
                    continue;
                }
                let sd_sh = rounded_rect_sdf(px, py - 2.0, fx0, fy0, fw, fh, radius + 1.0);
                if sd_sh < sh_spread {
                    let t = (1.0 - (sd_sh.max(0.0) / sh_spread)).clamp(0.0, 1.0);
                    let a = (t * t * 92.0) as u8;
                    blend_pixel(buf, buf_w, buf_h, x, y, 2, 4, 8, a);
                }
            }
        }

        // 2. Main Carbon Graphite gradient body + top sheen + hairline border
        let y_start = y0.max(0);
        let y_end = (y0 + card_h).min(buf_h);
        let x_start = x0.max(0);
        let x_end = (x0 + card_w).min(buf_w);
        for y in y_start..y_end {
            let py = y as f32 + 0.5;
            let ty = ((py - fy0) / fh).clamp(0.0, 1.0);
            // Carbon Graphite gradient: #121721 -> #0B0F16
            let bg_r = (18.0 * (1.0 - ty) + 11.0 * ty).round() as u8;
            let bg_g = (23.0 * (1.0 - ty) + 15.0 * ty).round() as u8;
            let bg_b = (33.0 * (1.0 - ty) + 22.0 * ty).round() as u8;

            for x in x_start..x_end {
                let px = x as f32 + 0.5;
                let d = rounded_rect_sdf(px, py, fx0, fy0, fw, fh, radius);
                if d > 0.75 {
                    continue;
                }
                let cov = (0.75 - d).clamp(0.0, 1.0);
                let fill_a = (228.0 * cov).round() as u8;
                blend_pixel(buf, buf_w, buf_h, x, y, bg_r, bg_g, bg_b, fill_a);

                // Subtle 1px top inner specular highlight sheen
                if d <= -0.9 && (py - fy0) >= 1.0 && (py - fy0) < 2.2 {
                    let edge_fade = ((px - fx0).min(fx0 + fw - px) / 14.0).clamp(0.0, 1.0);
                    let sheen_a = (22.0 * edge_fade * cov).round() as u8;
                    blend_pixel(buf, buf_w, buf_h, x, y, 241, 245, 249, sheen_a);
                }

                // Crisp 1px anti-aliased perimeter hairline border
                if d > -1.25 {
                    let inner_cov = (d + 1.25).clamp(0.0, 1.0);
                    let border_a = (38.0 * cov * inner_cov).round() as u8;
                    blend_pixel(buf, buf_w, buf_h, x, y, 226, 232, 240, border_a);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn fill_rounded_box(
        buf: &mut [u32],
        buf_w: i32,
        buf_h: i32,
        x0: i32,
        y0: i32,
        rw: i32,
        rh: i32,
        radius: f32,
        fill_rgba: (u8, u8, u8, u8),
        border_rgba: (u8, u8, u8, u8),
    ) {
        let fx0 = x0 as f32;
        let fy0 = y0 as f32;
        let fw = rw as f32;
        let fh = rh as f32;
        for y in y0.max(0)..(y0 + rh).min(buf_h) {
            let py = y as f32 + 0.5;
            for x in x0.max(0)..(x0 + rw).min(buf_w) {
                let px = x as f32 + 0.5;
                let d = rounded_rect_sdf(px, py, fx0, fy0, fw, fh, radius);
                if d > 0.75 {
                    continue;
                }
                let cov = (0.75 - d).clamp(0.0, 1.0);
                if fill_rgba.3 > 0 {
                    blend_pixel(
                        buf,
                        buf_w,
                        buf_h,
                        x,
                        y,
                        fill_rgba.0,
                        fill_rgba.1,
                        fill_rgba.2,
                        (fill_rgba.3 as f32 * cov).round() as u8,
                    );
                }
                if border_rgba.3 > 0 && d > -1.15 {
                    let inner_cov = (d + 1.15).clamp(0.0, 1.0);
                    blend_pixel(
                        buf,
                        buf_w,
                        buf_h,
                        x,
                        y,
                        border_rgba.0,
                        border_rgba.1,
                        border_rgba.2,
                        (border_rgba.3 as f32 * cov * inner_cov).round() as u8,
                    );
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_circle_aa(
        buf: &mut [u32],
        buf_w: i32,
        buf_h: i32,
        cx: f32,
        cy: f32,
        radius: f32,
        rgb: (u8, u8, u8),
        alpha: u8,
    ) {
        let ir = (radius + 1.5).ceil() as i32;
        let ix = cx.round() as i32;
        let iy = cy.round() as i32;
        for dy in -ir..=ir {
            for dx in -ir..=ir {
                let px = (ix + dx) as f32 + 0.5;
                let py = (iy + dy) as f32 + 0.5;
                let d = ((px - cx).powi(2) + (py - cy).powi(2)).sqrt();
                let cov = (radius + 0.65 - d).clamp(0.0, 1.0);
                if cov > 0.0 {
                    blend_pixel(
                        buf,
                        buf_w,
                        buf_h,
                        ix + dx,
                        iy + dy,
                        rgb.0,
                        rgb.1,
                        rgb.2,
                        (alpha as f32 * cov).round() as u8,
                    );
                }
            }
        }
    }

    /// Smooth distance-to-segment anti-aliased line drawer for razor-sharp frametime waveforms.
    #[allow(clippy::too_many_arguments)]
    fn draw_aa_segment(
        buf: &mut [u32],
        w: i32,
        h: i32,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        thickness: f32,
        rgb: (u8, u8, u8),
        alpha: u8,
    ) {
        let min_x = (x0.min(x1) - thickness - 1.5).floor() as i32;
        let max_x = (x0.max(x1) + thickness + 1.5).ceil() as i32;
        let min_y = (y0.min(y1) - thickness - 1.5).floor() as i32;
        let max_y = (y0.max(y1) + thickness + 1.5).ceil() as i32;
        let vx = x1 - x0;
        let vy = y1 - y0;
        let len_sq = vx * vx + vy * vy;
        let half_t = thickness * 0.5;

        for py in min_y.max(0)..=max_y.min(h - 1) {
            let fy = py as f32 + 0.5;
            for px in min_x.max(0)..=max_x.min(w - 1) {
                let fx = px as f32 + 0.5;
                let t = if len_sq > 0.0001 {
                    (((fx - x0) * vx + (fy - y0) * vy) / len_sq).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let cx = x0 + vx * t;
                let cy = y0 + vy * t;
                let dist = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
                let cov = (half_t + 0.85 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    blend_pixel(
                        buf,
                        w,
                        h,
                        px,
                        py,
                        rgb.0,
                        rgb.1,
                        rgb.2,
                        (alpha as f32 * cov).round() as u8,
                    );
                }
            }
        }
    }

    #[inline]
    fn frametime_color(ft_ms: f64) -> (u8, u8, u8) {
        if ft_ms >= 30.0 {
            (248, 113, 113) // Red stutter
        } else if ft_ms >= 18.0 {
            (245, 158, 11) // Amber spike
        } else {
            (52, 211, 153) // Emerald smooth
        }
    }

    /// Renders a recessed precision oscilloscope frametime mini-graph with 16.7ms (60 FPS)
    /// dashed reference guide, continuous smooth vertical gradient fill, AA waveform, & live tip dot.
    #[allow(clippy::too_many_arguments)]
    fn draw_frametime_graph(
        buf: &mut [u32],
        buf_w: i32,
        buf_h: i32,
        gx: i32,
        gy: i32,
        gw: i32,
        gh: i32,
        pts: &[f64],
        has_card_bg: bool,
    ) {
        if pts.len() < 2 || gw < 16 || gh < 12 {
            return;
        }

        // 1. Recessed rounded graph well
        let well_fill = if has_card_bg {
            (7, 10, 16, 198)
        } else {
            (7, 10, 16, 158)
        };
        let well_border = if has_card_bg {
            (226, 232, 240, 26)
        } else {
            (255, 255, 255, 42)
        };
        fill_rounded_box(buf, buf_w, buf_h, gx, gy, gw, gh, 6.0, well_fill, well_border);

        let ix0 = gx + 4;
        let ix1 = gx + gw - 4;
        let iy0 = gy + 4;
        let iy1 = gy + gh - 3;
        let iw = (ix1 - ix0).max(1) as f32;
        let ih = (iy1 - iy0).max(1) as f32;

        let max_ft = pts.iter().copied().fold(28.0_f64, f64::max).min(80.0);
        let map_y = |ft: f64| -> f32 {
            let norm = (ft.clamp(0.0, max_ft) / max_ft) as f32;
            iy1 as f32 - norm * ih
        };

        // 2. Subtle dashed 16.7ms (60 FPS) horizontal reference guide line
        let y_60 = map_y(16.67).round() as i32;
        if y_60 > iy0 + 1 && y_60 < iy1 - 1 {
            for x in ix0..=ix1 {
                if ((x - ix0) / 4) % 2 == 0 {
                    blend_pixel(buf, buf_w, buf_h, x, y_60, 148, 163, 184, 54);
                }
            }
        }

        // 3. Continuous interpolated vertical gradient fill (zero comb striping)
        let n = pts.len();
        for x in ix0..=ix1 {
            let u = ((x - ix0) as f32 / iw).clamp(0.0, 1.0) * (n - 1) as f32;
            let idx0 = (u.floor() as usize).min(n - 1);
            let idx1 = (idx0 + 1).min(n - 1);
            let frac = (u - idx0 as f32) as f64;
            let ft = pts[idx0] * (1.0 - frac) + pts[idx1] * frac;
            let y_top = map_y(ft);
            let rgb = frametime_color(ft);

            let start_y = (y_top.ceil() as i32).clamp(iy0, iy1);
            let span = (iy1 - start_y).max(1) as f32;
            for y in start_y..=iy1 {
                let t = 1.0 - ((y - start_y) as f32 / span);
                let a = (6.0 + t * t * 62.0).round() as u8;
                blend_pixel(buf, buf_w, buf_h, x, y, rgb.0, rgb.1, rgb.2, a);
            }
        }

        // 4. Anti-aliased polyline segments colored by local frametime health
        let mut prev_pt: Option<(f32, f32, f64)> = None;
        for (i, &ft) in pts.iter().enumerate() {
            let px = ix0 as f32 + (i as f32 / (n - 1) as f32) * iw;
            let py = map_y(ft);
            if let Some((ox, oy, oft)) = prev_pt {
                let seg_rgb = frametime_color(ft.max(oft));
                draw_aa_segment(buf, buf_w, buf_h, ox, oy, px, py, 1.35, seg_rgb, 240);
            }
            prev_pt = Some((px, py, ft));
        }

        // 5. Crisp luminous live tip dot at rightmost sample
        if let Some((lx, ly, lft)) = prev_pt {
            let tip_rgb = frametime_color(lft);
            draw_circle_aa(buf, buf_w, buf_h, lx, ly, 3.6, tip_rgb, 85);
            draw_circle_aa(buf, buf_w, buf_h, lx, ly, 1.7, (241, 245, 249), 245);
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

        if shadow {
            // Pass 1: Crisp 8-direction RTSS-style black outline for bright-scene legibility
            for py in ry0..ry1 {
                for px in rx0..rx1 {
                    let pixel = scratch_buf[(py * buf_w + px) as usize];
                    let cov = ((pixel >> 8) & 0xFF) as u8;
                    if cov > 0 {
                        let out_a = ((u32::from(cov) * 235) / 255) as u8;
                        let diag_a = ((u32::from(cov) * 185) / 255) as u8;
                        blend_pixel(dst_buf, buf_w, buf_h, px - 1, py, 0, 0, 0, out_a);
                        blend_pixel(dst_buf, buf_w, buf_h, px + 1, py, 0, 0, 0, out_a);
                        blend_pixel(dst_buf, buf_w, buf_h, px, py - 1, 0, 0, 0, out_a);
                        blend_pixel(dst_buf, buf_w, buf_h, px, py + 1, 0, 0, 0, out_a);
                        blend_pixel(dst_buf, buf_w, buf_h, px - 1, py - 1, 0, 0, 0, diag_a);
                        blend_pixel(dst_buf, buf_w, buf_h, px + 1, py - 1, 0, 0, 0, diag_a);
                        blend_pixel(dst_buf, buf_w, buf_h, px - 1, py + 1, 0, 0, 0, diag_a);
                        blend_pixel(dst_buf, buf_w, buf_h, px + 1, py + 1, 0, 0, 0, out_a);
                    }
                }
            }
        }

        // Pass 2: Composite anti-aliased glyph cleanly on top of any outline
        for py in ry0..ry1 {
            for px in rx0..rx1 {
                let pixel = scratch_buf[(py * buf_w + px) as usize];
                let cov = ((pixel >> 8) & 0xFF) as u8; // grayscale AA coverage from green channel
                if cov > 0 {
                    blend_pixel(dst_buf, buf_w, buf_h, px, py, rgb.0, rgb.1, rgb.2, cov);
                }
            }
        }

        sz.cx
    }

    type OverlayRect = (i32, i32, i32, i32);

    #[allow(clippy::too_many_arguments)]
    unsafe fn draw_opacity_bar(
        dst_buf: &mut [u32],
        dc_scratch: HDC,
        scratch_buf: &mut [u32],
        buf_w: i32,
        buf_h: i32,
        bar_x: i32,
        bar_y: i32,
        bar_w: i32,
        bar_h: i32,
        opacity_pct: u8,
    ) -> (OverlayRect, OverlayRect) {
        fill_rounded_box(
            dst_buf,
            buf_w,
            buf_h,
            bar_x,
            bar_y,
            bar_w,
            bar_h,
            8.0,
            (14, 19, 28, 240),
            (52, 211, 153, 155),
        );

        let bar_font_wide: Vec<u16> = OsStr::new("Segoe UI")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let font_bar = CreateFontW(
            -12,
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
            PCWSTR(bar_font_wide.as_ptr()),
        );
        let prev_f = SelectObject(dc_scratch, font_bar.into());

        let label = "OPACITY";
        let (lbl_w, lbl_h) = measure_text(dc_scratch, label);
        let (max_pct_w, _) = measure_text(dc_scratch, "100%");
        let pct_clamped = opacity_pct.clamp(15, 100);
        let pct_text = format!("{}%", pct_clamped);
        let (pct_w, _) = measure_text(dc_scratch, &pct_text);

        let pad_side = 12;
        let text_y = bar_y + (bar_h - lbl_h) / 2;
        draw_text_aa(
            dst_buf,
            dc_scratch,
            scratch_buf,
            buf_w,
            buf_h,
            bar_x + pad_side,
            text_y,
            label,
            (154, 167, 189),
            false,
        );
        draw_text_aa(
            dst_buf,
            dc_scratch,
            scratch_buf,
            buf_w,
            buf_h,
            bar_x + bar_w - pad_side - pct_w,
            text_y,
            &pct_text,
            (52, 211, 153),
            false,
        );

        SelectObject(dc_scratch, prev_f);
        let _ = DeleteObject(font_bar.into());

        let track_x0 = bar_x + pad_side + lbl_w + 10;
        let track_x1 = (bar_x + bar_w - pad_side - max_pct_w - 10).max(track_x0 + 36);
        let track_w = (track_x1 - track_x0).max(36);
        let track_cy = bar_y + bar_h / 2;
        let track_y0 = track_cy - 2;

        // Trough
        fill_rounded_box(
            dst_buf,
            buf_w,
            buf_h,
            track_x0,
            track_y0,
            track_w,
            5,
            2.5,
            (45, 55, 72, 235),
            (148, 163, 184, 55),
        );

        let frac = f32::from(pct_clamped - 15) / 85.0;
        let knob_cx = track_x0 as f32 + frac * track_w as f32;
        let active_w = (knob_cx.round() as i32 - track_x0).clamp(5, track_w);
        fill_rounded_box(
            dst_buf,
            buf_w,
            buf_h,
            track_x0,
            track_y0,
            active_w,
            5,
            2.5,
            (16, 185, 129, 245),
            (52, 211, 153, 190),
        );

        // Slider knob
        let ky = track_cy as f32 + 0.5;
        draw_circle_aa(dst_buf, buf_w, buf_h, knob_cx, ky, 6.2, (10, 14, 20), 230);
        draw_circle_aa(dst_buf, buf_w, buf_h, knob_cx, ky, 5.2, (237, 242, 247), 255);
        draw_circle_aa(dst_buf, buf_w, buf_h, knob_cx, ky, 2.3, (16, 185, 129), 255);

        (
            (track_x0, bar_y, track_x1, bar_y + bar_h),
            (bar_x, bar_y, bar_x + bar_w, bar_y + bar_h),
        )
    }

    #[allow(clippy::type_complexity)]
    pub(super) unsafe fn render_frame_pixels_ex(
        frame: &OverlayFrame,
        grab_highlight: bool,
        opacity_bar: Option<u8>,
    ) -> Option<(i32, i32, Vec<u32>, (i32, i32, i32, i32), (i32, i32, i32, i32))> {
        let rows = build_rows(frame);
        let font_px = (frame.config.font_size.clamp(10, 24) as i32) + 2;
        let line_h = (font_px as f32 * 1.42).round() as i32;
        let sep_h = 9;
        let pad_x = 13;
        let pad_y = 10;
        let col_gap = 15;
        let span_gap = (font_px / 2).max(7);
        let dot_indent = 11;
        let graph_h = 34;
        let graph_pad_y = 4;

        let (sh_pad_x, sh_pad_top, sh_pad_bot) = if frame.config.show_background {
            (5, 3, 7)
        } else {
            (0, 0, 0)
        };
        let bar_gap = if opacity_bar.is_some() { 6 } else { 0 };
        let bar_h = if opacity_bar.is_some() { 34 } else { 0 };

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
            let extra = if row.dot_rgb.is_some() { dot_indent } else { 0 };
            max_label_w = max_label_w.max(lw + extra);
        }

        let mut max_core_cell_w = 0;
        let core_col_gap = span_gap + 4;
        for row in &rows {
            if row.kind == RowKind::CoreGrid {
                SelectObject(dc_scratch, font_reg.into());
                for sp in &row.spans {
                    let (sw, _) = measure_text(dc_scratch, &sp.text);
                    max_core_cell_w = max_core_cell_w.max(sw);
                }
            }
        }

        for row in &rows {
            let vw = if row.kind == RowKind::CoreGrid && !row.spans.is_empty() {
                let n = row.spans.len() as i32;
                n * max_core_cell_w + (n - 1).max(0) * core_col_gap
            } else {
                let mut acc = 0;
                for (idx, sp) in row.spans.iter().enumerate() {
                    SelectObject(
                        dc_scratch,
                        if sp.bold {
                            font_bold.into()
                        } else {
                            font_reg.into()
                        },
                    );
                    let (sw, _) = measure_text(dc_scratch, &sp.text);
                    acc += sw;
                    if idx + 1 < row.spans.len() {
                        acc += span_gap;
                    }
                }
                acc
            };
            max_val_w = max_val_w.max(vw);
        }

        let is_vertical = frame.config.layout.eq_ignore_ascii_case("vertical");
        let colon_pad = if is_vertical { 8 } else { 0 };
        SelectObject(dc_scratch, font_bold.into());
        let (colon_w, _) = if is_vertical {
            measure_text(dc_scratch, ":")
        } else {
            (0, 0)
        };
        SelectObject(dc_scratch, font_reg.into());
        let (char_w, _) = measure_text(dc_scratch, "0");
        let min_content_w = if is_vertical {
            char_w.max(7) * 22
        } else {
            char_w.max(7) * 40
        };
        let label_to_val_gap = if is_vertical {
            colon_pad + colon_w + colon_pad
        } else {
            col_gap
        };
        let content_w = (max_label_w + label_to_val_gap + max_val_w).max(min_content_w);
        let sep_count = rows.iter().filter(|r| r.separator_before).count() as i32;
        let rows_h: i32 = rows
            .iter()
            .map(|r| {
                if r.kind == RowKind::FrametimeGraph {
                    graph_h + graph_pad_y * 2
                } else {
                    line_h
                }
            })
            .sum();
        let card_w = (content_w + pad_x * 2).max(if is_vertical { 196 } else { 268 });
        let card_h = (pad_y * 2 + rows_h + sep_count * sep_h).max(44);
        let win_w = card_w + sh_pad_x * 2;
        let bot_pad = if opacity_bar.is_some() { sh_pad_bot.max(4) } else { sh_pad_bot };
        let win_h = card_h + sh_pad_top + bot_pad + bar_gap + bar_h;

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: win_w,
                biHeight: -win_h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut scratch_bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let Ok(hbmp_scratch) =
            CreateDIBSection(Some(dc_scratch), &bmi, DIB_RGB_COLORS, &mut scratch_bits, None, 0)
        else {
            SelectObject(dc_scratch, old_font);
            let _ = DeleteObject(font_bold.into());
            let _ = DeleteObject(font_reg.into());
            let _ = DeleteDC(dc_scratch);
            return None;
        };

        let old_scr_bmp = SelectObject(dc_scratch, hbmp_scratch.into());
        SetBkMode(dc_scratch, TRANSPARENT);
        SetTextColor(dc_scratch, COLORREF(0x00FFFFFF));

        let pixel_count = (win_w * win_h) as usize;
        let mut dst_buf = vec![0u32; pixel_count];
        let scratch_buf = std::slice::from_raw_parts_mut(scratch_bits as *mut u32, pixel_count);
        scratch_buf.fill(0);

        let card_x = sh_pad_x;
        let card_y = sh_pad_top;
        if frame.config.show_background {
            fill_telemetry_card(&mut dst_buf, win_w, win_h, card_x, card_y, card_w, card_h, 10.0);
        }
        if grab_highlight {
            let fill = if frame.config.show_background {
                (0, 0, 0, 0)
            } else {
                (13, 17, 23, 150)
            };
            fill_rounded_box(
                &mut dst_buf,
                win_w,
                win_h,
                card_x,
                card_y,
                card_w,
                card_h,
                10.0,
                fill,
                (52, 211, 153, 215),
            );
        }

        let shadow = !frame.config.show_background;
        let mut cur_y = card_y + pad_y;
        let label_x = card_x + pad_x;
        let colon_x = label_x + max_label_w + colon_pad;
        let val_x = label_x + max_label_w + label_to_val_gap;

        for row in &rows {
            if row.separator_before {
                let div_y = cur_y + sep_h / 2;
                let x_start = label_x;
                let x_end = card_x + card_w - pad_x;
                let span_w = (x_end - x_start).max(1) as f32;
                let base_a = if frame.config.show_background { 28.0 } else { 48.0 };
                for x in x_start..x_end {
                    let edge = ((x - x_start).min(x_end - 1 - x) as f32 / (span_w * 0.08).max(8.0))
                        .clamp(0.0, 1.0);
                    blend_pixel(
                        &mut dst_buf,
                        win_w,
                        win_h,
                        x,
                        div_y,
                        226,
                        232,
                        240,
                        (base_a * edge).round() as u8,
                    );
                }
                cur_y += sep_h;
            }

            if row.kind == RowKind::FrametimeGraph {
                let gx = card_x + pad_x;
                let gy = cur_y + graph_pad_y;
                let gw = card_w - pad_x * 2;
                draw_frametime_graph(
                    &mut dst_buf,
                    win_w,
                    win_h,
                    gx,
                    gy,
                    gw,
                    graph_h,
                    &frame.frametime_history,
                    frame.config.show_background,
                );
                cur_y += graph_h + graph_pad_y * 2;
                continue;
            }

            if row.kind == RowKind::BenchmarkRec {
                fill_rounded_box(
                    &mut dst_buf,
                    win_w,
                    win_h,
                    label_x - 5,
                    cur_y - 2,
                    card_w - pad_x * 2 + 10,
                    line_h + 1,
                    5.0,
                    (239, 68, 68, 38),
                    (248, 113, 113, 88),
                );
            }

            let mut text_label_x = label_x;
            if let Some(dot_rgb) = row.dot_rgb {
                let dot_cx = (label_x + 3) as f32 + 0.5;
                let dot_cy = cur_y as f32 + (font_px as f32 * 0.62);
                draw_circle_aa(&mut dst_buf, win_w, win_h, dot_cx, dot_cy, 4.2, dot_rgb, 72);
                draw_circle_aa(&mut dst_buf, win_w, win_h, dot_cx, dot_cy, 2.5, dot_rgb, 245);
                text_label_x += dot_indent;
            }

            if !row.label.is_empty() {
                SelectObject(dc_scratch, font_bold.into());
                draw_text_aa(
                    &mut dst_buf,
                    dc_scratch,
                    scratch_buf,
                    win_w,
                    win_h,
                    text_label_x,
                    cur_y,
                    &row.label,
                    row.label_rgb,
                    shadow,
                );
                if is_vertical && row.kind != RowKind::BenchmarkRec {
                    draw_text_aa(
                        &mut dst_buf,
                        dc_scratch,
                        scratch_buf,
                        win_w,
                        win_h,
                        colon_x,
                        cur_y,
                        ":",
                        (148, 163, 184),
                        shadow,
                    );
                }
            }

            let mut sx = val_x;
            for (col_idx, sp) in row.spans.iter().enumerate() {
                SelectObject(
                    dc_scratch,
                    if sp.bold {
                        font_bold.into()
                    } else {
                        font_reg.into()
                    },
                );
                let draw_x = if row.kind == RowKind::CoreGrid {
                    val_x + (col_idx as i32) * (max_core_cell_w + core_col_gap)
                } else {
                    sx
                };
                let adv = draw_text_aa(
                    &mut dst_buf,
                    dc_scratch,
                    scratch_buf,
                    win_w,
                    win_h,
                    draw_x,
                    cur_y,
                    &sp.text,
                    sp.rgb,
                    shadow,
                );
                sx += adv + span_gap;
            }
            cur_y += line_h;
        }

        // Apply HUD opacity only to the overlay card + telemetry contents so the
        // interactive Ctrl+Shift+H opacity bar stays crisp & legible even at 15%.
        let hud_opacity = opacity_bar.unwrap_or(frame.config.opacity);
        scale_premultiplied_alpha(&mut dst_buf, hud_opacity);

        let (track_rect, bar_rect) = if let Some(bar_pct) = opacity_bar {
            let bar_x = sh_pad_x;
            let bar_y = card_y + card_h + bar_gap;
            draw_opacity_bar(
                &mut dst_buf,
                dc_scratch,
                scratch_buf,
                win_w,
                win_h,
                bar_x,
                bar_y,
                card_w,
                bar_h,
                bar_pct,
            )
        } else {
            ((0, 0, 0, 0), (0, 0, 0, 0))
        };

        SelectObject(dc_scratch, old_scr_bmp);
        SelectObject(dc_scratch, old_font);
        let _ = DeleteObject(hbmp_scratch.into());
        let _ = DeleteObject(font_bold.into());
        let _ = DeleteObject(font_reg.into());
        let _ = DeleteDC(dc_scratch);

        Some((win_w, win_h, dst_buf, track_rect, bar_rect))
    }

    #[allow(clippy::type_complexity)]
    unsafe fn paint_frame(
        hwnd: HWND,
        frame: &OverlayFrame,
        override_tl: Option<(i32, i32)>,
        grab_highlight: bool,
        opacity_bar: Option<u8>,
    ) -> (i32, i32, (i32, i32, i32, i32), (i32, i32, i32, i32), (i32, i32, i32, i32)) {
        let Some((win_w, win_h, pixels, track_r, bar_r)) =
            render_frame_pixels_ex(frame, grab_highlight, opacity_bar)
        else {
            return (268, 44, (0, 0, 268, 44), (0, 0, 0, 0), (0, 0, 0, 0));
        };

        let dc_mem = CreateCompatibleDC(None);
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: win_w,
                biHeight: -win_h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut dst_bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let Ok(hbmp_dst) = CreateDIBSection(Some(dc_mem), &bmi, DIB_RGB_COLORS, &mut dst_bits, None, 0)
        else {
            let _ = DeleteDC(dc_mem);
            return (win_w, win_h, (0, 0, win_w, win_h), track_r, bar_r);
        };
        let old_dst_bmp = SelectObject(dc_mem, hbmp_dst.into());
        let dst_slice = std::slice::from_raw_parts_mut(dst_bits as *mut u32, pixels.len());
        dst_slice.copy_from_slice(&pixels);

        let rect_used = frame.target_rect.unwrap_or_else(|| {
            let scr_w = GetSystemMetrics(SM_CXSCREEN).max(800);
            let scr_h = GetSystemMetrics(SM_CYSCREEN).max(600);
            (0, 0, scr_w, scr_h)
        });
        let (pos_x, pos_y) = override_tl.unwrap_or_else(|| {
            compute_corner_pos(
                rect_used,
                win_w,
                win_h,
                &frame.config.position,
                frame.config.offset_x,
                frame.config.offset_y,
            )
        });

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

        SelectObject(dc_mem, old_dst_bmp);
        let _ = DeleteObject(hbmp_dst.into());
        let _ = DeleteDC(dc_mem);

        (win_w, win_h, rect_used, track_r, bar_r)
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
        pub fn set_on_position_changed<F>(&self, _cb: F)
        where
            F: Fn(String, i32, i32) + Send + Sync + 'static,
        {
        }
        pub fn set_on_opacity_changed<F>(&self, _cb: F)
        where
            F: Fn(u8) + Send + Sync + 'static,
        {
        }
        pub fn set_on_font_size_changed<F>(&self, _cb: F)
        where
            F: Fn(u32) + Send + Sync + 'static,
        {
        }
        pub fn toggle_opacity_slider(&self) {}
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
///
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
            .as_chunks::<2>()
            .0
            .iter()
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

    #[cfg(windows)]
    #[test]
    fn builds_structured_rows_with_divider_and_renders_preview_frame() {
        let cfg = OverlayConfig {
            show_fps_low01: true,
            ..Default::default()
        };
        let (hist, fps, low1, low01, ft) = crate::overlay::build_preview_telemetry(4);
        let frame = OverlayFrame {
            visible: true,
            config: cfg,
            hw: HardwareInfo {
                cpu_name: "AMD Ryzen 7 7800X3D".to_string(),
                cpu_short_name: "Ryzen 7 7800X3D".to_string(),
                cpu_cores: 8,
                cpu_threads: 16,
                cpu_core_topology: Vec::new(),
                gpus: Vec::new(),
                primary_gpu_name: "NVIDIA GeForce RTX 4070 Ti".to_string(),
                primary_gpu_short_name: "RTX 4070 Ti".to_string(),
                primary_gpu_vendor: "NVIDIA".to_string(),
                primary_gpu_vram_mb: 12288,
                primary_gpu_driver: Some("566.36".to_string()),
                ram_total_mb: 32768,
                ram_type: Some("DDR5".to_string()),
                ram_speed_mhz: Some(6000),
                ram_short_label: "DDR5".to_string(),
                resolution: "1920x1080".to_string(),
                refresh_hz: 144,
                os_build: "Windows 11".to_string(),
                fingerprint: "test".to_string(),
            },
            game_name: "IGT Preview".to_string(),
            fps: Some(fps),
            fps_avg: Some(88.0),
            fps_low1: Some(low1),
            fps_low01: Some(low01),
            frametime_ms: Some(ft),
            gpu_busy_ms: Some(8.4),
            display_latency_ms: Some(18.2),
            graphics_api: Some("D3D12".to_string()),
            base_fps: Some((fps * 0.5).round()),
            framegen_tech: Some("DLSS".to_string()),
            lsfg_active: true,
            lsfg_output_fps: Some(120.0),
            lsfg_multiplier: Some(2.0),
            lsfg_resolution: Some("720p→1080p".to_string()),
            benchmark_remaining_s: None,
            frametime_history: hist,
            sensors: SensorReading {
                cpu_usage: Some(34.0),
                cpu_per_core_usage: Vec::new(),
                cpu_temp: Some(64.0),
                cpu_clock_mhz: Some(4850.0),
                cpu_power_w: Some(48.0),
                gpu_usage: Some(92.0),
                gpu_temp: Some(67.0),
                gpu_clock_mhz: Some(2745.0),
                gpu_power_w: Some(218.0),
                vram_used_mb: Some(7420.0),
                ram_used_mb: Some(14848.0),
                game_ram_used_mb: Some(4120.0),
                disk_drive: Some("D:".to_string()),
                disk_media_type: Some("HDD".to_string()),
                disk_read_mb_s: Some(45.2),
                disk_write_mb_s: Some(10.9),
                disk_active_pct: Some(29.0),
                disk_response_ms: Some(12.0),
                disk_temp: Some(42.0),
                net_down_kb_s: Some(1433.6),
                net_up_kb_s: Some(240.0),
            },
            today_s: 3600 + 18 * 60 + 24,
            all_time_s: 42 * 3600 + 18 * 60,
            target_rect: None,
            target_hwnd: None,
            is_preview: true,
            preview_phase: 4,
        };

        let rows = win32_impl::build_rows(&frame);
        let fps_row = rows.iter().find(|r| r.kind == win32_impl::RowKind::FpsHero).unwrap();
        assert!(!fps_row.separator_before);
        assert!(fps_row.dot_rgb.is_some());
        assert!(fps_row.spans.iter().any(|s| s.text == "DLSS"));
        assert!(fps_row.spans.iter().any(|s| s.text.contains('→')));
        assert!(rows.iter().any(|r| r.label == "LSFG"));
        assert_eq!(rows.last().unwrap().kind, win32_impl::RowKind::FrametimeGraph);

        // In real gameplay when Lossless Scaling is NOT active, the LSFG row must stay hidden
        let mut non_lsfg = frame.clone();
        non_lsfg.is_preview = false;
        non_lsfg.lsfg_active = false;
        non_lsfg.framegen_tech = None;
        non_lsfg.base_fps = None;
        let non_lsfg_rows = win32_impl::build_rows(&non_lsfg);
        assert!(!non_lsfg_rows.iter().any(|r| r.label == "LSFG"));

        // Custom row_order puts FPS and FrametimeGraph at the top (horizontal), while vertical_row_order is independent
        let mut custom_frame = frame.clone();
        custom_frame.config.row_order = vec![
            "fps".to_string(),
            "graph".to_string(),
            "gpu".to_string(),
            "cpu".to_string(),
        ];
        let custom_rows = win32_impl::build_rows(&custom_frame);
        assert_eq!(custom_rows[0].kind, win32_impl::RowKind::FpsHero);
        assert_eq!(custom_rows[1].kind, win32_impl::RowKind::FrametimeGraph);

        custom_frame.config.layout = "vertical".to_string();
        custom_frame.config.vertical_row_order = vec![
            "gpu".to_string(),
            "cpu".to_string(),
            "fps".to_string(),
        ];
        let custom_vert_rows = win32_impl::build_rows(&custom_frame);
        assert_eq!(custom_vert_rows[0].label, "RTX 4070 Ti");

        let (w, h, pixels, _, _) =
            unsafe { win32_impl::render_frame_pixels_ex(&frame, false, None) }.unwrap();
        assert!(w >= 268 && h >= 140);
        assert!(pixels.iter().any(|&p| (p >> 24) > 200));

        // Vertical (RTSS-style) layout renders user-defined sub-rows (1..N values per line) & descriptive sub-row labels
        let mut vert_frame = frame.clone();
        vert_frame.config.layout = "vertical".to_string();
        vert_frame.config.vertical_groups.fps = vec![
            vec!["fps".to_string()],
            vec!["frametime".to_string(), "low1".to_string(), "low01".to_string()],
        ];
        vert_frame.config.vertical_groups.ram = vec![
            vec!["game".to_string()],
            vec!["system".to_string()],
        ];
        let vert_rows = win32_impl::build_rows(&vert_frame);
        assert!(vert_rows.len() > rows.len());
        let ft_row = vert_rows.iter().find(|r| r.label == "Frametime").unwrap();
        assert_eq!(ft_row.spans.len(), 3);
        assert!(vert_rows.iter().any(|r| r.label == "Game RAM"));
        assert!(vert_rows.iter().any(|r| r.label == "Sys RAM"));
        assert!(vert_rows.iter().any(|r| r.label == "CPU Power"));
        assert!(vert_rows.iter().any(|r| r.label == "GPU Power"));

        // Bottleneck status badges & thresholds: GPU Bound (green >=90%), Balanced (amber 78-89%), CPU Bound (red <78%)
        let mut bn_frame = frame.clone();
        bn_frame.config.show_bottleneck = true;
        bn_frame.gpu_busy_ms = Some(16.6);
        bn_frame.frametime_ms = Some(26.7);
        let bn_cpu = win32_impl::build_rows(&bn_frame)
            .into_iter()
            .find(|r| r.label == "Bottleneck")
            .unwrap();
        assert_eq!(bn_cpu.spans[0].text, "CPU Bound");
        assert_eq!(bn_cpu.spans[1].text, "16.6/26.7ms");

        bn_frame.gpu_busy_ms = Some(13.4);
        bn_frame.frametime_ms = Some(15.0);
        let bn_bal = win32_impl::build_rows(&bn_frame)
            .into_iter()
            .find(|r| r.label == "Bottleneck")
            .unwrap();
        assert_eq!(bn_bal.spans[0].text, "Balanced");

        bn_frame.gpu_busy_ms = Some(15.8);
        bn_frame.frametime_ms = Some(16.5);
        let bn_gpu = win32_impl::build_rows(&bn_frame)
            .into_iter()
            .find(|r| r.label == "Bottleneck")
            .unwrap();
        assert_eq!(bn_gpu.spans[0].text, "GPU Bound");
        let (vw, vh, _, _, _) =
            unsafe { win32_impl::render_frame_pixels_ex(&vert_frame, false, None) }.unwrap();
        assert!(vw < w && vh > h);

        // Rendering with Ctrl+Shift+H opacity bar extends height and keeps slider pixels bright even at 15% HUD opacity
        let mut low_op_frame = frame.clone();
        low_op_frame.config.opacity = 15;
        let (bw, bh, bpixels, track_r, bar_r) =
            unsafe { win32_impl::render_frame_pixels_ex(&low_op_frame, false, Some(15)) }.unwrap();
        assert_eq!(bw, w);
        assert!(bh > h);
        assert!(track_r.2 > track_r.0);
        assert!(bar_r.3 > bar_r.1);
        assert!(bpixels.iter().any(|&p| (p >> 24) > 200));

        if let Ok(dir) = std::env::var("IGT_DUMP_PREVIEW_DIR") {
            let bytes: Vec<u8> = pixels.iter().flat_map(|p| p.to_le_bytes()).collect();
            let path = std::path::Path::new(&dir).join(format!("preview_overlay_{}x{}.bgra", w, h));
            let _ = std::fs::write(path, bytes);
        }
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

#[cfg(test)]
mod position_tests {
    use super::*;

    #[test]
    fn snaps_rect_to_nearest_corner_and_roundtrips() {
        let rect = (0, 0, 1920, 1080);
        let (w, h) = (320, 140);

        let cases = [
            (24, 30, "top-left", 24, 30),
            (1500, 40, "top-right", 100, 40),
            (50, 880, "bottom-left", 50, 60),
            (1580, 920, "bottom-right", 20, 20),
        ];

        for (x, y, exp_pos, exp_ox, exp_oy) in cases {
            let (pos, ox, oy, cx, cy) = snap_rect_to_corner(rect, x, y, w, h);
            assert_eq!(pos, exp_pos);
            assert_eq!((ox, oy), (exp_ox, exp_oy));
            assert_eq!((cx, cy), (x, y));
            assert_eq!(compute_corner_pos(rect, w, h, &pos, ox, oy), (cx, cy));
        }

        // Clamping out-of-bounds drop coordinates
        let (pos, ox, oy, cx, cy) = snap_rect_to_corner(rect, 3000, -50, w, h);
        assert_eq!(pos, "top-right");
        assert_eq!((ox, oy, cx, cy), (0, 0, 1920 - w, 0));
    }

    #[test]
    fn scales_alpha_and_maps_opacity_slider_within_bounds() {
        assert_eq!(compute_slider_opacity(0, 100, 270), 15);
        assert_eq!(compute_slider_opacity(100, 100, 270), 15);
        assert_eq!(compute_slider_opacity(185, 100, 270), 58);
        assert_eq!(compute_slider_opacity(270, 100, 270), 100);
        assert_eq!(compute_slider_opacity(500, 100, 270), 100);

        let mut buf = vec![0xFFFF8040u32, 0x00000000u32];
        scale_premultiplied_alpha(&mut buf, 50);
        assert_eq!(buf[1], 0);
        let a = (buf[0] >> 24) & 0xFF;
        let r = (buf[0] >> 16) & 0xFF;
        assert!(a == 127 && r == 127, "expected ~50% scaled pixel, got a={a}, r={r}");

        assert_eq!(step_hud_font_size(13, 120), 14);
        assert_eq!(step_hud_font_size(13, -120), 12);
        assert_eq!(step_hud_font_size(24, 120), 24);
        assert_eq!(step_hud_font_size(10, -120), 10);
    }
}
