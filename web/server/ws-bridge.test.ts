import { vi } from "vitest";

// Stub Bun global for vitest (runs under Node, not Bun).
// Bun.hash is used for CLI message deduplication in ws-bridge.ts.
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

const mockExecSync = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execSync: mockExecSync }));
// Preserve the real crypto exports (writeAtomicJson, now used by
// SessionStore.saveSync per finding #3, needs randomBytes); only override
// randomUUID for deterministic ids. A bare `() => ({ randomUUID })` would
// make randomBytes undefined, silently failing every atomic write.
vi.mock("node:crypto", async (importActual) => ({
  ...(await importActual<typeof import("node:crypto")>()),
  randomUUID: () => "test-uuid",
}));

// Mock settings-manager to prevent AI validation from interfering with tests.
// Without this mock, the real settings file (~/.companion/settings.json) may have
// aiValidationEnabled: true, causing handleControlRequest to call validatePermission
// (an external API call) and auto-approve/deny permissions before they reach pendingPermissions.
vi.mock("./settings-manager.js", () => ({
  getSettings: () => ({
    aiValidationEnabled: false,
    aiValidationAutoApprove: false,
    aiValidationAutoDeny: false,
    anthropicApiKey: "",
  }),
  DEFAULT_ANTHROPIC_MODEL: "claude-sonnet-4-6",
}));

import { WsBridge, type SocketData } from "./ws-bridge.js";
import type { BrowserIncomingMessage } from "./session-types.js";
import { SessionStore } from "./session-store.js";
import { containerManager } from "./container-manager.js";
import { companionBus } from "./event-bus.js";
import { VerifiedModelStore, setVerifiedModelStore } from "./verified-models.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function createMockSocket(data: SocketData) {
  return {
    data,
    send: vi.fn(),
    close: vi.fn(),
    readyState: 1,
  } as any;
}

function makeCliSocket(sessionId: string) {
  return createMockSocket({ kind: "cli", sessionId });
}

function makeBrowserSocket(sessionId: string) {
  return createMockSocket({ kind: "browser", sessionId });
}

let bridge: WsBridge;
let tempDir: string;
let store: SessionStore;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "bridge-test-"));
  store = new SessionStore(tempDir);
  bridge = new WsBridge();
  bridge.setStore(store);
  mockExecSync.mockReset();
  companionBus.clear();
  // Suppress console output to prevent Vitest EnvironmentTeardownError.
  // ws-bridge.ts and session-store.ts log via console.log/warn/error;
  // when the Vitest worker tears down while a console relay RPC is still
  // in-flight, it causes "Closing rpc while onUserConsoleLog was pending".
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  // Cancel pending debounce timers from SessionStore before removing
  // the temp directory. Without this, debounced writes fire after rmSync
  // and produce console.error calls that race with Vitest worker teardown.
  store.dispose();
  rmSync(tempDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// Re-suppress console after the last test to prevent "Closing rpc while
// onUserConsoleLog was pending" during Vitest worker teardown.
afterAll(() => {
  const noop = () => {};
  console.log = noop;
  console.warn = noop;
  console.error = noop;
});

// ─── Helper: build a system.init NDJSON string ────────────────────────────────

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

// ─── Session management ──────────────────────────────────────────────────────

describe("Session management", () => {
  it("getOrCreateSession: creates new session with default state", () => {
    const session = bridge.getOrCreateSession("s1");
    expect(session.id).toBe("s1");
    expect(session.state.session_id).toBe("s1");
    expect(session.state.model).toBe("");
    expect(session.state.cwd).toBe("");
    expect(session.state.tools).toEqual([]);
    expect(session.state.permissionMode).toBe("default");
    expect(session.state.total_cost_usd).toBe(0);
    expect(session.state.num_turns).toBe(0);
    expect(session.state.context_used_percent).toBe(0);
    expect(session.state.is_compacting).toBe(false);
    expect(session.state.git_branch).toBe("");
    expect(session.state.is_worktree).toBe(false);
    expect(session.state.is_containerized).toBe(false);
    expect(session.state.repo_root).toBe("");
    expect(session.state.git_ahead).toBe(0);
    expect(session.state.git_behind).toBe(0);
    expect(session.backendAdapter).toBeNull();
    expect(session.browserSockets.size).toBe(0);
    expect(session.pendingPermissions.size).toBe(0);
    expect(session.messageHistory).toEqual([]);
    expect(session.pendingMessages).toEqual([]);
  });

  it("getOrCreateSession: returns existing session on second call", () => {
    const first = bridge.getOrCreateSession("s1");
    first.state.model = "modified";
    const second = bridge.getOrCreateSession("s1");
    expect(second).toBe(first);
    expect(second.state.model).toBe("modified");
  });

  it("getOrCreateSession: sets backendType when creating a new session", () => {
    const session = bridge.getOrCreateSession("s1", "codex");
    expect(session.backendType).toBe("codex");
    expect(session.state.backend_type).toBe("codex");
  });

  it("getOrCreateSession: does NOT overwrite backendType when called without explicit type", () => {
    // Simulate: attachCodexAdapter creates session as "codex"
    const session = bridge.getOrCreateSession("s1", "codex");
    expect(session.backendType).toBe("codex");
    expect(session.state.backend_type).toBe("codex");

    // Simulate: handleBrowserOpen calls getOrCreateSession without backendType
    const same = bridge.getOrCreateSession("s1");
    expect(same.backendType).toBe("codex");
    expect(same.state.backend_type).toBe("codex");
  });

  it("getOrCreateSession: overwrites backendType when explicitly provided on existing session", () => {
    const session = bridge.getOrCreateSession("s1");
    expect(session.backendType).toBe("claude");

    // Explicit override (e.g. attachCodexAdapter)
    bridge.getOrCreateSession("s1", "codex");
    expect(session.backendType).toBe("codex");
    expect(session.state.backend_type).toBe("codex");
  });

  it("getSession: returns undefined for unknown session", () => {
    expect(bridge.getSession("nonexistent")).toBeUndefined();
  });

  it("getAllSessions: returns all session states", () => {
    bridge.getOrCreateSession("s1");
    bridge.getOrCreateSession("s2");
    bridge.getOrCreateSession("s3");
    const all = bridge.getAllSessions();
    expect(all).toHaveLength(3);
    const ids = all.map((s) => s.session_id);
    expect(ids).toContain("s1");
    expect(ids).toContain("s2");
    expect(ids).toContain("s3");
  });

  it("isCliConnected: returns false without CLI socket", () => {
    bridge.getOrCreateSession("s1");
    expect(bridge.isCliConnected("s1")).toBe(false);
    expect(bridge.isCliConnected("nonexistent")).toBe(false);
  });

  it("removeSession: deletes from map and store", () => {
    bridge.getOrCreateSession("s1");
    const removeSpy = vi.spyOn(store, "remove");
    bridge.removeSession("s1");
    expect(bridge.getSession("s1")).toBeUndefined();
    expect(removeSpy).toHaveBeenCalledWith("s1");
  });

  // LLM auth task 13 (S3-AC4): a persisted usage-limit banner whose window
  // has reset is cleared when a browser opens the session — before its
  // session_init — and an orchestrator-side clear reaches every tab.
  it("browser open with a stale auto-resume banner → clear before session_init, broadcast to all tabs", () => {
    const stale: string[] = [];
    companionBus.on("session:auto-resume-stale", ({ sessionId, action }) => {
      stale.push(`${sessionId}:${action}`);
      bridge.setAutoResumeState(sessionId, null); // what the orchestrator does (via cancel → publish)
    });
    const other = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(other, "s1");
    bridge.setAutoResumeState("s1", { resetAt: Date.now() - 60_000, fireAt: Date.now() - 60_000, resetSource: "rate_limit_event", paused: true });
    other.send.mockClear();

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    expect(stale).toEqual(["s1:cancel"]); // paused → nothing will fire
    const init = JSON.parse(browser.send.mock.calls[0][0]);
    expect(init.type).toBe("session_init");
    expect(init.session.auto_resume).toBeNull();
    const toOther = other.send.mock.calls.map((c: unknown[]) => JSON.parse(c[0] as string));
    expect(toOther.some((m: { type: string; session?: { auto_resume?: unknown } }) => m.type === "session_update" && m.session?.auto_resume === null)).toBe(true);
  });

  // Observer STOP (checkpoint 199): visibility ends at the reset, not at fire
  // time; a pending resume is kept (`hide`), and an incoming message also
  // triggers the check.
  it("reset passed but the resume still pending → hide (not cancel); a message triggers it too", () => {
    const actions: string[] = [];
    companionBus.on("session:auto-resume-stale", ({ action }) => { actions.push(action); });
    bridge.handleBrowserOpen(makeBrowserSocket("s1"), "s1");
    bridge.setAutoResumeState("s1", { resetAt: Date.now() - 30_000, fireAt: Date.now() + 60_000, resetSource: "rate_limit_event" });
    bridge.handleBrowserOpen(makeBrowserSocket("s1"), "s1");
    expect(actions).toEqual(["hide"]);
    bridge.injectUserMessage("s1", "continue", "server:auto-resume");
    expect(actions).toEqual(["hide", "hide"]);
  });

  it("browser open with a live (future) banner leaves it alone", () => {
    const stale: string[] = [];
    companionBus.on("session:auto-resume-stale", ({ sessionId }) => { stale.push(sessionId); });
    bridge.handleBrowserOpen(makeBrowserSocket("s1"), "s1");
    bridge.setAutoResumeState("s1", { resetAt: Date.now() + 3_600_000, fireAt: Date.now() + 3_690_000, resetSource: "rate_limit_event" });
    bridge.handleBrowserOpen(makeBrowserSocket("s1"), "s1");
    expect(stale).toEqual([]);
  });

  it("closeSession: closes all sockets and removes session", () => {
    const cli = makeCliSocket("s1");
    const browser1 = makeBrowserSocket("s1");
    const browser2 = makeBrowserSocket("s1");

    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser1, "s1");
    bridge.handleBrowserOpen(browser2, "s1");

    bridge.closeSession("s1");

    expect(cli.close).toHaveBeenCalled();
    expect(browser1.close).toHaveBeenCalled();
    expect(browser2.close).toHaveBeenCalled();
    expect(bridge.getSession("s1")).toBeUndefined();
  });
});

// ─── prePopulateCommands ─────────────────────────────────────────────────────

describe("prePopulateCommands", () => {
  it("populates empty session state with commands and skills", () => {
    // When a session has no commands/skills yet, prePopulateCommands should
    // set them so the slash menu works before system.init arrives.
    bridge.prePopulateCommands("s1", ["commit", "review-pr"], ["my-skill"]);
    const session = bridge.getSession("s1")!;
    expect(session.state.slash_commands).toEqual(["commit", "review-pr"]);
    expect(session.state.skills).toEqual(["my-skill"]);
  });

  it("does not overwrite existing commands if already set", () => {
    // If system.init already arrived and set commands, prePopulateCommands
    // should not clobber them (guard against race condition).
    const session = bridge.getOrCreateSession("s1");
    session.state.slash_commands = ["existing-cmd"];
    session.state.skills = ["existing-skill"];

    bridge.prePopulateCommands("s1", ["new-cmd"], ["new-skill"]);

    expect(session.state.slash_commands).toEqual(["existing-cmd"]);
    expect(session.state.skills).toEqual(["existing-skill"]);
  });

  it("partially populates when only one field is empty", () => {
    // If commands are already set but skills are empty, only skills
    // should be populated.
    const session = bridge.getOrCreateSession("s1");
    session.state.slash_commands = ["existing-cmd"];
    session.state.skills = [];

    bridge.prePopulateCommands("s1", ["new-cmd"], ["new-skill"]);

    expect(session.state.slash_commands).toEqual(["existing-cmd"]);
    expect(session.state.skills).toEqual(["new-skill"]);
  });

  it("does nothing when provided arrays are empty", () => {
    // Empty discovery results should not replace the (also empty) defaults.
    bridge.prePopulateCommands("s1", [], []);
    const session = bridge.getSession("s1")!;
    expect(session.state.slash_commands).toEqual([]);
    expect(session.state.skills).toEqual([]);
  });

  it("pre-populated data appears in session_init broadcast to browsers", () => {
    // When a browser connects after prePopulateCommands, the session_init
    // message should include the pre-populated commands/skills.
    bridge.prePopulateCommands("s1", ["deploy"], ["prd"]);

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    // The session_init message sent to the browser should contain the pre-populated data
    expect(browser.send).toHaveBeenCalled();
    const sentData = JSON.parse(browser.send.mock.calls[0][0]);
    expect(sentData.type).toBe("session_init");
    expect(sentData.session.slash_commands).toEqual(["deploy"]);
    expect(sentData.session.skills).toEqual(["prd"]);
  });

  it("broadcasts session_init to already-connected browsers when state changes", () => {
    // If a browser is already connected when prePopulateCommands runs
    // (e.g. discovery resolved after browser connected), the browser should
    // receive a session_init with the updated commands/skills.
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.prePopulateCommands("s1", ["deploy"], ["prd"]);

    expect(browser.send).toHaveBeenCalledTimes(1);
    const sentData = JSON.parse(browser.send.mock.calls[0][0]);
    expect(sentData.type).toBe("session_init");
    expect(sentData.session.slash_commands).toEqual(["deploy"]);
    expect(sentData.session.skills).toEqual(["prd"]);
  });

  it("does not broadcast when no browsers are connected", () => {
    // When no browsers are subscribed, prePopulateCommands should not
    // attempt to broadcast (no-op beyond state mutation).
    bridge.prePopulateCommands("s1", ["deploy"], ["prd"]);
    const session = bridge.getSession("s1")!;
    // State should still be updated
    expect(session.state.slash_commands).toEqual(["deploy"]);
    expect(session.state.skills).toEqual(["prd"]);
    // No browser sockets to verify send wasn't called -- just ensure no throw
  });

  it("does not broadcast when state did not change", () => {
    // When provided arrays are empty, no state change occurs and no
    // broadcast should be sent even if browsers are connected.
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.prePopulateCommands("s1", [], []);

    expect(browser.send).not.toHaveBeenCalled();
  });

  it("system.init overwrites pre-populated data with authoritative list", async () => {
    // After prePopulateCommands, when CLI sends system.init, the CLI's
    // authoritative list should replace the pre-populated data.
    bridge.prePopulateCommands("s1", ["pre-cmd"], ["pre-skill"]);

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(
      cli,
      makeInitMsg({
        slash_commands: ["cli-cmd-1", "cli-cmd-2"],
        skills: ["cli-skill"],
      }),
    );

    const session = bridge.getSession("s1")!;
    expect(session.state.slash_commands).toEqual(["cli-cmd-1", "cli-cmd-2"]);
    expect(session.state.skills).toEqual(["cli-skill"]);
  });
});

// ─── CLI handlers ────────────────────────────────────────────────────────────

describe("CLI handlers", () => {
  it("handleCLIOpen: sets backendAdapter and broadcasts cli_connected", () => {
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    // Clear session_init send calls
    browser.send.mockClear();

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    const session = bridge.getSession("s1")!;
    expect(session.backendAdapter).not.toBeNull();
    expect(session.backendAdapter?.isConnected()).toBe(true);
    expect(bridge.isCliConnected("s1")).toBe(true);

    // Should have broadcast cli_connected
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls).toContainEqual(expect.objectContaining({ type: "cli_connected" }));
  });

  it("handleCLIOpen: flushes pending messages immediately", () => {
    // Per the SDK protocol, the first user message triggers system.init,
    // so queued messages must be flushed as soon as the CLI WebSocket connects
    // (not deferred until system.init, which would create a deadlock for
    // slow-starting sessions like Docker containers).
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "hello queued",
    }));

    // CLI not yet connected, message should be queued
    const session = bridge.getSession("s1")!;
    expect(session.pendingMessages.length).toBe(1);

    // Now connect CLI — messages should be flushed immediately
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // Pending should have been flushed
    expect(session.pendingMessages).toEqual([]);
    // The CLI socket should have received the queued message
    expect(cli.send).toHaveBeenCalled();
    const sentCalls = cli.send.mock.calls.map(([arg]: [string]) => arg);
    const userMsg = sentCalls.find((s: string) => s.includes('"type":"user"'));
    expect(userMsg).toBeDefined();
    const parsed = JSON.parse(userMsg!.trim());
    expect(parsed.type).toBe("user");
    expect(parsed.message.content).toBe("hello queued");
  });

  it("handleCLIMessage: system.init does not re-flush already-sent messages", async () => {
    // Messages are flushed on CLI connect, so by the time system.init
    // arrives the queue should already be empty.
    mockExecSync.mockImplementation(() => { throw new Error("not a git repo"); });

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "hello queued",
    }));

    const session = bridge.getSession("s1")!;
    expect(session.pendingMessages.length).toBe(1);

    // Connect CLI — messages flushed immediately
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    expect(session.pendingMessages).toEqual([]);
    const sendCountAfterOpen = cli.send.mock.calls.length;

    // Send system.init — no additional flush should happen
    await bridge.handleCLIMessage(cli, makeInitMsg());

    // Verify no additional user messages were sent after system.init
    const newCalls = cli.send.mock.calls.slice(sendCountAfterOpen);
    const userMsgAfterInit = newCalls.find(([arg]: [string]) => arg.includes('"type":"user"'));
    expect(userMsgAfterInit).toBeUndefined();
  });

  it("handleCLIMessage: parses NDJSON and routes system.init", async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    await bridge.handleCLIMessage(cli, makeInitMsg());

    const session = bridge.getSession("s1")!;
    expect(session.state.model).toBe("claude-sonnet-4-6");
    expect(session.state.cwd).toBe("/test");

    // Should broadcast session_init to browser
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const initCall = calls.find((c: any) => c.type === "session_init");
    expect(initCall).toBeDefined();
    expect(initCall.session.model).toBe("claude-sonnet-4-6");
  });

  it("handleCLIMessage: system.init fires onCLISessionIdReceived callback", async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const callback = vi.fn();
    companionBus.on("session:cli-id-received", ({ sessionId, cliSessionId }) => callback(sessionId, cliSessionId));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "cli-internal-id" }));

    expect(callback).toHaveBeenCalledWith("s1", "cli-internal-id");
  });

  it("handleCLIMessage: system.init preserves Companion session_id (does not overwrite with CLI internal ID)", async () => {
    // Regression test for duplicate sidebar entries bug.
    // The CLI sends its own internal session_id in the system.init message.
    // The bridge must NOT allow this to overwrite session.state.session_id
    // (which is the Companion's session ID used by the browser as a Map key).
    // If overwritten, the browser adds the session under the CLI's ID while
    // the sdkSessions poll uses the Companion's ID — creating two entries.
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    // CLI reports a different session_id than the Companion's "s1"
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "cli-internal-uuid-abc123" }));

    const session = bridge.getSession("s1")!;
    // session.state.session_id must remain the Companion's ID
    expect(session.state.session_id).toBe("s1");

    // The broadcast to the browser must also use the Companion's ID
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const initCall = calls.find((c: any) => c.type === "session_init");
    expect(initCall).toBeDefined();
    expect(initCall.session.session_id).toBe("s1");
  });

  it("handleCLIMessage: session_update preserves Companion session_id (does not overwrite with CLI internal ID)", async () => {
    // Regression test: after session_init lands, a subsequent session_update
    // from the adapter must NOT overwrite session.state.session_id with the
    // CLI's internal ID.  This mirrors the session_init regression test above.
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // First, send session_init to get the session into ready state
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "cli-internal-uuid-abc123" }));

    const session = bridge.getSession("s1")!;
    expect(session.state.session_id).toBe("s1"); // sanity check after init

    // Now simulate a session_update with a different session_id coming through
    // the adapter pipeline.  We invoke the adapter's browserMessageCb directly
    // because the Claude adapter does not natively emit session_update — this
    // path is exercised by the Codex adapter in production.
    const adapter = session.backendAdapter as any;
    adapter.browserMessageCb({
      type: "session_update",
      session: {
        session_id: "cli-internal-uuid-abc123",
        model: "claude-opus-4-6",
      },
    });

    // session.state.session_id must still be the Companion's ID
    expect(session.state.session_id).toBe("s1");
    // The model update should still have been applied
    expect(session.state.model).toBe("claude-opus-4-6");
  });

  // LLM auth follow-up: a classified turn failure is history-backed (like
  // guard_denied) so its card survives a page reload; a plain error is not.
  it("persists an error frame carrying turnFailure in the history (with a timestamp), not a plain error", async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());
    const session = bridge.getSession("s1")!;
    const adapter = session.backendAdapter as any;
    adapter.browserMessageCb({ type: "error", message: "plain failure" });
    adapter.browserMessageCb({
      type: "error",
      message: "Claude rejected the sign-in: 401",
      turnFailure: { kind: "auth_rejected", provider: "claude", providerMessage: "401", credentialsCompared: true },
    });
    const errors = session.messageHistory.filter((m: any) => m.type === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ turnFailure: { kind: "auth_rejected" } });
    expect(typeof (errors[0] as any).timestamp).toBe("number");
  });

  it("handleCLIMessage: session_update broadcasts merged state to connected browsers", async () => {
    // Codex sends session_update for runtime state changes after attach. The
    // browser must receive it or it can stay stuck in a stale disconnected UI.
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "cli-internal-uuid-abc123" }));
    browser.send.mockClear();

    const session = bridge.getSession("s1")!;
    const adapter = session.backendAdapter as any;
    adapter.browserMessageCb({
      type: "session_update",
      session: {
        session_id: "cli-internal-uuid-abc123",
        model: "claude-opus-4-6",
      },
    });

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const updateCall = calls.find((c: any) => c.type === "session_update");
    expect(updateCall).toBeDefined();
    expect(updateCall.session.session_id).toBe("s1");
    expect(updateCall.session.model).toBe("claude-opus-4-6");
  });

  it("handleCLIMessage: updates state from init (model, cwd, tools, permissionMode)", async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    await bridge.handleCLIMessage(cli, makeInitMsg({
      model: "claude-opus-4-5-20250929",
      cwd: "/workspace",
      tools: ["Bash", "Read", "Edit"],
      permissionMode: "bypassPermissions",
      claude_code_version: "2.0",
      mcp_servers: [{ name: "test-mcp", status: "connected" }],
      agents: ["agent1"],
      slash_commands: ["/commit"],
      skills: ["pdf"],
    }));

    const state = bridge.getSession("s1")!.state;
    expect(state.model).toBe("claude-opus-4-5-20250929");
    expect(state.cwd).toBe("/workspace");
    expect(state.tools).toEqual(["Bash", "Read", "Edit"]);
    expect(state.permissionMode).toBe("bypassPermissions");
    expect(state.claude_code_version).toBe("2.0");
    expect(state.mcp_servers).toEqual([{ name: "test-mcp", status: "connected" }]);
    expect(state.agents).toEqual(["agent1"]);
    expect(state.slash_commands).toEqual(["/commit"]);
    expect(state.skills).toEqual(["pdf"]);
  });

  it("handleCLIMessage: system.init preserves host cwd for containerized sessions", async () => {
    // markContainerized sets the host cwd and is_containerized before CLI connects
    bridge.markContainerized("s1", "/Users/stan/Dev/myproject");

    mockExecSync.mockImplementation(() => {
      throw new Error("container not tracked");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // CLI inside the container reports /workspace — should be ignored
    await bridge.handleCLIMessage(cli, makeInitMsg({ cwd: "/workspace" }));

    const state = bridge.getSession("s1")!.state;
    expect(state.cwd).toBe("/Users/stan/Dev/myproject");
    expect(state.is_containerized).toBe(true);
  });

  it("handleCLIMessage: a later init does not move the session cwd (agent `cd` drift)", async () => {
    // Claude Code keeps a Bash `cd` that stays inside the project and reports
    // it as `cwd` in the next turn's system.init. Taking it would move the
    // session into another sidebar project group (seen live: a Council
    // orchestrator jumped from "Future_Projects" to "specs"). The first init
    // pins the cwd; later ones must not change it.
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ cwd: "/root/Future_Projects" }));
    await bridge.handleCLIMessage(cli, makeInitMsg({ cwd: "/root/Future_Projects/stop-ves/specs" }));

    expect(bridge.getSession("s1")!.state.cwd).toBe("/root/Future_Projects");
  });

  it("repairDriftedCwds: resets a restored cwd that drifted below the launch cwd", () => {
    // Sessions persisted before the pin carry the drifted cwd on disk. On
    // startup it is reset to the launcher's cwd — but only when it is a
    // descendant of it; unrelated or containerized cwds are left alone.
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });
    bridge.getOrCreateSession("drifted").state.cwd = "/root/proj/sub/dir";
    bridge.getOrCreateSession("same").state.cwd = "/root/proj";
    bridge.getOrCreateSession("sibling").state.cwd = "/root/project-other";
    bridge.markContainerized("container", "/root/proj/host");

    const repaired = bridge.repairDriftedCwds([
      { sessionId: "drifted", cwd: "/root/proj/" },
      { sessionId: "same", cwd: "/root/proj" },
      { sessionId: "sibling", cwd: "/root/proj" },
      { sessionId: "container", cwd: "/root/proj", containerId: "c1" },
      { sessionId: "unknown", cwd: "/root/proj" },
    ]);

    expect(repaired).toBe(1);
    expect(bridge.getSession("drifted")!.state.cwd).toBe("/root/proj");
    expect(bridge.getSession("same")!.state.cwd).toBe("/root/proj");
    expect(bridge.getSession("sibling")!.state.cwd).toBe("/root/project-other");
    expect(bridge.getSession("container")!.state.cwd).toBe("/root/proj/host");
  });

  it("handleCLIMessage: keeps previous git info when container metadata is temporarily unavailable", async () => {
    const session = bridge.getOrCreateSession("s1");
    session.state.git_branch = "existing-branch";
    session.state.repo_root = "/workspace";
    session.state.git_ahead = 2;
    session.state.git_behind = 1;
    bridge.markContainerized("s1", "/Users/stan/Dev/myproject");

    mockExecSync.mockImplementation(() => {
      throw new Error("container not tracked");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ cwd: "/workspace" }));

    const state = bridge.getSession("s1")!.state;
    expect(state.git_branch).toBe("existing-branch");
    expect(state.repo_root).toBe("/workspace");
    expect(state.git_ahead).toBe(2);
    expect(state.git_behind).toBe(1);
  });

  it("handleCLIMessage: resolves git info from container for containerized sessions", async () => {
    bridge.markContainerized("s1", "/Users/stan/Dev/myproject");
    const getContainerSpy = vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "abc123def456",
      name: "companion-test",
      image: "aura-companion-sandbox:latest",
      portMappings: [],
      hostCwd: "/Users/stan/Dev/myproject",
      containerCwd: "/workspace",
      state: "running",
    });

    mockExecSync.mockImplementation((cmd: string) => {
      if (!cmd.startsWith("docker exec abc123def456 sh -lc ")) {
        throw new Error(`unexpected command: ${cmd}`);
      }
      if (cmd.includes("--abbrev-ref HEAD")) return "container-branch\n";
      if (cmd.includes("--git-dir")) return ".git\n";
      if (cmd.includes("--show-toplevel")) return "/workspace\n";
      if (cmd.includes("--left-right --count")) return "1\t3\n";
      throw new Error(`unknown git cmd: ${cmd}`);
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ cwd: "/workspace" }));

    const state = bridge.getSession("s1")!.state;
    expect(state.cwd).toBe("/Users/stan/Dev/myproject");
    expect(state.git_branch).toBe("container-branch");
    expect(state.repo_root).toBe("/Users/stan/Dev/myproject");
    expect(state.git_behind).toBe(1);
    expect(state.git_ahead).toBe(3);
    expect(getContainerSpy).toHaveBeenCalledWith("s1");
    getContainerSpy.mockRestore();
  });

  it("handleCLIMessage: maps nested container repo_root paths back to host paths", async () => {
    bridge.markContainerized("s1", "/Users/stan/Dev/myproject");
    const getContainerSpy = vi.spyOn(containerManager, "getContainer").mockReturnValue({
      containerId: "abc123def456",
      name: "companion-test",
      image: "aura-companion-sandbox:latest",
      portMappings: [],
      hostCwd: "/Users/stan/Dev/myproject",
      containerCwd: "/workspace",
      state: "running",
    });

    mockExecSync.mockImplementation((cmd: string) => {
      if (!cmd.startsWith("docker exec abc123def456 sh -lc ")) {
        throw new Error(`unexpected command: ${cmd}`);
      }
      if (cmd.includes("--abbrev-ref HEAD")) return "container-branch\n";
      if (cmd.includes("--git-dir")) return ".git\n";
      if (cmd.includes("--show-toplevel")) return "/workspace/packages/api\n";
      if (cmd.includes("--left-right --count")) return "0\t0\n";
      throw new Error(`unknown git cmd: ${cmd}`);
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ cwd: "/workspace" }));

    const state = bridge.getSession("s1")!.state;
    expect(state.repo_root).toBe("/Users/stan/Dev/myproject/packages/api");
    expect(getContainerSpy).toHaveBeenCalledWith("s1");
    getContainerSpy.mockRestore();
  });

  it("handleCLIMessage: system.init resolves git info via execSync", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "feat/test-branch\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("--left-right --count")) return "2\t5\n";
      throw new Error("unknown git cmd");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());

    const state = bridge.getSession("s1")!.state;
    expect(state.git_branch).toBe("feat/test-branch");
    expect(state.repo_root).toBe("/repo");
    expect(state.git_ahead).toBe(5);
    expect(state.git_behind).toBe(2);
  });

  it("handleCLIMessage: system.init resolves repo_root via --show-toplevel for standard repo", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "main\n";
      if (cmd.includes("--git-dir")) return ".git\n";
      if (cmd.includes("--show-toplevel")) return "/home/user/myproject\n";
      if (cmd.includes("--left-right --count")) return "0\t0\n";
      throw new Error("unknown git cmd");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ cwd: "/home/user/myproject" }));

    const state = bridge.getSession("s1")!.state;
    expect(state.repo_root).toBe("/home/user/myproject");
  });

  it("handleCLIMessage: system.status updates compacting and permissionMode", async () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    const statusMsg = JSON.stringify({
      type: "system",
      subtype: "status",
      status: "compacting",
      permissionMode: "plan",
      uuid: "uuid-2",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, statusMsg);

    const state = bridge.getSession("s1")!.state;
    expect(state.is_compacting).toBe(true);
    expect(state.permissionMode).toBe("plan");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls).toContainEqual(expect.objectContaining({ type: "status_change", status: "compacting" }));
  });

  it("handleCLIMessage: forwards compact_boundary as system_event and persists it", async () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "auto", pre_tokens: 4096 },
      uuid: "uuid-compact",
      session_id: "s1",
    }));

    const session = bridge.getSession("s1")!;
    expect(session.messageHistory).toHaveLength(1);
    expect(session.messageHistory[0]).toMatchObject({
      type: "system_event",
      event: {
        subtype: "compact_boundary",
      },
    });

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const forwarded = calls.find((c: any) => c.type === "system_event");
    expect(forwarded).toBeDefined();
    expect(forwarded.event.subtype).toBe("compact_boundary");
  });

  it("handleCLIMessage: forwards hook_progress as system_event without persisting history", async () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "system",
      subtype: "hook_progress",
      hook_id: "hk-1",
      hook_name: "lint",
      hook_event: "post_tool_use",
      stdout: "running",
      stderr: "",
      output: "running",
      uuid: "uuid-hook-progress",
      session_id: "s1",
    }));

    const session = bridge.getSession("s1")!;
    expect(session.messageHistory).toHaveLength(0);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const forwarded = calls.find((c: any) => c.type === "system_event");
    expect(forwarded).toBeDefined();
    expect(forwarded.event.subtype).toBe("hook_progress");
  });

  it("handleCLIClose: disconnects backendAdapter and broadcasts cli_disconnected", () => {
    vi.useFakeTimers();
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleCLIClose(cli);

    const session = bridge.getSession("s1")!;
    expect(session.backendAdapter?.isConnected()).toBe(false);
    expect(bridge.isCliConnected("s1")).toBe(false);

    // Advance past disconnect debounce (15s)
    vi.advanceTimersByTime(16_000);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls).toContainEqual(expect.objectContaining({ type: "cli_disconnected" }));
    vi.useRealTimers();
  });

  it("handleCLIClose: cancels pending permissions", async () => {
    vi.useFakeTimers();
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");

    // Simulate a pending permission request
    const controlReq = JSON.stringify({
      type: "control_request",
      request_id: "req-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "rm -rf /" },
        tool_use_id: "tu-1",
      },
    });
    await bridge.handleCLIMessage(cli, controlReq);
    browser.send.mockClear();

    bridge.handleCLIClose(cli);

    // Advance past disconnect debounce (15s)
    vi.advanceTimersByTime(16_000);

    const session = bridge.getSession("s1")!;
    expect(session.pendingPermissions.size).toBe(0);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const cancelMsg = calls.find((c: any) => c.type === "permission_cancelled");
    expect(cancelMsg).toBeDefined();
    expect(cancelMsg.request_id).toBe("req-1");
    vi.useRealTimers();
  });

  it("handleCLIClose: ignores stale socket close (new WS opened before old closed)", () => {
    const cli1 = makeCliSocket("s1");
    const cli2 = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");

    bridge.handleCLIOpen(cli1, "s1");
    bridge.handleBrowserOpen(browser, "s1");

    // CLI reconnects — new socket opens before old one closes
    bridge.handleCLIOpen(cli2, "s1");
    browser.send.mockClear();

    // Stale close event fires from cli1
    bridge.handleCLIClose(cli1);

    // backendAdapter should still be connected via cli2, not disconnected
    const session = bridge.getSession("s1")!;
    expect(session.backendAdapter).not.toBeNull();
    expect(session.backendAdapter?.isConnected()).toBe(true);
    expect(bridge.isCliConnected("s1")).toBe(true);

    // No cli_disconnected should be broadcast
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "cli_disconnected")).toBeUndefined();
  });

  it("handleCLIClose: debounces disconnect notification", () => {
    vi.useFakeTimers();
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");

    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleCLIClose(cli);

    // Immediately after close: no cli_disconnected broadcast yet
    const immediateCalls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(immediateCalls.find((c: any) => c.type === "cli_disconnected")).toBeUndefined();

    // After debounce period: cli_disconnected should be broadcast
    vi.advanceTimersByTime(16_000);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls).toContainEqual(expect.objectContaining({ type: "cli_disconnected" }));

    vi.useRealTimers();
  });

  it("handleCLIClose: debounce cancelled by reconnect", () => {
    vi.useFakeTimers();
    const cli1 = makeCliSocket("s1");
    const cli2 = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");

    bridge.handleCLIOpen(cli1, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    // CLI disconnects
    bridge.handleCLIClose(cli1);

    // CLI reconnects within debounce window
    vi.advanceTimersByTime(5_000);
    bridge.handleCLIOpen(cli2, "s1");
    browser.send.mockClear();

    // Debounce timer fires — should NOT broadcast disconnect
    vi.advanceTimersByTime(16_000);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "cli_disconnected")).toBeUndefined();
    expect(bridge.isCliConnected("s1")).toBe(true);

    vi.useRealTimers();
  });
});

