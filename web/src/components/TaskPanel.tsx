import { lazy, Suspense, useEffect, useState, useCallback, useRef, type ComponentType, type ReactNode } from "react";
import { useStore } from "../store.js";
import { api, type UsageLimits, type GitHubPRInfo, type LinearIssue, type LinearComment } from "../api.js";
import type { TaskItem, SdkSessionInfo } from "../types.js";
import { McpSection } from "./McpPanel.js";
import { LinearLogo } from "./LinearLogo.js";
import { ClaudeConfigBrowser } from "./ClaudeConfigBrowser.js";
import { SECTION_DEFINITIONS } from "./task-panel-sections.js";
import { formatResetTime, formatCodexResetTime, formatWindowDuration, formatTokenCount } from "../utils/format.js";
import { timeAgo } from "../utils/time-ago.js";
import { captureException } from "../analytics.js";
import { SectionErrorBoundary } from "./SectionErrorBoundary.js";
import { UsageLimitsReasonNote } from "./UsageLimitsReasonNote.js";
import { describeLimitsPending, describeUsageLimitsReason } from "../../server/auth-status/auth-catalog.js";

const ProjectExplorer = lazy(() => import("./ProjectExplorer.js"));
const EMPTY_TASKS: TaskItem[] = [];
const COUNTDOWN_REFRESH_MS = 30_000;

/** Shared SDK session Map — rebuilt only when the sdkSessions array reference changes. */
let _cachedSdkArr: unknown = null;
let _cachedSdkMap: Map<string, SdkSessionInfo> = new Map();

function getSdkMap(sdkSessions: SdkSessionInfo[]): Map<string, SdkSessionInfo> {
  if (sdkSessions !== _cachedSdkArr) {
    _cachedSdkArr = sdkSessions;
    _cachedSdkMap = new Map(sdkSessions.map((s) => [s.sessionId, s]));
  }
  return _cachedSdkMap;
}

/** O(1) SDK session lookup via a shared Map that is rebuilt once per store change. */
function useSdkSession(sessionId: string): SdkSessionInfo | undefined {
  return useStore(
    useCallback(
      (s) => getSdkMap(s.sdkSessions).get(sessionId),
      [sessionId],
    ),
  );
}

// ─── PanelSection — collapsible wrapper for every context section ────────────

const COLLAPSED_KEY = "cc-panel-collapsed";

function getInitialCollapsed(): Set<string> {
  try {
    const stored = localStorage.getItem(COLLAPSED_KEY);
    if (stored) return new Set(JSON.parse(stored));
  } catch { /* ignore */ }
  return new Set();
}

function persistCollapsed(set: Set<string>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set]));
  } catch { /* ignore */ }
}

/** Shared collapsible section wrapper. Uses CSS grid-template-rows for smooth animation. */
function PanelSection({
  id,
  label,
  badge,
  defaultOpen = true,
  children,
}: {
  id: string;
  label: string;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => {
    const set = getInitialCollapsed();
    return set.has(id) ? true : !defaultOpen;
  });

  // Persist collapse state as a side-effect (pure updater, I/O in effect)
  const isInitialMount = useRef(true);
  useEffect(() => {
    if (isInitialMount.current) { isInitialMount.current = false; return; }
    const set = getInitialCollapsed();
    if (collapsed) set.add(id); else set.delete(id);
    persistCollapsed(set);
  }, [collapsed, id]);

  const toggle = useCallback(() => {
    setCollapsed((prev) => !prev);
  }, []);

  return (
    <div className="border-t border-cc-separator first:border-t-0">
      <button
        onClick={toggle}
        aria-expanded={!collapsed}
        className="w-full flex items-center gap-1.5 px-4 py-2 text-left hover:bg-cc-hover/50 transition-colors cursor-pointer"
      >
        <svg
          viewBox="0 0 16 16"
          fill="currentColor"
          aria-hidden
          className={`w-2.5 h-2.5 text-cc-muted/60 shrink-0 transition-transform duration-150 ${collapsed ? "" : "rotate-90"}`}
        >
          <path d="M6 4l4 4-4 4" />
        </svg>
        <span className="text-[11px] font-semibold text-cc-muted uppercase tracking-wider flex-1 truncate">
          {label}
        </span>
        {badge && <span className="shrink-0">{badge}</span>}
      </button>
      <div
        className="accordion-panel"
        data-open={!collapsed ? "true" : "false"}
      >
        <div className="accordion-inner">
          {children}
        </div>
      </div>
    </div>
  );
}

// ─── Shared progress meter ──────────────────────────────────────────────────

// Utilization from /api/oauth/usage is a 0–100 percentage. Clamp to that range
// and treat non-finite values as 0 so a bad number never yields "NaN%" width.
function safePct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(v, 100));
}

// Human-readable label for extra_usage.disabled_reason (verbatim API tokens).
function extraDisabledLabel(reason: string): string {
  switch (reason) {
    case "out_of_credits":
      return "Out of credits";
    case "not_configured":
      return "Not configured";
    default:
      return reason.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  }
}

function barColor(pct: number): string {
  if (pct > 80) return "bg-cc-error";
  if (pct > 50) return "bg-cc-warning";
  return "bg-cc-primary";
}

function barLevel(pct: number): string {
  if (pct > 80) return "critical";
  if (pct > 50) return "elevated";
  return "normal";
}

function ProgressMeter({ label, pct, detail }: { label: string; pct: number; detail?: string }) {
  const p = safePct(pct);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-cc-muted uppercase tracking-wider">{label}</span>
        <span className="text-[11px] text-cc-muted tabular-nums">
          {Math.round(p)}%
          {detail && <span className="ml-1 text-cc-muted">({detail})</span>}
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${label} usage — ${barLevel(p)}`}
        aria-valuenow={Math.round(p)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="w-full h-1.5 rounded-full bg-cc-hover overflow-hidden"
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ${barColor(p)}`}
          style={{ width: `${p}%` }}
        />
      </div>
    </div>
  );
}

// ─── Usage Limits (Claude) ──────────────────────────────────────────────────

