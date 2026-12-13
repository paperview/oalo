use crate::data_import::{
    base64_encode, execute_base_data_tool, extract_pdf_text, DataImportEvent,
};
use crate::providers::{
    augmented_path, cli_token_for_llm_base_url, find_binary, read_cli_token_for_server,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;

const MULTIPART_THRESHOLD_BYTES: u64 = 15 * 1024 * 1024; // 15 MB
const DEFAULT_PART_SIZE_BYTES: u64 = 10 * 1024 * 1024; // 10 MB (S3 min is 5 MB)
const MAX_MULTIPART_PARTS: u64 = 1000;
const MAX_BATCH_FILES: usize = 500;
const MAX_CONCURRENT_FILES: usize = 3;

#[derive(Default)]
pub struct UploadQueueRegistry {
    pub cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl UploadQueueRegistry {
    pub fn cancel_batch(&self, batch_id: &str) {
        if let Ok(mut map) = self.cancels.lock() {
            if let Some(flag) = map.remove(batch_id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }

    pub fn shutdown_all(&self) {
        if let Ok(mut map) = self.cancels.lock() {
            for (_, flag) in map.drain() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueuedFileSpec {
    pub id: String,
    pub path: String,
    pub relative_path: String,
    pub file_name: String,
    pub ext: String,
    pub content_type: String,
    pub category: String, // "video" | "pdf" | "image" | "audio" | "data" | "document"
    pub size_bytes: u64,
}

#[derive(Debug, Deserialize)]
pub struct StartUploadQueueRequest {
    pub batch_id: String,
    pub server_url: String,
    pub files: Vec<QueuedFileSpec>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaQueueProgressEvent {
    pub batch_id: String,
    pub file_id: String,
    pub status: String, // "uploading" | "registering" | "uploaded" | "failed" | "cancelled"
    pub bytes_uploaded: u64,
    pub size_bytes: u64,
    pub progress_pct: u8,
    pub part_done: Option<u64>,
    pub total_parts: Option<u64>,
    pub public_url: Option<String>,
    pub s3_key: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaQueueBatchDoneEvent {
    pub batch_id: String,
    pub uploaded_count: usize,
    pub failed_count: usize,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UploadedBatchItem {
    pub relative_path: String,
    pub file_name: String,
    pub category: String,
    pub content_type: String,
    pub size_bytes: u64,
    pub public_url: String,
    pub s3_key: String,
    pub local_path: String,
}

#[derive(Debug, Deserialize)]
pub struct AiBatchOrganizeRequest {
    pub request_id: String,
    pub server_url: String,
    pub llm_base_url: String,
    pub llm_model: String,
    pub items: Vec<UploadedBatchItem>,
    pub target_bot_id: Option<String>,
    pub instruction: String,
}

// ── Folder & Multi-File Scanner ──────────────────────────────────────────────

pub(crate) fn classify_file(ext: &str) -> (&'static str, &'static str) {
    match ext {
        "mp4" | "m4v" => ("video/mp4", "video"),
        "mov" => ("video/quicktime", "video"),
        "webm" => ("video/webm", "video"),
        "mkv" => ("video/x-matroska", "video"),
        "avi" => ("video/x-msvideo", "video"),
        "pdf" => ("application/pdf", "pdf"),
        "png" => ("image/png", "image"),
        "jpg" | "jpeg" => ("image/jpeg", "image"),
        "webp" => ("image/webp", "image"),
        "gif" => ("image/gif", "image"),
        "heic" => ("image/heic", "image"),
        "mp3" => ("audio/mpeg", "audio"),
        "wav" => ("audio/wav", "audio"),
        "m4a" => ("audio/mp4", "audio"),
        "ogg" => ("audio/ogg", "audio"),
        "csv" => ("text/csv", "data"),
        "tsv" => ("text/tab-separated-values", "data"),
        "json" => ("application/json", "data"),
        "jsonl" | "ndjson" => ("application/x-ndjson", "data"),
        "md" | "markdown" => ("text/markdown", "document"),
        "txt" => ("text/plain", "document"),
        "docx" => (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "document",
        ),
        "xlsx" => (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "data",
        ),
        _ => ("application/octet-stream", "document"),
    }
}

fn should_skip_name(name: &str) -> bool {
    name.is_empty()
        || name.starts_with('.')
        || matches!(
            name,
            "node_modules" | "target" | "_build" | "deps" | "dist" | "__pycache__" | "Thumbs.db"
        )
}

fn walk_collect(root: &Path, current: &Path, out: &mut Vec<QueuedFileSpec>) {
    if out.len() >= MAX_BATCH_FILES {
        return;
    }
    let Ok(entries) = std::fs::read_dir(current) else {
        return;
    };
    let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    children.sort();

    for p in children {
        if out.len() >= MAX_BATCH_FILES {
            break;
        }
        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if should_skip_name(name) {
            continue;
        }
        if p.is_dir() {
            walk_collect(root, &p, out);
        } else if p.is_file() {
            if let Ok(meta) = std::fs::metadata(&p) {
                if meta.len() == 0 {
                    continue;
                }
                let ext = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                let (content_type, category) = classify_file(&ext);
                let rel = p
                    .strip_prefix(root)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push(QueuedFileSpec {
                    id: format!("qf_{}", out.len() + 1),
                    path: p.to_string_lossy().to_string(),
                    relative_path: rel,
                    file_name: name.to_string(),
                    ext,
                    content_type: content_type.to_string(),
                    category: category.to_string(),
                    size_bytes: meta.len(),
                });
            }
        }
    }
}

pub fn scan_upload_targets(paths: Vec<String>) -> Result<Vec<QueuedFileSpec>, String> {
    let mut out = Vec::new();
    for raw in paths {
        if out.len() >= MAX_BATCH_FILES {
            break;
        }
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            let root = p.parent().unwrap_or(&p);
            walk_collect(root, &p, &mut out);
        } else if p.is_file() {
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("file");
            if should_skip_name(name) {
                continue;
            }
            if let Ok(meta) = std::fs::metadata(&p) {
                if meta.len() == 0 {
                    continue;
                }
                let ext = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                let (content_type, category) = classify_file(&ext);
                out.push(QueuedFileSpec {
                    id: format!("qf_{}", out.len() + 1),
                    path: p.to_string_lossy().to_string(),
                    relative_path: name.to_string(),
                    file_name: name.to_string(),
                    ext,
                    content_type: content_type.to_string(),
                    category: category.to_string(),
                    size_bytes: meta.len(),
                });
            }
        }
    }
    Ok(out)
}

// ── Multipart Plan Calculation ───────────────────────────────────────────────

pub(crate) fn multipart_plan(size_bytes: u64) -> (u64, u64) {
    let min_part_for_cap = (size_bytes + MAX_MULTIPART_PARTS - 1) / MAX_MULTIPART_PARTS;
    let part_size = DEFAULT_PART_SIZE_BYTES.max(min_part_for_cap);
    let total_parts = ((size_bytes + part_size - 1) / part_size).max(1);
    (part_size, total_parts)
}

// ── Concurrent Queued Direct-to-S3 Uploader ──────────────────────────────────

pub async fn run_media_upload_queue(
    app: AppHandle,
    registry: Arc<UploadQueueRegistry>,
    req: StartUploadQueueRequest,
) -> Result<(), String> {
    let server = req.server_url.trim().trim_end_matches('/').to_string();
    let cli_token = read_cli_token_for_server(&server).ok_or_else(|| {
        format!("No CLI token found for {server}. Run `oalo login` in your terminal.")
    })?;

    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = registry
            .cancels
            .lock()
            .map_err(|_| "Upload queue registry poisoned")?;
        map.insert(req.batch_id.clone(), cancel_flag.clone());
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_FILES));
    let mut handles = Vec::with_capacity(req.files.len());

    for file in req.files {
        let permit_sem = sem.clone();
        let app_c = app.clone();
        let client_c = client.clone();
        let server_c = server.clone();
        let token_c = cli_token.clone();
        let batch_id_c = req.batch_id.clone();
        let cancel_c = cancel_flag.clone();

        handles.push(tokio::spawn(async move {
            let Ok(_permit) = permit_sem.acquire().await else {
                return false;
            };
            if cancel_c.load(Ordering::Relaxed) {
                emit_progress(
                    &app_c,
                    MediaQueueProgressEvent {
                        batch_id: batch_id_c,
                        file_id: file.id,
                        status: "cancelled".into(),
                        bytes_uploaded: 0,
                        size_bytes: file.size_bytes,
                        progress_pct: 0,
                        part_done: None,
                        total_parts: None,
                        public_url: None,
                        s3_key: None,
                        error: None,
                    },
                );
                return false;
            }

            match upload_one_file(
                &app_c,
                &client_c,
                &server_c,
                &token_c,
                &batch_id_c,
                &file,
                &cancel_c,
            )
            .await
            {
                Ok((public_url, s3_key)) => {
                    emit_progress(
                        &app_c,
                        MediaQueueProgressEvent {
                            batch_id: batch_id_c,
                            file_id: file.id,
                            status: "uploaded".into(),
                            bytes_uploaded: file.size_bytes,
                            size_bytes: file.size_bytes,
                            progress_pct: 100,
                            part_done: None,
                            total_parts: None,
                            public_url: Some(public_url),
                            s3_key: Some(s3_key),
                            error: None,
                        },
                    );
                    true
                }
                Err(err_msg) => {
                    let status = if cancel_c.load(Ordering::Relaxed) {
                        "cancelled"
                    } else {
                        "failed"
                    };
                    emit_progress(
                        &app_c,
                        MediaQueueProgressEvent {
                            batch_id: batch_id_c,
                            file_id: file.id,
                            status: status.into(),
                            bytes_uploaded: 0,
                            size_bytes: file.size_bytes,
                            progress_pct: 0,
                            part_done: None,
                            total_parts: None,
                            public_url: None,
                            s3_key: None,
                            error: Some(err_msg),
                        },
                    );
                    false
                }
            }
        }));
    }

    let mut uploaded_count = 0usize;
    let mut failed_count = 0usize;
    for h in handles {
        match h.await {
            Ok(true) => uploaded_count += 1,
            _ => failed_count += 1,
        }
    }

    let cancelled = cancel_flag.load(Ordering::Relaxed);
    if let Ok(mut map) = registry.cancels.lock() {
        map.remove(&req.batch_id);
    }

    let _ = app.emit(
        "media-queue:batch_done",
        MediaQueueBatchDoneEvent {
            batch_id: req.batch_id,
            uploaded_count,
            failed_count,
            cancelled,
        },
    );
    Ok(())
}

fn emit_progress(app: &AppHandle, ev: MediaQueueProgressEvent) {
    let _ = app.emit("media-queue:progress", ev);
}

async fn upload_one_file(
    app: &AppHandle,
    client: &reqwest::Client,
    server: &str,
    cli_token: &str,
    batch_id: &str,
    file: &QueuedFileSpec,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<(String, String), String> {
    emit_progress(
        app,
        MediaQueueProgressEvent {
            batch_id: batch_id.to_string(),
            file_id: file.id.clone(),
            status: "uploading".into(),
            bytes_uploaded: 0,
            size_bytes: file.size_bytes,
            progress_pct: 1,
            part_done: None,
            total_parts: None,
            public_url: None,
            s3_key: None,
            error: None,
        },
    );

    let (public_url, s3_key) = if file.size_bytes <= MULTIPART_THRESHOLD_BYTES {
        upload_single_part(client, server, cli_token, file).await?
    } else {
        upload_multipart(app, client, server, cli_token, batch_id, file, cancel_flag).await?
    };

    if cancel_flag.load(Ordering::Relaxed) {
        return Err("Cancelled".into());
    }

    emit_progress(
        app,
        MediaQueueProgressEvent {
            batch_id: batch_id.to_string(),
            file_id: file.id.clone(),
            status: "registering".into(),
            bytes_uploaded: file.size_bytes,
            size_bytes: file.size_bytes,
            progress_pct: 98,
            part_done: None,
            total_parts: None,
            public_url: Some(public_url.clone()),
            s3_key: Some(s3_key.clone()),
            error: None,
        },
    );

    // Best-effort register in Base Media Library (`POST /api/cli/v1/media/register`)
    let _ = client
        .post(format!("{server}/api/cli/v1/media/register"))
        .bearer_auth(cli_token)
        .json(&json!({
            "filename": file.file_name,
            "url": public_url,
            "s3_key": s3_key,
            "content_type": file.content_type,
            "size_bytes": file.size_bytes,
            "batch_id": batch_id,
            "metadata": {
                "relative_path": file.relative_path,
                "category": file.category
            }
        }))
        .send()
        .await;

    Ok((public_url, s3_key))
}

async fn upload_single_part(
    client: &reqwest::Client,
    server: &str,
    cli_token: &str,
    file: &QueuedFileSpec,
) -> Result<(String, String), String> {
    let resp = client
        .post(format!("{server}/api/cli/v1/media/upload-url"))
        .bearer_auth(cli_token)
        .json(&json!({
            "filename": file.file_name,
            "content_type": file.content_type
        }))
        .send()
        .await
        .map_err(|e| format!("Presign request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Base upload-url HTTP {status}: {}",
            body.chars().take(200).collect::<String>()
        ));
    }

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid upload-url JSON: {e}"))?;
    let upload_url = val
        .get("upload_url")
        .and_then(|v| v.as_str())
        .ok_or("Missing upload_url")?
        .to_string();
    let public_url = val
        .get("public_url")
        .and_then(|v| v.as_str())
        .ok_or("Missing public_url")?
        .to_string();
    let s3_key = val
        .get("s3_key")
        .and_then(|v| v.as_str())
        .ok_or("Missing s3_key")?
        .to_string();

    let path_owned = file.path.clone();
    let bytes = tokio::task::spawn_blocking(move || std::fs::read(&path_owned))
        .await
        .map_err(|e| format!("Read task failed: {e}"))?
        .map_err(|e| format!("Failed reading {}: {e}", file.file_name))?;

    let mut last_err = String::new();
    for attempt in 0..3 {
        let put = client
            .put(&upload_url)
            .header("Content-Type", &file.content_type)
            .body(bytes.clone())
            .send()
            .await;
        match put {
            Ok(r) if r.status().is_success() => return Ok((public_url, s3_key)),
            Ok(r) => {
                last_err = format!("S3 PUT HTTP {}", r.status());
            }
            Err(e) => {
                last_err = format!("S3 PUT error: {e}");
            }
        }
        if attempt < 2 {
            tokio::time::sleep(Duration::from_millis(600 * (attempt + 1))).await;
        }
    }
    Err(last_err)
}

async fn upload_multipart(
    app: &AppHandle,
    client: &reqwest::Client,
    server: &str,
    cli_token: &str,
    batch_id: &str,
    file: &QueuedFileSpec,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<(String, String), String> {
    let (part_size, total_parts) = multipart_plan(file.size_bytes);

    let start_resp = client
        .post(format!("{server}/api/cli/v1/media/multipart/start"))
        .bearer_auth(cli_token)
        .json(&json!({
            "filename": file.file_name,
            "content_type": file.content_type,
            "total_parts": total_parts
        }))
        .send()
        .await
        .map_err(|e| format!("Multipart start failed: {e}"))?;

    if !start_resp.status().is_success() {
        let status = start_resp.status();
        let body = start_resp.text().await.unwrap_or_default();
        return Err(format!(
            "Multipart start HTTP {status}: {}",
            body.chars().take(200).collect::<String>()
        ));
    }

    let start_val: Value = start_resp
        .json()
        .await
        .map_err(|e| format!("Invalid multipart start JSON: {e}"))?;
    let upload_id = start_val
        .get("upload_id")
        .and_then(|v| v.as_str())
        .ok_or("Missing upload_id")?
        .to_string();
    let s3_key = start_val
        .get("s3_key")
        .and_then(|v| v.as_str())
        .ok_or("Missing s3_key")?
        .to_string();
    let presigned_map = start_val
        .get("presigned_urls")
        .and_then(|v| v.as_object())
        .ok_or("Missing presigned_urls")?;

    let mut completed_parts: Vec<Value> = Vec::with_capacity(total_parts as usize);
    let mut uploaded_so_far: u64 = 0;

    for part_num in 1..=total_parts {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        let part_url = presigned_map
            .get(&part_num.to_string())
            .and_then(|v| v.as_str())
            .ok_or_else(|| format!("Missing presigned URL for part {part_num}"))?
            .to_string();

        let offset = (part_num - 1) * part_size;
        let to_read = part_size.min(file.size_bytes.saturating_sub(offset)) as usize;
        let path_owned = file.path.clone();

        let chunk = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let mut f = File::open(&path_owned).map_err(|e| format!("Open failed: {e}"))?;
            f.seek(SeekFrom::Start(offset))
                .map_err(|e| format!("Seek failed: {e}"))?;
            let mut buf = vec![0u8; to_read];
            f.read_exact(&mut buf)
                .map_err(|e| format!("Read part failed: {e}"))?;
            Ok(buf)
        })
        .await
        .map_err(|e| format!("Part read task failed: {e}"))??;

        let mut part_etag: Option<String> = None;
        let mut last_err = String::new();
        for attempt in 0..3 {
            let put = client.put(&part_url).body(chunk.clone()).send().await;
            match put {
                Ok(r) if r.status().is_success() => {
                    if let Some(etag) = r.headers().get("etag").and_then(|h| h.to_str().ok()) {
                        part_etag = Some(etag.to_string());
                        break;
                    }
                    last_err = format!("S3 part {part_num} response missing ETag");
                }
                Ok(r) => {
                    last_err = format!("S3 part {part_num} HTTP {}", r.status());
                }
                Err(e) => {
                    last_err = format!("S3 part {part_num} error: {e}");
                }
            }
            if attempt < 2 {
                tokio::time::sleep(Duration::from_millis(700 * (attempt + 1))).await;
            }
        }

        let etag = part_etag.ok_or(last_err)?;
        completed_parts.push(json!({
            "part_number": part_num,
            "etag": etag
        }));

        uploaded_so_far += to_read as u64;
        let pct = ((uploaded_so_far as f64 / file.size_bytes.max(1) as f64) * 95.0)
            .clamp(1.0, 95.0) as u8;
        emit_progress(
            app,
            MediaQueueProgressEvent {
                batch_id: batch_id.to_string(),
                file_id: file.id.clone(),
                status: "uploading".into(),
                bytes_uploaded: uploaded_so_far,
                size_bytes: file.size_bytes,
                progress_pct: pct,
                part_done: Some(part_num),
                total_parts: Some(total_parts),
                public_url: None,
                s3_key: Some(s3_key.clone()),
                error: None,
            },
        );
    }

    let complete_resp = client
        .post(format!("{server}/api/cli/v1/media/multipart/complete"))
        .bearer_auth(cli_token)
        .json(&json!({
            "s3_key": s3_key,
            "upload_id": upload_id,
            "parts": completed_parts
        }))
        .send()
        .await
        .map_err(|e| format!("Multipart complete failed: {e}"))?;

    if !complete_resp.status().is_success() {
        let status = complete_resp.status();
        let body = complete_resp.text().await.unwrap_or_default();
        return Err(format!(
            "Multipart complete HTTP {status}: {}",
            body.chars().take(200).collect::<String>()
        ));
    }

    let complete_val: Value = complete_resp
        .json()
        .await
        .map_err(|e| format!("Invalid multipart complete JSON: {e}"))?;
    let public_url = complete_val
        .get("public_url")
        .and_then(|v| v.as_str())
        .ok_or("Missing public_url from multipart complete")?
        .to_string();

    Ok((public_url, s3_key))
}

// ── Optional Video Keyframe Extraction (when ffmpeg is installed locally) ────

fn extract_video_keyframe_data_uri(video_path: &Path) -> Option<String> {
    let ffmpeg = find_binary("ffmpeg")?;
    let tmp = std::env::temp_dir().join(format!("oalo_kf_{}.jpg", uuid::Uuid::new_v4()));
    let out = Command::new(ffmpeg)
        .args([
            "-y",
            "-ss",
            "00:00:01",
            "-i",
            video_path.to_string_lossy().as_ref(),
            "-frames:v",
            "1",
            "-vf",
            "scale=480:-2",
            "-q:v",
            "5",
            tmp.to_string_lossy().as_ref(),
        ])
        .env("PATH", augmented_path())
        .output()
        .ok()?;
    let bytes = if out.status.success() {
        std::fs::read(&tmp).ok()
    } else {
        None
    };
    let _ = std::fs::remove_file(&tmp);
    bytes.map(|b| format!("data:image/jpeg;base64,{}", base64_encode(&b)))
}

// ── AI Batch Organizer (Uploaded Folder Manifest → Sync Models + KG) ─────────

fn batch_organizer_tools() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "oalo_list_models",
                "description": "List existing Oalo Base Sync models (tables) and their fields.",
                "parameters": { "type": "object", "properties": {} }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_create_model",
                "description": "Create a new Oalo Base Sync model (table) in dev and prod. Field types: string, text, integer, float, boolean, date, datetime, json, list, references:<table>.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string" },
                        "fields": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "name": { "type": "string" },
                                    "type": { "type": "string" }
                                },
                                "required": ["name", "type"]
                            }
                        },
                        "owner_field": { "type": "string" }
                    },
                    "required": ["name", "fields"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_write_rows",
                "description": "Upsert clean rows into an Oalo Base Sync model's `dev` staging schema. Every row MUST include a deterministic string `id`.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "table": { "type": "string" },
                        "rows": { "type": "array", "items": { "type": "object" } }
                    },
                    "required": ["table", "rows"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_list_bots",
                "description": "List bots on the Base so you can find a bot_id for Knowledge Graph nodes.",
                "parameters": { "type": "object", "properties": {} }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_knowledge_create_node",
                "description": "Insert a structured node into a bot's Permissioned Knowledge Graph.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "bot_id": { "type": "string" },
                        "title": { "type": "string" },
                        "summary": { "type": "string" },
                        "content": { "type": "string" },
                        "kind": { "type": "string" }
                    },
                    "required": ["bot_id", "title", "content"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_knowledge_create_edge",
                "description": "Connect two nodes in a bot's Permissioned Knowledge Graph.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "bot_id": { "type": "string" },
                        "from": { "type": "string" },
                        "to": { "type": "string" },
                        "relation": { "type": "string" }
                    },
                    "required": ["bot_id", "from", "to", "relation"]
                }
            }
        }
    ])
}

