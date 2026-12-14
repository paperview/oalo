import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

export interface HardwareInfo {
  os: string;
  arch: string;
  total_ram_gb: number;
  available_ram_gb: number;
  cpu_cores: number;
  accelerator: string;
  recommended_quant: string;
  max_recommended_model_gb: number;
}

export interface LocalServerInfo {
  id: string;
  name: string;
  base_url: string;
  reachable: boolean;
  models: string[];
}

export interface LocalCliTool {
  id: string;
  name: string;
  path: string | null;
  installed: boolean;
  category: string;
}

export interface ConnectedBaseInfo {
  workspace: string;
  server_url: string;
  reachable: boolean;
  has_cli_token: boolean;
}

export interface BaseBotInfo {
  id: string;
  name: string;
  status: string | null;
  search_sources: string[] | null;
  server_url: string;
}

export interface PublicBotConnection {
  id: string;
  label: string;
  server_url: string;
  bot_id: string | null;
  external_ref: string;
  created_at: string;
}

export interface BaseBotConvEvent {
  request_id: string;
  connection_id: string;
  conversation_id: number;
}

export interface BaseHostedModel {
  id: string;
  label: string;
  short_label: string;
  provider: string;
  context_window: number | null;
  vision: boolean;
  is_default: boolean;
}

export interface BaseModelCatalog {
  server_url: string;
  default_model: string | null;
  privacy_mode: string;
  models: BaseHostedModel[];
}

export interface PlatformDocsSyncStatus {
  synced: boolean;
  doc_count: number;
  source: string;
  generated_at: string | null;
}

export interface PlatformDocsContextResult {
  context_block: string;
  slugs: string[];
  source: string;
}

// Base Data & File Import (Procedural Sync + AI Massage/PDF/KG)
export interface InferredColumn {
  name: string;
  inferred_type: string;
  sample: string;
}

export interface InspectedFile {
  path: string;
  file_name: string;
  ext: string;
  kind: "csv" | "tsv" | "json" | "jsonl" | "pdf" | "image" | "text" | string;
  structured: boolean;
  size_bytes: number;
  row_count: number;
  columns: InferredColumn[];
  sample_rows: Record<string, unknown>[];
  text_preview: string;
  has_id_column: boolean;
}

export interface BaseSyncModelField {
  name: string;
  field_type: string;
}

export interface BaseSyncModel {
  name: string;
  fields: BaseSyncModelField[];
  owner_field: string | null;
  shared: boolean;
}

export interface PushDataResult {
  table: string;
  env: string;
  dry_run: boolean;
  rows_prepared: number;
  written: number;
  skipped: number;
  failed_count: number;
  preview_rows: Record<string, unknown>[];
  raw_output: unknown;
}

export interface DataImportEvent {
  request_id: string;
  kind: "status" | "tool" | "text" | "done" | "error" | string;
  text: string;
  summary: string | null;
  table: string | null;
  rows_written: number | null;
  nodes_created: number | null;
}

// Folder & Multipart S3 Upload Queue
export interface QueuedFileSpec {
  id: string;
  path: string;
  relative_path: string;
  file_name: string;
  ext: string;
  content_type: string;
  category: "video" | "pdf" | "image" | "audio" | "data" | "document" | string;
  size_bytes: number;
}

export interface MediaQueueProgressEvent {
  batch_id: string;
  file_id: string;
  status: "uploading" | "registering" | "uploaded" | "failed" | "cancelled" | string;
  bytes_uploaded: number;
  size_bytes: number;
  progress_pct: number;
  part_done: number | null;
  total_parts: number | null;
  public_url: string | null;
  s3_key: string | null;
  error: string | null;
}

export interface MediaQueueBatchDoneEvent {
  batch_id: string;
  uploaded_count: number;
  failed_count: number;
  cancelled: boolean;
}

export interface UploadedBatchItem {
  relative_path: string;
  file_name: string;
  category: string;
  content_type: string;
  size_bytes: number;
  public_url: string;
  s3_key: string;
  local_path: string;
}

export interface DbRestoreTableSummary {
  name: string;
  rows: number;
  bytes: number;
}

export interface DbRestoreEvent {
  request_id: string;
  kind: "progress" | "done" | "error" | string;
  phase: string | null;
  message: string;
  check: boolean;
  tables: DbRestoreTableSummary[];
  conflicts: string[];
}

export interface LocalEnvironment {
  servers: LocalServerInfo[];
  clis: LocalCliTool[];
  connected_bases: ConnectedBaseInfo[];
}

export interface ManagedLlamaStatus {
  running: boolean;
  repo: string | null;
  quant: string | null;
  port: number;
  base_url: string | null;
  pid: number | null;
  log_path: string;
  ready: boolean;
}

