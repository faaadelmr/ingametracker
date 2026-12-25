use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{CpuRefreshKind, MemoryRefreshKind, Networks, RefreshKind, System};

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
    #[serde(default)]
    pub disk_drive: Option<String>,
    #[serde(default)]
    pub disk_media_type: Option<String>,
    #[serde(default)]
    pub disk_read_mb_s: Option<f64>,
    #[serde(default)]
    pub disk_write_mb_s: Option<f64>,
    #[serde(default)]
    pub disk_active_pct: Option<f64>,
    #[serde(default)]
    pub disk_response_ms: Option<f64>,
    #[serde(default)]
    pub disk_temp: Option<f64>,
    #[serde(default)]
    pub net_down_kb_s: Option<f64>,
    #[serde(default)]
    pub net_up_kb_s: Option<f64>,
}

/// Extracts an uppercase Windows drive root like `"D:"` from an executable path.
/// Handles regular paths (`D:\Games\foo.exe`, `d:/games/foo.exe`) and extended-length
/// prefixes (`\\?\D:\Games\foo.exe`). Returns `None` for UNC or relative paths.
pub fn extract_drive_letter(path: &str) -> Option<String> {
    let trimmed = path.trim();
    let rest = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
    let bytes = rest.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let letter = (bytes[0] as char).to_ascii_uppercase();
        return Some(format!("{letter}:"));
    }
    None
}

/// Formats a concise storage channel label like `"Disk D: SSD"`, `"Disk C: NVMe"`, or `"Disk D: HDD"`.
pub fn format_disk_label(drive: Option<&str>, media_type: Option<&str>) -> String {
    match (
        drive.map(str::trim).filter(|s| !s.is_empty()),
        media_type.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (Some(drv), Some(kind)) => format!("Disk {drv} {kind}"),
        (Some(drv), None) => format!("Disk {drv}"),
        (None, Some(kind)) => format!("Disk {kind}"),
        (None, None) => "Disk".to_string(),
    }
}

/// Resolves a drive + storage media label (e.g. `"Disk D: HDD"`, `"Disk C: NVMe"`) for a local path.
pub fn resolve_disk_label_for_path(path: &str) -> Option<String> {
    let drv = extract_drive_letter(path)?;
    #[cfg(windows)]
    let media = pdh_disk::detect_drive_media_type(&drv);
    #[cfg(not(windows))]
    let media: Option<String> = None;
    Some(format_disk_label(Some(&drv), media.as_deref()))
}

