import { CopyButton } from "./ui/CopyButton.js";
import { useState, useMemo, useId, type ComponentProps } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatMessage, ContentBlock } from "../types.js";
import { ToolBlock, getToolIcon, getToolLabel, getPreview, ToolIcon } from "./ToolBlock.js";
import { AssistantAvatar } from "./chat/AssistantAvatar.js";
import { ObserverFindingsBlock, parseObserverFindingsMessage } from "./chat/ObserverFindingsBlock.js";
import { RESUME_INTERRUPTED_LABEL } from "../utils/resume-interrupted.js";
import { GuardDenialCard } from "./GuardDenialBanner.js";
import { TurnFailureCard, TurnFailureNotice } from "./chat/TurnFailureCard.js";
import { SectionErrorBoundary } from "./SectionErrorBoundary.js";

export function MessageBubble({
  message,
  isObserverSession = false,
  sessionId,
}: {
  message: ChatMessage;
  isObserverSession?: boolean;
  /** Needed by interactive system cards (turn-failure Retry / Restart). */
  sessionId?: string;
}) {
  if (message.role === "system" && message.guardDenial) {
    return <GuardDenialCard denial={message.guardDenial} />;
  }

  if (message.role === "system" && message.systemVariant === "turn-failure" && message.turnFailure) {
    // A failure kind from a newer server must break only this card, not the chat.
    return (
      <SectionErrorBoundary label="Turn failure card">
        {sessionId ? <TurnFailureNotice sessionId={sessionId} message={message} /> : <TurnFailureCard failure={message.turnFailure} />}
      </SectionErrorBoundary>
    );
  }

  if (message.role === "system" && message.systemVariant === "resume-interrupted") {
    return <ResumeInterruptedNote diagnostic={message.content} />;
  }

  if (message.role === "system" && message.systemVariant === "error") {
    return (
      <div className="flex items-center gap-3 py-1 min-w-0">
        <div className="shrink-0 flex-1 h-px bg-cc-error/30" />
        <span className="text-[11px] text-cc-error font-mono-code px-1 min-w-0 break-words text-center">
          {message.content}
        </span>
        <div className="shrink-0 flex-1 h-px bg-cc-error/30" />
      </div>
    );
  }

  if (message.role === "system") {
    return (
      <div className="flex items-center gap-3 py-1 min-w-0">
        <div className="shrink-0 flex-1 h-px bg-cc-border" />
        <span className="text-[11px] text-cc-muted italic font-mono-code px-1 min-w-0 break-words text-center">
          {message.content}
        </span>
        <div className="shrink-0 flex-1 h-px bg-cc-border" />
      </div>
    );
  }

  if (message.role === "user") {
    return (
      <div className="flex min-w-0 justify-end">
        <div className="min-w-0 max-w-[94%] sm:max-w-[84%] px-3 sm:px-4 py-2.5 rounded-lg border-r-2 border-cc-primary bg-cc-user-bubble text-cc-fg [overflow-wrap:anywhere]">
          {message.origin === "auto_resume" && (
            // Sent by Aura after a usage limit reset, not typed by the user.
            <div className="text-[11px] text-cc-muted mb-1" data-testid="auto-resume-caption">
              Автопродолжение после лимита
            </div>
          )}
          {message.images && message.images.length > 0 && (
            <div className="flex gap-2 flex-wrap mb-2">
              {message.images.map((img, i) => (
                <img
                  key={i}
                  src={`data:${img.media_type};base64,${img.data}`}
                  alt="attachment"
                  className="max-w-[150px] sm:max-w-[200px] max-h-[120px] sm:max-h-[150px] rounded-xl object-cover border border-cc-border/30"
                />
              ))}
            </div>
          )}
          <div className="text-sm sm:text-[15px] leading-relaxed break-words">
            <MarkdownContent text={message.content} />
          </div>
        </div>
      </div>
    );
  }

  // Assistant message
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <AssistantMessage message={message} isObserverSession={isObserverSession} />
    </div>
  );
}

