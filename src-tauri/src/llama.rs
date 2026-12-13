use crate::providers::{augmented_path, find_binary};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{create_dir_all, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
pub struct ManagedLlamaStatus {
    pub running: bool,
    pub repo: Option<String>,
    pub quant: Option<String>,
    pub port: u16,
    pub base_url: Option<String>,
    pub pid: Option<u32>,
    pub log_path: String,
    pub ready: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BaseBridgeStatus {
    pub running: bool,
    pub pid: Option<u32>,
    pub log_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OaloRuntimeStatus {
    pub installed: bool,
    /// "oalo_managed" | "system_path" | "missing"
    pub source: String,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub models_dir: String,
    pub total_models_gb: f64,
    pub model_count: usize,
    pub platform_supported: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeInstallProgress {
    /// "fetching" | "downloading" | "extracting" | "verifying" | "done" | "error"
    pub stage: String,
    pub message: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalGgufModel {
    pub id: String,
    pub name: String,
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub size_gb: f64,
    /// "oalo_library" | "hf_cache"
    pub source: String,
    pub quant: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OllamaModelCandidate {
    pub name: String,
    pub tag: String,
    pub display_name: String,
    pub blob_path: String,
    pub size_bytes: u64,
    pub size_gb: f64,
    pub already_in_oalo: bool,
}

fn default_true() -> bool {
    true
}

pub fn recommended_default_ctx_size() -> u32 {
    let hw = crate::hardware::inspect_hardware();
    if hw.total_ram_gb >= 32.0 {
        // 0 tells llama-server to load the model's full native context window (with q8_0 KV cache)
        0
    } else if hw.total_ram_gb >= 16.0 {
        32768
    } else {
        16384
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LastLocalModel {
    /// "file" | "hf"
    pub kind: String,
    /// Full file path (for "file") or HuggingFace repo id (for "hf")
    pub target: String,
    pub display_name: String,
    pub quant: String,
    pub port: u16,
    pub ctx_size: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimePrefs {
    #[serde(default = "default_true")]
    pub auto_start_last: bool,
    /// Context size passed to `llama-server --ctx-size`. `0` = model's native max context.
    #[serde(default = "recommended_default_ctx_size")]
    pub default_ctx_size: u32,
    #[serde(default)]
    pub last_model: Option<LastLocalModel>,
}

impl Default for RuntimePrefs {
    fn default() -> Self {
        Self {
            auto_start_last: true,
            default_ctx_size: recommended_default_ctx_size(),
            last_model: None,
        }
    }
}

pub fn runtime_prefs_path() -> PathBuf {
    desktop_dir().join("runtime-prefs.json")
}

pub fn load_runtime_prefs() -> RuntimePrefs {
    let Ok(raw) = std::fs::read_to_string(runtime_prefs_path()) else {
        return RuntimePrefs::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_runtime_prefs(prefs: &RuntimePrefs) -> Result<(), String> {
    let body = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    std::fs::write(runtime_prefs_path(), body).map_err(|e| e.to_string())
}

fn record_last_local_model(entry: LastLocalModel) {
    let mut prefs = load_runtime_prefs();
    prefs.last_model = Some(entry);
    let _ = save_runtime_prefs(&prefs);
}

pub struct SidecarManager {
    pub llama: Mutex<Option<RunningLlama>>,
    pub bridge: Mutex<Option<Child>>,
}

pub struct RunningLlama {
    pub child: Child,
    pub repo: String,
    pub quant: String,
    pub port: u16,
}

impl Default for SidecarManager {
    fn default() -> Self {
        Self {
            llama: Mutex::new(None),
            bridge: Mutex::new(None),
        }
    }
}

#[cfg(test)]
thread_local! {
    static TEST_OALO_HOME: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub struct TestOaloHomeGuard;

#[cfg(test)]
impl Drop for TestOaloHomeGuard {
    fn drop(&mut self) {
        TEST_OALO_HOME.with(|c| *c.borrow_mut() = None);
    }
}

#[cfg(test)]
pub fn with_test_oalo_home(path: PathBuf) -> TestOaloHomeGuard {
    TEST_OALO_HOME.with(|c| *c.borrow_mut() = Some(path));
    TestOaloHomeGuard
}

pub fn oalo_home_dir() -> PathBuf {
    #[cfg(test)]
    if let Some(p) = TEST_OALO_HOME.with(|c| c.borrow().clone()) {
        return p;
    }
    std::env::var("OALO_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join(".oalo"))
}

pub fn desktop_dir() -> PathBuf {
    let dir = oalo_home_dir().join("desktop");
    let _ = create_dir_all(&dir);
    dir
}

pub fn oalo_bin_dir() -> PathBuf {
    let dir = oalo_home_dir().join("bin");
    let _ = create_dir_all(&dir);
    dir
}

pub fn oalo_runtime_dir() -> PathBuf {
    let dir = oalo_home_dir().join("runtime").join("llama");
    let _ = create_dir_all(&dir);
    dir
}

pub fn oalo_models_dir() -> PathBuf {
    let dir = oalo_home_dir().join("models");
    let _ = create_dir_all(&dir);
    dir
}

pub fn llama_log_path() -> PathBuf {
    desktop_dir().join("llama-server.log")
}

pub fn bridge_log_path() -> PathBuf {
    desktop_dir().join("oalo-serve.log")
}

fn llama_exe_name() -> &'static str {
    if cfg!(windows) {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

/// Prefer Oalo's self-managed `llama-server` in `~/.oalo/runtime/llama/`, falling back to
/// `~/.oalo/bin/llama-server` and finally system PATH (e.g. Homebrew).
pub fn resolve_llama_binary() -> Option<(String, &'static str)> {
    let exe = llama_exe_name();
    let managed = oalo_runtime_dir().join(exe);
    if managed.is_file() {
        return Some((managed.to_string_lossy().to_string(), "oalo_managed"));
    }
    let bin_managed = oalo_bin_dir().join(exe);
    if bin_managed.is_file() {
        return Some((bin_managed.to_string_lossy().to_string(), "oalo_managed"));
    }
    find_binary("llama-server").map(|p| (p, "system_path"))
}

fn platform_asset_suffix(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("macos", "aarch64") => Some("-bin-macos-arm64.tar.gz"),
        ("macos", "x86_64") => Some("-bin-macos-x64.tar.gz"),
        ("linux", "x86_64") => Some("-bin-ubuntu-x64.tar.gz"),
        ("linux", "aarch64") => Some("-bin-ubuntu-arm64.tar.gz"),
        ("windows", "x86_64") => Some("-bin-win-cpu-x64.zip"),
        ("windows", "aarch64") => Some("-bin-win-cpu-arm64.zip"),
        _ => None,
    }
}

fn pick_release_asset(releases: &[Value], suffix: &str) -> Option<(String, String, String)> {
    for rel in releases {
        if rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        let tag = rel
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) else {
            continue;
        };
        for asset in assets {
            let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name.starts_with("llama-") && name.ends_with(suffix) {
                if let Some(url) = asset
                    .get("browser_download_url")
                    .and_then(|v| v.as_str())
                {
                    return Some((tag, name.to_string(), url.to_string()));
                }
            }
        }
    }
    None
}

fn read_binary_version(bin: &str) -> Option<String> {
    let version_file = oalo_runtime_dir().join("VERSION");
    if bin.starts_with(&oalo_runtime_dir().to_string_lossy().to_string()) {
        if let Ok(v) = std::fs::read_to_string(&version_file) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    let out = Command::new(bin)
        .arg("--version")
        .env("PATH", augmented_path())
        .output()
        .ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    for line in combined.lines() {
        let t = line.trim();
        if t.to_lowercase().contains("version:") {
            return Some(t.to_string());
        }
    }
    combined
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|s| s.chars().take(64).collect())
}

pub fn inspect_runtime_status() -> OaloRuntimeStatus {
    let models_dir = oalo_models_dir();
    let local_models = list_local_models();
    let total_bytes: u64 = local_models.iter().map(|m| m.size_bytes).sum();
    let total_models_gb = ((total_bytes as f64 / (1024.0 * 1024.0 * 1024.0)) * 100.0).round() / 100.0;
    let platform_supported =
        platform_asset_suffix(std::env::consts::OS, std::env::consts::ARCH).is_some();

    match resolve_llama_binary() {
        Some((bin, source)) => {
            let version = read_binary_version(&bin);
            OaloRuntimeStatus {
                installed: true,
                source: source.to_string(),
                binary_path: Some(bin),
                version,
                models_dir: models_dir.to_string_lossy().to_string(),
                total_models_gb,
                model_count: local_models.len(),
                platform_supported,
            }
        }
        None => OaloRuntimeStatus {
            installed: false,
            source: "missing".to_string(),
            binary_path: None,
            version: None,
            models_dir: models_dir.to_string_lossy().to_string(),
            total_models_gb,
            model_count: local_models.len(),
            platform_supported,
        },
    }
}

fn emit_install_progress(
    app: &AppHandle,
    stage: &str,
    message: impl Into<String>,
    downloaded_bytes: u64,
    total_bytes: u64,
    done: bool,
    error: Option<String>,
) {
    let percent = if total_bytes > 0 {
        ((downloaded_bytes as f64 / total_bytes as f64) * 100.0).clamp(0.0, 100.0) as u8
    } else if done && error.is_none() {
        100
    } else {
        0
    };
    let _ = app.emit(
        "runtime:install_progress",
        RuntimeInstallProgress {
            stage: stage.to_string(),
            message: message.into(),
            downloaded_bytes,
            total_bytes,
            percent,
            done,
            error,
        },
    );
}

fn find_extracted_server_dir(root: &Path, exe_name: &str) -> Option<PathBuf> {
    let direct = root.join(exe_name);
    if direct.is_file() {
        return Some(root.to_path_buf());
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return None;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_extracted_server_dir(&path, exe_name) {
                return Some(found);
            }
        }
    }
    None
}

/// Download & install official `llama.cpp` `llama-server` (+ sibling Metal/dylibs) into
/// `~/.oalo/runtime/llama/` and symlink `~/.oalo/bin/llama-server` so Oalo runs 100% standalone
/// with zero Ollama and zero Homebrew dependencies.
pub async fn install_oalo_runtime(app: AppHandle) -> Result<OaloRuntimeStatus, String> {
    let suffix = platform_asset_suffix(std::env::consts::OS, std::env::consts::ARCH).ok_or_else(
        || {
            format!(
                "No prebuilt Oalo runtime archive available for {}/{}",
                std::env::consts::OS,
                std::env::consts::ARCH
            )
        },
    )?;

    emit_install_progress(
        &app,
        "fetching",
        "Checking latest official llama.cpp release…",
        0,
        0,
        false,
        None,
    );

    let client = reqwest::Client::builder()
        .user_agent("oalo-desktop/0.1")
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let releases: Vec<Value> = client
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=12")
        .send()
        .await
        .map_err(|e| {
            let msg = format!("Could not query GitHub releases: {e}");
            emit_install_progress(&app, "error", &msg, 0, 0, true, Some(msg.clone()));
            msg
        })?
        .error_for_status()
        .map_err(|e| {
            let msg = format!("GitHub releases HTTP error: {e}");
            emit_install_progress(&app, "error", &msg, 0, 0, true, Some(msg.clone()));
            msg
        })?
        .json()
        .await
        .map_err(|e| {
            let msg = format!("Invalid GitHub releases JSON: {e}");
            emit_install_progress(&app, "error", &msg, 0, 0, true, Some(msg.clone()));
            msg
        })?;

    let (tag, asset_name, download_url) = pick_release_asset(&releases, suffix).ok_or_else(|| {
        let msg = format!("No matching llama.cpp binary asset ending with `{suffix}` found in recent releases.");
        emit_install_progress(&app, "error", &msg, 0, 0, true, Some(msg.clone()));
        msg
    })?;

    let runtime_root = oalo_home_dir().join("runtime");
    let _ = create_dir_all(&runtime_root);
    let archive_path = runtime_root.join(&asset_name);
    let staging_dir = runtime_root.join(format!("staging-{}", uuid::Uuid::new_v4()));
    let _ = create_dir_all(&staging_dir);

    emit_install_progress(
        &app,
        "downloading",
        format!("Downloading {asset_name} ({tag})…"),
        0,
        0,
        false,
        None,
    );

    let resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| {
            let msg = format!("Download failed: {e}");
            emit_install_progress(&app, "error", &msg, 0, 0, true, Some(msg.clone()));
            msg
        })?
        .error_for_status()
        .map_err(|e| {
            let msg = format!("Download HTTP error: {e}");
            emit_install_progress(&app, "error", &msg, 0, 0, true, Some(msg.clone()));
            msg
        })?;

    let total_bytes = resp.content_length().unwrap_or(0);
    let mut out_file = File::create(&archive_path).map_err(|e| {
        let msg = format!("Could not create download file: {e}");
        emit_install_progress(&app, "error", &msg, 0, 0, true, Some(msg.clone()));
        msg
    })?;

    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| {
            let _ = std::fs::remove_file(&archive_path);
            let _ = std::fs::remove_dir_all(&staging_dir);
            let msg = format!("Download interrupted: {e}");
            emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
            msg
        })?;
        out_file.write_all(&bytes).map_err(|e| {
            let msg = format!("Disk write error: {e}");
            emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
            msg
        })?;
        downloaded += bytes.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(140) {
            let mb_done = downloaded as f64 / (1024.0 * 1024.0);
            let mb_tot = total_bytes as f64 / (1024.0 * 1024.0);
            let msg = if total_bytes > 0 {
                format!("Downloading {asset_name} — {mb_done:.1} / {mb_tot:.1} MB")
            } else {
                format!("Downloading {asset_name} — {mb_done:.1} MB")
            };
            emit_install_progress(&app, "downloading", msg, downloaded, total_bytes, false, None);
            last_emit = Instant::now();
        }
    }
    drop(out_file);

    emit_install_progress(
        &app,
        "extracting",
        format!("Extracting {asset_name} into ~/.oalo/runtime/llama…"),
        downloaded,
        total_bytes,
        false,
        None,
    );

    let extract_status = if asset_name.ends_with(".tar.gz") {
        Command::new("tar")
            .args([
                "-xzf",
                &archive_path.to_string_lossy(),
                "-C",
                &staging_dir.to_string_lossy(),
            ])
            .output()
    } else {
        #[cfg(windows)]
        {
            Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    &format!(
                        "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                        archive_path.to_string_lossy().replace('\'', "''"),
                        staging_dir.to_string_lossy().replace('\'', "''")
                    ),
                ])
                .output()
        }
        #[cfg(not(windows))]
        {
            Command::new("unzip")
                .args([
                    "-o",
                    &archive_path.to_string_lossy(),
                    "-d",
                    &staging_dir.to_string_lossy(),
                ])
                .output()
        }
    };

    let _ = std::fs::remove_file(&archive_path);

    let extract_out = extract_status.map_err(|e| {
        let _ = std::fs::remove_dir_all(&staging_dir);
        let msg = format!("Failed launching extractor: {e}");
        emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
        msg
    })?;
    if !extract_out.status.success() {
        let _ = std::fs::remove_dir_all(&staging_dir);
        let msg = format!(
            "Archive extraction failed: {}",
            String::from_utf8_lossy(&extract_out.stderr).trim()
        );
        emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
        return Err(msg);
    }

    let exe_name = llama_exe_name();
    let Some(extracted_bin_dir) = find_extracted_server_dir(&staging_dir, exe_name) else {
        let _ = std::fs::remove_dir_all(&staging_dir);
        let msg = format!("Downloaded archive did not contain `{exe_name}`.");
        emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
        return Err(msg);
    };

    let target_dir = oalo_runtime_dir();
    let backup_dir = runtime_root.join(format!("llama-prev-{}", uuid::Uuid::new_v4()));
    if target_dir.exists() {
        let _ = std::fs::rename(&target_dir, &backup_dir);
    }

    if let Err(e) = std::fs::rename(&extracted_bin_dir, &target_dir) {
        // Restore backup on failure
        if backup_dir.exists() {
            let _ = std::fs::rename(&backup_dir, &target_dir);
        }
        let _ = std::fs::remove_dir_all(&staging_dir);
        let msg = format!("Could not move extracted runtime into place: {e}");
        emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
        return Err(msg);
    }
    let _ = std::fs::remove_dir_all(&backup_dir);
    let _ = std::fs::remove_dir_all(&staging_dir);

    let installed_bin = target_dir.join(exe_name);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&installed_bin, std::fs::Permissions::from_mode(0o755));
        if cfg!(target_os = "macos") {
            let _ = Command::new("xattr")
                .args(["-dr", "com.apple.quarantine", &target_dir.to_string_lossy()])
                .output();
        }
        let bin_link = oalo_bin_dir().join(exe_name);
        let _ = std::fs::remove_file(&bin_link);
        let _ = std::os::unix::fs::symlink(&installed_bin, &bin_link);
    }

    let _ = std::fs::write(target_dir.join("VERSION"), format!("{tag}\n"));

    emit_install_progress(
        &app,
        "verifying",
        "Verifying Oalo native llama-server binary…",
        downloaded,
        total_bytes,
        false,
        None,
    );

    let verify = Command::new(&installed_bin)
        .arg("--version")
        .env("PATH", augmented_path())
        .output();
    match verify {
        Ok(out) if out.status.success() => {}
        Ok(out) => {
            let err_txt = String::from_utf8_lossy(&out.stderr);
            let msg = format!("Installed llama-server failed self-check: {}", err_txt.trim());
            emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
            return Err(msg);
        }
        Err(e) => {
            let msg = format!("Could not execute installed llama-server: {e}");
            emit_install_progress(&app, "error", &msg, downloaded, total_bytes, true, Some(msg.clone()));
            return Err(msg);
        }
    }

    let status = inspect_runtime_status();
    emit_install_progress(
        &app,
        "done",
        format!("Oalo Runtime ready ({tag}) — zero Ollama or Homebrew needed."),
        downloaded,
        total_bytes,
        true,
        None,
    );
    Ok(status)
}

// ── Local Model Library (~/.oalo/models/) & Ollama Importer ──────────────────

fn infer_quant_from_filename(name: &str) -> Option<String> {
    let stem = name.strip_suffix(".gguf").unwrap_or(name);
    for token in stem.rsplit(|c| c == '-' || c == '.' || c == '_') {
        let up = token.to_uppercase();
        if (up.starts_with('Q') || up.starts_with("IQ") || up == "F16" || up == "BF16")
            && up.len() >= 2
            && up.len() <= 10
            && up.chars().any(|c| c.is_ascii_digit())
        {
            return Some(up);
        }
    }
    None
}

fn friendly_name_from_gguf(filename: &str) -> String {
    let stem = filename.strip_suffix(".gguf").unwrap_or(filename);
    // llama.cpp HF cache uses `org_repo_file.gguf`
    if let Some(last_underscore) = stem.rfind('_') {
        let tail = &stem[last_underscore + 1..];
        if tail.len() >= 4 {
            return tail.to_string();
        }
    }
    stem.to_string()
}

pub fn sanitize_model_filename(display_name: &str) -> String {
    let mut out = String::new();
    for ch in display_name.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            out.push(ch);
        } else if ch == ':' || ch == '/' || ch == ' ' {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches(|c| c == '-' || c == '.').to_string();
    let base = if trimmed.is_empty() {
        "oalo-model".to_string()
    } else {
        trimmed
    };
    if base.to_lowercase().ends_with(".gguf") {
        base
    } else {
        format!("{base}.gguf")
    }
}

fn collect_gguf_files_in_dir(dir: &Path, depth: usize, out: &mut Vec<LocalGgufModel>) {
    if depth > 2 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_gguf_files_in_dir(&path, depth + 1, out);
            continue;
        }
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let lower = fname.to_lowercase();
        if !lower.ends_with(".gguf") || lower.contains("mmproj") {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if meta.len() < 1024 * 1024 {
            // Skip tiny stub/corrupt files
            continue;
        }
        let size_bytes = meta.len();
        let size_gb = ((size_bytes as f64 / (1024.0 * 1024.0 * 1024.0)) * 100.0).round() / 100.0;
        let source = if fname.contains('_') && fname.matches('_').count() >= 2 {
            "hf_cache"
        } else {
            "oalo_library"
        };
        let path_str = path.to_string_lossy().to_string();
        out.push(LocalGgufModel {
            id: path_str.clone(),
            name: friendly_name_from_gguf(fname),
            filename: fname.to_string(),
            path: path_str,
            size_bytes,
            size_gb,
            source: source.to_string(),
            quant: infer_quant_from_filename(fname),
        });
    }
}

pub fn list_local_models() -> Vec<LocalGgufModel> {
    let mut models = Vec::new();
    collect_gguf_files_in_dir(&oalo_models_dir(), 0, &mut models);
    models.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name)));
    models
}

