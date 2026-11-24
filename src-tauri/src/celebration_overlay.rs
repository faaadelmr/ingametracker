use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Arc, Mutex};

/// Snapshot rendered by the native Win32 Ancient Scroll + Fireworks celebration overlay
/// (0 WebView2 processes, pure 60 Hz UpdateLayeredWindow BGRA composition).
#[derive(Debug, Clone)]
pub struct CelebrationFrame {
    pub game_name: String,
    pub total_playtime_label: String,
    pub sessions_count: i64,
    pub started_label: String,
    pub finished_label: String,
    pub journey_days: i64,
    pub is_preview: bool,
}

#[cfg(windows)]
mod win32_impl {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::time::Instant;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, GdiFlush,
        GetTextExtentPoint32W, SelectObject, SetBkMode, SetTextColor, TextOutW, AC_SRC_ALPHA,
        AC_SRC_OVER, ANTIALIASED_QUALITY, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION,
        CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DIB_RGB_COLORS, FW_BOLD, FW_NORMAL, FW_SEMIBOLD,
        HBITMAP, HDC, HGDIOBJ, OUT_DEFAULT_PRECIS, TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        GetSystemMetrics, KillTimer, PostMessageW, RegisterClassExW, SetTimer, SetWindowPos,
        ShowWindow, TranslateMessage, UpdateLayeredWindow, CS_HREDRAW, CS_VREDRAW, HWND_TOPMOST,
        MSG, SM_CXSCREEN, SM_CYSCREEN, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE,
        SW_SHOWNOACTIVATE, ULW_ALPHA, WM_APP, WM_DESTROY, WM_TIMER, WNDCLASSEXW, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const WM_APP_SHOW: u32 = WM_APP + 10;
    const WM_APP_HIDE: u32 = WM_APP + 11;
    const WM_APP_SHUTDOWN: u32 = WM_APP + 12;
    const TIMER_ANIM: usize = 2;

    // Animation timeline (milliseconds)
    const DESCENT_MS: f32 = 420.0; // Rolled scroll descends from top & fades in
    const UNROLL_MS: f32 = 1250.0; // Bottom roller unfurls parchment smoothly to center
    const HOLD_MS: f32 = 8800.0; // Grand hold with festive fireworks
    const ROLLUP_MS: f32 = 850.0; // Graceful roll-up & fade-out (non-preview only)

    // Canvas & ancient scroll geometry
    const CANVAS_W: i32 = 900;
    const CANVAS_H: i32 = 580;
    const SCROLL_W: i32 = 540;
    const SCROLL_H: i32 = 340;
    const ROLLER_R: i32 = 14;
    const ROLLER_OVERHANG: i32 = 44; // wooden rod + ornate gold finial on each side
    const SCROLL_TOP_FINAL: i32 = 128; // starts at very top, opens down into center of screen

    pub struct NativeCelebrationHost {
        hwnd_raw: Arc<AtomicIsize>,
        pending: Arc<Mutex<Option<CelebrationFrame>>>,
        visible: Arc<AtomicBool>,
    }

    impl NativeCelebrationHost {
        pub fn new() -> Self {
            let hwnd_raw = Arc::new(AtomicIsize::new(0));
            let pending: Arc<Mutex<Option<CelebrationFrame>>> = Arc::new(Mutex::new(None));
            let visible = Arc::new(AtomicBool::new(false));

            let hwnd_clone = Arc::clone(&hwnd_raw);
            let pending_clone = Arc::clone(&pending);
            let visible_clone = Arc::clone(&visible);

            let _ = std::thread::Builder::new()
                .name("igt-celebration-overlay".to_string())
                .spawn(move || {
                    run_loop(hwnd_clone, pending_clone, visible_clone);
                });

            Self {
                hwnd_raw,
                pending,
                visible,
            }
        }

