use super::{compute_dir_size, discover_executables, normalize_path, ScannedGame};
use std::collections::HashMap;
use std::path::PathBuf;

pub fn scan() -> Vec<ScannedGame> {
    #[cfg(not(windows))]
    {
        return Vec::new();
    }

    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);

        // Build lookup from Uninstall entries: "Uplay Install <id>" -> (DisplayName, EstimatedSizeBytes)
        let mut uninstall_info: HashMap<String, (String, i64)> = HashMap::new();
        if let Ok(uninstall_key) =
            hklm.open_subkey("SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall")
        {
            for sub_name in uninstall_key.enum_keys().filter_map(|k| k.ok()) {
                if let Some(id) = sub_name.strip_prefix("Uplay Install ") {
                    if let Ok(sub) = uninstall_key.open_subkey(&sub_name) {
                        let name = sub.get_value::<String, _>("DisplayName").unwrap_or_default();
                        let size_kb = sub.get_value::<u32, _>("EstimatedSize").unwrap_or(0) as i64;
                        if !name.is_empty() {
                            uninstall_info.insert(id.to_string(), (name, size_kb * 1024));
                        }
                    }
                }
            }
        }

        let Ok(installs_key) = hklm.open_subkey("SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs")
        else {
            return Vec::new();
        };

        let mut games = Vec::new();
        for id in installs_key.enum_keys().filter_map(|k| k.ok()) {
            let Ok(sub) = installs_key.open_subkey(&id) else {
                continue;
            };
            let Ok(install_dir_raw) = sub.get_value::<String, _>("InstallDir") else {
                continue;
            };
            let install_path = PathBuf::from(&install_dir_raw);
            if !install_path.exists() {
                continue;
            }

            let (name, estimated_size) = uninstall_info.get(&id).cloned().unwrap_or_else(|| {
                let fallback_name = install_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&id)
                    .to_string();
                (fallback_name, 0)
            });

            let install_size = if estimated_size > 0 {
                estimated_size
            } else {
                compute_dir_size(&install_path)
            };

            let executables = discover_executables(&install_path);
            games.push(ScannedGame {
                source: "ubisoft".to_string(),
                source_id: id,
                name,
                install_dir: normalize_path(&install_path),
                install_size,
                executables,
                cover_url: None,
            });
        }

        games
    }
}
