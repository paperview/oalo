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
pub struct ChatMessageInput {
    pub role: String,
    pub content: String,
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

    let url = format!("{}/chat/completions", req.base_url.trim_end_matches('/'));
    let mut payload = json!({
        "model": req.model,
        "messages": req.messages.iter().map(|m| json!({ "role": m.role, "content": m.content })).collect::<Vec<_>>(),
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

    let req_id = req.request_id.clone();
    let started = Instant::now();

    let resp = match http_req.send().await {
        Ok(r) => r,
        Err(e) => {
            cleanup_stream(&registry, &req_id);
            let msg = format!("Could not reach {}: {e}", req.base_url);
            let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id, error: msg.clone() });
            return Err(msg);
        }
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        cleanup_stream(&registry, &req_id);
        let msg = format!("Server returned HTTP {status}: {}", body.chars().take(300).collect::<String>());
        let _ = app.emit("chat:error", ChatErrorEvent { request_id: req_id, error: msg.clone() });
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
                    let _ = app.emit(
                        "chat:chunk",
                        ChatChunkEvent {
                            request_id: req_id.clone(),
                            delta_content: content.to_string(),
                            delta_reasoning: reasoning.to_string(),
                        },
                    );
                }
            }
        }
    }

    cleanup_stream(&registry, &req_id);
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let tokens = usage_tokens.unwrap_or(approx_tokens);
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
