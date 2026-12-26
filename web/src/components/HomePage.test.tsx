import { useDraftStore } from "../store/drafts.js";
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";

// Polyfill scrollIntoView for jsdom
Element.prototype.scrollIntoView = vi.fn();

const { mockApi, createSessionStreamMock, mockStoreState, mockStoreGetState } = vi.hoisted(() => ({
  mockApi: {
    getHome: vi.fn(),
    listEnvs: vi.fn(),
    getBackends: vi.fn(),
    getLocalStatus: vi.fn(),
    localRequest: vi.fn(),
    getSettings: vi.fn(),
    discoverClaudeSessions: vi.fn(),
    listSessions: vi.fn(),
    getRepoInfo: vi.fn(),
    listBranches: vi.fn(),
    getLinearProjectMapping: vi.fn(),
    getLinearProjectIssues: vi.fn(),
    searchLinearIssues: vi.fn(),
    gitFetch: vi.fn(),
    getBackendModels: vi.fn(),
    getImageStatus: vi.fn(),
    pullImage: vi.fn(),
    gitPull: vi.fn(),
    linkLinearIssue: vi.fn(),
    transitionLinearIssue: vi.fn(),
    listPrompts: vi.fn(),
    listLinearConnections: vi.fn(),
    listSandboxes: vi.fn(),
    getIsolationPreview: vi.fn(),
  },
  createSessionStreamMock: vi.fn(),
  mockStoreState: {
    setCurrentSession: vi.fn(),
    currentSessionId: null as string | null,
    // PLAN-aura-dynamic-model-list Task 10 — HomePage subscribes to
    // settings-slice's dynamic model cache and dispatches the load action
    // on mount. Tests don't exercise the lifecycle so the mock holds the
    // idle shape — selectors return `undefined` (silent fallback to
    // static models).
    dynamicBackendModels: {} as { claude?: unknown; codex?: unknown },
    dynamicBackendModelsStatus: { claude: "idle", codex: "idle" } as {
      claude: string;
      codex: string;
    },
    loadBackendModels: vi.fn(async () => undefined),
  },
  mockStoreGetState: vi.fn(() => ({
    dynamicBackendModels: {} as { claude?: unknown; codex?: unknown },
  })),
}));

vi.mock("../api.js", () => ({
  api: mockApi,
  createSessionStream: createSessionStreamMock,
}));

vi.mock("../store.js", () => {
  const useStore = ((selector: (s: typeof mockStoreState) => unknown) => selector(mockStoreState)) as unknown as {
    (selector: (s: typeof mockStoreState) => unknown): unknown;
    getState: () => unknown;
  };
  useStore.getState = () => mockStoreGetState();
  return { useStore };
});

vi.mock("../ws.js", () => ({
  connectSession: vi.fn(),
  createClientMessageId: vi.fn(() => "test-client-msg-id"),
  waitForConnection: vi.fn().mockResolvedValue(undefined),
  sendToSession: vi.fn(),
  disconnectSession: vi.fn(),
}));

vi.mock("./EnvManager.js", () => ({
  EnvManager: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="env-manager">
      <button onClick={onClose}>Close Env Manager</button>
    </div>
  ),
}));
vi.mock("./FolderPicker.js", () => ({
  FolderPicker: ({ onSelect, onClose }: { onSelect: (p: string, opts?: { repoUrl?: string }) => void; onClose: () => void }) => (
    <div data-testid="folder-picker">
      <button onClick={() => onSelect("/new-project")}>Select Folder</button>
      <button onClick={() => onSelect("/root/new-repo", { repoUrl: "https://github.com/o/new-repo" })}>Select And Clone</button>
      <button onClick={onClose}>Close Picker</button>
    </div>
  ),
}));
vi.mock("./LinearLogo.js", () => ({ LinearLogo: () => <span>Linear</span> }));
vi.mock("../utils/routing.js", () => ({
  navigateToSession: vi.fn(),
}));

import { HomePage } from "./HomePage.js";
import { CLAUDE_MODELS } from "../utils/backends.js";

// Source of truth for default model labels — keeps tests in sync with the
// CLAUDE_MODELS list when models are bumped (e.g. Opus 4.6 → 4.7), so we never
// have to chase string literals across the test file again.
const DEFAULT_MODEL_LABEL = CLAUDE_MODELS[0].label;
const SECOND_MODEL_LABEL = CLAUDE_MODELS[1].label;
const THIRD_MODEL_LABEL = CLAUDE_MODELS[2].label;

/** Helper to build a default store mock with overridable fields. */
function buildStoreMock(overrides: Record<string, unknown> = {}) {
  return {
    clearCreation: vi.fn(),
    setSessionCreating: vi.fn(),
    addCreationProgress: vi.fn(),
    sdkSessions: [],
    setSdkSessions: vi.fn(),
    sessionNames: new Map(),
    setSessionName: vi.fn(),
    setPreviousPermissionMode: vi.fn(),
    appendMessage: vi.fn(),
    setLinkedLinearIssue: vi.fn(),
    setCreationError: vi.fn(),
    clearCreationError: vi.fn(),
    // PLAN-aura-dynamic-model-list Task 10 — switchBackend reads this
    // via useStore.getState() to compute the new-backend default model.
    // Empty map means no dynamic list → fall back to static defaults.
    dynamicBackendModels: {} as { claude?: unknown; codex?: unknown },
    ...overrides,
  };
}

