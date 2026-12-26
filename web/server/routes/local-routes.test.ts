import { Hono } from "hono";
import { createServer } from "node:http";
import { mkdtempSync, realpathSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localDestination, registerLocalRoutes } from "./local-routes.js";

let cwd: string;
let endpoint: string;
let close: () => void;
const model = "qwen3:4b";
const digest = "a".repeat(64);
let mode: "tool" | "answer" | "broken" | "redirect" | "cloud";
let requests: string[];
const payloads: { tools?: unknown[]; messages: {role:string;content:string}[] }[] = [];

function instance(env: NodeJS.ProcessEnv = {}) {
  const app = new Hono();
  registerLocalRoutes(app, {
    COMPANION_LOCAL_AI:"1", COMPANION_LOCAL_ROOT:cwd, COMPANION_OLLAMA_URL:endpoint, ...env,
  }, join(cwd, ".history"));
  return app;
}
function post(app: Hono, body: object, origin = "http://localhost") {
  return app.request("/local/run", {
    method:"POST", headers:{"content-type":"application/json", host:"localhost", origin},
    body:JSON.stringify({host:endpoint,...body}),
  }, {requestIP:()=>({address:"127.0.0.1"})});
}
async function run(app: Hono, body: object) {
  const response = await post(app, body);
  return JSON.parse((await response.text()).trim().split("\n").at(-1)!);
}
const send = () => ({op:"send", cwd, model, digest, text:"hello"});

// Exercise real HTTP framing and real file approvals with no installed model.
// All network traffic must terminate at this ephemeral loopback listener.
beforeEach(async () => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), "local-ai-")));
  mode = "answer";
  requests = [];
  payloads.length = 0;
  const server = createServer((req, res) => {
    requests.push(req.url!);
    req.resume();
    if (mode === "redirect") {
      res.writeHead(302,{Location:endpoint+"/unexpected"});
      res.end();
    } else if (req.url === "/api/tags") {
      res.end(JSON.stringify({models:[{name:model,size:2500000000,digest}]}));
    } else if (req.url === "/api/show") {
      res.end(JSON.stringify({details:{format:"gguf"},capabilities:["tools"],remote_host:mode === "cloud" ? "example.org" : undefined}));
    } else if (req.url === "/api/chat") {
      const tool_calls = mode === "tool" && payloads.at(-1)?.tools ? [{function:{name:"create_file",arguments:{path:"note.txt",content:"hello"}}}] : undefined;
      const bytes = Buffer.from(JSON.stringify({model,eval_count:24,eval_duration:2e9,message:{role:"assistant",content:"Привет",tool_calls},done:mode !== "broken"})+"\n");
      res.write(bytes.subarray(0,bytes.indexOf("П")+1));
      res.end(bytes.subarray(bytes.indexOf("П")+1));
    } else res.end("{}");
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  close = () => { server.closeAllConnections(); server.close(); };
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  endpoint = "http://127.0.0.1:" + addr.port;
  const fetch = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (!url.startsWith(endpoint + "/api/")) throw Error("Unexpected destination");
    if (url.endsWith("/api/chat")) payloads.push(JSON.parse(String(init.body)));
    return fetch(url, init);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  close();
  rmSync(cwd,{force:true,recursive:true});
});

// Reject managed installs, user-supplied public services and cross-origin writes.
it("requires opt-in, an operator endpoint and an allowed origin", async () => {
  for (const env of [{COMPANION_LOCAL_AI:"0"}, {COMPANION_AUTH_ENABLED:"1"}, {COMPANION_LOCAL_ROOT:""}, {COMPANION_OLLAMA_URL:"https://app.auraco.space"}]) {
    expect((await post(instance(env), send())).status).toBe(403);
  }
  expect((await post(instance(), send(), "https://example.org")).status).toBe(403);
  expect((await run(instance(), {...send(),cwd:"/"})).type).toBe("error");
  expect((await post(instance(), {...send(),host:"http://localhost:9000"})).status).toBe(409);
  expect(requests).toEqual([]);
});

