import { useState, useEffect, useCallback, useRef, type RefObject } from "react";
import type { SessionWorktreeInfo } from "../types.js";
import type { SessionItem as SessionItemType } from "../utils/project-grouping.js";
import { ProviderBadges, pairHalvesAfterBackendCollapse, providerChipClass } from "./council/index.js";
import { cliFailedCopy } from "../cli-failed-copy.js";
import {
  CONVERGENCE_DISCLAIMER,
  convergenceNotCountedInline,
  type CliFailedReason,
  type ConvergenceNotCountedReason,
} from "../types.js";

interface SessionItemProps {
  session: SessionItemType;
  isActive: boolean;
  isArchived?: boolean;
  sessionName: string | undefined;
  permCount: number;
  isRecentlyRenamed: boolean;
  /** Council pairing label when this session is part of a Council group. */
  councilPairing?: string;
  /** Number of unresolved STOP findings in the group (drives red unread badge). */
  councilUnreadStops?: number;
  /**
   * Council Mode role for this session — drives the ☼/☽ glyph prefix and
   * the " · orchestrator"/" · observer" suffix on the session name row.
   * Undefined when the session isn't part of a council pair. (2026-05-15 Item 17)
   */
  councilRole?: "orchestrator" | "observer";
  /**
   * Bidirectional pipeline Story 4.1.5 — convergence badge data for the
   * council pair this session belongs to. Undefined for solo sessions (and
   * for council pairs that have neither convergence progress nor a degraded
   * status). Drives the `🔄 N/T` / `✅ Converged` / `⚠️ Degraded` badge.
   */
  councilConvergence?: CouncilConvergenceInfo;
  /**
   * PLAN T12 (Phase G) — when present, this session has a terminal
   * CLI failure (cli_failed wire frame landed). Renders a destructive
   * `✕` glyph next to the status dot + tooltip with the cause headline.
   * Distinct from `derivedStatus === "completed"` (a graceful close where
   * the agent finished its work; that uses an outline dot, not ✕) and from
   * `"disconnected"` (process dropped; red-tinted hollow ring).
   */
  cliFailedReason?: CliFailedReason;
  onSelect: (id: string) => void;
  onStartRename: (id: string, currentName: string) => void;
  onArchive: (e: React.MouseEvent, id: string) => void;
  onUnarchive: (e: React.MouseEvent, id: string) => void;
  onDelete: (e: React.MouseEvent, id: string) => void;
  /**
   * Optional so Playground mocks / existing call sites without the handler
   * compile unchanged. When omitted the menu item is hidden — the action is
   * purely additive and has no off-by-default UI footprint.
   */
  onContinueInNew?: (e: React.MouseEvent, id: string) => void;
  onClearRecentlyRenamed: (id: string) => void;
  editingSessionId: string | null;
  editingName: string;
  setEditingName: (name: string) => void;
  onConfirmRename: () => void;
  onCancelRename: () => void;
  editInputRef: RefObject<HTMLInputElement | null>;
}

// PR #188 review item #12: a single `exited` state used to cover BOTH a
// graceful finish and an unexpected process drop with the same outline dot.
// Split them so the sidebar tells the truth:
//   completed    = the agent finished / the session is archived (neutral)
//   disconnected = the CLI process is gone without a graceful terminal
//                  (not the terminal `cli_failed`, which owns the ✕ glyph)
// Every dot also carries a label (title + aria-label) so the difference is
// announced, not only coloured.
type DerivedStatus =
  | "awaiting"
  | "running"
  | "reconnecting"
  | "idle"
  | "completed"
  | "disconnected";

const STATUS_LABEL: Record<DerivedStatus, string> = {
  awaiting: "Awaiting permission",
  running: "Running",
  reconnecting: "Reconnecting",
  idle: "Idle",
  completed: "Completed",
  disconnected: "Disconnected — process gone",
};

