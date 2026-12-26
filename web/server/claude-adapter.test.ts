import { vi, describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";

// ─── Stub Bun global for vitest (runs under Node, not Bun) ──────────────────
// Bun.hash is used by isDuplicateCLIMessage in ws-bridge-cli-ingest.ts.
// A simple string hash is sufficient for test determinism.
if (typeof globalThis.Bun === "undefined") {
  (globalThis as any).Bun = {
    hash(input: string | Uint8Array): number {
      const s = typeof input === "string" ? input : new TextDecoder().decode(input);
      let h = 0;
      for (let i = 0; i < s.length; i++) {
        h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
      }
      return h >>> 0; // unsigned 32-bit
    },
  };
}

// Mock node:crypto to return deterministic UUIDs for control_request IDs
let uuidCounter = 0;
vi.mock("node:crypto", () => ({
  randomUUID: () => `test-uuid-${uuidCounter++}`,
}));

// Mock settings-manager to prevent real file system reads
vi.mock("./settings-manager.js", () => ({
  getSettings: () => ({
    aiValidationEnabled: false,
    aiValidationAutoApprove: false,
    aiValidationAutoDeny: false,
    anthropicApiKey: "",
  }),
  DEFAULT_ANTHROPIC_MODEL: "claude-sonnet-4-6",
}));

// Model Registry Task 5: isolate the adapter's pre-send wiring from the
// failover POLICY (which is exhaustively covered in model-availability.test.ts).
// Default passes the requested model through unchanged (`ok`); a test that
// exercises substitution/rejection sets `mockResolution` before calling send().
const mockResolveModelAvailability = vi.hoisted(() => ({
  impl: null as null | ((opts: { backend: string; requested: string }) => unknown),
}));
vi.mock("./model-availability.js", () => ({
  resolveModelAvailability: (opts: { backend: string; requested: string }) =>
    mockResolveModelAvailability.impl
      ? mockResolveModelAvailability.impl(opts)
      : { kind: "ok", model: opts.requested },
}));

// Broken-model table (single source of truth, shared with spawn). The live
// table is empty since the 2026-10-16 re-probe; tests inject entries.
const mockBrokenModelTable = vi.hoisted(() => ({
  entries: [] as Array<{ from: string; to: string; reason: string }>,
}));
vi.mock("./broken-model-substitution.js", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("./broken-model-substitution.js");
  return {
    ...actual,
    resolveModelSubstitution: (model: string | null | undefined) =>
      (model && mockBrokenModelTable.entries.find((e) => e.from === model)) || null,
  };
});

import { ClaudeAdapter, resolveSilentStdioTimeoutMs, resolveInitFrameTimeoutMs } from "./claude-adapter.js";
import { log } from "./logger.js";
import { companionBus } from "./event-bus.js";
import { OBSERVER_WAKE_SILENCE_MS } from "./observer-wake-silence.js";

// ─── Mock socket factory ────────────────────────────────────────────────────

/** Creates a minimal mock ServerWebSocket<SocketData> for CLI connections. */
function createMockSocket(sessionId: string) {
  return {
    data: { kind: "cli" as const, sessionId },
    send: vi.fn(),
    close: vi.fn(),
    readyState: 1,
    getBufferedAmount: vi.fn(() => 0),
  } as any;
}

// ─── Helper: build NDJSON CLI messages ──────────────────────────────────────

function makeInitMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "system",
    subtype: "init",
    session_id: "cli-123",
    model: "claude-sonnet-4-6",
    cwd: "/test",
    tools: ["Bash", "Read"],
    permissionMode: "default",
    claude_code_version: "1.0",
    mcp_servers: [],
    agents: [],
    slash_commands: [],
    skills: [],
    output_style: "normal",
    uuid: "uuid-1",
    apiKeySource: "env",
    ...overrides,
  });
}

function makeAssistantMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "assistant",
    message: {
      id: "msg-1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-6",
      content: [{ type: "text", text: "Hello world" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
    parent_tool_use_id: null,
    uuid: "asst-uuid-1",
    session_id: "cli-123",
    ...overrides,
  });
}

function makeResultMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Done",
    duration_ms: 1000,
    duration_api_ms: 800,
    num_turns: 1,
    total_cost_usd: 0.01,
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    context_used_percent: 5,
    uuid: "result-uuid-1",
    session_id: "cli-123",
    ...overrides,
  });
}

function makeStreamEventMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } },
    parent_tool_use_id: null,
    uuid: "stream-uuid-1",
    session_id: "cli-123",
    ...overrides,
  });
}

function makeControlRequestMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "control_request",
    request_id: "ctrl-req-1",
    request: {
      subtype: "can_use_tool",
      tool_name: "Bash",
      input: { command: "ls" },
      description: "List files",
      tool_use_id: "tu-1",
      ...((overrides as any).request ?? {}),
    },
    ...overrides,
    // Restore request if it was overridden
    ...(overrides.request ? { request: overrides.request } : {}),
  });
}

function makeToolProgressMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "tool_progress",
    tool_use_id: "tu-1",
    tool_name: "Bash",
    parent_tool_use_id: null,
    elapsed_time_seconds: 2,
    uuid: "tp-uuid-1",
    session_id: "cli-123",
    ...overrides,
  });
}

function makeAuthStatusMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "auth_status",
    isAuthenticating: true,
    output: ["Authenticating..."],
    uuid: "auth-uuid-1",
    session_id: "cli-123",
    ...overrides,
  });
}

function makeKeepAliveMsg() {
  return JSON.stringify({ type: "keep_alive" });
}

function makeSystemStatusMsg(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "system",
    subtype: "status",
    status: "compacting",
    uuid: "status-uuid-1",
    session_id: "cli-123",
    ...overrides,
  });
}

// ─── Test suite ─────────────────────────────────────────────────────────────

let adapter: ClaudeAdapter;
let browserMessageCb: ReturnType<typeof vi.fn>;
let sessionMetaCb: ReturnType<typeof vi.fn>;
let disconnectCb: ReturnType<typeof vi.fn>;
let onActivityUpdate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  uuidCounter = 0;
  mockResolveModelAvailability.impl = null;
  onActivityUpdate = vi.fn();
  adapter = new ClaudeAdapter("sess-1", { onActivityUpdate: onActivityUpdate as unknown as () => void });
  browserMessageCb = vi.fn();
  sessionMetaCb = vi.fn();
  disconnectCb = vi.fn();
  adapter.onBrowserMessage(browserMessageCb as any);
  adapter.onSessionMeta(sessionMetaCb as any);
  adapter.onDisconnect(disconnectCb as unknown as () => void);

  // Suppress console output to prevent Vitest EnvironmentTeardownError
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Prevent "Closing rpc while onUserConsoleLog was pending" during teardown
afterAll(() => {
  const noop = () => {};
  console.log = noop;
  console.warn = noop;
  console.error = noop;
});

describe("Protocol drift handling", () => {
  it("logs and surfaces unknown Claude message types", () => {
    const spy = vi.spyOn(log, "warn").mockImplementation(() => {});

    adapter.handleRawMessage(`${JSON.stringify({ type: "brand_new_message", payload: { x: 1 } })}\n`);

    expect(spy).toHaveBeenCalledWith(
      "protocol-monitor",
      "Backend protocol drift detected",
      expect.objectContaining({
        backend: "claude",
        sessionId: "sess-1",
        direction: "incoming",
        messageKind: "message",
        messageName: "brand_new_message",
      }),
    );
    expect(browserMessageCb).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("brand_new_message"),
      }),
    );

    spy.mockRestore();
  });

  it("deduplicates repeated Claude parse-error drift logs", () => {
    const spy = vi.spyOn(log, "warn").mockImplementation(() => {});

    adapter.handleRawMessage("not-json\nstill-not-json\n");

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      "protocol-monitor",
      "Backend protocol drift detected",
      expect.objectContaining({
        backend: "claude",
        sessionId: "sess-1",
        messageKind: "parse_error",
        messageName: "ndjson",
      }),
    );

    spy.mockRestore();
  });

  it("surfaces parse errors to the browser as error messages", () => {
    // Parse errors should notify the browser so the user sees something
    // instead of a silent failure.
    const spy = vi.spyOn(log, "warn").mockImplementation(() => {});

    adapter.handleRawMessage("{{broken-json}}\n");

    expect(browserMessageCb).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("parse_error"),
      }),
    );

    spy.mockRestore();
  });
});

// ─── Known non-standard CLI message types ────────────────────────────────────

describe("Known non-standard CLI message types", () => {
  it("rate_limit_event is silently consumed without protocol drift warning", () => {
    // The CLI sends rate_limit_event messages with throttle/allow status.
    // These should be silently consumed and NOT trigger protocol drift logs.
    const spy = vi.spyOn(log, "warn").mockImplementation(() => {});
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.handleRawMessage(
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { is_rate_limited: false, resets_at: null },
        uuid: "rl-uuid-1",
      }) + "\n",
    );

    // Should NOT produce a protocol drift warning
    expect(spy).not.toHaveBeenCalledWith(
      "protocol-monitor",
      "Backend protocol drift detected",
      expect.anything(),
    );
    // Should NOT emit an error to the browser
    expect(browserMessageCb).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" }),
    );

    spy.mockRestore();
  });

  it("user echo with plain string content is silently dropped to avoid duplicates", () => {
    // Plain string echoes are duplicates of messages the browser already has
    // (the browser sends user_message → ws-bridge stores it → CLI echoes it
    // back). Silently drop them to prevent duplicate messages in the UI.
    const spy = vi.spyOn(log, "warn").mockImplementation(() => {});
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.handleRawMessage(
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "Hello from browser" },
        uuid: "user-echo-1",
        session_id: "cli-123",
      }) + "\n",
    );

    // Should NOT produce a protocol drift warning
    expect(spy).not.toHaveBeenCalledWith(
      "protocol-monitor",
      "Backend protocol drift detected",
      expect.anything(),
    );
    // Should NOT emit to browser — plain string echoes are dropped
    expect(browserMessageCb).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "user_message" }),
    );

    spy.mockRestore();
  });

  it("user echo with tool_result array content is silently dropped", () => {
    // After every assistant tool_use, the SDK sends a user-role message
    // containing tool_result blocks for the model context. These echoes
    // duplicate output already shown in the UI via the assistant tool_use
    // ToolBlock + tool_progress events, so forwarding them as user_message
    // would render raw JSON dumps in the chat. Drop them silently.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    const complexContent = [
      { type: "tool_result", tool_use_id: "t1", content: "result" },
    ];
    adapter.handleRawMessage(
      JSON.stringify({
        type: "user",
        message: { role: "user", content: complexContent },
        uuid: "user-echo-2",
        session_id: "cli-123",
      }) + "\n",
    );

    expect(browserMessageCb).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "user_message" }),
    );
  });
});

// ─── Connection lifecycle ───────────────────────────────────────────────────