export interface BaseBridgeStatus {
  running: boolean;
  pid: number | null;
  log_path: string;
}

export interface HfModelSummary {
  id: string;
  downloads: number;
  likes: number;
  last_modified: string | null;
  tags: string[];
}

export interface HfGgufFile {
  filename: string;
  quant: string;
  size_gb: number;
  fit: "fits" | "tight" | "too_large" | string;
}

export interface OaloRuntimeStatus {
  installed: boolean;
  source: "oalo_managed" | "system_path" | "missing" | string;
  binary_path: string | null;
  version: string | null;
  models_dir: string;
  total_models_gb: number;
  model_count: number;
  platform_supported: boolean;
}

export interface RuntimeInstallProgress {
  stage: "fetching" | "downloading" | "extracting" | "verifying" | "done" | "error" | string;
  message: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  done: boolean;
  error: string | null;
}

export interface LocalGgufModel {
  id: string;
  name: string;
  filename: string;
  path: string;
  size_bytes: number;
  size_gb: number;
  source: "oalo_library" | "hf_cache" | string;
  quant: string | null;
}

export interface OllamaModelCandidate {
  name: string;
  tag: string;
  display_name: string;
  blob_path: string;
  size_bytes: number;
  size_gb: number;
  already_in_oalo: boolean;
}

export interface LastLocalModel {
  kind: "file" | "hf" | string;
  target: string;
  display_name: string;
  quant: string;
  port: number;
  ctx_size: number;
}

export interface RuntimePrefs {
  auto_start_last: boolean;
  default_ctx_size: number;
  last_model: LastLocalModel | null;
}

export interface ChatImagePart {
  data_url: string;
  detail?: string;
}

export interface ChatAttachmentRecord {
  id: string;
  name: string;
  path?: string | null;
  kind: "image" | "text" | "binary" | string;
  mime: string;
  size_bytes: number;
  data_url?: string | null;
  text_preview?: string | null;
  truncated?: boolean;
}

export interface StoredAttachment {
  id: string;
  name: string;
  path?: string | null;
  kind: "image" | "text" | "binary" | string;
  mime: string;
  size_bytes: number;
  data_url?: string | null;
}

export interface LocalToolOutput {
  ok: boolean;
  summary: string;
  output: string;
  exit_code?: number | null;
  truncated?: boolean;
  written_path?: string | null;
  detected_kind?: string | null;
}

export interface DiagnosticEvent {
  id: string;
  at: string;
  severity: "error" | "warning" | "info" | string;
  category: string;
  message: string;
  endpoint?: string | null;
  status_code?: number | null;
  detail?: string | null;
}

export interface DiagnosticBundle {
  app_version: string;
  os: string;
  arch: string;
  generated_at: string;
  connected_base: string | null;
  user_note: string | null;
  recent_events: DiagnosticEvent[];
  bridge_log_tail?: string | null;
  llama_log_tail?: string | null;
}

export interface SubmitDiagnosticResult {
  report_id: string;
  created_at?: string | null;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning?: string | null;
  tokens?: number | null;
  tok_per_sec?: number | null;
  attachments?: StoredAttachment[];
  created_at: string;
}

export interface ChatSession {
  id: string;
  title: string;
  model: string;
  base_url: string;
  system_prompt: string;
  temperature: number;
  messages: StoredMessage[];
  updated_at: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  model: string;
  turn_count: number;
  updated_at: string;
}

export interface ChatChunkEvent {
  request_id: string;
  delta_content: string;
  delta_reasoning: string;
}

export interface ChatDoneEvent {
  request_id: string;
  tokens: number;
  elapsed_ms: number;
  tok_per_sec: number;
  cancelled: boolean;
}

export interface ChatErrorEvent {
  request_id: string;
  error: string;
}

// ── Phase 2: Projects, Worktree Threads, Diffs, Checkpoints & Shell ──────────

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  default_branch: string;
  remote_url: string | null;
  added_at: string;
}

export interface AppFingerprint {
  project_id: string;
  runtime: string;
  runtime_id: string;
  is_3d: boolean;
  package_manager: string | null;
  dev_command: string | null;
  test_command: string | null;
  has_dockerfile: boolean;
  branch: string;
  dirty_files: number;
  remote_kind: "local-only" | "github" | "gitlab" | "oalo-forgejo" | "other" | string;
  remote_url: string | null;
  has_design_system: boolean;
  design_system_name: string | null;
  design_swatches: string[];
  has_harmony: boolean;
  detected_backends: string[];
  frontend_only: boolean;
  has_oalo_config: boolean;
}

