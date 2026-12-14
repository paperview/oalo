mod agent_context;
mod agent_runner;
mod app_scanner;
mod base_bots;
mod chat_stream;
mod data_import;
mod design_studio;
mod diagnostics;
mod hardware;
mod harmony;
mod llama;
mod local_tools;
mod media_queue;
mod platform_docs;
mod providers;
mod store;
mod worktrees;

use agent_context::{build_context_preamble_for_project_id, install_oalo_cli};
use agent_runner::{run_shell_command, spawn_thread_turn, ProcessRegistry, RunThreadTurnRequest};
use app_scanner::{scan_all_projects, scan_project, AppFingerprint};
use base_bots::{
    delete_bot_connection, list_base_bots, list_saved_bot_connections, run_base_bot_chat_stream,
    save_bot_connection, BaseBotChatRequest, BaseBotInfo, PublicBotConnection,
    SaveBotConnectionRequest,
};
use chat_stream::{
    cancel_stream, list_hf_gguf_files, run_chat_stream, search_hf_gguf, ChatStreamRequest,
    HfGgufFile, HfModelSummary, StreamRegistry,
};
use data_import::{
    create_base_sync_model, inspect_local_file, list_base_db_schemas, list_base_sync_models,
    promote_base_sync_model, push_procedural_data, run_ai_data_import, run_base_db_restore,
    AiDataImportRequest, BaseSyncModel, CreateSyncModelRequest, DbRestoreRequest, InspectedFile,
    ProceduralPushRequest, PushDataResult,
};
use design_studio::{
    delete_design_session, list_design_sessions, load_design_session, lock_design_to_repo,
    run_design_generate, save_design_session, DesignCanvasSession, DesignGenerateRequest,
    DesignLockRepoRequest, DesignLockRepoResult, DesignSessionSummary,
};
use diagnostics::{
    build_bundle as build_diagnostic_bundle, clear_events as clear_diagnostic_events,
    list_events as list_diagnostic_events, record_event as record_diagnostic_event,
    submit_report as submit_diagnostic_report, DiagnosticBundle, DiagnosticEvent,
    SubmitDiagnosticResult,
};
use hardware::{inspect_hardware, HardwareInfo};
use harmony::{
    approve_harmony_plan, deploy_repo_to_base, distill_harmony_harness, init_harmony,
    load_squad_config, plan_harmony_with_squad, read_harmony_board, reset_harmony_tasks,
    save_squad_config, set_task_model, start_harmony_up, HarmonyBoardState, HarmonyRegistry,
    HarmonySkillInfo, HarmonySquadConfig, HarnessDistillResult, list_harmony_skills,
};
use llama::{
    bridge_log_path, delete_local_model, import_ollama_model, inspect_runtime_status,
    install_oalo_runtime, list_local_models, llama_log_path, load_runtime_prefs,
    save_runtime_prefs, scan_ollama_models, tail_log, BaseBridgeStatus, LocalGgufModel,
    ManagedLlamaStatus, OaloRuntimeStatus, OllamaModelCandidate, RuntimePrefs, SidecarManager,
};
use local_tools::{
    inspect_chat_attachment, local_base64_transform, local_list_dir, local_read_file,
    local_run_command, local_search_files, ChatAttachmentRecord, LocalToolOutput,
};
use media_queue::{
    run_ai_batch_organize, run_media_upload_queue, scan_upload_targets, AiBatchOrganizeRequest,
    QueuedFileSpec, StartUploadQueueRequest, UploadQueueRegistry,
};
use platform_docs::{
    retrieve_platform_docs_context, sync_platform_docs_from_base, PlatformDocsContextResult,
    PlatformDocsSyncStatus,
};
use providers::{discover_environment, fetch_base_models, BaseModelCatalog, LocalEnvironment};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use store::{delete_session, list_sessions, load_session, save_session, ChatSession, SessionSummary};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WindowEvent,
};
use worktrees::{
    add_project, commit_and_push, create_checkpoint, create_thread, delete_thread,
    inspect_worktree_diff, list_projects, list_threads, load_thread, merge_worktree_to_main,
    remove_project, rewind_checkpoint, save_thread, CommitPushResult, ProjectRecord, WorktreeDiff,
    WorktreeThread,
};