function UsageLimitsSection({ sessionId }: { sessionId: string }) {
  const [limits, setLimits] = useState<UsageLimits | null>(null);
  // The request itself failed (no answer from Aura's own server). Shown as the
  // catalog's "unknown" reason with a retry, never as an empty panel (S4).
  const [fetchFailed, setFetchFailed] = useState(false);

  const fetchLimits = useCallback(async () => {
    try {
      const data = await api.getSessionUsageLimits(sessionId);
      setLimits(data);
      setFetchFailed(false);
    } catch {
      setFetchFailed(true);
    }
  }, [sessionId]);

  const fetchTickRef = useRef(0);
  useEffect(() => {
    fetchLimits();
    const id = setInterval(() => {
      fetchTickRef.current += 1;
      if (fetchTickRef.current % 2 === 0) {
        fetchLimits();
      } else {
        setLimits((prev) => (prev ? { ...prev } : null));
      }
    }, COUNTDOWN_REFRESH_MS);
    return () => clearInterval(id);
  }, [fetchLimits]);

  if (!limits) {
    return fetchFailed ? <UsageLimitsReasonNote entry={describeUsageLimitsReason("unknown")} onRetry={fetchLimits} /> : null;
  }

  const has5h = limits.five_hour !== null;
  const has7d = limits.seven_day !== null;
  const extra = limits.extra_usage;
  // Enabled overage meter stays low-clutter: only when there's no 5h/7d bar.
  const showExtraMeter = !has5h && !has7d && extra?.is_enabled === true;
  // But surface the overage-DISABLED state (e.g. out_of_credits) even alongside
  // 5h/7d. That is the exact condition behind an "out of extra usage" 429, so
  // hiding it makes the panel silently contradict a truthful rejection.
  const showExtraDisabled =
    extra != null && extra.is_enabled === false && !!extra.disabled_reason;
  const hasExtra = showExtraMeter || showExtraDisabled;

  // LLM auth task 14 (S4-AC1/AC2): no windows → say why instead of vanishing.
  if (!has5h && !has7d && !hasExtra) {
    return <UsageLimitsReasonNote entry={describeUsageLimitsReason(limits.reason ?? "unknown")} onRetry={fetchLimits} />;
  }

  return (
    <div className="shrink-0 px-4 py-2.5 space-y-2">
      {limits.five_hour && (
        <ProgressMeter
          label="5h Limit"
          pct={limits.five_hour.utilization}
          detail={limits.five_hour.resets_at ? formatResetTime(limits.five_hour.resets_at) : undefined}
        />
      )}
      {limits.seven_day && (
        <ProgressMeter
          label="7d Limit"
          pct={limits.seven_day.utilization}
          detail={limits.seven_day.resets_at ? formatResetTime(limits.seven_day.resets_at) : undefined}
        />
      )}
      {showExtraMeter && extra && (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-cc-muted uppercase tracking-wider">Extra</span>
            <span className="text-[11px] text-cc-muted tabular-nums">
              ${extra.used_credits.toFixed(2)} / ${extra.monthly_limit}
            </span>
          </div>
          {extra.utilization !== null && (
            <div
              role="meter"
              aria-label={`Extra usage — ${barLevel(safePct(extra.utilization))}`}
              aria-valuenow={Math.round(safePct(extra.utilization))}
              aria-valuemin={0}
              aria-valuemax={100}
              className="w-full h-1.5 rounded-full bg-cc-hover overflow-hidden"
            >
              <div
                className={`h-full rounded-full transition-all duration-500 ${barColor(safePct(extra.utilization))}`}
                style={{ width: `${safePct(extra.utilization)}%` }}
              />
            </div>
          )}
        </div>
      )}
      {showExtraDisabled && extra?.disabled_reason && (
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-cc-muted uppercase tracking-wider">Extra</span>
          <span className="text-[11px] text-cc-warning tabular-nums">
            Disabled · {extraDisabledLabel(extra.disabled_reason)}
          </span>
        </div>
      )}
    </div>
  );
}

// ─── Codex Rate Limits ──────────────────────────────────────────────────────

function CodexRateLimitsSection({ sessionId }: { sessionId: string }) {
  const rateLimits = useStore((s) => s.sessions.get(sessionId)?.codex_rate_limits);

  const [, setTick] = useState(0);
  useEffect(() => {
    if (!rateLimits) return;
    const id = setInterval(() => setTick((t) => t + 1), COUNTDOWN_REFRESH_MS);
    return () => clearInterval(id);
  }, [rateLimits]);

  // Codex parity for S4: no windows reported yet → say so, not blank.
  if (!rateLimits || (!rateLimits.primary && !rateLimits.secondary)) {
    return <UsageLimitsReasonNote entry={describeLimitsPending("codex")} />;
  }
  const { primary, secondary } = rateLimits;

  return (
    <div className="shrink-0 px-4 py-2.5 space-y-2">
      {primary && (
        <ProgressMeter
          label={`${formatWindowDuration(primary.windowDurationMins)} Limit`}
          pct={primary.usedPercent}
          detail={primary.resetsAt > 0 ? formatCodexResetTime(primary.resetsAt) : undefined}
        />
      )}
      {secondary && (
        <ProgressMeter
          label={`${formatWindowDuration(secondary.windowDurationMins)} Limit`}
          pct={secondary.usedPercent}
          detail={secondary.resetsAt > 0 ? formatCodexResetTime(secondary.resetsAt) : undefined}
        />
      )}
    </div>
  );
}

// ─── Codex Token Details ────────────────────────────────────────────────────