describe("HomePage", () => {
  beforeEach(() => {
  useDraftStore.getState().reset();
    vi.clearAllMocks();
    window.localStorage.clear();
    mockStoreGetState.mockReturnValue(buildStoreMock());

    mockApi.getHome.mockResolvedValue({ home: "/home/ubuntu", cwd: "/repo" });
    mockApi.listEnvs.mockResolvedValue([]);
    mockApi.getBackends.mockResolvedValue([{ id: "claude", name: "Claude", available: true }]);
    mockApi.getSettings.mockResolvedValue({ linearApiKeyConfigured: true });
    mockApi.getRepoInfo.mockResolvedValue({
      repoRoot: "/repo",
      repoName: "repo",
      currentBranch: "main",
      defaultBranch: "main",
      isWorktree: false,
    });
    mockApi.listBranches.mockResolvedValue([
      { name: "main", isCurrent: true, isRemote: false, worktreePath: null, ahead: 0, behind: 0 },
    ]);
    mockApi.listSessions.mockResolvedValue([]);
    mockApi.discoverClaudeSessions.mockResolvedValue({ sessions: [] });
    mockApi.getLinearProjectMapping.mockResolvedValue({
      mapping: { repoRoot: "/repo", projectId: "proj-1", projectName: "Platform", updatedAt: Date.now() },
    });
    mockApi.getLinearProjectIssues.mockResolvedValue({
      issues: [
        {
          id: "issue-1",
          identifier: "THE-147",
          title: "Associer un ticket Linear",
          description: "",
          url: "https://linear.app/the/issue/THE-147",
          branchName: "the-147-associer-un-ticket-linear",
          priorityLabel: "Medium",
          stateName: "Backlog",
          stateType: "unstarted",
          teamName: "The",
          teamKey: "THE",
          teamId: "team-1",
        },
      ],
    });
    mockApi.searchLinearIssues.mockResolvedValue({ issues: [] });
    mockApi.gitFetch.mockResolvedValue({ ok: true });
    mockApi.listPrompts.mockResolvedValue([]);
    mockApi.listLinearConnections.mockResolvedValue({ connections: [] });
    mockApi.listSandboxes.mockResolvedValue([]);
    mockApi.getImageStatus.mockResolvedValue({ status: "idle" });
    mockApi.pullImage.mockResolvedValue({ ok: true });
    // Default: nobody else works in /repo → no isolation choice shown.
    mockApi.getIsolationPreview.mockResolvedValue({
      isGitRepo: true, repoRoot: "/repo", liveSessions: [], recommended: "shared",
      worktreesBaseDir: "/home/ubuntu/.companion/worktrees", warnings: [], repoServiceUnits: [],
    });
  });

  // ── Worktree isolation (another live session already uses this tree) ──
  describe("worktree isolation choice", () => {
    const busyPreview = {
      isGitRepo: true, repoRoot: "/repo",
      liveSessions: [{ sessionId: "other-1", name: "Deploy fix", backendType: "codex" }],
      recommended: "isolate", worktreesBaseDir: "/home/ubuntu/.companion/worktrees",
      warnings: [], repoServiceUnits: [],
    };

    async function sendPrompt() {
      createSessionStreamMock.mockResolvedValue({ sessionId: "new-session", state: "starting", cwd: "/repo" });
      const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
      fireEvent.change(textarea, { target: { value: "Build a feature" } });
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
      await waitFor(() => expect(createSessionStreamMock).toHaveBeenCalled());
    }

    it("lone session in the repo: no choice shown, server default (auto) sent", async () => {
      render(<HomePage />);
      await waitFor(() => expect(mockApi.getIsolationPreview).toHaveBeenCalledWith("/repo"));
      expect(screen.queryByTestId("worktree-isolation-choice")).not.toBeInTheDocument();
      await sendPrompt();
      expect(createSessionStreamMock).toHaveBeenCalledWith(
        expect.objectContaining({ isolation: "auto" }),
        expect.any(Function),
      );
    });

    it("live sibling: isolated worktree is the default and sends auto", async () => {
      mockApi.getIsolationPreview.mockResolvedValue(busyPreview);
      render(<HomePage />);
      const isolated = await screen.findByRole("radio", { name: /isolated worktree/i });
      expect(isolated).toBeChecked();
      await sendPrompt();
      expect(createSessionStreamMock).toHaveBeenCalledWith(
        expect.objectContaining({ isolation: "auto" }),
        expect.any(Function),
      );
    });

    it("opting out ('work in the same tree') sends isolation=shared", async () => {
      mockApi.getIsolationPreview.mockResolvedValue(busyPreview);
      render(<HomePage />);
      fireEvent.click(await screen.findByRole("radio", { name: /work in the same tree/i }));
      await sendPrompt();
      expect(createSessionStreamMock).toHaveBeenCalledWith(
        expect.objectContaining({ isolation: "shared" }),
        expect.any(Function),
      );
    });
  });

  it("auto-sets branch from selected mapped Linear issue", async () => {
    // Regression guard: selecting an issue from the mapped project list must
    // update the branch picker to Linear's recommended branch.
    render(<HomePage />);

    const issueTitle = await screen.findByText(/THE-147/i);
    const issueButton = issueTitle.closest("button");
    expect(issueButton).toBeInTheDocument();
    if (!issueButton) throw new Error("Issue button not found");
    fireEvent.click(issueButton);

    await waitFor(() => {
      expect(screen.getByText("the-147-associer-un-ticket-linear")).toBeInTheDocument();
    });
  });

  // The home surface switches in place. Leaving restores the CLI choice and its focus target.
  it("opens opted-in local chat inline and respects a later provider choice", async () => {
    mockApi.getLocalStatus.mockResolvedValueOnce({enabled:true});
    mockApi.localRequest.mockResolvedValueOnce(Response.json({available:false,models:[],host:"loopback"}))
      .mockResolvedValueOnce(Response.json([]));
    render(<HomePage />);
    expect(await screen.findByTestId("local-workspace")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByPlaceholderText("Fix a bug, build a feature, refactor code...")).toBeNull();
    expect(screen.getByRole("button", {name: "Local · Free"})).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await screen.findByRole("button", { name: "Claude" }));
    await waitFor(() => expect(screen.getByRole("button", {name: "Claude"})).toHaveFocus());
    expect(screen.getByRole("button", {name: "Local · Free"})).toHaveAttribute("aria-pressed", "false");
    expect(createSessionStreamMock).not.toHaveBeenCalled();
  });

  // Finishing onboarding must update an already mounted HomePage, including a stale Claude preference.
  it("follows a Codex sign-in and shows only the selected provider state", async () => {
    const { chooseProvider } = await import("../home-provider.js");
    mockApi.getBackends.mockResolvedValue([
      {id:"claude",name:"Claude",available:true,authState:"expired"},
      {id:"codex",name:"Codex",available:true,authState:"authorized"},
    ]);
    render(<HomePage />);
    await screen.findByText("Claude token expired");
    act(() => chooseProvider("codex"));
    expect(screen.getByRole("button",{name:"Codex"})).toHaveAttribute("aria-pressed","true");
    expect(screen.queryByText("Claude token expired")).toBeNull();
    expect(screen.getByRole("group", {name: "Provider"}).querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    expect(screen.getByText(/Codex · Credentials detected · access unverified/)).toBeInTheDocument();
  });

  // Local setup stays reachable without a cloud CLI or provider account.
  it("offers a local workspace even when no cloud backend is installed", async () => {
    mockApi.getBackends.mockResolvedValue([]);
    render(<HomePage />);
    expect(await screen.findByRole("button", { name: "Local · Free" })).toBeEnabled();
    expect(createSessionStreamMock).not.toHaveBeenCalled();
  });

  it("passes axe accessibility checks", async () => {
    const { axe } = await import("vitest-axe");
    const { container } = render(<HomePage />);
    // Wait for async effects to settle (backends, settings, etc.)
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...")).toBeInTheDocument();
    });
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it("opens a branched session immediately from row action", async () => {
    createSessionStreamMock.mockResolvedValue({
      sessionId: "session-123",
      state: "starting",
      cwd: "/repo",
    });
    mockApi.discoverClaudeSessions.mockResolvedValue({
      sessions: [
        {
          sessionId: "prior-session-123",
          cwd: "/repo",
          gitBranch: "main",
          slug: "prior-session",
          lastActivityAt: Date.now() - 60_000,
          sourceFile: "/Users/skolte/.claude/projects/-Users-skolte-repo/prior-session-123.jsonl",
        },
      ],
    });

    render(<HomePage />);

    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));
    fireEvent.click(await screen.findByRole("button", { name: /continue and open prior-session/i }));

    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalled();
    });

    expect(createSessionStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        resumeSessionAt: "prior-session-123",
        forkSession: false,
      }),
      expect.any(Function),
    );
  });

  it("detects external Claude sessions and supports row actions", async () => {
    createSessionStreamMock.mockResolvedValue({
      sessionId: "session-456",
      state: "starting",
      cwd: "/repo",
    });
    mockApi.discoverClaudeSessions.mockResolvedValue({
      sessions: [
        {
          sessionId: "ac5b80ba-2927-4f20-84c2-6bbaf9afdeb3",
          cwd: "/external-repo",
          gitBranch: "main",
          slug: "snazzy-baking-tarjan",
          lastActivityAt: 2000,
          sourceFile: "/Users/skolte/.claude/projects/-Users-skolte-Github-Private-companion/ac5b80ba-2927-4f20-84c2-6bbaf9afdeb3.jsonl",
        },
      ],
    });

    render(<HomePage />);

    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));
    fireEvent.click(await screen.findByRole("button", { name: /fork and open snazzy-baking-tarjan/i }));

    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalled();
    });

    expect(createSessionStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/external-repo",
        resumeSessionAt: "ac5b80ba-2927-4f20-84c2-6bbaf9afdeb3",
        forkSession: true,
      }),
      expect.any(Function),
    );
  });

  it("shows recent sessions by default and can load older sessions", async () => {
    const now = Date.now();
    const olderSessions = Array.from({ length: 15 }, (_, index) => ({
      sessionId: `old-${index}`,
      cwd: `/repo-old-${index}`,
      gitBranch: "main",
      slug: `old-${index}`,
      lastActivityAt: now - (20 * 24 * 60 * 60 * 1000) - index * 1_000,
      sourceFile: `/Users/skolte/.claude/projects/-Users-skolte-old/old-${index}.jsonl`,
    }));
    mockApi.discoverClaudeSessions.mockResolvedValue({
      sessions: [
        {
          sessionId: "recent-1",
          cwd: "/repo",
          gitBranch: "main",
          slug: "recent-1",
          lastActivityAt: now - 60_000,
          sourceFile: "/Users/skolte/.claude/projects/-Users-skolte-repo/recent-1.jsonl",
        },
        ...olderSessions,
      ],
    });

    render(<HomePage />);

    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));

    await screen.findByText(/showing 1 of 1 recent claude session/i);
    const includeOlder = screen.getByRole("button", { name: /include older \(15\)/i });
    fireEvent.click(includeOlder);

    await screen.findByText(/showing 12 of 16 detected claude sessions/i);
    const loadMore = screen.getByRole("button", { name: /load more \(4 remaining\)/i });
    fireEvent.click(loadMore);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /load more/i })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /fork and open old-14/i })).toBeInTheDocument();
  });

  it("filters session table with search", async () => {
    const now = Date.now();
    mockApi.discoverClaudeSessions.mockResolvedValue({
      sessions: [
        {
          sessionId: "one",
          cwd: "/repo-a",
          gitBranch: "main",
          slug: "alpha",
          lastActivityAt: now - 30_000,
          sourceFile: "/Users/skolte/.claude/projects/a/one.jsonl",
        },
        {
          sessionId: "two",
          cwd: "/repo-b",
          gitBranch: "feature/auth",
          slug: "beta",
          lastActivityAt: now - 40_000,
          sourceFile: "/Users/skolte/.claude/projects/b/two.jsonl",
        },
      ],
    });

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));

    const search = await screen.findByPlaceholderText("Search sessions, branch, folder, or ID");
    fireEvent.change(search, { target: { value: "auth" } });

    await screen.findByText(/showing 1 of 1 matching claude session/i);
    expect(screen.getByRole("button", { name: /fork and open beta/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /fork and open alpha/i })).not.toBeInTheDocument();
  });

  // ─── Basic rendering tests ──────────────────────────────────────────────────

  it("renders the title, logo, textarea, and send button", async () => {
    // Verifies the core UI elements appear after initial load.
    render(<HomePage />);

    // Title
    expect(screen.getByText("Aura Companion")).toBeInTheDocument();

    // Logo image (the claude logo is the default)
    const logo = screen.getByAltText("Aura Companion");
    expect(logo).toBeInTheDocument();
    expect(logo).toHaveAttribute("src", "/logo.svg");

    // Textarea
    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    expect(textarea).toBeInTheDocument();

    // Send button (disabled by default since textarea is empty)
    const sendButton = screen.getByTitle("Send message");
    expect(sendButton).toBeInTheDocument();
    expect(sendButton).toBeDisabled();
  });

  it("enables send button only when textarea has text", async () => {
    // The send button should be disabled when the textarea is empty,
    // and enabled once the user types a non-whitespace message.
    render(<HomePage />);

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    const sendButton = screen.getByTitle("Send message");

    // Initially disabled
    expect(sendButton).toBeDisabled();

    // Typing whitespace-only should keep it disabled
    fireEvent.change(textarea, { target: { value: "   " } });
    expect(sendButton).toBeDisabled();

    // Typing real text should enable it
    fireEvent.change(textarea, { target: { value: "Fix the bug" } });
    expect(sendButton).not.toBeDisabled();
  });

  // ─── Model dropdown interaction ─────────────────────────────────────────────

  // ─── Saved model preference on first render (minor #4) ───────────────────

  it("starts on the saved anthropicModel preference, not the static default", async () => {
    // Before: the initial state used getDefaultModel() and the sticky
    // preference only applied after toggling the backend. Now the first
    // render already reflects the user's saved choice.
    (mockStoreState as Record<string, unknown>).anthropicModel = "claude-sonnet-4-6";
    mockStoreGetState.mockReturnValue(buildStoreMock({ anthropicModel: "claude-sonnet-4-6" }));
    try {
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
      expect(screen.getByText(SECOND_MODEL_LABEL)).toBeInTheDocument();
      expect(screen.queryByText(DEFAULT_MODEL_LABEL)).not.toBeInTheDocument();
    } finally {
      delete (mockStoreState as Record<string, unknown>).anthropicModel;
    }
  });

  it("applies a preference that hydrates AFTER mount, unless the user already picked a model", async () => {
    // Settings hydrate asynchronously: the preference can arrive after the
    // first render. It must be applied then — but never override a model the
    // user explicitly chose in the meantime.
    const { rerender } = render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    expect(screen.getByText(DEFAULT_MODEL_LABEL)).toBeInTheDocument();

    (mockStoreState as Record<string, unknown>).anthropicModel = "claude-sonnet-4-6";
    try {
      rerender(<HomePage />);
      await waitFor(() => expect(screen.getByText(SECOND_MODEL_LABEL)).toBeInTheDocument());

      // User picks Haiku; a later preference update must not clobber it.
      fireEvent.click(screen.getByText(SECOND_MODEL_LABEL));
      fireEvent.click(screen.getByText(THIRD_MODEL_LABEL));
      (mockStoreState as Record<string, unknown>).anthropicModel = "claude-opus-4-8";
      rerender(<HomePage />);
      expect(screen.getByText(THIRD_MODEL_LABEL)).toBeInTheDocument();
    } finally {
      delete (mockStoreState as Record<string, unknown>).anthropicModel;
    }
  });

  it("new-session model dropdown: disables retired/blocked models and hints untested ones", async () => {
    // Same honesty as the in-session switcher: a model the server marks
    // blocked (e.g. via the broken-model table) can't be picked for a new
    // session, and registry-unknown models say "Untested".
    mockStoreState.dynamicBackendModels = {
      claude: [
        { value: "claude-opus-5", label: "Opus 5", icon: "", untested: true },
        { value: "claude-opus-4-8", label: "Opus 4.8", icon: "" },
        { value: "claude-opus-4-7", label: "Opus 4.7", icon: "", status: "blocked", replacement: "claude-opus-4-8" },
      ],
    };
    try {
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
      fireEvent.click(screen.getByText("Opus 4.8"));
      const blocked = screen.getByRole("button", { name: /Opus 4\.7/ });
      expect(blocked).toBeDisabled();
      expect(blocked).toHaveAttribute("title", expect.stringMatching(/blocked/i));
      const untested = screen.getByRole("button", { name: /Opus 5/ });
      expect(within(untested).getByText("Untested")).toBeInTheDocument();
      expect(untested).not.toBeDisabled();
    } finally {
      mockStoreState.dynamicBackendModels = {};
    }
  });

  it("new-session model dropdown: caps its height, scrolls, and brings the selected row into view", async () => {
    // Owner bug 2026-10-18: the dynamic Claude list grew to 14 rows. The
    // dropdown opens upward with no height cap, so on a short viewport its
    // first rows (Opus 5.5, Opus 5) were pushed above the screen edge where
    // nothing could scroll to them — the owner "didn't see Opus 5.5" even
    // though the server listed it first. The list must be capped relative to
    // the viewport and scrollable (like ModelSwitcher), and the selected row
    // must be nudged into view on open so a bottom-of-list choice such as
    // Fable 5.1 isn't hidden below the cap either.
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    const fourteen = [
      "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7",
      "claude-opus-4-6", "claude-opus-4-5-20251101", "claude-sonnet-5-5", "claude-sonnet-5",
      "claude-sonnet-4-6", "claude-sonnet-4-5-20250929", "claude-haiku-5-5",
      "claude-haiku-4-5-20251001", "claude-fable-5-1", "claude-fable-5",
    ].map((value) => ({ value, label: value, icon: "" }));
    mockStoreState.dynamicBackendModels = { claude: fourteen };
    (mockStoreState as Record<string, unknown>).anthropicModel = "claude-fable-5-1";
    mockStoreGetState.mockReturnValue(buildStoreMock({ anthropicModel: "claude-fable-5-1" }));
    try {
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
      fireEvent.click(screen.getByText("claude-fable-5-1"));

      const list = screen.getByTestId("new-session-model-list");
      // Every row is rendered — nothing is filtered out server- or client-side.
      expect(within(list).getAllByRole("button")).toHaveLength(14);
      expect(within(list).getByRole("button", { name: /claude-opus-5-5/ })).toBeInTheDocument();
      // Capped + scrollable. The CSS cap is the static fallback; on open the
      // effect measures the room above the trigger (jsdom: zero rects → the
      // helper returns null and the CSS cap stands, so no inline height here).
      expect(list.className).toMatch(/overflow-y-auto/);
      expect(list.className).toMatch(/max-h-\[24rem\]/);
      expect(list.style.maxHeight).toBe("");
      // Selected row is nudged into view exactly once per open.
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.instances[0]).toHaveAttribute("data-selected", "true");
      expect(scrollIntoView.mock.instances[0]).toHaveTextContent("claude-fable-5-1");
    } finally {
      Element.prototype.scrollIntoView = original;
      mockStoreState.dynamicBackendModels = {};
      delete (mockStoreState as Record<string, unknown>).anthropicModel;
      mockStoreGetState.mockReturnValue(buildStoreMock());
    }
  });

  it("new-session model dropdown: caps the list to the measured room above the trigger", async () => {
    // Owner bug 2026-10-18, second round: even `max-h-[min(24rem,70vh)]`
    // overflowed the page's scroll container (it starts below the top bar),
    // so Opus 5.5 was still clipped on a 525px-tall window. The open effect
    // must set an inline max-height from the trigger's measured position.
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      // Only the picker wrapper reports a position; everything else (incl.
      // any scroll container) sits at the viewport top.
      const top = this.getAttribute("data-testid") === "new-session-model-picker" ? 300 : 0;
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    try {
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
      fireEvent.click(screen.getByText(DEFAULT_MODEL_LABEL));
      const list = screen.getByTestId("new-session-model-list");
      // 300px trigger top − 0 container top − 8px gap
      expect(list.style.maxHeight).toBe("292px");
    } finally {
      spy.mockRestore();
    }
  });

  it("Claude fetch rejected: static fallback offers Opus 5.5 and a retry hint re-fetches", async () => {
    // Owner bug 2026-10-16: a failed /v1/models fetch left the dropdown on a
    // stale static list topping out at Opus 4.8 with no way to recover.
    // Now the fallback lists the fresh models and a hint
    // under the card offers a manual retry.
    mockStoreState.dynamicBackendModelsStatus = { claude: "rejected", codex: "idle" };
    try {
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
      expect(screen.getByText("Список моделей не загрузился — показан базовый.")).toBeInTheDocument();

      fireEvent.click(screen.getByText("Opus 4.8"));
      const opus55 = screen.getByRole("button", { name: /Opus 5\.5/ });
      expect(opus55).not.toBeDisabled();
      // 2026-10-17: Opus 5.5 is registry-verified now — no "Untested" hint;
      // the still-unverified Sonnet 5 keeps it.
      expect(within(opus55).queryByText("Untested")).not.toBeInTheDocument();
      const sonnet5 = screen.getByRole("button", { name: /Sonnet 5/ });
      expect(within(sonnet5).getByText("Untested")).toBeInTheDocument();

      mockStoreState.loadBackendModels.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Обновить" }));
      expect(mockStoreState.loadBackendModels).toHaveBeenCalledWith("claude");
    } finally {
      mockStoreState.dynamicBackendModelsStatus = { claude: "idle", codex: "idle" };
    }
  });

  it("no fallback hint while the Claude model list loads normally", async () => {
    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    expect(screen.queryByText("Список моделей не загрузился — показан базовый.")).not.toBeInTheDocument();
  });

  it("opens and selects from the model dropdown", async () => {
    // Verifies users can open the model picker and change the selected model.
    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // The default model label for claude backend is CLAUDE_MODELS[0]
    const modelButton = screen.getByText(DEFAULT_MODEL_LABEL);
    expect(modelButton).toBeInTheDocument();

    // Open model dropdown
    fireEvent.click(modelButton);

    // Should see model options
    const secondOption = screen.getByText(SECOND_MODEL_LABEL);
    expect(secondOption).toBeInTheDocument();

    // Select the second model
    fireEvent.click(secondOption);

    // Verify dropdown closed and the second model is now shown
    expect(screen.queryByText(THIRD_MODEL_LABEL)).not.toBeInTheDocument(); // dropdown closed
    expect(screen.getByText(SECOND_MODEL_LABEL)).toBeInTheDocument(); // now selected
  });

  // ─── Mode dropdown interaction ──────────────────────────────────────────────

  it("opens and selects from the mode dropdown", async () => {
    // Verifies users can change the permission mode (Agent/Plan).
    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Default mode for claude backend is "Agent"
    const modeButton = screen.getByText("Agent");
    fireEvent.click(modeButton);

    // Select Plan mode
    const planOption = screen.getByText("Plan");
    fireEvent.click(planOption);

    // Plan should now be selected
    expect(screen.getByText("Plan")).toBeInTheDocument();
  });

  // ─── Keyboard shortcuts ─────────────────────────────────────────────────────

  it("cycles permission mode on Shift+Tab", async () => {
    // Shift+Tab should cycle through available modes (Agent -> Plan -> Agent).
    render(<HomePage />);
    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    await waitFor(() => expect(textarea).toBeInTheDocument());

    // Default mode is "Agent" (bypassPermissions)
    expect(screen.getByText("Agent")).toBeInTheDocument();

    // Press Shift+Tab to cycle to next mode (Plan)
    fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });
    expect(screen.getByText("Plan")).toBeInTheDocument();

    // Press Shift+Tab again to cycle back to Agent
    fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });
    expect(screen.getByText("Agent")).toBeInTheDocument();
  });

  it("submits on Enter (without shift) when text is present", async () => {
    // Enter key should trigger session creation when there's text in the textarea.
    createSessionStreamMock.mockResolvedValue({
      sessionId: "new-session",
      state: "starting",
      cwd: "/repo",
    });

    render(<HomePage />);
    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Build a feature" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalled();
    });
  });

  it("does not submit on Shift+Enter", async () => {
    // Shift+Enter should allow newlines without submitting.
    render(<HomePage />);
    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Build a feature" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });

    // Should not have attempted to create a session
    expect(createSessionStreamMock).not.toHaveBeenCalled();
  });

  // ─── Folder picker ──────────────────────────────────────────────────────────

  it("retains text, selected project and attachments across ordinary unmount", async () => {
    const first = render(<HomePage />);
    await screen.findByText("repo");
    fireEvent.click(screen.getByText("repo").closest("button")!);
    fireEvent.click(screen.getByText("Select Folder"));
    fireEvent.change(screen.getByPlaceholderText("Fix a bug, build a feature, refactor code..."), { target: { value: "unfinished task" } });
    const file = new File(["image"], "draft.png", { type: "image/png" });
    await act(async () => { fireEvent.change(first.container.querySelector('input[type="file"]')!, { target: { files: [file] } }); });
    // FileReader completion may exceed the default 1s under full-suite coverage load.
    await screen.findByRole("button", { name: "Remove draft.png" }, { timeout: 5000 });
    first.unmount();
    render(<HomePage />);
    expect(screen.getByRole("button", { name: "Remove draft.png" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...")).toHaveValue("unfinished task");
    expect(await screen.findByText("new-project")).toBeInTheDocument();
  });

  it("keeps a selected folder when the slow server default arrives", async () => {
    // Phone: the picker can finish before the /fs/home request does.
    let resolveHome!: (value: { home: string; cwd: string }) => void;
    mockApi.getHome.mockReturnValueOnce(new Promise((resolve) => { resolveHome = resolve; }));
    render(<HomePage />);
    fireEvent.click(screen.getByText("Select folder").closest("button")!);
    fireEvent.click(screen.getByText("Select Folder"));
    expect(await screen.findByText("new-project")).toBeInTheDocument();
    await act(async () => resolveHome({ home: "/home/ubuntu", cwd: "/default" }));
    expect(screen.getByText("new-project")).toBeInTheDocument();
    expect(screen.queryByText("default")).not.toBeInTheDocument();
  });

  it("opens and uses the folder picker", async () => {
    // Clicking the folder selector should open the FolderPicker component,
    // and closing it should remove it from the DOM.
    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Wait for the cwd to settle from getHome
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });

    // Find and click the folder button — it shows the directory name "repo"
    const folderButton = screen.getByText("repo").closest("button")!;
    fireEvent.click(folderButton);

    // FolderPicker mock should appear
    expect(screen.getByTestId("folder-picker")).toBeInTheDocument();

    // Close the folder picker
    fireEvent.click(screen.getByText("Close Picker"));
    await waitFor(() => {
      expect(screen.queryByTestId("folder-picker")).not.toBeInTheDocument();
    });
  });

  it("sends the picked repo URL with the new session, then forgets it", async () => {
    // The folder picker can return a repo to clone into a folder that doesn't
    // exist on the server yet. HomePage must mark the folder ("clone"), send
    // repoUrl with the create request, and drop it once the session exists so
    // a later session doesn't try to clone again.
    createSessionStreamMock.mockResolvedValue({ sessionId: "new-session", state: "starting", cwd: "/root/new-repo" });
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("repo").closest("button")!);
    fireEvent.click(screen.getByText("Select And Clone"));
    expect(screen.getByText("clone")).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Start" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: "/root/new-repo", repoUrl: "https://github.com/o/new-repo" }),
        expect.any(Function),
      );
    });
    await waitFor(() => {
      expect(screen.queryByText("clone")).not.toBeInTheDocument();
    });
  });

  it("a plain folder pick sends no repo URL", async () => {
    createSessionStreamMock.mockResolvedValue({ sessionId: "new-session", state: "starting", cwd: "/new-project" });
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("repo").closest("button")!);
    fireEvent.click(screen.getByText("Select Folder"));
    expect(screen.queryByText("clone")).not.toBeInTheDocument();

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Start" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    await waitFor(() => expect(createSessionStreamMock).toHaveBeenCalled());
    expect(createSessionStreamMock.mock.calls[0]![0].repoUrl).toBeUndefined();
  });

  // Switching away and back should restore the model without submitting the draft.
  it("remembers a deliberate model choice across provider changes", async () => {
    mockApi.getBackends.mockResolvedValue([
      {id:"claude",name:"Claude",available:true}, {id:"codex",name:"Codex",available:true},
    ]);
    render(<HomePage />);
    const editor = await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(editor,{target:{value:"unfinished"}});
    fireEvent.click(screen.getByText(DEFAULT_MODEL_LABEL));
    fireEvent.click(screen.getByText(SECOND_MODEL_LABEL));
    fireEvent.click(await screen.findByRole("button",{name:"Codex"}));
    fireEvent.click(screen.getByRole("button",{name:"Claude"}));
    expect(screen.getByText(SECOND_MODEL_LABEL)).toBeInTheDocument();
    expect(editor).toHaveValue("unfinished");
  });

  // ─── Backend toggle ─────────────────────────────────────────────────────────

  it("shows backend toggle when multiple backends are available", async () => {
    // When both Claude and Codex backends are available, the toggle should appear
    // and switching should reset model/mode to defaults for the new backend.
    mockApi.getBackends.mockResolvedValue([
      { id: "claude", name: "Claude", available: true },
      { id: "codex", name: "Codex", available: true },
    ]);
    mockApi.getBackendModels.mockResolvedValue([]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Both backends should be visible. findByRole awaits the async getBackends
    // resolution — getByRole here race-flaked when the promise settled after
    // placeholder mount but before the backend-toggle subtree (CI #76802539602).
    const claudeButton = await screen.findByRole("button", { name: "Claude" });
    const codexButton = await screen.findByRole("button", { name: "Codex" });
    expect(claudeButton).toBeInTheDocument();
    expect(codexButton).toBeInTheDocument();

    // Switch to Codex
    fireEvent.click(codexButton);

    // Logo should change to codex
    await waitFor(() => {
      const logo = screen.getByAltText("Aura Companion");
      expect(logo).toHaveAttribute("src", "/logo-codex.svg");
    });

    // The "Branch from session" button should disappear (only for claude)
    expect(screen.queryByRole("button", { name: /branch from session/i })).not.toBeInTheDocument();
  });

  it("shows the sign-in badge for the selected backend when the server reports authState", async () => {
    // The /backends auth status must reach the New Session screen for the
    // currently-selected backend (Claude here). An expired Claude OAuth token
    // surfaces as a visible warning with a re-auth CTA.
    mockApi.getBackends.mockResolvedValue([
      { id: "claude", name: "Claude", available: true, authState: "expired", authMethod: "oauth" },
      { id: "codex", name: "Codex", available: true, authState: "authorized", authMethod: "oauth" },
    ]);
    mockApi.getBackendModels.mockResolvedValue([]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Claude is the default backend → its expired badge shows.
    expect(await screen.findByText(/Claude token expired/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /re-authenticate/i })).toBeInTheDocument();
  });

  it("disables unavailable backends in the toggle", async () => {
    // An unavailable backend should be rendered as a disabled button.
    mockApi.getBackends.mockResolvedValue([
      { id: "claude", name: "Claude", available: true },
      { id: "codex", name: "Codex", available: false },
    ]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    const codexButton = await screen.findByTitle("Codex CLI not found in PATH");
    expect(codexButton).toBeDisabled();
  });

  // ─── Environment dropdown ───────────────────────────────────────────────────

  it("opens environment dropdown and selects an environment", async () => {
    // The env dropdown should list available environments and allow selection.
    const testEnvs = [
      { slug: "dev", name: "Development", variables: { API_KEY: "xxx" } },
      { slug: "prod", name: "Production", variables: { A: "1", B: "2" } },
    ];
    mockApi.listEnvs.mockResolvedValue(testEnvs);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Click env selector (shows "No env" by default)
    const envButton = screen.getByText("No env").closest("button")!;
    fireEvent.click(envButton);

    // Should see env options
    await waitFor(() => {
      expect(screen.getByText("Development")).toBeInTheDocument();
      expect(screen.getByText("Production")).toBeInTheDocument();
    });

    // Should show variable counts
    expect(screen.getByText("1 var")).toBeInTheDocument();
    expect(screen.getByText("2 vars")).toBeInTheDocument();

    // Select "Development"
    fireEvent.click(screen.getByText("Development"));

    // Dropdown should close; localStorage should be updated
    expect(localStorage.getItem("cc-selected-env")).toBe("dev");
  });

  it("opens env manager from the dropdown", async () => {
    // The "Manage environments..." link in the dropdown should open the EnvManager modal.
    mockApi.listEnvs.mockResolvedValue([]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Open env dropdown
    const envButton = screen.getByText("No env").closest("button")!;
    fireEvent.click(envButton);

    // Click "Manage environments..."
    const manageLink = await screen.findByText("Manage environments...");
    fireEvent.click(manageLink);

    // EnvManager mock should appear
    expect(screen.getByTestId("env-manager")).toBeInTheDocument();

    // Close it
    fireEvent.click(screen.getByText("Close Env Manager"));
    await waitFor(() => {
      expect(screen.queryByTestId("env-manager")).not.toBeInTheDocument();
    });
  });

  it("clears selected environment with 'No environment' option", async () => {
    // Selecting "No environment" should clear the env selection and localStorage value.
    // First select an env through the dropdown, then clear it.
    const testEnvs = [
      { slug: "dev", name: "Development", variables: { API_KEY: "xxx" } },
    ];
    mockApi.listEnvs.mockResolvedValue(testEnvs);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Open env dropdown and select an env first
    const envButton = screen.getByText("No env").closest("button")!;
    fireEvent.click(envButton);
    const devOption = await screen.findByText("Development");
    fireEvent.click(devOption);
    expect(localStorage.getItem("cc-selected-env")).toBe("dev");

    // Re-open the dropdown (listEnvs is called on open, already mocked)
    fireEvent.click(envButton);

    // Click "No environment" to clear
    const noEnvButton = await screen.findByText("No environment");
    fireEvent.click(noEnvButton);

    expect(localStorage.getItem("cc-selected-env")).toBe("");
  });

  // ─── Session creation flow ──────────────────────────────────────────────────

  it("does not surface an old launch failure over the screen chosen afterward", async () => {
    let fail!: (error: Error) => void;
    createSessionStreamMock.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const store = buildStoreMock({ currentSessionId: null });
    mockStoreGetState.mockReturnValue(store);
    const { unmount } = render(<HomePage />);
    await screen.findByText("repo");
    fireEvent.change(screen.getByRole("textbox", { name: "Task description" }), { target: { value: "old launch" } });
    fireEvent.click(screen.getByTitle("Send message"));
    await waitFor(() => expect(createSessionStreamMock).toHaveBeenCalled());
    unmount();
    await act(async () => fail(new Error("old request failed")));
    expect(store.setCreationError).not.toHaveBeenCalled();
  });

  it("does not switch screens when an old launch finishes after leaving its form", async () => {
    // A slow previous launch must not hijack a new form opened with +.
    let finish!: (value: { sessionId: string; cwd: string; state: string }) => void;
    createSessionStreamMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { unmount } = render(<HomePage />);
    await screen.findByText("repo");
    fireEvent.change(screen.getByRole("textbox", { name: "Task description" }), { target: { value: "old launch" } });
    fireEvent.click(screen.getByTitle("Send message"));
    await waitFor(() => expect(createSessionStreamMock).toHaveBeenCalled());
    unmount();
    await act(async () => finish({ sessionId: "old-launch", cwd: "/repo", state: "starting" }));
    const { navigateToSession } = await import("../utils/routing.js");
    expect(navigateToSession).not.toHaveBeenCalled();
  });

  it("creates a session and sends the initial message on submit", async () => {
    // Full end-to-end test of the send flow: type a message, click send,
    // verify createSessionStream is called with correct params and the message
    // is appended to the store.
    const storeMock = buildStoreMock();
    mockStoreGetState.mockReturnValue(storeMock);
    createSessionStreamMock.mockResolvedValue({
      sessionId: "new-session-abc",
      state: "starting",
      cwd: "/repo",
    });

    render(<HomePage />);
    // Wait for the cwd to settle from the getHome API call
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Fix the login bug" } });

    const sendButton = screen.getByTitle("Send message");
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalledWith(
        expect.objectContaining({
          model: CLAUDE_MODELS[0].value,
          permissionMode: "bypassPermissions",
          cwd: "/repo",
          backend: "claude",
        }),
        expect.any(Function),
      );
    });

    // The message should be appended to the store
    await waitFor(() => {
      expect(storeMock.appendMessage).toHaveBeenCalledWith(
        "new-session-abc",
        expect.objectContaining({
          role: "user",
          content: "Fix the login bug",
        }),
      );
    });
  });

  it("does not send council fields for a mono Codex session even if council was enabled on the Claude tab", async () => {
    // Regression: `councilEnabled` persists across a backend tab switch and the
    // CouncilToggle is hidden (not reset) on the Codex tab. Without re-gating on
    // `backend === "claude"` at submit, the create payload would still carry
    // councilMode/councilPairing and the server would spawn an orchestrator+
    // observer PAIR instead of the requested mono Codex session.
    // Council-on now comes from the server default (Settings → Default session mode),
    // not from a sticky localStorage flag.
    mockApi.getSettings.mockResolvedValue({ linearApiKeyConfigured: true, defaultSessionMode: "council" });
    const storeMock = buildStoreMock();
    mockStoreGetState.mockReturnValue(storeMock);
    mockApi.getBackends.mockResolvedValue([
      { id: "claude", name: "Claude", available: true },
      { id: "codex", name: "Codex", available: true },
    ]);
    mockApi.getBackendModels.mockResolvedValue([]);
    // Codex submit hard-requires a non-empty dynamic model list (doCreateSession
    // throws otherwise), so seed one to reach the createSessionStream call.
    mockStoreState.dynamicBackendModels = {
      codex: [{ value: "gpt-custom", label: "GPT Custom", icon: "" }],
    };
    createSessionStreamMock.mockResolvedValue({
      sessionId: "codex-session-1",
      state: "starting",
      cwd: "/repo",
      backendType: "codex",
    });

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Switch to Codex — CouncilToggle disappears but councilEnabled stays true.
    fireEvent.click(await screen.findByRole("button", { name: "Codex" }));
    await waitFor(() => {
      const logo = screen.getByAltText("Aura Companion");
      expect(logo).toHaveAttribute("src", "/logo-codex.svg");
    });

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Run a codex task" } });
    fireEvent.click(screen.getByTitle("Send message"));

    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalled();
    });
    const payload = createSessionStreamMock.mock.calls[0]![0] as {
      backend?: string;
      councilMode?: string;
      councilPairing?: string;
    };
    expect(payload.backend).toBe("codex");
    expect(payload.councilMode).toBeUndefined();
    expect(payload.councilPairing).toBeUndefined();

    // Cleanup — keep test isolation (sibling tests assert the empty map).
    mockStoreState.dynamicBackendModels = {};
  });

  it("displays an error when session creation fails", async () => {
    // When createSessionStream throws, the error should be displayed in the UI
    // and setCreationError should be called on the store.
    const storeMock = buildStoreMock();
    mockStoreGetState.mockReturnValue(storeMock);
    createSessionStreamMock.mockRejectedValue(new Error("CLI not found"));

    render(<HomePage />);
    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Do something" } });

    fireEvent.click(screen.getByTitle("Send message"));

    // Error should appear in the UI
    await waitFor(() => {
      expect(screen.getByText("CLI not found")).toBeInTheDocument();
    });

    // Store should have the error
    expect(storeMock.setCreationError).toHaveBeenCalledWith("CLI not found");
  });

  it("does not send when textarea is empty", async () => {
    // Clicking send with an empty textarea should do nothing.
    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    const sendButton = screen.getByTitle("Send message");
    fireEvent.click(sendButton);

    // Should not attempt to create a session
    expect(createSessionStreamMock).not.toHaveBeenCalled();
  });

  // ─── Pull prompt (branch behind remote) ─────────────────────────────────────

  it("shows pull prompt when branch is behind remote and handles cancel", async () => {
    // When the user sends a message but the current branch is behind remote,
    // a pull prompt should appear with Cancel/Skip/Pull options.
    // The branches state in HomePage is populated by BranchPicker's onBranchesLoaded callback.
    mockApi.listBranches.mockResolvedValue([
      { name: "main", isCurrent: true, isRemote: false, worktreePath: null, ahead: 0, behind: 3 },
    ]);

    render(<HomePage />);
    // Wait for cwd and gitRepoInfo to settle, which triggers BranchPicker to load branches
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });
    // Wait for BranchPicker to call listBranches and propagate via onBranchesLoaded
    await waitFor(() => {
      expect(mockApi.listBranches).toHaveBeenCalled();
    });

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Do something" } });
    fireEvent.click(screen.getByTitle("Send message"));

    // Pull prompt should appear
    await waitFor(() => {
      expect(screen.getByText(/3 commits behind/i)).toBeInTheDocument();
    });
    expect(screen.getByText("Pull and continue")).toBeInTheDocument();
    expect(screen.getByText("Continue anyway")).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();

    // Cancel should dismiss the prompt
    fireEvent.click(screen.getByText("Cancel"));

    await waitFor(() => {
      expect(screen.queryByText(/3 commits behind/i)).not.toBeInTheDocument();
    });

    // No session should have been created
    expect(createSessionStreamMock).not.toHaveBeenCalled();
  });

  it("handles 'Continue anyway' (skip pull) and creates session", async () => {
    // The "Continue anyway" button should dismiss the pull prompt and proceed
    // with session creation without pulling.
    mockApi.listBranches.mockResolvedValue([
      { name: "main", isCurrent: true, isRemote: false, worktreePath: null, ahead: 0, behind: 2 },
    ]);
    createSessionStreamMock.mockResolvedValue({
      sessionId: "skip-pull-session",
      state: "starting",
      cwd: "/repo",
    });

    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(mockApi.listBranches).toHaveBeenCalled();
    });

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Do work" } });
    fireEvent.click(screen.getByTitle("Send message"));

    // Wait for pull prompt
    await screen.findByText(/2 commits behind/i);

    // Click "Continue anyway"
    fireEvent.click(screen.getByText("Continue anyway"));

    // Should proceed to create session
    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalled();
    });
  });

  it("handles 'Pull and continue' to pull before creating session", async () => {
    // The "Pull and continue" button should call gitPull, and on success
    // proceed with session creation.
    mockApi.listBranches.mockResolvedValue([
      { name: "main", isCurrent: true, isRemote: false, worktreePath: null, ahead: 0, behind: 1 },
    ]);
    mockApi.gitPull.mockResolvedValue({ success: true, output: "Already up to date." });
    createSessionStreamMock.mockResolvedValue({
      sessionId: "pulled-session",
      state: "starting",
      cwd: "/repo",
    });

    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(mockApi.listBranches).toHaveBeenCalled();
    });

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Start working" } });
    fireEvent.click(screen.getByTitle("Send message"));

    // Wait for pull prompt
    await screen.findByText(/1 commit behind/i);

    // Click "Pull and continue"
    fireEvent.click(screen.getByText("Pull and continue"));

    // gitPull should have been called
    await waitFor(() => {
      expect(mockApi.gitPull).toHaveBeenCalledWith("/repo");
    });

    // Session should be created after successful pull
    await waitFor(() => {
      expect(createSessionStreamMock).toHaveBeenCalled();
    });
  });

  it("shows pull error when git pull fails", async () => {
    // If gitPull returns success: false, the error should be displayed in the prompt.
    mockApi.listBranches.mockResolvedValue([
      { name: "main", isCurrent: true, isRemote: false, worktreePath: null, ahead: 0, behind: 1 },
    ]);
    mockApi.gitPull.mockResolvedValue({ success: false, output: "merge conflict in file.ts" });

    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByText("repo")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(mockApi.listBranches).toHaveBeenCalled();
    });

    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "Start working" } });
    fireEvent.click(screen.getByTitle("Send message"));

    await screen.findByText(/1 commit behind/i);
    fireEvent.click(screen.getByText("Pull and continue"));

    // Error should be displayed within the pull prompt
    await waitFor(() => {
      expect(screen.getByText("merge conflict in file.ts")).toBeInTheDocument();
    });

    // Session should NOT be created
    expect(createSessionStreamMock).not.toHaveBeenCalled();
  });

  // ─── Image thumbnails ───────────────────────────────────────────────────────

  it("shows upload image button", async () => {
    // The image upload button should be present in the toolbar.
    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    const uploadButton = screen.getByTitle("Upload image");
    expect(uploadButton).toBeInTheDocument();

    // There should also be a hidden file input for image selection
    const fileInput = screen.getByLabelText("Attach images");
    expect(fileInput).toBeInTheDocument();
  });

  // ─── Outside click closes dropdowns ─────────────────────────────────────────

  it("closes model dropdown on outside click", async () => {
    // Clicking outside an open dropdown should close it.
    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Open model dropdown
    const modelButton = screen.getByText(DEFAULT_MODEL_LABEL);
    fireEvent.click(modelButton);
    expect(screen.getByText(SECOND_MODEL_LABEL)).toBeInTheDocument();

    // Click outside (on the document body)
    fireEvent.pointerDown(document.body);

    // Dropdown should close
    await waitFor(() => {
      expect(screen.queryByText(THIRD_MODEL_LABEL)).not.toBeInTheDocument();
    });
  });

  // ─── Textarea auto-resize ──────────────────────────────────────────────────

  it("auto-resizes textarea on input", async () => {
    // The textarea should adjust its height based on content.
    render(<HomePage />);
    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...") as HTMLTextAreaElement;

    // Simulate typing which triggers handleInput
    fireEvent.change(textarea, { target: { value: "Line 1\nLine 2\nLine 3" } });

    // The handleInput sets height to auto, then to Math.min(scrollHeight, 200)
    // In jsdom scrollHeight may be 0, but we verify the handler ran without error
    expect(textarea.value).toBe("Line 1\nLine 2\nLine 3");
  });

  // ─── localStorage persistence ───────────────────────────────────────────────

  it("restores backend from localStorage", async () => {
    // When cc-backend is set in localStorage, the component should use that value.
    localStorage.setItem("cc-backend", "codex");
    mockApi.getBackends.mockResolvedValue([
      { id: "claude", name: "Claude", available: true },
      { id: "codex", name: "Codex", available: true },
    ]);
    mockApi.getBackendModels.mockResolvedValue([]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Logo should be the codex logo since backend was restored from localStorage
    const logo = screen.getByAltText("Aura Companion");
    expect(logo).toHaveAttribute("src", "/logo-codex.svg");
  });

  // ─── Dynamic model fetching for codex ───────────────────────────────────────

  it("renders dynamic models from the settings-slice when the slice is populated", async () => {
    // PLAN-aura-dynamic-model-list Task 10: model fetching is now owned by
    // the settings-slice (`loadBackendModels` action). HomePage subscribes
    // to `dynamicBackendModels[backend]` and renders whatever the slice
    // contains, falling back to the static list when undefined.
    // The actual fetch lifecycle (tokens, REST call, error → static) is
    // covered by the settings-slice tests; here we assert the consumer
    // contract: when the slice has a list, HomePage uses it.
    localStorage.setItem("cc-backend", "codex");
    mockApi.getBackends.mockResolvedValue([
      { id: "claude", name: "Claude", available: true },
      { id: "codex", name: "Codex", available: true },
    ]);
    mockStoreState.dynamicBackendModels = {
      codex: [{ value: "gpt-custom", label: "GPT Custom", icon: "" }],
    };

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // The dynamic model should appear in the dropdown
    await waitFor(() => {
      expect(screen.getByText("GPT Custom")).toBeInTheDocument();
    });

    // Council Review 2026-06-04-0823 P1 #6 (Beck) — lifecycle pin restored:
    // the rewritten test was missing the consumer-contract assertion that
    // HomePage actually invokes loadBackendModels on mount + backend-switch.
    // A regression that drops the useEffect (e.g., refactor lifting load to
    // a global App effect) would pass with the slice pre-warmed without this.
    await waitFor(() => {
      expect(mockStoreState.loadBackendModels).toHaveBeenCalledWith("codex");
    });

    // Cleanup — keep test isolation
    mockStoreState.dynamicBackendModels = {};
  });

  // ─── Resume candidates error handling ───────────────────────────────────────

  it("shows error when loading resume candidates fails", async () => {
    // If discoverClaudeSessions or listSessions throws, an error message
    // should appear in the branching panel.
    mockApi.listSessions.mockRejectedValue(new Error("Network error"));

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Open branching controls
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));

    // Error should appear
    await waitFor(() => {
      expect(screen.getByText("Network error")).toBeInTheDocument();
    });
  });

  // ─── "Recent only" toggle ───────────────────────────────────────────────────

  it("can switch back to 'Recent only' after showing older sessions", async () => {
    // After expanding to show older sessions, clicking "Recent only" should
    // collapse back to just the recent sessions.
    const now = Date.now();
    mockApi.discoverClaudeSessions.mockResolvedValue({
      sessions: [
        {
          sessionId: "recent-x",
          cwd: "/repo",
          gitBranch: "main",
          slug: "recent-x",
          lastActivityAt: now - 60_000,
          sourceFile: "/path/recent-x.jsonl",
        },
        {
          sessionId: "old-x",
          cwd: "/old-repo",
          gitBranch: "dev",
          slug: "old-x",
          lastActivityAt: now - (20 * 24 * 60 * 60 * 1000),
          sourceFile: "/path/old-x.jsonl",
        },
      ],
    });

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));

    // Should show recent only
    await screen.findByText(/showing 1 of 1 recent claude session/i);

    // Expand to include older
    fireEvent.click(screen.getByRole("button", { name: /include older \(1\)/i }));
    await screen.findByText(/showing 2 of 2 detected/i);

    // Switch back to recent only
    fireEvent.click(screen.getByRole("button", { name: /recent only/i }));
    await screen.findByText(/showing 1 of 1 recent/i);
  });

  // ─── Disconnect current session on new creation ──────────────────────────────

  it("disconnects existing session when creating a new one", async () => {
    // If there is a currentSessionId in the store, creating a new session
    // should first disconnect the existing one.
    const { disconnectSession } = await import("../ws.js");
    mockStoreState.currentSessionId = "old-session-id";
    createSessionStreamMock.mockResolvedValue({
      sessionId: "new-session-id",
      state: "starting",
      cwd: "/repo",
    });

    render(<HomePage />);
    const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.change(textarea, { target: { value: "New task" } });
    fireEvent.click(screen.getByTitle("Send message"));

    await waitFor(() => {
      expect(disconnectSession).toHaveBeenCalledWith("old-session-id");
    });

    // Cleanup
    mockStoreState.currentSessionId = null;
  });

  // ─── No sessions detected message ──────────────────────────────────────────

  it("shows 'No Claude sessions detected yet' when there are no sessions", async () => {
    // When branching controls are open but no sessions exist, a helpful
    // empty-state message should be displayed.
    mockApi.discoverClaudeSessions.mockResolvedValue({ sessions: [] });
    mockApi.listSessions.mockResolvedValue([]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));

    await waitFor(() => {
      expect(screen.getByText("No Claude sessions detected yet.")).toBeInTheDocument();
    });
  });

  it("shows 'No sessions match this search' when search has no results", async () => {
    // When the search query filters out all sessions, an appropriate message
    // should be displayed.
    const now = Date.now();
    mockApi.discoverClaudeSessions.mockResolvedValue({
      sessions: [{
        sessionId: "s1",
        cwd: "/repo",
        gitBranch: "main",
        slug: "slug-1",
        lastActivityAt: now - 30_000,
        sourceFile: "/path/s1.jsonl",
      }],
    });

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
    fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));
    await screen.findByRole("button", { name: /fork and open slug-1/i });

    // Search for something that doesn't match
    const search = screen.getByPlaceholderText("Search sessions, branch, folder, or ID");
    fireEvent.change(search, { target: { value: "nonexistent-xyz" } });

    await waitFor(() => {
      expect(screen.getByText("No sessions match this search.")).toBeInTheDocument();
    });
  });

  // ─── Refresh detected sessions button ──────────────────────────────────────

  it("refreshes resume candidates when clicking the refresh button", async () => {
    // The "Refresh detected sessions" button should re-fetch session data.
    // The button shows "Refreshing..." while loading and then "Refresh detected sessions"
    // once the API call resolves.
    mockApi.discoverClaudeSessions.mockResolvedValue({ sessions: [] });
    mockApi.listSessions.mockResolvedValue([]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Before opening the panel, API should not have been called yet.
    // The accordion keeps elements in the DOM but inert, so this guard
    // ensures the useEffect gating on showBranchingControls is exercised.
    expect(mockApi.discoverClaudeSessions).not.toHaveBeenCalled();

    // Open the branching controls panel
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /branch from session/i }));
    });

    // Wait for initial API call to resolve and button to appear in idle state.
    // The loadResumeCandidates sets loading=true, calls discoverClaudeSessions,
    // then sets loading=false. We need to flush all microtasks.
    await act(async () => {
      await vi.waitFor(() => {
        expect(mockApi.discoverClaudeSessions).toHaveBeenCalledTimes(1);
      });
    });

    // Now the button should show its idle label
    const refreshButton = screen.getByRole("button", { name: /refresh detected sessions/i });

    // Click refresh and wait for second call
    await act(async () => {
      fireEvent.click(refreshButton);
    });

    await waitFor(() => {
      expect(mockApi.discoverClaudeSessions).toHaveBeenCalledTimes(2);
    });
  });

  // ─── Git repo detection on cwd change ──────────────────────────────────────

  it("resets git info when getRepoInfo fails", async () => {
    // If getRepoInfo rejects (e.g., cwd is not a git repo), the branch picker
    // should gracefully handle it without crashing.
    mockApi.getRepoInfo.mockRejectedValue(new Error("Not a git repo"));
    mockApi.listBranches.mockResolvedValue([]);

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // Component should still render without errors
    expect(screen.getByText("Aura Companion")).toBeInTheDocument();
  });

  // ─── getHome fallback ──────────────────────────────────────────────────────

  it("falls back to home dir when no cwd or recent dirs", async () => {
    // When no recent dirs exist and getHome returns a cwd, it should be used.
    localStorage.removeItem("cc-recent-dirs");
    mockApi.getHome.mockResolvedValue({ home: "/home/user", cwd: "/fallback/project" });
    mockApi.getRepoInfo.mockResolvedValue({
      repoRoot: "/fallback/project",
      repoName: "project",
      currentBranch: "main",
      defaultBranch: "main",
      isWorktree: false,
    });

    render(<HomePage />);
    await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

    // The folder label should show "project" from the cwd path
    await waitFor(() => {
      expect(screen.getByText("project")).toBeInTheDocument();
    });
  });

  describe("@ mention prompts", () => {
    const samplePrompts = [
      { id: "1", name: "review", content: "Please review this code", scope: "global", createdAt: Date.now(), updatedAt: Date.now() },
      { id: "2", name: "refactor", content: "Refactor this module", scope: "global", createdAt: Date.now(), updatedAt: Date.now() },
      { id: "3", name: "test-review", content: "Review the tests", scope: "global", createdAt: Date.now(), updatedAt: Date.now() },
    ];

    it("opens @ mention menu when typing @", async () => {
      // Prompts must be available for the menu to show items
      mockApi.listPrompts.mockResolvedValue(samplePrompts);

      render(<HomePage />);
      const textarea = await screen.findByLabelText("Task description");

      // Type @ to trigger the mention menu
      await act(async () => {
        fireEvent.change(textarea, { target: { value: "@", selectionStart: 1 } });
      });

      // The mention menu should appear with prompt names
      await waitFor(() => {
        expect(screen.getByText("@review")).toBeInTheDocument();
        expect(screen.getByText("@refactor")).toBeInTheDocument();
        expect(screen.getByText("@test-review")).toBeInTheDocument();
      });
    });

    it("filters prompts by query after @", async () => {
      mockApi.listPrompts.mockResolvedValue(samplePrompts);

      render(<HomePage />);
      const textarea = await screen.findByLabelText("Task description");

      // Type @rev to filter — should match "review" (startsWith) and "test-review" (includes)
      await act(async () => {
        fireEvent.change(textarea, { target: { value: "@rev", selectionStart: 4 } });
      });

      await waitFor(() => {
        expect(screen.getByText("@review")).toBeInTheDocument();
        expect(screen.getByText("@test-review")).toBeInTheDocument();
      });
      // "refactor" should not appear since it doesn't match "rev"
      expect(screen.queryByText("@refactor")).not.toBeInTheDocument();
    });

    it("inserts prompt content on Enter without sending/creating session", async () => {
      mockApi.listPrompts.mockResolvedValue(samplePrompts);

      render(<HomePage />);
      const textarea = await screen.findByLabelText("Task description") as HTMLTextAreaElement;

      // Type @ to open menu
      await act(async () => {
        fireEvent.change(textarea, { target: { value: "@", selectionStart: 1 } });
      });

      // Wait for menu to appear
      await waitFor(() => {
        expect(screen.getByText("@review")).toBeInTheDocument();
      });

      // Press Enter to select the first prompt
      await act(async () => {
        fireEvent.keyDown(textarea, { key: "Enter" });
      });

      // The textarea should contain the prompt content, not just "@"
      expect(textarea.value).toBe("Please review this code ");
      // No session should have been created (createSessionStream should not be called)
      expect(createSessionStreamMock).not.toHaveBeenCalled();
    });

    it("navigates prompts with ArrowDown and selects with Enter", async () => {
      mockApi.listPrompts.mockResolvedValue(samplePrompts);

      render(<HomePage />);
      const textarea = await screen.findByLabelText("Task description") as HTMLTextAreaElement;

      // Type @ to open menu
      await act(async () => {
        fireEvent.change(textarea, { target: { value: "@", selectionStart: 1 } });
      });

      await waitFor(() => {
        expect(screen.getByText("@review")).toBeInTheDocument();
      });

      // Arrow down once to select "refactor" (second item)
      await act(async () => {
        fireEvent.keyDown(textarea, { key: "ArrowDown" });
      });

      // Press Enter to insert the second prompt
      await act(async () => {
        fireEvent.keyDown(textarea, { key: "Enter" });
      });

      // Should contain the second prompt's content
      expect(textarea.value).toBe("Refactor this module ");
    });

    it("works with @ in the middle of text", async () => {
      mockApi.listPrompts.mockResolvedValue(samplePrompts);

      render(<HomePage />);
      const textarea = await screen.findByLabelText("Task description") as HTMLTextAreaElement;

      // Type "Please " then "@rev"
      await act(async () => {
        fireEvent.change(textarea, { target: { value: "Please @rev", selectionStart: 11 } });
      });

      // Menu should appear with filtered prompts
      await waitFor(() => {
        expect(screen.getByText("@review")).toBeInTheDocument();
      });

      // Select the first prompt
      await act(async () => {
        fireEvent.keyDown(textarea, { key: "Enter" });
      });

      // Should replace @rev with the prompt content, keeping the prefix
      expect(textarea.value).toBe("Please Please review this code ");
    });
  });

  describe("Sandbox toggle", () => {
    it("shows sandbox toggle for all backends", async () => {
      // The sandbox toggle should appear regardless of which backend is selected
      render(<HomePage />);
      await screen.findByLabelText("Task description");

      expect(screen.getByText("Sandbox")).toBeInTheDocument();
    });

    it("shows sandbox toggle for codex backend", async () => {
      // The sandbox toggle should also appear when the backend is "codex"
      mockApi.getBackends.mockResolvedValue([
        { id: "codex", name: "Codex", available: true },
      ]);
      mockApi.getBackendModels.mockResolvedValue([]);
      localStorage.setItem("cc-backend", "codex");
      render(<HomePage />);
      await screen.findByLabelText("Task description");

      expect(screen.getByText("Sandbox")).toBeInTheDocument();
    });

    it("toggles sandbox enabled state on click", async () => {
      // Clicking the sandbox button opens a dropdown; selecting "Default"
      // enables sandbox and persists to localStorage.
      render(<HomePage />);
      await screen.findByLabelText("Task description");

      const sandboxBtn = screen.getByText("Sandbox").closest("button")!;
      await act(async () => { fireEvent.click(sandboxBtn); });

      // Dropdown opens — select Default to enable sandbox
      const defaultOption = await screen.findByText("Default (aura-companion-sandbox:latest)");
      await act(async () => { fireEvent.click(defaultOption.closest("button")!); });

      expect(localStorage.getItem("cc-sandbox-enabled")).toBe("true");
    });

    it("shows sandbox dropdown when clicked", async () => {
      // Clicking the sandbox button should open a dropdown showing
      // Off, Default, and available sandbox profiles.
      mockApi.listSandboxes.mockResolvedValue([
        { slug: "my-sandbox", name: "My Sandbox", createdAt: Date.now(), updatedAt: Date.now() },
      ]);
      mockApi.getImageStatus.mockResolvedValue({ status: "ready" });
      localStorage.setItem("cc-sandbox-enabled", "true");
      render(<HomePage />);
      await screen.findByLabelText("Task description");

      // Click the sandbox button to open the dropdown
      const sandboxBtn = screen.getByText("Sandbox").closest("button")!;
      await act(async () => { fireEvent.click(sandboxBtn); });

      // The dropdown should show Off, Default, and our sandbox
      await screen.findByText("Off");
      await screen.findByText("Default (aura-companion-sandbox:latest)");
      await screen.findByText("My Sandbox");
    });

    it("selects a sandbox profile from the dropdown", async () => {
      // Selecting a specific sandbox profile in the dropdown should update
      // localStorage and close the dropdown.
      mockApi.listSandboxes.mockResolvedValue([
        { slug: "my-sandbox", name: "My Sandbox", createdAt: Date.now(), updatedAt: Date.now() },
      ]);
      mockApi.getImageStatus.mockResolvedValue({ status: "ready" });
      localStorage.setItem("cc-sandbox-enabled", "true");
      render(<HomePage />);
      await screen.findByLabelText("Task description");

      // Open sandbox dropdown
      const sandboxBtn = screen.getByText("Sandbox").closest("button")!;
      await act(async () => { fireEvent.click(sandboxBtn); });

      // Select "My Sandbox"
      const mySandbox = await screen.findByText("My Sandbox");
      await act(async () => { fireEvent.click(mySandbox.closest("button")!); });

      expect(localStorage.getItem("cc-selected-sandbox")).toBe("my-sandbox");
    });

    it("sends sandbox flags for codex backend when sandbox is enabled", async () => {
      // When sandbox is enabled in localStorage and the backend is codex,
      // creating a session should send sandbox flags (sandbox works for all backends).
      mockApi.getBackends.mockResolvedValue([
        { id: "codex", name: "Codex", available: true },
      ]);
      mockApi.getBackendModels.mockResolvedValue([]);
      localStorage.setItem("cc-backend", "codex");
      localStorage.setItem("cc-sandbox-enabled", "true");
      localStorage.setItem("cc-selected-sandbox", "my-sandbox");
      // Codex create now requires a verified launchable model; populate the
      // settings-slice cache so the submit guard doesn't short-circuit.
      mockStoreState.dynamicBackendModels = {
        codex: [{ value: "gpt-5.2-codex", label: "GPT-5.2 Codex", icon: "" }],
      };
      createSessionStreamMock.mockReturnValue(new ReadableStream({
        start(controller) {
          controller.enqueue(JSON.stringify({ type: "complete", sessionId: "sess-1" }) + "\n");
          controller.close();
        },
      }));

      render(<HomePage />);
      const textarea = await screen.findByLabelText("Task description");
      await act(async () => {
        fireEvent.change(textarea, { target: { value: "test" } });
      });

      const sendButton = screen.getByTitle("Send message");
      await act(async () => {
        fireEvent.click(sendButton);
      });

      await waitFor(() => {
        expect(createSessionStreamMock).toHaveBeenCalled();
      });

      const callArgs = createSessionStreamMock.mock.calls[0][0];
      expect(callArgs.sandboxEnabled).toBe(true);
      expect(callArgs.sandboxSlug).toBe("my-sandbox");

      mockStoreState.dynamicBackendModels = {};
    });

    it("does not send sandbox flags for codex backend when sandbox is disabled", async () => {
      // When sandbox is explicitly disabled in localStorage, creating a session
      // with codex backend should NOT send sandbox flags.
      mockApi.getBackends.mockResolvedValue([
        { id: "codex", name: "Codex", available: true },
      ]);
      mockApi.getBackendModels.mockResolvedValue([]);
      localStorage.setItem("cc-backend", "codex");
      localStorage.setItem("cc-sandbox-enabled", "false");
      // Codex create now requires a verified launchable model; populate the
      // settings-slice cache so the submit guard doesn't short-circuit.
      mockStoreState.dynamicBackendModels = {
        codex: [{ value: "gpt-5.2-codex", label: "GPT-5.2 Codex", icon: "" }],
      };
      createSessionStreamMock.mockReturnValue(new ReadableStream({
        start(controller) {
          controller.enqueue(JSON.stringify({ type: "complete", sessionId: "sess-1" }) + "\n");
          controller.close();
        },
      }));

      render(<HomePage />);
      const textarea = await screen.findByLabelText("Task description");
      await act(async () => {
        fireEvent.change(textarea, { target: { value: "test" } });
      });

      const sendButton = screen.getByTitle("Send message");
      await act(async () => {
        fireEvent.click(sendButton);
      });

      await waitFor(() => {
        expect(createSessionStreamMock).toHaveBeenCalled();
      });

      const callArgs = createSessionStreamMock.mock.calls[0][0];
      expect(callArgs.sandboxEnabled).toBeUndefined();
      expect(callArgs.sandboxSlug).toBeUndefined();

      mockStoreState.dynamicBackendModels = {};
    });

    it("shows image status indicator when pulling", async () => {
      // When sandbox is enabled and the image is pulling, a pulsing
      // amber dot should be visible next to the Sandbox button.
      mockApi.getImageStatus.mockResolvedValue({ status: "pulling", progress: "downloading..." });
      localStorage.setItem("cc-sandbox-enabled", "true");
      render(<HomePage />);
      await screen.findByLabelText("Task description");

      await waitFor(() => {
        expect(screen.getByTitle("Pulling Docker image...")).toBeInTheDocument();
      });
    });

    it("shows image error indicator", async () => {
      // When sandbox is enabled but image pull failed, a red dot with
      // error info should appear.
      mockApi.getImageStatus.mockResolvedValue({ status: "error", error: "pull failed" });
      localStorage.setItem("cc-sandbox-enabled", "true");
      render(<HomePage />);
      await screen.findByLabelText("Task description");

      await waitFor(() => {
        expect(screen.getByTitle("Image error: pull failed")).toBeInTheDocument();
      });
    });
  });

  // ─── Onboarding tip ──────────────────────────────────────────────────────────

  describe("onboarding tip", () => {
    it("renders the onboarding tip when cc-onboarding-dismissed is not set", async () => {
      // First-time users should see the onboarding tip explaining
      // the toolbar controls and Branch from session.
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      expect(screen.getByText(/sets where your code lives/)).toBeInTheDocument();
    });

    it("does not render the tip when cc-onboarding-dismissed is already set", async () => {
      // Returning users who have previously dismissed the tip should
      // not see it again; the localStorage flag gates initial state.
      localStorage.setItem("cc-onboarding-dismissed", "true");
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      expect(screen.queryByText(/sets where your code lives/)).not.toBeInTheDocument();
    });

    it("dismisses the tip and persists to localStorage on click", async () => {
      // Clicking the dismiss button should hide the tip and write
      // the cc-onboarding-dismissed flag to localStorage so it stays
      // hidden across sessions.
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      expect(screen.getByText(/sets where your code lives/)).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByLabelText("Dismiss onboarding tip"));
      });

      expect(screen.queryByText(/sets where your code lives/)).not.toBeInTheDocument();
      expect(localStorage.getItem("cc-onboarding-dismissed")).toBe("true");
    });

    it("does not mention Branch from session when backend is codex", async () => {
      // The onboarding tip conditionally shows the "Branch from session"
      // sentence only for Claude backend. Codex users should not see it
      // since the branching feature is Claude-only.
      localStorage.setItem("cc-backend", "codex");
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      // The tip itself should still render (toolbar explanation)
      expect(screen.getByText(/sets where your code lives/)).toBeInTheDocument();
      // But the Claude-only sentence should be absent
      expect(screen.queryByText(/branch from session/i)).not.toBeInTheDocument();
    });

    it("auto-dismisses the tip and sets the persistent flag when cc-sessions-created >= 3", async () => {
      // A user who has created at least three sessions has clearly onboarded;
      // the tip should not reappear, and the persistent dismissal flag should
      // be promoted to "true" so future mounts skip the auto-dismiss branch.
      localStorage.setItem("cc-sessions-created", "3");
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      expect(screen.queryByText(/sets where your code lives/)).not.toBeInTheDocument();
      expect(localStorage.getItem("cc-onboarding-dismissed")).toBe("true");
    });

    it("still renders the tip when cc-sessions-created is below the threshold", async () => {
      // Two sessions is not enough to assume the user has onboarded; the tip
      // must remain visible until either an explicit dismiss OR the third
      // successful create.
      localStorage.setItem("cc-sessions-created", "2");
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      expect(screen.getByText(/sets where your code lives/)).toBeInTheDocument();
      expect(localStorage.getItem("cc-onboarding-dismissed")).not.toBe("true");
    });

    it("references controls above (not below) and the icon row, not a non-existent toolbar", async () => {
      // Regression guard for the wording fix: the legacy copy referenced a
      // "toolbar" that doesn't exist in the UI and pointed "below" to the
      // Branch-from-session section that actually renders above the tip.
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      // The replacement copy must mention "session options row above" and
      // "Branch from session above" — never the legacy "toolbar" wording or
      // a "below" directional cue.
      expect(screen.getByText(/session options row above/)).toBeInTheDocument();
      // "Branch from session" also renders as the resume-section heading; the
      // tip-specific copy is uniquely matched by the trailing fork-or-continue
      // phrase, which exists only inside the OnboardingTip span.
      expect(screen.getByText(/above lets you fork or continue a previous Claude session/)).toBeInTheDocument();
      expect(screen.queryByText(/^The toolbar /)).not.toBeInTheDocument();
      expect(screen.queryByText(/below lets you fork/)).not.toBeInTheDocument();
    });
  });

  // ─── Council Mode pairing coercion (P1 fix) ──────────────────────────────────
  //
  // When the server reports that the claude+codex pairing is unavailable (either
  // codexAvailable=false or codexObserverReviewAvailable=false), a stale
  // localStorage value of "claude+codex" must be coerced to "claude+claude" in
  // both the POST body and the CouncilToggle trigger.  The raw stored preference
  // must NOT be overwritten (non-destructive).

  describe("Solo-by-default session mode", () => {
    // aura-diet 2026-10: new sessions are SOLO unless the server-side
    // `defaultSessionMode` setting says "council" or the user flips the
    // toggle for this one session. The old sticky localStorage flag must
    // no longer turn every later session into a paid pair.
    async function submitClaude(prompt = "Ship it") {
      const storeMock = buildStoreMock();
      mockStoreGetState.mockReturnValue(storeMock);
      createSessionStreamMock.mockResolvedValue({ sessionId: "solo-1", state: "starting", cwd: "/repo" });
      const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
      fireEvent.change(textarea, { target: { value: prompt } });
      fireEvent.click(screen.getByTitle("Send message"));
      await waitFor(() => expect(createSessionStreamMock).toHaveBeenCalled());
      return createSessionStreamMock.mock.calls[0][0] as Record<string, unknown>;
    }

    it("creates a solo session (no council fields) by default, ignoring the legacy sticky flag", async () => {
      // Legacy key from the old sticky toggle — must be ignored and cleared.
      localStorage.setItem("cc-council-enabled", "true");
      mockApi.getSettings.mockResolvedValue({ linearApiKeyConfigured: true, defaultSessionMode: "solo" });
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
      const toggle = await screen.findByRole("switch", { name: "Toggle Council Mode" });
      expect(toggle).toHaveAttribute("aria-checked", "false");
      expect(localStorage.getItem("cc-council-enabled")).toBeNull();
      const args = await submitClaude();
      expect(args.councilMode).toBeUndefined();
      expect(args.councilPairing).toBeUndefined();
    });

    it("starts the toggle ON when Settings default is council", async () => {
      mockApi.getSettings.mockResolvedValue({ linearApiKeyConfigured: true, defaultSessionMode: "council" });
      render(<HomePage />);
      const toggle = await screen.findByRole("switch", { name: "Toggle Council Mode" });
      await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    });

    it("an explicit toggle click is not overridden by a late settings response", async () => {
      // Settings resolve AFTER the user opts in; the user's choice must win.
      let resolveSettings!: (v: unknown) => void;
      mockApi.getSettings.mockReturnValue(new Promise((r) => { resolveSettings = r; }));
      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");
      const toggle = await screen.findByRole("switch", { name: "Toggle Council Mode" });
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-checked", "true");
      await act(async () => {
        resolveSettings({ linearApiKeyConfigured: true, defaultSessionMode: "solo" });
      });
      expect(toggle).toHaveAttribute("aria-checked", "true");
      const args = await submitClaude();
      expect(args.councilMode).toBe("council");
    });
  });

  describe("Council Mode pairing coercion", () => {
    // Helper: sets up a council-enabled session with the given backend capability
    // flags and localStorage pairing, then submits and returns the call args.
    async function submitWithCouncilPairing({
      storedPairing,
      codexAvailable,
      codexObserverReviewAvailable,
    }: {
      storedPairing: string;
      codexAvailable: boolean;
      codexObserverReviewAvailable: boolean;
    }) {
      // Council-on now comes from the server default (Settings → Default session mode),
      // not from a sticky localStorage flag.
      mockApi.getSettings.mockResolvedValue({ linearApiKeyConfigured: true, defaultSessionMode: "council" });
      localStorage.setItem("cc-council-pairing", storedPairing);

      mockApi.getBackends.mockResolvedValue([
        { id: "claude", name: "Claude", available: true },
        {
          id: "codex",
          name: "Codex",
          available: codexAvailable,
          councilObserverReviewAvailable: codexObserverReviewAvailable,
          councilObserverReviewReason: "Observer review unavailable.",
        },
      ]);

      const storeMock = buildStoreMock();
      mockStoreGetState.mockReturnValue(storeMock);
      createSessionStreamMock.mockResolvedValue({
        sessionId: "council-sess-1",
        state: "starting",
        cwd: "/repo",
      });

      render(<HomePage />);
      await screen.findByPlaceholderText("Fix a bug, build a feature, refactor code...");

      const textarea = screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
      fireEvent.change(textarea, { target: { value: "Ship it" } });
      fireEvent.click(screen.getByTitle("Send message"));

      await waitFor(() => {
        expect(createSessionStreamMock).toHaveBeenCalled();
      });

      return createSessionStreamMock.mock.calls[0][0] as Record<string, unknown>;
    }

    it("coerces stale claude+codex to claude+claude in the POST body when codexObserverReviewAvailable=false", async () => {
      // Core P1 regression guard: a user who previously picked claude+codex and
      // now opens a server where the observer-review capability is gone must NOT
      // silently spawn an unsupported pair.  The POST must carry claude+claude.
      const args = await submitWithCouncilPairing({
        storedPairing: "claude+codex",
        codexAvailable: true,
        codexObserverReviewAvailable: false,
      });

      expect(args.councilMode).toBe("council");
      expect(args.councilPairing).toBe("claude+claude");
    });

    it("coerces stale claude+codex to claude+claude in the POST body when codexAvailable=false", async () => {
      // When Codex CLI itself is absent the coercion must also fire — the guard
      // mirrors CouncilToggle's own gate (codexAvailable && codexObserverReviewAvailable).
      const args = await submitWithCouncilPairing({
        storedPairing: "claude+codex",
        codexAvailable: false,
        codexObserverReviewAvailable: true, // irrelevant when CLI is absent
      });

      expect(args.councilMode).toBe("council");
      expect(args.councilPairing).toBe("claude+claude");
    });

    it("preserves claude+codex in the POST body when mixed pairing IS available", async () => {
      // When both capability flags are true the user's stored preference is
      // forwarded verbatim — the coercion must not over-correct.
      const args = await submitWithCouncilPairing({
        storedPairing: "claude+codex",
        codexAvailable: true,
        codexObserverReviewAvailable: true,
      });

      expect(args.councilMode).toBe("council");
      expect(args.councilPairing).toBe("claude+codex");
    });

    it("does not overwrite the raw localStorage preference during coercion (non-destructive)", async () => {
      // The user's original preference must survive in localStorage so that
      // if the server later re-enables the capability the pick comes back.
      await submitWithCouncilPairing({
        storedPairing: "claude+codex",
        codexAvailable: false,
        codexObserverReviewAvailable: false,
      });

      // Raw value must be intact — coercion only affects derive + POST, not storage.
      expect(localStorage.getItem("cc-council-pairing")).toBe("claude+codex");
    });
  });

  // ─── Finding #11: Council Mode unavailability reason copy ───────────────────
  //
  // When `codexAvailable === false`, the user reads a CLI-missing message (install/
  // sign-in guidance). When `codexAvailable && !codexObserverReviewAvailable`, they
  // read the observer-review-capability message. Sending the wrong copy sends the user
  // to fix the wrong problem.

  describe("Council Mode unavailability reason (#11)", () => {
    async function renderWithCodexBackend({
      codexAvailable,
      codexObserverReviewAvailable,
      councilObserverReviewReason,
    }: {
      codexAvailable: boolean;
      codexObserverReviewAvailable: boolean;
      councilObserverReviewReason?: string;
    }) {
      // Council-on now comes from the server default (Settings → Default session mode),
      // not from a sticky localStorage flag.
      mockApi.getSettings.mockResolvedValue({ linearApiKeyConfigured: true, defaultSessionMode: "council" });
      mockApi.getBackends.mockResolvedValue([
        { id: "claude", name: "Claude", available: true },
        {
          id: "codex",
          name: "Codex",
          available: codexAvailable,
          councilObserverReviewAvailable: codexObserverReviewAvailable,
          councilObserverReviewReason: councilObserverReviewReason ?? "Observer review capability is unavailable on this server.",
        },
      ]);
      render(<HomePage />);
      // Wait for async getBackends to resolve and the council toggle to appear.
      await screen.findByTestId("council-toggle");
    }

    it("shows CLI-missing copy in the disabled option when codexAvailable=false (#11)", async () => {
      // When the CLI is missing/unauthed, the user needs 'install or sign in' guidance.
      // The review-capability copy would misdirect them to fix the wrong thing.
      await renderWithCodexBackend({
        codexAvailable: false,
        codexObserverReviewAvailable: false,
      });

      // Open the pairing dropdown to reveal the disabled option's reason text.
      fireEvent.click(screen.getByTestId("pairing-trigger"));
      const codexOpt = screen.getByTestId("pairing-option-claude+codex");
      // CLI-missing copy is shown.
      expect(codexOpt.textContent).toContain("not found or not authenticated");
      // Review-capability copy must NOT appear (wrong problem).
      expect(codexOpt.textContent).not.toContain("observer review capability");
    });

    it("shows review-capability copy in the disabled option when codexAvailable=true but review unavailable (#11)", async () => {
      // When Codex is installed but the observer-review capability is off on this build,
      // the user needs guidance about that feature specifically, not about the CLI.
      await renderWithCodexBackend({
        codexAvailable: true,
        codexObserverReviewAvailable: false,
        councilObserverReviewReason: "Observer review capability is unavailable on this server.",
      });

      fireEvent.click(screen.getByTestId("pairing-trigger"));
      const codexOpt = screen.getByTestId("pairing-option-claude+codex");
      // Review-capability copy is shown.
      expect(codexOpt.textContent).toContain("Observer review capability is unavailable");
      // CLI-missing copy must NOT appear (wrong problem).
      expect(codexOpt.textContent).not.toContain("not found or not authenticated");
    });
  });
});