export interface ThreadMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  provider?: string | null;
  model?: string | null;
  checkpoint_ref?: string | null;
  checkpoint_label?: string | null;
  created_at: string;
}

export interface WorktreeThread {
  id: string;
  project_id: string;
  title: string;
  provider: string;
  model: string;
  permission_mode: "supervised" | "auto" | string;
  use_worktree: boolean;
  branch: string;
  cwd: string;
  messages: ThreadMessage[];
  updated_at: string;
}

export interface ChangedFileStat {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface WorktreeDiff {
  branch: string;
  files: ChangedFileStat[];
  diff_text: string;
  has_changes: boolean;
}

export interface CommitPushResult {
  commit_sha: string | null;
  pushed: boolean;
  pr_url: string | null;
  output: string;
}

export interface ThreadChunkEvent {
  thread_id: string;
  text: string;
  stream: "stdout" | "stderr" | string;
}

export interface ThreadDoneEvent {
  thread_id: string;
  exit_code: number;
  checkpoint_before: string | null;
  checkpoint_after: string | null;
}

export interface TermOutputEvent {
  term_id: string;
  text: string;
}

export interface TermDoneEvent {
  term_id: string;
  exit_code: number;
}

// ── Phase 3: Local Harmony (`oalo-coord`) ────────────────────────────────────

export interface SquadMemberSpec {
  kind: "cli" | "local" | "none" | string;
  provider: string;
  base_url: string | null;
  model: string | null;
  skills?: string[];
}

export interface HarmonySkillInfo {
  slug: string;
  name: string;
  description: string;
  scope: "repo" | "global" | string;
  path: string;
}

export interface HarmonySquadConfig {
  architect: SquadMemberSpec;
  executor: SquadMemberSpec;
  reviewer: SquadMemberSpec;
  pipeline_mode?: "harness_pipeline" | "standard" | "pr_review" | string;
  enforce_owned_paths?: boolean;
  require_verify?: boolean;
  verify_cmd?: string | null;
}

export interface HarnessDistillResult {
  rules_added: string[];
  total_rules: number;
  rules_path: string;
  claude_md_updated: boolean;
}

export interface HarmonyTaskRow {
  id: number;
  slug: string;
  title: string;
  state: string;
  model: string | null;
  waits_on: number[];
  merge_state: string | null;
  merge_commit: string | null;
  reopen_count: number;
  feedback: string | null;
  writes?: string[];
  read_only?: boolean;
}

export interface HarmonyEventRow {
  id: number;
  at: number;
  kind: string;
  task_id: number | null;
  detail: string;
}

export interface HarmonyBoardState {
  initialized: boolean;
  running: boolean;
  plan_state: string;
  design: string | null;
  tasks: HarmonyTaskRow[];
  events: HarmonyEventRow[];
}

export interface HarmonyLogEvent {
  repo_path: string;
  line: string;
}

export interface HarmonyExitEvent {
  repo_path: string;
  exit_code: number;
}

export const isTauri = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * React StrictMode / fast-unmount safe scope for async Tauri `listen()` calls.
 * If `dispose()` runs before `listen()` resolves, the late-arriving `UnlistenFn`
 * is invoked immediately instead of leaking a duplicate listener.
 */
export function createListenerScope() {
  let disposed = false;
  const unsubs: UnlistenFn[] = [];
  return {
    add(promise: Promise<UnlistenFn>) {
      promise
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unsubs.push(unlisten);
          }
        })
        .catch(() => {});
    },
    dispose() {
      disposed = true;
      for (const fn of unsubs.splice(0)) {
        try {
          fn();
        } catch {}
      }
    },
  };
}

export const getHardwareInfo = () => invoke<HardwareInfo>("get_hardware_info");
export const getLocalEnvironment = () => invoke<LocalEnvironment>("get_local_environment");

export const startLlamaHf = (repo: string, quant: string, port = 8080, ctxSize?: number | null) =>
  invoke<ManagedLlamaStatus>("start_llama_hf", {
    repo,
    quant,
    port,
    ctxSize: ctxSize ?? null,
  });
export const startLlamaLocalFile = (
  path: string,
  displayName?: string | null,
  port = 8080,
  ctxSize?: number | null,
) =>
  invoke<ManagedLlamaStatus>("models_start_local_file", {
    path,
    displayName: displayName ?? null,
    port,
    ctxSize: ctxSize ?? null,
  });
export const stopLlama = () => invoke<ManagedLlamaStatus>("stop_llama");
export const getLlamaStatus = () => invoke<ManagedLlamaStatus>("get_llama_status");
export const getLlamaLogs = () => invoke<string>("get_llama_logs");

