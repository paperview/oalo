use crate::llama::desktop_dir;
use crate::providers::{augmented_path, find_binary};
use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{create_dir_all, read_dir, read_to_string, remove_file, write};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scene3dLayers {
    pub core_json: String,
    pub lighting: String,
    pub environment: String,
    pub materials: String,
    pub entities: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesignPinRecord {
    pub id: String,
    pub artboard_id: String,
    pub pin_number: u32,
    pub x_pct: f64,
    pub y_pct: f64,
    pub selector: String,
    pub element_text: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesignArtboardRecord {
    pub id: String,
    pub parent_ids: Vec<String>,
    pub lens: String,
    pub title: String,
    pub rationale: String,
    pub status: String, // "ready" | "generating" | "error"
    pub model_label: String,
    pub html: String,
    pub scene_layers: Option<Scene3dLayers>,
    pub tokens: Value,
    pub pos_x: f64,
    pub pos_y: f64,
    pub branch_name: Option<String>,
    pub error: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesignCanvasSession {
    pub id: String,
    pub title: String,
    pub canvas_kind: String, // "ui" | "scene3d"
    pub project_id: Option<String>,
    pub prompt: String,
    pub locked_artboard_id: Option<String>,
    pub artboards: Vec<DesignArtboardRecord>,
    pub pins: Vec<DesignPinRecord>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesignSessionSummary {
    pub id: String,
    pub title: String,
    pub canvas_kind: String,
    pub project_id: Option<String>,
    pub artboard_count: usize,
    pub locked_artboard_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct DesignGenerateRequest {
    pub request_id: String,
    pub engine_kind: String, // "local" | "cli"
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub cli_provider: Option<String>, // "claude" | "codex" | "opencode"
    pub system_prompt: String,
    pub user_prompt: String,
    pub temperature: Option<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesignChunkEvent {
    pub request_id: String,
    pub delta: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesignDoneEvent {
    pub request_id: String,
    pub full_text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesignErrorEvent {
    pub request_id: String,
    pub error: String,
}

#[derive(Debug, Deserialize)]
pub struct DesignLockRepoRequest {
    pub repo_path: String,
    #[allow(dead_code)]
    pub name: String,
    pub design_md: String,
    pub tokens_json: String,
    pub theme_css: String,
    pub specimen_html: String,
    pub claude_block: String,
    pub scene_layers: Option<Scene3dLayers>,
    pub scene_preview_html: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesignLockRepoResult {
    pub written_files: Vec<String>,
}

fn design_sessions_dir() -> PathBuf {
    let dir = desktop_dir().join("design").join("sessions");
    let _ = create_dir_all(&dir);
    dir
}

fn safe_id(id: &str) -> Result<&str, String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid design session identifier".to_string());
    }
    Ok(id)
}

pub fn list_design_sessions() -> Vec<DesignSessionSummary> {
    let dir = design_sessions_dir();
    let mut out = Vec::new();
    if let Ok(entries) = read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = read_to_string(&p) {
                if let Ok(s) = serde_json::from_str::<DesignCanvasSession>(&raw) {
                    out.push(DesignSessionSummary {
                        id: s.id,
                        title: s.title,
                        canvas_kind: s.canvas_kind,
                        project_id: s.project_id,
                        artboard_count: s.artboards.len(),
                        locked_artboard_id: s.locked_artboard_id,
                        updated_at: s.updated_at,
                    });
                }
            }
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

pub fn load_design_session(id: &str) -> Result<DesignCanvasSession, String> {
    let id = safe_id(id)?;
    let path = design_sessions_dir().join(format!("{id}.json"));
    let raw = read_to_string(&path).map_err(|e| format!("Failed to read design session: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Corrupt design session: {e}"))
}

pub fn save_design_session(mut session: DesignCanvasSession) -> Result<DesignCanvasSession, String> {
    let id = safe_id(&session.id)?.to_string();
    session.updated_at = Utc::now().to_rfc3339();
    let path = design_sessions_dir().join(format!("{id}.json"));
    let body = serde_json::to_string_pretty(&session).map_err(|e| e.to_string())?;
    write(&path, body).map_err(|e| format!("Failed to save design session: {e}"))?;
    Ok(session)
}

pub fn delete_design_session(id: &str) -> Result<(), String> {
    let id = safe_id(id)?;
    let path = design_sessions_dir().join(format!("{id}.json"));
    if path.exists() {
        remove_file(&path).map_err(|e| format!("Failed to delete design session: {e}"))?;
    }
    Ok(())
}

pub async fn run_design_generate(app: AppHandle, req: DesignGenerateRequest) -> Result<(), String> {
    if req.engine_kind == "cli" {
        return run_design_generate_cli(app, req).await;
    }
    run_design_generate_local_openai(app, req).await
}

pub(crate) async fn stream_design_generate_local_openai<F>(
    req: &DesignGenerateRequest,
    mut on_chunk: F,
) -> Result<String, String>
where
    F: FnMut(&str),
{
    let base_url = req
        .base_url
        .as_deref()
        .unwrap_or("http://127.0.0.1:8080/v1")
        .trim_end_matches('/');
    let model = req.model.as_deref().unwrap_or("local-model");
    let url = format!("{base_url}/chat/completions");

    let payload = json!({
        "model": model,
        "messages": [
            { "role": "system", "content": req.system_prompt },
            { "role": "user", "content": req.user_prompt }
        ],
        "temperature": req.temperature.unwrap_or(0.75),
        "stream": true
    });

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let mut http_req = client.post(&url).json(&payload);
    if let Some(token) = crate::providers::cli_token_for_llm_base_url(base_url) {
        http_req = http_req.bearer_auth(token);
    }

    let resp = http_req
        .send()
        .await
        .map_err(|e| format!("Could not reach local model at {base_url}: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {status}: {}", body.chars().take(280).collect::<String>()));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut full = String::new();

    while let Some(item) = stream.next().await {
        match item {
            Ok(bytes) => {
                buf.push_str(&String::from_utf8_lossy(&bytes));
                while let Some(nl) = buf.find('\n') {
                    let line = buf[..nl].trim().to_string();
                    buf.drain(..=nl);
                    if !line.starts_with("data:") {
                        continue;
                    }
                    let data = line.trim_start_matches("data:").trim();
                    if data == "[DONE]" || data.is_empty() {
                        continue;
                    }
                    if let Ok(parsed) = serde_json::from_str::<Value>(data) {
                        if let Some(delta) = parsed
                            .pointer("/choices/0/delta/content")
                            .and_then(|v| v.as_str())
                        {
                            if !delta.is_empty() {
                                full.push_str(delta);
                                on_chunk(delta);
                            }
                        }
                    }
                }
            }
            Err(e) => {
                return Err(format!("Stream interrupted: {e}"));
            }
        }
    }

    Ok(full)
}

async fn run_design_generate_local_openai(
    app: AppHandle,
    req: DesignGenerateRequest,
) -> Result<(), String> {
    let req_id = req.request_id.clone();
    match stream_design_generate_local_openai(&req, |delta| {
        let _ = app.emit(
            "design:chunk",
            DesignChunkEvent {
                request_id: req_id.clone(),
                delta: delta.to_string(),
            },
        );
    })
    .await
    {
        Ok(full) => {
            let _ = app.emit(
                "design:done",
                DesignDoneEvent {
                    request_id: req.request_id,
                    full_text: full,
                },
            );
            Ok(())
        }
        Err(msg) => {
            let _ = app.emit(
                "design:error",
                DesignErrorEvent {
                    request_id: req.request_id,
                    error: msg.clone(),
                },
            );
            Err(msg)
        }
    }
}

async fn run_design_generate_cli(app: AppHandle, req: DesignGenerateRequest) -> Result<(), String> {
    let provider = req.cli_provider.as_deref().unwrap_or("claude").to_string();
    let combined_prompt = format!("{}\n\n---\n\n{}", req.system_prompt, req.user_prompt);
    let req_id = req.request_id.clone();

    let app_bg = app.clone();
    let handle = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let bin = find_binary(&provider)
            .ok_or_else(|| format!("CLI `{provider}` not found on PATH"))?;
        let mut cmd = Command::new(&bin);
        cmd.env("PATH", augmented_path());
        match provider.as_str() {
            "claude" => {
                cmd.args(["-p", &combined_prompt, "--output-format", "text"]);
            }
            "codex" => {
                cmd.args(["exec", &combined_prompt]);
            }
            "opencode" => {
                cmd.args(["run", &combined_prompt]);
            }
            _ => {
                cmd.args(["-p", &combined_prompt]);
            }
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start {provider}: {e}"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Missing stdout pipe".to_string())?;
        let reader = BufReader::new(stdout);
        let mut full = String::new();
        for line in reader.lines().map_while(Result::ok) {
            let chunk = format!("{line}\n");
            full.push_str(&chunk);
            let _ = app_bg.emit(
                "design:chunk",
                DesignChunkEvent {
                    request_id: req_id.clone(),
                    delta: chunk,
                },
            );
        }
        let status = child
            .wait()
            .map_err(|e| format!("Failed waiting for {provider}: {e}"))?;
        if !status.success() && full.trim().is_empty() {
            return Err(format!("{provider} exited with status {status}"));
        }
        let _ = app_bg.emit(
            "design:done",
            DesignDoneEvent {
                request_id: req_id.clone(),
                full_text: full.clone(),
            },
        );
        Ok(full)
    });

    match handle.await {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => {
            let _ = app.emit(
                "design:error",
                DesignErrorEvent {
                    request_id: req.request_id,
                    error: e.clone(),
                },
            );
            Err(e)
        }
        Err(e) => {
            let msg = format!("CLI task failed: {e}");
            let _ = app.emit(
                "design:error",
                DesignErrorEvent {
                    request_id: req.request_id,
                    error: msg.clone(),
                },
            );
            Err(msg)
        }
    }
}

const START_MARKER: &str = "<!-- OALO_DESIGN_SYSTEM_START -->";
const END_MARKER: &str = "<!-- OALO_DESIGN_SYSTEM_END -->";

fn upsert_claude_design_block(existing: &str, block: &str) -> String {
    let wrapped = format!("{START_MARKER}\n{}\n{END_MARKER}", block.trim());
    if let (Some(start), Some(end)) = (existing.find(START_MARKER), existing.find(END_MARKER)) {
        if end >= start {
            let after_end = end + END_MARKER.len();
            let mut out = String::new();
            out.push_str(&existing[..start]);
            out.push_str(&wrapped);
            out.push_str(&existing[after_end..]);
            return out;
        }
    }
    if existing.trim().is_empty() {
        format!("{wrapped}\n")
    } else {
        format!("{}\n\n{wrapped}\n", existing.trim_end())
    }
}

pub fn lock_design_to_repo(req: DesignLockRepoRequest) -> Result<DesignLockRepoResult, String> {
    let root = Path::new(&req.repo_path);
    if !root.is_dir() {
        return Err(format!("Repository path not found: {}", req.repo_path));
    }

    let design_dir = root.join(".oalo").join("design");
    create_dir_all(&design_dir).map_err(|e| format!("Failed creating .oalo/design: {e}"))?;

    let mut written = Vec::new();

    let md_path = design_dir.join("DESIGN.md");
    write(&md_path, &req.design_md).map_err(|e| format!("Write DESIGN.md failed: {e}"))?;
    written.push(".oalo/design/DESIGN.md".to_string());

    let tok_path = design_dir.join("design-tokens.json");
    write(&tok_path, &req.tokens_json)
        .map_err(|e| format!("Write design-tokens.json failed: {e}"))?;
    written.push(".oalo/design/design-tokens.json".to_string());

    let css_path = design_dir.join("theme.css");
    write(&css_path, &req.theme_css).map_err(|e| format!("Write theme.css failed: {e}"))?;
    written.push(".oalo/design/theme.css".to_string());

    let spec_path = design_dir.join("specimen.html");
    write(&spec_path, &req.specimen_html)
        .map_err(|e| format!("Write specimen.html failed: {e}"))?;
    written.push(".oalo/design/specimen.html".to_string());

    if let Some(layers) = &req.scene_layers {
        let s3d = design_dir.join("scene3d");
        create_dir_all(&s3d).map_err(|e| format!("Failed creating .oalo/design/scene3d: {e}"))?;
        write(s3d.join("scene.core.json"), &layers.core_json)
            .map_err(|e| format!("Write scene.core.json failed: {e}"))?;
        write(s3d.join("lighting.js"), &layers.lighting)
            .map_err(|e| format!("Write lighting.js failed: {e}"))?;
        write(s3d.join("environment.js"), &layers.environment)
            .map_err(|e| format!("Write environment.js failed: {e}"))?;
        write(s3d.join("materials.js"), &layers.materials)
            .map_err(|e| format!("Write materials.js failed: {e}"))?;
        write(s3d.join("entities.js"), &layers.entities)
            .map_err(|e| format!("Write entities.js failed: {e}"))?;
        written.extend([
            ".oalo/design/scene3d/scene.core.json".to_string(),
            ".oalo/design/scene3d/lighting.js".to_string(),
            ".oalo/design/scene3d/environment.js".to_string(),
            ".oalo/design/scene3d/materials.js".to_string(),
            ".oalo/design/scene3d/entities.js".to_string(),
        ]);
        if let Some(preview) = &req.scene_preview_html {
            write(s3d.join("preview.html"), preview)
                .map_err(|e| format!("Write scene3d/preview.html failed: {e}"))?;
            written.push(".oalo/design/scene3d/preview.html".to_string());
        }
    }

    let claude_path = root.join("CLAUDE.md");
    let existing_claude = read_to_string(&claude_path).unwrap_or_default();
    let updated_claude = upsert_claude_design_block(&existing_claude, &req.claude_block);
    write(&claude_path, updated_claude).map_err(|e| format!("Write CLAUDE.md failed: {e}"))?;
    written.push("CLAUDE.md".to_string());

    Ok(DesignLockRepoResult {
        written_files: written,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::remove_dir_all;

    #[test]
    fn locks_2d_and_3d_design_files_and_updates_claude_idempotently() {
        let tmp = std::env::temp_dir().join(format!("oalo_design_lock_test_{}", std::process::id()));
        let _ = remove_dir_all(&tmp);
        create_dir_all(&tmp).unwrap();
        write(tmp.join("CLAUDE.md"), "# Existing Repo Guide\n\nKeep tests green.\n").unwrap();

        let req = DesignLockRepoRequest {
            repo_path: tmp.to_string_lossy().to_string(),
            name: "Obsidian Arena".into(),
            design_md: "# Design Language: Obsidian Arena\n".into(),
            tokens_json: r##"{"colors":{"bg":"#090a0c","accent":"#0c9490"}}"##.into(),
            theme_css: ":root { --bg: #090a0c; --accent: #0c9490; }\n".into(),
            specimen_html: "<!doctype html><html><body>Specimen</body></html>".into(),
            claude_block: "## Active Design System: Obsidian Arena".into(),
            scene_layers: Some(Scene3dLayers {
                core_json: r#"{"camera":[0,4,9]}"#.into(),
                lighting: "// lighting".into(),
                environment: "// env".into(),
                materials: "// mats".into(),
                entities: "// entities".into(),
            }),
            scene_preview_html: Some("<!doctype html><html><body>3D</body></html>".into()),
        };

        let res = lock_design_to_repo(req).unwrap();
        assert!(res.written_files.contains(&".oalo/design/DESIGN.md".to_string()));
        assert!(res
            .written_files
            .contains(&".oalo/design/scene3d/scene.core.json".to_string()));

        // Re-lock with updated name and ensure CLAUDE.md replaces cleanly without duplicating markers
        let req2 = DesignLockRepoRequest {
            repo_path: tmp.to_string_lossy().to_string(),
            name: "Obsidian Arena v2".into(),
            design_md: "# Design Language: Obsidian Arena v2\n".into(),
            tokens_json: r##"{"colors":{"bg":"#090a0c","accent":"#44d8b9"}}"##.into(),
            theme_css: ":root { --bg: #090a0c; --accent: #44d8b9; }\n".into(),
            specimen_html: "<!doctype html><html><body>Specimen v2</body></html>".into(),
            claude_block: "## Active Design System: Obsidian Arena v2".into(),
            scene_layers: None,
            scene_preview_html: None,
        };
        lock_design_to_repo(req2).unwrap();

        let claude_content = read_to_string(tmp.join("CLAUDE.md")).unwrap();
        assert!(claude_content.contains("# Existing Repo Guide"));
        assert!(claude_content.contains("Obsidian Arena v2"));
        assert_eq!(claude_content.matches(START_MARKER).count(), 1);
        assert_eq!(claude_content.matches(END_MARKER).count(), 1);

        let _ = remove_dir_all(&tmp);
    }

    #[test]
    fn persists_lists_loads_and_deletes_design_sessions_and_blocks_traversal() {
        let root = std::env::temp_dir().join(format!("oalo_design_sess_{}", uuid::Uuid::new_v4()));
        let _guard = crate::llama::with_test_oalo_home(root.clone());

        assert!(load_design_session("../escape").is_err());
        assert!(delete_design_session("a/b").is_err());

        let sess = DesignCanvasSession {
            id: "sess_ui_1".into(),
            title: "Telemetry Dashboard".into(),
            canvas_kind: "ui".into(),
            project_id: Some("proj_1".into()),
            prompt: "Clean industrial dark dashboard".into(),
            locked_artboard_id: Some("ab_1".into()),
            artboards: vec![DesignArtboardRecord {
                id: "ab_1".into(),
                parent_ids: vec![],
                lens: "Swiss Editorial".into(),
                title: "Swiss Telemetry".into(),
                rationale: "High-contrast tabular layout".into(),
                status: "ready".into(),
                model_label: "local-qwen".into(),
                html: "<main>Dashboard</main>".into(),
                scene_layers: None,
                tokens: json!({"accent": "#0c9490"}),
                pos_x: 100.0,
                pos_y: 80.0,
                branch_name: None,
                error: None,
                created_at: "2026-12-12T00:00:00Z".into(),
            }],
            pins: vec![],
            updated_at: String::new(),
        };

        let saved = save_design_session(sess).unwrap();
        assert!(!saved.updated_at.is_empty());

        let list = list_design_sessions();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "sess_ui_1");
        assert_eq!(list[0].artboard_count, 1);

        let loaded = load_design_session("sess_ui_1").unwrap();
        assert_eq!(loaded.title, "Telemetry Dashboard");
        assert_eq!(loaded.artboards[0].html, "<main>Dashboard</main>");

        delete_design_session("sess_ui_1").unwrap();
        assert!(list_design_sessions().is_empty());
        let _ = remove_dir_all(&root);
    }

    #[tokio::test]
    async fn streams_real_sse_2d_and_3d_design_generation_over_http() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req_buf = vec![0u8; 8192];
            let n = sock.read(&mut req_buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&req_buf[..n]).to_string();
            assert!(req_text.contains("POST /v1/chat/completions"));
            assert!(req_text.contains("\"stream\":true"));

            let sse = concat!(
                "HTTP/1.1 200 OK\r\n",
                "Content-Type: text/event-stream\r\n",
                "Connection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"title\\\":\\\"Obsidian\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\" Studio\\\",\\\"html\\\":\\\"<section>OK</section>\\\"}\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
            sock.shutdown().await.unwrap();
        });

        let req = DesignGenerateRequest {
            request_id: "des_1".into(),
            engine_kind: "local".into(),
            base_url: Some(format!("http://127.0.0.1:{}/v1", addr.port())),
            model: Some("local-design".into()),
            cli_provider: None,
            system_prompt: "Return JSON artboard".into(),
            user_prompt: "Create a dark studio UI".into(),
            temperature: Some(0.6),
        };

        let mut chunks = Vec::new();
        let full = stream_design_generate_local_openai(&req, |d| chunks.push(d.to_string()))
            .await
            .unwrap();
        server.await.unwrap();

        assert_eq!(chunks.len(), 2);
        let parsed: Value = serde_json::from_str(&full).unwrap();
        assert_eq!(parsed["title"], "Obsidian Studio");
        assert_eq!(parsed["html"], "<section>OK</section>");
    }
}
