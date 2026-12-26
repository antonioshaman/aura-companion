import { providerChanged } from "../home-provider.js";
import { Workspace } from "./LocalAI.js";
import { ImprovementRadar } from "./ImprovementRadar.js";
import { HOME_DRAFT, useDraftField, useDraftStore } from "../store/drafts.js";
import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { WorktreeIsolationChoice, type IsolationChoice } from "./home/WorktreeIsolationChoice.js";
import { useStore } from "../store.js";
import {
  api,
  createSessionStream,
  type ClaudeDiscoveredSession,
  type CompanionEnv,
  type CompanionSandbox,
  type GitRepoInfo,
  type GitBranchInfo,
  type BackendInfo,
  type ImagePullState,
  type LinearIssue,
} from "../api.js";
import { connectSession, createClientMessageId, waitForConnection, sendToSession } from "../ws.js";
import { disconnectSession } from "../ws.js";
import { generateUniqueSessionName } from "../utils/names.js";
import { getRecentDirs, addRecentDir } from "../utils/recent-dirs.js";
import { navigateToSession } from "../utils/routing.js";
import { getModelsForBackend, getModesForBackend, getDefaultMode, pickSessionDefaultModel } from "../utils/backends.js";
import { availableHeightAbove } from "../utils/dropdown-fit.js";
import { ModelListFallbackHint, useModelListAutoRefresh } from "./ModelListFallbackHint.js";
import type { ModelOption } from "../utils/backends.js";
import type { BackendType } from "../types.js";
import { EnvManager } from "./EnvManager.js";
import { FolderPicker } from "./FolderPicker.js";
import { readFileAsBase64, type ImageAttachment } from "../utils/image.js";
import { LinearSection } from "./home/LinearSection.js";
import { BranchPicker } from "./home/BranchPicker.js";
import { BackendAuthBadge } from "./home/BackendAuthBadge.js";
import { CouncilToggle, coerceCouncilPairing } from "./council/index.js";
import { MentionMenu } from "./MentionMenu.js";
import { useMentionMenu } from "../utils/use-mention-menu.js";
import type { SavedPrompt, IsolationPreview } from "../api.js";
import type { SdkSessionInfo } from "../types.js";

type ResumeCandidate = {
  resumeSessionId: string;
  sessionId: string;
  name?: string;
  slug?: string;
  model?: string;
  createdAt: number;
  cwd: string;
  gitBranch?: string;
  source: "companion" | "claude_disk";
};

type SessionLaunchOverride = {
  resumeSessionAt: string;
  forkSession: boolean;
  cwd?: string;
  branch?: string;
  useWorktree?: boolean;
  createBranch?: boolean;
};

const RECENT_SESSIONS_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const INITIAL_VISIBLE_SESSION_ROWS = 12;
const LOAD_MORE_SESSION_ROWS = 24;

function getResumeCandidateProject(cwd: string): string {
  return cwd.split("/").filter(Boolean).pop() || cwd;
}

function getResumeCandidateTitle(candidate: ResumeCandidate): string {
  return candidate.name?.trim()
    || candidate.slug?.trim()
    || getResumeCandidateProject(candidate.cwd);
}

function shortSessionId(sessionId: string): string {
  return sessionId.length > 8 ? sessionId.slice(0, 8) : sessionId;
}

function formatPathTail(path: string, segments = 2): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= segments) return path;
  return `.../${parts.slice(-segments).join("/")}`;
}

function formatTimeAgo(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "Unknown";
  const deltaMs = Date.now() - timestamp;
  if (deltaMs < 60_000) return "Just now";
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 8) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  return `${Math.max(1, months)}mo ago`;
}

