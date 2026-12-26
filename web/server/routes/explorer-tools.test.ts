import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { gitStatus, makeZip } from "./explorer-tools.js";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, {cwd: root});
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "explorer-")); });
afterEach(() => rmSync(root, {force:true, recursive:true}));

// A session may start below a repo's top level. Never return sibling paths,
// even for ignored entries, and preserve exact UTF-8 names in porcelain output.
it("scopes Git paths to the session and includes uncommitted changes", async () => {
  git("init", "-q");
  const sub = join(root, "sub");
  mkdirSync(sub);
  writeFileSync(join(root, ".gitignore"), "private/\n");
  writeFileSync(join(sub, "old"), "old");
  writeFileSync(join(sub, "tracked"), "tracked");
  git("add", ".");
  git("-c", "user.name=Unit", "-c", "user.email=unit@example.org", "commit", "-qm", "base");
  rmSync(join(sub, "old"));
  writeFileSync(join(sub, "tracked"), "changed");
  writeFileSync(join(sub, "тест 🌙"), "new");
  mkdirSync(join(sub, "private"));
  writeFileSync(join(sub, "private", "key"), "hidden");
  writeFileSync(join(root, "outside"), "unrelated");
  expect(await gitStatus(sub, new AbortController().signal)).toEqual(new Map([
    ["tracked", "M"], ["тест 🌙", "A"], ["old", "D"], ["private", "!"],
  ]));
});

// Fail closed on cancellation or executable filters, distinguishing a normal directory.
it("distinguishes no repository from a failed scan", async () => {
  expect(await gitStatus(root, new AbortController().signal)).toBeNull();
  git("init", "-q");
  git("config", "filter.custom.clean", "false");
  await expect(gitStatus(root, new AbortController().signal)).rejects.toThrow("filter");
  await expect(gitStatus(root, AbortSignal.abort())).rejects.toThrow();
});

// Parse independent central offsets and validate the well-known CRC32 test vector.
it("writes UTF-8 ZIP entries with correct CRC and local offsets", () => {
  const zip = makeZip([{path:"empty",data:Buffer.alloc(0)}, {path:"тест/🌙",data:Buffer.from("123456789")}]);
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  expect(zip.readUInt16LE(end+10)).toBe(2);
  const second = zip.readUInt32LE(end+16) + 46 + 5;
  expect(zip.readUInt32LE(second)).toBe(0x02014b50);
  expect(zip.readUInt32LE(second+16)).toBe(0xcbf43926);
  expect(zip.readUInt32LE(second+42)).toBe(35);
  expect(zip.subarray(second+46,end).toString()).toBe("тест/🌙");
});

// Even if an upstream guard changes, ZIP readers must never receive unsafe paths.
it.each(["../file", "a/../b", "/file", "a\\b", "C:foo", "a\0b"])("rejects archive path %s", path => {
  expect(() => makeZip([{path,data:Buffer.alloc(0)}])).toThrow();
});
