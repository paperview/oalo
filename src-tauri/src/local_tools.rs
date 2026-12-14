use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

const MAX_IMAGE_BYTES: u64 = 12 * 1024 * 1024; // 12 MB
const MAX_TEXT_PREVIEW_BYTES: usize = 48 * 1024; // 48 KB
const MAX_CMD_OUTPUT_BYTES: usize = 64 * 1024; // 64 KB
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB per file

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatAttachmentRecord {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub kind: String, // "image" | "text" | "binary"
    pub mime: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub data_url: Option<String>,
    #[serde(default)]
    pub text_preview: Option<String>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalToolOutput {
    pub ok: bool,
    pub summary: String,
    pub output: String,
    #[serde(default)]
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub written_path: Option<String>,
    #[serde(default)]
    pub detected_kind: Option<String>,
}

// ── Zero-dependency RFC-4648 Base64 (standard + URL-safe tolerant decoder) ──

const B64_ENC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ENC[((triple >> 18) & 0x3f) as usize] as char);
        out.push(B64_ENC[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_ENC[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_ENC[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    // Strip optional data URL prefix (e.g. "data:image/png;base64,...")
    let raw = match input.trim().split_once(";base64,") {
        Some((_, rest)) => rest,
        None => input.trim(),
    };

    let mut vals: Vec<u8> = Vec::with_capacity(raw.len());
    for byte in raw.bytes() {
        match byte {
            b'A'..=b'Z' => vals.push(byte - b'A'),
            b'a'..=b'z' => vals.push(byte - b'a' + 26),
            b'0'..=b'9' => vals.push(byte - b'0' + 52),
            b'+' | b'-' => vals.push(62),
            b'/' | b'_' => vals.push(63),
            b'=' | b'\r' | b'\n' | b' ' | b'\t' => {}
            other => {
                return Err(format!(
                    "Invalid base64 character '{}' (0x{:02x})",
                    other as char, other
                ));
            }
        }
    }

    if vals.len() % 4 == 1 {
        return Err("Invalid base64 length".to_string());
    }

    let mut out = Vec::with_capacity((vals.len() * 3) / 4);
    for chunk in vals.chunks(4) {
        let v0 = chunk[0] as u32;
        let v1 = chunk[1] as u32;
        out.push(((v0 << 2) | (v1 >> 4)) as u8);
        if chunk.len() >= 3 {
            let v2 = chunk[2] as u32;
            out.push((((v1 & 0x0f) << 4) | (v2 >> 2)) as u8);
            if chunk.len() == 4 {
                let v3 = chunk[3] as u32;
                out.push((((v2 & 0x03) << 6) | v3) as u8);
            }
        }
    }
    Ok(out)
}

fn sniff_magic_kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"%PDF-") {
        Some("application/pdf")
    } else if bytes.starts_with(&[0x50, 0x4b, 0x03, 0x04]) {
        Some("application/zip")
    } else if bytes.starts_with(&[0x1f, 0x8b]) {
        Some("application/gzip")
    } else if bytes.starts_with(b"SQLite format 3\0") {
        Some("application/x-sqlite3")
    } else {
        None
    }
}

fn mime_from_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "json" | "jsonl" => "application/json",
        "csv" => "text/csv",
        "tsv" => "text/tab-separated-values",
        "md" | "markdown" => "text/markdown",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" | "cjs" => "text/javascript",
        "ts" | "tsx" => "text/typescript",
        "jsx" => "text/jsx",
        "rs" => "text/x-rust",
        "py" => "text/x-python",
        "ex" | "exs" => "text/x-elixir",
        "sql" => "text/x-sql",
        "yaml" | "yml" => "text/yaml",
        "toml" => "text/toml",
        "xml" => "application/xml",
        "sh" | "bash" | "zsh" => "text/x-shellscript",
        "txt" | "log" | "env" | "b64" | "base64" => "text/plain",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" => "application/gzip",
        _ => "application/octet-stream",
    }
}

fn is_image_mime(mime: &str) -> bool {
    matches!(mime, "image/png" | "image/jpeg" | "image/webp" | "image/gif")
}

fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    } else if trimmed == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    PathBuf::from(trimmed)
}

