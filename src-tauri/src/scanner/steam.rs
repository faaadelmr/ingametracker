use super::{compute_dir_size, discover_executables, normalize_path, ScannedGame};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

/// Known non-game Steam tool AppIDs (Steamworks Common Redistributables, etc.)
const IGNORED_APP_IDS: &[&str] = &["228980"];

fn find_steam_root() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey("Software\\Valve\\Steam") {
            if let Ok(path) = key.get_value::<String, _>("SteamPath") {
                let p = PathBuf::from(path);
                if p.exists() {
                    return Some(p);
                }
            }
        }

        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        for sub in [
            "SOFTWARE\\WOW6432Node\\Valve\\Steam",
            "SOFTWARE\\Valve\\Steam",
        ] {
            if let Ok(key) = hklm.open_subkey(sub) {
                if let Ok(path) = key.get_value::<String, _>("InstallPath") {
                    let p = PathBuf::from(path);
                    if p.exists() {
                        return Some(p);
                    }
                }
            }
        }
    }

    let fallback = PathBuf::from(r"C:\Program Files (x86)\Steam");
    if fallback.exists() {
        Some(fallback)
    } else {
        None
    }
}

/// Extract quoted key-value pairs from a Valve VDF/ACF line: `"key"   "value"`
fn parse_vdf_kv(line: &str) -> Option<(String, String)> {
    let mut parts = Vec::with_capacity(2);
    let mut chars = line.chars().peekable();

    while let Some(c) = chars.next() {
        if c == '"' {
            let mut buf = String::new();
            while let Some(ch) = chars.next() {
                if ch == '\\' {
                    if let Some(next_ch) = chars.next() {
                        buf.push(next_ch);
                    }
                } else if ch == '"' {
                    break;
                } else {
                    buf.push(ch);
                }
            }
            parts.push(buf);
            if parts.len() == 2 {
                break;
            }
        }
    }

    if parts.len() == 2 {
        Some((parts[0].clone(), parts[1].clone()))
    } else {
        None
    }
}

fn collect_library_folders(steam_root: &Path) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut folders = Vec::new();

    let mut push_unique = |p: PathBuf| {
        let key = normalize_path(&p).to_lowercase();
        if seen.insert(key) && p.exists() {
            folders.push(p);
        }
    };

    push_unique(steam_root.to_path_buf());

    let vdf_path = steam_root.join("steamapps").join("libraryfolders.vdf");
    if let Ok(content) = fs::read_to_string(&vdf_path) {
        for line in content.lines() {
            if let Some((k, v)) = parse_vdf_kv(line) {
                if k.eq_ignore_ascii_case("path") {
                    push_unique(PathBuf::from(v));
                }
            }
        }
    }

    folders
}

fn parse_acf(acf_path: &Path, steamapps_dir: &Path) -> Option<ScannedGame> {
    let content = fs::read_to_string(acf_path).ok()?;
    let mut appid = String::new();
    let mut name = String::new();
    let mut installdir = String::new();
    let mut size_on_disk: i64 = 0;

    for line in content.lines() {
        if let Some((k, v)) = parse_vdf_kv(line) {
            match k.to_lowercase().as_str() {
                "appid" => appid = v,
                "name" => name = v,
                "installdir" => installdir = v,
                "sizeondisk" => size_on_disk = v.parse::<i64>().unwrap_or(0),
                _ => {}
            }
        }
    }

    if appid.is_empty() || name.is_empty() || installdir.is_empty() {
        return None;
    }

    if IGNORED_APP_IDS.contains(&appid.as_str()) {
        return None;
    }

    let lower_name = name.to_lowercase();
    if lower_name.starts_with("proton ") || lower_name.starts_with("steam linux runtime") {
        return None;
    }

    let full_dir = steamapps_dir.join("common").join(&installdir);
    if !full_dir.exists() {
        return None;
    }

    let install_size = if size_on_disk > 0 {
        size_on_disk
    } else {
        compute_dir_size(&full_dir)
    };

    let executables = discover_executables(&full_dir);
    let cover_url = Some(format!(
        "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{}/header.jpg",
        appid
    ));

    Some(ScannedGame {
        source: "steam".to_string(),
        source_id: appid,
        name,
        install_dir: normalize_path(&full_dir),
        install_size,
        executables,
        cover_url,
    })
}

pub fn scan() -> Vec<ScannedGame> {
    let Some(steam_root) = find_steam_root() else {
        return Vec::new();
    };

    let mut games = Vec::new();
    for library in collect_library_folders(&steam_root) {
        let steamapps = library.join("steamapps");
        let Ok(entries) = fs::read_dir(&steamapps) else {
            continue;
        };

        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            if file_name.starts_with("appmanifest_") && file_name.ends_with(".acf") {
                if let Some(game) = parse_acf(&path, &steamapps) {
                    games.push(game);
                }
            }
        }
    }

    games
}