it("allows only loopback or encrypted operator private addresses", () => {
  expect(localDestination("http://localhost:11434")).toBe("http://127.0.0.1:11434");
  expect(localDestination("https://192.168.3.4:443")).toBe("https://192.168.3.4");
  for (const url of ["https://169.254.169.254","http://10.1.1.1","https://user@10.1.1.1","https://10.1.1.1/redirect","https://192.0.2.45"]) {
    expect(() => localDestination(url)).toThrow();
  }
});

// Resume must retain model and project identity and never silently use another model.
it("streams through Ollama and restores the local conversation after restart", async () => {
  const first = await run(instance(),send());
  expect(first.chat.messages[1].content).toBe("Привет");
  const second = instance();
  const id = first.chat.id;
  expect((await (await second.request("/local/history")).json())[0].id).toBe(id);
  expect((await run(second,{...send(),id,digest:"different"})).type).toBe("error");
  const revision = first.chat.revision;
  expect((await run(second,{...send(),id,revision})).chat.messages).toHaveLength(4);
  // A stale tab must never forward newer messages or unseen tool results.
  expect((await run(second,{...send(),id,revision})).error).toMatch(/History changed/);
  expect(requests.filter(path=>path==="/api/chat")).toHaveLength(2);
  await run(second,{op:"forget",id});
  expect(await (await second.request("/local/history")).json()).toEqual([]);
});

it("does not follow redirects or forward prompts to cloud-backed aliases", async () => {
  mode = "redirect";
  expect((await run(instance(),send())).type).toBe("error");
  mode = "cloud";
  expect((await run(instance(),send())).type).toBe("error");
  expect(requests).toEqual(["/api/tags","/api/tags","/api/show"]);
});

// An incomplete response remains visibly interrupted and cannot produce approval.
it("keeps partial text on early EOF", async () => {
  mode = "broken";
  const event = await run(instance(),send());
  expect(event.type).toBe("error");
  expect(event.chat.messages[1]).toMatchObject({content:"Привет", interrupted:true});
  expect(event.proposal).toBeUndefined();
  // Retrying the same draft replaces, rather than duplicates, a failed turn.
  mode = "answer";
  const retry = await run(instance(), {...send(),id:event.chat.id,revision:event.chat.revision});
  expect(retry.chat.messages).toHaveLength(2);
});

it("ties one decision to the exact saved action, rejects replay and discards grants on restart", async () => {
  mode = "tool";
  const app = instance();
  const first = await run(app,{...send(),mode:"agent"});
  const decision = {op:"decision",id:first.chat.id,proposalId:first.proposal.id,approve:true};
  expect((await run(instance(),decision)).type).toBe("error");
  expect((await run(app,{...decision,proposalId:"wrong"})).type).toBe("error");
  await run(app,{...decision,approve:false});
  expect((await run(app,decision)).type).toBe("error");
  const target = join(cwd,"note.txt");
  expect(existsSync(target)).toBe(false);
  const next = await run(app,{...send(),mode:"agent"});
  const action = {...decision,id:next.chat.id,proposalId:next.proposal.id};
  const outcomes = await Promise.all([run(app,action),run(app,action)]);
  expect(outcomes.filter(item => item.type==="done")).toHaveLength(1);
  expect(readFileSync(target,"utf8")).toBe("hello");
});

// A plain installation must make no discovery calls, including from the
// settings screen. No background polling or hardware probing is needed.
it("leaves all three routes dormant without explicit opt-in", async () => {
  const app = new Hono();
  registerLocalRoutes(app, {}, cwd);
  for (const route of ["inventory", "history"]) {
    expect((await app.request("/local/" + route)).status).toBe(403);
  }
  expect((await post(app, send())).status).toBe(403);
  expect(requests).toEqual([]);
});

// A loopback SSH tunnel is remote for resource estimation. Its backing
// machine is unknown, even when the Aura host has adequate local RAM.
it("never recommends based on the wrong machine over an SSH tunnel", async () => {
  const app = instance({COMPANION_OLLAMA_TUNNEL:"1"});
  const inventory = await (await app.request("/local/inventory")).json();
  expect(inventory).toMatchObject({remote:true,hardware:null,available:true});
  expect(inventory.models.every((item:{fit:string}) => item.fit === "unknown")).toBe(true);
});

