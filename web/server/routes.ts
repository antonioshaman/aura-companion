import { refreshCodexModels } from "./codex-model-refresh.js";
import { registerRadarRoutes } from "./routes/radar-routes.js";
import type { RadarRunner } from "./radar/radar-runner.js";
import type { RadarStore } from "./radar/radar-store.js";
import { registerPortableHistoryRoutes } from "./routes/portable-history-routes.js";
import { Hono } from "hono";
import { parseIsolationMode } from "./worktree-isolation.js";
import type { WorktreeMapping } from "./worktree-tracker.js";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { execSync } from "node:child_process";
import { resolveBinary } from "./path-resolver.js";
import { writeAtomicJson } from "./atomic-write.js";
import { buildCheckpointFilename } from "./checkpoint-watcher.js";
import { parseCheckpointPayload } from "./council-types.js";
import { extractHandoff, buildPickupDraft } from "./handoff-extractor.js";
import { buildHandoffFilename, pruneHandoffFiles } from "./handoff-files.js";
import { writeFileSync, appendFileSync, statSync, renameSync } from "node:fs";
import {
  computeSweepCandidates,
  executeSweep,
  sweepPreviewToken,
  type SweepCandidate,
  type SweepComputeDeps,
  type SweepAuditEntry,
} from "./sweep-orphans.js";
import { log } from "./logger.js";
import { respondError } from "./respond-error.js";
import { join, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { COMPANION_HOME } from "./paths.js";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { SessionOrchestrator } from "./session-orchestrator.js";
import {
  parseAutoProceedOnIdleAtBoundary,
  formatAutoProceedConfigError,
} from "./auto-proceed-config-validator.js";
import type { CliLauncher, SdkSessionInfo } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import type { TerminalManager } from "./terminal-manager.js";
import * as sessionNames from "./session-names.js";
import * as sessionLinearIssues from "./session-linear-issues.js";
import { containerManager } from "./container-manager.js";
import { ClaudeAdapter } from "./claude-adapter.js";
import { discoverEditors } from "./ide.js";
import { registerFsRoutes } from "./routes/fs-routes.js";
import { registerExplorerRoutes } from "./routes/explorer-routes.js";
import { registerLocalRoutes } from "./routes/local-routes.js";
import { registerSkillRoutes } from "./routes/skills-routes.js";
import { registerEnvRoutes } from "./routes/env-routes.js";
import { registerCouncilEconomyRoutes } from "./routes/council-economy-routes.js";
import { registerSandboxRoutes } from "./routes/sandbox-routes.js";
import { registerCronRoutes } from "./routes/cron-routes.js";
import { registerAgentRoutes } from "./routes/agent-routes.js";
import { registerMetricsRoutes } from "./routes/metrics-routes.js";
import { registerDiagnosticsRoutes } from "./routes/diagnostics-routes.js";
import { registerLinearAgentWebhookRoute, registerLinearAgentProtectedRoutes } from "./routes/linear-agent-routes.js";
import { registerPromptRoutes } from "./routes/prompt-routes.js";
import { registerSettingsRoutes } from "./routes/settings-routes.js";
import { registerTailscaleRoutes } from "./routes/tailscale-routes.js";
import { registerGitRoutes } from "./routes/git-routes.js";
import { registerSystemRoutes } from "./routes/system-routes.js";
import { registerGuardRoutes } from "./routes/guard-routes.js";
import { registerStatsRoutes } from "./routes/stats-routes.js";
import { isRecordingHubEnabled } from "./recording-hub/hub-config.js";
import { registerHubRoutes } from "./recording-hub/hub-routes.js";
import { registerLinearRoutes, fetchLinearTeamStates } from "./routes/linear-routes.js";
import { registerLinearConnectionRoutes } from "./routes/linear-connection-routes.js";
import { getConnection, resolveApiKey } from "./linear-connections.js";
import { registerLinearOAuthConnectionRoutes } from "./routes/linear-oauth-connection-routes.js";
import { getSettings } from "./settings-manager.js";
import { parseSecondReviewerSetting, parseSecondReviewScope, type SecondReviewerConfig } from "./second-reviewer-config.js";
import { getAnthropicModels, type BackendModelInfo } from "./anthropic-models-cache.js";
import { lookupModel } from "./model-registry.js";
import { getVerifiedModelStore } from "./verified-models.js";
import { discoverClaudeSessions } from "./claude-session-discovery.js";
import { getClaudeSessionHistoryPage } from "./claude-session-history.js";
import { verifyToken, getToken, regenerateToken, getAllAddresses, isDirectLocalRequest } from "./auth-manager.js";
import { originalRequest } from "./middleware/body-limit.js";
import QRCode from "qrcode";
import { VSCODE_EDITOR_CONTAINER_PORT, NOVNC_CONTAINER_PORT } from "./constants.js";
import { probePairingCapability, type ProbeRunner, type PairingCapability } from "./preflight-probe.js";
import { makeLegacyProbeRunner } from "./auth-status/probe-runner.js";
import { getClaudeAuthStatus, getCodexAuthStatus, type AuthState, type AuthMethod } from "./host-auth-status.js";
import { getServiceAuthStatusCore } from "./auth-status/service-status.js";
import { getServiceDoctorRunner } from "./auth-status/doctor-service.js";
import { projectBackendAuthState, registerAuthStatusRoutes, serviceSignInFacts } from "./routes/auth-status-routes.js";
import { registerLoginRoutes } from "./routes/login-routes.js";
import { isOriginAllowed } from "./middleware/origin-allowlist.js";
import { getCredentialRenewal } from "./credential-renewal.js";
import { getServiceLoginAttempts, startServiceLoginRecovery } from "./llm-login/login-wiring.js";
import { MAX_CODE_SUBMISSIONS } from "./llm-login/login-attempt.js";
import { applyLayerFlagsToCreateBody, getServerLayerFlags } from "./layer-flags.js";

const ROUTES_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = dirname(ROUTES_DIR);
const VSCODE_EDITOR_HOST_PORT = Number(process.env.COMPANION_EDITOR_PORT || "13338");

/**
 * Maximum wall-clock age of a cached pairing-capability result. Within this
 * window repeated GET /api/backends calls return the cached result without
 * forking any subprocesses. Chosen at 60 s — short enough that a user who
 * installs Codex mid-session sees it within a minute, long enough to absorb
 * high-frequency UI focus/navigation polls.
 */
const PROBE_CACHE_TTL_MS = 60_000;

/**
 * `<binary> --version` runner for the pairing probe: bounded by the shared
 * probe runner (timeout → SIGTERM → SIGKILL, reaped, output capped), so a
 * wedged binary cannot stall GET /api/backends.
 */
const runProbeCommand: ProbeRunner = makeLegacyProbeRunner(resolveBinary);

// ── Pairing-capability cache (Part B) ────────────────────────────────────────
//
// GET /api/backends is polled on every focus/navigation event by the UI. Each
// uncached call forks TWO subprocesses (`claude --version` + `codex --version`).
// This module-scope cache gates all callers through a single in-flight promise
// and reuses the result for PROBE_CACHE_TTL_MS, eliminating redundant spawns.
//
// Design mirrors anthropic-models-cache.ts (in-memory + single-flight).
// Caching is a wiring concern — probePairingCapability stays pure/injectable.

interface ProbeCacheEntry {
  result: PairingCapability;
  cachedAt: number;
}

/**
 * In-memory cache keyed by pairing string (e.g. "claude+codex").
 * Single-entry in practice; Map used for extension symmetry with the
 * anthropic-models-cache pattern.
 */
const pairingCapabilityCache = new Map<string, ProbeCacheEntry>();

/**
 * In-flight coalescing map. If a probe is already running for the key,
 * concurrent callers await the same Promise rather than each spawning.
 * Entry is deleted in `finally` on both resolve and reject so subsequent
 * callers never inherit a dead promise.
 */
const pairingCapabilityInflight = new Map<string, Promise<PairingCapability>>();

/**
 * Test-only resets. Clears both the cache and the in-flight map so tests
 * that exercise cold-cache vs warm-cache paths start from a known state.
 * Named with `__` prefix (house convention from anthropic-models-cache.ts)
 * to signal test-only usage.
 */
export function __resetPairingCacheForTests(nowFn: () => number = Date.now): void {
  // nowFn is accepted for symmetry with injected-clock tests but unused here —
  // we just need to wipe state. The parameter keeps the signature consistent
  // with the reset helpers in anthropic-models-cache.ts for discoverability.
  void nowFn;
  pairingCapabilityCache.clear();
  pairingCapabilityInflight.clear();
}

/**
 * Dependency-injection seam for `getCachedPairingCapability`. Tests pass a
 * fake probe function and a fake clock; production callers omit both and get
 * the real `probePairingCapability` + `Date.now`.
 */
export interface PairingProbeDeps {
  probeFn?: () => Promise<PairingCapability>;
  now?: () => number;
}

/**
 * Return the cached `claude+codex` pairing capability, re-probing at most
 * once per PROBE_CACHE_TTL_MS. Concurrent callers within a cold-cache window
 * share a single in-flight promise (coalescing), spawning exactly one pair of
 * subprocesses.
 *
 * On probe failure (timeout/error) the failure result still caches for the
 * TTL — avoids hammering a broken box; self-heals after TTL.
 *
 * @param deps Dependency-injection seam for testing (fake probe + fake clock).
 */
export async function getCachedPairingCapability(
  deps?: PairingProbeDeps,
): Promise<PairingCapability> {
  const key = "claude+codex";
  const nowFn = deps?.now ?? Date.now;
  const probe = deps?.probeFn ?? (() => probePairingCapability("claude", "codex", runProbeCommand));
  const now = nowFn();

  // Cache hit — return without spawning.
  const cached = pairingCapabilityCache.get(key);
  if (cached !== undefined && now - cached.cachedAt < PROBE_CACHE_TTL_MS) {
    return cached.result;
  }

  // In-flight coalescing — piggyback on an existing probe.
  const inflight = pairingCapabilityInflight.get(key);
  if (inflight !== undefined) {
    return inflight;
  }

  // Cold-cache: launch the probe, coalesce concurrent callers.
  const promise = (async (): Promise<PairingCapability> => {
    try {
      const result = await probe();
      // Cache even failure results — avoids repeated spawns on a broken box.
      pairingCapabilityCache.set(key, { result, cachedAt: nowFn() });
      return result;
    } finally {
      // Always clear the in-flight entry so subsequent callers don't inherit
      // a dead promise after the TTL window opens again.
      pairingCapabilityInflight.delete(key);
    }
  })();

  pairingCapabilityInflight.set(key, promise);
  return promise;
}

function shellEscapeArg(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Overlay the registry's per-model annotations onto the served catalog. The
 * server is the sole substitution-decision owner; the client only learns
 * whether a model is `status`/`replacement`-annotated so it can render a tag.
 *
 * Additive merge (Task 3): a model absent from the registry passes through
 * with only an additive `untested: true` flag (or `verifiedBy: "observed"`
 * when a session on this install already ran a successful turn on it), so
 * an old frontend still
 * parses the payload. Hunt REC-4: only
 * `status` and `replacement` cross the wire — `riskFlags`, `tier`, and the
 * on-disk file path stay operator-internal.
 */
function enrichModelsWithRegistry(
  backend: "claude" | "codex",
  models: BackendModelInfo[],
): BackendModelInfo[] {
  return models.map((m) => {
    const entry = lookupModel(backend, m.value);
    // Not in the registry → nobody verified it runs on this install (the
    // Claude list is the API-key /v1/models catalogue, which can include
    // models the subscription can't use). Say so honestly; no lifecycle
    // `status` is invented.
    // Not in the registry, but a session on this install completed a
    // successful turn on it (verified-models.ts) → runtime-verified.
    if (entry === null) {
      if (getVerifiedModelStore()?.has(backend, m.value)) return { ...m, verifiedBy: "observed" as const };
      return { ...m, untested: true };
    }
    return { ...m, status: entry.status, replacement: entry.replacement };
  });
}

/** Public shape of a session's worktree (see worktree-tracker.ts). */
function toSessionWorktree(m: WorktreeMapping | null) {
  if (!m) return undefined;
  return {
    path: m.worktreePath,
    branch: m.actualBranch || m.branch,
    repoRoot: m.repoRoot,
    isolated: m.isolated === true,
    ...(m.retained ? { retained: m.retained } : {}),
  };
}

/**
 * EC-7: does workspace-relative `rel` name an existing regular file or dir
 * inside `cwd`? Resolves through realpath and rejects anything escaping the
 * workspace (the payload parser already rejects absolute / `..` paths).
 */
function workspaceFileExists(cwd: string, rel: string): boolean {
  try {
    const root = realpathSync(cwd);
    const real = realpathSync(join(root, rel));
    return real === root || real.startsWith(root + sep);
  } catch {
    return false;
  }
}

export function createRoutes(
  orchestrator: SessionOrchestrator,
  launcher: CliLauncher,
  wsBridge: WsBridge,
  terminalManager: TerminalManager,
  prPoller?: import("./pr-poller.js").PRPoller,
  recorder?: import("./recorder.js").RecorderManager,
  cronScheduler?: import("./cron-scheduler.js").CronScheduler,
  agentExecutor?: import("./agent-executor.js").AgentExecutor,
  linearAgentBridge?: import("./linear-agent-bridge.js").LinearAgentBridge,
  port?: number,
  diagnostics?: import("./routes/diagnostics-routes.js").DiagnosticsRoutesDeps,
  portableSessionStore?: import("./session-store.js").SessionStore,
  radar?: { runner: RadarRunner; store: RadarStore },
) {
  const api = new Hono();

  // ─── Auth endpoints (exempt from auth middleware) ──────────────────

  // Secure attribute is opt-in on HTTPS only: this server is routinely reached
  // over plain http:// on LAN/localhost, where Secure would suppress the cookie
  // entirely and break auth. Honour a reverse proxy's x-forwarded-proto too.
  function isHttpsRequest(c: { req: { url: string; header: (n: string) => string | undefined } }): boolean {
    try {
      if (new URL(c.req.url).protocol === "https:") return true;
    } catch { /* malformed url — fall through to header check */ }
    const proto = c.req.header("x-forwarded-proto");
    return typeof proto === "string" && proto.split(",")[0]!.trim() === "https";
  }

  api.post("/auth/verify", async (c) => {
    const body = await c.req.json().catch(() => ({} as { token?: string }));
    if (verifyToken(body.token)) {
      // Set cookie so the dynamic manifest can embed the token in start_url.
      // This bridges auth from Safari to standalone PWA on iOS (isolated storage).
      setCookie(c, "companion_auth", body.token!, {
        path: "/",
        httpOnly: true,
        sameSite: "Strict",
        secure: isHttpsRequest(c),
        maxAge: 365 * 24 * 60 * 60,
      });
      return c.json({ ok: true });
    }
    return c.json({ error: "Invalid token" }, 401);
  });

  api.get("/auth/qr", async (c) => {
    // QR endpoint requires auth — only authenticated users can generate QR for mobile
    const authHeader = c.req.header("Authorization");
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!isLocalhostRequest(c) && !verifyToken(token)) {
      return c.json({ error: "unauthorized" }, 401);
    }

    const port = Number(process.env.PORT) || (process.env.NODE_ENV === "production" ? 3456 : 3457);
    const authToken = getToken();

    // Build QR codes for each remote address (skip localhost — it auto-auths).
    // Each QR encodes the full login URL so the native iPhone Camera app can
    // open it directly: scan → tap popup → Safari opens → auto-authenticated.
    const addresses = getAllAddresses().filter((a) => a.ip !== "localhost");
    const qrCodes = await Promise.all(
      addresses.map(async (a) => {
        const loginUrl = `http://${a.ip}:${port}/?token=${authToken}`;
        const qrDataUrl = await QRCode.toDataURL(loginUrl, { width: 256, margin: 2 });
        return { label: a.label, url: `http://${a.ip}:${port}`, qrDataUrl };
      }),
    );

    return c.json({ qrCodes });
  });

  // ─── Localhost auto-auth (exempt from auth middleware) ────────────
  // Localhost users are on the same machine as the server, so they can
  // auto-authenticate without a token. This makes first-launch seamless.

  // Check if the request comes from localhost (same machine as the server).
  // Uses Bun's requestIP which returns the actual TCP source address; a local
  // reverse proxy (forwarding / Tailscale-* headers) never counts as localhost.
  // Returns false in test environments where c.env is not a Bun server.
  function isLocalhostRequest(c: { env: unknown; req: { raw: Request } }): boolean {
    const bunServer = c.env as { requestIP?: (req: Request) => { address: string } | null };
    const ip = bunServer?.requestIP?.(originalRequest(c.req.raw));
    return isDirectLocalRequest(ip?.address, c.req.raw.headers);
  }

  api.get("/auth/auto", (c) => {
    if (isLocalhostRequest(c)) {
      const token = getToken();
      setCookie(c, "companion_auth", token, {
        path: "/",
        httpOnly: true,
        sameSite: "Strict",
        secure: isHttpsRequest(c),
        maxAge: 365 * 24 * 60 * 60,
      });
      return c.json({ ok: true, token });
    }
    return c.json({ ok: false });
  });

  // ─── Linear Agent SDK webhook route (exempt from auth middleware) ────────
  // Uses HMAC-SHA256 signature verification, not Companion auth tokens.
  if (linearAgentBridge) {
    registerLinearAgentWebhookRoute(api, linearAgentBridge);
  }

  // ─── Public global usage counter (exempt from auth middleware) ───────────
  // Non-sensitive vanity metric read by the app shell + landing page.
  registerStatsRoutes(api);

  // ─── Auth middleware (protects all routes below) ───────────────────

  api.use("/*", async (c, next) => {
    // Skip auth for the verify endpoint (handled above)
    if (c.req.path === "/auth/verify") {
      return next();
    }

    // Localhost bypass — same machine as the server. A browser page from
    // another site can still send "simple" cross-site POSTs here (no
    // preflight), so a state-changing request is trusted only without an
    // Origin (CLI, curl) or from an allowed one, incl. this server's own UI
    // (council review 2026-11-15 P1 #2).
    if (isLocalhostRequest(c)) {
      const method = c.req.method.toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const origin = c.req.header("origin");
        // `Origin: null` = sandboxed iframe / opaque redirect: never trusted.
        if (origin !== undefined && (origin === "null" || !isOriginAllowed({ origin, localhost: true, requestHost: c.req.header("host") ?? null }))) {
          return c.json({ error: "origin_not_allowed" }, 403);
        }
      }
      return next();
    }

    const authHeader = c.req.header("Authorization");
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
    // Also check the companion_auth cookie — iframes (browser preview) can't
    // send Authorization headers, but browsers do forward cookies automatically.
    const cookieToken = getCookie(c, "companion_auth") ?? null;
    if (!verifyToken(token) && !verifyToken(cookieToken)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    return next();
  });

  // ─── Linear Agent SDK protected routes (status, authorize URL, disconnect) ─────
  registerLinearAgentProtectedRoutes(api);

  // ─── Auth management (protected) ──────────────────────────────────

  api.get("/auth/token", (c) => {
    return c.json({ token: getToken() });
  });

  api.post("/auth/regenerate", (c) => {
    const token = regenerateToken();
    return c.json({ token });
  });

  // ─── SDK Sessions (--sdk-url) ─────────────────────────────────────

  /**
   * Normalise the create-session request body: validate `autoProceedOnIdle`
   * at the HTTP boundary (PLAN-tasks-10-11 Task 10). Either returns a
   * normalised body with `autoProceedOnIdle` set to the parsed value or
   * undefined (collapsed), or an error message for a 400 response.
   *
   * Returning `error: string` rather than throwing keeps the route handlers
   * branchless — `if (norm.error) return 400`. Single call site for the
   * tri-state-collapse keeps the regression-invariant grep-auditable.
   */
  function normaliseCreateSessionBody(
    body: Record<string, unknown>,
  ): { ok: true; body: Record<string, unknown> } | { ok: false; error: string; status: 400 | 409 } {
    const rawAuto = (body as { autoProceedOnIdle?: unknown }).autoProceedOnIdle;
    const parsed = parseAutoProceedOnIdleAtBoundary(rawAuto);
    if (parsed.kind === "invalid") {
      return { ok: false, error: formatAutoProceedConfigError(parsed.error), status: 400 };
    }
    // Strip the raw field; replace with parsed value or omit entirely.
    const { autoProceedOnIdle: _stripped, ...rest } = body as Record<string, unknown>;
    const autoBody = parsed.kind === "absent" ? rest : { ...rest, autoProceedOnIdle: parsed.value };
    // aura-meta-diet C3: resolve layer flags (fail-closed, warn) and apply
    // the host-side gates (observer → no council pair, autoProceed → strip).
    const layered = applyLayerFlagsToCreateBody(autoBody, getServerLayerFlags(), {
      kbAutoPrime: getSettings().kbAutoPrime,
      uiuxToolkit: getSettings().uiuxToolkit,
    });
    for (const w of layered.warnings) console.warn(`[layer-flags] ${w}`);
    if (!layered.ok) {
      return { ok: false, error: layered.error, status: layered.status };
    }
    // Worktree isolation: public create routes default to `auto` — a new
    // session gets its own git worktree when another live session already
    // uses the same tree. The UI sends `shared` to opt out.
    const isolation = parseIsolationMode((layered.body as { isolation?: unknown }).isolation);
    if (!isolation.ok) {
      return { ok: false, error: isolation.error, status: 400 };
    }
    // Council pairs share one workspace by design — isolation does not apply.
    if ((layered.body as { councilMode?: unknown }).councilMode === "council") {
      const { isolation: _iso, ...councilBody } = layered.body as Record<string, unknown>;
      return { ok: true, body: councilBody };
    }
    return { ok: true, body: { ...layered.body, isolation: isolation.value ?? "auto" } };
  }

  /**
   * Council create's optional `observerModel` (P6/FIX-H-MODEL): a non-empty
   * string pins the observer half; absent → none. Anything else is a 400 —
   * a silently dropped pin would spawn the observer on another model.
   */
  function parseObserverModel(raw: unknown): { ok: true; value?: string } | { ok: false; error: string } {
    if (raw === undefined || raw === null) return { ok: true };
    if (typeof raw === "string" && raw.trim().length > 0) return { ok: true, value: raw.trim() };
    return { ok: false, error: `Invalid observerModel: ${JSON.stringify(raw)}` };
  }

  /**
   * W15: council create's optional `secondReviewer` ("off" | "auto" |
   * {backend, model}) and `secondReviewScope`. Absent → the pair follows the
   * global Settings default. Malformed → 400 (a silently dropped choice would
   * run the pair without the second opinion the user asked for).
   */
  function parseCreateSecondReviewer(
    rawReviewer: unknown,
    rawScope: unknown,
  ): { ok: true; value?: SecondReviewerConfig } | { ok: false; error: string } {
    if (rawReviewer === undefined || rawReviewer === null) {
      if (rawScope !== undefined && rawScope !== null) return { ok: false, error: "secondReviewScope requires secondReviewer" };
      return { ok: true };
    }
    const reviewer = parseSecondReviewerSetting(rawReviewer);
    if (!reviewer.ok) return { ok: false, error: reviewer.error };
    const scope = rawScope === undefined || rawScope === null
      ? { ok: true as const, value: getSettings().councilSecondReviewer.scope }
      : parseSecondReviewScope(rawScope);
    if (!scope.ok) return { ok: false, error: scope.error };
    return { ok: true, value: { reviewer: reviewer.value, scope: scope.value } };
  }

  /** W15: persist the create-time choice; a failure is logged, the pair stays up. */
  function applyCreateSecondReviewer(sessionGroupId: string, config: SecondReviewerConfig | undefined): void {
    if (!config) return;
    orchestrator.setGroupSecondReviewer(sessionGroupId, config);
  }

  api.post("/sessions/create", async (c) => {
    const rawBody = await c.req.json().catch(() => ({}));
    const norm = normaliseCreateSessionBody(rawBody);
    if (!norm.ok) {
      return c.json({ error: norm.error }, norm.status as any);
    }
    const body = norm.body;
    // Council Mode branch — the browser opts in by setting
    // `councilMode: "council"` + `councilPairing: "<a>+<b>"`. The pairing
    // string is server-validated against the supported allow-list inside
    // orchestrator.createCouncilGroup; never forwarded to spawn argv as-is.
    if (body && body.councilMode === "council") {
      const pairing = typeof body.councilPairing === "string" ? body.councilPairing : "";
      if (pairing !== "claude+claude" && pairing !== "claude+codex") {
        return c.json({ error: `Invalid pairing: ${String(body.councilPairing)}` }, 400 as any);
      }
      const {
        councilMode: _cm,
        councilPairing: _cp,
        observerModel: rawObserverModel,
        secondReviewer: rawSecondReviewer,
        secondReviewScope: rawSecondReviewScope,
        ...rest
      } = body;
      const observerModel = parseObserverModel(rawObserverModel);
      if (!observerModel.ok) {
        return c.json({ error: observerModel.error }, 400 as any);
      }
      const secondReviewer = parseCreateSecondReviewer(rawSecondReviewer, rawSecondReviewScope);
      if (!secondReviewer.ok) {
        return c.json({ error: secondReviewer.error }, 400 as any);
      }
      const result = await orchestrator.createCouncilGroup({
        pairing,
        base: rest,
        ...(observerModel.value ? { observerModel: observerModel.value } : {}),
      });
      if (!result.ok) {
        return c.json({ error: result.error }, result.status as any);
      }
      applyCreateSecondReviewer(result.sessionGroupId, secondReviewer.value);
      return c.json({
        sessionGroupId: result.sessionGroupId,
        primary: result.primary,
        observer: result.observer,
      });
    }
    const result = await orchestrator.createSession(body);
    if (!result.ok) {
      return c.json({ error: result.error }, result.status as any);
    }
    return c.json(result.session);
  });

  // ─── SSE Session Creation (with progress streaming) ─────────────────────

  api.post("/sessions/create-stream", async (c) => {
    const rawBody = await c.req.json().catch(() => ({}));
    const norm = normaliseCreateSessionBody(rawBody);
    if (!norm.ok) {
      return c.json({ error: norm.error }, norm.status as any);
    }
    const body = norm.body;

    return streamSSE(c, async (stream) => {
      // Council Mode branch — same allow-list validation as the non-stream
      // route; emits two coarse progress events (orchestrator → observer)
      // rather than per-step granularity since the coordinator spawns
      // both halves sequentially through doCreateSession internally.
      if (body && body.councilMode === "council") {
        const pairing = typeof body.councilPairing === "string" ? body.councilPairing : "";
        if (pairing !== "claude+claude" && pairing !== "claude+codex") {
          await stream.writeSSE({
            event: "error",
            data: JSON.stringify({ error: `Invalid pairing: ${String(body.councilPairing)}` }),
          });
          return;
        }
        await stream.writeSSE({
          event: "progress",
          data: JSON.stringify({ step: "launching_cli", label: "Spawning Council pair…", status: "in_progress" }),
        });
        const {
          councilMode: _cm,
          councilPairing: _cp,
          observerModel: rawObserverModel,
          secondReviewer: rawSecondReviewer,
          secondReviewScope: rawSecondReviewScope,
          ...rest
        } = body;
        const observerModel = parseObserverModel(rawObserverModel);
        if (!observerModel.ok) {
          await stream.writeSSE({ event: "error", data: JSON.stringify({ error: observerModel.error }) });
          return;
        }
        const secondReviewer = parseCreateSecondReviewer(rawSecondReviewer, rawSecondReviewScope);
        if (!secondReviewer.ok) {
          await stream.writeSSE({ event: "error", data: JSON.stringify({ error: secondReviewer.error }) });
          return;
        }
        const result = await orchestrator.createCouncilGroup({
          pairing,
          base: rest,
          ...(observerModel.value ? { observerModel: observerModel.value } : {}),
        });
        if (!result.ok) {
          await stream.writeSSE({
            event: "error",
            data: JSON.stringify({ error: result.error }),
          });
          return;
        }
        applyCreateSecondReviewer(result.sessionGroupId, secondReviewer.value);
        await stream.writeSSE({
          event: "progress",
          data: JSON.stringify({ step: "launching_cli", label: "Council pair ready", status: "done" }),
        });
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({
            sessionId: result.primary.sessionId,
            state: result.primary.state,
            cwd: result.primary.cwd,
            backendType: result.primary.backendType,
            sessionGroupId: result.sessionGroupId,
            observerSessionId: result.observer.sessionId,
          }),
        });
        return;
      }

      const result = await orchestrator.createSessionStreaming(
        body,
        async (step, label, status, detail) => {
          await stream.writeSSE({
            event: "progress",
            data: JSON.stringify({ step, label, status, detail }),
          });
        },
      );

      if (!result.ok) {
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({ error: result.error }),
        });
        return;
      }

      await stream.writeSSE({
        event: "done",
        data: JSON.stringify({
          sessionId: result.session.sessionId,
          state: result.session.state,
          cwd: result.session.cwd,
          backendType: result.session.backendType,
          resumeSessionAt: result.session.resumeSessionAt,
          forkSession: result.session.forkSession,
        }),
      });
    });
  });

  // ─── Council Mode — Orchestrator-side checkpoint emit ──────────────────────
  //
  // The orchestrator half of a Council pair calls this to publish a
  // CheckpointPayload to its workspace's `.council/checkpoints/<phase>.json`.
  // The filesystem watcher (`checkpoint-watcher.ts`) then picks it up, the
  // orchestrator's wake pipeline (PR #8) dispatches the manifest to the
  // observer's CLI, and the observer emits a review.
  //
  // The endpoint exists because — prior to this route — no production code
  // path wrote checkpoints. Schema + parser + watcher + wake pipeline all
  // existed; the producer was the missing link. Co-locating writes with the
  // bridge process means schema validation runs inside the same versioned
  // module as the watcher's reader (AP-3), and the workspace's `.council/`
  // tree is the only thing that touches disk — no IPC, no shared state.
  //
  // Authorization: only the orchestrator half of an *active* council group
  // may write. Observer-half writes (or non-council sessions) are rejected
  // — they would corrupt the per-group sequence invariant.
  api.post("/sessions/:id/council/checkpoint", async (c) => {
    const sessionId = c.req.param("id");
    const session = launcher.getSession(sessionId);
    if (!session) {
      return respondError(c, 404, "not_found", { module: "council.checkpoint", detail: { sessionId } });
    }
    const group = orchestrator.getCouncilGroupBySessionId(sessionId);
    if (!group) {
      return respondError(c, 409, "conflict", {
        module: "council.checkpoint",
        detail: { sessionId, reason: "session not part of an active council group" },
      });
    }
    if (group.role !== "orchestrator") {
      return respondError(c, 403, "forbidden", {
        module: "council.checkpoint",
        detail: { sessionId, role: group.role, reason: "only the orchestrator half may emit checkpoints" },
      });
    }
    let raw: string;
    try {
      raw = await c.req.text();
    } catch {
      return respondError(c, 400, "bad_request", {
        module: "council.checkpoint",
        detail: { sessionId, reason: "failed to read request body" },
      });
    }
    let parserReason: string | undefined;
    let parserField: string | undefined;
    const payload = parseCheckpointPayload(raw, (reason, field) => {
      parserReason = reason;
      parserField = field;
    });
    if (!payload) {
      // Task 13: structured drop telemetry — surfaces upstream orchestrator
      // writer drift from the first malformed POST instead of silently 400ing.
      log.warn("routes", "protocol.frame_dropped", {
        event: "protocol.frame_dropped",
        backend: "council",
        parser: "checkpoint",
        reason: parserReason ?? "unknown",
        field: parserField,
        sessionId,
      });
      return respondError(c, 400, "validation_failed", {
        module: "council.checkpoint",
        detail: { sessionId, parserReason, parserField },
      });
    }
    // Cross-check the payload's session_group_id matches the caller's
    // session group. Without this, an orchestrator could emit into another
    // group's checkpoint directory (file path is built from session.cwd
    // though, so cross-group write would still land in caller's own
    // workspace — but the watcher keys on payload.session_group_id and
    // would mis-attribute). Reject early.
    if (payload.session_group_id !== group.sessionGroupId) {
      return respondError(c, 400, "validation_failed", {
        module: "council.checkpoint",
        detail: {
          sessionId,
          reason: "session_group_id mismatch",
          callerGroupId: group.sessionGroupId,
          payloadGroupId: payload.session_group_id,
        },
      });
    }
    // Every artifact must exist in THIS pair's workspace, or the observer is
    // woken to read files it cannot see and files an OBSERVER-BLOCKED INFO
    // (seen 2026-10-19: an orchestrator implementing in a /tmp worktree sent
    // paths that existed only there). Reject up front and name the missing
    // paths so the caller can fix the checkpoint instead of waking the
    // observer for nothing. The paths are the caller's own relative strings.
    const missingPaths = payload.artifact_paths.filter((rel) => !workspaceFileExists(session.cwd, rel));
    if (missingPaths.length > 0) {
      log.warn("routes", "council checkpoint rejected: artifacts missing in the pair's workspace", {
        event: "council.checkpoint.missing_artifacts",
        sessionId,
        sessionGroupId: group.sessionGroupId,
        missing: missingPaths.length,
      });
      return c.json(
        {
          error: "validation_failed",
          reason: "artifact_paths not found in the pair's workspace — commit/merge them there (or run the pair in the worktree) before emitting",
          missingPaths,
        },
        400,
      );
    }
    // Council review 2026-09-08 #1: group-scoped filename so two pairs sharing
    // a workspace don't overwrite each other's same-phase checkpoint.
    const target = join(session.cwd, ".council", "checkpoints", buildCheckpointFilename(payload.phase, payload.session_group_id));
    try {
      writeAtomicJson(target, payload);
    } catch (err) {
      // Per Hunt P9: stack/path/file detail goes to log only — wire body
      // never carries internal information.
      const message = err instanceof Error ? err.message : String(err);
      return respondError(c, 500, "internal_error", {
        module: "council.checkpoint",
        detail: { sessionId, target, message },
      });
    }
    return c.json({
      ok: true,
      written: target,
      sessionGroupId: group.sessionGroupId,
      checkpointId: payload.checkpoint_id,
      phase: payload.phase,
      sequence: payload.sequence,
    });
  });

  // ─── Sweep orphans — manual cleanup of server-owned lost resources ─────────
  //
  // Two GLOBAL (not per-session) endpoints. The on-demand sibling of the boot
  // `reapOrphans` pass: reap ONLY resources THIS server spawned and lost — its
  // own orphaned CLI subprocesses, archived-leak processes, stale exited
  // sessions, and orphaned per-session/per-group timers. Never another agent's
  // process; never the caller's own; never a live tracked session (the engine
  // ASSERTS this, it is not an incidental filter — see sweep-orphans.ts Task 3).
  //
  //   preview → PURE compute, returns decision-justifying fields + a token
  //             binding the exact candidate set (hunt: minimal disclosure — no
  //             proc dump, no co-tenant argv on the wire).
  //   execute → must echo a fresh preview token; the server RECOMPUTES the
  //             candidates + token and REJECTS on mismatch (the confirm token IS
  //             the authorization for the destructive branch — hunt Principle 7).
  //             Refuses any client-supplied PID. In-flight-locked + cooldowned so
  //             a manual sweep can't race the background reaper or itself.
  const SWEEP_EXECUTE_COOLDOWN_MS = Number(process.env.AURA_SWEEP_COOLDOWN_MS) || 3_000;
  const SWEEP_AUDIT_MAX_BYTES = Number(process.env.AURA_SWEEP_AUDIT_MAX_BYTES) || 5_000_000;
  let sweepExecuteInFlight = false;
  let lastSweepExecuteAt = 0;

  // Resolve the caller's own sessionId (belt-and-braces over the engine's
  // live-session assertion): a programmatic agent caller may self-identify so
  // its own half is doubly excluded. A browser (the normal case) sends nothing.
  function resolveCallerSessionId(c: Context): string | null {
    const hdr = c.req.header("x-companion-caller-session");
    if (typeof hdr === "string" && hdr.trim().length > 0) return hdr.trim();
    return null;
  }

  // Build the compute deps from live server state. `storeDir` is the
  // sessions-root = sentinel-root tier the boot reaper uses.
  function buildSweepComputeDeps(callerSessionId: string | null, storeDir: string): SweepComputeDeps {
    return {
      listSessions: () => launcher.listSessions(),
      callerSessionId,
      serverPid: process.pid,
      sessionsRoot: storeDir,
      listOrphanTimers: () => orchestrator.listOrphanTimers(),
    };
  }

  api.get("/sweep/preview", (c) => {
    const storeDir = launcher.getStoreDirectory();
    if (!storeDir) {
      return respondError(c, 500, "internal_error", {
        module: "sweep", detail: { reason: "session store not attached" },
      });
    }
    const callerSessionId = resolveCallerSessionId(c);
    let candidates: SweepCandidate[];
    try {
      candidates = computeSweepCandidates(buildSweepComputeDeps(callerSessionId, storeDir));
    } catch (err) {
      // The engine's Task-3 safety assertion throws if an excluded pid/session
      // slipped into the set — treat as a server fault, never a partial preview.
      return respondError(c, 500, "internal_error", {
        module: "sweep", detail: { phase: "preview", message: err instanceof Error ? err.message : String(err) },
      });
    }
    return c.json({
      // Wire-safe projection: decision-justifying fields ONLY. argvSha256 (the
      // internal TOCTOU anchor) stays server-side — execute recomputes it.
      candidates: candidates.map((x) => ({
        id: x.id, reason: x.reason, pid: x.pid, sessionId: x.sessionId,
        evidence: x.evidence, ageMs: x.ageMs,
      })),
      token: sweepPreviewToken(candidates),
    });
  });

  api.post("/sweep/execute", async (c) => {
    const storeDir = launcher.getStoreDirectory();
    if (!storeDir) {
      return respondError(c, 500, "internal_error", {
        module: "sweep", detail: { reason: "session store not attached" },
      });
    }
    const body = (await c.req.json().catch(() => null)) as { token?: unknown; ids?: unknown } | null;
    const token = body && typeof body.token === "string" ? body.token : null;
    if (!token) {
      // Refuse a bare confirm / client PID list — the token is the only
      // accepted authorization for the destructive branch.
      return respondError(c, 400, "bad_request", {
        module: "sweep", detail: { reason: "missing preview token" },
      });
    }
    // Optional partial selection: `ids` narrows the sweep to a subset of the
    // previewed set. It can only ever NARROW — every id must belong to the
    // recomputed, token-validated set (checked below), so a client can never
    // name a PID or a candidate the operator did not see.
    let selectedIds: Set<string> | null = null;
    if (body && body.ids !== undefined) {
      if (!Array.isArray(body.ids) || body.ids.length === 0 || !body.ids.every((x) => typeof x === "string")) {
        return respondError(c, 400, "bad_request", {
          module: "sweep", detail: { reason: "ids must be a non-empty array of candidate ids" },
        });
      }
      selectedIds = new Set(body.ids as string[]);
    }
    const now = Date.now();
    if (sweepExecuteInFlight) {
      return respondError(c, 409, "conflict", { module: "sweep", detail: { reason: "sweep already in flight" } });
    }
    if (now - lastSweepExecuteAt < SWEEP_EXECUTE_COOLDOWN_MS) {
      return respondError(c, 429, "rate_limited", { module: "sweep", detail: { reason: "cooldown" } });
    }
    const callerSessionId = resolveCallerSessionId(c);
    // Recompute server-side — never trust a client-supplied candidate/PID.
    let candidates: SweepCandidate[];
    try {
      candidates = computeSweepCandidates(buildSweepComputeDeps(callerSessionId, storeDir));
    } catch (err) {
      return respondError(c, 500, "internal_error", {
        module: "sweep", detail: { phase: "execute-compute", message: err instanceof Error ? err.message : String(err) },
      });
    }
    // The confirm token binds what-was-previewed to what-gets-killed. If the
    // set drifted since preview (a candidate died, went live, or a new one
    // appeared), the recomputed token differs → reject rather than kill a set
    // the operator never saw. This is also what makes a retry idempotent: a
    // second execute of an already-swept set recomputes an empty/changed set,
    // its token won't match, and nothing is double-killed.
    if (sweepPreviewToken(candidates) !== token) {
      return respondError(c, 409, "conflict", {
        module: "sweep", detail: { reason: "preview token stale — candidate set changed" },
      });
    }
    if (selectedIds) {
      const known = new Set(candidates.map((cand) => cand.id));
      const unknown = [...selectedIds].filter((id) => !known.has(id));
      if (unknown.length > 0) {
        return respondError(c, 400, "bad_request", {
          module: "sweep", detail: { reason: "ids not in the previewed set", unknown },
        });
      }
      candidates = candidates.filter((cand) => selectedIds.has(cand.id));
    }
    sweepExecuteInFlight = true;
    lastSweepExecuteAt = now;
    const auditPath = join(storeDir, "sweep-audit.jsonl");
    try {
      const result = await executeSweep(candidates, {
        sentinelRoot: storeDir,
        killTrackedSession: async (sid) => {
          await orchestrator.killSession(sid);
          // Task 7: force a DEFINITIVE terminal record (pid nulled + exited)
          // flushed synchronously to launcher.json BEFORE we respond, so boot
          // recovery can never re-attach/relaunch a dead/recycled PID.
          launcher.markSweptTerminal(sid);
        },
        clearOrphanTimer: (timerId) => orchestrator.clearOrphanTimer(timerId),
        audit: (entry: SweepAuditEntry) => {
          try {
            // Bound growth (parity with recorder rotation): once the audit file
            // passes the cap, roll it to `.1` (single generation) before the
            // append so it can never grow without limit.
            try {
              if (statSync(auditPath).size >= SWEEP_AUDIT_MAX_BYTES) {
                renameSync(auditPath, `${auditPath}.1`);
              }
            } catch { /* ENOENT (first write) or rename race — just append */ }
            appendFileSync(auditPath, JSON.stringify(entry) + "\n", { mode: 0o600 });
          } catch (err) {
            // Audit is best-effort — a failed append must never abort a kill
            // that already happened. Log the EC-9 line to the server log instead.
            log.warn("sweep", "audit append failed", {
              event: "sweep.audit.append_failed", auditPath,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
      });
      return c.json(result);
    } catch (err) {
      return respondError(c, 500, "internal_error", {
        module: "sweep", detail: { phase: "execute", message: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      sweepExecuteInFlight = false;
    }
  });

  // ─── Council Mode — REST bootstrap of group findings ──────────────────────
  //
  // Closes `feedback_aura_observer_panel_no_rest_bootstrap` — historically
  // the browser's ObserverPanel populated findings EXCLUSIVELY from live
  // `group:review` WS events. A tab connecting / reloading AFTER the event
  // had no way to discover the findings — UI stuck on "Awaiting first
  // checkpoint" even with review files on disk.
  //
  // This route re-reads all review files for the group, runs the same
  // grounding validation the WS path applies, and returns hydrated
  // `BrowserObserverFinding[]` with deterministic ids — so REST-bootstrapped
  // findings dedup against WS-arrived findings by id (no double-render).
  //
  // Returns 404 when the group is unknown (already archived OR never
  // existed). Empty findings + reviewCount=0 is a legitimate state for a
  // pair that hasn't produced reviews yet.
  api.get("/groups/:groupId/findings", async (c) => {
    const groupId = c.req.param("groupId");
    if (!groupId || typeof groupId !== "string" || groupId.length === 0) {
      return respondError(c, 400, "bad_request", {
        module: "council.findings",
        detail: { reason: "groupId required" },
      });
    }
    const result = await orchestrator.getGroupReviewsForBootstrap(groupId);
    if (!result) {
      return respondError(c, 404, "not_found", {
        module: "council.findings",
        detail: { groupId, reason: "group not known to orchestrator" },
      });
    }
    return c.json(result);
  });

  // ─── Council Mode — dispute an observer STOP (meta-diet B2b) ──────────────
  //
  // The browser calls this when a human presses "Dispute" on a STOP (not on a
  // plain "Dismiss for now"). The server persists the claim per group
  // (`.council/state/<group>-disputes.json`); a later STOP repeating it on the
  // same evidence file is marked `disputed` and kept out of the banner. The
  // browser sends the claim text it was shown: the server has no finding-id
  // index, and the claim is what the match runs on anyway.
  api.post("/groups/:groupId/disputes", async (c) => {
    const groupId = c.req.param("groupId");
    const body = (await c.req.json().catch(() => null)) as
      | { claim?: unknown; evidence_path?: unknown; finding_id?: unknown }
      | null;
    if (
      !body ||
      typeof body.claim !== "string" ||
      typeof body.evidence_path !== "string" ||
      (body.finding_id !== undefined && typeof body.finding_id !== "string")
    ) {
      return respondError(c, 400, "bad_request", {
        module: "council.disputes",
        detail: { reason: "claim and evidence_path (strings) required; finding_id optional string" },
      });
    }
    const result = orchestrator.disputeObserverFinding(groupId, {
      claim: body.claim,
      evidencePath: body.evidence_path,
      ...(typeof body.finding_id === "string" ? { findingId: body.finding_id } : {}),
    });
    if (!result.ok) {
      if (result.reason === "unknown_group") {
        return respondError(c, 404, "not_found", { module: "council.disputes", detail: { groupId } });
      }
      if (result.reason === "invalid_input") {
        return respondError(c, 400, "bad_request", { module: "council.disputes", detail: { reason: "claim or evidence_path empty or too long" } });
      }
      return respondError(c, 500, "internal_error", { module: "council.disputes", detail: { groupId } });
    }
    return c.json({ ok: true, added: result.added });
  });

  // ─── Council Mode — second-opinion reviewer per pair (W15) ──────────────────
  //
  // GET: the pair's effective setting (`source: "group" | "global"`).
  // PUT { reviewer, scope? }: the pair's own setting, written by the server to
  // `.council/state/<group>-second-reviewer.json` (the observer cannot write
  // there). Takes effect from the next checkpoint.
  api.get("/groups/:groupId/second-reviewer", (c) => {
    const groupId = c.req.param("groupId");
    const result = orchestrator.getGroupSecondReviewer(groupId);
    if (!result.ok) return respondError(c, 404, "not_found", { module: "council.second_reviewer", detail: { groupId } });
    return c.json({ reviewer: result.config.reviewer, scope: result.config.scope, source: result.source });
  });

  api.put("/groups/:groupId/second-reviewer", async (c) => {
    const groupId = c.req.param("groupId");
    const body = (await c.req.json().catch(() => null)) as { reviewer?: unknown; scope?: unknown } | null;
    if (!body || typeof body !== "object") {
      return respondError(c, 400, "bad_request", { module: "council.second_reviewer", detail: { reason: "JSON body { reviewer, scope? } required" } });
    }
    const parsed = parseCreateSecondReviewer(body.reviewer, body.scope);
    if (!parsed.ok || !parsed.value) {
      return respondError(c, 400, "bad_request", {
        module: "council.second_reviewer",
        detail: { reason: parsed.ok ? "reviewer required" : parsed.error },
      });
    }
    const result = orchestrator.setGroupSecondReviewer(groupId, parsed.value);
    if (!result.ok) {
      if (result.reason === "unknown_group") {
        return respondError(c, 404, "not_found", { module: "council.second_reviewer", detail: { groupId } });
      }
      return respondError(c, 500, "internal_error", { module: "council.second_reviewer", detail: { groupId } });
    }
    return c.json({ reviewer: parsed.value.reviewer, scope: parsed.value.scope, source: "group" });
  });

  // ─── Council Mode — release an observer STOP's auto-proceed hold (FIX-AP-1) ─
  //
  // The browser calls this on "Dismiss for now". Auto-proceed holds while the
  // blocker banner would show a STOP; a dismissal is the human saying "go on".
  // Not a dispute: the claim is not marked wrong and a re-raise is shown.
  api.post("/groups/:groupId/stops/resolve", async (c) => {
    const groupId = c.req.param("groupId");
    const body = (await c.req.json().catch(() => null)) as { finding_id?: unknown } | null;
    if (!body || typeof body.finding_id !== "string") {
      return respondError(c, 400, "bad_request", {
        module: "council.stops",
        detail: { reason: "finding_id (string) required" },
      });
    }
    const result = orchestrator.resolveObserverStop(groupId, body.finding_id);
    if (!result.ok) {
      if (result.reason === "unknown_group") {
        return respondError(c, 404, "not_found", { module: "council.stops", detail: { groupId } });
      }
      return respondError(c, 400, "bad_request", { module: "council.stops", detail: { reason: "finding_id empty or too long" } });
    }
    return c.json(result);
  });

  // ─── Council Mode — budget guard (council-budget.ts) ───────────────────────
  //
  // GET: the pair's token budget snapshot (spend since last continue, limit,
  // lifetime per-role usage). POST continue { limitTokens? }: a human resumes
  // a paused pair — restarts the spend window, optionally with a pair-specific
  // limit (0 = no guard for this pair), and delivers the newest checkpoint
  // queued while paused.
  api.get("/groups/:groupId/budget", (c) => {
    const groupId = c.req.param("groupId");
    const result = orchestrator.getGroupBudget(groupId);
    if (!result.ok) return respondError(c, 404, "not_found", { module: "council.budget", detail: { groupId } });
    return c.json({ budget: result.budget });
  });

  api.post("/groups/:groupId/budget/continue", async (c) => {
    const groupId = c.req.param("groupId");
    const body = (await c.req.json().catch(() => ({}))) as { limitTokens?: unknown } | null;
    const limitTokens = body && typeof body === "object" ? body.limitTokens : undefined;
    if (limitTokens !== undefined && limitTokens !== null && typeof limitTokens !== "number") {
      return respondError(c, 400, "bad_request", {
        module: "council.budget",
        detail: { reason: "limitTokens must be a non-negative integer when present" },
      });
    }
    const result = orchestrator.continueGroupBudget(
      groupId,
      typeof limitTokens === "number" ? { limitTokens } : {},
    );
    if (!result.ok) {
      if (result.reason === "unknown_group") {
        return respondError(c, 404, "not_found", { module: "council.budget", detail: { groupId } });
      }
      return respondError(c, 400, "bad_request", {
        module: "council.budget",
        detail: { reason: "limitTokens must be a non-negative integer ≤ 1e12" },
      });
    }
    return c.json({ budget: result.budget, wasExceeded: result.wasExceeded });
  });

  // ─── Council Mode — ignore a restore gap (meta-diet P4/FIX-AP-4) ─────────
  //
  // A review file the server cannot read or parse keeps the auto-proceed hold
  // restore incomplete (fail-closed). The ObserverPanel lists it with an
  // "Ignore this file" action; this persists that decision for the exact
  // content the human saw (`fingerprint` from the findings bootstrap).
  api.post("/groups/:groupId/restore-gaps/ignore", async (c) => {
    const groupId = c.req.param("groupId");
    const body = (await c.req.json().catch(() => null)) as { file?: unknown; fingerprint?: unknown } | null;
    if (!body || typeof body.file !== "string" || typeof body.fingerprint !== "string") {
      return respondError(c, 400, "bad_request", {
        module: "council.restore-gaps",
        detail: { reason: "file and fingerprint (strings) required" },
      });
    }
    const result = orchestrator.ignoreAutoProceedRestoreGap(groupId, body.file, body.fingerprint);
    if (!result.ok) {
      if (result.reason === "unknown_group") {
        return respondError(c, 404, "not_found", { module: "council.restore-gaps", detail: { groupId } });
      }
      if (result.reason === "invalid_input") {
        return respondError(c, 400, "bad_request", {
          module: "council.restore-gaps",
          detail: { reason: "file is not a review file name or fingerprint is malformed" },
        });
      }
      return respondError(c, 500, "internal_error", { module: "council.restore-gaps", detail: { reason: "not persisted" } });
    }
    return c.json(result);
  });

  // ─── Council Mode — REST bootstrap of group records ──────────────────────
  //
  // Closes `docs/history/BUG-council-mode-group-rest-bootstrap-gap.md` (PR #68). The
  // browser's `groupBySessionId` map is populated EXCLUSIVELY by the live
  // `group:created` push, so a tab reloading after pair creation lands
  // without the Sidebar ☼/☽ glyph + role suffix and without ObserverPanel
  // pair context.
  //
  // This route snapshots every live group the orchestrator's coordinator
  // currently tracks, in the same wire shape (via `buildBrowserGroupRecord`)
  // that the live push uses. Archived groups are filtered server-side
  // (visibility policy at the orchestrator boundary). Empty array when no
  // Council Mode pairs are alive — a legitimate state at server cold-start.
  //
  // Symmetric to `GET /api/groups/:groupId/findings` above (PR #61's
  // ObserverPanel bootstrap), which solved the same class of problem for
  // findings.
  api.get("/groups", (c) => {
    const groups = orchestrator.getAllGroupsForBootstrap();
    return c.json({ groups });
  });

  api.get("/sessions", (c) => {
    const sessions = launcher.listSessions();
    const names = sessionNames.getAllNames();
    const bridgeStates = wsBridge.getAllSessions();
    const bridgeMap = new Map(bridgeStates.map((s) => [s.session_id, s]));
    const enriched = sessions.map((s) => {
      const bridge = bridgeMap.get(s.sessionId);
      // Runtime reachability wins over a stale launcher snapshot. A session
      // whose backend adapter is live but whose launcher record still reads
      // `starting` (adapter attached before the snapshot caught up, e.g. a
      // Codex app-server whose proxy re-handshook after a Bun restart) must
      // report `connected` here — otherwise the composer stays disabled and
      // the user is forced to hit Reconnect by hand. Only upgrade `starting`;
      // never resurrect an `exited` record.
      const state =
        s.state === "starting" && wsBridge.hasConnectedBackend(s.sessionId)
          ? "connected"
          : s.state;
      return {
        ...s,
        state,
        // Bridge state is the source of truth for runtime cwd updates
        // (notably containerized sessions mapped back to host paths).
        cwd: bridge?.cwd || s.cwd,
        name: names[s.sessionId] ?? s.name,
        gitBranch: bridge?.git_branch || "",
        gitAhead: bridge?.git_ahead || 0,
        gitBehind: bridge?.git_behind || 0,
        totalLinesAdded: bridge?.total_lines_added || 0,
        totalLinesRemoved: bridge?.total_lines_removed || 0,
        worktree: toSessionWorktree(orchestrator.getSessionWorktree?.(s.sessionId) ?? null),
      };
    });
    return c.json(enriched);
  });

  // Preview for the New Session form: would `isolation: "auto"` create a
  // dedicated worktree for this cwd (another live session in the same tree)?
  api.get("/sessions/isolation-preview", (c) => {
    const cwd = c.req.query("cwd");
    if (!cwd) return c.json({ error: "cwd required" }, 400);
    return c.json(orchestrator.previewIsolation(cwd));
  });

  api.get("/sessions/:id", (c) => {
    const id = c.req.param("id");
    const session = launcher.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json(session);
  });

  // Continue-in-new-session: extracts a text-only handoff from the prior
  // session's messageHistory (stripping images), writes it as a file in the
  // workspace, and spawns a fresh session in the same cwd — a new Council
  // pair (same pairing and models) when the source was a pair half. The
  // browser receives the new sessionId + the handoff filename + a draft
  // pickup prompt so it can switch and pre-populate the composer.
  //
  // Why a server endpoint (vs client-side): the messageHistory on disk
  // contains base64 image payloads we deliberately do NOT want to round-trip
  // through the browser — that's exactly the data we're recovering from.
  // Server reads in-memory state and produces a stripped artifact in one hop.
  /**
   * Both halves of the Council pair `session` belongs to, from the launcher's
   * persisted records (works for a dead pair). Null when the session is solo,
   * a half is missing, or the backend combo is not a supported pairing.
   */
  function findCouncilPairForHandoff(session: SdkSessionInfo): {
    sessionGroupId: string;
    pairing: "claude+claude" | "claude+codex";
    primary: SdkSessionInfo;
    observer: SdkSessionInfo;
  } | null {
    const sessionGroupId = session.sessionGroupId;
    if (!sessionGroupId) return null;
    const halves = launcher.listSessions().filter((s) => s.sessionGroupId === sessionGroupId);
    const primary = halves.find((s) => s.sessionGroupRole === "orchestrator");
    const observer = halves.find((s) => s.sessionGroupRole === "observer");
    if (!primary || !observer) {
      log.warn("routes", "handoff: council pair incomplete, continuing solo", {
        event: "handoff.pair_incomplete",
        sessionGroupId,
        sessionId: session.sessionId,
      });
      return null;
    }
    const pairing = `${primary.backendType ?? "claude"}+${observer.backendType ?? "claude"}`;
    if (pairing !== "claude+claude" && pairing !== "claude+codex") {
      log.warn("routes", "handoff: unsupported pairing, continuing solo", {
        event: "handoff.pair_unsupported",
        sessionGroupId,
        sessionId: session.sessionId,
        pairing,
      });
      return null;
    }
    return { sessionGroupId, pairing, primary, observer };
  }

  api.post("/sessions/:id/continue-in-new", async (c) => {
    const id = c.req.param("id");
    const launcherSession = launcher.getSession(id);
    if (!launcherSession) return c.json({ error: "Session not found" }, 404);

    const bridgeSession = wsBridge.getSession(id);
    if (!bridgeSession) return c.json({ error: "Session state not loaded" }, 409);

    const cwd = bridgeSession.state.cwd || launcherSession.cwd;
    if (!cwd) return c.json({ error: "Session has no cwd — cannot write handoff" }, 422);

    const reasonRaw = await c.req.json().catch(() => ({}));
    const reason = typeof reasonRaw?.reason === "string" ? reasonRaw.reason : undefined;

    // A Council pair continues as a pair: find both halves from the launcher's
    // persisted records (not the live group map — the overflow case is often a
    // dead pair). Missing half or an unsupported backend combo → solo below.
    const pair = findCouncilPairForHandoff(launcherSession);

    // The pair's work lives in the orchestrator's transcript, so the brief is
    // built from it even when the button was pressed on the observer half.
    const briefSessionId = pair ? pair.primary.sessionId : id;
    const briefBridge = pair ? (wsBridge.getSession(briefSessionId) ?? bridgeSession) : bridgeSession;

    // Context-overflow handoff: the advisory recorded on the state carries
    // the transcript size the reason line / pickup draft quote ("> N MB").
    const contextBytes = briefBridge.state.context_advisory?.milestoneBytes
      ?? bridgeSession.state.context_advisory?.milestoneBytes;
    const { markdown, meta } = extractHandoff({
      sessionId: briefSessionId,
      messageHistory: briefBridge.messageHistory,
      cwd,
      backend: briefBridge.backendType,
      reason,
      contextBytes,
    });

    // Filename comes from the ONE contract in handoff-files.ts (dot-prefix:
    // hidden from casual `ls`; second-resolution timestamp). The timestamp
    // alone does NOT prevent a collision — two handoffs in the same second
    // (double-click, two tabs) would silently overwrite each other — so the
    // write is exclusive (`wx`) and on EEXIST retries with the next second.
    let filename = "";
    let handoffPath = "";
    let written = false;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3 && !written; attempt++) {
      filename = buildHandoffFilename(new Date(Date.now() + attempt * 1000));
      handoffPath = join(cwd, filename);
      try {
        // 0o600: the brief is transcript text; on a shared host other users
        // must not read it (review 2026-10-17, hunt). Same-user agents still can.
        writeFileSync(handoffPath, markdown, { encoding: "utf8", mode: 0o600, flag: "wx" });
        written = true;
      } catch (err) {
        lastErr = err;
        if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") break;
      }
    }
    if (!written) {
      // Detail (absolute path, errno) goes to the log, not to the browser.
      log.error("routes", "Failed to write handoff file", { event: "handoff.write_failed", sessionId: id, cwd, err: String(lastErr) });
      return c.json({ error: "Cannot write the handoff file into the session workspace" }, 500);
    }

    // Spawn what the user had: a Council pair with the same pairing and the
    // same model on each half, or a solo session on the same backend/model,
    // in the same cwd. The new orchestrator (or the solo session) is the one
    // the browser switches to and pre-fills.
    let newSessionId: string;
    let newSessionGroupId: string | undefined;
    if (pair) {
      const groupResult = await orchestrator.createCouncilGroup({
        pairing: pair.pairing,
        base: { cwd, ...(pair.primary.model ? { model: pair.primary.model } : {}) },
        ...(pair.observer.model ? { observerModel: pair.observer.model } : {}),
      });
      if (!groupResult.ok) {
        return c.json({ error: `Handoff written but council pair create failed: ${groupResult.error}` }, groupResult.status as any);
      }
      // Keep the old pair's own second-opinion choice (a global default needs no copy).
      const secondReviewer = orchestrator.getGroupSecondReviewer(pair.sessionGroupId);
      if (secondReviewer.ok && secondReviewer.source === "group") {
        applyCreateSecondReviewer(groupResult.sessionGroupId, secondReviewer.config);
      }
      newSessionId = groupResult.primary.sessionId;
      newSessionGroupId = groupResult.sessionGroupId;
    } else {
      const createResult = await orchestrator.createSession({
        cwd,
        ...(launcherSession.backendType ? { backend: launcherSession.backendType } : {}),
        ...(launcherSession.model ? { model: launcherSession.model } : {}),
      });
      if (!createResult.ok) {
        return c.json({ error: `Handoff written but session create failed: ${createResult.error}` }, createResult.status as any);
      }
      newSessionId = createResult.session.sessionId;
    }

    // Housekeeping AFTER the spawn succeeded (a failed handoff deletes
    // nothing) and outside the response path: pruneHandoffFiles never throws
    // and only ever touches endpoint-format regular files directly in cwd,
    // keeping the newest 3 and anything younger than 7 days (see
    // handoff-files.ts for the exact allow-list and policy).
    try {
      pruneHandoffFiles({ cwd, sessionId: id, keep: filename });
    } catch (err) {
      log.warn("routes", "handoff prune threw unexpectedly", {
        event: "handoff.prune_failed",
        sessionId: id,
        cwd,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    // No explicit reason (sidebar menu) + an image-limit error in history →
    // keep the image-limit wording that flow was built for.
    const draft = buildPickupDraft(filename, reason ?? (meta.hasImageError ? "image_limit" : undefined), { contextBytes });
    // Held on the new session's state too: the browser's in-memory copy is
    // lost on a reload (e.g. a service-worker update right after navigation),
    // which left a new pair idle with an empty composer.
    wsBridge.setPickupDraft(newSessionId, draft, pair ? pair.primary.backendType : launcherSession.backendType);

    return c.json({
      newSessionId,
      ...(newSessionGroupId ? { sessionGroupId: newSessionGroupId } : {}),
      handoffPath,
      handoffFilename: filename,
      handoffMeta: meta,
      draft,
    });
  });

  api.get("/claude/sessions/discover", (c) => {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const sessions = discoverClaudeSessions({ limit });
    return c.json({ sessions });
  });

  api.get("/claude/sessions/:id/history", (c) => {
    const sessionId = c.req.param("id");
    const limitRaw = c.req.query("limit");
    const cursorRaw = c.req.query("cursor");
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const cursor = cursorRaw !== undefined ? Number(cursorRaw) : undefined;

    const page = getClaudeSessionHistoryPage({
      sessionId,
      limit,
      cursor,
    });
    if (!page) {
      return c.json({ error: "Claude session history not found" }, 404);
    }
    return c.json(page);
  });

  api.post("/sessions/:id/editor/start", async (c) => {
    const id = c.req.param("id");
    const session = launcher.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);

    // For container sessions, try code-server inside the container first.
    // If unavailable, fall through to host code-server with the host-mapped cwd.
    let hostFallbackCwd = session.cwd;

    if (session.containerId) {
      const container = containerManager.getContainer(id);
      const hasContainerCodeServer = container
        && containerManager.hasBinaryInContainer(container.containerId, "code-server");

      if (container && hasContainerCodeServer) {
        const editorPathSuffix = `?folder=${encodeURIComponent("/workspace")}`;
        const portMapping = container.portMappings.find(
          (p) => p.containerPort === VSCODE_EDITOR_CONTAINER_PORT,
        );
        if (!portMapping) {
          return c.json({
            available: false,
            installed: true,
            mode: "container",
            message: "Container editor port is missing. Start a new session to enable the VS Code editor.",
          });
        }

        try {
          const alive = containerManager.isContainerAlive(container.containerId);
          if (alive === "stopped") {
            containerManager.startContainer(container.containerId);
          } else if (alive === "missing") {
            return c.json({
              available: false,
              installed: true,
              mode: "container",
              message: "Session container no longer exists. Start a new session to use the editor.",
            });
          }

          const startCmd = [
            `if ! pgrep -f ${shellEscapeArg(`code-server.*--bind-addr 0.0.0.0:${VSCODE_EDITOR_CONTAINER_PORT}`)} >/dev/null 2>&1; then`,
            `nohup code-server --auth none --disable-telemetry --bind-addr 0.0.0.0:${VSCODE_EDITOR_CONTAINER_PORT} /workspace >/tmp/companion-code-server.log 2>&1 &`,
            "fi",
          ].join(" ");
          containerManager.execInContainer(container.containerId, ["sh", "-lc", startCmd], 10_000);

          // Wait for code-server to be ready (up to 5s)
          const containerEditorUrl = `http://localhost:${portMapping.hostPort}${editorPathSuffix}`;
          for (let i = 0; i < 25; i++) {
            try {
              const res = await fetch(`http://127.0.0.1:${portMapping.hostPort}/healthz`);
              if (res.ok || res.status === 302 || res.status === 200) break;
            } catch {
              // not ready yet
            }
            await new Promise((r) => setTimeout(r, 200));
          }

          return c.json({
            available: true,
            installed: true,
            mode: "container",
            url: containerEditorUrl,
          });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          return c.json({
            available: false,
            installed: true,
            mode: "container",
            message: `Failed to start VS Code editor in container: ${message}`,
          });
        }
      }

      // Container doesn't have code-server — fall through to host code-server
      // using the host-mapped workspace path
      if (container) {
        hostFallbackCwd = container.hostCwd;
      }
    }

    const hostCodeServer = resolveBinary("code-server");
    if (!hostCodeServer) {
      return c.json({
        available: false,
        installed: false,
        mode: "host",
        message: "VS Code editor is not installed. Install it with: brew install code-server",
      });
    }

    const editorPathSuffix = `?folder=${encodeURIComponent(hostFallbackCwd)}`;

    try {
      const logFile = join(COMPANION_HOME, "code-server-host.log");
      const startCmd = [
        `if ! pgrep -f ${shellEscapeArg(`code-server.*--bind-addr 127.0.0.1:${VSCODE_EDITOR_HOST_PORT}`)} >/dev/null 2>&1; then`,
        `nohup ${shellEscapeArg(hostCodeServer)} --auth none --disable-telemetry --bind-addr 127.0.0.1:${VSCODE_EDITOR_HOST_PORT} ${shellEscapeArg(hostFallbackCwd)} >> ${shellEscapeArg(logFile)} 2>&1 &`,
        "fi",
      ].join(" ");
      const startHostCmd = `mkdir -p ${shellEscapeArg(COMPANION_HOME)} && ${startCmd}`;
      execSync(startHostCmd, { encoding: "utf-8", timeout: 10_000 });

      // Wait for code-server to be ready (up to 5s)
      const editorUrl = `http://localhost:${VSCODE_EDITOR_HOST_PORT}${editorPathSuffix}`;
      for (let i = 0; i < 25; i++) {
        try {
          const res = await fetch(`http://127.0.0.1:${VSCODE_EDITOR_HOST_PORT}/healthz`);
          if (res.ok || res.status === 302 || res.status === 200) break;
        } catch {
          // not ready yet
        }
        await new Promise((r) => setTimeout(r, 200));
      }

      return c.json({
        available: true,
        installed: true,
        mode: "host",
        url: editorUrl,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return c.json({
        available: false,
        installed: true,
        mode: "host",
        message: `Failed to start VS Code editor: ${message}`,
      });
    }
  });

  // ── Browser preview ──────────────────────────────────────────────────────

  api.post("/sessions/:id/browser/start", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({} as { url?: string }));
    const session = launcher.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);

    if (!session.containerId) {
      return c.json({
        available: true,
        mode: "host" as const,
      });
    }

    const container = containerManager.getContainer(id);
    if (!container) {
      return c.json({
        available: false,
        mode: "container" as const,
        message: "Container not found for this session.",
      });
    }

    const alive = containerManager.isContainerAlive(container.containerId);
    if (alive === "stopped") {
      containerManager.startContainer(container.containerId);
    } else if (alive === "missing") {
      return c.json({
        available: false,
        mode: "container" as const,
        message: "Session container no longer exists.",
      });
    }

    const portMapping = container.portMappings.find(
      (p) => p.containerPort === NOVNC_CONTAINER_PORT,
    );
    if (!portMapping) {
      return c.json({
        available: false,
        mode: "container" as const,
        message: "Browser preview port not mapped. Start a new session to enable browser preview.",
      });
    }

    const hasXvfb = containerManager.hasBinaryInContainer(container.containerId, "Xvfb");
    const hasWebsockify = containerManager.hasBinaryInContainer(container.containerId, "websockify");
    if (!hasXvfb || !hasWebsockify) {
      return c.json({
        available: false,
        mode: "container" as const,
        message: "Browser preview requires Xvfb and noVNC in the container image. Rebuild with the latest aura-companion-sandbox image.",
      });
    }

    try {
      // Start display stack (idempotent — guarded by pgrep)
      const startScript = [
        "export DISPLAY=:99",
        'if ! pgrep -f "Xvfb :99" >/dev/null 2>&1; then',
        "  Xvfb :99 -screen 0 1280x720x24 -ac -nolisten tcp &",
        "  sleep 0.5",
        "  fluxbox -display :99 &>/dev/null &",
        "  sleep 0.3",
        "  x11vnc -display :99 -forever -shared -nopw -rfbport 5900 -noxdamage -wait 20 &>/dev/null &",
        "  sleep 0.3",
        "  websockify --web /usr/share/novnc/ 6080 localhost:5900 &>/dev/null &",
        "  sleep 1.0",
        "fi",
      ].join("\n");

      await containerManager.execInContainerAsync(
        container.containerId,
        ["sh", "-c", startScript],
        { timeout: 15_000 },
      );

      // Optionally launch Chromium to a URL (validate scheme if provided)
      let targetUrl = "about:blank";
      if (body.url && typeof body.url === "string") {
        try {
          const parsed = new URL(body.url);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return c.json({
              available: false,
              mode: "container" as const,
              message: "Only http:// and https:// URLs are allowed.",
            });
          }
          targetUrl = body.url;
        } catch {
          return c.json({
            available: false,
            mode: "container" as const,
            message: "Invalid URL provided.",
          });
        }
      }
      const launchChrome = [
        "export DISPLAY=:99",
        'if ! pgrep -f "chromium.*--user-data-dir=/tmp/companion-chrome" >/dev/null 2>&1; then',
        `  nohup chromium --no-sandbox --disable-gpu --disable-dev-shm-usage --user-data-dir=/tmp/companion-chrome --window-size=1280,720 --window-position=0,0 ${shellEscapeArg(targetUrl)} &>/dev/null &`,
        "fi",
      ].join("\n");

      await containerManager.execInContainerAsync(
        container.containerId,
        ["sh", "-c", launchChrome],
        { timeout: 10_000 },
      );

      // Wait for noVNC to be ready (up to 10s)
      let noVncReady = false;
      for (let i = 0; i < 50; i++) {
        try {
          const res = await fetch(`http://127.0.0.1:${portMapping.hostPort}/`);
          if (res.ok || res.status === 200) {
            noVncReady = true;
            break;
          }
        } catch {
          // not ready yet
        }
        await new Promise((r) => setTimeout(r, 200));
      }

      if (!noVncReady) {
        return c.json({
          available: false,
          mode: "container" as const,
          message: "Browser preview timed out waiting for noVNC to start.",
        });
      }

      const proxyBase = `/api/sessions/${encodeURIComponent(id)}/browser/proxy`;
      const noVncUrl = `${proxyBase}/vnc.html?autoconnect=true&resize=scale&path=ws/novnc/${encodeURIComponent(id)}`;

      return c.json({
        available: true,
        mode: "container" as const,
        url: noVncUrl,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return c.json({
        available: false,
        mode: "container" as const,
        message: `Failed to start browser preview: ${message}`,
      });
    }
  });

  api.post("/sessions/:id/browser/navigate", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({} as { url?: string }));
    const session = launcher.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!session.containerId) return c.json({ error: "Not a container session" }, 400);

    const url = body.url;
    if (!url || typeof url !== "string") return c.json({ error: "url is required" }, 400);

    // Validate URL scheme — only allow http/https to prevent file:// access
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return c.json({ error: "Only http:// and https:// URLs are allowed" }, 400);
      }
    } catch {
      return c.json({ error: "Invalid URL" }, 400);
    }

    const container = containerManager.getContainer(id);
    if (!container) return c.json({ error: "Container not found" }, 404);

    try {
      // Use xdotool to send the URL to the existing Chromium window's address bar
      // instead of spawning a new Chromium process each time
      const navScript = [
        "export DISPLAY=:99",
        // Focus the Chromium window and navigate via keyboard shortcut
        'xdotool search --onlyvisible --name "Chromium" windowactivate --sync key --clearmodifiers ctrl+l',
        "sleep 0.1",
        `xdotool type --clearmodifiers ${shellEscapeArg(url)}`,
        "xdotool key --clearmodifiers Return",
      ].join(" && ");
      await containerManager.execInContainerAsync(
        container.containerId,
        ["sh", "-c", navScript],
        { timeout: 10_000 },
      );
      return c.json({ ok: true, url });
    } catch {
      return c.json({ error: "Navigation failed" }, 500);
    }
  });

  // HTTP proxy for noVNC static files — serves through the companion's port
  api.get("/sessions/:id/browser/proxy/*", async (c) => {
    const id = c.req.param("id");
    const session = launcher.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!session.containerId) return c.json({ error: "Not a container session" }, 400);

    const container = containerManager.getContainer(id);
    if (!container) return c.json({ error: "Container not found" }, 404);

    const portMapping = container.portMappings.find(
      (p) => p.containerPort === NOVNC_CONTAINER_PORT,
    );
    if (!portMapping) return c.json({ error: "Browser preview port not mapped" }, 400);

    // Extract the wildcard path after /browser/proxy/
    const fullPath = c.req.path;
    const proxyPrefix = `/api/sessions/${id}/browser/proxy/`;
    const subPath = fullPath.startsWith(proxyPrefix) ? fullPath.slice(proxyPrefix.length) : "";

    // Block path traversal (defense-in-depth)
    if (subPath.includes("..")) {
      return c.json({ error: "Invalid path" }, 400);
    }

    const queryString = new URL(c.req.url).search;

    try {
      const targetUrl = `http://127.0.0.1:${portMapping.hostPort}/${subPath}${queryString}`;
      const upstream = await fetch(targetUrl);
      const headers = new Headers();
      const ct = upstream.headers.get("content-type");
      if (ct) headers.set("Content-Type", ct);
      const cl = upstream.headers.get("content-length");
      if (cl) headers.set("Content-Length", cl);
      return new Response(upstream.body, {
        status: upstream.status,
        headers,
      });
    } catch {
      return c.json({ error: "Proxy failed: upstream unreachable" }, 502);
    }
  });


  // HTTP proxy for host browser preview — proxies localhost requests through the companion’s port
  const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer"]);
  api.all("/sessions/:id/browser/host-proxy/:port/*", async (c) => {
    const id = c.req.param("id");
    const session = launcher.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);

    const portStr = c.req.param("port");
    const portNum = parseInt(portStr, 10);
    if (isNaN(portNum) || portNum < 1 || portNum > 65535) {
      return c.json({ error: "Invalid port" }, 400);
    }

    // Block well-known sensitive service ports to limit SSRF surface area
    const BLOCKED_PORTS = new Set([22, 23, 25, 110, 143, 3306, 5432, 6379, 27017, 11211]);
    const serverPort = port || (process.env.NODE_ENV === "production" ? 3456 : 3457);
    if (portNum === serverPort || BLOCKED_PORTS.has(portNum)) {
      return c.json({ error: "Port not allowed" }, 400);
    }

    // Reconstruct path from wildcard — only take path, query comes separately
    const fullPath = c.req.path;
    const proxyPrefix = `/api/sessions/${id}/browser/host-proxy/${portNum}/`;
    const subPath = fullPath.startsWith(proxyPrefix) ? fullPath.slice(proxyPrefix.length) : "";

    // Block path traversal (Hono decodes %2e%2e before c.req.path)
    if (subPath.includes("..")) {
      return c.json({ error: "Invalid path" }, 400);
    }

    const queryString = new URL(c.req.url).search;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const targetUrl = `http://127.0.0.1:${portNum}/${subPath}${queryString}`;
      const upstream = await fetch(targetUrl, {
        method: c.req.method,
        headers: { "accept": c.req.header("accept") || "*/*" },
        body: ["GET", "HEAD"].includes(c.req.method) ? undefined : c.req.raw.body,
        redirect: "follow",
        signal: controller.signal,
      });
      clearTimeout(timeout);
      // Forward response headers, stripping hop-by-hop headers
      const headers = new Headers();
      upstream.headers.forEach((value, key) => {
        if (!HOP_BY_HOP.has(key.toLowerCase())) {
          headers.set(key, value);
        }
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers,
      });
    } catch {
      clearTimeout(timeout);
      return c.json({ error: "Proxy failed: upstream unreachable" }, 502);
    }
  });

    api.patch("/sessions/:id/name", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.name !== "string" || !body.name.trim()) {
      return c.json({ error: "name is required" }, 400);
    }
    const session = launcher.getSession(id);
    if (!session) return c.json({ error: "Session not found" }, 404);
    sessionNames.setName(id, body.name.trim());
    wsBridge.broadcastNameUpdate(id, body.name.trim());
    return c.json({ ok: true, name: body.name.trim() });
  });

  api.post("/sessions/:id/kill", async (c) => {
    const id = c.req.param("id");
    const result = await orchestrator.killSession(id);
    if (!result.ok) return c.json({ error: "Session not found or already exited" }, 404);
    return c.json({ ok: true });
  });

  // Usage-limit auto-resume: inspect / cancel the pending one-shot resume
  // (the in-session banner's "Отменить" button).
  api.get("/sessions/:id/auto-resume", (c) => {
    const schedule = orchestrator.getAutoResume(c.req.param("id"));
    return c.json({ autoResume: schedule ?? null });
  });

  api.delete("/sessions/:id/auto-resume", (c) => {
    const cancelled = orchestrator.cancelAutoResume(c.req.param("id"), "user_cancel");
    return c.json({ ok: true, cancelled });
  });

  api.post("/sessions/:id/relaunch", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({})) as { model?: unknown };
    const result = await orchestrator.relaunchSession(id, {
      model: typeof body.model === "string" ? body.model : undefined,
    });
    if (!result.ok) {
      const status = result.error?.includes("not found") || result.error?.includes("Session not found") ? 404 : 503;
      return c.json({ error: result.error || "Relaunch failed" }, status);
    }
    return c.json({ ok: true });
  });

  // Kill a background process spawned by a session
  api.post("/sessions/:id/processes/:taskId/kill", async (c) => {
    const sessionId = c.req.param("id");
    const taskId = c.req.param("taskId");

    // Validate taskId to prevent command injection (hex string from Claude Code)
    if (!/^[a-f0-9]+$/i.test(taskId)) {
      return c.json({ error: "Invalid task ID format" }, 400);
    }

    const session = launcher.getSession(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!session.pid) return c.json({ error: "Session PID unknown" }, 503);

    try {
      const { execFileSync } = await import("node:child_process");
      // The taskId appears in the output file path of the background process,
      // so pkill -f matches it reliably.
      // Use execFileSync (array form) to avoid shell injection — taskId is passed
      // as an argument, never interpolated into a shell string.
      if (session.containerId) {
        containerManager.execInContainer(
          session.containerId,
          ["pkill", "-f", taskId],
          5_000,
        );
      } else {
        try {
          execFileSync("pkill", ["-f", taskId], {
            timeout: 5_000,
            encoding: "utf-8",
          });
        } catch {
          // pkill returns non-zero when no processes matched — that's fine
        }
      }
      return c.json({ ok: true, taskId });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return c.json({ error: `Kill failed: ${msg}` }, 500);
    }
  });

  // Kill all background processes for a session
  api.post("/sessions/:id/processes/kill-all", async (c) => {
    const sessionId = c.req.param("id");
    const body = await c.req.json().catch(() => ({} as { taskIds?: string[] }));
    const taskIds = Array.isArray(body.taskIds) ? body.taskIds : [];

    const session = launcher.getSession(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!session.pid) return c.json({ error: "Session PID unknown" }, 503);

    const results: { taskId: string; ok: boolean; error?: string }[] = [];
    const { execSync } = await import("node:child_process");

    for (const taskId of taskIds) {
      if (!/^[a-f0-9]+$/i.test(taskId)) {
        results.push({ taskId, ok: false, error: "Invalid task ID" });
        continue;
      }
      try {
        if (session.containerId) {
          containerManager.execInContainer(
            session.containerId,
            ["sh", "-c", `pkill -f ${shellEscapeArg(taskId)} 2>/dev/null; true`],
            5_000,
          );
        } else {
          execSync(`pkill -f ${shellEscapeArg(taskId)} 2>/dev/null; true`, {
            timeout: 5_000,
            encoding: "utf-8",
          });
        }
        results.push({ taskId, ok: true });
      } catch (e) {
        results.push({ taskId, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    return c.json({ ok: true, results });
  });

  // Scan for dev-related processes listening on TCP ports
  const DEV_COMMANDS = new Set([
    "node", "bun", "deno", "ts-node", "tsx",
    "python", "python3", "uvicorn", "gunicorn", "flask",
    "ruby", "rails", "puma",
    "go", "air",
    "java", "gradle", "mvn",
    "cargo",
    "php", "php-fpm",
    "dotnet",
    "vite", "next", "nuxt", "remix", "astro",
    "webpack", "esbuild", "rollup", "parcel",
    "tsc",
  ]);
  // System/IDE processes to exclude even if they listen on a port
  const EXCLUDE_COMMANDS = new Set([
    "launchd", "mDNSResponder", "rapportd", "systemd",
    "sshd", "cupsd", "httpd", "nginx", "postgres", "mysqld",
    "Cursor", "Code", "Electron", "WindowServer", "BetterDisplay",
    "com.docker", "Docker", "docker-proxy", "vpnkit",
    "Dropbox", "Creative Cloud", "zoom.us",
    "ControlCenter", "Finder", "loginwindow", "SystemUIServer",
  ]);

  function parseLsofCwd(raw: string): string | undefined {
    // `lsof -Fn` emits records like:
    // p1234\nfcwd\nn/Users/me/project\n
    const match = raw.match(/^n(.+)$/m);
    const cwd = match?.[1]?.trim();
    return cwd || undefined;
  }

  function parsePsStartTime(raw: string): number | undefined {
    const text = raw.trim();
    if (!text) return undefined;
    const ts = Date.parse(text);
    if (!Number.isFinite(ts)) return undefined;
    return ts;
  }

  /**
   * Enumerate the session's dev-related processes that are LISTENing on a TCP
   * port, keyed by pid. Single source of truth shared by the GET listing and
   * the kill guard.
   *
   * Council review 2026-09-11 P3-5 / P3-7 (Hunt + Fowler): the kill endpoint
   * must only ever terminate a pid this scan actually attributes to the
   * session — never an arbitrary caller-supplied pid. Extracting the scan
   * here means the "what pids belong to this session" set the GET handler
   * shows and the set the kill handler enforces can never drift apart.
   */
  function scanSessionDevProcesses(
    session: { containerId?: string | null },
  ): Map<number, { command: string; ports: Set<number> }> {
    let raw: string;
    if (session.containerId) {
      raw = containerManager.execInContainer(
        session.containerId,
        ["sh", "-c", "lsof -iTCP -sTCP:LISTEN -P -n 2>/dev/null || ss -tlnp 2>/dev/null || true"],
        5_000,
      );
    } else {
      raw = execSync("lsof -iTCP -sTCP:LISTEN -P -n 2>/dev/null || true", {
        timeout: 5_000,
        encoding: "utf-8",
      });
    }

    // Parse lsof output: COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME
    const lines = raw.trim().split("\n").slice(1); // skip header
    const pidMap = new Map<number, { command: string; ports: Set<number> }>();

    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 9) continue;
      const command = parts[0];
      const pid = parseInt(parts[1], 10);
      if (isNaN(pid)) continue;
      if (EXCLUDE_COMMANDS.has(command)) continue;

      // Keep only dev-server commands (exact name, lower-cased, or prefix).
      // Applied here so both consumers agree on the dev-process set.
      const lowerCmd = command.toLowerCase();
      const isDev = DEV_COMMANDS.has(lowerCmd)
        || DEV_COMMANDS.has(command)
        || [...DEV_COMMANDS].some((d) => lowerCmd.startsWith(d));
      if (!isDev) continue;

      // macOS lsof NAME ends like `TCP *:3000 (LISTEN)`, so the final token is
      // often `(LISTEN)` rather than the address. Parse from the full line.
      const portMatch = line.match(/:(\d+)\s+\(LISTEN\)\s*$/) ?? line.match(/:(\d+)\s*$/);
      if (!portMatch) continue;
      const port = parseInt(portMatch[1], 10);

      const existing = pidMap.get(pid);
      if (existing) {
        existing.ports.add(port);
      } else {
        pidMap.set(pid, { command, ports: new Set([port]) });
      }
    }
    return pidMap;
  }

  api.get("/sessions/:id/processes/system", async (c) => {
    const sessionId = c.req.param("id");
    const session = launcher.getSession(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);

    try {
      const pidMap = scanSessionDevProcesses(session);

      // Get full command line for each PID
      const processes: {
        pid: number;
        command: string;
        fullCommand: string;
        ports: number[];
        cwd?: string;
        startedAt?: number;
      }[] = [];

      for (const [pid, info] of pidMap) {
        // `scanSessionDevProcesses` already filtered to dev commands.
        let fullCommand = info.command;
        let cwd: string | undefined;
        let startedAt: number | undefined;
        try {
          if (session.containerId) {
            fullCommand = containerManager.execInContainer(
              session.containerId,
              ["ps", "-p", String(pid), "-o", "args="],
              2_000,
            ).trim();
          } else {
            fullCommand = execSync(`ps -p ${pid} -o args= 2>/dev/null || true`, {
              timeout: 2_000,
              encoding: "utf-8",
            }).trim();
          }
        } catch {
          // Fall back to short command name
        }

        try {
          if (session.containerId) {
            const cwdRaw = containerManager.execInContainer(
              session.containerId,
              ["sh", "-c", `readlink /proc/${pid}/cwd 2>/dev/null || true`],
              2_000,
            ).trim();
            cwd = cwdRaw || undefined;
          } else {
            const cwdRaw = execSync(`lsof -a -p ${pid} -d cwd -Fn 2>/dev/null || true`, {
              timeout: 2_000,
              encoding: "utf-8",
            });
            cwd = parseLsofCwd(cwdRaw);
          }
        } catch {
          // Best-effort only
        }

        try {
          if (session.containerId) {
            const startRaw = containerManager.execInContainer(
              session.containerId,
              ["sh", "-c", `ps -p ${pid} -o lstart= 2>/dev/null || true`],
              2_000,
            );
            startedAt = parsePsStartTime(startRaw);
          } else {
            const startRaw = execSync(`ps -p ${pid} -o lstart= 2>/dev/null || true`, {
              timeout: 2_000,
              encoding: "utf-8",
            });
            startedAt = parsePsStartTime(startRaw);
          }
        } catch {
          // Best-effort only
        }

        processes.push({
          pid,
          command: info.command,
          fullCommand: fullCommand || info.command,
          ports: [...info.ports].sort((a, b) => a - b),
          cwd,
          startedAt,
        });
      }

      // Sort by port (lowest first)
      processes.sort((a, b) => (a.ports[0] || 0) - (b.ports[0] || 0));

      return c.json({ ok: true, processes });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return c.json({ error: `Scan failed: ${msg}` }, 500);
    }
  });

  // Kill a system process by PID
  api.post("/sessions/:id/processes/system/:pid/kill", async (c) => {
    const sessionId = c.req.param("id");
    const pidStr = c.req.param("pid");
    const pid = parseInt(pidStr, 10);

    if (isNaN(pid) || pid <= 0) {
      return c.json({ error: "Invalid PID" }, 400);
    }

    const session = launcher.getSession(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);

    // Safety: don't allow killing the Companion server or Claude CLI process itself
    if (pid === process.pid) {
      return c.json({ error: "Cannot kill the Companion server" }, 403);
    }
    if (session.pid === pid) {
      return c.json({ error: "Use the session kill endpoint to terminate Claude" }, 403);
    }

    // Council review 2026-09-11 P3-5 / P3-7: only permit killing a pid this
    // session actually surfaced as one of its own dev processes. Without this
    // the endpoint would SIGTERM ANY caller-supplied pid (arbitrary-process-kill
    // + orphan-reaper argv-ownership bypass). Re-enumerate and reject anything
    // outside that set. Fail CLOSED: if the ownership scan itself fails we
    // cannot prove the pid belongs to the session, so we refuse rather than
    // kill blind.
    let ownedPids: Set<number>;
    try {
      ownedPids = new Set(scanSessionDevProcesses(session).keys());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return c.json({ error: `Could not verify process ownership: ${msg}` }, 500);
    }
    if (!ownedPids.has(pid)) {
      return c.json(
        { error: "PID is not one of this session's dev processes" },
        403,
      );
    }

    try {
      if (session.containerId) {
        containerManager.execInContainer(
          session.containerId,
          ["kill", "-TERM", String(pid)],
          5_000,
        );
      } else {
        process.kill(pid, "SIGTERM");
      }
      return c.json({ ok: true, pid });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return c.json({ error: `Kill failed: ${msg}` }, 500);
    }
  });

  api.delete("/sessions/:id", async (c) => {
    const id = c.req.param("id");
    const result = await orchestrator.deleteSession(id);
    return c.json({ ok: true, worktree: result.worktree });
  });

  api.get("/sessions/:id/archive-info", async (c) => {
    const id = c.req.param("id");
    const linkedIssue = sessionLinearIssues.getLinearIssue(id);

    if (!linkedIssue) {
      return c.json({ hasLinkedIssue: false, issueNotDone: false });
    }

    const stateType = (linkedIssue.stateType || "").toLowerCase();
    const isDone = stateType === "completed" || stateType === "canceled" || stateType === "cancelled";

    if (isDone) {
      return c.json({
        hasLinkedIssue: true,
        issueNotDone: false,
        issue: {
          id: linkedIssue.id,
          identifier: linkedIssue.identifier,
          stateName: linkedIssue.stateName,
          stateType: linkedIssue.stateType,
          teamId: linkedIssue.teamId,
        },
      });
    }

    // Issue is not done — check if backlog state is available and if archive transition is configured
    const resolved = resolveApiKey(linkedIssue.connectionId);
    let hasBacklogState = false;
    if (resolved && linkedIssue.teamId) {
      const teams = await fetchLinearTeamStates(resolved.apiKey);
      const team = teams.find((t) => t.id === linkedIssue.teamId);
      if (team) {
        hasBacklogState = team.states.some((s) => s.type === "backlog");
      }
    }

    // Use connection-level archive settings if available, fall back to global settings
    const settings = getSettings();
    const conn = resolved && resolved.connectionId !== "legacy" ? getConnection(resolved.connectionId) : null;
    const archiveTransitionConfigured = conn
      ? conn.archiveTransition && !!conn.archiveTransitionStateId.trim()
      : settings.linearArchiveTransition && !!settings.linearArchiveTransitionStateId.trim();
    const archiveTransitionStateName = conn
      ? conn.archiveTransitionStateName || undefined
      : settings.linearArchiveTransitionStateName || undefined;

    return c.json({
      hasLinkedIssue: true,
      issueNotDone: true,
      issue: {
        id: linkedIssue.id,
        identifier: linkedIssue.identifier,
        stateName: linkedIssue.stateName,
        stateType: linkedIssue.stateType,
        teamId: linkedIssue.teamId,
      },
      hasBacklogState,
      archiveTransitionConfigured,
      archiveTransitionStateName,
    });
  });

  api.post("/sessions/:id/archive", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const result = await orchestrator.archiveSession(id, {
      force: body.force,
      linearTransition: body.linearTransition,
    });
    return c.json({ ok: true, worktree: result.worktree, linearTransition: result.linearTransition });
  });

  api.post("/sessions/:id/unarchive", (c) => {
    const id = c.req.param("id");
    orchestrator.unarchiveSession(id);
    return c.json({ ok: true });
  });

  // ─── Recording Management ──────────────────────────────────

  api.post("/sessions/:id/recording/start", (c) => {
    const id = c.req.param("id");
    if (!recorder) return c.json({ error: "Recording not available" }, 501);
    recorder.enableForSession(id);
    return c.json({ ok: true, recording: true });
  });

  api.post("/sessions/:id/recording/stop", (c) => {
    const id = c.req.param("id");
    if (!recorder) return c.json({ error: "Recording not available" }, 501);
    recorder.disableForSession(id);
    return c.json({ ok: true, recording: false });
  });

  api.get("/sessions/:id/recording/status", (c) => {
    const id = c.req.param("id");
    if (!recorder) return c.json({ recording: false, available: false });
    return c.json({
      recording: recorder.isRecording(id),
      available: true,
      ...recorder.getRecordingStatus(id),
    });
  });

  api.get("/recordings", (c) => {
    if (!recorder) return c.json({ recordings: [] });
    return c.json({ recordings: recorder.listRecordings() });
  });

  // ─── Available backends ─────────────────────────────────────

  api.get("/backends", async (c) => {
    const backends: Array<{
      id: string;
      name: string;
      available: boolean;
      authState?: AuthState;
      authMethod?: AuthMethod;
      councilObserverReviewAvailable?: boolean;
      councilObserverReviewReason?: string;
    }> = [];
    const claudeAvailable = resolveBinary("claude") !== null;
    const codexAvailable = resolveBinary("codex") !== null;
    const pairingCapability = await getCachedPairingCapability();
    const codexObserverReviewAvailable = pairingCapability.supported;
    const codexObserverReviewReason = pairingCapability.supported
      ? undefined
      : (pairingCapability.observer.reason ?? pairingCapability.primary.reason ?? "Mixed council pairing is unavailable.");

    // Local (no network) sign-in status per provider, so the New Session UI can
    // show "authorized ✓ / token expired / not signed in" before a session is
    // spawned. Only computed for a present binary — auth is moot when the CLI
    // isn't installed, and it saves the credential-file read.
    // Strangler fig (plan task 8): where the cached provider status knows better, it wins.
    const verified = getServiceAuthStatusCore().peek()?.providers;
    const claudeAuth = claudeAvailable ? projectBackendAuthState(verified?.claude, getClaudeAuthStatus()) : undefined;
    const codexAuth = codexAvailable ? projectBackendAuthState(verified?.codex, getCodexAuthStatus()) : undefined;

    backends.push({
      id: "claude",
      name: "Claude Code",
      available: claudeAvailable,
      ...(claudeAuth ? { authState: claudeAuth.authState, ...(claudeAuth.authMethod ? { authMethod: claudeAuth.authMethod } : {}) } : {}),
    });
    backends.push({
      id: "codex",
      name: "Codex",
      available: codexAvailable,
      ...(codexAuth ? { authState: codexAuth.authState, ...(codexAuth.authMethod ? { authMethod: codexAuth.authMethod } : {}) } : {}),
      councilObserverReviewAvailable: codexObserverReviewAvailable,
      ...(codexObserverReviewReason ? { councilObserverReviewReason: codexObserverReviewReason } : {}),
    });

    return c.json(backends);
  });

  api.get("/backends/:id/models", async (c) => {
    const backendId = c.req.param("id");

    if (backendId === "codex") {
      // Refresh stale/missing account data once/hour; failures keep the CLI-owned cache.
      await refreshCodexModels();
      // Read Codex model list from its local cache file
      const cachePath = join(homedir(), ".codex", "models_cache.json");
      if (!existsSync(cachePath)) {
        return c.json({ error: "Codex models cache not found. Run codex once to populate it." }, 404);
      }
      try {
        const raw = readFileSync(cachePath, "utf-8");
        const cache = JSON.parse(raw) as {
          models: Array<{
            slug: string;
            display_name?: string;
            description?: string;
            visibility?: string;
            priority?: number;
          }>;
        };
        // Only return visible models, sorted by priority
        const models = cache.models
          .filter((m) => m.visibility === "list")
          .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
          .map((m) => ({
            value: m.slug,
            label: m.display_name || m.slug,
            description: m.description || "",
          }));
        return c.json(enrichModelsWithRegistry("codex", models));
      } catch (e) {
        return c.json({ error: "Failed to parse Codex models cache" }, 500);
      }
    }

    if (backendId === "claude") {
      // Dynamic Claude model list via Anthropic /v1/models — mirror of
      // existing Codex pattern. PLAN-aura-dynamic-model-list Task 6.
      //
      // Outcome mapping (Backend R2 — server is the honest broker):
      //   ok                    → 200 (cache or fresh fetch)
      //   no-key                → 404 (EC-17 fail-CLOSED; frontend stays
      //                          on static fallback)
      //   upstream-auth         → 502 upstream_unauthorized (NOT 401 —
      //                          would trigger Aura's own re-auth flow)
      //   upstream-unavailable  → 502 upstream_unavailable (cache served
      //                          stale via orchestrator if any was
      //                          available; only land here on hard fail)
      //
      // Hunt R2: 502 body is a fixed enum — never upstream JSON, never
      // upstream status text, never the originating URL. Structured logs
      // for forensic triage are emitted INSIDE the cache module (Tasks 4/5).
      //
      // Hunt R4: this handler accepts NO query-string escape hatches
      // (`?refresh=1`, `?nocache=1`, `?force=1`). Cache TTL is server-owned;
      // refresh trigger lives at app-mount + Settings save (frontend).
      const settings = getSettings();
      // PR #91 burndown Task 1: thread Hono's request AbortSignal so
      // browser-cancelled REST calls coalesce with the cache module's
      // 5s timeout — closes the dead-on-arrival `resolveCoalescedSignal`
      // branch flagged by Council Review 2026-06-04-1826 P1 #2.
      const result = await getAnthropicModels(settings.anthropicApiKey, {
        parentSignal: c.req.raw.signal,
      });
      switch (result.kind) {
        case "ok":
          return c.json(enrichModelsWithRegistry("claude", result.models));
        case "no-key":
          return c.json({ error: "no_key_configured" }, 404);
        case "upstream-auth":
          return c.json({ error: "upstream_unauthorized" }, 502);
        case "upstream-unavailable":
          return c.json({ error: "upstream_unavailable" }, 502);
      }
    }

    // Unknown backendId — preserve prior contract (404 with frontend
    // defaults hint, matching the original Claude-branch shape).
    return c.json({ error: "Use frontend defaults for this backend" }, 404);
  });

  // ─── Containers ─────────────────────────────────────────────────

  api.get("/containers/status", (c) => {
    const available = containerManager.checkDocker();
    const version = available ? containerManager.getDockerVersion() : null;
    return c.json({ available, version });
  });

  api.get("/containers/images", (c) => {
    const images = containerManager.listImages();
    return c.json(images);
  });

  registerPortableHistoryRoutes(api, { sessionStore: portableSessionStore, launcher, bridge: wsBridge, orchestrator });
  api.post("/sessions/:id/ide", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!/^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? "")) return c.json({ error: "JSON required" }, 415);
    const id = c.req.param("id");
    const session = launcher.getSession(id);
    const adapter = wsBridge.getSession(id)?.backendAdapter;
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (session.containerId || session.sessionGroupRole === "observer") {
      return c.json({ error: "IDE requires a host workspace." }, 409);
    }
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
      (body.enabled !== undefined && typeof body.enabled !== "boolean")) return c.json({ error: "Invalid request" }, 400);
    const cwd = session.cwd;
    if (session.backendType === "codex") {
      if (body.enabled !== undefined) return c.json({ error: "Requires Claude Code" }, 409);
      return c.json({ cwd, status: "unsupported", editors: [] });
    }
    if (!(adapter instanceof ClaudeAdapter) || !adapter.isConnected()) {
      return c.json({ error: "IDE requires a live host Claude Code session." }, 409);
    }
    try {
      const [status, editors] = await Promise.all([
        body.enabled === undefined
          ? adapter.editorStatus().catch(() => "unconfirmed")
          : adapter.editorStatus(body.enabled),
        discoverEditors(cwd),
      ]);
      if (wsBridge.getSession(id)?.backendAdapter !== adapter) throw new Error();
      return c.json({ cwd, status, editors: [...new Set(editors.map(editor => editor.name))] });
    } catch {
      return c.json({ error: "Claude Code could not confirm IDE status. Refresh to retry." }, 409);
    }
  });

  registerFsRoutes(api);
  registerExplorerRoutes(api, (id) => launcher.getSession(id));
  registerLocalRoutes(api);
  registerAuthStatusRoutes(api, { statusCore: getServiceAuthStatusCore, doctor: getServiceDoctorRunner, signInFacts: serviceSignInFacts });
  // Sign-in from the UI / `aura-companion auth login` (phase 2b): own guard —
  // the Aura token is required even from localhost (D9), Origin + JSON-only.
  registerLoginRoutes(api, {
    attempts: getServiceLoginAttempts,
    ready: startServiceLoginRecovery,
    renewalSummary: (provider) => getCredentialRenewal()?.summary(provider) ?? null,
  }, MAX_CODE_SUBMISSIONS);
  registerEnvRoutes(api, { webDir: WEB_DIR });
  registerCouncilEconomyRoutes(api, { launcher });
  registerSandboxRoutes(api);

  registerPromptRoutes(api);
  registerSettingsRoutes(api);
  if (radar) registerRadarRoutes(api, radar.runner, radar.store);

  // ─── Tailscale ──────────────────────────────────────────────────────

  if (port !== undefined) registerTailscaleRoutes(api, port);

  // ─── Linear ────────────────────────────────────────────────────────

  registerLinearRoutes(api);
  registerLinearConnectionRoutes(api);
  registerLinearOAuthConnectionRoutes(api);

  registerGitRoutes(api, prPoller);
  registerSystemRoutes(api, {
    launcher,
    wsBridge,
    terminalManager,
  });
  // Guards-pack "Allow once" / "Dismiss" (Claude-only; guard-denial.ts).
  registerGuardRoutes(api, { wsBridge });

  registerSkillRoutes(api);
  registerCronRoutes(api, cronScheduler);
  registerAgentRoutes(api, agentExecutor);
  registerMetricsRoutes(api, { gaugeProvider: wsBridge });
  // Diagnostics page (plan Task 13) — behind the auth middleware above.
  if (diagnostics) registerDiagnosticsRoutes(api, diagnostics);

  // ─── Recording Hub (hidden feature: COMPANION_RECORDING_HUB=1) ──────
  if (isRecordingHubEnabled()) {
    registerHubRoutes(api, {
      wsBridge,
      recordingsDir: recorder?.getRecordingsDir() ?? "",
    });
  }

  return api;
}