function deriveStatus(s: SessionItemType, permCount: number): DerivedStatus {
  if (permCount > 0) return "awaiting";
  if ((s.status === "running" || s.status === "compacting") && s.isConnected) return "running";
  if (s.isReconnecting) return "reconnecting";
  if (s.isConnected) return "idle";
  // Not connected and not reconnecting. `sdkState === "exited"` is the only
  // graceful-terminal signal the row carries; anything else here is a process
  // that dropped without finishing (dead adapter / killed CLI).
  if (s.sdkState === "exited") return "completed";
  return "disconnected";
}

function StatusDot({ status }: { status: DerivedStatus }) {
  const label = STATUS_LABEL[status];
  switch (status) {
    case "running":
      return (
        <span role="img" aria-label={label} title={label} className="relative shrink-0 w-2 h-2">
          <span aria-hidden="true" className="absolute inset-0 rounded-full bg-cc-success animate-[pulse-dot_1.5s_ease-in-out_infinite]" />
          <span aria-hidden="true" className="w-2 h-2 rounded-full bg-cc-success block" />
        </span>
      );
    case "awaiting":
      return (
        <span role="img" aria-label={label} title={label} className="relative shrink-0 w-2 h-2">
          <span aria-hidden="true" className="w-2 h-2 rounded-full bg-cc-warning block animate-[ring-pulse_1.5s_ease-out_infinite]" />
        </span>
      );
    case "reconnecting":
      return (
        <span role="img" aria-label={label} title={label} className="relative shrink-0 w-2 h-2">
          <span aria-hidden="true" className="w-2 h-2 rounded-full border border-cc-warning/40 border-t-cc-warning block animate-spin" />
        </span>
      );
    case "idle":
      return <span role="img" aria-label={label} title={label} className="w-2 h-2 rounded-full bg-cc-muted/40 shrink-0" />;
    case "completed":
      return (
        <span
          role="img"
          aria-label={label}
          title={label}
          data-testid="session-item-completed-dot"
          className="w-2 h-2 rounded-full border border-cc-muted/25 shrink-0"
        />
      );
    case "disconnected":
      // Red-tinted hollow ring: the process dropped rather than finished.
      // Still hollow (not the solid ✕ cli-failed glyph) so it reads as
      // "gone", not "hard error".
      return (
        <span
          role="img"
          aria-label={label}
          title={label}
          data-testid="session-item-disconnected-dot"
          className="w-2 h-2 rounded-full border border-cc-error/40 shrink-0"
        />
      );
  }
}

/**
 * Bidirectional pipeline Story 4.1.5 — convergence badge in the sidebar row,
 * attached to the SAME location as the existing ☼/☽ role decoration (spec's
 * "convergence info attaches to the same location, not a new banner surface").
 *
 * Data-gated, NOT feature-flag-gated: it reads the server-authoritative
 * convergence fields already on `GroupRecord` (populated by the live
 * convergence-tracker → `group_convergence` pipeline) and only renders for
 * council pairs — solo sessions never carry this prop. This matches the
 * already-shipped, unconditional convergence rendering in `ObserverPanel`.
 *
 * Priority ladder mirrors AC 191-193. Colours are the theme-aware cc- tokens
 * (darkened in light mode); raw amber-500 / emerald-500 / sky-400 failed
 * WCAG AA 4.5:1 contrast on the light sidebar.
 *   degraded            →  ⚠️ Degraded   (cc-warning, counter frozen)
 *   converged           →  ✅ N× no blockers (cc-success) — a streak, never
 *                          "ready to ship" (P3/CONV-HONEST)
 *   cycleNumber > 0     →  🔄 N/T        (cc-info, mid-cycle progress)
 *   notCounted, cycle 0 →  ∅ not counted (muted; latest review read nothing)
 *   otherwise           →  nothing (cycle 0, no progress yet — no clutter)
 *
 * Whenever the latest review was not counted, the tooltip says why.
 *
 * The click-to-open popover (View final review / Reset counter / Dismiss) from
 * AC 194 needs server endpoints that do not exist yet and is a documented
 * follow-up; this badge is display-only and complete on its own.
 */
export interface CouncilConvergenceInfo {
  state?: "in-progress" | "converged" | "revoked";
  cycleNumber?: number;
  threshold?: number;
  degraded: boolean;
  /** P3/CONV-HONEST: latest review was not counted, and why. */
  notCounted?: ConvergenceNotCountedReason;
}

