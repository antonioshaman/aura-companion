import { CouncilCommands, DownloadProgress, LocalAI, TestWarning } from "./LocalAI.js";
import { IdePanel } from "./IdePanel.js";
import { SessionActivity } from "./TopBar.js";
import { ChatAccessibilityDemo } from "./ChatAccessibilityDemo.js";
import { useState, useEffect, useMemo } from "react";
import { PermissionBanner } from "./PermissionBanner.js";
import { MessageBubble } from "./MessageBubble.js";
import { CacheRewriteHint } from "./CacheRewriteHint.js";
import {
  ToolBlock,
  getToolIcon,
  getToolLabel,
  getPreview,
  ToolIcon,
} from "./ToolBlock.js";
import { DiffViewer } from "./DiffViewer.js";
import { useStore } from "../store.js";
import { navigateToSession, navigateHome } from "../utils/routing.js";
import { ClaudeMdEditor } from "./ClaudeMdEditor.js";
import { ChatView } from "./ChatView.js";
import { EmptyChatState } from "./chat/EmptyChatState.js";
import { AssistantAvatar } from "./chat/AssistantAvatar.js";
import { ResumeIndicator } from "./chat/ResumeIndicator.js";
import { CollapsedSystemMarkers } from "./chat/CollapsedSystemMarkers.js";
import { api } from "../api.js";
import type {
  PermissionRequest,
  ChatMessage,
  SessionState,
  McpServerDetail,
} from "../types.js";
import { AiValidationBadge } from "./AiValidationBadge.js";
import { AiValidationToggle } from "./AiValidationToggle.js";
import { ModelFallbackBanner } from "./ModelFallbackBanner.js";
import { TurnFailureCard } from "./chat/TurnFailureCard.js";
import { UsageLimitsReasonNote } from "./UsageLimitsReasonNote.js";
import { LlmAuthView } from "./diagnostics/LlmAuthCard.js";
import { SignInChip, SignInPanel } from "./llm-login/SignInPanel.js";
import { CredentialRenewalBanner } from "./llm-login/CredentialRenewalNotice.js";
import { LOGIN_NOW, loginAttempt, loginView } from "./llm-login/login-fixtures.js";
import { providerStatus } from "./diagnostics/llm-auth-fixtures.js";
import { doctorReport, LLM_AUTH_NOW, statusSnapshot } from "./diagnostics/llm-auth-fixtures.js";
import { describeLimitsPending, describeUsageLimitsReason } from "../../server/auth-status/auth-catalog.js";
import {
  PROVIDER_AUTH_STATES,
  PROVIDER_IDS,
  TURN_FAILURE_KINDS,
  LOGIN_ATTEMPT_STATES,
  LOGIN_FAILURE_REASONS,
  PLAN_CHECKS,
  USAGE_LIMITS_REASONS,
  type TurnFailure,
  type TurnFailureKind,
} from "../../server/auth-status/auth-types.js";
import { ContextAdvisoryBanner } from "./ContextAdvisoryBanner.js";
import { GuardDenialBanner } from "./GuardDenialBanner.js";
import type { GuardDenial } from "../types.js";
import { AutoResumeBanner } from "./AutoResumeBanner.js";
import { UpdateAvailableBanner } from "./UpdateAvailableBanner.js";
import {
  AutoProceedRestoreNotice,
  CouncilBudgetNotice,
  BlockerBanner,
  CheckpointCoverageList,
  ObserverProbeMessage,
  CouncilToggle,
  DegradedBanner,
  FindingsLog,
  ObserverPanel,
  ProviderBadges,
  type CouncilPairing,
} from "./council/index.js";
import type { ConvergenceNotCountedReason, GroupRecord, ObserverFinding } from "../types.js";
import { SecondReviewerSettings, type SecondReviewerConfig } from "./council/SecondReviewerSettings.js";
import { UiuxToolkitSettings } from "./UiuxToolkitSettings.js";
import { ToolkitStatusPill } from "./ToolkitStatusPill.js";
import type { ToolkitView } from "../api.js";
import { ToolExecutionBar } from "./ToolExecutionBar.js";
import { ToolTurnSummary } from "./ToolTurnSummary.js";
import type { ToolActivityEntry } from "../store/tasks-slice.js";
import type { TaskItem } from "../types.js";
import type {
  GitHubPRInfo,
  LinearIssue,
  LinearComment,
} from "../api.js";
import {
  GitHubPRDisplay,
  CodexRateLimitsSection,
  CodexTokenDetailsSection,
  ClaudeContextSection,
} from "./TaskPanel.js";
import { LinearLogo } from "./LinearLogo.js";
import { SessionCreationProgress } from "./SessionCreationProgress.js";
import { SessionLaunchOverlay } from "./SessionLaunchOverlay.js";
import { PlaygroundDockerUpdateDialog } from "./DockerUpdateDialog.js";
import { SessionItem } from "./SessionItem.js";
import { CliFailedBanner } from "./CliFailedBanner.js";
import type { CreationProgressEvent } from "../types.js";
import type { SessionItem as SessionItemType } from "../utils/project-grouping.js";

// ─── Mock Data ──────────────────────────────────────────────────────────────

const MOCK_SESSION_ID = "playground-session";

function mockPermission(
  overrides: Partial<PermissionRequest> & {
    tool_name: string;
    input: Record<string, unknown>;
  },
): PermissionRequest {
  return {
    request_id: `perm-${Math.random().toString(36).slice(2, 8)}`,
    tool_use_id: `tu-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
    ...overrides,
  };
}

const PERM_BASH = mockPermission({
  tool_name: "Bash",
  input: {
    command: "git log --oneline -20 && npm run build",
    description: "View recent commits and build the project",
  },
  permission_suggestions: [
    {
      type: "addRules" as const,
      rules: [
        {
          toolName: "Bash",
          ruleContent: "git log --oneline -20 && npm run build",
        },
      ],
      behavior: "allow" as const,
      destination: "session" as const,
    },
    {
      type: "addRules" as const,
      rules: [
        {
          toolName: "Bash",
          ruleContent: "git log --oneline -20 && npm run build",
        },
      ],
      behavior: "allow" as const,
      destination: "projectSettings" as const,
    },
  ],
});

const PERM_EDIT = mockPermission({
  tool_name: "Edit",
  input: {
    file_path: "/Users/stan/Dev/project/src/utils/format.ts",
    old_string:
      "export function formatDate(d: Date) {\n  return d.toISOString();\n}",
    new_string:
      'export function formatDate(d: Date, locale = "en-US") {\n  return d.toLocaleDateString(locale, {\n    year: "numeric",\n    month: "short",\n    day: "numeric",\n  });\n}',
  },
  permission_suggestions: [
    {
      type: "addRules" as const,
      rules: [{ toolName: "Edit" }],
      behavior: "allow" as const,
      destination: "session" as const,
    },
  ],
});

const PERM_WRITE = mockPermission({
  tool_name: "Write",
  input: {
    file_path: "/Users/stan/Dev/project/src/config.ts",
    content:
      'export const config = {\n  apiUrl: "https://api.example.com",\n  timeout: 5000,\n  retries: 3,\n  debug: process.env.NODE_ENV !== "production",\n};\n',
  },
});

const PERM_READ = mockPermission({
  tool_name: "Read",
  input: { file_path: "/Users/stan/Dev/project/package.json" },
  permission_suggestions: [
    {
      type: "addRules" as const,
      rules: [{ toolName: "Read" }],
      behavior: "allow" as const,
      destination: "session" as const,
    },
    {
      type: "addRules" as const,
      rules: [{ toolName: "Read" }],
      behavior: "allow" as const,
      destination: "userSettings" as const,
    },
  ],
});

const PERM_GLOB = mockPermission({
  tool_name: "Glob",
  input: { pattern: "**/*.test.ts", path: "/Users/stan/Dev/project/src" },
});

const PERM_GREP = mockPermission({
  tool_name: "Grep",
  input: {
    pattern: "TODO|FIXME|HACK",
    path: "/Users/stan/Dev/project/src",
    glob: "*.ts",
  },
});

const PERM_EXIT_PLAN = mockPermission({
  tool_name: "ExitPlanMode",
  input: {
    plan: `## Summary\nRefactor the authentication module to use JWT tokens instead of session cookies.\n\n## Changes\n1. **Add JWT utility** — new \`src/auth/jwt.ts\` with sign/verify helpers\n2. **Update middleware** — modify \`src/middleware/auth.ts\` to validate Bearer tokens\n3. **Migrate login endpoint** — return JWT in response body instead of Set-Cookie\n4. **Update tests** — adapt all auth tests to use token-based flow\n\n## Test plan\n- Run \`npm test -- --grep auth\`\n- Manual test with curl`,
    allowedPrompts: [
      { tool: "Bash", prompt: "run tests" },
      { tool: "Bash", prompt: "install dependencies" },
    ],
  },
});

const PERM_GENERIC = mockPermission({
  tool_name: "WebSearch",
  input: {
    query: "TypeScript 5.5 new features",
    allowed_domains: ["typescriptlang.org", "github.com"],
  },
  description: "Search the web for TypeScript 5.5 features",
});

const PERM_DYNAMIC = mockPermission({
  tool_name: "dynamic:code_interpreter",
  input: { code: "print('hello from dynamic tool')" },
  description: "Custom tool call: code_interpreter",
});

// AI Validation mock: uncertain verdict (shown to user with recommendation)
const PERM_AI_UNCERTAIN = mockPermission({
  tool_name: "Bash",
  input: { command: "npm install --save-dev @types/react" },
  ai_validation: {
    verdict: "uncertain",
    reason: "Package installation modifies node_modules",
    ruleBasedOnly: false,
  },
});

// AI Validation mock: safe recommendation (shown when auto-approve is off)
const PERM_AI_SAFE = mockPermission({
  tool_name: "Bash",
  input: { command: "git status" },
  ai_validation: {
    verdict: "safe",
    reason: "Read-only git command",
    ruleBasedOnly: false,
  },
});

// AI Validation mock: dangerous recommendation (shown when auto-deny is off)
const PERM_AI_DANGEROUS = mockPermission({
  tool_name: "Bash",
  input: { command: "rm -rf node_modules && rm -rf .git" },
  ai_validation: {
    verdict: "dangerous",
    reason: "Recursive delete of project files",
    ruleBasedOnly: false,
  },
});

// Enriched permission fields (display_name, title, decision_reason) — v2.1.81+
const PERM_ENRICHED = mockPermission({
  tool_name: "Edit",
  display_name: "File Editor",
  title: "Edit a TypeScript file",
  decision_reason: "File is outside trusted directories",
  input: { file_path: "/workspace/src/app.ts", new_string: "const x = 1;", old_string: "const x = 0;" },
});

const PERM_ASK_SINGLE = mockPermission({
  tool_name: "AskUserQuestion",
  input: {
    questions: [
      {
        header: "Auth method",
        question: "Which authentication method should we use for the API?",
        options: [
          {
            label: "JWT tokens (Recommended)",
            description: "Stateless, scalable, works well with microservices",
          },
          {
            label: "Session cookies",
            description:
              "Traditional approach, simpler but requires session storage",
          },
          {
            label: "OAuth 2.0",
            description: "Delegated auth, best for third-party integrations",
          },
        ],
        multiSelect: false,
      },
    ],
  },
});

const PERM_ASK_MULTI = mockPermission({
  tool_name: "AskUserQuestion",
  input: {
    questions: [
      {
        header: "Database",
        question: "Which database should we use?",
        options: [
          {
            label: "PostgreSQL",
            description: "Relational, strong consistency",
          },
          { label: "MongoDB", description: "Document store, flexible schema" },
        ],
        multiSelect: false,
      },
      {
        header: "Cache",
        question: "Do you want to add a caching layer?",
        options: [
          { label: "Redis", description: "In-memory, fast, supports pub/sub" },
          { label: "No cache", description: "Keep it simple for now" },
        ],
        multiSelect: false,
      },
    ],
  },
});

// Messages
const MSG_USER: ChatMessage = {
  id: "msg-1",
  role: "user",
  content:
    "Can you help me refactor the authentication module to use JWT tokens?",
  timestamp: Date.now() - 60000,
};

// Usage-limit auto-resume: the continuation prompt Aura sends after the reset.
const MSG_USER_AUTO_RESUME: ChatMessage = {
  id: "msg-auto-resume",
  role: "user",
  content: "Лимит сброшен — продолжай с того места, где остановился.",
  origin: "auto_resume",
  timestamp: Date.now() - 50000,
};

const MSG_USER_IMAGE: ChatMessage = {
  id: "msg-2",
  role: "user",
  content: "Here's a screenshot of the error I'm seeing",
  images: [
    {
      media_type: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==",
    },
  ],
  timestamp: Date.now() - 55000,
};

const MSG_ASSISTANT: ChatMessage = {
  id: "msg-3",
  role: "assistant",
  content: "",
  contentBlocks: [
    {
      type: "text",
      text: "I'll help you refactor the authentication module. Let me first look at the current implementation.\n\nHere's what I found:\n- The current auth uses **session cookies** via `express-session`\n- Sessions are stored in a `MemoryStore` (not production-ready)\n- The middleware checks `req.session.userId`\n\n```typescript\n// Current implementation\napp.use(session({\n  secret: process.env.SESSION_SECRET,\n  resave: false,\n  saveUninitialized: false,\n}));\n```\n\n| Feature | Cookies | JWT |\n|---------|---------|-----|\n| Stateless | No | Yes |\n| Scalable | Limited | Excellent |\n| Revocation | Easy | Needs blocklist |\n",
    },
  ],
  timestamp: Date.now() - 50000,
};

// Council observer final reply (observer reply contract): a bare JSON
// findings array renders as severity cards, an empty array as the
// "review clean" status line (ObserverFindingsBlock inside MessageBubble).
const MSG_OBSERVER_FINDINGS: ChatMessage = {
  id: "msg-obs-1",
  role: "assistant",
  content: JSON.stringify([
    { severity: "STOP", claim: "ws-bridge drops the ack when the socket closes mid-flush — the browser never learns the frame was lost.", evidence_path: "web/server/ws-bridge.ts", evidence_lines: [112, 128], confidence: "high" },
    { severity: "WARN", claim: "Extracted helper has no direct coverage; the only test exercises it through the happy path.", evidence_path: "web/server/routes.ts", confidence: "medium" },
    { severity: "INFO", claim: "OBSERVER-BLOCKED: exec_command failed to read the checkpoint file: bwrap: Operation not permitted", evidence_path: ".council/review-input/plan.md", confidence: "high" },
  ]),
  timestamp: Date.now() - 42000,
};

const MSG_OBSERVER_FINDINGS_CLEAN: ChatMessage = {
  id: "msg-obs-2",
  role: "assistant",
  content: "[]",
  timestamp: Date.now() - 41000,
};

const MSG_ASSISTANT_TOOLS: ChatMessage = {
  id: "msg-4",
  role: "assistant",
  content: "",
  contentBlocks: [
    { type: "text", text: "Let me check the current auth files." },
    {
      type: "tool_use",
      id: "tu-1",
      name: "Glob",
      input: { pattern: "src/auth/**/*.ts" },
    },
    {
      type: "tool_result",
      tool_use_id: "tu-1",
      content: "src/auth/middleware.ts\nsrc/auth/login.ts\nsrc/auth/session.ts",
    },
    {
      type: "tool_use",
      id: "tu-2",
      name: "Read",
      input: { file_path: "src/auth/middleware.ts" },
    },
    {
      type: "tool_result",
      tool_use_id: "tu-2",
      content:
        'export function authMiddleware(req, res, next) {\n  if (!req.session.userId) {\n    return res.status(401).json({ error: "Unauthorized" });\n  }\n  next();\n}',
    },
    {
      type: "text",
      text: "Now I understand the current structure. Let me create the JWT utility.",
    },
  ],
  timestamp: Date.now() - 45000,
};

const MSG_ASSISTANT_THINKING: ChatMessage = {
  id: "msg-5",
  role: "assistant",
  content: "",
  contentBlocks: [
    {
      type: "thinking",
      thinking:
        "Let me think about the best approach here. The user wants to migrate from session cookies to JWT. I need to:\n1. Create a JWT sign/verify utility\n2. Update the middleware to read Authorization header\n3. Change the login endpoint to return a token\n4. Update all tests\n\nI should use jsonwebtoken package for signing and jose for verification in edge environments. But since this is a Node.js server, jsonwebtoken is fine.\n\nThe token should contain: userId, role, iat, exp. Expiry should be configurable. I'll also add a refresh token mechanism.",
    },
    {
      type: "text",
      text: "I've analyzed the codebase and have a clear plan. Let me start implementing.",
    },
  ],
  timestamp: Date.now() - 40000,
};

const MSG_ASSISTANT_STREAMING: ChatMessage = {
  id: "msg-streaming",
  role: "assistant",
  content: "Scanning auth files and drafting migration steps...",
  isStreaming: true,
  timestamp: Date.now() - 35000,
};

const MSG_ASSISTANT_STREAMING_THINKING: ChatMessage = {
  id: "msg-streaming-thinking",
  role: "assistant",
  content: "Let me analyze the codebase to understand the authentication architecture. I should look at the middleware, session store, and token validation...",
  isStreaming: true,
  streamingPhase: "thinking",
  timestamp: Date.now() - 34000,
};

const MSG_SYSTEM: ChatMessage = {
  id: "msg-6",
  role: "system",
  content: "Context compacted successfully",
  timestamp: Date.now() - 30000,
};

// Result frame with a real execution error (red)
const MSG_SYSTEM_ERROR: ChatMessage = {
  id: "msg-6-error",
  role: "system",
  content: "Error: Tool execution failed: permission denied",
  timestamp: Date.now() - 29000,
  systemVariant: "error",
};

// Result frame closing a turn cut off by a restart or a user Stop (muted, collapsed)
const MSG_SYSTEM_RESUME_INTERRUPTED: ChatMessage = {
  id: "msg-6-resume",
  role: "system",
  content: "Error: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null",
  timestamp: Date.now() - 28000,
  systemVariant: "resume-interrupted",
};

// Guards-pack denial (Claude-only): the hook said "ask" under bypassPermissions,
// the CLI auto-denied, Aura shows this card with "Allow once" / "Dismiss".
const GUARD_DENIAL_MOCK: GuardDenial = {
  sessionId: "playground",
  toolUseId: "toolu_playground_1",
  toolName: "Bash",
  rule: "service-restart",
  rules: ["service-restart"],
  level: "ask",
  reason:
    "[guards:service-restart] `systemctl restart auraengine-bot.service` on remote host 'prod' (via ssh from local host 'aura-box'). Confirm this is the intended host and that the service runs the right branch/commit with migrations applied.\n(guards decision: ask. Do not retry or work around this on your own - ask the user.)",
  command: "ssh prod 'systemctl restart auraengine-bot.service'",
  deniedAt: Date.now() - 20_000,
  status: "pending",
};

const MSG_GUARD_DENIAL: ChatMessage = {
  id: "guard-denial-toolu_playground_1",
  role: "system",
  content: GUARD_DENIAL_MOCK.reason,
  timestamp: Date.now() - 20000,
  guardDenial: GUARD_DENIAL_MOCK,
};

// W16: a run of these two adjacent in the feed is what MessageFeed collapses
// into one "Interrupted ×N" row (chat/CollapsedSystemMarkers.tsx) — a
// long-lived session could otherwise show 15+ of these in a row.
const COLLAPSED_SYSTEM_MARKERS_ITEMS = [
  {
    id: "coll-1",
    content: "Error: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null",
    timestamp: Date.now() - 27000,
    systemVariant: "resume-interrupted" as const,
  },
  {
    id: "coll-2",
    content: "Backend transcript 1813s behind CLI's jsonl — relaunching to recover.",
    timestamp: Date.now() - 26000,
    systemVariant: "drift-recovery" as const,
  },
  {
    id: "coll-3",
    content: "Error: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use",
    timestamp: Date.now() - 25000,
    systemVariant: "resume-interrupted" as const,
  },
  {
    id: "coll-4",
    content: "Error: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null",
    timestamp: Date.now() - 24000,
    systemVariant: "resume-interrupted" as const,
  },
];

// Tool result with error
const MSG_TOOL_ERROR: ChatMessage = {
  id: "msg-7",
  role: "assistant",
  content: "",
  contentBlocks: [
    { type: "text", text: "Let me try running the tests." },
    {
      type: "tool_use",
      id: "tu-3",
      name: "Bash",
      input: { command: "npm test -- --grep auth" },
    },
    {
      type: "tool_result",
      tool_use_id: "tu-3",
      content:
        "FAIL src/auth/__tests__/middleware.test.ts\n  ● Auth Middleware › should reject expired tokens\n    Expected: 401\n    Received: 500\n\n    TypeError: Cannot read property 'verify' of undefined",
      is_error: true,
    },
    { type: "text", text: "There's a test failure. Let me fix the issue." },
  ],
  timestamp: Date.now() - 20000,
};

const MSG_TOOL_AUTH_ERROR: ChatMessage = {
  id: "msg-7b",
  role: "assistant",
  content: "",
  contentBlocks: [
    { type: "text", text: "I'll run a web search for the latest API guidance." },
    {
      type: "tool_use",
      id: "tu-auth-error",
      name: "WebSearch",
      input: { query: "latest API guidance" },
    },
    {
      type: "tool_result",
      tool_use_id: "tu-auth-error",
      content:
        'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid authentication credentials"},"request_id":"req_123"}',
      is_error: true,
    },
  ],
  timestamp: Date.now() - 19000,
};

// PLAN Task 12 — interrupted-stream variant. Mirrors a synthesised assistant
// message produced by the server after a CLI disconnect mid-stream. The bubble
// renders the partial text plus the warning badge so playground reviewers can
// see exactly what users will see after the cut.
const MSG_ASSISTANT_INTERRUPTED: ChatMessage = {
  id: "msg-interrupted",
  role: "assistant",
  content: "",
  contentBlocks: [
    {
      type: "text",
      text: "I'll start by reading the middleware. The current shape is a thin Express handler that grabs the session id from the cookie and looks it up in",
    },
  ],
  streamStatus: "interrupted",
  timestamp: Date.now() - 18000,
};

// Tasks
const MOCK_TASKS: TaskItem[] = [
  {
    id: "1",
    subject: "Create JWT utility module",
    description: "",
    status: "completed",
  },
  {
    id: "2",
    subject: "Update auth middleware",
    description: "",
    status: "completed",
    activeForm: "Updating auth middleware",
  },
  {
    id: "3",
    subject: "Migrate login endpoint",
    description: "",
    status: "in_progress",
    activeForm: "Refactoring login to return JWT",
  },
  {
    id: "4",
    subject: "Add refresh token support",
    description: "",
    status: "pending",
  },
  {
    id: "5",
    subject: "Update all auth tests",
    description: "",
    status: "pending",
    blockedBy: ["3"],
  },
  {
    id: "6",
    subject: "Run full test suite and fix failures",
    description: "",
    status: "pending",
    blockedBy: ["5"],
  },
];

// Tool group items (for ToolMessageGroup mock)
const MOCK_TOOL_GROUP_ITEMS = [
  { id: "tg-1", name: "Read", input: { file_path: "src/auth/middleware.ts" } },
  { id: "tg-2", name: "Read", input: { file_path: "src/auth/login.ts" } },
  { id: "tg-3", name: "Read", input: { file_path: "src/auth/session.ts" } },
  { id: "tg-4", name: "Read", input: { file_path: "src/auth/types.ts" } },
];

const MOCK_SUBAGENT_TOOL_ITEMS = [
  { id: "sa-1", name: "Grep", input: { pattern: "useAuth", path: "src/" } },
  {
    id: "sa-2",
    name: "Grep",
    input: { pattern: "session.userId", path: "src/" },
  },
];

