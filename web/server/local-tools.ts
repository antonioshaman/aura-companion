import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as flags, type Stats } from "node:fs";
import { link, lstat, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { redactSecretsInText } from "./secret-redaction.js";
import { COMPANION_HOME } from "./paths.js";

const commands = ["pwd", "git ls-files", "git --version", "git branch --show-current", "git rev-parse --short HEAD"];
const specs = [
  ["list_files", "List one project folder. Use . for the root.", ["path"]],
  ["read_file", "Read a small UTF-8 project file.", ["path"]],
  ["create_file", "Create a new UTF-8 file in an existing folder.", ["path", "content"]],
  ["replace_text", "Replace one unique exact text match in a project file.", ["path", "before", "after"]],
  ["terminal", "Run one permitted read-only command.", ["command"]],
] as const;

export const tools: unknown[] = specs.map(([name, description, required]) => ({
  type: "function",
  function: {
    name, description,
    parameters: {
      type: "object", required, additionalProperties: false,
      properties: Object.fromEntries(required.map(key =>
        [key, key === "command" ? { type: "string", enum: commands } : { type: "string" }])),
    },
  },
}));

const limit = 32 * 1024;
const invalid = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]/u;
export class IgnoreRulesUnavailable extends Error {
  constructor() {
    super("Cannot verify .gitignore rules without a Git repository. Use a Git checkout or a separate test folder.");
  }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Restricted, unsupported or changed local action");
}

function safe(name: string) {
  return !!name && !name.startsWith(".") && !invalid.test(name) && !/[\\/:]|[. ]$/.test(name)
    && !/^(?:node_modules|vendor|id_(?:rsa|ed25519|ecdsa|dsa).*|authorized_keys|kubeconfig|netrc)$/i.test(name)
    && !/(?:^|[_.-])(?:env|secrets?|credentials?|private[-_]?key|service[-_]?account|passwords?|tokens?|auth\.json)(?:[_.-]|$)/i.test(name)
    && !/\.(?:pem|pfx|p12|key|keystore|jks|kdbx|sqlite3?|db|bak|log)$/i.test(name)
    && redactSecretsInText(name) === name;
}

function safeText(value: string) {
  check(Buffer.byteLength(value) <= limit && !invalid.test(value.replace(/[\n\r\t]/g, ""))
    && Buffer.from(value).toString() === value && redactSecretsInText(value) === value
    && !/-----BEGIN [^-]*PRIVATE KEY-----|(?:password|passwd|api[_-]?key|secret|token)["']?\s*[:=]\s*["']?[^\s"']+/i.test(value));
  return value;
}

