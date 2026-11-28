use crate::db::{Database, RemoteSyncPayload, SyncStateRecord};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const KEYRING_SERVICE: &str = "com.igt.ingametracker";
const KEYRING_USER: &str = "device_secret";
const HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub enabled: bool,
    pub supabase_url: Option<String>,
    pub account_id: Option<String>,
    pub device_id: String,
    pub device_name: String,
    pub sync_code_display: Option<String>,
    pub last_sync_at: Option<String>,
    pub pending_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub uploaded_games: usize,
    pub uploaded_sessions: usize,
    pub merged_games: usize,
    pub merged_sessions: usize,
    pub server_time: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterResponse {
    account_id: String,
    sync_code: String,
    device_secret: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaimResponse {
    account_id: String,
    device_secret: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RotateResponse {
    sync_code: String,
}

#[derive(Debug, Deserialize)]
struct ErrorResponse {
    error: Option<String>,
}

fn build_http_client() -> Result<reqwest::Client, String> {
    // Disable HTTP redirects so custom auth headers (`x-igt-device-secret`, `x-igt-device-id`)
    // can never be forwarded to a third-party redirect destination.
    reqwest::Client::builder()
        .connect_timeout(HTTP_CONNECT_TIMEOUT)
        .timeout(HTTP_REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {}", e))
}

/// Ensures any configured Supabase base URL is a clean HTTPS origin with no credentials, query, or fragment
/// to prevent device secret leakage over plaintext HTTP or URL manipulation.
pub fn validate_supabase_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if !trimmed.starts_with("https://") {
        return Err("Supabase URL must start with https://".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Invalid Supabase URL format".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "Invalid Supabase URL format".to_string())?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("Supabase URL must be a plain https:// host without credentials or query".to_string());
    }
    Ok(trimmed.to_string())
}

fn store_device_secret(secret: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
    entry.set_password(secret).map_err(|e| e.to_string())
}

fn load_device_secret() -> Result<String, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
    entry
        .get_password()
        .map_err(|_| "Device secret not found in Windows Credential Manager".to_string())
}

fn clear_device_secret() {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
        let _ = entry.delete_credential();
    }
}

pub fn resolve_supabase_url(db: &Database) -> Option<String> {
    if let Ok(Some(custom)) = db.get_setting_raw("supabase_url") {
        if let Ok(valid) = validate_supabase_url(&custom) {
            return Some(valid);
        }
    }
    if let Ok(env_url) = std::env::var("IGT_SUPABASE_URL") {
        if let Ok(valid) = validate_supabase_url(&env_url) {
            return Some(valid);
        }
    }
    option_env!("IGT_SUPABASE_URL")
        .and_then(|s| validate_supabase_url(s).ok())
}

fn functions_base(db: &Database) -> Result<String, String> {
    let base = resolve_supabase_url(db)
        .ok_or_else(|| "Supabase HTTPS URL is not configured.".to_string())?;
    Ok(format!("{}/functions/v1", base))
}

async fn parse_error(resp: reqwest::Response) -> String {
    let status = resp.status();
    if let Ok(body) = resp.json::<ErrorResponse>().await {
        if let Some(msg) = body.error {
            return format!("{} ({})", msg, status.as_u16());
        }
    }
    format!("Request failed with status {}", status)
}

pub fn get_status(db: &Database) -> Result<SyncStatus, String> {
    let state: SyncStateRecord = db.get_sync_state().map_err(|e| e.to_string())?;
    let pending_count = db.count_unsynced().map_err(|e| e.to_string())?;
    Ok(SyncStatus {
        enabled: state.account_id.is_some(),
        supabase_url: resolve_supabase_url(db),
        account_id: state.account_id,
        device_id: state.device_id,
        device_name: state.device_name,
        sync_code_display: state.sync_code_display,
        last_sync_at: state.last_sync_at,
        pending_count,
    })
}

pub async fn enable_sync(db: &Database) -> Result<SyncStatus, String> {
    let base = functions_base(db)?;
    let state = db.get_sync_state().map_err(|e| e.to_string())?;
    let client = build_http_client()?;

    let resp = client
        .post(format!("{}/register", base))
        .json(&serde_json::json!({
            "deviceId": state.device_id,
            "deviceName": state.device_name,
        }))
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e))?;

    if !resp.status().is_success() {
        return Err(parse_error(resp).await);
    }

    let reg: RegisterResponse = resp.json().await.map_err(|e| e.to_string())?;
    store_device_secret(&reg.device_secret)?;
    db.save_sync_account(&reg.account_id, Some(&reg.sync_code))
        .map_err(|e| e.to_string())?;

    // Perform initial sync right away
    let _ = sync_now(db).await;
    get_status(db)
}

pub async fn restore_with_code(db: &Database, sync_code: &str) -> Result<SyncResult, String> {
    let base = functions_base(db)?;
    let state = db.get_sync_state().map_err(|e| e.to_string())?;
    let client = build_http_client()?;

    let resp = client
        .post(format!("{}/claim", base))
        .json(&serde_json::json!({
            "syncCode": sync_code,
            "deviceId": state.device_id,
            "deviceName": state.device_name,
        }))
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e))?;

    if !resp.status().is_success() {
        return Err(parse_error(resp).await);
    }

    let claimed: ClaimResponse = resp.json().await.map_err(|e| e.to_string())?;
    store_device_secret(&claimed.device_secret)?;

    let cleaned = sync_code
        .to_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>();
    let formatted = if cleaned.len() == 8 {
        format!("{}-{}", &cleaned[..4], &cleaned[4..])
    } else {
        cleaned
    };

    db.save_sync_account(&claimed.account_id, Some(&formatted))
        .map_err(|e| e.to_string())?;

    sync_now(db).await
}

