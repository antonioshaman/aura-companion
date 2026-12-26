vi.mock("./codex-model-refresh.js", () => ({ refreshCodexModels: vi.fn().mockResolvedValue("ok") }));
import { refreshCodexModels } from "./codex-model-refresh.js";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

// Mock auth-manager so all test requests pass the auth middleware
vi.mock("./auth-manager.js", async (importOriginal) => ({
  // Real loopback/proxy-header predicate so the localhost-bypass tests
  // exercise the production logic, not a stub.
  isDirectLocalRequest: (await importOriginal<typeof import("./auth-manager.js")>()).isDirectLocalRequest,
  verifyToken: vi.fn(() => true),
  getToken: vi.fn(() => "test-token-for-routes"),
  getLanAddress: vi.fn(() => "192.168.1.100"),
  _resetForTest: vi.fn(),
}));

// Mock env-manager and git-utils modules before any imports
vi.mock("./env-manager.js", () => ({
  listEnvs: vi.fn(() => []),
  getEnv: vi.fn(() => null),
  createEnv: vi.fn(),
  updateEnv: vi.fn(),
  deleteEnv: vi.fn(),
}));

// Mock sandbox-manager — sandboxes now own Docker/container config (separated from envs)
vi.mock("./sandbox-manager.js", () => ({
  listSandboxes: vi.fn(() => []),
  getSandbox: vi.fn(() => null),
  createSandbox: vi.fn(),
  updateSandbox: vi.fn(),
  deleteSandbox: vi.fn(() => false),
}));

vi.mock("./prompt-manager.js", () => ({
  listPrompts: vi.fn(() => []),
  getPrompt: vi.fn(() => null),
  createPrompt: vi.fn(),
  updatePrompt: vi.fn(),
  deletePrompt: vi.fn(() => false),
}));

vi.mock("node:child_process", () => ({
  execSync: vi.fn(() => ""),
  execFileSync: vi.fn(() => ""),
}));

const mockResolveBinary = vi.hoisted(() => vi.fn((_name: string) => null as string | null));
const mockProbePairingCapability = vi.hoisted(() => vi.fn(async (): Promise<any> => ({
  primary: { binary: "claude", available: false, reason: "Claude unavailable" },
  observer: { binary: "codex", available: false, reason: "Codex unavailable" },
  supported: false,
})));
vi.mock("./path-resolver.js", () => ({
  resolveBinary: mockResolveBinary,
}));
vi.mock("./preflight-probe.js", () => ({
  probePairingCapability: mockProbePairingCapability,
}));
// Host sign-in detection reads real credential files / env; mock it so the
// /backends assertions are deterministic. Default: both unauthorized.
const mockGetClaudeAuthStatus = vi.hoisted(() => vi.fn(() => ({ authState: "unauthorized" }) as any));
const mockGetCodexAuthStatus = vi.hoisted(() => vi.fn(() => ({ authState: "unauthorized" }) as any));
vi.mock("./host-auth-status.js", () => ({
  getClaudeAuthStatus: mockGetClaudeAuthStatus,
  getCodexAuthStatus: mockGetCodexAuthStatus,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ""),
  };
});

vi.mock("./git-utils.js", () => ({
  getRepoInfo: vi.fn(() => null),
  listBranches: vi.fn(() => []),
  listWorktrees: vi.fn(() => []),
  ensureWorktree: vi.fn(),
  gitFetch: vi.fn(() => ({ success: true, output: "" })),
  gitPull: vi.fn(() => ({ success: true, output: "" })),
  checkoutBranch: vi.fn(),
  checkoutOrCreateBranch: vi.fn(() => ({ created: false })),
  removeWorktree: vi.fn(),
  isWorktreeDirty: vi.fn(() => false),
}));

vi.mock("./session-names.js", () => ({
  getName: vi.fn(() => undefined),
  setName: vi.fn(),
  getAllNames: vi.fn(() => ({})),
  removeName: vi.fn(),
  _resetForTest: vi.fn(),
}));

// PLAN-aura-dynamic-model-list Task 7: mock the cache module so route tests
// drive HTTP-status-mapping behaviour without hitting api.anthropic.com.
// Default return is `no-key` (matches the default empty-anthropicApiKey
// settings mock); per-test `mockResolvedValueOnce` overrides for happy-path
// and error cases.
vi.mock("./anthropic-models-cache.js", () => ({
  getAnthropicModels: vi.fn(async () => ({ kind: "no-key" as const })),
}));

// Model-registry Task 3: mock the pure registry lookup so the `/models`
// enrichment is deterministic and decoupled from disk (no ~/.companion read on
// the test box). Default returns null = "not in registry" so the pre-existing
// catalog assertions stay unenriched; per-test `mockReturnValueOnce` injects an
// annotated entry to exercise the additive status/replacement overlay.
vi.mock("./model-registry.js", () => ({
  lookupModel: vi.fn(() => null),
}));

// Observed-working model store: mocked so routes never read the operator's
// real ~/.companion/verified-models.json. Default = no store wired (null).
vi.mock("./verified-models.js", () => ({
  getVerifiedModelStore: vi.fn(() => null),
}));

vi.mock("./settings-manager.js", () => ({
  DEFAULT_ANTHROPIC_MODEL: "claude-sonnet-4-6",
  getSettings: vi.fn(() => ({
    anthropicApiKey: "",
    anthropicModel: "claude-sonnet-4-6",
    linearApiKey: "",
    linearAutoTransition: false,
    linearAutoTransitionStateId: "",
    linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
    linearOAuthClientId: "",
    linearOAuthClientSecret: "",
    linearOAuthWebhookSecret: "",
    linearOAuthAccessToken: "",
    linearOAuthRefreshToken: "",
    claudeCodeOAuthToken: "",
    openaiApiKey: "",
    onboardingCompleted: false,
    aiValidationEnabled: false,
    aiValidationAutoApprove: true,
    aiValidationAutoDeny: false,
    publicUrl: "",
    updateChannel: "stable",
    dockerAutoUpdate: false,
    telemetryEnabled: false,
    defaultSessionMode: "solo" as const,
    kbAutoPrime: false,
    uiuxToolkit: true,
    autoResumeAfterLimit: true,
    councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
    kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
    diagnosticsMemoryReport: false,
    expectedPlans: {},
    updatedAt: 0,
  })),
  updateSettings: vi.fn((patch) => ({
    anthropicApiKey: patch.anthropicApiKey ?? "",
    anthropicModel: patch.anthropicModel ?? "claude-sonnet-4-6",
    linearApiKey: patch.linearApiKey ?? "",
    linearAutoTransition: patch.linearAutoTransition ?? false,
    linearAutoTransitionStateId: patch.linearAutoTransitionStateId ?? "",
    linearAutoTransitionStateName: patch.linearAutoTransitionStateName ?? "",
    linearArchiveTransition: patch.linearArchiveTransition ?? false,
    linearArchiveTransitionStateId: patch.linearArchiveTransitionStateId ?? "",
    linearArchiveTransitionStateName: patch.linearArchiveTransitionStateName ?? "",
    linearOAuthClientId: patch.linearOAuthClientId ?? "",
    linearOAuthClientSecret: patch.linearOAuthClientSecret ?? "",
    linearOAuthWebhookSecret: patch.linearOAuthWebhookSecret ?? "",
    linearOAuthAccessToken: patch.linearOAuthAccessToken ?? "",
    linearOAuthRefreshToken: patch.linearOAuthRefreshToken ?? "",
    aiValidationEnabled: patch.aiValidationEnabled ?? false,
    aiValidationAutoApprove: patch.aiValidationAutoApprove ?? true,
    aiValidationAutoDeny: patch.aiValidationAutoDeny ?? false,
    publicUrl: patch.publicUrl ?? "",
    updateChannel: patch.updateChannel ?? "stable",
    dockerAutoUpdate: patch.dockerAutoUpdate ?? false,
    telemetryEnabled: patch.telemetryEnabled ?? true,
    defaultSessionMode: patch.defaultSessionMode ?? "solo",
    kbAutoPrime: patch.kbAutoPrime ?? false,
    autoResumeAfterLimit: patch.autoResumeAfterLimit ?? true,
    councilSecondReviewer: patch.councilSecondReviewer ?? { reviewer: "off" as const, scope: "review-implement" as const },
    kbAnalysis: patch.kbAnalysis ?? { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
    diagnosticsMemoryReport: patch.diagnosticsMemoryReport ?? false,
    expectedPlans: patch.expectedPlans ?? {},
    updatedAt: Date.now(),
  })),
}));

const mockGetLinearIssue = vi.hoisted(() => vi.fn(() => undefined as any));
vi.mock("./session-linear-issues.js", () => ({
  getLinearIssue: mockGetLinearIssue,
  setLinearIssue: vi.fn(),
  removeLinearIssue: vi.fn(),
  getAllLinearIssues: vi.fn(() => ({})),
  _resetForTest: vi.fn(),
}));

const mockTransitionLinearIssue = vi.hoisted(() => vi.fn(async () => ({ ok: true, issue: { id: "i1", identifier: "ENG-1", stateName: "Backlog", stateType: "backlog" } } as { ok: boolean; error?: string; issue?: { id: string; identifier: string; stateName: string; stateType: string } })));
const mockFetchLinearTeamStates = vi.hoisted(() => vi.fn(async () => [
  { id: "team-1", key: "ENG", name: "Engineering", states: [
    { id: "state-backlog", name: "Backlog", type: "backlog" },
    { id: "state-inprogress", name: "In Progress", type: "started" },
    { id: "state-done", name: "Done", type: "completed" },
  ] },
]));
vi.mock("./routes/linear-routes.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./routes/linear-routes.js")>();
  return {
    ...actual,
    transitionLinearIssue: mockTransitionLinearIssue,
    fetchLinearTeamStates: mockFetchLinearTeamStates,
  };
});

vi.mock("./linear-project-manager.js", () => ({
  listMappings: vi.fn(() => []),
  getMapping: vi.fn(() => null),
  upsertMapping: vi.fn((repoRoot: string, data: { projectId: string; projectName: string }) => ({
    repoRoot,
    ...data,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })),
  removeMapping: vi.fn(() => false),
  _resetForTest: vi.fn(),
}));

// Mock linear-connections to isolate from the file-based connection store.
// resolveApiKey returns a valid key by default; tests that need "no key"
// override it to return null.
vi.mock("./linear-connections.js", () => ({
  listConnections: vi.fn(() => []),
  getConnection: vi.fn(() => null),
  getDefaultConnection: vi.fn(() => null),
  createConnection: vi.fn(),
  updateConnection: vi.fn(),
  deleteConnection: vi.fn(),
  resolveApiKey: vi.fn(() => ({ apiKey: "lin_api_123", connectionId: "test-conn" })),
  _resetForTest: vi.fn(),
}));

vi.mock("./codex-container-auth.js", () => ({
  hasContainerCodexAuth: vi.fn(() => false),
}));

const mockDiscoverClaudeSessions = vi.hoisted(() => vi.fn(
  (_options?: { limit?: number }) =>
    [] as Array<{
      sessionId: string;
      cwd: string;
      gitBranch?: string;
      slug?: string;
      lastActivityAt: number;
      sourceFile: string;
    }>
));
vi.mock("./claude-session-discovery.js", () => ({
  discoverClaudeSessions: mockDiscoverClaudeSessions,
}));

const mockGetClaudeSessionHistoryPage = vi.hoisted(() => vi.fn(
  (_options?: { sessionId: string; limit?: number; cursor?: number }) =>
    null as {
      sourceFile: string;
      nextCursor: number;
      hasMore: boolean;
      totalMessages: number;
      messages: Array<{ id: string; role: "user" | "assistant"; content: string; timestamp: number }>;
    } | null
));
vi.mock("./claude-session-history.js", () => ({
  getClaudeSessionHistoryPage: mockGetClaudeSessionHistoryPage,
}));

const mockGetUsageLimits = vi.hoisted(() => vi.fn());

vi.mock("./usage-limits.js", () => ({
  getUsageLimits: mockGetUsageLimits,
}));

// Mock image-pull-manager — default: images are always ready
const mockImagePullIsReady = vi.hoisted(() => vi.fn(() => true));
interface MockImagePullState {
  image: string;
  status: "idle" | "pulling" | "ready" | "error";
  progress: string[];
  error?: string;
  startedAt?: number;
  completedAt?: number;
}
const mockImagePullGetState = vi.hoisted(() => vi.fn(
  (image: string): MockImagePullState => ({
    image,
    status: "ready",
    progress: [],
  })
));
const mockImagePullEnsureImage = vi.hoisted(() => vi.fn());
const mockImagePullWaitForReady = vi.hoisted(() => vi.fn(async () => true));
const mockImagePullPull = vi.hoisted(() => vi.fn());
const mockImagePullOnProgress = vi.hoisted(() => vi.fn(() => () => {}));

vi.mock("./image-pull-manager.js", () => ({
  imagePullManager: {
    isReady: mockImagePullIsReady,
    getState: mockImagePullGetState,
    ensureImage: mockImagePullEnsureImage,
    waitForReady: mockImagePullWaitForReady,
    pull: mockImagePullPull,
    onProgress: mockImagePullOnProgress,
  },
}));

import { Hono } from "hono";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRoutes, getCachedPairingCapability, __resetPairingCacheForTests } from "./routes.js";
import * as envManager from "./env-manager.js";
import * as sandboxManager from "./sandbox-manager.js";
import * as promptManager from "./prompt-manager.js";
import * as gitUtils from "./git-utils.js";
import * as sessionNames from "./session-names.js";
import * as settingsManager from "./settings-manager.js";
import * as anthropicModelsCache from "./anthropic-models-cache.js";
import * as modelRegistry from "./model-registry.js";
import * as verifiedModels from "./verified-models.js";
import * as linearProjectManager from "./linear-project-manager.js";
import { resolveApiKey } from "./linear-connections.js";
import { containerManager } from "./container-manager.js";
import { _resetServerLayerFlagsForTest } from "./layer-flags.js";

// ─── Mock factories ──────────────────────────────────────────────────────────

function createMockLauncher() {
  return {
    launch: vi.fn(() => ({
      sessionId: "session-1",
      state: "starting",
      cwd: "/test",
      createdAt: Date.now(),
    })),
    kill: vi.fn(async () => true),
    relaunch: vi.fn(async () => ({ ok: true })),
    listSessions: vi.fn(() => []),
    getSession: vi.fn(),
    setArchived: vi.fn(),
    removeSession: vi.fn(),
    // Sweep orphans (Tasks 6/7)
    getStoreDirectory: vi.fn(() => null),
    markSweptTerminal: vi.fn(),
  } as any;
}

function createMockBridge() {
  return {
    closeSession: vi.fn(),
    getSession: vi.fn(() => null),
    getAllSessions: vi.fn(() => []),
    hasConnectedBackend: vi.fn(() => false),
    getCodexRateLimits: vi.fn(() => null),
    markContainerized: vi.fn(),
    prePopulateCommands: vi.fn(),
    broadcastNameUpdate: vi.fn(),
    injectSystemPrompt: vi.fn(),
    setPickupDraft: vi.fn(),
  } as any;
}

function createMockStore() {
  return {
    setArchived: vi.fn(() => true),
  } as any;
}

function createMockTracker() {
  return {
    addMapping: vi.fn(),
    getBySession: vi.fn(() => null),
    removeBySession: vi.fn(),
    isWorktreeInUse: vi.fn(() => false),
  } as any;
}

function createMockOrchestrator() {
  return {
    createSession: vi.fn(async () => ({
      ok: true,
      session: { sessionId: "session-1", state: "starting", cwd: "/test", createdAt: Date.now() },
    })),
    createSessionStreaming: vi.fn(async () => ({
      ok: true,
      session: { sessionId: "session-1", state: "starting", cwd: "/test", createdAt: Date.now() },
    })),
    createCouncilGroup: vi.fn(async () => ({
      ok: true,
      sessionGroupId: "grp_test_council",
      primary: { sessionId: "sess_orch", state: "starting", cwd: "/test", createdAt: Date.now(), backendType: "claude" },
      observer: { sessionId: "sess_obs", state: "starting", cwd: "/test", createdAt: Date.now(), backendType: "codex" },
    })),
    killSession: vi.fn(async () => ({ ok: true })),
    relaunchSession: vi.fn(async () => ({ ok: true })),
    deleteSession: vi.fn(async () => ({ ok: true })),
    archiveSession: vi.fn(async () => ({ ok: true })),
    unarchiveSession: vi.fn(() => ({ ok: true })),
    clearAutoRelaunchCount: vi.fn(),
    getSession: vi.fn(),
    getCouncilGroupBySessionId: vi.fn(() => null),
    getAllGroupsForBootstrap: vi.fn(() => [] as Array<{ sessionGroupId: string }>),
    getGroupSecondReviewer: vi.fn(),
    setGroupSecondReviewer: vi.fn(() => ({ ok: true })),
    // Sweep orphans (Tasks 5/6)
    listOrphanTimers: vi.fn(() => []),
    clearOrphanTimer: vi.fn(),
  } as any;
}

// ─── Test setup ──────────────────────────────────────────────────────────────

let app: Hono;
let orchestrator: ReturnType<typeof createMockOrchestrator>;
let launcher: ReturnType<typeof createMockLauncher>;
let bridge: ReturnType<typeof createMockBridge>;
let sessionStore: ReturnType<typeof createMockStore>;
let tracker: ReturnType<typeof createMockTracker>;
let terminalManager: { getInfo: ReturnType<typeof vi.fn>; spawn: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.clearAllMocks();
  // Re-establish default return value for resolveApiKey after clearAllMocks
  vi.mocked(resolveApiKey).mockReturnValue({ apiKey: "lin_api_123", connectionId: "test-conn" });
  // Reset the pairing capability cache between tests so that cached results
  // from one test (e.g. the "both available" case) do not bleed into the next
  // test which may mock probePairingCapability to return a different value.
  __resetPairingCacheForTests();
  mockDiscoverClaudeSessions.mockReturnValue([]);
  mockGetClaudeSessionHistoryPage.mockReturnValue(null);
  orchestrator = createMockOrchestrator();
  launcher = createMockLauncher();
  bridge = createMockBridge();
  sessionStore = createMockStore();
  tracker = createMockTracker();
  terminalManager = { getInfo: vi.fn(() => null), spawn: vi.fn(() => ""), kill: vi.fn() };
  app = new Hono();
  app.route("/api", createRoutes(orchestrator, launcher, bridge, terminalManager as any));

  // Default no-op mocks for container workspace isolation (called during container session creation)
  vi.spyOn(containerManager, "copyWorkspaceToContainer").mockResolvedValue(undefined);
  vi.spyOn(containerManager, "reseedGitAuth").mockImplementation(() => {});

  // Default: images are always ready via pull manager
  mockImagePullIsReady.mockReturnValue(true);
  mockImagePullGetState.mockImplementation((image: string) => ({
    image,
    status: "ready" as const,
    progress: [],
  }));
  mockImagePullWaitForReady.mockResolvedValue(true);
});

describe("POST /api/terminal/kill", () => {
  it("returns 400 when terminalId is missing", async () => {
    const res = await app.request("/api/terminal/kill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    expect(terminalManager.kill).not.toHaveBeenCalled();
  });

  it("kills only the requested terminal", async () => {
    const res = await app.request("/api/terminal/kill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ terminalId: "term-1" }),
    });

    expect(res.status).toBe(200);
    expect(terminalManager.kill).toHaveBeenCalledWith("term-1");
  });
});

// ─── Sessions ────────────────────────────────────────────────────────────────

describe("POST /api/sessions/create", () => {
  // Route delegates to orchestrator.createSession — detailed orchestration logic
  // (env resolution, git ops, container creation, etc.) is tested in session-orchestrator.test.ts.
  // Route tests verify correct delegation and HTTP response mapping.

  it("delegates to orchestrator and returns session info on success", async () => {
    orchestrator.createSession.mockResolvedValue({
      ok: true,
      session: { sessionId: "session-1", state: "starting", cwd: "/test", createdAt: Date.now() },
    });

    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-4-6", cwd: "/test" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ sessionId: "session-1", state: "starting", cwd: "/test" });
    expect(orchestrator.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-sonnet-4-6", cwd: "/test" }),
    );
  });

  it("passes the full request body through to orchestrator", async () => {
    const body = {
      cwd: "/test",
      resumeSessionAt: "  prior-session-123  ",
      forkSession: true,
      backend: "codex",
      branch: "feat",
      useWorktree: true,
      envSlug: "production",
      sandboxEnabled: true,
      sandboxSlug: "my-sandbox",
    };
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(res.status).toBe(200);
    // Public create routes add the worktree-isolation default (`auto`).
    expect(orchestrator.createSession).toHaveBeenCalledWith({ ...body, isolation: "auto" });
  });

  // aura-diet 2026-10: a plain create is SOLO (never routed to the council
  // pair path) and the KB auto-prime directive follows the server setting.
  it("plain create stays solo and carries no kbAutoPrime while the setting is off", async () => {
    orchestrator.createSession.mockResolvedValue({
      ok: true,
      session: { sessionId: "s-solo", state: "starting", cwd: "/test", createdAt: Date.now() },
    });
    await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test" }),
    });
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
    const arg = orchestrator.createSession.mock.calls.at(-1)![0];
    expect(arg).not.toHaveProperty("kbAutoPrime");
    expect(arg).not.toHaveProperty("councilMode");
  });

  it("forwards kbAutoPrime: true when the server setting is on", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValueOnce({
      ...settingsManager.getSettings(),
      kbAutoPrime: true,
    });
    orchestrator.createSession.mockResolvedValue({
      ok: true,
      session: { sessionId: "s-kb", state: "starting", cwd: "/test", createdAt: Date.now() },
    });
    await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test" }),
    });
    expect(orchestrator.createSession).toHaveBeenLastCalledWith({ cwd: "/test", kbAutoPrime: true, isolation: "auto" });
  });

  it("returns error status from orchestrator on failure", async () => {
    orchestrator.createSession.mockResolvedValue({
      ok: false,
      error: "Invalid backend: invalid-backend",
      status: 400,
    });

    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test", backend: "invalid-backend" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("Invalid backend");
  });

  it("returns 500 status from orchestrator on internal errors", async () => {
    orchestrator.createSession.mockResolvedValue({
      ok: false,
      error: "CLI binary not found",
      status: 500,
    });

    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test" }),
    });

    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toContain("CLI binary not found");
  });

  it("returns 503 from orchestrator on container startup failure", async () => {
    orchestrator.createSession.mockResolvedValue({
      ok: false,
      error: "Docker is required but container startup failed",
      status: 503,
    });

    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test", sandboxEnabled: true }),
    });

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toContain("Docker is required");
  });

  it("handles empty request body gracefully", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json",
    });

    // Route catches JSON parse errors and defaults to {} (+ isolation default)
    expect(res.status).toBe(200);
    expect(orchestrator.createSession).toHaveBeenCalledWith({ isolation: "auto" });
  });

  // Worktree isolation: the public route defaults to `auto` (isolate only
  // when another live session uses the same tree) and validates the field.
  it("defaults isolation to auto and forwards an explicit opt-out", async () => {
    await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test", isolation: "shared" }),
    });
    expect(orchestrator.createSession).toHaveBeenCalledWith(expect.objectContaining({ isolation: "shared" }));
  });

  it("rejects an unknown isolation value with 400", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test", isolation: "sometimes" }),
    });
    expect(res.status).toBe(400);
    expect(orchestrator.createSession).not.toHaveBeenCalled();
  });
});

describe("GET /api/sessions/isolation-preview", () => {
  it("returns the orchestrator preview for cwd", async () => {
    const preview = {
      isGitRepo: true, repoRoot: "/repo", liveSessions: [{ sessionId: "s9" }], recommended: "isolate",
      worktreesBaseDir: "/wt", warnings: [], repoServiceUnits: [],
    };
    orchestrator.previewIsolation = vi.fn(() => preview);
    const res = await app.request("/api/sessions/isolation-preview?cwd=%2Frepo");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(preview);
    expect(orchestrator.previewIsolation).toHaveBeenCalledWith("/repo");
  });

  it("requires cwd", async () => {
    const res = await app.request("/api/sessions/isolation-preview");
    expect(res.status).toBe(400);
  });
});

