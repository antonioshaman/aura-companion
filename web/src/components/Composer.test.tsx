import { useDraftStore } from "../store/drafts.js";
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SessionState } from "../../server/session-types.js";

// Polyfill scrollIntoView for jsdom
Element.prototype.scrollIntoView = vi.fn();

const mockSendToSession = vi.fn();
const mockListPrompts = vi.fn();
const mockCreatePrompt = vi.fn();

// Build a controllable mock store state
let mockStoreState: Record<string, unknown> = {};

const mockReadFileAsBase64 = vi.fn();

vi.mock("../utils/image.js", () => ({
  readFileAsBase64: (...args: unknown[]) => mockReadFileAsBase64(...args),
}));

vi.mock("../ws.js", () => ({
  sendToSession: (...args: unknown[]) => mockSendToSession(...args),
  createClientMessageId: () => "test-client-msg-id",
}));

vi.mock("../api.js", () => ({
  api: {
    gitPull: vi.fn().mockResolvedValue({ success: true, output: "", git_ahead: 0, git_behind: 0 }),
    listPrompts: (...args: unknown[]) => mockListPrompts(...args),
    createPrompt: (...args: unknown[]) => mockCreatePrompt(...args),
  },
}));

// Mock useStore as a function that takes a selector
const mockAppendMessage = vi.fn();
const mockUpdateSession = vi.fn();
const mockSetPreviousPermissionMode = vi.fn();
const mockClearPromptSuggestions = vi.fn();

vi.mock("../store.js", () => {
  // Create a mock store function that acts like zustand's useStore
  const useStore = (selector: (state: Record<string, unknown>) => unknown) => {
    return selector(mockStoreState);
  };
  // Add getState for imperative access (used by Composer for appendMessage)
  useStore.getState = () => mockStoreState;
  return { useStore };
});

import { Composer } from "./Composer.js";

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    session_id: "s1",
    model: "claude-sonnet-4-6",
    cwd: "/test",
    tools: [],
    permissionMode: "acceptEdits",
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
    ...overrides,
  };
}

function setupMockStore(overrides: {
  isConnected?: boolean;
  sessionStatus?: "idle" | "running" | "compacting" | null;
  session?: Partial<SessionState>;
} = {}) {
  const {
    isConnected = true,
    sessionStatus = "idle",
    session = {},
  } = overrides;

  const sessionsMap = new Map<string, SessionState>();
  sessionsMap.set("s1", makeSession(session));

  const cliConnectedMap = new Map<string, boolean>();
  cliConnectedMap.set("s1", isConnected);

  const sessionStatusMap = new Map<string, "idle" | "running" | "compacting" | null>();
  sessionStatusMap.set("s1", sessionStatus);

  const previousPermissionModeMap = new Map<string, string>();
  previousPermissionModeMap.set("s1", "acceptEdits");

  mockStoreState = {
    sessions: sessionsMap,
    cliConnected: cliConnectedMap,
    sessionStatus: sessionStatusMap,
    previousPermissionMode: previousPermissionModeMap,
    cliReconnecting: new Map<string, boolean>(),
    sdkSessions: [{ sessionId: "s1", model: "claude-sonnet-4-6", backendType: "claude", cwd: "/test" }],
    sessionNames: new Map<string, string>(),
    appendMessage: mockAppendMessage,
    updateSession: mockUpdateSession,
    setPreviousPermissionMode: mockSetPreviousPermissionMode,
    setSdkSessions: vi.fn(),
    promptSuggestions: new Map<string, string[]>(),
    clearPromptSuggestions: mockClearPromptSuggestions,
    // Continue-in-new-session pickup-draft hook: Composer reads this on
    // mount via useEffect. Returning undefined keeps existing tests inert
    // (no draft to consume → no text prefill).
    consumePickupDraft: vi.fn(() => undefined),
    // PLAN-aura-dynamic-model-list Task 11/14 — ModelSwitcher (rendered
    // by Composer) subscribes to these slice fields. Empty defaults
    // preserve pre-Task-11 behaviour (static fallback).
    dynamicBackendModels: {} as { claude?: unknown; codex?: unknown },
    anthropicApiKeyConfigured: null,
    // Council Review 2026-06-04-0823 P2 #13 — ModelSwitcher now fires
    // loadBackendModels on mount. Composer's child ModelSwitcher would
    // crash without this mock.
    loadBackendModels: vi.fn(async () => undefined),
    // PLAN T12 (Phase G) - cli-status-slice default: no terminal
    // failure recorded. Specific tests below override this for the
    // composer-disable / submit-gate canaries.
    cliFailures: new Map(),
    pendingPermissions: new Map(),
    pendingCodexModelSwitches: new Map(),
  };
}

