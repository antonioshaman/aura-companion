import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { prepareTool, tools, validateWorkspace } from "./local-tools.js";

let base: string, cwd: string;
const signal = new AbortController().signal;
const action = (name: string, args: unknown) => prepareTool(cwd, { name, args });
const run = async (name: string, args: unknown) => (await action(name, args)).execute(signal);
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "local-agent-")));
  cwd = join(base, "project");
  mkdirSync(cwd);
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src/hello.ts"), "const greeting = 'hello';\n");
  writeFileSync(join(base, "outside"), "unrelated");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

// A sibling with a matching prefix and an intermediate alias must both fail.
it("requires a real contained workspace", async () => {
  mkdirSync(cwd + "-other");
  symlinkSync(base, join(cwd, "alias"));
  for (const path of [cwd + "-other", "..", join(cwd, "alias/project"), base]) {
    await expect(validateWorkspace(cwd, path)).rejects.toThrow();
  }
  await expect(validateWorkspace("/", cwd)).rejects.toThrow();
  expect(await validateWorkspace(cwd, join(cwd, "src"))).toBe(join(cwd, "src"));
});

// Consent is bound to the displayed values, independent of later argument mutation.
it("publishes only the reviewed edit once, preserving other bytes", async () => {
  expect(tools).toHaveLength(5);
  const args = { path: "src/hello.ts", before: "hello", after: "привет" };
  const proposal = await action("replace_text", args);
  expect(JSON.parse(proposal.details)).toMatchObject(args);
  args.after = "changed";
  expect(readFileSync(join(cwd, args.path), "utf8")).toContain("hello");
  await proposal.execute(signal);
  expect(await run("read_file", { path: args.path })).toBe("const greeting = 'привет';\n");
  await expect(proposal.execute(signal)).rejects.toThrow();
});

// Review of a fresh file cannot authorize overwriting concurrent work.
it("creates UTF-8 files without clobbering and respects cancellation", async () => {
  const args = { path: "src/例.txt", content: "🌙" };
  const first = await action("create_file", args);
  await expect(first.execute(AbortSignal.abort())).rejects.toThrow();
  const stale = await action("create_file", args);
  await run("create_file", { ...args, content: "other" });
  await expect(stale.execute(signal)).rejects.toThrow();
  expect(await run("read_file", {path:args.path})).toBe("other");
});

// Refuse competing writes and a symlink introduced between proposal and approval.
it("detects modified content, changed parents and aliases", async () => {
  const args = {path:"src/hello.ts",before:"hello",after:"world"};
  const edit = await action("replace_text", args);
  writeFileSync(join(cwd,args.path), "hello");
  await expect(edit.execute(signal)).rejects.toThrow();
  const proposal = await action("create_file", {path:"src/new",content:"changed"});
  renameSync(join(cwd,"src"), join(cwd,"old"));
  symlinkSync(base, join(cwd,"src"));
  await expect(proposal.execute(signal)).rejects.toThrow();
  expect(() => readFileSync(join(base,"new"))).toThrow();
  symlinkSync(join(base,"outside"), join(cwd,"link"));
  linkSync(join(base,"outside"), join(cwd,"hard"));
  for (const path of ["link", "hard", "src/outside", "../outside", "/etc/passwd"]) {
    await expect(action("read_file", {path})).rejects.toThrow();
  }
});

// No arbitrary argv, shell, file traversal, credentials or binary responses.
it("limits terminal commands and refuses sensitive or malformed requests", async () => {
  for (const command of ["pwd; echo test", "git config --list", "sh", "git --version\n"]) {
    await expect(action("terminal", { command })).rejects.toThrow();
  }
  await expect(action("terminal", { command:"pwd", extra:true })).rejects.toThrow();
  await expect(action("list_files", {})).rejects.toThrow();
  await expect(action("create_file", { path:"file", content:"password=hunter" })).rejects.toThrow();
  for (const path of [".env", "key.pem", "token.txt", "foo\nbar"]) {
    await expect(action("create_file", {path,content:"x"})).rejects.toThrow();
  }
  for (const content of ["password = 'abc'", "\0", "x".repeat(33000)]) {
    writeFileSync(join(cwd,"notes"),content);
    await expect(run("read_file",{path:"notes"})).rejects.toThrow();
  }
  expect(await run("terminal",{command:"pwd"})).toBe(cwd);
});

// Real Git operations must remain local, excluding ignored and hidden names.
it("queries Git metadata and excludes ignored project files", async () => {
  execFileSync("git", ["init","-q","-b","local-test"], {cwd});
  writeFileSync(join(cwd,".gitignore"),"private.txt\n");
  writeFileSync(join(cwd,"private.txt"),"private");
  const list = JSON.parse(await run("list_files",{path:"."}));
  expect(list.paths).toEqual(["src"]);
  await expect(run("read_file",{path:"private.txt"})).rejects.toThrow();
  expect((await run("terminal",{command:"git branch --show-current"})).trim()).toBe("local-test");
});

// An ignored directory cannot become a fresh, unconstrained workspace merely
// because it was selected in the directory picker instead of accessed by path.
it("retains parent Git exclusions under a selected project subdirectory", async () => {
  execFileSync("git", ["init","-q"], {cwd});
  writeFileSync(join(cwd, ".gitignore"),"blocked/\nsrc/data.txt\n");
  writeFileSync(join(cwd, "src/data.txt"),"hidden");
  mkdirSync(join(cwd, "blocked"));
  await expect(validateWorkspace(cwd, join(cwd,"blocked"))).rejects.toThrow();
  await expect(prepareTool(join(cwd,"src"), {name:"read_file",args:{path:"data.txt"}}, cwd)).rejects.toThrow();
  const proposal = await prepareTool(join(cwd,"src"), {name:"list_files",args:{path:"."}}, cwd);
  expect(JSON.parse(await proposal.execute(signal)).paths).toEqual(["hello.ts"]);
  execFileSync("git", ["add","."], {cwd});
  expect(await run("terminal",{command:"git ls-files"})).toBe("src/hello.ts");
});

// Git retains tracked files after .gitignore changes. Keep those names out of model context.
it("filters tracked files subsequently ignored from terminal listings",async () => {
  execFileSync("git",["init","-q"],{cwd});
  writeFileSync(join(cwd,"private.txt"),"test");
  execFileSync("git",["add","private.txt","src/hello.ts"],{cwd});
  writeFileSync(join(cwd,".gitignore"),"private.txt\n");
  expect(await run("terminal",{command:"git ls-files"})).toBe("src/hello.ts");
});

// Exported projects may have ignore rules without .git. Fail closed even
// when the rules appeared after the approval preview was created.
it("refuses plain directories with gitignore rules before reads or listings", async () => {
  const pending = await action("read_file",{path:"src/hello.ts"});
  writeFileSync(join(cwd,".gitignore"),"src/hello.ts\n");
  await expect(pending.execute(signal)).rejects.toThrow(".gitignore");
  await expect(action("list_files",{path:"src"})).rejects.toThrow(".gitignore");
  await expect(action("read_file",{path:"src/hello.ts"})).rejects.toThrow(".gitignore");
});

// A nested checkout cannot override an export's ancestor rules with git ls-files.
it("blocks tracked names inside a nested repo with unresolvable parent rules", async () => {
  execFileSync("git",["init","-q"],{cwd});
  writeFileSync(join(base,".gitignore"),"project/\n");
  await expect(prepareTool(cwd,{name:"terminal",args:{command:"git ls-files"}},base)).rejects.toThrow(".gitignore");
});