struct AppState {
    sidecars: SidecarManager,
    streams: Arc<StreamRegistry>,
    procs: Arc<ProcessRegistry>,
    harmony: Arc<HarmonyRegistry>,
    uploads: Arc<UploadQueueRegistry>,
    keep_in_tray: AtomicBool,
}

impl AppState {
    fn shutdown_all(&self) {
        self.sidecars.shutdown_all();
        self.procs.shutdown_all();
        self.harmony.shutdown_all();
        self.uploads.shutdown_all();
    }
}

// ── Hardware, Providers & Managed Sidecars ───────────────────────────────────

#[tauri::command]
fn get_hardware_info() -> HardwareInfo {
    inspect_hardware()
}

#[tauri::command]
async fn get_local_environment() -> LocalEnvironment {
    discover_environment().await
}

#[tauri::command]
fn start_llama_hf(
    state: State<'_, AppState>,
    repo: String,
    quant: String,
    port: Option<u16>,
    ctx_size: Option<u32>,
) -> Result<ManagedLlamaStatus, String> {
    let ctx = ctx_size.unwrap_or_else(|| load_runtime_prefs().default_ctx_size);
    state
        .sidecars
        .start_llama(repo, quant, port.unwrap_or(8080), ctx)
}

#[tauri::command]
fn stop_llama(state: State<'_, AppState>) -> ManagedLlamaStatus {
    state.sidecars.stop_llama();
    state.sidecars.llama_status_sync()
}

#[tauri::command]
async fn get_llama_status(state: State<'_, AppState>) -> Result<ManagedLlamaStatus, String> {
    let mut st = state.sidecars.llama_status_sync();
    if st.running {
        if let Some(url) = &st.base_url {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_millis(800))
                .build()
                .unwrap_or_default();
            if let Ok(resp) = client.get(format!("{url}/models")).send().await {
                st.ready = resp.status().is_success();
            }
        }
    }
    Ok(st)
}

#[tauri::command]
fn get_llama_logs() -> String {
    tail_log(&llama_log_path(), 120)
}

#[tauri::command]
fn runtime_get_status() -> OaloRuntimeStatus {
    inspect_runtime_status()
}

#[tauri::command]
fn runtime_get_prefs() -> RuntimePrefs {
    load_runtime_prefs()
}

#[tauri::command]
fn runtime_set_auto_start(enabled: bool) -> Result<RuntimePrefs, String> {
    let mut prefs = load_runtime_prefs();
    prefs.auto_start_last = enabled;
    save_runtime_prefs(&prefs)?;
    Ok(prefs)
}

#[tauri::command]
fn runtime_set_ctx_size(ctx_size: u32) -> Result<RuntimePrefs, String> {
    let mut prefs = load_runtime_prefs();
    prefs.default_ctx_size = ctx_size;
    save_runtime_prefs(&prefs)?;
    Ok(prefs)
}

#[tauri::command]
async fn runtime_install(app: AppHandle) -> Result<OaloRuntimeStatus, String> {
    install_oalo_runtime(app).await
}

#[tauri::command]
fn models_list_local() -> Vec<LocalGgufModel> {
    list_local_models()
}

#[tauri::command]
fn models_delete_local(path: String) -> Result<(), String> {
    delete_local_model(&path)
}

#[tauri::command]
fn models_start_local_file(
    state: State<'_, AppState>,
    path: String,
    display_name: Option<String>,
    port: Option<u16>,
    ctx_size: Option<u32>,
) -> Result<ManagedLlamaStatus, String> {
    let ctx = ctx_size.unwrap_or_else(|| load_runtime_prefs().default_ctx_size);
    state.sidecars.start_llama_file(
        path,
        display_name,
        port.unwrap_or(8080),
        ctx,
    )
}

#[tauri::command]
fn models_scan_ollama() -> Vec<OllamaModelCandidate> {
    scan_ollama_models()
}

#[tauri::command]
async fn models_import_ollama(
    display_name: String,
    blob_path: String,
    move_file: bool,
) -> Result<LocalGgufModel, String> {
    tokio::task::spawn_blocking(move || import_ollama_model(display_name, blob_path, move_file))
        .await
        .map_err(|e| format!("Import task error: {e}"))?
}

