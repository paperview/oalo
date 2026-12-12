use crate::providers::augmented_path;
use crate::worktrees::{list_projects, ProjectRecord};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{read_dir, read_to_string};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppFingerprint {
    pub project_id: String,
    pub runtime: String,
    pub runtime_id: String,
    pub is_3d: bool,
    pub package_manager: Option<String>,
    pub dev_command: Option<String>,
    pub test_command: Option<String>,
    pub has_dockerfile: bool,
    pub branch: String,
    pub dirty_files: u32,
    pub remote_kind: String, // "local-only" | "github" | "gitlab" | "oalo-forgejo" | "other"
    pub remote_url: Option<String>,
    pub has_design_system: bool,
    pub design_system_name: Option<String>,
    pub design_swatches: Vec<String>,
    pub has_harmony: bool,
    pub detected_backends: Vec<String>,
    pub frontend_only: bool,
    pub has_oalo_config: bool,
}

fn run_git_capture(cwd: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .env("PATH", augmented_path())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

pub fn classify_remote(url: Option<&str>) -> String {
    let Some(u) = url.map(str::trim).filter(|s| !s.is_empty()) else {
        return "local-only".to_string();
    };
    let lower = u.to_lowercase();
    if lower.contains("github.com") {
        "github".to_string()
    } else if lower.contains("gitlab.com") || lower.contains("gitlab.") {
        "gitlab".to_string()
    } else if lower.contains(".oalo.ai")
        || lower.contains("oalo-forgejo")
        || lower.contains("/forgejo/")
        || lower.contains(":3000/")
    {
        "oalo-forgejo".to_string()
    } else {
        "other".to_string()
    }
}

fn read_json(path: &Path) -> Option<Value> {
    let raw = read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn pkg_has_dep(pkg: &Value, name: &str) -> bool {
    pkg.get("dependencies").and_then(|d| d.get(name)).is_some()
        || pkg
            .get("devDependencies")
            .and_then(|d| d.get(name))
            .is_some()
}

fn pkg_has_script(pkg: &Value, name: &str) -> bool {
    pkg.get("scripts")
        .and_then(|s| s.get(name))
        .and_then(|v| v.as_str())
        .is_some()
}

fn detect_js_pm(root: &Path) -> &'static str {
    if root.join("pnpm-lock.yaml").exists() {
        "pnpm"
    } else if root.join("bun.lockb").exists() || root.join("bun.lock").exists() {
        "bun"
    } else if root.join("yarn.lock").exists() {
        "yarn"
    } else {
        "npm"
    }
}

fn scan_for_3d_assets(root: &Path) -> bool {
    if root.join("scene.core.json").exists() || root.join(".oalo/design/scene.core.json").exists() {
        return true;
    }
    for sub in ["public", "assets", "src/assets", "static"] {
        let dir = root.join(sub);
        if let Ok(entries) = read_dir(dir) {
            for entry in entries.flatten().take(40) {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.ends_with(".glb")
                    || name.ends_with(".gltf")
                    || name.ends_with(".blend")
                    || name.ends_with(".hdr")
                {
                    return true;
                }
            }
        }
    }
    false
}

fn extract_design_info(root: &Path) -> (bool, Option<String>, Vec<String>) {
    let design_dir = root.join(".oalo").join("design");
    let md_path = design_dir.join("DESIGN.md");
    let tokens_path = design_dir.join("design-tokens.json");

    let has_design = md_path.exists() || tokens_path.exists();
    if !has_design {
        return (false, None, Vec::new());
    }

    let mut name: Option<String> = None;
    let mut swatches: Vec<String> = Vec::new();

    if let Ok(md) = read_to_string(&md_path) {
        for line in md.lines().take(12) {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("# ") {
                let cleaned = rest
                    .trim_start_matches("Design Language:")
                    .trim_start_matches("Design System:")
                    .trim();
                if !cleaned.is_empty() {
                    name = Some(cleaned.to_string());
                    break;
                }
            }
        }
    }

    if let Some(tok) = read_json(&tokens_path) {
        if name.is_none() {
            if let Some(n) = tok.get("name").and_then(|v| v.as_str()) {
                name = Some(n.to_string());
            }
        }
        let colors = tok.get("colors").unwrap_or(&tok);
        for key in ["bg", "surface", "accent", "secondary"] {
            if let Some(hex) = colors.get(key).and_then(|v| v.as_str()) {
                if hex.starts_with('#') {
                    swatches.push(hex.to_string());
                }
            } else if let Some(hex) = colors
                .get(key)
                .and_then(|v| v.get("$value"))
                .and_then(|v| v.as_str())
            {
                if hex.starts_with('#') {
                    swatches.push(hex.to_string());
                }
            }
        }
    }

    (true, name, swatches)
}

pub fn scan_project(project: &ProjectRecord) -> AppFingerprint {
    let root = Path::new(&project.path);

    let branch = run_git_capture(root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| project.default_branch.clone());

    let dirty_files = run_git_capture(root, &["status", "--porcelain"])
        .map(|s| s.lines().filter(|l| !l.trim().is_empty()).count() as u32)
        .unwrap_or(0);

    let live_remote = run_git_capture(root, &["remote", "get-url", "origin"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| project.remote_url.clone());
    let remote_kind = classify_remote(live_remote.as_deref());

    let has_dockerfile = root.join("Dockerfile").exists();
    let has_harmony = root.join(".coord").join("coord.db").exists()
        || root.join(".coord").is_dir();

    let (has_design_system, design_system_name, design_swatches) = extract_design_info(root);

    let mut runtime = "Repository".to_string();
    let mut runtime_id = "repo".to_string();
    let mut is_3d = scan_for_3d_assets(root);
    let mut package_manager: Option<String> = None;
    let mut dev_command: Option<String> = None;
    let mut test_command: Option<String> = None;
    let mut detected_backends: Vec<String> = Vec::new();
    let mut has_oalo_config = root.join(".oalo").exists() || root.join("oalo.json").exists();
    let mut is_frontend_app = false;

    if let Some(pkg) = read_json(&root.join("package.json")) {
        let pm = detect_js_pm(root);
        package_manager = Some(pm.to_string());
        let run_prefix = if pm == "npm" { "npm run" } else { pm };

        if pkg_has_dep(&pkg, "three")
            || pkg_has_dep(&pkg, "@react-three/fiber")
            || pkg_has_dep(&pkg, "@babylonjs/core")
            || pkg_has_dep(&pkg, "babylonjs")
            || pkg_has_dep(&pkg, "playcanvas")
        {
            is_3d = true;
        }

        if root.join("src-tauri").join("tauri.conf.json").exists()
            || pkg_has_dep(&pkg, "@tauri-apps/api")
        {
            runtime = "Tauri Desktop".to_string();
            runtime_id = "tauri".to_string();
            dev_command = Some(format!("{run_prefix} tauri dev"));
            is_frontend_app = true;
        } else if pkg_has_dep(&pkg, "next") {
            runtime = "Next.js".to_string();
            runtime_id = "nextjs".to_string();
            dev_command = Some(format!("{run_prefix} dev"));
            is_frontend_app = true;
        } else if pkg_has_dep(&pkg, "vite") && pkg_has_dep(&pkg, "react") {
            runtime = if is_3d {
                "React + Vite (3D)".to_string()
            } else {
                "React + Vite".to_string()
            };
            runtime_id = "react-vite".to_string();
            dev_command = Some(format!("{run_prefix} dev"));
            is_frontend_app = true;
        } else if pkg_has_dep(&pkg, "vite") {
            runtime = if is_3d {
                "Vite (3D)".to_string()
            } else {
                "Vite Web".to_string()
            };
            runtime_id = "react-vite".to_string();
            dev_command = Some(format!("{run_prefix} dev"));
            is_frontend_app = true;
        } else if pkg_has_dep(&pkg, "express")
            || pkg_has_dep(&pkg, "fastify")
            || pkg_has_dep(&pkg, "hono")
            || pkg_has_dep(&pkg, "koa")
        {
            runtime = "Node.js API".to_string();
            runtime_id = "node".to_string();
            if pkg_has_script(&pkg, "dev") {
                dev_command = Some(format!("{run_prefix} dev"));
            } else if pkg_has_script(&pkg, "start") {
                dev_command = Some(format!("{run_prefix} start"));
            }
            detected_backends.push("Node.js Server".to_string());
        } else {
            runtime = "Node.js".to_string();
            runtime_id = "node".to_string();
            if pkg_has_script(&pkg, "dev") {
                dev_command = Some(format!("{run_prefix} dev"));
            }
        }

        if pkg_has_script(&pkg, "test") {
            test_command = Some(format!("{pm} test"));
        } else if pkg_has_dep(&pkg, "vitest") {
            test_command = Some("npx vitest run".to_string());
        }

        if pkg_has_dep(&pkg, "@oalo-ai/sync") || pkg_has_dep(&pkg, "@oalo/sync") {
            detected_backends.push("Oalo Sync".to_string());
            has_oalo_config = true;
        }
        if pkg_has_dep(&pkg, "@supabase/supabase-js") || root.join("supabase").is_dir() {
            detected_backends.push("Supabase".to_string());
        }
        if pkg_has_dep(&pkg, "firebase") || root.join("firebase.json").exists() {
            detected_backends.push("Firebase".to_string());
        }
        if pkg_has_dep(&pkg, "prisma") || pkg_has_dep(&pkg, "@prisma/client") || root.join("prisma").is_dir() {
            detected_backends.push("Prisma DB".to_string());
        }
        if pkg_has_dep(&pkg, "drizzle-orm") {
            detected_backends.push("Drizzle DB".to_string());
        }
        if pkg_has_dep(&pkg, "pg") || pkg_has_dep(&pkg, "postgres") {
            detected_backends.push("Postgres".to_string());
        }
        if pkg_has_dep(&pkg, "better-sqlite3") || pkg_has_dep(&pkg, "sqlite3") {
            detected_backends.push("SQLite".to_string());
        }
        if pkg_has_dep(&pkg, "stripe") {
            detected_backends.push("Stripe".to_string());
        }
    } else if root.join("pubspec.yaml").exists() {
        runtime = "Flutter".to_string();
        runtime_id = "flutter".to_string();
        package_manager = Some("flutter".to_string());
        dev_command = Some("flutter run".to_string());
        test_command = Some("flutter test".to_string());
        is_frontend_app = true;
        if let Ok(pubspec) = read_to_string(root.join("pubspec.yaml")) {
            if pubspec.contains("supabase") {
                detected_backends.push("Supabase".to_string());
            }
            if pubspec.contains("firebase") {
                detected_backends.push("Firebase".to_string());
            }
            if pubspec.contains("oalo") {
                detected_backends.push("Oalo Sync".to_string());
                has_oalo_config = true;
            }
        }
    } else if root.join("mix.exs").exists() {
        runtime = "Elixir / Phoenix".to_string();
        runtime_id = "elixir".to_string();
        package_manager = Some("mix".to_string());
        dev_command = Some("mix phx.server".to_string());
        test_command = Some("mix test".to_string());
        detected_backends.push("Phoenix / Ecto".to_string());
    } else if root.join("pyproject.toml").exists() || root.join("requirements.txt").exists() {
        runtime = "Python".to_string();
        runtime_id = "python".to_string();
        package_manager = Some(if root.join("uv.lock").exists() {
            "uv".to_string()
        } else {
            "pip".to_string()
        });
        test_command = Some("pytest".to_string());
        if let Ok(py) = read_to_string(root.join("pyproject.toml"))
            .or_else(|_| read_to_string(root.join("requirements.txt")))
        {
            let low = py.to_lowercase();
            if low.contains("fastapi") || low.contains("django") || low.contains("flask") {
                detected_backends.push("Python Backend".to_string());
            }
        }
    } else if root.join("Cargo.toml").exists() {
        runtime = "Rust".to_string();
        runtime_id = "rust".to_string();
        package_manager = Some("cargo".to_string());
        dev_command = Some("cargo run".to_string());
        test_command = Some("cargo test".to_string());
    } else if root.join("go.mod").exists() {
        runtime = "Go".to_string();
        runtime_id = "go".to_string();
        package_manager = Some("go".to_string());
        dev_command = Some("go run .".to_string());
        test_command = Some("go test ./...".to_string());
    } else if root.join("index.html").exists() {
        runtime = if is_3d {
            "Static Web (3D)".to_string()
        } else {
            "Static Web".to_string()
        };
        runtime_id = "static".to_string();
        is_frontend_app = true;
    }

    let frontend_only = is_frontend_app && detected_backends.is_empty();

    AppFingerprint {
        project_id: project.id.clone(),
        runtime,
        runtime_id,
        is_3d,
        package_manager,
        dev_command,
        test_command,
        has_dockerfile,
        branch,
        dirty_files,
        remote_kind,
        remote_url: live_remote,
        has_design_system,
        design_system_name,
        design_swatches,
        has_harmony,
        detected_backends,
        frontend_only,
        has_oalo_config,
    }
}

pub fn scan_all_projects() -> Vec<AppFingerprint> {
    list_projects().iter().map(scan_project).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{create_dir_all, remove_dir_all, write};

    #[test]
    fn classifies_git_remotes_cleanly() {
        assert_eq!(classify_remote(None), "local-only");
        assert_eq!(classify_remote(Some("")), "local-only");
        assert_eq!(
            classify_remote(Some("git@github.com:oalo-ai/oalo-desktop.git")),
            "github"
        );
        assert_eq!(
            classify_remote(Some("https://gitlab.com/acme/web.git")),
            "gitlab"
        );
        assert_eq!(
            classify_remote(Some("https://acme.oalo.ai/forgejo/acme/demo-app.git")),
            "oalo-forgejo"
        );
    }

    #[test]
    fn scans_react_vite_3d_app_with_locked_design_system() {
        let tmp = std::env::temp_dir().join(format!(
            "oalo_app_scanner_test_{}",
            std::process::id()
        ));
        let _ = remove_dir_all(&tmp);
        create_dir_all(tmp.join(".oalo/design")).unwrap();
        write(
            tmp.join("package.json"),
            r#"{"name":"neon-arena","scripts":{"dev":"vite","test":"vitest run"},"dependencies":{"react":"^19.0.0","three":"^0.170.0"},"devDependencies":{"vite":"^6.0.0"}}"#,
        )
        .unwrap();
        write(
            tmp.join(".oalo/design/DESIGN.md"),
            "# Design Language: Neon Obsidian\n",
        )
        .unwrap();
        write(
            tmp.join(".oalo/design/design-tokens.json"),
            r##"{"colors":{"bg":"#090a0c","surface":"#111316","accent":"#0c9490","secondary":"#44d8b9"}}"##,
        )
        .unwrap();

        let proj = ProjectRecord {
            id: "proj_test".into(),
            name: "neon-arena".into(),
            path: tmp.to_string_lossy().to_string(),
            default_branch: "main".into(),
            remote_url: None,
            added_at: "2026-12-11T00:00:00Z".into(),
        };

        let fp = scan_project(&proj);
        assert_eq!(fp.runtime_id, "react-vite");
        assert!(fp.is_3d);
        assert!(fp.frontend_only);
        assert_eq!(fp.remote_kind, "local-only");
        assert!(fp.has_design_system);
        assert_eq!(fp.design_system_name.as_deref(), Some("Neon Obsidian"));
        assert_eq!(fp.design_swatches, vec!["#090a0c", "#111316", "#0c9490", "#44d8b9"]);
        assert_eq!(fp.dev_command.as_deref(), Some("npm run dev"));
        assert_eq!(fp.test_command.as_deref(), Some("npm test"));

        let _ = remove_dir_all(&tmp);
    }
}