fn default_system_drive() -> String {
    std::env::var("SystemDrive")
        .ok()
        .and_then(|s| extract_drive_letter(&s))
        .unwrap_or_else(|| "C:".to_string())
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

/// Zero-admin Windows PDH logical disk throughput, active time, and response latency reader.
/// Mirrors Task Manager's Performance → Disk metrics for the active game's install drive (e.g. `D:`).
#[cfg(windows)]
mod pdh_disk {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use std::time::{Duration, Instant};
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::Ioctl::{
        IOCTL_STORAGE_QUERY_PROPERTY, PropertyStandardQuery, StorageAdapterTemperatureProperty,
        StorageDeviceProperty, StorageDeviceSeekPenaltyProperty, StorageDeviceTemperatureProperty,
        DEVICE_SEEK_PENALTY_DESCRIPTOR, STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_QUERY,
        STORAGE_TEMPERATURE_DATA_DESCRIPTOR, VOLUME_DISK_EXTENTS,
    };

    const IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS: u32 = 0x0056_0000;
    const BUS_TYPE_NVME: i32 = 17;
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterValue,
        PdhOpenQueryW, PDH_FMT_COUNTERVALUE, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
    };

    struct OwnedHandle(HANDLE);
    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if self.0 != INVALID_HANDLE_VALUE && !self.0.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    fn open_device_metadata(path: &str) -> Option<OwnedHandle> {
        let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        let h = unsafe {
            CreateFileW(
                PCWSTR(wide.as_ptr()),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        }
        .ok()?;
        if h == INVALID_HANDLE_VALUE || h.is_invalid() {
            return None;
        }
        Some(OwnedHandle(h))
    }

    fn resolve_disk_number(drive: &str) -> Option<u32> {
        let vol_path = format!(r"\\.\{drive}");
        let vol = open_device_metadata(&vol_path)?;

        let mut extents = VOLUME_DISK_EXTENTS::default();
        let mut returned: u32 = 0;
        let ok = unsafe {
            DeviceIoControl(
                vol.0,
                IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS,
                None,
                0,
                Some((&mut extents as *mut VOLUME_DISK_EXTENTS).cast()),
                std::mem::size_of::<VOLUME_DISK_EXTENTS>() as u32,
                Some(&mut returned),
                None,
            )
        };
        if ok.is_err() || extents.NumberOfDiskExtents == 0 {
            return None;
        }
        Some(extents.Extents[0].DiskNumber)
    }

    /// Queries the drive's current temperature in °C via zero-admin `IOCTL_STORAGE_QUERY_PROPERTY`
    /// (`StorageDeviceTemperatureProperty`, falling back to `StorageAdapterTemperatureProperty`).
    pub fn query_disk_temp_c(disk_num: u32) -> Option<f64> {
        let phys_path = format!(r"\\.\PhysicalDrive{disk_num}");
        let phys = open_device_metadata(&phys_path)?;

        for prop_id in [
            StorageDeviceTemperatureProperty,
            StorageAdapterTemperatureProperty,
        ] {
            let mut query = STORAGE_PROPERTY_QUERY {
                PropertyId: prop_id,
                QueryType: PropertyStandardQuery,
                AdditionalParameters: [0],
            };
            let mut buf = [0u8; 512];
            let mut returned: u32 = 0;
            let ok = unsafe {
                DeviceIoControl(
                    phys.0,
                    IOCTL_STORAGE_QUERY_PROPERTY,
                    Some((&mut query as *mut STORAGE_PROPERTY_QUERY).cast()),
                    std::mem::size_of::<STORAGE_PROPERTY_QUERY>() as u32,
                    Some(buf.as_mut_ptr().cast()),
                    buf.len() as u32,
                    Some(&mut returned),
                    None,
                )
            };
            if ok.is_ok()
                && (returned as usize) >= std::mem::size_of::<STORAGE_TEMPERATURE_DATA_DESCRIPTOR>()
            {
                let desc = unsafe {
                    &*(buf.as_ptr().cast::<STORAGE_TEMPERATURE_DATA_DESCRIPTOR>())
                };
                if desc.InfoCount > 0 {
                    let temp_c = desc.TemperatureInfo[0].Temperature;
                    if (1..=120).contains(&temp_c) {
                        return Some(f64::from(temp_c));
                    }
                }
            }
        }
        None
    }

    /// Detects `"NVMe"`, `"SSD"`, or `"HDD"` for a Windows drive like `"D:"` using zero-admin
    /// Win32 storage IOCTLs (mirrors Windows Task Manager's drive type classification).
    pub fn detect_drive_media_type(drive: &str) -> Option<String> {
        let disk_num = resolve_disk_number(drive)?;
        let phys_path = format!(r"\\.\PhysicalDrive{disk_num}");
        let phys = open_device_metadata(&phys_path)?;

        // 1. Check bus type first (NVMe drives are always NVMe SSDs)
        let mut bus_query = STORAGE_PROPERTY_QUERY {
            PropertyId: StorageDeviceProperty,
            QueryType: PropertyStandardQuery,
            AdditionalParameters: [0],
        };
        let mut dev_buf = [0u8; 512];
        let mut bus_ret: u32 = 0;
        let bus_ok = unsafe {
            DeviceIoControl(
                phys.0,
                IOCTL_STORAGE_QUERY_PROPERTY,
                Some((&mut bus_query as *mut STORAGE_PROPERTY_QUERY).cast()),
                std::mem::size_of::<STORAGE_PROPERTY_QUERY>() as u32,
                Some(dev_buf.as_mut_ptr().cast()),
                dev_buf.len() as u32,
                Some(&mut bus_ret),
                None,
            )
        };
        if bus_ok.is_ok() && (bus_ret as usize) >= std::mem::size_of::<STORAGE_DEVICE_DESCRIPTOR>()
        {
            let desc = unsafe { &*(dev_buf.as_ptr().cast::<STORAGE_DEVICE_DESCRIPTOR>()) };
            if desc.BusType.0 == BUS_TYPE_NVME {
                return Some("NVMe".to_string());
            }
        }

        // 2. Check seek penalty descriptor (false => SSD, true => HDD)
        let mut seek_query = STORAGE_PROPERTY_QUERY {
            PropertyId: StorageDeviceSeekPenaltyProperty,
            QueryType: PropertyStandardQuery,
            AdditionalParameters: [0],
        };
        let mut seek_desc = DEVICE_SEEK_PENALTY_DESCRIPTOR::default();
        let mut seek_ret: u32 = 0;
        let seek_ok = unsafe {
            DeviceIoControl(
                phys.0,
                IOCTL_STORAGE_QUERY_PROPERTY,
                Some((&mut seek_query as *mut STORAGE_PROPERTY_QUERY).cast()),
                std::mem::size_of::<STORAGE_PROPERTY_QUERY>() as u32,
                Some((&mut seek_desc as *mut DEVICE_SEEK_PENALTY_DESCRIPTOR).cast()),
                std::mem::size_of::<DEVICE_SEEK_PENALTY_DESCRIPTOR>() as u32,
                Some(&mut seek_ret),
                None,
            )
        };
        if seek_ok.is_ok()
            && (seek_ret as usize) >= std::mem::size_of::<DEVICE_SEEK_PENALTY_DESCRIPTOR>()
        {
            return Some(if seek_desc.IncursSeekPenalty {
                "HDD".to_string()
            } else {
                "SSD".to_string()
            });
        }

        None
    }

    #[derive(Debug, Clone, Copy, Default)]
    pub struct DiskSample {
        pub read_mb_s: Option<f64>,
        pub write_mb_s: Option<f64>,
        pub active_pct: Option<f64>,
        pub response_ms: Option<f64>,
        pub temp_c: Option<f64>,
    }

    pub struct PdhDiskReader {
        drive: String,
        disk_num: Option<u32>,
        media_type: Option<String>,
        cached_temp_c: Option<f64>,
        last_temp_poll: Instant,
        query: PDH_HQUERY,
        read_counter: PDH_HCOUNTER,
        write_counter: PDH_HCOUNTER,
        active_counter: PDH_HCOUNTER,
        response_counter: PDH_HCOUNTER,
        primed: bool,
    }

    unsafe impl Send for PdhDiskReader {}

    fn add_counter(query: PDH_HQUERY, path: &str) -> Option<PDH_HCOUNTER> {
        let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        let mut counter = PDH_HCOUNTER::default();
        let status = unsafe { PdhAddEnglishCounterW(query, PCWSTR(wide.as_ptr()), 0, &mut counter) };
        if status == 0 {
            Some(counter)
        } else {
            None
        }
    }

    fn read_double(counter: PDH_HCOUNTER) -> Option<f64> {
        let mut val = PDH_FMT_COUNTERVALUE::default();
        let status = unsafe {
            PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, None, &mut val)
        };
        if status != 0 || val.CStatus != 0 {
            return None;
        }
        let v = unsafe { val.Anonymous.doubleValue };
        if v.is_finite() {
            Some(v)
        } else {
            None
        }
    }

    impl PdhDiskReader {
        pub fn try_init(drive: &str) -> Option<Self> {
            unsafe {
                let mut query = PDH_HQUERY::default();
                if PdhOpenQueryW(None, 0, &mut query) != 0 {
                    return None;
                }
                let read_counter =
                    add_counter(query, &format!(r"\LogicalDisk({drive})\Disk Read Bytes/sec"));
                let write_counter =
                    add_counter(query, &format!(r"\LogicalDisk({drive})\Disk Write Bytes/sec"));
                let active_counter =
                    add_counter(query, &format!(r"\LogicalDisk({drive})\% Disk Time"));
                let response_counter =
                    add_counter(query, &format!(r"\LogicalDisk({drive})\Avg. Disk sec/Transfer"));

                let (Some(read_counter), Some(write_counter), Some(active_counter), Some(response_counter)) =
                    (read_counter, write_counter, active_counter, response_counter)
                else {
                    let _ = PdhCloseQuery(query);
                    return None;
                };

                // Prime first baseline sample (PDH rate counters require 2 collections)
                let primed = PdhCollectQueryData(query) == 0;
                let disk_num = resolve_disk_number(drive);
                let media_type = detect_drive_media_type(drive);
                let cached_temp_c = disk_num.and_then(query_disk_temp_c);
                Some(Self {
                    drive: drive.to_string(),
                    disk_num,
                    media_type,
                    cached_temp_c,
                    last_temp_poll: Instant::now(),
                    query,
                    read_counter,
                    write_counter,
                    active_counter,
                    response_counter,
                    primed,
                })
            }
        }

        pub fn drive(&self) -> &str {
            &self.drive
        }

        pub fn media_type(&self) -> Option<&str> {
            self.media_type.as_deref()
        }

        pub fn sample(&mut self) -> DiskSample {
            unsafe {
                if PdhCollectQueryData(self.query) != 0 {
                    return DiskSample::default();
                }
                if !self.primed {
                    self.primed = true;
                    return DiskSample::default();
                }
            }
            if self.last_temp_poll.elapsed() >= Duration::from_secs(3) {
                if let Some(num) = self.disk_num {
                    self.cached_temp_c = query_disk_temp_c(num);
                }
                self.last_temp_poll = Instant::now();
            }
            const BYTES_PER_MIB: f64 = 1024.0 * 1024.0;
            DiskSample {
                read_mb_s: read_double(self.read_counter).map(|b| (b / BYTES_PER_MIB).max(0.0)),
                write_mb_s: read_double(self.write_counter).map(|b| (b / BYTES_PER_MIB).max(0.0)),
                active_pct: read_double(self.active_counter).map(|p| p.clamp(0.0, 100.0)),
                response_ms: read_double(self.response_counter).map(|s| (s * 1000.0).max(0.0)),
                temp_c: self.cached_temp_c,
            }
        }
    }

    impl Drop for PdhDiskReader {
        fn drop(&mut self) {
            unsafe {
                let _ = PdhCloseQuery(self.query);
            }
        }
    }
}