function CouncilConvergenceBadge({ info }: { info: CouncilConvergenceInfo }) {
  if (info.degraded) {
    return (
      <span
        data-testid="council-convergence-badge"
        data-state="degraded"
        aria-label="Convergence frozen — pair degraded"
        title="Convergence frozen — pair degraded"
        className="flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-cc-warning/15 text-cc-warning leading-none shrink-0"
      >
        <span aria-hidden="true">⚠️</span>
        <span>Degraded</span>
      </span>
    );
  }
  const notCountedNote = info.notCounted ? ` Last review — ${convergenceNotCountedInline(info.notCounted)}.` : "";
  if (info.state === "converged") {
    const n = info.cycleNumber ?? info.threshold ?? 0;
    const label = `${n} reviews in a row without blockers. ${CONVERGENCE_DISCLAIMER}${notCountedNote}`;
    return (
      <span
        data-testid="council-convergence-badge"
        data-state="converged"
        aria-label={label}
        title={label}
        className="flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-cc-success/15 text-cc-success leading-none shrink-0"
      >
        <span aria-hidden="true">✅</span>
        <span>{n}× no blockers</span>
      </span>
    );
  }
  if (typeof info.cycleNumber === "number" && info.cycleNumber > 0 && typeof info.threshold === "number") {
    return (
      <span
        data-testid="council-convergence-badge"
        data-state="cycle-progress"
        aria-label={`Convergence cycle ${info.cycleNumber} of ${info.threshold} clean cycles`}
        title={`${info.cycleNumber} of ${info.threshold} reviews in a row without blockers. ${CONVERGENCE_DISCLAIMER}${notCountedNote}`}
        className="flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-cc-info/10 text-cc-info leading-none shrink-0"
      >
        <span aria-hidden="true">🔄</span>
        <span>{info.cycleNumber}/{info.threshold}</span>
      </span>
    );
  }
  if (info.notCounted) {
    const copy = convergenceNotCountedInline(info.notCounted);
    return (
      <span
        data-testid="council-convergence-badge"
        data-state="not-counted"
        aria-label={`Last review ${copy}. ${CONVERGENCE_DISCLAIMER}`}
        title={`Last review ${copy}. ${CONVERGENCE_DISCLAIMER}`}
        className="flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-cc-hover text-cc-muted leading-none shrink-0"
      >
        <span>not counted</span>
      </span>
    );
  }
  return null;
}

function BackendBadge({ type }: { type: "claude" | "codex" }) {
  if (type === "codex") {
    return (
      <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-500 leading-none">
        CX
      </span>
    );
  }
  return (
    <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-cc-success/15 text-cc-success leading-none">
      CC
    </span>
  );
}

