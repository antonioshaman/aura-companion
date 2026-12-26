import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";


// The caller bounds concurrency. Never run project hooks, filesystem monitors,
// submodule commands or a shell on the read path. No inherited GIT_DIR/index.
export async function gitStatus(root: string, signal: AbortSignal): Promise<Map<string, string> | null> {
  const run = promisify(execFile);
  const options = {
    cwd: root,
    signal,
    env: { PATH: process.env.PATH, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
    timeout: 3500,
    maxBuffer: 2 * 1024 * 1024,
    killSignal: "SIGKILL" as const,
    encoding: "utf8" as const,
  };
  const git = (...args: string[]) => run("git", [
    "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], options);
  // Porcelain v1 uses repository-relative names even with a subdirectory pathspec.
  let prefix: string;
  try {
    prefix = (await git("rev-parse", "--show-prefix")).stdout.replace(/\n$/, "");
  } catch (error) {
    if ((error as {stderr?:string}).stderr?.startsWith("fatal: not a git repository (or any of the parent directories): .git")) return null;
    throw error;
  }
  // Git can execute a clean filter when comparing a modified file. Refuse
  // repositories with executable local filters rather than invoking one.
  const filters = await git("config", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process)$")
    .catch((error) => {
      if (error.code === 1 && !error.stderr) return { stdout: "" };
      throw error;
    });
  if (filters.stdout) throw new Error("Unsupported Git filter");
  const { stdout } = await git("status", "--porcelain=v1", "-z", "--no-renames",
    "--ignore-submodules=all", "--ignored=matching", "--untracked-files=all", "--", ".");
  const statuses = new Map<string, string>();
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const path = entry.slice(3).replace(/\/$/, "");
    if (!path.startsWith(prefix) || path.includes("\ufffd")) throw new Error("Unexpected Git path");
    const flags = entry.slice(0, 2);
    const status = flags === "!!" ? "!" : flags.includes("D") ? "D"
      : flags.includes("A") || flags === "??" ? "A" : "M";
    statuses.set(path.slice(prefix.length), status);
  }
  return statuses;
}

// ZIP32 STORE: use the already validated, bounded buffers, never reopen a
// filename. Fixed DOS date keeps exports reproducible. No external utilities.
export function makeZip(files: {path:string; data:Buffer}[]): Buffer {
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let directorySize = 0;
  const seen = new Set<string>();
  if (files.length > 2000) throw new Error("Too many entries");
  for (const {path, data} of files) {
    const name = Buffer.from(path);
    if (name.length > 4096 || /[\\:\x00-\x1f]/.test(path) ||
        path.split("/").some(part => !part || part === "." || part === "..") ||
        seen.has(path) || offset + data.length > 32 * 1024 * 1024) {
      throw new Error("Invalid archive entry");
    }
    seen.add(path);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); // UTF-8
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    body.push(header, name, data);
    directory.push(central, name);
    offset += header.length + name.length + data.length;
    directorySize += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...directory, end]);
}
