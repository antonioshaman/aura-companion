// @vitest-environment jsdom

vi.hoisted(() => {
  Object.defineProperty(globalThis.window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  if (typeof globalThis.localStorage === "undefined" || typeof globalThis.localStorage.getItem !== "function") {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
        get length() { return store.size; },
        key: (i: number) => [...store.keys()][i] ?? null,
      },
      writable: true,
      configurable: true,
    });
  }
});

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useStore } from "../../store.js";
import { ObserverPanel } from "./ObserverPanel.js";
import type { GroupRecord } from "../../types.js";

const SESSION = "sess_orch_panel_test";
const GROUP: GroupRecord = {
  sessionGroupId: "grp_panel_test",
  primarySessionId: SESSION,
  observerSessionId: "sess_obs_panel_test",
  status: "active",
  pairing: "claude+codex",
};

beforeEach(() => {
  useStore.getState().reset();
  // Reset persisted preferences too — these survive `reset()` by design.
  act(() => {
    useStore.getState().setObserverPanelOpen(SESSION, true);
  });
  localStorage.clear();
});

function seedGroup() {
  act(() => {
    useStore.getState().upsertGroup(GROUP);
  });
}

function seedCheckpoint(opts: { sequence?: number; phase?: string; timestamp?: number } = {}) {
  act(() => {
    useStore.getState().recordCheckpoint({
      sessionGroupId: GROUP.sessionGroupId,
      checkpointId: `chk_${opts.sequence ?? 1}`,
      phase: opts.phase ?? "council-plan",
      sequence: opts.sequence ?? 1,
      timestamp: opts.timestamp ?? 1_000,
    });
  });
}

function seedReview(opts: { stopIds?: string[]; phase?: string; downgradedStopId?: string } = {}) {
  const { stopIds = ["f1"], phase = "council-plan", downgradedStopId } = opts;
  act(() => {
    useStore.getState().appendObserverReview({
      sessionGroupId: GROUP.sessionGroupId,
      checkpointId: "chk_1",
      phase,
      findings: stopIds.map((id) => ({
        id,
        severity: "STOP",
        claim: `STOP ${id}`,
        evidence_path: "src/foo.ts",
        ...(id === downgradedStopId ? { wasDowngraded: true, downgradeReason: "evidence_missing_on_disk" as const } : {}),
      })),
      downgrades: [],
      observerModel: "gpt-5-codex",
      observerProvider: "codex",
      timestamp: 2_000,
    });
  });
}

