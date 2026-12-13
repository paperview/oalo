use crate::llama::{desktop_dir, oalo_bin_dir};
use crate::providers::{augmented_path, cli_token_for_llm_base_url, find_binary};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{read_to_string, write};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub struct HarmonyRegistry {
    pub active: Mutex<HashMap<String, Child>>,
}

impl HarmonyRegistry {
    pub fn stop_repo(&self, repo_path: &str) {
        if let Ok(mut map) = self.active.lock() {
            if let Some(mut c) = map.remove(repo_path) {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }

    pub fn is_running(&self, repo_path: &str) -> bool {
        if let Ok(mut map) = self.active.lock() {
            if let Some(child) = map.get_mut(repo_path) {
                match child.try_wait() {
                    Ok(None) => return true,
                    _ => {
                        map.remove(repo_path);
                    }
                }
            }
        }
        false
    }

    pub fn shutdown_all(&self) {
        if let Ok(mut map) = self.active.lock() {
            for (_, mut c) in map.drain() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SquadMemberSpec {
    /// "cli" | "local" | "none"
    pub kind: String,
    /// For cli: "claude" | "codex" | "opencode". For local: server display name.
    pub provider: String,
    /// OpenAI-compatible base URL when kind == "local" (e.g. "http://127.0.0.1:11434/v1").
    pub base_url: Option<String>,
    /// Model identifier (required for local, optional override for cli).
    pub model: Option<String>,
    /// Optional skill slugs attached specifically to this role inside the squad.
    #[serde(default)]
    pub skills: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarmonySkillInfo {
    pub slug: String,
    pub name: String,
    pub description: String,
    /// "repo" | "global"
    pub scope: String,
    pub path: String,
}

fn default_pipeline_mode() -> String {
    "harness_pipeline".into()
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarmonySquadConfig {
    pub architect: SquadMemberSpec,
    pub executor: SquadMemberSpec,
    pub reviewer: SquadMemberSpec,
    /// "harness_pipeline" (Research -> Build -> Verify/Review) | "standard" | "pr_review" (Read-Only CI)
    #[serde(default = "default_pipeline_mode")]
    pub pipeline_mode: String,
    /// Mechanically block writer tasks from modifying files outside their declared `writes` globs.
    #[serde(default = "default_true")]
    pub enforce_owned_paths: bool,
    /// Require `verify_cmd` (if set) to exit 0 with recorded evidence before a writer task can finish.
    #[serde(default = "default_true")]
    pub require_verify: bool,
    /// Optional repo-level verification command (e.g. "npm run check" or "cargo test").
    #[serde(default)]
    pub verify_cmd: Option<String>,
}

impl Default for HarmonySquadConfig {
    fn default() -> Self {
        Self {
            architect: SquadMemberSpec {
                kind: "cli".into(),
                provider: "claude".into(),
                base_url: None,
                model: None,
                skills: Vec::new(),
            },
            executor: SquadMemberSpec {
                kind: "cli".into(),
                provider: "claude".into(),
                base_url: None,
                model: None,
                skills: Vec::new(),
            },
            reviewer: SquadMemberSpec {
                kind: "none".into(),
                provider: "none".into(),
                base_url: None,
                model: None,
                skills: Vec::new(),
            },
            pipeline_mode: default_pipeline_mode(),
            enforce_owned_paths: true,
            require_verify: true,
            verify_cmd: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarmonyTaskRow {
    pub id: i64,
    pub slug: String,
    pub title: String,
    pub state: String,
    pub model: Option<String>,
    pub waits_on: Vec<i64>,
    #[serde(default)]
    pub writes: Vec<String>,
    #[serde(default)]
    pub read_only: bool,
    pub merge_state: Option<String>,
    pub merge_commit: Option<String>,
    pub reopen_count: i64,
    pub feedback: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HarnessDistillResult {
    pub rules_added: Vec<String>,
    pub total_rules: usize,
    pub rules_path: String,
    pub claude_md_updated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarmonyEventRow {
    pub id: i64,
    pub at: i64,
    pub kind: String,
    pub task_id: Option<i64>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarmonyBoardState {
    pub initialized: bool,
    pub running: bool,
    pub plan_state: String,
    pub design: Option<String>,
    pub tasks: Vec<HarmonyTaskRow>,
    pub events: Vec<HarmonyEventRow>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HarmonyLogEvent {
    pub repo_path: String,
    pub line: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HarmonyExitEvent {
    pub repo_path: String,
    pub exit_code: i32,
}

fn squad_config_path() -> PathBuf {
    desktop_dir().join("harmony-squad.json")
}

pub fn load_squad_config() -> HarmonySquadConfig {
    let Ok(raw) = read_to_string(squad_config_path()) else {
        return HarmonySquadConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_squad_config(cfg: HarmonySquadConfig) -> Result<HarmonySquadConfig, String> {
    let body = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    write(squad_config_path(), body).map_err(|e| format!("Failed saving squad config: {e}"))?;
    Ok(cfg)
}

fn task_models_path(repo_path: &str) -> PathBuf {
    PathBuf::from(repo_path)
        .join(".oalo")
        .join("harmony-task-models.json")
}

/// Set or clear an individual task's assigned model/route.
/// Stored in `<repo>/.oalo/harmony-task-models.json` (keyed by task ID) while keeping
/// `tasks.model = NULL` in `.oalo/coord.db` so `oalo-coord` always delegates execution to our
/// squad worker script instead of mis-parsing colons in `local|http://...` or `cli:...`.
pub fn set_task_model(repo_path: &str, task_id: i64, model_spec: Option<String>) -> Result<(), String> {
    let db = PathBuf::from(repo_path).join(".oalo").join("coord.db");
    if !db.exists() {
        return Err("No Harmony board initialized in this repository".to_string());
    }
    let path = task_models_path(repo_path);
    let mut map: HashMap<String, String> = read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let trimmed = model_spec.unwrap_or_default().trim().to_string();
    if trimmed.is_empty() {
        map.remove(&task_id.to_string());
    } else {
        map.insert(task_id.to_string(), trimmed);
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?;
    write(&path, body).map_err(|e| format!("Failed saving task model override: {e}"))?;

    // Clear `tasks.model` in SQLite so `oalo-coord up` never tries to parse `http://` as a harness spec.
    let py = r#"
import sqlite3, sys, time
conn = sqlite3.connect(sys.argv[1], timeout=5.0)
cur = conn.cursor()
tid = int(sys.argv[2])
cols = {r[1] for r in cur.execute("PRAGMA table_info(tasks)").fetchall()}
if "model" in cols:
    cur.execute("UPDATE tasks SET model = NULL, updated_at = ? WHERE id = ?", (int(time.time() * 1000), tid))
    conn.commit()
conn.close()
"#;
    let py_bin = find_binary("python3").unwrap_or_else(|| "python3".to_string());
    let out = Command::new(py_bin)
        .args(["-c", py, &db.to_string_lossy(), &task_id.to_string()])
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("Failed updating task model: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

/// Read the local `.oalo/coord.db` SQLite board safely using Python's stdlib sqlite3.
/// Supports both the native `oalo-coord` v3 schema (`plan`, `write_sets`, `task_deps`)
/// and legacy/custom schemas (`meta`, `tasks.writes`, `tasks.waits_on`).
pub fn read_harmony_board(repo_path: &str, running: bool) -> HarmonyBoardState {
    let db = PathBuf::from(repo_path).join(".oalo").join("coord.db");
    if !db.exists() {
        return HarmonyBoardState {
            initialized: false,
            running,
            plan_state: "none".into(),
            design: None,
            tasks: Vec::new(),
            events: Vec::new(),
        };
    }

    let py = r#"
import json, pathlib, sqlite3, sys
db_path = sys.argv[1]
models_path = pathlib.Path(sys.argv[2])
task_model_overrides = {}
if models_path.is_file():
    try:
        raw = json.loads(models_path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            task_model_overrides = {str(k): str(v).strip() for k, v in raw.items() if str(v).strip()}
    except Exception:
        pass

conn = sqlite3.connect(db_path, timeout=3.0)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

def cols(table):
    try:
        return {r[1] for r in cur.execute(f"PRAGMA table_info({table})").fetchall()}
    except Exception:
        return set()

task_cols = cols("tasks")
meta = {}
try:
    for r in cur.execute("SELECT key, value FROM meta").fetchall():
        meta[r["key"]] = r["value"]
except Exception:
    pass

plan_design = meta.get("design")
plan_approved_at = None
plan_cols = cols("plan")
if plan_cols:
    try:
        pr = cur.execute("SELECT * FROM plan WHERE id = 1").fetchone()
        if pr:
            if "design" in plan_cols and pr["design"]:
                plan_design = pr["design"]
            if "approved_at" in plan_cols and pr["approved_at"]:
                plan_approved_at = pr["approved_at"]
    except Exception:
        pass

write_sets_map = {}
if cols("write_sets"):
    try:
        for r in cur.execute("SELECT task_id, glob FROM write_sets WHERE released_at IS NULL ORDER BY task_id, glob").fetchall():
            write_sets_map.setdefault(int(r["task_id"]), []).append(str(r["glob"]))
    except Exception:
        pass

deps_map = {}
if cols("task_deps"):
    try:
        for r in cur.execute("SELECT task_id, needs_task_id FROM task_deps ORDER BY task_id, needs_task_id").fetchall():
            deps_map.setdefault(int(r["task_id"]), []).append(int(r["needs_task_id"]))
    except Exception:
        pass

tasks = []
if task_cols:
    for r in cur.execute("SELECT * FROM tasks ORDER BY id ASC").fetchall():
        tid = int(r["id"])
        waits = list(deps_map.get(tid, []))
        if not waits:
            for col in ("waits_on", "depends_on"):
                if col in task_cols and r[col]:
                    try:
                        parsed = json.loads(r[col])
                        if isinstance(parsed, list):
                            waits = [int(x) for x in parsed if str(x).isdigit()]
                    except Exception:
                        pass
        fb = None
        for col in ("feedback", "blocked_reason", "merge_detail"):
            if col in task_cols and r[col]:
                fb = str(r[col])[:400]
                break
        writes = list(write_sets_map.get(tid, []))
        if not writes and "writes" in task_cols and r["writes"]:
            try:
                pw = json.loads(r["writes"])
                if isinstance(pw, list):
                    writes = [str(x) for x in pw if str(x).strip()]
            except Exception:
                pass
        spec_txt = str(r["spec"]) if "spec" in task_cols and r["spec"] else ""
        is_ro = ("[read_only]" in spec_txt.lower()) or ("writes" in task_cols and r["writes"] is not None and len(writes) == 0)
        db_model = str(r["model"]).strip() if "model" in task_cols and r["model"] else None
        effective_model = task_model_overrides.get(str(tid)) or db_model
        tasks.append({
            "id": tid,
            "slug": str(r["slug"]) if "slug" in task_cols and r["slug"] else f"task-{tid}",
            "title": str(r["title"]) if "title" in task_cols and r["title"] else f"Task #{tid}",
            "state": str(r["state"]) if "state" in task_cols and r["state"] else "draft",
            "model": effective_model,
            "waits_on": waits,
            "writes": writes,
            "read_only": is_ro,
            "merge_state": str(r["merge_state"]) if "merge_state" in task_cols and r["merge_state"] else None,
            "merge_commit": str(r["merge_commit"]) if "merge_commit" in task_cols and r["merge_commit"] else None,
            "reopen_count": int(r["reopen_count"] or 0) if "reopen_count" in task_cols else 0,
            "feedback": fb,
        })

events = []
try:
    for r in cur.execute("SELECT id, at, kind, task_id, payload FROM events ORDER BY id DESC LIMIT 60").fetchall():
        detail = ""
        if r["payload"]:
            try:
                p = json.loads(r["payload"])
                if isinstance(p, dict):
                    detail = str(p.get("feedback") or p.get("reason") or p.get("summary") or p.get("error") or "")[:240]
                else:
                    detail = str(p)[:240]
            except Exception:
                detail = str(r["payload"])[:240]
        events.append({
            "id": int(r["id"]),
            "at": int(r["at"] or 0),
            "kind": str(r["kind"] or ""),
            "task_id": int(r["task_id"]) if r["task_id"] is not None else None,
            "detail": detail,
        })
except Exception:
    pass

has_draft = any(t["state"] == "draft" for t in tasks)
if has_draft:
    plan_state = "draft"
elif plan_approved_at or meta.get("plan_state") == "approved":
    plan_state = "approved"
elif tasks:
    plan_state = "approved"
else:
    plan_state = meta.get("plan_state") or "empty"
conn.close()
print(json.dumps({
    "initialized": True,
    "running": False,
    "plan_state": plan_state,
    "design": plan_design,
    "tasks": tasks,
    "events": events,
}))
"#;

    let py_bin = find_binary("python3").unwrap_or_else(|| "python3".to_string());
    let models_file = task_models_path(repo_path);
    if let Ok(out) = Command::new(py_bin)
        .args(["-c", py, &db.to_string_lossy(), &models_file.to_string_lossy()])
        .env("PATH", augmented_path())
        .output()
    {
        if out.status.success() {
            if let Ok(mut parsed) = serde_json::from_slice::<HarmonyBoardState>(&out.stdout) {
                parsed.running = running;
                return parsed;
            }
        }
    }

    HarmonyBoardState {
        initialized: true,
        running,
        plan_state: "unknown".into(),
        design: None,
        tasks: Vec::new(),
        events: Vec::new(),
    }
}

fn parse_coord_semver(filename: &str) -> Option<Vec<u64>> {
    let ver = filename.strip_prefix("oalo-coord-")?;
    if ver.is_empty() || ver.ends_with(".part") {
        return None;
    }
    let parts: Option<Vec<u64>> = ver.split('.').map(|p| p.parse::<u64>().ok()).collect();
    parts.filter(|v| !v.is_empty())
}

fn find_latest_versioned_coord_in(dir: &std::path::Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(Vec<u64>, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some(ver) = parse_coord_semver(name) {
            if best.as_ref().map(|(bv, _)| ver > *bv).unwrap_or(true) {
                best = Some((ver, path));
            }
        }
    }
    best.map(|(_, p)| p)
}

pub(crate) fn resolve_coord_bin(repo_path: Option<&str>) -> Result<String, String> {
    if let Ok(explicit) = std::env::var("OALO_COORD_BIN") {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Ok(p.to_string_lossy().to_string());
        }
    }
    if let Some(rp) = repo_path {
        let local_dir = PathBuf::from(rp).join(".oalo").join("bin");
        if let Some(p) = find_latest_versioned_coord_in(&local_dir) {
            return Ok(p.to_string_lossy().to_string());
        }
    }
    if let Some(b) = find_binary("oalo-coord") {
        return Ok(b);
    }
    let bin_dir = oalo_bin_dir();
    if let Some(p) = find_latest_versioned_coord_in(&bin_dir) {
        return Ok(p.to_string_lossy().to_string());
    }
    if let Some(home) = dirs::home_dir() {
        let global_bin = home.join(".oalo").join("bin");
        if global_bin != bin_dir {
            if let Some(p) = find_latest_versioned_coord_in(&global_bin) {
                return Ok(p.to_string_lossy().to_string());
            }
        }
    }
    Err("`oalo-coord` binary not found. Install via `oalo coord install` (or `npm i -g @oalo-ai/cli && oalo coord install`).".to_string())
}

pub fn init_harmony(repo_path: &str) -> Result<String, String> {
    let bin = resolve_coord_bin(Some(repo_path))?;
    let out = Command::new(&bin)
        .arg("init")
        .current_dir(repo_path)
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("oalo-coord init failed: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

pub fn approve_harmony_plan(repo_path: &str) -> Result<String, String> {
    let db = PathBuf::from(repo_path).join(".oalo").join("coord.db");
    if !db.exists() {
        return Err("No Harmony board initialized in this repository".to_string());
    }
    let py = r#"
import json, sqlite3, sys, time
conn = sqlite3.connect(sys.argv[1], timeout=5.0)
cur = conn.cursor()
now_ms = int(time.time() * 1000)
draft_ids = [r[0] for r in cur.execute("SELECT id FROM tasks WHERE state = 'draft'").fetchall()]
cur.execute("UPDATE tasks SET state = 'ready', updated_at = ? WHERE state = 'draft'", (now_ms,))
approved_count = cur.rowcount
plan_cols = {r[1] for r in cur.execute("PRAGMA table_info(plan)").fetchall()}
if plan_cols:
    if "submitted" in plan_cols:
        cur.execute("UPDATE plan SET approved_at = ?, submitted = NULL WHERE id = 1", (now_ms,))
    elif "approved_at" in plan_cols:
        cur.execute("UPDATE plan SET approved_at = ? WHERE id = 1", (now_ms,))
try:
    cur.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_state', 'approved')")
except Exception:
    pass
try:
    cur.execute(
        "INSERT INTO events (at, kind, task_id, priority, for_manager, payload) VALUES (?, 'plan_approved', NULL, 4, 0, ?)",
        (now_ms, json.dumps({"tasks": draft_ids})),
    )
except Exception:
    pass
conn.commit()
print(f"Approved {approved_count} draft task(s)")
conn.close()
"#;
    let py_bin = find_binary("python3").unwrap_or_else(|| "python3".to_string());
    let out = Command::new(py_bin)
        .args(["-c", py, &db.to_string_lossy()])
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("Approve failed: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

pub fn reset_harmony_tasks(repo_path: &str, task_id: Option<i64>) -> Result<String, String> {
    let db = PathBuf::from(repo_path).join(".oalo").join("coord.db");
    if !db.exists() {
        return Err("No Harmony board initialized in this repository".to_string());
    }
    let py = r#"
import sqlite3, sys, time
conn = sqlite3.connect(sys.argv[1], timeout=5.0)
cur = conn.cursor()
tid = int(sys.argv[2]) if sys.argv[2] else None
now_ms = int(time.time() * 1000)
if tid is not None:
    cur.execute("UPDATE tasks SET state='ready', claim_token=NULL, claimed_at=NULL, heartbeat_at=NULL, merge_state=NULL, blocked_reason=NULL, reopen_count=0, updated_at=? WHERE id=? AND state IN ('failed','needs_human','blocked','claimed')", (now_ms, tid))
else:
    cur.execute("UPDATE tasks SET state='ready', claim_token=NULL, claimed_at=NULL, heartbeat_at=NULL, merge_state=NULL, blocked_reason=NULL, reopen_count=0, updated_at=? WHERE state IN ('failed','needs_human','blocked','claimed')", (now_ms,))
conn.commit()
print(f"Reset {cur.rowcount} task(s) to ready")
conn.close()
"#;
    let py_bin = find_binary("python3").unwrap_or_else(|| "python3".to_string());
    let tid_str = task_id.map(|n| n.to_string()).unwrap_or_default();
    let out = Command::new(py_bin)
        .args(["-c", py, &db.to_string_lossy(), &tid_str])
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("Reset failed: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

/// Write a self-contained squad dispatcher script that `oalo-coord up --harness cmd:<script>`
/// invokes for each task and pre-merge review turn.
///
/// Routes each turn cleanly to:
/// 1. Per-task `tasks.model` override in `.oalo/coord.db` (e.g. `local|http://127.0.0.1:11434/v1|qwen3:14b` or `cli:claude`), OR
/// 2. Squad `reviewer` when `OALO_READONLY == "1"`, OR
/// 3. Squad `executor` default.
///
/// For `local|...` routes, runs a zero-dependency OpenAI tool-calling coding loop scoped strictly
/// to the task's `OALO_CWD` worktree and auto-commits changes cleanly on completion.
fn write_squad_worker_script() -> Result<PathBuf, String> {
    let script_path = desktop_dir().join("harmony-squad-worker.sh");
    let script = r##"#!/usr/bin/env sh
set -eu
exec python3 - <<'PY'
import fnmatch, json, os, pathlib, re, shutil, sqlite3, subprocess, sys, urllib.request, urllib.error

cwd = os.environ.get("OALO_CWD") or os.getcwd()
coord_root = os.environ.get("OALO_COORD_ROOT") or cwd
task_id_raw = os.environ.get("OALO_COORD_TASK_ID", "").strip()
readonly = os.environ.get("OALO_READONLY", "0") == "1"
squad_path = os.environ.get("OALO_SQUAD_CONFIG_PATH", "")

prompt_file = os.environ.get("OALO_PROMPT_FILE", "")
if prompt_file and os.path.exists(prompt_file):
    prompt = pathlib.Path(prompt_file).read_text(encoding="utf-8")
else:
    prompt = os.environ.get("OALO_PROMPT", "")

def load_squad():
    if squad_path and os.path.exists(squad_path):
        try:
            return json.loads(pathlib.Path(squad_path).read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}

def lookup_task_meta():
    if not task_id_raw.isdigit():
        return {}
    tid = int(task_id_raw)
    model_override = None
    models_file = pathlib.Path(coord_root) / ".oalo" / "harmony-task-models.json"
    if models_file.is_file():
        try:
            raw = json.loads(models_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                v = str(raw.get(str(tid)) or "").strip()
                if v:
                    model_override = v
        except Exception:
            pass
    db = pathlib.Path(coord_root) / ".oalo" / "coord.db"
    if not db.exists():
        return {"model": model_override} if model_override else {}
    try:
        conn = sqlite3.connect(str(db), timeout=3.0)
        conn.row_factory = sqlite3.Row
        cols = {r[1] for r in conn.execute("PRAGMA table_info(tasks)").fetchall()}
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
        ws_cols = {r[1] for r in conn.execute("PRAGMA table_info(write_sets)").fetchall()}
        ws_rows = []
        if ws_cols:
            ws_rows = [
                str(r["glob"]).strip()
                for r in conn.execute(
                    "SELECT glob FROM write_sets WHERE task_id = ? AND released_at IS NULL",
                    (tid,),
                ).fetchall()
                if str(r["glob"]).strip()
            ]
        conn.close()
        if not row:
            return {"model": model_override} if model_override else {}
        writes = None
        if ws_rows:
            writes = ws_rows
        elif "writes" in cols and row["writes"] is not None:
            try:
                pw = json.loads(row["writes"])
                if isinstance(pw, list):
                    writes = [str(x).strip() for x in pw if str(x).strip()]
            except Exception:
                writes = None
        spec_val = str(row["spec"]) if "spec" in cols and row["spec"] else ""
        if writes is None and "[read_only]" in spec_val.lower():
            writes = []
        db_model = str(row["model"]).strip() if "model" in cols and row["model"] else None
        return {
            "slug": str(row["slug"]) if "slug" in cols and row["slug"] else f"task-{task_id_raw}",
            "model": model_override or db_model,
            "spec": spec_val,
            "writes": writes,
        }
    except Exception:
        return {"model": model_override} if model_override else {}

SQUAD = load_squad()
TASK_META = lookup_task_meta()
TASK_WRITES = TASK_META.get("writes")
TASK_READONLY = readonly or (TASK_WRITES is not None and len(TASK_WRITES) == 0) or ("[read_only]" in (TASK_META.get("spec") or "").lower())
ENFORCE_OWNED_PATHS = bool(SQUAD.get("enforce_owned_paths", True))
REQUIRE_VERIFY = bool(SQUAD.get("require_verify", True))

def extract_verify_cmd():
    spec = TASK_META.get("spec") or ""
    m = re.search(r"\[verify:\s*([^\]]+)\]", spec, re.IGNORECASE)
    if m and m.group(1).strip():
        return m.group(1).strip()
    sc = (SQUAD.get("verify_cmd") or "").strip()
    return sc or None

VERIFY_CMD = extract_verify_cmd()

def path_matches_owned(rel_path):
    if not ENFORCE_OWNED_PATHS or TASK_WRITES is None:
        return True
    if not TASK_WRITES:
        return False
    norm = rel_path.lstrip("./").replace("\\", "/")
    for pat in TASK_WRITES:
        p = pat.lstrip("./").replace("\\", "/")
        if p in ("*", "**", "**/*"):
            return True
        if p.endswith("/**"):
            prefix = p[:-3].rstrip("/")
            if norm == prefix or norm.startswith(prefix + "/"):
                return True
        if fnmatch.fnmatch(norm, p) or fnmatch.fnmatch(norm, p.replace("**/", "*")):
            return True
    return False

def load_role_skills(route):
    slugs = route.get("skills") if isinstance(route, dict) else None
    if not isinstance(slugs, list) or not slugs:
        return ""
    home = pathlib.Path.home()
    search_roots = [
        pathlib.Path(coord_root) / ".oalo" / "skills",
        pathlib.Path(coord_root) / ".claude" / "skills",
        home / ".oalo" / "skills",
        home / ".claude" / "skills",
    ]
    blocks = []
    seen = set()
    for raw in slugs:
        slug = str(raw).strip()
        if not slug or slug in seen or "/" in slug or "\\" in slug or ".." in slug:
            continue
        seen.add(slug)
        found = None
        for root in search_roots:
            cand = root / slug / "SKILL.md"
            if cand.is_file():
                found = cand
                break
        if found:
            txt = found.read_text(encoding="utf-8", errors="replace").strip()
            if txt:
                blocks.append(f"ASSIGNED ROLE SKILL ({slug}):\n" + txt[:5000])
    return "\n\n".join(blocks)

def load_harness_context(route=None):
    parts = []
    skills_txt = load_role_skills(route)
    if skills_txt:
        parts.append(skills_txt)
    rules_p = pathlib.Path(coord_root) / ".oalo" / "harness" / "rules.md"
    if rules_p.exists():
        txt = rules_p.read_text(encoding="utf-8", errors="replace").strip()
        if txt:
            parts.append("HARNESS GUARDRAILS (learned from prior runs — strictly obey):\n" + txt[:6000])
    notes_dir = pathlib.Path(coord_root) / ".oalo" / "harness" / "notes"
    if notes_dir.is_dir():
        for nf in sorted(notes_dir.glob("*.md"))[-6:]:
            txt = nf.read_text(encoding="utf-8", errors="replace").strip()
            if txt:
                parts.append(f"RESEARCH NOTE ({nf.stem}):\n" + txt[:4000])
    return "\n\n".join(parts)

def base_cli_token_for_url(base_url):
    trimmed = (base_url or "").strip().rstrip("/")
    suffix = "/api/cli/v1/llm/v1"
    if not trimmed.endswith(suffix):
        return None
    server = trimmed[:-len(suffix)]
    oalo_home = os.environ.get("OALO_HOME") or str(pathlib.Path.home() / ".oalo")
    creds_path = pathlib.Path(oalo_home) / "credentials.json"
    if not creds_path.exists():
        return None
    try:
        creds = json.loads(creds_path.read_text(encoding="utf-8"))
        exact = creds.get(f"{server}#-", {})
        tok = ((exact.get("cli") or {}).get("token") or "").strip()
        if tok:
            return tok
        for k, entry in creds.items():
            if k.split("#", 1)[0].rstrip("/") == server:
                tok = ((entry.get("cli") or {}).get("token") or "").strip()
                if tok:
                    return tok
    except Exception:
        return None
    return None

def parse_route():
    role_cfg = SQUAD.get("reviewer") if readonly else SQUAD.get("executor")
    role_skills = role_cfg.get("skills") if isinstance(role_cfg, dict) and isinstance(role_cfg.get("skills"), list) else []
    override = (os.environ.get("OALO_MODEL") or "").strip() or TASK_META.get("model")
    if override and not readonly:
        if override.startswith("local|"):
            parts = override.split("|", 2)
            if len(parts) == 3:
                return {"kind": "local", "base_url": parts[1], "model": parts[2], "skills": role_skills}
        if override.startswith("cli:"):
            parts = override.split(":", 2)
            return {"kind": "cli", "provider": parts[1], "model": parts[2] if len(parts) > 2 else None, "skills": role_skills}
    if isinstance(role_cfg, dict) and role_cfg.get("kind") in ("cli", "local"):
        return role_cfg
    fallback = SQUAD.get("executor")
    if isinstance(fallback, dict) and fallback.get("kind") in ("cli", "local"):
        return fallback
    return {"kind": "cli", "provider": "claude", "model": None, "skills": role_skills}

def run_cli_route(route):
    prov = route.get("provider") or "claude"
    model = (route.get("model") or "").strip()
    bin_path = shutil.which(prov)
    if not bin_path:
        sys.stderr.write(f"squad-worker: `{prov}` CLI not found on PATH\n")
        sys.exit(1)
    hctx = load_harness_context(route)
    full_prompt = (hctx + "\n\n---\n" + prompt) if hctx else prompt
    if prov == "claude":
        cmd = [bin_path, "-p", full_prompt, "--dangerously-skip-permissions"]
        if model:
            cmd += ["--model", model]
    elif prov == "codex":
        cmd = [bin_path, "exec", "--full-auto"]
        if model:
            cmd += ["-m", model]
        cmd.append(full_prompt)
    elif prov == "opencode":
        cmd = [bin_path, "run"]
        if model:
            cmd += ["-m", model]
        cmd.append(full_prompt)
    else:
        sys.stderr.write(f"squad-worker: unknown CLI provider `{prov}`\n")
        sys.exit(1)
    r = subprocess.run(cmd, cwd=cwd)
    sys.exit(r.returncode)

def safe_path(rel):
    root = pathlib.Path(cwd).resolve()
    target = (root / rel).resolve()
    if target != root and root not in target.parents:
        raise ValueError(f"path escapes worktree: {rel}")
    return target

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "list_files",
            "description": "List files in a directory inside the worktree.",
            "parameters": {"type": "object", "properties": {"dir": {"type": "string", "default": "."}}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read UTF-8 text contents of a file inside the worktree.",
            "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Create or overwrite a file inside the worktree (enforces owned_paths; disabled in read-only seats).",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}, "content": {"type": "string"}},
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_cmd",
            "description": "Run a shell command inside the worktree (tests, builds, grep).",
            "parameters": {"type": "object", "properties": {"command": {"type": "string"}}, "required": ["command"]},
        },
    },
]

def exec_tool(name, args):
    try:
        if name == "list_files":
            d = safe_path(args.get("dir") or ".")
            items = []
            for p in sorted(d.rglob("*")):
                rel = str(p.relative_to(pathlib.Path(cwd).resolve()))
                if rel.startswith(".git") or rel.startswith("node_modules") or rel.startswith(".oalo"):
                    continue
                if p.is_file():
                    items.append(rel)
                if len(items) >= 200:
                    break
            return "\n".join(items) or "(empty)"
        if name == "read_file":
            p = safe_path(args["path"])
            return p.read_text(encoding="utf-8", errors="replace")[:40000]
        if name == "write_file":
            if TASK_READONLY:
                return "error: write_file is mechanically disabled in read-only seats. Return your findings in your final report."
            rel = str(args["path"]).lstrip("./")
            if not path_matches_owned(rel):
                return f"error: `{rel}` is outside this task's owned_paths ({TASK_WRITES}). Do not edit files owned by another writer."
            p = safe_path(rel)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(args["content"], encoding="utf-8")
            return f"wrote {rel} ({len(args['content'])} bytes)"
        if name == "run_cmd":
            r = subprocess.run(args["command"], shell=True, cwd=cwd, capture_output=True, text=True, timeout=180)
            out = (r.stdout or "") + (("\n" + r.stderr) if r.stderr else "")
            return f"exit={r.returncode}\n{out[:16000]}"
        return f"unknown tool: {name}"
    except Exception as e:
        return f"tool error: {e}"

def call_openai(base_url, model, messages, use_tools=True):
    url = base_url.rstrip("/") + "/chat/completions"
    body = {"model": model, "messages": messages, "temperature": 0.2}
    if use_tools:
        body["tools"] = TOOLS
        body["tool_choice"] = "auto"
    headers = {"Content-Type": "application/json"}
    tok = base_cli_token_for_url(base_url)
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=600) as resp:
        return json.loads(resp.read().decode("utf-8"))

def run_verify_gate():
    if TASK_READONLY or not REQUIRE_VERIFY or not VERIFY_CMD:
        return True, ""
    sys.stderr.write(f"[oalo-harness] running verification gate: {VERIFY_CMD}\n")
    r = subprocess.run(VERIFY_CMD, shell=True, cwd=cwd, capture_output=True, text=True, timeout=240)
    out = ((r.stdout or "") + (("\n" + r.stderr) if r.stderr else "")).strip()
    ev_dir = pathlib.Path(coord_root) / ".oalo" / "harness" / "evidence"
    ev_dir.mkdir(parents=True, exist_ok=True)
    ev_file = ev_dir / f"task-{task_id_raw or 'local'}.log"
    ev_file.write_text(f"$ {VERIFY_CMD}\nexit={r.returncode}\n\n{out[:20000]}\n", encoding="utf-8")
    return r.returncode == 0, out[:6000]

def check_owned_paths_diff():
    if TASK_READONLY or not ENFORCE_OWNED_PATHS or not TASK_WRITES:
        return []
    st = subprocess.run(["git", "status", "--porcelain"], cwd=cwd, capture_output=True, text=True)
    bad = []
    for line in st.stdout.splitlines():
        if len(line) < 4:
            continue
        p = line[3:].strip().split(" -> ")[-1].strip('"')
        if p.startswith(".oalo/"):
            continue
        if not path_matches_owned(p):
            bad.append(p)
    return bad

def run_local_model_route(route):
    base_url = route.get("base_url") or "http://127.0.0.1:8080/v1"
    model = route.get("model") or "local"
    sys.stderr.write(f"[oalo-squad] worker: {model} @ {base_url} (readonly={TASK_READONLY}, owned={TASK_WRITES})\n")

    hctx = load_harness_context(route)
    scope_note = (
        f"\nOwned write paths (mechanically enforced): {TASK_WRITES}"
        if (not TASK_READONLY and ENFORCE_OWNED_PATHS and TASK_WRITES)
        else ("\nREAD-ONLY SEAT: Do NOT modify files; produce crisp structured findings/verdict." if TASK_READONLY else "")
    )
    verify_note = (
        f"\nMandatory verification command (must exit 0 before completion): `{VERIFY_CMD}`"
        if (not TASK_READONLY and REQUIRE_VERIFY and VERIFY_CMD)
        else ""
    )

    sys_msg = (
        (
            "You are an autonomous coding agent working inside an isolated git worktree under an Oalo Harmony Harness. "
            "Use the provided tools (`list_files`, `read_file`, `write_file`, `run_cmd`) to complete the task accurately and verify your work."
            if not TASK_READONLY
            else (
                "You are an independent read-only research/review agent with a clean context. "
                "Inspect the codebase/diff/evidence using read-only tools and output a crisp, actionable report."
            )
        )
        + scope_note
        + verify_note
        + (("\n\n" + hctx) if hctx else "")
    )
    messages = [
        {"role": "system", "content": sys_msg},
        {"role": "user", "content": prompt},
    ]

    final_text = ""
    verify_retries = 0
    for step in range(22):
        try:
            resp = call_openai(base_url, model, messages, use_tools=True)
        except urllib.error.HTTPError as e:
            if e.code == 400 and step == 0:
                resp = call_openai(base_url, model, messages, use_tools=False)
            else:
                err = e.read().decode("utf-8", errors="replace")
                sys.stderr.write(f"worker model HTTP {e.code}: {err[:400]}\n")
                sys.exit(1)
        except Exception as e:
            sys.stderr.write(f"worker model error: {e}\n")
            sys.exit(1)

        msg = (resp.get("choices") or [{}])[0].get("message") or {}
        content = msg.get("content") or ""
        tool_calls = msg.get("tool_calls") or []
        messages.append(msg)

        if not tool_calls:
            # Before accepting "done", run mechanical owned-path + verification gates!
            bad_paths = check_owned_paths_diff()
            if bad_paths and verify_retries < 2:
                verify_retries += 1
                messages.append({
                    "role": "user",
                    "content": f"HARNESS GATE REJECTED: You edited file(s) outside your owned_paths ({TASK_WRITES}): {bad_paths}. Revert those out-of-scope edits before finishing."
                })
                continue
            ok_verify, verify_out = run_verify_gate()
            if not ok_verify and verify_retries < 2:
                verify_retries += 1
                messages.append({
                    "role": "user",
                    "content": f"HARNESS VERIFY GATE FAILED (`{VERIFY_CMD}` exited non-zero). Fix the failure and re-verify:\n{verify_out}"
                })
                continue
            if not ok_verify:
                sys.stderr.write(f"[oalo-harness] VERIFY GATE FAILED after retries:\n{verify_out[:800]}\n")
                sys.exit(1)
            final_text = content
            break

        for tc in tool_calls:
            fn = tc.get("function") or {}
            name = fn.get("name") or ""
            raw_args = fn.get("arguments") or "{}"
            try:
                args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
            except Exception:
                args = {}
            res = exec_tool(name, args)
            messages.append({
                "role": "tool",
                "tool_call_id": tc.get("id") or f"call_{step}",
                "content": res,
            })

    if TASK_READONLY:
        # Mechanically keep read-only task worktrees clean & persist research notes for downstream writers.
        # Avoid running `git checkout` during pre-merge critic reviews (`OALO_READONLY=1`), which inspect
        # a temporary merge staging tree prepared by `oalo-coord`.
        if not readonly:
            subprocess.run(["git", "checkout", "--", "."], cwd=cwd, check=False)
            notes_dir = pathlib.Path(coord_root) / ".oalo" / "harness" / "notes"
            notes_dir.mkdir(parents=True, exist_ok=True)
            slug = TASK_META.get("slug") or f"task-{task_id_raw or 'ro'}"
            (notes_dir / f"{slug}.md").write_text(final_text or "No notes.", encoding="utf-8")
    else:
        bad_paths = check_owned_paths_diff()
        if bad_paths:
            sys.stderr.write(f"[oalo-harness] SCOPE VIOLATION: modified files outside owned_paths ({TASK_WRITES}): {bad_paths}\n")
            sys.exit(1)
        st = subprocess.run(["git", "status", "--porcelain"], cwd=cwd, capture_output=True, text=True)
        if st.stdout.strip():
            subprocess.run(["git", "add", "-A"], cwd=cwd, check=False)
            subprocess.run(["git", "reset", "-q", "HEAD", "--", ".oalo"], cwd=cwd, check=False)
            git_env = dict(os.environ)
            git_env.setdefault("GIT_AUTHOR_NAME", "oalo harmony worker")
            git_env.setdefault("GIT_AUTHOR_EMAIL", "worker@oalo.local")
            git_env.setdefault("GIT_COMMITTER_NAME", "oalo harmony worker")
            git_env.setdefault("GIT_COMMITTER_EMAIL", "worker@oalo.local")
            subprocess.run(
                ["git", "commit", "-m", f"harmony: task #{task_id_raw or 'local'} ({model})"],
                cwd=cwd,
                env=git_env,
                check=False,
            )

    sys.stdout.write(final_text or "Completed task.\n")

route = parse_route()
if route.get("kind") == "local":
    run_local_model_route(route)
else:
    run_cli_route(route)
PY
"##;

    write(&script_path, script).map_err(|e| format!("Could not write squad worker script: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o700));
    }
    Ok(script_path)
}

/// Sync `.oalo/coord.json`'s `reviewer` setting with the desktop squad configuration.
pub(crate) fn sync_coord_reviewer_config(
    repo_path: &str,
    reviewer_harness: Option<&str>,
) -> Result<(), String> {
    let cfg_path = PathBuf::from(repo_path).join(".oalo").join("coord.json");
    if !cfg_path.is_file() {
        return Ok(());
    }
    let raw = read_to_string(&cfg_path).map_err(|e| format!("Failed reading coord.json: {e}"))?;
    let mut val: Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid coord.json: {e}"))?;
    if let Some(obj) = val.as_object_mut() {
        match reviewer_harness {
            Some(spec) => {
                obj.insert("reviewer".into(), Value::String(spec.to_string()));
            }
            None => {
                obj.insert("reviewer".into(), Value::Null);
            }
        }
    }
    let body = serde_json::to_string_pretty(&val).map_err(|e| e.to_string())?;
    write(&cfg_path, body).map_err(|e| format!("Failed updating coord.json: {e}"))?;
    Ok(())
}

pub fn start_harmony_up(
    app: AppHandle,
    registry: Arc<HarmonyRegistry>,
    repo_path: String,
    workers: u8,
    publish_to_base: bool,
) -> Result<(), String> {
    let bin = resolve_coord_bin(Some(&repo_path))?;
    let db = PathBuf::from(&repo_path).join(".oalo").join("coord.db");
    if !db.exists() {
        let _ = init_harmony(&repo_path)?;
    }

    let squad = load_squad_config();
    let worker_script = write_squad_worker_script()?;
    let harness_spec = format!("cmd:{}", worker_script.to_string_lossy());

    // Configure independent pre-merge reviewer in `.oalo/coord.json` (which `oalo-coord` reads).
    let reviewer_spec = if squad.reviewer.kind != "none" {
        Some(harness_spec.as_str())
    } else {
        None
    };
    let _ = sync_coord_reviewer_config(&repo_path, reviewer_spec);

    registry.stop_repo(&repo_path);

    let mut args = vec![
        "up".to_string(),
        "--workers".to_string(),
        workers.clamp(1, 6).to_string(),
        "--harness".to_string(),
        harness_spec,
    ];
    if publish_to_base {
        args.push("--remote-gates".to_string());
    } else {
        args.push("--no-share".to_string());
    }

    let mut child = Command::new(&bin)
        .args(&args)
        .current_dir(&repo_path)
        .env("PATH", augmented_path())
        .env("OALO_COORD_ROOT", &repo_path)
        .env("OALO_SQUAD_CONFIG_PATH", squad_config_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed spawning oalo-coord up: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    {
        let mut map = registry.active.lock().map_err(|_| "Registry poisoned")?;
        map.insert(repo_path.clone(), child);
    }

    let app_o = app.clone();
    let rp_o = repo_path.clone();
    let h_out = std::thread::spawn(move || {
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = app_o.emit("harmony:log", HarmonyLogEvent { repo_path: rp_o.clone(), line });
            }
        }
    });

    let app_e = app.clone();
    let rp_e = repo_path.clone();
    let h_err = std::thread::spawn(move || {
        if let Some(err) = stderr {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let _ = app_e.emit("harmony:log", HarmonyLogEvent { repo_path: rp_e.clone(), line });
            }
        }
    });

    let reg_w = registry.clone();
    std::thread::spawn(move || {
        let _ = h_out.join();
        let _ = h_err.join();
        let exit_code = {
            let mut guard = reg_w.active.lock().ok();
            guard
                .as_mut()
                .and_then(|m| m.remove(&repo_path))
                .and_then(|mut c| c.wait().ok())
                .and_then(|s| s.code())
                .unwrap_or(-1)
        };
        let _ = app.emit("harmony:exit", HarmonyExitEvent { repo_path, exit_code });
    });

    Ok(())
}

/// Insert a JSON plan (`{"design": ..., "tasks": [{"slug","title","spec","writes","waits_on"}]}`)
/// into `<repo>/.oalo/coord.db` using the native `oalo-coord` v3 schema (`plan`, `tasks`,
/// `write_sets`, `task_deps`) while remaining compatible with legacy schemas.
pub(crate) fn insert_plan_into_board(repo_path: &str, plan_val: &Value) -> Result<String, String> {
    let db = PathBuf::from(repo_path).join(".oalo").join("coord.db");
    if !db.exists() {
        return Err("No Harmony board initialized in this repository".to_string());
    }
    let insert_py = r#"
import json, sqlite3, sys, time
db_path, plan_json = sys.argv[1], sys.argv[2]
plan = json.loads(plan_json)
conn = sqlite3.connect(db_path, timeout=5.0)
cur = conn.cursor()

def table_cols(name):
    return {r[1] for r in cur.execute(f"PRAGMA table_info({name})").fetchall()}

cols = table_cols("tasks")
plan_cols = table_cols("plan")
ws_cols = table_cols("write_sets")
dep_cols = table_cols("task_deps")
now_ms = int(time.time() * 1000)

design_txt = str(plan["design"])[:4000] if plan.get("design") else None
if design_txt:
    try:
        cur.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('design', ?)", (design_txt,))
    except Exception:
        pass

id_map = {}
submitted_ids = []
for idx, t in enumerate(plan.get("tasks") or [], start=1):
    slug = str(t.get("slug") or f"task-{idx}")[:48]
    title = str(t.get("title") or slug)[:200]
    raw_writes = t.get("writes") if isinstance(t.get("writes"), list) else ["**/*"]
    clean_writes = [str(x).strip() for x in raw_writes if str(x).strip()]
    spec = str(t.get("spec") or title)[:6000]
    if isinstance(t.get("writes"), list) and len(clean_writes) == 0 and "[read_only]" not in spec.lower():
        spec = "[read_only] " + spec
    waits_raw = t.get("waits_on") if isinstance(t.get("waits_on"), list) else []
    dep_ids = [id_map[int(w)] for w in waits_raw if str(w).isdigit() and int(w) in id_map]

    # Leave `tasks.model = NULL` so `oalo-coord up --harness cmd:<worker>` routes through
    # our squad dispatcher cleanly instead of parsing colons in `local|http://...`.
    row_data = {
        "slug": slug,
        "title": title,
        "spec": spec,
        "provides": json.dumps(["done"]),
        "state": "draft",
        "model": None,
        "writes": json.dumps(clean_writes),
        "waits_on": json.dumps(dep_ids),
        "created_at": now_ms,
        "updated_at": now_ms,
    }
    present = [(k, v) for k, v in row_data.items() if k in cols]
    col_names = ", ".join(k for k, _ in present)
    placeholders = ", ".join("?" for _ in present)
    cur.execute(f"INSERT INTO tasks ({col_names}) VALUES ({placeholders})", [v for _, v in present])
    tid = cur.lastrowid
    id_map[idx] = tid
    submitted_ids.append(tid)

    if ws_cols:
        for glob in clean_writes:
            cur.execute("INSERT OR IGNORE INTO write_sets (task_id, glob) VALUES (?, ?)", (tid, glob))
    if dep_cols:
        for need_id in dep_ids:
            cur.execute(
                "INSERT OR IGNORE INTO task_deps (task_id, needs_task_id, milestone) VALUES (?, ?, 'done')",
                (tid, need_id),
            )

if plan_cols:
    updates = []
    params = []
    if design_txt and "design" in plan_cols:
        updates.append("design = ?")
        params.append(design_txt)
    if "submitted" in plan_cols:
        updates.append("submitted = ?")
        params.append(json.dumps(submitted_ids))
    if "submitted_at" in plan_cols:
        updates.append("submitted_at = ?")
        params.append(now_ms)
    if "approved_at" in plan_cols:
        updates.append("approved_at = NULL")
    if updates:
        cur.execute(f"UPDATE plan SET {', '.join(updates)} WHERE id = 1", params)

conn.commit()
print(f"Drafted {len(id_map)} task(s) via local architect")
conn.close()
"#;
    let py_bin = find_binary("python3").unwrap_or_else(|| "python3".to_string());
    let out = Command::new(py_bin)
        .args(["-c", insert_py, &db.to_string_lossy(), &plan_val.to_string()])
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("Failed saving drafted tasks: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}
/// (either a local coding CLI OR a local OpenAI-compatible GGUF/Ollama model!).
pub async fn plan_harmony_with_squad(
    app: AppHandle,
    registry: Arc<HarmonyRegistry>,
    repo_path: String,
    prompt: String,
) -> Result<(), String> {
    let _ = init_harmony(&repo_path)?;
    let squad = load_squad_config();

    if squad.architect.kind == "local" {
        let base_url = squad
            .architect
            .base_url
            .clone()
            .unwrap_or_else(|| "http://127.0.0.1:8080/v1".into());
        let model = squad
            .architect
            .model
            .clone()
            .unwrap_or_else(|| "local".into());

        let _ = app.emit(
            "harmony:log",
            HarmonyLogEvent {
                repo_path: repo_path.clone(),
                line: format!("[architect] Planning Harmony DAG locally with {model} @ {base_url}…"),
            },
        );

        // Gather compact repo file list for context
        let files_out = Command::new("git")
            .args(["ls-files"])
            .current_dir(&repo_path)
            .env("PATH", augmented_path())
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).lines().take(180).collect::<Vec<_>>().join("\n"))
            .unwrap_or_default();

        let existing_rules = read_to_string(
            PathBuf::from(&repo_path)
                .join(".oalo")
                .join("harness")
                .join("rules.md"),
        )
        .unwrap_or_default();
        let rules_block = if existing_rules.trim().is_empty() {
            String::new()
        } else {
            format!(
                "\nRepo Harness Guardrails (from prior runs):\n{}\n",
                existing_rules.chars().take(3000).collect::<String>()
            )
        };

        let pipeline_guidance = match squad.pipeline_mode.as_str() {
            "pr_review" => "PIPELINE MODE: PR VERIFY & REVIEW (READ-ONLY CI).\n\
                Draft 2 to 4 strictly READ-ONLY tasks (`writes: []`, include `[read_only]` in `spec`): \
                (1) diff & architecture audit, (2) automated build/test verification, (3) security & edge-case review. \
                NO task may modify files (`writes` MUST be `[]` for every task).",
            "standard" => "PIPELINE MODE: STANDARD PARALLEL SQUAD.\n\
                Draft 2 to 6 focused writer tasks with strictly DISJOINT `writes` globs so parallel writers never collide. \
                Include `[verify: <cmd>]` in each task spec if a check command applies.",
            _ => "PIPELINE MODE: MULTI-STAGE HARNESS PIPELINE (Research -> Build -> Clean-Context Verify/Review).\n\
                Follow strict harness engineering discipline:\n\
                - Stage 1 (Research, `writes: []`, `[read_only]` in spec): 1-2 parallel read-only tasks that map existing files, interfaces, and constraints.\n\
                - Stage 2 (Build, `waits_on` Stage 1): 1-4 writer tasks with STRICTLY DISJOINT `writes` path globs (one writer per area, never overlapping) and explicit `[verify: <cmd>]` in spec.\n\
                - Stage 3 (Verify & Review, `writes: []`, `[read_only]` in spec, `waits_on` Stage 2): 1 clean-context verification & review task checking contract vs diff + test evidence.",
        };

        let verify_hint = squad
            .verify_cmd
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|c| format!("\nDefault repo verification command: `{c}` (embed `[verify: {c}]` on build tasks)."))
            .unwrap_or_default();

        let arch_skills_block = render_role_skills_block(&repo_path, &squad.architect.skills);
        let planner_prompt = format!(
            "You are the Architect for an Oalo Harmony multi-squad ensemble.\n\
             {pipeline_guidance}{verify_hint}{rules_block}{arch_skills_block}\n\
             Repository files:\n{files_out}\n\n\
             User goal:\n{prompt}\n\n\
             Return ONLY valid JSON (no markdown fences) with this exact shape:\n\
             {{\"design\": \"short contract & architecture summary\", \"tasks\": [{{\"slug\": \"short-slug\", \"title\": \"Task title\", \"spec\": \"Clear brief: objective, contract, out-of-scope boundaries, and [read_only] or [verify: cmd]\", \"writes\": [\"src/area/**\"], \"waits_on\": []}}]}}\n\
             Use `writes: []` for read-only Research/Review seats and disjoint globs for write seats. `waits_on` uses 1-based task indices."
        );

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(|e| e.to_string())?;

        let mut http = client
            .post(format!("{}/chat/completions", base_url.trim_end_matches('/')))
            .json(&json!({
                "model": model,
                "messages": [
                    {"role": "system", "content": "Output strictly valid JSON only."},
                    {"role": "user", "content": planner_prompt}
                ],
                "temperature": 0.2
            }));
        if let Some(tok) = cli_token_for_llm_base_url(&base_url) {
            http = http.bearer_auth(tok);
        }

        let resp = http
            .send()
            .await
            .map_err(|e| format!("Architect request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Local Architect HTTP {}", resp.status()));
        }

        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
        let raw_text = val
            .get("choices")
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        // Strip any <think>...</think> and extract JSON object
        let cleaned = if let Some(end_think) = raw_text.rfind("</think>") {
            raw_text[end_think + 8..].trim()
        } else {
            raw_text.trim()
        };
        let json_slice = match (cleaned.find('{'), cleaned.rfind('}')) {
            (Some(s), Some(e)) if e > s => &cleaned[s..=e],
            _ => return Err("Local Architect did not return a JSON plan object".to_string()),
        };

        let plan_val: Value =
            serde_json::from_str(json_slice).map_err(|e| format!("Invalid plan JSON: {e}"))?;
        let tasks = plan_val
            .get("tasks")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "Plan JSON missing `tasks` array".to_string())?;

        let insert_res = insert_plan_into_board(&repo_path, &plan_val);
        let (ok, msg) = match insert_res {
            Ok(m) => (true, m),
            Err(e) => (false, format!("Failed inserting tasks: {e}")),
        };
        let _ = app.emit(
            "harmony:log",
            HarmonyLogEvent {
                repo_path: repo_path.clone(),
                line: format!("[architect] {msg} ({} tasks)", tasks.len()),
            },
        );
        let _ = app.emit(
            "harmony:exit",
            HarmonyExitEvent {
                repo_path,
                exit_code: if ok { 0 } else { 1 },
            },
        );
        return Ok(());
    }

    // CLI Architect path (`claude` / `codex` / `opencode`)
    let bin_name = match squad.architect.provider.as_str() {
        "claude" => "claude",
        "codex" => "codex",
        "opencode" => "opencode",
        _ => "claude",
    };
    let bin = find_binary(bin_name).ok_or_else(|| {
        format!("`{bin_name}` CLI not found on PATH for Harmony planning. Switch Architect to a Local Model or install `{bin_name}`.")
    })?;

    let arch_skills_block = render_role_skills_block(&repo_path, &squad.architect.skills);
    let plan_prompt = format!(
        "You are planning a local Oalo Harmony multi-squad ensemble in this repository.\n\
         Use the `oalo-coord` CLI (`oalo-coord plan ...` or `oalo-coord task add ...`) to inspect the repo and draft a clean parallel DAG of non-overlapping tasks for this goal:\n\n\
         {prompt}{arch_skills_block}\n\n\
         Keep write sets disjoint where possible so workers can run in parallel. Do NOT edit application source files during planning — only populate the Harmony board."
    );

    let mut args = Vec::new();
    match bin_name {
        "claude" => {
            args.extend(["-p".into(), plan_prompt, "--dangerously-skip-permissions".into()]);
            if let Some(m) = squad.architect.model.as_deref().filter(|s| !s.trim().is_empty()) {
                args.extend(["--model".into(), m.trim().to_string()]);
            }
        }
        "codex" => {
            args.extend(["exec".into(), "--full-auto".into()]);
            if let Some(m) = squad.architect.model.as_deref().filter(|s| !s.trim().is_empty()) {
                args.extend(["-m".into(), m.trim().to_string()]);
            }
            args.push(plan_prompt);
        }
        "opencode" => {
            args.extend(["run".into()]);
            if let Some(m) = squad.architect.model.as_deref().filter(|s| !s.trim().is_empty()) {
                args.extend(["-m".into(), m.trim().to_string()]);
            }
            args.push(plan_prompt);
        }
        _ => {}
    }

    registry.stop_repo(&repo_path);
    let mut child = Command::new(&bin)
        .args(&args)
        .current_dir(&repo_path)
        .env("PATH", augmented_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed starting {bin_name} planner: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    {
        let mut map = registry.active.lock().map_err(|_| "Registry poisoned")?;
        map.insert(repo_path.clone(), child);
    }

    let app_o = app.clone();
    let rp_o = repo_path.clone();
    let h_out = std::thread::spawn(move || {
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = app_o.emit("harmony:log", HarmonyLogEvent { repo_path: rp_o.clone(), line });
            }
        }
    });
    let app_e = app.clone();
    let rp_e = repo_path.clone();
    let h_err = std::thread::spawn(move || {
        if let Some(err) = stderr {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let _ = app_e.emit("harmony:log", HarmonyLogEvent { repo_path: rp_e.clone(), line });
            }
        }
    });

    let reg_w = registry.clone();
    std::thread::spawn(move || {
        let _ = h_out.join();
        let _ = h_err.join();
        let exit_code = {
            let mut guard = reg_w.active.lock().ok();
            guard
                .as_mut()
                .and_then(|m| m.remove(&repo_path))
                .and_then(|mut c| c.wait().ok())
                .and_then(|s| s.code())
                .unwrap_or(-1)
        };
        let _ = app.emit("harmony:exit", HarmonyExitEvent { repo_path, exit_code });
    });

    Ok(())
}

/// 1-click deploy any local repo/worktree to a connected Oalo Base via `oalo deploy`.
pub fn deploy_repo_to_base(app: AppHandle, repo_path: String) -> Result<(), String> {
    let bin = find_binary("oalo").ok_or_else(|| {
        "Oalo CLI not found. Install with `npm i -g @oalo-ai/cli` and connect your Base with `oalo login`.".to_string()
    })?;

    let mut child = Command::new(&bin)
        .arg("deploy")
        .current_dir(&repo_path)
        .env("PATH", augmented_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed running `oalo deploy`: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let app_o = app.clone();
    let rp_o = repo_path.clone();
    let h_out = std::thread::spawn(move || {
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = app_o.emit(
                    "harmony:log",
                    HarmonyLogEvent {
                        repo_path: rp_o.clone(),
                        line: format!("[deploy] {line}"),
                    },
                );
            }
        }
    });
    let app_e = app.clone();
    let rp_e = repo_path.clone();
    let h_err = std::thread::spawn(move || {
        if let Some(err) = stderr {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let _ = app_e.emit(
                    "harmony:log",
                    HarmonyLogEvent {
                        repo_path: rp_e.clone(),
                        line: format!("[deploy] {line}"),
                    },
                );
            }
        }
    });
    std::thread::spawn(move || {
        let _ = h_out.join();
        let _ = h_err.join();
        let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
        let _ = app.emit("harmony:exit", HarmonyExitEvent { repo_path, exit_code: code });
    });
    Ok(())
}

// ── Post-Run Harness Distiller ("Every failure becomes the last of its kind") ─

pub(crate) fn merge_harness_rules_into_repo(
    repo_path: &str,
    new_rules: &[String],
) -> Result<HarnessDistillResult, String> {
    let root = PathBuf::from(repo_path);
    let harness_dir = root.join(".oalo").join("harness");
    std::fs::create_dir_all(&harness_dir)
        .map_err(|e| format!("Failed creating .oalo/harness: {e}"))?;
    let rules_path = harness_dir.join("rules.md");

    let existing_raw = read_to_string(&rules_path).unwrap_or_default();
    let mut existing_lines: Vec<String> = existing_raw
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| l.starts_with("- "))
        .collect();

    let mut added = Vec::new();
    for raw in new_rules {
        let clean = raw
            .trim()
            .trim_start_matches('-')
            .trim_start_matches('*')
            .trim();
        if clean.is_empty() {
            continue;
        }
        let bullet = format!("- {clean}");
        let norm = bullet.to_lowercase();
        if !existing_lines.iter().any(|l| l.to_lowercase() == norm) {
            existing_lines.push(bullet.clone());
            added.push(clean.to_string());
        }
    }

    let body = format!(
        "# Oalo Harmony Harness Rules\n\n\
         Automatically distilled from prior Harmony failures & review reopens so the next run never repeats them.\n\n\
         {}\n",
        existing_lines.join("\n")
    );
    write(&rules_path, &body).map_err(|e| format!("Failed writing rules.md: {e}"))?;

    // Idempotently mirror pointer + top rules into CLAUDE.md
    let claude_path = root.join("CLAUDE.md");
    let block = format!(
        "<!-- oalo:harness:start -->\n## Oalo Harmony Harness Guardrails\nSee `.oalo/harness/rules.md` ({} rules).\n{}\n<!-- oalo:harness:end -->",
        existing_lines.len(),
        existing_lines
            .iter()
            .rev()
            .take(12)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n")
    );
    let cur_claude = read_to_string(&claude_path).unwrap_or_default();
    let next_claude = if let (Some(s), Some(e)) = (
        cur_claude.find("<!-- oalo:harness:start -->"),
        cur_claude.find("<!-- oalo:harness:end -->"),
    ) {
        let end_pos = e + "<!-- oalo:harness:end -->".len();
        format!("{}{block}{}", &cur_claude[..s], &cur_claude[end_pos..])
    } else if cur_claude.trim().is_empty() {
        format!("# Repository Guidelines\n\n{block}\n")
    } else {
        format!("{}\n\n{block}\n", cur_claude.trim_end())
    };
    let claude_md_updated = write(&claude_path, next_claude).is_ok();

    Ok(HarnessDistillResult {
        rules_added: added,
        total_rules: existing_lines.len(),
        rules_path: rules_path.to_string_lossy().to_string(),
        claude_md_updated,
    })
}

/// Inspect `.oalo/coord.db` for reopened/failed tasks or reviewer feedback, distill crisp
/// 1-line guardrails, and commit them into `.oalo/harness/rules.md` + `CLAUDE.md`.
pub async fn distill_harmony_harness(repo_path: String) -> Result<HarnessDistillResult, String> {
    let board = read_harmony_board(&repo_path, false);
    let mut signals: Vec<String> = Vec::new();
    for t in &board.tasks {
        if t.reopen_count > 0 || t.state == "failed" || t.state == "blocked" {
            let fb = t.feedback.as_deref().unwrap_or("").trim();
            signals.push(format!(
                "Task #{} (`{}`): state={}, reopens={}, feedback={}",
                t.id,
                t.slug,
                t.state,
                t.reopen_count,
                if fb.is_empty() { "(none)" } else { fb }
            ));
        } else if let Some(ref fb) = t.feedback {
            if !fb.trim().is_empty() {
                signals.push(format!("Task #{} (`{}`): feedback={}", t.id, t.slug, fb.trim()));
            }
        }
    }
    for ev in &board.events {
        let k = ev.kind.to_lowercase();
        if (k.contains("fail") || k.contains("reopen") || k.contains("reject"))
            && !ev.detail.trim().is_empty()
        {
            signals.push(format!("Event `{}`: {}", ev.kind, ev.detail.trim()));
        }
    }

    if signals.is_empty() {
        return merge_harness_rules_into_repo(&repo_path, &[]);
    }

    let squad = load_squad_config();
    let mut distilled: Vec<String> = Vec::new();

    // If Architect is an OpenAI-compatible Local or Base Hosted model, use it to synthesize crisp 1-line rules
    if squad.architect.kind == "local" {
        if let (Some(base_url), Some(model)) = (
            squad.architect.base_url.as_deref(),
            squad.architect.model.as_deref(),
        ) {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(45))
                .build()
                .ok();
            if let Some(c) = client {
                let prompt = format!(
                    "Distill these Harmony multi-agent failure/reopen signals into 1 to 5 crisp, concrete, actionable 1-line repository rules (each starting with '- ') so future agents never repeat these mistakes. Output ONLY bullet lines:\n\n{}",
                    signals.iter().take(15).cloned().collect::<Vec<_>>().join("\n")
                );
                let mut req = c
                    .post(format!("{}/chat/completions", base_url.trim_end_matches('/')))
                    .json(&json!({
                        "model": model,
                        "messages": [
                            {"role": "system", "content": "Output concise markdown bullet lines starting with '- ' only."},
                            {"role": "user", "content": prompt}
                        ],
                        "temperature": 0.1
                    }));
                if let Some(tok) = cli_token_for_llm_base_url(base_url) {
                    req = req.bearer_auth(tok);
                }
                if let Ok(resp) = req.send().await {
                    if resp.status().is_success() {
                        if let Ok(val) = resp.json::<Value>().await {
                            let txt = val
                                .pointer("/choices/0/message/content")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            for line in txt.lines() {
                                let t = line.trim();
                                if t.starts_with("- ") || t.starts_with("* ") {
                                    distilled.push(t.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Deterministic fallback when Architect is CLI or offline
    if distilled.is_empty() {
        for s in signals.into_iter().take(6) {
            let clean = s.replace('\n', " ");
            let clipped: String = clean.chars().take(180).collect();
            distilled.push(format!("Avoid repeating: {clipped}"));
        }
    }

    merge_harness_rules_into_repo(&repo_path, &distilled)
}

/// Discover available skills (`*/SKILL.md`) from repo-local (`.oalo/skills`,
/// `.claude/skills`) and global (`~/.oalo/skills`, `~/.claude/skills`) directories.
pub fn list_harmony_skills(repo_path: Option<&str>) -> Vec<HarmonySkillInfo> {
    let mut roots: Vec<(PathBuf, &str)> = Vec::new();
    if let Some(rp) = repo_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(rp);
        roots.push((p.join(".oalo").join("skills"), "repo"));
        roots.push((p.join(".claude").join("skills"), "repo"));
    }
    if let Some(home) = dirs::home_dir() {
        roots.push((home.join(".oalo").join("skills"), "global"));
        roots.push((home.join(".claude").join("skills"), "global"));
    }
    list_harmony_skills_in(&roots)
}

fn list_harmony_skills_in(roots: &[(PathBuf, &str)]) -> Vec<HarmonySkillInfo> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();

    for (root, scope) in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let slug = match dir.file_name().and_then(|s| s.to_str()) {
                Some(s) if !s.starts_with('.') && !s.is_empty() => s.to_string(),
                _ => continue,
            };
            if seen.contains(&slug) {
                continue;
            }
            let skill_md = dir.join("SKILL.md");
            if !skill_md.is_file() {
                continue;
            }
            let raw = read_to_string(&skill_md).unwrap_or_default();
            let (name, description) = parse_skill_frontmatter(&raw, &slug);
            seen.insert(slug.clone());
            out.push(HarmonySkillInfo {
                slug,
                name,
                description,
                scope: (*scope).to_string(),
                path: skill_md.to_string_lossy().to_string(),
            });
        }
    }

    out.sort_by(|a, b| a.slug.cmp(&b.slug));
    out
}

fn parse_skill_frontmatter(raw: &str, fallback_slug: &str) -> (String, String) {
    let mut name = fallback_slug.to_string();
    let mut description = String::new();
    let normalized = raw.replace("\r\n", "\n");
    if let Some(rest) = normalized.strip_prefix("---\n") {
        if let Some(end) = rest.find("\n---") {
            for line in rest[..end].lines() {
                if let Some(v) = line.strip_prefix("name:") {
                    let s = v.trim().trim_matches('"').trim_matches('\'');
                    if !s.is_empty() {
                        name = s.to_string();
                    }
                } else if let Some(v) = line.strip_prefix("description:") {
                    let s = v.trim().trim_matches('"').trim_matches('\'');
                    if !s.is_empty() {
                        description = s.to_string();
                    }
                }
            }
        }
    }
    (name, description)
}

pub fn render_role_skills_block(repo_path: &str, slugs: &[String]) -> String {
    if slugs.is_empty() {
        return String::new();
    }
    let available = list_harmony_skills(Some(repo_path));
    let by_slug: HashMap<&str, &HarmonySkillInfo> =
        available.iter().map(|s| (s.slug.as_str(), s)).collect();

    let mut blocks = Vec::new();
    for raw in slugs {
        let slug = raw.trim();
        if slug.is_empty() {
            continue;
        }
        if let Some(info) = by_slug.get(slug) {
            if let Ok(content) = read_to_string(&info.path) {
                let clipped: String = content.trim().chars().take(5000).collect();
                if !clipped.is_empty() {
                    blocks.push(format!("ASSIGNED ROLE SKILL ({slug}):\n{clipped}"));
                }
            }
        }
    }
    if blocks.is_empty() {
        String::new()
    } else {
        format!("\n\n{}\n", blocks.join("\n\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distills_and_deduplicates_harness_rules_idempotently() {
        let dir = std::env::temp_dir().join(format!("oalo_harness_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path_str = dir.to_string_lossy().to_string();

        let r1 = merge_harness_rules_into_repo(
            &path_str,
            &[
                "- Always run `npm run check` before committing TypeScript changes.".into(),
                "Never modify files outside your task's owned_paths.".into(),
            ],
        )
        .unwrap();
        assert_eq!(r1.rules_added.len(), 2);
        assert_eq!(r1.total_rules, 2);
        assert!(r1.claude_md_updated);

        // Second merge with one duplicate + one new rule
        let r2 = merge_harness_rules_into_repo(
            &path_str,
            &[
                "Always run `npm run check` before committing TypeScript changes.".into(),
                "Keep DB migrations backwards-compatible.".into(),
            ],
        )
        .unwrap();
        assert_eq!(r2.rules_added.len(), 1);
        assert_eq!(r2.total_rules, 3);

        let claude = read_to_string(dir.join("CLAUDE.md")).unwrap();
        assert_eq!(claude.matches("<!-- oalo:harness:start -->").count(), 1);
        assert!(claude.contains("Keep DB migrations backwards-compatible."));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovers_and_renders_role_skills_preferring_repo_over_global() {
        let root = std::env::temp_dir().join(format!("oalo_skills_test_{}", uuid::Uuid::new_v4()));
        let repo_skills = root.join("repo/.oalo/skills");
        let global_skills = root.join("global/.oalo/skills");
        std::fs::create_dir_all(repo_skills.join("design-tokens")).unwrap();
        std::fs::create_dir_all(global_skills.join("design-tokens")).unwrap();
        std::fs::create_dir_all(global_skills.join("security-audit")).unwrap();

        std::fs::write(
            repo_skills.join("design-tokens/SKILL.md"),
            "---\nname: Design Tokens (Repo)\ndescription: Repo design rules\n---\nUse OKLCH tokens.",
        )
        .unwrap();
        std::fs::write(
            global_skills.join("design-tokens/SKILL.md"),
            "---\nname: Design Tokens (Global)\n---\nGlobal fallback.",
        )
        .unwrap();
        std::fs::write(
            global_skills.join("security-audit/SKILL.md"),
            "---\nname: Security Audit\ndescription: Check auth boundaries\n---\nVerify all routes.",
        )
        .unwrap();

        let found = list_harmony_skills_in(&[(repo_skills, "repo"), (global_skills, "global")]);
        assert_eq!(found.len(), 2);
        let dt = found.iter().find(|s| s.slug == "design-tokens").unwrap();
        assert_eq!(dt.scope, "repo");
        assert_eq!(dt.name, "Design Tokens (Repo)");
        let sa = found.iter().find(|s| s.slug == "security-audit").unwrap();
        assert_eq!(sa.scope, "global");

        let rendered = render_role_skills_block(
            &root.join("repo").to_string_lossy(),
            &["design-tokens".to_string()],
        );
        assert!(rendered.contains("ASSIGNED ROLE SKILL (design-tokens)"));
        assert!(rendered.contains("Use OKLCH tokens."));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_highest_semver_versioned_coord_binary() {
        let dir = std::env::temp_dir().join(format!("oalo_coord_bin_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in [
            "oalo-coord-0.9.0",
            "oalo-coord-0.10.2",
            "oalo-coord-0.10.12",
            "oalo-coord-0.10.9",
            "oalo-coord-0.11.0.part",
            "other-bin",
        ] {
            std::fs::write(dir.join(name), b"bin").unwrap();
        }
        let best = find_latest_versioned_coord_in(&dir).unwrap();
        assert_eq!(best.file_name().unwrap().to_string_lossy(), "oalo-coord-0.10.12");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn git_ok(cwd: &std::path::Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(args)
            .current_dir(cwd)
            .env("PATH", augmented_path())
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    fn init_harmony_test_repo(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("oalo_harmony_e2e_{name}_{}", uuid::Uuid::new_v4()));
        let oalo_home = root.join("oalo_home");
        let repo = root.join("repo");
        std::fs::create_dir_all(&oalo_home).unwrap();
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::create_dir_all(repo.join(".oalo/skills/test-skill")).unwrap();

        std::fs::write(
            repo.join(".oalo/skills/test-skill/SKILL.md"),
            "---\nname: Test Skill\ndescription: Contract verification skill\n---\nAlways verify contracts.",
        )
        .unwrap();
        std::fs::write(repo.join("src/allowed.txt"), "initial\n").unwrap();
        std::fs::write(repo.join(".gitignore"), ".oalo/\n").unwrap();

        git_ok(&repo, &["init", "-b", "main"]);
        git_ok(&repo, &["config", "user.name", "Oalo Test"]);
        git_ok(&repo, &["config", "user.email", "test@oalo.local"]);
        git_ok(&repo, &["add", "-A"]);
        git_ok(&repo, &["commit", "-m", "Initial commit"]);
        (root, oalo_home, repo)
    }

    fn create_v3_coord_db_if_missing(repo: &std::path::Path) {
        let db = repo.join(".oalo/coord.db");
        if db.exists() {
            return;
        }
        std::fs::create_dir_all(repo.join(".oalo")).unwrap();
        let py = r#"
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.executescript('''
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL, title TEXT NOT NULL, spec TEXT NOT NULL,
  acceptance TEXT NOT NULL DEFAULT '[]', provides TEXT NOT NULL DEFAULT '[]',
  signal_hints TEXT NOT NULL DEFAULT '{}', test_cmd TEXT, model TEXT, state TEXT NOT NULL,
  claim_token TEXT, last_claim TEXT, claimed_at INTEGER, heartbeat_at INTEGER,
  preferred_claim TEXT, preferred_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
  reopen_count INTEGER NOT NULL DEFAULT 0, feedback TEXT, blocked_reason TEXT,
  worktree TEXT, branch TEXT, base_commit TEXT, port_base INTEGER, report TEXT,
  merge_state TEXT, merge_commit TEXT, merge_detail TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE task_deps (
  task_id INTEGER NOT NULL, needs_task_id INTEGER NOT NULL,
  milestone TEXT NOT NULL DEFAULT 'done', PRIMARY KEY (task_id, needs_task_id, milestone)
);
CREATE TABLE write_sets (
  task_id INTEGER NOT NULL, glob TEXT NOT NULL, released_at INTEGER,
  PRIMARY KEY (task_id, glob)
);
CREATE TABLE events (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, task_id INTEGER,
  priority INTEGER NOT NULL DEFAULT 4, for_manager INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL DEFAULT '{}', acked_at INTEGER
);
CREATE TABLE plan (
  id INTEGER PRIMARY KEY CHECK (id = 1), design TEXT, approved_at INTEGER,
  submitted TEXT, submitted_at INTEGER
);
INSERT INTO plan (id) VALUES (1);
''')
conn.commit()
conn.close()
"#;
        let out = Command::new("python3")
            .args(["-c", py, &db.to_string_lossy()])
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    fn spawn_mock_openai_server<F>(handler: F) -> (String, std::sync::Arc<std::sync::atomic::AtomicBool>)
    where
        F: Fn(Value) -> Value + Send + Sync + 'static,
    {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::atomic::{AtomicBool, Ordering};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = stop.clone();

        std::thread::spawn(move || {
            while !stop_bg.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                        let mut buf = Vec::new();
                        let mut chunk = [0u8; 4096];
                        let mut header_end = None;
                        let mut content_len: usize = 0;

                        while let Ok(n) = stream.read(&mut chunk) {
                            if n == 0 {
                                break;
                            }
                            buf.extend_from_slice(&chunk[..n]);
                            if header_end.is_none() {
                                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                    header_end = Some(pos + 4);
                                    let hdrs = String::from_utf8_lossy(&buf[..pos]);
                                    for line in hdrs.lines() {
                                        let lower = line.to_ascii_lowercase();
                                        if let Some(v) = lower.strip_prefix("content-length:") {
                                            content_len = v.trim().parse().unwrap_or(0);
                                        }
                                    }
                                }
                            }
                            if let Some(he) = header_end {
                                if buf.len() >= he + content_len {
                                    break;
                                }
                            }
                        }

                        let body_bytes = header_end
                            .map(|he| &buf[he..buf.len().min(he + content_len)])
                            .unwrap_or(&[]);
                        let req_json: Value = serde_json::from_slice(body_bytes).unwrap_or_else(|_| json!({}));
                        let resp_json = handler(req_json);
                        let resp_body = resp_json.to_string();
                        let http_resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            resp_body.len(),
                            resp_body
                        );
                        let _ = stream.write_all(http_resp.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });

        (format!("http://127.0.0.1:{}/v1", addr.port()), stop)
    }

    #[test]
    fn real_squad_worker_enforces_readonly_owned_paths_verify_gate_and_skills() {
        let (root, oalo_home, repo) = init_harmony_test_repo("worker_gates");
        let _guard = crate::llama::with_test_oalo_home(oalo_home);
        let repo_str = repo.to_string_lossy().to_string();

        // Initialize board (real oalo-coord if installed, otherwise exact v3 schema)
        if init_harmony(&repo_str).is_err() {
            create_v3_coord_db_if_missing(&repo);
        }

        // Insert a 2-task DAG using production insert_plan_into_board
        let plan = json!({
            "design": "Map files first, then update src/allowed.txt with verification.",
            "tasks": [
                {
                    "slug": "research-map",
                    "title": "Research repository layout",
                    "spec": "Inspect files and summarize contract.",
                    "writes": [],
                    "waits_on": []
                },
                {
                    "slug": "update-allowed",
                    "title": "Update allowed file",
                    "spec": "Write OK_FROM_WORKER into src/allowed.txt [verify: grep -q OK_FROM_WORKER src/allowed.txt]",
                    "writes": ["src/allowed.txt"],
                    "waits_on": [1]
                }
            ]
        });
        insert_plan_into_board(&repo_str, &plan).unwrap();

        let board_draft = read_harmony_board(&repo_str, false);
        assert!(board_draft.initialized);
        assert_eq!(board_draft.plan_state, "draft");
        assert!(board_draft.design.as_deref().unwrap_or("").contains("src/allowed.txt"));
        assert_eq!(board_draft.tasks.len(), 2);
        assert!(board_draft.tasks[0].read_only);
        assert!(board_draft.tasks[0].writes.is_empty());
        assert!(!board_draft.tasks[1].read_only);
        assert_eq!(board_draft.tasks[1].writes, vec!["src/allowed.txt".to_string()]);
        assert_eq!(board_draft.tasks[1].waits_on, vec![board_draft.tasks[0].id]);

        // Set per-task model override and verify board reads it cleanly
        let captured_prompts: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let captured_bg = captured_prompts.clone();
        let (base_url, stop) = spawn_mock_openai_server(move |req| {
            let msgs = req["messages"].as_array().cloned().unwrap_or_default();
            let sys = msgs
                .first()
                .and_then(|m| m["content"].as_str())
                .unwrap_or("")
                .to_string();
            captured_bg.lock().unwrap().push(sys.clone());
            let tool_msgs: Vec<&Value> = msgs.iter().filter(|m| m["role"] == "tool").collect();

            if sys.contains("READ-ONLY SEAT") {
                if tool_msgs.is_empty() {
                    // Attempt an illegal write in a read-only seat
                    json!({
                        "choices": [{
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [{
                                    "id": "call_ro_1",
                                    "type": "function",
                                    "function": {
                                        "name": "write_file",
                                        "arguments": json!({"path": "src/should_not_exist.txt", "content": "illegal"}).to_string()
                                    }
                                }]
                            }
                        }]
                    })
                } else {
                    let tool_reply = tool_msgs[0]["content"].as_str().unwrap_or("");
                    assert!(
                        tool_reply.contains("mechanically disabled in read-only seats"),
                        "expected read-only refusal, got: {tool_reply}"
                    );
                    json!({
                        "choices": [{
                            "message": {
                                "role": "assistant",
                                "content": "Research findings: src/allowed.txt is the sole contract target."
                            }
                        }]
                    })
                }
            } else {
                // Writer task: step 1 tries forbidden file, step 2 writes allowed file, step 3 finishes
                if tool_msgs.is_empty() {
                    json!({
                        "choices": [{
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [{
                                    "id": "call_w_1",
                                    "type": "function",
                                    "function": {
                                        "name": "write_file",
                                        "arguments": json!({"path": "src/forbidden.txt", "content": "nope"}).to_string()
                                    }
                                }]
                            }
                        }]
                    })
                } else if tool_msgs.len() == 1 {
                    let tool_reply = tool_msgs[0]["content"].as_str().unwrap_or("");
                    assert!(
                        tool_reply.contains("outside this task's owned_paths"),
                        "expected owned_paths refusal, got: {tool_reply}"
                    );
                    json!({
                        "choices": [{
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [{
                                    "id": "call_w_2",
                                    "type": "function",
                                    "function": {
                                        "name": "write_file",
                                        "arguments": json!({"path": "src/allowed.txt", "content": "OK_FROM_WORKER\n"}).to_string()
                                    }
                                }]
                            }
                        }]
                    })
                } else {
                    json!({
                        "choices": [{
                            "message": {
                                "role": "assistant",
                                "content": "Updated src/allowed.txt and verified."
                            }
                        }]
                    })
                }
            }
        });

        let task2_override = format!("local|{base_url}|override-model");
        set_task_model(&repo_str, board_draft.tasks[1].id, Some(task2_override.clone())).unwrap();
        let board_after_model = read_harmony_board(&repo_str, false);
        assert_eq!(board_after_model.tasks[1].model.as_deref(), Some(task2_override.as_str()));

        // Approve plan and verify board transitions cleanly to approved/ready
        approve_harmony_plan(&repo_str).unwrap();
        let board_approved = read_harmony_board(&repo_str, false);
        assert_eq!(board_approved.plan_state, "approved");
        assert!(board_approved.tasks.iter().all(|t| t.state == "ready"));

        // Save squad config assigning `test-skill` to executor
        let mut squad = HarmonySquadConfig::default();
        squad.executor = SquadMemberSpec {
            kind: "local".into(),
            provider: "oalo_runtime".into(),
            model: Some("mock-local".into()),
            base_url: Some(base_url.clone()),
            skills: vec!["test-skill".into()],
        };
        save_squad_config(squad).unwrap();
        let worker_script = write_squad_worker_script().unwrap();

        // Execute Run A: Task 1 (Read-Only seat + Skill injection + research note persistence)
        let out_a = Command::new(&worker_script)
            .current_dir(&repo)
            .env("PATH", augmented_path())
            .env("OALO_CWD", &repo)
            .env("OALO_COORD_ROOT", &repo)
            .env("OALO_COORD_TASK_ID", board_approved.tasks[0].id.to_string())
            .env("OALO_SQUAD_CONFIG_PATH", squad_config_path())
            .env("OALO_PROMPT", "Research the repository.")
            .output()
            .unwrap();
        assert!(
            out_a.status.success(),
            "Run A failed: stderr={}",
            String::from_utf8_lossy(&out_a.stderr)
        );
        assert!(
            !repo.join("src/should_not_exist.txt").exists(),
            "Read-only seat must not create files"
        );
        let note_path = repo.join(".oalo/harness/notes/research-map.md");
        assert!(note_path.is_file(), "Read-only seat must persist research note");
        assert!(read_to_string(&note_path).unwrap().contains("sole contract target"));

        // Execute Run B: Task 2 (Scoped writer + owned_paths block + verify_cmd evidence + commit)
        let out_b = Command::new(&worker_script)
            .current_dir(&repo)
            .env("PATH", augmented_path())
            .env("OALO_CWD", &repo)
            .env("OALO_COORD_ROOT", &repo)
            .env("OALO_COORD_TASK_ID", board_approved.tasks[1].id.to_string())
            .env("OALO_SQUAD_CONFIG_PATH", squad_config_path())
            .env("OALO_PROMPT", "Implement the contract in src/allowed.txt.")
            .output()
            .unwrap();
        assert!(
            out_b.status.success(),
            "Run B failed: stderr={}",
            String::from_utf8_lossy(&out_b.stderr)
        );
        assert!(!repo.join("src/forbidden.txt").exists(), "Forbidden file must never be created");
        assert_eq!(read_to_string(repo.join("src/allowed.txt")).unwrap(), "OK_FROM_WORKER\n");

        // Verify evidence log written by verify_cmd gate
        let ev_path = repo.join(format!(".oalo/harness/evidence/task-{}.log", board_approved.tasks[1].id));
        assert!(ev_path.is_file(), "Verification evidence log must exist");
        let ev_txt = read_to_string(&ev_path).unwrap();
        assert!(ev_txt.contains("exit=0"), "Evidence log should record exit=0: {ev_txt}");

        // Verify skill & research note injection in system prompts received by mock server
        let prompts = captured_prompts.lock().unwrap();
        assert!(
            prompts.iter().any(|p| p.contains("ASSIGNED ROLE SKILL (test-skill)") && p.contains("Always verify contracts.")),
            "Skill content must be injected into worker system prompt"
        );
        assert!(
            prompts.iter().any(|p| p.contains("RESEARCH NOTE (research-map)") && p.contains("sole contract target")),
            "Downstream writer must receive persisted research note"
        );

        // Verify commit landed in git log
        let last_commit = git_ok(&repo, &["log", "-1", "--pretty=%s"]);
        assert!(last_commit.contains("harmony: task #2 (override-model)"));

        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn real_oalo_coord_up_runs_full_dag_worktrees_reviewer_and_merge() {
        let Ok(coord_bin) = resolve_coord_bin(None) else {
            // Skip cleanly on CI runners where `oalo coord install` hasn't been run.
            return;
        };

        let (root, oalo_home, repo) = init_harmony_test_repo("coord_up");
        let _guard = crate::llama::with_test_oalo_home(oalo_home);
        let repo_str = repo.to_string_lossy().to_string();

        // 1. Real `oalo-coord init`
        init_harmony(&repo_str).unwrap();

        // 2. Insert a real 2-stage DAG: read-only research -> scoped writer with verify gate
        let plan = json!({
            "design": "Research layout then create src/hello.txt via verified worker + critic review.",
            "tasks": [
                {
                    "slug": "audit-layout",
                    "title": "Audit repo layout",
                    "spec": "Read-only research before building.",
                    "writes": [],
                    "waits_on": []
                },
                {
                    "slug": "create-hello",
                    "title": "Create src/hello.txt",
                    "spec": "Create src/hello.txt with HARMONY_E2E_OK [verify: grep -q HARMONY_E2E_OK src/hello.txt]",
                    "writes": ["src/hello.txt"],
                    "waits_on": [1]
                }
            ]
        });
        insert_plan_into_board(&repo_str, &plan).unwrap();
        approve_harmony_plan(&repo_str).unwrap();

        // 3. Spin up local OpenAI mock server handling Research, Writer, AND Pre-Merge Critic Reviewer
        let models_seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let models_seen_bg = models_seen.clone();
        let reviewer_called = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let reviewer_called_bg = reviewer_called.clone();
        let (base_url, stop) = spawn_mock_openai_server(move |req| {
            if let Some(m) = req["model"].as_str() {
                models_seen_bg.lock().unwrap().push(m.to_string());
            }
            let msgs = req["messages"].as_array().cloned().unwrap_or_default();
            let sys = msgs.first().and_then(|m| m["content"].as_str()).unwrap_or("");
            let user = msgs.get(1).and_then(|m| m["content"].as_str()).unwrap_or("");
            let tool_msgs: Vec<&Value> = msgs.iter().filter(|m| m["role"] == "tool").collect();

            if sys.contains("READ-ONLY SEAT") && (user.contains("Adversarial Critic") || user.contains("request_changes")) {
                reviewer_called_bg.store(true, std::sync::atomic::Ordering::Relaxed);
                return json!({
                    "choices": [{
                        "message": {
                            "role": "assistant",
                            "content": "{\"verdict\": \"approve\", \"summary\": \"Clean scoped change verified.\", \"findings\": []}"
                        }
                    }]
                });
            }

            if sys.contains("READ-ONLY SEAT") {
                return json!({
                    "choices": [{
                        "message": {
                            "role": "assistant",
                            "content": "Audit complete: ready to create src/hello.txt."
                        }
                    }]
                });
            }

            // Writer task
            if tool_msgs.is_empty() {
                json!({
                    "choices": [{
                        "message": {
                            "role": "assistant",
                            "content": "",
                            "tool_calls": [{
                                "id": "call_create_hello",
                                "type": "function",
                                "function": {
                                    "name": "write_file",
                                    "arguments": json!({"path": "src/hello.txt", "content": "HARMONY_E2E_OK\n"}).to_string()
                                }
                            }]
                        }
                    }]
                })
            } else {
                json!({
                    "choices": [{
                        "message": {
                            "role": "assistant",
                            "content": "Created src/hello.txt with HARMONY_E2E_OK."
                        }
                    }]
                })
            }
        });

        // 4. Configure squad (local executor + local pre-merge reviewer) and sync coord.json
        let mut squad = HarmonySquadConfig::default();
        squad.executor = SquadMemberSpec {
            kind: "local".into(),
            provider: "oalo_runtime".into(),
            model: Some("mock-exec".into()),
            base_url: Some(base_url.clone()),
            skills: vec!["test-skill".into()],
        };
        squad.reviewer = SquadMemberSpec {
            kind: "local".into(),
            provider: "oalo_runtime".into(),
            model: Some("mock-critic".into()),
            base_url: Some(base_url.clone()),
            skills: vec![],
        };
        save_squad_config(squad).unwrap();
        let worker_script = write_squad_worker_script().unwrap();
        let harness_spec = format!("cmd:{}", worker_script.to_string_lossy());
        sync_coord_reviewer_config(&repo_str, Some(&harness_spec)).unwrap();

        // Assign a dedicated per-task model override to Task #2 so we verify multi-squad
        // routing across 3 distinct seats: default executor (Task #1), per-task override (Task #2),
        // and independent critic reviewer (pre-merge gate) — all 100% locally!
        let board_ids = read_harmony_board(&repo_str, false);
        set_task_model(
            &repo_str,
            board_ids.tasks[1].id,
            Some(format!("local|{base_url}|specialist-writer-model")),
        )
        .unwrap();

        // 5. Run REAL `oalo-coord up` with isolated local worktrees!
        let up_out = Command::new(&coord_bin)
            .args([
                "up",
                "--workers",
                "2",
                "--harness",
                &harness_spec,
                "--no-share",
            ])
            .current_dir(&repo)
            .env("PATH", augmented_path())
            .env("OALO_COORD_ROOT", &repo)
            .env("OALO_COORD_WORKTREES", "local")
            .env("OALO_SQUAD_CONFIG_PATH", squad_config_path())
            .output()
            .unwrap();

        let stdout = String::from_utf8_lossy(&up_out.stdout);
        let stderr = String::from_utf8_lossy(&up_out.stderr);
        assert!(
            up_out.status.success(),
            "oalo-coord up failed (code {:?}):\nSTDOUT:\n{stdout}\nSTDERR:\n{stderr}",
            up_out.status.code()
        );

        // 6. Verify real file merged onto `main`, board tasks done/merged, and reviewer ran!
        assert!(
            repo.join("src/hello.txt").is_file(),
            "src/hello.txt should be merged onto main!\nSTDOUT:\n{stdout}\nSTDERR:\n{stderr}"
        );
        assert_eq!(
            read_to_string(repo.join("src/hello.txt")).unwrap(),
            "HARMONY_E2E_OK\n"
        );
        assert!(
            reviewer_called.load(std::sync::atomic::Ordering::Relaxed),
            "Independent pre-merge critic reviewer should have been invoked"
        );
        let seen = models_seen.lock().unwrap();
        assert!(seen.iter().any(|m| m == "mock-exec"), "Task #1 should route to default executor: {seen:?}");
        assert!(seen.iter().any(|m| m == "specialist-writer-model"), "Task #2 should route to per-task specialist model: {seen:?}");
        assert!(seen.iter().any(|m| m == "mock-critic"), "Pre-merge review should route to independent reviewer: {seen:?}");

        let final_board = read_harmony_board(&repo_str, false);
        assert_eq!(final_board.tasks.len(), 2);
        assert_eq!(final_board.tasks[0].state, "done");
        assert_eq!(final_board.tasks[1].state, "done");
        assert_eq!(final_board.tasks[1].merge_state.as_deref(), Some("merged"));
        assert!(final_board.tasks[1].merge_commit.is_some());

        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        let _ = std::fs::remove_dir_all(&root);
    }
}
