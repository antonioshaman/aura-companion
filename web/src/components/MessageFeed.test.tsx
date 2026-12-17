// @vitest-environment jsdom

// jsdom does not implement scrollIntoView; polyfill it before any React rendering
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { axe } from "vitest-axe";
import type { ChatMessage } from "../types.js";

const { getClaudeSessionHistoryMock } = vi.hoisted(() => ({
  getClaudeSessionHistoryMock: vi.fn(),
}));

// Mock react-markdown to avoid ESM issues in tests
vi.mock("react-markdown", () => ({
  default: ({ children }: { children: string }) => (
    <div data-testid="markdown">{children}</div>
  ),
}));

vi.mock("remark-gfm", () => ({
  default: {},
}));

vi.mock("../api.js", () => ({
  api: {
    getClaudeSessionHistory: getClaudeSessionHistoryMock,
  },
}));

// Build a mock for the store that returns configurable values per session
const mockStoreValues: Record<string, unknown> = {};

vi.mock("../store.js", () => ({
  useStore: (selector: (state: Record<string, unknown>) => unknown) => {
    const state = {
      messages: mockStoreValues.messages ?? new Map(),
      streaming: mockStoreValues.streaming ?? new Map(),
      streamingStartedAt: mockStoreValues.streamingStartedAt ?? new Map(),
      streamingOutputTokens: mockStoreValues.streamingOutputTokens ?? new Map(),
      sessionStatus: mockStoreValues.sessionStatus ?? new Map(),
      toolProgress: mockStoreValues.toolProgress ?? new Map(),
      toolActivity: mockStoreValues.toolActivity ?? new Map(),
      chatTabReentryTickBySession:
        mockStoreValues.chatTabReentryTickBySession ?? new Map(),
      sdkSessions: mockStoreValues.sdkSessions ?? [],
      groupBySessionId: mockStoreValues.groupBySessionId,
      groups: mockStoreValues.groups,
    };
    return selector(state);
  },
}));

import { MessageFeed } from "./MessageFeed.js";

function makeMessage(
  overrides: Partial<ChatMessage> & { role: ChatMessage["role"] },
): ChatMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    content: "",
    timestamp: Date.now(),
    ...overrides,
  };
}

function setStoreMessages(sessionId: string, msgs: ChatMessage[]) {
  const map = new Map();
  map.set(sessionId, msgs);
  mockStoreValues.messages = map;
}

function setStoreStreaming(sessionId: string, text: string | undefined) {
  const map = new Map();
  if (text !== undefined) map.set(sessionId, text);
  mockStoreValues.streaming = map;
}

function setStoreStatus(sessionId: string, status: string | null) {
  const statusMap = new Map();
  if (status) statusMap.set(sessionId, status);
  mockStoreValues.sessionStatus = statusMap;
}

function setStoreStreamingStartedAt(
  sessionId: string,
  startedAt: number | undefined,
) {
  const map = new Map();
  if (startedAt !== undefined) map.set(sessionId, startedAt);
  mockStoreValues.streamingStartedAt = map;
}

function setStoreStreamingOutputTokens(
  sessionId: string,
  tokens: number | undefined,
) {
  const map = new Map();
  if (tokens !== undefined) map.set(sessionId, tokens);
  mockStoreValues.streamingOutputTokens = map;
}

function setSdkSessions(sessions: Array<Record<string, unknown>>) {
  mockStoreValues.sdkSessions = sessions;
}

function resetStore() {
  mockStoreValues.messages = new Map();
  mockStoreValues.streaming = new Map();
  mockStoreValues.streamingStartedAt = new Map();
  mockStoreValues.streamingOutputTokens = new Map();
  mockStoreValues.sessionStatus = new Map();
  mockStoreValues.toolProgress = new Map();
  mockStoreValues.toolActivity = new Map();
  mockStoreValues.chatTabReentryTickBySession = new Map();
  mockStoreValues.sdkSessions = [];
}

beforeEach(() => {
  resetStore();
  getClaudeSessionHistoryMock.mockReset();
});

// ─── Pure functions tested through component output ──────────────────────────
// Since getToolOnlyName, extractToolItems, groupToolMessages, groupMessages
// are not exported, we test them through the component's rendered output.
// (formatElapsed and formatTokenCount are now in utils/format.ts with their own tests.)

