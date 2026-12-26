import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  existsSync,
  copyFileSync,
  cpSync,
  realpathSync,
  statSync,
  lstatSync,
  symlinkSync,
  unlinkSync,
  renameSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import type { Subprocess } from "bun";
import type { SessionStore } from "./session-store.js";
import type { BackendType } from "./session-types.js";
import type { RecorderManager } from "./recorder.js";
import { CodexAdapter, type CodexAdapterOptions } from "./codex-adapter.js";
import { captureCredentialGeneration, compareCredentialGeneration, statGeneration } from "./session-credential-generation.js";
import { locateCodexAuth } from "./auth-status/credential-locator.js";
import { recordCodexProviderEvidence } from "./auth-status/codex-provider-evidence.js";
import type { ClaudeAdapter } from "./claude-adapter.js";
import type { CliTransport } from "./cli-transport.js";
import { StdioCliTransport, pumpStdoutLines } from "./cli-transport.js";
import { trackSync } from "./event-loop-lag-monitor.js";
import { resolveBinary, getEnrichedPath } from "./path-resolver.js";
import { resolveObserverPromptForSpawn } from "./observer-prompt-spawn.js";
import { assertExhaustiveObserverPromptSource } from "./observer-prompt.js";
import { log } from "./logger.js";
import { verifyProcessIdentity, readProcessStartMs } from "./process-identity.js";
import { resolveJsonlPath } from "./silent-stdio-drift-detector.js";
// AURA-LOCAL — PLAN T7. Per-session runtime sidecar carrying spawn-time
// pid + processStartMs + argvSha256. Phase D upgrades the boot probe
// from Phase A's interim two-factor to three-factor and feeds the
// orphan-reaper's PID-reuse classification.
import {
  SIDECAR_SCHEMA_VERSION,
  argvSha256,
  readRuntimeSidecar,
  writeRuntimeSidecar,
  deleteRuntimeSidecar,
} from "./cli-runtime-sidecar.js";
import {
  OBSERVER_ALLOWED_TOOLS,
  OBSERVER_DISALLOWED_TOOLS,
  OBSERVER_PERMISSION_MODE,
} from "./observer-permissions.js";
import { containerManager } from "./container-manager.js";
import { companionBus } from "./event-bus.js";
import type { RelaunchExhaustedReason } from "./event-bus-types.js";
import { selectLaunchableCodexModel } from "./codex-models.js";
import { getSuppressedModelIds } from "./model-availability.js";
import { resolveModelSubstitution } from "./broken-model-substitution.js";
import { getSettings } from "./settings-manager.js";
import {
  getLegacyCodexHome,
  resolveCompanionCodexSessionHome,
} from "./codex-home.js";
import { reconcileProviderAuthForRelaunch } from "./provider-auth-env.js";
import { currentCredentialEpoch } from "./credential-renewal.js";
import { browserLifecycleEnv } from "./browser-lifecycle-env.js";
import {
  buildLayerSpawnConfig,
  composeSystemPrompt,
  type LayerFlags,
} from "./layer-flags.js";
import {
  DEFAULT_PACK_ROOT,
  ensurePluginExposure,
  listExistingSkills,
  readCurrentPack,
  containerCopyScript,
  syncCopies,
  verifyVersionDir,
} from "./skill-pack.js";
import {
  claudeSupportsPluginDir,
  COUNCIL_CATALOG_ENV,
  COUNCIL_CATALOG_NAME,
  councilCatalogDir,
  decideSkillExposure,
  parseSkillExposure,
  providedNames,
  type SkillExposure,
} from "./skill-exposure.js";

/**
 * Control-channel transport for Claude sessions.
 *
 * Defaults to `stdio` because a current Claude Code CLI (>= 2.1.121) refuses
 * `--sdk-url ws://localhost`. Set `COMPANION_CLAUDE_TRANSPORT=ws` only with a
 * CLI pinned below that version.
 */
export function claudeTransportMode(): "stdio" | "ws" {
  return (process.env.COMPANION_CLAUDE_TRANSPORT || "stdio").toLowerCase() === "ws" ? "ws" : "stdio";
}

/**
 * A spawn dying within this window while resuming is *suspicious* — it may mean
 * the resume target is gone, but it may equally be a version/transport mismatch
 * or a transient failure. Kept identical to the pre-existing 5s heuristic.
 */
const RESUME_FAILURE_UPTIME_MS = 5000;

/**
 * How many *consecutive* fast resume-deaths it takes before we give up on the
 * `cliSessionId` and start fresh. A genuinely dead resume target fails
 * identically every attempt and clears after this many; a one-off transient
 * (e.g. the stdio-transport cutover) is absorbed without destroying the
 * conversation reference.
 */
const RESUME_FAILURE_THRESHOLD = 2;

/**
 * Council review 2026-09-11 P2-1: when the resume TARGET (the `--resume`
 * transcript on disk) still exists, a fast death is much more likely a
 * transient (startup lag, resource pressure, version/transport mismatch) than a
 * genuinely-unresumable target — and discarding the anchor forfeits the user's
 * whole conversation. So we give a present-transcript session more strikes
 * before falling back to a fresh session. We still DO fall back eventually: a
 * transcript that exists but is genuinely unresumable (corrupt / rolled-over)
 * must not pin the session on a resume that always crashes, so the fresh-start
 * escape hatch is preserved — just at a higher bar.
 */
const RESUME_FAILURE_THRESHOLD_TRANSCRIPT_PRESENT = 4;

/**
 * Shared decision for the two `proc.exited` handlers (WS + stdio). Mutates the
 * session's `resumeImmediateFailures` counter and returns whether the caller
 * should discard `cliSessionId`. A spawn that lived past the window resets the
 * counter (the resume worked); a fast death while resuming increments it and
 * only trips the discard once `threshold` consecutive fast deaths accrue.
 *
 * `threshold` is injected by the caller (see {@link resumeFailureThresholdFor})
 * so a session whose resume transcript is still on disk gets more retries
 * before its anchor is destroyed (P2-1).
 */
export function shouldClearResumeAfterExit(
  session: SdkSessionInfo,
  uptimeMs: number,
  wasResuming: boolean,
  threshold: number = RESUME_FAILURE_THRESHOLD,
): boolean {
  if (uptimeMs >= RESUME_FAILURE_UPTIME_MS || !wasResuming) {
    session.resumeImmediateFailures = 0;
    return false;
  }
  session.resumeImmediateFailures = (session.resumeImmediateFailures ?? 0) + 1;
  return session.resumeImmediateFailures >= threshold;
}

/**
 * P2-1 pure helper: how many consecutive fast resume-deaths to tolerate before
 * discarding `cliSessionId`. A present transcript (only meaningful for Claude,
 * whose resume target is the `~/.claude/projects/**.jsonl` file) earns a higher
 * bar; anything else keeps the base threshold.
 */
export function resumeFailureThresholdFor(
  backendType: BackendType | undefined,
  transcriptPresent: boolean,
): number {
  if (backendType !== "codex" && transcriptPresent) {
    return RESUME_FAILURE_THRESHOLD_TRANSCRIPT_PRESENT;
  }
  return RESUME_FAILURE_THRESHOLD;
}

/**
 * P2-1 filesystem predicate (EC-7: inlined resolution, injectable stat for
 * tests): does a non-empty resume transcript exist at `jsonlPath`? Any error
 * (missing, unreadable) → `false`, i.e. "cannot confirm the target exists" →
 * the caller falls back to the base discard threshold rather than pinning a
 * resume that may be unrecoverable.
 */
export function resumeTranscriptExists(
  jsonlPath: string,
  statFn: (p: string) => { size: number } = statSync,
): boolean {
  try {
    return statFn(jsonlPath).size > 0;
  } catch {
    return false;
  }
}

/** Whether WebSocket transport is enabled for Codex sessions. */
function isCodexWsTransportEnabled(): boolean {
  const val = (process.env.COMPANION_CODEX_TRANSPORT || "ws").toLowerCase();
  return val === "ws" || val === "websocket";
}

/** Find a free TCP port in the given range by attempting to listen on each. */
async function findFreePort(
  start = 4500,
  end = 4600,
  isReserved?: (port: number) => boolean,
): Promise<number> {
  for (let port = start; port <= end; port++) {
    if (isReserved?.(port)) continue;
    try {
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port,
        socket: {
          data() {},
          open() {},
          close() {},
        },
      });
      server.stop(true);
      return port;
    } catch {
      // Port in use, try next
    }
  }
  throw new Error(`No free port found in range ${start}-${end}`);
}

function sanitizeSpawnArgsForLog(args: string[]): string {
  const secretKeyPattern = /(token|key|secret|password)/i;
  const out = [...args];
  for (let i = 0; i < out.length; i++) {
    if (out[i] === "-e" && i + 1 < out.length) {
      const envPair = out[i + 1];
      const eqIdx = envPair.indexOf("=");
      if (eqIdx > 0) {
        const k = envPair.slice(0, eqIdx);
        if (secretKeyPattern.test(k)) {
          out[i + 1] = `${k}=***`;
        }
      }
    }
  }
  return out.join(" ");
}

const CODEX_WS_PROXY_PATH = fileURLToPath(new URL("./codex-ws-proxy.cjs", import.meta.url));
/** CODEX_HOME inside a container: a tmpfs seeded from the host ~/.codex (container-manager). */
const CONTAINER_CODEX_HOME = "/root/.codex";
const CODEX_CONTAINER_WS_PORT = Number(process.env.COMPANION_CODEX_CONTAINER_WS_PORT || "4502");

export interface SdkSessionInfo {
  sessionId: string;
  pid?: number;
  state: "starting" | "connected" | "running" | "exited";
  exitCode?: number | null;
  model?: string;
  permissionMode?: string;
  cwd: string;
  createdAt: number;
  /** The CLI's internal session ID (from system.init), used for --resume */
  cliSessionId?: string;
  /**
   * Count of consecutive spawns that died within RESUME_FAILURE_UPTIME_MS while
   * carrying `--resume`. A single fast death is NOT proof the resume target is
   * bad — a version/transport mismatch or transient error looks identical — so
   * we only discard `cliSessionId` once this reaches RESUME_FAILURE_THRESHOLD.
   * Reset to 0 whenever a spawn lives past the window (the resume worked).
   */
  resumeImmediateFailures?: number;
  archived?: boolean;
  /**
   * W2 boot-resume marker. Set by {@link CliLauncher.markLiveForBootResume}
   * during graceful shutdown on every session whose CLI was alive (or awaiting
   * a keepalive relaunch) BEFORE the shutdown itself killed it — the council
   * group teardown kills both halves, which persists them as `exited` and
   * would otherwise make them indistinguishable from a session that was
   * really down. Consumed (deleted) by `restoreFromDisk`.
   */
  resumeOnBoot?: boolean;
  /** User-facing session name */
  name?: string;
  /** Which backend this session uses */
  backendType?: BackendType;
  /** Git branch from bridge state (enriched by REST API) */
  gitBranch?: string;
  /** Git ahead count (enriched by REST API) */
  gitAhead?: number;
  /** Git behind count (enriched by REST API) */
  gitBehind?: number;
  /** Total lines added (enriched by REST API) */
  totalLinesAdded?: number;
  /** Total lines removed (enriched by REST API) */
  totalLinesRemoved?: number;
  /** Whether internet/web search is enabled for Codex sessions */
  codexInternetAccess?: boolean;
  /** Sandbox mode selected for Codex sessions */
  codexSandbox?: "read-only" | "workspace-write" | "danger-full-access";
  /** If this session was spawned by a cron job */
  cronJobId?: string;
  /** Human-readable name of the cron job that spawned this session */
  cronJobName?: string;
  /** If session was created from an existing Claude thread/session. */
  resumeSessionAt?: string;
  /** Whether the resumed session used --fork-session. */
  forkSession?: boolean;
  /** Codex models that this account/session has already rejected. */
  rejectedCodexModels?: string[];
  /** If this session was spawned by an agent */
  agentId?: string;
  /** Human-readable name of the agent that spawned this session */
  agentName?: string;
  /** Sandbox profile slug used for this session */
  sandboxSlug?: string;
  /** aura-meta-diet C3 — non-default layer flags (absent = all layers on).
   *  Persisted so a relaunch re-applies the same restrictions. */
  layers?: LayerFlags;
  /** Opt-in KB auto-prime directive (default off). Persisted so a relaunch
   *  re-applies it. */
  kbAutoPrime?: boolean;
  /**
   * LLM auth task 13: the provider's sign-in epoch this process was launched
   * on (`~/.companion/llm-auth/epoch-<provider>.json`). Lower than the current
   * epoch → the session runs on the old sign-in and is relaunched at its first
   * idle moment (`credential-renewal.ts`). Absent (older sessions, containers)
   * = treated as current.
   */
  credentialEpochAtLaunch?: number;
  /** UI/UX toolkit exposure (PLAN Task 7), decided at the first spawn and
   *  reused on relaunch/resume. See `skill-exposure.ts`. */
  skillExposure?: SkillExposure;
  /** aura-meta-diet AP-WIRE — validated auto-proceed opt-in; set only on a
   *  council orchestrator-half. Persisted so the opt-in survives restarts. */
  autoProceedOnIdle?: { idleMs: number; maxIterations: number };

  // Codex WebSocket transport fields
  /** Port used for Codex WebSocket transport (host mode). */
  codexWsPort?: number;
  /** Full WebSocket URL for the Codex app-server. */
  codexWsUrl?: string;

  // Container fields
  /** Docker container ID when session runs inside a container */
  containerId?: string;
  /** Docker container name */
  containerName?: string;
  /** Docker image used for the container */
  containerImage?: string;
  /** Runtime cwd inside container for agent RPC calls (e.g. "/workspace"). */
  containerCwd?: string;

  // ── Council Mode pairing ──────────────────────────────────────────────────
  /** Server-generated group id when this session is part of a Council pair. */
  sessionGroupId?: string;
  /** Role within the Council pair. */
  sessionGroupRole?: import("./session-types.js").SessionGroupRole;
  /** SHA-256 of the observer system-prompt artifact at spawn time
   *  (observer role only). Used by the recorder + invocation log so a
   *  forensic re-run can identify which prompt revision the model saw. */
  observerPromptSha256?: string;
  /**
   * Provenance of the observer prompt resolved at spawn time:
   * - `"workspace"` — loaded from `<cwd>/.council/prompts/observer-system.md`
   * - `"bundled"` — workspace file absent (ENOENT); fell back to the
   *    bundled artifact shipped with aura-companion
   * (Council Plan docs/history/council/handoffs/PLAN-aura-observer-prompt-bundled-fallback.md Task 4)
   *
   * Consumers (recorder attribution, EC-9 invocation log, UI provenance
   * display, replay determinism) MUST distinguish on THIS field rather
   * than infer from `observerPromptSha256` alone — the two can coincide
   * if a workspace copies the bundled body verbatim, but the policy
   * intent (custom override vs default) is the same the field reflects.
   */
  observerPromptSource?: "workspace" | "bundled";
  /**
   * Schema version parsed from the observer prompt's header sentinel at
   * spawn time (`<!-- observer-system-prompt vN -->`). Council Review
   * 2026-05-15-1015 CR-13 (Willison W1): forward-compat for v2 migration —
   * recordings and EC-9 logs need this to distinguish observer behaviour
   * across schema bumps, otherwise the corpus silently mixes v1 and v2
   * evidence and the deterministic-regression-test property is lost.
   */
  observerPromptVersion?: number;
}

export interface LaunchOptions {
  model?: string;
  permissionMode?: string;
  cwd?: string;
  claudeBinary?: string;
  codexBinary?: string;
  allowedTools?: string[];
  /** Tools to explicitly forbid (Council Mode observer profile). Maps to
   *  `--disallowedTools` on Claude argv; Codex tool restrictions are
   *  driven by the role's system-prompt artifact rather than CLI flags. */
  disallowedTools?: string[];
  /** When set, Claude `--resume <id>` is passed to restore conversation
   *  context on relaunch. Internal to launcher relaunch path. */
  resumeSessionId?: string;
  /**
   * Spawn env overrides. Values may be `undefined` to explicitly UNSET an
   * inherited var: the spawn merge (`{ ...process.env, ...options.env }`) lets
   * Bun.spawn drop `undefined` keys, which is how the relaunch reconcile clears
   * a stale auth var that lives on the server's own process.env (P2 #7).
   */
  env?: Record<string, string | undefined>;
  backendType?: BackendType;
  /** Codex sandbox mode. */
  codexSandbox?: "read-only" | "workspace-write" | "danger-full-access";
  /** Whether Codex internet/web search should be enabled for this session. */
  codexInternetAccess?: boolean;
  /** Optional override for CODEX_HOME used by Codex sessions. */
  codexHome?: string;
  /** Docker container ID — when set, CLI runs inside container via docker exec */
  containerId?: string;
  /** Docker container name */
  containerName?: string;
  /** Docker image used for the container */
  containerImage?: string;
  /** Runtime cwd inside the container (typically "/workspace"). */
  containerCwd?: string;
  /** Start from a specific prior Claude session/thread point. */
  resumeSessionAt?: string;
  /** Fork a new Claude session when resuming from prior context. */
  forkSession?: boolean;
  /** Optional system prompt to inject into Codex sessions (e.g. Linear context). */
  systemPrompt?: string;
  /** Sandbox profile slug used for this session */
  sandboxSlug?: string;
  /** Council Mode — group this session belongs to, if any. */
  sessionGroupId?: string;
  /** Council Mode — role within the group. The observer role does NOT alter
   *  spawn argv in this commit; it tags the SdkSessionInfo so the bridge can
   *  route observer-specific messages on first WS attach. Spawn-time system
   *  prompt injection is the follow-up commit. */
  sessionGroupRole?: import("./session-types.js").SessionGroupRole;
  /** Task 11 — recordings exclusion. Defaults to `true` (recorded). Set
   *  to `false` for short-lived auth-probe spawns (Codex smoke check,
   *  MAX 20x tier verification) so their init frames — which carry the
   *  raw token before any redactor sees it — never reach disk. The
   *  launcher disables the recorder for this sessionId before the
   *  adapter wires its first `record()` call. */
  record?: boolean;
  /** aura-meta-diet C3 — resolved layer flags. Absent or all-default →
   *  spawn argv unchanged. See `layer-flags.ts`. */
  layers?: LayerFlags;
  /** Opt-in KB auto-prime directive (see `KB_AUTO_PRIME_DIRECTIVE`). Never
   *  applied to a Council observer half. */
  kbAutoPrime?: boolean;
  /** AP-WIRE — auto-proceed opt-in; stored only when `sessionGroupRole` is
   *  `orchestrator` (the manager's gate refuses any other half anyway). */
  autoProceedOnIdle?: { idleMs: number; maxIterations: number };
  /** Internal: layer directive composed by `applyLayerSpawnOverrides`;
   *  appended to Claude's system prompt / Codex `developerInstructions`. */
  layerSystemPrompt?: string;
  /** Internal: the Aura toolkit plugin dir (`--plugin-dir`), set by
   *  `applyClaudeSkillExposure`. */
  skillPluginDir?: string;
}