interface ToolGroupItem {
  id: string;
  name: string;
  input: Record<string, unknown>;
}
interface ToolUseInfo {
  name: string;
  input: Record<string, unknown>;
}

interface ParsedToolAuthError {
  message: string;
  requestId?: string;
  statusCode?: string;
  /** Original tool-result body, kept so the auth-error card never discards the
   *  developer's real output — it stays available behind a "show raw" toggle
   *  (council review 2026-06-30 P1 #4). */
  raw: string;
}

type GroupedBlock =
  | { kind: "content"; block: ContentBlock }
  | { kind: "tool_group"; name: string; items: ToolGroupItem[] };

function groupContentBlocks(blocks: ContentBlock[]): GroupedBlock[] {
  const groups: GroupedBlock[] = [];

  for (const block of blocks) {
    if (block.type === "tool_use") {
      const last = groups[groups.length - 1];
      if (last?.kind === "tool_group" && last.name === block.name) {
        last.items.push({ id: block.id, name: block.name, input: block.input });
      } else {
        groups.push({
          kind: "tool_group",
          name: block.name,
          items: [{ id: block.id, name: block.name, input: block.input }],
        });
      }
    } else {
      groups.push({ kind: "content", block });
    }
  }

  return groups;
}

function mapToolUsesById(blocks: ContentBlock[]): Map<string, ToolUseInfo> {
  const map = new Map<string, ToolUseInfo>();
  for (const block of blocks) {
    if (block.type === "tool_use") {
      map.set(block.id, { name: block.name, input: block.input });
    }
  }
  return map;
}

// Local filesystem/search tools never cross a provider auth boundary; their
// bodies are the main false-positive source (a grep over source that mentions
// "authentication_error", a failing assertion on "Invalid API key"). The
// auth-error reframing is reserved for tools that actually hit a provider API
// (council review 2026-06-30 P1 #4 / P2 #8).
const NON_PROVIDER_TOOLS = new Set([
  "Read", "Write", "Edit", "MultiEdit", "NotebookEdit",
  "Grep", "Glob", "LS", "TodoWrite",
]);

// High-signal, full-phrase auth markers a real provider emits in plaintext
// (claude + OpenAI/codex shapes). Deliberately NOT short fragments like
// "invalid api key" that legitimately appear in source or test output — those
// only count inside a structured error envelope.
const PROVIDER_AUTH_PHRASES = [
  "failed to authenticate",
  "incorrect api key provided",
  "you didn't provide an api key",
  "oauth token has expired",
  "invalid x-api-key",
  "could not resolve authentication method",
];

const AUTH_ERROR_TYPE_RE =
  /(authentication|unauthorized|permission|invalid[_-]?(?:x[_-]?)?api[_-]?key|oauth)/i;

/**
 * Muted, collapsed note for the result frame Claude emits to close a turn that
 * was cut off — by a restart (`--resume`) or by the user's Stop; the frame
 * cannot tell which, so the label is cause-neutral
 * (`utils/resume-interrupted.ts`). Not an error of the
 * current work, so it reads like the other system dividers; the raw diagnostic
 * stays one click away for debugging.
 *
 * Exported so `chat/CollapsedSystemMarkers.tsx` can reuse it verbatim inside
 * an expanded collapsed-marker group — a council review on PR #370 flagged
 * that the group was discarding `item.content` in favour of the generic
 * `RESUME_INTERRUPTED_LABEL`, losing the per-marker diagnostic
 * (`result_type`, `stop_reason`, …) that a lone marker still exposes through
 * this component.
 */