describe("POST /api/sessions/create — Council Mode branch", () => {
  it("delegates to createCouncilGroup when councilMode='council' with valid pairing", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        model: "claude-sonnet-4-6",
        councilMode: "council",
        councilPairing: "claude+claude",
      }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.sessionGroupId).toBe("grp_test_council");
    expect(json.primary.sessionId).toBe("sess_orch");
    expect(json.observer.sessionId).toBe("sess_obs");
    expect(orchestrator.createCouncilGroup).toHaveBeenCalledWith({
      pairing: "claude+claude",
      base: { cwd: "/work/repo", model: "claude-sonnet-4-6" },
    });
    // The single-session createSession path MUST NOT be exercised in this branch.
    expect(orchestrator.createSession).not.toHaveBeenCalled();
  });

  it("strips councilMode/councilPairing from the base body forwarded to the coordinator", async () => {
    await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        envSlug: "production",
        councilMode: "council",
        councilPairing: "claude+codex",
      }),
    });
    const callArg = orchestrator.createCouncilGroup.mock.calls[0]![0]!;
    expect(callArg.base).not.toHaveProperty("councilMode");
    expect(callArg.base).not.toHaveProperty("councilPairing");
    expect(callArg.base.envSlug).toBe("production");
  });

  it("rejects an invalid pairing with 400 BEFORE invoking the coordinator", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        councilMode: "council",
        councilPairing: "claude+gpt",
      }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/Invalid pairing/);
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
  });

  it("rejects a missing pairing with 400", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        councilMode: "council",
      }),
    });
    expect(res.status).toBe(400);
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
  });

  // P6/FIX-H-MODEL: `observerModel` pins the observer half (the Codex side
  // of claude+codex can't run the Claude `model`). It travels as a top-level
  // request field — never inside `base`, which createSession spreads into
  // BOTH halves.
  it("forwards observerModel top-level (not in base) to the coordinator", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        model: "claude-opus-5-5",
        observerModel: "gpt-5.5",
        councilMode: "council",
        councilPairing: "claude+codex",
      }),
    });
    expect(res.status).toBe(200);
    expect(orchestrator.createCouncilGroup).toHaveBeenCalledWith({
      pairing: "claude+codex",
      base: { cwd: "/work/repo", model: "claude-opus-5-5" },
      observerModel: "gpt-5.5",
    });
  });

  // A malformed pin is a 400, not a silent drop: dropping it would spawn the
  // observer on a different model than the caller asked for.
  it.each([[""], ["   "], [42], [{ slug: "gpt-5.5" }]])("rejects observerModel=%j with 400", async (observerModel) => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/work/repo", observerModel, councilMode: "council", councilPairing: "claude+codex" }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Invalid observerModel/);
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
  });

  it("propagates coordinator failure error+status to the client", async () => {
    orchestrator.createCouncilGroup.mockResolvedValueOnce({
      ok: false,
      error: "unsupported pairing: claude+codex",
      status: 400,
    });
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        councilMode: "council",
        councilPairing: "claude+codex",
      }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/unsupported pairing/);
  });
});

// ─── Council Mode — group REST bootstrap (PR #68) ─────────────────────────
//
// Closes `docs/history/BUG-council-mode-group-rest-bootstrap-gap.md`. Browser app-mount
// fetches this endpoint to repopulate `groupBySessionId` so the Sidebar
// glyph + role suffix renders correctly even when the original
// `group:created` push was lost across reload.
describe("GET /api/groups", () => {
  it("returns the empty groups array when the orchestrator has no live council pairs", async () => {
    // Default mock: getAllGroupsForBootstrap returns []. Tests the
    // server-cold-start path where no Council Mode pair has ever been
    // created (coordinator is null inside the orchestrator).
    const res = await app.request("/api/groups", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ groups: [] });
    expect(orchestrator.getAllGroupsForBootstrap).toHaveBeenCalledTimes(1);
  });

  it("wraps the orchestrator's group snapshot under a `groups` key with the wire shape intact", async () => {
    // Mirror the BrowserGroupRecord wire shape produced by
    // `buildBrowserGroupRecord`. The route's only job is to forward the
    // orchestrator's snapshot unchanged under a `groups` key — symmetric
    // to `GET /api/groups/:groupId/findings` (PR #61).
    const wire = [
      {
        sessionGroupId: "grp_r1",
        primarySessionId: "orch_r1",
        observerSessionId: "obs_r1",
        pairing: "claude+claude",
        status: "active",
        wakeTimeoutMs: 90_000,
      },
      {
        sessionGroupId: "grp_r2",
        primarySessionId: "orch_r2",
        observerSessionId: "obs_r2",
        pairing: "claude+codex",
        status: "degraded",
        wakeTimeoutMs: 90_000,
      },
    ];
    orchestrator.getAllGroupsForBootstrap.mockReturnValue(wire);

    const res = await app.request("/api/groups", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ groups: wire });
  });

  // The route delegates filtering policy to the orchestrator
  // (`getAllGroupsForBootstrap` filters archived). This test pins the
  // boundary: the route does NOT add its own filter — if a test feeds it
  // an archived record, that record passes through. The protection lives
  // ONE level deeper. Catches a future refactor that double-filters or
  // shifts policy to this layer (which would diverge from where the unit
  // tests on `getAllGroupsForBootstrap` actually assert behaviour).
  it("forwards the orchestrator's snapshot verbatim — does not add a second visibility filter at the route layer", async () => {
    const wire = [
      { sessionGroupId: "grp_x", primarySessionId: "o", observerSessionId: "v", pairing: "claude+claude", status: "archived", wakeTimeoutMs: 90_000 },
    ];
    orchestrator.getAllGroupsForBootstrap.mockReturnValue(wire);
    const res = await app.request("/api/groups", { method: "GET" });
    const json = await res.json();
    expect(json.groups).toEqual(wire);
  });
});

// B2b (meta-diet): the browser persists a human dismissal of an observer STOP.
// The route only validates the body shape and maps orchestrator outcomes to
// HTTP; matching / persistence is covered in observer-disputes.test.ts and the
// orchestrator's B2b test.
describe("POST /api/groups/:groupId/disputes", () => {
  const post = (body: unknown, groupId = "grp_x") =>
    app.request(`/api/groups/${groupId}/disputes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("forwards claim, evidence_path and finding_id and returns the add outcome", async () => {
    orchestrator.disputeObserverFinding = vi.fn(() => ({ ok: true, added: true }));
    const res = await post({ claim: "c", evidence_path: "src/a.ts", finding_id: "fnd_1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, added: true });
    expect(orchestrator.disputeObserverFinding).toHaveBeenCalledWith("grp_x", { claim: "c", evidencePath: "src/a.ts", findingId: "fnd_1" });
  });

  it("rejects a malformed body with 400 without touching the orchestrator", async () => {
    orchestrator.disputeObserverFinding = vi.fn();
    expect((await post({ claim: 1, evidence_path: "a" })).status).toBe(400);
    expect((await post({ claim: "c" })).status).toBe(400);
    expect((await post({ claim: "c", evidence_path: "a", finding_id: 5 })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect(orchestrator.disputeObserverFinding).not.toHaveBeenCalled();
  });

  it("maps unknown group to 404, invalid input to 400 and persistence failure to 500", async () => {
    orchestrator.disputeObserverFinding = vi.fn(() => ({ ok: false, reason: "unknown_group" }));
    expect((await post({ claim: "c", evidence_path: "a" })).status).toBe(404);
    orchestrator.disputeObserverFinding = vi.fn(() => ({ ok: false, reason: "invalid_input" }));
    expect((await post({ claim: "", evidence_path: "a" })).status).toBe(400);
    orchestrator.disputeObserverFinding = vi.fn(() => ({ ok: false, reason: "persist_failed" }));
    expect((await post({ claim: "c", evidence_path: "a" })).status).toBe(500);
  });
});

// W15 multi-model review: the pair's second-opinion setting over REST, and the
// create-time choice. The routes validate strictly (a malformed choice is a
// 400, never silently "off") and map orchestrator outcomes to HTTP; the
// persistence itself is covered in second-reviewer-config.test.ts.
describe("council second-opinion reviewer routes", () => {
  const put = (body: unknown, groupId = "grp_x") =>
    app.request(`/api/groups/${groupId}/second-reviewer`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("PUT validates and stores the pair's setting", async () => {
    orchestrator.setGroupSecondReviewer = vi.fn(() => ({ ok: true }));
    const res = await put({ reviewer: { backend: "claude", model: "sonnet" }, scope: "all" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reviewer: { backend: "claude", model: "sonnet" }, scope: "all", source: "group" });
    expect(orchestrator.setGroupSecondReviewer).toHaveBeenCalledWith("grp_x", { reviewer: { backend: "claude", model: "sonnet" }, scope: "all" });
  });

  it("PUT rejects malformed choices with 400 and maps unknown group to 404", async () => {
    orchestrator.setGroupSecondReviewer = vi.fn(() => ({ ok: true }));
    expect((await put({ reviewer: "maybe" })).status).toBe(400);
    expect((await put({ reviewer: { backend: "gemini" } })).status).toBe(400);
    expect((await put({ scope: "all" })).status).toBe(400);
    expect((await put({ reviewer: "auto", scope: "plans" })).status).toBe(400);
    expect(orchestrator.setGroupSecondReviewer).not.toHaveBeenCalled();
    orchestrator.setGroupSecondReviewer = vi.fn(() => ({ ok: false, reason: "unknown_group" }));
    expect((await put({ reviewer: "off" })).status).toBe(404);
  });

  it("GET returns the effective setting and its source", async () => {
    orchestrator.getGroupSecondReviewer = vi.fn(() => ({ ok: true, config: { reviewer: "auto", scope: "review-implement" }, source: "global" }));
    const res = await app.request("/api/groups/grp_x/second-reviewer");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reviewer: "auto", scope: "review-implement", source: "global" });
    orchestrator.getGroupSecondReviewer = vi.fn(() => ({ ok: false, reason: "unknown_group" }));
    expect((await app.request("/api/groups/grp_x/second-reviewer")).status).toBe(404);
  });

  // The create-time choice is stripped from the spawn body and persisted for
  // the new pair; a malformed one fails the create before anything spawns.
  it("council create forwards secondReviewer to the pair, never into the spawn body", async () => {
    orchestrator.setGroupSecondReviewer = vi.fn(() => ({ ok: true }));
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/work/repo", councilMode: "council", councilPairing: "claude+codex", secondReviewer: "auto" }),
    });
    expect(res.status).toBe(200);
    const callArg = orchestrator.createCouncilGroup.mock.calls.at(-1)![0]!;
    expect(callArg.base).not.toHaveProperty("secondReviewer");
    expect(orchestrator.setGroupSecondReviewer).toHaveBeenCalledWith("grp_test_council", { reviewer: "auto", scope: "review-implement" });

    orchestrator.createCouncilGroup.mockClear();
    const bad = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/work/repo", councilMode: "council", councilPairing: "claude+codex", secondReviewer: { backend: "x" } }),
    });
    expect(bad.status).toBe(400);
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
  });

  it("PUT /api/settings validates councilSecondReviewer strictly", async () => {
    const bad = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ councilSecondReviewer: { reviewer: "sometimes" } }),
    });
    expect(bad.status).toBe(400);
    vi.mocked(settingsManager.updateSettings).mockImplementationOnce((patch) => ({
      ...settingsManager.getSettings(),
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    }) as never);
    const ok = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ councilSecondReviewer: { reviewer: "auto", scope: "all" } }),
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()).councilSecondReviewer).toEqual({ reviewer: "auto", scope: "all" });
  });

  // Diagnostics spec §3.2: KB-analysis thresholds are strict at the boundary —
  // a 0 threshold (analysis due every hour) or a non-boolean memory flag is a
  // 400, and a valid object round-trips.
  it("PUT /api/settings validates kbAnalysis and diagnosticsMemoryReport strictly", async () => {
    for (const body of [
      { kbAnalysis: { newEntriesThreshold: 0, sessionsThreshold: 25, maxAgeDays: 14 } },
      { kbAnalysis: { newEntriesThreshold: 10 } },
      { diagnosticsMemoryReport: "yes" },
    ]) {
      const bad = await app.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(bad.status).toBe(400);
    }
    vi.mocked(settingsManager.updateSettings).mockImplementationOnce((patch) => ({
      ...settingsManager.getSettings(),
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    }) as never);
    const ok = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kbAnalysis: { newEntriesThreshold: 5, sessionsThreshold: 40, maxAgeDays: 7 },
        diagnosticsMemoryReport: true,
      }),
    });
    expect(ok.status).toBe(200);
    const json = await ok.json();
    expect(json.kbAnalysis).toEqual({ newEntriesThreshold: 5, sessionsThreshold: 40, maxAgeDays: 7 });
    expect(json.diagnosticsMemoryReport).toBe(true);
  });

  // LLM auth phase 2 task 7 (D7): the expected plan is a closed list per
  // provider. An off-list plan or an unknown provider is a 400; null removes an
  // expectation; the stored value is the canonical lower-case plan.
  it("PUT /api/settings validates expectedPlans against the closed list and round-trips it", async () => {
    for (const body of [
      { expectedPlans: { claude: "plus" } },
      { expectedPlans: { gemini: "pro" } },
      { expectedPlans: "max" },
    ]) {
      const bad = await app.request("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(bad.status, JSON.stringify(body)).toBe(400);
    }
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();

    vi.mocked(settingsManager.updateSettings).mockImplementationOnce((patch) => ({
      ...settingsManager.getSettings(),
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    }) as never);
    const ok = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedPlans: { claude: "MAX", codex: null } }),
    });
    expect(ok.status).toBe(200);
    expect(vi.mocked(settingsManager.updateSettings).mock.calls[0][0].expectedPlans).toEqual({ claude: "max" });
    expect((await ok.json()).expectedPlans).toEqual({ claude: "max" });
  });
});

// FIX-AP-1: "Dismiss for now" releases a STOP's hold on auto-proceed. The
// route validates the body and maps controller outcomes to HTTP; the hold
// semantics are covered in council-auto-proceed-wiring.test.ts.
describe("POST /api/groups/:groupId/stops/resolve", () => {
  const post = (body: unknown, groupId = "grp_x") =>
    app.request(`/api/groups/${groupId}/stops/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("forwards the finding id and returns the release outcome", async () => {
    orchestrator.resolveObserverStop = vi.fn(() => ({ ok: true, released: true, persisted: true }));
    const res = await post({ finding_id: "fnd_1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, released: true, persisted: true });
    expect(orchestrator.resolveObserverStop).toHaveBeenCalledWith("grp_x", "fnd_1");
  });

  it("rejects a malformed body with 400 without touching the orchestrator", async () => {
    orchestrator.resolveObserverStop = vi.fn();
    expect((await post({})).status).toBe(400);
    expect((await post({ finding_id: 5 })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect(orchestrator.resolveObserverStop).not.toHaveBeenCalled();
  });

  it("maps unknown group to 404 and invalid input to 400", async () => {
    orchestrator.resolveObserverStop = vi.fn(() => ({ ok: false, reason: "unknown_group" }));
    expect((await post({ finding_id: "f" })).status).toBe(404);
    orchestrator.resolveObserverStop = vi.fn(() => ({ ok: false, reason: "invalid_input" }));
    expect((await post({ finding_id: "" })).status).toBe(400);
  });
});

// Council budget guard: GET the pair's budget snapshot; POST continue resumes
// a pair paused by its token budget (optionally with a pair-specific limit).
// The routes validate and map outcomes; accounting + resume semantics are
// covered in council-budget.test.ts and session-orchestrator.test.ts.
describe("council budget routes", () => {
  const budget = {
    sessionGroupId: "grp_x", limitTokens: 100, limitSource: "env", spentTokens: 0, exceeded: false,
    byRole: {
      orchestrator: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, turns: 0 },
      observer: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, turns: 0 },
    },
  };
  const post = (body: unknown, groupId = "grp_x") =>
    app.request(`/api/groups/${groupId}/budget/continue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });

  it("GET returns the snapshot, 404 for an unknown group", async () => {
    orchestrator.getGroupBudget = vi.fn(() => ({ ok: true, budget }));
    const res = await app.request("/api/groups/grp_x/budget");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ budget });
    orchestrator.getGroupBudget = vi.fn(() => ({ ok: false, reason: "unknown_group" }));
    expect((await app.request("/api/groups/grp_y/budget")).status).toBe(404);
  });

  it("continue without a body resumes with the current limit; with limitTokens sets a pair limit", async () => {
    orchestrator.continueGroupBudget = vi.fn(() => ({ ok: true, budget, wasExceeded: true }));
    const res = await post(undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ budget, wasExceeded: true });
    expect(orchestrator.continueGroupBudget).toHaveBeenCalledWith("grp_x", {});
    await post({ limitTokens: 5_000_000 });
    expect(orchestrator.continueGroupBudget).toHaveBeenLastCalledWith("grp_x", { limitTokens: 5_000_000 });
  });

  it("rejects a non-numeric limit with 400 and maps outcomes to 404 / 400", async () => {
    orchestrator.continueGroupBudget = vi.fn();
    expect((await post({ limitTokens: "lots" })).status).toBe(400);
    expect(orchestrator.continueGroupBudget).not.toHaveBeenCalled();
    orchestrator.continueGroupBudget = vi.fn(() => ({ ok: false, reason: "unknown_group" }));
    expect((await post({})).status).toBe(404);
    orchestrator.continueGroupBudget = vi.fn(() => ({ ok: false, reason: "invalid_input" }));
    expect((await post({ limitTokens: -1 })).status).toBe(400);
  });
});

// FIX-AP-4: "Ignore this file" for a review file that keeps the auto-proceed
// hold restore incomplete. The route validates the body and maps controller
// outcomes to HTTP; persistence + re-arm are covered in
// council-auto-proceed-wiring.test.ts and session-orchestrator.test.ts.
describe("POST /api/groups/:groupId/restore-gaps/ignore", () => {
  const post = (body: unknown, groupId = "grp_x") =>
    app.request(`/api/groups/${groupId}/restore-gaps/ignore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const ok = { file: "p-claude-observer.md", fingerprint: "a".repeat(64) };

  it("forwards file + fingerprint and returns the outcome", async () => {
    orchestrator.ignoreAutoProceedRestoreGap = vi.fn(() => ({ ok: true, added: true }));
    const res = await post(ok);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, added: true });
    expect(orchestrator.ignoreAutoProceedRestoreGap).toHaveBeenCalledWith("grp_x", ok.file, ok.fingerprint);
  });

  it("rejects a malformed body with 400 without touching the orchestrator", async () => {
    orchestrator.ignoreAutoProceedRestoreGap = vi.fn();
    expect((await post({})).status).toBe(400);
    expect((await post({ file: "x" })).status).toBe(400);
    expect((await post({ file: 1, fingerprint: "a" })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect(orchestrator.ignoreAutoProceedRestoreGap).not.toHaveBeenCalled();
  });

  it("maps unknown group → 404, invalid input → 400, write failure → 500", async () => {
    orchestrator.ignoreAutoProceedRestoreGap = vi.fn(() => ({ ok: false, reason: "unknown_group" }));
    expect((await post(ok)).status).toBe(404);
    orchestrator.ignoreAutoProceedRestoreGap = vi.fn(() => ({ ok: false, reason: "invalid_input" }));
    expect((await post(ok)).status).toBe(400);
    orchestrator.ignoreAutoProceedRestoreGap = vi.fn(() => ({ ok: false, reason: "write_failed" }));
    expect((await post(ok)).status).toBe(500);
  });
});

describe("GET /api/sessions", () => {
  // Sessions running in an Aura-tracked worktree expose its path/branch
  // (and `retained` when archive kept a dirty worktree) for the sidebar.
  it("enriches sessions with their tracked worktree", async () => {
    launcher.listSessions.mockReturnValue([{ sessionId: "s1", state: "running", cwd: "/wt/s1" }]);
    vi.mocked(sessionNames.getAllNames).mockReturnValue({});
    orchestrator.getSessionWorktree = vi.fn(() => ({
      sessionId: "s1", repoRoot: "/repo", branch: "aura/s1", actualBranch: "aura/s1",
      worktreePath: "/wt/s1", createdAt: 1, isolated: true, retained: "dirty",
    }));
    const res = await app.request("/api/sessions");
    const json = await res.json();
    expect(json[0].worktree).toEqual({
      path: "/wt/s1", branch: "aura/s1", repoRoot: "/repo", isolated: true, retained: "dirty",
    });
  });

  it("returns the list of sessions enriched with names", async () => {
    const sessions = [
      { sessionId: "s1", state: "running", cwd: "/a" },
      { sessionId: "s2", state: "stopped", cwd: "/b" },
    ];
    launcher.listSessions.mockReturnValue(sessions);
    vi.mocked(sessionNames.getAllNames).mockReturnValue({ s1: "Fix auth bug" });

    const res = await app.request("/api/sessions", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual([
      {
        sessionId: "s1", state: "running", cwd: "/a", name: "Fix auth bug",
        gitBranch: "", gitAhead: 0, gitBehind: 0, totalLinesAdded: 0, totalLinesRemoved: 0,
      },
      {
        sessionId: "s2", state: "stopped", cwd: "/b",
        gitBranch: "", gitAhead: 0, gitBehind: 0, totalLinesAdded: 0, totalLinesRemoved: 0,
      },
    ]);
  });

  it("enriches sessions with git data from bridge state", async () => {
    const sessions = [
      { sessionId: "s1", state: "running", cwd: "/a" },
      { sessionId: "s2", state: "running", cwd: "/b" },
    ];
    launcher.listSessions.mockReturnValue(sessions);
    vi.mocked(sessionNames.getAllNames).mockReturnValue({});
    bridge.getAllSessions.mockReturnValue([
      {
        session_id: "s1",
        git_branch: "feature/auth",
        git_ahead: 3,
        git_behind: 1,
        total_lines_added: 42,
        total_lines_removed: 7,
      },
    ]);

    const res = await app.request("/api/sessions", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    // s1 should have bridge git data
    expect(json[0]).toMatchObject({
      sessionId: "s1",
      gitBranch: "feature/auth",
      gitAhead: 3,
      gitBehind: 1,
      totalLinesAdded: 42,
      totalLinesRemoved: 7,
    });
    // s2 has no bridge data — defaults to empty/zero
    expect(json[1]).toMatchObject({
      sessionId: "s2",
      gitBranch: "",
      gitAhead: 0,
      gitBehind: 0,
      totalLinesAdded: 0,
      totalLinesRemoved: 0,
    });
  });

  it("upgrades a `starting` snapshot to `connected` when the bridge has a live backend adapter", async () => {
    // Regression: a Codex app-server whose proxy re-handshook after a Bun
    // restart leaves the launcher snapshot at `starting` while the adapter is
    // already live. REST must report `connected` (runtime reachability wins)
    // so the composer is not stuck disabled behind a stale snapshot.
    const sessions = [
      { sessionId: "s1", state: "starting", cwd: "/a" },
      { sessionId: "s2", state: "starting", cwd: "/b" },
    ];
    launcher.listSessions.mockReturnValue(sessions);
    vi.mocked(sessionNames.getAllNames).mockReturnValue({});
    // Only s1 has a live adapter; s2 is genuinely still spawning.
    bridge.hasConnectedBackend.mockImplementation((id: string) => id === "s1");

    const res = await app.request("/api/sessions", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json[0]).toMatchObject({ sessionId: "s1", state: "connected" });
    expect(json[1]).toMatchObject({ sessionId: "s2", state: "starting" });
  });

  it("never resurrects a non-starting snapshot even if a stale adapter reports connected", async () => {
    // Guard: the upgrade is gated on `starting` only — an `exited` record must
    // stay exited so a lingering adapter reference can't mask a dead session.
    const sessions = [{ sessionId: "s1", state: "exited", cwd: "/a" }];
    launcher.listSessions.mockReturnValue(sessions);
    vi.mocked(sessionNames.getAllNames).mockReturnValue({});
    bridge.hasConnectedBackend.mockReturnValue(true);

    const res = await app.request("/api/sessions", { method: "GET" });

    const json = await res.json();
    expect(json[0]).toMatchObject({ sessionId: "s1", state: "exited" });
  });

  it("prefers bridge cwd over launcher cwd when available", async () => {
    const sessions = [
      { sessionId: "s1", state: "running", cwd: "/workspace" },
    ];
    launcher.listSessions.mockReturnValue(sessions);
    vi.mocked(sessionNames.getAllNames).mockReturnValue({});
    bridge.getAllSessions.mockReturnValue([
      {
        session_id: "s1",
        cwd: "/home/ubuntu/companion",
      },
    ]);

    const res = await app.request("/api/sessions", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json[0]).toMatchObject({
      sessionId: "s1",
      cwd: "/home/ubuntu/companion",
    });
  });
});

describe("GET /api/sessions/:id", () => {
  it("returns the session when found", async () => {
    const session = { sessionId: "s1", state: "running", cwd: "/test" };
    launcher.getSession.mockReturnValue(session);

    const res = await app.request("/api/sessions/s1", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(session);
  });

  it("returns 404 when session not found", async () => {
    launcher.getSession.mockReturnValue(undefined);

    const res = await app.request("/api/sessions/nonexistent", { method: "GET" });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json).toEqual({ error: "Session not found" });
  });
});

describe("GET /api/claude/sessions/discover", () => {
  it("returns discovered Claude sessions and forwards limit", async () => {
    mockDiscoverClaudeSessions.mockReturnValue([
      {
        sessionId: "session-123",
        cwd: "/repo",
        gitBranch: "feature/branch",
        slug: "calm-mountain",
        lastActivityAt: 12345,
        sourceFile: "/Users/test/.claude/projects/repo/session-123.jsonl",
      },
    ]);

    const res = await app.request("/api/claude/sessions/discover?limit=250", { method: "GET" });

    expect(res.status).toBe(200);
    expect(mockDiscoverClaudeSessions).toHaveBeenCalledWith({ limit: 250 });
    const json = await res.json();
    expect(json).toEqual({
      sessions: [
        {
          sessionId: "session-123",
          cwd: "/repo",
          gitBranch: "feature/branch",
          slug: "calm-mountain",
          lastActivityAt: 12345,
          sourceFile: "/Users/test/.claude/projects/repo/session-123.jsonl",
        },
      ],
    });
  });
});

describe("GET /api/claude/sessions/:id/history", () => {
  it("returns paged Claude transcript history and forwards cursor/limit", async () => {
    // Validate route wiring so frontend pagination requests reach the loader with the same cursor/limit.
    mockGetClaudeSessionHistoryPage.mockReturnValue({
      sourceFile: "/Users/test/.claude/projects/repo/session-123.jsonl",
      nextCursor: 80,
      hasMore: true,
      totalMessages: 140,
      messages: [
        {
          id: "resume-session-123-user-u1",
          role: "user",
          content: "Prior prompt",
          timestamp: 1,
        },
        {
          id: "resume-session-123-assistant-a1",
          role: "assistant",
          content: "Prior answer",
          timestamp: 2,
        },
      ],
    });

    const res = await app.request("/api/claude/sessions/session-123/history?limit=40&cursor=40", { method: "GET" });

    expect(res.status).toBe(200);
    expect(mockGetClaudeSessionHistoryPage).toHaveBeenCalledWith({
      sessionId: "session-123",
      limit: 40,
      cursor: 40,
    });
    const json = await res.json();
    expect(json).toMatchObject({
      nextCursor: 80,
      hasMore: true,
      totalMessages: 140,
    });
    expect(json.messages).toHaveLength(2);
  });

  it("returns 404 when transcript history does not exist", async () => {
    // Validate explicit not-found semantics so UI can render a clear empty/error state.
    mockGetClaudeSessionHistoryPage.mockReturnValue(null);

    const res = await app.request("/api/claude/sessions/missing/history", { method: "GET" });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json).toEqual({ error: "Claude session history not found" });
  });
});

describe("POST /api/sessions/:id/editor/start", () => {
  it("returns unavailable when code-server is not installed on host", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });
    mockResolveBinary.mockImplementation((name: string) => (name === "code-server" ? null : null));

    const res = await app.request("/api/sessions/s1/editor/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: false,
      installed: false,
      mode: "host",
    });
    expect(json.message).toContain("not installed");
  });

  it("starts host editor and returns a URL when code-server is available", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo/my app",
    });
    mockResolveBinary.mockImplementation((name: string) => (name === "code-server" ? "/usr/bin/code-server" : null));
    // Mock fetch so the readiness poll resolves immediately instead of timing out
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));

    const res = await app.request("/api/sessions/s1/editor/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: true,
      installed: true,
      mode: "host",
      url: "http://localhost:13338?folder=%2Frepo%2Fmy%20app",
    });
    expect(execSync).toHaveBeenCalledWith(
      expect.stringContaining("--bind-addr 127.0.0.1:13338"),
      expect.objectContaining({ timeout: 10_000 }),
    );
    fetchSpy.mockRestore();
  });

  it("starts container editor and returns mapped host URL", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "cid-1",
      name: "companion-s1",
      image: "aura-companion-sandbox:latest",
      portMappings: [{ containerPort: 13337, hostPort: 49152 }],
      hostCwd: "/repo",
      containerCwd: "/workspace",
      state: "running",
    });
    vi.spyOn(containerManager, "hasBinaryInContainer").mockReturnValue(true);
    vi.spyOn(containerManager, "isContainerAlive").mockReturnValue("running");
    const execSpy = vi.spyOn(containerManager, "execInContainer").mockReturnValue("");
    // Mock fetch so the readiness poll resolves immediately instead of timing out
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));

    const res = await app.request("/api/sessions/s1/editor/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: true,
      installed: true,
      mode: "container",
      url: "http://localhost:49152?folder=%2Fworkspace",
    });
    expect(execSpy).toHaveBeenCalledWith(
      "cid-1",
      expect.arrayContaining(["sh", "-lc"]),
      10_000,
    );
    fetchSpy.mockRestore();
  });
});