describe("ObserverPanel — empty / no-group state", () => {
  it("renders nothing when the session is not in a Council group", () => {
    const { container } = render(<ObserverPanel sessionId="not-in-any-group" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ObserverPanel — state pills (5 explicit states)", () => {
  it("renders never-checkpointed-yet status when a group exists but no checkpoint yet", () => {
    seedGroup();
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.getByTestId("status-pill")).toHaveAttribute("data-state", "never-checkpointed-yet");
    expect(screen.getByText(/Awaiting first checkpoint/i)).toBeInTheDocument();
  });

  it("renders sleeping status once a review lands without live STOPs", () => {
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: [] });
    render(<ObserverPanel sessionId={SESSION} nowMs={3_000} />);
    expect(screen.getByTestId("status-pill")).toHaveAttribute("data-state", "sleeping");
  });

  it("renders reviewing status when observer is reviewing the latest checkpoint", () => {
    seedGroup();
    seedCheckpoint(); // observerReviewing flips on (timestamp: 1_000)
    // Task 11 bounded `reviewing` by lastCheckpointAt + wakeTimeoutMs.
    // Pass nowMs within that window so we don't lapse into `reviewing-
    // stalled` (the seed timestamp is epoch-1s, the default wallclock
    // wallops past the 90s deadline).
    render(<ObserverPanel sessionId={SESSION} nowMs={3_000} />);
    expect(screen.getByTestId("status-pill")).toHaveAttribute("data-state", "reviewing");
    expect(screen.getByTestId("header-timestamp")).toHaveTextContent("reviewing since");
    // aria-busy="true" so SR users know an async task is in flight.
    expect(screen.getByTestId("status-pill")).toHaveAttribute("aria-busy", "true");
  });

  it("renders blocker-found status when an undismissed STOP exists", () => {
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: ["f1", "f2"] });
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.getByTestId("status-pill")).toHaveAttribute("data-state", "blocker-found");
    expect(screen.getByText(/2 unresolved/i)).toBeInTheDocument();
  });

  // PLAN Task 13 (a11y): the `reconnecting` branch was previously
  // unreachable in production; PLAN Task 9 wired the ws.ts dispatch so
  // a `group_reconnecting` server frame now sets `GroupRecord.status =
  // "reconnecting"`. Verify the pill renders with the polite live-region
  // role + aria-atomic, uses the `cc-info` token (Task 14, distinct from
  // `cc-warning` which is degraded), and keeps the spinner decorative.
  it("renders reconnecting pill with polite live-region role and cc-info token", async () => {
    seedGroup();
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "reconnecting");
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const pill = screen.getByTestId("status-pill");
    expect(pill).toHaveAttribute("data-state", "reconnecting");
    // Live-region semantics: status role + atomic so a SR reads the full
    // pill text on transition, not per-render fragments.
    expect(pill).toHaveAttribute("role", "status");
    expect(pill).toHaveAttribute("aria-atomic", "true");
    expect(pill).toHaveAttribute("aria-busy", "true");
    // Visible name is the accessible name — no aria-label duplication.
    expect(pill).toHaveTextContent(/Observer reconnecting/i);
    // Spinner is decorative; otherwise a SR would loop "loading loading…".
    const spinner = pill.querySelector("span[aria-hidden=\"true\"]");
    expect(spinner).not.toBeNull();
    // Color token: cc-info distinguishes transient-in-progress from
    // settled-error (cc-warning). Asserting the className substring rather
    // than the computed hex keeps the test resilient to token-value tweaks.
    expect(pill.className).toContain("text-cc-info");
    expect(pill.className).not.toContain("text-cc-warning");
    // axe scan — every component test per CLAUDE.md.
    const { axe } = await import("vitest-axe");
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  // PLAN T15.2: degraded wins over blocker-found regardless of findings.
  it("renders degraded status (highest priority) when the group is degraded", () => {
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: ["f1"] });
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer" });
    });
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} />);
    expect(screen.getByTestId("status-pill")).toHaveAttribute("data-state", "degraded");
    expect(screen.getByTestId("degraded-banner")).toBeInTheDocument();
  });

  // #14 (Finding #14): the degraded pill must carry role="status" + aria-atomic="true"
  // matching the sibling reconnecting/reviewing-stalled branches, so screen-reader users
  // get the degraded transition announced when the panel mounts without the banner callback.
  it("degraded pill has role='status' and aria-atomic='true' for screen-reader announcements (#14)", () => {
    seedGroup();
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer" });
    });
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} />);
    const pill = screen.getByTestId("status-pill");
    // Matches sibling branches (reconnecting, reviewing-stalled) — whole pill
    // text is read on transition, not per-render fragments.
    expect(pill).toHaveAttribute("role", "status");
    expect(pill).toHaveAttribute("aria-atomic", "true");
  });

  // #14: degraded label text must use text-cc-fg (WCAG AA compliant), NOT text-cc-warning
  // (which fails ~3.3:1 on light backgrounds). The warning tint stays on the dot/border only.
  it("degraded label uses text-cc-fg class, not text-cc-warning, for WCAG AA contrast (#14)", () => {
    seedGroup();
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer" });
    });
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} />);
    const pill = screen.getByTestId("status-pill");
    const label = pill.querySelector("span.text-cc-fg");
    expect(label).not.toBeNull();
    // The pill wrapper must NOT carry the warning tint as the text color.
    expect(pill.className).not.toContain("text-cc-warning");
  });

  // #15 (Finding #15): the three degraded reasons produce distinguishable secondary qualifiers
  // in the pill (·-separated sub-text) so users can diagnose the cause at a glance.
  it.each([
    { reason: "observer_exited" as const, expectedSub: "exited" },
    { reason: "wake_send_failed" as const, expectedSub: "wake failed" },
    { reason: "wake_produced_no_review" as const, expectedSub: "no review" },
    { reason: "reconnect_failed" as const, expectedSub: "reconnect failed" },
  ])("degraded pill shows secondary qualifier '$expectedSub' for reason $reason (#15)", ({ reason, expectedSub }) => {
    // Each degrade reason maps to a distinct sub-label so the three causes are
    // distinguishable without changing the stable primary label.
    // `opts.reason` is the setGroupStatus param that maps to GroupRecord.degradedReason.
    seedGroup();
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer", reason });
    });
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} />);
    const pill = screen.getByTestId("status-pill");
    // Primary label is stable.
    expect(pill).toHaveTextContent(/Observer offline/i);
    // Secondary qualifier differentiates the cause.
    expect(pill).toHaveTextContent(expectedSub);
  });

  it("degraded pill with no reason shows no secondary qualifier (#15)", () => {
    // When the server doesn't provide a reason, the pill renders just the primary label.
    seedGroup();
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer" });
    });
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} />);
    const pill = screen.getByTestId("status-pill");
    expect(pill).toHaveTextContent(/Observer offline/i);
    // No reason → no ·-separator in the pill text.
    expect(pill.textContent).not.toContain("·");
  });

  // Bidirectional pipeline Story 4.1.5 — convergence pill variants.
  // Each variant gets one named test asserting the data-state attribute,
  // accessible label, and color token. Axe scan is the global mandate
  // (CLAUDE.md) — kept brief here since the surrounding tests in this
  // describe block already lock the broader a11y posture.

  it("renders cycle-progress pill with 🔄 Cycle N/T copy and aria-label", async () => {
    seedGroup();
    act(() => {
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 2,
        convergenceThreshold: 3,
        convergenceState: "in-progress",
      });
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const pill = screen.getByTestId("status-pill");
    expect(pill).toHaveAttribute("data-state", "cycle-progress");
    expect(pill).toHaveAttribute("role", "status");
    expect(pill).toHaveAttribute("aria-atomic", "true");
    // Accessible name carries the readable "Cycle 2 of 3" form — emoji is
    // aria-hidden so AT doesn't double-read.
    expect(pill).toHaveAttribute("aria-label", "Cycle 2 of 3");
    expect(pill).toHaveTextContent(/Cycle 2\/3/);
    const emoji = pill.querySelector("span[aria-hidden=\"true\"]");
    expect(emoji).not.toBeNull();
    const { axe } = await import("vitest-axe");
    expect(await axe(container)).toHaveNoViolations();
  });

  // P3/CONV-HONEST: the converged pill states what was measured (N reviews in
  // a row without blockers) and disclaims readiness; "ready to ship" is gone.
  it("renders converged pill with honest streak copy, disclaimer + theme-aware success token", async () => {
    seedGroup();
    act(() => {
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 3,
        convergenceThreshold: 3,
        convergenceState: "converged",
      });
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const pill = screen.getByTestId("status-pill");
    expect(pill).toHaveAttribute("data-state", "converged");
    expect(pill).toHaveAttribute("role", "status");
    expect(pill).toHaveTextContent("3 reviews in a row without blockers");
    expect(pill.getAttribute("aria-label")).toMatch(/^3 reviews in a row without blockers\. Not a readiness guarantee/);
    // The tooltip carries the same disclaimer for sighted mouse users.
    expect(pill.getAttribute("title")).toContain("Not a readiness guarantee");
    expect(pill.textContent).not.toMatch(/ready to ship/i);
    expect(pill.getAttribute("aria-label")).not.toMatch(/ready to ship/i);
    // The success token signals "streak reached" per Story 4.1.5. It must be
    // the theme-aware `text-cc-success` (darkened in light mode): the raw
    // `text-emerald-500` it replaced failed WCAG AA contrast on the light card.
    expect(pill.className).toContain("text-cc-success");
    expect(pill.className).not.toContain("text-emerald-500");
    const { axe } = await import("vitest-axe");
    expect(await axe(container)).toHaveNoViolations();
  });

  // P3/CONV-HONEST: a review that read nothing is visibly "not counted".
  it("shows a 'not counted: no files read' note when the latest review was not counted", async () => {
    seedGroup();
    act(() => {
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 1,
        convergenceThreshold: 3,
        convergenceState: "in-progress",
        notCountedReason: "no_files_read",
      });
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const note = screen.getByTestId("convergence-not-counted");
    expect(note).toHaveAttribute("data-reason", "no_files_read");
    expect(note).toHaveTextContent("Last review — not counted: no files read");
    // The streak itself is unchanged by an uncounted review.
    expect(screen.getByTestId("status-pill")).toHaveTextContent(/Cycle 1\/3/);
    const { axe } = await import("vitest-axe");
    expect(await axe(container)).toHaveNoViolations();
  });

  // Observer rigor (2026-10-16): a rubber-stamp `[]` (prod checkpoint 148)
  // is "не проверено" and not counted; a never-reviewed checkpoint (prod
  // grp_1af4cd plan-147) is listed as "без ревью".
  it("lists unverified and never-reviewed checkpoints and the unverified not-counted note", async () => {
    seedGroup();
    act(() => {
      useStore.getState().setCheckpointCoverage(GROUP.sessionGroupId, [
        { checkpointId: "council-plan-147", phase: "council-plan", sequence: 147, kind: "unreviewed", reason: "degraded" },
        { checkpointId: "council-review-148", phase: "council-review", sequence: 148, kind: "unverified" },
      ]);
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 0,
        convergenceThreshold: 3,
        convergenceState: "in-progress",
        notCountedReason: "unverified_clean",
      });
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const section = screen.getByTestId("checkpoint-coverage");
    expect(section).toHaveTextContent("без ревью");
    expect(section).toHaveTextContent("не проверено");
    expect(screen.getByTestId("convergence-not-counted")).toHaveTextContent("not counted: unverified clean review");
    const { axe } = await import("vitest-axe");
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows no coverage section when every checkpoint is covered", () => {
    seedGroup();
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.queryByTestId("checkpoint-coverage")).toBeNull();
  });

  it("shows 'no changed files' for an uncounted spawn/empty checkpoint review", () => {
    seedGroup();
    act(() => {
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 0,
        convergenceThreshold: 3,
        convergenceState: "in-progress",
        notCountedReason: "no_changed_files",
      });
    });
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.getByTestId("convergence-not-counted")).toHaveTextContent("not counted: no changed files");
  });

  // P3/CONV-DOWNGRADE: a review whose STOP grounding downgraded is shown as
  // not counted, and the streak it did not reset is still displayed.
  it("shows 'not counted: downgraded STOP' and keeps the streak", async () => {
    seedGroup();
    act(() => {
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 2,
        convergenceThreshold: 3,
        convergenceState: "in-progress",
        notCountedReason: "downgraded_stop",
      });
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const note = screen.getByTestId("convergence-not-counted");
    expect(note).toHaveAttribute("data-reason", "downgraded_stop");
    expect(note).toHaveTextContent("Last review — not counted: downgraded STOP");
    expect(screen.getByTestId("status-pill")).toHaveTextContent(/Cycle 2\/3/);
    const { axe } = await import("vitest-axe");
    expect(await axe(container)).toHaveNoViolations();
  });

  it("a counted review clears the 'not counted' note", () => {
    seedGroup();
    act(() => {
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 0,
        convergenceThreshold: 3,
        convergenceState: "in-progress",
        notCountedReason: "no_files_read",
      });
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 1,
        convergenceThreshold: 3,
        convergenceState: "in-progress",
      });
    });
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.queryByTestId("convergence-not-counted")).toBeNull();
  });

  it("degraded short-circuits over converged (Story 4.1.5 freeze precedence in UI)", () => {
    seedGroup();
    act(() => {
      useStore.getState().applyConvergence({
        sessionGroupId: GROUP.sessionGroupId,
        cycleNumber: 3,
        convergenceThreshold: 3,
        convergenceState: "converged",
      });
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer" });
    });
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} />);
    // Degraded MUST win — the convergence counter freezes (does not
    // advance during degraded state) and the warning takes the pill.
    expect(screen.getByTestId("status-pill")).toHaveAttribute("data-state", "degraded");
  });
});

