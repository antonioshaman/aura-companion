import { isAutoResumeBannerVisible } from "../../server/auto-resume-visibility.js";
import { useMemo, useState, useCallback, useRef, useEffect } from "react";
import { useStore } from "../store.js";
import { api } from "../api.js";
import { captureException } from "../analytics.js";
import { MessageFeed } from "./MessageFeed.js";
import { Composer } from "./Composer.js";
import { PermissionBanner } from "./PermissionBanner.js";
import { AiValidationBadge } from "./AiValidationBadge.js";
import { BlockerBanner } from "./council/index.js";
import { SectionErrorBoundary } from "./SectionErrorBoundary.js";
import { CliFailedBanner } from "./CliFailedBanner.js";
import { AutoResumeBanner } from "./AutoResumeBanner.js";
import { ModelFallbackNotice } from "./ModelFallbackNotice.js";
import { CredentialRenewalNotice } from "./llm-login/CredentialRenewalNotice.js";
import { ContextAdvisoryNotice } from "./ContextAdvisoryBanner.js";
import { ModelSubstitutionDialog } from "./ModelSubstitutionDialog.js";
import { ModelAvailabilityAnnouncer } from "./ModelAvailabilityAnnouncer.js";
import { navigateHome } from "../utils/routing.js";
import { findUnresolvedStops } from "../observer-panel-state.js";
import { getModelsForBackend } from "../utils/backends.js";
import { sendToSession } from "../ws.js";