#[tauri::command]
fn start_base_bridge(
    state: State<'_, AppState>,
    server_url: Option<String>,
) -> Result<BaseBridgeStatus, String> {
    state.sidecars.start_bridge(server_url)
}

#[tauri::command]
fn stop_base_bridge(state: State<'_, AppState>) -> BaseBridgeStatus {
    state.sidecars.stop_bridge();
    state.sidecars.bridge_status()
}

#[tauri::command]
fn get_base_bridge_status(state: State<'_, AppState>) -> BaseBridgeStatus {
    state.sidecars.bridge_status()
}

#[tauri::command]
fn get_base_bridge_logs() -> String {
    tail_log(&bridge_log_path(), 120)
}

#[tauri::command]
fn set_keep_in_tray(state: State<'_, AppState>, enabled: bool) -> bool {
    state.keep_in_tray.store(enabled, Ordering::Relaxed);
    enabled
}

#[tauri::command]
fn get_keep_in_tray(state: State<'_, AppState>) -> bool {
    state.keep_in_tray.load(Ordering::Relaxed)
}

// ── Local AI Chat & HuggingFace ──────────────────────────────────────────────

#[tauri::command]
async fn stream_chat(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ChatStreamRequest,
) -> Result<(), String> {
    let registry = state.streams.clone();
    tokio::spawn(async move {
        let _ = run_chat_stream(app, registry, request).await;
    });
    Ok(())
}

#[tauri::command]
fn cancel_chat_stream(state: State<'_, AppState>, request_id: String) {
    cancel_stream(&state.streams, &request_id);
}

#[tauri::command]
async fn hf_search_gguf(query: String) -> Result<Vec<HfModelSummary>, String> {
    search_hf_gguf(query).await
}

#[tauri::command]
async fn hf_list_files(repo: String) -> Result<Vec<HfGgufFile>, String> {
    list_hf_gguf_files(repo).await
}

#[tauri::command]
fn sessions_list() -> Vec<SessionSummary> {
    list_sessions()
}

#[tauri::command]
fn sessions_load(id: String) -> Result<ChatSession, String> {
    load_session(&id)
}

#[tauri::command]
fn sessions_save(session: ChatSession) -> Result<ChatSession, String> {
    save_session(session)
}

#[tauri::command]
fn sessions_delete(id: String) -> Result<(), String> {
    delete_session(&id)
}

// ── Phase 2: Projects, Worktree Threads, Checkpoints, Diffs, BYO CLIs & Shell ──

#[tauri::command]
fn projects_list() -> Vec<ProjectRecord> {
    list_projects()
}

#[tauri::command]
fn projects_add(path: String) -> Result<ProjectRecord, String> {
    add_project(path)
}

#[tauri::command]
fn projects_remove(project_id: String) -> Result<(), String> {
    remove_project(&project_id)
}

#[tauri::command]
fn projects_scan_all() -> Vec<AppFingerprint> {
    scan_all_projects()
}

#[tauri::command]
fn projects_scan_one(project_id: String) -> Result<AppFingerprint, String> {
    let projs = list_projects();
    let proj = projs
        .iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    Ok(scan_project(proj))
}

#[tauri::command]
fn threads_list(project_id: Option<String>) -> Vec<WorktreeThread> {
    list_threads(project_id.as_deref())
}

#[tauri::command]
fn threads_load(id: String) -> Result<WorktreeThread, String> {
    load_thread(&id)
}

#[tauri::command]
fn threads_save(thread: WorktreeThread) -> Result<WorktreeThread, String> {
    save_thread(thread)
}

#[tauri::command]
fn threads_create(
    project_id: String,
    title: String,
    provider: String,
    model: String,
    use_worktree: bool,
) -> Result<WorktreeThread, String> {
    create_thread(project_id, title, provider, model, use_worktree)
}

#[tauri::command]
fn threads_delete(thread_id: String, remove_worktree: bool) -> Result<(), String> {
    delete_thread(&thread_id, remove_worktree)
}

#[tauri::command]
fn worktree_diff(cwd: String) -> Result<WorktreeDiff, String> {
    inspect_worktree_diff(&cwd)
}

