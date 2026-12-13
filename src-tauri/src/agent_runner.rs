use crate::agent_context::build_context_preamble_for_path;
use crate::data_import::execute_base_data_tool;
use crate::providers::{
    augmented_path, discover_environment_sync, find_binary, read_cli_token_for_server,
};
use crate::worktrees::create_checkpoint;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub struct ProcessRegistry {
    pub thread_procs: Mutex<HashMap<String, Child>>,
    pub term_procs: Mutex<HashMap<String, Child>>,
    pub base_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl ProcessRegistry {
    pub fn cancel_thread(&self, thread_id: &str) {
        if let Ok(mut map) = self.thread_procs.lock() {
            if let Some(mut child) = map.remove(thread_id) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut map) = self.base_cancels.lock() {
            if let Some(flag) = map.remove(thread_id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }

    pub fn cancel_term(&self, term_id: &str) {
        if let Ok(mut map) = self.term_procs.lock() {
            if let Some(mut child) = map.remove(term_id) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    pub fn shutdown_all(&self) {
        if let Ok(mut map) = self.thread_procs.lock() {
            for (_, mut c) in map.drain() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
        if let Ok(mut map) = self.term_procs.lock() {
            for (_, mut c) in map.drain() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
        if let Ok(mut map) = self.base_cancels.lock() {
            for (_, flag) in map.drain() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct RunThreadTurnRequest {
    pub thread_id: String,
    pub cwd: String,
    pub provider: String,        // "oalo-base" | "claude" | "codex" | "opencode"
    pub model: Option<String>,
    pub base_server_url: Option<String>,
    pub permission_mode: String, // "supervised" | "auto"
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ThreadChunkEvent {
    pub thread_id: String,
    pub text: String,
    pub stream: String, // "stdout" | "stderr"
}

#[derive(Debug, Clone, Serialize)]
pub struct ThreadDoneEvent {
    pub thread_id: String,
    pub exit_code: i32,
    pub checkpoint_before: Option<String>,
    pub checkpoint_after: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TermOutputEvent {
    pub term_id: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TermDoneEvent {
    pub term_id: String,
    pub exit_code: i32,
}

/// Extract readable text from `claude --output-format stream-json` or pass raw lines through.
fn parse_agent_line(provider: &str, line: &str) -> Option<String> {
    if provider == "claude" {
        if let Ok(val) = serde_json::from_str::<Value>(line) {
            let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if kind == "assistant" {
                if let Some(parts) = val
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_array())
                {
                    let mut buf = String::new();
                    for p in parts {
                        let pt = p.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        if pt == "text" {
                            if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                                buf.push_str(t);
                            }
                        } else if pt == "tool_use" {
                            let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                            buf.push_str(&format!("\n[tool: {name}]\n"));
                        }
                    }
                    if !buf.is_empty() {
                        return Some(buf);
                    }
                }
                return None;
            }
            if kind == "result" {
                if let Some(res) = val.get("result").and_then(|v| v.as_str()) {
                    if !res.trim().is_empty() {
                        return Some(format!("\n{res}\n"));
                    }
                }
                return None;
            }
            return None;
        }
    }
    Some(format!("{line}\n"))
}

pub fn spawn_thread_turn(
    app: AppHandle,
    registry: Arc<ProcessRegistry>,
    req: RunThreadTurnRequest,
) -> Result<(), String> {
    if req.provider == "oalo-base" {
        return spawn_base_agent_turn(app, registry, req);
    }

    let bin_name = match req.provider.as_str() {
        "claude" => "claude",
        "codex" => "codex",
        "opencode" => "opencode",
        other => return Err(format!("Unsupported CLI provider: {other}")),
    };

    let bin = find_binary(bin_name).ok_or_else(|| {
        format!("`{bin_name}` CLI is not installed on PATH. Install it or switch providers.")
    })?;

    // Save a clean pre-turn git checkpoint so the user can always rewind to before this turn!
    let cp_before = create_checkpoint(&req.cwd, &req.thread_id, "Before agent turn").ok();

    let preamble = build_context_preamble_for_path(Some(&req.cwd));
    let enriched_prompt = format!("{preamble}\n\n---\nUser Request:\n{}", req.prompt);

    let mut args: Vec<String> = Vec::new();
    match req.provider.as_str() {
        "claude" => {
            args.push("-p".into());
            args.push(enriched_prompt.clone());
            args.push("--output-format".into());
            args.push("stream-json".into());
            args.push("--verbose".into());
            if req.permission_mode == "auto" {
                args.push("--dangerously-skip-permissions".into());
            }
            if let Some(m) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                args.push("--model".into());
                args.push(m.trim().to_string());
            }
        }
        "codex" => {
            args.push("exec".into());
            if req.permission_mode == "auto" {
                args.push("--full-auto".into());
            }
            if let Some(m) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                args.push("-m".into());
                args.push(m.trim().to_string());
            }
            args.push(enriched_prompt.clone());
        }
        "opencode" => {
            args.push("run".into());
            if let Some(m) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                args.push("-m".into());
                args.push(m.trim().to_string());
            }
            args.push(enriched_prompt.clone());
        }
        _ => {}
    }

    registry.cancel_thread(&req.thread_id);

    let mut child = Command::new(&bin)
        .args(&args)
        .current_dir(&req.cwd)
        .env("PATH", augmented_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed starting {bin_name}: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let tid = req.thread_id.clone();

    {
        let mut map = registry.thread_procs.lock().map_err(|_| "Registry poisoned")?;
        map.insert(tid.clone(), child);
    }

    let app_out = app.clone();
    let tid_out = tid.clone();
    let provider_out = req.provider.clone();
    let stdout_handle = std::thread::spawn(move || {
        if let Some(out) = stdout {
            let reader = BufReader::new(out);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(text) = parse_agent_line(&provider_out, &line) {
                    let _ = app_out.emit(
                        "thread:chunk",
                        ThreadChunkEvent {
                            thread_id: tid_out.clone(),
                            text,
                            stream: "stdout".into(),
                        },
                    );
                }
            }
        }
    });

    let app_err = app.clone();
    let tid_err = tid.clone();
    let stderr_handle = std::thread::spawn(move || {
        if let Some(err) = stderr {
            let reader = BufReader::new(err);
            for line in reader.lines().map_while(Result::ok) {
                if !line.trim().is_empty() {
                    let _ = app_err.emit(
                        "thread:chunk",
                        ThreadChunkEvent {
                            thread_id: tid_err.clone(),
                            text: format!("{line}\n"),
                            stream: "stderr".into(),
                        },
                    );
                }
            }
        }
    });

    let reg_wait = registry.clone();
    let cwd_after = req.cwd.clone();
    std::thread::spawn(move || {
        let _ = stdout_handle.join();
        let _ = stderr_handle.join();

        let exit_code = {
            let mut guard = reg_wait.thread_procs.lock().ok();
            guard
                .as_mut()
                .and_then(|m| m.remove(&tid))
                .and_then(|mut c| c.wait().ok())
                .and_then(|s| s.code())
                .unwrap_or(-1)
        };

        let cp_after = create_checkpoint(&cwd_after, &tid, "After agent turn").ok();
        let _ = app.emit(
            "thread:done",
            ThreadDoneEvent {
                thread_id: tid,
                exit_code,
                checkpoint_before: cp_before,
                checkpoint_after: cp_after,
            },
        );
    });

    Ok(())
}

pub fn run_shell_command(
    app: AppHandle,
    registry: Arc<ProcessRegistry>,
    term_id: String,
    cwd: String,
    command: String,
) -> Result<(), String> {
    if command.trim().is_empty() {
        return Err("Command is empty".to_string());
    }
    registry.cancel_term(&term_id);

    let (shell, flag) = if cfg!(windows) {
        ("cmd", "/C")
    } else {
        ("sh", "-c")
    };

    let mut child = Command::new(shell)
        .args([flag, &command])
        .current_dir(&cwd)
        .env("PATH", augmented_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed starting shell command: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    {
        let mut map = registry.term_procs.lock().map_err(|_| "Registry poisoned")?;
        map.insert(term_id.clone(), child);
    }

    let app_o = app.clone();
    let id_o = term_id.clone();
    let h_out = std::thread::spawn(move || {
        if let Some(out) = stdout {
            let r = BufReader::new(out);
            for line in r.lines().map_while(Result::ok) {
                let _ = app_o.emit(
                    "term:output",
                    TermOutputEvent {
                        term_id: id_o.clone(),
                        text: format!("{line}\n"),
                    },
                );
            }
        }
    });

    let app_e = app.clone();
    let id_e = term_id.clone();
    let h_err = std::thread::spawn(move || {
        if let Some(err) = stderr {
            let r = BufReader::new(err);
            for line in r.lines().map_while(Result::ok) {
                let _ = app_e.emit(
                    "term:output",
                    TermOutputEvent {
                        term_id: id_e.clone(),
                        text: format!("{line}\n"),
                    },
                );
            }
        }
    });

    let reg_w = registry.clone();
    std::thread::spawn(move || {
        let _ = h_out.join();
        let _ = h_err.join();
        let exit_code = {
            let mut guard = reg_w.term_procs.lock().ok();
            guard
                .as_mut()
                .and_then(|m| m.remove(&term_id))
                .and_then(|mut c| c.wait().ok())
                .and_then(|s| s.code())
                .unwrap_or(-1)
        };
        let _ = app.emit("term:done", TermDoneEvent { term_id, exit_code });
    });

    Ok(())
}

// ── Built-in Oalo Base Coding Agent (Zero Local CLI / Zero Local GPU Needed) ─

fn resolve_safe_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let trimmed = rel.trim().trim_start_matches("./");
    if trimmed.is_empty() || trimmed == "." {
        return Ok(root.to_path_buf());
    }
    let rel_path = Path::new(trimmed);
    if rel_path.is_absolute() {
        return Err("Absolute paths are not allowed; use a path relative to the repo root.".into());
    }
    let mut clean = root.to_path_buf();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("Path traversal outside the worktree is not allowed.".into());
            }
        }
    }
    Ok(clean)
}

fn list_repo_files(root: &Path, sub: &str, max_entries: usize) -> Result<String, String> {
    let start = resolve_safe_path(root, sub)?;
    let mut out = Vec::new();
    let mut stack = vec![start];
    let skip = [
        ".git",
        "node_modules",
        "target",
        "dist",
        "_build",
        "deps",
        ".next",
        ".venv",
    ];

    while let Some(dir) = stack.pop() {
        if out.len() >= max_entries {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        children.sort();
        for p in children {
            if out.len() >= max_entries {
                break;
            }
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if skip.contains(&name) {
                continue;
            }
            let rel = p
                .strip_prefix(root)
                .unwrap_or(&p)
                .to_string_lossy()
                .to_string();
            if p.is_dir() {
                out.push(format!("{rel}/"));
                stack.push(p);
            } else {
                out.push(rel);
            }
        }
    }

    if out.is_empty() {
        Ok("(no files found)".into())
    } else {
        Ok(out.join("\n"))
    }
}

fn execute_base_agent_tool(
    cwd: &Path,
    permission_mode: &str,
    name: &str,
    args: &Value,
) -> (String, String) {
    match name {
        "list_files" => {
            let sub = args.get("path").and_then(|v| v.as_str()).unwrap_or(".");
            let summary = format!("list_files {sub}");
            match list_repo_files(cwd, sub, 160) {
                Ok(out) => (summary, out),
                Err(e) => (summary, format!("Error: {e}")),
            }
        }
        "read_file" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let summary = format!("read_file {path}");
            match resolve_safe_path(cwd, path).and_then(|p| {
                std::fs::read_to_string(&p).map_err(|e| format!("Failed reading {path}: {e}"))
            }) {
                Ok(content) => {
                    let clipped: String = content.chars().take(24_000).collect();
                    let note = if content.chars().count() > 24_000 {
                        "\n... (truncated at 24,000 chars)"
                    } else {
                        ""
                    };
                    (summary, format!("{clipped}{note}"))
                }
                Err(e) => (summary, format!("Error: {e}")),
            }
        }
        "write_file" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
            let summary = format!("write_file {path}");
            let res = resolve_safe_path(cwd, path).and_then(|p| {
                if let Some(parent) = p.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                std::fs::write(&p, content).map_err(|e| format!("Failed writing {path}: {e}"))
            });
            match res {
                Ok(()) => (summary, format!("Wrote {} bytes to {path}", content.len())),
                Err(e) => (summary, format!("Error: {e}")),
            }
        }
        "edit_file" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let target = args.get("target").and_then(|v| v.as_str()).unwrap_or("");
            let replacement = args.get("replacement").and_then(|v| v.as_str()).unwrap_or("");
            let summary = format!("edit_file {path}");
            let res = resolve_safe_path(cwd, path).and_then(|p| {
                let cur = std::fs::read_to_string(&p)
                    .map_err(|e| format!("Failed reading {path}: {e}"))?;
                if target.is_empty() || !cur.contains(target) {
                    return Err(format!("Target text not found in {path}"));
                }
                let updated = cur.replacen(target, replacement, 1);
                std::fs::write(&p, updated).map_err(|e| format!("Failed writing {path}: {e}"))
            });
            match res {
                Ok(()) => (summary, format!("Updated {path}")),
                Err(e) => (summary, format!("Error: {e}")),
            }
        }
        "run_shell" => {
            let cmd = args.get("command").and_then(|v| v.as_str()).unwrap_or("").trim();
            let summary = format!("run_shell {cmd}");
            if cmd.is_empty() {
                return (summary, "Error: command is empty".into());
            }
            if permission_mode != "auto" {
                return (
                    summary,
                    "Skipped: thread is in Supervised mode. Switch permission mode to Auto to let Oalo Base Agent run shell commands.".into(),
                );
            }
            let (shell, flag) = if cfg!(windows) {
                ("cmd", "/C")
            } else {
                ("sh", "-c")
            };
            match Command::new(shell)
                .args([flag, cmd])
                .current_dir(cwd)
                .env("PATH", augmented_path())
                .output()
            {
                Ok(out) => {
                    let code = out.status.code().unwrap_or(-1);
                    let mut combined = String::new();
                    combined.push_str(&String::from_utf8_lossy(&out.stdout));
                    if !out.stderr.is_empty() {
                        if !combined.is_empty() {
                            combined.push('\n');
                        }
                        combined.push_str(&String::from_utf8_lossy(&out.stderr));
                    }
                    let clipped: String = combined.chars().take(12_000).collect();
                    (summary, format!("exit_code={code}\n{clipped}"))
                }
                Err(e) => (summary, format!("Error running command: {e}")),
            }
        }
        other => (
            other.to_string(),
            format!("Error: unknown tool '{other}'"),
        ),
    }
}

fn base_agent_tool_defs() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "list_files",
                "description": "List files and directories inside the current worktree (skips .git, node_modules, target, dist).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Optional subdirectory relative to repo root (default '.')." }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "read_file",
                "description": "Read a text file inside the current worktree.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Relative file path from repo root." }
                    },
                    "required": ["path"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "write_file",
                "description": "Create or overwrite a file inside the current worktree.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "content": { "type": "string" }
                    },
                    "required": ["path", "content"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "edit_file",
                "description": "Replace the first exact occurrence of `target` with `replacement` in a file inside the current worktree.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "target": { "type": "string" },
                        "replacement": { "type": "string" }
                    },
                    "required": ["path", "target", "replacement"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "run_shell",
                "description": "Execute a shell command (tests, build, lint, git status, oalo CLI) in the worktree root. Requires Auto permission mode.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string" }
                    },
                    "required": ["command"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_list_models",
                "description": "List existing Oalo Base Sync data models (tables) and their fields.",
                "parameters": { "type": "object", "properties": {} }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_create_model",
                "description": "Create a new Oalo Base Sync data model (table) in dev and prod.",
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
                        }
                    },
                    "required": ["name", "fields"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_write_rows",
                "description": "Upsert clean rows into an Oalo Base Sync model's `dev` staging schema (every row must include a string `id`).",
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
                "name": "oalo_knowledge_create_node",
                "description": "Insert a structured node into a Base bot's Permissioned Knowledge Graph.",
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
        }
    ])
}

