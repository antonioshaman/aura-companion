import { IdePanel } from "./IdePanel.js";
import { permissionModeLabel } from "../utils/permission-mode-label.js";
import { useDraftField } from "../store/drafts.js";
import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { useStore } from "../store.js";
import { createClientMessageId, sendToSession } from "../ws.js";
import {
  detectInteractiveDiscoverySkill,
  pickRestoreMode,
} from "../utils/backends.js";
import { api, type SavedPrompt } from "../api.js";
import { ModelSwitcher } from "./ModelSwitcher.js";
import { MentionMenu } from "./MentionMenu.js";
import { CacheRewriteHint } from "./CacheRewriteHint.js";
import { useMentionMenu } from "../utils/use-mention-menu.js";

import { readFileAsBase64, type ImageAttachment } from "../utils/image.js";

/** Stable reference to avoid infinite re-renders in Zustand selectors. */
const emptyStringArray: string[] = [];

interface CommandItem {
  name: string;
  type: "command" | "skill" | "local";
}

/**
 * PLAN T12 (Phase G) optional callback — emits the composer text
 * whenever it changes. ChatView uses this to mirror the draft for
 * the "Start new session with this draft" affordance on the
 * `CliFailedBanner` (Friedman R4 + R5: input stays typeable, the
 * typed draft survives the navigation home -> new session flow).
 */
export interface ComposerProps {
  sessionId: string;
  onTextChange?: (text: string) => void;
}

