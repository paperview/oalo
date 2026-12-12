import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Globe,
  Layers,
  Play,
  RefreshCw,
  Rocket,
  RotateCcw,
  Shield,
  Square,
  Terminal as TerminalIcon,
  Zap,
} from "lucide-react";
import {
  cancelTermCommand,
  cancelThreadTurn,
  commitAndPushWorktree,
  createListenerScope,
  deployRepoToBase,
  getWorktreeDiff,
  mergeWorktreeToMain,
  onTermDone,
  onTermOutput,
  onThreadChunk,
  onThreadDone,
  openExternalUrl,
  rewindWorktreeCheckpoint,
  runTermCommand,
  runThreadTurn,
  saveThread,
  type BaseModelCatalog,
  type ConnectedBaseInfo,
  type LocalCliTool,
  type ProjectRecord,
  type ThreadMessage,
  type WorktreeDiff,
  type WorktreeThread,
} from "../lib/tauri";

interface ThreadPaneProps {
  project: ProjectRecord;
  thread: WorktreeThread;
  clis: LocalCliTool[];
  activeBase?: ConnectedBaseInfo | null;
  baseModels?: BaseModelCatalog | null;
  onThreadUpdated: (updated: WorktreeThread) => void;
  onEscalateToHarmony: (seedPrompt: string) => void;
  onOpenBaseModal: () => void;
  hasBase: boolean;
}

type InspectorTab = "diff" | "terminal" | "preview";