pub struct SensorHub {
    sys: System,
    networks: Networks,
    last_net_refresh: Instant,
    last_net_list_refresh: Instant,
    cached_net_down_kb_s: Option<f64>,
    cached_net_up_kb_s: Option<f64>,
    last_cpu_refresh: Instant,
    last_pipe_probe: Instant,
    sidecar_enabled: bool,
    #[cfg(windows)]
    nvml: Option<nvml::NvmlReader>,
    #[cfg(windows)]
    pdh_gpu: Option<pdh_gpu::PdhGpuReader>,
    #[cfg(windows)]
    pdh_disk: Option<pdh_disk::PdhDiskReader>,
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
        #[cfg(windows)]
        let pdh_disk = pdh_disk::PdhDiskReader::try_init(&default_system_drive());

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

        let now = Instant::now();
        Self {
            sys,
            networks: Networks::new_with_refreshed_list(),
            last_net_refresh: now,
            last_net_list_refresh: now,
            cached_net_down_kb_s: None,
            cached_net_up_kb_s: None,
            last_cpu_refresh: now - Duration::from_secs(1),
            last_pipe_probe: now,
            sidecar_enabled,
            #[cfg(windows)]
            nvml,
            #[cfg(windows)]
            pdh_gpu,
            #[cfg(windows)]
            pdh_disk,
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
        self.sample_for_drive(None)
    }