// Tool Activity mock data
const MOCK_TOOL_ACTIVITY_OK: ToolActivityEntry[] = [
  { toolUseId: "ta-1", toolName: "Bash", preview: "bun run test", startedAt: Date.now() - 7200, completedAt: Date.now() - 400, elapsedSeconds: 6.8, isError: false },
  { toolUseId: "ta-2", toolName: "Read", preview: "src/ws.ts", startedAt: Date.now() - 500, completedAt: Date.now() - 400, elapsedSeconds: 0.1, isError: false },
  { toolUseId: "ta-3", toolName: "Edit", preview: "src/ws.ts", startedAt: Date.now() - 400, completedAt: Date.now() - 100, elapsedSeconds: 1.4, isError: false },
];
const MOCK_TOOL_ACTIVITY_ERROR: ToolActivityEntry[] = [
  { toolUseId: "ta-4", toolName: "Bash", preview: "npm run build", startedAt: Date.now() - 5000, completedAt: Date.now() - 1000, elapsedSeconds: 4.0, isError: true },
  { toolUseId: "ta-5", toolName: "Read", preview: "package.json", startedAt: Date.now() - 900, completedAt: Date.now() - 800, elapsedSeconds: 0.1, isError: false },
];
const MOCK_TOOL_ACTIVITY_RUNNING: ToolActivityEntry[] = [
  { toolUseId: "ta-6", toolName: "Bash", preview: "bun run test", startedAt: Date.now() - 3000, elapsedSeconds: 3.0, isError: false },
  { toolUseId: "ta-7", toolName: "Grep", preview: "TODO", startedAt: Date.now() - 1000, completedAt: Date.now() - 500, elapsedSeconds: 0.5, isError: false },
];

// GitHub PR mock data
const MOCK_PR_FAILING: GitHubPRInfo = {
  number: 162,
  title: "feat: add dark mode toggle to application settings",
  url: "https://github.com/example/project/pull/162",
  state: "OPEN",
  isDraft: false,
  reviewDecision: "CHANGES_REQUESTED",
  additions: 91,
  deletions: 88,
  changedFiles: 24,
  checks: [
    { name: "CI / Build", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "CI / Test", status: "COMPLETED", conclusion: "FAILURE" },
    { name: "CI / Lint", status: "COMPLETED", conclusion: "SUCCESS" },
  ],
  checksSummary: { total: 3, success: 2, failure: 1, pending: 0 },
  reviewThreads: { total: 4, resolved: 2, unresolved: 2 },
};

const MOCK_PR_PASSING: GitHubPRInfo = {
  number: 158,
  title: "fix: prevent mobile keyboard layout shift and iOS zoom",
  url: "https://github.com/example/project/pull/158",
  state: "OPEN",
  isDraft: false,
  reviewDecision: "APPROVED",
  additions: 42,
  deletions: 12,
  changedFiles: 3,
  checks: [
    { name: "CI / Build", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "CI / Test", status: "COMPLETED", conclusion: "SUCCESS" },
  ],
  checksSummary: { total: 2, success: 2, failure: 0, pending: 0 },
  reviewThreads: { total: 1, resolved: 1, unresolved: 0 },
};

const MOCK_PR_DRAFT: GitHubPRInfo = {
  number: 165,
  title: "refactor: migrate auth module to JWT tokens with refresh support",
  url: "https://github.com/example/project/pull/165",
  state: "OPEN",
  isDraft: true,
  reviewDecision: null,
  additions: 340,
  deletions: 156,
  changedFiles: 18,
  checks: [
    { name: "CI / Build", status: "IN_PROGRESS", conclusion: null },
    { name: "CI / Test", status: "QUEUED", conclusion: null },
  ],
  checksSummary: { total: 2, success: 0, failure: 0, pending: 2 },
  reviewThreads: { total: 0, resolved: 0, unresolved: 0 },
};

const MOCK_PR_MERGED: GitHubPRInfo = {
  number: 155,
  title: "feat(cli): add service install/uninstall and separate dev/prod ports",
  url: "https://github.com/example/project/pull/155",
  state: "MERGED",
  isDraft: false,
  reviewDecision: "APPROVED",
  additions: 287,
  deletions: 63,
  changedFiles: 11,
  checks: [
    { name: "CI / Build", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "CI / Test", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "CI / Lint", status: "COMPLETED", conclusion: "SUCCESS" },
  ],
  checksSummary: { total: 3, success: 3, failure: 0, pending: 0 },
  reviewThreads: { total: 3, resolved: 3, unresolved: 0 },
};

// MCP server mock data
const MOCK_MCP_SERVERS: McpServerDetail[] = [
  {
    name: "filesystem",
    status: "connected",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@anthropic/mcp-fs"],
    },
    scope: "project",
    tools: [
      { name: "read_file", annotations: { readOnly: true } },
      { name: "write_file", annotations: { destructive: true } },
      { name: "list_directory", annotations: { readOnly: true } },
    ],
  },
  {
    name: "github",
    status: "connected",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@anthropic/mcp-github"],
    },
    scope: "user",
    tools: [
      { name: "create_issue" },
      { name: "list_prs", annotations: { readOnly: true } },
      { name: "create_pr" },
    ],
  },
  {
    name: "postgres",
    status: "failed",
    error: "Connection refused: ECONNREFUSED 127.0.0.1:5432",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@anthropic/mcp-postgres"],
    },
    scope: "project",
    tools: [],
  },
  {
    name: "web-search",
    status: "disabled",
    config: { type: "sse", url: "http://localhost:8080/sse" },
    scope: "user",
    tools: [
      { name: "search", annotations: { readOnly: true, openWorld: true } },
    ],
  },
  {
    name: "docker",
    status: "connecting",
    config: { type: "stdio", command: "docker-mcp-server" },
    scope: "project",
    tools: [],
  },
];

// Linear issue mock data
const MOCK_LINEAR_ISSUE_ACTIVE: LinearIssue = {
  id: "issue-1",
  identifier: "THE-147",
  title:
    "Associer un ticket Linear a une session dans le panneau lateral droit",
  description: "Pouvoir associer un ticket Linear a une session.",
  url: "https://linear.app/thevibecompany/issue/THE-147",
  branchName: "the-147-associer-un-ticket-linear",
  priorityLabel: "High",
  stateName: "In Progress",
  stateType: "started",
  teamName: "Thevibecompany",
  teamKey: "THE",
  teamId: "team-the",
};

const MOCK_LINEAR_ISSUE_DONE: LinearIssue = {
  id: "issue-2",
  identifier: "ENG-256",
  title: "Fix authentication flow for SSO users",
  description: "SSO users get a blank page after login redirect.",
  url: "https://linear.app/team/issue/ENG-256",
  branchName: "eng-256-fix-auth-flow-sso",
  priorityLabel: "Urgent",
  stateName: "Done",
  stateType: "completed",
  teamName: "Engineering",
  teamKey: "ENG",
  teamId: "team-eng",
};

const MOCK_LINEAR_COMMENTS: LinearComment[] = [
  {
    id: "c1",
    body: "Started working on the sidebar integration",
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    userName: "Alice",
  },
  {
    id: "c2",
    body: "Added the search component, LGTM",
    createdAt: new Date(Date.now() - 1800_000).toISOString(),
    userName: "Bob",
  },
  {
    id: "c3",
    body: "Testing the polling flow now",
    createdAt: new Date(Date.now() - 300_000).toISOString(),
    userName: "Alice",
  },
];

// ─── Playground Component ───────────────────────────────────────────────────

/** Council budget guard — an exceeded pair (mock for the Playground). */
const PLAYGROUND_BUDGET_EXCEEDED = {
  sessionGroupId: "grp_playground_budget",
  limitTokens: 20_000_000,
  limitSource: "env" as const,
  spentTokens: 20_412_330,
  exceeded: true,
  exceededAt: Date.UTC(2026, 9, 27, 3, 14),
  byRole: {
    orchestrator: { inputTokens: 2_104, outputTokens: 1_902_331, cacheCreationTokens: 11_204_115, cacheReadTokens: 812_440_102, turns: 214 },
    observer: { inputTokens: 1_880_420, outputTokens: 913_008, cacheCreationTokens: 4_510_352, cacheReadTokens: 201_330_884, turns: 187 },
  },
};

