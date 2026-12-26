// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

vi.mock("../api.js", () => ({
  api: {
    relaunchSession: vi.fn().mockResolvedValue({ ok: true }),
  },
}));

vi.mock("../ws.js", () => ({
  sendToSession: vi.fn(),
}));

interface MockStoreState {
  currentSessionId: string | null;
  cliConnected: Map<string, boolean>;
  cliFailures: Map<string, unknown>;
  connectionStatus: Map<string, string>;
  toolProgress: Map<string, Map<string, { toolName: string }>>;
  cliReconnecting: Map<string, boolean>;
  sessionStatus: Map<string, "idle" | "running" | "compacting" | null>;
  pendingPermissions: Map<string, Map<string, unknown>>;
  pendingCodexModelSwitches: Map<string, { requestedModel: string; requestedAt: number }>;
  sessionNames: Map<string, string>;
  sidebarOpen: boolean;
  setSidebarOpen: ReturnType<typeof vi.fn>;
  taskPanelOpen: boolean;
  setTaskPanelOpen: ReturnType<typeof vi.fn>;
  activeTab: "chat" | "diff";
  setActiveTab: ReturnType<typeof vi.fn>;
  markChatTabReentry: ReturnType<typeof vi.fn>;
  sessions: Map<string, { model?: string; cwd?: string; is_containerized?: boolean; permissionMode?: string }>;
  sdkSessions: { sessionId: string; cwd?: string; containerId?: string; model?: string; backendType?: string; skillExposure?: { status: "on" | "off" | "unavailable"; reason?: string } }[];
  gitChangedFilesCount: Map<string, number>;
  // Council Mode slice: TopBar reads `groupBySessionId` + `groups` to
  // render ProviderBadges when the active session is in a group.
  groupBySessionId: Map<string, string>;
  groups: Map<string, { pairing: string; status: string; observerSessionId: string; observerReviewing?: boolean; lastCheckpointAt?: number; lastPhase?: string }>;
}

let storeState: MockStoreState;

function resetStore(overrides: Partial<MockStoreState> = {}) {
  storeState = {
    currentSessionId: "s1",
    cliConnected: new Map([["s1", true]]),
    cliReconnecting: new Map(),
    cliFailures: new Map(),
    connectionStatus: new Map(),
    toolProgress: new Map(),
    sessionStatus: new Map([["s1", "idle"]]),
    pendingPermissions: new Map(),
    pendingCodexModelSwitches: new Map(),
    sessionNames: new Map(),
    sidebarOpen: true,
    setSidebarOpen: vi.fn(),
    taskPanelOpen: false,
    setTaskPanelOpen: vi.fn(),
    activeTab: "chat",
    setActiveTab: vi.fn(),
    markChatTabReentry: vi.fn(),
    sessions: new Map([["s1", { cwd: "/repo" }]]),
    sdkSessions: [],
    gitChangedFilesCount: new Map(),
    groupBySessionId: new Map(),
    groups: new Map(),
    ...overrides,
  };
}

vi.mock("../store.js", () => ({
  useStore: Object.assign(
    (selector: (s: MockStoreState) => unknown) => selector(storeState),
    {
      getState: () => ({ ...storeState, setSdkSessions: vi.fn() }),
    },
  ),
}));

import { TopBar } from "./TopBar.js";

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  window.localStorage.clear();
});

