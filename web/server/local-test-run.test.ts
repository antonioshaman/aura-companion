import { it, expect } from "vitest";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTest } from "./local-test-run.js";

// A terminal result must be safe to display, and only the selected environment is inherited.
it("strips ANSI, bounds verbose test output and omits Aura secrets",async()=>{
  const cwd=await realpath(await mkdtemp(join(tmpdir(),"aura-test-")));
  const before=process.env.COMPANION_AUTH_SECRET;
  try {
    process.env.COMPANION_AUTH_SECRET="never-expose";
    const test=await prepareTest(cwd,cwd,"printf '\\033[32m🌙\\033[0m%s' \"$COMPANION_AUTH_SECRET\"; printf '%40000s' x");
    const result=await test.execute(new AbortController().signal);
    expect(result).toContain("🌙");
    expect(result).not.toContain("never-expose");
    expect(result).not.toContain("\x1b");
    expect(result).toContain("[Output truncated]");
    // Keep short credentials out of command history and captured output.
    await expect(prepareTest(cwd,cwd,"password=demo123 bun test")).rejects.toThrow();
    const output=await prepareTest(cwd,cwd,"printf '%s=%s' token demo123");
    expect(await output.execute(new AbortController().signal)).not.toContain("demo123");
    await expect(prepareTest(cwd,cwd,"echo x\necho y")).rejects.toThrow();
  } finally {
    if (before===undefined) delete process.env.COMPANION_AUTH_SECRET;
    else process.env.COMPANION_AUTH_SECRET=before;
    await rm(cwd,{recursive:true,force:true});
  }
});

// Stop must interrupt the subprocess, not just hide the output.
it("cancels the running test group",async()=>{
  const cwd=await realpath(await mkdtemp(join(tmpdir(),"aura-stop-")));
  try {
    const test=await prepareTest(cwd,cwd,"sleep 12");
    const controller=new AbortController();
    const result=test.execute(controller.signal);
    setTimeout(()=>controller.abort(),150);
    expect(await result).toContain("Stopped");
  } finally { await rm(cwd,{recursive:true,force:true}); }
});