beforeEach(() => {
  useDraftStore.getState().reset();
  vi.clearAllMocks();
  mockListPrompts.mockResolvedValue([]);
  mockCreatePrompt.mockResolvedValue({
    id: "p-new",
    name: "New Prompt",
    content: "Text",
    scope: "project",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  setupMockStore();
});

// ─── Basic rendering ────────────────────────────────────────────────────────

describe("Composer basic rendering", () => {
  it("renders textarea and send button", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea");
    expect(textarea).toBeTruthy();
    // Send button (the round one with the arrow SVG) - identified by title
    const sendBtn = screen.getAllByTitle("Send message")[0];
    expect(sendBtn).toBeTruthy();
  });
});

// ─── Server-held continue-in-new draft ───────────────────────────────────────
// Owner report 2026-10-19: a handoff to a new Council pair left the composer
// empty — the pickup prompt lived only in the tab's memory and a reload
// (service-worker update) dropped it. The server now holds it on the session
// state as `pickup_draft`; Composer must install it into an empty composer
// and never overwrite what the user already typed.
describe("Composer server-held pickup draft", () => {
  it("installs session.pickup_draft into an empty composer", () => {
    setupMockStore({ session: { pickup_draft: "Pickup с прошлой сессии. Прочитай .aura-handoff-x.md" } });
    const { container } = render(<Composer sessionId="s1" />);
    expect(container.querySelector("textarea")!.value).toBe("Pickup с прошлой сессии. Прочитай .aura-handoff-x.md");
  });

  it("does not overwrite text the user typed before the draft arrived", () => {
    setupMockStore();
    const { container, rerender } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "my own words" } });
    // The draft lands later (session_update after a reconnect).
    setupMockStore({ session: { pickup_draft: "Pickup draft" } });
    rerender(<Composer sessionId="s1" />);
    expect(textarea.value).toBe("my own words");
  });

  it("the in-memory draft (same text) is not installed twice", () => {
    setupMockStore({ session: { pickup_draft: "Pickup draft" } });
    (mockStoreState.consumePickupDraft as ReturnType<typeof vi.fn>).mockReturnValueOnce("Pickup draft");
    const { container, rerender } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.value).toBe("Pickup draft");
    // User clears it on purpose; a re-render with the same server draft must not bring it back.
    fireEvent.change(textarea, { target: { value: "" } });
    rerender(<Composer sessionId="s1" />);
    expect(textarea.value).toBe("");
  });

  it("passes axe with a pickup draft installed", async () => {
    setupMockStore({ session: { pickup_draft: "Pickup draft" } });
    const { axe } = await import("vitest-axe");
    const { container } = render(<Composer sessionId="s1" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});

// ─── Send button disabled state ──────────────────────────────────────────────

describe("Composer send button state", () => {
  it("send button is disabled when text is empty", () => {
    render(<Composer sessionId="s1" />);
    const sendBtn = screen.getAllByTitle("Send message")[0];
    expect(sendBtn.hasAttribute("disabled")).toBe(true);
  });

  it("send button is disabled when CLI is not connected", () => {
    setupMockStore({ isConnected: false });
    render(<Composer sessionId="s1" />);
    const sendBtn = screen.getAllByTitle("Send message")[0];
    expect(sendBtn.hasAttribute("disabled")).toBe(true);
  });

  it("typing text enables the send button", async () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "Hello world" } });

    const sendBtn = screen.getAllByTitle("Send message")[0];
    expect(sendBtn.hasAttribute("disabled")).toBe(false);
  });
});

// ─── Sending messages ────────────────────────────────────────────────────────

describe("Composer sending messages", () => {
  // Composition confirmation belongs to the input method, including Safari 229.
  it.each([{ isComposing: true }, { keyCode: 229 }])("leaves IME Enter untouched %o", (event) => {
    render(<Composer sessionId="s1" />);
    const input = screen.getByLabelText("Message input");
    fireEvent.change(input, { target: { value: "界" } });
    expect(fireEvent.keyDown(input, { key: "Enter", ...event })).toBe(true);
    expect(mockSendToSession).not.toHaveBeenCalled();
  });

  // Plain Enter on a phone inserts a newline, explicit keyboard submission still works.
  it("preserves mobile newlines and sends with Ctrl+Enter", () => {
    render(<Composer sessionId="s1" />);
    const input = screen.getByLabelText("Message input");
    fireEvent.change(input, { target: { value: "line" } });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: coarse") }));
    try {
      expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
      expect(mockSendToSession).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      expect(mockSendToSession).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pressing Enter sends the message via sendToSession", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "test message" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(mockSendToSession).toHaveBeenCalledWith("s1", expect.objectContaining({
      type: "user_message",
      content: "test message",
      session_id: "s1",
    }));
  });

  it("pressing Shift+Enter does NOT send the message", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "line 1" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });

    expect(mockSendToSession).not.toHaveBeenCalled();
  });

  it("clicking the send button sends the message", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "click send" } });
    fireEvent.click(screen.getAllByTitle("Send message")[0]);

    expect(mockSendToSession).toHaveBeenCalledWith("s1", expect.objectContaining({
      type: "user_message",
      content: "click send",
    }));
  });

  it("textarea is cleared after sending", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")! as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "to be cleared" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(textarea.value).toBe("");
  });
});

describe("Composer prompt suggestion chips", () => {
  it("renders suggestion chips when prompt suggestions exist", () => {
    setupMockStore();
    (mockStoreState.promptSuggestions as Map<string, string[]>).set("s1", [
      "Explain this stack trace",
      "Draft a fix plan",
    ]);

    render(<Composer sessionId="s1" />);

    expect(screen.getByText("Explain this stack trace")).toBeTruthy();
    expect(screen.getByText("Draft a fix plan")).toBeTruthy();
  });

  it("clicking a suggestion sends it, appends an optimistic message, and clears suggestions", () => {
    setupMockStore();
    (mockStoreState.promptSuggestions as Map<string, string[]>).set("s1", [
      "Explain this stack trace",
    ]);

    render(<Composer sessionId="s1" />);
    fireEvent.click(screen.getByText("Explain this stack trace"));

    expect(mockSendToSession).toHaveBeenCalledWith("s1", {
      type: "user_message",
      content: "Explain this stack trace",
      session_id: "s1",
      client_msg_id: "test-client-msg-id",
    });
    expect(mockAppendMessage).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        id: "test-client-msg-id",
        role: "user",
        content: "Explain this stack trace",
      }),
    );
    expect(mockClearPromptSuggestions).toHaveBeenCalledWith("s1");
  });

  it("does not render suggestion chips when prompt suggestions are empty", () => {
    render(<Composer sessionId="s1" />);

    expect(screen.queryByText("Explain this stack trace")).toBeNull();
    expect(screen.queryByText("Draft a fix plan")).toBeNull();
  });

  it("does not send a suggestion when the composer is unavailable", () => {
    setupMockStore({ isConnected: false });
    (mockStoreState.promptSuggestions as Map<string, string[]>).set("s1", [
      "Explain this stack trace",
    ]);

    render(<Composer sessionId="s1" />);
    const chip = screen.getByText("Explain this stack trace") as HTMLButtonElement;

    expect(chip.disabled).toBe(true);
    fireEvent.click(chip);

    expect(mockSendToSession).not.toHaveBeenCalled();
    expect(mockAppendMessage).not.toHaveBeenCalled();
    expect(mockClearPromptSuggestions).not.toHaveBeenCalled();
  });
});