// Host and root changes must not expose old history, even if an old ID
// is available to the browser. Deleting a project must leave cleanup possible.
it("isolates histories and permits cleanup of a missing subproject", async () => {
  const sub = mkdtempSync(join(cwd, "project-"));
  const app = instance();
  const {chat} = await run(app, {...send(),cwd:sub});
  expect(chat.cwd).toBe(sub);
  for (const other of [instance({COMPANION_LOCAL_ROOT:sub}),instance({COMPANION_OLLAMA_URL:"http://127.0.0.1:1"})]) {
    expect(await (await other.request("/local/history")).json()).toEqual([]);
  }
  rmSync(sub,{recursive:true});
  expect((await run(app,{op:"forget",id:chat.id})).type).toBe("done");
});

// Running a benchmark must never create a chat or require an existing session.
it("measures an installed model independently of history", async () => {
  const app = instance();
  expect(await run(app,{op:"benchmark",model,digest})).toEqual({type:"done",speed:12});
  expect(await (await app.request("/local/history")).json()).toEqual([]);
});

// Regression from Intel Mac: ordinary questions never expose pwd or any tools.
it("defaults to chat, including unknown mode values", async () => {
  mode = "tool";
  const app = instance();
  for (const value of [undefined, "chat", "other"]) {
    const reply = await run(app,{...send(),mode:value,text:"как ты работаешь?"});
    expect(reply.type).toBe("done");
    expect(reply.proposal).toBeUndefined();
    expect(payloads.at(-1)).not.toHaveProperty("tools");
    expect(payloads.at(-1)?.messages[0]).toMatchObject({role:"system"});
  }
});

// Check both sides of the five-minute boundary without changing networking timers.
it.each([299999,300000])("enforces approval expiry at %i ms",async elapsed => {
  mode = "tool";
  const now = vi.spyOn(Date,"now").mockReturnValue(1000000);
  try {
    const app = instance();
    const first = await run(app,{...send(),mode:"agent"});
    now.mockReturnValue(1000000+elapsed);
    const reply = await run(app,{op:"decision",id:first.chat.id,proposalId:first.proposal.id,approve:true});
    expect(existsSync(join(cwd,"note.txt"))).toBe(elapsed<300000);
    if (elapsed===300000) {
      expect(reply.type).toBe("error");
      expect(payloads).toHaveLength(1);
    } else {
      expect(reply.chat.messages.at(-1)).toMatchObject({role:"assistant",content:"Привет"});
      expect(payloads[1]).not.toHaveProperty("tools");
      expect(payloads[1].messages.at(-2)).toMatchObject({role:"assistant",tool_calls:[{function:{name:"create_file",arguments:{path:"note.txt"}}}]});
      expect(payloads[1].messages.at(-1)).toMatchObject({role:"tool",tool_name:"create_file"});
    }
  } finally { now.mockRestore(); }
});

// A restart drops ephemeral approvals and must not resubmit the original tool request.
it("omits both halves of an abandoned action when the next user asks a question", async () => {
  mode = "tool";
  const first = await run(instance(),{...send(),mode:"agent",text:"create note.txt"});
  expect(first.proposal).toBeDefined();
  const {id,revision} = first.chat;
  await run(instance(),{...send(),id,revision,text:"hello"});
  expect(payloads[1].messages.map(m => m.role)).toEqual(["system","user"]);
  expect(payloads[1].messages[1].content).toBe("hello");
  expect(existsSync(join(cwd,"note.txt"))).toBe(false);
});

// A reviewer is a separate, explicitly authorized per-turn operation. No model fallback.
it.each(["claude","codex"] as const)("keeps %s advice separate from Qwen and does not replay it",async reviewer=>{
  const app = new Hono();
  const review = vi.fn(async () => "check nulls");
  registerLocalRoutes(app,{COMPANION_LOCAL_AI:"1",COMPANION_LOCAL_ROOT:cwd,COMPANION_OLLAMA_URL:endpoint},join(cwd,".history"),{available:()=>[reviewer],review});
  expect((await run(app,{...send(),reviewer})).type).toBe("error");
  expect((await run(app,{...send(),reviewer:"invalid",shareWithReviewer:true})).type).toBe("error");
  expect(review).not.toHaveBeenCalled();
  const first = await run(app,{...send(),reviewer,shareWithReviewer:true});
  expect(first.chat.messages[1].review).toEqual({reviewer,text:"check nulls"});
  expect(review).toHaveBeenCalledWith(reviewer,"hello","Привет",expect.any(AbortSignal));
  const {id,revision} = first.chat;
  await run(app,{...send(),id,revision});
  expect(JSON.stringify(payloads.at(-1))).not.toContain("check nulls");
  expect(review).toHaveBeenCalledTimes(1);
});