fn spawn_base_agent_turn(
    app: AppHandle,
    registry: Arc<ProcessRegistry>,
    req: RunThreadTurnRequest,
) -> Result<(), String> {
    let server_url = req
        .base_server_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches('/').to_string())
        .or_else(|| {
            discover_environment_sync()
                .connected_bases
                .into_iter()
                .find(|b| b.has_cli_token)
                .map(|b| b.server_url)
        })
        .ok_or_else(|| {
            "No linked Oalo Base found. Run `oalo login <workspace>` to use Oalo Base models."
                .to_string()
        })?;

    let cli_token = read_cli_token_for_server(&server_url).ok_or_else(|| {
        format!("No CLI token saved for {server_url}. Run `oalo login` in your terminal.")
    })?;

    let model = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("google/gemini-4-argon")
        .to_string();

    registry.cancel_thread(&req.thread_id);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = registry
            .base_cancels
            .lock()
            .map_err(|_| "Registry poisoned")?;
        map.insert(req.thread_id.clone(), cancel_flag.clone());
    }

    let cp_before = create_checkpoint(&req.cwd, &req.thread_id, "Before agent turn").ok();
    let preamble = build_context_preamble_for_path(Some(&req.cwd));
    let tid = req.thread_id.clone();
    let cwd_str = req.cwd.clone();
    let perm_mode = req.permission_mode.clone();
    let user_prompt = req.prompt.clone();
    let reg = registry.clone();

    tauri::async_runtime::spawn(async move {
        let emit_chunk = |text: String, stream: &str| {
            let _ = app.emit(
                "thread:chunk",
                ThreadChunkEvent {
                    thread_id: tid.clone(),
                    text,
                    stream: stream.to_string(),
                },
            );
        };

        let client = match reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(240))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                emit_chunk(format!("HTTP client error: {e}\n"), "stderr");
                finish_base_agent(&app, &reg, &tid, &cwd_str, cp_before, 1);
                return;
            }
        };

        let endpoint = format!("{server_url}/api/cli/v1/llm/v1/chat/completions");
        let sys_prompt = format!(
            "{preamble}\n\nYou are Oalo Base Agent running directly inside the user's local Git worktree ({cwd_str}). \
Use the provided tools (`list_files`, `read_file`, `edit_file`, `write_file`, `run_shell`) to inspect files, make minimal clean edits, and verify your changes. \
Never invent file contents — read files before editing. Finish with a concise summary of what you changed."
        );

        let mut messages: Vec<Value> = vec![
            json!({ "role": "system", "content": sys_prompt }),
            json!({ "role": "user", "content": user_prompt }),
        ];
        let tools = base_agent_tool_defs();
        let cwd_path = PathBuf::from(&cwd_str);
        let mut exit_code = 0;

        emit_chunk(
            format!("[oalo-base · {model} · {}]\n", server_url.replace("https://", "")),
            "stdout",
        );

        for _step in 0..18 {
            if cancel_flag.load(Ordering::Relaxed) {
                emit_chunk("\n[cancelled]\n".into(), "stderr");
                exit_code = 130;
                break;
            }

            let payload = json!({
                "model": model,
                "messages": messages,
                "tools": tools,
                "stream": false
            });

            let resp = match client
                .post(&endpoint)
                .bearer_auth(&cli_token)
                .json(&payload)
                .send()
                .await
            {
                Ok(r) => r,
                Err(e) => {
                    emit_chunk(format!("\nBase LLM request failed: {e}\n"), "stderr");
                    exit_code = 1;
                    break;
                }
            };

            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                let snippet: String = body.chars().take(360).collect();
                emit_chunk(
                    format!("\nBase LLM error (HTTP {status}): {snippet}\n"),
                    "stderr",
                );
                exit_code = 1;
                break;
            }

            let val: Value = match resp.json().await {
                Ok(v) => v,
                Err(e) => {
                    emit_chunk(format!("\nInvalid JSON from Base LLM: {e}\n"), "stderr");
                    exit_code = 1;
                    break;
                }
            };

            let msg = val
                .pointer("/choices/0/message")
                .cloned()
                .unwrap_or_else(|| json!({}));

            if let Some(content) = msg.get("content").and_then(|v| v.as_str()) {
                if !content.trim().is_empty() {
                    emit_chunk(format!("{content}\n"), "stdout");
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
                if cancel_flag.load(Ordering::Relaxed) {
                    break;
                }
                let call_id = tc
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("call_0")
                    .to_string();
                let fn_name = tc
                    .pointer("/function/name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let raw_args = tc
                    .pointer("/function/arguments")
                    .and_then(|v| v.as_str())
                    .unwrap_or("{}");
                let parsed_args: Value =
                    serde_json::from_str(raw_args).unwrap_or_else(|_| json!({}));

                let (summary, output) = if fn_name.starts_with("oalo_") {
                    let srv = server_url.clone();
                    let name_c = fn_name.clone();
                    let args_c = parsed_args.clone();
                    match tokio::task::spawn_blocking(move || {
                        execute_base_data_tool(&srv, &name_c, &args_c)
                    })
                    .await
                    {
                        Ok((s, o, _, _, _)) => (s, o),
                        Err(e) => (fn_name.clone(), format!("Error: {e}")),
                    }
                } else {
                    execute_base_agent_tool(&cwd_path, &perm_mode, &fn_name, &parsed_args)
                };
                emit_chunk(format!("\n[tool: {summary}]\n"), "stdout");

                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "name": fn_name,
                    "content": output
                }));
            }
        }

        finish_base_agent(&app, &reg, &tid, &cwd_str, cp_before, exit_code);
    });

    Ok(())
}

