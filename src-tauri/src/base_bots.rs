use crate::chat_stream::{ChatChunkEvent, ChatDoneEvent, ChatErrorEvent, StreamRegistry};
use crate::providers::{augmented_path, find_binary};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaseBotInfo {
    pub id: String,
    pub name: String,
    pub status: Option<String>,
    pub search_sources: Option<Vec<String>>,
    pub server_url: String,
}

/// Stored on disk (0600 perms) with its secret BotApiToken; only `PublicBotConnection`
/// (never the raw token) is ever returned to the WebView frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredBotConnection {
    id: String,
    label: String,
    server_url: String,
    bot_id: Option<String>,
    external_ref: String,
    token: String,
    created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicBotConnection {
    pub id: String,
    pub label: String,
    pub server_url: String,
    pub bot_id: Option<String>,
    pub external_ref: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct SaveBotConnectionRequest {
    pub label: String,
    pub server_url: String,
    pub bot_id: Option<String>,
    pub external_ref: Option<String>,
    pub token: String,
}

#[derive(Debug, Deserialize)]
pub struct BaseBotChatRequest {
    pub request_id: String,
    pub connection_id: String,
    pub conversation_id: Option<i64>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BaseBotConvEvent {
    pub request_id: String,
    pub connection_id: String,
    pub conversation_id: i64,
}

fn connections_path() -> PathBuf {
    let base = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".oalo")
        .join("desktop");
    let _ = std::fs::create_dir_all(&base);
    base.join("bot_connections.json")
}

fn load_stored_connections() -> Vec<StoredBotConnection> {
    let p = connections_path();
    let Ok(raw) = std::fs::read_to_string(&p) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<StoredBotConnection>>(&raw).unwrap_or_default()
}

fn persist_stored_connections(items: &[StoredBotConnection]) -> Result<(), String> {
    let p = connections_path();
    let body = serde_json::to_string_pretty(items).map_err(|e| format!("Serialize error: {e}"))?;
    std::fs::write(&p, body).map_err(|e| format!("Write error: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn list_saved_bot_connections() -> Vec<PublicBotConnection> {
    load_stored_connections()
        .into_iter()
        .map(|c| PublicBotConnection {
            id: c.id,
            label: c.label,
            server_url: c.server_url,
            bot_id: c.bot_id,
            external_ref: c.external_ref,
            created_at: c.created_at,
        })
        .collect()
}

pub fn save_bot_connection(req: SaveBotConnectionRequest) -> Result<PublicBotConnection, String> {
    let server_url = req.server_url.trim().trim_end_matches('/').to_string();
    if !(server_url.starts_with("http://") || server_url.starts_with("https://")) {
        return Err("Server URL must start with https:// or http://".to_string());
    }
    let token = req.token.trim().to_string();
    if token.is_empty() {
        return Err("Bot API token is required.".to_string());
    }
    let label = if req.label.trim().is_empty() {
        "Base Bot".to_string()
    } else {
        req.label.trim().to_string()
    };
    let external_ref = req
        .external_ref
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("oalo-desktop")
        .to_string();

    let mut items = load_stored_connections();
    let now = chrono::Utc::now().to_rfc3339();
    let id = format!(
        "botconn_{:x}",
        chrono::Utc::now().timestamp_millis() as u64 ^ (items.len() as u64 + 1)
    );

    // Replace existing connection for the same server_url + bot_id if present.
    if let Some(ref bid) = req.bot_id {
        items.retain(|c| !(c.server_url == server_url && c.bot_id.as_deref() == Some(bid.as_str())));
    }

    let stored = StoredBotConnection {
        id: id.clone(),
        label: label.clone(),
        server_url: server_url.clone(),
        bot_id: req.bot_id.clone(),
        external_ref: external_ref.clone(),
        token,
        created_at: now.clone(),
    };
    items.insert(0, stored);
    persist_stored_connections(&items)?;

    Ok(PublicBotConnection {
        id,
        label,
        server_url,
        bot_id: req.bot_id,
        external_ref,
        created_at: now,
    })
}

pub fn delete_bot_connection(id: &str) -> Result<(), String> {
    let mut items = load_stored_connections();
    items.retain(|c| c.id != id);
    persist_stored_connections(&items)
}

/// List bots on a connected Oalo Base using the installed `oalo` CLI (`oalo bots --server <url> --json`).
/// Returns an empty list cleanly if `oalo` CLI isn't installed or the Base has no bots.
pub fn list_base_bots(server_url: &str) -> Result<Vec<BaseBotInfo>, String> {
    let Some(oalo) = find_binary("oalo") else {
        return Ok(Vec::new());
    };
    let clean_url = server_url.trim().trim_end_matches('/');
    if clean_url.is_empty() {
        return Ok(Vec::new());
    }

    let out = Command::new(&oalo)
        .args(["bots", "--server", clean_url, "--json"])
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("Failed running oalo bots: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "oalo bots exited with an error".to_string()
        } else {
            stderr
        });
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: Value = serde_json::from_str(stdout.trim())
        .map_err(|e| format!("Failed parsing oalo bots output: {e}"))?;

    let arr = parsed.as_array().cloned().unwrap_or_default();
    let mut bots = Vec::new();
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(id)
            .to_string();
        let status = item.get("status").and_then(|v| v.as_str()).map(|s| s.to_string());
        let search_sources = item
            .get("search_sources")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect::<Vec<_>>()
            });
        bots.push(BaseBotInfo {
            id: id.to_string(),
            name,
            status,
            search_sources,
            server_url: clean_url.to_string(),
        });
    }
    Ok(bots)
}