// ─── formatElapsed (tested via generation stats bar) ─────────────────────────

describe("MessageFeed - formatElapsed via stats bar", () => {
  it("formats seconds only (e.g. '5s') for short durations", () => {
    const sid = "test-elapsed-secs";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "running");
    // Set startedAt to 5 seconds ago
    setStoreStreamingStartedAt(sid, Date.now() - 5000);

    render(<MessageFeed sessionId={sid} />);

    // Should show "5s" (or close) in the stats bar
    expect(screen.getByText(/^\d+s$/)).toBeTruthy();
  });

  it("formats minutes and seconds (e.g. '2m 30s') for longer durations", () => {
    const sid = "test-elapsed-mins";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "running");
    setStoreStreamingStartedAt(sid, Date.now() - 150_000); // 2m 30s ago

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText(/^\d+m \d+s$/)).toBeTruthy();
  });
});

// ─── formatTokens (tested via generation stats bar) ──────────────────────────

describe("MessageFeed - formatTokens via stats bar", () => {
  it("formats token count with 'k' suffix for values >= 1000", () => {
    const sid = "test-tokens-k";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "running");
    setStoreStreamingStartedAt(sid, Date.now() - 3000);
    setStoreStreamingOutputTokens(sid, 1500);

    render(<MessageFeed sessionId={sid} />);

    // Should display token count formatted as "1.5k"
    expect(screen.getByText(/1\.5k/)).toBeTruthy();
  });

  it("formats token count as plain number for values < 1000", () => {
    const sid = "test-tokens-plain";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "running");
    setStoreStreamingStartedAt(sid, Date.now() - 3000);
    setStoreStreamingOutputTokens(sid, 500);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText(/500/)).toBeTruthy();
  });
});

// ─── Empty state ─────────────────────────────────────────────────────────────

// ─── scrollIntoView block:"nearest" regression ──────────────────────────────
// Regression test for the "council pair layout-shift / screen-jump" bug
// (see specs/council-pair-layout-stability.md). When a Council Mode pair
// is active and the ObserverPanel mounts, the App root's flex row can
// have scrollHeight > clientHeight. The auto-follow useEffect calls
// `bottomRef.current.scrollIntoView({ behavior: "smooth" })` on every
// new message during streaming. Default `block: "start"` cascades the
// scroll up through every scrollable ancestor INCLUDING the App root
// (overflow:hidden does NOT prevent programmatic scrolls), which pushes
// TopBar / "+" new-session button off the top of the viewport, leaving
// a gray "dead band" at the bottom up to ~60% of the viewport height.
//
// The fix passes `block: "nearest"` so the scroll is confined to the
// inner overflow-y-auto container that actually owns the message list.
// If a future edit drops the option, this test fails and recurrence is
// caught before merge.
describe("MessageFeed - scrollIntoView confines to nearest scrollable (council pair recurrence guard)", () => {
  it("auto-follow scrollIntoView is called with block:\"nearest\" so it cannot cascade to the App root", () => {
    const sid = "test-scroll-cascade-guard";
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "first" }),
      makeMessage({ id: "a1", role: "assistant", content: "second" }),
    ]);
    const { rerender } = render(<MessageFeed sessionId={sid} />);

    // Add a message — useEffect on [messages] fires the auto-follow call.
    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "first" }),
      makeMessage({ id: "a1", role: "assistant", content: "second" }),
      makeMessage({ id: "a2", role: "assistant", content: "third (new)" }),
    ]);
    rerender(<MessageFeed sessionId={sid} />);

    // Find any scrollIntoView call that came from the auto-follow path.
    // We accept any call whose options carry block:"nearest" — that's the
    // contract we are guarding. The slash-menu and mention-menu effects
    // already use block:"nearest" by hand-coded literal, so the assertion
    // also covers them defensively.
    const callsWithNearest = scrollIntoViewSpy.mock.calls.filter((args) => {
      const opts = args[0];
      return opts && typeof opts === "object" && opts.block === "nearest";
    });
    const callsWithoutNearest = scrollIntoViewSpy.mock.calls.filter((args) => {
      const opts = args[0];
      // A call with no options object, OR with explicit block other than
      // "nearest", is a regression: it cascades to ancestor scroll containers
      // including the App root and reproduces the council-pair screen-jump.
      return !opts || (typeof opts === "object" && opts.block !== "nearest");
    });

    expect(callsWithNearest.length).toBeGreaterThan(0);
    expect(callsWithoutNearest.length).toBe(0);
  });
});