function under(root: string, path: string) {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

export async function validateWorkspace(root: string, cwd: string): Promise<string> {
  for (const raw of [root, cwd]) {
    check(typeof raw === "string" && isAbsolute(raw) && !invalid.test(raw) && !raw.split(sep).includes(".."));
    const path = resolve(raw);
    check(path !== dirname(path) && !["/root", "/home", "/Users", "/tmp", "/var", "/private", "/var/tmp", "/private/tmp", homedir()].includes(path)
      && !["/etc", "/private/etc", "/dev", "/sys", "/proc", "/boot", "/run", "/System", "/usr", resolve(COMPANION_HOME)].some(dir => under(dir, path))
      && path.split(sep).slice(1).every(safe) && await realpath(path) === path && (await lstat(path)).isDirectory());
  }
  check(under(resolve(root), resolve(cwd)));
  if (resolve(cwd) !== resolve(root)) {
    await projectRepo(resolve(root), resolve(cwd), AbortSignal.timeout(3000));
  }
  return resolve(cwd);
}

async function optional(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

// No shell, user-selected executable, inherited Git overrides or credentials.
async function git(cwd: string, args: string[], signal: AbortSignal) {
  return promisify(execFile)("git", [
    "--no-pager", "-c", "core.quotePath=false", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], {
    cwd, signal, encoding: "utf8", maxBuffer: limit, timeout: 3000, killSignal: "SIGKILL",
    env: { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1", GIT_CEILING_DIRECTORIES: dirname(cwd), GIT_TERMINAL_PROMPT: "0" },
  });
}

// Never follow a gitfile or a parent repository into another workspace.
async function repository(cwd: string) {
  const dir = await optional(join(cwd, ".git"));
  if (!dir) return false;
  check(dir.isDirectory());
  for (const name of ["config", "HEAD", "index", "refs", "objects", "info"]) {
    check(!(await optional(join(cwd, ".git", name)))?.isSymbolicLink());
  }
  return true;
}

// A user may select a nested cwd. Respect ignores inherited from the project
// even when that selected directory contains no repository metadata itself.
async function projectRepo(root: string, cwd: string, signal: AbortSignal) {
  let repo = await repository(root) ? root : undefined;
  let folder = root;
  for (const part of relative(root, cwd).split(sep).filter(Boolean)) {
    folder = join(folder, part);
    if (repo) {
      const prefix = relative(repo, folder);
      check(!(await ignored(repo, [prefix], signal)).size);
    }
    if (await repository(folder)) repo = folder;
  }
  return repo;
}

async function ignored(repo: string | undefined, paths: string[], signal: AbortSignal) {
  if (!paths.length || !repo) return new Set<string>();
  try {
    const { stdout } = await git(repo, ["check-ignore", "--no-index", "--", ...paths], signal);
    const result = stdout.trimEnd().split("\n");
    check(result.every(path => paths.includes(path)));
    return new Set(result);
  } catch (error) {
    if ((error as {code?:number}).code === 1) return new Set<string>();
    throw error;
  }
}

function same(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function read(path: string, expected: Stats) {
  const file = await open(path, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const info = await file.stat();
    check(same(info, expected) && info.isFile() && info.nlink === 1 && info.size <= limit);
    const bytes = Buffer.alloc(info.size);
    check((await file.read(bytes)).bytesRead === info.size && (await file.stat()).ctimeMs === info.ctimeMs);
    return safeText(bytes.toString("utf8"));
  } finally { await file.close(); }
}

type Action = { details: string; execute: (signal: AbortSignal) => Promise<string> };

export async function prepareTool(cwd: string, call: {name: string; args: unknown}, root = cwd): Promise<Action> {
  try {
    return await prepare(await validateWorkspace(root, cwd), call, resolve(root));
  } catch (error) {
    if (error instanceof IgnoreRulesUnavailable) throw error;
    // Filesystem errors can contain private paths. Do not feed them to a model.
    throw new Error("Unsupported local action, inaccessible path or sensitive content");
  }
}

async function prepare(cwd: string, { name, args }: {name: string; args: unknown}, root: string): Promise<Action> {
  const spec = specs.find(([id]) => id === name);
  check(spec && args && typeof args === "object" && !Array.isArray(args));
  const values = args as Record<string, string>;
  check(Object.keys(values).length === spec[2].length &&
    spec[2].every(key => Object.hasOwn(values, key) && typeof values[key] === "string"));
  const { path, before, after, content, command } = values;
  const terminal = name === "terminal";
  const list = name === "list_files";
  const create = name === "create_file";
  const edit = name === "replace_text";
  if (terminal) check(commands.includes(command));
  else check((list && path === ".") || (path.length <= 2048 && path.split("/").length <= 32 && path.split("/").every(safe)));
  const target = terminal ? cwd : join(cwd, path);
  const parent = list || terminal ? target : dirname(target);
  const dir = await lstat(parent);
  check(dir.isDirectory() && await realpath(parent) === parent);
  const expected = await optional(target);
  if (create) check(!expected);
  else if (!terminal && !list) check(expected?.isFile() && expected.nlink === 1 && expected.size <= limit);

  const repo = await projectRepo(root, cwd, AbortSignal.timeout(3000));
  const repoPath = (file: string) => relative(repo ?? cwd, file);
  const verify = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    check(await realpath(parent) === parent && same(dir, await lstat(parent)));
    for (let folder = parent; folder !== cwd; folder = dirname(folder)) {
      check(!await optional(join(folder, ".git")));
    }
    check(await projectRepo(root, cwd, signal) === repo);
    // A project extracted from a ZIP may retain ignore rules but no Git index.
    // Do not guess whether a particular path would have matched.
    if (!terminal || command === "git ls-files") {
      for (let folder = parent; under(root, folder); folder = dirname(folder)) {
        if ((!repo || !under(repo, folder)) && await optional(join(folder, ".gitignore"))) {
          throw new IgnoreRulesUnavailable();
        }
        if (folder === resolve(root)) break;
      }
    }
    if (!terminal && target !== cwd) check(!(await ignored(repo, [repoPath(target)], signal)).size);
  };
  await verify(AbortSignal.timeout(5000));
  let original = "";
  let next = "";
  if (edit) {
    check(expected && before && before !== after);
    original = await read(target, expected);
    const start = original.indexOf(before);
    check(start >= 0 && original.lastIndexOf(before) === start);
    next = safeText(original.slice(0, start) + after + original.slice(start + before.length));
  } else if (create) next = safeText(content);

  const details = JSON.stringify({ cwd, action: name, ...values }, null, 2);
  let consumed = false;
  return { details, async execute(signal) {
    check(!consumed);
    consumed = true;
    try {
      await verify(signal);
      if (terminal) {
        if (command === "pwd") return cwd;
        if (command !== "git --version") check(repo === cwd);
        if (command === "git ls-files") {
          const { stdout } = await git(cwd, ["ls-files", "-z", "--", "."], signal);
          const files = stdout.split("\0").filter(file => file && file.split("/").every(safe));
          const visible: string[] = [];
          for (let i = 0; i < files.length; i += 64) {
            const batch = files.slice(i, i + 64);
            const hidden = await ignored(repo, batch, signal);
            visible.push(...batch.filter(file => !hidden.has(file)));
          }
          return safeText(visible.join("\n"));
        }
        return safeText((await git(cwd, command.split(" ").slice(1), signal)).stdout);
      }
      const handle = await open(parent, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
      try {
        check(same(dir, await handle.stat()));
        const base = process.platform === "linux" ? "/proc/self/fd/" + handle.fd : parent;
        if (list) {
          const entries: string[] = [];
          const stream = await opendir(base);
          let visited = 0;
          for await (const entry of stream) {
            signal.throwIfAborted();
            if (++visited > 500) break;
            if (!safe(entry.name)) continue;
            const item = join(base, entry.name);
            const info = await lstat(item);
            if ((info.isFile() && info.nlink === 1) || (info.isDirectory() && !await optional(join(item, ".git")))) {
              entries.push(relative(cwd, join(parent, entry.name)));
            }
          }
          const skip = await ignored(repo, entries.map(p => repoPath(join(cwd, p))), signal);
          return safeText(JSON.stringify({ paths: entries.filter(p => !skip.has(repoPath(join(cwd, p)))).sort(), truncated: visited > 500 }));
        }
        const file = join(base, basename(target));
        if (!create && !edit) {
          check(expected && expected.ctimeMs === (await lstat(file)).ctimeMs);
          return await read(file, expected);
        }
        // Stage complete bytes before publishing. link() creates without clobbering.
        const tmp = join(base, ".aura-" + randomUUID());
        const stage = await open(tmp, "wx", 0o600);
        try {
          await stage.writeFile(next);
          if (edit && expected) await stage.chmod(expected.mode & 0o777);
          await stage.sync();
          await verify(signal);
          if (edit) {
            check(expected && (await read(file, expected)) === original);
            signal.throwIfAborted();
            await rename(tmp, file);
          } else {
            signal.throwIfAborted();
            await link(tmp, file);
          }
          return "Saved " + path;
        } finally {
          await stage.close();
          await unlink(tmp).catch(() => {});
        }
      } finally { await handle.close(); }
    } catch (error) {
      if (error instanceof IgnoreRulesUnavailable) throw error;
      throw new Error("Local action failed or workspace changed. Review a new proposal.");
    }
  } };
}