// ─── Plan mode toggle ────────────────────────────────────────────────────────

describe("Composer plan mode toggle", () => {
  it("pressing Shift+Tab toggles plan mode", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });

    // Should call sendToSession to set plan mode
    expect(mockSendToSession).toHaveBeenCalledWith("s1", {
      type: "set_permission_mode",
      mode: "plan",
    });
  });
});

// ─── Interrupt button ────────────────────────────────────────────────────────

describe("Composer interrupt button", () => {
  it("interrupt button appears when session is running", () => {
    setupMockStore({ sessionStatus: "running" });
    render(<Composer sessionId="s1" />);

    const stopBtn = screen.getAllByTitle("Stop generation")[0];
    expect(stopBtn).toBeTruthy();
    // Send button should not be present (both mobile and desktop show stop)
    expect(screen.queryAllByTitle("Send message")).toHaveLength(0);
  });

  it("interrupt button sends interrupt message", () => {
    setupMockStore({ sessionStatus: "running" });
    render(<Composer sessionId="s1" />);

    fireEvent.click(screen.getAllByTitle("Stop generation")[0]);

    expect(mockSendToSession).toHaveBeenCalledWith("s1", { type: "interrupt" });
  });

  it("send button appears when session is idle", () => {
    setupMockStore({ sessionStatus: "idle" });
    render(<Composer sessionId="s1" />);

    expect(screen.getAllByTitle("Send message")[0]).toBeTruthy();
    expect(screen.queryAllByTitle("Stop generation")).toHaveLength(0);
  });
});

// ─── Slash menu ──────────────────────────────────────────────────────────────

