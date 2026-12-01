use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;

const SENSOR_TASK_NAME: &str = "IGT Sensor Helper";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionStatus {
    pub in_perf_log_users: bool,
    pub is_elevated: bool,
    pub sensor_task_installed: bool,
    pub can_install_sensor_service: bool,
    pub sensor_pipe_active: bool,
    pub sensor_sidecar_active: bool,
    pub cpu_sensor_enabled: bool,
}

#[cfg(windows)]
fn run_hidden(program: &str, args: &[&str]) -> Option<String> {
    use std::os::windows::process::CommandExt;
    let out = Command::new(program)
        .args(args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .ok()?;
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

#[cfg(not(windows))]
fn run_hidden(_program: &str, _args: &[&str]) -> Option<String> {
    None
}

/// Escapes a plain PowerShell command for embedding inside a single-quoted PowerShell literal.
/// Uses transparent plain `-Command` (never `-EncodedCommand` / Base64, which triggers Defender heuristics)
/// and writes zero temporary `.ps1` files to disk.
#[cfg(any(windows, test))]
fn escape_ps_single_quoted(s: &str) -> String {
    s.replace('\'', "''")
}

#[cfg(windows)]
fn run_elevated_ps(ps_script: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let escaped = escape_ps_single_quoted(ps_script);
    let ps_launcher = format!(
        "$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-Command','{}'); exit $p.ExitCode",
        escaped
    );

    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", &ps_launcher])
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| format!("Failed to launch UAC prompt: {}", e))?;

    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if stderr.is_empty() {
            Err("UAC elevation was cancelled or failed (ensure you are using an Administrator account)".to_string())
        } else {
            Err(format!("UAC elevation failed: {}", stderr.lines().next().unwrap_or(&stderr)))
        }
    }
}

#[cfg(windows)]
fn is_current_process_elevated() -> bool {
    run_hidden("whoami", &["/groups"])
        .map(|g| g.contains("S-1-16-12288"))
        .unwrap_or(false)
}

#[cfg(windows)]
fn run_ps_privileged(ps_script: &str) -> Result<(), String> {
    if is_current_process_elevated() {
        use std::os::windows::process::CommandExt;
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", ps_script])
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|e| format!("Failed to execute PowerShell: {}", e))?;
        if out.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Elevated PowerShell command failed".to_string()
        } else {
            stderr.lines().next().unwrap_or(&stderr).to_string()
        });
    }
    run_elevated_ps(ps_script)
}

#[cfg(any(windows, test))]
fn is_path_strictly_inside_dir(candidate: &std::path::Path, allowed_root: &std::path::Path) -> bool {
    let root_norm = allowed_root
        .to_string_lossy()
        .replace('/', "\\")
        .to_lowercase();
    let root_trimmed = root_norm.trim_end_matches('\\');
    if root_trimmed.is_empty() {
        return false;
    }
    let root_prefix = format!("{}\\", root_trimmed);
    let cand_norm = candidate
        .to_string_lossy()
        .replace('/', "\\")
        .to_lowercase();
    cand_norm.starts_with(&root_prefix)
}

/// Returns `igt-sensor.exe` ONLY if it resides strictly inside `%ProgramFiles%` (admin-only write ACL).
/// This guarantees that registering an elevated Scheduled Task cannot be abused for Local Privilege Escalation.
pub fn find_trusted_program_files_sensor() -> Option<PathBuf> {
    #[cfg(not(windows))]
    {
        return None;
    }

    #[cfg(windows)]
    {
        let pf_env = std::env::var("ProgramFiles").ok()?;
        let pf_canon = std::fs::canonicalize(&pf_env).ok()?;
        let sensor = crate::sensors::find_sidecar_binary("igt-sensor.exe")?;
        let sensor_canon = std::fs::canonicalize(&sensor).ok()?;

        if is_path_strictly_inside_dir(&sensor_canon, &pf_canon) {
            Some(sensor_canon)
        } else {
            None
        }
    }
}

pub fn check_permissions(
    sensor_pipe_active: bool,
    sensor_sidecar_active: bool,
    cpu_sensor_enabled: bool,
) -> PermissionStatus {
    #[cfg(not(windows))]
    {
        return PermissionStatus {
            in_perf_log_users: false,
            is_elevated: false,
            sensor_task_installed: false,
            can_install_sensor_service: false,
            sensor_pipe_active,
            sensor_sidecar_active,
            cpu_sensor_enabled,
        };
    }

    #[cfg(windows)]
    {
        let groups = run_hidden("whoami", &["/groups"]).unwrap_or_default();
        // S-1-5-32-559 = BUILTIN\Performance Log Users (locale-independent SID)
        // S-1-16-12288 = High Mandatory Level (elevated admin)
        let in_perf_log_users = groups.contains("S-1-5-32-559");
        let is_elevated = groups.contains("S-1-16-12288");

        let task_out = run_hidden("schtasks", &["/Query", "/TN", SENSOR_TASK_NAME]);
        let sensor_task_installed = task_out
            .map(|s| s.contains(SENSOR_TASK_NAME))
            .unwrap_or(false);

        let can_install_sensor_service = find_trusted_program_files_sensor().is_some();

        PermissionStatus {
            in_perf_log_users,
            is_elevated,
            sensor_task_installed,
            can_install_sensor_service,
            sensor_pipe_active,
            sensor_sidecar_active,
            cpu_sensor_enabled,
        }
    }
}

