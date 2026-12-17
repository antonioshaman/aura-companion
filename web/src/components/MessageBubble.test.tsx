// @vitest-environment jsdom
import { vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { ChatMessage, ContentBlock } from "../types.js";

// Mock react-markdown to exercise custom component renderers while avoiding ESM/parsing issues.
// The mock invokes each custom component from the `components` prop so coverage reaches those lines.
vi.mock("react-markdown", () => ({
  default: ({ children, components }: { children: string; components?: Record<string, Function> }) => {
    if (!components) return <div data-testid="markdown">{children}</div>;

    // Exercise all custom component renderers to achieve coverage on MarkdownContent
    const renderers: React.ReactNode[] = [];
    const C = components as Record<string, React.FC<Record<string, unknown>>>;

    if (C.p) renderers.push(<C.p key="p">{children}</C.p>);
    if (C.strong) renderers.push(<C.strong key="strong">bold</C.strong>);
    if (C.em) renderers.push(<C.em key="em">italic</C.em>);
    if (C.h1) renderers.push(<C.h1 key="h1">Heading 1</C.h1>);
    if (C.h2) renderers.push(<C.h2 key="h2">Heading 2</C.h2>);
    if (C.h3) renderers.push(<C.h3 key="h3">Heading 3</C.h3>);
    if (C.ul) renderers.push(<C.ul key="ul"><li>item</li></C.ul>);
    if (C.ol) renderers.push(<C.ol key="ol"><li>item</li></C.ol>);
    if (C.li) renderers.push(<C.li key="li">list item</C.li>);
    if (C.a) renderers.push(<C.a key="a" href="https://example.com">link</C.a>);
    if (C.blockquote) renderers.push(<C.blockquote key="bq">quote</C.blockquote>);
    if (C.hr) renderers.push(<C.hr key="hr" />);
    if (C.pre) renderers.push(<C.pre key="pre"><code>pre code</code></C.pre>);
    if (C.table) renderers.push(<C.table key="table"><tbody><tr><td>cell</td></tr></tbody></C.table>);
    if (C.thead) renderers.push(<C.thead key="thead"><tr><th>head</th></tr></C.thead>);
    if (C.th) renderers.push(<C.th key="th">header</C.th>);
    if (C.td) renderers.push(<C.td key="td">data</C.td>);
    // Exercise code renderer with both inline and block variants
    if (C.code) {
      renderers.push(<C.code key="inline-code">inline</C.code>);
      renderers.push(<C.code key="block-code" className="language-typescript">{"const x = 1;\nconst y = 2;"}</C.code>);
      // Block code without language (multiline string)
      renderers.push(<C.code key="block-noclass">{"line1\nline2"}</C.code>);
    }

    return <div data-testid="markdown">{renderers}</div>;
  },
}));

vi.mock("remark-gfm", () => ({
  default: {},
}));

import { MessageBubble } from "./MessageBubble.js";

function makeMessage(overrides: Partial<ChatMessage> & { role: ChatMessage["role"] }): ChatMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    content: "",
    timestamp: Date.now(),
    ...overrides,
  };
}

// ─── System messages ─────────────────────────────────────────────────────────

describe("MessageBubble - system messages", () => {
  it("renders system message with italic text", () => {
    const msg = makeMessage({ role: "system", content: "Session started" });
    const { container } = render(<MessageBubble message={msg} />);

    const italicSpan = container.querySelector(".italic");
    expect(italicSpan).toBeTruthy();
    expect(italicSpan?.textContent).toBe("Session started");
  });

  it("renders system message with divider lines", () => {
    const msg = makeMessage({ role: "system", content: "Divider test" });
    const { container } = render(<MessageBubble message={msg} />);

    // There should be 2 divider elements (h-px)
    const dividers = container.querySelectorAll(".h-px");
    expect(dividers.length).toBe(2);
  });
});

// ─── System messages built from errored result frames (UI-RESUME-NOISE) ─────