export function ResumeInterruptedNote({ diagnostic }: { diagnostic: string }) {
  return (
    <details className="group py-1 min-w-0" data-testid="resume-interrupted-note">
      <summary className="flex items-center gap-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden min-w-0">
        <span className="shrink-0 flex-1 h-px bg-cc-border" aria-hidden="true" />
        <span className="text-[11px] text-cc-muted italic font-mono-code px-1 min-w-0 break-words text-center">
          {RESUME_INTERRUPTED_LABEL}
          <span className="not-italic ml-1 group-open:hidden" aria-hidden="true">▸</span>
          <span className="not-italic ml-1 hidden group-open:inline" aria-hidden="true">▾</span>
        </span>
        <span className="shrink-0 flex-1 h-px bg-cc-border" aria-hidden="true" />
      </summary>
      <p className="mt-1 text-[11px] text-cc-muted font-mono-code text-center break-words">{diagnostic}</p>
    </details>
  );
}

/** Best-effort extraction of an embedded JSON object (handles a "API Error: 401
 *  {…}" prefix and a trailing-garbage suffix). Two bounded parse attempts, no
 *  ReDoS. */
function extractJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const lastEnd = text.lastIndexOf("}");
  if (start === -1 || lastEnd <= start) return null;
  const tryParse = (s: string): Record<string, unknown> | null => {
    try {
      const p = JSON.parse(s) as unknown;
      return p && typeof p === "object" ? (p as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const whole = tryParse(text.slice(start, lastEnd + 1));
  if (whole) return whole;
  let depth = 0;
  for (let i = start; i <= lastEnd; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return tryParse(text.slice(start, i + 1));
    }
  }
  return null;
}

function parseToolAuthError(content: string, toolName?: string): ParsedToolAuthError | null {
  if (toolName && NON_PROVIDER_TOOLS.has(toolName)) return null;
  const trimmed = content.trim();
  if (!trimmed) return null;

  // Structured oracle first: a provider error envelope { type:"error",
  // error:{ type, message } } or an explicit 401/403 status. This is what
  // distinguishes a real auth failure from arbitrary tool output that merely
  // mentions auth.
  const obj = extractJsonObject(trimmed);
  const errEnvelope =
    obj && typeof obj.error === "object" && obj.error
      ? (obj.error as Record<string, unknown>)
      : obj;
  const errorType = typeof errEnvelope?.type === "string" ? errEnvelope.type : undefined;
  const envelopeMessage =
    typeof errEnvelope?.message === "string" ? errEnvelope.message : undefined;
  const requestId =
    (typeof obj?.request_id === "string" ? obj.request_id : undefined)
    ?? trimmed.match(/"request_id"\s*:\s*"([^"\\]+)"/)?.[1];

  const numericStatus =
    (typeof obj?.api_error_status === "number" ? String(obj.api_error_status) : undefined)
    ?? (typeof obj?.status === "number" ? String(obj.status) : undefined)
    ?? trimmed.match(/\b(?:API Error|status(?:Code)?|HTTP)\b[^0-9]{0,12}(\d{3})/i)?.[1];

  const statusIsAuth = numericStatus === "401" || numericStatus === "403";
  const typeIsAuth = errorType ? AUTH_ERROR_TYPE_RE.test(errorType) : false;

  // Fallback for bodies with no JSON envelope (e.g. an OpenAI plaintext key
  // error): require a high-signal full phrase, never a bare fragment.
  const lower = trimmed.toLowerCase();
  const phraseIsAuth = PROVIDER_AUTH_PHRASES.some((p) => lower.includes(p));

  if (!statusIsAuth && !typeIsAuth && !phraseIsAuth) return null;

  let message = envelopeMessage || "Authentication failed";
  if (numericStatus) {
    message = `${message} (API ${numericStatus})`;
  }

  return { message, requestId, statusCode: numericStatus, raw: trimmed };
}

const copyStyle = "min-h-8 px-2 text-xs font-medium text-cc-muted hover:text-cc-fg hover:bg-cc-hover rounded-md cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-focus";