// Only after the user resolves a tool request can a final answer be sent. CLI failure is nonfatal.
it("retains the selected reviewer across approval and preserves the local answer on failure",async()=>{
  const app = new Hono();
  const review = vi.fn(async () => { throw Error("sensitive stderr"); });
  registerLocalRoutes(app,{COMPANION_LOCAL_AI:"1",COMPANION_LOCAL_ROOT:cwd,COMPANION_OLLAMA_URL:endpoint},join(cwd,".history"),{available:()=>["claude"],review});
  mode = "tool";
  const first = await run(app,{...send(),mode:"agent",reviewer:"claude",shareWithReviewer:true});
  expect(review).not.toHaveBeenCalled();
  const answer = await run(app,{op:"decision",id:first.chat.id,proposalId:first.proposal.id,approve:true});
  expect(answer.chat.messages.at(-1)).toMatchObject({content:"Привет",review:{reviewer:"claude",failed:true}});
  expect(JSON.stringify(answer)).not.toContain("sensitive stderr");
  expect(review).toHaveBeenCalledTimes(1);
});

// Exercise the full workflow over real loopback HTTP. Only inference and external review are fixtures.
it("runs independent panels, approved implementation, evidence review and explicit local memory", async () => {
  const app = new Hono();
  const review = vi.fn(async (_id:string,_prompt:string,_answer:string) => "verify boundary");
  registerLocalRoutes(app,{COMPANION_LOCAL_AI:"1",COMPANION_LOCAL_ROOT:cwd,COMPANION_OLLAMA_URL:endpoint},join(cwd,".history"),{available:()=>["codex"],review});
  let current: {id?:string; revision?:string} = {};
  async function submit(text:string, share = true) {
    const response = await run(app,{...send(), ...current, text, pipeline:"hybrid", mode:"agent", reviewer:"codex",
      ...(share ? {shareWithReviewer:true} : {})});
    expect(response.type, response.error).toBe("done");
    current = {id:response.chat.id,revision:response.chat.revision};
    return response;
  }
  async function approve(proposalId:string) {
    const response = await run(app,{op:"decision",id:current.id,proposalId,approve:true});
    expect(response.type,response.error).toBe("done");
    current.revision = response.chat.revision;
    return response;
  }
  await submit("/prime",false);
  expect(review).not.toHaveBeenCalled();
  await submit("/spec-writer Add hello");
  expect(JSON.stringify(payloads[0])).toContain("Gherkin");
  const plan = await submit("/council-plan");
  expect(plan.chat.messages.at(-1).content).toContain("10 local reports");
  expect(payloads).toHaveLength(12);
  expect(review).toHaveBeenCalledTimes(2);
  mode = "tool";
  const request = await submit("/council-implement");
  expect(existsSync(join(cwd,"note.txt"))).toBe(false);
  mode = "answer";
  await approve(request.proposal.id);
  expect(readFileSync(join(cwd,"note.txt"),"utf8")).toBe("hello");
  expect(review.mock.calls.at(-1)?.[1]).toContain("note.txt");
  const audit = await submit("/test-architect @note.txt");
  expect(audit.proposal.name).toBe("read_file");
  await approve(audit.proposal.id);
  const count = payloads.length;
  await submit("/council-review");
  expect(payloads.length-count).toBe(11);
  const reviews = review.mock.calls.length;
  await submit("/self-improvement",false);
  const lesson = await submit("/learn unique lesson",false);
  expect(existsSync(join(cwd,".agents/knowledge/codebase-facts.jsonl"))).toBe(false);
  await approve(lesson.proposal.id);
  const facts = await submit("/prime unique",false);
  expect(facts.chat.messages.at(-1).content).toContain("unique lesson");
  await submit("/self-reflect",false);
  expect(review.mock.calls.length).toBe(reviews);
});

