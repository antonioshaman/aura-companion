import { deriveObserverPanelState } from "../observer-panel-state.js";
import { useState, useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useStore } from "../store.js";
import { parseHash } from "../utils/routing.js";
import { AiValidationToggle } from "./AiValidationToggle.js";
import { ProviderBadges } from "./council/index.js";
import { ToolkitStatusPill } from "./ToolkitStatusPill.js";

import type { SdkSessionInfo } from "../types.js";

type WorkspaceTab = "chat" | "diff";

interface SessionActivityProps {
  state: string;
  tone?: "normal" | "busy" | "error" | "warning";
  tool?: string;
  backend?: SdkSessionInfo["backendType"];
  model?: string;
  plan?: boolean;
  group?: { pairing: string; status: string; review?: string };
  reviewer?: string;
  exposure?: SdkSessionInfo["skillExposure"];
}

// A fixed-height, scrollable line keeps the transcript stationary as the
// agent changes tools. Only state changes enter the live region.
export function SessionActivity({
  state, tone = "normal", tool, backend, model, plan, group, reviewer, exposure,
}: SessionActivityProps) {
  const marker = {
    normal: "bg-cc-success",
    busy: "bg-cc-primary",
    error: "bg-cc-error",
    warning: "bg-cc-warning",
  }[tone];
  return (
    <div
      role="group"
      aria-label="Session activity"
      tabIndex={0}
      className="flex h-8 items-center gap-3 overflow-x-auto whitespace-nowrap border-y border-cc-border bg-cc-sidebar px-3 sm:px-5 font-mono-code text-xs text-cc-fg [scrollbar-width:none] [&>*]:shrink-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-primary"
    >
      <span role="status" aria-atomic="true" className="inline-flex items-center gap-2 font-semibold">
        <span aria-hidden="true" className={`size-2 rounded-full ${marker}`} />
        {state}
      </span>
      <ToolkitStatusPill exposure={exposure} />
      {tool && <span className="border-l border-cc-border pl-3">Tool · {tool}</span>}
      {plan && <span>Plan mode</span>}
      {(backend === "codex" || backend === "claude") && <span>{backend === "codex" ? "Codex CLI" : "Claude Code CLI"}</span>}
      {model && <span className="max-w-[60vw] truncate border-l border-cc-border pl-3" title={model}><span className="sr-only">Model </span>{model}</span>}
      {group && (
        <>
          <span className="border-l border-cc-border pl-3">Council · {group.status}</span>
          <ProviderBadges pairing={group.pairing} size="compact" />
          <span>
            Reviewer · {reviewer || group.pairing.split("+")[1] || "unknown"}
            {group.review && ` · ${group.review}`}
          </span>
        </>
      )}
    </div>
  );
}

