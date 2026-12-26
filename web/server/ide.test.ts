import { it, expect } from "vitest";
import { mkdtemp, writeFile, rm, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverEditors } from "./ide.js";

// A lock is discovery evidence only. No path, token or unrelated editor is returned.
it("matches project ancestry and ignores symlinks, invalid ports and stale data", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "aura-lock-")));
  try {
    const lock = { workspaceFolders: [dir], pid: process.pid, authToken: "secret", useWebSocket: true, ideName: "VS Code" };
    await writeFile(join(dir, "4500.lock"), JSON.stringify(lock));
    await symlink(join(dir, "4500.lock"), join(dir, "4501.lock"));
    await writeFile(join(dir, "4502.lock"), JSON.stringify({ ...lock, workspaceFolders: [dir + "-other"] }));
    await writeFile(join(dir, "65536.lock"), JSON.stringify(lock));
    await writeFile(join(dir, "4503.lock"), JSON.stringify({ ...lock, running: false }));
    expect(await discoverEditors(dir, dir)).toEqual([{ name: "VS Code", rank: dir.length }]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
