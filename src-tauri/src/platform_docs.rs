use crate::llama::desktop_dir;
use crate::providers::read_cli_token_for_server;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformDocEntry {
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub markdown: String,
    #[serde(default)]
    pub related: Vec<String>,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub audience: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformDocsCache {
    #[serde(default)]
    pub server_url: Option<String>,
    #[serde(default)]
    pub generated_at: Option<String>,
    #[serde(default)]
    pub docs: Vec<PlatformDocEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlatformDocsSyncStatus {
    pub synced: bool,
    pub doc_count: usize,
    pub source: String,
    pub generated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlatformDocsContextResult {
    pub context_block: String,
    pub slugs: Vec<String>,
    pub source: String,
}

const STOP_WORDS: &[&str] = &[
    "a", "an", "and", "the", "of", "to", "in", "on", "for", "is", "are", "be", "how", "do",
    "does", "what", "with", "my", "it", "or", "by", "as", "at", "from", "i", "can", "could",
    "should", "would", "will", "use", "using", "let", "where", "see", "why", "put", "make",
    "get", "your", "you", "we", "our", "me", "this", "that", "these", "which", "when", "there",
    "into", "about", "want", "need", "have", "has", "any", "some", "up", "out", "hi", "hey",
    "hello", "thanks", "thank", "please", "ok", "okay", "yes", "no", "just", "going", "build",
    "create", "app",
];

const OFFLINE_BACKEND_TRIGGERS: &[&str] = &[
    "oalo",
    "sync",
    "firebase",
    "firestore",
    "supabase",
    "postgres",
    "postgresql",
    "database",
    "auth",
    "login",
    "oauth",
    "stripe",
    "payment",
    "billing",
    "email",
    "deploy",
    "hosting",
    "forgejo",
    "knowledge graph",
    "chatbot",
    "bot",
    "upload",
    "s3",
    "cloudfront",
    "media",
    "pdf",
    "backend",
    "realtime",
    "workflow",
    "webhook",
];

pub fn platform_docs_cache_path() -> PathBuf {
    desktop_dir().join("platform-docs.json")
}

pub fn load_cached_platform_docs() -> Option<PlatformDocsCache> {
    let raw = std::fs::read_to_string(platform_docs_cache_path()).ok()?;
    let parsed: PlatformDocsCache = serde_json::from_str(&raw).ok()?;
    if parsed.docs.is_empty() {
        return None;
    }
    Some(parsed)
}

/// Download the version-matched `priv/knowledge/bundle.json` from the user's connected
/// Oalo Base and store it in `~/.oalo/desktop/platform-docs.json` for instant offline retrieval.
pub async fn sync_platform_docs_from_base(server_url: &str) -> Result<PlatformDocsSyncStatus, String> {
    let clean = server_url.trim().trim_end_matches('/');
    if clean.is_empty() {
        return Err("Base server_url is empty".to_string());
    }
    let token = read_cli_token_for_server(clean).ok_or_else(|| {
        format!("No CLI token found for {clean}. Run `oalo login` first.")
    })?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let url = format!("{clean}/api/cli/v1/docs/bundle");
    let resp = client
        .get(&url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| format!("Could not reach {url}: {e}"))?;

    let is_json = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_ascii_lowercase().contains("json"))
        .unwrap_or(false);

    if !resp.status().is_success() || !is_json {
        // Older Base image without /docs/bundle yet (may return 404 or 200 HTML SPA fallback)
        // — keep any existing local cache cleanly.
        if let Some(existing) = load_cached_platform_docs() {
            return Ok(PlatformDocsSyncStatus {
                synced: false,
                doc_count: existing.docs.len(),
                source: "cache".to_string(),
                generated_at: existing.generated_at,
            });
        }
        return Err(if !resp.status().is_success() {
            format!("Base docs bundle returned HTTP {}", resp.status())
        } else {
            "Base does not expose /api/cli/v1/docs/bundle yet (update Base image to enable live docs sync).".to_string()
        });
    }

    let val: Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => {
            if let Some(existing) = load_cached_platform_docs() {
                return Ok(PlatformDocsSyncStatus {
                    synced: false,
                    doc_count: existing.docs.len(),
                    source: "cache".to_string(),
                    generated_at: existing.generated_at,
                });
            }
            return Err(format!("Invalid platform docs JSON: {e}"));
        }
    };

    let generated_at = val
        .get("generated_at")
        .and_then(|v| v.as_str())
        .map(String::from);

    let docs: Vec<PlatformDocEntry> = val
        .get("docs")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();

    if docs.is_empty() {
        return Err("Base returned empty platform docs bundle".to_string());
    }

    let cache = PlatformDocsCache {
        server_url: Some(clean.to_string()),
        generated_at: generated_at.clone(),
        docs,
    };
    let serialized = serde_json::to_string(&cache).map_err(|e| e.to_string())?;
    std::fs::write(platform_docs_cache_path(), serialized)
        .map_err(|e| format!("Failed writing platform-docs cache: {e}"))?;

    Ok(PlatformDocsSyncStatus {
        synced: true,
        doc_count: cache.docs.len(),
        source: "base".to_string(),
        generated_at,
    })
}

fn stem(word: &str) -> String {
    let w = word;
    if w.len() > 6 && w.ends_with("ment") {
        return w[..w.len() - 4].to_string();
    }
    if w.len() > 5 && w.ends_with("ing") {
        return w[..w.len() - 3].to_string();
    }
    if w.len() > 4 && w.ends_with("ly") {
        return w[..w.len() - 2].to_string();
    }
    if w.len() > 4 && w.ends_with("es") && !w.ends_with("ss") {
        return w[..w.len() - 2].to_string();
    }
    if w.len() > 3 && w.ends_with('s') && !w.ends_with("ss") && !w.ends_with("us") {
        return w[..w.len() - 1].to_string();
    }
    w.to_string()
}

fn extract_query_terms(query: &str) -> Vec<String> {
    let stop: HashSet<&str> = STOP_WORDS.iter().copied().collect();
    let lower = query.to_lowercase();
    let mut terms: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for raw in lower.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')) {
        if raw.len() < 2 || stop.contains(raw) {
            continue;
        }
        let s = stem(raw);
        if s.len() >= 2 && seen.insert(s.clone()) {
            terms.push(s);
        }
    }

    // Synonym expansion so external-stack terms reliably surface Oalo's equivalent docs
    let extras: &[(&str, &[&str])] = &[
        ("firebase", &["sync", "auth", "database"]),
        ("firestore", &["sync", "model", "data"]),
        ("supabase", &["sync", "postgres", "auth"]),
        ("sqlite", &["sync", "offline", "local"]),
        ("pdf", &["knowledge", "document", "upload", "media"]),
        ("s3", &["media", "upload", "storage"]),
        ("stripe", &["payment", "billing"]),
        ("rag", &["knowledge", "graph", "chatbot"]),
        ("hosting", &["deploy", "domain"]),
    ];
    for (needle, syns) in extras {
        if lower.contains(needle) {
            for syn in *syns {
                let s = stem(syn);
                if seen.insert(s.clone()) {
                    terms.push(s);
                }
            }
        }
    }

    terms
}

