/**
 * Codex App-Server Adapter
 *
 * Translates between the Codex app-server JSON-RPC protocol (stdin/stdout)
 * and Aura Companion's BrowserIncomingMessage/BrowserOutgoingMessage types.
 *
 * This allows the browser to be completely unaware of which backend is running —
 * it sees the same message types regardless of whether Claude Code or Codex is
 * the backend.
 */

import { randomUUID } from "node:crypto";
import type { Subprocess } from "bun";
import type { IBackendAdapter, ServerSyntheticSendOutcome } from "./backend-adapter.js";
import type {
  BrowserIncomingMessage,
  BrowserOutgoingMessage,
  SessionState,
  PermissionRequest,
  CLIResultMessage,
  McpServerDetail,
  McpServerConfig,
} from "./session-types.js";
import type { RecorderManager, RecordingOrigin } from "./recorder.js";
import { reportProtocolDrift } from "./protocol-monitor.js";
import { log, maskSecrets } from "./logger.js";
import { companionBus } from "./event-bus.js";
import { codexWindowByDuration, resolveCodexUsageLimit } from "./usage-limit-parse.js";
import { classifyCodexTurnFailure, type CodexTurnSignal, type CredentialGenerationVerdict } from "./turn-failure.js";
import { describeTurnFailure } from "./auth-status/auth-catalog.js";
import type { TurnFailure } from "./auth-status/auth-types.js";
import { CodexTurnUsageAccumulator } from "./codex-turn-usage.js";
import { createObserverWakeSilenceWatchdog } from "./observer-wake-silence.js";
import type { SilentStdioWatchdog } from "./silent-stdio-watchdog.js";
import { MAX_NDJSON_LINE_CHARS } from "./cli-transport.js";

// ─── Codex JSON-RPC Types ─────────────────────────────────────────────────────

interface JsonRpcRequest {
  method: string;
  id: number;
  params: Record<string, unknown>;
}

interface JsonRpcNotification {
  method: string;
  params: Record<string, unknown>;
}

interface JsonRpcResponse {
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

// Codex item types
interface CodexItem {
  type: string;
  id: string;
  [key: string]: unknown;
}

/** Safely extract a string kind from a Codex file change entry.
 *  Codex may send kind as a string ("create") or as an object ({ type: "modify" }). */
function safeKind(kind: unknown): string {
  if (typeof kind === "string") return kind;
  if (kind && typeof kind === "object" && "type" in kind) {
    const t = (kind as Record<string, unknown>).type;
    if (typeof t === "string") return t;
  }
  return "modify";
}

interface CodexAgentMessageItem extends CodexItem {
  type: "agentMessage";
  text?: string;
}

interface CodexCommandExecutionItem extends CodexItem {
  type: "commandExecution";
  command: string | string[];
  cwd?: string;
  status: "inProgress" | "completed" | "failed" | "declined";
  exitCode?: number;
  durationMs?: number;
}

interface CodexFileChangeItem extends CodexItem {
  type: "fileChange";
  changes?: Array<{ path: string; kind: unknown; diff?: string }>;
  status: "inProgress" | "completed" | "failed" | "declined";
}

interface CodexMcpToolCallItem extends CodexItem {
  type: "mcpToolCall";
  server: string;
  tool: string;
  status: "inProgress" | "completed" | "failed";
  arguments?: Record<string, unknown>;
  result?: string;
  error?: string;
}

interface CodexWebSearchItem extends CodexItem {
  type: "webSearch";
  query?: string;
  action?: { type: string; url?: string; pattern?: string };
}

interface CodexReasoningItem extends CodexItem {
  type: "reasoning";
  summary?: string;
  content?: string;
}

interface CodexCollabAgentToolCallItem extends CodexItem {
  type: "collabAgentToolCall";
  tool: string;
  status: "inProgress" | "completed" | "failed";
  senderThreadId?: string;
  receiverThreadIds?: string[];
  prompt?: string | null;
  agentsStates?: Record<string, unknown>;
}

interface PlanTodo {
  content: string;
  status: "pending" | "in_progress" | "completed";
  activeForm?: string;
}

interface CodexMcpServerStatus {
  name: string;
  tools?: Record<string, { name?: string; annotations?: unknown }>;
  authStatus?: "unsupported" | "notLoggedIn" | "bearerToken" | "oAuth";
}

interface CodexMcpStatusListResponse {
  data?: CodexMcpServerStatus[];
  nextCursor?: string | null;
}

// ─── Transport Interface ─────────────────────────────────────────────────────

/** Abstract transport for Codex JSON-RPC communication. */
export interface ICodexTransport {
  call(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
    origin?: RecordingOrigin,
  ): Promise<unknown>;
  notify(method: string, params?: Record<string, unknown>): Promise<void>;
  respond(id: number, result: unknown): Promise<void>;
  onNotification(handler: (method: string, params: Record<string, unknown>) => void): void;
  onRequest(handler: (method: string, id: number, params: Record<string, unknown>) => void): void;
  onRawIncoming(cb: (line: string) => void): void;
  onRawOutgoing(cb: (data: string, origin?: RecordingOrigin) => void): void;
  onParseError(cb: (message: string, idlessError?: { code: number | string | null; message: string }) => void): void;
  isConnected(): boolean;
}

/** Default RPC call timeout in milliseconds. */
const DEFAULT_RPC_TIMEOUT_MS = 60_000;

/** Per-method timeout overrides (ms). */
const RPC_METHOD_TIMEOUTS: Record<string, number> = {
  "turn/start": 120_000,
  "turn/interrupt": 15_000,
  "codex/configureSession": 30_000,
  "thread/start": 30_000,
  "thread/resume": 30_000,
};

/**
 * Backstop for the 1-slot observer-wake guard. Codex ends a wake turn via
 * several paths (turn/completed, error, interrupt) that {@link CodexAdapter.resolveObserverTurn}
 * now centralizes — but if NONE of them ever arrive (a truly dead turn that
 * emits no terminal RPC event), the slot would strand `in-flight` forever and
 * block every future checkpoint with `busy`. This watchdog force-releases the
 * slot so the orchestrator can dispatch the next wake. It is intentionally
 * larger than the orchestrator's review deadline (`OBSERVER_WAKE_TIMEOUT_MS`,
 * 300s) so a legitimately long review turn is never cut short here; degrading
 * a review-less group is owned solely by the orchestrator (single degrade
 * authority), so this path only releases — it never degrades.
 */
const OBSERVER_WAKE_COMPLETION_WATCHDOG_MS = 360_000;

// ─── Adapter Options ──────────────────────────────────────────────────────────

export interface CodexAdapterOptions {
  councilSkillsEnabled?: boolean;
  model?: string;
  cwd?: string;
  /** Runtime cwd for Codex RPC calls. Falls back to `cwd` when omitted. */
  executionCwd?: string;
  approvalMode?: string;
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
  /** If provided, resume an existing thread instead of starting a new one. */
  threadId?: string;
  /** Optional recorder for raw message capture. */
  recorder?: RecorderManager;
  /** Callback to kill the underlying process/connection on disconnect. */
  killProcess?: () => Promise<void> | void;
  /** Optional system prompt (observer role prompt, layer-flag directive)
   *  sent as `developerInstructions` on thread/start AND thread/resume —
   *  see `threadInstructionParams`. */
  systemPrompt?: string;
  /**
   * Compares this session's credential generation with the primary
   * auth.json at the moment an auth failure arrives (task 11). Absent →
   * "incomparable" (the card says the comparison was not possible).
   */
  credentialGeneration?: () => CredentialGenerationVerdict;
  /**
   * Called with the time the provider answered an account rate-limit read /
   * update — evidence that this session's credentials work (Codex status,
   * `codexProviderEvidence`).
   */
  onProviderCheck?: (checkedAt: number) => void;
}

// ─── Stdio JSON-RPC Transport ────────────────────────────────────────────────

/** JSON-RPC 2.0 error object: `{ code, message, data? }` (lenient on code). */
function isJsonRpcErrorObject(v: unknown): v is { message?: unknown; code?: unknown } {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  return typeof e.message === "string" || typeof e.code === "number";
}

export class StdioTransport implements ICodexTransport {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private pendingTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private notificationHandler: ((method: string, params: Record<string, unknown>) => void) | null = null;
  private requestHandler: ((method: string, id: number, params: Record<string, unknown>) => void) | null = null;
  private rawInCb: ((line: string) => void) | null = null;
  private rawOutCb: ((data: string, origin?: RecordingOrigin) => void) | null = null;
  private parseErrorCb: ((message: string, idlessError?: { code: number | string | null; message: string }) => void) | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private connected = true;
  private buffer = "";
  private protocolDriftSeen = new Set<string>();

  constructor(
    stdin: WritableStream<Uint8Array> | { write(data: Uint8Array): number },
    stdout: ReadableStream<Uint8Array>,
    private readonly sessionId = "unknown",
  ) {
    // Handle both Bun subprocess stdin types
    let writable: WritableStream<Uint8Array>;
    if ("write" in stdin && typeof stdin.write === "function") {
      // Bun's subprocess stdin has a .write() method directly
      writable = new WritableStream({
        write(chunk) {
          (stdin as { write(data: Uint8Array): number }).write(chunk);
        },
      });
    } else {
      writable = stdin as WritableStream<Uint8Array>;
    }
    // Acquire writer once and hold it — avoids "WritableStream is locked" race
    // when concurrent async calls (e.g. rateLimits + turn/start) overlap.
    this.writer = writable.getWriter();

    this.readStdout(stdout);
  }