#[tauri::command]
fn worktree_checkpoint_create(
    cwd: String,
    thread_id: String,
    label: String,
) -> Result<String, String> {
    create_checkpoint(&cwd, &thread_id, &label)
}

#[tauri::command]
fn worktree_checkpoint_rewind(cwd: String, checkpoint_ref: String) -> Result<(), String> {
    rewind_checkpoint(&cwd, &checkpoint_ref)
}

#[tauri::command]
fn worktree_commit_push(
    cwd: String,
    message: String,
    push: bool,
    open_pr: bool,
) -> Result<CommitPushResult, String> {
    commit_and_push(&cwd, &message, push, open_pr)
}

#[tauri::command]
fn worktree_merge_main(project_id: String, branch: String) -> Result<String, String> {
    merge_worktree_to_main(&project_id, &branch)
}

#[tauri::command]
fn thread_run_turn(
    app: AppHandle,
    state: State<'_, AppState>,
    request: RunThreadTurnRequest,
) -> Result<(), String> {
    spawn_thread_turn(app, state.procs.clone(), request)
}

#[tauri::command]
fn thread_cancel_turn(state: State<'_, AppState>, thread_id: String) {
    state.procs.cancel_thread(&thread_id);
}

#[tauri::command]
fn term_run_command(
    app: AppHandle,
    state: State<'_, AppState>,
    term_id: String,
    cwd: String,
    command: String,
) -> Result<(), String> {
    run_shell_command(app, state.procs.clone(), term_id, cwd, command)
}

#[tauri::command]
fn term_cancel_command(state: State<'_, AppState>, term_id: String) {
    state.procs.cancel_term(&term_id);
}

// ── Phase 3: Local Harmony (`oalo-coord`) & Oalo Base Deploy ─────────────────

#[tauri::command]
fn harmony_get_board(state: State<'_, AppState>, repo_path: String) -> HarmonyBoardState {
    let running = state.harmony.is_running(&repo_path);
    read_harmony_board(&repo_path, running)
}

#[tauri::command]
fn harmony_init_repo(repo_path: String) -> Result<String, String> {
    init_harmony(&repo_path)
}

#[tauri::command]
fn harmony_get_squad() -> HarmonySquadConfig {
    load_squad_config()
}

#[tauri::command]
fn harmony_save_squad(config: HarmonySquadConfig) -> Result<HarmonySquadConfig, String> {
    save_squad_config(config)
}

#[tauri::command]
fn harmony_list_skills(repo_path: Option<String>) -> Vec<HarmonySkillInfo> {
    list_harmony_skills(repo_path.as_deref())
}

#[tauri::command]
fn harmony_set_task_model(
    repo_path: String,
    task_id: i64,
    model_spec: Option<String>,
) -> Result<(), String> {
    set_task_model(&repo_path, task_id, model_spec)
}

#[tauri::command]
async fn harmony_plan(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_path: String,
    prompt: String,
) -> Result<(), String> {
    let reg = state.harmony.clone();
    plan_harmony_with_squad(app, reg, repo_path, prompt).await
}

#[tauri::command]
fn harmony_start_workers(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_path: String,
    workers: u8,
    publish_to_base: bool,
) -> Result<(), String> {
    start_harmony_up(app, state.harmony.clone(), repo_path, workers, publish_to_base)
}

#[tauri::command]
fn harmony_stop(state: State<'_, AppState>, repo_path: String) {
    state.harmony.stop_repo(&repo_path);
}

#[tauri::command]
fn harmony_approve(repo_path: String) -> Result<String, String> {
    approve_harmony_plan(&repo_path)
}

#[tauri::command]
fn harmony_retry(repo_path: String, task_id: Option<i64>) -> Result<String, String> {
    reset_harmony_tasks(&repo_path, task_id)
}

#[tauri::command]
fn harmony_deploy_base(app: AppHandle, repo_path: String) -> Result<(), String> {
    deploy_repo_to_base(app, repo_path)
}

#[tauri::command]
async fn harmony_distill_harness(repo_path: String) -> Result<HarnessDistillResult, String> {
    distill_harmony_harness(repo_path).await
}

// ── Local Design Studio (2D UI + 3D Scene Builder + Repo Lock) ───────────────