/**
 * Manages CLI backend processes (Claude Code via --sdk-url WebSocket,
 * or Codex via app-server stdio/WebSocket).
 */
export class CliLauncher {
  private sessions = new Map<string, SdkSessionInfo>();
  /**
   * W2: sessions that were alive before the server restart but that
   * `restoreFromDisk` had to leave `exited` (stdio pipes and the Codex proxy
   * die with the old server). The orchestrator drains this once at boot and
   * relaunches them with `--resume` without waiting for a browser.
   */
  private bootResumeCandidates: string[] = [];
  private processes = new Map<string, Subprocess>();
  /** Sidecar Node proxy processes used by Codex WebSocket transport. */
  private codexWsProxies = new Map<string, Subprocess>();
  /**
   * P4/FIX-AUTOHEAL-2: Codex WS spawns still awaiting their port pick. The
   * processes are not in `processes` yet, so a `kill`/relaunch/delete landing
   * in that gap had nothing to signal and the spawn then went ahead — a live
   * app-server for an archived, deleted or stopped session. Those paths set
   * `cancelled`; the spawn re-checks it before `Bun.spawn`.
   */
  private pendingCodexWsSpawns = new Map<string, { cancelled: boolean }>();
  /** Host-mode Codex WS listen ports currently reserved by active sessions. */
  private claimedCodexWsPorts = new Set<number>();
  /** Account- or runtime-rejected Codex models, remembered per session to avoid retry loops. */
  private rejectedCodexModels = new Map<string, Set<string>>();
  /** Runtime-only env vars per session (kept out of persisted launcher state). */
  private sessionEnvs = new Map<string, Record<string, string | undefined>>();
  private port: number;
  private store: SessionStore | null = null;
  private recorder: RecorderManager | null = null;
  private stdioCliOpener:
    | ((sessionId: string, transport: CliTransport, opts?: { resume?: boolean; spawnModel?: string }) => ClaudeAdapter)
    | null = null;
  /** LLM auth task 13: reads the provider's current sign-in epoch (test seam). */
  private credentialEpochOf: (provider: BackendType) => number = (provider) => currentCredentialEpoch(provider);
  /** Epoch of the PREVIOUS process of a session, kept from the spawn stamp until `prepareCodexHome`. */
  private readonly credentialEpochBeforeSpawn = new Map<string, number | undefined>();
  constructor(port: number) {
    this.port = port;
  }

  setCredentialEpochReader(reader: (provider: BackendType) => number): void {
    this.credentialEpochOf = reader;
  }

  /**
   * Stamp the epoch the new process launches on, remembering the previous
   * process's for `prepareCodexHome`. Containers carry their own credentials:
   * no stamp (never renewed by a host sign-in).
   */
  private stampCredentialEpoch(info: SdkSessionInfo, options: LaunchOptions): void {
    // Only `prepareCodexHome` reads (and removes) it: remembering it for Claude
    // spawns grew the map forever (ritchie A7).
    if (info.backendType === "codex") this.credentialEpochBeforeSpawn.set(info.sessionId, info.credentialEpochAtLaunch);
    if (options.containerId) {
      delete info.credentialEpochAtLaunch;
      return;
    }
    try {
      info.credentialEpochAtLaunch = this.credentialEpochOf(info.backendType === "codex" ? "codex" : "claude");
    } catch {
      delete info.credentialEpochAtLaunch;
    }
  }

  /** Attach a persistent store for surviving server restarts. */
  setStore(store: SessionStore): void {
    this.store = store;
  }

  /**
   * The persistence directory (sessions root = sentinel root, same tier the
   * boot `reapOrphans` uses). Sweep-orphans (Task 6) reads it to build the
   * owned-argv map from runtime sidecars and to place the `.reaping/`
   * sentinel. Null until {@link setStore} runs at boot wiring.
   */
  getStoreDirectory(): string | null {
    return this.store?.directory ?? null;
  }

  /** Attach a recorder for raw message capture. */
  setRecorder(recorder: RecorderManager): void {
    this.recorder = recorder;
  }

  /**
   * Wire the bridge's stdio CLI open path.
   *
   * The launcher owns the child process but must not construct the
   * ClaudeAdapter itself — the adapter needs bridge-internal closures (idle
   * clock, idle-timer probe). So the launcher hands over the write end of the
   * pipe and gets the adapter back. Injected in index.ts alongside the store
   * and recorder.
   */
  setStdioCliOpener(
    opener: (sessionId: string, transport: CliTransport, opts?: { resume?: boolean; spawnModel?: string }) => ClaudeAdapter,
  ): void {
    this.stdioCliOpener = opener;
  }

  /** Persist launcher state to disk. */
  private persistState(): void {
    if (!this.store) return;
    const data = Array.from(this.sessions.values());
    this.store.saveLauncher(data);
  }

  private syncRejectedCodexModels(sessionId: string, rejected: Set<string>): void {
    const next = Array.from(rejected);
    if (next.length === 0) {
      this.rejectedCodexModels.delete(sessionId);
    } else {
      this.rejectedCodexModels.set(sessionId, new Set(next));
    }
    const info = this.sessions.get(sessionId);
    if (!info) return;
    if (next.length === 0) {
      delete info.rejectedCodexModels;
      return;
    }
    info.rejectedCodexModels = next;
  }

  private resolveCodexLaunchModel(
    sessionId: string,
    requestedModel: string | undefined,
  ): { ok: true; model: string; fallbackFrom?: string } | { ok: false; error: string } {
    const info = this.sessions.get(sessionId);
    // Union the per-session runtime rejections with the registry's
    // suppressed (`retired`/`blocked`) Codex slugs (Task 4). Precedence is a
    // pure union: a model forbidden by EITHER source is excluded — neither can
    // resurrect what the other forbids. An empty union flows through unchanged;
    // if it eliminates every candidate, `selectLaunchableCodexModel` returns
    // `unavailable` and the caller keeps the live session (no-kill abort).
    const rejected = Array.from(
      new Set([
        ...(this.rejectedCodexModels.get(sessionId) ?? info?.rejectedCodexModels ?? []),
        ...getSuppressedModelIds("codex"),
      ]),
    );
    const selection = selectLaunchableCodexModel(requestedModel, { rejectModels: rejected });
    if (selection.kind === "unavailable") {
      return { ok: false, error: selection.message };
    }
    return {
      ok: true,
      model: selection.model.slug,
      fallbackFrom: selection.fallbackFrom,
    };
  }

  /**
   * Council review P1 #1 — spawn-generation guard.
   *
   * Codex sessions can be re-spawned in place under the SAME `sessionId`
   * (fallback-respawn after an init error, or `relaunch()`), which replaces
   * the entry in `this.processes`. The OLD generation's `proc.exited` /
   * `onInitError` handlers still fire afterwards when the old subprocess is
   * SIGTERM'd. Without this guard those stale handlers would set
   * `state = "exited"`, delete the (now newer) map entries, persist, and
   * emit `session:exited` — clobbering the live replacement process and
   * triggering a false degraded / orphaned-process scenario.
   *
   * A handler is "superseded" when this session's `processes` slot no longer
   * holds the process the handler was created for. Superseded handlers must
   * clean up only their OWN transport and never touch shared session state.
   */
  private isSupersededGeneration(sessionId: string, ownProc: Subprocess): boolean {
    return this.processes.get(sessionId) !== ownProc;
  }

  private markCodexModelRejected(sessionId: string, model: string | undefined): void {
    if (!model) return;
    const info = this.sessions.get(sessionId);
    const next = new Set(this.rejectedCodexModels.get(sessionId) ?? info?.rejectedCodexModels ?? []);
    next.add(model);
    this.syncRejectedCodexModels(sessionId, next);
  }

  /**
   * Task A.2: announce a launcher-side Codex model swap so the orchestrator
   * records a persistent fallback notice (from→to + why + "switch back").
   * No-op when nothing actually changed.
   */
  private announceCodexFallback(
    sessionId: string,
    from: string | undefined,
    to: string,
    reason: "rejected" | "unavailable",
    detail?: string,
  ): void {
    if (!from || from === to) return;
    companionBus.emit("session:model-fell-back", {
      sessionId,
      from,
      to,
      reason,
      ...(detail ? { detail: detail.slice(0, 300) } : {}),
    });
  }

  private isCodexModelAvailabilityError(error: string): boolean {
    return /model/i.test(error) && /(available|unsupported|access|account|not found|rejected)/i.test(error);
  }

  /**
   * AURA-LOCAL — PLAN T7/T8. Route EVERY "skip relaunch" early-return in
   * `relaunch()` through this helper. The four required mutations:
   *
   *   1. `info.pid = undefined` — the stale PID was the head of the
   *      live-symptom chain (boot probe + auto-relaunch treating the
   *      reused PID as "ours"). Nulling it terminates the chain.
   *   2. `info.state = "exited"` — gives the orchestrator, idle-timer,
   *      eviction sweep, and group-reconnect listeners a coherent
   *      shared view.
   *   3. `persistState()` — debounced disk write. The persist call
   *      fires BEFORE the caller's `return`, so a crash inside the
   *      caller between mutate and return doesn't lose the state
   *      update.
   *   4. `companionBus.emit("session:relaunch-exhausted", ...)` — Phase F
   *      drain-dispatch reads this to fire the `cli_failed` browser
   *      frame + clear pending message queues. Distinct from
   *      `session:relaunch-failed` (which fires on ANY relaunch
   *      failure, transient + structural); this channel is the
   *      narrower "permanent loss" subset.
   *
   *      Phase F (PLAN T10+T11) wiring: the `WsBridge` constructor
   *      subscribes to this event and routes each fire through
   *      `WsBridge.dispatchCliFailedDrain`, which builds the
   *      `cli_failed` frame via `buildCliFailedFrame`
   *      (`cli-failed-frame.ts`, AP-14 sole assembly site) and
   *      executes the inline 4-step dispatch (snapshot pendingMsgs
   *      length -> clear + persist BEFORE broadcast per Persistence
   *      R7 -> broadcastToBrowsers -> recordCleanupEvent
   *      "drained_pending"). The reason argument here is mapped to
   *      the closed `CliFailedReason` union by
   *      `mapClearReasonToCliFailedReason` in ws-bridge.ts:
   *        - container_missing             -> container_missing
   *        - container_start_failed        -> container_stopped
   *        - container_binary_missing      -> binary_missing
   *        - observer_prompt_config_failed -> relaunch_exhausted
   *        - observer_prompt_source_drift_refused -> relaunch_exhausted
   *      `subprocessAlive: false` for every reason here — the
   *      structural failure means the CLI is permanently dead.
   *
   * EC-19 floor: every `return { ok: false, ... }` in `relaunch()` MUST
   * be preceded by a `clearPidAndPersist(sessionId, reason)` call. The
   * matching static-grep canary in `cli-launcher.test.ts` (
   * `EC-19 — clearPidAndPersist routing in relaunch()`) enforces this
   * at test time via regex-anchored brace-counted body extraction.
   *
   * NOT called on the `return { ok: true }` success path — that path
   * leaves `state="starting"` for the spawn handshake. Also NOT called
   * on the very first `if (!info) return` (session missing entirely;
   * no state to mutate).
   */
  private clearPidAndPersist(sessionId: string, reason: RelaunchExhaustedReason): void {
    const info = this.sessions.get(sessionId);
    if (!info) {
      // Defensive: caller already filtered out the "session not found"
      // case; structural arrival here means a race. Log + bail.
      log.warn("cli-launcher", "clearPidAndPersist: session vanished mid-relaunch", {
        event: "cli_launcher.clear_pid.missing_session",
        sessionId,
        reason,
      });
      return;
    }
    info.pid = undefined;
    info.state = "exited";
    if (info.exitCode == null) info.exitCode = 1;
    this.persistState();
    companionBus.emit("session:relaunch-exhausted", { sessionId, reason });
    log.info("cli-launcher", "relaunch path cleared; pid nulled and session marked exited", {
      event: "cli_launcher.relaunch_exhausted",
      sessionId,
      reason,
    });
  }

  /**
   * AURA-LOCAL — PLAN T7. Persist the per-session runtime sidecar
   * (`<sessionId>.runtime.json`) right after `Bun.spawn` returns so the
   * spawn-time anchor (pid + processStartMs + argv hash) is durable.
   * Boot recovery reads this on the next restart; the orphan reaper
   * reads it to authoritatively classify PPID=1 candidates.
   *
   * Errors are logged but DO NOT fail the spawn — the sidecar is
   * forensic forward-recovery, not a hard prerequisite. The boot probe
   * degrades to the Phase A two-factor path when a session has no
   * sidecar (still strictly stronger than the bare `kill(pid, 0)`).
   */
  private writeRuntimeSidecarForSpawn(
    sessionId: string,
    pid: number,
    argv: readonly string[],
  ): void {
    if (!this.store) return;
    try {
      // EC-49 — anchor on the KERNEL start instant (same quantity the
      // verifier reads from /proc/<pid>/stat field-22), not Date.now().
      // The JS wallclock and the kernel clock-of-record diverge under a
      // GC pause / event-loop stall / cgroup MemoryHigh throttle between
      // fork and this read, which can exceed the verifier's ±2s window
      // and false-flag a live session as mismatch(starttime) — precisely
      // under the memory pressure where boot recovery matters most.
      // Fall back to Date.now() only when the kernel read is unavailable
      // (non-Linux), where the starttime factor is skipped anyway.
      const kernelStartMs = readProcessStartMs(pid);
      writeRuntimeSidecar(this.store.directory, sessionId, {
        schemaVersion: SIDECAR_SCHEMA_VERSION,
        pid,
        processStartMs: kernelStartMs ?? Date.now(),
        argvSha256: argvSha256(argv),
      });
    } catch (e) {
      log.warn("cli-launcher", "runtime sidecar write failed", {
        event: "cli_launcher.sidecar_write_failed",
        sessionId,
        error_code: (e as NodeJS.ErrnoException).code ?? "unknown",
      });
    }
  }

  /**
   * P2-1: resolve the resume-failure discard threshold for a session. A Claude
   * session whose resume transcript is still on disk earns more retries before
   * its `cliSessionId` is discarded (the deaths are likely transient and the
   * user's conversation is worth preserving); Codex and path-resolution
   * failures fall back to the base threshold.
   */
  private resolveResumeFailureThreshold(session: SdkSessionInfo): number {
    const cliSessionId = session.cliSessionId;
    if (session.backendType === "codex" || !cliSessionId) {
      return RESUME_FAILURE_THRESHOLD;
    }
    const jsonlPath = resolveJsonlPath(`${homedir()}/.claude`, session.cwd, cliSessionId);
    if (!jsonlPath) return RESUME_FAILURE_THRESHOLD;
    return resumeFailureThresholdFor(session.backendType, resumeTranscriptExists(jsonlPath));
  }

  /**
   * EC-45 — decide whether the relaunch path may SIGTERM `info.pid`, a PID
   * inherited from a previous server instance (no live in-process handle).
   *
   * The asymmetry favours NOT killing when identity cannot be positively
   * confirmed: a skipped kill leaks an orphan the next-boot reaper
   * reclaims, but a wrong kill SIGTERMs an unrelated process that reused
   * the PID. So:
   *   • Claude on Linux → run the three-factor probe. `match` → kill;
   *     `mismatch`/`gone` → SKIP (the PID is not ours / already dead).
   *   • `unavailable` (non-Linux, no /proc) → kill best-effort: identity is
   *     unknowable and there is no stronger signal than the prior behaviour.
   *   • Codex host-mode → run the SAME probe (council review 2026-09-11 P3-4).
   *     The argv factor's stdio fallback hashes the spawn argv
   *     (`argvSha256(tokens) === sidecar.argvSha256`); Codex spawns write that
   *     sidecar, so the probe verifies Codex identically to a stdio Claude
   *     session. `match` → kill; `mismatch`/`gone` → SKIP (a reused PID is not
   *     ours); `unavailable` (non-Linux) → best-effort kill as before. This
   *     closes the collateral-kill hazard the old blind Codex kill carried.
   */
  private shouldSignalPreviousInstancePid(info: SdkSessionInfo): boolean {
    if (typeof info.pid !== "number") return false;
    let expectedStartMs: number | null = null;
    let expectedArgvSha256: string | null = null;
    if (this.store) {
      try {
        const sidecar = readRuntimeSidecar(this.store.directory, info.sessionId);
        if (sidecar.kind === "present") {
          expectedStartMs = sidecar.payload.processStartMs;
          expectedArgvSha256 = sidecar.payload.argvSha256;
        }
      } catch {
        // Corrupt/absent sidecar → degrade to the two-factor probe
        // (liveness + argv), still strictly stronger than a blind kill.
      }
    }
    const verdict = verifyProcessIdentity(info.pid, info.sessionId, expectedStartMs, expectedArgvSha256);
    switch (verdict.kind) {
      case "match":
        return true;
      case "unavailable":
        return true; // identity unknowable off-Linux — best-effort kill
      case "mismatch":
        log.warn("cli-launcher", "relaunch declined to SIGTERM a PID-reuse mismatch", {
          event: "relaunch.kill_declined",
          sessionId: info.sessionId,
          pid: info.pid,
          reason: verdict.reason,
        });
        return false;
      case "gone":
        return false; // already dead — nothing to signal
    }
  }