function makeId(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function ThreadPane({
  project,
  thread,
  clis,
  activeBase,
  baseModels,
  onThreadUpdated,
  onEscalateToHarmony,
  onOpenBaseModal,
  hasBase,
}: ThreadPaneProps) {
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("diff");
  const [diff, setDiff] = useState<WorktreeDiff | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [commitBusy, setCommitBusy] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [termCmd, setTermCmd] = useState("git status");
  const [termRunning, setTermRunning] = useState(false);
  const [termOutput, setTermOutput] = useState<string>("");

  const [previewUrl, setPreviewUrl] = useState("http://localhost:5173");
  const [previewKey, setPreviewKey] = useState(0);

  const threadRef = useRef(thread);
  const activeAssistIdRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    threadRef.current = thread;
  }, [thread]);

  const refreshDiff = async () => {
    try {
      const d = await getWorktreeDiff(thread.cwd);
      setDiff(d);
    } catch {}
  };

  useEffect(() => {
    refreshDiff();
    setStatusBanner(null);
    setErrorBanner(null);
  }, [thread.id, thread.cwd]);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [thread.messages.length, running]);

  useEffect(() => {
    const scope = createListenerScope();

    scope.add(
      onThreadChunk((ev) => {
        if (ev.thread_id !== threadRef.current.id) return;
        const aid = activeAssistIdRef.current;
        if (!aid) return;
        const cur = threadRef.current;
        const next: WorktreeThread = {
          ...cur,
          messages: cur.messages.map((m) =>
            m.id === aid ? { ...m, content: m.content + ev.text } : m,
          ),
        };
        onThreadUpdated(next);
      }),
    );

    scope.add(
      onThreadDone((ev) => {
        if (ev.thread_id !== threadRef.current.id) return;
        const aid = activeAssistIdRef.current;
        activeAssistIdRef.current = null;
        setRunning(false);

        const cur = threadRef.current;
        const next: WorktreeThread = {
          ...cur,
          messages: cur.messages.map((m) =>
            m.id === aid
              ? {
                  ...m,
                  checkpoint_ref: ev.checkpoint_after || ev.checkpoint_before,
                  checkpoint_label:
                    ev.exit_code === 0 ? "Turn checkpoint" : `Exit ${ev.exit_code} checkpoint`,
                }
              : m,
          ),
        };
        onThreadUpdated(next);
        saveThread(next).catch(() => {});
        refreshDiff();
      }),
    );

    scope.add(
      onTermOutput((ev) => {
        if (ev.term_id !== threadRef.current.id) return;
        setTermOutput((prev) => prev + ev.text);
      }),
    );

    scope.add(
      onTermDone((ev) => {
        if (ev.term_id !== threadRef.current.id) return;
        setTermRunning(false);
        setTermOutput((prev) => prev + `\n[exited ${ev.exit_code}]\n`);
        refreshDiff();
      }),
    );

    return () => scope.dispose();
  }, [onThreadUpdated]);

  const updateMeta = async (patch: Partial<WorktreeThread>) => {
    const next = { ...thread, ...patch };
    onThreadUpdated(next);
    await saveThread(next).catch(() => {});
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || running) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setInput("");

    const userMsg: ThreadMessage = {
      id: makeId("msg"),
      role: "user",
      content: text,
      provider: thread.provider,
      model: thread.model || null,
      created_at: new Date().toISOString(),
    };
    const assistId = makeId("msg");
    const assistMsg: ThreadMessage = {
      id: assistId,
      role: "assistant",
      content: "",
      provider: thread.provider,
      model: thread.model || null,
      created_at: new Date().toISOString(),
    };

    const nextTitle =
      thread.messages.length === 0 && thread.title === "New Thread"
        ? text.slice(0, 44)
        : thread.title;

    const updated: WorktreeThread = {
      ...thread,
      title: nextTitle,
      messages: [...thread.messages, userMsg, assistMsg],
    };
    onThreadUpdated(updated);
    await saveThread(updated).catch(() => {});

    activeAssistIdRef.current = assistId;
    setRunning(true);

    try {
      const effectiveModel =
        thread.provider === "oalo-base"
          ? thread.model || baseModels?.default_model || "google/gemini-4-argon"
          : thread.model || null;
      await runThreadTurn({
        thread_id: thread.id,
        cwd: thread.cwd,
        provider: thread.provider,
        model: effectiveModel,
        base_server_url: activeBase?.server_url ?? baseModels?.server_url ?? null,
        permission_mode: thread.permission_mode,
        prompt: text,
      });
    } catch (e) {
      activeAssistIdRef.current = null;
      setRunning(false);
      setErrorBanner(String(e));
    }
  };

  const handleRewind = async (cpRef: string) => {
    setErrorBanner(null);
    try {
      await rewindWorktreeCheckpoint(thread.cwd, cpRef);
      setStatusBanner(`Rewound worktree cleanly to checkpoint ${cpRef.split("/").pop()}`);
      refreshDiff();
    } catch (e) {
      setErrorBanner(String(e));
    }
  };

  const handleCommit = async (push: boolean, openPr: boolean) => {
    const msg = commitMsg.trim() || `oalo: ${thread.title}`;
    setCommitBusy(true);
    setErrorBanner(null);
    try {
      const res = await commitAndPushWorktree(thread.cwd, msg, push, openPr);
      setCommitMsg("");
      if (res.pr_url) {
        setStatusBanner(`PR opened: ${res.pr_url}`);
      } else if (res.pushed) {
        setStatusBanner(`Committed ${res.commit_sha || ""} and pushed to origin`);
      } else {
        setStatusBanner(`Committed ${res.commit_sha || ""} on ${thread.branch}`);
      }
      refreshDiff();
    } catch (e) {
      setErrorBanner(String(e));
    } finally {
      setCommitBusy(false);
    }
  };

  const handleMergeMain = async () => {
    setCommitBusy(true);
    setErrorBanner(null);
    try {
      await mergeWorktreeToMain(project.id, thread.branch);
      setStatusBanner(`Merged ${thread.branch} into ${project.default_branch}`);
      refreshDiff();
    } catch (e) {
      setErrorBanner(String(e));
    } finally {
      setCommitBusy(false);
    }
  };

  const handleRunTerm = async () => {
    if (!termCmd.trim() || termRunning) return;
    setTermRunning(true);
    setTermOutput((prev) => `${prev}$ ${termCmd}\n`);
    try {
      await runTermCommand(thread.id, thread.cwd, termCmd);
    } catch (e) {
      setTermRunning(false);
      setTermOutput((prev) => `${prev}error: ${e}\n`);
    }
  };

  const handleDeploy = async () => {
    if (!hasBase) {
      onOpenBaseModal();
      return;
    }
    setInspectorTab("terminal");
    setTermOutput((prev) => `${prev}$ oalo deploy (in ${thread.cwd})\n`);
    try {
      await deployRepoToBase(thread.cwd);
      setStatusBanner("Deploy triggered to Oalo Base");
    } catch (e) {
      setErrorBanner(String(e));
    }
  };

  const installedIds = new Set(clis.filter((c) => c.installed).map((c) => c.id));
  const lastUserPrompt =
    [...thread.messages].reverse().find((m) => m.role === "user")?.content || thread.title;

  return (
    <div className="flex h-full min-h-0 bg-canvas">
      {/* Center Agent Thread */}
      <div className="flex-1 flex flex-col min-w-0 border-r border-hairline relative">
        {/* Worktree Control Bar */}
        <div className="px-4 py-2 border-b border-hairline bg-window/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--teal-soft)] border border-[var(--teal-border)] text-teal-eyebrow text-[11px] font-mono truncate max-w-[200px]">
              <GitBranch className="w-3 h-3 shrink-0" />
              {thread.branch}
            </span>

            <select
              value={thread.provider}
              onChange={(e) => {
                const nextProv = e.target.value;
                updateMeta({
                  provider: nextProv,
                  model:
                    nextProv === "oalo-base"
                      ? thread.model || baseModels?.default_model || "google/gemini-4-argon"
                      : thread.model,
                });
              }}
              className="bg-card border border-hairline rounded-full px-2.5 py-1 text-[11px] font-mono text-ink focus:outline-none focus:border-teal-bright"
              title="Switch coding agent or Oalo Base hosted model mid-thread"
            >
              <option value="oalo-base">
                Oalo Base Agent {baseModels?.models.length ? "✓" : hasBase ? "(Base)" : "(link Base)"}
              </option>
              <option value="claude">
                Claude Code {installedIds.has("claude") ? "✓" : "(install)"}
              </option>
              <option value="codex">
                OpenAI Codex {installedIds.has("codex") ? "✓" : "(install)"}
              </option>
              <option value="opencode">
                OpenCode {installedIds.has("opencode") ? "✓" : "(install)"}
              </option>
            </select>

            {thread.provider === "oalo-base" && baseModels && baseModels.models.length > 0 && (
              <select
                value={thread.model || baseModels.default_model || baseModels.models[0].id}
                onChange={(e) => updateMeta({ model: e.target.value })}
                className="bg-[var(--teal-soft)] border border-[var(--teal-border)] rounded-full px-2.5 py-1 text-[11px] font-mono text-teal-eyebrow focus:outline-none focus:border-teal-bright max-w-[195px] truncate"
                title="Hosted Base model (billed to your Oalo Base wallet)"
              >
                {baseModels.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.short_label}
                    {m.is_default ? " ★" : ""}
                  </option>
                ))}
              </select>
            )}

            <button
              onClick={() =>
                updateMeta({
                  permission_mode: thread.permission_mode === "auto" ? "supervised" : "auto",
                })
              }
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] font-medium transition-colors ${
                thread.permission_mode === "auto"
                  ? "bg-[var(--status-warn-bg)] border-[var(--status-warn-border)] text-warn"
                  : "bg-card border-hairline text-ink-secondary hover:text-ink"
              }`}
              title="Toggle Supervised vs Auto-Accept edits"
            >
              {thread.permission_mode === "auto" ? (
                <Zap className="w-3 h-3" />
              ) : (
                <Shield className="w-3 h-3" />
              )}
              {thread.permission_mode === "auto" ? "Auto-Accept" : "Supervised"}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => onEscalateToHarmony(lastUserPrompt)}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-card hover:bg-surface-2 border border-hairline text-ink text-[11px] font-medium transition-colors"
              title="Promote this task into a parallel multi-agent Harmony DAG"
            >
              <Layers className="w-3 h-3 text-teal-bright" />
              Escalate to Harmony
            </button>
            <button
              onClick={handleDeploy}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold transition-all"
              title="Deploy this project live to Oalo Base"
            >
              <Rocket className="w-3 h-3" />
              Deploy Live
            </button>
          </div>
        </div>

        {statusBanner && (
          <div className="px-4 py-1.5 bg-[var(--status-ok-bg)] border-b border-[var(--status-ok-border)] text-xs text-ok flex items-center justify-between">
            <span className="truncate">{statusBanner}</span>
            {statusBanner.includes("http") && (
              <button
                onClick={() => {
                  const m = statusBanner.match(/https?:\/\/\S+/);
                  if (m) openExternalUrl(m[0]);
                }}
                className="inline-flex items-center gap-1 hover:underline shrink-0 ml-2"
              >
                Open <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
        {errorBanner && (
          <div className="px-4 py-1.5 bg-[var(--status-err-bg)] border-b border-[var(--status-err-border)] text-xs text-err">
            {errorBanner}
          </div>
        )}

        {/* Thread Messages */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4 pb-28">
          {thread.messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-2 oalo-fade-in">
              <div className="font-serif text-[20px] font-medium text-ink">
                Isolated Worktree Ready
              </div>
              <p className="text-xs text-ink-secondary leading-relaxed">
                Branch <span className="font-mono text-teal-eyebrow">{thread.branch}</span> in{" "}
                <span className="font-mono text-ink-muted">{thread.cwd}</span>. Every turn saves a
                non-destructive git checkpoint so you can rewind cleanly in one click.
              </p>
            </div>
          ) : (
            thread.messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-2xl px-4 py-3 text-xs leading-relaxed ${
                  m.role === "user"
                    ? "bg-bubble border border-hairline text-ink ml-12"
                    : "bg-card border border-hairline text-ink-body mr-3"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-[10px] font-mono uppercase tracking-[0.08em] text-ink-muted">
                    {m.role === "user" ? "You" : m.provider || thread.provider}
                  </span>
                  {m.checkpoint_ref && (
                    <button
                      onClick={() => handleRewind(m.checkpoint_ref!)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-2 hover:bg-[var(--status-warn-bg)] border border-hairline hover:border-[var(--status-warn-border)] text-[10px] text-ink-secondary hover:text-warn transition-colors"
                      title="Rewind worktree files cleanly back to this checkpoint"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      Rewind
                    </button>
                  )}
                </div>
                <div className="whitespace-pre-wrap font-mono text-[11.5px] leading-[1.6] break-words">
                  {m.content || (running && m.role === "assistant" ? "Working in worktree…" : "")}
                </div>
              </div>
            ))
          )}
          <div ref={scrollRef} />
        </div>

        {/* Floating Glass Thread Composer */}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-canvas via-canvas/90 to-transparent pt-6 pb-3.5 px-4">
          <div className="flex items-end gap-2 rounded-[18px] bg-[var(--bg-composer)] backdrop-blur-2xl border border-hairline-strong shadow-[var(--shadow-float)] focus-within:border-teal-bright/60 px-3.5 py-2.5">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={`Ask ${thread.provider} to edit, debug, or test on ${thread.branch}…`}
              className="flex-1 bg-transparent text-[13px] text-ink placeholder:text-ink-faint focus:outline-none resize-none"
            />
            {running ? (
              <button
                onClick={() => cancelThreadTurn(thread.id)}
                className="w-8 h-8 rounded-full bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err flex items-center justify-center"
                title="Stop agent turn"
              >
                <Square className="w-3 h-3 fill-current" />
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!input.trim()}
                className="w-8 h-8 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] disabled:opacity-25 text-mint-ink flex items-center justify-center shadow-[0_4px_14px_rgba(68,216,185,0.28)] transition-all"
                title="Run agent turn"
              >
                <ArrowUp className="w-4 h-4 stroke-[2.3]" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Right Inspector: Diff / Terminal / Preview */}
      <div className="w-[430px] shrink-0 flex flex-col bg-window">
        <div className="px-3 py-2 border-b border-hairline flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-code p-0.5 rounded-full border border-hairline">
            {(
              [
                { id: "diff", label: `Diff (${diff?.files.length || 0})`, Icon: FileDiff },
                { id: "terminal", label: "Terminal", Icon: TerminalIcon },
                { id: "preview", label: "Preview", Icon: Globe },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => setInspectorTab(id)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                  inspectorTab === id
                    ? "bg-surface-3 text-ink"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Icon className={`w-3 h-3 ${inspectorTab === id ? "text-teal-bright" : ""}`} />
                {label}
              </button>
            ))}
          </div>
          <button
            onClick={refreshDiff}
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-2"
            title="Refresh git diff"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
        </div>

        {/* DIFF TAB */}
        {inspectorTab === "diff" && (
          <div className="flex-1 flex flex-col min-h-0">
            {diff && diff.files.length > 0 && (
              <div className="px-3.5 py-2 border-b border-hairline max-h-32 overflow-y-auto space-y-1 bg-card/60">
                {diff.files.map((f) => (
                  <div
                    key={f.path}
                    className="flex items-center justify-between gap-2 text-[11px] font-mono"
                  >
                    <span className="truncate text-ink" title={f.path}>
                      {f.path}
                    </span>
                    <span className="shrink-0 flex items-center gap-1.5 text-[10.5px] tabular-nums">
                      <span style={{ color: "var(--diff-add-ink)" }}>+{f.additions}</span>
                      <span style={{ color: "var(--diff-del-ink)" }}>-{f.deletions}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex-1 overflow-auto p-3 font-mono text-[11px] leading-[1.7] bg-code">
              {!diff || !diff.diff_text.trim() ? (
                <div className="text-ink-muted text-center py-12 text-xs font-sans">
                  No uncommitted changes in this worktree yet.
                </div>
              ) : (
                diff.diff_text.split("\n").map((line, i) => {
                  const isAdd = line.startsWith("+") && !line.startsWith("+++");
                  const isDel = line.startsWith("-") && !line.startsWith("---");
                  const isHdr = line.startsWith("@@") || line.startsWith("diff --git");
                  return (
                    <div
                      key={i}
                      className={`whitespace-pre px-1.5 rounded-[3px] ${
                        isHdr ? "text-teal-eyebrow font-medium mt-2" : ""
                      }`}
                      style={
                        isAdd
                          ? { background: "var(--diff-add-bg)", color: "var(--diff-add-ink)" }
                          : isDel
                            ? { background: "var(--diff-del-bg)", color: "var(--diff-del-ink)" }
                            : undefined
                      }
                    >
                      {line}
                    </div>
                  );
                })
              )}
            </div>

            <div className="p-3 border-t border-hairline space-y-2 bg-window">
              <input
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                placeholder={`Commit message (default: oalo: ${thread.title})`}
                className="w-full rounded-xl bg-card border border-hairline px-3 py-1.5 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright"
              />
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  onClick={() => handleCommit(false, false)}
                  disabled={commitBusy}
                  className="inline-flex items-center justify-center gap-1 py-1.5 rounded-full bg-card hover:bg-surface-2 border border-hairline text-ink text-[11px] font-medium disabled:opacity-40"
                >
                  <GitCommitHorizontal className="w-3 h-3" />
                  Commit
                </button>
                <button
                  onClick={() => handleCommit(true, true)}
                  disabled={commitBusy}
                  className="inline-flex items-center justify-center gap-1 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-ink text-[11px] font-medium disabled:opacity-40"
                >
                  Push &amp; PR
                </button>
                {thread.use_worktree && (
                  <button
                    onClick={handleMergeMain}
                    disabled={commitBusy}
                    className="inline-flex items-center justify-center gap-1 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-[11px] font-semibold disabled:opacity-40"
                    title={`Merge ${thread.branch} into ${project.default_branch}`}
                  >
                    <GitMerge className="w-3 h-3" />
                    Merge
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TERMINAL TAB */}
        {inspectorTab === "terminal" && (
          <div className="flex-1 flex flex-col min-h-0">
            <pre className="flex-1 overflow-auto p-3.5 font-mono text-[11px] text-ink-body bg-code whitespace-pre-wrap leading-relaxed">
              {termOutput ||
                `Worktree shell ready in ${thread.cwd}\nRun tests, builds, or git commands below.`}
            </pre>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleRunTerm();
              }}
              className="p-2.5 border-t border-hairline flex items-center gap-1.5"
            >
              <input
                value={termCmd}
                onChange={(e) => setTermCmd(e.target.value)}
                placeholder="npm test, cargo check, git log -5…"
                className="flex-1 rounded-xl bg-card border border-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-teal-bright"
              />
              {termRunning ? (
                <button
                  type="button"
                  onClick={() => cancelTermCommand(thread.id)}
                  className="w-7 h-7 rounded-full bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err flex items-center justify-center"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="w-7 h-7 rounded-full bg-mint text-mint-ink flex items-center justify-center"
                >
                  <Play className="w-3 h-3 fill-current" />
                </button>
              )}
            </form>
          </div>
        )}

        {/* PREVIEW TAB */}
        {inspectorTab === "preview" && (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="p-2 border-b border-hairline flex items-center gap-1.5">
              <input
                value={previewUrl}
                onChange={(e) => setPreviewUrl(e.target.value)}
                className="flex-1 rounded-lg bg-card border border-hairline px-2.5 py-1 text-xs font-mono text-ink focus:outline-none focus:border-teal-bright"
              />
              <button
                onClick={() => setPreviewKey((k) => k + 1)}
                className="p-1.5 rounded-lg bg-card hover:bg-surface-2 border border-hairline text-ink-secondary hover:text-ink"
                title="Reload preview"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
              <button
                onClick={() => openExternalUrl(previewUrl)}
                className="p-1.5 rounded-lg bg-card hover:bg-surface-2 border border-hairline text-ink-secondary hover:text-ink"
                title="Open in system browser"
              >
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
            <iframe
              key={previewKey}
              src={previewUrl}
              title="Local Preview"
              className="flex-1 w-full bg-white"
            />
          </div>
        )}
      </div>
    </div>
  );
}