function AssistantMessage({ message, isObserverSession = false }: { message: ChatMessage; isObserverSession?: boolean }) {
  const blocks = message.contentBlocks || [];

  const grouped = useMemo(() => groupContentBlocks(blocks), [blocks]);
  const toolUseById = useMemo(() => mapToolUsesById(blocks), [blocks]);
  const isInterrupted = message.streamStatus === "interrupted";
  // Copy visible answer text only. Tool inputs, logs and thinking may contain secrets.
  const reply = message.isStreaming || isObserverSession || isInterrupted ? "" : blocks.length
    ? blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n\n")
    : message.content;
  const copyReply = reply?.trim() ? <CopyButton label="Copy reply" className={copyStyle} value={reply} /> : null;

  if (blocks.length === 0 && message.content) {
    // During streaming thinking phase, render as faded italic inline text
    const isThinkingPhase = message.isStreaming && message.streamingPhase === "thinking";
    return (
      <div className="flex items-start gap-3">
        <AssistantAvatar size="sm" />
        <div className="flex-1 min-w-0">
          {isThinkingPhase ? (
            <ThinkingBlock text={message.content} />
          ) : (
            <AssistantTextContent text={message.content} showCursor={!!message.isStreaming} isStreaming={!!message.isStreaming} isObserverSession={isObserverSession} />
          )}
          {isInterrupted ? <InterruptedBadge /> : copyReply}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3">
      <AssistantAvatar size="sm" />
      <div className="flex-1 min-w-0 space-y-3">
        {grouped.map((group, i) => {
          if (group.kind === "content") {
            return <ContentBlockRenderer key={i} block={group.block} toolUseById={toolUseById} isObserverSession={isObserverSession} isStreaming={!!message.isStreaming} />;
          }
          // Single tool_use renders as before
          if (group.items.length === 1) {
            const item = group.items[0];
            return <ToolBlock key={i} name={item.name} input={item.input} toolUseId={item.id} />;
          }
          // Grouped tool_uses
          return <ToolGroupBlock key={i} name={group.name} items={group.items} />;
        })}
        {isInterrupted ? <InterruptedBadge /> : copyReply}
      </div>
    </div>
  );
}

/**
 * PLAN Task 12 — small inline indicator under an assistant bubble whose
 * stream was cut by a CLI disconnect/death. Uses `role="status"` so AT
 * users get an explicit announcement rather than reading a truncated reply
 * as if it were complete. Renders inline at the bottom of the bubble so
 * the visual cut stays attached to its content.
 */
function InterruptedBadge() {
  return (
    <div
      role="status"
      className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-cc-warning bg-cc-warning/10 border border-cc-warning/30 rounded-md px-2 py-0.5"
    >
      <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="w-3 h-3">
        <path d="M7.293 1.293a1 1 0 0 1 1.414 0L15 7.586a1 1 0 0 1 0 1.414l-6.293 6.293a1 1 0 0 1-1.414 0L1 9a1 1 0 0 1 0-1.414L7.293 1.293Zm.707 3.039a.75.75 0 0 0-.75.75v3.5a.75.75 0 1 0 1.5 0v-3.5a.75.75 0 0 0-.75-.75Zm0 6.5a.875.875 0 1 0 0 1.75.875.875 0 0 0 0-1.75Z" />
      </svg>
      <span>Interrupted — CLI disconnected before reply completed</span>
    </div>
  );
}

/**
 * Assistant text with the observer-reply special case: a council observer's
 * final message is a bare JSON findings array (observer reply contract) —
 * render it as severity cards instead of raw JSON. A streaming message is
 * never card-rendered (partial JSON cannot parse, and the gate keeps the
 * raw→card flip from happening mid-stream); everything that is not a strict
 * findings array falls through to markdown unchanged.
 */
function AssistantTextContent({ text, showCursor = false, isStreaming = false, isObserverSession = false }: { text: string; showCursor?: boolean; isStreaming?: boolean; isObserverSession?: boolean }) {
  // Provenance gate (observer review 2026-10-15, checkpoint 149 WARN): JSON
  // shape alone cannot distinguish an observer reply from an ordinary
  // assistant message that happens to be a findings-shaped array (e.g. a
  // plain "[]"). Only messages from the council pair's OBSERVER session may
  // card-render.
  const findings = isStreaming || !isObserverSession ? null : parseObserverFindingsMessage(text);
  if (findings) {
    return <ObserverFindingsBlock findings={findings} />;
  }
  return <MarkdownContent text={text} showCursor={showCursor} copyCode={!isStreaming} />;
}

function MarkdownContent({ text, showCursor = false, copyCode = false }: { text: string; showCursor?: boolean; copyCode?: boolean }) {
  return (
    <div className="markdown-body text-[14px] sm:text-[15px] text-cc-fg leading-relaxed overflow-hidden [&>p:has(+.stream-cursor)]:inline">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => (
            <p className="mb-3 last:mb-0">{children}</p>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-cc-fg">{children}</strong>
          ),
          em: ({ children }) => (
            <em className="italic">{children}</em>
          ),
          h1: ({ children }) => (
            <h1 className="text-xl font-bold text-cc-fg mt-4 mb-2">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-lg font-bold text-cc-fg mt-3 mb-2">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-base font-semibold text-cc-fg mt-3 mb-1">{children}</h3>
          ),
          ul: ({ children }) => (
            <ul className="list-disc pl-5 mb-3 space-y-1">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-5 mb-3 space-y-1">{children}</ol>
          ),
          li: ({ children }) => (
            <li className="text-cc-fg">{children}</li>
          ),
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer" className="text-cc-primary hover:underline">
              {children}
            </a>
          ),
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-cc-primary/30 pl-3 my-2 text-cc-muted italic">
              {children}
            </blockquote>
          ),
          hr: () => (
            <hr className="border-cc-border my-4" />
          ),
          code: (props: ComponentProps<"code">) => {
            const { children, className } = props;
            const match = /language-(\w+)/.exec(className || "");
            const isBlock = match || (typeof children === "string" && children.includes("\n"));

            if (isBlock) {
              const lang = match?.[1] || "";
              return (
                <div className="my-3 rounded-lg overflow-hidden border border-cc-border">
                  {(lang || copyCode) && (
                    <div className="px-3 py-1.5 bg-cc-code-bg border-b border-cc-border flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs text-cc-muted font-mono-code">
                        {lang || "Code"}
                      </span>
                      {copyCode && typeof children === "string" && (
                        <CopyButton label="Copy code" value={children.replace(/\n$/, "")} className={copyStyle} />
                      )}
                    </div>
                  )}
                  <pre tabIndex={0} className="px-3 sm:px-4 py-2.5 sm:py-3 bg-cc-code-bg text-cc-code-fg text-[12px] sm:text-[13px] font-mono-code leading-relaxed overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-focus">
                    <code>{children}</code>
                  </pre>
                </div>
              );
            }

            return (
              <code className="px-1.5 py-0.5 rounded-md bg-cc-fg/[0.06] text-[0.9em] font-mono-code text-cc-fg [overflow-wrap:anywhere]">
                {children}
              </code>
            );
          },
          pre: ({ children }) => <>{children}</>,
          table: ({ children }) => (
            <div tabIndex={0} className="overflow-x-auto my-2 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-focus">
              <table className="min-w-full text-sm border border-cc-border rounded-lg overflow-hidden">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-cc-code-bg/50">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="px-3 py-1.5 text-left text-xs font-semibold text-cc-fg border-b border-cc-border">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-1.5 text-xs text-cc-fg border-b border-cc-border">
              {children}
            </td>
          ),
        }}
      >
        {text}
      </Markdown>
      {showCursor && (
        <span
          data-testid="assistant-stream-cursor"
          aria-hidden="true"
          className="stream-cursor inline-block w-[3px] h-[18px] bg-cc-primary rounded-full ml-0.5 align-middle motion-safe:animate-[pulse-dot_1s_ease-in-out_infinite]"
        />
      )}
    </div>
  );
}

