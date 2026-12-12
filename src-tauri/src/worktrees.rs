use crate::llama::desktop_dir;
use crate::providers::augmented_path;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::{create_dir_all, read_dir, read_to_string, remove_file, write};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub path: String,
    pub default_branch: String,
    pub remote_url: Option<String>,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThreadMessage {
    pub id: String,
    pub role: String, // "user" | "assistant" | "system"
    pub content: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub checkpoint_ref: Option<String>,
    pub checkpoint_label: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeThread {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub provider: String,        // "claude" | "codex" | "opencode" | "local"
    pub model: String,
    pub permission_mode: String, // "supervised" | "auto"
    pub use_worktree: bool,
    pub branch: String,
    pub cwd: String,
    pub messages: Vec<ThreadMessage>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangedFileStat {
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeDiff {
    pub branch: String,
    pub files: Vec<ChangedFileStat>,
    pub diff_text: String,
    pub has_changes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitPushResult {
    pub commit_sha: Option<String>,
    pub pushed: bool,
    pub pr_url: Option<String>,
    pub output: String,
}

fn projects_path() -> PathBuf {
    desktop_dir().join("projects.json")
}

fn threads_dir() -> PathBuf {
    let dir = desktop_dir().join("threads");
    let _ = create_dir_all(&dir);
    dir
}

fn safe_id(id: &str) -> Result<&str, String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid identifier".to_string());
    }
    Ok(id)
}

pub fn git_cmd(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("git failed to start: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Err(if !err.is_empty() { err } else { stdout })
    }
}

fn ensure_oalo_git_excluded(repo_path: &Path) {
    if let Ok(git_dir_raw) = git_cmd(repo_path, &["rev-parse", "--git-common-dir"]) {
        let git_dir = PathBuf::from(git_dir_raw.trim());
        let resolved = if git_dir.is_absolute() {
            git_dir
        } else {
            repo_path.join(git_dir)
        };
        let exclude_path = resolved.join("info").join("exclude");
        let existing = read_to_string(&exclude_path).unwrap_or_default();
        if !existing.lines().any(|l| l.trim() == ".oalo/" || l.trim() == ".oalo") {
            let mut next = existing;
            if !next.ends_with('\n') && !next.is_empty() {
                next.push('\n');
            }
            next.push_str(".oalo/\n");
            let _ = write(&exclude_path, next);
        }
    }
}

pub fn list_projects() -> Vec<ProjectRecord> {
    let Ok(raw) = read_to_string(projects_path()) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_projects(list: &[ProjectRecord]) -> Result<(), String> {
    let body = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    write(projects_path(), body).map_err(|e| format!("Failed saving projects: {e}"))
}

pub fn add_project(raw_path: String) -> Result<ProjectRecord, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Repository path is required".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_dir() {
        return Err(format!("Directory does not exist: {trimmed}"));
    }

    // Resolve git top-level root
    let root = git_cmd(&path, &["rev-parse", "--show-toplevel"])
        .map_err(|_| format!("Not a git repository: {trimmed}"))?
        .trim()
        .to_string();
    let root_path = PathBuf::from(&root);
    ensure_oalo_git_excluded(&root_path);

    let mut list = list_projects();
    if let Some(existing) = list.iter().find(|p| p.path == root) {
        return Ok(existing.clone());
    }

    let name = root_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo")
        .to_string();
    let default_branch = git_cmd(&root_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "main".to_string());
    let remote_url = git_cmd(&root_path, &["config", "--get", "remote.origin.url"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let rec = ProjectRecord {
        id: format!("proj_{}", uuid::Uuid::new_v4().simple()),
        name,
        path: root,
        default_branch,
        remote_url,
        added_at: Utc::now().to_rfc3339(),
    };
    list.push(rec.clone());
    save_projects(&list)?;
    Ok(rec)
}

pub fn remove_project(project_id: &str) -> Result<(), String> {
    let mut list = list_projects();
    list.retain(|p| p.id != project_id);
    save_projects(&list)
}

pub fn list_threads(project_id: Option<&str>) -> Vec<WorktreeThread> {
    let Ok(entries) = read_dir(threads_dir()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = read_to_string(&p) {
            if let Ok(t) = serde_json::from_str::<WorktreeThread>(&raw) {
                if project_id.is_none() || project_id == Some(t.project_id.as_str()) {
                    out.push(t);
                }
            }
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

pub fn load_thread(id: &str) -> Result<WorktreeThread, String> {
    let clean = safe_id(id)?;
    let raw = read_to_string(threads_dir().join(format!("{clean}.json")))
        .map_err(|_| format!("Thread not found: {clean}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Corrupt thread JSON: {e}"))
}

pub fn save_thread(mut thread: WorktreeThread) -> Result<WorktreeThread, String> {
    let clean = safe_id(&thread.id)?.to_string();
    thread.updated_at = Utc::now().to_rfc3339();
    let body = serde_json::to_string_pretty(&thread).map_err(|e| e.to_string())?;
    write(threads_dir().join(format!("{clean}.json")), body)
        .map_err(|e| format!("Failed saving thread: {e}"))?;
    Ok(thread)
}

pub fn create_thread(
    project_id: String,
    title: String,
    provider: String,
    model: String,
    use_worktree: bool,
) -> Result<WorktreeThread, String> {
    let projects = list_projects();
    let proj = projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| format!("Project not found: {project_id}"))?;

    let repo_path = PathBuf::from(&proj.path);
    ensure_oalo_git_excluded(&repo_path);

    let short = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let thread_id = format!("thr_{short}");
    let slug: String = title
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .chars()
        .take(28)
        .collect();
    let slug = if slug.is_empty() { "task".to_string() } else { slug };

    let (branch, cwd) = if use_worktree {
        let wt_base = repo_path.join(".oalo").join("desktop-worktrees");
        create_dir_all(&wt_base).map_err(|e| format!("Could not create worktree dir: {e}"))?;
        let wt_dir = wt_base.join(&thread_id);
        let branch_name = format!("oalo/{slug}-{short}");
        let wt_str = wt_dir.to_string_lossy().to_string();

        // Create isolated worktree off current HEAD
        git_cmd(&repo_path, &["worktree", "add", "-b", &branch_name, &wt_str, "HEAD"])
            .map_err(|e| format!("Could not create git worktree: {e}"))?;
        (branch_name, wt_str)
    } else {
        let cur_branch = git_cmd(&repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|_| proj.default_branch.clone());
        (cur_branch, proj.path.clone())
    };

    let thread = WorktreeThread {
        id: thread_id,
        project_id,
        title: if title.trim().is_empty() {
            "New Thread".to_string()
        } else {
            title.trim().to_string()
        },
        provider,
        model,
        permission_mode: "supervised".to_string(),
        use_worktree,
        branch,
        cwd,
        messages: Vec::new(),
        updated_at: Utc::now().to_rfc3339(),
    };
    save_thread(thread)
}

pub fn delete_thread(thread_id: &str, remove_worktree: bool) -> Result<(), String> {
    let clean = safe_id(thread_id)?;
    if let Ok(thread) = load_thread(clean) {
        if remove_worktree && thread.use_worktree {
            if let Some(proj) = list_projects().into_iter().find(|p| p.id == thread.project_id) {
                let repo = PathBuf::from(&proj.path);
                let _ = git_cmd(&repo, &["worktree", "remove", "--force", &thread.cwd]);
                let _ = git_cmd(&repo, &["worktree", "prune"]);
            }
        }
    }
    let path = threads_dir().join(format!("{clean}.json"));
    if path.exists() {
        remove_file(path).map_err(|e| format!("Failed deleting thread: {e}"))?;
    }
    Ok(())
}

/// Capture an exact non-destructive snapshot of the worktree (tracked + untracked) under `refs/oalo/checkpoints/...`.
pub fn create_checkpoint(cwd: &str, thread_id: &str, label: &str) -> Result<String, String> {
    let dir = PathBuf::from(cwd);
    if !dir.is_dir() {
        return Err(format!("Worktree not found: {cwd}"));
    }

    // Use a temporary git index so we never disturb the user's real staging area.
    let tmp_index = desktop_dir().join(format!("idx_{}.tmp", uuid::Uuid::new_v4().simple()));
    let head = git_cmd(&dir, &["rev-parse", "HEAD"]).ok().map(|s| s.trim().to_string());

    let add_out = Command::new("git")
        .args(["add", "-A"])
        .current_dir(&dir)
        .env("PATH", augmented_path())
        .env("GIT_INDEX_FILE", &tmp_index)
        .output()
        .map_err(|e| format!("git add failed: {e}"))?;
    if !add_out.status.success() {
        let _ = remove_file(&tmp_index);
        return Err(String::from_utf8_lossy(&add_out.stderr).to_string());
    }

    let tree_out = Command::new("git")
        .args(["write-tree"])
        .current_dir(&dir)
        .env("PATH", augmented_path())
        .env("GIT_INDEX_FILE", &tmp_index)
        .output()
        .map_err(|e| format!("git write-tree failed: {e}"))?;
    let _ = remove_file(&tmp_index);
    if !tree_out.status.success() {
        return Err(String::from_utf8_lossy(&tree_out.stderr).to_string());
    }
    let tree_sha = String::from_utf8_lossy(&tree_out.stdout).trim().to_string();

    let mut commit_args = vec!["commit-tree", &tree_sha];
    let head_str;
    if let Some(h) = head {
        head_str = h;
        commit_args.push("-p");
        commit_args.push(&head_str);
    }
    commit_args.push("-m");
    commit_args.push(label);

    let commit_sha = git_cmd(&dir, &commit_args)?.trim().to_string();
    let ts = Utc::now().timestamp_millis();
    let clean_tid = safe_id(thread_id).unwrap_or("thread");
    let ref_name = format!("refs/oalo/checkpoints/{clean_tid}/{ts}");
    git_cmd(&dir, &["update-ref", &ref_name, &commit_sha])?;
    Ok(ref_name)
}

/// Rewind the worktree working directory cleanly to a saved checkpoint ref.
pub fn rewind_checkpoint(cwd: &str, checkpoint_ref: &str) -> Result<(), String> {
    if !checkpoint_ref.starts_with("refs/oalo/checkpoints/") {
        return Err("Invalid checkpoint reference".to_string());
    }
    let dir = PathBuf::from(cwd);
    if !dir.is_dir() {
        return Err(format!("Worktree not found: {cwd}"));
    }
    let tree = format!("{checkpoint_ref}^{{tree}}");
    git_cmd(&dir, &["read-tree", "--reset", "-u", &tree])?;
    let _ = git_cmd(&dir, &["clean", "-fd", "--exclude=.oalo"]);
    Ok(())
}

pub fn inspect_worktree_diff(cwd: &str) -> Result<WorktreeDiff, String> {
    let dir = PathBuf::from(cwd);
    if !dir.is_dir() {
        return Err(format!("Directory not found: {cwd}"));
    }
    let branch = git_cmd(&dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "HEAD".to_string());

    let status_out = git_cmd(&dir, &["status", "--porcelain"]).unwrap_or_default();
    let numstat_out = git_cmd(&dir, &["diff", "HEAD", "--numstat"]).unwrap_or_default();

    let mut stats_map: std::collections::HashMap<String, (u32, u32)> =
        std::collections::HashMap::new();
    for line in numstat_out.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() >= 3 {
            let add = parts[0].parse::<u32>().unwrap_or(0);
            let del = parts[1].parse::<u32>().unwrap_or(0);
            stats_map.insert(parts[2].to_string(), (add, del));
        }
    }

    let mut files = Vec::new();
    for line in status_out.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line[..2].trim().to_string();
        let path = line[3..].trim().to_string();
        if path.starts_with(".oalo/") || path == ".oalo" {
            continue;
        }
        let (add, del) = stats_map.get(&path).copied().unwrap_or((0, 0));
        files.push(ChangedFileStat {
            path,
            status: if code == "??" { "new".to_string() } else { code },
            additions: add,
            deletions: del,
        });
    }

    let mut diff_text = git_cmd(&dir, &["diff", "HEAD"]).unwrap_or_default();
    // Append previews of untracked files so new files are immediately visible in the diff viewer.
    for f in &files {
        if f.status == "new" {
            if let Ok(content) = read_to_string(dir.join(&f.path)) {
                let preview: String = content.lines().take(120).map(|l| format!("+{l}\n")).collect();
                diff_text.push_str(&format!(
                    "\ndiff --git a/{p} b/{p}\nnew file\n--- /dev/null\n+++ b/{p}\n{preview}",
                    p = f.path
                ));
            }
        }
    }

    // Cap diff size for snappy UI rendering
    if diff_text.len() > 160_000 {
        diff_text.truncate(160_000);
        diff_text.push_str("\n\n... (diff truncated for preview)\n");
    }

    let has_changes = !files.is_empty();
    Ok(WorktreeDiff {
        branch,
        files,
        diff_text,
        has_changes,
    })
}

pub fn commit_and_push(
    cwd: &str,
    message: &str,
    push: bool,
    open_pr: bool,
) -> Result<CommitPushResult, String> {
    let dir = PathBuf::from(cwd);
    let msg = message.trim();
    if msg.is_empty() {
        return Err("Commit message is required".to_string());
    }

    let mut log = String::new();
    git_cmd(&dir, &["add", "-A"])?;
    // Never stage .oalo workspace files
    let _ = git_cmd(&dir, &["reset", "-q", "HEAD", "--", ".oalo"]);

    let status = git_cmd(&dir, &["status", "--porcelain"])?;
    let commit_sha = if !status.trim().is_empty() {
        let out = git_cmd(&dir, &["commit", "-m", msg])?;
        log.push_str(&out);
        git_cmd(&dir, &["rev-parse", "--short", "HEAD"])
            .ok()
            .map(|s| s.trim().to_string())
    } else {
        log.push_str("Working tree already clean — using latest commit.\n");
        git_cmd(&dir, &["rev-parse", "--short", "HEAD"])
            .ok()
            .map(|s| s.trim().to_string())
    };

    let mut pushed = false;
    let mut pr_url = None;

    if push || open_pr {
        let branch = git_cmd(&dir, &["rev-parse", "--abbrev-ref", "HEAD"])?
            .trim()
            .to_string();
        let push_out = git_cmd(&dir, &["push", "-u", "origin", &branch])?;
        log.push_str(&push_out);
        pushed = true;

        if open_pr {
            let gh_out = Command::new("gh")
                .args(["pr", "create", "--fill"])
                .current_dir(&dir)
                .env("PATH", augmented_path())
                .output();
            match gh_out {
                Ok(o) if o.status.success() => {
                    let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
                    log.push_str(&format!("\nPR: {s}\n"));
                    pr_url = s.lines().last().map(|l| l.trim().to_string());
                }
                Ok(o) => {
                    let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
                    log.push_str(&format!("\ngh pr create note: {err}\n"));
                }
                Err(_) => {
                    log.push_str("\nInstall GitHub CLI (`brew install gh`) for 1-click PR creation.\n");
                }
            }
        }
    }

    Ok(CommitPushResult {
        commit_sha,
        pushed,
        pr_url,
        output: log,
    })
}

pub fn merge_worktree_to_main(project_id: &str, branch: &str) -> Result<String, String> {
    if branch.starts_with('-') {
        return Err("Invalid branch name".to_string());
    }
    let proj = list_projects()
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    let repo = PathBuf::from(&proj.path);
    let out = git_cmd(&repo, &["merge", "--no-ff", branch, "-m", &format!("Merge {branch} via Oalo")])?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llama::with_test_oalo_home;

    fn init_temp_git_repo(name: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("oalo_wt_test_{name}_{}", uuid::Uuid::new_v4()));
        let oalo_home = root.join("oalo_home");
        let repo = root.join("repo");
        create_dir_all(&oalo_home).unwrap();
        create_dir_all(&repo).unwrap();

        git_cmd(&repo, &["init", "-b", "main"]).unwrap();
        git_cmd(&repo, &["config", "user.name", "Oalo Test"]).unwrap();
        git_cmd(&repo, &["config", "user.email", "test@oalo.local"]).unwrap();
        write(repo.join("README.md"), "# Demo Repo\ninitial line\n").unwrap();
        write(repo.join("app.txt"), "v1\n").unwrap();
        git_cmd(&repo, &["add", "-A"]).unwrap();
        git_cmd(&repo, &["commit", "-m", "Initial commit"]).unwrap();
        (root, oalo_home)
    }

    #[test]
    fn full_real_git_worktree_checkpoint_rewind_commit_merge_lifecycle() {
        let (root, oalo_home) = init_temp_git_repo("lifecycle");
        let repo = root.join("repo");
        let _guard = with_test_oalo_home(oalo_home);

        // 1. Add project and create a real isolated git worktree thread
        let project = add_project(repo.to_string_lossy().to_string()).unwrap();
        assert_eq!(project.default_branch, "main");
        assert_eq!(list_projects().len(), 1);

        let thread = create_thread(
            project.id.clone(),
            "Add feature X".to_string(),
            "local".to_string(),
            "test-model".to_string(),
            true,
        )
        .unwrap();
        assert!(thread.use_worktree);
        assert!(thread.branch.starts_with("oalo/add-feature-x-"));
        let wt_dir = PathBuf::from(&thread.cwd);
        assert!(wt_dir.is_dir(), "worktree directory should exist on disk");
        assert_ne!(wt_dir, repo, "worktree should be isolated from main checkout");

        // 2. Make edits (modify tracked file + add new untracked file) inside the worktree
        write(wt_dir.join("app.txt"), "v2 from worktree\n").unwrap();
        write(wt_dir.join("feature.txt"), "hello feature\n").unwrap();
        // Verify main repo checkout is completely untouched
        assert_eq!(read_to_string(repo.join("app.txt")).unwrap(), "v1\n");
        assert!(!repo.join("feature.txt").exists());

        // 3. Inspect diff — must report both modified & new files plus diff previews
        let diff = inspect_worktree_diff(&thread.cwd).unwrap();
        assert!(diff.has_changes);
        assert_eq!(diff.branch, thread.branch);
        assert!(diff.files.iter().any(|f| f.path == "app.txt" && f.additions == 1 && f.deletions == 1));
        assert!(diff.files.iter().any(|f| f.path == "feature.txt" && f.status == "new"));
        assert!(diff.diff_text.contains("+v2 from worktree"));
        assert!(diff.diff_text.contains("+hello feature"));

        // 4. Create checkpoint #1, then corrupt/add files, then rewind back to checkpoint #1
        let cp1 = create_checkpoint(&thread.cwd, &thread.id, "before risky edit").unwrap();
        assert!(cp1.starts_with("refs/oalo/checkpoints/"));

        write(wt_dir.join("app.txt"), "BROKEN CONTENT\n").unwrap();
        write(wt_dir.join("unwanted.tmp"), "junk\n").unwrap();
        assert!(wt_dir.join("unwanted.tmp").exists());

        rewind_checkpoint(&thread.cwd, &cp1).unwrap();
        assert_eq!(read_to_string(wt_dir.join("app.txt")).unwrap(), "v2 from worktree\n");
        assert_eq!(read_to_string(wt_dir.join("feature.txt")).unwrap(), "hello feature\n");
        assert!(
            !wt_dir.join("unwanted.tmp").exists(),
            "rewind_checkpoint should remove untracked files created after checkpoint"
        );

        // 5. Commit inside the worktree (local only, push=false)
        let commit_res = commit_and_push(&thread.cwd, "Implement feature X", false, false).unwrap();
        assert!(commit_res.commit_sha.is_some());
        assert!(!commit_res.pushed);
        let after_commit_diff = inspect_worktree_diff(&thread.cwd).unwrap();
        assert!(!after_commit_diff.has_changes, "worktree should be clean after commit");

        // 6. Merge worktree branch back into main and assert changes land on main
        let merge_out = merge_worktree_to_main(&project.id, &thread.branch).unwrap();
        assert!(merge_out.contains("Merge") || merge_out.contains("feature.txt"));
        assert_eq!(read_to_string(repo.join("app.txt")).unwrap(), "v2 from worktree\n");
        assert_eq!(read_to_string(repo.join("feature.txt")).unwrap(), "hello feature\n");

        // 7. Delete thread with remove_worktree=true and verify worktree directory is removed
        delete_thread(&thread.id, true).unwrap();
        assert!(!wt_dir.exists(), "worktree directory should be removed on delete_thread");
        assert!(list_threads(Some(&project.id)).is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }
}
