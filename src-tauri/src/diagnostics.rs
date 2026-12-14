use crate::llama::{bridge_log_path, llama_log_path, tail_log};
use crate::providers::read_cli_token_for_server;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use uuid::Uuid;

const MAX_EVENTS: usize = 80;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticEvent {
    pub id: String,
    pub at: String,
    pub severity: String, // "error" | "warning" | "info"
    pub category: String, // "sync_api" | "base_api" | "chat" | "bridge" | "ui"
    pub message: String,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub status_code: Option<u16>,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticBundle {
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub generated_at: String,
    pub connected_base: Option<String>,
    pub user_note: Option<String>,
    pub recent_events: Vec<DiagnosticEvent>,
    #[serde(default)]
    pub bridge_log_tail: Option<String>,
    #[serde(default)]
    pub llama_log_tail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubmitDiagnosticResult {
    pub report_id: String,
    pub created_at: Option<String>,
}

fn buffer() -> &'static Mutex<VecDeque<DiagnosticEvent>> {
    static BUF: OnceLock<Mutex<VecDeque<DiagnosticEvent>>> = OnceLock::new();
    BUF.get_or_init(|| Mutex::new(VecDeque::with_capacity(MAX_EVENTS)))
}

/// Redacts bearer tokens, API keys, passwords, and local user home paths so
/// diagnostic bundles never leak credentials or OS usernames.
pub fn redact_sensitive(raw: &str) -> String {
    let mut s = raw.to_string();

    if let Some(home) = dirs::home_dir() {
        let home_str = home.to_string_lossy();
        if !home_str.is_empty() && home_str.len() > 2 {
            s = s.replace(home_str.as_ref(), "~");
        }
    }

    // Redact Bearer tokens
    let mut out = String::with_capacity(s.len());
    let mut rest = s.as_str();
    while let Some(idx) = rest.to_ascii_lowercase().find("bearer ") {
        out.push_str(&rest[..idx + 7]);
        let after = &rest[idx + 7..];
        let token_len = after
            .bytes()
            .take_while(|b| !b.is_ascii_whitespace() && *b != b'"' && *b != b'\'' && *b != b',')
            .count();
        out.push_str("[REDACTED]");
        rest = &after[token_len..];
    }
    out.push_str(rest);

    // Redact known token prefixes (`oalo_`, `trn_`, `sk-`, `AIza`)
    let mut final_out = out;
    for prefix in ["oalo_cli_", "oalo_bot_", "oalo_sync_", "trn_", "sk-", "AIza"] {
        let mut rebuilt = String::with_capacity(final_out.len());
        let mut cur = final_out.as_str();
        while let Some(pos) = cur.find(prefix) {
            rebuilt.push_str(&cur[..pos]);
            let after = &cur[pos..];
            let tok_len = after
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-' || *b == b'.')
                .count();
            if tok_len >= prefix.len() + 6 {
                rebuilt.push_str("[REDACTED_TOKEN]");
                cur = &after[tok_len..];
            } else {
                rebuilt.push_str(&after[..prefix.len()]);
                cur = &after[prefix.len()..];
            }
        }
        rebuilt.push_str(cur);
        final_out = rebuilt;
    }

    final_out
}

pub fn record_event(
    severity: &str,
    category: &str,
    message: &str,
    endpoint: Option<&str>,
    status_code: Option<u16>,
    detail: Option<&str>,
) -> DiagnosticEvent {
    let ev = DiagnosticEvent {
        id: format!("ev_{}", &Uuid::new_v4().to_string()[..8]),
        at: Utc::now().to_rfc3339(),
        severity: match severity {
            "info" | "warning" | "error" => severity.to_string(),
            _ => "error".to_string(),
        },
        category: category.chars().take(40).collect(),
        message: redact_sensitive(message).chars().take(500).collect(),
        endpoint: endpoint.map(|e| redact_sensitive(e).chars().take(200).collect()),
        status_code,
        detail: detail.map(|d| redact_sensitive(d).chars().take(1200).collect()),
    };

    if let Ok(mut guard) = buffer().lock() {
        if guard.len() >= MAX_EVENTS {
            guard.pop_front();
        }
        guard.push_back(ev.clone());
    }

    ev
}

pub fn list_events() -> Vec<DiagnosticEvent> {
    buffer()
        .lock()
        .map(|g| g.iter().rev().cloned().collect())
        .unwrap_or_default()
}

pub fn clear_events() {
    if let Ok(mut guard) = buffer().lock() {
        guard.clear();
    }
}

pub fn build_bundle(
    connected_base: Option<&str>,
    user_note: Option<&str>,
    include_logs: bool,
) -> DiagnosticBundle {
    let base_host = connected_base
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|u| {
            u.trim_start_matches("https://")
                .trim_start_matches("http://")
                .split('/')
                .next()
                .unwrap_or(u)
                .to_string()
        });

    let (bridge_log_tail, llama_log_tail) = if include_logs {
        let b = tail_log(&bridge_log_path(), 40);
        let l = tail_log(&llama_log_path(), 40);
        (
            if b.trim().is_empty() {
                None
            } else {
                Some(redact_sensitive(&b))
            },
            if l.trim().is_empty() {
                None
            } else {
                Some(redact_sensitive(&l))
            },
        )
    } else {
        (None, None)
    };

    DiagnosticBundle {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        generated_at: Utc::now().to_rfc3339(),
        connected_base: base_host,
        user_note: user_note
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|n| redact_sensitive(n).chars().take(1500).collect()),
        recent_events: list_events(),
        bridge_log_tail,
        llama_log_tail,
    }
}

