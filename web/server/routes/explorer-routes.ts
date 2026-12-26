import { constants as fs } from "node:fs";
import { lstat, open, opendir, realpath, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import type { Hono } from "hono";
import { getWorktreesBaseDir } from "../worktree-isolation.js";
import { COMPANION_HOME } from "../paths.js";
import { redactSecretsInText } from "../secret-redaction.js";
import { gitStatus, makeZip } from "./explorer-tools.js";

type Workspace = { cwd: string; containerId?: string; containerCwd?: string };
type Entry = { path: string; directory: boolean; status?: string };
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 2000;
const MAX_VISITS = 25000;
const linux = process.platform === "linux";
const directoryFlags = fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW;
class Limit extends Error {}
class Denied extends Error {}

function safeName(name: string): boolean {
  return !!name && !name.startsWith(".")
    && !/[\\/:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]|[. ]$/u.test(name)
    && !/^(?:node_modules|vendor|dist|coverage|__pycache__|id_(?:rsa|ed25519|ecdsa|dsa).*|authorized_keys|kubeconfig|netrc)$/i.test(name)
    && !/(?:^|[_.-])(?:env|secrets?|credentials?|private[-_]?key|service[-_]?account|passwords?|tokens?|auth\.json)(?:[_.-]|$)/i.test(name)
    && !/\.(?:pem|pfx|p12|key|keystore|jks|kdbx|sqlite3?|db|bak|log)$/i.test(name);
}

// A client can choose the launch cwd. Check that boundary independently of
// the request path, including when a broad parent is an allowed base.
function workspaceAllowed(root: string, bases: string[]): boolean {
  if (["/", "/root", homedir(), "/home", "/tmp", "/var/tmp"].includes(root)) return false;
  const worktrees = resolve(getWorktreesBaseDir());
  if (root === worktrees) return false;
  if (root.startsWith(worktrees + "/")) {
    const tail = root.slice(worktrees.length + 1).split("/");
    return tail.length === 2 && tail.every(safeName);
  }
  if (root === resolve(COMPANION_HOME) || root.startsWith(resolve(COMPANION_HOME) + "/")) return false;
  const parts = root.slice(1).split("/");
  if (!parts.every((name, i) => safeName(name) ||
      (name === ".claude" && parts[i + 1] === "worktrees" && !!parts[i + 2]))) return false;
  return bases.some(base => root === resolve(base) || root.startsWith(resolve(base) + "/"));
}

function allowed(path: string, statuses: Map<string, string> | null): boolean {
  const parts = path.split("/");
  if (path.length > 2048 || parts.length > 32) return false;
  if (parts[0] === ".council") {
    return parts.length === 1 || (["plan-output", "review-output", "reviews", "checkpoints"].includes(parts[1])
      && parts.slice(1).every(safeName));
  }
  return parts.every((name, i) => safeName(name) && statuses?.get(parts.slice(0, i + 1).join("/")) !== "!");
}

type Directory = { handle: FileHandle; absolute: string };
function location(dir: Directory) {
  return linux ? "/proc/self/fd/" + dir.handle.fd : dir.absolute;
}

// Linux resolves every descendant relative to an open directory. Also verify the
// canonical path and descriptor identity on platforms without procfs.
async function verify(handle: FileHandle, absolute: string) {
  const actual = await handle.stat();
  if (await realpath(absolute) !== absolute) throw new Denied();
  const expected = await stat(absolute);
  if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Denied();
  return actual;
}

// Parent Git status has no visibility into a submodule's ignored files.
// Even a dangling .git symlink marks a boundary.
async function nestedRepository(directory: string): Promise<boolean> {
  try {
    await lstat(directory + "/.git");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function withDirectory<T>(parent: Directory | null, name: string, run: (dir: Directory) => Promise<T>) {
  const absolute = parent ? parent.absolute + "/" + name : name;
  const handle = await open(parent ? location(parent) + "/" + name : name, directoryFlags);
  try {
    await verify(handle, absolute);
    const dir = { handle, absolute };
    if (parent && await nestedRepository(location(dir))) throw new Denied();
    return await run(dir);
  } finally {
    await handle.close();
  }
}

async function readSafe(dir: Directory, name: string, remaining: number) {
  const handle = await open(location(dir) + "/" + name, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
  try {
    const before = await verify(handle, dir.absolute + "/" + name);
    if (!before.isFile() || before.nlink !== 1) throw new Denied();
    if (before.size > remaining) throw new Limit();
    // Never use readFile here. A growing file must not bypass the size check.
    const data = Buffer.alloc(before.size);
    for (let offset = 0; offset < data.length;) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Denied();
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== before.size || after.ctimeMs !== before.ctimeMs) throw new Denied();
    const text = data.toString("utf8");
    if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(text) || redactSecretsInText(text) !== text) throw new Denied();
    return data;
  } finally {
    await handle.close();
  }
}

function attachment(data: Buffer, name: string, zip = false) {
  return new Response(new Uint8Array(data), { headers: {
    "Content-Type": zip ? "application/zip" : "application/octet-stream",
    "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/['()*]/g, ch => "%" + ch.charCodeAt(0).toString(16)),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Cache-Control": "private, no-store",
  } });
}

export function registerExplorerRoutes(api: Hono, getSession: (id: string) => Workspace | undefined,
  bases = [homedir(), process.cwd(), ...(process.env.COMPANION_FS_ALLOWED_BASES ?? "").split(":").filter(isAbsolute)]) {
  let active = 0;
  let archiving = false;
  api.get("/sessions/:id/explorer", async c => {
    c.header("Cache-Control", "private, no-store");
    const session = getSession(c.req.param("id"));
    if (!session) return c.json({ error: "Session unavailable" }, 404);
    const root = resolve(session.cwd || "/");
    if (session.containerId || session.containerCwd || !isAbsolute(session.cwd) || !workspaceAllowed(root, bases)) {
      return c.json({ error: "Workspace unavailable" }, 403);
    }
    const { op = "list", path = "", query = "" } = c.req.query();
    const zip = op === "zip";
    if (!["list", "file", "search", "zip"].includes(op) || query.length > 256 || (op === "file" && !path)) {
      return c.json({ error: "Invalid request" }, 400);
    }
    if (path && !allowed(path, null)) return c.json({ error: "Path unavailable" }, 403);
    if (active >= 4 || (zip && archiving)) return c.json({ error: "Explorer busy. Retry shortly." }, 429);
    active++;
    if (zip) archiving = true;
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(zip ? 20000 : 8000)]);
    try {
      return await withDirectory(null, root, async workspace => {
        signal.throwIfAborted();
        const statuses = await gitStatus(root, signal);
        if (path && !allowed(path, statuses)) throw new Denied();
        const entries: Entry[] = [];
        const files: { path: string; data: Buffer }[] = [];
        const needle = query.trim().toLowerCase();
        let remaining = MAX_BYTES;
        let visited = 0;
        let truncated = false;
        const seen = new Set<string>();
        const visitedFolders = new Set<string>();
        const add = (relative: string, directory: boolean, status?: string) => {
          if (op === "search" && !relative.toLowerCase().includes(needle)) return;
          if (entries.length >= (op === "search" ? 300 : 2000)) { truncated = true; return; }
          seen.add(relative);
          entries.push({ path: relative, directory, status });
        };

        async function walk(dir: Directory, prefix: string): Promise<void> {
          visitedFolders.add(prefix);
          const stream = await opendir(location(dir));
          for await (const item of stream) {
            signal.throwIfAborted();
            if (++visited > MAX_VISITS || truncated) { truncated = true; break; }
            const relative = prefix + item.name;
            if (!allowed(relative, statuses) || (!item.isDirectory() && !item.isFile())) continue;
            if (relative.startsWith(".council") && (zip || (item.isFile() && !/\.(md|json)$/i.test(relative)))) continue;
            if (item.isDirectory() && await nestedRepository(location(dir) + "/" + item.name)) continue;
            if (!zip) add(relative, item.isDirectory(), statuses?.get(relative));
            if (item.isDirectory() && op !== "list") {
              await withDirectory(dir, item.name, child => walk(child, relative + "/"));
            } else if (item.isFile() && zip) {
              if (files.length >= MAX_FILES) throw new Limit();
              const data = await readSafe(dir, item.name, remaining);
              remaining -= data.length;
              files.push({ path: relative.slice(path ? path.length + 1 : 0), data });
            }
          }
          if (!linux) await verify(dir.handle, dir.absolute);
        }

        const parts = path ? path.split("/") : [];
        async function visit(dir: Directory, index: number): Promise<Response> {
          signal.throwIfAborted();
          if (op === "file" && index === parts.length - 1) {
            if (path.startsWith(".council") && !/\.(md|json)$/i.test(path)) throw new Denied();
            return attachment(await readSafe(dir, parts[index], MAX_BYTES), parts[index]);
          }
          if (index < parts.length) return withDirectory(dir, parts[index], child => visit(child, index + 1));
          const prefix = path ? path + "/" : "";
          await walk(dir, prefix);
          signal.throwIfAborted();
          if (zip) {
            if (truncated) throw new Limit();
            if (!files.length) throw new Denied();
            return attachment(makeZip(files), (basename(path) || "workspace") + ".zip", true);
          }
          for (const [relative, status] of statuses ?? []) {
            if (truncated) break;
            if (!visitedFolders.has(relative.slice(0, relative.lastIndexOf("/") + 1))) continue;
            if (status !== "D" || !relative.startsWith(prefix) || seen.has(relative) ||
                (op === "list" && relative.slice(prefix.length).includes("/")) || !allowed(relative, statuses)) continue;
            add(relative, false, status);
          }
          entries.sort((a,b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path));
          return c.json({ entries, truncated, git: statuses !== null });
        }
        return visit(workspace, 0);
      });
    } catch (error) {
      if (signal.aborted) return c.json({ error: "Explorer request timed out" }, 408);
      if (error instanceof Limit) return c.json({ error: "Limit exceeded. Choose a smaller file or folder." }, 413);
      if (error instanceof Denied) {
        const message = zip
          ? "Archive blocked by restricted or changing content. Try a smaller folder."
          : "Restricted or changing content";
        return c.json({ error: message }, 403);
      }
      return c.json({ error: "File or workspace unavailable" }, 404);
    } finally {
      active--;
      if (zip) archiving = false;
    }
  });
}
