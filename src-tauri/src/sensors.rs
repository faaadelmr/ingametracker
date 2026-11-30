use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{CpuRefreshKind, MemoryRefreshKind, RefreshKind, System};

#[cfg(windows)]
pub const SENSOR_PIPE_PATH: &str = r"\\.\pipe\IGT_Sensor_Pipe";

/// Hard upper bound per JSON telemetry line from Named Pipe or child stdout (real lines are < 512 bytes).
/// Prevents unbounded RAM allocation if a rogue process squats on the pipe and streams without newlines.
const MAX_SENSOR_LINE_BYTES: usize = 16 * 1024;

/// Reads a single newline-delimited UTF-8 line capped at `max_bytes`.
/// Returns `Ok(None)` on EOF and `Err(())` on IO error or oversized line (prompting disconnect).
fn read_line_bounded<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> Result<Option<String>, ()> {
    buf.clear();
    let mut limited = reader.by_ref().take((max_bytes as u64) + 1);
    let n = limited.read_until(b'\n', buf).map_err(|_| ())?;
    if n == 0 {
        return Ok(None);
    }
    if buf.len() > max_bytes {
        return Err(());
    }
    while matches!(buf.last(), Some(b'\n' | b'\r')) {
        buf.pop();
    }
    String::from_utf8(buf.clone()).map(Some).map_err(|_| ())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SensorReading {
    pub cpu_usage: Option<f64>,
    pub cpu_temp: Option<f64>,
    pub cpu_clock_mhz: Option<f64>,
    pub cpu_power_w: Option<f64>,
    #[serde(default)]
    pub cpu_per_core_usage: Vec<u8>,
    pub gpu_usage: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub gpu_clock_mhz: Option<f64>,
    pub gpu_power_w: Option<f64>,
    pub vram_used_mb: Option<f64>,
    pub ram_used_mb: Option<f64>,
    pub game_ram_used_mb: Option<f64>,
}

/// Runtime NVML loader (`nvml.dll` ships with NVIDIA drivers, works without admin).
#[cfg(windows)]
mod nvml {
    use std::ffi::c_void;
    use windows::core::{s, w};
    use windows::Win32::Foundation::{FreeLibrary, HMODULE};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    #[repr(C)]
    #[derive(Default)]
    struct NvmlUtilization {
        gpu: u32,
        memory: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct NvmlMemory {
        total: u64,
        free: u64,
        used: u64,
    }

    type FnInit = unsafe extern "C" fn() -> i32;
    type FnShutdown = unsafe extern "C" fn() -> i32;
    type FnGetHandle = unsafe extern "C" fn(u32, *mut *mut c_void) -> i32;
    type FnGetUtil = unsafe extern "C" fn(*mut c_void, *mut NvmlUtilization) -> i32;
    type FnGetTemp = unsafe extern "C" fn(*mut c_void, u32, *mut u32) -> i32;
    type FnGetMem = unsafe extern "C" fn(*mut c_void, *mut NvmlMemory) -> i32;
    type FnGetClock = unsafe extern "C" fn(*mut c_void, u32, *mut u32) -> i32;
    type FnGetPower = unsafe extern "C" fn(*mut c_void, *mut u32) -> i32;

    pub struct NvmlReader {
        module: HMODULE,
        device: *mut c_void,
        fn_shutdown: FnShutdown,
        fn_get_util: FnGetUtil,
        fn_get_temp: FnGetTemp,
        fn_get_mem: FnGetMem,
        fn_get_clock: Option<FnGetClock>,
        fn_get_power: Option<FnGetPower>,
    }

    // Safety: NvmlReader is only accessed from a single owner behind Mutex or single thread
    unsafe impl Send for NvmlReader {}

    impl NvmlReader {
        pub fn try_init() -> Option<Self> {
            unsafe {
                let module = LoadLibraryW(w!("nvml.dll")).ok()?;
                let init: FnInit = std::mem::transmute(
                    GetProcAddress(module, s!("nvmlInit_v2"))
                        .or_else(|| GetProcAddress(module, s!("nvmlInit")))?,
                );
                let shutdown: FnShutdown =
                    std::mem::transmute(GetProcAddress(module, s!("nvmlShutdown"))?);
                let get_handle: FnGetHandle = std::mem::transmute(
                    GetProcAddress(module, s!("nvmlDeviceGetHandleByIndex_v2"))
                        .or_else(|| GetProcAddress(module, s!("nvmlDeviceGetHandleByIndex")))?,
                );
                let get_util: FnGetUtil = std::mem::transmute(GetProcAddress(
                    module,
                    s!("nvmlDeviceGetUtilizationRates"),
                )?);
                let get_temp: FnGetTemp = std::mem::transmute(GetProcAddress(
                    module,
                    s!("nvmlDeviceGetTemperature"),
                )?);
                let get_mem: FnGetMem = std::mem::transmute(GetProcAddress(
                    module,
                    s!("nvmlDeviceGetMemoryInfo"),
                )?);
                let get_clock: Option<FnGetClock> = GetProcAddress(
                    module,
                    s!("nvmlDeviceGetClockInfo"),
                )
                .map(|f| std::mem::transmute(f));
                let get_power: Option<FnGetPower> = GetProcAddress(
                    module,
                    s!("nvmlDeviceGetPowerUsage"),
                )
                .map(|f| std::mem::transmute(f));

                if init() != 0 {
                    let _ = FreeLibrary(module);
                    return None;
                }

                let mut device: *mut c_void = std::ptr::null_mut();
                if get_handle(0, &mut device) != 0 || device.is_null() {
                    shutdown();
                    let _ = FreeLibrary(module);
                    return None;
                }

                Some(Self {
                    module,
                    device,
                    fn_shutdown: shutdown,
                    fn_get_util: get_util,
                    fn_get_temp: get_temp,
                    fn_get_mem: get_mem,
                    fn_get_clock: get_clock,
                    fn_get_power: get_power,
                })
            }
        }

        #[allow(clippy::type_complexity)]
        pub fn sample(&self) -> (Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>) {
            unsafe {
                let mut util = NvmlUtilization::default();
                let gpu_usage = if (self.fn_get_util)(self.device, &mut util) == 0 {
                    Some(f64::from(util.gpu))
                } else {
                    None
                };

                let mut temp: u32 = 0;
                // 0 = NVML_TEMPERATURE_GPU
                let gpu_temp = if (self.fn_get_temp)(self.device, 0, &mut temp) == 0 {
                    Some(f64::from(temp))
                } else {
                    None
                };

                let mut mem = NvmlMemory::default();
                let vram_used_mb = if (self.fn_get_mem)(self.device, &mut mem) == 0 {
                    Some((mem.used as f64) / (1024.0 * 1024.0))
                } else {
                    None
                };

                // 0 = NVML_CLOCK_GRAPHICS
                let gpu_clock_mhz = self.fn_get_clock.and_then(|f| {
                    let mut mhz: u32 = 0;
                    if f(self.device, 0, &mut mhz) == 0 && mhz > 0 {
                        Some(f64::from(mhz))
                    } else {
                        None
                    }
                });

                // Returns power usage in milliwatts -> convert to Watts
                let gpu_power_w = self.fn_get_power.and_then(|f| {
                    let mut mw: u32 = 0;
                    if f(self.device, &mut mw) == 0 && mw > 0 {
                        Some(f64::from(mw) / 1000.0)
                    } else {
                        None
                    }
                });

                (gpu_usage, gpu_temp, vram_used_mb, gpu_clock_mhz, gpu_power_w)
            }
        }
    }

    impl Drop for NvmlReader {
        fn drop(&mut self) {
            unsafe {
                (self.fn_shutdown)();
                let _ = FreeLibrary(self.module);
            }
        }
    }
}

/// Read-only Named Pipe client connecting to the optional elevated `igt-sensor.exe --pipe` helper.
struct PipeSensor {
    latest: Arc<Mutex<SensorReading>>,
    connected: Arc<AtomicBool>,
}

impl PipeSensor {
    #[cfg(windows)]
    fn try_connect() -> Option<Self> {
        let file = std::fs::OpenOptions::new()
            .read(true)
            .open(SENSOR_PIPE_PATH)
            .ok()?;

        let latest = Arc::new(Mutex::new(SensorReading::default()));
        let latest_clone = Arc::clone(&latest);
        let connected = Arc::new(AtomicBool::new(true));
        let connected_clone = Arc::clone(&connected);

        std::thread::Builder::new()
            .name("igt-sensor-pipe-reader".to_string())
            .spawn(move || {
                let mut reader = BufReader::new(file);
                let mut line_buf = Vec::with_capacity(512);
                while let Ok(Some(line)) =
                    read_line_bounded(&mut reader, &mut line_buf, MAX_SENSOR_LINE_BYTES)
                {
                    if let Ok(parsed) = serde_json::from_str::<SensorReading>(&line) {
                        if let Ok(mut guard) = latest_clone.lock() {
                            *guard = parsed;
                        }
                    }
                }
                connected_clone.store(false, Ordering::Release);
            })
            .ok()?;

        log::info!("Connected to elevated sensor Named Pipe ({})", SENSOR_PIPE_PATH);
        Some(Self { latest, connected })
    }

    #[cfg(not(windows))]
    fn try_connect() -> Option<Self> {
        None
    }

    fn is_connected(&self) -> bool {
        self.connected.load(Ordering::Acquire)
    }

    fn read(&self) -> SensorReading {
        self.latest
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}

/// Optional external C# LibreHardwareMonitor sidecar (`igt-sensor.exe`)
/// streaming one JSON `SensorReading` per line to stdout (fallback when pipe helper is not enabled).
struct SidecarSensor {
    child: Child,
    latest: Arc<Mutex<SensorReading>>,
}

impl SidecarSensor {
    fn try_spawn() -> Option<Self> {
        let exe_path = find_sidecar_binary("igt-sensor.exe")?;
        #[cfg(windows)]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let mut c = Command::new(&exe_path);
            c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            c
        };
        #[cfg(not(windows))]
        let mut cmd = Command::new(&exe_path);

        let mut child = cmd
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;

        let stdout = child.stdout.take()?;
        let latest = Arc::new(Mutex::new(SensorReading::default()));
        let latest_clone = Arc::clone(&latest);

        std::thread::Builder::new()
            .name("igt-sensor-reader".to_string())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line_buf = Vec::with_capacity(512);
                while let Ok(Some(line)) =
                    read_line_bounded(&mut reader, &mut line_buf, MAX_SENSOR_LINE_BYTES)
                {
                    if let Ok(parsed) = serde_json::from_str::<SensorReading>(&line) {
                        if let Ok(mut guard) = latest_clone.lock() {
                            *guard = parsed;
                        }
                    }
                }
            })
            .ok()?;

        Some(Self { child, latest })
    }

    fn read(&self) -> SensorReading {
        self.latest
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}

impl Drop for SidecarSensor {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn find_sidecar_binary(name: &str) -> Option<PathBuf> {
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let direct = dir.join(name);
            if direct.exists() {
                return Some(direct);
            }
            let in_bin = dir.join("binaries").join(name);
            if in_bin.exists() {
                return Some(in_bin);
            }
        }
    }

    // Check %LOCALAPPDATA%\IGT\bin\<name>
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app_data)
            .join("ingametracker")
            .join("bin")
            .join(name);
        if p.exists() {
            return Some(p);
        }
    }

    None
}