pub async fn run_ai_batch_organize(app: AppHandle, req: AiBatchOrganizeRequest) -> Result<(), String> {
    let rid = req.request_id.clone();
    let emit_ev = |kind: &str,
                   text: String,
                   summary: Option<String>,
                   table: Option<String>,
                   rows_written: Option<usize>,
                   nodes_created: Option<usize>| {
        let _ = app.emit(
            "data-import:event",
            DataImportEvent {
                request_id: rid.clone(),
                kind: kind.to_string(),
                text,
                summary,
                table,
                rows_written,
                nodes_created,
            },
        );
    };

    if req.items.is_empty() {
        let msg = "No uploaded files to organize.".to_string();
        emit_ev("error", msg.clone(), None, None, None, None);
        return Err(msg);
    }

    emit_ev(
        "status",
        format!(
            "Organizing {} uploaded files with {}…",
            req.items.len(),
            req.llm_model
        ),
        None,
        None,
        None,
        None,
    );

    let mut manifest_text = format!(
        "Uploaded Batch Manifest ({} files, already uploaded to S3 and registered on Base):\n",
        req.items.len()
    );
    if let Some(ref bid) = req.target_bot_id {
        if !bid.trim().is_empty() {
            manifest_text.push_str(&format!("Preferred bot_id for Knowledge Graph: `{}`\n", bid.trim()));
        }
    }
    if !req.instruction.trim().is_empty() {
        manifest_text.push_str(&format!("User instruction: {}\n\n", req.instruction.trim()));
    }

    let mut media_parts: Vec<Value> = Vec::new();
    let mut attached_media_count = 0usize;
    let mut extra_doc_snippets = String::new();

    for (idx, item) in req.items.iter().enumerate() {
        manifest_text.push_str(&format!(
            "{}. `{}` ({}, {}, {} bytes)\n   public_url: {}\n   s3_key: {}\n",
            idx + 1,
            item.relative_path,
            item.category,
            item.content_type,
            item.size_bytes,
            item.public_url,
            item.s3_key
        ));

        let local = Path::new(&item.local_path);
        if !local.is_file() {
            continue;
        }

        if item.category == "data" || item.category == "document" {
            if let Ok(raw) = std::fs::read_to_string(local) {
                let clip: String = raw.chars().take(12_000).collect();
                if !clip.trim().is_empty() {
                    extra_doc_snippets.push_str(&format!(
                        "\n--- File `{}` ---\n{}\n",
                        item.relative_path, clip
                    ));
                }
            }
        } else if item.category == "pdf" {
            let txt = extract_pdf_text(local);
            if !txt.trim().is_empty() {
                let clip: String = txt.chars().take(12_000).collect();
                extra_doc_snippets.push_str(&format!(
                    "\n--- Extracted PDF `{}` ---\n{}\n",
                    item.relative_path, clip
                ));
            } else if attached_media_count < 6 && item.size_bytes <= 8 * 1024 * 1024 {
                if let Ok(bytes) = std::fs::read(local) {
                    media_parts.push(json!({
                        "type": "image_url",
                        "image_url": { "url": format!("data:application/pdf;base64,{}", base64_encode(&bytes)) }
                    }));
                    attached_media_count += 1;
                }
            }
        } else if item.category == "image" && attached_media_count < 6 && item.size_bytes <= 5 * 1024 * 1024 {
            if let Ok(bytes) = std::fs::read(local) {
                media_parts.push(json!({
                    "type": "image_url",
                    "image_url": { "url": format!("data:{};base64,{}", item.content_type, base64_encode(&bytes)) }
                }));
                attached_media_count += 1;
            }
        } else if item.category == "video" && attached_media_count < 6 {
            let ambiguous = item.file_name.to_uppercase().starts_with("IMG_")
                || item.file_name.to_uppercase().starts_with("VID_")
                || item.file_name.to_uppercase().starts_with("MOV_")
                || req.items.len() <= 6;
            if ambiguous {
                if let Some(uri) = extract_video_keyframe_data_uri(local) {
                    media_parts.push(json!({
                        "type": "image_url",
                        "image_url": { "url": uri }
                    }));
                    manifest_text.push_str("   (1-second video keyframe attached for visual identification)\n");
                    attached_media_count += 1;
                }
            }
        }
    }

    if !extra_doc_snippets.is_empty() {
        let total_clip: String = extra_doc_snippets.chars().take(40_000).collect();
        manifest_text.push_str("\nExtracted Text / Data Contents:\n");
        manifest_text.push_str(&total_clip);
    }

    let mut user_content = vec![json!({ "type": "text", "text": manifest_text })];
    user_content.extend(media_parts);

    let sys_prompt = "You are Oalo Base Batch Organizer. The user just uploaded a folder/batch of media, videos, PDFs, images, and/or spreadsheets to S3 on their Oalo Base.\n\
Your job is to organize these assets into clean, relational Oalo Sync models (e.g. `exercises`, `workouts`, `programs`, `lessons`, `products`) AND/OR Bot Permissioned Knowledge Graph nodes.\n\
Rules:\n\
1. First call `oalo_list_models` to reuse existing Sync models whenever they fit.\n\
2. If models don't exist yet, create clean snake_case models via `oalo_create_model` (include fields like `video_url:string`, `thumbnail_url:string`, `pdf_url:string`, `category:string`, `description:text`, etc.).\n\
3. ALWAYS link every uploaded video/image/PDF row using the EXACT `public_url` from the manifest — never invent URLs.\n\
4. Use folder hierarchy (e.g. `Lower Body/rdl.mp4`) + accompanying PDFs/spreadsheets to populate categories, muscle groups, reps/sets, and workout relationships cleanly.\n\
5. Write rows safely into `dev` via `oalo_write_rows` (every row MUST have a deterministic string `id`). For policy/coaching guides or long-form PDFs, also insert Knowledge Graph nodes via `oalo_knowledge_create_node` when helpful.\n\
6. Finish with a clear summary listing every table updated/created, row counts, and remind the user to review `dev` and click Promote when ready.";

    let mut messages: Vec<Value> = vec![
        json!({ "role": "system", "content": sys_prompt }),
        json!({ "role": "user", "content": user_content }),
    ];

    let endpoint = format!("{}/chat/completions", req.llm_base_url.trim_end_matches('/'));
    let bearer = cli_token_for_llm_base_url(&req.llm_base_url);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let tools = batch_organizer_tools();
    let mut total_rows = 0usize;
    let mut total_nodes = 0usize;
    let mut last_table: Option<String> = None;

    for _round in 0..16 {
        let mut http = client.post(&endpoint).json(&json!({
            "model": req.llm_model,
            "messages": messages,
            "tools": tools,
            "stream": false
        }));
        if let Some(ref tok) = bearer {
            http = http.bearer_auth(tok);
        }

        let resp = match http.send().await {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("LLM request failed: {e}");
                emit_ev("error", msg.clone(), None, last_table, Some(total_rows), Some(total_nodes));
                return Err(msg);
            }
        };

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let msg = format!("LLM HTTP {status}: {}", body.chars().take(320).collect::<String>());
            emit_ev("error", msg.clone(), None, last_table, Some(total_rows), Some(total_nodes));
            return Err(msg);
        }

        let val: Value = match resp.json().await {
            Ok(v) => v,
            Err(e) => {
                let msg = format!("Invalid LLM JSON: {e}");
                emit_ev("error", msg.clone(), None, last_table, Some(total_rows), Some(total_nodes));
                return Err(msg);
            }
        };

        let msg = val.pointer("/choices/0/message").cloned().unwrap_or_else(|| json!({}));
        if let Some(text) = msg.get("content").and_then(|v| v.as_str()) {
            if !text.trim().is_empty() {
                emit_ev("text", text.to_string(), None, last_table.clone(), Some(total_rows), Some(total_nodes));
            }
        }

        let tool_calls = msg
            .get("tool_calls")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if tool_calls.is_empty() {
            break;
        }
        messages.push(msg);

        for tc in tool_calls {
            let call_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_0").to_string();
            let fn_name = tc.pointer("/function/name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let raw_args = tc.pointer("/function/arguments").and_then(|v| v.as_str()).unwrap_or("{}");
            let args: Value = serde_json::from_str(raw_args).unwrap_or_else(|_| json!({}));

            let srv = req.server_url.clone();
            let fn_c = fn_name.clone();
            let args_c = args.clone();
            let (summary, output_str, written_delta, nodes_delta, touched) =
                tokio::task::spawn_blocking(move || execute_base_data_tool(&srv, &fn_c, &args_c))
                    .await
                    .map_err(|e| format!("Tool task failed: {e}"))?;

            total_rows += written_delta;
            total_nodes += nodes_delta;
            if let Some(t) = touched {
                last_table = Some(t);
            }

            emit_ev(
                "tool",
                summary,
                Some(output_str.chars().take(240).collect()),
                last_table.clone(),
                Some(total_rows),
                Some(total_nodes),
            );

            messages.push(json!({
                "role": "tool",
                "tool_call_id": call_id,
                "name": fn_name,
                "content": output_str
            }));
        }
    }

    emit_ev(
        "done",
        "AI organization complete.".into(),
        None,
        last_table,
        Some(total_rows),
        Some(total_nodes),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_s3_multipart_plans_safely() {
        // 45 MB video -> 10 MB parts, 5 parts
        assert_eq!(multipart_plan(45 * 1024 * 1024), (10 * 1024 * 1024, 5));
        // 15 GB huge video -> scales part size so total_parts <= 1000
        let (part_size, total_parts) = multipart_plan(15 * 1024 * 1024 * 1024);
        assert!(total_parts <= MAX_MULTIPART_PARTS);
        assert!(part_size * total_parts >= 15 * 1024 * 1024 * 1024);
    }

    #[test]
    fn scans_nested_folders_skipping_dotfiles_and_preserving_relative_paths() {
        let dir = std::env::temp_dir().join(format!("oalo_scan_test_{}", uuid::Uuid::new_v4()));
        let sub = dir.join("Lower Body");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("rdl.mp4"), b"fake video bytes").unwrap();
        std::fs::write(dir.join("program.pdf"), b"%PDF-1.4 fake").unwrap();
        std::fs::write(dir.join(".DS_Store"), b"junk").unwrap();

        let files = scan_upload_targets(vec![dir.to_string_lossy().to_string()]).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(files.len(), 2);
        let rdl = files.iter().find(|f| f.file_name == "rdl.mp4").unwrap();
        assert_eq!(rdl.category, "video");
        assert_eq!(rdl.content_type, "video/mp4");
        assert!(rdl.relative_path.ends_with("Lower Body/rdl.mp4"));

        let pdf = files.iter().find(|f| f.file_name == "program.pdf").unwrap();
        assert_eq!(pdf.category, "pdf");
        assert_eq!(pdf.content_type, "application/pdf");
    }

    #[tokio::test]
    async fn uploads_single_part_media_via_base_presign_and_s3_put() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_url = format!("http://127.0.0.1:{}", addr.port());
        let upload_put_url = format!("{server_url}/s3-put/clip.mp4");
        let public_cdn_url = format!("{server_url}/media/clip.mp4");

        let dir = std::env::temp_dir().join(format!("oalo_media_put_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("clip.mp4");
        let payload = b"FAKE_MP4_BINARY_PAYLOAD_12345";
        std::fs::write(&file_path, payload).unwrap();

        let put_url_bg = upload_put_url.clone();
        let pub_url_bg = public_cdn_url.clone();
        let srv = tokio::spawn(async move {
            // 1. POST /api/cli/v1/media/upload-url
            let (mut sock1, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = sock1.read(&mut buf).await.unwrap();
            let req1 = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req1.contains("POST /api/cli/v1/media/upload-url"));
            assert!(req1.to_ascii_lowercase().contains("authorization: bearer cli_tok_media"));
            let body = json!({
                "upload_url": put_url_bg,
                "public_url": pub_url_bg,
                "s3_key": "uploads/clip.mp4"
            })
            .to_string();
            let resp1 = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock1.write_all(resp1.as_bytes()).await.unwrap();
            sock1.shutdown().await.unwrap();

            // 2. PUT /s3-put/clip.mp4
            let (mut sock2, _) = listener.accept().await.unwrap();
            let mut buf2 = Vec::new();
            let mut tmp = [0u8; 4096];
            loop {
                let k = sock2.read(&mut tmp).await.unwrap();
                if k == 0 {
                    break;
                }
                buf2.extend_from_slice(&tmp[..k]);
                if buf2.windows(payload.len()).any(|w| w == payload) {
                    break;
                }
            }
            let req2 = String::from_utf8_lossy(&buf2);
            assert!(req2.contains("PUT /s3-put/clip.mp4"));
            assert!(req2.contains("FAKE_MP4_BINARY_PAYLOAD_12345"));
            let resp2 = "HTTP/1.1 200 OK\r\nETag: \"etag-1\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            sock2.write_all(resp2.as_bytes()).await.unwrap();
            sock2.shutdown().await.unwrap();
        });

        let client = reqwest::Client::new();
        let spec = QueuedFileSpec {
            id: "f1".into(),
            path: file_path.to_string_lossy().to_string(),
            file_name: "clip.mp4".into(),
            relative_path: "clip.mp4".into(),
            ext: "mp4".into(),
            content_type: "video/mp4".into(),
            category: "video".into(),
            size_bytes: payload.len() as u64,
        };
        let (pub_url, s3_key) = upload_single_part(&client, &server_url, "cli_tok_media", &spec)
            .await
            .unwrap();
        srv.await.unwrap();

        assert_eq!(pub_url, public_cdn_url);
        assert_eq!(s3_key, "uploads/clip.mp4");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