  private claimCodexWsPort(port: number): void {
    this.claimedCodexWsPorts.add(port);
  }

  /** P4/FIX-AUTOHEAL-2: returns true when a pending Codex WS spawn was cancelled. */
  private cancelPendingCodexWsSpawn(sessionId: string): boolean {
    const pending = this.pendingCodexWsSpawns.get(sessionId);
    if (!pending) return false;
    pending.cancelled = true;
    this.pendingCodexWsSpawns.delete(sessionId);
    return true;
  }

  private releaseCodexWsPort(info: SdkSessionInfo | undefined): void {
    if (!info || info.containerId) return;
    if (typeof info.codexWsPort !== "number") return;
    this.claimedCodexWsPorts.delete(info.codexWsPort);
    info.codexWsPort = undefined;
    info.codexWsUrl = undefined;
  }

  /**
   * Restore sessions from disk and check which PIDs are still alive.
   * Returns the number of recovered sessions.
   */
  restoreFromDisk(): number {
    if (!this.store) return 0;
    const data = this.store.loadLauncher<SdkSessionInfo[]>();
    if (!data || !Array.isArray(data)) return 0;

    let recovered = 0;
    // W2: every non-archived session the previous server considered alive —
    // its persisted state was not `exited` (a crash/SIGKILL leaves it that
    // way) or the graceful shutdown marked it before killing it.
    const liveBeforeRestart: string[] = [];
    for (const info of data) {
      if (this.sessions.has(info.sessionId)) continue;
      if (!info.archived && (info.state !== "exited" || info.resumeOnBoot === true)) {
        liveBeforeRestart.push(info.sessionId);
      }
      delete info.resumeOnBoot;
      info.skillExposure = parseSkillExposure(info.skillExposure);
      if (info.backendType === "codex" && Array.isArray(info.rejectedCodexModels)) {
        this.syncRejectedCodexModels(info.sessionId, new Set(info.rejectedCodexModels));
      }

      // Check if the process is still alive
      if (info.state !== "exited") {
        if (info.containerId) {
          // Any containerized session (Codex Docker-WS OR Claude): the
          // stored PID is the HOST-side `docker exec` wrapper, never the
          // in-container CLI. The argv identity factor is structurally
          // unable to verify a `docker exec -i … bash -lc 'claude --sdk-url …'`
          // wrapper (the --sdk-url token is buried inside the single
          // bash -lc string arg → indexOf returns -1 → false mismatch →
          // relaunch storm). Container liveness is the only valid signal
          // for both backends. (Previously gated on `&& info.codexWsPort`,
          // which let containerized Claude fall through to the PID probe.)
          const containerState = containerManager.isContainerAlive(info.containerId);
          if (containerState === "running") {
            info.state = "starting";
            this.sessions.set(info.sessionId, info);
            recovered++;
          } else {
            info.state = "exited";
            info.exitCode = -1;
            this.sessions.set(info.sessionId, info);
          }
        } else if (info.pid) {
          if (info.backendType === "codex") {
            // Host-mode Codex: the app-server PID may still be alive after a
            // Bun restart, but its proxy/adapter died with Bun, so it can never
            // talk to the new server — it must be terminated and the session
            // left `exited` for a browser-triggered --resume. Council review
            // 2026-09-11 P3-4: gate the SIGTERM behind the SAME identity probe
            // Claude uses (Codex spawns write the argvSha256 + processStartMs
            // sidecar, so the argv-hash fallback verifies it), so a reused PID
            // is NOT collateral-killed. On `match`/`unavailable` we kill; on
            // `mismatch`/`gone` we skip the kill — but either way the session
            // ends `exited` and the WS port is released, since our process is
            // no longer reachable regardless.
            let expectedStartMs: number | null = null;
            let expectedArgvSha256: string | null = null;
            if (this.store) {
              try {
                const sidecar = readRuntimeSidecar(this.store.directory, info.sessionId);
                if (sidecar.kind === "present") {
                  expectedStartMs = sidecar.payload.processStartMs;
                  expectedArgvSha256 = sidecar.payload.argvSha256;
                }
              } catch (e) {
                log.warn("cli-launcher", "runtime sidecar load failed — degrading to two-factor probe", {
                  event: "boot_probe.sidecar_corrupt",
                  sessionId: info.sessionId,
                  error_code: (e as NodeJS.ErrnoException).code ?? "unknown",
                });
              }
            }
            const verdict = verifyProcessIdentity(info.pid, info.sessionId, expectedStartMs, expectedArgvSha256);
            if (verdict.kind === "match" || verdict.kind === "unavailable") {
              try { process.kill(info.pid, "SIGTERM"); } catch {}
            } else if (verdict.kind === "mismatch") {
              log.warn("cli-launcher", "Boot probe rejected PID reuse / argv mismatch (codex)", {
                event: "boot_probe.mismatch",
                sessionId: info.sessionId,
                pid: info.pid,
                reason: verdict.reason,
              });
            }
            info.pid = undefined;
            info.state = "exited";
            this.releaseCodexWsPort(info);
            this.sessions.set(info.sessionId, info);
            continue;
          }
          // PLAN T3 (Phase A) + T7 (Phase D): three-factor identity
          // probe — closes the live symptom where alive subprocesses
          // don't match Map `pid` fields (PID reuse → false-positive
          // liveness → relaunch storm).
          //
          // Phase D: the runtime sidecar (`<sessionId>.runtime.json`)
          // carries the spawn-time `processStartMs` anchor. The boot
          // probe loads it AND passes the anchor into
          // `verifyProcessIdentity` so the third factor (starttime
          // ±2s) engages. Closes PID-reuse-across-reboot which the
          // Phase A interim two-factor (liveness + argv) couldn't.
          //
          // When the sidecar is absent (Phase A-era sessions migrating
          // forward; sidecar write failed at spawn time), we degrade
          // to the Phase A two-factor — still strictly stronger than
          // the bare `process.kill(pid, 0)` it replaces.
          //
          // On `unavailable` (macOS dev box, no /proc) the helper emits
          // a one-time boot WARN and we conservatively trust the old
          // liveness-only check — degraded but no worse than today.
          //
          // Dual-backend contract: this fall-through path handles Claude only.
          // Host-mode Codex uses an app-server plus a Companion-owned proxy;
          // after a Bun restart the app-server PID may still be alive, but
          // the proxy/adapter died with Bun, so recovering by PID strands a
          // session in `starting`. Codex host-mode is handled by the early
          // branch above — which now runs the SAME `verifyProcessIdentity`
          // probe before terminating the unreachable app-server (P3-4), then
          // lets the normal browser-triggered relaunch resume the thread.
          let expectedStartMs: number | null = null;
          let expectedArgvSha256: string | null = null;
          if (this.store) {
            try {
              const sidecar = readRuntimeSidecar(this.store.directory, info.sessionId);
              if (sidecar.kind === "present") {
                expectedStartMs = sidecar.payload.processStartMs;
                expectedArgvSha256 = sidecar.payload.argvSha256;
              }
            } catch (e) {
              // Corrupt sidecar — degrade to two-factor probe but log
              // structurally so operators see the corruption. Sibling
              // shape to the observer-prompt loader's ENOENT-vs-malformed
              // contract.
              log.warn("cli-launcher", "runtime sidecar load failed — degrading to two-factor probe", {
                event: "boot_probe.sidecar_corrupt",
                sessionId: info.sessionId,
                error_code: (e as NodeJS.ErrnoException).code ?? "unknown",
              });
            }
          }
          const verdict = verifyProcessIdentity(info.pid, info.sessionId, expectedStartMs, expectedArgvSha256);
          if (verdict && verdict.kind === "match") {
            // WS: the child reconnects to the new server, so wait in "starting".
            // stdio: its pipes died with the previous server process, so a
            // surviving PID can never talk to us again — kill it and let the
            // next message relaunch with --resume rather than stranding a
            // session that looks alive but is deaf.
            if (claudeTransportMode() === "stdio") {
              try { process.kill(info.pid, "SIGTERM"); } catch {}
              info.pid = undefined;
              info.state = "exited";
              this.sessions.set(info.sessionId, info);
              continue;
            }
            info.state = "starting"; // WS not yet re-established, wait for CLI to reconnect
            this.sessions.set(info.sessionId, info);
            recovered++;
          } else if (!verdict || verdict.kind === "unavailable") {
            // Codex host-mode OR non-Linux fallback: legacy liveness-only probe.
            try {
              process.kill(info.pid, 0);
              info.state = "starting";
              this.sessions.set(info.sessionId, info);
              recovered++;
            } catch {
              info.state = "exited";
              info.exitCode = -1;
              this.sessions.set(info.sessionId, info);
            }
          } else {
            // "gone" | "mismatch" → not the process we spawned.
            if (verdict.kind === "mismatch") {
              log.warn("cli-launcher", "Boot probe rejected PID reuse / argv mismatch", {
                event: "boot_probe.mismatch",
                sessionId: info.sessionId,
                pid: info.pid,
                reason: verdict.reason,
              });
            }
            info.state = "exited";
            info.exitCode = -1;
            this.sessions.set(info.sessionId, info);
          }
        } else {
          this.sessions.set(info.sessionId, info);
        }
      } else {
        // Already exited
        this.sessions.set(info.sessionId, info);
      }

      // Avoid reusing ports already owned by recovered host-mode Codex sessions.
      if (
        info.backendType === "codex"
        && !info.containerId
        && info.state !== "exited"
        && typeof info.codexWsPort === "number"
      ) {
        this.claimCodexWsPort(info.codexWsPort);
      }
    }
    if (recovered > 0) {
      console.log(`[cli-launcher] Recovered ${recovered} live session(s) from disk`);
    }
    // Only sessions restore left `exited` need a boot resume: a `starting`
    // one (WS transport, live container) is the reconnection watchdog's job.
    // No `cliSessionId` = no conversation to resume; leave it for a browser.
    this.bootResumeCandidates = liveBeforeRestart.filter((id) => {
      const s = this.sessions.get(id);
      return !!s && !s.archived && s.state === "exited" && !!s.cliSessionId;
    });
    return recovered;
  }

  /**
   * W2: returns (and clears) the sessions that were alive before the restart
   * and need a proactive `--resume` relaunch. One-shot: a second call returns
   * an empty list, so the boot resume is scheduled at most once per boot.
   */
  takeBootResumeCandidates(): string[] {
    const out = this.bootResumeCandidates;
    this.bootResumeCandidates = [];
    return out;
  }

  /**
   * W2: called from graceful shutdown BEFORE the council teardown kills the
   * pairs. Marks every non-archived session that is alive (state not
   * `exited`) or listed in `extraIds` (a crashed CLI whose keepalive relaunch
   * was still pending) — minus `exclude` (user-stopped / intentionally
   * killed) — and persists synchronously, so the next boot resumes them.
   * Returns the number of marked sessions.
   */
  markLiveForBootResume(extraIds: Iterable<string> = [], exclude: (sessionId: string) => boolean = () => false): number {
    const extra = new Set(extraIds);
    let marked = 0;
    for (const info of this.sessions.values()) {
      if (info.archived || exclude(info.sessionId)) continue;
      if (info.state === "exited" && !extra.has(info.sessionId)) continue;
      info.resumeOnBoot = true;
      marked++;
    }
    this.persistState();
    return marked;
  }

  /**
   * Launch a new CLI session (Claude Code or Codex).
   */
  launch(options: LaunchOptions = {}): SdkSessionInfo {
    const sessionId = randomUUID();
    // Council Plan Bug B Review P1 #2 — for council-role sessions
    // (orchestrator/observer), an explicit `cwd` is REQUIRED. The prior
    // `options.cwd || process.cwd()` default silently fired the
    // bundled-fallback under Docker (`cwd=/app`, no `.council/prompts/`)
    // because by the time `buildObserverSpawnOverrides` ran (formerly
    // `applyCouncilObserverSpawnConfig`), `info.cwd` was already populated
    // and its "no-workspace-cwd" branch
    // was structurally unreachable. Fail-loud here closes the silent-
    // bundled trap. Solo (non-council) sessions retain the
    // `process.cwd()` default — they're not subject to the bundled-prompt
    // fallback path and the default is operationally useful for
    // single-shot launches.
    if (options.sessionGroupRole && !options.cwd) {
      throw new Error(
        `cli-launcher.launch: explicit cwd is required for council-role sessions (role=${options.sessionGroupRole}); refusing to fall back to process.cwd()`,
      );
    }
    const cwd = options.cwd || process.cwd();
    const backendType = options.backendType || "claude";
    let launchModel = options.model;
    // Task A.2: a Codex slug swap decided below, announced once the session
    // is registered (so the orchestrator can resolve its backend type).
    let fallbackAnnouncement: { from: string; to: string } | null = null;

    if (backendType === "codex") {
      // Best-effort verified-model selection: when the models cache is present
      // we upgrade to a known-launchable slug; when it's absent/unavailable
      // (codex never run, fresh machine, CI) we pass the requested model
      // through rather than blocking the spawn. The hard validate-before-kill
      // gate lives on the relaunch path (P1 #2), where a LIVE process is at
      // risk — an initial launch has nothing to strand, so failing loud here
      // would only break fresh-account/CI launches for no protective benefit.
      const resolved = this.resolveCodexLaunchModel(sessionId, options.model);
      if (resolved.ok) {
        launchModel = resolved.model;
        if (resolved.fallbackFrom) {
          fallbackAnnouncement = { from: resolved.fallbackFrom, to: resolved.model };
        }
      }
      this.syncRejectedCodexModels(sessionId, new Set());
    } else {
      // Claude backend: apply pre-spawn substitution for models we know
      // trip an upstream CLI bug (see `broken-model-substitution.ts`).
      // The substitution is silent on the spawn — no crash, no gate — but
      // emits `session:model-substituted` so the orchestrator can surface
      // a browser toast explaining the override. Persisted on
      // `info.model` below so subsequent respawns already carry the
      // substitute and this branch is a no-op on them.
      const sub = resolveModelSubstitution(launchModel);
      if (sub) {
        console.log(
          `[cli-launcher] Substituting broken model ${sub.from} → ${sub.to} at spawn for session ${sessionId}: ${sub.reason}`,
        );
        launchModel = sub.to;
        companionBus.emit("session:model-substituted", {
          sessionId,
          from: sub.from,
          to: sub.to,
          reason: sub.reason,
        });
      }
    }

    const info: SdkSessionInfo = {
      sessionId,
      state: "starting",
      model: launchModel,
      permissionMode: options.permissionMode,
      cwd,
      createdAt: Date.now(),
      backendType,
    };

    if (options.resumeSessionAt) {
      info.resumeSessionAt = options.resumeSessionAt;
      info.forkSession = options.forkSession === true;
    }

    // Council Mode — persist group identity into the SdkSessionInfo so
    // sidebar/store/restart-reconciliation can read the role without
    // re-deriving from coordinator state. Observer system-prompt injection
    // at spawn argv is deferred to a follow-up commit; for now the observer
    // subprocess starts as a plain CLI session and receives its role via
    // the first WS user-message sent by the bridge on checkpoint arrival.
    if (options.sessionGroupId) {
      info.sessionGroupId = options.sessionGroupId;
    }
    if (options.sessionGroupRole) {
      info.sessionGroupRole = options.sessionGroupRole;
    }

    if (backendType === "codex") {
      info.codexInternetAccess = options.codexInternetAccess === true;
      info.codexSandbox = options.codexSandbox;
    }

    // Store sandbox slug if provided
    if (options.sandboxSlug) {
      info.sandboxSlug = options.sandboxSlug;
    }

    // Store container metadata if provided
    if (options.containerId) {
      info.containerId = options.containerId;
      info.containerName = options.containerName;
      info.containerImage = options.containerImage;
      info.containerCwd = options.containerCwd || "/workspace";
    }

    // Council Mode observer spawn config (council review #1 P1#1) is
    // applied uniformly across both backends and reused on relaunch so
    // the council context isn't lost on every non-initial spawn (#4).
    // Stored whenever the caller resolved flags (routes always do), so the
    // per-session choice survives relaunch and outranks a later env change.
    if (options.layers) {
      info.layers = options.layers;
    }
    if (options.kbAutoPrime === true) {
      info.kbAutoPrime = true;
    }
    if (options.autoProceedOnIdle && options.sessionGroupRole === "orchestrator") {
      info.autoProceedOnIdle = {
        idleMs: options.autoProceedOnIdle.idleMs,
        maxIterations: options.autoProceedOnIdle.maxIterations,
      };
    }
    const effectiveOptions = this.applyLayerSpawnOverrides(
      this.buildObserverSpawnOverrides(sessionId, info, {
        ...options,
        model: launchModel,
      }),
    );

    this.sessions.set(sessionId, info);
    if (fallbackAnnouncement) {
      this.announceCodexFallback(
        sessionId,
        fallbackAnnouncement.from,
        fallbackAnnouncement.to,
        "unavailable",
        "The requested model is not in this account's launchable Codex model list.",
      );
    }
    if (effectiveOptions.env) {
      this.sessionEnvs.set(sessionId, { ...effectiveOptions.env });
    }

    // Task 11 — auth-probe spawns (record: false) opt out of recording.
    // Must fire BEFORE the adapter wires its first record() call so the
    // RecorderManager's lazy-create path never opens a file for this id.
    if (effectiveOptions.record === false) {
      this.recorder?.disableForSession(sessionId);
    }

    this.stampCredentialEpoch(info, effectiveOptions);
    if (backendType === "codex") {
      this.spawnCodex(sessionId, info, effectiveOptions);
    } else {
      if (claudeTransportMode() === "stdio") {
        this.spawnClaudeStdio(sessionId, info, effectiveOptions);
      } else {
        this.spawnCLI(sessionId, info, effectiveOptions);
      }
    }
    return info;
  }

