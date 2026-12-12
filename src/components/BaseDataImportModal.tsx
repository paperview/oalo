import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Film,
  FolderUp,
  Image as ImageIcon,
  Loader2,
  Music,
  Network,
  Plus,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  cancelMediaUploadQueue,
  createBaseSyncModel,
  createListenerScope,
  inspectLocalFile,
  listBaseBots,
  listBaseDbSchemas,
  listBaseSyncModels,
  onDataImportEvent,
  onDbRestoreEvent,
  onMediaQueueBatchDone,
  onMediaQueueProgress,
  openExternalUrl,
  pickDataImportFile,
  pickSqlDumpFile,
  pickUploadFiles,
  pickUploadFolder,
  promoteBaseSyncModel,
  pushProceduralData,
  runAiBatchOrganize,
  runAiDataImport,
  scanMediaUploadTargets,
  startBaseDbRestore,
  startMediaUploadQueue,
  type BaseBotInfo,
  type BaseModelCatalog,
  type BaseSyncModel,
  type BaseSyncModelField,
  type ConnectedBaseInfo,
  type DataImportEvent,
  type DbRestoreEvent,
  type InspectedFile,
  type LocalServerInfo,
  type ManagedLlamaStatus,
  type MediaQueueProgressEvent,
  type PushDataResult,
  type QueuedFileSpec,
} from "../lib/tauri";

interface BaseDataImportModalProps {
  open: boolean;
  onClose: () => void;
  activeBase: ConnectedBaseInfo | null;
  baseModels: BaseModelCatalog | null;
  servers: LocalServerInfo[];
  llama: ManagedLlamaStatus | null;
  onOpenBaseModal?: () => void;
}

function sanitizeSnake(raw: string): string {
  return raw
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "imported_items";
}

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

interface QueuedItemState extends QueuedFileSpec {
  status: "queued" | "uploading" | "registering" | "uploaded" | "failed" | "cancelled";
  bytes_uploaded: number;
  progress_pct: number;
  part_done: number | null;
  total_parts: number | null;
  public_url: string | null;
  s3_key: string | null;
  error: string | null;
}

