import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import { validateWorkspace } from "./local-tools.js";
import { LocalModelError } from "./local-ollama.js";
import { redactKnowledge } from "./local-knowledge.js";

// Only an explicit user /test turn may enter here. Never register this with the model.
export async function prepareTest(root: string, cwd: string, command: string) {
  if (!command.trim() || Buffer.byteLength(command) > 4096 ||
      /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(command) ||
      redactKnowledge(command) !== command) {
    throw new LocalModelError("Enter one visible test command without embedded credentials.");
  }
  const folder = await validateWorkspace(root,cwd);
  const original = await lstat(folder);
  return {
    details: JSON.stringify({cwd:folder, shell:"/bin/sh -c", command},null,2),
    async execute(signal: AbortSignal) {
      const current = await lstat(await validateWorkspace(root,folder));
      if (current.ino !== original.ino || current.dev !== original.dev) throw new Error("Workspace changed.");
      signal.throwIfAborted();
      // Project tests can execute arbitrary code. This is not a sandbox.
      const env: NodeJS.ProcessEnv = {CI:"1", NO_COLOR:"1", TERM:"dumb"};
      for (const key of ["HOME","PATH","USER","LANG","LC_ALL","TMPDIR","JAVA_HOME","VIRTUAL_ENV"]) {
        if (process.env[key]) env[key] = process.env[key];
      }
      return new Promise<string>((resolve,reject) => {
        const child = spawn("/bin/sh", ["-c",command], {cwd:folder,env,detached:true,stdio:["ignore","pipe","pipe"]});
        let reason = "";
        let bytes = 0;
        const chunks: Buffer[] = [];
        const limit = 32 * 1024;
        const capture = (chunk:Buffer) => {
          if (bytes < limit) chunks.push(chunk.subarray(0,limit-bytes));
          bytes += chunk.length;
        };
        child.stdout.on("data",capture);
        child.stderr.on("data",capture);
        const terminate = (message:string) => {
          if (reason) return;
          reason = message;
          if (!child.pid) return;
          try { process.kill(-child.pid,"SIGKILL"); } catch { child.kill("SIGKILL"); }
        };
        const timeout = setTimeout(()=>terminate("Timed out"), 15 * 60 * 1000);
        const abort = () => terminate("Stopped");
        signal.addEventListener("abort",abort,{once:true});
        if (signal.aborted) abort();
        const cleanup = () => {
          clearTimeout(timeout);
          signal.removeEventListener("abort",abort);
        };
        child.once("error", err => { cleanup(); reject(err); });
        child.once("close",(code,exitSignal) => {
          cleanup();
          const status = reason || (code === null ? "Signal " + exitSignal : "Exit code " + code);
          const output = stripVTControlCharacters(Buffer.concat(chunks).toString("utf8"))
            .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,"");
          resolve(status + "\n" + redactKnowledge(output) + (bytes > limit ? "\n[Output truncated]" : ""));
        });
      });
    },
  };
}