  /**
   * Compose the LaunchOptions overrides for a Council Mode observer
   * spawn — applies (a) the observer system-prompt artifact AND (b) the
   * narrow observer tool profile (EC-1). Called from both `launch()` and
   * `relaunch()` so an auto-relaunched observer keeps its role + restrictions.
   *
   * Resolution policy lives in {@link resolveObserverPromptForSpawn} —
   * this method owns ONLY the spawn-options composition. Council Review
   * 2026-05-15-0820 P2 #5 (Fowler): the prior `applyCouncilObserverSpawnConfig`
   * shape grew to ~110 LOC interleaving (i) artifact resolution, (ii) log
   * emission, (iii) options composition. Extracting (i) to its own free
   * function leaves this method as ~40 LOC of straight-line composition;
   * renamed `buildObserverSpawnOverrides` because the new name no longer
   * promises side-effect-heavy "apply" behavior.
   *
   * Returns `options` unchanged when the session isn't an observer.
   */
  private buildObserverSpawnOverrides(
    sessionId: string,
    info: SdkSessionInfo,
    options: LaunchOptions,
  ): LaunchOptions {
    if (options.sessionGroupRole !== "observer") return options;
    try {
      const resolution = resolveObserverPromptForSpawn({
        cwd: options.cwd || info.cwd,
      });

      info.observerPromptSha256 = resolution.artifact.sha256;
      info.observerPromptSource = resolution.artifact.source;
      info.observerPromptVersion = resolution.artifact.version;

      // Council Plan Task 5 + Council Review 2026-05-15-0820 P2 #8/#9:
      // structured WARN log on bundled-fallback path. Operator visibility —
      // workspace-present is the happy path; the bundled branch is an
      // opt-in misconfiguration deserving notice. Path fields are
      // categorical (`present` + `depth`), NOT the raw workspace path —
      // raw paths leaked operator topology if logs egressed to a shared
      // sink (Hunt P3 #4). SHA field renamed `bundledSha256` →
      // `observerPromptSha256` to match `SdkSessionInfo.observerPromptSha256`
      // (Backend P3 #3 — consistent field names across modules).
      // Council Review 2026-05-15-1015 CR-10: switch + never tripwire on
      // the source discriminator. A future "remote"/"cache" source would
      // otherwise silently no-op the WARN-on-fallback branch.
      switch (resolution.artifact.source) {
        case "workspace":
          break;
        case "bundled":
          if (resolution.fallbackReason !== null) {
            log.warn("council.observer-prompt.bundled-fallback", "observer prompt fell back to bundled", {
              event: "council.observer-prompt.bundled-fallback",
              sessionGroupId: options.sessionGroupId,
              sessionId,
              role: "observer",
              expectedPathPresent: resolution.expectedPathPresent,
              expectedPathDepth: resolution.expectedPathDepth,
              observerPromptSha256: resolution.artifact.sha256,
              observerPromptSource: resolution.artifact.source,
              observerPromptVersion: resolution.artifact.version,
              reason: resolution.fallbackReason,
            });
          }
          break;
        default:
          assertExhaustiveObserverPromptSource(resolution.artifact.source);
      }

      // Compose with any orchestrator-side systemPrompt that flowed in
      // (no caller does this today; preserved for forward-compat).
      const composedSystemPrompt = options.systemPrompt
        ? `${resolution.artifact.body}\n\n${options.systemPrompt}`
        : resolution.artifact.body;
      // Caller-supplied allowedTools intersect with the observer profile —
      // never widened.
      const callerAllowed = options.allowedTools ?? [];
      const intersectedAllowed = callerAllowed.length > 0
        ? callerAllowed.filter((t) => OBSERVER_ALLOWED_TOOLS.includes(t))
        : [...OBSERVER_ALLOWED_TOOLS];
      info.permissionMode = OBSERVER_PERMISSION_MODE;
      // Codex ignores the Claude tool allow/deny lists above and spawns with
      // approvalPolicy=never + danger-full-access by default — which would
      // leave the observer prompt as the only guard against writes. The
      // observer's sole write surface is its final reply message (the server
      // records the review), so a read-only sandbox loses nothing and makes
      // the "do not write" rule an enforced boundary (EC-1 at spawn, never
      // widened by the caller's value).
      const codexObserverSandbox = info.backendType === "codex"
        ? { codexSandbox: "read-only" as const }
        : {};
      if (info.backendType === "codex") {
        info.codexSandbox = "read-only";
      }
      return {
        ...options,
        systemPrompt: composedSystemPrompt,
        allowedTools: intersectedAllowed,
        disallowedTools: [...OBSERVER_DISALLOWED_TOOLS],
        permissionMode: OBSERVER_PERMISSION_MODE,
        ...codexObserverSandbox,
      };
    } catch (err) {
      throw new Error(
        `observer spawn config load failed for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * aura-meta-diet C3: fold the layer flags into the spawn options — extra
   * `--disallowedTools` rules (Claude) and the layer directive. Runs AFTER
   * {@link buildObserverSpawnOverrides}, which replaces `disallowedTools`
   * wholesale for the observer profile; the layer rules are added on top,
   * never widening. Default flags → options returned unchanged.
   */
  private applyLayerSpawnOverrides(options: LaunchOptions): LaunchOptions {
    // The observer half is a read-only reviewer with its own prompt — the KB
    // auto-prime directive is for the agent doing the work only.
    const layer = buildLayerSpawnConfig(options.layers, {
      kbAutoPrime: options.kbAutoPrime === true && options.sessionGroupRole !== "observer",
    });
    if (layer.disallowedTools.length === 0 && !layer.systemPrompt) return options;
    return {
      ...options,
      disallowedTools: [...(options.disallowedTools ?? []), ...layer.disallowedTools],
      layerSystemPrompt: layer.systemPrompt,
    };
  }

  /**
   * Relaunch a CLI process for an existing session.
   * Kills the old process if still alive, then spawns a fresh CLI
   * that connects back to the same session in the WsBridge.
   */
  async relaunch(
    sessionId: string,
    opts: { model?: string } = {},
  ): Promise<{ ok: boolean; error?: string }> {
    const info = this.sessions.get(sessionId);
    // EC-19-EXEMPT: session missing entirely — there is no pid/state to
    // clear, so clearPidAndPersist does not apply at this entry guard.
    if (!info) return { ok: false, error: "Session not found" };

    // Council Review 2026-05-15-1015 CR-20 (Subprocess P3): capture the
    // drift baseline BEFORE the old proc is killed. Today's exit handler
    // doesn't clear observerPromptSha256/Source, so the post-kill snapshot
    // is safe by accident — but a future "exit handler clears state"
    // cleanup would silently disable drift detection. Move the snapshot
    // here so the baseline always reflects the pre-relaunch state.
    const previousObserverPromptSha = info.observerPromptSha256;
    const previousObserverPromptSource = info.observerPromptSource;
    const previousObserverPromptVersion = info.observerPromptVersion;

    // Council review P1 #2: for Codex, resolve the requested model BEFORE
    // we kill the live process. If the requested model is stale/unsupported
    // and no launchable fallback exists, abort the relaunch WITHOUT
    // destroying the running session — the user keeps their working session
    // instead of losing it to a doomed relaunch. (Claude has no per-account
    // launch-time model gating here, so this guard is Codex-only.)
    let validatedCodexModel: string | undefined;
    if (info.backendType === "codex") {
      const requestedModel =
        typeof opts.model === "string" && opts.model.trim().length > 0
          ? opts.model.trim()
          : info.model;
      const resolved = this.resolveCodexLaunchModel(sessionId, requestedModel);
      if (!resolved.ok) {
        // EC-19-EXEMPT: pre-kill validation failure. No process was killed
        // and no session state was mutated, so the live session is fully
        // intact. clearPidAndPersist (which nulls pid, flips state to
        // "exited", and fires session:relaunch-exhausted) is for the
        // abandon-the-session paths — applying it here would destroy the
        // very session this guard exists to protect.
        return { ok: false, error: resolved.error };
      }
      validatedCodexModel = resolved.model;
      if (resolved.fallbackFrom) {
        this.announceCodexFallback(
          sessionId,
          resolved.fallbackFrom,
          resolved.model,
          "unavailable",
          "The requested model is not in this account's launchable Codex model list.",
        );
      }
    }

    // Kill old process(es) if still alive.
    // Snapshot both handles first because killing the proxy can trigger the
    // WS session exit handler, which clears `this.processes`.
    const oldProc = this.processes.get(sessionId);
    const oldProxy = this.codexWsProxies.get(sessionId);
    if (oldProxy) {
      try {
        oldProxy.kill("SIGTERM");
        await Promise.race([
          oldProxy.exited,
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      } catch {}
      this.codexWsProxies.delete(sessionId);
    }
    if (oldProc) {
      try {
        oldProc.kill("SIGTERM");
        await Promise.race([
          oldProc.exited,
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      } catch {}
      this.processes.delete(sessionId);
    } else if (info.pid) {
      // EC-45 — a PID from a previous server instance is no proof of
      // identity. The original CLI may have exited and the kernel handed
      // its PID to an unrelated process; an unconditional SIGTERM would be
      // a silent collateral kill. Re-verify at the signal instant and skip
      // the kill on a mismatch/gone verdict.
      if (this.shouldSignalPreviousInstancePid(info)) {
        try { process.kill(info.pid, "SIGTERM"); } catch {}
      }
    }

    // Release any host-mode Codex port claim before picking a new one.
    this.releaseCodexWsPort(info);

    // Pre-flight validation for containerized sessions
    if (info.containerId) {
      const containerLabel = info.containerName || info.containerId.slice(0, 12);
      const containerState = containerManager.isContainerAlive(info.containerId);

      if (containerState === "missing") {
        console.error(`[cli-launcher] Container ${containerLabel} no longer exists for session ${sessionId}`);
        info.exitCode = 1;
        // PLAN T7 (Phase D): structural failure — container is gone and
        // will never come back via the retry budget. Route through
        // `clearPidAndPersist` so `pid` is nulled (kills the boot-probe
        // false-positive chain), `state` flips exited, persist fires,
        // and `session:relaunch-exhausted` fans out for Phase F drain.
        this.clearPidAndPersist(sessionId, "container_missing");
        return {
          ok: false,
          error: `Container "${containerLabel}" was removed externally. Please create a new session.`,
        };
      }

      if (containerState === "stopped") {
        try {
          containerManager.startContainer(info.containerId);
          console.log(`[cli-launcher] Restarted stopped container ${containerLabel} for session ${sessionId}`);
        } catch (e) {
          info.exitCode = 1;
          // PLAN T7 (Phase D): docker startContainer threw — structural
          // failure. Route through `clearPidAndPersist`.
          this.clearPidAndPersist(sessionId, "container_start_failed");
          return {
            ok: false,
            error: `Container "${containerLabel}" is stopped and could not be restarted: ${e instanceof Error ? e.message : String(e)}`,
          };
        }
      }

      // Validate the CLI binary exists inside the container
      const binary = info.backendType === "codex" ? "codex" : "claude";
      if (!containerManager.hasBinaryInContainer(info.containerId, binary)) {
        console.error(`[cli-launcher] "${binary}" not found in container ${containerLabel} for session ${sessionId}`);
        info.exitCode = 127;
        // PLAN T7 (Phase D): CLI binary missing inside the container —
        // structural failure that won't fix itself across retries.
        this.clearPidAndPersist(sessionId, "container_binary_missing");
        return {
          ok: false,
          error: `"${binary}" command not found inside container "${containerLabel}". The container image may need to be rebuilt.`,
        };
      }
    }

    info.state = "starting";

    // Model already validated pre-kill (council review P1 #2). Commit the
    // resolved slug (may be a fallback) now that the relaunch is committed.
    if (info.backendType === "codex" && validatedCodexModel !== undefined) {
      info.model = validatedCodexModel;
    }

    // Claude: apply pre-spawn substitution here too. Cases this catches
    // that `launch()` doesn't: (a) session persisted from a bun version
    // that predates the substitution table, and (b) an explicit
    // `set_model` from the browser that names a broken model (the
    // browser doesn't consult this table). Persisting to info.model
    // means the substitute sticks across future relaunches.
    if (info.backendType !== "codex") {
      const sub = resolveModelSubstitution(info.model);
      if (sub) {
        console.log(
          `[cli-launcher] Substituting broken model ${sub.from} → ${sub.to} on relaunch for session ${sessionId}: ${sub.reason}`,
        );
        info.model = sub.to;
        companionBus.emit("session:model-substituted", {
          sessionId,
          from: sub.from,
          to: sub.to,
          reason: sub.reason,
        });
      }
    }

    const runtimeEnv = reconcileProviderAuthForRelaunch(
      this.sessionEnvs.get(sessionId),
      info.backendType,
      getSettings(),
    );

    // Subprocess P1#4: pass council context back into the relaunch
    // options so the observer prompt + tool restrictions get re-applied
    // by `buildObserverSpawnOverrides` (formerly `applyCouncilObserverSpawnConfig`).
    // Without this, every auto-relaunched observer spawned as a plain
    // unrole-d session with full default tools.
    const baseRelaunchOptions: LaunchOptions = info.backendType === "codex"
      ? {
        model: info.model,
        permissionMode: info.permissionMode,
        cwd: info.cwd,
        codexSandbox: info.codexSandbox,
        codexInternetAccess: info.codexInternetAccess,
        containerId: info.containerId,
        containerName: info.containerName,
        containerImage: info.containerImage,
        containerCwd: info.containerCwd,
        env: runtimeEnv,
        sessionGroupId: info.sessionGroupId,
        sessionGroupRole: info.sessionGroupRole,
        layers: info.layers,
        kbAutoPrime: info.kbAutoPrime,
      }
      : {
        model: info.model,
        permissionMode: info.permissionMode,
        cwd: info.cwd,
        resumeSessionId: info.cliSessionId,
        containerId: info.containerId,
        containerName: info.containerName,
        containerImage: info.containerImage,
        env: runtimeEnv,
        sessionGroupId: info.sessionGroupId,
        sessionGroupRole: info.sessionGroupRole,
        layers: info.layers,
        kbAutoPrime: info.kbAutoPrime,
      };
    // Council Review 2026-05-15-0820 P2 #7: detect drift in observer
    // prompt provenance across the relaunch boundary. Snapshot captured
    // BEFORE the old proc kill (CR-20) — see relaunch() entry. Drift is
    // only observable on the fresh-fallback path; the --resume path is
    // gated below (CR-3).
    let effectiveRelaunchOptions: LaunchOptions;
    try {
      effectiveRelaunchOptions = this.applyLayerSpawnOverrides(
        this.buildObserverSpawnOverrides(sessionId, info, baseRelaunchOptions),
      );
    } catch (err) {
      info.exitCode = 1;
      // Council Review 2026-05-15-0820 P2 #8 (D4): emit `session:relaunch-failed`
      // (NOT `session:exited`). The typed channel exists at
      // `event-bus-types.ts:28` and is already wired in
      // `session-orchestrator.ts:711` to fast-fail the coordinator's
      // reconnecting state through `reconnect_failed → group:degraded`.
      // Without this emit, the coordinator sits in `reconnecting` for the
      // full 45s grace window for a recovery that has zero chance —
      // observer prompt-config will fail identically on every retry.
      if (info.sessionGroupRole === "observer") {
        const reason = `observer-prompt-config-failed: ${err instanceof Error ? err.message : String(err)}`;
        companionBus.emit("session:relaunch-failed", { sessionId, reason });
      }
      // PLAN T7 (Phase D): observer-prompt-config load failure is
      // deterministic — retrying won't fix it. Route through
      // `clearPidAndPersist` so the pid is nulled, state persisted,
      // and Phase F's drain dispatch listener wakes.
      this.clearPidAndPersist(sessionId, "observer_prompt_config_failed");
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    // Council Review 2026-05-15-0820 P2 #7 (D7 / drift detection): when the
    // re-resolved (source, sha) differs from the previous spawn's stamp,
    // emit a structured drift WARN. Operator visibility into a transition
    // that would otherwise be invisible — workspace file appeared, was
    // deleted, or got edited between initial spawn and this relaunch.
    // Identity transitions (same source, same sha) are noise — skip.
    //
    // Council Review 2026-05-15-1015 CR-3: gate on `!resumeSessionId`.
    // On `--resume` the model still sees the prompt baked at original
    // spawn; emitting drift WARN would advertise a transition that did
    // not happen model-side. Drift is only observable on the fresh
    // fallback path (cliSessionId cleared, no resume).
    if (
      info.sessionGroupRole === "observer" &&
      !effectiveRelaunchOptions.resumeSessionId &&
      previousObserverPromptSha !== undefined &&
      previousObserverPromptSource !== undefined &&
      (info.observerPromptSha256 !== previousObserverPromptSha ||
        info.observerPromptSource !== previousObserverPromptSource)
    ) {
      const crossedSourceBoundary = info.observerPromptSource !== previousObserverPromptSource;
      log.warn("council.observer-prompt.source-drift", "observer prompt source drifted across relaunch", {
        event: "council.observer-prompt.source-drift",
        sessionGroupId: info.sessionGroupId,
        sessionId,
        role: "observer",
        backend: info.backendType,
        previous: {
          sha256: previousObserverPromptSha,
          source: previousObserverPromptSource,
          version: previousObserverPromptVersion,
        },
        current: {
          sha256: info.observerPromptSha256,
          source: info.observerPromptSource,
          version: info.observerPromptVersion,
        },
        cause: "session_exited",
        crossedSourceBoundary,
      });
      // Council Review 2026-05-15-1015 CR-17 (Hunt P3): hard refusal on
      // workspace↔bundled source crossing. The transition swaps the
      // observer's role definition, tool policy, and review schema —
      // potentially in response to hostile workspace mutation on a
      // multi-tenant host. Operator must restart the group to acknowledge
      // the policy change. SHA-only drift within the same source
      // (workspace artifact edited in place) stays WARN-only.
      if (crossedSourceBoundary) {
        info.exitCode = 1;
        const reason = `observer-prompt-source-drift-refused: ${previousObserverPromptSource} → ${info.observerPromptSource}`;
        companionBus.emit("session:relaunch-failed", { sessionId, reason });
        // PLAN T7 (Phase D): operator must restart the group to ack the
        // policy change; we route through `clearPidAndPersist` to
        // surface the structural failure to Phase F's drain listener.
        this.clearPidAndPersist(sessionId, "observer_prompt_source_drift_refused");
        return { ok: false, error: reason };
      }
      // Same-source sha drift on a codex observer: spawnCodex resumes the
      // thread (threadId = info.cliSessionId) and the updated prompt rides
      // along as developerInstructions on thread/resume — but the resumed
      // history still contains the OLD instructions plus replies the model
      // made under them, and the model keeps following that stale contract
      // (observed live, grp_879b81b6 2026-10-15). Drop the thread so the
      // fresh spawn goes through thread/start with only the new
      // instructions in context. Claude is untouched: its observer
      // relaunch resumes via --resume with the prompt baked at spawn
      // (CR-3), so a mid-thread instruction swap cannot happen there.
      if (info.backendType === "codex") {
        const droppedThreadId = info.cliSessionId;
        info.cliSessionId = undefined;
        log.info(
          "council.observer-prompt.fresh-thread",
          "observer prompt drifted in place — dropping codex thread for a fresh start",
          {
            event: "council.observer-prompt.fresh-thread",
            sessionGroupId: info.sessionGroupId,
            sessionId,
            role: "observer",
            droppedThreadId,
          },
        );
      }
    }
    this.binaryNotFound.delete(sessionId);
    this.stampCredentialEpoch(info, effectiveRelaunchOptions);
    if (info.backendType === "codex") {
      this.spawnCodex(sessionId, info, effectiveRelaunchOptions);
    } else {
      if (claudeTransportMode() === "stdio") {
        this.spawnClaudeStdio(sessionId, info, effectiveRelaunchOptions);
      } else {
        this.spawnCLI(sessionId, info, effectiveRelaunchOptions);
      }
    }
    if (this.binaryNotFound.delete(sessionId)) {
      this.clearPidAndPersist(sessionId, "host_binary_missing");
      return { ok: false, error: `${info.backendType === "codex" ? "Codex" : "Claude"} CLI binary not found in PATH` };
    }
    return { ok: true };
  }

  /** Forward declaration for the relaunch options builder. Defined as a
   *  type alias so the `LaunchOptions` extension stays in one place. */
  // (none — uses LaunchOptions directly above)

  /**
   * Get all sessions in "starting" state (awaiting CLI WebSocket connection).
   */
  getStartingSessions(): SdkSessionInfo[] {
    return Array.from(this.sessions.values()).filter((s) => s.state === "starting");
  }

  /**
   * Build the Claude Code argv for either transport.
   *
   * `sdkUrl === null` selects the stdio control channel: no `--sdk-url`, no
   * `-p ""`. Everything else — model, permission mode, tool gates, observer
   * system prompt, `--resume` — is transport-independent and shared, so the
   * two spawn paths cannot drift apart.
   */
  private buildClaudeArgs(
    sessionId: string,
    info: SdkSessionInfo,
    options: LaunchOptions,
    isContainerized: boolean,
    sdkUrl: string | null,
  ): string[] {
    // Claude Code rejects bypassPermissions when running with root/sudo.
    // Container sessions are downgraded by default; host sessions are only
    // downgraded when this server itself runs as root.
    let effectivePermissionMode = options.permissionMode;
    const isRootProcess = typeof process.getuid === "function" && process.getuid() === 0;
    const shouldDowngradeContainerBypass =
      isContainerized
      && options.permissionMode === "bypassPermissions"
      && process.env.COMPANION_FORCE_BYPASS_IN_CONTAINER !== "1";
    const shouldDowngradeRootBypass =
      !isContainerized
      && isRootProcess
      && options.permissionMode === "bypassPermissions"
      && process.env.COMPANION_FORCE_BYPASS_AS_ROOT !== "1";

    if (shouldDowngradeContainerBypass || shouldDowngradeRootBypass) {
      const scope = isContainerized ? "container" : "root";
      console.warn(
        `[cli-launcher] Session ${sessionId}: downgrading ${scope} permission mode ` +
        `from bypassPermissions to acceptEdits.`,
      );
      effectivePermissionMode = "acceptEdits";
      info.permissionMode = "acceptEdits";
    }

    const args: string[] = [
      // WS transport only. A current CLI (>= 2.1.121) rejects this flag for
      // any non-Anthropic host, which is why stdio passes null here.
      ...(sdkUrl ? ["--sdk-url", sdkUrl] : []),
      "--print",
      "--output-format", "stream-json",
      "--input-format", "stream-json",
      // Required on newer Claude Code versions to emit streaming chunk events.
      "--include-partial-messages",
      "--verbose",
    ];

    if (options.model) {
      args.push("--model", options.model);
    }
    if (effectivePermissionMode) {
      args.push("--permission-mode", effectivePermissionMode);
    }
    if (options.allowedTools) {
      for (const tool of options.allowedTools) {
        args.push("--allowedTools", tool);
      }
    }
    if (options.resumeSessionAt) {
      args.push("--resume-session-at", options.resumeSessionAt);
    }
    if (options.forkSession) {
      args.push("--fork-session");
    }
    // Council Mode observer-role wiring (council review #1): the prompt
    // body + tool restrictions are populated by `launch()` BEFORE
    // dispatch so both Claude and Codex receive them; spawnCLI consumes
    // `options.systemPrompt` and `options.disallowedTools` for its
    // backend-specific argv shape.
    //
    // Council Review 2026-05-15-1015 CR-3 (Subprocess P2 → P1): skip on
    // `--resume`. Claude `--resume` bakes the system prompt at the
    // original spawn; re-emitting `--append-system-prompt` on resume has
    // no runtime effect on the model but would make the drift WARN lie
    // about provenance ("source transitioned" when the model still sees
    // the old prompt). Only the fresh-fallback path (uptime<5000ms
    // cleared cliSessionId → no resume) actually re-applies the prompt.
    //
    // aura-meta-diet C3: the layer-flag directive rides the same flag (one
    // `--append-system-prompt` — a second occurrence would override the
    // first) and obeys the same skip-on-resume rule. FIX-C3-1 verified the
    // skip is safe (Claude Code 2.1.283): the CLI writes a `prompt_snapshot`
    // attachment into the transcript and a flag-less `--resume` still answers
    // from the original appended prompt. `--disallowedTools` is re-emitted
    // below on every spawn. Codex re-sends it on thread/resume instead
    // (`CodexAdapter.threadInstructionParams`).
    const appendedSystemPrompt = composeSystemPrompt(
      options.sessionGroupRole === "observer" ? options.systemPrompt : undefined,
      options.layerSystemPrompt,
    );
    if (appendedSystemPrompt && !options.resumeSessionId) {
      args.push("--append-system-prompt", appendedSystemPrompt);
    }
    if (options.disallowedTools && options.disallowedTools.length > 0) {
      for (const tool of options.disallowedTools) {
        args.push("--disallowedTools", tool);
      }
    }
    // Session-only plugin with the Aura toolkit; re-passed on every spawn
    // (resume included) so the decision persisted at first spawn holds.
    if (options.skillPluginDir) {
      args.push("--plugin-dir", options.skillPluginDir);
    }

    // Relaunch restores the CLI's conversation context. This is what makes a
    // session resume where it stopped after the transport (or the server) died.
    if (options.resumeSessionId) {
      args.push("--resume", options.resumeSessionId);
    }

    // WS transport: `-p ""` is what selects headless mode when the prompt
    // arrives over the socket. stdio MUST NOT pass it — the empty positional
    // would be consumed as the turn and the CLI would exit before reading
    // stdin, which is exactly the "spawns then immediately exits" shape.
    if (sdkUrl) {
      args.push("-p", "");
    }

    return args;
  }

  /**
   * Build the OS-level spawn command for a Claude CLI session (host or
   * container). Shared by both transports so the docker-exec shape, PATH
   * enrichment and env-unset discipline cannot drift between them.
   */
  private buildClaudeSpawnCommand(
    info: SdkSessionInfo,
    options: LaunchOptions,
    binary: string,
    args: string[],
    isContainerized: boolean,
  ): { spawnCmd: string[]; spawnEnv: Record<string, string | undefined>; spawnCwd: string | undefined } {
    options = { ...options, env: browserLifecycleEnv(info.sessionId, options.env, process.env, isContainerized) };
    let spawnCmd: string[];
    let spawnEnv: Record<string, string | undefined>;
    let spawnCwd: string | undefined;

    if (isContainerized) {
      // Run CLI inside the container via docker exec -i.
      // Keeping stdin open avoids premature EOF-driven exits in SDK mode.
      // Environment variables are passed via -e flags to docker exec.
      const dockerArgs = ["docker", "exec", "-i"];

      // Pass env vars via -e flags
      if (options.env) {
        for (const [k, v] of Object.entries(options.env)) {
          // undefined value = explicit unset (P2 #7): pass `KEY=` so the
          // container does not inherit a stale value either.
          dockerArgs.push("-e", v === undefined ? `${k}=` : `${k}=${v}`);
        }
      }
      // Ensure CLAUDECODE is unset inside container
      dockerArgs.push("-e", "CLAUDECODE=");

      dockerArgs.push(options.containerId!);
      // Use a login shell so ~/.bashrc is sourced and nvm/bun/deno/etc are on PATH
      const innerCmd = [binary, ...args].map(a => `'${a.replace(/'/g, "'\\''")}'`).join(" ");
      dockerArgs.push("bash", "-lc", innerCmd);

      spawnCmd = dockerArgs;
      // Host env for the docker CLI itself
      spawnEnv = { ...process.env, PATH: getEnrichedPath() };
      spawnCwd = undefined; // cwd is set inside the container via -w at creation
    } else {
      // Host-based spawn (original behavior)
      // On Windows, .cmd/.bat files cannot be spawned directly by Bun.spawn;
      // they must be invoked via cmd.exe /c.
      const isCmdScript = process.platform === "win32" && (binary.endsWith(".cmd") || binary.endsWith(".bat"));
      spawnCmd = isCmdScript ? ["cmd.exe", "/c", binary, ...args] : [binary, ...args];
      spawnEnv = {
        ...process.env,
        CLAUDECODE: undefined,
        ...options.env,
        PATH: getEnrichedPath(),
      };
      spawnCwd = info.cwd;
    }