/// Zero-admin Windows PDH fallback for 3D GPU utilization (works on Intel HD/UHD/Iris/Arc, AMD, and NVIDIA).
#[cfg(windows)]
mod pdh_gpu {
    use windows::core::w;
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
        PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
        PDH_MORE_DATA,
    };

    pub struct PdhGpuReader {
        query: PDH_HQUERY,
        counter: PDH_HCOUNTER,
    }

    unsafe impl Send for PdhGpuReader {}

    impl PdhGpuReader {
        pub fn try_init() -> Option<Self> {
            unsafe {
                let mut query = PDH_HQUERY::default();
                if PdhOpenQueryW(None, 0, &mut query) != 0 {
                    return None;
                }
                let mut counter = PDH_HCOUNTER::default();
                let status = PdhAddEnglishCounterW(
                    query,
                    w!(r"\GPU Engine(*engtype_3D)\Utilization Percentage"),
                    0,
                    &mut counter,
                );
                if status != 0 {
                    let _ = PdhCloseQuery(query);
                    return None;
                }
                // Prime the first sample (PDH rate counters require 2 collections)
                let _ = PdhCollectQueryData(query);
                Some(Self { query, counter })
            }
        }

        pub fn sample(&self) -> Option<f64> {
            unsafe {
                if PdhCollectQueryData(self.query) != 0 {
                    return None;
                }
                let mut buf_size: u32 = 0;
                let mut item_count: u32 = 0;
                let status = PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut buf_size,
                    &mut item_count,
                    None,
                );
                if status != PDH_MORE_DATA || buf_size == 0 || item_count == 0 {
                    return None;
                }
                let elem_size = std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
                let cap = (buf_size as usize).div_ceil(elem_size);
                let mut buf: Vec<PDH_FMT_COUNTERVALUE_ITEM_W> = vec![std::mem::zeroed(); cap];
                let status2 = PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut buf_size,
                    &mut item_count,
                    Some(buf.as_mut_ptr()),
                );
                if status2 != 0 {
                    return None;
                }
                let mut sum = 0.0_f64;
                for item in buf.iter().take(item_count as usize) {
                    if item.FmtValue.CStatus == 0 {
                        let v = item.FmtValue.Anonymous.doubleValue;
                        if v.is_finite() && v > 0.0 {
                            sum += v;
                        }
                    }
                }
                Some(sum.clamp(0.0, 100.0))
            }
        }
    }

    impl Drop for PdhGpuReader {
        fn drop(&mut self) {
            unsafe {
                let _ = PdhCloseQuery(self.query);
            }
        }
    }
}