// ─── Browser handlers ────────────────────────────────────────────────────────

describe("Browser handlers", () => {
  it("handleBrowserOpen: adds to set and sends session_init", () => {
    bridge.getOrCreateSession("s1");
    const browser = makeBrowserSocket("s1");

    bridge.handleBrowserOpen(browser, "s1");

    const session = bridge.getSession("s1")!;
    expect(session.browserSockets.has(browser)).toBe(true);

    expect(browser.send).toHaveBeenCalled();
    const firstMsg = JSON.parse(browser.send.mock.calls[0][0]);
    expect(firstMsg.type).toBe("session_init");
    expect(firstMsg.session.session_id).toBe("s1");
  });

  it("handleBrowserOpen: refreshes git branch before sending session snapshot", () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "feat/dynamic-branch\n";
      if (cmd.includes("--git-dir")) return ".git\n";
      if (cmd.includes("--show-toplevel")) return "/repo\n";
      if (cmd.includes("--left-right --count")) return "0\t0\n";
      throw new Error("unknown git cmd");
    });

    const session = bridge.getOrCreateSession("s1");
    session.state.cwd = "/repo";
    session.state.git_branch = "main";

    const gitInfoCb = vi.fn();
    companionBus.on("session:git-info-ready", ({ sessionId, cwd, branch }) => gitInfoCb(sessionId, cwd, branch));

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    const firstMsg = JSON.parse(browser.send.mock.calls[0][0]);
    expect(firstMsg.type).toBe("session_init");
    expect(firstMsg.session.git_branch).toBe("feat/dynamic-branch");
    expect(gitInfoCb).toHaveBeenCalledWith("s1", "/repo", "feat/dynamic-branch");
  });

  it("handleBrowserOpen: replays message history", async () => {
    // First populate some history
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    const assistantMsg = JSON.stringify({
      type: "assistant",
      message: {
        id: "msg-1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "Hello!" }],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      uuid: "uuid-2",
      session_id: "s1",
    });
    await bridge.handleCLIMessage(cli, assistantMsg);

    // Now connect a new browser
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const historyMsg = calls.find((c: any) => c.type === "message_history");
    expect(historyMsg).toBeDefined();
    expect(historyMsg.messages).toHaveLength(1);
    expect(historyMsg.messages[0].type).toBe("assistant");
  });

  it("handleBrowserOpen: sends pending permissions", async () => {
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // Create a pending permission
    const controlReq = JSON.stringify({
      type: "control_request",
      request_id: "req-1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Edit",
        input: { file_path: "/test.ts" },
        tool_use_id: "tu-1",
      },
    });
    await bridge.handleCLIMessage(cli, controlReq);

    // Now connect a browser
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const permMsg = calls.find((c: any) => c.type === "permission_request");
    expect(permMsg).toBeDefined();
    expect(permMsg.request.tool_name).toBe("Edit");
    expect(permMsg.request.request_id).toBe("req-1");
  });

  it("handleBrowserOpen: triggers relaunch callback when CLI is dead", () => {
    const relaunchCb = vi.fn();
    companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

    bridge.getOrCreateSession("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    expect(relaunchCb).toHaveBeenCalledWith("s1");

    // Also sends cli_disconnected
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const disconnectedMsg = calls.find((c: any) => c.type === "cli_disconnected");
    expect(disconnectedMsg).toBeDefined();
  });

  it("handleBrowserOpen: does NOT relaunch when Codex adapter is attached but still initializing", () => {
    const relaunchCb = vi.fn();
    companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

    const session = bridge.getOrCreateSession("s1", "codex");
    session.backendAdapter = { isConnected: () => false, send: () => false, disconnect: async () => {}, onBrowserMessage: () => {}, onSessionMeta: () => {}, onDisconnect: () => {} } as any;

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    expect(relaunchCb).not.toHaveBeenCalled();

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const disconnectedMsg = calls.find((c: any) => c.type === "cli_disconnected");
    expect(disconnectedMsg).toBeUndefined();
  });

  // RC-1 regression: after a stdio Claude process dies, `handleTransportClose`
  // nulls the transport but leaves the ClaudeAdapter object attached (and fires
  // no disconnect cb). The OLD `backendConnected = !!session.backendAdapter`
  // presence check read that corpse as alive, so a returning user never
  // triggered a relaunch — the "idle session won't come back" bug. The fix uses
  // LIVENESS (`isConnected()`) for Claude, so a present-but-dead adapter relaunches.
  it("handleBrowserOpen: RC-1 — relaunches when a Claude adapter is present but its transport is dead", () => {
    const relaunchCb = vi.fn();
    companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

    // Attach a REAL ClaudeAdapter via the CLI-open path (transport present →
    // isConnected() true), then simulate the process death.
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    const adapter = bridge.getSession("s1")!.backendAdapter as any;
    expect(adapter.isConnected()).toBe(true);
    adapter.handleTransportClose(); // transport → null; adapter object stays attached
    expect(adapter.isConnected()).toBe(false);

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    // Liveness-aware: the dead-but-present adapter is treated as disconnected.
    // EXACTLY ONE relaunch request (no duplicate emit from the same open).
    expect(relaunchCb).toHaveBeenCalledWith("s1");
    expect(relaunchCb).toHaveBeenCalledTimes(1);
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "cli_disconnected")).toBeDefined();
  });

  // RC-1 negative: an ARCHIVED session whose backend is dead must NOT relaunch
  // (the user closed it on purpose) and must NOT emit a spurious cli_disconnected
  // flap. The archived guard sits alongside the liveness check.
  it("handleBrowserOpen: does NOT relaunch an archived session even when the Claude adapter is dead", () => {
    const relaunchCb = vi.fn();
    companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    const adapter = bridge.getSession("s1")!.backendAdapter as any;
    adapter.handleTransportClose();
    bridge.getSession("s1")!.archived = true;

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    expect(relaunchCb).not.toHaveBeenCalled();
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "cli_disconnected")).toBeUndefined();
  });

  // Positive control for the RC-1 fix: a live (transport-attached) Claude adapter
  // must NOT be relaunched on browser-open — proving the liveness change didn't
  // regress into always-relaunching a healthy session (incl. the mid-init window,
  // where the transport is attached before `system.init`).
  it("handleBrowserOpen: does NOT relaunch when a Claude adapter is present and connected", () => {
    const relaunchCb = vi.fn();
    companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    expect((bridge.getSession("s1")!.backendAdapter as any).isConnected()).toBe(true);

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    expect(relaunchCb).not.toHaveBeenCalled();
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "cli_disconnected")).toBeUndefined();
  });

  // RC-1 legacy-WS regression guard (COMPANION_CLAUDE_TRANSPORT=ws). The liveness
  // change treats a transport-closed Claude adapter as dead — but WS legitimately
  // cycles its socket (~30s) and reconnects. handleCLIClose arms a 15s debounce;
  // while it is pending, handleBrowserOpen MUST defer (via !disconnectTimers.has)
  // and not emit its own relaunch. The single relaunch (if the CLI never returns)
  // comes from the existing debounce timer — exactly once, not doubled by the fix.
  it("handleBrowserOpen: RC-1 — legacy WS reconnect during the disconnect debounce does NOT double-emit relaunch", () => {
    vi.useFakeTimers();
    try {
      const relaunchCb = vi.fn();
      companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

      const cli = makeCliSocket("s1");
      bridge.handleCLIOpen(cli, "s1");
      bridge.handleCLIClose(cli); // arms 15s debounce; WS detached → isConnected() false
      expect((bridge.getSession("s1")!.backendAdapter as any).isConnected()).toBe(false);

      // Browser reconnects WHILE the debounce is pending → handleBrowserOpen defers.
      const browser = makeBrowserSocket("s1");
      bridge.handleBrowserOpen(browser, "s1");
      expect(relaunchCb).not.toHaveBeenCalled();

      // Debounce expires with no CLI recovery → the TIMER emits exactly one relaunch.
      vi.advanceTimersByTime(16_000);
      expect(relaunchCb).toHaveBeenCalledTimes(1);
      expect(relaunchCb).toHaveBeenCalledWith("s1");
    } finally {
      vi.useRealTimers();
    }
  });

  // RC-1 legacy-WS: if the CLI reconnects INSIDE the debounce window, neither the
  // browser-open path nor the timer relaunches (the timer's isConnected() recheck
  // short-circuits). Proves the fix doesn't turn a healthy WS cycle into a relaunch.
  it("handleBrowserOpen: RC-1 — legacy WS CLI recovery within the debounce yields NO relaunch", () => {
    vi.useFakeTimers();
    try {
      const relaunchCb = vi.fn();
      companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

      const cli = makeCliSocket("s1");
      bridge.handleCLIOpen(cli, "s1");
      bridge.handleCLIClose(cli); // arms debounce
      const browser = makeBrowserSocket("s1");
      bridge.handleBrowserOpen(browser, "s1"); // deferred, no emit
      // CLI reconnects within the window → transport re-attached, isConnected() true.
      const cli2 = makeCliSocket("s1");
      bridge.handleCLIOpen(cli2, "s1");
      vi.advanceTimersByTime(16_000); // timer sees isConnected() === true → returns
      expect(relaunchCb).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("handleBrowserClose: removes from set", () => {
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    expect(bridge.getSession("s1")!.browserSockets.has(browser)).toBe(true);

    bridge.handleBrowserClose(browser);
    expect(bridge.getSession("s1")!.browserSockets.has(browser)).toBe(false);
  });

  // PLAN Task 8 — replay/seq classification regression: when a council pair
  // enters reconnecting → active while the browser is disconnected, the
  // sequence number stream MUST preserve both frames (`group_reconnecting`
  // followed by the recycled `group_created` for "we're back"). Otherwise
  // a browser reconnecting with `lastSeqSeen` could see only the resolution
  // and end stuck in `reconnecting` forever, or only the start and end
  // stuck after recovery already happened. Both variants must be in the
  // same replayable class as existing `group_created` / `group_degraded`.
  it("session_subscribe: replays group_reconnecting and recycled group_created in order", () => {
    const cli = makeCliSocket("g_orch");
    bridge.handleCLIOpen(cli, "g_orch");
    const otherCli = makeCliSocket("g_obs");
    bridge.handleCLIOpen(otherCli, "g_obs");

    const browser = makeBrowserSocket("g_orch");
    bridge.handleBrowserOpen(browser, "g_orch");
    const seqBeforeDisconnect = bridge.getSession("g_orch")!.nextEventSeq;

    // Browser disconnects mid-cycle — frames during this window must be
    // buffered for replay.
    bridge.handleBrowserClose(browser);

    // Server emits `group_reconnecting` then the recycled `group_created`
    // ("we're back") via broadcastToGroup. The orchestrator's bus listener
    // does this in production; here we exercise the broadcast layer
    // directly to isolate the seq/replay classification.
    bridge.broadcastToGroup(["g_orch", "g_obs"], {
      type: "group_reconnecting",
      sessionGroupId: "grp_seq",
      survivingRole: "orchestrator",
      deadlineMs: Date.now() + 45_000,
    });
    bridge.broadcastToGroup(["g_orch", "g_obs"], {
      type: "group_created",
      sessionGroupId: "grp_seq",
      primarySessionId: "g_orch",
      observerSessionId: "g_obs",
      pairing: "claude+claude",
      // PR #68: status is now part of the wire variant — see session-types.ts.
      status: "active",
      wakeTimeoutMs: 90_000,
    });

    // Browser reconnects with `last_seq` equal to what it saw before the
    // disconnect — both frames should arrive in the event_replay payload,
    // in seq order.
    const reborn = makeBrowserSocket("g_orch");
    bridge.handleBrowserOpen(reborn, "g_orch");
    reborn.send.mockClear();
    bridge.handleBrowserMessage(reborn, JSON.stringify({
      type: "session_subscribe",
      last_seq: seqBeforeDisconnect - 1,
    }));

    const calls = reborn.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const replay = calls.find((c: any) => c.type === "event_replay");
    expect(replay).toBeDefined();
    const replayedTypes = replay.events.map((e: any) => e.message.type);
    // Both frames present, in order — the panel sees reconnecting first,
    // then group_created which flips status back to active.
    expect(replayedTypes).toContain("group_reconnecting");
    expect(replayedTypes).toContain("group_created");
    const recIdx = replayedTypes.indexOf("group_reconnecting");
    const createdIdx = replayedTypes.lastIndexOf("group_created");
    expect(recIdx).toBeLessThan(createdIdx);
    // Seq numbers strictly monotonic across the two frames.
    expect(replay.events[recIdx].seq).toBeLessThan(replay.events[createdIdx].seq);
  });

  // One stale tab must not invalidate replay for another tab after a crash.
  it("corrects an ahead-of-server cursor without changing the replay buffer", () => {
    bridge.handleCLIOpen(makeCliSocket("s1"), "s1");
    const stale = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(stale, "s1");
    stale.send.mockClear();
    bridge.handleBrowserMessage(stale, JSON.stringify({ type: "session_subscribe", last_seq: 99 }));
    const correction = JSON.parse(stale.send.mock.calls[0][0]);
    expect(correction).toMatchObject({ type: "session_phase", reset_seq: 2 });
    expect(correction.seq).toBeUndefined();
    const other = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(other, "s1");
    bridge.handleBrowserMessage(other, JSON.stringify({ type: "session_subscribe", last_seq: 1 }));
    expect(other.send.mock.calls.map(([raw]: [string]) => JSON.parse(raw))).toContainEqual(
      expect.objectContaining({ type: "event_replay", events: [expect.objectContaining({ seq: 2 })] }),
    );
  });

  it("session_subscribe: replays buffered sequenced events after last_seq", async () => {
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // Generate replayable events while no browser is connected.
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "a" } },
      parent_tool_use_id: null,
      uuid: "u1",
      session_id: "s1",
    }));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "b" } },
      parent_tool_use_id: null,
      uuid: "u2",
      session_id: "s1",
    }));

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    // Ask for replay after seq=2 (session_phase + cli_connected). Both stream events should replay.
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "session_subscribe",
      last_seq: 2,
    }));

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const replay = calls.find((c: any) => c.type === "event_replay");
    expect(replay).toBeDefined();
    expect(replay.events).toHaveLength(2);
    expect(replay.events[0].seq).toBe(3);
    expect(replay.events[0].message.type).toBe("stream_event");
    expect(replay.events[1].message.type).toBe("stream_event");
  });

  // A dropped browser can lose both the final reply and the send acknowledgement.
  // Replaying the subscription and the same client message must recover the reply
  // without dispatching another turn to the CLI.
  it("recovers a final assistant reply and deduplicates resend after a browser disconnect", async () => {
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    const first = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(first, "s1");
    cli.send.mockClear();
    const userMessage = JSON.stringify({ type: "user_message", content: "One turn", client_msg_id: "interrupted-turn" });
    bridge.handleBrowserMessage(first, userMessage);
    expect(cli.send).toHaveBeenCalledTimes(1);

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "stream_event", uuid: "delta-1", session_id: "s1", parent_tool_use_id: null,
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "partial" } },
    }));
    const lastSeen = bridge.getSession("s1")!.eventBuffer.at(-1)!.seq;
    bridge.handleBrowserClose(first);
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant", uuid: "final-1", session_id: "s1",
      message: { id: "final-reply", role: "assistant", model: "fixture", content: [{ type: "text", text: "complete reply" }] },
    }));

    const next = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(next, "s1");
    next.send.mockClear();
    bridge.handleBrowserMessage(next, JSON.stringify({ type: "session_subscribe", last_seq: lastSeen }));
    bridge.handleBrowserMessage(next, userMessage);

    const messages: BrowserIncomingMessage[] = next.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const replay = messages.find(message => message.type === "event_replay");
    const replies = replay?.events.flatMap(event => event.message.type === "assistant" ? [{ seq: event.seq, message: event.message.message }] : []) ?? [];
    expect(replies).toHaveLength(1);
    expect(replies[0].seq).toBeGreaterThan(lastSeen);
    expect(replies[0].message.content).toContainEqual({ type: "text", text: "complete reply" });
    expect(cli.send).toHaveBeenCalledTimes(1);
    expect(bridge.getSession("s1")!.messageHistory.filter(message => message.type === "user_message")).toHaveLength(1);
  });

  it("session_subscribe: sends full message_history on first subscribe even without a replay gap", async () => {
    // A brand-new browser tab starts with last_seq=0 and needs the persisted
    // message history, including user messages that are never sequenced in the
    // event buffer. Without this bootstrap payload, Codex sessions can reopen
    // without their first user prompt in chat.
    const session = bridge.getOrCreateSession("s1", "codex");
    session.messageHistory.push({
      type: "user_message",
      id: "user-1",
      content: "first prompt",
      timestamp: 1000,
    });
    session.messageHistory.push({
      type: "assistant",
      message: {
        id: "assistant-1",
        type: "message",
        role: "assistant",
        model: "gpt-5.4",
        content: [{ type: "text", text: "reply" }],
        stop_reason: "end_turn",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: null,
      timestamp: 2000,
    });
    session.eventBuffer.push({
      seq: 1,
      message: {
        type: "assistant",
        message: {
          id: "assistant-1",
          type: "message",
          role: "assistant",
          model: "gpt-5.4",
          content: [{ type: "text", text: "reply" }],
          stop_reason: "end_turn",
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
        parent_tool_use_id: null,
        timestamp: 2000,
      },
    });
    session.eventBuffer.push({
      seq: 2,
      message: {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "stream-only" },
        },
        parent_tool_use_id: null,
      },
    });
    session.nextEventSeq = 3;

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "session_subscribe",
      last_seq: 0,
    }));

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const historyMsg = calls.find((c: any) => c.type === "message_history");
    expect(historyMsg).toBeDefined();
    expect(historyMsg.messages).toHaveLength(2);
    expect(historyMsg.messages.some((m: any) => m.type === "user_message")).toBe(true);
    expect(historyMsg.messages.some((m: any) => m.type === "assistant")).toBe(true);

    const replayMsg = calls.find((c: any) => c.type === "event_replay");
    expect(replayMsg).toBeDefined();
    expect(replayMsg.events).toHaveLength(1);
    expect(replayMsg.events[0].message.type).toBe("stream_event");
  });

  it("session_subscribe: falls back to message_history when last_seq is older than buffer window", async () => {
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // Populate history so fallback payload has content.
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: {
        id: "hist-1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "from history" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      uuid: "hist-u1",
      session_id: "s1",
    }));

    // Generate several stream events, then trim the first one from in-memory buffer.
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "1" } },
      parent_tool_use_id: null,
      uuid: "se-u1",
      session_id: "s1",
    }));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "2" } },
      parent_tool_use_id: null,
      uuid: "se-u2",
      session_id: "s1",
    }));
    const session = bridge.getSession("s1")!;
    session.eventBuffer.shift();
    session.eventBuffer.shift(); // force earliest seq high enough to create a gap for last_seq=1

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "session_subscribe",
      last_seq: 1,
    }));

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const historyMsg = calls.find((c: any) => c.type === "message_history");
    expect(historyMsg).toBeDefined();
    expect(historyMsg.messages.some((m: any) => m.type === "assistant")).toBe(true);
    const replayMsg = calls.find((c: any) => c.type === "event_replay");
    expect(replayMsg).toBeDefined();
    expect(replayMsg.events.some((e: any) => e.message.type === "stream_event")).toBe(true);
  });

  it("session_subscribe: sends ground-truth status_change=idle after event_replay when last history is result", async () => {
    // When the CLI finished (result in messageHistory), the server should send
    // a status_change after event_replay so the browser clears stale "running" state.
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // Simulate a completed turn: assistant → result in history
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: {
        id: "a1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "hello" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      uuid: "u1",
      session_id: "s1",
    }));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      is_error: false,
      total_cost_usd: 0.01,
      num_turns: 1,
      session_id: "s1",
    }));

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "session_subscribe",
      last_seq: 0,
    }));

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    // Last message should be a status_change with idle
    const statusMsg = calls.filter((c: any) => c.type === "status_change");
    expect(statusMsg.length).toBeGreaterThanOrEqual(1);
    const lastStatus = statusMsg[statusMsg.length - 1];
    expect(lastStatus.status).toBe("idle");
  });

  it("session_subscribe: sends ground-truth status_change=running after event_replay when last history is assistant", async () => {
    // When the CLI is mid-turn (assistant in messageHistory but no result yet),
    // the ground-truth status should be "running".
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: {
        id: "a1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "working on it" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      uuid: "u1",
      session_id: "s1",
    }));

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "session_subscribe",
      last_seq: 0,
    }));

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const statusMsg = calls.filter((c: any) => c.type === "status_change");
    expect(statusMsg.length).toBeGreaterThanOrEqual(1);
    const lastStatus = statusMsg[statusMsg.length - 1];
    expect(lastStatus.status).toBe("running");
  });

  it("session_subscribe: sends status_change=idle in gap path when session completed", async () => {
    // Even when falling back to message_history + transient replay,
    // a trailing status_change should correct stale state.
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: {
        id: "a1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "done" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      uuid: "u1",
      session_id: "s1",
    }));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      is_error: false,
      total_cost_usd: 0.01,
      num_turns: 1,
      session_id: "s1",
    }));
    // Add a stream event and then force a gap by trimming the buffer
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "x" } },
      parent_tool_use_id: null,
      uuid: "se1",
      session_id: "s1",
    }));
    const session = bridge.getSession("s1")!;
    session.eventBuffer.shift(); // force a gap

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "session_subscribe",
      last_seq: 1,
    }));

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const statusMsg = calls.filter((c: any) => c.type === "status_change");
    expect(statusMsg.length).toBeGreaterThanOrEqual(1);
    expect(statusMsg[statusMsg.length - 1].status).toBe("idle");
  });

  it("session_ack: updates lastAckSeq for the session", () => {
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "session_ack",
      last_seq: 42,
    }));

    const session = bridge.getSession("s1")!;
    expect(session.lastAckSeq).toBe(42);
  });
});