    return { spawnCmd, spawnEnv, spawnCwd };
  }

  /**
   * Sessions whose most recent spawn attempt found no CLI binary. Every spawn
   * function checks the binary before its first await, so a caller can read
   * this right after the (sync-started) spawn call. `relaunch` uses it to
   * return `ok: false` — reporting success here reset the crash budget and
   * let a missing binary retry forever.
   */
  private readonly binaryNotFound = new Set<string>();

  private markBinaryNotFound(sessionId: string, info: SdkSessionInfo, binary: string): void {
    console.error(`[cli-launcher] Binary "${binary}" not found in PATH`);
    this.binaryNotFound.add(sessionId);
    info.state = "exited";
    info.exitCode = 127;
    this.persistState();
  }

  private spawnCLI(sessionId: string, info: SdkSessionInfo, options: LaunchOptions): void {
    const isContainerized = !!options.containerId;

    // For containerized sessions, the CLI binary lives inside the container.
    // For host sessions, resolve the binary on the host.
    let binary = options.claudeBinary || "claude";
    if (!isContainerized) {
      const resolved = resolveBinary(binary);
      if (resolved) {
        binary = resolved;
      } else {
        this.markBinaryNotFound(sessionId, info, binary);
        return;
      }
    }

    // Allow overriding the host alias used by containerized Claude sessions.
    // Useful when host.docker.internal is unavailable in a given Docker setup.
    const containerSdkHost = (process.env.COMPANION_CONTAINER_SDK_HOST || "host.docker.internal").trim()
      || "host.docker.internal";

    // When running inside a container, the SDK URL should target the host alias
    // so the CLI can connect back to the Hono server running on the host.
    const sdkUrl = isContainerized
      ? `ws://${containerSdkHost}:${this.port}/ws/cli/${sessionId}`
      : `ws://localhost:${this.port}/ws/cli/${sessionId}`;

    options = this.applyClaudeSkillExposure(sessionId, info, options, binary, isContainerized);
    const args = this.buildClaudeArgs(sessionId, info, options, isContainerized, sdkUrl);

    const { spawnCmd, spawnEnv, spawnCwd } = this.buildClaudeSpawnCommand(
      info, options, binary, args, isContainerized,
    );

    console.log(
      `[cli-launcher] Spawning session ${sessionId}${isContainerized ? " (container)" : ""}: ` +
      sanitizeSpawnArgsForLog(spawnCmd),
    );

    const proc = Bun.spawn(spawnCmd, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdout: "pipe",
      stderr: "pipe",
    });

    info.pid = proc.pid;
    this.processes.set(sessionId, proc);
    // PLAN T7 (Phase D): persist the spawn-time identity anchor — pid +
    // processStartMs + argv hash — to `<sessionId>.runtime.json`.
    // Boot-recovery + orphan-reaper read this to authoritatively
    // classify the running process across bun restarts. Errors are
    // logged but don't fail the spawn (sidecar is forensic forward-
    // recovery, not a hard prerequisite).
    this.writeRuntimeSidecarForSpawn(sessionId, proc.pid, spawnCmd);

    // Stream stdout/stderr for debugging
    this.pipeOutput(sessionId, proc);

    // Monitor process exit
    const spawnedAt = Date.now();
    proc.exited.then((exitCode) => {
      console.log(`[cli-launcher] Session ${sessionId} exited (code=${exitCode})`);
      const session = this.sessions.get(sessionId);
      if (session) {
        session.state = "exited";
        session.exitCode = exitCode;

        // A fast death while resuming is suspicious but not conclusive — only
        // discard cliSessionId after RESUME_FAILURE_THRESHOLD consecutive ones,
        // so a transient/version hiccup doesn't destroy the conversation ref.
        const uptime = Date.now() - spawnedAt;
        const resumeThreshold = this.resolveResumeFailureThreshold(session);
        if (shouldClearResumeAfterExit(session, uptime, !!options.resumeSessionId, resumeThreshold)) {
          console.error(`[cli-launcher] Session ${sessionId} exited immediately after --resume (${uptime}ms) ${session.resumeImmediateFailures}x (threshold=${resumeThreshold}). Clearing cliSessionId for fresh start.`);
          session.cliSessionId = undefined;
        } else if (uptime < 5000 && options.resumeSessionId) {
          console.error(`[cli-launcher] Session ${sessionId} exited immediately after --resume (${uptime}ms), attempt ${session.resumeImmediateFailures}/${resumeThreshold}. Preserving cliSessionId for retry.`);
        }
      }
      this.processes.delete(sessionId);
      this.persistState();
      companionBus.emit("session:exited", { sessionId, exitCode });
    });

    this.persistState();
  }


  /**
   * Spawn a Claude Code CLI session over its own stdin/stdout pipes.
   *
   * This is the transport for a current CLI. Claude Code >= 2.1.121 rejects
   * `--sdk-url` for any host outside a compiled-in Anthropic allowlist, so the
   * WebSocket control channel in {@link spawnCLI} cannot be used with it at
   * all — every spawn dies with `--sdk-url rejected` before emitting a frame.
   * The stream-json protocol carried over stdio is identical, including
   * `--resume`, so only the pipe ends differ.
   *
   * Trade-off versus the WebSocket transport: pipes die with this process, so
   * a stdio session cannot survive a server restart and reconnect. The session
   * record keeps `cliSessionId`, so the next message relaunches it with
   * `--resume` and the conversation continues where it stopped.
   */
  private spawnClaudeStdio(sessionId: string, info: SdkSessionInfo, options: LaunchOptions): void {
    const isContainerized = !!options.containerId;

    let binary = options.claudeBinary || "claude";
    if (!isContainerized) {
      const resolved = resolveBinary(binary);
      if (resolved) {
        binary = resolved;
      } else {
        this.markBinaryNotFound(sessionId, info, binary);
        return;
      }
    }

    // The adapter must be built by the bridge (it owns the idle-clock
    // closures), so refuse to spawn a child we could not wire up rather than
    // leaking an orphan that talks to nobody.
    const opener = this.stdioCliOpener;
    if (!opener) {
      console.error(
        `[cli-launcher] No stdio CLI opener wired; cannot spawn session ${sessionId}`,
      );
      info.state = "exited";
      info.exitCode = 1;
      this.persistState();
      return;
    }

    options = this.applyClaudeSkillExposure(sessionId, info, options, binary, isContainerized);
    const args = this.buildClaudeArgs(sessionId, info, options, isContainerized, null);
    const { spawnCmd, spawnEnv, spawnCwd } = this.buildClaudeSpawnCommand(
      info, options, binary, args, isContainerized,
    );

    console.log(
      `[cli-launcher] Spawning session ${sessionId} (stdio${isContainerized ? ", container" : ""}): ` +
      sanitizeSpawnArgsForLog(spawnCmd),
    );

    const proc = Bun.spawn(spawnCmd, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    info.pid = proc.pid;
    this.processes.set(sessionId, proc);
    this.writeRuntimeSidecarForSpawn(sessionId, proc.pid, spawnCmd);

    const stdin = proc.stdin;
    if (!stdin || typeof stdin === "number") {
      console.error(`[cli-launcher] Session ${sessionId}: stdin pipe unavailable`);
      try { proc.kill("SIGTERM"); } catch {}
      info.state = "exited";
      info.exitCode = 1;
      this.processes.delete(sessionId);
      this.persistState();
      return;
    }

    const transport = new StdioCliTransport(stdin, sessionId);
    // Tell the adapter whether this spawn is resuming a prior transcript so it
    // can pick the longer init-frame canary deadline. Source of truth is the
    // real argv we just built — a resume replays the transcript + makes its
    // first API round-trip before `system.init`, legitimately blowing past the
    // 30s cold deadline on a large transcript / slow API.
    const isResume = args.includes("--resume");
    // Same source of truth for the model this process actually runs: the
    // bridge baselines model-switch persistence on it (`Session.launcherModel`).
    const modelIdx = args.indexOf("--model");
    const spawnModel = modelIdx >= 0 ? args[modelIdx + 1] : undefined;
    const adapter = opener(sessionId, transport, { resume: isResume, spawnModel });

    // stdout carries the protocol, so it is pumped into the adapter rather
    // than logged. Line buffering happens inside pumpStdoutLines — a pipe can
    // split a JSON frame at any byte, unlike a WebSocket message.
    const stdout = proc.stdout;
    if (stdout && typeof stdout !== "number") {
      let sawFirstFrame = false;
      const stdoutLabel = `cli.stdout:${sessionId.slice(0, 8)}`;
      void pumpStdoutLines(
        stdout,
        (chunk) => {
          // Transport-open is not liveness here: unlike the WS path, where the
          // CLI dialling back proves it launched, an open pipe proves only
          // that fork() succeeded — a CLI that dies on a rejected flag would
          // still read as "connected". The first frame is the real signal.
          if (!sawFirstFrame) {
            sawFirstFrame = true;
            this.markConnected(sessionId);
          }
          try {
            trackSync(stdoutLabel, () => adapter.handleRawMessage(chunk));
          } catch (err) {
            console.error(`[cli-launcher] Session ${sessionId}: handleRawMessage threw:`, err);
          }
        },
        (err) => {
          console.error(`[cli-launcher] Session ${sessionId}: stdout pump error:`, err);
        },
      );
    }

    // stderr stays diagnostic — this is where `--sdk-url rejected` and other
    // startup failures surface.
    const stderr = proc.stderr;
    if (stderr && typeof stderr !== "number") {
      this.pipeStream(sessionId, stderr, "stderr");
    }

    const spawnedAt = Date.now();
    proc.exited.then((exitCode) => {
      console.log(`[cli-launcher] Session ${sessionId} exited (code=${exitCode})`);
      // Writing to a dead pipe throws EPIPE, so mark rather than close.
      transport.markClosed();
      adapter.handleTransportClose();

      const session = this.sessions.get(sessionId);
      if (session) {
        session.state = "exited";
        session.exitCode = exitCode;

        // Immediate exit under --resume *may* mean the resume target was
        // rejected (rolled-over history, deleted jsonl), but it looks identical
        // to a version/transport mismatch or transient error — most acutely at
        // the stdio-transport cutover. Only clear cliSessionId after
        // RESUME_FAILURE_THRESHOLD consecutive fast deaths so one bad spawn
        // doesn't permanently strand the conversation.
        const uptime = Date.now() - spawnedAt;
        const resumeThreshold = this.resolveResumeFailureThreshold(session);
        if (shouldClearResumeAfterExit(session, uptime, !!options.resumeSessionId, resumeThreshold)) {
          console.error(
            `[cli-launcher] Session ${sessionId} exited immediately after --resume (${uptime}ms) ${session.resumeImmediateFailures}x (threshold=${resumeThreshold}). ` +
            `Clearing cliSessionId for fresh start.`,
          );
          session.cliSessionId = undefined;
        } else if (uptime < 5000 && options.resumeSessionId) {
          console.error(
            `[cli-launcher] Session ${sessionId} exited immediately after --resume (${uptime}ms), ` +
            `attempt ${session.resumeImmediateFailures}/${resumeThreshold}. Preserving cliSessionId for retry.`,
          );
        }
      }
      this.processes.delete(sessionId);
      this.persistState();
      companionBus.emit("session:exited", { sessionId, exitCode });
    });

    this.persistState();
  }

  /** Root of the Aura skill-pack tree; a seam for tests. */
  skillPackRoot = DEFAULT_PACK_ROOT;
  /** `--plugin-dir` support of a Claude binary; a seam for tests. */
  probeClaudePluginDir: (binary: string) => boolean = claudeSupportsPluginDir;
  /** Run a command inside a container (Codex add-only copies); a seam for tests. */
  containerExec: (containerId: string, cmd: string[]) => string = (id, cmd) => containerManager.execInContainer(id, cmd);
  /** Was the container created with the read-only skill-pack mount (B5)? A seam for tests. */
  containerHasPack: (containerId: string) => boolean = (id) => containerManager.hasSkillPackMount(id);
  /** `--plugin-dir` support of the Claude binary INSIDE a container; cached per container + binary. */
  probeContainerPluginDir: (containerId: string, binary: string) => boolean = (id, bin) =>
    claudeSupportsPluginDir(`container:${id}\0${bin}`, () => {
      try {
        return containerManager.execInContainer(id, ["bash", "-lc", `${bin} --help`]);
      } catch {
        return null;
      }
    });

  /** The `uiux` layer for this spawn. Observers are read-only reviewers: no toolkit. */
  private uiuxWanted(options: LaunchOptions): boolean {
    return options.layers?.uiux !== false && options.sessionGroupRole !== "observer";
  }

  /** Decide once (first spawn) and persist; later spawns reuse the stored decision. */
  private decideOnce(
    info: SdkSessionInfo,
    decide: () => SkillExposure,
  ): SkillExposure {
    if (info.skillExposure) return info.skillExposure;
    const exposure = decide();
    info.skillExposure = exposure;
    log.info("skill-exposure", "toolkit exposure decided", {
      event: "skill_exposure.decided",
      sessionId: info.sessionId,
      backend: exposure.backend,
      status: exposure.status,
      reason: exposure.reason,
      version: exposure.version,
      provided: providedNames(exposure),
    });
    this.persistState();
    return exposure;
  }

  /**
   * Claude: expose the toolkit as a session-only plugin (`--plugin-dir`), never
   * by writing into the user's `~/.claude`. Names the user already has (user
   * or project skills dir) are not provided — the user's skill wins.
   */
  private applyClaudeSkillExposure(
    sessionId: string,
    info: SdkSessionInfo,
    options: LaunchOptions,
    binary: string,
    isContainerized: boolean,
  ): LaunchOptions {
    try {
      const exposure = this.decideOnce(info, () => {
        const pack = readCurrentPack(this.skillPackRoot);
        const configDir = this.claudeConfigDir(options);
        const existing = "error" in pack ? [] : [
          ...listExistingSkills(join(configDir, "skills"), pack.manifest),
          ...listExistingSkills(join(info.cwd, ".claude", "skills"), pack.manifest),
        ];
        // Containers: only one created with the read-only pack mount can see the
        // exposure; its own CLI is the one probed for --plugin-dir.
        const mounted = isContainerized && !("error" in pack) && !!options.containerId && this.containerHasPack(options.containerId);
        return decideSkillExposure({
          backend: "claude",
          enabled: this.uiuxWanted(options),
          containerized: isContainerized,
          containerPackMounted: mounted,
          // Probed only when a pack exists: no `--help` spawn on installs without one.
          cliSupportsPluginDir: !("error" in pack) && (isContainerized
            ? mounted && this.probeContainerPluginDir(options.containerId!, binary)
            : this.probeClaudePluginDir(binary)),
          pack,
          existing,
        });
      });
      const names = providedNames(exposure);
      if (exposure.backend !== "claude" || !exposure.version || names.length === 0) return options;
      const built = ensurePluginExposure({ root: this.skillPackRoot, version: exposure.version, names });
      if ("error" in built) {
        log.warn("skill-exposure", "toolkit plugin dir unavailable for this spawn", {
          event: "skill_exposure.plugin_dir_failed", sessionId, version: exposure.version, error: built.error,
        });
        this.setDeliveryError(exposure, built.error);
        return options;
      }
      exposure.pluginDir = built.dir;
      this.setDeliveryError(exposure, undefined);
      return {
        ...options,
        skillPluginDir: built.dir,
        // A skill script must not drop __pycache__ next to itself (B1 observer STOP).
        env: {
          ...options.env,
          PYTHONDONTWRITEBYTECODE: "1",
          // Same order the decision listed them in (user dir, then project).
          ...this.catalogEnv(exposure, [
            join(this.claudeConfigDir(options), "skills", COUNCIL_CATALOG_NAME),
            join(info.cwd, ".claude", "skills", COUNCIL_CATALOG_NAME),
          ]),
        },
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.warn("skill-exposure", "toolkit exposure failed; spawning without it", {
        event: "skill_exposure.failed", sessionId, error,
      });
      if (info.skillExposure) this.setDeliveryError(info.skillExposure, error);
      return options;
    }
  }

  private claudeConfigDir(options: LaunchOptions): string {
    return options.env?.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  }

  /** `AURA_COUNCIL_CATALOG_DIR` → the catalog this session should read (Aura's, or the user's own). */
  private catalogEnv(exposure: SkillExposure, userCandidates: string[]): Record<string, string> {
    const dir = councilCatalogDir(exposure, this.skillPackRoot, userCandidates);
    return dir ? { [COUNCIL_CATALOG_ENV]: dir } : {};
  }

  /** Record (or clear) a delivery failure on the persisted decision; persist only on change. */
  private setDeliveryError(exposure: SkillExposure, error: string | undefined): void {
    if (exposure.deliveryError === error) return;
    if (error === undefined) delete exposure.deliveryError;
    else exposure.deliveryError = error.slice(0, 300);
    this.persistState();
  }

  /**
   * Codex: converge `<CODEX_HOME>/skills` (Aura-managed per-session home, never
   * the user's ~/.codex) on the decision — marked read-only copies of provided
   * skills; Aura copies of anything else (toolkit off included) are removed.
   * Dirs that are not provably Aura's are never touched (skill-pack.syncCopies).
   */
  /**
   * Codex inside a container: the container's CODEX_HOME is a tmpfs the host cannot
   * read, so copies are add-only (skill-pack.containerCopyScript) and names already
   * there — seeded from the user's ~/.codex — are the user's. Needs the read-only
   * same-path pack mount; older containers stay unavailable.
   */
  private applyContainerCodexSkillExposure(sessionId: string, info: SdkSessionInfo, options: LaunchOptions): LaunchOptions {
    const id = options.containerId;
    if (!id) return options;
    const parent = `${CONTAINER_CODEX_HOME}/skills`;
    try {
      const exposure = this.decideOnce(info, () => {
        const pack = readCurrentPack(this.skillPackRoot);
        const mounted = !("error" in pack) && this.containerHasPack(id);
        const existing = mounted
          ? this.containerExec(id, ["sh", "-c", `ls -A ${parent} 2>/dev/null || true`]).split("\n").filter((n) => n && !n.startsWith("."))
              .map((name) => ({ name, frontmatterName: null, ownership: { owner: "user" as const, reason: "already in the container's CODEX_HOME" } }))
          : [];
        return decideSkillExposure({
          backend: "codex", enabled: this.uiuxWanted(options), containerized: true,
          containerPackMounted: mounted, pack, existing,
        });
      });
      const names = providedNames(exposure);
      if (exposure.status !== "on" || !exposure.version || names.length === 0) return options;
      const packDir = join(this.skillPackRoot, "versions", exposure.version);
      const v = verifyVersionDir(packDir);
      if ("errors" in v) {
        this.setDeliveryError(exposure, `version ${exposure.version}: ${v.errors.slice(0, 3).join("; ")}`);
        return options;
      }
      this.containerExec(id, ["sh", "-c", containerCopyScript({ packDir, parent, manifest: v.manifest, names })]);
      this.setDeliveryError(exposure, undefined);
      return { ...options, env: { ...options.env, PYTHONDONTWRITEBYTECODE: "1", ...this.catalogEnv(exposure, []) } };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.warn("skill-exposure", "Codex container toolkit copy failed; spawning without it", {
        event: "skill_exposure.failed", sessionId, error,
      });
      if (info.skillExposure) this.setDeliveryError(info.skillExposure, error);
      return options;
    }
  }

  private applyCodexSkillExposure(
    sessionId: string,
    info: SdkSessionInfo,
    options: LaunchOptions,
    codexHome: string,
    isContainerized: boolean,
  ): LaunchOptions {
    if (isContainerized) return this.applyContainerCodexSkillExposure(sessionId, info, options);
    const parent = join(codexHome, "skills");
    try {
      const exposure = this.decideOnce(info, () => {
        const pack = readCurrentPack(this.skillPackRoot);
        return decideSkillExposure({
          backend: "codex",
          enabled: this.uiuxWanted(options),
          containerized: false,
          pack,
          existing: "error" in pack ? [] : listExistingSkills(parent, pack.manifest),
        });
      });
      const names = providedNames(exposure);
      if (exposure.backend !== "codex" || !exposure.version || names.length === 0) {
        // Off / unavailable / nothing provided: remove only Aura's own copies.
        if (existsSync(parent)) syncCopies({ parent, packDir: "", manifest: { entries: [] }, plan: [] });
        return options;
      }
      const packDir = join(this.skillPackRoot, "versions", exposure.version);
      const v = verifyVersionDir(packDir);
      if ("errors" in v) {
        log.warn("skill-exposure", "decided pack version no longer verifies; Codex copies left as they are", {
          event: "skill_exposure.version_missing", sessionId, version: exposure.version, errors: v.errors.slice(0, 3),
        });
        this.setDeliveryError(exposure, `version ${exposure.version}: ${v.errors.slice(0, 3).join("; ")}`);
        return options;
      }
      syncCopies({
        parent,
        packDir,
        manifest: v.manifest,
        plan: exposure.items.map((i) => ({ name: i.name, outcome: i.outcome === "provide" ? "provide" : "disabled", reasons: i.reasons })),
      });
      this.setDeliveryError(exposure, undefined);
      return { ...options, env: { ...options.env, PYTHONDONTWRITEBYTECODE: "1", ...this.catalogEnv(exposure, [join(parent, COUNCIL_CATALOG_NAME)]) } };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.warn("skill-exposure", "Codex toolkit sync failed; spawning without changes", {
        event: "skill_exposure.failed", sessionId, error,
      });
      if (info.skillExposure) this.setDeliveryError(info.skillExposure, error);
      return options;
    }
  }

  /**
   * Spawn a Codex app-server subprocess for a session.
   * Transport (stdio vs WebSocket) is selected by `COMPANION_CODEX_TRANSPORT`.
   */
  /**
   * Credential hooks for a host Codex session (LLM auth task 11), taken right
   * after `prepareCodexHome`: the generation the session launched with (for
   * "stale copy" vs "dead primary") and the provider-evidence sink for the
   * Codex status. Metadata only, except the primary's fingerprint, which the
   * status locator already derives. Containers have their own CODEX_HOME →
   * no hooks (classifier says "could not compare").
   */
  private codexCredentialHooks(codexHome: string, isContainerized: boolean): Pick<CodexAdapterOptions, "credentialGeneration" | "onProviderCheck"> {
    if (isContainerized) return {};
    const primaryHome = getLegacyCodexHome();
    const primaryPath = join(primaryHome, "auth.json");
    const sessionPath = join(codexHome, "auth.json");
    const launch = captureCredentialGeneration(sessionPath);
    const readsPrimary = (): boolean => {
      const a = statGeneration(sessionPath);
      const b = statGeneration(primaryPath);
      return a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;
    };
    const fingerprint = readsPrimary() ? locateCodexAuth({ ...process.env, CODEX_HOME: primaryHome })?.credentialFingerprint ?? null : null;
    return {
      credentialGeneration: () => compareCredentialGeneration({ launch, sessionAuthPath: sessionPath, primaryAuthPath: primaryPath }),
      // Vouch for the primary only while this session still reads it: once an
      // in-session refresh replaced the symlink, its answers prove its own copy.
      onProviderCheck: fingerprint
        ? (checkedAt) => { if (readsPrimary()) recordCodexProviderEvidence({ checkedAt, credentialFingerprint: fingerprint }); }
        : undefined,
    };
  }

  private prepareCodexHome(codexHome: string, sessionId?: string): void {
    mkdirSync(codexHome, { recursive: true });
    // LLM auth task 13 (B-P1-3): the previous process of this session ran on
    // an older sign-in epoch → its own auth.json copy predates the promotion,
    // whatever its mtime says (it may have refreshed during the sign-in).
    const epochBefore = sessionId !== undefined ? this.credentialEpochBeforeSpawn.get(sessionId) : undefined;
    if (sessionId !== undefined) this.credentialEpochBeforeSpawn.delete(sessionId);
    let copyPredatesSignIn = false;
    if (epochBefore !== undefined) {
      try {
        copyPredatesSignIn = epochBefore < this.credentialEpochOf("codex");
      } catch {
        copyPredatesSignIn = false;
      }
    }

    const legacyHome = getLegacyCodexHome();
    if (resolve(legacyHome) === resolve(codexHome) || !existsSync(legacyHome)) {
      return;
    }

    // Bootstrap only the user-level artifacts Codex needs (auth/config/skills),
    // while intentionally skipping sessions/sqlite to avoid stale rollout indexes.
    const fileSeeds = ["auth.json", "config.toml", "models_cache.json", "version.json"];
    for (const name of fileSeeds) {
      try {
        const src = join(legacyHome, name);
        const dest = join(codexHome, name);
        if (!existsSync(src)) continue;

        // auth.json is SHARED, not copied. OAuth refresh tokens are single-use
        // and rotating: whichever home refreshes writes the new token only into
        // itself, so any per-session copy inevitably goes stale and fails with
        // "refresh token was already used" for every subsequently-spawned
        // session. A symlink to the one legacy file makes fresh spawns read the
        // current canonical token at open time.
        //
        // LIMITATION (empirically confirmed via the codex binary string
        // "failed to atomically replace secrets file at"): codex refreshes the
        // token by writing a tmp file and rename(2)-ing it over auth.json.
        // rename does NOT follow the destination symlink — it REPLACES the
        // symlink with an independent regular file inside this session's home.
        // So the symlink does not survive the first in-session refresh, and a
        // token rotated by one session is NOT propagated to the legacy file.
        // Full propagation would require a single shared refresher (server- or
        // legacy-owned); that is deliberate future work, not done here because
        // it means the server writing the fleet's shared credential on a live
        // box. What we CAN do safely at spawn is reconverge toward the symlink:
        if (name === "auth.json") {
          const destInfo = lstatSync(dest, { throwIfNoEntry: false });
          if (!destInfo) {
            // Fresh home → share the canonical token.
            symlinkSync(resolve(src), dest);
          } else if (!destInfo.isSymbolicLink()) {
            // A regular file: either a pre-symlink copy, or a symlink that a
            // prior in-session refresh replaced via atomic rename.
            if (copyPredatesSignIn) {
              replaceWithSymlink(resolve(src), dest);
              log.info("cli-launcher", "session auth.json copy reset to the new sign-in", {
                event: "codex_home.auth_reset_by_epoch",
              });
            } else if (statSync(src).mtimeMs >= statSync(dest).mtimeMs) {
              // Legacy is same-or-newer, so this copy is stale (e.g. a re-login
              // rewrote legacy). Drop the stale copy and re-share the legacy
              // file so this home benefits from live legacy reads again. Safe:
              // no legacy write, and the dropped copy held an older token.
              replaceWithSymlink(resolve(src), dest);
              console.log(`[cli-launcher] Reconverged auth.json to legacy symlink (legacy copy is same-or-newer)`);
            } else {
              // dest is strictly newer → it holds a token this session rotated
              // that legacy does not have. Preserve it (clobbering would strand
              // the session), and do NOT write the shared legacy file from here.
              // This is the known non-propagation limitation above.
              console.warn(`[cli-launcher] Session auth.json is newer than legacy and will NOT propagate (single-shared-refresher not yet implemented)`);
            }
          }
          // destInfo.isSymbolicLink() → already shared; leave untouched.
          continue;
        }

        if (!existsSync(dest)) {
          copyFileSync(src, dest);
        }
      } catch (e) {
        console.warn(`[cli-launcher] Failed to bootstrap ${name} from legacy home:`, e);
      }
    }

    const dirSeeds = ["skills", "vendor_imports", "prompts", "rules"];
    for (const name of dirSeeds) {
      try {
        const src = join(legacyHome, name);
        const dest = join(codexHome, name);
        if (!existsSync(dest) && existsSync(src)) {
          cpSync(src, dest, { recursive: true, dereference: true });
        }
      } catch (e) {
        console.warn(`[cli-launcher] Failed to bootstrap ${name}/ from legacy home:`, e);
      }
    }
  }

  private spawnCodex(sessionId: string, info: SdkSessionInfo, options: LaunchOptions): void {
    const useWs = isCodexWsTransportEnabled();
    if (useWs) {
      this.spawnCodexWs(sessionId, info, options);
    } else {
      this.spawnCodexStdio(sessionId, info, options);
    }
  }

  /**
   * Spawn Codex with WebSocket transport.
   * Codex listens on `ws://127.0.0.1:PORT`, Companion connects as a client.
   */
  private async spawnCodexWs(sessionId: string, info: SdkSessionInfo, options: LaunchOptions): Promise<void> {
    options = { ...options, env: browserLifecycleEnv(sessionId, options.env, process.env, !!options.containerId) };
    const isContainerized = !!options.containerId;
    const connectTimeoutMs = Math.max(1000, parseInt(process.env.COMPANION_CODEX_WS_CONNECT_TIMEOUT_MS ?? "", 10) || 30000);
    const pongTimeoutMs = Math.max(1000, parseInt(process.env.COMPANION_CODEX_PONG_TIMEOUT_MS ?? "", 10) || 30000);

    let binary = options.codexBinary || "codex";
    if (!isContainerized) {
      const resolved = resolveBinary(binary);
      if (resolved) {
        binary = resolved;
      } else {
        this.markBinaryNotFound(sessionId, info, binary);
        return;
      }
    }

    // Host mode: choose a free host port. Container mode: use a fixed container port
    // and connect via the container's mapped host port.
    let codexListenPort: number;
    let proxyConnectPort: number;
    if (isContainerized) {
      codexListenPort = CODEX_CONTAINER_WS_PORT;
      const containerInfo = containerManager.getContainerById(options.containerId!);
      const mappedPort = containerInfo?.portMappings.find((p) => p.containerPort === CODEX_CONTAINER_WS_PORT)?.hostPort;
      if (!mappedPort) {
        console.error(
          `[cli-launcher] Missing port mapping for Codex container port ${CODEX_CONTAINER_WS_PORT} ` +
          `on container ${options.containerId}`,
        );
        info.state = "exited";
        info.exitCode = 1;
        this.persistState();
        return;
      }
      proxyConnectPort = mappedPort;
    } else {
      const pending = { cancelled: false };
      // A previous spawn of this session still picking its port is superseded.
      this.cancelPendingCodexWsSpawn(sessionId);
      this.pendingCodexWsSpawns.set(sessionId, pending);
      try {
        proxyConnectPort = await findFreePort(
          4500,
          4600,
          (port) => this.claimedCodexWsPorts.has(port),
        );
      } catch (err) {
        console.error(`[cli-launcher] Failed to find free port for Codex WS: ${err}`);
        info.state = "exited";
        info.exitCode = 1;
        this.persistState();
        return;
      } finally {
        if (this.pendingCodexWsSpawns.get(sessionId) === pending) this.pendingCodexWsSpawns.delete(sessionId);
      }
      // P4/FIX-AUTOHEAL-2: killed, superseded, archived or deleted while the
      // port was being picked — spawning now would leave an orphan no one
      // tracks. Everything below up to the process registration is sync.
      const deleted = this.sessions.get(sessionId) !== info;
      if (pending.cancelled || deleted || info.archived) {
        log.warn("cli-launcher", "Codex WS spawn cancelled before the process started", {
          event: "codex.spawn_cancelled",
          sessionId,
          sessionGroupId: info.sessionGroupId,
          role: info.sessionGroupRole,
          reason: pending.cancelled ? "cancelled" : deleted ? "deleted" : "archived",
        });
        // The port was never claimed. A superseding relaunch owns `info` now
        // (its own spawn pending or running) — leave its state alone.
        if (!deleted && !this.pendingCodexWsSpawns.has(sessionId) && !this.processes.has(sessionId)) {
          info.state = "exited";
          info.exitCode = -1;
          info.pid = undefined;
          this.persistState();
        }
        return;
      }
      this.claimCodexWsPort(proxyConnectPort);
      // Set immediately after claiming so any downstream failure can release it.
      info.codexWsPort = proxyConnectPort;
      codexListenPort = proxyConnectPort;
    }

    const listenAddr = isContainerized
      ? `ws://0.0.0.0:${codexListenPort}`
      : `ws://127.0.0.1:${codexListenPort}`;

    const args: string[] = ["app-server", "--listen", listenAddr];
    // Enable Codex multi-agent mode by default (product decision).
    args.push("--enable", "multi_agent");
    const internetEnabled = options.codexInternetAccess !== false;
    // snake_case key: codex 0.162 treats camelCase `tools.webSearch` as an
    // unrecognized setting (warning notification + web search silently off).
    args.push("-c", `tools.web_search=${internetEnabled ? "true" : "false"}`);
    const codexHome = resolveCompanionCodexSessionHome(
      sessionId,
      options.codexHome,
    );
    if (!isContainerized) {
      this.prepareCodexHome(codexHome, sessionId);
    }
    const credentialHooks = this.codexCredentialHooks(codexHome, isContainerized);
    options = this.applyCodexSkillExposure(sessionId, info, options, codexHome, isContainerized);

    let spawnCmd: string[];
    let spawnEnv: Record<string, string | undefined>;
    let spawnCwd: string | undefined;

    if (isContainerized) {
      // Run Codex inside the container via docker exec -d (detached, no stdin pipe needed)
      const dockerArgs = ["docker", "exec", "-d"];
      if (options.env) {
        for (const [k, v] of Object.entries(options.env)) {
          // undefined value = explicit unset (P2 #7): pass `KEY=` so the
          // container does not inherit a stale value either.
          dockerArgs.push("-e", v === undefined ? `${k}=` : `${k}=${v}`);
        }
      }
      dockerArgs.push("-e", "CLAUDECODE=");
      dockerArgs.push("-e", `CODEX_HOME=${CONTAINER_CODEX_HOME}`);
      dockerArgs.push(options.containerId!);
      const innerCmd = [binary, ...args].map(a => `'${a.replace(/'/g, "'\\''")}'`).join(" ");
      dockerArgs.push("bash", "-lc", innerCmd);

      spawnCmd = dockerArgs;
      spawnEnv = { ...process.env, PATH: getEnrichedPath() };
      spawnCwd = undefined;
    } else {
      const binaryDir = resolve(binary, "..");
      const siblingNode = join(binaryDir, "node");
      const enrichedPath = getEnrichedPath();
      const pathSep = process.platform === "win32" ? ";" : ":";
      const spawnPath = [binaryDir, ...enrichedPath.split(pathSep)].filter(Boolean).join(pathSep);

      if (existsSync(siblingNode)) {
        let codexScript: string;
        try {
          codexScript = realpathSync(binary);
        } catch {
          codexScript = binary;
        }
        spawnCmd = [siblingNode, codexScript, ...args];
      } else {
        // On Windows, .cmd/.bat files cannot be spawned directly by Bun.spawn
        const isCmdScript = process.platform === "win32" && (binary.endsWith(".cmd") || binary.endsWith(".bat"));
        spawnCmd = isCmdScript ? ["cmd.exe", "/c", binary, ...args] : [binary, ...args];
      }

      spawnEnv = {
        ...process.env,
        CLAUDECODE: undefined,
        ...options.env,
        CODEX_HOME: codexHome,
        PATH: spawnPath,
      };
      spawnCwd = info.cwd;
    }

    console.log(
      `[cli-launcher] Spawning Codex WS session ${sessionId}${isContainerized ? " (container)" : ""}: ` +
      sanitizeSpawnArgsForLog(spawnCmd),
    );

    const proc = Bun.spawn(spawnCmd, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    info.pid = proc.pid;
    this.processes.set(sessionId, proc);
    // PLAN T7 (Phase D): runtime-sidecar write for Codex WS spawn.
    this.writeRuntimeSidecarForSpawn(sessionId, proc.pid, spawnCmd);

    // Pipe stdout/stderr for debugging (JSON-RPC goes over WebSocket now)
    this.pipeOutput(sessionId, proc);

    // Store WS metadata
    const wsUrl = `ws://127.0.0.1:${proxyConnectPort}`;
    if (typeof info.codexWsPort !== "number") {
      info.codexWsPort = proxyConnectPort;
    }
    info.codexWsUrl = wsUrl;

    // Connect to Codex app-server through a Node helper process that uses the
    // `ws` package directly (with perMessageDeflate disabled). This avoids a Bun
    // runtime compatibility issue where the `ws` client can mis-handle a valid
    // 101 upgrade response from Codex's Rust WS server.
    const codexBinaryDir = isContainerized ? undefined : resolve(binary, "..");
    const proxyNodeCandidate = codexBinaryDir ? join(codexBinaryDir, "node") : undefined;
    const proxyNode = proxyNodeCandidate && existsSync(proxyNodeCandidate) ? proxyNodeCandidate : "node";
    const proxyProc = Bun.spawn([proxyNode, CODEX_WS_PROXY_PATH, wsUrl, String(connectTimeoutMs), String(pongTimeoutMs)], {
      cwd: info.cwd,
      env: {
        ...process.env,
        PATH: getEnrichedPath(),
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.codexWsProxies.set(sessionId, proxyProc);
    // proxy stdout is the JSON-RPC protocol stream (consumed by CodexAdapter).
    // Only pipe stderr for diagnostics to avoid locking stdout.
    const proxyStderr = proxyProc.stderr;
    if (proxyStderr && typeof proxyStderr !== "number") {
      this.pipeStream(sessionId, proxyStderr, "stderr");
    }

    // Create CodexAdapter using stdio transport to the proxy process.
    const adapter = new CodexAdapter(proxyProc, sessionId, {
      model: options.model,
      cwd: info.cwd,
      executionCwd: options.containerId ? (info.containerCwd || "/workspace") : info.cwd,
      approvalMode: options.permissionMode,
      threadId: info.cliSessionId,
      sandbox: options.codexSandbox,
      councilSkillsEnabled: options.layers?.council !== false,
      recorder: this.recorder ?? undefined,
      systemPrompt: composeSystemPrompt(options.systemPrompt, options.layerSystemPrompt),
      ...credentialHooks,
      killProcess: async () => {
        try {
          proxyProc.kill("SIGTERM");
        } catch {}
        try {
          proc.kill("SIGTERM");
        } catch {}
        await Promise.race([
          Promise.allSettled([proxyProc.exited, proc.exited]),
          new Promise((r) => setTimeout(r, 5000)),
        ]);
      },
    });

    // Handle init errors
    adapter.onInitError((error) => {
      // Council review 2026-09-08 #7: structured EC-9-shaped init-failure log.
      log.error("cli-launcher", "Codex WS init failed", {
        event: "codex.init_failed",
        sessionId,
        sessionGroupId: info.sessionGroupId,
        role: info.sessionGroupRole,
        transport: "ws",
        error,
      });
      try { proxyProc.kill("SIGTERM"); } catch {}
      try { proc.kill("SIGTERM"); } catch {}
      // P1 #1 generation guard: a newer spawn already owns this session's
      // process slot, so the live proxy/state belongs to it. Our own procs
      // are killed above; bail before deleting the (now newer) proxy entry,
      // re-spawning, or marking the live session exited.
      if (this.isSupersededGeneration(sessionId, proc)) {
        return;
      }
      this.codexWsProxies.delete(sessionId);
      const session = this.sessions.get(sessionId);
      if (session) {
        if (this.isCodexModelAvailabilityError(error)) {
          this.markCodexModelRejected(sessionId, session.model);
          const resolved = this.resolveCodexLaunchModel(sessionId, session.model);
          if (resolved.ok && resolved.model !== session.model) {
            this.announceCodexFallback(sessionId, session.model, resolved.model, "rejected", error);
            session.state = "starting";
            session.exitCode = undefined;
            session.cliSessionId = undefined;
            session.model = resolved.model;
            this.releaseCodexWsPort(session);
            this.persistState();
            this.spawnCodex(sessionId, session, { ...options, model: resolved.model });
            return;
          }
        }
        session.state = "exited";
        session.exitCode = 1;
        session.cliSessionId = undefined;
        this.releaseCodexWsPort(session);
      }
      this.persistState();
    });

    // Notify the WsBridge to attach this adapter
    companionBus.emit("backend:codex-adapter-created", { sessionId, adapter });

    info.state = "connected";

    // Monitor the proxy connection process as the primary transport liveness.
    // In container mode, `docker exec -d` exits immediately after launching Codex
    // and must not be treated as the backend process lifetime.
    let exitHandled = false;
    const handleWsSessionExit = (exitCode: number | null, source: "proxy" | "codex") => {
      if (exitHandled) return;
      exitHandled = true;
      console.log(`[cli-launcher] Codex WS session ${sessionId} exited via ${source} (code=${exitCode})`);

      // Notify the adapter that the transport is gone so it can clean up
      // pending promises and stop accepting messages immediately.
      adapter.handleTransportClose();

      // Kill the other process too — if the proxy exits, kill Codex and vice versa.
      // This prevents orphaned processes lingering after a partial crash.
      // Note: The SIGTERM will cause the sibling to exit, which fires its own
      // exit handler, but the `exitHandled` guard above ensures it's a no-op.
      if (source === "proxy") {
        try { proc.kill("SIGTERM"); } catch {}
      } else {
        try { proxyProc.kill("SIGTERM"); } catch {}
      }

      // P1 #1 generation guard: a newer spawn already owns this session's
      // process slot (fallback-respawn / relaunch). Our own transport is
      // torn down above; do NOT mutate shared session state, delete the
      // map entries (they belong to the live generation now), persist, or
      // emit session:exited — that would clobber the live process.
      if (this.isSupersededGeneration(sessionId, proc)) {
        return;
      }

      const session = this.sessions.get(sessionId);
      if (session) {
        session.state = "exited";
        session.exitCode = exitCode;
        this.releaseCodexWsPort(session);
      }
      this.processes.delete(sessionId);
      this.codexWsProxies.delete(sessionId);
      this.persistState();
      companionBus.emit("session:exited", { sessionId, exitCode });
    };

    proxyProc.exited.then((exitCode) => {
      handleWsSessionExit(exitCode, "proxy");
    });

    if (!isContainerized) {
      proc.exited.then((exitCode) => {
        handleWsSessionExit(exitCode, "codex");
      });
    } else {
      proc.exited.then((exitCode) => {
        // `docker exec -d` exits immediately after launch in container WS mode.
        // Suppress the expected success case to avoid noisy logs; keep non-zero exits.
        if (exitCode !== 0) {
          console.warn(`[cli-launcher] Codex WS launcher command for ${sessionId} exited (code=${exitCode})`);
        }
      });
    }

    this.persistState();
  }

  /**
   * Spawn Codex with stdio transport (legacy).
   * Unlike Claude Code (which connects back via WebSocket), Codex uses stdin/stdout.
   */
  private spawnCodexStdio(sessionId: string, info: SdkSessionInfo, options: LaunchOptions): void {
    options = { ...options, env: browserLifecycleEnv(sessionId, options.env, process.env, !!options.containerId) };
    const isContainerized = !!options.containerId;

    let binary = options.codexBinary || "codex";
    if (!isContainerized) {
      const resolved = resolveBinary(binary);
      if (resolved) {
        binary = resolved;
      } else {
        this.markBinaryNotFound(sessionId, info, binary);
        return;
      }
    }

    const args: string[] = ["app-server"];
    // Enable Codex multi-agent mode by default (product decision).
    args.push("--enable", "multi_agent");
    const internetEnabled = options.codexInternetAccess !== false;
    // snake_case key: codex 0.162 treats camelCase `tools.webSearch` as an
    // unrecognized setting (warning notification + web search silently off).
    args.push("-c", `tools.web_search=${internetEnabled ? "true" : "false"}`);
    const codexHome = resolveCompanionCodexSessionHome(
      sessionId,
      options.codexHome,
    );
    if (!isContainerized) {
      this.prepareCodexHome(codexHome, sessionId);
    }
    const credentialHooks = this.codexCredentialHooks(codexHome, isContainerized);
    options = this.applyCodexSkillExposure(sessionId, info, options, codexHome, isContainerized);

    let spawnCmd: string[];
    let spawnEnv: Record<string, string | undefined>;
    let spawnCwd: string | undefined;

    if (isContainerized) {
      // Run Codex inside the container via docker exec -i (stdin required for JSON-RPC)
      const dockerArgs = ["docker", "exec", "-i"];
      if (options.env) {
        for (const [k, v] of Object.entries(options.env)) {
          // undefined value = explicit unset (P2 #7): pass `KEY=` so the
          // container does not inherit a stale value either.
          dockerArgs.push("-e", v === undefined ? `${k}=` : `${k}=${v}`);
        }
      }
      dockerArgs.push("-e", "CLAUDECODE=");
      // Point Codex at /root/.codex where container-manager seeded auth/config
      dockerArgs.push("-e", "CODEX_HOME=/root/.codex");
      dockerArgs.push(options.containerId!);
      // Use a login shell so ~/.bashrc is sourced and nvm/bun/deno/etc are on PATH
      const innerCmd = [binary, ...args].map(a => `'${a.replace(/'/g, "'\\''")}'`).join(" ");
      dockerArgs.push("bash", "-lc", innerCmd);

      spawnCmd = dockerArgs;
      spawnEnv = { ...process.env, PATH: getEnrichedPath() };
      spawnCwd = undefined;
    } else {
      // Host-based spawn — resolve node/shebang issues
      const binaryDir = resolve(binary, "..");
      const siblingNode = join(binaryDir, "node");
      const enrichedPath = getEnrichedPath();
      const pathSep = process.platform === "win32" ? ";" : ":";
      const spawnPath = [binaryDir, ...enrichedPath.split(pathSep)].filter(Boolean).join(pathSep);

      if (existsSync(siblingNode)) {
        let codexScript: string;
        try {
          codexScript = realpathSync(binary);
        } catch {
          codexScript = binary;
        }
        spawnCmd = [siblingNode, codexScript, ...args];
      } else {
        // On Windows, .cmd/.bat files cannot be spawned directly by Bun.spawn
        const isCmdScript = process.platform === "win32" && (binary.endsWith(".cmd") || binary.endsWith(".bat"));
        spawnCmd = isCmdScript ? ["cmd.exe", "/c", binary, ...args] : [binary, ...args];
      }

      spawnEnv = {
        ...process.env,
        CLAUDECODE: undefined,
        ...options.env,
        CODEX_HOME: codexHome,
        PATH: spawnPath,
      };
      spawnCwd = info.cwd;
    }

    console.log(
      `[cli-launcher] Spawning Codex session ${sessionId}${isContainerized ? " (container)" : ""}: ` +
      sanitizeSpawnArgsForLog(spawnCmd),
    );

    const proc = Bun.spawn(spawnCmd, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    info.pid = proc.pid;
    this.processes.set(sessionId, proc);
    // PLAN T7 (Phase D): runtime-sidecar write for Codex stdio spawn.
    this.writeRuntimeSidecarForSpawn(sessionId, proc.pid, spawnCmd);

    // Pipe stderr for debugging (stdout is used for JSON-RPC)
    const stderr = proc.stderr;
    if (stderr && typeof stderr !== "number") {
      this.pipeStream(sessionId, stderr, "stderr");
    }

    // Create the CodexAdapter which handles JSON-RPC and message translation
    // Pass the raw permission mode — the adapter maps it to Codex's approval policy
    const adapter = new CodexAdapter(proc, sessionId, {
      model: options.model,
      cwd: info.cwd,
      executionCwd: options.containerId ? (info.containerCwd || "/workspace") : info.cwd,
      approvalMode: options.permissionMode,
      threadId: info.cliSessionId,
      sandbox: options.codexSandbox,
      councilSkillsEnabled: options.layers?.council !== false,
      recorder: this.recorder ?? undefined,
      systemPrompt: composeSystemPrompt(options.systemPrompt, options.layerSystemPrompt),
      ...credentialHooks,
    });

    // Handle init errors — mark session as exited so UI shows failure.
    // Also clear cliSessionId so the next relaunch starts a fresh thread
    // instead of trying to resume one whose rollout may be missing.
    adapter.onInitError((error) => {
      // Council review 2026-09-08 #7: structured, EC-9-shaped log so a
      // council-observer init failure is greppable by sessionGroupId/role —
      // this whole two-PR scope exists because that failure was invisible.
      log.error("cli-launcher", "Codex stdio init failed", {
        event: "codex.init_failed",
        sessionId,
        sessionGroupId: info.sessionGroupId,
        role: info.sessionGroupRole,
        transport: "stdio",
        error,
      });
      // #6: kill the app-server subprocess unconditionally, mirroring the WS
      // variant. The generic-failure branch below only flips state to
      // `exited`; without this the OS process keeps running (holding memory
      // and the app-server connection) while Companion believes it is dead —
      // an orphan that only a later relaunch or a server restart reaps.
      try { proc.kill("SIGTERM"); } catch {}
      // P1 #1 generation guard: a newer spawn already owns this session;
      // the old init-error must not respawn or mark the live session exited.
      if (this.isSupersededGeneration(sessionId, proc)) {
        return;
      }
      const session = this.sessions.get(sessionId);
      if (session) {
        if (this.isCodexModelAvailabilityError(error)) {
          this.markCodexModelRejected(sessionId, session.model);
          const resolved = this.resolveCodexLaunchModel(sessionId, session.model);
          if (resolved.ok && resolved.model !== session.model) {
            this.announceCodexFallback(sessionId, session.model, resolved.model, "rejected", error);
            session.state = "starting";
            session.exitCode = undefined;
            session.cliSessionId = undefined;
            session.model = resolved.model;
            this.persistState();
            this.spawnCodex(sessionId, session, { ...options, model: resolved.model });
            return;
          }
        }
        session.state = "exited";
        session.exitCode = 1;
        session.cliSessionId = undefined;
      }
      this.persistState();
    });

    // Notify the WsBridge to attach this adapter
    companionBus.emit("backend:codex-adapter-created", { sessionId, adapter });

    // Mark as connected immediately (no WS handshake needed for stdio)
    info.state = "connected";

    // Monitor process exit
    proc.exited.then((exitCode) => {
      console.log(`[cli-launcher] Codex session ${sessionId} exited (code=${exitCode})`);
      // P1 #1 generation guard: if a newer spawn already owns this session's
      // process slot, this stale exit must not mark the live session exited,
      // delete the (now newer) map entry, persist, or emit session:exited.
      if (this.isSupersededGeneration(sessionId, proc)) {
        return;
      }
      const session = this.sessions.get(sessionId);
      if (session) {
        session.state = "exited";
        session.exitCode = exitCode;
      }
      this.processes.delete(sessionId);
      this.persistState();
      companionBus.emit("session:exited", { sessionId, exitCode });
    });

    this.persistState();
  }

  /**
   * Mark a session as connected (called when CLI establishes WS connection).
   *
   * Force-init-probe on spawn: when the session has a persisted
   * `cliSessionId` from a prior successful init (the `--resume` case
   * — which is EVERY auto-relaunch after the first spawn), emit
   * `session:cli-id-received` immediately on transport-attach.
   *
   * Why: the Claude CLI in `--print --input-format stream-json` mode
   * may delay its `system.init` frame emission until it receives its
   * first stdin input, so the adapter's `handleSystemInit` — which
   * normally fires the bus event — can be silent for minutes after
   * spawn. Post-grace council recovery
   * (`session-orchestrator.ts:session:cli-id-received` handler) then
   * never triggers, leaving groups stuck in `degraded` even though
   * both halves are alive at PID level. Verified 2026-09-10:
   * "написал агенту → поднялось" — user's first user_message drove
   * the CLI to emit init, which triggered recovery.
   *
   * The emit is safe on double-fire: the natural init from the CLI
   * eventually triggers the same event again with the same
   * cliSessionId; downstream handlers are idempotent
   * (`setCLISessionId` writes the same value, post-grace recovery
   * checks group.status which is already `active` on the second
   * fire).
   */
  markConnected(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session && (session.state === "starting" || session.state === "connected")) {
      session.state = "connected";
      console.log(`[cli-launcher] Session ${sessionId} connected via WebSocket`);
      this.persistState();

      if (session.cliSessionId) {
        // Force-init-probe: transport-attach on a --resume respawn
        // is proof enough for post-grace recovery. Don't wait for
        // the CLI's next system.init frame, which may be user-input
        // gated.
        companionBus.emit("session:cli-id-received", {
          sessionId,
          cliSessionId: session.cliSessionId,
        });
      }
    }
  }

  /**
   * Store the CLI's internal session ID (from system.init message).
   * This is needed for --resume on relaunch.
   */
  setCLISessionId(sessionId: string, cliSessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.cliSessionId = cliSessionId;
      this.persistState();
    }
  }

  /**
   * Update the persisted model id for a session. Called by the
   * orchestrator's `session:model-fallback` handler after a rate-limit-
   * class detection, so the next spawn/relaunch uses the downgraded
   * model. No-op when the session is missing. Persists synchronously
   * so a crash-between-set-and-relaunch still gets the intended model
   * on boot recovery.
   */
  setModel(sessionId: string, model: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.model = model;
      this.persistState();
    }
  }

  /**
   * Kill a session's CLI process.
   */
  async kill(sessionId: string): Promise<boolean> {
    const cancelledSpawn = this.cancelPendingCodexWsSpawn(sessionId);
    const proxy = this.codexWsProxies.get(sessionId);
    if (proxy) {
      try { proxy.kill("SIGTERM"); } catch {}
      this.codexWsProxies.delete(sessionId);
    }

    const session = this.sessions.get(sessionId);
    const proc = this.processes.get(sessionId);
    if (!proc) {
      // No in-process handle. A session that survived a server restart
      // (systemd KillMode=process) keeps its CLI subprocess alive under
      // `info.pid` (re-parented to PPID=1) but was never spawned by THIS
      // bun instance, so `this.processes` is empty. Without this branch,
      // archive/delete would SIGTERM nothing and the CLI would leak forever
      // (`archived:true` + live process — neither orphan-reaper nor
      // restart-reconcile reclaims it). Mirror the relaunch path: EC-45
      // identity-verify the inherited PID, then SIGTERM→grace→SIGKILL.
      if (session?.pid && this.shouldSignalPreviousInstancePid(session)) {
        const pid = session.pid;
        try { process.kill(pid, "SIGTERM"); } catch {}
        const exited = await this.waitForPidExit(pid, 5_000);
        if (!exited) {
          // PR #188 finding #2 — re-verify identity before the UNBLOCKABLE
          // SIGKILL. `waitForPidExit` only observes liveness: if the CLI
          // exited during the 5s grace and the kernel handed its PID to an
          // unrelated process, the PID reads as "still alive". Re-run the
          // three-factor probe (re-reads /proc starttime + argv hash) and
          // only escalate on a positive identity; a stray SIGTERM can be
          // ignored by its target, a stray SIGKILL cannot.
          if (this.shouldSignalPreviousInstancePid(session)) {
            console.log(`[cli-launcher] Force-killing restart-survived session ${sessionId} (pid ${pid})`);
            try { process.kill(pid, "SIGKILL"); } catch {}
          } else {
            log.warn("cli-launcher", "declined SIGKILL escalation — PID identity no longer matches after grace", {
              event: "kill.sigkill_declined",
              sessionId,
              pid,
            });
          }
        }
        session.state = "exited";
        session.exitCode = -1;
        this.releaseCodexWsPort(session);
        session.pid = undefined;
        this.persistState();
        return true;
      }
      return !!proxy || cancelledSpawn;
    }

    proc.kill("SIGTERM");

    // Wait up to 5s for graceful exit, then force kill
    const exited = await Promise.race([
      proc.exited.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 5_000)),
    ]);

    if (!exited) {
      console.log(`[cli-launcher] Force-killing session ${sessionId}`);
      proc.kill("SIGKILL");
    }

    if (session) {
      session.state = "exited";
      session.exitCode = -1;
      this.releaseCodexWsPort(session);
    }
    this.processes.delete(sessionId);
    this.persistState();
    return true;
  }

  /**
   * Poll `process.kill(pid, 0)` until the process is gone or `timeoutMs`
   * elapses. Used to enforce a SIGTERM→grace→SIGKILL discipline against an
   * inherited PID for which we hold no `Bun.Subprocess.exited` promise.
   */
  private async waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        return true; // ESRCH — process is gone
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }

  /**
   * Sweep-orphans Task 7 — after a tracked-kill on an archived-leak /
   * stale-session sweep candidate, force the record to a DEFINITIVE terminal
   * state (pid nulled, `state="exited"`) and flush `launcher.json`
   * SYNCHRONOUSLY (atomic tmp+fsync+rename via `saveLauncher`, no debounce)
   * BEFORE the sweep response returns. `kill()`'s in-process branch leaves
   * `info.pid` set (harmless for reconnect since boot-recovery gates on
   * `state !== "exited"`), but this closes the "archived + stale pid" record
   * shape so a future boot never re-attaches/relaunches a dead or recycled
   * PID (closes `project_archived_sessions_leak_live_cli_processes`).
   *
   * Also flips `archived = true`: a swept record must DROP OUT of the sweep
   * candidate set, otherwise `computeSweepCandidates` re-lists it on the very
   * next preview (the stale-session gate keys on `!archived && state==="exited"`
   * and the archived-leak gate on a live pid) and the result count claims a
   * reclamation that keeps reappearing. Archiving is the definitive terminal
   * acknowledgement — idempotent for the archived-leak case (already archived),
   * and it removes the now-dead record from the active list for stale-session.
   * Idempotent + safe on an unknown/already-terminal session.
   */
  markSweptTerminal(sessionId: string): void {
    const info = this.sessions.get(sessionId);
    if (!info) return;
    info.pid = undefined;
    info.state = "exited";
    info.archived = true;
    if (info.exitCode == null) info.exitCode = -1;
    // PR #188 finding #16: the process is gone for good — drop its
    // spawn-time identity sidecar so they don't pile up. A later unarchive
    // + relaunch writes a fresh one at spawn.
    if (this.store) deleteRuntimeSidecar(this.store.directory, sessionId);
    this.persistState();
  }

  /**
   * List all sessions (active + recently exited).
   */
  listSessions(): SdkSessionInfo[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Get a specific session.
   */
  getSession(sessionId: string): SdkSessionInfo | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * Check if a session exists and is alive (not exited).
   */
  isAlive(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    return !!session && session.state !== "exited";
  }

  /**
   * Set the archived flag on a session.
   */
  setArchived(sessionId: string, archived: boolean): void {
    const info = this.sessions.get(sessionId);
    if (info) {
      info.archived = archived;
      this.persistState();
    }
  }

  /**
   * Remove a session from the internal map (after kill or cleanup).
   */
  removeSession(sessionId: string) {
    this.cancelPendingCodexWsSpawn(sessionId);
    this.releaseCodexWsPort(this.sessions.get(sessionId));
    this.sessions.delete(sessionId);
    this.processes.delete(sessionId);
    this.codexWsProxies.delete(sessionId);
    this.sessionEnvs.delete(sessionId);
    // PR #188 finding #16: session record is gone → its sidecar is garbage.
    if (this.store) deleteRuntimeSidecar(this.store.directory, sessionId);
    this.persistState();
  }

  /**
   * Remove exited sessions from the list.
   */
  pruneExited(): number {
    let pruned = 0;
    for (const [id, session] of this.sessions) {
      if (session.state === "exited") {
        this.releaseCodexWsPort(session);
        this.sessions.delete(id);
        this.sessionEnvs.delete(id);
        this.codexWsProxies.delete(id);
        // PR #188 finding #16: pruned record → delete its sidecar too.
        if (this.store) deleteRuntimeSidecar(this.store.directory, id);
        pruned++;
      }
    }
    return pruned;
  }

  /**
   * Kill all sessions.
   */
  async killAll(): Promise<void> {
    const ids = [...this.processes.keys()];
    await Promise.all(ids.map((id) => this.kill(id)));
  }

  private async pipeStream(
    sessionId: string,
    stream: ReadableStream<Uint8Array> | null,
    label: "stdout" | "stderr",
  ): Promise<void> {
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value);
        if (text.trim()) {
          const info = label === "stderr" && isCodexStartupNotice(text);
          const log = info || label === "stdout" ? console.log : console.error;
          log(`[session:${sessionId}:${info ? "info" : label}] ${text.trimEnd()}`);
        }
      }
    } catch {
      // stream closed
    }
  }

  private pipeOutput(sessionId: string, proc: Subprocess): void {
    const stdout = proc.stdout;
    const stderr = proc.stderr;
    if (stdout && typeof stdout !== "number") {
      this.pipeStream(sessionId, stdout, "stdout");
    }
    if (stderr && typeof stderr !== "number") {
      this.pipeStream(sessionId, stderr, "stderr");
    }
  }
}

/**
 * Point `dest` at `target` in one step: a symlink made under a temp name, then
 * rename(2) over `dest`. unlink-then-symlink left no auth.json if the process
 * died between the two (ritchie B7).
 */
export function replaceWithSymlink(target: string, dest: string): void {
  const tmp = `${dest}.${process.pid}.${Date.now().toString(36)}.link`;
  symlinkSync(target, tmp);
  try {
    renameSync(tmp, dest);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
}

// Only known startup lines are informational. Keep mixed or unknown chunks on stderr.
export function isCodexStartupNotice(text: string): boolean {
  return text.trim().split(/\r?\n/).every(line =>
    /^(?:codex app-server \(WebSockets\)|listening on: ws:\/\/127\.0\.0\.1:\d+|(?:readyz|healthz): http:\/\/127\.0\.0\.1:\d+\/(?:readyz|healthz)|note: binds localhost only \(use SSH port-forwarding for remote access\))$/.test(line.trim())
  );
}