describe("POST /api/sessions/:id/kill", () => {
  it("returns ok when session is killed", async () => {
    orchestrator.killSession.mockResolvedValue({ ok: true });

    const res = await app.request("/api/sessions/s1/kill", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
    expect(orchestrator.killSession).toHaveBeenCalledWith("s1");
  });

  it("returns 404 when session not found", async () => {
    orchestrator.killSession.mockResolvedValue({ ok: false });

    const res = await app.request("/api/sessions/nonexistent/kill", { method: "POST" });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json).toEqual({ error: "Session not found or already exited" });
  });
});

describe("POST /api/sessions/:id/relaunch", () => {
  it("returns ok when session is relaunched", async () => {
    orchestrator.relaunchSession.mockResolvedValue({ ok: true });

    const res = await app.request("/api/sessions/s1/relaunch", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
    expect(orchestrator.relaunchSession).toHaveBeenCalledWith("s1", { model: undefined });
  });

  // Council review P2 #4: the relaunch route is the producer side of the
  // Codex in-session model switch. A valid string `model` in the body must
  // be threaded through to `relaunchSession` verbatim (the launcher then
  // validates/falls-back). Without this the switcher's chosen model would
  // be silently dropped and every switch would no-op to the current model.
  it("threads a valid string model from the body into relaunchSession", async () => {
    orchestrator.relaunchSession.mockResolvedValue({ ok: true });

    const res = await app.request("/api/sessions/s1/relaunch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-5-codex" }),
    });

    expect(res.status).toBe(200);
    expect(orchestrator.relaunchSession).toHaveBeenCalledWith("s1", { model: "gpt-5-codex" });
  });

  // Council review P2 #4: a non-string `model` payload (number/object/null)
  // must be coerced to `undefined`, NOT forwarded — otherwise a malformed
  // client could push a bogus model value into the launch path. The route
  // already guards with `typeof === "string"`; this pins that contract.
  it("ignores a non-string model payload (coerces to undefined)", async () => {
    orchestrator.relaunchSession.mockResolvedValue({ ok: true });

    const res = await app.request("/api/sessions/s1/relaunch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: 12345 }),
    });

    expect(res.status).toBe(200);
    expect(orchestrator.relaunchSession).toHaveBeenCalledWith("s1", { model: undefined });
  });

  it("returns 503 with error when container is missing", async () => {
    orchestrator.relaunchSession.mockResolvedValue({
      ok: false,
      error: 'Container "companion-gone" was removed externally. Please create a new session.',
    });

    const res = await app.request("/api/sessions/s1/relaunch", { method: "POST" });

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toContain("removed externally");
  });

  it("returns 404 when session not found via relaunch", async () => {
    orchestrator.relaunchSession.mockResolvedValue({ ok: false, error: "Session not found" });

    const res = await app.request("/api/sessions/nonexistent/relaunch", { method: "POST" });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toContain("Session not found");
  });
});

describe("GET /api/sessions/:id/processes/system", () => {
  it("parses macOS lsof LISTEN lines and returns dev servers", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      cwd: "/repo",
      state: "running",
    });

    vi.mocked(execSync)
      .mockReturnValueOnce(
        [
          "COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME",
          "node    12345 test   20u  IPv6 0x123456789      0t0  TCP *:3000 (LISTEN)",
        ].join("\n"),
      )
      .mockReturnValueOnce("node /repo/node_modules/vite/bin/vite.js --port 3000\n");

    const res = await app.request("/api/sessions/s1/processes/system", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      processes: [
        {
          pid: 12345,
          command: "node",
          fullCommand: "node /repo/node_modules/vite/bin/vite.js --port 3000",
          ports: [3000],
        },
      ],
    });
  });

  it("includes process cwd and best-effort start time when available", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      cwd: "/repo",
      state: "running",
    });

    vi.mocked(execSync)
      .mockReturnValueOnce(
        [
          "COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME",
          "bun     43210 test   20u  IPv4 0x123456789      0t0  TCP *:3457 (LISTEN)",
        ].join("\n"),
      )
      .mockReturnValueOnce("bun run dev\n")
      .mockReturnValueOnce("p43210\nfcwd\nn/Users/test/project\n")
      .mockReturnValueOnce("Mon Feb 23 10:00:00 2026\n");

    const res = await app.request("/api/sessions/s1/processes/system", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.processes).toHaveLength(1);
    expect(json.processes[0]).toMatchObject({
      pid: 43210,
      command: "bun",
      fullCommand: "bun run dev",
      cwd: "/Users/test/project",
      ports: [3457],
    });
    expect(typeof json.processes[0].startedAt).toBe("number");
  });
});

describe("DELETE /api/sessions/:id", () => {
  // Route delegates to orchestrator.deleteSession — detailed cleanup logic
  // (kill, container removal, worktree, etc.) is tested in session-orchestrator.test.ts

  it("delegates to orchestrator and returns ok", async () => {
    orchestrator.deleteSession.mockResolvedValue({ ok: true });

    const res = await app.request("/api/sessions/s1", { method: "DELETE" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true });
    expect(orchestrator.deleteSession).toHaveBeenCalledWith("s1");
  });

  it("returns worktree info from orchestrator result", async () => {
    orchestrator.deleteSession.mockResolvedValue({
      ok: true,
      worktree: { cleaned: true, path: "/wt/feat" },
    });

    const res = await app.request("/api/sessions/s1", { method: "DELETE" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true });
    expect(json.worktree).toMatchObject({ cleaned: true, path: "/wt/feat" });
  });
});

describe("POST /api/sessions/:id/archive", () => {
  // Route delegates to orchestrator.archiveSession — detailed cleanup logic
  // (kill, container, worktree, Linear transition) is tested in session-orchestrator.test.ts

  it("delegates to orchestrator and returns ok", async () => {
    orchestrator.archiveSession.mockResolvedValue({ ok: true });

    const res = await app.request("/api/sessions/s1/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true });
    expect(orchestrator.archiveSession).toHaveBeenCalledWith("s1", {
      force: undefined,
      linearTransition: undefined,
    });
  });
});

describe("POST /api/sessions/:id/archive — Linear transition", () => {
  // Route delegates to orchestrator.archiveSession — detailed Linear transition logic
  // is tested in session-orchestrator.test.ts. Route tests verify correct delegation.

  it("passes linearTransition option to orchestrator", async () => {
    orchestrator.archiveSession.mockResolvedValue({ ok: true });
    const res = await app.request("/api/sessions/s1/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linearTransition: "backlog" }),
    });
    expect(res.status).toBe(200);
    expect(orchestrator.archiveSession).toHaveBeenCalledWith("s1", {
      force: undefined,
      linearTransition: "backlog",
    });
  });

  it("passes force option to orchestrator", async () => {
    orchestrator.archiveSession.mockResolvedValue({ ok: true });
    const res = await app.request("/api/sessions/s1/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: true, linearTransition: "configured" }),
    });
    expect(res.status).toBe(200);
    expect(orchestrator.archiveSession).toHaveBeenCalledWith("s1", {
      force: true,
      linearTransition: "configured",
    });
  });

  it("returns linearTransition result from orchestrator", async () => {
    orchestrator.archiveSession.mockResolvedValue({
      ok: true,
      linearTransition: {
        ok: true,
        issue: { id: "i1", identifier: "ENG-1", stateName: "Backlog", stateType: "backlog" },
      },
    });
    const res = await app.request("/api/sessions/s1/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linearTransition: "backlog" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.linearTransition.ok).toBe(true);
  });

  it("returns linearTransition failure from orchestrator", async () => {
    orchestrator.archiveSession.mockResolvedValue({
      ok: true,
      linearTransition: { ok: false, error: "Linear API error" },
    });
    const res = await app.request("/api/sessions/s1/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linearTransition: "backlog" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.linearTransition.ok).toBe(false);
  });
});

describe("GET /api/sessions/:id/archive-info", () => {
  it("returns no linked issue when session has none", async () => {
    mockGetLinearIssue.mockReturnValue(undefined);
    const res = await app.request("/api/sessions/s1/archive-info", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ hasLinkedIssue: false, issueNotDone: false });
  });

  it("returns issueNotDone false for completed issues", async () => {
    mockGetLinearIssue.mockReturnValue({
      id: "issue-1",
      identifier: "ENG-42",
      title: "Done issue",
      description: "",
      url: "",
      branchName: "",
      priorityLabel: "",
      stateName: "Done",
      stateType: "completed",
      teamName: "Engineering",
      teamKey: "ENG",
      teamId: "team-1",
    });
    const res = await app.request("/api/sessions/s1/archive-info", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.hasLinkedIssue).toBe(true);
    expect(json.issueNotDone).toBe(false);
  });

  it("returns transition options for non-done issues", async () => {
    mockGetLinearIssue.mockReturnValue({
      id: "issue-1",
      identifier: "ENG-42",
      title: "In progress issue",
      description: "",
      url: "",
      branchName: "",
      priorityLabel: "",
      stateName: "In Progress",
      stateType: "started",
      teamName: "Engineering",
      teamKey: "ENG",
      teamId: "team-1",
    });
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_test_key",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
      linearArchiveTransition: true,
      linearArchiveTransitionStateId: "state-custom",
      linearArchiveTransitionStateName: "Review",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });
    const res = await app.request("/api/sessions/s1/archive-info", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.hasLinkedIssue).toBe(true);
    expect(json.issueNotDone).toBe(true);
    expect(json.hasBacklogState).toBe(true);
    expect(json.archiveTransitionConfigured).toBe(true);
    expect(json.archiveTransitionStateName).toBe("Review");
    expect(json.issue.identifier).toBe("ENG-42");
  });
});

describe("POST /api/sessions/:id/unarchive", () => {
  it("delegates to orchestrator and returns ok", async () => {
    orchestrator.unarchiveSession.mockReturnValue({ ok: true });

    const res = await app.request("/api/sessions/s1/unarchive", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
    expect(orchestrator.unarchiveSession).toHaveBeenCalledWith("s1");
  });
});

// ─── Environments ────────────────────────────────────────────────────────────

describe("GET /api/envs", () => {
  it("returns the list of environments", async () => {
    const envs = [
      { name: "Dev", slug: "dev", variables: { A: "1" }, createdAt: 1, updatedAt: 1 },
    ];
    vi.mocked(envManager.listEnvs).mockReturnValue(envs);

    const res = await app.request("/api/envs", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(envs);
  });
});

describe("POST /api/envs", () => {
  it("creates an environment and returns 201", async () => {
    const created = {
      name: "Staging",
      slug: "staging",
      variables: { HOST: "staging.example.com" },
      createdAt: 1000,
      updatedAt: 1000,
    };
    vi.mocked(envManager.createEnv).mockReturnValue(created);

    const res = await app.request("/api/envs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Staging", variables: { HOST: "staging.example.com" } }),
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json).toEqual(created);
    expect(envManager.createEnv).toHaveBeenCalledWith(
      "Staging",
      { HOST: "staging.example.com" },
    );
  });

  it("returns 400 when createEnv throws", async () => {
    vi.mocked(envManager.createEnv).mockImplementation(() => {
      throw new Error("Environment name is required");
    });

    const res = await app.request("/api/envs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "Environment name is required" });
  });
});

describe("PUT /api/envs/:slug", () => {
  it("updates an existing environment", async () => {
    const updated = {
      name: "Production v2",
      slug: "production-v2",
      variables: { KEY: "new-value" },
      createdAt: 1000,
      updatedAt: 2000,
    };
    vi.mocked(envManager.updateEnv).mockReturnValue(updated);

    const res = await app.request("/api/envs/production", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Production v2", variables: { KEY: "new-value" } }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(updated);
    expect(envManager.updateEnv).toHaveBeenCalledWith("production", {
      name: "Production v2",
      variables: { KEY: "new-value" },
    });
  });
});

describe("DELETE /api/envs/:slug", () => {
  it("deletes an existing environment", async () => {
    vi.mocked(envManager.deleteEnv).mockReturnValue(true);

    const res = await app.request("/api/envs/staging", { method: "DELETE" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
    expect(envManager.deleteEnv).toHaveBeenCalledWith("staging");
  });

  it("returns 404 when environment not found", async () => {
    vi.mocked(envManager.deleteEnv).mockReturnValue(false);

    const res = await app.request("/api/envs/nonexistent", { method: "DELETE" });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json).toEqual({ error: "Environment not found" });
  });
});

describe("Saved prompts API", () => {
  it("lists prompts with cwd filter", async () => {
    // Confirms route passes cwd/scope filter through to prompt manager.
    const prompts = [
      {
        id: "p1",
        name: "Review",
        content: "Review this PR",
        scope: "global" as const,
        createdAt: 1,
        updatedAt: 2,
      },
    ];
    vi.mocked(promptManager.listPrompts).mockReturnValue(prompts);

    const res = await app.request("/api/prompts?cwd=%2Frepo", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(prompts);
    expect(promptManager.listPrompts).toHaveBeenCalledWith({ cwd: "/repo", scope: undefined });
  });

  it("creates a prompt with legacy cwd", async () => {
    // Confirms payload mapping for prompt creation including project cwd.
    const created = {
      id: "p1",
      name: "Review",
      content: "Review this PR",
      scope: "project" as const,
      projectPath: "/repo",
      projectPaths: ["/repo"],
      createdAt: 1,
      updatedAt: 1,
    };
    vi.mocked(promptManager.createPrompt).mockReturnValue(created);

    const res = await app.request("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Review",
        content: "Review this PR",
        scope: "project",
        cwd: "/repo",
      }),
    });

    expect(res.status).toBe(201);
    expect(promptManager.createPrompt).toHaveBeenCalledWith(
      "Review",
      "Review this PR",
      "project",
      "/repo",
      undefined,
    );
  });

  it("creates a prompt with projectPaths", async () => {
    // Confirms projectPaths array is forwarded to prompt manager.
    const created = {
      id: "p2",
      name: "Multi",
      content: "Multi-project prompt",
      scope: "project" as const,
      projectPath: "/repo-a",
      projectPaths: ["/repo-a", "/repo-b"],
      createdAt: 1,
      updatedAt: 1,
    };
    vi.mocked(promptManager.createPrompt).mockReturnValue(created);

    const res = await app.request("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Multi",
        content: "Multi-project prompt",
        scope: "project",
        projectPaths: ["/repo-a", "/repo-b"],
      }),
    });

    expect(res.status).toBe(201);
    expect(promptManager.createPrompt).toHaveBeenCalledWith(
      "Multi",
      "Multi-project prompt",
      "project",
      undefined,
      ["/repo-a", "/repo-b"],
    );
  });

  it("updates a prompt", async () => {
    // Confirms update fields are forwarded verbatim.
    vi.mocked(promptManager.updatePrompt).mockReturnValue({
      id: "p1",
      name: "Updated",
      content: "Updated content",
      scope: "global",
      createdAt: 1,
      updatedAt: 2,
    });

    const res = await app.request("/api/prompts/p1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Updated", content: "Updated content" }),
    });
    expect(res.status).toBe(200);
    expect(promptManager.updatePrompt).toHaveBeenCalledWith("p1", {
      name: "Updated",
      content: "Updated content",
      scope: undefined,
      projectPaths: undefined,
    });
  });

  it("updates a prompt scope and projectPaths", async () => {
    // Confirms scope and projectPaths updates are forwarded.
    vi.mocked(promptManager.updatePrompt).mockReturnValue({
      id: "p1",
      name: "Updated",
      content: "Updated content",
      scope: "project",
      projectPath: "/repo",
      projectPaths: ["/repo"],
      createdAt: 1,
      updatedAt: 2,
    });

    const res = await app.request("/api/prompts/p1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "project", projectPaths: ["/repo"] }),
    });
    expect(res.status).toBe(200);
    expect(promptManager.updatePrompt).toHaveBeenCalledWith("p1", {
      name: undefined,
      content: undefined,
      scope: "project",
      projectPaths: ["/repo"],
    });
  });

  it("deletes a prompt", async () => {
    // Confirms delete endpoint calls manager and returns ok shape.
    vi.mocked(promptManager.deletePrompt).mockReturnValue(true);

    const res = await app.request("/api/prompts/p1", { method: "DELETE" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
    expect(promptManager.deletePrompt).toHaveBeenCalledWith("p1");
  });
});

// ─── Image Pull Manager API ──────────────────────────────────────────────────

describe("GET /api/images/:tag/status", () => {
  it("returns the pull state for an image", async () => {
    mockImagePullGetState.mockReturnValueOnce({
      image: "aura-companion-sandbox:latest",
      status: "ready",
      progress: [],
    });

    const res = await app.request("/api/images/aura-companion-sandbox%3Alatest/status");
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.image).toBe("aura-companion-sandbox:latest");
    expect(json.status).toBe("ready");
  });
});

describe("POST /api/images/:tag/pull", () => {
  it("triggers a pull and returns the current state", async () => {
    vi.spyOn(containerManager, "checkDocker").mockReturnValue(true);
    mockImagePullGetState.mockReturnValueOnce({
      image: "aura-companion-sandbox:latest",
      status: "pulling",
      progress: [],
      startedAt: Date.now(),
    });

    const res = await app.request("/api/images/aura-companion-sandbox%3Alatest/pull", {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(mockImagePullPull).toHaveBeenCalledWith("aura-companion-sandbox:latest");
  });

  it("returns 503 when Docker is not available", async () => {
    vi.spyOn(containerManager, "checkDocker").mockReturnValue(false);

    const res = await app.request("/api/images/aura-companion-sandbox%3Alatest/pull", {
      method: "POST",
    });
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toContain("Docker is not available");
  });
});

// ─── Settings ────────────────────────────────────────────────────────────────

describe("GET /api/settings", () => {
  it("returns settings status without exposing the key", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "or-secret",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 123,
    });

    const res = await app.request("/api/settings", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      anthropicApiKeyConfigured: true,
      anthropicModel: "claude-sonnet-4-6",
      claudeCodeOAuthTokenConfigured: false,
      openaiApiKeyConfigured: false,
      codexDeviceAuthConfigured: false,
      onboardingCompleted: false,
      linearApiKeyConfigured: false,
      linearConnectionCount: 0,
      linearAutoTransition: false,
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateName: "",
      linearOAuthConfigured: false,
      linearOAuthCredentialsSaved: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
    });
  });

  it("reports key as not configured when empty", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "openai/gpt-4o-mini",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 123,
    });

    const res = await app.request("/api/settings", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      anthropicApiKeyConfigured: false,
      anthropicModel: "openai/gpt-4o-mini",
      claudeCodeOAuthTokenConfigured: false,
      openaiApiKeyConfigured: false,
      codexDeviceAuthConfigured: false,
      onboardingCompleted: false,
      linearApiKeyConfigured: true,
      linearConnectionCount: 0,
      linearAutoTransition: false,
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateName: "",
      linearOAuthConfigured: false,
      linearOAuthCredentialsSaved: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
    });
  });

  // Verifies publicUrl is included in GET response when set to a non-empty value
  it("includes publicUrl in response when configured", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
      linearArchiveTransition: false,
      linearArchiveTransitionStateId: "",
      linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "https://example.com",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 100,
    });

    const res = await app.request("/api/settings", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.publicUrl).toBe("https://example.com");
  });
});

