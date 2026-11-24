use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub name: String,
    pub short_name: String,
    pub vendor: String,
    pub vendor_id: u32,
    pub vram_mb: i64,
    pub driver_version: Option<String>,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub cpu_name: String,
    pub cpu_short_name: String,
    pub cpu_cores: i32,
    pub cpu_threads: i32,
    #[serde(default)]
    pub cpu_core_topology: Vec<Vec<usize>>,
    pub gpus: Vec<GpuInfo>,
    pub primary_gpu_name: String,
    pub primary_gpu_short_name: String,
    pub primary_gpu_vendor: String,
    pub primary_gpu_vram_mb: i64,
    pub primary_gpu_driver: Option<String>,
    pub ram_total_mb: i64,
    pub ram_type: Option<String>,
    pub ram_speed_mhz: Option<i32>,
    pub ram_short_label: String,
    pub resolution: String,
    pub refresh_hz: i32,
    pub os_build: String,
    pub fingerprint: String,
}

/// Shorten GPU names for compact overlay/UI display:
/// e.g. "NVIDIA GeForce GTX 1660 SUPER" -> "GTX 1660 SUPER"
pub fn shorten_gpu_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    for prefix in [
        "NVIDIA GeForce ",
        "NVIDIA ",
        "AMD Radeon(TM) ",
        "AMD Radeon ",
        "AMD ",
        "Intel(R) Arc(TM) ",
        "Intel(R) UHD ",
        "Intel(R) Iris(R) ",
        "Intel(R) ",
    ] {
        if let Some(rest) = s.strip_prefix(prefix) {
            if prefix.contains("Arc") {
                s = format!("Arc {}", rest);
            } else if prefix.contains("UHD") {
                s = format!("UHD {}", rest);
            } else if prefix.contains("Iris") {
                s = format!("Iris {}", rest);
            } else {
                s = rest.to_string();
            }
            break;
        }
    }
    s.replace("(R)", "")
        .replace("(TM)", "")
        .replace("Graphics", "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Shorten CPU names for compact overlay/UI display:
/// e.g. "Intel(R) Xeon(R) CPU E5-2673 v3 @ 2.40GHz" -> "Xeon E5-2673 v3"
pub fn shorten_cpu_name(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if let Some(idx) = s.find('@') {
        s = s[..idx].to_string();
    }
    for token in [
        "Intel(R) Core(TM)",
        "Intel(R)",
        "AMD",
        "(R)",
        "(TM)",
        "CPU",
        "Processor",
        "with Radeon Graphics",
        "12-Core",
        "16-Core",
        "8-Core",
        "6-Core",
    ] {
        s = s.replace(token, "");
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn vendor_from_id(vendor_id: u32) -> &'static str {
    match vendor_id {
        0x10DE => "NVIDIA",
        0x1002 | 0x1022 => "AMD",
        0x8086 => "Intel",
        _ => "Other",
    }
}

#[cfg(windows)]
fn detect_cpu() -> (String, i32, i32, Vec<Vec<usize>>) {
    use winreg::enums::*;
    use winreg::RegKey;

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let cpu_name = hklm
        .open_subkey("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0")
        .and_then(|k| k.get_value::<String, _>("ProcessorNameString"))
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "Unknown CPU".to_string());

    let threads = std::thread::available_parallelism()
        .map(|n| n.get() as i32)
        .unwrap_or(1);

    // Query physical core -> logical thread bitmasks via GetLogicalProcessorInformationEx
    let topology = detect_cpu_topology().unwrap_or_default();
    let cores = if !topology.is_empty() {
        topology.len() as i32
    } else {
        threads
    };

    (cpu_name, cores, threads, topology)
}

#[cfg(windows)]
fn detect_cpu_topology() -> Option<Vec<Vec<usize>>> {
    use windows::Win32::System::SystemInformation::{
        GetLogicalProcessorInformationEx, RelationProcessorCore,
        SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
    };

    let mut len: u32 = 0;
    unsafe {
        let _ = GetLogicalProcessorInformationEx(RelationProcessorCore, None, &mut len);
    }
    if len == 0 {
        return None;
    }

    let mut buf = vec![0u8; len as usize];
    let ok = unsafe {
        GetLogicalProcessorInformationEx(
            RelationProcessorCore,
            Some(buf.as_mut_ptr() as *mut SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX),
            &mut len,
        )
    };
    if ok.is_err() {
        return None;
    }

    let mut cores: Vec<Vec<usize>> = Vec::new();
    let mut offset = 0usize;
    while offset < len as usize {
        let info = unsafe {
            &*(buf.as_ptr().add(offset) as *const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX)
        };
        if info.Size == 0 {
            break;
        }
        unsafe {
            let proc_rel = &info.Anonymous.Processor;
            let group_count = (proc_rel.GroupCount as usize).max(1);
            let masks =
                std::slice::from_raw_parts(proc_rel.GroupMask.as_ptr(), group_count);
            let mut thread_indices = Vec::new();
            for ga in masks {
                let mut mask = ga.Mask;
                let base = (ga.Group as usize) * (usize::BITS as usize);
                while mask != 0 {
                    let bit = mask.trailing_zeros() as usize;
                    thread_indices.push(base + bit);
                    mask &= mask - 1;
                }
            }
            if !thread_indices.is_empty() {
                thread_indices.sort_unstable();
                cores.push(thread_indices);
            }
        }
        offset += info.Size as usize;
    }

    cores.sort_by_key(|c| c[0]);
    if cores.is_empty() {
        None
    } else {
        Some(cores)
    }
}

#[cfg(windows)]
fn lookup_gpu_drivers() -> std::collections::HashMap<String, String> {
    use winreg::enums::*;
    use winreg::RegKey;

    let mut map = std::collections::HashMap::new();
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(class_key) = hklm.open_subkey(
        "SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}",
    ) else {
        return map;
    };

    for sub_name in class_key.enum_keys().filter_map(|k| k.ok()) {
        if let Ok(sub) = class_key.open_subkey(&sub_name) {
            if let (Ok(desc), Ok(ver)) = (
                sub.get_value::<String, _>("DriverDesc"),
                sub.get_value::<String, _>("DriverVersion"),
            ) {
                map.insert(desc.trim().to_lowercase(), ver.trim().to_string());
            }
        }
    }
    map
}

#[cfg(windows)]
fn detect_gpus() -> Vec<GpuInfo> {
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE,
    };

    let drivers = lookup_gpu_drivers();
    let mut gpus: Vec<GpuInfo> = Vec::new();

    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else {
            return gpus;
        };

        let mut i = 0u32;
        while let Ok(adapter) = factory.EnumAdapters1(i) {
            i += 1;
            let Ok(desc) = adapter.GetDesc1() else {
                continue;
            };

            // Skip Microsoft Basic Render Driver / software adapters
            if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) != 0 {
                continue;
            }

            let end = desc
                .Description
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(desc.Description.len());
            let name = String::from_utf16_lossy(&desc.Description[..end])
                .trim()
                .to_string();

            if name.is_empty() {
                continue;
            }

            let vram_mb = (desc.DedicatedVideoMemory as u64 / (1024 * 1024)) as i64;
            let vendor = vendor_from_id(desc.VendorId).to_string();
            let driver_version = drivers.get(&name.to_lowercase()).cloned();

            gpus.push(GpuInfo {
                short_name: shorten_gpu_name(&name),
                name,
                vendor,
                vendor_id: desc.VendorId,
                vram_mb,
                driver_version,
                is_primary: false,
            });
        }
    }

    // Pick primary GPU: highest dedicated VRAM (favors dGPU over iGPU on laptops)
    if let Some((best_idx, _)) = gpus
        .iter()
        .enumerate()
        .max_by_key(|(_, g)| (g.vram_mb, if g.vendor != "Intel" { 1 } else { 0 }))
    {
        gpus[best_idx].is_primary = true;
    }

    gpus
}