describe("ObserverPanel — collapse / expand", () => {
  // PLAN T15.2: "Collapsible without losing alert channel — collapsed
  // rail still shows unread-findings count."
  it("renders the rail with unread STOP count when collapsed and there are live STOPs", () => {
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: ["f1", "f2"] });
    act(() => {
      useStore.getState().setObserverPanelOpen(SESSION, false);
    });
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.getByTestId("observer-panel-rail")).toBeInTheDocument();
    expect(screen.getByTestId("observer-panel-rail-counter")).toHaveTextContent("2");
  });

  it("does not render the rail counter when collapsed and no live STOPs", () => {
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: [] });
    act(() => {
      useStore.getState().setObserverPanelOpen(SESSION, false);
    });
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.queryByTestId("observer-panel-rail-counter")).toBeNull();
  });

  it("collapses the panel when the header collapse button is clicked", () => {
    seedGroup();
    render(<ObserverPanel sessionId={SESSION} />);
    fireEvent.click(screen.getByRole("button", { name: /Collapse observer panel/i }));
    expect(useStore.getState().observerPanelOpen.get(SESSION)).toBe(false);
  });

  it("expands the panel when the rail is clicked", () => {
    seedGroup();
    act(() => {
      useStore.getState().setObserverPanelOpen(SESSION, false);
    });
    render(<ObserverPanel sessionId={SESSION} />);
    fireEvent.click(screen.getByTestId("observer-panel-rail"));
    expect(useStore.getState().observerPanelOpen.get(SESSION)).toBe(true);
  });
});