fn finish_base_agent(
    app: &AppHandle,
    reg: &Arc<ProcessRegistry>,
    tid: &str,
    cwd: &str,
    cp_before: Option<String>,
    exit_code: i32,
) {
    if let Ok(mut map) = reg.base_cancels.lock() {
        map.remove(tid);
    }
    let cp_after = create_checkpoint(cwd, tid, "After agent turn").ok();
    let _ = app.emit(
        "thread:done",
        ThreadDoneEvent {
            thread_id: tid.to_string(),
            exit_code,
            checkpoint_before: cp_before,
            checkpoint_after: cp_after,
        },
    );
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executes_agent_file_and_shell_tools_with_path_sandboxing_and_permission_modes() {
        let dir = std::env::temp_dir().join(format!("oalo_agent_tools_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();

        // 1. write_file inside worktree succeeds; escaping worktree is rejected
        let (_, out_w) = execute_base_agent_tool(
            &dir,
            "supervised",
            "write_file",
            &json!({"path": "src/demo.txt", "content": "line1\nline2\n"}),
        );
        assert!(out_w.contains("Wrote 12 bytes"));
        let (_, out_esc) = execute_base_agent_tool(
            &dir,
            "auto",
            "write_file",
            &json!({"path": "../escape.txt", "content": "bad"}),
        );
        assert!(out_esc.contains("Error:"));

        // 2. edit_file + read_file + list_files
        let (_, out_e) = execute_base_agent_tool(
            &dir,
            "supervised",
            "edit_file",
            &json!({"path": "src/demo.txt", "target": "line2", "replacement": "line2-edited"}),
        );
        assert!(out_e.contains("Updated"));
        let (_, out_r) = execute_base_agent_tool(
            &dir,
            "supervised",
            "read_file",
            &json!({"path": "src/demo.txt"}),
        );
        assert_eq!(out_r, "line1\nline2-edited\n");
        let (_, out_ls) = execute_base_agent_tool(&dir, "supervised", "list_files", &json!({}));
        assert!(out_ls.contains("src/demo.txt"));

        // 3. run_shell is blocked in supervised mode and runs in auto mode
        let (_, out_sup) = execute_base_agent_tool(
            &dir,
            "supervised",
            "run_shell",
            &json!({"command": "echo hi"}),
        );
        assert!(out_sup.contains("Supervised mode"));
        let (_, out_auto) = execute_base_agent_tool(
            &dir,
            "auto",
            "run_shell",
            &json!({"command": "echo auto-ok"}),
        );
        assert!(out_auto.contains("exit_code=0") && out_auto.contains("auto-ok"));

        // 4. Claude stream-json parser extracts assistant text and tool_use markers cleanly
        let parsed = parse_agent_line(
            "claude",
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Working"},{"type":"tool_use","name":"Read"}]}}"#,
        )
        .unwrap();
        assert!(parsed.contains("Working") && parsed.contains("[tool: Read]"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