export function HomePage() {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [text, setText] = useDraftField(HOME_DRAFT, "text");
  const [backend, setBackend] = useState<BackendType>(() =>
    (localStorage.getItem("cc-backend") as BackendType) || "claude",
  );
  const [localReviewers,setLocalReviewers] = useState<("codex"|"claude")[]>();
  const [localPair,setLocalPair] = useState<"codex"|"claude">();
  const [localOpen, setLocalOpen] = useState(() => localStorage.getItem("cc-home-local") === "true");
  const picker = useRef<HTMLDivElement>(null);
  const localButton = useRef<HTMLButtonElement>(null);
  const [backends, setBackends] = useState<BackendInfo[]>([]);
  // Seed from the SAME precedence switchBackend uses (saved preference >
  // safe dynamic default > static default). Previously the first render used
  // the static default and the saved preference only applied after toggling
  // the backend.
  const [model, setModel] = useState(() => {
    const initialBackend = (localStorage.getItem("cc-backend") as BackendType) || "claude";
    const snapshot = useStore.getState() as {
      dynamicBackendModels?: Partial<Record<BackendType, ModelOption[]>>;
      anthropicModel?: string | null;
    };
    return pickSessionDefaultModel(
      initialBackend,
      snapshot.dynamicBackendModels?.[initialBackend],
      initialBackend === "claude" ? snapshot.anthropicModel : null,
    );
  });
  // Set once the user explicitly picks a model, so a late-hydrating saved
  // preference never overrides a deliberate choice.
  const modelTouchedRef = useRef(false);
  const savedAnthropicModel = useStore((s) => s.anthropicModel);
  const [mode, setMode] = useState(() => getDefaultMode(
    (localStorage.getItem("cc-backend") as BackendType) || "claude",
  ));
  const [cwd, setCwd] = useDraftField(HOME_DRAFT, "cwd", getRecentDirs()[0] || "");
  const [images, setImages] = useDraftField(HOME_DRAFT, "images");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // PLAN-aura-dynamic-model-list Task 10: dynamic models lifted from
  // local React state to settings-slice. `dynamicModelsForBackend` reads
  // the slice's per-backend cache; `undefined` (idle / failed / no key)
  // → silent fallback to static `getModelsForBackend(backend)` below.
  const dynamicModelsForBackend = useStore((s) => s.dynamicBackendModels[backend]);
  const dynamicModelsStatus = useStore((s) => s.dynamicBackendModelsStatus[backend]);
  const loadBackendModels = useStore((s) => s.loadBackendModels);
  const [linearConfigured, setLinearConfigured] = useState(false);
  const [selectedLinearIssue, setSelectedLinearIssue] = useState<LinearIssue | null>(null);
  const [selectedLinearConnectionId, setSelectedLinearConnectionId] = useState<string | null>(null);
  const [showOnboardingTip, setShowOnboardingTip] = useState(() => {
    if (localStorage.getItem("cc-onboarding-dismissed") === "true") return false;
    // Auto-dismiss once the user has created enough sessions to demonstrate
    // they've onboarded. The counter is bumped on each successful session
    // create below.
    const created = Number(localStorage.getItem("cc-sessions-created") || "0");
    if (created >= 3) {
      localStorage.setItem("cc-onboarding-dismissed", "true");
      return false;
    }
    return true;
  });

  // Council Mode controls. New sessions are SOLO by default (aura-diet,
  // 2026-10: AuraBench measured the observer at +0pp for 2.4x cost, full
  // council at −6pp for 2.9x). The toggle starts from the server-side
  // `defaultSessionMode` setting (default "solo") — NOT from the last
  // choice, so turning council on for one risky change does not silently
  // make every later session a paid pair. The pairing stays sticky.
  const [councilEnabled, setCouncilEnabled] = useState<boolean>(false);
  // Set once the user flips the toggle, so a late settings response never
  // overrides an explicit choice.
  const councilTouchedRef = useRef(false);
  const [councilPairing, setCouncilPairing] = useState<"claude+claude" | "claude+codex">(
    () => (localStorage.getItem("cc-council-pairing") as "claude+claude" | "claude+codex") || "claude+claude",
  );
  const codexBackend = useMemo(
    () => backends.find((b) => b.id === "codex"),
    [backends],
  );
  const codexAvailable = codexBackend?.available ?? false;
  const codexObserverReviewAvailable = codexBackend?.councilObserverReviewAvailable ?? false;
  const codexObserverReviewReason = codexBackend?.councilObserverReviewReason
    ?? "Codex observer review capability is unavailable on this server.";

  // #11: derive the reason surfaced to CouncilToggle based on WHICH gate failed.
  // When the CLI itself is missing/unauthed (`!codexAvailable`), the user needs to
  // install or sign in — not read about observer review capability (the wrong problem).
  // When Codex is present but the review capability is off, use the capability reason.
  const codexUnavailableReason = !codexAvailable
    ? "Codex CLI not found or not authenticated on this server."
    : codexObserverReviewReason;

  // Mirrors CouncilToggle's own gate: mixed pairing is only valid when BOTH
  // Codex is installed AND its observer-review capability is available on this
  // server build.  Used to coerce a stale localStorage preference so that the
  // UI trigger and the POST body never carry an unsupported pairing.
  const mixedPairingAvailable = codexAvailable && codexObserverReviewAvailable;
  // Non-destructive: raw councilPairing in localStorage is preserved so the
  // preference reverts automatically if capability is restored on a later restart.
  const effectiveCouncilPairing = coerceCouncilPairing(councilPairing, mixedPairingAvailable);

  const MODELS = backend === "codex"
    ? (dynamicModelsForBackend ?? [])
    : (dynamicModelsForBackend ?? getModelsForBackend(backend));
  const MODES = getModesForBackend(backend);

  // Environment state
  const [envs, setEnvs] = useState<CompanionEnv[]>([]);
  const [selectedEnv, setSelectedEnv] = useState(() => localStorage.getItem("cc-selected-env") || "");
  const [showEnvDropdown, setShowEnvDropdown] = useState(false);
  const [showEnvManager, setShowEnvManager] = useState(false);

  // Sandbox state
  const [sandboxEnabled, setSandboxEnabled] = useState(() => localStorage.getItem("cc-sandbox-enabled") === "true");
  const [sandboxes, setSandboxes] = useState<CompanionSandbox[]>([]);
  const [selectedSandbox, setSelectedSandbox] = useState(() => localStorage.getItem("cc-selected-sandbox") || "");
  const [showSandboxDropdown, setShowSandboxDropdown] = useState(false);
  const sandboxDropdownRef = useRef<HTMLDivElement>(null);

  // Sandbox image readiness
  const [sandboxImageState, setSandboxImageState] = useState<ImagePullState | null>(null);
  const sandboxImagePollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Dropdown states
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  // Owner bug 2026-10-18: the capped, scrollable model list opens with its
  // scrollTop at 0, so a selected row near the bottom (e.g. Fable 5.1 in a
  // 14-row list) would be hidden until the user scrolls. Nudge it into view
  // once per open — never on every render, so it can't fight user scrolling.
  const [showModeDropdown, setShowModeDropdown] = useState(false);
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  // Repository to clone into `cwd` if that folder doesn't exist on the
  // server yet; set only by the folder picker's manual-path mode.
  const [repoUrl, setRepoUrl] = useState("");
  const [showBranchingControls, setShowBranchingControls] = useState(false);
  const [resumeSessionAt, setResumeSessionAt] = useState("");
  const [forkSession, setForkSession] = useState(true);
  const [resumeCandidates, setResumeCandidates] = useState<ResumeCandidate[]>([]);
  const [resumeCandidatesLoading, setResumeCandidatesLoading] = useState(false);
  const [resumeCandidatesError, setResumeCandidatesError] = useState("");
  const [showOlderResumeCandidates, setShowOlderResumeCandidates] = useState(false);
  const [visibleResumeCandidateRows, setVisibleResumeCandidateRows] = useState(INITIAL_VISIBLE_SESSION_ROWS);
  const [resumeSearchQuery, setResumeSearchQuery] = useState("");

  // Git branch state (owned here, driven by BranchPicker + LinearSection)
  const [gitRepoInfo, setGitRepoInfo] = useState<GitRepoInfo | null>(null);
  const [useWorktree, setUseWorktree] = useState(false);
  // Worktree isolation (default when another live session uses this tree)
  const [isolationPreview, setIsolationPreview] = useState<IsolationPreview | null>(null);
  const [isolationChoice, setIsolationChoice] = useState<IsolationChoice>("isolate");
  const [selectedBranch, setSelectedBranch] = useState("");
  const [isNewBranch, setIsNewBranch] = useState(false);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);

  // Branch freshness check state
  const [pullPrompt, setPullPrompt] = useState<{ behind: number; branchName: string } | null>(null);
  const [pulling, setPulling] = useState(false);
  const [pullError, setPullError] = useState("");

  const [caretPos, setCaretPos] = useState(0);
  const pendingSelectionRef = useRef<number | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  // The list opens upward, so its cap is the measured room above the trigger
  // (see `availableHeightAbove`) — a viewport-relative cap still clipped the
  // first rows on a short window. jsdom measures nothing → keep the CSS cap.
  const modelListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showModelDropdown) return;
    const list = modelListRef.current;
    const wrapper = modelDropdownRef.current;
    if (list && wrapper) {
      const cap = availableHeightAbove(wrapper);
      if (cap !== null) list.style.maxHeight = `${cap}px`;
    }
    list
      ?.querySelector<HTMLElement>('[data-selected="true"]')
      // jsdom doesn't implement scrollIntoView; production browsers always do.
      ?.scrollIntoView?.({ block: "nearest" });
  }, [showModelDropdown]);
  const modeDropdownRef = useRef<HTMLDivElement>(null);
  const envDropdownRef = useRef<HTMLDivElement>(null);

  const currentSessionId = useStore((s) => s.currentSessionId);

  // @ mention support for saved prompts
  const mention = useMentionMenu({
    text,
    caretPos,
    cwd: cwd || undefined,
  });

  // Restore cursor position after prompt insertion
  useEffect(() => {
    if (pendingSelectionRef.current === null || !textareaRef.current) return;
    const next = pendingSelectionRef.current;
    textareaRef.current.setSelectionRange(next, next);
    pendingSelectionRef.current = null;
  }, [text]);

  // Auto-focus textarea (desktop only — on mobile it triggers the keyboard immediately)
  useEffect(() => {
    const isDesktop = window.matchMedia("(min-width: 640px)").matches;
    if (isDesktop) {
      textareaRef.current?.focus();
    }
  }, []);

  // Load server home/cwd and available backends on mount
  useEffect(() => {
    api.getHome().then(({ home, cwd: serverCwd }) => {
      // A phone user can choose a folder before this request resolves.
      setCwd((current) => current || serverCwd || home);
    }).catch(() => {});
    api.listEnvs().then(setEnvs).catch(() => {});
    api.listSandboxes().then(setSandboxes).catch(() => {});
    api.getBackends().then(setBackends).catch(() => {});
    api.getSettings().then((s) => {
      setLinearConfigured(s.linearApiKeyConfigured);
      if (!councilTouchedRef.current) setCouncilEnabled(s.defaultSessionMode === "council");
    }).catch(() => {});
    // Legacy key: the toggle used to persist its last value here, which made
    // one opt-in sticky forever. Drop it so it can't resurface.
    localStorage.removeItem("cc-council-enabled");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Remember each backend while the home composer is mounted. Never infer
  // a compatible model from another provider or persist permission grants.
  const choices = useRef(new Map<BackendType, {model:string; mode:typeof mode; touched:boolean}>());
  const currentChoice = useRef({backend,model,mode,touched:modelTouchedRef.current});
  currentChoice.current = {backend,model,mode,touched:modelTouchedRef.current};
  function switchBackend(newBackend: BackendType) {
    const previous = currentChoice.current;
    choices.current.set(previous.backend, previous);
    const remembered = choices.current.get(newBackend);
    setBackend(newBackend);
    localStorage.setItem("cc-backend", newBackend);
    localStorage.setItem("cc-home-local", "false");
    // PLAN Task 10 + 9: pick the new-backend default from the dynamic
    // list when available (sliced by backend), static otherwise.
    //
    // Council Review 2026-06-04-0823 P1 #1: the sticky `anthropicModel`
    // preference (claude-side only — Codex has no analogous saved
    // preference today) is now read from settings-slice and passed as
    // the third arg. Preserves user choice across backend toggles — the
    // exact regression the PLAN watchpoint demanded a test for.
    const storeSnapshot = useStore.getState();
    const dynamicForNew = storeSnapshot.dynamicBackendModels[newBackend];
    const stickyForNew = newBackend === "claude" ? storeSnapshot.anthropicModel : null;
    const valid = remembered && (!dynamicForNew?.length || dynamicForNew.some(item => item.value === remembered.model));
    modelTouchedRef.current = !!valid && remembered.touched;
    setModel(valid ? remembered.model : pickSessionDefaultModel(newBackend, dynamicForNew, stickyForNew));
    setMode(remembered?.mode ?? getDefaultMode(newBackend));
    if (newBackend !== "claude") {
      setShowBranchingControls(false);
      setResumeCandidates([]);
      setResumeCandidatesError("");
      setResumeCandidatesLoading(false);
      setShowOlderResumeCandidates(false);
      setVisibleResumeCandidateRows(INITIAL_VISIBLE_SESSION_ROWS);
      setResumeSearchQuery("");
    }
  }

  // PLAN-aura-dynamic-model-list Task 10: trigger dynamic-model fetch
  // for the current backend. The slice action is idempotent — concurrent
  // mount calls (HomePage + CronManager + ModelSwitcher) collapse server-
  // side. The previous gate (`backend !== "codex"`) is dropped — Claude
  // now reaches the new server endpoint as well.
  useEffect(() => {
    void loadBackendModels(backend);
  }, [backend, loadBackendModels]);
  // A failed fetch is retried with backoff by the slice; on top of that,
  // coming back to the tab re-fetches while the list is still on fallback.
  useModelListAutoRefresh(backend);

  // Settings hydrate asynchronously: apply the saved Claude preference when it
  // arrives after mount, unless the user already chose a model here.
  useEffect(() => {
    if (backend !== "claude" || modelTouchedRef.current) return;
    if (typeof savedAnthropicModel === "string" && savedAnthropicModel.length > 0) {
      setModel(savedAnthropicModel);
    }
  }, [backend, savedAnthropicModel]);

  useEffect(() => {
    if (backend !== "codex" || modelTouchedRef.current) return;
    if (!dynamicModelsForBackend || dynamicModelsForBackend.length === 0) return;
    if (dynamicModelsForBackend.some((m) => m.value === model)) return;
    setModel(dynamicModelsForBackend[0]!.value);
  }, [backend, dynamicModelsForBackend, model]);

  // When sandbox is enabled, check aura-companion-sandbox:latest image status
  useEffect(() => {
    if (sandboxImagePollRef.current) {
      clearInterval(sandboxImagePollRef.current);
      sandboxImagePollRef.current = null;
    }
    setSandboxImageState(null);

    if (!sandboxEnabled) return;

    const effectiveImage = "aura-companion-sandbox:latest";

    const checkAndPull = () => {
      api.getImageStatus(effectiveImage).then((state) => {
        setSandboxImageState(state);
        if (state.status === "idle") {
          api.pullImage(effectiveImage).catch(() => {});
        }
        if (state.status === "ready" || state.status === "error") {
          if (sandboxImagePollRef.current) {
            clearInterval(sandboxImagePollRef.current);
            sandboxImagePollRef.current = null;
          }
        }
      }).catch(() => {});
    };

    checkAndPull();
    sandboxImagePollRef.current = setInterval(checkAndPull, 2000);

    return () => {
      if (sandboxImagePollRef.current) {
        clearInterval(sandboxImagePollRef.current);
        sandboxImagePollRef.current = null;
      }
    };
  }, [sandboxEnabled]);

  // Close dropdowns on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setShowModelDropdown(false);
      }
      if (modeDropdownRef.current && !modeDropdownRef.current.contains(e.target as Node)) {
        setShowModeDropdown(false);
      }
      if (envDropdownRef.current && !envDropdownRef.current.contains(e.target as Node)) {
        setShowEnvDropdown(false);
      }
      if (sandboxDropdownRef.current && !sandboxDropdownRef.current.contains(e.target as Node)) {
        setShowSandboxDropdown(false);
      }
    }
    document.addEventListener("pointerdown", handleClick);
    return () => document.removeEventListener("pointerdown", handleClick);
  }, []);

  // Detect git repo when cwd changes
  useEffect(() => {
    if (!cwd) {
      setGitRepoInfo(null);
      return;
    }
    api.getRepoInfo(cwd).then((info) => {
      setGitRepoInfo(info);
      setSelectedBranch(info.currentBranch);
      setIsNewBranch(false);
    }).catch(() => {
      setGitRepoInfo(null);
      setSelectedBranch("");
      setIsNewBranch(false);
    });
  }, [cwd]);

  // Ask the server whether a new session here would share a working tree
  // with another live session (Claude or Codex). Reset to the safe default
  // (isolate) whenever the folder changes.
  useEffect(() => {
    setIsolationChoice("isolate");
    if (!cwd || !gitRepoInfo) {
      setIsolationPreview(null);
      return;
    }
    let cancelled = false;
    api.getIsolationPreview(cwd)
      .then((p) => { if (!cancelled) setIsolationPreview(p); })
      .catch(() => { if (!cancelled) setIsolationPreview(null); });
    return () => { cancelled = true; };
  }, [cwd, gitRepoInfo]);

  // A saved preference no longer in the list is still what will launch, so
  // show it verbatim rather than mislabelling the button as MODELS[0].
  const selectedModel = MODELS.find((m) => m.value === model)
    || (model
      ? { value: model, label: model, icon: "" }
      : MODELS[0]);
  const selectedMode = MODES.find((m) => m.value === mode) || MODES[0];
  const logoSrc = backend === "codex" ? "/logo-codex.svg" : "/logo.svg";
  const dirLabel = cwd ? cwd.split("/").pop() || cwd : "Select folder";
  const trimmedResumeSessionAt = useMemo(() => resumeSessionAt.trim(), [resumeSessionAt]);
  const branchFromSessionEnabled = backend === "claude"
    && showBranchingControls
    && trimmedResumeSessionAt.length > 0;
  const recentResumeCandidates = useMemo(() => {
    const cutoff = Date.now() - RECENT_SESSIONS_WINDOW_MS;
    return resumeCandidates.filter((candidate) => candidate.createdAt >= cutoff);
  }, [resumeCandidates]);
  const activeResumeCandidates = useMemo(() => {
    if (showOlderResumeCandidates) return resumeCandidates;
    return recentResumeCandidates.length > 0 ? recentResumeCandidates : resumeCandidates;
  }, [showOlderResumeCandidates, recentResumeCandidates, resumeCandidates]);
  const normalizedResumeSearchQuery = useMemo(
    () => resumeSearchQuery.trim().toLowerCase(),
    [resumeSearchQuery],
  );
  const filteredActiveResumeCandidates = useMemo(() => {
    if (!normalizedResumeSearchQuery) return activeResumeCandidates;
    return activeResumeCandidates.filter((candidate) => {
      const title = getResumeCandidateTitle(candidate).toLowerCase();
      const project = getResumeCandidateProject(candidate.cwd).toLowerCase();
      const branch = (candidate.gitBranch || "").toLowerCase();
      const cwdText = candidate.cwd.toLowerCase();
      const sessionId = candidate.resumeSessionId.toLowerCase();
      return title.includes(normalizedResumeSearchQuery)
        || project.includes(normalizedResumeSearchQuery)
        || branch.includes(normalizedResumeSearchQuery)
        || cwdText.includes(normalizedResumeSearchQuery)
        || sessionId.includes(normalizedResumeSearchQuery);
    });
  }, [activeResumeCandidates, normalizedResumeSearchQuery]);
  const visibleResumeCandidates = useMemo(
    () => filteredActiveResumeCandidates.slice(0, visibleResumeCandidateRows),
    [filteredActiveResumeCandidates, visibleResumeCandidateRows],
  );
  const hasMoreResumeCandidates = visibleResumeCandidateRows < filteredActiveResumeCandidates.length;
  const hiddenOlderResumeCount = Math.max(0, resumeCandidates.length - recentResumeCandidates.length);
  const showingRecentOnly = !showOlderResumeCandidates && recentResumeCandidates.length > 0;

  const loadResumeCandidates = useCallback(async () => {
    if (backend !== "claude") return;
    setResumeCandidatesLoading(true);
    setResumeCandidatesError("");
    try {
      const [companionSessions, discovered] = await Promise.all([
        api.listSessions(),
        api.discoverClaudeSessions(400).then((result) => result.sessions),
      ]);

      const uniqueByResumeSession = new Map<string, ResumeCandidate>();
      const upsertCandidate = (candidate: ResumeCandidate) => {
        const prev = uniqueByResumeSession.get(candidate.resumeSessionId);
        if (!prev || candidate.createdAt > prev.createdAt) {
          uniqueByResumeSession.set(candidate.resumeSessionId, candidate);
        }
      };

      for (const session of companionSessions as SdkSessionInfo[]) {
        if (session.backendType === "codex") continue;
        if (!session.cliSessionId) continue;
        upsertCandidate({
          resumeSessionId: session.cliSessionId,
          sessionId: session.sessionId,
          name: session.name,
          model: session.model,
          createdAt: session.createdAt,
          cwd: session.cwd,
          gitBranch: session.gitBranch,
          source: "companion",
        });
      }

      for (const diskSession of discovered as ClaudeDiscoveredSession[]) {
        upsertCandidate({
          resumeSessionId: diskSession.sessionId,
          sessionId: diskSession.sessionId,
          slug: diskSession.slug,
          createdAt: diskSession.lastActivityAt,
          cwd: diskSession.cwd,
          gitBranch: diskSession.gitBranch,
          source: "claude_disk",
        });
      }

      const next = Array.from(uniqueByResumeSession.values())
        .sort((a, b) => {
          const aCwdMatch = cwd && a.cwd === cwd ? 0 : 1;
          const bCwdMatch = cwd && b.cwd === cwd ? 0 : 1;
          if (aCwdMatch !== bCwdMatch) return aCwdMatch - bCwdMatch;
          return b.createdAt - a.createdAt;
        });
      setResumeCandidates(next);
      setShowOlderResumeCandidates(false);
      setVisibleResumeCandidateRows(INITIAL_VISIBLE_SESSION_ROWS);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setResumeCandidatesError(msg || "Failed to load existing sessions");
      setResumeCandidates([]);
      setVisibleResumeCandidateRows(INITIAL_VISIBLE_SESSION_ROWS);
    } finally {
      setResumeCandidatesLoading(false);
    }
  }, [backend, cwd]);

  useEffect(() => {
    if (backend === "claude" && showBranchingControls) {
      void loadResumeCandidates();
    }
  }, [backend, showBranchingControls, loadResumeCandidates]);

  useEffect(() => {
    setVisibleResumeCandidateRows(INITIAL_VISIBLE_SESSION_ROWS);
  }, [normalizedResumeSearchQuery, showOlderResumeCandidates]);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    if (!files) return;
    const newImages: ImageAttachment[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) continue;
      const { base64, mediaType } = await readFileAsBase64(file);
      newImages.push({ name: file.name, base64, mediaType });
    }
    setImages((prev) => [...prev, ...newImages]);
    e.target.value = "";
  }

  function removeImage(index: number) {
    setImages((prev) => prev.filter((_, i) => i !== index));
  }

  async function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const newImages: ImageAttachment[] = [];
    for (const item of Array.from(items)) {
      if (!item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (!file) continue;
      const { base64, mediaType } = await readFileAsBase64(file);
      newImages.push({ name: `pasted-${Date.now()}.${file.type.split("/")[1]}`, base64, mediaType });
    }
    if (newImages.length > 0) {
      e.preventDefault();
      setImages((prev) => [...prev, ...newImages]);
    }
  }

  function handleInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setText(e.target.value);
    setCaretPos(e.target.selectionStart ?? e.target.value.length);
    const ta = e.target;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
  }

  function syncCaret() {
    if (!textareaRef.current) return;
    setCaretPos(textareaRef.current.selectionStart ?? 0);
  }

  function handleSelectPrompt(prompt: SavedPrompt) {
    const result = mention.selectPrompt(prompt);
    pendingSelectionRef.current = result.nextCursor;
    setText(result.nextText);
    mention.setMentionMenuOpen(false);
    setCaretPos(result.nextCursor);
    textareaRef.current?.focus();
    // Auto-resize textarea after prompt insertion
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 200) + "px";
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    // @ mention menu navigation
    if (mention.mentionMenuOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        mention.setMentionMenuOpen(false);
        return;
      }
    }
    if (mention.mentionMenuOpen && mention.filteredPrompts.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        mention.setMentionMenuIndex((i) => (i + 1) % mention.filteredPrompts.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        mention.setMentionMenuIndex((i) => (i - 1 + mention.filteredPrompts.length) % mention.filteredPrompts.length);
        return;
      }
      if ((e.key === "Tab" && !e.shiftKey) || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        handleSelectPrompt(mention.filteredPrompts[mention.mentionMenuIndex]);
        return;
      }
    }
    if (
      mention.mentionMenuOpen
      && mention.filteredPrompts.length === 0
      && ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey))
    ) {
      e.preventDefault();
      return;
    }

    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      const currentModes = getModesForBackend(backend);
      const currentIndex = currentModes.findIndex((m) => m.value === mode);
      const nextIndex = (currentIndex + 1) % currentModes.length;
      setMode(currentModes[nextIndex].value);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  function buildInitialMessage(msg: string): string {
    if (!selectedLinearIssue) return msg;
    const description = (selectedLinearIssue.description ?? "").trim();
    const context = [
      "Linear issue context:",
      `- Identifier: ${selectedLinearIssue.identifier}`,
      `- Title: ${selectedLinearIssue.title}`,
      selectedLinearIssue.stateName ? `- State: ${selectedLinearIssue.stateName}` : "",
      selectedLinearIssue.priorityLabel ? `- Priority: ${selectedLinearIssue.priorityLabel}` : "",
      selectedLinearIssue.teamName ? `- Team: ${selectedLinearIssue.teamName}` : "",
      `- URL: ${selectedLinearIssue.url}`,
      description ? `- Description:\n${description}` : "",
    ].filter(Boolean).join("\n");
    return `${context}\n\nUser request:\n${msg}`;
  }

  async function handleSend() {
    const msg = text.trim();
    if (!msg || sending) return;

    setSending(true);
    setError("");
    setPullError("");

    // Branch freshness check: warn if behind remote
    // Only offer pull when the effective branch is the currently checked-out branch,
    // since git pull operates on the checked-out branch
    if (gitRepoInfo) {
      const effectiveBranch = selectedBranch || gitRepoInfo.currentBranch;
      if (effectiveBranch && effectiveBranch === gitRepoInfo.currentBranch) {
        const branchInfo = branches.find(b => b.name === effectiveBranch && !b.isRemote);
        if (branchInfo && branchInfo.behind > 0) {
          setPullPrompt({ behind: branchInfo.behind, branchName: effectiveBranch });
          return; // Pause — user must choose pull/skip/cancel
        }
      }
    }

    await doCreateSession(msg);
  }

  async function doCreateSession(
    msg: string,
    launchOverride?: SessionLaunchOverride,
  ) {
    const store = useStore.getState();
    const launchHomeKey = store.homeResetKey;
    const submittedDraft = useDraftStore.getState().drafts[HOME_DRAFT];
    let createdSessionId: string | null = null;
    const ownsLaunchView = () => mountedRef.current && useStore.getState().homeResetKey === launchHomeKey;
    store.clearCreation();
    store.setSessionCreating(true, backend as "claude" | "codex");

    try {
      if (backend === "codex" && (!dynamicModelsForBackend || dynamicModelsForBackend.length === 0)) {
        throw new Error(
          dynamicModelsStatus === "pending"
            ? "Codex models are still loading. Wait for verification to finish and try again."
            : "No verified Codex models are available. Run codex once or refresh the account, then try again.",
        );
      }

      if (backend === "codex" && modelTouchedRef.current &&
          !dynamicModelsForBackend?.some(item => item.value === model)) {
        throw new Error("The selected Codex model is no longer available. Choose another model to continue.");
      }

      // Disconnect current session if any
      if (currentSessionId) {
        disconnectSession(currentSessionId);
      }

      const effectiveResumeSessionAt = launchOverride?.resumeSessionAt
        || (branchFromSessionEnabled ? trimmedResumeSessionAt : undefined);
      const effectiveForkSession = effectiveResumeSessionAt
        ? (launchOverride?.forkSession ?? (branchFromSessionEnabled ? forkSession : undefined))
        : undefined;
      const effectiveCwd = launchOverride?.cwd || cwd;
      const effectiveBranch = launchOverride?.branch !== undefined
        ? (launchOverride.branch.trim() || undefined)
        : (selectedBranch.trim() || undefined);
      const effectiveUseWorktree = launchOverride?.useWorktree !== undefined
        ? launchOverride.useWorktree
        : useWorktree;
      const effectiveCreateBranch = launchOverride?.createBranch !== undefined
        ? launchOverride.createBranch
        : Boolean(effectiveBranch && isNewBranch);
      const effectiveModel = backend === "codex"
        ? (dynamicModelsForBackend?.find((m) => m.value === model)?.value ?? dynamicModelsForBackend?.[0]?.value)
        : model;

      // Create session with progress streaming
      const result = await createSessionStream(
        {
          model: effectiveModel,
          permissionMode: mode,
          cwd: effectiveCwd || undefined,
          envSlug: selectedEnv || undefined,
          sandboxEnabled: sandboxEnabled ? true : undefined,
          sandboxSlug: sandboxEnabled && selectedSandbox ? selectedSandbox : undefined,
          branch: effectiveBranch,
          createBranch: effectiveCreateBranch ? true : undefined,
          useWorktree: effectiveUseWorktree ? true : undefined,
          repoUrl: !launchOverride?.cwd && repoUrl ? repoUrl : undefined,
          // Server default is `auto` (isolate only if another live session
          // uses this tree); the user can explicitly opt out.
          isolation: isolationChoice === "shared" ? "shared" : "auto",
          backend,
          codexInternetAccess: backend === "codex" ? true : undefined,
          resumeSessionAt: effectiveResumeSessionAt,
          forkSession: effectiveForkSession,
          linearConnectionId: selectedLinearIssue ? (selectedLinearConnectionId || undefined) : undefined,
          linearIssue: selectedLinearIssue ? {
            identifier: selectedLinearIssue.identifier,
            title: selectedLinearIssue.title,
            stateName: selectedLinearIssue.stateName,
            teamName: selectedLinearIssue.teamName,
            url: selectedLinearIssue.url,
          } : undefined,
          // Council Mode — the orchestrator half is always Claude, so council
          // is only valid from the Claude backend tab. The CouncilToggle is
          // hidden on non-Claude backends but `councilEnabled` persists, so we
          // MUST re-gate on `backend === "claude"` here: otherwise enabling
          // council on the Claude tab then switching to Codex would silently
          // spawn a pair instead of the requested mono Codex session.
          councilMode: backend === "claude" && councilEnabled ? "council" : undefined,
          // Hard-guard: always send the capability-coerced value, never the raw
          // localStorage pairing, so a stale "claude+codex" preference can never
          // create a broken pair when the capability is currently unavailable.
          councilPairing: backend === "claude" && councilEnabled ? effectiveCouncilPairing : undefined,
        },
        (progress) => {
          if (ownsLaunchView()) useStore.getState().addCreationProgress(progress);
        },
      );
      const sessionId = result.sessionId;
      createdSessionId = sessionId;

      // Seed sdk session metadata immediately so chat can render resume/fork context
      // before the sidebar poller refreshes /api/sessions.
      const sessionStore = useStore.getState();
      const existingSdkSessions = sessionStore.sdkSessions.filter((sdk) => sdk.sessionId !== sessionId);
      sessionStore.setSdkSessions([
        ...existingSdkSessions,
        {
          sessionId,
          state: result.state as "starting" | "connected" | "running" | "exited",
          cwd: result.cwd,
          createdAt: Date.now(),
          backendType: (result.backendType as BackendType | undefined) || backend,
          model: effectiveModel,
          permissionMode: mode,
          resumeSessionAt: effectiveResumeSessionAt,
          forkSession: effectiveResumeSessionAt ? effectiveForkSession === true : undefined,
        },
      ]);

      // Assign a random session name
      const existingNames = new Set(useStore.getState().sessionNames.values());
      const sessionName = generateUniqueSessionName(existingNames);
      useStore.getState().setSessionName(sessionId, sessionName);

      // Save cwd to recent dirs
      if (effectiveCwd) addRecentDir(effectiveCwd);
      // The clone (if any) happened; the folder exists now.
      setRepoUrl("");

      // Bump the onboarding session-create counter; the OnboardingTip
      // initializer auto-dismisses once this reaches 3.
      try {
        const prevCount = Number(localStorage.getItem("cc-sessions-created") || "0");
        localStorage.setItem("cc-sessions-created", String(prevCount + 1));
      } catch {
        // localStorage may be unavailable (private mode, disabled). Onboarding
        // auto-dismiss is best-effort — the explicit ✕ still works.
      }

      // Store the permission mode for this session
      useStore.getState().setPreviousPermissionMode(sessionId, mode);

      // Switch to session — use replace to avoid a back-button entry for the creation state
      // A slow old launch must not replace a form/session chosen since then.
      if (ownsLaunchView()) navigateToSession(sessionId, true);
      // connectSession called eagerly so waitForConnection below can resolve immediately;
      // the App.tsx hash-sync effect also calls it, but that runs after render (too late).
      connectSession(sessionId);

      // Wait for WebSocket connection
      await waitForConnection(sessionId);

      const trimmedMsg = msg.trim();
      if (trimmedMsg.length > 0) {
        const initialMessage = buildInitialMessage(trimmedMsg);
        const clientMsgId = createClientMessageId();

        // Send message
        sendToSession(sessionId, {
          type: "user_message",
          content: initialMessage,
          session_id: sessionId,
          images: images.length > 0 ? images.map((img) => ({ media_type: img.mediaType, data: img.base64 })) : undefined,
          client_msg_id: clientMsgId,
        });

        // Add user message to store
        useStore.getState().appendMessage(sessionId, {
          id: clientMsgId,
          role: "user",
          content: initialMessage,
          images: images.length > 0 ? images.map((img) => ({ media_type: img.mediaType, data: img.base64 })) : undefined,
          timestamp: Date.now(),
        });
      }

      // Auto-link Linear issue if one was selected
      if (selectedLinearIssue) {
        api.linkLinearIssue(sessionId, selectedLinearIssue, selectedLinearConnectionId || undefined)
          .then(() => useStore.getState().setLinkedLinearIssue(sessionId, selectedLinearIssue))
          .catch(() => { /* fire-and-forget: linking is best-effort */ });
        // Fire-and-forget: transition Linear issue to configured status
        api.transitionLinearIssue(selectedLinearIssue.id, selectedLinearConnectionId || undefined).catch(() => {
          /* fire-and-forget: status transition is best-effort */
        });
      }

      if (submittedDraft) useDraftStore.getState().clear(HOME_DRAFT, submittedDraft);

      // Clear progress on success
      if (useStore.getState().homeResetKey === launchHomeKey) useStore.getState().clearCreation();
    } catch (e: unknown) {
      const currentStore = useStore.getState();
      if (currentStore.homeResetKey !== launchHomeKey) return;
      if (!mountedRef.current && (createdSessionId === null || currentStore.currentSessionId !== createdSessionId)) {
        currentStore.clearCreation();
        return;
      }
      const errMsg = e instanceof Error ? e.message : String(e);
      setError(errMsg);
      // Set error in store so the overlay can display it; keep sessionCreating
      // true so the overlay stays visible — user dismisses via the overlay's cancel button
      useStore.getState().setCreationError(errMsg);
      setSending(false);
    }
  }

  async function handleOpenBranchedSession(candidate: ResumeCandidate, shouldFork: boolean) {
    if (sending) return;
    setSending(true);
    setError("");
    setPullError("");
    setCwd(candidate.cwd);
    setRepoUrl("");
    setUseWorktree(false);
    setIsNewBranch(false);
    setSelectedBranch(candidate.gitBranch || "");
    setResumeSessionAt(candidate.resumeSessionId);
    setForkSession(shouldFork);
    await doCreateSession("", {
      resumeSessionAt: candidate.resumeSessionId,
      forkSession: shouldFork,
      cwd: candidate.cwd,
      branch: candidate.gitBranch,
      useWorktree: false,
      createBranch: false,
    });
  }

  async function handlePullAndContinue() {
    if (!pullPrompt) return;
    setPulling(true);
    setPullError("");

    try {
      const pullCwd = cwd || gitRepoInfo?.repoRoot;
      if (!pullCwd) throw new Error("No working directory");

      const result = await api.gitPull(pullCwd);
      if (!result.success) {
        setPullError(result.output || "Pull failed");
        setPulling(false);
        setSending(false);
        return;
      }

      setPullPrompt(null);
      setPulling(false);
      await doCreateSession(text.trim());
    } catch (e: unknown) {
      setPullError(e instanceof Error ? e.message : String(e));
      setPulling(false);
    }
  }

  function handleSkipPull() {
    const msg = text.trim();
    setPullPrompt(null);
    setPullError("");
    doCreateSession(msg);
  }

  function handleCancelPull() {
    setPullPrompt(null);
    setPullError("");
    setSending(false);
  }

  const handleBranchChange = useCallback((branch: string, isNew: boolean) => {
    setSelectedBranch(branch);
    setIsNewBranch(isNew);
  }, []);

  const handleBranchFromIssue = useCallback((branch: string, isNew: boolean) => {
    setSelectedBranch(branch);
    setIsNewBranch(isNew);
  }, []);

  const handleBranchesLoaded = useCallback((loadedBranches: GitBranchInfo[]) => {
    setBranches(loadedBranches);
  }, []);

  const handleIssueSelect = useCallback((issue: LinearIssue | null) => {
    setSelectedLinearIssue(issue);
    if (!issue && gitRepoInfo) {
      // Revert branch to current when clearing Linear issue
      setSelectedBranch(gitRepoInfo.currentBranch);
      setIsNewBranch(false);
    }
  }, [gitRepoInfo]);

  useEffect(() => {
    let live = true;
    const onChoice = () => {
      const local = localStorage.getItem("cc-home-local") === "true";
      setLocalOpen(local);
      const choice = localStorage.getItem("cc-backend");
      if (!local && (choice === "codex" || choice === "claude")) switchBackend(choice);
      api.getBackends().then(items => { if (live) setBackends(items); }).catch(() => {});
    };
    window.addEventListener(providerChanged, onChoice);
    api.getLocalStatus?.()?.then(status => {
      if (live && status.enabled) setLocalReviewers(status.reviewers ?? []);
      const saved = localStorage.getItem("cc-home-local");
      if (live && status.enabled && (saved === "true" || (saved === null && !localStorage.getItem("cc-backend")))) {
        setLocalOpen(true);
      }
    }).catch(() => {});
    return () => { live = false; window.removeEventListener(providerChanged, onChoice); };
  }, []);

  // The rendered workspace determines selection. The last CLI is only a return preference.
  const active = localOpen ? "local" : backend;
  const providerPicker = (leaveLocal?: () => boolean) => (
    <div role="group" aria-label="Provider" className="flex flex-wrap justify-center gap-1 rounded-xl bg-cc-hover/50 p-1">
      {[...backends, { id: "local", name: "Local · Free", available: true }].map(item => {
        const chosen = item.id === active;
        return (
          <button key={item.id} type="button" aria-label={item.name} aria-pressed={chosen}
            ref={item.id === "local" ? localButton : undefined}
            disabled={!item.available}
            title={item.available ? item.name : `${item.name} CLI not found in PATH`}
            className={`min-h-11 rounded-lg px-2 sm:px-4 text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-focus disabled:opacity-50 ${chosen
              ? "bg-cc-card text-cc-fg font-semibold shadow-sm ring-1 ring-cc-fg/30"
              : "text-cc-muted hover:bg-cc-hover hover:text-cc-fg"}`}
            onClick={() => {
              if (chosen || (leaveLocal && !leaveLocal())) return;
              if (item.id === "local") {
                localStorage.setItem("cc-home-local", "true");
                setLocalOpen(true);
                requestAnimationFrame(() => localButton.current?.focus());
              } else {
                switchBackend(item.id as BackendType);
                if (leaveLocal) requestAnimationFrame(() => picker.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus());
              }
            }}>
            {chosen && <span aria-hidden="true" className="mr-1">✓</span>}{item.name}
          </button>
        );
      })}
    </div>
  );

  if (localOpen) return <Workspace inline cwd={cwd} initialReviewer={localPair}
    providerPicker={backends.some(item => item.available) ? providerPicker : undefined}
    dismiss={() => {
      setLocalPair(undefined);
      localStorage.setItem("cc-home-local", "false");
      setLocalOpen(false);
    }} />;

  const canSend = text.trim().length > 0 && !sending;

  return (
    <div className="flex-1 h-full flex flex-col items-center px-3 sm:px-6 pb-6 pb-safe overflow-y-auto overscroll-y-contain">
      {/* Fixed-height spacer — pushes content to ~20% from top, content grows downward only */}
      <div className="shrink-0 h-[12vh] sm:h-[18vh]" />
      <div className="w-full max-w-[720px]">
        {/* Logo + Title — minimal, centered */}
        <div className="flex flex-col items-center mb-6 sm:mb-10">
          <img src={logoSrc} alt="Aura Companion" className="w-10 h-10 sm:w-12 sm:h-12 mb-3" />
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-cc-fg">
            Aura Companion
          </h1>
        </div>

        <div ref={picker} className="mb-4 flex flex-col items-center gap-2">
          {providerPicker()}
          {backends.filter(item => item.available && item.id === backend).map(item => (
            <BackendAuthBadge key={item.id} backendName={item.name} authMethod={item.authMethod}
              authState={item.authState} onFix={() => { window.location.hash = "#/settings"; }} />
          ))}
        </div>

        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleFileSelect}
          className="hidden"
          aria-label="Attach images"
        />

        {/* Main input card — the hero element */}
        <div className="relative bg-cc-card border border-cc-border rounded-2xl shadow-sm">
          <MentionMenu
            open={mention.mentionMenuOpen}
            loading={mention.promptsLoading}
            prompts={mention.filteredPrompts}
            selectedIndex={mention.mentionMenuIndex}
            onSelect={handleSelectPrompt}
            menuRef={mention.mentionMenuRef}
            className="absolute left-2 right-2 bottom-full mb-1"
          />
          {/* Context badges (Linear issue, images) — inside card to avoid external shift */}
          {(selectedLinearIssue || images.length > 0) && (
            <div className="flex items-center gap-2 px-4 pt-3 flex-wrap">
              {selectedLinearIssue && (
                <div className="inline-flex max-w-full items-center gap-2 rounded-md border border-cc-border bg-cc-hover/60 px-2.5 py-1.5 text-[11px] text-cc-muted">
                  <span className="shrink-0">Linear</span>
                  <span className="font-mono-code shrink-0">{selectedLinearIssue.identifier}</span>
                  <span className="truncate">{selectedLinearIssue.title}</span>
                  <button
                    type="button"
                    onClick={() => handleIssueSelect(null)}
                    className="shrink-0 rounded px-1 text-cc-muted hover:text-cc-fg hover:bg-cc-active transition-colors cursor-pointer"
                    title="Remove Linear issue"
                  >
                    ×
                  </button>
                </div>
              )}
              {images.map((img, i) => (
                <div key={i} className="relative group">
                  <img
                    src={`data:${img.mediaType};base64,${img.base64}`}
                    alt={img.name}
                    className="w-10 h-10 rounded-lg object-cover border border-cc-border"
                  />
                  <button aria-label={`Remove ${img.name}`}
                    onClick={() => removeImage(i)}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-cc-error text-white flex items-center justify-center text-[10px] opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity cursor-pointer"
                  >
                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-2.5 h-2.5">
                      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={textareaRef}
            value={text}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            onClick={syncCaret}
            onKeyUp={syncCaret}
            onPaste={handlePaste}
            aria-label="Task description"
            placeholder="Fix a bug, build a feature, refactor code..."
            rows={3}
            className="w-full px-4 sm:px-5 pt-4 pb-2 text-[15px] sm:text-sm bg-transparent resize-none focus:outline-none text-cc-fg font-sans-ui placeholder:text-cc-muted/70 overflow-y-auto"
            style={{ minHeight: "80px", maxHeight: "200px" }}
          />

          {/* ── Toolbar: all controls in one bar ── */}
          <div className="flex items-center gap-1 px-2.5 sm:px-3 py-2 flex-wrap">
            {/* Model selector */}
            <div className="relative" ref={modelDropdownRef} data-testid="new-session-model-picker">
              <button
                onClick={() => {
                  if (backend === "codex" && MODELS.length === 0) return;
                  setShowModelDropdown(!showModelDropdown);
                }}
                aria-expanded={showModelDropdown}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] sm:text-xs rounded-lg transition-colors ${
                  backend === "codex" && MODELS.length === 0
                    ? "text-cc-muted/60 cursor-not-allowed"
                    : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
                }`}
              >
                <span>{selectedModel?.icon || ""}</span>
                <span>{selectedModel?.label || "No verified Codex models"}</span>
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-2.5 h-2.5 opacity-40">
                  <path d="M4 6l4 4 4-4" />
                </svg>
              </button>
              {showModelDropdown && (
                // Owner bug 2026-10-18: with 14 Claude models the un-capped list
                // grew taller than a short viewport and, opening upward, pushed
                // its first rows (Opus 5.5, Opus 5) above the screen edge where
                // nothing can scroll to them. Cap + scroll like ModelSwitcher,
                // and keep the cap below the viewport so no row is unreachable.
                <div
                  ref={modelListRef}
                  data-testid="new-session-model-list"
                  className="absolute left-0 bottom-full mb-1 w-48 bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-10 py-1 max-h-[24rem] overflow-y-auto"
                >
                  {MODELS.map((m) => {
                    // Same honesty as ModelSwitcher: retired/blocked (incl. the
                    // broken-model table) can't start a session; registry-unknown
                    // models carry a subtle "Untested" hint.
                    const unavailable = m.status === "retired" || m.status === "blocked";
                    const untested = m.untested === true && !unavailable;
                    const title = unavailable
                      ? m.replacement
                        ? `${m.label} is ${m.status} — use ${m.replacement} instead`
                        : `${m.label} is ${m.status} and can't be selected`
                      : untested
                        ? `${m.label} — no session has run on this model on this Aura install yet; it may fail on your plan`
                        : undefined;
                    return (
                      <button
                        key={m.value}
                        data-selected={m.value === model ? "true" : undefined}
                        disabled={unavailable}
                        title={title}
                        onClick={() => { modelTouchedRef.current = true; setModel(m.value); setShowModelDropdown(false); }}
                        className={`w-full px-3 py-2 text-xs text-left transition-colors flex items-center gap-2 ${
                          unavailable
                            ? "opacity-60 cursor-not-allowed text-cc-muted"
                            : `hover:bg-cc-hover cursor-pointer ${m.value === model ? "text-cc-primary font-medium" : "text-cc-fg"}`
                        }`}
                      >
                        <span>{m.icon}</span>
                        <span className="flex-1 truncate">{m.label}</span>
                        {untested && <span className="shrink-0 text-[10px] italic text-cc-muted">Untested</span>}
                        {unavailable && (
                          <span className="shrink-0 text-[10px] uppercase tracking-wide text-cc-muted">
                            {m.status === "retired" ? "Retired" : "Blocked"}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Mode dropdown */}
            <div className="relative" ref={modeDropdownRef}>
              <button
                onClick={() => setShowModeDropdown(!showModeDropdown)}
                aria-expanded={showModeDropdown}
                className="flex items-center gap-1 px-2 py-1 text-[11px] sm:text-xs text-cc-muted hover:text-cc-fg rounded-lg hover:bg-cc-hover transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3 h-3">
                  <path d="M2 4h12M2 8h8M2 12h10" strokeLinecap="round" />
                </svg>
                {selectedMode.label}
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-2.5 h-2.5 opacity-40">
                  <path d="M4 6l4 4 4-4" />
                </svg>
              </button>
              {showModeDropdown && (
                <div className="absolute left-0 bottom-full mb-1 w-40 bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-10 py-1 overflow-hidden">
                  {MODES.map((m) => (
                    <button
                      key={m.value}
                      onClick={() => { setMode(m.value); setShowModeDropdown(false); }}
                      className={`w-full px-3 py-2 text-xs text-left hover:bg-cc-hover transition-colors cursor-pointer ${
                        m.value === mode ? "text-cc-primary font-medium" : "text-cc-fg"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Separator dot */}
            <span className="w-0.5 h-0.5 rounded-full bg-cc-muted/30 mx-0.5 hidden sm:block" />

            {/* Folder selector */}
            <div>
              <button
                onClick={() => setShowFolderPicker(true)}
                className="flex items-center gap-1 px-2 py-1 text-[11px] sm:text-xs text-cc-muted hover:text-cc-fg rounded-lg hover:bg-cc-hover transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 opacity-50">
                  <path d="M1 3.5A1.5 1.5 0 012.5 2h3.379a1.5 1.5 0 011.06.44l.622.621a.5.5 0 00.353.146H13.5A1.5 1.5 0 0115 4.707V12.5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 011 12.5v-9z" />
                </svg>
                <span className="max-w-[80px] sm:max-w-[140px] truncate font-mono-code">{dirLabel}</span>
                {repoUrl && (
                  <span
                    className="px-1 rounded bg-cc-primary/10 text-cc-primary text-[10px]"
                    title={`Clones ${repoUrl} if the folder doesn't exist yet`}
                  >
                    clone
                  </span>
                )}
              </button>
              {showFolderPicker && (
                <FolderPicker
                  initialPath={cwd || ""}
                  onSelect={(path, opts) => { setCwd(path); setRepoUrl(opts?.repoUrl ?? ""); }}
                  onClose={() => setShowFolderPicker(false)}
                />
              )}
            </div>

            {/* Branch picker */}
            <BranchPicker
              cwd={cwd}
              gitRepoInfo={gitRepoInfo}
              selectedBranch={selectedBranch}
              isNewBranch={isNewBranch}
              useWorktree={useWorktree}
              onBranchChange={handleBranchChange}
              onWorktreeChange={setUseWorktree}
              onBranchesLoaded={handleBranchesLoaded}
            />

            {/* Separator dot */}
            <span className="w-0.5 h-0.5 rounded-full bg-cc-muted/30 mx-0.5 hidden sm:block" />

            {/* Environment selector */}
            <div className="relative" ref={envDropdownRef}>
              <button
                onClick={() => {
                  if (!showEnvDropdown) {
                    api.listEnvs().then(setEnvs).catch(() => {});
                  }
                  setShowEnvDropdown(!showEnvDropdown);
                }}
                aria-expanded={showEnvDropdown}
                className="flex items-center gap-1 px-2 py-1 text-[11px] sm:text-xs text-cc-muted hover:text-cc-fg rounded-lg hover:bg-cc-hover transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3 opacity-50">
                  <path d="M8 1a2 2 0 012 2v1h2a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2h2V3a2 2 0 012-2zm0 1.5a.5.5 0 00-.5.5v1h1V3a.5.5 0 00-.5-.5zM4 5.5a.5.5 0 00-.5.5v6a.5.5 0 00.5.5h8a.5.5 0 00.5-.5V6a.5.5 0 00-.5-.5H4z" />
                </svg>
                <span className="max-w-[80px] sm:max-w-[100px] truncate">
                  {selectedEnv ? envs.find((e) => e.slug === selectedEnv)?.name || "Env" : "No env"}
                </span>
              </button>
              {showEnvDropdown && (
                <div className="absolute left-0 bottom-full mb-1 w-56 bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-10 py-1 overflow-hidden">
                  <button
                    onClick={() => {
                      setSelectedEnv("");
                      localStorage.setItem("cc-selected-env", "");
                      setShowEnvDropdown(false);
                    }}
                    className={`w-full px-3 py-2 text-xs text-left hover:bg-cc-hover transition-colors cursor-pointer ${
                      !selectedEnv ? "text-cc-primary font-medium" : "text-cc-fg"
                    }`}
                  >
                    No environment
                  </button>
                  {envs.map((env) => (
                    <button
                      key={env.slug}
                      onClick={() => {
                        setSelectedEnv(env.slug);
                        localStorage.setItem("cc-selected-env", env.slug);
                        setShowEnvDropdown(false);
                      }}
                      className={`w-full px-3 py-2 text-xs text-left hover:bg-cc-hover transition-colors cursor-pointer flex items-center gap-1 ${
                        env.slug === selectedEnv ? "text-cc-primary font-medium" : "text-cc-fg"
                      }`}
                    >
                      <span className="truncate">{env.name}</span>
                      <span className="text-cc-muted ml-auto shrink-0">
                        {Object.keys(env.variables).length} var{Object.keys(env.variables).length !== 1 ? "s" : ""}
                      </span>
                    </button>
                  ))}
                  <div className="border-t border-cc-border mt-1 pt-1">
                    <button
                      onClick={() => {
                        setShowEnvManager(true);
                        setShowEnvDropdown(false);
                      }}
                      className="w-full px-3 py-2 text-xs text-left text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
                    >
                      Manage environments...
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Sandbox selector */}
            <div className="relative" ref={sandboxDropdownRef}>
              <button
                onClick={() => {
                  if (!showSandboxDropdown) {
                    api.listSandboxes().then(setSandboxes).catch(() => {});
                  }
                  setShowSandboxDropdown(!showSandboxDropdown);
                }}
                aria-expanded={showSandboxDropdown}
                className={`flex items-center gap-1 px-2 py-1 text-[11px] sm:text-xs rounded-lg transition-colors cursor-pointer ${
                  sandboxEnabled
                    ? "text-cc-primary bg-cc-primary/8 hover:bg-cc-primary/12"
                    : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
                }`}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3 h-3 opacity-60">
                  <rect x="2" y="4" width="12" height="10" rx="1.5" />
                  <path d="M5 4V2.5A1.5 1.5 0 016.5 1h3A1.5 1.5 0 0111 2.5V4" />
                </svg>
                <span className="max-w-[80px] sm:max-w-[100px] truncate">
                  {sandboxEnabled
                    ? (selectedSandbox ? sandboxes.find((s) => s.slug === selectedSandbox)?.name || "Sandbox" : "Sandbox")
                    : "Sandbox"}
                </span>
                {sandboxEnabled && sandboxImageState && sandboxImageState.status !== "idle" && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      sandboxImageState.status === "ready"
                        ? "bg-green-500"
                        : sandboxImageState.status === "pulling"
                          ? "bg-amber-500 animate-pulse"
                          : "bg-cc-error"
                    }`}
                    title={
                      sandboxImageState.status === "ready"
                        ? "Docker image ready"
                        : sandboxImageState.status === "pulling"
                          ? "Pulling Docker image..."
                          : `Image error: ${sandboxImageState.error || "unknown"}`
                    }
                  />
                )}
              </button>
              {showSandboxDropdown && (
                <div className="absolute left-0 bottom-full mb-1 w-56 bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-10 py-1 overflow-hidden">
                  <button
                    onClick={() => {
                      setSandboxEnabled(false);
                      localStorage.setItem("cc-sandbox-enabled", "false");
                      setShowSandboxDropdown(false);
                    }}
                    className={`w-full px-3 py-2 text-xs text-left hover:bg-cc-hover transition-colors cursor-pointer ${
                      !sandboxEnabled ? "text-cc-primary font-medium" : "text-cc-fg"
                    }`}
                  >
                    Off
                  </button>
                  <div className="border-t border-cc-border my-0.5" />
                  <button
                    onClick={() => {
                      setSandboxEnabled(true);
                      localStorage.setItem("cc-sandbox-enabled", "true");
                      setSelectedSandbox("");
                      localStorage.setItem("cc-selected-sandbox", "");
                      setShowSandboxDropdown(false);
                    }}
                    className={`w-full px-3 py-2 text-xs text-left hover:bg-cc-hover transition-colors cursor-pointer ${
                      sandboxEnabled && !selectedSandbox ? "text-cc-primary font-medium" : "text-cc-fg"
                    }`}
                  >
                    Default (aura-companion-sandbox:latest)
                  </button>
                  {sandboxes.map((sb) => (
                    <button
                      key={sb.slug}
                      onClick={() => {
                        setSandboxEnabled(true);
                        localStorage.setItem("cc-sandbox-enabled", "true");
                        setSelectedSandbox(sb.slug);
                        localStorage.setItem("cc-selected-sandbox", sb.slug);
                        setShowSandboxDropdown(false);
                      }}
                      className={`w-full px-3 py-2 text-xs text-left hover:bg-cc-hover transition-colors cursor-pointer flex items-center gap-1 ${
                        sandboxEnabled && sb.slug === selectedSandbox ? "text-cc-primary font-medium" : "text-cc-fg"
                      }`}
                    >
                      <span className="truncate">{sb.name}</span>
                    </button>
                  ))}
                  <div className="border-t border-cc-border mt-1 pt-1">
                    <a
                      href="#/sandboxes"
                      className="block w-full px-3 py-2 text-xs text-left text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
                      onClick={() => setShowSandboxDropdown(false)}
                    >
                      Manage sandboxes...
                    </a>
                  </div>
                </div>
              )}
            </div>

            {/* Spacer pushes action buttons to the right */}
            <div className="flex-1" />

            {/* Image upload */}
            <button
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center justify-center w-7 h-7 rounded-lg text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
              title="Upload image"
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3.5 h-3.5">
                <rect x="2" y="2" width="12" height="12" rx="2" />
                <circle cx="5.5" cy="5.5" r="1" fill="currentColor" stroke="none" />
                <path d="M2 11l3-3 2 2 3-4 4 5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            {/* Send button */}
            <button
              onClick={handleSend}
              disabled={!canSend}
              className={`flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-full transition-colors ${
                canSend
                  ? "bg-cc-primary hover:bg-cc-primary-hover text-white cursor-pointer"
                  : "bg-cc-hover text-cc-muted cursor-not-allowed"
              }`}
              title="Send message"
            >
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                <path d="M3 2l11 6-11 6V9.5l7-1.5-7-1.5V2z" />
              </svg>
            </button>
          </div>

          {backend === "codex" && MODELS.length === 0 && (
            <div className="px-4 pb-3 text-[11px] text-cc-muted">
              {dynamicModelsStatus === "pending"
                ? "Verifying launchable Codex models..."
                : "No verified Codex models are available yet. Run codex once or refresh the account, then try again."}
            </div>
          )}
          <ModelListFallbackHint backend={backend} className="px-4 pb-3" />
        </div>

        <ImprovementRadar backend={backend} onModelsRefreshed={() => loadBackendModels(backend)} />

        {/* ── Below-card controls ── */}
        <div className="mt-3 sm:mt-4 space-y-2">

          {/* Council Mode toggle — subordinate to the create button.
              Starts from Settings → "Default session mode" (solo unless
              changed); ON reveals a provider-pairing dropdown via
              height-transition. */}
          {!useWorktree && (
            <WorktreeIsolationChoice
              preview={isolationPreview}
              choice={isolationChoice}
              onChange={setIsolationChoice}
              disabledReason={
                backend === "claude" && councilEnabled
                  ? "Council pairs share one workspace by design; isolation is not applied to a pair."
                  : undefined
              }
            />
          )}

          {backend === "claude" && (
            <div className="max-w-md mx-auto">
              <CouncilToggle
                enabled={councilEnabled}
                pairing={effectiveCouncilPairing}
                localReviewers={localReviewers}
                onLocalPairing={reviewer => {
                  setCouncilEnabled(false);
                  setLocalPair(reviewer);
                  localStorage.setItem("cc-home-local","true");
                  setLocalOpen(true);
                }}
                onEnabledChange={(v) => {
                  councilTouchedRef.current = true;
                  setCouncilEnabled(v);
                }}
                onPairingChange={(p) => {
                  setCouncilPairing(p);
                  localStorage.setItem("cc-council-pairing", p);
                }}
                codexAvailable={codexAvailable}
                codexUnavailableReason={codexUnavailableReason}
                codexObserverReviewAvailable={codexObserverReviewAvailable}
              />
            </div>
          )}

          {/* ── Resume: Branch from session (Claude only) ── */}
          {backend === "claude" && (
            <div>
              <button
                type="button"
                onClick={() => setShowBranchingControls((v) => !v)}
                className={`mx-auto flex items-center gap-1.5 px-2 py-1 text-[11px] sm:text-xs rounded-md transition-colors cursor-pointer ${
                  showBranchingControls
                    ? "text-cc-primary"
                    : "text-cc-muted hover:text-cc-fg"
                }`}
                aria-expanded={showBranchingControls}
                aria-controls="branch-from-session-panel"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3.5 h-3.5 opacity-60">
                  <path d="M5 3.5a2 2 0 110 4 2 2 0 010-4zm6 5a2 2 0 110 4 2 2 0 010-4z" />
                  <path d="M7 5.5h2.5A1.5 1.5 0 0111 7v1" strokeLinecap="round" />
                </svg>
                Branch from session
                <svg
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  className={`w-3 h-3 opacity-40 transition-transform ${showBranchingControls ? "rotate-180" : ""}`}
                >
                  <path d="M4 6l4 4 4-4" />
                </svg>
              </button>

              {/* Accordion panel for branch-from-session */}
              <div
                className="accordion-panel"
                data-open={showBranchingControls ? "true" : "false"}
              >
                <div className="accordion-inner" inert={!showBranchingControls || undefined}>
                  <div
                    id="branch-from-session-panel"
                    className="mt-2 px-1 sm:px-2 py-2 space-y-2 rounded-xl border border-cc-border/20 bg-cc-card/30"
                  >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void loadResumeCandidates()}
                            disabled={resumeCandidatesLoading}
                            className="px-2 py-1 rounded-md text-[11px] bg-cc-hover text-cc-muted hover:text-cc-fg transition-colors disabled:opacity-60 cursor-pointer"
                          >
                            {resumeCandidatesLoading ? "Refreshing..." : "Refresh detected sessions"}
                          </button>
                          {resumeCandidates.length > 0 && (
                            <span className="text-[11px] text-cc-muted">
                              Showing {visibleResumeCandidates.length} of {filteredActiveResumeCandidates.length}{" "}
                              {normalizedResumeSearchQuery
                                ? "matching"
                                : (showingRecentOnly ? "recent" : "detected")} Claude session{filteredActiveResumeCandidates.length !== 1 ? "s" : ""}.
                            </span>
                          )}
                          {!showOlderResumeCandidates && hiddenOlderResumeCount > 0 && recentResumeCandidates.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setShowOlderResumeCandidates(true);
                                setVisibleResumeCandidateRows(INITIAL_VISIBLE_SESSION_ROWS);
                              }}
                              className="px-2 py-1 rounded-md text-[11px] bg-cc-hover text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
                            >
                              Include older ({hiddenOlderResumeCount})
                            </button>
                          )}
                          {showOlderResumeCandidates && recentResumeCandidates.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setShowOlderResumeCandidates(false);
                                setVisibleResumeCandidateRows(INITIAL_VISIBLE_SESSION_ROWS);
                              }}
                              className="px-2 py-1 rounded-md text-[11px] bg-cc-hover text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
                            >
                              Recent only
                            </button>
                          )}
                        </div>
                        <label className="block">
                          <span className="sr-only">Search sessions</span>
                          <div className="relative">
                            <svg
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              className="w-3.5 h-3.5 text-cc-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                            >
                              <circle cx="7" cy="7" r="4.25" />
                              <path d="M10.25 10.25L14 14" strokeLinecap="round" />
                            </svg>
                            <input
                              type="text"
                              value={resumeSearchQuery}
                              onChange={(e) => setResumeSearchQuery(e.target.value)}
                              placeholder="Search sessions, branch, folder, or ID"
                              className="w-full bg-cc-card border border-cc-border rounded-md pl-8 pr-2.5 py-1.5 text-xs text-cc-fg placeholder:text-cc-muted focus:outline-none focus:ring-1 focus:ring-cc-primary/40 focus:border-cc-primary/40"
                            />
                          </div>
                        </label>
                        <p className="text-[11px] text-cc-muted">
                          <span className="font-medium text-cc-fg">Fork</span> opens a new session that leaves the original untouched.
                          <span className="mx-1">•</span>
                          <span className="font-medium text-cc-fg">Continue</span> opens from the same linear thread.
                        </p>
                        {resumeCandidatesError && (
                          <p className="text-[11px] text-cc-error">{resumeCandidatesError}</p>
                        )}
                        {!resumeCandidatesLoading && !resumeCandidatesError && filteredActiveResumeCandidates.length === 0 && (
                          <p className="text-[11px] text-cc-muted">
                            {normalizedResumeSearchQuery
                              ? "No sessions match this search."
                              : "No Claude sessions detected yet."}
                          </p>
                        )}
                        {visibleResumeCandidates.length > 0 && (
                          <div className="rounded-md border border-cc-border overflow-hidden bg-cc-card/50">
                            <div className="hidden sm:grid sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_auto] px-2.5 py-1.5 border-b border-cc-border text-[10px] uppercase tracking-wider text-cc-muted">
                              <span>Session</span>
                              <span>Project</span>
                              <span>Branch</span>
                              <span>Last active</span>
                              <span className="text-right">Action</span>
                            </div>
                            <div className="divide-y divide-cc-border/50">
                              {visibleResumeCandidates.map((candidate) => {
                                const title = getResumeCandidateTitle(candidate);
                                const project = getResumeCandidateProject(candidate.cwd);
                                const sourceLabel = candidate.source === "companion" ? "Companion" : "Claude";
                                const selected = trimmedResumeSessionAt === candidate.resumeSessionId;
                                return (
                                  <div
                                    key={`${candidate.resumeSessionId}-row-${candidate.sessionId}`}
                                    className="px-2 py-2 sm:px-2.5 sm:py-2.5 grid grid-cols-1 gap-1.5 sm:gap-2 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_auto] sm:items-center"
                                  >
                                    <div className="min-w-0">
                                      <p className={`text-xs truncate ${selected ? "text-cc-primary font-medium" : "text-cc-fg"}`}>
                                        {title}
                                      </p>
                                      <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
                                        <span className="font-mono-code text-cc-muted">{shortSessionId(candidate.resumeSessionId)}</span>
                                        <span className="px-1 py-0.5 rounded bg-cc-hover text-cc-muted">{sourceLabel}</span>
                                      </div>
                                    </div>
                                    <div className="min-w-0 text-[11px] text-cc-muted sm:font-mono-code truncate" title={candidate.cwd}>
                                      <div className="truncate">{project}</div>
                                      <div className="mt-0.5 text-[10px] text-cc-muted/70 truncate" title={candidate.cwd}>
                                        {formatPathTail(candidate.cwd)}
                                      </div>
                                    </div>
                                    <div className="text-[11px] text-cc-muted sm:font-mono-code truncate">
                                      {candidate.gitBranch || "\u2014"}
                                    </div>
                                    <div className="text-[11px] text-cc-muted">
                                      {formatTimeAgo(candidate.createdAt)}
                                    </div>
                                    <div className="sm:text-right flex gap-1.5 sm:justify-end">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setResumeSessionAt(candidate.resumeSessionId);
                                          setForkSession(true);
                                          void handleOpenBranchedSession(candidate, true);
                                        }}
                                        aria-label={`Fork and open ${title}`}
                                        className={`px-2 py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                                          selected && forkSession
                                            ? "border-cc-primary/40 bg-cc-primary/10 text-cc-primary"
                                            : "border-cc-border bg-cc-card text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
                                        }`}
                                        title={`Fork and open now\n${candidate.cwd}${candidate.gitBranch ? ` (${candidate.gitBranch})` : ""}\n${candidate.resumeSessionId}`}
                                      >
                                        Fork
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setResumeSessionAt(candidate.resumeSessionId);
                                          setForkSession(false);
                                          void handleOpenBranchedSession(candidate, false);
                                        }}
                                        aria-label={`Continue and open ${title}`}
                                        className={`px-2 py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                                          selected && !forkSession
                                            ? "border-cc-primary/40 bg-cc-primary/10 text-cc-primary"
                                            : "border-cc-border bg-cc-card text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
                                        }`}
                                        title={`Continue and open now\n${candidate.resumeSessionId}`}
                                      >
                                        Continue
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                            {hasMoreResumeCandidates && (
                              <div className="px-2.5 py-2 border-t border-cc-border bg-cc-card/40">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVisibleResumeCandidateRows((count) =>
                                      Math.min(count + LOAD_MORE_SESSION_ROWS, filteredActiveResumeCandidates.length)
                                    )}
                                  className="px-2 py-1 rounded-md text-[11px] bg-cc-hover text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
                                >
                                  Load more ({filteredActiveResumeCandidates.length - visibleResumeCandidateRows} remaining)
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                        <p className="text-[11px] text-cc-muted">
                          Fork/Continue opens the session immediately, then you can type directly in chat.
                          Send from Home still starts a normal new session with your typed prompt.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
            )}



            {/* Onboarding tip — shown once for new users */}
            {showOnboardingTip && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-cc-primary/5 border border-cc-primary/10 text-[11px] text-cc-muted">
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5 text-cc-primary/60 shrink-0 mt-0.5">
                  <path d="M8 1.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM0 8a8 8 0 1116 0A8 8 0 010 8zm6.5-.25A.75.75 0 017.25 7h1a.75.75 0 01.75.75v2.75h.25a.75.75 0 010 1.5h-2a.75.75 0 010-1.5h.25v-2h-.25a.75.75 0 01-.75-.75zM8 6a1 1 0 110-2 1 1 0 010 2z" />
                </svg>
                <span className="flex-1">
                  The session options row above sets where your code lives, which model to use, and how the session runs.
                  {backend === "claude" && (
                    <>{" "}<strong className="text-cc-fg">Branch from session</strong> above lets you fork or continue a previous Claude session.</>
                  )}
                </span>
                <button
                  onClick={() => {
                    setShowOnboardingTip(false);
                    localStorage.setItem("cc-onboarding-dismissed", "true");
                  }}
                  className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
                  aria-label="Dismiss onboarding tip"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" className="w-3 h-3">
                    <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            )}

            <LinearSection
              cwd={cwd}
              gitRepoInfo={gitRepoInfo}
              linearConfigured={linearConfigured}
              selectedLinearIssue={selectedLinearIssue}
              onIssueSelect={handleIssueSelect}
              onBranchFromIssue={handleBranchFromIssue}
              onConnectionSelect={setSelectedLinearConnectionId}
            />
          </div>

        {/* Branch behind remote warning */}
        {pullPrompt && (
          <div className="mt-3 p-3 rounded-[10px] bg-amber-500/10 border border-amber-500/20">
            <div className="flex items-start gap-2.5">
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-4 h-4 text-amber-500 shrink-0 mt-0.5">
                <path d="M8.982 1.566a1.13 1.13 0 00-1.96 0L.165 13.233c-.457.778.091 1.767.98 1.767h13.713c.889 0 1.438-.99.98-1.767L8.982 1.566zM8 5c.535 0 .954.462.9.995l-.35 3.507a.552.552 0 01-1.1 0L7.1 5.995A.905.905 0 018 5zm.002 6a1 1 0 110 2 1 1 0 010-2z" />
              </svg>
              <div className="flex-1 min-w-0">
                <p className="text-xs text-cc-fg leading-snug">
                  <span className="font-mono-code font-medium">{pullPrompt.branchName}</span> is{" "}
                  <span className="font-semibold text-amber-500">{pullPrompt.behind} commit{pullPrompt.behind !== 1 ? "s" : ""} behind</span>{" "}
                  remote. Pull before starting?
                </p>
                {pullError && (
                  <div className="mt-2 px-2 py-1.5 rounded-md bg-cc-error/10 border border-cc-error/20 text-[11px] text-cc-error font-mono-code whitespace-pre-wrap">
                    {pullError}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 mt-2.5">
                  <button
                    onClick={handleCancelPull}
                    disabled={pulling}
                    className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-cc-hover text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSkipPull}
                    disabled={pulling}
                    className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-cc-hover text-cc-muted hover:text-cc-fg transition-colors cursor-pointer"
                  >
                    Continue anyway
                  </button>
                  <button
                    onClick={handlePullAndContinue}
                    disabled={pulling}
                    className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-cc-primary/15 text-cc-primary hover:bg-cc-primary/25 transition-colors cursor-pointer flex items-center gap-1.5"
                  >
                    {pulling ? (
                      <>
                        <span className="w-3 h-3 border-2 border-cc-primary/30 border-t-cc-primary rounded-full animate-spin" />
                        Pulling...
                      </>
                    ) : (
                      "Pull and continue"
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Error message */}
        {error && (
          <div className="mt-3 flex items-center gap-2 px-3 py-2 rounded-lg bg-cc-error/5 border border-cc-error/20">
            <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5 text-cc-error shrink-0">
              <path fillRule="evenodd" d="M8 15A7 7 0 108 1a7 7 0 000 14zm1-3a1 1 0 11-2 0 1 1 0 012 0zM7.5 5.5a.5.5 0 011 0v3a.5.5 0 01-1 0v-3z" clipRule="evenodd" />
            </svg>
            <p className="text-xs text-cc-error">{error}</p>
          </div>
        )}
      </div>

      {/* Environment manager modal */}
      {showEnvManager && (
        <EnvManager
          onClose={() => {
            setShowEnvManager(false);
            api.listEnvs().then(setEnvs).catch(() => {});
          }}
        />
      )}
    </div>
  );
}