// ─── CLI message routing ─────────────────────────────────────────────────────

describe("CLI message routing", () => {
  let cli: ReturnType<typeof makeCliSocket>;
  let browser: ReturnType<typeof makeBrowserSocket>;

  beforeEach(() => {
    cli = makeCliSocket("s1");
    browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();
  });

  it("assistant: stores in history and broadcasts", async () => {
    const msg = JSON.stringify({
      type: "assistant",
      message: {
        id: "msg-1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "Hello world!" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      uuid: "uuid-3",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const session = bridge.getSession("s1")!;
    expect(session.messageHistory).toHaveLength(1);
    expect(session.messageHistory[0].type).toBe("assistant");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const assistantBroadcast = calls.find((c: any) => c.type === "assistant");
    expect(assistantBroadcast).toBeDefined();
    expect(assistantBroadcast.message.content[0].text).toBe("Hello world!");
    expect(assistantBroadcast.parent_tool_use_id).toBeNull();
  });

  it("result: updates cost/turns/context% and stores + broadcasts", async () => {
    const msg = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Done!",
      duration_ms: 5000,
      duration_api_ms: 4000,
      num_turns: 3,
      total_cost_usd: 0.05,
      stop_reason: "end_turn",
      usage: { input_tokens: 500, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      total_lines_added: 42,
      total_lines_removed: 10,
      uuid: "uuid-4",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const state = bridge.getSession("s1")!.state;
    expect(state.total_cost_usd).toBe(0.05);
    expect(state.num_turns).toBe(3);
    expect(state.total_lines_added).toBe(42);
    expect(state.total_lines_removed).toBe(10);

    const session = bridge.getSession("s1")!;
    expect(session.messageHistory).toHaveLength(1);
    expect(session.messageHistory[0].type).toBe("result");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const resultBroadcast = calls.find((c: any) => c.type === "result");
    expect(resultBroadcast).toBeDefined();
    expect(resultBroadcast.data.total_cost_usd).toBe(0.05);
  });

  it("result: refreshes git branch and broadcasts session_update when branch changes", async () => {
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes("--abbrev-ref HEAD")) return "feat/new-branch\n";
      if (cmd.includes("--git-dir")) return ".git\n";
      if (cmd.includes("--show-toplevel")) return "/test\n";
      if (cmd.includes("--left-right --count")) return "0\t1\n";
      throw new Error("unknown git cmd");
    });

    const session = bridge.getSession("s1")!;
    session.state.cwd = "/test";
    session.state.git_branch = "main";

    const msg = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Done!",
      duration_ms: 5000,
      duration_api_ms: 4000,
      num_turns: 1,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-refresh-git",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const updateMsg = calls.find((c: any) => c.type === "session_update");
    expect(updateMsg).toBeDefined();
    expect(updateMsg.session.git_branch).toBe("feat/new-branch");
    expect(updateMsg.session.git_ahead).toBe(1);
    expect(bridge.getSession("s1")!.state.git_branch).toBe("feat/new-branch");
  });

  // ── context_used_percent: server mirrors the browser meter ───────────────
  // The server's persisted `context_used_percent` (seen by /api/sessions and a
  // reconnecting browser's session_init) must use the SAME formula as the
  // browser meter (#196, shared via context-occupancy.ts): numerator = the
  // main thread's latest per-turn occupancy (input + cache_read + cache_write),
  // denominator = the LARGEST contextWindow in the result's modelUsage. The old
  // server formula was (inputTokens + outputTokens) / window per modelUsage
  // entry, cache-blind and overwritten by whichever model came last.

  /** Main-thread (or subagent) assistant frame carrying a per-turn usage. */
  function assistantWithUsage(
    id: string,
    usage: Record<string, number>,
    parentToolUseId: string | null = null,
  ): string {
    return JSON.stringify({
      type: "assistant",
      message: {
        id,
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: {
          input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
          ...usage,
        },
      },
      parent_tool_use_id: parentToolUseId,
      uuid: `uuid-${id}`,
      session_id: "s1",
    });
  }

  /** Result frame whose modelUsage carries the given per-model entries. */
  function resultWithModelUsage(modelUsage: Record<string, Record<string, number>>): string {
    const full: Record<string, Record<string, number>> = {};
    for (const [model, partial] of Object.entries(modelUsage)) {
      full[model] = {
        inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
        contextWindow: 0, maxOutputTokens: 16384, costUSD: 0.01,
        ...partial,
      };
    }
    return JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 5000,
      duration_api_ms: 4000,
      num_turns: 1,
      total_cost_usd: 0.02,
      stop_reason: "end_turn",
      usage: { input_tokens: 500, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      modelUsage: full,
      uuid: "uuid-5",
      session_id: "s1",
    });
  }

  it("result: computes context_used_percent from the turn's occupancy over the declared window", async () => {
    // Per-turn occupancy 9_000 fresh + 1_000 cache-write = 10_000 of a 200k
    // window → 5%. Output tokens (2_000) are not resident and don't count.
    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-1", {
      input_tokens: 9000, output_tokens: 2000, cache_creation_input_tokens: 1000,
    }));
    await bridge.handleCLIMessage(cli, resultWithModelUsage({
      "claude-sonnet-4-6": { inputTokens: 8000, outputTokens: 2000, contextWindow: 200000 },
    }));

    expect(bridge.getSession("s1")!.state.context_used_percent).toBe(5);
  });

  it("result: counts cache-read tokens (a cache-heavy resumed session is NOT ~0%)", async () => {
    // The regression this fixes: a resumed session whose prompt is almost all
    // cache-read read ~0% under the old (inputTokens+outputTokens)/window.
    // 2_000 fresh + 158_000 cache-read = 160k of 200k → 80%.
    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-2", {
      input_tokens: 2000, cache_read_input_tokens: 158000,
    }));
    await bridge.handleCLIMessage(cli, resultWithModelUsage({
      // modelUsage counters are session-cumulative (cache-read here is many
      // times the window) — summing them would overshoot to 100%; they must
      // not feed the numerator.
      "claude-sonnet-4-6": {
        inputTokens: 2000, cacheReadInputTokens: 3_000_000, contextWindow: 200000,
      },
    }));

    expect(bridge.getSession("s1")!.state.context_used_percent).toBe(80);
  });

  it("result: uses the largest contextWindow regardless of modelUsage key order", async () => {
    // A small-window side model (title Haiku) listed LAST used to overwrite the
    // value with its own fraction. 300k of the main model's 1M window → 30%.
    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-3", {
      cache_read_input_tokens: 300000,
    }));
    await bridge.handleCLIMessage(cli, resultWithModelUsage({
      "claude-opus-4-8": { cacheReadInputTokens: 300000, contextWindow: 1_000_000 },
      "claude-haiku-4-5": { inputTokens: 190000, contextWindow: 200000 },
    }));

    expect(bridge.getSession("s1")!.state.context_used_percent).toBe(30);
  });

  it("result: ignores subagent and empty-usage assistant frames for the meter", async () => {
    // Main thread at 50k; then a Task subagent frame (its own, unrelated
    // context) and a synthetic all-zero frame arrive. Neither may move the
    // meter: 50k of 200k → 25%.
    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-4", { input_tokens: 50000 }));
    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-5", { input_tokens: 190000 }, "toolu_task_1"));
    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-6", {}));
    await bridge.handleCLIMessage(cli, resultWithModelUsage({
      "claude-sonnet-4-6": { contextWindow: 200000 },
    }));

    expect(bridge.getSession("s1")!.state.context_used_percent).toBe(25);
  });

  it("result: the meter drops after a /compact (per-turn, not cumulative)", async () => {
    // Turn 1 at 180k (90%), then a compacted turn at 20k → 10%. A cumulative
    // modelUsage-based formula could only ever climb.
    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-7", { cache_read_input_tokens: 180000 }));
    await bridge.handleCLIMessage(cli, resultWithModelUsage({ "claude-sonnet-4-6": { contextWindow: 200000 } }));
    expect(bridge.getSession("s1")!.state.context_used_percent).toBe(90);

    await bridge.handleCLIMessage(cli, assistantWithUsage("m-ctx-8", { input_tokens: 20000 }));
    await bridge.handleCLIMessage(cli, resultWithModelUsage({ "claude-sonnet-4-6": { contextWindow: 200000 } }));
    expect(bridge.getSession("s1")!.state.context_used_percent).toBe(10);
  });

  it("result: leaves context_used_percent untouched until an occupancy sample exists", async () => {
    // A result with a window but no prior main-thread usage must not clobber
    // the (possibly persisted) value with a bogus 0 or a cumulative figure.
    bridge.getSession("s1")!.state.context_used_percent = 42;
    await bridge.handleCLIMessage(cli, resultWithModelUsage({
      "claude-sonnet-4-6": { inputTokens: 8000, outputTokens: 2000, contextWindow: 200000 },
    }));

    expect(bridge.getSession("s1")!.state.context_used_percent).toBe(42);
  });

  it("stream_event: broadcasts without storing", async () => {
    const msg = JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
      parent_tool_use_id: null,
      uuid: "uuid-6",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const session = bridge.getSession("s1")!;
    expect(session.messageHistory).toHaveLength(0);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const streamEvent = calls.find((c: any) => c.type === "stream_event");
    expect(streamEvent).toBeDefined();
    expect(streamEvent.event.delta.text).toBe("hi");
    expect(streamEvent.parent_tool_use_id).toBeNull();
  });

  it("control_request (can_use_tool): adds to pending and broadcasts", async () => {
    const msg = JSON.stringify({
      type: "control_request",
      request_id: "req-42",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "ls -la" },
        description: "List files",
        tool_use_id: "tu-42",
        agent_id: "agent-1",
        permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" }],
      },
    });

    await bridge.handleCLIMessage(cli, msg);

    const session = bridge.getSession("s1")!;
    expect(session.pendingPermissions.size).toBe(1);
    const perm = session.pendingPermissions.get("req-42")!;
    expect(perm.tool_name).toBe("Bash");
    expect(perm.input).toEqual({ command: "ls -la" });
    expect(perm.description).toBe("List files");
    expect(perm.tool_use_id).toBe("tu-42");
    expect(perm.agent_id).toBe("agent-1");
    expect(perm.timestamp).toBeGreaterThan(0);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const permBroadcast = calls.find((c: any) => c.type === "permission_request");
    expect(permBroadcast).toBeDefined();
    expect(permBroadcast.request.request_id).toBe("req-42");
    expect(permBroadcast.request.tool_name).toBe("Bash");
  });

  it("tool_progress: broadcasts", async () => {
    const msg = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-10",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 3.5,
      uuid: "uuid-7",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const progressMsg = calls.find((c: any) => c.type === "tool_progress");
    expect(progressMsg).toBeDefined();
    expect(progressMsg.tool_use_id).toBe("tu-10");
    expect(progressMsg.tool_name).toBe("Bash");
    expect(progressMsg.elapsed_time_seconds).toBe(3.5);
  });

  it("tool_use_summary: broadcasts", async () => {
    const msg = JSON.stringify({
      type: "tool_use_summary",
      summary: "Ran bash command successfully",
      preceding_tool_use_ids: ["tu-10", "tu-11"],
      uuid: "uuid-8",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const summaryMsg = calls.find((c: any) => c.type === "tool_use_summary");
    expect(summaryMsg).toBeDefined();
    expect(summaryMsg.summary).toBe("Ran bash command successfully");
    expect(summaryMsg.tool_use_ids).toEqual(["tu-10", "tu-11"]);
  });

  it("keep_alive: silently consumed, no broadcast", async () => {
    const msg = JSON.stringify({ type: "keep_alive" });

    await bridge.handleCLIMessage(cli, msg);

    expect(browser.send).not.toHaveBeenCalled();
  });

  it("multi-line NDJSON: processes both lines", async () => {
    const line1 = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-a",
      tool_name: "Read",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-a",
      session_id: "s1",
    });
    const line2 = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-b",
      tool_name: "Edit",
      parent_tool_use_id: null,
      elapsed_time_seconds: 2,
      uuid: "uuid-b",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, line1 + "\n" + line2);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const progressMsgs = calls.filter((c: any) => c.type === "tool_progress");
    expect(progressMsgs).toHaveLength(2);
    expect(progressMsgs[0].tool_use_id).toBe("tu-a");
    expect(progressMsgs[1].tool_use_id).toBe("tu-b");
  });

  it("malformed JSON: skips gracefully without crashing", async () => {
    const validLine = JSON.stringify({ type: "keep_alive" });
    const raw = "not-valid-json\n" + validLine;

    // Should not throw (async — just await it directly)
    await bridge.handleCLIMessage(cli, raw);
    // Parse errors now surface as error messages to the browser,
    // but keep_alive is still silently consumed. Only the parse error
    // should reach the browser.
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const errorMsgs = calls.filter((c: any) => c.type === "error");
    expect(errorMsgs.length).toBe(1);
    expect(errorMsgs[0].message).toContain("parse_error");
    // No keep_alive should have been broadcast
    expect(calls.filter((c: any) => c.type === "keep_alive").length).toBe(0);
  });
});

// ─── Browser message routing ─────────────────────────────────────────────────

describe("Browser message routing", () => {
  let cli: ReturnType<typeof makeCliSocket>;
  let browser: ReturnType<typeof makeBrowserSocket>;

  beforeEach(() => {
    cli = makeCliSocket("s1");
    browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();
    browser.send.mockClear();
  });

  it("user_message: sends NDJSON to CLI and stores in history", () => {
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "What is 2+2?",
    }));

    // Should have sent NDJSON to CLI
    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("user");
    expect(sent.message.role).toBe("user");
    expect(sent.message.content).toBe("What is 2+2?");

    // Should store in history
    const session = bridge.getSession("s1")!;
    expect(session.messageHistory).toHaveLength(1);
    expect(session.messageHistory[0].type).toBe("user_message");
    if (session.messageHistory[0].type === "user_message") {
      expect(session.messageHistory[0].content).toBe("What is 2+2?");
    }
  });

  it("user_message: queues when CLI not connected", () => {
    // Close CLI
    bridge.handleCLIClose(cli);
    browser.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "queued message",
    }));

    // Messages are now queued as BrowserOutgoingMessage JSON (not NDJSON)
    // and converted to backend format when flushed via adapter.send()
    const session = bridge.getSession("s1")!;
    expect(session.pendingMessages).toHaveLength(1);
    const queued = JSON.parse(session.pendingMessages[0]);
    expect(queued.type).toBe("user_message");
    expect(queued.content).toBe("queued message");
  });

  it("user_message: re-queues when backend send fails despite adapter connected", () => {
    const session = bridge.getSession("s1")!;
    session.backendAdapter = {
      isConnected: () => true,
      send: () => false,
      disconnect: async () => {},
      onBrowserMessage: () => {},
      onSessionMeta: () => {},
      onDisconnect: () => {},
    } as any;

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "retry this",
    }));

    expect(session.pendingMessages).toHaveLength(1);
    const queued = JSON.parse(session.pendingMessages[0]);
    expect(queued.type).toBe("user_message");
    expect(queued.content).toBe("retry this");
  });

  it("sendObserverWakeFrame routes to adapter capability without Claude-only narrowing", () => {
    const browser = makeBrowserSocket("wake-s1");
    bridge.handleBrowserOpen(browser, "wake-s1");
    const session = bridge.getSession("wake-s1")!;
    const sendUserFrameFromServer = vi.fn(() => ({ kind: "sent" as const }));
    session.backendAdapter = {
      isConnected: () => true,
      send: () => true,
      disconnect: async () => {},
      onBrowserMessage: () => {},
      onSessionMeta: () => {},
      onDisconnect: () => {},
      sendUserFrameFromServer,
    } as any;

    const out = bridge.sendObserverWakeFrame("wake-s1", "wake payload");

    expect(out).toEqual({ kind: "sent" });
    expect(sendUserFrameFromServer).toHaveBeenCalledWith("wake payload");
  });

  it("flushes bridge-queued messages once backend becomes connected", () => {
    const browser = makeBrowserSocket("codex-s1");
    bridge.handleBrowserOpen(browser, "codex-s1");

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "hello queued before connect",
    }));

    const session = bridge.getSession("codex-s1")!;
    expect(session.pendingMessages).toHaveLength(1);

    let connected = false;
    const send = vi.fn((msg: any) => connected);
    const adapter = {
      isConnected: () => connected,
      send,
      disconnect: async () => {},
      onBrowserMessage: () => {},
      onSessionMeta: () => {},
      onDisconnect: () => {},
      onInitError: () => {},
    };

    bridge.attachBackendAdapter("codex-s1", adapter as any, "codex");

    // Initial attach flush is attempted but backend still disconnected,
    // so the queued message must remain pending.
    expect(send).toHaveBeenCalledTimes(1);
    expect(session.pendingMessages).toHaveLength(1);

    connected = true;
    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "mcp_get_status" }));

    // Queued user message flushes first, then current message is dispatched.
    expect(session.pendingMessages).toHaveLength(0);
    expect(send).toHaveBeenCalledTimes(3);
    const messageTypes = send.mock.calls.map(([msg]: [any]) => msg.type);
    expect(messageTypes).toEqual(["user_message", "user_message", "mcp_get_status"]);
  });

  it("flushes bridge-queued messages when codex session init marks the adapter connected", () => {
    const browser = makeBrowserSocket("codex-init-flush");
    bridge.handleBrowserOpen(browser, "codex-init-flush");

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "flush me after codex init",
    }));

    const session = bridge.getSession("codex-init-flush")!;
    expect(session.pendingMessages).toHaveLength(1);

    let onBrowserMessage: ((msg: any) => void) | undefined;
    let onSessionMeta: ((meta: any) => void) | undefined;
    const send = vi.fn(() => connected);
    let connected = false;
    const adapter = {
      isConnected: () => connected,
      send,
      disconnect: async () => {},
      onBrowserMessage: (cb: (msg: any) => void) => {
        onBrowserMessage = cb;
      },
      onSessionMeta: (cb: (meta: any) => void) => {
        onSessionMeta = cb;
      },
      onDisconnect: () => {},
      onInitError: () => {},
    };

    bridge.attachBackendAdapter("codex-init-flush", adapter as any, "codex");

    expect(send).toHaveBeenCalledTimes(1);
    expect(session.pendingMessages).toHaveLength(1);

    connected = true;
    onSessionMeta?.({
      cliSessionId: "thr-codex-init-flush",
      model: "gpt-5.4",
      cwd: "/test",
    });
    onBrowserMessage?.({
      type: "session_init",
      session: {
        session_id: "codex-init-flush",
        backend_type: "codex",
        model: "gpt-5.4",
        cwd: "/test",
        tools: [],
        permissionMode: "bypassPermissions",
        claude_code_version: "",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
    });

    expect(send).toHaveBeenCalledTimes(2);
    const flushedCall = (send.mock.calls as any[][])[1];
    const flushedArg = flushedCall?.[0];
    expect(flushedCall).toBeDefined();
    expect(flushedArg).toMatchObject({
      type: "user_message",
      content: "flush me after codex init",
    });
    expect(session.pendingMessages).toHaveLength(0);
  });

  it("preserves FIFO when queued flush is interrupted before sending current message", () => {
    const session = bridge.getSession("s1")!;
    session.pendingMessages.push(JSON.stringify({
      type: "user_message",
      content: "older queued",
    }));

    const send = vi.fn((msg: any) => {
      if (msg.type === "user_message" && msg.content === "older queued" && send.mock.calls.length === 1) {
        return false;
      }
      return true;
    });

    session.backendAdapter = {
      isConnected: () => true,
      send,
      disconnect: async () => {},
      onBrowserMessage: () => {},
      onSessionMeta: () => {},
      onDisconnect: () => {},
    } as any;

    // First dispatch tries to flush the older queued message, fails, and must
    // queue the current message instead of sending it out-of-order.
    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "mcp_get_status" }));

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ type: "user_message", content: "older queued" });
    expect(session.pendingMessages).toHaveLength(2);
    expect(JSON.parse(session.pendingMessages[0])).toMatchObject({ type: "user_message", content: "older queued" });
    expect(JSON.parse(session.pendingMessages[1])).toMatchObject({ type: "mcp_get_status" });
  });

  it("permission_response: does not re-queue when backend send fails", async () => {
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-no-requeue",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "echo hi" },
        tool_use_id: "tu-no-requeue",
      },
    }));

    const session = bridge.getSession("s1")!;
    const send = vi.fn(() => false);
    session.backendAdapter = {
      isConnected: () => true,
      send,
      disconnect: async () => {},
      onBrowserMessage: () => {},
      onSessionMeta: () => {},
      onDisconnect: () => {},
    } as any;

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "permission_response",
      request_id: "req-no-requeue",
      behavior: "allow",
    }));

    expect(send).toHaveBeenCalledTimes(1);
    expect(session.pendingPermissions.has("req-no-requeue")).toBe(false);
    expect(session.pendingMessages).toHaveLength(0);
  });

  it("user_message: deduplicates repeated client_msg_id", () => {
    const payload = {
      type: "user_message",
      content: "once only",
      client_msg_id: "client-msg-1",
    };

    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const session = bridge.getSession("s1")!;
    const userMessages = session.messageHistory.filter((m) => m.type === "user_message");
    expect(userMessages).toHaveLength(1);
  });

  it("user_message with images: builds content blocks", () => {
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "What's in this image?",
      images: [
        { media_type: "image/png", data: "base64data==" },
      ],
    }));

    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("user");
    expect(Array.isArray(sent.message.content)).toBe(true);
    expect(sent.message.content).toHaveLength(2);
    // First block should be the image
    expect(sent.message.content[0].type).toBe("image");
    expect(sent.message.content[0].source.type).toBe("base64");
    expect(sent.message.content[0].source.media_type).toBe("image/png");
    expect(sent.message.content[0].source.data).toBe("base64data==");
    // Second block should be the text
    expect(sent.message.content[1].type).toBe("text");
    expect(sent.message.content[1].text).toBe("What's in this image?");
  });

  it("permission_response allow: sends control_response to CLI", async () => {
    // First create a pending permission
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-allow",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "echo hi" },
        tool_use_id: "tu-allow",
      },
    }));
    cli.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "permission_response",
      request_id: "req-allow",
      behavior: "allow",
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_response");
    expect(sent.response.subtype).toBe("success");
    expect(sent.response.request_id).toBe("req-allow");
    expect(sent.response.response.behavior).toBe("allow");
    expect(sent.response.response.updatedInput).toEqual({ command: "echo hi" });

    // Should remove from pending
    const session = bridge.getSession("s1")!;
    expect(session.pendingPermissions.has("req-allow")).toBe(false);
  });

  it("permission_response deny: sends deny response to CLI", async () => {
    // Create a pending permission
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-deny",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "rm -rf /" },
        tool_use_id: "tu-deny",
      },
    }));
    cli.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "permission_response",
      request_id: "req-deny",
      behavior: "deny",
      message: "Too dangerous",
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_response");
    expect(sent.response.subtype).toBe("success");
    expect(sent.response.request_id).toBe("req-deny");
    expect(sent.response.response.behavior).toBe("deny");
    expect(sent.response.response.message).toBe("Too dangerous");

    // Should remove from pending
    const session = bridge.getSession("s1")!;
    expect(session.pendingPermissions.has("req-deny")).toBe(false);
  });

  it("permission_response: deduplicates repeated client_msg_id", async () => {
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-dedupe",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "echo hi" },
        tool_use_id: "tu-dedupe",
      },
    }));
    cli.send.mockClear();

    const payload = {
      type: "permission_response",
      request_id: "req-dedupe",
      behavior: "allow",
      client_msg_id: "perm-msg-1",
    };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const session = bridge.getSession("s1")!;
    expect(session.pendingPermissions.has("req-dedupe")).toBe(false);
  });

  it("interrupt: sends control_request with interrupt subtype to CLI", () => {
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "interrupt",
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request_id).toBe("test-uuid");
    expect(sent.request.subtype).toBe("interrupt");
  });

  it("interrupt: deduplicates repeated client_msg_id", () => {
    const payload = { type: "interrupt", client_msg_id: "ctrl-msg-1" };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));

    expect(cli.send).toHaveBeenCalledTimes(1);
  });

  it("set_model: sends control_request with set_model subtype to CLI", () => {
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "set_model",
      model: "claude-opus-4-5-20250929",
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request_id).toBe("test-uuid");
    expect(sent.request.subtype).toBe("set_model");
    expect(sent.request.model).toBe("claude-opus-4-5-20250929");
  });

  it("set_permission_mode: sends control_request with set_permission_mode subtype to CLI", () => {
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "set_permission_mode",
      mode: "bypassPermissions",
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request_id).toBe("test-uuid");
    expect(sent.request.subtype).toBe("set_permission_mode");
    expect(sent.request.mode).toBe("bypassPermissions");
  });

  it("set_model: deduplicates repeated client_msg_id", () => {
    const payload = {
      type: "set_model",
      model: "claude-opus-4-5-20250929",
      client_msg_id: "set-model-1",
    };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    expect(cli.send).toHaveBeenCalledTimes(1);
  });

  it("set_permission_mode: deduplicates repeated client_msg_id", () => {
    const payload = {
      type: "set_permission_mode",
      mode: "plan",
      client_msg_id: "set-mode-1",
    };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    expect(cli.send).toHaveBeenCalledTimes(1);
  });

  it("mcp_toggle: deduplicates repeated client_msg_id", () => {
    const payload = {
      type: "mcp_toggle",
      serverName: "my-mcp",
      enabled: true,
      client_msg_id: "mcp-msg-1",
    };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));

    // 1 send for mcp_toggle control_request + delayed status refresh timer not run in this assertion window.
    expect(cli.send).toHaveBeenCalledTimes(1);
  });

  it("mcp_get_status: deduplicates repeated client_msg_id", () => {
    const payload = {
      type: "mcp_get_status",
      client_msg_id: "mcp-status-1",
    };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    expect(cli.send).toHaveBeenCalledTimes(1);
  });

  it("mcp_reconnect: deduplicates repeated client_msg_id", () => {
    const payload = {
      type: "mcp_reconnect",
      serverName: "my-mcp",
      client_msg_id: "mcp-reconnect-1",
    };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    expect(cli.send).toHaveBeenCalledTimes(1);
  });

  it("mcp_set_servers: deduplicates repeated client_msg_id", () => {
    const payload = {
      type: "mcp_set_servers",
      servers: {
        "server-a": {
          type: "stdio",
          command: "node",
          args: ["server.js"],
        },
      },
      client_msg_id: "mcp-set-servers-1",
    };
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    bridge.handleBrowserMessage(browser, JSON.stringify(payload));
    expect(cli.send).toHaveBeenCalledTimes(1);
  });

  // ─── Council Mode: observer-guard + EC-9 telemetry for set_permission_mode ─
  // These tests anchor the EC-1 server mirror. Without the gate at
  // routeBrowserMessage, a buggy/hostile client holding a valid token and
  // an observer sessionId could mutate the observer's permissionMode at
  // runtime — breaking the spawn-only enforcement promise.
  // Per EC-22: typed log emit paths require behavioural assertions, not
  // just typecheck.

  describe("set_permission_mode observer-guard + telemetry", () => {
    it("rejects set_permission_mode targeted at an observer session — no adapter forward + structured WARN", async () => {
      // Spy log.warn so we can inspect the structured payload shape.
      const logModule = await import("./logger.js");
      const warnSpy = vi.spyOn(logModule.log, "warn");
      const session = bridge.getSession("s1")!;
      session.state.sessionGroupId = "grp-1";
      session.state.sessionGroupRole = "observer";
      cli.send.mockClear();

      bridge.handleBrowserMessage(browser, JSON.stringify({
        type: "set_permission_mode",
        mode: "plan",
      }));

      // Adapter MUST NOT be forwarded the frame — observer perm-mode is
      // spawn-locked per EC-1.
      expect(cli.send).not.toHaveBeenCalled();
      // Structured WARN fired with the expected event + context fields.
      expect(warnSpy).toHaveBeenCalledWith(
        "ws-bridge",
        expect.stringContaining("observer"),
        expect.objectContaining({
          event: "composer.permission-mode.observer-rejected",
          sessionId: "s1",
          sessionGroupId: "grp-1",
          sessionGroupRole: "observer",
          to: "plan",
        }),
      );
      warnSpy.mockRestore();
    });

    it("rejects set_permission_mode when sessionGroupId is present but role probe is null (EC-17 fail-closed)", async () => {
      // Corrupted council session: id known but role somehow lost. Must
      // reject to preserve EC-1 — silent allow would mutate a possibly-
      // observer session whose role we cannot prove.
      const logModule = await import("./logger.js");
      const warnSpy = vi.spyOn(logModule.log, "warn");
      const session = bridge.getSession("s1")!;
      session.state.sessionGroupId = "grp-corrupt";
      session.state.sessionGroupRole = undefined;
      cli.send.mockClear();

      bridge.handleBrowserMessage(browser, JSON.stringify({
        type: "set_permission_mode",
        mode: "plan",
      }));

      expect(cli.send).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        "ws-bridge",
        expect.stringContaining("role probe null"),
        expect.objectContaining({
          event: "composer.permission-mode.role-probe-null",
          sessionId: "s1",
          sessionGroupId: "grp-corrupt",
        }),
      );
      warnSpy.mockRestore();
    });

    it("forwards set_permission_mode for orchestrator sessions and emits INFO telemetry", async () => {
      const logModule = await import("./logger.js");
      const infoSpy = vi.spyOn(logModule.log, "info");
      const session = bridge.getSession("s1")!;
      session.state.sessionGroupId = "grp-2";
      session.state.sessionGroupRole = "orchestrator";
      // Pre-set the "from" mode so we can assert the snapshot semantics.
      session.state.permissionMode = "acceptEdits";
      cli.send.mockClear();

      bridge.handleBrowserMessage(browser, JSON.stringify({
        type: "set_permission_mode",
        mode: "plan",
      }));

      // Adapter IS forwarded the frame (existing CLI delivery path).
      expect(cli.send).toHaveBeenCalledTimes(1);
      // EC-9 structured INFO log fired with from/to snapshot and role.
      expect(infoSpy).toHaveBeenCalledWith(
        "ws-bridge",
        expect.stringContaining("permission-mode toggled"),
        expect.objectContaining({
          event: "composer.permission-mode.toggled",
          sessionId: "s1",
          sessionGroupId: "grp-2",
          sessionGroupRole: "orchestrator",
          from: "acceptEdits",
          to: "plan",
        }),
      );
      infoSpy.mockRestore();
    });

    it("forwards set_permission_mode for solo (non-council) sessions — undefined role does NOT collapse to observer", async () => {
      // Negative-control on the strict-equality gate. The vast majority of
      // sessions are non-council and must keep their toggle.
      const logModule = await import("./logger.js");
      const infoSpy = vi.spyOn(logModule.log, "info");
      const session = bridge.getSession("s1")!;
      // sessionGroupId + sessionGroupRole left undefined (the default).
      session.state.permissionMode = "default";
      cli.send.mockClear();

      bridge.handleBrowserMessage(browser, JSON.stringify({
        type: "set_permission_mode",
        mode: "plan",
      }));

      expect(cli.send).toHaveBeenCalledTimes(1);
      expect(infoSpy).toHaveBeenCalledWith(
        "ws-bridge",
        expect.any(String),
        expect.objectContaining({
          event: "composer.permission-mode.toggled",
          sessionId: "s1",
          sessionGroupId: undefined,
          sessionGroupRole: undefined,
          from: "default",
          to: "plan",
        }),
      );
      infoSpy.mockRestore();
    });
  });
});