pub fn delete_local_model_in_dir(models_root: &Path, path_str: &str) -> Result<(), String> {
    let root_canon = models_root
        .canonicalize()
        .map_err(|e| format!("Could not resolve Oalo models dir: {e}"))?;
    let target = PathBuf::from(path_str);
    let target_canon = target
        .canonicalize()
        .map_err(|e| format!("Model file not found: {e}"))?;
    if !target_canon.starts_with(&root_canon) || target_canon == root_canon {
        return Err("Refusing to delete file outside ~/.oalo/models/".to_string());
    }
    let ext_ok = target_canon
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("gguf"))
        .unwrap_or(false);
    if !ext_ok {
        return Err("Refusing to delete non-.gguf file".to_string());
    }
    std::fs::remove_file(&target_canon).map_err(|e| format!("Failed deleting model: {e}"))
}

pub fn delete_local_model(path_str: &str) -> Result<(), String> {
    delete_local_model_in_dir(&oalo_models_dir(), path_str)
}

fn ollama_models_root() -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("OLLAMA_MODELS") {
        let p = PathBuf::from(env_dir);
        if p.is_dir() {
            return Some(p);
        }
    }
    let default_dir = dirs::home_dir()?.join(".ollama").join("models");
    if default_dir.is_dir() {
        return Some(default_dir);
    }
    None
}