#[tauri::command]
fn design_sessions_list() -> Vec<DesignSessionSummary> {
    list_design_sessions()
}

#[tauri::command]
fn design_session_load(id: String) -> Result<DesignCanvasSession, String> {
    load_design_session(&id)
}

#[tauri::command]
fn design_session_save(session: DesignCanvasSession) -> Result<DesignCanvasSession, String> {
    save_design_session(session)
}

#[tauri::command]
fn design_session_delete(id: String) -> Result<(), String> {
    delete_design_session(&id)
}

#[tauri::command]
async fn design_generate(app: AppHandle, request: DesignGenerateRequest) -> Result<(), String> {
    tokio::spawn(async move {
        let _ = run_design_generate(app, request).await;
    });
    Ok(())
}

#[tauri::command]
fn design_lock_repo(request: DesignLockRepoRequest) -> Result<DesignLockRepoResult, String> {
    lock_design_to_repo(request)
}

#[tauri::command]
fn get_agent_context_preamble(project_id: Option<String>) -> String {
    build_context_preamble_for_project_id(project_id.as_deref())
}

#[tauri::command]
async fn install_oalo_cli_cmd() -> Result<String, String> {
    tokio::task::spawn_blocking(install_oalo_cli)
        .await
        .map_err(|e| format!("CLI install task failed: {e}"))?
}

#[tauri::command]
async fn base_list_bots(server_url: String) -> Result<Vec<BaseBotInfo>, String> {
    tokio::task::spawn_blocking(move || list_base_bots(&server_url))
        .await
        .map_err(|e| format!("list_base_bots task failed: {e}"))?
}

#[tauri::command]
async fn base_list_models(server_url: String) -> Result<BaseModelCatalog, String> {
    fetch_base_models(&server_url).await
}

#[tauri::command]
async fn platform_docs_sync(server_url: String) -> Result<PlatformDocsSyncStatus, String> {
    sync_platform_docs_from_base(&server_url).await
}

#[tauri::command]
async fn platform_docs_context(
    query: String,
    server_url: Option<String>,
    has_connected_base: bool,
) -> PlatformDocsContextResult {
    retrieve_platform_docs_context(&query, server_url.as_deref(), has_connected_base).await
}

#[tauri::command]
async fn data_inspect_file(path: String) -> Result<InspectedFile, String> {
    tokio::task::spawn_blocking(move || inspect_local_file(&path))
        .await
        .map_err(|e| format!("inspect task failed: {e}"))?
}

#[tauri::command]
async fn base_sync_models_list(server_url: String) -> Result<Vec<BaseSyncModel>, String> {
    tokio::task::spawn_blocking(move || list_base_sync_models(&server_url))
        .await
        .map_err(|e| format!("list_base_sync_models task failed: {e}"))?
}

#[tauri::command]
async fn base_sync_model_create(request: CreateSyncModelRequest) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || create_base_sync_model(request))
        .await
        .map_err(|e| format!("create_base_sync_model task failed: {e}"))?
}

#[tauri::command]
async fn base_data_push_procedural(request: ProceduralPushRequest) -> Result<PushDataResult, String> {
    tokio::task::spawn_blocking(move || push_procedural_data(request))
        .await
        .map_err(|e| format!("push_procedural_data task failed: {e}"))?
}

#[tauri::command]
async fn base_sync_model_promote(server_url: String, table: String) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || promote_base_sync_model(&server_url, &table))
        .await
        .map_err(|e| format!("promote_base_sync_model task failed: {e}"))?
}

#[tauri::command]
async fn base_data_import_ai(app: AppHandle, request: AiDataImportRequest) -> Result<(), String> {
    tokio::spawn(async move {
        let _ = run_ai_data_import(app, request).await;
    });
    Ok(())
}

#[tauri::command]
async fn base_db_schemas_list(server_url: String) -> Result<serde_json::Value, String> {
    list_base_db_schemas(&server_url).await
}

#[tauri::command]
async fn base_db_restore(app: AppHandle, request: DbRestoreRequest) -> Result<(), String> {
    tokio::spawn(async move {
        let _ = run_base_db_restore(app, request).await;
    });
    Ok(())
}