// ─── Persistence ─────────────────────────────────────────────────────────────

describe("Persistence", () => {
  it("restoreFromDisk: loads sessions from store", () => {
    // Save a session directly to the store
    store.saveSync({
      id: "persisted-1",
      state: {
        session_id: "persisted-1",
        model: "claude-sonnet-4-6",
        cwd: "/saved",
        tools: ["Bash"],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0.1,
        num_turns: 5,
        context_used_percent: 15,
        is_compacting: false,
        git_branch: "main",
        is_worktree: false,
        is_containerized: false,
        repo_root: "/saved",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [
        { type: "user_message", content: "Hello", timestamp: 1000 },
      ],
      pendingMessages: [],
      pendingPermissions: [],
      processedClientMessageIds: ["restored-client-1"],
    });

    const count = bridge.restoreFromDisk();
    expect(count).toBe(1);

    const session = bridge.getSession("persisted-1");
    expect(session).toBeDefined();
    expect(session!.state.model).toBe("claude-sonnet-4-6");
    expect(session!.state.cwd).toBe("/saved");
    expect(session!.state.total_cost_usd).toBe(0.1);
    expect(session!.messageHistory).toHaveLength(1);
    expect(session!.backendAdapter).toBeNull();
    expect(session!.browserSockets.size).toBe(0);
    expect(session!.processedClientMessageIdSet.has("restored-client-1")).toBe(true);
  });

  // Council review B3: only the in-memory renewal tracker closes
  // "reconnecting"; after a restart nothing would, and the notice stuck.
  it("restoreFromDisk: clears a stale 'reconnecting' credential renewal, keeps final states", () => {
    const base = {
      model: "m", cwd: "/saved", tools: [], permissionMode: "default", claude_code_version: "1.0",
      mcp_servers: [], agents: [], slash_commands: [], skills: [], total_cost_usd: 0, num_turns: 0,
      context_used_percent: 0, is_compacting: false, git_branch: "", is_worktree: false,
      is_containerized: false, repo_root: "", git_ahead: 0, git_behind: 0,
      total_lines_added: 0, total_lines_removed: 0,
    };
    const rec = (id: string, state: "reconnecting" | "renewed") => ({
      id,
      state: { ...base, session_id: id, credential_renewal: { provider: "claude" as const, promotedAt: 1, state } },
      messageHistory: [], pendingMessages: [], pendingPermissions: [],
    });
    store.saveSync(rec("stuck", "reconnecting") as never);
    store.saveSync(rec("done", "renewed") as never);

    bridge.restoreFromDisk();

    expect(bridge.getSession("stuck")!.state.credential_renewal).toBeNull();
    expect(bridge.getSession("done")!.state.credential_renewal?.state).toBe("renewed");
  });

  it("restoreFromDisk: skips malformed records (missing id or state)", () => {
    // AURA-LOCAL: defence-in-depth guard. SessionStore.loadAll() is the producer-side
    // filter for *.runtime.json sister files; this test exercises the consumer-side
    // hard-reject for anything that still slips through (e.g., a future sister-file
    // class added without updating loadAll, or a malformed write). Fail-closed —
    // skip the record rather than synthesising sentinel identity that the launcher
    // half cannot rejoin.
    store.saveSync({
      id: "good",
      state: {
        session_id: "good",
        model: "claude-sonnet-4-6",
        cwd: "/saved",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [],
    });
    // Drop a plain `.json` file (passes loadAll filter — not a launcher/runtime sister)
    // but missing both `id` and `state`. The guard must reject without crashing.
    writeFileSync(
      join(tempDir, "malformed.json"),
      JSON.stringify({ schemaVersion: 1, foo: "bar" }),
      "utf-8",
    );

    const count = bridge.restoreFromDisk();
    expect(count).toBe(1);
    expect(bridge.getSession("good")).toBeDefined();
  });

  it("restoreFromDisk: does not overwrite live sessions", () => {
    // Create a live session first
    const liveSession = bridge.getOrCreateSession("live-1");
    liveSession.state.model = "live-model";

    // Save a different version to disk
    store.saveSync({
      id: "live-1",
      state: {
        session_id: "live-1",
        model: "disk-model",
        cwd: "/disk",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [],
    });

    const count = bridge.restoreFromDisk();
    expect(count).toBe(0);

    // Should still have the live model
    const session = bridge.getSession("live-1")!;
    expect(session.state.model).toBe("live-model");
  });

  it("persistSession: called after state changes (via store.save)", async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error("not a git repo");
    });

    const saveSpy = vi.spyOn(store, "save");

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    // system.init should trigger persist
    await bridge.handleCLIMessage(cli, makeInitMsg());
    expect(saveSpy).toHaveBeenCalled();

    const lastCall = saveSpy.mock.calls[saveSpy.mock.calls.length - 1][0];
    expect(lastCall.id).toBe("s1");
    expect(lastCall.state.model).toBe("claude-sonnet-4-6");

    saveSpy.mockClear();

    // assistant message should trigger persist
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: {
        id: "msg-1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "Test" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      uuid: "uuid-p1",
      session_id: "s1",
    }));
    expect(saveSpy).toHaveBeenCalled();

    saveSpy.mockClear();

    // result message should trigger persist
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 1000,
      duration_api_ms: 800,
      num_turns: 1,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-p2",
      session_id: "s1",
    }));
    expect(saveSpy).toHaveBeenCalled();

    saveSpy.mockClear();

    // control_request (can_use_tool) should trigger persist
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-persist",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "echo test" },
        tool_use_id: "tu-persist",
      },
    }));
    expect(saveSpy).toHaveBeenCalled();

    saveSpy.mockClear();

    // user message from browser should trigger persist
    const browserWs = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browserWs, "s1");
    bridge.handleBrowserMessage(browserWs, JSON.stringify({
      type: "user_message",
      content: "test persist",
    }));
    expect(saveSpy).toHaveBeenCalled();
  });
});

// ─── Archived session memory eviction ─────────────────────────────────────────

describe("Archived session memory eviction", () => {
  // Memory leak fix: archived sessions remained in the in-memory `sessions`
  // Map carrying full messageHistory (capped at MESSAGE_HISTORY_LIMIT=2000)
  // and eventBuffer (capped at EVENT_BUFFER_LIMIT=600). On a long-uptime
  // host this dominated the bun parent's RSS — observed 75,921 totalHistory
  // across ~38 sessions where active should have been ≤ 10×2000 = 20,000.
  //
  // Fix: on archive (and on restore-from-disk for already-archived rows),
  // trim the in-memory copy to ARCHIVED_HISTORY_RETENTION=100 and clear
  // eventBuffer. On-disk state is preserved; raw protocol recordings remain
  // the durable source of truth for deep history.

  function makeAssistantHistoryEntry(idx: number) {
    return {
      type: "assistant" as const,
      message: {
        id: `m${idx}`,
        type: "message",
        role: "assistant",
        model: "claude",
        content: [],
        stop_reason: "end_turn",
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null,
      timestamp: 1000 + idx,
    };
  }

  function makeDefaultStateBlob(id: string, numTurns = 0) {
    return {
      session_id: id,
      model: "claude-sonnet-4-6",
      cwd: "/saved",
      tools: [],
      permissionMode: "default" as const,
      claude_code_version: "1.0",
      mcp_servers: [],
      agents: [],
      slash_commands: [],
      skills: [],
      total_cost_usd: 0,
      num_turns: numTurns,
      context_used_percent: 0,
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
  }

  it("trimArchivedSessionMemory: trims a live in-memory session's history and clears eventBuffer", () => {
    const session = bridge.getOrCreateSession("s1");
    for (let i = 0; i < 500; i++) {
      session.messageHistory.push(makeAssistantHistoryEntry(i) as any);
    }
    session.eventBuffer = [
      { seq: 1, message: { type: "cli_connected" } } as any,
      { seq: 2, message: { type: "cli_disconnected" } } as any,
    ];

    bridge.trimArchivedSessionMemory("s1");

    expect(session.messageHistory).toHaveLength(100);
    // Retained slice is the most-recent tail.
    expect((session.messageHistory[0] as any).message.id).toBe("m400");
    expect((session.messageHistory[99] as any).message.id).toBe("m499");
    expect(session.eventBuffer).toEqual([]);
  });

  it("trimArchivedSessionMemory: no-op when session id is unknown", () => {
    // Should not throw on missing session.
    expect(() => bridge.trimArchivedSessionMemory("nonexistent")).not.toThrow();
  });

  it("trimArchivedSessionMemory: no-op when history is already under retention", () => {
    const session = bridge.getOrCreateSession("s2");
    for (let i = 0; i < 50; i++) {
      session.messageHistory.push(makeAssistantHistoryEntry(i) as any);
    }

    bridge.trimArchivedSessionMemory("s2");

    expect(session.messageHistory).toHaveLength(50);
    expect((session.messageHistory[0] as any).message.id).toBe("m0");
  });

  it("restoreFromDisk: trims archived sessions on load (active sessions unaffected)", () => {
    // An archived session persisted with a deep history.
    const archivedHistory = [];
    for (let i = 0; i < 500; i++) archivedHistory.push(makeAssistantHistoryEntry(i));
    store.saveSync({
      id: "archived-deep",
      state: makeDefaultStateBlob("archived-deep", 5),
      messageHistory: archivedHistory as any,
      pendingMessages: [],
      pendingPermissions: [],
      eventBuffer: [
        { seq: 1, message: { type: "cli_connected" } } as any,
      ],
      archived: true,
    });

    // An active session persisted with the same depth — must remain intact.
    const activeHistory = [];
    for (let i = 0; i < 500; i++) activeHistory.push(makeAssistantHistoryEntry(i));
    store.saveSync({
      id: "active-deep",
      state: makeDefaultStateBlob("active-deep", 5),
      messageHistory: activeHistory as any,
      pendingMessages: [],
      pendingPermissions: [],
      eventBuffer: [
        { seq: 1, message: { type: "cli_connected" } } as any,
      ],
      archived: false,
    });

    const count = bridge.restoreFromDisk();
    expect(count).toBe(2);

    const archived = bridge.getSession("archived-deep")!;
    expect(archived.messageHistory).toHaveLength(100);
    expect((archived.messageHistory[0] as any).message.id).toBe("m400");
    expect(archived.eventBuffer).toEqual([]);

    const active = bridge.getSession("active-deep")!;
    expect(active.messageHistory).toHaveLength(500);
    expect(active.eventBuffer).toHaveLength(1);
  });
});

// ─── auth_status message routing ──────────────────────────────────────────────

describe("auth_status message routing", () => {
  let cli: ReturnType<typeof makeCliSocket>;
  let browser: ReturnType<typeof makeBrowserSocket>;

  beforeEach(() => {
    cli = makeCliSocket("s1");
    browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();
  });

  it("broadcasts auth_status with isAuthenticating: true", async () => {
    const msg = JSON.stringify({
      type: "auth_status",
      isAuthenticating: true,
      output: ["Waiting for authentication..."],
      uuid: "uuid-auth-1",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const authMsg = calls.find((c: any) => c.type === "auth_status");
    expect(authMsg).toBeDefined();
    expect(authMsg.isAuthenticating).toBe(true);
    expect(authMsg.output).toEqual(["Waiting for authentication..."]);
    expect(authMsg.error).toBeUndefined();
  });

  it("broadcasts auth_status with isAuthenticating: false", async () => {
    const msg = JSON.stringify({
      type: "auth_status",
      isAuthenticating: false,
      output: ["Authentication complete"],
      uuid: "uuid-auth-2",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const authMsg = calls.find((c: any) => c.type === "auth_status");
    expect(authMsg).toBeDefined();
    expect(authMsg.isAuthenticating).toBe(false);
    expect(authMsg.output).toEqual(["Authentication complete"]);
  });

  it("broadcasts auth_status with error field", async () => {
    const msg = JSON.stringify({
      type: "auth_status",
      isAuthenticating: false,
      output: ["Failed to authenticate"],
      error: "Token expired",
      uuid: "uuid-auth-3",
      session_id: "s1",
    });

    await bridge.handleCLIMessage(cli, msg);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const authMsg = calls.find((c: any) => c.type === "auth_status");
    expect(authMsg).toBeDefined();
    expect(authMsg.isAuthenticating).toBe(false);
    expect(authMsg.error).toBe("Token expired");
    expect(authMsg.output).toEqual(["Failed to authenticate"]);
  });
});

// ─── permission_response with updated_permissions ─────────────────────────────

describe("permission_response with updated_permissions", () => {
  let cli: ReturnType<typeof makeCliSocket>;
  let browser: ReturnType<typeof makeBrowserSocket>;

  beforeEach(() => {
    cli = makeCliSocket("s1");
    browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();
    browser.send.mockClear();
  });

  it("allow with updated_permissions forwards updatedPermissions in control_response", async () => {
    // Create pending permission
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-perm-update",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "echo hello" },
        tool_use_id: "tu-perm-update",
      },
    }));
    cli.send.mockClear();

    const updatedPermissions = [
      { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "echo *" }], behavior: "allow", destination: "session" },
    ];

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "permission_response",
      request_id: "req-perm-update",
      behavior: "allow",
      updated_permissions: updatedPermissions,
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_response");
    expect(sent.response.response.behavior).toBe("allow");
    expect(sent.response.response.updatedPermissions).toEqual(updatedPermissions);
  });

  it("allow without updated_permissions does not include updatedPermissions key", async () => {
    // Create pending permission
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-no-perm",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/test.ts" },
        tool_use_id: "tu-no-perm",
      },
    }));
    cli.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "permission_response",
      request_id: "req-no-perm",
      behavior: "allow",
    }));

    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.response.response.updatedPermissions).toBeUndefined();
  });

  it("allow with empty updated_permissions does not include updatedPermissions key", async () => {
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_request",
      request_id: "req-empty-perm",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/test.ts" },
        tool_use_id: "tu-empty-perm",
      },
    }));
    cli.send.mockClear();

    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "permission_response",
      request_id: "req-empty-perm",
      behavior: "allow",
      updated_permissions: [],
    }));

    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.response.response.updatedPermissions).toBeUndefined();
  });
});

// ─── Multiple browser sockets ─────────────────────────────────────────────────

describe("Multiple browser sockets", () => {
  it("broadcasts to ALL connected browsers", async () => {
    const cli = makeCliSocket("s1");
    const browser1 = makeBrowserSocket("s1");
    const browser2 = makeBrowserSocket("s1");
    const browser3 = makeBrowserSocket("s1");

    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser1, "s1");
    bridge.handleBrowserOpen(browser2, "s1");
    bridge.handleBrowserOpen(browser3, "s1");
    browser1.send.mockClear();
    browser2.send.mockClear();
    browser3.send.mockClear();

    const msg = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-multi",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1.5,
      uuid: "uuid-multi",
      session_id: "s1",
    });
    await bridge.handleCLIMessage(cli, msg);

    // All three browsers should receive the broadcast
    for (const browser of [browser1, browser2, browser3]) {
      expect(browser.send).toHaveBeenCalledTimes(1);
      const sent = JSON.parse(browser.send.mock.calls[0][0]);
      expect(sent.type).toBe("tool_progress");
      expect(sent.tool_use_id).toBe("tu-multi");
    }
  });

  it("removes a browser whose send() throws, but others continue to receive", async () => {
    const cli = makeCliSocket("s1");
    const browser1 = makeBrowserSocket("s1");
    const browser2 = makeBrowserSocket("s1");
    const browser3 = makeBrowserSocket("s1");

    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser1, "s1");
    bridge.handleBrowserOpen(browser2, "s1");
    bridge.handleBrowserOpen(browser3, "s1");
    browser1.send.mockClear();
    browser2.send.mockClear();
    browser3.send.mockClear();

    // Make browser2's send throw
    browser2.send.mockImplementation(() => {
      throw new Error("WebSocket closed");
    });

    const msg = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-fail",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 2,
      uuid: "uuid-fail",
      session_id: "s1",
    });
    await bridge.handleCLIMessage(cli, msg);

    // browser1 and browser3 should have received the message
    expect(browser1.send).toHaveBeenCalledTimes(1);
    expect(browser3.send).toHaveBeenCalledTimes(1);

    // browser2 should have been removed from the set
    const session = bridge.getSession("s1")!;
    expect(session.browserSockets.has(browser2)).toBe(false);
    expect(session.browserSockets.has(browser1)).toBe(true);
    expect(session.browserSockets.has(browser3)).toBe(true);
    expect(session.browserSockets.size).toBe(2);
  });
});

// Task 11.7 — idle-kill clock split. Synthetic auto-proceed turns must
// NOT advance `lastCliActivityTs`; only user-driven CLI activity does.
// Without this split a session under auto-proceed would never reach the
// idle-kill threshold and run forever.
describe("noteCliActivity dispatcher (Task 11.7 — idle-kill clock split)", () => {
  it("advances lastCliActivityTs when no synthetic turn is in flight (user activity)", async () => {
    const cli = makeCliSocket("s-clock-1");
    const browser = makeBrowserSocket("s-clock-1");
    bridge.handleCLIOpen(cli, "s-clock-1");
    bridge.handleBrowserOpen(browser, "s-clock-1");

    // No probe injected → safe-default branch (treats everything as user).
    const session = bridge.getSession("s-clock-1")!;
    const before = session.lastCliActivityTs;
    await new Promise((r) => setTimeout(r, 5));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-1",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-clock-1",
      session_id: "s-clock-1",
    }));
    expect(session.lastCliActivityTs).toBeGreaterThan(before);
  });

  it("does NOT advance lastCliActivityTs when synthetic turn is in flight (auto-proceed activity)", async () => {
    const cli = makeCliSocket("s-clock-2");
    const browser = makeBrowserSocket("s-clock-2");
    bridge.handleCLIOpen(cli, "s-clock-2");
    bridge.handleBrowserOpen(browser, "s-clock-2");

    // Inject a probe that reports synthetic-in-flight for this session.
    bridge.setIdleTimerProbe({
      isSyntheticTurnInFlight: (sid) => sid === "s-clock-2",
      noteTerminalResultFrame: () => {},
    });

    const session = bridge.getSession("s-clock-2")!;
    const before = session.lastCliActivityTs;
    await new Promise((r) => setTimeout(r, 5));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-2",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-clock-2",
      session_id: "s-clock-2",
    }));
    expect(session.lastCliActivityTs).toBe(before);
  });

  it("100 synthetic-driven CLI frames in sequence do not advance the clock", async () => {
    const cli = makeCliSocket("s-clock-3");
    const browser = makeBrowserSocket("s-clock-3");
    bridge.handleCLIOpen(cli, "s-clock-3");
    bridge.handleBrowserOpen(browser, "s-clock-3");

    bridge.setIdleTimerProbe({
      isSyntheticTurnInFlight: () => true,
      noteTerminalResultFrame: () => {},
    });

    const session = bridge.getSession("s-clock-3")!;
    const before = session.lastCliActivityTs;
    for (let i = 0; i < 100; i++) {
      await bridge.handleCLIMessage(cli, JSON.stringify({
        type: "tool_progress",
        tool_use_id: `tu-burst-${i}`,
        tool_name: "Bash",
        parent_tool_use_id: null,
        elapsed_time_seconds: 1,
        uuid: `uuid-burst-${i}`,
        session_id: "s-clock-3",
      }));
    }
    // Clock untouched across 100 synthetic-driven CLI ticks.
    expect(session.lastCliActivityTs).toBe(before);
  });

  it("a user frame DOES advance the clock even if the prior synthetic burst did not", async () => {
    const cli = makeCliSocket("s-clock-4");
    const browser = makeBrowserSocket("s-clock-4");
    bridge.handleCLIOpen(cli, "s-clock-4");
    bridge.handleBrowserOpen(browser, "s-clock-4");

    // Step 1: synthetic phase — clock locked.
    bridge.setIdleTimerProbe({ isSyntheticTurnInFlight: () => true, noteTerminalResultFrame: () => {} });
    const session = bridge.getSession("s-clock-4")!;
    const initial = session.lastCliActivityTs;
    await new Promise((r) => setTimeout(r, 5));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-syn",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-syn",
      session_id: "s-clock-4",
    }));
    expect(session.lastCliActivityTs).toBe(initial);

    // Step 2: user types — synthetic turn implicitly cleared, probe flips.
    bridge.setIdleTimerProbe({ isSyntheticTurnInFlight: () => false, noteTerminalResultFrame: () => {} });
    await new Promise((r) => setTimeout(r, 5));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-user",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-user",
      session_id: "s-clock-4",
    }));
    expect(session.lastCliActivityTs).toBeGreaterThan(initial);
  });

  // EC-6 static-grep canary (per `feedback_call_site_presence_not_just_symbol_export`
  // + `feedback_static_grep_canary_regex_over_substring`). The clock-split
  // invariant lives in the dispatcher; any direct `session.lastCliActivityTs =`
  // assignment outside the two sanctioned locations is a regression risk:
  //   1. `noteUserActivity(session)` — the canonical write path
  //   2. `startIdleKillWatchdog(sessionId)` — fresh-start reset on watchdog arm
  //
  // Regex extracts the function body using `\bnoteUserActivity\s*\([^)]*\)\s*[:;a-zA-Z {]*\{` and
  // `\bstartIdleKillWatchdog\s*\([^)]*\)\s*[:;a-zA-Z {]*\{` as anchors, then
  // brace-counts until the matching `}`. Survives refactors that rename the
  // parameter, change the access modifier (`private` ↔ public), or add a
  // return-type annotation, because the anchor is the function NAME not
  // surrounding text.
  it("EC-6 canary: session.lastCliActivityTs = is mutated ONLY in noteUserActivity or startIdleKillWatchdog bodies", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(__dirname, "ws-bridge.ts");
    const src = fs.readFileSync(file, "utf-8");

    function extractFunctionBody(anchor: RegExp): string | null {
      const match = anchor.exec(src);
      if (!match) return null;
      const openIdx = src.indexOf("{", match.index);
      if (openIdx < 0) return null;
      let depth = 1;
      for (let i = openIdx + 1; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") {
          depth--;
          if (depth === 0) return src.slice(openIdx, i + 1);
        }
      }
      return null;
    }

    const noteUserActivityBody = extractFunctionBody(/\bnoteUserActivity\s*\([^)]*\)\s*:?\s*[a-zA-Z]*\s*\{/);
    const startWatchdogBody = extractFunctionBody(/\bstartIdleKillWatchdog\s*\([^)]*\)\s*\{/);
    expect(noteUserActivityBody, "noteUserActivity body must be locatable").not.toBeNull();
    expect(startWatchdogBody, "startIdleKillWatchdog body must be locatable").not.toBeNull();

    const allowedSpans: string[] = [noteUserActivityBody!, startWatchdogBody!];

    // Find every `session.lastCliActivityTs = ` mutation in the file.
    const mutationPattern = /session\.lastCliActivityTs\s*=/g;
    const offendingExcerpts: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = mutationPattern.exec(src)) !== null) {
      const inAllowed = allowedSpans.some((body) => {
        const bodyStartInFile = src.indexOf(body);
        return m!.index >= bodyStartInFile && m!.index < bodyStartInFile + body.length;
      });
      if (!inAllowed) {
        // Capture ~80 chars of context for the failure message.
        const ctx = src.slice(Math.max(0, m.index - 40), m.index + 80);
        offendingExcerpts.push(`@${m.index}: ${ctx.replace(/\s+/g, " ")}`);
      }
    }
    expect(
      offendingExcerpts,
      `Forbidden mutation site(s) of session.lastCliActivityTs outside noteUserActivity / startIdleKillWatchdog:\n${offendingExcerpts.join("\n")}`,
    ).toEqual([]);
  });
});