pub struct SensorHub {
    sys: System,
    last_cpu_refresh: Instant,
    last_pipe_probe: Instant,
    sidecar_enabled: bool,
    #[cfg(windows)]
    nvml: Option<nvml::NvmlReader>,
    #[cfg(windows)]
    pdh_gpu: Option<pdh_gpu::PdhGpuReader>,
    pipe: Option<PipeSensor>,
    sidecar: Option<SidecarSensor>,
}

impl SensorHub {
    pub fn new_with_sidecar(sidecar_enabled: bool) -> Self {
        let sys = System::new_with_specifics(
            RefreshKind::nothing()
                .with_cpu(CpuRefreshKind::nothing().with_cpu_usage().with_frequency())
                .with_memory(MemoryRefreshKind::nothing().with_ram()),
        );
        #[cfg(windows)]
        let nvml = nvml::NvmlReader::try_init();
        #[cfg(windows)]
        let pdh_gpu = pdh_gpu::PdhGpuReader::try_init();

        // Prefer elevated background Named Pipe helper if running; otherwise spawn local child sidecar
        let (pipe, sidecar) = if sidecar_enabled {
            let p = PipeSensor::try_connect();
            let sc = if p.is_some() {
                None
            } else {
                SidecarSensor::try_spawn()
            };
            (p, sc)
        } else {
            (None, None)
        };

        Self {
            sys,
            last_cpu_refresh: Instant::now() - Duration::from_secs(1),
            last_pipe_probe: Instant::now(),
            sidecar_enabled,
            #[cfg(windows)]
            nvml,
            #[cfg(windows)]
            pdh_gpu,
            pipe,
            sidecar,
        }
    }