describe("Connection lifecycle", () => {
  it("isConnected() returns false initially when no WebSocket is attached", () => {
    // A freshly created adapter has no CLI socket, so it should not be connected.
    expect(adapter.isConnected()).toBe(false);
  });

  it("attachWebSocket stores the socket and makes isConnected() return true", () => {
    // Attaching a mock WebSocket should mark the adapter as connected.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    expect(adapter.isConnected()).toBe(true);
  });

  it("detachWebSocket clears the socket and calls disconnectCb", () => {
    // Detaching the current socket should clear the connection and notify
    // the bridge via the disconnect callback.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    expect(adapter.isConnected()).toBe(true);

    adapter.detachWebSocket(ws);
    expect(adapter.isConnected()).toBe(false);
    expect(disconnectCb).toHaveBeenCalledOnce();
  });

  // Council Review #13 — mid-flap cleanup: detachWebSocket clears
  // pendingControlRequests so the unresolved Promise resolvers from the
  // now-dead socket don't leak into the next attach. `disconnect()`
  // already clears this; detachWebSocket was the WS-close-event path
  // that bypassed it.
  it("detachWebSocket clears pendingControlRequests (#13 mid-flap cleanup)", () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    // Plant a fake pending request via the private map. Mirrors what
    // sendControlRequest does on the path between request-out and
    // response-in.
    const pendingMap = (adapter as unknown as {
      pendingControlRequests: Map<string, { subtype: string; resolve: (r: unknown) => void }>;
    }).pendingControlRequests;
    pendingMap.set("test-req-1", { subtype: "set_permission_mode", resolve: () => {} });
    pendingMap.set("test-req-2", { subtype: "interrupt", resolve: () => {} });
    expect(pendingMap.size).toBe(2);

    adapter.detachWebSocket(ws);
    expect(pendingMap.size).toBe(0);
  });

  it("detachWebSocket with a stale socket (different ws) does nothing", () => {
    // If a new WebSocket replaced an old one, closing the old one should
    // NOT clear the current connection or trigger the disconnect callback.
    const ws1 = createMockSocket("sess-1");
    const ws2 = createMockSocket("sess-1");
    adapter.attachWebSocket(ws1);

    // Replace with ws2
    adapter.attachWebSocket(ws2);

    // Detach ws1 (stale) — should be ignored
    adapter.detachWebSocket(ws1);
    expect(adapter.isConnected()).toBe(true);
    expect(disconnectCb).not.toHaveBeenCalled();
  });

  it("disconnect() closes the socket and clears the connection", async () => {
    // disconnect() should call close() on the socket and clear it.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    await adapter.disconnect();
    expect(ws.close).toHaveBeenCalledOnce();
    expect(adapter.isConnected()).toBe(false);
  });

  it("disconnect() with no socket is a no-op", async () => {
    // Calling disconnect when there's no socket should not throw.
    await adapter.disconnect();
    expect(adapter.isConnected()).toBe(false);
  });

  it("handleTransportClose() clears socket without calling disconnectCb", () => {
    // handleTransportClose is used when a WS proxy drops — it clears the
    // socket reference without triggering the disconnect callback so the
    // CLI can reconnect.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.handleTransportClose();
    expect(adapter.isConnected()).toBe(false);
    expect(disconnectCb).not.toHaveBeenCalled();
  });

  // ─── isReadyForServerFrame — council-wake send-readiness gate (Fix #3) ──────
  // The Claude adapter's gate mirrors `sendUserFrameFromServer`'s transport
  // check (socket present AND readyState OPEN), so it is strictly stronger
  // than isConnected() (presence only) by the readyState dimension.
  describe("isReadyForServerFrame", () => {
    it("returns false with no socket attached", () => {
      expect(adapter.isReadyForServerFrame()).toBe(false);
    });

    it("returns true when the socket is attached and OPEN", () => {
      const ws = createMockSocket("sess-1");
      adapter.attachWebSocket(ws);
      expect(adapter.isReadyForServerFrame()).toBe(true);
    });

    it("returns false when the socket is attached but not yet OPEN", () => {
      // A socket present-but-CONNECTING: isConnected() is true (presence) but
      // a wake send would be rejected, so readiness must be false.
      const ws = createMockSocket("sess-1");
      ws.readyState = 0; // CONNECTING
      adapter.attachWebSocket(ws);
      expect(adapter.isConnected()).toBe(true);
      expect(adapter.isReadyForServerFrame()).toBe(false);
    });
  });
});

// ─── Message queuing ────────────────────────────────────────────────────────

describe("Message queuing", () => {
  it("messages sent via send() before WebSocket connects are queued", () => {
    // Without an attached WebSocket, outgoing messages should be queued
    // and not lost. We verify by attaching a socket later and checking
    // that the queued messages are flushed.
    const result = adapter.send({ type: "user_message", content: "hello" });
    expect(result).toBe(true);
    // No socket attached — nothing was sent yet.
  });

  it("queued messages are flushed when attachWebSocket is called", () => {
    // Send messages while disconnected, then verify they are delivered
    // when the WebSocket attaches.
    adapter.send({ type: "user_message", content: "first" });
    adapter.send({ type: "user_message", content: "second" });

    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    // Both queued messages should have been flushed to the socket.
    // Each message results in a send() call with NDJSON + newline.
    expect(ws.send).toHaveBeenCalledTimes(2);

    // Verify the first message content
    const firstCall = ws.send.mock.calls[0][0] as string;
    const parsed1 = JSON.parse(firstCall.trim());
    expect(parsed1.type).toBe("user");
    expect(parsed1.message.content).toBe("first");

    // Verify the second message content
    const secondCall = ws.send.mock.calls[1][0] as string;
    const parsed2 = JSON.parse(secondCall.trim());
    expect(parsed2.type).toBe("user");
    expect(parsed2.message.content).toBe("second");
  });

  it("messages sent after WebSocket connects go directly to the socket", () => {
    // Once a socket is attached, messages should be sent immediately
    // without queuing.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.send({ type: "user_message", content: "direct" });

    expect(ws.send).toHaveBeenCalledTimes(1);
    const sent = JSON.parse((ws.send.mock.calls[0][0] as string).trim());
    expect(sent.type).toBe("user");
    expect(sent.message.content).toBe("direct");
  });
});

// ─── send() — outgoing message translation ──────────────────────────────────

describe("send() — outgoing message translation", () => {
  let ws: ReturnType<typeof createMockSocket>;

  beforeEach(() => {
    ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
  });

  /** Helper to parse the last NDJSON sent on the mock socket. */
  function getLastSent(): any {
    const calls = ws.send.mock.calls;
    return JSON.parse((calls[calls.length - 1][0] as string).trim());
  }

  it("user_message → sends NDJSON with type 'user' and user-role message", () => {
    // A user_message from the browser should be translated into Claude Code's
    // NDJSON format: { type: "user", message: { role: "user", content }, ... }
    adapter.send({ type: "user_message", content: "Hello Claude" });
    const sent = getLastSent();
    expect(sent.type).toBe("user");
    expect(sent.message.role).toBe("user");
    expect(sent.message.content).toBe("Hello Claude");
    expect(sent.parent_tool_use_id).toBeNull();
    expect(sent.session_id).toBe("");
  });

  it("user_message with session_id passes it through", () => {
    // When a session_id is provided in the user_message, it should be included.
    adapter.send({ type: "user_message", content: "hi", session_id: "sid-1" });
    const sent = getLastSent();
    expect(sent.session_id).toBe("sid-1");
  });

  it("user_message with images → includes image blocks in content array", () => {
    // Images should be prepended as image blocks before a text block
    // in the content array, following the Claude content block format.
    adapter.send({
      type: "user_message",
      content: "Describe this",
      images: [{ media_type: "image/png", data: "base64data" }],
    });
    const sent = getLastSent();
    expect(sent.type).toBe("user");
    expect(Array.isArray(sent.message.content)).toBe(true);
    expect(sent.message.content).toHaveLength(2);

    // First block: image
    expect(sent.message.content[0].type).toBe("image");
    expect(sent.message.content[0].source.type).toBe("base64");
    expect(sent.message.content[0].source.media_type).toBe("image/png");
    expect(sent.message.content[0].source.data).toBe("base64data");

    // Second block: text
    expect(sent.message.content[1].type).toBe("text");
    expect(sent.message.content[1].text).toBe("Describe this");
  });

  it("permission_response allow → sends correct control_response NDJSON", () => {
    // An "allow" permission response should be translated into a
    // control_response with behavior: "allow" and updatedInput.
    adapter.send({
      type: "permission_response",
      request_id: "req-1",
      behavior: "allow",
    });
    const sent = getLastSent();
    expect(sent.type).toBe("control_response");
    expect(sent.response.subtype).toBe("success");
    expect(sent.response.request_id).toBe("req-1");
    expect(sent.response.response.behavior).toBe("allow");
    expect(sent.response.response.updatedInput).toEqual({});
  });

  it("permission_response allow with updated_input and updated_permissions", () => {
    // When updated_input and updated_permissions are provided, they should
    // be forwarded in the control_response.
    adapter.send({
      type: "permission_response",
      request_id: "req-2",
      behavior: "allow",
      updated_input: { command: "ls -la" },
      updated_permissions: [{ type: "addRules" as const, rules: [{ toolName: "Bash" }], behavior: "allow" as const, destination: "project" as any }],
    });
    const sent = getLastSent();
    expect(sent.response.response.updatedInput).toEqual({ command: "ls -la" });
    expect(sent.response.response.updatedPermissions).toHaveLength(1);
  });

  it("permission_response deny → sends control_response NDJSON with deny message", () => {
    // A "deny" permission response should include behavior: "deny" and
    // a message explaining the denial.
    adapter.send({
      type: "permission_response",
      request_id: "req-3",
      behavior: "deny",
      message: "Not allowed",
    });
    const sent = getLastSent();
    expect(sent.type).toBe("control_response");
    expect(sent.response.subtype).toBe("success");
    expect(sent.response.request_id).toBe("req-3");
    expect(sent.response.response.behavior).toBe("deny");
    expect(sent.response.response.message).toBe("Not allowed");
  });

  it("permission_response deny without explicit message uses default", () => {
    // When no denial message is provided, a default should be used.
    adapter.send({
      type: "permission_response",
      request_id: "req-4",
      behavior: "deny",
    });
    const sent = getLastSent();
    expect(sent.response.response.message).toBe("Denied by user");
  });

  it("interrupt → sends control_request with subtype 'interrupt'", () => {
    // An interrupt should be translated into a control_request with
    // a deterministic UUID (mocked) and subtype "interrupt".
    adapter.send({ type: "interrupt" });
    const sent = getLastSent();
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("interrupt");
    expect(sent.request_id).toMatch(/^test-uuid-/);
  });

  it("set_model → sends control_request with subtype 'set_model'", () => {
    // The set_model message should forward the model name in a control_request.
    adapter.send({ type: "set_model", model: "claude-opus-4-6" });
    const sent = getLastSent();
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("set_model");
    expect(sent.request.model).toBe("claude-opus-4-6");
  });

  it("set_model does NOT persist the choice to the launcher (only a confirmed main assistant frame does)", () => {
    // A composer choice is only "sent", not confirmed: a model the static gate
    // passes can still 404 at the account's subscription tier on the next turn.
    // Persisting it here would make a relaunch in that window spawn the rejected
    // model. So no session:model-active-changed is emitted from set_model.
    const events: unknown[] = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      adapter.send({ type: "set_model", model: "claude-opus-4-6" });
    } finally {
      off();
    }
    expect(events).toEqual([]);
  });

  it("set_model (proactive gate: substituted) → sends ONE frame for the replacement + emits model_substitution", () => {
    // Task 5: a retired target is swapped for its same-tier replacement BEFORE
    // the frame crosses the wire. Exactly one control_request is sent, carrying
    // the replacement — no second in-flight marker.
    mockResolveModelAvailability.impl = () => ({
      kind: "substituted",
      from: "claude-opus-4-8",
      to: "claude-opus-4-7",
      reason: "retired",
    });

    const result = adapter.send({ type: "set_model", model: "claude-opus-4-8" });

    expect(result).toBe(true);
    const sent = getLastSent();
    expect(sent.request.subtype).toBe("set_model");
    expect(sent.request.model).toBe("claude-opus-4-7");
    expect(browserMessageCb).toHaveBeenCalledWith({
      type: "model_substitution",
      requested: "claude-opus-4-8",
      applied: "claude-opus-4-7",
      outcome: "substituted",
      reason: "retired",
    });
  });

  it("set_model consults the broken-model table: sends the spawn substitute + emits a cli-incompatible model_substitution", () => {
    // Previously the switcher's set_model bypassed the table: the user ran the
    // listed model until the next relaunch, then was silently rewritten. Now
    // set_model and spawn agree (one table) and the browser is told why.
    mockBrokenModelTable.entries = [
      { from: "claude-opus-5", to: "claude-opus-4-8", reason: "CLI x.y does not emit opus-5 on stdout" },
    ];
    try {
      const result = adapter.send({ type: "set_model", model: "claude-opus-5" });
      expect(result).toBe(true);
      expect(getLastSent().request.model).toBe("claude-opus-4-8");
      expect(browserMessageCb).toHaveBeenCalledWith({
        type: "model_substitution",
        requested: "claude-opus-5",
        applied: "claude-opus-4-8",
        outcome: "substituted",
        reason: "cli-incompatible",
      });
    } finally {
      mockBrokenModelTable.entries = [];
    }
  });

  it("set_model (proactive gate: needs-user-action) → sends NO frame + emits model_substitution", () => {
    // Cross-tier swap requires explicit user action. The current model is
    // retained: no control_request is emitted and the decision is surfaced.
    mockResolveModelAvailability.impl = () => ({
      kind: "needs-user-action",
      from: "claude-opus-4-8",
      to: "claude-sonnet-4-6",
      reason: "cross-tier",
      suppressed: "retired",
    });

    const result = adapter.send({ type: "set_model", model: "claude-opus-4-8" });

    expect(result).toBe(false);
    expect(ws.send).not.toHaveBeenCalled();
    expect(browserMessageCb).toHaveBeenCalledWith({
      type: "model_substitution",
      requested: "claude-opus-4-8",
      applied: null,
      outcome: "needs-user-action",
      reason: "cross-tier",
    });
  });

  it("set_model (proactive gate: unavailable) → sends NO frame + emits model_substitution", () => {
    mockResolveModelAvailability.impl = () => ({
      kind: "unavailable",
      model: "claude-opus-4-8",
      reason: "no-replacement",
    });

    const result = adapter.send({ type: "set_model", model: "claude-opus-4-8" });

    expect(result).toBe(false);
    expect(ws.send).not.toHaveBeenCalled();
    expect(browserMessageCb).toHaveBeenCalledWith({
      type: "model_substitution",
      requested: "claude-opus-4-8",
      applied: null,
      outcome: "unavailable",
      reason: "no-replacement",
    });
  });

  it("set_permission_mode → sends control_request with subtype 'set_permission_mode'", () => {
    // The permission mode change should be forwarded to the CLI backend.
    adapter.send({ type: "set_permission_mode", mode: "plan" });
    const sent = getLastSent();
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("set_permission_mode");
    expect(sent.request.mode).toBe("plan");
  });

  it("set_ai_validation → returns true without sending anything", () => {
    // AI validation state is managed at the bridge level, not forwarded
    // to the CLI. send() should return true (accepted) but not send any data.
    const result = adapter.send({
      type: "set_ai_validation",
      aiValidationEnabled: true,
    });
    expect(result).toBe(true);
    // No message should have been sent to the socket
    expect(ws.send).not.toHaveBeenCalled();
  });

  it("session_subscribe → returns false (handled at bridge level)", () => {
    // session_subscribe is handled by the bridge, not forwarded to the backend.
    const result = adapter.send({ type: "session_subscribe", last_seq: 0 });
    expect(result).toBe(false);
    expect(ws.send).not.toHaveBeenCalled();
  });

  it("session_ack → returns false (handled at bridge level)", () => {
    // session_ack is handled by the bridge, not forwarded to the backend.
    const result = adapter.send({ type: "session_ack", last_seq: 5 });
    expect(result).toBe(false);
    expect(ws.send).not.toHaveBeenCalled();
  });

  it("mcp_get_status → sends control_request with subtype 'mcp_status'", () => {
    // MCP status request should be sent as a control_request and tracked
    // for async response resolution.
    adapter.send({ type: "mcp_get_status" });
    const sent = getLastSent();
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("mcp_status");
    expect(sent.request_id).toMatch(/^test-uuid-/);
  });

  it("send() returns true for accepted messages", () => {
    // Verify that all accepted message types return true.
    expect(adapter.send({ type: "user_message", content: "hi" })).toBe(true);
    expect(adapter.send({ type: "interrupt" })).toBe(true);
    expect(adapter.send({ type: "set_model", model: "m" })).toBe(true);
    expect(adapter.send({ type: "set_permission_mode", mode: "plan" })).toBe(true);
    expect(adapter.send({ type: "mcp_get_status" })).toBe(true);
  });
});