#[tauri::command]
async fn media_scan_targets(paths: Vec<String>) -> Result<Vec<QueuedFileSpec>, String> {
    tokio::task::spawn_blocking(move || scan_upload_targets(paths))
        .await
        .map_err(|e| format!("scan_upload_targets task failed: {e}"))?
}

#[tauri::command]
async fn media_upload_queue_start(
    app: AppHandle,
    state: State<'_, AppState>,
    request: StartUploadQueueRequest,
) -> Result<(), String> {
    let reg = state.uploads.clone();
    tokio::spawn(async move {
        let _ = run_media_upload_queue(app, reg, request).await;
    });
    Ok(())
}

#[tauri::command]
fn media_upload_queue_cancel(state: State<'_, AppState>, batch_id: String) {
    state.uploads.cancel_batch(&batch_id);
}

#[tauri::command]
async fn media_batch_organize_ai(
    app: AppHandle,
    request: AiBatchOrganizeRequest,
) -> Result<(), String> {
    tokio::spawn(async move {
        let _ = run_ai_batch_organize(app, request).await;
    });
    Ok(())
}

#[tauri::command]
fn bot_connections_list() -> Vec<PublicBotConnection> {
    list_saved_bot_connections()
}

#[tauri::command]
fn bot_connection_save(request: SaveBotConnectionRequest) -> Result<PublicBotConnection, String> {
    save_bot_connection(request)
}

#[tauri::command]
fn bot_connection_delete(id: String) -> Result<(), String> {
    delete_bot_connection(&id)
}

#[tauri::command]
async fn base_bot_chat_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    request: BaseBotChatRequest,
) -> Result<(), String> {
    let reg = state.streams.clone();
    tokio::spawn(async move {
        let _ = run_base_bot_chat_stream(app, reg, request).await;
    });
    Ok(())
}

#[tauri::command]
fn chat_inspect_attachment(path: String) -> Result<ChatAttachmentRecord, String> {
    inspect_chat_attachment(&path)
}

#[tauri::command]
fn local_list_dir_cmd(path: String, max_entries: Option<usize>) -> Result<LocalToolOutput, String> {
    local_list_dir(&path, max_entries.unwrap_or(120))
}

#[tauri::command]
fn local_read_file_cmd(
    path: String,
    offset: Option<usize>,
    max_bytes: Option<usize>,
) -> Result<LocalToolOutput, String> {
    local_read_file(&path, offset.unwrap_or(0), max_bytes.unwrap_or(48 * 1024))
}

#[tauri::command]
fn local_search_files_cmd(
    dir: String,
    query: String,
    max_matches: Option<usize>,
) -> Result<LocalToolOutput, String> {
    local_search_files(&dir, &query, max_matches.unwrap_or(60))
}

#[tauri::command]
fn local_base64_transform_cmd(
    mode: String,
    input_path: Option<String>,
    text: Option<String>,
    output_path: Option<String>,
) -> Result<LocalToolOutput, String> {
    local_base64_transform(
        &mode,
        input_path.as_deref(),
        text.as_deref(),
        output_path.as_deref(),
    )
}

