pub mod epic;
pub mod steam;
pub mod ubisoft;
pub mod xbox;

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedGame {
    pub source: String,
    pub source_id: String,
    pub name: String,
    pub install_dir: String,
    pub install_size: i64,
    pub executables: Vec<String>,
    pub cover_url: Option<String>,
}

/// Patterns of helper/redist/crash/anti-cheat executables that should NOT be
/// treated as the primary game process.
const IGNORED_EXE_PATTERNS: &[&str] = &[
    "unins",
    "uninstall",
    "crashpad",
    "crashreport",
    "crashhandler",
    "unitycrashhandler",
    "ue4prereq",
    "ueprereq",
    "vcredist",
    "vc_redist",
    "dxsetup",
    "directx",
    "dotnetfx",
    "ndp",
    "easyanticheat",
    "battleye",
    "beservice",
    "beclient",
    "installscript",
    "setup",
    "redist",
    "physx",
    "openal",
    "7za",
    "zfgamebrowser",
    "cefprocess",
    "webhelper",
    "activationui",
    "cleanup",
    "touchup",
    "updater",
    "patcher",
];

pub fn is_ignored_executable(path: &Path) -> bool {
    let lower_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();

    if !lower_name.ends_with(".exe") {
        return true;
    }

    let lower_full = path.to_string_lossy().to_lowercase();
    if lower_full.contains("\\_commonredist\\")
        || lower_full.contains("\\redist\\")
        || lower_full.contains("\\directx\\")
        || lower_full.contains("\\support\\")
        || lower_full.contains("\\easyanticheat\\")
        || lower_full.contains("\\battleye\\")
    {
        return true;
    }

    IGNORED_EXE_PATTERNS
        .iter()
        .any(|pat| lower_name.contains(pat))
}

/// Discover candidate game executables inside `install_dir` (max depth 4).
pub fn discover_executables(install_dir: &Path) -> Vec<String> {
    if !install_dir.exists() {
        return Vec::new();
    }

    let mut candidates: Vec<(u64, String)> = Vec::new();
    let mut fallback: Vec<(u64, String)> = Vec::new();
    for entry in WalkDir::new(install_dir)
        .max_depth(4)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_exe = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("exe"))
            .unwrap_or(false);
        if !is_exe {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let norm = normalize_path(path);
        if is_ignored_executable(path) {
            fallback.push((size, norm));
        } else {
            candidates.push((size, norm));
        }
    }

    if candidates.is_empty() {
        candidates = fallback;
    }

    // Sort largest executable first (game binaries are usually larger than launchers)
    candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
    candidates.into_iter().map(|(_, p)| p).collect()
}

pub fn normalize_path(path: &Path) -> String {
    let s = path.to_string_lossy().replace('/', "\\");
    s.trim_end_matches('\\').to_string()
}

/// Compute total directory size in bytes (best-effort, skips unreadable entries).
pub fn compute_dir_size(dir: &Path) -> i64 {
    if !dir.exists() {
        return 0;
    }
    let mut total: u64 = 0;
    for entry in WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_file() {
            total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
        }
    }
    total.min(i64::MAX as u64) as i64
}

pub fn scan_all_libraries() -> Vec<ScannedGame> {
    let mut games = Vec::new();
    games.extend(steam::scan());
    games.extend(epic::scan());
    games.extend(ubisoft::scan());
    games.extend(xbox::scan());
    games
}

pub fn build_manual_game(name: String, exe_path: &str) -> Result<ScannedGame, String> {
    let exe = PathBuf::from(exe_path);
    if !exe.exists() || !exe.is_file() {
        return Err(format!("Executable not found: {}", exe_path));
    }

    let install_dir = exe
        .parent()
        .map(normalize_path)
        .unwrap_or_else(|| normalize_path(&exe));

    let install_size = exe
        .parent()
        .map(compute_dir_size)
        .unwrap_or_else(|| exe.metadata().map(|m| m.len() as i64).unwrap_or(0));

    let normalized_exe = normalize_path(&exe);
    Ok(ScannedGame {
        source: "manual".to_string(),
        source_id: normalized_exe.to_lowercase(),
        name: name.trim().to_string(),
        install_dir,
        install_size,
        executables: vec![normalized_exe],
        cover_url: None,
    })
}

