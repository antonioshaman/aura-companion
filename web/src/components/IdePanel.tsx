import { useCallback, useEffect, useRef, useState } from "react";
import { api, type IdeSnapshot } from "../api.js";

interface Props {
  sessionId: string;
  connected: boolean;
  codex?: boolean;
  onClose: () => void;
  demo?: boolean;
}

export function IdePanel({ sessionId, connected, codex, onClose, demo }: Props) {
  const [alias, setAlias] = useState(demo ? "my-server" : "");
  const [attempted, setAttempted] = useState(false);
  const help = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (attempted) help.current?.scrollIntoView?.({ block: "nearest" });
  }, [attempted]);
  const close = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const [snapshot, setSnapshot] = useState<IdeSnapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async (enabled?: boolean) => {
    const current = ++generation.current;
    setBusy(true);
    setError("");
    try {
      const result = demo
        ? { editors: ["VS Code"], cwd: "/workspace", status: "connected" }
        : await api.editorStatus(sessionId, enabled);
      if (current === generation.current) setSnapshot(result);
    } catch (e) {
      if (current === generation.current) {
        setSnapshot(undefined);
        setError(e instanceof Error ? e.message : "Could not reach Claude Code.");
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, [demo, sessionId]);

  useEffect(() => {
    if (!demo) close.current?.focus();
  }, [demo]);
  useEffect(() => {
    setSnapshot(undefined);
    // Defer through StrictMode's setup/cleanup probe to avoid two concurrent
    // status requests for the same Claude transport.
    const timer = connected ? setTimeout(() => void refresh(), 0) : undefined;
    return () => { clearTimeout(timer); generation.current++; };
  }, [codex, connected, refresh]);
  useEffect(() => {
    if (busy || !connected || codex || demo || !snapshot) return;
    const timer = setTimeout(() => void refresh(), snapshot.status === "connecting" ? 2000 : 15000);
    return () => clearTimeout(timer);
  }, [busy, connected, codex, demo, snapshot, refresh]);

  const button = "px-2 min-h-11 rounded-md text-cc-fg hover:bg-cc-hover focus-visible:outline-2 focus-visible:outline-cc-focus disabled:opacity-60";
  const validAlias = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(alias);
  const remote = validAlias && snapshot?.cwd.startsWith("/") && snapshot.cwd !== "/" &&
    !/[\\\x00-\x1f]/.test(snapshot.cwd) &&
    !snapshot.cwd.split("/").some(part => part === ".." || part === ".")
    ? "vscode://vscode-remote/ssh-remote+" + alias + snapshot.cwd.split("/").map(encodeURIComponent).join("/")
    : undefined;
  return (
    <section aria-label="IDE connection" className="mx-2 sm:mx-0 mb-2 px-3 pb-2 max-h-[35dvh] overflow-y-auto rounded-xl bg-cc-sidebar border border-cc-border text-sm text-cc-fg"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <div className="flex items-center gap-1">
        <strong className="mr-auto">IDE</strong>
        {connected && <button type="button" className={button} disabled={busy || demo} onClick={() => void refresh()}>Refresh</button>}
        <button type="button" className={button} ref={close} onClick={onClose}>Close</button>
      </div>
      {codex && <p>Native IDE controls require Claude Code.</p>}
      {!connected ? <p>Waiting for the agent…</p> : <>
        <p role="status">{error || (!snapshot ? "Checking editors…" : codex ? "" :
          snapshot.status === "unavailable" ? "No native IDE connection. Claude Code manages pairing." :
          "Claude Code · " + snapshot.status)}</p>
        {snapshot && <>
          {snapshot.editors.length > 0 && <p className="break-words">Detected on host · {snapshot.editors.join(", ")}</p>}
          {!codex && ["connected", "disabled"].includes(snapshot.status) && (
            <button type="button" className={button} disabled={busy || demo}
              onClick={() => void refresh(snapshot.status === "disabled")}>
              {snapshot.status === "disabled" ? "Connect" : "Disconnect"}
            </button>
          )}
          <p className="mt-2 text-cc-muted break-all">Open {snapshot.cwd} in VS Code via Remote SSH. Use the SSH host configured on this device.</p>
          <div className="flex flex-wrap items-center gap-2 mt-1">
            <label className="flex items-center gap-2 min-w-0">SSH host
              <input value={alias} onChange={event => { setAlias(event.target.value); setAttempted(false); }} placeholder="my-server"
                className="bg-cc-input-bg border border-cc-border rounded-md px-2 min-w-0 w-36 min-h-11" />
            </label>
            {remote && <a className={button + " inline-flex items-center underline"} href={demo ? "#demo" : remote}
              onClick={event => {
                if (demo) event.preventDefault();
                setAttempted(true);
                if (attempted) help.current?.scrollIntoView?.({ block: "nearest" });
              }}>Open VS Code</a>}
          </div>
          {remote && attempted && <div ref={help} className="mt-2 border-t border-cc-border pt-2 break-words">
            <p role="status">{demo ? "Preview only." : "Check your browser for a prompt to open VS Code."}</p>
            <p className="mt-1 font-medium">Nothing opened?</p>
            <ol className="list-decimal pl-5 space-y-1">
              <li>Open VS Code on your computer and install Microsoft’s Remote - SSH extension.</li>
              <li>Press F1, choose <strong>Remote-SSH: Connect to Host…</strong> and enter <code className="break-all select-all">{alias}</code>. Use your configured SSH alias if your server login differs.</li>
              <li>Choose File → Open Folder and paste <code className="break-all select-all">{snapshot.cwd}</code>.</li>
            </ol>
          </div>}
          {alias && !remote && <p>Enter a valid SSH alias or hostname.</p>}
        </>}
      </>}
    </section>
  );
}