fn scan_ollama_manifests_recursive(
    manifests_root: &Path,
    current: &Path,
    blobs_dir: &Path,
    oalo_models_dir: &Path,
    out: &mut Vec<OllamaModelCandidate>,
) {
    let Ok(entries) = std::fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            scan_ollama_manifests_recursive(manifests_root, &path, blobs_dir, oalo_models_dir, out);
            continue;
        }
        if !path.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(layers) = val.get("layers").and_then(|v| v.as_array()) else {
            continue;
        };
        let model_layer = layers.iter().find(|l| {
            l.get("mediaType")
                .and_then(|v| v.as_str())
                .map(|m| m == "application/vnd.ollama.image.model")
                .unwrap_or(false)
        });
        let Some(layer) = model_layer else {
            continue;
        };
        let Some(digest) = layer.get("digest").and_then(|v| v.as_str()) else {
            continue;
        };
        let blob_name = digest.replace(':', "-");
        let blob_path = blobs_dir.join(&blob_name);
        if !blob_path.is_file() {
            continue;
        }
        let size_bytes = std::fs::metadata(&blob_path)
            .map(|m| m.len())
            .unwrap_or_else(|_| layer.get("size").and_then(|v| v.as_u64()).unwrap_or(0));
        let size_gb = ((size_bytes as f64 / (1024.0 * 1024.0 * 1024.0)) * 100.0).round() / 100.0;

        // Relative path is `<registry>/<namespace>/<model>/<tag>`
        let rel = path.strip_prefix(manifests_root).unwrap_or(&path);
        let comps: Vec<String> = rel
            .components()
            .filter_map(|c| c.as_os_str().to_str().map(String::from))
            .collect();
        let (name, tag) = if comps.len() >= 2 {
            let tag = comps.last().cloned().unwrap_or_else(|| "latest".into());
            let model = comps[comps.len() - 2].clone();
            let ns = if comps.len() >= 3 && comps[comps.len() - 3] != "library" {
                format!("{}/", comps[comps.len() - 3])
            } else {
                String::new()
            };
            (format!("{ns}{model}"), tag)
        } else {
            (
                path.file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("ollama-model")
                    .to_string(),
                "latest".to_string(),
            )
        };
        let display_name = if tag == "latest" {
            name.clone()
        } else {
            format!("{name}:{tag}")
        };
        let expected_dest = oalo_models_dir.join(sanitize_model_filename(&display_name));
        out.push(OllamaModelCandidate {
            name,
            tag,
            display_name,
            blob_path: blob_path.to_string_lossy().to_string(),
            size_bytes,
            size_gb,
            already_in_oalo: expected_dest.is_file(),
        });
    }
}

