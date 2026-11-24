use super::{compute_dir_size, discover_executables, normalize_path, ScannedGame};
use std::fs;
use std::path::{Path, PathBuf};

fn extract_tag_attr(xml: &str, tag: &str, attr: &str) -> Option<String> {
    let open = format!("<{}", tag);
    let tag_start = xml.find(&open)?;
    let tag_rest = &xml[tag_start..];
    let tag_end = tag_rest.find('>')?;
    let tag_slice = &tag_rest[..tag_end];

    let needle = format!("{}=\"", attr);
    let start = tag_slice.find(&needle)? + needle.len();
    let rest = &tag_slice[start..];
    let end = rest.find('"')?;
    let val = rest[..end].trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

fn scan_xbox_root(root: &Path) -> Vec<ScannedGame> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };

    let mut games = Vec::new();
    for entry in entries.filter_map(|e| e.ok()) {
        let game_dir = entry.path();
        if !game_dir.is_dir() {
            continue;
        }

        let content_dir = game_dir.join("Content");
        let search_dir = if content_dir.exists() {
            content_dir
        } else {
            game_dir.clone()
        };

        let config_path = search_dir.join("MicrosoftGame.config");
        let config_xml = fs::read_to_string(&config_path).ok();

        let fallback_name = game_dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Xbox Game")
            .to_string();

        let name = config_xml
            .as_deref()
            .and_then(|xml| extract_tag_attr(xml, "ShellVisuals", "DefaultDisplayName"))
            .filter(|n| !n.starts_with("ms-resource:"))
            .unwrap_or(fallback_name.clone());

        let source_id = config_xml
            .as_deref()
            .and_then(|xml| extract_tag_attr(xml, "Identity", "Name"))
            .unwrap_or_else(|| fallback_name.to_lowercase());

        let mut executables = discover_executables(&search_dir);

        // Prefer executable listed in MicrosoftGame.config if found
        if let Some(ref xml) = config_xml {
            if let Some(exe_name) = extract_tag_attr(xml, "Executable", "Name") {
                if exe_name.to_lowercase().ends_with(".exe") {
                    let candidate = normalize_path(&search_dir.join(&exe_name));
                    if PathBuf::from(&candidate).exists() {
                        executables.retain(|e| !e.eq_ignore_ascii_case(&candidate));
                        executables.insert(0, candidate);
                    }
                }
            }
        }

        if executables.is_empty() {
            continue;
        }

        let install_size = compute_dir_size(&game_dir);
        games.push(ScannedGame {
            source: "xbox".to_string(),
            source_id,
            name,
            install_dir: normalize_path(&game_dir),
            install_size,
            executables,
            cover_url: None,
        });
    }

    games
}

pub fn scan() -> Vec<ScannedGame> {
    let mut games = Vec::new();
    for drive in 'C'..='Z' {
        let xbox_dir = PathBuf::from(format!("{}:\\XboxGames", drive));
        if xbox_dir.exists() {
            games.extend(scan_xbox_root(&xbox_dir));
        }
    }
    games
}