export function Playground() {
  // Demo actions report here instead of a blocking window.alert (aura-check uiux.native-alert).
  const [badgeAction, setBadgeAction] = useState<string | null>(null);
  const [suggestionAction, setSuggestionAction] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
  }, [darkMode]);

  useEffect(() => {
    const store = useStore.getState();
    const snapshot = useStore.getState();
    const sessionId = MOCK_SESSION_ID;

    const prevSession = snapshot.sessions.get(sessionId);
    const prevMessages = snapshot.messages.get(sessionId);
    const prevPerms = snapshot.pendingPermissions.get(sessionId);
    const prevConn = snapshot.connectionStatus.get(sessionId);
    const prevCli = snapshot.cliConnected.get(sessionId);
    const prevStatus = snapshot.sessionStatus.get(sessionId);
    const prevStreaming = snapshot.streaming.get(sessionId);
    const prevStreamingStartedAt = snapshot.streamingStartedAt.get(sessionId);
    const prevStreamingOutputTokens =
      snapshot.streamingOutputTokens.get(sessionId);

    const session: SessionState = {
      session_id: sessionId,
      backend_type: "claude",
      model: "claude-sonnet-4-5",
      cwd: "/Users/stan/Dev/project",
      tools: ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "WebSearch"],
      permissionMode: "default",
      claude_code_version: "1.0.0",
      mcp_servers: [],
      agents: [],
      slash_commands: ["explain", "review", "fix"],
      skills: ["doc-coauthoring", "frontend-design"],
      total_cost_usd: 0.1847,
      num_turns: 14,
      context_used_percent: 62,
      is_compacting: false,
      git_branch: "feat/jwt-auth",
      is_worktree: false,
      is_containerized: true,
      repo_root: "/Users/stan/Dev/project",
      git_ahead: 3,
      git_behind: 0,
      total_lines_added: 142,
      total_lines_removed: 38,
    };

    store.addSession(session);
    store.setConnectionStatus(sessionId, "connected");
    store.setCliConnected(sessionId, true);
    store.setSessionStatus(sessionId, "running");
    const streamingText =
      "I'm updating tests and then I'll run the full suite.";
    store.setMessages(sessionId, [
      MSG_USER,
      MSG_ASSISTANT,
      MSG_ASSISTANT_TOOLS,
      MSG_TOOL_ERROR,
      {
        id: "stream-draft",
        role: "assistant",
        content: streamingText,
        timestamp: Date.now(),
        isStreaming: true,
      },
    ]);
    store.setStreaming(sessionId, streamingText);
    store.setStreamingStats(sessionId, {
      startedAt: Date.now() - 12000,
      outputTokens: 1200,
    });
    store.addPermission(sessionId, PERM_BASH);
    store.addPermission(sessionId, PERM_DYNAMIC);

    return () => {
      useStore.setState((s) => {
        const sessions = new Map(s.sessions);
        const messages = new Map(s.messages);
        const pendingPermissions = new Map(s.pendingPermissions);
        const connectionStatus = new Map(s.connectionStatus);
        const cliConnected = new Map(s.cliConnected);
        const sessionStatus = new Map(s.sessionStatus);
        const streaming = new Map(s.streaming);
        const streamingStartedAt = new Map(s.streamingStartedAt);
        const streamingOutputTokens = new Map(s.streamingOutputTokens);

        if (prevSession) sessions.set(sessionId, prevSession);
        else sessions.delete(sessionId);
        if (prevMessages) messages.set(sessionId, prevMessages);
        else messages.delete(sessionId);
        if (prevPerms) pendingPermissions.set(sessionId, prevPerms);
        else pendingPermissions.delete(sessionId);
        if (prevConn) connectionStatus.set(sessionId, prevConn);
        else connectionStatus.delete(sessionId);
        if (typeof prevCli === "boolean") cliConnected.set(sessionId, prevCli);
        else cliConnected.delete(sessionId);
        if (prevStatus) sessionStatus.set(sessionId, prevStatus);
        else sessionStatus.delete(sessionId);
        if (typeof prevStreaming === "string")
          streaming.set(sessionId, prevStreaming);
        else streaming.delete(sessionId);
        if (typeof prevStreamingStartedAt === "number")
          streamingStartedAt.set(sessionId, prevStreamingStartedAt);
        else streamingStartedAt.delete(sessionId);
        if (typeof prevStreamingOutputTokens === "number")
          streamingOutputTokens.set(sessionId, prevStreamingOutputTokens);
        else streamingOutputTokens.delete(sessionId);

        return {
          sessions,
          messages,
          pendingPermissions,
          connectionStatus,
          cliConnected,
          sessionStatus,
          streaming,
          streamingStartedAt,
          streamingOutputTokens,
        };
      });
    };
  }, []);

  return (
    <div className="fixed inset-0 bg-cc-bg text-cc-fg font-sans-ui overflow-y-auto">
      {/* Header */}
      <header className="sticky top-0 z-50 bg-cc-sidebar border-b border-cc-border">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div>
            <h1 className="text-lg font-semibold text-cc-fg tracking-tight">
              Component Playground
            </h1>
            <p className="text-xs text-cc-muted mt-0.5">
              Visual catalog of all UI components
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                const sessionId = useStore.getState().currentSessionId;
                if (sessionId) {
                  navigateToSession(sessionId);
                } else {
                  navigateHome();
                }
              }}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-cc-hover hover:bg-cc-active text-cc-fg border border-cc-border transition-colors cursor-pointer"
            >
              Back to App
            </button>
            <button
              onClick={() => setDarkMode(!darkMode)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-cc-primary/10 hover:bg-cc-primary/20 text-cc-primary border border-cc-primary/20 transition-colors cursor-pointer"
            >
              {darkMode ? "Light Mode" : "Dark Mode"}
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-6 py-8 space-y-12">
        {/* ─── Permission Banners ──────────────────────────────── */}
        <Section title="Chat accessibility review" description="Keyboard, draft preservation and sampled screen-reader announcements. No live model calls."><ChatAccessibilityDemo /></Section>
        <Section
          title="Permission Banners"
          description="Tool approval requests shown above the composer"
        >
          <div className="border border-cc-border rounded-xl overflow-hidden bg-cc-card divide-y divide-cc-border">
            <PermissionBanner
              announce={false}
              permission={PERM_BASH}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_EDIT}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_WRITE}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_READ}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_GLOB}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_GREP}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_GENERIC}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_DYNAMIC}
              sessionId={MOCK_SESSION_ID}
            />
            <PermissionBanner
              announce={false}
              permission={PERM_ENRICHED}
              sessionId={MOCK_SESSION_ID}
            />
          </div>
        </Section>

        <Section title="Session activity" description="Agent, current tool, model and Council reviewer">
          <div data-testid="activity-states" className="space-y-2 max-w-3xl">
            <SessionActivity state="Running" tone="busy" tool="Read" model="claude-sonnet-4-5"
              group={{ pairing: "claude+codex", status: "active", review: "reviewing" }} reviewer="Codex" />
            <SessionActivity state="Restarting" backend="codex" tone="warning" model="gpt-5.2-codex" />
            <SessionActivity state="CLI failed" tone="error" model="claude-sonnet-4-5" />
          </div>
        </Section>

        {/* ─── Real Chat Stack ──────────────────────────────── */}
        <Section
          title="Real Chat Stack"
          description="On touch-only devices Enter adds a line. Use Send or Ctrl/⌘ + Enter to submit."
        >
          <div
            data-testid="playground-real-chat-stack"
            className="max-w-3xl border border-cc-border rounded-xl overflow-hidden bg-cc-card h-[620px]"
          >
            <ChatView sessionId={MOCK_SESSION_ID} />
          </div>
        </Section>

        {/* ─── ExitPlanMode (the fix) ──────────────────────────── */}
        <Section
          title="ExitPlanMode"
          description="Plan approval request — previously rendered as raw JSON, now shows formatted markdown"
        >
          <div className="border border-cc-border rounded-xl overflow-hidden bg-cc-card">
            <PermissionBanner
              announce={false}
              permission={PERM_EXIT_PLAN}
              sessionId={MOCK_SESSION_ID}
            />
          </div>
        </Section>

        {/* ─── AskUserQuestion ──────────────────────────────── */}
        <Section
          title="AskUserQuestion"
          description="Interactive questions with selectable options"
        >
          <div className="space-y-4">
            <Card label="Single question">
              <PermissionBanner
              announce={false}
                permission={PERM_ASK_SINGLE}
                sessionId={MOCK_SESSION_ID}
              />
            </Card>
            <Card label="Multi-question">
              <PermissionBanner
              announce={false}
                permission={PERM_ASK_MULTI}
                sessionId={MOCK_SESSION_ID}
              />
            </Card>
          </div>
        </Section>

        {/* ─── AI Validation ──────────────────────────────── */}
        <Section
          title="AI Validation"
          description="AI-powered permission validation badges and recommendations"
        >
          <div className="space-y-4">
            <Card label="Permission with AI recommendation (uncertain)">
              <PermissionBanner
              announce={false}
                permission={PERM_AI_UNCERTAIN}
                sessionId={MOCK_SESSION_ID}
              />
            </Card>
            <Card label="Permission with AI recommendation (safe)">
              <PermissionBanner
              announce={false}
                permission={PERM_AI_SAFE}
                sessionId={MOCK_SESSION_ID}
              />
            </Card>
            <Card label="Permission with AI recommendation (dangerous)">
              <PermissionBanner
              announce={false}
                permission={PERM_AI_DANGEROUS}
                sessionId={MOCK_SESSION_ID}
              />
            </Card>
            <Card label="Per-session toggle (disabled)">
              <PlaygroundAiValidationToggle enabled={false} />
            </Card>
            <Card label="Per-session toggle (enabled)">
              <PlaygroundAiValidationToggle enabled={true} />
            </Card>
            <Card label="Auto-resolved badge (with dismiss)">
              <div className="border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <AiValidationBadge
                  entry={{
                    request: mockPermission({
                      tool_name: "Read",
                      input: { file_path: "/src/index.ts" },
                    }),
                    behavior: "allow",
                    reason: "Read is a read-only tool",
                    timestamp: Date.now(),
                  }}
                  onDismiss={() => setBadgeAction("Dismissed")}
                />
              </div>
            </Card>
            <Card label="Auto-resolved badge (denied, with dismiss)">
              <div className="border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <AiValidationBadge
                  entry={{
                    request: mockPermission({
                      tool_name: "Bash",
                      input: { command: "rm -rf /" },
                    }),
                    behavior: "deny",
                    reason: "Recursive delete of root directory",
                    timestamp: Date.now(),
                  }}
                  onDismiss={() => setBadgeAction("Dismissed")}
                />
              </div>
            </Card>
            <p role="status" className="text-xs text-cc-muted min-h-4">{badgeAction}</p>
            <Card label="Auto-resolved badge (no dismiss)">
              <div className="border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <AiValidationBadge
                  entry={{
                    request: mockPermission({
                      tool_name: "Grep",
                      input: { pattern: "TODO", path: "/src" },
                    }),
                    behavior: "allow",
                    reason: "Grep is a read-only tool",
                    timestamp: Date.now(),
                  }}
                />
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── LLM sign-in: turn failures, limits reasons, status (LLM auth task 14) ─── */}
        <LlmAuthPlaygroundSection />
        <SignInPlaygroundSection />

        {/* ─── Messages ──────────────────────────────── */}
        <Section
          title="Messages"
          description="Chat message bubbles for all roles"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="User message">
              <MessageBubble message={MSG_USER} />
            </Card>
            <Card label="User message with image">
              <MessageBubble message={MSG_USER_IMAGE} />
            </Card>
            <Card label="User message — automatic resume after usage limit">
              <MessageBubble message={MSG_USER_AUTO_RESUME} />
            </Card>
            <Card label="Assistant message (markdown)">
              <MessageBubble message={MSG_ASSISTANT} />
              <MessageBubble message={{ ...MSG_ASSISTANT, id: "copy-example", contentBlocks: [],
                content: "Copy the reply or just the command.\n\n```sh\nbun run test\n```" }} />
            </Card>
            <Card label="Assistant message (with tool calls)">
              <MessageBubble message={MSG_ASSISTANT_TOOLS} />
            </Card>
            <Card label="Observer review reply (findings cards)">
              <MessageBubble message={MSG_OBSERVER_FINDINGS} isObserverSession />
            </Card>
            <Card label="Observer review reply (clean — no findings)">
              <MessageBubble message={MSG_OBSERVER_FINDINGS_CLEAN} isObserverSession />
            </Card>
            <Card label="Assistant message (streaming)">
              <MessageBubble message={MSG_ASSISTANT_STREAMING} />
            </Card>
            <Card label="Assistant message (streaming thinking phase)">
              <MessageBubble message={MSG_ASSISTANT_STREAMING_THINKING} />
            </Card>
            <Card label="Assistant message (thinking block)">
              <MessageBubble message={MSG_ASSISTANT_THINKING} />
            </Card>
            <Card label="Tool result with error">
              <MessageBubble message={MSG_TOOL_ERROR} />
            </Card>
            <Card label="Tool result with auth error">
              <MessageBubble message={MSG_TOOL_AUTH_ERROR} />
            </Card>
            <Card label="Assistant message (interrupted)">
              <MessageBubble message={MSG_ASSISTANT_INTERRUPTED} />
            </Card>
            <Card label="System message">
              <MessageBubble message={MSG_SYSTEM} />
            </Card>
            <Card label="System message (execution error)">
              <MessageBubble message={MSG_SYSTEM_ERROR} />
            </Card>
            <Card label="System message (previous turn interrupted by restart)">
              <MessageBubble message={MSG_SYSTEM_RESUME_INTERRUPTED} />
            </Card>
            <Card label="Guard denial — ask-level, Allow once / Dismiss (Claude-only)">
              <MessageBubble message={MSG_GUARD_DENIAL} />
            </Card>
            <Card label="Guard denial — request in flight">
              <GuardDenialBanner denial={GUARD_DENIAL_MOCK} pending onAllowOnce={() => {}} onDismiss={() => {}} />
            </Card>
            <Card label="Guard denial — request failed">
              <GuardDenialBanner denial={GUARD_DENIAL_MOCK} error="Cannot allow once: expired" onAllowOnce={() => {}} onDismiss={() => {}} />
            </Card>
            <Card label="Guard denial — allowed once">
              <GuardDenialBanner denial={{ ...GUARD_DENIAL_MOCK, status: "allowed", resolvedAt: Date.now() }} />
            </Card>
            <Card label="Guard denial — dismissed">
              <GuardDenialBanner denial={{ ...GUARD_DENIAL_MOCK, status: "dismissed", resolvedAt: Date.now() }} />
            </Card>
            <Card label="Guard denial — approval window expired">
              <GuardDenialBanner denial={{ ...GUARD_DENIAL_MOCK, deniedAt: Date.now() - 11 * 60_000 }} onDismiss={() => {}} />
            </Card>
            <Card label="Guard denial — deny-level rule (pkill), no Allow once">
              <GuardDenialBanner
                denial={{
                  ...GUARD_DENIAL_MOCK,
                  rule: "pkill",
                  rules: ["pkill"],
                  level: "deny",
                  command: "pkill -f 'bun server/index.ts'",
                  reason: "[guards:pkill] `pkill` matches processes by name/cmdline, not by identity. Find the exact PID, confirm it is yours, then `kill <PID>`.",
                }}
                onDismiss={() => {}}
              />
            </Card>
            <Card label="Collapsed system markers — run of 4 restart/drift-recovery notes (W16)">
              <CollapsedSystemMarkers items={COLLAPSED_SYSTEM_MARKERS_ITEMS} />
            </Card>
          </div>
        </Section>

        {/* ─── Empty Chat State (extracted from MessageFeed) ────── */}
        <Section
          title="Empty Chat State"
          description="Empty-state hero in ChatView when a session has zero merged messages. Two branches: fresh session vs. session with a Claude resume source available."
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Fresh session (no resume source)">
              <div className="border border-cc-border rounded-[10px] bg-cc-card h-80 flex">
                <EmptyChatState
                  canLoadResumeHistory={false}
                  resumeModeLabel="Resuming"
                  resumeSourceSessionId=""
                  resumeHistoryLoading={false}
                  resumeHistoryError=""
                  onLoadResumeHistory={() => {}}
                />
              </div>
            </Card>
            <Card label="Resume-available — idle CTA">
              <div className="border border-cc-border rounded-[10px] bg-cc-card h-80 flex">
                <EmptyChatState
                  canLoadResumeHistory={true}
                  resumeModeLabel="Resuming"
                  resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                  resumeHistoryLoading={false}
                  resumeHistoryError=""
                  onLoadResumeHistory={() => {}}
                />
              </div>
            </Card>
            <Card label="Resume-available — loading">
              <div className="border border-cc-border rounded-[10px] bg-cc-card h-80 flex">
                <EmptyChatState
                  canLoadResumeHistory={true}
                  resumeModeLabel="Forking"
                  resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                  resumeHistoryLoading={true}
                  resumeHistoryError=""
                  onLoadResumeHistory={() => {}}
                />
              </div>
            </Card>
            <Card label="Resume-available — error surfaced (role=alert)">
              <div className="border border-cc-border rounded-[10px] bg-cc-card h-80 flex">
                <EmptyChatState
                  canLoadResumeHistory={true}
                  resumeModeLabel="Resuming"
                  resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                  resumeHistoryLoading={false}
                  resumeHistoryError="Network failed mid-fetch — try again."
                  onLoadResumeHistory={() => {}}
                />
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Resume Indicator (extracted from MessageFeed) ─────── */}
        <Section
          title="Resume Indicator"
          description="Banner that lives at the top of the message feed when the session was started by resuming/forking an existing Claude thread. Two mutually-exclusive variants — CTA card before any Load, compact progress text after."
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="CTA — idle (Resuming)">
              <ResumeIndicator
                canLoadResumeHistory={true}
                resumeHistoryLoaded={false}
                resumeModeLabel="Resuming"
                resumeSourceSessionId="Проект-界-abc12345-9c80-4f5e-91b3-deadbeef0000"
                sdkSessionCwd="/Users/skolte/Dev/aura-companion"
                resumeHistoryLoading={false}
                resumeHistoryError=""
                resumeHistoryHasMore={false}
                onLoadResumeHistory={() => {}}
              />
            </Card>
            <Card label="CTA — loading (Forking)">
              <ResumeIndicator
                canLoadResumeHistory={true}
                resumeHistoryLoaded={false}
                resumeModeLabel="Forking"
                resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                sdkSessionCwd="/Users/skolte/Dev/aura-companion"
                resumeHistoryLoading={true}
                resumeHistoryError=""
                resumeHistoryHasMore={false}
                onLoadResumeHistory={() => {}}
              />
            </Card>
            <Card label="CTA — error surfaced (role=alert)">
              <ResumeIndicator
                canLoadResumeHistory={true}
                resumeHistoryLoaded={false}
                resumeModeLabel="Resuming"
                resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                sdkSessionCwd="/Users/skolte/Dev/aura-companion"
                resumeHistoryLoading={false}
                resumeHistoryError="Network failed mid-fetch — try again."
                resumeHistoryHasMore={false}
                onLoadResumeHistory={() => {}}
              />
            </Card>
            <Card label="Progress — more pageable, idle">
              <ResumeIndicator
                canLoadResumeHistory={true}
                resumeHistoryLoaded={true}
                resumeModeLabel="Resuming"
                resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                resumeHistoryLoading={false}
                resumeHistoryError=""
                resumeHistoryHasMore={true}
                onLoadResumeHistory={() => {}}
              />
            </Card>
            <Card label="Progress — loading older">
              <ResumeIndicator
                canLoadResumeHistory={true}
                resumeHistoryLoaded={true}
                resumeModeLabel="Resuming"
                resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                resumeHistoryLoading={true}
                resumeHistoryError=""
                resumeHistoryHasMore={true}
                onLoadResumeHistory={() => {}}
              />
            </Card>
            <Card label="Progress — exhausted">
              <ResumeIndicator
                canLoadResumeHistory={true}
                resumeHistoryLoaded={true}
                resumeModeLabel="Resuming"
                resumeSourceSessionId="abc12345-9c80-4f5e-91b3-deadbeef0000"
                resumeHistoryLoading={false}
                resumeHistoryError=""
                resumeHistoryHasMore={false}
                onLoadResumeHistory={() => {}}
              />
            </Card>
          </div>
        </Section>

        {/* ─── Assistant Avatar (shared between MessageFeed + MessageBubble) ─── */}
        <Section
          title="Assistant Avatar"
          description="Shared star-glyph avatar used at the start of each assistant turn. md is the MessageFeed cluster header (28px); sm is the per-bubble glyph in MessageBubble (24px). Both sizes use the same SVG path so the icon stays consistent across consumers."
        >
          <div className="flex items-center gap-6 max-w-3xl">
            <Card label="md (MessageFeed default)">
              <div className="p-4 flex items-center justify-center">
                <AssistantAvatar />
              </div>
            </Card>
            <Card label="sm (MessageBubble compact)">
              <div className="p-4 flex items-center justify-center">
                <AssistantAvatar size="sm" />
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Tool Blocks (standalone) ──────────────────────── */}
        <Section
          title="Tool Blocks"
          description="Expandable tool call visualization"
        >
          <div className="space-y-2 max-w-3xl">
            <ToolBlock
              name="Bash"
              input={{
                command: "git status && npm run lint",
                description: "Check git status and lint",
              }}
              toolUseId="tb-1"
            />
            <ToolBlock
              name="Read"
              input={{
                file_path: "/workspace/Проект/界/packages/companion/src/components/council/ObserverPanel.test.tsx",
                offset: 10,
                limit: 50,
              }}
              toolUseId="tb-2"
            />
            <ToolBlock
              name="Edit"
              input={{
                file_path: "src/utils.ts",
                old_string: "const x = 1;",
                new_string: "const x = 2;",
                replace_all: true,
              }}
              toolUseId="tb-3"
            />
            <ToolBlock
              name="Edit"
              input={{
                file_path: "/Users/stan/Dev/project/src/store.ts",
                changes: [
                  {
                    path: "/Users/stan/Dev/project/src/store.ts",
                    kind: "update",
                  },
                  { path: "/Users/stan/Dev/project/src/ws.ts", kind: "update" },
                ],
              }}
              toolUseId="tb-3b"
            />
            <ToolBlock
              name="Write"
              input={{
                file_path: "src/new-file.ts",
                content: 'export const hello = "world";\n',
              }}
              toolUseId="tb-4"
            />
            <ToolBlock
              name="Glob"
              input={{
                pattern: "**/*.tsx",
                path: "/Users/stan/Dev/project/src",
              }}
              toolUseId="tb-5"
            />
            <ToolBlock
              name="Grep"
              input={{
                pattern: "useEffect",
                path: "src/",
                glob: "*.tsx",
                output_mode: "content",
                context: 3,
                head_limit: 20,
              }}
              toolUseId="tb-6"
            />
            <ToolBlock
              name="WebSearch"
              input={{
                query: "React 19 new features",
                allowed_domains: ["react.dev", "github.com"],
              }}
              toolUseId="tb-7"
            />
            <ToolBlock
              name="WebFetch"
              input={{
                url: "https://react.dev/blog/2024/12/05/react-19",
                prompt: "Summarize the key changes in React 19",
              }}
              toolUseId="tb-8"
            />
            <ToolBlock
              name="Task"
              input={{
                description: "Search for auth patterns",
                subagent_type: "Explore",
                prompt:
                  "Find all files related to authentication and authorization in the codebase. Look for middleware, guards, and token handling.",
              }}
              toolUseId="tb-9"
            />
            <ToolBlock
              name="TodoWrite"
              input={{
                todos: [
                  {
                    content: "Create JWT utility module",
                    status: "completed",
                    activeForm: "Creating JWT module",
                  },
                  {
                    content: "Update auth middleware",
                    status: "in_progress",
                    activeForm: "Updating middleware",
                  },
                  {
                    content: "Migrate login endpoint",
                    status: "pending",
                    activeForm: "Migrating login",
                  },
                  {
                    content: "Run full test suite",
                    status: "pending",
                    activeForm: "Running tests",
                  },
                ],
              }}
              toolUseId="tb-10"
            />
            <ToolBlock
              name="NotebookEdit"
              input={{
                notebook_path: "/Users/stan/Dev/project/analysis.ipynb",
                cell_type: "code",
                edit_mode: "replace",
                cell_number: 3,
                new_source:
                  "import pandas as pd\ndf = pd.read_csv('data.csv')\ndf.describe()",
              }}
              toolUseId="tb-11"
            />
            <ToolBlock
              name="SendMessage"
              input={{
                type: "message",
                recipient: "researcher",
                content:
                  "Please investigate the auth module structure and report back.",
                summary: "Requesting auth module investigation",
              }}
              toolUseId="tb-12"
            />
          </div>
        </Section>

        {/* ─── Tool Progress Indicator ──────────────────────── */}
        <Section
          title="Tool Progress"
          description="Real-time progress indicator shown while tools are running"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Single tool running">
              <div className="flex items-center gap-1.5 text-[11px] text-cc-muted font-mono-code pl-9">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-cc-primary animate-pulse" />
                <span>Terminal</span>
                <span className="text-cc-muted/60">8s</span>
              </div>
            </Card>
            <Card label="Multiple tools running">
              <div className="flex items-center gap-1.5 text-[11px] text-cc-muted font-mono-code pl-9">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-cc-primary animate-pulse" />
                <span>Search Content</span>
                <span className="text-cc-muted/60">3s</span>
                <span className="text-cc-muted/40">&middot;</span>
                <span>Find Files</span>
                <span className="text-cc-muted/60">2s</span>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Compacting Context Indicator ─────────────────── */}
        <Section
          title="Compacting Context"
          description="Spinner shown in the message feed when Claude Code is compacting context"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Compacting indicator">
              <div className="flex items-center gap-1.5 text-[11px] text-cc-warning font-mono-code pl-9">
                <svg
                  className="w-3 h-3 animate-spin shrink-0"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <circle cx="8" cy="8" r="6" opacity="0.25" />
                  <path d="M8 2a6 6 0 0 1 6 6" strokeLinecap="round" />
                </svg>
                <span>Compacting context...</span>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Tool Use Summary ──────────────────────────────── */}
        <Section
          title="Tool Use Summary"
          description="System message summarizing batch tool execution"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Summary as system message">
              <MessageBubble
                message={{
                  id: "summary-1",
                  role: "system",
                  content:
                    "Read 4 files, searched 12 matches across 3 directories",
                  timestamp: Date.now(),
                }}
              />
            </Card>
          </div>
        </Section>

        <Section
          title="Interesting Events"
          description="Event summaries that are worth surfacing in the chat feed"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Context compacted">
              <MessageBubble
                message={{
                  id: "event-compact",
                  role: "system",
                  content: "Context compacted (auto, pre-tokens: 182344).",
                  timestamp: Date.now(),
                }}
              />
            </Card>
            <Card label="Background task completed">
              <MessageBubble
                message={{
                  id: "event-task",
                  role: "system",
                  content: "Task completed: a1b2c3d. Build finished successfully.",
                  timestamp: Date.now(),
                }}
              />
            </Card>
            <Card label="Files persisted">
              <MessageBubble
                message={{
                  id: "event-files",
                  role: "system",
                  content: "Persisted 3 file(s).",
                  timestamp: Date.now(),
                }}
              />
            </Card>
            <Card label="Hook outcome">
              <MessageBubble
                message={{
                  id: "event-hook",
                  role: "system",
                  content: "Hook success: lint (post_tool_use) (exit 0).",
                  timestamp: Date.now(),
                }}
              />
            </Card>
          </div>
        </Section>

        {/* ─── Task Panel ──────────────────────────────── */}
        <Section
          title="Tasks"
          description="Task list states: pending, in progress, completed, blocked. Backend-agnostic — fed by Claude TodoWrite frames and by Codex plan updates (re-emitted as synthetic TodoWrite)."
        >
          <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
            {/* Session stats mock */}
            <div className="px-4 py-3 border-b border-cc-border space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-cc-muted uppercase tracking-wider">
                  Cost
                </span>
                <span className="text-[13px] font-medium text-cc-fg tabular-nums">
                  $0.1847
                </span>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-cc-muted uppercase tracking-wider">
                    Context
                  </span>
                  <span className="text-[11px] text-cc-muted tabular-nums">
                    62%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-cc-hover overflow-hidden">
                  <div
                    className="h-full rounded-full bg-cc-warning transition-all duration-500"
                    style={{ width: "62%" }}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-cc-muted uppercase tracking-wider">
                  Turns
                </span>
                <span className="text-[13px] font-medium text-cc-fg tabular-nums">
                  14
                </span>
              </div>
            </div>
            {/* Task header */}
            <div className="px-4 py-2.5 border-b border-cc-border flex items-center justify-between">
              <span className="text-[12px] font-semibold text-cc-fg">
                Tasks
              </span>
              <span className="text-[11px] text-cc-muted tabular-nums">
                2/{MOCK_TASKS.length}
              </span>
            </div>
            {/* Task list */}
            <div className="px-3 py-2 space-y-0.5">
              {MOCK_TASKS.map((task) => (
                <TaskRow key={task.id} task={task} />
              ))}
            </div>
          </div>
        </Section>

        {/* ─── GitHub PR Status ──────────────────────────────── */}
        <Section
          title="GitHub PR Status"
          description="PR health shown in the TaskPanel — checks, reviews, unresolved comments"
        >
          <div className="space-y-4">
            <Card label="Open PR — failing checks + changes requested">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <GitHubPRDisplay pr={MOCK_PR_FAILING} />
              </div>
            </Card>
            <Card label="Open PR — all checks passed + approved">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <GitHubPRDisplay pr={MOCK_PR_PASSING} />
              </div>
            </Card>
            <Card label="Draft PR — pending checks">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <GitHubPRDisplay pr={MOCK_PR_DRAFT} />
              </div>
            </Card>
            <Card label="Merged PR">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <GitHubPRDisplay pr={MOCK_PR_MERGED} />
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Linear Issue (TaskPanel) ────────────────── */}
        <Section
          title="Linear Issue (TaskPanel)"
          description="Linear issue linked to a session — displayed in TaskPanel with status, comments, and actions"
        >
          <div className="space-y-4">
            <Card label="Active issue — In Progress with comments">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <div className="px-4 py-3 space-y-2">
                  <div className="flex items-center gap-1.5">
                    <LinearLogo className="w-3.5 h-3.5 text-cc-muted shrink-0" />
                    <span className="text-[12px] font-semibold text-cc-fg font-mono-code">
                      {MOCK_LINEAR_ISSUE_ACTIVE.identifier}
                    </span>
                    <span className="text-[9px] font-medium px-1.5 rounded-full leading-[16px] text-blue-400 bg-blue-400/10">
                      {MOCK_LINEAR_ISSUE_ACTIVE.stateName}
                    </span>
                    <button
                      className="ml-auto flex items-center justify-center w-5 h-5 rounded text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
                      title="Unlink"
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        className="w-3 h-3"
                      >
                        <path d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </button>
                  </div>
                  <p className="text-[11px] text-cc-muted truncate">
                    {MOCK_LINEAR_ISSUE_ACTIVE.title}
                  </p>
                  <div className="flex items-center gap-2 text-[10px] text-cc-muted">
                    <span>{MOCK_LINEAR_ISSUE_ACTIVE.priorityLabel}</span>
                    <span>&middot;</span>
                    <span>{MOCK_LINEAR_ISSUE_ACTIVE.teamName}</span>
                    <span>&middot;</span>
                    <span>@ Alice</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <span
                      className="text-[9px] px-1.5 py-0.5 rounded-full"
                      style={{ backgroundColor: "#bb87fc20", color: "#bb87fc" }}
                    >
                      feature
                    </span>
                    <span
                      className="text-[9px] px-1.5 py-0.5 rounded-full"
                      style={{ backgroundColor: "#f2994a20", color: "#f2994a" }}
                    >
                      frontend
                    </span>
                  </div>
                </div>
                {/* Comments */}
                <div role="region" aria-label="Issue comments" tabIndex={0} className="px-4 py-2 border-t border-cc-border space-y-1.5 max-h-36 overflow-y-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-focus">
                  <span className="text-[10px] text-cc-muted uppercase tracking-wider">
                    Comments
                  </span>
                  {MOCK_LINEAR_COMMENTS.map((c) => (
                    <div key={c.id} className="text-[11px]">
                      <div className="flex items-center gap-1">
                        <span className="font-medium text-cc-fg">
                          {c.userName}
                        </span>
                        <span className="text-[9px] text-cc-muted">
                          just now
                        </span>
                      </div>
                      <p className="text-cc-muted line-clamp-2">{c.body}</p>
                    </div>
                  ))}
                </div>
                {/* Comment input */}
                <div className="px-4 py-2 border-t border-cc-border flex items-center gap-1.5">
                  <input aria-label="Add a comment"
                    type="text"
                    placeholder="Add a comment..."
                    className="flex-1 text-[11px] bg-transparent border border-cc-border rounded-md px-2 py-1.5 text-cc-fg placeholder:text-cc-muted focus:outline-none focus:border-cc-primary/50"
                  />
                  <button aria-label="Send comment" className="flex items-center justify-center w-6 h-6 rounded text-cc-primary cursor-pointer">
                    <svg
                      viewBox="0 0 16 16"
                      fill="currentColor"
                      className="w-3.5 h-3.5"
                    >
                      <path d="M1.724 1.053a.5.5 0 0 0-.714.545l1.403 4.85a.5.5 0 0 0 .397.354l5.19.736-5.19.737a.5.5 0 0 0-.397.353L1.01 13.48a.5.5 0 0 0 .714.545l13-6.5a.5.5 0 0 0 0-.894l-13-6.5z" />
                    </svg>
                  </button>
                </div>
              </div>
            </Card>

            <Card label="Completed issue — Done warning banner">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <div className="px-4 py-3 space-y-2">
                  <div className="flex items-center gap-1.5">
                    <LinearLogo className="w-3.5 h-3.5 text-cc-muted shrink-0" />
                    <span className="text-[12px] font-semibold text-cc-fg font-mono-code">
                      {MOCK_LINEAR_ISSUE_DONE.identifier}
                    </span>
                    <span className="text-[9px] font-medium px-1.5 rounded-full leading-[16px] text-cc-success bg-cc-success/10">
                      {MOCK_LINEAR_ISSUE_DONE.stateName}
                    </span>
                  </div>
                  <p className="text-[11px] text-cc-muted truncate">
                    {MOCK_LINEAR_ISSUE_DONE.title}
                  </p>
                  <div className="flex items-center gap-2 text-[10px] text-cc-muted">
                    <span>{MOCK_LINEAR_ISSUE_DONE.priorityLabel}</span>
                    <span>&middot;</span>
                    <span>{MOCK_LINEAR_ISSUE_DONE.teamName}</span>
                  </div>
                </div>
                {/* Done warning */}
                <div className="px-4 py-2 bg-cc-success/10 border-t border-cc-success/20 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] text-cc-success font-medium">
                      Issue completed
                    </p>
                    <p className="text-[10px] text-cc-success/80">
                      Ticket moved to done.
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button className="text-[10px] text-cc-muted hover:text-cc-fg px-1.5 py-0.5 rounded cursor-pointer">
                      Dismiss
                    </button>
                    <button className="text-[10px] text-cc-success font-medium px-2 py-0.5 rounded bg-cc-success/20 hover:bg-cc-success/30 cursor-pointer">
                      Close session
                    </button>
                  </div>
                </div>
              </div>
            </Card>

            <Card label="No linked issue — Link button">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                <div className="shrink-0 px-4 py-3 border-b border-cc-border">
                  <button className="flex items-center gap-1.5 text-[11px] text-cc-muted hover:text-cc-fg transition-colors cursor-pointer">
                    <LinearLogo className="w-3.5 h-3.5" />
                    Link Linear issue
                  </button>
                </div>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── MCP Servers ──────────────────────────────── */}
        <Section
          title="MCP Servers"
          description="MCP server status display with toggle, reconnect, and tool listing"
        >
          <div className="space-y-4">
            <Card label="All server states (connected, failed, disabled, connecting)">
              <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                {/* MCP section header */}
                <div className="shrink-0 px-4 py-2.5 border-b border-cc-border flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-cc-fg flex items-center gap-1.5">
                    <svg
                      viewBox="0 0 16 16"
                      fill="currentColor"
                      className="w-3.5 h-3.5 text-cc-muted"
                    >
                      <path d="M1.5 3A1.5 1.5 0 013 1.5h10A1.5 1.5 0 0114.5 3v1A1.5 1.5 0 0113 5.5H3A1.5 1.5 0 011.5 4V3zm0 5A1.5 1.5 0 013 6.5h10A1.5 1.5 0 0114.5 8v1A1.5 1.5 0 0113 10.5H3A1.5 1.5 0 011.5 9V8zm0 5A1.5 1.5 0 013 11.5h10a1.5 1.5 0 011.5 1.5v1a1.5 1.5 0 01-1.5 1.5H3A1.5 1.5 0 011.5 14v-1z" />
                    </svg>
                    MCP Servers
                  </span>
                  <span className="text-[11px] text-cc-muted">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      className="w-3.5 h-3.5"
                    >
                      <path
                        d="M2.5 8a5.5 5.5 0 019.78-3.5M13.5 8a5.5 5.5 0 01-9.78 3.5"
                        strokeLinecap="round"
                      />
                      <path
                        d="M12.5 2v3h-3M3.5 14v-3h3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                </div>
                {/* Server rows */}
                <div className="px-3 py-2 space-y-1.5">
                  {MOCK_MCP_SERVERS.map((server) => (
                    <PlaygroundMcpRow key={server.name} server={server} />
                  ))}
                </div>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Panel Config View ──────────────────────────── */}
        <Section
          title="Panel Config View"
          description="Inline configuration for the right sidebar — toggle sections on/off and reorder them"
        >
          <div className="space-y-4">
            <Card label="Config mode with mixed enabled/disabled sections">
              <div className="w-[320px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
                {/* Header */}
                <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-cc-border">
                  <span className="text-sm font-semibold text-cc-fg tracking-tight">
                    Panel Settings
                  </span>
                  <button aria-label="Close panel settings" className="flex items-center justify-center w-6 h-6 rounded-lg text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      className="w-3.5 h-3.5"
                    >
                      <path d="M4 4l8 8M12 4l-8 8" />
                    </svg>
                  </button>
                </div>
                {/* Section rows */}
                <div className="px-3 py-3 space-y-1">
                  {[
                    {
                      id: "git-branch",
                      label: "Git Branch",
                      desc: "Current branch, ahead/behind, and line changes",
                      enabled: true,
                    },
                    {
                      id: "usage-limits",
                      label: "Usage Limits",
                      desc: "API usage and rate limit meters",
                      enabled: true,
                    },
                    {
                      id: "github-pr",
                      label: "GitHub PR",
                      desc: "Pull request status, CI checks, and reviews",
                      enabled: false,
                    },
                    {
                      id: "linear-issue",
                      label: "Linear Issue",
                      desc: "Linked Linear ticket and comments",
                      enabled: true,
                    },
                    {
                      id: "mcp-servers",
                      label: "MCP Servers",
                      desc: "Model Context Protocol server connections",
                      enabled: false,
                    },
                    {
                      id: "tasks",
                      label: "Tasks",
                      desc: "Agent task list and progress",
                      enabled: true,
                    },
                  ].map((s, i, arr) => (
                    <div
                      key={s.id}
                      className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border border-cc-border transition-opacity ${
                        s.enabled ? "bg-cc-bg" : "bg-cc-hover/50 opacity-60"
                      }`}
                    >
                      <div className="flex flex-col gap-0.5 shrink-0">
                        <button aria-label="Move up"
                          disabled={i === 0}
                          className="w-5 h-4 flex items-center justify-center text-cc-muted hover:text-cc-fg disabled:opacity-20 disabled:cursor-not-allowed cursor-pointer transition-colors"
                        >
                          <svg
                            viewBox="0 0 16 16"
                            fill="currentColor"
                            className="w-3 h-3"
                          >
                            <path d="M8 4l4 4H4l4-4z" />
                          </svg>
                        </button>
                        <button aria-label="Move down"
                          disabled={i === arr.length - 1}
                          className="w-5 h-4 flex items-center justify-center text-cc-muted hover:text-cc-fg disabled:opacity-20 disabled:cursor-not-allowed cursor-pointer transition-colors"
                        >
                          <svg
                            viewBox="0 0 16 16"
                            fill="currentColor"
                            className="w-3 h-3"
                          >
                            <path d="M8 12l4-4H4l4 4z" />
                          </svg>
                        </button>
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="text-[12px] font-medium text-cc-fg block">
                          {s.label}
                        </span>
                        <span className="text-[10px] text-cc-muted block truncate">
                          {s.desc}
                        </span>
                      </div>
                      <button
                        className={`shrink-0 w-8 h-[18px] rounded-full transition-colors cursor-pointer relative ${
                          s.enabled ? "bg-cc-primary" : "bg-cc-hover"
                        }`}
                        role="switch"
                        aria-label={s.label}
                        aria-checked={s.enabled}
                      >
                        <span
                          className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white shadow transition-transform ${
                            s.enabled
                              ? "translate-x-[16px]"
                              : "translate-x-[2px]"
                          }`}
                        />
                      </button>
                    </div>
                  ))}
                </div>
                {/* Footer */}
                <div className="shrink-0 border-t border-cc-border px-3 py-2.5 flex items-center justify-between">
                  <button className="text-[11px] text-cc-muted hover:text-cc-fg transition-colors cursor-pointer">
                    Reset to defaults
                  </button>
                  <button className="text-[11px] font-medium text-cc-primary hover:text-cc-primary-hover transition-colors cursor-pointer">
                    Done
                  </button>
                </div>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Codex Session Details ──────────────────────── */}
        <Section
          title="Codex Session Details"
          description="Rate limits and token details for Codex (OpenAI) sessions — streamed via session_update"
        >
          <div className="space-y-4">
            <Card label="Rate limits with token breakdown">
              <CodexPlaygroundDemo />
            </Card>
            {/* W7(b) — prompt-cache hint; reads last_context_tokens /
                last_turn_completed_at seeded on the demo session above. */}
            <Card label="Cache-rewrite hint — composing after a 95 min pause">
              <CacheRewriteHint sessionId={CODEX_DEMO_SESSION} reason="idle" />
            </Card>
            <Card label="Cache-rewrite hint — inside the model picker">
              <CacheRewriteHint sessionId={CODEX_DEMO_SESSION} reason="model-switch" className="border-t border-cc-separator pt-2" />
            </Card>
          </div>
        </Section>

        {/* ─── Status Indicators ──────────────────────────────── */}
        <Section
          title="Status Indicators"
          description="Connection and session status banners"
        >
          <div className="space-y-3 max-w-3xl">
            <Card label="CLI Disconnected">
              <div className="px-4 py-2 bg-cc-warning/10 border border-cc-warning/20 rounded-lg text-center flex items-center justify-center gap-3">
                <span className="text-xs text-cc-warning font-medium">
                  CLI disconnected
                </span>
                <span className="text-xs font-medium px-3 py-1.5 rounded-md bg-cc-warning/20 text-cc-warning cursor-pointer">
                  Reconnect
                </span>
              </div>
            </Card>
            <Card label="CLI Reconnecting">
              <div className="px-4 py-2 bg-cc-warning/10 border border-cc-warning/20 rounded-lg text-center flex items-center justify-center gap-3">
                <span className="w-3 h-3 rounded-full border-2 border-cc-warning/30 border-t-cc-warning animate-spin" />
                <span className="text-xs text-cc-warning font-medium">
                  Reconnecting&hellip;
                </span>
              </div>
            </Card>
            <Card label="Reconnection Error">
              <div className="px-4 py-2 bg-cc-warning/10 border border-cc-warning/20 rounded-lg text-center flex items-center justify-center gap-3">
                <span className="text-xs text-cc-error font-medium">
                  Reconnection failed
                </span>
                <span className="text-xs font-medium px-3 py-1.5 rounded-md bg-cc-error/15 text-cc-error cursor-pointer">
                  Retry
                </span>
              </div>
            </Card>
            <Card label="WS Disconnected">
              <div className="px-4 py-2 bg-cc-warning/10 border border-cc-warning/20 rounded-lg text-center">
                <span className="text-xs text-cc-warning font-medium">
                  Reconnecting to session...
                </span>
              </div>
            </Card>
            <Card label="Connected">
              <div className="flex items-center gap-2 px-3 py-2 bg-cc-card border border-cc-border rounded-lg">
                <span className="w-2 h-2 rounded-full bg-cc-success" />
                <span className="text-xs text-cc-fg font-medium">
                  Connected
                </span>
                <span className="text-[11px] text-cc-muted ml-auto">
                  claude-opus-4-7
                </span>
              </div>
            </Card>
            <Card label="Running / Thinking">
              <div className="flex items-center gap-2 px-3 py-2 bg-cc-card border border-cc-border rounded-lg">
                <span className="w-2 h-2 rounded-full bg-cc-primary animate-[pulse-dot_1.5s_ease-in-out_infinite]" />
                <span className="text-xs text-cc-fg font-medium">Thinking</span>
              </div>
            </Card>
            <Card label="Compacting">
              <div className="flex items-center gap-2 px-3 py-2 bg-cc-card border border-cc-border rounded-lg">
                <svg
                  className="w-3.5 h-3.5 text-cc-muted animate-spin"
                  viewBox="0 0 16 16"
                  fill="none"
                >
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeDasharray="28"
                    strokeDashoffset="8"
                    strokeLinecap="round"
                  />
                </svg>
                <span className="text-xs text-cc-muted font-medium">
                  Compacting context...
                </span>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Composer ──────────────────────────────── */}
        <Section
          title="Composer"
          description="Message input bar with mode toggle, image upload, saved prompts (@), and send/stop buttons"
        >
          <div className="max-w-3xl">
            <Card label="Local AI · resumed download">
              <DownloadProgress progress={{type:"progress", status:"Pulling", completed:2.86e9, total:5.2e9}} rate="180 KB/s · ~3h 37m left in layer" />
            </Card>
            <Card label="Local AI · Council workflow">
              <CouncilCommands />
            </Card>
            <Card label="Local AI · review a test">
              <code>bun test</code>
              <TestWarning />
            </Card>
            <Card label="Local AI · offline workspace">
              <LocalAI cwd="/project" demo />
            </Card>
            <Card label="IDE · Claude Code">
              <IdePanel sessionId="demo" connected demo onClose={() => {}} />
            </Card>
            <Card label="Codex — truthful mode labels">
              <p className="text-xs text-cc-muted">Auto / Plan: automatic approvals and full file access. Plan changes collaboration, not the sandbox.</p>
            </Card>
            <Card label="Reconnect — draft editing remains available">
              <p className="text-xs text-cc-muted mb-2">Connection interrupted. Prepare a draft; sending resumes after reconnect.</p>
              <textarea aria-label="Reconnect draft example" defaultValue="Continue after reconnect" className="w-full p-3 rounded-lg bg-cc-input-bg text-cc-fg" />
              <button type="button" disabled className="text-xs text-cc-muted">Send — waiting for connection</button>
            </Card>
            <Card label="Draft restored after navigation">
              <p className="text-xs text-cc-muted mb-2">Text and attachments stay with their session while navigating. Drafts live in this tab's memory.</p>
              <textarea aria-label="Restored session draft" readOnly value="Continue reviewing the editor on mobile" className="w-full p-3 rounded-lg bg-cc-input-bg text-cc-fg" />
            </Card>
            <Card label="Connected — Auto edits (Claude)">
              <div className="border-t border-cc-border bg-cc-card px-4 py-3">
                <div className="relative bg-cc-input-bg/95 border border-cc-border rounded-[14px] shadow-[0_10px_30px_rgba(0,0,0,0.10)] overflow-visible">
                  <div className="flex items-end gap-2 px-2.5 py-2">
                    <div className="mb-0.5 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-cc-border text-[12px] font-semibold text-cc-muted">
                      <svg
                        viewBox="0 0 16 16"
                        fill="currentColor"
                        className="w-3.5 h-3.5"
                      >
                        <path
                          d="M2.5 4l4 4-4 4"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          fill="none"
                        />
                        <path
                          d="M8.5 4l4 4-4 4"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          fill="none"
                        />
                      </svg>
                      <span>Auto edits</span>
                    </div>
                    <textarea aria-label="Message input"
                      readOnly
                      value="Can you refactor the auth module to use JWT?"
                      rows={1}
                      className="flex-1 min-w-0 px-2 py-1.5 text-sm bg-transparent resize-none text-cc-fg font-sans-ui"
                      style={{ minHeight: "36px" }}
                    />
                    <div className="mb-0.5 flex items-center gap-1.5">
                      <div className="flex items-center justify-center w-9 h-9 rounded-lg border border-cc-border text-cc-muted">
                        <svg
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          className="w-4 h-4"
                        >
                          <rect x="2" y="2" width="12" height="12" rx="2" />
                          <circle
                            cx="5.5"
                            cy="5.5"
                            r="1"
                            fill="currentColor"
                            stroke="none"
                          />
                          <path
                            d="M2 11l3-3 2 2 3-4 4 5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </div>
                      <div className="flex items-center justify-center w-9 h-9 rounded-full bg-cc-primary text-white shadow-[0_6px_20px_rgba(0,0,0,0.18)]">
                        <svg
                          viewBox="0 0 16 16"
                          fill="currentColor"
                          className="w-3.5 h-3.5"
                        >
                          <path d="M3 2l11 6-11 6V9.5l7-1.5-7-1.5V2z" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Card>
            <div className="mt-4" />
            <Card label="@ prompt insertion">
              <div className="border-t border-cc-border bg-cc-card px-4 py-3">
                <div className="relative bg-cc-input-bg/95 border border-cc-border rounded-[14px] shadow-[0_10px_30px_rgba(0,0,0,0.10)] overflow-visible">
                  <div className="absolute left-2 right-2 bottom-full mb-1 max-h-[180px] overflow-y-auto bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-20 py-1">
                    <div className="px-3 py-2 flex items-center gap-2.5 bg-cc-hover">
                      <span className="flex items-center justify-center w-6 h-6 rounded-md bg-cc-hover text-cc-muted shrink-0">
                        @
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-medium text-cc-fg truncate">
                          @review-pr
                        </div>
                        <div className="text-[11px] text-cc-muted truncate">
                          Review this PR and list risks, regressions, and
                          missing tests.
                        </div>
                      </div>
                      <span className="text-[10px] text-cc-muted shrink-0">
                        project
                      </span>
                    </div>
                  </div>
                  <div className="flex items-end gap-2 px-2.5 py-2">
                    <textarea aria-label="Message input"
                      readOnly
                      value="@rev"
                      rows={1}
                      className="flex-1 min-w-0 px-2 py-1.5 text-sm bg-transparent resize-none text-cc-fg font-sans-ui"
                      style={{ minHeight: "36px" }}
                    />
                    <div className="mb-0.5 flex items-center gap-1.5">
                      <div className="flex items-center justify-center w-9 h-9 rounded-lg border border-cc-border text-cc-muted">
                        <svg
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          className="w-4 h-4"
                        >
                          <path d="M4 2.75h8A1.25 1.25 0 0113.25 4v9.25L8 10.5l-5.25 2.75V4A1.25 1.25 0 014 2.75z" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Card>
            <div className="mt-4" />
            <Card label="Plan mode active">
              <div className="border-t border-cc-border bg-cc-card px-4 py-3">
                <div className="relative bg-cc-input-bg/95 border border-cc-primary/40 rounded-[14px] shadow-[0_10px_30px_rgba(0,0,0,0.10)] overflow-visible">
                  <div className="flex items-end gap-2 px-2.5 py-2">
                    <div className="mb-0.5 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-cc-primary/40 text-[12px] font-semibold text-cc-primary bg-cc-primary/8">
                      <svg
                        viewBox="0 0 16 16"
                        fill="currentColor"
                        className="w-3.5 h-3.5"
                      >
                        <rect x="3" y="3" width="3.5" height="10" rx="0.75" />
                        <rect x="9.5" y="3" width="3.5" height="10" rx="0.75" />
                      </svg>
                      <span>plan</span>
                    </div>
                    <textarea aria-label="Message input"
                      readOnly
                      value=""
                      placeholder="Type a message... (/ + @)"
                      rows={1}
                      className="flex-1 min-w-0 px-2 py-1.5 text-sm bg-transparent resize-none text-cc-fg font-sans-ui placeholder:text-cc-muted"
                      style={{ minHeight: "36px" }}
                    />
                    <div className="mb-0.5 flex items-center gap-1.5">
                      <div className="flex items-center justify-center w-9 h-9 rounded-lg border border-cc-border text-cc-muted">
                        <svg
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          className="w-4 h-4"
                        >
                          <rect x="2" y="2" width="12" height="12" rx="2" />
                          <circle
                            cx="5.5"
                            cy="5.5"
                            r="1"
                            fill="currentColor"
                            stroke="none"
                          />
                          <path
                            d="M2 11l3-3 2 2 3-4 4 5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </div>
                      <div className="flex items-center justify-center w-9 h-9 rounded-full bg-cc-hover text-cc-muted">
                        <svg
                          viewBox="0 0 16 16"
                          fill="currentColor"
                          className="w-3.5 h-3.5"
                        >
                          <path d="M3 2l11 6-11 6V9.5l7-1.5-7-1.5V2z" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Card>
            <div className="mt-4" />
            <Card label="Plan mode + discovery-skill refuse-affordance">
              <div className="border-t border-cc-border bg-cc-card px-4 py-3">
                <div className="relative bg-cc-input-bg/95 border border-cc-primary/40 rounded-[14px] shadow-[0_10px_30px_rgba(0,0,0,0.10)] overflow-visible">
                  <div
                    role="alert"
                    className="mx-3 mt-2 mb-1 px-3 py-2 rounded-md border border-cc-warning/40 bg-cc-warning/8 text-[12px] text-cc-fg flex items-start gap-2"
                  >
                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5 mt-0.5 shrink-0 text-cc-warning" aria-hidden="true">
                      <path d="M8 1.5L0.5 14.5h15L8 1.5zm0 5v4M8 12v.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" fill="none" />
                    </svg>
                    <div className="flex-1">
                      <span>Plan mode disables discovery questions. </span>
                      <span className="underline text-cc-primary font-medium">
                        Switch to agent mode
                      </span>
                      <span> to continue.</span>
                    </div>
                  </div>
                  <div className="flex items-end gap-2 px-2.5 py-2">
                    <div className="mb-0.5 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-cc-primary/40 text-[12px] font-semibold text-cc-primary bg-cc-primary/8">
                      <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                        <rect x="3" y="3" width="3.5" height="10" rx="0.75" />
                        <rect x="9.5" y="3" width="3.5" height="10" rx="0.75" />
                      </svg>
                      <span>plan</span>
                    </div>
                    <textarea aria-label="Message input"
                      readOnly
                      value="/council-plan-aura"
                      rows={1}
                      className="flex-1 min-w-0 px-2 py-1.5 text-sm bg-transparent resize-none text-cc-fg font-sans-ui"
                      style={{ minHeight: "36px" }}
                    />
                    <div className="mb-0.5 flex items-center gap-1.5">
                      <div className="flex items-center justify-center w-9 h-9 rounded-full bg-cc-primary text-white shadow-[0_6px_20px_rgba(0,0,0,0.18)]">
                        <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                          <path d="M3 2l11 6-11 6V9.5l7-1.5-7-1.5V2z" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Card>
            <div className="mt-4" />
            <Card label="Council observer — Composer suppressed">
              <div className="border-t border-cc-border bg-cc-card px-4 py-3">
                <div className="px-4 py-6 text-center text-xs text-cc-muted italic">
                  Observer half of a Council pair has no Composer.
                  The toggle would be rejected server-side anyway (EC-1);
                  better not to render it at all.
                </div>
              </div>
            </Card>
            <div className="mt-4" />
            <Card label="Running — stop button visible">
              <div className="border-t border-cc-border bg-cc-card px-4 py-3">
                <div className="relative bg-cc-input-bg/95 border border-cc-border rounded-[14px] shadow-[0_10px_30px_rgba(0,0,0,0.10)] overflow-visible">
                  <div className="flex items-end gap-2 px-2.5 py-2">
                    <div className="mb-0.5 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-cc-border text-[12px] font-semibold text-cc-muted">
                      <svg
                        viewBox="0 0 16 16"
                        fill="currentColor"
                        className="w-3.5 h-3.5"
                      >
                        <path
                          d="M2.5 4l4 4-4 4"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          fill="none"
                        />
                        <path
                          d="M8.5 4l4 4-4 4"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          fill="none"
                        />
                      </svg>
                      <span>code</span>
                    </div>
                    <textarea aria-label="Message input"
                      readOnly
                      value=""
                      placeholder="Type a message... (/ for commands)"
                      rows={1}
                      className="flex-1 min-w-0 px-2 py-1.5 text-sm bg-transparent resize-none text-cc-fg font-sans-ui placeholder:text-cc-muted"
                      style={{ minHeight: "36px" }}
                    />
                    <div className="mb-0.5 flex items-center gap-1.5">
                      <div className="flex items-center justify-center w-9 h-9 rounded-lg border border-cc-border text-cc-muted">
                        <svg
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          className="w-4 h-4"
                        >
                          <rect x="2" y="2" width="12" height="12" rx="2" />
                          <circle
                            cx="5.5"
                            cy="5.5"
                            r="1"
                            fill="currentColor"
                            stroke="none"
                          />
                          <path
                            d="M2 11l3-3 2 2 3-4 4 5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </div>
                      <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-cc-error/10 text-cc-error">
                        <svg
                          viewBox="0 0 16 16"
                          fill="currentColor"
                          className="w-3.5 h-3.5"
                        >
                          <rect x="3" y="3" width="10" height="10" rx="1" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Prompt Suggestions ──────────────────────────────── */}
        <Section
          title="Prompt Suggestions"
          description="Suggestion chips from the CLI for predicted next user prompts"
        >
          <div className="max-w-3xl space-y-4">
            <Card label="Suggestion chips (idle state)">
              <div className="flex flex-wrap gap-2 p-3">
                {["Fix the failing test", "Add error handling", "Refactor to use async/await"].map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="px-3 py-1.5 text-sm rounded-full border border-cc-border bg-cc-card text-cc-fg hover:bg-cc-hover transition-colors"
                    onClick={() => setSuggestionAction(`Selected: ${suggestion}`)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </Card>
            <Card label="Suggestion chips (after completion)">
              <div className="flex flex-wrap gap-2 p-3">
                {["Run the test suite", "Deploy to staging", "Update the README"].map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="px-3 py-1.5 text-sm rounded-full border border-cc-primary/30 bg-cc-primary/5 text-cc-primary hover:bg-cc-primary/10 transition-colors"
                    onClick={() => setSuggestionAction(`Selected: ${suggestion}`)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </Card>
            <p role="status" className="text-xs text-cc-muted min-h-4">{suggestionAction}</p>
          </div>
        </Section>

        {/* ─── Streaming Indicator ──────────────────────────────── */}
        <Section
          title="Streaming Indicator"
          description="Live typing animation shown while the assistant is generating"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Streaming with cursor">
              <div className="flex items-start gap-3">
                <div className="w-6 h-6 rounded-full bg-cc-primary/10 flex items-center justify-center shrink-0 mt-0.5">
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    className="w-3.5 h-3.5 text-cc-primary"
                  >
                    <path
                      d="M8 1v14M1 8h14"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <pre className="font-serif-assistant text-[15px] text-cc-fg whitespace-pre-wrap break-words leading-relaxed">
                    I'll start by creating the JWT utility module with sign and
                    verify helpers. Let me first check what dependencies are
                    already installed...
                    <span className="inline-block w-0.5 h-4 bg-cc-primary ml-0.5 align-middle animate-[pulse-dot_0.8s_ease-in-out_infinite]" />
                  </pre>
                </div>
              </div>
            </Card>
            <Card label="Generation stats bar">
              <div className="flex items-center gap-1.5 text-[11px] text-cc-muted font-mono-code pl-9">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-cc-primary animate-pulse" />
                <span>Generating...</span>
                <span className="text-cc-muted/60">(</span>
                <span>12s</span>
                <span className="text-cc-muted/40">&middot;</span>
                <span>&darr; 1.2k</span>
                <span className="text-cc-muted/60">)</span>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Tool Message Groups ──────────────────────────────── */}
        <Section
          title="Tool Message Groups"
          description="Consecutive same-tool calls collapsed into a single expandable row"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Multi-item group (4 Reads)">
              <PlaygroundToolGroup
                toolName="Read"
                items={MOCK_TOOL_GROUP_ITEMS}
              />
            </Card>
            <Card label="Single-item group">
              <PlaygroundToolGroup
                toolName="Glob"
                items={[
                  {
                    id: "sg-1",
                    name: "Glob",
                    input: { pattern: "src/auth/**/*.ts" },
                  },
                ]}
              />
            </Card>
          </div>
        </Section>

        {/* ─── Subagent Groups ──────────────────────────────── */}
        <Section
          title="Subagent Groups"
          description="Nested messages from Task tool subagents shown in a collapsible indent"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Subagent with nested tool calls">
              <PlaygroundSubagentGroup
                description="Search codebase for auth patterns"
                agentType="Explore"
                status="completed"
                senderThreadId="thr_main"
                receiverThreadIds={["thr_sub_1", "thr_sub_2"]}
                receiverCount={2}
                items={MOCK_SUBAGENT_TOOL_ITEMS}
              />
            </Card>
          </div>
        </Section>

        {/* ─── Diff Viewer ──────────────────────────────── */}
        <Section
          title="Diff Viewer"
          description="Unified diff rendering with word-level highlighting — used in ToolBlock, PermissionBanner, and DiffPanel"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Edit diff (compact mode)">
              <DiffViewer
                oldText={
                  "export function formatDate(d: Date) {\n  return d.toISOString();\n}"
                }
                newText={
                  'export function formatDate(d: Date, locale = "en-US") {\n  return d.toLocaleDateString(locale, {\n    year: "numeric",\n    month: "short",\n    day: "numeric",\n  });\n}'
                }
                fileName="src/utils/format.ts"
                mode="compact"
              />
            </Card>
            <Card label="New file diff (compact mode)">
              <DiffViewer
                newText={
                  'export const config = {\n  apiUrl: "https://api.example.com",\n  timeout: 5000,\n  retries: 3,\n  debug: process.env.NODE_ENV !== "production",\n};\n'
                }
                fileName="src/config.ts"
                mode="compact"
              />
            </Card>
            <Card label="Git diff (full mode with line numbers)">
              <DiffViewer
                unifiedDiff={`diff --git a/src/auth/middleware.ts b/src/auth/middleware.ts
--- a/src/auth/middleware.ts
+++ b/src/auth/middleware.ts
@@ -1,8 +1,12 @@
-import { getSession } from "./session";
+import { verifyToken } from "./jwt";
+import type { Request, Response, NextFunction } from "express";

-export function authMiddleware(req, res, next) {
-  const session = getSession(req);
-  if (!session?.userId) {
+export function authMiddleware(req: Request, res: Response, next: NextFunction) {
+  const header = req.headers.authorization;
+  if (!header?.startsWith("Bearer ")) {
     return res.status(401).json({ error: "Unauthorized" });
   }
-  req.userId = session.userId;
+  const token = header.slice(7);
+  const payload = verifyToken(token);
+  if (!payload) return res.status(401).json({ error: "Invalid token" });
+  req.userId = payload.userId;
   next();
 }`}
                mode="full"
              />
            </Card>
            <Card label="No changes">
              <DiffViewer oldText="same content" newText="same content" />
            </Card>
          </div>
        </Section>
        {/* ─── Session Creation Progress ─────────────────────── */}
        <Section
          title="Session Creation Progress"
          description="Step-by-step progress indicator shown during session creation (SSE streaming)"
        >
          <div className="space-y-4 max-w-md">
            <Card label="In progress (container session)">
              <SessionCreationProgress
                steps={
                  [
                    {
                      step: "resolving_env",
                      label: "Resolving environment...",
                      status: "done",
                    },
                    {
                      step: "pulling_image",
                      label: "Pulling Docker image...",
                      status: "done",
                    },
                    {
                      step: "creating_container",
                      label: "Starting container...",
                      status: "in_progress",
                    },
                    {
                      step: "launching_cli",
                      label: "Launching Claude Code...",
                      status: "in_progress",
                    },
                  ] satisfies CreationProgressEvent[]
                }
              />
            </Card>
            <Card label="Completed (worktree session)">
              <SessionCreationProgress
                steps={
                  [
                    {
                      step: "resolving_env",
                      label: "Resolving environment...",
                      status: "done",
                    },
                    {
                      step: "fetching_git",
                      label: "Fetching from remote...",
                      status: "done",
                    },
                    {
                      step: "checkout_branch",
                      label: "Checking out feat/auth...",
                      status: "done",
                    },
                    {
                      step: "creating_worktree",
                      label: "Creating worktree...",
                      status: "done",
                    },
                    {
                      step: "launching_cli",
                      label: "Launching Claude Code...",
                      status: "done",
                    },
                  ] satisfies CreationProgressEvent[]
                }
              />
            </Card>
            <Card label="Error during image pull">
              <SessionCreationProgress
                steps={
                  [
                    {
                      step: "resolving_env",
                      label: "Resolving environment...",
                      status: "done",
                    },
                    {
                      step: "pulling_image",
                      label: "Pulling Docker image...",
                      status: "error",
                    },
                  ] satisfies CreationProgressEvent[]
                }
                error="Image aura-companion-sandbox:latest not available locally — run: docker load -i /root/backUp/aura-companion-sandbox.tar"
              />
            </Card>
            <Card label="With streaming init script logs">
              <SessionCreationProgress
                steps={
                  [
                    {
                      step: "resolving_env",
                      label: "Resolving environment...",
                      status: "done",
                    },
                    {
                      step: "pulling_image",
                      label: "Image ready",
                      status: "done",
                    },
                    {
                      step: "creating_container",
                      label: "Container running",
                      status: "done",
                    },
                    {
                      step: "running_init_script",
                      label: "Running init script...",
                      status: "in_progress",
                      detail: "Installing dependencies...",
                    },
                  ] satisfies CreationProgressEvent[]
                }
              />
            </Card>
            <Card label="With streaming image pull logs">
              <SessionCreationProgress
                steps={
                  [
                    {
                      step: "resolving_env",
                      label: "Resolving environment...",
                      status: "done",
                    },
                    {
                      step: "pulling_image",
                      label: "Pulling Docker image...",
                      status: "in_progress",
                      detail: "Downloading layer 3 of 7 · 45%",
                    },
                  ] satisfies CreationProgressEvent[]
                }
              />
            </Card>
            <Card label="Error during init script">
              <SessionCreationProgress
                steps={
                  [
                    {
                      step: "resolving_env",
                      label: "Resolving environment...",
                      status: "done",
                    },
                    {
                      step: "pulling_image",
                      label: "Pulling Docker image...",
                      status: "done",
                    },
                    {
                      step: "creating_container",
                      label: "Starting container...",
                      status: "done",
                    },
                    {
                      step: "running_init_script",
                      label: "Running init script...",
                      status: "error",
                    },
                  ] satisfies CreationProgressEvent[]
                }
                error={
                  "npm ERR! code ENOENT\nnpm ERR! syscall open\nnpm ERR! path /app/package.json"
                }
              />
            </Card>
          </div>
        </Section>
        {/* ─── Session Launch Overlay ──────────────────────────── */}
        <Section
          title="Session Launch Overlay"
          description="Full-screen overlay shown during session creation, replacing the inline progress list"
        >
          <div className="space-y-4">
            <Card label="In progress (container session)">
              <div className="relative h-[360px] bg-cc-bg rounded-lg overflow-hidden border border-cc-border">
                <SessionLaunchOverlay
                  steps={
                    [
                      {
                        step: "resolving_env",
                        label: "Environment resolved",
                        status: "done",
                      },
                      {
                        step: "pulling_image",
                        label: "Pulling Docker image...",
                        status: "done",
                      },
                      {
                        step: "creating_container",
                        label: "Starting container...",
                        status: "in_progress",
                      },
                      {
                        step: "launching_cli",
                        label: "Launching Claude Code...",
                        status: "in_progress",
                      },
                    ] satisfies CreationProgressEvent[]
                  }
                  backend="claude"
                  onCancel={() => {}}
                />
              </div>
            </Card>
            <Card label="All steps done (launching)">
              <div className="relative h-[360px] bg-cc-bg rounded-lg overflow-hidden border border-cc-border">
                <SessionLaunchOverlay
                  steps={
                    [
                      {
                        step: "resolving_env",
                        label: "Environment resolved",
                        status: "done",
                      },
                      {
                        step: "fetching_git",
                        label: "Fetch complete",
                        status: "done",
                      },
                      {
                        step: "creating_worktree",
                        label: "Worktree created",
                        status: "done",
                      },
                      {
                        step: "launching_cli",
                        label: "CLI launched",
                        status: "done",
                      },
                    ] satisfies CreationProgressEvent[]
                  }
                  backend="claude"
                />
              </div>
            </Card>
            <Card label="Error state">
              <div className="relative h-[400px] bg-cc-bg rounded-lg overflow-hidden border border-cc-border">
                <SessionLaunchOverlay
                  steps={
                    [
                      {
                        step: "resolving_env",
                        label: "Environment resolved",
                        status: "done",
                      },
                      {
                        step: "pulling_image",
                        label: "Pulling Docker image...",
                        status: "error",
                      },
                    ] satisfies CreationProgressEvent[]
                  }
                  error="Image aura-companion-sandbox:latest not available locally — run: docker load -i /root/backUp/aura-companion-sandbox.tar"
                  backend="claude"
                  onCancel={() => {}}
                />
              </div>
            </Card>
            <Card label="Codex backend">
              <div className="relative h-[320px] bg-cc-bg rounded-lg overflow-hidden border border-cc-border">
                <SessionLaunchOverlay
                  steps={
                    [
                      {
                        step: "resolving_env",
                        label: "Environment resolved",
                        status: "done",
                      },
                      {
                        step: "launching_cli",
                        label: "Launching Codex...",
                        status: "in_progress",
                      },
                    ] satisfies CreationProgressEvent[]
                  }
                  backend="codex"
                  onCancel={() => {}}
                />
              </div>
            </Card>
          </div>
        </Section>
        {/* ─── Docker Update Dialog ─────────────────────────── */}
        <Section
          title="Docker Update Dialog"
          description="Post-update dialog asking whether to also update the sandbox Docker image"
        >
          <div className="space-y-4">
            <Card label="Prompt phase">
              <PlaygroundDockerUpdateDialog phase="prompt" />
            </Card>
            <Card label="Pulling phase">
              <PlaygroundDockerUpdateDialog phase="pulling" />
            </Card>
            <Card label="Done phase">
              <PlaygroundDockerUpdateDialog phase="done" />
            </Card>
            <Card label="Error phase">
              <PlaygroundDockerUpdateDialog phase="error" />
            </Card>
          </div>
        </Section>
        {/* ─── CLAUDE.md Editor ──────────────────────────────── */}
        <Section
          title="CLAUDE.md Editor"
          description="Modal for viewing and editing project CLAUDE.md instructions"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Open editor button (from TopBar)">
              <PlaygroundClaudeMdButton />
            </Card>
            <Card label="Terminal quick tabs (from TopBar)">
              <PlaygroundTerminalTabsMock />
            </Card>
          </div>
        </Section>
        {/* ─── Session Items ──────────────────────────────────── */}
        <Section
          title="Session Items"
          description="Sidebar session rows — status dot, backend badge, Docker indicator, archive on hover"
        >
          <PlaygroundSessionItems />
        </Section>
        {/* ─── Browser Preview States ────────────────────────────── */}
        <Section
          title="Browser Preview"
          description="Browser preview panel — host mode (HTTP proxy) and container mode (noVNC) — loading, error, and active states"
        >
          <div className="space-y-4 max-w-3xl">
            <Card label="Loading state">
              <div className="h-48 flex flex-col items-center justify-center gap-3 p-4 bg-cc-bg rounded border border-cc-border">
                <div className="w-5 h-5 border-2 border-cc-primary border-t-transparent rounded-full animate-spin" />
                <div className="text-sm text-cc-muted">Starting browser preview...</div>
              </div>
            </Card>
            <Card label="Error state">
              <div className="h-48 flex items-center justify-center p-4 bg-cc-bg rounded border border-cc-border">
                <div className="px-4 py-3 rounded-lg bg-cc-error/10 border border-cc-error/30 text-sm text-cc-error max-w-md text-center">
                  Browser preview unavailable.
                </div>
              </div>
            </Card>
            <Card label="Host mode (proxy — before navigation)">
              <div className="h-48 flex flex-col bg-cc-bg rounded border border-cc-border overflow-hidden">
                <div className="shrink-0 px-3 py-2 border-b border-cc-border flex items-center gap-2">
                  <button
                    type="button"
                    className="flex items-center justify-center w-7 h-7 rounded text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
                    aria-label="Reload browser"
                    title="Reload"
                  >
                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                      <path d="M13.65 2.35a1 1 0 0 0-1.3 0L11 3.7A5.99 5.99 0 0 0 2 8a1 1 0 1 0 2 0 4 4 0 0 1 6.29-3.29L8.65 6.35a1 1 0 0 0 .7 1.7H13a1 1 0 0 0 1-1V3.4a1 1 0 0 0-.35-.7z M14 8a1 1 0 1 0-2 0 4 4 0 0 1-6.29 3.29l1.64-1.64a1 1 0 0 0-.7-1.7H3.05a1 1 0 0 0-1 1v3.65a1 1 0 0 0 1.7.7L5 11.7A5.99 5.99 0 0 0 14 8z" />
                    </svg>
                  </button>
                  <input
                    type="text"
                    defaultValue="http://localhost:3000"
                    className="flex-1 px-2 py-1 text-xs rounded bg-cc-bg border border-cc-border text-cc-fg placeholder:text-cc-muted focus:outline-none focus:border-cc-primary"
                    aria-label="Navigate URL"
                    readOnly
                  />
                  <button
                    type="button"
                    className="px-3 py-1 rounded text-xs font-medium bg-cc-primary text-white hover:bg-cc-primary-hover transition-colors cursor-pointer"
                  >
                    Go
                  </button>
                </div>
                <div className="flex-1 flex items-center justify-center text-xs text-cc-muted">
                  Enter a URL and click Go to preview.
                </div>
              </div>
            </Card>
            <Card label="Container mode (noVNC — active)">
              <div className="h-48 flex flex-col bg-cc-bg rounded border border-cc-border overflow-hidden">
                <div className="shrink-0 px-3 py-2 border-b border-cc-border flex items-center gap-2">
                  <button
                    type="button"
                    className="flex items-center justify-center w-7 h-7 rounded text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
                    aria-label="Reload browser"
                    title="Reload"
                  >
                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                      <path d="M13.65 2.35a1 1 0 0 0-1.3 0L11 3.7A5.99 5.99 0 0 0 2 8a1 1 0 1 0 2 0 4 4 0 0 1 6.29-3.29L8.65 6.35a1 1 0 0 0 .7 1.7H13a1 1 0 0 0 1-1V3.4a1 1 0 0 0-.35-.7z M14 8a1 1 0 1 0-2 0 4 4 0 0 1-6.29 3.29l1.64-1.64a1 1 0 0 0-.7-1.7H3.05a1 1 0 0 0-1 1v3.65a1 1 0 0 0 1.7.7L5 11.7A5.99 5.99 0 0 0 14 8z" />
                    </svg>
                  </button>
                  <input
                    type="text"
                    defaultValue="http://localhost:3000"
                    className="flex-1 px-2 py-1 text-xs rounded bg-cc-bg border border-cc-border text-cc-fg placeholder:text-cc-muted focus:outline-none focus:border-cc-primary"
                    aria-label="Navigate URL"
                    readOnly
                  />
                  <button
                    type="button"
                    className="px-3 py-1 rounded text-xs font-medium bg-cc-primary text-white hover:bg-cc-primary-hover transition-colors cursor-pointer"
                  >
                    Go
                  </button>
                </div>
                <div className="flex-1 flex items-center justify-center text-xs text-cc-muted">
                  noVNC iframe would render here
                </div>
              </div>
            </Card>
          </div>
        </Section>

        {/* ─── Tool Activity ──────────────────────────────── */}
        <Section
          title="Tool Activity"
          description="Live execution bar and post-turn summary strip"
        >
          <div className="space-y-6">
            <Card label="ToolExecutionBar — 1 tool running">
              <div className="bg-cc-bg p-2 rounded">
                <ToolExecutionBar tools={[{ toolName: "Bash", elapsedSeconds: 3 }]} />
              </div>
            </Card>
            <Card label="ToolExecutionBar — 3 tools running">
              <div className="bg-cc-bg p-2 rounded">
                <ToolExecutionBar tools={[
                  { toolName: "Bash", elapsedSeconds: 7 },
                  { toolName: "Read", elapsedSeconds: 1 },
                  { toolName: "Edit", elapsedSeconds: 4 },
                ]} />
              </div>
            </Card>
            <Card label="ToolExecutionBar — empty (renders nothing)">
              <div className="bg-cc-bg p-2 rounded min-h-[24px]">
                <ToolExecutionBar tools={[]} />
              </div>
            </Card>
            <Card label="ToolTurnSummary — collapsed (3 tools, no errors)">
              <div className="bg-cc-bg p-2 rounded">
                <ToolTurnSummary entries={MOCK_TOOL_ACTIVITY_OK} />
              </div>
            </Card>
            <Card label="ToolTurnSummary — collapsed (with error)">
              <div className="bg-cc-bg p-2 rounded">
                <ToolTurnSummary entries={MOCK_TOOL_ACTIVITY_ERROR} />
              </div>
            </Card>
            <Card label="ToolTurnSummary — collapsed (with running tool)">
              <div className="bg-cc-bg p-2 rounded">
                <ToolTurnSummary entries={MOCK_TOOL_ACTIVITY_RUNNING} />
              </div>
            </Card>
          </div>
        </Section>

        <CouncilModeSection />
      </div>
    </div>
  );
}

// ─── Council Mode Playground ────────────────────────────────────────────────

const COUNCIL_PLAYGROUND_SESSION = "playground-council-orch";
const COUNCIL_PLAYGROUND_GROUP = "playground-council-grp";
const COUNCIL_PLAYGROUND_PAIRING = "claude+codex";

function mockFinding(overrides: Partial<ObserverFinding> = {}): ObserverFinding {
  return {
    id: `fnd_${Math.random().toString(36).slice(2, 8)}`,
    severity: "NOTE",
    claim: "Sample finding for playground render",
    evidence_path: "src/foo.ts",
    receivedAt: Date.now(),
    checkpointId: "chk_demo",
    phase: "council-plan",
    observerModel: "gpt-5-codex",
    observerProvider: "codex",
    ...overrides,
  };
}

function CouncilModeSection() {
  const [toggleEnabled, setToggleEnabled] = useState(false);
  const [pairing, setPairing] = useState<CouncilPairing>("claude+claude");
  const upsertGroup = useStore((s) => s.upsertGroup);
  const recordCheckpoint = useStore((s) => s.recordCheckpoint);
  const appendObserverReview = useStore((s) => s.appendObserverReview);
  const setGroupStatus = useStore((s) => s.setGroupStatus);
  const removeGroup = useStore((s) => s.removeGroup);

  // Seed a Council group + checkpoint + mixed findings so ObserverPanel
  // can render its full state coverage in the playground without depending
  // on a live backend. Cleaned up on unmount.
  useEffect(() => {
    const group: GroupRecord = {
      sessionGroupId: COUNCIL_PLAYGROUND_GROUP,
      primarySessionId: COUNCIL_PLAYGROUND_SESSION,
      observerSessionId: "playground-council-obs",
      status: "active",
      pairing: COUNCIL_PLAYGROUND_PAIRING,
    };
    upsertGroup(group);
    recordCheckpoint({
      sessionGroupId: COUNCIL_PLAYGROUND_GROUP,
      checkpointId: "chk_demo_1",
      phase: "council-implement",
      sequence: 1,
      timestamp: Date.now() - 90_000,
    });
    appendObserverReview({
      sessionGroupId: COUNCIL_PLAYGROUND_GROUP,
      checkpointId: "chk_demo_1",
      phase: "council-implement",
      findings: [
        { id: "fnd_stop_live", severity: "STOP", claim: "Race condition: session-orchestrator opens before worktree exists.", evidence_path: "web/server/session-orchestrator.ts", evidence_lines: [412, 425] },
        { id: "fnd_warn", severity: "WARN", claim: "Extracted helper has no negative-path test.", evidence_path: "web/server/group-state-machine.ts", evidence_lines: [54, 80] },
        { id: "fnd_note", severity: "NOTE", claim: "Consider renaming BackendProvider once a third backend lands.", evidence_path: "web/server/backend-provider.ts" },
        { id: "fnd_downgraded", severity: "STOP", claim: "Suspicious cast in unrelated file (downgraded by grounding).", evidence_path: "src/unrelated.ts", wasDowngraded: true, downgradeReason: "evidence_not_in_modified_set" },
        { id: "fnd_downgraded_lines", severity: "STOP", claim: "Off-by-one in retry loop (cited lines untouched this phase).", evidence_path: "web/server/session-orchestrator.ts", evidence_lines: [12, 14], wasDowngraded: true, downgradeReason: "evidence_lines_unchanged" },
        { id: "fnd_weak", severity: "STOP", claim: "`bun run --cwd web kb:record` fails at runtime (no cited lines — kept off the banner).", evidence_path: ".council/review/A2.diff", weakEvidence: "no_cited_lines" },
        { id: "fnd_disputed", severity: "STOP", claim: "The mandatory `bun run --cwd web kb:record` step will fail (repeats a dismissed claim — kept off the banner).", evidence_path: ".council/review/A3.diff", evidence_lines: [106, 106], disputed: "shared_anchor" },
        { id: "fnd_info", severity: "INFO", claim: "Spec coverage matches phase A boundaries.", evidence_path: "specs/council-mode-paired-sessions.md" },
      ],
      downgrades: [
        { id: "fnd_downgraded", reason: "evidence_not_in_modified_set" },
        { id: "fnd_downgraded_lines", reason: "evidence_lines_unchanged" },
      ],
      observerModel: "gpt-5-codex",
      observerProvider: "codex",
      timestamp: Date.now() - 60_000,
    });
    setGroupStatus(COUNCIL_PLAYGROUND_GROUP, "active");
    return () => {
      removeGroup(COUNCIL_PLAYGROUND_GROUP);
    };
  }, [upsertGroup, recordCheckpoint, appendObserverReview, setGroupStatus, removeGroup]);

  const liveBlockerFinding = mockFinding({
    id: "fnd_blocker_demo",
    severity: "STOP",
    claim: "Race condition in session-orchestrator.ts — `intentionalKills` is added AFTER the first kill call, so scheduleProactiveRelaunch fires on the still-marked-active half.",
    evidence_path: "web/server/session-orchestrator.ts",
    evidence_lines: [412, 425],
    receivedAt: Date.now() - 30_000,
    phase: "council-implement",
  });

  return (
    <Section
      title="Council Mode"
      description="Toggle, banner family, provider badges, findings log, and ObserverPanel across its five explicit states. Mock data only; no backend wiring."
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card label="CouncilToggle — off">
          <CouncilToggle enabled={false} pairing="claude+claude" onEnabledChange={setToggleEnabled} onPairingChange={setPairing} />
        </Card>
        <Card label="CouncilToggle — on, claude+claude (default)">
          <CouncilToggle enabled={true} pairing="claude+claude" onEnabledChange={setToggleEnabled} onPairingChange={setPairing} />
        </Card>
        <Card label="CouncilToggle — on, claude+codex (experimental)">
          <CouncilToggle enabled={true} pairing="claude+codex" onEnabledChange={setToggleEnabled} onPairingChange={setPairing} />
        </Card>
        <Card label="CouncilToggle — codex unavailable">
          <CouncilToggle
            enabled={true}
            pairing="claude+claude"
            onEnabledChange={setToggleEnabled}
            onPairingChange={setPairing}
            codexAvailable={false}
            codexUnavailableReason="Codex CLI not detected — install or sign in."
          />
        </Card>

        <Card label="CouncilToggle — interactive (state preserved across re-renders)">
          <CouncilToggle enabled={toggleEnabled} pairing={pairing} onEnabledChange={setToggleEnabled} onPairingChange={setPairing} />
        </Card>

        <Card label="ProviderBadges — claude+claude · compact">
          <ProviderBadges pairing="claude+claude" size="compact" />
        </Card>
        <Card label="ProviderBadges — claude+codex · compact">
          <ProviderBadges pairing="claude+codex" size="compact" />
        </Card>
        <Card label="ProviderBadges — claude+codex · default size">
          <ProviderBadges pairing="claude+codex" size="default" />
        </Card>

        <Card label="BlockerBanner — STOP with evidence + actions">
          <BlockerBanner
            finding={liveBlockerFinding}
            nowMs={Date.now()}
            onDismiss={() => { /* noop in playground */ }}
            onDispute={() => { /* noop in playground */ }}
            onOpenEvidence={() => { /* noop */ }}
            onMarkAddressed={() => { /* noop */ }}
          />
        </Card>

        <Card label="BlockerBanner — STOP raised by the second-opinion reviewer (W15)">
          <BlockerBanner
            finding={{
              ...liveBlockerFinding,
              id: "fnd_second",
              claim: "relaunch() has no backoff — a crash loop restarts the CLI hundreds of times a minute",
              observerProvider: "claude",
              observerModel: "claude-sonnet-5",
              secondOpinion: true,
            }}
            nowMs={Date.now()}
            onDismiss={() => { /* noop in playground */ }}
            onDispute={() => { /* noop in playground */ }}
          />
        </Card>

        <Card label="BlockerBanner — holding auto-proceed (unfrozen STOP re-checked as NOTE, FIX-AP-3)">
          <BlockerBanner
            finding={{
              ...liveBlockerFinding,
              id: "fnd_held",
              severity: "NOTE",
              wasDowngraded: true,
              downgradeReason: "evidence_not_in_modified_set",
              holdsAutoProceed: true,
            }}
            nowMs={Date.now()}
            onDismiss={() => { /* noop in playground */ }}
            onDispute={() => { /* noop in playground */ }}
          />
        </Card>

        <Card label="DegradedBanner — observer offline (idle)">
          <DegradedBanner deadRole="observer" onRespawn={() => {}} onContinueSolo={() => {}} />
        </Card>
        <Card label="DegradedBanner — orchestrator offline">
          <DegradedBanner deadRole="orchestrator" onRespawn={() => {}} />
        </Card>
        <Card label="DegradedBanner — controlled respawning state">
          <DegradedBanner deadRole="observer" onRespawn={() => {}} isRespawning={true} />
        </Card>

        {/* FIX-AP-4 — auto-proceed paused by an incomplete STOP-hold restore:
            an ignorable legacy review file + a non-ignorable verdicts gap. */}
        <Card label="AutoProceedRestoreNotice — restore incomplete (ignorable file + verdicts gap)">
          <AutoProceedRestoreNotice
            gaps={[
              {
                gap: "review_unparseable:phase-3-claude-observer.md",
                reason: "review file is not a valid review for this pair (unparseable or legacy format)",
                file: "phase-3-claude-observer.md",
                fingerprint: "0".repeat(64),
              },
              { gap: "verdicts_invalid-json", reason: "the review verdicts file is not valid JSON" },
            ]}
            onIgnore={() => { /* noop in playground */ }}
          />
        </Card>

        {/* Council budget guard — the pair crossed its token budget; automatic
            observer wakes + auto-proceed are paused until Continue. */}
        <Card label="CouncilBudgetNotice — pair paused by its token budget">
          <CouncilBudgetNotice
            budget={PLAYGROUND_BUDGET_EXCEEDED}
            onContinue={() => { /* noop in playground */ }}
          />
        </Card>
        <Card label="CouncilBudgetNotice — Continue in flight + failed attempt">
          <CouncilBudgetNotice
            budget={PLAYGROUND_BUDGET_EXCEEDED}
            continuing={true}
            error="Could not resume the pair. Try again."
            onContinue={() => { /* noop in playground */ }}
          />
        </Card>

        {/* Observer rigor (2026-10-16) — checkpoints with no review ("без ревью")
            or only an unverified rubber-stamp review ("не проверено"). */}
        <Card label="CheckpointCoverageList — без ревью + не проверено (collapsible)">
          <CheckpointCoverageList
            gaps={[
              { checkpointId: "council-plan-145", phase: "council-plan", sequence: 145, kind: "unreviewed", reason: "superseded" },
              { checkpointId: "council-plan-147", phase: "council-plan", sequence: 147, kind: "unreviewed", reason: "degraded" },
              { checkpointId: "council-review-148-taska-closure-rereview", phase: "council-review", sequence: 148, kind: "unverified" },
              { checkpointId: "council-review-150", phase: "council-review", sequence: 150, kind: "unreviewed", reason: "probe_reply" },
            ]}
          />
        </Card>
        {/* Observer rigor — liveness probe + reply in the observer's chat feed. */}
        <Card label="ObserverProbeMessage — probe and observer reply (collapsed rows)">
          <ObserverProbeMessage role="user" text="[liveness probe] Это проверка связи после перезапуска на новой модели. Ответь одной короткой строкой: кто ты (роль) и что видел последним в .council/." />
          <ObserverProbeMessage role="assistant" text="Я Observer, независимый ревьюер Council; содержимое .council/ после перезапуска ещё не видел." />
        </Card>
        {/* Prod 2026-10-16: a later review after a probe (wakes are never user
            messages in the feed) must still render as findings cards, not as
            a third probe row. */}
        <Card label="Observer feed — probe exchange, then a later review (findings cards)">
          <ObserverProbeMessage role="user" text="[liveness probe] Ответь одной строкой: кто ты?" />
          <ObserverProbeMessage role="assistant" text="Я Observer, независимый ревьюер Council." />
          <MessageBubble message={MSG_OBSERVER_FINDINGS} isObserverSession />
        </Card>

        {/* Context-overflow handoff banner (mock data only). */}
        <Card label="ContextAdvisoryBanner — 10 MB, continue in a new session">
          <ContextAdvisoryBanner
            milestoneBytes={10_000_000}
            message="Session context is >10 MB. Compaction alone may not be enough — continue in a new session with a handoff of the current task."
            onContinue={() => {}}
            onDismiss={() => {}}
          />
        </Card>
        <Card label="ContextAdvisoryBanner — Codex, compacted twice">
          <ContextAdvisoryBanner
            signal="codex_compactions"
            milestone={2}
            message="Codex has compacted this thread's context twice — the task is outgrowing the window. Continue in a new session with a handoff of the current task."
            onContinue={() => {}}
            onDismiss={() => {}}
          />
        </Card>
        <Card label="ContextAdvisoryBanner — preparing handoff">
          <ContextAdvisoryBanner milestoneBytes={5_000_000} message="Session context is ~5 MB." onContinue={() => {}} pending />
        </Card>
        <Card label="ContextAdvisoryBanner — handoff failed">
          <ContextAdvisoryBanner
            milestoneBytes={10_000_000}
            message="Session context is >10 MB."
            onContinue={() => {}}
            onDismiss={() => {}}
            error="Cannot write handoff file: EACCES"
          />
        </Card>

        {/* PLAN-aura-model-registry Task 8 — model fallback notice. Warning
            channel (reuses the DegradedBanner recipe), one card per reason. */}
        <Card label="ModelFallbackBanner — retired model">
          <ModelFallbackBanner fromModel="Opus 4.7" toModel="Opus 4.8" reason="retired" onDismiss={() => {}} />
        </Card>
        <Card label="ModelFallbackBanner — blocked (region/policy)">
          <ModelFallbackBanner fromModel="Fable 5" toModel="Opus 4.8" reason="blocked" onDismiss={() => {}} />
        </Card>
        <Card label="ModelFallbackBanner — temporarily overloaded">
          <ModelFallbackBanner fromModel="Opus 4.8" toModel="Sonnet 4.6" reason="overloaded" />
        </Card>
        <Card label="AutoResumeBanner — usage limit, auto-resume scheduled">
          <AutoResumeBanner resetAt={Date.now() + 2 * 3_600_000} fireAt={Date.now() + 2 * 3_600_000 + 90_000} resetSource="rate_limit_event" onCancel={() => {}} />
        </Card>
        <Card label="AutoResumeBanner — weekly limit (other day)">
          <AutoResumeBanner resetAt={Date.now() + 3 * 86_400_000} fireAt={Date.now() + 3 * 86_400_000 + 75_000} resetSource="rate_limit_event" onCancel={() => {}} />
        </Card>
        <Card label="AutoResumeBanner — paused (limit still active after two resumes)">
          <AutoResumeBanner resetAt={Date.now() + 3_600_000} fireAt={Date.now() + 3_600_000} resetSource="fallback" paused onCancel={() => {}} />
        </Card>
        <Card label="AutoResumeBanner — reset time unknown (fallback), cancelling">
          <AutoResumeBanner resetAt={Date.now() + 5 * 3_600_000} fireAt={Date.now() + 5 * 3_600_000 + 60_000} resetSource="fallback" onCancel={() => {}} cancelling />
        </Card>
        {/* Task A.2 — server-recorded fallbacks (persistent across reloads). */}
        <Card label="ModelFallbackBanner — overloaded, with Switch back">
          <ModelFallbackBanner
            fromModel="Opus 5"
            toModel="Opus 4.8"
            reason="overloaded"
            onSwitchBack={() => {}}
            onDismiss={() => {}}
          />
        </Card>
        <Card label="ModelFallbackBanner — silence rotation (unresponsive)">
          <ModelFallbackBanner
            fromModel="Opus 4.8"
            toModel="Opus 4.7"
            reason="unresponsive"
            detail="The model went silent on repeated turns; Aura relaunched on the next model in the fallback chain."
            onSwitchBack={() => {}}
            onDismiss={() => {}}
          />
        </Card>
        <Card label="ModelFallbackBanner — Codex model rejected by account">
          <ModelFallbackBanner
            fromModel="gpt-6.1-sol"
            toModel="gpt-5.3-codex"
            reason="rejected"
            detail="model gpt-6.1-sol is not available for this account"
            onDismiss={() => {}}
          />
        </Card>
        <Card label="ModelFallbackBanner — CLI-incompatible (broken-model table)">
          <ModelFallbackBanner
            fromModel="Opus 5"
            toModel="Opus 4.8"
            reason="cli-incompatible"
            detail="Claude CLI 2.1.266 does not emit opus-5 responses on stdout"
            onDismiss={() => {}}
          />
        </Card>

        {/* PWA update prompt — info-tone toaster shown when a new Service
            Worker version is waiting to activate after a frontend deploy. */}
        <Card label="UpdateAvailableBanner — update waits for saved work">
          <UpdateAvailableBanner onUpdate={() => {}} onDismiss={() => {}} />
        </Card>

        {/* PLAN T12 (Phase G) - per-variant CliFailedBanner mocks. The
            cards mirror the closed CliFailedReason union; each carries
            human-readable copy + drainedCount + (when present) SHA.
            relaunch_exhausted / backend_dead also get the in-place
            Relaunch action (P4/FIX-RECONNECT-RELAUNCH). */}
        <Card label="CliFailedBanner — relaunch_exhausted (retry budget spent)">
          <CliFailedBanner
            failure={{
              reason: "relaunch_exhausted",
              drainedCount: 3,
              subprocessAlive: false,
              firedAt: Date.now() - 10_000,
              lastErrorSha256: "d4f5e8a912c0f1234567890abcdef1234567890abcdef1234567890abcdef1234",
            }}
            onStartNewSession={() => { /* noop */ }}
            onRelaunch={() => { /* noop */ }}
          />
        </Card>
        <Card label="CliFailedBanner — container_missing (Docker container deleted)">
          <CliFailedBanner
            failure={{ reason: "container_missing", drainedCount: 0, subprocessAlive: false, firedAt: Date.now() - 5_000 }}
            onStartNewSession={() => { /* noop */ }}
          />
        </Card>
        <Card label="CliFailedBanner — container_stopped (Docker container won't start)">
          <CliFailedBanner
            failure={{ reason: "container_stopped", drainedCount: 1, subprocessAlive: false, firedAt: Date.now() - 5_000 }}
            onStartNewSession={() => { /* noop */ }}
          />
        </Card>
        <Card label="CliFailedBanner — binary_missing (claude/codex absent in container)">
          <CliFailedBanner
            failure={{ reason: "binary_missing", drainedCount: 0, subprocessAlive: false, firedAt: Date.now() - 5_000 }}
            onStartNewSession={() => { /* noop */ }}
          />
        </Card>
        <Card label="CliFailedBanner — browser_closed_no_reconnect (tab gone past grace)">
          <CliFailedBanner
            failure={{ reason: "browser_closed_no_reconnect", drainedCount: 5, subprocessAlive: true, firedAt: Date.now() - 60_000 }}
            onStartNewSession={() => { /* noop */ }}
          />
        </Card>
        <Card label="CliFailedBanner — backend_dead (agent down past grace, Relaunch primary)">
          <CliFailedBanner
            failure={{ reason: "backend_dead", drainedCount: 1, subprocessAlive: false, firedAt: Date.now() - 60_000 }}
            onStartNewSession={() => { /* noop */ }}
            onRelaunch={() => { /* noop */ }}
          />
        </Card>
        <Card label="CliFailedBanner — backend_dead (relaunch in flight)">
          <CliFailedBanner
            failure={{ reason: "backend_dead", drainedCount: 1, subprocessAlive: false, firedAt: Date.now() - 60_000 }}
            onStartNewSession={() => { /* noop */ }}
            onRelaunch={() => { /* noop */ }}
            relaunching
          />
        </Card>
        <Card label="CliFailedBanner — backend_dead (relaunch failed)">
          <CliFailedBanner
            failure={{ reason: "backend_dead", drainedCount: 2, subprocessAlive: false, firedAt: Date.now() - 60_000 }}
            onStartNewSession={() => { /* noop */ }}
            onRelaunch={() => { /* noop */ }}
            relaunchError="Session not found"
          />
        </Card>

        <Card label="FindingsLog — empty state">
          <FindingsLog findings={[]} />
        </Card>
        <Card label="FindingsLog — full mix (STOP / WARN / NOTE / INFO / downgraded / weak evidence / dismissed)">
          <FindingsLog
            // FINDINGS-DEDUP: unresolved blockers first ("a" and the held
            // "i"), then everything else newest first by receivedAt.
            findings={[
              mockFinding({ id: "a", severity: "STOP", claim: "Race condition in session-orchestrator.ts", receivedAt: Date.now() - 240_000 }),
              mockFinding({ id: "b", severity: "WARN", claim: "Helper has no negative-path test", receivedAt: Date.now() - 180_000 }),
              mockFinding({ id: "c", severity: "NOTE", claim: "Consider renaming BackendProvider", receivedAt: Date.now() - 120_000 }),
              mockFinding({ id: "d", severity: "STOP", claim: "Suspicious cast — downgraded by grounding", receivedAt: Date.now() - 60_000, wasDowngraded: true, downgradeReason: "evidence_not_in_modified_set" }),
              mockFinding({ id: "e", severity: "INFO", claim: "Spec coverage matches phase A boundaries", receivedAt: Date.now() - 10_000 }),
              mockFinding({ id: "f", severity: "STOP", claim: "Cited lines untouched this phase — downgraded", receivedAt: Date.now() - 8_000, wasDowngraded: true, downgradeReason: "evidence_lines_unchanged" }),
              mockFinding({ id: "g", severity: "STOP", claim: "Command fails at runtime — weak evidence, no banner", receivedAt: Date.now() - 5_000, weakEvidence: "no_cited_lines" }),
              mockFinding({ id: "h", severity: "STOP", claim: "Same command fails again — disputed earlier, no banner", receivedAt: Date.now() - 3_000, disputed: "shared_anchor" }),
              mockFinding({ id: "i", severity: "NOTE", claim: "Unfrozen STOP re-checked as NOTE — still holds auto-proceed", receivedAt: Date.now() - 1_000, wasDowngraded: true, downgradeReason: "evidence_not_in_modified_set", holdsAutoProceed: true }),
              mockFinding({ id: "j", severity: "STOP", claim: "STOP dismissed before a reload — kept in the log, no banner", receivedAt: Date.now() - 500, dismissed: true }),
            ]}
            onDismissStop={() => {}}
            nowMs={Date.now()}
          />
        </Card>
        <Card label="FindingsLog — observer + second opinion (model badges, near-duplicate folded, W15)">
          <FindingsLog
            findings={[
              mockFinding({ id: "w15-obs", severity: "STOP", claim: "cancel() races the turn-done handler and drops the reply", receivedAt: Date.now() - 120_000, observerProvider: "codex", observerModel: "gpt-6.1-sol" }),
              mockFinding({ id: "w15-dup", severity: "STOP", claim: "cancel races turn-done; the reply is dropped", receivedAt: Date.now() - 60_000, observerProvider: "claude", observerModel: "claude-sonnet-5", secondOpinion: true, duplicateOf: "w15-obs" }),
              mockFinding({ id: "w15-sec", severity: "WARN", claim: "Crash-loop storm: relaunch has no backoff", receivedAt: Date.now() - 50_000, observerProvider: "claude", observerModel: "claude-sonnet-5", secondOpinion: true }),
              mockFinding({ id: "w15-note", severity: "NOTE", claim: "Log line lacks sessionGroupId", receivedAt: Date.now() - 100_000, observerProvider: "codex", observerModel: "gpt-6.1-sol" }),
            ]}
            onDismissStop={() => {}}
            nowMs={Date.now()}
          />
        </Card>
        <Card label="SecondReviewerSettings — Council second opinion picker (W15)">
          <SecondReviewerPlaygroundDemo />
        </Card>
        <Card label="UiuxToolkitSettings — Settings row: skills per CLI, user override, Codex 'Requires Claude Code' (Task 8)">
          <UiuxToolkitPlaygroundDemo />
        </Card>
        <Card label="UiuxToolkitSettings — a runtime the shipped skills need is missing (Task 9)">
          <UiuxToolkitSettings enabled onEnabledChange={() => {}} view={{ ...(PLAYGROUND_TOOLKIT_VIEW as Extract<ToolkitView, { installed: true }>), missingRuntimes: [{ runtime: "node", skills: ["taste-skill"] }] }} />
        </Card>
        <Card label="UiuxToolkitSettings — not installed on this server">
          <UiuxToolkitSettings enabled onEnabledChange={() => {}} view={{ installed: false, error: "no valid current.json", rows: [] }} />
        </Card>
        <Card label="ToolkitStatusPill — TopBar label when a session could not get the toolkit (Task 7)">
          <div className="flex items-center gap-2 p-2">
            <ToolkitStatusPill exposure={{ status: "unavailable", reason: "the installed Claude Code CLI does not support --plugin-dir" }} />
            <ToolkitStatusPill exposure={{ status: "on", deliveryError: "version 0123456789abcdef: polish/SKILL.md differs" }} />
          </div>
        </Card>
        <Card label="FindingsLog — old backlog after a reload (sorted, fresh STOPs on top, a repeated id shown once)">
          <FindingsLog
            // Arrival order mimics the pre-fix readdir-ordered bootstrap:
            // 18d, 1m STOP, 103d, 39m STOP, 1d, and "old-18d" twice.
            findings={[
              mockFinding({ id: "old-18d", severity: "NOTE", claim: "The 'Findings Breakdown by Expert' table does not sum to its TOTAL row", receivedAt: Date.now() - 18 * 86_400_000 }),
              mockFinding({ id: "stop-1m", severity: "STOP", claim: "Fresh STOP — surfaces on top", receivedAt: Date.now() - 60_000 }),
              mockFinding({ id: "old-103d", severity: "WARN", claim: "A 103-day-old review", receivedAt: Date.now() - 103 * 86_400_000 }),
              mockFinding({ id: "stop-39m", severity: "STOP", claim: "Second unresolved STOP", receivedAt: Date.now() - 39 * 60_000 }),
              mockFinding({ id: "note-1d", severity: "NOTE", claim: "Yesterday's note", receivedAt: Date.now() - 86_400_000 }),
              mockFinding({ id: "old-18d", severity: "NOTE", claim: "The 'Findings Breakdown by Expert' table does not sum to its TOTAL row", receivedAt: Date.now() - 18 * 86_400_000 }),
            ]}
            onDismissStop={() => {}}
            nowMs={Date.now()}
          />
        </Card>

        {/* Full panel embeds — sized like the real layout slot. */}
        <Card label="ObserverPanel — live (seeded group with mixed findings)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <ObserverPanel sessionId={COUNCIL_PLAYGROUND_SESSION} nowMs={Date.now()} onRespawnHalf={async () => {}} />
          </div>
        </Card>
        <Card label="ObserverPanel — degraded (observer offline)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilDegradedPanelDemo />
          </div>
        </Card>
        <Card label="ObserverPanel — cycle-progress (bidir Story 4.1.5)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilCycleProgressPanelDemo />
          </div>
        </Card>
        <Card label="ObserverPanel — streak reached ✅ N reviews without blockers (CONV-HONEST)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilConvergedPanelDemo />
          </div>
        </Card>
        <Card label="ObserverPanel — latest review not counted: no files read (CONV-HONEST)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilNotCountedPanelDemo reason="no_files_read" />
          </div>
        </Card>
        <Card label="ObserverPanel — latest review not counted: downgraded STOP (CONV-DOWNGRADE)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilNotCountedPanelDemo reason="downgraded_stop" />
          </div>
        </Card>
        <Card label="ObserverPanel — latest review not counted: unverified clean review (observer rigor)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilNotCountedPanelDemo reason="unverified_clean" />
          </div>
        </Card>
        <Card label="ObserverPanel — latest review not counted: waiting for the second opinion (W15)">
          <div className="h-[460px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilNotCountedPanelDemo reason="awaiting_second_review" />
          </div>
        </Card>
        {/* Worst-case header stack in a SHORT column — layout-stability spec rec 3.
            reviewing-stalled banner + first-run hint + dense findings; the panel
            must clip internally (findings scroll), never overflow the column. */}
        <Card label="ObserverPanel — worst-case overflow (stalled + first-run hint + dense findings)">
          <div className="h-[300px] bg-cc-bg rounded-md overflow-hidden">
            <CouncilWorstCasePanelDemo />
          </div>
        </Card>
      </div>
    </Section>
  );
}

// ── Bidirectional pipeline convergence playground demos ─────────────────────
//
// Story 4.1.5 mandates badge variants live in the same panel as the existing
// status pills. Two mocks: a mid-cycle pair and a fully-converged pair so
// designers can sanity-check the cc-success token + emoji + accessible-label
// triad without driving a real Council session.

const COUNCIL_CYCLE_PROGRESS_SESSION = "playground-council-cycle-progress-orch";
const COUNCIL_CYCLE_PROGRESS_GROUP = "playground-council-cycle-progress-grp";

function CouncilCycleProgressPanelDemo() {
  const upsertGroup = useStore((s) => s.upsertGroup);
  const applyConvergence = useStore((s) => s.applyConvergence);
  const removeGroup = useStore((s) => s.removeGroup);

  useEffect(() => {
    upsertGroup({
      sessionGroupId: COUNCIL_CYCLE_PROGRESS_GROUP,
      primarySessionId: COUNCIL_CYCLE_PROGRESS_SESSION,
      observerSessionId: "playground-council-cycle-progress-obs",
      status: "active",
      pairing: "claude+claude",
    });
    applyConvergence({
      sessionGroupId: COUNCIL_CYCLE_PROGRESS_GROUP,
      cycleNumber: 2,
      convergenceThreshold: 3,
      convergenceState: "in-progress",
    });
    return () => removeGroup(COUNCIL_CYCLE_PROGRESS_GROUP);
  }, [upsertGroup, applyConvergence, removeGroup]);

  return <ObserverPanel sessionId={COUNCIL_CYCLE_PROGRESS_SESSION} onRespawnHalf={async () => {}} />;
}

const COUNCIL_CONVERGED_SESSION = "playground-council-converged-orch";
const COUNCIL_CONVERGED_GROUP = "playground-council-converged-grp";

function CouncilConvergedPanelDemo() {
  const upsertGroup = useStore((s) => s.upsertGroup);
  const applyConvergence = useStore((s) => s.applyConvergence);
  const removeGroup = useStore((s) => s.removeGroup);

  useEffect(() => {
    upsertGroup({
      sessionGroupId: COUNCIL_CONVERGED_GROUP,
      primarySessionId: COUNCIL_CONVERGED_SESSION,
      observerSessionId: "playground-council-converged-obs",
      status: "active",
      pairing: "claude+codex",
    });
    applyConvergence({
      sessionGroupId: COUNCIL_CONVERGED_GROUP,
      cycleNumber: 3,
      convergenceThreshold: 3,
      convergenceState: "converged",
    });
    return () => removeGroup(COUNCIL_CONVERGED_GROUP);
  }, [upsertGroup, applyConvergence, removeGroup]);

  return <ObserverPanel sessionId={COUNCIL_CONVERGED_SESSION} onRespawnHalf={async () => {}} />;
}

// P3/CONV-HONEST: a STOP-free review in which the observer read none of the
// checkpoint's changed files does not advance the streak; the panel says so.
// P3/CONV-DOWNGRADE: same for a review whose STOP grounding downgraded to NOTE
// (not counted, but the streak is not reset either).
function CouncilNotCountedPanelDemo({ reason }: { reason: ConvergenceNotCountedReason }) {
  const upsertGroup = useStore((s) => s.upsertGroup);
  const applyConvergence = useStore((s) => s.applyConvergence);
  const removeGroup = useStore((s) => s.removeGroup);
  const session = `playground-council-not-counted-${reason}-orch`;
  const group = `playground-council-not-counted-${reason}-grp`;

  useEffect(() => {
    upsertGroup({
      sessionGroupId: group,
      primarySessionId: session,
      observerSessionId: `playground-council-not-counted-${reason}-obs`,
      status: "active",
      pairing: "claude+codex",
      // Observer rigor: the unverified demo also shows the coverage list.
      ...(reason === "unverified_clean"
        ? {
          checkpointCoverage: [
            { checkpointId: "council-plan-147", phase: "council-plan", sequence: 147, kind: "unreviewed" as const, reason: "degraded" as const },
            { checkpointId: "council-review-148", phase: "council-review", sequence: 148, kind: "unverified" as const },
          ],
        }
        : {}),
    });
    applyConvergence({
      sessionGroupId: group,
      cycleNumber: 1,
      convergenceThreshold: 3,
      convergenceState: "in-progress",
      notCountedReason: reason,
    });
    return () => removeGroup(group);
  }, [upsertGroup, applyConvergence, removeGroup, group, session, reason]);

  return <ObserverPanel sessionId={session} onRespawnHalf={async () => {}} />;
}

const COUNCIL_DEGRADED_DEMO_SESSION = "playground-council-degraded-orch";
const COUNCIL_DEGRADED_DEMO_GROUP = "playground-council-degraded-grp";

function CouncilDegradedPanelDemo() {
  const upsertGroup = useStore((s) => s.upsertGroup);
  const setGroupStatus = useStore((s) => s.setGroupStatus);
  const removeGroup = useStore((s) => s.removeGroup);

  useEffect(() => {
    upsertGroup({
      sessionGroupId: COUNCIL_DEGRADED_DEMO_GROUP,
      primarySessionId: COUNCIL_DEGRADED_DEMO_SESSION,
      observerSessionId: "playground-council-degraded-obs",
      status: "active",
      pairing: "claude+codex",
    });
    setGroupStatus(COUNCIL_DEGRADED_DEMO_GROUP, "degraded", { deadRole: "observer" });
    return () => {
      removeGroup(COUNCIL_DEGRADED_DEMO_GROUP);
    };
  }, [upsertGroup, setGroupStatus, removeGroup]);

  return <ObserverPanel sessionId={COUNCIL_DEGRADED_DEMO_SESSION} onRespawnHalf={async () => {}} />;
}

// ── Worst-case panel-overflow demo (layout-stability spec, rec 3) ───────────
//
// The spec's `council-pair-layout-stability.md` mandates a Playground scenario
// that maximizes the panel's non-scrolling header stack so the panel-overflow
// invariant (`aside.scrollHeight === aside.clientHeight` — findings scroll
// INTERNALLY, the column itself never grows the document) is visually testable.
//
// The panel's state ladder makes `degraded` and `reviewing-stalled` mutually
// exclusive in the status pill (degraded short-circuits at the top of
// deriveObserverPanelState), so the literal "degraded + stalled simultaneously"
// the spec sketches is not derivable. The genuine worst case for header height
// is therefore: `reviewing-stalled` banner + the (undismissed) first-run hint +
// a dense findings list — the tallest realistic non-scrolling stack that still
// keeps the findings region present. Rendered in a deliberately SHORT column so
// the internal scroll must engage.
const COUNCIL_WORSTCASE_SESSION = "playground-council-worstcase-orch";
const COUNCIL_WORSTCASE_GROUP = "playground-council-worstcase-grp";

function CouncilWorstCasePanelDemo() {
  const upsertGroup = useStore((s) => s.upsertGroup);
  const appendObserverReview = useStore((s) => s.appendObserverReview);
  const recordCheckpoint = useStore((s) => s.recordCheckpoint);
  const removeGroup = useStore((s) => s.removeGroup);

  useEffect(() => {
    // Force the first-run hint visible regardless of the operator's persisted
    // dismissal; restore the prior value on unmount so the demo is side-effect
    // free for the real panel.
    const priorFirstRunDismissed = useStore.getState().firstRunHintDismissed;
    useStore.setState({ firstRunHintDismissed: false });

    upsertGroup({
      sessionGroupId: COUNCIL_WORSTCASE_GROUP,
      primarySessionId: COUNCIL_WORSTCASE_SESSION,
      observerSessionId: "playground-council-worstcase-obs",
      status: "active",
      pairing: "claude+codex",
    });
    // Findings first (this sets observerReviewing=false); WARN/NOTE only so the
    // deriver does NOT short-circuit into `blocker-found` — we want stalled.
    appendObserverReview({
      sessionGroupId: COUNCIL_WORSTCASE_GROUP,
      checkpointId: "chk_worstcase_1",
      phase: "council-implement",
      findings: [
        { id: "fnd_wc_1", severity: "WARN", claim: "Extracted helper `deriveSideEffects` has no negative-path test covering the degraded→archived transition.", evidence_path: "web/server/group-state-machine.ts", evidence_lines: [54, 80] },
        { id: "fnd_wc_2", severity: "WARN", claim: "Checkpoint watcher debounce window may coalesce two distinct phases if they land inside 50ms of each other.", evidence_path: "web/server/checkpoint-watcher.ts", evidence_lines: [120, 145] },
        { id: "fnd_wc_3", severity: "NOTE", claim: "Consider renaming BackendProvider once a third backend lands — the seam name implies a binary.", evidence_path: "web/server/backend-provider.ts" },
        { id: "fnd_wc_4", severity: "NOTE", claim: "Observer prompt bundle regeneration is enforced by a CI canary; worth a comment at the call site.", evidence_path: "web/server/observer-prompt.ts", evidence_lines: [12, 30] },
        { id: "fnd_wc_5", severity: "INFO", claim: "Spec coverage matches phase A boundaries for the reconnection grace window.", evidence_path: "specs/council-mode-paired-sessions.md" },
        { id: "fnd_wc_6", severity: "NOTE", claim: "Reconciliation sentinel-before-sweep helper is duplicated between init and restart paths; extract if a third caller appears.", evidence_path: "web/server/group-reconciliation.ts", evidence_lines: [88, 110] },
      ],
      downgrades: [],
      observerModel: "gpt-5-codex",
      observerProvider: "codex",
      timestamp: Date.now() - 620_000,
    });
    // Then a checkpoint dated past the wake-timeout deadline (default 300s) so
    // the deriver flips reviewing → reviewing-stalled.
    recordCheckpoint({
      sessionGroupId: COUNCIL_WORSTCASE_GROUP,
      checkpointId: "chk_worstcase_1",
      phase: "council-implement",
      sequence: 1,
      timestamp: Date.now() - 600_000,
    });

    return () => {
      removeGroup(COUNCIL_WORSTCASE_GROUP);
      useStore.setState({ firstRunHintDismissed: priorFirstRunDismissed });
    };
  }, [upsertGroup, appendObserverReview, recordCheckpoint, removeGroup]);

  return <ObserverPanel sessionId={COUNCIL_WORSTCASE_SESSION} onRespawnHalf={async () => {}} />;
}

// ─── Session Item Playground ─────────────────────────────────────────────────

function mockSession(overrides: Partial<SessionItemType>): SessionItemType {
  return {
    id: `mock-${Math.random().toString(36).slice(2, 8)}`,
    model: "claude-sonnet-4-20250514",
    cwd: "/Users/dev/project",
    gitBranch: "main",
    isContainerized: false,
    gitAhead: 0,
    gitBehind: 0,
    linesAdded: 0,
    linesRemoved: 0,
    isConnected: false,
    isReconnecting: false,
    status: null,
    sdkState: null,
    createdAt: Date.now(),
    archived: false,
    backendType: "claude",
    repoRoot: "/Users/dev/project",
    permCount: 0,
    ...overrides,
  };
}

const noopRef = { current: null };
const noopSessionItemProps = {
  onSelect: () => {},
  onStartRename: () => {},
  onArchive: (e: React.MouseEvent) => e.stopPropagation(),
  onUnarchive: (e: React.MouseEvent) => e.stopPropagation(),
  onDelete: (e: React.MouseEvent) => e.stopPropagation(),
  onClearRecentlyRenamed: () => {},
  editingSessionId: null,
  editingName: "",
  setEditingName: () => {},
  onConfirmRename: () => {},
  onCancelRename: () => {},
  editInputRef: noopRef,
};

function PlaygroundSessionItems() {
  return (
    <div className="space-y-4 max-w-sm">
      {/* Running — Claude Code */}
      <Card label="Running — Claude Code">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Refactor auth module"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Running — Codex + Docker */}
      <Card label="Running — Codex + Docker">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "codex",
              isContainerized: true,
            })}
            isActive={false}
            sessionName="Add payment flow"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Awaiting Input — 2 permissions */}
      <Card label="Awaiting Input — 2 permissions pending">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "claude",
              permCount: 2,
            })}
            isActive={false}
            sessionName="Fix login bug"
            permCount={2}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Idle */}
      <Card label="Idle — connected, not running">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "idle",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Review PR #42"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Reconnecting */}
      <Card label="Reconnecting — CLI restarting">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({ isReconnecting: true })}
            isActive={false}
            sessionName="Debug auth flow"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Completed — graceful terminal (sdkState "exited"): neutral outline dot */}
      <Card label="Completed — finished cleanly (neutral outline dot)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({ sdkState: "exited", backendType: "codex" })}
            isActive={false}
            sessionName="Deploy to staging"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Disconnected — process dropped (PR #188 item #12): not connected, not
          reconnecting, and NOT a graceful terminal → red-tinted hollow ring,
          distinct from the neutral "completed" outline. */}
      <Card label="Disconnected — process gone (red-tinted ring)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({ isConnected: false, isReconnecting: false, sdkState: null, backendType: "claude" })}
            isActive={false}
            sessionName="Long-running build (adapter died)"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Active (selected) */}
      <Card label="Active (selected session)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "claude",
              isContainerized: true,
            })}
            isActive={true}
            sessionName="Build new dashboard"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Archived */}
      <Card label="Archived session">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({ archived: true, backendType: "claude" })}
            isActive={false}
            isArchived={true}
            sessionName="Old migration script"
            permCount={0}
            isRecentlyRenamed={false}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Council pair — homogeneous claude+claude on Claude backend (PR #27
          regression invariant: chip cluster suppressed entirely, only CC
          backend badge remains). */}
      <Card label="Council pair — claude+claude on Claude backend (chips suppressed)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Refactor session-orchestrator"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+claude"
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Council pair — claude+codex on Claude backend. Backend chip already
          says claude (CC); the redundant CLAUDE half is dropped and only the
          new-information CODEX chip remains. */}
      <Card label="Council pair — claude+codex on Claude backend (orchestrator-half suppressed)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Council review of routes.ts"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+codex"
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Council pair — claude+codex on Codex backend. Mirror of the above:
          CX backend badge already says codex; the redundant CODEX half is
          dropped and only the CLAUDE chip remains. */}
      <Card label="Council pair — claude+codex on Codex backend (observer-half suppressed)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "codex",
            })}
            isActive={false}
            sessionName="Codex-driven implementation"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+codex"
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Council pair — with unresolved STOPs. The red counter remains
          visible alongside the surviving single chip. */}
      <Card label="Council pair — claude+codex on Claude backend + 2 unread STOPs">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Pair under active review"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+codex"
            councilUnreadStops={2}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Bidirectional pipeline Story 4.1.5 — convergence badge in the sidebar
          row. Mid-cycle: 🔄 N/T. The badge sits in the meta-row chip cluster,
          left of the backend badge, and is data-gated (only council pairs with
          convergence progress or a degraded status carry it). */}
      <Card label="Council pair — convergence mid-cycle (🔄 2/3)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "running",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Iterating toward convergence"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+codex"
            councilRole="orchestrator"
            councilConvergence={{ state: "in-progress", cycleNumber: 2, threshold: 3, degraded: false }}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Streak reached — ✅ green badge. P3/CONV-HONEST: "N× no blockers",
          tooltip disclaims readiness; never "ready to ship". */}
      <Card label="Council pair — streak reached (✅ 3× no blockers)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "idle",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Feature complete — 3 clean cycles"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+codex"
            councilRole="orchestrator"
            councilConvergence={{ state: "converged", cycleNumber: 3, threshold: 3, degraded: false }}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* P3/CONV-HONEST: latest review read nothing → muted "not counted". */}
      <Card label="Council pair — latest review not counted (no files read)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "idle",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Observer reviewed the spawn checkpoint only"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+claude"
            councilRole="orchestrator"
            councilConvergence={{ state: "in-progress", cycleNumber: 0, threshold: 3, degraded: false, notCounted: "no_files_read" }}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* P3/CONV-DOWNGRADE: latest review carried a grounding-downgraded STOP → "not counted", streak kept. */}
      <Card label="Council pair — latest review not counted (downgraded STOP), streak kept">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: true,
              status: "idle",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Observer STOP downgraded by grounding"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+claude"
            councilRole="orchestrator"
            councilConvergence={{ state: "in-progress", cycleNumber: 2, threshold: 3, degraded: false, notCounted: "downgraded_stop" }}
            {...noopSessionItemProps}
          />
        </div>
      </Card>

      {/* Degraded — ⚠️ amber badge; counter frozen while a half is offline.
          Degraded takes priority over any convergence progress (AC 193). */}
      <Card label="Council pair — degraded (⚠️ counter frozen)">
        <div className="bg-cc-sidebar rounded-lg p-1">
          <SessionItem
            session={mockSession({
              isConnected: false,
              status: "idle",
              backendType: "claude",
            })}
            isActive={false}
            sessionName="Observer half went offline"
            permCount={0}
            isRecentlyRenamed={false}
            councilPairing="claude+codex"
            councilRole="orchestrator"
            councilConvergence={{ state: "in-progress", cycleNumber: 2, threshold: 3, degraded: true }}
            {...noopSessionItemProps}
          />
        </div>
      </Card>
    </div>
  );
}