pub fn scan_ollama_models_in(ollama_root: &Path, target_models_dir: &Path) -> Vec<OllamaModelCandidate> {
    let manifests = ollama_root.join("manifests");
    let blobs = ollama_root.join("blobs");
    if !manifests.is_dir() || !blobs.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    scan_ollama_manifests_recursive(&manifests, &manifests, &blobs, target_models_dir, &mut out);
    out.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    out
}

pub fn scan_ollama_models() -> Vec<OllamaModelCandidate> {
    let Some(root) = ollama_models_root() else {
        return Vec::new();
    };
    scan_ollama_models_in(&root, &oalo_models_dir())
}

pub fn import_ollama_model_between(
    ollama_root: &Path,
    target_models_dir: &Path,
    display_name: &str,
    blob_path_str: &str,
    move_file: bool,
) -> Result<LocalGgufModel, String> {
    let blobs_canon = ollama_root
        .join("blobs")
        .canonicalize()
        .map_err(|e| format!("Ollama blobs dir not accessible: {e}"))?;
    let blob_canon = PathBuf::from(blob_path_str)
        .canonicalize()
        .map_err(|e| format!("Ollama blob not found: {e}"))?;
    if !blob_canon.starts_with(&blobs_canon) {
        return Err("Refusing to import blob outside Ollama's blobs directory".to_string());
    }

    // Verify GGUF magic header ("GGUF")
    let mut header = [0u8; 4];
    {
        let mut f = File::open(&blob_canon).map_err(|e| format!("Could not read blob: {e}"))?;
        f.read_exact(&mut header)
            .map_err(|e| format!("Could not read GGUF header: {e}"))?;
    }
    if &header != b"GGUF" {
        return Err("Selected Ollama blob is not a valid GGUF file (missing GGUF magic header).".to_string());
    }

    let _ = create_dir_all(target_models_dir);
    let filename = sanitize_model_filename(display_name);
    let dest = target_models_dir.join(&filename);

    if move_file {
        if std::fs::rename(&blob_canon, &dest).is_err() {
            std::fs::copy(&blob_canon, &dest)
                .map_err(|e| format!("Could not copy Ollama model to Oalo: {e}"))?;
            let _ = std::fs::remove_file(&blob_canon);
        }
    } else {
        std::fs::copy(&blob_canon, &dest)
            .map_err(|e| format!("Could not copy Ollama model to Oalo: {e}"))?;
    }

    let size_bytes = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    let size_gb = ((size_bytes as f64 / (1024.0 * 1024.0 * 1024.0)) * 100.0).round() / 100.0;
    let dest_str = dest.to_string_lossy().to_string();

    Ok(LocalGgufModel {
        id: dest_str.clone(),
        name: display_name.to_string(),
        filename: filename.clone(),
        path: dest_str,
        size_bytes,
        size_gb,
        source: "oalo_library".to_string(),
        quant: infer_quant_from_filename(&filename),
    })
}

