import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import { api } from "../api.js";
import { useStore } from "../store.js";
import { useDraftField } from "../store/drafts.js";

interface Entry { path: string; directory: boolean; status?: string }
interface Listing { entries: Entry[]; truncated: boolean; git?: boolean }
interface Actions {
  id: string;
  open: (path: string) => void;
  zip: (path: string) => void;
  diff: () => void;
}
const button = "rounded px-2 min-h-11 lg:min-h-8 hover:bg-cc-hover focus-visible:outline-2 focus-visible:-outline-offset-2 cursor-pointer";
const statuses: Record<string, string> = { M: "Modified", D: "Deleted", A: "Added", R: "Renamed", "?": "Untracked", U: "Unmerged" };
const nameOf = (path: string) => path.split("/").pop() || "project";

function Folder({ actions, path, query = "" }: { actions: Actions; path: string; query?: string }) {
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const response = await api.explorer(actions.id, query ? "search" : "list", path, query, signal);
        const result = await response.json();
        if (!signal.aborted) setListing(result);
      } catch (e) {
        if (!signal.aborted) setError((e as Error).message);
      }
    }, query ? 240 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [actions.id, path, query, attempt]);

  if (error) return <p role="alert">{error} <button className={button} onClick={() => { setError(""); retry(attempt + 1); }}>Retry</button></p>;
  if (!listing) return <p role="status" className="p-2">Loading…</p>;
  return <>
    <p role="status" className="text-xs text-cc-muted px-2">
      {listing.truncated ? "Partial results. Refine your search." : query ? `${listing.entries.length} ${listing.entries.length === 1 ? "match" : "matches"}` : !listing.entries.length ? "Empty folder" : ""}
      {listing.git === false && !path && " Git status unavailable."}
    </p>
    {!path && !query && listing.entries.some((entry) => entry.path === ".council" && entry.directory) &&
      <ul className="border-b border-cc-border mb-1"><Row entry={{ path: ".council", directory: true }} full actions={actions} /></ul>}
    <ul>{listing.entries.filter((entry) => entry.path !== ".council" || query).map((entry) => <Row key={entry.path} entry={entry} full={!!query} actions={actions} />)}</ul>
  </>;
}

function Row({ entry, full, actions }: { entry: Entry; full: boolean; actions: Actions }) {
  const [expanded, toggle] = useState(false);
  const { directory, path, status } = entry;
  const deleted = status === "D";
  return <li>
    <div className="flex items-center">
      <button className={`${button} min-w-0 flex-1 flex items-center gap-2 text-left`}
        aria-expanded={directory && !deleted ? expanded : undefined}
        aria-label={status ? `${full ? path : nameOf(path)} ${statuses[status] || status}${deleted ? ", open changes" : ""}` : undefined}
        title={path} onClick={(event) => {
          if (deleted) actions.diff();
          else if (directory) toggle(!expanded);
          else {
            // Safari pointer activation does not focus buttons by default.
            event.currentTarget.focus({ preventScroll: true });
            actions.open(path);
          }
        }}>
        <span aria-hidden className="w-3 shrink-0">{directory ? expanded ? "▾" : "▸" : ""}</span>
        <bdi className="flex-1 [overflow-wrap:anywhere]">{path === ".council" ? "Council reports" : full ? path : nameOf(path)}</bdi>
        {status && <span className="font-mono text-cc-muted">
          <span aria-hidden>{status}</span><span className="sr-only">{statuses[status] || status}{deleted && ", open changes"}</span>
        </span>}
      </button>
      {directory && expanded && !path.startsWith(".council") && <button className={button} aria-label={`Download ZIP of ${path}`} onClick={() => actions.zip(path)}>ZIP</button>}
    </div>
    {expanded && <div className="ml-3 border-l border-cc-border"><Folder path={path} actions={actions} /></div>}
  </li>;
}

// Only object URLs from explicitly supported media are ever embedded.
function Media({ data, path, mime }: { data: Blob; path: string; mime: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(data.slice(0, data.size, mime));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [data, mime]);
  if (!url) return null;
  return <img alt={path} src={url} className="max-w-full mx-auto object-contain" />;
}