fn count_term_hits(haystack_lower: &str, term: &str, cap: u32) -> u32 {
    if term.is_empty() || haystack_lower.is_empty() {
        return 0;
    }
    let mut count = 0u32;
    for word in haystack_lower.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')) {
        if word.starts_with(term) {
            count += 1;
            if count >= cap {
                break;
            }
        }
    }
    count
}

pub fn search_docs_local<'a>(
    docs: &'a [PlatformDocEntry],
    query: &str,
    limit: usize,
) -> Vec<(&'a PlatformDocEntry, u32)> {
    let terms = extract_query_terms(query);
    if terms.is_empty() {
        return Vec::new();
    }

    let mut scored: Vec<(&PlatformDocEntry, u32)> = Vec::new();
    for doc in docs {
        let title_l = format!("{} {}", doc.title.to_lowercase(), doc.slug.to_lowercase());
        let summary_l = doc.summary.to_lowercase();
        let body_l = doc.markdown.to_lowercase();

        let mut score = 0u32;
        let mut matched_terms = 0usize;

        for t in &terms {
            let th = count_term_hits(&title_l, t, 3);
            let sh = count_term_hits(&summary_l, t, 3);
            let bh = count_term_hits(&body_l, t, 5);
            let term_score = th * 4 + sh * 2 + bh;
            if term_score > 0 {
                matched_terms += 1;
                score += term_score;
            }
        }

        if score == 0 {
            continue;
        }
        // Bonus for matching multiple distinct query terms
        if matched_terms >= 2 {
            score += (matched_terms as u32) * 3;
        }
        if matched_terms == terms.len() && terms.len() >= 2 {
            score += 6;
        }
        // Require a real signal (avoid noise from a single stray body mention)
        if score >= 3 {
            scored.push((doc, score));
        }
    }

    scored.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.slug.cmp(&b.0.slug)));
    scored.truncate(limit);
    scored
}