// Task 11.6 — cross-tab single-firer for user-frame observation. The
// bridge fires the registered callback ONCE per user_message frame
// regardless of how many browser tabs are connected to the session;
// production wires this to `IdleTimerManager.noteUserMessage` to advance
// the per-session turn-token (cancels pending auto-proceed fires).
describe("onUserFrameObserved (Task 11.6)", () => {
  it("fires the registered callback exactly once per user_message frame, regardless of tab count", () => {
    const cli = makeCliSocket("s-uf-1");
    const browser1 = makeBrowserSocket("s-uf-1");
    const browser2 = makeBrowserSocket("s-uf-1");
    const browser3 = makeBrowserSocket("s-uf-1");
    bridge.handleCLIOpen(cli, "s-uf-1");
    bridge.handleBrowserOpen(browser1, "s-uf-1");
    bridge.handleBrowserOpen(browser2, "s-uf-1");
    bridge.handleBrowserOpen(browser3, "s-uf-1");

    const observed: string[] = [];
    bridge.onUserFrameObserved((sid) => observed.push(sid));

    // Frame from tab B — only this tab sent it, but the bridge dispatches
    // through `routeBrowserMessage` once, so the observer must fire once.
    bridge.handleBrowserMessage(browser2, JSON.stringify({ type: "user_message", content: "hello from tab B" }));

    expect(observed).toEqual(["s-uf-1"]);
  });

  it("fires for each separate user_message frame (N frames → N callbacks)", () => {
    const cli = makeCliSocket("s-uf-2");
    const browser = makeBrowserSocket("s-uf-2");
    bridge.handleCLIOpen(cli, "s-uf-2");
    bridge.handleBrowserOpen(browser, "s-uf-2");

    const observed: string[] = [];
    bridge.onUserFrameObserved((sid) => observed.push(sid));

    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "one" }));
    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "two" }));
    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "three" }));

    expect(observed).toEqual(["s-uf-2", "s-uf-2", "s-uf-2"]);
  });

  it("does NOT fire for non-user_message frames (permission_response, interrupt, etc.)", () => {
    const cli = makeCliSocket("s-uf-3");
    const browser = makeBrowserSocket("s-uf-3");
    bridge.handleCLIOpen(cli, "s-uf-3");
    bridge.handleBrowserOpen(browser, "s-uf-3");

    const observed: string[] = [];
    bridge.onUserFrameObserved((sid) => observed.push(sid));

    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "interrupt" }));
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "permission_response",
      request_id: "req-1",
      behavior: "allow",
    }));

    expect(observed).toEqual([]);
  });

  it("supports multiple observers; all fire on a single user_message frame", () => {
    const cli = makeCliSocket("s-uf-4");
    const browser = makeBrowserSocket("s-uf-4");
    bridge.handleCLIOpen(cli, "s-uf-4");
    bridge.handleBrowserOpen(browser, "s-uf-4");

    const a: string[] = [];
    const b: string[] = [];
    bridge.onUserFrameObserved((sid) => a.push(sid));
    bridge.onUserFrameObserved((sid) => b.push(sid));

    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "x" }));

    expect(a).toEqual(["s-uf-4"]);
    expect(b).toEqual(["s-uf-4"]);
  });

  it("returned unsubscribe function removes the observer (no-fire after unsub)", () => {
    const cli = makeCliSocket("s-uf-5");
    const browser = makeBrowserSocket("s-uf-5");
    bridge.handleCLIOpen(cli, "s-uf-5");
    bridge.handleBrowserOpen(browser, "s-uf-5");

    const observed: string[] = [];
    const unsub = bridge.onUserFrameObserved((sid) => observed.push(sid));

    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "before" }));
    expect(observed).toEqual(["s-uf-5"]);

    unsub();
    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "after" }));
    expect(observed).toEqual(["s-uf-5"]); // unchanged
  });

  it("isolates observer errors (one throws, others still fire, history append continues)", () => {
    const cli = makeCliSocket("s-uf-6");
    const browser = makeBrowserSocket("s-uf-6");
    bridge.handleCLIOpen(cli, "s-uf-6");
    bridge.handleBrowserOpen(browser, "s-uf-6");

    const ok: string[] = [];
    bridge.onUserFrameObserved(() => { throw new Error("observer-A failed"); });
    bridge.onUserFrameObserved((sid) => ok.push(sid));

    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "x" }));

    // The thrown observer must NOT block subsequent observers or
    // the user-frame's history-append (downstream of the loop).
    expect(ok).toEqual(["s-uf-6"]);
    const session = bridge.getSession("s-uf-6")!;
    expect(session.messageHistory.some((m) => m.type === "user_message")).toBe(true);
  });

  // Continue-in-new pickup draft (owner report 2026-10-19): the server holds
  // it on the new session's state so a reload can't lose it; the user's first
  // message uses it up, a server injection (cron, auto-resume…) does not.
  it("setPickupDraft holds the draft on state; a browser user_message clears it, a server injection doesn't", () => {
    const cli = makeCliSocket("s-pickup-1");
    const browser = makeBrowserSocket("s-pickup-1");
    bridge.handleCLIOpen(cli, "s-pickup-1");
    bridge.handleBrowserOpen(browser, "s-pickup-1");

    const broadcast = vi.spyOn(bridge as unknown as { broadcastToBrowsers: (...a: unknown[]) => void }, "broadcastToBrowsers");
    const updates = () => broadcast.mock.calls.map((c) => c[1]).filter((m) => (m as { type: string }).type === "session_update");
    bridge.setPickupDraft("s-pickup-1", "Pickup draft");
    const session = bridge.getSession("s-pickup-1")!;
    expect(session.state.pickup_draft).toBe("Pickup draft");
    expect(updates()).toContainEqual({ type: "session_update", session: { pickup_draft: "Pickup draft" } });

    bridge.injectUserMessage("s-pickup-1", "cron prompt", "server:cron");
    expect(session.state.pickup_draft).toBe("Pickup draft");

    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "user_message", content: "Pickup draft" }));
    expect(session.state.pickup_draft).toBeNull();
    expect(updates()).toContainEqual({ type: "session_update", session: { pickup_draft: null } });
    broadcast.mockRestore();
  });

  it("setPickupDraft on a not-yet-known session creates it with the given backend", () => {
    bridge.setPickupDraft("s-pickup-codex", "Pickup draft", "codex");
    const session = bridge.getSession("s-pickup-codex")!;
    expect(session.backendType).toBe("codex");
    expect(session.state.pickup_draft).toBe("Pickup draft");
  });

  // Council Review #12 (EC-16) — server-driven user_message injection
  // MUST skip the userFrameObservers fanout. Cron / agent / REST origins
  // are not user activity; advancing the synthetic-turn token on them
  // would race the legitimate user-typed-frame stickiness.
  it("does NOT fire observers when injectUserMessage carries a server: origin (#12 EC-16)", () => {
    const cli = makeCliSocket("s-uf-server-1");
    const browser = makeBrowserSocket("s-uf-server-1");
    bridge.handleCLIOpen(cli, "s-uf-server-1");
    bridge.handleBrowserOpen(browser, "s-uf-server-1");

    const observed: string[] = [];
    bridge.onUserFrameObserved((sid) => observed.push(sid));

    bridge.injectUserMessage("s-uf-server-1", "cron prompt", "server:cron");
    bridge.injectUserMessage("s-uf-server-1", "agent prompt", "server:agent");
    bridge.injectUserMessage("s-uf-server-1", "rest prompt", "server:rest");

    // Zero observer fires across all three server-origin injections.
    expect(observed).toEqual([]);

    // History append still happens (forensic record is preserved).
    const session = bridge.getSession("s-uf-server-1")!;
    const userMessages = session.messageHistory.filter((m) => m.type === "user_message");
    expect(userMessages.length).toBe(3);
  });

  // Usage-limit auto-resume: the continuation prompt is a server injection
  // (must not count as user activity, or it would cancel itself / advance
  // auto-proceed) and is tagged in history so the chat renders it as an
  // automatic resume rather than as the user's own words.
  it("server:auto-resume injection skips user-frame observers and is tagged origin=auto_resume in history", () => {
    const cli = makeCliSocket("s-auto-resume-1");
    const browser = makeBrowserSocket("s-auto-resume-1");
    bridge.handleCLIOpen(cli, "s-auto-resume-1");
    bridge.handleBrowserOpen(browser, "s-auto-resume-1");

    const observed: string[] = [];
    bridge.onUserFrameObserved((sid) => observed.push(sid));
    bridge.injectUserMessage("s-auto-resume-1", "Лимит сброшен — продолжай", "server:auto-resume");

    expect(observed).toEqual([]);
    const session = bridge.getSession("s-auto-resume-1")!;
    const msg = session.messageHistory.find((m) => m.type === "user_message");
    expect(msg).toMatchObject({ type: "user_message", origin: "auto_resume" });
    const sent = (browser.send as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => JSON.parse(c[0] as string));
    expect(sent.some((m: { type: string; origin?: string }) => m.type === "user_message" && m.origin === "auto_resume")).toBe(true);
  });

  it("setAutoResumeState stores the banner state on the session and broadcasts session_update; null clears it", () => {
    const browser = makeBrowserSocket("s-auto-resume-2");
    bridge.handleBrowserOpen(browser, "s-auto-resume-2");
    const state = { resetAt: 1_000, fireAt: 2_000, resetSource: "rate_limit_event" as const };

    bridge.setAutoResumeState("s-auto-resume-2", state);
    expect(bridge.getSession("s-auto-resume-2")!.state.auto_resume).toEqual(state);
    bridge.setAutoResumeState("s-auto-resume-2", null);
    expect(bridge.getSession("s-auto-resume-2")!.state.auto_resume).toBeNull();

    const updates = (browser.send as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => JSON.parse(c[0] as string))
      .filter((m: { type: string; session?: Record<string, unknown> }) => m.type === "session_update" && m.session && "auto_resume" in m.session);
    expect(updates.map((u: { session: { auto_resume: unknown } }) => u.session.auto_resume)).toEqual([state, null]);
    // Unknown session: no throw.
    expect(() => bridge.setAutoResumeState("nope", state)).not.toThrow();
  });

  it("DOES fire observers when injectUserMessage has no origin (legacy / browser-equivalent path)", () => {
    const cli = makeCliSocket("s-uf-server-2");
    const browser = makeBrowserSocket("s-uf-server-2");
    bridge.handleCLIOpen(cli, "s-uf-server-2");
    bridge.handleBrowserOpen(browser, "s-uf-server-2");

    const observed: string[] = [];
    bridge.onUserFrameObserved((sid) => observed.push(sid));

    // No origin argument — backwards-compat with callers predating EC-16.
    bridge.injectUserMessage("s-uf-server-2", "untagged");

    expect(observed).toEqual(["s-uf-server-2"]);
  });

  // Bidirectional pipeline Story 2.3 — peer messages crossing between
  // orchestrator and observer halves carry `origin: "council:peer"` and
  // MUST share the same userFrameObservers-skip semantic as `server:`
  // origins. A peer ping is inter-half coordination, not user typing —
  // the synthetic-turn token cannot advance on it (would race the
  // legitimate user-typed-frame stickiness, exact symptom EC-16 closed).
  //
  // Verifier guards against feedback_verify_test_bodies_not_just_names:
  // assert exact zero fire across all three peer injections, AND
  // history append still succeeds (forensic preserved for the operator
  // to see the pair conversation per Story 2.3 visibility AC).
  it("does NOT fire observers when injectUserMessage carries origin council:peer (bidir pipeline)", () => {
    const cli = makeCliSocket("s-uf-peer-1");
    const browser = makeBrowserSocket("s-uf-peer-1");
    bridge.handleCLIOpen(cli, "s-uf-peer-1");
    bridge.handleBrowserOpen(browser, "s-uf-peer-1");

    const observed: string[] = [];
    bridge.onUserFrameObserved((sid) => observed.push(sid));

    bridge.injectUserMessage("s-uf-peer-1", "[from-observer: STOP] auth bypass at routes.ts:84", "council:peer");
    bridge.injectUserMessage("s-uf-peer-1", "[from-observer: WARN] missing test on extracted helper", "council:peer");
    bridge.injectUserMessage("s-uf-peer-1", "[from-orchestrator: INFO] advancing to task 4", "council:peer");

    expect(observed).toEqual([]);

    const session = bridge.getSession("s-uf-peer-1")!;
    const userMessages = session.messageHistory.filter((m) => m.type === "user_message");
    expect(userMessages.length).toBe(3);
  });
});

// ─── handleCLIMessage with Buffer ─────────────────────────────────────────────

describe("handleCLIMessage with Buffer", () => {
  it("parses Buffer input correctly", async () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    const jsonStr = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-buf",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-buf",
      session_id: "s1",
    });

    // Pass as Buffer instead of string
    await bridge.handleCLIMessage(cli, Buffer.from(jsonStr, "utf-8"));

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const progressMsg = calls.find((c: any) => c.type === "tool_progress");
    expect(progressMsg).toBeDefined();
    expect(progressMsg.tool_use_id).toBe("tu-buf");
    expect(progressMsg.tool_name).toBe("Bash");
  });

  it("handles multi-line NDJSON as Buffer", async () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    const line1 = JSON.stringify({ type: "keep_alive" });
    const line2 = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-buf2",
      tool_name: "Read",
      parent_tool_use_id: null,
      elapsed_time_seconds: 3,
      uuid: "uuid-buf2",
      session_id: "s1",
    });
    const ndjson = line1 + "\n" + line2;

    await bridge.handleCLIMessage(cli, Buffer.from(ndjson, "utf-8"));

    // keep_alive is silently consumed, only tool_progress should be broadcast
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe("tool_progress");
    expect(calls[0].tool_use_id).toBe("tu-buf2");
  });
});

// ─── handleBrowserMessage with Buffer ─────────────────────────────────────────

describe("handleBrowserMessage with Buffer", () => {
  it("parses Buffer input and routes user_message correctly", () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();

    const msgStr = JSON.stringify({
      type: "user_message",
      content: "Hello from buffer",
    });

    bridge.handleBrowserMessage(browser, Buffer.from(msgStr, "utf-8"));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("user");
    expect(sent.message.content).toBe("Hello from buffer");
  });

  it("parses Buffer input and routes interrupt correctly", () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();

    const msgStr = JSON.stringify({ type: "interrupt" });
    bridge.handleBrowserMessage(browser, Buffer.from(msgStr, "utf-8"));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("interrupt");
  });
});

// ─── handleBrowserMessage with malformed JSON ─────────────────────────────────

describe("handleBrowserMessage with malformed JSON", () => {
  it("does not throw on invalid JSON", async () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();

    expect(() => {
      bridge.handleBrowserMessage(browser, "this is not json {{{");
    }).not.toThrow();

    // CLI should not receive anything
    expect(cli.send).not.toHaveBeenCalled();
  });

  it("does not throw on empty string", () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();

    expect(() => {
      bridge.handleBrowserMessage(browser, "");
    }).not.toThrow();

    expect(cli.send).not.toHaveBeenCalled();
  });

  it("does not throw on truncated JSON", () => {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();

    expect(() => {
      bridge.handleBrowserMessage(browser, '{"type":"user_message","con');
    }).not.toThrow();

    expect(cli.send).not.toHaveBeenCalled();
  });
});

// ─── Empty NDJSON lines ───────────────────────────────────────────────────────

describe("Empty NDJSON lines", () => {
  let cli: ReturnType<typeof makeCliSocket>;
  let browser: ReturnType<typeof makeBrowserSocket>;

  beforeEach(() => {
    cli = makeCliSocket("s1");
    browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();
  });

  it("skips empty lines between valid NDJSON", async () => {
    const validMsg = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-empty-lines",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-empty-lines",
      session_id: "s1",
    });

    // Empty lines, whitespace-only lines interspersed
    const raw = "\n\n" + validMsg + "\n\n   \n\t\n";
    await bridge.handleCLIMessage(cli, raw);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe("tool_progress");
    expect(calls[0].tool_use_id).toBe("tu-empty-lines");
  });

  it("handles entirely empty/whitespace input without crashing", async () => {
    await bridge.handleCLIMessage(cli, "");
    await bridge.handleCLIMessage(cli, "\n\n\n");
    await bridge.handleCLIMessage(cli, "   \t  \n  ");
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("processes valid lines around whitespace-only lines", async () => {
    const line1 = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-ws-1",
      tool_name: "Read",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-ws-1",
      session_id: "s1",
    });
    const line2 = JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-ws-2",
      tool_name: "Edit",
      parent_tool_use_id: null,
      elapsed_time_seconds: 2,
      uuid: "uuid-ws-2",
      session_id: "s1",
    });

    const raw = line1 + "\n   \n\n" + line2 + "\n";
    await bridge.handleCLIMessage(cli, raw);

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const progressMsgs = calls.filter((c: any) => c.type === "tool_progress");
    expect(progressMsgs).toHaveLength(2);
    expect(progressMsgs[0].tool_use_id).toBe("tu-ws-1");
    expect(progressMsgs[1].tool_use_id).toBe("tu-ws-2");
  });
});

// ─── Session not found scenarios ──────────────────────────────────────────────

describe("Session not found scenarios", () => {
  it("handleCLIMessage does nothing for unknown session", async () => {
    const cli = makeCliSocket("unknown-session");
    // Do NOT call handleCLIOpen — session does not exist in the bridge

    // Should not throw (async — just await it directly)
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "tool_progress",
      tool_use_id: "tu-unknown",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 1,
      uuid: "uuid-unknown",
      session_id: "unknown-session",
    }));

    // Session should not have been created
    expect(bridge.getSession("unknown-session")).toBeUndefined();
  });

  it("handleCLIClose does nothing for unknown session", () => {
    const cli = makeCliSocket("nonexistent");

    expect(() => {
      bridge.handleCLIClose(cli);
    }).not.toThrow();

    expect(bridge.getSession("nonexistent")).toBeUndefined();
  });

  it("handleBrowserClose does nothing for unknown session", () => {
    const browser = makeBrowserSocket("nonexistent");

    expect(() => {
      bridge.handleBrowserClose(browser);
    }).not.toThrow();

    expect(bridge.getSession("nonexistent")).toBeUndefined();
  });

  it("handleBrowserMessage does nothing for unknown session", () => {
    const browser = makeBrowserSocket("nonexistent");

    expect(() => {
      bridge.handleBrowserMessage(browser, JSON.stringify({
        type: "user_message",
        content: "hello",
      }));
    }).not.toThrow();

    expect(bridge.getSession("nonexistent")).toBeUndefined();
  });
});

// ─── Restore from disk with pendingPermissions ───────────────────────────────

describe("Restore from disk with pendingPermissions", () => {
  it("restores sessions with pending permissions as a Map", () => {
    const pendingPerms: [string, any][] = [
      ["req-restored-1", {
        request_id: "req-restored-1",
        tool_name: "Bash",
        input: { command: "rm -rf /tmp/test" },
        tool_use_id: "tu-restored-1",
        timestamp: 1700000000000,
      }],
      ["req-restored-2", {
        request_id: "req-restored-2",
        tool_name: "Edit",
        input: { file_path: "/test.ts" },
        description: "Edit file",
        tool_use_id: "tu-restored-2",
        agent_id: "agent-1",
        timestamp: 1700000001000,
      }],
    ];

    store.saveSync({
      id: "perm-session",
      state: {
        session_id: "perm-session",
        model: "claude-sonnet-4-6",
        cwd: "/test",
        tools: ["Bash", "Edit"],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: pendingPerms,
    });

    const count = bridge.restoreFromDisk();
    expect(count).toBe(1);

    const session = bridge.getSession("perm-session")!;
    expect(session.pendingPermissions).toBeInstanceOf(Map);
    expect(session.pendingPermissions.size).toBe(2);

    const perm1 = session.pendingPermissions.get("req-restored-1")!;
    expect(perm1.tool_name).toBe("Bash");
    expect(perm1.input).toEqual({ command: "rm -rf /tmp/test" });
    expect(perm1.tool_use_id).toBe("tu-restored-1");
    expect(perm1.timestamp).toBe(1700000000000);

    const perm2 = session.pendingPermissions.get("req-restored-2")!;
    expect(perm2.tool_name).toBe("Edit");
    expect(perm2.description).toBe("Edit file");
    expect(perm2.agent_id).toBe("agent-1");
  });

  it("restored pending permissions are sent to newly connected browsers", () => {
    store.saveSync({
      id: "perm-replay",
      state: {
        session_id: "perm-replay",
        model: "claude-sonnet-4-6",
        cwd: "/test",
        tools: ["Bash"],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [
        ["req-replay", {
          request_id: "req-replay",
          tool_name: "Bash",
          input: { command: "echo test" },
          tool_use_id: "tu-replay",
          timestamp: 1700000000000,
        }],
      ],
    });

    bridge.restoreFromDisk();

    // Connect a CLI so we don't trigger relaunch
    const cli = makeCliSocket("perm-replay");
    bridge.handleCLIOpen(cli, "perm-replay");

    // Now connect a browser
    const browser = makeBrowserSocket("perm-replay");
    bridge.handleBrowserOpen(browser, "perm-replay");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const permMsg = calls.find((c: any) => c.type === "permission_request");
    expect(permMsg).toBeDefined();
    expect(permMsg.request.request_id).toBe("req-replay");
    expect(permMsg.request.tool_name).toBe("Bash");
    expect(permMsg.request.input).toEqual({ command: "echo test" });
  });

  it("restores sessions with empty pendingPermissions array", () => {
    store.saveSync({
      id: "empty-perms",
      state: {
        session_id: "empty-perms",
        model: "claude-sonnet-4-6",
        cwd: "/test",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [],
    });

    const count = bridge.restoreFromDisk();
    expect(count).toBe(1);

    const session = bridge.getSession("empty-perms")!;
    expect(session.pendingPermissions).toBeInstanceOf(Map);
    expect(session.pendingPermissions.size).toBe(0);
  });

  it("restores sessions with undefined pendingPermissions", () => {
    // Simulate a persisted session from an older version that lacks pendingPermissions
    store.saveSync({
      id: "no-perms-field",
      state: {
        session_id: "no-perms-field",
        model: "claude-sonnet-4-6",
        cwd: "/test",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [],
      pendingMessages: [],
      // Cast to bypass TypeScript — simulating missing field from older persisted data
      pendingPermissions: undefined as any,
    });

    const count = bridge.restoreFromDisk();
    expect(count).toBe(1);

    const session = bridge.getSession("no-perms-field")!;
    expect(session.pendingPermissions).toBeInstanceOf(Map);
    expect(session.pendingPermissions.size).toBe(0);
  });
});

// ─── First turn callback ──────────────────────────────────────────────────────

describe("onFirstTurnCompletedCallback", () => {
  it("fires on first successful result regardless of num_turns", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());

    // Simulate a browser sending a user message
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "Fix the login bug",
    }));

    // Simulate the result — num_turns is 5 because CLI auto-approved tool calls
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Done",
      duration_ms: 1000,
      duration_api_ms: 800,
      num_turns: 5,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-first",
      session_id: "s1",
    }));

    expect(callback).toHaveBeenCalledWith("s1", "Fix the login bug");
  });

  it("does not fire on subsequent results for the same session", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "First message",
    }));

    // First result — triggers callback
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 1000,
      duration_api_ms: 800,
      num_turns: 3,
      total_cost_usd: 0.05,
      stop_reason: "end_turn",
      usage: { input_tokens: 500, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-first",
      session_id: "s1",
    }));

    expect(callback).toHaveBeenCalledTimes(1);

    // Second user message + result — should NOT trigger callback again
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "Second message",
    }));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 1000,
      duration_api_ms: 800,
      num_turns: 6,
      total_cost_usd: 0.10,
      stop_reason: "end_turn",
      usage: { input_tokens: 800, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-second",
      session_id: "s1",
    }));

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("does not fire on error results", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "Some request",
    }));

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["Something went wrong"],
      duration_ms: 500,
      duration_api_ms: 400,
      num_turns: 1,
      total_cost_usd: 0.005,
      stop_reason: null,
      usage: { input_tokens: 50, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-err",
      session_id: "s1",
    }));

    expect(callback).not.toHaveBeenCalled();
  });

  it("fires after initial error result followed by a successful result", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());

    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "Fix the bug",
    }));

    // First result is an error — should NOT trigger
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["Oops"],
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 1,
      total_cost_usd: 0.001,
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-err",
      session_id: "s1",
    }));
    expect(callback).not.toHaveBeenCalled();

    // Second result is success — should trigger since no successful result yet
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Done",
      duration_ms: 500,
      duration_api_ms: 400,
      num_turns: 3,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-ok",
      session_id: "s1",
    }));
    expect(callback).toHaveBeenCalledWith("s1", "Fix the bug");
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("does not fire when there is no user message in history", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());

    // Send result without any user message first
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Done",
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 1,
      total_cost_usd: 0.001,
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-1",
      session_id: "s1",
    }));

    expect(callback).not.toHaveBeenCalled();
  });

  it("fires independently for different sessions", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    // Setup session 1
    const cli1 = makeCliSocket("s1");
    bridge.handleCLIOpen(cli1, "s1");
    await bridge.handleCLIMessage(cli1, makeInitMsg());
    const browser1 = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser1, "s1");
    bridge.handleBrowserMessage(browser1, JSON.stringify({
      type: "user_message",
      content: "Message for s1",
    }));

    // Setup session 2
    const cli2 = makeCliSocket("s2");
    bridge.handleCLIOpen(cli2, "s2");
    await bridge.handleCLIMessage(cli2, makeInitMsg());
    const browser2 = makeBrowserSocket("s2");
    bridge.handleBrowserOpen(browser2, "s2");
    bridge.handleBrowserMessage(browser2, JSON.stringify({
      type: "user_message",
      content: "Message for s2",
    }));

    // Result for s1
    await bridge.handleCLIMessage(cli1, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 2,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 50, output_tokens: 25, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-s1",
      session_id: "s1",
    }));

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith("s1", "Message for s1");

    // Result for s2 — should also fire (independent session)
    await bridge.handleCLIMessage(cli2, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 4,
      total_cost_usd: 0.02,
      stop_reason: "end_turn",
      usage: { input_tokens: 80, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-s2",
      session_id: "s2",
    }));

    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenCalledWith("s2", "Message for s2");
  });

  it("cleans up auto-naming tracking when session is removed", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "Hello",
    }));

    // First result triggers callback
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 1,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-1",
      session_id: "s1",
    }));
    expect(callback).toHaveBeenCalledTimes(1);

    // Remove and recreate the session
    bridge.removeSession("s1");
    const cli2 = makeCliSocket("s1");
    bridge.handleCLIOpen(cli2, "s1");
    await bridge.handleCLIMessage(cli2, makeInitMsg());
    const browser2 = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser2, "s1");
    bridge.handleBrowserMessage(browser2, JSON.stringify({
      type: "user_message",
      content: "Hello again",
    }));

    // Should fire again for the recreated session
    await bridge.handleCLIMessage(cli2, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 2,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-2",
      session_id: "s1",
    }));
    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenLastCalledWith("s1", "Hello again");
  });

  it("cleans up auto-naming tracking when session is closed", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "First session",
    }));

    // Trigger callback
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 1,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-1",
      session_id: "s1",
    }));
    expect(callback).toHaveBeenCalledTimes(1);

    // Close session (should clean up tracking)
    bridge.closeSession("s1");

    // Recreate and verify callback fires again
    const cli2 = makeCliSocket("s1");
    bridge.handleCLIOpen(cli2, "s1");
    await bridge.handleCLIMessage(cli2, makeInitMsg());
    const browser2 = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser2, "s1");
    bridge.handleBrowserMessage(browser2, JSON.stringify({
      type: "user_message",
      content: "Second session",
    }));
    await bridge.handleCLIMessage(cli2, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 1,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-2",
      session_id: "s1",
    }));
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it("does not fire for restored sessions with completed turns", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    // Persist a session with num_turns > 0 and a user message in history
    store.save({
      id: "restored-1",
      state: {
        session_id: "restored-1",
        model: "claude-sonnet-4-6",
        cwd: "/test",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0.01,
        num_turns: 3,
        context_used_percent: 10,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [
        { type: "user_message" as const, content: "Build the app", timestamp: Date.now() },
      ],
      pendingMessages: [],
      pendingPermissions: [],
    });

    // Restore from disk — this should mark the session as auto-naming attempted
    bridge.restoreFromDisk();

    // CLI reconnects
    const cli = makeCliSocket("restored-1");
    bridge.handleCLIOpen(cli, "restored-1");

    // Another result comes in — should NOT trigger callback
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 200,
      duration_api_ms: 150,
      num_turns: 5,
      total_cost_usd: 0.02,
      stop_reason: "end_turn",
      usage: { input_tokens: 200, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-restored",
      session_id: "restored-1",
    }));

    expect(callback).not.toHaveBeenCalled();
  });

  it("allows auto-naming for restored sessions with zero turns", async () => {
    const callback = vi.fn();
    companionBus.on("session:first-turn-completed", ({ sessionId, firstUserMessage }) => callback(sessionId, firstUserMessage));

    // Persist a session with num_turns === 0 (brand new, never completed a turn)
    store.save({
      id: "fresh-restored",
      state: {
        session_id: "fresh-restored",
        model: "claude-sonnet-4-6",
        cwd: "/test",
        tools: [],
        permissionMode: "default",
        claude_code_version: "1.0",
        mcp_servers: [],
        agents: [],
        slash_commands: [],
        skills: [],
        total_cost_usd: 0,
        num_turns: 0,
        context_used_percent: 0,
        is_compacting: false,
        git_branch: "",
        is_worktree: false,
        is_containerized: false,
        repo_root: "",
        git_ahead: 0,
        git_behind: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
      },
      messageHistory: [],
      pendingMessages: [],
      pendingPermissions: [],
    });

    bridge.restoreFromDisk();

    // CLI connects and browser sends message
    const cli = makeCliSocket("fresh-restored");
    bridge.handleCLIOpen(cli, "fresh-restored");
    await bridge.handleCLIMessage(cli, makeInitMsg());
    const browser = makeBrowserSocket("fresh-restored");
    bridge.handleBrowserOpen(browser, "fresh-restored");
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "Hello world",
    }));

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 100,
      duration_api_ms: 50,
      num_turns: 2,
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      usage: { input_tokens: 50, output_tokens: 25, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-fresh",
      session_id: "fresh-restored",
    }));

    expect(callback).toHaveBeenCalledWith("fresh-restored", "Hello world");
  });
});