export const getOaloRuntimeStatus = () => invoke<OaloRuntimeStatus>("runtime_get_status");
export const getRuntimePrefs = () => invoke<RuntimePrefs>("runtime_get_prefs");
export const setRuntimeAutoStart = (enabled: boolean) =>
  invoke<RuntimePrefs>("runtime_set_auto_start", { enabled });
export const setRuntimeCtxSize = (ctxSize: number) =>
  invoke<RuntimePrefs>("runtime_set_ctx_size", { ctxSize });
export const installOaloRuntime = () => invoke<OaloRuntimeStatus>("runtime_install");
export const onRuntimeInstallProgress = (
  cb: (e: RuntimeInstallProgress) => void,
): Promise<UnlistenFn> =>
  listen<RuntimeInstallProgress>("runtime:install_progress", (ev) => cb(ev.payload));

export const listLocalModels = () => invoke<LocalGgufModel[]>("models_list_local");
export const deleteLocalModel = (path: string) => invoke<void>("models_delete_local", { path });
export const scanOllamaModels = () => invoke<OllamaModelCandidate[]>("models_scan_ollama");
export const importOllamaModel = (displayName: string, blobPath: string, moveFile: boolean) =>
  invoke<LocalGgufModel>("models_import_ollama", { displayName, blobPath, moveFile });

export const startBaseBridge = (serverUrl?: string | null) =>
  invoke<BaseBridgeStatus>("start_base_bridge", { serverUrl: serverUrl ?? null });
export const stopBaseBridge = () => invoke<BaseBridgeStatus>("stop_base_bridge");
export const getBaseBridgeStatus = () => invoke<BaseBridgeStatus>("get_base_bridge_status");
export const getBaseBridgeLogs = () => invoke<string>("get_base_bridge_logs");

export const getKeepInTray = () => invoke<boolean>("get_keep_in_tray");
export const setKeepInTray = (enabled: boolean) => invoke<boolean>("set_keep_in_tray", { enabled });

export const hfSearchGguf = (query: string) => invoke<HfModelSummary[]>("hf_search_gguf", { query });
export const hfListFiles = (repo: string) => invoke<HfGgufFile[]>("hf_list_files", { repo });

export const listSessions = () => invoke<SessionSummary[]>("sessions_list");
export const loadSession = (id: string) => invoke<ChatSession>("sessions_load", { id });
export const saveSession = (session: ChatSession) => invoke<ChatSession>("sessions_save", { session });
export const deleteSession = (id: string) => invoke<void>("sessions_delete", { id });

export const streamChat = (request: {
  request_id: string;
  base_url: string;
  model: string;
  messages: Array<{ role: string; content: string; images?: ChatImagePart[] }>;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
}) => invoke<void>("stream_chat", { request });

export const inspectChatAttachment = (path: string) =>
  invoke<ChatAttachmentRecord>("chat_inspect_attachment", { path });
export const localListDir = (path: string, maxEntries?: number) =>
  invoke<LocalToolOutput>("local_list_dir_cmd", { path, maxEntries: maxEntries ?? 120 });
export const localReadFile = (path: string, offset?: number, maxBytes?: number) =>
  invoke<LocalToolOutput>("local_read_file_cmd", {
    path,
    offset: offset ?? 0,
    maxBytes: maxBytes ?? 48 * 1024,
  });
export const localSearchFiles = (dir: string, query: string, maxMatches?: number) =>
  invoke<LocalToolOutput>("local_search_files_cmd", { dir, query, maxMatches: maxMatches ?? 60 });
export const localBase64Transform = (params: {
  mode: "decode" | "encode";
  inputPath?: string | null;
  text?: string | null;
  outputPath?: string | null;
}) =>
  invoke<LocalToolOutput>("local_base64_transform_cmd", {
    mode: params.mode,
    inputPath: params.inputPath ?? null,
    text: params.text ?? null,
    outputPath: params.outputPath ?? null,
  });
export const localRunCommand = (command: string, cwd?: string | null, timeoutSecs?: number) =>
  invoke<LocalToolOutput>("local_run_command_cmd", {
    command,
    cwd: cwd ?? null,
    timeoutSecs: timeoutSecs ?? 30,
  });

export const listDiagnostics = () => invoke<DiagnosticEvent[]>("diagnostics_list");
export const recordDiagnostic = (params: {
  severity?: "error" | "warning" | "info";
  category: string;
  message: string;
  endpoint?: string | null;
  statusCode?: number | null;
  detail?: string | null;
}) =>
  invoke<DiagnosticEvent>("diagnostics_record", {
    severity: params.severity || "error",
    category: params.category,
    message: params.message,
    endpoint: params.endpoint ?? null,
    statusCode: params.statusCode ?? null,
    detail: params.detail ?? null,
  });