describe("ObserverPanel — provider badges + width", () => {
  it("renders the pairing's ProviderBadges in the header", () => {
    seedGroup();
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.getByTestId("provider-badges")).toBeInTheDocument();
    expect(screen.getByTestId("provider-chip-orchestrator")).toHaveTextContent("claude");
    expect(screen.getByTestId("provider-chip-observer")).toHaveTextContent("codex");
  });

  it("applies the persisted width via inline style", () => {
    seedGroup();
    act(() => {
      useStore.getState().setObserverPanelWidth(SESSION, 420);
    });
    render(<ObserverPanel sessionId={SESSION} />);
    const panel = screen.getByTestId("observer-panel");
    expect(panel.style.width).toBe("420px");
  });
});

describe("ObserverPanel — first-run microcopy", () => {
  // PLAN T15: first-run microcopy lives in panel header; dismissable per-user.
  it("renders the microcopy by default", () => {
    seedGroup();
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.getByText(/This panel shows a second AI reviewing/i)).toBeInTheDocument();
  });

  it("hides the microcopy after dismissal (and persists per-user)", () => {
    seedGroup();
    render(<ObserverPanel sessionId={SESSION} />);
    fireEvent.click(screen.getByRole("button", { name: /Got it/i }));
    expect(screen.queryByText(/This panel shows a second AI/i)).toBeNull();
    expect(useStore.getState().firstRunHintDismissed).toBe(true);
  });
});