pub async fn submit_report(
    server_url: &str,
    user_note: Option<&str>,
    include_logs: bool,
) -> Result<SubmitDiagnosticResult, String> {
    let clean = server_url.trim().trim_end_matches('/');
    if clean.is_empty() {
        return Err("Connect an Oalo Base first, or use Copy Bug Bundle offline.".to_string());
    }
    let token = read_cli_token_for_server(clean).ok_or_else(|| {
        format!("No CLI token found for {clean}. Run `oalo login` or use Copy Bug Bundle.")
    })?;

    let bundle = build_bundle(Some(clean), user_note, include_logs);
    let last_err = bundle.recent_events.first();
    let payload = json!({
        "source": "desktop_report",
        "severity": "error",
        "category": last_err.map(|e| e.category.as_str()).unwrap_or("desktop_support"),
        "endpoint": last_err.and_then(|e| e.endpoint.as_deref()),
        "http_status": last_err.and_then(|e| e.status_code),
        "message": last_err
            .map(|e| e.message.as_str())
            .or(bundle.user_note.as_deref())
            .unwrap_or("User-submitted Oalo Desktop diagnostic bundle"),
        "app_version": bundle.app_version,
        "os": format!("{}/{}", bundle.os, bundle.arch),
        "user_note": bundle.user_note,
        "recent_events": bundle.recent_events,
        "bridge_log_tail": bundle.bridge_log_tail,
        "llama_log_tail": bundle.llama_log_tail,
        "generated_at": bundle.generated_at,
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let url = format!("{clean}/api/cli/v1/diagnostics");
    let resp = client
        .post(&url)
        .bearer_auth(&token)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Could not reach {url}: {e}"))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Base returned HTTP {} when submitting report: {}",
            status.as_u16(),
            body_text.chars().take(240).collect::<String>()
        ));
    }

    let parsed: Value = serde_json::from_str(&body_text).unwrap_or_default();
    let report_id = parsed["report_id"]
        .as_str()
        .unwrap_or("diag_submitted")
        .to_string();
    let created_at = parsed["created_at"].as_str().map(|s| s.to_string());
    Ok(SubmitDiagnosticResult {
        report_id,
        created_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_and_builds_clean_bundle() {
        let dirty = "Authorization: Bearer eyJhbGciOi.secret.sig failed with oalo_cli_abcdef123456 and sk-livekey1234567890";
        let clean = redact_sensitive(dirty);
        assert!(!clean.contains("eyJhbGciOi"));
        assert!(!clean.contains("oalo_cli_abcdef123456"));
        assert!(!clean.contains("sk-livekey1234567890"));
        assert!(clean.contains("Bearer [REDACTED]"));
        assert!(clean.contains("[REDACTED_TOKEN]"));

        clear_events();
        record_event(
            "error",
            "sync_api",
            "HTTP 502 from /api/sync/v1/orders Bearer secret123",
            Some("POST /api/sync/v1/orders"),
            Some(502),
            None,
        );
        let bundle = build_bundle(Some("https://demo-base.oalo.ai"), Some("Order sync failed"), false);
        assert_eq!(bundle.connected_base.as_deref(), Some("demo-base.oalo.ai"));
        assert_eq!(bundle.recent_events.len(), 1);
        assert!(!bundle.recent_events[0].message.contains("secret123"));
        clear_events();
    }
}