// Render only pixels. Browser PDF plug-ins are disabled by iframe sandboxing,
// and embedding untrusted file URLs would also permit active document links.
function PdfPreview({ data }: { data: Blob }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [document, setDocument] = useState<import("pdfjs-dist").PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState("Opening PDF…");
  const unavailable = "PDF preview unavailable. Download to read this file.";
  useEffect(() => {
    let disposed = false;
    let task: import("pdfjs-dist").PDFDocumentLoadingTask | undefined;
    async function open() {
      const [pdf, worker, bytes] = await Promise.all([
        import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url"), data.arrayBuffer(),
      ]);
      if (disposed) return;
      pdf.GlobalWorkerOptions.workerSrc = worker.default;
      task = pdf.getDocument({
        data: bytes, isEvalSupported: false, enableXfa: false, useWasm: false,
        maxImageSize: 8_000_000, canvasMaxAreaInBytes: 32_000_000,
      });
      const result = await task.promise;
      if (!disposed) setDocument(result);
    }
    void open().catch(() => { if (!disposed) setMessage(unavailable); });
    return () => { disposed = true; void task?.destroy().catch(() => {}); };
  }, [data]);
  useEffect(() => {
    if (!document) return;
    let disposed = false;
    let render: import("pdfjs-dist").RenderTask | undefined;
    setMessage("Rendering page…");
    async function draw(doc: import("pdfjs-dist").PDFDocumentProxy) {
      const pdfPage = await doc.getPage(page);
      const target = canvas.current;
      if (disposed || !target) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const viewport = pdfPage.getViewport({ scale: Math.min(2, 2048 / Math.max(base.width, base.height)) });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      render = pdfPage.render({ canvas: target, viewport });
      await render.promise;
      pdfPage.cleanup();
      if (!disposed) setMessage("");
    }
    void draw(document).catch(() => { if (!disposed) setMessage(unavailable); });
    return () => { disposed = true; render?.cancel(); };
  }, [document, page]);
  return <div className="p-2">
    {document && <div className="flex items-center justify-center gap-2">
      <button className={button} disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
      <span aria-live="polite">{page} / {document.numPages}</span>
      <button className={button} disabled={page >= document.numPages} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
    <p role="status">{message}</p>
    <canvas hidden={!!message} aria-label={`PDF page ${page}`} className="mx-auto max-w-full" ref={canvas} />
  </div>;
}

function Content({ data, path }: { data: Blob; path: string }) {
  const [text, setText] = useState<string>();
  const [source, setSource] = useState(false);
  const ext = path.split(".").pop()?.toLowerCase() || "";
  const mime = /^(png|jpeg|jpg|webp|gif|avif)$/.test(ext) ? "image/" + (ext === "jpg" ? "jpeg" : ext) : ext === "pdf" ? "application/pdf" : "";
  useEffect(() => {
    if (!mime && data.size <= 512 * 1024) void data.text().then(setText, () => setText("\0"));
  }, [data, mime]);
  if (mime === "application/pdf") return <PdfPreview data={data} />;
  if (mime) return <Media data={data} path={path} mime={mime} />;
  if (data.size > 512 * 1024 || text?.includes("\0")) return <p className="p-3">Preview unavailable for binary files or text over 512 KiB. Use Download.</p>;
  if (text == null) return <p role="status">Reading…</p>;
  if (!text) return <p className="p-3">Empty file</p>;
  const markdown = /^(md|markdown)$/.test(ext) && data.size <= 128 * 1024;
  return <>
    {markdown && <button className={button} onClick={() => setSource(!source)}>{source ? "Preview" : "Source"}</button>}
    {markdown && !source ?
      <article className="markdown-body mx-auto p-4 [overflow-wrap:anywhere] [&_pre]:overflow-auto">
        <Markdown skipHtml disallowedElements={["img", "a"]} unwrapDisallowed>{text}</Markdown>
      </article> :
      <Suspense fallback={<p role="status">Opening source…</p>}>
        <SourcePreview path={path} text={text} />
      </Suspense>}
  </>;
}

// Keep parsers and the editor out of the directory browser's initial chunk.
const SourcePreview = lazy(async () => {
  const [{ default: CodeMirror }, { EditorView }, { langForPath }] = await Promise.all([
    import("@uiw/react-codemirror"), import("@codemirror/view"), import("./file-view-utils.js"),
  ]);
  function Source({ path, text }: { path: string; text: string }) {
    const dark = useStore((s) => s.darkMode);
    const extensions = useMemo(() => {
      const language = langForPath(path) as import("@codemirror/state").Extension | undefined;
      const base = [EditorView.lineWrapping, EditorView.contentAttributes.of({ "aria-label": "File content" })];
      return language ? [...base, language] : base;
    }, [path]);
    return <CodeMirror value={text} readOnly editable={false} theme={dark ? "dark" : "light"}
      extensions={extensions} basicSetup={{ lineNumbers: true, highlightActiveLine: false }} height="100%" />;
  }
  return { default: Source };
});

function save(data: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

function usePaths(id: string, key: string) {
  const storageKey = `aura:explorer:${id}:${key}`;
  const [paths, setPaths] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
      if (Array.isArray(parsed)) return parsed.filter((p) => typeof p === "string").slice(0, 20);
    } catch { /* Private browsing may disable storage. */ }
    return [];
  });
  return [paths, (path: string, remove = false) => {
    const next = paths.filter((p) => p !== path);
    if (!remove) next.unshift(path);
    next.splice(20);
    setPaths(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep in memory. */ }
  }] as const;
}