pub fn inspect_chat_attachment(raw_path: &str) -> Result<ChatAttachmentRecord, String> {
    let path = expand_tilde(raw_path);
    let meta = fs::metadata(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a regular file", path.display()));
    }

    let size_bytes = meta.len();
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string());
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let canonical = fs::canonicalize(&path)
        .unwrap_or(path.clone())
        .to_string_lossy()
        .to_string();

    let mut head = Vec::new();
    {
        use std::io::Read;
        let mut f = fs::File::open(&path).map_err(|e| format!("Failed opening file: {e}"))?;
        let to_read = (size_bytes as usize).min(MAX_TEXT_PREVIEW_BYTES + 1);
        head.resize(to_read, 0);
        let n = f.read(&mut head).map_err(|e| format!("Failed reading file: {e}"))?;
        head.truncate(n);
    }

    let sniffed = sniff_magic_kind(&head);
    let ext_mime = mime_from_ext(&ext);
    let mime = sniffed.unwrap_or(ext_mime).to_string();

    if is_image_mime(&mime) {
        if size_bytes > MAX_IMAGE_BYTES {
            return Err(format!(
                "Image '{}' is {:.1} MB (max 12 MB for vision attachment)",
                name,
                size_bytes as f64 / (1024.0 * 1024.0)
            ));
        }
        let bytes = fs::read(&path).map_err(|e| format!("Failed reading image: {e}"))?;
        let data_url = format!("data:{};base64,{}", mime, base64_encode(&bytes));
        return Ok(ChatAttachmentRecord {
            id: format!("att_{}", &Uuid::new_v4().to_string()[..8]),
            name,
            path: Some(canonical),
            kind: "image".to_string(),
            mime,
            size_bytes,
            data_url: Some(data_url),
            text_preview: None,
            truncated: false,
        });
    }

    // Check if text-like (no NUL bytes in sample and valid/mostly UTF-8)
    let looks_binary = head.contains(&0u8) || matches!(sniffed, Some("application/pdf" | "application/zip" | "application/gzip" | "application/x-sqlite3"));
    if !looks_binary {
        let truncated = size_bytes as usize > MAX_TEXT_PREVIEW_BYTES;
        let slice = if head.len() > MAX_TEXT_PREVIEW_BYTES {
            &head[..MAX_TEXT_PREVIEW_BYTES]
        } else {
            &head[..]
        };
        if let Ok(text) = std::str::from_utf8(slice) {
            return Ok(ChatAttachmentRecord {
                id: format!("att_{}", &Uuid::new_v4().to_string()[..8]),
                name,
                path: Some(canonical),
                kind: "text".to_string(),
                mime: if mime == "application/octet-stream" {
                    "text/plain".to_string()
                } else {
                    mime
                },
                size_bytes,
                data_url: None,
                text_preview: Some(text.to_string()),
                truncated,
            });
        }
    }

    // Binary file metadata (still usable by local tools / base64 / shell commands via exact path)
    Ok(ChatAttachmentRecord {
        id: format!("att_{}", &Uuid::new_v4().to_string()[..8]),
        name,
        path: Some(canonical),
        kind: "binary".to_string(),
        mime,
        size_bytes,
        data_url: None,
        text_preview: None,
        truncated: false,
    })
}

pub fn local_list_dir(raw_path: &str, max_entries: usize) -> Result<LocalToolOutput, String> {
    let dir = expand_tilde(raw_path);
    let read = fs::read_dir(&dir).map_err(|e| format!("Could not list {}: {e}", dir.display()))?;
    let cap = max_entries.clamp(1, 500);
    let mut entries: Vec<(bool, String, u64)> = Vec::new();
    let mut total = 0usize;

    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if matches!(name.as_str(), ".git" | "node_modules" | "target" | ".DS_Store") {
            continue;
        }
        total += 1;
        let meta = item.metadata().ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        entries.push((is_dir, name, size));
    }
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let truncated = entries.len() > cap;
    entries.truncate(cap);

    let mut lines = Vec::with_capacity(entries.len() + 1);
    let canonical = fs::canonicalize(&dir).unwrap_or(dir);
    lines.push(format!("Directory: {}", canonical.display()));
    for (is_dir, name, size) in &entries {
        if *is_dir {
            lines.push(format!("  [dir]  {name}/"));
        } else {
            lines.push(format!("  [file] {name} ({size} bytes)"));
        }
    }
    if truncated {
        lines.push(format!("... ({} more entries omitted)", total - entries.len()));
    }

    Ok(LocalToolOutput {
        ok: true,
        summary: format!("Listed {} entries in {}", entries.len(), canonical.display()),
        output: lines.join("\n"),
        exit_code: Some(0),
        truncated,
        written_path: None,
        detected_kind: None,
    })
}