describe("Composer slash menu", () => {
  it("slash menu opens when typing /", () => {
    setupMockStore({
      session: {
        slash_commands: ["help", "clear"],
        skills: ["commit"],
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });

    // Commands should appear in the menu
    expect(screen.getByText("/help")).toBeTruthy();
    expect(screen.getByText("/clear")).toBeTruthy();
    expect(screen.getByText("/commit")).toBeTruthy();
  });

  it("slash commands are filtered as user types", () => {
    setupMockStore({
      session: {
        slash_commands: ["help", "clear"],
        skills: ["commit"],
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/cl" } });

    expect(screen.getByText("/clear")).toBeTruthy();
    expect(screen.queryByText("/help")).toBeNull();
    // "commit" does not match "cl" so it should not appear either
    expect(screen.queryByText("/commit")).toBeNull();
  });

  it("slash menu does not open when there are no commands", () => {
    setupMockStore({
      session: {
        slash_commands: [],
        skills: [],
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });

    // No command items should appear
    expect(screen.queryByText("/help")).toBeNull();
  });

  it("slash menu shows command types", () => {
    setupMockStore({
      session: {
        slash_commands: ["help"],
        skills: ["commit"],
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });

    // Each command should display its type
    expect(screen.getByText("command")).toBeTruthy();
    expect(screen.getByText("skill")).toBeTruthy();
  });
});

// ─── Disabled state ──────────────────────────────────────────────────────────

describe("Composer disabled state", () => {
  it("textarea stays editable while CLI is not connected", () => {
    setupMockStore({ isConnected: false });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")! as HTMLTextAreaElement;

    expect(textarea.disabled).toBe(false);
  });

  it("textarea shows correct placeholder when connected", () => {
    setupMockStore({ isConnected: true });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")! as HTMLTextAreaElement;

    expect(textarea.placeholder).toContain("Type a message");
  });

  it("textarea shows waiting placeholder when not connected", () => {
    setupMockStore({ isConnected: false });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")! as HTMLTextAreaElement;

    expect(textarea.placeholder).toContain("Waiting for CLI connection");
  });
});

describe("Composer @ prompts menu", () => {
  it("opens @ menu and inserts selected prompt with Enter", async () => {
    // Validates keyboard insertion from @ suggestions without sending the message.
    mockListPrompts.mockResolvedValue([
      {
        id: "p1",
        name: "review-pr",
        content: "Review this PR and list risks.",
        scope: "global",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "@rev", selectionStart: 4 } });
    await screen.findByText("@review-pr");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect((textarea as HTMLTextAreaElement).value).toContain("Review this PR and list risks.");
    expect(mockSendToSession).not.toHaveBeenCalled();
  });

  it("filters prompts by typed query", async () => {
    // Validates fuzzy filtering by prompt name while typing after @.
    mockListPrompts.mockResolvedValue([
      {
        id: "p1",
        name: "review-pr",
        content: "Review this PR",
        scope: "global",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: "p2",
        name: "write-tests",
        content: "Write tests",
        scope: "project",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "@wri", selectionStart: 4 } });
    await screen.findByText("@write-tests");

    expect(screen.getByText("@write-tests")).toBeTruthy();
    expect(screen.queryByText("@review-pr")).toBeNull();
  });

  it("does not refetch prompts on each @ query keystroke", async () => {
    // Validates prompt fetch remains stable while filtering happens client-side.
    mockListPrompts.mockResolvedValue([
      {
        id: "p1",
        name: "review-pr",
        content: "Review this PR",
        scope: "global",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    await waitFor(() => {
      expect(mockListPrompts).toHaveBeenCalledTimes(1);
    });

    fireEvent.change(textarea, { target: { value: "@r", selectionStart: 2 } });
    await screen.findByText("@review-pr");
    fireEvent.change(textarea, { target: { value: "@re", selectionStart: 3 } });
    await screen.findByText("@review-pr");
    fireEvent.change(textarea, { target: { value: "@rev", selectionStart: 4 } });
    await screen.findByText("@review-pr");

    expect(mockListPrompts).toHaveBeenCalledTimes(1);
  });
});

// ─── Keyboard navigation ────────────────────────────────────────────────────

describe("Composer keyboard navigation", () => {
  it("Escape in the slash menu does not send a message", () => {
    // Verifies pressing Escape while the slash menu is open does not trigger
    // a message send — the key event should be consumed by the menu handler.
    setupMockStore({
      session: {
        slash_commands: ["help", "clear"],
        skills: [],
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });
    expect(screen.getByText("/help")).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Escape" });

    // Escape should NOT send any message
    expect(mockSendToSession).not.toHaveBeenCalled();
    // The text should still be "/" (not cleared)
    expect((textarea as HTMLTextAreaElement).value).toBe("/");
  });

  it("ArrowDown/ArrowUp cycles through slash menu items", () => {
    // Verifies keyboard arrow navigation within the slash command menu.
    setupMockStore({
      session: {
        slash_commands: ["help", "clear"],
        skills: [],
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });
    // First item should be highlighted by default (index 0)
    const items = screen.getAllByRole("button").filter(
      (btn) => btn.textContent?.startsWith("/"),
    );
    expect(items.length).toBeGreaterThanOrEqual(2);

    // Arrow down should move selection — pressing Enter selects the item
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    // The selected command should replace the textarea content
    expect((textarea as HTMLTextAreaElement).value).toContain("/clear");
  });

  it("Enter selects the highlighted slash command", () => {
    // Verifies that pressing Enter in the slash menu selects the command
    // without sending it as a message.
    setupMockStore({
      session: {
        slash_commands: ["help"],
        skills: [],
      },
    });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });
    expect(screen.getByText("/help")).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Enter" });
    // Should NOT send a WebSocket message — it should just fill the command
    expect(mockSendToSession).not.toHaveBeenCalled();
  });
});

// ─── Layout & overflow ──────────────────────────────────────────────────────

describe("Composer layout", () => {
  it("textarea has overflow-y-auto to handle long content", () => {
    // Verifies the textarea scrolls vertically rather than expanding infinitely.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.className).toContain("overflow-y-auto");
  });

  it("send button has consistent dimensions", () => {
    // Verifies the send button has explicit sizing classes for consistent layout.
    // Both mobile (w-11 h-11) and desktop (w-9 h-9) send buttons exist in JSDOM.
    render(<Composer sessionId="s1" />);
    const sendBtns = screen.getAllByTitle("Send message");
    expect(sendBtns.length).toBeGreaterThanOrEqual(1);
    // At least one button should have explicit width/height classes
    const hasSize = sendBtns.some((btn) => btn.className.includes("w-"));
    expect(hasSize).toBe(true);
  });

  it("textarea is full-width within its container", () => {
    // Verifies the textarea stretches to fill the input area.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.className).toContain("w-full");
  });
});

describe("Composer save prompt", () => {
  it("shows save error when create prompt fails", async () => {
    // Validates API failures are visible to the user instead of being silently ignored.
    mockCreatePrompt.mockRejectedValue(new Error("Could not save prompt right now"));
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "Prompt body text" } });
    // Mobile + desktop layouts render separate buttons; click the first visible one.
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);
    const titleInput = screen.getByPlaceholderText("Prompt title");
    fireEvent.change(titleInput, { target: { value: "My Prompt" } });
    fireEvent.click(screen.getByText("Save"));

    expect(await screen.findByText("Could not save prompt right now")).toBeTruthy();
  });

  it("renders scope buttons in save prompt modal", async () => {
    // Validates the Global / This project scope selector is visible in the save prompt modal.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Some text" } });
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);

    expect(screen.getByText("Global")).toBeTruthy();
    expect(screen.getByText("This project")).toBeTruthy();
  });

  it("saves project-scoped prompt with session cwd", async () => {
    // Validates that selecting "This project" sends projectPaths with the session cwd.
    mockCreatePrompt.mockResolvedValue({ id: "p1", name: "test", content: "body", scope: "project", projectPaths: ["/test"] });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Prompt body" } });
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);
    fireEvent.change(screen.getByPlaceholderText("Prompt title"), { target: { value: "My Prompt" } });

    // Switch to project scope
    fireEvent.click(screen.getByText("This project"));
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => {
      expect(mockCreatePrompt).toHaveBeenCalledWith({
        name: "My Prompt",
        content: "Prompt body",
        scope: "project",
        projectPaths: ["/test"],
      });
    });
  });

  it("shows error when saving project-scoped prompt without cwd", async () => {
    // Validates that an informative error is shown when cwd is not available.
    setupMockStore({ isConnected: true, session: { cwd: "" } });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Prompt body" } });
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);
    fireEvent.change(screen.getByPlaceholderText("Prompt title"), { target: { value: "My Prompt" } });

    fireEvent.click(screen.getByText("This project"));
    fireEvent.click(screen.getByText("Save"));

    expect(await screen.findByText("No project folder available for this session")).toBeTruthy();
    expect(mockCreatePrompt).not.toHaveBeenCalled();
  });

  it("shows cwd path when project scope selected", () => {
    // Validates the cwd is displayed below the scope selector in project mode.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Prompt body" } });
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);
    fireEvent.click(screen.getByText("This project"));

    expect(screen.getByText("/test")).toBeTruthy();
  });

  it("cancel button closes save prompt modal and resets scope", () => {
    // Validates the cancel button resets state.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Prompt body" } });
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);
    fireEvent.click(screen.getByText("This project"));
    fireEvent.click(screen.getByText("Cancel"));

    // Modal should be closed
    expect(screen.queryByText("Save prompt")).toBeFalsy();
  });

  it("clears error when typing in prompt title", () => {
    // Validates that typing in the title input clears a previous error.
    setupMockStore({ isConnected: true, session: { cwd: "" } });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "body" } });
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);
    fireEvent.change(screen.getByPlaceholderText("Prompt title"), { target: { value: "title" } });
    fireEvent.click(screen.getByText("This project"));
    fireEvent.click(screen.getByText("Save"));

    // Error should appear
    expect(screen.getByText("No project folder available for this session")).toBeTruthy();

    // Typing should clear the error
    fireEvent.change(screen.getByPlaceholderText("Prompt title"), { target: { value: "title2" } });
    expect(screen.queryByText("No project folder available for this session")).toBeFalsy();
  });

  it("can toggle scope back to global after selecting project", () => {
    // Validates clicking Global button after selecting "This project" resets scope.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "body" } });
    fireEvent.click(screen.getAllByTitle("Save as prompt")[0]);

    // Select project, then switch back to global
    fireEvent.click(screen.getByText("This project"));
    expect(screen.getByText("/test")).toBeTruthy();
    fireEvent.click(screen.getByText("Global"));

    // cwd should no longer be shown
    expect(screen.queryByText("/test")).toBeFalsy();
  });

  it("passes axe accessibility checks", async () => {
    const { axe } = await import("vitest-axe");
    setupMockStore({ isConnected: true });
    const { container } = render(<Composer sessionId="s1" />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

// ─── Toolbar interactions ────────────────────────────────────────────────────

describe("Composer toolbar interactions", () => {
  // Both responsive action rows operate the same save panel without submitting.
  it("exposes prompt expansion on both message action groups", () => {
    render(<Composer sessionId="s1" />);
    expect(screen.getAllByRole("group", { name: "Message actions" })).toHaveLength(2);
    fireEvent.change(screen.getByRole("textbox", { name: "Message input" }), { target: { value: "Review" } });
    const buttons = screen.getAllByTitle("Save as prompt");
    fireEvent.click(buttons[0]);
    for (const button of buttons) expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(buttons[1]);
    for (const button of buttons) expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(mockSendToSession).not.toHaveBeenCalled();
  });

  it("mobile upload image button triggers file input", () => {
    // Validates the mobile upload image button opens the file picker via hidden input.
    const { container } = render(<Composer sessionId="s1" />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(fileInput, "click");
    // There are two upload image buttons (mobile + desktop); click the one titled "Upload image" (mobile)
    const uploadBtn = screen.getByTitle("Upload image");
    fireEvent.click(uploadBtn);
    expect(clickSpy).toHaveBeenCalled();
  });

  it("desktop attach image button triggers file input", () => {
    // Validates the desktop attach image button opens the file picker via hidden input.
    const { container } = render(<Composer sessionId="s1" />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(fileInput, "click");
    const attachBtn = screen.getByTitle("Attach image");
    fireEvent.click(attachBtn);
    expect(clickSpy).toHaveBeenCalled();
  });

  it("desktop save prompt button opens save modal with default name", () => {
    // Validates clicking the desktop bookmark icon opens save modal and pre-fills name.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "My prompt text" } });

    // The second "Save as prompt" button is the desktop one
    const saveButtons = screen.getAllByTitle("Save as prompt");
    fireEvent.click(saveButtons[saveButtons.length - 1]);

    expect(screen.getByText("Save prompt")).toBeTruthy();
    const titleInput = screen.getByPlaceholderText("Prompt title") as HTMLInputElement;
    expect(titleInput.value).toBe("My prompt text");
  });

  it("mode toggle button triggers plan mode on desktop", () => {
    // Validates clicking the mode toggle button on desktop activates plan mode.
    render(<Composer sessionId="s1" />);
    // Mode toggle buttons have title "Toggle mode (Shift+Tab)"
    const modeButtons = screen.getAllByTitle("Toggle mode (Shift+Tab)");
    // Click a mode button to enter plan mode
    fireEvent.click(modeButtons[0]);
    expect(mockSendToSession).toHaveBeenCalledWith("s1", { type: "set_permission_mode", mode: "plan" });
  });

  it("mode toggle restores previous mode when already in plan mode", () => {
    // Validates toggling off plan mode restores the previous permission mode.
    setupMockStore({ session: { permissionMode: "plan" } });
    render(<Composer sessionId="s1" />);
    const modeButtons = screen.getAllByTitle("Toggle mode (Shift+Tab)");
    fireEvent.click(modeButtons[0]);
    expect(mockSendToSession).toHaveBeenCalledWith("s1", { type: "set_permission_mode", mode: "acceptEdits" });
  });

  it("mobile send button dispatches message when text is entered", () => {
    // Validates the mobile send button (w-11 h-11) can send messages.
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "Mobile message" } });

    // There are two send buttons; both should work. Click the first one (mobile).
    const sendBtns = screen.getAllByTitle("Send message");
    fireEvent.click(sendBtns[0]);
    expect(mockSendToSession).toHaveBeenCalledWith("s1", expect.objectContaining({
      type: "user_message",
      content: "Mobile message",
    }));
  });

  it("clicking a slash command item selects it", () => {
    // Validates clicking a command in the slash menu fills the textarea.
    setupMockStore({ session: { slash_commands: ["help", "clear"], skills: [] } });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });
    // Click the "/clear" button in the menu
    const clearBtn = screen.getByText("/clear").closest("button")!;
    fireEvent.click(clearBtn);
    expect((textarea as HTMLTextAreaElement).value).toContain("/clear");
  });

  it("slash menu closes when text no longer starts with /", () => {
    // Validates the slash menu auto-closes when text changes away from slash prefix.
    setupMockStore({ session: { slash_commands: ["help"], skills: [] } });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;

    fireEvent.change(textarea, { target: { value: "/" } });
    expect(screen.getByText("/help")).toBeTruthy();

    // Change to non-slash text — menu should close
    fireEvent.change(textarea, { target: { value: "hello" } });
    expect(screen.queryByText("/help")).toBeFalsy();
  });
});

