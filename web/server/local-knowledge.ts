import { randomUUID } from "node:crypto";
import { constants as flags, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { validateWorkspace } from "./local-tools.js";
import { redactSecretsInText } from "./secret-redaction.js";

// These are the only hidden project files exposed by /prime. No globbing,
// archive traversal, model-selected filenames or access to the host Aura KB.
const stores = ["patterns", "gotchas", "decisions", "anti-patterns", "codebase-facts", "api-behaviors"];
const maxStore = 1024 * 1024;
const invalid = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]/u;
const unavailable = () => new Error("Cannot safely access the project knowledge store.");
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

// KB entries may contain short assignments below the general logger's
// entropy threshold. Mask those too before indexing, displaying or saving.
export function redactKnowledge(text: string) {
  return redactSecretsInText(text)
    .replace(/(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[^\s,;"']+/gi, "$1[REDACTED]")
    .replace(/((?:password|passwd|api[_-]?key|secret|token|credential)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]");
}

function clean(text: string) {
  return redactKnowledge(text).replace(/\s+/gu, " ");
}

async function withStore<T>(cwd: string, write: boolean, use: (base: string, verify: () => Promise<void>) => Promise<T>) {
  const handles: FileHandle[] = [];
  const directories: [string, Stats][] = [];
  const verify = async () => {
    for (const [path, info] of directories) {
      if (!same(info, await lstat(path)) || await realpath(path) !== path) throw unavailable();
    }
  };
  try {
    let path = await validateWorkspace(cwd, cwd);
    let base = path;
    for (const segment of ["", ".agents", "knowledge"]) {
      path = join(path, segment);
      const target = join(base, segment);
      if (segment && write) {
        await verify();
        await mkdir(target, {mode: 0o700}).catch(error => {
          if (error.code !== "EEXIST") throw error;
        });
      }
      const dir = await open(target, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
      handles.push(dir);
      directories.push([path, await dir.stat()]);
      await verify();
      base = process.platform === "linux" ? "/proc/self/fd/" + dir.fd : path;
    }
    return await use(base, verify);
  } catch {
    // Filesystem errors can contain private paths.
    throw unavailable();
  } finally {
    await Promise.all(handles.map(handle => handle.close()));
  }
}

async function withFile<T>(path: string, write: boolean, verify: () => Promise<void>,
    use: (file: FileHandle, text: string) => Promise<T>) {
  await verify();
  const expected = await lstat(path).catch(error => {
    if (write && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (expected && (!expected.isFile() || expected.nlink !== 1)) throw unavailable();
  const mode = write ? flags.O_RDWR | flags.O_APPEND | (expected ? 0 : flags.O_CREAT | flags.O_EXCL) : flags.O_RDONLY;
  const file = await open(path, mode | flags.O_NOFOLLOW | flags.O_NONBLOCK, 0o600);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > maxStore || (expected && !same(info, expected))) throw unavailable();
    const data = Buffer.alloc(info.size);
    if (info.size && (await file.read(data, 0, info.size, 0)).bytesRead !== info.size) throw unavailable();
    await verify();
    if ((await file.stat()).ctimeMs !== info.ctimeMs || !same(info, await lstat(path))) throw unavailable();
    return await use(file, data.toString("utf8"));
  } finally { await file.close(); }
}

function entries(text: string) {
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (!line || line.length > 16384) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row.fact === "string" && !row.archivedAt) rows.push(row);
    } catch { /* Skip malformed rows, preserving adjacent entries. */ }
  }
  return rows;
}

export async function readKnowledge(cwd: string, focus: string): Promise<string> {
  const terms = focus.toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.slice(0, 20) ?? [];
  return withStore(cwd, false, async (base, verify) => {
    const matches: { score: number; line: string }[] = [];
    for (const store of stores) {
      const rows = await withFile(join(base, store + ".jsonl"), false, verify,
        async (_, text) => entries(text)).catch(() => []);
      for (const row of rows.reverse()) {
        const labels = [row.tags, row.affectedFiles].flat().filter(i => typeof i === "string").join(" ").toLowerCase();
        const line = typeof row.recommendation === "string" && row.recommendation.startsWith(String(row.fact))
          ? row.recommendation : [row.fact, row.recommendation].filter(i => typeof i === "string").join(" ");
        if (invalid.test(line) || line.length > 8000) continue;
        const body = line.toLowerCase();
        const score = terms.reduce((n, t) => n + (labels.includes(t) ? 3 : body.includes(t) ? 1 : 0), 0);
        if (terms.length && !score) continue;
        const id = typeof row.id === "string" && /^[\w-]{1,80}$/.test(row.id) ? row.id : store;
        matches.push({score: score * 2 + Number(row.confidence === "high"), line: "[" + id + "] " + line});
      }
    }
    let output = "";
    for (const match of matches.sort((a,b) => b.score - a.score)) {
      const line = clean(match.line);
      if (Buffer.byteLength(output + line + "\n") <= 8000) output += line + "\n";
    }
    return output.trimEnd();
  }).catch(() => "");
}

// The route approves literal user-supplied /learn text before invoking this.
// Append a single record, never rewrite existing entries or their metadata.
export async function saveLesson(cwd: string, lesson: string): Promise<string> {
  if (!lesson.trim() || invalid.test(lesson) || Buffer.byteLength(lesson) > 4096) throw new Error("Invalid lesson.");
  const text = clean(lesson.trim());
  return withStore(cwd, true, (base, verify) =>
    withFile(join(base, "codebase-facts.jsonl"), true, verify, async (file, previous) => {
      if (entries(previous).some(row => row.recommendation === text || row.fact === text)) {
        return "Lesson already recorded.";
      }
      const now = new Date().toISOString();
      const entry = {
        id: "fact-" + randomUUID(), type: "codebase-fact",
        fact: Array.from(text).slice(0,120).join(""), recommendation: text, confidence: "medium",
        provenance: [{source: "human", reference: "Local /learn", date: now.slice(0,10)}],
        tags: ["local", "council"], affectedFiles: [], createdAt: now, updatedAt: now,
        usageCount: 0, helpfulCount: 0, outdatedReports: 0,
      };
      const record = (previous && !previous.endsWith("\n") ? "\n" : "") + JSON.stringify(entry) + "\n";
      if (Buffer.byteLength(previous) + Buffer.byteLength(record) > maxStore) throw unavailable();
      await file.appendFile(record);
      return "Lesson saved in .agents/knowledge/codebase-facts.jsonl (" + entry.id + ").";
    }));
}