pub fn import_ollama_model(
    display_name: String,
    blob_path: String,
    move_file: bool,
) -> Result<LocalGgufModel, String> {
    let root = ollama_models_root()
        .ok_or_else(|| "Ollama models directory (~/.ollama/models) not found.".to_string())?;
    import_ollama_model_between(&root, &oalo_models_dir(), &display_name, &blob_path, move_file)
}

// ── Managed Sidecars (llama-server & oalo serve) ─────────────────────────────

fn detect_flash_attn_args(bin: &str) -> Vec<&'static str> {
    if let Ok(out) = Command::new(bin)
        .arg("--help")
        .env("PATH", augmented_path())
        .output()
    {
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if text.contains("--flash-attn [on|off") || text.contains("--flash-attn on|off") {
            return vec!["--flash-attn", "on"];
        }
    }
    vec!["-fa"]
}

fn llama_pid_path() -> PathBuf {
    desktop_dir().join("llama-server.pid")
}

/// Reap an orphaned `llama-server` left behind by a prior crash or Cmd+Q before v0.1.2,
/// verifying the process is actually `llama-server` so we never touch an unrelated PID.
fn reap_stale_llama_pid() {
    let pid_file = llama_pid_path();
    let Ok(raw) = std::fs::read_to_string(&pid_file) else {
        return;
    };
    let _ = std::fs::remove_file(&pid_file);
    let Ok(pid) = raw.trim().parse::<u32>() else {
        return;
    };
    #[cfg(unix)]
    {
        if let Ok(out) = Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "args="])
            .output()
        {
            let cmdline = String::from_utf8_lossy(&out.stdout).to_lowercase();
            if cmdline.contains("llama-server") {
                let _ = Command::new("kill")
                    .args(["-TERM", &pid.to_string()])
                    .output();
                std::thread::sleep(Duration::from_millis(250));
            }
        }
    }
}

/// Ensure we bind an available localhost port, scanning `preferred..preferred+20` if
/// another service already occupies `preferred` (e.g. a user dev server on :8080).
fn pick_available_port(preferred: u16) -> u16 {
    for candidate in preferred..=preferred.saturating_add(20) {
        if std::net::TcpListener::bind(("127.0.0.1", candidate)).is_ok() {
            return candidate;
        }
    }
    preferred
}

impl SidecarManager {
    fn spawn_llama_process(
        &self,
        extra_args: Vec<String>,
        display_repo: String,
        display_quant: String,
        port: u16,
        ctx_size: u32,
    ) -> Result<ManagedLlamaStatus, String> {
        let (bin, _source) = resolve_llama_binary().ok_or_else(|| {
            "Oalo Runtime (llama-server) is not installed yet. Click 'Install Oalo Runtime' in the Models tab to download it automatically.".to_string()
        })?;

        self.stop_llama();
        reap_stale_llama_pid();
        let port = pick_available_port(port);

        let log_path = llama_log_path();
        let mut log_file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("Could not open log file: {e}"))?;