        pub fn show(&self, frame: CelebrationFrame) {
            if let Ok(mut guard) = self.pending.lock() {
                *guard = Some(frame);
            }
            let raw = self.hwnd_raw.load(Ordering::Acquire);
            if raw != 0 {
                let hwnd = HWND(raw as *mut std::ffi::c_void);
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_APP_SHOW, WPARAM(0), LPARAM(0));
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

    // --- Lightweight 60 FPS Fireworks Particle Engine ---

    struct Spark {
        x: f32,
        y: f32,
        px: f32,
        py: f32,
        vx: f32,
        vy: f32,
        r: u8,
        g: u8,
        b: u8,
        life: f32,
        max_life: f32,
        size: f32,
        twinkle_phase: f32,
    }

    struct Rocket {
        x: f32,
        y: f32,
        px: f32,
        py: f32,
        vx: f32,
        vy: f32,
        target_y: f32,
        palette: usize,
    }

    struct FireworkSystem {
        rockets: Vec<Rocket>,
        sparks: Vec<Spark>,
        rng: u64,
        next_launch_ms: f32,
        burst_count: u32,
    }

    const PALETTES: &[&[(u8, u8, u8)]] = &[
        // Imperial Gold & Champagne
        &[(253, 224, 71), (251, 191, 36), (254, 240, 138), (255, 255, 255)],
        // Emerald & Mint Gold
        &[(52, 211, 153), (110, 231, 183), (253, 224, 71), (255, 255, 255)],
        // Royal Crimson & Rose Gold
        &[(251, 113, 133), (244, 63, 94), (253, 186, 116), (255, 241, 242)],
        // Warm Sunset Amber & Gold
        &[(251, 146, 60), (251, 191, 36), (254, 215, 170), (255, 255, 255)],
        // Celestial Cyan & Gold
        &[(56, 189, 248), (125, 211, 252), (253, 224, 71), (255, 255, 255)],
    ];

    impl FireworkSystem {
        fn new(seed: u64) -> Self {
            Self {
                rockets: Vec::with_capacity(8),
                sparks: Vec::with_capacity(420),
                rng: seed ^ 0x9E37_79B9_7F4A_7C15,
                next_launch_ms: 820.0, // Launch initial twin rockets as scroll unfolds
                burst_count: 0,
            }
        }

        fn next_u32(&mut self) -> u32 {
            let mut x = self.rng;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.rng = x;
            (x >> 32) as u32
        }

        fn rand_f32(&mut self) -> f32 {
            (self.next_u32() as f32) / (u32::MAX as f32)
        }

        fn spawn_rocket(&mut self, left_side: bool, palette: usize) {
            let x = if left_side {
                72.0 + self.rand_f32() * 95.0
            } else {
                (CANVAS_W as f32) - 72.0 - self.rand_f32() * 95.0
            };
            let target_y = 64.0 + self.rand_f32() * 145.0;
            let start_y = (CANVAS_H as f32) - 24.0;
            let vx = (self.rand_f32() - 0.5) * 32.0;
            let vy = -540.0 - self.rand_f32() * 140.0;
            self.rockets.push(Rocket {
                x,
                y: start_y,
                px: x,
                py: start_y,
                vx,
                vy,
                target_y,
                palette: palette % PALETTES.len(),
            });
        }

        fn spawn_burst(&mut self, cx: f32, cy: f32, palette_idx: usize) {
            let colors = PALETTES[palette_idx % PALETTES.len()];
            // Outer chrysanthemum ring
            let count = 42;
            for i in 0..count {
                let angle = (i as f32 / count as f32) * std::f32::consts::TAU
                    + (self.rand_f32() - 0.5) * 0.14;
                let speed = 85.0 + self.rand_f32() * 115.0;
                let (r, g, b) = colors[(i + (self.next_u32() as usize)) % colors.len()];
                let max_life = 0.85 + self.rand_f32() * 0.55;
                let size = 1.6 + self.rand_f32() * 1.4;
                let twinkle_phase = self.rand_f32() * std::f32::consts::TAU;
                self.sparks.push(Spark {
                    x: cx,
                    y: cy,
                    px: cx,
                    py: cy,
                    vx: angle.cos() * speed,
                    vy: angle.sin() * speed,
                    r,
                    g,
                    b,
                    life: max_life,
                    max_life,
                    size,
                    twinkle_phase,
                });
            }
            // Inner golden glitter ring
            for i in 0..16 {
                let angle = (i as f32 / 16.0) * std::f32::consts::TAU + self.rand_f32() * 0.2;
                let speed = 35.0 + self.rand_f32() * 45.0;
                let max_life = 0.65 + self.rand_f32() * 0.35;
                let twinkle_phase = self.rand_f32() * std::f32::consts::TAU;
                self.sparks.push(Spark {
                    x: cx,
                    y: cy,
                    px: cx,
                    py: cy,
                    vx: angle.cos() * speed,
                    vy: angle.sin() * speed,
                    r: 255,
                    g: 248,
                    b: 196,
                    life: max_life,
                    max_life,
                    size: 1.4,
                    twinkle_phase,
                });
            }
        }

        fn update(&mut self, dt: f32, elapsed_ms: f32, allow_launches: bool) {
            if allow_launches && elapsed_ms >= self.next_launch_ms {
                if self.burst_count == 0 {
                    // Grand opening twin salute on left & right flanks!
                    self.spawn_rocket(true, 0);
                    self.spawn_rocket(false, 1);
                    self.burst_count += 2;
                    self.next_launch_ms = elapsed_ms + 950.0;
                } else {
                    let left = (self.burst_count % 2) == 0;
                    let pal = (self.burst_count as usize) % PALETTES.len();
                    self.spawn_rocket(left, pal);
                    if self.burst_count % 3 == 0 {
                        // Occasional festive double burst
                        self.spawn_rocket(!left, pal + 1);
                    }
                    self.burst_count += 1;
                    self.next_launch_ms = elapsed_ms + 820.0 + self.rand_f32() * 520.0;
                }
            }

            // Update rising rockets
            let mut bursts = Vec::new();
            let mut i = 0;
            while i < self.rockets.len() {
                let (rx, ry, exploded, pal) = {
                    let r = &mut self.rockets[i];
                    r.px = r.x;
                    r.py = r.y;
                    r.x += r.vx * dt;
                    r.y += r.vy * dt;
                    r.vy += 320.0 * dt; // slight deceleration as rocket climbs
                    (r.x, r.y, r.y <= r.target_y || r.vy >= -40.0, r.palette)
                };

                // Trailing golden exhaust sparks
                if self.sparks.len() < 520 {
                    let svx = (self.rand_f32() - 0.5) * 24.0;
                    let svy = 30.0 + self.rand_f32() * 30.0;
                    self.sparks.push(Spark {
                        x: rx,
                        y: ry,
                        px: rx,
                        py: ry,
                        vx: svx,
                        vy: svy,
                        r: 253,
                        g: 224,
                        b: 120,
                        life: 0.22,
                        max_life: 0.22,
                        size: 1.3,
                        twinkle_phase: 0.0,
                    });
                }

                if exploded {
                    bursts.push((rx, ry, pal));
                    self.rockets.swap_remove(i);
                } else {
                    i += 1;
                }
            }

            for (bx, by, pal) in bursts {
                self.spawn_burst(bx, by, pal);
            }

            // Update burst sparks
            let drag = (0.96_f32).powf(dt * 60.0);
            let mut j = 0;
            while j < self.sparks.len() {
                let s = &mut self.sparks[j];
                s.life -= dt;
                if s.life <= 0.0 {
                    self.sparks.swap_remove(j);
                    continue;
                }
                s.px = s.x;
                s.py = s.y;
                s.vx *= drag;
                s.vy = s.vy * drag + 115.0 * dt;
                s.x += s.vx * dt;
                s.y += s.vy * dt;
                j += 1;
            }
        }

        fn draw(&self, buf: &mut [u8], w: i32, h: i32, elapsed_s: f32) {
            // Draw rising rockets
            for r in &self.rockets {
                draw_glow_line(buf, w, h, r.px, r.py, r.x, r.y, 255, 240, 170, 220);
                draw_glow_dot(buf, w, h, r.x, r.y, 2.8, 255, 250, 210, 255);
            }
            // Draw sparks with glowing trails & subtle twinkle
            for s in &self.sparks {
                let ratio = (s.life / s.max_life).clamp(0.0, 1.0);
                let twinkle = if ratio < 0.45 {
                    0.65 + 0.35 * (elapsed_s * 28.0 + s.twinkle_phase).sin()
                } else {
                    1.0
                };
                let alpha = (ratio.powf(0.75) * twinkle * 255.0).clamp(0.0, 255.0) as u8;
                let trail_alpha = ((alpha as f32) * 0.55) as u8;
                draw_glow_line(buf, w, h, s.px, s.py, s.x, s.y, s.r, s.g, s.b, trail_alpha);
                draw_glow_dot(buf, w, h, s.x, s.y, s.size * (0.55 + 0.45 * ratio), s.r, s.g, s.b, alpha);
            }
        }
    }

    // --- Persistent GDI Surface for Silky 60 Hz UpdateLayeredWindow ---

    struct LayeredSurface {
        dc: HDC,
        hbmp: HBITMAP,
        old_bmp: HGDIOBJ,
        bits: *mut u8,
        w: i32,
        h: i32,
    }

    impl LayeredSurface {
        unsafe fn new(w: i32, h: i32) -> Option<Self> {
            let dc = CreateCompatibleDC(None);
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut ptr: *mut std::ffi::c_void = std::ptr::null_mut();
            let Ok(hbmp) = CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut ptr, None, 0)
            else {
                let _ = DeleteDC(dc);
                return None;
            };
            let old_bmp = SelectObject(dc, hbmp.into());
            Some(Self {
                dc,
                hbmp,
                old_bmp,
                bits: ptr as *mut u8,
                w,
                h,
            })
        }

        unsafe fn as_slice_mut(&mut self) -> &mut [u8] {
            std::slice::from_raw_parts_mut(self.bits, (self.w * self.h * 4) as usize)
        }

        unsafe fn present(&self, hwnd: HWND, pos_x: i32, pos_y: i32, global_alpha: u8) {
            let pt_dst = POINT { x: pos_x, y: pos_y };
            let pt_src = POINT { x: 0, y: 0 };
            let size = SIZE {
                cx: self.w,
                cy: self.h,
            };
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: global_alpha,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            let _ = UpdateLayeredWindow(
                hwnd,
                None,
                Some(&pt_dst),
                Some(&size),
                Some(self.dc),
                Some(&pt_src),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            );
        }
    }

