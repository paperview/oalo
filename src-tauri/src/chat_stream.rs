use crate::hardware::inspect_hardware;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub struct StreamRegistry {
    pub active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

#[derive(Debug, Deserialize)]
pub struct ChatImagePart {
    pub data_url: String,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ChatMessageInput {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub images: Vec<ChatImagePart>,
}

#[derive(Debug, Deserialize)]
pub struct ChatStreamRequest {
    pub request_id: String,
    pub base_url: String,
    pub model: String,
    pub messages: Vec<ChatMessageInput>,
    pub temperature: Option<f32>,
    pub top_p: Option<f32>,
    pub max_tokens: Option<u32>,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatChunkEvent {
    pub request_id: String,
    pub delta_content: String,
    pub delta_reasoning: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatDoneEvent {
    pub request_id: String,
    pub tokens: u64,
    pub elapsed_ms: u64,
    pub tok_per_sec: f64,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatErrorEvent {
    pub request_id: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HfModelSummary {
    pub id: String,
    pub downloads: u64,
    pub likes: u64,
    pub last_modified: Option<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HfGgufFile {
    pub filename: String,
    pub quant: String,
    pub size_gb: f64,
    pub fit: String, // "fits" | "tight" | "too_large"
}

pub(crate) async fn stream_chat_openai<F>(
    req: &ChatStreamRequest,
    cancel_flag: &AtomicBool,
    mut on_chunk: F,
) -> Result<(u64, bool), String>
where
    F: FnMut(&str, &str),
{
    let url = format!("{}/chat/completions", req.base_url.trim_end_matches('/'));
    let serialized_messages: Vec<Value> = req
        .messages
        .iter()
        .map(|m| {
            if m.images.is_empty() {
                json!({ "role": m.role, "content": m.content })
            } else {
                let mut parts: Vec<Value> = Vec::with_capacity(m.images.len() + 1);
                if !m.content.trim().is_empty() {
                    parts.push(json!({ "type": "text", "text": m.content }));
                }
                for img in &m.images {
                    let mut img_obj = json!({ "url": img.data_url });
                    if let Some(ref detail) = img.detail {
                        img_obj["detail"] = json!(detail);
                    }
                    parts.push(json!({
                        "type": "image_url",
                        "image_url": img_obj,
                    }));
                }
                json!({ "role": m.role, "content": parts })
            }
        })
        .collect();
    let mut payload = json!({
        "model": req.model,
        "messages": serialized_messages,
        "stream": true,
    });
    if let Some(t) = req.temperature {
        payload["temperature"] = json!(t);
    }
    if let Some(tp) = req.top_p {
        payload["top_p"] = json!(tp);
    }
    if let Some(mt) = req.max_tokens {
        payload["max_tokens"] = json!(mt);
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let mut http_req = client.post(&url).json(&payload);
    let resolved_key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| crate::providers::cli_token_for_llm_base_url(&req.base_url));
    if let Some(key) = resolved_key {
        http_req = http_req.bearer_auth(key);
    }

    let resp = http_req.send().await.map_err(|e| {
        let msg = format!("Could not reach {}: {e}", req.base_url);
        crate::diagnostics::record_event("error", "chat", &msg, Some(&url), None, None);
        msg
    })?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(300).collect();
        let msg = format!("Server returned HTTP {status}: {snippet}");
        crate::diagnostics::record_event(
            "error",
            "chat",
            &msg,
            Some(&url),
            Some(status.as_u16()),
            Some(&snippet),
        );
        return Err(msg);
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut approx_tokens: u64 = 0;
    let mut usage_tokens: Option<u64> = None;
    let mut cancelled = false;

    while let Some(item) = stream.next().await {
        if cancel_flag.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let Ok(bytes) = item else {
            break;
        };
        buf.push_str(&String::from_utf8_lossy(&bytes));

        while let Some(nl_idx) = buf.find('\n') {
            let line = buf[..nl_idx].trim().to_string();
            buf = buf[nl_idx + 1..].to_string();

            if line.is_empty() || line.starts_with(':') {
                continue;
            }
            let Some(data) = line.strip_prefix("data:").map(|s| s.trim()) else {
                continue;
            };
            if data == "[DONE]" {
                break;
            }
            let Ok(parsed) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if let Some(ct) = parsed
                .get("usage")
                .and_then(|u| u.get("completion_tokens"))
                .and_then(|v| v.as_u64())
            {
                usage_tokens = Some(ct);
            }
            if let Some(delta) = parsed
                .get("choices")
                .and_then(|c| c.as_array())
                .and_then(|a| a.first())
                .and_then(|c| c.get("delta"))
            {
                let content = delta.get("content").and_then(|v| v.as_str()).unwrap_or("");
                let reasoning = delta
                    .get("reasoning_content")
                    .or_else(|| delta.get("reasoning"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !content.is_empty() || !reasoning.is_empty() {
                    approx_tokens += 1;
                    on_chunk(content, reasoning);
                }
            }
        }
    }

    Ok((usage_tokens.unwrap_or(approx_tokens), cancelled))
}

pub async fn run_chat_stream(
    app: AppHandle,
    registry: Arc<StreamRegistry>,
    req: ChatStreamRequest,
) -> Result<(), String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = registry.active.lock().map_err(|_| "Registry poisoned".to_string())?;
        map.insert(req.request_id.clone(), cancel_flag.clone());
    }

    let req_id = req.request_id.clone();
    let started = Instant::now();

    let res = stream_chat_openai(&req, &cancel_flag, |content, reasoning| {
        let _ = app.emit(
            "chat:chunk",
            ChatChunkEvent {
                request_id: req_id.clone(),
                delta_content: content.to_string(),
                delta_reasoning: reasoning.to_string(),
            },
        );
    })
    .await;

    cleanup_stream(&registry, &req_id);
    match res {
        Ok((tokens, cancelled)) => {
            let elapsed_ms = started.elapsed().as_millis() as u64;
            let secs = (elapsed_ms as f64 / 1000.0).max(0.05);
            let tok_per_sec = ((tokens as f64 / secs) * 10.0).round() / 10.0;
            let _ = app.emit(
                "chat:done",
                ChatDoneEvent {
                    request_id: req_id,
                    tokens,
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

fn cleanup_stream(registry: &StreamRegistry, req_id: &str) {
    if let Ok(mut map) = registry.active.lock() {
        map.remove(req_id);
    }
}

pub fn cancel_stream(registry: &StreamRegistry, req_id: &str) {
    if let Ok(map) = registry.active.lock() {
        if let Some(flag) = map.get(req_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

pub async fn search_hf_gguf(query: String) -> Result<Vec<HfModelSummary>, String> {
    let q = query.trim();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("oalo-desktop/0.1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let mut req = client
        .get("https://huggingface.co/api/models")
        .query(&[("filter", "gguf"), ("sort", "downloads"), ("limit", "20")]);
    if !q.is_empty() {
        req = req.query(&[("search", q)]);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("HuggingFace search failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HuggingFace API HTTP {}", resp.status()));
    }
    let list: Vec<Value> = resp.json().await.map_err(|e| e.to_string())?;
    let out = list
        .into_iter()
        .filter_map(|m| {
            let id = m.get("id").and_then(|v| v.as_str())?.to_string();
            let downloads = m.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0);
            let likes = m.get("likes").and_then(|v| v.as_u64()).unwrap_or(0);
            let last_modified = m
                .get("lastModified")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let tags = m
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .take(6)
                        .collect()
                })
                .unwrap_or_default();
            Some(HfModelSummary {
                id,
                downloads,
                likes,
                last_modified,
                tags,
            })
        })
        .collect();
    Ok(out)
}

fn infer_quant_tag(filename: &str) -> String {
    let stem = filename
        .rsplit('/')
        .next()
        .unwrap_or(filename)
        .trim_end_matches(".gguf");
    for part in stem.split(['-', '.', '_']).rev() {
        let up = part.to_uppercase();
        if up.starts_with('Q') || up.starts_with("IQ") || up == "F16" || up == "BF16" {
            // Re-scan to capture multi-segment quants like Q4_K_M or IQ4_XS
            if let Some(idx) = stem.to_uppercase().rfind("IQ") {
                return stem[idx..].to_string();
            }
            if let Some(idx) = stem.to_uppercase().rfind("-Q") {
                return stem[idx + 1..].to_string();
            }
            if let Some(idx) = stem.to_uppercase().rfind(".Q") {
                return stem[idx + 1..].to_string();
            }
            return up;
        }
    }
    "Q4_K_M".to_string()
}

pub async fn list_hf_gguf_files(repo: String) -> Result<Vec<HfGgufFile>, String> {
    let hw = inspect_hardware();
    let clean = repo.trim().trim_start_matches("hf:").trim_matches('/');
    let url = format!("https://huggingface.co/api/models/{clean}?blobs=true");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("oalo-desktop/0.1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Could not fetch model files: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HuggingFace API HTTP {}", resp.status()));
    }
    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let gb = 1024.0 * 1024.0 * 1024.0;
    let mut files = Vec::new();
    if let Some(siblings) = val.get("siblings").and_then(|v| v.as_array()) {
        for s in siblings {
            let Some(fname) = s.get("rfilename").and_then(|v| v.as_str()) else {
                continue;
            };
            if !fname.to_lowercase().ends_with(".gguf") || fname.to_lowercase().contains("mmproj") {
                continue;
            }
            let size_bytes = s
                .get("size")
                .and_then(|v| v.as_u64())
                .or_else(|| s.get("lfs").and_then(|l| l.get("size")).and_then(|v| v.as_u64()))
                .unwrap_or(0);
            let size_gb = ((size_bytes as f64 / gb) * 100.0).round() / 100.0;
            let fit = if size_gb == 0.0 || size_gb <= hw.max_recommended_model_gb {
                "fits"
            } else if size_gb <= hw.total_ram_gb * 0.9 {
                "tight"
            } else {
                "too_large"
            };
            files.push(HfGgufFile {
                filename: fname.to_string(),
                quant: infer_quant_tag(fname),
                size_gb,
                fit: fit.to_string(),
            });
        }
    }
    files.sort_by(|a, b| a.size_gb.partial_cmp(&b.size_gb).unwrap_or(std::cmp::Ordering::Equal));
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn streams_reasoning_and_content_without_duplication_and_supports_cancel() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Request 1: full reasoning + content + usage
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req_buf = vec![0u8; 8192];
            let n = sock.read(&mut req_buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&req_buf[..n]).to_string();
            assert!(req_text.contains("POST /v1/chat/completions"));
            assert!(req_text.to_ascii_lowercase().contains("authorization: bearer secret-test-key"));

            let sse = concat!(
                "HTTP/1.1 200 OK\r\n",
                "Content-Type: text/event-stream\r\n",
                "Connection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Step 1: check.\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"world!\"}}],\"usage\":{\"completion_tokens\":42}}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
            sock.shutdown().await.unwrap();

            // Request 2: slow stream cancelled mid-flight
            let (mut sock2, _) = listener.accept().await.unwrap();
            let _ = sock2.read(&mut req_buf).await;
            let part1 = concat!(
                "HTTP/1.1 200 OK\r\n",
                "Content-Type: text/event-stream\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"Part 1\"}}]}\n\n"
            );
            let _ = sock2.write_all(part1.as_bytes()).await;
            let _ = sock2.flush().await;
            tokio::time::sleep(Duration::from_millis(80)).await;
            let _ = sock2
                .write_all(b"data: {\"choices\":[{\"delta\":{\"content\":\"Part 2\"}}]}\n\n")
                .await;
            let _ = sock2.shutdown().await;
        });

        let req = ChatStreamRequest {
            request_id: "chat_1".into(),
            base_url: format!("http://127.0.0.1:{}/v1", addr.port()),
            model: "qwen3-local".into(),
            messages: vec![ChatMessageInput {
                role: "user".into(),
                content: "Say hello".into(),
                images: vec![],
            }],
            temperature: Some(0.4),
            top_p: Some(0.9),
            max_tokens: Some(256),
            api_key: Some("secret-test-key".into()),
        };

        let cancel = AtomicBool::new(false);
        let mut content = String::new();
        let mut reasoning = String::new();
        let (tokens, cancelled) = stream_chat_openai(&req, &cancel, |c, r| {
            content.push_str(c);
            reasoning.push_str(r);
        })
        .await
        .unwrap();

        assert!(!cancelled);
        assert_eq!(tokens, 42);
        assert_eq!(reasoning, "Step 1: check.");
        assert_eq!(content, "Hello world!");

        // Now verify mid-stream cancellation works
        let cancel2 = Arc::new(AtomicBool::new(false));
        let cancel2_trigger = cancel2.clone();
        let mut content2 = String::new();
        let (_, was_cancelled) = stream_chat_openai(&req, &cancel2, |c, _| {
            content2.push_str(c);
            cancel2_trigger.store(true, Ordering::Relaxed);
        })
        .await
        .unwrap();
        server.await.unwrap();

        assert!(was_cancelled);
        assert_eq!(content2, "Part 1");
    }
}