// ─── Shared Layout Helpers ──────────────────────────────────────────────────

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-4">
        <h2 className="text-base font-semibold text-cc-fg">{title}</h2>
        <p className="text-xs text-cc-muted mt-0.5">{description}</p>
      </div>
      {children}
    </section>
  );
}

function Card({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border border-cc-border rounded-xl overflow-hidden bg-cc-card">
      <div className="px-3 py-1.5 bg-cc-hover/50 border-b border-cc-border">
        <span className="text-[10px] text-cc-muted font-mono-code uppercase tracking-wider">
          {label}
        </span>
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
}

function PlaygroundTerminalTabsMock() {
  const tabs = [
    { id: "host", label: "Terminal", cwd: "/Users/demo/project" },
    { id: "docker", label: "Docker", cwd: "/workspace" },
  ];
  const [active, setActive] = useState("host");
  const [placement, setPlacement] = useState<
    "top" | "right" | "bottom" | "left"
  >("bottom");

  return (
    <div className="rounded-xl border border-cc-border bg-cc-card overflow-hidden">
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-cc-border bg-cc-sidebar">
        <div className="flex items-center gap-0.5 bg-cc-hover rounded-md p-0.5 mr-1">
          {(["top", "right", "bottom", "left"] as const).map((p) => (
            <button
              key={p}
              onClick={() => setPlacement(p)}
              className={`px-2 py-1 rounded text-[10px] font-medium cursor-pointer ${
                placement === p ? "bg-cc-card text-cc-fg" : "text-cc-muted"
              }`}
            >
              {p[0]?.toUpperCase()}
              {p.slice(1)}
            </button>
          ))}
        </div>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActive(tab.id)}
            className={`px-2 py-1 rounded-md text-[11px] font-medium border cursor-pointer ${
              active === tab.id
                ? "text-cc-fg bg-cc-card border-cc-border"
                : "text-cc-muted border-transparent hover:bg-cc-hover"
            }`}
          >
            {tab.label}
          </button>
        ))}
        <span className="text-[11px] font-mono-code text-cc-muted truncate ml-1">
          {tabs.find((tab) => tab.id === active)?.cwd}
        </span>
      </div>
      <div className="h-32 p-3 bg-cc-bg">
        <div
          className={`h-full min-h-0 rounded-lg border border-cc-border bg-cc-card flex ${placement === "left" || placement === "right" ? "flex-row" : "flex-col"}`}
        >
          {(placement === "top" || placement === "left") && (
            <div
              className={`${placement === "left" ? "w-2/5 border-r" : "h-2/5 border-b"} border-cc-border bg-cc-sidebar/40 flex items-center justify-center text-[10px] text-cc-muted font-mono-code`}
            >
              Terminal docked
            </div>
          )}
          <div className="flex-1 min-h-0 flex items-center justify-center text-xs text-cc-muted">
            Session content
          </div>
          {(placement === "right" || placement === "bottom") && (
            <div
              className={`${placement === "right" ? "w-2/5 border-l" : "h-2/5 border-t"} border-cc-border bg-cc-sidebar/40 flex items-center justify-center text-[10px] text-cc-muted font-mono-code`}
            >
              Terminal docked
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Inline Tool Group (mirrors MessageFeed's ToolMessageGroup) ─────────────

interface ToolItem {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

function PlaygroundToolGroup({
  toolName,
  items,
}: {
  toolName: string;
  items: ToolItem[];
}) {
  const [open, setOpen] = useState(false);
  const iconType = getToolIcon(toolName);
  const label = getToolLabel(toolName);
  const count = items.length;

  if (count === 1) {
    const item = items[0];
    return (
      <div className="flex items-start gap-3">
        <div className="w-6 h-6 rounded-full bg-cc-primary/10 flex items-center justify-center shrink-0 mt-0.5">
          <svg
            viewBox="0 0 16 16"
            fill="currentColor"
            className="w-3 h-3 text-cc-primary"
          >
            <circle cx="8" cy="8" r="3" />
          </svg>
        </div>
        <div className="flex-1 min-w-0">
          <div className="border border-cc-border rounded-[10px] overflow-hidden bg-cc-card">
            <button
              onClick={() => setOpen(!open)}
              className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-cc-hover transition-colors cursor-pointer"
            >
              <svg
                viewBox="0 0 16 16"
                fill="currentColor"
                className={`w-3 h-3 text-cc-muted transition-transform shrink-0 ${open ? "rotate-90" : ""}`}
              >
                <path d="M6 4l4 4-4 4" />
              </svg>
              <ToolIcon type={iconType} />
              <span className="text-xs font-medium text-cc-fg">{label}</span>
              <span className="text-xs text-cc-muted truncate flex-1 font-mono-code">
                {getPreview(item.name, item.input)}
              </span>
            </button>
            {open && (
              <div className="px-3 pb-3 pt-0 border-t border-cc-border mt-0">
                <pre className="mt-2 text-[11px] text-cc-muted font-mono-code whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto">
                  {JSON.stringify(item.input, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3">
      <div className="w-6 h-6 rounded-full bg-cc-primary/10 flex items-center justify-center shrink-0 mt-0.5">
        <svg
          viewBox="0 0 16 16"
          fill="currentColor"
          className="w-3 h-3 text-cc-primary"
        >
          <circle cx="8" cy="8" r="3" />
        </svg>
      </div>
      <div className="flex-1 min-w-0">
        <div className="border border-cc-border rounded-[10px] overflow-hidden bg-cc-card">
          <button
            onClick={() => setOpen(!open)}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-cc-hover transition-colors cursor-pointer"
          >
            <svg
              viewBox="0 0 16 16"
              fill="currentColor"
              className={`w-3 h-3 text-cc-muted transition-transform shrink-0 ${open ? "rotate-90" : ""}`}
            >
              <path d="M6 4l4 4-4 4" />
            </svg>
            <ToolIcon type={iconType} />
            <span className="text-xs font-medium text-cc-fg">{label}</span>
            <span className="text-[10px] text-cc-muted bg-cc-hover rounded-full px-1.5 py-0.5 tabular-nums font-medium">
              {count}
            </span>
          </button>
          {open && (
            <div className="border-t border-cc-border px-3 py-1.5">
              {items.map((item, i) => {
                const preview = getPreview(item.name, item.input);
                return (
                  <div
                    key={item.id || i}
                    className="flex items-center gap-2 py-1 text-xs text-cc-muted font-mono-code truncate"
                  >
                    <span className="w-1 h-1 rounded-full bg-cc-muted/40 shrink-0" />
                    <span className="truncate">
                      {preview || JSON.stringify(item.input).slice(0, 80)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Inline Subagent Group (mirrors MessageFeed's SubagentContainer) ────────

function PlaygroundSubagentGroup({
  description,
  agentType,
  backend = "codex",
  status,
  senderThreadId,
  receiverThreadIds = [],
  receiverCount,
  items,
}: {
  description: string;
  agentType: string;
  backend?: "claude" | "codex";
  status?: string;
  senderThreadId?: string;
  receiverThreadIds?: string[];
  receiverCount?: number;
  items: ToolItem[];
}) {
  const [open, setOpen] = useState(true);
  const normalizedStatus = useMemo(() => {
    if (!status) return null;
    const raw = status.trim().toLowerCase();
    if (!raw) return null;
    if (raw === "completed")
      return {
        label: "completed",
        className: "text-green-600 bg-green-500/15",
        summary: "completed",
      };
    if (raw === "failed" || raw === "error" || raw === "errored")
      return {
        label: "failed",
        className: "text-cc-error bg-cc-error/10",
        summary: "failed",
      };
    if (raw === "pending" || raw === "pendinginit" || raw === "pending_init")
      return {
        label: "pending",
        className: "text-amber-700 bg-amber-500/15",
        summary: "pending",
      };
    if (
      raw === "running" ||
      raw === "inprogress" ||
      raw === "in_progress" ||
      raw === "started"
    )
      return {
        label: "running",
        className: "text-blue-600 bg-blue-500/15",
        summary: "running",
      };
    return {
      label: status,
      className: "text-amber-700 bg-amber-500/15",
      summary: "running",
    };
  }, [status]);
  const statusSummaryCount =
    receiverCount !== undefined ? receiverCount : items.length;

  return (
    <div className="ml-9 border-l-2 border-cc-primary/20 pl-4">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 py-1.5 text-left cursor-pointer mb-1"
      >
        <svg
          viewBox="0 0 16 16"
          fill="currentColor"
          className={`w-3 h-3 text-cc-muted transition-transform shrink-0 ${open ? "rotate-90" : ""}`}
        >
          <path d="M6 4l4 4-4 4" />
        </svg>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className="w-3.5 h-3.5 text-cc-primary shrink-0"
        >
          <circle cx="8" cy="8" r="5" />
          <path d="M8 5v3l2 1" strokeLinecap="round" />
        </svg>
        <span className="text-xs font-medium text-cc-fg truncate">
          {description}
        </span>
        {agentType && (
          <span className="text-[10px] text-cc-muted bg-cc-hover rounded-full px-1.5 py-0.5 shrink-0">
            {agentType}
          </span>
        )}
        <span className="text-[10px] text-cc-muted bg-cc-hover rounded-full px-1.5 py-0.5 shrink-0">
          {backend === "codex" ? "Codex" : "Claude"}
        </span>
        {normalizedStatus && (
          <span
            className={`text-[10px] rounded-full px-1.5 py-0.5 shrink-0 ${normalizedStatus.className}`}
          >
            {normalizedStatus.label}
          </span>
        )}
        {receiverCount !== undefined && (
          <span className="text-[10px] text-cc-muted bg-cc-hover rounded-full px-1.5 py-0.5 shrink-0">
            {receiverCount} agent{receiverCount === 1 ? "" : "s"}
          </span>
        )}
        <span className="text-[10px] text-cc-muted bg-cc-hover rounded-full px-1.5 py-0.5 tabular-nums shrink-0 ml-auto">
          {items.length}
        </span>
      </button>
      {open && (
        <div className="space-y-3 pb-2">
          {(normalizedStatus ||
            senderThreadId ||
            receiverThreadIds.length > 0) && (
            <div className="rounded-lg border border-cc-border bg-cc-card px-2.5 py-2 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                {normalizedStatus && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 ${normalizedStatus.className}`}
                  >
                    {statusSummaryCount} {normalizedStatus.summary}
                  </span>
                )}
                {senderThreadId && (
                  <span className="rounded-full px-1.5 py-0.5 text-cc-muted bg-cc-hover font-mono-code">
                    sender: {senderThreadId}
                  </span>
                )}
                {receiverThreadIds.length > 0 && (
                  <span className="rounded-full px-1.5 py-0.5 text-cc-muted bg-cc-hover">
                    receivers: {receiverThreadIds.length}
                  </span>
                )}
              </div>
              {receiverThreadIds.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {receiverThreadIds.map((threadId) => (
                    <span
                      key={threadId}
                      className="text-[10px] rounded-full px-1.5 py-0.5 text-cc-muted bg-cc-hover font-mono-code"
                    >
                      {threadId}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          <PlaygroundToolGroup
            toolName={items[0]?.name || "Grep"}
            items={items}
          />
        </div>
      )}
    </div>
  );
}

// ─── Codex Session Demo (injects mock Codex data into a temp session) ────────

const CODEX_DEMO_SESSION = "codex-playground-demo";

function CodexPlaygroundDemo() {
  useEffect(() => {
    const store = useStore.getState();
    const prev = store.sessions.get(CODEX_DEMO_SESSION);

    // Create a fake Codex session with rate limits and token details
    store.addSession({
      session_id: CODEX_DEMO_SESSION,
      backend_type: "codex",
      model: "o3",
      cwd: "/Users/demo/project",
      tools: [],
      permissionMode: "bypassPermissions",
      claude_code_version: "0.1.0",
      mcp_servers: [],
      agents: [],
      slash_commands: [],
      skills: [],
      total_cost_usd: 0,
      num_turns: 8,
      context_used_percent: 45,
      is_compacting: false,
      git_branch: "main",
      is_worktree: false,
      is_containerized: false,
      repo_root: "/Users/demo/project",
      git_ahead: 0,
      git_behind: 0,
      total_lines_added: 0,
      total_lines_removed: 0,
      codex_rate_limits: {
        primary: {
          usedPercent: 62,
          windowDurationMins: 300,
          resetsAt: Date.now() + 2 * 3_600_000,
        },
        secondary: {
          usedPercent: 18,
          windowDurationMins: 10080,
          resetsAt: Date.now() + 5 * 86_400_000,
        },
      },
      codex_token_details: {
        inputTokens: 84_230,
        outputTokens: 12_450,
        cachedInputTokens: 41_200,
        reasoningOutputTokens: 8_900,
        modelContextWindow: 200_000,
      },
      last_context_tokens: 118_000,
      last_turn_completed_at: Date.now() - 95 * 60_000,
    });

    return () => {
      useStore.setState((s) => {
        const sessions = new Map(s.sessions);
        if (prev) sessions.set(CODEX_DEMO_SESSION, prev);
        else sessions.delete(CODEX_DEMO_SESSION);
        return { sessions };
      });
    };
  }, []);

  return (
    <div className="w-[280px] border border-cc-border rounded-xl overflow-hidden bg-cc-card">
      <CodexRateLimitsSection sessionId={CODEX_DEMO_SESSION} />
      <CodexTokenDetailsSection sessionId={CODEX_DEMO_SESSION} />
      {/* Claude context-usage meter (parity with Codex) — reads the same
          context_used_percent the store already carries for Claude sessions. */}
      <ClaudeContextSection sessionId={CODEX_DEMO_SESSION} />
    </div>
  );
}

// ─── Inline ClaudeMd Button (opens the real editor modal) ───────────────────

function PlaygroundClaudeMdButton() {
  const [open, setOpen] = useState(false);
  const [cwd, setCwd] = useState("/tmp");

  useEffect(() => {
    api
      .getHome()
      .then((res) => setCwd(res.cwd))
      .catch(() => {});
  }, []);

  return (
    <div className="flex items-center gap-3">
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 px-3 py-2 rounded-lg bg-cc-hover border border-cc-border hover:bg-cc-active transition-colors cursor-pointer"
      >
        <svg
          viewBox="0 0 16 16"
          fill="currentColor"
          className="w-4 h-4 text-cc-primary"
        >
          <path d="M4 1.5a.5.5 0 01.5-.5h7a.5.5 0 01.354.146l2 2A.5.5 0 0114 3.5v11a.5.5 0 01-.5.5h-11a.5.5 0 01-.5-.5v-13zm1 .5v12h8V4h-1.5a.5.5 0 01-.5-.5V2H5zm6 0v1h1l-1-1zM6.5 7a.5.5 0 000 1h5a.5.5 0 000-1h-5zm0 2a.5.5 0 000 1h5a.5.5 0 000-1h-5zm0 2a.5.5 0 000 1h3a.5.5 0 000-1h-3z" />
        </svg>
        <span className="text-xs font-medium text-cc-fg">Edit CLAUDE.md</span>
      </button>
      <span className="text-[11px] text-cc-muted">
        Click to open the editor modal (uses server working directory)
      </span>
      <ClaudeMdEditor cwd={cwd} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

// ─── Inline MCP Server Row (static preview, no WebSocket) ──────────────────

function PlaygroundMcpRow({ server }: { server: McpServerDetail }) {
  const [expanded, setExpanded] = useState(false);
  const statusMap: Record<string, { label: string; cls: string; dot: string }> =
    {
      connected: {
        label: "Connected",
        cls: "text-cc-success bg-cc-success/10",
        dot: "bg-cc-success",
      },
      connecting: {
        label: "Connecting",
        cls: "text-cc-warning bg-cc-warning/10",
        dot: "bg-cc-warning animate-pulse",
      },
      failed: {
        label: "Failed",
        cls: "text-cc-error bg-cc-error/10",
        dot: "bg-cc-error",
      },
      disabled: {
        label: "Disabled",
        cls: "text-cc-muted bg-cc-hover",
        dot: "bg-cc-muted opacity-40",
      },
    };
  const badge = statusMap[server.status] || statusMap.disabled;

  return (
    <div className="rounded-lg border border-cc-border bg-cc-bg">
      <div className="flex items-center gap-2 px-2.5 py-2">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${badge.dot}`} />
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex-1 min-w-0 text-left cursor-pointer"
        >
          <span className="text-[12px] font-medium text-cc-fg truncate block">
            {server.name}
          </span>
        </button>
        <span
          className={`text-[9px] font-medium px-1.5 rounded-full leading-[16px] shrink-0 ${badge.cls}`}
        >
          {badge.label}
        </span>
      </div>
      {expanded && (
        <div className="px-2.5 pb-2.5 space-y-1.5 border-t border-cc-border pt-2">
          <div className="text-[11px] text-cc-muted space-y-0.5">
            <div className="flex items-center gap-1">
              <span className="text-cc-muted/60">Type:</span>
              <span>{server.config.type}</span>
            </div>
            {server.config.command && (
              <div className="flex items-start gap-1">
                <span className="text-cc-muted/60 shrink-0">Cmd:</span>
                <span className="font-mono text-[10px] break-all">
                  {server.config.command}
                  {server.config.args?.length
                    ? ` ${server.config.args.join(" ")}`
                    : ""}
                </span>
              </div>
            )}
            {server.config.url && (
              <div className="flex items-start gap-1">
                <span className="text-cc-muted/60 shrink-0">URL:</span>
                <span className="font-mono text-[10px] break-all">
                  {server.config.url}
                </span>
              </div>
            )}
            <div className="flex items-center gap-1">
              <span className="text-cc-muted/60">Scope:</span>
              <span>{server.scope}</span>
            </div>
          </div>
          {server.error && (
            <div className="text-[11px] text-cc-error bg-cc-error/5 rounded px-2 py-1">
              {server.error}
            </div>
          )}
          {server.tools && server.tools.length > 0 && (
            <div className="space-y-1">
              <span className="text-[10px] text-cc-muted uppercase tracking-wider">
                Tools ({server.tools.length})
              </span>
              <div className="flex flex-wrap gap-1">
                {server.tools.map((tool) => (
                  <span
                    key={tool.name}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cc-hover text-cc-fg"
                  >
                    {tool.name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Inline TaskRow (avoids store dependency from TaskPanel) ────────────────

function TaskRow({ task }: { task: TaskItem }) {
  const isCompleted = task.status === "completed";
  const isInProgress = task.status === "in_progress";

  return (
    <div
      className={`px-2.5 py-2 rounded-lg ${isCompleted ? "opacity-50" : ""}`}
    >
      <div className="flex items-start gap-2">
        <span className="shrink-0 flex items-center justify-center w-4 h-4 mt-px">
          {isInProgress ? (
            <svg
              className="w-4 h-4 text-cc-primary animate-spin"
              viewBox="0 0 16 16"
              fill="none"
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray="28"
                strokeDashoffset="8"
                strokeLinecap="round"
              />
            </svg>
          ) : isCompleted ? (
            <svg
              viewBox="0 0 16 16"
              fill="currentColor"
              className="w-4 h-4 text-cc-success"
            >
              <path
                fillRule="evenodd"
                d="M8 15A7 7 0 108 1a7 7 0 000 14zm3.354-9.354a.5.5 0 00-.708-.708L7 8.586 5.354 6.94a.5.5 0 10-.708.708l2 2a.5.5 0 00.708 0l4-4z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            <svg
              viewBox="0 0 16 16"
              fill="none"
              className="w-4 h-4 text-cc-muted"
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          )}
        </span>
        <span
          className={`text-[13px] leading-snug flex-1 ${isCompleted ? "text-cc-muted line-through" : "text-cc-fg"}`}
        >
          {task.subject}
        </span>
      </div>
      {isInProgress && task.activeForm && (
        <p className="mt-1 ml-6 text-[11px] text-cc-muted italic truncate">
          {task.activeForm}
        </p>
      )}
      {task.blockedBy && task.blockedBy.length > 0 && (
        <p className="mt-1 ml-6 text-[11px] text-cc-muted flex items-center gap-1">
          <svg viewBox="0 0 16 16" fill="none" className="w-3 h-3 shrink-0">
            <circle
              cx="8"
              cy="8"
              r="6"
              stroke="currentColor"
              strokeWidth="1.5"
            />
            <path
              d="M5 8h6"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <span>
            blocked by {task.blockedBy.map((b) => `#${b}`).join(", ")}
          </span>
        </p>
      )}
    </div>
  );
}

// ─── Inline AiValidationToggle playground wrapper ───────────────────────────

const PLAYGROUND_AI_VALIDATION_SESSION = "ai-validation-playground";

function PlaygroundAiValidationToggle({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    const store = useStore.getState();
    const prev = store.sessions.get(PLAYGROUND_AI_VALIDATION_SESSION);
    store.updateSession(PLAYGROUND_AI_VALIDATION_SESSION, {
      session_id: PLAYGROUND_AI_VALIDATION_SESSION,
      model: "claude-sonnet-4-20250514",
      cwd: "/workspace",
      tools: [],
      permissionMode: "default",
      claude_code_version: "1.0.0",
      mcp_servers: [],
      agents: [],
      slash_commands: [],
      skills: [],
      total_cost_usd: 0,
      num_turns: 0,
      context_used_percent: 0,
      is_compacting: false,
      git_branch: "main",
      is_worktree: false,
      is_containerized: false,
      repo_root: "/workspace",
      git_ahead: 0,
      git_behind: 0,
      total_lines_added: 0,
      total_lines_removed: 0,
      aiValidationEnabled: enabled,
      aiValidationAutoApprove: true,
      aiValidationAutoDeny: false,
      ...prev,
    });
    return () => {
      if (prev) {
        useStore
          .getState()
          .updateSession(PLAYGROUND_AI_VALIDATION_SESSION, prev);
      }
    };
  }, [enabled]);

  // Force the enabled state each render to match the prop
  useEffect(() => {
    useStore
      .getState()
      .setSessionAiValidation(PLAYGROUND_AI_VALIDATION_SESSION, {
        aiValidationEnabled: enabled,
      });
  }, [enabled]);

  return (
    <div className="flex items-center gap-2 p-2">
      <AiValidationToggle sessionId={PLAYGROUND_AI_VALIDATION_SESSION} />
      <span className="text-xs text-cc-muted">Click to toggle</span>
    </div>
  );
}

const PLAYGROUND_TOOLKIT_VIEW: ToolkitView = {
  installed: true,
  version: "0123456789abcdef",
  rows: [
    { name: "taste-skill", kind: "skill", claude: { name: "taste-skill", outcome: "provide", reasons: [] }, codex: { name: "taste-skill", outcome: "provide", reasons: [] } },
    { name: "council-review-aura", kind: "skill", claude: { name: "council-review-aura", outcome: "skip-user-owns", reasons: ["the user's skill \"council-review-aura\" has this name"] }, codex: { name: "council-review-aura", outcome: "requires-claude", reasons: ["Dispatches experts through Claude Code's Task tool; not verified under Codex."] } },
    { name: "_council-experts", kind: "catalog", claude: { name: "_council-experts", outcome: "disabled", reasons: ["reference data, not an invocable skill"] }, codex: { name: "_council-experts", outcome: "provide", reasons: [] } },
    { name: "ui-ux-pro-max", kind: "skill", claude: { name: "ui-ux-pro-max", outcome: "blocked-by-gate", reasons: ["knownIssues: CLAUDE_PLUGIN_ROOT"] }, codex: { name: "ui-ux-pro-max", outcome: "blocked-by-gate", reasons: ["knownIssues: CLAUDE_PLUGIN_ROOT"] } },
  ],
};

/** Task 8: the UI/UX toolkit row (controlled, local state only). */
function UiuxToolkitPlaygroundDemo() {
  const [enabled, setEnabled] = useState(true);
  return <UiuxToolkitSettings enabled={enabled} onEnabledChange={setEnabled} view={PLAYGROUND_TOOLKIT_VIEW} />;
}

/** W15: interactive second-opinion picker (controlled, local state only). */
function SecondReviewerPlaygroundDemo() {
  const [value, setValue] = useState<SecondReviewerConfig>({ reviewer: "auto", scope: "review-implement" });
  return <SecondReviewerSettings value={value} onChange={setValue} />;
}

// ─── LLM auth phase 1 (task 14) ─────────────────────────────────────────────

/** Representative facts per kind so each card shows its secondary lines. */
function playgroundTurnFailure(kind: TurnFailureKind, provider: TurnFailure["provider"]): TurnFailure {
  const base: TurnFailure = { kind, provider, providerMessage: `${provider} provider text for ${kind}` };
  switch (kind) {
    case "limit_window":
      return { ...base, window: "five_hour", resetAt: LLM_AUTH_NOW + 2 * 3_600_000, providerMessage: "You've hit your session limit · resets 2pm (UTC)" };
    case "extra_usage_exhausted":
      return { ...base, window: "extra_usage", resetAt: null, likelyCause: "model_outside_plan", providerMessage: "You're out of extra usage" };
    case "auth_rejected":
      return { ...base, credentialsCompared: provider === "codex" ? false : true, providerMessage: "401 Unauthorized" };
    case "cli_outdated":
      return { ...base, requiredVersion: "2.1.280", providerMessage: "This model requires Claude Code version 2.1.280 or later" };
    case "network":
    case "stale_session_credentials":
      return base;
    default: {
      const never: never = kind;
      return never;
    }
  }
}

function LlmAuthPlaygroundSection() {
  return (
    <Section
      title="LLM sign-in"
      description="Turn-failure cards (every kind × provider), usage-limit reasons, and the Diagnostics sign-in card in each provider state"
    >
      <div className="space-y-4 max-w-3xl">
        {PROVIDER_IDS.flatMap((provider) =>
          TURN_FAILURE_KINDS.map((kind) => (
            <Card key={`${provider}-${kind}`} label={`TurnFailureCard — ${provider} / ${kind}`}>
              <TurnFailureCard
                failure={playgroundTurnFailure(kind, provider)}
                retry={kind === "network" ? "ready" : "unavailable"}
                onRetry={() => {}}
                onRestart={() => {}}
              />
            </Card>
          )),
        )}
        {USAGE_LIMITS_REASONS.map((reason) => (
          <Card key={reason} label={`UsageLimitsReasonNote — ${reason}`}>
            <UsageLimitsReasonNote entry={describeUsageLimitsReason(reason)} onRetry={() => {}} />
          </Card>
        ))}
        <Card label="UsageLimitsReasonNote — Codex, no windows yet">
          <UsageLimitsReasonNote entry={describeLimitsPending("codex")} />
        </Card>
        {PROVIDER_AUTH_STATES.map((state) => {
          const reason = state === "not_verified" ? ("token_expired_locally" as const) : null;
          return (
            <Card key={state} label={`LlmAuthView — both providers ${state}`}>
              <LlmAuthView
                status={{ tag: "ready", data: statusSnapshot({ state, reason }, { state, reason }) }}
                doctor={{ tag: "ready", data: state === "working" ? doctorReport(false) : doctorReport() }}
                now={LLM_AUTH_NOW}
                onCheck={() => {}}
                onDoctor={() => {}}
              />
            </Card>
          );
        })}
        <Card label="LlmAuthView — nothing checked yet, rate-limited notice">
          <LlmAuthView
            status={{ tag: "ready", data: null }}
            doctor={{ tag: "ready", data: null }}
            now={LLM_AUTH_NOW}
            notice="Checked recently — showing that result. You can check again in 20s."
            onCheck={() => {}}
            onDoctor={() => {}}
          />
        </Card>
      </div>
    </Section>
  );
}

/** Sign-in window (LLM auth phase 2c, task 11): every state × provider, every failure, plan checks. */
function SignInPlaygroundSection() {
  const noop = () => {};
  return (
    <Section
      title="LLM sign-in window"
      description="SignInPanel in every attempt state for Claude and Codex, every failure reason, plan / method checks, transport notices and the closed-window chip (synthetic links and codes)"
    >
      <div className="space-y-4 max-w-3xl">
        {PROVIDER_IDS.flatMap((provider) =>
          LOGIN_ATTEMPT_STATES.map((state) => (
            <Card key={`${provider}-${state}`} label={`SignInPanel — ${provider} / ${state}`}>
              <SignInPanel
                provider={provider}
                view={loginView(loginAttempt(provider, state))}
                now={LOGIN_NOW}
                status={state === "succeeded" ? providerStatus({ provider, verifiedBy: "login", planCheck: "unset", expectedPlan: null }) : null}
                onSubmitCode={noop}
                onCancel={noop}
                onClose={noop}
                onStartAgain={noop}
              />
            </Card>
          )),
        )}
        <Card label="SignInPanel — loading (before the first answer)">
          <SignInPanel provider="claude" view={{ ...loginView(null), loaded: false }} now={LOGIN_NOW} onClose={noop} />
        </Card>
        <Card label="SignInPanel — nothing running (resume after it ended)">
          <SignInPanel provider="codex" view={loginView(null)} now={LOGIN_NOW} onClose={noop} onStartAgain={noop} />
        </Card>
        <Card label="SignInPanel — Codex starting > 10 s">
          <SignInPanel provider="codex" view={loginView(loginAttempt("codex", "starting", { startedAt: LOGIN_NOW - 15_000 }))} now={LOGIN_NOW} onCancel={noop} onClose={noop} />
        </Card>
        <Card label="SignInPanel — Claude code refused (code_format)">
          <SignInPanel
            provider="claude"
            view={loginView(loginAttempt("claude", "awaiting_user", { codeError: "code_format", submissionsLeft: 4 }))}
            now={LOGIN_NOW}
            onSubmitCode={noop}
            onCancel={noop}
            onClose={noop}
          />
        </Card>
        <Card label="SignInPanel — Claude verifying, waiting for running turns (phase 2d barrier)">
          <SignInPanel
            provider="claude"
            view={loginView(loginAttempt("claude", "verifying", { renewal: { waitingForTurn: 2, reconnecting: 0, busyAtPromotion: 0, awaitingRetry: 0, credentialsReplaced: false } }))}
            now={LOGIN_NOW}
            onClose={noop}
          />
        </Card>
        <Card label="SignInPanel — succeeded: sessions moving to the new sign-in, Retry, warnings (phase 2d)">
          <SignInPanel
            provider="claude"
            view={loginView(loginAttempt("claude", "succeeded", { renewal: { waitingForTurn: 0, reconnecting: 3, busyAtPromotion: 1, awaitingRetry: 1, credentialsReplaced: true } }))}
            now={LOGIN_NOW}
            onClose={noop}
          />
        </Card>
        {PROVIDER_IDS.map((provider) => (
          <Card key={`renewal-${provider}`} label={`CredentialRenewalBanner — ${provider}: reconnecting / failed (phase 2d)`}>
            <CredentialRenewalBanner record={{ provider, promotedAt: LOGIN_NOW, state: "reconnecting" }} />
            <CredentialRenewalBanner record={{ provider, promotedAt: LOGIN_NOW, state: "failed" }} />
          </Card>
        ))}
        <Card label="SignInPanel — already in progress elsewhere (second tab / CLI)">
          <SignInPanel provider="codex" view={loginView(loginAttempt("codex", "awaiting_user"), { existing: true })} now={LOGIN_NOW} onCancel={noop} onClose={noop} />
        </Card>
        {PROVIDER_IDS.flatMap((provider) =>
          LOGIN_FAILURE_REASONS.map((reason) => (
            <Card key={`${provider}-fail-${reason}`} label={`SignInPanel — ${provider} failed / ${reason}`}>
              <SignInPanel provider={provider} view={loginView(loginAttempt(provider, "failed", { failure: reason }))} now={LOGIN_NOW} onClose={noop} onStartAgain={noop} />
            </Card>
          )),
        )}
        {PLAN_CHECKS.map((check) => (
          <Card key={`plan-${check}`} label={`SignInPanel — Claude succeeded, plan ${check}`}>
            <SignInPanel
              provider="claude"
              view={loginView(
                loginAttempt("claude", "succeeded", {
                  result: {
                    account: { known: true, value: "owner@example.com" },
                    plan: check === "unknown" ? { known: false } : { known: true, value: check === "mismatch" ? "pro" : "max" },
                  },
                }),
              )}
              now={LOGIN_NOW}
              status={providerStatus({
                provider: "claude",
                verifiedBy: "login",
                plan: check === "unknown" ? { known: false } : { known: true, value: check === "mismatch" ? "pro" : "max" },
                planCheck: check,
                expectedPlan: check === "unset" ? null : "max",
              })}
              onClose={noop}
              onStartAgain={noop}
            />
          </Card>
        ))}
        <Card label="SignInPanel — Claude succeeded, ANTHROPIC_API_KEY overrides the sign-in">
          <SignInPanel
            provider="claude"
            view={loginView(loginAttempt("claude", "succeeded"))}
            now={LOGIN_NOW}
            status={providerStatus({ provider: "claude", planCheck: "unset", effectiveMethod: { method: "env_token", source: "environment", variable: "ANTHROPIC_API_KEY" } })}
            onClose={noop}
          />
        </Card>
        <Card label="SignInPanel — Codex succeeded, OPENAI_API_KEY also set (neutral)">
          <SignInPanel
            provider="codex"
            view={loginView(loginAttempt("codex", "succeeded"))}
            now={LOGIN_NOW}
            status={providerStatus({
              provider: "codex",
              planCheck: "unset",
              effectiveMethod: { method: "subscription", source: "sign_in", alsoSet: { source: "settings", variable: "OPENAI_API_KEY" } },
            })}
            onClose={noop}
          />
        </Card>
        <Card label="SignInPanel — no Aura token">
          <SignInPanel provider="claude" view={loginView(null, { notice: { kind: "unauthorized" } })} now={LOGIN_NOW} onClose={noop} />
        </Card>
        <Card label="SignInPanel — cooldown after a sign-in">
          <SignInPanel provider="codex" view={loginView(null, { notice: { kind: "cooldown", retryAfterMs: 20_000 } })} now={LOGIN_NOW} onClose={noop} onStartAgain={noop} />
        </Card>
        <Card label="SignInChip — running (window closed)">
          <SignInChip provider="codex" attempt={loginAttempt("codex", "awaiting_user")} onOpen={noop} onCancel={noop} />
        </Card>
        <Card label="SignInChip — finished">
          <SignInChip provider="claude" attempt={loginAttempt("claude", "succeeded")} onOpen={noop} onDismiss={noop} />
        </Card>
        {PROVIDER_IDS.flatMap((provider) =>
          (["restored", "retry_needed"] as const).map((recovery) => (
            <Card key={`${provider}-${recovery}`} label={`TurnFailureCard — ${provider} / ${recovery}${provider === "codex" ? " (observer)" : ""}`}>
              <TurnFailureCard
                failure={playgroundTurnFailure("auth_rejected", provider)}
                recovery={recovery}
                retry="ready"
                onRetry={noop}
                observer={provider === "codex"}
              />
            </Card>
          )),
        )}
        <Card label="TurnFailureCard — sign-in failure, observer of a pair (not yet restored)">
          <TurnFailureCard failure={playgroundTurnFailure("auth_rejected", "codex")} observer />
        </Card>
        <Card label="LlmAuthView — plan mismatch, ANTHROPIC_API_KEY overrides, Codex sign-in running">
          <LlmAuthView
            status={{
              tag: "ready",
              data: statusSnapshot(
                {
                  plan: { known: true, value: "pro" },
                  planCheck: "mismatch",
                  expectedPlan: "max",
                  effectiveMethod: { method: "env_token", source: "environment", variable: "ANTHROPIC_API_KEY" },
                },
                {
                  planCheck: "unknown",
                  expectedPlan: "plus",
                  effectiveMethod: { method: "subscription", source: "sign_in", alsoSet: { source: "settings", variable: "OPENAI_API_KEY" } },
                },
              ),
            }}
            doctor={{ tag: "ready", data: null }}
            now={LLM_AUTH_NOW}
            attempts={{ codex: loginAttempt("codex", "awaiting_user") }}
            onExpectedPlan={noop}
            onCheck={noop}
            onDoctor={noop}
          />
        </Card>
        <Card label="LlmAuthView — plan as expected, signed in by sign-in">
          <LlmAuthView
            status={{ tag: "ready", data: statusSnapshot({ planCheck: "match", expectedPlan: "max", verifiedBy: "login" }, { state: "not_signed_in", planCheck: "unset" }) }}
            doctor={{ tag: "ready", data: null }}
            now={LLM_AUTH_NOW}
            onExpectedPlan={noop}
          />
        </Card>
      </div>
    </Section>
  );
}