        let _ = writeln!(
            log_file,
            "\n=== Oalo Runtime ({display_repo}) on 127.0.0.1:{port} via {bin} ==="
        );
        let log_err = log_file
            .try_clone()
            .map_err(|e| format!("Could not clone log handle: {e}"))?;

        let mut args = extra_args;
        args.extend([
            "--host".into(),
            "127.0.0.1".into(),
            "--port".into(),
            port.to_string(),
            "--ctx-size".into(),
            ctx_size.to_string(),
            // Quantized KV cache (q8_0) halves context RAM with negligible quality loss so
            // full native context windows fit comfortably in unified memory.
            "-ctk".into(),
            "q8_0".into(),
            "-ctv".into(),
            "q8_0".into(),
        ]);
        for fa in detect_flash_attn_args(&bin) {
            args.push(fa.to_string());
        }

        let models_cache = oalo_models_dir();
        let mut cmd = Command::new(&bin);
        cmd.args(&args)
            .env("PATH", augmented_path())
            .env("LLAMA_CACHE", &models_cache)
            .stdin(Stdio::null())
            .stdout(Stdio::from(log_file))
            .stderr(Stdio::from(log_err));

        if let Some(parent) = Path::new(&bin).parent() {
            if cfg!(target_os = "macos") {
                cmd.env("DYLD_LIBRARY_PATH", parent);
            } else if cfg!(target_os = "linux") {
                cmd.env("LD_LIBRARY_PATH", parent);
            }
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn llama-server: {e}"))?;

        let pid = child.id();
        let _ = std::fs::write(llama_pid_path(), pid.to_string());
        let mut guard = self.llama.lock().map_err(|_| "Mutex poisoned".to_string())?;
        *guard = Some(RunningLlama {
            child,
            repo: display_repo.clone(),
            quant: display_quant.clone(),
            port,
        });

        Ok(ManagedLlamaStatus {
            running: true,
            repo: Some(display_repo),
            quant: Some(display_quant),
            port,
            base_url: Some(format!("http://127.0.0.1:{port}/v1")),
            pid: Some(pid),
            log_path: log_path.to_string_lossy().to_string(),
            ready: false,
        })
    }

    pub fn start_llama(
        &self,
        repo: String,
        quant: String,
        port: u16,
        ctx_size: u32,
    ) -> Result<ManagedLlamaStatus, String> {
        let hf_arg = if quant.trim().is_empty() {
            repo.clone()
        } else {
            format!("{}:{}", repo.trim(), quant.trim())
        };
        let status = self.spawn_llama_process(
            vec!["-hf".into(), hf_arg],
            repo.clone(),
            quant.clone(),
            port,
            ctx_size,
        )?;
        record_last_local_model(LastLocalModel {
            kind: "hf".into(),
            target: repo.clone(),
            display_name: repo,
            quant,
            port,
            ctx_size,
        });
        Ok(status)
    }

    pub fn start_llama_file(
        &self,
        model_path: String,
        display_name: Option<String>,
        port: u16,
        ctx_size: u32,
    ) -> Result<ManagedLlamaStatus, String> {
        let path = PathBuf::from(&model_path);
        if !path.is_file() {
            return Err(format!("Local GGUF model not found: {model_path}"));
        }
        let fname = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("local.gguf")
            .to_string();
        let alias = display_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| friendly_name_from_gguf(&fname));
        let quant = infer_quant_from_filename(&fname).unwrap_or_else(|| "GGUF".to_string());