export const clearDiagnostics = () => invoke<void>("diagnostics_clear");
export const exportDiagnosticBundle = (params: {
  connectedBase?: string | null;
  userNote?: string | null;
  includeLogs?: boolean;
}) =>
  invoke<DiagnosticBundle>("diagnostics_export_bundle", {
    connectedBase: params.connectedBase ?? null,
    userNote: params.userNote ?? null,
    includeLogs: params.includeLogs ?? true,
  });
export const submitDiagnosticReport = (params: {
  serverUrl: string;
  userNote?: string | null;
  includeLogs?: boolean;
}) =>
  invoke<SubmitDiagnosticResult>("diagnostics_submit_report", {
    serverUrl: params.serverUrl,
    userNote: params.userNote ?? null,
    includeLogs: params.includeLogs ?? true,
  });

export const cancelChatStream = (requestId: string) =>
  invoke<void>("cancel_chat_stream", { requestId });

export const onChatChunk = (cb: (e: ChatChunkEvent) => void): Promise<UnlistenFn> =>
  listen<ChatChunkEvent>("chat:chunk", (ev) => cb(ev.payload));

export const onChatDone = (cb: (e: ChatDoneEvent) => void): Promise<UnlistenFn> =>
  listen<ChatDoneEvent>("chat:done", (ev) => cb(ev.payload));

export const onChatError = (cb: (e: ChatErrorEvent) => void): Promise<UnlistenFn> =>
  listen<ChatErrorEvent>("chat:error", (ev) => cb(ev.payload));

// Phase 2 invokes
export const listProjects = () => invoke<ProjectRecord[]>("projects_list");
export const addProject = (path: string) => invoke<ProjectRecord>("projects_add", { path });
export const removeProject = (projectId: string) => invoke<void>("projects_remove", { projectId });
export const scanAllProjects = () => invoke<AppFingerprint[]>("projects_scan_all");
export const scanProject = (projectId: string) =>
  invoke<AppFingerprint>("projects_scan_one", { projectId });

export const listThreads = (projectId?: string) =>
  invoke<WorktreeThread[]>("threads_list", { projectId: projectId ?? null });
export const loadThread = (id: string) => invoke<WorktreeThread>("threads_load", { id });
export const saveThread = (thread: WorktreeThread) =>
  invoke<WorktreeThread>("threads_save", { thread });
export const createThread = (
  projectId: string,
  title: string,
  provider: string,
  model: string,
  useWorktree: boolean,
) => invoke<WorktreeThread>("threads_create", { projectId, title, provider, model, useWorktree });
export const deleteThread = (threadId: string, removeWorktree: boolean) =>
  invoke<void>("threads_delete", { threadId, removeWorktree });

export const getWorktreeDiff = (cwd: string) => invoke<WorktreeDiff>("worktree_diff", { cwd });
export const createWorktreeCheckpoint = (cwd: string, threadId: string, label: string) =>
  invoke<string>("worktree_checkpoint_create", { cwd, threadId, label });
export const rewindWorktreeCheckpoint = (cwd: string, checkpointRef: string) =>
  invoke<void>("worktree_checkpoint_rewind", { cwd, checkpointRef });
export const commitAndPushWorktree = (
  cwd: string,
  message: string,
  push: boolean,
  openPr: boolean,
) => invoke<CommitPushResult>("worktree_commit_push", { cwd, message, push, openPr });
export const mergeWorktreeToMain = (projectId: string, branch: string) =>
  invoke<string>("worktree_merge_main", { projectId, branch });

export const runThreadTurn = (request: {
  thread_id: string;
  cwd: string;
  provider: string;
  model?: string | null;
  base_server_url?: string | null;
  permission_mode: string;
  prompt: string;
}) => invoke<void>("thread_run_turn", { request });
export const cancelThreadTurn = (threadId: string) =>
  invoke<void>("thread_cancel_turn", { threadId });

export const onThreadChunk = (cb: (e: ThreadChunkEvent) => void): Promise<UnlistenFn> =>
  listen<ThreadChunkEvent>("thread:chunk", (ev) => cb(ev.payload));
export const onThreadDone = (cb: (e: ThreadDoneEvent) => void): Promise<UnlistenFn> =>
  listen<ThreadDoneEvent>("thread:done", (ev) => cb(ev.payload));

export const runTermCommand = (termId: string, cwd: string, command: string) =>
  invoke<void>("term_run_command", { termId, cwd, command });
