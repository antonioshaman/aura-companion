import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerExplorerRoutes } from "./explorer-routes.js";

describe("session explorer", () => {
  let app: Hono;
  let base: string;
  let cwd: string;
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "explorer-")));
    cwd = join(base, "repo");
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "src", "例.ts"), "current work");
    writeFileSync(join(base, "outside"), "another project");
    app = new Hono();
    registerExplorerRoutes(app, id => id === "missing" ? undefined :
      { cwd, containerId: id === "container" ? "docker" : undefined }, [base]);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));
  function request(op: string, path = "", query = "", id = "live") {
    return app.request("/sessions/" + id + "/explorer?" + new URLSearchParams({ op, path, query }));
  }

  // Scope is derived from the session even when another folder is an allowed base.
  it("supports lazy listing, search and inert downloads", async () => {
    expect(await (await request("list")).json()).toMatchObject({ entries: [{ path: "src", directory: true }] });
    expect(await (await request("search", "", "例")).json()).toMatchObject({ entries: [{ path: "src/例.ts" }] });
    const file = await request("file", "src/例.ts");
    expect(file.headers.get("content-disposition")).toContain("attachment");
    expect(file.headers.get("cache-control")).toContain("no-store");
    expect(await file.text()).toBe("current work");
    expect((await request("file", "src/例.ts", "", "missing")).status).toBe(404);
    expect((await request("list", "", "", "container")).status).toBe(403);
  });

  // A launch cwd must not turn a sensitive directory into a fresh root.
  it("denies hidden credential roots and paths outside the allowed bases", async () => {
    for (const name of [".ssh", ".secrets", ".git", "credentials"]) {
      cwd = join(base, name);
      mkdirSync(cwd);
      expect((await request("list")).status).toBe(403);
    }
    cwd = "/root";
    expect((await request("list")).status).toBe(403);
  });

  // Even intermediate links, linked roots and multiple names for one inode are unsafe.
  it("rejects links and traversal", async () => {
    symlinkSync(base, join(cwd, "escape"));
    symlinkSync(join(base, "outside"), join(cwd, "filelink"));
    linkSync(join(base, "outside"), join(cwd, "hardlink"));
    for (const path of ["../outside", "/etc/passwd", "src/../../outside", "escape/outside", "filelink", "hardlink"]) {
      expect((await request("file", path)).ok).toBe(false);
    }
    expect((await request("zip")).ok).toBe(false);
    symlinkSync(cwd, join(base, "alias"));
    cwd = join(base, "alias", "src");
    expect((await request("file", "例.ts")).ok).toBe(false);
  });

  // ZIP contains live edits, never HEAD, excluded paths or internal Council state.
  it("applies Git exclusions and Council policy across operations", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    git("init", "-q");
    writeFileSync(join(cwd, ".gitignore"), "private/\n.council/\n");
    mkdirSync(join(cwd, "private"));
    mkdirSync(join(cwd, ".council", "reviews"), { recursive: true });
    writeFileSync(join(cwd, ".council/reviews/info.md"), "report");
    for (const path of ["private/info", ".env", "id_rsa", "key.pem", "credentials.json"]) {
      writeFileSync(join(cwd, path), "forbidden");
      expect((await request("file", path)).ok).toBe(false);
    }
    expect(await (await request("file", ".council/reviews/info.md")).text()).toBe("report");
    expect(await (await request("search", "", "private")).json()).toMatchObject({ entries: [], git: true });
    const response = await request("zip");
    expect(response.status).toBe(200);
    const archive = Buffer.from(await response.arrayBuffer()).toString("utf8");
    expect(archive).toContain("current work");
    expect(archive).not.toMatch(/forbidden|report/);
  });

  // The parent repository cannot classify files inside a nested Git boundary.
  it.each(["directory", "file", "symlink"])("isolates nested .git %s markers", async kind => {
    const nested = join(cwd, "nested");
    mkdirSync(nested);
    const marker = join(nested, ".git");
    if (kind === "directory") mkdirSync(marker);
    else if (kind === "file") writeFileSync(marker, "gitdir: ../modules/sub");
    else symlinkSync(join(base, "missing"), marker);
    writeFileSync(join(nested, "leak.txt"), "forbidden");
    for (const op of ["list", "search", "zip"]) {
      const response = await request(op);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toMatch(/nested|leak|forbidden/);
      expect((await request(op, "nested")).status).toBe(403);
    }
    expect((await request("file", "nested/leak.txt")).status).toBe(403);
  });

  // Operators may place isolated worktrees outside the generic filesystem bases.
  it("allows only repo/slug under the configured worktree root", async () => {
    vi.stubEnv("COMPANION_WORKTREES_DIR", join(base, "worktrees"));
    try {
      app = new Hono();
      registerExplorerRoutes(app, () => ({ cwd }), []);
      cwd = join(base, "worktrees", "repo", "slug");
      mkdirSync(cwd, { recursive: true });
      expect((await request("list")).status).toBe(200);
      for (const tail of ["", "repo", "repo/.ssh", "repo/slug/child"]) {
        cwd = join(base, "worktrees", tail);
        expect((await request("list")).status).toBe(403);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Repeated failures must release the exclusive archive slot.
  it("bounds reads and refuses detected secrets without returning their bytes", async () => {
    const file = join(cwd, "note.txt");
    writeFileSync(file, ["-----BEGIN", "PRIVATE", "KEY-----"].join(" "));
    expect((await request("file", "note.txt")).status).toBe(403);
    expect((await request("zip")).status).toBe(403);
    truncateSync(file, 16 * 1024 * 1024 + 1);
    expect((await request("file", "note.txt")).status).toBe(413);
    expect((await request("zip")).status).toBe(413);
    writeFileSync(file, "safe");
    expect((await request("zip")).status).toBe(200);
  });
});