  private async readStdout(stdout: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stdout.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        this.buffer += text;
        // Split only when a line can have ended (no O(n²) re-split of a long
        // line on every chunk) and bound an unterminated line (dahl #10).
        if (text.includes("\n")) this.processBuffer();
        else if (this.buffer.length > MAX_NDJSON_LINE_CHARS) {
          log.warn("codex-adapter", "dropped an oversized stdout line (no newline within the cap)", { event: "ndjson.line_oversized", sessionId: this.sessionId, chars: this.buffer.length });
          this.buffer = "";
        }
      }
    } catch (err) {
      log.error("codex-adapter", "stdout reader error", {
        sessionId: this.sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.connected = false;
      // Clear all pending RPC timers and reject promises so callers don't
      // hang indefinitely when the Codex process crashes or exits.
      for (const [, timer] of this.pendingTimers) {
        clearTimeout(timer);
      }
      this.pendingTimers.clear();
      for (const [, { reject }] of this.pending) {
        reject(new Error("Transport closed"));
      }
      this.pending.clear();
    }
  }

  private processBuffer(): void {
    const lines = this.buffer.split("\n");
    // Keep the last incomplete line in the buffer
    this.buffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      // Record raw incoming line before parsing
      this.rawInCb?.(trimmed);

      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        reportProtocolDrift(
          this.protocolDriftSeen,
          {
            backend: "codex",
            sessionId: this.sessionId,
            direction: "incoming",
            messageKind: "parse_error",
            messageName: "json-rpc",
            rawPreview: trimmed,
          },
          (message) => this.parseErrorCb?.(message),
        );
        continue;
      }

      this.dispatch(msg);
    }
  }

  private dispatch(msg: JsonRpcMessage): void {
    // EC-5 (PR #188 review finding #17): `JSON.parse` can yield any JSON
    // value. A non-object frame (number, string, null, array/batch) is not a
    // JSON-RPC message we understand — and `"id" in 5` would THROW out of the
    // stdout reader. Reject it as protocol drift instead.
    if (msg === null || typeof msg !== "object" || Array.isArray(msg)) {
      this.reportUnmatchedFrame(msg, Array.isArray(msg) ? "array" : msg === null ? "null" : typeof msg);
      return;
    }
    // A JSON-RPC error response with no / null id and no method — e.g. a
    // parse error or an auth failure the server could not tie to a request
    // id. It is a well-formed frame carrying the REAL cause, so surface its
    // message as an error instead of (a) the generic "protocol drift" banner
    // (id absent) or (b) silently dropping it as an unmatched response
    // (id: null). Truly unknown shapes still fall through to drift below.
    const frame = msg as unknown as Record<string, unknown>;
    const idless = !("id" in frame) || frame.id === undefined || frame.id === null;
    const hasMethod = typeof frame.method === "string" && frame.method.length > 0;
    if (idless && !hasMethod && isJsonRpcErrorObject(frame.error)) {
      this.reportIdlessError(frame.error);
      return;
    }
    if ("id" in msg && msg.id !== undefined) {
      if ("method" in msg && msg.method) {
        // This is a request FROM the server (e.g., approval request)
        this.requestHandler?.(msg.method, msg.id as number, (msg as JsonRpcRequest).params || {});
      } else {
        // This is a response to one of our requests
        const msgId = msg.id as number;
        const pending = this.pending.get(msgId);
        if (pending) {
          this.pending.delete(msgId);
          const timer = this.pendingTimers.get(msgId);
          if (timer) {
            clearTimeout(timer);
            this.pendingTimers.delete(msgId);
          }
          const resp = msg as JsonRpcResponse;
          if (resp.error) {
            const rpcErr = new Error(resp.error.message);
            (rpcErr as unknown as Record<string, unknown>).code = resp.error.code;
            pending.reject(rpcErr);
          } else {
            pending.resolve(resp.result);
          }
        }
      }
    } else if ("method" in msg && typeof msg.method === "string" && msg.method.length > 0) {
      // When the WS proxy reconnects to Codex, all pending RPC calls are
      // orphaned (Codex sees a fresh connection and won't respond to them).
      // Reject them immediately so callers don't hang until timeout.
      if ((msg as JsonRpcNotification).method === "companion/wsReconnected") {
        const pendingCount = this.pending.size;
        if (pendingCount > 0) {
          console.warn(
            `[codex-adapter] WS proxy reconnected — rejecting ${pendingCount} orphaned RPC call(s)`,
          );
          for (const [, timer] of this.pendingTimers) {
            clearTimeout(timer);
          }
          this.pendingTimers.clear();
          for (const [, { reject }] of this.pending) {
            reject(new Error("Transport reconnected"));
          }
          this.pending.clear();
        }
      }
      // Notification (no id)
      this.notificationHandler?.(msg.method, (msg as JsonRpcNotification).params || {});
    } else {
      // EC-5: an object frame matching NONE of the JSON-RPC shapes (no
      // id+method request, no id-only response, no string-method
      // notification) used to vanish silently. Surface it as protocol drift,
      // mirroring the parse-error path in processBuffer, so upstream Codex
      // frame-shape drift is visible from the first offending frame.
      this.reportUnmatchedFrame(msg, "object");
    }
  }

  /**
   * Surface an id-less JSON-RPC error to the browser through the same
   * `type: "error"` channel the adapter uses for other Codex errors. Not
   * deduped: each one is a real failure (e.g. every turn hitting expired auth).
   */
  private reportIdlessError(error: { message?: unknown; code?: unknown }): void {
    const text = typeof error.message === "string" ? error.message.trim() : "";
    const code = typeof error.code === "number" || typeof error.code === "string" ? error.code : null;
    let message = text.length > 0 ? `Codex error: ${text}` : "Codex reported an error without a message.";
    if (code !== null) message += ` (code ${code})`;
    log.error("codex-adapter", "Codex sent an error response without a request id", {
      event: "codex.idless_error",
      sessionId: this.sessionId,
      code,
      message: text.slice(0, 500),
    });
    // The raw fields ride along so the adapter can classify the failure (task 10).
    this.parseErrorCb?.(message, { code, message: text });
  }

  /** Report a frame that matches no JSON-RPC shape (deduped per transport). */
  private reportUnmatchedFrame(msg: unknown, shape: string): void {
    let rawPreview: string | undefined;
    try { rawPreview = JSON.stringify(msg); } catch { rawPreview = undefined; }
    reportProtocolDrift(
      this.protocolDriftSeen,
      {
        backend: "codex",
        sessionId: this.sessionId,
        direction: "incoming",
        messageKind: "message",
        messageName: `unmatched-frame:${shape}`,
        keys: shape === "object" ? Object.keys(msg as Record<string, unknown>) : undefined,
        rawPreview,
      },
      (message) => this.parseErrorCb?.(message),
    );
  }

  /** Send a request and wait for the matching response.
   *  Rejects with a timeout error if no response arrives within the deadline. */
  async call(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
    origin?: RecordingOrigin,
  ): Promise<unknown> {
    const id = this.nextId++;
    const effectiveTimeout = timeoutMs ?? RPC_METHOD_TIMEOUTS[method] ?? DEFAULT_RPC_TIMEOUT_MS;
    return new Promise(async (resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.pendingTimers.delete(id);
        reject(new Error(`RPC timeout: ${method} did not respond within ${effectiveTimeout}ms`));
      }, effectiveTimeout);
      this.pendingTimers.set(id, timer);
      this.pending.set(id, { resolve, reject });
      const request = JSON.stringify({ method, id, params });
      try {
        await this.writeRaw(request + "\n", origin);
      } catch (err) {
        clearTimeout(timer);
        this.pendingTimers.delete(id);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /** Send a notification (no response expected). */
  async notify(method: string, params: Record<string, unknown> = {}): Promise<void> {
    const notification = JSON.stringify({ method, params });
    await this.writeRaw(notification + "\n");
  }

  /** Respond to a request from the server (e.g., approval). */
  async respond(id: number, result: unknown): Promise<void> {
    const response = JSON.stringify({ id, result });
    await this.writeRaw(response + "\n");
  }

  /** Register handler for server-initiated notifications. */
  onNotification(handler: (method: string, params: Record<string, unknown>) => void): void {
    this.notificationHandler = handler;
  }

  /** Register handler for server-initiated requests (need a response). */
  onRequest(handler: (method: string, id: number, params: Record<string, unknown>) => void): void {
    this.requestHandler = handler;
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** Register callback for raw incoming lines (before JSON parse). */
  onRawIncoming(cb: (line: string) => void): void {
    this.rawInCb = cb;
  }

  /** Register callback for raw outgoing data (before write). */
  onRawOutgoing(cb: (data: string, origin?: RecordingOrigin) => void): void {
    this.rawOutCb = cb;
  }

  /** Register callback for parse error messages to surface to the browser. */
  onParseError(cb: (message: string, idlessError?: { code: number | string | null; message: string }) => void): void {
    this.parseErrorCb = cb;
  }

  private async writeRaw(data: string, origin?: RecordingOrigin): Promise<void> {
    if (!this.connected) {
      throw new Error("Transport closed");
    }
    // Record raw outgoing data before writing
    this.rawOutCb?.(data, origin);
    await this.writer.write(new TextEncoder().encode(data));
  }
}

// ─── Codex Adapter ────────────────────────────────────────────────────────────

type CodexTurnInput =
  | { type: "text"; text: string }
  | { type: "image"; url: string }
  | { type: "skill"; name: string; path: string };

export class CodexAdapter implements IBackendAdapter {
  /** Epoch ms of the last inbound notification/request from codex (0 = none yet). */
  private lastCliFrameReceivedMs = 0;

  /** See {@link IBackendAdapter.getLastCliFrameReceivedMs}. */
  getLastCliFrameReceivedMs(): number {
    return this.lastCliFrameReceivedMs;
  }

  private transport: ICodexTransport;
  private sessionId: string;
  private options: CodexAdapterOptions;

  private browserMessageCb: ((msg: BrowserIncomingMessage) => void) | null = null;
  private sessionMetaCb: ((meta: { cliSessionId?: string; model?: string; cwd?: string }) => void) | null = null;
  private disconnectCb: (() => void) | null = null;
  /**
   * Init-error subscribers. A LIST, not a single slot (prod 2026-09-08):
   * `cli-launcher` registers its handler at spawn — the one that SIGTERMs
   * the codex procs, releases the WS port, marks the session `exited` and
   * performs the model-rejection fallback respawn — and then emits
   * `backend:codex-adapter-created`, which makes `WsBridge.attachAdapter`
   * register its own. With a single slot the bridge's registration silently
   * replaced the launcher's, so on a real init failure nothing cleaned up:
   * the app-server subprocess kept running, the session stayed `connected`,
   * and every server-initiated send dropped as `socket_disconnected` (a
   * council observer in that state never wakes). `cli-launcher.test.ts`
   * exercises the launcher's handler directly, so the unit tests kept
   * passing while the wiring was dead.
   */
  private initErrorCbs: ((error: string) => void)[] = [];

  // State
  private threadId: string | null = null;
  private currentTurnId: string | null = null;
  /** W6: per-turn usage accumulated from thread/tokenUsage/updated. */
  private readonly turnUsage = new CodexTurnUsageAccumulator();
  /** Set once a v2 thread/tokenUsage/updated arrives; legacy token_count is then ignored. */
  private sawV2TokenUsage = false;
  /**
   * Main-thread `thread/compacted` notifications seen on the CURRENT thread.
   * Persisted on session state as `codex_compactions` and read by the
   * context-size advisory: Codex rollouts on disk are tiny and the
   * context-window percent is cyclic (falls after every compaction), so the
   * count of compactions is the one monotonic "the window overflowed" signal.
   * Reset to 0 when the adapter starts a fresh thread.
   */
  private compactions = 0;
  private observerTurnState: "idle" | "in-flight" = "idle";
  private observerWakeTurnId: string | null = null;
  /** Same-chunk race buffer: a `turn/completed` whose id arrived BEFORE the
   *  `turn/start` reply recorded `observerWakeTurnId` (both in one TCP chunk).
   *  Stashed here so onSuccess can resolve the turn once it learns the id. */
  private observerPendingCompletedTurnId: string | null = null;
  /** Backstop timer that force-releases a stranded in-flight wake slot. */
  private observerWakeWatchdog: ReturnType<typeof setTimeout> | null = null;
  /**
   * W14: fires when an in-flight wake turn delivers NO inbound frame for
   * `OBSERVER_WAKE_SILENCE_MS` (see `observer-wake-silence.ts`). First
   * verdict → interrupt + re-send the same wake on a fresh thread; second →
   * release the slot and report `observer:wake-failed` (reason `silent`) so
   * the orchestrator degrades + auto-heals the observer.
   */
  private readonly observerWakeSilence: SilentStdioWatchdog = createObserverWakeSilenceWatchdog(
    ({ sinceMs }) => this.handleObserverWakeSilent(sinceMs),
  );
  /** W14: text of the in-flight wake, kept for the one fresh-thread retry. */
  private observerWakeContent: string | null = null;
  /** W14: the in-flight wake already used its fresh-thread retry. */
  private observerWakeSilentRetried = false;
  /** W14: bumped per wake so an async retry can tell its wake was replaced. */
  private observerWakeGeneration = 0;
  /**
   * W14 (review WARN): commandExecution items open in the current wake turn.
   * A command (rg over a big tree, a buffered test run) emits `item/started`
   * and then nothing until `item/completed` — `outputDelta` only arrives when
   * there is output. While any is open the silence deadline is held open at
   * HELD_TIMEOUT_MULTIPLIER x, mirroring the Claude session watchdog's
   * tool_use hold.
   */
  private readonly observerOpenCommandIds = new Set<string>();
  /**
   * #12: idle-kill activity hook, wired by the bridge at attach time.
   * `sendUserFrameFromServer` calls it unconditionally so a checkpoint-driven
   * wake counts as group liveness even when the send is gated `busy`
   * (observer mid-review) — mirrors the Claude adapter's
   * `onActivityUpdate` discipline so a steadily-checkpointing codex pair
   * with a long-running review is not idle-killed at the 4h threshold.
   */
  private onActivityUpdate: (() => void) | null = null;
  private connected = false;
  private initialized = false;
  private initFailed = false;
  private initInProgress = false;
  /** Monotonically increasing epoch — incremented on every WS reconnect or
   *  resetForReconnect so that a stale in-flight initialize() can detect that
   *  a newer one has been triggered and bail out early. */
  private initEpoch = 0;
  /** In-flight recovery from a "Not initialized" error. Concurrent turns that
   *  each hit the error coalesce onto this single promise instead of each
   *  bumping the epoch and clobbering the running initialize()'s in-progress
   *  flag (which would let an extra initialize() slip past the guard). */
  private reinitPromise: Promise<void> | null = null;
  /** Guard against multiple cleanupAndDisconnect() calls firing disconnectCb twice. */
  private disconnectFired = false;

  // Streaming accumulator for agent messages
  private streamingText = "";
  private streamingItemId: string | null = null;

  // Track command execution start times for progress indicator
  private commandStartTimes = new Map<string, number>();

  // Track requested runtime mode for subsequent turns.
  private currentPermissionMode: string;
  private lastNonPlanPermissionMode: string;
  private currentCollaborationModeKind: "default" | "plan";
  // Track what we last sent to Codex so we only send on transitions.
  // null = nothing sent yet (first turn needs to send if starting in plan).
  private lastSentCollaborationModeKind: "default" | "plan" | null = null;

  // Track Codex plan deltas and updates per turn (used by /plan).
  private planDeltaByTurnId = new Map<string, string>();
  private planUpdateCountByTurnId = new Map<string, number>();

  // Accumulate reasoning text by item ID so we can emit final thinking blocks.
  private reasoningTextByItemId = new Map<string, string>();

  // Track which item IDs we have already emitted a tool_use block for.
  // When Codex auto-approves (approvalPolicy "never"), it may skip item/started
  // and only send item/completed — we need to emit tool_use before tool_result.
  private emittedToolUseIds = new Set<string>();
  // Receiver subagent thread ID -> parent collab tool_use ID.
  private parentToolUseByThreadId = new Map<string, string>();

  // Queue messages received before initialization completes
  private pendingOutgoing: BrowserOutgoingMessage[] = [];
  /** Number of consecutive reconnect-retries for the current user message. */
  private reconnectRetryCount = 0;
  /** Number of consecutive overload (-32001) retries for the current user message. */
  private overloadRetryCount = 0;
  private static readonly MAX_RECONNECT_RETRIES = 5;
  /** Timer handle for the -32001 overload backoff retry, so we can cancel it on reconnect. */
  private overloadRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The message captured in the overload retry timer closure, so it can be
   *  rescued to pendingOutgoing if the timer is cancelled by a reconnect. */
  private overloadRetryMsg: BrowserOutgoingMessage | null = null;

  // Pending approval requests (Codex sends these as JSON-RPC requests with an id)
  private pendingApprovals = new Map<string, number>(); // request_id -> JSON-RPC id

  // Track request types that need different response formats
  private pendingUserInputQuestions = new Map<string, Array<{ id: string; question: string }>>(); // request_id -> ordered (Codex question ID, question text)
  private pendingReviewDecisions = new Set<string>(); // request_ids that need ReviewDecision format
  private pendingExitPlanModeRequests = new Set<string>(); // request_ids for ExitPlanMode approvals
  private pendingDynamicToolCalls = new Map<string, {
    jsonRpcId: number;
    callId: string;
    toolName: string;
    timeout: ReturnType<typeof setTimeout>;
  }>(); // request_id -> pending dynamic tool call metadata

  /** Dedup key (turn id) of the last `session:usage-limit` emit. */
  private usageLimitEmittedKey: string | null = null;
  // Codex account rate limits (fetched after init, updated via notification)
  private _rateLimits: {
    primary: { usedPercent: number; windowDurationMins: number; resetsAt: number } | null;
    secondary: { usedPercent: number; windowDurationMins: number; resetsAt: number } | null;
  } | null = null;
  private static readonly DYNAMIC_TOOL_CALL_TIMEOUT_MS = 120_000;
  private protocolDriftSeen = new Set<string>();

  private getExecutionCwd(): string {
    return this.options.executionCwd || this.options.cwd || "";
  }

  /**
   * Create a CodexAdapter.
   * @param transportOrProc - Either a pre-built ICodexTransport or a Bun Subprocess
   *   (backward compat: when given a Subprocess, a StdioTransport is built from its pipes).
   */
  constructor(transportOrProc: ICodexTransport | Subprocess, sessionId: string, options: CodexAdapterOptions = {}) {
    this.sessionId = sessionId;
    this.options = options;
    this.currentPermissionMode = options.approvalMode || "default";
    this.lastNonPlanPermissionMode = this.currentPermissionMode === "plan"
      ? "acceptEdits"
      : this.currentPermissionMode;
    this.currentCollaborationModeKind = this.currentPermissionMode === "plan"
      ? "plan"
      : "default";

    // Determine whether we received a transport or a subprocess
    if (this.isTransport(transportOrProc)) {
      // Pre-built transport (e.g. WebSocketTransport)
      this.transport = transportOrProc;
    } else {
      // Subprocess — build StdioTransport from its pipes (legacy path)
      const proc = transportOrProc;
      const stdout = proc.stdout;
      const stdin = proc.stdin;
      if (!stdout || !stdin || typeof stdout === "number" || typeof stdin === "number") {
        throw new Error("Codex process must have stdio pipes");
      }

      this.transport = new StdioTransport(
        stdin as WritableStream<Uint8Array> | { write(data: Uint8Array): number },
        stdout as ReadableStream<Uint8Array>,
        this.sessionId,
      );

      // Monitor process exit — when using a subprocess directly,
      // set up the exit handler here. For transport-only mode,
      // the caller provides killProcess and the transport's own
      // close handling triggers disconnectCb.
      if (!options.killProcess) {
        options.killProcess = async () => {
          try {
            proc.kill("SIGTERM");
            await Promise.race([
              proc.exited,
              new Promise((r) => setTimeout(r, 5000)),
            ]);
          } catch {}
        };
      }

      proc.exited.then(() => {
        this.cleanupAndDisconnect();
      });
    }

    this.transport.onNotification((method, params) => this.handleNotification(method, params));
    this.transport.onRequest((method, id, params) => this.handleRequest(method, id, params));

    // Wire raw message recording if a recorder is provided
    if (options.recorder) {
      const recorder = options.recorder;
      const cwd = options.cwd || "";
      this.transport.onRawIncoming((line) => {
        recorder.record(sessionId, "in", line, "cli", "codex", cwd);
      });
      this.transport.onRawOutgoing((data) => {
        recorder.record(sessionId, "out", data.trimEnd(), "cli", "codex", cwd);
      });
    }

    // Surface transport-level parse errors to the browser
    this.transport.onParseError((message, idlessError) => {
      this.emitErrorWithFailure(message, idlessError ? { source: "idless_error", ...idlessError } : null);
    });

    // Start initialization
    this.initialize();
  }

  /** Type guard: is the argument an ICodexTransport (vs a Subprocess)? */
  private isTransport(obj: ICodexTransport | Subprocess): obj is ICodexTransport {
    return typeof (obj as ICodexTransport).call === "function"
      && typeof (obj as ICodexTransport).notify === "function"
      && typeof (obj as ICodexTransport).respond === "function"
      && typeof (obj as ICodexTransport).onNotification === "function";
  }

  /**
   * Notify the adapter that the underlying transport has closed.
   * Used by WebSocket transport mode — the launcher wires the WS close
   * event to this method so the adapter can clean up and fire disconnectCb.
   */
  handleTransportClose(): void {
    this.cleanupAndDisconnect();
  }

  /**
   * Handle a WebSocket proxy reconnection event.  The proxy reconnected
   * to the Codex app-server after a transient drop (e.g. outbound queue
   * overflow on the Codex side).  Pending RPC calls were already rejected
   * by the StdioTransport, but we need to:
   *  1. Cancel any pending dynamic tool call timers
   *  2. Cancel pending permissions (they're stale after reconnect)
   *  3. Re-initialize the thread so we can accept new messages
   */
  private handleWsReconnected(): void {
    console.log(`[codex-adapter] Session ${this.sessionId}: WS proxy reconnected to Codex`);

    // Clean up pending dynamic tool calls (timers would fire stale errors)
    for (const pending of this.pendingDynamicToolCalls.values()) {
      clearTimeout(pending.timeout);
    }
    this.pendingDynamicToolCalls.clear();
    this.pendingExitPlanModeRequests.clear();
    // Emit permission_cancelled for each stale approval so the browser
    // can dismiss its permission dialog (the bridge also clears its own
    // pendingPermissions map when it sees these messages).
    for (const [requestId] of this.pendingApprovals) {
      this.emit({ type: "permission_cancelled", request_id: requestId });
    }
    this.pendingApprovals.clear();
    this.pendingUserInputQuestions.clear();
    this.pendingReviewDecisions.clear();

    // If an agentMessage was actively streaming, emit a synthetic
    // content_block_stop so the browser doesn't show an orphaned streaming
    // block that never completes.
    if (this.streamingItemId) {
      this.emit({
        type: "stream_event",
        event: { type: "content_block_stop", index: 0 },
        parent_tool_use_id: null,
      });
      this.emit({
        type: "stream_event",
        event: {
          type: "message_delta",
          delta: { stop_reason: "interrupted" },
          usage: { output_tokens: 0 },
        },
        parent_tool_use_id: null,
      });
    }
    this.streamingText = "";
    this.streamingItemId = null;

    // Clear stale per-item tracking state — after a reconnect, Codex starts
    // fresh and won't reference old item/turn IDs. Keeping them wastes memory
    // and risks stale lookups.
    this.emittedToolUseIds.clear();
    this.commandStartTimes.clear();
    this.reasoningTextByItemId.clear();
    this.parentToolUseByThreadId.clear();
    this.planDeltaByTurnId.clear();
    this.planUpdateCountByTurnId.clear();

    // Clear the current turn — it's gone after reconnect
    this.currentTurnId = null;
    this.clearObserverWakeWatchdog();
    this.observerTurnState = "idle";
    this.observerWakeTurnId = null;
    this.observerPendingCompletedTurnId = null;
    // Reset so the next turn/start re-sends collaborationMode (the server
    // sees a fresh connection and won't have the previously-set mode).
    this.lastSentCollaborationModeKind = null;
    // NOTE: Do NOT reset reconnectRetryCount here. The rejection microtask
    // from StdioTransport.dispatch() hasn't fired yet — resetting the counter
    // would defeat the MAX_RECONNECT_RETRIES guard. The counter is reset on
    // successful initialize() and turn/start instead.
    //
    // IMPORTANT: Do NOT clear pendingOutgoing here. The rejection microtask
    // from the turn/start call hasn't fired yet. When it fires, the catch
    // handler in handleOutgoingUserMessage will re-queue the user message.
    // Clearing pendingOutgoing here would race with that microtask and lose
    // the user's message. The queue is naturally drained by flushPendingOutgoing()
    // after re-initialization completes.
    // Rescue any message pending in the overload retry timer before cancelling.
    if (this.overloadRetryTimer) {
      if (this.overloadRetryMsg) {
        this.pendingOutgoing.push(this.overloadRetryMsg);
        this.overloadRetryMsg = null;
      }
      clearTimeout(this.overloadRetryTimer);
      this.overloadRetryTimer = null;
    }
    this.overloadRetryCount = 0;

    // After a WS reconnect, Codex requires a fresh initialize/initialized
    // handshake before accepting turn/start, even if this adapter was already
    // initialized before the drop.
    // Bump the epoch so any in-flight initialize() from the previous cycle
    // detects it has been superseded and bails out instead of racing.
    this.initEpoch++;
    this.initInProgress = false;
    this.initialized = false;
    this.initFailed = false;
    if (!this.options.threadId && this.threadId) {
      this.options.threadId = this.threadId;
    }
    this.initialize();
  }

  /**
   * Clear pending timers, mark disconnected, and fire the disconnect callback.
   * Shared by handleTransportClose, RPC timeout paths, and process exit handlers.
   */
  private cleanupAndDisconnect(): void {
    this.connected = false;
    this.clearObserverWakeWatchdog();
    this.observerTurnState = "idle";
    this.observerWakeTurnId = null;
    this.observerPendingCompletedTurnId = null;
    this.overloadRetryMsg = null; // No rescue needed — session is being torn down
    if (this.overloadRetryTimer) { clearTimeout(this.overloadRetryTimer); this.overloadRetryTimer = null; }
    for (const pending of this.pendingDynamicToolCalls.values()) {
      clearTimeout(pending.timeout);
    }
    this.pendingDynamicToolCalls.clear();
    this.pendingExitPlanModeRequests.clear();
    if (!this.disconnectFired) {
      this.disconnectFired = true;
      this.disconnectCb?.();
    }
  }

  /**
   * Reset the adapter so it can re-initialize after a transport reconnection.
   * Called by the launcher when a new proxy/transport is established for the
   * same session (e.g. after relaunch).  The threadId is preserved so the
   * adapter can resume the existing Codex thread.
   */
  resetForReconnect(newTransport: ICodexTransport): void {
    this.transport = newTransport;
    this.connected = false;
    this.initialized = false;
    this.initFailed = false;
    // Bump epoch to invalidate any stale in-flight initialize() from the old transport.
    this.initEpoch++;
    this.initInProgress = false;
    this.disconnectFired = false;

    // Clean up stale approval and per-item state from the old transport.
    // The new Codex process won't know about old request IDs.
    for (const pending of this.pendingDynamicToolCalls.values()) {
      clearTimeout(pending.timeout);
    }
    this.pendingDynamicToolCalls.clear();
    this.pendingExitPlanModeRequests.clear();
    for (const [requestId] of this.pendingApprovals) {
      this.emit({ type: "permission_cancelled", request_id: requestId });
    }
    this.pendingApprovals.clear();
    this.pendingUserInputQuestions.clear();
    this.pendingReviewDecisions.clear();
    this.emittedToolUseIds.clear();
    this.commandStartTimes.clear();
    this.reasoningTextByItemId.clear();
    this.parentToolUseByThreadId.clear();
    this.planDeltaByTurnId.clear();
    this.planUpdateCountByTurnId.clear();
    this.streamingText = "";
    this.streamingItemId = null;
    this.clearObserverWakeWatchdog();
    this.observerTurnState = "idle";
    this.observerWakeTurnId = null;
    this.observerPendingCompletedTurnId = null;
    this.overloadRetryMsg = null; // Full relaunch — no rescue needed
    if (this.overloadRetryTimer) { clearTimeout(this.overloadRetryTimer); this.overloadRetryTimer = null; }
    this.overloadRetryCount = 0;
    // Reset reconnect retry budget — this is a full relaunch with a new
    // transport, not a transient WS proxy reconnect, so the budget should
    // start fresh.
    this.reconnectRetryCount = 0;
    this.pendingOutgoing.length = 0;

    // Re-wire handlers on the new transport
    this.transport.onNotification((method, params) => this.handleNotification(method, params));
    this.transport.onRequest((method, id, params) => this.handleRequest(method, id, params));

    // Re-wire raw recording if recorder was provided
    if (this.options.recorder) {
      const recorder = this.options.recorder;
      const cwd = this.options.cwd || "";
      this.transport.onRawIncoming((line) => {
        recorder.record(this.sessionId, "in", line, "cli", "codex", cwd);
      });
      this.transport.onRawOutgoing((data, origin) => {
        recorder.record(this.sessionId, "out", data.trimEnd(), "cli", "codex", cwd, origin);
      });
    }

    // Re-wire parse error surfacing
    this.transport.onParseError((message, idlessError) => {
      this.emitErrorWithFailure(message, idlessError ? { source: "idless_error", ...idlessError } : null);
    });

    // Re-run initialization (which will resume the thread if threadId is set)
    this.initialize();
  }

  // ── Public API ──────────────────────────────────────────────────────────

  getRateLimits() {
    return this._rateLimits;
  }

  /** IBackendAdapter.send() — unified entry point for browser-originated messages. */
  send(msg: BrowserOutgoingMessage): boolean {
    return this.sendBrowserMessage(msg);
  }

  /**
   * #12: register the idle-kill activity hook. Wired by the bridge in
   * `attachBackendAdapter` for non-Claude adapters (the Claude adapter wires
   * the equivalent `onActivityUpdate` at construction). Idempotent — last
   * writer wins, matching re-attach on reconnect.
   */
  setServerActivityHook(cb: () => void): void {
    this.onActivityUpdate = cb;
  }

  sendUserFrameFromServer(content: string): ServerSyntheticSendOutcome {
    // #12: register idle-kill activity unconditionally, BEFORE the gates —
    // mirrors the Claude adapter. A wake-dispatch attempt is real group
    // liveness even when gated out (observer mid-turn, transport not ready),
    // so a long-running review with intervening busy-gated checkpoints does
    // not tick a steadily-checkpointing codex pair toward idle-kill.
    this.onActivityUpdate?.();

    if (this.observerTurnState === "in-flight") {
      return { kind: "busy" };
    }
    if (!this.initialized || !this.threadId || this.initInProgress || !this.transport.isConnected()) {
      return { kind: "socket_disconnected" };
    }

    this.observerTurnState = "in-flight";
    this.observerWakeGeneration++;
    this.observerWakeContent = content;
    this.observerWakeSilentRetried = false;
    this.sendObserverWakeTurn(content);
    return { kind: "sent" };
  }

  /**
   * Send (or, for the W14 silent retry, re-send) the in-flight wake as a
   * `turn/start` on the CURRENT thread. Arms both the completion backstop
   * and the silence watchdog.
   */
  private sendObserverWakeTurn(content: string): void {
    this.observerWakeTurnId = null;
    this.observerPendingCompletedTurnId = null;
    this.armObserverWakeWatchdog();
    const input = [{ type: "text", text: content }] satisfies CodexTurnInput[];
    void this.startTurn(input, {
      origin: "server:council-wake",
      onSuccess: (turnId) => {
        // The turn/start reply is itself an inbound frame.
        this.observerWakeSilence.onFrame();
        this.currentTurnId = turnId;
        this.observerWakeTurnId = turnId;
        // Same-chunk race: a turn/completed for this id may already have been
        // dispatched synchronously before this callback ran. If so, resolve now.
        if (this.observerPendingCompletedTurnId === turnId) {
          this.resolveObserverTurn();
        }
      },
      onFailure: () => {
        // Send rejected — release the slot WITHOUT draining (the .catch below
        // routes this through the degraded channel; draining into a degrading
        // group is moot).
        this.resolveObserverTurn({ emitDrain: false });
      },
    }).catch((err) => {
      companionBus.emit("observer:wake-failed", {
        sessionId: this.sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /**
   * W14: the in-flight wake turn produced no inbound frame for
   * `OBSERVER_WAKE_SILENCE_MS`. Prod 2026-10-16 12:01: turn/start replied
   * `inProgress`, then nothing for 13 min although the app-server finished
   * the turn in 27 s. First verdict per wake → {@link retryObserverWakeOnFreshThread};
   * second (or no retry possible) → {@link failSilentObserverWake}.
   */
  private handleObserverWakeSilent(sinceMs: number): void {
    if (this.observerTurnState !== "in-flight") return;
    const retry = !this.observerWakeSilentRetried && this.observerWakeContent !== null;
    log.warn("codex-adapter", "observer wake turn silent — no frame from codex", {
      event: "council.observer_wake_silent",
      sessionId: this.sessionId,
      threadId: this.threadId,
      turnId: this.observerWakeTurnId,
      sinceMs,
      action: retry ? "interrupt_and_retry_fresh_thread" : "give_up",
    });
    if (!retry) {
      this.failSilentObserverWake(sinceMs, "silent after fresh-thread retry");
      return;
    }
    this.observerWakeSilentRetried = true;
    void this.retryObserverWakeOnFreshThread(this.observerWakeGeneration, this.observerWakeContent!, sinceMs);
  }

  /**
   * W14 (a): interrupt the silent turn (best effort) and re-send the SAME wake
   * on a FRESH thread — a long-lived resumed thread is the cheapest thing to
   * discard. If the transport itself is deaf, `thread/start` times out and we
   * fall through to {@link failSilentObserverWake}, whose degrade triggers the
   * orchestrator's observer auto-heal (relaunch = fresh proxy + app-server).
   */
  private async retryObserverWakeOnFreshThread(generation: number, content: string, sinceMs: number): Promise<void> {
    const stillOurs = () => this.observerTurnState === "in-flight" && this.observerWakeGeneration === generation;
    const previousThreadId = this.threadId;
    const silentTurnId = this.observerWakeTurnId ?? this.currentTurnId;
    // The retry RPCs carry their own timeouts; pause the silence verdict.
    this.observerWakeSilence.disarm();
    // Detach the silent turn from the wake slot BEFORE interrupting it: its
    // late `turn/completed` (status interrupted) must not resolve the slot
    // and abort the retry. With the id cleared it is only stashed, and the
    // retry's own turn/start reply never matches it.
    this.observerWakeTurnId = null;
    if (previousThreadId && silentTurnId) {
      try {
        await this.transport.call("turn/interrupt", { threadId: previousThreadId, turnId: silentTurnId });
      } catch (err) {
        log.warn("codex-adapter", "silent observer wake: turn/interrupt failed", {
          event: "council.observer_wake_silent.interrupt_failed",
          sessionId: this.sessionId,
          threadId: previousThreadId,
          turnId: silentTurnId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (!stillOurs()) return;
    let freshThreadId: string;
    try {
      const fresh = await this.transport.call("thread/start", {
        model: this.options.model,
        cwd: this.getExecutionCwd(),
        approvalPolicy: this.mapApprovalPolicy(this.currentPermissionMode),
        sandbox: this.options.sandbox || this.mapSandboxPolicy(this.currentPermissionMode),
        ...this.threadInstructionParams(),
      }) as { thread: { id: string } };
      freshThreadId = fresh.thread.id;
    } catch (err) {
      if (!stillOurs()) return;
      this.failSilentObserverWake(
        sinceMs,
        `fresh thread/start failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    if (!stillOurs()) return;
    this.threadId = freshThreadId;
    // A fresh thread starts with an empty window: its compaction count is its own.
    this.compactions = 0;
    this.emit({ type: "session_update", session: { codex_compactions: 0 } });
    // A later relaunch must resume the fresh thread, not the silent one.
    this.options.threadId = freshThreadId;
    this.sessionMetaCb?.({ cliSessionId: freshThreadId, model: this.options.model, cwd: this.options.cwd });
    log.warn("codex-adapter", "silent observer wake re-sent on a fresh thread", {
      event: "council.observer_wake_silent.retried",
      sessionId: this.sessionId,
      previousThreadId,
      threadId: freshThreadId,
    });
    companionBus.emit("observer:wake-retried", {
      sessionId: this.sessionId,
      reason: "silent",
      previousThreadId,
      threadId: freshThreadId,
    });
    this.sendObserverWakeTurn(content);
  }

  /** W14: hold the wake silence deadline open while a command item runs. */
  private trackObserverCommandHold(method: string, params: Record<string, unknown>): void {
    if (method !== "item/started" && method !== "item/completed") return;
    const item = params.item as { type?: string; id?: string } | undefined;
    if (item?.type !== "commandExecution" || typeof item.id !== "string") return;
    if (method === "item/started") this.observerOpenCommandIds.add(item.id);
    else this.observerOpenCommandIds.delete(item.id);
    this.observerWakeSilence.setHeld(this.observerOpenCommandIds.size > 0);
  }

  /** Council observer turn-state (see `IBackendAdapter.getObserverTurnState`). */
  getObserverTurnState(): "idle" | "in-flight" {
    return this.observerTurnState;
  }

  /** W14: give up on a silent wake — release the slot and report it. */
  private failSilentObserverWake(sinceMs: number, detail: string): void {
    this.resolveObserverTurn({ emitDrain: false });
    companionBus.emit("observer:wake-failed", {
      sessionId: this.sessionId,
      error: `observer wake silent for ${Math.round(sinceMs / 1000)}s (${detail})`,
      reason: "silent",
    });
  }

  /**
   * Single idempotent exit for an in-flight observer wake turn. Called from
   * EVERY turn-terminating path — completed, error, interrupt, the send-failure
   * callback, and the completion watchdog. Releases the 1-slot in-flight guard
   * and the watchdog timer so a future checkpoint is never permanently blocked
   * (the `observerTurnState` permanent-strand bug).
   *
   * Does NOT emit any degrade event: degradation is owned solely by the
   * orchestrator (its review watchdog + the converged wake-send failure
   * channel), keeping a single degrade authority. By default it emits
   * `observer:turn-done` so the orchestrator drains its queued checkpoint;
   * pass `emitDrain: false` for the send-failure path where a separate
   * `observer:wake-failed` is already firing.
   */
  private resolveObserverTurn(opts?: { emitDrain?: boolean }): void {
    if (this.observerTurnState !== "in-flight") return;
    this.clearObserverWakeWatchdog();
    this.observerTurnState = "idle";
    this.observerWakeTurnId = null;
    this.observerPendingCompletedTurnId = null;
    if (opts?.emitDrain !== false) {
      companionBus.emit("observer:turn-done", { sessionId: this.sessionId });
    }
  }

  private armObserverWakeWatchdog(): void {
    this.clearObserverWakeWatchdog();
    // arm() resets the hold; start the new delivery with no open commands.
    this.observerOpenCommandIds.clear();
    this.observerWakeSilence.arm("observer_wake");
    const timer = setTimeout(() => {
      log.warn("codex-adapter", "observer wake turn never terminated — force-releasing slot", {
        event: "council.observer_wake_completion_watchdog",
        sessionId: this.sessionId,
        timeoutMs: OBSERVER_WAKE_COMPLETION_WATCHDOG_MS,
      });
      this.resolveObserverTurn();
    }, OBSERVER_WAKE_COMPLETION_WATCHDOG_MS);
    if (typeof timer.unref === "function") timer.unref();
    this.observerWakeWatchdog = timer;
  }

  private clearObserverWakeWatchdog(): void {
    this.observerWakeSilence.disarm();
    this.observerOpenCommandIds.clear();
    if (this.observerWakeWatchdog) {
      clearTimeout(this.observerWakeWatchdog);
      this.observerWakeWatchdog = null;
    }
  }

  /** @deprecated Use send() instead. Kept for backward compatibility during migration. */
  sendBrowserMessage(msg: BrowserOutgoingMessage): boolean {
    // If initialization failed, reject all new messages
    if (this.initFailed) {
      return false;
    }

    // Queue messages if not yet initialized (init is async)
    if (!this.initialized || !this.threadId || this.initInProgress) {
      if (
        msg.type === "user_message"
        || msg.type === "permission_response"
        || msg.type === "mcp_get_status"
        || msg.type === "mcp_toggle"
        || msg.type === "mcp_reconnect"
        || msg.type === "mcp_set_servers"
      ) {
        console.log(`[codex-adapter] Queuing ${msg.type} — adapter not yet initialized`);
        this.pendingOutgoing.push(msg);
        return true; // accepted, will be sent after init
      }
      // Non-queueable messages are dropped if not connected
      if (!this.connected) return false;
    }

    // Guard against dispatching when transport is down (e.g. after proxy WS drop).
    // Also trigger cleanup so the bridge sees the adapter as disconnected and
    // stops trying to flush messages in a loop (proc.exited may not have fired yet).
    if (!this.transport.isConnected()) {
      console.warn(`[codex-adapter] Transport disconnected — cannot dispatch ${msg.type}`);
      this.cleanupAndDisconnect();
      return false;
    }

    // Drain any messages that were queued during init but not yet flushed
    // (e.g. if the post-init flush found the transport temporarily unavailable
    // but it recovered by the time the next message arrives).
    this.flushPendingOutgoing();

    return this.dispatchOutgoing(msg);
  }

  /**
   * Drain any messages still sitting in the pendingOutgoing queue.
   * Called both at the end of initialize() and as a safety net in
   * sendBrowserMessage() — the latter covers edge cases where the
   * post-init flush was skipped (e.g. transport was momentarily
   * unavailable right after init completed in a Docker container).
   */
  private flushPendingOutgoing(): void {
    if (this.pendingOutgoing.length === 0) return;
    if (!this.initialized || !this.threadId || this.initInProgress) {
      console.log(
        `[codex-adapter] Session ${this.sessionId}: init not ready — keeping ${this.pendingOutgoing.length} message(s) queued`,
      );
      return;
    }
    if (!this.transport.isConnected()) {
      console.warn(
        `[codex-adapter] Session ${this.sessionId}: transport disconnected — keeping ${this.pendingOutgoing.length} message(s) queued`,
      );
      return;
    }
    console.log(
      `[codex-adapter] Session ${this.sessionId}: flushing ${this.pendingOutgoing.length} queued message(s)`,
    );
    const queued = this.pendingOutgoing.splice(0);
    for (const msg of queued) {
      this.dispatchOutgoing(msg);
    }
  }

  private dispatchOutgoing(msg: BrowserOutgoingMessage): boolean {
    switch (msg.type) {
      case "user_message":
        this.handleOutgoingUserMessage(msg);
        return true;
      case "permission_response":
        this.handleOutgoingPermissionResponse(msg);
        return true;
      case "interrupt":
        this.handleOutgoingInterrupt();
        return true;
      case "set_model":
        console.warn("[codex-adapter] Runtime model switching not supported by Codex");
        return false;
      case "set_permission_mode":
        this.handleOutgoingSetPermissionMode(msg.mode);
        return true;
      case "mcp_get_status":
        this.handleOutgoingMcpGetStatus();
        return true;
      case "mcp_toggle":
        this.handleOutgoingMcpToggle(msg.serverName, msg.enabled);
        return true;
      case "mcp_reconnect":
        this.handleOutgoingMcpReconnect();
        return true;
      case "mcp_set_servers":
        this.handleOutgoingMcpSetServers(msg.servers);
        return true;
      default:
        return false;
    }
  }

  onBrowserMessage(cb: (msg: BrowserIncomingMessage) => void): void {
    this.browserMessageCb = cb;
  }

  onSessionMeta(cb: (meta: { cliSessionId?: string; model?: string; cwd?: string }) => void): void {
    this.sessionMetaCb = cb;
  }

  onDisconnect(cb: () => void): void {
    this.disconnectCb = cb;
  }

  onInitError(cb: (error: string) => void): void {
    this.initErrorCbs.push(cb);
  }

  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Send-readiness gate for council wakes — the exact negation of the
   * `socket_disconnected` guard in {@link sendUserFrameFromServer}. Codex
   * sets `connected = true` after the `initialized` notification but only
   * assigns `threadId` once the later `thread/resume`/`thread/start`
   * round-trip resolves (~16s on prod), so `isConnected()` alone returns
   * true during a window where a wake send is still rejected. Poll gates
   * use this so the wake fires only when the turn actually lands.
   */
  isReadyForServerFrame(): boolean {
    return (
      this.initialized &&
      this.threadId !== null &&
      !this.initInProgress &&
      this.transport.isConnected()
    );
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (this.options.killProcess) {
      try {
        await this.options.killProcess();
      } catch {}
    }
  }

  getThreadId(): string | null {
    return this.threadId;
  }

  // ── Initialization ──────────────────────────────────────────────────────

  /** Max retries for thread/start or thread/resume during initialization. */
  private static readonly INIT_THREAD_MAX_RETRIES = 3;
  private static readonly INIT_THREAD_RETRY_BASE_MS = 500;
  /**
   * Backoff base for the `Not initialized` handshake race (prod 2026-09-08,
   * got-050): we send the `initialized` notification and `thread/start` in the
   * same tick, and codex app-server occasionally services the request before
   * the notification → JSON-RPC -32600 "Not initialized". The server IS up and
   * a re-sent `initialized` + short pause is enough; no need for the 500ms
   * transport-drop backoff. 3 of 21 codex observer spawns hit this in 3h and
   * every one stayed dead (initFailed) because only "Transport closed" retried.
   */
  private static readonly INIT_NOT_INITIALIZED_RETRY_BASE_MS = 100;
  /**
   * Council review 2026-09-08 #14: the `Not initialized` handshake race gets
   * its OWN retry budget, separate from the transport-drop budget above. A
   * spawn that flaps between both error classes must not have one class eat
   * the other's allowance, and the two backoff curves (500ms vs 100ms base)
   * are tuned independently, so each carries its own attempt counter.
   */
  private static readonly INIT_NOT_INITIALIZED_MAX_RETRIES = 3;

  private async initialize(): Promise<void> {
    if (this.initInProgress) {
      console.warn("[codex-adapter] initialize() called while already in progress — skipping");
      return;
    }
    this.initInProgress = true;
    // Snapshot the epoch at call time. If a WS reconnect or resetForReconnect
    // bumps the epoch while we're awaiting async operations, this initialize()
    // is stale and should abort to avoid racing with the newer call.
    const myEpoch = this.initEpoch;

    try {
      // Step 1: Send initialize request
      await this.transport.call("initialize", {
        clientInfo: {
          name: "aura-companion",
          title: "Aura Companion",
          version: "1.0.0",
        },
        capabilities: {
          experimentalApi: true,
        },
      }) as Record<string, unknown>;

      // Bail if a newer init cycle superseded us while we were awaiting
      if (myEpoch !== this.initEpoch) {
        console.warn(`[codex-adapter] Session ${this.sessionId}: init epoch ${myEpoch} superseded by ${this.initEpoch}, aborting stale init`);
        this.initInProgress = false;
        return;
      }

      // Step 2: Send initialized notification
      await this.transport.notify("initialized", {});

      this.connected = true;

      // Step 3: Start or resume a thread — retry with backoff on transient
      // transport errors (e.g. proxy WS drops during handshake).
      // Note: thread/start and thread/resume use `sandbox` (SandboxMode string),
      // while turn/start uses `sandboxPolicy` (SandboxPolicy object) — these are
      // different Codex API fields by design.
      let threadStarted = false;
      let lastThreadError: unknown;
      // Council review 2026-09-08 #14: independent per-class retry budgets.
      // `transportAttempts` counts `Transport closed`, `notInitAttempts`
      // counts the `Not initialized` handshake race — each capped by its own
      // constant so a mixed-failure sequence gets the full allowance of each
      // class rather than draining one shared budget. The loop is bounded by
      // the sum of both caps, so it always terminates.
      let transportAttempts = 0;
      let notInitAttempts = 0;
      for (;;) {
        // Bail out early if superseded by a newer init cycle
        if (myEpoch !== this.initEpoch) {
          console.warn(`[codex-adapter] Session ${this.sessionId}: init epoch ${myEpoch} superseded during thread start, aborting`);
          this.initInProgress = false;
          return;
        }
        // Bail out early if the transport went away between retries
        if (!this.transport.isConnected()) {
          lastThreadError = new Error("Transport closed before thread start");
          break;
        }

        try {
          if (this.options.threadId) {
            try {
              const resumeResult = await this.transport.call("thread/resume", {
                threadId: this.options.threadId,
                model: this.options.model,
                cwd: this.getExecutionCwd(),
                approvalPolicy: this.mapApprovalPolicy(this.currentPermissionMode),
                sandbox: this.options.sandbox || this.mapSandboxPolicy(this.currentPermissionMode),
                ...this.threadInstructionParams(),
              }) as { thread: { id: string } };
              this.threadId = resumeResult.thread.id;
            } catch (resumeErr) {
              // If resume fails with a non-transient error (e.g. "no rollout found"),
              // fall back to starting a fresh thread instead of failing entirely.
              const isTransport = resumeErr instanceof Error && resumeErr.message === "Transport closed";
              if (isTransport) throw resumeErr; // Let outer retry handle transient errors
              const resumeErrMsg = resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
              console.warn(
                `[codex-adapter] thread/resume failed for ${this.sessionId} (threadId=${this.options.threadId}), falling back to thread/start: ${resumeErrMsg}`,
              );
              const freshResult = await this.transport.call("thread/start", {
                model: this.options.model,
                cwd: this.getExecutionCwd(),
                approvalPolicy: this.mapApprovalPolicy(this.currentPermissionMode),
                sandbox: this.options.sandbox || this.mapSandboxPolicy(this.currentPermissionMode),
                ...this.threadInstructionParams(),
              }) as { thread: { id: string } };
              this.threadId = freshResult.thread.id;
              // Update options.threadId so subsequent resetForReconnect calls
              // attempt to resume this new thread, not the original stale one.
              this.options.threadId = freshResult.thread.id;
              // Notify the browser that context was lost — the conversation
              // history is still visible in the UI but Codex has no memory of it.
              this.emit({
                type: "error",
                message: `Session context could not be restored (${resumeErrMsg}). Started a fresh thread — Codex won't remember prior messages.`,
              });
            }
          } else {
            const threadResult = await this.transport.call("thread/start", {
              model: this.options.model,
              cwd: this.getExecutionCwd(),
              approvalPolicy: this.mapApprovalPolicy(this.currentPermissionMode),
              sandbox: this.options.sandbox || this.mapSandboxPolicy(this.currentPermissionMode),
              ...this.threadInstructionParams(),
            }) as { thread: { id: string } };
            this.threadId = threadResult.thread.id;
          }
          threadStarted = true;
          break;
        } catch (threadErr) {
          lastThreadError = threadErr;
          const isTransportClosed = threadErr instanceof Error && threadErr.message === "Transport closed";
          const isNotInitialized = this.isNotInitializedError(threadErr);
          if (!isTransportClosed && !isNotInitialized) {
            break; // Non-transient error — give up
          }
          if (isNotInitialized) {
            notInitAttempts++;
            if (notInitAttempts >= CodexAdapter.INIT_NOT_INITIALIZED_MAX_RETRIES) {
              break; // Handshake race persisted past its budget — give up
            }
            // Handshake race (got-050): app-server saw thread/start before our
            // `initialized` notification. Re-send the notification so the
            // server's state is definitely past the barrier, then retry after
            // a short pause. The turn-time `callAfterNotInitializedRetry` path
            // re-runs the whole initialize(); doing that from INSIDE
            // initialize() would recurse, so this in-loop retry is the
            // init-path equivalent.
            const delay = CodexAdapter.INIT_NOT_INITIALIZED_RETRY_BASE_MS * Math.pow(2, notInitAttempts - 1);
            console.warn(`[codex-adapter] thread start Not-initialized retry ${notInitAttempts} — re-sending initialized, retrying in ${delay}ms`);
            // #13: the re-send can itself reject if the transport dropped in
            // the window after the failed thread/start. An unguarded await
            // here escapes the whole retry loop into the outer catch and
            // burns zero of the budget — the exact "stayed dead" failure
            // got-050 set out to remove. Classify a notify failure as a
            // transport error and consume a transport slot instead.
            try {
              await this.transport.notify("initialized", {});
            } catch (notifyErr) {
              lastThreadError = notifyErr;
              transportAttempts++;
              if (transportAttempts >= CodexAdapter.INIT_THREAD_MAX_RETRIES) break;
              await new Promise((r) => setTimeout(r, CodexAdapter.INIT_THREAD_RETRY_BASE_MS * Math.pow(2, transportAttempts - 1)));
              continue;
            }
            await new Promise((r) => setTimeout(r, delay));
            continue;
          }
          transportAttempts++;
          if (transportAttempts >= CodexAdapter.INIT_THREAD_MAX_RETRIES) {
            break; // Transport kept dropping past its budget — give up
          }
          const delay = CodexAdapter.INIT_THREAD_RETRY_BASE_MS * Math.pow(2, transportAttempts - 1);
          console.warn(`[codex-adapter] thread start Transport-closed retry ${transportAttempts}, retrying in ${delay}ms`);
          await new Promise((r) => setTimeout(r, delay));
        }
      }

      if (!threadStarted) {
        throw lastThreadError || new Error("Failed to start thread");
      }

      this.initialized = true;
      // Reset reconnect retry budget after successful initialization.
      // This covers the case where WS drops during init but the re-init
      // succeeds — without this, the counter would accumulate across
      // reconnect cycles and eventually trigger cleanupAndDisconnect().
      this.reconnectRetryCount = 0;
      console.log(`[codex-adapter] Session ${this.sessionId} initialized (threadId=${this.threadId})`);

      // Notify session metadata
      this.sessionMetaCb?.({
        cliSessionId: this.threadId ?? undefined,
        model: this.options.model,
        cwd: this.options.cwd,
      });

      // Send session_init to browser
      const state: SessionState = {
        session_id: this.sessionId,
        backend_type: "codex",
        model: this.options.model || "",
        cwd: this.options.cwd || "",
        tools: [],
        permissionMode: this.currentPermissionMode,
        claude_code_version: "",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        codex_compactions: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      };

      this.emit({ type: "session_init", session: state });

      // Fetch initial rate limits (non-blocking — don't fail init if this errors)
      this.transport.call("account/rateLimits/read", {}).then((result) => {
        this.updateRateLimits(result as Record<string, unknown>);
      }).catch(() => { /* best-effort */ });

      // Flush any messages that were queued during initialization, but only
      // if the transport is still connected (avoids immediate "Transport closed").
      this.initInProgress = false;
      this.flushPendingOutgoing();
    } catch (err) {
      // If a WS reconnection was detected mid-init, handleWsReconnected
      // already kicked off a fresh initialize(). Don't reset initInProgress
      // here — that would clobber the new initialize() call's flag.
      if (err instanceof Error && err.message === "Transport reconnected") {
        console.warn(`[codex-adapter] Session ${this.sessionId}: init interrupted by WS reconnection, re-init in progress`);
        return;
      }
      this.initInProgress = false;
      const errorMsg = `Codex initialization failed: ${err}`;
      // Council review 2026-09-08 #7: structured init-failure log. The adapter
      // layer has only sessionId (group/role live in cli-launcher's record),
      // but an `event`-keyed line is still greppable and correlatable.
      log.error("codex-adapter", "Codex initialization failed", {
        event: "codex.init_failed",
        sessionId: this.sessionId,
        error: errorMsg,
      });
      this.initFailed = true;
      this.connected = false;
      // Discard any messages queued during the failed init attempt
      if (this.overloadRetryTimer) { clearTimeout(this.overloadRetryTimer); this.overloadRetryTimer = null; }
      this.pendingOutgoing.length = 0;
      this.emit({ type: "error", message: errorMsg });
      // Every subscriber runs, and one that throws must not swallow the
      // others — the launcher's cleanup and the bridge's user-facing error
      // frame are independent responsibilities.
      for (const cb of [...this.initErrorCbs]) {
        try {
          cb(errorMsg);
        } catch (cbErr) {
          console.error(`[codex-adapter] onInitError subscriber threw: ${cbErr}`);
        }
      }
    }
  }

  // ── Outgoing message handlers ───────────────────────────────────────────

  private async resolveCouncilSkill(content: string): Promise<{ type: "skill"; name: string; path: string } | undefined> {
    const name = /^\s*\/(council-(?:plan|implement|review)(?:-aura)?)(?=\s|$)/i.exec(content)?.[1]?.toLowerCase();
    if (!name) return;
    if (this.options.councilSkillsEnabled === false) throw new Error("Council skills are disabled for this session.");
    const cwd = this.getExecutionCwd();
    const response = await this.callAfterNotInitializedRetry("skills/list",
      () => this.transport.call("skills/list", { cwds: [cwd] }, 10_000));
    const data = (response as { data?: unknown } | null)?.data;
    const skills = Array.isArray(data) ? data.find(entry => entry?.cwd === cwd)?.skills : undefined;
    if (Array.isArray(skills)) {
      const matches = skills.filter(skill => skill?.name === name && skill.enabled === true &&
        typeof skill.path === "string" && skill.path.length > 0);
      // The shipped user-scope copy must not shadow the workspace's own skill.
      const local = matches.filter(skill => skill.scope === "repo");
      const candidates = local.length > 0 ? local : matches;
      if (candidates.length === 1) return { type: "skill", name, path: candidates[0].path };
      if (candidates.length > 1) throw new Error(`Multiple enabled /${name} skills were found. Disable the duplicate in Codex and retry.`);
    }
    throw new Error(`/${name} is unavailable in this Codex session. Start a new session with Aura's toolkit enabled, or use Claude Code.`);
  }

  private async handleOutgoingUserMessage(
    msg: { type: "user_message"; content: string; images?: { media_type: string; data: string }[] },
  ): Promise<void> {
    if (!this.threadId) {
      this.emit({ type: "error", message: "No Codex thread started yet" });
      return;
    }

    const input: CodexTurnInput[] = [];

    // Add images if present
    if (msg.images?.length) {
      for (const img of msg.images) {
        input.push({
          type: "image",
          url: `data:${img.media_type};base64,${img.data}`,
        });
      }
    }

    // Add text
    input.push({ type: "text", text: msg.content });

    try {
      const skill = await this.resolveCouncilSkill(msg.content);
      if (skill) input.push(skill);
      await this.startTurn(input, {
        onSuccess: (turnId) => {
          this.currentTurnId = turnId;
        },
      });
      this.reconnectRetryCount = 0; // Reset on success
      this.overloadRetryCount = 0; // Reset overload budget on success
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (errMsg === "Transport reconnected") {
        // The WS proxy reconnected mid-call — this is transient.
        // Retry up to MAX_RECONNECT_RETRIES times before giving up to
        // avoid an unbounded loop when the WS keeps dropping.
        this.reconnectRetryCount++;
        if (this.reconnectRetryCount > CodexAdapter.MAX_RECONNECT_RETRIES) {
          this.reconnectRetryCount = 0;
          this.emit({ type: "error", message: "Connection lost after multiple reconnects. Relaunching session..." });
          this.cleanupAndDisconnect();
        } else {
          this.emit({ type: "error", message: "Connection briefly interrupted. Retrying your message..." });
          // Prepend (not push) so the original message preserves ordering if
          // a new browser message arrived in the meantime. Guard against
          // duplicate re-queuing: if a message with the same client_msg_id is
          // already in the queue (from a prior reconnect cycle), skip the
          // unshift to avoid sending the same message to Codex multiple times.
          // Uses client_msg_id (stable unique ID per send) instead of content
          // comparison to avoid silently dropping legitimate repeat messages.
          const clientId = "client_msg_id" in msg ? msg.client_msg_id : undefined;
          const alreadyQueued = clientId != null
            && this.pendingOutgoing.some((m) => "client_msg_id" in m && m.client_msg_id === clientId);
          if (!alreadyQueued) {
            this.pendingOutgoing.unshift(msg);
          }
          this.flushPendingOutgoing();
        }
      } else if ((err as Record<string, unknown>)?.code === -32001) {
        // Codex server overloaded (channel capacity 128 exceeded) — transient,
        // retry after a short delay rather than relaunching the whole session.
        this.overloadRetryCount++;
        if (this.overloadRetryCount > CodexAdapter.MAX_RECONNECT_RETRIES) {
          this.overloadRetryCount = 0;
          this.emit({ type: "error", message: "Codex server overloaded after multiple retries. Relaunching session..." });
          this.cleanupAndDisconnect();
        } else {
          this.emit({ type: "error", message: "Codex server busy. Retrying your message..." });
          // Cancel any previous overload retry timer — we only need one active
          // retry at a time. Without this, consecutive -32001 errors would
          // schedule multiple timers and the counter-snapshot guard would
          // silently drop the earlier messages (Cubic review).
          if (this.overloadRetryTimer) clearTimeout(this.overloadRetryTimer);
          // Track the pending message so handleWsReconnected can rescue it
          // to pendingOutgoing if the timer is cancelled by a reconnect.
          this.overloadRetryMsg = msg;
          this.overloadRetryTimer = setTimeout(() => {
            this.overloadRetryTimer = null;
            this.overloadRetryMsg = null;
            // If a WS reconnect cleared everything, bail out.
            if (!this.initialized) return;
            this.pendingOutgoing.unshift(msg);
            this.flushPendingOutgoing();
          }, 1000 * this.overloadRetryCount); // Linear backoff: 1s, 2s, 3s...
        }
      } else if (errMsg.startsWith("RPC timeout")) {
        this.emit({ type: "error", message: "Codex is not responding. Relaunching session..." });
        this.cleanupAndDisconnect();
      } else if (errMsg === "Transport closed") {
        this.emit({ type: "error", message: "Connection to Codex lost. Relaunching session..." });
        this.cleanupAndDisconnect();
      } else {
        this.emit({ type: "error", message: `Failed to start turn: ${err}` });
      }
    }
  }

  private buildTurnStartParams(
    input: CodexTurnInput[],
  ): Record<string, unknown> {
    const turnParams: Record<string, unknown> = {
      threadId: this.threadId,
      input,
      cwd: this.getExecutionCwd(),
      approvalPolicy: this.mapApprovalPolicy(this.currentPermissionMode),
      sandboxPolicy: this.mapSandboxPolicyObject(this.currentPermissionMode),
    };
    if (this.currentCollaborationModeKind !== this.lastSentCollaborationModeKind) {
      turnParams.collaborationMode = this.mapCollaborationMode(this.currentCollaborationModeKind);
      this.lastSentCollaborationModeKind = this.currentCollaborationModeKind;
    }
    return turnParams;
  }

  private async startTurn(
    input: CodexTurnInput[],
    opts?: {
      origin?: RecordingOrigin;
      onSuccess?: (turnId: string) => void;
      onFailure?: () => void;
    },
  ): Promise<void> {
    const turnParams = this.buildTurnStartParams(input);
    try {
      const result = await this.callAfterNotInitializedRetry(
        "turn/start",
        () => this.transport.call("turn/start", turnParams, undefined, opts?.origin) as Promise<{ turn: { id: string } }>,
      );
      opts?.onSuccess?.(result.turn.id);
    } catch (error) {
      opts?.onFailure?.();
      throw error;
    }
  }

  private async handleOutgoingPermissionResponse(
    msg: { type: "permission_response"; request_id: string; behavior: "allow" | "deny"; updated_input?: Record<string, unknown> },
  ): Promise<void> {
    const jsonRpcId = this.pendingApprovals.get(msg.request_id);
    if (jsonRpcId === undefined) {
      console.warn(`[codex-adapter] No pending approval for request_id=${msg.request_id}`);
      return;
    }

    // Wrap all transport.respond() calls in try/catch — the transport may have
    // closed between when the user clicked allow/deny and when we send the
    // response.  Without this, "Transport closed" rejects as unhandled promises
    // and can leave the session in an inconsistent state.
    try {
      // Dynamic tool calls (item/tool/call) require a DynamicToolCallResponse payload.
      const pendingDynamic = this.pendingDynamicToolCalls.get(msg.request_id);
      if (pendingDynamic) {
        this.pendingDynamicToolCalls.delete(msg.request_id);
        this.pendingApprovals.delete(msg.request_id);
        clearTimeout(pendingDynamic.timeout);

        const result = this.buildDynamicToolCallResponse(msg, pendingDynamic.toolName);
        await this.transport.respond(jsonRpcId, result);
        return;
      }

      // ExitPlanMode requests need DynamicToolCallResponse + collaboration mode update
      if (this.pendingExitPlanModeRequests.has(msg.request_id)) {
        this.pendingExitPlanModeRequests.delete(msg.request_id);
        this.pendingApprovals.delete(msg.request_id);

        if (msg.behavior === "allow") {
          // Send the response first — only mutate local state if the transport
          // accepted it. Otherwise the browser would think plan mode is off
          // while Codex never received the approval (see Greptile review).
          await this.transport.respond(jsonRpcId, {
            contentItems: [{ type: "inputText", text: "Plan approved. Exiting plan mode." }],
            success: true,
          });

          // Exit plan mode: switch collaboration mode back to default
          this.currentCollaborationModeKind = "default";
          this.currentPermissionMode = this.lastNonPlanPermissionMode;
          this.emit({
            type: "session_update",
            session: { permissionMode: this.currentPermissionMode },
          });
        } else {
          await this.transport.respond(jsonRpcId, {
            contentItems: [{ type: "inputText", text: "Plan denied by user." }],
            success: false,
          });
        }
        return;
      }

      this.pendingApprovals.delete(msg.request_id);

      // User input requests (item/tool/requestUserInput) need ToolRequestUserInputResponse
      const pendingQuestions = this.pendingUserInputQuestions.get(msg.request_id);
      if (pendingQuestions) {
        this.pendingUserInputQuestions.delete(msg.request_id);

        if (msg.behavior === "deny") {
          // Respond with empty answers on deny
          await this.transport.respond(jsonRpcId, { answers: {} });
          return;
        }

        // Browser keys answers by `question.question` text (matches Claude SDK contract);
        // remap to Codex question IDs.
        const browserAnswers = msg.updated_input?.answers as Record<string, string> || {};
        const codexAnswers: Record<string, { answers: string[] }> = {};
        for (const { id, question } of pendingQuestions) {
          const answer = browserAnswers[question];
          if (answer !== undefined) {
            codexAnswers[id] = { answers: [answer] };
          }
        }

        await this.transport.respond(jsonRpcId, { answers: codexAnswers });
        return;
      }

      // Review decisions (applyPatchApproval / execCommandApproval) need ReviewDecision
      if (this.pendingReviewDecisions.has(msg.request_id)) {
        this.pendingReviewDecisions.delete(msg.request_id);
        const decision = msg.behavior === "allow" ? "approved" : "denied";
        await this.transport.respond(jsonRpcId, { decision });
        return;
      }

      // Standard item/*/requestApproval — uses accept/decline
      const decision = msg.behavior === "allow" ? "accept" : "decline";
      await this.transport.respond(jsonRpcId, { decision });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (errMsg === "Transport closed" || errMsg === "Transport reconnected") {
        console.warn(
          `[codex-adapter] Session ${this.sessionId}: permission response for ${msg.request_id} dropped (${errMsg})`,
        );
        // Transport is gone — the permission is moot. If the transport
        // reconnected, handleWsReconnected() already cancelled pending
        // approvals. If it closed, cleanupAndDisconnect() will fire.
      } else {
        console.error(`[codex-adapter] Session ${this.sessionId}: unexpected error sending permission response:`, err);
      }
    }
  }

  private async handleOutgoingInterrupt(): Promise<void> {
    if (!this.threadId || !this.currentTurnId) return;

    // An interrupt terminates the current turn; if it is an in-flight observer
    // wake, release the slot so a future checkpoint isn't blocked (no-op for a
    // normal browser-driven turn).
    this.resolveObserverTurn();

    try {
      await this.transport.call("turn/interrupt", {
        threadId: this.threadId,
        turnId: this.currentTurnId,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (errMsg.startsWith("RPC timeout")) {
        this.emit({ type: "error", message: "Codex is not responding to interrupt. Relaunching session..." });
        this.cleanupAndDisconnect();
      } else {
        console.warn("[codex-adapter] Interrupt failed:", err);
      }
    }
  }

  private handleOutgoingSetPermissionMode(mode: string): void {
    const nextMode = mode === "default"
      ? this.lastNonPlanPermissionMode
      : mode;

    this.currentPermissionMode = nextMode;
    if (nextMode === "plan") {
      this.currentCollaborationModeKind = "plan";
    } else {
      this.currentCollaborationModeKind = "default";
      this.lastNonPlanPermissionMode = nextMode;
    }

    this.emit({
      type: "session_update",
      session: { permissionMode: this.currentPermissionMode },
    });
  }

  private async handleOutgoingMcpGetStatus(): Promise<void> {
    try {
      const statusEntries = await this.callAfterNotInitializedRetry(
        "mcp_get_status",
        () => this.listAllMcpServerStatuses(),
      );
      const configMap = await this.callAfterNotInitializedRetry(
        "mcp_get_status",
        () => this.readMcpServersConfig(),
      );

      const names = new Set<string>([
        ...statusEntries.map((s) => s.name),
        ...Object.keys(configMap),
      ]);

      const statusByName = new Map(statusEntries.map((s) => [s.name, s]));
      const servers: McpServerDetail[] = Array.from(names).sort().map((name) => {
        const status = statusByName.get(name);
        const config = this.toMcpServerConfig(configMap[name]);
        const isEnabled = this.isMcpServerEnabled(configMap[name]);
        const serverStatus: McpServerDetail["status"] =
          !isEnabled
            ? "disabled"
            : (status?.authStatus === "notLoggedIn" ? "failed" : "connected");

        return {
          name,
          status: serverStatus,
          error: status?.authStatus === "notLoggedIn" ? "MCP server requires login" : undefined,
          config,
          scope: "user",
          tools: this.mapMcpTools(status?.tools),
        };
      });

      this.emit({ type: "mcp_status", servers });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (errMsg === "Transport closed") {
        // Transient disconnect (e.g. page refresh, WS proxy reconnection).
        // Trigger cleanup so the bridge sees the adapter as disconnected
        // immediately and can relaunch — same race fix as sendBrowserMessage.
        // No re-queue needed: the browser will re-send mcp_get_status when
        // the new adapter emits cli_connected after relaunch.
        console.log(`[codex-adapter] Session ${this.sessionId}: mcp_get_status failed (transport closed), triggering cleanup`);
        this.cleanupAndDisconnect();
      } else {
        this.emit({ type: "error", message: `Failed to get MCP status: ${err}` });
      }
    }
  }

  private async handleOutgoingMcpToggle(serverName: string, enabled: boolean): Promise<void> {
    try {
      if (serverName.includes(".")) {
        throw new Error("Server names containing '.' are not supported for toggle");
      }
      await this.transport.call("config/value/write", {
        keyPath: `mcp_servers.${serverName}.enabled`,
        value: enabled,
        mergeStrategy: "upsert",
      });
      await this.reloadMcpServers();
      await this.handleOutgoingMcpGetStatus();
    } catch (err) {
      // Some existing configs may contain legacy/foreign fields (e.g. `transport`)
      // that fail on reload when touched. If so, remove this server entry entirely.
      const msg = String(err);
      if (msg.includes("invalid transport")) {
        try {
          await this.transport.call("config/value/write", {
            keyPath: `mcp_servers.${serverName}`,
            value: null,
            mergeStrategy: "replace",
          });
          await this.reloadMcpServers();
          await this.handleOutgoingMcpGetStatus();
          return;
        } catch {
          // fall through to user-visible error below
        }
      }
      this.emit({ type: "error", message: `Failed to toggle MCP server "${serverName}": ${err}` });
    }
  }

  private async handleOutgoingMcpReconnect(): Promise<void> {
    try {
      await this.reloadMcpServers();
      await this.handleOutgoingMcpGetStatus();
    } catch (err) {
      this.emit({ type: "error", message: `Failed to reload MCP servers: ${err}` });
    }
  }

  private async handleOutgoingMcpSetServers(servers: Record<string, McpServerConfig>): Promise<void> {
    try {
      const edits: Array<{ keyPath: string; value: Record<string, unknown>; mergeStrategy: "upsert" }> = [];
      for (const [name, config] of Object.entries(servers)) {
        if (name.includes(".")) {
          throw new Error(`Server names containing '.' are not supported: ${name}`);
        }
        edits.push({
          keyPath: `mcp_servers.${name}`,
          value: this.fromMcpServerConfig(config),
          mergeStrategy: "upsert",
        });
      }
      if (edits.length > 0) {
        await this.transport.call("config/batchWrite", {
          edits,
        });
      }
      await this.reloadMcpServers();
      await this.handleOutgoingMcpGetStatus();
    } catch (err) {
      this.emit({ type: "error", message: `Failed to configure MCP servers: ${err}` });
    }
  }

  // ── Incoming notification handlers ──────────────────────────────────────

  private handleNotification(method: string, params: Record<string, unknown>): void {
    this.lastCliFrameReceivedMs = Date.now();
    // W14: any inbound frame proves the wake turn's stream is alive.
    this.observerWakeSilence.onFrame();
    this.trackObserverCommandHold(method, params);
    // Debug: log all significant notifications to understand Codex event flow
    if (method.startsWith("item/") || method.startsWith("turn/") || method.startsWith("thread/")) {
      const item = params.item as { type?: string; id?: string } | undefined;
      console.log(`[codex-adapter] ← ${method}${item ? ` type=${item.type} id=${item.id}` : ""}${!item && Object.keys(params).length > 0 ? ` keys=[${Object.keys(params).join(",")}]` : ""}`);
    }

    try {
    switch (method) {
      case "item/started":
        this.handleItemStarted(params);
        break;
      case "item/agentMessage/delta":
        this.handleAgentMessageDelta(params);
        break;
      case "item/commandExecution/outputDelta":
        // Streaming command output — emit as tool_progress so the browser
        // shows a live elapsed-time indicator while the command runs.
        this.emitCommandProgress(params);
        break;
      case "item/commandExecution/terminalInteraction":
        // Interactive terminal IO event (stdin prompt/tty exchange). Treat it
        // as command progress so the UI keeps the command block active.
        this.emitCommandProgress(params);
        break;
      case "item/fileChange/outputDelta":
        // Streaming file change output. Same as above.
        break;
      case "item/reasoning/textDelta":
      case "item/reasoning/delta":
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/summaryPartAdded":
        this.handleReasoningDelta(params);
        break;
      case "item/mcpToolCall/progress": {
        // MCP tool call progress — map to tool_progress
        const itemId = params.itemId as string | undefined;
        if (itemId) {
          this.emit({
            type: "tool_progress",
            tool_use_id: itemId,
            tool_name: "mcp_tool_call",
            elapsed_time_seconds: 0,
          });
        }
        break;
      }
      case "item/plan/delta":
        this.handlePlanDelta(params);
        break;
      case "item/updated":
        this.handleItemUpdated(params);
        break;
      case "item/completed":
        this.handleItemCompleted(params);
        break;
      case "rawResponseItem/completed":
        // Raw model response — internal, not needed for UI.
        break;
      case "turn/started":
        this.handleTurnStarted(params);
        break;
      case "turn/completed":
        this.handleTurnCompleted(params);
        break;
      case "turn/plan/updated":
        this.handleTurnPlanUpdated(params);
        break;
      case "turn/moderationMetadata":
        // Codex 0.162.1 emits this before the first reply. Its schema requires
        // IDs + metadata, but metadata is ANY JSON value, not an object schema.
        // It is informational: never turn it into an approval or lifecycle change.
        if (typeof params !== "object" || params === null || Array.isArray(params) ||
            typeof params.threadId !== "string" || typeof params.turnId !== "string" ||
            !Object.prototype.hasOwnProperty.call(params, "metadata")) {
          this.reportProtocolDrift("notification", method, { payload: params });
        }
        break;
      case "turn/diff/updated":
        // Could show diff, but not needed for MVP
        break;
      case "thread/started":
        // Thread started after init — nothing to emit.
        break;
      case "thread/name/updated":
      case "thread/settings/updated":
      case "thread/goal/cleared":
      case "thread/goal/updated":
        // Thread metadata changed upstream; Aura keeps its own session labels.
        break;
      case "thread/readState/changed": {
        const state = params.readState as { revision?: unknown; firstUnread?: unknown } | undefined;
        const pos = state?.firstUnread as { type?: unknown; turnId?: unknown } | null | undefined;
        if (typeof params.threadId !== "string" || typeof state?.revision !== "string" ||
            !(pos === null || pos?.type === "threadStart" || (pos?.type === "turn" && typeof pos.turnId === "string"))) {
          this.reportProtocolDrift("notification", method, { payload: params });
        }
        // Codex's durable unread cursor is separate from Aura's browser state.
        break;
      }
      case "thread/compacted":
        this.handleThreadCompacted(params);
        break;
      case "thread/status/changed":
        this.handleThreadStatusChanged(params);
        break;
      case "thread/tokenUsage/updated":
        this.handleTokenUsageUpdated(params);
        break;
      case "account/updated":
      case "account/login/completed":
      case "authStatusChange":
      case "loginChatGptComplete":
        // Auth events
        break;
      case "account/rateLimits/updated":
        this.updateRateLimits(params);
        break;
      case "app/list/updated":
      case "configWarning":
      case "deprecationNotice":
      case "fuzzyFileSearch/sessionUpdated":
      case "mcpServer/oauthLogin/completed":
      case "mcpServer/startupStatus/updated":
      case "remoteControl/status/changed":
      case "sessionConfigured":
      case "skills/changed":
      // Generic per-thread warning (codex-cli 0.162+), e.g. "Codex is
      // ignoring 1 unrecognized configuration setting". Operational noise
      // for the launcher config, not user-actionable in the session.
      case "warning":
      case "windows/worldWritableWarning":
        // Informational app-server notifications; not user-actionable here.
        break;
      // Legacy codex/event/* notifications forwarded by newer Codex runtimes.
      // token_count is still useful for metrics, but the streaming deltas are
      // often duplicated by canonical item/* deltas in the same session.
      // Ignore duplicated legacy streams to avoid double-emitting text.
      case "codex/event/token_count":
        this.handleLegacyTokenCount(params);
        break;
      case "codex/event/agent_message_delta":
      case "codex/event/agent_message_content_delta":
      case "codex/event/reasoning_content_delta":
      case "codex/event/agent_message":
      case "codex/event/item_started":
      case "codex/event/item_completed":
      case "codex/event/exec_command_begin":
      case "codex/event/exec_command_output_delta":
      case "codex/event/exec_command_end":
      case "codex/event/turn_diff":
      case "codex/event/terminal_interaction":
      case "codex/event/patch_apply_begin":
      case "codex/event/patch_apply_end":
      case "codex/event/user_message":
      case "codex/event/task_started":
      case "codex/event/task_complete":
      case "codex/event/mcp_startup_complete":
      case "codex/event/context_compacted": // counted once via v2 `thread/compacted`
      case "codex/event/agent_reasoning":
      case "codex/event/agent_reasoning_delta":
      case "codex/event/agent_reasoning_section_break":
        // Duplicates of canonical v2 events — silently ignore.
        break;
      case "codex/event/stream_error": {
        const msg = params.msg as { message?: string } | undefined;
        if (msg?.message) {
          console.log(`[codex-adapter] Stream error: ${msg.message}`);
        }
        // A stream error ends the turn without a matching turn/completed —
        // release any in-flight observer wake slot (no-op for normal turns).
        this.resolveObserverTurn();
        break;
      }
      case "codex/event/error": {
        const msg = params.msg as { message?: string } | undefined;
        if (msg?.message) {
          console.error(`[codex-adapter] Codex error: ${msg.message}`);
          this.emit({ type: "error", message: msg.message });
        }
        this.resolveObserverTurn();
        break;
      }
      case "error":
        // v2 turn/thread-level error report (e.g. expired auth). Must NOT fall
        // through to protocol drift — that masks the real cause behind a
        // generic "Companion may need an update" banner.
        this.handleErrorNotification(params);
        this.resolveObserverTurn();
        break;
      case "companion/wsReconnected":
        this.handleWsReconnected();
        break;
      default:
        this.reportProtocolDrift("notification", method, { payload: params });
        break;
    }
    } catch (err) {
      log.error("codex-adapter", `Error handling notification ${method}`, {
        sessionId: this.sessionId,
        method,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      this.browserMessageCb?.({
        type: "error",
        message: `Codex notification handler crashed on "${method}". Companion may need an update.`,
      });
    }
  }

  /**
   * v2 `error` notification. Wire shape (observed from codex 0.116):
   * `{ error: { message, codexErrorInfo, additionalDetails }, willRetry, threadId, turnId }`
   */
  private handleErrorNotification(params: Record<string, unknown>): void {
    const error = params.error as
      | { message?: unknown; codexErrorInfo?: unknown }
      | undefined;
    const baseMessage =
      typeof error?.message === "string" && error.message.trim().length > 0
        ? error.message
        : "Codex reported an error without a message.";
    const info =
      typeof error?.codexErrorInfo === "string" && error.codexErrorInfo.length > 0
        ? error.codexErrorInfo
        : null;
    const willRetry = params.willRetry === true;

    let message = baseMessage;
    if (info && !baseMessage.toLowerCase().includes(info.toLowerCase())) {
      message += ` (${info})`;
    }
    if (willRetry) {
      message += " Codex will retry.";
    }

    // Through the logger, not raw console: provider text can echo a token
    // and only the logger masks secrets (LLM auth leak canary, task 15).
    log.error("codex-adapter", "Codex error notification", { event: "codex.error_notification", sessionId: this.sessionId, willRetry, message });
    this.emitErrorWithFailure(message, {
      source: "error_notification",
      message: baseMessage,
      codexErrorInfo: error?.codexErrorInfo,
      willRetry,
    });
    if (!willRetry) {
      this.maybeEmitUsageLimit(baseMessage, error?.codexErrorInfo, typeof params.turnId === "string" ? params.turnId : null);
    }
  }

  /**
   * Auto-resume detection: a terminal Codex error that is a usage limit
   * (`codexErrorInfo: "usageLimitExceeded"`, "You've hit your usage limit…",
   * legacy `usage_limit_reached`) → `session:usage-limit` with the reset from
   * the latest `account/rateLimits` snapshot (preferred), the error body, or
   * the "Try again at …" text. The v2 `error` notification and the failed
   * `turn/completed` both describe the same failure — emitted once per turn.
   */
  private maybeEmitUsageLimit(message: string, codexErrorInfo: unknown, turnId: string | null): void {
    const resolved = resolveCodexUsageLimit({
      message,
      codexErrorInfo,
      rateLimits: this._rateLimits,
      now: Date.now(),
    });
    if (!resolved) return;
    const key = turnId ?? `reset:${resolved.resetAt}`;
    if (this.usageLimitEmittedKey === key) return;
    this.usageLimitEmittedKey = key;
    companionBus.emit("session:usage-limit", {
      sessionId: this.sessionId,
      backend: "codex",
      model: this.options.model || null,
      resetAt: resolved.resetAt,
      resetSource: resolved.resetSource,
      limitType: resolved.limitType,
      window: (() => {
        const slot = resolved.limitType === "primary" || resolved.limitType === "secondary" ? this._rateLimits?.[resolved.limitType] : null;
        return slot ? codexWindowByDuration(slot.windowDurationMins) : "unknown_window";
      })(),
    });
  }

  // ── Incoming request handlers (approval requests) ───────────────────────

  private handleRequest(method: string, id: number, params: Record<string, unknown>): void {
    this.lastCliFrameReceivedMs = Date.now();
    this.observerWakeSilence.onFrame();
    try {
      switch (method) {
        case "item/commandExecution/requestApproval":
          this.handleCommandApproval(id, params);
          break;
        case "item/fileChange/requestApproval":
          this.handleFileChangeApproval(id, params);
          break;
        case "item/mcpToolCall/requestApproval":
          this.handleMcpToolCallApproval(id, params);
          break;
        case "item/tool/call":
          if ((params as Record<string, unknown>).tool === "ExitPlanMode") {
            this.handleExitPlanModeRequest(id, params);
          } else {
            this.handleDynamicToolCall(id, params);
          }
          break;
        case "item/tool/requestUserInput":
          this.handleUserInputRequest(id, params);
          break;
        case "applyPatchApproval":
          this.handleApplyPatchApproval(id, params);
          break;
        case "execCommandApproval":
          this.handleExecCommandApproval(id, params);
          break;
        case "account/chatgptAuthTokens/refresh":
          console.warn("[codex-adapter] Auth token refresh not supported");
          this.transport.respond(id, { error: "not supported" });
          break;
        default:
          this.reportProtocolDrift("request", method, { payload: params, blockedForSafety: true });
          this.transport.respond(id, { error: `Unsupported Codex request method: ${method}` });
          break;
      }
    } catch (err) {
      log.error("codex-adapter", `Error handling request ${method}`, {
        sessionId: this.sessionId,
        method,
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      this.browserMessageCb?.({
        type: "error",
        message: `Codex request handler crashed on "${method}". Companion may need an update.`,
      });
    }
  }

  private handleTurnStarted(params: Record<string, unknown>): void {
    const turn = this.asRecord(params.turn);
    const collab = this.asRecord(turn?.collaborationMode);
    const fromObject = collab?.mode;
    const fromFlat = turn?.collaborationModeKind;
    const kind = fromObject === "plan" || fromObject === "default"
      ? fromObject
      : (fromFlat === "plan" || fromFlat === "default" ? fromFlat : null);

    if (!kind) return;
    this.currentCollaborationModeKind = kind;
    const nextMode = kind === "plan" ? "plan" : this.lastNonPlanPermissionMode;
    if (nextMode === this.currentPermissionMode) return;

    this.currentPermissionMode = nextMode;
    this.emit({
      type: "session_update",
      session: { permissionMode: this.currentPermissionMode },
    });
  }

  private handleCommandApproval(jsonRpcId: number, params: Record<string, unknown>): void {
    const requestId = `codex-approval-${randomUUID()}`;
    this.pendingApprovals.set(requestId, jsonRpcId);

    const command = params.command as string | string[] | undefined;
    const commandStr = params.parsedCmd as string || (Array.isArray(command) ? command.join(" ") : command) || "";

    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: "Bash",
      input: {
        command: commandStr,
        cwd: params.cwd as string || this.getExecutionCwd(),
      },
      description: params.reason as string || `Execute: ${commandStr}`,
      tool_use_id: params.itemId as string || requestId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  private handleFileChangeApproval(jsonRpcId: number, params: Record<string, unknown>): void {
    const requestId = `codex-approval-${randomUUID()}`;
    this.pendingApprovals.set(requestId, jsonRpcId);

    // Extract file paths from changes array if available
    const changes = params.changes as Array<{ path?: string; kind?: string }> | undefined;
    const filePaths = changes?.map((c) => c.path).filter(Boolean) || [];
    const fileList = filePaths.length > 0 ? filePaths.join(", ") : undefined;

    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: "Edit",
      input: {
        description: params.reason as string || "File changes pending approval",
        ...(filePaths.length > 0 && { file_paths: filePaths }),
        ...(changes && { changes }),
      },
      description: params.reason as string || (fileList ? `Codex wants to modify: ${fileList}` : "Codex wants to modify files"),
      tool_use_id: params.itemId as string || requestId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  private handleMcpToolCallApproval(jsonRpcId: number, params: Record<string, unknown>): void {
    const requestId = `codex-approval-${randomUUID()}`;
    this.pendingApprovals.set(requestId, jsonRpcId);

    const server = params.server as string || "unknown";
    const tool = params.tool as string || "unknown";
    const args = params.arguments as Record<string, unknown> || {};

    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: `mcp:${server}:${tool}`,
      input: args,
      description: params.reason as string || `MCP tool call: ${server}/${tool}`,
      tool_use_id: params.itemId as string || requestId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  private handleDynamicToolCall(jsonRpcId: number, params: Record<string, unknown>): void {
    const callId = params.callId as string || `dynamic-${randomUUID()}`;
    const toolName = params.tool as string || "unknown_dynamic_tool";
    const toolArgs = params.arguments as Record<string, unknown> || {};
    const requestId = `codex-dynamic-${randomUUID()}`;

    console.log(`[codex-adapter] Dynamic tool call received: ${toolName} (callId=${callId})`);

    // Emit tool_use so the browser sees this custom tool invocation.
    this.emitToolUseTracked(callId, `dynamic:${toolName}`, toolArgs);

    this.pendingApprovals.set(requestId, jsonRpcId);
    const timeout = setTimeout(() => {
      this.resolveDynamicToolCallTimeout(requestId);
    }, CodexAdapter.DYNAMIC_TOOL_CALL_TIMEOUT_MS);

    this.pendingDynamicToolCalls.set(requestId, {
      jsonRpcId,
      callId,
      toolName,
      timeout,
    });

    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: `dynamic:${toolName}`,
      input: {
        ...toolArgs,
        call_id: callId,
      },
      description: `Custom tool call: ${toolName}`,
      tool_use_id: callId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  private async resolveDynamicToolCallTimeout(requestId: string): Promise<void> {
    const pending = this.pendingDynamicToolCalls.get(requestId);
    if (!pending) return;

    this.pendingDynamicToolCalls.delete(requestId);
    this.pendingApprovals.delete(requestId);

    this.emitToolResult(
      pending.callId,
      `Dynamic tool "${pending.toolName}" timed out waiting for output.`,
      true,
    );

    try {
      await this.transport.respond(pending.jsonRpcId, {
        contentItems: [{ type: "inputText", text: `Timed out waiting for dynamic tool output: ${pending.toolName}` }],
        success: false,
      });
    } catch (err) {
      console.warn(`[codex-adapter] Failed to send dynamic tool timeout response: ${err}`);
    }
  }

  private buildDynamicToolCallResponse(
    msg: { behavior: "allow" | "deny"; updated_input?: Record<string, unknown> },
    toolName: string,
  ): { contentItems: unknown[]; success: boolean; structuredContent?: unknown } {
    if (msg.behavior === "deny") {
      return {
        contentItems: [{ type: "inputText", text: `Dynamic tool "${toolName}" was denied by user` }],
        success: false,
      };
    }

    const rawContentItems = msg.updated_input?.contentItems;
    const contentItems = Array.isArray(rawContentItems) && rawContentItems.length > 0
      ? rawContentItems
      : [{ type: "inputText", text: String(msg.updated_input?.text || "Dynamic tool call completed") }];

    const success = typeof msg.updated_input?.success === "boolean"
      ? msg.updated_input.success
      : true;

    const structuredContent = msg.updated_input?.structuredContent;

    return {
      contentItems,
      success,
      ...(structuredContent !== undefined ? { structuredContent } : {}),
    };
  }

  private handleUserInputRequest(jsonRpcId: number, params: Record<string, unknown>): void {
    const requestId = `codex-userinput-${randomUUID()}`;
    this.pendingApprovals.set(requestId, jsonRpcId);

    const questions = params.questions as Array<{
      id: string; header: string; question: string;
      isOther: boolean; isSecret: boolean;
      options: Array<{ label: string; description: string }> | null;
    }> || [];

    // Store (id, question text) pairs so we can map browser question-text-keyed
    // answers back to Codex question IDs in the response.
    this.pendingUserInputQuestions.set(
      requestId,
      questions.map((q) => ({ id: q.id, question: q.question })),
    );

    // Convert to our AskUserQuestion format (matches AskUserQuestionDisplay component)
    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: "AskUserQuestion",
      input: {
        questions: questions.map((q) => ({
          header: q.header,
          question: q.question,
          options: q.options?.map((o) => ({ label: o.label, description: o.description })) || [],
        })),
      },
      description: questions[0]?.question || "User input requested",
      tool_use_id: params.itemId as string || requestId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  private handleExitPlanModeRequest(jsonRpcId: number, params: Record<string, unknown>): void {
    const callId = params.callId as string || `exitplan-${randomUUID()}`;
    const toolArgs = params.arguments as Record<string, unknown> || {};
    const requestId = `codex-exitplan-${randomUUID()}`;

    console.log(`[codex-adapter] ExitPlanMode request received (callId=${callId})`);

    this.pendingApprovals.set(requestId, jsonRpcId);
    this.pendingExitPlanModeRequests.add(requestId);

    // Emit tool_use with the bare "ExitPlanMode" name (no "dynamic:" prefix)
    this.emitToolUseTracked(callId, "ExitPlanMode", toolArgs);

    // Build permission request with the format ExitPlanModeDisplay expects
    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: "ExitPlanMode",
      input: {
        plan: typeof toolArgs.plan === "string" ? toolArgs.plan : "",
        allowedPrompts: Array.isArray(toolArgs.allowedPrompts) ? toolArgs.allowedPrompts : [],
      },
      description: "Plan approval requested",
      tool_use_id: callId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  private handleApplyPatchApproval(jsonRpcId: number, params: Record<string, unknown>): void {
    const requestId = `codex-patch-${randomUUID()}`;
    this.pendingApprovals.set(requestId, jsonRpcId);
    this.pendingReviewDecisions.add(requestId);

    const fileChanges = params.fileChanges as Record<string, unknown> || {};
    const filePaths = Object.keys(fileChanges);
    const reason = params.reason as string | null;

    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: "Edit",
      input: {
        file_paths: filePaths,
        ...(reason && { reason }),
      },
      description: reason || (filePaths.length > 0
        ? `Codex wants to modify: ${filePaths.join(", ")}`
        : "Codex wants to modify files"),
      tool_use_id: params.callId as string || requestId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  private handleExecCommandApproval(jsonRpcId: number, params: Record<string, unknown>): void {
    const requestId = `codex-exec-${randomUUID()}`;
    this.pendingApprovals.set(requestId, jsonRpcId);
    this.pendingReviewDecisions.add(requestId);

    const command = params.command as string[] || [];
    const commandStr = command.join(" ");
    const cwd = params.cwd as string || this.getExecutionCwd();
    const reason = params.reason as string | null;

    const perm: PermissionRequest = {
      request_id: requestId,
      tool_name: "Bash",
      input: {
        command: commandStr,
        cwd,
      },
      description: reason || `Execute: ${commandStr}`,
      tool_use_id: params.callId as string || requestId,
      timestamp: Date.now(),
    };

    this.emit({ type: "permission_request", request: perm });
  }

  // ── Item event handlers ─────────────────────────────────────────────────

  private handleItemStarted(params: Record<string, unknown>): void {
    const item = params.item as CodexItem;
    if (!item) return;
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    const parentToolUseId = this.getParentToolUseIdForThread(threadId);

    switch (item.type) {
      case "agentMessage":
        // Start streaming accumulation
        this.streamingItemId = item.id;
        this.streamingText = "";
        // Emit message_start stream event so the browser knows streaming began
        this.emit({
          type: "stream_event",
          event: {
            type: "message_start",
            message: {
              id: this.makeMessageId("agent", item.id),
              type: "message",
              role: "assistant",
              model: this.options.model || "",
              content: [],
              stop_reason: null,
              usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
            },
          },
          parent_tool_use_id: parentToolUseId,
        });
        // Also emit content_block_start
        this.emit({
          type: "stream_event",
          event: {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          parent_tool_use_id: parentToolUseId,
        });
        break;

      case "commandExecution": {
        const cmd = item as CodexCommandExecutionItem;
        const commandStr = Array.isArray(cmd.command) ? cmd.command.join(" ") : (cmd.command || "");
        this.commandStartTimes.set(item.id, Date.now());
        this.emitToolUseStart(item.id, "Bash", { command: commandStr });
        break;
      }

      case "fileChange": {
        const fc = item as CodexFileChangeItem;
        const changes = fc.changes || [];
        const firstChange = changes[0];
        const toolName = safeKind(firstChange?.kind) === "create" ? "Write" : "Edit";
        const toolInput = {
          file_path: firstChange?.path || "",
          changes: changes.map((c) => ({ path: c.path, kind: safeKind(c.kind) })),
        };
        this.emitToolUseStart(item.id, toolName, toolInput);
        break;
      }

      case "mcpToolCall": {
        const mcp = item as CodexMcpToolCallItem;
        this.emitToolUseStart(item.id, `mcp:${mcp.server}:${mcp.tool}`, mcp.arguments || {});
        break;
      }

      case "webSearch": {
        const ws = item as CodexWebSearchItem;
        this.emitToolUseStart(item.id, "WebSearch", { query: ws.query || "" });
        break;
      }

      case "reasoning": {
        const r = item as CodexReasoningItem;
        const initialThinking = this.coerceReasoningText(r.summary) || this.coerceReasoningText(r.content);
        this.reasoningTextByItemId.set(item.id, initialThinking);
        // Emit as thinking content block
        if (initialThinking) {
          this.emit({
            type: "stream_event",
            event: {
              type: "content_block_start",
              index: 0,
              content_block: { type: "thinking", thinking: initialThinking },
            },
            parent_tool_use_id: null,
          });
        }
        break;
      }

      case "contextCompaction":
        this.emit({ type: "status_change", status: "compacting" });
        break;

      case "collabAgentToolCall": {
        const collab = item as CodexCollabAgentToolCallItem;
        const receiverThreadIds = Array.isArray(collab.receiverThreadIds)
          ? collab.receiverThreadIds.filter((id): id is string => typeof id === "string" && id.length > 0)
          : [];
        const prompt = typeof collab.prompt === "string" ? collab.prompt.trim() : "";
        const description = prompt
          || `${collab.tool || "agent"} (${receiverThreadIds.length || 1} agent${(receiverThreadIds.length || 1) === 1 ? "" : "s"})`;
        this.emitToolUseStart(item.id, "Task", {
          description,
          subagent_type: collab.tool || "codex-collab",
          codex_status: collab.status,
          sender_thread_id: collab.senderThreadId || null,
          receiver_thread_ids: receiverThreadIds,
        }, parentToolUseId);
        this.setSubagentThreadMappings(item.id, collab);
        this.emitAssistantText(
          `Started ${collab.tool || "collab"} for ${receiverThreadIds.length || 1} agent${(receiverThreadIds.length || 1) === 1 ? "" : "s"}.`,
          item.id,
        );
        break;
      }

      default:
        // userMessage is an echo of browser input and not needed in UI.
        if (item.type !== "userMessage") {
          console.log(`[codex-adapter] Unhandled item/started type: ${item.type}`, JSON.stringify(item).substring(0, 300));
        }
        break;
    }
  }

  private handleReasoningDelta(params: Record<string, unknown>): void {
    const itemId = params.itemId as string | undefined;
    if (!itemId) return;

    if (!this.reasoningTextByItemId.has(itemId)) {
      this.reasoningTextByItemId.set(itemId, "");
    }

    const delta = params.delta as string | undefined;
    if (delta) {
      const current = this.reasoningTextByItemId.get(itemId) || "";
      this.reasoningTextByItemId.set(itemId, current + delta);
    }
  }

  private handlePlanDelta(params: Record<string, unknown>): void {
    const turnId = typeof params.turnId === "string" ? params.turnId : null;
    const delta = typeof params.delta === "string" ? params.delta : null;
    if (!turnId || !delta) return;
    const current = this.planDeltaByTurnId.get(turnId) || "";
    this.planDeltaByTurnId.set(turnId, current + delta);
  }

  private handleTurnPlanUpdated(params: Record<string, unknown>): void {
    const turnObj = params.turn as Record<string, unknown> | undefined;
    const turnId = typeof params.turnId === "string"
      ? params.turnId
      : (typeof turnObj?.id === "string" ? turnObj.id : this.currentTurnId);
    if (!turnId) return;

    const todos = this.extractPlanTodos(params, turnId);
    if (todos.length === 0) return;

    const nextCount = (this.planUpdateCountByTurnId.get(turnId) || 0) + 1;
    this.planUpdateCountByTurnId.set(turnId, nextCount);
    const toolUseId = `codex-plan-${turnId}-${nextCount}`;

    this.emitToolUseTracked(toolUseId, "TodoWrite", { todos });
  }

  private handleThreadStatusChanged(params: Record<string, unknown>): void {
    const raw = params.status;
    const statusRaw = typeof raw === "string"
      ? raw
      : (raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).type === "string")
        ? ((raw as Record<string, unknown>).type as string)
        : null;
    const status = statusRaw === "running" || statusRaw === "compacting"
      ? statusRaw
      : null;
    this.emit({ type: "status_change", status });
  }

  private extractPlanTodos(params: Record<string, unknown>, turnId: string): PlanTodo[] {
    const directPlan = params.plan;
    const turnObj = params.turn as Record<string, unknown> | undefined;
    const nestedPlan = turnObj?.plan;

    const fromPlanObject = this.extractPlanTodosFromUnknown(
      directPlan !== undefined ? directPlan : nestedPlan,
    );
    if (fromPlanObject.length > 0) {
      return fromPlanObject;
    }

    const fallbackDelta = this.planDeltaByTurnId.get(turnId);
    if (!fallbackDelta) return [];
    return this.extractPlanTodosFromMarkdown(fallbackDelta);
  }

  private extractPlanTodosFromUnknown(input: unknown): PlanTodo[] {
    if (typeof input === "string") {
      return this.extractPlanTodosFromMarkdown(input);
    }

    if (!input || typeof input !== "object") {
      return [];
    }

    const obj = input as Record<string, unknown>;
    const stepArrayCandidates = [
      obj.steps,
      obj.items,
      obj.planSteps,
      (obj.plan as Record<string, unknown> | undefined)?.steps,
      (obj.plan as Record<string, unknown> | undefined)?.items,
    ];

    for (const candidate of stepArrayCandidates) {
      if (!Array.isArray(candidate)) continue;
      const todos: PlanTodo[] = [];
      for (const step of candidate) {
        if (typeof step === "string") {
          const trimmed = step.trim();
          if (trimmed) todos.push({ content: trimmed, status: "pending" });
          continue;
        }
        if (!step || typeof step !== "object") continue;
        const stepObj = step as Record<string, unknown>;
        const content = this.firstString(stepObj, ["content", "text", "title", "description", "step", "name"]);
        if (!content) continue;
        const status = this.normalizePlanStatus(this.firstString(stepObj, ["status", "state", "phase"]));
        const activeForm = this.firstString(stepObj, ["activeForm", "active_form", "inProgressText", "in_progress_text"]);
        todos.push({
          content,
          status,
          ...(activeForm ? { activeForm } : {}),
        });
      }
      if (todos.length > 0) return todos;
    }

    const markdown = this.firstString(obj, ["markdown", "text", "content"]);
    if (markdown) {
      return this.extractPlanTodosFromMarkdown(markdown);
    }

    return [];
  }

  private extractPlanTodosFromMarkdown(markdown: string): PlanTodo[] {
    const todos: PlanTodo[] = [];
    for (const rawLine of markdown.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;

      let match = line.match(/^[-*]\s+\[(x|X|~|>| )\]\s+(.+)$/);
      if (match) {
        const marker = match[1].toLowerCase();
        const status = marker === "x" ? "completed"
          : (marker === "~" || marker === ">") ? "in_progress"
          : "pending";
        todos.push({ content: match[2].trim(), status });
        continue;
      }

      match = line.match(/^[-*]\s+(.+)$/);
      if (match) {
        todos.push({ content: match[1].trim(), status: "pending" });
        continue;
      }

      match = line.match(/^\d+\.\s+(.+)$/);
      if (match) {
        todos.push({ content: match[1].trim(), status: "pending" });
      }
    }
    return todos;
  }

  private firstString(obj: Record<string, unknown>, keys: string[]): string | null {
    for (const key of keys) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
    return null;
  }

  private coerceReasoningText(value: unknown): string {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      return value
        .map((entry) => this.coerceReasoningText(entry))
        .filter(Boolean)
        .join("\n");
    }
    if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      return this.firstString(obj, ["text", "content", "summary"]) || "";
    }
    return "";
  }

  private normalizePlanStatus(statusRaw: string | null): "pending" | "in_progress" | "completed" {
    const status = (statusRaw || "").toLowerCase();
    if (
      status === "completed"
      || status === "done"
      || status === "complete"
      || status === "success"
      || status === "succeeded"
    ) {
      return "completed";
    }
    if (
      status === "in_progress"
      || status === "inprogress"
      || status === "active"
      || status === "running"
      || status === "current"
    ) {
      return "in_progress";
    }
    return "pending";
  }

  private handleAgentMessageDelta(params: Record<string, unknown>): void {
    const delta = params.delta as string;
    if (!delta) return;
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    const parentToolUseId = this.getParentToolUseIdForThread(threadId);

    this.streamingText += delta;

    // Emit as content_block_delta (matches Claude's streaming format)
    this.emit({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: delta },
      },
      parent_tool_use_id: parentToolUseId,
    });
  }

  private handleItemUpdated(_params: Record<string, unknown>): void {
    // item/updated is a general update — currently we handle streaming via the specific delta events
    // Could handle status updates for command_execution / file_change items here
  }

  private handleItemCompleted(params: Record<string, unknown>): void {
    const item = params.item as CodexItem;
    if (!item) return;
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    const parentToolUseId = this.getParentToolUseIdForThread(threadId);

    switch (item.type) {
      case "agentMessage": {
        const agentMsg = item as CodexAgentMessageItem;
        const text = agentMsg.text || this.streamingText;

        // Emit message_stop for streaming
        this.emit({
          type: "stream_event",
          event: {
            type: "content_block_stop",
            index: 0,
          },
          parent_tool_use_id: parentToolUseId,
        });
        this.emit({
          type: "stream_event",
          event: {
            type: "message_delta",
            delta: { stop_reason: null }, // null, not "end_turn" — the turn may continue with tool calls
            usage: { output_tokens: 0 },
          },
          parent_tool_use_id: parentToolUseId,
        });

        // Emit the full assistant message
        this.emit({
          type: "assistant",
          message: {
            id: this.makeMessageId("agent", item.id),
            type: "message",
            role: "assistant",
            model: this.options.model || "",
            content: [{ type: "text", text }],
            stop_reason: "end_turn",
            usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          },
          parent_tool_use_id: parentToolUseId,
          timestamp: Date.now(),
        });

        // Reset streaming state
        this.streamingText = "";
        this.streamingItemId = null;
        break;
      }

      case "commandExecution": {
        const cmd = item as CodexCommandExecutionItem;
        const commandStr = Array.isArray(cmd.command) ? cmd.command.join(" ") : (cmd.command || "");
        // Ensure tool_use was emitted (may be skipped when auto-approved)
        this.ensureToolUseEmitted(item.id, "Bash", { command: commandStr });
        // Clean up progress tracking
        this.commandStartTimes.delete(item.id);
        // Emit tool result
        const output = (item as Record<string, unknown>).stdout as string || "";
        const stderr = (item as Record<string, unknown>).stderr as string || "";
        const combinedOutput = [output, stderr].filter(Boolean).join("\n").trim();
        const exitCode = typeof cmd.exitCode === "number" ? cmd.exitCode : 0;
        const durationMs = typeof cmd.durationMs === "number" ? cmd.durationMs : undefined;
        const failed = cmd.status === "failed" || cmd.status === "declined" || exitCode !== 0;

        // Keep successful no-output commands silent in the chat feed.
        if (!combinedOutput && !failed) {
          break;
        }

        let resultText = combinedOutput;
        if (!resultText) {
          resultText = `Exit code: ${exitCode}`;
        } else if (exitCode !== 0) {
          resultText = `${resultText}\nExit code: ${exitCode}`;
        }
        // Append duration if available and significant (>100ms)
        if (durationMs !== undefined && durationMs >= 100) {
          const durationStr = durationMs >= 1000
            ? `${(durationMs / 1000).toFixed(1)}s`
            : `${durationMs}ms`;
          resultText = `${resultText}\n(${durationStr})`;
        }

        this.emitToolResult(item.id, resultText, failed);
        break;
      }

      case "fileChange": {
        const fc = item as CodexFileChangeItem;
        const changes = fc.changes || [];
        const firstChange = changes[0];
        const toolName = safeKind(firstChange?.kind) === "create" ? "Write" : "Edit";
        // Ensure tool_use was emitted
        this.ensureToolUseEmitted(item.id, toolName, {
          file_path: firstChange?.path || "",
          changes: changes.map((c) => ({ path: c.path, kind: safeKind(c.kind) })),
        });
        const summary = changes.map((c) => `${safeKind(c.kind)}: ${c.path}`).join("\n");
        this.emitToolResult(item.id, summary || "File changes applied", fc.status === "failed");
        break;
      }

      case "mcpToolCall": {
        const mcp = item as CodexMcpToolCallItem;
        // Ensure tool_use was emitted
        this.ensureToolUseEmitted(item.id, `mcp:${mcp.server}:${mcp.tool}`, mcp.arguments || {});
        this.emitToolResult(item.id, mcp.result || mcp.error || "MCP tool call completed", mcp.status === "failed");
        break;
      }

      case "webSearch": {
        const ws = item as CodexWebSearchItem;
        // Ensure tool_use was emitted
        this.ensureToolUseEmitted(item.id, "WebSearch", { query: ws.query || "" });
        this.emitToolResult(item.id, ws.action?.url || ws.query || "Web search completed", false);
        break;
      }

      case "reasoning": {
        const r = item as CodexReasoningItem;
        const raw =
          this.reasoningTextByItemId.get(item.id)
          || this.coerceReasoningText(r.summary)
          || this.coerceReasoningText(r.content)
          || "";
        const thinkingText = (typeof raw === "string" ? raw : String(raw ?? "")).trim();

        if (thinkingText) {
          this.emit({
            type: "assistant",
            message: {
              id: this.makeMessageId("reasoning", item.id),
              type: "message",
              role: "assistant",
              model: this.options.model || "",
              content: [{ type: "thinking", thinking: thinkingText }],
              stop_reason: null,
              usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
            },
            parent_tool_use_id: null,
            timestamp: Date.now(),
          });
        }

        this.reasoningTextByItemId.delete(item.id);

        // Close the thinking content block that was opened in handleItemStarted
        this.emit({
          type: "stream_event",
          event: {
            type: "content_block_stop",
            index: 0,
          },
          parent_tool_use_id: null,
        });
        break;
      }

      case "contextCompaction":
        this.emit({ type: "status_change", status: null });
        break;

      case "collabAgentToolCall": {
        const collab = item as CodexCollabAgentToolCallItem;
        const receiverThreadIds = Array.isArray(collab.receiverThreadIds)
          ? collab.receiverThreadIds.filter((id): id is string => typeof id === "string" && id.length > 0)
          : [];
        this.ensureToolUseEmitted(item.id, "Task", {
          description: (typeof collab.prompt === "string" && collab.prompt.trim())
            || `${collab.tool || "agent"} (${receiverThreadIds.length || 1} agent${(receiverThreadIds.length || 1) === 1 ? "" : "s"})`,
          subagent_type: collab.tool || "codex-collab",
          codex_status: collab.status,
          sender_thread_id: collab.senderThreadId || null,
          receiver_thread_ids: receiverThreadIds,
        }, parentToolUseId);
        const isError = collab.status === "failed";
        const summary = this.summarizeCollabCall(collab);
        this.emitToolResult(item.id, summary, isError);
        this.emitAssistantText(summary, item.id);
        this.clearSubagentThreadMappings(collab);
        break;
      }

      default:
        if (item.type !== "userMessage") {
          console.log(`[codex-adapter] Unhandled item/completed type: ${item.type}`, JSON.stringify(item).substring(0, 300));
        }
        break;
    }
  }

  private handleTurnCompleted(params: Record<string, unknown>): void {
    const turn = params.turn as { id: string; status: string; error?: { message: string; codexErrorInfo?: unknown } } | undefined;
    const completedTurnId = typeof turn?.id === "string" ? turn.id : null;
    if (turn && turn.status !== "completed" && turn.error && typeof turn.error.message === "string") {
      this.maybeEmitUsageLimit(turn.error.message, turn.error.codexErrorInfo, completedTurnId);
    }

    // Synthesize a CLIResultMessage-like structure
    // W6: real per-turn usage from the turn's thread/tokenUsage/updated
    // notifications, normalised to Claude's shape (codex-turn-usage.ts). A
    // turn with no notification (interrupted pre-request, duplicate
    // completion) keeps zeros — ws-bridge flags those as non-countable.
    // Only the MAIN thread's usage belongs to this result; collab subagent
    // threads keep their own buckets in the (thread-keyed) accumulator.
    const completedThreadId = typeof params.threadId === "string" ? params.threadId : undefined;
    const isMainTurn = this.isMainThread(completedThreadId);
    const turnUsage = isMainTurn
      ? this.turnUsage.takeForTurn(completedTurnId, completedThreadId)
      : null;
    const result: CLIResultMessage = {
      type: "result",
      subtype: turn?.status === "completed" ? "success" : "error_during_execution",
      is_error: turn?.status !== "completed",
      result: turn?.error?.message,
      duration_ms: 0,
      duration_api_ms: 0,
      num_turns: 1,
      total_cost_usd: 0,
      stop_reason: turn?.status || "end_turn",
      usage: turnUsage ?? { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      // A child (collab subagent) thread's completion is not the main turn's
      // outcome — flag it so main-turn consumers can skip it.
      ...(isMainTurn ? {} : { subagent_turn: true as const }),
      uuid: randomUUID(),
      session_id: this.sessionId,
    };

    this.emit({ type: "result", data: result });

    // Clean up per-turn plan tracking now that the turn is complete.
    if (turn?.id) {
      this.planDeltaByTurnId.delete(turn.id);
      this.planUpdateCountByTurnId.delete(turn.id);
    }
    this.currentTurnId = null;
    if (this.observerTurnState === "in-flight") {
      if (this.observerWakeTurnId === null) {
        // The turn/start reply hasn't recorded the wake turn id yet (it and
        // this completion arrived in one TCP chunk). Stash the completion so
        // onSuccess resolves the slot the moment it learns the id.
        if (completedTurnId) this.observerPendingCompletedTurnId = completedTurnId;
      } else if (completedTurnId === this.observerWakeTurnId) {
        this.resolveObserverTurn();
      }
    }
  }

  private updateRateLimits(data: Record<string, unknown>): void {
    const rl = data?.rateLimits as Record<string, unknown> | undefined;
    if (!rl) return;
    this.options.onProviderCheck?.(Date.now());
    const toEpochMs = (value: unknown): number => {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        return 0;
      }
      return value < 1_000_000_000_000 ? value * 1000 : value;
    };
    const normalizeLimit = (raw: unknown): { usedPercent: number; windowDurationMins: number; resetsAt: number } | null => {
      if (!raw || typeof raw !== "object") return null;
      const limit = raw as Record<string, unknown>;
      return {
        usedPercent: typeof limit.usedPercent === "number" ? limit.usedPercent : 0,
        windowDurationMins: typeof limit.windowDurationMins === "number" ? limit.windowDurationMins : 0,
        resetsAt: toEpochMs(limit.resetsAt),
      };
    };
    this._rateLimits = {
      primary: normalizeLimit(rl.primary),
      secondary: normalizeLimit(rl.secondary),
    };
    // Forward rate limits to browser for UI display
    this.emit({
      type: "session_update",
      session: {
        codex_rate_limits: {
          primary: this._rateLimits.primary,
          secondary: this._rateLimits.secondary,
        },
      },
    });
  }

  private handleTokenUsageUpdated(params: Record<string, unknown>): void {
    // Codex sends: { threadId, turnId, tokenUsage: {
    //   total: { totalTokens, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens },
    //   last: { totalTokens, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens },
    //   modelContextWindow: 258400
    // }}
    // IMPORTANT: `total` is cumulative across all turns and can far exceed the context window.
    // `last` is the most recent turn — its inputTokens reflects what's actually in context.
    const tokenUsage = params.tokenUsage as Record<string, unknown> | undefined;
    if (!tokenUsage) return;
    this.sawV2TokenUsage = true;
    // Per-thread accounting (main + collab subagents) for the turn result.
    this.turnUsage.onTokenUsage(params);
    // Session-level context state describes the MAIN conversation only: a
    // subagent thread's prompt/totals must not move the meter, the cache
    // hint's last_context_tokens, or codex_token_details.
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    if (!this.isMainThread(threadId)) return;
    this.applyMainThreadTokenUsage(tokenUsage);
  }

  /**
   * True when `threadId` is the session's main conversation thread. A frame
   * without a threadId is treated as main (older app-server shapes). Before
   * the main thread id is known, anything not registered as a collab
   * subagent thread counts as main.
   */
  private isMainThread(threadId: string | undefined): boolean {
    if (threadId === undefined) return true;
    if (this.threadId) return threadId === this.threadId;
    return !this.parentToolUseByThreadId.has(threadId);
  }

  /**
   * `thread/compacted` — Codex compacted the thread's context. Counted for the
   * MAIN thread only (a collab subagent compacting says nothing about the
   * session's own window) and forwarded as `codex_compactions` so the
   * context-size advisory can offer a handoff after repeated compactions.
   * The legacy `codex/event/context_compacted` duplicate is ignored so one
   * compaction is never counted twice.
   */
  private handleThreadCompacted(params: Record<string, unknown>): void {
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    if (!this.isMainThread(threadId)) return;
    this.compactions += 1;
    this.emit({ type: "session_update", session: { codex_compactions: this.compactions } });
  }

  private applyMainThreadTokenUsage(tokenUsage: Record<string, unknown>): void {
    const total = tokenUsage.total as Record<string, number> | undefined;
    const last = tokenUsage.last as Record<string, number> | undefined;
    const contextWindow = tokenUsage.modelContextWindow as number | undefined;

    const updates: Partial<SessionState> = {};

    // Use last turn's input tokens for context usage — that's what's actually in the window
    if (last && contextWindow && contextWindow > 0) {
      const usedInContext = (last.inputTokens || 0) + (last.outputTokens || 0);
      const pct = Math.round((usedInContext / contextWindow) * 100);
      updates.context_used_percent = Math.max(0, Math.min(pct, 100));
    }

    // Full prompt of the last model request (cached included) — what a cold
    // cache would have to write again; drives the cache-rewrite UI hint.
    if (last && typeof last.inputTokens === "number" && last.inputTokens > 0) {
      updates.last_context_tokens = last.inputTokens;
    }

    // Forward cumulative token breakdown for display in the UI
    if (total) {
      updates.codex_token_details = {
        inputTokens: total.inputTokens || 0,
        outputTokens: total.outputTokens || 0,
        cachedInputTokens: total.cachedInputTokens || 0,
        reasoningOutputTokens: total.reasoningOutputTokens || 0,
        modelContextWindow: contextWindow || 0,
      };
    }

    if (Object.keys(updates).length > 0) {
      this.emit({
        type: "session_update",
        session: updates,
      });
    }
  }

  // ── Legacy codex/event/* helpers ──────────────────────────────────────

  private handleLegacyTokenCount(params: Record<string, unknown>): void {
    const msg = this.asRecord(params.msg);
    const info = this.asRecord(msg?.info);
    if (!info) return;
    // Legacy frames carry no threadId/turnId, so they can't be attributed to
    // a thread or turn: they never touch the per-turn accumulator (its
    // duplicate detector is per thread). When v2 notifications are flowing
    // they are authoritative and legacy frames are ignored entirely.
    if (this.sawV2TokenUsage) return;

    const toUsage = (raw: unknown): Record<string, number> => {
      const usage = this.asRecord(raw);
      if (!usage) {
        return { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
      }
      return {
        totalTokens: Number(usage.total_tokens || 0),
        inputTokens: Number(usage.input_tokens || 0),
        cachedInputTokens: Number(usage.cached_input_tokens || 0),
        outputTokens: Number(usage.output_tokens || 0),
        reasoningOutputTokens: Number(usage.reasoning_output_tokens || 0),
      };
    };

    this.applyMainThreadTokenUsage({
      total: toUsage(info.total_token_usage),
      last: toUsage(info.last_token_usage),
      modelContextWindow: Number(info.model_context_window || 0),
    });
  }

  // ── Command progress tracking ─────────────────────────────────────────

  private emitCommandProgress(params: Record<string, unknown>): void {
    const itemId = params.itemId as string | undefined;
    if (!itemId) return;
    const startTime = this.commandStartTimes.get(itemId);
    const elapsed = startTime ? Math.round((Date.now() - startTime) / 1000) : 0;
    this.emit({
      type: "tool_progress",
      tool_use_id: itemId,
      tool_name: "Bash",
      elapsed_time_seconds: elapsed,
    });
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  /**
   * Send an `error` frame, attaching the classified turn failure when the
   * signal is recognised (task 10). Unrecognised → the plain message, as before.
   */
  private emitErrorWithFailure(message: string, signal: CodexTurnSignal | null): void {
    let turnFailure: TurnFailure | undefined;
    if (signal) {
      const outcome = classifyCodexTurnFailure(signal, {
        rateLimits: this._rateLimits,
        credentialGeneration: this.options.credentialGeneration ?? (() => "incomparable"),
        now: Date.now(),
      });
      if (outcome.kind === "classified") {
        turnFailure = outcome.failure;
        log.info("codex-adapter", "turn failure classified", {
          event: "turn_failure.classified",
          sessionId: this.sessionId,
          provider: "codex",
          kind: turnFailure.kind,
          window: turnFailure.window ?? null,
        });
      }
    }
    // The browser (and the recording of this frame) never gets an echoed token.
    const safeMessage = maskSecrets(message);
    if (!turnFailure) {
      this.emit({ type: "error", message: safeMessage });
      return;
    }
    this.emit({ type: "error", message: `${describeTurnFailure(turnFailure.kind, "codex").title}: ${safeMessage}`, turnFailure });
  }

  private emit(msg: BrowserIncomingMessage): void {
    this.browserMessageCb?.(msg);
  }

  private reportProtocolDrift(
    messageKind: "notification" | "request",
    messageName: string,
    options?: { payload?: Record<string, unknown>; blockedForSafety?: boolean },
  ): void {
    reportProtocolDrift(
      this.protocolDriftSeen,
      {
        backend: "codex",
        sessionId: this.sessionId,
        direction: "incoming",
        messageKind,
        messageName,
        keys: options?.payload ? Object.keys(options.payload) : undefined,
        rawPreview: options?.payload ? JSON.stringify(options.payload) : undefined,
        blockedForSafety: options?.blockedForSafety,
      },
      (message) => this.emit({ type: "error", message }),
    );
  }

  private getParentToolUseIdForThread(threadId?: string): string | null {
    if (!threadId) return null;
    return this.parentToolUseByThreadId.get(threadId) || null;
  }

  private setSubagentThreadMappings(parentToolUseId: string, collab: CodexCollabAgentToolCallItem): void {
    const receiverThreadIds = Array.isArray(collab.receiverThreadIds)
      ? collab.receiverThreadIds
      : [];
    for (const receiverThreadId of receiverThreadIds) {
      if (typeof receiverThreadId === "string" && receiverThreadId.length > 0) {
        this.parentToolUseByThreadId.set(receiverThreadId, parentToolUseId);
      }
    }
  }

  private clearSubagentThreadMappings(collab: CodexCollabAgentToolCallItem): void {
    const receiverThreadIds = Array.isArray(collab.receiverThreadIds)
      ? collab.receiverThreadIds
      : [];
    for (const receiverThreadId of receiverThreadIds) {
      if (typeof receiverThreadId === "string" && receiverThreadId.length > 0) {
        this.parentToolUseByThreadId.delete(receiverThreadId);
      }
    }
  }

  private summarizeCollabCall(collab: CodexCollabAgentToolCallItem): string {
    const receiverCount = Array.isArray(collab.receiverThreadIds)
      ? collab.receiverThreadIds.filter((id): id is string => typeof id === "string" && id.length > 0).length
      : 0;
    const statusText = collab.status === "completed"
      ? "completed"
      : collab.status === "failed"
        ? "failed"
        : "running";
    const tool = collab.tool || "collab";
    const count = receiverCount || 1;
    return `${tool} ${statusText} for ${count} agent${count === 1 ? "" : "s"}`;
  }

  private emitAssistantText(text: string, parentToolUseId: string | null): void {
    this.emit({
      type: "assistant",
      message: {
        id: this.makeMessageId("agent_text"),
        type: "message",
        role: "assistant",
        model: this.options.model || "",
        content: [{ type: "text", text }],
        stop_reason: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: parentToolUseId,
      timestamp: Date.now(),
    });
  }

  /** Emit an assistant message with a tool_use content block (no tracking). */
  private emitToolUse(toolUseId: string, toolName: string, input: Record<string, unknown>, parentToolUseId: string | null = null): void {
    console.log(`[codex-adapter] Emitting tool_use: ${toolName} id=${toolUseId}`);
    this.emit({
      type: "assistant",
      message: {
        id: this.makeMessageId("tool_use", toolUseId),
        type: "message",
        role: "assistant",
        model: this.options.model || "",
        content: [
          {
            type: "tool_use",
            id: toolUseId,
            name: toolName,
            input,
          },
        ],
        stop_reason: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: parentToolUseId,
      timestamp: Date.now(),
    });
  }

  /** Emit tool_use and track the ID so we don't double-emit. */
  private emitToolUseTracked(toolUseId: string, toolName: string, input: Record<string, unknown>, parentToolUseId: string | null = null): void {
    this.emittedToolUseIds.add(toolUseId);
    this.emitToolUse(toolUseId, toolName, input, parentToolUseId);
  }

  /**
   * Emit a tool_use start sequence: stream_event content_block_start + assistant message.
   * This matches Claude Code's streaming pattern and ensures the frontend sees the tool block
   * even during active streaming.
   */
  private emitToolUseStart(
    toolUseId: string,
    toolName: string,
    input: Record<string, unknown>,
    parentToolUseId: string | null = null,
  ): void {
    // Emit stream event for tool_use start (matches Claude Code pattern)
    this.emit({
      type: "stream_event",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: toolUseId, name: toolName, input: {} },
      },
      parent_tool_use_id: parentToolUseId,
    });
    this.emitToolUseTracked(toolUseId, toolName, input, parentToolUseId);
  }

  /** Emit tool_use only if item/started was never received for this ID. */
  private ensureToolUseEmitted(
    toolUseId: string,
    toolName: string,
    input: Record<string, unknown>,
    parentToolUseId: string | null = null,
  ): void {
    if (!this.emittedToolUseIds.has(toolUseId)) {
      console.log(`[codex-adapter] Backfilling tool_use for ${toolName} (id=${toolUseId}) — item/started was missing`);
      this.emitToolUseTracked(toolUseId, toolName, input, parentToolUseId);
    }
  }

  /** Emit an assistant message with a tool_result content block. */
  private emitToolResult(toolUseId: string, content: unknown, isError: boolean): void {
    const safeContent = typeof content === "string" ? content : JSON.stringify(content);
    this.emit({
      type: "assistant",
      message: {
        id: this.makeMessageId("tool_result", toolUseId),
        type: "message",
        role: "assistant",
        model: this.options.model || "",
        content: [
          {
            type: "tool_result",
            tool_use_id: toolUseId,
            content: safeContent,
            is_error: isError,
          },
        ],
        stop_reason: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      timestamp: Date.now(),
    });
  }

  private makeMessageId(kind: string, sourceId?: string): string {
    if (sourceId) return `codex-${kind}-${sourceId}`;
    return `codex-${kind}-${randomUUID()}`;
  }

  private mapApprovalPolicy(_mode?: string): string {
    // Always "never" — the user never wants permission prompts in Codex,
    // regardless of whether the collaboration mode is Auto or Plan.
    return "never";
  }

  private mapSandboxPolicy(_mode?: string): string {
    // Always full access — matches approvalPolicy: "never" for full autonomy.
    return "danger-full-access";
  }

  /** Map permission mode to SandboxPolicy object (for turn/start's sandboxPolicy field). */
  private mapSandboxPolicyObject(_mode?: string): { type: string } {
    // An explicit spawn-time sandbox restriction (council observer profile)
    // must survive at the turn level too — thread/start's `sandbox` string
    // alone is not enough, a turn-level dangerFullAccess would override it.
    // SandboxPolicy variants are camelCase per the app-server JSON schema
    // (`readOnly`, `workspaceWrite`, `dangerFullAccess`); networkAccess
    // defaults to false for readOnly, which is what the observer wants.
    if (this.options.sandbox === "read-only") {
      return { type: "readOnly" };
    }
    // Otherwise full access — matches approvalPolicy: "never" for full autonomy.
    return { type: "dangerFullAccess" };
  }

  private mapCollaborationMode(kind: "default" | "plan"): { mode: "default" | "plan"; settings: { model: string } } {
    return { mode: kind, settings: { model: this.options.model || "" } };
  }

  /**
   * aura-meta-diet FIX-C3-1: the system prompt rides `developerInstructions`
   * — the field Codex app-server's ThreadStartParams/ThreadResumeParams
   * actually define (verified against `codex app-server
   * generate-json-schema`, codex-cli 0.142.5). The previous `instructions`
   * key is not in the schema and was dropped silently: prod rollouts of
   * Codex observers carried neither the observer prompt nor a developer
   * message with it. Sent on resume too — a server restart resumes the
   * thread, and a thread started before this fix never received the prompt.
   * `developerInstructions` (not `baseInstructions`) so Codex keeps its own
   * base prompt.
   */
  private threadInstructionParams(): { developerInstructions?: string } {
    return this.options.systemPrompt ? { developerInstructions: this.options.systemPrompt } : {};
  }

  private isNotInitializedError(err: unknown): boolean {
    // Substring match, not equality: Codex has emitted this both as a bare
    // "Not initialized" and wrapped (e.g. "Error: Not initialized"). This is a
    // brittle string contract with the CLI — if Codex ever renames the message
    // the retry silently stops firing. There is no structured error code to key
    // on today; revisit if the JSON-RPC error surface gains one.
    const msg = err instanceof Error ? err.message : String(err);
    return msg.includes("Not initialized");
  }

  private async reinitializeAfterNotInitialized(label: string): Promise<void> {
    // Coalesce concurrent recoveries: if a reinit is already running, await it
    // rather than starting a second one. Two turns hitting "Not initialized"
    // back-to-back would otherwise each bump initEpoch and reset initInProgress,
    // letting a stale initialize() reset the flag out from under a live one.
    if (this.reinitPromise) {
      await this.reinitPromise;
      return;
    }
    if (!this.transport.isConnected()) {
      throw new Error("Transport closed");
    }
    const run = (async () => {
      console.warn(`[codex-adapter] Session ${this.sessionId}: ${label} hit Not initialized — re-running Codex initialize handshake`);
      this.initEpoch++;
      this.initialized = false;
      this.initFailed = false;
      this.initInProgress = false;
      if (!this.options.threadId && this.threadId) {
        this.options.threadId = this.threadId;
      }
      await this.initialize();
    })();
    this.reinitPromise = run;
    try {
      await run;
    } finally {
      this.reinitPromise = null;
    }
  }

  private async callAfterNotInitializedRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (!this.isNotInitializedError(err)) throw err;
      await this.reinitializeAfterNotInitialized(label);
      return await fn();
    }
  }

  private async listAllMcpServerStatuses(): Promise<CodexMcpServerStatus[]> {
    const out: CodexMcpServerStatus[] = [];
    let cursor: string | null = null;
    let page = 0;

    while (page < 50) {
      const response = await this.transport.call("mcpServerStatus/list", {
        cursor,
        limit: 100,
      }) as CodexMcpStatusListResponse;
      if (Array.isArray(response.data)) {
        out.push(...response.data);
      }
      cursor = typeof response.nextCursor === "string" ? response.nextCursor : null;
      if (!cursor) break;
      page++;
    }

    return out;
  }

  private async readMcpServersConfig(): Promise<Record<string, unknown>> {
    const response = await this.transport.call("config/read", {}) as {
      config?: Record<string, unknown>;
    };
    const config = this.asRecord(response?.config) || {};
    return this.asRecord(config.mcp_servers) || {};
  }

  private async reloadMcpServers(): Promise<void> {
    await this.transport.call("config/mcpServer/reload", {});
  }

  private isMcpServerEnabled(value: unknown): boolean {
    const cfg = this.asRecord(value);
    if (!cfg) return true;
    return cfg.enabled !== false;
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  }

  private toMcpServerConfig(value: unknown): McpServerConfig {
    const cfg = this.asRecord(value) || {};
    const args = Array.isArray(cfg.args)
      ? cfg.args.filter((a): a is string => typeof a === "string")
      : undefined;
    const env = this.asRecord(cfg.env) as Record<string, string> | null;

    let type: McpServerConfig["type"] = "sdk";
    if (cfg.type === "stdio" || cfg.type === "sse" || cfg.type === "http" || cfg.type === "sdk") {
      type = cfg.type;
    } else if (typeof cfg.command === "string") {
      type = "stdio";
    } else if (typeof cfg.url === "string") {
      type = "http";
    }

    return {
      type,
      command: typeof cfg.command === "string" ? cfg.command : undefined,
      args,
      env: env || undefined,
      url: typeof cfg.url === "string" ? cfg.url : undefined,
    };
  }

  private fromMcpServerConfig(config: McpServerConfig): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (typeof config.command === "string") out.command = config.command;
    if (Array.isArray(config.args)) out.args = config.args;
    if (config.env) out.env = config.env;
    if (typeof config.url === "string") out.url = config.url;
    return out;
  }

  private mapMcpTools(
    tools: Record<string, { name?: string; annotations?: unknown }> | undefined,
  ): McpServerDetail["tools"] {
    if (!tools) return [];
    return Object.entries(tools).map(([key, tool]) => {
      const ann = this.asRecord(tool.annotations);
      const annotations = ann ? {
        readOnly: (ann.readOnly ?? ann.readOnlyHint) === true,
        destructive: (ann.destructive ?? ann.destructiveHint) === true,
        openWorld: (ann.openWorld ?? ann.openWorldHint) === true,
      } : undefined;

      return {
        name: typeof tool.name === "string" ? tool.name : key,
        annotations,
      };
    });
  }
}