function ContentBlockRenderer({
  block,
  toolUseById,
  isObserverSession = false,
  isStreaming = false,
}: {
  block: ContentBlock;
  toolUseById: Map<string, ToolUseInfo>;
  isObserverSession?: boolean;
  /** Observer review 2026-10-15 (checkpoint 150, STOP): the streaming gate
   *  must cover the content-block path too — without it a streaming message
   *  whose text arrives as blocks could card-render mid-stream. */
  isStreaming?: boolean;
}) {
  if (block.type === "text") {
    return <AssistantTextContent text={block.text} isObserverSession={isObserverSession} isStreaming={isStreaming} />;
  }

  if (block.type === "thinking") {
    return <ThinkingBlock text={block.thinking} />;
  }

  if (block.type === "tool_use") {
    return <ToolBlock name={block.name} input={block.input} toolUseId={block.id} />;
  }

  if (block.type === "tool_result") {
    const content = typeof block.content === "string" ? block.content : JSON.stringify(block.content);
    const linkedTool = toolUseById.get(block.tool_use_id);
    const toolName = linkedTool?.name;
    const isError = block.is_error ?? false;
    const authError = isError ? parseToolAuthError(content, toolName) : null;
    // Bash output is shown raw BEFORE the auth-error check on purpose: a Bash
    // step (e.g. `curl https://api…` returning 401) is exactly where the body
    // is most likely to contain auth phrases the user wants to see verbatim, so
    // it is never reframed into the auth-error card.
    if (toolName === "Bash") {
      return <BashResultBlock text={content} isError={isError} />;
    }
    if (authError) {
      return <ToolAuthErrorBlock error={authError} />;
    }
    return (
      <div className={`rounded-md bg-cc-code-bg overflow-hidden border-l-2 ${isError ? "border-cc-error" : "border-cc-border"}`}>
        {isError && <p className="px-3 pt-2 text-xs font-semibold text-cc-error">Tool failed</p>}
        <pre className={`text-[12px] font-mono-code px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed max-h-60 overflow-y-auto ${
          isError ? "text-cc-error" : "text-cc-code-fg"
        }`}>
          {content}
        </pre>
      </div>
    );
  }

  return null;
}