describe("ObserverPanel — findings list", () => {
  it("delegates to FindingsLog and surfaces downgraded markers", () => {
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: ["f1", "f2"], downgradedStopId: "f2" });
    render(<ObserverPanel sessionId={SESSION} />);
    // f1 = live STOP, f2 = server-downgraded STOP (rendered with downgraded chip).
    expect(screen.getByTestId("finding-row-f1")).toHaveAttribute("data-severity", "STOP");
    expect(screen.getByTestId("finding-row-f2")).toHaveAttribute("data-downgraded", "true");
    expect(screen.getByText(/downgraded/i)).toBeInTheDocument();
  });

  it("invokes dismissStop on the council slice when a STOP is dismissed", () => {
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: ["f1"] });
    render(<ObserverPanel sessionId={SESSION} />);
    fireEvent.click(screen.getByRole("button", { name: /Dismiss STOP/i }));
    expect(useStore.getState().dismissedStopIds.has("f1")).toBe(true);
  });
});

describe("ObserverPanel — reviewing-stalled banner (#14/#15)", () => {
  // #14/#15: the reviewing-stalled banner's Relaunch button must use text-cc-fg
  // (not text-cc-warning tint-on-tint) and the banner background must be /10 (not /5)
  // to match DegradedBanner's elevation recipe.
  it("renders the reviewing-stalled banner with the relaunch button using text-cc-fg class", () => {
    // Seed a checkpoint at epoch+1s, then pass nowMs far past the default
    // 300,000ms wakeTimeoutMs → deriver yields reviewing-stalled.
    seedGroup();
    seedCheckpoint({ timestamp: 1_000 });
    // nowMs = 1_000 + 300_000 + 1 = 301_001 → past the deadline
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} nowMs={302_000} />);
    expect(screen.getByTestId("reviewing-stalled-banner")).toBeInTheDocument();
    const relaunchBtn = screen.getByRole("button", { name: /Relaunch observer/i });
    expect(relaunchBtn).toBeInTheDocument();
    // #14: button must use text-cc-fg, not text-cc-warning (which fails AA contrast on light bg).
    expect(relaunchBtn.className).toContain("text-cc-fg");
    expect(relaunchBtn.className).not.toContain("text-cc-warning");
  });

  it("reviewing-stalled banner background uses /10 opacity (aligned with DegradedBanner elevation)", () => {
    // #15: the reviewing-stalled banner previously used bg-cc-warning/5 (off-scale);
    // it must use bg-cc-warning/10 matching DegradedBanner to align visual elevation.
    seedGroup();
    seedCheckpoint({ timestamp: 1_000 });
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} nowMs={302_000} />);
    const banner = screen.getByTestId("reviewing-stalled-banner");
    expect(banner.className).toContain("bg-cc-warning/10");
    expect(banner.className).not.toContain("bg-cc-warning/5");
  });
});