#[cfg(windows)]
fn detect_ram_total_mb() -> i64 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };

    unsafe {
        if GlobalMemoryStatusEx(&mut status).is_ok() {
            return (status.ullTotalPhys / (1024 * 1024)) as i64;
        }
    }
    0
}

fn smbios_memory_type_name(code: u8) -> Option<&'static str> {
    match code {
        0x12 => Some("DDR"),
        0x13 => Some("DDR2"),
        0x18 => Some("DDR3"),
        0x1A => Some("DDR4"),
        0x1B => Some("LPDDR"),
        0x1C => Some("LPDDR2"),
        0x1D => Some("LPDDR3"),
        0x1E => Some("LPDDR4"),
        0x22 => Some("DDR5"),
        0x23 => Some("LPDDR5"),
        _ => None,
    }
}

/// Read RAM generation (DDR3/DDR4/DDR5/LPDDR...) and speed (MHz) from SMBIOS Type 17
/// via Win32 `GetSystemFirmwareTable` — instant, no WMI/admin required.
#[cfg(windows)]
fn detect_ram_smbios() -> (Option<String>, Option<i32>) {
    use windows::Win32::System::SystemInformation::{
        GetSystemFirmwareTable, FIRMWARE_TABLE_PROVIDER,
    };

    const RSMB: FIRMWARE_TABLE_PROVIDER = FIRMWARE_TABLE_PROVIDER(0x52534D42); // 'RSMB'
    let size = unsafe { GetSystemFirmwareTable(RSMB, 0, None) };
    if size < 16 {
        return (None, None);
    }

    let mut buf = vec![0u8; size as usize];
    let written = unsafe { GetSystemFirmwareTable(RSMB, 0, Some(&mut buf)) };
    if written < 16 {
        return (None, None);
    }

    let data = &buf[8..written as usize];
    let mut offset = 0usize;
    let mut max_speed = 0i32;
    let mut detected_type: Option<String> = None;

    while offset + 4 <= data.len() {
        let table_type = data[offset];
        let table_len = data[offset + 1] as usize;
        if table_len < 4 || offset + table_len > data.len() {
            break;
        }

        // Type 17 = Memory Device
        if table_type == 17 && table_len >= 0x17 {
            let mem_size = u16::from_le_bytes([data[offset + 0x0C], data[offset + 0x0D]]);
            if mem_size > 0 && mem_size != 0xFFFF {
                if detected_type.is_none() {
                    if let Some(name) = smbios_memory_type_name(data[offset + 0x12]) {
                        detected_type = Some(name.to_string());
                    }
                }

                let configured = if table_len >= 0x22 {
                    u16::from_le_bytes([data[offset + 0x20], data[offset + 0x21]]) as i32
                } else {
                    0
                };
                let rated = u16::from_le_bytes([data[offset + 0x15], data[offset + 0x16]]) as i32;
                let speed = if configured > 0 && configured < 20000 {
                    configured
                } else if rated > 0 && rated < 20000 {
                    rated
                } else {
                    0
                };
                if speed > max_speed {
                    max_speed = speed;
                }
            }
        }

        let mut next = offset + table_len;
        while next + 1 < data.len() {
            if data[next] == 0 && data[next + 1] == 0 {
                next += 2;
                break;
            }
            next += 1;
        }
        if next <= offset {
            break;
        }
        offset = next;
    }

    let speed_opt = if max_speed > 0 { Some(max_speed) } else { None };
    (detected_type, speed_opt)
}