describe("MessageBubble - result error variants", () => {
  const diagnostic = "Error: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null";

  it("renders a real execution error in the error color", () => {
    const msg = makeMessage({ role: "system", content: "Error: Timed out", systemVariant: "error" });
    render(<MessageBubble message={msg} />);
    const text = screen.getByText("Error: Timed out");
    expect(text.className).toContain("text-cc-error");
  });

  // LLM auth task 14: a classified turn failure is a card with a title and
  // one action, not the plain "system line" it was in phase 1c. Without a
  // sessionId (Playground) the presentational card renders, no buttons wired.
  it("renders a turn-failure message as the turn-failure card, not a system line", () => {
    const msg = makeMessage({
      role: "system",
      content: "Claude rejected the sign-in: 401",
      systemVariant: "turn-failure",
      turnFailure: { kind: "auth_rejected", provider: "claude", providerMessage: "401 Unauthorized" },
    });
    render(<MessageBubble message={msg} />);
    expect(screen.getByTestId("turn-failure-card").getAttribute("data-kind")).toBe("auth_rejected");
    expect(screen.queryByText("Claude rejected the sign-in: 401")).toBeNull();
  });

  // Council review A2: a tab whose bundle is older than the server can get a
  // turn-failure kind it does not know. The catalog throws on it; that must
  // break only this card (section fallback), never the whole chat.
  it("contains a turn-failure kind from a newer server to this card", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const msg = makeMessage({
      role: "system",
      content: "something new",
      systemVariant: "turn-failure",
      turnFailure: { kind: "kind_from_the_future", provider: "claude" } as unknown as NonNullable<ChatMessage["turnFailure"]>,
    });
    render(<MessageBubble message={msg} />);
    expect(screen.getByText("Turn failure card failed to load")).toBeTruthy();
    errSpy.mockRestore();
  });

  it("renders the --resume bookkeeping frame as a muted, collapsed note (not an error)", () => {
    const msg = makeMessage({ role: "system", content: diagnostic, systemVariant: "resume-interrupted" });
    const { container } = render(<MessageBubble message={msg} />);

    const note = screen.getByTestId("resume-interrupted-note") as HTMLDetailsElement;
    // Collapsed by default: only the human label is visible.
    expect(note.open).toBe(false);
    // Cause-neutral label: the same frame closes a turn cut by a restart AND
    // one the user stopped mid-tool-call, so it must not claim "restart".
    expect(screen.getByText("Turn interrupted (stopped or restarted)")).toBeTruthy();
    expect(screen.queryByText(/by a restart/)).toBeNull();
    // Nothing in the note uses the error color — this is the whole point.
    expect(container.querySelector(".text-cc-error")).toBeNull();
  });

  it("expands to show the raw diagnostic when the summary is clicked", () => {
    const msg = makeMessage({ role: "system", content: diagnostic, systemVariant: "resume-interrupted" });
    const { container } = render(<MessageBubble message={msg} />);

    const note = screen.getByTestId("resume-interrupted-note") as HTMLDetailsElement;
    fireEvent.click(container.querySelector("summary")!);
    expect(note.open).toBe(true);
    expect(screen.getByText(diagnostic)).toBeTruthy();
  });

  it("passes axe for both variants", async () => {
    const { axe } = await import("vitest-axe");
    const { container } = render(
      <div>
        <MessageBubble message={makeMessage({ role: "system", content: "Error: Timed out", systemVariant: "error" })} />
        <MessageBubble
          message={makeMessage({ role: "system", content: diagnostic, systemVariant: "resume-interrupted" })}
        />
      </div>,
    );
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

// ─── User messages ───────────────────────────────────────────────────────────

describe("MessageBubble - user messages", () => {
  it("renders user message right-aligned with content", () => {
    const msg = makeMessage({ role: "user", content: "Hello Claude" });
    const { container } = render(<MessageBubble message={msg} />);

    // Check for right-alignment (justify-end)
    const wrapper = container.querySelector(".justify-end");
    expect(wrapper).toBeTruthy();

    // Check content
    expect(screen.getByText("Hello Claude")).toBeTruthy();
  });

  it("renders user messages with image thumbnails", () => {
    const msg = makeMessage({
      role: "user",
      content: "See this image",
      images: [
        { media_type: "image/png", data: "abc123base64" },
        { media_type: "image/jpeg", data: "def456base64" },
      ],
    });
    const { container } = render(<MessageBubble message={msg} />);

    const images = container.querySelectorAll("img");
    expect(images.length).toBe(2);
    expect(images[0].getAttribute("src")).toBe("data:image/png;base64,abc123base64");
    expect(images[1].getAttribute("src")).toBe("data:image/jpeg;base64,def456base64");
    expect(images[0].getAttribute("alt")).toBe("attachment");
  });

  // Usage-limit auto-resume: the server-sent continuation prompt is labelled
  // so it is not mistaken for something the user typed; normal messages are not.
  it("labels an auto-resume user message with the automatic caption", () => {
    render(<MessageBubble message={makeMessage({ role: "user", content: "Лимит сброшен", origin: "auto_resume" })} />);
    expect(screen.getByTestId("auto-resume-caption").textContent).toBe("Автопродолжение после лимита");
  });

  it("does not label a normal user message", () => {
    render(<MessageBubble message={makeMessage({ role: "user", content: "typed" })} />);
    expect(screen.queryByTestId("auto-resume-caption")).toBeNull();
  });

  it("passes axe for the auto-resume user message", async () => {
    const { axe } = await import("vitest-axe");
    const { container } = render(<MessageBubble message={makeMessage({ role: "user", content: "Лимит сброшен", origin: "auto_resume" })} />);
    // `listitem` is disabled because this file's react-markdown mock renders a
    // bare demo <li> for every message body — an artifact of the mock, not of
    // the caption under test.
    const results = await axe(container, { rules: { listitem: { enabled: false } } });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`)).toEqual([]);
  });

  it("does not render images section when images array is empty", () => {
    const msg = makeMessage({ role: "user", content: "No images", images: [] });
    const { container } = render(<MessageBubble message={msg} />);

    const images = container.querySelectorAll("img");
    expect(images.length).toBe(0);
  });
});

// ─── Assistant messages ──────────────────────────────────────────────────────

describe("MessageBubble - assistant messages", () => {
  it("renders plain text assistant message with markdown", () => {
    const msg = makeMessage({ role: "assistant", content: "Hello world" });
    render(<MessageBubble message={msg} />);

    // Our mock renders content inside data-testid="markdown" along with exercised component renderers
    const markdown = screen.getByTestId("markdown");
    expect(markdown.textContent).toContain("Hello world");
  });

  it("renders assistant message with text content blocks", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "text", text: "Here is the answer" },
      ],
    });
    render(<MessageBubble message={msg} />);

    const markdown = screen.getByTestId("markdown");
    expect(markdown.textContent).toContain("Here is the answer");
  });

  it("renders tool_use content blocks as ToolBlock components", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-1", name: "Bash", input: { command: "pwd" } },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Bash renders inline with $ prefix and command visible directly
    expect(screen.getByText("pwd")).toBeTruthy();
    const preElement = screen.getByText("pwd").closest("pre");
    expect(preElement).toBeTruthy();
  });

  it("renders thinking blocks as inline faded italic text", () => {
    const thinkingText = "Let me analyze this problem step by step...";
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "thinking", thinking: thinkingText },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Thinking renders inline as faded italic text via Markdown mock
    expect(screen.getByText(thinkingText)).toBeTruthy();
  });

  it("thinking blocks show 'Show more' for long content", () => {
    // Use text with many lines so it triggers the isLong threshold
    const thinkingLines = Array.from({ length: 12 }, (_, i) => `Step ${i + 1}: analysis of the problem`);
    const thinkingText = thinkingLines.join("\n");
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "thinking", thinking: thinkingText },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Long text is truncated, "Show more" button appears
    expect(screen.getByText("Show more")).toBeTruthy();

    // Click to expand
    fireEvent.click(screen.getByText("Show more"));

    // After expanding, "Show more" disappears (no collapse toggle)
    expect(screen.queryByText("Show more")).toBeNull();
  });

  it("renders tool_result blocks with string content", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_result", tool_use_id: "tu-1", content: "Command output: success" },
      ],
    });
    render(<MessageBubble message={msg} />);

    expect(screen.getByText("Command output: success")).toBeTruthy();
  });

  it("renders tool_result blocks with JSON content", () => {
    const jsonContent = [{ type: "text" as const, text: "nested result" }];
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_result", tool_use_id: "tu-2", content: jsonContent as unknown as string },
      ],
    });
    render(<MessageBubble message={msg} />);

    // The JSON.stringify of the content should be rendered
    const rendered = screen.getByText(JSON.stringify(jsonContent));
    expect(rendered).toBeTruthy();
  });

  it("renders tool_result error blocks with error styling", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_result", tool_use_id: "tu-3", content: "Error: file not found", is_error: true },
      ],
    });
    const { container } = render(<MessageBubble message={msg} />);

    expect(screen.getByText("Error: file not found")).toBeTruthy();
    // Check for error styling class
    const errorDiv = container.querySelector(".text-cc-error");
    expect(errorDiv).toBeTruthy();
  });

  it("renders non-error tool_result without error styling", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_result", tool_use_id: "tu-4", content: "Success output" },
      ],
    });
    const { container } = render(<MessageBubble message={msg} />);

    expect(screen.getByText("Success output")).toBeTruthy();
    const resultDiv = screen.getByText("Success output");
    // Non-error tool results should NOT have error styling
    expect(resultDiv.className).not.toContain("text-cc-error");
  });

  it("renders Bash tool_result with last 20 lines and supports full output toggle", () => {
    const outputLines = Array.from({ length: 25 }, (_, i) => `line-${i + 1}`).join("\n");
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-bash", name: "Bash", input: { command: "cat big.log" } },
        { type: "tool_result", tool_use_id: "tu-bash", content: outputLines },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Footer shows "last 20 of N" info text
    expect(screen.getByText(/last 20 of \d+/)).toBeTruthy();
    // Find the second pre (first is the command, second is the result)
    const allPres = document.querySelectorAll("pre");
    const resultPre = allPres[allPres.length - 1];
    const tailLines = (resultPre?.textContent || "").split("\n");
    expect(tailLines.includes("line-1")).toBe(false);
    expect(tailLines.includes("line-25")).toBe(true);

    // Click "Show all" to expand
    fireEvent.click(screen.getByText("Show all"));
    const allPresAfter = document.querySelectorAll("pre");
    const fullPre = allPresAfter[allPresAfter.length - 1];
    const fullLines = (fullPre?.textContent || "").split("\n");
    expect(fullLines.includes("line-1")).toBe(true);
    expect(screen.getByText("Show tail")).toBeTruthy();
  });
});

// ─── groupContentBlocks behavior (tested indirectly through MessageBubble) ──

describe("MessageBubble - content block grouping", () => {
  it("groups consecutive same-tool tool_use blocks together", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-1", name: "Read", input: { file_path: "/a.ts" } },
        { type: "tool_use", id: "tu-2", name: "Read", input: { file_path: "/b.ts" } },
        { type: "tool_use", id: "tu-3", name: "Read", input: { file_path: "/c.ts" } },
      ],
    });
    const { container } = render(<MessageBubble message={msg} />);

    // When grouped, there should be a count badge showing "3"
    expect(screen.getByText("3")).toBeTruthy();
    // The label should appear once (grouped)
    const labels = screen.getAllByText("Read File");
    expect(labels.length).toBe(1);
  });

  it("does not group different tool types together", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-1", name: "Read", input: { file_path: "/a.ts" } },
        { type: "tool_use", id: "tu-2", name: "Bash", input: { command: "ls" } },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Read renders as a card with label, Bash renders inline with command
    expect(screen.getByText("Read File")).toBeTruthy();
    expect(screen.getByText("ls")).toBeTruthy();
  });

  it("renders a single tool_use without group count badge", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-1", name: "Bash", input: { command: "echo hi" } },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Bash renders inline with the command visible, no count badge
    expect(screen.getByText("echo hi")).toBeTruthy();
    expect(screen.queryByText("1")).toBeNull();
  });

  it("groups same tools separated by non-tool blocks into separate groups", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-1", name: "Read", input: { file_path: "/a.ts" } },
        { type: "text", text: "Let me check something else" },
        { type: "tool_use", id: "tu-2", name: "Read", input: { file_path: "/b.ts" } },
      ],
    });
    render(<MessageBubble message={msg} />);

    // The two Read tools should not be grouped since there is a text block between them
    const labels = screen.getAllByText("Read File");
    expect(labels.length).toBe(2);
  });
});

// ─── Streaming phase rendering ──────────────────────────────────────────────

describe("MessageBubble - streaming", () => {
  it("renders thinking phase as ThinkingBlock during streaming", () => {
    // When isStreaming=true and streamingPhase="thinking", content should render as ThinkingBlock (italic)
    const msg = makeMessage({
      role: "assistant",
      content: "Analyzing the problem...",
      isStreaming: true,
      streamingPhase: "thinking",
    });
    const { container } = render(<MessageBubble message={msg} />);

    // ThinkingBlock renders with italic class
    const italicDiv = container.querySelector(".italic");
    expect(italicDiv).toBeTruthy();
    expect(screen.getByText("Analyzing the problem...")).toBeTruthy();
  });

  it("renders streaming text phase with a blinking cursor", () => {
    // When isStreaming=true and streamingPhase="text", a cursor element should appear
    const msg = makeMessage({
      role: "assistant",
      content: "Writing response...",
      isStreaming: true,
      streamingPhase: "text",
    });
    render(<MessageBubble message={msg} />);

    // The cursor is rendered via data-testid="assistant-stream-cursor"
    expect(screen.getByTestId("assistant-stream-cursor")).toBeTruthy();
    expect(screen.getByText("Writing response...")).toBeTruthy();
  });

  it("does not show cursor when not streaming", () => {
    // Non-streaming assistant message should not have a cursor
    const msg = makeMessage({
      role: "assistant",
      content: "Done.",
    });
    render(<MessageBubble message={msg} />);

    expect(screen.queryByTestId("assistant-stream-cursor")).toBeNull();
  });
});

// ─── ThinkingBlock edge cases ───────────────────────────────────────────────

describe("MessageBubble - ThinkingBlock", () => {
  it("renders nothing for empty/whitespace thinking content", () => {
    // Empty thinking blocks are common after the Opus 4.7 bump — they used to
    // surface as a literal "No thinking text captured." placeholder between
    // assistant turns, which read as garbage. The block must now render null
    // so the chat stays clean.
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "thinking", thinking: "   " },
      ],
    });
    render(<MessageBubble message={msg} />);

    expect(screen.queryByText("No thinking text captured.")).toBeNull();
  });

  it("does not show 'Show more' for short thinking content", () => {
    // Short text (fewer than 8 lines and under 600 chars) should not have a button
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "thinking", thinking: "Short thought." },
      ],
    });
    render(<MessageBubble message={msg} />);

    expect(screen.queryByText("Show more")).toBeNull();
  });

  it("triggers 'Show more' when thinking content exceeds 600 chars", () => {
    // isLong is true when normalized.length > 600 even with few lines
    const longText = "A".repeat(650);
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "thinking", thinking: longText },
      ],
    });
    render(<MessageBubble message={msg} />);

    expect(screen.getByText("Show more")).toBeTruthy();
  });
});

// ─── BashResultBlock edge cases ─────────────────────────────────────────────

describe("MessageBubble - BashResultBlock", () => {
  it("renders error BashResultBlock with error styling and 'Show all' toggle", () => {
    // Bash tool_result with is_error=true and many lines should show error styling
    const outputLines = Array.from({ length: 25 }, (_, i) => `error-line-${i + 1}`).join("\n");
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-err", name: "Bash", input: { command: "bad-cmd" } },
        { type: "tool_result", tool_use_id: "tu-err", content: outputLines, is_error: true },
      ],
    });
    const { container } = render(<MessageBubble message={msg} />);

    // Failure is communicated without relying on color. The disclosure exposes
    // the same visible tail/full state to keyboard and screen reader users.
    expect(screen.getByText("Tool failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show all", expanded: false })).toBeTruthy();
    // Error styling applied to the pre element
    const errorPre = container.querySelector(".text-cc-error");
    expect(errorPre).toBeTruthy();

    // Footer counter text uses error styling class
    const footerSpan = screen.getByText(/last 20 of \d+/);
    expect(footerSpan).toBeTruthy();

    // Click "Show all" to expand
    fireEvent.click(screen.getByText("Show all"));
    expect(screen.getByRole("button", { name: "Show tail", expanded: true })).toBeTruthy();
    // After expansion, footer shows total line count
    expect(screen.getByText(/25 lines/)).toBeTruthy();
    expect(screen.getByText("Show tail")).toBeTruthy();

    // Click "Show tail" to collapse back
    fireEvent.click(screen.getByText("Show tail"));
    expect(screen.getByText(/last 20 of 25/)).toBeTruthy();
  });

  it("renders short Bash output without toggle controls", () => {
    // Output with fewer than 20 lines should not show Show all / Show tail
    const shortOutput = "line1\nline2\nline3";
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-short", name: "Bash", input: { command: "ls" } },
        { type: "tool_result", tool_use_id: "tu-short", content: shortOutput },
      ],
    });
    render(<MessageBubble message={msg} />);

    expect(screen.queryByText("Show all")).toBeNull();
    expect(screen.queryByText("Show tail")).toBeNull();
    expect(screen.getByText(/line1/)).toBeTruthy();
  });
});

// ─── ToolGroupBlock expand/collapse ─────────────────────────────────────────

describe("MessageBubble - ToolGroupBlock", () => {
  it("expands tool group on click to show individual items with preview", () => {
    // Create a group of 3 Read tools and verify expand reveals preview for each item
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-g1", name: "Read", input: { file_path: "/src/a.ts" } },
        { type: "tool_use", id: "tu-g2", name: "Read", input: { file_path: "/src/b.ts" } },
        { type: "tool_use", id: "tu-g3", name: "Read", input: { file_path: "/src/c.ts" } },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Group shows count badge "3"
    expect(screen.getByText("3")).toBeTruthy();

    // Click to expand the group
    fireEvent.click(screen.getByRole("button"));

    // Individual previews should be visible (getPreview for Read returns last 2 path segments)
    expect(screen.getByText("src/a.ts")).toBeTruthy();
    expect(screen.getByText("src/b.ts")).toBeTruthy();
    expect(screen.getByText("src/c.ts")).toBeTruthy();
  });

  it("collapses tool group on second click", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-h1", name: "Grep", input: { pattern: "foo" } },
        { type: "tool_use", id: "tu-h2", name: "Grep", input: { pattern: "bar" } },
      ],
    });
    render(<MessageBubble message={msg} />);

    const button = screen.getByRole("button");

    // Expand
    fireEvent.click(button);
    expect(screen.getByText("foo")).toBeTruthy();

    // Collapse
    fireEvent.click(button);
    expect(screen.queryByText("foo")).toBeNull();
  });

  it("renders tool group items with JSON fallback when no preview available", () => {
    // Tools with no getPreview match fall back to JSON.stringify of input
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-u1", name: "CustomTool", input: { key: "val" } },
        { type: "tool_use", id: "tu-u2", name: "CustomTool", input: { key: "val2" } },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Expand
    fireEvent.click(screen.getByRole("button"));
    // Fallback shows JSON.stringify(input).slice(0, 80)
    expect(screen.getByText(/{"key":"val"}/)).toBeTruthy();
  });
});

// ─── streamStatus rendering (PLAN Task 12) ──────────────────────────────────

describe("MessageBubble - interrupted stream status", () => {
  it("renders an Interrupted indicator on assistant messages with streamStatus 'interrupted'", () => {
    // Server synthesises an assistant frame with `streamStatus: "interrupted"`
    // after the CLI disconnects mid-stream. The bubble must explicitly tell
    // users the reply was cut so they don't read truncated text as final.
    const msg = makeMessage({
      role: "assistant",
      content: "I will start by reading the middleware file. The current",
      streamStatus: "interrupted",
    });
    render(<MessageBubble message={msg} />);

    expect(screen.getByText(/Interrupted/)).toBeTruthy();
    // The badge uses role="status" so AT users get an announcement instead
    // of having to parse the truncated body for the cut.
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("renders Interrupted indicator alongside structured content blocks", () => {
    // When the partial stream produced enough text to land as content blocks
    // (rare but possible if a delta included a code fence boundary), the
    // badge still needs to render at the bottom of the bubble.
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "text", text: "Beginning the refactor — first I'll" },
      ],
      streamStatus: "interrupted",
    });
    render(<MessageBubble message={msg} />);

    expect(screen.getByText(/Interrupted/)).toBeTruthy();
  });

  it("does NOT render Interrupted indicator on streamStatus 'complete'", () => {
    // Completed messages must not carry the warning visual. This protects
    // against accidental migrations that flip the default from "absent"
    // (treated as complete) to "interrupted" for legacy histories.
    const msg = makeMessage({
      role: "assistant",
      content: "Final answer, all done.",
      streamStatus: "complete",
    });
    render(<MessageBubble message={msg} />);

    expect(screen.queryByText(/Interrupted/)).toBeNull();
  });

  it("does NOT render Interrupted indicator when streamStatus is absent (legacy migration default)", () => {
    // Existing on-disk histories predating Task 12 lack the field. The
    // renderer must treat absent as "complete", not as "interrupted",
    // otherwise every legacy chat shows the warning on first load.
    const msg = makeMessage({
      role: "assistant",
      content: "Legacy reply with no streamStatus field.",
    });
    render(<MessageBubble message={msg} />);

    expect(screen.queryByText(/Interrupted/)).toBeNull();
  });

  it("passes accessibility scan with interrupted indicator visible", async () => {
    // The interrupted badge is a new piece of always-on chrome on cut
    // bubbles. axe must remain green so the new role="status" element
    // doesn't introduce a contrast or aria violation on first ship.
    //
    // NB: we use an empty-content message so the scan exercises ONLY the
    // badge surface. Including a content body would route through the
    // file-level react-markdown mock, which (intentionally) exercises
    // every renderer including a standalone <li> — that's a known mock
    // artefact and is not what this axe scan is checking.
    const { axe } = await import("vitest-axe");
    const msg = makeMessage({
      role: "assistant",
      content: "",
      streamStatus: "interrupted",
    });
    const { container } = render(<MessageBubble message={msg} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

// ─── ContentBlockRenderer edge case ─────────────────────────────────────────

describe("MessageBubble - ContentBlockRenderer", () => {
  it("returns null for unknown content block types", () => {
    // Unknown block types should be silently ignored (render nothing)
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "text", text: "Known block" },
        // Force an unknown type via type assertion
        { type: "image" as "text", text: "" } as unknown as ContentBlock,
      ],
    });
    render(<MessageBubble message={msg} />);

    // The known text block renders, the unknown one does not crash
    expect(screen.getByText("Known block")).toBeTruthy();
  });

  it("renders tool_result linked to Bash tool_use as BashResultBlock", () => {
    // When tool_result is linked to a Bash tool_use via matching IDs, it renders as BashResultBlock
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-linked", name: "Bash", input: { command: "echo ok" } },
        { type: "tool_result", tool_use_id: "tu-linked", content: "head\n" + "ok\n".repeat(19) + "tail" },
      ],
    });
    render(<MessageBubble message={msg} />);

    // Only linked Bash output offers the 20-line tail and full log toggle.
    expect(screen.getByText("last 20 of 21")).toBeTruthy();
    expect(screen.getByText(/tail$/).closest("pre")?.parentElement?.classList.contains("bg-cc-code-bg")).toBe(true);
  });

  it("renders non-Bash tool_result as generic pre block (not BashResultBlock)", () => {
    // tool_result linked to non-Bash tool renders as plain pre, not BashResultBlock
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [
        { type: "tool_use", id: "tu-read", name: "Read", input: { file_path: "/x" } },
        { type: "tool_result", tool_use_id: "tu-read", content: "file contents here" },
      ],
    });
    render(<MessageBubble message={msg} />);

    expect(screen.getByText("file contents here")).toBeTruthy();
  });
});

// Observer findings card gate (observer review 2026-10-15, checkpoint 149
// WARN): a findings-shaped JSON reply card-renders ONLY with observer
// provenance — an ordinary assistant replying "[]" stays plain markdown.
describe("observer findings rendering gate", () => {
  const FINDINGS_TEXT = JSON.stringify([
    { severity: "STOP", claim: "swallowed error", evidence_path: "src/a.ts", confidence: "high" },
  ]);

  it("card-renders a findings array for an observer session (plain content path)", () => {
    const msg = makeMessage({ role: "assistant", content: FINDINGS_TEXT });
    render(<MessageBubble message={msg} isObserverSession />);
    expect(screen.getByRole("list", { name: "Observer findings" })).toBeTruthy();
    expect(screen.getByText("swallowed error")).toBeTruthy();
  });

  it("card-renders a findings array in a content block for an observer session", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      contentBlocks: [{ type: "text", text: "[]" }],
    });
    render(<MessageBubble message={msg} isObserverSession />);
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("does NOT card-render for a non-observer session — raw JSON stays markdown", () => {
    const msg = makeMessage({ role: "assistant", content: "[]" });
    render(<MessageBubble message={msg} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("list", { name: "Observer findings" })).toBeNull();
  });

  it("does NOT card-render while streaming (partial JSON must not flip mid-stream)", () => {
    const msg = makeMessage({ role: "assistant", content: FINDINGS_TEXT, isStreaming: true });
    render(<MessageBubble message={msg} isObserverSession />);
    expect(screen.queryByRole("list", { name: "Observer findings" })).toBeNull();
  });

  // Observer review 2026-10-15 (checkpoint 150, STOP): the content-block
  // path must honour the same streaming gate — a streaming message whose
  // text arrives as contentBlocks must not card-render mid-stream either.
  it("does NOT card-render a streaming message with contentBlocks", () => {
    const msg = makeMessage({
      role: "assistant",
      content: "",
      isStreaming: true,
      contentBlocks: [{ type: "text", text: "[]" }],
    });
    render(<MessageBubble message={msg} isObserverSession />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

// Rendered axe scan of #/playground (2026-10-28): wide code blocks and tables
// scroll horizontally, and a scroll container with no focusable child cannot be
// scrolled from the keyboard (axe scrollable-region-focusable, WCAG 2.1.1).
// jsdom has no layout, so axe cannot see the overflow here; assert the contract.
describe("MessageBubble - keyboard-scrollable markdown", () => {
  it("code blocks and table wrappers are in the tab order", () => {
    const msg = makeMessage({ role: "assistant", content: "x" });
    const { container } = render(<MessageBubble message={msg} />);
    const pres = container.querySelectorAll("pre.overflow-x-auto");
    expect(pres.length).toBeGreaterThan(0);
    pres.forEach((p) => expect(p.getAttribute("tabindex")).toBe("0"));
    const table = container.querySelector("table")!;
    expect(table.parentElement!.className).toContain("overflow-x-auto");
    expect(table.parentElement!.getAttribute("tabindex")).toBe("0");
  });
});

// A reply may interleave user-visible text and private reasoning or tool output.
it("copies only assistant text and lets users copy a single code block", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    const message = makeMessage({ role: "assistant", content: "", contentBlocks: [
      { type: "text", text: "Ответ" },
      { type: "thinking", thinking: "private" },
      { type: "tool_result", tool_use_id: "one", content: "private output" },
      { type: "text", text: "界" },
    ] });
    const { rerender } = render(<MessageBubble message={message} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
    expect(writeText).toHaveBeenLastCalledWith("Ответ\n\n界");
    fireEvent.click(screen.getAllByRole("button", { name: "Copy code" })[0]);
    expect(writeText).toHaveBeenLastCalledWith("const x = 1;\nconst y = 2;");
    await screen.findAllByRole("button", { name: "Copied" });
    rerender(<MessageBubble message={{ ...message, isStreaming: true }} />);
    expect(screen.queryByRole("button", { name: /Copy|Copied/ })).toBeNull();
  } finally {
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  }
});
