import { constants } from "node:fs";
import { open, opendir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

interface Editor { name: string; rank: number }

// Report owner-controlled local WebSocket locks as hints only. Never contact their ports.
// Never put raw lock data or paths on the wire to the browser.
export async function discoverEditors(cwd: string,
  directory = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "ide")) {
  const editors: Editor[] = [];
  if (!process.getuid || !isAbsolute(cwd)) return editors;
  const uid = process.getuid();
  try {
    const root = await realpath(cwd);
    if (await realpath(directory) !== directory) return editors;
    const owner = await stat(directory);
    if (owner.uid !== uid || owner.mode & 0o022) return editors;
    let count = 0;
    for await (const entry of await opendir(directory)) {
      if (++count > 128) break;
      if (!entry.isFile() || !/^[1-9]\d{3,4}\.lock$/.test(entry.name)) continue;
      const port = Number(entry.name.split(".")[0]);
      if (port < 1024 || port > 65535) continue;
      try {
        const handle = await open(join(directory, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.uid !== uid || info.mode & 0o022 || info.nlink !== 1 || info.size > 16384) continue;
          const buffer = Buffer.alloc(info.size);
          if ((await handle.read(buffer)).bytesRead !== info.size) continue;
          const { pid, running, transport, useWebSocket, workspaceFolders, ideName } = JSON.parse(buffer.toString());
          if (!Number.isSafeInteger(pid) || pid <= 1 || running === false ||
              !(transport === "ws" || useWebSocket === true) ||
              !Array.isArray(workspaceFolders) || typeof ideName !== "string" ||
              !/^[\p{L}\p{N} ._()+-]{1,64}$/u.test(ideName)) continue;
          process.kill(pid, 0);
          let rank = 0;
          for (const folder of workspaceFolders.slice(0, 64)) {
            if (typeof folder !== "string" || !isAbsolute(folder) || folder === "/") continue;
            const rel = relative(folder, root);
            if (rel === ".." || rel.startsWith("../") || rel.startsWith("/") || await realpath(folder) !== folder) continue;
            rank = Math.max(rank, folder.length);
          }
          if (!rank) continue;
          editors.push({ rank, name: ideName });
        } finally { await handle.close(); }
      } catch { /* Stale or malformed lock */ }
    }
  } catch { /* No local extension */ }
  return editors.sort((a, b) => b.rank - a.rank);
}
