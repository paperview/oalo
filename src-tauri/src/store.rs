use crate::llama::desktop_dir;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::{create_dir_all, read_dir, read_to_string, remove_file, write};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredAttachment {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    pub kind: String, // "image" | "text" | "binary"
    pub mime: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub reasoning: Option<String>,
    pub tokens: Option<u64>,
    pub tok_per_sec: Option<f64>,
    #[serde(default)]
    pub attachments: Vec<StoredAttachment>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatSession {
    pub id: String,
    pub title: String,
    pub model: String,
    pub base_url: String,
    pub system_prompt: String,
    pub temperature: f32,
    pub messages: Vec<StoredMessage>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub model: String,
    pub turn_count: usize,
    pub updated_at: String,
}

fn sessions_dir() -> PathBuf {
    let dir = desktop_dir().join("sessions");
    let _ = create_dir_all(&dir);
    dir
}

fn safe_session_path(id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid session id".to_string());
    }
    Ok(sessions_dir().join(format!("{id}.json")))
}

pub fn list_sessions() -> Vec<SessionSummary> {
    let Ok(entries) = read_dir(sessions_dir()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = read_to_string(&path) {
            if let Ok(sess) = serde_json::from_str::<ChatSession>(&raw) {
                let turn_count = sess.messages.iter().filter(|m| m.role == "user").count();
                out.push(SessionSummary {
                    id: sess.id,
                    title: sess.title,
                    model: sess.model,
                    turn_count,
                    updated_at: sess.updated_at,
                });
            }
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

pub fn load_session(id: &str) -> Result<ChatSession, String> {
    let path = safe_session_path(id)?;
    let raw = read_to_string(&path).map_err(|_| format!("Session not found: {id}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Corrupt session JSON: {e}"))
}

pub fn save_session(mut session: ChatSession) -> Result<ChatSession, String> {
    session.updated_at = Utc::now().to_rfc3339();
    let path = safe_session_path(&session.id)?;
    let body = serde_json::to_string_pretty(&session).map_err(|e| e.to_string())?;
    write(&path, body).map_err(|e| format!("Failed saving session: {e}"))?;
    Ok(session)
}

pub fn delete_session(id: &str) -> Result<(), String> {
    let path = safe_session_path(id)?;
    if path.exists() {
        remove_file(&path).map_err(|e| format!("Failed deleting session: {e}"))?;
    }
    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_reloads_lists_and_deletes_chat_history_sessions() {
        let root = std::env::temp_dir().join(format!("oalo_store_test_{}", uuid::Uuid::new_v4()));
        let _guard = crate::llama::with_test_oalo_home(root.clone());

        assert!(load_session("../bad").is_err());

        let sess = ChatSession {
            id: "chat_hist_1".into(),
            title: "Architecture Discussion".into(),
            model: "qwen3-14b".into(),
            base_url: "http://127.0.0.1:8080/v1".into(),
            system_prompt: "You are helpful.".into(),
            temperature: 0.7,
            messages: vec![
                StoredMessage {
                    id: "m1".into(),
                    role: "user".into(),
                    content: "How does Harmony work?".into(),
                    reasoning: None,
                    tokens: None,
                    tok_per_sec: None,
                    attachments: vec![],
                    created_at: "2026-12-12T00:00:00Z".into(),
                },
                StoredMessage {
                    id: "m2".into(),
                    role: "assistant".into(),
                    content: "Each task runs in an isolated git worktree.".into(),
                    reasoning: Some("Explain worktree isolation.".into()),
                    tokens: Some(12),
                    tok_per_sec: Some(45.0),
                    attachments: vec![],
                    created_at: "2026-12-12T00:00:01Z".into(),
                },
            ],
            updated_at: String::new(),
        };

        save_session(sess).unwrap();
        let list = list_sessions();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].turn_count, 1);
        assert_eq!(list[0].title, "Architecture Discussion");

        let loaded = load_session("chat_hist_1").unwrap();
        assert_eq!(loaded.messages.len(), 2);
        assert_eq!(
            loaded.messages[1].reasoning.as_deref(),
            Some("Explain worktree isolation.")
        );

        delete_session("chat_hist_1").unwrap();
        assert!(list_sessions().is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