export default function ProjectExplorer({ sessionId: id }: { sessionId: string }) {
  const [query, setQuery] = useState("");
  const [revision, refresh] = useState(0);
  const [selected, select] = useState("");
  const [data, setData] = useState<Blob>();
  const [notice, notify] = useState("");
  const [error, fail] = useState("");
  const [favorites, favorite] = usePaths(id, "favorites");
  const [recent, remember] = usePaths(id, "recent");
  const [, setDraft] = useDraftField(id, "text");
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const pending = useRef<AbortController | null>(null);
  const pinned = favorites.includes(selected);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    if (selected) dialog.current?.querySelector("button")?.focus();
  }, [selected]);

  function close() {
    pending.current?.abort();
    dialog.current?.close();
    select("");
    setData(undefined);
    notify("");
    fail("");
    trigger.current?.focus();
  }

  async function load(path: string, zip = false) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    fail("");
    notify(zip ? "Preparing ZIP…" : "Loading file…");
    if (!zip && !selected) {
      trigger.current = document.activeElement as HTMLElement;
      select(path);
      dialog.current?.showModal();
    }
    try {
      const response = await api.explorer(id, zip ? "zip" : "file", path, "", controller.signal);
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      if (zip) save(blob, nameOf(path) + ".zip");
      else { setData(blob); remember(path); }
      notify(zip ? "ZIP ready" : "");
    } catch (e) {
      if (!controller.signal.aborted) { notify(""); fail((e as Error).message); }
    }
  }

  const actions: Actions = {
    id,
    open: load,
    zip: (path) => {
      if (window.confirm("Download current files as ZIP? Restricted files and Council reports are excluded. Review the archive before sharing.")) void load(path, true);
    },
    diff: () => {
      const store = useStore.getState();
      store.setActiveTab("diff");
      store.setTaskPanelOpen(false);
    },
  };
  function addToDraft() {
    const reference = "@" + (/\s|["\\]/.test(selected) ? JSON.stringify(selected) : selected);
    setDraft((text) => text + (text && !/\s$/.test(text) ? " " : "") + reference + " ");
    close();
    const store = useStore.getState();
    store.setActiveTab("chat");
    store.setTaskPanelOpen(false);
    requestAnimationFrame(() => {
      if (useStore.getState().currentSessionId === id) document.querySelector<HTMLElement>('textarea[aria-label="Message input"]')?.focus();
    });
  }

  return <section aria-label="Project explorer" className="min-h-0 flex-1 flex flex-col text-[13px] text-cc-fg bg-cc-sidebar pb-safe">
    <div className="p-2 border-b border-cc-border">
      <input type="search" aria-label="Search project files" placeholder="Find a file…" value={query} maxLength={256}
        onChange={(e) => setQuery(e.target.value)}
        className="w-full bg-cc-card px-2 min-h-11 lg:min-h-8 rounded border border-cc-border text-base lg:text-[13px]" />
      <div className="flex flex-wrap justify-between">
        {query ? <button className={button} onClick={() => setQuery("")}>Clear search</button>
          : <button className={button} onClick={() => refresh(revision + 1)}>Refresh</button>}
        <button className={button} onClick={() => actions.diff()}>Changes</button>
        <button className={button} onClick={() => actions.zip("")}>Project ZIP</button>
      </div>
      {!selected && <><p role="status">{notice}</p>{error && <p role="alert">{error}</p>}</>}
    </div>
    <div className="overflow-y-auto min-h-0 p-2">
      {!query.trim() && <>
        {[{ label: "Favorites", paths: favorites }, { label: "Recent", paths: recent }].map(({ label, paths }) =>
          paths.length > 0 && <details key={label}>
            <summary className={`${button} leading-[44px] lg:leading-8 font-medium`}>{label}</summary>
            <ul>{paths.map((path) => <Row key={path} entry={{ path, directory: false }} full actions={actions} />)}</ul>
          </details>)}
      </>}
      <Folder key={`${revision}:${query.trim()}`} path="" query={query.trim()} actions={actions} />
    </div>
    <dialog ref={dialog} aria-label="File preview" onCancel={(event) => { event.preventDefault(); close(); }}
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
      className="m-auto bg-cc-card text-cc-fg w-full h-dvh max-w-none max-h-none lg:w-[85vw] lg:h-[85dvh] lg:rounded-lg backdrop:bg-black/50 overflow-hidden">
      {selected && <div className="flex flex-col h-full pt-safe pb-safe">
        <div className="border-b border-cc-border px-2 py-1">
          <div className="flex items-center gap-2">
            <button className={button} onClick={close}>Back</button>
            <bdi className="min-w-0 max-h-16 overflow-auto [overflow-wrap:anywhere] font-mono" title={selected}>{selected}</bdi>
          </div>
          {data && <div className="flex flex-wrap">
            <button className={button} aria-pressed={pinned} onClick={() => favorite(selected, pinned)}>{pinned ? "Unfavorite" : "Favorite"}</button>
            <button className={button} onClick={async () => {
              try { await navigator.clipboard.writeText(selected); notify("Path copied"); }
              catch { notify("Clipboard unavailable. Select the path above to copy."); }
            }}>Copy path</button>
            <button className={button} onClick={addToDraft}>Add path to draft</button>
            <button className={button} onClick={() => save(data, nameOf(selected))}>Download</button>
          </div>}
          <p role="status">{notice}</p>
          {error && <p role="alert">{error} <button className={button} onClick={() => load(selected)}>Retry</button></p>}
        </div>
        <div className="overflow-auto min-h-0 flex-1">{data && <Content path={selected} data={data} />}</div>
      </div>}
    </dialog>
  </section>;
}