export const cancelTermCommand = (termId: string) =>
  invoke<void>("term_cancel_command", { termId });
export const onTermOutput = (cb: (e: TermOutputEvent) => void): Promise<UnlistenFn> =>
  listen<TermOutputEvent>("term:output", (ev) => cb(ev.payload));
export const onTermDone = (cb: (e: TermDoneEvent) => void): Promise<UnlistenFn> =>
  listen<TermDoneEvent>("term:done", (ev) => cb(ev.payload));

// Phase 3 invokes (Local Harmony + Base Deploy)
export const getHarmonyBoard = (repoPath: string) =>
  invoke<HarmonyBoardState>("harmony_get_board", { repoPath });
export const getHarmonySquad = () => invoke<HarmonySquadConfig>("harmony_get_squad");
export const saveHarmonySquad = (config: HarmonySquadConfig) =>
  invoke<HarmonySquadConfig>("harmony_save_squad", { config });
export const listHarmonySkills = (repoPath?: string) =>
  invoke<HarmonySkillInfo[]>("harmony_list_skills", { repoPath: repoPath ?? null });
export const setHarmonyTaskModel = (
  repoPath: string,
  taskId: number,
  modelSpec: string | null,
) => invoke<void>("harmony_set_task_model", { repoPath, taskId, modelSpec });
export const initHarmonyRepo = (repoPath: string) =>
  invoke<string>("harmony_init_repo", { repoPath });
export const planHarmony = (repoPath: string, prompt: string) =>
  invoke<void>("harmony_plan", { repoPath, prompt });
export const startHarmonyWorkers = (
  repoPath: string,
  workers: number,
  publishToBase: boolean,
) => invoke<void>("harmony_start_workers", { repoPath, workers, publishToBase });
export const stopHarmony = (repoPath: string) => invoke<void>("harmony_stop", { repoPath });
export const approveHarmony = (repoPath: string) => invoke<string>("harmony_approve", { repoPath });
export const retryHarmony = (repoPath: string, taskId?: number | null) =>
  invoke<string>("harmony_retry", { repoPath, taskId: taskId ?? null });
export const distillHarmonyHarness = (repoPath: string) =>
  invoke<HarnessDistillResult>("harmony_distill_harness", { repoPath });
export const deployRepoToBase = (repoPath: string) =>
  invoke<void>("harmony_deploy_base", { repoPath });

export const onHarmonyLog = (cb: (e: HarmonyLogEvent) => void): Promise<UnlistenFn> =>
  listen<HarmonyLogEvent>("harmony:log", (ev) => cb(ev.payload));
export const onHarmonyExit = (cb: (e: HarmonyExitEvent) => void): Promise<UnlistenFn> =>
  listen<HarmonyExitEvent>("harmony:exit", (ev) => cb(ev.payload));

// Local Design Studio (2D UI + 3D Scene Builder + Repo Lock)
export interface Scene3dLayers {
  core_json: string;
  lighting: string;
  environment: string;
  materials: string;
  entities: string;
}

export interface DesignPinRecord {
  id: string;
  artboard_id: string;
  pin_number: number;
  x_pct: number;
  y_pct: number;
  selector: string;
  element_text: string;
  note: string;
}

export interface DesignTokensBundle {
  intent?: {
    palette_id?: string;
    brand_hue?: number;
    accent_hue?: number;
    chroma?: number;
    warmth?: number;
    mode?: "light" | "dark";
    font_pairing_id?: string;
    radius?: "sharp" | "subtle" | "md" | "soft";
    nudged_fields?: string[];
  };
  colors?: Record<string, string>;
  typography?: {
    pairing_id?: string;
    pairing_name?: string;
    display_font?: string;
    body_font?: string;
    mono_font?: string;
    display_weight?: string;
    display_tracking?: string;
    google_fonts_url?: string;
  };
  radius?: Record<string, string>;
}

export interface DesignArtboardRecord {
  id: string;
  parent_ids: string[];
  lens: string;
  title: string;
  rationale: string;
  status: "ready" | "generating" | "error";
  model_label: string;
  html: string;
  scene_layers: Scene3dLayers | null;
  tokens: DesignTokensBundle;
  pos_x: number;
  pos_y: number;
  branch_name: string | null;
  error: string | null;
  created_at: string;
}

export interface DesignCanvasSession {
  id: string;
  title: string;
  canvas_kind: "ui" | "scene3d";
  project_id: string | null;
  prompt: string;
  locked_artboard_id: string | null;
  artboards: DesignArtboardRecord[];
  pins: DesignPinRecord[];
  updated_at: string;
}