// Verify both the UI-independent boundary and fail-closed routing for forged requests.
it("rejects home paths, disabled pipelines and missing consent before inference",async()=>{
  for (const pipeline of [undefined,"full","hybrid"]) {
    expect((await run(instance(),{...send(),pipeline,cwd:"/Users/demo/"})).error).toMatch(/allowed workspace/);
  }
  const task = {...send(),pipeline:"full",text:"/council-plan"};
  for (const invalid of [{pipeline:"hybrid",reviewer:"codex"},{reviewer:"codex",shareWithReviewer:true},
      {text:"/unknown"},{text:"/council-implement"},{pipeline:"unknown"}]) {
    expect((await run(instance(),{...task,...invalid})).type).toBe("error");
  }
  expect((await run(instance({COMPANION_LAYER_COUNCIL:"0"}),task)).type).toBe("error");
  expect(payloads).toHaveLength(0);
});

// An approved local-only knowledge entry must not be replayed as Hybrid evidence.
it("omits private lesson turns from later Hybrid review requests",async()=>{
  const app = new Hono();
  const review = vi.fn(async (_id:string,_prompt:string,_answer:string) => "ok");
  registerLocalRoutes(app,{COMPANION_LOCAL_AI:"1",COMPANION_LOCAL_ROOT:cwd,COMPANION_OLLAMA_URL:endpoint},join(cwd,".history"),{available:()=>["codex"],review});
  const base = {...send(),pipeline:"hybrid",reviewer:"codex"};
  const first = await run(app,{...base,text:"/learn private-sentinel"});
  const id = first.chat.id;
  const saved = await run(app,{op:"decision",id,proposalId:first.proposal.id,approve:true});
  await run(app,{...base,id,revision:saved.chat.revision,text:"/spec-writer public",shareWithReviewer:true});
  expect(review).toHaveBeenCalledOnce();
  expect(review.mock.calls[0][1]).not.toContain("private-sentinel");
});

// Even near the context limit, attached files get an equal excerpt and an omission marker.
it("reserves evidence for every approved attachment",async()=>{
  const {evidence} = await import("../local-pipeline.js");
  const material = evidence([{role:"user",content:"/council-review"},
    ...["alpha","beta","gamma","delta"].map(label=>({role:"tool" as const,toolName:"read_file",content:label+"а".repeat(16000)}))]);
  for(const name of ["alpha","beta","gamma","delta"]) expect(material).toContain(name);
  expect(material).toContain("[excerpt]");
});

// A reviewer outage after the write cannot repeat the operation or start more tool calls.
it("pauses at a failed external write checkpoint without rolling back or replaying the edit",async()=>{
  const app = new Hono();
  const review = vi.fn(async () => { throw Error("offline"); });
  registerLocalRoutes(app,{COMPANION_LOCAL_AI:"1",COMPANION_LOCAL_ROOT:cwd,COMPANION_OLLAMA_URL:endpoint},join(cwd,".history"),{available:()=>["codex"],review});
  const plan = await run(app,{...send(),pipeline:"full",text:"/council-plan test"});
  mode="tool";
  const request = await run(app,{...send(),id:plan.chat.id,revision:plan.chat.revision,mode:"agent",
    pipeline:"hybrid",reviewer:"codex",shareWithReviewer:true,text:"/council-implement"});
  const decision = {op:"decision",id:plan.chat.id,proposalId:request.proposal.id,approve:true};
  const result = await run(app,decision);
  expect(result.chat.messages.at(-1).review).toMatchObject({failed:true});
  expect(result.proposal).toBeUndefined();
  expect(readFileSync(join(cwd,"note.txt"),"utf8")).toBe("hello");
  expect((await run(app,decision)).type).toBe("error");
  expect(review).toHaveBeenCalledOnce();
});

// Never forward a different reviewer's history or a private draft automatically.
it("scopes shared history to the selected reviewer",async()=>{
  const {sharedEvidence} = await import("../local-pipeline.js");
  const shared = sharedEvidence([{role:"user",content:"private"},
    {role:"user",content:"other",sharedCheckpoint:"claude"},
    {role:"user",content:"current",sharedCheckpoint:"codex"}],"codex");
  expect(shared).toContain("current");
  expect(shared).not.toMatch(/private|other/);
});