function CodexTokenDetailsSection({ sessionId }: { sessionId: string }) {
  const details = useStore((s) => s.sessions.get(sessionId)?.codex_token_details);
  const contextPct = useStore((s) => s.sessions.get(sessionId)?.context_used_percent ?? 0);

  if (!details) return null;

  return (
    <div className="shrink-0 px-4 py-2.5 space-y-2">
      <span className="text-[11px] text-cc-muted uppercase tracking-wider">Tokens</span>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-cc-muted">Input</span>
          <span className="text-[11px] text-cc-fg tabular-nums font-medium">{formatTokenCount(details.inputTokens)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-cc-muted">Output</span>
          <span className="text-[11px] text-cc-fg tabular-nums font-medium">{formatTokenCount(details.outputTokens)}</span>
        </div>
        {details.cachedInputTokens > 0 && (
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-cc-muted">Cached</span>
            <span className="text-[11px] text-cc-fg tabular-nums font-medium">{formatTokenCount(details.cachedInputTokens)}</span>
          </div>
        )}
        {details.reasoningOutputTokens > 0 && (
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-cc-muted">Reasoning</span>
            <span className="text-[11px] text-cc-fg tabular-nums font-medium">{formatTokenCount(details.reasoningOutputTokens)}</span>
          </div>
        )}
      </div>
      {details.modelContextWindow > 0 && (
        <ProgressMeter label="Context" pct={contextPct} />
      )}
    </div>
  );
}

// ─── Claude Context Usage ─────────────────────────────────────────────────────

/**
 * Context-window usage meter for Claude sessions. Codex surfaces context% inside
 * its token-details section ({@link CodexTokenDetailsSection}); Claude never
 * rendered it even though the value is already derived from each result frame's
 * `modelUsage.contextWindow` and stored as `context_used_percent` (see ws.ts).
 * Only shown once real usage exists (> 0) — a fresh Claude session before its
 * first turn has no context data, so a "0%" meter there would be noise, not
 * signal (Codex can show 0% because its context window is known from the first
 * frame; Claude's is only known after a result).
 */
function ClaudeContextSection({ sessionId }: { sessionId: string }) {
  const contextPct = useStore((s) => s.sessions.get(sessionId)?.context_used_percent ?? 0);
  if (contextPct <= 0) return null;
  return (
    <div className="shrink-0 px-4 py-2.5 space-y-2">
      <ProgressMeter label="Context" pct={contextPct} />
    </div>
  );
}

// ─── GitHub PR Status ───────────────────────────────────────────────────────

function prStatePill(state: GitHubPRInfo["state"], isDraft: boolean) {
  if (isDraft) return { label: "Draft", cls: "text-cc-muted bg-cc-hover" };
  switch (state) {
    case "OPEN": return { label: "Open", cls: "text-cc-success bg-cc-success/10" };
    case "MERGED": return { label: "Merged", cls: "text-cc-merged bg-cc-merged/10" };
    case "CLOSED": return { label: "Closed", cls: "text-cc-error bg-cc-error/10" };
  }
}

export function GitHubPRDisplay({ pr }: { pr: GitHubPRInfo }) {
  const pill = prStatePill(pr.state, pr.isDraft);
  const { checksSummary: cs, reviewThreads: rt } = pr;

  return (
    <div className="shrink-0 px-4 py-2.5 space-y-1.5">
      {/* PR number + state pill */}
      <div className="flex items-center gap-1.5">
        <a
          href={pr.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[12px] font-semibold text-cc-fg hover:text-cc-primary transition-colors"
        >
          PR #{pr.number}
        </a>
        <span className={`text-[9px] font-medium px-1.5 rounded-full leading-[16px] ${pill.cls}`}>
          {pill.label}
        </span>
      </div>

      {/* Title */}
      <p className="text-[11px] text-cc-muted truncate" title={pr.title}>
        {pr.title}
      </p>

      {/* CI Checks */}
      {cs.total > 0 && (
        <div role="group" className="flex items-center gap-2 text-[11px]" aria-label={`CI checks: ${cs.success} passed, ${cs.failure} failing, ${cs.pending} pending`}>
          {cs.failure > 0 ? (
            <>
              <span className="flex items-center gap-1 text-cc-error">
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                  <path d="M3.72 3.72a.75.75 0 011.06 0L8 6.94l3.22-3.22a.75.75 0 111.06 1.06L9.06 8l3.22 3.22a.75.75 0 11-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 01-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 010-1.06z" />
                </svg>
                {cs.failure} failing
              </span>
              {cs.success > 0 && (
                <span className="flex items-center gap-1 text-cc-success">
                  <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                    <path fillRule="evenodd" d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z" clipRule="evenodd" />
                  </svg>
                  {cs.success} passed
                </span>
              )}
            </>
          ) : cs.pending > 0 ? (
            <span className="flex items-center gap-1 text-cc-warning">
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 animate-spin">
                <path d="M8 2a6 6 0 100 12A6 6 0 008 2zM0 8a8 8 0 1116 0A8 8 0 010 8z" opacity=".2" />
                <path d="M8 0a8 8 0 018 8h-2A6 6 0 008 2V0z" />
              </svg>
              {cs.pending} pending
              {cs.success > 0 && (
                <span className="text-cc-success ml-1">{cs.success} passed</span>
              )}
            </span>
          ) : (
            <span className="flex items-center gap-1 text-cc-success">
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                <path fillRule="evenodd" d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z" clipRule="evenodd" />
              </svg>
              {cs.total}/{cs.total} checks passed
            </span>
          )}
        </div>
      )}

      {/* Review + unresolved comments */}
      <div className="flex items-center gap-2 text-[11px]">
        {pr.reviewDecision === "APPROVED" && (
          <span className="flex items-center gap-1 text-cc-success">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
              <path fillRule="evenodd" d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z" clipRule="evenodd" />
            </svg>
            Approved
          </span>
        )}
        {pr.reviewDecision === "CHANGES_REQUESTED" && (
          <span className="flex items-center gap-1 text-cc-error">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
              <path fillRule="evenodd" d="M8 1.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM0 8a8 8 0 1116 0A8 8 0 010 8zm9-3a1 1 0 11-2 0 1 1 0 012 0zM8 7a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 018 7z" clipRule="evenodd" />
            </svg>
            Changes requested
          </span>
        )}
        {(pr.reviewDecision === "REVIEW_REQUIRED" || pr.reviewDecision === null) && pr.state === "OPEN" && (
          <span className="flex items-center gap-1 text-cc-muted">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 opacity-50">
              <circle cx="8" cy="8" r="6" />
            </svg>
            Review pending
          </span>
        )}
        {rt.unresolved > 0 && (
          <span className="flex items-center gap-1 text-cc-warning">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
              <path d="M2.5 2A1.5 1.5 0 001 3.5v8A1.5 1.5 0 002.5 13h2v2.5l3.5-2.5h5.5a1.5 1.5 0 001.5-1.5v-8A1.5 1.5 0 0013.5 2h-11z" />
            </svg>
            {rt.unresolved} unresolved
          </span>
        )}
      </div>

      {/* Diff stats — using design tokens */}
      <div className="flex items-center gap-1.5 text-[10px] text-cc-muted">
        <span className="text-cc-success">+{pr.additions}</span>
        <span className="text-cc-error">-{pr.deletions}</span>
        <span>&middot; {pr.changedFiles} files</span>
      </div>
    </div>
  );
}

function GitHubPRSection({ sessionId }: { sessionId: string }) {
  const session = useStore((s) => s.sessions.get(sessionId));
  const sdk = useSdkSession(sessionId);
  const prStatus = useStore((s) => s.prStatus.get(sessionId));

  const cwd = session?.cwd || sdk?.cwd;
  const branch = session?.git_branch || sdk?.gitBranch;

  useEffect(() => {
    if (prStatus || !cwd || !branch) return;
    api.getPRStatus(cwd, branch).then((data) => {
      useStore.getState().setPRStatus(sessionId, data);
    }).catch(() => {});
  }, [sessionId, cwd, branch, prStatus]);

  if (!prStatus?.available || !prStatus.pr) return null;

  return <GitHubPRDisplay pr={prStatus.pr} />;
}

// ─── Linear Issue Section ───────────────────────────────────────────────────

const LINEAR_POLL_INTERVAL = 60_000;

function linearStatePill(stateType: string, stateName: string) {
  switch (stateType) {
    case "completed":
      return { label: stateName || "Done", cls: "text-cc-success bg-cc-success/10" };
    case "cancelled":
      return { label: stateName || "Cancelled", cls: "text-cc-muted bg-cc-hover" };
    case "started":
      return { label: stateName || "In Progress", cls: "text-cc-info bg-cc-info/10" };
    case "unstarted":
      return { label: stateName || "Todo", cls: "text-cc-muted bg-cc-hover" };
    case "backlog":
      return { label: stateName || "Backlog", cls: "text-cc-muted bg-cc-hover" };
    default:
      return { label: stateName || stateType || "Unknown", cls: "text-cc-muted bg-cc-hover" };
  }
}

function LinearIssueSection({ sessionId }: { sessionId: string }) {
  const linkedIssue = useStore((s) => s.linkedLinearIssues.get(sessionId));
  const [comments, setComments] = useState<LinearComment[]>([]);
  const [assignee, setAssignee] = useState<{ name: string; avatarUrl?: string | null } | null>(null);
  const [labels, setLabels] = useState<{ id: string; name: string; color: string }[]>([]);
  const [commentText, setCommentText] = useState("");
  const [sendingComment, setSendingComment] = useState(false);
  const [showDoneWarning, setShowDoneWarning] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<LinearIssue[]>([]);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.getLinkedLinearIssue(sessionId).then((data) => {
      if (data.issue) {
        useStore.getState().setLinkedLinearIssue(sessionId, data.issue);
      }
    }).catch(() => {});
  }, [sessionId]);

  const fetchIssueDetails = useCallback(async () => {
    if (!linkedIssue) return;
    try {
      const data = await api.getLinkedLinearIssue(sessionId, true);
      if (data.issue) {
        useStore.getState().setLinkedLinearIssue(sessionId, data.issue);
        if (data.issue.stateType === "completed") {
          setShowDoneWarning(true);
        }
      }
      if (data.comments) setComments(data.comments);
      if (data.assignee !== undefined) setAssignee(data.assignee ?? null);
      if (data.labels) setLabels(data.labels);
    } catch {
      // silent
    }
  }, [sessionId, linkedIssue]);

  useEffect(() => {
    if (!linkedIssue) return;
    fetchIssueDetails();
    const id = setInterval(fetchIssueDetails, LINEAR_POLL_INTERVAL);
    return () => clearInterval(id);
  }, [fetchIssueDetails, linkedIssue]);

  useEffect(() => {
    if (!showSearch) return;
    const q = searchQuery.trim();
    if (q.length < 2) { setSearchResults([]); return; }
    let active = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api.searchLinearIssues(q, 6).then((res) => {
        if (active) setSearchResults(res.issues);
      }).catch(() => {
        if (active) setSearchResults([]);
      }).finally(() => {
        if (active) setSearching(false);
      });
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [searchQuery, showSearch]);

  useEffect(() => {
    if (showSearch) {
      setTimeout(() => searchInputRef.current?.focus(), 50);
    }
  }, [showSearch]);

  async function handleSendComment() {
    if (!linkedIssue || !commentText.trim() || sendingComment) return;
    setSendingComment(true);
    try {
      const result = await api.addLinearComment(linkedIssue.id, commentText.trim());
      setComments((prev) => [...prev, result.comment]);
      setCommentText("");
    } catch {
      // silent
    } finally {
      setSendingComment(false);
    }
  }

  async function handleUnlink() {
    try {
      await api.unlinkLinearIssue(sessionId);
      useStore.getState().setLinkedLinearIssue(sessionId, null);
      setComments([]);
      setAssignee(null);
      setLabels([]);
      setShowDoneWarning(false);
    } catch {
      // silent
    }
  }

  async function handleLinkIssue(issue: LinearIssue) {
    try {
      await api.linkLinearIssue(sessionId, issue);
      useStore.getState().setLinkedLinearIssue(sessionId, issue);
      setShowSearch(false);
      setSearchQuery("");
      setSearchResults([]);
    } catch {
      // silent
    }
  }

  // No linked issue — show "Link" button or search
  if (!linkedIssue) {
    return (
      <div className="shrink-0 px-4 py-2.5">
        {!showSearch ? (
          <button
            onClick={() => setShowSearch(true)}
            className="flex items-center gap-1.5 text-[11px] text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
          >
            <LinearLogo className="w-3.5 h-3.5" />
            Link Linear issue
          </button>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <LinearLogo className="w-3.5 h-3.5 text-cc-muted shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search issues..."
                aria-label="Search Linear issues"
                className="flex-1 text-[11px] bg-transparent border border-cc-border rounded-md px-2 py-1.5 text-cc-fg placeholder:text-cc-muted focus:outline-none focus:border-cc-primary/50"
              />
              <button
                onClick={() => { setShowSearch(false); setSearchQuery(""); setSearchResults([]); }}
                aria-label="Close search"
                className="w-7 h-7 flex items-center justify-center rounded-md text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3.5 h-3.5">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </div>
            {searching && (
              <p className="text-[10px] text-cc-muted">Searching...</p>
            )}
            {searchResults.length > 0 && (
              <div className="space-y-0.5 max-h-48 overflow-y-auto">
                {searchResults.map((issue) => (
                  <button
                    key={issue.id}
                    onClick={() => handleLinkIssue(issue)}
                    className="w-full text-left px-2 py-1.5 rounded-md hover:bg-cc-hover transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-mono-code text-cc-primary shrink-0">{issue.identifier}</span>
                      <span className={`text-[9px] font-medium px-1 rounded-full leading-[14px] ${linearStatePill(issue.stateType, issue.stateName).cls}`}>
                        {linearStatePill(issue.stateType, issue.stateName).label}
                      </span>
                    </div>
                    <p className="text-[11px] text-cc-muted truncate mt-0.5">{issue.title}</p>
                  </button>
                ))}
              </div>
            )}
            {searchQuery.trim().length >= 2 && !searching && searchResults.length === 0 && (
              <p className="text-[10px] text-cc-muted text-center py-2">No issues found</p>
            )}
          </div>
        )}
      </div>
    );
  }

  const pill = linearStatePill(linkedIssue.stateType, linkedIssue.stateName);

  return (
    <div className="shrink-0">
      {/* Header: identifier + state pill + unlink */}
      <div className="px-4 py-2.5 space-y-1.5">
        <div className="flex items-center gap-1.5">
          <LinearLogo className="w-3.5 h-3.5 text-cc-muted shrink-0" />
          <a
            href={linkedIssue.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[12px] font-semibold text-cc-fg hover:text-cc-primary transition-colors font-mono-code"
          >
            {linkedIssue.identifier}
          </a>
          <span className={`text-[9px] font-medium px-1.5 rounded-full leading-[16px] ${pill.cls}`}>
            {pill.label}
          </span>
          <button
            onClick={handleUnlink}
            className="ml-auto flex items-center justify-center w-7 h-7 rounded-md text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
            title="Unlink issue"
            aria-label="Unlink issue"
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3 h-3">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        {/* Title */}
        <p className="text-[11px] text-cc-muted truncate" title={linkedIssue.title}>
          {linkedIssue.title}
        </p>

        {/* Metadata: priority + team + assignee */}
        <div className="flex items-center gap-2 text-[10px] text-cc-muted">
          {linkedIssue.priorityLabel && (
            <span>{linkedIssue.priorityLabel}</span>
          )}
          {linkedIssue.teamName && (
            <>
              {linkedIssue.priorityLabel && <span>&middot;</span>}
              <span>{linkedIssue.teamName}</span>
            </>
          )}
          {assignee && (
            <>
              <span>&middot;</span>
              <span>@ {assignee.name}</span>
            </>
          )}
        </div>

        {/* Labels */}
        {labels.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {labels.map((l) => (
              <span
                key={l.id}
                className="text-[9px] px-1.5 py-0.5 rounded-full"
                style={{ backgroundColor: `${l.color}20`, color: l.color }}
              >
                {l.name}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Done warning */}
      {showDoneWarning && linkedIssue.stateType === "completed" && (
        <div className="px-4 py-2 bg-cc-success/10 border-t border-cc-success/20 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] text-cc-success font-medium">Issue completed</p>
            <p className="text-[10px] text-cc-success/80">Ticket moved to done.</p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => setShowDoneWarning(false)}
              className="text-[10px] text-cc-muted hover:text-cc-fg px-1.5 py-0.5 rounded cursor-pointer"
            >
              Dismiss
            </button>
            <button
              onClick={async () => {
                try {
                  await api.archiveSession(sessionId);
                  useStore.getState().newSession();
                } catch {
                  // silent
                }
              }}
              className="text-[10px] text-cc-success font-medium px-2 py-0.5 rounded bg-cc-success/20 hover:bg-cc-success/30 cursor-pointer"
            >
              Close session
            </button>
          </div>
        </div>
      )}

      {/* Recent comments */}
      {comments.length > 0 && (
        <div role="region" aria-label="Issue comments" tabIndex={0} className="px-4 py-2 space-y-1.5 max-h-36 overflow-y-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-focus">
          <span className="text-[10px] text-cc-muted uppercase tracking-wider">Comments</span>
          {comments.slice(-3).map((comment) => (
            <div key={comment.id} className="text-[11px]">
              <div className="flex items-center gap-1">
                <span className="font-medium text-cc-fg">{comment.userName}</span>
                <span className="text-[9px] text-cc-muted">{timeAgo(new Date(comment.createdAt).getTime())}</span>
              </div>
              <p className="text-cc-muted line-clamp-2">{comment.body}</p>
            </div>
          ))}
        </div>
      )}

      {/* Add comment input */}
      <div className="px-4 py-2 flex items-center gap-1.5">
        <input
          type="text"
          value={commentText}
          onChange={(e) => setCommentText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSendComment(); } }}
          placeholder="Add a comment..."
          aria-label="Add a comment"
          className="flex-1 text-[11px] bg-transparent border border-cc-border rounded-md px-2 py-1.5 text-cc-fg placeholder:text-cc-muted focus:outline-none focus:border-cc-primary/50"
        />
        <button
          onClick={handleSendComment}
          disabled={!commentText.trim() || sendingComment}
          aria-label="Send comment"
          className="flex items-center justify-center w-7 h-7 rounded-md text-cc-primary disabled:text-cc-muted cursor-pointer disabled:cursor-not-allowed transition-colors"
          title="Send comment"
        >
          <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
            <path d="M1.724 1.053a.5.5 0 0 0-.714.545l1.403 4.85a.5.5 0 0 0 .397.354l5.19.736-5.19.737a.5.5 0 0 0-.397.353L1.01 13.48a.5.5 0 0 0 .714.545l13-6.5a.5.5 0 0 0 0-.894l-13-6.5z" />
          </svg>
        </button>
      </div>
    </div>
  );
}

// ─── Extracted Section Components ───────────────────────────────────────────

/** Wrapper that renders the correct usage/rate-limit component based on backend type */
function UsageLimitsRenderer({ sessionId }: { sessionId: string }) {
  const session = useStore((s) => s.sessions.get(sessionId));
  const sdk = useSdkSession(sessionId);
  const isCodex = (session?.backend_type || sdk?.backendType) === "codex";

  if (isCodex) {
    return (
      <>
        <CodexRateLimitsSection sessionId={sessionId} />
        <CodexTokenDetailsSection sessionId={sessionId} />
      </>
    );
  }
  return (
    <>
      <UsageLimitsSection sessionId={sessionId} />
      <ClaudeContextSection sessionId={sessionId} />
    </>
  );
}

/** Git branch info */
function GitBranchSection({ sessionId }: { sessionId: string }) {
  const session = useStore((s) => s.sessions.get(sessionId));
  const sdk = useSdkSession(sessionId);

  const branch = session?.git_branch || sdk?.gitBranch;
  const branchAhead = session?.git_ahead || 0;
  const branchBehind = session?.git_behind || 0;
  const lineAdds = session?.total_lines_added || 0;
  const lineRemoves = session?.total_lines_removed || 0;
  const branchCwd = session?.repo_root || session?.cwd || sdk?.cwd;

  if (!branch) return null;

  return (
    <div className="shrink-0 px-4 py-2.5 space-y-1.5">
      <div className="flex items-center justify-between">
        <p className="text-xs font-mono-code text-cc-fg truncate" title={branch}>
          {branch}
        </p>
        {session?.is_containerized && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-cc-info/10 text-cc-info shrink-0 ml-2">container</span>
        )}
      </div>
      {(branchAhead > 0 || branchBehind > 0 || lineAdds > 0 || lineRemoves > 0) && (
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px]">
            {branchAhead > 0 && (
              <span className="text-cc-success">
                {branchAhead}&#8593;<span className="sr-only"> commits ahead</span>
              </span>
            )}
            {branchBehind > 0 && (
              <span className="text-cc-warning">
                {branchBehind}&#8595;<span className="sr-only"> commits behind</span>
              </span>
            )}
            {lineAdds > 0 && (
              <span className="text-cc-success">
                +{lineAdds}<span className="sr-only"> lines added</span>
              </span>
            )}
            {lineRemoves > 0 && (
              <span className="text-cc-error">
                -{lineRemoves}<span className="sr-only"> lines removed</span>
              </span>
            )}
          </div>
          {branchBehind > 0 && branchCwd && (
            <button
              type="button"
              className="text-[11px] font-medium text-cc-warning hover:text-cc-warning/80 transition-colors cursor-pointer"
              onClick={() => {
                api.gitPull(branchCwd).then((r) => {
                  useStore.getState().updateSession(sessionId, {
                    git_ahead: r.git_ahead,
                    git_behind: r.git_behind,
                  });
                  if (!r.success) captureException(new Error(`git pull failed: ${r.output}`));
                }).catch((e) => captureException(e));
              }}
              title="Pull latest changes"
            >
              Pull
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Threshold past which the task snapshot is flagged as possibly stale (5 min). */
const TASKS_STALE_AFTER_MS = 5 * 60 * 1000;

/**
 * Tasks section — shows the agent's task list and completion.
 * Backend-agnostic: Claude drives it via TodoWrite frames; Codex drives it via
 * plan updates the adapter re-emits as synthetic TodoWrite frames
 * (codex-adapter.ts `handleTurnPlanUpdated`), both landing in `sessionTasks`.
 */
function TasksSection({ sessionId }: { sessionId: string }) {
  const tasks = useStore((s) => s.sessionTasks.get(sessionId) || EMPTY_TASKS);
  const updatedAt = useStore((s) => s.sessionTasksUpdatedAt.get(sessionId));
  const runState = useStore((s) => s.sessionStatus.get(sessionId));
  const session = useStore((s) => s.sessions.get(sessionId));

  // Re-render every 30s so the relative "updated N ago" hint keeps advancing
  // while the session is idle and no new task-list update arrives. The 5-min
  // staleness threshold applies to both backends: Claude TodoWrite and Codex
  // plan updates both stamp `sessionTasksUpdatedAt` with the frame time.
  const [, setNowTick] = useState(0);
  useEffect(() => {
    if (!updatedAt) return;
    const id = setInterval(() => setNowTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [updatedAt]);

  if (!session) return null;

  const isStale = updatedAt != null && Date.now() - updatedAt > TASKS_STALE_AFTER_MS;
  const isRunning = runState === "running" || runState === "compacting";
  // A single long-running in-progress step (big build, long test, deep-thinking
  // turn) has NO task-state transition to report, so wall-clock staleness alone
  // is not evidence the list is behind — the agent already told us what it is
  // doing. Reserve the amber "may be behind" framing for the one state that is
  // provably behind: running, stale, and nothing in-flight to explain the
  // silence (Council Review 2026-07-05 #6 — avoid warning-fatigue on healthy
  // long steps).
  const hasInProgress = tasks.some((t) => t.status === "in_progress");
  const listBehind = isStale && isRunning && !hasInProgress;

  // Four honest states, each with its own sentence so a stale panel is never
  // ambiguous between "agent crashed", "agent finished and abandoned the list",
  // and "agent idle waiting for me" (Council Review 2026-07-05 #5/#7). The
  // visible copy carries the "mirror, not ground truth" mental model directly —
  // it does not depend on the hover tooltip to be understood.
  let badgeTone: "behind" | "active" | "idle-stale" | "fresh";
  let badgeCopy = "";
  let badgeAnnounce = "";
  if (updatedAt != null) {
    const ago = timeAgo(updatedAt);
    if (listBehind) {
      badgeTone = "behind";
      badgeCopy = `Agent active · list may be behind · ${ago}`;
      badgeAnnounce = "Task list may be behind the agent's live progress";
    } else if (isRunning) {
      badgeTone = "active";
      badgeCopy = `Agent active · updated ${ago}`;
      badgeAnnounce = "Agent active";
    } else if (isStale) {
      badgeTone = "idle-stale";
      badgeCopy = `Idle · list last updated ${ago}`;
      badgeAnnounce = "Session idle, task list last updated a while ago";
    } else {
      badgeTone = "fresh";
      badgeCopy = `Updated ${ago}`;
      badgeAnnounce = "";
    }
  } else {
    badgeTone = "fresh";
  }

  return (
    <div className="px-3 py-2">
      {tasks.length === 0 ? (
        <p className="text-[11px] text-cc-muted text-center py-6">Tasks will appear here as the agent works</p>
      ) : (
        <>
          {updatedAt != null && (
            <>
              <p
                className={`mb-1.5 px-2.5 text-[10px] flex items-center gap-1 ${badgeTone === "behind" ? "text-cc-warning" : "text-cc-muted"}`}
                title={
                  badgeTone === "behind"
                    ? "The agent is actively working but hasn't refreshed its task list — this snapshot is behind live progress until the agent next updates it."
                    : "The task list mirrors the agent's last task-list update — it may lag behind actual progress until the agent updates it."
                }
              >
                {badgeTone === "behind" && (
                  // Static, damped dot — the state is a heads-up, not an alarm.
                  // An infinite full-saturation pulse read as alarm-grade
                  // (Council Review 2026-07-05 #8).
                  <span aria-hidden className="inline-block w-1.5 h-1.5 rounded-full bg-cc-warning/70" />
                )}
                {badgeCopy}
              </p>
              {/* Polite live region announces discrete state transitions to
                  screen readers. It carries the state phrase WITHOUT the
                  relative timestamp so the 30s "N ago" ticks do not re-announce
                  (Council Review 2026-07-05 #13). */}
              <span className="sr-only" aria-live="polite">
                {badgeAnnounce}
              </span>
            </>
          )}
          <div className="space-y-0.5">
            {tasks.map((task) => (
              <TaskRow key={task.id} task={task} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Section Component Map ──────────────────────────────────────────────────

const SECTION_COMPONENTS: Record<string, ComponentType<{ sessionId: string }>> = {
  "usage-limits": UsageLimitsRenderer,
  "git-branch": GitBranchSection,
  "github-pr": GitHubPRSection,
  "linear-issue": LinearIssueSection,
  "mcp-servers": McpSection,
  "tasks": TasksSection,
};

// ─── Section Badge Helpers ──────────────────────────────────────────────────

/** Returns a badge ReactNode for a section, if applicable */
function useSectionBadge(sectionId: string, sessionId: string): ReactNode {
  const tasks = useStore((s) => s.sessionTasks.get(sessionId) || EMPTY_TASKS);

  if (sectionId === "tasks" && tasks.length > 0) {
    const completedCount = tasks.filter((t) => t.status === "completed").length;
    return (
      <span className="text-[10px] text-cc-muted tabular-nums">
        {completedCount}/{tasks.length}
      </span>
    );
  }
  return null;
}

// ─── Panel Config View ──────────────────────────────────────────────────────

function TaskPanelConfigView({ isCodex }: { isCodex: boolean }) {
  const config = useStore((s) => s.taskPanelConfig);
  const toggleSectionEnabled = useStore((s) => s.toggleSectionEnabled);
  const moveSectionUp = useStore((s) => s.moveSectionUp);
  const moveSectionDown = useStore((s) => s.moveSectionDown);
  const resetTaskPanelConfig = useStore((s) => s.resetTaskPanelConfig);
  const setConfigMode = useStore((s) => s.setTaskPanelConfigMode);

  const backendFilter = isCodex ? "codex" : "claude";

  const applicableOrder = config.order.filter((id) => {
    const def = SECTION_DEFINITIONS.find((d) => d.id === id);
    if (!def) return false;
    if (def.backends && !def.backends.includes(backendFilter)) return false;
    return true;
  });

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        {applicableOrder.map((sectionId, index) => {
          const def = SECTION_DEFINITIONS.find((d) => d.id === sectionId)!;
          const enabled = config.enabled[sectionId] ?? true;
          const isFirst = index === 0;
          const isLast = index === applicableOrder.length - 1;

          return (
            <div
              key={sectionId}
              data-testid={`config-section-${sectionId}`}
              className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border border-cc-border transition-opacity ${
                enabled ? "bg-cc-bg" : "bg-cc-hover/50 opacity-60"
              }`}
            >
              {/* Move up/down buttons */}
              <div className="flex flex-col gap-0.5 shrink-0">
                <button
                  onClick={() => moveSectionUp(sectionId)}
                  disabled={isFirst}
                  className="w-5 h-4 flex items-center justify-center text-cc-muted hover:text-cc-fg disabled:opacity-20 disabled:cursor-not-allowed cursor-pointer transition-colors"
                  title="Move up"
                  data-testid={`move-up-${sectionId}`}
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                    <path d="M8 4l4 4H4l4-4z" />
                  </svg>
                </button>
                <button
                  onClick={() => moveSectionDown(sectionId)}
                  disabled={isLast}
                  className="w-5 h-4 flex items-center justify-center text-cc-muted hover:text-cc-fg disabled:opacity-20 disabled:cursor-not-allowed cursor-pointer transition-colors"
                  title="Move down"
                  data-testid={`move-down-${sectionId}`}
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                    <path d="M8 12l4-4H4l4 4z" />
                  </svg>
                </button>
              </div>

              {/* Section info */}
              <div className="flex-1 min-w-0">
                <span className="text-[12px] font-medium text-cc-fg block">
                  {def.label}
                </span>
                <span className="text-[10px] text-cc-muted block truncate">
                  {def.description}
                </span>
              </div>

              {/* Toggle switch */}
              <button
                onClick={() => toggleSectionEnabled(sectionId)}
                className={`shrink-0 w-8 h-[18px] rounded-full transition-colors cursor-pointer relative ${
                  enabled ? "bg-cc-primary" : "bg-cc-hover"
                }`}
                title={enabled ? "Hide section" : "Show section"}
                role="switch"
                aria-checked={enabled}
                data-testid={`toggle-${sectionId}`}
              >
                <span
                  className={`absolute top-[2px] left-0 w-[14px] h-[14px] rounded-full bg-white shadow transition-transform ${
                    enabled ? "translate-x-[16px]" : "translate-x-[2px]"
                  }`}
                />
              </button>
            </div>
          );
        })}
      </div>

      {/* Footer buttons */}
      <div className="shrink-0 px-3 py-2.5 flex items-center justify-between border-t border-cc-separator">
        <button
          onClick={() => resetTaskPanelConfig()}
          className="text-[11px] text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
          data-testid="reset-panel-config"
        >
          Reset to defaults
        </button>
        <button
          onClick={() => setConfigMode(false)}
          className="text-[11px] font-medium text-cc-primary hover:text-cc-primary-hover transition-colors cursor-pointer"
          data-testid="config-done"
        >
          Done
        </button>
      </div>
    </div>
  );
}

// ─── Section content wrapper with badge extraction ──────────────────────────

function SectionWithBadge({
  sectionId,
  sessionId,
  children,
}: {
  sectionId: string;
  sessionId: string;
  children: ReactNode;
}) {
  const label = SECTION_DEFINITIONS.find((d) => d.id === sectionId)?.label ?? sectionId;
  const badge = useSectionBadge(sectionId, sessionId);

  return (
    <PanelSection id={sectionId} label={label} badge={badge}>
      {children}
    </PanelSection>
  );
}

// ─── Task Panel ─────────────────────────────────────────────────────────────

export { CodexRateLimitsSection, CodexTokenDetailsSection, ClaudeContextSection };

export function TaskPanel({ sessionId }: { sessionId: string }) {
  const session = useStore((s) => s.sessions.get(sessionId));
  const sdk = useSdkSession(sessionId);
  const taskPanelOpen = useStore((s) => s.taskPanelOpen);
  const setTaskPanelOpen = useStore((s) => s.setTaskPanelOpen);
  const configMode = useStore((s) => s.taskPanelConfigMode);
  const config = useStore((s) => s.taskPanelConfig);

  const [files, setFiles] = useState(false);
  if (!taskPanelOpen) return null;

  const isCodex = (session?.backend_type || sdk?.backendType) === "codex";
  const backendFilter = isCodex ? "codex" : "claude";

  const applicableSections = config.order.filter((sectionId) => {
    const def = SECTION_DEFINITIONS.find((d) => d.id === sectionId);
    if (!def) return false;
    if (def.backends && !def.backends.includes(backendFilter)) return false;
    return true;
  });

  return (
    <aside
      aria-label="Session context"
      className="w-full lg:w-[320px] h-full flex flex-col overflow-hidden bg-cc-card"
    >
      {/* Header */}
      <div className="shrink-0 h-11 flex items-center justify-between px-4 bg-cc-card border-b border-cc-separator">
        <h2 className="text-sm font-semibold text-cc-fg tracking-tight">
          {configMode ? "Panel Settings" : files ? "Files" : "Context"}
        </h2>
        {!configMode && (
          <button type="button" onClick={() => setFiles(!files)}
            className="ml-auto mr-2 min-h-11 px-3 text-[13px] text-cc-fg hover:bg-cc-hover focus-visible:outline-2 focus-visible:-outline-offset-2">
            {files ? "Context" : "Files"}
          </button>
        )}
        <button
          onClick={() => {
            if (configMode) {
              useStore.getState().setTaskPanelConfigMode(false);
            } else {
              setTaskPanelOpen(false);
            }
          }}
          aria-label="Close panel"
          className="flex items-center justify-center w-8 h-8 rounded-lg text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            className="w-3.5 h-3.5"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      {configMode ? (
        <TaskPanelConfigView isCodex={isCodex} />
      ) : files ? (
        <SectionErrorBoundary label="Files">
          <Suspense fallback={<p role="status" className="p-3 text-sm">Opening files…</p>}>
            <ProjectExplorer key={sessionId} sessionId={sessionId} />
          </Suspense>
        </SectionErrorBoundary>
      ) : (
        <>
          <div data-testid="task-panel-content" className="min-h-0 flex-1 overflow-y-auto">
            <ClaudeConfigBrowser sessionId={sessionId} />
            {applicableSections
              .filter((id) => config.enabled[id] !== false)
              .map((sectionId) => {
                const Component = SECTION_COMPONENTS[sectionId];
                if (!Component) return null;
                return (
                  <SectionWithBadge key={sectionId} sectionId={sectionId} sessionId={sessionId}>
                    <SectionErrorBoundary label={SECTION_DEFINITIONS.find((d) => d.id === sectionId)?.label}>
                      <Component sessionId={sessionId} />
                    </SectionErrorBoundary>
                  </SectionWithBadge>
                );
              })}
          </div>

          {/* Settings button at bottom */}
          <div className="shrink-0 px-4 py-2 pb-safe border-t border-cc-separator">
            <button
              onClick={() => useStore.getState().setTaskPanelConfigMode(true)}
              className="flex items-center gap-1.5 text-[11px] text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
              title="Configure panel sections"
              data-testid="customize-panel-btn"
            >
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                <path fillRule="evenodd" d="M7.429 1.525a6.593 6.593 0 011.142 0c.036.003.108.036.137.146l.289 1.105c.147.56.55.967.997 1.189.174.086.341.183.501.29.417.278.97.423 1.53.27l1.102-.303c.11-.03.175.016.195.046.219.31.41.641.573.989.014.031.022.11-.059.19l-.815.806c-.411.406-.562.957-.53 1.456a4.588 4.588 0 010 .582c-.032.499.119 1.05.53 1.456l.815.806c.08.08.073.159.059.19a6.494 6.494 0 01-.573.99c-.02.029-.086.074-.195.045l-1.103-.303c-.559-.153-1.112-.008-1.529.27-.16.107-.327.204-.5.29-.449.222-.851.628-.998 1.189l-.289 1.105c-.029.11-.101.143-.137.146a6.613 6.613 0 01-1.142 0c-.036-.003-.108-.037-.137-.146l-.289-1.105c-.147-.56-.55-.967-.997-1.189a4.502 4.502 0 01-.501-.29c-.417-.278-.97-.423-1.53-.27l-1.102.303c-.11.03-.175-.016-.195-.046a6.492 6.492 0 01-.573-.989c-.014-.031-.022-.11.059-.19l.815-.806c.411-.406.562-.957.53-1.456a4.587 4.587 0 010-.582c.032-.499-.119-1.05-.53-1.456l-.815-.806c-.08-.08-.073-.159-.059-.19a6.44 6.44 0 01.573-.99c.02-.029.086-.074.195-.045l1.103.303c.559.153 1.112.008 1.529-.27.16-.107.327-.204.5-.29.449-.222.851-.628.998-1.189l.289-1.105c.029-.11.101-.143.137-.146zM8 10.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" clipRule="evenodd" />
              </svg>
              Customize panel
            </button>
          </div>
        </>
      )}
    </aside>
  );
}

function TaskRow({ task }: { task: TaskItem }) {
  const isCompleted = task.status === "completed";
  const isInProgress = task.status === "in_progress";

  return (
    <div
      className={`px-2.5 py-2 rounded-lg ${isCompleted ? "opacity-50" : ""}`}
    >
      <div className="flex items-start gap-2">
        {/* Status icon */}
        <span className="shrink-0 flex items-center justify-center w-4 h-4 mt-px">
          {isInProgress ? (
            <svg
              className="w-4 h-4 text-cc-primary animate-spin"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray="28"
                strokeDashoffset="8"
                strokeLinecap="round"
              />
            </svg>
          ) : isCompleted ? (
            <svg
              viewBox="0 0 16 16"
              fill="currentColor"
              className="w-4 h-4 text-cc-success"
              aria-hidden
            >
              <path
                fillRule="evenodd"
                d="M8 15A7 7 0 108 1a7 7 0 000 14zm3.354-9.354a.5.5 0 00-.708-.708L7 8.586 5.354 6.94a.5.5 0 10-.708.708l2 2a.5.5 0 00.708 0l4-4z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            <svg
              viewBox="0 0 16 16"
              fill="none"
              className="w-4 h-4 text-cc-muted"
              aria-hidden
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          )}
          <span className="sr-only">
            {isInProgress ? "In progress" : isCompleted ? "Completed" : "Pending"}
          </span>
        </span>

        {/* Subject — allow wrapping */}
        <span
          className={`text-[13px] leading-snug flex-1 ${
            isCompleted ? "text-cc-muted line-through" : "text-cc-fg"
          }`}
        >
          {task.subject}
        </span>
      </div>

      {/* Active form text (in_progress only) */}
      {isInProgress && task.activeForm && (
        <p className="mt-1 ml-6 text-[11px] text-cc-muted italic truncate">
          {task.activeForm}
        </p>
      )}

      {/* Blocked by */}
      {task.blockedBy && task.blockedBy.length > 0 && (
        <p className="mt-1 ml-6 text-[11px] text-cc-muted flex items-center gap-1">
          <svg viewBox="0 0 16 16" fill="none" className="w-3 h-3 shrink-0" aria-hidden>
            <circle
              cx="8"
              cy="8"
              r="6"
              stroke="currentColor"
              strokeWidth="1.5"
            />
            <path
              d="M5 8h6"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <span>
            blocked by {task.blockedBy.map((b) => `#${b}`).join(", ")}
          </span>
        </p>
      )}
    </div>
  );
}