export function TopBar() {
  const hash = useSyncExternalStore(
    (cb) => {
      window.addEventListener("hashchange", cb);
      return () => window.removeEventListener("hashchange", cb);
    },
    () => window.location.hash,
  );
  const route = useMemo(() => parseHash(hash), [hash]);
  const isSessionView = route.page === "session" || route.page === "home";
  const currentSessionId = useStore((s) => s.currentSessionId);
  const status = useStore((s) => currentSessionId ? s.sessionStatus.get(currentSessionId) : null);
  const isConnected = useStore((s) => currentSessionId && s.cliConnected.get(currentSessionId));
  const isReconnecting = useStore((s) => currentSessionId && s.cliReconnecting.get(currentSessionId));
  const failed = useStore((s) => currentSessionId && s.cliFailures?.has(currentSessionId));
  const connection = useStore((s) => currentSessionId && s.connectionStatus?.get(currentSessionId));
  // Subscribe to the label only. Elapsed-time ticks should not repaint the header.
  const tool = useStore((s) => currentSessionId
    ? s.toolProgress?.get(currentSessionId)?.values().next().value?.toolName
    : undefined);
  const pendingPermissionsCount = useStore((s) =>
    currentSessionId ? (s.pendingPermissions.get(currentSessionId)?.size ?? 0) : 0,
  );
  const pendingCodexSwitch = useStore((s) =>
    currentSessionId ? s.pendingCodexModelSwitches.get(currentSessionId) : undefined,
  );
  const currentSession = useStore((s) =>
    currentSessionId ? s.sessions.get(currentSessionId) : undefined,
  );
  const sessionNames = useStore((s) => s.sessionNames);
  const sdkSessions = useStore((s) => s.sdkSessions);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const taskPanelOpen = useStore((s) => s.taskPanelOpen);
  const setTaskPanelOpen = useStore((s) => s.setTaskPanelOpen);
  const activeTab = useStore((s) => s.activeTab);
  const setActiveTab = useStore((s) => s.setActiveTab);
  const markChatTabReentry = useStore((s) => s.markChatTabReentry);
  const changedFilesCount = useStore((s) =>
    currentSessionId ? (s.gitChangedFilesCount.get(currentSessionId) ?? 0) : 0
  );
  const groupId = useStore((s) => currentSessionId && s.groupBySessionId.get(currentSessionId));
  const group = useStore((s) => groupId ? s.groups.get(groupId) : undefined);
  const findings = useStore((s) => groupId ? s.findings?.get(groupId) : undefined);
  const dismissedStopIds = useStore((s) => s.dismissedStopIds);
  // Use the observer panel's deadline even when its drawer is closed.
  const [, refreshClock] = useState(0);
  const observer = deriveObserverPanelState({ group, findings: findings ?? [], dismissedStopIds });
  const expiresAt = observer?.name === "reviewing" ? observer.expiresAt : undefined;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(() => refreshClock((n) => n + 1), Math.max(0, expiresAt - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const review = observer?.name === "reviewing-stalled" ? "stalled"
    : observer?.name === "blocker-found" ? "blocked"
    : observer?.name === "reviewing" ? "reviewing" : undefined;
  const reviewer = useStore((s) => group ? s.sessions.get(group.observerSessionId)?.model : undefined);
  const sdkSession = sdkSessions.find((s) => s.sessionId === currentSessionId);
  const sessionName = currentSessionId
    ? (sessionNames?.get(currentSessionId) ||
      sdkSession?.name ||
      `Session ${currentSessionId.slice(0, 8)}`)
    : null;
  const showWorkspaceControls = !!(currentSessionId && isSessionView);
  const showContextToggle = route.page === "session" && !!currentSessionId;
  const workspaceTabs: WorkspaceTab[] = ["chat", "diff"];
  // A failed CLI can coexist with a healthy WebSocket and stale tool progress.
  function activity(): Pick<SessionActivityProps, "state" | "tone" | "tool"> {
    if (failed) return { state: "CLI failed", tone: "error" };
    if (connection === "disconnected") return { state: "Disconnected", tone: "error" };
    if (pendingCodexSwitch) return { state: `Restarting to ${pendingCodexSwitch.requestedModel}`, tone: "warning" };
    if (isReconnecting) return { state: "Restarting", tone: "warning" };
    if (connection === "connecting") return { state: "Connecting", tone: "warning" };
    if (!isConnected) return { state: "CLI disconnected", tone: "error" };
    if (pendingPermissionsCount) return { state: "Waiting for approval", tone: "warning" };
    if (status === "compacting") return { state: "Compacting", tone: "busy" };
    if (status === "running") return { state: "Running", tone: "busy", tool };
    return { state: "Ready" };
  }

  const activateWorkspaceTab = (tab: WorkspaceTab) => {
    if (tab === "chat" && activeTab !== "chat" && currentSessionId) {
      markChatTabReentry(currentSessionId);
    }
    setActiveTab(tab);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "j") return;
      if (!showWorkspaceControls) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) {
        return;
      }
      event.preventDefault();
      const currentIndex = Math.max(0, workspaceTabs.indexOf(activeTab as WorkspaceTab));
      const direction = event.shiftKey ? -1 : 1;
      const nextIndex = (currentIndex + direction + workspaceTabs.length) % workspaceTabs.length;
      activateWorkspaceTab(workspaceTabs[nextIndex]);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showWorkspaceControls, workspaceTabs, activeTab, setActiveTab, markChatTabReentry, currentSessionId]);

  return (
    <header data-testid="topbar" className="relative min-w-0 shrink-0 bg-cc-bg">
      <div className="h-11 px-2 sm:px-4 flex items-center gap-1 min-w-0">
        <button
          onClick={() => setSidebarOpen(!sidebarOpen)}
          className={`flex items-center justify-center w-8 h-8 rounded-md transition-colors cursor-pointer shrink-0 ${
            sidebarOpen
              ? "text-cc-primary bg-cc-active"
              : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
          }`}
          aria-label="Toggle sidebar"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-[15px] h-[15px]">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 3h18v18H3V3z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 3v18" />
          </svg>
        </button>

        {showWorkspaceControls && (
          <div className="h-full flex-1 flex items-center justify-start gap-0.5 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <button
                onClick={() => activateWorkspaceTab("chat")}
                className={`h-full px-1.5 sm:px-3 text-[12px] font-medium transition-colors cursor-pointer flex items-center gap-1.5 border-b-[1.5px] shrink-0 focus-visible:-outline-offset-2 ${
                  activeTab === "chat"
                    ? "text-cc-fg border-cc-primary"
                    : "text-cc-muted hover:text-cc-fg border-transparent"
                }`}
                title={sessionName || "Session"}
                aria-label="Session tab"
                aria-pressed={activeTab === "chat"}
              >
                  Session
              </button>
              <button
                onClick={() => activateWorkspaceTab("diff")}
                className={`h-full px-1.5 sm:px-3 text-[12px] font-medium transition-colors cursor-pointer flex items-center gap-1.5 border-b-[1.5px] shrink-0 focus-visible:-outline-offset-2 ${
                  activeTab === "diff"
                    ? "text-cc-fg border-cc-primary"
                    : "text-cc-muted hover:text-cc-fg border-transparent"
                }`}
                aria-label="Diffs tab"
                aria-pressed={activeTab === "diff"}
              >
                Diffs
                {changedFilesCount > 0 && (
                  <span className="text-[9px] rounded-full min-w-[15px] h-[15px] px-1 flex items-center justify-center font-semibold leading-none bg-amber-100 text-amber-700 dark:bg-amber-900/60 dark:text-amber-300">
                    {changedFilesCount}
                  </span>
                )}
              </button>
          </div>
        )}

        {showWorkspaceControls && sessionName && (
          <span className="hidden md:block max-w-[40%] truncate px-3 text-sm font-medium text-cc-fg" title={sessionName}>
            {sessionName}
          </span>
        )}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {showWorkspaceControls && currentSessionId && (
            <AiValidationToggle sessionId={currentSessionId} />
          )}
          <ThemeToggle />
          {showContextToggle && (
            <button
              onClick={() => setTaskPanelOpen(!taskPanelOpen)}
              className={`flex items-center justify-center w-8 h-8 rounded-md transition-colors cursor-pointer ${
                taskPanelOpen
                  ? "text-cc-primary bg-cc-active"
                  : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
              }`}
              title="Toggle context panel"
              aria-label="Toggle context panel"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-[15px] h-[15px]">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 3h18v18H3V3z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 3v18" />
              </svg>
            </button>
          )}
        </div>
      </div>
      {showWorkspaceControls && (
        <SessionActivity
          key={currentSessionId}
          {...activity()}
          backend={sdkSession?.backendType}
          model={currentSession?.model || sdkSession?.model}
          plan={currentSession?.permissionMode === "plan"}
          exposure={sdkSession?.skillExposure}
          group={group && { pairing: group.pairing, status: group.status, review }}
          reviewer={reviewer}
        />
      )}
    </header>
  );
}

function ThemeToggle() {
  const darkMode = useStore((s) => s.darkMode);
  const toggle = useCallback(() => useStore.getState().toggleDarkMode(), []);

  return (
    <button
      onClick={toggle}
      className="flex items-center justify-center w-8 h-8 rounded-md text-cc-muted hover:text-cc-fg hover:bg-cc-hover transition-colors cursor-pointer"
      title={darkMode ? "Switch to light mode" : "Switch to dark mode"}
      aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
    >
      {darkMode ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-[15px] h-[15px]">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-[15px] h-[15px]">
          <path d="M21 12.79A9 9 0 1111.21 3a7 7 0 009.79 9.79z" />
        </svg>
      )}
    </button>
  );
}
