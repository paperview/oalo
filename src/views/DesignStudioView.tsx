import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Check,
  Cloud,
  Cpu,
  GitBranch,
  GitMerge,
  Loader2,
  Lock,
  MapPin,
  Maximize2,
  Monitor,
  Orbit,
  Palette,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  createListenerScope,
  deleteDesignSession,
  generateDesignArtboard,
  listDesignSessions,
  listProjects,
  loadDesignSession,
  lockDesignToRepo,
  onDesignChunk,
  onDesignDone,
  onDesignError,
  saveDesignSession,
  type BaseModelCatalog,
  type DesignArtboardRecord,
  type DesignCanvasSession,
  type DesignPinRecord,
  type DesignSessionSummary,
  type LocalCliTool,
  type LocalServerInfo,
  type ManagedLlamaStatus,
  type ProjectRecord,
  type Scene3dLayers,
} from "../lib/tauri";
import {
  buildScene3dGenerationPrompts,
  buildScene3dSrcDoc,
  buildTokensFromIntent,
  buildUiArtboardSrcDoc,
  buildUiGenerationPrompts,
  CARD_3D_H,
  CARD_H,
  CARD_W,
  COLOR_PALETTES,
  compileDesignLockBundle,
  computeLineagePaths,
  defaultScene3dLayers,
  extractHtmlFromModelOutput,
  extractScene3dLayersFromOutput,
  FONT_PAIRINGS,
  makeStarter3dArtboards,
  makeStarterUiArtboards,
} from "../lib/designEngine";

interface DesignStudioViewProps {
  sidebarOpen: boolean;
  servers: LocalServerInfo[];
  llama: ManagedLlamaStatus | null;
  clis: LocalCliTool[];
  hasBase: boolean;
  baseModels?: BaseModelCatalog | null;
  initialSeed?: {
    sessionId?: string;
    projectId?: string | null;
    kind?: "ui" | "scene3d";
    prompt?: string;
    layer?: "all" | "lighting" | "environment" | "materials" | "entities";
    suggestions?: string[];
    source?: "chat" | "harmony";
    returnPrompt?: string;
  } | null;
  onConsumeInitialSeed?: () => void;
  onReturnFromHandoff?: (ret: {
    source: "chat" | "harmony";
    projectId: string | null;
    prompt?: string;
  }) => void;
  onOpenBaseModal: () => void;
  onGoToModels: () => void;
}

interface EngineChoice {
  value: string; // "local|<url>|<model>" or "cli|<provider>"
  label: string;
  kind: "local" | "cli";
  baseUrl?: string;
  model?: string;
  cliProvider?: string;
}

