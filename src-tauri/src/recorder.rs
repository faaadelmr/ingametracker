use crate::db::{BenchmarkRecord, SampleInput, SessionStats};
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
        "PresentMon-2.6.1-x64.exe",
        "PresentMon-2.6.0-x64.exe",
        "PresentMon-2.3.0-x64.exe",
    ] {
        if let Some(p) = find_sidecar_binary(name) {
            return Some(p);
        }
    }
    None
}

/// Per-tick drained frame data from PresentMon stdout CSV.
#[derive(Debug, Default)]
struct PresentMonTickDrain {
    frametimes_ms: Vec<f64>,
    app_frames: u32,
    gen_frames: u32,
    fg_hint: Option<&'static str>,
    gpu_busy_sum_ms: f64,
    gpu_busy_count: u32,
    display_latency_sum_ms: f64,
    display_latency_count: u32,
}

/// Manages a running Intel PresentMon CLI process for a specific PID,
/// parsing frametimes (`FrameTime` / `msBetweenPresents`), graphics API (`Runtime`),
/// and frame generation classification (`FrameType`) from stdout CSV.
struct PresentMonHandle {
    child: Child,
    exe_path: std::path::PathBuf,
    session_name: String,
    bucket: Arc<Mutex<PresentMonTickDrain>>,
    graphics_api: Arc<Mutex<Option<String>>>,
    alive: Arc<AtomicBool>,
}

/// Classifies a PresentMon 2.x `FrameType` CSV value.
/// Returns `(is_generated, optional_vendor_tech_label)`.
pub(crate) fn classify_frame_type(raw: &str) -> (bool, Option<&'static str>) {
    let t = raw.trim();
    if t.is_empty()
        || t.eq_ignore_ascii_case("application")
        || t.eq_ignore_ascii_case("unspecified")
        || t.eq_ignore_ascii_case("notset")
        || t.eq_ignore_ascii_case("not set")
        || t.eq_ignore_ascii_case("unknown")
        || t.eq_ignore_ascii_case("repeated")
        || t.eq_ignore_ascii_case("na")
        || t.eq_ignore_ascii_case("n/a")
    {
        return (false, None);
    }
    let lower = t.to_ascii_lowercase();
    if lower.contains("dlss") || lower.contains("nvidia") {
        (true, Some("DLSS"))
    } else if lower.contains("afmf") {
        (true, Some("AFMF"))
    } else if lower.contains("fsr") || lower.contains("amd") {
        (true, Some("FSR"))
    } else if lower.contains("xess") || lower.contains("xefg") || lower.contains("intel") {
        (true, Some("XeSS"))
    } else {
        (true, None)
    }
}

/// Read-only DLL inspection (zero injection) to identify which in-game Frame Generation
/// SDK is loaded in `pid`. Only used as a vendor label once PresentMon confirms
/// `Generated` frames are actively being presented.
#[cfg(windows)]
fn detect_framegen_dll_from_pid(pid: u32) -> Option<&'static str> {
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

        let mut has_dlss_fg = false;
        let mut has_xess_fg = false;
        let mut has_fsr_fg = false;

        if Module32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szModule
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szModule.len());
                let name = String::from_utf16_lossy(&entry.szModule[..len]).to_ascii_lowercase();
                if name.contains("nvngx_dlssg") || name.contains("dlssg") {
                    has_dlss_fg = true;
                } else if name.contains("libxess_fg") || name.contains("xess_fg") || name.contains("xefg") {
                    has_xess_fg = true;
                } else if name.contains("framegeneration")
                    || name.contains("frameinterpolation")
                    || name.contains("ffx_fsr3")
                    || name.contains("amd_fidelityfx_dx12")
                    || name.contains("amd_fidelityfx_vk")
                {
                    has_fsr_fg = true;
                }
                if Module32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);

        if has_dlss_fg {
            Some("DLSS")
        } else if has_xess_fg {
            Some("XeSS")
        } else if has_fsr_fg {
            Some("FSR")
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
fn detect_framegen_dll_from_pid(_pid: u32) -> Option<&'static str> {
    None
}

/// Finds the first running PID whose executable name matches `target_exe` (case-insensitive).
#[cfg(windows)]
fn find_process_pid_by_name(target_exe: &str) -> Option<u32> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found = None;
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if name.eq_ignore_ascii_case(target_exe) {
                    found = Some(entry.th32ProcessID);
                    break;
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

#[cfg(not(windows))]
fn find_process_pid_by_name(_target_exe: &str) -> Option<u32> {
    None
}

/// Returns the client area dimensions `(width, height)` of the largest visible window belonging to `pid`.
#[cfg(windows)]
fn get_largest_window_client_size_for_pid(pid: u32) -> Option<(u32, u32)> {
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClientRect, GetWindowThreadProcessId, IsWindowVisible,
    };
    use windows::core::BOOL;

    struct Ctx {
        target_pid: u32,
        best_area: u64,
        best_size: Option<(u32, u32)>,
    }

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        let mut win_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut win_pid));
        if win_pid == ctx.target_pid && IsWindowVisible(hwnd).as_bool() {
            let mut rc = RECT::default();
            if GetClientRect(hwnd, &mut rc).is_ok() {
                let w = (rc.right - rc.left).max(0) as u32;
                let h = (rc.bottom - rc.top).max(0) as u32;
                if w >= 320 && h >= 200 {
                    let area = u64::from(w) * u64::from(h);
                    if area > ctx.best_area {
                        ctx.best_area = area;
                        ctx.best_size = Some((w, h));
                    }
                }
            }
        }
        BOOL(1)
    }

    let mut ctx = Ctx {
        target_pid: pid,
        best_area: 0,
        best_size: None,
    };
    unsafe {
        let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.best_size
}

#[cfg(not(windows))]
fn get_largest_window_client_size_for_pid(_pid: u32) -> Option<(u32, u32)> {
    None
}

#[cfg(windows)]
fn get_primary_screen_size() -> Option<(u32, u32)> {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};
    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        if w > 0 && h > 0 {
            Some((w as u32, h as u32))
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
fn get_primary_screen_size() -> Option<(u32, u32)> {
    None
}

/// Formats a resolution as a compact label (e.g. `1280x720` -> `"720p"`, `3440x1440` -> `"3440x1440"`).
pub(crate) fn format_resolution_short(w: u32, h: u32) -> String {
    match (w, h) {
        (1280, 720) => "720p".to_string(),
        (1600, 900) => "900p".to_string(),
        (1920, 1080) => "1080p".to_string(),
        (2560, 1440) => "1440p".to_string(),
        (3840, 2160) => "4K".to_string(),
        _ => format!("{}x{}", w, h),
    }
}

/// Formats a Lossless Scaling before -> after resolution transition (e.g. `"720p→1080p"` or `"1080p"`).
pub(crate) fn format_resolution_transition(before: (u32, u32), after: (u32, u32)) -> String {
    let b = format_resolution_short(before.0, before.1);
    let a = format_resolution_short(after.0, after.1);
    if before == after {
        a
    } else {
        format!("{}→{}", b, a)
    }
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

/// Read-only on-disk fallback for kernel anti-cheat protected games (e.g. Easy Anti-Cheat / BattlEye)
/// where `CreateToolhelp32Snapshot` returns `ERROR_ACCESS_DENIED`. Never touches the running process.
fn classify_graphics_dlls(
    has_d3d12: bool,
    has_d3d11: bool,
    has_vulkan: bool,
    has_d3d9: bool,
    has_opengl: bool,
) -> Option<String> {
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

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes(buf.get(off..off + 2)?.try_into().ok()?))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes(buf.get(off..off + 4)?.try_into().ok()?))
}