export function SessionItem({
  session: s,
  isActive,
  isArchived: archived,
  sessionName,
  permCount,
  isRecentlyRenamed,
  councilPairing,
  councilUnreadStops,
  councilRole,
  councilConvergence,
  cliFailedReason,
  onSelect,
  onStartRename,
  onArchive,
  onUnarchive,
  onDelete,
  onContinueInNew,
  onClearRecentlyRenamed,
  editingSessionId,
  editingName,
  setEditingName,
  onConfirmRename,
  onCancelRename,
  editInputRef,
}: SessionItemProps) {
  const shortId = s.id.slice(0, 8);
  const label = sessionName || s.model || shortId;
  const isEditing = editingSessionId === s.id;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);

  // Archived sessions are a graceful terminal state → `completed` (neutral
  // outline dot), never the red-tinted `disconnected` ring.
  const derivedStatus = archived ? ("completed" as DerivedStatus) : deriveStatus(s, permCount);

  // Show the full cwd path below the session name
  const cwdTail = s.cwd || "";

  // Close menu on click outside or Escape; arrow-key navigation between menu items
  useEffect(() => {
    if (!menuOpen) return;
    function handleClickOutside(e: MouseEvent | TouchEvent) {
      if (
        menuRef.current && !menuRef.current.contains(e.target as Node) &&
        menuBtnRef.current && !menuBtnRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
        menuBtnRef.current?.focus();
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenuOpen(false);
        menuBtnRef.current?.focus();
        return;
      }
      if (e.key === "Tab") {
        setMenuOpen(false);
        // Let native Tab move focus to the next element in sequence
        return;
      }
      // Arrow key navigation within menu — only when focus is inside menu
      if (
        (e.key === "ArrowDown" || e.key === "ArrowUp") &&
        (menuRef.current?.contains(document.activeElement) || menuBtnRef.current === document.activeElement)
      ) {
        e.preventDefault();
        const items = menuRef.current?.querySelectorAll<HTMLElement>("[role='menuitem']");
        if (!items || items.length === 0) return;
        const focused = document.activeElement as HTMLElement;
        const idx = Array.from(items).indexOf(focused);
        if (e.key === "ArrowDown") {
          items[idx < items.length - 1 ? idx + 1 : 0].focus();
        } else {
          items[idx > 0 ? idx - 1 : items.length - 1].focus();
        }
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  // Focus the first menu item when the menu opens
  useEffect(() => {
    if (menuOpen) {
      requestAnimationFrame(() => {
        menuRef.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus();
      });
    }
  }, [menuOpen]);

  const handleMenuAction = useCallback((action: () => void) => {
    setMenuOpen(false);
    action();
  }, []);

  return (
    <div className="relative group">
      <button
        aria-current={isActive ? "page" : undefined}
        onClick={() => onSelect(s.id)}
        onDoubleClick={(e) => {
          e.preventDefault();
          onStartRename(s.id, label);
        }}
        onKeyDown={(e) => {
          if (e.key === "F2" && !isEditing) {
            e.preventDefault();
            onStartRename(s.id, label);
          }
        }}
        className={`w-full flex items-center gap-2 py-2 pl-2.5 pr-12 min-h-[44px] rounded-lg transition-colors duration-100 cursor-pointer relative ${
          isActive
            ? "bg-cc-active"
            : "hover:bg-cc-hover"
        }`}
      >
        {/* Left accent edge for active state */}
        <span
          aria-hidden
          className={`absolute left-0 top-1/2 -translate-y-1/2 w-[3px] rounded-full transition-all duration-150 ${
            isActive ? "h-6 bg-cc-primary" : "h-0 bg-transparent"
          }`}
        />

        {/* Status dot */}
        {!isEditing && (
          <StatusDot status={derivedStatus} />
        )}

        {/* PLAN T12 (Phase G) - terminal CLI-failure glyph. Distinct
            from the `completed` outline dot (graceful close) — ✕ is the
            destructive token for "this session can no longer run".
            Tooltip carries the user-facing headline from
            cliFailedCopy so hover discovery beats opening the chat. */}
        {!isEditing && cliFailedReason && (
          <span
            data-testid="session-item-cli-failed-glyph"
            data-reason={cliFailedReason}
            title={cliFailedCopy(cliFailedReason).headline}
            className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-cc-error/15 border border-cc-error/30 text-cc-error shrink-0"
            aria-label={`Session failed: ${cliFailedCopy(cliFailedReason).headline}`}
          >
            <svg viewBox="0 0 12 12" fill="currentColor" className="w-2 h-2" aria-hidden="true">
              <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
            </svg>
          </span>
        )}

        {/* Session name / edit input. Two-row layout (UX feedback, May 2026):
            row 1 = name takes the full inner width so the user can actually
            read it; row 2 = metadata (cwd + chips). Previously the chip
            cluster sat as a sibling of the name container, eating horizontal
            space and truncating long session names to 1–2 characters when
            Council Mode added provider chips. */}
        {isEditing ? (
          <input
            ref={editInputRef}
            value={editingName}
            onChange={(e) => setEditingName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onConfirmRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCancelRename();
              }
              e.stopPropagation();
            }}
            onBlur={onConfirmRename}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="text-[12.5px] font-medium flex-1 min-w-0 text-cc-fg bg-transparent border border-cc-border rounded-md px-2 py-1 outline-none focus:border-cc-primary/50 focus:ring-1 focus:ring-cc-primary/20"
          />
        ) : (
          <div className="flex-1 min-w-0">
            {/* Row 1 — name, full inner width. Council role decoration
                (2026-05-15 Item 17): ☼ glyph for orchestrator, ☽ for
                observer, plus " · {role}" suffix. Glyph is aria-hidden
                because the suffix carries the same info as accessible text
                (so screen readers read the role once, not twice). */}
            <span
              className={`text-[13px] font-medium truncate block leading-snug ${
                isActive ? "text-cc-fg" : "text-cc-fg/90"
              } ${isRecentlyRenamed ? "animate-name-appear" : ""}`}
              onAnimationEnd={() => onClearRecentlyRenamed(s.id)}
            >
              {councilRole && (
                <span
                  aria-hidden="true"
                  data-testid="council-role-glyph"
                  className={`inline-block mr-1 ${
                    councilRole === "orchestrator" ? "text-amber-400" : "text-sky-300"
                  }`}
                >
                  {councilRole === "orchestrator" ? "☼" : "☽"}
                </span>
              )}
              {label}
              {councilRole && (
                <span
                  data-testid="council-role-suffix"
                  className="text-cc-muted/60 font-normal"
                >
                  {" · "}{councilRole}
                </span>
              )}
            </span>
            {/* Row 2 — meta: cwd (truncates first) + chip cluster (shrink-0). */}
            <div className="flex items-center gap-1.5 mt-px min-w-0">
              {cwdTail && (
                <span className="text-[10px] text-cc-muted/70 truncate min-w-0 leading-tight flex-1">
                  {cwdTail}
                </span>
              )}
              <span className="flex items-center gap-1 shrink-0">
                {councilConvergence && <CouncilConvergenceBadge info={councilConvergence} />}
                <BackendBadge type={s.backendType} />
                {s.isContainerized && (
                  <span className="flex items-center px-1 py-0.5 rounded bg-blue-400/10" title="Docker">
                    <img src="/logo-docker.svg" alt="Docker logo" className="w-3 h-3" />
                  </span>
                )}
                {s.worktree && (
                  <WorktreeChip worktree={s.worktree} />
                )}
                {s.cronJobId && (
                  <span className="flex items-center px-1 py-0.5 rounded bg-cc-primary/10" title="Scheduled">
                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-2.5 h-2.5 text-cc-primary">
                      <path d="M8 2a6 6 0 100 12A6 6 0 008 2zM0 8a8 8 0 1116 0A8 8 0 010 8zm9-3a1 1 0 10-2 0v3a1 1 0 00.293.707l2 2a1 1 0 001.414-1.414L9 7.586V5z" />
                    </svg>
                  </span>
                )}
                {/* Council pairing chips: render only the pair-halves that
                    don't duplicate the BackendBadge already shown to the
                    left. `claude+claude` on a Claude backend → render
                    nothing (homogeneous; PR #27 behavior). `claude+codex`
                    on a Claude backend → render just the CODEX chip; the
                    CC backend badge already says "claude". Same logic on
                    Codex backend. Extends PR #27. */}
                {(() => {
                  if (!councilPairing) return null;
                  const halves = pairHalvesAfterBackendCollapse(councilPairing, s.backendType);
                  if (halves.length === 0) return null;
                  if (halves.length === 1) {
                    const provider = halves[0];
                    return (
                      <span data-testid="council-session-badge" title={`Council pair: ${councilPairing}`}>
                        <span
                          data-testid="provider-chip-orchestrator"
                          role="img"
                          aria-label={`Council pair: ${councilPairing}`}
                          className={`font-mono-code uppercase tracking-wide leading-none text-[10px] px-1.5 py-0.5 rounded-md ${providerChipClass(provider)}`}
                        >
                          {provider}
                        </span>
                      </span>
                    );
                  }
                  return (
                    <span data-testid="council-session-badge" title={`Council pair: ${councilPairing}`}>
                      <ProviderBadges pairing={councilPairing} size="compact" ariaLabel={`Council pair: ${councilPairing}`} />
                    </span>
                  );
                })()}
                {councilUnreadStops !== undefined && councilUnreadStops > 0 && (
                  <span
                    data-testid="council-unread-count"
                    title={`${councilUnreadStops} unresolved blocker${councilUnreadStops === 1 ? "" : "s"}`}
                    className="text-[10px] font-semibold leading-none px-1.5 py-0.5 rounded bg-cc-error/15 text-cc-error border border-cc-error/25 min-w-[18px] text-center"
                  >
                    {councilUnreadStops}
                  </span>
                )}
              </span>
            </div>
          </div>
        )}
      </button>

      {/* Archive button — hover reveal (desktop), always visible (mobile) */}
      {!archived && !isEditing && !menuOpen && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onArchive(e, s.id);
          }}
          className="absolute right-7 top-1/2 -translate-y-1/2 p-1 rounded-md opacity-0 pointer-events-none sm:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:pointer-events-auto sm:group-hover:pointer-events-auto hover:bg-cc-border text-cc-muted hover:text-cc-fg transition-all cursor-pointer"
          title="Archive"
          aria-label="Archive session"
        >
          <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
            <path d="M2 4a1 1 0 011-1h10a1 1 0 011 1v1H2V4zm1 2h10v6a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm3 2a.5.5 0 000 1h4a.5.5 0 000-1H6z" />
          </svg>
        </button>
      )}

      {/* Three-dot menu button */}
      <button
        ref={menuBtnRef}
        onClick={(e) => {
          e.stopPropagation();
          setMenuOpen(!menuOpen);
        }}
        className="absolute right-1 top-1/2 -translate-y-1/2 p-1 rounded-md opacity-100 pointer-events-auto sm:opacity-0 sm:pointer-events-none sm:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:pointer-events-auto sm:group-hover:pointer-events-auto hover:bg-cc-border text-cc-muted hover:text-cc-fg transition-all cursor-pointer"
        title="Session actions"
        aria-label="Session actions"
        aria-haspopup="true"
        aria-expanded={menuOpen}
      >
        <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
          <circle cx="8" cy="3" r="1.5" />
          <circle cx="8" cy="8" r="1.5" />
          <circle cx="8" cy="13" r="1.5" />
        </svg>
      </button>

      {/* Context menu */}
      {menuOpen && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Session actions"
          className="absolute right-0 top-full mt-1 w-40 py-1 bg-cc-card border border-cc-border/80 rounded-lg shadow-xl z-10 animate-[menu-appear_150ms_ease-out]"
        >
          {!archived && (
            <button
              role="menuitem"
              tabIndex={-1}
              onClick={() => handleMenuAction(() => onStartRename(s.id, label))}
              className="w-full px-3 py-1.5 text-[12px] text-left text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer flex items-center gap-2"
            >
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 text-cc-muted">
                <path d="M12.146.854a.5.5 0 00-.707 0L3.714 8.579a.5.5 0 00-.138.242l-.777 3.11a.5.5 0 00.607.607l3.11-.777a.5.5 0 00.242-.138L14.573 3.854a.5.5 0 000-.708L12.146.854z" />
              </svg>
              Rename
            </button>
          )}
          {archived ? (
            <>
              <button
                role="menuitem"
                tabIndex={-1}
                onClick={(e) => handleMenuAction(() => onUnarchive(e, s.id))}
                className="w-full px-3 py-1.5 text-[12px] text-left text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer flex items-center gap-2"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 text-cc-muted">
                  <path d="M8 4a.5.5 0 01.5.5v3.793l1.854-1.853a.5.5 0 01.707.707l-2.828 2.828a.5.5 0 01-.707 0L4.697 7.147a.5.5 0 01.707-.707L7.5 8.293V4.5A.5.5 0 018 4z" />
                  <path d="M2 12.5A1.5 1.5 0 003.5 14h9a1.5 1.5 0 001.5-1.5v-2a.5.5 0 00-1 0v2a.5.5 0 01-.5.5h-9a.5.5 0 01-.5-.5v-2a.5.5 0 00-1 0v2z" />
                </svg>
                Restore
              </button>
              <div className="my-1 mx-2 border-t border-cc-border/50" />
              <button
                role="menuitem"
                tabIndex={-1}
                onClick={(e) => handleMenuAction(() => onDelete(e, s.id))}
                className="w-full px-3 py-1.5 text-[12px] text-left text-cc-error hover:bg-cc-error/5 transition-colors cursor-pointer flex items-center gap-2"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                  <path d="M5.5 5.5A.5.5 0 016 6v6a.5.5 0 01-1 0V6a.5.5 0 01.5-.5zm2.5 0a.5.5 0 01.5.5v6a.5.5 0 01-1 0V6a.5.5 0 01.5-.5zm3 .5a.5.5 0 00-1 0v6a.5.5 0 001 0V6z" />
                  <path fillRule="evenodd" d="M14.5 3a1 1 0 01-1 1H13v9a2 2 0 01-2 2H5a2 2 0 01-2-2V4h-.5a1 1 0 010-2H6a1 1 0 011-1h2a1 1 0 011 1h3.5a1 1 0 011 1zM4.118 4L4 4.059V13a1 1 0 001 1h6a1 1 0 001-1V4.059L11.882 4H4.118zM6 2h4v1H6V2z" clipRule="evenodd" />
                </svg>
                Delete
              </button>
            </>
          ) : (
            <>
              {onContinueInNew && (
                <button
                  role="menuitem"
                  tabIndex={-1}
                  onClick={(e) => handleMenuAction(() => onContinueInNew(e, s.id))}
                  title="Spawn a fresh session in the same workspace, prefilled with a text-only handoff from this conversation. Recovers wedged sessions (e.g. Anthropic 2000px image limit)."
                  className="w-full px-3 py-1.5 text-[12px] text-left text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer flex items-center gap-2"
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 text-cc-muted">
                    <path d="M8 1a.5.5 0 01.5.5V3h2.5a1.5 1.5 0 011.5 1.5v8A1.5 1.5 0 0111 14H5a1.5 1.5 0 01-1.5-1.5v-8A1.5 1.5 0 015 3h2.5V1.5A.5.5 0 018 1zm-3 3a.5.5 0 00-.5.5v8a.5.5 0 00.5.5h6a.5.5 0 00.5-.5v-8a.5.5 0 00-.5-.5H5zM4 7.5A.5.5 0 014.5 7h7a.5.5 0 010 1h-7A.5.5 0 014 7.5zm0 2.5a.5.5 0 01.5-.5h7a.5.5 0 010 1h-7A.5.5 0 014 10z" />
                  </svg>
                  Continue in new session
                </button>
              )}
              <button
                role="menuitem"
                tabIndex={-1}
                onClick={(e) => handleMenuAction(() => onArchive(e, s.id))}
                className="w-full px-3 py-1.5 text-[12px] text-left text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer flex items-center gap-2"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 text-cc-muted">
                  <path d="M2 4a1 1 0 011-1h10a1 1 0 011 1v1H2V4zm1 2h10v6a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm3 2a.5.5 0 000 1h4a.5.5 0 000-1H6z" />
                </svg>
                Archive
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Worktree chip: the session runs in its own git worktree. Hover shows the
 * path + branch. `kept` (amber) = archived but the worktree was retained
 * because it still has uncommitted changes — nothing was deleted.
 */
function WorktreeChip({ worktree }: { worktree: SessionWorktreeInfo }) {
  const kept = worktree.retained !== undefined;
  const label = [
    `${worktree.isolated ? "Isolated worktree" : "Worktree"}: ${worktree.path}`,
    `branch ${worktree.branch}`,
    kept
      ? worktree.retained === "dirty"
        ? "kept: has uncommitted changes"
        : "kept: removal failed"
      : null,
  ].filter(Boolean).join(" · ");
  return (
    <span
      data-testid="session-worktree-chip"
      role="img"
      aria-label={label}
      title={label}
      className={`font-mono-code uppercase tracking-wide leading-none text-[10px] px-1.5 py-0.5 rounded-md ${
        kept ? "bg-amber-500/15 text-amber-500" : "bg-emerald-500/10 text-emerald-500"
      }`}
    >
      {kept ? "wt kept" : "wt"}
    </span>
  );
}