function BashResultBlock({ text, isError }: { text: string; isError: boolean }) {
  const lines = text.split(/\r?\n/);
  const hasMore = lines.length > 20;
  const [showFull, setShowFull] = useState(false);
  const rendered = showFull || !hasMore ? text : lines.slice(-20).join("\n");

  return (
    <div className={`rounded-md bg-cc-code-bg overflow-hidden border-l-2 ${isError ? "border-cc-error" : "border-cc-border"}`}>
      {isError && <p className="px-3 pt-2 text-xs font-semibold text-cc-error">Tool failed</p>}
      <pre className={`text-[12px] font-mono-code px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed ${
        isError ? "text-cc-error" : "text-cc-code-fg"
      }`}>
        {rendered}
      </pre>
      {hasMore && (
        <div className="px-3 pb-1.5 flex items-center justify-between">
          <span className={`text-xs tabular-nums ${isError ? "text-cc-error" : "text-cc-muted"}`}>
            {showFull ? `${lines.length} lines` : `last 20 of ${lines.length}`}
          </span>
          <button
            type="button"
            aria-expanded={showFull}
            onClick={() => setShowFull(!showFull)}
            className="min-h-7 text-xs font-medium text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
          >
            {showFull ? "Show tail" : "Show all"}
          </button>
        </div>
      )}
    </div>
  );
}