// ─── broadcastNameUpdate ──────────────────────────────────────────────────────

describe("broadcastNameUpdate", () => {
  it("sends session_name_update to connected browsers", () => {
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    const browser1 = makeBrowserSocket("s1");
    const browser2 = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser1, "s1");
    bridge.handleBrowserOpen(browser2, "s1");

    bridge.broadcastNameUpdate("s1", "Fix Auth Bug");

    const calls1 = browser1.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const calls2 = browser2.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls1).toContainEqual(expect.objectContaining({ type: "session_name_update", name: "Fix Auth Bug" }));
    expect(calls2).toContainEqual(expect.objectContaining({ type: "session_name_update", name: "Fix Auth Bug" }));
  });

  it("does nothing for unknown sessions", async () => {
    // Should not throw
    bridge.broadcastNameUpdate("nonexistent", "Name");
  });
});

// ─── MCP Control Messages ────────────────────────────────────────────────────

describe("MCP control messages", () => {
  let cli: ReturnType<typeof makeCliSocket>;
  let browser: ReturnType<typeof makeBrowserSocket>;

  beforeEach(async () => {
    cli = makeCliSocket("s1");
    browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());
    cli.send.mockClear();
    browser.send.mockClear();
  });

  it("mcp_get_status: sends mcp_status control_request to CLI", () => {
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "mcp_get_status",
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request_id).toBe("test-uuid");
    expect(sent.request.subtype).toBe("mcp_status");
  });

  it("mcp_toggle: sends mcp_toggle control_request to CLI", () => {
    // Use vi.useFakeTimers to prevent the delayed mcp_get_status
    vi.useFakeTimers();
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "mcp_toggle",
      serverName: "my-server",
      enabled: false,
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("mcp_toggle");
    expect(sent.request.serverName).toBe("my-server");
    expect(sent.request.enabled).toBe(false);
    vi.useRealTimers();
  });

  it("mcp_reconnect: sends mcp_reconnect control_request to CLI", () => {
    vi.useFakeTimers();
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "mcp_reconnect",
      serverName: "failing-server",
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("mcp_reconnect");
    expect(sent.request.serverName).toBe("failing-server");
    vi.useRealTimers();
  });

  it("control_response for mcp_status: broadcasts mcp_status to browsers", async () => {
    // Send mcp_get_status to create the pending request
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "mcp_get_status",
    }));
    browser.send.mockClear();

    // Simulate CLI responding with control_response
    const mockServers = [
      {
        name: "test-server",
        status: "connected",
        config: { type: "stdio", command: "node", args: ["server.js"] },
        scope: "project",
        tools: [{ name: "myTool" }],
      },
    ];

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "test-uuid",
        response: { mcpServers: mockServers },
      },
    }));

    expect(browser.send).toHaveBeenCalledTimes(1);
    const browserMsg = JSON.parse(browser.send.mock.calls[0][0] as string);
    expect(browserMsg.type).toBe("mcp_status");
    expect(browserMsg.servers).toHaveLength(1);
    expect(browserMsg.servers[0].name).toBe("test-server");
    expect(browserMsg.servers[0].status).toBe("connected");
    expect(browserMsg.servers[0].tools).toHaveLength(1);
  });

  it("control_response with error: does not broadcast to browsers", async () => {
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "mcp_get_status",
    }));
    browser.send.mockClear();

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: "test-uuid",
        error: "MCP not available",
      },
    }));

    // Should not broadcast anything
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("control_response for unknown request_id: ignored silently", async () => {
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "unknown-id",
        response: { mcpServers: [] },
      },
    }));

    // Should not throw and not send anything
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("mcp_set_servers: sends mcp_set_servers control_request to CLI", () => {
    vi.useFakeTimers();
    const servers = {
      "my-notes": {
        type: "stdio" as const,
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-memory"],
      },
    };
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "mcp_set_servers",
      servers,
    }));

    expect(cli.send).toHaveBeenCalledTimes(1);
    const sentRaw = cli.send.mock.calls[0][0] as string;
    const sent = JSON.parse(sentRaw.trim());
    expect(sent.type).toBe("control_request");
    expect(sent.request.subtype).toBe("mcp_set_servers");
    expect(sent.request.servers).toEqual(servers);
    vi.useRealTimers();
  });
});

// ─── Per-session listener error handling ────────────────────────────────────

describe("per-session listener error handling", () => {
  it("catches and logs errors thrown by assistant message listeners", async () => {
    // A throwing listener registered on the event bus should not crash
    // the message pipeline or prevent persistSession from running.
    // The EventBus catches handler errors and logs them.
    const sessionId = "listener-error-session";
    const cli = makeCliSocket(sessionId);
    bridge.handleCLIOpen(cli, sessionId);
    await bridge.handleCLIMessage(cli, makeInitMsg());

    const browser = makeBrowserSocket(sessionId);
    bridge.handleBrowserOpen(browser, sessionId);

    // Register a throwing listener via the event bus
    const throwingCb = () => { throw new Error("listener boom"); };
    companionBus.on("message:assistant", ({ sessionId: sid, message }) => {
      if (sid === sessionId) throwingCb();
    });

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Send an assistant message — should not throw
    const assistantMsg = JSON.stringify({
      type: "assistant",
      message: { id: "m1", type: "message", role: "assistant", content: [{ type: "text", text: "hi" }], model: "test", stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
    });
    await bridge.handleCLIMessage(cli, assistantMsg);

    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("Handler error"),
      expect.any(Error),
    );

    spy.mockRestore();
  });

  it("catches and logs errors from async result listeners", async () => {
    // A sync-throwing result listener registered on the event bus should
    // have its error caught and logged, not become an unhandled exception.
    const sessionId = "async-listener-session";
    const cli = makeCliSocket(sessionId);
    bridge.handleCLIOpen(cli, sessionId);
    await bridge.handleCLIMessage(cli, makeInitMsg());

    const browser = makeBrowserSocket(sessionId);
    bridge.handleBrowserOpen(browser, sessionId);

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Register a sync-throwing listener for result via the event bus
    const throwingCb = () => { throw new Error("result listener boom"); };
    companionBus.on("message:result", ({ sessionId: sid, message }) => {
      if (sid === sessionId) throwingCb();
    });

    // Send a result message
    const resultMsg = JSON.stringify({
      type: "result",
      data: { subtype: "success" },
      total_cost_usd: 0.01,
      num_turns: 1,
      is_error: false,
    });
    await bridge.handleCLIMessage(cli, resultMsg);

    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("Handler error"),
      expect.any(Error),
    );

    spy.mockRestore();
  });

  it("catches and logs errors thrown by stream event listeners", async () => {
    const sessionId = "stream-listener-error-session";
    const cli = makeCliSocket(sessionId);
    bridge.handleCLIOpen(cli, sessionId);
    await bridge.handleCLIMessage(cli, makeInitMsg());

    const browser = makeBrowserSocket(sessionId);
    bridge.handleBrowserOpen(browser, sessionId);

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    companionBus.on("message:stream_event", ({ sessionId: sid }) => {
      if (sid === sessionId) {
        throw new Error("stream listener boom");
      }
    });

    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
      parent_tool_use_id: null,
      uuid: "stream-listener-uuid-1",
      session_id: sessionId,
    }));

    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("Handler error"),
      expect.any(Error),
    );

    spy.mockRestore();
  });
});

// ─── sendToCLI error handling ──────────────────────────────────────────────

describe("sendToCLI error path", () => {
  it("logs error when CLI socket send throws", async () => {
    // When the CLI socket's send() throws (e.g. socket already closed),
    // sendToCLI should catch the error and log it rather than crashing.
    const sessionId = "send-error-session";

    const cli = makeCliSocket(sessionId);
    bridge.handleCLIOpen(cli, sessionId);

    // Send a system.init to fully connect the session
    const initMsg = makeInitMsg();
    await bridge.handleCLIMessage(cli, initMsg);

    // Now make send() throw to simulate a broken socket
    cli.send.mockImplementation(() => {
      throw new Error("Socket is closed");
    });

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Inject a user message which calls sendToCLI internally
    bridge.injectUserMessage(sessionId, "test message");

    // The error should be caught and logged, not thrown
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to send to CLI"),
      expect.any(Error),
    );

    spy.mockRestore();
  });
});

// ─── CLI message deduplication (Bun.hash-based) ─────────────────────────────

describe("CLI message deduplication", () => {
  async function setupSession() {
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    bridge.handleCLIOpen(cli, "s1");
    await bridge.handleCLIMessage(cli, makeInitMsg());
    browser.send.mockClear();
    return { cli, browser };
  }

  it("filters duplicate assistant messages (same content replayed on reconnect)", async () => {
    const { cli, browser } = await setupSession();
    const msg = JSON.stringify({ type: "assistant", message: { content: "hello world" } });

    // First send — should forward to browser
    await bridge.handleCLIMessage(cli, msg);
    expect(browser.send).toHaveBeenCalledTimes(1);

    // Same message again (simulates CLI replay on WS reconnect) — should be filtered
    browser.send.mockClear();
    await bridge.handleCLIMessage(cli, msg);
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("forwards non-duplicate assistant messages normally", async () => {
    const { cli, browser } = await setupSession();
    const msg1 = JSON.stringify({ type: "assistant", message: { content: "first" } });
    const msg2 = JSON.stringify({ type: "assistant", message: { content: "second" } });

    await bridge.handleCLIMessage(cli, msg1);
    await bridge.handleCLIMessage(cli, msg2);

    expect(browser.send).toHaveBeenCalledTimes(2);
  });

  it("evicts oldest hashes when window is exceeded", async () => {
    const { cli, browser } = await setupSession();

    // Send CLI_DEDUP_WINDOW + 1 unique messages to push the first one out
    const WINDOW = 2000; // matches WsBridge.CLI_DEDUP_WINDOW
    for (let i = 0; i <= WINDOW; i++) {
      await bridge.handleCLIMessage(
        cli,
        JSON.stringify({ type: "assistant", message: { content: `msg-${i}` } }),
      );
    }

    // The first message's hash should have been evicted — resending it should work
    browser.send.mockClear();
    const firstMsg = JSON.stringify({ type: "assistant", message: { content: "msg-0" } });
    await bridge.handleCLIMessage(cli, firstMsg);
    expect(browser.send).toHaveBeenCalledTimes(1);
  });

  it("deduplicates stream_event messages with the same uuid on reconnect replay", async () => {
    const { cli, browser } = await setupSession();
    const uuid = "cc6aeb12-1aad-4126-8ad2-03bad206e9fe";
    const msg = JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", text: "thinking..." } },
      parent_tool_use_id: null,
      uuid,
      session_id: "test-cli-session",
    });

    // First send — should forward to browser
    await bridge.handleCLIMessage(cli, msg);
    expect(browser.send).toHaveBeenCalledTimes(1);

    // Same uuid again (simulates CLI replay on WS reconnect) — should be filtered
    browser.send.mockClear();
    await bridge.handleCLIMessage(cli, msg);
    expect(browser.send).not.toHaveBeenCalled();
  });

  it("forwards stream_event messages without uuid (no dedup possible)", async () => {
    const { cli, browser } = await setupSession();
    // stream_event without uuid — cannot dedup, must forward
    const msg = JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
      parent_tool_use_id: null,
    });

    await bridge.handleCLIMessage(cli, msg);
    await bridge.handleCLIMessage(cli, msg);

    // Both should be forwarded — no uuid means no dedup
    expect(browser.send).toHaveBeenCalledTimes(2);
  });
});

// ─── Linear session ID mapping ──────────────────────────────────────────────

describe("Linear session ID mapping", () => {
  it("setLinearSessionId sets linearSessionId on session state", () => {
    // Create a session via getOrCreateSession, then call setLinearSessionId
    // and verify the linearSessionId is persisted on the session state.
    bridge.getOrCreateSession("s1");
    const saveSpy = vi.spyOn(store, "save");

    bridge.setLinearSessionId("s1", "linear-abc-123");

    const session = bridge.getSession("s1")!;
    expect(session.state.linearSessionId).toBe("linear-abc-123");

    // Verify persistSession was called (via store.save) to persist the change
    expect(saveSpy).toHaveBeenCalled();
    const lastCall = saveSpy.mock.calls[saveSpy.mock.calls.length - 1][0];
    expect(lastCall.id).toBe("s1");
    expect(lastCall.state.linearSessionId).toBe("linear-abc-123");
  });

  it("setLinearSessionId is a no-op when session does not exist", () => {
    // Calling setLinearSessionId with a non-existent sessionId should not
    // throw an error and should not create a new session.
    const saveSpy = vi.spyOn(store, "save");

    expect(() => {
      bridge.setLinearSessionId("nonexistent-session", "linear-xyz");
    }).not.toThrow();

    // No session should have been created
    expect(bridge.getSession("nonexistent-session")).toBeUndefined();

    // persistSession should NOT have been called since the session doesn't exist
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("getLinearSessionMappings returns sessions with linearSessionId", () => {
    // Create multiple sessions, set linearSessionId on some of them,
    // and verify only the sessions with a linearSessionId are returned.
    bridge.getOrCreateSession("s1");
    bridge.getOrCreateSession("s2");
    bridge.getOrCreateSession("s3");

    bridge.setLinearSessionId("s1", "linear-aaa");
    bridge.setLinearSessionId("s3", "linear-ccc");
    // s2 intentionally left without a linearSessionId

    const mappings = bridge.getLinearSessionMappings();

    expect(mappings).toHaveLength(2);
    expect(mappings).toEqual(
      expect.arrayContaining([
        { sessionId: "s1", linearSessionId: "linear-aaa" },
        { sessionId: "s3", linearSessionId: "linear-ccc" },
      ]),
    );

    // Verify s2 (which has no linearSessionId) is NOT included
    const s2Mapping = mappings.find((m) => m.sessionId === "s2");
    expect(s2Mapping).toBeUndefined();
  });

  it("getLinearSessionMappings returns empty array when no sessions have linearSessionId", () => {
    // Create sessions without setting any linearSessionId and verify
    // the method returns an empty array.
    bridge.getOrCreateSession("s1");
    bridge.getOrCreateSession("s2");

    const mappings = bridge.getLinearSessionMappings();

    expect(mappings).toEqual([]);
  });
});

// ─── Callback registration coverage ────────────────────────────────────────────

describe("diagnostics and callbacks", () => {
  it("getSessionMemoryStats returns memory stats for all sessions", () => {
    bridge.getOrCreateSession("diag-1");
    bridge.getOrCreateSession("diag-2");

    const stats = bridge.getSessionMemoryStats();
    expect(stats).toHaveLength(2);
    expect(stats[0].id).toBe("diag-1");
    expect(stats[0].browsers).toBe(0);
    expect(stats[0].historyLen).toBe(0);
    expect(stats[1].id).toBe("diag-2");
  });

  // Fowler finding #12 — `reachable` is derived at read time from the live
  // adapter, not a cached bit mirrored across attach/detach handlers. A
  // session with a connected CLI adapter reports reachable=true; one with no
  // adapter reports false. Mutation-resistant: reverting to a stored field
  // that the attach path forgets to set would flip the connected assertion.
  it("getSessionMemoryStats derives reachable from the live adapter", () => {
    const cli = makeCliSocket("diag-reach");
    bridge.handleCLIOpen(cli, "diag-reach");
    bridge.getOrCreateSession("diag-noadapter");

    const stats = bridge.getSessionMemoryStats();
    const reachStat = stats.find((s) => s.id === "diag-reach");
    const noAdapterStat = stats.find((s) => s.id === "diag-noadapter");
    expect(reachStat?.reachable).toBe(true);
    expect(noAdapterStat?.reachable).toBe(false);
  });

  it("companionBus message:assistant: unsubscribe function removes the listener", async () => {
    // After event bus migration, per-session listeners are registered via
    // companionBus.on("message:assistant", ...) with a sessionId filter.
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");

    const listener = vi.fn();
    const unsubscribe = companionBus.on("message:assistant", ({ sessionId, message }) => {
      if (sessionId === "s1") listener(message);
    });

    // Send an assistant message — listener should fire
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: { id: "m1", type: "message", role: "assistant", model: "claude", content: [], stop_reason: "end_turn", usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
      parent_tool_use_id: null,
      uuid: "uuid-unsub-1",
      session_id: "s1",
    }));
    expect(listener).toHaveBeenCalledTimes(1);

    // Unsubscribe and send another — listener should NOT fire again
    unsubscribe();
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: { id: "m2", type: "message", role: "assistant", model: "claude", content: [], stop_reason: "end_turn", usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
      parent_tool_use_id: null,
      uuid: "uuid-unsub-2",
      session_id: "s1",
    }));
    expect(listener).toHaveBeenCalledTimes(1); // Still 1 — unsubscribed
  });

  it("companionBus message:result: unsubscribe function removes the listener", async () => {
    // After event bus migration, per-session listeners are registered via
    // companionBus.on("message:result", ...) with a sessionId filter.
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");

    // First send a user message so onFirstTurnCompleted logic works
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message", content: "test",
    }));

    const listener = vi.fn();
    const unsubscribe = companionBus.on("message:result", ({ sessionId, message }) => {
      if (sessionId === "s1") listener(message);
    });

    // Send a result message — listener should fire
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result", subtype: "success", is_error: false,
      duration_ms: 100, duration_api_ms: 50, num_turns: 1,
      total_cost_usd: 0.01, stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-result-unsub-1", session_id: "s1",
    }));
    expect(listener).toHaveBeenCalledTimes(1);

    // Unsubscribe and send another — listener should NOT fire again
    unsubscribe();
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result", subtype: "success", is_error: false,
      duration_ms: 200, duration_api_ms: 100, num_turns: 2,
      total_cost_usd: 0.02, stop_reason: "end_turn",
      usage: { input_tokens: 20, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      uuid: "uuid-result-unsub-2", session_id: "s1",
    }));
    expect(listener).toHaveBeenCalledTimes(1); // Still 1 — unsubscribed
  });

  it("getCodexRateLimits returns null for unknown session", () => {
    // Covers the early-return path when session doesn't exist.
    expect(bridge.getCodexRateLimits("nonexistent")).toBeNull();
  });

  it("getCodexRateLimits returns null when no codex adapter", () => {
    // Covers the path where session exists but has no codex adapter.
    bridge.getOrCreateSession("no-adapter");
    expect(bridge.getCodexRateLimits("no-adapter")).toBeNull();
  });

  it("broadcastToSession is a no-op for unknown session", () => {
    // Covers the early-return path when session doesn't exist.
    expect(() => bridge.broadcastToSession("nonexistent", { type: "cli_connected" })).not.toThrow();
  });

  it("broadcastToSession sends to connected browsers", () => {
    // Covers the happy path: session exists and has browsers.
    const browser = makeBrowserSocket("bcast");
    bridge.getOrCreateSession("bcast");
    bridge.handleBrowserOpen(browser, "bcast");
    bridge.broadcastToSession("bcast", { type: "cli_connected" });
    expect(browser.send).toHaveBeenCalled();
  });

  it("setRecorder stores the recorder reference", () => {
    // Covers the setRecorder setter (line 165).
    const fakeRecorder = { start: vi.fn(), stop: vi.fn() } as any;
    bridge.setRecorder(fakeRecorder);
    expect((bridge as any).recorder).toBe(fakeRecorder);
  });
});

// ─── set_ai_validation browser message ──────────────────────────────────────

describe("set_ai_validation browser message", () => {
  it("updates AI validation settings and broadcasts session_update", () => {
    // When a browser sends set_ai_validation, the bridge should update the
    // session state and broadcast the new settings to all connected browsers.
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.handleBrowserMessage(
      browser,
      JSON.stringify({
        type: "set_ai_validation",
        aiValidationEnabled: true,
        aiValidationAutoApprove: true,
        aiValidationAutoDeny: false,
      }),
    );

    const session = bridge.getSession("s1")!;
    expect(session.state.aiValidationEnabled).toBe(true);
    expect(session.state.aiValidationAutoApprove).toBe(true);
    expect(session.state.aiValidationAutoDeny).toBe(false);

    // Should have broadcast session_update with the new AI validation settings
    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const updateMsg = calls.find((c: any) => c.type === "session_update");
    expect(updateMsg).toBeDefined();
    expect(updateMsg.session.aiValidationEnabled).toBe(true);
    expect(updateMsg.session.aiValidationAutoApprove).toBe(true);
    expect(updateMsg.session.aiValidationAutoDeny).toBe(false);
  });

  it("does not forward set_ai_validation to CLI backend", () => {
    // set_ai_validation is a bridge-level message that should never be
    // sent to the CLI. Verify the CLI socket does not receive it.
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");
    cli.send.mockClear();

    bridge.handleBrowserMessage(
      browser,
      JSON.stringify({
        type: "set_ai_validation",
        aiValidationEnabled: true,
      }),
    );

    // CLI should not have received any messages after clearing
    const cliCalls = cli.send.mock.calls.map(([arg]: [string]) => arg);
    const aiMsg = cliCalls.find((s: string) => s.includes("set_ai_validation"));
    expect(aiMsg).toBeUndefined();
  });
});

// ─── Idle kill watchdog ─────────────────────────────────────────────────────

describe("Idle kill watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts watchdog when last browser disconnects and emits idle-kill after threshold", () => {
    // When the last browser disconnects, the bridge should start a periodic
    // idle check. If no CLI activity occurs for IDLE_KILL_THRESHOLD_MS and
    // no browser reconnects, the session:idle-kill event should fire.
    const idleKillHandler = vi.fn();
    companionBus.on("session:idle-kill", idleKillHandler);

    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");

    // Disconnect the browser — should start idle watchdog
    bridge.handleBrowserClose(browser);

    // Advance past the idle kill threshold (default 24h) + check interval (60s)
    // The watchdog checks every 60s, so we need to advance enough for:
    // 1) The idle threshold to be exceeded (24h)
    // 2) A check interval to fire
    vi.advanceTimersByTime(24 * 60 * 60_000 + 60_000);

    expect(idleKillHandler).toHaveBeenCalledWith({ sessionId: "s1" });
  });

  it("cancels watchdog when browser reconnects before idle threshold", () => {
    // If a browser reconnects before the idle threshold, the watchdog
    // should be cancelled and no idle-kill event should fire.
    const idleKillHandler = vi.fn();
    companionBus.on("session:idle-kill", idleKillHandler);

    const cli = makeCliSocket("s1");
    const browser1 = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser1, "s1");

    // Disconnect browser — starts watchdog
    bridge.handleBrowserClose(browser1);

    // Advance a bit (5 min) but not past threshold
    vi.advanceTimersByTime(5 * 60_000);

    // Reconnect a browser — should cancel watchdog
    const browser2 = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser2, "s1");

    // Advance well past the 24h threshold
    vi.advanceTimersByTime(25 * 60 * 60_000);

    // Should NOT have triggered idle kill
    expect(idleKillHandler).not.toHaveBeenCalled();
  });

  it("checkIdleKill stops watchdog if session is removed", () => {
    // If the session is removed while the watchdog is running (e.g. user
    // deleted it), the watchdog should clean itself up on the next tick.
    const idleKillHandler = vi.fn();
    companionBus.on("session:idle-kill", idleKillHandler);

    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");

    // Disconnect browser — starts watchdog
    bridge.handleBrowserClose(browser);

    // Remove session while watchdog is active
    bridge.removeSession("s1");

    // Advance past 24h threshold + check interval
    vi.advanceTimersByTime(24 * 60 * 60_000 + 60_000);

    // Should NOT fire idle-kill because session was removed
    expect(idleKillHandler).not.toHaveBeenCalled();
  });

  it("checkIdleKill stops watchdog if browser reconnects before check fires", () => {
    // Edge case: browser reconnects between check intervals. The next
    // check should see browserSockets.size > 0 and cancel the watchdog.
    const idleKillHandler = vi.fn();
    companionBus.on("session:idle-kill", idleKillHandler);

    const cli = makeCliSocket("s1");
    const browser1 = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser1, "s1");

    // Disconnect browser
    bridge.handleBrowserClose(browser1);

    // Advance 10 min (past one check interval but under threshold)
    vi.advanceTimersByTime(10 * 60_000);

    // Manually add a browser socket directly to simulate reconnect
    // without calling handleBrowserOpen (which would cancel watchdog)
    const session = bridge.getSession("s1")!;
    const browser2 = makeBrowserSocket("s1");
    session.browserSockets.add(browser2);

    // Advance past 24h threshold
    vi.advanceTimersByTime(24 * 60 * 60_000);

    // Watchdog should have noticed the browser and cancelled itself
    expect(idleKillHandler).not.toHaveBeenCalled();
  });
});

// ─── injectMcpSetServers ────────────────────────────────────────────────────

describe("injectMcpSetServers", () => {
  it("sends mcp_set_servers to backend adapter", () => {
    // When injectMcpSetServers is called on a connected session, it should
    // forward the MCP server configuration to the backend adapter.
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    const servers = { "test-mcp": { command: "test-cmd", args: [] } } as any;
    bridge.injectMcpSetServers("s1", servers);

    // The CLI socket should have received the mcp_set_servers message
    const calls = cli.send.mock.calls.map(([arg]: [string]) => arg);
    const mcpMsg = calls.find((s: string) => s.includes("mcp_set_servers"));
    expect(mcpMsg).toBeDefined();
  });

  it("is a no-op for nonexistent session", () => {
    // Should log an error but not throw.
    expect(() => bridge.injectMcpSetServers("nonexistent", {})).not.toThrow();
  });
});

// ─── sendInitializeKickoff ────────────────────────────────────────────────────