// ─── handleRawMessage() — incoming CLI message routing ──────────────────────

describe("handleRawMessage() — incoming CLI message routing", () => {
  let ws: ReturnType<typeof createMockSocket>;

  beforeEach(() => {
    ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
  });

  it("system init → emits sessionMetaCb and browserMessageCb with session_init", () => {
    // A system init message from the CLI should update session metadata
    // (cliSessionId, model, cwd) and broadcast a session_init to browsers.
    adapter.handleRawMessage(makeInitMsg());

    expect(sessionMetaCb).toHaveBeenCalledOnce();
    expect(sessionMetaCb).toHaveBeenCalledWith({
      cliSessionId: "cli-123",
      model: "claude-sonnet-4-6",
      cwd: "/test",
    });

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("session_init");
    expect(msg.session.session_id).toBe("cli-123");
    expect(msg.session.model).toBe("claude-sonnet-4-6");
    expect(msg.session.cwd).toBe("/test");
    expect(msg.session.tools).toEqual(["Bash", "Read"]);
    expect(msg.session.permissionMode).toBe("default");
    expect(msg.session.claude_code_version).toBe("1.0");
    expect(msg.session.mcp_servers).toEqual([]);
  });

  it("task_started / task_notification feed the delivery metrics' running-task count", async () => {
    // A drift recovery kills the CLI and every background task it still
    // runs; the count comes from these frames (task_started has no browser
    // mapping, so the adapter is the only place that sees it). The CLI
    // exiting clears the count.
    const { deliveryMetrics } = await import("./delivery-metrics.js");
    deliveryMetrics.reset();
    try {
      const task = (subtype: string, task_id: string) =>
        JSON.stringify({ type: "system", subtype, task_id, task_type: "local_agent", uuid: `u-${subtype}-${task_id}`, session_id: "cli-123" }) + "\n";
      adapter.handleRawMessage(task("task_started", "t1"));
      adapter.handleRawMessage(task("task_started", "t2"));
      adapter.handleRawMessage(task("task_notification", "t1"));
      expect(deliveryMetrics.getSnapshot().sessions["sess-1"].runningTasks).toBe(1);

      adapter.handleTransportClose();
      expect(deliveryMetrics.getSnapshot().sessions["sess-1"].runningTasks).toBe(0);
    } finally {
      deliveryMetrics.reset();
    }
  });

  it("system status → emits browserMessageCb with status_change", () => {
    // A system status message (e.g. compacting) should be translated to
    // a status_change browser message.
    adapter.handleRawMessage(makeSystemStatusMsg());

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("status_change");
    expect(msg.status).toBe("compacting");
  });

  it("system status with null status → emits status_change with null", () => {
    // When the CLI sends status: null, it means the status is cleared.
    adapter.handleRawMessage(makeSystemStatusMsg({ status: null }));

    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("status_change");
    expect(msg.status).toBeNull();
  });

  it("assistant → emits browserMessageCb with assistant message including timestamp", () => {
    // An assistant message should be forwarded with its full message payload
    // and a server-assigned timestamp.
    const now = Date.now();
    adapter.handleRawMessage(makeAssistantMsg());

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("assistant");
    expect(msg.message.id).toBe("msg-1");
    expect(msg.message.role).toBe("assistant");
    expect(msg.message.content[0].text).toBe("Hello world");
    expect(msg.parent_tool_use_id).toBeNull();
    // Timestamp should be roughly "now"
    expect(msg.timestamp).toBeGreaterThanOrEqual(now);
    expect(msg.timestamp).toBeLessThanOrEqual(Date.now());
  });

  it("result → emits browserMessageCb with result data", () => {
    // A result message should be forwarded as-is in the data field.
    adapter.handleRawMessage(makeResultMsg());

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("result");
    expect(msg.data.subtype).toBe("success");
    expect(msg.data.total_cost_usd).toBe(0.01);
    expect(msg.data.num_turns).toBe(1);
  });

  it("stream_event → emits browserMessageCb with stream_event", () => {
    // Stream events should be forwarded with the event payload and
    // parent_tool_use_id.
    adapter.handleRawMessage(makeStreamEventMsg());

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("stream_event");
    expect(msg.event.type).toBe("content_block_delta");
    expect(msg.parent_tool_use_id).toBeNull();
  });

  it("control_request (can_use_tool) → emits browserMessageCb with permission_request", () => {
    // A tool permission request from the CLI should be translated into
    // a permission_request browser message with all relevant fields.
    adapter.handleRawMessage(makeControlRequestMsg());

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("permission_request");
    expect(msg.request.request_id).toBe("ctrl-req-1");
    expect(msg.request.tool_name).toBe("Bash");
    expect(msg.request.input).toEqual({ command: "ls" });
    expect(msg.request.description).toBe("List files");
    expect(msg.request.tool_use_id).toBe("tu-1");
    // Timestamp should be set by the adapter
    expect(typeof msg.request.timestamp).toBe("number");
  });

  it("tool_progress → emits browserMessageCb with tool_progress", () => {
    // Tool progress updates should be forwarded to the browser.
    adapter.handleRawMessage(makeToolProgressMsg());

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("tool_progress");
    expect(msg.tool_use_id).toBe("tu-1");
    expect(msg.tool_name).toBe("Bash");
    expect(msg.elapsed_time_seconds).toBe(2);
  });

  it("auth_status → emits browserMessageCb with auth_status", () => {
    // Auth status updates should be forwarded with all relevant fields.
    adapter.handleRawMessage(makeAuthStatusMsg());

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("auth_status");
    expect(msg.isAuthenticating).toBe(true);
    expect(msg.output).toEqual(["Authenticating..."]);
  });

  it("auth_status with error → includes error in emission", () => {
    // When the auth status includes an error, it should be forwarded.
    adapter.handleRawMessage(makeAuthStatusMsg({ error: "Token expired" }));

    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("auth_status");
    expect(msg.error).toBe("Token expired");
  });

  it("keep_alive → no emission to browser", () => {
    // Keep-alive messages are silently consumed and should not be forwarded.
    adapter.handleRawMessage(makeKeepAliveMsg());
    expect(browserMessageCb).not.toHaveBeenCalled();
  });

  it("tool_use_summary → emits browserMessageCb with tool_use_summary", () => {
    // Tool use summary messages should be forwarded with summary text and tool IDs.
    const summaryMsg = JSON.stringify({
      type: "tool_use_summary",
      summary: "Ran bash command successfully",
      preceding_tool_use_ids: ["tu-1", "tu-2"],
      uuid: "tus-uuid-1",
      session_id: "cli-123",
    });
    adapter.handleRawMessage(summaryMsg);

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("tool_use_summary");
    expect(msg.summary).toBe("Ran bash command successfully");
    expect(msg.tool_use_ids).toEqual(["tu-1", "tu-2"]);
  });

  it("multiple NDJSON lines in one message are all processed", () => {
    // The CLI may send multiple JSON objects separated by newlines in
    // a single WebSocket message. All should be parsed and routed.
    const combined = makeStreamEventMsg({ uuid: "s1" }) + "\n" + makeToolProgressMsg();
    adapter.handleRawMessage(combined);
    expect(browserMessageCb).toHaveBeenCalledTimes(2);
    expect(browserMessageCb.mock.calls[0][0].type).toBe("stream_event");
    expect(browserMessageCb.mock.calls[1][0].type).toBe("tool_progress");
  });

  it("malformed JSON lines are skipped without crashing", () => {
    // If a line in the NDJSON cannot be parsed, it should be skipped
    // and subsequent valid lines should still be processed.
    // The parse error also surfaces as an error message to the browser.
    const spy = vi.spyOn(log, "warn").mockImplementation(() => {});
    const raw = "not json\n" + makeAssistantMsg();
    adapter.handleRawMessage(raw);
    // Parse error surfaced + valid assistant message processed
    const calls = browserMessageCb.mock.calls.map((args: any[]) => args[0].type);
    expect(calls).toContain("error");
    expect(calls).toContain("assistant");
    spy.mockRestore();
  });
});

// ─── Activity update callback ───────────────────────────────────────────────

describe("Activity update callback", () => {
  let ws: ReturnType<typeof createMockSocket>;

  beforeEach(() => {
    ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
  });

  it("onActivityUpdate called on non-keepalive messages", () => {
    // The activity update callback is used for idle detection. It should
    // fire for all message types except keep_alive.
    adapter.handleRawMessage(makeAssistantMsg());
    expect(onActivityUpdate).toHaveBeenCalledOnce();
  });

  it("onActivityUpdate NOT called on keep_alive messages", () => {
    // Keep-alive messages don't represent real activity and should not
    // trigger the activity update callback.
    adapter.handleRawMessage(makeKeepAliveMsg());
    expect(onActivityUpdate).not.toHaveBeenCalled();
  });

  it("onActivityUpdate called for system, result, stream_event, control_request, tool_progress", () => {
    // Verify the callback fires for multiple different message types.
    adapter.handleRawMessage(makeInitMsg());
    adapter.handleRawMessage(makeResultMsg());
    adapter.handleRawMessage(makeStreamEventMsg());
    adapter.handleRawMessage(makeControlRequestMsg());
    adapter.handleRawMessage(makeToolProgressMsg());

    // init + result + stream_event + control_request + tool_progress = 5 calls
    expect(onActivityUpdate).toHaveBeenCalledTimes(5);
  });
});

// ─── Deduplication ──────────────────────────────────────────────────────────

describe("Deduplication", () => {
  let ws: ReturnType<typeof createMockSocket>;

  beforeEach(() => {
    ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
  });

  it("duplicate assistant messages are filtered out", () => {
    // When the CLI replays messages on WebSocket reconnect, the same
    // assistant message sent twice should only be processed once.
    const assistantNdjson = makeAssistantMsg();
    adapter.handleRawMessage(assistantNdjson);
    adapter.handleRawMessage(assistantNdjson);

    // Only the first should have been emitted
    expect(browserMessageCb).toHaveBeenCalledOnce();
    expect(browserMessageCb.mock.calls[0][0].type).toBe("assistant");
  });

  it("duplicate stream_events with same uuid are filtered out", () => {
    // Stream events with the same UUID should be deduplicated.
    const streamNdjson = makeStreamEventMsg({ uuid: "dup-stream-uuid" });
    adapter.handleRawMessage(streamNdjson);
    adapter.handleRawMessage(streamNdjson);

    // Only the first should have been emitted
    expect(browserMessageCb).toHaveBeenCalledOnce();
  });

  it("stream_events with different uuids are NOT filtered", () => {
    // Different UUIDs indicate distinct events that should both be processed.
    adapter.handleRawMessage(makeStreamEventMsg({ uuid: "stream-1" }));
    adapter.handleRawMessage(makeStreamEventMsg({ uuid: "stream-2" }));

    expect(browserMessageCb).toHaveBeenCalledTimes(2);
  });

  it("non-deduplicable message types (tool_progress, control_request) are never filtered", () => {
    // Tool progress and control request messages should never be deduplicated,
    // even if sent identically twice.
    const toolProgressNdjson = makeToolProgressMsg();
    adapter.handleRawMessage(toolProgressNdjson);
    adapter.handleRawMessage(toolProgressNdjson);
    expect(browserMessageCb).toHaveBeenCalledTimes(2);
  });
});

