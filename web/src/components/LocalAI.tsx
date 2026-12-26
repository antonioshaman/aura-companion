import { useDraftField, useDraftStore } from "../store/drafts.js";
import { useEffect, useRef, useState } from "react";
import { isQwen, type LocalReviewer, type Chat, type Inventory, type LocalEvent, type Proposal } from "../../server/local-types.js";
import { api } from "../api.js";
import { consumeLocalStream } from "../local-stream.js";

type Props = { initialReviewer?:LocalReviewer; cwd: string; demo?: boolean };
type Action =
  | { op: "send"; pipeline?: "full" | "hybrid"; reviewer?:LocalReviewer; shareWithReviewer?:true; mode:"chat"|"agent"; model: string; digest: string; cwd: string; text: string; id?: string; revision?: string }
  | { op: "pull" | "remove"; model: string }
  | { op: "benchmark"; model: string; digest: string }
  | { op: "forget"; id: string }
  | { op: "decision"; id: string; proposalId: string; approve: boolean; confirmTest?: boolean };
type Progress = Extract<LocalEvent, { type: "progress" }>;
const focus = "focus-visible:outline-2 focus-visible:outline-cc-focus focus-visible:-outline-offset-2";
const button = `${focus} min-h-11 px-3 rounded-lg text-sm font-medium cursor-pointer hover:bg-cc-hover disabled:opacity-55 disabled:cursor-default`;
const primary = `${button} bg-cc-primary-btn text-white hover:bg-cc-primary-btn-hover`;
const input = `${focus} w-full min-w-0 px-3 min-h-11 rounded-lg bg-cc-input-bg border border-cc-border text-base sm:text-sm`;
type CouncilMode = "" | LocalReviewer | "full" | "hybrid-codex" | "hybrid-claude";
const stages = [
  ["/prime", "Load relevant project knowledge"],
  ["/spec-writer", "Write Job Stories and Gherkin"],
  ["/council-plan", "Plan with ten expert perspectives"],
  ["/council-implement", "Agent · run this chat’s plan in up to 8 approved steps"],
  ["/test-architect", "Audit tests · optional @file.ts"],
  ["/council-review", "Ten perspectives · optional @file.ts"],
  ["/self-improvement", "Identify lessons from this session"],
  ["/learn", "Propose saving a lesson"],
  ["/self-reflect", "Reflect on the session"],
] as const;
const localOnly = new Set(["/prime", "/self-improvement", "/learn", "/self-reflect"]);
const firstWord = (text: string) => text.trim().split(/\s+/, 1)[0];

export function TestWarning() {
  return <p role="alert">This shell command runs as your account, outside a sandbox. It can change files and access the network. Only run trusted tests.</p>;
}

export function CouncilCommands({ onPick }: { onPick?: (command: string) => void }) {
  return <details>
    <summary className={focus + " min-h-11 cursor-pointer py-3 text-sm font-medium"}>Council commands</summary>
    <div className="max-h-[28dvh] overflow-y-auto rounded-lg border border-cc-border bg-cc-sidebar">
      {stages.map(([command, description]) => (
        <button type="button" className={button + " flex w-full flex-wrap items-center justify-between gap-x-3 py-2 text-start"}
          key={command} disabled={!onPick} onClick={event => {
            const panel = event.currentTarget.closest("details");
            if (panel) panel.open = false;
            onPick?.(command);
          }}>
          <code>{command}</code>
          <span className="text-xs text-cc-muted">{description}</span>
        </button>
      ))}
    </div>
  </details>;
}

const diskGB = (n: number) => n > 0 && n < 1e7 ? "<0.01 GB" : (n / 1e9).toFixed(2) + " GB";

// Ollama reports one layer at a time. Never include bytes from a previous
// download in the measured rate, even after a retry.
export function layerRate(delta: number, elapsedMs: number, remaining: number) {
  if (elapsedMs < 1000 || delta <= 0 || remaining <= 0) return "";
  const rate = delta * 1000 / elapsedMs;
  const seconds = Math.ceil(remaining / rate);
  const speed = rate >= 1e6 ? (rate / 1e6).toFixed(1) + " MB/s" : (rate / 1e3).toFixed(1) + " KB/s";
  const eta = seconds >= 3600 ? Math.floor(seconds/3600) + "h " + Math.floor(seconds%3600/60) + "m"
    : seconds >= 60 ? Math.ceil(seconds/60) + "m" : seconds + "s";
  return speed + " · ~" + eta + " left in layer";
}