    pub fn is_sidecar_enabled(&self) -> bool {
        self.sidecar_enabled
    }

    pub fn set_sidecar_enabled(&mut self, enabled: bool) {
        self.set_sidecar_enabled_with_spawn(enabled, true);
    }

    pub fn set_sidecar_enabled_with_spawn(
        &mut self,
        enabled: bool,
        spawn_fallback_immediately: bool,
    ) {
        self.sidecar_enabled = enabled;
        if !enabled {
            self.shutdown();
        } else if !self.try_reconnect_pipe()
            && spawn_fallback_immediately
            && !self.is_local_sidecar_running()
        {
            self.sidecar = SidecarSensor::try_spawn();
        }
    }

    pub fn is_local_sidecar_running(&mut self) -> bool {
        if let Some(ref mut sc) = self.sidecar {
            match sc.child.try_wait() {
                Ok(None) => return true,
                _ => {
                    self.sidecar = None;
                    return false;
                }
            }
        }
        false
    }

    pub fn has_nvml(&self) -> bool {
        #[cfg(windows)]
        {
            self.nvml.is_some()
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    pub fn is_pipe_connected(&self) -> bool {
        self.pipe
            .as_ref()
            .map(|p| p.is_connected())
            .unwrap_or(false)
    }

    pub fn try_reconnect_pipe(&mut self) -> bool {
        if !self.sidecar_enabled {
            return false;
        }
        if self.is_pipe_connected() {
            return true;
        }
        self.pipe = None;
        if let Some(p) = PipeSensor::try_connect() {
            // Stop redundant non-admin child sidecar once connected to elevated pipe
            self.sidecar = None;
            self.pipe = Some(p);
            return true;
        }
        false
    }

    pub fn has_sidecar(&mut self) -> bool {
        if !self.sidecar_enabled {
            return false;
        }
        if self.is_pipe_connected() {
            return true;
        }
        if self.try_reconnect_pipe() {
            return true;
        }
        if !self.is_local_sidecar_running() {
            self.sidecar = SidecarSensor::try_spawn();
        }
        self.sidecar.is_some()
    }

    pub fn shutdown(&mut self) {
        self.pipe = None;
        self.sidecar = None;
    }

    pub fn sample(&mut self) -> SensorReading {
        // Debounce CPU refresh (>= 500ms) to avoid sysinfo's 100%-spike bug when polled concurrently
        if self.last_cpu_refresh.elapsed() >= Duration::from_millis(500) {
            self.sys.refresh_cpu_usage();
            self.sys.refresh_cpu_frequency();
            self.last_cpu_refresh = Instant::now();
        }
        self.sys.refresh_memory();

        let cpu_usage = Some(f64::from(self.sys.global_cpu_usage()));
        let cpu_per_core_usage: Vec<u8> = self
            .sys
            .cpus()
            .iter()
            .map(|c| c.cpu_usage().round().clamp(0.0, 100.0) as u8)
            .collect();
        let cpu_freq = {
            let cpus = self.sys.cpus();
            if cpus.is_empty() {
                None
            } else {
                let sum: u64 = cpus.iter().map(|c| c.frequency()).sum();
                let avg = (sum as f64) / (cpus.len() as f64);
                if avg > 0.0 {
                    Some(avg)
                } else {
                    None
                }
            }
        };
        let ram_used_mb = Some((self.sys.used_memory() as f64) / (1024.0 * 1024.0));

        let mut reading = SensorReading {
            cpu_usage,
            cpu_temp: None,
            cpu_clock_mhz: cpu_freq,
            cpu_power_w: None,
            cpu_per_core_usage,
            gpu_usage: None,
            gpu_temp: None,
            gpu_clock_mhz: None,
            gpu_power_w: None,
            vram_used_mb: None,
            ram_used_mb,
            game_ram_used_mb: None,
        };

        // Fill GPU metrics from NVML (zero-admin NVIDIA)
        #[cfg(windows)]
        if let Some(ref nv) = self.nvml {
            let (usage, temp, vram, clock, power) = nv.sample();
            reading.gpu_usage = usage;
            reading.gpu_temp = temp;
            reading.vram_used_mb = vram;
            reading.gpu_clock_mhz = clock;
            reading.gpu_power_w = power;
        }

        // Optional LibreHardwareMonitor telemetry (disabled cleanly when user turns off CPU sensor helper)
        if self.sidecar_enabled {
            // If elevated pipe disconnected, drop it and fall back; otherwise periodically probe for newly started pipe
            if self.pipe.is_some() && !self.is_pipe_connected() {
                self.pipe = None;
                if self.sidecar.is_none() {
                    self.sidecar = SidecarSensor::try_spawn();
                }
            } else if self.pipe.is_none() && self.last_pipe_probe.elapsed() >= Duration::from_secs(5)
            {
                self.last_pipe_probe = Instant::now();
                self.try_reconnect_pipe();
            }

            // Merge LibreHardwareMonitor data (prefer elevated Named Pipe, else local child sidecar)
            let ext_opt = if let Some(ref p) = self.pipe {
                Some(p.read())
            } else {
                self.sidecar.as_ref().map(|sc| sc.read())
            };

            if let Some(ext) = ext_opt {
                if ext.cpu_usage.is_some() {
                    reading.cpu_usage = ext.cpu_usage;
                }
                if !ext.cpu_per_core_usage.is_empty() {
                    reading.cpu_per_core_usage = ext.cpu_per_core_usage;
                }
                if ext.cpu_temp.is_some() {
                    reading.cpu_temp = ext.cpu_temp;
                }
                if ext.cpu_clock_mhz.is_some() {
                    reading.cpu_clock_mhz = ext.cpu_clock_mhz;
                }
                if let Some(w) = ext.cpu_power_w {
                    if w >= 0.5 {
                        reading.cpu_power_w = Some(w);
                    }
                }
                if reading.gpu_usage.is_none() {
                    reading.gpu_usage = ext.gpu_usage;
                }
                if reading.gpu_temp.is_none() {
                    reading.gpu_temp = ext.gpu_temp;
                }
                if reading.gpu_clock_mhz.is_none() {
                    reading.gpu_clock_mhz = ext.gpu_clock_mhz;
                }
                if reading.gpu_power_w.is_none() {
                    if let Some(w) = ext.gpu_power_w {
                        if w >= 0.5 {
                            reading.gpu_power_w = Some(w);
                        }
                    }
                }
                if reading.vram_used_mb.is_none() {
                    reading.vram_used_mb = ext.vram_used_mb;
                }
            }
        }

        // Fallback to zero-admin Windows PDH 3D GPU Engine counter (Intel HD/UHD/Iris/Arc & AMD iGPU)
        #[cfg(windows)]
        if reading.gpu_usage.is_none() {
            if let Some(ref pdh) = self.pdh_gpu {
                reading.gpu_usage = pdh.sample();
            }
        }

        reading
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_live_system_and_gpu_sensors() {
        let mut hub = SensorHub::new_with_sidecar(true);
        std::thread::sleep(std::time::Duration::from_millis(250));
        let r = hub.sample();
        assert!(r.cpu_usage.is_some());
        assert!(r.ram_used_mb.unwrap_or(0.0) > 0.0);
        println!(
            "Live sensors (nvml={}, pipe={}, sidecar={}): CPU={:?}% {:?}MHz {:?}°C | GPU={:?}% {:?}°C {:?}MHz VRAM={:?}MB | RAM={:?}MB",
            hub.has_nvml(),
            hub.is_pipe_connected(),
            hub.has_sidecar(),
            r.cpu_usage.map(|v| v.round()),
            r.cpu_clock_mhz.map(|v| v.round()),
            r.cpu_temp,
            r.gpu_usage,
            r.gpu_temp,
            r.gpu_clock_mhz,
            r.vram_used_mb.map(|v| v.round()),
            r.ram_used_mb.map(|v| v.round()),
        );
    }

    #[test]
    fn disabled_sidecar_never_spawns_sensor_helper() {
        let mut hub = SensorHub::new_with_sidecar(false);
        assert!(!hub.is_sidecar_enabled());
        assert!(!hub.has_sidecar());
        assert!(!hub.is_local_sidecar_running());
        assert!(!hub.is_pipe_connected());
        let r = hub.sample();
        assert!(r.cpu_usage.is_some());
        assert!(r.ram_used_mb.unwrap_or(0.0) > 0.0);
        assert!(!hub.is_local_sidecar_running());
    }

    #[test]
    fn bounded_pipe_reader_rejects_oversized_lines() {
        let valid = b"{\"cpuUsage\":12.5}\r\n{\"cpuUsage\":25.0}\n";
        let mut reader = BufReader::new(&valid[..]);
        let mut buf = Vec::new();
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 64),
            Ok(Some("{\"cpuUsage\":12.5}".to_string()))
        );
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 64),
            Ok(Some("{\"cpuUsage\":25.0}".to_string()))
        );
        assert_eq!(read_line_bounded(&mut reader, &mut buf, 64), Ok(None));

        // Oversized stream without newline must fail cleanly instead of growing memory unboundedly
        let attack = [b'A'; 128];
        let mut bad_reader = BufReader::new(&attack[..]);
        assert_eq!(read_line_bounded(&mut bad_reader, &mut buf, 64), Err(()));
    }
}