/// Split CamelCase names like "ForHonor" -> "For Honor" for better store search matching.
fn normalize_search_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 4);
    let chars: Vec<char> = name.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if i > 0 && c.is_uppercase() && chars[i - 1].is_lowercase() {
            out.push(' ');
        }
        out.push(c);
    }
    out
}

#[derive(Deserialize)]
struct SteamSearchItem {
    id: u64,
}

#[derive(Deserialize)]
struct SteamSearchResponse {
    items: Option<Vec<SteamSearchItem>>,
}

fn build_cover_http_client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(3))
        .timeout(std::time::Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()
}

/// Internal helper that reuses a shared HTTP client and distinguishes transport errors (offline)
/// from "game not found on Steam" so batch scans can abort quickly when offline.
async fn fetch_cover_with_client(
    client: &reqwest::Client,
    name: &str,
) -> Result<Option<String>, ()> {
    let query = normalize_search_name(name);
    let resp = client
        .get("https://store.steampowered.com/api/storesearch/")
        .query(&[("term", query.as_str()), ("l", "english"), ("cc", "US")])
        .send()
        .await
        .map_err(|_| ())?;

    if !resp.status().is_success() {
        return Ok(None);
    }

    let parsed: SteamSearchResponse = match resp.json().await {
        Ok(p) => p,
        Err(_) => return Ok(None),
    };
    let Some(app_id) = parsed.items.and_then(|v| v.into_iter().next()).map(|i| i.id) else {
        return Ok(None);
    };
    Ok(Some(format!(
        "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{}/header.jpg",
        app_id
    )))
}

/// Auto-fetch HD cover art from Steam's public Store Search API (no API key required)
/// for non-Steam games (Epic, Ubisoft, Xbox, Manual). Best-effort; silently skips if offline.
pub async fn fetch_cover_for_name(name: &str) -> Option<String> {
    let client = build_cover_http_client()?;
    fetch_cover_with_client(&client, name).await.ok().flatten()
}

/// Resolves missing covers concurrently (bounded to 5 requests per wave) using a single shared HTTP client,
/// skipping games that already have a cached `cover_url` in SQLite and aborting early if offline.
pub async fn resolve_missing_covers(
    games: &mut [ScannedGame],
    existing_covers: &std::collections::HashMap<(String, String), String>,
) {
    let mut missing_indices: Vec<usize> = Vec::new();
    for (idx, g) in games.iter_mut().enumerate() {
        if g.cover_url.is_none() {
            if let Some(cached) = existing_covers.get(&(g.source.clone(), g.source_id.clone())) {
                g.cover_url = Some(cached.clone());
            } else {
                missing_indices.push(idx);
            }
        }
    }

    if missing_indices.is_empty() {
        return;
    }

    let Some(client) = build_cover_http_client() else {
        return;
    };

    const MAX_CONCURRENCY: usize = 5;
    let mut consecutive_net_errors = 0usize;

    for chunk in missing_indices.chunks(MAX_CONCURRENCY) {
        if consecutive_net_errors >= 3 {
            log::info!("Aborting remaining cover art fetches (network appears offline)");
            break;
        }

        let mut handles = Vec::with_capacity(chunk.len());
        for &idx in chunk {
            let client_cloned = client.clone();
            let name = games[idx].name.clone();
            handles.push((
                idx,
                tauri::async_runtime::spawn(async move {
                    fetch_cover_with_client(&client_cloned, &name).await
                }),
            ));
        }

        let mut wave_all_failed = true;
        for (idx, handle) in handles {
            match handle.await {
                Ok(Ok(url_opt)) => {
                    wave_all_failed = false;
                    consecutive_net_errors = 0;
                    if let Some(url) = url_opt {
                        games[idx].cover_url = Some(url);
                    }
                }
                Ok(Err(())) | Err(_) => {
                    consecutive_net_errors += 1;
                }
            }
        }

        if wave_all_failed && consecutive_net_errors >= 3 {
            log::info!("Aborting remaining cover art fetches (network appears offline)");
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_local_libraries_without_panicking() {
        let games = scan_all_libraries();
        println!("Scanned {} total games:", games.len());
        for g in &games {
            println!(
                "  [{}] {} ({:.2} GB, {} exes)",
                g.source,
                g.name,
                g.install_size as f64 / (1024.0 * 1024.0 * 1024.0),
                g.executables.len()
            );
        }
    }
}