const bytes = (n: number) => n > 0 ? `${(n / 1e9).toFixed(1)} GB` : "unknown";
const demoModel = "qwen4:35b-a3b";
const demoInventory: Inventory = {
  reviewers:["codex","claude"], host: "127.0.0.1:11434", remote: false, available: true, recommended: demoModel, hardware: { cpu: "Demo CPU", gpu: "Demo GPU", ram: 96e9, freeDisk: 80e9 },
  models: [{ name: demoModel, digest: "demo", installed: true, tools: true, size: 37e9, fit: "likely", reason: "Simulated hardware · preview only" }],
};

export function LocalAI({ cwd, demo }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog"
      className={`${button} ph-no-capture ph-mask border border-cc-border bg-cc-card text-cc-fg`}
      onClick={() => setOpen(true)}>Local · Free</button>
    {open && <Workspace cwd={cwd} demo={demo} dismiss={() => {
      setOpen(false);
      trigger.current?.focus();
    }} />}
  </>;
}

export function Workspace({ cwd, demo, dismiss, inline, initialReviewer, providerPicker }: Props & { providerPicker?: (leave: () => boolean) => React.ReactNode; dismiss: () => void; inline?:boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const review = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [council, setCouncil] = useState<CouncilMode>(initialReviewer ?? "");
  const pipeline = council === "full" ? "full" : council.startsWith("hybrid-") ? "hybrid" : undefined;
  const reviewer = council === "codex" || council === "hybrid-codex" ? "codex"
    : council === "claude" || council === "hybrid-claude" ? "claude" : undefined;
  const [agent, setAgent] = useState(false);
  const [inventory, setInventory] = useState<Inventory>();
  const [history, setHistory] = useState<Chat[]>([]);
  const [chat, setChat] = useState<Chat>();
  const [project, setProject] = useState(cwd);
  const [selected, setSelected] = useState("");
  const [proposal, setProposal] = useState<Proposal>();
  const [busy, setBusy] = useState<Action["op"] | "check" | null>("check");
  const [rate, setRate] = useState("");
  const [progress, setProgress] = useState<Progress>();
  const [partial, setPartial] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const model = inventory?.models.find(item => item.name === selected);
  // Only transient text survives sidebar navigation. Never share a key with
  // a cloud draft, another model, workspace or conversation.
  const keyFor = (id?: string, folder = project) => JSON.stringify(["local",inventory?.host,inventory?.root,folder,selected,id]);
  const root = inventory?.root;
  const normalized = project.replace(/\/+$/, "");
  const outsideRoot = !!root && !chat && (project.split("/").includes("..") ||
    (normalized !== root && !normalized.startsWith(root + "/")));
  function restoreProject() {
    if (!root || chat) return;
    const target = keyFor(undefined, root);
    // Transfer only on this explicit action. Never overwrite another project's draft.
    if (draft && !useDraftStore.getState().drafts[target]?.text) {
      useDraftStore.setState(s => ({drafts:{...s.drafts,[target]:{text:draft, images:[], cwd:root}}}));
      useDraftStore.getState().clear(draftKey);
    }
    setProject(root);
    setError("");
    requestAnimationFrame(() => editor.current?.focus());
  }
  const canReview = !council || (isQwen(selected) && (!pipeline || inventory?.councilPipeline === true)
    && (!reviewer || !!inventory?.reviewers?.includes(reviewer)));
  const reviewerLabel = reviewer === "codex" ? "Codex" : "Claude";
  const draftKey = keyFor(chat?.id);
  const [draft, setDraft] = useDraftField(draftKey, "text");
  const command = firstWord(draft);
  const testCommand = command === "/test";
  const localStage = testCommand || (!!pipeline && localOnly.has(command));
  const external = !!reviewer && !localStage;
  const needsAgent = pipeline && command === "/council-implement" && !agent;
  const needsPipeline = !pipeline && stages.some(([name]) => name === command);
  const commandHint = testCommand && !inventory?.testCommands ? "Local tests are disabled by the installation owner."
    : testCommand && !agent && model?.tools !== false ? "Choose Agent to run a test command."
    : testCommand && draft.trim() === "/test" ? "Enter the test command after /test."
    : needsPipeline ? "Select Full Local or Hybrid to run Council commands."
    : needsAgent ? "Choose Agent after /council-plan in this chat. Approve each of up to 8 steps."
    : pipeline && command === "/learn" && draft.trim() === command ? "Add the lesson you want to save after /learn." : "";
  const locked = !!busy || !!proposal;
  const mismatch = !!chat && (inventory?.host !== chat.host || model?.digest !== chat.digest);
  const tooLarge = !!model?.downloadBlocked;
  const ready = inventory?.available && model?.installed && model.digest && !mismatch;
  const message = (err: unknown) => err instanceof Error ? err.message : "Local operation failed.";

  const lastRevision = useRef(new Map<string,string>());
  useEffect(() => {
    if (chat?.revision) lastRevision.current.set(chat.id, chat.revision);
  },[chat]);
  useEffect(() => {
    const id = chat?.id;
    if (!id || demo || !(inventory?.resumeLocal || inventory?.sessionMemory)) return;
    const revisions = lastRevision.current;
    const finish = () => {
      const revision = revisions.get(id);
      if (revision) void api.finishLocal?.(id,revision).catch(() => {});
    };
    window.addEventListener("pagehide",finish);
    return () => {
      window.removeEventListener("pagehide",finish);
      finish();
      revisions.delete(id);
    };
  },[chat?.id, demo, inventory?.sessionMemory, inventory?.resumeLocal]);

  // In-memory view state is scoped to the installation and model. The only
  // browser-persisted value is the opaque conversation id for this tab.
  const scope = (info: Inventory) => JSON.stringify(["local-view",info.host,info.root]);
  function restoreView(info: Inventory, list: Chat[], name?: string, id?: string) {
    const key = scope(info);
    const saved = useDraftStore.getState().views[key + (id ? "/chat/" + id : name ? "/model/" + JSON.stringify([project,name]) : "")];
    let lastId = saved?.chatId;
    if (!saved && !name && !id && (info.resumeLocal || info.sessionMemory)) {
      try { lastId = sessionStorage.getItem(key) ?? undefined; } catch { /* private browser */ }
    }
    const previous = list.find(entry => entry.id === lastId && entry.host === info.host);
    if ((!saved && !previous) || (lastId && !previous)) return false;
    const target = previous?.model ?? saved?.model;
    if (!target || (!previous && !info.models.some(item=>item.name === target))) return false;
    setChat(previous);
    setSelected(target);
    setProject(previous?.cwd ?? saved?.project ?? info.root ?? cwd);
    setAgent(!!saved?.agent && info.models.find(item=>item.name === target)?.tools !== false);
    setCouncil((saved?.council ?? "") as CouncilMode);
    setProposal(undefined);
    setPartial("");
    setNotice("");
    setError("");
    return true;
  }
  useEffect(() => {
    if (!(inventory?.resumeLocal || inventory?.sessionMemory) || !selected || demo || !inventory.available) return;
    const key = scope(inventory);
    const view = {model:selected,chatId:chat?.id,project,agent,council};
    useDraftStore.setState(s => ({views:{...s.views, [key]:view, [key+"/model/"+JSON.stringify([project,selected])]:view,
      ...(chat ? {[key+"/chat/"+chat.id]:view} : {})}}));
    try {
      if (chat) sessionStorage.setItem(key,chat.id);
      else sessionStorage.removeItem(key);
    } catch { /* drafts still work without browser storage */ }
  },[inventory,selected,chat,project,agent,council,demo,inline]);

  function selectChat(item?: Chat) {
    if (item && inventory && restoreView(inventory,history,undefined,item.id)) return;
    setAgent(false);
    setCouncil("");
    setChat(item);
    setProposal(undefined);
    setPartial("");
    setNotice("");
    setError("");
    follow.current = true;
    if (item) {
      setSelected(item.model);
      setProject(item.cwd);
    } else {
      setProject(inventory?.root || cwd);
      if (!model) setSelected(inventory?.models[0]?.name ?? "");
    }
  }

  async function check() {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy("check");
    setError("");
    setPartial("");
    try {
      if (demo) {
        setInventory(demoInventory);
        setSelected(demoModel);
        setChat({ id: "demo", model: demoModel, digest: "demo", cwd, host: demoInventory.host,
          messages: [{ role: "user", content: "Inspect this project." }] });
        setProposal({ id: "example", name: "read_file", details: "README.md" });
        return;
      }
      const [info, saved] = await Promise.all([
        api.localRequest("inventory", controller.signal).then(r => r.json() as Promise<Inventory>),
        api.localRequest("history", controller.signal).then(r => r.json() as Promise<Chat[]>),
      ]);
      if (controller.signal.aborted) return;
      setInventory(info);
      setHistory(saved);
      if (!inventory && (info.resumeLocal || info.sessionMemory) && !initialReviewer && restoreView(info,saved)) return;
      const current = saved.find(item => item.id === chat?.id);
      if (chat && current) setChat(current);
      else if (chat) selectChat();
      if (!chat && !inventory && info.root) setProject(info.root);
      if (!current && !info.models.some(item => item.name === selected)) {
        const first = info.models.find(item => item.name === info.recommended) ?? info.models.find(item => item.installed && item.fit !== "limited") ?? info.models.find(item => item.fit === "likely") ?? info.models[0];
        const qwen = info.models.find(item => isQwen(item.name) && item.installed) ??
          info.models.find(item => isQwen(item.name) && item.fit === "likely") ?? info.models.find(item => isQwen(item.name));
        setSelected((reviewer ? qwen : first)?.name ?? "");
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setInventory(undefined);
        setError(message(err));
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setBusy(null);
      }
    }
  }

  useEffect(() => {
    if (!inline && !dialog.current?.open) dialog.current?.showModal();
    void check();
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
    // A changed cloud draft must never reconfigure an open local workspace.
  }, []);
  useEffect(() => {
    if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [chat, partial, busy]);
  useEffect(() => {
    // Keep focus on the review itself so Enter never grants approval by accident.
    if (proposal) review.current?.focus();
  }, [proposal]);

  async function run(action: Action) {
    if (operation.current || demo || !inventory) return;
    const controller = new AbortController();
    operation.current = controller;
    setError("");
    setNotice("");
    setProgress(undefined);
    setPartial("");
    setBusy(action.op);
    if (action.op === "decision") setProposal(undefined);
    follow.current = true;
    setRate("");
    let sample: { status: string; total: number; count: number; time: number } | undefined;
    let output = "";
    let frame = 0;
    let refresh = action.op === "pull";
    try {
      const response = await api.localRequest("run", controller.signal, {
        ...action, host: inventory.host, ...(action.op === "remove" ? { digest: model?.digest } : {}),
      });
      const result = await consumeLocalStream(response, (event) => {
        if (controller.signal.aborted) return;
        if (event.type === "progress") {
          if (action.op === "pull") {
            const { status, total = 0, completed = 0 } = event;
            const now = performance.now();
            if (!sample || status !== sample.status || total !== sample.total || completed < sample.count) {
              sample = {status, total, count: completed, time: now};
              setRate("");
            } else if (now - sample.time >= 1000) {
              setRate(layerRate(completed - sample.count, now - sample.time, total - completed));
              sample = {status, total, count: completed, time: now};
            }
          }
          setProgress(event);
          return;
        }
        output += event.text;
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; setPartial(output); });
      });
      controller.signal.throwIfAborted();
      if (result.chat) {
        const saved = result.chat;
        setProject(saved.cwd);
        setChat(saved);
        setHistory(list => [saved, ...list.filter(item => item.id !== saved.id)]);
        setPartial("");
        if (action.op === "send") {
          useDraftStore.getState().clear(draftKey);
          if (result.type === "error") {
            useDraftStore.setState(s => ({ drafts: { ...s.drafts,
              [keyFor(saved.id,saved.cwd)]: {text:action.text, images:[], cwd:saved.cwd},
            } }));
          }
        }
      }
      if (result.type === "error") {
        if (!result.chat) setPartial(output);
        if (action.op === "pull") setNotice(result.error);
        else setError(result.error);
        return;
      }
      if (result.speed) setNotice("Generation · " + result.speed.toFixed(1) + " tokens/s");
      if (action.op === "benchmark") return;
      if (action.op === "send" || action.op === "decision") {
        if (!result.chat) throw new Error("Missing saved conversation. Refresh before retrying.");
        setProposal(result.proposal);
        if (!result.proposal) requestAnimationFrame(() => editor.current?.focus());
      } else if (action.op === "forget") {
        setHistory(list => list.filter(item => item.id !== action.id));
        useDraftStore.getState().clear(keyFor(action.id));
        selectChat();
        setNotice("Conversation deleted.");
      } else {
        setNotice(action.op === "pull" ? "Download complete." : "Model removed. History retained.");
        refresh = true;
      }
    } catch (err) {
      if (operation.current === controller) {
        setPartial(output);
        if (action.op === "pull") setNotice(controller.signal.aborted ? "Download stopped. Ollama can reuse saved parts." : message(err));
        else setError(controller.signal.aborted ? "Stopped. Refresh to check saved history." : message(err));
      }
    } finally {
      if (frame) cancelAnimationFrame(frame);
      if (operation.current === controller) {
        operation.current = null;
        setBusy(null);
        setProgress(undefined);
        if (refresh) void check();
      }
    }
  }

  function send() {
    if (!ready || !model?.digest || locked || !project.trim() || !draft.trim()) return;
    if (outsideRoot || (!testCommand && !canReview) || commandHint) return;
    if (external) {
      const sharing = pipeline
        ? `Share this turn with ${reviewerLabel} for external review? Your prompt, checkpoint outputs, approved tool results, expert reports and shared history excerpts can include code, private data and knowledge reflected in answers. Each approved implementation write and the final answer may incur a separate charge.`
        : `Send this question and Qwen’s final answer to ${reviewerLabel} for one external review? The answer may include project data. Your provider may charge for this review.`;
      if (!window.confirm(sharing)) return;
    }
    void run({ op: "send", ...(testCommand ? {} : {pipeline,reviewer}), ...(external ? {shareWithReviewer:true} : {}),
      mode:agent || testCommand ? "agent" : "chat", text: draft, model: model.name, digest: model.digest,
      cwd: project, id: chat?.id, revision: chat?.revision });
  }

  function close() {
    if ((busy && busy !== "check" || proposal) &&
        !demo && !window.confirm("Close Local AI? Pending approvals expire within five minutes and never run automatically. Approved actions may finish.")) return false;
    dialog.current?.close();
    dismiss();
    return true;
  }

  const hardware = inventory?.hardware;
  const content = (
    <div className="flex flex-col h-full pt-safe pb-safe">
      <header className="flex flex-wrap items-center px-2 py-1 gap-1 border-b border-cc-border">
        {providerPicker?.(close)}
        <h2 className="mr-auto px-1 text-base font-semibold">{inline ? `Ollama · ${selected || "Local AI"}` : "Local AI"}</h2>
        <button type="button" className={button} disabled={locked || demo} onClick={() => void check()}>Refresh</button>
        {!providerPicker && <button type="button" className={button} onClick={close}>{inline ? "Change provider" : "Close"}</button>}
      </header>
      <div className="flex-1 min-h-0 overflow-auto md:flex">
        <aside aria-label="Local models" className="md:w-[18rem] md:shrink-0 md:overflow-auto p-4 bg-cc-sidebar space-y-3">
          {inventory && <>
            <div>
              <p className="font-medium">{inventory.remote ? "Private model server" : "Ollama on the Aura host"}</p>
              <p className="text-cc-muted font-mono text-xs">{inventory.host}</p>
            </div>
            {hardware && !inventory.remote ? <details>
              <summary className="cursor-pointer py-3">Hardware · {Number((hardware.ram / 2 ** 30).toFixed(1))} GiB RAM</summary>
              <p>{hardware.cpu || "CPU unknown"}</p>
              <p>{hardware.gpu || "GPU unknown"}</p>
              <p>Model volume · free now · {hardware.freeDisk === 0 ? "0 GB" : bytes(hardware.freeDisk ?? 0)}</p>
            </details> : <p className="text-cc-muted">Model host hardware unknown.</p>}
            {inventory.error && <p role="alert">{inventory.error}</p>}
          </>}
          {!busy && !inventory?.available && <div className="space-y-2">
            <h3 className="font-medium">Set up your installation</h3>
            <p>Install Ollama on your machine and start it with <code>OLLAMA_NO_CLOUD=1</code>.</p>
            <p>On your own Aura host, set <code>COMPANION_LOCAL_AI=1</code> and <code>COMPANION_LOCAL_ROOT</code> to the absolute project directory. Restart Aura.</p>
            <p>For a private HTTPS model server, configure <code>COMPANION_OLLAMA_URL</code> on this host.</p>
          </div>}
          {inventory && <>
            <label className="block">Local history
              <select className={input} value={chat?.id ?? ""} disabled={locked} onChange={event => selectChat(history.find(item => item.id === event.target.value))}>
                <option value="">New conversation</option>
                {history.map(item => <option key={item.id} value={item.id}>{item.model} · {item.messages[0]?.content.slice(0, 40)}</option>)}
              </select>
            </label>
            {chat && <button className={button} type="button" disabled={locked || demo} onClick={() => {
              if (window.confirm("Permanently delete this local conversation?")) void run({ op: "forget", id: chat.id });
            }}>Delete conversation</button>}
            <label className="block">Model
              <select className={input} value={selected} disabled={locked || (!!chat && !(inventory.resumeLocal || inventory.sessionMemory))} onChange={event => {
                if (restoreView(inventory,history,event.target.value)) return;
                setChat(undefined);
                setAgent(false); setCouncil(""); setSelected(event.target.value); setError(""); setNotice(""); setPartial("");
              }}>
                {!model && <option value={selected}>{selected || "No models"}</option>}
                {inventory.models.map(item => <option key={item.name} value={item.name}>{item.name}{item.name === inventory.recommended ? " · Recommended" : ""} · {item.installed ? "Installed" : bytes(item.size)}</option>)}
              </select>
            </label>
            {inventory.sessionMemory && <div className="text-xs text-cc-muted">
              <p>Each model keeps its own chat. Private notes save automatically for /prime.</p>
              {chat?.memory && <details><summary className={focus + " cursor-pointer py-2"}>Saved session notes</summary>
                <p className="whitespace-pre-wrap">{chat.memory}</p></details>}
            </div>}
            {model && <>
              <div className="text-cc-muted">
                <p>{bytes(model.size)} · {model.fit === "likely" ? "Likely to fit" : model.fit === "limited" ? "Limited resources" : "Fit unknown"}</p>
                {inventory.recommended === model.name && <p className="font-medium text-cc-fg">
                  Recommended for this host · {model.installed ? "already installed" : "estimated to fit memory and disk"}
                </p>}
                {hardware && !inventory.remote && /intel.*core/i.test(hardware.cpu) &&
                  <p>Intel CPU inference can be slow. Try a smaller model if replies take too long.</p>}
                {!model.installed && !inventory.remote && <>
                  {!!model.cached && <p className="text-cc-fg">{diskGB(model.cached)} saved · ~{diskGB(Math.max(0, model.size - model.cached))} left</p>}
                  {hardware?.freeDisk != null && <p>{diskGB(hardware.freeDisk)} free now on model volume · ~{diskGB(Math.max(0, model.size - (model.cached ?? 0)) + 1e9)} needed including 1 GB reserve</p>}
                </>}
                <p id="local-model-reason" className={tooLarge ? "text-cc-fg font-medium" : undefined}>{model.reason}</p>
                {model.installed && <p>{model.tools === true ? "Tools supported" : model.tools === false ? "Chat only" : "Tool support unverified"}</p>}
              </div>
              {ready && model.digest && <button type="button" className={button + " me-2 mb-2 border border-cc-border"}
                disabled={locked || demo} onClick={() => void run({ op: "benchmark", model: model.name, digest: model.digest! })}>
                Test speed
              </button>}
              <button type="button" aria-describedby={tooLarge ? "local-model-reason" : undefined} disabled={locked || demo || !inventory.available || tooLarge} className={button + " border border-cc-border"} onClick={() => {
                const prompt = model.installed ? "Remove " + model.name + " from " + inventory.host + "? Saved history stays."
                  : (model.cached ? "Resume " : "Download ") + model.name + " (" + bytes(model.size) + ") to " + inventory.host + "? This requires internet access.";
                if (window.confirm(prompt)) void run({ op: model.installed ? "remove" : "pull", model: model.name });
              }}>{model.installed ? "Remove model" : busy === "pull" ? "Downloading…" : model.cached ? "Resume download" : "Download model"}</button>
            </>}
            {(inventory.reviewers || inventory.councilPipeline) && <div className="space-y-1">
              <label className="block">Council Mode
                <select aria-label="Council Mode" aria-describedby="council-scope" className={input}
                  value={council} disabled={locked || demo}
                  onChange={event => setCouncil(event.target.value as CouncilMode)}>
                  <option value="">Solo · local only</option>
                  {inventory.councilPipeline && <option value="full" disabled={!isQwen(selected)}>Full Local · Qwen</option>}
                  {(["codex", "claude"] as const).map(id => (
                    <optgroup key={id} label={id === "codex" ? "Codex review" : "Claude review"}
                      disabled={!inventory.reviewers?.includes(id) || !isQwen(selected)}>
                      <option value={id}>Lite · Qwen + {id === "codex" ? "Codex" : "Claude"}</option>
                      {inventory.councilPipeline && <option value={"hybrid-" + id}>Hybrid · Qwen + {id === "codex" ? "Codex" : "Claude"}</option>}
                    </optgroup>
                  ))}
                </select>
              </label>
              <p id="council-scope" className="text-xs text-cc-muted">
                {!isQwen(selected) ? "Select Qwen to use Council. In an existing chat, start a new conversation first."
                  : !canReview ? "The selected Council mode is unavailable. Check your reviewer CLI or choose Solo."
                  : pipeline === "full" ? "Run Council commands on the selected Ollama host. No external reviewer."
                  : pipeline === "hybrid" ? `Qwen runs Council commands. ${reviewerLabel} reviews shared results. Sharing code and project data requires confirmation and may cost extra.`
                  : reviewer ? "External review of your question and final answer. Requires sign-in and may cost extra."
                  : inventory.councilPipeline ? "Full Local and Hybrid unlock Council commands. Lite reviews answers only."
                  : "Optional · review Qwen answers with a second model."}
              </p>
            </div>}
            <label className="block">Project on the Aura host
              <input className={input} aria-invalid={outsideRoot} aria-describedby={root ? "local-root" : undefined} value={project} disabled={locked || !!chat} onChange={event => setProject(event.target.value)} />
            </label>
            {root && <div id="local-root" className="text-xs text-cc-muted [overflow-wrap:anywhere]">
              {outsideRoot ? "Outside the allowed workspace. Choose this folder or a subfolder." : "Allowed workspace"} <code>{root}</code>
            </div>}
          </>}
        </aside>
        <section aria-label="Local conversation" className="flex-1 flex flex-col min-w-0 min-h-[55dvh] md:min-h-0 p-4 gap-3">
          {chat && <p className="text-xs text-cc-muted">{chat.model} · {chat.host} · {chat.cwd}</p>}
          {mismatch && <p role="alert">This conversation needs its original model and host. Select New conversation to use another model.</p>}
          <div className="flex-1 overflow-auto max-h-[50dvh] md:max-h-none space-y-4" ref={feed}
            onScroll={event => {
              const area = event.currentTarget;
              follow.current = area.scrollHeight - area.clientHeight - area.scrollTop < 40;
            }}>
            {!chat && !busy && <p className="text-cc-muted">{pipeline
              ? "Start with /prime, then /spec-writer. Add up to four @file.ts paths to a review or test audit. Approve each read. Large files use excerpts. /test-architect audits only. Run tests separately with /test in Agent."
              : reviewer ? "Council · Qwen writes the answer. " + reviewerLabel + " reviews it independently. Each send requires confirmation." : "No token fees. Local messages go to the selected Ollama host. Aura saves history on this installation and never switches to a cloud model."}</p>}
            {chat?.messages.map((item, index) => <div key={index}>
              <p className="text-xs text-cc-muted">{item.role === "user" ? "You" : item.role === "tool" ? "Tool · " + (item.toolName ?? "Result") : chat.model}{item.interrupted && " · Interrupted"}</p>
              {item.call && <p className="text-sm">Requested {item.call.name}</p>}
              {item.toolName === "test"
                ? <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-cc-sidebar p-3 text-xs" tabIndex={0} aria-label="Test output">{item.content}</pre>
                : <p dir="auto" className="whitespace-pre-wrap">{item.content}</p>}
              {item.review && <div className="mt-3 border-l-2 border-cc-primary pl-3">
                <p className="text-xs font-medium">Council · {item.review.reviewer === "codex" ? "Codex" : "Claude"} review</p>
                <p role={item.review.failed ? "alert" : undefined} dir="auto" className="whitespace-pre-wrap">{item.review.text}</p>
              </div>}
            </div>)}
            {partial && <p dir="auto" className="whitespace-pre-wrap">{partial}</p>}
          </div>
          <div role="status" className="text-cc-muted">
            {busy === "check" ? "Checking Ollama…" : busy === "send" || busy === "decision" || busy === "benchmark" ? [busy === "benchmark" ? "Testing speed…" : "Generating…", progress?.status].filter(Boolean).join(" · ") : busy ? progress?.status || "Working…" : notice}
          </div>
          {pipeline && busy !== "pull" && !!progress?.total && <progress className="w-full" aria-label="Council progress"
            max={progress.total} value={progress.completed ?? 0} />}
          {busy === "pull" && <DownloadProgress progress={progress} rate={rate} />}
          {error && <p role="alert">{error}</p>}
          {(busy === "send" || busy === "decision" || busy === "benchmark" || busy === "pull") && <button className={button} type="button" onClick={() => operation.current?.abort()}>Stop</button>}
          {proposal && chat && <div role="group" aria-label="Review action" tabIndex={-1} ref={review} className="border-t border-cc-border pt-2 space-y-2 max-h-[48dvh] overflow-auto">
            <h3 className="font-medium">Review {proposal.name}</h3>
            <p>Project · {chat.cwd}</p>
            <pre dir="ltr" className="whitespace-pre-wrap text-xs bg-cc-sidebar p-2 rounded-lg">{proposal.details}</pre>
            {proposal.name === "test" && <TestWarning />}
            {pipeline === "hybrid" && proposal.name !== "learn" && proposal.name !== "test" && <p>Approved tool output may be shared with {reviewerLabel} for this review.</p>}
            <p>One action only · expires in 5 minutes. {proposal.name === "test" ? "The exit code and output stay in local history." : "Your assistant will continue after your decision."}</p>
            <div className="flex gap-2 flex-wrap">
              {[false, true].map(approve => <button key={String(approve)} type="button"
                disabled={!!busy || demo} className={approve ? primary : button}
                onClick={() => void run({ op: "decision", id: chat.id, proposalId: proposal.id, approve, ...(approve && proposal.name === "test" ? {confirmTest:true} : {}) })}>
                {approve ? proposal.name === "test" ? "Run test once" : proposal.name === "learn" ? "Save lesson" : "Approve once" : "Decline"}
              </button>)}
            </div>
          </div>}
          {inventory && !proposal && <div className="space-y-2">
            {!ready && !mismatch && <p className="text-cc-muted">Install and verify a local model before sending.</p>}
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="Local mode" className="flex rounded-lg bg-cc-sidebar p-1">
                {[false,true].map(value => <button key={String(value)} type="button" aria-pressed={agent === value}
                  className={button + (agent === value ? " bg-cc-card shadow-sm" : " text-cc-muted")}
                  disabled={locked || demo || (value && model?.tools === false)}
                  onClick={() => setAgent(value)}>{value ? "Agent" : "Chat"}</button>)}
              </div>
              <span className="text-xs text-cc-muted">{agent ? "Each action needs approval" : pipeline ? "Council commands · file access requires approval" : "Text only · no tools"}</span>
            </div>
            {inventory.testCommands && (agent || model?.tools === false) && !busy && <div className="flex items-center gap-2 text-xs text-cc-muted">
              <button type="button" className={button + " border border-cc-border"} disabled={demo}
                onClick={() => { if (!testCommand) setDraft("/test " + draft); editor.current?.focus(); }}>Run tests</button>
              <span>Type /test followed by your command. Review it before execution.</span>
            </div>}
            {pipeline && !busy && <CouncilCommands onPick={name => {
              const text = stages.some(([key]) => key === command)
                ? draft.trimStart().slice(command.length).trimStart() : draft;
              setDraft(name + " " + text);
              editor.current?.focus();
            }} />}
            {outsideRoot && <div className="flex flex-wrap items-center gap-2 text-sm">
              <span role="alert">This folder is outside the workspace. Aura cannot scan your home folder.</span>
              <button type="button" className={button + " border border-cc-border"} disabled={locked} onClick={restoreProject}>
                Use allowed folder
              </button>
            </div>}
            {commandHint && <p role="status" className="text-xs text-cc-muted">{commandHint}</p>}
            <textarea className={input + " py-2 resize-y"} ref={editor} rows={3} value={draft} aria-label="Local message"
              placeholder="Ask your local model…" disabled={!!busy || demo}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  send();
                }
              }} />
            <div className="flex flex-wrap items-center justify-end gap-2">
              {pipeline && <span className="mr-auto text-xs text-cc-muted">{external ? "Hybrid · external review" : localStage && reviewer ? "Local step · no external review" : "Full Local · Qwen"}</span>}
              <button type="button" className={primary} onClick={send} disabled={outsideRoot || !ready || (!testCommand && !canReview) || !!commandHint || locked || !project.trim() || !draft.trim() || demo}>{testCommand ? "Preview command" : external ? "Send + " + reviewerLabel + " review" : "Send locally"}</button>
            </div>
          </div>}
        </section>
      </div>
    </div>
  );
  if (inline) return <div data-testid="local-workspace" className="ph-no-capture ph-mask w-full h-full min-h-0 text-cc-fg bg-cc-bg text-sm [overflow-wrap:anywhere]">{content}</div>;
  return <dialog ref={dialog} aria-label="Local AI" onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => event.stopPropagation()}
    className="ph-no-capture ph-mask m-auto w-full max-w-none h-dvh max-h-none sm:max-w-4xl sm:h-[85dvh] sm:rounded-xl bg-cc-card text-cc-fg text-sm backdrop:bg-black/50 [overflow-wrap:anywhere]">{content}</dialog>;
}


// Keep the live region for phase changes only, not every byte update.
export function DownloadProgress({ progress, rate }: { progress?: Progress; rate: string }) {
  return <>
          {!!progress?.total && <p className="text-xs tabular-nums text-cc-fg">
            Layer · {Math.min(100, Math.floor(100 * (progress.completed ?? 0) / progress.total))}% · {diskGB(progress.completed ?? 0)} / {diskGB(progress.total)}
            {rate && progress.completed !== progress.total && " · " + rate}
          </p>}
          {<progress className="w-full" aria-label="Model download"
            max={progress?.total || undefined} value={progress?.total ? progress.completed ?? 0 : undefined} />}
  </>;
}