/// Triggers a single Windows UAC prompt to add the current user to `Performance Log Users`
/// (SID S-1-5-32-559) for PresentMon ETW FPS tracking.
pub fn request_setup_permissions() -> Result<(), String> {
    #[cfg(not(windows))]
    {
        return Err("Windows only".to_string());
    }

    #[cfg(windows)]
    {
        let username = std::env::var("USERNAME")
            .map_err(|_| "Cannot resolve USERNAME".to_string())?;
        let trimmed_user = username.trim();
        if trimmed_user.is_empty() || trimmed_user.contains(['\r', '\n', '\0']) {
            return Err("Invalid Windows username".to_string());
        }

        let ps_script = format!(
            "$sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-559'); \
             $grp = $sid.Translate([System.Security.Principal.NTAccount]).Value.Split('\\')[-1]; \
             & net.exe localgroup $grp '{}' /add 2>$null; \
             exit 0",
            escape_ps_single_quoted(trimmed_user)
        );

        run_elevated_ps(&ps_script)
    }
}

/// Opt-in: registers an elevated logon Scheduled Task pointing ONLY to `igt-sensor.exe --pipe`
/// inside `%ProgramFiles%` (read-only for standard users) and starts it immediately.
pub fn enable_cpu_temp_service() -> Result<(), String> {
    #[cfg(not(windows))]
    {
        return Err("Windows only".to_string());
    }

    #[cfg(windows)]
    {
        let trusted_exe = find_trusted_program_files_sensor().ok_or_else(|| {
            "CPU Temp background helper can only be enabled when In Game Tracker is installed in Program Files."
                .to_string()
        })?;
        let exe_raw = trusted_exe.to_string_lossy();
        let exe_clean = exe_raw.strip_prefix(r"\\?\").unwrap_or(&exe_raw);
        let exe_str = escape_ps_single_quoted(exe_clean);

        let ps_script = format!(
            "$ErrorActionPreference = 'Continue'; \
             Get-Process -Name 'igt-sensor' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; \
             Start-Sleep -Milliseconds 150; \
             $bs = [char]92; $q = [char]34; \
             $tr = $bs + $q + '{}' + $bs + $q + ' --pipe'; \
             $createOut = & schtasks.exe /Create /TN '{}' /TR $tr /SC ONSTART /RU SYSTEM /RL HIGHEST /F 2>&1; \
             if ($LASTEXITCODE -ne 0) {{ throw (($createOut | Out-String).Trim()) }}; \
             try {{ \
               $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew; \
               Set-ScheduledTask -TaskName '{}' -Settings $s -ErrorAction SilentlyContinue | Out-Null \
             }} catch {{}}; \
             $runOut = & schtasks.exe /Run /TN '{}' 2>&1; \
             if ($LASTEXITCODE -ne 0) {{ throw (($runOut | Out-String).Trim()) }}",
            exe_str, SENSOR_TASK_NAME, SENSOR_TASK_NAME, SENSOR_TASK_NAME
        );

        run_ps_privileged(&ps_script)
    }
}

/// Disables and removes the opt-in elevated CPU Temp background helper task and stops any running `igt-sensor.exe` instance.
pub fn disable_cpu_temp_service() -> Result<(), String> {
    #[cfg(not(windows))]
    {
        return Err("Windows only".to_string());
    }

    #[cfg(windows)]
    {
        let ps_script = format!(
            "$ErrorActionPreference = 'Continue'; \
             & schtasks.exe /End /TN '{}' 2>&1 | Out-Null; \
             & schtasks.exe /Delete /TN '{}' /F 2>&1 | Out-Null; \
             Get-Process -Name 'igt-sensor' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; \
             Start-Sleep -Milliseconds 150; \
             exit 0",
            SENSOR_TASK_NAME, SENSOR_TASK_NAME
        );

        run_ps_privileged(&ps_script)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_powershell_single_quotes_safely() {
        assert_eq!(escape_ps_single_quoted("O'Brien"), "O''Brien");
        assert_eq!(escape_ps_single_quoted("plain"), "plain");
    }

    #[test]
    fn rejects_program_files_prefix_bypass_paths() {
        let root = std::path::Path::new(r"\\?\C:\Program Files");
        assert!(is_path_strictly_inside_dir(
            std::path::Path::new(r"\\?\C:\Program Files\In Game Tracker\binaries\igt-sensor.exe"),
            root,
        ));
        assert!(is_path_strictly_inside_dir(
            std::path::Path::new(r"\\?\c:\program files\igt\igt-sensor.exe"),
            root,
        ));
        assert!(!is_path_strictly_inside_dir(
            std::path::Path::new(r"\\?\C:\Program Files2\igt-sensor.exe"),
            root,
        ));
        assert!(!is_path_strictly_inside_dir(
            std::path::Path::new(r"\\?\C:\Program Files (x86)\In Game Tracker\igt-sensor.exe"),
            root,
        ));
        assert!(!is_path_strictly_inside_dir(
            std::path::Path::new(r"\\?\C:\Program Files"),
            root,
        ));
    }
}