#[cfg(windows)]
fn detect_display() -> (String, i32) {
    use windows::Win32::Graphics::Gdi::{
        EnumDisplaySettingsW, DEVMODEW, ENUM_CURRENT_SETTINGS,
    };

    let mut mode = DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };

    unsafe {
        if EnumDisplaySettingsW(None, ENUM_CURRENT_SETTINGS, &mut mode).as_bool() {
            let res = format!("{}x{}", mode.dmPelsWidth, mode.dmPelsHeight);
            let hz = mode.dmDisplayFrequency as i32;
            return (res, hz);
        }
    }
    ("Unknown".to_string(), 60)
}

#[cfg(windows)]
fn detect_os_build() -> String {
    use winreg::enums::*;
    use winreg::RegKey;

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(key) = hklm.open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion") else {
        return "Windows".to_string();
    };

    let build_str = key
        .get_value::<String, _>("CurrentBuildNumber")
        .unwrap_or_default();
    let build_num: u32 = build_str.parse().unwrap_or(0);
    let display_ver = key
        .get_value::<String, _>("DisplayVersion")
        .unwrap_or_default();
    let ubr = key.get_value::<u32, _>("UBR").unwrap_or(0);

    let os_name = if build_num >= 22000 {
        "Windows 11"
    } else {
        "Windows 10"
    };

    if display_ver.is_empty() {
        format!("{} (Build {}.{})", os_name, build_str, ubr)
    } else {
        format!("{} {} (Build {}.{})", os_name, display_ver, build_str, ubr)
    }
}