export function ChatView({ sessionId }: { sessionId: string }) {
  const sessionPerms = useStore((s) => s.pendingPermissions.get(sessionId));
  const aiResolved = useStore((s) => s.aiResolvedPermissions.get(sessionId));
  const clearAiResolvedPermissions = useStore((s) => s.clearAiResolvedPermissions);
  const connStatus = useStore(
    (s) => s.connectionStatus.get(sessionId) ?? "disconnected"
  );
  const cliConnected = useStore((s) => s.cliConnected.get(sessionId) ?? false);
  const cliReconnecting = useStore(
    (s) => s.cliReconnecting.get(sessionId) ?? false
  );
  const setCliReconnecting = useStore((s) => s.setCliReconnecting);

  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Clear stale error when switching sessions or when CLI reconnects
  useEffect(() => {
    setReconnectError(null);
    clearTimeout(errorTimerRef.current);
  }, [sessionId, cliConnected]);

  // Clean up error auto-clear timer on unmount
  useEffect(() => () => clearTimeout(errorTimerRef.current), []);

  const handleReconnect = useCallback(async () => {
    setReconnectError(null);
    clearTimeout(errorTimerRef.current);
    setCliReconnecting(sessionId, true);
    try {
      await api.relaunchSession(sessionId);
    } catch (err) {
      captureException(err);
      setCliReconnecting(sessionId, false);
      const msg =
        err instanceof Error ? err.message : "Reconnection failed";
      setReconnectError(msg);
      errorTimerRef.current = setTimeout(() => setReconnectError(null), 4000);
    }
  }, [sessionId, setCliReconnecting]);

  // Usage-limit auto-resume: server publishes the pending one-shot resume on
  // session state (`auto_resume`); "Отменить" cancels it server-side, which
  // clears the field via session_update.
  const autoResume = useStore((s) => s.sessions.get(sessionId)?.auto_resume);
  const [cancellingAutoResume, setCancellingAutoResume] = useState(false);
  useEffect(() => setCancellingAutoResume(false), [sessionId, autoResume?.fireAt]);
  const handleCancelAutoResume = useCallback(async () => {
    setCancellingAutoResume(true);
    try {
      await api.cancelAutoResume(sessionId);
    } catch (err) {
      captureException(err);
      setCancellingAutoResume(false);
    }
  }, [sessionId]);

  const perms = useMemo(
    () => (sessionPerms ? Array.from(sessionPerms.values()) : []),
    [sessionPerms]
  );

  // Council Mode: the most recent unresolved STOP for this session's group
  // surfaces as a BlockerBanner in the same DOM slot as PermissionBanner.
  // Permission-first stacking (PLAN T15.3): if a permission is pending,
  // the blocker hides and waits its turn — observer findings are
  // important but never preempt a tool-call decision.
  const groupId = useStore((s) => s.groupBySessionId.get(sessionId));
  const findings = useStore((s) => (groupId ? s.findings.get(groupId) : undefined));
  const dismissedStopIds = useStore((s) => s.dismissedStopIds);
  const dismissStop = useStore((s) => s.dismissStop);
  const disputeStop = useStore((s) => s.disputeStop);
  const topBlocker = useMemo(() => {
    if (!findings || findings.length === 0) return null;
    const live = findUnresolvedStops(findings, dismissedStopIds);
    if (live.length === 0) return null;
    return live[live.length - 1] ?? null;
  }, [findings, dismissedStopIds]);

  // PLAN T12 (Phase G) - terminal CLI failure for this session.
  // Reading from cliFailures.get drives the priority chain below
  // (permission > cliFailed > blocker). When non-null, Composer
  // mirrors its draft text via composerTextRef so the "Start new
  // session with this draft" affordance carries the draft forward.
  const cliFailure = useStore((s) => s.cliFailures.get(sessionId));
  const setPendingDraftForNextSession = useStore((s) => s.setPendingDraftForNextSession);
  const newSession = useStore((s) => s.newSession);
  const composerTextRef = useRef<string>("");
  const handleComposerText = useCallback((text: string) => {
    composerTextRef.current = text;
  }, []);
  const handleCliFailedStartNew = useCallback(() => {
    const draft = composerTextRef.current.trim();
    setPendingDraftForNextSession(draft.length > 0 ? draft : null);
    navigateHome();
    newSession();
  }, [setPendingDraftForNextSession, newSession]);

  // A terminal cli_failed drains cliConnected to false (ws.ts atomic indicator
  // drain), so without the !cliFailure guard the transient yellow "CLI
  // disconnected / Reconnect" banner would render on top of the red terminal
  // CliFailedBanner — offering the exact futile Reconnect affordance the
  // cliFailed axis exists to suppress (cli-status-slice.ts:4-10). The two axes
  // are distinct (EC-44): cliConnected = transient transport, cliFailure =
  // terminal. Terminal wins.
  const showCliBanner =
    connStatus === "connected" && !cliConnected && !cliFailure;

  // Model Registry Task 9 — proactive-substitution surfaces. The server's
  // pre-send gate emits `model_substitution`; ws.ts records either a calm
  // dismissible notice (same-tier auto-swap) or a pending cross-tier proposal
  // (never silent). Resolve model ids → human labels via the same catalog the
  // ModelSwitcher reads (dynamic list, falling back to the static set).
  const crossTierSwitch = useStore((s) => s.pendingCrossTierSwitches.get(sessionId));
  const clearPendingCrossTierSwitch = useStore((s) => s.clearPendingCrossTierSwitch);
  const setPendingClaudeModelSwitch = useStore((s) => s.setPendingClaudeModelSwitch);
  const updateSession = useStore((s) => s.updateSession);
  const setSdkSessions = useStore((s) => s.setSdkSessions);
  const sdkSessions = useStore((s) => s.sdkSessions);
  const subSdkBackend = useStore((s) => s.sdkSessions.find((sdk) => sdk.sessionId === sessionId)?.backendType);
  const subRuntimeBackend = useStore((s) => s.sessions.get(sessionId)?.backend_type);
  const subBackendType = subSdkBackend ?? subRuntimeBackend ?? "claude";
  const subDynamicModels = useStore((s) => s.dynamicBackendModels[subBackendType]);
  const modelLabel = useCallback(
    (id: string): string => {
      const list = subDynamicModels ?? getModelsForBackend(subBackendType);
      return list.find((m) => m.value === id)?.label ?? id;
    },
    [subDynamicModels, subBackendType],
  );

  const handleCrossTierConfirm = useCallback(() => {
    if (!crossTierSwitch) return;
    const { replacement, previousModel } = crossTierSwitch;
    clearPendingCrossTierSwitch(sessionId);
    // Re-run the switch through the normal optimistic path toward the
    // replacement (now an explicit user choice). The server's gate re-resolves
    // `replacement` — which is usable — so exactly one frame crosses.
    setPendingClaudeModelSwitch(sessionId, replacement, previousModel);
    sendToSession(sessionId, { type: "set_model", model: replacement });
    updateSession(sessionId, { model: replacement });
    setSdkSessions(
      sdkSessions.map((sdk) =>
        sdk.sessionId === sessionId ? { ...sdk, model: replacement } : sdk,
      ),
    );
  }, [
    crossTierSwitch,
    sessionId,
    clearPendingCrossTierSwitch,
    setPendingClaudeModelSwitch,
    updateSession,
    setSdkSessions,
    sdkSessions,
  ]);

  const handleCrossTierCancel = useCallback(() => {
    clearPendingCrossTierSwitch(sessionId);
  }, [clearPendingCrossTierSwitch, sessionId]);

  // Council Mode: observer half has its permission-mode locked at spawn
  // (EC-1, applyCouncilObserverSpawnConfig). Mounting Composer under the
  // observer would expose a toggle that the server-side gate (ws-bridge)
  // rejects anyway — better not to render it. Strict equality so non-council
  // sessions (role === undefined) keep their Composer.
  const isObserver =
    useStore((s) => s.sessions.get(sessionId)?.sessionGroupRole) === "observer";

  return (
    <div data-testid="chatview" className="flex flex-col h-full min-h-0 min-w-0 bg-cc-bg">
      {/* CLI disconnected / reconnecting / error banner */}
      {showCliBanner && (
        <div role={reconnectError ? "alert" : "status"} className="px-3 py-2 bg-cc-warning/10 border-b border-cc-warning/20 flex flex-wrap items-center justify-center gap-2 [overflow-wrap:anywhere]">
          {reconnectError ? (
            <>
              <span className="text-xs text-cc-error font-medium">
                {reconnectError}
              </span>
              <button
                onClick={handleReconnect}
                className="text-xs font-medium px-3 py-1.5 rounded-md bg-cc-error/15 hover:bg-cc-error/25 text-cc-error transition-colors cursor-pointer"
              >
                Retry
              </button>
            </>
          ) : cliReconnecting ? (
            <>
              <span className="w-3 h-3 rounded-full border-2 border-cc-warning/30 border-t-cc-warning animate-spin" />
              <span className="text-xs text-cc-warning font-medium">
                Reconnecting&hellip;
              </span>
            </>
          ) : (
            <>
              <span className="text-xs text-cc-warning font-medium">
                CLI disconnected
              </span>
              <button
                onClick={handleReconnect}
                className="text-xs font-medium px-3 py-1.5 rounded-md bg-cc-warning/20 hover:bg-cc-warning/30 text-cc-warning transition-colors cursor-pointer"
              >
                Reconnect
              </button>
            </>
          )}
        </div>
      )}

      {/* WebSocket disconnected banner — suppressed on a terminal cli_failed:
          a dead session is not "reconnecting", and showing the spinner would
          re-introduce the recovery affordance the terminal banner suppresses. */}
      {connStatus === "disconnected" && !cliFailure && (
        <div className="px-3 py-2 bg-cc-warning/10 border-b border-cc-warning/20 flex items-center justify-center gap-2">
          <span className="w-3 h-3 rounded-full border-2 border-cc-warning/30 border-t-cc-warning animate-spin" />
          <span className="text-xs text-cc-warning font-medium">
            Reconnecting to session...
          </span>
        </div>
      )}

      {/* Model Registry Task 10 — sr-only polite live region announcing the
          reactive-revert and unavailable events (the substituted event is
          announced by the ModelFallbackBanner's own role="status"). */}
      <ModelAvailabilityAnnouncer sessionId={sessionId} />

      {/* Message feed */}
      <MessageFeed sessionId={sessionId} />

      {/* AI auto-resolved notification (most recent only) */}
      {aiResolved && aiResolved.length > 0 && (
        <div className="shrink-0 border-t border-cc-border bg-cc-card">
          <AiValidationBadge
            entry={aiResolved[aiResolved.length - 1]}
            onDismiss={() => clearAiResolvedPermissions(sessionId)}
          />
        </div>
      )}

      {/* Permission banners OR BlockerBanner — only one occupies this slot.
          Permission-first stacking (PLAN T15.3): tool-call decisions trump
          findings; the blocker waits in the Observer panel until permission
          is resolved. */}
      {/* PLAN T15.3 + Phase G priority chain:
          permission > cliFailed > blocker.
          Only one banner occupies this slot at a time. */}
      {perms.length > 0 ? (
        <div className="shrink-0 max-h-[60dvh] overflow-y-auto border-t border-cc-border bg-cc-card">
          {perms.map((p) => (
            <PermissionBanner key={p.request_id} permission={p} sessionId={sessionId} />
          ))}
        </div>
      ) : cliFailure ? (
        <div id={`cli-failed-banner-${sessionId}`} className="shrink-0 border-t border-cc-border bg-cc-card">
          <CliFailedBanner
            failure={cliFailure}
            onStartNewSession={handleCliFailedStartNew}
            onRelaunch={handleReconnect}
            relaunching={cliReconnecting}
            relaunchError={reconnectError}
          />
        </div>
      ) : topBlocker ? (
        <div className="shrink-0 border-t border-cc-border bg-cc-card">
          {/* Contain a render throw in the observer-driven blocker banner to
              this slot — a bad finding payload must not blank the whole app
              via the root AppErrorBoundary (RC-1 T13 / RC-5). */}
          <SectionErrorBoundary label="Blocker">
            <BlockerBanner finding={topBlocker} onDismiss={dismissStop} onDispute={disputeStop} />
          </SectionErrorBoundary>
        </div>
      ) : null}

      {/* Usage-limit auto-resume notice — additive info banner (own slot,
          like the model-fallback notice below): the session will continue by
          itself after the reset unless the user cancels. */}
      {autoResume && isAutoResumeBannerVisible(autoResume, Date.now()) && (
        <div className="shrink-0 border-t border-cc-border bg-cc-card">
          <AutoResumeBanner
            resetAt={autoResume.resetAt}
            fireAt={autoResume.fireAt}
            resetSource={autoResume.resetSource}
            paused={autoResume.paused === true}
            onCancel={handleCancelAutoResume}
            cancelling={cancellingAutoResume}
          />
        </div>
      )}

      {/* Model fallback notice (Task 9 + Task A.2) — one persistent banner for
          every "running on a different model than you chose" path: client
          gate/revert notices AND server-recorded fallbacks (spawn substitution,
          Codex rejection, chain fallback, silence rotation). Additive, NOT
          priority-gated like the slot above: infrastructure info, never a
          blocker, so it coexists with the chat. */}
      <ModelFallbackNotice sessionId={sessionId} />

      {/* LLM auth task 14: "Reconnecting with the new sign-in…" while the
          session moves to a renewed provider sign-in (server-held input). */}
      <CredentialRenewalNotice sessionId={sessionId} />

      {/* Context-overflow handoff (>= 5 MB transcript): one-click "Continue
          in a new session". Server-recorded on the session state, so it
          survives a reload; works even when the CLI no longer answers. */}
      <ContextAdvisoryNotice sessionId={sessionId} />

      {/* Composer — suppressed for the observer half of a Council pair.
          The toggle's set_permission_mode would be rejected server-side
          (ws-bridge observer-guard) and the observer has no user-driven
          chat input by design. */}
      {!isObserver && <Composer sessionId={sessionId} onTextChange={handleComposerText} />}

      {/* Model Registry Task 9 — cross-tier swap requires explicit consent. */}
      {crossTierSwitch && (
        <ModelSubstitutionDialog
          fromModel={modelLabel(crossTierSwitch.requested)}
          toModel={modelLabel(crossTierSwitch.replacement)}
          onConfirm={handleCrossTierConfirm}
          onCancel={handleCrossTierCancel}
        />
      )}
    </div>
  );
}
