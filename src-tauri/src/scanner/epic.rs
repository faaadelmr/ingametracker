use super::{compute_dir_size, discover_executables, normalize_path, ScannedGame};
use serde::Deserialize;
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct EpicManifest {
    display_name: Option<String>,
    app_name: Option<String>,
    catalog_item_id: Option<String>,
    install_location: Option<String>,
    install_size: Option<i64>,
    launch_executable: Option<String>,
    #[serde(rename = "bIsIncompleteInstall")]
    is_incomplete: Option<bool>,
}

fn find_manifests_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        for sub in [
            "SOFTWARE\\WOW6432Node\\Epic Games\\EpicGamesLauncher",
            "SOFTWARE\\Epic Games\\EpicGamesLauncher",
        ] {
            if let Ok(key) = hklm.open_subkey(sub) {
                if let Ok(app_data) = key.get_value::<String, _>("AppDataPath") {
                    let p = PathBuf::from(app_data).join("Manifests");
                    if p.exists() {
                        return Some(p);
                    }
                }
            }
        }
    }

    let fallback = PathBuf::from(r"C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests");
    if fallback.exists() {
        Some(fallback)
    } else {
        None
    }
}

pub fn scan() -> Vec<ScannedGame> {
    let Some(manifests_dir) = find_manifests_dir() else {
        return Vec::new();
    };

    let Ok(entries) = fs::read_dir(&manifests_dir) else {
        return Vec::new();
    };

    let mut games = Vec::new();
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("item") {
            continue;
        }

        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<EpicManifest>(&content) else {
            continue;
        };

        if manifest.is_incomplete.unwrap_or(false) {
            continue;
        }

        let (Some(name), Some(install_loc)) = (manifest.display_name, manifest.install_location)
        else {
            continue;
        };

        let source_id = manifest
            .app_name
            .or(manifest.catalog_item_id)
            .unwrap_or_else(|| name.clone());

        let install_path = PathBuf::from(&install_loc);
        if !install_path.exists() {
            continue;
        }
        let mut executables = discover_executables(&install_path);

        // Put the official LaunchExecutable first if present
        if let Some(launch_exe) = manifest.launch_executable {
            let full_launch = normalize_path(&install_path.join(launch_exe));
            executables.retain(|e| !e.eq_ignore_ascii_case(&full_launch));
            if PathBuf::from(&full_launch).exists() {
                executables.insert(0, full_launch);
            }
        }

        let install_size = match manifest.install_size {
            Some(sz) if sz > 0 => sz,
            _ => compute_dir_size(&install_path),
        };

        games.push(ScannedGame {
            source: "epic".to_string(),
            source_id,
            name,
            install_dir: normalize_path(&install_path),
            install_size,
            executables,
            cover_url: None,
        });
    }

    games
}
