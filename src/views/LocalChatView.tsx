import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Binary,
  Box,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Code2,
  Copy,
  Cpu,
  FileSearch,
  FileText,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  KeyRound,
  Layers,
  Network,
  Palette,
  Paperclip,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  cancelChatStream,
  createListenerScope,
  deleteBotConnection,
  deleteSession,
  getAgentContextPreamble,
  getPlatformDocsContext,
  inspectChatAttachment,
  isTauri,
  listBaseBots,
  listLocalModels,
  listProjects,
  listSavedBotConnections,
  listSessions,
  loadSession,
  localBase64Transform,
  localListDir,
  localReadFile,
  localRunCommand,
  localSearchFiles,
  onBaseBotConv,
  onChatChunk,
  onChatDone,
  onChatError,
  pickChatFiles,
  pickChatFolder,
  saveBotConnection,
  saveSession,
  startLlamaLocalFile,
  streamBaseBotChat,
  streamChat,
  type BaseBotInfo,
  type BaseModelCatalog,
  type ChatAttachmentRecord,
  type ChatImagePart,
  type ChatSession,
  type ConnectedBaseInfo,
  type HardwareInfo,
  type LocalGgufModel,
  type LocalServerInfo,
  type LocalToolOutput,
  type ManagedLlamaStatus,
  type ProjectRecord,
  type PublicBotConnection,
  type SessionSummary,
  type StoredAttachment,
  type StoredMessage,
} from "../lib/tauri";
import { createThinkParser } from "../lib/thinkParser";
import { MarkdownProse } from "../components/MarkdownProse";
import {
  analyzeVisualDesignGoal,
  buildUnifiedAssistantSystemPrompt,
  isLocalToolAction,
  parseAssistantActions,
  requiresApprovalForAction,
  type AssistantActionCard,
  type HarmonyCardDesignMode,
  type HarmonyCardRunMode,
} from "../lib/assistantActions";

interface LocalChatViewProps {
  sidebarOpen: boolean;
  servers: LocalServerInfo[];
  llama: ManagedLlamaStatus | null;
  hardware: HardwareInfo | null;
  hasBase: boolean;
  connectedBases?: ConnectedBaseInfo[];
  baseModels?: BaseModelCatalog | null;
  onRefreshEnv: () => void;
  onGoToModels: () => void;
  onOpenBaseModal: () => void;
  onOpenImportModal?: () => void;
  onExecuteAction?: (action: AssistantActionCard, projectId: string | null) => void;
}

interface ModelChoice {
  serverName: string;
  baseUrl: string;
  model: string;
}

const STARTER_PROMPTS = [
  {
    icon: Code2,
    title: "Refactor a module",
    preview: "Audit a TypeScript or Rust file for race conditions and clean abstractions",
    prompt: "Help me refactor a complex module into cleaner, testable primitives. First ask me to paste the file or describe its responsibilities.",
  },
  {
    icon: Brain,
    title: "Deep private brainstorm",
    preview: "Unfiltered strategy critique with zero cloud logging",
    prompt: "Act as a brutally honest product strategist. I want to pressure-test an idea privately with zero fluff — ask me 3 sharp questions to begin.",
  },
  {
    icon: FileSearch,
    title: "Draft technical RFC",
    preview: "Architecture doc, failure modes, and rollout plan",
    prompt: "Help me write a concise, engineering-grade RFC with problem statement, architecture options, tradeoffs, and rollout plan.",
  },
  {
    icon: Sparkles,
    title: "SQL & data analysis",
    preview: "Write optimized Postgres queries, indexes, and migrations",
    prompt: "I need help designing a Postgres schema and query plan. Ask me for the access patterns and row counts.",
  },
];

const TEMP_PRESETS = [
  { label: "Precise", value: 0.2 },
  { label: "Balanced", value: 0.7 },
  { label: "Creative", value: 1.1 },
];

