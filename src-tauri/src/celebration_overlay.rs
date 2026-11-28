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

/// Structured telemetry snapshot rendered by the top-center Benchmark Complete reviewer toast.
#[derive(Debug, Clone)]
pub struct BenchmarkToastFrame {
    pub game_name: String,
    pub duration_s: i64,
    pub graphics_api: Option<String>,
    pub fps_avg: String,
    pub fps_low1: String,
    pub fps_low01: String,
    pub cpu_summary: String,
    pub gpu_summary: String,
    pub vram_summary: String,
    pub has_video: bool,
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
        HBITMAP, HDC, HFONT, HGDIOBJ, OUT_DEFAULT_PRECIS, TRANSPARENT,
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
    const UNROLL_MS: f32 = 1280.0; // Bottom roller unfurls parchment smoothly to center
    const HOLD_MS: f32 = 8800.0; // Grand hold with festive fireworks & floating embers
    const ROLLUP_MS: f32 = 850.0; // Graceful roll-up & fade-out (non-preview only)

    // Canvas & ancient scroll geometry
    pub(super) const CANVAS_W: i32 = 960;
    pub(super) const CANVAS_H: i32 = 620;
    const SCROLL_W: i32 = 590;
    const SCROLL_H: i32 = 382;
    const ROLLER_R: i32 = 15;
    const ROLLER_OVERHANG: i32 = 48; // wooden rod + ornate turned gold finial on each side
    const SCROLL_TOP_FINAL: i32 = 122; // unrolls cleanly to center with room below for preview pill

    enum PendingToast {
        Scroll(CelebrationFrame),
        Benchmark(BenchmarkToastFrame),
    }

    pub struct NativeCelebrationHost {
        hwnd_raw: Arc<AtomicIsize>,
        pending: Arc<Mutex<Option<PendingToast>>>,
        visible: Arc<AtomicBool>,
    }

