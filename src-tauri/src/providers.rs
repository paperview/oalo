use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
pub struct LocalServerInfo {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub reachable: bool,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalCliTool {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub installed: bool,
    pub category: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectedBaseInfo {
    pub workspace: String,
    pub server_url: String,
    pub reachable: bool,
    pub has_cli_token: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BaseHostedModel {
    pub id: String,
    pub label: String,
    pub short_label: String,
    pub provider: String,
    pub context_window: Option<u64>,
    pub vision: bool,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BaseModelCatalog {
    pub server_url: String,
    pub default_model: Option<String>,
    pub privacy_mode: String,
    pub models: Vec<BaseHostedModel>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalEnvironment {
    pub servers: Vec<LocalServerInfo>,
    pub clis: Vec<LocalCliTool>,
    pub connected_bases: Vec<ConnectedBaseInfo>,
}

/// Build an augmented PATH so macOS/Linux GUI launches still find Homebrew, nvm, Cargo, and ~/.oalo/bin.
pub fn augmented_path() -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        parts.push(
            home.join(".oalo")
                .join("runtime")
                .join("llama")
                .to_string_lossy()
                .to_string(),
        );
        parts.push(home.join(".oalo").join("bin").to_string_lossy().to_string());
        parts.push(home.join(".local").join("bin").to_string_lossy().to_string());
        parts.push(home.join(".cargo").join("bin").to_string_lossy().to_string());
        parts.push(home.join(".bun").join("bin").to_string_lossy().to_string());
        let nvm_versions = home.join(".nvm").join("versions").join("node");
        if let Ok(entries) = std::fs::read_dir(&nvm_versions) {
            let mut vers: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
            vers.sort();
            if let Some(latest) = vers.last() {
                parts.push(latest.join("bin").to_string_lossy().to_string());
            }
        }
    }
    parts.push("/opt/homebrew/bin".to_string());
    parts.push("/usr/local/bin".to_string());
    parts.push("/usr/bin".to_string());
    parts.push("/bin".to_string());
    if let Ok(existing) = std::env::var("PATH") {
        parts.push(existing);
    }
    let sep = if cfg!(windows) { ";" } else { ":" };
    parts.join(sep)
}

pub fn find_binary(name: &str) -> Option<String> {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let path_env = augmented_path();
    for dir in path_env.split(sep) {
        if dir.is_empty() {
            continue;
        }
        let candidate = PathBuf::from(dir).join(name);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
        if cfg!(windows) {
            for ext in ["exe", "cmd", "bat"] {
                let win_cand = PathBuf::from(dir).join(format!("{name}.{ext}"));
                if win_cand.is_file() {
                    return Some(win_cand.to_string_lossy().to_string());
                }
            }
        }
    }
    // Fallback to `which`
    if !cfg!(windows) {
        if let Ok(out) = Command::new("which")
            .arg(name)
            .env("PATH", &path_env)
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
    }
    None
}

async fn probe_endpoint(client: &reqwest::Client, id: &str, name: &str, base_url: &str) -> LocalServerInfo {
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let mut models = Vec::new();
    let mut reachable = false;

    if let Ok(resp) = client.get(&url).timeout(Duration::from_millis(1200)).send().await {
        if resp.status().is_success() {
            reachable = true;
            if let Ok(val) = resp.json::<Value>().await {
                let list = val
                    .get("data")
                    .and_then(|v| v.as_array())
                    .or_else(|| val.get("models").and_then(|v| v.as_array()));
                if let Some(arr) = list {
                    for item in arr {
                        if let Some(s) = item.as_str() {
                            if !s.is_empty() {
                                models.push(s.to_string());
                            }
                        } else if let Some(id_str) = item
                            .get("id")
                            .or_else(|| item.get("name"))
                            .and_then(|v| v.as_str())
                        {
                            if !id_str.is_empty() {
                                models.push(id_str.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    LocalServerInfo {
        id: id.to_string(),
        name: name.to_string(),
        base_url: base_url.to_string(),
        reachable,
        models,
    }
}

fn workspace_label_from_url(url: &str) -> String {
    let trimmed = url
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or(url);
    trimmed
        .strip_suffix(".oalo.ai")
        .unwrap_or(trimmed)
        .to_string()
}

/// Parse `~/.oalo/credentials.json` content into non-secret `ConnectedBaseInfo` entries,
/// sorted newest `saved_at` first so the most recently logged-in Base is always the default.
pub(crate) fn parse_credentials_json(raw: &str) -> Vec<ConnectedBaseInfo> {
    let mut rows: Vec<(String, ConnectedBaseInfo)> = Vec::new();
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(obj) = val.as_object() else {
        return Vec::new();
    };
    let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (key, entry) in obj {
        let server_url = key
            .split('#')
            .next()
            .unwrap_or("")
            .trim()
            .trim_end_matches('/');
        if server_url.is_empty()
            || !(server_url.starts_with("http://") || server_url.starts_with("https://"))
        {
            continue;
        }
        let has_cli = entry
            .get("cli")
            .and_then(|c| c.get("token"))
            .and_then(|t| t.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let has_sync = entry
            .get("sync")
            .and_then(|c| c.get("token"))
            .and_then(|t| t.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
            || entry
                .get("token")
                .and_then(|t| t.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
        if !has_cli && !has_sync {
            continue;
        }
        let saved_at = [
            entry.get("cli").and_then(|c| c.get("saved_at")).and_then(|v| v.as_str()),
            entry.get("sync").and_then(|c| c.get("saved_at")).and_then(|v| v.as_str()),
            entry.get("saved_at").and_then(|v| v.as_str()),
        ]
        .into_iter()
        .flatten()
        .max()
        .unwrap_or("")
        .to_string();

        if let Some(&idx) = seen.get(server_url) {
            if has_cli {
                rows[idx].1.has_cli_token = true;
            }
            if saved_at > rows[idx].0 {
                rows[idx].0 = saved_at;
            }
        } else {
            seen.insert(server_url.to_string(), rows.len());
            rows.push((
                saved_at,
                ConnectedBaseInfo {
                    workspace: workspace_label_from_url(server_url),
                    server_url: server_url.to_string(),
                    reachable: false,
                    has_cli_token: has_cli,
                },
            ));
        }
    }
    // Sort newest saved_at first (CLI-token bases preferred on ties)
    rows.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.has_cli_token.cmp(&a.1.has_cli_token))
            .then_with(|| a.1.workspace.cmp(&b.1.workspace))
    });
    rows.into_iter().map(|(_, info)| info).collect()
}

fn read_connected_bases() -> Vec<ConnectedBaseInfo> {
    let oalo_home = crate::llama::oalo_home_dir();

    // 1. Primary store used by `oalo login`: ~/.oalo/credentials.json
    //    Shape: { "<serverUrl>#<appId|->": { "cli": { "token": "..." }, "sync": { "token": "..." } } }
    //    Only extract non-secret display metadata (never return token values).
    let creds_path = oalo_home.join("credentials.json");
    let mut out = match std::fs::read_to_string(&creds_path) {
        Ok(raw) => parse_credentials_json(&raw),
        Err(_) => Vec::new(),
    };

    // 2. Legacy fallback: ~/.oalo/tokens.json
    let tokens_path = oalo_home.join("tokens.json");
    if let Ok(raw) = std::fs::read_to_string(&tokens_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(obj) = val.as_object() {
                for (workspace, entry) in obj {
                    if let Some(server_url) = entry
                        .get("server_url")
                        .or_else(|| entry.get("url"))
                        .and_then(|v| v.as_str())
                    {
                        let clean = server_url.trim().trim_end_matches('/');
                        if !clean.is_empty() && !out.iter().any(|b| b.server_url == clean) {
                            out.push(ConnectedBaseInfo {
                                workspace: workspace.clone(),
                                server_url: clean.to_string(),
                                reachable: false,
                                has_cli_token: true,
                            });
                        }
                    }
                }
            }
        }
    }

    out
}

async fn probe_base_health(
    client: &reqwest::Client,
    mut base: ConnectedBaseInfo,
) -> ConnectedBaseInfo {
    let url = format!("{}/health", base.server_url.trim_end_matches('/'));
    if let Ok(resp) = client
        .get(&url)
        .timeout(Duration::from_millis(1500))
        .send()
        .await
    {
        base.reachable = resp.status().is_success();
    }
    base
}

pub async fn discover_environment() -> LocalEnvironment {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1500))
        .build()
        .unwrap_or_default();

    let raw_bases = read_connected_bases();
    let bases_fut = futures_util::future::join_all(
        raw_bases.into_iter().map(|b| probe_base_health(&client, b)),
    );

    let (atomic, llama, ollama, lmstudio, connected_bases) = tokio::join!(
        probe_endpoint(&client, "atomic", "Atomic Chat", "http://127.0.0.1:1337/v1"),
        probe_endpoint(&client, "llama", "Oalo Runtime (llama.cpp)", "http://127.0.0.1:8080/v1"),
        probe_endpoint(&client, "ollama", "Ollama", "http://127.0.0.1:11434/v1"),
        probe_endpoint(&client, "lmstudio", "LM Studio", "http://127.0.0.1:1234/v1"),
        bases_fut,
    );

    let cli_defs = [
        ("llama-server", "llama.cpp Server", "inference"),
        ("ollama", "Ollama", "inference"),
        ("claude", "Claude Code", "agent"),
        ("codex", "OpenAI Codex", "agent"),
        ("opencode", "OpenCode", "agent"),
        ("oalo", "Oalo CLI", "oalo"),
        ("oalo-coord", "Oalo Harmony Engine", "oalo"),
    ];

    let clis = cli_defs
        .into_iter()
        .map(|(id, name, cat)| {
            let path = if id == "oalo-coord" {
                crate::harmony::resolve_coord_bin(None).ok()
            } else {
                find_binary(id)
            };
            LocalCliTool {
                id: id.to_string(),
                name: name.to_string(),
                installed: path.is_some(),
                path,
                category: cat.to_string(),
            }
        })
        .collect();

    LocalEnvironment {
        servers: vec![atomic, llama, ollama, lmstudio],
        clis,
        connected_bases,
    }
}

/// Fast synchronous check of connected Bases (no HTTP server probing) for context preambles.
pub fn discover_environment_sync() -> LocalEnvironment {
    LocalEnvironment {
        servers: Vec::new(),
        clis: Vec::new(),
        connected_bases: read_connected_bases(),
    }
}

/// Read the stored `cli` token for a specific Base `server_url` from `~/.oalo/credentials.json`.
/// Strictly internal to Rust — NEVER serialize or return this token to the WebView frontend.
pub(crate) fn read_cli_token_for_server(server_url: &str) -> Option<String> {
    let target = server_url.trim().trim_end_matches('/');
    if target.is_empty() {
        return None;
    }
    let oalo_home = crate::llama::oalo_home_dir();
    let raw = std::fs::read_to_string(oalo_home.join("credentials.json")).ok()?;
    let val = serde_json::from_str::<Value>(&raw).ok()?;
    let obj = val.as_object()?;

    // Prefer workspace-level entry (`<url>#-`), then any app entry for the same `<url>`.
    let exact_key = format!("{target}#-");
    if let Some(tok) = obj
        .get(&exact_key)
        .and_then(|e| e.get("cli"))
        .and_then(|c| c.get("token"))
        .and_then(|t| t.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(tok.to_string());
    }
    for (k, entry) in obj {
        let base = k.split('#').next().unwrap_or("").trim().trim_end_matches('/');
        if base == target {
            if let Some(tok) = entry
                .get("cli")
                .and_then(|c| c.get("token"))
                .and_then(|t| t.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(tok.to_string());
            }
        }
    }
    None
}

/// If `base_url` targets a linked Base's `/api/cli/v1/llm/v1` proxy, extract its
/// server URL and look up its CLI token locally so the WebView never touches tokens.
pub fn cli_token_for_llm_base_url(base_url: &str) -> Option<String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let server = trimmed.strip_suffix("/api/cli/v1/llm/v1")?;
    if !(server.starts_with("http://") || server.starts_with("https://")) {
        return None;
    }
    read_cli_token_for_server(server)
}

/// Fetch the hosted model catalog from a connected Base (`/api/cli/v1/llm/v1/models`).
pub async fn fetch_base_models(server_url: &str) -> Result<BaseModelCatalog, String> {
    let clean = server_url.trim().trim_end_matches('/');
    if clean.is_empty() {
        return Err("Base server_url is empty".to_string());
    }
    let token = read_cli_token_for_server(clean).ok_or_else(|| {
        format!("No CLI token found for {clean}. Run `oalo login` in your terminal.")
    })?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let url = format!("{clean}/api/cli/v1/llm/v1/models");
    let resp = client
        .get(&url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| format!("Could not reach Base model catalog ({clean}): {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(200).collect();
        return Err(format!("Base models endpoint returned HTTP {status}: {snippet}"));
    }

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Base models JSON: {e}"))?;

    let default_model = val
        .get("default_model")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let privacy_mode = val
        .get("privacy_mode")
        .and_then(|v| v.as_str())
        .unwrap_or("standard")
        .to_string();

    let models = val
        .get("data")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(|v| v.as_str())?.to_string();
                    let label = item
                        .get("label")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&id)
                        .to_string();
                    let short_label = item
                        .get("short_label")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&label)
                        .to_string();
                    let provider = item
                        .get("provider")
                        .or_else(|| item.get("owned_by"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("oalo")
                        .to_string();
                    let context_window = item.get("context_window").and_then(|v| v.as_u64());
                    let vision = item.get("vision").and_then(|v| v.as_bool()).unwrap_or(false);
                    let is_default = item
                        .get("default")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    Some(BaseHostedModel {
                        id,
                        label,
                        short_label,
                        provider,
                        context_window,
                        vision,
                        is_default,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    Ok(BaseModelCatalog {
        server_url: clean.to_string(),
        default_model,
        privacy_mode,
        models,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_oalo_cli_credentials_json_without_leaking_tokens() {
        let raw = r#"{
            "https://alpha-demo.oalo.ai#-": {
                "cli": { "token": "oalo_cli_older", "saved_at": "2026-11-13T17:33:13Z" }
            },
            "https://studio-acme.oalo.ai#-": {
                "cli": { "token": "oalo_cli_secret_123", "saved_at": "2026-12-03T22:26:26Z" },
                "sync": { "token": "oalo_sync_secret_456", "saved_at": "2026-12-03T22:26:26Z" }
            },
            "https://studio-acme.oalo.ai#app_abc": {
                "sync": { "token": "oalo_sync_secret_789", "saved_at": "2026-11-11T21:00:00Z" }
            },
            "https://empty.oalo.ai#-": {
                "cli": { "token": "" }
            }
        }"#;

        let bases = parse_credentials_json(raw);
        assert_eq!(bases.len(), 2);
        // Most recently saved Base comes first regardless of alphabetical order
        assert_eq!(bases[0].workspace, "studio-acme");
        assert_eq!(bases[0].server_url, "https://studio-acme.oalo.ai");
        assert!(bases[0].has_cli_token);
        assert!(!bases[0].reachable);
        assert_eq!(bases[1].workspace, "alpha-demo");

        let serialized = serde_json::to_string(&bases).unwrap();
        assert!(!serialized.contains("oalo_cli_secret_123"));
        assert!(!serialized.contains("oalo_sync_secret_456"));
        assert!(!serialized.contains("oalo_cli_older"));
    }

    #[test]
    fn llm_base_url_token_lookup_ignores_non_base_urls() {
        assert!(cli_token_for_llm_base_url("http://127.0.0.1:8080/v1").is_none());
        assert!(cli_token_for_llm_base_url("https://api.openai.com/v1").is_none());
        assert!(cli_token_for_llm_base_url("not-a-url/api/cli/v1/llm/v1").is_none());
    }

    #[tokio::test]
    async fn fetches_hosted_base_model_catalog_with_cli_bearer_token() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_url = format!("http://127.0.0.1:{}", addr.port());

        let root = std::env::temp_dir().join(format!("oalo_base_models_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let creds = serde_json::json!({
            format!("{server_url}#-"): {
                "cli": { "token": "oalo_cli_test_tok_999", "saved_at": "2026-12-12T00:00:00Z" }
            }
        });
        std::fs::write(root.join("credentials.json"), creds.to_string()).unwrap();
        let _guard = crate::llama::with_test_oalo_home(root.clone());

        assert_eq!(
            cli_token_for_llm_base_url(&format!("{server_url}/api/cli/v1/llm/v1")).as_deref(),
            Some("oalo_cli_test_tok_999")
        );

        let srv = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.contains("GET /api/cli/v1/llm/v1/models"));
            assert!(req.to_ascii_lowercase().contains("authorization: bearer oalo_cli_test_tok_999"));

            let body = serde_json::json!({
                "default_model": "gemini-2.5-flash",
                "privacy_mode": "standard",
                "data": [
                    {
                        "id": "gemini-2.5-flash",
                        "label": "Gemini 2.5 Flash",
                        "short_label": "Gemini Flash",
                        "provider": "google",
                        "context_window": 1000000,
                        "vision": true,
                        "is_default": true
                    }
                ]
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
            sock.shutdown().await.unwrap();
        });

        let catalog = fetch_base_models(&server_url).await.unwrap();
        srv.await.unwrap();

        assert_eq!(catalog.default_model.as_deref(), Some("gemini-2.5-flash"));
        assert_eq!(catalog.privacy_mode, "standard");
        assert_eq!(catalog.models.len(), 1);
        assert_eq!(catalog.models[0].id, "gemini-2.5-flash");
        assert_eq!(catalog.models[0].context_window, Some(1_000_000));

        let _ = std::fs::remove_dir_all(&root);
    }
}