// A user-chosen test executes once only after the explicit shell approval. It never calls a model.
it("runs a custom test in the selected workspace with exit status, bounded output and no inherited credentials",async()=>{
  const app = instance({COMPANION_LOCAL_TESTS:"1"});
  const task = {...send(),mode:"agent",text:"/test printf 'тест 🌙'; printf ok > result; exit 7"};
  expect((await post(instance(),task)).status).toBe(403);
  expect((await run(app,{...task,mode:"chat"})).type).toBe("error");
  const proposed = await run(app,task);
  expect(proposed.proposal.name).toBe("test");
  expect(existsSync(join(cwd,"result"))).toBe(false);
  const grant = {op:"decision",id:proposed.chat.id,proposalId:proposed.proposal.id,approve:true};
  expect((await post(app,grant)).status).toBe(400);
  const reply = await run(app,{...grant,confirmTest:true});
  expect(reply.chat.messages.at(-1).content).toContain("Exit code 7\nтест 🌙");
  expect(reply.chat.memory).toContain("Test · Exit code 7");
  expect(reply.chat.memory).not.toContain("тест");
  expect(readFileSync(join(cwd,"result"),"utf8")).toBe("ok");
  expect((await run(app,{...grant,confirmTest:true})).type).toBe("error");
  expect(payloads).toHaveLength(0);
  // The next inference must not contain shell history, even on a private remote host.
  await run(app,{...send(),id:reply.chat.id,revision:reply.chat.revision});
  expect(payloads).toHaveLength(1);
  expect(JSON.stringify(payloads[0])).not.toMatch(/тест|Exit code 7|printf/);

});

// A real close is idempotent and old tabs cannot revoke new grants.
it("retains a private project checkpoint across reopen and invalidates outstanding grants on close",async()=>{
  const app=instance({COMPANION_LOCAL_TESTS:"1"});
  const first=await run(app,send());
  const {id,revision}=first.chat;
  expect(first.chat.memory).toContain("Привет");
  const finish = (revision:string) => app.request("/local/finish",{method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify({id,revision})});
  const next=await run(app,{...send(),id,revision,mode:"agent",text:"/test pwd"});
  expect((await finish(revision)).status).toBe(409);
  expect((await finish(next.chat.revision)).status).toBe(204);
  expect((await finish(next.chat.revision)).status).toBe(204);
  const grant={op:"decision",id,proposalId:next.proposal.id,approve:true,confirmTest:true};
  expect((await run(app,grant)).type).toBe("error");
  const prime=await run(instance(),{...send(),pipeline:"full",text:"/prime"});
  expect(prime.chat.messages.at(-1).content).toContain("Привет");
});

// Host/Origin strings alone do not establish that the caller is a local browser.
it("refuses proxied or remote shell requests even with a loopback Host",async()=>{
  const app=instance({COMPANION_LOCAL_TESTS:"1"});
  for(const address of ["192.0.2.1","127.0.0.1"]){
    const reply=await app.request("/local/run",{method:"POST",
      headers:{host:"localhost",origin:"http://localhost","content-type":"application/json",
        ...(address==="127.0.0.1"?{"x-forwarded-for":"192.0.2.2"}:{})},
      body:JSON.stringify({...send(),host:endpoint,mode:"agent",text:"/test pwd"})},
      {requestIP:()=>({address})});
    expect(reply.status).toBe(403);
  }
});

// Opting out of notes cannot extend the lifetime of a pending shell command.
it("revokes a test on close with session memory disabled",async()=>{
  const app=instance({COMPANION_LOCAL_TESTS:"1",COMPANION_LOCAL_MEMORY:"0"});
  const proposal=await run(app,{...send(),mode:"agent",text:"/test pwd"});
  const {id,revision}=proposal.chat;
  expect((await app.request("/local/finish",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({id,revision})})).status).toBe(204);
  expect((await run(app,{op:"decision",id,proposalId:proposal.proposal.id,approve:true,confirmTest:true})).type).toBe("error");
});

// Byte-limited Council evidence should preserve non-ASCII text.
it("clips Cyrillic evidence at a character boundary",async()=>{
  const {evidence}=await import("../local-pipeline.js");
  const text=evidence([{role:"assistant",content:"x"+"ф".repeat(1600)}]);
  expect(text).toContain("[excerpt]");
  expect(text).not.toContain("�");
});