// ─── Image attachment ────────────────────────────────────────────────────────

describe("Composer image attachment", () => {
  it("file input adds image thumbnails and remove button works", async () => {
    // Validates the file select handler processes images and renders thumbnails.
    mockReadFileAsBase64.mockResolvedValue({ base64: "abc123", mediaType: "image/png" });
    const { container } = render(<Composer sessionId="s1" />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    // Simulate selecting an image file
    const file = new File(["img"], "test.png", { type: "image/png" });
    Object.defineProperty(fileInput, "files", { value: [file], writable: false });
    fireEvent.change(fileInput);

    // Wait for async readFileAsBase64 to complete
    await waitFor(() => {
      expect(screen.getByAltText("test.png")).toBeTruthy();
    });

    // Remove the image
    fireEvent.click(screen.getByLabelText("Remove image"));
    expect(screen.queryByAltText("test.png")).toBeFalsy();
  });
});

// ─── Plan-mode + interactive-discovery-skill refuse-affordance ────────────
// Headline fix for the spec: typing `/<discovery-skill>` while the composer
// is in plan mode must surface an inline affordance and refuse to dispatch.
// These tests assert BOTH halves of the gate (render + handleSend short-
// circuit) so a future refactor that splits the derived flag silently
// regresses one half but not the other → tests fail.

describe("Composer plan-mode refuse-affordance", () => {
  // Helper: set up a plan-mode session whose `previousPermissionMode` map
  // has no entry for s1 (i.e. the empty-previous case the Codex fix targets).
  // Default setupMockStore preloads "acceptEdits" which masks the empty case.
  function planModeStore(opts: { backend?: "claude" | "codex"; emptyPrev?: boolean } = {}) {
    setupMockStore({ session: { permissionMode: "plan", backend_type: opts.backend ?? "claude" } });
    if (opts.emptyPrev) {
      (mockStoreState.previousPermissionMode as Map<string, string>).delete("s1");
    }
  }

  it("renders the affordance text when text matches a discovery skill in plan mode", () => {
    planModeStore();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "/council-plan-aura" } });
    // Affordance is a role="alert" with a stable testid; assert it exists.
    expect(screen.getByTestId("composer-plan-mode-affordance")).toBeTruthy();
    expect(
      screen.getByText(/Plan mode disables discovery questions/i),
    ).toBeTruthy();
  });

  it("does NOT render the affordance for ordinary messages", () => {
    planModeStore();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "hello, how are you?" } });
    expect(screen.queryByTestId("composer-plan-mode-affordance")).toBeNull();
  });

  it("does NOT render the affordance when NOT in plan mode (agent mode honours typed /skill)", () => {
    // Agent mode + typing a discovery slash command is a legitimate dispatch
    // path — the affordance must only surface when plan-mode actively gates.
    setupMockStore({ session: { permissionMode: "acceptEdits" } });
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "/council-plan-aura" } });
    expect(screen.queryByTestId("composer-plan-mode-affordance")).toBeNull();
  });

  it("Send press does NOT dispatch a user_message when refuse-affordance is active", () => {
    planModeStore();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "/council-plan-aura" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    // Critical: the WS frame was suppressed by handleSend's early-return.
    expect(mockSendToSession).not.toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ type: "user_message" }),
    );
  });

  it("Clicking the inline 'Switch to agent mode' action calls toggleMode", () => {
    // The affordance carries a clickable inline action that flips the mode.
    // Asserts the action wires through to sendToSession with set_permission_mode
    // restoring whatever the previousPermissionMode was (acceptEdits default here).
    planModeStore();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "/council-plan-aura" } });
    fireEvent.click(screen.getByText(/Switch to agent mode/i));
    expect(mockSendToSession).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ type: "set_permission_mode" }),
    );
  });

  it("affordance passes axe accessibility scan", async () => {
    // Per CLAUDE.md: every component visual state must axe-pass.
    const { axe } = await import("vitest-axe");
    planModeStore();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "/council-plan-aura" } });
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