        let status = self.spawn_llama_process(
            vec![
                "-m".into(),
                model_path.clone(),
                "--alias".into(),
                alias.clone(),
            ],
            alias.clone(),
            quant.clone(),
            port,
            ctx_size,
        )?;
        record_last_local_model(LastLocalModel {
            kind: "file".into(),
            target: model_path,
            display_name: alias,
            quant,
            port,
            ctx_size,
        });
        Ok(status)
    }

    /// Warm-start the user's last local model (or sole model in `~/.oalo/models/`) on app launch
    /// when `auto_start_last` is enabled and `llama-server` isn't already running.
    pub fn maybe_auto_start_last(&self) -> Option<ManagedLlamaStatus> {
        let cur = self.llama_status_sync();
        if cur.running {
            return Some(cur);
        }
        if resolve_llama_binary().is_none() {
            return None;
        }
        let prefs = load_runtime_prefs();
        if !prefs.auto_start_last {
            return None;
        }
        if let Some(last) = prefs.last_model {
            let effective_ctx = if prefs.default_ctx_size == 0 {
                0
            } else {
                prefs.default_ctx_size
            };
            if last.kind == "file" && Path::new(&last.target).is_file() {
                return self
                    .start_llama_file(
                        last.target,
                        Some(last.display_name),
                        last.port,
                        effective_ctx,
                    )
                    .ok();
            }
            if last.kind == "hf" && !last.target.trim().is_empty() {
                return self
                    .start_llama(last.target, last.quant, last.port, effective_ctx)
                    .ok();
            }
        }
        // Fallback: if the user already has a GGUF in ~/.oalo/models/ (e.g. just migrated from Ollama),
        // warm-start the first one automatically so Chat is ready out of the box.
        let locals = list_local_models();
        if let Some(first) = locals.first() {
            return self
                .start_llama_file(
                    first.path.clone(),
                    Some(first.name.clone()),
                    8080,
                    prefs.default_ctx_size,
                )
                .ok();
        }
        None
    }

    pub fn stop_llama(&self) {
        if let Ok(mut guard) = self.llama.lock() {
            if let Some(mut running) = guard.take() {
                let _ = running.child.kill();
                let _ = running.child.wait();
            }
        }
        let _ = std::fs::remove_file(llama_pid_path());
    }

    pub fn llama_status_sync(&self) -> ManagedLlamaStatus {
        let log_path = llama_log_path().to_string_lossy().to_string();
        if let Ok(mut guard) = self.llama.lock() {
            if let Some(running) = guard.as_mut() {
                match running.child.try_wait() {
                    Ok(Some(_)) => {
                        *guard = None;
                    }
                    Ok(None) => {
                        return ManagedLlamaStatus {
                            running: true,
                            repo: Some(running.repo.clone()),
                            quant: Some(running.quant.clone()),
                            port: running.port,
                            base_url: Some(format!("http://127.0.0.1:{}/v1", running.port)),
                            pid: Some(running.child.id()),
                            log_path,
                            ready: false,
                        };
                    }
                    Err(_) => {}
                }
            }
        }
        ManagedLlamaStatus {
            running: false,
            repo: None,
            quant: None,
            port: 8080,
            base_url: None,
            pid: None,
            log_path,
            ready: false,
        }
    }

    pub fn start_bridge(&self, server_url: Option<String>) -> Result<BaseBridgeStatus, String> {
        let bin = find_binary("oalo").ok_or_else(|| {
            "Oalo CLI not found. Install with `npm install -g @oalo-ai/cli` and run `oalo login`.".to_string()
        })?;
        self.stop_bridge();

        let normalized_url = server_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.trim_end_matches('/').to_string());

        let log_path = bridge_log_path();
        let mut log_file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("Could not open bridge log: {e}"))?;
        let _ = writeln!(log_file, "\n=== Oalo Base Bridge (`oalo serve`) ===");

        // 1. Find an existing machine config in ~/.oalo/serve/*.json for this Base,
        //    or auto-provision one via `oalo machines add` so the user doesn't have
        //    to run manual terminal setup first.
        let machine_name = match find_machine_for_url(normalized_url.as_deref()) {
            Some(name) => name,
            None => {
                let target_url = normalized_url.as_deref().ok_or_else(|| {
                    "No Base selected and no local machine configured. Sign in to a Base first."
                        .to_string()
                })?;
                let new_name = default_desktop_machine_name();
                let _ = writeln!(
                    log_file,
                    "Provisioning local machine `{new_name}` for {target_url}..."
                );
                let out = Command::new(&bin)
                    .args(["machines", "add", &new_name, "--server", target_url])
                    .env("PATH", augmented_path())
                    .output()
                    .map_err(|e| format!("Failed to run `oalo machines add`: {e}"))?;
                let _ = log_file.write_all(&out.stdout);
                let _ = log_file.write_all(&out.stderr);
                if !out.status.success() {
                    let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    let out_s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let detail = if !msg.is_empty() { msg } else { out_s };
                    return Err(format!(
                        "Could not register this machine with your Base: {detail}"
                    ));
                }
                new_name
            }
        };

        // 2. If Oalo Desktop's built-in llama-server is running, automatically register
        //    or refresh its loaded model on this machine so Base bots can route to it.
        let llama_st = self.llama_status_sync();
        if llama_st.running {
            if let Some(base_url) = llama_st.base_url.as_deref() {
                let _ = writeln!(
                    log_file,
                    "Registering Oalo Desktop local runtime ({base_url}) on machine `{machine_name}`..."
                );
                let out = Command::new(&bin)
                    .args([
                        "serve",
                        "add",
                        "model",
                        "oalo_desktop",
                        "--machine",
                        &machine_name,
                        "--base-url",
                        base_url,
                        "--server",
                        "openai",
                    ])
                    .env("PATH", augmented_path())
                    .output();
                if let Ok(o) = out {
                    let _ = log_file.write_all(&o.stdout);
                    let _ = log_file.write_all(&o.stderr);
                }
            }
        }

        let log_err = log_file
            .try_clone()
            .map_err(|e| format!("Could not clone bridge log handle: {e}"))?;

        // 3. Start `oalo serve --machine <machine_name>` over one outbound connection.
        let mut cmd = Command::new(&bin);
        cmd.args(["serve", "--machine", &machine_name]);
        let child = cmd
            .env("PATH", augmented_path())
            .stdin(Stdio::null())
            .stdout(Stdio::from(log_file))
            .stderr(Stdio::from(log_err))
            .spawn()
            .map_err(|e| format!("Failed to spawn `oalo serve`: {e}"))?;

        let pid = child.id();
        let mut guard = self.bridge.lock().map_err(|_| "Mutex poisoned".to_string())?;
        *guard = Some(child);

        Ok(BaseBridgeStatus {
            running: true,
            pid: Some(pid),
            log_path: log_path.to_string_lossy().to_string(),
        })
    }

    pub fn stop_bridge(&self) {
        if let Ok(mut guard) = self.bridge.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    pub fn bridge_status(&self) -> BaseBridgeStatus {
        let log_path = bridge_log_path().to_string_lossy().to_string();
        if let Ok(mut guard) = self.bridge.lock() {
            if let Some(child) = guard.as_mut() {
                match child.try_wait() {
                    Ok(Some(_)) => {
                        *guard = None;
                    }
                    Ok(None) => {
                        return BaseBridgeStatus {
                            running: true,
                            pid: Some(child.id()),
                            log_path,
                        };
                    }
                    Err(_) => {}
                }
            }
        }
        BaseBridgeStatus {
            running: false,
            pid: None,
            log_path,
        }
    }

    pub fn shutdown_all(&self) {
        self.stop_llama();
        self.stop_bridge();
    }
}

fn oalo_serve_dir() -> PathBuf {
    let base = std::env::var("OALO_HOME")
        .ok()
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join(".oalo").join("serve")
}

fn find_machine_for_url(server_url: Option<&str>) -> Option<String> {
    find_machine_for_url_in(&oalo_serve_dir(), server_url)
}

fn find_machine_for_url_in(serve_dir: &Path, server_url: Option<&str>) -> Option<String> {
    let target = server_url.map(|u| u.trim_end_matches('/').to_lowercase());
    let mut entries: Vec<(String, Option<String>)> = Vec::new();
    let rd = std::fs::read_dir(serve_dir).ok()?;
    for entry in rd.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let stem = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => continue,
        };
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if val.get("token").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
            continue;
        }
        let name = val
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&stem)
            .to_string();
        let url = val
            .get("url")
            .and_then(|v| v.as_str())
            .map(|u| u.trim_end_matches('/').to_lowercase());
        entries.push((name, url));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    if let Some(t) = target {
        if let Some((name, _)) = entries.iter().find(|(_, u)| u.as_deref() == Some(t.as_str())) {
            return Some(name.clone());
        }
        None
    } else if entries.len() == 1 {
        Some(entries[0].0.clone())
    } else {
        None
    }
}