pub fn local_read_file(
    raw_path: &str,
    offset: usize,
    max_bytes: usize,
) -> Result<LocalToolOutput, String> {
    use std::io::{Read, Seek, SeekFrom};
    let path = expand_tilde(raw_path);
    let meta = fs::metadata(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a regular file", path.display()));
    }
    let cap = max_bytes.clamp(256, MAX_CMD_OUTPUT_BYTES);
    let total = meta.len() as usize;

    let mut f = fs::File::open(&path).map_err(|e| format!("Failed opening {}: {e}", path.display()))?;
    if offset > 0 {
        f.seek(SeekFrom::Start(offset as u64))
            .map_err(|e| format!("Seek failed: {e}"))?;
    }
    let mut buf = vec![0u8; cap];
    let n = f.read(&mut buf).map_err(|e| format!("Read failed: {e}"))?;
    buf.truncate(n);

    let truncated = offset + n < total;
    let detected = sniff_magic_kind(&buf).map(|s| s.to_string());
    let text = match std::str::from_utf8(&buf) {
        Ok(s) => s.to_string(),
        Err(_) => format!(
            "[Binary slice: {} bytes at offset {} of {} total; detected={}]\nBase64 preview:\n{}",
            n,
            offset,
            total,
            detected.as_deref().unwrap_or("binary"),
            base64_encode(&buf[..n.min(2048)])
        ),
    };

    Ok(LocalToolOutput {
        ok: true,
        summary: format!(
            "Read {} bytes from {} (total {} bytes)",
            n,
            path.display(),
            total
        ),
        output: text,
        exit_code: Some(0),
        truncated,
        written_path: None,
        detected_kind: detected,
    })
}

fn walk_search(
    dir: &Path,
    query_lower: &str,
    depth: usize,
    max_matches: usize,
    out: &mut Vec<String>,
) {
    if depth > 6 || out.len() >= max_matches {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= max_matches {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if matches!(
            name.as_str(),
            ".git" | "node_modules" | "target" | "dist" | "build" | ".next" | ".DS_Store"
        ) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            walk_search(&path, query_lower, depth + 1, max_matches, out);
        } else if meta.is_file() && meta.len() <= MAX_SEARCH_FILE_BYTES {
            let Ok(content) = fs::read_to_string(&path) else {
                continue;
            };
            for (idx, line) in content.lines().enumerate() {
                if line.to_lowercase().contains(query_lower) {
                    let clipped = if line.len() > 200 {
                        format!("{}…", &line[..200])
                    } else {
                        line.to_string()
                    };
                    out.push(format!("{}:{}: {}", path.display(), idx + 1, clipped.trim()));
                    if out.len() >= max_matches {
                        break;
                    }
                }
            }
        }
    }
}

pub fn local_search_files(
    raw_dir: &str,
    query: &str,
    max_matches: usize,
) -> Result<LocalToolOutput, String> {
    let dir = expand_tilde(raw_dir);
    if !dir.is_dir() {
        return Err(format!("{} is not a directory", dir.display()));
    }
    let q = query.trim();
    if q.is_empty() {
        return Err("Search query cannot be empty".to_string());
    }
    let cap = max_matches.clamp(1, 150);
    let mut matches = Vec::new();
    walk_search(&dir, &q.to_lowercase(), 0, cap, &mut matches);

    Ok(LocalToolOutput {
        ok: true,
        summary: format!("Found {} match(es) for \"{}\" in {}", matches.len(), q, dir.display()),
        output: if matches.is_empty() {
            format!("No matches found for \"{q}\" under {}", dir.display())
        } else {
            matches.join("\n")
        },
        exit_code: Some(0),
        truncated: matches.len() >= cap,
        written_path: None,
        detected_kind: None,
    })
}