describe("ObserverPanel — worst-case overflow contract (layout-stability spec)", () => {
  // council-pair-layout-stability spec, Job Story acceptance #4: with the
  // tallest realistic header stack (reviewing-stalled banner + first-run hint +
  // a dense findings list) the aside must NOT overflow its column — findings
  // scroll INTERNALLY via the FindingsLog `flex-1 min-h-0 overflow-y-auto`
  // parent. jsdom cannot measure real layout (scrollHeight is always 0), so the
  // numeric invariant was verified live via agent-browser (see
  // .council/review-output/layout-stability-discovery-2026-09-08.md). This test
  // pins the STRUCTURAL contract that makes the invariant hold — remove
  // `min-h-0` from the findings parent or `shrink-0` from a banner and it fails.
  //
  // Note: the deriver's priority ladder makes `degraded` and `reviewing-stalled`
  // mutually exclusive in the pill (degraded short-circuits first), so the
  // spec's literal "degraded + stalled simultaneously" is not derivable;
  // reviewing-stalled is the tallest stack that keeps the findings region.
  function seedWorstCase() {
    seedGroup();
    // WARN/NOTE only — a live STOP would short-circuit into blocker-found and
    // hide the reviewing-stalled banner we are stress-testing.
    act(() => {
      useStore.getState().appendObserverReview({
        sessionGroupId: GROUP.sessionGroupId,
        checkpointId: "chk_1",
        phase: "council-implement",
        findings: [
          { id: "w1", severity: "WARN", claim: "Long warn one ".repeat(6), evidence_path: "web/server/a.ts" },
          { id: "w2", severity: "WARN", claim: "Long warn two ".repeat(6), evidence_path: "web/server/b.ts" },
          { id: "n1", severity: "NOTE", claim: "Long note one ".repeat(6), evidence_path: "web/server/c.ts" },
          { id: "n2", severity: "NOTE", claim: "Long note two ".repeat(6), evidence_path: "web/server/d.ts" },
          { id: "i1", severity: "INFO", claim: "Long info one ".repeat(6), evidence_path: "specs/x.md" },
        ],
        downgrades: [],
        observerModel: "gpt-5-codex",
        observerProvider: "codex",
        timestamp: 500,
      });
    });
    // Checkpoint AFTER the review so observerReviewing flips back on; timestamp
    // far enough in the past that nowMs lapses the wake-timeout → stalled.
    seedCheckpoint({ timestamp: 1_000, phase: "council-implement" });
    // Force the first-run hint visible (persisted pref survives reset()).
    act(() => {
      useStore.setState({ firstRunHintDismissed: false });
    });
  }

  it("stacks stalled banner + first-run hint + findings while preserving the internal-scroll contract", () => {
    seedWorstCase();
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={vi.fn()} nowMs={302_000} />);

    // All three tall header elements are simultaneously present.
    const stalled = screen.getByTestId("reviewing-stalled-banner");
    expect(stalled).toBeInTheDocument();
    expect(stalled.className).toContain("shrink-0");
    expect(screen.getByText(/second AI reviewing/i)).toBeInTheDocument();

    const aside = screen.getByTestId("observer-panel");
    // The column is height-bounded and a flex column — it cannot grow the
    // document; overflow is delegated to the findings child.
    expect(aside.className).toContain("h-full");
    expect(aside.className).toContain("flex");
    expect(aside.className).toContain("flex-col");

    // The FindingsLog parent is the single internal scroll region.
    const scrollRegion = aside.querySelector(".overflow-y-auto");
    expect(scrollRegion).not.toBeNull();
    expect(scrollRegion?.className).toContain("flex-1");
    expect(scrollRegion?.className).toContain("min-h-0");
    // Findings rows may hold no focusable child, so the scroll region itself
    // takes focus (rendered axe scan: scrollable-region-focusable, WCAG 2.1.1).
    expect(scrollRegion).toHaveAttribute("tabindex", "0");
    expect(scrollRegion).toHaveAttribute("role", "region");
    expect(scrollRegion).toHaveAttribute("aria-label", "Findings scroll area");

    // jsdom reports 0 for both; asserting equality documents the invariant and
    // fails loudly only if a future jsdom/happy-dom gains layout and the panel
    // genuinely overflows. Real numeric proof lives in the discovery report.
    expect(aside.scrollHeight).toBe(aside.clientHeight);
  });
});