// ─── Control request/response flow ──────────────────────────────────────────

describe("Control request/response flow", () => {
  let ws: ReturnType<typeof createMockSocket>;

  beforeEach(() => {
    ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
  });

  it("MCP status request creates pending control request and resolves on response", () => {
    // When mcp_get_status is sent, the adapter creates a pending control
    // request. When the CLI responds with the matching request_id, the
    // adapter should resolve it and emit mcp_status to browsers.
    uuidCounter = 100; // Ensure deterministic request_id
    adapter.send({ type: "mcp_get_status" });

    // Extract the request_id from what was sent to the CLI
    const sentRaw = (ws.send.mock.calls[0][0] as string).trim();
    const sent = JSON.parse(sentRaw);
    const requestId = sent.request_id;

    // Simulate CLI response with matching request_id and MCP servers
    const controlResponse = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: requestId,
        response: {
          mcpServers: [
            { name: "test-server", status: "connected", config: { type: "stdio" }, scope: "project", tools: [] },
          ],
        },
      },
    });
    adapter.handleRawMessage(controlResponse);

    // The adapter should have emitted an mcp_status browser message
    expect(browserMessageCb).toHaveBeenCalledOnce();
    const msg = browserMessageCb.mock.calls[0][0];
    expect(msg.type).toBe("mcp_status");
    expect(msg.servers).toHaveLength(1);
    expect(msg.servers[0].name).toBe("test-server");
  });

  it("control response with no pending request is silently ignored", () => {
    // If a control_response arrives with an unknown request_id,
    // it should be silently ignored (no crash, no emission).
    const controlResponse = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "unknown-request-id",
        response: {},
      },
    });
    adapter.handleRawMessage(controlResponse);
    // No emission to the browser
    expect(browserMessageCb).not.toHaveBeenCalled();
  });

  it("error control response logs warning and doesn't call resolve", () => {
    // When the CLI responds with an error control_response, the adapter
    // should log a warning and NOT call the resolve callback. The pending
    // request should be cleaned up.
    uuidCounter = 200;
    adapter.send({ type: "mcp_get_status" });

    const sentRaw = (ws.send.mock.calls[0][0] as string).trim();
    const sent = JSON.parse(sentRaw);
    const requestId = sent.request_id;

    const errorResponse = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: requestId,
        error: "MCP status unavailable",
      },
    });
    adapter.handleRawMessage(errorResponse);

    // console.warn should have been called with the error
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("mcp_status failed"),
      // Note: console.warn is a mock, we just check the first arg
    );
    // No mcp_status should have been emitted
    expect(browserMessageCb).not.toHaveBeenCalled();
  });

  it("pending control request is removed after successful resolution", () => {
    // After a control response resolves a pending request, sending the
    // same response again should be a no-op (not double-resolve).
    uuidCounter = 300;
    adapter.send({ type: "mcp_get_status" });

    const sentRaw = (ws.send.mock.calls[0][0] as string).trim();
    const sent = JSON.parse(sentRaw);
    const requestId = sent.request_id;

    const successResponse = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: requestId,
        response: { mcpServers: [] },
      },
    });

    // First resolution
    adapter.handleRawMessage(successResponse);
    expect(browserMessageCb).toHaveBeenCalledOnce();

    // Second resolution — should be ignored (pending already removed)
    browserMessageCb.mockClear();
    adapter.handleRawMessage(successResponse);
    expect(browserMessageCb).not.toHaveBeenCalled();
  });
});

// ─── System init flushes pending messages ───────────────────────────────────

describe("System init flushes pending messages", () => {
  it("messages queued before init are flushed after init", () => {
    // When the CLI socket is connected but the adapter has pending messages
    // from before the connection, the init handler also flushes them.
    // This tests the scenario where messages are sent before the socket
    // is attached, then the socket attaches (flushing queue), and additional
    // messages are sent before init — those get queued internally too.

    // First, send a message before socket is attached (queued)
    adapter.send({ type: "user_message", content: "queued-msg" });

    // Attach socket — this flushes the pendingMessages
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    expect(ws.send).toHaveBeenCalledTimes(1);
    const firstSent = JSON.parse((ws.send.mock.calls[0][0] as string).trim());
    expect(firstSent.message.content).toBe("queued-msg");
  });
});

// ─── Edge cases ─────────────────────────────────────────────────────────────

describe("Edge cases", () => {
  it("adapter works without onActivityUpdate callback", () => {
    // Creating an adapter without the onActivityUpdate option should not
    // cause errors when processing messages.
    const plainAdapter = new ClaudeAdapter("sess-2");
    const cb = vi.fn();
    plainAdapter.onBrowserMessage(cb);

    const ws = createMockSocket("sess-2");
    plainAdapter.attachWebSocket(ws);
    plainAdapter.handleRawMessage(makeAssistantMsg());

    expect(cb).toHaveBeenCalledOnce();
  });

  it("adapter works without any callbacks registered", () => {
    // Processing messages without any registered callbacks should not throw.
    const plainAdapter = new ClaudeAdapter("sess-3");
    const ws = createMockSocket("sess-3");
    plainAdapter.attachWebSocket(ws);

    // Should not throw even without callbacks
    expect(() => plainAdapter.handleRawMessage(makeInitMsg())).not.toThrow();
    expect(() => plainAdapter.handleRawMessage(makeAssistantMsg())).not.toThrow();
  });

  it("system init with agents, slash_commands, and skills", () => {
    // Verify that optional fields from the init message are forwarded.
    const cb = vi.fn();
    adapter.onBrowserMessage(cb);

    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.handleRawMessage(
      makeInitMsg({
        agents: ["agent-1"],
        slash_commands: ["/help"],
        skills: ["skill-1"],
      }),
    );

    // We have 2 registered callbacks for browserMessage (one from beforeEach, one here)
    // but only the last one registered on the adapter will fire (it overwrites).
    const msg = cb.mock.calls[0][0];
    expect(msg.session.agents).toEqual(["agent-1"]);
    expect(msg.session.slash_commands).toEqual(["/help"]);
    expect(msg.session.skills).toEqual(["skill-1"]);
  });

  it("empty NDJSON data produces no emissions", () => {
    // An empty string or whitespace-only message should produce no emissions.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    adapter.handleRawMessage("");
    adapter.handleRawMessage("   \n  \n  ");
    expect(browserMessageCb).not.toHaveBeenCalled();
  });
});

// ─── control_cancel_request handling ─────────────────────────────────────────

describe("control_cancel_request", () => {
  it("emits permission_cancelled to browser", () => {
    // When the CLI cancels a pending control request (e.g. tool permission
    // that is no longer needed), the adapter should notify browsers so they
    // can remove the pending permission UI.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    const msg = JSON.stringify({ type: "control_cancel_request", request_id: "req-cancel-1" });
    adapter.handleRawMessage(msg);

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const emitted = browserMessageCb.mock.calls[0][0];
    expect(emitted.type).toBe("permission_cancelled");
    expect(emitted.request_id).toBe("req-cancel-1");
  });
});

// ─── Enriched can_use_tool fields ────────────────────────────────────────────

describe("enriched can_use_tool", () => {
  it("forwards title, display_name, blocked_path, decision_reason", () => {
    // Newer CLI versions may include enriched fields on can_use_tool requests
    // (title, display_name, blocked_path, decision_reason). The adapter should
    // forward all of these to the browser in the permission_request.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    const msg = JSON.stringify({
      type: "control_request",
      request_id: "req-enriched-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Edit",
        input: { file_path: "/test.ts" },
        tool_use_id: "tu-enriched-1",
        title: "Edit a TypeScript file",
        display_name: "File Editor",
        blocked_path: "/test.ts",
        decision_reason: "File is outside trusted directories",
      },
    });
    adapter.handleRawMessage(msg);

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const emitted = browserMessageCb.mock.calls[0][0];
    expect(emitted.type).toBe("permission_request");
    const perm = emitted.request;
    expect(perm.title).toBe("Edit a TypeScript file");
    expect(perm.display_name).toBe("File Editor");
    expect(perm.blocked_path).toBe("/test.ts");
    expect(perm.decision_reason).toBe("File is outside trusted directories");
  });

  it("works without enriched fields (backward compat)", () => {
    // Older CLI versions do not include enriched fields. The adapter should
    // still emit a valid permission_request with those fields undefined.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    const msg = JSON.stringify({
      type: "control_request",
      request_id: "req-basic-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "ls" },
        tool_use_id: "tu-basic-1",
      },
    });
    adapter.handleRawMessage(msg);

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const emitted = browserMessageCb.mock.calls[0][0];
    expect(emitted.type).toBe("permission_request");
    const perm = emitted.request;
    expect(perm.title).toBeUndefined();
    expect(perm.display_name).toBeUndefined();
  });
});

// ─── end_session outgoing ────────────────────────────────────────────────────