// ─── Codex fallback fix (THE silent-privilege-upgrade canary) ────────────
// The original Composer.tsx:302 fell back to "bypassPermissions" for a
// Codex session with no previously-saved mode. These tests anchor the
// fix at both the wire-level (sendToSession call) and the structured-log
// level (console.warn shape).

describe("Composer Codex plan→agent restore fallback", () => {
  it("Codex session with no previous-mode entry restores to 'default', NEVER 'bypassPermissions'", () => {
    setupMockStore({ session: { permissionMode: "plan", backend_type: "codex" } });
    // Critical: clear the map entry so the empty-previous code path actually fires.
    // The default setupMockStore preloads "acceptEdits" which would mask the bug.
    (mockStoreState.previousPermissionMode as Map<string, string>).delete("s1");
    render(<Composer sessionId="s1" />);
    const modeButtons = screen.getAllByTitle("Toggle mode (Shift+Tab)");
    fireEvent.click(modeButtons[0]);
    // Regression canary — if a future refactor flips this back to
    // "bypassPermissions" the assertion catches it.
    expect(mockSendToSession).toHaveBeenCalledWith("s1", {
      type: "set_permission_mode",
      mode: "default",
    });
    expect(mockSendToSession).not.toHaveBeenCalledWith("s1", {
      type: "set_permission_mode",
      mode: "bypassPermissions",
    });
  });

  it("Codex empty-previous fallback emits client-side structured WARN", () => {
    // console.warn carries the structured event payload for forensic
    // correlation. EC-9-shaped fields without the EC-9 transport (which
    // is server-side); justified because the server cannot reliably
    // reconstruct user vs auto-fallback intent.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    setupMockStore({ session: { permissionMode: "plan", backend_type: "codex" } });
    (mockStoreState.previousPermissionMode as Map<string, string>).delete("s1");
    render(<Composer sessionId="s1" />);
    const modeButtons = screen.getAllByTitle("Toggle mode (Shift+Tab)");
    fireEvent.click(modeButtons[0]);
    expect(warnSpy).toHaveBeenCalledWith(
      "composer.toggle.codex-fallback-default",
      expect.objectContaining({
        event: "composer.toggle.codex-fallback-default",
        sessionId: "s1",
        chosenMode: "default",
        backend: "codex",
      }),
    );
    warnSpy.mockRestore();
  });

  it("Claude session with no previous-mode entry restores to 'acceptEdits' (negative control — Claude branch unchanged)", () => {
    // Ensures the helper didn't accidentally widen its fix to Claude.
    setupMockStore({ session: { permissionMode: "plan", backend_type: "claude" } });
    (mockStoreState.previousPermissionMode as Map<string, string>).delete("s1");
    render(<Composer sessionId="s1" />);
    const modeButtons = screen.getAllByTitle("Toggle mode (Shift+Tab)");
    fireEvent.click(modeButtons[0]);
    expect(mockSendToSession).toHaveBeenCalledWith("s1", {
      type: "set_permission_mode",
      mode: "acceptEdits",
    });
  });

  it("Codex session with a saved previous-mode passes through (no fallback)", () => {
    // Passthrough branch — covers the common case where the user toggled
    // INTO plan from a saved mode, then toggles back. No WARN should fire.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    setupMockStore({ session: { permissionMode: "plan", backend_type: "codex" } });
    (mockStoreState.previousPermissionMode as Map<string, string>).set("s1", "bypassPermissions");
    render(<Composer sessionId="s1" />);
    const modeButtons = screen.getAllByTitle("Toggle mode (Shift+Tab)");
    fireEvent.click(modeButtons[0]);
    expect(mockSendToSession).toHaveBeenCalledWith("s1", {
      type: "set_permission_mode",
      mode: "bypassPermissions",
    });
    // No fallback WARN fires when the prior mode was saved.
    expect(warnSpy).not.toHaveBeenCalledWith(
      "composer.toggle.codex-fallback-default",
      expect.any(Object),
    );
    warnSpy.mockRestore();
  });
});