pub fn local_base64_transform(
    mode: &str,
    input_path: Option<&str>,
    text: Option<&str>,
    output_path: Option<&str>,
) -> Result<LocalToolOutput, String> {
    let mode_norm = mode.trim().to_ascii_lowercase();
    if mode_norm != "decode" && mode_norm != "encode" {
        return Err(format!("Unsupported base64 mode '{mode}' (use 'decode' or 'encode')"));
    }

    if mode_norm == "encode" {
        let bytes = if let Some(p) = input_path.map(str::trim).filter(|s| !s.is_empty()) {
            let expanded = expand_tilde(p);
            fs::read(&expanded)
                .map_err(|e| format!("Failed reading {}: {e}", expanded.display()))?
        } else if let Some(t) = text {
            t.as_bytes().to_vec()
        } else {
            return Err("Provide either input_path or text to base64-encode".to_string());
        };
        let encoded = base64_encode(&bytes);
        let mut written_path = None;
        if let Some(out_p) = output_path.map(str::trim).filter(|s| !s.is_empty()) {
            let expanded = expand_tilde(out_p);
            if let Some(parent) = expanded.parent() {
                let _ = fs::create_dir_all(parent);
            }
            fs::write(&expanded, &encoded)
                .map_err(|e| format!("Failed writing {}: {e}", expanded.display()))?;
            written_path = Some(expanded.to_string_lossy().to_string());
        }
        let truncated = encoded.len() > MAX_CMD_OUTPUT_BYTES;
        let preview = if truncated {
            format!("{}…\n[truncated at 64 KB]", &encoded[..MAX_CMD_OUTPUT_BYTES])
        } else {
            encoded
        };
        return Ok(LocalToolOutput {
            ok: true,
            summary: format!(
                "Base64-encoded {} bytes{}",
                bytes.len(),
                written_path
                    .as_ref()
                    .map(|p| format!(" → {p}"))
                    .unwrap_or_default()
            ),
            output: preview,
            exit_code: Some(0),
            truncated,
            written_path,
            detected_kind: Some("text/plain".to_string()),
        });
    }

    // decode
    let raw_b64 = if let Some(p) = input_path.map(str::trim).filter(|s| !s.is_empty()) {
        let expanded = expand_tilde(p);
        fs::read_to_string(&expanded)
            .map_err(|e| format!("Failed reading base64 file {}: {e}", expanded.display()))?
    } else if let Some(t) = text {
        t.to_string()
    } else {
        return Err("Provide either input_path or text to base64-decode".to_string());
    };

    let decoded = base64_decode(&raw_b64)?;
    let detected = sniff_magic_kind(&decoded).map(|s| s.to_string());
    let mut written_path = None;
    if let Some(out_p) = output_path.map(str::trim).filter(|s| !s.is_empty()) {
        let expanded = expand_tilde(out_p);
        if let Some(parent) = expanded.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(&expanded, &decoded)
            .map_err(|e| format!("Failed writing decoded output {}: {e}", expanded.display()))?;
        written_path = Some(expanded.to_string_lossy().to_string());
    }

    let (output, truncated) = match std::str::from_utf8(&decoded) {
        Ok(utf8) => {
            if utf8.len() > MAX_CMD_OUTPUT_BYTES {
                (
                    format!(
                        "{}…\n[truncated at 64 KB of {} bytes]",
                        &utf8[..MAX_CMD_OUTPUT_BYTES],
                        utf8.len()
                    ),
                    true,
                )
            } else {
                (utf8.to_string(), false)
            }
        }
        Err(_) => {
            let hex_preview: String = decoded
                .iter()
                .take(32)
                .map(|b| format!("{b:02x}"))
                .collect::<Vec<_>>()
                .join(" ");
            (
                format!(
                    "Decoded {} binary bytes (type: {}).\nFirst 32 bytes (hex): {}{}",
                    decoded.len(),
                    detected.as_deref().unwrap_or("application/octet-stream"),
                    hex_preview,
                    written_path
                        .as_ref()
                        .map(|p| format!("\nSaved to: {p}"))
                        .unwrap_or_else(|| "\n(Provide output_path to save decoded binary to disk)".to_string())
                ),
                false,
            )
        }
    };

    Ok(LocalToolOutput {
        ok: true,
        summary: format!(
            "Base64-decoded {} bytes ({}){}",
            decoded.len(),
            detected.as_deref().unwrap_or("UTF-8 text"),
            written_path
                .as_ref()
                .map(|p| format!(" → {p}"))
                .unwrap_or_default()
        ),
        output,
        exit_code: Some(0),
        truncated,
        written_path,
        detected_kind: detected.or_else(|| Some("text/plain".to_string())),
    })
}