describe("PUT /api/settings", () => {
  it("updates settings", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      anthropicApiKey: "new-key",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 456,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anthropicApiKey: "new-key" }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith({
      anthropicApiKey: "new-key",
      anthropicModel: undefined,
      linearApiKey: undefined,
      linearAutoTransition: undefined,
      linearAutoTransitionStateId: undefined,
      linearAutoTransitionStateName: undefined,
      linearArchiveTransition: undefined,
      linearArchiveTransitionStateId: undefined,
      linearArchiveTransitionStateName: undefined,
      linearOAuthClientId: undefined,
      linearOAuthClientSecret: undefined,
      linearOAuthWebhookSecret: undefined,
      aiValidationEnabled: undefined,
      aiValidationAutoApprove: undefined,
      aiValidationAutoDeny: undefined,
      updateChannel: undefined,
    });
    const json = await res.json();
    expect(json).toEqual({
      anthropicApiKeyConfigured: true,
      anthropicModel: "claude-sonnet-4-6",
      claudeCodeOAuthTokenConfigured: false,
      openaiApiKeyConfigured: false,
      codexDeviceAuthConfigured: false,
      onboardingCompleted: false,
      linearApiKeyConfigured: false,
      linearConnectionCount: 0,
      linearAutoTransition: false,
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateName: "",
      linearOAuthConfigured: false,
      linearOAuthCredentialsSaved: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
    });
  });

  it("trims key and falls back to default model for blank value", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      anthropicApiKey: "trimmed-key",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_trimmed",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 789,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anthropicApiKey: "  trimmed-key  ", anthropicModel: "   ", linearApiKey: "  lin_api_trimmed  " }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith({
      anthropicApiKey: "trimmed-key",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_trimmed",
      linearAutoTransition: undefined,
      linearAutoTransitionStateId: undefined,
      linearAutoTransitionStateName: undefined,
    });
  });

  // aura-diet 2026-10: session defaults (solo + KB on demand) are settable
  // via PUT /settings with closed-set validation and echoed back.
  it("accepts defaultSessionMode + kbAutoPrime and echoes them", async () => {
    const base = settingsManager.getSettings();
    vi.mocked(settingsManager.updateSettings).mockReturnValueOnce({
      ...base,
      defaultSessionMode: "council",
      kbAutoPrime: true,
    });
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultSessionMode: "council", kbAutoPrime: true }),
    });
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ defaultSessionMode: "council", kbAutoPrime: true }),
    );
    const json = await res.json();
    expect(json.defaultSessionMode).toBe("council");
    expect(json.kbAutoPrime).toBe(true);
  });

  // Usage-limit auto-resume toggle: accepted, echoed, and announced on the
  // bus so the orchestrator can drop pending resumes when switched off.
  it("accepts autoResumeAfterLimit, echoes it and emits settings:auto-resume-changed", async () => {
    const { companionBus } = await import("./event-bus.js");
    const seen: boolean[] = [];
    const off = companionBus.on("settings:auto-resume-changed", ({ enabled }) => {
      seen.push(enabled);
    });
    const base = settingsManager.getSettings();
    vi.mocked(settingsManager.updateSettings).mockReturnValueOnce({ ...base, autoResumeAfterLimit: false });
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoResumeAfterLimit: false }),
    });
    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ autoResumeAfterLimit: false }));
    expect((await res.json()).autoResumeAfterLimit).toBe(false);
    expect(seen).toEqual([false]);
    off();
  });

  it.each([
    [{ defaultSessionMode: "pair" }, "defaultSessionMode must be 'solo' or 'council'"],
    [{ kbAutoPrime: "yes" }, "kbAutoPrime must be a boolean"],
    [{ autoResumeAfterLimit: "yes" }, "autoResumeAfterLimit must be a boolean"],
  ])("rejects invalid session defaults %j with 400", async (body, error) => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
    expect(settingsManager.updateSettings).not.toHaveBeenCalled();
  });

  it("updates only model without overriding key", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      anthropicApiKey: "existing-key",
      anthropicModel: "openai/gpt-4o-mini",
      linearApiKey: "lin_api_existing",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 999,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anthropicModel: "openai/gpt-4o-mini" }),
    });

    expect(res.status).toBe(200);
    expect(settingsManager.updateSettings).toHaveBeenCalledWith({
      anthropicApiKey: undefined,
      anthropicModel: "openai/gpt-4o-mini",
      linearApiKey: undefined,
      linearAutoTransition: undefined,
      linearAutoTransitionStateId: undefined,
      linearAutoTransitionStateName: undefined,
    });
  });

  it("returns 400 for non-string linear key", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linearApiKey: 123 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "linearApiKey must be a string" });
  });

  it("returns 400 for non-string model", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anthropicApiKey: "new-key", anthropicModel: 123 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "anthropicModel must be a string" });
  });

  it("returns 400 for non-string key", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anthropicApiKey: 123 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "anthropicApiKey must be a string" });
  });

  // Rejects invalid updateChannel values that aren't "stable" or "prerelease"
  it("returns 400 for invalid updateChannel value", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updateChannel: "nightly" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "updateChannel must be 'stable' or 'prerelease'" });
  });

  // Verifies that PUT /api/settings accepts a publicUrl string and passes
  // it (trimmed, trailing-slash-stripped) to updateSettings
  it("accepts and saves publicUrl string", async () => {
    vi.mocked(settingsManager.updateSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
      linearArchiveTransition: false,
      linearArchiveTransitionStateId: "",
      linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "https://my-server.com",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 500,
    });

    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicUrl: "  https://my-server.com///  " }),
    });

    expect(res.status).toBe(200);
    // The route trims whitespace and strips trailing slashes before calling updateSettings
    expect(settingsManager.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        publicUrl: "https://my-server.com",
      }),
    );
    const json = await res.json();
    expect(json.publicUrl).toBe("https://my-server.com");
  });

  // Rejects non-string publicUrl values with a 400 error
  it("returns 400 for non-string publicUrl", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicUrl: 123 }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "publicUrl must be a string" });
  });

  // Rejects publicUrl values that are not valid http/https URLs
  it("returns 400 for publicUrl with invalid scheme", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicUrl: "ftp://bad-scheme.com" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "publicUrl must be a valid http/https URL" });
  });

  it("returns 400 when no settings fields are provided", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "At least one settings field is required" });
  });

  // Validates that claudeCodeOAuthToken must be a string
  it("returns 400 for non-string claudeCodeOAuthToken", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claudeCodeOAuthToken: 123 }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "claudeCodeOAuthToken must be a string" });
  });

  // Validates that openaiApiKey must be a string
  it("returns 400 for non-string openaiApiKey", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ openaiApiKey: true }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "openaiApiKey must be a string" });
  });

  // Validates that onboardingCompleted must be a boolean
  it("returns 400 for non-boolean onboardingCompleted", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ onboardingCompleted: "yes" }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "onboardingCompleted must be a boolean" });
  });

  // Validates that dockerAutoUpdate must be a boolean
  it("returns 400 for non-boolean dockerAutoUpdate", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dockerAutoUpdate: "yes" }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "dockerAutoUpdate must be a boolean" });
  });
});

describe("POST /api/settings/anthropic/verify", () => {
  it("returns 400 when no apiKey provided", async () => {
    // Verifies the endpoint rejects requests that omit the apiKey field
    const res = await app.request("/api/settings/anthropic/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ valid: false, error: "API key is required" });
  });

  it("returns valid:true when fetch succeeds", async () => {
    // Verifies successful Anthropic API key validation when the upstream API responds ok
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/settings/anthropic/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-ant-valid-key" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ valid: true });

    // Verify the correct Anthropic API endpoint and headers were used
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-api-key": "sk-ant-valid-key",
          "anthropic-version": "2023-06-01",
        }),
      }),
    );

    vi.unstubAllGlobals();
  });

  it("returns valid:false with error when fetch returns non-ok", async () => {
    // Verifies the endpoint correctly reports invalid keys when the Anthropic API rejects them
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/settings/anthropic/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-ant-invalid-key" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ valid: false, error: "API returned 401" });

    vi.unstubAllGlobals();
  });

  it("returns valid:false when fetch throws", async () => {
    // Verifies graceful error handling when the network request itself fails
    const fetchMock = vi.fn().mockRejectedValue(new Error("Network error"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/settings/anthropic/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-ant-some-key" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ valid: false, error: "Request failed" });

    vi.unstubAllGlobals();
  });
});

describe("GET /api/linear/issues", () => {
  it("returns empty list when query is blank", async () => {
    const res = await app.request("/api/linear/issues?query=   ", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ issues: [] });
  });

  it("returns 400 when linear key is not configured", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });
    vi.mocked(resolveApiKey).mockReturnValue(null);

    const res = await app.request("/api/linear/issues?query=auth", { method: "GET" });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "No Linear connection configured" });
  });

  it("proxies Linear issue search results with branchName", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          searchIssues: {
            nodes: [{
              id: "issue-id",
              identifier: "ENG-123",
              title: "Fix auth flow",
              description: "401 on refresh token",
              url: "https://linear.app/acme/issue/ENG-123/fix-auth-flow",
              branchName: "eng-123-fix-auth-flow",
              priorityLabel: "High",
              state: { name: "In Progress", type: "started" },
              team: { id: "team-eng-1", key: "ENG", name: "Engineering" },
            }],
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/issues?query=auth&limit=5", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      issues: [{
        id: "issue-id",
        identifier: "ENG-123",
        title: "Fix auth flow",
        description: "401 on refresh token",
        url: "https://linear.app/acme/issue/ENG-123/fix-auth-flow",
        branchName: "eng-123-fix-auth-flow",
        priorityLabel: "High",
        stateName: "In Progress",
        stateType: "started",
        teamName: "Engineering",
        teamKey: "ENG",
        teamId: "team-eng-1",
      }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.linear.app/graphql",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "lin_api_123" }),
      }),
    );
    const [, requestInit] = vi.mocked(fetchMock).mock.calls[0];
    const requestBody = JSON.parse(String(requestInit?.body ?? "{}"));
    // Verify branchName is requested in the GraphQL query
    expect(requestBody.query).toContain("branchName");
    expect(requestBody.query).toContain("searchIssues(term: $term, first: $first)");
    expect(requestBody.variables).toEqual({ term: "auth", first: 5 });
    vi.unstubAllGlobals();
  });

  it("returns only active issues and orders backlog-like before in-progress", async () => {
    // The home page issue picker should hide done/cancelled work and show backlog-like
    // items before currently started ones.
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          searchIssues: {
            nodes: [
              {
                id: "done-1",
                identifier: "ENG-10",
                title: "Already done",
                description: "",
                url: "https://linear.app/acme/issue/ENG-10",
                branchName: null,
                priorityLabel: null,
                state: { name: "Done", type: "completed" },
                team: { id: "team-1", key: "ENG", name: "Engineering" },
              },
              {
                id: "started-1",
                identifier: "ENG-11",
                title: "Implement feature",
                description: "",
                url: "https://linear.app/acme/issue/ENG-11",
                branchName: null,
                priorityLabel: null,
                state: { name: "In Progress", type: "started" },
                team: { id: "team-1", key: "ENG", name: "Engineering" },
              },
              {
                id: "backlog-1",
                identifier: "ENG-12",
                title: "Investigate bug",
                description: "",
                url: "https://linear.app/acme/issue/ENG-12",
                branchName: null,
                priorityLabel: null,
                state: { name: "Backlog", type: "unstarted" },
                team: { id: "team-1", key: "ENG", name: "Engineering" },
              },
              {
                id: "cancelled-1",
                identifier: "ENG-13",
                title: "Won't do",
                description: "",
                url: "https://linear.app/acme/issue/ENG-13",
                branchName: null,
                priorityLabel: null,
                state: { name: "Cancelled", type: "cancelled" },
                team: { id: "team-1", key: "ENG", name: "Engineering" },
              },
            ],
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/issues?query=eng", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.issues.map((i: { identifier: string }) => i.identifier)).toEqual(["ENG-12", "ENG-11"]);
    vi.unstubAllGlobals();
  });

  it("returns empty branchName when Linear does not provide one", async () => {
    // Verifies fallback: when branchName is null/missing from Linear API,
    // the response maps it to an empty string so the frontend can generate a slug
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          searchIssues: {
            nodes: [{
              id: "issue-id-2",
              identifier: "ENG-456",
              title: "Add dark mode",
              description: null,
              url: "https://linear.app/acme/issue/ENG-456/add-dark-mode",
              branchName: null,
              priorityLabel: null,
              state: null,
              team: null,
            }],
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/issues?query=dark", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.issues[0].branchName).toBe("");
    vi.unstubAllGlobals();
  });
});

describe("GET /api/linear/connection", () => {
  it("returns 400 when linear key is not configured", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });
    vi.mocked(resolveApiKey).mockReturnValue(null);

    const res = await app.request("/api/linear/connection", { method: "GET" });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "No Linear connection configured" });
  });

  it("returns viewer/team info when connection works", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          viewer: { id: "u1", name: "Ada", email: "ada@example.com" },
          teams: { nodes: [{ id: "t1", key: "ENG", name: "Engineering" }] },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/connection", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      connected: true,
      viewerId: "u1",
      viewerName: "Ada",
      viewerEmail: "ada@example.com",
      teamName: "Engineering",
      teamKey: "ENG",
    });
    vi.unstubAllGlobals();
  });
});

describe("POST /api/linear/issues/:id/transition", () => {
  // Skips when auto-transition is disabled in settings
  it("skips when auto-transition is disabled", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "state-123",
      linearAutoTransitionStateName: "In Progress",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const res = await app.request("/api/linear/issues/issue-123/transition", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true, skipped: true, reason: "auto_transition_disabled" });
  });

  // Skips when no target state is configured
  it("skips when no target state is configured", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: true,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const res = await app.request("/api/linear/issues/issue-123/transition", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true, skipped: true, reason: "no_target_state_configured" });
  });

  it("returns 400 when linear key is not configured", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: true,
      linearAutoTransitionStateId: "state-123",
      linearAutoTransitionStateName: "In Progress",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });
    vi.mocked(resolveApiKey).mockReturnValue(null);

    const res = await app.request("/api/linear/issues/issue-123/transition", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "No Linear connection configured" });
  });

  // Happy path: uses configured stateId to update the issue directly
  it("transitions issue to configured state", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: true,
      linearAutoTransitionStateId: "state-doing",
      linearAutoTransitionStateName: "Doing",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          issueUpdate: {
            success: true,
            issue: {
              id: "issue-123",
              identifier: "ENG-456",
              state: { name: "Doing", type: "started" },
            },
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/issues/issue-123/transition", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      skipped: false,
      issue: {
        id: "issue-123",
        identifier: "ENG-456",
        stateName: "Doing",
        stateType: "started",
      },
    });

    // Verify only one GraphQL call (no states query needed)
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body ?? "{}"));
    expect(body.query).toContain("issueUpdate");
    expect(body.variables).toEqual({ issueId: "issue-123", stateId: "state-doing" });

    vi.unstubAllGlobals();
  });

  // Error case: Linear API returns an error when updating issue state
  it("returns 502 when issue update fails", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: true,
      linearAutoTransitionStateId: "state-doing",
      linearAutoTransitionStateName: "Doing",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      statusText: "Bad Request",
      json: async () => ({
        errors: [{ message: "Issue not found" }],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/issues/issue-123/transition", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json).toEqual({ error: "Issue not found" });

    vi.unstubAllGlobals();
  });
});

// ─── Linear projects ─────────────────────────────────────────────────────────

describe("GET /api/linear/projects", () => {
  it("returns 400 when linear key is not configured", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });
    vi.mocked(resolveApiKey).mockReturnValue(null);

    const res = await app.request("/api/linear/projects", { method: "GET" });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "No Linear connection configured" });
  });

  it("returns project list from Linear API", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          projects: {
            nodes: [
              { id: "p1", name: "My Feature", state: "started" },
              { id: "p2", name: "Backend Rework", state: "planned" },
            ],
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/projects", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      projects: [
        { id: "p1", name: "My Feature", state: "started" },
        { id: "p2", name: "Backend Rework", state: "planned" },
      ],
    });
    vi.unstubAllGlobals();
  });
});

describe("GET /api/linear/project-issues", () => {
  it("returns 400 when projectId is missing", async () => {
    const res = await app.request("/api/linear/project-issues", { method: "GET" });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "projectId is required" });
  });

  it("returns 400 when linear key is not configured", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });
    vi.mocked(resolveApiKey).mockReturnValue(null);

    const res = await app.request("/api/linear/project-issues?projectId=p1", { method: "GET" });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "No Linear connection configured" });
  });

  it("returns recent non-done issues for a project", async () => {
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          issues: {
            nodes: [{
              id: "issue-1",
              identifier: "ENG-42",
              title: "Implement dark mode",
              description: "Add theme support",
              url: "https://linear.app/acme/issue/ENG-42",
              priorityLabel: "Medium",
              state: { name: "In Progress", type: "started" },
              team: { key: "ENG", name: "Engineering" },
              assignee: { name: "Ada" },
              updatedAt: "2026-02-19T10:00:00Z",
            }],
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/project-issues?projectId=p1&limit=5", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      issues: [{
        id: "issue-1",
        identifier: "ENG-42",
        title: "Implement dark mode",
        description: "Add theme support",
        url: "https://linear.app/acme/issue/ENG-42",
        priorityLabel: "Medium",
        stateName: "In Progress",
        stateType: "started",
        teamName: "Engineering",
        teamKey: "ENG",
        assigneeName: "Ada",
        updatedAt: "2026-02-19T10:00:00Z",
      }],
    });

    // Verify the GraphQL query uses projectId variable and correct limit
    const [, requestInit] = vi.mocked(fetchMock).mock.calls[0];
    const requestBody = JSON.parse(String(requestInit?.body ?? "{}"));
    expect(requestBody.variables).toEqual({ projectId: "p1", first: 5 });
    vi.unstubAllGlobals();
  });

  it("orders project issues backlog-like first, then in-progress", async () => {
    // UI issue lists should present queued/backlog work first, followed by started work.
    vi.mocked(settingsManager.getSettings).mockReturnValue({
      anthropicApiKey: "",
      anthropicModel: "claude-sonnet-4-6",
      linearApiKey: "lin_api_123",
      linearAutoTransition: false,
      linearAutoTransitionStateId: "",
      linearAutoTransitionStateName: "",
    linearArchiveTransition: false,
    linearArchiveTransitionStateId: "",
    linearArchiveTransitionStateName: "",
      linearOAuthClientId: "",
      linearOAuthClientSecret: "",
      linearOAuthWebhookSecret: "",
      linearOAuthAccessToken: "",
      linearOAuthRefreshToken: "",
      claudeCodeOAuthToken: "",
      openaiApiKey: "",
      onboardingCompleted: false,
      aiValidationEnabled: false,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      publicUrl: "",
      updateChannel: "stable",
      dockerAutoUpdate: false,
      telemetryEnabled: false,
      defaultSessionMode: "solo" as const,
      kbAutoPrime: false,
      uiuxToolkit: true,
      autoResumeAfterLimit: true,
      councilSecondReviewer: { reviewer: "off" as const, scope: "review-implement" as const },
      kbAnalysis: { newEntriesThreshold: 10, sessionsThreshold: 25, maxAgeDays: 14 },
      diagnosticsMemoryReport: false,
      expectedPlans: {},
      updatedAt: 0,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: async () => ({
        data: {
          issues: {
            nodes: [
              {
                id: "started-1",
                identifier: "ENG-100",
                title: "Ship API",
                description: "",
                url: "https://linear.app/acme/issue/ENG-100",
                priorityLabel: null,
                state: { name: "In Progress", type: "started" },
                team: { key: "ENG", name: "Engineering" },
                assignee: null,
                updatedAt: "2026-02-19T10:00:00Z",
              },
              {
                id: "backlog-1",
                identifier: "ENG-101",
                title: "Scope feature",
                description: "",
                url: "https://linear.app/acme/issue/ENG-101",
                priorityLabel: null,
                state: { name: "Backlog", type: "unstarted" },
                team: { key: "ENG", name: "Engineering" },
                assignee: null,
                updatedAt: "2026-02-19T09:00:00Z",
              },
            ],
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await app.request("/api/linear/project-issues?projectId=p1", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.issues.map((i: { identifier: string }) => i.identifier)).toEqual(["ENG-101", "ENG-100"]);
    vi.unstubAllGlobals();
  });
});

// ─── Linear project mappings ─────────────────────────────────────────────────

describe("GET /api/linear/project-mappings", () => {
  it("returns mapping for a specific repoRoot", async () => {
    const mockMapping = {
      repoRoot: "/home/user/project",
      projectId: "p1",
      projectName: "My Feature",
      createdAt: 1000,
      updatedAt: 1000,
    };
    vi.mocked(linearProjectManager.getMapping).mockReturnValue(mockMapping);

    const res = await app.request(
      "/api/linear/project-mappings?repoRoot=%2Fhome%2Fuser%2Fproject",
      { method: "GET" },
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ mapping: mockMapping });
    expect(linearProjectManager.getMapping).toHaveBeenCalledWith("/home/user/project");
  });

  it("returns null mapping when repoRoot has no mapping", async () => {
    vi.mocked(linearProjectManager.getMapping).mockReturnValue(null);

    const res = await app.request(
      "/api/linear/project-mappings?repoRoot=%2Funknown",
      { method: "GET" },
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ mapping: null });
  });

  it("returns all mappings when no repoRoot specified", async () => {
    const mockMappings = [
      { repoRoot: "/repo-a", projectId: "p1", projectName: "My Feature", createdAt: 1000, updatedAt: 1000 },
      { repoRoot: "/repo-b", projectId: "p2", projectName: "Backend Rework", createdAt: 2000, updatedAt: 2000 },
    ];
    vi.mocked(linearProjectManager.listMappings).mockReturnValue(mockMappings);

    const res = await app.request("/api/linear/project-mappings", { method: "GET" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ mappings: mockMappings });
  });
});

describe("PUT /api/linear/project-mappings", () => {
  it("returns 400 when required fields are missing", async () => {
    const res = await app.request("/api/linear/project-mappings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoRoot: "/repo" }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "repoRoot, projectId, and projectName are required" });
  });

  it("creates a mapping successfully", async () => {
    const res = await app.request("/api/linear/project-mappings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repoRoot: "/home/user/project",
        projectId: "p1",
        projectName: "My Feature",
      }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.mapping).toBeDefined();
    expect(json.mapping.repoRoot).toBe("/home/user/project");
    expect(json.mapping.projectName).toBe("My Feature");
    expect(linearProjectManager.upsertMapping).toHaveBeenCalledWith(
      "/home/user/project",
      { projectId: "p1", projectName: "My Feature" },
    );
  });
});

describe("DELETE /api/linear/project-mappings", () => {
  it("returns 400 when repoRoot is missing", async () => {
    const res = await app.request("/api/linear/project-mappings", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "repoRoot is required" });
  });

  it("returns 404 when mapping not found", async () => {
    vi.mocked(linearProjectManager.removeMapping).mockReturnValue(false);

    const res = await app.request("/api/linear/project-mappings", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoRoot: "/unknown" }),
    });
    expect(res.status).toBe(404);
  });

  it("removes mapping successfully", async () => {
    vi.mocked(linearProjectManager.removeMapping).mockReturnValue(true);

    const res = await app.request("/api/linear/project-mappings", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoRoot: "/home/user/project" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
    expect(linearProjectManager.removeMapping).toHaveBeenCalledWith("/home/user/project");
  });
});
// ─── Git ─────────────────────────────────────────────────────────────────────

describe("GET /api/git/repo-info", () => {
  it("returns repo info for a valid path", async () => {
    const info = {
      repoRoot: "/repo",
      repoName: "my-repo",
      currentBranch: "main",
      defaultBranch: "main",
      isWorktree: false,
    };
    vi.mocked(gitUtils.getRepoInfo).mockReturnValue(info);

    const res = await app.request("/api/git/repo-info?path=/repo", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(info);
    expect(gitUtils.getRepoInfo).toHaveBeenCalledWith("/repo");
  });

  it("returns 400 when path query parameter is missing", async () => {
    const res = await app.request("/api/git/repo-info", { method: "GET" });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "path required" });
  });
});