    pub fn sample_for_drive(&mut self, drive: Option<&str>) -> SensorReading {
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

        // Sample aggregate network download/upload speeds (KB/s) with debounce so concurrent
        // UI polls don't zero out the 1s watcher delta.
        let net_elapsed = self.last_net_refresh.elapsed();
        if net_elapsed >= Duration::from_millis(450) {
            let refresh_list = self.last_net_list_refresh.elapsed() >= Duration::from_secs(30);
            self.networks.refresh(refresh_list);
            if refresh_list {
                self.last_net_list_refresh = Instant::now();
            }
            self.last_net_refresh = Instant::now();
            let dt_s = net_elapsed.as_secs_f64().max(0.1);
            let mut rx_bytes: u64 = 0;
            let mut tx_bytes: u64 = 0;
            for (iface, data) in &self.networks {
                let lower = iface.to_ascii_lowercase();
                if lower.contains("loopback") || lower.contains("pseudo") {
                    continue;
                }
                rx_bytes = rx_bytes.saturating_add(data.received());
                tx_bytes = tx_bytes.saturating_add(data.transmitted());
            }
            self.cached_net_down_kb_s = Some((rx_bytes as f64) / 1024.0 / dt_s);
            self.cached_net_up_kb_s = Some((tx_bytes as f64) / 1024.0 / dt_s);
        }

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
            net_down_kb_s: self.cached_net_down_kb_s,
            net_up_kb_s: self.cached_net_up_kb_s,
            ..Default::default()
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

        // Sample Windows PDH LogicalDisk counters for the game's drive (or SystemDrive when idle/preview)
        #[cfg(windows)]
        {
            let target_drive = drive
                .and_then(extract_drive_letter)
                .unwrap_or_else(default_system_drive);
            let needs_reinit = self
                .pdh_disk
                .as_ref()
                .map(|d| !d.drive().eq_ignore_ascii_case(&target_drive))
                .unwrap_or(true);
            if needs_reinit {
                self.pdh_disk = pdh_disk::PdhDiskReader::try_init(&target_drive);
            }
            if let Some(ref mut pdh_disk) = self.pdh_disk {
                let ds = pdh_disk.sample();
                reading.disk_drive = Some(pdh_disk.drive().to_string());
                reading.disk_media_type = pdh_disk.media_type().map(str::to_string);
                reading.disk_read_mb_s = ds.read_mb_s;
                reading.disk_write_mb_s = ds.write_mb_s;
                reading.disk_active_pct = ds.active_pct;
                reading.disk_response_ms = ds.response_ms;
                if reading.disk_temp.is_none() {
                    reading.disk_temp = ds.temp_c;
                }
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

    #[test]
    fn extract_drive_letter_parses_windows_paths() {
        assert_eq!(extract_drive_letter(r"D:\Games\Cyberpunk\game.exe"), Some("D:".to_string()));
        assert_eq!(extract_drive_letter("c:/Program Files/game.exe"), Some("C:".to_string()));
        assert_eq!(extract_drive_letter(r"\\?\e:\SteamLibrary\foo.exe"), Some("E:".to_string()));
        assert_eq!(extract_drive_letter("D:"), Some("D:".to_string()));
        assert_eq!(extract_drive_letter(r"\\server\share\game.exe"), None);
        assert_eq!(extract_drive_letter(""), None);
    }

    #[test]
    fn reads_live_pdh_disk_metrics() {
        let mut hub = SensorHub::new_with_sidecar(false);
        std::thread::sleep(std::time::Duration::from_millis(150));
        let r = hub.sample();
        assert!(r.disk_drive.is_some());
        // Virtualized CI disks (e.g. Hyper-V on GitHub Actions) may omit seek-penalty/NVMe IOCTLs -> None ("DISK")
        assert!(
            matches!(
                r.disk_media_type.as_deref(),
                None | Some("NVMe" | "SSD" | "HDD")
            ),
            "unexpected disk media type: {:?}",
            r.disk_media_type
        );
        assert!(r.disk_read_mb_s.is_some());
        assert!(r.disk_write_mb_s.is_some());
        assert!(r.disk_active_pct.is_some());
        assert!(r.disk_response_ms.is_some());
    }
}