#[tauri::command]
async fn local_run_command_cmd(
    command: String,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<LocalToolOutput, String> {
    local_run_command(&command, cwd.as_deref(), timeout_secs.unwrap_or(30)).await
}

#[tauri::command]
fn diagnostics_list() -> Vec<DiagnosticEvent> {
    list_diagnostic_events()
}

#[tauri::command]
fn diagnostics_record(
    severity: String,
    category: String,
    message: String,
    endpoint: Option<String>,
    status_code: Option<u16>,
    detail: Option<String>,
) -> DiagnosticEvent {
    record_diagnostic_event(
        &severity,
        &category,
        &message,
        endpoint.as_deref(),
        status_code,
        detail.as_deref(),
    )
}

#[tauri::command]
fn diagnostics_clear() {
    clear_diagnostic_events();
}

#[tauri::command]
fn diagnostics_export_bundle(
    connected_base: Option<String>,
    user_note: Option<String>,
    include_logs: Option<bool>,
) -> DiagnosticBundle {
    build_diagnostic_bundle(
        connected_base.as_deref(),
        user_note.as_deref(),
        include_logs.unwrap_or(true),
    )
}

#[tauri::command]
async fn diagnostics_submit_report(
    server_url: String,
    user_note: Option<String>,
    include_logs: Option<bool>,
) -> Result<SubmitDiagnosticResult, String> {
    submit_diagnostic_report(&server_url, user_note.as_deref(), include_logs.unwrap_or(true)).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            sidecars: SidecarManager::default(),
            streams: Arc::new(StreamRegistry::default()),
            procs: Arc::new(ProcessRegistry::default()),
            harmony: Arc::new(HarmonyRegistry::default()),
            uploads: Arc::new(UploadQueueRegistry::default()),
            keep_in_tray: AtomicBool::new(true),
        })
        .setup(|app| {
            let show_i = MenuItem::with_id(app, "show", "Open Oalo", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit Oalo", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Oalo — Local AI & Harmony")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            st.shutdown_all();
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _ = tray_builder.build(app);

            // Warm-start the user's last local GGUF in the background (non-blocking)
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                if let Some(st) = app_handle.try_state::<AppState>() {
                    let _ = st.sidecars.maybe_auto_start_last();
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let keep = app
                    .try_state::<AppState>()
                    .map(|s| s.keep_in_tray.load(Ordering::Relaxed))
                    .unwrap_or(false);
                if keep {
                    api.prevent_close();
                    let _ = window.hide();
                } else if let Some(st) = app.try_state::<AppState>() {
                    st.shutdown_all();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_hardware_info,
            get_local_environment,
            start_llama_hf,
            stop_llama,
            get_llama_status,
            get_llama_logs,
            runtime_get_status,
            runtime_get_prefs,
            runtime_set_auto_start,
            runtime_set_ctx_size,
            runtime_install,
            models_list_local,
            models_delete_local,
            models_start_local_file,
            models_scan_ollama,
            models_import_ollama,
            start_base_bridge,
            stop_base_bridge,
            get_base_bridge_status,
            get_base_bridge_logs,
            set_keep_in_tray,
            get_keep_in_tray,
            stream_chat,
            cancel_chat_stream,
            hf_search_gguf,
            hf_list_files,
            sessions_list,
            sessions_load,
            sessions_save,
            sessions_delete,
            projects_list,
            projects_add,
            projects_remove,
            projects_scan_all,
            projects_scan_one,
            threads_list,
            threads_load,
            threads_save,
            threads_create,
            threads_delete,
            worktree_diff,
            worktree_checkpoint_create,
            worktree_checkpoint_rewind,
            worktree_commit_push,
            worktree_merge_main,
            thread_run_turn,
            thread_cancel_turn,
            term_run_command,
            term_cancel_command,
            harmony_get_board,
            harmony_get_squad,
            harmony_save_squad,
            harmony_list_skills,
            harmony_set_task_model,
            harmony_init_repo,
            harmony_plan,
            harmony_start_workers,
            harmony_stop,
            harmony_approve,
            harmony_retry,
            harmony_deploy_base,
            harmony_distill_harness,
            design_sessions_list,
            design_session_load,
            design_session_save,
            design_session_delete,
            design_generate,
            design_lock_repo,
            get_agent_context_preamble,
            install_oalo_cli_cmd,
            base_list_bots,
            base_list_models,
            platform_docs_sync,
            platform_docs_context,
            data_inspect_file,
            base_sync_models_list,
            base_sync_model_create,
            base_data_push_procedural,
            base_sync_model_promote,
            base_data_import_ai,
            base_db_schemas_list,
            base_db_restore,
            media_scan_targets,
            media_upload_queue_start,
            media_upload_queue_cancel,
            media_batch_organize_ai,
            bot_connections_list,
            bot_connection_save,
            bot_connection_delete,
            base_bot_chat_stream,
            chat_inspect_attachment,
            local_list_dir_cmd,
            local_read_file_cmd,
            local_search_files_cmd,
            local_base64_transform_cmd,
            local_run_command_cmd,
            diagnostics_list,
            diagnostics_record,
            diagnostics_clear,
            diagnostics_export_bundle,
            diagnostics_submit_report,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Oalo")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(st) = app_handle.try_state::<AppState>() {
                    st.shutdown_all();
                }
            }
        });
}