pub fn detect_hardware() -> HardwareInfo {
    #[cfg(windows)]
    let (cpu_name, cpu_cores, cpu_threads, cpu_core_topology) = detect_cpu();
    #[cfg(windows)]
    let (gpus, ram_total_mb, (ram_type, ram_speed_mhz), (resolution, refresh_hz), os_build) = (
        detect_gpus(),
        detect_ram_total_mb(),
        detect_ram_smbios(),
        detect_display(),
        detect_os_build(),
    );

    #[cfg(not(windows))]
    let (cpu_name, cpu_cores, cpu_threads, cpu_core_topology) =
        ("Unknown CPU".to_string(), 1, 1, vec![vec![0]]);
    #[cfg(not(windows))]
    let (gpus, ram_total_mb, (ram_type, ram_speed_mhz), (resolution, refresh_hz), os_build) = (
        Vec::<GpuInfo>::new(),
        0i64,
        (None::<String>, None::<i32>),
        ("1920x1080".to_string(), 60),
        "Non-Windows".to_string(),
    );

    let ram_short_label = match (&ram_type, ram_speed_mhz) {
        (Some(t), Some(spd)) => format!("RAM {} {}MHz", t, spd),
        (Some(t), None) => format!("RAM {}", t),
        (None, Some(spd)) => format!("RAM {}MHz", spd),
        (None, None) => "RAM".to_string(),
    };

    let primary = gpus.iter().find(|g| g.is_primary).or_else(|| gpus.first());
    let primary_gpu_name = primary
        .map(|g| g.name.clone())
        .unwrap_or_else(|| "Unknown GPU".to_string());
    let primary_gpu_short_name = primary
        .map(|g| g.short_name.clone())
        .unwrap_or_else(|| "Unknown GPU".to_string());
    let primary_gpu_vendor = primary
        .map(|g| g.vendor.clone())
        .unwrap_or_else(|| "Other".to_string());
    let primary_gpu_vram_mb = primary.map(|g| g.vram_mb).unwrap_or(0);
    let primary_gpu_driver = primary.and_then(|g| g.driver_version.clone());

    let mut hasher = Sha256::new();
    hasher.update(cpu_name.as_bytes());
    hasher.update(b"|");
    hasher.update(primary_gpu_name.as_bytes());
    hasher.update(b"|");
    hasher.update(primary_gpu_vram_mb.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(ram_total_mb.to_string().as_bytes());
    let fingerprint = hex::encode(hasher.finalize());

    HardwareInfo {
        cpu_short_name: shorten_cpu_name(&cpu_name),
        cpu_name,
        cpu_cores,
        cpu_threads,
        cpu_core_topology,
        gpus,
        primary_gpu_name,
        primary_gpu_short_name,
        primary_gpu_vendor,
        primary_gpu_vram_mb,
        primary_gpu_driver,
        ram_total_mb,
        ram_type,
        ram_speed_mhz,
        ram_short_label,
        resolution,
        refresh_hz,
        os_build,
        fingerprint,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortens_gpu_and_cpu_names() {
        assert_eq!(
            shorten_gpu_name("NVIDIA GeForce GTX 1660 SUPER"),
            "GTX 1660 SUPER"
        );
        assert_eq!(
            shorten_gpu_name("AMD Radeon RX 7800 XT"),
            "RX 7800 XT"
        );
        assert_eq!(
            shorten_gpu_name("Intel(R) Arc(TM) A770 Graphics"),
            "Arc A770"
        );
        assert_eq!(
            shorten_cpu_name("Intel(R) Xeon(R) CPU E5-2673 v3 @ 2.40GHz"),
            "Xeon E5-2673 v3"
        );
        assert_eq!(
            shorten_cpu_name("AMD Ryzen 7 7800X3D 8-Core Processor"),
            "Ryzen 7 7800X3D"
        );
    }

    #[test]
    fn detects_real_hardware() {
        let hw = detect_hardware();
        assert!(!hw.cpu_name.is_empty());
        assert!(hw.cpu_threads >= 1);
        assert!(hw.ram_total_mb > 0);
        assert!(!hw.fingerprint.is_empty());
        if !hw.cpu_core_topology.is_empty() {
            assert_eq!(hw.cpu_core_topology.len() as i32, hw.cpu_cores);
            let total_t: usize = hw.cpu_core_topology.iter().map(|c| c.len()).sum();
            assert_eq!(total_t as i32, hw.cpu_threads);
        }
        println!(
            "Detected HW: CPU='{}' ({}) {}C/{}T | GPU='{}' ({}) {}MB driver={:?} | RAM={}MB {:?}MHz | Display={}@{}Hz | OS={}",
            hw.cpu_name,
            hw.cpu_short_name,
            hw.cpu_cores,
            hw.cpu_threads,
            hw.primary_gpu_name,
            hw.primary_gpu_short_name,
            hw.primary_gpu_vram_mb,
            hw.primary_gpu_driver,
            hw.ram_total_mb,
            hw.ram_speed_mhz,
            hw.resolution,
            hw.refresh_hz,
            hw.os_build
        );
    }
}