function makeId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function DesignStudioView({
  sidebarOpen,
  servers,
  llama,
  clis,
  hasBase,
  baseModels,
  initialSeed,
  onConsumeInitialSeed,
  onReturnFromHandoff,
  onOpenBaseModal,
  onGoToModels,
}: DesignStudioViewProps) {
  const [sessions, setSessions] = useState<DesignSessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<DesignCanvasSession | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);

  // Canvas pan & zoom
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState({ x: 40, y: 36 });
  const [zoom, setZoom] = useState(0.76);
  const panDragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const cardDragRef = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number } | null>(null);

  // Selection, modes & popovers
  const [selectedArtboardId, setSelectedArtboardId] = useState<string | null>(null);
  const [viewportByArtboard, setViewportByArtboard] = useState<Record<string, "desktop" | "mobile">>({});
  const [orbitActiveId, setOrbitActiveId] = useState<string | null>(null);
  const [pinModeId, setPinModeId] = useState<string | null>(null);
  const [pendingPin, setPendingPin] = useState<{
    artboardId: string;
    xPct: number;
    yPct: number;
    selector: string;
    elementText: string;
  } | null>(null);
  const [pinNote, setPinNote] = useState("");
  const [paletteMenuOpen, setPaletteMenuOpen] = useState(false);
  const paletteMenuRef = useRef<HTMLDivElement | null>(null);

  // 3D modular merge state
  const [mergeIds, setMergeIds] = useState<string[]>([]);
  const [mergePicks, setMergePicks] = useState<
    Record<"lighting" | "environment" | "materials" | "entities", 0 | 1>
  >({
    lighting: 0,
    environment: 1,
    materials: 0,
    entities: 0,
  });

  // Generation controls
  const [promptInput, setPromptInput] = useState("");
  const [sceneTargetLayer, setSceneTargetLayer] = useState<
    "all" | "lighting" | "environment" | "materials" | "entities"
  >("all");
  const [selectedEngine, setSelectedEngine] = useState<string>("");
  const [generatingIds, setGeneratingIds] = useState<Record<string, string>>({}); // requestId -> artboardId
  const generatingRef = useRef<Record<string, { artboardId: string; kind: "ui" | "scene3d"; baseLayers?: Scene3dLayers; acc: string }>>({});

  // Status feedback
  const [lockingId, setLockingId] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<{
    source: "chat" | "harmony";
    projectId: string | null;
    returnPrompt?: string;
    suggestions: string[];
    lockedTitle?: string;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Discover local models & CLIs for generation
  const engines = useMemo<EngineChoice[]>(() => {
    const list: EngineChoice[] = [];
    if (llama?.running && llama.ready && llama.base_url) {
      const m = llama.repo || "local-gguf";
      list.push({
        value: `local|${llama.base_url}|${m}`,
        label: `${m.split("/").pop()} (llama-server)`,
        kind: "local",
        baseUrl: llama.base_url,
        model: m,
      });
    }
    for (const s of servers) {
      if (!s.reachable) continue;
      for (const m of s.models) {
        const val = `local|${s.base_url}|${m}`;
        if (!list.some((x) => x.value === val)) {
          list.push({
            value: val,
            label: `${m} (${s.name})`,
            kind: "local",
            baseUrl: s.base_url,
            model: m,
          });
        }
      }
    }
    if (baseModels && baseModels.models.length > 0) {
      const llmBaseUrl = `${baseModels.server_url.replace(/\/$/, "")}/api/cli/v1/llm/v1`;
      for (const bm of baseModels.models) {
        list.push({
          value: `local|${llmBaseUrl}|${bm.id}`,
          label: `${bm.short_label} (Oalo Base${bm.is_default ? " · Default" : ""})`,
          kind: "local",
          baseUrl: llmBaseUrl,
          model: bm.id,
        });
      }
    }
    for (const c of clis) {
      if (c.installed && c.category === "agent") {
        list.push({
          value: `cli|${c.id}`,
          label: `${c.name} (CLI)`,
          kind: "cli",
          cliProvider: c.id,
        });
      }
    }
    return list;
  }, [servers, llama, clis, baseModels]);

  useEffect(() => {
    if (!selectedEngine && engines.length > 0) {
      setSelectedEngine(engines[0].value);
    }
  }, [engines, selectedEngine]);

  const persistSession = useCallback(async (next: DesignCanvasSession) => {
    setActiveSession(next);
    try {
      const saved = await saveDesignSession(next);
      setSessions((prev) => {
        const summary: DesignSessionSummary = {
          id: saved.id,
          title: saved.title,
          canvas_kind: saved.canvas_kind,
          project_id: saved.project_id,
          artboard_count: saved.artboards.length,
          locked_artboard_id: saved.locked_artboard_id,
          updated_at: saved.updated_at,
        };
        return [summary, ...prev.filter((s) => s.id !== saved.id)];
      });
    } catch {
      // ignore persistence error in browser preview
    }
  }, []);

  const createCanvas = useCallback(
    async (kind: "ui" | "scene3d", projectId?: string | null) => {
      const artboards = kind === "scene3d" ? makeStarter3dArtboards() : makeStarterUiArtboards();
      const sess: DesignCanvasSession = {
        id: makeId("dsn"),
        title: kind === "scene3d" ? "3D Scene Lab" : "UI Design Canvas",
        canvas_kind: kind,
        project_id: projectId ?? null,
        prompt: "",
        locked_artboard_id: null,
        artboards,
        pins: [],
        updated_at: new Date().toISOString(),
      };
      setSelectedArtboardId(artboards[0]?.id || null);
      setMergeIds([]);
      setPinModeId(null);
      setOrbitActiveId(kind === "scene3d" ? artboards[0]?.id || null : null);
      setPan({ x: 36, y: 28 });
      setZoom(0.76);
      await persistSession(sess);
    },
    [persistSession],
  );

  const didInitialLoadRef = useRef(false);
  const onConsumeSeedRef = useRef(onConsumeInitialSeed);
  onConsumeSeedRef.current = onConsumeInitialSeed;

  // Initial load of canvases & tracked apps (runs once on mount, plus whenever a new non-null initialSeed arrives)
  useEffect(() => {
    if (didInitialLoadRef.current && !initialSeed) return;
    didInitialLoadRef.current = true;
    (async () => {
      try {
        const [sessList, projs] = await Promise.all([
          listDesignSessions().catch(() => [] as DesignSessionSummary[]),
          listProjects().catch(() => [] as ProjectRecord[]),
        ]);
        setSessions(sessList);
        setProjects(projs);
        if (initialSeed) {
          onConsumeSeedRef.current?.();
          const wantKind = initialSeed.kind || "ui";
          if (initialSeed.prompt) setPromptInput(initialSeed.prompt);
          if (initialSeed.layer) setSceneTargetLayer(initialSeed.layer);
          if (initialSeed.source || (initialSeed.suggestions && initialSeed.suggestions.length > 0)) {
            setHandoff({
              source: initialSeed.source || "chat",
              projectId: initialSeed.projectId ?? projs[0]?.id ?? null,
              returnPrompt: initialSeed.returnPrompt || initialSeed.prompt,
              suggestions: initialSeed.suggestions || [],
            });
          }
          if (initialSeed.sessionId) {
            try {
              const exact = await loadDesignSession(initialSeed.sessionId);
              setActiveSession(exact);
              setSelectedArtboardId(exact.locked_artboard_id || exact.artboards[0]?.id || null);
              return;
            } catch {
              // Fall back to matching or creating a canvas below
            }
          }
          const matching = sessList.find(
            (s) =>
              s.canvas_kind === wantKind &&
              (!initialSeed.projectId || s.project_id === initialSeed.projectId),
          );
          if (matching) {
            const full = await loadDesignSession(matching.id);
            setActiveSession(full);
            setSelectedArtboardId(full.artboards[0]?.id || null);
            return;
          }
          await createCanvas(wantKind, initialSeed.projectId ?? projs[0]?.id ?? null);
          return;
        }
        if (sessList.length > 0) {
          const full = await loadDesignSession(sessList[0].id);
          setActiveSession(full);
          setSelectedArtboardId(full.artboards[0]?.id || null);
        } else {
          await createCanvas("ui", projs[0]?.id || null);
        }
      } catch {
        await createCanvas("ui", null);
      }
    })();
  }, [createCanvas, initialSeed]);

  // Close palette popover on outside click
  useEffect(() => {
    if (!paletteMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (paletteMenuRef.current && !paletteMenuRef.current.contains(e.target as Node)) {
        setPaletteMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [paletteMenuOpen]);

  // Listen for click-to-pin messages from 2D artboard iframes
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data;
      if (d?.type === "oalo_design_pin" && typeof d.artboardId === "string") {
        setPendingPin({
          artboardId: d.artboardId,
          xPct: d.xPct,
          yPct: d.yPct,
          selector: d.selector || "",
          elementText: d.elementText || "",
        });
        setPinNote("");
        setSelectedArtboardId(d.artboardId);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // Listen for streaming design generation events from Rust
  useEffect(() => {
    const scope = createListenerScope();

    scope.add(
      onDesignChunk((ev) => {
        const entry = generatingRef.current[ev.request_id];
        if (!entry) return;
        entry.acc += ev.delta;
        if (entry.kind === "ui") {
          const liveHtml = extractHtmlFromModelOutput(entry.acc);
          if (liveHtml.length > 40) {
            setActiveSession((prev) =>
              prev
                ? {
                    ...prev,
                    artboards: prev.artboards.map((a) =>
                      a.id === entry.artboardId ? { ...a, html: liveHtml } : a,
                    ),
                  }
                : prev,
            );
          }
        }
      }),
    );

    scope.add(
      onDesignDone((ev) => {
        const entry = generatingRef.current[ev.request_id];
        if (!entry) return;
        delete generatingRef.current[ev.request_id];
        setGeneratingIds((prev) => {
          const next = { ...prev };
          delete next[ev.request_id];
          return next;
        });

        setActiveSession((prev) => {
          if (!prev) return prev;
          const nextBoards = prev.artboards.map((a) => {
            if (a.id !== entry.artboardId) return a;
            if (entry.kind === "scene3d") {
              const parsed = extractScene3dLayersFromOutput(
                ev.full_text,
                entry.baseLayers || defaultScene3dLayers(),
              );
              return {
                ...a,
                title: parsed.title || a.title,
                rationale: parsed.rationale || a.rationale,
                scene_layers: parsed.layers,
                status: "ready" as const,
              };
            }
            return {
              ...a,
              html: extractHtmlFromModelOutput(ev.full_text) || a.html,
              status: "ready" as const,
            };
          });
          const updated = { ...prev, artboards: nextBoards };
          void saveDesignSession(updated).catch(() => {});
          return updated;
        });
      }),
    );

    scope.add(
      onDesignError((ev) => {
        const entry = generatingRef.current[ev.request_id];
        if (!entry) return;
        delete generatingRef.current[ev.request_id];
        setGeneratingIds((prev) => {
          const next = { ...prev };
          delete next[ev.request_id];
          return next;
        });
        setActiveSession((prev) =>
          prev
            ? {
                ...prev,
                artboards: prev.artboards.map((a) =>
                  a.id === entry.artboardId ? { ...a, status: "error", error: ev.error } : a,
                ),
              }
            : prev,
        );
      }),
    );

    return () => scope.dispose();
  }, []);

  const artboards = activeSession?.artboards || [];
  const is3dCanvas = activeSession?.canvas_kind === "scene3d";
  const cardH = is3dCanvas ? CARD_3D_H : CARD_H;
  const selectedArtboard = useMemo(
    () => artboards.find((a) => a.id === selectedArtboardId) || null,
    [artboards, selectedArtboardId],
  );
  const lineagePaths = useMemo(
    () => computeLineagePaths(artboards, cardH),
    [artboards, cardH],
  );

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const handleSelectSession = async (id: string) => {
    try {
      const loaded = await loadDesignSession(id);
      setActiveSession(loaded);
      setSelectedArtboardId(loaded.artboards[0]?.id || null);
      setMergeIds([]);
      setPinModeId(null);
      setOrbitActiveId(loaded.canvas_kind === "scene3d" ? loaded.artboards[0]?.id || null : null);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleDeleteSession = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteDesignSession(id).catch(() => {});
    const remaining = sessions.filter((s) => s.id !== id);
    setSessions(remaining);
    if (activeSession?.id === id) {
      if (remaining[0]) {
        void handleSelectSession(remaining[0].id);
      } else {
        void createCanvas("ui", projects[0]?.id || null);
      }
    }
  };

  const handleNudge = (artboardId: string, patch: Record<string, unknown>) => {
    if (!activeSession) return;
    const isReset = patch.reset_nudges === true;
    const nextBoards = activeSession.artboards.map((a) => {
      if (a.id !== artboardId) return a;
      const curIntent = a.tokens?.intent || {};
      const nextIntent = isReset
        ? {
            palette_id: curIntent.palette_id || "oalo-teal",
            mode: curIntent.mode || "dark",
            font_pairing_id: "fraunces-jakarta",
            radius: "md" as const,
          }
        : {
            ...curIntent,
            ...(patch as NonNullable<DesignArtboardRecord["tokens"]["intent"]>),
            ...(patch.brand_hue !== undefined && !patch.palette_id ? { palette_id: undefined } : {}),
            nudged_fields: Array.from(
              new Set([...(curIntent.nudged_fields || []), ...Object.keys(patch)]),
            ),
          };
      return { ...a, tokens: buildTokensFromIntent(nextIntent) };
    });
    void persistSession({ ...activeSession, artboards: nextBoards });
  };

  const handleGenerate = async (iterateParent?: DesignArtboardRecord, overrideBrief?: string) => {
    if (!activeSession) return;
    const brief = (overrideBrief ?? promptInput).trim();
    if (!brief) {
      setErrorMsg("Describe what to design or iterate on first.");
      return;
    }
    const eng = engines.find((e) => e.value === selectedEngine) || engines[0];
    if (!eng) {
      setErrorMsg("No local model or CLI found. Start a GGUF model in Models or install Claude/Codex/OpenCode.");
      return;
    }

    setErrorMsg(null);
    const parent = iterateParent || (is3dCanvas ? selectedArtboard || artboards[0] : undefined);
    const maxX = artboards.reduce((m, a) => Math.max(m, a.pos_x), -460);
    const newId = makeId(is3dCanvas ? "art3d" : "art");
    const reqId = makeId("dreq");

    const baseTokens = parent?.tokens || buildTokensFromIntent({ palette_id: "oalo-teal", mode: "dark" });
    const baseLayers = parent?.scene_layers || defaultScene3dLayers();

    const newBoard: DesignArtboardRecord = {
      id: newId,
      parent_ids: parent ? [parent.id] : [],
      lens: is3dCanvas ? sceneTargetLayer : parent ? "iteration" : "direction",
      title: brief.slice(0, 32),
      rationale: is3dCanvas
        ? `Branching ${sceneTargetLayer} layer via ${eng.label}`
        : `Generating live HTML via ${eng.label}`,
      status: "generating",
      model_label: eng.label,
      html: "",
      scene_layers: is3dCanvas ? baseLayers : null,
      tokens: baseTokens,
      pos_x: parent ? parent.pos_x + (artboards.length % 2 === 0 ? -120 : 240) : maxX + 500,
      pos_y: parent ? parent.pos_y + cardH + 110 : 48,
      branch_name: is3dCanvas ? `design/${sceneTargetLayer}-${Date.now().toString(36).slice(-4)}` : null,
      error: null,
      created_at: new Date().toISOString(),
    };

    const nextSess: DesignCanvasSession = {
      ...activeSession,
      prompt: brief,
      artboards: [...activeSession.artboards, newBoard],
    };
    setPromptInput("");
    setSelectedArtboardId(newId);
    await persistSession(nextSess);

    const parentPins = parent
      ? activeSession.pins
          .filter((p) => p.artboard_id === parent.id)
          .map((p) => `#${p.pin_number} (${p.selector}): ${p.note}`)
          .join("\n")
      : "";

    const prompts = is3dCanvas
      ? buildScene3dGenerationPrompts(brief, sceneTargetLayer, baseLayers)
      : buildUiGenerationPrompts(brief, newBoard.lens, baseTokens, parent?.html, parentPins);

    generatingRef.current[reqId] = {
      artboardId: newId,
      kind: is3dCanvas ? "scene3d" : "ui",
      baseLayers: is3dCanvas ? baseLayers : undefined,
      acc: "",
    };
    setGeneratingIds((prev) => ({ ...prev, [reqId]: newId }));

    try {
      await generateDesignArtboard({
        request_id: reqId,
        engine_kind: eng.kind,
        base_url: eng.baseUrl || null,
        model: eng.model || null,
        cli_provider: eng.cliProvider || null,
        system_prompt: prompts.system,
        user_prompt: prompts.user,
        temperature: 0.72,
      });
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleForkCard = async (art: DesignArtboardRecord) => {
    if (!activeSession) return;
    const forkId = makeId(is3dCanvas ? "art3d" : "art");
    const fork: DesignArtboardRecord = {
      ...art,
      id: forkId,
      parent_ids: [art.id],
      title: `${art.title} · Branch`,
      pos_x: art.pos_x + 120,
      pos_y: art.pos_y + cardH + 100,
      branch_name: art.scene_layers ? `design/branch-${Date.now().toString(36).slice(-4)}` : null,
      created_at: new Date().toISOString(),
    };
    setSelectedArtboardId(forkId);
    await persistSession({ ...activeSession, artboards: [...activeSession.artboards, fork] });
  };

  const handleMerge3dLayers = async () => {
    if (!activeSession || mergeIds.length !== 2) return;
    const a = artboards.find((x) => x.id === mergeIds[0]);
    const b = artboards.find((x) => x.id === mergeIds[1]);
    if (!a?.scene_layers || !b?.scene_layers) return;

    const pick = (key: "lighting" | "environment" | "materials" | "entities") =>
      mergePicks[key] === 0 ? a.scene_layers![key] : b.scene_layers![key];

    const mergedLayers: Scene3dLayers = {
      core_json: a.scene_layers.core_json,
      lighting: pick("lighting"),
      environment: pick("environment"),
      materials: pick("materials"),
      entities: pick("entities"),
    };

    const mergedId = makeId("art3d_merge");
    const merged: DesignArtboardRecord = {
      id: mergedId,
      parent_ids: [a.id, b.id],
      lens: "merged",
      title: `${a.title.split(" ")[0]} × ${b.title.split(" ")[0]}`,
      rationale: `Merged layers: L(${mergePicks.lighting === 0 ? "A" : "B"}) · E(${mergePicks.environment === 0 ? "A" : "B"}) · M(${mergePicks.materials === 0 ? "A" : "B"}) · Ent(${mergePicks.entities === 0 ? "A" : "B"})`,
      status: "ready",
      model_label: "0ms Layer Merge",
      html: "",
      scene_layers: mergedLayers,
      tokens: a.tokens,
      pos_x: Math.round((a.pos_x + b.pos_x) / 2),
      pos_y: Math.max(a.pos_y, b.pos_y) + cardH + 115,
      branch_name: `design/merged-${Date.now().toString(36).slice(-4)}`,
      error: null,
      created_at: new Date().toISOString(),
    };

    setMergeIds([]);
    setSelectedArtboardId(mergedId);
    setOrbitActiveId(mergedId);
    await persistSession({ ...activeSession, artboards: [...activeSession.artboards, merged] });
    showToast("Merged 3D scene layers into a new branch!");
  };

  const handleLockToApp = async (art: DesignArtboardRecord) => {
    if (!activeSession) return;
    const targetProj = projects.find((p) => p.id === activeSession.project_id) || projects[0];
    if (!targetProj) {
      setErrorMsg("Add an App in Harmony & Code first so Oalo knows which local repo to lock into.");
      return;
    }
    setLockingId(art.id);
    setErrorMsg(null);
    try {
      const bundle = compileDesignLockBundle(art, art.title);
      const res = await lockDesignToRepo({
        repo_path: targetProj.path,
        ...bundle,
      });
      await persistSession({
        ...activeSession,
        project_id: targetProj.id,
        locked_artboard_id: art.id,
      });
      setHandoff((prev) =>
        prev
          ? {
              ...prev,
              projectId: targetProj.id,
              lockedTitle: art.title,
            }
          : prev,
      );
      showToast(`Locked to ${targetProj.name} (${res.written_files.length} files written)`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLockingId(null);
    }
  };

  const handleSavePin = async () => {
    if (!activeSession || !pendingPin || !pinNote.trim()) return;
    const existingCount = activeSession.pins.filter(
      (p) => p.artboard_id === pendingPin.artboardId,
    ).length;
    const pin: DesignPinRecord = {
      id: makeId("pin"),
      artboard_id: pendingPin.artboardId,
      pin_number: existingCount + 1,
      x_pct: pendingPin.xPct,
      y_pct: pendingPin.yPct,
      selector: pendingPin.selector,
      element_text: pendingPin.elementText,
      note: pinNote.trim(),
    };
    setPendingPin(null);
    setPinNote("");
    await persistSession({ ...activeSession, pins: [...activeSession.pins, pin] });
  };

  const fitAll = () => {
    const el = canvasRef.current;
    if (!el || artboards.length === 0) {
      setPan({ x: 40, y: 36 });
      setZoom(0.76);
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const a of artboards) {
      minX = Math.min(minX, a.pos_x);
      minY = Math.min(minY, a.pos_y);
      maxX = Math.max(maxX, a.pos_x + CARD_W);
      maxY = Math.max(maxY, a.pos_y + cardH + 44);
    }
    const cw = Math.max(maxX - minX, 320);
    const ch = Math.max(maxY - minY, 320);
    const pad = 72;
    const z = Math.max(
      0.32,
      Math.min(1.0, Math.min((el.clientWidth - pad * 2) / cw, (el.clientHeight - pad * 2) / ch)),
    );
    setZoom(Number(z.toFixed(2)));
    setPan({
      x: Math.round((el.clientWidth - cw * z) / 2 - minX * z),
      y: Math.max(76, Math.round((el.clientHeight - ch * z) / 2 - minY * z)),
    });
  };

  // Canvas & card pointer dragging
  const onCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    panDragRef.current = { sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
  };

  const onCanvasMouseMove = (e: React.MouseEvent) => {
    if (cardDragRef.current && activeSession) {
      const { id, sx, sy, ox, oy } = cardDragRef.current;
      const dx = (e.clientX - sx) / zoom;
      const dy = (e.clientY - sy) / zoom;
      setActiveSession((prev) =>
        prev
          ? {
              ...prev,
              artboards: prev.artboards.map((a) =>
                a.id === id ? { ...a, pos_x: Math.round(ox + dx), pos_y: Math.round(oy + dy) } : a,
              ),
            }
          : prev,
      );
      return;
    }
    if (panDragRef.current) {
      setPan({
        x: panDragRef.current.ox + (e.clientX - panDragRef.current.sx),
        y: panDragRef.current.oy + (e.clientY - panDragRef.current.sy),
      });
    }
  };

  const onCanvasMouseUp = () => {
    if (cardDragRef.current && activeSession) {
      cardDragRef.current = null;
      void persistSession(activeSession);
    }
    panDragRef.current = null;
  };

  const linkedProject = projects.find((p) => p.id === activeSession?.project_id) || null;
  const activeGeneratingCount = Object.keys(generatingIds).length;

  return (
    <div className="flex h-full min-h-0 bg-canvas">
      {/* Collapsible Unlimited Canvases Sidebar */}
      {sidebarOpen && (
        <aside className="w-[252px] shrink-0 border-r border-hairline bg-window flex flex-col">
          <div className="px-3 pt-3 pb-2 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-mono uppercase tracking-[0.1em] text-ink-muted px-1">
                Local Canvases
              </span>
              <span className="text-[10px] font-mono text-ink-faint">{sessions.length}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => createCanvas("ui", activeSession?.project_id || projects[0]?.id || null)}
                className="h-7 px-2 rounded-lg bg-card hover:bg-surface-2 border border-hairline hover:border-hairline-strong text-[11px] font-medium text-ink inline-flex items-center justify-center gap-1 transition-colors"
              >
                <Palette className="w-3 h-3 text-teal-bright" />
                + 2D UI
              </button>
              <button
                onClick={() => createCanvas("scene3d", activeSession?.project_id || projects[0]?.id || null)}
                className="h-7 px-2 rounded-lg bg-[var(--teal-soft)] hover:opacity-90 border border-[var(--teal-border)] text-[11px] font-medium text-teal-eyebrow inline-flex items-center justify-center gap-1 transition-opacity"
              >
                <Box className="w-3 h-3 text-teal-bright" />
                + 3D Scene
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-1">
            {sessions.map((s) => {
              const active = s.id === activeSession?.id;
              return (
                <div
                  key={s.id}
                  onClick={() => handleSelectSession(s.id)}
                  className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl cursor-pointer border transition-colors ${
                    active
                      ? "bg-card border-hairline-strong text-ink"
                      : "border-transparent text-ink-secondary hover:bg-card/50 hover:text-ink"
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    {s.canvas_kind === "scene3d" ? (
                      <Box className={`w-3.5 h-3.5 shrink-0 ${active ? "text-teal-bright" : "text-ink-muted"}`} />
                    ) : (
                      <Palette className={`w-3.5 h-3.5 shrink-0 ${active ? "text-teal-bright" : "text-ink-muted"}`} />
                    )}
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium truncate">{s.title}</div>
                      <div className="text-[10px] font-mono text-ink-muted">
                        {s.canvas_kind === "scene3d" ? "3D Core" : "2D UI"} · {s.artboard_count}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={(e) => handleDeleteSession(s.id, e)}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--status-err-bg)] text-ink-faint hover:text-err"
                    title="Delete canvas"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Linked Repo + Engine Selector Footer */}
          <div className="p-3 border-t border-hairline space-y-2.5">
            <div className="space-y-1">
              <label className="block text-[10px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                Lock Target App
              </label>
              <select
                value={activeSession?.project_id || ""}
                onChange={(e) => {
                  if (!activeSession) return;
                  void persistSession({
                    ...activeSession,
                    project_id: e.target.value || null,
                  });
                }}
                className="w-full rounded-lg bg-code border border-hairline px-2 py-1.5 text-[11px] font-mono text-ink focus:outline-none focus:border-teal-bright"
              >
                <option value="">Standalone canvas</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[10px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                Local Engine
              </label>
              {engines.length > 0 ? (
                <select
                  value={selectedEngine}
                  onChange={(e) => setSelectedEngine(e.target.value)}
                  className="w-full rounded-lg bg-code border border-hairline px-2 py-1.5 text-[11px] font-mono text-ink focus:outline-none focus:border-teal-bright"
                >
                  {engines.map((e) => (
                    <option key={e.value} value={e.value}>
                      {e.label}
                    </option>
                  ))}
                </select>
              ) : (
                <button
                  onClick={onGoToModels}
                  className="w-full rounded-lg bg-card hover:bg-surface-2 border border-hairline px-2.5 py-1.5 text-[11px] text-teal-eyebrow text-left flex items-center gap-1.5"
                >
                  <Cpu className="w-3 h-3" />
                  Launch local model in Models →
                </button>
              )}
            </div>

            {/* Quiet Oalo Designer (Cloud) Optional Pill */}
            <button
              onClick={onOpenBaseModal}
              className="w-full rounded-lg bg-code/80 hover:bg-surface-2 border border-hairline px-2.5 py-1.5 text-[10.5px] text-ink-secondary hover:text-ink flex items-center justify-between gap-2 transition-colors"
              title="Oalo Designer cloud polish, live share links, and 1-click surface adoption via Oalo Base"
            >
              <span className="inline-flex items-center gap-1.5">
                <Cloud className="w-3 h-3 text-teal-eyebrow" />
                Oalo Designer
              </span>
              <span className="font-mono text-[9.5px] text-ink-muted">
                {hasBase ? "Base Ready" : "Base"}
              </span>
            </button>
          </div>
        </aside>
      )}

      {/* Main Infinite Canvas Column */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Docked Design Handoff Banner (never overlaps artboards) */}
        {handoff && (
          <div className="px-4 py-2.5 border-b border-[var(--teal-border)] bg-[var(--teal-soft)]/70 backdrop-blur-xl text-[11.5px] space-y-2 shrink-0 z-30 oalo-fade-in">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Palette className="w-3.5 h-3.5 text-teal-bright shrink-0" />
                <span className="font-semibold text-ink">
                  {handoff.lockedTitle
                    ? `Locked "${handoff.lockedTitle}" to repo`
                    : handoff.source === "harmony"
                      ? "Harmony Design Gate — iterate variations, then lock winner to repo"
                      : "Design Canvas Handoff — iterate suggested directions & variations"}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {onReturnFromHandoff && (
                  <button
                    type="button"
                    onClick={() => {
                      const ret = {
                        source: handoff.source,
                        projectId: handoff.projectId,
                        prompt: handoff.lockedTitle
                          ? `${handoff.returnPrompt || ""}\n\n[Locked Design System: "${handoff.lockedTitle}" in .oalo/design/DESIGN.md & theme.css — follow its tokens strictly]`.trim()
                          : handoff.returnPrompt,
                      };
                      setHandoff(null);
                      onReturnFromHandoff(ret);
                    }}
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-all ${
                      handoff.lockedTitle
                        ? "bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink shadow-[0_2px_12px_rgba(68,216,185,0.3)]"
                        : "bg-card hover:bg-surface-2 border border-hairline text-ink-secondary hover:text-ink"
                    }`}
                  >
                    {handoff.source === "harmony"
                      ? handoff.lockedTitle
                        ? "Return to Harmony & Plan Build →"
                        : "Back to Harmony"
                      : handoff.lockedTitle
                        ? "Back to Chat with Locked Design →"
                        : "Back to Chat"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setHandoff(null)}
                  className="p-1 text-ink-muted hover:text-ink"
                  title="Dismiss handoff banner"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {handoff.suggestions.length > 0 && !handoff.lockedTitle && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-mono uppercase tracking-[0.06em] text-ink-muted mr-1">
                  Try variation:
                </span>
                {handoff.suggestions.map((sugg, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={activeGeneratingCount > 0}
                    onClick={() => {
                      setPromptInput(sugg);
                      void handleGenerate(undefined, sugg);
                    }}
                    className="text-left px-2.5 py-1 rounded-lg bg-card hover:bg-surface-2 border border-hairline hover:border-[var(--teal-border)] text-[11px] text-ink-secondary hover:text-ink transition-colors disabled:opacity-45"
                  >
                    {sugg}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

      {/* Main Infinite Canvas Area */}
      <div
        ref={canvasRef}
        onMouseDown={onCanvasMouseDown}
        onMouseMove={onCanvasMouseMove}
        onMouseUp={onCanvasMouseUp}
        onMouseLeave={onCanvasMouseUp}
        className="flex-1 min-w-0 relative overflow-hidden bg-canvas select-none cursor-grab active:cursor-grabbing"
        style={{
          backgroundImage:
            "radial-gradient(circle, rgba(152,160,168,0.16) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      >
        {/* Top Floating Prompt & Generation Bar */}
        <div
          onMouseDown={(e) => e.stopPropagation()}
          className="absolute top-3.5 left-1/2 -translate-x-1/2 z-20 w-[680px] max-w-[92%] space-y-2"
        >
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-2xl bg-[var(--bg-composer)] backdrop-blur-2xl border border-hairline-strong shadow-[var(--shadow-float)]">
            {is3dCanvas && (
              <select
                value={sceneTargetLayer}
                onChange={(e) => setSceneTargetLayer(e.target.value as typeof sceneTargetLayer)}
                className="h-7 px-2 rounded-lg bg-code border border-hairline text-[11px] font-mono text-teal-eyebrow focus:outline-none"
                title="Target 3D modular layer to branch"
              >
                <option value="all">All Layers</option>
                <option value="lighting">Lighting</option>
                <option value="environment">Environment</option>
                <option value="materials">Materials</option>
                <option value="entities">Entities</option>
              </select>
            )}
            <input
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleGenerate();
                }
              }}
              placeholder={
                is3dCanvas
                  ? `Branch a 3D ${sceneTargetLayer} iteration off ${selectedArtboard?.title || "Core"}…`
                  : "Describe a UI direction or feedback for the selected artboard…"
              }
              className="flex-1 bg-transparent px-2 py-1 text-xs text-ink placeholder:text-ink-faint focus:outline-none"
            />
            <button
              onClick={() => handleGenerate(selectedArtboard || undefined)}
              disabled={!promptInput.trim() || activeGeneratingCount > 0}
              className="h-7 px-3 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-30 text-mint-ink text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition-all shrink-0"
            >
              {activeGeneratingCount > 0 ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3 h-3" />
              )}
              {is3dCanvas ? "Branch 3D" : selectedArtboard ? "Iterate" : "Generate"}
            </button>
          </div>

          {errorMsg && (
            <div className="px-3 py-1.5 rounded-xl bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-[11px] text-err flex items-center justify-between gap-2">
              <span>{errorMsg}</span>
              <button onClick={() => setErrorMsg(null)}>
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {toast && (
            <div className="px-3 py-1.5 rounded-xl bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] text-[11px] text-ok flex items-center gap-1.5">
              <Check className="w-3.5 h-3.5" />
              <span>{toast}</span>
            </div>
          )}

          {/* 3D Modular Layer Merge Bar */}
          {is3dCanvas && mergeIds.length > 0 && (
            <div className="px-3.5 py-2.5 rounded-xl bg-card/95 backdrop-blur-xl border border-[var(--teal-border)] shadow-xl text-[11.5px] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                  <GitMerge className="w-3.5 h-3.5 text-teal-bright" />
                  3D Layer Merge ({mergeIds.length}/2 branches selected)
                </span>
                <button
                  onClick={() => setMergeIds([])}
                  className="text-ink-muted hover:text-ink"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {mergeIds.length === 2 && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(["lighting", "environment", "materials", "entities"] as const).map((layer) => (
                      <button
                        key={layer}
                        onClick={() =>
                          setMergePicks((prev) => ({
                            ...prev,
                            [layer]: prev[layer] === 0 ? 1 : 0,
                          }))
                        }
                        className="px-2 py-0.5 rounded-md bg-surface-2 hover:bg-surface-3 border border-hairline font-mono text-[10.5px] text-ink"
                      >
                        {layer}:{" "}
                        <span className="text-teal-bright">
                          {mergePicks[layer] === 0 ? "A" : "B"}
                        </span>
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={handleMerge3dLayers}
                    className="px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <Sparkles className="w-3 h-3" />
                    Merge into Branch
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Transformed Infinite Plane */}
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: "0 0",
            position: "absolute",
            top: 0,
            left: 0,
          }}
        >
          {/* SVG Lineage Connectors */}
          <svg
            className="overflow-visible pointer-events-none"
            style={{ position: "absolute", top: 0, left: 0, width: 1, height: 1 }}
          >
            {lineagePaths.map((p) => (
              <path
                key={p.key}
                d={p.d}
                fill="none"
                stroke="currentColor"
                className="text-teal-bright/50"
                strokeWidth={2}
                strokeDasharray="6 4"
              />
            ))}
          </svg>

          {/* Artboard / 3D Scene Cards */}
          {artboards.map((art) => {
            const isSelected = selectedArtboardId === art.id;
            const isLocked = activeSession?.locked_artboard_id === art.id;
            const isMergePicked = mergeIds.includes(art.id);
            const mergeSlot = mergeIds.indexOf(art.id);
            const isOrbiting = orbitActiveId === art.id;
            const isPinMode = pinModeId === art.id;
            const vp = viewportByArtboard[art.id] || "desktop";
            const artPins = (activeSession?.pins || []).filter((p) => p.artboard_id === art.id);

            return (
              <div
                key={art.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedArtboardId(art.id);
                }}
                style={{
                  position: "absolute",
                  left: art.pos_x,
                  top: art.pos_y,
                  width: CARD_W,
                }}
                className={`rounded-2xl border bg-card shadow-2xl transition-shadow ${
                  isLocked
                    ? "border-ok ring-2 ring-ok/25"
                    : isMergePicked
                      ? "border-teal-bright ring-2 ring-teal-bright/30"
                      : isSelected
                        ? "border-teal-bright/80 ring-2 ring-teal-bright/20"
                        : "border-hairline hover:border-hairline-strong"
                }`}
              >
                {/* Card Header (Drag Handle) */}
                <div
                  onMouseDown={(e) => {
                    if ((e.target as HTMLElement).closest("button")) return;
                    e.stopPropagation();
                    cardDragRef.current = {
                      id: art.id,
                      sx: e.clientX,
                      sy: e.clientY,
                      ox: art.pos_x,
                      oy: art.pos_y,
                    };
                  }}
                  className="px-3 py-2 border-b border-hairline flex items-center justify-between gap-2 cursor-move"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-ink truncate">{art.title}</span>
                      {isMergePicked && (
                        <span className="px-1.5 py-0.2 rounded bg-teal-brand text-white font-mono text-[9.5px]">
                          {mergeSlot === 0 ? "A" : "B"}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] font-mono text-ink-muted truncate">
                      {art.branch_name || art.lens} · {art.model_label}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {is3dCanvas ? (
                      <>
                        <button
                          onClick={() => setOrbitActiveId(isOrbiting ? null : art.id)}
                          className={`p-1 rounded-md border text-[10px] ${
                            isOrbiting
                              ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-bright"
                              : "border-transparent text-ink-muted hover:text-ink hover:bg-surface-2"
                          }`}
                          title="Toggle interactive 3D orbit controls"
                        >
                          <Orbit className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() =>
                            setMergeIds((prev) =>
                              prev.includes(art.id)
                                ? prev.filter((x) => x !== art.id)
                                : [...prev.slice(-1), art.id],
                            )
                          }
                          className={`p-1 rounded-md border ${
                            isMergePicked
                              ? "bg-[var(--teal-soft)] border-[var(--teal-border)] text-teal-bright"
                              : "border-transparent text-ink-muted hover:text-ink hover:bg-surface-2"
                          }`}
                          title="Select branch for modular 3D layer merge (A+B)"
                        >
                          <GitMerge className="w-3.5 h-3.5" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() =>
                            setViewportByArtboard((p) => ({
                              ...p,
                              [art.id]: vp === "desktop" ? "mobile" : "desktop",
                            }))
                          }
                          className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-surface-2"
                          title="Toggle desktop/mobile preview"
                        >
                          {vp === "desktop" ? (
                            <Monitor className="w-3.5 h-3.5" />
                          ) : (
                            <Smartphone className="w-3.5 h-3.5 text-teal-bright" />
                          )}
                        </button>
                        <button
                          onClick={() => setPinModeId(isPinMode ? null : art.id)}
                          className={`p-1 rounded-md ${
                            isPinMode
                              ? "bg-[var(--teal-soft)] text-teal-bright"
                              : "text-ink-muted hover:text-ink hover:bg-surface-2"
                          }`}
                          title="Click elements to drop spatial feedback pins"
                        >
                          <MapPin className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}

                    <button
                      onClick={() => handleForkCard(art)}
                      className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-surface-2"
                      title="Branch / duplicate artboard"
                    >
                      <GitBranch className="w-3.5 h-3.5" />
                    </button>

                    <button
                      onClick={() => handleLockToApp(art)}
                      disabled={lockingId === art.id || art.status === "generating"}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-medium transition-colors ${
                        isLocked
                          ? "bg-[var(--status-ok-bg)] border border-[var(--status-ok-border)] text-ok"
                          : "bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow hover:bg-teal-brand hover:text-white"
                      }`}
                      title={
                        linkedProject
                          ? `Lock into ${linkedProject.name}/.oalo/design/`
                          : "Lock into active App repo"
                      }
                    >
                      {lockingId === art.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Lock className="w-3 h-3" />
                      )}
                      {isLocked ? "Locked" : "Lock"}
                    </button>
                  </div>
                </div>

                {/* Live Sandboxed Viewport (2D HTML or 3D WebGL2) */}
                <div
                  className="relative overflow-hidden rounded-b-2xl bg-code flex justify-center"
                  style={{ height: cardH }}
                  onMouseDown={(e) => {
                    if (isOrbiting) e.stopPropagation();
                  }}
                >
                  {art.status === "error" ? (
                    <div className="p-6 text-xs text-err flex flex-col items-center justify-center text-center gap-1.5">
                      <span className="font-semibold">Generation failed</span>
                      <span className="text-ink-muted">{art.error}</span>
                    </div>
                  ) : is3dCanvas ? (
                    <iframe
                      title={art.title}
                      sandbox="allow-scripts"
                      srcDoc={buildScene3dSrcDoc(art, isOrbiting)}
                      className={`w-full h-full border-0 ${isOrbiting ? "" : "pointer-events-none"}`}
                    />
                  ) : (
                    <div
                      className="relative h-full overflow-hidden"
                      style={{ width: vp === "mobile" ? 310 : CARD_W }}
                    >
                      <iframe
                        title={art.title}
                        sandbox="allow-scripts"
                        srcDoc={buildUiArtboardSrcDoc(art, isPinMode)}
                        style={
                          vp === "desktop"
                            ? {
                                width: 1125,
                                height: Math.round(cardH / 0.4),
                                transform: "scale(0.4)",
                                transformOrigin: "0 0",
                                border: 0,
                              }
                            : {
                                width: 390,
                                height: Math.round(cardH / (310 / 390)),
                                transform: `scale(${310 / 390})`,
                                transformOrigin: "0 0",
                                border: 0,
                              }
                        }
                      />
                      {artPins.map((pin) => (
                        <div
                          key={pin.id}
                          style={{ left: `${pin.x_pct}%`, top: `${pin.y_pct}%` }}
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-teal-brand text-white text-[10px] font-bold flex items-center justify-center shadow ring-2 ring-white pointer-events-none"
                          title={`#${pin.pin_number}: ${pin.note}`}
                        >
                          {pin.pin_number}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Bottom-Left Zoom Controls */}
        <div
          onMouseDown={(e) => e.stopPropagation()}
          className="absolute bottom-4 left-4 z-20 flex items-center gap-1 px-2 py-1 rounded-xl border border-hairline bg-card/90 backdrop-blur-xl shadow-lg text-xs"
        >
          <button
            onClick={() => setZoom((z) => Math.max(0.3, Number((z - 0.1).toFixed(2))))}
            className="p-1 hover:bg-surface-2 rounded"
            title="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-1.5 font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
          <button
            onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
            className="p-1 hover:bg-surface-2 rounded"
            title="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button onClick={fitAll} className="p-1 hover:bg-surface-2 rounded ml-0.5" title="Fit all">
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Bottom Floating Live Token Nudge Bar (Palette Swatches + Hue + Fonts + Radius + Light/Dark) */}
        {selectedArtboard && (() => {
          const mode = selectedArtboard.tokens?.intent?.mode === "light" ? "light" : "dark";
          const activePalId = selectedArtboard.tokens?.intent?.palette_id;
          const activePal = activePalId
            ? COLOR_PALETTES.find((p) => p.id === activePalId) || null
            : null;
          const dots = activePal
            ? mode === "dark"
              ? activePal.swatches_dark
              : activePal.swatches_light
            : [
                selectedArtboard.tokens?.colors?.bg || "#090a0c",
                selectedArtboard.tokens?.colors?.accent || "#14b8a6",
                selectedArtboard.tokens?.colors?.secondary || "#44d8b9",
              ];

          return (
            <div
              ref={paletteMenuRef}
              onMouseDown={(e) => e.stopPropagation()}
              className="absolute bottom-4 left-1/2 -translate-x-1/2 max-w-[92%] z-20"
            >
              {paletteMenuOpen && (
                <div className="mb-2 w-[410px] max-w-[90vw] rounded-2xl border border-hairline-strong bg-card/98 backdrop-blur-2xl shadow-[var(--shadow-popover)] p-3 space-y-2 oalo-fade-in">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-[11px] font-semibold text-ink flex items-center gap-1.5">
                      <Palette className="w-3.5 h-3.5 text-teal-bright" />
                      Curated Palettes ({mode === "dark" ? "Dark" : "Light"})
                    </span>
                    <button
                      onClick={() => setPaletteMenuOpen(false)}
                      className="text-ink-muted hover:text-ink"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 max-h-60 overflow-y-auto pr-0.5">
                    {COLOR_PALETTES.map((pal) => {
                      const picked = activePalId === pal.id;
                      const sw = mode === "dark" ? pal.swatches_dark : pal.swatches_light;
                      return (
                        <button
                          key={pal.id}
                          onClick={() => {
                            handleNudge(selectedArtboard.id, {
                              palette_id: pal.id,
                              brand_hue: pal.brand_hue,
                              accent_hue: pal.accent_hue,
                              chroma: pal.chroma,
                              warmth: pal.warmth,
                            });
                            setPaletteMenuOpen(false);
                          }}
                          className={`text-left px-2.5 py-2 rounded-xl border transition-colors ${
                            picked
                              ? "border-teal-bright bg-[var(--teal-soft)]"
                              : "border-hairline bg-code hover:bg-surface-2"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-ink truncate">
                              {pal.name}
                            </span>
                            <span className="flex items-center -space-x-1 shrink-0">
                              {sw.map((hex, i) => (
                                <span
                                  key={i}
                                  style={{ backgroundColor: hex }}
                                  className="w-3 h-3 rounded-full border border-black/25"
                                />
                              ))}
                            </span>
                          </div>
                          <div className="text-[9.5px] text-ink-muted truncate mt-0.5">
                            {pal.vibe}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2.5 px-3.5 py-2 rounded-2xl border border-hairline-strong bg-[var(--bg-composer)] backdrop-blur-2xl shadow-[var(--shadow-float)] text-xs overflow-x-auto">
                <div className="flex items-center gap-1.5 font-medium text-ink shrink-0">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-teal-bright" />
                  <span className="max-w-[110px] truncate">{selectedArtboard.title}</span>
                </div>

                <button
                  type="button"
                  onClick={() => setPaletteMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-hairline bg-surface-2/80 hover:bg-surface-3 text-[11px] text-ink shrink-0"
                >
                  <span className="flex items-center -space-x-1">
                    {dots.slice(0, 3).map((hex, i) => (
                      <span
                        key={i}
                        style={{ backgroundColor: hex }}
                        className="w-3 h-3 rounded-full border border-black/25"
                      />
                    ))}
                  </span>
                  <span className="max-w-[90px] truncate">{activePal ? activePal.name : "Palette"}</span>
                </button>

                <label className="flex items-center gap-1.5 text-ink-muted shrink-0">
                  <span>Hue</span>
                  <input
                    type="range"
                    min={0}
                    max={359}
                    value={Math.round(selectedArtboard.tokens?.intent?.brand_hue ?? 178)}
                    onChange={(e) =>
                      handleNudge(selectedArtboard.id, { brand_hue: Number(e.target.value) })
                    }
                    className="w-16 accent-teal-brand"
                  />
                </label>

                {!is3dCanvas && (
                  <>
                    <select
                      value={selectedArtboard.tokens?.intent?.font_pairing_id || "fraunces-jakarta"}
                      onChange={(e) =>
                        handleNudge(selectedArtboard.id, { font_pairing_id: e.target.value })
                      }
                      className="px-2 py-1 rounded-lg bg-code border border-hairline text-[11px] text-ink max-w-[175px]"
                    >
                      {FONT_PAIRINGS.map((fp) => (
                        <option key={fp.id} value={fp.id}>
                          {fp.name}
                        </option>
                      ))}
                    </select>

                    <div className="flex items-center gap-1 shrink-0">
                      {(["sharp", "subtle", "md", "soft"] as const).map((rad) => (
                        <button
                          key={rad}
                          onClick={() => handleNudge(selectedArtboard.id, { radius: rad })}
                          className={`px-1.5 py-0.5 rounded text-[10.5px] border ${
                            (selectedArtboard.tokens?.intent?.radius || "md") === rad
                              ? "border-teal-bright bg-[var(--teal-soft)] text-teal-eyebrow"
                              : "border-hairline text-ink-muted"
                          }`}
                        >
                          {rad}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                <button
                  onClick={() =>
                    handleNudge(selectedArtboard.id, {
                      mode: mode === "dark" ? "light" : "dark",
                    })
                  }
                  className="px-2 py-1 rounded-lg border border-hairline bg-code hover:bg-surface-2 text-[11px] text-ink shrink-0"
                >
                  {mode === "dark" ? "Dark" : "Light"}
                </button>

                <button
                  onClick={() => handleNudge(selectedArtboard.id, { reset_nudges: true })}
                  className="p-1 rounded-lg border border-hairline bg-code hover:bg-surface-2 text-ink-muted hover:text-ink shrink-0"
                  title="Reset tokens"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              </div>
            </div>
          );
        })()}

        {/* Spatial Pin Modal */}
        {pendingPin && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            className="absolute inset-0 bg-black/45 flex items-center justify-center z-30 p-4"
          >
            <div className="w-80 rounded-2xl border border-hairline-strong bg-card p-4 shadow-2xl space-y-3">
              <div className="flex items-center justify-between text-xs font-medium text-ink">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-teal-bright" />
                  Pin Element Feedback
                </span>
                <button onClick={() => setPendingPin(null)} className="text-ink-muted hover:text-ink">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[10.5px] font-mono text-ink-muted truncate bg-code px-2.5 py-1.5 rounded-lg border border-hairline">
                {pendingPin.selector || "Selected element"}
              </div>
              <textarea
                rows={3}
                value={pinNote}
                onChange={(e) => setPinNote(e.target.value)}
                placeholder="e.g. Make this CTA pill bolder and raise headline contrast…"
                className="w-full rounded-xl bg-code border border-hairline px-2.5 py-2 text-xs text-ink focus:outline-none focus:border-teal-bright resize-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setPendingPin(null)}
                  className="px-3 py-1.5 rounded-lg text-xs text-ink-muted hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSavePin}
                  disabled={!pinNote.trim()}
                  className="px-3.5 py-1.5 rounded-full bg-mint text-mint-ink text-xs font-semibold disabled:opacity-35"
                >
                  Save Pin
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