describe("ObserverPanel — degraded → respawn", () => {
  it("calls onRespawnHalf with the sessionGroupId when Respawn is clicked", () => {
    seedGroup();
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer" });
    });
    const onRespawnHalf = vi.fn().mockResolvedValue(undefined);
    render(<ObserverPanel sessionId={SESSION} onRespawnHalf={onRespawnHalf} />);
    fireEvent.click(screen.getByRole("button", { name: /Respawn observer/i }));
    expect(onRespawnHalf).toHaveBeenCalledWith(GROUP.sessionGroupId);
  });
});

describe("ObserverPanel — accessibility", () => {
  it("passes accessibility scan in sleeping state", async () => {
    const { axe } = await import("vitest-axe");
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: [] });
    const { container } = render(<ObserverPanel sessionId={SESSION} nowMs={3_000} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it("passes accessibility scan in blocker-found state", async () => {
    const { axe } = await import("vitest-axe");
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: ["f1", "f2"] });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it("passes accessibility scan in degraded state", async () => {
    const { axe } = await import("vitest-axe");
    seedGroup();
    act(() => {
      useStore.getState().setGroupStatus(GROUP.sessionGroupId, "degraded", { deadRole: "observer" });
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} onRespawnHalf={() => Promise.resolve()} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it("passes accessibility scan in collapsed rail", async () => {
    const { axe } = await import("vitest-axe");
    seedGroup();
    seedCheckpoint();
    seedReview({ stopIds: ["f1"] });
    act(() => {
      useStore.getState().setObserverPanelOpen(SESSION, false);
    });
    const { container } = render(<ObserverPanel sessionId={SESSION} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

// FIX-AP-4: an incomplete STOP-hold restore pauses auto-proceed with no
// finding to show. The panel must surface the store's gap list (filled by the
// findings bootstrap) and route "Ignore this file" to the slice action for
// THIS group; with no gaps nothing extra renders.
describe("ObserverPanel — auto-proceed restore gaps (FIX-AP-4)", () => {
  const gap = {
    gap: "review_unparseable:phase-3-claude-observer.md",
    reason: "review file is not a valid review for this pair (unparseable or legacy format)",
    file: "phase-3-claude-observer.md",
    fingerprint: "0".repeat(64),
  };

  it("shows no notice without gaps", () => {
    seedGroup();
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.queryByTestId("auto-proceed-restore-notice")).toBeNull();
  });

  it("shows the notice, ignores a file for this group, and passes axe accessibility scan", async () => {
    seedGroup();
    const ignore = vi.fn();
    const original = useStore.getState().ignoreRestoreGap;
    act(() => {
      useStore.getState().setAutoProceedRestoreGaps(GROUP.sessionGroupId, [gap]);
      useStore.setState({ ignoreRestoreGap: ignore });
    });
    try {
      const { container } = render(<ObserverPanel sessionId={SESSION} />);
      expect(screen.getByText("Auto-proceed paused: restore incomplete")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Ignore phase-3-claude-observer\.md/ }));
      expect(ignore).toHaveBeenCalledWith(GROUP.sessionGroupId, gap);
      const { axe } = await import("vitest-axe");
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      useStore.setState({ ignoreRestoreGap: original });
    }
  });
});

// Council budget guard: when the server paused the pair because it crossed
// its token budget, the panel says why and offers Continue for THIS group.
// A pair under budget shows nothing extra.
describe("ObserverPanel — council budget guard", () => {
  const budget = (exceeded: boolean) => ({
    sessionGroupId: GROUP.sessionGroupId, limitTokens: 20_000_000, limitSource: "env" as const,
    spentTokens: exceeded ? 20_100_000 : 1_000, exceeded,
    byRole: {
      orchestrator: { inputTokens: 100, outputTokens: 2_000_000, cacheCreationTokens: 10_000_000, cacheReadTokens: 500_000_000, turns: 200 },
      observer: { inputTokens: 6_000_000, outputTokens: 2_099_900, cacheCreationTokens: 0, cacheReadTokens: 90_000_000, turns: 150 },
    },
  });

  it("shows nothing while the pair is under budget", () => {
    seedGroup();
    act(() => { useStore.getState().setCouncilBudget(budget(false)); });
    render(<ObserverPanel sessionId={SESSION} />);
    expect(screen.queryByTestId("council-budget-notice")).toBeNull();
  });

  it("shows the pause, continues this group, and passes axe accessibility scan", async () => {
    seedGroup();
    const cont = vi.fn(async () => {});
    const original = useStore.getState().continueCouncilBudget;
    act(() => {
      useStore.getState().setCouncilBudget(budget(true));
      useStore.setState({ continueCouncilBudget: cont });
    });
    try {
      const { container } = render(<ObserverPanel sessionId={SESSION} />);
      expect(screen.getByText("Pair paused: token budget reached")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
      expect(cont).toHaveBeenCalledWith(GROUP.sessionGroupId);
      const { axe } = await import("vitest-axe");
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      useStore.setState({ continueCouncilBudget: original });
    }
  });
});