/// Stream a chat turn against a Base bot's Permissioned Knowledge Graph using
/// the Conversations API (`POST /api/v1/chat/conversations`, `GET .../stream`,
/// `POST .../messages`), emitting standard `chat-chunk` / `chat-done` / `chat-error` events.
pub async fn run_base_bot_chat_stream(
    app: AppHandle,
    registry: Arc<StreamRegistry>,
    req: BaseBotChatRequest,
) -> Result<(), String> {
    let conn = load_stored_connections()
        .into_iter()
        .find(|c| c.id == req.connection_id)
        .ok_or_else(|| "Saved bot connection not found.".to_string())?;

    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = registry.active.lock().map_err(|_| "Registry poisoned".to_string())?;
        map.insert(req.request_id.clone(), cancel_flag.clone());
    }

    let req_id = req.request_id.clone();
    let started = Instant::now();
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let base = conn.server_url.trim_end_matches('/');

    // 1. Ensure conversation exists
    let conv_id: i64 = match req.conversation_id {
        Some(cid) => cid,
        None => {
            let resp = client
                .post(format!("{base}/api/v1/chat/conversations"))
                .bearer_auth(&conn.token)
                .json(&json!({ "external_ref": conn.external_ref }))
                .send()
                .await
                .map_err(|e| {
                    cleanup(&registry, &req_id);
                    let msg = format!("Could not reach Base ({base}): {e}");
                    let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id.clone(), error: msg.clone() });
                    msg
                })?;

            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                cleanup(&registry, &req_id);
                let snippet: String = body.chars().take(220).collect();
                let msg = format!("Base conversation error ({status}): {snippet}");
                let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id.clone(), error: msg.clone() });
                return Err(msg);
            }

            let val: Value = resp.json().await.map_err(|e| {
                cleanup(&registry, &req_id);
                format!("Invalid conversation JSON: {e}")
            })?;

            let cid = val
                .get("id")
                .or_else(|| val.get("conversation").and_then(|c| c.get("id")))
                .and_then(|v| v.as_i64())
                .ok_or_else(|| {
                    cleanup(&registry, &req_id);
                    "Base did not return a conversation id.".to_string()
                })?;

            let _ = app.emit(
                "base:bot_conv",
                BaseBotConvEvent {
                    request_id: req_id.clone(),
                    connection_id: conn.id.clone(),
                    conversation_id: cid,
                },
            );
            cid
        }
    };

    // 2. Open SSE stream BEFORE sending the user message so no delta is missed.
    let stream_url = format!("{base}/api/v1/chat/conversations/{conv_id}/stream?layers=text");
    let sse_resp = match client
        .get(&stream_url)
        .bearer_auth(&conn.token)
        .header("Accept", "text/event-stream")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let status = r.status();
            let body = r.text().await.unwrap_or_default();
            cleanup(&registry, &req_id);
            let snippet: String = body.chars().take(220).collect();
            let msg = format!("Base SSE stream error ({status}): {snippet}");
            let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id.clone(), error: msg.clone() });
            return Err(msg);
        }
        Err(e) => {
            cleanup(&registry, &req_id);
            let msg = format!("SSE connect failed: {e}");
            let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id.clone(), error: msg.clone() });
            return Err(msg);
        }
    };

    // 3. Fire POST /messages with Idempotency-Key
    let msg_url = format!("{base}/api/v1/chat/conversations/{conv_id}/messages");
    let send_resp = client
        .post(&msg_url)
        .bearer_auth(&conn.token)
        .header("Idempotency-Key", &req_id)
        .json(&json!({ "text": req.text }))
        .send()
        .await;

    match send_resp {
        Ok(r) if r.status().is_success() => {}
        Ok(r) => {
            let status = r.status();
            let body = r.text().await.unwrap_or_default();
            cleanup(&registry, &req_id);
            let snippet: String = body.chars().take(220).collect();
            let msg = format!("Base send_message failed ({status}): {snippet}");
            let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id.clone(), error: msg.clone() });
            return Err(msg);
        }
        Err(e) => {
            cleanup(&registry, &req_id);
            let msg = format!("Base send_message error: {e}");
            let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id.clone(), error: msg.clone() });
            return Err(msg);
        }
    }

    // 4. Tail SSE events until `done`, `error`, or cancel
    let mut byte_stream = sse_resp.bytes_stream();
    let mut buf = String::new();
    let mut cur_event = String::new();
    let mut approx_tokens: u64 = 0;
    let mut saw_delta = false;
    let mut cancelled = false;
    let mut finished = false;

    while let Some(chunk_res) = byte_stream.next().await {
        if cancel_flag.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let Ok(bytes) = chunk_res else {
            break;
        };
        buf.push_str(&String::from_utf8_lossy(&bytes));

        while let Some(pos) = buf.find('\n') {
            let line = buf[..pos].trim_end_matches('\r').to_string();
            buf.drain(..=pos);

            if line.is_empty() {
                cur_event.clear();
                continue;
            }
            if let Some(ev) = line.strip_prefix("event:") {
                cur_event = ev.trim().to_string();
                continue;
            }
            if let Some(data_raw) = line.strip_prefix("data:") {
                let data_str = data_raw.trim();
                let Ok(val) = serde_json::from_str::<Value>(data_str) else {
                    continue;
                };
                match cur_event.as_str() {
                    "delta" => {
                        if let Some(delta) = val.get("text").and_then(|v| v.as_str()) {
                            if !delta.is_empty() {
                                saw_delta = true;
                                approx_tokens += (delta.len() as u64 / 4).max(1);
                                let _ = app.emit(
                                    "chat:chunk",
                                    ChatChunkEvent {
                                        request_id: req_id.clone(),
                                        delta_content: delta.to_string(),
                                        delta_reasoning: String::new(),
                                    },
                                );
                            }
                        }
                    }
                    "message" => {
                        // Only emit full message body if no incremental deltas were streamed
                        if !saw_delta {
                            if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
                                if !text.is_empty() {
                                    approx_tokens += (text.len() as u64 / 4).max(1);
                                    let _ = app.emit(
                                        "chat:chunk",
                                        ChatChunkEvent {
                                            request_id: req_id.clone(),
                                            delta_content: text.to_string(),
                                            delta_reasoning: String::new(),
                                        },
                                    );
                                }
                            }
                        }
                    }
                    "tool_status" => {
                        let tool = val.get("tool").and_then(|v| v.as_str()).unwrap_or("knowledge");
                        let status = val.get("status").and_then(|v| v.as_str()).unwrap_or("");
                        let summary = val.get("summary").and_then(|v| v.as_str()).unwrap_or("");
                        let trace = if summary.is_empty() {
                            format!("[{tool}] {status}\n")
                        } else {
                            format!("[{tool}] {status}: {summary}\n")
                        };
                        let _ = app.emit(
                            "chat:chunk",
                            ChatChunkEvent {
                                request_id: req_id.clone(),
                                delta_content: String::new(),
                                delta_reasoning: trace,
                            },
                        );
                    }
                    "done" => {
                        finished = true;
                        break;
                    }
                    "error" => {
                        let msg = val
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Base bot returned an error")
                            .to_string();
                        cleanup(&registry, &req_id);
                        let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id.clone(), error: msg.clone() });
                        return Err(msg);
                    }
                    _ => {}
                }
            }
        }
        if finished {
            break;
        }
    }

    cleanup(&registry, &req_id);
    let elapsed_ms = started.elapsed().as_millis().max(1) as u64;
    let tok_per_sec = ((approx_tokens as f64 / (elapsed_ms as f64 / 1000.0).max(0.05)) * 10.0).round() / 10.0;
    let _ = app.emit(
        "chat:done",
        ChatDoneEvent {
            request_id: req_id,
            tokens: approx_tokens,
            elapsed_ms,
            tok_per_sec,
            cancelled,
        },
    );
    Ok(())
}

fn cleanup(registry: &Arc<StreamRegistry>, req_id: &str) {
    if let Ok(mut map) = registry.active.lock() {
        map.remove(req_id);
    }
}