describe("sendInitializeKickoff", () => {
  // Validates the bootstrap fix for Council Mode observers (and the latent
  // orchestrator fragility): Claude Code CLI in `--print -p stream-json` mode
  // does not emit `system` init until it receives a `user` frame on stdin.
  //
  // 2026-09-20 update: the prior implementation sent `control_request{initialize}`
  // at kickoff — that frame is accepted by CLI 2.1.265+ but does NOT trigger
  // the `system.init` emit (verified on aura-companion prod across 2.1.263,
  // 2.1.265, 2.1.266, 2.1.278 — recording showed `control_response{success}`
  // arriving but no `system.init` frame). The kickoff now sends a probe `user`
  // frame followed by `control_request{interrupt}`: CLI reads the user frame,
  // emits `system.init`, and the interrupt aborts before an API call generates
  // an assistant reply. See `sendInitializeKickoff` JSDoc for full rationale.
  it("sends probe user frame + interrupt to force system.init emit when no user message queued", () => {
    vi.useFakeTimers();
    try {
      const cli = makeCliSocket("s1");
      bridge.handleCLIOpen(cli, "s1");

      const initialCalls = cli.send.mock.calls.map(([arg]: [string]) => arg);
      const probeMsg = initialCalls.find((s: string) => {
        try {
          const j = JSON.parse(s.trim());
          return j.type === "user";
        } catch { return false; }
      });
      expect(probeMsg).toBeDefined();
      const probeParsed = JSON.parse(probeMsg!.trim());
      expect(probeParsed.message.role).toBe("user");
      expect(probeParsed.message.content).toContain("Aura Companion init probe");
      // The marker must not ask for silence: the CLI folds the next real
      // prompt into the same turn, and "do not respond" used to make the
      // model answer the user's message with "No response requested."
      expect(probeParsed.message.content).not.toMatch(/do not respond|don't respond|no response/i);
      expect(probeParsed.message.content).toMatch(/answer any user message that follows normally/);

      // The interrupt is no longer a blind timer (it cancelled a cron turn the
      // resumed CLI had started first — prod 40f03a1e 2026-10-15/16). With no
      // CLI output yet, time alone writes no interrupt.
      vi.advanceTimersByTime(5_000);
      const beforeInterrupt = cli.send.mock.calls.map(([arg]: [string]) => arg);
      const noInterruptYet = beforeInterrupt.find((s: string) => {
        try {
          const j = JSON.parse(s.trim());
          return j.type === "control_request" && j.request?.subtype === "interrupt";
        } catch { return false; }
      });
      expect(noInterruptYet).toBeUndefined();

      // Legacy CLI (no command_lifecycle frames): system.init is the trigger,
      // then AURA_INIT_PROBE_INTERRUPT_DELAY_MS grace.
      bridge.handleCLIMessage(cli, makeInitMsg() + "\n");
      vi.advanceTimersByTime(250);
      const afterInterrupt = cli.send.mock.calls.map(([arg]: [string]) => arg);
      const interruptMsg = afterInterrupt.find((s: string) => {
        try {
          const j = JSON.parse(s.trim());
          return j.type === "control_request" && j.request?.subtype === "interrupt";
        } catch { return false; }
      });
      expect(interruptMsg).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips probe user frame when a real user message is already queued", () => {
    // If the browser sent a user_message before the CLI socket opened,
    // that message is queued in `session.pendingMessages` and will be
    // flushed by `handleCLIOpen`. That real frame naturally triggers CLI
    // init emit, so the probe would be redundant transcript pollution.
    vi.useFakeTimers();
    try {
      const session = bridge.getOrCreateSession("s-queued", "claude");
      session.pendingMessages.push(
        JSON.stringify({ type: "user_message", client_msg_id: "cm-1", text: "hello" }),
      );
      const cli = makeCliSocket("s-queued");
      bridge.handleCLIOpen(cli, "s-queued");

      // Advance past the interrupt delay so we'd catch a stray interrupt.
      vi.advanceTimersByTime(500);
      const calls = cli.send.mock.calls.map(([arg]: [string]) => arg);
      const probeFrame = calls.find((s: string) => {
        try {
          const j = JSON.parse(s.trim());
          return j.type === "user" && String(j.message?.content ?? "").includes("Aura Companion init probe");
        } catch { return false; }
      });
      const interruptFrame = calls.find((s: string) => {
        try {
          const j = JSON.parse(s.trim());
          return j.type === "control_request" && j.request?.subtype === "interrupt";
        } catch { return false; }
      });
      expect(probeFrame).toBeUndefined();
      expect(interruptFrame).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still sends control_request{initialize, appendSystemPrompt} when a pending prompt is set", () => {
    // The `appendSystemPrompt` side effect of the initialize control_request
    // still works even though init emit doesn't come from it. Preserved so
    // agent-executor / Linear / OBS-STOP-1 paths keep working.
    vi.useFakeTimers();
    try {
      const session = bridge.getOrCreateSession("s-prompt", "claude");
      session.pendingSystemPromptInjection = "You are a helpful assistant.";
      const cli = makeCliSocket("s-prompt");
      bridge.handleCLIOpen(cli, "s-prompt");

      const calls = cli.send.mock.calls.map(([arg]: [string]) => arg);
      const initCtrl = calls.find((s: string) => {
        try {
          const j = JSON.parse(s.trim());
          return (
            j.type === "control_request" &&
            j.request?.subtype === "initialize" &&
            typeof j.request?.appendSystemPrompt === "string"
          );
        } catch { return false; }
      });
      expect(initCtrl).toBeDefined();
      const parsed = JSON.parse(initCtrl!.trim());
      expect(parsed.request.appendSystemPrompt).toBe("You are a helpful assistant.");
      // Slot cleared so a subsequent injectSystemPrompt takes the
      // direct-send path, not the buffered-kickoff path.
      expect(session.pendingSystemPromptInjection).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is a no-op for nonexistent session", () => {
    expect(() => bridge.sendInitializeKickoff("nonexistent")).not.toThrow();
  });

  it("harmlessly drops the interrupt if the session is torn down before the delay elapses", () => {
    // Regression guard: the interrupt timer fires against a session id
    // that may have been removed. The scheduled callback must guard
    // against `sessions.get(sessionId) == undefined` and not throw.
    vi.useFakeTimers();
    try {
      const cli = makeCliSocket("s-tornoff");
      bridge.handleCLIOpen(cli, "s-tornoff");
      // Mid-delay: nuke the session state.
      (bridge as unknown as { sessions: Map<string, unknown> }).sessions.delete(
        "s-tornoff",
      );
      expect(() => vi.advanceTimersByTime(500)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── Council Mode — synthetic group_created hydration on browser subscribe ──

describe("handleBrowserOpen — Council group hydration", () => {
  // Validates Fix B: `group_created` is emitted server-side only at initial
  // createCouncilGroup time, which means a browser that connects later (page
  // reload, second tab, post-server-restart) would never know its two
  // sessions are paired — Sidebar would show two solo entries, ObserverPanel
  // would never mount. handleBrowserOpen now replays a synthetic group_created
  // to the subscribing browser based on the in-memory session pair, with the
  // pairing label derived from each half's backendType.
  it("sends synthetic group_created when subscribing to an orchestrator-role session with a registered counterpart", () => {
    const orch = bridge.getOrCreateSession("s-orch", "claude");
    const obs = bridge.getOrCreateSession("s-obs", "claude");
    orch.state.sessionGroupId = "grp_h1";
    orch.state.sessionGroupRole = "orchestrator";
    obs.state.sessionGroupId = "grp_h1";
    obs.state.sessionGroupRole = "observer";

    const browser = makeBrowserSocket("s-orch");
    bridge.handleBrowserOpen(browser, "s-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const groupMsg = calls.find((c: any) => c.type === "group_created");
    expect(groupMsg).toBeDefined();
    expect(groupMsg.sessionGroupId).toBe("grp_h1");
    expect(groupMsg.primarySessionId).toBe("s-orch");
    expect(groupMsg.observerSessionId).toBe("s-obs");
    expect(groupMsg.pairing).toBe("claude+claude");
  });

  it("derives primary/observer correctly when the browser connects to the observer half", () => {
    // Subscribing TO the observer should still yield a payload where
    // primarySessionId points at the orchestrator (not the subscriber).
    const orch = bridge.getOrCreateSession("o-orch", "claude");
    const obs = bridge.getOrCreateSession("o-obs", "claude");
    orch.state.sessionGroupId = "grp_h2";
    orch.state.sessionGroupRole = "orchestrator";
    obs.state.sessionGroupId = "grp_h2";
    obs.state.sessionGroupRole = "observer";

    const browser = makeBrowserSocket("o-obs");
    bridge.handleBrowserOpen(browser, "o-obs");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const groupMsg = calls.find((c: any) => c.type === "group_created");
    expect(groupMsg).toBeDefined();
    expect(groupMsg.primarySessionId).toBe("o-orch");
    expect(groupMsg.observerSessionId).toBe("o-obs");
  });

  it("emits claude+codex pairing label for cross-family pairs", () => {
    const orch = bridge.getOrCreateSession("x-orch", "claude");
    const obs = bridge.getOrCreateSession("x-obs", "codex");
    orch.state.sessionGroupId = "grp_xp";
    orch.state.sessionGroupRole = "orchestrator";
    obs.state.sessionGroupId = "grp_xp";
    obs.state.sessionGroupRole = "observer";

    const browser = makeBrowserSocket("x-orch");
    bridge.handleBrowserOpen(browser, "x-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const groupMsg = calls.find((c: any) => c.type === "group_created");
    expect(groupMsg?.pairing).toBe("claude+codex");
  });

  it("does NOT send group_created for a session without sessionGroupId", () => {
    // Plain solo session: hydration path must skip cleanly.
    bridge.getOrCreateSession("solo-x", "claude");
    const browser = makeBrowserSocket("solo-x");
    bridge.handleBrowserOpen(browser, "solo-x");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const groupMsg = calls.find((c: any) => c.type === "group_created");
    expect(groupMsg).toBeUndefined();
  });

  it("does NOT send group_created when the counterpart half is not yet registered", () => {
    // Partial-pair: only orchestrator is registered (e.g. observer's CLI
    // socket hasn't reconnected yet after restart). The browser will rehydrate
    // on a future reconnect once the counterpart lands.
    const orch = bridge.getOrCreateSession("p-orch", "claude");
    orch.state.sessionGroupId = "grp_partial";
    orch.state.sessionGroupRole = "orchestrator";

    const browser = makeBrowserSocket("p-orch");
    bridge.handleBrowserOpen(browser, "p-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const groupMsg = calls.find((c: any) => c.type === "group_created");
    expect(groupMsg).toBeUndefined();
  });

  it("sends group_created BEFORE message_history so the council slice is hydrated when conversation replays", () => {
    // Order matters: ObserverPanel mounts on receipt of group_created, and
    // some observer-targeted history events (group_checkpoint, observer_review)
    // require the panel to exist before they dispatch into the slice. Test
    // the actual ordering on the wire — not just presence.
    const orch = bridge.getOrCreateSession("ord-orch", "claude");
    const obs = bridge.getOrCreateSession("ord-obs", "claude");
    orch.state.sessionGroupId = "grp_ord";
    orch.state.sessionGroupRole = "orchestrator";
    obs.state.sessionGroupId = "grp_ord";
    obs.state.sessionGroupRole = "observer";
    // Seed minimal message history so handleBrowserOpen sends a message_history
    // frame after session_init.
    orch.messageHistory.push({ type: "cli_connected" } as any);

    const browser = makeBrowserSocket("ord-orch");
    bridge.handleBrowserOpen(browser, "ord-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    const groupIdx = calls.findIndex((c: any) => c.type === "group_created");
    const historyIdx = calls.findIndex((c: any) => c.type === "message_history");
    expect(groupIdx).toBeGreaterThanOrEqual(0);
    expect(historyIdx).toBeGreaterThanOrEqual(0);
    expect(groupIdx).toBeLessThan(historyIdx);
  });

  // ─── Archived-half ghost-group regression ────────────────────────────────
  // Bug: archiving a Council pair kills both CLIs + drops the group from the
  // coordinator, but the bridge Session objects linger in `this.sessions`
  // (archive keeps the disk row for unarchive). A browser reconnecting to an
  // archived half would replay a synthetic `group_created` (status hardcoded
  // "active"), resurrecting a ghost group the orchestrator no longer tracks —
  // the UI re-adds it as active (the "мерцание"/flicker) and then 404s on
  // `GET /groups/:id/findings`. The archived guard in deriveGroupCreatedForBrowser
  // must suppress the synthetic frame; the guard in handleBrowserOpen must
  // suppress the spurious `cli_disconnected` that renders "reconnecting".
  it("does NOT replay synthetic group_created when the subscribed half is archived", () => {
    const orch = bridge.getOrCreateSession("a-orch", "claude");
    const obs = bridge.getOrCreateSession("a-obs", "claude");
    orch.state.sessionGroupId = "grp_arch";
    orch.state.sessionGroupRole = "orchestrator";
    obs.state.sessionGroupId = "grp_arch";
    obs.state.sessionGroupRole = "observer";

    // Sanity: a live pair WOULD hydrate.
    const liveBrowser = makeBrowserSocket("a-orch");
    bridge.handleBrowserOpen(liveBrowser, "a-orch");
    expect(
      liveBrowser.send.mock.calls
        .map(([arg]: [string]) => JSON.parse(arg))
        .find((c: any) => c.type === "group_created"),
    ).toBeDefined();
    bridge.handleBrowserClose(liveBrowser);

    // Archive the orchestrator half (the chokepoint sets session.archived).
    bridge.trimArchivedSessionMemory("a-orch");

    const browser = makeBrowserSocket("a-orch");
    bridge.handleBrowserOpen(browser, "a-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "group_created")).toBeUndefined();
  });

  it("does NOT replay synthetic group_created when the counterpart half is archived", () => {
    // Asymmetric archive: only the observer half got trimmed. The orchestrator
    // half is still un-archived in the Map, but its group is gone — the
    // counterpart.archived guard must still suppress the ghost.
    const orch = bridge.getOrCreateSession("c-orch", "claude");
    const obs = bridge.getOrCreateSession("c-obs", "claude");
    orch.state.sessionGroupId = "grp_carch";
    orch.state.sessionGroupRole = "orchestrator";
    obs.state.sessionGroupId = "grp_carch";
    obs.state.sessionGroupRole = "observer";

    bridge.trimArchivedSessionMemory("c-obs");

    const browser = makeBrowserSocket("c-orch");
    bridge.handleBrowserOpen(browser, "c-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "group_created")).toBeUndefined();
  });

  it("does NOT send cli_disconnected when reconnecting to an archived half with a dead backend", () => {
    // An archived session's backend is dead by design. Without the archived
    // guard in handleBrowserOpen, the missing backendAdapter would emit
    // `cli_disconnected`, which the UI renders as a "reconnecting" flap.
    const relaunchCb = vi.fn();
    companionBus.on("session:relaunch-needed", ({ sessionId }) => relaunchCb(sessionId));

    const session = bridge.getOrCreateSession("d-orch", "claude");
    session.state.sessionGroupId = "grp_dead";
    session.state.sessionGroupRole = "orchestrator";
    // No backendAdapter attached → backendConnected is false.
    bridge.trimArchivedSessionMemory("d-orch");

    const browser = makeBrowserSocket("d-orch");
    bridge.handleBrowserOpen(browser, "d-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "cli_disconnected")).toBeUndefined();
    expect(relaunchCb).not.toHaveBeenCalled();
  });

  it("markSessionUnarchived re-enables synthetic group_created hydration", () => {
    // Unarchiving must clear the bridge-local archived bit so a re-activated
    // pair once again hydrates group state on browser reconnect.
    const orch = bridge.getOrCreateSession("u-orch", "claude");
    const obs = bridge.getOrCreateSession("u-obs", "claude");
    orch.state.sessionGroupId = "grp_un";
    orch.state.sessionGroupRole = "orchestrator";
    obs.state.sessionGroupId = "grp_un";
    obs.state.sessionGroupRole = "observer";

    bridge.trimArchivedSessionMemory("u-orch");
    bridge.trimArchivedSessionMemory("u-obs");
    bridge.markSessionUnarchived("u-orch");
    bridge.markSessionUnarchived("u-obs");

    const browser = makeBrowserSocket("u-orch");
    bridge.handleBrowserOpen(browser, "u-orch");

    const calls = browser.send.mock.calls.map(([arg]: [string]) => JSON.parse(arg));
    expect(calls.find((c: any) => c.type === "group_created")).toBeDefined();
  });
});

// ─── injectSystemPrompt ─────────────────────────────────────────────────────

describe("injectSystemPrompt", () => {
  it("sends initialize control_request to ClaudeAdapter", () => {
    // When injectSystemPrompt is called on a Claude session, it should
    // send a raw NDJSON control_request with the appendSystemPrompt.
    const cli = makeCliSocket("s1");
    bridge.handleCLIOpen(cli, "s1");

    bridge.injectSystemPrompt("s1", "You are a helpful assistant.");

    // The CLI socket should have received the control_request
    const calls = cli.send.mock.calls.map(([arg]: [string]) => arg);
    const initMsg = calls.find((s: string) => s.includes("appendSystemPrompt"));
    expect(initMsg).toBeDefined();
    const parsed = JSON.parse(initMsg!.trim());
    expect(parsed.type).toBe("control_request");
    expect(parsed.request.subtype).toBe("initialize");
    expect(parsed.request.appendSystemPrompt).toBe("You are a helpful assistant.");
  });

  it("is a no-op for nonexistent session", () => {
    // Should log an error but not throw.
    expect(() => bridge.injectSystemPrompt("nonexistent", "prompt")).not.toThrow();
  });
});

// ─── User message during initialization ──────────────────────────────────────

describe("User message during initializing phase", () => {
  it("transitions to streaming and forwards user_message when session is initializing", () => {
    // Simulate a session where the CLI socket has connected (initializing)
    // but the system.init message hasn't arrived yet (so not "ready").
    // The message should still be forwarded to the adapter's internal queue
    // rather than being dropped, so the user doesn't have to resend.
    const cli = makeCliSocket("s1");
    const browser = makeBrowserSocket("s1");
    bridge.handleCLIOpen(cli, "s1");
    bridge.handleBrowserOpen(browser, "s1");

    // Session should be in "initializing" phase after CLI connects
    const session = bridge.getSession("s1")!;
    expect(session.stateMachine.phase).toBe("initializing");

    // Send a user message while still initializing
    cli.send.mockClear();
    bridge.handleBrowserMessage(browser, JSON.stringify({
      type: "user_message",
      content: "Hello while initializing",
    }));

    // The message IS forwarded to the CLI adapter (which queues internally)
    expect(cli.send).toHaveBeenCalledTimes(1);

    // The message should be in the history (user typed it)
    const userMsgs = session.messageHistory.filter((m) => m.type === "user_message");
    expect(userMsgs.length).toBe(1);

    // State machine transitions to streaming — the adapter queues the
    // message internally until the backend is ready.
    expect(session.stateMachine.phase).toBe("streaming");
  });
});

// ─── Browser heartbeat ───────────────────────────────────────────────────────
// Validates the application-level keep_alive frame that prevents mobile
// carriers and proxies from silently killing idle browser WebSockets
// (which surfaces as code=1006 and triggers a reconnect storm).

describe("Browser heartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    bridge.stopBrowserHeartbeat();
    vi.useRealTimers();
  });

  it("sends keep_alive to every browser socket on the interval", () => {
    const browser1 = makeBrowserSocket("s1");
    const browser2 = makeBrowserSocket("s2");
    bridge.handleBrowserOpen(browser1, "s1");
    bridge.handleBrowserOpen(browser2, "s2");
    browser1.send.mockClear();
    browser2.send.mockClear();

    bridge.startBrowserHeartbeat();

    // Advance past the 25s interval — both browsers should receive keep_alive.
    vi.advanceTimersByTime(25_000);

    const isKeepAlive = (calls: any[][]) =>
      calls.some(([arg]) => JSON.parse(arg as string).type === "keep_alive");
    expect(isKeepAlive(browser1.send.mock.calls)).toBe(true);
    expect(isKeepAlive(browser2.send.mock.calls)).toBe(true);
  });

  it("keep_alive frame has no seq and is not stored in history or event buffer", () => {
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    const session = bridge.getSession("s1")!;
    const historyBefore = session.messageHistory.length;
    const bufferBefore = session.eventBuffer.length;
    browser.send.mockClear();

    bridge.startBrowserHeartbeat();
    vi.advanceTimersByTime(25_000);

    const heartbeat = browser.send.mock.calls
      .map(([arg]: [string]) => JSON.parse(arg))
      .find((m: any) => m.type === "keep_alive");
    expect(heartbeat).toBeDefined();
    // Bypasses sequencing — must not consume a seq number that browsers
    // would then ack and re-request on reconnect.
    expect(heartbeat.seq).toBeUndefined();
    expect(session.messageHistory.length).toBe(historyBefore);
    expect(session.eventBuffer.length).toBe(bufferBefore);
  });

  it("skips sessions with no connected browsers", () => {
    bridge.getOrCreateSession("orphan");
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.startBrowserHeartbeat();
    expect(() => vi.advanceTimersByTime(25_000)).not.toThrow();

    expect(browser.send).toHaveBeenCalled();
  });

  it("stopBrowserHeartbeat halts further keep_alive frames", () => {
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.startBrowserHeartbeat();
    vi.advanceTimersByTime(25_000);
    const sentAfterFirstTick = browser.send.mock.calls.length;

    bridge.stopBrowserHeartbeat();
    vi.advanceTimersByTime(60_000);

    expect(browser.send.mock.calls.length).toBe(sentAfterFirstTick);
  });
});

// ─── flushInterruptedStreamsForShutdown (PLAN Task 12-v) ──────────────────

describe("flushInterruptedStreamsForShutdown", () => {
  it("synthesises interrupted assistant frames for every session with in-flight text", () => {
    // Multi-session shutdown scenario: two concurrent sessions, both
    // mid-stream. SIGTERM arrives. Each must get its own interrupted
    // bubble appended to history so the next mount renders the cut
    // explicitly rather than silently losing the partial reply.
    const sessionA = bridge.getOrCreateSession("shutdown-A");
    const sessionB = bridge.getOrCreateSession("shutdown-B");

    sessionA.streamingAssistant = {
      id: "msg-a",
      text: "Partial answer from session A.",
      parentToolUseId: null,
      model: "claude-sonnet-4-6",
      startedAt: Date.now(),
    };
    sessionB.streamingAssistant = {
      id: "msg-b",
      text: "Another partial answer from session B.",
      parentToolUseId: null,
      model: "claude-sonnet-4-6",
      startedAt: Date.now(),
    };

    const count = bridge.flushInterruptedStreamsForShutdown();
    expect(count).toBe(2);

    // History grew by exactly one interrupted assistant frame per session.
    const aHistory = sessionA.messageHistory;
    const bHistory = sessionB.messageHistory;
    const aLast = aHistory[aHistory.length - 1];
    const bLast = bHistory[bHistory.length - 1];
    expect(aLast.type).toBe("assistant");
    expect(bLast.type).toBe("assistant");
    if (aLast.type === "assistant") expect(aLast.streamStatus).toBe("interrupted");
    if (bLast.type === "assistant") expect(bLast.streamStatus).toBe("interrupted");

    // Both trackers cleared — post-shutdown invariant.
    expect(sessionA.streamingAssistant).toBeNull();
    expect(sessionB.streamingAssistant).toBeNull();
  });

  it("clears empty-text trackers without synthesising a bubble", () => {
    // A session that just received `message_start` but no deltas before
    // shutdown should NOT get a fabricated empty bubble — but the
    // tracker still needs clearing so the post-shutdown invariant holds.
    const session = bridge.getOrCreateSession("shutdown-empty");
    session.streamingAssistant = {
      id: "msg-empty",
      text: "",
      parentToolUseId: null,
      startedAt: Date.now(),
    };

    const count = bridge.flushInterruptedStreamsForShutdown();
    expect(count).toBe(0);
    expect(session.streamingAssistant).toBeNull();
    // No new history entries from a zero-text flush.
    expect(session.messageHistory).toHaveLength(0);
  });

  it("is a no-op when no sessions have in-flight streams", () => {
    // Quiet shutdown — no streaming activity at all. Must report 0 and
    // not mutate any session history.
    bridge.getOrCreateSession("quiet-1");
    bridge.getOrCreateSession("quiet-2");
    const count = bridge.flushInterruptedStreamsForShutdown();
    expect(count).toBe(0);
  });

  it("is idempotent on repeated invocation", () => {
    // Re-running shutdown flush (e.g. SIGTERM after SIGINT during cleanup)
    // must not double-synthesise an interrupted bubble or undo the
    // tracker clear.
    const session = bridge.getOrCreateSession("idempo");
    session.streamingAssistant = {
      id: "msg-idempo",
      text: "Some partial.",
      parentToolUseId: null,
      startedAt: Date.now(),
    };

    const first = bridge.flushInterruptedStreamsForShutdown();
    const second = bridge.flushInterruptedStreamsForShutdown();
    expect(first).toBe(1);
    expect(second).toBe(0);
    // Exactly one interrupted frame in history — not two.
    const interruptedFrames = session.messageHistory.filter(
      (m) => m.type === "assistant" && m.streamStatus === "interrupted",
    );
    expect(interruptedFrames).toHaveLength(1);
  });
});

// ─── countDistinctBrowsers (Variant-2 presence headcount) ─────────────────────

describe("countDistinctBrowsers", () => {
  function makeBrowserSocketWithClient(sessionId: string, clientId?: string) {
    return createMockSocket({ kind: "browser", sessionId, clientId });
  }

  it("returns 0 when no browser is connected", () => {
    expect(bridge.countDistinctBrowsers()).toBe(0);
  });

  // The whole point of Variant-2: one human viewing N sessions holds N sockets
  // (one per session) but sends the SAME clientId, so they must collapse to 1 —
  // unlike countConnectedBrowsers which sums the raw sockets.
  it("collapses one human's N session-sockets (same clientId) to 1", () => {
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s1", "human-A"), "s1");
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s2", "human-A"), "s2");
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s3", "human-A"), "s3");

    expect(bridge.countConnectedBrowsers()).toBe(3);
    expect(bridge.countDistinctBrowsers()).toBe(1);
  });

  it("counts distinct clientIds as distinct people", () => {
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s1", "human-A"), "s1");
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s1", "human-B"), "s1");
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s2", "human-A"), "s2");

    // A + B distinct; A's second socket dedupes → 2 people.
    expect(bridge.countDistinctBrowsers()).toBe(2);
  });

  // Sockets without a clientId are non-human server-side consumers of the
  // browser WS surface (Council orchestrator/observer, agent sessions) — only
  // real browsers mint a clientId. They must be EXCLUDED so agent connections
  // don't inflate the global "people online" headcount above real humans.
  it("excludes clientId-less (agent/non-browser) sockets from the headcount", () => {
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s1"), "s1");
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s2"), "s2");
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s3", "human-A"), "s3");

    // 2 clientId-less agents excluded, only the 1 real browser counts.
    expect(bridge.countDistinctBrowsers()).toBe(1);
  });

  // With no real browsers at all (only agent connections), the headcount is 0 —
  // the presence-ping loop then treats the install as "nobody looking" and
  // sends nothing, so agent-only installs don't appear in the global count.
  it("returns 0 when only clientId-less agent sockets are connected", () => {
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s1"), "s1");
    bridge.handleBrowserOpen(makeBrowserSocketWithClient("s2"), "s2");

    expect(bridge.countDistinctBrowsers()).toBe(0);
  });
});

// WS-3 A-1 (prompt-cache audit C-5): a mid-session initialize{appendSystemPrompt}
// rewrites the system prompt and busts the CLI's whole prompt-cache prefix.
// The guard must refuse injection once the conversation has a user turn.
// History stores user turns as type "user_message" — the first version of the
// guard checked "user" and was a silent no-op; this pins the real tag.
describe("injectSystemPrompt mid-session guard (WS-3 A-1)", () => {
  it("buffers the prompt for kickoff when no user turn exists yet", () => {
    const session = bridge.getOrCreateSession("s-guard-1");
    bridge.injectSystemPrompt("s-guard-1", "extra context");
    expect(session.pendingSystemPromptInjection).toBe("extra context");
  });

  it("refuses injection once the conversation has a user_message turn", () => {
    const session = bridge.getOrCreateSession("s-guard-2");
    session.messageHistory.push({
      type: "user_message",
      content: "hi",
      timestamp: Date.now(),
    } as never);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    bridge.injectSystemPrompt("s-guard-2", "late context");
    expect(session.pendingSystemPromptInjection).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("REFUSED"));
    warnSpy.mockRestore();
  });
});

// Session model stays in sync with the model the MAIN session actually runs —
// taken from the main assistant frame (parent_tool_use_id === null), NOT from
// a token-dominance guess over result.modelUsage (which can pick a subagent's
// model). Fixes the stale/alarming label after a /model switch, and persists
// the real model so a relaunch doesn't revert to the spawn-time --model.
describe("session model sync from the main assistant frame", () => {
  /** Build a Claude assistant frame; `parent` null = main turn, non-null = subagent. */
  function assistantFrame(sessionId: string, model: string, parent: string | null, uuid: string): string {
    return JSON.stringify({
      type: "assistant",
      message: {
        id: uuid, type: "message", role: "assistant", model,
        content: [{ type: "text", text: "hi" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: parent,
      uuid,
      session_id: sessionId,
    });
  }

  // Review STOP (PR #367): a model_fallback record must not outlive the
  // fallback. Once the main session CONFIRMS a model other than fallback.to
  // (user picked another model / switched back), the record is cleared,
  // persisted and the clear is broadcast, so every device drops the banner.
  it("clears model_fallback when the confirmed main model moves away from fallback.to", async () => {
    const cli = makeCliSocket("fb1");
    bridge.handleCLIOpen(cli, "fb1");
    const browser = makeBrowserSocket("fb1");
    bridge.handleBrowserOpen(browser, "fb1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "fb1", model: "claude-opus-4-7" }));
    bridge.recordModelFallback("fb1", { from: "claude-opus-4-8", to: "claude-opus-4-7", reason: "unresponsive" });

    // Still on the fallback model → record stays.
    await bridge.handleCLIMessage(cli, assistantFrame("fb1", "claude-opus-4-7", null, "f1"));
    expect(bridge.getSession("fb1")!.state.model_fallback?.to).toBe("claude-opus-4-7");
    // A subagent on another model is NOT a session model change.
    await bridge.handleCLIMessage(cli, assistantFrame("fb1", "claude-haiku-4-5", "tool-1", "f2"));
    expect(bridge.getSession("fb1")!.state.model_fallback).toBeTruthy();

    browser.send.mockClear();
    await bridge.handleCLIMessage(cli, assistantFrame("fb1", "claude-sonnet-4-6", null, "f3"));
    expect(bridge.getSession("fb1")!.state.model_fallback).toBeNull();
    const frames = browser.send.mock.calls.map((c: unknown[]) => JSON.parse(c[0] as string));
    expect(frames).toContainEqual(expect.objectContaining({ type: "session_update", session: { model_fallback: null } }));
  });

  it("dismiss_model_fallback clears the record server-side only for the matching event", async () => {
    // Dismissal used to live only in one browser's localStorage, so another
    // device brought the banner back. Now it clears the shared state — but a
    // stale dismiss (older `at`) never clears a NEWER fallback.
    const browser = makeBrowserSocket("fb2");
    bridge.handleBrowserOpen(browser, "fb2");
    bridge.recordModelFallback("fb2", { from: "a", to: "b", reason: "rejected" });
    const at = bridge.getSession("fb2")!.state.model_fallback!.at;

    await bridge.handleBrowserMessage(browser, JSON.stringify({ type: "dismiss_model_fallback", at: at - 1 }));
    expect(bridge.getSession("fb2")!.state.model_fallback).toBeTruthy();

    browser.send.mockClear();
    await bridge.handleBrowserMessage(browser, JSON.stringify({ type: "dismiss_model_fallback", at }));
    expect(bridge.getSession("fb2")!.state.model_fallback).toBeNull();
    const frames = browser.send.mock.calls.map((c: unknown[]) => JSON.parse(c[0] as string));
    expect(frames).toContainEqual(expect.objectContaining({ type: "session_update", session: { model_fallback: null } }));
  });

  // Context-overflow handoff: the >= 5 MB advisory lives on session.state so
  // the "Continue in a new session" banner survives a reload (session_init
  // replays it) and live tabs get it as a session_update.
  it("recordContextAdvisory persists on state and broadcasts a session_update", () => {
    const browser = makeBrowserSocket("ca1");
    bridge.handleBrowserOpen(browser, "ca1");
    browser.send.mockClear();
    const ok = bridge.recordContextAdvisory("ca1", { milestoneBytes: 10_000_000, message: "too big", action: "continue_in_new" });
    expect(ok).toBe(true);
    const record = bridge.getSession("ca1")!.state.context_advisory;
    expect(record).toMatchObject({ milestoneBytes: 10_000_000, message: "too big", action: "continue_in_new" });
    expect(typeof record!.at).toBe("number");
    const frames = browser.send.mock.calls.map((c: unknown[]) => JSON.parse(c[0] as string));
    expect(frames).toContainEqual(expect.objectContaining({ type: "session_update", session: { context_advisory: record } }));
  });

  it("recordContextAdvisory never creates a bridge session for an unknown id", () => {
    expect(bridge.recordContextAdvisory("ghost", { milestoneBytes: 5_000_000, message: "m", action: "continue_in_new" })).toBe(false);
    expect(bridge.getSession("ghost")).toBeUndefined();
  });

  it("updates session.state.model to the MAIN assistant frame's model", async () => {
    const cli = makeCliSocket("sm1");
    bridge.handleCLIOpen(cli, "sm1");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm1", model: "claude-fable-5" }));
    expect(bridge.getSession("sm1")!.state.model).toBe("claude-fable-5");

    await bridge.handleCLIMessage(cli, assistantFrame("sm1", "claude-opus-4-8", null, "a1"));
    expect(bridge.getSession("sm1")!.state.model).toBe("claude-opus-4-8");
  });

  it("IGNORES a subagent frame (parent_tool_use_id !== null) — a Task on another model never overwrites the session model", async () => {
    const cli = makeCliSocket("sm2");
    bridge.handleCLIOpen(cli, "sm2");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm2", model: "claude-opus-4-8" }));
    // A subagent frame on haiku must not change the session's model.
    await bridge.handleCLIMessage(cli, assistantFrame("sm2", "claude-haiku-4-5", "toolu_sub", "a2"));
    expect(bridge.getSession("sm2")!.state.model).toBe("claude-opus-4-8");
  });

  it("skips the <synthetic> sentinel (stamped when a model is unavailable)", async () => {
    const cli = makeCliSocket("sm3");
    bridge.handleCLIOpen(cli, "sm3");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm3", model: "claude-opus-4-8" }));
    await bridge.handleCLIMessage(cli, assistantFrame("sm3", "<synthetic>", null, "a3"));
    expect(bridge.getSession("sm3")!.state.model).toBe("claude-opus-4-8");
  });

  it("result.modelUsage drives context% but NOT the model", async () => {
    const cli = makeCliSocket("sm4");
    bridge.handleCLIOpen(cli, "sm4");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm4", model: "claude-opus-4-8" }));
    // Main-thread occupancy (20k of the 200k window below → 10%): context%
    // takes its numerator from the main assistant frame's per-turn usage and
    // only the declared window from result.modelUsage (context-occupancy.ts).
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "assistant",
      message: {
        id: "a4", type: "message", role: "assistant", model: "claude-opus-4-8",
        content: [{ type: "text", text: "hi" }], stop_reason: "end_turn",
        usage: { input_tokens: 20000, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null, uuid: "a4", session_id: "sm4",
    }));
    await bridge.handleCLIMessage(cli, JSON.stringify({
      type: "result", subtype: "success", is_error: false,
      duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0,
      stop_reason: "end_turn", session_id: "sm4", uuid: "r4",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      modelUsage: {
        // Even if a subagent model dominates tokens here, the session model is
        // unchanged — modelUsage is for context%, not model identity.
        "claude-haiku-4-5": { inputTokens: 99999, outputTokens: 200, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200000, maxOutputTokens: 8192, costUSD: 0 },
      },
    }));
    const s = bridge.getSession("sm4")!;
    expect(s.state.model).toBe("claude-opus-4-8");
    expect(s.state.context_used_percent).toBe(10);
  });

  // ── Observed-working models (verified-models.ts) ──────────────────────
  // A successful MAIN-thread turn on model X marks (backend, X) verified so
  // the dropdown stops calling the operator's daily model "Untested". Each
  // test wires a store on a tmp path — never the real ~/.companion file.
  describe("records observed-working models", () => {
    let vmDir: string;
    let store: VerifiedModelStore;
    beforeEach(() => {
      vmDir = mkdtempSync(join(tmpdir(), "ws-bridge-verified-"));
      store = new VerifiedModelStore({ path: join(vmDir, "verified-models.json"), debounceMs: 0 });
      setVerifiedModelStore(store);
    });
    afterEach(() => {
      setVerifiedModelStore(null);
      rmSync(vmDir, { recursive: true, force: true });
    });

    function resultFrame(sessionId: string, ok: boolean): string {
      return JSON.stringify({
        type: "result", subtype: ok ? "success" : "error_during_execution", is_error: !ok,
        duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0,
        stop_reason: "end_turn", session_id: sessionId, uuid: `r-${sessionId}`,
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      });
    }

    it("claude: a successful main-thread turn on an unknown model marks it verified", async () => {
      const cli = makeCliSocket("vm1");
      bridge.handleCLIOpen(cli, "vm1");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "vm1", model: "claude-sonnet-5" }));
      await bridge.handleCLIMessage(cli, assistantFrame("vm1", "claude-sonnet-5", null, "va1"));
      expect(store.has("claude", "claude-sonnet-5")).toBe(false); // not until the turn succeeds
      await bridge.handleCLIMessage(cli, resultFrame("vm1", true));
      expect(store.has("claude", "claude-sonnet-5")).toBe(true);
    });

    it("claude: a failed turn does NOT mark the model verified", async () => {
      const cli = makeCliSocket("vm2");
      bridge.handleCLIOpen(cli, "vm2");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "vm2", model: "claude-sonnet-5" }));
      await bridge.handleCLIMessage(cli, assistantFrame("vm2", "claude-sonnet-5", null, "va2"));
      await bridge.handleCLIMessage(cli, resultFrame("vm2", false));
      expect(store.size()).toBe(0);
    });

    it("claude: a <synthetic> turn (model unavailable) does NOT mark anything verified", async () => {
      const cli = makeCliSocket("vm3");
      bridge.handleCLIOpen(cli, "vm3");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "vm3", model: "claude-opus-9" }));
      await bridge.handleCLIMessage(cli, assistantFrame("vm3", "<synthetic>", null, "va3"));
      await bridge.handleCLIMessage(cli, resultFrame("vm3", true));
      // The init/spawn model alone is not evidence the model works.
      expect(store.size()).toBe(0);
    });

    it("claude: a subagent-only turn does not verify the subagent's model", async () => {
      const cli = makeCliSocket("vm4");
      bridge.handleCLIOpen(cli, "vm4");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "vm4", model: "claude-opus-4-8" }));
      await bridge.handleCLIMessage(cli, assistantFrame("vm4", "claude-haiku-9", "toolu_sub", "va4"));
      await bridge.handleCLIMessage(cli, resultFrame("vm4", true));
      expect(store.has("claude", "claude-haiku-9")).toBe(false);
    });

    it("claude: the observation is per-turn — a later failed turn records nothing new", async () => {
      const cli = makeCliSocket("vm5");
      bridge.handleCLIOpen(cli, "vm5");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "vm5", model: "claude-opus-4-8" }));
      await bridge.handleCLIMessage(cli, assistantFrame("vm5", "claude-sonnet-5", null, "va5"));
      await bridge.handleCLIMessage(cli, resultFrame("vm5", false));
      // Next turn: result with no assistant frame — must not reuse the stale turn model.
      await bridge.handleCLIMessage(cli, resultFrame("vm5", true));
      expect(store.size()).toBe(0);
    });

    // PR #379 review (council observer WARN): CodexAdapter emits a `result`
    // for child (subagent) threads too. Observation must follow the MAIN
    // turn's result only: a subagent result must neither record nor clear it.
    function attachCodex(sessionId: string): (msg: any) => void {
      let cb: ((msg: any) => void) | undefined;
      bridge.attachBackendAdapter(sessionId, {
        isConnected: () => true,
        send: vi.fn(() => true),
        disconnect: async () => {},
        onBrowserMessage: (fn: (msg: any) => void) => { cb = fn; },
        onSessionMeta: () => {},
        onDisconnect: () => {},
        onInitError: () => {},
      } as any, "codex");
      return (msg) => cb!(msg);
    }
    function codexAssistant(model: string) {
      return {
        type: "assistant",
        message: {
          id: `cx-${Math.random()}`, type: "message", role: "assistant", model,
          content: [{ type: "text", text: "ok" }], stop_reason: "end_turn",
          usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
        parent_tool_use_id: null,
        timestamp: Date.now(),
      };
    }
    function codexResult(sessionId: string, ok: boolean, subagent: boolean) {
      const data = JSON.parse(resultFrame(sessionId, ok));
      return { type: "result", data: subagent ? { ...data, subagent_turn: true } : data };
    }

    it("codex: main assistant X → subagent SUCCESS → main ERROR does NOT record X", () => {
      const emit = attachCodex("vm-cx-a");
      emit(codexAssistant("gpt-6-sol"));
      emit(codexResult("vm-cx-a", true, true)); // child thread completed fine
      emit(codexResult("vm-cx-a", false, false)); // the MAIN turn failed
      expect(store.size()).toBe(0);
    });

    it("codex: main assistant X → subagent ERROR → main SUCCESS records X", () => {
      const emit = attachCodex("vm-cx-b");
      emit(codexAssistant("gpt-6-sol"));
      emit(codexResult("vm-cx-b", false, true)); // child failure must not clear the observation
      emit(codexResult("vm-cx-b", true, false));
      expect(store.has("codex", "gpt-6-sol")).toBe(true);
    });

    it("codex: a successful turn records under the codex backend", () => {
      let onBrowserMessage: ((msg: any) => void) | undefined;
      const adapter = {
        isConnected: () => true,
        send: vi.fn(() => true),
        disconnect: async () => {},
        onBrowserMessage: (cb: (msg: any) => void) => { onBrowserMessage = cb; },
        onSessionMeta: () => {},
        onDisconnect: () => {},
        onInitError: () => {},
      };
      bridge.attachBackendAdapter("vm-codex", adapter as any, "codex");
      onBrowserMessage!({
        type: "assistant",
        message: {
          id: "cx1", type: "message", role: "assistant", model: "gpt-6-sol",
          content: [{ type: "text", text: "ok" }], stop_reason: "end_turn",
          usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
        parent_tool_use_id: null,
        timestamp: Date.now(),
      });
      onBrowserMessage!({ type: "result", data: JSON.parse(resultFrame("vm-codex", true)) });
      expect(store.has("codex", "gpt-6-sol")).toBe(true);
      expect(store.has("claude", "gpt-6-sol")).toBe(false);
    });
  });

  // The model change must be PERSISTED for relaunch, not just reflected in the
  // UI label. The bridge emits `session:model-active-changed`; the orchestrator
  // listener turns that into launcher.setModel so a `--resume` relaunch spawns
  // on the current model instead of the frozen spawn-time --model.
  it("emits session:model-active-changed (source=assistant) so the relaunch model tracks the switch", async () => {
    const events: Array<{ sessionId: string; model: string; source: string }> = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      const cli = makeCliSocket("sm5");
      bridge.handleCLIOpen(cli, "sm5");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm5", model: "claude-fable-5" }));
      await bridge.handleCLIMessage(cli, assistantFrame("sm5", "claude-opus-4-8", null, "a5"));
      expect(events).toContainEqual({ sessionId: "sm5", model: "claude-opus-4-8", source: "assistant" });
    } finally {
      off();
    }
  });

  // Observed live (session 8b26ccb7, 2026-10-12..15): after a composer
  // set_model the CLI emits a SECOND init frame carrying the new model
  // BEFORE the first assistant frame. That init updated state.model, so the
  // assistant-frame check (model !== state.model) was already false and the
  // persistence event never fired — 25 relaunches in a row spawned the
  // creation-time --model claude-fable-5 over the user's opus-4-8 choice.
  // Persistence must compare against the model THIS process was spawned
  // with, not the UI label the post-switch init already moved.
  it("emits after a model switch even when the CLI's post-switch init frame already moved state.model", async () => {
    const events: Array<{ sessionId: string; model: string; source: string }> = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      const cli = makeCliSocket("sm8");
      bridge.handleCLIOpen(cli, "sm8");
      // Spawn-time init: the process runs fable.
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm8", model: "claude-fable-5" }));
      // set_model → the CLI re-emits init with the new model (UI label moves).
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm8", model: "claude-opus-4-8" }));
      expect(bridge.getSession("sm8")!.state.model).toBe("claude-opus-4-8");
      // First main assistant frame confirms the switch → must persist.
      await bridge.handleCLIMessage(cli, assistantFrame("sm8", "claude-opus-4-8", null, "a8"));
      expect(events).toContainEqual({ sessionId: "sm8", model: "claude-opus-4-8", source: "assistant" });
      // Steady state afterwards: no churn on the next same-model turn.
      events.length = 0;
      await bridge.handleCLIMessage(cli, assistantFrame("sm8", "claude-opus-4-8", null, "a8b"));
      expect(events).toEqual([]);
    } finally {
      off();
    }
  });

  // A fresh spawn re-baselines: after a relaunch the new process's first init
  // is the spawn model (= the launcher's persisted model), so a same-model
  // assistant frame on the new process does not re-emit.
  it("re-baselines on a new CLI connection (relaunch) — no spurious emit", async () => {
    const events: unknown[] = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      const cli1 = makeCliSocket("sm9");
      bridge.handleCLIOpen(cli1, "sm9");
      await bridge.handleCLIMessage(cli1, makeInitMsg({ session_id: "sm9", model: "claude-fable-5" }));
      await bridge.handleCLIMessage(cli1, makeInitMsg({ session_id: "sm9", model: "claude-opus-4-8" }));
      await bridge.handleCLIMessage(cli1, assistantFrame("sm9", "claude-opus-4-8", null, "a9"));
      expect(events).toHaveLength(1);
      // Relaunch spawns on the persisted opus-4-8.
      const cli2 = makeCliSocket("sm9");
      bridge.handleCLIOpen(cli2, "sm9");
      await bridge.handleCLIMessage(cli2, makeInitMsg({ session_id: "sm9", model: "claude-opus-4-8" }));
      await bridge.handleCLIMessage(cli2, assistantFrame("sm9", "claude-opus-4-8", null, "a9b"));
      expect(events).toHaveLength(1);
    } finally {
      off();
    }
  });

  // Observer review cp 152 (WARN): a legacy WS reconnect can re-dial the
  // SAME live process. If the baseline were reset there, a set_model →
  // reconnect → init(new) → assistant(new) sequence would re-seed the
  // baseline with the new model and swallow the switch again.
  it("a WS reconnect to the same process keeps the baseline — the switch still persists", async () => {
    const events: Array<{ model: string }> = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      const cli1 = makeCliSocket("sm10");
      bridge.handleCLIOpen(cli1, "sm10");
      await bridge.handleCLIMessage(cli1, makeInitMsg({ session_id: "sm10", model: "claude-fable-5" }));
      await bridge.handleCLIMessage(cli1, makeInitMsg({ session_id: "sm10", model: "claude-opus-4-8" }));
      // Socket drops and the same CLI re-dials before its next turn.
      const cli2 = makeCliSocket("sm10");
      bridge.handleCLIOpen(cli2, "sm10");
      await bridge.handleCLIMessage(cli2, makeInitMsg({ session_id: "sm10", model: "claude-opus-4-8" }));
      await bridge.handleCLIMessage(cli2, assistantFrame("sm10", "claude-opus-4-8", null, "a10"));
      expect(events.map((e) => e.model)).toEqual(["claude-opus-4-8"]);
    } finally {
      off();
    }
  });

  // A stdio open is always a fresh process: the launcher passes the real
  // spawn --model, which becomes the baseline even before any init frame.
  it("a stdio spawn seeds the baseline from the launcher's spawn model", async () => {
    const events: Array<{ model: string }> = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      const transport = {
        kind: "stdio" as const, raw: {}, send: () => {}, isOpen: () => true,
        bufferedAmount: () => 0, close: () => {},
      };
      bridge.handleCLIStdioOpen("sm11", transport, { spawnModel: "claude-fable-5" });
      expect(bridge.getSession("sm11")!.launcherModel).toBe("claude-fable-5");
      // A post-switch init does NOT move the baseline …
      const adapter = bridge.getSession("sm11")!.backendAdapter as unknown as { handleRawMessage: (l: string) => void };
      adapter.handleRawMessage(makeInitMsg({ session_id: "sm11", model: "claude-opus-5-5" }));
      expect(bridge.getSession("sm11")!.launcherModel).toBe("claude-fable-5");
    } finally {
      off();
    }
  });

  it("does not emit when the model did not change turn-to-turn (no write churn)", async () => {
    const events: unknown[] = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      const cli = makeCliSocket("sm6");
      bridge.handleCLIOpen(cli, "sm6");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm6", model: "claude-opus-4-8" }));
      await bridge.handleCLIMessage(cli, assistantFrame("sm6", "claude-opus-4-8", null, "a6"));
      expect(events).toEqual([]);
    } finally {
      off();
    }
  });

  it("does NOT emit for an observer session (its model is fixed at spawn — EC-1)", async () => {
    const events: unknown[] = [];
    const off = companionBus.on("session:model-active-changed", (e) => { events.push(e); });
    try {
      const cli = makeCliSocket("sm7");
      bridge.handleCLIOpen(cli, "sm7");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "sm7", model: "claude-opus-4-8" }));
      const s = bridge.getSession("sm7")!;
      s.state.sessionGroupId = "grp_x";
      s.state.sessionGroupRole = "observer";
      // Even a genuine main-frame model change must not persist for an observer.
      await bridge.handleCLIMessage(cli, assistantFrame("sm7", "claude-sonnet-4-6", null, "a7"));
      expect(events).toEqual([]);
    } finally {
      off();
    }
  });
});