pub fn should_retrieve_platform_docs(query: &str, has_connected_base: bool) -> bool {
    let trimmed = query.trim();
    if trimmed.len() < 6 {
        return false;
    }
    if has_connected_base {
        return !extract_query_terms(trimmed).is_empty();
    }
    // Standalone offline user: stay strictly non-pushy — only retrieve when explicitly
    // mentioning Oalo or asking about backend/hosting/sync/knowledge services.
    let lower = trimmed.to_lowercase();
    OFFLINE_BACKEND_TRIGGERS.iter().any(|kw| lower.contains(kw))
}

fn format_docs_block(hits: &[(&str, &str, &str, &str)]) -> String {
    if hits.is_empty() {
        return String::new();
    }
    let parts: Vec<String> = hits
        .iter()
        .map(|(slug, title, summary, markdown)| {
            let body = if !markdown.trim().is_empty() {
                markdown.trim()
            } else {
                summary.trim()
            };
            format!("### {title} (`{slug}`)\n{body}")
        })
        .collect();

    format!(
        "<oalo_platform_docs>\nReference documentation from Oalo Base (authoritative — prefer these real Oalo APIs, endpoints, and CLI commands verbatim; never invent flags or suggest third-party replacements):\n\n{}\n</oalo_platform_docs>",
        parts.join("\n\n---\n\n")
    )
}

async fn search_base_live(
    server_url: &str,
    query: &str,
    limit: usize,
) -> Option<PlatformDocsContextResult> {
    let clean = server_url.trim().trim_end_matches('/');
    let token = read_cli_token_for_server(clean)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1400))
        .build()
        .ok()?;
    let resp = client
        .get(format!("{clean}/api/cli/v1/docs/search"))
        .query(&[
            ("q", query),
            ("limit", &limit.to_string()),
            ("include_body", "true"),
        ])
        .bearer_auth(&token)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: Value = resp.json().await.ok()?;
    let arr = val.get("hits").and_then(|v| v.as_array())?;
    if arr.is_empty() {
        return None;
    }

    let mut owned: Vec<(String, String, String, String)> = Vec::new();
    for item in arr.iter().take(limit) {
        let slug = item.get("slug").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = item.get("title").and_then(|v| v.as_str()).unwrap_or(&slug).to_string();
        let summary = item.get("summary").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let md = item.get("markdown").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if !slug.is_empty() {
            owned.push((slug, title, summary, md));
        }
    }
    if owned.is_empty() {
        return None;
    }
    let refs: Vec<(&str, &str, &str, &str)> = owned
        .iter()
        .map(|(s, t, su, m)| (s.as_str(), t.as_str(), su.as_str(), m.as_str()))
        .collect();
    let slugs = owned.iter().map(|(s, _, _, _)| s.clone()).collect();
    Some(PlatformDocsContextResult {
        context_block: format_docs_block(&refs),
        slugs,
        source: "base_live".to_string(),
    })
}