pub async fn rotate_code(db: &Database) -> Result<String, String> {
    let base = functions_base(db)?;
    let state = db.get_sync_state().map_err(|e| e.to_string())?;
    let secret = load_device_secret()?;
    let client = build_http_client()?;

    let resp = client
        .post(format!("{}/rotate-code", base))
        .header("x-igt-device-id", &state.device_id)
        .header("x-igt-device-secret", &secret)
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e))?;

    if !resp.status().is_success() {
        return Err(parse_error(resp).await);
    }

    let rotated: RotateResponse = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(account_id) = state.account_id {
        db.save_sync_account(&account_id, Some(&rotated.sync_code))
            .map_err(|e| e.to_string())?;
    }
    Ok(rotated.sync_code)
}

pub async fn sync_now(db: &Database) -> Result<SyncResult, String> {
    let base = functions_base(db)?;
    let state = db.get_sync_state().map_err(|e| e.to_string())?;
    if state.account_id.is_none() {
        return Err("Cloud sync is not enabled".to_string());
    }
    let secret = load_device_secret()?;
    let client = build_http_client()?;

    const MAX_BATCHES_PER_SYNC: usize = 60;
    let mut total_uploaded_games = 0usize;
    let mut total_uploaded_sessions = 0usize;
    let mut final_remote: Option<RemoteSyncPayload> = None;

    for batch_idx in 0..MAX_BATCHES_PER_SYNC {
        let (mut outbound, has_more) = db
            .get_unsynced_payload_chunked(crate::db_sync::SYNC_PAYLOAD_MAX_BYTES, false)
            .map_err(|e| e.to_string())?;

        // Download full remote dataset only on the final batch (saves bandwidth during large uploads)
        let is_final_batch = !has_more || batch_idx + 1 == MAX_BATCHES_PER_SYNC;
        outbound.download = is_final_batch;

        let batch_games = outbound.games.len();
        let batch_sessions = outbound.sessions.len();
        let profile_ids: Vec<String> = outbound
            .hardware_profiles
            .iter()
            .map(|p| p.id.clone())
            .collect();
        let game_ids: Vec<String> = outbound.games.iter().map(|g| g.id.clone()).collect();
        let session_ids: Vec<String> = outbound.sessions.iter().map(|s| s.id.clone()).collect();
        let benchmark_ids: Vec<String> = outbound.benchmarks.iter().map(|b| b.id.clone()).collect();

        let resp = client
            .post(format!("{}/sync", base))
            .header("x-igt-device-id", &state.device_id)
            .header("x-igt-device-secret", &secret)
            .json(&outbound)
            .send()
            .await
            .map_err(|e| format!("Network error: {}", e))?;

        if !resp.status().is_success() {
            return Err(parse_error(resp).await);
        }

        let remote: RemoteSyncPayload = resp.json().await.map_err(|e| e.to_string())?;
        db.mark_synced(
            &profile_ids,
            &game_ids,
            &session_ids,
            &benchmark_ids,
            &remote.server_time,
        )
        .map_err(|e| e.to_string())?;

        total_uploaded_games += batch_games;
        total_uploaded_sessions += batch_sessions;

        if is_final_batch {
            final_remote = Some(remote);
            break;
        }

        // Safety guard against stalling if a batch somehow uploaded 0 items while claiming more exist
        if profile_ids.is_empty()
            && game_ids.is_empty()
            && session_ids.is_empty()
            && benchmark_ids.is_empty()
        {
            final_remote = Some(remote);
            break;
        }
    }

    let remote = final_remote.ok_or_else(|| "Sync completed without server response".to_string())?;
    let (merged_games, merged_sessions) = db
        .merge_remote_sync_data(&remote)
        .map_err(|e| e.to_string())?;

    Ok(SyncResult {
        uploaded_games: total_uploaded_games,
        uploaded_sessions: total_uploaded_sessions,
        merged_games,
        merged_sessions,
        server_time: remote.server_time,
    })
}

pub async fn delete_cloud_data(db: &Database) -> Result<(), String> {
    let base = functions_base(db)?;
    let state = db.get_sync_state().map_err(|e| e.to_string())?;
    let secret = load_device_secret()?;
    let client = build_http_client()?;

    let resp = client
        .post(format!("{}/delete-account", base))
        .header("x-igt-device-id", &state.device_id)
        .header("x-igt-device-secret", &secret)
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e))?;

    if !resp.status().is_success() {
        return Err(parse_error(resp).await);
    }

    clear_device_secret();
    db.clear_sync_account().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_https_on_supabase_urls() {
        assert_eq!(
            validate_supabase_url("https://abc.supabase.co/").unwrap(),
            "https://abc.supabase.co"
        );
        assert!(validate_supabase_url("http://abc.supabase.co").is_err());
        assert!(validate_supabase_url("https://").is_err());
        assert!(validate_supabase_url("https://evil.com/ bad").is_err());
        assert!(validate_supabase_url("https://user:pass@abc.supabase.co").is_err());
        assert!(validate_supabase_url("https://abc.supabase.co?foo=bar").is_err());
        assert!(validate_supabase_url("https://abc.supabase.co#frag").is_err());
    }
}