fn read_cstr_lower(buf: &[u8], off: usize) -> Option<String> {
    let slice = buf.get(off..)?;
    let end = slice.iter().take(128).position(|&b| b == 0)?;
    if end == 0 {
        return None;
    }
    Some(String::from_utf8_lossy(&slice[..end]).to_ascii_lowercase())
}

fn detect_graphics_api_from_pe_bytes(data: &[u8]) -> Option<String> {
    let mut has_d3d12 = false;
    let mut has_d3d11 = false;
    let mut has_vulkan = false;
    let mut has_d3d9 = false;
    let mut has_opengl = false;

    let mut mark_dll = |name: &str| match name {
        "d3d12.dll" | "d3d12core.dll" => has_d3d12 = true,
        "d3d11.dll" => has_d3d11 = true,
        "vulkan-1.dll" => has_vulkan = true,
        "d3d9.dll" => has_d3d9 = true,
        "opengl32.dll" => has_opengl = true,
        _ => {}
    };

    // 1. Parse real PE Import Table (DataDirectory[1]) + Delay-Load Import Table (DataDirectory[13])
    if data.get(0..2) == Some(b"MZ") {
        if let Some(pe_off) = read_u32_le(data, 0x3C).map(|v| v as usize) {
            if data.get(pe_off..pe_off + 4) == Some(b"PE\0\0") {
                let num_sections = read_u16_le(data, pe_off + 6).unwrap_or(0) as usize;
                let opt_size = read_u16_le(data, pe_off + 20).unwrap_or(0) as usize;
                let opt_off = pe_off + 24;
                let magic = read_u16_le(data, opt_off).unwrap_or(0);
                let dd_off = match magic {
                    0x20B => Some(opt_off + 112), // PE32+ (x64)
                    0x10B => Some(opt_off + 96),  // PE32 (x86)
                    _ => None,
                };
                let sec_off = opt_off + opt_size;

                if let Some(dd_base) = dd_off {
                    let mut sections: Vec<(u32, u32, u32)> = Vec::with_capacity(num_sections);
                    for i in 0..num_sections {
                        let s = sec_off + i * 40;
                        let vsize = read_u32_le(data, s + 8).unwrap_or(0);
                        let vaddr = read_u32_le(data, s + 12).unwrap_or(0);
                        let rsize = read_u32_le(data, s + 16).unwrap_or(0);
                        let rptr = read_u32_le(data, s + 20).unwrap_or(0);
                        let span = vsize.max(rsize);
                        if span > 0 {
                            sections.push((vaddr, span, rptr));
                        }
                    }

                    let rva_to_off = |rva: u32| -> Option<usize> {
                        if rva == 0 {
                            return None;
                        }
                        for &(vaddr, span, rptr) in &sections {
                            if rva >= vaddr && rva < vaddr.saturating_add(span) {
                                return Some((rptr + (rva - vaddr)) as usize);
                            }
                        }
                        None
                    };

                    // Static Import Table (entry 1, 20 bytes per descriptor, Name RVA at +12)
                    if let Some(imp_rva) = read_u32_le(data, dd_base + 8) {
                        if let Some(mut off) = rva_to_off(imp_rva) {
                            for _ in 0..512 {
                                let name_rva = read_u32_le(data, off + 12).unwrap_or(0);
                                let first_thunk = read_u32_le(data, off + 16).unwrap_or(0);
                                if name_rva == 0 && first_thunk == 0 {
                                    break;
                                }
                                if let Some(name_off) = rva_to_off(name_rva) {
                                    if let Some(dll) = read_cstr_lower(data, name_off) {
                                        mark_dll(&dll);
                                    }
                                }
                                off += 20;
                            }
                        }
                    }

                    // Delay-Load Import Table (entry 13, 32 bytes per descriptor, szName RVA at +4)
                    if let Some(delay_rva) = read_u32_le(data, dd_base + 13 * 8) {
                        if let Some(mut off) = rva_to_off(delay_rva) {
                            for _ in 0..256 {
                                let name_rva = read_u32_le(data, off + 4).unwrap_or(0);
                                if name_rva == 0 {
                                    break;
                                }
                                if let Some(name_off) = rva_to_off(name_rva) {
                                    if let Some(dll) = read_cstr_lower(data, name_off) {
                                        mark_dll(&dll);
                                    }
                                }
                                off += 32;
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(api) = classify_graphics_dlls(has_d3d12, has_d3d11, has_vulkan, has_d3d9, has_opengl)
    {
        return Some(api);
    }

    // 2. Fallback for DRM-packed/LoadLibrary binaries: bounded case-insensitive token search
    let contains_dll_token = |needle: &[u8]| -> bool {
        let n = needle.len();
        if data.len() < n {
            return false;
        }
        data.windows(n).enumerate().any(|(idx, w)| {
            if !w.eq_ignore_ascii_case(needle) {
                return false;
            }
            let prev_ok = idx == 0 || !data[idx - 1].is_ascii_alphanumeric();
            let next_ok = idx + n >= data.len() || !data[idx + n].is_ascii_alphanumeric();
            prev_ok && next_ok
        })
    };

    has_d3d12 = contains_dll_token(b"d3d12.dll");
    has_d3d11 = contains_dll_token(b"d3d11.dll");
    has_vulkan = contains_dll_token(b"vulkan-1.dll");
    has_d3d9 = contains_dll_token(b"d3d9.dll");
    has_opengl = contains_dll_token(b"opengl32.dll");
    classify_graphics_dlls(has_d3d12, has_d3d11, has_vulkan, has_d3d9, has_opengl)
}

fn detect_graphics_api_from_exe_file(exe_path: &str) -> Option<String> {
    let meta = std::fs::metadata(exe_path).ok()?;
    // Guard memory usage: skip files > 256 MB
    if meta.len() == 0 || meta.len() > 256 * 1024 * 1024 {
        return None;
    }
    let data = std::fs::read(exe_path).ok()?;
    detect_graphics_api_from_pe_bytes(&data)
}

impl PresentMonHandle {
    fn try_spawn_pid(pid: u32, no_display_track: bool) -> Option<Self> {
        Self::try_spawn_target(
            "--process_id",
            &pid.to_string(),
            true,
            "IGT_PresentMon",
            no_display_track,
        )
    }

    fn try_spawn_pid_with_session(
        pid: u32,
        session_name: &str,
        no_display_track: bool,
    ) -> Option<Self> {
        Self::try_spawn_target(
            "--process_id",
            &pid.to_string(),
            true,
            session_name,
            no_display_track,
        )
    }

    fn try_spawn_name(exe_name: &str, no_display_track: bool) -> Option<Self> {
        Self::try_spawn_target(
            "--process_name",
            exe_name,
            false,
            "IGT_PresentMon",
            no_display_track,
        )
    }

    fn try_spawn_target(
        target_flag: &str,
        target_value: &str,
        terminate_on_proc_exit: bool,
        session_name: &str,
        no_display_track: bool,
    ) -> Option<Self> {
        let exe = find_presentmon()?;

        // First clean up any stale ETW trace session left over from a previous crash/hard-kill
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new(&exe)
                .args([
                    "--session_name",
                    session_name,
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

        // Normally pass `--v2_metrics --track_frame_type` so PresentMon 2.6.0 emits `FrameType`
        // (Application vs Generated). When `no_display_track` is true (e.g. Lossless Scaling is
        // covering the game window so DWM occludes display scanout), use `--v1_metrics
        // --no_track_display --no_track_gpu --no_track_input` so every Present() is reported
        // immediately without stalling on display completion.
        let mut args = vec![
            target_flag,
            target_value,
            "--output_stdout",
            "--no_console_stats",
            "--session_name",
            session_name,
        ];
        if no_display_track {
            args.extend([
                "--v1_metrics",
                "--no_track_display",
                "--no_track_gpu",
                "--no_track_input",
            ]);
        } else {
            args.extend(["--v2_metrics", "--track_frame_type"]);
        }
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
        let log_tag = session_name.to_string();
        if let Some(stderr) = child.stderr.take() {
            let tag = log_tag.clone();
            let _ = std::thread::Builder::new()
                .name(format!("igt-pm-err-{}", tag))
                .spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() {
                            log::warn!("[{}] {}", tag, trimmed);
                        }
                    }
                });
        }

        let bucket = Arc::new(Mutex::new(PresentMonTickDrain {
            frametimes_ms: Vec::with_capacity(256),
            app_frames: 0,
            gen_frames: 0,
            fg_hint: None,
            gpu_busy_sum_ms: 0.0,
            gpu_busy_count: 0,
            display_latency_sum_ms: 0.0,
            display_latency_count: 0,
        }));
        let bucket_clone = Arc::clone(&bucket);
        let graphics_api: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let api_clone = Arc::clone(&graphics_api);
        let alive = Arc::new(AtomicBool::new(true));
        let alive_clone = Arc::clone(&alive);

        std::thread::Builder::new()
            .name(format!("igt-pm-read-{}", log_tag))
            .spawn(move || {
                let reader = BufReader::new(stdout);
                let mut ms_col: Option<usize> = None;
                let mut runtime_col: Option<usize> = None;
                let mut frame_type_col: Option<usize> = None;
                let mut gpu_busy_col: Option<usize> = None;
                let mut display_latency_col: Option<usize> = None;

                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim().trim_start_matches('\u{feff}');
                    if trimmed.is_empty() {
                        continue;
                    }
                    if ms_col.is_none() {
                        // Support PresentMon 2.x (`FrameTime`, `FrameType`, `PresentRuntime`, `GPUBusy`, `DisplayLatency`) and 1.x (`MsBetweenPresents`)
                        for (idx, col) in trimmed.split(',').enumerate() {
                            let c = col.trim();
                            if ms_col.is_none()
                                && (c.eq_ignore_ascii_case("frametime")
                                    || c.eq_ignore_ascii_case("msbetweenpresents"))
                            {
                                ms_col = Some(idx);
                                log::info!(
                                    "[{}] Found frametime column '{}' at index {}",
                                    log_tag,
                                    c,
                                    idx
                                );
                            } else if runtime_col.is_none()
                                && (c.eq_ignore_ascii_case("runtime")
                                    || c.eq_ignore_ascii_case("presentruntime"))
                            {
                                runtime_col = Some(idx);
                            } else if frame_type_col.is_none()
                                && (c.eq_ignore_ascii_case("frametype")
                                    || c.eq_ignore_ascii_case("frame type"))
                            {
                                frame_type_col = Some(idx);
                                log::info!(
                                    "[{}] Found FrameType column '{}' at index {}",
                                    log_tag,
                                    c,
                                    idx
                                );
                            } else if gpu_busy_col.is_none() && c.eq_ignore_ascii_case("gpubusy") {
                                gpu_busy_col = Some(idx);
                            } else if display_latency_col.is_none()
                                && c.eq_ignore_ascii_case("displaylatency")
                            {
                                display_latency_col = Some(idx);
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
                                    let (is_gen, hint) = frame_type_col
                                        .and_then(|fi| cols.get(fi))
                                        .map(|raw| classify_frame_type(raw))
                                        .unwrap_or((false, None));
                                    let gpu_busy = gpu_busy_col
                                        .and_then(|gi| cols.get(gi))
                                        .and_then(|v| v.trim().parse::<f64>().ok())
                                        .filter(|&v| v > 0.0 && v < 5000.0);
                                    let disp_lat = display_latency_col
                                        .and_then(|di| cols.get(di))
                                        .and_then(|v| v.trim().parse::<f64>().ok())
                                        .filter(|&v| v > 0.0 && v < 5000.0);
                                    if let Ok(mut guard) = bucket_clone.lock() {
                                        guard.frametimes_ms.push(ft_ms);
                                        if is_gen {
                                            guard.gen_frames = guard.gen_frames.saturating_add(1);
                                            if guard.fg_hint.is_none() && hint.is_some() {
                                                guard.fg_hint = hint;
                                            }
                                        } else {
                                            guard.app_frames = guard.app_frames.saturating_add(1);
                                        }
                                        if let Some(gb) = gpu_busy {
                                            guard.gpu_busy_sum_ms += gb;
                                            guard.gpu_busy_count =
                                                guard.gpu_busy_count.saturating_add(1);
                                        }
                                        if let Some(dl) = disp_lat {
                                            guard.display_latency_sum_ms += dl;
                                            guard.display_latency_count =
                                                guard.display_latency_count.saturating_add(1);
                                        }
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
            exe_path: exe,
            session_name: session_name.to_string(),
            bucket,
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

    fn drain_tick(&self) -> PresentMonTickDrain {
        self.bucket
            .lock()
            .map(|mut g| std::mem::take(&mut *g))
            .unwrap_or_default()
    }
}

impl Drop for PresentMonHandle {
    fn drop(&mut self) {
        // Explicitly stop the Windows kernel ETW session before killing the child process.
        // Calling TerminateProcess alone leaves zombie DxgKrnl ETW sessions running in the kernel,
        // which can exhaust Windows' DxgKrnl ETW consumer limit and cause 0 FPS / lost ETW events.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new(&self.exe_path)
                .args([
                    "--session_name",
                    &self.session_name,
                    "--terminate_existing_session",
                ])
                .creation_flags(0x0800_0000)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Per-session recorder collecting 1-second samples and computing final summary metrics.
pub struct SessionRecorder {
    session_id: String,
    pid: u32,
    exe_name: Option<String>,
    exe_path: Option<String>,
    detected_api: Option<String>,
    api_probed: bool,
    detected_fg_dll: Option<&'static str>,
    fg_dll_probed: bool,
    active_framegen_tech: Option<String>,
    last_base_fps: Option<f64>,
    last_valid_fps: Option<f64>,
    last_valid_frametime_ms: Option<f64>,
    last_gpu_busy_ms: Option<f64>,
    last_display_latency_ms: Option<f64>,
    fg_grace_ticks: u8,
    occluded_bypass_mode: bool,
    presentmon: Option<PresentMonHandle>,
    ticks_without_frames: u32,
    consecutive_empty_ticks: u32,
    used_name_fallback: bool,
    pending_batch: Vec<SampleInput>,
    /// Dedicated time-based rolling ring buffer (2s, RTSS-style) so live 1% low responds immediately.
    recent_frametimes_ms: VecDeque<f64>,
    recent_frametime_sum_ms: f64,
    last_tick_fts: Vec<f64>,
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
    cpu_power_sum: f64,
    cpu_power_count: u64,
    gpu_power_sum: f64,
    gpu_power_count: u64,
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
    pub fn start(
        session_id: String,
        pid: u32,
        exe_name: Option<String>,
        exe_path: Option<String>,
    ) -> Self {
        let presentmon = PresentMonHandle::try_spawn_pid(pid, false);
        if presentmon.is_some() {
            log::info!("PresentMon attached to PID {}", pid);
        } else {
            log::info!("PresentMon not available; recording hardware sensors only");
        }

        Self::with_presentmon(session_id, pid, exe_name, exe_path, presentmon)
    }

    fn with_presentmon(
        session_id: String,
        pid: u32,
        exe_name: Option<String>,
        exe_path: Option<String>,
        presentmon: Option<PresentMonHandle>,
    ) -> Self {
        Self {
            session_id,
            pid,
            exe_name,
            exe_path,
            detected_api: None,
            api_probed: false,
            detected_fg_dll: None,
            fg_dll_probed: false,
            active_framegen_tech: None,
            last_base_fps: None,
            last_valid_fps: None,
            last_valid_frametime_ms: None,
            last_gpu_busy_ms: None,
            last_display_latency_ms: None,
            fg_grace_ticks: 0,
            occluded_bypass_mode: false,
            presentmon,
            ticks_without_frames: 0,
            consecutive_empty_ticks: 0,
            used_name_fallback: false,
            pending_batch: Vec::with_capacity(16),
            recent_frametimes_ms: VecDeque::with_capacity(300),
            recent_frametime_sum_ms: 0.0,
            last_tick_fts: Vec::new(),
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
            cpu_power_sum: 0.0,
            cpu_power_count: 0,
            gpu_power_sum: 0.0,
            gpu_power_count: 0,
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

    pub fn has_received_frames(&self) -> bool {
        self.total_frames_seen > 0
    }

    pub fn consecutive_empty_ticks(&self) -> u32 {
        self.consecutive_empty_ticks
    }

    /// Retargets PresentMon to a newly discovered rendering child/sibling process for the same game
    /// (e.g. Unreal Engine `b1.exe` bootstrapper -> `b1-Win64-Shipping.exe`, or game launcher -> engine).
    pub fn retarget(
        &mut self,
        new_pid: u32,
        new_exe_name: Option<String>,
        new_exe_path: Option<String>,
    ) {
        if self.pid == new_pid && self.is_presentmon_active() {
            return;
        }
        log::info!(
            "Retargeting PresentMon from PID {} ({:?}) -> PID {} ({:?})",
            self.pid,
            self.exe_name,
            new_pid,
            new_exe_name
        );
        // Drop previous PresentMon handle first so the ETW session is released cleanly
        self.presentmon = None;
        self.pid = new_pid;
        self.exe_name = new_exe_name;
        self.exe_path = new_exe_path;
        self.ticks_without_frames = 0;
        self.consecutive_empty_ticks = 0;
        self.used_name_fallback = false;
        self.api_probed = false;
        self.detected_api = None;
        self.fg_dll_probed = false;
        self.detected_fg_dll = None;
        self.active_framegen_tech = None;
        self.last_base_fps = None;
        self.last_valid_fps = None;
        self.last_valid_frametime_ms = None;
        self.last_gpu_busy_ms = None;
        self.last_display_latency_ms = None;
        self.fg_grace_ticks = 0;
        self.recent_frametimes_ms.clear();
        self.recent_frametime_sum_ms = 0.0;
        self.presentmon = PresentMonHandle::try_spawn_pid(new_pid, self.occluded_bypass_mode);
        if self.presentmon.is_some() {
            log::info!("PresentMon attached to PID {}", new_pid);
        }
    }

    /// Switches the game's PresentMon session between v2 (`--track_frame_type`) and
    /// `--no_track_display` mode when an external fullscreen scaler (Lossless Scaling) covers
    /// the game window and would otherwise stall DWM display-completion tracking.
    pub fn set_occluded_bypass(&mut self, bypass: bool) {
        if self.occluded_bypass_mode == bypass {
            return;
        }
        self.occluded_bypass_mode = bypass;
        log::info!(
            "Switching game PresentMon (PID {}) to {} mode",
            self.pid,
            if bypass {
                "no_track_display (LSFG active)"
            } else {
                "v2_metrics (standard)"
            }
        );
        self.presentmon = None;
        self.presentmon = if self.used_name_fallback {
            self.exe_name
                .as_deref()
                .and_then(|n| PresentMonHandle::try_spawn_name(n, bypass))
                .or_else(|| PresentMonHandle::try_spawn_pid(self.pid, bypass))
        } else {
            PresentMonHandle::try_spawn_pid(self.pid, bypass)
        };
    }

    pub fn graphics_api(&self) -> Option<String> {
        let pm_api = self.presentmon.as_ref().and_then(|p| p.graphics_api());
        match pm_api.as_deref() {
            Some("DXGI") => self.detected_api.clone().or(pm_api),
            Some(_) => pm_api,
            None => self.detected_api.clone(),
        }
    }

    /// Active in-game Frame Generation technology label (`DLSS`, `FSR`, `XeSS`, `AFMF`, or `FG`),
    /// only `Some` when PresentMon is actively observing generated frames.
    pub fn framegen_tech(&self) -> Option<String> {
        self.active_framegen_tech.clone()
    }

    /// Native (pre-FrameGen) FPS when in-game Frame Generation is actively generating frames.
    pub fn base_fps(&self) -> Option<f64> {
        self.last_base_fps
    }

    /// Running session-wide average FPS computed from exact total frametime sum.
    pub fn avg_fps(&self) -> Option<f64> {
        if self.total_frames_seen > 0 && self.total_frametime_sum_ms > 0.0 {
            Some(1000.0 * (self.total_frames_seen as f64) / self.total_frametime_sum_ms)
        } else {
            None
        }
    }

    /// Average GPU Busy duration (ms) from PresentMon v2 for the last tick.
    pub fn gpu_busy_ms(&self) -> Option<f64> {
        self.last_gpu_busy_ms
    }

    /// Average Display Latency (ms) from PresentMon v2 for the last tick.
    pub fn display_latency_ms(&self) -> Option<f64> {
        self.last_display_latency_ms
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

    /// Fast RTSS-style rolling 0.1% low FPS computed over the most recent 2 seconds of frames.
    pub fn rolling_low01_fps(&self) -> Option<f64> {
        if self.recent_frametimes_ms.len() < 10 {
            return None;
        }
        let mut slice: Vec<f64> = self.recent_frametimes_ms.iter().copied().collect();
        slice.sort_by(|a, b| b.total_cmp(a));
        let count = ((slice.len() as f64) * 0.001).ceil().max(1.0) as usize;
        let avg_ft = slice[..count.min(slice.len())].iter().sum::<f64>()
            / (count.min(slice.len()) as f64);
        if avg_ft > 0.0 {
            Some(1000.0 / avg_ft)
        } else {
            None
        }
    }

    pub fn last_tick_frametimes(&self) -> &[f64] {
        &self.last_tick_fts
    }

    /// Record one sample tick (called every ~1s). Returns `(fps, frametime_ms)`.
    pub fn tick(&mut self, sensors: &SensorReading, is_afk: bool) -> (Option<f64>, Option<f64>) {
        let drain = self
            .presentmon
            .as_ref()
            .map(|pm| pm.drain_tick())
            .unwrap_or_default();
        self.tick_with_drain(drain, sensors, is_afk)
    }

    fn tick_with_drain(
        &mut self,
        drain: PresentMonTickDrain,
        sensors: &SensorReading,
        is_afk: bool,
    ) -> (Option<f64>, Option<f64>) {
        let frametimes = drain.frametimes_ms;
        self.last_tick_fts = frametimes.clone();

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
                self.detected_api = detect_graphics_api_from_pid(self.pid).or_else(|| {
                    self.exe_path
                        .as_deref()
                        .and_then(detect_graphics_api_from_exe_file)
                });
            }
        }

        let is_grace_tick;
        let (fps, frametime_ms) = if !frametimes.is_empty() {
            is_grace_tick = false;
            self.ticks_without_frames = 0;
            self.consecutive_empty_ticks = 0;
            self.last_gpu_busy_ms = if drain.gpu_busy_count > 0 {
                Some(drain.gpu_busy_sum_ms / f64::from(drain.gpu_busy_count))
            } else {
                None
            };
            self.last_display_latency_ms = if drain.display_latency_count > 0 {
                Some(drain.display_latency_sum_ms / f64::from(drain.display_latency_count))
            } else {
                None
            };
            let total_ft: f64 = frametimes.iter().sum();
            let avg_ft: f64 = total_ft / (frametimes.len() as f64);
            let fps_val = if avg_ft > 0.0 { 1000.0 / avg_ft } else { 0.0 };
            self.last_valid_fps = Some(fps_val);
            self.last_valid_frametime_ms = Some(avg_ft);

            // In-game Frame Generation detection: ONLY activate when PresentMon actually observes
            // generated frames so loaded-but-disabled DLSS/FSR DLLs never cause false positives.
            if drain.gen_frames > 0 && drain.app_frames > 0 && total_ft > 0.0 {
                if !self.fg_dll_probed {
                    self.fg_dll_probed = true;
                    self.detected_fg_dll = detect_framegen_dll_from_pid(self.pid);
                }
                let label = drain
                    .fg_hint
                    .or(self.detected_fg_dll)
                    .unwrap_or("FG");
                self.active_framegen_tech = Some(label.to_string());
                self.last_base_fps = Some(1000.0 * f64::from(drain.app_frames) / total_ft);
                self.fg_grace_ticks = 2;
            } else if self.fg_grace_ticks > 0 {
                self.fg_grace_ticks -= 1;
                if self.fg_grace_ticks == 0 {
                    self.active_framegen_tech = None;
                    self.last_base_fps = None;
                }
            } else {
                self.active_framegen_tech = None;
                self.last_base_fps = None;
            }

            (Some(fps_val), Some(avg_ft))
        } else {
            self.consecutive_empty_ticks = self.consecutive_empty_ticks.saturating_add(1);
            if self.fg_grace_ticks > 0 {
                self.fg_grace_ticks -= 1;
                if self.fg_grace_ticks == 0 {
                    self.active_framegen_tech = None;
                    self.last_base_fps = None;
                }
            }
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
                        self.presentmon =
                            PresentMonHandle::try_spawn_name(name, self.occluded_bypass_mode);
                    }
                }
            }

            // 1-tick ETW/pipe delivery grace: Windows ETW flushes PresentMon batches roughly every
            // ~1,000ms and stdout pipes buffer in 4 KB blocks, so a single tick can miss an arriving
            // batch by a few milliseconds during active gameplay. Hold over for exactly 1 tick using
            // the recent rolling average (keeping gpu_busy/latency intact) without polluting min/max
            // aggregates. On 2+ consecutive empty ticks (real loading screen / Alt-Tab), emit None.
            if self.consecutive_empty_ticks == 1 && self.total_frames_seen > 0 {
                is_grace_tick = true;
                if !self.recent_frametimes_ms.is_empty() && self.recent_frametime_sum_ms > 0.0 {
                    let avg_ft =
                        self.recent_frametime_sum_ms / (self.recent_frametimes_ms.len() as f64);
                    (Some(1000.0 / avg_ft), Some(avg_ft))
                } else {
                    (self.last_valid_fps, self.last_valid_frametime_ms)
                }
            } else {
                is_grace_tick = false;
                self.last_valid_fps = None;
                self.last_valid_frametime_ms = None;
                self.last_gpu_busy_ms = None;
                self.last_display_latency_ms = None;
                (None, None)
            }
        };

        if !is_afk {
            if !is_grace_tick {
                if let Some(f) = fps {
                    self.fps_samples.push(f);
                }
                if !frametimes.is_empty() {
                    self.record_frametimes(&frametimes);
                }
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
            if let Some(w) = sensors.cpu_power_w {
                if w >= 0.5 {
                    self.cpu_power_sum += w;
                    self.cpu_power_count += 1;
                }
            }
            if let Some(w) = sensors.gpu_power_w {
                if w >= 0.5 {
                    self.gpu_power_sum += w;
                    self.gpu_power_count += 1;
                }
            }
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
            cpu_power_w: sensors.cpu_power_w.filter(|&w| w >= 0.5),
            gpu_usage: sensors.gpu_usage,
            gpu_temp: sensors.gpu_temp,
            gpu_clock_mhz: sensors.gpu_clock_mhz,
            gpu_power_w: sensors.gpu_power_w.filter(|&w| w >= 0.5),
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
            cpu_power_avg: if self.cpu_power_count > 0 {
                Some(self.cpu_power_sum / (self.cpu_power_count as f64))
            } else {
                None
            },
            gpu_power_avg: if self.gpu_power_count > 0 {
                Some(self.gpu_power_sum / (self.gpu_power_count as f64))
            } else {
                None
            },
            ram_max: self.ram_max,
            game_ram_max: self.game_ram_max,
            vram_max: self.vram_max,
        }
    }
}

/// Snapshot of live Lossless Scaling (LSFG) telemetry.
/// Only active when `LosslessScaling.exe` is running AND actively presenting scaled/generated frames.
#[derive(Debug, Clone, Default)]
pub struct LsfgSnapshot {
    pub active: bool,
    pub output_fps: Option<f64>,
    pub multiplier: Option<f64>,
    pub resolution: Option<String>,
}

/// Separate, zero-overhead-when-absent monitor for `LosslessScaling.exe`.
/// Spawns its own PresentMon ETW session (`IGT_PresentMon_LSFG`) lazily ONLY while
/// `LosslessScaling.exe` is detected running, and reads before/after window client rects
/// safely via Win32 `GetClientRect` (no DLL injection).
pub struct LosslessScalingMonitor {
    pid: Option<u32>,
    presentmon: Option<PresentMonHandle>,
    empty_ticks: u8,
    probe_tick_counter: u8,
    last_snapshot: LsfgSnapshot,
}

impl Default for LosslessScalingMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl LosslessScalingMonitor {
    pub fn new() -> Self {
        Self {
            pid: None,
            presentmon: None,
            empty_ticks: 0,
            probe_tick_counter: 0,
            last_snapshot: LsfgSnapshot::default(),
        }
    }

    pub fn shutdown(&mut self) {
        self.presentmon = None;
        self.pid = None;
        self.empty_ticks = 0;
        self.last_snapshot = LsfgSnapshot::default();
    }

    pub fn is_pid(&self, pid: u32) -> bool {
        self.pid == Some(pid)
    }

    /// Polls `LosslessScaling.exe` once per second during an active game session.
    /// When `LosslessScaling.exe` is not running, checks only every 2 ticks and keeps 0 sidecar overhead.
    pub fn tick(&mut self, game_pid: u32, game_base_fps: Option<f64>) -> LsfgSnapshot {
        // When not attached, only scan the process table every 2s to keep CPU overhead near zero.
        if self.pid.is_none() {
            self.probe_tick_counter = self.probe_tick_counter.wrapping_add(1);
            if self.probe_tick_counter.is_multiple_of(2) {
                return LsfgSnapshot::default();
            }
        }

        let Some(ls_pid) = find_process_pid_by_name("LosslessScaling.exe") else {
            if self.pid.is_some() || self.presentmon.is_some() {
                log::info!("LosslessScaling.exe exited; stopping LSFG PresentMon session");
                self.shutdown();
            }
            return LsfgSnapshot::default();
        };

        // Attach (or re-attach) PresentMon to LosslessScaling.exe using a dedicated ETW session
        let needs_spawn = self.pid != Some(ls_pid)
            || self
                .presentmon
                .as_ref()
                .map(|p| !p.is_alive())
                .unwrap_or(true);
        if needs_spawn {
            self.presentmon = None;
            self.pid = Some(ls_pid);
            self.empty_ticks = 0;
            self.presentmon = PresentMonHandle::try_spawn_pid_with_session(
                ls_pid,
                "IGT_PresentMon_LSFG",
                true,
            );
            if self.presentmon.is_some() {
                log::info!(
                    "LosslessScaling.exe detected (PID {}); attached IGT_PresentMon_LSFG",
                    ls_pid
                );
            }
        }

        let drain = self
            .presentmon
            .as_ref()
            .map(|pm| pm.drain_tick())
            .unwrap_or_default();

        // Require continuous presentation (>= 10 frames/sec) so an idle Lossless Scaling settings UI
        // doesn't falsely trigger the in-game LSFG HUD row.
        if drain.frametimes_ms.len() >= 10 {
            let total_ft: f64 = drain.frametimes_ms.iter().sum();
            let avg_ft = total_ft / (drain.frametimes_ms.len() as f64);
            let out_fps = if avg_ft > 0.0 { 1000.0 / avg_ft } else { 0.0 };

            if out_fps >= 15.0 {
                self.empty_ticks = 0;
                let multiplier = game_base_fps.and_then(|base| {
                    if base >= 5.0 && out_fps > base * 1.15 {
                        let m = ((out_fps / base) * 10.0).round() / 10.0;
                        Some(m.clamp(1.0, 20.0))
                    } else {
                        None
                    }
                });

                let game_size = get_largest_window_client_size_for_pid(game_pid);
                let ls_size = get_largest_window_client_size_for_pid(ls_pid)
                    .or_else(get_primary_screen_size);
                let resolution = match (game_size, ls_size) {
                    (Some(before), Some(after)) => Some(format_resolution_transition(before, after)),
                    (None, Some(after)) => Some(format_resolution_short(after.0, after.1)),
                    _ => None,
                };

                self.last_snapshot = LsfgSnapshot {
                    active: true,
                    output_fps: Some(out_fps),
                    multiplier,
                    resolution,
                };
                return self.last_snapshot.clone();
            }
        }

        // LosslessScaling.exe is open but not actively scaling/presenting frames.
        // Give a 2-tick grace window before hiding to prevent brief stutter flicker.
        self.empty_ticks = self.empty_ticks.saturating_add(1);
        if self.empty_ticks >= 3 {
            self.last_snapshot = LsfgSnapshot::default();
        }
        self.last_snapshot.clone()
    }
}

/// Industry-standard FPS summary calculation from raw frametimes (ms):
/// - `1% low` = `1000 / avg(slowest 1% of frametimes)`
/// - `0.1% low` = `1000 / avg(slowest 0.1% of frametimes)`
#[allow(clippy::type_complexity)]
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchmarkSamplePoint {
    t: i64,
    fps: Option<f64>,
    frametime_ms: Option<f64>,
    cpu_usage: Option<f64>,
    gpu_usage: Option<f64>,
    cpu_temp: Option<f64>,
    gpu_temp: Option<f64>,
    cpu_power_w: Option<f64>,
    gpu_power_w: Option<f64>,
    vram_mb: Option<f64>,
    game_ram_mb: Option<f64>,
    sys_ram_mb: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cpu_clock_mhz: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gpu_clock_mhz: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gpu_busy_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    display_latency_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base_fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lsfg_output_fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk_read_mb_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk_write_mb_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk_active_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk_response_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk_temp: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    net_down_kb_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    net_up_kb_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ram_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cpu_per_core_usage: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cpu_core_topology: Option<Vec<Vec<usize>>>,
}

/// Dedicated Reviewer Benchmark Recorder triggered via `Ctrl+Shift+B`.
pub struct BenchmarkCapture {
    pub target_duration_s: i64,
    pub elapsed_s: i64,
    game_id: String,
    game_name: String,
    started_at: String,
    resolution: Option<String>,
    cpu_name: Option<String>,
    gpu_name: Option<String>,
    ram_label: Option<String>,
    cpu_core_topology: Vec<Vec<usize>>,
    graphics_api: Option<String>,
    framegen_tech: Option<String>,
    base_fps_sum: f64,
    base_fps_count: u64,
    lsfg_resolution: Option<String>,
    frametimes_ms: Vec<f64>,
    per_sec_fps: Vec<f64>,
    samples: Vec<BenchmarkSamplePoint>,
    cpu_temp_sum: f64,
    cpu_temp_count: u64,
    cpu_temp_max: Option<f64>,
    gpu_temp_sum: f64,
    gpu_temp_count: u64,
    gpu_temp_max: Option<f64>,
    cpu_power_sum: f64,
    cpu_power_count: u64,
    gpu_power_sum: f64,
    gpu_power_count: u64,
    vram_max_mb: Option<f64>,
    game_ram_max_mb: Option<f64>,
    sys_ram_max_mb: Option<f64>,
}

impl BenchmarkCapture {
    pub fn start(
        game_id: String,
        game_name: String,
        resolution: Option<String>,
        cpu_name: Option<String>,
        gpu_name: Option<String>,
        target_duration_s: i64,
    ) -> Self {
        Self {
            target_duration_s: target_duration_s.max(5),
            elapsed_s: 0,
            game_id,
            game_name,
            started_at: Utc::now().to_rfc3339(),
            resolution,
            cpu_name,
            gpu_name,
            ram_label: None,
            cpu_core_topology: Vec::new(),
            graphics_api: None,
            framegen_tech: None,
            base_fps_sum: 0.0,
            base_fps_count: 0,
            lsfg_resolution: None,
            frametimes_ms: Vec::with_capacity(16_384),
            per_sec_fps: Vec::with_capacity(64),
            samples: Vec::with_capacity(64),
            cpu_temp_sum: 0.0,
            cpu_temp_count: 0,
            cpu_temp_max: None,
            gpu_temp_sum: 0.0,
            gpu_temp_count: 0,
            gpu_temp_max: None,
            cpu_power_sum: 0.0,
            cpu_power_count: 0,
            gpu_power_sum: 0.0,
            gpu_power_count: 0,
            vram_max_mb: None,
            game_ram_max_mb: None,
            sys_ram_max_mb: None,
        }
    }

    pub fn with_ram_label(mut self, ram_label: Option<String>) -> Self {
        self.ram_label = ram_label.filter(|s| !s.trim().is_empty());
        self
    }

    pub fn with_cpu_topology(mut self, topology: Vec<Vec<usize>>) -> Self {
        self.cpu_core_topology = topology;
        self
    }

    #[allow(clippy::too_many_arguments)]
    pub fn push_tick(
        &mut self,
        delta_s: i64,
        frametimes: &[f64],
        fps: Option<f64>,
        api: Option<String>,
        framegen_tech: Option<String>,
        base_fps: Option<f64>,
        lsfg_output_fps: Option<f64>,
        lsfg_resolution: Option<String>,
        gpu_busy_ms: Option<f64>,
        display_latency_ms: Option<f64>,
        sensors: &SensorReading,
    ) {
        self.elapsed_s += delta_s;
        if self.graphics_api.is_none() {
            self.graphics_api = api;
        }
        if let Some(tech) = framegen_tech {
            self.framegen_tech = Some(tech);
        }
        if let Some(bf) = base_fps {
            if bf > 0.0 {
                self.base_fps_sum += bf;
                self.base_fps_count += 1;
            }
        }
        if let Some(res) = lsfg_resolution {
            self.lsfg_resolution = Some(res);
        }
        if !frametimes.is_empty() && self.frametimes_ms.len() < MAX_STORED_FRAMETIMES {
            self.frametimes_ms.extend_from_slice(frametimes);
        }
        // Only record real measured PresentMon ticks into benchmark min/max aggregates
        if let Some(f) = fps.filter(|_| !frametimes.is_empty()) {
            self.per_sec_fps.push(f);
        }
        let avg_ft = if !frametimes.is_empty() {
            Some(frametimes.iter().sum::<f64>() / frametimes.len() as f64)
        } else {
            fps.filter(|&f| f > 0.0).map(|f| 1000.0 / f)
        };
        if self.samples.len() < 600 {
            let r1 = |v: Option<f64>| v.map(|x| (x * 10.0).round() / 10.0);
            let is_first = self.samples.is_empty();
            let disk_label = if is_first
                && (sensors.disk_drive.is_some() || sensors.disk_media_type.is_some())
            {
                Some(crate::sensors::format_disk_label(
                    sensors.disk_drive.as_deref(),
                    sensors.disk_media_type.as_deref(),
                ))
            } else {
                None
            };
            self.samples.push(BenchmarkSamplePoint {
                t: self.elapsed_s,
                fps: r1(fps),
                frametime_ms: r1(avg_ft),
                cpu_usage: r1(sensors.cpu_usage),
                gpu_usage: r1(sensors.gpu_usage),
                cpu_temp: r1(sensors.cpu_temp),
                gpu_temp: r1(sensors.gpu_temp),
                cpu_power_w: r1(sensors.cpu_power_w.filter(|&w| w >= 0.5)),
                gpu_power_w: r1(sensors.gpu_power_w.filter(|&w| w >= 0.5)),
                vram_mb: sensors.vram_used_mb.map(|x| x.round()),
                game_ram_mb: sensors.game_ram_used_mb.map(|x| x.round()),
                sys_ram_mb: sensors.ram_used_mb.map(|x| x.round()),
                cpu_clock_mhz: sensors.cpu_clock_mhz.map(|x| x.round()),
                gpu_clock_mhz: sensors.gpu_clock_mhz.map(|x| x.round()),
                gpu_busy_ms: r1(gpu_busy_ms),
                display_latency_ms: r1(display_latency_ms),
                base_fps: r1(base_fps),
                lsfg_output_fps: r1(lsfg_output_fps),
                disk_read_mb_s: r1(sensors.disk_read_mb_s),
                disk_write_mb_s: r1(sensors.disk_write_mb_s),
                disk_active_pct: r1(sensors.disk_active_pct),
                disk_response_ms: r1(sensors.disk_response_ms),
                disk_temp: r1(sensors.disk_temp),
                net_down_kb_s: r1(sensors.net_down_kb_s),
                net_up_kb_s: r1(sensors.net_up_kb_s),
                ram_label: if is_first { self.ram_label.clone() } else { None },
                disk_label,
                cpu_per_core_usage: if sensors.cpu_per_core_usage.is_empty() {
                    None
                } else {
                    Some(sensors.cpu_per_core_usage.clone())
                },
                cpu_core_topology: if is_first && !self.cpu_core_topology.is_empty() {
                    Some(self.cpu_core_topology.clone())
                } else {
                    None
                },
            });
        }
        if let Some(t) = sensors.cpu_temp {
            self.cpu_temp_sum += t;
            self.cpu_temp_count += 1;
            update_max(&mut self.cpu_temp_max, Some(t));
        }
        if let Some(t) = sensors.gpu_temp {
            self.gpu_temp_sum += t;
            self.gpu_temp_count += 1;
            update_max(&mut self.gpu_temp_max, Some(t));
        }
        if let Some(w) = sensors.cpu_power_w {
            if w >= 0.5 {
                self.cpu_power_sum += w;
                self.cpu_power_count += 1;
            }
        }
        if let Some(w) = sensors.gpu_power_w {
            if w >= 0.5 {
                self.gpu_power_sum += w;
                self.gpu_power_count += 1;
            }
        }
        update_max(&mut self.vram_max_mb, sensors.vram_used_mb);
        update_max(&mut self.game_ram_max_mb, sensors.game_ram_used_mb);
        update_max(&mut self.sys_ram_max_mb, sensors.ram_used_mb);
    }

    pub fn remaining_s(&self) -> i64 {
        (self.target_duration_s - self.elapsed_s).max(0)
    }

    pub fn is_complete(&self) -> bool {
        self.elapsed_s >= self.target_duration_s
    }

    pub fn finish(self, video_path: Option<String>) -> BenchmarkRecord {
        let (fps_avg, fps_min, fps_max, fps_low1, fps_low01) =
            compute_fps_stats(&self.frametimes_ms, &self.per_sec_fps);
        let frametime_avg_ms = if !self.frametimes_ms.is_empty() {
            Some(self.frametimes_ms.iter().sum::<f64>() / self.frametimes_ms.len() as f64)
        } else {
            fps_avg.and_then(|f| if f > 0.0 { Some(1000.0 / f) } else { None })
        };
        let samples_json = if self.samples.is_empty() {
            None
        } else {
            serde_json::to_string(&self.samples).ok()
        };

        BenchmarkRecord {
            id: uuid::Uuid::new_v4().to_string(),
            game_id: self.game_id,
            game_name: self.game_name,
            started_at: self.started_at,
            duration_s: self.elapsed_s.max(1),
            graphics_api: self.graphics_api,
            resolution: self.resolution,
            cpu_name: self.cpu_name,
            gpu_name: self.gpu_name,
            fps_avg,
            fps_min,
            fps_max,
            fps_low1,
            fps_low01,
            frametime_avg_ms,
            cpu_temp_avg: if self.cpu_temp_count > 0 {
                Some(self.cpu_temp_sum / self.cpu_temp_count as f64)
            } else {
                None
            },
            cpu_temp_max: self.cpu_temp_max,
            gpu_temp_avg: if self.gpu_temp_count > 0 {
                Some(self.gpu_temp_sum / self.gpu_temp_count as f64)
            } else {
                None
            },
            gpu_temp_max: self.gpu_temp_max,
            cpu_power_avg: if self.cpu_power_count > 0 {
                Some(self.cpu_power_sum / self.cpu_power_count as f64)
            } else {
                None
            },
            gpu_power_avg: if self.gpu_power_count > 0 {
                Some(self.gpu_power_sum / self.gpu_power_count as f64)
            } else {
                None
            },
            vram_max_mb: self.vram_max_mb,
            game_ram_max_mb: self.game_ram_max_mb,
            sys_ram_max_mb: self.sys_ram_max_mb,
            framegen_tech: self.framegen_tech,
            base_fps_avg: if self.base_fps_count > 0 {
                Some(self.base_fps_sum / self.base_fps_count as f64)
            } else {
                None
            },
            lsfg_resolution: self.lsfg_resolution,
            samples_json,
            video_path,
            label: None,
        }
    }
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
        let mut rec = SessionRecorder::with_presentmon("s1".into(), 42, None, None, None);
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
        assert!((rec.rolling_low01_fps().unwrap() - 50.0).abs() < 0.1);
    }

    #[test]
    fn benchmark_capture_computes_fps_thermals_and_power() {
        let mut bench = BenchmarkCapture::start(
            "g1".into(),
            "ForHonor".into(),
            Some("1920x1080".into()),
            Some("i5-12400".into()),
            Some("RTX 4060".into()),
            60,
        )
        .with_cpu_topology(vec![vec![0, 1], vec![2, 3]]);
        let s = SensorReading {
            cpu_per_core_usage: vec![34, 14, 41, 10],
            cpu_temp: Some(68.0),
            gpu_temp: Some(72.0),
            cpu_power_w: Some(45.0),
            gpu_power_w: Some(135.0),
            vram_used_mb: Some(4371.0),
            game_ram_used_mb: Some(3350.0),
            ..Default::default()
        };

        let fts = vec![10.0; 99];
        bench.push_tick(
            1,
            &fts,
            Some(100.0),
            Some("D3D12".into()),
            Some("DLSS".into()),
            Some(50.0),
            None,
            None,
            Some(8.5),
            Some(12.2),
            &s,
        );
        bench.push_tick(
            1,
            &[25.0],
            Some(40.0),
            Some("D3D12".into()),
            Some("DLSS".into()),
            Some(20.0),
            None,
            None,
            Some(20.0),
            Some(28.0),
            &s,
        );
        assert_eq!(bench.remaining_s(), 58);

        let rec = bench.finish(None);
        assert_eq!(rec.game_name, "ForHonor");
        let sj = rec.samples_json.as_deref().expect("samples_json expected");
        assert!(sj.contains("\"cpuPerCoreUsage\":[34,14,41,10]"));
        assert!(sj.contains("\"cpuCoreTopology\":[[0,1],[2,3]]"));
        assert_eq!(rec.graphics_api.as_deref(), Some("D3D12"));
        assert_eq!(rec.framegen_tech.as_deref(), Some("DLSS"));
        assert!((rec.base_fps_avg.unwrap() - 35.0).abs() < 0.01);
        assert_eq!(rec.lsfg_resolution, None);
        assert!((rec.fps_low1.unwrap() - 40.0).abs() < 0.1);
        assert!((rec.fps_low01.unwrap() - 40.0).abs() < 0.1);
        assert_eq!(rec.cpu_temp_max, Some(68.0));
        assert_eq!(rec.gpu_temp_max, Some(72.0));
        assert_eq!(rec.cpu_power_avg, Some(45.0));
        assert_eq!(rec.gpu_power_avg, Some(135.0));
        assert_eq!(rec.vram_max_mb, Some(4371.0));
    }

    #[test]
    fn classifies_presentmon_frame_type_and_formats_resolution() {
        assert_eq!(classify_frame_type("Application"), (false, None));
        assert_eq!(classify_frame_type("Unspecified"), (false, None));
        assert_eq!(classify_frame_type("NotSet"), (false, None));
        assert_eq!(classify_frame_type("Repeated"), (false, None));
        assert_eq!(classify_frame_type(""), (false, None));
        assert_eq!(classify_frame_type("AMD_AFMF"), (true, Some("AFMF")));
        assert_eq!(classify_frame_type("NVIDIA_DLSS"), (true, Some("DLSS")));
        assert_eq!(classify_frame_type("Intel_XeSS"), (true, Some("XeSS")));
        assert_eq!(classify_frame_type("AMD_FSR"), (true, Some("FSR")));
        assert_eq!(classify_frame_type("Generated"), (true, None));

        assert_eq!(
            format_resolution_transition((1280, 720), (1920, 1080)),
            "720p→1080p"
        );
        assert_eq!(
            format_resolution_transition((1920, 1080), (1920, 1080)),
            "1080p"
        );
        assert_eq!(
            format_resolution_transition((2560, 1080), (3440, 1440)),
            "2560x1080→3440x1440"
        );
    }

    #[test]
    fn detects_graphics_api_from_exe_bytes() {
        assert_eq!(
            detect_graphics_api_from_pe_bytes(b"header\0d3d11.dll\0d3d9.dll\0").as_deref(),
            Some("D3D11")
        );
        assert_eq!(
            detect_graphics_api_from_pe_bytes(b"header\0D3D12.DLL\0d3d11.dll\0").as_deref(),
            Some("D3D12")
        );
        assert_eq!(
            detect_graphics_api_from_pe_bytes(b"header\0vulkan-1.dll\0").as_deref(),
            Some("Vulkan")
        );
        // Verify against real For Honor binary if installed on this machine
        let fh = r"C:\Games\ForHonor\forhonor.exe";
        if std::path::Path::new(fh).exists() {
            assert_eq!(
                detect_graphics_api_from_exe_file(fh).as_deref(),
                Some("D3D11")
            );
        }
    }

    #[test]
    fn holds_single_tick_etw_jitter_but_clears_on_real_pause() {
        let mut rec = SessionRecorder::with_presentmon("s1".into(), 42, None, None, None);
        let sensors = SensorReading::default();

        // 1. Active rendering tick: 100 FPS (10ms frametime), GPU busy 8.5ms, Latency 15.0ms
        let active = PresentMonTickDrain {
            frametimes_ms: vec![10.0; 60],
            app_frames: 60,
            gen_frames: 0,
            fg_hint: None,
            gpu_busy_sum_ms: 8.5 * 60.0,
            gpu_busy_count: 60,
            display_latency_sum_ms: 15.0 * 60.0,
            display_latency_count: 60,
        };
        let (fps1, ft1) = rec.tick_with_drain(active, &sensors, false);
        assert!((fps1.unwrap() - 100.0).abs() < 0.01);
        assert!((ft1.unwrap() - 10.0).abs() < 0.01);
        assert_eq!(rec.gpu_busy_ms(), Some(8.5));
        assert_eq!(rec.fps_samples.len(), 1);

        // 2. Single empty tick (ETW/pipe delivery jitter): holds over cleanly without polluting fps_samples
        let (fps2, ft2) = rec.tick_with_drain(PresentMonTickDrain::default(), &sensors, false);
        assert!((fps2.unwrap() - 100.0).abs() < 0.01);
        assert!((ft2.unwrap() - 10.0).abs() < 0.01);
        assert_eq!(rec.gpu_busy_ms(), Some(8.5));
        assert_eq!(rec.display_latency_ms(), Some(15.0));
        assert_eq!(rec.consecutive_empty_ticks(), 1);
        assert_eq!(rec.fps_samples.len(), 1);

        // 3. Second consecutive empty tick (real loading screen / Alt-Tab): clears honestly to None
        let (fps3, ft3) = rec.tick_with_drain(PresentMonTickDrain::default(), &sensors, false);
        assert_eq!(fps3, None);
        assert_eq!(ft3, None);
        assert_eq!(rec.gpu_busy_ms(), None);
        assert_eq!(rec.display_latency_ms(), None);
        assert_eq!(rec.consecutive_empty_ticks(), 2);
    }
}