/// Retrieve relevant `<oalo_platform_docs>` passages for a chat turn.
/// Uses the local cached Base bundle (`~/.oalo/desktop/platform-docs.json`) for sub-millisecond
/// lookup (working both online and offline), and falls back to live `/api/cli/v1/docs/search`
/// when connected to a Base with no local cache yet.
pub async fn retrieve_platform_docs_context(
    query: &str,
    server_url: Option<&str>,
    has_connected_base: bool,
) -> PlatformDocsContextResult {
    if !should_retrieve_platform_docs(query, has_connected_base) {
        return PlatformDocsContextResult {
            context_block: String::new(),
            slugs: Vec::new(),
            source: "skipped".to_string(),
        };
    }

    // 1. Instant local lookup from synced Base bundle cache (<1ms)
    if let Some(cache) = load_cached_platform_docs() {
        let hits = search_docs_local(&cache.docs, query, 3);
        if !hits.is_empty() {
            let refs: Vec<(&str, &str, &str, &str)> = hits
                .iter()
                .map(|(d, _)| {
                    (
                        d.slug.as_str(),
                        d.title.as_str(),
                        d.summary.as_str(),
                        d.markdown.as_str(),
                    )
                })
                .collect();
            let slugs = hits.iter().map(|(d, _)| d.slug.clone()).collect();
            return PlatformDocsContextResult {
                context_block: format_docs_block(&refs),
                slugs,
                source: "cache".to_string(),
            };
        }
    }

    // 2. Fallback: live search on connected Base if cache wasn't synced yet
    if let Some(url) = server_url.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(live) = search_base_live(url, query, 3).await {
            return live;
        }
    }

    PlatformDocsContextResult {
        context_block: String::new(),
        slugs: Vec::new(),
        source: "none".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_oalo_sync_and_knowledge_docs_for_firebase_and_pdf_queries() {
        let docs = vec![
            PlatformDocEntry {
                slug: "sync-data-models".into(),
                title: "Oalo Sync & Offline-First Data Models".into(),
                summary: "Declarative sync models with offline cache and realtime Postgres sync.".into(),
                markdown: "# Oalo Sync\nDefine models once for offline-first sync without Firebase.".into(),
                related: vec![],
                kind: "guide".into(),
                audience: "both".into(),
            },
            PlatformDocEntry {
                slug: "knowledge-graphs".into(),
                title: "Permissioned Knowledge Graphs & PDF Uploads".into(),
                summary: "Ingest PDF documents and structured media into bot knowledge graphs.".into(),
                markdown: "# Knowledge Graphs\nUpload PDFs and media to S3 and index into graph nodes.".into(),
                related: vec![],
                kind: "concept".into(),
                audience: "both".into(),
            },
            PlatformDocEntry {
                slug: "custom-domains".into(),
                title: "Custom Domains & TLS".into(),
                summary: "Bind custom domains to deployed apps.".into(),
                markdown: "# Custom Domains\nConfigure CNAME records for TLS.".into(),
                related: vec![],
                kind: "guide".into(),
                audience: "both".into(),
            },
        ];

        let hits = search_docs_local(
            &docs,
            "Build a workout app with PDF import and Firebase Firestore sync",
            2,
        );
        assert_eq!(hits.len(), 2);
        let slugs: Vec<&str> = hits.iter().map(|(d, _)| d.slug.as_str()).collect();
        assert!(slugs.contains(&"sync-data-models"));
        assert!(slugs.contains(&"knowledge-graphs"));
    }

    #[test]
    fn respects_non_pushy_gating_for_offline_users() {
        assert!(!should_retrieve_platform_docs("hi", true));
        assert!(!should_retrieve_platform_docs("How do I write a quicksort in Rust?", false));
        assert!(should_retrieve_platform_docs("How do I add auth and realtime sync?", false));
        assert!(should_retrieve_platform_docs("How should I structure my workout app backend?", true));
    }

    #[tokio::test]
    async fn syncs_platform_docs_bundle_from_base_and_retrieves_from_cache() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_url = format!("http://127.0.0.1:{}", addr.port());

        let root = std::env::temp_dir().join(format!("oalo_docs_sync_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let creds = serde_json::json!({
            format!("{server_url}#-"): {
                "cli": { "token": "oalo_cli_docs_tok", "saved_at": "2026-12-12T00:00:00Z" }
            }
        });
        std::fs::write(root.join("credentials.json"), creds.to_string()).unwrap();
        let _guard = crate::llama::with_test_oalo_home(root.clone());

        let srv = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.contains("GET /api/cli/v1/docs/bundle"));
            assert!(req.to_ascii_lowercase().contains("authorization: bearer oalo_cli_docs_tok"));

            let body = serde_json::json!({
                "generated_at": "2026-12-12T12:00:00Z",
                "docs": [
                    {
                        "slug": "graph-gates",
                        "title": "Permissioned Knowledge Graph Gates",
                        "summary": "Attach attribute rules to graph edges so blocked branches never enter context.",
                        "markdown": "# Graph Gates\nUse `oalo kg gate` to attach attribute switches to edges.",
                        "related": [],
                        "kind": "guide",
                        "audience": "both"
                    }
                ]
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
            sock.shutdown().await.unwrap();
        });

        let status = sync_platform_docs_from_base(&server_url).await.unwrap();
        srv.await.unwrap();
        assert!(status.synced);
        assert_eq!(status.doc_count, 1);

        let cached = load_cached_platform_docs().unwrap();
        assert_eq!(cached.docs.len(), 1);
        assert_eq!(cached.docs[0].slug, "graph-gates");

        let _ = std::fs::remove_dir_all(&root);
    }
}