export interface DesignSessionSummary {
  id: string;
  title: string;
  canvas_kind: "ui" | "scene3d";
  project_id: string | null;
  artboard_count: number;
  locked_artboard_id: string | null;
  updated_at: string;
}

export interface DesignChunkEvent {
  request_id: string;
  delta: string;
}

export interface DesignDoneEvent {
  request_id: string;
  full_text: string;
}

export interface DesignErrorEvent {
  request_id: string;
  error: string;
}

export const listDesignSessions = () => invoke<DesignSessionSummary[]>("design_sessions_list");
export const loadDesignSession = (id: string) =>
  invoke<DesignCanvasSession>("design_session_load", { id });
export const saveDesignSession = (session: DesignCanvasSession) =>
  invoke<DesignCanvasSession>("design_session_save", { session });
export const deleteDesignSession = (id: string) => invoke<void>("design_session_delete", { id });

export const generateDesignArtboard = (request: {
  request_id: string;
  engine_kind: "local" | "cli";
  base_url?: string | null;
  model?: string | null;
  cli_provider?: string | null;
  system_prompt: string;
  user_prompt: string;
  temperature?: number;
}) => invoke<void>("design_generate", { request });

export const lockDesignToRepo = (request: {
  repo_path: string;
  name: string;
  design_md: string;
  tokens_json: string;
  theme_css: string;
  specimen_html: string;
  claude_block: string;
  scene_layers?: Scene3dLayers | null;
  scene_preview_html?: string | null;
}) => invoke<{ written_files: string[] }>("design_lock_repo", { request });

export const onDesignChunk = (cb: (e: DesignChunkEvent) => void): Promise<UnlistenFn> =>
  listen<DesignChunkEvent>("design:chunk", (ev) => cb(ev.payload));
export const onDesignDone = (cb: (e: DesignDoneEvent) => void): Promise<UnlistenFn> =>
  listen<DesignDoneEvent>("design:done", (ev) => cb(ev.payload));
export const onDesignError = (cb: (e: DesignErrorEvent) => void): Promise<UnlistenFn> =>
  listen<DesignErrorEvent>("design:error", (ev) => cb(ev.payload));

// Agent Context & 1-click oalo CLI install
export const getAgentContextPreamble = (projectId?: string | null) =>
  invoke<string>("get_agent_context_preamble", { projectId: projectId ?? null });
export const installOaloCli = () => invoke<string>("install_oalo_cli_cmd");

// Base Bots & Permissioned Knowledge Graph SSE Chat
export const listBaseBots = (serverUrl: string) =>
  invoke<BaseBotInfo[]>("base_list_bots", { serverUrl });
export const listBaseModels = (serverUrl: string) =>
  invoke<BaseModelCatalog>("base_list_models", { serverUrl });
export const syncPlatformDocs = (serverUrl: string) =>
  invoke<PlatformDocsSyncStatus>("platform_docs_sync", { serverUrl });
export const getPlatformDocsContext = (
  query: string,
  serverUrl: string | null,
  hasConnectedBase: boolean,
) =>
  invoke<PlatformDocsContextResult>("platform_docs_context", {
    query,
    serverUrl,
    hasConnectedBase,
  });
export const listSavedBotConnections = () =>
  invoke<PublicBotConnection[]>("bot_connections_list");
export const saveBotConnection = (request: {
  label: string;
  server_url: string;
  bot_id?: string | null;
  external_ref?: string | null;
  token: string;
}) => invoke<PublicBotConnection>("bot_connection_save", { request });
export const deleteBotConnection = (id: string) =>
  invoke<void>("bot_connection_delete", { id });
export const streamBaseBotChat = (request: {
  request_id: string;
  connection_id: string;
  conversation_id?: number | null;
  text: string;
}) => invoke<void>("base_bot_chat_stream", { request });
export const onBaseBotConv = (cb: (e: BaseBotConvEvent) => void): Promise<UnlistenFn> =>
  listen<BaseBotConvEvent>("base:bot_conv", (ev) => cb(ev.payload));

// Base Data & File Import
export const inspectLocalFile = (path: string) =>
  invoke<InspectedFile>("data_inspect_file", { path });
export const listBaseSyncModels = (serverUrl: string) =>
  invoke<BaseSyncModel[]>("base_sync_models_list", { serverUrl });
