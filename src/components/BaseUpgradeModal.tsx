import { useEffect, useState } from "react";
import {
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  ExternalLink,
  Moon,
  Network,
  Play,
  Radio,
  Rocket,
  Send,
  Smartphone,
  Square,
  Upload,
  X,
} from "lucide-react";
import {
  exportDiagnosticBundle,
  installOaloCli,
  listBaseBots,
  listDiagnostics,
  openExternalUrl,
  startBaseBridge,
  stopBaseBridge,
  submitDiagnosticReport,
  type BaseBotInfo,
  type BaseBridgeStatus,
  type ConnectedBaseInfo,
  type DiagnosticEvent,
} from "../lib/tauri";

interface BaseUpgradeModalProps {
  open: boolean;
  onClose: () => void;
  bases: ConnectedBaseInfo[];
  activeBase?: ConnectedBaseInfo | null;
  onSelectBase?: (serverUrl: string) => void;
  bridge: BaseBridgeStatus | null;
  oaloCliInstalled?: boolean;
  onBridgeChanged: () => void;
  onOpenImportModal?: () => void;
}

export function BaseUpgradeModal({
  open,
  onClose,
  bases,
  activeBase,
  onSelectBase,
  bridge,
  oaloCliInstalled = false,
  onBridgeChanged,
  onOpenImportModal,
}: BaseUpgradeModalProps) {
  const [busy, setBusy] = useState(false);
  const [installingCli, setInstallingCli] = useState(false);
  const [cliMsg, setCliMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bots, setBots] = useState<BaseBotInfo[]>([]);
  const [loadingBots, setLoadingBots] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagEvents, setDiagEvents] = useState<DiagnosticEvent[]>([]);
  const [diagNote, setDiagNote] = useState("");
  const [diagIncludeLogs, setDiagIncludeLogs] = useState(true);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);
  const [diagStatus, setDiagStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    listDiagnostics()
      .then((evs) => setDiagEvents(evs))
      .catch(() => setDiagEvents([]));
  }, [open]);

  const handleCopyDiagBundle = async () => {
    setDiagBusy(true);
    setDiagStatus(null);
    setError(null);
    try {
      const bundle = await exportDiagnosticBundle({
        connectedBase: activeBase?.server_url || null,
        userNote: diagNote.trim() || null,
        includeLogs: diagIncludeLogs,
      });
      await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
      setDiagCopied(true);
      setDiagStatus("Copied sanitized diagnostic bundle to clipboard (tokens & home path redacted).");
      setTimeout(() => setDiagCopied(false), 2200);
    } catch (e) {
      setError(String(e));
    } finally {
      setDiagBusy(false);
    }
  };

  const handleSendDiagReport = async () => {
    const targetUrl = activeBase?.server_url || bases[0]?.server_url;
    if (!targetUrl) return;
    setDiagBusy(true);
    setDiagStatus(null);
    setError(null);
    try {
      const res = await submitDiagnosticReport({
        serverUrl: targetUrl,
        userNote: diagNote.trim() || null,
        includeLogs: diagIncludeLogs,
      });
      setDiagNote("");
      setDiagStatus(`Sent to Oalo Support · Report ID: ${res.report_id}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setDiagBusy(false);
    }
  };

  const primaryBase = activeBase || bases[0] || null;

  useEffect(() => {
    if (!open || !primaryBase?.reachable || !primaryBase.has_cli_token) {
      setBots([]);
      return;
    }
    let cancelled = false;
    setLoadingBots(true);
    listBaseBots(primaryBase.server_url)
      .then((list) => {
        if (!cancelled) setBots(list);
      })
      .catch(() => {
        if (!cancelled) setBots([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingBots(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, primaryBase?.server_url, primaryBase?.reachable, primaryBase?.has_cli_token]);

  if (!open) return null;

  const hasBase = Boolean(primaryBase);

  const handleToggleBridge = async () => {
    setBusy(true);
    setError(null);
    try {
      if (bridge?.running) {
        await stopBaseBridge();
      } else {
        await startBaseBridge(primaryBase?.server_url);
      }
      onBridgeChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-md flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-hairline-strong bg-card/95 backdrop-blur-2xl shadow-[var(--shadow-popover)] overflow-hidden oalo-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-hairline flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[var(--teal-soft)] border border-[var(--teal-border)] flex items-center justify-center">
              <Cloud className="w-4 h-4 text-teal-bright" />
            </div>
            <div>
              <div className="font-serif text-[16px] font-medium text-ink">Oalo Base</div>
              <div className="text-[11px] text-ink-muted">
                Your private cloud office for local models, agents &amp; live apps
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

        <div className="p-5 space-y-4">
          {hasBase && primaryBase ? (
            <div className="rounded-xl border border-[var(--teal-border)] bg-[var(--teal-soft)] p-4 space-y-3.5">
              {bases.length > 1 && onSelectBase && (
                <div className="flex items-center gap-1.5 flex-wrap pb-2.5 border-b border-[var(--teal-border)]">
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-ink-muted mr-1">
                    Switch Base
                  </span>
                  {bases.map((b) => {
                    const active = b.server_url === primaryBase.server_url;
                    return (
                      <button
                        key={b.server_url}
                        type="button"
                        onClick={() => onSelectBase(b.server_url)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono border transition-colors ${
                          active
                            ? "bg-card border-teal-bright text-ink font-medium"
                            : "bg-code/70 border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            b.reachable ? "bg-ok" : "bg-ink-faint"
                          }`}
                        />
                        {b.workspace}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-teal-eyebrow">
                      Connected Base
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9.5px] font-mono border ${
                        primaryBase.reachable
                          ? "bg-[var(--status-ok-bg,rgba(34,197,94,0.12))] border-ok/30 text-ok"
                          : "bg-code border-hairline text-ink-muted"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          primaryBase.reachable ? "bg-ok" : "bg-ink-faint"
                        }`}
                      />
                      {primaryBase.reachable ? "online" : "offline"}
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-ink mt-0.5">{primaryBase.workspace}</div>
                  <div className="text-[11px] font-mono text-ink-secondary">
                    {primaryBase.server_url}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onOpenImportModal && (
                    <button
                      onClick={onOpenImportModal}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-card hover:bg-surface-2 border border-hairline text-xs text-ink font-medium"
                      title="Upload CSV, JSON, PDF, or docs into Base Sync tables or Knowledge Graphs"
                    >
                      <Upload className="w-3 h-3 text-teal-bright" />
                      Import Data
                    </button>
                  )}
                  <button
                    onClick={() => openExternalUrl(primaryBase.server_url)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-card hover:bg-surface-2 border border-hairline text-xs text-ink font-medium"
                  >
                    Open Base
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div className="pt-3 border-t border-[var(--teal-border)] flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-ink flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-teal-bright" />
                    Local Model Bridge (`oalo serve`)
                  </div>
                  <div className="text-[11px] text-ink-secondary mt-0.5">
                    Tunnel your local GGUF models &amp; MCP tools privately into your Base.
                  </div>
                </div>
                <button
                  onClick={handleToggleBridge}
                  disabled={busy}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold shrink-0 transition-all ${
                    bridge?.running
                      ? "bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-err"
                      : "bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink shadow-[0_4px_14px_rgba(68,216,185,0.28)]"
                  }`}
                >
                  {bridge?.running ? (
                    <>
                      <Square className="w-2.5 h-2.5 fill-current" />
                      Stop Bridge
                    </>
                  ) : (
                    <>
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Start Bridge
                    </>
                  )}
                </button>
              </div>

              <div className="pt-3 border-t border-[var(--teal-border)] space-y-2">
                <div className="flex items-start gap-2.5">
                  <Network className="w-3.5 h-3.5 text-teal-bright mt-0.5 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink">
                        Base Bots &amp; Permissioned Knowledge Graphs
                      </span>
                      {loadingBots ? (
                        <span className="text-[10px] font-mono text-ink-muted">discovering…</span>
                      ) : bots.length > 0 ? (
                        <span className="text-[10px] font-mono text-teal-eyebrow">
                          {bots.length} bot{bots.length === 1 ? "" : "s"}
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] text-ink-secondary mt-0.5 leading-snug">
                      Select any Base bot in Desktop Chat&apos;s model picker and paste a scoped Bot API token to stream directly against its knowledge graph.
                    </div>
                  </div>
                </div>
                {bots.length > 0 && (
                  <div className="max-h-32 overflow-y-auto space-y-1 pl-6">
                    {bots.map((b) => (
                      <div
                        key={b.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-card/85 border border-hairline text-[11px]"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <span className="font-medium text-ink truncate">{b.name}</span>
                          {b.search_sources && b.search_sources.length > 0 && (
                            <span className="text-[10px] font-mono text-ink-muted truncate">
                              {b.search_sources.slice(0, 2).join(", ")}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-mono text-teal-eyebrow shrink-0">
                          {b.status || "active"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--teal-border)] bg-[var(--teal-soft)] p-3.5 flex items-start gap-3">
                <div className="w-7 h-7 rounded-lg bg-card/80 border border-[var(--teal-border)] flex items-center justify-center shrink-0 mt-0.5">
                  <Network className="w-3.5 h-3.5 text-teal-bright" />
                </div>
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-ink">
                    Permissioned Knowledge Graphs (Beyond Flat RAG)
                  </div>
                  <div className="text-[11px] text-ink-secondary leading-snug">
                    Deterministic tiered access, pinned priority canons, multi-hop graph traversal &amp; reranking in your Base&apos;s Postgres — ideal for world-building, legal databases, catalogs &amp; member apps, queried securely from Desktop via scoped Bot API tokens.
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {[
                  {
                    Icon: Smartphone,
                    title: "Reach from Phone",
                    desc: "Chat with your local GPU and approve Harmony plans remotely.",
                  },
                  {
                    Icon: Rocket,
                    title: "1-Click Deploy Live",
                    desc: "Ship any local app to a live URL with Postgres, Auth & Sync.",
                  },
                  {
                    Icon: Moon,
                    title: "Runs While You Sleep",
                    desc: "Keep bots, workflows, and Harmony builds online 24/7.",
                  },
                  {
                    Icon: Radio,
                    title: "Private Single-Tenant",
                    desc: "Your own Postgres & Git — same sovereignty as local AI.",
                  },
                ].map(({ Icon, title, desc }) => (
                  <div
                    key={title}
                    className="rounded-xl border border-hairline bg-code p-3.5 space-y-1.5"
                  >
                    <Icon className="w-4 h-4 text-teal-eyebrow" />
                    <div className="text-xs font-medium text-ink">{title}</div>
                    <div className="text-[11px] text-ink-muted leading-snug">{desc}</div>
                  </div>
                ))}
              </div>

              <button
                onClick={() => openExternalUrl("https://oalo.ai/get-started")}
                className="w-full py-2.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold shadow-[0_4px_18px_rgba(68,216,185,0.28)] flex items-center justify-center gap-1.5 transition-all"
              >
                Create Your Oalo Base at oalo.ai
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-hairline text-[11px] font-mono text-ink-muted">
                <span>
                  oalo CLI:{" "}
                  <span className={oaloCliInstalled ? "text-ok" : "text-ink-secondary"}>
                    {oaloCliInstalled ? "installed" : "not installed"}
                  </span>
                </span>
                <button
                  onClick={async () => {
                    setInstallingCli(true);
                    setCliMsg(null);
                    setError(null);
                    try {
                      await installOaloCli();
                      setCliMsg("Installed @oalo-ai/cli — run `oalo login` to link your Base.");
                      onBridgeChanged();
                    } catch (e) {
                      setError(String(e));
                    } finally {
                      setInstallingCli(false);
                    }
                  }}
                  disabled={installingCli}
                  className="px-2.5 py-1 rounded-lg bg-surface-2 hover:bg-surface-3 border border-hairline text-ink text-[11px] font-sans font-medium disabled:opacity-50"
                >
                  {installingCli
                    ? "Installing…"
                    : oaloCliInstalled
                      ? "Update oalo CLI"
                      : "Install oalo CLI"}
                </button>
              </div>
              {cliMsg && (
                <div className="text-[11px] font-mono text-teal-eyebrow text-center">{cliMsg}</div>
              )}
              <div className="text-center text-[11px] text-ink-muted font-mono">
                Already have a Base? Run `oalo login` in your terminal to link it.
              </div>
            </div>
          )}

          {/* Opt-in Diagnostics & Bug Report (zero silent tracking; tokens & usernames redacted) */}
          <div className="rounded-xl border border-hairline bg-code/60 overflow-hidden">
            <button
              type="button"
              onClick={() => setDiagOpen((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-ink-secondary hover:text-ink transition-colors"
            >
              <span className="inline-flex items-center gap-2 font-medium">
                <Bug className="w-3.5 h-3.5 text-teal-eyebrow" />
                <span>Diagnostics &amp; Bug Report</span>
                {diagEvents.length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] font-mono text-[10px] text-warn">
                    {diagEvents.length} recent
                  </span>
                )}
              </span>
              {diagOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-ink-muted" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-ink-muted" />
              )}
            </button>

            {diagOpen && (
              <div className="px-3.5 pb-3.5 pt-2 border-t border-hairline space-y-2.5">
                <p className="text-[11px] text-ink-muted leading-snug">
                  Oalo Desktop never sends silent telemetry. If Sync API, Base connection, or local
                  runtime misbehaves, copy or send a sanitized report (tokens &amp; home paths are
                  automatically redacted).
                </p>

                <textarea
                  rows={2}
                  value={diagNote}
                  onChange={(e) => setDiagNote(e.target.value)}
                  placeholder="Optional: what were you trying to do? (e.g. Sync API returned 500 on /api/sync/v1/orders)"
                  className="w-full rounded-lg bg-card border border-hairline px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-teal-bright resize-none"
                />

                <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={diagIncludeLogs}
                    onChange={(e) => setDiagIncludeLogs(e.target.checked)}
                    className="accent-teal-brand"
                  />
                  <span>Include last 40 sanitized bridge &amp; runtime log lines</span>
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={diagBusy}
                    onClick={handleCopyDiagBundle}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-hairline text-xs text-ink font-medium disabled:opacity-50"
                  >
                    {diagCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-ok" />
                        <span>Copied Bundle</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Bug Bundle</span>
                      </>
                    )}
                  </button>

                  {Boolean(activeBase?.server_url || bases[0]?.server_url) && (
                    <button
                      type="button"
                      disabled={diagBusy}
                      onClick={handleSendDiagReport}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-mint hover:bg-[var(--mint-btn-hover)] text-mint-ink text-xs font-semibold disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{diagBusy ? "Sending…" : "Send to Oalo Support"}</span>
                    </button>
                  )}
                </div>

                {diagStatus && (
                  <div
                    data-testid="diag-status"
                    className="text-[11px] font-mono text-teal-eyebrow bg-[var(--teal-soft)] border border-[var(--teal-border)] rounded-lg px-2.5 py-1.5"
                  >
                    {diagStatus}
                  </div>
                )}
              </div>
            )}
          </div>

          {error && (
            <div className="px-3 py-2 rounded-xl bg-[var(--status-err-bg)] border border-[var(--status-err-border)] text-xs text-err">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