describe("end_session", () => {
  it("sends end_session control_request to CLI", () => {
    // The browser can request the session to end. This should be translated
    // into a control_request with subtype "end_session" and the reason forwarded.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.send({ type: "end_session", reason: "user closed" } as any);

    const sent = JSON.parse((ws.send.mock.calls[0][0] as string).trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("end_session");
    expect(sent.request.reason).toBe("user closed");
  });
});

// ─── stop_task outgoing ──────────────────────────────────────────────────────

describe("stop_task", () => {
  it("sends stop_task control_request to CLI", () => {
    // The browser can stop a running task. This should be translated into
    // a control_request with subtype "stop_task" and the task_id forwarded.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.send({ type: "stop_task", task_id: "task-123" } as any);

    const sent = JSON.parse((ws.send.mock.calls[0][0] as string).trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("stop_task");
    expect(sent.request.task_id).toBe("task-123");
  });
});

// ─── update_environment_variables outgoing ───────────────────────────────────

describe("update_environment_variables", () => {
  it("sends update_environment_variables directly (not as control_request)", () => {
    // Environment variable updates are sent as a top-level message type,
    // not wrapped in a control_request, because the CLI expects them
    // as a distinct message kind.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    adapter.send({ type: "update_environment_variables", variables: { TOKEN: "new-val" } } as any);

    const sent = JSON.parse((ws.send.mock.calls[0][0] as string).trim());
    expect(sent.type).toBe("update_environment_variables");
    expect(sent.variables.TOKEN).toBe("new-val");
  });
});

// ─── Streamlined messages ────────────────────────────────────────────────────

describe("streamlined messages", () => {
  it("forwards streamlined_text to browser", () => {
    // In simplified output mode, the CLI sends streamlined_text messages
    // instead of full assistant messages. These should be forwarded as-is.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    const msg = JSON.stringify({ type: "streamlined_text", text: "Hello world", session_id: "s1", uuid: "u1" });
    adapter.handleRawMessage(msg);

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const emitted = browserMessageCb.mock.calls[0][0];
    expect(emitted.type).toBe("streamlined_text");
    expect(emitted.text).toBe("Hello world");
  });

  it("forwards streamlined_tool_use_summary to browser", () => {
    // In simplified output mode, tool use summaries are sent as
    // streamlined_tool_use_summary. These should be forwarded with the summary text.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    const msg = JSON.stringify({ type: "streamlined_tool_use_summary", tool_summary: "Read 2 files", session_id: "s1", uuid: "u2" });
    adapter.handleRawMessage(msg);

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const emitted = browserMessageCb.mock.calls[0][0];
    expect(emitted.type).toBe("streamlined_tool_use_summary");
    expect(emitted.tool_summary).toBe("Read 2 files");
  });
});

// ─── Prompt suggestion ───────────────────────────────────────────────────────

describe("prompt_suggestion", () => {
  it("forwards prompt suggestions to browser", () => {
    // The CLI can suggest next prompts to the user. These should be forwarded
    // so the browser can render suggestion chips in the UI.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);

    const msg = JSON.stringify({ type: "prompt_suggestion", suggestions: ["Fix the bug", "Add tests"], session_id: "s1", uuid: "u3" });
    adapter.handleRawMessage(msg);

    expect(browserMessageCb).toHaveBeenCalledOnce();
    const emitted = browserMessageCb.mock.calls[0][0];
    expect(emitted.type).toBe("prompt_suggestion");
    expect(emitted.suggestions).toEqual(["Fix the bug", "Add tests"]);
  });
});

// ─── sendUserFrameFromServer — Council Review 2026-05-13 Beck regression #3 ──
//
// Direct behavioural coverage of the new server-direction wake-frame send
// (Story 2 AC#1 keystone). The prior council fix-pass added the method but
// left it test-free — only the static-grep canary at observer-prompt.test.ts
// pinned the call site. This test pack covers all 5 ObserverWakeSendOutcome
// variants + the turn-state reset invariants from Subprocess #2.

describe("sendUserFrameFromServer (Council Mode auto-wake)", () => {
  let adapter: ClaudeAdapter;
  let activityCb: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    activityCb = vi.fn();
    adapter = new ClaudeAdapter("sess-wake-1", { onActivityUpdate: activityCb as unknown as () => void });
  });

  it("returns socket_disconnected when no CLI socket has attached", () => {
    const out = adapter.sendUserFrameFromServer("test content");
    expect(out.kind).toBe("socket_disconnected");
    // Activity still registered — wake attempt is real activity even when gated.
    expect(activityCb).toHaveBeenCalledTimes(1);
  });

  it("returns socket_disconnected when the cliSocket readyState is not OPEN", () => {
    const ws = createMockSocket("sess-wake-1");
    ws.readyState = 0; // CONNECTING
    adapter.attachWebSocket(ws);
    const out = adapter.sendUserFrameFromServer("test content");
    expect(out.kind).toBe("socket_disconnected");
  });

  it("returns sent + flips observerTurnState to in-flight on successful send", () => {
    const ws = createMockSocket("sess-wake-1");
    adapter.attachWebSocket(ws);
    const out = adapter.sendUserFrameFromServer("# Council Checkpoint test");
    expect(out.kind).toBe("sent");
    expect(adapter.getObserverTurnState()).toBe("in-flight");
    expect(ws.send).toHaveBeenCalledTimes(1);
    const frame = ws.send.mock.calls[0][0];
    // NDJSON line-discipline: frame is single-line, terminated by \n.
    expect(frame.endsWith("\n")).toBe(true);
    expect(frame.split("\n").filter((l: string) => l.length > 0)).toHaveLength(1);
  });

  it("returns busy when observerTurnState is already in-flight", () => {
    const ws = createMockSocket("sess-wake-1");
    adapter.attachWebSocket(ws);
    expect(adapter.sendUserFrameFromServer("first").kind).toBe("sent");
    const second = adapter.sendUserFrameFromServer("second");
    expect(second.kind).toBe("busy");
    // The second send should NOT have hit the socket.
    expect(ws.send).toHaveBeenCalledTimes(1);
  });

  it("returns backpressure when getBufferedAmount exceeds the 1 MiB threshold", () => {
    const ws = createMockSocket("sess-wake-1");
    ws.getBufferedAmount = vi.fn(() => 2 * 1024 * 1024); // 2 MiB
    adapter.attachWebSocket(ws);
    const out = adapter.sendUserFrameFromServer("test");
    expect(out.kind).toBe("backpressure");
    if (out.kind === "backpressure") {
      expect(out.bufferedAmount).toBe(2 * 1024 * 1024);
    }
    expect(ws.send).not.toHaveBeenCalled();
  });

  it("returns failed with the error message when cliSocket.send throws", () => {
    const ws = createMockSocket("sess-wake-1");
    ws.send = vi.fn(() => { throw new Error("EPIPE"); });
    adapter.attachWebSocket(ws);
    const out = adapter.sendUserFrameFromServer("test");
    expect(out.kind).toBe("failed");
    if (out.kind === "failed") {
      expect(out.error).toBe("EPIPE");
    }
  });

  // Council Review 2026-05-13 Subprocess #2 fix verification — both detach
  // paths reset turn-state so a transient socket flap doesn't deadlock the
  // dispatcher in `in-flight` forever.
  it("resets observerTurnState to idle on detachWebSocket", () => {
    const ws = createMockSocket("sess-wake-1");
    adapter.attachWebSocket(ws);
    expect(adapter.sendUserFrameFromServer("first").kind).toBe("sent");
    expect(adapter.getObserverTurnState()).toBe("in-flight");
    adapter.detachWebSocket(ws);
    expect(adapter.getObserverTurnState()).toBe("idle");
  });

  it("resets observerTurnState to idle on handleTransportClose", () => {
    const ws = createMockSocket("sess-wake-1");
    adapter.attachWebSocket(ws);
    expect(adapter.sendUserFrameFromServer("first").kind).toBe("sent");
    expect(adapter.getObserverTurnState()).toBe("in-flight");
    adapter.handleTransportClose();
    expect(adapter.getObserverTurnState()).toBe("idle");
  });

  // Council Review 2026-05-13 Subprocess #5 fix verification — attaching a
  // new socket resets turn-state, defending against the late-detach race.
  it("resets observerTurnState to idle on attachWebSocket (fresh socket = fresh turn)", () => {
    const ws1 = createMockSocket("sess-wake-1");
    adapter.attachWebSocket(ws1);
    expect(adapter.sendUserFrameFromServer("first").kind).toBe("sent");
    // Simulate late-detach race: NEW socket attaches before the old detach
    // event fires. Stale-socket guard would skip the reset on detach, but
    // the new attach reset closes the gap.
    const ws2 = createMockSocket("sess-wake-1");
    adapter.attachWebSocket(ws2);
    expect(adapter.getObserverTurnState()).toBe("idle");
  });
});

// ─── Observer wake completion backstop — Council Review 2026-09-11 P2-3 ──────
//
// A wake `result` frame split across TCP chunks whose first chunk fails
// JSON.parse never reaches `handleResultMessage`, so `observerTurnState`
// strands `in-flight` forever and every future wake returns `busy` — the
// observer pair deadlocks. The Codex adapter already carried this backstop
// (`OBSERVER_WAKE_COMPLETION_WATCHDOG_MS`); these tests pin the Claude port:
// the 360s timer force-releases the slot, and every legitimate return to
// idle (normal result, transport close) clears the timer so it never
// double-fires on a healthy turn.
describe("observer wake completion backstop (P2-3)", () => {
  const BACKSTOP_MS = 360_000;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("force-releases a stranded in-flight wake turn at 360s and emits observer:turn-done", () => {
    const adapter = new ClaudeAdapter("sess-backstop-1");
    const ws = createMockSocket("sess-backstop-1");
    adapter.attachWebSocket(ws);
    expect(adapter.sendUserFrameFromServer("# Council Checkpoint stranded").kind).toBe("sent");
    expect(adapter.getObserverTurnState()).toBe("in-flight");
    // The turn DID produce output — only its `result` frame was lost (the P2-3
    // scenario). W14: without any output the earlier observer-wake silence
    // verdict (OBSERVER_WAKE_SILENCE_MS) would own the turn instead.
    adapter.handleRawMessage(`${JSON.stringify({ type: "stream_event", event: { type: "message_start" } })}\n`);

    const drained: unknown[] = [];
    const off = companionBus.on("observer:turn-done", (e) => { drained.push(e); });

    // Just before the deadline — still stranded, no force-release.
    vi.advanceTimersByTime(BACKSTOP_MS - 1_000);
    expect(adapter.getObserverTurnState()).toBe("in-flight");
    expect(drained.length).toBe(0);

    // Cross the deadline — slot force-released + drain emitted so the
    // orchestrator can dispatch a queued checkpoint instead of deadlocking.
    vi.advanceTimersByTime(2_000);
    expect(adapter.getObserverTurnState()).toBe("idle");
    expect(drained.length).toBe(1);
    expect((drained[0] as { sessionId: string }).sessionId).toBe("sess-backstop-1");

    // A fresh wake is now accepted (the pair is unblocked).
    expect(adapter.sendUserFrameFromServer("next").kind).toBe("sent");
    off();
  });

  it("does NOT fire the backstop when the turn completes normally via a result frame", () => {
    const adapter = new ClaudeAdapter("sess-backstop-2");
    const ws = createMockSocket("sess-backstop-2");
    adapter.attachWebSocket(ws);
    expect(adapter.sendUserFrameFromServer("first").kind).toBe("sent");

    const drained: unknown[] = [];
    const off = companionBus.on("observer:turn-done", (e) => { drained.push(e); });

    // Result lands normally → idle + one drain emit from handleResultMessage.
    adapter.handleRawMessage(makeResultMsg({ session_id: "cli-backstop-2" }));
    expect(adapter.getObserverTurnState()).toBe("idle");
    expect(drained.length).toBe(1);

    // Push far past the deadline — the backstop was cleared on completion,
    // so it must NOT force a second observer:turn-done.
    vi.advanceTimersByTime(BACKSTOP_MS + 5_000);
    expect(drained.length).toBe(1);
    off();
  });

  it("clears the backstop on transport close so it cannot fire after teardown", () => {
    const adapter = new ClaudeAdapter("sess-backstop-3");
    const ws = createMockSocket("sess-backstop-3");
    adapter.attachWebSocket(ws);
    expect(adapter.sendUserFrameFromServer("first").kind).toBe("sent");

    const drained: unknown[] = [];
    const off = companionBus.on("observer:turn-done", (e) => { drained.push(e); });

    adapter.handleTransportClose();
    expect(adapter.getObserverTurnState()).toBe("idle");

    // Transport-close reset already returned the slot to idle; the stale
    // backstop must not fire a spurious drain 360s later.
    vi.advanceTimersByTime(BACKSTOP_MS + 5_000);
    expect(drained.length).toBe(0);
    off();
  });
});

// ─── silent-stdio watchdog arming at the 300s default — P2-6 ────────────────
//
// The default (300_000 ms) is unit-asserted on resolveSilentStdioTimeoutMs and
// the generic fire/no-fire behaviour on SilentStdioWatchdog, but the review
// (2026-09-11 P2-6) flagged that nothing verified `new ClaudeAdapter()` ACTUALLY
// arms its watchdog at that value. These tests pin the wiring: a user turn arms
// it, it fires session:backend-silent just past 300s and not before, and any CLI
// frame in the window resets the deadline (no false positive on a live turn).
describe("silent-stdio watchdog arming (P2-6)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("arms at the 300000ms default: fires session:backend-silent just past the deadline, not before", () => {
    const adapter = new ClaudeAdapter("sess-wd-300");
    adapter.attachWebSocket(createMockSocket("sess-wd-300"));
    const silent: unknown[] = [];
    const off = companionBus.on("session:backend-silent", (e) => { silent.push(e); });

    // A user turn arms the silence watchdog.
    adapter.send({ type: "user_message", content: "hello" });

    // Just before the 300s deadline — must NOT fire.
    vi.advanceTimersByTime(299_000);
    expect(silent.length).toBe(0);

    // Cross the deadline — fires exactly once for this session.
    vi.advanceTimersByTime(2_000);
    expect(silent.length).toBe(1);
    expect((silent[0] as { sessionId: string }).sessionId).toBe("sess-wd-300");
    off();
  });

  it("a CLI frame inside the window resets the deadline (no false positive on a live turn)", () => {
    const adapter = new ClaudeAdapter("sess-wd-reset");
    adapter.attachWebSocket(createMockSocket("sess-wd-reset"));
    const silent: unknown[] = [];
    const off = companionBus.on("session:backend-silent", (e) => { silent.push(e); });

    adapter.send({ type: "user_message", content: "hello" });
    vi.advanceTimersByTime(200_000);
    // Any non-empty CLI frame proves the pipe is alive → deadline resets.
    adapter.handleRawMessage(makeAssistantMsg());
    // 200s more (400s total, but only 200s since the frame) — still no fire.
    vi.advanceTimersByTime(200_000);
    expect(silent.length).toBe(0);
    off();
  });
});