describe("TopBar", () => {
  it("shows diff badge count only for files within cwd", () => {
    // gitChangedFilesCount is set by DiffPanel after filtering to cwd scope
    resetStore({
      gitChangedFilesCount: new Map([["s1", 2]]),
    });

    render(<TopBar />);
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.queryByText("3")).not.toBeInTheDocument();
  });

  it("uses theme-safe classes for the diff badge in dark mode", () => {
    resetStore({
      gitChangedFilesCount: new Map([["s1", 1]]),
    });
    render(<TopBar />);
    const badge = screen.getByText("1");
    // Badge uses amber Tailwind utilities, not semantic cc-warning token.
    expect(badge.className).toContain("bg-amber-100");
    expect(badge.className).toContain("dark:bg-amber-900/60");
    expect(badge.className).not.toContain("bg-cc-warning");
  });

  // PLAN Task 7: a session that wanted the UI/UX toolkit but could not get it
  // is labelled in the TopBar; a session that has it (or turned it off) is not.
  it("labels the current session 'Toolkit unavailable' only when its exposure says so", () => {
    resetStore({ sdkSessions: [{ sessionId: "s1", skillExposure: { status: "unavailable", reason: "container sessions do not receive the toolkit yet" } }] });
    const { unmount } = render(<TopBar />);
    expect(screen.getByTestId("toolkit-status-pill")).toHaveTextContent("Toolkit unavailable");
    unmount();
    resetStore({ sdkSessions: [{ sessionId: "s1", skillExposure: { status: "on" } }] });
    render(<TopBar />);
    expect(screen.queryByTestId("toolkit-status-pill")).toBeNull();
  });

  it("hides diff badge when no changed files", () => {
    // gitChangedFilesCount not set (or 0) → no badge
    render(<TopBar />);
    expect(screen.queryByText("1")).not.toBeInTheDocument();
  });

  it("marks chat tab reentry when switching back to the session tab", () => {
    resetStore({
      activeTab: "diff",
    });
    render(<TopBar />);

    fireEvent.click(screen.getByRole("button", { name: "Session tab" }));
    expect(storeState.markChatTabReentry).toHaveBeenCalledWith("s1");
    expect(storeState.setActiveTab).toHaveBeenCalledWith("chat");
  });

  it("cycles to the next workspace tab on Cmd/Ctrl+J", () => {
    render(<TopBar />);

    fireEvent.keyDown(window, { key: "j", metaKey: true });
    expect(storeState.setActiveTab).toHaveBeenCalledWith("diff");
  });

  it("marks the active tab with a primary underline indicator", () => {
    // Flat underline tabs: the active tab gets border-cc-primary, inactive tabs get border-transparent.
    resetStore({ activeTab: "diff" });
    render(<TopBar />);

    const diffTab = screen.getByRole("button", { name: "Diffs tab" });
    const chatTab = screen.getByRole("button", { name: "Session tab" });

    expect(diffTab.className).toContain("border-cc-primary");
    expect(diffTab.className).toContain("text-cc-fg");
    expect(chatTab.className).toContain("border-transparent");
    expect(chatTab.className).toContain("text-cc-muted");
  });

  it("tab buttons have accessible names", () => {
    render(<TopBar />);
    expect(screen.getByRole("button", { name: "Session tab" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Diffs tab" })).toBeInTheDocument();
  });

  it("cycles from diff to chat on Cmd+J", () => {
    resetStore({ activeTab: "diff" });
    render(<TopBar />);

    fireEvent.keyDown(window, { key: "j", metaKey: true });
    expect(storeState.setActiveTab).toHaveBeenCalledWith("chat");
  });

  it("exposes a stable data-testid='topbar' anchor for layout regression guards", () => {
    // council-pair-layout-stability spec: the regression tests + agent-browser
    // discovery script select the TopBar via [data-testid="topbar"] to assert
    // getBoundingClientRect().top === 0. Renaming/removing this attribute would
    // silently blind that guard, so it is pinned here.
    const { container } = render(<TopBar />);
    const header = container.querySelector('[data-testid="topbar"]');
    expect(header).not.toBeNull();
    expect(header?.tagName).toBe("HEADER");
  });

  it("passes axe accessibility checks", async () => {
    const { axe } = await import("vitest-axe");
    resetStore();
    const { container } = render(<TopBar />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe("Session activity", () => {
  // Keep the header consistent with the panel after the wake deadline.
  it("reports stalled reviews instead of indefinite activity", () => {
    storeState.groupBySessionId.set("s1", "group");
    storeState.groups.set("group", {
      pairing: "claude+codex", status: "active", observerSessionId: "review",
      observerReviewing: true, lastCheckpointAt: Date.now() - 310_000, lastPhase: "review",
    });
    render(<TopBar />);
    expect(screen.getByText("Reviewer · codex · stalled")).toBeInTheDocument();
  });

  // Review activity is confirmed by the server, not inferred from a running agent.
  it("shows model, active tool and reviewer with accessible keyboard context", async () => {
    const { axe } = await import("vitest-axe");
    storeState.sessions.set("s1", { model: "Claude Sonnet" });
    storeState.sessions.set("review", { model: "Codex" });
    storeState.sessionStatus.set("s1", "running");
    storeState.toolProgress.set("s1", new Map([["tool", { toolName: "Read" }]]));
    storeState.groupBySessionId.set("s1", "group");
    storeState.groups.set("group", {
      pairing: "claude+codex", status: "active", observerSessionId: "review", observerReviewing: true, lastCheckpointAt: Date.now(), lastPhase: "review",
    });
    const { container } = render(<TopBar />);
    const line = screen.getByRole("group", { name: "Session activity" });
    expect(line).toHaveAttribute("tabindex", "0");
    expect(line).toHaveTextContent("Claude Sonnet");
    expect(line).toHaveTextContent("Tool · Read");
    expect(line).toHaveTextContent("Reviewer · Codex · reviewing");
    expect(screen.getByRole("status")).toHaveTextContent("Running");
    expect(screen.getByRole("button", { name: "Session tab" })).toHaveAttribute("aria-pressed", "true");
    expect(await axe(container)).toHaveNoViolations();
  });

  // Failure wins even when the last socket event said running and a restart is pending.
  it("drops stale tool labels until both transports recover", () => {
    storeState.sdkSessions = [{ sessionId: "s1", model: "Codex", backendType: "codex" }];
    storeState.cliFailures.set("s1", {});
    storeState.connectionStatus.set("s1", "disconnected");
    storeState.cliReconnecting.set("s1", true);
    storeState.sessionStatus.set("s1", "running");
    storeState.toolProgress.set("s1", new Map([["tool", { toolName: "Read" }]]));
    const { rerender } = render(<TopBar />);
    expect(screen.getByText("Codex CLI")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("CLI failed");
    expect(screen.queryByText("Tool · Read")).toBeNull();
    storeState.cliFailures.clear();
    rerender(<TopBar />);
    expect(screen.getByRole("status")).toHaveTextContent("Disconnected");
    storeState.connectionStatus.set("s1", "connected");
    rerender(<TopBar />);
    expect(screen.getByRole("status")).toHaveTextContent("Restarting");
    storeState.cliReconnecting.clear();
    rerender(<TopBar />);
    expect(screen.getByText("Tool · Read")).toBeInTheDocument();
    expect(screen.getByText("Codex")).toBeInTheDocument();
  });
});