describe("GET /api/git/branches", () => {
  it("returns branches for a repo", async () => {
    const branches = [
      { name: "main", isCurrent: true, isRemote: false, worktreePath: null, ahead: 0, behind: 0 },
      { name: "dev", isCurrent: false, isRemote: false, worktreePath: null, ahead: 2, behind: 0 },
    ];
    vi.mocked(gitUtils.listBranches).mockReturnValue(branches);

    const res = await app.request("/api/git/branches?repoRoot=/repo", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(branches);
    expect(gitUtils.listBranches).toHaveBeenCalledWith("/repo");
  });
});

describe("POST /api/git/worktree", () => {
  it("creates a worktree", async () => {
    const result = {
      worktreePath: "/home/.companion/worktrees/repo/feat",
      branch: "feat",
      actualBranch: "feat",
      isNew: true,
    };
    vi.mocked(gitUtils.ensureWorktree).mockReturnValue(result);
    const res = await app.request("/api/git/worktree", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoRoot: "/repo", branch: "feat", baseBranch: "main" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(result);
    expect(gitUtils.ensureWorktree).toHaveBeenCalledWith("/repo", "feat", {
      baseBranch: "main",
    });
  });
});

describe("DELETE /api/git/worktree", () => {
  it("removes a worktree", async () => {
    vi.mocked(gitUtils.removeWorktree).mockReturnValue({ removed: true });
    const res = await app.request("/api/git/worktree", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoRoot: "/repo", worktreePath: "/wt/feat", force: true }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ removed: true });
    expect(gitUtils.removeWorktree).toHaveBeenCalledWith("/repo", "/wt/feat", { force: true });
  });
});


// ─── Session Naming ─────────────────────────────────────────────────────────

describe("PATCH /api/sessions/:id/name", () => {
  it("updates session name and returns ok", async () => {
    launcher.getSession.mockReturnValue({ sessionId: "s1", state: "running", cwd: "/test" });

    const res = await app.request("/api/sessions/s1/name", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Fix auth bug" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true, name: "Fix auth bug" });
    expect(sessionNames.setName).toHaveBeenCalledWith("s1", "Fix auth bug");
    // Verify the name update is broadcast to connected browsers via WebSocket
    expect(bridge.broadcastNameUpdate).toHaveBeenCalledWith("s1", "Fix auth bug");
  });

  it("trims whitespace from name", async () => {
    launcher.getSession.mockReturnValue({ sessionId: "s1", state: "running", cwd: "/test" });

    const res = await app.request("/api/sessions/s1/name", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "  My Session  " }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ ok: true, name: "My Session" });
    expect(sessionNames.setName).toHaveBeenCalledWith("s1", "My Session");
  });

  it("returns 404 when session not found", async () => {
    launcher.getSession.mockReturnValue(undefined);

    const res = await app.request("/api/sessions/nonexistent/name", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Some name" }),
    });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json).toEqual({ error: "Session not found" });
  });

  it("returns 400 when name is empty", async () => {
    const res = await app.request("/api/sessions/s1/name", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "name is required" });
  });

  it("returns 400 when name is missing", async () => {
    const res = await app.request("/api/sessions/s1/name", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
  });
});

// ─── Filesystem ──────────────────────────────────────────────────────────────