// ─── PLAN T12 (Phase G) - cli-failed gate ─────────────────────────────
//
// Mandatory canaries from the master HANDOFF:
//   - aria-disabled="true" appears on textarea when cliFailures has entry
//   - submit handler early-returns (no sendToSession call) when cliFailed,
//     covering BOTH click on send button AND Cmd/Ctrl+Enter keyboard path
//   - mutation-resistant per EC-42
//   - onTextChange callback fires when text changes (carries draft up to
//     ChatView for the "Start new session with this draft" affordance).

import type { CliFailure } from "../store/cli-status-slice.js";

function withCliFailure(failure: Partial<CliFailure> = {}) {
  setupMockStore();
  const cliFailures = new Map<string, CliFailure>();
  cliFailures.set("s1", {
    reason: "relaunch_exhausted",
    drainedCount: 0,
    subprocessAlive: false,
    firedAt: 1_000,
    ...failure,
  });
  (mockStoreState as { cliFailures: Map<string, CliFailure> }).cliFailures = cliFailures;
}

describe("Composer cli-failed gate (Phase G)", () => {
  it("textarea stays locally editable when cliFailures has an entry for this session", () => {
    withCliFailure();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.getAttribute("aria-disabled")).toBeNull();
  });

  it("textarea carries aria-describedby pointing at the banner id when cliFailed", () => {
    withCliFailure();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.getAttribute("aria-describedby")).toBe("cli-failed-banner-s1");
  });

  it("does NOT carry aria-disabled when cliFailures has no entry (default state)", () => {
    setupMockStore();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.getAttribute("aria-disabled")).toBeNull();
    expect(textarea.getAttribute("aria-describedby")).toBeNull();
  });

  // EC-42 mutation-resistant: reverting `if (cliFailed) return;` would
  // cause sendToSession to be called - test fails.
  it("handleSend (Enter key) does NOT call sendToSession when cliFailed", () => {
    withCliFailure();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "hello" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    expect(mockSendToSession).not.toHaveBeenCalled();
    expect(mockAppendMessage).not.toHaveBeenCalled();
  });

  // Cmd/Ctrl+Enter keyboard path - gates the meta/ctrl variants in case
  // a future change adds a bespoke Cmd+Enter handler.
  it("handleSend (Cmd+Enter keyboard path) does NOT call sendToSession when cliFailed", () => {
    withCliFailure();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "hello" } });
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    expect(mockSendToSession).not.toHaveBeenCalled();
  });

  it("handleSend (send button click) does NOT call sendToSession when cliFailed", () => {
    withCliFailure();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    fireEvent.change(textarea, { target: { value: "hello" } });
    const sendBtn = screen.getAllByTitle("Send message")[0];
    fireEvent.click(sendBtn);
    expect(mockSendToSession).not.toHaveBeenCalled();
  });

  // Friedman R4 - input stays TYPEABLE even when cliFailed. The disable
  // is aria-disabled (assistive-tech hint), not the native `disabled`
  // attribute (which would prevent focus + typing). Native disabled is
  // reserved for the "isConnected=false" case.
  it("textarea remains typeable (no native disabled attr) when cliFailed but isConnected (Friedman R4)", () => {
    withCliFailure();
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    expect(textarea.hasAttribute("disabled")).toBe(false);
  });

  // onTextChange callback exposes composer text up to ChatView so
  // CliFailedBanner can stash it for the next session.
  it("calls onTextChange with the current composer text whenever it changes", async () => {
    setupMockStore();
    const onTextChange = vi.fn();
    const { container } = render(<Composer sessionId="s1" onTextChange={onTextChange} />);
    const textarea = container.querySelector("textarea")!;
    // First call fires on mount with the empty initial state.
    await waitFor(() => expect(onTextChange).toHaveBeenCalledWith(""));
    fireEvent.change(textarea, { target: { value: "draft text" } });
    await waitFor(() => expect(onTextChange).toHaveBeenLastCalledWith("draft text"));
  });
});