pub async fn local_run_command(
    command: &str,
    cwd: Option<&str>,
    timeout_secs: u64,
) -> Result<LocalToolOutput, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Command cannot be empty".to_string());
    }
    let dir = cwd
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(expand_tilde)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", trimmed]);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-lc", trimmed]);
        c
    };

    cmd.current_dir(&dir)
        .kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let secs = timeout_secs.clamp(2, 120);
    let output_res = tokio::time::timeout(Duration::from_secs(secs), cmd.output()).await;

    let out = match output_res {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => return Err(format!("Failed spawning command: {e}")),
        Err(_) => {
            return Err(format!("Command timed out after {secs}s"));
        }
    };

    let code = out.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    let mut combined = String::new();
    if !stdout.is_empty() {
        combined.push_str(&stdout);
    }
    if !stderr.is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str("[stderr]\n");
        combined.push_str(&stderr);
    }
    if combined.trim().is_empty() {
        combined = format!("(no output, exit code {code})");
    }

    let truncated = combined.len() > MAX_CMD_OUTPUT_BYTES;
    if truncated {
        combined.truncate(MAX_CMD_OUTPUT_BYTES);
        combined.push_str("\n… [output truncated at 64 KB]");
    }

    Ok(LocalToolOutput {
        ok: out.status.success(),
        summary: format!(
            "Command exited {} in {}",
            code,
            dir.display()
        ),
        output: combined,
        exit_code: Some(code),
        truncated,
        written_path: None,
        detected_kind: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_roundtrip_and_tolerant_decode() {
        let sample = b"hello oalo local tools \x00\xff\xfe!";
        let enc = base64_encode(sample);
        assert_eq!(base64_decode(&enc).unwrap(), sample);

        // Handles whitespace, unpadded, and data URL prefix
        let spaced = format!("data:text/plain;base64,\n  {}  \n", enc.trim_end_matches('='));
        assert_eq!(base64_decode(&spaced).unwrap(), sample);
    }

    #[test]
    fn inspect_text_and_png_attachments_and_base64_file_decode() {
        let tmp = std::env::temp_dir().join(format!("oalo_local_tools_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        // 1. Text file
        let txt_path = tmp.join("secret.b64");
        let payload = "SGVsbG8gZnJvbSBPYWxvIERlc2t0b3Ah"; // "Hello from Oalo Desktop!"
        fs::write(&txt_path, payload).unwrap();

        let att = inspect_chat_attachment(txt_path.to_str().unwrap()).unwrap();
        assert_eq!(att.kind, "text");
        assert_eq!(att.text_preview.as_deref(), Some(payload));

        // 2. Native base64 decode from file to file
        let out_path = tmp.join("decoded.txt");
        let dec = local_base64_transform(
            "decode",
            Some(txt_path.to_str().unwrap()),
            None,
            Some(out_path.to_str().unwrap()),
        )
        .unwrap();
        assert!(dec.ok);
        assert_eq!(dec.output, "Hello from Oalo Desktop!");
        assert_eq!(fs::read_to_string(&out_path).unwrap(), "Hello from Oalo Desktop!");

        // 3. PNG image attachment -> data_url
        let png_path = tmp.join("tiny.png");
        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        fs::write(&png_path, png_bytes).unwrap();
        let img_att = inspect_chat_attachment(png_path.to_str().unwrap()).unwrap();
        assert_eq!(img_att.kind, "image");
        assert_eq!(img_att.mime, "image/png");
        assert!(img_att.data_url.unwrap().starts_with("data:image/png;base64,"));

        // 4. List & search
        let listed = local_list_dir(tmp.to_str().unwrap(), 50).unwrap();
        assert!(listed.output.contains("decoded.txt"));
        let found = local_search_files(tmp.to_str().unwrap(), "Oalo Desktop", 20).unwrap();
        assert!(found.output.contains("decoded.txt:1:"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn local_run_command_executes_and_captures_stdout() {
        let res = local_run_command("echo hello_oalo_cmd", None, 10).await.unwrap();
        assert!(res.ok);
        assert_eq!(res.exit_code, Some(0));
        assert!(res.output.contains("hello_oalo_cmd"));
    }
}