describe("MessageFeed - empty state", () => {
  it("shows empty state when no messages and no streaming", () => {
    const sid = "test-empty";
    setStoreMessages(sid, []);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Start a conversation")).toBeTruthy();
    expect(screen.getByText(/Send a message to begin/)).toBeTruthy();
  });

  it("does not show empty state when there are messages", () => {
    const sid = "test-not-empty";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "Hello" })]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.queryByText("Start a conversation")).toBeNull();
  });
});

// ─── Message rendering ───────────────────────────────────────────────────────

describe("MessageFeed - message rendering", () => {
  it("renders user and assistant messages", () => {
    const sid = "test-render-msgs";
    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "What is 2+2?" }),
      makeMessage({ id: "a1", role: "assistant", content: "The answer is 4." }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("What is 2+2?")).toBeTruthy();
    // The assistant message goes through the mocked Markdown component
    expect(screen.getByText("The answer is 4.")).toBeTruthy();
  });

  it("renders system messages in the feed", () => {
    const sid = "test-system-msg";
    setStoreMessages(sid, [
      makeMessage({ id: "s1", role: "system", content: "Session restored" }),
      makeMessage({ id: "u1", role: "user", content: "Continue" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Session restored")).toBeTruthy();
    expect(screen.getByText("Continue")).toBeTruthy();
  });
});

// ─── Streaming assistant bubble ──────────────────────────────────────────────

describe("MessageFeed - streaming assistant bubble", () => {
  it("renders streaming assistant text in the normal message path with cursor", () => {
    const sid = "test-streaming";
    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "Hello" }),
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "I am currently thinking about",
        isStreaming: true,
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("I am currently thinking about")).toBeTruthy();
    expect(screen.getByTestId("assistant-stream-cursor")).toBeTruthy();
  });

  it("does not render a streaming cursor for non-streaming assistant messages", () => {
    const sid = "test-no-stream";
    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "Hello" }),
      makeMessage({ id: "a1", role: "assistant", content: "Done" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.queryByTestId("assistant-stream-cursor")).toBeNull();
  });
});

// ─── Generation stats bar ────────────────────────────────────────────────────

describe("MessageFeed - generation stats bar", () => {
  it("renders stats bar when session is running", () => {
    const sid = "test-stats";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "running");
    setStoreStreamingStartedAt(sid, Date.now() - 10_000);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Generating")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Generation statistics" })).toBeTruthy();
  });

  it("does not render stats bar when session is idle", () => {
    const sid = "test-idle";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "idle");

    render(<MessageFeed sessionId={sid} />);

    expect(screen.queryByText("Generating")).toBeNull();
  });

  it("shows output tokens in stats bar when available", () => {
    const sid = "test-tokens-stats";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "running");
    setStoreStreamingStartedAt(sid, Date.now() - 5000);
    setStoreStreamingOutputTokens(sid, 2500);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Generating")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Generation statistics" })).toBeTruthy();
    // Should show "2.5k" token count
    expect(screen.getByText(/2\.5k/)).toBeTruthy();
  });
});