export const createBaseSyncModel = (request: {
  server_url: string;
  name: string;
  fields: BaseSyncModelField[];
  owner_field?: string | null;
}) => invoke<unknown>("base_sync_model_create", { request });
export const pushProceduralData = (request: {
  server_url: string;
  table: string;
  file_path: string;
  env?: "dev" | "prod";
  id_field?: string | null;
  generate_ids: boolean;
  infer_types: boolean;
  trim_whitespace: boolean;
  column_map: Record<string, string>;
  dry_run: boolean;
}) => invoke<PushDataResult>("base_data_push_procedural", { request });
export const promoteBaseSyncModel = (serverUrl: string, table: string) =>
  invoke<unknown>("base_sync_model_promote", { serverUrl, table });
export const runAiDataImport = (request: {
  request_id: string;
  server_url: string;
  llm_base_url: string;
  llm_model: string;
  file_path: string;
  target_kind: "sync_table" | "knowledge_graph" | "auto";
  target_table?: string | null;
  target_bot_id?: string | null;
  instruction: string;
}) => invoke<void>("base_data_import_ai", { request });
export const onDataImportEvent = (cb: (e: DataImportEvent) => void): Promise<UnlistenFn> =>
  listen<DataImportEvent>("data-import:event", (ev) => cb(ev.payload));

export const scanMediaUploadTargets = (paths: string[]) =>
  invoke<QueuedFileSpec[]>("media_scan_targets", { paths });
export const startMediaUploadQueue = (request: {
  batch_id: string;
  server_url: string;
  files: QueuedFileSpec[];
}) => invoke<void>("media_upload_queue_start", { request });
export const cancelMediaUploadQueue = (batchId: string) =>
  invoke<void>("media_upload_queue_cancel", { batchId });
export const runAiBatchOrganize = (request: {
  request_id: string;
  server_url: string;
  llm_base_url: string;
  llm_model: string;
  items: UploadedBatchItem[];
  target_bot_id?: string | null;
  instruction: string;
}) => invoke<void>("media_batch_organize_ai", { request });
export const onMediaQueueProgress = (
  cb: (e: MediaQueueProgressEvent) => void,
): Promise<UnlistenFn> =>
  listen<MediaQueueProgressEvent>("media-queue:progress", (ev) => cb(ev.payload));
export const onMediaQueueBatchDone = (
  cb: (e: MediaQueueBatchDoneEvent) => void,
): Promise<UnlistenFn> =>
  listen<MediaQueueBatchDoneEvent>("media-queue:batch_done", (ev) => cb(ev.payload));

export const listBaseDbSchemas = (serverUrl: string) =>
  invoke<{
    apps?: Array<{ slug: string; dev_schema?: string; prod_schema?: string }>;
  }>("base_db_schemas_list", { serverUrl });

export const startBaseDbRestore = (request: {
  request_id: string;
  server_url: string;
  env: "dev" | "prod";
  app?: string | null;
  schema?: string | null;
  check: boolean;
  file_path?: string | null;
  secret_url?: string | null;
}) => invoke<void>("base_db_restore", { request });

export const onDbRestoreEvent = (cb: (e: DbRestoreEvent) => void): Promise<UnlistenFn> =>
  listen<DbRestoreEvent>("db-restore:event", (ev) => cb(ev.payload));

export async function pickSqlDumpFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await openDialog({
    directory: false,
    multiple: false,
    title: "Select a Postgres .sql or pg_dump (.dump / .backup) file",
    filters: [
      {
        name: "Postgres SQL & Dumps",
        extensions: ["sql", "dump", "backup", "bak", "pgdump"],
      },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickUploadFolder(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Select a folder of videos, PDFs, images, or data files to upload",
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickUploadFiles(): Promise<string[]> {
  if (!isTauri()) return [];
  const selected = await openDialog({
    directory: false,
    multiple: true,
    title: "Select videos, PDFs, images, CSVs, or docs to upload",
  });
  if (Array.isArray(selected)) return selected;
  if (typeof selected === "string") return [selected];
  return [];
}

export async function pickDataImportFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await openDialog({
    directory: false,
    multiple: false,
    title: "Select a file to upload & import into Oalo Base",
    filters: [
      {
        name: "Data & Documents",
        extensions: ["csv", "tsv", "json", "jsonl", "ndjson", "pdf", "md", "txt", "png", "jpg", "jpeg", "webp"],
      },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickChatFiles(): Promise<string[]> {
  if (!isTauri()) return [];
  const selected = await openDialog({
    directory: false,
    multiple: true,
    title: "Attach photos or local files to chat",
  });
  if (Array.isArray(selected)) return selected;
  if (typeof selected === "string") return [selected];
  return [];
}

export async function pickChatFolder(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Attach a local folder for file awareness & tools",
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickRepositoryFolder(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Select a local Git repository",
  });
  return typeof selected === "string" ? selected : null;
}

export async function openExternalUrl(url: string) {
  if (isTauri()) {
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
