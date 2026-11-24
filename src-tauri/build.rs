use std::fs;
use std::path::Path;

fn main() {
    // Load IGT_SUPABASE_URL from ../.env during dev builds if not already set in environment
    println!("cargo:rerun-if-changed=../.env");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    println!("cargo:rerun-if-changed=icons/128x128@2x.png");
    if std::env::var("IGT_SUPABASE_URL").is_err() {
        let env_path = Path::new("../.env");
        if let Ok(content) = fs::read_to_string(env_path) {
            for line in content.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    continue;
                }
                if let Some((k, v)) = trimmed.split_once('=') {
                    if k.trim() == "IGT_SUPABASE_URL" {
                        let val = v.trim().trim_matches('"').trim_matches('\'');
                        if !val.is_empty() {
                            println!("cargo:rustc-env=IGT_SUPABASE_URL={}", val);
                        }
                    }
                }
            }
        }
    }

    tauri_build::build()
}