export function BaseDataImportModal({
  open,
  onClose,
  activeBase,
  baseModels,
  servers,
  llama,
  onOpenBaseModal,
}: BaseDataImportModalProps) {
  const [surface, setSurface] = useState<"batch" | "single" | "sql">("batch");
  const [file, setFile] = useState<InspectedFile | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [mode, setMode] = useState<"procedural" | "ai">("procedural");

  // SQL / pg_dump restore state
  const [sqlSourceMode, setSqlSourceMode] = useState<"file" | "url">("file");
  const [sqlFilePath, setSqlFilePath] = useState<string>("");
  const [sqlSecretUrl, setSqlSecretUrl] = useState<string>("");
  const [sqlEnv, setSqlEnv] = useState<"dev" | "prod">("dev");
  const [sqlConfirmProd, setSqlConfirmProd] = useState(false);
  const [sqlAppSlug, setSqlAppSlug] = useState<string>("");
  const [sqlSourceSchema, setSqlSourceSchema] = useState<string>("");
  const [dbAppSlugs, setDbAppSlugs] = useState<string[]>([]);
  const [sqlRunning, setSqlRunning] = useState(false);
  const [sqlReqId, setSqlReqId] = useState<string | null>(null);
  const [sqlEvents, setSqlEvents] = useState<DbRestoreEvent[]>([]);

  // Folder & Multipart S3 Queue state
  const [queueItems, setQueueItems] = useState<QueuedItemState[]>([]);
  const [scanningQueue, setScanningQueue] = useState(false);
  const [uploadingBatchId, setUploadingBatchId] = useState<string | null>(null);
  const [batchInstruction, setBatchInstruction] = useState("");
  const [batchTargetBotId, setBatchTargetBotId] = useState("");
  const [aiTouchedTables, setAiTouchedTables] = useState<string[]>([]);

  // Base schema & bots
  const [syncModels, setSyncModels] = useState<BaseSyncModel[]>([]);
  const [bots, setBots] = useState<BaseBotInfo[]>([]);
  const [loadingBaseMeta, setLoadingBaseMeta] = useState(false);

  // Procedural import state
  const [targetTable, setTargetTable] = useState("");
  const [creatingModel, setCreatingModel] = useState(false);
  const [newModelName, setNewModelName] = useState("");
  const [newModelFields, setNewModelFields] = useState<BaseSyncModelField[]>([]);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [idField, setIdField] = useState<string>("");
  const [generateIds, setGenerateIds] = useState(true);
  const [inferTypes, setInferTypes] = useState(true);
  const [trimWs, setTrimWs] = useState(true);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushResult, setPushResult] = useState<PushDataResult | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [promotedMsg, setPromotedMsg] = useState<string | null>(null);

  // AI import state
  const [aiTargetKind, setAiTargetKind] = useState<"auto" | "sync_table" | "knowledge_graph">("auto");
  const [aiTargetBotId, setAiTargetBotId] = useState<string>("");
  const [aiInstruction, setAiInstruction] = useState("");
  const [selectedLlm, setSelectedLlm] = useState<string>("");
  const [aiRunning, setAiRunning] = useState(false);
  const [aiReqId, setAiReqId] = useState<string | null>(null);
  const [aiEvents, setAiEvents] = useState<DataImportEvent[]>([]);
  const [aiTouchedTable, setAiTouchedTable] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);

  // Build available LLM options (Oalo Base hosted models first, then local models)
  const llmOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string; baseUrl: string; model: string }> = [];
    if (baseModels && baseModels.models.length > 0) {
      const url = `${baseModels.server_url.replace(/\/$/, "")}/api/cli/v1/llm/v1`;
      for (const m of baseModels.models) {
        opts.push({
          value: `${url}::${m.id}`,
          label: `${m.short_label} (Base${m.is_default ? " · Default" : ""})`,
          baseUrl: url,
          model: m.id,
        });
      }
    }
    if (llama?.running && llama.ready && llama.base_url) {
      const m = llama.repo || "local-gguf";
      opts.push({
        value: `${llama.base_url}::${m}`,
        label: `${m.split("/").pop()} (llama-server)`,
        baseUrl: llama.base_url,
        model: m,
      });
    }
    for (const s of servers) {
      if (!s.reachable) continue;
      for (const m of s.models) {
        opts.push({
          value: `${s.base_url}::${m}`,
          label: `${m} (${s.name})`,
          baseUrl: s.base_url,
          model: m,
        });
      }
    }
    return opts;
  }, [baseModels, servers, llama]);

  useEffect(() => {
    if (!selectedLlm && llmOptions.length > 0) {
      setSelectedLlm(llmOptions[0].value);
    }
  }, [llmOptions, selectedLlm]);

  const refreshBaseMeta = async () => {
    if (!activeBase?.server_url) return;
    setLoadingBaseMeta(true);
    try {
      const [mods, bts, schemas] = await Promise.all([
        listBaseSyncModels(activeBase.server_url).catch(() => [] as BaseSyncModel[]),
        listBaseBots(activeBase.server_url).catch(() => [] as BaseBotInfo[]),
        listBaseDbSchemas(activeBase.server_url).catch(() => ({})),
      ]);
      setSyncModels(mods);
      setBots(bts);
      const slugs = Array.isArray((schemas as { apps?: Array<{ slug: string }> }).apps)
        ? (schemas as { apps: Array<{ slug: string }> }).apps.map((a) => a.slug).filter(Boolean)
        : [];
      setDbAppSlugs(slugs);
      if (!targetTable && mods.length > 0) {
        setTargetTable(mods[0].name);
      }
      if (!aiTargetBotId && bts.length > 0) {
        setAiTargetBotId(bts[0].id);
      }
    } finally {
      setLoadingBaseMeta(false);
    }
  };

  useEffect(() => {
    if (open && activeBase?.server_url) {
      refreshBaseMeta();
    }
  }, [open, activeBase?.server_url]);

  useEffect(() => {
    if (!open) return;
    const scope = createListenerScope();

    scope.add(
      onDbRestoreEvent((ev) => {
        setSqlEvents((prev) => [...prev, ev]);
        if (ev.kind === "done" || ev.kind === "error") {
          setSqlRunning(false);
          if (ev.kind === "done" && !ev.check) {
            refreshBaseMeta();
          }
        }
      }),
    );

    scope.add(
      onDataImportEvent((ev) => {
        setAiEvents((prev) => [...prev, ev]);
        if (ev.table) {
          setAiTouchedTable(ev.table);
          setAiTouchedTables((prev) => (prev.includes(ev.table!) ? prev : [...prev, ev.table!]));
        }
        if (ev.kind === "done" || ev.kind === "error") {
          setAiRunning(false);
          if (ev.kind === "error") setError(ev.text);
          if (ev.kind === "done") {
            refreshBaseMeta();
          }
        }
      }),
    );

    scope.add(
      onMediaQueueProgress((ev: MediaQueueProgressEvent) => {
        setQueueItems((prev) =>
          prev.map((item) =>
            item.id === ev.file_id
              ? {
                  ...item,
                  status: ev.status as QueuedItemState["status"],
                  bytes_uploaded: ev.bytes_uploaded,
                  progress_pct: ev.progress_pct,
                  part_done: ev.part_done,
                  total_parts: ev.total_parts,
                  public_url: ev.public_url ?? item.public_url,
                  s3_key: ev.s3_key ?? item.s3_key,
                  error: ev.error,
                }
              : item,
          ),
        );
      }),
    );

    scope.add(
      onMediaQueueBatchDone(() => {
        setUploadingBatchId(null);
      }),
    );

    return () => scope.dispose();
  }, [open]);

  if (!open) return null;

  const appendScanPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    setError(null);
    setScanningQueue(true);
    try {
      const specs = await scanMediaUploadTargets(paths);
      setQueueItems((prev) => {
        const existingPaths = new Set(prev.map((x) => x.path));
        const additions: QueuedItemState[] = [];
        let seq = prev.length;
        for (const s of specs) {
          if (existingPaths.has(s.path)) continue;
          seq += 1;
          additions.push({
            ...s,
            id: `qf_${Date.now().toString(36)}_${seq}`,
            status: "queued",
            bytes_uploaded: 0,
            progress_pct: 0,
            part_done: null,
            total_parts: null,
            public_url: null,
            s3_key: null,
            error: null,
          });
        }
        return [...prev, ...additions];
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setScanningQueue(false);
    }
  };

  const handlePickFolder = async () => {
    const dir = await pickUploadFolder();
    if (dir) await appendScanPaths([dir]);
  };

  const handlePickMultiFiles = async () => {
    const files = await pickUploadFiles();
    if (files.length > 0) await appendScanPaths(files);
  };

  const handleStartQueueUpload = async (onlyFailed = false) => {
    if (!activeBase) return;
    const targets = queueItems.filter((item) =>
      onlyFailed ? item.status === "failed" || item.status === "cancelled" : item.status !== "uploaded",
    );
    if (targets.length === 0) return;
    setError(null);
    const batchId = `batch_${Date.now().toString(36)}`;
    setUploadingBatchId(batchId);
    setQueueItems((prev) =>
      prev.map((item) =>
        targets.some((t) => t.id === item.id)
          ? { ...item, status: "queued", error: null, progress_pct: 0, bytes_uploaded: 0 }
          : item,
      ),
    );
    try {
      await startMediaUploadQueue({
        batch_id: batchId,
        server_url: activeBase.server_url,
        files: targets.map(({ id, path, relative_path, file_name, ext, content_type, category, size_bytes }) => ({
          id,
          path,
          relative_path,
          file_name,
          ext,
          content_type,
          category,
          size_bytes,
        })),
      });
    } catch (e) {
      setUploadingBatchId(null);
      setError(String(e));
    }
  };

  const handleRunBatchOrganize = async () => {
    if (!activeBase) return;
    const uploaded = queueItems.filter((i) => i.status === "uploaded" && i.public_url && i.s3_key);
    if (uploaded.length === 0) {
      setError("Upload at least one file to S3 before organizing with AI.");
      return;
    }
    const chosen = llmOptions.find((o) => o.value === selectedLlm) || llmOptions[0];
    if (!chosen) {
      setError("No AI model available. Connect a Base with hosted models or start a local model.");
      return;
    }
    setError(null);
    setPromotedMsg(null);
    setAiEvents([]);
    setAiTouchedTable(null);
    setAiTouchedTables([]);
    const reqId = `org_${Date.now().toString(36)}`;
    setAiReqId(reqId);
    setAiRunning(true);
    try {
      await runAiBatchOrganize({
        request_id: reqId,
        server_url: activeBase.server_url,
        llm_base_url: chosen.baseUrl,
        llm_model: chosen.model,
        items: uploaded.map((u) => ({
          relative_path: u.relative_path,
          file_name: u.file_name,
          category: u.category,
          content_type: u.content_type,
          size_bytes: u.size_bytes,
          public_url: u.public_url!,
          s3_key: u.s3_key!,
          local_path: u.path,
        })),
        target_bot_id: batchTargetBotId || null,
        instruction: batchInstruction,
      });
    } catch (e) {
      setAiRunning(false);
      setError(String(e));
    }
  };

  const handlePickFile = async () => {
    setError(null);
    setPushResult(null);
    setPromotedMsg(null);
    setAiEvents([]);
    setAiTouchedTable(null);
    const selected = await pickDataImportFile();
    if (!selected) return;

    setInspecting(true);
    try {
      const info = await inspectLocalFile(selected);
      setFile(info);
      setNewModelName(sanitizeSnake(info.file_name));

      if (info.structured) {
        setMode("procedural");
        const initialMap: Record<string, string> = {};
        const fields: BaseSyncModelField[] = [];
        for (const col of info.columns) {
          const clean = sanitizeSnake(col.name);
          initialMap[col.name] = clean;
          if (clean !== "id") {
            fields.push({ name: clean, field_type: col.inferred_type });
          }
        }
        setColumnMap(initialMap);
        setNewModelFields(fields);
        const foundId = info.columns.find((c) => c.name.toLowerCase() === "id")?.name || "";
        setIdField(foundId);
        setGenerateIds(!foundId);
        setCreatingModel(syncModels.length === 0);
      } else {
        setMode("ai");
        setAiTargetKind(info.kind === "pdf" ? "auto" : "auto");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setInspecting(false);
    }
  };

  const handleCreateModel = async () => {
    if (!activeBase || !newModelName.trim() || newModelFields.length === 0) return;
    setError(null);
    setPushBusy(true);
    try {
      const cleanName = sanitizeSnake(newModelName);
      await createBaseSyncModel({
        server_url: activeBase.server_url,
        name: cleanName,
        fields: newModelFields.filter((f) => f.name.trim().length > 0),
      });
      await refreshBaseMeta();
      setTargetTable(cleanName);
      setCreatingModel(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setPushBusy(false);
    }
  };

  const handleProceduralPush = async (dryRun: boolean) => {
    if (!activeBase || !file || !targetTable) return;
    setError(null);
    setPromotedMsg(null);
    setPushBusy(true);
    try {
      const res = await pushProceduralData({
        server_url: activeBase.server_url,
        table: targetTable,
        file_path: file.path,
        env: "dev",
        id_field: idField || null,
        generate_ids: generateIds,
        infer_types: inferTypes,
        trim_whitespace: trimWs,
        column_map: columnMap,
        dry_run: dryRun,
      });
      setPushResult(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setPushBusy(false);
    }
  };

  const handlePromote = async (tableName: string) => {
    if (!activeBase || !tableName) return;
    setPromoting(true);
    setError(null);
    try {
      await promoteBaseSyncModel(activeBase.server_url, tableName);
      setPromotedMsg(`Promoted \`${tableName}\` from dev → prod. Live apps and published bots now see these rows.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setPromoting(false);
    }
  };

  const handleRunAiImport = async () => {
    if (!activeBase || !file) return;
    const chosen = llmOptions.find((o) => o.value === selectedLlm) || llmOptions[0];
    if (!chosen) {
      setError("No AI model available. Connect a Base with hosted models or start a local model.");
      return;
    }
    setError(null);
    setPromotedMsg(null);
    setAiEvents([]);
    setAiTouchedTable(null);
    const reqId = `imp_${Date.now().toString(36)}`;
    setAiReqId(reqId);
    setAiRunning(true);
    try {
      await runAiDataImport({
        request_id: reqId,
        server_url: activeBase.server_url,
        llm_base_url: chosen.baseUrl,
        llm_model: chosen.model,
        file_path: file.path,
        target_kind: aiTargetKind,
        target_table: aiTargetKind === "sync_table" ? targetTable || null : null,
        target_bot_id: aiTargetKind === "knowledge_graph" ? aiTargetBotId || null : null,
        instruction: aiInstruction,
      });
    } catch (e) {
      setAiRunning(false);
      setError(String(e));
    }
  };

  const handleRunSqlRestore = async (check: boolean) => {
    if (!activeBase || sqlRunning) return;
    if (sqlSourceMode === "file" && !sqlFilePath.trim()) {
      setError("Select a .sql or .dump file first.");
      return;
    }
    if (sqlSourceMode === "url" && !sqlSecretUrl.trim()) {
      setError("Paste a postgres:// source URL first.");
      return;
    }
    if (!check && sqlEnv === "prod" && !sqlConfirmProd) {
      setError("Confirm the prod checkbox before restoring directly into prod.");
      return;
    }
    setError(null);
    setSqlEvents([]);
    const reqId = `sql_${Date.now().toString(36)}`;
    setSqlReqId(reqId);
    setSqlRunning(true);
    try {
      await startBaseDbRestore({
        request_id: reqId,
        server_url: activeBase.server_url,
        env: sqlEnv,
        app: sqlAppSlug || null,
        schema: sqlSourceSchema.trim() || null,
        check,
        file_path: sqlSourceMode === "file" ? sqlFilePath : null,
        secret_url: sqlSourceMode === "url" ? sqlSecretUrl.trim() : null,
      });
    } catch (e) {
      setSqlRunning(false);
      setError(String(e));
    }
  };

  const selectedSyncModel = syncModels.find((m) => m.name === targetTable) || null;
  const latestAiEvents = aiEvents.filter((e) => !aiReqId || e.request_id === aiReqId);
  const latestSqlEvents = sqlEvents.filter((e) => !sqlReqId || e.request_id === sqlReqId);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-md flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-hairline-strong bg-card/98 backdrop-blur-2xl shadow-[var(--shadow-popover)] overflow-hidden oalo-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-hairline flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[var(--teal-soft)] border border-[var(--teal-border)] flex items-center justify-center">
              <Upload className="w-4 h-4 text-teal-bright" />
            </div>
            <div>
              <div className="font-serif text-[16px] font-medium text-ink">
                Import Files &amp; Data to Oalo Base
              </div>
              <div className="text-[11px] text-ink-muted">
                {activeBase
                  ? `Target: ${activeBase.workspace} (${activeBase.server_url}) · stages safely in dev`
                  : "Link an Oalo Base to upload CSV, JSON, PDF, or docs into Sync tables & Knowledge Graphs"}
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-2 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!activeBase ? (
            <div className="rounded-xl border border-hairline bg-code p-6 text-center space-y-3">
              <Database className="w-6 h-6 text-teal-eyebrow mx-auto" />
              <div className="text-sm font-medium text-ink">No Oalo Base linked yet</div>
              <p className="text-xs text-ink-muted max-w-sm mx-auto">
                Run <span className="font-mono text-ink">oalo login &lt;workspace&gt;</span> to upload CSVs, JSON, or PDFs into your Base&apos;s Sync tables and Permissioned Knowledge Graphs.
              </p>
              {onOpenBaseModal && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenBaseModal();
                  }}
                  className="px-4 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold"
                >
                  Open Oalo Base Setup
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Top Surface Switcher: Folder & Media Queue vs Single File / CSV Procedural */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 bg-code p-1 rounded-full border border-hairline">
                  <button
                    type="button"
                    onClick={() => setSurface("batch")}
                    className={`px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      surface === "batch" ? "bg-surface-3 text-ink" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <FolderUp className="w-3.5 h-3.5 text-teal-bright" />
                    Folder &amp; Media Queue
                    {queueItems.length > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-card text-[10px] font-mono text-teal-eyebrow">
                        {queueItems.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSurface("single")}
                    className={`px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      surface === "single" ? "bg-surface-3 text-ink" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-teal-bright" />
                    CSV / JSON / Single File
                  </button>
                  <button
                    type="button"
                    onClick={() => setSurface("sql")}
                    className={`px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      surface === "sql" ? "bg-surface-3 text-ink" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <Server className="w-3.5 h-3.5 text-teal-bright" />
                    SQL / pg_dump
                  </button>
                </div>
              </div>

              {/* ── SURFACE 3: Sandboxed Postgres SQL / pg_dump Restore ── */}
              {surface === "sql" && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[var(--teal-border)] bg-[var(--teal-soft)] p-3.5 flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-teal-bright shrink-0 mt-0.5" />
                    <div className="space-y-0.5 text-[11px] text-ink-secondary leading-snug">
                      <div className="text-xs font-semibold text-ink">
                        Sandboxed Postgres Restore (`oalo db restore`)
                      </div>
                      Loads into a disposable unprivileged sandbox DB first (blocking meta-commands, server file reads, and untrusted extensions), then writes atomically as the env&apos;s app role. Admin-only, up to 10 GB.
                    </div>
                  </div>

                  {/* Source mode toggle: File vs Postgres URL */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSqlSourceMode("file")}
                      className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                        sqlSourceMode === "file"
                          ? "bg-surface-3 border-teal-bright/60 text-ink"
                          : "bg-code border-hairline text-ink-muted hover:text-ink"
                      }`}
                    >
                      Local .sql / .dump File
                    </button>
                    <button
                      type="button"
                      onClick={() => setSqlSourceMode("url")}
                      className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                        sqlSourceMode === "url"
                          ? "bg-surface-3 border-teal-bright/60 text-ink"
                          : "bg-code border-hairline text-ink-muted hover:text-ink"
                      }`}
                    >
                      Copy from postgres:// URL
                    </button>
                  </div>

                  {sqlSourceMode === "file" ? (
                    <div className="rounded-xl border border-dashed border-hairline-strong bg-code/70 p-4 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-ink truncate">
                          {sqlFilePath ? sqlFilePath.split("/").pop() : "Select a .sql, .dump, or .backup file"}
                        </div>
                        <div className="text-[11px] font-mono text-ink-muted truncate mt-0.5">
                          {sqlFilePath || "Streams directly from disk to your Base's restore sandbox"}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={sqlRunning}
                        onClick={async () => {
                          const p = await pickSqlDumpFile();
                          if (p) {
                            setSqlFilePath(p);
                            setSqlEvents([]);
                            setError(null);
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-xs font-medium text-ink shrink-0 inline-flex items-center gap-1.5"
                      >
                        <Upload className="w-3.5 h-3.5 text-teal-bright" />
                        {sqlFilePath ? "Change Dump" : "Select Dump"}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        Source Postgres URL (sent as secret_url — never saved or logged)
                      </label>
                      <input
                        type="password"
                        value={sqlSecretUrl}
                        onChange={(e) => setSqlSecretUrl(e.target.value)}
                        placeholder="postgres://user:pass@host:5432/dbname?sslmode=require"
                        className="w-full px-3 py-2 rounded-xl bg-code border border-hairline text-xs font-mono text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright"
                      />
                    </div>
                  )}

                  {/* Target Options */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        Target Schema Env
                      </label>
                      <select
                        value={sqlEnv}
                        onChange={(e) => {
                          setSqlEnv(e.target.value as "dev" | "prod");
                          setSqlConfirmProd(false);
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-code border border-hairline text-xs font-mono text-ink"
                      >
                        <option value="dev">dev (staging — recommended)</option>
                        <option value="prod">prod (live)</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        Isolated App (optional)
                      </label>
                      <select
                        value={sqlAppSlug}
                        onChange={(e) => setSqlAppSlug(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-code border border-hairline text-xs font-mono text-ink"
                      >
                        <option value="">Workspace default ({sqlEnv})</option>
                        {dbAppSlugs.map((slug) => (
                          <option key={slug} value={slug}>
                            app_{slug}_{sqlEnv}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        Source Schema (optional)
                      </label>
                      <input
                        type="text"
                        value={sqlSourceSchema}
                        onChange={(e) => setSqlSourceSchema(e.target.value)}
                        placeholder="public"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-code border border-hairline text-xs font-mono text-ink placeholder:text-ink-faint"
                      />
                    </div>
                  </div>

                  {sqlEnv === "prod" && (
                    <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-xs text-warn cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sqlConfirmProd}
                        onChange={(e) => setSqlConfirmProd(e.target.checked)}
                        className="accent-teal-brand"
                      />
                      I confirm restoring directly into the live `prod` schema (run Check first to preview conflicts).
                    </label>
                  )}

                  {/* Actions */}
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleRunSqlRestore(true)}
                      disabled={
                        sqlRunning ||
                        (sqlSourceMode === "file" ? !sqlFilePath : !sqlSecretUrl.trim())
                      }
                      className="px-3.5 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-xs font-medium text-ink disabled:opacity-40 inline-flex items-center gap-1.5"
                    >
                      {sqlRunning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-3.5 h-3.5 text-teal-bright" />
                      )}
                      Check in Sandbox (--check)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRunSqlRestore(false)}
                      disabled={
                        sqlRunning ||
                        (sqlSourceMode === "file" ? !sqlFilePath : !sqlSecretUrl.trim()) ||
                        (sqlEnv === "prod" && !sqlConfirmProd)
                      }
                      className="px-4 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-40 text-mint-ink text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_4px_14px_rgba(68,216,185,0.25)]"
                    >
                      {sqlRunning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Database className="w-3.5 h-3.5" />
                      )}
                      Restore into {sqlEnv}
                    </button>
                  </div>

                  {/* Live Restore Progress & Table Summary */}
                  {latestSqlEvents.length > 0 && (
                    <div className="rounded-xl border border-hairline bg-code p-3.5 space-y-2 max-h-60 overflow-y-auto">
                      {latestSqlEvents.map((ev, idx) => (
                        <div key={idx} className="text-xs space-y-1.5">
                          <div
                            className={`font-mono text-[11px] ${
                              ev.kind === "error"
                                ? "text-err"
                                : ev.kind === "done"
                                  ? "text-ok font-semibold"
                                  : "text-ink-secondary"
                            }`}
                          >
                            {ev.kind === "done" ? "✓ " : ev.kind === "error" ? "✗ " : "▸ "}
                            {ev.message}
                          </div>
                          {ev.conflicts.length > 0 && (
                            <div className="text-[11px] font-mono text-warn pl-3">
                              Already in {sqlEnv}: {ev.conflicts.join(", ")}
                            </div>
                          )}
                          {ev.tables.length > 0 && (
                            <div className="pl-3 space-y-0.5 pt-1">
                              {ev.tables.map((t) => (
                                <div
                                  key={t.name}
                                  className="flex items-center justify-between text-[11px] font-mono text-ink-muted"
                                >
                                  <span className="text-ink">{t.name}</span>
                                  <span>
                                    {t.rows.toLocaleString()} rows · {formatBytes(t.bytes)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* ── SURFACE 1: Folder & Multi-File S3 Multipart Upload Queue + AI Organizer ── */}
              {surface === "batch" && (() => {
                const totalBytes = queueItems.reduce((acc, i) => acc + i.size_bytes, 0);
                const uploadedBytes = queueItems.reduce(
                  (acc, i) => acc + (i.status === "uploaded" ? i.size_bytes : i.bytes_uploaded),
                  0,
                );
                const overallPct =
                  totalBytes > 0 ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100)) : 0;
                const uploadedCount = queueItems.filter((i) => i.status === "uploaded").length;
                const failedCount = queueItems.filter(
                  (i) => i.status === "failed" || i.status === "cancelled",
                ).length;
                const pendingCount = queueItems.filter((i) => i.status !== "uploaded").length;

                return (
                  <div className="space-y-4">
                    {/* Folder + Multi-file Picker Strip */}
                    <div className="rounded-xl border border-dashed border-hairline-strong bg-code/70 p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-xs font-medium text-ink">
                          Upload videos, PDFs, images &amp; spreadsheets directly to Base S3
                        </div>
                        <div className="text-[11px] text-ink-muted">
                          Queued 3-way concurrent uploads with automatic 10 MB S3 multipart chunks for large videos.
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={handlePickFolder}
                          disabled={scanningQueue || Boolean(uploadingBatchId)}
                          className="px-3 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-xs font-medium text-ink inline-flex items-center gap-1.5 disabled:opacity-40"
                        >
                          {scanningQueue ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <FolderUp className="w-3.5 h-3.5 text-teal-bright" />
                          )}
                          Select Folder
                        </button>
                        <button
                          type="button"
                          onClick={handlePickMultiFiles}
                          disabled={scanningQueue || Boolean(uploadingBatchId)}
                          className="px-3 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-xs font-medium text-ink inline-flex items-center gap-1.5 disabled:opacity-40"
                        >
                          <Plus className="w-3.5 h-3.5 text-teal-eyebrow" />
                          Add Files
                        </button>
                      </div>
                    </div>

                    {/* Live Queue Tracker */}
                    {queueItems.length > 0 && (
                      <div className="rounded-xl border border-hairline bg-code/60 p-3.5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-[11px] font-mono text-ink-secondary">
                            <span className="text-ink font-semibold">{uploadedCount}/{queueItems.length}</span>{" "}
                            uploaded · {formatBytes(totalBytes)}
                            {failedCount > 0 && <span className="text-err"> · {failedCount} failed</span>}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {uploadingBatchId ? (
                              <button
                                type="button"
                                onClick={() => cancelMediaUploadQueue(uploadingBatchId)}
                                className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err text-[11px] font-medium"
                              >
                                <Square className="w-2.5 h-2.5 fill-current" />
                                Cancel
                              </button>
                            ) : (
                              <>
                                {failedCount > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => handleStartQueueUpload(true)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] text-ink font-medium"
                                  >
                                    <RefreshCw className="w-3 h-3" />
                                    Retry Failed
                                  </button>
                                )}
                                {pendingCount > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => handleStartQueueUpload(false)}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold shadow-[0_4px_14px_rgba(68,216,185,0.25)]"
                                  >
                                    <Upload className="w-3 h-3" />
                                    Upload {pendingCount} File{pendingCount === 1 ? "" : "s"} to Base S3
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setQueueItems([])}
                                  className="p-1 rounded-lg text-ink-faint hover:text-err hover:bg-[var(--status-err-bg)]"
                                  title="Clear queue"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Overall Progress Bar */}
                        <div className="h-1.5 w-full rounded-full bg-surface-2 overflow-hidden">
                          <div
                            className="h-full bg-teal-bright transition-all duration-300"
                            style={{ width: `${overallPct}%` }}
                          />
                        </div>

                        {/* Per-File Queue List */}
                        <div className="max-h-48 overflow-y-auto space-y-1">
                          {queueItems.map((item) => {
                            const CatIcon =
                              item.category === "video"
                                ? Film
                                : item.category === "image"
                                  ? ImageIcon
                                  : item.category === "audio"
                                    ? Music
                                    : item.category === "data"
                                      ? FileSpreadsheet
                                      : FileText;
                            return (
                              <div
                                key={item.id}
                                className="px-2.5 py-1.5 rounded-lg bg-card/80 border border-hairline flex items-center justify-between gap-2 text-[11px]"
                              >
                                <div className="min-w-0 flex items-center gap-2">
                                  <CatIcon className="w-3.5 h-3.5 text-teal-eyebrow shrink-0" />
                                  <div className="min-w-0">
                                    <div className="font-mono text-ink truncate">
                                      {item.relative_path}
                                    </div>
                                    <div className="text-[10px] font-mono text-ink-muted">
                                      {formatBytes(item.size_bytes)}
                                      {item.part_done && item.total_parts
                                        ? ` · part ${item.part_done}/${item.total_parts}`
                                        : ""}
                                      {item.error ? ` · ${item.error}` : ""}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  {item.status === "uploaded" ? (
                                    <>
                                      <span className="inline-flex items-center gap-1 text-[10px] font-mono text-ok">
                                        <CheckCircle2 className="w-3 h-3" />
                                        uploaded
                                      </span>
                                      {item.public_url && (
                                        <button
                                          type="button"
                                          onClick={() => openExternalUrl(item.public_url!)}
                                          className="text-ink-muted hover:text-ink"
                                          title="Open uploaded S3 URL"
                                        >
                                          <ExternalLink className="w-3 h-3" />
                                        </button>
                                      )}
                                    </>
                                  ) : item.status === "uploading" || item.status === "registering" ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-mono text-teal-eyebrow">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      {item.status === "registering"
                                        ? "registering…"
                                        : `${item.progress_pct}%`}
                                    </span>
                                  ) : item.status === "failed" ? (
                                    <span className="text-[10px] font-mono text-err">failed</span>
                                  ) : (
                                    <span className="text-[10px] font-mono text-ink-faint">
                                      {item.status}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Step 2: AI Organizer over Uploaded Batch Manifest */}
                    {uploadedCount > 0 && (
                      <div className="rounded-xl border border-[var(--teal-border)] bg-[var(--teal-soft)] p-3.5 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-ink inline-flex items-center gap-1.5">
                            <Wand2 className="w-3.5 h-3.5 text-teal-bright" />
                            Organize {uploadedCount} Uploaded File{uploadedCount === 1 ? "" : "s"} into Base with AI
                          </span>
                          <span className="text-[10px] font-mono text-teal-eyebrow">
                            links exact S3 URLs → dev
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <select
                            value={selectedLlm}
                            onChange={(e) => setSelectedLlm(e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg bg-card border border-hairline text-xs font-mono text-ink"
                          >
                            {llmOptions.length === 0 ? (
                              <option value="">No AI model ready</option>
                            ) : (
                              llmOptions.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))
                            )}
                          </select>
                          <select
                            value={batchTargetBotId}
                            onChange={(e) => setBatchTargetBotId(e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg bg-card border border-hairline text-xs text-ink"
                          >
                            <option value="">Optional: Bot for PDF Knowledge Graph nodes</option>
                            {bots.map((b) => (
                              <option key={b.id} value={b.id}>
                                Bot: {b.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <textarea
                          rows={2}
                          value={batchInstruction}
                          onChange={(e) => setBatchInstruction(e.target.value)}
                          placeholder="e.g. Organize these exercise videos & PDFs into `exercises` (with video_url, muscle_group) and `workouts` tables in Sync data, and add coaching guides to my bot's Knowledge Graph…"
                          className="w-full rounded-xl bg-card border border-hairline px-3 py-2 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright resize-none"
                        />

                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            onClick={handleRunBatchOrganize}
                            disabled={aiRunning || llmOptions.length === 0}
                            className="px-4 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-40 text-mint-ink text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_4px_14px_rgba(68,216,185,0.25)]"
                          >
                            {aiRunning ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            {aiRunning ? "Organizing into Base…" : "Organize into Base (dev)"}
                          </button>
                        </div>

                        {latestAiEvents.length > 0 && (
                          <div className="rounded-xl border border-hairline bg-card/90 p-3 space-y-2 max-h-52 overflow-y-auto">
                            {latestAiEvents.map((ev, i) => (
                              <div key={i} className="text-xs leading-relaxed">
                                {ev.kind === "tool" ? (
                                  <div className="font-mono text-[11px] text-teal-eyebrow">
                                    ▸ {ev.text}
                                  </div>
                                ) : ev.kind === "status" ? (
                                  <div className="font-mono text-[11px] text-ink-muted">{ev.text}</div>
                                ) : ev.kind === "error" ? (
                                  <div className="text-err">{ev.text}</div>
                                ) : ev.kind === "done" ? (
                                  <div className="space-y-2 pt-1.5 border-t border-hairline">
                                    <span className="inline-flex items-center gap-1.5 text-ok font-medium">
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      Done
                                      {ev.rows_written ? ` · ${ev.rows_written} rows → dev` : ""}
                                      {ev.nodes_created ? ` · ${ev.nodes_created} KG nodes` : ""}
                                    </span>
                                    {aiTouchedTables.length > 0 && (
                                      <div className="flex flex-wrap gap-1.5">
                                        {aiTouchedTables.map((tbl) => (
                                          <button
                                            key={tbl}
                                            type="button"
                                            onClick={() => handlePromote(tbl)}
                                            disabled={promoting}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold"
                                          >
                                            <Rocket className="w-3 h-3" />
                                            Promote `{tbl}` → prod
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <div className="text-ink-body whitespace-pre-wrap">{ev.text}</div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* ── SURFACE 2: Single File / CSV Procedural Import ── */}
              {surface === "single" && (
                <>
              {/* Step 1: File Picker Drop Zone */}
              <div className="rounded-xl border border-dashed border-hairline-strong bg-code/70 p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-surface-2 border border-hairline flex items-center justify-center shrink-0">
                    {file?.structured ? (
                      <FileSpreadsheet className="w-4 h-4 text-teal-bright" />
                    ) : (
                      <FileText className="w-4 h-4 text-teal-eyebrow" />
                    )}
                  </div>
                  <div className="min-w-0">
                    {file ? (
                      <>
                        <div className="text-xs font-semibold text-ink truncate">
                          {file.file_name}
                        </div>
                        <div className="text-[11px] font-mono text-ink-muted mt-0.5">
                          {file.kind.toUpperCase()} · {formatBytes(file.size_bytes)}
                          {file.structured ? ` · ${file.row_count} rows · ${file.columns.length} cols` : ""}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-xs font-medium text-ink">
                          Choose a CSV, JSON, JSONL, PDF, Markdown, or image
                        </div>
                        <div className="text-[11px] text-ink-muted">
                          Structured tables import procedurally or via AI massage; PDFs &amp; docs are interpreted by AI + MCP tools.
                        </div>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handlePickFile}
                  disabled={inspecting || aiRunning}
                  className="px-3.5 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-xs font-medium text-ink shrink-0 inline-flex items-center gap-1.5"
                >
                  {inspecting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5 text-teal-bright" />
                  )}
                  {file ? "Change File" : "Select File"}
                </button>
              </div>

              {/* Mode Switcher */}
              {file && (
                <div className="flex items-center gap-1.5 bg-code p-1 rounded-full border border-hairline w-fit">
                  {file.structured && (
                    <button
                      type="button"
                      onClick={() => setMode("procedural")}
                      className={`px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                        mode === "procedural"
                          ? "bg-surface-3 text-ink"
                          : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      <Database className="w-3.5 h-3.5 text-teal-bright" />
                      Procedural Sync Import
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMode("ai")}
                    className={`px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      mode === "ai"
                        ? "bg-surface-3 text-ink"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <Wand2 className="w-3.5 h-3.5 text-teal-bright" />
                    AI Massage &amp; Interpret (MCP)
                  </button>
                </div>
              )}

              {/* Mode A: Procedural Sync Import */}
              {file && file.structured && mode === "procedural" && (
                <div className="space-y-4">
                  {/* Target Sync Model Picker or Create New */}
                  <div className="rounded-xl border border-hairline bg-code/60 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-teal-eyebrow">
                        Target Sync Model
                      </span>
                      <button
                        type="button"
                        onClick={() => setCreatingModel((v) => !v)}
                        className="text-[11px] text-teal-eyebrow hover:text-mint font-medium inline-flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" />
                        {creatingModel ? "Use Existing Model" : "New Model from Schema"}
                      </button>
                    </div>

                    {creatingModel ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={newModelName}
                            onChange={(e) => setNewModelName(e.target.value)}
                            placeholder="snake_case_table_name"
                            className="flex-1 px-3 py-1.5 rounded-lg bg-card border border-hairline text-xs font-mono text-ink focus:outline-none focus:border-teal-bright"
                          />
                          <button
                            type="button"
                            onClick={handleCreateModel}
                            disabled={pushBusy || !newModelName.trim() || newModelFields.length === 0}
                            className="px-3.5 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-40 text-mint-ink text-xs font-semibold shrink-0"
                          >
                            {pushBusy ? "Creating…" : "Create Model"}
                          </button>
                        </div>
                        <div className="max-h-36 overflow-y-auto space-y-1">
                          {newModelFields.map((f, idx) => (
                            <div key={idx} className="flex items-center gap-2 text-xs">
                              <input
                                type="text"
                                value={f.name}
                                onChange={(e) =>
                                  setNewModelFields((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, name: e.target.value } : item,
                                    ),
                                  )
                                }
                                className="flex-1 px-2 py-1 rounded bg-card border border-hairline font-mono text-[11px] text-ink"
                              />
                              <select
                                value={f.field_type}
                                onChange={(e) =>
                                  setNewModelFields((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, field_type: e.target.value } : item,
                                    ),
                                  )
                                }
                                className="px-2 py-1 rounded bg-card border border-hairline font-mono text-[11px] text-ink"
                              >
                                {["string", "text", "integer", "float", "boolean", "date", "datetime", "json", "list"].map(
                                  (t) => (
                                    <option key={t} value={t}>
                                      {t}
                                    </option>
                                  ),
                                )}
                              </select>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <select
                          value={targetTable}
                          onChange={(e) => setTargetTable(e.target.value)}
                          className="flex-1 px-3 py-1.5 rounded-lg bg-card border border-hairline text-xs font-mono text-ink focus:outline-none focus:border-teal-bright"
                        >
                          {syncModels.length === 0 ? (
                            <option value="">
                              {loadingBaseMeta ? "Loading models…" : "No Sync models yet — click New Model"}
                            </option>
                          ) : (
                            syncModels.map((m) => (
                              <option key={m.name} value={m.name}>
                                {m.name} ({m.fields.length} fields)
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Procedural Column Mapping & Options */}
                  <div className="rounded-xl border border-hairline bg-code/60 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        Column Mapping &amp; Transforms
                      </span>
                      <div className="flex items-center gap-3 text-[11px] text-ink-secondary">
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={inferTypes}
                            onChange={(e) => setInferTypes(e.target.checked)}
                            className="accent-teal-brand"
                          />
                          Cast numbers/bools
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={trimWs}
                            onChange={(e) => setTrimWs(e.target.checked)}
                            className="accent-teal-brand"
                          />
                          Trim spaces
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="flex items-center gap-2">
                        <span className="text-ink-muted shrink-0">ID Column:</span>
                        <select
                          value={idField}
                          onChange={(e) => {
                            setIdField(e.target.value);
                            if (e.target.value) setGenerateIds(false);
                          }}
                          className="flex-1 px-2 py-1 rounded bg-card border border-hairline font-mono text-ink"
                        >
                          <option value="">(auto-generate)</option>
                          {file.columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <label className="inline-flex items-center gap-1.5 text-ink-secondary cursor-pointer">
                        <input
                          type="checkbox"
                          checked={generateIds}
                          onChange={(e) => setGenerateIds(e.target.checked)}
                          className="accent-teal-brand"
                        />
                        Generate `row_N` IDs when missing
                      </label>
                    </div>

                    <div className="max-h-40 overflow-y-auto space-y-1 pt-1 border-t border-hairline">
                      {file.columns.map((col) => (
                        <div
                          key={col.name}
                          className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <span className="font-mono text-ink truncate block">{col.name}</span>
                            {col.sample && (
                              <span className="text-[10px] text-ink-faint truncate block">
                                e.g. {col.sample}
                              </span>
                            )}
                          </div>
                          <ArrowRight className="w-3 h-3 text-ink-faint" />
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={columnMap[col.name] ?? ""}
                              onChange={(e) =>
                                setColumnMap((prev) => ({ ...prev, [col.name]: e.target.value }))
                              }
                              placeholder="leave empty to skip"
                              list={selectedSyncModel ? "sync-target-fields" : undefined}
                              className="w-full px-2 py-1 rounded bg-card border border-hairline font-mono text-ink focus:outline-none focus:border-teal-bright"
                            />
                          </div>
                        </div>
                      ))}
                      {selectedSyncModel && (
                        <datalist id="sync-target-fields">
                          <option value="id" />
                          {selectedSyncModel.fields.map((f) => (
                            <option key={f.name} value={f.name} />
                          ))}
                        </datalist>
                      )}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleProceduralPush(true)}
                      disabled={pushBusy || !targetTable}
                      className="px-3.5 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-xs font-medium text-ink disabled:opacity-40"
                    >
                      {pushBusy ? "Working…" : "Dry-Run Preview"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleProceduralPush(false)}
                      disabled={pushBusy || !targetTable}
                      className="px-4 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold disabled:opacity-40 inline-flex items-center gap-1.5 shadow-[0_4px_14px_rgba(68,216,185,0.25)]"
                    >
                      {pushBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Database className="w-3.5 h-3.5" />
                      )}
                      Import {file.row_count} Rows to dev
                    </button>
                  </div>

                  {pushResult && (
                    <div className="rounded-xl border border-[var(--teal-border)] bg-[var(--teal-soft)] p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-medium text-ink">
                          <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                          {pushResult.dry_run
                            ? `Dry run passed: ${pushResult.rows_prepared} rows ready for \`${pushResult.table}\` (dev)`
                            : `Imported ${pushResult.written} rows into \`${pushResult.table}\` (${pushResult.env})`}
                          {pushResult.failed_count > 0 && (
                            <span className="text-err">· {pushResult.failed_count} failed</span>
                          )}
                        </div>
                        {!pushResult.dry_run && pushResult.env === "dev" && (
                          <button
                            type="button"
                            onClick={() => handlePromote(pushResult.table)}
                            disabled={promoting}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold shrink-0"
                          >
                            <Rocket className="w-3 h-3" />
                            {promoting ? "Promoting…" : "Promote dev → prod"}
                          </button>
                        )}
                      </div>
                      {pushResult.preview_rows.length > 0 && (
                        <pre className="text-[10.5px] font-mono text-ink-secondary bg-card/80 border border-hairline rounded-lg p-2 overflow-x-auto max-h-32">
                          {JSON.stringify(pushResult.preview_rows[0], null, 2)}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Mode B: AI Massage & Unstructured Interpretation (PDF / Docs / Messy CSV) */}
              {file && mode === "ai" && (
                <div className="space-y-3.5">
                  {file.text_preview && (
                    <div className="rounded-xl border border-hairline bg-code/70 p-3 space-y-1">
                      <div className="text-[10px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        File Preview
                      </div>
                      <div className="text-[11px] font-mono text-ink-secondary whitespace-pre-wrap max-h-24 overflow-y-auto">
                        {file.text_preview}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        Destination
                      </label>
                      <select
                        value={aiTargetKind}
                        onChange={(e) =>
                          setAiTargetKind(e.target.value as "auto" | "sync_table" | "knowledge_graph")
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-code border border-hairline text-xs text-ink"
                      >
                        <option value="auto">Auto (Sync Table or Knowledge Graph)</option>
                        <option value="sync_table">Sync Data Table (dev staging)</option>
                        <option value="knowledge_graph">Bot Permissioned Knowledge Graph</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        AI Model
                      </label>
                      <select
                        value={selectedLlm}
                        onChange={(e) => setSelectedLlm(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-code border border-hairline text-xs font-mono text-ink"
                      >
                        {llmOptions.length === 0 ? (
                          <option value="">No AI model ready</option>
                        ) : (
                          llmOptions.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>

                  {aiTargetKind === "sync_table" && (
                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                        Existing Sync Table (optional — AI can also create one)
                      </label>
                      <select
                        value={targetTable}
                        onChange={(e) => setTargetTable(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-code border border-hairline text-xs font-mono text-ink"
                      >
                        <option value="">Let AI pick or create a model</option>
                        {syncModels.map((m) => (
                          <option key={m.name} value={m.name}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {aiTargetKind === "knowledge_graph" && (
                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted inline-flex items-center gap-1">
                        <Network className="w-3 h-3 text-teal-bright" />
                        Target Bot Knowledge Graph
                      </label>
                      <select
                        value={aiTargetBotId}
                        onChange={(e) => setAiTargetBotId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-code border border-hairline text-xs text-ink"
                      >
                        {bots.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name} ({b.status || "active"})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                      Instructions for AI (optional)
                    </label>
                    <textarea
                      rows={2}
                      value={aiInstruction}
                      onChange={(e) => setAiInstruction(e.target.value)}
                      placeholder={
                        file.kind === "pdf"
                          ? "e.g. Extract all pricing tiers & rules into a Sync table, or break this handbook into Knowledge Graph nodes…"
                          : "e.g. Clean currency strings into float prices, deduplicate by SKU, and import into catalog_products…"
                      }
                      className="w-full rounded-xl bg-code border border-hairline px-3 py-2 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright resize-none"
                    />
                  </div>

                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      onClick={handleRunAiImport}
                      disabled={aiRunning || llmOptions.length === 0}
                      className="px-4 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-40 text-mint-ink text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_4px_14px_rgba(68,216,185,0.25)]"
                    >
                      {aiRunning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      {aiRunning ? "Interpreting & Inserting…" : "Interpret & Insert into Base"}
                    </button>
                  </div>

                  {latestAiEvents.length > 0 && (
                    <div className="rounded-xl border border-hairline bg-code p-3 space-y-2 max-h-56 overflow-y-auto">
                      {latestAiEvents.map((ev, i) => (
                        <div key={i} className="text-xs leading-relaxed">
                          {ev.kind === "tool" ? (
                            <div className="font-mono text-[11px] text-teal-eyebrow">
                              ▸ {ev.text}
                            </div>
                          ) : ev.kind === "status" ? (
                            <div className="font-mono text-[11px] text-ink-muted">{ev.text}</div>
                          ) : ev.kind === "error" ? (
                            <div className="text-err">{ev.text}</div>
                          ) : ev.kind === "done" ? (
                            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-hairline">
                              <span className="inline-flex items-center gap-1.5 text-ok font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Done
                                {ev.rows_written ? ` · ${ev.rows_written} rows → dev` : ""}
                                {ev.nodes_created ? ` · ${ev.nodes_created} KG nodes` : ""}
                              </span>
                              {aiTouchedTable && (
                                <button
                                  type="button"
                                  onClick={() => handlePromote(aiTouchedTable)}
                                  disabled={promoting}
                                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold"
                                >
                                  <Rocket className="w-3 h-3" />
                                  {promoting ? "Promoting…" : `Promote \`${aiTouchedTable}\` → prod`}
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="text-ink-body whitespace-pre-wrap">{ev.text}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
                </>
              )}

              {promotedMsg && (
                <div className="px-3.5 py-2 rounded-xl bg-[var(--status-ok-bg,rgba(34,197,94,0.12))] border border-ok/30 text-xs text-ok">
                  {promotedMsg}
                </div>
              )}

              {error && (
                <div className="px-3.5 py-2 rounded-xl bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-xs text-err">
                  {error}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