// ─── orchestratorTurnState + orchestrator:turn-done event ──────────────────
//
// PLAN-aura-orchestrator-idle-auto-proceed Task 4. The orchestrator-half
// turn-state mirrors the observer's discipline (socket-bound, reset on
// attach/detach, single transition per turn) but tracks the user-driven
// cycle instead of the server-driven wake cycle. The discriminated-union
// shape carries `blockedByStop` so the JS-3 axis ("STOP pauses timer")
// lives in the type system rather than as a sibling boolean a refactor
// can silently drop.
describe("orchestratorTurnState — discriminated union + event emit", () => {
  let adapter: ClaudeAdapter;

  beforeEach(async () => {
    adapter = new ClaudeAdapter("sess-orch-1");
  });

  it("initial state is awaiting-input with blockedByStop=false (no in-flight at construction)", () => {
    // Construction-time invariant: no turn has been driven yet, so the
    // state machine starts in `awaiting-input`. The default
    // `blockedByStop` of false matches "no STOPs known to the adapter"
    // — the council slice will mutate via setter if/when a STOP appears.
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: false,
    });
  });

  it("user_message send flips state to in-flight", () => {
    // The in-flight transition is driven by the outgoing-user-message
    // path. Provenance (real user vs synthetic auto-proceed frame) is
    // intentionally NOT distinguished at this seam — both produce the
    // same NDJSON shape on-wire and the CLI's perception of "a turn
    // is now running" is identical.
    const ws = createMockSocket("sess-orch-1");
    adapter.attachWebSocket(ws);
    const ok = adapter.send({ type: "user_message", content: "hi" } as never);
    expect(ok).toBe(true);
    expect(adapter.getOrchestratorTurnState()).toEqual({ kind: "in-flight" });
  });

  it("result frame after in-flight emits orchestrator:turn-done and flips to awaiting-input", async () => {
    const { companionBus } = await import("./event-bus.js");
    const ws = createMockSocket("sess-orch-1");
    adapter.attachWebSocket(ws);
    adapter.send({ type: "user_message", content: "hi" } as never);
    const events: Array<{ sessionId: string; blockedByStop: boolean }> = [];
    const off = companionBus.on("orchestrator:turn-done", (e) => {
      events.push(e);
    });
    try {
      adapter.handleRawMessage(makeResultMsg());
    } finally {
      off();
    }
    expect(events).toEqual([{ sessionId: "sess-orch-1", blockedByStop: false }]);
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: false,
    });
  });

  it("result frame WITHOUT a prior in-flight does NOT emit (no double-fire on replay)", async () => {
    // Restart-replay can deliver a `result` for a session that the
    // adapter already considers awaiting-input. Emitting in that case
    // would over-count iteration counters in the downstream
    // idle-timer-manager. The transition guard fires only on the
    // in-flight → awaiting-input edge.
    const { companionBus } = await import("./event-bus.js");
    const ws = createMockSocket("sess-orch-1");
    adapter.attachWebSocket(ws);
    // Skip the user_message send — go straight to result.
    const events: unknown[] = [];
    const off = companionBus.on("orchestrator:turn-done", (e) => {
      events.push(e);
    });
    try {
      adapter.handleRawMessage(makeResultMsg());
    } finally {
      off();
    }
    expect(events).toEqual([]);
  });

  it("attachWebSocket resets to awaiting-input (fresh socket = no in-flight turn)", () => {
    const ws1 = createMockSocket("sess-orch-1");
    adapter.attachWebSocket(ws1);
    adapter.send({ type: "user_message", content: "hi" } as never);
    expect(adapter.getOrchestratorTurnState()).toEqual({ kind: "in-flight" });
    // A new socket attaches before the old detach fires — late-detach
    // race guard. Same defence as the observer-side test on line ~1468.
    const ws2 = createMockSocket("sess-orch-1");
    adapter.attachWebSocket(ws2);
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: false,
    });
  });

  it("detachWebSocket resets to awaiting-input even mid-turn", () => {
    const ws = createMockSocket("sess-orch-1");
    adapter.attachWebSocket(ws);
    adapter.send({ type: "user_message", content: "hi" } as never);
    expect(adapter.getOrchestratorTurnState()).toEqual({ kind: "in-flight" });
    adapter.detachWebSocket(ws);
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: false,
    });
  });

  it("setOrchestratorBlockedByStop flips the axis when awaiting-input", () => {
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: false,
    });
    adapter.setOrchestratorBlockedByStop(true);
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: true,
    });
    adapter.setOrchestratorBlockedByStop(false);
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: false,
    });
  });

  it("setOrchestratorBlockedByStop is a no-op while in-flight (axis is only meaningful when awaiting)", () => {
    // The JS-3 axis describes "this awaiting-input is paused because a
    // STOP must be resolved first". It is semantically meaningless
    // while a turn is in flight — no idle-driven action can fire
    // there. The setter ignores calls in that state so a forgetful
    // caller can't corrupt the union by storing blockedByStop
    // alongside an in-flight kind.
    const ws = createMockSocket("sess-orch-1");
    adapter.attachWebSocket(ws);
    adapter.send({ type: "user_message", content: "hi" } as never);
    expect(adapter.getOrchestratorTurnState()).toEqual({ kind: "in-flight" });
    adapter.setOrchestratorBlockedByStop(true);
    expect(adapter.getOrchestratorTurnState()).toEqual({ kind: "in-flight" });
  });

  it("getOrchestratorTurnState returns a fresh copy (caller mutation cannot leak back)", () => {
    // Defensive accessor — a caller stashing the returned object and
    // mutating `blockedByStop` must NOT alter the adapter's internal
    // state. Closes the "I held a reference and changed it" footgun.
    const snapshot = adapter.getOrchestratorTurnState();
    if (snapshot.kind === "awaiting-input") {
      (snapshot as { blockedByStop: boolean }).blockedByStop = true;
    }
    // The next read still shows the original value.
    expect(adapter.getOrchestratorTurnState()).toEqual({
      kind: "awaiting-input",
      blockedByStop: false,
    });
  });
});

// ── PLAN Task 11.1 + 11.2 — outbound FIFO queue + asymmetric overflow ────────
//
// Verifies the per-session outbound FIFO + the asymmetric overflow policy
// (synthetic refuses at saturation; user evicts oldest synthetic; user-at-
// saturation-with-no-synthetic refuses with a distinct error for the bridge
// to surface protocol.frame_dropped upstream).

describe("ClaudeAdapter outbound FIFO queue (PLAN Task 11.1)", () => {
  it("admits frames up to the bounded depth", () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    // Admit exactly the depth limit (16) — each should succeed.
    for (let i = 0; i < 16; i++) {
      const outcome = adapter.enqueueOutboundFrame("user", `frame-${i}`);
      expect(outcome.ok).toBe(true);
    }
    // Note: depth observed mid-admission depends on Promise-microtask
    // drain timing. The invariant is that all 16 calls return ok:true.
  });

  it("preserves admission order through the Promise chain (FIFO)", async () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    // Enqueue three frames in known order.
    adapter.enqueueOutboundFrame("user", "A");
    adapter.enqueueOutboundFrame("user", "B");
    adapter.enqueueOutboundFrame("user", "C");
    // Drain the chain — every callback has run, every entry was sent
    // (or no-op'd if evicted; none here).
    await adapter.drainOutboundQueueForTest();
    // Each send adds a "\n" suffix in sendRaw; strip for comparison.
    const sent = ws.send.mock.calls.map((args: unknown[]) =>
      String(args[0]).replace(/\n$/, ""),
    );
    expect(sent).toEqual(["A", "B", "C"]);
  });

  it("queue empties after the chain drains", async () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    adapter.enqueueOutboundFrame("user", "X");
    adapter.enqueueOutboundFrame("synthetic", "Y");
    expect(adapter.getOutboundQueueDepth()).toBeGreaterThan(0);
    await adapter.drainOutboundQueueForTest();
    expect(adapter.getOutboundQueueDepth()).toBe(0);
  });
});

describe("ClaudeAdapter outbound queue asymmetric overflow (PLAN Task 11.2)", () => {
  it("REFUSES synthetic at saturation (depth == 16 already)", () => {
    // Fill the queue with synthetics — depth limit is the boundary.
    for (let i = 0; i < 16; i++) {
      expect(adapter.enqueueOutboundFrame("synthetic", `syn-${i}`).ok).toBe(true);
    }
    const refused = adapter.enqueueOutboundFrame("synthetic", "syn-overflow");
    expect(refused).toEqual({ ok: false, error: "queue-full" });
  });

  it("EVICTS oldest synthetic when user frame arrives at saturation", async () => {
    // 16 synthetics queued, then a user frame arrives. Oldest synthetic
    // should be marked evicted; user frame should admit.
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    for (let i = 0; i < 16; i++) {
      expect(adapter.enqueueOutboundFrame("synthetic", `syn-${i}`).ok).toBe(true);
    }
    const userAdmit = adapter.enqueueOutboundFrame("user", "user-1");
    expect(userAdmit).toEqual({ ok: true });
    // After drain, syn-0 (oldest) is evicted; syn-1..syn-15 + user-1 sent.
    await adapter.drainOutboundQueueForTest();
    const sent = ws.send.mock.calls.map((args: unknown[]) =>
      String(args[0]).replace(/\n$/, ""),
    );
    expect(sent).not.toContain("syn-0"); // evicted oldest synthetic
    expect(sent).toContain("syn-1"); // next-oldest survived
    expect(sent).toContain("syn-15"); // newest synthetic survived
    expect(sent).toContain("user-1"); // user admitted
    // Order check: user-1 is LAST (admitted last), syn-1 is FIRST among
    // sends (now-oldest after eviction).
    expect(sent[0]).toBe("syn-1");
    expect(sent[sent.length - 1]).toBe("user-1");
  });

  it("REFUSES user at saturation when NO synthetic is evictable", () => {
    // 16 user frames queued → no synthetic to evict → distinct error
    // code so the bridge can surface protocol.frame_dropped upstream.
    for (let i = 0; i < 16; i++) {
      expect(adapter.enqueueOutboundFrame("user", `usr-${i}`).ok).toBe(true);
    }
    const refused = adapter.enqueueOutboundFrame("user", "usr-overflow");
    expect(refused).toEqual({ ok: false, error: "queue-full-no-evictable" });
  });

  it("eviction targets the OLDEST synthetic among mixed kinds", async () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    // Alternating user/synthetic such that we know which synthetics
    // are oldest by index. Fill to 16: [u0, s1, u2, s3, ..., u14, s15].
    for (let i = 0; i < 16; i++) {
      const kind = i % 2 === 0 ? "user" : "synthetic";
      expect(adapter.enqueueOutboundFrame(kind, `${kind}-${i}`).ok).toBe(true);
    }
    // 17th admission as user — should evict s1 (oldest synthetic at idx 1).
    expect(adapter.enqueueOutboundFrame("user", "user-new").ok).toBe(true);
    await adapter.drainOutboundQueueForTest();
    const sent = ws.send.mock.calls.map((args: unknown[]) =>
      String(args[0]).replace(/\n$/, ""),
    );
    expect(sent).not.toContain("synthetic-1");
    expect(sent).toContain("synthetic-3"); // next-oldest synthetic still there
    expect(sent).toContain("user-0");
    expect(sent).toContain("user-new");
  });

  it("evicted entry's chain callback no-ops and does NOT send", async () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    // Single synthetic enqueued, then queue saturated with user frames,
    // then ONE more user frame → evicts the synthetic via age-zero scan.
    // Wait — synthetic isn't oldest if it's enqueued FIRST. Re-arrange.
    // Actually: enqueue 1 synthetic first, then 15 users, then 1 more
    // user → triggers eviction of the synthetic. Confirm not sent.
    adapter.enqueueOutboundFrame("synthetic", "syn-doomed");
    for (let i = 0; i < 15; i++) {
      adapter.enqueueOutboundFrame("user", `u${i}`);
    }
    // At this point queue depth = 16 (1 syn + 15 users). Admit user → evict syn.
    expect(adapter.enqueueOutboundFrame("user", "u-trigger").ok).toBe(true);
    await adapter.drainOutboundQueueForTest();
    const sent = ws.send.mock.calls.map((args: unknown[]) =>
      String(args[0]).replace(/\n$/, ""),
    );
    expect(sent).not.toContain("syn-doomed");
    expect(sent).toContain("u-trigger");
    expect(sent.length).toBe(16); // 15 users + the trigger user; syn evicted
  });

  it("queue overflow is reported per-kind in the discriminated error code", () => {
    // synthetic-saturated-with-all-synthetics → "queue-full"
    for (let i = 0; i < 16; i++) {
      adapter.enqueueOutboundFrame("synthetic", `s${i}`);
    }
    const result = adapter.enqueueOutboundFrame("synthetic", "extra");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("queue-full");
  });

  it("queue overflow with all-user is reported as queue-full-no-evictable", () => {
    for (let i = 0; i < 16; i++) {
      adapter.enqueueOutboundFrame("user", `u${i}`);
    }
    const result = adapter.enqueueOutboundFrame("user", "extra");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("queue-full-no-evictable");
  });
});