// W7(b) — the prompt-cache hint shows while composing in a session whose
// last turn ended >60 min ago with a large context; it never blocks sending.
describe("Composer cache-rewrite hint", () => {
  it("appears once the user starts typing after a long pause, and send still works", () => {
    setupMockStore({ session: { last_context_tokens: 150_000, last_turn_completed_at: Date.now() - 3 * 3_600_000 } });
    render(<Composer sessionId="s1" />);
    // Not composing yet → no hint (avoid noise on a merely opened session).
    expect(screen.queryByTestId("cache-rewrite-hint")).toBeNull();
    const textarea = screen.getByPlaceholderText(/Type a message/i);
    fireEvent.change(textarea, { target: { value: "continue" } });
    expect(screen.getByTestId("cache-rewrite-hint").textContent).toContain("≈150.0k токенов будут записаны заново");
    // Non-blocking: Enter still sends.
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(mockSendToSession).toHaveBeenCalled();
  });

  it("stays hidden for a recent turn", () => {
    setupMockStore({ session: { last_context_tokens: 150_000, last_turn_completed_at: Date.now() - 5 * 60_000 } });
    render(<Composer sessionId="s1" />);
    fireEvent.change(screen.getByPlaceholderText(/Type a message/i), { target: { value: "continue" } });
    expect(screen.queryByTestId("cache-rewrite-hint")).toBeNull();
  });
});

// ─── Accessible names and keyboard paths (aura-check uiux baseline, 2026-10-28) ──
// These controls had no accessible name or no keyboard path; the strict uiux
// gate listed them as true problems. Each test pins the fix by role + name.
describe("Composer focus indicator", () => {
  it("the keyboard-focused textarea has its own contrast-checked ring at every width", () => {
    const { container } = render(<Composer sessionId="s1" />);
    const textarea = container.querySelector("textarea")!;
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    expect(textarea.className).not.toContain("outline-none");
    expect(textarea.className).toContain("focus-visible:outline-cc-focus");
    expect(textarea.className).toContain("focus-visible:outline-2");
    const box = textarea.closest("div.relative") as HTMLElement;
    expect(box.className).toMatch(/(^|\s)focus-within:border-cc-primary\/70(\s|$)/);
    expect(box.className).not.toContain("sm:focus-within:border-cc-primary/25");
  });
});

// Ordinary navigation must preserve a draft per session, including attachments.
it.each(["claude", "codex"] as const)("isolates and restores %s session drafts", async (backend_type) => {
  setupMockStore({ session: { backend_type } });
  (mockStoreState.sessions as Map<string, SessionState>).set("s2", makeSession({ backend_type }));
  (mockStoreState.cliConnected as Map<string, boolean>).set("s2", true);
  const view = render(<Composer sessionId="s1" />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft A" } });
  mockReadFileAsBase64.mockResolvedValue({ base64: "imageA", mediaType: "image/png" });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["A"], "A.png", { type: "image/png" })] } });
  await waitFor(() => expect(screen.getByAltText("A.png")).toBeTruthy());
  view.rerender(<Composer sessionId="s2" />);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  expect(screen.queryByAltText("A.png")).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft B" } });
  view.rerender(<Composer sessionId="s1" />);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("draft A");
  expect(screen.getByAltText("A.png")).toBeTruthy();
  view.unmount();
  render(<Composer sessionId="s2" />);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("draft B");
});

// Display-only labels must not silently alter approvals or sandbox policy.
it.each([
  ["claude", "default", "Ask permissions"], ["claude", "acceptEdits", "Auto edits"],
  ["claude", "bypassPermissions", "Agent"], ["claude", "plan", "Plan"],
  ["codex", "default", "Auto"], ["codex", "acceptEdits", "Auto"],
  ["codex", "bypassPermissions", "Auto"], ["codex", "plan", "Plan"],
  ["codex", "unknown", "Mode unavailable"], ["claude", "", "Loading mode"],
] as const)("labels %s/%s without policy writes", (backend_type, permissionMode, label) => {
  setupMockStore({ session: { backend_type, permissionMode } });
  render(<Composer sessionId="s1" />);
  const toggles = screen.getAllByTitle("Toggle mode (Shift+Tab)");
  expect(toggles.length).toBe(2); // mobile and desktop
  for (const toggle of toggles) expect(toggle.textContent).toBe(label);
  expect(mockSendToSession).not.toHaveBeenCalled();
});
it("retains reconnect typing without dispatching on Enter or Send", () => {
  setupMockStore({ isConnected: false });
  render(<Composer sessionId="s1" />);
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  expect(input.disabled).toBe(false);
  fireEvent.change(input, { target: { value: "offline draft" } });
  fireEvent.keyDown(input, { key: "Enter" });
  for (const send of screen.getAllByTitle("Send message")) fireEvent.click(send);
  expect(mockSendToSession).not.toHaveBeenCalled();
  expect(input.value).toBe("offline draft");
});

// A typed local command must not be sent to a model even if the command menu is dismissed.
it("intercepts /ide and restores draft focus on close", async () => {
  setupMockStore({ session: { backend_type: "codex" } });
  const { container } = render(<Composer sessionId="s1" />);
  const field = container.querySelector("textarea")!;
  fireEvent.change(field, { target: { value: "/ide" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(await screen.findByText(/Native IDE controls/)).toBeTruthy();
  expect(mockSendToSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Close"));
  expect(document.activeElement).toBe(field);
});

// A server command ending in "ide" must not steal Enter from the local action.
it("prioritizes /ide over /guide", async () => {
  setupMockStore({ session: { slash_commands: ["guide", "ide"] } });
  const { container } = render(<Composer sessionId="s1" />);
  const field = container.querySelector("textarea")!;
  fireEvent.change(field, { target: { value: "/ide" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(await screen.findByRole("region", { name: "IDE connection" })).toBeTruthy();
  expect(mockSendToSession).not.toHaveBeenCalled();
});