describe("recordModelFallback (persistent fallback notice)", () => {
  // Validates Task A.2: when the server moves a session off the user's model
  // the record lands on session.state (so the session_init snapshot replays
  // it to a reloaded tab), is broadcast to live browsers as a session_update,
  // and is persisted — not just an ephemeral error toast.
  it("stores the record on state, broadcasts a session_update, and replays it on reconnect", () => {
    const browser = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(browser, "s1");
    browser.send.mockClear();

    bridge.recordModelFallback("s1", {
      from: "gpt-6.1-sol",
      to: "gpt-5.3-codex",
      reason: "rejected",
      detail: "model not available for this account",
    });

    const session = bridge.getSession("s1")!;
    expect(session.state.model_fallback).toMatchObject({
      from: "gpt-6.1-sol",
      to: "gpt-5.3-codex",
      reason: "rejected",
    });
    expect(typeof session.state.model_fallback!.at).toBe("number");

    const frames = browser.send.mock.calls.map((c: unknown[]) => JSON.parse(c[0] as string));
    const update = frames.find((f: { type: string }) => f.type === "session_update");
    expect(update.session.model_fallback.to).toBe("gpt-5.3-codex");

    // A tab that connects later (reload) gets it through the snapshot.
    const late = makeBrowserSocket("s1");
    bridge.handleBrowserOpen(late, "s1");
    const init = JSON.parse(late.send.mock.calls[0][0]);
    expect(init.type).toBe("session_init");
    expect(init.session.model_fallback.from).toBe("gpt-6.1-sol");
  });

  it("creates the bridge session when the fallback happens before any browser attached (spawn-time)", () => {
    bridge.recordModelFallback("fresh", { from: "a-model", to: "b-model", reason: "cli-incompatible" });
    expect(bridge.getSession("fresh")?.state.model_fallback?.reason).toBe("cli-incompatible");
  });
});

// W6/W7 — prompt-cache telemetry at the bridge chokepoint (both backends).
// `llm.turn_usage` gains backend/model/subtype/idle-gap/countable, and a
// prefix-changing control request (set_model, mcp_toggle, mcp_set_servers)
// emits `cache.prefix_change` and is attributed on the NEXT turn's line so a
// cache_creation spike can be explained. Lines are read back from the spied
// console.log (the bridge writes them as JSON strings).
describe("prompt-cache telemetry (W6/W7)", () => {
  function loggedEvents(name: string): Array<Record<string, unknown>> {
    const calls = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const out: Array<Record<string, unknown>> = [];
    for (const [arg] of calls) {
      if (typeof arg !== "string" || !arg.startsWith("{")) continue;
      try {
        const parsed = JSON.parse(arg) as Record<string, unknown>;
        if (parsed.event === name) out.push(parsed);
      } catch { /* not JSON */ }
    }
    return out;
  }
  function resultFrame(sessionId: string, usage: Record<string, number>, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      type: "result", subtype: "success", is_error: false,
      duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0,
      stop_reason: "end_turn", session_id: sessionId, uuid: `r-${Math.random()}`,
      usage, ...extra,
    });
  }
  const USAGE = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 2000, cache_read_input_tokens: 30000 };

  it("llm.turn_usage carries backend, model, subtype, countable and the idle gap since the previous real turn", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.parse("2026-10-16T09:00:00Z"));
      const cli = makeCliSocket("tu1");
      bridge.handleCLIOpen(cli, "tu1");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "tu1", model: "claude-opus-4-8" }));
      await bridge.handleCLIMessage(cli, resultFrame("tu1", USAGE));
      // 90 minutes later the next turn completes.
      vi.setSystemTime(Date.parse("2026-10-16T10:30:00Z"));
      await bridge.handleCLIMessage(cli, resultFrame("tu1", USAGE));

      const lines = loggedEvents("llm.turn_usage");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({ backend: "claude", model: "claude-opus-4-8", subtype: "success", countable: true, minutesSinceLastTurn: null });
      expect(lines[1]).toMatchObject({ minutesSinceLastTurn: 90, prompt_tokens: 32010 });
      // The completion time is stored on state so the browser can estimate cache expiry.
      expect(bridge.getSession("tu1")!.state.last_turn_completed_at).toBe(Date.parse("2026-10-16T10:30:00Z"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("a zero-usage frame is flagged non-countable and does NOT reset the idle clock", async () => {
    const cli = makeCliSocket("tu2");
    bridge.handleCLIOpen(cli, "tu2");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "tu2" }));
    await bridge.handleCLIMessage(cli, resultFrame("tu2", USAGE));
    const completedAt = bridge.getSession("tu2")!.state.last_turn_completed_at;
    await bridge.handleCLIMessage(cli, resultFrame("tu2", { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }));
    const lines = loggedEvents("llm.turn_usage");
    expect(lines[1]).toMatchObject({ usageStatus: "zero", countable: false });
    expect(bridge.getSession("tu2")!.state.last_turn_completed_at).toBe(completedAt);
  });

  it("set_model / mcp_toggle emit cache.prefix_change and are attributed on the next turn only", async () => {
    const cli = makeCliSocket("tu3");
    bridge.handleCLIOpen(cli, "tu3");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "tu3", model: "claude-opus-4-8" }));
    const browser = makeBrowserSocket("tu3");
    bridge.handleBrowserOpen(browser, "tu3");

    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "set_model", model: "claude-sonnet-4-6" }));
    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "mcp_toggle", serverName: "linear", enabled: false }));
    // Re-selecting the model the session is already on is not a prefix change.
    bridge.handleBrowserMessage(browser, JSON.stringify({ type: "set_model", model: "claude-opus-4-8" }));

    const changes = loggedEvents("cache.prefix_change");
    expect(changes.map((c) => c.reason)).toEqual(["set_model", "mcp_toggle"]);
    expect(changes[0]).toMatchObject({ sessionId: "tu3", backend: "claude", from: "claude-opus-4-8", to: "claude-sonnet-4-6" });
    // Counters only: no MCP server config bodies in the event.
    expect(changes[1]).toMatchObject({ serverName: "linear", enabled: false });

    await bridge.handleCLIMessage(cli, resultFrame("tu3", USAGE));
    await bridge.handleCLIMessage(cli, resultFrame("tu3", USAGE));
    const lines = loggedEvents("llm.turn_usage");
    expect(lines[0].prefixChanges).toEqual(["set_model", "mcp_toggle"]);
    expect(lines[1].prefixChanges).toEqual([]);
  });

  it("tracks the main assistant frame's full prompt as last_context_tokens (subagent frames ignored)", async () => {
    const cli = makeCliSocket("tu4");
    bridge.handleCLIOpen(cli, "tu4");
    await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "tu4" }));
    const frame = (parent: string | null, usage: Record<string, number>, id: string) => JSON.stringify({
      type: "assistant",
      message: { id, type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "x" }], stop_reason: "end_turn", usage },
      parent_tool_use_id: parent, uuid: id, session_id: "tu4",
    });
    await bridge.handleCLIMessage(cli, frame(null, { input_tokens: 5, output_tokens: 1, cache_creation_input_tokens: 1000, cache_read_input_tokens: 80000 }, "m1"));
    await bridge.handleCLIMessage(cli, frame("toolu_sub", { input_tokens: 5, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000 }, "m2"));
    expect(bridge.getSession("tu4")!.state.last_context_tokens).toBe(81005);
  });
});

// Review fix (PR #365 NOTE): turns that are not opened by a routed
// user_message (council wakes injected in the adapter, auto-proceed, codex
// observer turns) must still get a turn-start time, otherwise
// minutesSinceLastTurn degenerates to "previous completion → this result".
describe("prompt-cache telemetry — turn start without a user_message", () => {
  it("the first assistant/stream frame after a result opens the turn for the idle-gap measurement", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const T0 = Date.parse("2026-10-16T09:00:00Z");
      vi.setSystemTime(T0);
      const cli = makeCliSocket("ts1");
      bridge.handleCLIOpen(cli, "ts1");
      await bridge.handleCLIMessage(cli, makeInitMsg({ session_id: "ts1" }));
      const result = () => JSON.stringify({
        type: "result", subtype: "success", is_error: false, duration_ms: 1, duration_api_ms: 1,
        num_turns: 1, total_cost_usd: 0, stop_reason: "end_turn", session_id: "ts1", uuid: `r-${Date.now()}`,
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 30000 },
      });
      await bridge.handleCLIMessage(cli, result());
      // 90 min later a server-driven turn starts streaming (no user_message routed)...
      vi.setSystemTime(T0 + 90 * 60_000);
      await bridge.handleCLIMessage(cli, JSON.stringify({
        type: "assistant",
        message: { id: "m-wake", type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [{ type: "text", text: "x" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 30000 } },
        parent_tool_use_id: null, uuid: "m-wake", session_id: "ts1",
      }));
      // ...and completes 10 min after that.
      vi.setSystemTime(T0 + 100 * 60_000);
      await bridge.handleCLIMessage(cli, result());
      const calls = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      const lines = calls
        .map(([a]) => (typeof a === "string" && a.startsWith("{") ? JSON.parse(a) : null))
        .filter((l): l is Record<string, unknown> => l?.event === "llm.turn_usage");
      expect(lines.at(-1)!.minutesSinceLastTurn).toBe(90);
    } finally {
      vi.useRealTimers();
    }
  });
});