// Task 11.8 — auto-proceed wire-up: denylist gate on `can_use_tool`
// (deny dangerous tools during synthetic turns without surfacing the
// permission UI) + result-frame sticky-token cleanup.
describe("auto-proceed denylist gate (Task 11.8)", () => {
  it("can_use_tool for a denylisted tool during synthetic turn is denied at the adapter (browser never sees the request)", () => {
    const browserMessageCb = vi.fn();
    const isSyntheticTurnInFlight = vi.fn(() => true);
    const noteTerminalResultFrame = vi.fn();
    const adapter = new ClaudeAdapter("sess-11-8-1", {
      idleTimerProbe: { isSyntheticTurnInFlight, noteTerminalResultFrame },
    });
    adapter.onBrowserMessage(browserMessageCb);
    const ws = createMockSocket("sess-11-8-1");
    adapter.attachWebSocket(ws);

    // Bash with `git push` — in the denylist (see auto-proceed-permissions.ts).
    adapter.handleRawMessage(JSON.stringify({
      type: "control_request",
      request_id: "req-deny-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "git push origin main" },
        description: "Push to remote",
        tool_use_id: "tu-deny-1",
      },
    }));

    // Browser-side permission UI must NOT fire — the gate short-circuited.
    expect(browserMessageCb).not.toHaveBeenCalledWith(expect.objectContaining({ type: "permission_request" }));

    // CLI got a deny control_response directly.
    expect(ws.send).toHaveBeenCalled();
    const sent = JSON.parse((ws.send.mock.calls[0][0] as string).replace(/\n$/, ""));
    expect(sent.type).toBe("control_response");
    expect(sent.response.subtype).toBe("success");
    expect(sent.response.response.behavior).toBe("deny");
    expect(sent.response.response.message).toMatch(/auto-proceed/i);

    expect(isSyntheticTurnInFlight).toHaveBeenCalledWith("sess-11-8-1");
  });

  it("can_use_tool for a denylisted tool when NO synthetic turn is in flight passes through to browser (user decides)", () => {
    const browserMessageCb = vi.fn();
    const adapter = new ClaudeAdapter("sess-11-8-2", {
      idleTimerProbe: {
        isSyntheticTurnInFlight: () => false,
        noteTerminalResultFrame: () => {},
      },
    });
    adapter.onBrowserMessage(browserMessageCb);
    adapter.attachWebSocket(createMockSocket("sess-11-8-2"));

    // Same denylisted command — but NOT in a synthetic turn.
    adapter.handleRawMessage(JSON.stringify({
      type: "control_request",
      request_id: "req-allow-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "git push origin main" },
        description: "Push to remote",
        tool_use_id: "tu-allow-1",
      },
    }));

    // Browser DOES see the permission request — user decides interactively.
    expect(browserMessageCb).toHaveBeenCalledWith(expect.objectContaining({ type: "permission_request" }));
  });

  it("can_use_tool for an ALLOWED tool during synthetic turn passes through to browser", () => {
    const browserMessageCb = vi.fn();
    const adapter = new ClaudeAdapter("sess-11-8-3", {
      idleTimerProbe: {
        isSyntheticTurnInFlight: () => true,
        noteTerminalResultFrame: () => {},
      },
    });
    adapter.onBrowserMessage(browserMessageCb);
    adapter.attachWebSocket(createMockSocket("sess-11-8-3"));

    // Read is not denylisted — should flow through to browser even mid-synthetic.
    adapter.handleRawMessage(JSON.stringify({
      type: "control_request",
      request_id: "req-allow-read",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/tmp/foo.txt" },
        description: "Read a file",
        tool_use_id: "tu-allow-read",
      },
    }));

    expect(browserMessageCb).toHaveBeenCalledWith(expect.objectContaining({ type: "permission_request" }));
  });

  it("CR-1 fix: no probe configured → DENYLISTED tool fails CLOSED at the adapter (defence-in-depth)", () => {
    // CR-1 (council review 2026-05-15-0336 finding #1, 3-expert convergence
    // Willison × Hunt × Subprocess): the previous shape fell OPEN on
    // `idleTimerProbe === null` because the optional-chain in the gate
    // predicate short-circuited the entire denylist branch. Now the gate
    // denies a denylisted tool REGARDLESS of probe presence — defence-
    // in-depth over availability. A future DI ordering change that ships
    // a session without a probe no longer silently re-opens the gate.
    const browserMessageCb = vi.fn();
    const ws = createMockSocket("sess-11-8-4");
    const adapter = new ClaudeAdapter("sess-11-8-4");
    adapter.onBrowserMessage(browserMessageCb);
    adapter.attachWebSocket(ws);

    adapter.handleRawMessage(JSON.stringify({
      type: "control_request",
      request_id: "req-default",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "git push origin main" },
        description: "Push to remote",
        tool_use_id: "tu-default",
      },
    }));

    // Browser-side permission UI does NOT fire — the gate short-circuited
    // even without a probe, because the tool IS denylisted.
    expect(browserMessageCb).not.toHaveBeenCalledWith(expect.objectContaining({ type: "permission_request" }));
    // CLI got a deny control_response directly.
    expect(ws.send).toHaveBeenCalled();
    const sent = JSON.parse((ws.send.mock.calls[0][0] as string).replace(/\n$/, ""));
    expect(sent.response.response.behavior).toBe("deny");
  });

  it("no probe configured + NON-denylisted tool → gate falls open (safe default for ordinary tools)", () => {
    // The fail-closed promise covers ONLY the denylist; non-denylisted
    // tools still flow through to the browser permission UI when no
    // probe is present, preserving the existing user-permission contract.
    const browserMessageCb = vi.fn();
    const adapter = new ClaudeAdapter("sess-11-8-4b");
    adapter.onBrowserMessage(browserMessageCb);
    adapter.attachWebSocket(createMockSocket("sess-11-8-4b"));

    adapter.handleRawMessage(JSON.stringify({
      type: "control_request",
      request_id: "req-ordinary",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/tmp/foo.txt" },
        description: "Read a file",
        tool_use_id: "tu-ordinary",
      },
    }));

    expect(browserMessageCb).toHaveBeenCalledWith(expect.objectContaining({ type: "permission_request" }));
  });
});

describe("result-frame sticky-token cleanup (Task 11.8)", () => {
  it("handleResultMessage calls noteTerminalResultFrame when transitioning in-flight → awaiting-input", () => {
    const noteTerminalResultFrame = vi.fn();
    const adapter = new ClaudeAdapter("sess-11-8-rf", {
      idleTimerProbe: {
        isSyntheticTurnInFlight: () => false,
        noteTerminalResultFrame,
      },
    });
    adapter.onBrowserMessage(vi.fn());
    adapter.attachWebSocket(createMockSocket("sess-11-8-rf"));

    // Need to flip orchestrator turn-state to in-flight first — only then
    // does handleResultMessage call noteTerminalResultFrame (guards against
    // double-fire on CLI reattach replay). The outbound `user_message`
    // path through `adapter.send` is what flips orchestratorTurnState in
    // production.
    adapter.send({ type: "user_message", content: "hi" });
    expect(adapter.getOrchestratorTurnState()).toEqual({ kind: "in-flight" });

    adapter.handleRawMessage(JSON.stringify({
      type: "result",
      subtype: "success",
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      result: "ok",
      session_id: "cli-1",
      total_cost_usd: 0,
      uuid: "uuid-result",
    }));

    expect(noteTerminalResultFrame).toHaveBeenCalledWith("sess-11-8-rf");
    // State transitioned back.
    expect(adapter.getOrchestratorTurnState()).toEqual({ kind: "awaiting-input", blockedByStop: false });
  });

  it("handleResultMessage does NOT call noteTerminalResultFrame when already awaiting-input (replay defence)", () => {
    const noteTerminalResultFrame = vi.fn();
    const adapter = new ClaudeAdapter("sess-11-8-rf-2", {
      idleTimerProbe: {
        isSyntheticTurnInFlight: () => false,
        noteTerminalResultFrame,
      },
    });
    adapter.onBrowserMessage(vi.fn());
    adapter.attachWebSocket(createMockSocket("sess-11-8-rf-2"));

    // Default state is awaiting-input — feed result without prior in-flight.
    adapter.handleRawMessage(JSON.stringify({
      type: "result",
      subtype: "success",
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      result: "ok",
      session_id: "cli-2",
      total_cost_usd: 0,
      uuid: "uuid-result-2",
    }));

    // Cleanup fires ONLY on the in-flight → awaiting-input transition
    // (per the guard in handleResultMessage). A no-op result on
    // already-awaiting state is the replay-defence case.
    expect(noteTerminalResultFrame).not.toHaveBeenCalled();
  });
});
/**
 * PR #179 — Init-frame health canary. On every `attachTransport`, arm
 * a 30-second deadline. First `system.init` frame cancels it. If it
 * expires, adapter emits `session:no-init-frame` on the bus AND
 * pushes a browser toast so the operator sees the regression on the
 * FIRST failed spawn, not after MAX_AUTO_RELAUNCHES worth of
 * symptomatic kills. Distinct from the silent-stdio watchdog which
 * only arms on user_message send.
 */
describe("Init-frame health canary", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires session:no-init-frame + browser toast when init never arrives within 30s", async () => {
    const browserCb = vi.fn();
    const a = new ClaudeAdapter("sess-canary-1");
    a.onBrowserMessage(browserCb as any);

    const busEvents: unknown[] = [];
    const off = companionBus.on("session:no-init-frame", (e) => { busEvents.push(e); });

    // Attach transport but do NOT feed an init frame.
    a.attachWebSocket(createMockSocket("sess-canary-1"));

    // Advance to just before the deadline — should not fire.
    vi.advanceTimersByTime(29_000);
    expect(busEvents.length).toBe(0);

    // Cross the deadline.
    vi.advanceTimersByTime(2_000);
    expect(busEvents.length).toBe(1);
    const evt = busEvents[0] as { sessionId: string; sinceMs: number };
    expect(evt.sessionId).toBe("sess-canary-1");
    expect(evt.sinceMs).toBeGreaterThanOrEqual(30_000);

    // Browser was told too.
    const browserNotices = browserCb.mock.calls.map((c: any[]) => c[0]);
    const initErr = browserNotices.find((n: any) => n.type === "error" && /never emitted its init/i.test(n.message));
    expect(initErr).toBeDefined();

    off();
  });

  it("does NOT fire when init arrives before the deadline", () => {
    const a = new ClaudeAdapter("sess-canary-2");
    a.onBrowserMessage(vi.fn());
    const busEvents: unknown[] = [];
    const off = companionBus.on("session:no-init-frame", (e) => { busEvents.push(e); });

    a.attachWebSocket(createMockSocket("sess-canary-2"));
    // Init lands well within the window.
    vi.advanceTimersByTime(5_000);
    a.handleRawMessage(makeInitMsg({ session_id: "cli-canary-2" }));

    // Push far past the deadline — nothing fires (canary was disarmed
    // by handleSystemInit).
    vi.advanceTimersByTime(60_000);
    expect(busEvents.length).toBe(0);

    off();
  });

  it("does NOT fire when transport closes before the deadline (clean disconnect)", () => {
    const a = new ClaudeAdapter("sess-canary-3");
    a.onBrowserMessage(vi.fn());
    const busEvents: unknown[] = [];
    const off = companionBus.on("session:no-init-frame", (e) => { busEvents.push(e); });

    a.attachWebSocket(createMockSocket("sess-canary-3"));
    vi.advanceTimersByTime(5_000);
    // Simulate stdio transport close before init landed (subprocess died).
    a.handleTransportClose();
    // Advance past the deadline — no fire.
    vi.advanceTimersByTime(60_000);
    expect(busEvents.length).toBe(0);

    off();
  });

  it("re-arms cleanly on a second attachTransport (each spawn gets a fresh 30s window)", () => {
    const a = new ClaudeAdapter("sess-canary-4");
    a.onBrowserMessage(vi.fn());
    const busEvents: unknown[] = [];
    const off = companionBus.on("session:no-init-frame", (e) => { busEvents.push(e); });

    // First attach — no init, timer armed.
    a.attachWebSocket(createMockSocket("sess-canary-4"));
    vi.advanceTimersByTime(20_000);
    // Second attach BEFORE first deadline (simulates re-connect flap).
    a.attachWebSocket(createMockSocket("sess-canary-4"));
    // Original 30s window from first attach would have fired at t=30_000,
    // but the re-arm cancels it. Advance to t=25_000 total: original
    // deadline would have hit already (25s > 20s remaining from first
    // arm was 10s, so 20s+10s=30s would have fired). New window is
    // 30s from second attach → deadline at t=20+30=50s. So at t=25s
    // (i.e. 5s into the second window) → NO fire.
    vi.advanceTimersByTime(5_000);
    expect(busEvents.length).toBe(0);
    // Advance to 30s past the SECOND attach → deadline crossed.
    vi.advanceTimersByTime(26_000);
    expect(busEvents.length).toBe(1);

    off();
  });

  // Prod incident eb13fc90 (2026-09-14): a `--resume` spawn on a large
  // transcript legitimately blows past the 30s cold deadline (transcript
  // replay + first API round-trip precede `system.init`), so the canary was
  // flagging a healthy-but-loading resume as "CLI may be broken". A resume
  // spawn (setResumeExpected(true)) must use the longer 120s window instead.
  it("uses the longer 120s deadline for a --resume spawn (no fire at 30s, fires at 120s)", () => {
    const a = new ClaudeAdapter("sess-canary-resume");
    a.onBrowserMessage(vi.fn());
    const busEvents: unknown[] = [];
    const off = companionBus.on("session:no-init-frame", (e) => { busEvents.push(e); });

    // Bridge marks this spawn as a resume BEFORE attach (mirrors openCliTransport).
    a.setResumeExpected(true);
    a.attachWebSocket(createMockSocket("sess-canary-resume"));

    // Past the COLD deadline — a cold spawn would have fired here; a resume
    // must still be waiting (transcript replay + first API call in flight).
    vi.advanceTimersByTime(35_000);
    expect(busEvents.length).toBe(0);

    // Just before the resume deadline — still quiet.
    vi.advanceTimersByTime(84_000); // t=119s
    expect(busEvents.length).toBe(0);

    // Cross the 120s resume deadline → fires.
    vi.advanceTimersByTime(2_000); // t=121s
    expect(busEvents.length).toBe(1);
    const evt = busEvents[0] as { sinceMs: number };
    expect(evt.sinceMs).toBeGreaterThanOrEqual(120_000);

    off();
  });

  // The resume flag is per-spawn state consumed at arm time: a cold re-attach
  // after a resume attach must fall back to the tight 30s window, never leak
  // the longer deadline. Guards against a stale `resumeExpected` over-waiting.
  it("falls back to the cold 30s deadline when the next spawn is not a resume", () => {
    const a = new ClaudeAdapter("sess-canary-resume-2");
    a.onBrowserMessage(vi.fn());
    const busEvents: unknown[] = [];
    const off = companionBus.on("session:no-init-frame", (e) => { busEvents.push(e); });

    // A resume spawn first.
    a.setResumeExpected(true);
    a.attachWebSocket(createMockSocket("sess-canary-resume-2"));
    // Transport closes before init (subprocess died) — disarms the timer.
    a.handleTransportClose();

    // Next spawn is a plain cold relaunch — bridge clears the resume flag.
    a.setResumeExpected(false);
    a.attachWebSocket(createMockSocket("sess-canary-resume-2"));
    // Cold deadline must apply: fires at 30s, not 120s.
    vi.advanceTimersByTime(29_000);
    expect(busEvents.length).toBe(0);
    vi.advanceTimersByTime(2_000);
    expect(busEvents.length).toBe(1);

    off();
  });
});