describe("MessageFeed - lazy resume transcript", () => {
  it("loads previous transcript pages for resumed Claude sessions", async () => {
    const sid = "test-resume";
    setStoreMessages(sid, []);
    setSdkSessions([
      {
        sessionId: sid,
        state: "connected",
        cwd: "/Users/test/repo",
        createdAt: Date.now(),
        backendType: "claude",
        resumeSessionAt: "prior-session-123",
        forkSession: true,
      },
    ]);
    getClaudeSessionHistoryMock.mockResolvedValueOnce({
      sourceFile: "/Users/test/.claude/projects/repo/prior-session-123.jsonl",
      nextCursor: 2,
      hasMore: false,
      totalMessages: 2,
      messages: [
        {
          id: "resume-prior-session-123-user-u1",
          role: "user",
          content: "Earlier question",
          timestamp: 1,
        },
        {
          id: "resume-prior-session-123-assistant-a1",
          role: "assistant",
          content: "Earlier answer",
          timestamp: 2,
        },
      ],
    });

    render(<MessageFeed sessionId={sid} />);

    fireEvent.click(
      screen.getByRole("button", { name: /load previous history/i }),
    );

    await waitFor(() => {
      expect(getClaudeSessionHistoryMock).toHaveBeenCalledWith(
        "prior-session-123",
        {
          cursor: 0,
          limit: 40,
        },
      );
    });
    expect(await screen.findByText("Earlier question")).toBeTruthy();
    expect(await screen.findByText("Earlier answer")).toBeTruthy();
  });

  it("shows inline resume banner for active chats and updates loaded transcript status", async () => {
    const sid = "test-resume-inline";
    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "Continue from here" }),
    ]);
    setSdkSessions([
      {
        sessionId: sid,
        state: "connected",
        cwd: "/Users/test/repo",
        createdAt: Date.now(),
        backendType: "claude",
        resumeSessionAt: "prior-inline-456",
        forkSession: true,
      },
    ]);
    getClaudeSessionHistoryMock.mockResolvedValueOnce({
      sourceFile: "/Users/test/.claude/projects/repo/prior-inline-456.jsonl",
      nextCursor: 1,
      hasMore: false,
      totalMessages: 1,
      messages: [
        {
          id: "resume-prior-inline-456-assistant-a1",
          role: "assistant",
          content: "Loaded from previous thread",
          timestamp: 2,
        },
      ],
    });

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Forked from existing Claude thread")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /load previous history/i }),
    );

    await waitFor(() => {
      expect(getClaudeSessionHistoryMock).toHaveBeenCalledWith(
        "prior-inline-456",
        {
          cursor: 0,
          limit: 40,
        },
      );
    });

    expect(
      await screen.findByText("Loaded all available prior transcript"),
    ).toBeTruthy();
  });
});

// ─── Compacting context indicator ─────────────────────────────────────────────

describe("MessageFeed - compacting indicator", () => {
  it("renders compacting spinner when session status is 'compacting'", () => {
    const sid = "test-compacting";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "compacting");

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Compacting context...")).toBeTruthy();
  });

  it("does not render compacting spinner when session is running", () => {
    const sid = "test-not-compacting";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "running");
    setStoreStreamingStartedAt(sid, Date.now() - 3000);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.queryByText("Compacting context...")).toBeNull();
  });

  it("does not render compacting spinner when session is idle", () => {
    const sid = "test-idle-no-compact";
    setStoreMessages(sid, [makeMessage({ role: "user", content: "hi" })]);
    setStoreStatus(sid, "idle");

    render(<MessageFeed sessionId={sid} />);

    expect(screen.queryByText("Compacting context...")).toBeNull();
  });
});

describe("MessageFeed - tool progress indicator", () => {
  it("renders tool progress while tools are running", () => {
    const sid = "test-tool-progress";
    setStoreMessages(sid, [
      makeMessage({ role: "user", content: "run checks" }),
    ]);
    const progressBySession = new Map();
    progressBySession.set(
      sid,
      new Map([
        ["bash-1", { toolName: "Bash", elapsedSeconds: 7 }],
        ["read-1", { toolName: "Read", elapsedSeconds: 2 }],
      ]),
    );
    mockStoreValues.toolProgress = progressBySession;

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Terminal")).toBeTruthy();
    expect(screen.getByText("Read File")).toBeTruthy();
    expect(screen.getByText("7s")).toBeTruthy();
    expect(screen.getByText("2s")).toBeTruthy();
  });
});

// ─── getToolOnlyName behavior (tested via grouping) ──────────────────────────