    impl Drop for LayeredSurface {
        fn drop(&mut self) {
            unsafe {
                SelectObject(self.dc, self.old_bmp);
                let _ = DeleteObject(self.hbmp.into());
                let _ = DeleteDC(self.dc);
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

    fn run_loop(
        hwnd_raw: Arc<AtomicIsize>,
        pending: Arc<Mutex<Option<CelebrationFrame>>>,
        visible: Arc<AtomicBool>,
    ) {
        unsafe {
            let hmodule = match GetModuleHandleW(None) {
                Ok(m) => m,
                Err(_) => return,
            };
            let hinst = HINSTANCE(hmodule.0);
            let class_name = w!("IGTCelebrationOverlayWnd");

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
                w!("In Game Tracker Celebration"),
                WS_POPUP,
                0,
                0,
                CANVAS_W,
                CANVAS_H,
                None,
                None,
                Some(hinst),
                None,
            ) {
                Ok(h) => h,
                Err(_) => return,
            };

            hwnd_raw.store(hwnd.0 as isize, Ordering::Release);

            let mut active_frame: Option<CelebrationFrame> = None;
            let mut parchment: Option<(i32, i32, Vec<u8>)> = None;
            let mut surface: Option<LayeredSurface> = None;
            let mut fireworks: Option<FireworkSystem> = None;
            let mut started_at: Option<Instant> = None;
            let mut last_tick: Option<Instant> = None;
            let mut timer_active = false;
            let mut win_pos: (i32, i32) = (0, 20);

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                match msg.message {
                    WM_APP_SHOW => {
                        let frame_opt = pending.lock().ok().and_then(|mut g| g.take());
                        if let Some(frame) = frame_opt {
                            let screen_w = GetSystemMetrics(SM_CXSCREEN).max(800);
                            let screen_h = GetSystemMetrics(SM_CYSCREEN).max(600);
                            let pos_x = (screen_w - CANVAS_W) / 2;
                            // Position near top edge so scroll starts at top of screen and unfurls into screen center
                            let pos_y = ((screen_h - CANVAS_H) / 6).clamp(16, 84);
                            win_pos = (pos_x, pos_y);

                            parchment = Some(prerender_parchment(&frame));
                            if surface.is_none() {
                                surface = LayeredSurface::new(CANVAS_W, CANVAS_H);
                            }
                            let seed = Instant::now().elapsed().as_nanos() as u64
                                ^ (frame.game_name.len() as u64 * 0x517C_C1B7);
                            fireworks = Some(FireworkSystem::new(seed));
                            active_frame = Some(frame);
                            let now = Instant::now();
                            started_at = Some(now);
                            last_tick = Some(now);

                            if let (Some(ref mut surf), Some((pw, ph, ref pbuf))) =
                                (&mut surface, &parchment)
                            {
                                compose_frame(
                                    surf.as_slice_mut(),
                                    *pw,
                                    *ph,
                                    pbuf,
                                    0.0,
                                    0.0,
                                    fireworks.as_ref(),
                                    0.0,
                                );
                                surf.present(hwnd, win_pos.0, win_pos.1, 0);
                            }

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

                            if !timer_active {
                                let _ = SetTimer(Some(hwnd), TIMER_ANIM, 16, None);
                                timer_active = true;
                            }
                        }
                    }
                    WM_TIMER => {
                        if msg.wParam.0 == TIMER_ANIM {
                            let (
                                Some(ref frame),
                                Some(start),
                                Some(ref mut surf),
                                Some((pw, ph, ref pbuf)),
                                Some(ref mut fw),
                            ) = (
                                &active_frame,
                                started_at,
                                &mut surface,
                                &parchment,
                                &mut fireworks,
                            )
                            else {
                                continue;
                            };

                            let now = Instant::now();
                            let dt = last_tick
                                .map(|lt| now.duration_since(lt).as_secs_f32().clamp(0.004, 0.05))
                                .unwrap_or(0.016);
                            last_tick = Some(now);

                            let elapsed_ms = start.elapsed().as_secs_f32() * 1000.0;
                            let total_non_preview = DESCENT_MS + UNROLL_MS + HOLD_MS + ROLLUP_MS;

                            if !frame.is_preview && elapsed_ms >= total_non_preview {
                                let _ = KillTimer(Some(hwnd), TIMER_ANIM);
                                timer_active = false;
                                active_frame = None;
                                parchment = None;
                                surface = None;
                                fireworks = None;
                                started_at = None;
                                let _ = ShowWindow(hwnd, SW_HIDE);
                                visible.store(false, Ordering::Release);
                                continue;
                            }

                            // Compute scroll descent, unroll progress (0..1), and master alpha
                            let (descent_t, unroll_t, global_alpha, allow_fw) =
                                if elapsed_ms < DESCENT_MS {
                                    let t = (elapsed_ms / DESCENT_MS).clamp(0.0, 1.0);
                                    let ease = 1.0 - (1.0 - t).powi(3);
                                    (ease, 0.0, (ease * 255.0).round() as u8, false)
                                } else if elapsed_ms < DESCENT_MS + UNROLL_MS {
                                    let t = ((elapsed_ms - DESCENT_MS) / UNROLL_MS).clamp(0.0, 1.0);
                                    // Silky ease-out-back subtle settle for authentic heavy parchment unroll
                                    let unroll = ease_out_scroll(t);
                                    (1.0, unroll, 255, t > 0.35)
                                } else if frame.is_preview
                                    || elapsed_ms < DESCENT_MS + UNROLL_MS + HOLD_MS
                                {
                                    let allow = frame.is_preview
                                        || elapsed_ms < DESCENT_MS + UNROLL_MS + HOLD_MS - 1400.0;
                                    (1.0, 1.0, 255, allow)
                                } else {
                                    // Roll-up & fade-out
                                    let t = ((elapsed_ms - DESCENT_MS - UNROLL_MS - HOLD_MS)
                                        / ROLLUP_MS)
                                        .clamp(0.0, 1.0);
                                    let ease_in = t * t * (3.0 - 2.0 * t);
                                    let unroll = (1.0 - ease_in).clamp(0.0, 1.0);
                                    let alpha = if t > 0.45 {
                                        ((1.0 - (t - 0.45) / 0.55) * 255.0).clamp(0.0, 255.0) as u8
                                    } else {
                                        255
                                    };
                                    (1.0 - ease_in * 0.25, unroll, alpha, false)
                                };

                            fw.update(dt, elapsed_ms, allow_fw);

                            compose_frame(
                                surf.as_slice_mut(),
                                *pw,
                                *ph,
                                pbuf,
                                descent_t,
                                unroll_t,
                                Some(fw),
                                elapsed_ms / 1000.0,
                            );
                            surf.present(hwnd, win_pos.0, win_pos.1, global_alpha);
                        }
                    }
                    WM_APP_HIDE => {
                        if timer_active {
                            let _ = KillTimer(Some(hwnd), TIMER_ANIM);
                            timer_active = false;
                        }
                        active_frame = None;
                        parchment = None;
                        surface = None;
                        fireworks = None;
                        started_at = None;
                        let _ = ShowWindow(hwnd, SW_HIDE);
                        visible.store(false, Ordering::Release);
                    }
                    WM_APP_SHUTDOWN => {
                        if timer_active {
                            let _ = KillTimer(Some(hwnd), TIMER_ANIM);
                        }
                        drop(surface.take());
                        let _ = DestroyWindow(hwnd);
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

    fn ease_out_scroll(t: f32) -> f32 {
        // Smooth organic cubic ease with tiny 1.5% weight settle at the bottom
        if t < 0.88 {
            let u = t / 0.88;
            let ease = 1.0 - (1.0 - u).powi(3);
            ease * 1.015
        } else {
            let u = (t - 0.88) / 0.12;
            1.015 - 0.015 * (u * u * (3.0 - 2.0 * u))
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    unsafe fn make_font(
        face: &str,
        px: i32,
        weight: i32,
        italic: bool,
    ) -> windows::Win32::Graphics::Gdi::HFONT {
        let face_w = to_wide(face);
        CreateFontW(
            -px,
            0,
            0,
            0,
            weight,
            if italic { 1 } else { 0 },
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            0,
            PCWSTR(face_w.as_ptr()),
        )
    }

    unsafe fn measure_w(dc: HDC, text: &str) -> i32 {
        let wide: Vec<u16> = OsStr::new(text).encode_wide().collect();
        if wide.is_empty() {
            return 0;
        }
        let mut sz = SIZE::default();
        let _ = GetTextExtentPoint32W(dc, &wide, &mut sz);
        sz.cx
    }

    #[inline]
    fn blend_pixel(buf: &mut [u8], w: i32, h: i32, x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) {
        if x < 0 || y < 0 || x >= w || y >= h || a == 0 {
            return;
        }
        let idx = ((y * w + x) * 4) as usize;
        let sa = a as f32 / 255.0;
        let inv_sa = 1.0 - sa;
        let da = buf[idx + 3] as f32 / 255.0;
        let out_a = sa + da * inv_sa;
        if out_a <= 0.0001 {
            return;
        }
        buf[idx] = (b as f32 * sa + buf[idx] as f32 * inv_sa).clamp(0.0, 255.0) as u8;
        buf[idx + 1] = (g as f32 * sa + buf[idx + 1] as f32 * inv_sa).clamp(0.0, 255.0) as u8;
        buf[idx + 2] = (r as f32 * sa + buf[idx + 2] as f32 * inv_sa).clamp(0.0, 255.0) as u8;
        buf[idx + 3] = (out_a * 255.0).clamp(0.0, 255.0) as u8;
    }

    /// Additive luminous blend for fireworks sparks so they glow vibrantly over dark scenes.
    #[inline]
    fn add_glow_pixel(buf: &mut [u8], w: i32, h: i32, x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) {
        if x < 0 || y < 0 || x >= w || y >= h || a == 0 {
            return;
        }
        let idx = ((y * w + x) * 4) as usize;
        let sa = a as f32 / 255.0;
        let nb = (buf[idx] as f32 + b as f32 * sa).min(255.0) as u8;
        let ng = (buf[idx + 1] as f32 + g as f32 * sa).min(255.0) as u8;
        let nr = (buf[idx + 2] as f32 + r as f32 * sa).min(255.0) as u8;
        let na = ((buf[idx + 3] as f32 + a as f32).min(255.0) as u8)
            .max(nb)
            .max(ng)
            .max(nr);
        buf[idx] = nb;
        buf[idx + 1] = ng;
        buf[idx + 2] = nr;
        buf[idx + 3] = na;
    }

    fn draw_glow_dot(
        buf: &mut [u8],
        w: i32,
        h: i32,
        cx: f32,
        cy: f32,
        radius: f32,
        r: u8,
        g: u8,
        b: u8,
        alpha: u8,
    ) {
        let ir = (radius * 2.2).ceil() as i32;
        let icx = cx.round() as i32;
        let icy = cy.round() as i32;
        for dy in -ir..=ir {
            for dx in -ir..=ir {
                let d = ((dx * dx + dy * dy) as f32).sqrt();
                if d > radius * 2.2 {
                    continue;
                }
                let falloff = if d <= radius * 0.6 {
                    1.0
                } else {
                    (1.0 - (d - radius * 0.6) / (radius * 1.6)).powi(2)
                };
                let a = (alpha as f32 * falloff).clamp(0.0, 255.0) as u8;
                add_glow_pixel(buf, w, h, icx + dx, icy + dy, r, g, b, a);
            }
        }
    }

    fn draw_glow_line(
        buf: &mut [u8],
        w: i32,
        h: i32,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        r: u8,
        g: u8,
        b: u8,
        alpha: u8,
    ) {
        let dx = x1 - x0;
        let dy = y1 - y0;
        let steps = dx.abs().max(dy.abs()).ceil() as i32;
        if steps <= 0 {
            return;
        }
        let steps = steps.min(28);
        for s in 0..=steps {
            let t = s as f32 / steps as f32;
            let x = (x0 + dx * t).round() as i32;
            let y = (y0 + dy * t).round() as i32;
            let a = (alpha as f32 * (0.35 + 0.65 * t)) as u8;
            add_glow_pixel(buf, w, h, x, y, r, g, b, a);
        }
    }

    #[inline]
    fn fast_noise(x: i32, y: i32) -> f32 {
        let mut n = (x.wrapping_mul(374_761_393))
            .wrapping_add(y.wrapping_mul(668_265_263)) as u32;
        n = (n ^ (n >> 13)).wrapping_mul(1_274_126_177);
        n ^= n >> 16;
        (n & 0xFF) as f32 / 255.0
    }

    /// Draws a horizontal ornate wooden roller with 3D cylindrical shading and turned golden finials.
    fn draw_wooden_roller(
        buf: &mut [u8],
        cw: i32,
        ch: i32,
        center_x: i32,
        center_y: i32,
        scroll_w: i32,
        spin_phase: f32,
    ) {
        let half_rod = scroll_w / 2 + 12;
        let finial_end = scroll_w / 2 + ROLLER_OVERHANG;

        // Subtle drop shadow beneath roller
        for dy in (ROLLER_R - 2)..=(ROLLER_R + 7) {
            let t = (dy - (ROLLER_R - 2)) as f32 / 9.0;
            let a = ((1.0 - t).powi(2) * 110.0) as u8;
            for dx in -(half_rod + 6)..=(half_rod + 6) {
                blend_pixel(buf, cw, ch, center_x + dx, center_y + dy, 0, 0, 0, a);
            }
        }

        // Main dark walnut wooden cylinder
        for dy in -ROLLER_R..=ROLLER_R {
            let ny = (dy as f32) / (ROLLER_R as f32);
            if ny.abs() > 1.0 {
                continue;
            }
            let light = (1.0 - (ny + 0.32).powi(2)).clamp(0.0, 1.0);
            let spec = (1.0 - (ny + 0.42).abs() * 3.4).clamp(0.0, 1.0).powi(2);
            // Subtle rolling highlight shimmer tied to unroll spin
            let grain_shift = ((dy as f32 * 0.45 + spin_phase * 6.0).sin() * 0.5 + 0.5) * 10.0;

            let r = (36.0 + light * 76.0 + spec * 55.0 + grain_shift).clamp(0.0, 255.0) as u8;
            let g = (19.0 + light * 44.0 + spec * 36.0 + grain_shift * 0.6).clamp(0.0, 255.0) as u8;
            let b = (9.0 + light * 20.0 + spec * 18.0).clamp(0.0, 255.0) as u8;

            for dx in -half_rod..=half_rod {
                // Decorative brass bands near both ends of the wood cylinder
                let adx = dx.abs();
                if (adx >= half_rod - 14 && adx <= half_rod - 8)
                    || (adx >= scroll_w / 2 - 4 && adx <= scroll_w / 2)
                {
                    let gr = (145.0 + light * 95.0 + spec * 45.0).min(255.0) as u8;
                    let gg = (96.0 + light * 88.0 + spec * 48.0).min(255.0) as u8;
                    let gb = (22.0 + light * 36.0 + spec * 40.0).min(255.0) as u8;
                    blend_pixel(buf, cw, ch, center_x + dx, center_y + dy, gr, gg, gb, 255);
                } else {
                    blend_pixel(buf, cw, ch, center_x + dx, center_y + dy, r, g, b, 255);
                }
            }
        }

        // Turned golden end-cap finials on left & right ends
        for side in [-1, 1] {
            for step in 0..=(finial_end - half_rod) {
                let t = step as f32 / (finial_end - half_rod) as f32;
                // Sculpted profile: wide collar -> narrow neck -> golden bulb -> pointed tip
                let radius_f = if t < 0.22 {
                    (ROLLER_R as f32) * 1.12
                } else if t < 0.42 {
                    (ROLLER_R as f32) * 0.58
                } else if t < 0.78 {
                    let u = (t - 0.42) / 0.36;
                    (ROLLER_R as f32) * (0.58 + 0.44 * (u * std::f32::consts::PI).sin())
                } else {
                    let u = (t - 0.78) / 0.22;
                    (ROLLER_R as f32) * 0.58 * (1.0 - u)
                };
                let ir = radius_f.ceil() as i32;
                let x = center_x + side * (half_rod + step);
                for dy in -ir..=ir {
                    let ny = if radius_f > 0.5 {
                        (dy as f32) / radius_f
                    } else {
                        0.0
                    };
                    if ny.abs() > 1.05 {
                        continue;
                    }
                    let cov = (1.05 - ny.abs()).clamp(0.0, 0.25) * 4.0;
                    let light = (1.0 - (ny + 0.35).powi(2)).clamp(0.0, 1.0);
                    let spec = (1.0 - (ny + 0.45).abs() * 3.0).clamp(0.0, 1.0).powi(2);
                    let r = (135.0 + light * 105.0 + spec * 50.0).min(255.0) as u8;
                    let g = (86.0 + light * 98.0 + spec * 52.0).min(255.0) as u8;
                    let b = (18.0 + light * 42.0 + spec * 60.0).min(255.0) as u8;
                    blend_pixel(buf, cw, ch, x, center_y + dy, r, g, b, (255.0 * cov) as u8);
                }
            }
        }
    }

    fn draw_wax_seal(buf: &mut [u8], w: i32, h: i32, cx: i32, cy: i32, radius: f32) {
        // Twin crimson ribbon tails behind seal
        for dy in 4i32..=28 {
            let spread = (dy as f32 * 0.32) as i32;
            for side in [-1i32, 1] {
                let rx_center = cx + side * (5 + spread);
                for dx in -4i32..=4 {
                    if dy > 22 && dx.abs() < (dy - 22) {
                        continue; // V-notch ribbon tip
                    }
                    blend_pixel(buf, w, h, rx_center + dx, cy + dy, 153, 27, 27, 235);
                }
            }
        }
        // Scalloped wax seal disc
        let ir = (radius + 3.0) as i32;
        for dy in -ir..=ir {
            for dx in -ir..=ir {
                let d = ((dx * dx + dy * dy) as f32).sqrt();
                let angle = (dy as f32).atan2(dx as f32);
                let edge = radius + (angle * 9.0).sin() * 1.1;
                if d > edge + 0.8 {
                    continue;
                }
                let cov = (edge + 0.8 - d).clamp(0.0, 1.0);
                let light = (1.0 - ((dx + 3) as f32 / radius).powi(2) * 0.3
                    - ((dy + 3) as f32 / radius).powi(2) * 0.3)
                    .clamp(0.35, 1.1);
                if (d - (radius - 3.6)).abs() < 1.1 {
                    // Embossed gold inner ring
                    blend_pixel(buf, w, h, cx + dx, cy + dy, 251, 191, 36, (230.0 * cov) as u8);
                } else {
                    let r = (165.0 * light).min(235.0) as u8;
                    let g = (26.0 * light).min(70.0) as u8;
                    let b = (26.0 * light).min(70.0) as u8;
                    blend_pixel(buf, w, h, cx + dx, cy + dy, r, g, b, (248.0 * cov) as u8);
                }
            }
        }
        // Gold 4-point star emblem inside wax seal
        for d in -7i32..=7 {
            let a = (255.0 * (1.0 - d.abs() as f32 / 8.0)) as u8;
            blend_pixel(buf, w, h, cx + d, cy, 254, 240, 138, a);
            blend_pixel(buf, w, h, cx, cy + d, 254, 240, 138, a);
        }
        for d in -4i32..=4 {
            let a = (220.0 * (1.0 - d.abs() as f32 / 5.0)) as u8;
            blend_pixel(buf, w, h, cx + d, cy + d, 251, 191, 36, a);
            blend_pixel(buf, w, h, cx + d, cy - d, 251, 191, 36, a);
        }
    }

    fn draw_ornate_divider(buf: &mut [u8], w: i32, h: i32, cx: i32, cy: i32, half_len: i32) {
        for dx in -half_len..=half_len {
            let dist = dx.abs() as f32 / half_len as f32;
            let a = ((1.0 - dist.powi(2)) * 210.0) as u8;
            blend_pixel(buf, w, h, cx + dx, cy, 154, 92, 24, a);
        }
        // Center diamond ornament
        for dy in -5i32..=5 {
            let span = 5 - dy.abs();
            for dx in -span..=span {
                let inner = dx.abs() + dy.abs() <= 2;
                let (r, g, b) = if inner { (251, 191, 36) } else { (146, 64, 14) };
                blend_pixel(buf, w, h, cx + dx, cy + dy, r, g, b, 245);
            }
        }
    }

    unsafe fn draw_aa_text(
        buf: &mut [u8],
        w: i32,
        h: i32,
        dc_scratch: HDC,
        scratch_bits: *mut u8,
        text: &str,
        x: i32,
        y: i32,
        r: u8,
        g: u8,
        b: u8,
    ) {
        let wide: Vec<u16> = OsStr::new(text).encode_wide().collect();
        if wide.is_empty() {
            return;
        }
        let mut sz = SIZE::default();
        let _ = GetTextExtentPoint32W(dc_scratch, &wide, &mut sz);
        let tw = (sz.cx + 6).min(w - x).max(0);
        let th = (sz.cy + 4).min(h - y).max(0);
        if tw <= 0 || th <= 0 {
            return;
        }

        for sy in 0..th {
            let row_start = ((sy * w) * 4) as usize;
            std::ptr::write_bytes(scratch_bits.add(row_start), 0, (tw * 4) as usize);
        }
        let _ = TextOutW(dc_scratch, 0, 0, &wide);
        let _ = GdiFlush();

        for sy in 0..th {
            for sx in 0..tw {
                let s_idx = ((sy * w + sx) * 4) as usize;
                let lum = *scratch_bits.add(s_idx + 1);
                if lum > 0 {
                    blend_pixel(buf, w, h, x + sx, y + sy, r, g, b, lum);
                }
            }
        }
    }

    /// Pre-renders the entire antique parchment manuscript (texture, ornate borders,
    /// illuminated calligraphy typography, and royal wax seal) once per celebration.
    unsafe fn prerender_parchment(frame: &CelebrationFrame) -> (i32, i32, Vec<u8>) {
        let w = SCROLL_W;
        let h = SCROLL_H;
        let mut buf = vec![0u8; (w * h * 4) as usize];

        // 1. Aged parchment paper with subtle organic deckled side edges & warm antique vignette
        for y in 0..h {
            let fy = y as f32 / h as f32;
            // Subtle organic wavy edge (deckled ancient paper)
            let left_edge = 3.0
                + (y as f32 * 0.055).sin() * 1.8
                + (y as f32 * 0.19).cos() * 0.9;
            let right_edge = (w as f32 - 3.0)
                - (y as f32 * 0.048).cos() * 1.8
                - (y as f32 * 0.17).sin() * 0.9;

            for x in 0..w {
                let fx = x as f32;
                if fx < left_edge - 0.8 || fx > right_edge + 0.8 {
                    continue;
                }
                let cov = (fx - (left_edge - 0.8))
                    .min((right_edge + 0.8) - fx)
                    .clamp(0.0, 1.0);

                // Radial antique parchment vignette (lighter creamy center, warm toasted edges)
                let nx = (fx / w as f32 - 0.5) * 2.0;
                let ny = (fy - 0.5) * 2.0;
                let vig = (nx * nx * 0.72 + ny * ny * 0.35).clamp(0.0, 1.0);
                let grain = (fast_noise(x / 2, y / 2) - 0.5) * 14.0
                    + (fast_noise(x, y / 4) - 0.5) * 6.0;
                let edge_burn = if fx < left_edge + 16.0 {
                    1.0 - ((fx - left_edge) / 16.0).clamp(0.0, 1.0)
                } else if fx > right_edge - 16.0 {
                    1.0 - ((right_edge - fx) / 16.0).clamp(0.0, 1.0)
                } else {
                    0.0
                };

                let r = (247.0 - vig * 34.0 - edge_burn * 36.0 + grain).clamp(0.0, 255.0) as u8;
                let g = (232.0 - vig * 46.0 - edge_burn * 48.0 + grain * 0.85).clamp(0.0, 255.0) as u8;
                let b = (192.0 - vig * 64.0 - edge_burn * 54.0 + grain * 0.6).clamp(0.0, 255.0) as u8;
                blend_pixel(&mut buf, w, h, x, y, r, g, b, (248.0 * cov) as u8);
            }
        }

        // 2. Ornate double-line illuminated manuscript border & corner flourishes
        let pad_o = 18;
        let pad_i = 24;
        for x in pad_o..(w - pad_o) {
            blend_pixel(&mut buf, w, h, x, pad_o, 146, 64, 14, 185);
            blend_pixel(&mut buf, w, h, x, pad_o + 1, 180, 118, 36, 130);
            blend_pixel(&mut buf, w, h, x, h - 1 - pad_o, 146, 64, 14, 185);
            blend_pixel(&mut buf, w, h, x, h - 2 - pad_o, 180, 118, 36, 130);
        }
        for y in pad_o..(h - pad_o) {
            blend_pixel(&mut buf, w, h, pad_o, y, 146, 64, 14, 185);
            blend_pixel(&mut buf, w, h, pad_o + 1, y, 180, 118, 36, 130);
            blend_pixel(&mut buf, w, h, w - 1 - pad_o, y, 146, 64, 14, 185);
            blend_pixel(&mut buf, w, h, w - 2 - pad_o, y, 180, 118, 36, 130);
        }
        for x in pad_i..(w - pad_i) {
            blend_pixel(&mut buf, w, h, x, pad_i, 180, 120, 42, 115);
            blend_pixel(&mut buf, w, h, x, h - 1 - pad_i, 180, 120, 42, 115);
        }
        for y in pad_i..(h - pad_i) {
            blend_pixel(&mut buf, w, h, pad_i, y, 180, 120, 42, 115);
            blend_pixel(&mut buf, w, h, w - 1 - pad_i, y, 180, 120, 42, 115);
        }
        // Corner gold diamond studs
        for &(cx, cy) in &[
            (pad_i, pad_i),
            (w - 1 - pad_i, pad_i),
            (pad_i, h - 1 - pad_i),
            (w - 1 - pad_i, h - 1 - pad_i),
        ] {
            for dy in -4i32..=4 {
                let s = 4 - dy.abs();
                for dx in -s..=s {
                    blend_pixel(&mut buf, w, h, cx + dx, cy + dy, 161, 82, 18, 225);
                }
            }
        }

        // 3. Soft decorative ribbon backdrop behind Total Playtime & Sessions
        let pill_w = 390;
        let pill_h = 40;
        let pill_x = (w - pill_w) / 2;
        let pill_y = 166;
        for dy in 0..pill_h {
            for dx in 0..pill_w {
                let edge_x = (dx.min(pill_w - 1 - dx) as f32 / 14.0).clamp(0.0, 1.0);
                let is_border = dy == 0 || dy == pill_h - 1;
                if is_border {
                    blend_pixel(
                        &mut buf,
                        w,
                        h,
                        pill_x + dx,
                        pill_y + dy,
                        161,
                        98,
                        7,
                        (180.0 * edge_x) as u8,
                    );
                } else {
                    blend_pixel(
                        &mut buf,
                        w,
                        h,
                        pill_x + dx,
                        pill_y + dy,
                        120,
                        53,
                        15,
                        (34.0 * edge_x) as u8,
                    );
                }
            }
        }

        // 4. Typography rendered via GDI scratch DIB with classic serif ("Georgia")
        let dc_scratch = CreateCompatibleDC(None);
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut scratch_ptr: *mut std::ffi::c_void = std::ptr::null_mut();
        let hbmp_scratch =
            CreateDIBSection(Some(dc_scratch), &bmi, DIB_RGB_COLORS, &mut scratch_ptr, None, 0)
                .expect("CreateDIBSection failed");
        let old_bmp = SelectObject(dc_scratch, hbmp_scratch.into());
        SetBkMode(dc_scratch, TRANSPARENT);
        SetTextColor(dc_scratch, COLORREF(0x00FF_FFFF));

        let font_eyebrow = make_font("Georgia", 14, FW_BOLD.0 as i32, false);
        let title_px = if frame.game_name.len() > 26 {
            24
        } else if frame.game_name.len() > 18 {
            28
        } else {
            32
        };
        let font_title = make_font("Georgia", title_px, FW_BOLD.0 as i32, false);
        let font_time = make_font("Georgia", 20, FW_BOLD.0 as i32, false);
        let font_dates = make_font("Georgia", 14, FW_SEMIBOLD.0 as i32, true);
        let font_caption = make_font("Georgia", 12, FW_NORMAL.0 as i32, true);

        let old_f = SelectObject(dc_scratch, font_eyebrow.into());
        let sb = scratch_ptr as *mut u8;

        // Eyebrow chronicle banner
        let eyebrow = if frame.is_preview {
            "\u{2726}   CHRONICLE COMPLETED  \u{00B7}  PREVIEW   \u{2726}"
        } else {
            "\u{2726}   CHRONICLE COMPLETED   \u{2726}"
        };
        let w_eye = measure_w(dc_scratch, eyebrow);
        draw_aa_text(&mut buf, w, h, dc_scratch, sb, eyebrow, (w - w_eye) / 2, 42, 148, 45, 16);

        // Upper ornate divider
        draw_ornate_divider(&mut buf, w, h, w / 2, 68, 175);

        // Game Title (rich dark antique ink with subtle warm highlight)
        SelectObject(dc_scratch, font_title.into());
        let w_title = measure_w(dc_scratch, &frame.game_name).min(w - 64);
        let title_y = 88 + (32 - title_px) / 2;
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &frame.game_name,
            (w - w_title) / 2 + 1,
            title_y + 1,
            255,
            245,
            215,
        );
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &frame.game_name,
            (w - w_title) / 2,
            title_y,
            30,
            17,
            8,
        );

        // Lower ornate divider
        draw_ornate_divider(&mut buf, w, h, w / 2, 144, 130);

        // Total Playtime + Sessions inside golden ribbon pill
        SelectObject(dc_scratch, font_time.into());
        let sess_word = if frame.sessions_count == 1 {
            "Session"
        } else {
            "Sessions"
        };
        let time_str = format!(
            "Total: {}  \u{00B7}  {} {}",
            frame.total_playtime_label, frame.sessions_count, sess_word
        );
        let w_time = measure_w(dc_scratch, &time_str);
        draw_aa_text(&mut buf, w, h, dc_scratch, sb, &time_str, (w - w_time) / 2, 174, 124, 45, 18);

        // Start -> End dates + Journey span in days
        SelectObject(dc_scratch, font_dates.into());
        let day_word = if frame.journey_days == 1 { "Day" } else { "Days" };
        let dates_str = format!(
            "Started: {}  \u{2022}  Finished: {}  ({} {})",
            frame.started_label, frame.finished_label, frame.journey_days, day_word
        );
        let w_dates = measure_w(dc_scratch, &dates_str);
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &dates_str,
            (w - w_dates) / 2,
            222,
            68,
            40,
            18,
        );

        // Subtle epilogue line above wax seal
        SelectObject(dc_scratch, font_caption.into());
        let sub = "Recorded by In Game Tracker";
        let w_sub = measure_w(dc_scratch, sub);
        draw_aa_text(&mut buf, w, h, dc_scratch, sb, sub, (w - w_sub) / 2, 248, 128, 86, 46);

        // Royal crimson & gold wax seal at bottom center of parchment
        draw_wax_seal(&mut buf, w, h, w / 2, 294, 18.0);

        SelectObject(dc_scratch, old_bmp);
        SelectObject(dc_scratch, old_f);
        let _ = DeleteObject(hbmp_scratch.into());
        let _ = DeleteObject(font_eyebrow.into());
        let _ = DeleteObject(font_title.into());
        let _ = DeleteObject(font_time.into());
        let _ = DeleteObject(font_dates.into());
        let _ = DeleteObject(font_caption.into());
        let _ = DeleteDC(dc_scratch);

        (w, h, buf)
    }

    /// Composes one 60 Hz animation frame:
    /// 1) Fireworks behind & flanking the scroll
    /// 2) Exposed slice of the pre-rendered ancient parchment with top/bottom roller cast shadows
    /// 3) Carved walnut + gold finial Top Roller and descending Bottom Roller
    fn compose_frame(
        dst: &mut [u8],
        pw: i32,
        ph: i32,
        pbuf: &[u8],
        descent_t: f32,
        unroll_t: f32,
        fireworks: Option<&FireworkSystem>,
        elapsed_s: f32,
    ) {
        dst.fill(0);

        let cx = CANVAS_W / 2;
        let top_y = (28.0 + descent_t * ((SCROLL_TOP_FINAL - 28) as f32)).round() as i32;
        let visible_h = ((ph as f32) * unroll_t.clamp(0.0, 1.0)).round() as i32;
        let bot_y = top_y + visible_h.max(ROLLER_R * 2 - 4);

        // 1. Fireworks glowing in the sky around the scroll
        if let Some(fw) = fireworks {
            fw.draw(dst, CANVAS_W, CANVAS_H, elapsed_s);
        }

        // 2. Blit revealed parchment from top down to bottom roller
        if visible_h > 4 {
            let px0 = cx - pw / 2;
            let copy_h = visible_h.min(ph);
            for sy in 0..copy_h {
                let dy = top_y + sy;
                if dy < 0 || dy >= CANVAS_H {
                    continue;
                }
                // Realistic cylindrical curl shadow right under top roller & above bottom roller
                let top_shade = if sy < 22 {
                    1.0 - (1.0 - sy as f32 / 22.0).powi(2) * 0.42
                } else {
                    1.0
                };
                let dist_bot = copy_h - 1 - sy;
                let bot_shade = if dist_bot < 24 {
                    1.0 - (1.0 - dist_bot as f32 / 24.0).powi(2) * 0.46
                } else {
                    1.0
                };
                let shade = top_shade * bot_shade;

                let src_row = (sy * pw * 4) as usize;
                let dst_row = (dy * CANVAS_W * 4) as usize;

                if shade > 0.995 {
                    let dst_start = dst_row + (px0 * 4) as usize;
                    let row_bytes = (pw * 4) as usize;
                    // Copy parchment over canvas (parchment is opaque inside its deckled edges)
                    for bx in (0..row_bytes).step_by(4) {
                        let a = pbuf[src_row + bx + 3];
                        if a == 255 {
                            dst[dst_start + bx..dst_start + bx + 4]
                                .copy_from_slice(&pbuf[src_row + bx..src_row + bx + 4]);
                        } else if a > 0 {
                            let sx = (bx / 4) as i32;
                            // pbuf stores premultiplied BGRA; alpha-composite over dst
                            let sa = a as f32 / 255.0;
                            let inv = 1.0 - sa;
                            let di = dst_start + bx;
                            dst[di] = (pbuf[src_row + bx] as f32 + dst[di] as f32 * inv).min(255.0) as u8;
                            dst[di + 1] =
                                (pbuf[src_row + bx + 1] as f32 + dst[di + 1] as f32 * inv).min(255.0) as u8;
                            dst[di + 2] =
                                (pbuf[src_row + bx + 2] as f32 + dst[di + 2] as f32 * inv).min(255.0) as u8;
                            dst[di + 3] = (a as f32 + dst[di + 3] as f32 * inv).min(255.0) as u8;
                            let _ = sx;
                        }
                    }
                } else {
                    let dst_start = dst_row + (px0 * 4) as usize;
                    let row_bytes = (pw * 4) as usize;
                    for bx in (0..row_bytes).step_by(4) {
                        let a = pbuf[src_row + bx + 3];
                        if a == 0 {
                            continue;
                        }
                        let sa = a as f32 / 255.0;
                        let inv = 1.0 - sa;
                        let di = dst_start + bx;
                        dst[di] = ((pbuf[src_row + bx] as f32) * shade + dst[di] as f32 * inv)
                            .min(255.0) as u8;
                        dst[di + 1] = ((pbuf[src_row + bx + 1] as f32) * shade
                            + dst[di + 1] as f32 * inv)
                            .min(255.0) as u8;
                        dst[di + 2] = ((pbuf[src_row + bx + 2] as f32) * shade
                            + dst[di + 2] as f32 * inv)
                            .min(255.0) as u8;
                        dst[di + 3] = (a as f32 + dst[di + 3] as f32 * inv).min(255.0) as u8;
                    }
                }
            }
        }

        // 3. Draw ornate top & bottom wooden rollers with golden finials
        draw_wooden_roller(dst, CANVAS_W, CANVAS_H, cx, top_y, pw, 0.0);
        draw_wooden_roller(dst, CANVAS_W, CANVAS_H, cx, bot_y, pw, unroll_t * 3.5);
    }
}

#[cfg(not(windows))]
mod win32_impl {
    use super::*;
    pub struct NativeCelebrationHost;
    impl NativeCelebrationHost {
        pub fn new() -> Self {
            Self
        }
        pub fn show(&self, _frame: CelebrationFrame) {}
        pub fn hide(&self) {}
        pub fn is_visible(&self) -> bool {
            false
        }
        pub fn shutdown(&self) {}
    }
}

pub use win32_impl::NativeCelebrationHost;