/**
 * PR — Silent-stdio watchdog threshold env override
 * (`AURA_SILENT_STDIO_TIMEOUT_MS`). Default raised from 60s (PR #175
 * value) to 300s after field observation that legitimate tool-heavy
 * turns can silence >60s between intermediate stream frames, causing
 * the watchdog to kill healthy work.
 */
describe("resolveSilentStdioTimeoutMs — env override parsing", () => {
  it("returns default (300000 ms) when env is unset", () => {
    expect(resolveSilentStdioTimeoutMs(undefined)).toBe(300_000);
  });

  it("returns default when env is empty string", () => {
    expect(resolveSilentStdioTimeoutMs("")).toBe(300_000);
  });

  it("returns parsed value for integer >= MIN_MS (10000)", () => {
    expect(resolveSilentStdioTimeoutMs("60000")).toBe(60_000);
    expect(resolveSilentStdioTimeoutMs("120000")).toBe(120_000);
    expect(resolveSilentStdioTimeoutMs("600000")).toBe(600_000);
    // Boundary
    expect(resolveSilentStdioTimeoutMs("10000")).toBe(10_000);
  });

  it("REJECTS values below MIN_MS with warn → default", () => {
    const warns: string[] = [];
    const warn = (m: string) => { warns.push(m); };
    expect(resolveSilentStdioTimeoutMs("9999", warn)).toBe(300_000);
    expect(resolveSilentStdioTimeoutMs("100", warn)).toBe(300_000);
    expect(resolveSilentStdioTimeoutMs("0", warn)).toBe(300_000);
    expect(warns.length).toBe(3);
    // Each warn must identify the offending value + the minimum so
    // operators can fix their config.
    for (const w of warns) {
      expect(w).toContain("AURA_SILENT_STDIO_TIMEOUT_MS");
      expect(w).toContain("10000");
    }
  });

  it("REJECTS negative values with warn → default", () => {
    const warns: string[] = [];
    const warn = (m: string) => { warns.push(m); };
    expect(resolveSilentStdioTimeoutMs("-500", warn)).toBe(300_000);
    expect(warns.length).toBe(1);
  });

  it("REJECTS non-numeric with warn → default", () => {
    const warns: string[] = [];
    const warn = (m: string) => { warns.push(m); };
    expect(resolveSilentStdioTimeoutMs("banana", warn)).toBe(300_000);
    expect(resolveSilentStdioTimeoutMs("60s", warn)).toBe(300_000);
    expect(resolveSilentStdioTimeoutMs("Infinity", warn)).toBe(300_000);
    expect(warns.length).toBe(3);
  });

  it("REJECTS partial-parse strings like '60000abc' — String(parseInt) round-trip check", () => {
    // parseInt("60000abc") is 60000 numerically, but that's a config
    // typo (trailing garbage) and MUST NOT silently succeed with a
    // partial value. The round-trip `String(parsed) === env.trim()`
    // is the tripwire.
    const warns: string[] = [];
    const warn = (m: string) => { warns.push(m); };
    expect(resolveSilentStdioTimeoutMs("60000abc", warn)).toBe(300_000);
    expect(resolveSilentStdioTimeoutMs("60000.5", warn)).toBe(300_000);
    expect(warns.length).toBe(2);
  });
});

/**
 * Init-frame canary deadline env overrides — `AURA_INIT_FRAME_TIMEOUT_MS`
 * (cold, default 30s) and `AURA_INIT_FRAME_TIMEOUT_RESUME_MS` (resume,
 * default 120s). Same strict fail-loud family as the silence-watchdog
 * resolver, but with a 5s floor (a warm-transcript resume can init faster
 * than the 10s silence floor, and an operator tuning DOWN is legitimate).
 */
describe("resolveInitFrameTimeoutMs — env override parsing", () => {
  it("returns the provided default when env is unset or empty", () => {
    expect(resolveInitFrameTimeoutMs(undefined)).toBe(30_000);
    expect(resolveInitFrameTimeoutMs("")).toBe(30_000);
    // Caller can supply a different default (the resume constant uses 120s).
    expect(resolveInitFrameTimeoutMs(undefined, 120_000)).toBe(120_000);
    expect(resolveInitFrameTimeoutMs("", 120_000)).toBe(120_000);
  });

  it("returns parsed value for integer >= MIN_MS (5000)", () => {
    expect(resolveInitFrameTimeoutMs("30000")).toBe(30_000);
    expect(resolveInitFrameTimeoutMs("120000")).toBe(120_000);
    expect(resolveInitFrameTimeoutMs("600000")).toBe(600_000);
    // Boundary — 5s floor accepted.
    expect(resolveInitFrameTimeoutMs("5000")).toBe(5_000);
  });

  it("REJECTS values below MIN_MS (5000) with warn → default, naming the env var", () => {
    const warns: string[] = [];
    const warn = (m: string) => { warns.push(m); };
    expect(resolveInitFrameTimeoutMs("4999", 120_000, "AURA_INIT_FRAME_TIMEOUT_RESUME_MS", warn)).toBe(120_000);
    expect(resolveInitFrameTimeoutMs("0", 30_000, "AURA_INIT_FRAME_TIMEOUT_MS", warn)).toBe(30_000);
    expect(warns.length).toBe(2);
    expect(warns[0]).toContain("AURA_INIT_FRAME_TIMEOUT_RESUME_MS");
    expect(warns[0]).toContain("5000");
    expect(warns[1]).toContain("AURA_INIT_FRAME_TIMEOUT_MS");
  });

  it("REJECTS non-numeric, negative, float, and partial-parse strings → default", () => {
    const warns: string[] = [];
    const warn = (m: string) => { warns.push(m); };
    expect(resolveInitFrameTimeoutMs("banana", 30_000, "AURA_INIT_FRAME_TIMEOUT_MS", warn)).toBe(30_000);
    expect(resolveInitFrameTimeoutMs("-500", 30_000, "AURA_INIT_FRAME_TIMEOUT_MS", warn)).toBe(30_000);
    expect(resolveInitFrameTimeoutMs("30000.5", 30_000, "AURA_INIT_FRAME_TIMEOUT_MS", warn)).toBe(30_000);
    expect(resolveInitFrameTimeoutMs("30000abc", 30_000, "AURA_INIT_FRAME_TIMEOUT_MS", warn)).toBe(30_000);
    expect(warns.length).toBe(4);
  });
});

// ─── W14: observer wake silence — Claude parity ──────────────────────────────
//
// Prod 2026-10-16 (codex observer): a wake was accepted and then not one frame
// reached the adapter. The Claude observer has the same exposure (2026-09-09:
// stream-json output silently stopped reaching bun) but its session-level
// silence watchdog is armed only for browser user messages. A wake with ZERO
// output for OBSERVER_WAKE_SILENCE_MS is now reported as observer:wake-failed
// (reason `silent`) so the orchestrator degrades + auto-heals (relaunches) the
// observer and redelivers the checkpoint. Claude has no in-process fresh
// thread, so there is no retry step — the relaunch is the retry.
describe("observer wake silence (W14, Claude parity)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a wake with zero output as observer:wake-failed (silent) and frees the slot", () => {
    const adapter = new ClaudeAdapter("sess-w14-silent");
    adapter.attachWebSocket(createMockSocket("sess-w14-silent"));
    const failed: Array<{ reason?: string }> = [];
    const drained: unknown[] = [];
    const off1 = companionBus.on("observer:wake-failed", (e) => { failed.push(e); });
    const off2 = companionBus.on("observer:turn-done", (e) => { drained.push(e); });
    expect(adapter.sendUserFrameFromServer("# Council Checkpoint silent").kind).toBe("sent");

    vi.advanceTimersByTime(OBSERVER_WAKE_SILENCE_MS - 1_000);
    expect(failed).toHaveLength(0);
    vi.advanceTimersByTime(2_000);
    expect(failed).toEqual([expect.objectContaining({ sessionId: "sess-w14-silent", reason: "silent" })]);
    // No drain: the pair is about to degrade; the orchestrator re-queues.
    expect(drained).toHaveLength(0);
    expect(adapter.getObserverTurnState()).toBe("idle");
    off1();
    off2();
  });

  it("does not fire once the wake produced any output", () => {
    const adapter = new ClaudeAdapter("sess-w14-live");
    adapter.attachWebSocket(createMockSocket("sess-w14-live"));
    const failed: unknown[] = [];
    const off = companionBus.on("observer:wake-failed", (e) => { failed.push(e); });
    adapter.sendUserFrameFromServer("# Council Checkpoint live");
    vi.advanceTimersByTime(5_000);
    adapter.handleRawMessage(`${JSON.stringify({ type: "stream_event", event: { type: "message_start" } })}\n`);
    vi.advanceTimersByTime(OBSERVER_WAKE_SILENCE_MS * 2);
    expect(failed).toHaveLength(0);
    expect(adapter.getObserverTurnState()).toBe("in-flight");
    off();
  });

  it("is disarmed by a normal result frame", () => {
    const adapter = new ClaudeAdapter("sess-w14-done");
    adapter.attachWebSocket(createMockSocket("sess-w14-done"));
    const failed: unknown[] = [];
    const off = companionBus.on("observer:wake-failed", (e) => { failed.push(e); });
    adapter.sendUserFrameFromServer("# Council Checkpoint done");
    adapter.handleRawMessage(makeResultMsg({ session_id: "cli-w14" }));
    vi.advanceTimersByTime(OBSERVER_WAKE_SILENCE_MS * 2);
    expect(failed).toHaveLength(0);
    off();
  });
});

describe("native IDE controls", () => {
  // A socket write is not evidence that Claude changed the connection.
  it("rechecks native status after the correlated toggle without replacing MCP servers", async () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    const requests: string[] = [];
    ws.send.mockImplementation((raw: string) => {
      const { request, request_id } = JSON.parse(raw);
      requests.push(request.subtype);
      const status = requests.length === 1 ? "connected" : "disabled";
      adapter.handleRawMessage(JSON.stringify({ type: "control_response", response: {
        subtype: "success", request_id, response: {
          mcpServers: [{ name: "ide", status, config: { type: "ws-ide", authToken: "hidden" } }],
        },
      } }));
    });
    expect(await adapter.editorStatus(false)).toBe("disabled");
    expect(requests).toEqual(["mcp_status", "mcp_toggle", "mcp_status"]);
    expect(browserMessageCb).not.toHaveBeenCalled();
  });

  // User MCP servers named ide must not be modified by the local command.
  it("refuses a name collision", async () => {
    const ws = createMockSocket("sess-1");
    adapter.attachWebSocket(ws);
    const result = adapter.editorStatus(true);
    const { request_id } = JSON.parse(ws.send.mock.calls.at(-1)[0]);
    adapter.handleRawMessage(JSON.stringify({ type: "control_response", response: {
      subtype: "success", request_id, response: {
        mcpServers: [{ name: "ide", status: "connected", config: { type: "stdio" } }],
      },
    } }));
    expect(await result).toBe("unavailable");
    expect(ws.send).toHaveBeenCalledTimes(1);
  });
});

// A transport replacement invalidates pending requests even if an old response arrives.
it("does not toggle a newly attached editor after session replacement", async () => {
  const ws = createMockSocket("sess-1");
  adapter.attachWebSocket(ws);
  const old = adapter.editorStatus(true);
  const { request_id } = JSON.parse(ws.send.mock.calls.at(-1)[0]);
  const next = createMockSocket("sess-1");
  adapter.attachWebSocket(next);
  adapter.handleRawMessage(JSON.stringify({ type: "control_response", response: {
    subtype: "success", request_id, response: {
      mcpServers: [{ name: "ide", status: "disabled", config: { type: "ws-ide" } }],
    },
  } }));
  await expect(old).rejects.toThrow();
  expect(next.send).not.toHaveBeenCalled();
});