function ToolAuthErrorBlock({ error }: { error: ParsedToolAuthError }) {
  const [showRaw, setShowRaw] = useState(false);
  const headingId = useId();
  return (
    // role="status" + aria-labelledby make the error nature explicit to AT
    // without relying on the red token alone (council review P2 #9 / a11y F6).
    <div
      role="status"
      aria-labelledby={headingId}
      className="rounded-lg border border-cc-error/25 bg-cc-error/8 px-3 py-2"
    >
      <div id={headingId} className="text-[12px] font-medium text-cc-error">
        Authentication failed
      </div>
      <div className="mt-1 text-[12px] leading-relaxed text-cc-fg">
        {error.message}
      </div>
      {error.requestId ? (
        // Full cc-muted (no opacity) at 11px to clear WCAG 1.4.3 AA in both
        // themes (a11y F5 — the prior text-[10px] cc-muted/70 failed contrast).
        <div className="mt-1 text-[11px] font-mono-code text-cc-muted">
          Request ID: {error.requestId}
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => setShowRaw((v) => !v)}
        aria-expanded={showRaw}
        className="mt-1.5 min-h-7 text-xs font-medium text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
      >
        {showRaw ? "Hide raw" : "Show raw"}
      </button>
      {showRaw ? (
        <pre className="mt-1 text-[11px] font-mono-code px-2 py-1.5 rounded bg-cc-code-bg text-cc-code-fg whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed max-h-60 overflow-y-auto">
          {error.raw}
        </pre>
      ) : null}
    </div>
  );
}

function ToolGroupBlock({ name, items }: { name: string; items: ToolGroupItem[] }) {
  const [open, setOpen] = useState(false);
  const iconType = getToolIcon(name);
  const label = getToolLabel(name);

  return (
    <div className="min-w-0 overflow-hidden rounded-md border border-cc-border bg-cc-sidebar [overflow-wrap:anywhere]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="w-full flex min-h-9 items-center gap-2 px-2.5 py-1.5 text-left focus-visible:-outline-offset-2 hover:bg-cc-hover transition-colors cursor-pointer"
      >
        <svg
          viewBox="0 0 16 16"
          fill="currentColor"
          className={`w-3 h-3 text-cc-muted motion-safe:transition-transform shrink-0 ${open ? "rotate-90" : ""}`}
        >
          <path d="M6 4l4 4-4 4" />
        </svg>
        <ToolIcon type={iconType} />
        <span className="min-w-0 text-xs font-semibold text-cc-fg">{label}</span>
        <span className="text-xs text-cc-muted font-mono-code tabular-nums">
          {items.length}
        </span>
      </button>

      {open && (
        <div className="border-t border-cc-border px-3 py-1.5">
          {items.map((item, i) => {
            const preview = getPreview(item.name, item.input);
            return (
              <div key={item.id || i} className="flex items-center gap-2 py-1 text-xs text-cc-muted font-mono-code truncate">
                <span className="w-1 h-1 rounded-full bg-cc-muted/40 shrink-0" />
                <span className="truncate">{preview || JSON.stringify(item.input).slice(0, 80)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ThinkingBlock({ text }: { text: string }) {
  const normalized = text.trim();
  const [expanded, setExpanded] = useState(false);

  // Empty/whitespace thinking blocks are common after Opus 4.7 — render nothing
  // rather than a "No thinking text captured." placeholder.
  if (!normalized) return null;

  const lines = normalized.split("\n");
  const isLong = lines.length > 8 || normalized.length > 600;
  const displayed = isLong && !expanded
    ? lines.slice(0, 8).join("\n")
    : normalized;

  return (
    <div>
      <div className="markdown-body text-[13px] text-cc-muted leading-relaxed italic border-l-2 border-cc-border pl-3">
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
            ul: ({ children }) => <ul className="list-disc pl-4 mb-2 space-y-0.5">{children}</ul>,
            ol: ({ children }) => <ol className="list-decimal pl-4 mb-2 space-y-0.5">{children}</ol>,
            li: ({ children }) => <li>{children}</li>,
            code: ({ children }) => (
              <code className="px-1 py-0.5 rounded bg-cc-fg/[0.03] text-cc-fg font-mono-code text-[12px] not-italic">
                {children}
              </code>
            ),
          }}
        >
          {displayed}
        </Markdown>
      </div>
      {isLong && !expanded && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="text-[11px] text-cc-muted hover:text-cc-fg cursor-pointer transition-colors"
        >
          Show more
        </button>
      )}
    </div>
  );
}