function makeId(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function shortModel(m: string): string {
  if (!m) return "Select model";
  const tail = m.split("/").pop() || m;
  return tail.length > 26 ? `${tail.slice(0, 24)}…` : tail;
}

function relativeDate(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

export function LocalChatView({
  sidebarOpen,
  servers,
  llama,
  hardware,
  hasBase,
  connectedBases = [],
  baseModels = null,
  onRefreshEnv,
  onGoToModels,
  onOpenBaseModal,
  onOpenImportModal,
  onExecuteAction,
}: LocalChatViewProps) {
  const [libraryModels, setLibraryModels] = useState<LocalGgufModel[]>([]);
  const [startingLocalPath, setStartingLocalPath] = useState<string | null>(null);
  const [harmonyCardModes, setHarmonyCardModes] = useState<
    Record<string, { runMode: HarmonyCardRunMode; designMode: HarmonyCardDesignMode }>
  >({});

  useEffect(() => {
    listLocalModels().then(setLibraryModels).catch(() => {});
  }, [llama?.running, llama?.repo]);

  const availableModels = useMemo<ModelChoice[]>(() => {
    const out: ModelChoice[] = [];
    for (const s of servers) {
      if (!s.reachable) continue;
      for (const m of s.models) {
        out.push({ serverName: s.name, baseUrl: s.base_url, model: m });
      }
    }
    if (llama?.running && llama.base_url) {
      const exists = out.some((m) => m.baseUrl === llama.base_url);
      if (!exists) {
        out.unshift({
          serverName: llama.ready ? "Oalo Runtime" : "Oalo Runtime · loading…",
          baseUrl: llama.base_url,
          model: llama.repo || "local-gguf",
        });
      }
    }
    return out;
  }, [servers, llama]);

  const stoppedLibraryModels = useMemo(() => {
    const runningNames = new Set(availableModels.map((m) => m.model.toLowerCase()));
    return libraryModels.filter(
      (lm) =>
        !runningNames.has(lm.name.toLowerCase()) &&
        !runningNames.has(lm.filename.toLowerCase()),
    );
  }, [libraryModels, availableModels]);

  const handleSelectLibraryModel = async (lm: LocalGgufModel) => {
    setActiveBotConnId(null);
    setStartingLocalPath(lm.path);
    setErrorMsg(null);
    setActiveSession((prev) => ({
      ...prev,
      base_url: "http://127.0.0.1:8080/v1",
      model: lm.name,
    }));
    setModelMenuOpen(false);
    try {
      await startLlamaLocalFile(lm.path, lm.name, 8080);
      onRefreshEnv();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setStartingLocalPath(null);
    }
  };

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<ChatSession>(() => ({
    id: makeId("sess"),
    title: "New Chat",
    model: availableModels[0]?.model || "",
    base_url: availableModels[0]?.baseUrl || "http://127.0.0.1:8080/v1",
    system_prompt:
      "You are a direct, insightful local AI assistant running privately on the user's machine. Prefer crisp prose, structured markdown, and concrete answers.",
    temperature: 0.7,
    messages: [],
    updated_at: new Date().toISOString(),
  }));

  const [input, setInput] = useState("");
  const [streamingReqId, setStreamingReqId] = useState<string | null>(null);
  const [streamStartMs, setStreamStartMs] = useState<number | null>(null);
  const [liveSec, setLiveSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedThink, setExpandedThink] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [samplerMenuOpen, setSamplerMenuOpen] = useState(false);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  // Local files, photos (multimodal vision), attached folder, and local tool execution state
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentRecord[]>([]);
  const [attachedFolder, setAttachedFolder] = useState<{ path: string; listing: string } | null>(
    null,
  );
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [autoRunCommands, setAutoRunCommands] = useState<boolean>(() => {
    try {
      return localStorage.getItem("oalo-chat-autorun-tools") === "true";
    } catch {
      return false;
    }
  });
  const [toolStates, setToolStates] = useState<
    Record<
      string,
      { status: "running" | "done" | "error"; output?: LocalToolOutput; error?: string }
    >
  >({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toggleAutoRunCommands = () => {
    setAutoRunCommands((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("oalo-chat-autorun-tools", String(next));
      } catch {}
      return next;
    });
  };
  const [designHandoffMode, setDesignHandoffMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("oalo-design-handoff");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const toggleDesignHandoff = () => {
    setDesignHandoffMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("oalo-design-handoff", String(next));
      } catch {}
      return next;
    });
  };

  // Connected Base Bots & Permissioned Knowledge Graph SSE state
  const [savedBotConns, setSavedBotConns] = useState<PublicBotConnection[]>([]);
  const [discoveredBots, setDiscoveredBots] = useState<BaseBotInfo[]>([]);
  const [loadingBots, setLoadingBots] = useState(false);
  const [activeBotConnId, setActiveBotConnId] = useState<string | null>(null);
  const [baseConvIds, setBaseConvIds] = useState<Record<string, number>>({});
  const [connectDraft, setConnectDraft] = useState<{
    label: string;
    server_url: string;
    bot_id: string | null;
    token: string;
  } | null>(null);
  const [savingBotConn, setSavingBotConn] = useState(false);
  const [botConnErr, setBotConnErr] = useState<string | null>(null);

  const parserRef = useRef<ReturnType<typeof createThinkParser> | null>(null);
  const activeAssistantIdRef = useRef<string | null>(null);
  const activeReqIdRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string>(activeSession.id);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottomRef = useRef(true);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const samplerMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = activeSession.id;
  }, [activeSession.id]);

  const activeBotConn = useMemo(
    () => savedBotConns.find((c) => c.id === activeBotConnId) || null,
    [savedBotConns, activeBotConnId],
  );

  const reachableCliBasesKey = useMemo(
    () =>
      connectedBases
        .filter((b) => b.reachable && b.has_cli_token)
        .map((b) => b.server_url)
        .sort()
        .join("|"),
    [connectedBases],
  );

  const refreshSavedBotConns = async () => {
    try {
      const list = await listSavedBotConnections();
      setSavedBotConns(list);
    } catch {}
  };

  useEffect(() => {
    refreshSavedBotConns();
  }, []);

  useEffect(() => {
    if (!reachableCliBasesKey) {
      setDiscoveredBots([]);
      return;
    }
    const urls = reachableCliBasesKey.split("|").filter(Boolean);
    let cancelled = false;
    setLoadingBots(true);
    Promise.all(urls.map((u) => listBaseBots(u).catch(() => [] as BaseBotInfo[])))
      .then((results) => {
        if (!cancelled) {
          setDiscoveredBots(results.flat());
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingBots(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reachableCliBasesKey]);

  const selectSavedBotConn = (conn: PublicBotConnection) => {
    setActiveBotConnId(conn.id);
    setActiveSession((prev) => ({
      ...prev,
      base_url: conn.server_url,
      model: `bot:${conn.label}`,
    }));
    setConnectDraft(null);
    setBotConnErr(null);
    setModelMenuOpen(false);
  };

  const handleSaveBotConn = async () => {
    if (!connectDraft) return;
    setSavingBotConn(true);
    setBotConnErr(null);
    try {
      const saved = await saveBotConnection({
        label: connectDraft.label.trim() || "Base Bot",
        server_url: connectDraft.server_url.trim(),
        bot_id: connectDraft.bot_id,
        token: connectDraft.token.trim(),
      });
      await refreshSavedBotConns();
      selectSavedBotConn(saved);
    } catch (e) {
      setBotConnErr(String(e));
    } finally {
      setSavingBotConn(false);
    }
  };

  const handleDeleteBotConn = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteBotConnection(id).catch(() => {});
    if (activeBotConnId === id) {
      setActiveBotConnId(null);
      setActiveSession((prev) => ({
        ...prev,
        model: availableModels[0]?.model || "",
        base_url: availableModels[0]?.baseUrl || "http://127.0.0.1:8080/v1",
      }));
    }
    await refreshSavedBotConns();
  };

  const baseLlmUrl = baseModels
    ? `${baseModels.server_url.replace(/\/$/, "")}/api/cli/v1/llm/v1`
    : null;

  const defaultBaseModel = useMemo(() => {
    if (!baseModels || !baseModels.models.length || !baseLlmUrl) return null;
    const def =
      baseModels.models.find((m) => m.is_default || m.id === baseModels.default_model) ||
      baseModels.models[0];
    return { baseUrl: baseLlmUrl, model: def.id, shortLabel: def.short_label };
  }, [baseModels, baseLlmUrl]);

  // Auto-select first discovered local model, or fall back to Oalo Base default hosted model
  useEffect(() => {
    if (activeBotConnId || activeSession.model) return;
    if (availableModels.length > 0) {
      setActiveSession((prev) => ({
        ...prev,
        model: availableModels[0].model,
        base_url: availableModels[0].baseUrl,
      }));
    } else if (defaultBaseModel) {
      setActiveSession((prev) => ({
        ...prev,
        model: defaultBaseModel.model,
        base_url: defaultBaseModel.baseUrl,
      }));
    }
  }, [availableModels, defaultBaseModel, activeSession.model, activeBotConnId]);

  useEffect(() => {
    listProjects()
      .then((projs) => {
        setProjects(projs);
      })
      .catch(() => {});
  }, []);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || null,
    [projects, activeProjectId],
  );

  // Live timer while thinking/streaming
  useEffect(() => {
    if (!streamingReqId || !streamStartMs) {
      setLiveSec(0);
      return;
    }
    const id = setInterval(() => {
      setLiveSec((Date.now() - streamStartMs) / 1000);
    }, 100);
    return () => clearInterval(id);
  }, [streamingReqId, streamStartMs]);

  // Cmd+N shortcut for New Chat & Esc to close popovers/stop generation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "n" || e.key === "N")) {
        e.preventDefault();
        handleNewChat();
        setTimeout(() => textareaRef.current?.focus(), 20);
      } else if (e.key === "Escape") {
        if (modelMenuOpen || samplerMenuOpen) {
          setModelMenuOpen(false);
          setSamplerMenuOpen(false);
        } else if (streamingReqId) {
          handleStop();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modelMenuOpen, samplerMenuOpen, streamingReqId]);

  // Click outside popovers
  useEffect(() => {
    if (!modelMenuOpen && !samplerMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
      if (samplerMenuRef.current && !samplerMenuRef.current.contains(e.target as Node)) {
        setSamplerMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [modelMenuOpen, samplerMenuOpen]);

  const refreshSessions = async () => {
    try {
      const list = await listSessions();
      setSessions(list);
    } catch {}
  };

  useEffect(() => {
    refreshSessions();
  }, []);

  // Smart auto-scroll: never hijack scroll when user scrolled up
  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distFromBottom < 80;
    setShowJumpBottom(distFromBottom > 180);
  };

  useEffect(() => {
    if (stickToBottomRef.current) {
      scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [activeSession.messages, streamingReqId]);

  // Auto-grow composer textarea
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 196)}px`;
  }, [input]);

  useEffect(() => {
    const scope = createListenerScope();

    scope.add(
      onBaseBotConv((ev) => {
        if (activeReqIdRef.current && ev.request_id !== activeReqIdRef.current) return;
        const key = `${activeSessionIdRef.current}::${ev.connection_id}`;
        setBaseConvIds((prev) => ({ ...prev, [key]: ev.conversation_id }));
      }),
    );

    scope.add(
      onChatChunk((ev) => {
        if (activeReqIdRef.current && ev.request_id !== activeReqIdRef.current) return;
        const assistId = activeAssistantIdRef.current;
        if (!assistId) return;
        const parsed = parserRef.current
          ? parserRef.current.push(ev.delta_content)
          : { content: ev.delta_content, reasoning: "" };
        const addReason = (ev.delta_reasoning || "") + parsed.reasoning;
        const addContent = parsed.content;

        setActiveSession((prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === assistId
              ? {
                  ...m,
                  content: m.content + addContent,
                  reasoning: (m.reasoning || "") + addReason,
                }
              : m,
          ),
        }));
      }),
    );

    scope.add(
      onChatDone((ev) => {
        if (activeReqIdRef.current && ev.request_id !== activeReqIdRef.current) return;
        const assistId = activeAssistantIdRef.current;
        const tail = parserRef.current ? parserRef.current.flush() : { content: "", reasoning: "" };
        parserRef.current = null;
        activeAssistantIdRef.current = null;
        activeReqIdRef.current = null;
        setStreamingReqId(null);
        setStreamStartMs(null);

        setActiveSession((prev) => {
          const updated: ChatSession = {
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === assistId
                ? {
                    ...m,
                    content: (m.content + tail.content).trim(),
                    reasoning: ((m.reasoning || "") + tail.reasoning).trim() || null,
                    tokens: ev.tokens,
                    tok_per_sec: ev.tok_per_sec,
                  }
                : m,
            ),
          };
          saveSession(updated).then(() => refreshSessions()).catch(() => {});
          return updated;
        });
      }),
    );

    scope.add(
      onChatError((ev) => {
        if (activeReqIdRef.current && ev.request_id !== activeReqIdRef.current) return;
        parserRef.current = null;
        activeAssistantIdRef.current = null;
        activeReqIdRef.current = null;
        setStreamingReqId(null);
        setStreamStartMs(null);
        setErrorMsg(ev.error);
      }),
    );

    return () => scope.dispose();
  }, []);

  const handleNewChat = () => {
    if (streamingReqId) {
      cancelChatStream(streamingReqId).catch(() => {});
      setStreamingReqId(null);
      setStreamStartMs(null);
    }
    setErrorMsg(null);
    setActiveSession((prev) => ({
      id: makeId("sess"),
      title: "New Chat",
      model: prev.model || availableModels[0]?.model || "",
      base_url: prev.base_url || availableModels[0]?.baseUrl || "http://127.0.0.1:8080/v1",
      system_prompt: prev.system_prompt,
      temperature: prev.temperature,
      messages: [],
      updated_at: new Date().toISOString(),
    }));
  };

  const handleOpenSession = async (id: string) => {
    try {
      const loaded = await loadSession(id);
      setActiveSession(loaded);
      if (loaded.model.startsWith("bot:")) {
        const matched = savedBotConns.find(
          (c) => c.server_url === loaded.base_url && `bot:${c.label}` === loaded.model,
        );
        setActiveBotConnId(matched ? matched.id : null);
      } else {
        setActiveBotConnId(null);
      }
      setErrorMsg(null);
      stickToBottomRef.current = true;
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleDeleteSession = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteSession(id).catch(() => {});
    refreshSessions();
    if (activeSession.id === id) handleNewChat();
  };

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
    } catch {}
  };

  const formatBytes = (n: number) => {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  };

  const readBrowserFileAsAttachment = (file: File): Promise<ChatAttachmentRecord> =>
    new Promise((resolve, reject) => {
      const mime = file.type || "application/octet-stream";
      const isImg = mime.startsWith("image/") && mime !== "image/svg+xml";
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
      if (isImg) {
        reader.onload = () => {
          resolve({
            id: makeId("att"),
            name: file.name,
            path: null,
            kind: "image",
            mime,
            size_bytes: file.size,
            data_url: String(reader.result || ""),
            text_preview: null,
            truncated: false,
          });
        };
        reader.readAsDataURL(file);
      } else {
        reader.onload = () => {
          const text = String(reader.result || "");
          const truncated = text.length > 48 * 1024;
          resolve({
            id: makeId("att"),
            name: file.name,
            path: null,
            kind: "text",
            mime: mime === "application/octet-stream" ? "text/plain" : mime,
            size_bytes: file.size,
            data_url: null,
            text_preview: truncated ? text.slice(0, 48 * 1024) : text,
            truncated,
          });
        };
        reader.readAsText(file);
      }
    });

  const handleAttachFiles = async () => {
    setErrorMsg(null);
    if (isTauri()) {
      try {
        const paths = await pickChatFiles();
        if (paths.length === 0) return;
        const inspected = await Promise.all(paths.map((p) => inspectChatAttachment(p)));
        setPendingAttachments((prev) => [...prev, ...inspected]);
      } catch (e) {
        setErrorMsg(String(e));
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserFileInput = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setErrorMsg(null);
    try {
      const records = await Promise.all(
        Array.from(files).map((f) => readBrowserFileAsAttachment(f)),
      );
      setPendingAttachments((prev) => [...prev, ...records]);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleAttachFolder = async () => {
    setErrorMsg(null);
    try {
      let folderPath: string | null = null;
      if (isTauri()) {
        folderPath = await pickChatFolder();
      } else {
        folderPath = activeProject?.path || window.prompt("Enter local folder path to attach:");
      }
      if (!folderPath) return;
      const listed = await localListDir(folderPath, 80);
      setAttachedFolder({ path: folderPath, listing: listed.output });
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const fileItems = items
      .filter((it) => it.kind === "file")
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (fileItems.length === 0) return;
    e.preventDefault();
    try {
      const records = await Promise.all(fileItems.map((f) => readBrowserFileAsAttachment(f)));
      setPendingAttachments((prev) => [...prev, ...records]);
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingOver(false);
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    await handleBrowserFileInput(files);
  };

  const executeLocalTool = async (cardKey: string, act: AssistantActionCard) => {
    setToolStates((prev) => ({ ...prev, [cardKey]: { status: "running" } }));
    try {
      let out: LocalToolOutput;
      const defaultDir = attachedFolder?.path || activeProject?.path || null;
      switch (act.type) {
        case "list_dir":
          out = await localListDir(act.path || defaultDir || ".");
          break;
        case "read_file":
          out = await localReadFile(act.path || "", act.offset, act.max_bytes);
          break;
        case "search_files":
          out = await localSearchFiles(act.dir || defaultDir || ".", act.query || "");
          break;
        case "base64_transform":
          out = await localBase64Transform({
            mode: act.mode || "decode",
            inputPath: act.input_path || act.path || null,
            text: act.text || null,
            outputPath: act.output_path || null,
          });
          break;
        case "run_command":
          out = await localRunCommand(act.command || "", act.cwd || defaultDir, 30);
          break;
        default:
          throw new Error(`Unsupported local tool: ${act.type}`);
      }
      setToolStates((prev) => ({ ...prev, [cardKey]: { status: "done", output: out } }));
      return out;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setToolStates((prev) => ({ ...prev, [cardKey]: { status: "error", error: msg } }));
      return null;
    }
  };

  const handleSend = async (overrideText?: string) => {
    const rawText = (overrideText ?? input).trim();
    const attached = overrideText ? [] : pendingAttachments;
    if ((!rawText && attached.length === 0) || streamingReqId) return;
    const text =
      rawText ||
      (attached.some((a) => a.kind === "image")
        ? "Inspect the attached image(s) and describe what you see."
        : "Inspect the attached local file(s).");
    if (!activeBotConn && !activeSession.model) {
      setErrorMsg(
        "No local model or Base bot active. Launch a GGUF in Models or select a Base Bot.",
      );
      return;
    }

    setErrorMsg(null);
    if (!overrideText) {
      setInput("");
      setPendingAttachments([]);
    }
    stickToBottomRef.current = true;

    const storedAttachments: StoredAttachment[] = attached.map((a) => ({
      id: a.id,
      name: a.name,
      path: a.path ?? null,
      kind: a.kind,
      mime: a.mime,
      size_bytes: a.size_bytes,
      // Keep thumbnail data_url in session history when reasonably sized (<= 2 MB)
      data_url: a.kind === "image" && a.data_url && a.data_url.length <= 2_800_000 ? a.data_url : null,
    }));

    const userMsg: StoredMessage = {
      id: makeId("msg"),
      role: "user",
      content: text,
      attachments: storedAttachments,
      created_at: new Date().toISOString(),
    };
    const assistId = makeId("msg");
    const assistMsg: StoredMessage = {
      id: assistId,
      role: "assistant",
      content: "",
      reasoning: "",
      created_at: new Date().toISOString(),
    };

    const nextTitle =
      activeSession.messages.length === 0 ? text.slice(0, 52) : activeSession.title;

    const updatedSession: ChatSession = {
      ...activeSession,
      title: nextTitle,
      messages: [...activeSession.messages, userMsg, assistMsg],
    };
    setActiveSession(updatedSession);

    const reqId = makeId("req");
    parserRef.current = createThinkParser();
    activeAssistantIdRef.current = assistId;
    activeReqIdRef.current = reqId;
    setStreamingReqId(reqId);
    setStreamStartMs(Date.now());

    // Build structured file context block for text & binary attachments
    const fileContextParts: string[] = [];
    const imageParts: ChatImagePart[] = [];
    for (const a of attached) {
      if (a.kind === "image" && a.data_url) {
        imageParts.push({ data_url: a.data_url, detail: "auto" });
        fileContextParts.push(
          `[Attached photo: "${a.name}" (${a.mime}, ${formatBytes(a.size_bytes)})${a.path ? ` | local_path: ${a.path}` : ""}]`,
        );
      } else if (a.kind === "text") {
        fileContextParts.push(
          `[Attached local file: "${a.name}" (${a.mime}, ${formatBytes(a.size_bytes)})${a.path ? ` | local_path: ${a.path}` : ""}${a.truncated ? " | preview truncated at 48 KB" : ""}]\n\`\`\`\n${a.text_preview || ""}\n\`\`\``,
        );
      } else {
        fileContextParts.push(
          `[Attached binary file: "${a.name}" (${a.mime}, ${formatBytes(a.size_bytes)})${a.path ? ` | local_path: ${a.path}` : ""} — use local tools (base64_transform or run_command) on local_path if you need to inspect or decode it.]`,
        );
      }
    }
    const composedUserPrompt =
      fileContextParts.length > 0 ? `${fileContextParts.join("\n\n")}\n\n${text}` : text;

    if (activeBotConn) {
      const convKey = `${updatedSession.id}::${activeBotConn.id}`;
      const existingConvId = baseConvIds[convKey] ?? null;
      try {
        await streamBaseBotChat({
          request_id: reqId,
          connection_id: activeBotConn.id,
          conversation_id: existingConvId,
          text: composedUserPrompt,
        });
      } catch (e) {
        setStreamingReqId(null);
        setStreamStartMs(null);
        setErrorMsg(String(e));
      }
      return;
    }

    const primaryBase =
      connectedBases.find((b) => b.reachable && b.has_cli_token) || connectedBases[0] || null;
    const [workspacePreamble, platformDocs] = await Promise.all([
      getAgentContextPreamble(activeProjectId).catch(() => null),
      getPlatformDocsContext(text, primaryBase?.server_url || null, connectedBases.length > 0).catch(
        () => null,
      ),
    ]);
    const unifiedSystem = buildUnifiedAssistantSystemPrompt({
      baseSystemPrompt: updatedSession.system_prompt,
      workspacePreamble,
      activeAppName: activeProject?.name || null,
      designHandoffMode,
      attachedFolder,
    });

    const apiMessages: Array<{ role: string; content: string; images?: ChatImagePart[] }> = [
      { role: "system", content: unifiedSystem },
    ];
    for (const m of activeSession.messages) {
      const priorImgs: ChatImagePart[] = (m.attachments || [])
        .filter((a) => a.kind === "image" && Boolean(a.data_url))
        .map((a) => ({ data_url: a.data_url!, detail: "auto" }));
      apiMessages.push({
        role: m.role,
        content: m.content,
        ...(priorImgs.length > 0 ? { images: priorImgs } : {}),
      });
    }
    const finalUserContent =
      platformDocs?.context_block && platformDocs.context_block.trim()
        ? `${platformDocs.context_block}\n\n${composedUserPrompt}`
        : composedUserPrompt;
    apiMessages.push({
      role: "user",
      content: finalUserContent,
      ...(imageParts.length > 0 ? { images: imageParts } : {}),
    });

    try {
      await streamChat({
        request_id: reqId,
        base_url: updatedSession.base_url,
        model: updatedSession.model,
        messages: apiMessages,
        temperature: updatedSession.temperature,
      });
    } catch (e) {
      setStreamingReqId(null);
      setStreamStartMs(null);
      setErrorMsg(String(e));
    }
  };

  const handleStop = () => {
    if (streamingReqId) {
      cancelChatStream(streamingReqId).catch(() => {});
    }
  };

  const activeHostedModel = useMemo(() => {
    if (activeBotConn || !baseModels || !baseLlmUrl) return null;
    if (activeSession.base_url !== baseLlmUrl) return null;
    return baseModels.models.find((m) => m.id === activeSession.model) || null;
  }, [activeBotConn, baseModels, baseLlmUrl, activeSession.base_url, activeSession.model]);

  const activeServerName = activeBotConn
    ? activeBotConn.server_url.replace(/^https?:\/\//, "").replace(/\.oalo\.ai$/, "")
    : activeHostedModel && baseModels
      ? `${baseModels.server_url.replace(/^https?:\/\//, "").replace(/\.oalo\.ai$/, "")} · Base`
      : availableModels.find(
          (m) => m.baseUrl === activeSession.base_url && m.model === activeSession.model,
        )?.serverName || "local";

  const activeDisplayLabel = activeBotConn
    ? activeBotConn.label
    : activeHostedModel
      ? activeHostedModel.short_label
      : shortModel(activeSession.model);

  const unconnectedDiscoveredBots = useMemo(
    () =>
      discoveredBots.filter(
        (b) =>
          !savedBotConns.some(
            (c) => c.server_url === b.server_url && c.bot_id === b.id,
          ),
      ),
    [discoveredBots, savedBotConns],
  );

  return (
    <div className="flex h-full min-h-0">
      {/* Collapsible Left Sessions Sidebar */}
      {sidebarOpen && (
        <aside className="w-[244px] shrink-0 border-r border-hairline bg-window flex flex-col">
          <div className="px-3 pt-3 pb-2.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-mono uppercase tracking-[0.1em] text-ink-muted px-1">
              Local Threads
            </span>
            <button
              onClick={handleNewChat}
              className="h-7 px-2.5 rounded-lg bg-card hover:bg-surface-2 border border-hairline hover:border-hairline-strong text-ink text-[11.5px] font-medium inline-flex items-center gap-1 transition-colors"
              title="New local chat (⌘N)"
            >
              <Plus className="w-3.5 h-3.5 text-teal-bright" />
              New
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
            {sessions.length === 0 ? (
              <div className="px-3 py-8 text-center text-[11.5px] text-ink-muted leading-relaxed">
                Stored privately on this machine.
                <div className="font-mono text-[10px] text-ink-faint mt-1">
                  ~/.oalo/desktop/sessions
                </div>
              </div>
            ) : (
              sessions.map((s) => {
                const isSelected = activeSession.id === s.id;
                return (
                  <div
                    key={s.id}
                    onClick={() => handleOpenSession(s.id)}
                    className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-[10px] cursor-pointer border transition-colors ${
                      isSelected
                        ? "bg-surface-2 border-hairline text-ink"
                        : "border-transparent text-ink-secondary hover:bg-card/70 hover:text-ink"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium truncate leading-snug">
                        {s.title}
                      </div>
                      <div className="text-[10px] font-mono text-ink-muted truncate mt-0.5 flex items-center gap-1.5">
                        <span className="truncate">{shortModel(s.model)}</span>
                        <span className="text-ink-faint">·</span>
                        <span>{relativeDate(s.updated_at)}</span>
                      </div>
                    </div>
                    <button
                      onClick={(e) => handleDeleteSession(s.id, e)}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded-md hover:bg-[var(--status-err-bg)] text-ink-faint hover:text-err transition-all shrink-0"
                      title="Delete chat"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Quiet Base Upgrade Footer Card (Juice-1 editorial craft) */}
          <div className="p-2.5 border-t border-hairline">
            <div className="rounded-xl bg-card border border-hairline p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-ink">
                <span className="inline-flex items-center gap-1.5">
                  <Cloud className="w-3.5 h-3.5 text-teal-eyebrow" />
                  {hasBase ? "Oalo Base Linked" : "Upgrade to Base"}
                </span>
              </div>
              <p className="text-[11px] text-ink-muted leading-snug">
                {hasBase
                  ? "Bridge your local GGUF or steer Harmony from your phone."
                  : "Reach this Mac from your phone, run 24/7, or deploy apps live."}
              </p>
              <button
                onClick={onOpenBaseModal}
                className="text-[11px] font-medium text-teal-eyebrow hover:text-mint transition-colors inline-flex items-center gap-1 pt-0.5"
              >
                {hasBase ? "Manage bridge →" : "Explore Oalo Base →"}
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Main Editorial Reading Canvas (supports Drag & Drop photos/files) */}
      <div
        className="flex-1 flex flex-col min-w-0 bg-canvas oalo-horizon relative"
        onDragOver={(e) => {
          e.preventDefault();
          if (!isDraggingOver) setIsDraggingOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setIsDraggingOver(false);
        }}
        onDrop={handleDrop}
      >
        {isDraggingOver && (
          <div className="absolute inset-3 z-40 rounded-2xl border-2 border-dashed border-teal-bright bg-canvas/90 backdrop-blur-md flex flex-col items-center justify-center gap-2 pointer-events-none">
            <Paperclip className="w-7 h-7 text-teal-bright" />
            <div className="text-sm font-medium text-ink">
              Drop photos or local files to attach to chat
            </div>
            <div className="text-xs text-ink-muted">
              Images go via multimodal vision · text, JSON, code &amp; base64 files attach with local paths
            </div>
          </div>
        )}
        {/* Whisper-quiet Thread Header (only shown once conversation starts) */}
        {activeSession.messages.length > 0 && (
          <div className="h-10 shrink-0 px-6 flex items-center justify-between gap-2 border-b border-hairline/70 relative z-10">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="font-serif text-[14.5px] font-medium text-ink truncate">
                {activeSession.title}
              </span>
              <span className="text-[10.5px] font-mono text-ink-muted shrink-0 inline-flex items-center gap-1">
                {activeBotConn && <Network className="w-3 h-3 text-teal-bright" />}
                {activeDisplayLabel} · {activeServerName}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {onExecuteAction && (
                <>
                  <button
                    onClick={() =>
                      onExecuteAction(
                        {
                          type: "open_design",
                          title: activeSession.title,
                          prompt:
                            activeSession.messages[activeSession.messages.length - 1]?.content.slice(0, 280) ||
                            activeSession.title,
                        },
                        activeProjectId,
                      )
                    }
                    className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink px-2 py-1 rounded-md hover:bg-surface-2 transition-colors"
                    title="Send this direction to Design Studio"
                  >
                    <Palette className="w-3 h-3 text-teal-eyebrow" />
                    Design
                  </button>
                  {activeProject && (
                    <>
                      <button
                        onClick={() =>
                          onExecuteAction(
                            {
                              type: "start_thread",
                              title: activeSession.title.slice(0, 40),
                              prompt:
                                activeSession.messages[activeSession.messages.length - 1]?.content.slice(0, 600) ||
                                activeSession.title,
                            },
                            activeProject.id,
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink px-2 py-1 rounded-md hover:bg-surface-2 transition-colors"
                        title={`Launch an isolated Worktree Thread in ${activeProject.name}`}
                      >
                        <GitBranch className="w-3 h-3 text-teal-eyebrow" />
                        Thread
                      </button>
                      <button
                        onClick={() =>
                          onExecuteAction(
                            {
                              type: "plan_harmony",
                              title: activeSession.title.slice(0, 40),
                              prompt:
                                activeSession.messages[activeSession.messages.length - 1]?.content.slice(0, 800) ||
                                activeSession.title,
                            },
                            activeProject.id,
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink px-2 py-1 rounded-md hover:bg-surface-2 transition-colors"
                        title={`Plan a multi-agent Harmony wave in ${activeProject.name}`}
                      >
                        <Layers className="w-3 h-3 text-teal-eyebrow" />
                        Harmony
                      </button>
                    </>
                  )}
                </>
              )}
              <button
                onClick={handleNewChat}
                className="text-[11px] text-ink-muted hover:text-ink px-2 py-1 rounded-md hover:bg-surface-2 transition-colors"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Message Stream */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto px-6 pt-8 pb-36 relative z-10"
        >
          {activeSession.messages.length === 0 ? (
            /* Editorial Empty State */
            <div className="max-w-[600px] mx-auto pt-10 flex flex-col items-center text-center oalo-fade-in">
              {/* Active Model or Base Bot Status Pill */}
              {activeBotConn ? (
                <button
                  onClick={() => setModelMenuOpen(true)}
                  className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] hover:border-teal-bright text-[11.5px] font-mono text-teal-eyebrow transition-colors mb-5"
                >
                  <Network className="w-3.5 h-3.5 text-teal-bright" />
                  <span className="text-ink">{activeBotConn.label}</span>
                  <span className="text-ink-faint">·</span>
                  <span>{activeServerName} · Knowledge Graph</span>
                </button>
              ) : activeHostedModel ? (
                <button
                  onClick={() => setModelMenuOpen(true)}
                  className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] hover:border-teal-bright text-[11.5px] font-mono text-teal-eyebrow transition-colors mb-5"
                >
                  <Cloud className="w-3.5 h-3.5 text-teal-bright" />
                  <span className="text-ink">{activeHostedModel.short_label}</span>
                  <span className="text-ink-faint">·</span>
                  <span>{activeServerName}</span>
                </button>
              ) : activeSession.model ? (
                <button
                  onClick={() => setModelMenuOpen(true)}
                  className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-card border border-hairline hover:border-hairline-strong text-[11.5px] font-mono text-ink-secondary transition-colors mb-5"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-teal-bright shadow-[0_0_8px_rgba(20,184,166,0.75)]" />
                  <span className="text-ink">{shortModel(activeSession.model)}</span>
                  <span className="text-ink-faint">·</span>
                  <span>{activeServerName}</span>
                </button>
              ) : (
                <button
                  onClick={onGoToModels}
                  className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-warn text-[11.5px] font-medium mb-5 hover:opacity-90 transition-opacity"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  No local server active — Launch a HuggingFace GGUF →
                </button>
              )}

              <h1 className="font-serif text-[30px] font-medium tracking-[-0.025em] text-ink leading-[1.16]">
                Private local intelligence.
              </h1>
              <p className="text-[13.5px] text-ink-secondary mt-2.5 max-w-md leading-relaxed">
                Zero cloud logging. Runs directly on{" "}
                <span className="text-ink font-medium">
                  {hardware ? hardware.accelerator : "your hardware"}
                </span>{" "}
                with full control over weights, reasoning traces, and samplers.
              </p>

              {/* 2×2 Tactile Prompt Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full mt-8 text-left">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.title}
                    onClick={() => {
                      setInput(item.prompt);
                      textareaRef.current?.focus();
                    }}
                    className="group rounded-xl bg-card hover:bg-surface-2 border border-hairline hover:border-hairline-strong p-3.5 shadow-[inset_0_1px_0_var(--border-specular)] transition-all active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-2 text-[12.5px] font-medium text-ink mb-1">
                      <item.icon className="w-3.5 h-3.5 text-teal-eyebrow group-hover:text-teal-bright transition-colors" />
                      {item.title}
                    </div>
                    <div className="text-[11.5px] text-ink-muted leading-snug line-clamp-2">
                      {item.preview}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Editorial Message Stream */
            <div className="max-w-[740px] mx-auto space-y-6">
              {activeSession.messages.map((m, idx) => {
                const isLast = idx === activeSession.messages.length - 1;
                const isThisStreaming = Boolean(streamingReqId && isLast && m.role === "assistant");
                const hasThink = Boolean(m.reasoning && m.reasoning.trim().length > 0);
                const isCurrentlyThinking = Boolean(isThisStreaming && hasThink && !m.content);
                const thinkOpen =
                  expandedThink[m.id] !== undefined ? expandedThink[m.id] : isCurrentlyThinking;

                if (m.role === "user") {
                  return (
                    <div key={m.id} className="flex justify-end group oalo-fade-in">
                      <div className="flex items-end gap-2 max-w-[78%]">
                        <button
                          onClick={() => handleCopyMessage(m.id, m.content)}
                          className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg text-ink-faint hover:text-ink hover:bg-surface-2 transition-all mb-1"
                          title="Copy message"
                        >
                          {copiedId === m.id ? (
                            <Check className="w-3.5 h-3.5 text-ok" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <div className="rounded-[18px] rounded-br-[5px] bg-bubble border border-hairline px-4 py-2.5 text-[14px] leading-[1.6] text-ink whitespace-pre-wrap break-words shadow-[inset_0_1px_0_var(--border-specular)] space-y-2">
                          {m.attachments && m.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-2 pb-1">
                              {m.attachments.map((att) =>
                                att.kind === "image" && att.data_url ? (
                                  <div
                                    key={att.id}
                                    className="relative rounded-xl overflow-hidden border border-hairline bg-code max-w-[200px]"
                                  >
                                    <img
                                      src={att.data_url}
                                      alt={att.name}
                                      className="max-h-36 w-auto object-cover block"
                                    />
                                    <div className="px-2 py-0.5 text-[10px] font-mono text-ink-muted truncate bg-card/90 border-t border-hairline">
                                      {att.name}
                                    </div>
                                  </div>
                                ) : (
                                  <div
                                    key={att.id}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-code border border-hairline text-[11px] font-mono text-ink-secondary"
                                    title={att.path || att.name}
                                  >
                                    {att.kind === "image" ? (
                                      <ImageIcon className="w-3 h-3 text-teal-eyebrow shrink-0" />
                                    ) : (
                                      <FileText className="w-3 h-3 text-teal-eyebrow shrink-0" />
                                    )}
                                    <span className="truncate max-w-[180px]">{att.name}</span>
                                    <span className="text-ink-faint">{formatBytes(att.size_bytes)}</span>
                                  </div>
                                ),
                              )}
                            </div>
                          )}
                          <div>{m.content}</div>
                        </div>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={m.id} className="flex items-start gap-3.5 group oalo-fade-in">
                    {/* Refined Oalo Assistant Mark */}
                    <div className="w-7 h-7 rounded-full shrink-0 mt-0.5 flex items-center justify-center bg-[radial-gradient(circle_at_35%_30%,#137c78_0%,#062c2a_100%)] border border-teal-bright/45 shadow-[0_0_14px_rgba(12,148,144,0.22)]">
                      <span className="w-2.5 h-2.5 rounded-full border-[1.8px] border-[#f5f5f2]" />
                    </div>

                    <div className="flex-1 min-w-0 space-y-2.5">
                      {/* Author Header */}
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] font-mono text-ink-muted inline-flex items-center gap-1.5">
                          {activeBotConn && <Network className="w-3 h-3 text-teal-bright" />}
                          {activeDisplayLabel}
                        </span>
                        {!isThisStreaming && m.content && (
                          <button
                            onClick={() =>
                              handleCopyMessage(m.id, parseAssistantActions(m.content).cleanContent)
                            }
                            className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-ink-muted hover:text-ink hover:bg-surface-2 transition-all"
                          >
                            {copiedId === m.id ? (
                              <>
                                <Check className="w-3 h-3 text-ok" />
                                <span className="text-ok">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>

                      {/* Collapsible <think> Reasoning Card (Juice-1 teal accordion) */}
                      {hasThink && (
                        <div className="rounded-[11px] bg-think border border-[var(--border-think)] overflow-hidden">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedThink((prev) => ({ ...prev, [m.id]: !thinkOpen }))
                            }
                            className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-[11px] font-mono text-teal-eyebrow hover:bg-[var(--teal-soft)] transition-colors"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Brain
                                className={`w-3.5 h-3.5 ${
                                  isCurrentlyThinking ? "animate-pulse text-teal-bright" : ""
                                }`}
                              />
                              <span>
                                {isCurrentlyThinking
                                  ? `Reasoning… ${liveSec.toFixed(1)}s`
                                  : `Reasoning trace (${m.reasoning?.length || 0} chars)`}
                              </span>
                            </span>
                            {thinkOpen ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <div
                            className={`grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                              thinkOpen
                                ? "grid-rows-[1fr] opacity-100"
                                : "grid-rows-[0fr] opacity-0"
                            }`}
                          >
                            <div className="overflow-hidden">
                              <div className="px-3.5 py-2.5 border-t border-[var(--border-think)] font-mono text-[11.5px] leading-[1.6] text-ink-muted whitespace-pre-wrap max-h-72 overflow-y-auto">
                                {m.reasoning}
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Waiting-for-first-token pulse */}
                      {isThisStreaming && !m.content && !hasThink ? (
                        <div className="flex items-center gap-1.5 py-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-teal-bright oalo-dot-1" />
                          <span className="w-1.5 h-1.5 rounded-full bg-teal-bright oalo-dot-2" />
                          <span className="w-1.5 h-1.5 rounded-full bg-teal-bright oalo-dot-3" />
                        </div>
                      ) : (
                        m.content && (() => {
                          const { cleanContent, actions } = parseAssistantActions(m.content);
                          return (
                            <div className="space-y-2.5">
                              {cleanContent && (
                                <MarkdownProse content={cleanContent} streaming={isThisStreaming} />
                              )}
                              {!isThisStreaming && actions.length > 0 && (
                                <div className="flex flex-col gap-2 pt-1">
                                  {actions.map((act, aIdx) => {
                                    const cardKey = `${m.id}_act_${aIdx}`;

                                    // ── Inline Local File / Base64 / Command Tool Card ──
                                    if (isLocalToolAction(act)) {
                                      const toolState = toolStates[cardKey];
                                      const needsApproval =
                                        requiresApprovalForAction(act) && !autoRunCommands;
                                      const ToolIcon =
                                        act.type === "base64_transform"
                                          ? Binary
                                          : act.type === "run_command"
                                            ? Terminal
                                            : act.type === "list_dir"
                                              ? FolderOpen
                                              : act.type === "search_files"
                                                ? FileSearch
                                                : FileText;
                                      const toolBadge =
                                        act.type === "base64_transform"
                                          ? `Base64 ${act.mode === "encode" ? "Encode" : "Decode"}`
                                          : act.type === "run_command"
                                            ? "Local Shell"
                                            : act.type === "list_dir"
                                              ? "List Folder"
                                              : act.type === "search_files"
                                                ? "Search Files"
                                                : "Read File";
                                      const detailLine =
                                        act.type === "run_command"
                                          ? act.command
                                          : act.type === "base64_transform"
                                            ? [
                                                act.input_path || act.path || (act.text ? `"${act.text.slice(0, 40)}${act.text.length > 40 ? "…" : ""}"` : ""),
                                                act.output_path ? `→ ${act.output_path}` : "",
                                              ]
                                                .filter(Boolean)
                                                .join(" ")
                                            : act.type === "search_files"
                                              ? `"${act.query || ""}" in ${act.dir || attachedFolder?.path || "."}`
                                              : act.path || attachedFolder?.path || ".";

                                      return (
                                        <div
                                          key={cardKey}
                                          data-testid={`local-tool-card-${act.type}`}
                                          className={`w-full rounded-xl border bg-card overflow-hidden ${
                                            needsApproval && !toolState
                                              ? "border-[var(--status-warn-border)]"
                                              : "border-[var(--teal-border)]"
                                          }`}
                                        >
                                          <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                                            <div className="min-w-0 flex items-center gap-2.5">
                                              <div
                                                className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${
                                                  needsApproval && !toolState
                                                    ? "bg-[var(--status-warn-bg)] border-[var(--status-warn-border)] text-warn"
                                                    : "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-bright"
                                                }`}
                                              >
                                                {needsApproval && !toolState ? (
                                                  <ShieldAlert className="w-4 h-4" />
                                                ) : (
                                                  <ToolIcon className="w-4 h-4" />
                                                )}
                                              </div>
                                              <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                  <span className="text-xs font-semibold text-ink truncate">
                                                    {act.title}
                                                  </span>
                                                  <span className="px-1.5 py-0.2 rounded bg-code border border-hairline font-mono text-[9.5px] text-teal-eyebrow shrink-0">
                                                    {toolBadge}
                                                  </span>
                                                </div>
                                                {detailLine && (
                                                  <div className="text-[11px] font-mono text-ink-muted truncate mt-0.5">
                                                    {detailLine}
                                                  </div>
                                                )}
                                              </div>
                                            </div>
                                            <button
                                              type="button"
                                              disabled={toolState?.status === "running"}
                                              onClick={() => executeLocalTool(cardKey, act)}
                                              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold transition-colors shrink-0 disabled:opacity-50 ${
                                                needsApproval
                                                  ? "bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200"
                                                  : "bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink"
                                              }`}
                                            >
                                              <Play className="w-3 h-3 fill-current" />
                                              {toolState?.status === "running"
                                                ? "Running…"
                                                : toolState?.status === "done"
                                                  ? "Run Again"
                                                  : needsApproval
                                                    ? "Approve & Run"
                                                    : "Run"}
                                            </button>
                                          </div>

                                          {toolState?.error && (
                                            <div className="px-3.5 py-2 border-t border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[11px] font-mono text-err">
                                              {toolState.error}
                                            </div>
                                          )}

                                          {toolState?.output && (
                                            <div className="border-t border-hairline bg-code/80 px-3.5 py-2.5 space-y-2">
                                              <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono">
                                                <span
                                                  className={
                                                    toolState.output.ok ? "text-ok" : "text-err"
                                                  }
                                                >
                                                  {toolState.output.summary}
                                                </span>
                                                <button
                                                  type="button"
                                                  disabled={Boolean(streamingReqId)}
                                                  onClick={() =>
                                                    handleSend(
                                                      `[Local Tool Output: ${toolBadge} — ${toolState.output!.summary}]\n\`\`\`\n${toolState.output!.output}\n\`\`\`\nContinue with this result.`,
                                                    )
                                                  }
                                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-[var(--teal-border)] text-teal-eyebrow disabled:opacity-40"
                                                >
                                                  Send Result to Assistant →
                                                </button>
                                              </div>
                                              <pre className="text-[11px] font-mono text-ink-body whitespace-pre-wrap break-words max-h-56 overflow-y-auto leading-relaxed">
                                                {toolState.output.output}
                                              </pre>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    }

                                    if (!onExecuteAction) return null;
                                    const Icon =
                                      act.type === "open_design"
                                        ? Palette
                                        : act.type === "branch_3d"
                                          ? Box
                                          : act.type === "start_thread"
                                            ? GitBranch
                                            : act.type === "plan_harmony"
                                              ? Layers
                                              : Cloud;
                                    const badgeLabel =
                                      act.type === "open_design"
                                        ? "Design Studio"
                                        : act.type === "branch_3d"
                                          ? `3D Scene · ${act.layer || "all"}`
                                          : act.type === "start_thread"
                                            ? "Worktree Thread"
                                            : act.type === "plan_harmony"
                                              ? "Harmony Squad"
                                              : "Oalo Base";
                                    const hasSuggestions =
                                      (act.type === "open_design" || act.type === "branch_3d") &&
                                      act.suggestions &&
                                      act.suggestions.length > 0;
                                    const isHarmonyCard = act.type === "plan_harmony";
                                    const isVisualHarmony =
                                      isHarmonyCard &&
                                      analyzeVisualDesignGoal(act.prompt || act.title).isVisual;
                                    const cardMode = harmonyCardModes[cardKey] || {
                                      runMode: "guided" as HarmonyCardRunMode,
                                      designMode: (isVisualHarmony ? "canvas" : "skip") as HarmonyCardDesignMode,
                                    };
                                    const setCardRunMode = (nextRun: HarmonyCardRunMode) => {
                                      setHarmonyCardModes((prev) => ({
                                        ...prev,
                                        [cardKey]: {
                                          runMode: nextRun,
                                          designMode: isVisualHarmony
                                            ? nextRun === "auto"
                                              ? "auto_on_brand"
                                              : "canvas"
                                            : prev[cardKey]?.designMode ?? cardMode.designMode,
                                        },
                                      }));
                                    };
                                    const setCardDesignMode = (nextDesign: HarmonyCardDesignMode) => {
                                      setHarmonyCardModes((prev) => ({
                                        ...prev,
                                        [cardKey]: {
                                          runMode: prev[cardKey]?.runMode ?? cardMode.runMode,
                                          designMode: nextDesign,
                                        },
                                      }));
                                    };
                                    return (
                                      <div
                                        key={cardKey}
                                        className="w-full rounded-xl border border-[var(--teal-border)] bg-card shadow-[inset_0_1px_0_var(--border-specular)] overflow-hidden"
                                      >
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onExecuteAction(
                                              isHarmonyCard
                                                ? {
                                                    ...act,
                                                    runMode: cardMode.runMode,
                                                    designMode: cardMode.designMode,
                                                  }
                                                : act,
                                              activeProjectId,
                                            )
                                          }
                                          className="w-full text-left hover:bg-surface-2 px-3.5 py-2.5 flex items-center justify-between gap-3 transition-all group/act"
                                        >
                                          <div className="min-w-0 flex items-center gap-2.5">
                                            <div className="w-8 h-8 rounded-lg bg-[var(--teal-soft)] border border-[var(--teal-border)] flex items-center justify-center shrink-0">
                                              <Icon className="w-4 h-4 text-teal-bright" />
                                            </div>
                                            <div className="min-w-0">
                                              <div className="flex items-center gap-2">
                                                <span className="text-xs font-semibold text-ink truncate">
                                                  {act.title}
                                                </span>
                                                <span className="px-1.5 py-0.2 rounded bg-code border border-hairline font-mono text-[9.5px] text-teal-eyebrow shrink-0">
                                                  {badgeLabel}
                                                </span>
                                              </div>
                                              {(act.prompt || act.reason) && (
                                                <div className="text-[11px] text-ink-muted truncate mt-0.5">
                                                  {act.prompt || act.reason}
                                                </div>
                                              )}
                                            </div>
                                          </div>
                                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-mint group-hover/act:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold shrink-0">
                                            {isHarmonyCard && cardMode.designMode === "canvas"
                                              ? "Design & Open"
                                              : "Open"}
                                            <ArrowUpRight className="w-3 h-3" />
                                          </span>
                                        </button>
                                        {isHarmonyCard && (
                                          <div className="px-3.5 py-2 border-t border-hairline/70 bg-surface-2/40 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                                            <div className="flex items-center gap-1">
                                              <span className="font-mono uppercase tracking-[0.06em] text-ink-muted mr-1">
                                                Run:
                                              </span>
                                              {(["guided", "auto"] as const).map((rm) => (
                                                <button
                                                  key={rm}
                                                  type="button"
                                                  onClick={() => setCardRunMode(rm)}
                                                  className={`px-2 py-0.5 rounded-full border font-mono transition-colors ${
                                                    cardMode.runMode === rm
                                                      ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow font-semibold"
                                                      : "bg-card border-hairline text-ink-muted hover:text-ink"
                                                  }`}
                                                >
                                                  {rm === "guided" ? "Guided" : "Auto"}
                                                </button>
                                              ))}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-1">
                                              <span className="font-mono uppercase tracking-[0.06em] text-ink-muted mr-1">
                                                Design:
                                              </span>
                                              {(
                                                [
                                                  { id: "canvas", label: "Canvas" },
                                                  { id: "auto_on_brand", label: "Auto (On-Brand)" },
                                                  { id: "auto_fresh", label: "Auto (Fresh)" },
                                                  { id: "skip", label: "Skip" },
                                                ] as const
                                              ).map((dm) => (
                                                <button
                                                  key={dm.id}
                                                  type="button"
                                                  onClick={() => setCardDesignMode(dm.id)}
                                                  className={`px-2 py-0.5 rounded-full border font-mono transition-colors ${
                                                    cardMode.designMode === dm.id
                                                      ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow font-semibold"
                                                      : "bg-card border-hairline text-ink-muted hover:text-ink"
                                                  }`}
                                                >
                                                  {dm.label}
                                                </button>
                                              ))}
                                            </div>
                                          </div>
                                        )}
                                        {hasSuggestions && (
                                          <div className="px-3.5 pb-2.5 pt-1.5 border-t border-hairline/70 bg-surface-2/40 space-y-1.5">
                                            <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                                              Iterate a suggested direction in Design Studio
                                            </div>
                                            <div className="flex flex-wrap gap-1.5">
                                              {act.suggestions!.map((sugg, sIdx) => (
                                                <button
                                                  key={sIdx}
                                                  type="button"
                                                  onClick={() =>
                                                    onExecuteAction(
                                                      { ...act, prompt: sugg },
                                                      activeProjectId,
                                                    )
                                                  }
                                                  className="text-left px-2.5 py-1 rounded-lg bg-card hover:bg-[var(--teal-soft)] border border-hairline hover:border-[var(--teal-border)] text-[11px] text-ink-secondary hover:text-ink transition-colors"
                                                >
                                                  {sugg}
                                                </button>
                                              ))}
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })()
                      )}

                      {/* Quiet Telemetry Footer */}
                      {!isThisStreaming && m.tok_per_sec != null && m.tok_per_sec > 0 && (
                        <div className="pt-1 flex items-center gap-3 text-[10.5px] font-mono tabular-nums text-ink-faint">
                          <span className="text-teal-eyebrow">{m.tok_per_sec.toFixed(1)} tok/s</span>
                          {m.tokens ? <span>· {m.tokens} tokens</span> : null}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={scrollEndRef} />
            </div>
          )}
        </div>

        {/* Jump to Latest Pill when user scrolled up */}
        {showJumpBottom && (
          <button
            onClick={() => {
              stickToBottomRef.current = true;
              scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
            }}
            className="absolute bottom-36 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-card/90 backdrop-blur-xl border border-hairline-strong shadow-[var(--shadow-float)] text-[11.5px] text-ink hover:bg-surface-2 transition-colors"
          >
            <ArrowDown className="w-3.5 h-3.5 text-teal-bright" />
            Latest
          </button>
        )}

        {/* Bottom Gradient Fade + Floating Glass Composer */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-canvas via-canvas/90 to-transparent pt-8 pb-4 px-5">
          <div className="pointer-events-auto max-w-[740px] mx-auto space-y-2">
            {errorMsg && (
              <div className="px-3.5 py-2 rounded-xl bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-xs text-err flex items-center justify-between gap-3">
                <span className="min-w-0 break-words">{errorMsg}</span>
                <button
                  type="button"
                  onClick={onOpenBaseModal}
                  className="text-[11px] font-mono underline hover:opacity-85 shrink-0"
                >
                  Report issue
                </button>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleBrowserFileInput(e.target.files)}
            />

            <div className="rounded-[20px] bg-[var(--bg-composer)] backdrop-blur-2xl border border-hairline-strong shadow-[var(--shadow-float)] focus-within:border-teal-bright/60 focus-within:shadow-[0_0_0_3px_var(--teal-soft),var(--shadow-float)] transition-all">
              {/* Attached Local Files, Photos (Vision), & Scoped Folder Tray */}
              {(pendingAttachments.length > 0 || attachedFolder) && (
                <div className="px-3.5 pt-3 pb-1 flex flex-wrap items-center gap-2 border-b border-hairline/60">
                  {attachedFolder && (
                    <div
                      data-testid="attached-folder-chip"
                      className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-xl bg-[var(--teal-soft)] border border-[var(--teal-border)] text-[11px] font-mono text-teal-eyebrow"
                      title={attachedFolder.path}
                    >
                      <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate max-w-[200px]">
                        {attachedFolder.path.split(/[\\/]/).filter(Boolean).pop() || attachedFolder.path}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAttachedFolder(null)}
                        className="p-0.5 rounded hover:bg-surface-2 text-ink-muted hover:text-ink"
                        title="Detach local folder"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                  {pendingAttachments.map((att) => (
                    <div
                      key={att.id}
                      data-testid={`pending-attachment-${att.kind}`}
                      className="inline-flex items-center gap-2 pl-1.5 pr-2 py-1 rounded-xl bg-code border border-hairline text-[11px]"
                      title={att.path || att.name}
                    >
                      {att.kind === "image" && att.data_url ? (
                        <img
                          src={att.data_url}
                          alt={att.name}
                          className="w-7 h-7 rounded-lg object-cover border border-hairline shrink-0"
                        />
                      ) : (
                        <div className="w-7 h-7 rounded-lg bg-surface-2 border border-hairline flex items-center justify-center shrink-0">
                          <FileText className="w-3.5 h-3.5 text-teal-eyebrow" />
                        </div>
                      )}
                      <div className="min-w-0 leading-tight">
                        <div className="font-mono text-[11px] text-ink truncate max-w-[150px]">
                          {att.name}
                        </div>
                        <div className="font-mono text-[9.5px] text-ink-muted flex items-center gap-1">
                          <span>{formatBytes(att.size_bytes)}</span>
                          {att.kind === "image" && (
                            <span className="text-teal-eyebrow">· Vision</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))
                        }
                        className="p-0.5 rounded hover:bg-surface-2 text-ink-muted hover:text-ink"
                        title="Remove attachment"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={handlePaste}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder={
                  activeBotConn
                    ? `Message ${activeBotConn.label} (Base Knowledge Graph)…`
                    : activeHostedModel
                      ? `Message ${activeHostedModel.short_label} via Oalo Base (paste or attach photos/files)…`
                      : activeSession.model
                        ? `Message ${shortModel(activeSession.model)} privately (paste or attach photos/files)…`
                        : "Launch a local model in Models or pick an Oalo Base model…"
                }
                className="w-full px-4 pt-3.5 pb-2 bg-transparent text-[14px] leading-[1.55] text-ink placeholder:text-ink-faint focus:outline-none resize-none max-h-[196px]"
              />

              {/* Bottom Composer Controls */}
              <div className="px-2.5 pb-2.5 pt-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {/* Inline Custom Model & Base Bot Picker Popover */}
                  <div className="relative" ref={modelMenuRef}>
                    <button
                      type="button"
                      onClick={() => setModelMenuOpen((v) => !v)}
                      className={`h-7 px-2.5 rounded-full border text-[11.5px] font-mono inline-flex items-center gap-1.5 max-w-[230px] transition-colors ${
                        activeBotConn || activeHostedModel
                          ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow hover:border-teal-bright"
                          : "bg-surface-2/85 hover:bg-surface-3 border-hairline text-ink"
                      }`}
                    >
                      {activeBotConn ? (
                        <Network className="w-3 h-3 text-teal-bright shrink-0" />
                      ) : activeHostedModel ? (
                        <Cloud className="w-3 h-3 text-teal-bright shrink-0" />
                      ) : (
                        <Cpu className="w-3 h-3 text-teal-bright shrink-0" />
                      )}
                      <span className="truncate">{activeDisplayLabel}</span>
                      <ChevronDown className="w-3 h-3 text-ink-muted shrink-0" />
                    </button>

                    {modelMenuOpen && (
                      <div className="absolute left-0 bottom-9 w-[348px] rounded-2xl bg-card/98 backdrop-blur-2xl border border-hairline-strong shadow-[var(--shadow-popover)] p-2 z-50 oalo-fade-in">
                        {/* Hosted Oalo Base Models (uses Base wallet — zero local GPU needed) */}
                        {baseModels && baseModels.models.length > 0 && baseLlmUrl && (
                          <div className="pb-2 mb-1.5 border-b border-hairline">
                            <div className="px-2.5 py-1 flex items-center justify-between gap-2">
                              <span className="text-[10px] font-mono uppercase tracking-[0.08em] text-teal-eyebrow inline-flex items-center gap-1.5">
                                <Cloud className="w-3 h-3" />
                                Oalo Base Models
                              </span>
                              <span className="text-[9.5px] font-mono text-ink-muted">
                                Base wallet
                              </span>
                            </div>
                            <div className="max-h-44 overflow-y-auto space-y-0.5">
                              {baseModels.models.map((bm) => {
                                const selected =
                                  !activeBotConnId &&
                                  activeSession.base_url === baseLlmUrl &&
                                  activeSession.model === bm.id;
                                const ctxLabel = bm.context_window
                                  ? bm.context_window >= 1_000_000
                                    ? `${Number((bm.context_window / 1_000_000).toFixed(1))}M`
                                    : `${Math.round(bm.context_window / 1000)}k`
                                  : null;
                                return (
                                  <button
                                    key={bm.id}
                                    type="button"
                                    onClick={() => {
                                      setActiveBotConnId(null);
                                      setActiveSession((prev) => ({
                                        ...prev,
                                        base_url: baseLlmUrl,
                                        model: bm.id,
                                      }));
                                      setModelMenuOpen(false);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs transition-colors ${
                                      selected
                                        ? "bg-[var(--teal-soft)] text-ink"
                                        : "text-ink-body hover:bg-surface-2"
                                    }`}
                                  >
                                    <div className="min-w-0 flex items-center gap-1.5">
                                      <span className="font-medium truncate">{bm.short_label}</span>
                                      {bm.is_default && (
                                        <span className="px-1.5 py-0.2 rounded bg-code border border-[var(--teal-border)] font-mono text-[9px] text-teal-eyebrow shrink-0">
                                          default
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[10px] font-mono text-ink-muted shrink-0">
                                      {ctxLabel ? `${bm.provider} · ${ctxLabel}` : bm.provider}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        <div className="px-2.5 py-1.5 flex items-center justify-between border-b border-hairline mb-1">
                          <span className="text-[10px] font-mono uppercase tracking-[0.08em] text-teal-eyebrow">
                            Local Models
                          </span>
                          <button
                            onClick={() => {
                              onRefreshEnv();
                              listLocalModels().then(setLibraryModels).catch(() => {});
                            }}
                            className="inline-flex items-center gap-1 text-[10.5px] text-ink-muted hover:text-ink"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Rescan
                          </button>
                        </div>
                        <div className="max-h-44 overflow-y-auto space-y-0.5">
                          {availableModels.length === 0 && stoppedLibraryModels.length === 0 ? (
                            <div className="px-3 py-3 text-center text-xs text-ink-muted">
                              No local models found. Pull or import one in Models.
                            </div>
                          ) : (
                            <>
                              {availableModels.map((m) => {
                                const selected =
                                  !activeBotConnId &&
                                  m.baseUrl === activeSession.base_url &&
                                  m.model === activeSession.model;
                                return (
                                  <button
                                    key={`${m.baseUrl}::${m.model}`}
                                    onClick={() => {
                                      setActiveBotConnId(null);
                                      setActiveSession((prev) => ({
                                        ...prev,
                                        base_url: m.baseUrl,
                                        model: m.model,
                                      }));
                                      setModelMenuOpen(false);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs transition-colors ${
                                      selected
                                        ? "bg-[var(--teal-soft)] text-ink"
                                        : "text-ink-body hover:bg-surface-2"
                                    }`}
                                  >
                                    <span className="font-mono truncate">{m.model}</span>
                                    <span className="text-[10px] text-ink-muted shrink-0">
                                      {m.serverName}
                                    </span>
                                  </button>
                                );
                              })}
                              {stoppedLibraryModels.map((lm) => {
                                const loadingThis = startingLocalPath === lm.path;
                                return (
                                  <button
                                    key={lm.path}
                                    onClick={() => handleSelectLibraryModel(lm)}
                                    disabled={Boolean(startingLocalPath)}
                                    className="w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs text-ink-body hover:bg-surface-2 transition-colors disabled:opacity-50"
                                    title={`Start ${lm.filename} (${lm.size_gb} GB) in Oalo Runtime`}
                                  >
                                    <span className="font-mono truncate">{lm.name}</span>
                                    <span className="text-[10px] font-mono text-teal-eyebrow shrink-0">
                                      {loadingThis ? "Loading…" : `${lm.size_gb} GB · Load`}
                                    </span>
                                  </button>
                                );
                              })}
                            </>
                          )}
                        </div>

                        {/* Base Bots & Permissioned Knowledge Graphs */}
                        <div className="mt-1.5 pt-2 border-t border-hairline">
                          <div className="px-2.5 pb-1.5 flex items-center justify-between gap-2">
                            <span className="text-[10px] font-mono uppercase tracking-[0.08em] text-teal-eyebrow inline-flex items-center gap-1.5">
                              <Network className="w-3 h-3" />
                              Base Bots · Knowledge
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setBotConnErr(null);
                                setConnectDraft({
                                  label: "",
                                  server_url: connectedBases[0]?.server_url || "",
                                  bot_id: null,
                                  token: "",
                                });
                              }}
                              className="inline-flex items-center gap-1 text-[10.5px] text-teal-eyebrow hover:text-mint font-medium"
                            >
                              <KeyRound className="w-3 h-3" />
                              Add token
                            </button>
                          </div>

                          {connectDraft ? (
                            <div className="mx-1 mb-1.5 p-2.5 rounded-xl bg-code border border-hairline space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-medium text-ink">
                                  Connect Scoped Bot API Token
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConnectDraft(null);
                                    setBotConnErr(null);
                                  }}
                                  className="text-[10.5px] text-ink-muted hover:text-ink"
                                >
                                  Cancel
                                </button>
                              </div>
                              <input
                                type="text"
                                placeholder="Bot name (e.g. Canon Archivist)"
                                value={connectDraft.label}
                                onChange={(e) =>
                                  setConnectDraft((d) => (d ? { ...d, label: e.target.value } : d))
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg bg-card border border-hairline text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright"
                              />
                              <input
                                type="text"
                                placeholder="Base URL (https://your-base.oalo.ai)"
                                value={connectDraft.server_url}
                                onChange={(e) =>
                                  setConnectDraft((d) =>
                                    d ? { ...d, server_url: e.target.value } : d,
                                  )
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg bg-card border border-hairline text-xs font-mono text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright"
                              />
                              <input
                                type="password"
                                placeholder="Scoped Bot API token (stored locally 0600)"
                                value={connectDraft.token}
                                onChange={(e) =>
                                  setConnectDraft((d) => (d ? { ...d, token: e.target.value } : d))
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg bg-card border border-hairline text-xs font-mono text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright"
                              />
                              {botConnErr && (
                                <div className="text-[10.5px] text-err break-words">
                                  {botConnErr}
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-2 pt-0.5">
                                <span className="text-[10px] text-ink-muted">
                                  Base → Bots → API Tokens
                                </span>
                                <button
                                  type="button"
                                  disabled={
                                    savingBotConn ||
                                    !connectDraft.server_url.trim() ||
                                    !connectDraft.token.trim()
                                  }
                                  onClick={handleSaveBotConn}
                                  className="px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-40 text-mint-ink text-[11px] font-semibold"
                                >
                                  {savingBotConn ? "Saving…" : "Save & Chat"}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="max-h-40 overflow-y-auto space-y-0.5">
                              {savedBotConns.map((c) => {
                                const selected = activeBotConnId === c.id;
                                const host = c.server_url
                                  .replace(/^https?:\/\//, "")
                                  .replace(/\.oalo\.ai$/, "");
                                return (
                                  <div
                                    key={c.id}
                                    onClick={() => selectSavedBotConn(c)}
                                    className={`group w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors ${
                                      selected
                                        ? "bg-[var(--teal-soft)] text-ink"
                                        : "text-ink-body hover:bg-surface-2"
                                    }`}
                                  >
                                    <div className="min-w-0 flex items-center gap-1.5">
                                      <Network className="w-3 h-3 text-teal-bright shrink-0" />
                                      <span className="font-medium truncate">{c.label}</span>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <span className="text-[10px] font-mono text-ink-muted">
                                        {host}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(e) => handleDeleteBotConn(c.id, e)}
                                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--status-err-bg)] text-ink-faint hover:text-err"
                                        title="Remove saved bot token"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}

                              {unconnectedDiscoveredBots.map((b) => (
                                <button
                                  key={`${b.server_url}::${b.id}`}
                                  type="button"
                                  onClick={() => {
                                    setBotConnErr(null);
                                    setConnectDraft({
                                      label: b.name,
                                      server_url: b.server_url,
                                      bot_id: b.id,
                                      token: "",
                                    });
                                  }}
                                  className="w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs text-ink-secondary hover:bg-surface-2 hover:text-ink transition-colors"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate font-medium">{b.name}</div>
                                    {b.search_sources && b.search_sources.length > 0 && (
                                      <div className="text-[10px] font-mono text-ink-muted truncate">
                                        {b.search_sources.slice(0, 3).join(", ")}
                                      </div>
                                    )}
                                  </div>
                                  <span className="text-[10px] font-mono text-teal-eyebrow shrink-0">
                                    Connect token →
                                  </span>
                                </button>
                              ))}

                              {loadingBots && (
                                <div className="px-3 py-2 text-center text-[11px] font-mono text-ink-muted">
                                  Discovering Base bots…
                                </div>
                              )}

                              {!loadingBots &&
                                savedBotConns.length === 0 &&
                                unconnectedDiscoveredBots.length === 0 && (
                                  <div className="px-3 py-2 text-[11px] text-ink-muted leading-snug">
                                    {connectedBases.some((b) => b.reachable)
                                      ? "No bots discovered yet — click Add token to connect any Base bot."
                                      : "Run `oalo login` or click Add token to query a Base Knowledge Graph."}
                                  </div>
                                )}
                            </div>
                          )}
                        </div>

                        <button
                          onClick={() => {
                            setModelMenuOpen(false);
                            onGoToModels();
                          }}
                          className="w-full mt-1 pt-2 pb-1 px-2.5 border-t border-hairline text-left text-[11.5px] text-teal-eyebrow hover:text-mint font-medium"
                        >
                          Browse &amp; launch HuggingFace GGUFs →
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Inline Active App Context Selector */}
                  {projects.length > 0 && (
                    <div className="inline-flex items-center gap-1 h-7 px-2 rounded-full bg-code/80 border border-hairline text-[11px] font-mono text-ink-secondary">
                      <FolderGit2 className="w-3 h-3 text-teal-eyebrow shrink-0" />
                      <select
                        value={activeProjectId || ""}
                        onChange={(e) => setActiveProjectId(e.target.value || null)}
                        className="bg-transparent text-ink focus:outline-none max-w-[125px] truncate cursor-pointer"
                        title="Attach an App so the assistant knows its stack, design system, and can launch Threads or Harmony"
                      >
                        <option value="">Private chat</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Design Canvas Handoff Toggle */}
                  <button
                    type="button"
                    onClick={toggleDesignHandoff}
                    className={`h-7 px-2.5 rounded-full border text-[11.5px] inline-flex items-center gap-1.5 transition-colors ${
                      designHandoffMode
                        ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow"
                        : "bg-transparent hover:bg-surface-2 border-transparent hover:border-hairline text-ink-muted hover:text-ink"
                    }`}
                    title="Defer visual UI & 3D design questions to Design Studio with suggested directions"
                  >
                    <Palette className="w-3 h-3" />
                    <span className="hidden sm:inline">
                      {designHandoffMode ? "Design Canvas" : "Design Canvas: Off"}
                    </span>
                  </button>

                  {/* Attach Local Files or Photos (Multimodal Vision) */}
                  <button
                    type="button"
                    onClick={handleAttachFiles}
                    className="h-7 px-2 rounded-full bg-transparent hover:bg-surface-2 border border-transparent hover:border-hairline text-[11.5px] text-ink-secondary hover:text-ink inline-flex items-center gap-1 transition-colors"
                    title="Attach photos (multimodal vision) or local files to chat — or drag/drop & paste screenshots"
                  >
                    <Paperclip className="w-3.5 h-3.5 text-teal-eyebrow" />
                    <span className="hidden md:inline">Attach</span>
                  </button>

                  {/* Attach Local Folder for File Awareness & Local Operations */}
                  <button
                    type="button"
                    onClick={handleAttachFolder}
                    className={`h-7 px-2 rounded-full border text-[11.5px] inline-flex items-center gap-1 transition-colors ${
                      attachedFolder
                        ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow"
                        : "bg-transparent hover:bg-surface-2 border-transparent hover:border-hairline text-ink-secondary hover:text-ink"
                    }`}
                    title="Attach a local folder so the assistant can inspect files and run local tools (base64, search, shell)"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span className="hidden lg:inline">Folder</span>
                  </button>

                  {/* Local Command Safety Toggle (Ask before running vs Auto-run) */}
                  <button
                    type="button"
                    onClick={toggleAutoRunCommands}
                    className={`h-7 px-2 rounded-full border text-[11px] font-mono inline-flex items-center gap-1 transition-colors ${
                      autoRunCommands
                        ? "bg-[var(--status-warn-bg)] border-[var(--status-warn-border)] text-warn"
                        : "bg-transparent hover:bg-surface-2 border-transparent hover:border-hairline text-ink-muted hover:text-ink"
                    }`}
                    title={
                      autoRunCommands
                        ? "Auto-run enabled: local shell & file-write tools run without an approval prompt (click to switch to Ask before running)"
                        : "Ask before running: local shell & file-write commands require clicking Approve & Run (click to enable Auto-run)"
                    }
                  >
                    <Terminal className="w-3 h-3" />
                    <span className="hidden xl:inline">
                      {autoRunCommands ? "Auto-run" : "Ask"}
                    </span>
                  </button>

                  {/* Upload / Import File to Base (CSV / JSON / PDF / Knowledge Graph) */}
                  {onOpenImportModal && (
                    <button
                      type="button"
                      onClick={onOpenImportModal}
                      className="h-7 px-2.5 rounded-full bg-transparent hover:bg-surface-2 border border-transparent hover:border-hairline text-[11.5px] text-ink-secondary hover:text-ink inline-flex items-center gap-1.5 transition-colors"
                      title="Upload CSV, JSON, PDF, or docs into Oalo Base (procedural Sync import or AI massage)"
                    >
                      <Upload className="w-3 h-3 text-teal-eyebrow" />
                      <span className="hidden sm:inline">Import</span>
                    </button>
                  )}

                  {/* Inline Temperature & Persona Popover */}
                  <div className="relative" ref={samplerMenuRef}>
                    <button
                      type="button"
                      onClick={() => setSamplerMenuOpen((v) => !v)}
                      className={`h-7 px-2.5 rounded-full border text-[11.5px] font-mono tabular-nums inline-flex items-center gap-1.5 transition-colors ${
                        samplerMenuOpen
                          ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow"
                          : "bg-transparent hover:bg-surface-2 border-transparent hover:border-hairline text-ink-secondary hover:text-ink"
                      }`}
                      title="Temperature & system persona"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                      <span>{activeSession.temperature.toFixed(1)}</span>
                    </button>

                    {samplerMenuOpen && (
                      <div className="absolute left-0 bottom-9 w-80 rounded-2xl bg-card/98 backdrop-blur-2xl border border-hairline-strong shadow-[var(--shadow-popover)] p-3.5 space-y-3 z-50 oalo-fade-in">
                        <div className="flex items-center justify-between">
                          <span className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-teal-eyebrow">
                            Temperature
                          </span>
                          <span className="text-[11px] font-mono tabular-nums text-ink">
                            {activeSession.temperature.toFixed(2)}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {TEMP_PRESETS.map((p) => (
                            <button
                              key={p.label}
                              onClick={() =>
                                setActiveSession((prev) => ({ ...prev, temperature: p.value }))
                              }
                              className={`py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                                Math.abs(activeSession.temperature - p.value) < 0.05
                                  ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-eyebrow"
                                  : "bg-code border-hairline text-ink-secondary hover:text-ink"
                              }`}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="1.5"
                          step="0.05"
                          value={activeSession.temperature}
                          onChange={(e) =>
                            setActiveSession((prev) => ({
                              ...prev,
                              temperature: parseFloat(e.target.value),
                            }))
                          }
                          className="w-full accent-teal-brand"
                        />
                        <div className="space-y-1">
                          <label className="block text-[10.5px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                            System Persona
                          </label>
                          <textarea
                            rows={3}
                            value={activeSession.system_prompt}
                            onChange={(e) =>
                              setActiveSession((prev) => ({
                                ...prev,
                                system_prompt: e.target.value,
                              }))
                            }
                            className="w-full rounded-xl bg-code border border-hairline px-2.5 py-2 text-xs text-ink focus:outline-none focus:border-teal-bright resize-none"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Right: Streaming Status / Mint Send Circle */}
                <div className="flex items-center gap-2">
                  {streamingReqId && (
                    <span className="text-[11px] font-mono tabular-nums text-teal-eyebrow">
                      {liveSec.toFixed(1)}s
                    </span>
                  )}
                  {streamingReqId ? (
                    <button
                      onClick={handleStop}
                      className="w-8 h-8 rounded-full bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err hover:opacity-90 flex items-center justify-center transition-all active:scale-95"
                      title="Stop generating (Esc)"
                    >
                      <Square className="w-3 h-3 fill-current" />
                    </button>
                  ) : (
                    <button
                      onClick={() => handleSend()}
                      disabled={!input.trim() && pendingAttachments.length === 0}
                      className="w-8 h-8 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-25 text-mint-ink shadow-[0_4px_16px_rgba(68,216,185,0.28)] flex items-center justify-center transition-all active:scale-95"
                      title="Send message (Enter)"
                    >
                      <ArrowUp className="w-4 h-4 stroke-[2.3]" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