// ─── Accessible names and keyboard paths (aura-check uiux baseline, 2026-10-28) ──
// These controls had no accessible name or no keyboard path; the strict uiux
// gate listed them as true problems. Each test pins the fix by role + name.
describe("HomePage accessible names", () => {
  it("an attached image has a named remove button that removes it", async () => {
    const { container } = render(<HomePage />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    // Wait for real jsdom FileReader I/O; coverage load must not weaken the attachment assertion.
    const remove = await screen.findByRole("button", { name: "Remove shot.png" }, { timeout: 5000 });
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove shot.png" })).toBeNull());
  });
});

// A refreshed provider catalog must not silently replace an explicit user choice.
it("keeps an explicitly selected Codex model when the refreshed catalog changes",async()=>{
 localStorage.setItem("cc-backend","codex");
 mockApi.getBackends.mockResolvedValue([{id:"claude",name:"Claude",available:true},{id:"codex",name:"Codex",available:true}]);
 mockStoreState.dynamicBackendModels={codex:[{value:"model-a",label:"Model A",icon:""},{value:"model-b",label:"Model B",icon:""}]};
 try{
  const {rerender}=render(<HomePage/>);await screen.findByText("Model A");fireEvent.click(screen.getByText("Model A"));fireEvent.click(screen.getByRole("button",{name:"Model B"}));
  mockStoreState.dynamicBackendModels={codex:[{value:"model-new",label:"Model New",icon:""}]};rerender(<HomePage/>);
  expect(screen.getByTestId("new-session-model-picker")).toHaveTextContent("model-b");expect(screen.getByTestId("new-session-model-picker")).not.toHaveTextContent("Model New");
  const textarea=screen.getByPlaceholderText("Fix a bug, build a feature, refactor code...");
  fireEvent.change(textarea,{target:{value:"use model-b"}});
  fireEvent.keyDown(textarea,{key:"Enter"});
  await screen.findByText(/selected Codex model is no longer available/);
  expect(createSessionStreamMock).not.toHaveBeenCalled();
 }finally{mockStoreState.dynamicBackendModels={};}
});