    impl NativeCelebrationHost {
        pub fn new() -> Self {
            let hwnd_raw = Arc::new(AtomicIsize::new(0));
            let pending: Arc<Mutex<Option<PendingToast>>> = Arc::new(Mutex::new(None));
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
                *guard = Some(PendingToast::Scroll(frame));
            }
            let raw = self.hwnd_raw.load(Ordering::Acquire);
            if raw != 0 {
                let hwnd = HWND(raw as *mut std::ffi::c_void);
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_APP_SHOW, WPARAM(0), LPARAM(0));
                }
            }
        }

        pub fn show_benchmark(&self, frame: BenchmarkToastFrame) {
            if let Ok(mut guard) = self.pending.lock() {
                *guard = Some(PendingToast::Benchmark(frame));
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

    // --- Lightweight 60 FPS Fireworks, Detonation Halos & Ambient Golden Motes ---

    struct Spark {
        x: f32,
        y: f32,
        px: f32,
        py: f32,
        ppx: f32,
        ppy: f32,
        vx: f32,
        vy: f32,
        gravity: f32,
        drag: f32,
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
        is_willow: bool,
    }

    struct BurstFlash {
        x: f32,
        y: f32,
        r: u8,
        g: u8,
        b: u8,
        life: f32,
        max_life: f32,
        max_radius: f32,
    }

    struct GoldMote {
        x: f32,
        y: f32,
        vy: f32,
        phase: f32,
        sway_amp: f32,
        radius: f32,
        warmth: f32,
    }

    pub(super) struct FireworkSystem {
        rockets: Vec<Rocket>,
        sparks: Vec<Spark>,
        flashes: Vec<BurstFlash>,
        motes: Vec<GoldMote>,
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
        // Celestial Sky & Champagne
        &[(56, 189, 248), (125, 211, 252), (253, 224, 71), (255, 255, 255)],
    ];

    impl FireworkSystem {
        pub(super) fn new(seed: u64) -> Self {
            let mut sys = Self {
                rockets: Vec::with_capacity(8),
                sparks: Vec::with_capacity(560),
                flashes: Vec::with_capacity(8),
                motes: Vec::with_capacity(26),
                rng: seed ^ 0x9E37_79B9_7F4A_7C15,
                next_launch_ms: 780.0, // Launch opening twin salute as parchment unfurls
                burst_count: 0,
            };
            // Pre-seed gentle ambient golden celebration motes flanking the scroll
            for i in 0..24 {
                let left = i % 2 == 0;
                let mx = if left {
                    44.0 + sys.rand_f32() * 140.0
                } else {
                    (CANVAS_W as f32) - 44.0 - sys.rand_f32() * 140.0
                };
                let my = 60.0 + sys.rand_f32() * (CANVAS_H as f32 - 120.0);
                let vy = -(12.0 + sys.rand_f32() * 18.0);
                let phase = sys.rand_f32() * std::f32::consts::TAU;
                let sway_amp = 6.0 + sys.rand_f32() * 14.0;
                let radius = 1.1 + sys.rand_f32() * 1.3;
                let warmth = sys.rand_f32();
                sys.motes.push(GoldMote {
                    x: mx,
                    y: my,
                    vy,
                    phase,
                    sway_amp,
                    radius,
                    warmth,
                });
            }
            sys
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

        fn spawn_rocket(&mut self, left_side: bool, palette: usize, is_willow: bool) {
            // Keep bursts cleanly in open flanking sky clear of the scroll finials
            let x = if left_side {
                44.0 + self.rand_f32() * 76.0
            } else {
                (CANVAS_W as f32) - 44.0 - self.rand_f32() * 76.0
            };
            let target_y = 66.0 + self.rand_f32() * 165.0;
            let start_y = (CANVAS_H as f32) - 24.0;
            let vx = (self.rand_f32() - 0.5) * 26.0;
            let vy = -560.0 - self.rand_f32() * 140.0;
            self.rockets.push(Rocket {
                x,
                y: start_y,
                px: x,
                py: start_y,
                vx,
                vy,
                target_y,
                palette: palette % PALETTES.len(),
                is_willow,
            });
        }

        pub(super) fn spawn_burst(&mut self, cx: f32, cy: f32, palette_idx: usize, is_willow: bool) {
            let colors = PALETTES[palette_idx % PALETTES.len()];
            let (fr, fg, fb) = colors[0];
            self.flashes.push(BurstFlash {
                x: cx,
                y: cy,
                r: fr,
                g: fg,
                b: fb,
                life: 0.26,
                max_life: 0.26,
                max_radius: if is_willow { 56.0 } else { 48.0 },
            });

            if is_willow {
                // Graceful golden-tinted willow cascade with long trailing arcs
                let count = 38;
                for i in 0..count {
                    let angle = (i as f32 / count as f32) * std::f32::consts::TAU
                        + (self.rand_f32() - 0.5) * 0.12;
                    let speed = 70.0 + self.rand_f32() * 95.0;
                    let (r, g, b) = if i % 3 == 0 {
                        (254, 240, 138)
                    } else {
                        colors[(i + (self.next_u32() as usize)) % colors.len()]
                    };
                    let max_life = 1.25 + self.rand_f32() * 0.55;
                    let size = 1.5 + self.rand_f32() * 1.1;
                    let twinkle_phase = self.rand_f32() * std::f32::consts::TAU;
                    self.sparks.push(Spark {
                        x: cx,
                        y: cy,
                        px: cx,
                        py: cy,
                        ppx: cx,
                        ppy: cy,
                        vx: angle.cos() * speed,
                        vy: angle.sin() * speed - 18.0,
                        gravity: 148.0,
                        drag: 0.968,
                        r,
                        g,
                        b,
                        life: max_life,
                        max_life,
                        size,
                        twinkle_phase,
                    });
                }
            } else {
                // Classic dual-ring chrysanthemum starburst
                let count = 44;
                for i in 0..count {
                    let angle = (i as f32 / count as f32) * std::f32::consts::TAU
                        + (self.rand_f32() - 0.5) * 0.14;
                    let speed = 88.0 + self.rand_f32() * 118.0;
                    let (r, g, b) = colors[(i + (self.next_u32() as usize)) % colors.len()];
                    let max_life = 0.88 + self.rand_f32() * 0.52;
                    let size = 1.6 + self.rand_f32() * 1.3;
                    let twinkle_phase = self.rand_f32() * std::f32::consts::TAU;
                    self.sparks.push(Spark {
                        x: cx,
                        y: cy,
                        px: cx,
                        py: cy,
                        ppx: cx,
                        ppy: cy,
                        vx: angle.cos() * speed,
                        vy: angle.sin() * speed,
                        gravity: 112.0,
                        drag: 0.958,
                        r,
                        g,
                        b,
                        life: max_life,
                        max_life,
                        size,
                        twinkle_phase,
                    });
                }
            }

            // Inner champagne glitter ring
            for i in 0..16 {
                let angle = (i as f32 / 16.0) * std::f32::consts::TAU + self.rand_f32() * 0.2;
                let speed = 34.0 + self.rand_f32() * 46.0;
                let max_life = 0.65 + self.rand_f32() * 0.35;
                let twinkle_phase = self.rand_f32() * std::f32::consts::TAU;
                self.sparks.push(Spark {
                    x: cx,
                    y: cy,
                    px: cx,
                    py: cy,
                    ppx: cx,
                    ppy: cy,
                    vx: angle.cos() * speed,
                    vy: angle.sin() * speed,
                    gravity: 90.0,
                    drag: 0.955,
                    r: 255,
                    g: 248,
                    b: 196,
                    life: max_life,
                    max_life,
                    size: 1.35,
                    twinkle_phase,
                });
            }
        }

        pub(super) fn update(&mut self, dt: f32, elapsed_ms: f32, allow_launches: bool) {
            if allow_launches && elapsed_ms >= self.next_launch_ms {
                if self.burst_count == 0 {
                    // Grand opening twin salute on left & right flanks
                    self.spawn_rocket(true, 0, false);
                    self.spawn_rocket(false, 1, true);
                    self.burst_count += 2;
                    self.next_launch_ms = elapsed_ms + 920.0;
                } else {
                    let left = self.burst_count.is_multiple_of(2);
                    let pal = (self.burst_count as usize) % PALETTES.len();
                    let willow = (self.burst_count % 3) == 1;
                    self.spawn_rocket(left, pal, willow);
                    if self.burst_count.is_multiple_of(3) {
                        // Occasional festive double burst
                        self.spawn_rocket(!left, pal + 1, !willow);
                    }
                    self.burst_count += 1;
                    self.next_launch_ms = elapsed_ms + 820.0 + self.rand_f32() * 520.0;
                }
            }

            // Update rising rockets
            let mut bursts = Vec::new();
            let mut i = 0;
            while i < self.rockets.len() {
                let (rx, ry, exploded, pal, is_willow) = {
                    let r = &mut self.rockets[i];
                    r.px = r.x;
                    r.py = r.y;
                    r.x += r.vx * dt;
                    r.y += r.vy * dt;
                    r.vy += 320.0 * dt;
                    (
                        r.x,
                        r.y,
                        r.y <= r.target_y || r.vy >= -40.0,
                        r.palette,
                        r.is_willow,
                    )
                };

                // Trailing golden exhaust sparks
                if self.sparks.len() < 560 {
                    let svx = (self.rand_f32() - 0.5) * 24.0;
                    let svy = 28.0 + self.rand_f32() * 28.0;
                    self.sparks.push(Spark {
                        x: rx,
                        y: ry,
                        px: rx,
                        py: ry,
                        ppx: rx,
                        ppy: ry,
                        vx: svx,
                        vy: svy,
                        gravity: 80.0,
                        drag: 0.96,
                        r: 253,
                        g: 224,
                        b: 120,
                        life: 0.22,
                        max_life: 0.22,
                        size: 1.25,
                        twinkle_phase: 0.0,
                    });
                }

                if exploded {
                    bursts.push((rx, ry, pal, is_willow));
                    self.rockets.swap_remove(i);
                } else {
                    i += 1;
                }
            }

            for (bx, by, pal, is_willow) in bursts {
                self.spawn_burst(bx, by, pal, is_willow);
            }

            // Update detonation halos
            let mut f = 0;
            while f < self.flashes.len() {
                self.flashes[f].life -= dt;
                if self.flashes[f].life <= 0.0 {
                    self.flashes.swap_remove(f);
                } else {
                    f += 1;
                }
            }

            // Update burst sparks
            let mut j = 0;
            while j < self.sparks.len() {
                let s = &mut self.sparks[j];
                s.life -= dt;
                if s.life <= 0.0 {
                    self.sparks.swap_remove(j);
                    continue;
                }
                let drag = s.drag.powf(dt * 60.0);
                s.ppx = s.px;
                s.ppy = s.py;
                s.px = s.x;
                s.py = s.y;
                s.vx *= drag;
                s.vy = s.vy * drag + s.gravity * dt;
                s.x += s.vx * dt;
                s.y += s.vy * dt;
                j += 1;
            }

            // Gently drift ambient golden celebration motes upward
            for m in &mut self.motes {
                m.y += m.vy * dt;
                if m.y < 36.0 {
                    m.y = CANVAS_H as f32 - 36.0;
                }
            }
        }

        fn draw(&self, buf: &mut [u8], w: i32, h: i32, elapsed_s: f32, mote_alpha_scale: f32) {
            // 1. Subtle drifting ambient golden embers in the flanking margins
            if mote_alpha_scale > 0.02 {
                for m in &self.motes {
                    let pulse = 0.45 + 0.55 * (elapsed_s * 2.4 + m.phase).sin();
                    let sx = m.x + (elapsed_s * 1.15 + m.phase).cos() * m.sway_amp;
                    let a = (pulse * mote_alpha_scale * 118.0).clamp(0.0, 255.0) as u8;
                    let g = (204.0 + m.warmth * 38.0) as u8;
                    let b = (92.0 + m.warmth * 78.0) as u8;
                    draw_glow_dot(buf, w, h, sx, m.y, m.radius, 253, g, b, a);
                }
            }

            // 2. Soft luminous detonation flash halos
            for fl in &self.flashes {
                let t = (fl.life / fl.max_life).clamp(0.0, 1.0);
                let cur_r = fl.max_radius * (0.28 + 0.72 * (1.0 - t));
                let a = (t * t * 96.0).clamp(0.0, 255.0) as u8;
                draw_flash_halo(buf, w, h, fl.x, fl.y, cur_r, fl.r, fl.g, fl.b, a);
            }

            // 3. Rising rockets
            for r in &self.rockets {
                draw_glow_line(buf, w, h, r.px, r.py, r.x, r.y, 255, 240, 170, 225);
                draw_glow_dot(buf, w, h, r.x, r.y, 2.8, 255, 250, 210, 255);
            }

            // 4. Multi-segment glowing spark trails + twinkling heads
            for s in &self.sparks {
                let ratio = (s.life / s.max_life).clamp(0.0, 1.0);
                let twinkle = if ratio < 0.48 {
                    0.62 + 0.38 * (elapsed_s * 28.0 + s.twinkle_phase).sin()
                } else {
                    1.0
                };
                let alpha = (ratio.powf(0.72) * twinkle * 255.0).clamp(0.0, 255.0) as u8;
                let trail_outer = ((alpha as f32) * 0.30) as u8;
                let trail_inner = ((alpha as f32) * 0.62) as u8;
                draw_glow_line(buf, w, h, s.ppx, s.ppy, s.px, s.py, s.r, s.g, s.b, trail_outer);
                draw_glow_line(buf, w, h, s.px, s.py, s.x, s.y, s.r, s.g, s.b, trail_inner);
                draw_glow_dot(
                    buf,
                    w,
                    h,
                    s.x,
                    s.y,
                    s.size * (0.55 + 0.45 * ratio),
                    s.r,
                    s.g,
                    s.b,
                    alpha,
                );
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
        pending: Arc<Mutex<Option<PendingToast>>>,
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
            let mut active_bench: Option<(i32, i32, Vec<u8>)> = None;
            let mut parchment: Option<(i32, i32, Vec<u8>)> = None;
            let mut preview_badge: Option<(i32, i32, Vec<u8>)> = None;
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
                        let toast_opt = pending.lock().ok().and_then(|mut g| g.take());
                        match toast_opt {
                            Some(PendingToast::Scroll(frame)) => {
                                active_bench = None;
                                let screen_w = GetSystemMetrics(SM_CXSCREEN).max(800);
                                let screen_h = GetSystemMetrics(SM_CYSCREEN).max(600);
                                let pos_x = (screen_w - CANVAS_W) / 2;
                                let pos_y = ((screen_h - CANVAS_H) / 6).clamp(14, 80);
                                win_pos = (pos_x, pos_y);

                                parchment = Some(prerender_parchment(&frame));
                                preview_badge = if frame.is_preview {
                                    Some(prerender_preview_badge())
                                } else {
                                    None
                                };
                                surface = LayeredSurface::new(CANVAS_W, CANVAS_H);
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
                                        preview_badge.as_ref().map(|(w, h, b)| (*w, *h, b.as_slice())),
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
                            Some(PendingToast::Benchmark(bench)) => {
                                active_frame = None;
                                parchment = None;
                                preview_badge = None;
                                fireworks = None;
                                let (bw, bh, bbuf) = prerender_benchmark_toast(&bench);
                                let screen_w = GetSystemMetrics(SM_CXSCREEN).max(800);
                                win_pos = ((screen_w - bw) / 2, 24);
                                surface = LayeredSurface::new(bw, bh);
                                if let Some(ref mut surf) = surface {
                                    surf.as_slice_mut().copy_from_slice(&bbuf);
                                    surf.present(hwnd, win_pos.0, 8, 0);
                                }
                                active_bench = Some((bw, bh, bbuf));
                                let now = Instant::now();
                                started_at = Some(now);
                                last_tick = Some(now);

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
                            None => {}
                        }
                    }
                    WM_TIMER => {
                        if msg.wParam.0 == TIMER_ANIM {
                            // Mode A: Benchmark Complete Reviewer Toast
                            if let (Some(_), Some(start), Some(ref surf)) =
                                (&active_bench, started_at, &surface)
                            {
                                let elapsed_ms = start.elapsed().as_secs_f32() * 1000.0;
                                const B_IN: f32 = 300.0;
                                const B_HOLD: f32 = 8500.0;
                                const B_OUT: f32 = 450.0;
                                if elapsed_ms >= B_IN + B_HOLD + B_OUT {
                                    let _ = KillTimer(Some(hwnd), TIMER_ANIM);
                                    timer_active = false;
                                    active_bench = None;
                                    surface = None;
                                    started_at = None;
                                    let _ = ShowWindow(hwnd, SW_HIDE);
                                    visible.store(false, Ordering::Release);
                                } else if elapsed_ms < B_IN {
                                    let t = (elapsed_ms / B_IN).clamp(0.0, 1.0);
                                    let ease = 1.0 - (1.0 - t).powi(3);
                                    let y = (8.0 + ease * 16.0).round() as i32;
                                    surf.present(hwnd, win_pos.0, y, (ease * 255.0).round() as u8);
                                } else if elapsed_ms < B_IN + B_HOLD {
                                    surf.present(hwnd, win_pos.0, win_pos.1, 255);
                                } else {
                                    let t = ((elapsed_ms - B_IN - B_HOLD) / B_OUT).clamp(0.0, 1.0);
                                    let y = (win_pos.1 as f32 - t * 14.0).round() as i32;
                                    surf.present(
                                        hwnd,
                                        win_pos.0,
                                        y,
                                        ((1.0 - t) * 255.0).round() as u8,
                                    );
                                }
                                continue;
                            }

                            // Mode B: Ancient Scroll Celebration + Fireworks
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
                                preview_badge = None;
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
                                    let unroll = ease_out_scroll(t);
                                    (1.0, unroll, 255, t > 0.35)
                                } else if frame.is_preview
                                    || elapsed_ms < DESCENT_MS + UNROLL_MS + HOLD_MS
                                {
                                    let allow = frame.is_preview
                                        || elapsed_ms < DESCENT_MS + UNROLL_MS + HOLD_MS - 1400.0;
                                    (1.0, 1.0, 255, allow)
                                } else {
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
                                preview_badge.as_ref().map(|(w, h, b)| (*w, *h, b.as_slice())),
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
                        active_bench = None;
                        parchment = None;
                        preview_badge = None;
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

    unsafe fn make_font(face: &str, px: i32, weight: i32, italic: bool) -> HFONT {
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

    /// Truncates `text` with an ellipsis (`…`) so its rendered width never exceeds `max_w`.
    unsafe fn truncate_to_width(dc: HDC, text: &str, max_w: i32) -> String {
        if measure_w(dc, text) <= max_w {
            return text.to_string();
        }
        let chars: Vec<char> = text.chars().collect();
        let mut lo = 0usize;
        let mut hi = chars.len();
        while lo < hi {
            let mid = (lo + hi).div_ceil(2);
            let candidate: String = chars[..mid].iter().collect::<String>() + "\u{2026}";
            if measure_w(dc, &candidate) <= max_w {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        if lo == 0 {
            "\u{2026}".to_string()
        } else {
            let trimmed: String = chars[..lo].iter().collect();
            format!("{}\u{2026}", trimmed.trim_end())
        }
    }

    /// Steps font size down from `max_px` to `min_px` until `text` fits inside `max_w`.
    /// Falls back to clean ellipsis truncation at `min_px` for extraordinarily long titles.
    /// Caller owns and must delete the returned `HFONT`.
    #[allow(clippy::too_many_arguments)]
    unsafe fn fit_font(
        dc: HDC,
        face: &str,
        max_px: i32,
        min_px: i32,
        weight: i32,
        italic: bool,
        text: &str,
        max_w: i32,
    ) -> (HFONT, i32, String, i32) {
        let mut px = max_px;
        loop {
            let f = make_font(face, px, weight, italic);
            let prev = SelectObject(dc, f.into());
            let w = measure_w(dc, text);
            if w <= max_w || px <= min_px {
                let final_text = if w > max_w {
                    truncate_to_width(dc, text, max_w)
                } else {
                    text.to_string()
                };
                let final_w = measure_w(dc, &final_text);
                SelectObject(dc, prev);
                return (f, px, final_text, final_w);
            }
            SelectObject(dc, prev);
            let _ = DeleteObject(f.into());
            px = (px - 2).max(min_px);
        }
    }

    #[inline]
    #[allow(clippy::too_many_arguments)]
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
    #[allow(clippy::too_many_arguments)]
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

    #[allow(clippy::too_many_arguments)]
    fn draw_flash_halo(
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
        if alpha == 0 || radius < 1.0 {
            return;
        }
        let ir = radius.ceil() as i32;
        let icx = cx.round() as i32;
        let icy = cy.round() as i32;
        let inv_r = 1.0 / radius;
        for dy in -ir..=ir {
            let py = icy + dy;
            if py < 0 || py >= h {
                continue;
            }
            for dx in -ir..=ir {
                let px = icx + dx;
                if px < 0 || px >= w {
                    continue;
                }
                let norm = ((dx * dx + dy * dy) as f32).sqrt() * inv_r;
                if norm >= 1.0 {
                    continue;
                }
                let falloff = (1.0 - norm).powi(3);
                let a = (alpha as f32 * falloff) as u8;
                if a > 0 {
                    add_glow_pixel(buf, w, h, px, py, r, g, b, a);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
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

    #[allow(clippy::too_many_arguments)]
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

    #[allow(clippy::too_many_arguments)]
    fn fill_rounded_box(
        buf: &mut [u8],
        buf_w: i32,
        buf_h: i32,
        x0: i32,
        y0: i32,
        rw: i32,
        rh: i32,
        rad: f32,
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
                let d = rounded_rect_sdf(px, py, fx0, fy0, fw, fh, rad);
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
                if border_rgba.3 > 0 && d > -1.2 {
                    let inner = (d + 1.2).clamp(0.0, 1.0);
                    blend_pixel(
                        buf,
                        buf_w,
                        buf_h,
                        x,
                        y,
                        border_rgba.0,
                        border_rgba.1,
                        border_rgba.2,
                        (border_rgba.3 as f32 * cov * inner).round() as u8,
                    );
                }
            }
        }
    }

    /// Draws a horizontal ornate wooden roller with anti-aliased 3D cylindrical shading
    /// and turned golden finials.
    fn draw_wooden_roller(
        buf: &mut [u8],
        cw: i32,
        ch: i32,
        center_x: i32,
        center_y: i32,
        scroll_w: i32,
        spin_phase: f32,
    ) {
        let half_rod = scroll_w / 2 + 13;
        let finial_end = scroll_w / 2 + ROLLER_OVERHANG;
        let rr = ROLLER_R as f32;

        // Soft ambient drop shadow beneath roller
        for dy in (ROLLER_R - 2)..=(ROLLER_R + 9) {
            let t = (dy - (ROLLER_R - 2)) as f32 / 11.0;
            let a = ((1.0 - t).powi(2) * 116.0) as u8;
            for dx in -(half_rod + 8)..=(half_rod + 8) {
                blend_pixel(buf, cw, ch, center_x + dx, center_y + dy, 0, 0, 0, a);
            }
        }

        // Main dark walnut wooden cylinder with smooth top/bottom anti-aliasing
        for dy in -(ROLLER_R + 1)..=(ROLLER_R + 1) {
            let ny = (dy as f32) / rr;
            if ny.abs() > 1.08 {
                continue;
            }
            let edge_cov = ((1.08 - ny.abs()) / 0.14).clamp(0.0, 1.0);
            let light = (1.0 - (ny + 0.34).powi(2)).clamp(0.0, 1.0);
            let spec = (1.0 - (ny + 0.44).abs() * 3.4).clamp(0.0, 1.0).powi(2);
            let grain_shift = ((dy as f32 * 0.48 + spin_phase * 6.0).sin() * 0.5 + 0.5) * 11.0;

            let r = (36.0 + light * 78.0 + spec * 56.0 + grain_shift).clamp(0.0, 255.0) as u8;
            let g = (19.0 + light * 45.0 + spec * 36.0 + grain_shift * 0.6).clamp(0.0, 255.0) as u8;
            let b = (9.0 + light * 21.0 + spec * 18.0).clamp(0.0, 255.0) as u8;
            let a_out = (255.0 * edge_cov).round() as u8;

            for dx in -half_rod..=half_rod {
                let adx = dx.abs();
                // Carved antique-brass ferrule bands near both ends of the walnut cylinder
                if (adx >= half_rod - 15 && adx <= half_rod - 8)
                    || (adx >= scroll_w / 2 - 4 && adx <= scroll_w / 2 + 1)
                {
                    let gr = (146.0 + light * 98.0 + spec * 46.0).min(255.0) as u8;
                    let gg = (98.0 + light * 90.0 + spec * 48.0).min(255.0) as u8;
                    let gb = (22.0 + light * 38.0 + spec * 42.0).min(255.0) as u8;
                    blend_pixel(buf, cw, ch, center_x + dx, center_y + dy, gr, gg, gb, a_out);
                } else {
                    blend_pixel(buf, cw, ch, center_x + dx, center_y + dy, r, g, b, a_out);
                }
            }
        }

        // Turned golden end-cap finials on left & right ends
        for side in [-1, 1] {
            for step in 0..=(finial_end - half_rod) {
                let t = step as f32 / (finial_end - half_rod) as f32;
                let radius_f = if t < 0.22 {
                    rr * 1.12
                } else if t < 0.42 {
                    rr * 0.56
                } else if t < 0.78 {
                    let u = (t - 0.42) / 0.36;
                    rr * (0.56 + 0.46 * (u * std::f32::consts::PI).sin())
                } else {
                    let u = (t - 0.78) / 0.22;
                    rr * 0.56 * (1.0 - u)
                };
                let ir = radius_f.ceil() as i32 + 1;
                let x = center_x + side * (half_rod + step);
                for dy in -ir..=ir {
                    let ny = if radius_f > 0.5 {
                        (dy as f32) / radius_f
                    } else {
                        2.0
                    };
                    if ny.abs() > 1.08 {
                        continue;
                    }
                    let cov = ((1.08 - ny.abs()) / 0.22).clamp(0.0, 1.0);
                    let light = (1.0 - (ny + 0.35).powi(2)).clamp(0.0, 1.0);
                    let spec = (1.0 - (ny + 0.45).abs() * 3.0).clamp(0.0, 1.0).powi(2);
                    let r = (138.0 + light * 105.0 + spec * 50.0).min(255.0) as u8;
                    let g = (88.0 + light * 98.0 + spec * 52.0).min(255.0) as u8;
                    let b = (18.0 + light * 42.0 + spec * 60.0).min(255.0) as u8;
                    blend_pixel(buf, cw, ch, x, center_y + dy, r, g, b, (255.0 * cov) as u8);
                }
            }
        }
    }

    /// Draws an ornate 3D sculpted royal crimson wax seal with shaded twin silk ribbons,
    /// cast parchment shadow, raised embossed wax rim, recessed dish, and 8-point golden compass star.
    fn draw_wax_seal(buf: &mut [u8], w: i32, h: i32, cx: i32, cy: i32, radius: f32) {
        // 1. Twin shaded crimson silk ribbon tails with subtle gold pinstripes & V-notch tips
        for dy in 4i32..=36 {
            let spread = (dy as f32 * 0.34).round() as i32;
            for side in [-1i32, 1] {
                let rx_center = cx + side * (6 + spread);
                // Soft ribbon shadow onto parchment
                for dx in -5i32..=5 {
                    if dy > 29 && dx.abs() < (dy - 29) {
                        continue;
                    }
                    blend_pixel(buf, w, h, rx_center + dx + 1, cy + dy + 2, 42, 20, 8, 52);
                }
                for dx in -5i32..=5 {
                    if dy > 29 && dx.abs() < (dy - 29) {
                        continue; // V-notch swallowtail cut
                    }
                    let edge_shade = 1.0 - (dx.abs() as f32 / 6.0) * 0.34;
                    let fold = if dx == 0 { 1.12 } else { 1.0 };
                    let is_gold_stripe = dx.abs() == 3 && dy < 32;
                    if is_gold_stripe {
                        blend_pixel(buf, w, h, rx_center + dx, cy + dy, 217, 158, 42, 225);
                    } else {
                        let r = (162.0 * edge_shade * fold).clamp(0.0, 230.0) as u8;
                        let g = (24.0 * edge_shade).clamp(0.0, 70.0) as u8;
                        let b = (28.0 * edge_shade).clamp(0.0, 70.0) as u8;
                        blend_pixel(buf, w, h, rx_center + dx, cy + dy, r, g, b, 242);
                    }
                }
            }
        }

        // 2. Soft cast shadow behind wax disc
        let ir = (radius + 5.0) as i32;
        for dy in -ir..=ir {
            for dx in -ir..=ir {
                let sd = (((dx - 2).pow(2) + (dy - 3).pow(2)) as f32).sqrt();
                if sd < radius + 3.5 {
                    let t = (1.0 - (sd / (radius + 3.5))).clamp(0.0, 1.0);
                    blend_pixel(buf, w, h, cx + dx, cy + dy, 35, 16, 6, (t * t * 115.0) as u8);
                }
            }
        }

        // 3. Organic scalloped wax flange + raised convex rim + recessed stamp dish
        for dy in -ir..=ir {
            for dx in -ir..=ir {
                let fdx = dx as f32;
                let fdy = dy as f32;
                let d = (fdx * fdx + fdy * fdy).sqrt();
                let angle = fdy.atan2(fdx);
                let edge = radius + (angle * 10.0).sin() * 1.15 + (angle * 4.0 + 0.6).cos() * 0.45;
                if d > edge + 0.9 {
                    continue;
                }
                let cov = (edge + 0.9 - d).clamp(0.0, 1.0);

                // Top-left directional lighting + subtle specular wax sheen
                let light_dot = (-fdx * 0.55 - fdy * 0.65) / radius;
                let base_light = (0.82 + light_dot * 0.34).clamp(0.42, 1.18);
                let is_rim = d > radius - 4.4 && d < radius - 0.6;
                let is_dish = d <= radius - 5.2;
                let is_gold_ring = (d - (radius - 4.8)).abs() < 1.15;

                if is_gold_ring {
                    let gr = (232.0 * base_light).min(255.0) as u8;
                    let gg = (178.0 * base_light).min(238.0) as u8;
                    let gb = (42.0 * base_light).min(130.0) as u8;
                    blend_pixel(buf, w, h, cx + dx, cy + dy, gr, gg, gb, (242.0 * cov) as u8);
                } else {
                    let depth_mul = if is_rim {
                        1.10
                    } else if is_dish {
                        0.86
                    } else {
                        0.96
                    };
                    // Soft top-left wax gloss highlight on the raised rim
                    let spec = if is_rim {
                        let sd = ((fdx + radius * 0.38).powi(2) + (fdy + radius * 0.38).powi(2)).sqrt();
                        (1.0 - sd / (radius * 0.65)).clamp(0.0, 1.0).powi(2) * 58.0
                    } else {
                        0.0
                    };
                    let r = (168.0 * base_light * depth_mul + spec).clamp(0.0, 248.0) as u8;
                    let g = (24.0 * base_light * depth_mul + spec * 0.55).clamp(0.0, 145.0) as u8;
                    let b = (28.0 * base_light * depth_mul + spec * 0.55).clamp(0.0, 145.0) as u8;
                    blend_pixel(buf, w, h, cx + dx, cy + dy, r, g, b, (252.0 * cov) as u8);
                }
            }
        }

        // 4. Embossed 8-point golden royal compass star emblem inside the dish
        for d in -9i32..=9 {
            let t = 1.0 - (d.abs() as f32 / 10.0);
            let a = (255.0 * t) as u8;
            blend_pixel(buf, w, h, cx + d, cy, 254, 240, 138, a);
            blend_pixel(buf, w, h, cx, cy + d, 254, 240, 138, a);
            if d.abs() <= 4 {
                let side_a = (145.0 * t) as u8;
                blend_pixel(buf, w, h, cx + d, cy - 1, 251, 191, 36, side_a);
                blend_pixel(buf, w, h, cx + d, cy + 1, 251, 191, 36, side_a);
                blend_pixel(buf, w, h, cx - 1, cy + d, 251, 191, 36, side_a);
                blend_pixel(buf, w, h, cx + 1, cy + d, 251, 191, 36, side_a);
            }
        }
        for d in -5i32..=5 {
            let a = (225.0 * (1.0 - d.abs() as f32 / 6.0)) as u8;
            blend_pixel(buf, w, h, cx + d, cy + d, 251, 191, 36, a);
            blend_pixel(buf, w, h, cx + d, cy - d, 251, 191, 36, a);
        }
        // Center jewel dot
        blend_pixel(buf, w, h, cx, cy, 255, 252, 232, 255);
    }

    fn draw_ornate_divider(buf: &mut [u8], w: i32, h: i32, cx: i32, cy: i32, half_len: i32) {
        // Tapered bronze + gold filigree rule
        for dx in -half_len..=half_len {
            let dist = dx.abs() as f32 / half_len as f32;
            let a = ((1.0 - dist.powi(2)) * 210.0) as u8;
            blend_pixel(buf, w, h, cx + dx, cy, 148, 86, 22, a);
            blend_pixel(buf, w, h, cx + dx, cy + 1, 217, 158, 42, a / 2);
        }
        // Flanking micro-diamonds
        for &offset in &[-15i32, 15] {
            for dy in -2i32..=2 {
                let span = 2 - dy.abs();
                for dx in -span..=span {
                    blend_pixel(buf, w, h, cx + offset + dx, cy + dy, 180, 118, 36, 210);
                }
            }
        }
        // Center royal gold medallion diamond
        for dy in -5i32..=5 {
            let span = 5 - dy.abs();
            for dx in -span..=span {
                let inner = dx.abs() + dy.abs() <= 2;
                let (r, g, b) = if inner { (253, 224, 71) } else { (146, 64, 14) };
                blend_pixel(buf, w, h, cx + dx, cy + dy, r, g, b, 245);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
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
    ) -> i32 {
        let wide: Vec<u16> = OsStr::new(text).encode_wide().collect();
        if wide.is_empty() {
            return 0;
        }
        let mut sz = SIZE::default();
        let _ = GetTextExtentPoint32W(dc_scratch, &wide, &mut sz);
        let tw = (sz.cx + 6).min(w - x).max(0);
        let th = (sz.cy + 4).min(h - y).max(0);
        if tw <= 0 || th <= 0 {
            return sz.cx;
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
        sz.cx
    }

    /// Pre-renders the entire illuminated antique parchment manuscript (texture, corner filigree,
    /// auto-fitted calligraphy typography, 3-column antique ledger, and sculpted royal wax seal).
    pub(super) unsafe fn prerender_parchment(frame: &CelebrationFrame) -> (i32, i32, Vec<u8>) {
        let w = SCROLL_W;
        let h = SCROLL_H;
        let mut buf = vec![0u8; (w * h * 4) as usize];

        // 1. Aged vellum parchment paper with laid horizontal fibers & deckled antique edges
        for y in 0..h {
            let fy = y as f32 / h as f32;
            let left_edge = 3.5
                + (y as f32 * 0.052).sin() * 1.9
                + (y as f32 * 0.18).cos() * 0.85;
            let right_edge = (w as f32 - 3.5)
                - (y as f32 * 0.046).cos() * 1.9
                - (y as f32 * 0.17).sin() * 0.85;
            let laid_fiber = if y % 3 == 0 { -2.2 } else { 0.8 };

            for x in 0..w {
                let fx = x as f32;
                if fx < left_edge - 0.8 || fx > right_edge + 0.8 {
                    continue;
                }
                let cov = (fx - (left_edge - 0.8))
                    .min((right_edge + 0.8) - fx)
                    .clamp(0.0, 1.0);

                let nx = (fx / w as f32 - 0.5) * 2.0;
                let ny = (fy - 0.5) * 2.0;
                let vig = (nx * nx * 0.68 + ny * ny * 0.34).clamp(0.0, 1.0);
                let grain = (fast_noise(x / 2, y / 2) - 0.5) * 12.0
                    + (fast_noise(x, y / 4) - 0.5) * 5.0
                    + laid_fiber;
                let edge_burn = if fx < left_edge + 18.0 {
                    1.0 - ((fx - left_edge) / 18.0).clamp(0.0, 1.0)
                } else if fx > right_edge - 18.0 {
                    1.0 - ((right_edge - fx) / 18.0).clamp(0.0, 1.0)
                } else {
                    0.0
                };

                let r = (248.0 - vig * 32.0 - edge_burn * 36.0 + grain).clamp(0.0, 255.0) as u8;
                let g = (235.0 - vig * 44.0 - edge_burn * 48.0 + grain * 0.85).clamp(0.0, 255.0) as u8;
                let b = (198.0 - vig * 62.0 - edge_burn * 54.0 + grain * 0.6).clamp(0.0, 255.0) as u8;
                blend_pixel(&mut buf, w, h, x, y, r, g, b, (250.0 * cov) as u8);
            }
        }

        // 2. Ornate double-line illuminated manuscript border + sculpted corner L-filigree
        let pad_o = 18;
        let pad_i = 25;
        for x in pad_o..(w - pad_o) {
            blend_pixel(&mut buf, w, h, x, pad_o, 140, 62, 16, 195);
            blend_pixel(&mut buf, w, h, x, pad_o + 1, 190, 128, 40, 138);
            blend_pixel(&mut buf, w, h, x, h - 1 - pad_o, 140, 62, 16, 195);
            blend_pixel(&mut buf, w, h, x, h - 2 - pad_o, 190, 128, 40, 138);
        }
        for y in pad_o..(h - pad_o) {
            blend_pixel(&mut buf, w, h, pad_o, y, 140, 62, 16, 195);
            blend_pixel(&mut buf, w, h, pad_o + 1, y, 190, 128, 40, 138);
            blend_pixel(&mut buf, w, h, w - 1 - pad_o, y, 140, 62, 16, 195);
            blend_pixel(&mut buf, w, h, w - 2 - pad_o, y, 190, 128, 40, 138);
        }
        for x in pad_i..(w - pad_i) {
            blend_pixel(&mut buf, w, h, x, pad_i, 180, 120, 42, 125);
            blend_pixel(&mut buf, w, h, x, h - 1 - pad_i, 180, 120, 42, 125);
        }
        for y in pad_i..(h - pad_i) {
            blend_pixel(&mut buf, w, h, pad_i, y, 180, 120, 42, 125);
            blend_pixel(&mut buf, w, h, w - 1 - pad_i, y, 180, 120, 42, 125);
        }
        // Sculpted corner brackets & layered gold-bronze corner medallions
        let corners = [
            (pad_i, pad_i, 1, 1),
            (w - 1 - pad_i, pad_i, -1, 1),
            (pad_i, h - 1 - pad_i, 1, -1),
            (w - 1 - pad_i, h - 1 - pad_i, -1, -1),
        ];
        for &(cx, cy, sx, sy) in &corners {
            // Subtle inner L-flourish arms
            for step in 0..18 {
                let a = (195.0 * (1.0 - step as f32 / 20.0)) as u8;
                blend_pixel(&mut buf, w, h, cx + sx * step, cy + sy * 4, 154, 82, 20, a);
                blend_pixel(&mut buf, w, h, cx + sx * 4, cy + sy * step, 154, 82, 20, a);
            }
            // Layered corner diamond medallion
            for dy in -5i32..=5 {
                let s = 5 - dy.abs();
                for dx in -s..=s {
                    let is_inner = dx.abs() + dy.abs() <= 2;
                    let (r, g, b) = if is_inner { (245, 198, 66) } else { (148, 68, 16) };
                    blend_pixel(&mut buf, w, h, cx + dx, cy + dy, r, g, b, 238);
                }
            }
        }

        // 3. Three-column antique chronicle ledger band (PLAYTIME | SESSIONS | JOURNEY)
        let ledger_w = 486;
        let ledger_h = 66;
        let ledger_x = (w - ledger_w) / 2;
        let ledger_y = 154;
        for dy in 0..ledger_h {
            for dx in 0..ledger_w {
                let edge_x = (dx.min(ledger_w - 1 - dx) as f32 / 18.0).clamp(0.0, 1.0);
                if dy == 0 || dy == ledger_h - 1 {
                    blend_pixel(
                        &mut buf,
                        w,
                        h,
                        ledger_x + dx,
                        ledger_y + dy,
                        154,
                        88,
                        18,
                        (185.0 * edge_x) as u8,
                    );
                } else if dy == 2 || dy == ledger_h - 3 {
                    blend_pixel(
                        &mut buf,
                        w,
                        h,
                        ledger_x + dx,
                        ledger_y + dy,
                        202,
                        142,
                        44,
                        (95.0 * edge_x) as u8,
                    );
                } else {
                    blend_pixel(
                        &mut buf,
                        w,
                        h,
                        ledger_x + dx,
                        ledger_y + dy,
                        120,
                        56,
                        14,
                        (30.0 * edge_x) as u8,
                    );
                }
            }
        }
        // Subtle vertical golden column hairlines splitting the 3 ledger columns
        let col_w = ledger_w / 3;
        for col in 1..3 {
            let vx = ledger_x + col * col_w;
            for dy in 11..(ledger_h - 11) {
                let edge_y = ((dy - 11).min(ledger_h - 12 - dy) as f32 / 8.0).clamp(0.0, 1.0);
                blend_pixel(
                    &mut buf,
                    w,
                    h,
                    vx,
                    ledger_y + dy,
                    161,
                    98,
                    24,
                    (135.0 * edge_y) as u8,
                );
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

        let font_eyebrow = make_font("Georgia", 13, FW_BOLD.0 as i32, false);
        let font_col_lbl = make_font("Segoe UI", 11, FW_BOLD.0 as i32, false);
        let font_col_val = make_font("Georgia", 21, FW_BOLD.0 as i32, false);
        let font_caption = make_font("Georgia", 12, FW_NORMAL.0 as i32, true);

        let old_f = SelectObject(dc_scratch, font_eyebrow.into());
        let sb = scratch_ptr as *mut u8;

        // Pure authentic eyebrow (preview status lives cleanly on floating pill below bottom roller)
        let eyebrow = "\u{2726}   YOUR JOURNEY ENDED!   \u{2726}";
        let w_eye = measure_w(dc_scratch, eyebrow);
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            eyebrow,
            (w - w_eye) / 2,
            39,
            148,
            42,
            16,
        );

        // Upper ornate filigree divider
        draw_ornate_divider(&mut buf, w, h, w / 2, 66, 190);

        // Auto-fitted Game Title (zero clipping on arbitrarily long titles!)
        let (font_title, title_px, fitted_title, w_title) = fit_font(
            dc_scratch,
            "Georgia",
            34,
            18,
            FW_BOLD.0 as i32,
            false,
            &frame.game_name,
            w - 96,
        );
        SelectObject(dc_scratch, font_title.into());
        let title_y = 84 + (34 - title_px) / 2;
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &fitted_title,
            (w - w_title) / 2,
            title_y + 1,
            255,
            248,
            224,
        );
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &fitted_title,
            (w - w_title) / 2,
            title_y,
            28,
            16,
            7,
        );

        // Lower ornate divider
        draw_ornate_divider(&mut buf, w, h, w / 2, 138, 142);

        // 3-Column Antique Chronicle Ledger values
        let day_word = if frame.journey_days == 1 { "Day" } else { "Days" };
        let ledger_items = [
            ("PLAYTIME", frame.total_playtime_label.clone()),
            ("SESSIONS", frame.sessions_count.to_string()),
            ("JOURNEY", format!("{} {}", frame.journey_days, day_word)),
        ];
        for (idx, (lbl, val)) in ledger_items.iter().enumerate() {
            let col_cx = ledger_x + (idx as i32) * col_w + col_w / 2;
            SelectObject(dc_scratch, font_col_lbl.into());
            let lw = measure_w(dc_scratch, lbl);
            draw_aa_text(
                &mut buf,
                w,
                h,
                dc_scratch,
                sb,
                lbl,
                col_cx - lw / 2,
                ledger_y + 10,
                138,
                78,
                28,
            );

            SelectObject(dc_scratch, font_col_val.into());
            let vw = measure_w(dc_scratch, val);
            draw_aa_text(
                &mut buf,
                w,
                h,
                dc_scratch,
                sb,
                val,
                col_cx - vw / 2,
                ledger_y + 28,
                116,
                36,
                14,
            );
        }

        // Auto-fitted Journey Timeline dates
        let dates_raw = format!(
            "Started  {}   \u{2014}   Completed  {}",
            frame.started_label, frame.finished_label
        );
        let (font_dates, _dates_px, fitted_dates, w_dates) = fit_font(
            dc_scratch,
            "Georgia",
            14,
            11,
            FW_SEMIBOLD.0 as i32,
            true,
            &dates_raw,
            w - 96,
        );
        SelectObject(dc_scratch, font_dates.into());
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &fitted_dates,
            (w - w_dates) / 2,
            236,
            68,
            40,
            18,
        );

        // Subtle colophon line above wax seal
        SelectObject(dc_scratch, font_caption.into());
        let sub = "Recorded by In Game Tracker";
        let w_sub = measure_w(dc_scratch, sub);
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            sub,
            (w - w_sub) / 2,
            262,
            132,
            90,
            50,
        );

        // 3D Sculpted Royal Crimson & Gold Wax Seal
        draw_wax_seal(&mut buf, w, h, w / 2, 318, 21.0);

        SelectObject(dc_scratch, old_bmp);
        SelectObject(dc_scratch, old_f);
        let _ = DeleteObject(hbmp_scratch.into());
        let _ = DeleteObject(font_eyebrow.into());
        let _ = DeleteObject(font_title.into());
        let _ = DeleteObject(font_col_lbl.into());
        let _ = DeleteObject(font_col_val.into());
        let _ = DeleteObject(font_dates.into());
        let _ = DeleteObject(font_caption.into());
        let _ = DeleteDC(dc_scratch);

        (w, h, buf)
    }

    /// Pre-renders a subtle Carbon Graphite floating preview pill displayed cleanly below the
    /// bottom scroll roller in Preview mode (keeping the parchment itself 100% authentic).
    pub(super) unsafe fn prerender_preview_badge() -> (i32, i32, Vec<u8>) {
        let dc_scratch = CreateCompatibleDC(None);
        let font_tag = make_font("Segoe UI", 11, FW_BOLD.0 as i32, false);
        let font_hint = make_font("Segoe UI", 12, FW_SEMIBOLD.0 as i32, false);
        let old_f = SelectObject(dc_scratch, font_tag.into());
        let tag_txt = "PREVIEW";
        let hint_txt = "Click \"Hide Celebrate\" or press Ctrl+Shift+C to close";
        let w_tag = measure_w(dc_scratch, tag_txt);
        SelectObject(dc_scratch, font_hint.into());
        let w_hint = measure_w(dc_scratch, hint_txt);

        let w = (w_tag + w_hint + 46).clamp(320, 560);
        let h = 32;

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

        let mut buf = vec![0u8; (w * h * 4) as usize];
        fill_rounded_box(
            &mut buf,
            w,
            h,
            0,
            0,
            w,
            h,
            16.0,
            (13, 17, 24, 224),
            (245, 158, 11, 108),
        );

        let sb = scratch_ptr as *mut u8;
        let pill_x = 8;
        let pill_w = w_tag + 14;
        fill_rounded_box(
            &mut buf,
            w,
            h,
            pill_x,
            6,
            pill_w,
            20,
            10.0,
            (245, 158, 11, 44),
            (251, 191, 36, 95),
        );

        SelectObject(dc_scratch, font_tag.into());
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            tag_txt,
            pill_x + 7,
            8,
            251,
            191,
            36,
        );
        SelectObject(dc_scratch, font_hint.into());
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            hint_txt,
            pill_x + pill_w + 10,
            7,
            226,
            232,
            240,
        );

        SelectObject(dc_scratch, old_bmp);
        SelectObject(dc_scratch, old_f);
        let _ = DeleteObject(hbmp_scratch.into());
        let _ = DeleteObject(font_tag.into());
        let _ = DeleteObject(font_hint.into());
        let _ = DeleteDC(dc_scratch);

        (w, h, buf)
    }

    /// Composes one 60 Hz animation frame:
    /// 1) Fireworks, detonation halos & ambient golden motes flanking the scroll
    /// 2) Soft cast ambient drop-shadow behind the unrolling scroll (high contrast over white credits)
    /// 3) Exposed slice of the pre-rendered illuminated parchment with top/bottom roller curl shadows
    /// 4) Carved walnut + gold finial Top Roller and descending Bottom Roller
    /// 5) Optional sleek floating Preview badge below the bottom roller
    #[allow(clippy::too_many_arguments)]
    pub(super) fn compose_frame(
        dst: &mut [u8],
        pw: i32,
        ph: i32,
        pbuf: &[u8],
        preview_badge: Option<(i32, i32, &[u8])>,
        descent_t: f32,
        unroll_t: f32,
        fireworks: Option<&FireworkSystem>,
        elapsed_s: f32,
    ) {
        dst.fill(0);

        let cx = CANVAS_W / 2;
        let top_y = (24.0 + descent_t * ((SCROLL_TOP_FINAL - 24) as f32)).round() as i32;
        let visible_h = ((ph as f32) * unroll_t.clamp(0.0, 1.0)).round() as i32;
        let bot_y = top_y + visible_h.max(ROLLER_R * 2 - 4);

        // 1. Fireworks + ambient golden motes glowing in the sky around the scroll
        if let Some(fw) = fireworks {
            let mote_scale = ((unroll_t - 0.15) / 0.65).clamp(0.0, 1.0);
            fw.draw(dst, CANVAS_W, CANVAS_H, elapsed_s, mote_scale);
        }

        // 2. Soft ambient drop-shadow cast behind the unrolling parchment
        let px0 = cx - pw / 2;
        if visible_h > 4 {
            let copy_h = visible_h.min(ph);
            let sh_margin_x = 14;
            let sh_y0 = (top_y + 4).max(0);
            let sh_y1 = (top_y + copy_h + 10).min(CANVAS_H);
            let sh_x0 = (px0 - sh_margin_x).max(0);
            let sh_x1 = (px0 + pw + sh_margin_x).min(CANVAS_W);
            for y in sh_y0..sh_y1 {
                let vy = if y < top_y + 12 {
                    ((y - sh_y0) as f32 / 8.0).clamp(0.0, 1.0)
                } else if y > top_y + copy_h {
                    (1.0 - (y - (top_y + copy_h)) as f32 / 10.0).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                for x in sh_x0..sh_x1 {
                    let hx = if x < px0 {
                        (1.0 - (px0 - x) as f32 / sh_margin_x as f32).clamp(0.0, 1.0)
                    } else if x >= px0 + pw {
                        (1.0 - (x - (px0 + pw - 1)) as f32 / sh_margin_x as f32).clamp(0.0, 1.0)
                    } else {
                        1.0
                    };
                    let a = (hx * hx * vy * vy * 92.0) as u8;
                    if a > 0 {
                        blend_pixel(dst, CANVAS_W, CANVAS_H, x, y, 6, 4, 2, a);
                    }
                }
            }

            // 3. Blit revealed parchment from top down to bottom roller
            for sy in 0..copy_h {
                let dy = top_y + sy;
                if !(0..CANVAS_H).contains(&dy) {
                    continue;
                }
                let top_shade = if sy < 24 {
                    1.0 - (1.0 - sy as f32 / 24.0).powi(2) * 0.44
                } else {
                    1.0
                };
                let dist_bot = copy_h - 1 - sy;
                let bot_shade = if dist_bot < 26 {
                    1.0 - (1.0 - dist_bot as f32 / 26.0).powi(2) * 0.48
                } else {
                    1.0
                };
                let shade = top_shade * bot_shade;

                let src_row = (sy * pw * 4) as usize;
                let dst_row = (dy * CANVAS_W * 4) as usize;
                let dst_start = dst_row + (px0 * 4) as usize;
                let row_bytes = (pw * 4) as usize;

                if shade > 0.995 {
                    for bx in (0..row_bytes).step_by(4) {
                        let a = pbuf[src_row + bx + 3];
                        if a == 255 {
                            dst[dst_start + bx..dst_start + bx + 4]
                                .copy_from_slice(&pbuf[src_row + bx..src_row + bx + 4]);
                        } else if a > 0 {
                            let sa = a as f32 / 255.0;
                            let inv = 1.0 - sa;
                            let di = dst_start + bx;
                            dst[di] =
                                (pbuf[src_row + bx] as f32 + dst[di] as f32 * inv).min(255.0) as u8;
                            dst[di + 1] = (pbuf[src_row + bx + 1] as f32
                                + dst[di + 1] as f32 * inv)
                                .min(255.0) as u8;
                            dst[di + 2] = (pbuf[src_row + bx + 2] as f32
                                + dst[di + 2] as f32 * inv)
                                .min(255.0) as u8;
                            dst[di + 3] = (a as f32 + dst[di + 3] as f32 * inv).min(255.0) as u8;
                        }
                    }
                } else {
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

        // 4. Draw ornate top & bottom wooden rollers with golden finials
        draw_wooden_roller(dst, CANVAS_W, CANVAS_H, cx, top_y, pw, 0.0);
        draw_wooden_roller(dst, CANVAS_W, CANVAS_H, cx, bot_y, pw, unroll_t * 3.5);

        // 5. Optional floating Preview badge smoothly fading in below bottom roller
        if let Some((bw, bh, bbuf)) = preview_badge {
            if unroll_t > 0.55 {
                let fade = ((unroll_t - 0.55) / 0.45).clamp(0.0, 1.0);
                let bx0 = cx - bw / 2;
                let by0 = bot_y + ROLLER_R + 18;
                for sy in 0..bh {
                    let dy = by0 + sy;
                    if !(0..CANVAS_H).contains(&dy) {
                        continue;
                    }
                    for sx in 0..bw {
                        let dx = bx0 + sx;
                        if !(0..CANVAS_W).contains(&dx) {
                            continue;
                        }
                        let si = ((sy * bw + sx) * 4) as usize;
                        let a_src = bbuf[si + 3];
                        if a_src == 0 {
                            continue;
                        }
                        let sa = (a_src as f32 / 255.0) * fade;
                        let inv = 1.0 - sa;
                        let di = ((dy * CANVAS_W + dx) * 4) as usize;
                        dst[di] =
                            (bbuf[si] as f32 * fade + dst[di] as f32 * inv).min(255.0) as u8;
                        dst[di + 1] =
                            (bbuf[si + 1] as f32 * fade + dst[di + 1] as f32 * inv).min(255.0) as u8;
                        dst[di + 2] =
                            (bbuf[si + 2] as f32 * fade + dst[di + 2] as f32 * inv).min(255.0) as u8;
                        dst[di + 3] =
                            (a_src as f32 * fade + dst[di + 3] as f32 * inv).min(255.0) as u8;
                    }
                }
            }
        }
    }

    /// Renders the upgraded Carbon Graphite Precision Telemetry Instrument Benchmark Complete card:
    /// soft outer drop-shadow, top emerald-to-sky strip, emerald pill + game title + duration/API chips,
    /// 3 recessed hero KPI wells (AVG FPS / 1% LOW / 0.1% LOW), color-coded HW strip, and clean footer.
    pub(super) unsafe fn prerender_benchmark_toast(b: &BenchmarkToastFrame) -> (i32, i32, Vec<u8>) {
        let dc_scratch = CreateCompatibleDC(None);
        let font_pill = make_font("Segoe UI", 10, FW_BOLD.0 as i32, false);
        let font_title = make_font("Segoe UI", 14, FW_BOLD.0 as i32, false);
        let font_kpi_lbl = make_font("Segoe UI", 10, FW_BOLD.0 as i32, false);
        let font_kpi_val = make_font("Segoe UI", 21, FW_BOLD.0 as i32, false);
        let font_hw_lbl = make_font("Segoe UI", 12, FW_BOLD.0 as i32, false);
        let font_hw_val = make_font("Segoe UI", 12, FW_SEMIBOLD.0 as i32, false);
        let font_foot = make_font("Segoe UI", 11, FW_NORMAL.0 as i32, false);

        let badge_txt = "BENCHMARK COMPLETE";
        let dur_txt = format!("{}s", b.duration_s);
        let footer_txt = if b.has_video {
            "Log + MP4 clip saved  \u{00B7}  Open Statistics to inspect & share"
        } else {
            "Log saved  \u{00B7}  Open Statistics to inspect & share"
        };

        let old_f = SelectObject(dc_scratch, font_pill.into());
        let w_badge = measure_w(dc_scratch, badge_txt) + 16;
        let w_dur = measure_w(dc_scratch, &dur_txt) + 14;
        let w_api = b
            .graphics_api
            .as_deref()
            .map(|a| measure_w(dc_scratch, a) + 14)
            .unwrap_or(0);

        SelectObject(dc_scratch, font_title.into());
        let w_game = measure_w(dc_scratch, &b.game_name);

        // Measure HW strip width to pick an ideal compact card width
        let hw_items = [
            ("CPU", b.cpu_summary.as_str(), (56u8, 189u8, 248u8)),
            ("GPU", b.gpu_summary.as_str(), (245u8, 158u8, 11u8)),
            ("VRAM", b.vram_summary.as_str(), (167u8, 139u8, 250u8)),
        ];
        let mut w_hw_total = 0;
        for (idx, (lbl, val, _)) in hw_items.iter().enumerate() {
            SelectObject(dc_scratch, font_hw_lbl.into());
            w_hw_total += measure_w(dc_scratch, lbl) + 6;
            SelectObject(dc_scratch, font_hw_val.into());
            w_hw_total += measure_w(dc_scratch, val);
            if idx + 1 < hw_items.len() {
                w_hw_total += 22;
            }
        }

        let sh_x = 8;
        let sh_top = 4;
        let sh_bot = 10;
        let pad_x = 18;
        let header_need = w_badge + 12 + w_game.min(280) + 16 + w_dur + if w_api > 0 { w_api + 6 } else { 0 };
        let card_w = (header_need.max(w_hw_total) + pad_x * 2).clamp(560, 740);
        let card_h = 148;
        let w = card_w + sh_x * 2;
        let h = card_h + sh_top + sh_bot;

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

        let mut buf = vec![0u8; (w * h * 4) as usize];
        let fx0 = sh_x as f32;
        let fy0 = sh_top as f32;
        let fw = card_w as f32;
        let fh = card_h as f32;
        let rad = 12.0_f32;

        // 1. Soft outer drop-shadow + Carbon Graphite gradient card + top emerald-to-sky strip
        for y in 0..h {
            let py = y as f32 + 0.5;
            let ty = ((py - fy0) / fh).clamp(0.0, 1.0);
            let bg_r = (18.0 * (1.0 - ty) + 11.0 * ty).round() as u8;
            let bg_g = (23.0 * (1.0 - ty) + 15.0 * ty).round() as u8;
            let bg_b = (33.0 * (1.0 - ty) + 22.0 * ty).round() as u8;

            for x in 0..w {
                let px = x as f32 + 0.5;
                let sd = rounded_rect_sdf(px, py, fx0, fy0, fw, fh, rad);
                if sd > 0.75 {
                    let sd_sh = rounded_rect_sdf(px, py - 2.5, fx0, fy0, fw, fh, rad + 1.0);
                    if sd_sh < 7.5 {
                        let t = (1.0 - (sd_sh.max(0.0) / 7.5)).clamp(0.0, 1.0);
                        blend_pixel(&mut buf, w, h, x, y, 2, 4, 8, (t * t * 112.0) as u8);
                    }
                    continue;
                }
                let cov = (0.75 - sd).clamp(0.0, 1.0);
                blend_pixel(&mut buf, w, h, x, y, bg_r, bg_g, bg_b, (244.0 * cov) as u8);
                // Smooth top emerald-to-sky accent strip clipped cleanly inside the rounded card
                if (py - fy0) < 3.4 && sd <= -0.5 {
                    let strip_fade = (3.4 - (py - fy0)).clamp(0.0, 1.0);
                    let edge_fade = (-0.5 - sd).clamp(0.0, 1.0);
                    let tx = ((px - fx0) / fw).clamp(0.0, 1.0);
                    let r = (16.0 * (1.0 - tx) + 56.0 * tx) as u8;
                    let g = (185.0 * (1.0 - tx) + 189.0 * tx) as u8;
                    let b_ch = (129.0 * (1.0 - tx) + 248.0 * tx) as u8;
                    blend_pixel(
                        &mut buf,
                        w,
                        h,
                        x,
                        y,
                        r,
                        g,
                        b_ch,
                        (235.0 * cov * strip_fade * edge_fade) as u8,
                    );
                }
                if sd > -1.25 {
                    let inner = (sd + 1.25).clamp(0.0, 1.0);
                    blend_pixel(
                        &mut buf,
                        w,
                        h,
                        x,
                        y,
                        226,
                        232,
                        240,
                        (44.0 * cov * inner) as u8,
                    );
                }
            }
        }

        let sb = scratch_ptr as *mut u8;
        let inner_l = sh_x + pad_x;
        let inner_r = sh_x + card_w - pad_x;
        let inner_w = inner_r - inner_l;

        // 2. Top Header Row: Emerald status pill + Game Name + Right-aligned Duration / API chips
        let hdr_y = sh_top + 14;
        fill_rounded_box(
            &mut buf,
            w,
            h,
            inner_l,
            hdr_y,
            w_badge,
            20,
            10.0,
            (16, 185, 129, 36),
            (52, 211, 153, 96),
        );
        SelectObject(dc_scratch, font_pill.into());
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            badge_txt,
            inner_l + 8,
            hdr_y + 3,
            52,
            211,
            153,
        );

        let mut right_cursor = inner_r;
        if let Some(ref api) = b.graphics_api {
            right_cursor -= w_api;
            fill_rounded_box(
                &mut buf,
                w,
                h,
                right_cursor,
                hdr_y,
                w_api,
                20,
                6.0,
                (56, 189, 248, 28),
                (56, 189, 248, 84),
            );
            SelectObject(dc_scratch, font_pill.into());
            draw_aa_text(
                &mut buf,
                w,
                h,
                dc_scratch,
                sb,
                api,
                right_cursor + 7,
                hdr_y + 3,
                56,
                189,
                248,
            );
            right_cursor -= 6;
        }
        right_cursor -= w_dur;
        fill_rounded_box(
            &mut buf,
            w,
            h,
            right_cursor,
            hdr_y,
            w_dur,
            20,
            6.0,
            (255, 255, 255, 14),
            (226, 232, 240, 38),
        );
        SelectObject(dc_scratch, font_pill.into());
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &dur_txt,
            right_cursor + 7,
            hdr_y + 3,
            203,
            213,
            225,
        );

        let title_x = inner_l + w_badge + 10;
        let max_title_w = (right_cursor - title_x - 10).max(60);
        SelectObject(dc_scratch, font_title.into());
        let fitted_name = truncate_to_width(dc_scratch, &b.game_name, max_title_w);
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            &fitted_name,
            title_x,
            hdr_y + 1,
            241,
            245,
            249,
        );

        // 3. Three recessed KPI wells (AVG FPS | 1% LOW | 0.1% LOW) flush with right edge
        let kpi_y = sh_top + 43;
        let kpi_h = 50;
        let kpi_gap = 8;
        let kpi_w = (inner_w - kpi_gap * 2) / 3;
        let kpis = [
            ("AVG FPS", b.fps_avg.as_str(), (52u8, 211u8, 153u8)),
            ("1% LOW", b.fps_low1.as_str(), (245u8, 158u8, 11u8)),
            ("0.1% LOW", b.fps_low01.as_str(), (251u8, 146u8, 60u8)),
        ];
        for (i, (lbl, val, rgb)) in kpis.iter().enumerate() {
            let kx = inner_l + (i as i32) * (kpi_w + kpi_gap);
            let cur_w = if i == 2 { inner_r - kx } else { kpi_w };
            fill_rounded_box(
                &mut buf,
                w,
                h,
                kx,
                kpi_y,
                cur_w,
                kpi_h,
                8.0,
                (7, 10, 16, 204),
                (226, 232, 240, 26),
            );
            SelectObject(dc_scratch, font_kpi_lbl.into());
            draw_aa_text(
                &mut buf,
                w,
                h,
                dc_scratch,
                sb,
                lbl,
                kx + 12,
                kpi_y + 7,
                148,
                163,
                184,
            );
            SelectObject(dc_scratch, font_kpi_val.into());
            draw_aa_text(
                &mut buf,
                w,
                h,
                dc_scratch,
                sb,
                val,
                kx + 12,
                kpi_y + 21,
                rgb.0,
                rgb.1,
                rgb.2,
            );
        }

        // 4. Color-coded Hardware Telemetry Row (CPU Sky · GPU Amber · VRAM Violet)
        let hw_y = sh_top + 102;
        let mut hx = inner_l + 2;
        for (idx, (lbl, val, rgb)) in hw_items.iter().enumerate() {
            SelectObject(dc_scratch, font_hw_lbl.into());
            let adv_l = draw_aa_text(
                &mut buf,
                w,
                h,
                dc_scratch,
                sb,
                lbl,
                hx,
                hw_y,
                rgb.0,
                rgb.1,
                rgb.2,
            );
            hx += adv_l + 6;
            SelectObject(dc_scratch, font_hw_val.into());
            let adv_v = draw_aa_text(
                &mut buf,
                w,
                h,
                dc_scratch,
                sb,
                val,
                hx,
                hw_y,
                226,
                232,
                240,
            );
            hx += adv_v;
            if idx + 1 < hw_items.len() {
                let adv_sep = draw_aa_text(
                    &mut buf,
                    w,
                    h,
                    dc_scratch,
                    sb,
                    "  \u{00B7}  ",
                    hx,
                    hw_y,
                    100,
                    116,
                    139,
                );
                hx += adv_sep;
            }
        }

        // 5. Subtle footer hint
        SelectObject(dc_scratch, font_foot.into());
        draw_aa_text(
            &mut buf,
            w,
            h,
            dc_scratch,
            sb,
            footer_txt,
            inner_l + 2,
            sh_top + 124,
            148,
            163,
            184,
        );

        SelectObject(dc_scratch, old_bmp);
        SelectObject(dc_scratch, old_f);
        let _ = DeleteObject(hbmp_scratch.into());
        let _ = DeleteObject(font_pill.into());
        let _ = DeleteObject(font_title.into());
        let _ = DeleteObject(font_kpi_lbl.into());
        let _ = DeleteObject(font_kpi_val.into());
        let _ = DeleteObject(font_hw_lbl.into());
        let _ = DeleteObject(font_hw_val.into());
        let _ = DeleteObject(font_foot.into());
        let _ = DeleteDC(dc_scratch);

        (w, h, buf)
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
        pub fn show_benchmark(&self, _frame: BenchmarkToastFrame) {}
        pub fn hide(&self) {}
        pub fn is_visible(&self) -> bool {
            false
        }
        pub fn shutdown(&self) {}
    }
}

pub use win32_impl::NativeCelebrationHost;

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn prerenders_parchment_for_short_and_extreme_titles_without_clipping_or_panic() {
        for title in [
            "Hades II",
            "Ghost of Tsushima DIRECTOR'S CUT — Chronicles of Iki Island Extended Collectors Edition",
        ] {
            let frame = CelebrationFrame {
                game_name: title.to_string(),
                total_playtime_label: "42H 18M".to_string(),
                sessions_count: 24,
                started_label: "08 Nov 2026".to_string(),
                finished_label: "26 Nov 2026".to_string(),
                journey_days: 19,
                is_preview: true,
            };
            let (w, h, buf) = unsafe { win32_impl::prerender_parchment(&frame) };
            assert_eq!(buf.len(), (w * h * 4) as usize);
            let opaque_pixels = buf.as_chunks::<4>().0.iter().filter(|px| px[3] > 200).count();
            assert!(opaque_pixels > (w * h) as usize / 2);
        }

        let (bw, bh, bbuf) = unsafe { win32_impl::prerender_preview_badge() };
        assert_eq!(bbuf.len(), (bw * bh * 4) as usize);
        assert!(bbuf.as_chunks::<4>().0.iter().any(|px| px[3] > 180));

        if let Ok(dir) = std::env::var("IGT_DUMP_PREVIEW_DIR") {
            let sample = CelebrationFrame {
                game_name: "Black Myth: Wukong".to_string(),
                total_playtime_label: "42H 18M".to_string(),
                sessions_count: 24,
                started_label: "08 Nov 2026".to_string(),
                finished_label: "26 Nov 2026".to_string(),
                journey_days: 19,
                is_preview: true,
            };
            let (pw, ph, pbuf) = unsafe { win32_impl::prerender_parchment(&sample) };
            let mut fw = win32_impl::FireworkSystem::new(42);
            fw.spawn_burst(78.0, 164.0, 0, false);
            fw.spawn_burst(882.0, 178.0, 1, true);
            for step in 0..14 {
                fw.update(0.016, 1500.0 + step as f32 * 16.0, false);
            }
            let cw = win32_impl::CANVAS_W;
            let ch = win32_impl::CANVAS_H;
            let mut full = vec![0u8; (cw * ch * 4) as usize];
            win32_impl::compose_frame(
                &mut full,
                pw,
                ph,
                &pbuf,
                Some((bw, bh, &bbuf)),
                1.0,
                1.0,
                Some(&fw),
                2.4,
            );
            let path = std::path::Path::new(&dir).join(format!("celebrate_scroll_{}x{}.bgra", cw, ch));
            let _ = std::fs::write(path, full);
        }
    }

    #[test]
    fn prerenders_structured_benchmark_toast_cleanly() {
        let toast = BenchmarkToastFrame {
            game_name: "Cyberpunk 2077: Phantom Liberty Ultra Raytracing Overdrive".to_string(),
            duration_s: 60,
            graphics_api: Some("D3D12".to_string()),
            fps_avg: "94.2".to_string(),
            fps_low1: "76.8".to_string(),
            fps_low01: "61.4".to_string(),
            cpu_summary: "71°C · 48W".to_string(),
            gpu_summary: "68°C · 182W".to_string(),
            vram_summary: "9420 MB".to_string(),
            has_video: true,
        };
        let (w, h, buf) = unsafe { win32_impl::prerender_benchmark_toast(&toast) };
        assert!((560..=760).contains(&w));
        assert_eq!(buf.len(), (w * h * 4) as usize);
        let visible_pixels = buf.as_chunks::<4>().0.iter().filter(|px| px[3] > 200).count();
        assert!(visible_pixels > (w * h) as usize / 2);

        if let Ok(dir) = std::env::var("IGT_DUMP_PREVIEW_DIR") {
            let path = std::path::Path::new(&dir).join(format!("benchmark_toast_{}x{}.bgra", w, h));
            let _ = std::fs::write(path, buf);
        }
    }
}
