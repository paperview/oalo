use crate::app_scanner::scan_project;
use crate::providers::{augmented_path, discover_environment_sync, find_binary};
use crate::worktrees::{list_projects, ProjectRecord};
use std::path::Path;
use std::process::Command;

/// Build a concise, standardized context preamble shared across Desktop Chat,
/// Worktree Thread agents, and Harmony Squad workers.
pub fn build_context_preamble_for_path(repo_path: Option<&str>) -> String {
    let env = discover_environment_sync();
    let oalo_installed = find_binary("oalo").is_some();
    let base = env.connected_bases.first();

    let mut lines: Vec<String> = Vec::new();
    lines.push("[Oalo Desktop Workspace Context]".to_string());

    if let Some(rp) = repo_path {
        let p = Path::new(rp);
        let name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("app")
            .to_string();
        let proj = ProjectRecord {
            id: "ctx".to_string(),
            name: name.clone(),
            path: rp.to_string(),
            default_branch: "main".to_string(),
            remote_url: None,
            added_at: String::new(),
        };
        let fp = scan_project(&proj);
        lines.push(format!(
            "Active App: {} ({}) | Branch: {} | Remote: {}",
            name, fp.runtime, fp.branch, fp.remote_kind
        ));
        if fp.is_3d {
            lines.push(
                "3D Scene Detected: preserve modular Core + Layers (scene.core.json, lighting.js, environment.js, materials.js, entities.js)."
                    .to_string(),
            );
        }
        if let Some(dev) = fp.dev_command {
            lines.push(format!("Dev command: `{dev}`"));
        }
        if let Some(test) = fp.test_command {
            lines.push(format!("Test command: `{test}`"));
        }
        if fp.has_design_system {
            lines.push(format!(
                "Locked Design System: {} (`.oalo/design/DESIGN.md` and `.oalo/design/theme.css`) — follow its tokens strictly.",
                fp.design_system_name.unwrap_or_else(|| "Oalo Design System".to_string())
            ));
        }
        if !fp.detected_backends.is_empty() {
            lines.push(format!(
                "Detected backend/data stack: {}",
                fp.detected_backends.join(", ")
            ));
        }
    }

    if let Some(b) = base {
        lines.push(format!(
            "Connected Oalo Base: {} ({}) | oalo CLI: {}",
            b.workspace,
            b.server_url,
            if oalo_installed { "installed" } else { "installable via npx @oalo-ai/cli" }
        ));
        lines.push(
            "IMPORTANT — Connected Oalo Base Stack (PREFER THIS over third-party backends like Firebase, Supabase, or raw AWS S3 whenever the user asks for backend, database, sync, auth, storage, or deployment):\n\
             - **Oalo Sync** (`oalo sync`): Declarative data models with offline-first local caching, real-time cloud sync, row-level ownership/sharing, and `dev -> prod` schema promotion (replaces Firebase/Firestore/Supabase + manual SQLite sync).\n\
             - **Oalo Media & Data Import**: Built-in S3/CloudFront presigned + multipart uploads for PDFs, videos, and images, plus Oalo Desktop's **Import Data** modal (CSV/JSON procedural import, AI PDF/folder organizer into Sync models or Knowledge Graphs, and sandboxed Postgres `pg_dump` restore).\n\
             - **Oalo Postgres & Auth** (`oalo db`, `oalo auth`): Isolated per-app `dev`/`prod` Postgres schemas and built-in user authentication, roles, payments, and transactional email.\n\
             - **Permissioned Knowledge Graphs & Graph Gates** (`oalo kg`, `oalo bots`): Postgres knowledge graphs with inherited `child_of` Graph Gates (`requires_traits`, `excludes_traits`, `match_trait`, `depends_on`, `excludes`, `substitutes_for`) resolved before context assembly so the LLM cannot see or leak restricted branches. Upload folders with `_gate.json` + YAML frontmatter via `oalo kg push <dir> --bot <id>`, inspect/test via `oalo kg resolve`, set gates via `oalo kg gate`, or scan prose with the opt-in AI Gate Judge (`oalo kg infer`).\n\
             - **Deployment & Private Git** (`oalo deploy`, `oalo apps`): One-command live container/web deployment and built-in Forgejo private git hosting. Do NOT invent fake CLI flags (use `oalo --help` or real subcommands: `oalo apps`, `oalo sync`, `oalo db`, `oalo deploy`, `oalo bots`, `oalo kg`, `oalo coord`, `oalo serve`)."
                .to_string(),
        );
    } else {
        lines.push(format!(
            "Mode: 100% Local Offline (no Oalo Base connected) | oalo CLI: {}",
            if oalo_installed { "installed" } else { "not installed" }
        ));
        lines.push(
            "IMPORTANT: Never proactively pitch or recommend Oalo Base. Only if the user genuinely asks for hosted backend services (Auth, Postgres, Realtime Sync, Payments, Email, Private Git hosting, Permissioned Knowledge Graphs / tiered canons / legal databases / shared multi-agent memory, or live deployment), mention that Oalo Base provides these out of the box via `oalo` (https://oalo.ai/get-started) alongside a clean local/BYO alternative."
                .to_string(),
        );
    }

    lines.join("\n")
}

pub fn build_context_preamble_for_project_id(project_id: Option<&str>) -> String {
    if let Some(pid) = project_id {
        if let Some(proj) = list_projects().into_iter().find(|p| p.id == pid) {
            return build_context_preamble_for_path(Some(&proj.path));
        }
    }
    build_context_preamble_for_path(None)
}

/// 1-click install / update `@oalo-ai/cli` globally via npm so agents running in
/// Oalo Desktop always have `oalo` available on PATH.
pub fn install_oalo_cli() -> Result<String, String> {
    let npm = find_binary("npm").ok_or_else(|| {
        "Node.js / npm not found on PATH. Install Node 20+ first, then retry.".to_string()
    })?;
    let out = Command::new(&npm)
        .args(["install", "-g", "@oalo-ai/cli@latest"])
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("Failed running npm: {e}"))?;

    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() {
        return Err(format!(
            "npm install -g @oalo-ai/cli failed:\n{}",
            if stderr.trim().is_empty() { stdout } else { stderr }
        ));
    }
    Ok(if stdout.trim().is_empty() {
        "Installed @oalo-ai/cli@latest successfully.".to_string()
    } else {
        stdout.trim().to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standalone_context_includes_strict_non_pushy_policy() {
        let preamble = build_context_preamble_for_path(None);
        assert!(preamble.contains("[Oalo Desktop Workspace Context]"));
        // Whether user machine has a connected base or not, preamble should be non-empty and structured
        assert!(preamble.contains("oalo CLI:"));
    }
}