describe("MessageFeed - tool-only message detection", () => {
  it("groups consecutive same-tool assistant messages", () => {
    const sid = "test-tool-group";
    setStoreMessages(sid, [
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "tu-1",
            name: "Read",
            input: { file_path: "/a.ts" },
          },
        ],
      }),
      makeMessage({
        id: "a2",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "tu-2",
            name: "Read",
            input: { file_path: "/b.ts" },
          },
        ],
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    // When grouped at message level, both should appear under a single "Read File" group
    // with a count badge showing "2"
    expect(screen.getByText("2")).toBeTruthy();
    const labels = screen.getAllByText("Read File");
    expect(labels.length).toBe(1);
  });

  it("does not group different tool types across messages", () => {
    const sid = "test-no-tool-group";
    setStoreMessages(sid, [
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "tu-1",
            name: "Read",
            input: { file_path: "/a.ts" },
          },
        ],
      }),
      makeMessage({
        id: "a2",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "tu-2",
            name: "Bash",
            input: { command: "ls" },
          },
        ],
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Read File")).toBeTruthy();
    expect(screen.getByText("Terminal")).toBeTruthy();
  });

  it("does not treat assistant messages with text as tool-only", () => {
    const sid = "test-mixed-msg";
    setStoreMessages(sid, [
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "",
        contentBlocks: [
          { type: "text", text: "Let me check something" },
          {
            type: "tool_use",
            id: "tu-1",
            name: "Read",
            input: { file_path: "/a.ts" },
          },
        ],
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    // Should render as a regular message, not grouped
    expect(screen.getByText("Let me check something")).toBeTruthy();
    expect(screen.getByText("Read File")).toBeTruthy();
  });
});

// ─── W16: collapsing repeated restart/drift-recovery system markers ─────────
// A long-lived session can collect 15+ "Turn interrupted (stopped or
// restarted)" notes (resume-interrupted) and "Backend transcript …s behind
// CLI's jsonl — relaunching to recover." lines (drift-recovery) in a row —
// pure noise. MessageFeed folds a run of 2+ adjacent markers of either kind
// into one "Interrupted ×N" row; a lone marker (or a run broken by any other
// content) renders exactly as before.

function makeResumeInterruptedMessage(
  overrides: Partial<ChatMessage> & { id: string },
): ChatMessage {
  return makeMessage({
    role: "system",
    content: "Error: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null",
    systemVariant: "resume-interrupted",
    ...overrides,
  });
}

function makeDriftRecoveryMessage(overrides: Partial<ChatMessage> & { id: string }): ChatMessage {
  return makeMessage({
    role: "system",
    content: "Backend transcript 1813s behind CLI's jsonl — relaunching to recover.",
    systemVariant: "drift-recovery",
    ...overrides,
  });
}