describe("GET /api/fs/home", () => {
  it("returns home directory and cwd", async () => {
    const res = await app.request("/api/fs/home", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toHaveProperty("home");
    expect(json).toHaveProperty("cwd");
    expect(typeof json.home).toBe("string");
    expect(typeof json.cwd).toBe("string");
  });

  it("returns home as cwd when process.cwd() is the package root", async () => {
    const origCwd = process.cwd;
    const origEnv = process.env.__COMPANION_PACKAGE_ROOT;
    try {
      process.env.__COMPANION_PACKAGE_ROOT = "/opt/companion";
      process.cwd = () => "/opt/companion";
      const res = await app.request("/api/fs/home", { method: "GET" });
      const json = await res.json();
      expect(json.cwd).toBe(json.home);
    } finally {
      process.cwd = origCwd;
      process.env.__COMPANION_PACKAGE_ROOT = origEnv;
    }
  });

  it("returns home as cwd when process.cwd() is inside the package root", async () => {
    const origCwd = process.cwd;
    const origEnv = process.env.__COMPANION_PACKAGE_ROOT;
    try {
      process.env.__COMPANION_PACKAGE_ROOT = "/opt/companion";
      process.cwd = () => "/opt/companion/node_modules/.bin";
      const res = await app.request("/api/fs/home", { method: "GET" });
      const json = await res.json();
      expect(json.cwd).toBe(json.home);
    } finally {
      process.cwd = origCwd;
      process.env.__COMPANION_PACKAGE_ROOT = origEnv;
    }
  });

  it("returns actual cwd when launched from a project directory", async () => {
    const origCwd = process.cwd;
    const origEnv = process.env.__COMPANION_PACKAGE_ROOT;
    try {
      process.env.__COMPANION_PACKAGE_ROOT = "/opt/companion";
      process.cwd = () => "/Users/testuser/my-project";
      const res = await app.request("/api/fs/home", { method: "GET" });
      const json = await res.json();
      expect(json.cwd).toBe("/Users/testuser/my-project");
    } finally {
      process.cwd = origCwd;
      process.env.__COMPANION_PACKAGE_ROOT = origEnv;
    }
  });

  it("returns home as cwd when process.cwd() equals home directory", async () => {
    const { homedir } = await import("node:os");
    const origCwd = process.cwd;
    const origEnv = process.env.__COMPANION_PACKAGE_ROOT;
    try {
      delete process.env.__COMPANION_PACKAGE_ROOT;
      process.cwd = () => homedir();
      const res = await app.request("/api/fs/home", { method: "GET" });
      const json = await res.json();
      expect(json.cwd).toBe(json.home);
    } finally {
      process.cwd = origCwd;
      process.env.__COMPANION_PACKAGE_ROOT = origEnv;
    }
  });
});

describe("GET /api/fs/diff", () => {
  it("returns 400 when path is missing", async () => {
    const res = await app.request("/api/fs/diff", { method: "GET" });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "path required" });
  });

  it("diffs against HEAD by default when no base param is provided", async () => {
    // Validates that /api/fs/diff defaults to HEAD (uncommitted changes only).
    const diffOutput = `diff --git a/file.ts b/file.ts
--- a/file.ts
+++ b/file.ts
@@ -1,3 +1,3 @@
 line1
-old line
+new line
 line3`;
    vi.mocked(execSync)
      .mockReturnValueOnce("/repo\n") // rev-parse --show-toplevel
      .mockReturnValueOnce("file.ts\n") // ls-files --full-name
      .mockReturnValueOnce(diffOutput); // git diff HEAD

    const res = await app.request("/api/fs/diff?path=/repo/file.ts", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.diff).toBe(diffOutput);
    expect(json.path).toContain("file.ts");
    expect(vi.mocked(execSync)).toHaveBeenCalledWith(
      expect.stringContaining("git diff HEAD"),
      expect.objectContaining({ encoding: "utf-8", timeout: 5000 }),
    );
  });

  it("diffs against default branch when base=default-branch", async () => {
    // Validates that /api/fs/diff uses the repository default branch as base (origin/main here).
    const diffOutput = `diff --git a/file.ts b/file.ts
--- a/file.ts
+++ b/file.ts
@@ -1,3 +1,3 @@
 line1
-old line
+new line
 line3`;
    vi.mocked(execSync)
      .mockReturnValueOnce("/repo\n") // rev-parse --show-toplevel
      .mockReturnValueOnce("file.ts\n") // ls-files --full-name
      .mockReturnValueOnce("refs/remotes/origin/main\n") // symbolic-ref refs/remotes/origin/HEAD
      .mockReturnValueOnce(diffOutput); // git diff origin/main

    const res = await app.request("/api/fs/diff?path=/repo/file.ts&base=default-branch", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.diff).toBe(diffOutput);
    expect(json.path).toContain("file.ts");
    expect(vi.mocked(execSync)).toHaveBeenCalledWith(
      expect.stringContaining("git diff origin/main"),
      expect.objectContaining({ encoding: "utf-8", timeout: 5000 }),
    );
  });

  it("returns no-index diff for untracked files", async () => {
    // Untracked files have no base-branch diff content, so API must fallback to a full-file no-index diff.
    const untrackedDiff = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..e69de29
--- /dev/null
+++ b/new.txt
@@ -0,0 +1 @@
+hello`;

    vi.mocked(execSync)
      .mockReturnValueOnce("/repo\n") // rev-parse --show-toplevel
      .mockReturnValueOnce("new.txt\n") // ls-files --full-name
      .mockReturnValueOnce("refs/remotes/origin/main\n") // symbolic-ref refs/remotes/origin/HEAD
      .mockReturnValueOnce("") // git diff origin/main -> empty for untracked
      .mockReturnValueOnce("new.txt\n") // ls-files --others --exclude-standard
      .mockImplementationOnce(() => {
        const err = new Error("diff exits with 1 for differences") as Error & { stdout: string };
        err.stdout = untrackedDiff;
        throw err;
      }); // git diff --no-index

    const res = await app.request("/api/fs/diff?path=/repo/new.txt&base=default-branch", { method: "GET" });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.diff).toContain("new file mode");
    expect(vi.mocked(execSync)).toHaveBeenCalledWith(
      expect.stringContaining("git diff --no-index -- /dev/null"),
      expect.objectContaining({ encoding: "utf-8", timeout: 5000 }),
    );
  });

  it("falls back to local default branch when origin HEAD is unavailable", async () => {
    // Ensures fallback chain works when symbolic-ref fails (e.g. no origin/HEAD): use local fallback branch.
    const diffOutput = `diff --git a/file.ts b/file.ts
--- a/file.ts
+++ b/file.ts
@@ -1,2 +1,3 @@
 line1
+added`;
    vi.mocked(execSync)
      .mockReturnValueOnce("/repo\n") // rev-parse --show-toplevel
      .mockReturnValueOnce("file.ts\n") // ls-files --full-name
      .mockImplementationOnce(() => {
        const err = new Error("no symbol ref") as Error & { stdout: string };
        err.stdout = "error: ref refs/remotes/origin/HEAD is not a symbolic ref";
        throw err;
      }) // symbolic-ref refs/remotes/origin/HEAD unavailable
      .mockReturnValueOnce("main\n") // branch --list fallback
      .mockReturnValueOnce(diffOutput); // git diff main

    const res = await app.request("/api/fs/diff?path=/repo/file.ts&base=default-branch", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.diff).toBe(diffOutput);
    expect(vi.mocked(execSync)).toHaveBeenCalledWith(
      expect.stringContaining("git diff main"),
      expect.objectContaining({ encoding: "utf-8", timeout: 5000 }),
    );
  });

  it("returns empty diff when git command fails", async () => {
    vi.mocked(execSync).mockImplementationOnce(() => {
      throw new Error("not a git repository");
    });

    const res = await app.request("/api/fs/diff?path=/not-a-repo/file.ts", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.diff).toBe("");
    expect(json.path).toContain("file.ts");
  });
});

// ─── Backends ─────────────────────────────────────────────────────────────────

describe("GET /api/backends", () => {
  it("returns both backends with availability + per-backend auth status", async () => {
    // resolveBinary returns a path for both binaries
    mockResolveBinary
      .mockReturnValueOnce("/usr/bin/claude")
      .mockReturnValueOnce("/usr/bin/codex");
    mockGetClaudeAuthStatus.mockReturnValueOnce({ authState: "authorized", authMethod: "oauth" });
    mockGetCodexAuthStatus.mockReturnValueOnce({ authState: "unauthorized" });
    mockProbePairingCapability.mockResolvedValueOnce({
      primary: { binary: "claude", available: true, version: "1.0.0" },
      observer: { binary: "codex", available: true, version: "1.0.0" },
      supported: true,
    });

    const res = await app.request("/api/backends", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual([
      { id: "claude", name: "Claude Code", available: true, authState: "authorized", authMethod: "oauth" },
      {
        id: "codex",
        name: "Codex",
        available: true,
        authState: "unauthorized",
        councilObserverReviewAvailable: true,
      },
    ]);
  });

  it("surfaces an expired Claude OAuth token as authState=expired", async () => {
    mockResolveBinary
      .mockReturnValueOnce("/usr/bin/claude")
      .mockReturnValueOnce(null);
    mockGetClaudeAuthStatus.mockReturnValueOnce({ authState: "expired", authMethod: "oauth" });
    mockProbePairingCapability.mockResolvedValueOnce({
      primary: { binary: "claude", available: true, version: "1.0.0" },
      observer: { binary: "codex", available: false, reason: "Codex CLI not detected — install or sign in." },
      supported: false,
    });

    const res = await app.request("/api/backends", { method: "GET" });
    const json = await res.json();
    expect(json[0]).toMatchObject({ id: "claude", authState: "expired", authMethod: "oauth" });
  });

  it("marks backends as unavailable when binary is not found (auth not probed)", async () => {
    // resolveBinary returns null for both
    mockResolveBinary
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null);
    mockProbePairingCapability.mockResolvedValueOnce({
      primary: { binary: "claude", available: false, reason: "Claude unavailable" },
      observer: { binary: "codex", available: false, reason: "Codex CLI not detected — install or sign in." },
      supported: false,
    });

    const res = await app.request("/api/backends", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    // No authState when the binary is absent — auth is moot and not computed.
    expect(json).toEqual([
      { id: "claude", name: "Claude Code", available: false },
      {
        id: "codex",
        name: "Codex",
        available: false,
        councilObserverReviewAvailable: false,
        councilObserverReviewReason: "Codex CLI not detected — install or sign in.",
      },
    ]);
    expect(mockGetClaudeAuthStatus).not.toHaveBeenCalled();
    expect(mockGetCodexAuthStatus).not.toHaveBeenCalled();
  });

  it("handles mixed availability", async () => {
    mockResolveBinary
      .mockReturnValueOnce("/usr/bin/claude") // claude found
      .mockReturnValueOnce(null); // codex not found
    mockGetClaudeAuthStatus.mockReturnValueOnce({ authState: "authorized", authMethod: "env" });
    mockProbePairingCapability.mockResolvedValueOnce({
      primary: { binary: "claude", available: true, version: "1.0.0" },
      observer: { binary: "codex", available: false, reason: "Codex CLI not detected — install or sign in." },
      supported: false,
    });

    const res = await app.request("/api/backends", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json[0].available).toBe(true);
    expect(json[0].authState).toBe("authorized");
    expect(json[1].available).toBe(false);
    expect(json[1].authState).toBeUndefined();
    expect(json[1].councilObserverReviewAvailable).toBe(false);
    expect(json[1].councilObserverReviewReason).toBe("Codex CLI not detected — install or sign in.");
  });
});

describe("GET /api/backends/:id/models", () => {
  it("returns codex models from cache file sorted by priority", async () => {
    const cacheContent = JSON.stringify({
      models: [
        { slug: "gpt-5.1-codex-mini", display_name: "gpt-5.1-codex-mini", description: "Fast model", visibility: "list", priority: 10 },
        { slug: "gpt-5.2-codex", display_name: "gpt-5.2-codex", description: "Frontier model", visibility: "list", priority: 0 },
        { slug: "gpt-5-codex", display_name: "gpt-5-codex", description: "Old model", visibility: "hide", priority: 8 },
      ],
    });
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(cacheContent);

    const res = await app.request("/api/backends/codex/models", { method: "GET" });
    expect(refreshCodexModels).toHaveBeenCalledWith();

    expect(res.status).toBe(200);
    const json = await res.json();
    // Should only include visible models, sorted by priority
    // Registry mock returns null for every slug → each is flagged untested.
    expect(json).toEqual([
      { value: "gpt-5.2-codex", label: "gpt-5.2-codex", description: "Frontier model", untested: true },
      { value: "gpt-5.1-codex-mini", label: "gpt-5.1-codex-mini", description: "Fast model", untested: true },
    ]);
  });

  it("returns 404 when codex cache file does not exist", async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const res = await app.request("/api/backends/codex/models", { method: "GET" });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toContain("Codex models cache not found");
  });

  it("returns 500 when cache file is malformed", async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue("not valid json{{{");

    const res = await app.request("/api/backends/codex/models", { method: "GET" });

    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toContain("Failed to parse");
  });

  it("returns 404 with no_key_configured body when anthropicApiKey is empty (claude branch — EC-17 fail-CLOSED)", async () => {
    // Default settings mock returns anthropicApiKey: "" → cache mock returns
    // {kind: "no-key"} → handler maps to 404 with fixed-enum body.
    const res = await app.request("/api/backends/claude/models", { method: "GET" });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no_key_configured" });
  });

  it("returns 200 with sorted models when anthropicApiKey is configured (claude branch — happy path)", async () => {
    // Override the cache mock for THIS test only: simulate a successful
    // resolution that returns the cached/fetched model list.
    vi.mocked(anthropicModelsCache.getAnthropicModels).mockResolvedValueOnce({
      kind: "ok",
      source: "network",
      fetched_at: 1_000_000_000_000,
      models: [
        { value: "claude-opus-4-8", label: "Opus 4.8", description: "Claude Opus 4.8" },
        { value: "claude-sonnet-4-6", label: "Sonnet 4.6", description: "Claude Sonnet 4.6" },
      ],
    });

    const res = await app.request("/api/backends/claude/models", { method: "GET" });

    expect(res.status).toBe(200);
    const body = await res.json();
    // Registry mock returns null → each served model carries `untested: true`.
    expect(body).toEqual([
      { value: "claude-opus-4-8", label: "Opus 4.8", description: "Claude Opus 4.8", untested: true },
      { value: "claude-sonnet-4-6", label: "Sonnet 4.6", description: "Claude Sonnet 4.6", untested: true },
    ]);
  });

  it("returns 502 upstream_unauthorized when Anthropic rejects the API key (claude branch — server is honest broker)", async () => {
    // Backend R2: bad upstream key surfaces as 502 server-side, NOT 401
    // (which would trigger Aura's bearer-auth re-flow on the browser).
    vi.mocked(anthropicModelsCache.getAnthropicModels).mockResolvedValueOnce({
      kind: "upstream-auth",
      httpStatus: 401,
    });

    const res = await app.request("/api/backends/claude/models", { method: "GET" });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "upstream_unauthorized" });
  });

  it("returns 502 upstream_unavailable when Anthropic is unreachable AND no cache (claude branch)", async () => {
    vi.mocked(anthropicModelsCache.getAnthropicModels).mockResolvedValueOnce({
      kind: "upstream-unavailable",
      reason: "5xx",
    });

    const res = await app.request("/api/backends/claude/models", { method: "GET" });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "upstream_unavailable" });
  });

  it("preserves the original 404 fallback for unknown backendId", async () => {
    // Non-codex, non-claude → original frontend-defaults hint.
    const res = await app.request("/api/backends/foobar/models", { method: "GET" });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toContain("frontend defaults");
  });

  // ─── Model-registry Task 3: additive status/replacement enrichment ───

  it("overlays registry status/replacement onto codex models (additive, operator-internal fields stripped)", async () => {
    const cacheContent = JSON.stringify({
      models: [
        { slug: "gpt-5.2-codex", display_name: "gpt-5.2-codex", description: "Frontier model", visibility: "list", priority: 0 },
      ],
    });
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(cacheContent);
    // Annotate this single slug as retired with a same-tier replacement, plus
    // operator-internal fields that MUST NOT cross the wire (Hunt REC-4).
    vi.mocked(modelRegistry.lookupModel).mockReturnValueOnce({
      id: "gpt-5.2-codex",
      backend: "codex",
      status: "retired",
      replacement: "gpt-5.3-codex",
      tier: "max",
      riskFlags: ["export_control_sensitive"],
    });

    const res = await app.request("/api/backends/codex/models", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual([
      {
        value: "gpt-5.2-codex",
        label: "gpt-5.2-codex",
        description: "Frontier model",
        status: "retired",
        replacement: "gpt-5.3-codex",
      },
    ]);
    // tier + riskFlags are operator-internal — they never appear in the payload.
    expect(json[0]).not.toHaveProperty("tier");
    expect(json[0]).not.toHaveProperty("riskFlags");
  });

  it("marks a model the registry does not annotate as untested (honest status; additive field old clients ignore)", async () => {
    const cacheContent = JSON.stringify({
      models: [
        { slug: "gpt-5.2-codex", display_name: "gpt-5.2-codex", description: "Frontier model", visibility: "list", priority: 0 },
      ],
    });
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(cacheContent);
    // Default mock returns null (not in registry). No lifecycle status is
    // invented, but the model is flagged `untested` so the dropdown can say
    // so instead of implying it was verified.
    const res = await app.request("/api/backends/codex/models", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual([
      { value: "gpt-5.2-codex", label: "gpt-5.2-codex", description: "Frontier model", untested: true },
    ]);
    expect(json[0]).not.toHaveProperty("status");
  });

  it("a registry-bundled model (opus-5-5) is NOT flagged untested", async () => {
    // The operator's daily model was labelled "Untested" because the bundled
    // registry was stale. A registry entry means verified: no `untested`.
    vi.mocked(anthropicModelsCache.getAnthropicModels).mockResolvedValueOnce({
      kind: "ok",
      source: "network",
      fetched_at: 1_000_000_000_000,
      models: [{ value: "claude-opus-5-5", label: "Opus 5.5", description: "Claude Opus 5.5" }],
    });
    vi.mocked(modelRegistry.lookupModel).mockReturnValueOnce({
      id: "claude-opus-5-5", backend: "claude", status: "active", replacement: null, tier: "max",
    });

    const res = await app.request("/api/backends/claude/models", { method: "GET" });
    const json = await res.json();
    expect(json).toEqual([
      { value: "claude-opus-5-5", label: "Opus 5.5", description: "Claude Opus 5.5", status: "active", replacement: null },
    ]);
    expect(json[0]).not.toHaveProperty("untested");
  });

  it("a model observed working in a session is verifiedBy=observed, not untested", async () => {
    // Not in the registry, but a session completed a successful turn on it.
    const cacheContent = JSON.stringify({
      models: [
        { slug: "gpt-6-sol", display_name: "gpt-6-sol", description: "Observed", visibility: "list", priority: 0 },
        { slug: "gpt-5.6-luna", display_name: "gpt-5.6-luna", description: "Never run", visibility: "list", priority: 1 },
      ],
    });
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(cacheContent);
    const has = vi.fn((backend: string, id: string) => backend === "codex" && id === "gpt-6-sol");
    vi.mocked(verifiedModels.getVerifiedModelStore).mockReturnValue({ has } as any);
    try {
      const res = await app.request("/api/backends/codex/models", { method: "GET" });
      const json = await res.json();
      expect(json).toEqual([
        { value: "gpt-6-sol", label: "gpt-6-sol", description: "Observed", verifiedBy: "observed" },
        { value: "gpt-5.6-luna", label: "gpt-5.6-luna", description: "Never run", untested: true },
      ]);
    } finally {
      vi.mocked(verifiedModels.getVerifiedModelStore).mockReturnValue(null);
    }
  });

  it("overlays registry annotations onto claude models (claude branch)", async () => {
    vi.mocked(anthropicModelsCache.getAnthropicModels).mockResolvedValueOnce({
      kind: "ok",
      source: "network",
      fetched_at: 1_000_000_000_000,
      models: [{ value: "claude-opus-4-8", label: "Opus 4.8", description: "Claude Opus 4.8" }],
    });
    vi.mocked(modelRegistry.lookupModel).mockReturnValueOnce({
      id: "claude-opus-4-8",
      backend: "claude",
      status: "degraded",
      replacement: null,
      tier: "max",
    });

    const res = await app.request("/api/backends/claude/models", { method: "GET" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { value: "claude-opus-4-8", label: "Opus 4.8", description: "Claude Opus 4.8", status: "degraded", replacement: null },
    ]);
  });

  it("threads parentSignal (c.req.raw.signal) into getAnthropicModels — browser-cancel propagation", async () => {
    // PR #91 burndown Task 1 (closes Council Review 2026-06-04-1826 P1 #2):
    // routes.ts MUST pass Hono's request AbortSignal so `resolveCoalescedSignal`
    // in anthropic-models-cache.ts is actually reachable. Without this, the
    // ternary at anthropic-models-cache.ts:665 always falls into the
    // timeoutController branch, and `AbortSignal.any` coalescing is dead code.
    //
    // Mutation-resistance (EC-42): reverting routes.ts:1586 to drop the deps
    // arg makes `lastCall[1]` undefined → this test goes RED.
    vi.mocked(anthropicModelsCache.getAnthropicModels).mockResolvedValueOnce({
      kind: "ok",
      source: "memory",
      fetched_at: Date.now(),
      models: [],
    });

    await app.request("/api/backends/claude/models", { method: "GET" });

    const calls = vi.mocked(anthropicModelsCache.getAnthropicModels).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const lastCall = calls[calls.length - 1];
    expect(lastCall[1]).toBeDefined();
    expect(lastCall[1]?.parentSignal).toBeInstanceOf(AbortSignal);
  });
});

// ─── Session creation with backend type ──────────────────────────────────────

describe("POST /api/sessions/create with backend", () => {
  // Route delegates to orchestrator.createSession — backend resolution is tested
  // in session-orchestrator.test.ts. Route tests verify the body is passed through.

  it("passes backend codex through to orchestrator", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-5.2-codex", cwd: "/test", backend: "codex" }),
    });

    expect(res.status).toBe(200);
    expect(orchestrator.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-5.2-codex", backend: "codex" }),
    );
  });

  it("passes request without backend to orchestrator (defaults handled by orchestrator)", async () => {
    const res = await app.request("/api/sessions/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test" }),
    });

    expect(res.status).toBe(200);
    expect(orchestrator.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/test" }),
    );
  });
});

// ─── Per-session usage limits ─────────────────────────────────────────────────

describe("GET /api/sessions/:id/usage-limits", () => {
  it("returns Claude usage limits for a claude session", async () => {
    bridge.getSession.mockReturnValue({ backendType: "claude" });
    mockGetUsageLimits.mockResolvedValue({
      five_hour: { utilization: 42, resets_at: "2025-01-01T12:00:00Z" },
      seven_day: { utilization: 15, resets_at: null },
      extra_usage: null,
    });

    const res = await app.request("/api/sessions/s1/usage-limits", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      five_hour: { utilization: 42, resets_at: "2025-01-01T12:00:00Z" },
      seven_day: { utilization: 15, resets_at: null },
      extra_usage: null,
    });
    expect(mockGetUsageLimits).toHaveBeenCalled();
  });

  it("returns mapped Codex rate limits for a codex session", async () => {
    bridge.getSession.mockReturnValue({ backendType: "codex" });
    bridge.getCodexRateLimits.mockReturnValue({
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1730947200 * 1000 },
      secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1731552000 * 1000 },
    });

    const res = await app.request("/api/sessions/s1/usage-limits", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.five_hour).toEqual({
      utilization: 25,
      resets_at: new Date(1730947200 * 1000).toISOString(),
    });
    expect(json.seven_day).toEqual({
      utilization: 10,
      resets_at: new Date(1731552000 * 1000).toISOString(),
    });
    expect(json.extra_usage).toBeNull();
    expect(mockGetUsageLimits).not.toHaveBeenCalled();
  });

  it("returns empty limits when codex session has no rate limits yet", async () => {
    bridge.getSession.mockReturnValue({ backendType: "codex" });
    bridge.getCodexRateLimits.mockReturnValue(null);

    const res = await app.request("/api/sessions/s1/usage-limits", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    // LLM-auth phase 1 (S4 parity): empty windows carry an explicit reason.
    expect(json).toEqual({ five_hour: null, seven_day: null, extra_usage: null, reason: "unknown" });
  });

  it("maps Codex rate limits when bridge still returns second-based timestamps", async () => {
    bridge.getSession.mockReturnValue({ backendType: "codex" });
    bridge.getCodexRateLimits.mockReturnValue({
      // Backward-compat coverage for pre-normalized payloads from bridge/session state.
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1730947200 },
      secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1731552000 },
    });

    const res = await app.request("/api/sessions/s1/usage-limits", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.five_hour).toEqual({
      utilization: 25,
      resets_at: new Date(1730947200 * 1000).toISOString(),
    });
    expect(json.seven_day).toEqual({
      utilization: 10,
      resets_at: new Date(1731552000 * 1000).toISOString(),
    });
  });

  it("handles codex rate limits with null secondary", async () => {
    bridge.getSession.mockReturnValue({ backendType: "codex" });
    bridge.getCodexRateLimits.mockReturnValue({
      primary: { usedPercent: 50, windowDurationMins: 300, resetsAt: 0 },
      secondary: null,
    });

    const res = await app.request("/api/sessions/s1/usage-limits", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.five_hour).toEqual({ utilization: 50, resets_at: null });
    expect(json.seven_day).toBeNull();
  });

  it("falls back to Claude limits when session is not found", async () => {
    bridge.getSession.mockReturnValue(null);
    mockGetUsageLimits.mockResolvedValue({
      five_hour: null,
      seven_day: null,
      extra_usage: null,
    });

    const res = await app.request("/api/sessions/unknown/usage-limits", { method: "GET" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ five_hour: null, seven_day: null, extra_usage: null });
    expect(mockGetUsageLimits).toHaveBeenCalled();
  });
});

// ─── SSE Session Creation Streaming ──────────────────────────────────────────

/** Parse an SSE response body into an array of {event, data} objects */
async function parseSSE(res: Response): Promise<{ event: string; data: string }[]> {
  const text = await res.text();
  const events: { event: string; data: string }[] = [];
  // SSE frames are separated by double newlines
  for (const block of text.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = "message";
    let data = "";
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data = line.slice(5).trim();
    }
    if (data) events.push({ event, data });
  }
  return events;
}

describe("POST /api/sessions/create-stream", () => {
  // Route delegates to orchestrator.createSessionStreaming — detailed orchestration logic
  // (git ops, container creation, image pulling, etc.) is tested in session-orchestrator.test.ts.
  // Route tests verify SSE transport: progress events are emitted, done/error events are correct.

  it("emits progress events from orchestrator and done event on success", async () => {
    // Mock createSessionStreaming to call the progress callback with some events
    orchestrator.createSessionStreaming.mockImplementation(async (_body: any, onProgress: any) => {
      await onProgress("resolving_env", "Resolving environment...", "in_progress");
      await onProgress("resolving_env", "Resolving environment...", "done");
      await onProgress("launching_cli", "Launching Claude Code...", "in_progress");
      await onProgress("launching_cli", "Launching Claude Code...", "done");
      return {
        ok: true,
        session: { sessionId: "session-1", state: "starting", cwd: "/test", createdAt: Date.now(), backendType: "claude" },
      };
    });

    const res = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const events = await parseSSE(res);

    // Should have progress events
    const progressEvents = events.filter((e) => e.event === "progress");
    expect(progressEvents.length).toBe(4);

    // First progress should be resolving_env in_progress
    const first = JSON.parse(progressEvents[0].data);
    expect(first.step).toBe("resolving_env");
    expect(first.status).toBe("in_progress");

    // Done event should be emitted with session info
    const doneEvent = events.find((e) => e.event === "done");
    expect(doneEvent).toBeDefined();
    const doneData = JSON.parse(doneEvent!.data);
    expect(doneData.sessionId).toBe("session-1");
    expect(doneData.cwd).toBe("/test");
  });

  it("emits error event when orchestrator returns failure", async () => {
    orchestrator.createSessionStreaming.mockResolvedValue({
      ok: false,
      error: "Invalid backend: invalid",
      status: 400,
    });

    const res = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test", backend: "invalid" }),
    });

    expect(res.status).toBe(200);
    const events = await parseSSE(res);
    const errorEvent = events.find((e) => e.event === "error");
    expect(errorEvent).toBeDefined();
    expect(JSON.parse(errorEvent!.data).error).toContain("Invalid backend");
  });

  it("passes request body through to orchestrator", async () => {
    const body = {
      cwd: "/test",
      backend: "codex",
      branch: "feat/new",
      useWorktree: true,
      sandboxEnabled: true,
      sandboxSlug: "docker",
    };

    const res = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(res.status).toBe(200);
    // The stream route applies the same worktree-isolation default (`auto`).
    expect(orchestrator.createSessionStreaming).toHaveBeenCalledWith(
      { ...body, isolation: "auto" },
      expect.any(Function),
    );
  });

  it("does not emit done event when orchestrator returns error", async () => {
    orchestrator.createSessionStreaming.mockImplementation(async (_body: any, onProgress: any) => {
      await onProgress("resolving_env", "Resolving environment...", "in_progress");
      return { ok: false, error: "CLI binary not found", status: 500 };
    });

    const res = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/test" }),
    });

    const events = await parseSSE(res);
    const doneEvent = events.find((e) => e.event === "done");
    expect(doneEvent).toBeUndefined();
    const errorEvent = events.find((e) => e.event === "error");
    expect(errorEvent).toBeDefined();
  });
});

describe("POST /api/sessions/create-stream — Council Mode branch (Beck council review #9)", () => {
  it("delegates to createCouncilGroup with stripped base body and emits done with pair shape", async () => {
    const res = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        model: "claude-sonnet-4-6",
        councilMode: "council",
        councilPairing: "claude+codex",
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const events = await parseSSE(res);
    // Two progress events — open + close bracket for the pair spawn.
    const progress = events.filter((e) => e.event === "progress");
    expect(progress.length).toBe(2);
    expect(JSON.parse(progress[0].data).status).toBe("in_progress");
    expect(JSON.parse(progress[1].data).status).toBe("done");

    // Done event carries the council shape with both halves.
    const done = events.find((e) => e.event === "done");
    expect(done).toBeDefined();
    const doneData = JSON.parse(done!.data);
    expect(doneData.sessionGroupId).toBe("grp_test_council");
    expect(doneData.sessionId).toBe("sess_orch");
    expect(doneData.observerSessionId).toBe("sess_obs");
    expect(doneData.backendType).toBe("claude");

    // The non-stream path MUST NOT be invoked in the SSE Council branch.
    expect(orchestrator.createSessionStreaming).not.toHaveBeenCalled();
    // Coordinator received the base body with councilMode/councilPairing stripped.
    expect(orchestrator.createCouncilGroup).toHaveBeenCalledWith(expect.objectContaining({
      pairing: "claude+codex",
      base: { cwd: "/work/repo", model: "claude-sonnet-4-6" },
    }));
  });

  // P6/FIX-H-MODEL — the SSE branch strips and forwards observerModel the
  // same way as the plain create route.
  it("forwards observerModel top-level and rejects a malformed one", async () => {
    const ok = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/work/repo", model: "claude-opus-5-5", observerModel: "gpt-5.5", councilMode: "council", councilPairing: "claude+codex" }),
    });
    await parseSSE(ok);
    expect(orchestrator.createCouncilGroup).toHaveBeenCalledWith({
      pairing: "claude+codex",
      base: { cwd: "/work/repo", model: "claude-opus-5-5" },
      observerModel: "gpt-5.5",
    });
    orchestrator.createCouncilGroup.mockClear();
    const bad = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: "/work/repo", observerModel: 7, councilMode: "council", councilPairing: "claude+codex" }),
    });
    const events = await parseSSE(bad);
    expect(JSON.parse(events.find((e) => e.event === "error")!.data).error).toMatch(/Invalid observerModel/);
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
  });

  it("emits error event for an invalid pairing BEFORE any progress event fires", async () => {
    const res = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        councilMode: "council",
        councilPairing: "claude+gpt",
      }),
    });
    expect(res.status).toBe(200);
    const events = await parseSSE(res);
    // Error event present; no progress fired (validation runs first).
    const error = events.find((e) => e.event === "error");
    expect(error).toBeDefined();
    expect(JSON.parse(error!.data).error).toMatch(/Invalid pairing/);
    const progress = events.filter((e) => e.event === "progress");
    expect(progress.length).toBe(0);
    // Coordinator was never invoked.
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
  });

  it("propagates coordinator failure as an error SSE event", async () => {
    orchestrator.createCouncilGroup.mockResolvedValueOnce({
      ok: false,
      error: "observer spawn timed out",
      status: 504,
    });
    const res = await app.request("/api/sessions/create-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd: "/work/repo",
        councilMode: "council",
        councilPairing: "claude+codex",
      }),
    });
    expect(res.status).toBe(200);
    const events = await parseSSE(res);
    // First progress fired (validation passed); then error.
    const progress = events.filter((e) => e.event === "progress");
    expect(progress.length).toBe(1);
    const error = events.find((e) => e.event === "error");
    expect(error).toBeDefined();
    expect(JSON.parse(error!.data).error).toMatch(/observer spawn timed out/);
  });
});

// ---------------------------------------------------------------------------
// Auth endpoints
// ---------------------------------------------------------------------------

// SEC-S1: a local reverse proxy (Tailscale Funnel/Serve, nginx) connects
// from 127.0.0.1 but relays a remote client. The localhost bypass and
// /auth/auto token hand-out must only apply to a direct local request.
describe("localhost bypass ignores proxied requests (SEC-S1)", () => {
  // Hono passes the third app.request() arg as c.env — emulate Bun's
  // server.requestIP() reporting a loopback TCP source address.
  const loopbackEnv = { requestIP: () => ({ address: "127.0.0.1" }) };

  it("GET /auth/auto returns the token to a clean loopback request", async () => {
    const res = await app.request("/api/auth/auto", {}, loopbackEnv);
    expect(await res.json()).toEqual({ ok: true, token: "test-token-for-routes" });
  });

  it("GET /auth/auto refuses loopback + X-Forwarded-For", async () => {
    const res = await app.request("/api/auth/auto", { headers: { "X-Forwarded-For": "203.0.113.7" } }, loopbackEnv);
    expect(await res.json()).toEqual({ ok: false });
  });

  it("GET /auth/auto refuses loopback + Tailscale-User-Login", async () => {
    const res = await app.request("/api/auth/auto", { headers: { "Tailscale-User-Login": "x@example.com" } }, loopbackEnv);
    expect(await res.json()).toEqual({ ok: false });
  });

  // Council review 2026-11-15 P1 #2: a page on another site, opened in the
  // local user's browser, can fire a "simple" (text/plain) cross-site POST at
  // localhost with no preflight. The localhost bypass must not run it.
  it("localhost bypass refuses a state-changing request carrying a foreign Origin; own/no Origin pass", async () => {
    const { verifyToken } = await import("./auth-manager.js");
    (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(false);
    try {
      const post = (headers: Record<string, string>) =>
        app.request("/api/llm-auth/recheck", { method: "POST", headers: { "Content-Type": "text/plain", ...headers }, body: "{}" }, loopbackEnv);
      expect((await post({ Origin: "https://evil.example" })).status).toBe(403);
      expect((await post({ Origin: "null" })).status).toBe(403);
      expect((await post({ Origin: "http://localhost:3456", Host: "localhost:3456" })).status).not.toBe(403);
      expect((await post({})).status).not.toBe(403);
      // A cross-site GET cannot read the answer (no CORS) and stays as before.
      const get = await app.request("/api/sessions", { headers: { Origin: "https://evil.example" } }, loopbackEnv);
      expect(get.status).toBe(200);
    } finally {
      (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(true);
    }
  });

  it("DNS rebinding: loopback with a foreign Host gets no token from /auth/auto and no bypass", async () => {
    const { verifyToken } = await import("./auth-manager.js");
    (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(false);
    try {
      const auto = await app.request("/api/auth/auto", { headers: { Host: "rebind.attacker.test:3456" } }, loopbackEnv);
      expect(await auto.json()).toEqual({ ok: false });
      const api = await app.request("/api/sessions", { headers: { Host: "rebind.attacker.test:3456" } }, loopbackEnv);
      expect(api.status).toBe(401);
    } finally {
      (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(true);
    }
  });

  it("auth middleware: proxied loopback without token -> 401, clean loopback -> passes", async () => {
    const { verifyToken } = await import("./auth-manager.js");
    // No valid token anywhere: only the localhost bypass could let it through.
    (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(false);
    try {
      const proxied = await app.request("/api/sessions", { headers: { "X-Forwarded-For": "203.0.113.7" } }, loopbackEnv);
      expect(proxied.status).toBe(401);
      // The new session data routes must also require auth through a proxy.
      for (const [route, method] of [["explorer?op=file&path=README.md", "GET"], ["ide", "POST"]]) {
        const response = await app.request("/api/sessions/s1/" + route, {
          method, headers: { "X-Forwarded-For": "203.0.113.7", "Content-Type": "application/json" },
        }, loopbackEnv);
        expect(response.status).toBe(401);
      }
      const tailscale = await app.request("/api/sessions", { headers: { "Tailscale-User-Login": "x@example.com" } }, loopbackEnv);
      expect(tailscale.status).toBe(401);
      const forwarded = await app.request("/api/sessions", { headers: { Forwarded: "for=203.0.113.7" } }, loopbackEnv);
      expect(forwarded.status).toBe(401);
      // Local automation (curl localhost:3456/api/... from the box) keeps working.
      const direct = await app.request("/api/sessions", {}, loopbackEnv);
      expect(direct.status).toBe(200);
    } finally {
      (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(true);
    }
  });
});

describe("POST /api/auth/verify", () => {
  it("returns ok:true for valid token", async () => {
    // verifyToken is mocked to return true, so any token should succeed
    const res = await app.request("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "test-token-for-routes" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  it("returns 401 for invalid token", async () => {
    // Temporarily override verifyToken to reject
    const { verifyToken } = await import("./auth-manager.js");
    (verifyToken as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);

    const res = await app.request("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "wrong" }),
    });
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error).toContain("Invalid token");
  });

  // Council F10: the auth cookie must NOT carry Secure over plain http, or the
  // browser drops it and LAN/localhost auth silently breaks.
  it("omits Secure on the auth cookie over plain http", async () => {
    const res = await app.request("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "test-token-for-routes" }),
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("companion_auth=");
    expect(setCookie.toLowerCase()).not.toContain("secure");
  });

  // Council F10: behind an HTTPS-terminating proxy the cookie MUST be Secure.
  it("marks the auth cookie Secure when x-forwarded-proto is https", async () => {
    const res = await app.request("/api/auth/verify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ token: "test-token-for-routes" }),
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie.toLowerCase()).toContain("secure");
  });
});

// ---------------------------------------------------------------------------
// Container status / images endpoints
// ---------------------------------------------------------------------------

describe("GET /api/containers/status", () => {
  it("returns docker availability and version", async () => {
    // containerManager is already imported and its methods can be spied on
    const checkSpy = vi.spyOn(containerManager, "checkDocker").mockReturnValue(true);
    const versionSpy = vi.spyOn(containerManager, "getDockerVersion").mockReturnValue("24.0.7");

    const res = await app.request("/api/containers/status");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.available).toBe(true);
    expect(data.version).toBe("24.0.7");

    checkSpy.mockRestore();
    versionSpy.mockRestore();
  });

  it("returns null version when docker is unavailable", async () => {
    const checkSpy = vi.spyOn(containerManager, "checkDocker").mockReturnValue(false);

    const res = await app.request("/api/containers/status");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.available).toBe(false);
    expect(data.version).toBeNull();

    checkSpy.mockRestore();
  });
});

describe("GET /api/containers/images", () => {
  it("returns list of available images", async () => {
    const spy = vi.spyOn(containerManager, "listImages").mockReturnValue(["node:22", "ubuntu:latest"]);

    const res = await app.request("/api/containers/images");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toEqual(["node:22", "ubuntu:latest"]);

    spy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// Recording management endpoints (recorder=undefined by default)
// ---------------------------------------------------------------------------

describe("Recording endpoints (no recorder)", () => {
  it("POST /api/sessions/:id/recording/start returns 501 when recorder is not available", async () => {
    // Default test setup doesn't pass a recorder to createRoutes
    const res = await app.request("/api/sessions/sess-1/recording/start", { method: "POST" });
    expect(res.status).toBe(501);
    const data = await res.json();
    expect(data.error).toContain("Recording not available");
  });

  it("POST /api/sessions/:id/recording/stop returns 501 when recorder is not available", async () => {
    const res = await app.request("/api/sessions/sess-1/recording/stop", { method: "POST" });
    expect(res.status).toBe(501);
    const data = await res.json();
    expect(data.error).toContain("Recording not available");
  });

  it("GET /api/sessions/:id/recording/status returns unavailable when no recorder", async () => {
    const res = await app.request("/api/sessions/sess-1/recording/status");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.recording).toBe(false);
    expect(data.available).toBe(false);
  });

  it("GET /api/recordings returns empty list when no recorder", async () => {
    const res = await app.request("/api/recordings");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.recordings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Process kill endpoints
// ---------------------------------------------------------------------------

describe("POST /api/sessions/:id/processes/:taskId/kill", () => {
  it("returns 400 for invalid task ID format", async () => {
    // Task IDs must be hex strings
    launcher.getSession.mockReturnValue({ pid: 1234 });
    const res = await app.request("/api/sessions/sess-1/processes/not-hex!/kill", {
      method: "POST",
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("Invalid task ID");
  });

  it("returns 404 when session does not exist", async () => {
    launcher.getSession.mockReturnValue(undefined);
    const res = await app.request("/api/sessions/nonexistent/processes/abcdef/kill", {
      method: "POST",
    });
    expect(res.status).toBe(404);
  });

  it("returns 503 when session PID is unknown", async () => {
    launcher.getSession.mockReturnValue({ pid: null });
    const res = await app.request("/api/sessions/sess-1/processes/abcdef/kill", {
      method: "POST",
    });
    expect(res.status).toBe(503);
  });

  it("kills process in container when session has containerId", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234, containerId: "cid123" });
    const execSpy = vi.spyOn(containerManager, "execInContainer").mockReturnValue("");

    const res = await app.request("/api/sessions/sess-1/processes/abcdef/kill", {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(execSpy).toHaveBeenCalled();

    execSpy.mockRestore();
  });

  it("kills process on host when session has no container", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234 });
    // execFileSync is mocked at module level — the endpoint uses dynamic import
    const res = await app.request("/api/sessions/sess-1/processes/abcdef/kill", {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });
});

describe("POST /api/sessions/:id/processes/kill-all", () => {
  it("returns 404 when session does not exist", async () => {
    launcher.getSession.mockReturnValue(undefined);
    const res = await app.request("/api/sessions/nonexistent/processes/kill-all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskIds: ["abc123"] }),
    });
    expect(res.status).toBe(404);
  });

  it("rejects invalid task IDs and processes valid ones", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234 });
    const res = await app.request("/api/sessions/sess-1/processes/kill-all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskIds: ["abc123", "not-valid!"] }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.results).toHaveLength(2);
    // First one should succeed, second should fail validation
    expect(data.results[0].ok).toBe(true);
    expect(data.results[1].ok).toBe(false);
    expect(data.results[1].error).toContain("Invalid task ID");
  });

  it("kills processes in container when session has containerId", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234, containerId: "cid123" });
    const execSpy = vi.spyOn(containerManager, "execInContainer").mockReturnValue("");

    const res = await app.request("/api/sessions/sess-1/processes/kill-all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskIds: ["abc123"] }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results[0].ok).toBe(true);
    expect(execSpy).toHaveBeenCalled();

    execSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// System process kill endpoint
// ---------------------------------------------------------------------------

describe("POST /api/sessions/:id/processes/system/:pid/kill", () => {
  it("returns 400 for invalid PID", async () => {
    const res = await app.request("/api/sessions/sess-1/processes/system/notanumber/kill", {
      method: "POST",
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("Invalid PID");
  });

  it("returns 404 when session does not exist", async () => {
    launcher.getSession.mockReturnValue(undefined);
    const res = await app.request("/api/sessions/sess-1/processes/system/9999/kill", {
      method: "POST",
    });
    expect(res.status).toBe(404);
  });

  it("refuses to kill the companion server process", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234 });
    const res = await app.request(`/api/sessions/sess-1/processes/system/${process.pid}/kill`, {
      method: "POST",
    });
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("Cannot kill the Companion server");
  });

  it("refuses to kill the session's own CLI process", async () => {
    launcher.getSession.mockReturnValue({ pid: 5678 });
    const res = await app.request("/api/sessions/sess-1/processes/system/5678/kill", {
      method: "POST",
    });
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("Use the session kill endpoint");
  });

  it("kills process in container when session has containerId", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234, containerId: "cid123" });
    // P3-5/P3-7: the kill now first re-enumerates the session's dev processes
    // (ownership scan). First execInContainer call = the lsof scan (must
    // surface pid 9999); subsequent call = the kill itself.
    const execSpy = vi.spyOn(containerManager, "execInContainer")
      .mockReturnValueOnce(
        [
          "COMMAND   PID USER   FD   TYPE   DEVICE SIZE/OFF NODE NAME",
          "node     9999 test   20u  IPv6 0x1      0t0  TCP *:3000 (LISTEN)",
        ].join("\n"),
      )
      .mockReturnValue("");

    const res = await app.request("/api/sessions/sess-1/processes/system/9999/kill", {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledWith(
      "cid123",
      ["kill", "-TERM", "9999"],
      5_000,
    );

    execSpy.mockRestore();
  });

  it("kills process on host when session has no container", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234 });
    // P3-5/P3-7: ownership scan must surface pid 9999 as a dev process.
    vi.mocked(execSync).mockReturnValueOnce(
      [
        "COMMAND   PID USER   FD   TYPE   DEVICE SIZE/OFF NODE NAME",
        "node     9999 test   20u  IPv6 0x1      0t0  TCP *:3000 (LISTEN)",
      ].join("\n"),
    );
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

    const res = await app.request("/api/sessions/sess-1/processes/system/9999/kill", {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(killSpy).toHaveBeenCalledWith(9999, "SIGTERM");

    killSpy.mockRestore();
  });

  // ── P3-5 / P3-7: arbitrary-process-kill hardening ───────────────────────
  it("refuses (403) to kill a pid that is not one of the session's dev processes", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234 });
    // Scan surfaces a DIFFERENT dev pid (4321), not the requested 9999.
    vi.mocked(execSync).mockReturnValueOnce(
      [
        "COMMAND   PID USER   FD   TYPE   DEVICE SIZE/OFF NODE NAME",
        "node     4321 test   20u  IPv6 0x1      0t0  TCP *:3000 (LISTEN)",
      ].join("\n"),
    );
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

    const res = await app.request("/api/sessions/sess-1/processes/system/9999/kill", {
      method: "POST",
    });
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("not one of this session's dev processes");
    expect(killSpy).not.toHaveBeenCalled();

    killSpy.mockRestore();
  });

  it("fails closed (500) and does not kill when the ownership scan throws", async () => {
    launcher.getSession.mockReturnValue({ pid: 1234 });
    vi.mocked(execSync).mockImplementationOnce(() => {
      throw new Error("lsof unavailable");
    });
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

    const res = await app.request("/api/sessions/sess-1/processes/system/9999/kill", {
      method: "POST",
    });
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.error).toContain("Could not verify process ownership");
    expect(killSpy).not.toHaveBeenCalled();

    killSpy.mockRestore();
  });
});

// ── Browser preview endpoints ─────────────────────────────────────────────────

describe("POST /api/sessions/:id/browser/start", () => {
  it("returns host mode for non-container sessions", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    const res = await app.request("/api/sessions/s1/browser/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: true,
      mode: "host",
    });
  });

  it("returns unavailable when container is missing", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue(undefined);

    const res = await app.request("/api/sessions/s1/browser/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: false,
      mode: "container",
    });
    expect(json.message).toContain("Container not found");
  });

  it("returns unavailable when Xvfb binary is missing", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "cid-1",
      name: "companion-s1",
      image: "aura-companion-sandbox:latest",
      portMappings: [{ containerPort: 6080, hostPort: 49200 }],
      hostCwd: "/repo",
      containerCwd: "/workspace",
      state: "running",
    });
    vi.spyOn(containerManager, "isContainerAlive").mockReturnValue("running");
    // Xvfb not found, websockify found
    vi.spyOn(containerManager, "hasBinaryInContainer").mockImplementation(
      (_cid: string, bin: string) => bin !== "Xvfb",
    );

    const res = await app.request("/api/sessions/s1/browser/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: false,
      mode: "container",
    });
    expect(json.message).toContain("Xvfb and noVNC");
  });

  it("starts display stack and returns proxied URL for container session", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "cid-1",
      name: "companion-s1",
      image: "aura-companion-sandbox:latest",
      portMappings: [{ containerPort: 6080, hostPort: 49200 }],
      hostCwd: "/repo",
      containerCwd: "/workspace",
      state: "running",
    });
    vi.spyOn(containerManager, "hasBinaryInContainer").mockReturnValue(true);
    vi.spyOn(containerManager, "isContainerAlive").mockReturnValue("running");
    const execSpy = vi.spyOn(containerManager, "execInContainerAsync").mockResolvedValue({ exitCode: 0, output: "" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));

    const res = await app.request("/api/sessions/s1/browser/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: true,
      mode: "container",
    });
    // URL should be a proxied path through the companion server
    expect(json.url).toContain("/api/sessions/s1/browser/proxy/vnc.html");
    expect(json.url).toContain("autoconnect=true");
    expect(json.url).toContain("path=ws/novnc/s1");
    // Should have called execInContainerAsync for the display stack and Chrome
    expect(execSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mockRestore();
  });

  it("returns unavailable when noVNC polling times out", { timeout: 25_000 }, async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "cid-1",
      name: "companion-s1",
      image: "aura-companion-sandbox:latest",
      portMappings: [{ containerPort: 6080, hostPort: 49200 }],
      hostCwd: "/repo",
      containerCwd: "/workspace",
      state: "running",
    });
    vi.spyOn(containerManager, "hasBinaryInContainer").mockReturnValue(true);
    vi.spyOn(containerManager, "isContainerAlive").mockReturnValue("running");
    vi.spyOn(containerManager, "execInContainerAsync").mockResolvedValue({ exitCode: 0, output: "" });
    // Simulate noVNC never becoming ready — all fetches throw
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connection refused"));

    const res = await app.request("/api/sessions/s1/browser/start", { method: "POST" });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      available: false,
      mode: "container",
    });
    expect(json.message).toContain("timed out");
    fetchSpy.mockRestore();
  });

  it("rejects file:// URL scheme in browser/start", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "cid-1",
      name: "companion-s1",
      image: "aura-companion-sandbox:latest",
      portMappings: [{ containerPort: 6080, hostPort: 49200 }],
      hostCwd: "/repo",
      containerCwd: "/workspace",
      state: "running",
    });
    vi.spyOn(containerManager, "hasBinaryInContainer").mockReturnValue(true);
    vi.spyOn(containerManager, "isContainerAlive").mockReturnValue("running");
    vi.spyOn(containerManager, "execInContainerAsync").mockResolvedValue({ exitCode: 0, output: "" });

    const res = await app.request("/api/sessions/s1/browser/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "file:///etc/passwd" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ available: false });
    expect(json.message).toContain("http://");
  });
});

describe("POST /api/sessions/:id/browser/navigate", () => {
  it("returns 404 when session not found", async () => {
    launcher.getSession.mockReturnValue(undefined);

    const res = await app.request("/api/sessions/s1/browser/navigate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://localhost:3000" }),
    });

    expect(res.status).toBe(404);
  });

  it("returns 400 for non-container session", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    const res = await app.request("/api/sessions/s1/browser/navigate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://localhost:3000" }),
    });

    expect(res.status).toBe(400);
  });

  it("rejects file:// URL scheme", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });

    const res = await app.request("/api/sessions/s1/browser/navigate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "file:///etc/passwd" }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("http://");
  });

  it("navigates Chrome to the given URL", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "cid-1",
      name: "companion-s1",
      image: "aura-companion-sandbox:latest",
      portMappings: [],
      hostCwd: "/repo",
      containerCwd: "/workspace",
      state: "running",
    });
    const execSpy = vi.spyOn(containerManager, "execInContainerAsync").mockResolvedValue({ exitCode: 0, output: "" });

    const res = await app.request("/api/sessions/s1/browser/navigate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://localhost:3000" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, url: "http://localhost:3000" });
    expect(execSpy).toHaveBeenCalledWith(
      "cid-1",
      expect.arrayContaining(["sh", "-c"]),
      { timeout: 10_000 },
    );
  });
});

describe("GET /api/sessions/:id/browser/proxy/*", () => {
  it("returns 404 when session not found", async () => {
    launcher.getSession.mockReturnValue(undefined);

    const res = await app.request("/api/sessions/s1/browser/proxy/vnc.html");

    expect(res.status).toBe(404);
  });

  it("returns 400 for non-container session", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    const res = await app.request("/api/sessions/s1/browser/proxy/vnc.html");

    expect(res.status).toBe(400);
  });

  it("proxies request to container noVNC server", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
      containerId: "cid-1",
    });
    vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "cid-1",
      name: "companion-s1",
      image: "aura-companion-sandbox:latest",
      portMappings: [{ containerPort: 6080, hostPort: 49200 }],
      hostCwd: "/repo",
      containerCwd: "/workspace",
      state: "running",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>noVNC</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const res = await app.request("/api/sessions/s1/browser/proxy/vnc.html?autoconnect=true");

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toBe("<html>noVNC</html>");
    // fetch should have been called with the container's mapped port
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("http://127.0.0.1:49200/vnc.html"),
    );
    fetchSpy.mockRestore();
  });
});

describe("GET /api/sessions/:id/browser/host-proxy/:port/*", () => {
  it("returns 404 when session not found", async () => {
    launcher.getSession.mockReturnValue(undefined);

    const res = await app.request("/api/sessions/s1/browser/host-proxy/3000/index.html");

    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid port", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    const res = await app.request("/api/sessions/s1/browser/host-proxy/99999/index.html");

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("Invalid port");
  });

  it("returns 400 for non-numeric port", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    const res = await app.request("/api/sessions/s1/browser/host-proxy/abc/index.html");

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("Invalid port");
  });

  // Security: Hono's router resolves literal ".." and "%2e%2e" before matching,
  // returning 404 automatically. Our handler adds a defense-in-depth check for
  // real HTTP servers where encoded traversal may bypass router normalization.
  it("Hono blocks path traversal at router level (returns 404 not route match)", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    // Both literal and encoded ".." are resolved by Hono's router before matching
    const res = await app.request("/api/sessions/s1/browser/host-proxy/3000/%2e%2e/%2e%2e/etc/passwd");
    expect(res.status).toBe(404);
  });

  // Security: block proxying to the companion server itself (would bypass remote auth)
  it("rejects proxying to the companion server port", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    // Default dev port is 3457
    const res = await app.request("/api/sessions/s1/browser/host-proxy/3457/api/sessions");

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("Port not allowed");
  });

  it("blocks well-known sensitive service ports", async () => {
    // Sensitive ports (databases, caches, mail) should be blocked to limit SSRF
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });

    for (const blockedPort of [5432, 3306, 6379, 27017]) {
      const res = await app.request(`/api/sessions/s1/browser/host-proxy/${blockedPort}/`);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("Port not allowed");
    }
  });

  it("proxies request to localhost on the given port", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>App</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const res = await app.request("/api/sessions/s1/browser/host-proxy/3000/index.html");

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toBe("<html>App</html>");
    // fetch should target 127.0.0.1 with the specified port and sub-path
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:3000/index.html",
      expect.objectContaining({ redirect: "follow" }),
    );
    fetchSpy.mockRestore();
  });

  it("forwards query string to upstream", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("ok", { status: 200 }),
    );

    const res = await app.request("/api/sessions/s1/browser/host-proxy/5173/assets/main.js?v=123");

    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://127.0.0.1:5173/assets/main.js?v=123",
      expect.objectContaining({ redirect: "follow" }),
    );
    fetchSpy.mockRestore();
  });

  // Error message should be generic to avoid leaking internal network info
  it("returns generic 502 when upstream is unreachable", async () => {
    launcher.getSession.mockReturnValue({
      sessionId: "s1",
      state: "running",
      cwd: "/repo",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("Connection refused"),
    );

    const res = await app.request("/api/sessions/s1/browser/host-proxy/9999/");

    expect(res.status).toBe(502);
    const json = await res.json();
    // Should NOT leak the raw error message (e.g. "Connection refused 127.0.0.1:9999")
    expect(json.error).toBe("Proxy failed: upstream unreachable");
    fetchSpy.mockRestore();
  });
});

// ─── POST /api/sessions/:id/council/checkpoint ─────────────────────────────
//
// The producer side of the Council Mode pipeline. Orchestrator-half Claude
// sessions call this to publish a CheckpointPayload to their workspace's
// `.council/checkpoints/<phase>.json`, which the filesystem watcher then
// converts into an observer wake. Without this endpoint the pipeline is
// half-built — every other piece (watcher, dispatch, wake-frame send,
// review handling) exists but has no producer.
describe("POST /api/sessions/:id/council/checkpoint", () => {
  // Use a per-suite tmpdir so the success-path test can write a real file
  // without colliding with other tests or polluting the repo. Each test
  // re-mocks `launcher.getSession` with the tmpdir as `cwd`.
  let tmpCwd: string;

  beforeEach(async () => {
    const os = await import("node:os");
    const fs = await import("node:fs");
    const path = await import("node:path");
    tmpCwd = path.join(os.tmpdir(), `aura-checkpoint-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    fs.mkdirSync(tmpCwd, { recursive: true });
    // The route now requires every artifact to exist in the pair's workspace.
    fs.mkdirSync(path.join(tmpCwd, "docs"), { recursive: true });
    fs.writeFileSync(path.join(tmpCwd, "docs", "plan.md"), "# plan\n");
  });

  // 2026-10-19: an orchestrator working in a /tmp worktree emitted paths that
  // existed only there; the observer woke, could not read them and filed an
  // OBSERVER-BLOCKED INFO. The route must reject such a checkpoint up front,
  // name the missing paths, and write nothing.
  it("returns 400 naming the artifact paths that do not exist in the pair's workspace, and writes nothing", async () => {
    const fsp = await import("node:fs/promises");
    const path = await import("node:path");
    launcher.getSession.mockReturnValue({ sessionId: "s_orch", state: "running", cwd: tmpCwd });
    orchestrator.getCouncilGroupBySessionId.mockReturnValue({ sessionGroupId: "grp_test", role: "orchestrator" });
    const res = await app.request("/api/sessions/s_orch/council/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload({ artifact_paths: ["docs/plan.md", "web/server/only-in-worktree.ts"] })),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("validation_failed");
    expect(json.missingPaths).toEqual(["web/server/only-in-worktree.ts"]);
    await expect(fsp.access(path.join(tmpCwd, ".council", "checkpoints", "council-plan.grp_test.json"))).rejects.toThrow();
  });

  // Schema-valid payload. Tests mutate copies of this base to exercise
  // individual validation branches; using a single literal everywhere
  // would make the "what part of the payload is wrong" question vague.
  function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      schema_version: 1,
      checkpoint_id: "ckpt_001",
      phase: "council-plan",
      sequence: 0,
      session_group_id: "grp_test",
      emitted_at: "2026-05-13T04:00:00Z",
      artifact_paths: ["docs/plan.md"],
      ...overrides,
    };
  }

  it("returns 404 when the session does not exist", async () => {
    launcher.getSession.mockReturnValue(undefined);
    const res = await app.request("/api/sessions/missing/council/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload()),
    });
    expect(res.status).toBe(404);
    // Task 15a (Hunt P9): response body is now a stable error code, not a
    // human-readable string. Status code remains the primary discriminator;
    // body code is the secondary signal for client branching.
    expect((await res.json()).error).toBe("not_found");
  });

  it("returns 409 when the session exists but is not part of a council group", async () => {
    launcher.getSession.mockReturnValue({ sessionId: "s1", state: "running", cwd: tmpCwd });
    orchestrator.getCouncilGroupBySessionId.mockReturnValue(null);
    const res = await app.request("/api/sessions/s1/council/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload()),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("conflict");
  });

  it("returns 403 when the caller is the observer half (only the orchestrator may emit)", async () => {
    launcher.getSession.mockReturnValue({ sessionId: "s_obs", state: "running", cwd: tmpCwd });
    orchestrator.getCouncilGroupBySessionId.mockReturnValue({
      sessionGroupId: "grp_test",
      role: "observer",
    });
    const res = await app.request("/api/sessions/s_obs/council/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload()),
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("forbidden");
  });

  it("returns 400 when the body fails CheckpointPayload schema validation", async () => {
    launcher.getSession.mockReturnValue({ sessionId: "s_orch", state: "running", cwd: tmpCwd });
    orchestrator.getCouncilGroupBySessionId.mockReturnValue({
      sessionGroupId: "grp_test",
      role: "orchestrator",
    });
    // schema_version=99 — parser rejects.
    const res = await app.request("/api/sessions/s_orch/council/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload({ schema_version: 99 })),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("validation_failed");
  });

  it("returns 400 when payload.session_group_id does not match the caller's actual group", async () => {
    launcher.getSession.mockReturnValue({ sessionId: "s_orch", state: "running", cwd: tmpCwd });
    orchestrator.getCouncilGroupBySessionId.mockReturnValue({
      sessionGroupId: "grp_real",
      role: "orchestrator",
    });
    // Schema-valid but session_group_id mismatches caller's group.
    const res = await app.request("/api/sessions/s_orch/council/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload({ session_group_id: "grp_someone_else" })),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("validation_failed");
  });

  it("writes the checkpoint and returns 200 on the happy path", async () => {
    const path = await import("node:path");
    launcher.getSession.mockReturnValue({ sessionId: "s_orch", state: "running", cwd: tmpCwd });
    orchestrator.getCouncilGroupBySessionId.mockReturnValue({
      sessionGroupId: "grp_test",
      role: "orchestrator",
    });
    const payload = validPayload();
    const res = await app.request("/api/sessions/s_orch/council/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.sessionGroupId).toBe("grp_test");
    expect(json.checkpointId).toBe("ckpt_001");
    expect(json.phase).toBe("council-plan");
    expect(json.sequence).toBe(0);

    // The file actually lands on disk at the documented path. Round-trip
    // through `node:fs/promises` (a different module spec than the
    // suite-wide `vi.mock("node:fs")`) — `readFileSync` on the mocked
    // module is polluted with stale stub returns from neighbouring suites
    // and `vi.clearAllMocks` does not reset mock-return-values, only call
    // history. Reading through promises sidesteps the mock and catches
    // silent JSON re-serialisation drift between writeAtomicJson and
    // parseCheckpointPayload.
    // Council review 2026-09-08 #1: checkpoint filename is group-scoped
    // (`<phase>.<groupId>.json`) so pairs sharing a workspace don't collide.
    const expectedPath = path.join(tmpCwd, ".council", "checkpoints", "council-plan.grp_test.json");
    expect(json.written).toBe(expectedPath);
    const fsp = await import("node:fs/promises");
    const writtenRaw = await fsp.readFile(expectedPath, "utf8");
    expect(JSON.parse(writtenRaw)).toEqual(payload);
  });
});

// ─── Pairing capability cache (getCachedPairingCapability) ───────────────────
//
// These tests exercise the caching and in-flight coalescing added in Part B of
// the /backends fix. They use getCachedPairingCapability's dependency-injection
// seam (probeFn + now) so no real subprocesses are spawned, and a fake
// monotonic clock controls TTL expiry without any real timers or sleeps.

describe("getCachedPairingCapability cache behaviour", () => {
  // Minimal PairingCapability fixture used across all cases.
  const supported: import("./preflight-probe.js").PairingCapability = {
    primary: { binary: "claude", available: true, version: "1.0.0" },
    observer: { binary: "codex", available: true, version: "1.0.0" },
    supported: true,
  };
  const unsupported: import("./preflight-probe.js").PairingCapability = {
    primary: { binary: "claude", available: false, reason: "not installed" },
    observer: { binary: "codex", available: false, reason: "not installed" },
    supported: false,
  };

  beforeEach(() => {
    // Wipe both the cache Map and the in-flight Map before every test so tests
    // are fully isolated from each other regardless of suite ordering.
    __resetPairingCacheForTests();
  });

  it("calls the probe exactly once for two calls within the TTL window", async () => {
    // Prove that the second call within the TTL window hits the in-memory cache
    // and does NOT invoke the probe function a second time.
    let callCount = 0;
    const probe = vi.fn(async () => { callCount++; return supported; });
    let fakeNow = 1_000;
    const now = () => fakeNow;

    const first = await getCachedPairingCapability({ probeFn: probe, now });
    expect(callCount).toBe(1);

    // Advance clock by 30 s — well within the 60 s TTL.
    fakeNow += 30_000;
    const second = await getCachedPairingCapability({ probeFn: probe, now });
    expect(callCount).toBe(1); // <-- probe was NOT called again
    expect(first).toEqual(second);
  });

  it("re-probes after the TTL expires", async () => {
    // After the 60 s TTL window the cache is stale and a fresh probe must run.
    let callCount = 0;
    const probe = vi.fn(async () => { callCount++; return supported; });
    let fakeNow = 1_000;
    const now = () => fakeNow;

    await getCachedPairingCapability({ probeFn: probe, now });
    expect(callCount).toBe(1);

    // Jump past the TTL boundary (60 001 ms).
    fakeNow += 60_001;
    await getCachedPairingCapability({ probeFn: probe, now });
    expect(callCount).toBe(2); // <-- probe was called again after TTL
  });

  it("coalesces concurrent calls to a single in-flight probe", async () => {
    // If multiple callers arrive simultaneously (cache cold, no in-flight yet)
    // only ONE underlying probe should be dispatched and both callers should
    // receive the same result — the core in-flight dedup guarantee.
    let resolveProbe!: (v: import("./preflight-probe.js").PairingCapability) => void;
    let callCount = 0;
    const probe = vi.fn(() => {
      callCount++;
      // Return a promise that we control so we can verify coalescing before it
      // settles — both concurrent callers must be waiting on the same promise.
      return new Promise<import("./preflight-probe.js").PairingCapability>((res) => {
        resolveProbe = res;
      });
    });
    const now = () => 0;

    // Fire two concurrent calls BEFORE resolving the probe.
    const p1 = getCachedPairingCapability({ probeFn: probe, now });
    const p2 = getCachedPairingCapability({ probeFn: probe, now });

    // Probe must have been called only once — p2 is piggybacking on p1's promise.
    expect(callCount).toBe(1);

    // Settle the in-flight probe and await both callers.
    resolveProbe(supported);
    const [r1, r2] = await Promise.all([p1, p2]);

    // Both callers received the same result, still only one probe invocation.
    expect(callCount).toBe(1);
    expect(r1).toEqual(supported);
    expect(r2).toEqual(supported);
  });

  it("caches a failure result within the TTL (avoids hammering a broken box)", async () => {
    // Even when the probe returns an `unsupported` result (e.g. codex not
    // installed), that result should be cached so the UI doesn't fork fresh
    // subprocesses on every poll during an error state.
    let callCount = 0;
    const probe = vi.fn(async () => { callCount++; return unsupported; });
    let fakeNow = 1_000;
    const now = () => fakeNow;

    const first = await getCachedPairingCapability({ probeFn: probe, now });
    expect(callCount).toBe(1);
    expect(first.supported).toBe(false);

    // Second call within TTL — must return cached failure, not re-probe.
    fakeNow += 10_000;
    const second = await getCachedPairingCapability({ probeFn: probe, now });
    expect(callCount).toBe(1); // <-- still only one probe call
    expect(second.supported).toBe(false);
  });
});

// ─── Sweep orphans endpoints (Tasks 6/7) ──────────────────────────────────────
//
// The engine's classification/kill safety is covered hermetically in
// sweep-orphans.test.ts. These tests cover the HTTP contract: the preview
// shape + token, the confirm-token gate on execute (absent/stale → reject),
// the structural AC3 guarantee (a live or caller session is NEVER a candidate
// and NEVER killed), and the AC6 empty-set no-op. Candidates are driven purely
// through `listSessions()` — the `/proc` orphan scan reads through the mocked
// `readFileSync` (returns "") so it contributes nothing, keeping every case
// deterministic without touching the real process table.
describe("GET /api/sweep/preview + POST /api/sweep/execute", () => {
  const JSON_HEADERS = { "content-type": "application/json" };
  let storeDir: string;

  beforeEach(async () => {
    const os = await import("node:os");
    const fs = await import("node:fs");
    storeDir = `${os.tmpdir()}/aura-sweep-routes-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fs.mkdirSync(storeDir, { recursive: true });
    launcher.getStoreDirectory.mockReturnValue(storeDir);
  });

  it("preview returns decision-justifying candidate fields + a binding token (no argvSha256 on the wire)", async () => {
    launcher.listSessions.mockReturnValue([
      { sessionId: "sess_stale", state: "exited", createdAt: 0 } as any,
    ]);
    const res = await app.request("/api/sweep/preview");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(typeof body.token).toBe("string");
    expect(body.token.length).toBeGreaterThan(0);
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]).toMatchObject({
      id: "stale-session:sess_stale",
      reason: "stale-session",
      sessionId: "sess_stale",
    });
    // Minimal-disclosure: the internal TOCTOU anchor never crosses the wire.
    expect(body.candidates[0]).not.toHaveProperty("argvSha256");
  });

  it("execute refuses a bare confirm with no preview token (400)", async () => {
    const res = await app.request("/api/sweep/execute", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ confirm: true }),
    });
    expect(res.status).toBe(400);
    expect(orchestrator.killSession).not.toHaveBeenCalled();
  });

  it("execute rejects a stale/forged token that does not match the recomputed set (409)", async () => {
    launcher.listSessions.mockReturnValue([
      { sessionId: "sess_stale", state: "exited", createdAt: 0 } as any,
    ]);
    const res = await app.request("/api/sweep/execute", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ token: "deadbeefdeadbeef" }),
    });
    expect(res.status).toBe(409);
    expect(orchestrator.killSession).not.toHaveBeenCalled();
  });

  it("execute never kills a live (connected) session — only the stale candidate (AC3)", async () => {
    launcher.listSessions.mockReturnValue([
      { sessionId: "sess_stale", state: "exited", createdAt: 0 } as any,
      { sessionId: "sess_live", state: "connected", createdAt: 0 } as any,
    ]);
    const pv = await (await app.request("/api/sweep/preview")).json();
    // The live session is excluded from the previewed set up front.
    expect(pv.candidates.map((x: { sessionId: string }) => x.sessionId)).toEqual(["sess_stale"]);
    const res = await app.request("/api/sweep/execute", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ token: pv.token }),
    });
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result.swept).toBe(1);
    expect(orchestrator.killSession).toHaveBeenCalledWith("sess_stale");
    expect(orchestrator.killSession).not.toHaveBeenCalledWith("sess_live");
    // Task 7: the swept session is force-flushed to a terminal record.
    expect(launcher.markSweptTerminal).toHaveBeenCalledWith("sess_stale");
  });

  it("excludes the caller's own session even when it is otherwise stale (AC3)", async () => {
    launcher.listSessions.mockReturnValue([
      { sessionId: "sess_caller", state: "exited", createdAt: 0 } as any,
    ]);
    const res = await app.request("/api/sweep/preview", {
      headers: { "x-companion-caller-session": "sess_caller" },
    });
    const body = await res.json();
    expect(body.candidates).toHaveLength(0);
  });

  // Partial selection (PR #188 review item #13): the Sweep page lets the
  // operator untick candidates. `ids` must NARROW the token-validated set —
  // only the named candidates are reaped, the rest are left untouched.
  it("execute with ids reaps only the selected subset of the previewed set", async () => {
    launcher.listSessions.mockReturnValue([
      { sessionId: "sess_a", state: "exited", createdAt: 0 } as any,
      { sessionId: "sess_b", state: "exited", createdAt: 0 } as any,
    ]);
    const pv = await (await app.request("/api/sweep/preview")).json();
    expect(pv.candidates).toHaveLength(2);
    const res = await app.request("/api/sweep/execute", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ token: pv.token, ids: ["stale-session:sess_a"] }),
    });
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result).toMatchObject({ requested: 1, swept: 1 });
    expect(orchestrator.killSession).toHaveBeenCalledWith("sess_a");
    expect(orchestrator.killSession).not.toHaveBeenCalledWith("sess_b");
  });

  // `ids` can never widen the sweep: an id outside the recomputed set (e.g. a
  // forged candidate for some other session) rejects the whole request.
  it("execute rejects ids that are not in the previewed set (400, nothing killed)", async () => {
    launcher.listSessions.mockReturnValue([
      { sessionId: "sess_a", state: "exited", createdAt: 0 } as any,
    ]);
    const pv = await (await app.request("/api/sweep/preview")).json();
    const res = await app.request("/api/sweep/execute", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ token: pv.token, ids: ["stale-session:sess_a", "stale-session:sess_other"] }),
    });
    expect(res.status).toBe(400);
    expect(orchestrator.killSession).not.toHaveBeenCalled();
  });

  it("execute rejects an empty or malformed ids list (400)", async () => {
    for (const ids of [[], "stale-session:sess_a", [42]]) {
      const res = await app.request("/api/sweep/execute", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ token: "whatever", ids }),
      });
      expect(res.status).toBe(400);
    }
    expect(orchestrator.killSession).not.toHaveBeenCalled();
  });

  it("empty preview → execute is a safe no-op (AC6)", async () => {
    launcher.listSessions.mockReturnValue([]);
    const pv = await (await app.request("/api/sweep/preview")).json();
    expect(pv.candidates).toHaveLength(0);
    const res = await app.request("/api/sweep/execute", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ token: pv.token }),
    });
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result).toMatchObject({ requested: 0, swept: 0, skipped: 0 });
    expect(orchestrator.killSession).not.toHaveBeenCalled();
  });
});

// aura-meta-diet P4/C3 — layer flags at the create-session boundary. The
// route must (a) forward resolved per-session flags to the orchestrator,
// (b) refuse a Council Mode pair when the observer layer is off (409, never
// a silent solo downgrade), (c) strip autoProceedOnIdle when auto-proceed is
// off, and (d) honour the COMPANION_LAYER_* server default.
describe("POST /api/sessions/create — layer flags (P4/C3)", () => {
  const ALL_ON = { knowledge: true, observer: true, council: true, autoProceed: true, uiux: true };
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    _resetServerLayerFlagsForTest();
    orchestrator.createSession.mockResolvedValue({
      ok: true,
      session: { sessionId: "s1", state: "starting", cwd: "/test", createdAt: 0 },
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    _resetServerLayerFlagsForTest();
  });

  it("forwards resolved per-session flags to the orchestrator", async () => {
    const res = await post("/api/sessions/create", { cwd: "/test", layers: { knowledge: "off" } });
    expect(res.status).toBe(200);
    expect(orchestrator.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ layers: { ...ALL_ON, knowledge: false } }),
    );
  });

  it("unknown flag value falls back to the default, warns, and does not fail the request", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post("/api/sessions/create", { cwd: "/test", layers: { knowledge: "maybe" } });
    expect(res.status).toBe(200);
    // All-default → body forwarded without a layers key (prod parity).
    expect(orchestrator.createSession.mock.calls[0]![0]).not.toHaveProperty("layers");
    expect(warn.mock.calls.flat().join(" ")).toContain("layers.knowledge");
    warn.mockRestore();
  });

  it("observer=off refuses Council Mode with 409 on both create routes", async () => {
    for (const path of ["/api/sessions/create", "/api/sessions/create-stream"]) {
      const res = await post(path, {
        cwd: "/work/repo",
        councilMode: "council",
        councilPairing: "claude+claude",
        layers: { observer: "off" },
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain("Observer layer is disabled");
    }
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
    expect(orchestrator.createSession).not.toHaveBeenCalled();
  });

  it("COMPANION_LAYER_OBSERVER=off (server default) also refuses Council Mode", async () => {
    vi.stubEnv("COMPANION_LAYER_OBSERVER", "off");
    const res = await post("/api/sessions/create", {
      cwd: "/work/repo",
      councilMode: "council",
      councilPairing: "claude+claude",
    });
    expect(res.status).toBe(409);
  });

  it("autoProceed=off strips autoProceedOnIdle before the coordinator sees it", async () => {
    await post("/api/sessions/create", {
      cwd: "/work/repo",
      councilMode: "council",
      councilPairing: "claude+claude",
      autoProceedOnIdle: { idleMs: 60_000, maxIterations: 3 },
      layers: { autoProceed: "off" },
    });
    const base = orchestrator.createCouncilGroup.mock.calls[0]![0]!.base;
    expect(base).not.toHaveProperty("autoProceedOnIdle");
    expect(base.layers).toEqual({ ...ALL_ON, autoProceed: false });
  });

  it("an invalid autoProceedOnIdle is still a 400 even when the layer is off", async () => {
    // Validation order: the boundary parse runs first, so a malformed
    // payload is never masked by the layer strip.
    const res = await post("/api/sessions/create", {
      cwd: "/test",
      autoProceedOnIdle: { idleMs: "soon" },
      layers: { autoProceed: "off" },
    });
    expect(res.status).toBe(400);
  });
});

// ── POST /sessions/:id/continue-in-new — context-overflow handoff ──────────
// The browser's "Continue in a new session" banner (>= 5 MB transcript) and
// the sidebar menu both hit this endpoint. It must work from messageHistory
// alone (the CLI may be dead), write the brief into cwd, spawn a SOLO session
// and return a reason-aware pickup draft.
describe("POST /api/sessions/:id/continue-in-new", () => {
  let tmp: string;
  beforeEach(async () => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-route-"));
  });
  afterEach(async () => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function seed(contextAdvisory?: { milestoneBytes: number }) {
    launcher.getSession.mockReturnValue({ sessionId: "old", cwd: tmp, backendType: "claude", model: "claude-opus-4-8" });
    bridge.getSession.mockReturnValue({
      backendType: "claude",
      state: { cwd: tmp, context_advisory: contextAdvisory ? { ...contextAdvisory, message: "m", action: "continue_in_new", at: 1 } : null },
      messageHistory: [{ type: "user_message", content: "migrate the billing module", timestamp: 1 }],
    });
  }

  it("context_too_large: writes the brief, spawns a solo session, returns the overflow pickup draft", async () => {
    seed({ milestoneBytes: 10_000_000 });
    const res = await app.request("/api/sessions/old/continue-in-new", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "context_too_large" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.newSessionId).toBe("session-1");
    // Overflow copy with the recorded size; never the image-limit wording.
    expect(json.draft).toContain("контекст переполнился (>10 MB)");
    expect(json.draft).not.toContain("2000px");
    // Solo spawn in the same cwd/backend/model. The field is `backend` — the
    // orchestrator ignores `backendType`, which used to turn Codex handoffs into Claude.
    expect(orchestrator.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: tmp, backend: "claude", model: "claude-opus-4-8" }),
    );
    // The brief really landed in cwd with the "Current task" section on top.
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const written = fs.readFileSync(json.handoffPath, "utf8");
    expect(written).toContain("## Current task (read this first)");
    expect(written).toContain("migrate the billing module");
    expect(written).toContain("context overflowed (>10 MB)");
  });

  // The draft is also held server-side on the NEW session so a tab reload
  // between the click and the new composer can't lose it (owner report
  // 2026-10-19: a new pair sat idle with an empty composer).
  it("holds the pickup draft on the new session's state with its backend", async () => {
    seed();
    const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
    const json = await res.json();
    expect(bridge.setPickupDraft).toHaveBeenCalledWith("session-1", json.draft, "claude");
  });

  it("no reason (sidebar menu): generic draft, no image-limit claim without an image error", async () => {
    seed();
    const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.draft).toMatch(/^Pickup с прошлой сессии\./);
    expect(json.draft).not.toContain("2000px");
  });

  // Regression: the route passed `backendType`, which CreateSessionRequest does
  // not read, so a Codex session continued as a Claude one.
  it("a solo Codex session continues as Codex", async () => {
    launcher.getSession.mockReturnValue({ sessionId: "old", cwd: tmp, backendType: "codex", model: "gpt-6.1-sol" });
    bridge.getSession.mockReturnValue({ backendType: "codex", state: { cwd: tmp, context_advisory: null }, messageHistory: [] });
    const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
    expect(res.status).toBe(200);
    expect(orchestrator.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: tmp, backend: "codex", model: "gpt-6.1-sol" }),
    );
  });

  // ── Council pairs continue as pairs (owner report 2026-10-19) ─────────────
  // A handoff from either half of an orchestrator+observer pair must spawn a
  // new pair with the same pairing and the same model per half, not a solo
  // session. Halves are found from the launcher's persisted records, so a
  // dead pair (the usual overflow case) works too.
  function seedPair(clickedId: "orch" | "obs", opts: { observer?: boolean } = {}) {
    const orch = { sessionId: "orch", cwd: tmp, backendType: "claude", model: "claude-opus-5-5", sessionGroupId: "grp_old", sessionGroupRole: "orchestrator" };
    const obs = { sessionId: "obs", cwd: tmp, backendType: "codex", model: "gpt-6.1-sol", sessionGroupId: "grp_old", sessionGroupRole: "observer" };
    launcher.getSession.mockImplementation((sid: string) => (sid === "orch" ? orch : sid === "obs" ? obs : undefined));
    launcher.listSessions.mockReturnValue(opts.observer === false ? [orch] : [orch, obs]);
    bridge.getSession.mockImplementation((sid: string) => ({
      backendType: sid === "orch" ? "claude" : "codex",
      state: { cwd: tmp, context_advisory: null },
      messageHistory: [{ type: "user_message", content: sid === "orch" ? "ship the payments refactor" : "observer review notes", timestamp: 1 }],
    }));
    orchestrator.getGroupSecondReviewer.mockReturnValue({ ok: true, config: { reviewer: "off", scope: "stop" }, source: "global" });
    return clickedId;
  }

  it("from the orchestrator half: spawns a new pair with the same pairing and per-half models", async () => {
    seedPair("orch");
    orchestrator.createSession.mockClear();
    const res = await app.request("/api/sessions/orch/continue-in-new", { method: "POST" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(orchestrator.createCouncilGroup).toHaveBeenCalledWith({
      pairing: "claude+codex",
      base: { cwd: tmp, model: "claude-opus-5-5" },
      observerModel: "gpt-6.1-sol",
    });
    expect(orchestrator.createSession).not.toHaveBeenCalled();
    // The browser switches to the new orchestrator, whose state holds the draft.
    expect(json.newSessionId).toBe("sess_orch");
    expect(bridge.setPickupDraft).toHaveBeenCalledWith("sess_orch", json.draft, "claude");
    expect(json.sessionGroupId).toBe("grp_test_council");
  });

  it("from the observer half: still a pair, and the brief comes from the orchestrator's transcript", async () => {
    seedPair("obs");
    const res = await app.request("/api/sessions/obs/continue-in-new", { method: "POST" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(orchestrator.createCouncilGroup).toHaveBeenCalledWith(expect.objectContaining({ pairing: "claude+codex" }));
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const written = fs.readFileSync(json.handoffPath, "utf8");
    expect(written).toContain("ship the payments refactor");
    expect(written).not.toContain("observer review notes");
  });

  it("carries the old pair's own second-reviewer choice, but not a global default", async () => {
    seedPair("orch");
    orchestrator.setGroupSecondReviewer.mockClear();
    const own = { reviewer: { backend: "codex", model: "gpt-6.1-sol" }, scope: "stop" };
    orchestrator.getGroupSecondReviewer.mockReturnValue({ ok: true, config: own, source: "group" });
    await app.request("/api/sessions/orch/continue-in-new", { method: "POST" });
    expect(orchestrator.setGroupSecondReviewer).toHaveBeenCalledWith("grp_test_council", own);

    orchestrator.setGroupSecondReviewer.mockClear();
    orchestrator.getGroupSecondReviewer.mockReturnValue({ ok: true, config: own, source: "global" });
    await app.request("/api/sessions/orch/continue-in-new", { method: "POST" });
    expect(orchestrator.setGroupSecondReviewer).not.toHaveBeenCalled();
  });

  it("a pair with a missing half falls back to a solo session", async () => {
    seedPair("orch", { observer: false });
    orchestrator.createCouncilGroup.mockClear();
    const res = await app.request("/api/sessions/orch/continue-in-new", { method: "POST" });
    expect(res.status).toBe(200);
    expect(orchestrator.createCouncilGroup).not.toHaveBeenCalled();
    expect(orchestrator.createSession).toHaveBeenCalledWith(expect.objectContaining({ backend: "claude", model: "claude-opus-5-5" }));
  });

  // Review 2026-10-17 (hunt): the brief is transcript text, so on a shared
  // host it is written owner-only (0o600), not world-readable.
  it("writes the handoff brief owner-only (0o600)", async () => {
    seed();
    const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
    const json = await res.json();
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    expect(fs.statSync(json.handoffPath).mode & 0o777).toBe(0o600);
  });

  it("404s for an unknown session and 409s when bridge state is not loaded", async () => {
    launcher.getSession.mockReturnValue(undefined);
    expect((await app.request("/api/sessions/nope/continue-in-new", { method: "POST" })).status).toBe(404);
    launcher.getSession.mockReturnValue({ sessionId: "old", cwd: tmp });
    bridge.getSession.mockReturnValue(null);
    expect((await app.request("/api/sessions/old/continue-in-new", { method: "POST" })).status).toBe(409);
  });

  // ── Handoff-file housekeeping (council plan 2026-10-17, AC3) ──────────────
  // The route prunes OLD endpoint-format briefs after a successful spawn. The
  // allow-list is the exact `.aura-handoff-<YYYY-MM-DD>T<HH-MM-SS>.md` shape:
  // an operator's hand-written `.aura-handoff-2026-10-17.md` (date only) must
  // survive, and a failed spawn must delete nothing.
  const DAY_MS = 24 * 60 * 60 * 1000;
  async function plantHandoff(name: string, ageMs: number) {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const path = await import("node:path");
    const p = path.join(tmp, name);
    fs.writeFileSync(p, "old brief");
    const t = (Date.now() - ageMs) / 1000;
    fs.utimesSync(p, t, t);
    return p;
  }
  function endpointName(ageMs: number) {
    return `.aura-handoff-${new Date(Date.now() - ageMs).toISOString().replace(/[:.]/g, "-").slice(0, 19)}.md`;
  }

  it("after a successful spawn, prunes a stale endpoint brief but never the operator's date-only note", async () => {
    seed();
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const stale = endpointName(30 * DAY_MS);
    await plantHandoff(stale, 30 * DAY_MS);
    const recent = [endpointName(DAY_MS), endpointName(2 * DAY_MS), endpointName(3 * DAY_MS)];
    for (const [i, n] of recent.entries()) await plantHandoff(n, (i + 1) * DAY_MS);
    await plantHandoff(".aura-handoff-2026-01-01.md", 300 * DAY_MS); // operator note

    const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
    expect(res.status).toBe(200);
    const json = await res.json();
    const left = fs.readdirSync(tmp);
    expect(left).toContain(json.handoffFilename); // the new brief
    expect(left).not.toContain(stale); // 4th-newest AND > 7 days → pruned
    for (const n of recent) expect(left).toContain(n);
    expect(left).toContain(".aura-handoff-2026-01-01.md");
  });

  it("a failed spawn deletes nothing (housekeeping runs only after createSession succeeded)", async () => {
    seed();
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const stale = endpointName(30 * DAY_MS);
    await plantHandoff(stale, 30 * DAY_MS);
    for (let i = 1; i <= 3; i++) await plantHandoff(endpointName(i * DAY_MS), i * DAY_MS);
    orchestrator.createSession.mockResolvedValueOnce({ ok: false, error: "no cli", status: 500 } as never);

    const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
    expect(res.status).toBe(500);
    expect(fs.readdirSync(tmp)).toContain(stale);
  });

  // The 500 body must stay generic: the absolute path and errno go to the log
  // only (review 2026-10-17, beck #3 / hunt). Three attempts are the ceiling.
  it("three occupied seconds in a row → 500 with a generic body that leaks no path, nothing spawned", async () => {
    seed();
    const fixed = Date.UTC(2026, 9, 17, 12, 0, 0);
    for (const sec of ["00", "01", "02"]) await plantHandoff(`.aura-handoff-2026-10-17T12-00-${sec}.md`, 0);
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(fixed);
    orchestrator.createSession.mockClear();
    try {
      const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe("Cannot write the handoff file into the session workspace");
      expect(JSON.stringify(body)).not.toContain(tmp);
      expect(JSON.stringify(body)).not.toMatch(/EEXIST|EACCES/);
      expect(orchestrator.createSession).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it.skipIf(process.getuid?.() === 0)("an unwritable workspace → 500 after one attempt, generic body, no brief created", async () => {
    seed();
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    fs.chmodSync(tmp, 0o500);
    try {
      const res = await app.request("/api/sessions/old/continue-in-new", { method: "POST" });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe("Cannot write the handoff file into the session workspace");
      expect(JSON.stringify(body)).not.toContain(tmp);
    } finally {
      fs.chmodSync(tmp, 0o700);
    }
    expect(fs.readdirSync(tmp).filter((n) => n.startsWith(".aura-handoff-"))).toEqual([]);
  });

  it("two handoffs in the same second do not overwrite each other (exclusive write → next-second name)", async () => {
    seed();
    const fixed = Date.UTC(2026, 9, 17, 12, 0, 0);
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(fixed);
    try {
      const first = await (await app.request("/api/sessions/old/continue-in-new", { method: "POST" })).json();
      const second = await (await app.request("/api/sessions/old/continue-in-new", { method: "POST" })).json();
      expect(first.handoffFilename).toBe(".aura-handoff-2026-10-17T12-00-00.md");
      expect(second.handoffFilename).toBe(".aura-handoff-2026-10-17T12-00-01.md");
      const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
      expect(fs.readdirSync(tmp).filter((n) => n.startsWith(".aura-handoff-"))).toHaveLength(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

// Diagnostics plan Task 13 (hunt 1): the four Diagnostics routes sit BEHIND
// the auth middleware — the overview exposes process topology and the POSTs
// move KB lines, so an unauthenticated request must get 401 and never reach
// the handler.
describe("Diagnostics routes — auth", () => {
  it("answers 401 on all four routes without a valid token and never calls the handlers", async () => {
    const { verifyToken } = await import("./auth-manager.js");
    const diag = {
      overview: vi.fn(),
      status: vi.fn(),
      requestRun: vi.fn(),
      isRunning: vi.fn(() => false),
      currentReport: vi.fn(() => null),
      validate: vi.fn(),
      apply: vi.fn(),
      afterDecisions: vi.fn(),
    };
    const protectedApp = new Hono();
    protectedApp.route(
      "/api",
      createRoutes(orchestrator, launcher, bridge, terminalManager as any, undefined, undefined, undefined, undefined, undefined, undefined, diag as any),
    );
    (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(false);
    try {
      for (const [method, path] of [
        ["GET", "/api/diagnostics/overview"],
        ["GET", "/api/diagnostics/kb-analysis/latest"],
        ["POST", "/api/diagnostics/kb-analysis/run"],
        ["POST", "/api/diagnostics/kb-analysis/decisions"],
      ] as const) {
        const res = await protectedApp.request(path, { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined });
        expect(res.status, `${method} ${path}`).toBe(401);
      }
    } finally {
      (verifyToken as ReturnType<typeof vi.fn>).mockReturnValue(true);
    }
    expect(diag.overview).not.toHaveBeenCalled();
    expect(diag.requestRun).not.toHaveBeenCalled();
    expect(diag.apply).not.toHaveBeenCalled();

    // Positive control (review beck #2): with a valid token the same routes
    // reach their handlers — so the 401s above prove "behind auth", not "missing".
    diag.overview.mockReturnValue({ generatedAt: 1 });
    diag.status.mockReturnValue({ inFlight: null });
    const ov = await protectedApp.request("/api/diagnostics/overview");
    expect(ov.status).toBe(200);
    expect(diag.overview).toHaveBeenCalledTimes(1);
    expect((await protectedApp.request("/api/diagnostics/kb-analysis/latest")).status).toBe(200);
  });
});

// Radar must remain below the same production auth/Origin guard as other mutations.
describe("Radar production authorization", () => {
  it("blocks unauthenticated remote reads and foreign-Origin local mutations", async () => {
    const { verifyToken } = await import("./auth-manager.js");
    const { RadarStore } = await import("./radar/radar-store.js");
    const { RadarRunner } = await import("./radar/radar-runner.js");
    const store = new RadarStore("/unused-radar-auth-test/state.json");
    const runner = new RadarRunner(store, async () => []);
    const radarApp = new Hono();
    radarApp.route("/api", createRoutes(orchestrator, launcher, bridge, terminalManager as any, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { runner, store }));
    const read = vi.spyOn(runner, "view");
    vi.mocked(verifyToken).mockReturnValue(false);
    try {
      expect((await radarApp.request("/api/radar", {}, { requestIP: () => ({ address: "203.0.113.7" }) })).status).toBe(401);
      expect((await radarApp.request("/api/radar/run", { method: "POST", headers: { Origin: "https://evil.example", Host: "localhost:3456" } }, { requestIP: () => ({ address: "127.0.0.1" }) })).status).toBe(403);
      expect(read).not.toHaveBeenCalled();
    } finally { vi.mocked(verifyToken).mockReturnValue(true); runner.dispose(); }
  });
});

describe("session IDE routes", () => {
  const request = (body: object) => app.request("/api/sessions/s1/ide", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  // Codex can open the session worktree, but never send Claude control requests.
  it("uses only the host session path for Remote SSH", async () => {
    launcher.getSession.mockReturnValue({ backendType: "codex", cwd: "/host/worktree" });
    const res = await request({ cwd: "/other" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cwd: "/host/worktree", status: "unsupported", editors: [] });
    expect((await request({ enabled: true })).status).toBe(409);
  });

  // Avoid exposing a host path to an isolated or missing session.
  it("fails closed for missing sessions, observers and containers", async () => {
    expect((await request({})).status).toBe(404);
    for (const extra of [{ sessionGroupRole: "observer" }, { containerId: "box" }]) {
      launcher.getSession.mockReturnValue({ backendType: "codex", cwd: "/host/worktree", ...extra });
      expect((await request({})).status).toBe(409);
    }
  });
});