export function Composer({ sessionId, onTextChange }: ComposerProps) {
  const [text, setText] = useDraftField(sessionId, "text");
  const [images, setImages] = useDraftField(sessionId, "images");
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [slashMenuIndex, setSlashMenuIndex] = useState(0);
  const [savePromptOpen, setSavePromptOpen] = useState(false);
  const [savePromptName, setSavePromptName] = useState("");
  const [savePromptScope, setSavePromptScope] = useState<"global" | "project">("global");
  const [savePromptError, setSavePromptError] = useState<string | null>(null);
  const [caretPos, setCaretPos] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pendingSelectionRef = useRef<number | null>(null);
  // React/UI finding #10 — subscribe to THIS session's connection boolean,
  // not the whole `cliConnected` Map. The Map identity changes on every
  // session's connect/disconnect, so the old whole-Map subscription re-rendered
  // every open Composer on unrelated sessions' state churn.
  const isConnected = useStore((s) => s.cliConnected.get(sessionId) ?? false);
  const sessionData = useStore((s) => s.sessions.get(sessionId));
  const consumePickupDraft = useStore((s) => s.consumePickupDraft);
  const cliReconnecting = useStore((s) => s.cliReconnecting.get(sessionId) ?? false);
  const pendingPermissionsCount = useStore((s) => s.pendingPermissions.get(sessionId)?.size ?? 0);
  const pendingCodexSwitch = useStore((s) => s.pendingCodexModelSwitches.get(sessionId));

  // Single-fire: if a pickup draft was queued for this session by the
  // Continue-in-new-session flow, install it as the initial composer text
  // and clear the store entry. Re-renders won't re-apply (consume is
  // atomic) and a remount on a different session won't carry it over.
  //
  // The server also holds the draft on the session state (`pickup_draft`,
  // replayed in session_init) so it survives a reload, a service-worker
  // update or another device — the in-memory copy alone was lost that way and
  // left a fresh Council pair idle. It is installed once per (session, draft)
  // and only into an empty composer, never over what the user typed.
  const serverPickupDraft = sessionData?.pickup_draft ?? null;
  const appliedPickupRef = useRef<string | null>(null);
  useEffect(() => {
    const draft = consumePickupDraft(sessionId) ?? serverPickupDraft;
    if (!draft) return;
    const key = `${sessionId}\u0000${draft}`;
    if (appliedPickupRef.current === key) return;
    appliedPickupRef.current = key;
    setText((current) => (current.trim() === "" ? draft : current));
  }, [sessionId, consumePickupDraft, serverPickupDraft]);

  // PLAN T12 (Phase G) - mirror the current text up to ChatView
  // so CliFailedBanner can carry it forward to a new session.
  // One-way data flow: parent reads via callback only.
  useEffect(() => {
    if (onTextChange) onTextChange(text);
  }, [text, onTextChange]);
  // Raw selector — return "" when the map entry is absent so pickRestoreMode
  // can detect the "no prior mode" case and apply the backend-aware default.
  // Previously this defaulted to "acceptEdits" (a Claude-shaped value) which
  // masked the Codex empty-previous case from the fallback logic at toggleMode.
  const previousMode = useStore((s) => s.previousPermissionMode.get(sessionId) ?? "");

  // PLAN T12 (Phase G) - terminal CLI failure for this session.
  // When present, the banner above owns recovery; Composer stays
  // typeable (Friedman R4) but submit is gated.
  // React/UI finding #10 — per-session boolean selector, not the whole Map.
  const cliFailed = useStore((s) => s.cliFailures.has(sessionId));
  const currentMode = sessionData?.permissionMode;
  const isPlan = currentMode === "plan";
  const isCodex = sessionData?.backend_type === "codex";
  const modeView = permissionModeLabel(isCodex ? "codex" : "claude", currentMode);

  // Derived (ephemeral, NOT stored): which discovery-skill the user is
  // currently typing, if any. Drives BOTH the refuse-affordance render
  // AND the handleSend early-return — single source of truth.
  const matchedDiscoverySkill = detectInteractiveDiscoverySkill(text);
  const refuseDispatch = isPlan && matchedDiscoverySkill !== null;

  const mention = useMentionMenu({
    text,
    caretPos,
    cwd: sessionData?.cwd,
    enabled: !slashMenuOpen,
  });

  const [ideSession, setIdeSession] = useState<string>();
  useEffect(() => setIdeSession(undefined), [sessionId]);

  // Build command list from session data
  const allCommands = useMemo<CommandItem[]>(() => {
    const cmds: CommandItem[] = [];
    if (sessionData?.slash_commands) {
      for (const cmd of sessionData.slash_commands) {
        cmds.push({ name: cmd, type: "command" });
      }
    }
    if (sessionData?.skills) {
      for (const skill of sessionData.skills) {
        cmds.push({ name: skill, type: "skill" });
      }
    }
    const items = cmds.filter(item => item.name !== "ide");
    items.push({ name: "ide", type: "local" });
    return items;
  }, [sessionData?.slash_commands, sessionData?.skills]);

  // Filter commands based on what the user typed after /
  const filteredCommands = useMemo(() => {
    if (!slashMenuOpen) return [];
    // Extract the slash query: text starts with / and we match the part after /
    const match = text.match(/^\/(\S*)$/);
    if (!match) return [];
    const query = match[1].toLowerCase();
    if (query === "") return allCommands;
    if (query === "ide") return allCommands.filter(cmd => cmd.type === "local");
    return allCommands.filter((cmd) => cmd.name.toLowerCase().includes(query));
  }, [text, slashMenuOpen, allCommands]);

  // Open/close slash menu based on text
  useEffect(() => {
    const shouldOpen = text.startsWith("/") && /^\/\S*$/.test(text) && allCommands.length > 0;
    if (shouldOpen && !slashMenuOpen) {
      setSlashMenuOpen(true);
      setSlashMenuIndex(0);
    } else if (!shouldOpen && slashMenuOpen) {
      setSlashMenuOpen(false);
    }
  }, [text, allCommands.length, slashMenuOpen]);

  // Keep slash menu selected index in bounds
  useEffect(() => {
    if (slashMenuIndex >= filteredCommands.length) {
      setSlashMenuIndex(Math.max(0, filteredCommands.length - 1));
    }
  }, [filteredCommands.length, slashMenuIndex]);

  // Scroll slash menu selected item into view
  useEffect(() => {
    if (!menuRef.current || !slashMenuOpen) return;
    const items = menuRef.current.querySelectorAll("[data-cmd-index]");
    const selected = items[slashMenuIndex];
    if (selected) {
      selected.scrollIntoView({ block: "nearest" });
    }
  }, [slashMenuIndex, slashMenuOpen]);

  useEffect(() => {
    if (pendingSelectionRef.current === null || !textareaRef.current) return;
    const next = pendingSelectionRef.current;
    textareaRef.current.setSelectionRange(next, next);
    pendingSelectionRef.current = null;
  }, [text]);

  const selectCommand = useCallback((cmd: CommandItem) => {
    if (cmd.name === "ide") {
      setIdeSession(sessionId);
      setText("");
    } else setText(`/${cmd.name} `);
    setSlashMenuOpen(false);
    textareaRef.current?.focus();
  }, [sessionId, setText]);

  const selectPrompt = useCallback((prompt: SavedPrompt) => {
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
  }, [mention]);

  function handleSend() {
    const msg = text.trim();
    if (msg === "/ide") {
      selectCommand({ name: "ide", type: "local" });
      return;
    }
    if (!msg || !isConnected) return;
    // PLAN T12 (Phase G) Friedman R4 - terminal-failure gate.
    // Banner owns the recovery affordance; Composer must never
    // produce a user_message that a dead subprocess can never
    // receive. Tests assert this branch against aria-disabled.
    if (cliFailed) return;
    // Refuse-and-affordance: plan-mode collides with interactive-discovery
    // skills that wait on typed user input. The affordance is rendered
    // above the textarea on every keystroke that matches; this early-return
    // is the second half of the same gate, branching off the same derived
    // value so the two cannot drift. Send remains enabled so the click
    // still surfaces the explanation (Friedman P5).
    if (refuseDispatch) return;
    const clientMsgId = createClientMessageId();

    sendToSession(sessionId, {
      type: "user_message",
      content: msg,
      session_id: sessionId,
      images: images.length > 0 ? images.map((img) => ({ media_type: img.mediaType, data: img.base64 })) : undefined,
      client_msg_id: clientMsgId,
    });

    useStore.getState().appendMessage(sessionId, {
      id: clientMsgId,
      role: "user",
      content: msg,
      images: images.length > 0 ? images.map((img) => ({ media_type: img.mediaType, data: img.base64 })) : undefined,
      timestamp: Date.now(),
    });

    setText("");
    setImages([]);
    setSlashMenuOpen(false);
    mention.setMentionMenuOpen(false);

    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    textareaRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    // Enter confirms an IME candidate. WebKit may clear isComposing before keydown.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Slash menu navigation
    if (slashMenuOpen && filteredCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashMenuIndex((i) => (i + 1) % filteredCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashMenuIndex((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
        return;
      }
      if (e.key === "Tab" && !e.shiftKey) {
        e.preventDefault();
        selectCommand(filteredCommands[slashMenuIndex]);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        selectCommand(filteredCommands[slashMenuIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashMenuOpen(false);
        return;
      }
    }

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
        selectPrompt(mention.filteredPrompts[mention.mentionMenuIndex]);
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
      toggleMode();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // A touch-only device has no reliable Shift key. Preserve menu selection
      // above and explicit Ctrl/Cmd+Enter for attached keyboards.
      if (!e.metaKey && !e.ctrlKey
        && window.matchMedia?.("(pointer: coarse) and (hover: none)").matches
        && !window.matchMedia("(any-pointer: fine)").matches) return;
      e.preventDefault();
      handleSend();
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

  function handleInterrupt() {
    sendToSession(sessionId, { type: "interrupt" });
  }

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

  function toggleMode() {
    if (!isConnected || !currentMode) return;
    const store = useStore.getState();
    if (!isPlan) {
      store.setPreviousPermissionMode(sessionId, currentMode);
      sendToSession(sessionId, { type: "set_permission_mode", mode: "plan" });
      store.updateSession(sessionId, { permissionMode: "plan" });
    } else {
      const restoreMode = pickRestoreMode(previousMode, isCodex);
      // Codex empty-previous fallback fired — silent privilege upgrade canary.
      // Server cannot reliably distinguish user-explicit `default` from
      // auto-fallback, so this WARN stays client-side. Server-side
      // `composer.permission-mode.toggled` (ws-bridge) gives the
      // observable transition; this WARN gives the client-side intent.
      if (previousMode === "" && isCodex) {
        console.warn("composer.toggle.codex-fallback-default", {
          event: "composer.toggle.codex-fallback-default",
          sessionId,
          previousMode: null,
          chosenMode: "default",
          backend: "codex",
        });
      }
      sendToSession(sessionId, { type: "set_permission_mode", mode: restoreMode });
      store.updateSession(sessionId, { permissionMode: restoreMode });
    }
  }

  async function handleCreatePrompt() {
    const content = text.trim();
    const name = savePromptName.trim();
    if (!content || !name) return;
    if (savePromptScope === "project" && !sessionData?.cwd) {
      setSavePromptError("No project folder available for this session");
      return;
    }
    const payload: { name: string; content: string; scope: "global" | "project"; projectPaths?: string[] } = {
      name,
      content,
      scope: savePromptScope,
    };
    if (savePromptScope === "project") {
      payload.projectPaths = [sessionData!.cwd!];
    }
    try {
      await api.createPrompt(payload);
      await mention.refreshPrompts();
      setSavePromptOpen(false);
      setSavePromptName("");
      setSavePromptScope("global");
      setSavePromptError(null);
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "Could not save prompt.";
      setSavePromptError(message);
    }
  }

  const promptSuggestionsRaw = useStore((s) => s.promptSuggestions.get(sessionId));
  const promptSuggestions = promptSuggestionsRaw ?? emptyStringArray;
  const clearPromptSuggestions = useStore((s) => s.clearPromptSuggestions);

  const sessionStatus = useStore((s) => s.sessionStatus);
  const isRunning = sessionStatus.get(sessionId) === "running";
  const canSend = text.trim().length > 0 && isConnected;
  const showStateHint = Boolean(pendingCodexSwitch)
    || cliReconnecting
    || isPlan
    || pendingPermissionsCount > 0;

  return (
    <div className="shrink-0 px-0 sm:px-6 pt-0 sm:pt-3 pb-5 sm:pb-4 bg-cc-input-bg sm:bg-transparent">
      <div className="@container max-w-3xl mx-auto">
        {ideSession === sessionId && (
          <IdePanel key={sessionId} sessionId={sessionId} connected={isConnected} codex={isCodex}
            onClose={() => { setIdeSession(undefined); textareaRef.current?.focus(); }} />
        )}
        {/* Image thumbnails */}
        {images.length > 0 && (
          <div className="flex items-center gap-2 mb-2 px-3 sm:px-0 flex-wrap">
            {images.map((img, i) => (
              <div key={i} className="relative group">
                <img
                  src={`data:${img.mediaType};base64,${img.base64}`}
                  alt={img.name}
                  className="w-12 h-12 rounded-lg object-cover border border-cc-border"
                />
                <button
                  onClick={() => removeImage(i)}
                  aria-label="Remove image"
                  className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-cc-error text-white flex items-center justify-center text-[10px] opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity cursor-pointer"
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" className="w-2.5 h-2.5">
                    <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}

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

        {/* W7(b) prompt-cache hint — only while composing, never blocks send */}
        {text.trim().length > 0 && !isRunning && (
          <CacheRewriteHint sessionId={sessionId} reason="idle" className="px-3 sm:px-4 pb-1.5" />
        )}

        {/* Prompt suggestion chips */}
        {promptSuggestions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-2 sm:px-4 pb-2">
            {promptSuggestions.map((suggestion, i) => (
              <button
                key={i}
                onClick={() => {
                  if (!isConnected || isRunning) return;
                  const clientMsgId = createClientMessageId();
                  sendToSession(sessionId, {
                    type: "user_message",
                    content: suggestion,
                    session_id: sessionId,
                    client_msg_id: clientMsgId,
                  });
                  useStore.getState().appendMessage(sessionId, {
                    id: clientMsgId,
                    role: "user",
                    content: suggestion,
                    timestamp: Date.now(),
                  });
                  clearPromptSuggestions(sessionId);
                }}
                disabled={!isConnected || isRunning}
                className="text-xs px-2.5 py-1.5 rounded-lg bg-cc-hover hover:bg-cc-active text-cc-fg border border-cc-border transition-colors cursor-pointer truncate max-w-[280px]"
                title={suggestion}
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}

        {/* Input container: flat separator on mobile, card on desktop */}
        <div className={`relative overflow-visible border-t sm:border sm:rounded-xl bg-cc-input-bg transition-colors motion-reduce:transition-none [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-cc-focus ${
          isPlan
            ? "border-cc-primary/60"
            : "border-cc-border"
        } focus-within:border-cc-primary/70`}>
          {/* Slash command menu */}
          {slashMenuOpen && filteredCommands.length > 0 && (
            <div
              ref={menuRef}
              className="absolute left-2 right-2 bottom-full mb-1 max-h-[240px] overflow-y-auto bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-20 py-1"
            >
              {filteredCommands.map((cmd, i) => (
                <button
                  key={`${cmd.type}-${cmd.name}`}
                  data-cmd-index={i}
                  onClick={() => selectCommand(cmd)}
                  className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                    i === slashMenuIndex
                      ? "bg-cc-hover"
                      : "hover:bg-cc-hover/50"
                  }`}
                >
                  <span className="flex items-center justify-center w-6 h-6 rounded-md bg-cc-hover text-cc-muted shrink-0">
                    {cmd.type === "skill" ? (
                      <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                        <path d="M8 1l1.796 3.64L14 5.255l-3 2.924.708 4.126L8 10.5l-3.708 1.805L5 8.18 2 5.255l4.204-.615L8 1z" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3.5 h-3.5">
                        <path d="M5 12L10 4" strokeLinecap="round" />
                      </svg>
                    )}
                  </span>
                  <div className="flex-1 min-w-0">
                    <span className="text-[13px] font-medium text-cc-fg">/{cmd.name}</span>
                    <span className="ml-2 text-[11px] text-cc-muted">{cmd.type}</span>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* @ prompt menu */}
          <MentionMenu
            open={mention.mentionMenuOpen}
            loading={mention.promptsLoading}
            prompts={mention.filteredPrompts}
            selectedIndex={mention.mentionMenuIndex}
            onSelect={selectPrompt}
            menuRef={mention.mentionMenuRef}
            className="absolute left-2 right-2 bottom-full mb-1"
          />

          {savePromptOpen && (
            <div className="absolute left-2 right-2 bottom-full mb-1 bg-cc-card border border-cc-border rounded-[10px] shadow-lg z-20 p-3 space-y-2">
              <div className="text-xs font-semibold text-cc-fg">Save prompt</div>
              <input
                value={savePromptName}
                onChange={(e) => {
                  setSavePromptName(e.target.value);
                  if (savePromptError) setSavePromptError(null);
                }}
                placeholder="Prompt title"
                aria-label="Prompt title"
                className="w-full px-2 py-1.5 text-sm bg-cc-input-bg border border-cc-border rounded-md text-cc-fg focus:outline-none focus:border-cc-primary/40"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={savePromptScope === "global"}
                  onClick={() => setSavePromptScope("global")}
                  className={`px-2 py-0.5 text-[11px] rounded border transition-colors cursor-pointer ${
                    savePromptScope === "global"
                      ? "border-cc-primary/40 text-cc-primary bg-cc-primary/8"
                      : "border-cc-border text-cc-muted hover:text-cc-fg"
                  }`}
                >
                  Global
                </button>
                <button
                  type="button"
                  aria-pressed={savePromptScope === "project"}
                  onClick={() => setSavePromptScope("project")}
                  className={`px-2 py-0.5 text-[11px] rounded border transition-colors cursor-pointer ${
                    savePromptScope === "project"
                      ? "border-cc-primary/40 text-cc-primary bg-cc-primary/8"
                      : "border-cc-border text-cc-muted hover:text-cc-fg"
                  }`}
                >
                  This project
                </button>
              </div>
              {savePromptScope === "project" && sessionData?.cwd && (
                <div className="text-[10px] text-cc-muted font-mono-code truncate" title={sessionData.cwd}>
                  {sessionData.cwd}
                </div>
              )}
              {savePromptError ? (
                <div className="text-[11px] text-cc-error">{savePromptError}</div>
              ) : null}
              <div className="flex items-center gap-1.5 justify-end">
                <button
                  onClick={() => {
                    setSavePromptOpen(false);
                    setSavePromptScope("global");
                    setSavePromptError(null);
                  }}
                  className="px-2 py-1 text-[11px] rounded-md border border-cc-border text-cc-muted hover:text-cc-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleCreatePrompt}
                  disabled={!savePromptName.trim() || !text.trim()}
                  className={`px-2 py-1 text-[11px] rounded-md border ${
                    savePromptName.trim() && text.trim()
                      ? "border-cc-primary/40 text-cc-primary bg-cc-primary/8 cursor-pointer"
                      : "border-cc-border text-cc-muted cursor-not-allowed"
                  }`}
                >
                  Save
                </button>
              </div>
            </div>
          )}

          {/* Mobile toolbar: mode and model (hidden on sm+) */}
          <div className="flex items-center justify-between gap-2 px-2 pt-1 @min-[35rem]:hidden">
            <button
              onClick={toggleMode}
              disabled={!isConnected}
              className={`flex items-center gap-1.5 min-h-11 px-2 py-1 rounded-md text-[12px] font-semibold transition-colors border select-none shrink-0 ${
                !isConnected
                  ? "opacity-30 cursor-not-allowed text-cc-muted border-transparent"
                  : isPlan
                    ? "text-cc-primary border-cc-primary/30 bg-cc-primary/8"
                    : "text-cc-muted border-cc-border"
              }`}
              title="Toggle mode (Shift+Tab)"
              aria-description={modeView.description}
              aria-keyshortcuts="Shift+Tab"
            >
              {isPlan ? (
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                  <rect x="3" y="3" width="3.5" height="10" rx="0.75" />
                  <rect x="9.5" y="3" width="3.5" height="10" rx="0.75" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                  <path d="M2.5 4l4 4-4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  <path d="M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                </svg>
              )}
              <span>{modeView.label}</span>
            </button>

            {/* Shrink only the trigger. Keep the menu anchored at the right edge. */}
            <div className="min-w-0 [&>div>button]:min-h-11 [&>div>button]:max-w-full">
              <ModelSwitcher sessionId={sessionId} />
            </div>
          </div>

          {/* Plan-mode + discovery-skill refuse affordance.
              Yellow warning token (NOT destructive red — wrong tool selected,
              not "you broke something"). Rendered on every keystroke that
              matches, so the user sees the rule before pressing Send.
              Send remains enabled; clicking it early-returns via refuseDispatch. */}
          {refuseDispatch && (
            <div
              role="alert"
              data-testid="composer-plan-mode-affordance"
              className="mx-3 mt-2 mb-1 sm:mx-3 sm:mt-2 px-3 py-2 rounded-md border border-cc-warning/40 bg-cc-warning/8 text-[12px] text-cc-fg flex items-start gap-2"
            >
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5 mt-0.5 shrink-0 text-cc-warning" aria-hidden="true">
                <path d="M8 1.5L0.5 14.5h15L8 1.5zm0 5v4M8 12v.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" fill="none" />
              </svg>
              <div className="flex-1">
                <span>Plan mode disables discovery questions. </span>
                <button
                  type="button"
                  onClick={toggleMode}
                  className="underline text-cc-primary hover:text-cc-primary-hover cursor-pointer font-medium"
                >
                  Switch to agent mode
                </button>
                <span> to continue.</span>
              </div>
            </div>
          )}

          {showStateHint && !refuseDispatch && (
            <div className="mx-3 mt-2 mb-1 sm:mx-3 sm:mt-2 px-3 py-2 rounded-md border border-cc-border bg-cc-card text-[12px] text-cc-fg flex items-start gap-2">
              <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5 mt-0.5 shrink-0 text-cc-muted" aria-hidden="true">
                <circle cx="8" cy="8" r="5.25" stroke="currentColor" strokeWidth="1.25" fill="none" />
                <path d="M8 5.25v3.5M8 10.75v.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
              </svg>
              <div className="flex-1">
                {pendingCodexSwitch ? (
                  <span>Restarting this Codex session with <span className="font-mono-code">{pendingCodexSwitch.requestedModel}</span>. Messages stay on this session once the relaunch finishes.</span>
                ) : cliReconnecting ? (
                  <span>Session is reconnecting. Wait for the restart to finish before sending the next message.</span>
                ) : pendingPermissionsCount > 0 ? (
                  <span>Waiting for your approval above before the session can continue.</span>
                ) : isPlan ? (
                  <span>Plan mode is paused for execution. Review the plan or switch back to {isCodex ? "auto" : "agent"} mode to continue running tools.</span>
                ) : null}
              </div>
            </div>
          )}

          {/* Textarea row */}
          <div className="flex items-start gap-2 px-3 py-1 sm:py-2">
            <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className="mt-2.5 size-4 shrink-0 text-cc-primary">
              <path d="m3 4 4 4-4 4m5 0h5" />
            </svg>
            <textarea
              ref={textareaRef}
              value={text}
              onChange={handleInput}
              onKeyDown={handleKeyDown}
              onClick={syncCaret}
              onKeyUp={syncCaret}
              onPaste={handlePaste}
              aria-label="Message input"
              placeholder={isConnected
                ? (cliFailed
                  ? "This session has ended - start a new one to send messages"
                  : "Type a message... (/ + @)")
                : "Waiting for CLI connection..."}
              aria-describedby={cliFailed ? `cli-failed-banner-${sessionId}` : undefined}
              rows={1}
              className="w-full min-w-0 px-1 py-1.5 text-base sm:text-[15px] leading-6 caret-cc-primary bg-transparent resize-none rounded-sm focus-visible:outline-2 focus-visible:outline-cc-focus focus-visible:outline-offset-2 text-cc-fg font-sans-ui placeholder:text-cc-muted disabled:opacity-50 overflow-y-auto"
              style={{ minHeight: "36px", maxHeight: "200px" }}
            />
          </div>

          {/* Mobile action row (hidden on sm+) */}
          <div role="group" aria-label="Message actions" className="flex items-center gap-1 px-2 pb-1 @min-[35rem]:hidden">
            <button
              onClick={() => {
                const defaultName = text.trim().slice(0, 32);
                setSavePromptName(defaultName || "");
                setSavePromptError(null);
                setSavePromptOpen((v) => !v);
              }}
              disabled={!isConnected || !text.trim()}
              className={`flex items-center justify-center w-11 h-11 rounded-md transition-colors ${
                isConnected && text.trim()
                  ? "text-cc-muted hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
                  : "text-cc-muted opacity-30 cursor-not-allowed"
              }`}
              title="Save as prompt"
              aria-expanded={savePromptOpen}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-4 h-4">
                <path d="M4 2.75h8A1.25 1.25 0 0113.25 4v9.25L8 10.5l-5.25 2.75V4A1.25 1.25 0 014 2.75z" />
              </svg>
            </button>

            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!isConnected}
              className={`flex items-center justify-center w-11 h-11 rounded-md transition-colors ${
                isConnected
                  ? "text-cc-muted hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
                  : "text-cc-muted opacity-30 cursor-not-allowed"
              }`}
              title="Upload image"
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-4 h-4">
                <rect x="2" y="2" width="12" height="12" rx="2" />
                <circle cx="5.5" cy="5.5" r="1" fill="currentColor" stroke="none" />
                <path d="M2 11l3-3 2 2 3-4 4 5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <div className="flex-1" />
            {/* Send/stop */}
            {isRunning ? (
              <button
                onClick={handleInterrupt}
                className="flex items-center justify-center w-11 h-11 rounded-lg bg-cc-error/10 hover:bg-cc-error/20 text-cc-error transition-colors cursor-pointer"
                title="Stop generation"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                  <rect x="3" y="3" width="10" height="10" rx="1" />
                </svg>
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!canSend}
                className={`flex items-center justify-center w-11 h-11 rounded-lg transition-colors ${
                  canSend
                    ? "bg-cc-primary-btn hover:bg-cc-primary-btn-hover text-white cursor-pointer"
                    : "bg-cc-hover text-cc-muted cursor-not-allowed"
                }`}
                title="Send message"
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-5">
                  <path d="M8 13V3m-5 5 5-5 5 5" />
                </svg>
              </button>
            )}
          </div>

          {/* Desktop action bar: + bookmark mode spacer model send (hidden on mobile) */}
          <div role="group" aria-label="Message actions" className="hidden @min-[35rem]:flex items-center gap-1.5 px-2.5 py-1.5 border-t border-cc-border/60">
            {/* + button (image upload) */}
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!isConnected}
              className={`flex items-center justify-center w-8 h-8 rounded-md transition-colors ${
                isConnected
                  ? "text-cc-muted hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
                  : "text-cc-muted opacity-30 cursor-not-allowed"
              }`}
              title="Attach image"
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-4 h-4">
                <path d="M8 3v10M3 8h10" strokeLinecap="round" />
              </svg>
            </button>

            {/* Save prompt (bookmark) */}
            <button
              onClick={() => {
                const defaultName = text.trim().slice(0, 32);
                setSavePromptName(defaultName || "");
                setSavePromptError(null);
                setSavePromptOpen((v) => !v);
              }}
              disabled={!isConnected || !text.trim()}
              className={`flex items-center justify-center w-8 h-8 rounded-md transition-colors ${
                isConnected && text.trim()
                  ? "text-cc-muted hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
                  : "text-cc-muted opacity-30 cursor-not-allowed"
              }`}
              title="Save as prompt"
              aria-expanded={savePromptOpen}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-4 h-4">
                <path d="M4 2.75h8A1.25 1.25 0 0113.25 4v9.25L8 10.5l-5.25 2.75V4A1.25 1.25 0 014 2.75z" />
              </svg>
            </button>

            {/* Mode toggle */}
            <button
              onClick={toggleMode}
              disabled={!isConnected}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[12px] font-semibold transition-colors border select-none shrink-0 ${
                !isConnected
                  ? "opacity-30 cursor-not-allowed text-cc-muted border-transparent"
                  : isPlan
                    ? "text-cc-primary border-cc-primary/30 bg-cc-primary/8 hover:bg-cc-primary/12 cursor-pointer"
                    : "text-cc-muted border-cc-border hover:text-cc-fg hover:bg-cc-hover cursor-pointer"
              }`}
              title="Toggle mode (Shift+Tab)"
              aria-description={modeView.description}
              aria-keyshortcuts="Shift+Tab"
            >
              {isPlan ? (
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                  <rect x="3" y="3" width="3.5" height="10" rx="0.75" />
                  <rect x="9.5" y="3" width="3.5" height="10" rx="0.75" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                  <path d="M2.5 4l4 4-4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  <path d="M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                </svg>
              )}
              <span>{modeView.label}</span>
            </button>

            {/* Spacer */}
            <div className="flex-1" />

            {/* Model switcher */}
            <div className="min-w-0 [&>div>button]:max-w-full">
              <ModelSwitcher sessionId={sessionId} />
            </div>

            {/* Send/stop */}
            {isRunning ? (
              <button
                onClick={handleInterrupt}
                className="flex items-center justify-center w-9 h-9 rounded-lg bg-cc-error/10 hover:bg-cc-error/20 text-cc-error transition-colors cursor-pointer"
                title="Stop generation"
              >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                  <rect x="3" y="3" width="10" height="10" rx="1" />
                </svg>
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!canSend}
                className={`flex items-center justify-center w-9 h-9 rounded-lg transition-colors ${
                  canSend
                    ? "bg-cc-primary-btn hover:bg-cc-primary-btn-hover text-white cursor-pointer"
                    : "bg-cc-hover text-cc-muted cursor-not-allowed"
                }`}
                title="Send message"
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-5">
                  <path d="M8 13V3m-5 5 5-5 5 5" />
                </svg>
              </button>
            )}
          </div>

        </div>
      </div>
    </div>
  );
}
