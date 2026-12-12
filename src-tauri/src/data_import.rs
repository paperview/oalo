use crate::base_bots::list_base_bots;
use crate::providers::{
    augmented_path, cli_token_for_llm_base_url, find_binary, read_cli_token_for_server,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InferredColumn {
    pub name: String,
    pub inferred_type: String, // "string" | "integer" | "float" | "boolean" | "json" | "text"
    pub sample: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspectedFile {
    pub path: String,
    pub file_name: String,
    pub ext: String,
    pub kind: String, // "csv" | "tsv" | "json" | "jsonl" | "pdf" | "image" | "text"
    pub structured: bool,
    pub size_bytes: u64,
    pub row_count: usize,
    pub columns: Vec<InferredColumn>,
    pub sample_rows: Vec<Value>,
    pub text_preview: String,
    pub has_id_column: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaseSyncModelField {
    pub name: String,
    pub field_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaseSyncModel {
    pub name: String,
    pub fields: Vec<BaseSyncModelField>,
    pub owner_field: Option<String>,
    pub shared: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateSyncModelRequest {
    pub server_url: String,
    pub name: String,
    pub fields: Vec<BaseSyncModelField>,
    pub owner_field: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProceduralPushRequest {
    pub server_url: String,
    pub table: String,
    pub file_path: String,
    pub env: Option<String>, // "dev" (default) | "prod"
    pub id_field: Option<String>,
    pub generate_ids: bool,
    pub infer_types: bool,
    pub trim_whitespace: bool,
    pub column_map: HashMap<String, String>, // source_col -> target_field ("" = skip)
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PushDataResult {
    pub table: String,
    pub env: String,
    pub dry_run: bool,
    pub rows_prepared: usize,
    pub written: usize,
    pub skipped: usize,
    pub failed_count: usize,
    pub preview_rows: Vec<Value>,
    pub raw_output: Value,
}

#[derive(Debug, Deserialize)]
pub struct AiDataImportRequest {
    pub request_id: String,
    pub server_url: String,
    pub llm_base_url: String,
    pub llm_model: String,
    pub file_path: String,
    pub target_kind: String, // "sync_table" | "knowledge_graph" | "auto"
    pub target_table: Option<String>,
    pub target_bot_id: Option<String>,
    pub instruction: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DataImportEvent {
    pub request_id: String,
    pub kind: String, // "status" | "tool" | "text" | "done" | "error"
    pub text: String,
    pub summary: Option<String>,
    pub table: Option<String>,
    pub rows_written: Option<usize>,
    pub nodes_created: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct DbRestoreRequest {
    pub request_id: String,
    pub server_url: String,
    pub env: String, // "dev" | "prod"
    pub app: Option<String>,
    pub schema: Option<String>,
    pub check: bool,
    pub file_path: Option<String>,
    pub secret_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbRestoreTableSummary {
    pub name: String,
    pub rows: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbRestoreEvent {
    pub request_id: String,
    pub kind: String, // "progress" | "done" | "error"
    pub phase: Option<String>,
    pub message: String,
    pub check: bool,
    pub tables: Vec<DbRestoreTableSummary>,
    pub conflicts: Vec<String>,
}

// ── File Parsing & Inspection ────────────────────────────────────────────────

fn sanitize_field_name(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if (ch == ' ' || ch == '-' || ch == '_' || ch == '.') && !out.ends_with('_') {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "field".to_string()
    } else if trimmed.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        format!("f_{trimmed}")
    } else {
        trimmed
    }
}

pub(crate) fn parse_delimited(text: &str, delim: char) -> Vec<Map<String, Value>> {
    let clean = text.trim_start_matches('\u{feff}');
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let chars: Vec<char> = clean.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        if quoted {
            if c == '"' && i + 1 < chars.len() && chars[i + 1] == '"' {
                field.push('"');
                i += 2;
                continue;
            } else if c == '"' {
                quoted = false;
            } else {
                field.push(c);
            }
        } else if c == '"' && field.is_empty() {
            quoted = true;
        } else if c == delim {
            row.push(std::mem::take(&mut field));
        } else if c == '\r' || c == '\n' {
            if c == '\r' && i + 1 < chars.len() && chars[i + 1] == '\n' {
                i += 1;
            }
            row.push(std::mem::take(&mut field));
            if !(row.len() == 1 && row[0].trim().is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else {
            field.push(c);
        }
        i += 1;
    }

    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if !(row.len() == 1 && row[0].trim().is_empty()) {
            rows.push(row);
        }
    }

    if rows.is_empty() {
        return Vec::new();
    }

    let headers: Vec<String> = rows[0]
        .iter()
        .enumerate()
        .map(|(idx, h)| {
            let t = h.trim();
            if t.is_empty() {
                format!("col_{}", idx + 1)
            } else {
                t.to_string()
            }
        })
        .collect();

    rows.into_iter()
        .skip(1)
        .map(|r| {
            let mut obj = Map::new();
            for (idx, h) in headers.iter().enumerate() {
                let val = r.get(idx).cloned().unwrap_or_default();
                obj.insert(h.clone(), Value::String(val));
            }
            obj
        })
        .collect()
}

fn parse_structured_records(path: &Path, ext: &str) -> Result<Vec<Map<String, Value>>, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed reading file {}: {e}", path.display()))?;
    let clean = raw.trim_start_matches('\u{feff}');
    match ext {
        "csv" => Ok(parse_delimited(clean, ',')),
        "tsv" => Ok(parse_delimited(clean, '\t')),
        "jsonl" | "ndjson" => {
            let mut out = Vec::new();
            for (idx, line) in clean.lines().enumerate() {
                let t = line.trim();
                if t.is_empty() {
                    continue;
                }
                let val: Value = serde_json::from_str(t)
                    .map_err(|e| format!("Invalid JSON on line {}: {e}", idx + 1))?;
                if let Value::Object(map) = val {
                    out.push(map);
                }
            }
            Ok(out)
        }
        "json" => {
            let val: Value =
                serde_json::from_str(clean).map_err(|e| format!("Invalid JSON: {e}"))?;
            let items = match val {
                Value::Array(arr) => arr,
                Value::Object(mut obj) => {
                    if let Some(Value::Array(rows)) = obj.remove("rows") {
                        rows
                    } else if let Some(Value::Array(items)) = obj.remove("items") {
                        items
                    } else if let Some(Value::Array(data)) = obj.remove("data") {
                        data
                    } else {
                        vec![Value::Object(obj)]
                    }
                }
                _ => return Err("JSON file must be an object or array of objects".to_string()),
            };
            Ok(items
                .into_iter()
                .filter_map(|v| match v {
                    Value::Object(m) => Some(m),
                    _ => None,
                })
                .collect())
        }
        _ => Err(format!("Unsupported structured format: .{ext}")),
    }
}

fn infer_value_type(samples: &[&Value]) -> String {
    let mut saw_int = false;
    let mut saw_float = false;
    let mut saw_bool = false;
    let mut saw_json = false;
    let mut saw_long_text = false;
    let mut saw_str = false;

    for v in samples {
        match v {
            Value::Null => {}
            Value::Bool(_) => saw_bool = true,
            Value::Number(n) => {
                if n.is_i64() || n.is_u64() {
                    saw_int = true;
                } else {
                    saw_float = true;
                }
            }
            Value::Array(_) | Value::Object(_) => saw_json = true,
            Value::String(s) => {
                let t = s.trim();
                if t.is_empty() {
                    continue;
                }
                if t == "true" || t == "false" {
                    saw_bool = true;
                } else if t.parse::<i64>().is_ok() && !t.starts_with('0') || t == "0" {
                    saw_int = true;
                } else if t.parse::<f64>().is_ok() {
                    saw_float = true;
                } else if t.len() > 140 || t.contains('\n') {
                    saw_long_text = true;
                } else {
                    saw_str = true;
                }
            }
        }
    }

    if saw_json {
        return "json".into();
    }
    if saw_long_text {
        return "text".into();
    }
    if saw_str {
        return "string".into();
    }
    if saw_float && !saw_bool {
        return "float".into();
    }
    if saw_int && !saw_bool {
        return "integer".into();
    }
    if saw_bool && !saw_int && !saw_float {
        return "boolean".into();
    }
    "string".into()
}

pub(crate) fn cast_scalar(val: Value, infer_types: bool, trim_ws: bool) -> Value {
    match val {
        Value::String(s) => {
            let text = if trim_ws { s.trim().to_string() } else { s };
            if !infer_types {
                return Value::String(text);
            }
            let t = text.trim();
            if t.is_empty() {
                return Value::Null;
            }
            if t == "true" {
                return Value::Bool(true);
            }
            if t == "false" {
                return Value::Bool(false);
            }
            if (t == "0" || (!t.starts_with('0') && !t.starts_with("-0")))
                && t.parse::<i64>().is_ok()
            {
                if let Ok(n) = t.parse::<i64>() {
                    return json!(n);
                }
            }
            if t.contains('.') {
                if let Ok(f) = t.parse::<f64>() {
                    if f.is_finite() {
                        return json!(f);
                    }
                }
            }
            Value::String(text)
        }
        other => other,
    }
}

pub(crate) fn apply_procedural_transforms(
    records: Vec<Map<String, Value>>,
    column_map: &HashMap<String, String>,
    id_field: Option<&str>,
    generate_ids: bool,
    infer_types: bool,
    trim_ws: bool,
) -> Vec<Value> {
    let has_map = !column_map.is_empty();
    let chosen_id_col = id_field.map(str::trim).filter(|s| !s.is_empty());

    records
        .into_iter()
        .enumerate()
        .map(|(idx, rec)| {
            let mut out = Map::new();

            // Extract ID first
            let mut resolved_id: Option<String> = None;
            if let Some(idc) = chosen_id_col {
                if let Some(v) = rec.get(idc) {
                    let s = match v {
                        Value::String(st) => st.trim().to_string(),
                        Value::Null => String::new(),
                        other => other.to_string().trim_matches('"').to_string(),
                    };
                    if !s.is_empty() {
                        resolved_id = Some(s);
                    }
                }
            } else if let Some(v) = rec.get("id") {
                let s = match v {
                    Value::String(st) => st.trim().to_string(),
                    Value::Null => String::new(),
                    other => other.to_string().trim_matches('"').to_string(),
                };
                if !s.is_empty() {
                    resolved_id = Some(s);
                }
            }

            for (k, v) in rec {
                let target_key = if has_map {
                    match column_map.get(&k) {
                        Some(mapped) if !mapped.trim().is_empty() => mapped.trim().to_string(),
                        Some(_) => continue, // explicitly skipped
                        None => sanitize_field_name(&k),
                    }
                } else {
                    sanitize_field_name(&k)
                };

                // Preserve ID field as string (never cast IDs like "0042" to integer)
                if target_key == "id" {
                    let s = match v {
                        Value::String(st) => st.trim().to_string(),
                        Value::Null => String::new(),
                        other => other.to_string().trim_matches('"').to_string(),
                    };
                    if !s.is_empty() {
                        resolved_id = Some(s);
                    }
                    continue;
                }

                out.insert(target_key, cast_scalar(v, infer_types, trim_ws));
            }

            if let Some(id_val) = resolved_id {
                out.insert("id".to_string(), Value::String(id_val));
            } else if generate_ids {
                out.insert("id".to_string(), Value::String(format!("row_{}", idx + 1)));
            }

            Value::Object(out)
        })
        .collect()
}

pub(crate) fn extract_pdf_text(path: &Path) -> String {
    // 1. Prefer `pdftotext` (poppler) if installed
    if let Some(bin) = find_binary("pdftotext") {
        if let Ok(out) = Command::new(bin)
            .args([path.to_string_lossy().as_ref(), "-"])
            .env("PATH", augmented_path())
            .output()
        {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !txt.is_empty() {
                    return txt;
                }
            }
        }
    }
    // 2. Fallback: python3 pypdf / pdfplumber if present
    if let Some(py) = find_binary("python3") {
        let script = r#"
import sys
p = sys.argv[1]
for mod in ("pypdf", "PyPDF2"):
    try:
        m = __import__(mod)
        r = m.PdfReader(p)
        print("\n\n".join((pg.extract_text() or "") for pg in r.pages))
        sys.exit(0)
    except Exception:
        pass
try:
    import pdfplumber
    with pdfplumber.open(p) as pdf:
        print("\n\n".join((pg.extract_text() or "") for pg in pdf.pages))
        sys.exit(0)
except Exception:
    pass
"#;
        if let Ok(out) = Command::new(py)
            .args(["-c", script, path.to_string_lossy().as_ref()])
            .env("PATH", augmented_path())
            .output()
        {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !txt.is_empty() {
                    return txt;
                }
            }
        }
    }
    String::new()
}

pub(crate) fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn inspect_local_file(path_str: &str) -> Result<InspectedFile, String> {
    let path = Path::new(path_str);
    if !path.is_file() {
        return Err(format!("File not found: {path_str}"));
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("Failed reading metadata: {e}"))?;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .to_string();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    match ext.as_str() {
        "csv" | "tsv" | "json" | "jsonl" | "ndjson" => {
            let records = parse_structured_records(path, &ext)?;
            let row_count = records.len();
            let mut col_names: Vec<String> = Vec::new();
            for rec in records.iter().take(50) {
                for k in rec.keys() {
                    if !col_names.contains(k) {
                        col_names.push(k.clone());
                    }
                }
            }
            let columns: Vec<InferredColumn> = col_names
                .iter()
                .map(|col| {
                    let vals: Vec<&Value> = records
                        .iter()
                        .take(80)
                        .filter_map(|r| r.get(col))
                        .collect();
                    let sample = vals
                        .iter()
                        .find(|v| !matches!(v, Value::Null))
                        .map(|v| match v {
                            Value::String(s) => s.chars().take(60).collect(),
                            other => other.to_string().chars().take(60).collect(),
                        })
                        .unwrap_or_default();
                    InferredColumn {
                        name: col.clone(),
                        inferred_type: infer_value_type(&vals),
                        sample,
                    }
                })
                .collect();

            let has_id_column = col_names
                .iter()
                .any(|c| c.eq_ignore_ascii_case("id"));
            let sample_rows: Vec<Value> = records
                .into_iter()
                .take(8)
                .map(Value::Object)
                .collect();
            let kind = if ext == "ndjson" {
                "jsonl".to_string()
            } else {
                ext.clone()
            };

            Ok(InspectedFile {
                path: path_str.to_string(),
                file_name,
                ext,
                kind,
                structured: true,
                size_bytes: meta.len(),
                row_count,
                columns,
                sample_rows,
                text_preview: String::new(),
                has_id_column,
            })
        }
        "pdf" => {
            let extracted = extract_pdf_text(path);
            let preview: String = if extracted.is_empty() {
                "PDF ready for multimodal AI interpretation (Gemini reads PDF layouts & tables natively).".into()
            } else {
                extracted.chars().take(2400).collect()
            };
            Ok(InspectedFile {
                path: path_str.to_string(),
                file_name,
                ext,
                kind: "pdf".into(),
                structured: false,
                size_bytes: meta.len(),
                row_count: 0,
                columns: Vec::new(),
                sample_rows: Vec::new(),
                text_preview: preview,
                has_id_column: false,
            })
        }
        "png" | "jpg" | "jpeg" | "webp" => Ok(InspectedFile {
            path: path_str.to_string(),
            file_name,
            ext,
            kind: "image".into(),
            structured: false,
            size_bytes: meta.len(),
            row_count: 0,
            columns: Vec::new(),
            sample_rows: Vec::new(),
            text_preview: "Image ready for multimodal AI extraction into Base.".into(),
            has_id_column: false,
        }),
        _ => {
            let raw = std::fs::read_to_string(path).unwrap_or_default();
            let preview: String = raw.chars().take(2400).collect();
            Ok(InspectedFile {
                path: path_str.to_string(),
                file_name,
                ext,
                kind: "text".into(),
                structured: false,
                size_bytes: meta.len(),
                row_count: raw.lines().count(),
                columns: Vec::new(),
                sample_rows: Vec::new(),
                text_preview: preview,
                has_id_column: false,
            })
        }
    }
}

// ── Oalo CLI Wrappers for Base Sync Data & Knowledge Graphs ──────────────────

fn run_oalo(args: &[String]) -> Result<String, String> {
    let oalo = find_binary("oalo").ok_or_else(|| {
        "Oalo CLI (`oalo`) not found on PATH. Install it from the top bar or run `npm i -g @oalo-ai/cli`."
            .to_string()
    })?;
    let out = Command::new(&oalo)
        .args(args)
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("Failed running oalo: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            "oalo command exited with an error".to_string()
        } else {
            detail
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

pub fn list_base_sync_models(server_url: &str) -> Result<Vec<BaseSyncModel>, String> {
    let clean = server_url.trim().trim_end_matches('/');
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    let stdout = run_oalo(&[
        "data".into(),
        "models".into(),
        "--server".into(),
        clean.into(),
        "--json".into(),
    ])?;
    let parsed: Value = serde_json::from_str(stdout.trim())
        .map_err(|e| format!("Failed parsing `oalo data models` JSON: {e}"))?;

    let mut out = Vec::new();
    if let Some(models_obj) = parsed.get("models").and_then(|v| v.as_object()) {
        for (name, mval) in models_obj {
            let mut fields = Vec::new();
            if let Some(arr) = mval.get("fields").and_then(|v| v.as_array()) {
                for f in arr {
                    if let Some(fname) = f.get("name").and_then(|v| v.as_str()) {
                        let ftype = f
                            .get("type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("string")
                            .to_string();
                        fields.push(BaseSyncModelField {
                            name: fname.to_string(),
                            field_type: ftype,
                        });
                    }
                }
            } else if let Some(obj) = mval.get("fields").and_then(|v| v.as_object()) {
                for (fname, fval) in obj {
                    let ftype = fval
                        .as_str()
                        .or_else(|| fval.get("type").and_then(|v| v.as_str()))
                        .unwrap_or("string")
                        .to_string();
                    fields.push(BaseSyncModelField {
                        name: fname.clone(),
                        field_type: ftype,
                    });
                }
            }
            let owner_field = mval
                .get("owner_field")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let shared = mval
                .get("shared")
                .and_then(|v| v.as_bool())
                .unwrap_or(owner_field.is_none());
            out.push(BaseSyncModel {
                name: name.clone(),
                fields,
                owner_field,
                shared,
            });
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn create_base_sync_model(req: CreateSyncModelRequest) -> Result<Value, String> {
    let clean_url = req.server_url.trim().trim_end_matches('/');
    let model_name = sanitize_field_name(&req.name);
    if req.fields.is_empty() {
        return Err("At least one field is required to create a model.".into());
    }
    let mut args = vec![
        "data".into(),
        "models".into(),
        "create".into(),
        model_name,
        "--server".into(),
        clean_url.into(),
        "--json".into(),
    ];
    for f in &req.fields {
        let fname = sanitize_field_name(&f.name);
        let ftype = if f.field_type.trim().is_empty() {
            "string"
        } else {
            f.field_type.trim()
        };
        args.push("--field".into());
        args.push(format!("{fname}:{ftype}"));
    }
    if let Some(ref own) = req.owner_field {
        if !own.trim().is_empty() {
            args.push("--owned-by".into());
            args.push(own.trim().to_string());
        }
    }
    let stdout = run_oalo(&args)?;
    Ok(serde_json::from_str(stdout.trim()).unwrap_or_else(|_| json!({ "output": stdout.trim() })))
}

fn temp_import_file(prefix: &str) -> Result<PathBuf, String> {
    let dir = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".oalo")
        .join("desktop")
        .join("tmp");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed creating tmp dir: {e}"))?;
    Ok(dir.join(format!("{prefix}_{}.json", uuid::Uuid::new_v4())))
}

pub fn write_rows_via_cli(
    server_url: &str,
    table: &str,
    rows: &[Value],
    env: &str,
    dry_run: bool,
) -> Result<Value, String> {
    if rows.is_empty() {
        return Err("No rows to push.".into());
    }
    let tmp = temp_import_file("oalo_rows")?;
    let serialized =
        serde_json::to_string(rows).map_err(|e| format!("Failed serializing rows: {e}"))?;
    std::fs::write(&tmp, serialized).map_err(|e| format!("Failed writing temp rows: {e}"))?;

    let mut args = vec![
        "data".into(),
        "push".into(),
        table.trim().to_string(),
        tmp.to_string_lossy().to_string(),
        "--env".into(),
        env.to_string(),
        "--id-field".into(),
        "id".into(),
        "--server".into(),
        server_url.trim().trim_end_matches('/').to_string(),
        "--json".into(),
    ];
    if dry_run {
        args.push("--dry-run".into());
    }

    let res = run_oalo(&args);
    let _ = std::fs::remove_file(&tmp);
    let stdout = res?;
    Ok(serde_json::from_str(stdout.trim()).unwrap_or_else(|_| json!({ "output": stdout.trim() })))
}

pub fn push_procedural_data(req: ProceduralPushRequest) -> Result<PushDataResult, String> {
    let path = Path::new(&req.file_path);
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("csv")
        .to_lowercase();
    let records = parse_structured_records(path, &ext)?;
    let transformed = apply_procedural_transforms(
        records,
        &req.column_map,
        req.id_field.as_deref(),
        req.generate_ids,
        req.infer_types,
        req.trim_whitespace,
    );
    let rows_prepared = transformed.len();
    let preview_rows: Vec<Value> = transformed.iter().take(5).cloned().collect();
    let env = match req.env.as_deref() {
        Some("prod") => "prod",
        _ => "dev",
    };

    let raw = write_rows_via_cli(&req.server_url, &req.table, &transformed, env, req.dry_run)?;
    let written = raw
        .get("written")
        .or_else(|| raw.get("rows"))
        .and_then(|v| v.as_u64())
        .unwrap_or(if req.dry_run { rows_prepared as u64 } else { 0 }) as usize;
    let skipped = raw.get("skipped").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let failed_count = raw
        .get("failed")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    Ok(PushDataResult {
        table: req.table,
        env: env.to_string(),
        dry_run: req.dry_run,
        rows_prepared,
        written,
        skipped,
        failed_count,
        preview_rows,
        raw_output: raw,
    })
}

pub fn promote_base_sync_model(server_url: &str, table: &str) -> Result<Value, String> {
    let stdout = run_oalo(&[
        "data".into(),
        "promote".into(),
        table.trim().to_string(),
        "--server".into(),
        server_url.trim().trim_end_matches('/').to_string(),
        "--json".into(),
    ])?;
    Ok(serde_json::from_str(stdout.trim()).unwrap_or_else(|_| json!({ "output": stdout.trim() })))
}

pub fn create_kg_node_via_cli(server_url: &str, params: &Value) -> Result<Value, String> {
    let stdout = run_oalo(&[
        "call".into(),
        "kg:node:create".into(),
        params.to_string(),
        "--server".into(),
        server_url.trim().trim_end_matches('/').to_string(),
        "--json".into(),
    ])?;
    Ok(serde_json::from_str(stdout.trim()).unwrap_or_else(|_| json!({ "output": stdout.trim() })))
}

pub fn create_kg_edge_via_cli(server_url: &str, params: &Value) -> Result<Value, String> {
    let stdout = run_oalo(&[
        "call".into(),
        "kg:edge:create".into(),
        params.to_string(),
        "--server".into(),
        server_url.trim().trim_end_matches('/').to_string(),
        "--json".into(),
    ])?;
    Ok(serde_json::from_str(stdout.trim()).unwrap_or_else(|_| json!({ "output": stdout.trim() })))
}

// ── AI Data Massage & Unstructured File Interpretation Agent ─────────────────

fn import_agent_tool_defs() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "oalo_list_models",
                "description": "List existing Oalo Sync models (tables) and their fields on the Base.",
                "parameters": { "type": "object", "properties": {} }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_create_model",
                "description": "Create a new Oalo Sync data model (table) in both dev and prod. Field types: string, text, integer, float, boolean, datetime, date, json, list.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "snake_case model name" },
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
                "description": "Upsert structured rows into an Oalo Sync model's `dev` staging schema. Every row MUST have a unique string `id` field.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "table": { "type": "string" },
                        "rows": {
                            "type": "array",
                            "items": { "type": "object" },
                            "description": "Clean JSON objects, each including a stable string `id`."
                        }
                    },
                    "required": ["table", "rows"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_list_bots",
                "description": "List bots on the Base so you can find a bot_id for Permissioned Knowledge Graph node creation.",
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
                        "kind": { "type": "string", "description": "e.g. topic, section, entity, fact, policy, rule" }
                    },
                    "required": ["bot_id", "title", "content"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "oalo_knowledge_create_edge",
                "description": "Connect two nodes in a bot's Permissioned Knowledge Graph with a typed relation.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "bot_id": { "type": "string" },
                        "from": { "type": "string", "description": "Source node id" },
                        "to": { "type": "string", "description": "Target node id" },
                        "relation": { "type": "string", "description": "e.g. depends_on, part_of, overrides, related_to" }
                    },
                    "required": ["bot_id", "from", "to", "relation"]
                }
            }
        }
    ])
}

pub async fn run_ai_data_import(app: AppHandle, req: AiDataImportRequest) -> Result<(), String> {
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

    let inspected = match inspect_local_file(&req.file_path) {
        Ok(i) => i,
        Err(e) => {
            emit_ev("error", e.clone(), None, None, None, None);
            return Err(e);
        }
    };

    emit_ev(
        "status",
        format!(
            "Analyzing {} ({}) with {}…",
            inspected.file_name, inspected.kind, req.llm_model
        ),
        None,
        None,
        None,
        None,
    );

    // Prepare user content (multimodal inline data URI for PDFs/images up to 10MB, plus text/CSV body)
    let path = Path::new(&req.file_path);
    let mut user_parts: Vec<Value> = Vec::new();
    let mut prompt_header = format!(
        "File: `{}` (format: {}, size: {} bytes)\nTarget kind: {}\n",
        inspected.file_name, inspected.kind, inspected.size_bytes, req.target_kind
    );
    if let Some(ref tbl) = req.target_table {
        if !tbl.trim().is_empty() {
            prompt_header.push_str(&format!("Target Sync table: `{}`\n", tbl.trim()));
        }
    }
    if let Some(ref bid) = req.target_bot_id {
        if !bid.trim().is_empty() {
            prompt_header.push_str(&format!("Target Knowledge Graph bot_id: `{}`\n", bid.trim()));
        }
    }
    if !req.instruction.trim().is_empty() {
        prompt_header.push_str(&format!("User instruction: {}\n", req.instruction.trim()));
    }

    if inspected.kind == "pdf" || inspected.kind == "image" {
        if inspected.size_bytes <= 10 * 1024 * 1024 {
            if let Ok(bytes) = std::fs::read(path) {
                let mime = match inspected.ext.as_str() {
                    "pdf" => "application/pdf",
                    "png" => "image/png",
                    "webp" => "image/webp",
                    _ => "image/jpeg",
                };
                let data_uri = format!("data:{mime};base64,{}", base64_encode(&bytes));
                user_parts.push(json!({
                    "type": "image_url",
                    "image_url": { "url": data_uri }
                }));
            }
        }
        if inspected.kind == "pdf" {
            let extracted = extract_pdf_text(path);
            if !extracted.is_empty() {
                let clipped: String = extracted.chars().take(48_000).collect();
                prompt_header.push_str(&format!("\nExtracted PDF text:\n```\n{clipped}\n```\n"));
            }
        }
    } else {
        let raw = std::fs::read_to_string(path).unwrap_or_default();
        let clipped: String = raw.chars().take(48_000).collect();
        prompt_header.push_str(&format!("\nFile contents:\n```\n{clipped}\n```\n"));
        if raw.chars().count() > 48_000 {
            prompt_header.push_str("\n(Note: file truncated at 48,000 chars for AI preview.)\n");
        }
    }

    user_parts.insert(0, json!({ "type": "text", "text": prompt_header }));

    let sys_prompt = "You are Oalo Base Data Importer. Your job is to interpret, clean, and structure the user's uploaded file and insert it directly into their Oalo Base using the provided tools.\n\
Rules:\n\
1. First inspect existing models (`oalo_list_models`) or bots (`oalo_list_bots`) as appropriate.\n\
2. For Sync table imports: reuse the target model if it exists, or create a clean snake_case model via `oalo_create_model` with appropriate field types (`string`, `text`, `integer`, `float`, `boolean`, `date`, `datetime`, `json`, `list`). Then call `oalo_write_rows` (always writes safely to `dev` staging). Every row MUST have a deterministic, URL-safe string `id`.\n\
3. For Knowledge Graph imports (or when the user uploads a policy/canon/handbook PDF meant for a bot): call `oalo_knowledge_create_node` to break the document into clean, well-titled nodes (with concise summaries and complete factual content) and optionally `oalo_knowledge_create_edge` to link related concepts.\n\
4. After inserting, respond with a concise summary of what table or bot received data, how many rows/nodes were inserted, and remind the user they can review in `dev` and click Promote when ready.";

    let mut messages: Vec<Value> = vec![
        json!({ "role": "system", "content": sys_prompt }),
        json!({ "role": "user", "content": user_parts }),
    ];

    let endpoint = format!(
        "{}/chat/completions",
        req.llm_base_url.trim_end_matches('/')
    );
    let bearer = cli_token_for_llm_base_url(&req.llm_base_url);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let tools = import_agent_tool_defs();
    let mut total_rows_written: usize = 0;
    let mut total_nodes_created: usize = 0;
    let mut last_table: Option<String> = req.target_table.clone().filter(|s| !s.trim().is_empty());

    for _round in 0..14 {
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
                emit_ev("error", msg.clone(), None, last_table, Some(total_rows_written), Some(total_nodes_created));
                return Err(msg);
            }
        };

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let snippet: String = body.chars().take(320).collect();
            let msg = format!("LLM error (HTTP {status}): {snippet}");
            emit_ev("error", msg.clone(), None, last_table, Some(total_rows_written), Some(total_nodes_created));
            return Err(msg);
        }

        let val: Value = match resp.json().await {
            Ok(v) => v,
            Err(e) => {
                let msg = format!("Invalid LLM JSON: {e}");
                emit_ev("error", msg.clone(), None, last_table, Some(total_rows_written), Some(total_nodes_created));
                return Err(msg);
            }
        };

        let msg = val
            .pointer("/choices/0/message")
            .cloned()
            .unwrap_or_else(|| json!({}));

        if let Some(text) = msg.get("content").and_then(|v| v.as_str()) {
            if !text.trim().is_empty() {
                emit_ev(
                    "text",
                    text.to_string(),
                    None,
                    last_table.clone(),
                    Some(total_rows_written),
                    Some(total_nodes_created),
                );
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
            let args: Value = serde_json::from_str(raw_args).unwrap_or_else(|_| json!({}));

            let server_url = req.server_url.clone();
            let fn_clone = fn_name.clone();
            let args_clone = args.clone();

            let tool_res = tokio::task::spawn_blocking(move || {
                execute_base_data_tool(&server_url, &fn_clone, &args_clone)
            })
            .await
            .map_err(|e| format!("Tool task panicked: {e}"))?;

            let (summary, output_str, written_delta, nodes_delta, touched_table) = tool_res;
            total_rows_written += written_delta;
            total_nodes_created += nodes_delta;
            if let Some(t) = touched_table {
                last_table = Some(t);
            }

            emit_ev(
                "tool",
                summary.clone(),
                Some(output_str.chars().take(240).collect()),
                last_table.clone(),
                Some(total_rows_written),
                Some(total_nodes_created),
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
        "AI import complete.".into(),
        None,
        last_table,
        Some(total_rows_written),
        Some(total_nodes_created),
    );
    Ok(())
}

/// Shared Base Data & Knowledge Graph tool executor (used by both the AI Data Importer
/// and the built-in `oalo-base` coding agent in `agent_runner.rs`).
pub fn execute_base_data_tool(
    server_url: &str,
    name: &str,
    args: &Value,
) -> (String, String, usize, usize, Option<String>) {
    match name {
        "oalo_list_models" => match list_base_sync_models(server_url) {
            Ok(models) => (
                format!("oalo_list_models ({} found)", models.len()),
                serde_json::to_string_pretty(&models).unwrap_or_else(|_| "[]".into()),
                0,
                0,
                None,
            ),
            Err(e) => ("oalo_list_models (error)".into(), format!("Error: {e}"), 0, 0, None),
        },
        "oalo_create_model" => {
            let model_name = args
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let fields: Vec<BaseSyncModelField> = args
                .get("fields")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|f| {
                            let fname = f.get("name").and_then(|v| v.as_str())?.to_string();
                            let ftype = f
                                .get("type")
                                .and_then(|v| v.as_str())
                                .unwrap_or("string")
                                .to_string();
                            Some(BaseSyncModelField {
                                name: fname,
                                field_type: ftype,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let owner_field = args
                .get("owner_field")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            match create_base_sync_model(CreateSyncModelRequest {
                server_url: server_url.to_string(),
                name: model_name.clone(),
                fields,
                owner_field,
            }) {
                Ok(v) => (
                    format!("oalo_create_model `{model_name}`"),
                    v.to_string(),
                    0,
                    0,
                    Some(sanitize_field_name(&model_name)),
                ),
                Err(e) => (
                    format!("oalo_create_model `{model_name}` (error)"),
                    format!("Error: {e}"),
                    0,
                    0,
                    None,
                ),
            }
        }
        "oalo_write_rows" => {
            let table = args
                .get("table")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let rows = args
                .get("rows")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            match write_rows_via_cli(server_url, &table, &rows, "dev", false) {
                Ok(v) => {
                    let written = v
                        .get("written")
                        .and_then(|x| x.as_u64())
                        .unwrap_or(rows.len() as u64) as usize;
                    (
                        format!("oalo_write_rows `{table}` ({written} rows → dev)"),
                        v.to_string(),
                        written,
                        0,
                        Some(table),
                    )
                }
                Err(e) => (
                    format!("oalo_write_rows `{table}` (error)"),
                    format!("Error: {e}"),
                    0,
                    0,
                    None,
                ),
            }
        }
        "oalo_list_bots" => match list_base_bots(server_url) {
            Ok(bots) => (
                format!("oalo_list_bots ({} found)", bots.len()),
                serde_json::to_string_pretty(&bots).unwrap_or_else(|_| "[]".into()),
                0,
                0,
                None,
            ),
            Err(e) => ("oalo_list_bots (error)".into(), format!("Error: {e}"), 0, 0, None),
        },
        "oalo_knowledge_create_node" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("node")
                .to_string();
            match create_kg_node_via_cli(server_url, args) {
                Ok(v) => (
                    format!("oalo_knowledge_create_node `{title}`"),
                    v.to_string(),
                    0,
                    1,
                    None,
                ),
                Err(e) => (
                    format!("oalo_knowledge_create_node `{title}` (error)"),
                    format!("Error: {e}"),
                    0,
                    0,
                    None,
                ),
            }
        }
        "oalo_knowledge_create_edge" => {
            let rel = args
                .get("relation")
                .and_then(|v| v.as_str())
                .unwrap_or("related_to")
                .to_string();
            match create_kg_edge_via_cli(server_url, args) {
                Ok(v) => (
                    format!("oalo_knowledge_create_edge ({rel})"),
                    v.to_string(),
                    0,
                    0,
                    None,
                ),
                Err(e) => (
                    format!("oalo_knowledge_create_edge (error)"),
                    format!("Error: {e}"),
                    0,
                    0,
                    None,
                ),
            }
        }
        other => (other.to_string(), format!("Error: unknown tool '{other}'"), 0, 0, None),
    }
}

// ── Sandboxed Postgres / pg_dump Restore (`POST /api/cli/v1/db/restore`) ────

fn scrub_secret_url(text: &str, secret_url: Option<&str>) -> String {
    let mut out = text.to_string();
    if let Some(u) = secret_url.map(str::trim).filter(|s| !s.is_empty()) {
        out = out.replace(u, "[postgres-url]");
    }
    out
}

pub async fn list_base_db_schemas(server_url: &str) -> Result<Value, String> {
    let clean = server_url.trim().trim_end_matches('/');
    let token = read_cli_token_for_server(clean)
        .ok_or_else(|| format!("No CLI token found for {clean}. Run `oalo login`."))?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let resp = client
        .get(format!("{clean}/api/cli/v1/db/schemas"))
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| format!("Failed listing Base schemas: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Base schemas HTTP {}", resp.status()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| format!("Invalid schemas JSON: {e}"))
}

pub async fn run_base_db_restore(app: AppHandle, req: DbRestoreRequest) -> Result<(), String> {
    let rid = req.request_id.clone();
    let check = req.check;
    let secret_ref = req.secret_url.as_deref();

    let emit_ev = |kind: &str,
                   phase: Option<String>,
                   message: String,
                   tables: Vec<DbRestoreTableSummary>,
                   conflicts: Vec<String>| {
        let _ = app.emit(
            "db-restore:event",
            DbRestoreEvent {
                request_id: rid.clone(),
                kind: kind.to_string(),
                phase,
                message: scrub_secret_url(&message, secret_ref),
                check,
                tables,
                conflicts,
            },
        );
    };

    let env = match req.env.as_str() {
        "prod" => "prod",
        _ => "dev",
    };
    let clean_server = req.server_url.trim().trim_end_matches('/').to_string();
    let cli_token = match read_cli_token_for_server(&clean_server) {
        Some(t) => t,
        None => {
            let msg = format!("No CLI token found for {clean_server}. Run `oalo login`.");
            emit_ev("error", None, msg.clone(), vec![], vec![]);
            return Err(msg);
        }
    };

    let mut params: Vec<(&str, String)> = vec![("env", env.to_string())];
    if let Some(app_slug) = req.app.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("app", app_slug.to_string()));
    }
    if let Some(schema) = req.schema.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("schema", schema.to_string()));
    }
    if check {
        params.push(("check", "true".to_string()));
    }

    let endpoint = format!("{clean_server}/api/cli/v1/db/restore");
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = if let Some(fpath) = req.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let meta = match std::fs::metadata(fpath) {
            Ok(m) if m.is_file() => m,
            _ => {
                let msg = format!("Dump file not found: {fpath}");
                emit_ev("error", None, msg.clone(), vec![], vec![]);
                return Err(msg);
            }
        };
        let len = meta.len();
        if len == 0 {
            let msg = "Dump file is empty.".to_string();
            emit_ev("error", None, msg.clone(), vec![], vec![]);
            return Err(msg);
        }
        if len > 10 * 1024 * 1024 * 1024 {
            let msg = "Dump file exceeds the 10 GB restore limit.".to_string();
            emit_ev("error", None, msg.clone(), vec![], vec![]);
            return Err(msg);
        }

        let fname = Path::new(fpath)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("dump.sql");
        emit_ev(
            "progress",
            Some("upload".into()),
            format!(
                "{} `{fname}` ({:.2} MB) to Base sandbox ({env})…",
                if check { "Checking" } else { "Streaming" },
                (len as f64) / (1024.0 * 1024.0)
            ),
            vec![],
            vec![],
        );

        let tokio_file = match tokio::fs::File::open(fpath).await {
            Ok(f) => f,
            Err(e) => {
                let msg = format!("Could not open dump file: {e}");
                emit_ev("error", None, msg.clone(), vec![], vec![]);
                return Err(msg);
            }
        };

        match client
            .post(&endpoint)
            .query(&params)
            .bearer_auth(&cli_token)
            .header("Content-Type", "application/octet-stream")
            .header("Content-Length", len.to_string())
            .body(reqwest::Body::from(tokio_file))
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("Upload to Base failed: {e}");
                emit_ev("error", None, msg.clone(), vec![], vec![]);
                return Err(msg);
            }
        }
    } else if let Some(url_str) = req.secret_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !(url_str.starts_with("postgres://") || url_str.starts_with("postgresql://")) {
            let msg = "Source URL must start with postgres:// or postgresql://".to_string();
            emit_ev("error", None, msg.clone(), vec![], vec![]);
            return Err(msg);
        }
        emit_ev(
            "progress",
            Some("connect".into()),
            format!(
                "{} source Postgres database against Base sandbox ({env})…",
                if check { "Checking" } else { "Copying" }
            ),
            vec![],
            vec![],
        );
        match client
            .post(&endpoint)
            .query(&params)
            .bearer_auth(&cli_token)
            .json(&json!({ "secret_url": url_str }))
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("Could not reach Base restore endpoint: {e}");
                emit_ev("error", None, msg.clone(), vec![], vec![]);
                return Err(msg);
            }
        }
    } else {
        let msg = "Provide either a local .sql/.dump file or a postgres:// URL.".to_string();
        emit_ev("error", None, msg.clone(), vec![], vec![]);
        return Err(msg);
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        let parsed_msg = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()).map(|s| s.to_string()))
            .unwrap_or_else(|| format!("Restore refused (HTTP {status}): {}", body.chars().take(240).collect::<String>()));
        emit_ev("error", None, parsed_msg.clone(), vec![], vec![]);
        return Err(parsed_msg);
    }

    // Stream NDJSON progress lines until `done` or `error`
    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut saw_terminal = false;

    while let Some(chunk_res) = stream.next().await {
        let Ok(bytes) = chunk_res else {
            break;
        };
        buf.push_str(&String::from_utf8_lossy(&bytes));
        while let Some(nl) = buf.find('\n') {
            let line = buf[..nl].trim().to_string();
            buf.drain(..=nl);
            if line.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(err_obj) = val.get("error") {
                let msg = err_obj
                    .get("message")
                    .or_else(|| err_obj.get("code"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Restore failed")
                    .to_string();
                let conflicts = err_obj
                    .get("conflicts")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|x| x.as_str().map(|s| s.to_string()))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                emit_ev("error", Some("error".into()), msg.clone(), vec![], conflicts);
                return Err(msg);
            }

            let is_done = val.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
            let phase = val.get("phase").and_then(|v| v.as_str()).map(|s| s.to_string());
            let message = val
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or(if is_done { "Complete." } else { "" })
                .to_string();
            let tables = val
                .get("tables")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|t| {
                            let name = t.get("name").and_then(|v| v.as_str())?.to_string();
                            let rows = t.get("rows").and_then(|v| v.as_u64()).unwrap_or(0);
                            let bytes = t.get("bytes").and_then(|v| v.as_u64()).unwrap_or(0);
                            Some(DbRestoreTableSummary { name, rows, bytes })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();

            if is_done {
                saw_terminal = true;
                emit_ev("done", phase, message, tables, vec![]);
            } else if !message.is_empty() {
                emit_ev("progress", phase, message, tables, vec![]);
            }
        }
    }

    if !saw_terminal {
        let msg = "Connection closed before restore finished. Run Check to inspect current state.".to_string();
        emit_ev("error", None, msg.clone(), vec![], vec![]);
        return Err(msg);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rfc4180_csv_and_applies_procedural_mapping() {
        let csv = "SKU,Product Name,Price USD,In Stock\n001,\"Oak, Coffee Table\",249.50,true\n002,\"Brass \"\"Studio\"\" Lamp\",89.00,false\n";
        let records = parse_delimited(csv, ',');
        assert_eq!(records.len(), 2);
        assert_eq!(records[0]["Product Name"], "Oak, Coffee Table");
        assert_eq!(records[1]["Product Name"], "Brass \"Studio\" Lamp");

        let mut map = HashMap::new();
        map.insert("SKU".into(), "id".into());
        map.insert("Product Name".into(), "title".into());
        map.insert("Price USD".into(), "price".into());
        map.insert("In Stock".into(), "in_stock".into());

        let out = apply_procedural_transforms(records, &map, Some("SKU"), false, true, true);
        assert_eq!(out[0]["id"], "001"); // leading zeros preserved!
        assert_eq!(out[0]["title"], "Oak, Coffee Table");
        assert_eq!(out[0]["price"], json!(249.5));
        assert_eq!(out[0]["in_stock"], json!(true));
        assert_eq!(out[1]["id"], "002");
        assert_eq!(out[1]["in_stock"], json!(false));
    }

    #[test]
    fn base64_encodes_correctly() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"oalo-base"), "b2Fsby1iYXNl");
    }
}
