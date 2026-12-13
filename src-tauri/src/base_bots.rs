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
    crate::llama::desktop_dir().join("bot_connections.json")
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

pub(crate) async fn stream_base_bot_chat<FConv, FChunk>(
    req: &BaseBotChatRequest,
    cancel_flag: &AtomicBool,
    mut on_conv: FConv,
    mut on_chunk: FChunk,
) -> Result<(u64, bool), String>
where
    FConv: FnMut(&str, i64),
    FChunk: FnMut(&str, &str),
{
    let conn = load_stored_connections()
        .into_iter()
        .find(|c| c.id == req.connection_id)
        .ok_or_else(|| "Saved bot connection not found.".to_string())?;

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
                .map_err(|e| format!("Could not reach Base ({base}): {e}"))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                let snippet: String = body.chars().take(220).collect();
                return Err(format!("Base conversation error ({status}): {snippet}"));
            }

            let val: Value = resp
                .json()
                .await
                .map_err(|e| format!("Invalid conversation JSON: {e}"))?;

            let cid = val
                .get("id")
                .or_else(|| val.get("conversation").and_then(|c| c.get("id")))
                .and_then(|v| v.as_i64())
                .ok_or_else(|| "Base did not return a conversation id.".to_string())?;

            on_conv(&conn.id, cid);
            cid
        }
    };

    // 2. Open SSE stream BEFORE sending the user message so no delta is missed.
    let stream_url = format!("{base}/api/v1/chat/conversations/{conv_id}/stream?layers=text");
    let sse_resp = client
        .get(&stream_url)
        .bearer_auth(&conn.token)
        .header("Accept", "text/event-stream")
        .send()
        .await
        .map_err(|e| format!("SSE connect failed: {e}"))?;
    if !sse_resp.status().is_success() {
        let status = sse_resp.status();
        let body = sse_resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(220).collect();
        return Err(format!("Base SSE stream error ({status}): {snippet}"));
    }

    // 3. Fire POST /messages with Idempotency-Key
    let msg_url = format!("{base}/api/v1/chat/conversations/{conv_id}/messages");
    let send_resp = client
        .post(&msg_url)
        .bearer_auth(&conn.token)
        .header("Idempotency-Key", &req.request_id)
        .json(&json!({ "text": req.text }))
        .send()
        .await
        .map_err(|e| format!("Base send_message error: {e}"))?;
    if !send_resp.status().is_success() {
        let status = send_resp.status();
        let body = send_resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(220).collect();
        return Err(format!("Base send_message failed ({status}): {snippet}"));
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
                                on_chunk(delta, "");
                            }
                        }
                    }
                    "message" => {
                        if !saw_delta {
                            if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
                                if !text.is_empty() {
                                    approx_tokens += (text.len() as u64 / 4).max(1);
                                    on_chunk(text, "");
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
                        on_chunk("", &trace);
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

    Ok((approx_tokens, cancelled))
}

/// Stream a chat turn against a Base bot's Permissioned Knowledge Graph using
/// the Conversations API (`POST /api/v1/chat/conversations`, `GET .../stream`,
/// `POST .../messages`), emitting standard `chat:chunk` / `chat:done` / `chat:error` events.
pub async fn run_base_bot_chat_stream(
    app: AppHandle,
    registry: Arc<StreamRegistry>,
    req: BaseBotChatRequest,
) -> Result<(), String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = registry.active.lock().map_err(|_| "Registry poisoned".to_string())?;
        map.insert(req.request_id.clone(), cancel_flag.clone());
    }

    let req_id = req.request_id.clone();
    let started = Instant::now();
    let res = stream_base_bot_chat(
        &req,
        &cancel_flag,
        |connection_id, conversation_id| {
            let _ = app.emit(
                "base:bot_conv",
                BaseBotConvEvent {
                    request_id: req_id.clone(),
                    connection_id: connection_id.to_string(),
                    conversation_id,
                },
            );
        },
        |delta_content, delta_reasoning| {
            let _ = app.emit(
                "chat:chunk",
                ChatChunkEvent {
                    request_id: req_id.clone(),
                    delta_content: delta_content.to_string(),
                    delta_reasoning: delta_reasoning.to_string(),
                },
            );
        },
    )
    .await;

    cleanup(&registry, &req_id);
    match res {
        Ok((approx_tokens, cancelled)) => {
            let elapsed_ms = started.elapsed().as_millis().max(1) as u64;
            let tok_per_sec =
                ((approx_tokens as f64 / (elapsed_ms as f64 / 1000.0).max(0.05)) * 10.0).round()
                    / 10.0;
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
        Err(msg) => {
            let _ = app.emit(
                "chat:error",
                ChatErrorEvent {
                    request_id: req_id,
                    error: msg.clone(),
                },
            );
            Err(msg)
        }
    }
}

fn cleanup(registry: &Arc<StreamRegistry>, req_id: &str) {
    if let Ok(mut map) = registry.active.lock() {
        map.remove(req_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn saves_bot_connection_securely_and_streams_full_conversations_api() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let root = std::env::temp_dir().join(format!("oalo_bots_e2e_{}", uuid::Uuid::new_v4()));
        let _guard = crate::llama::with_test_oalo_home(root.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_url = format!("http://127.0.0.1:{}", addr.port());

        // 1. Save bot connection — verify raw token is NEVER exposed in PublicBotConnection
        let saved = save_bot_connection(SaveBotConnectionRequest {
            label: "Canon Graph Bot".into(),
            server_url: server_url.clone(),
            bot_id: Some("bot_canon".into()),
            external_ref: Some("desktop-user-1".into()),
            token: "bot_secret_token_xyz".into(),
        })
        .unwrap();
        let listed = list_saved_bot_connections();
        assert_eq!(listed.len(), 1);
        let pub_json = serde_json::to_string(&listed).unwrap();
        assert!(!pub_json.contains("bot_secret_token_xyz"));

        // 2. Run real 3-step Conversations API against local mock server
        let srv = tokio::spawn(async move {
            // Step A: POST /api/v1/chat/conversations
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = s1.read(&mut buf).await.unwrap();
            let r1 = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(r1.contains("POST /api/v1/chat/conversations"));
            assert!(r1.to_ascii_lowercase().contains("authorization: bearer bot_secret_token_xyz"));
            let b1 = r#"{"id":77}"#;
            s1.write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    b1.len(),
                    b1
                )
                .as_bytes(),
            )
            .await
            .unwrap();
            s1.shutdown().await.unwrap();

            // Step B: GET /api/v1/chat/conversations/77/stream?layers=text
            let (mut s2, _) = listener.accept().await.unwrap();
            let n2 = s2.read(&mut buf).await.unwrap();
            let r2 = String::from_utf8_lossy(&buf[..n2]).to_string();
            assert!(r2.contains("GET /api/v1/chat/conversations/77/stream?layers=text"));
            assert!(r2.to_ascii_lowercase().contains("authorization: bearer bot_secret_token_xyz"));
            // Send SSE headers immediately so client proceeds to Step C (POST /messages)
            s2.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            s2.flush().await.unwrap();

            // Step C: POST /api/v1/chat/conversations/77/messages
            let (mut s3, _) = listener.accept().await.unwrap();
            let n3 = s3.read(&mut buf).await.unwrap();
            let r3 = String::from_utf8_lossy(&buf[..n3]).to_string();
            assert!(r3.contains("POST /api/v1/chat/conversations/77/messages"));
            assert!(r3.contains("idempotency-key: req_bot_1") || r3.contains("Idempotency-Key: req_bot_1"));
            let b3 = r#"{"ok":true}"#;
            s3.write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    b3.len(),
                    b3
                )
                .as_bytes(),
            )
            .await
            .unwrap();
            s3.shutdown().await.unwrap();

            // Stream tool_status + deltas + done on s2
            let events = concat!(
                "event: tool_status\ndata: {\"tool\":\"knowledge_graph\",\"status\":\"resolved\",\"summary\":\"3 gated nodes\"}\n\n",
                "event: delta\ndata: {\"text\":\"Graph answer: \"}\n\n",
                "event: delta\ndata: {\"text\":\"gate passed.\"}\n\n",
                "event: done\ndata: {}\n\n"
            );
            s2.write_all(events.as_bytes()).await.unwrap();
            s2.shutdown().await.unwrap();
        });

        let req = BaseBotChatRequest {
            request_id: "req_bot_1".into(),
            connection_id: saved.id.clone(),
            conversation_id: None,
            text: "Query gated canon".into(),
        };
        let cancel = AtomicBool::new(false);
        let mut seen_conv = None;
        let mut answer = String::new();
        let mut trace = String::new();

        let (tokens, cancelled) = stream_base_bot_chat(
            &req,
            &cancel,
            |_, cid| seen_conv = Some(cid),
            |c, r| {
                answer.push_str(c);
                trace.push_str(r);
            },
        )
        .await
        .unwrap();
        srv.await.unwrap();

        assert!(!cancelled);
        assert!(tokens >= 2);
        assert_eq!(seen_conv, Some(77));
        assert_eq!(answer, "Graph answer: gate passed.");
        assert!(trace.contains("[knowledge_graph] resolved: 3 gated nodes"));

        delete_bot_connection(&saved.id).unwrap();
        assert!(list_saved_bot_connections().is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