fn sanitize_machine_name(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-');
    let truncated: String = trimmed.chars().take(40).collect();
    let final_s = truncated.trim_matches('-').to_string();
    if final_s.is_empty() {
        "oalo-desktop".to_string()
    } else {
        final_s
    }
}

fn default_desktop_machine_name() -> String {
    let host = Command::new("hostname")
        .arg("-s")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "oalo-desktop".to_string());
    sanitize_machine_name(&host)
}

pub fn tail_log(path: &PathBuf, max_lines: usize) -> String {
    let Ok(content) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let lines: Vec<&str> = content.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_llama_release_asset_for_all_platforms() {
        let releases = vec![
            json!({
                "tag_name": "v1.1.1",
                "draft": false,
                "assets": []
            }),
            json!({
                "tag_name": "b13171",
                "draft": false,
                "assets": [
                    { "name": "cudart-llama-b13171-bin-ubuntu-cuda-12.8-x64.tar.gz", "browser_download_url": "https://example/cudart" },
                    { "name": "llama-b13171-bin-macos-arm64.tar.gz", "browser_download_url": "https://example/macos-arm64" },
                    { "name": "llama-b13171-bin-ubuntu-x64.tar.gz", "browser_download_url": "https://example/ubuntu-x64" },
                    { "name": "llama-b13171-bin-win-cpu-x64.zip", "browser_download_url": "https://example/win-x64" }
                ]
            }),
        ];

        let mac = pick_release_asset(&releases, platform_asset_suffix("macos", "aarch64").unwrap())
            .unwrap();
        assert_eq!(mac.0, "b13171");
        assert_eq!(mac.2, "https://example/macos-arm64");

        let lin = pick_release_asset(&releases, platform_asset_suffix("linux", "x86_64").unwrap())
            .unwrap();
        assert_eq!(lin.2, "https://example/ubuntu-x64");

        let win = pick_release_asset(&releases, platform_asset_suffix("windows", "x86_64").unwrap())
            .unwrap();
        assert_eq!(win.2, "https://example/win-x64");
    }

    #[test]
    fn scans_ollama_manifests_and_imports_gguf_safely() {
        let root = std::env::temp_dir().join(format!("oalo_ollama_imp_{}", uuid::Uuid::new_v4()));
        let ollama = root.join("ollama");
        let oalo_models = root.join("oalo_models");
        let manifest_dir = ollama.join("manifests/registry.ollama.ai/library/qwen3");
        let blobs_dir = ollama.join("blobs");
        create_dir_all(&manifest_dir).unwrap();
        create_dir_all(&blobs_dir).unwrap();
        create_dir_all(&oalo_models).unwrap();

        let digest = "sha256:deadbeef1234";
        let blob_file = blobs_dir.join("sha256-deadbeef1234");
        // Write valid GGUF magic header + padding
        let mut fake_gguf = b"GGUF".to_vec();
        fake_gguf.extend_from_slice(&vec![0u8; 64]);
        std::fs::write(&blob_file, &fake_gguf).unwrap();

        let manifest = json!({
            "schemaVersion": 2,
            "layers": [
                { "mediaType": "application/vnd.ollama.image.model", "digest": digest, "size": fake_gguf.len() }
            ]
        });
        std::fs::write(manifest_dir.join("14b"), manifest.to_string()).unwrap();

        let found = scan_ollama_models_in(&ollama, &oalo_models);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].display_name, "qwen3:14b");
        assert!(!found[0].already_in_oalo);

        let imported = import_ollama_model_between(
            &ollama,
            &oalo_models,
            &found[0].display_name,
            &found[0].blob_path,
            false,
        )
        .unwrap();
        assert_eq!(imported.filename, "qwen3-14b.gguf");
        assert!(PathBuf::from(&imported.path).is_file());

        let found_after = scan_ollama_models_in(&ollama, &oalo_models);
        assert!(found_after[0].already_in_oalo);

        // Deleting outside models dir must fail
        let outside = root.join("outside.gguf");
        std::fs::write(&outside, b"GGUF").unwrap();
        assert!(delete_local_model_in_dir(&oalo_models, &outside.to_string_lossy()).is_err());
        // Deleting inside models dir succeeds
        assert!(delete_local_model_in_dir(&oalo_models, &imported.path).is_ok());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_serve_machine_by_base_url_and_sanitizes_names() {
        let dir = std::env::temp_dir().join(format!("oalo_serve_test_{}", uuid::Uuid::new_v4()));
        create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("dev-mac.json"),
            json!({ "name": "dev-mac", "url": "https://acme.oalo.ai/", "token": "tok_123" })
                .to_string(),
        )
        .unwrap();

        assert_eq!(
            find_machine_for_url_in(&dir, Some("https://acme.oalo.ai")),
            Some("dev-mac".to_string())
        );
        assert_eq!(
            find_machine_for_url_in(&dir, Some("https://other.oalo.ai")),
            None
        );
        assert_eq!(sanitize_machine_name("Dev's MacBook Pro!"), "dev-s-macbook-pro");
        assert_eq!(sanitize_machine_name("!!!"), "oalo-desktop");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persists_runtime_prefs_and_inspects_hardware_cleanly() {
        let root = std::env::temp_dir().join(format!("oalo_prefs_test_{}", uuid::Uuid::new_v4()));
        let _guard = with_test_oalo_home(root.clone());

        let hw = crate::hardware::inspect_hardware();
        assert!(hw.total_ram_gb > 0.0);
        assert!(hw.cpu_cores >= 1);

        let initial = load_runtime_prefs();
        assert!(initial.auto_start_last);
        assert!(initial.last_model.is_none());

        let updated = RuntimePrefs {
            auto_start_last: true,
            default_ctx_size: 0,
            last_model: Some(LastLocalModel {
                kind: "file".into(),
                target: "/models/qwen3.gguf".into(),
                display_name: "Qwen3 14B".into(),
                quant: "Q4_K_M".into(),
                port: 8080,
                ctx_size: 0,
            }),
        };
        save_runtime_prefs(&updated).unwrap();

        let reloaded = load_runtime_prefs();
        assert_eq!(reloaded.default_ctx_size, 0);
        assert_eq!(
            reloaded.last_model.as_ref().map(|m| m.display_name.as_str()),
            Some("Qwen3 14B")
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
