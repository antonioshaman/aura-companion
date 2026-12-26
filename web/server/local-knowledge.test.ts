import { afterEach, beforeEach, expect, it } from "vitest";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readKnowledge, saveLesson } from "./local-knowledge.js";

let base: string, cwd: string, store: string, file: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "local-kb-")));
  cwd = join(base, "project");
  store = join(cwd, ".agents", "knowledge");
  file = join(store, "codebase-facts.jsonl");
  await mkdir(cwd);
});
afterEach(() => rm(base, {recursive:true, force:true}));

// A fresh demo project has no hidden directory. Approval creates one store only.
it("appends schema-compatible redacted facts and avoids duplicate writes", async () => {
  expect(await readKnowledge(cwd, "")).toBe("");
  const input = "Работа с файлами\nOPENAI_API_KEY=verysecretcredentials";
  await saveLesson(cwd, input);
  const original = await readFile(file, "utf8");
  expect(original).not.toContain("verysecretcredentials");
  expect(JSON.parse(original)).toMatchObject({type:"codebase-fact", confidence:"medium", helpfulCount:0});
  expect(await saveLesson(cwd, input)).toContain("already");
  await saveLesson(cwd, "Другой урок");
  expect((await readFile(file, "utf8")).startsWith(original)).toBe(true);
  expect(await readKnowledge(cwd,"ФАЙЛАМИ")).toContain("Работа");
  expect(await readKnowledge(cwd,"ФАЙЛАМИ")).not.toContain("Другой");
});

// Only relevant rows of the canonical stores are returned. Existing lines remain byte-identical.
it("filters by file and tag, ignores malformed entries, limits bytes and redacts reads", async () => {
  await mkdir(store, {recursive:true});
  const first = JSON.stringify({fact:"Bridge rules", tags:["protocol"], affectedFiles:["ws.ts"]});
  await writeFile(file, first);
  await saveLesson(cwd, "Only after approval");
  expect(await readFile(file, "utf8")).toContain(first + "\n");
  await writeFile(join(store,"gotchas.jsonl"), "oops\n" + JSON.stringify({fact:"OPENAI_API_KEY=notallowedinoutput"}) + "\n" +
    JSON.stringify({fact:"кошка".repeat(100)}).concat("\n").repeat(25));
  expect(await readKnowledge(cwd,"protocol")).toContain("Bridge rules");
  expect(await readKnowledge(cwd,"ws.ts")).toContain("Bridge rules");
  expect(await readKnowledge(cwd,"API_KEY")).not.toContain("notallowedinoutput");
  const text = await readKnowledge(cwd,"кошка");
  expect(text).toContain("кошка");
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8000);
});

// Reject both leaf aliases and intermediate directory aliases, without changing their targets.
it.each([".agents", "knowledge", "symlink", "hardlink"])("rejects %s escapes", async kind => {
  const outside = join(base,"elsewhere");
  const other = join(outside,"knowledge","codebase-facts.jsonl");
  const original = JSON.stringify({fact:"external"});
  await mkdir(join(outside,"knowledge"), {recursive:true});
  await writeFile(other, original);
  if (kind === ".agents") await symlink(outside, join(cwd,".agents"));
  else if (kind === "knowledge") {
    await mkdir(join(cwd,".agents"));
    await symlink(join(outside,"knowledge"),store);
  } else {
    await mkdir(store, {recursive:true});
    await (kind === "symlink" ? symlink : link)(other,file);
  }
  expect(await readKnowledge(cwd,"")).toBe("");
  await expect(saveLesson(cwd,"Do not append")).rejects.toThrow();
  expect(await readFile(other,"utf8")).toBe(original);
});