describe("MessageFeed - collapsing repeated restart/drift-recovery system markers", () => {
  it("renders a single marker unchanged (no collapsing for N=1)", () => {
    const sid = "test-marker-single";
    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "do the thing" }),
      makeResumeInterruptedMessage({ id: "r1" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByTestId("resume-interrupted-note")).toBeInTheDocument();
    expect(screen.queryByTestId("collapsed-system-markers")).not.toBeInTheDocument();
    expect(screen.queryByText(/Interrupted ×/)).not.toBeInTheDocument();
  });

  it("collapses a run of N>=2 consecutive markers (mixing both kinds) into one row", () => {
    const sid = "test-marker-collapse";
    setStoreMessages(sid, [
      makeMessage({ id: "u1", role: "user", content: "do the thing" }),
      makeResumeInterruptedMessage({ id: "r1" }),
      makeDriftRecoveryMessage({ id: "d1" }),
      makeResumeInterruptedMessage({ id: "r2" }),
      makeResumeInterruptedMessage({ id: "r3" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByTestId("collapsed-system-markers")).toBeInTheDocument();
    expect(screen.getByText(/Interrupted ×4/)).toBeInTheDocument();
    // None of the four individual notes render as standalone rows.
    expect(screen.queryByTestId("resume-interrupted-note")).not.toBeInTheDocument();
  });

  it("does NOT collapse across a user message in between", () => {
    const sid = "test-marker-no-collapse-user";
    setStoreMessages(sid, [
      makeResumeInterruptedMessage({ id: "r1" }),
      makeMessage({ id: "u1", role: "user", content: "still here" }),
      makeResumeInterruptedMessage({ id: "r2" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    // Two separate single-marker notes, not one collapsed row.
    expect(screen.queryByTestId("collapsed-system-markers")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("resume-interrupted-note")).toHaveLength(2);
    expect(screen.getByText("still here")).toBeInTheDocument();
  });

  it("does NOT collapse across an assistant message in between", () => {
    const sid = "test-marker-no-collapse-assistant";
    setStoreMessages(sid, [
      makeResumeInterruptedMessage({ id: "r1" }),
      makeMessage({ id: "a1", role: "assistant", content: "Here is the answer." }),
      makeDriftRecoveryMessage({ id: "d1" }),
      makeDriftRecoveryMessage({ id: "d2" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    // The lone resume-interrupted note stays uncollapsed...
    expect(screen.getByTestId("resume-interrupted-note")).toBeInTheDocument();
    // ...while the two adjacent drift-recovery lines after it collapse.
    expect(screen.getByTestId("collapsed-system-markers")).toBeInTheDocument();
    expect(screen.getByText(/Interrupted ×2/)).toBeInTheDocument();
  });

  it("does NOT collapse across an unrelated plain system message", () => {
    const sid = "test-marker-no-collapse-plain-system";
    setStoreMessages(sid, [
      makeResumeInterruptedMessage({ id: "r1" }),
      makeMessage({ id: "s1", role: "system", content: "Context compacted successfully" }),
      makeResumeInterruptedMessage({ id: "r2" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.queryByTestId("collapsed-system-markers")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("resume-interrupted-note")).toHaveLength(2);
    expect(screen.getByText("Context compacted successfully")).toBeInTheDocument();
  });

  it("expands via click to reveal every individual marker, then collapses again", () => {
    const sid = "test-marker-expand-click";
    setStoreMessages(sid, [
      makeResumeInterruptedMessage({ id: "r1" }),
      makeDriftRecoveryMessage({ id: "d1" }),
      makeResumeInterruptedMessage({ id: "r2" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    const toggle = screen.getByRole("button", { name: /Interrupted ×3/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("collapsed-system-markers-list")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const rows = screen.getByTestId("collapsed-system-markers-list").querySelectorAll("li");
    expect(rows).toHaveLength(3);
    expect(screen.getByText("Backend transcript 1813s behind CLI's jsonl — relaunching to recover.")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("collapsed-system-markers-list")).not.toBeInTheDocument();
  });

  it("expands via the keyboard (Tab + Enter)", async () => {
    const user = userEvent.setup();
    const sid = "test-marker-expand-keyboard";
    setStoreMessages(sid, [
      makeResumeInterruptedMessage({ id: "r1" }),
      makeDriftRecoveryMessage({ id: "d1" }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    const toggle = screen.getByRole("button", { name: /Interrupted ×2/ });
    await user.tab();
    // The collapsed-markers toggle may not be the first tab stop if other
    // focusable elements precede it — keep tabbing until it is focused or we
    // run out of plausible stops.
    for (let i = 0; i < 10 && toggle !== document.activeElement; i++) {
      await user.tab();
    }
    expect(toggle).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("passes axe both collapsed and expanded", async () => {
    const sid = "test-marker-axe";
    setStoreMessages(sid, [
      makeResumeInterruptedMessage({ id: "r1" }),
      makeDriftRecoveryMessage({ id: "d1" }),
      makeResumeInterruptedMessage({ id: "r2" }),
    ]);

    const { container } = render(<MessageFeed sessionId={sid} />);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole("button", { name: /Interrupted ×3/ }));
    expect(await axe(container)).toHaveNoViolations();
  });
});

// ─── groupMessages with subagent nesting ─────────────────────────────────────

describe("MessageFeed - subagent grouping", () => {
  it("nests child messages under Task tool_use entries", () => {
    const sid = "test-subagent";
    setStoreMessages(sid, [
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "task-1",
            name: "Task",
            input: {
              description: "Research the problem",
              subagent_type: "researcher",
            },
          },
        ],
      }),
      makeMessage({
        id: "child-1",
        role: "assistant",
        content: "Found the answer",
        parentToolUseId: "task-1",
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    // The description appears in both the tool preview and the subagent container label
    expect(
      screen.getAllByText("Research the problem").length,
    ).toBeGreaterThanOrEqual(1);
    // The agent type badge should be shown
    expect(screen.getByText("researcher")).toBeTruthy();
  });

  it("renders Codex subagent metadata badges (status + receiver count)", () => {
    const sid = "test-codex-subagent-meta";
    setStoreMessages(sid, [
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "task-cx-1",
            name: "Task",
            input: {
              description: "Investigate auth edge-cases",
              subagent_type: "spawn_agent",
              codex_status: "completed",
              receiver_thread_ids: ["thr_sub_1", "thr_sub_2"],
            },
          },
        ],
      }),
      makeMessage({
        id: "child-1",
        role: "assistant",
        content: "Done",
        parentToolUseId: "task-cx-1",
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("completed")).toBeTruthy();
    expect(screen.getByText("2 agents")).toBeTruthy();
  });

  it("does not render a receiver badge when receiver list is empty", () => {
    const sid = "test-codex-empty-receivers";
    setStoreMessages(sid, [
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "task-cx-empty",
            name: "Task",
            input: {
              description: "Validate edge case",
              subagent_type: "spawn_agent",
              codex_status: "running",
              receiver_thread_ids: [],
            },
          },
        ],
      }),
      makeMessage({
        id: "child-1",
        role: "assistant",
        content: "Working",
        parentToolUseId: "task-cx-empty",
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);
    expect(screen.queryByText("0 agents")).toBeNull();
  });

  it("normalizes Codex status labels and shows participant details when expanded", () => {
    const sid = "test-codex-subagent-details";
    setStoreMessages(sid, [
      makeMessage({
        id: "a1",
        role: "assistant",
        content: "",
        contentBlocks: [
          {
            type: "tool_use",
            id: "task-cx-2",
            name: "Task",
            input: {
              description: "Parallelize lint fixes",
              subagent_type: "spawn_agent",
              codex_status: "inProgress",
              sender_thread_id: "thr_main",
              receiver_thread_ids: ["thr_sub_1", "thr_sub_2"],
            },
          },
        ],
      }),
      makeMessage({
        id: "child-1",
        role: "assistant",
        content: "Working",
        parentToolUseId: "task-cx-2",
      }),
    ]);

    render(<MessageFeed sessionId={sid} />);

    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /spawn_agent/i }));

    // After expanding, participant details are shown inline
    expect(screen.getByText(/sender: thr_main/)).toBeTruthy();
    expect(screen.getByText("thr_sub_1")).toBeTruthy();
    expect(screen.getByText("thr_sub_2")).toBeTruthy();
  });
});


// ─── Observer rigor (2026-10-16): liveness probes ───────────────────────────
// Prod 2026-10-15: the observer's reply to "[liveness probe] …" ("Я Observer…")
// appeared as prose between its findings. In the OBSERVER session's feed the
// probe and its reply render as collapsed probe rows; elsewhere nothing changes.
describe("MessageFeed - observer liveness probes", () => {
  const probeMessages = () => [
    makeMessage({ id: "p1", role: "user", content: "[liveness probe] Ответь одной строкой: кто ты?" }),
    makeMessage({ id: "r1", role: "assistant", content: "Я Observer, независимый ревьюер Council." }),
    makeMessage({ id: "u2", role: "user", content: "Обычный вопрос" }),
    makeMessage({ id: "a2", role: "assistant", content: "Обычный ответ" }),
  ];

  it("renders the probe exchange as probe rows in the observer session", () => {
    const sid = "obs-probe";
    setStoreMessages(sid, probeMessages());
    mockStoreValues.groupBySessionId = new Map([[sid, "grp_p"]]);
    mockStoreValues.groups = new Map([["grp_p", { observerSessionId: sid }]]);
    try {
      render(<MessageFeed sessionId={sid} />);
      const rows = screen.getAllByTestId("observer-probe-message");
      expect(rows.map((r) => r.getAttribute("data-role"))).toEqual(["user", "assistant"]);
      // Ordinary traffic after the probe is untouched.
      expect(screen.getByText("Обычный ответ")).toBeTruthy();
    } finally {
      mockStoreValues.groupBySessionId = undefined;
      mockStoreValues.groups = undefined;
    }
  });

  it("leaves probe-looking messages alone outside an observer session", () => {
    const sid = "not-observer";
    setStoreMessages(sid, probeMessages());
    render(<MessageFeed sessionId={sid} />);
    expect(screen.queryByTestId("observer-probe-message")).toBeNull();
    expect(screen.getByText("Я Observer, независимый ревьюер Council.")).toBeTruthy();
  });
});
