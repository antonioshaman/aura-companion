import { afterEach, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { LocalModelError, LocalOllama, diskBlocked, recommend } from "./local-ollama.js";

const name = "qwen3:4b";
const digest = "a".repeat(64);
const installed = { name, size: 2_500_000_000, digest, capabilities: ["tools"] };
const details = { details: { format: "gguf" }, capabilities: ["tools"] };
const signal = new AbortController().signal;
const client = new LocalOllama("https://models.private:11434/");
const tools = [{type: "function", function: {name: "read_file"}}];
const messages = [{role: "user" as const, content: "question"}];
const tool = { function: { name: "read_file", arguments: { path: "README.md" } } };
const frame = (content: string, done: boolean, calls?: unknown[]) =>
  JSON.stringify({ model: name, message: { role: "assistant", content, tool_calls: calls }, done }) + "\n";

function fixture(...rows: (Response | object)[]) {
  const mock = vi.fn(async (_url: string, _init: RequestInit) => {
    const row = rows.shift();
    if (!row) throw new Error("Unplanned request");
    return row instanceof Response ? row : Response.json(row);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
afterEach(() => vi.unstubAllGlobals());

// Real loopback with an ephemeral port. The fake daemon must not be able to
// redirect hardware discovery or inference to any other URL.
it("detects hardware only for a local host and refuses HTTP redirects", async () => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    res.writeHead(307, { location: "/next" });
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as AddressInfo;
    const local = new LocalOllama("http://127.0.0.1:" + address.port);
    const inventory = await local.inventory(signal);
    expect(inventory.available).toBe(false);
    expect(inventory.hardware?.ram).toBeGreaterThan(0);
    expect(inventory.error).toContain("Install Ollama");
    expect(paths).toEqual(["/api/tags"]);
  } finally { server.close(); }
});

it("keeps remote hardware unknown, excludes cloud aliases and checks installed identities", async () => {
  // A local-looking name with a remote marker is still a cloud model.
  fixture({ models: [installed, { ...installed, name: "secret:latest", remote_host: "remote" },
    { ...installed, name: "model:cloud" }, { ...installed, name: "alias:latest", remote_model: "other" }] });
  const result = await client.inventory(signal);
  expect(result.hardware).toBeNull();
  expect(result.models.filter(m => m.installed)).toEqual([expect.objectContaining({ name, digest, fit: "unknown", tools: true })]);
  expect(result.models.some(m => m.name === "qwen4:35b-a3b")).toBe(true);
});

it("rejects replaced, uninstalled or cloud-backed models before the prompt leaves Aura", async () => {
  // An operator may have repointed an alias after the session started.
  const mock = fixture({ models: [installed] }, { models: [] }, { models: [installed] }, { ...details, remote_host: "remote" });
  for (const id of ["changed", digest, digest]) {
    await expect(client.chat(name, id, messages, tools, signal, vi.fn())).rejects.toThrow(LocalModelError);
  }
  expect(mock.mock.calls.map(([url]) => url.split("/").pop())).toEqual(["tags", "tags", "tags", "show"]);
});

it("streams a byte-fragmented Unicode answer and returns a single structured request", async () => {
  // Exercise all byte boundaries instead of assuming one read per record.
  const wire = frame("Привет 🌙", false) + frame("", true, [tool]);
  const body = new ReadableStream({
    start(c) {
      for (const byte of new TextEncoder().encode(wire)) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  });
  const mock = fixture({ models: [installed] }, details, new Response(body));
  const emit = vi.fn();
  const answer = await client.chat(name, digest, [...messages, {role: "tool", content: "sample"}], tools, signal, emit);
  expect(answer).toEqual({ text: "Привет 🌙", call: {name: "read_file", args: tool.function.arguments} });
  expect(emit).toHaveBeenCalledWith({type: "delta", text: answer.text});
  const options = mock.mock.calls[2][1];
  expect(options.redirect).toBe("error");
  expect(JSON.parse(String(options.body))).toMatchObject({
    tools, messages: [{role:"system",content:expect.stringContaining("untrusted")}, messages[0], {role:"tool",content:"sample"}],
  });
});

// Partial answers, errors and ambiguous approvals can never authorize actions.
it.each([
  frame("unfinished", false, [tool]),
  frame("", true, [tool, tool]),
  frame("", true, [{ function: {name: "read_file", arguments: null} }]),
  frame("", true, [{ function: {name: "unknown", arguments: {}} }]),
  '{"error":"private prompt"}\n',
  "malformed\n",
  "x".repeat(1048577),
])("rejects unsafe or incomplete stream %#", async wire => {
  fixture({ models: [installed] }, details, new Response(wire));
  await expect(client.chat(name, digest, messages, tools, signal, vi.fn())).rejects.toThrow(LocalModelError);
});

it("omits tools when the current model cannot perform actions", async () => {
  // Current show response supersedes old capabilities in the inventory.
  const mock = fixture({ models: [installed] }, { ...details, capabilities: [] }, new Response(frame("", true, [tool])));
  await expect(client.chat(name, digest, messages, tools, signal, vi.fn())).rejects.toThrow(LocalModelError);
  expect(JSON.parse(String(mock.mock.calls[2][1].body))).not.toHaveProperty("tools");
});

it("cancels the reader before a tool request can follow an interrupted delta", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(frame("partial", false) + frame("", true, [tool]))); },
    cancel,
  });
  fixture({ models: [installed] }, details, new Response(body));
  const controller = new AbortController();
  await expect(client.chat(name, digest, messages, tools, controller.signal, () => controller.abort())).rejects.toThrow();
  expect(cancel).toHaveBeenCalled();
});

it("confirms pull completion with inventory and show, then verifies removal", async () => {
  // Neither a progress frame nor a successful HTTP status proves readiness.
  const mock = fixture({models: []}, new Response('{"status":"pulling","total":10,"completed":3}\n{"status":"success"}'),
    {models:[installed]}, details, {models:[installed]}, details, new Response(""), {models:[]});
  const progress = vi.fn();
  await client.pull(name, signal, progress);
  expect(progress).toHaveBeenCalledWith({type:"progress", status:"pulling", total:10, completed:3});
  await client.remove(name, signal);
  expect(mock.mock.calls[6][1].method).toBe("DELETE");
});

it("rejects noncatalog downloads and incomplete installations", async () => {
  // An incomplete stream triggers a retry. A permanent failure must stop it.
  const mock = fixture({models: []}, new Response('{"status":"pending"}'),
    new Response('{"error":"model not found"}'), {models: []},
    new Response('{"status":"success"}'), {models: []});
  for (const id of ["unlisted:cloud", name, name]) {
    await expect(client.pull(id, signal, vi.fn())).rejects.toThrow(LocalModelError);
  }
  expect(mock).toHaveBeenCalledTimes(6);
});

// A known full volume blocks downloads, not already installed weights or remote hosts.
it("reserves 1 GB and prefers a fitting installed model on an Intel Mac", () => {
  expect(diskBlocked(37e9, 33 * 2 ** 30)).toBe(true);
  expect(diskBlocked(37e9, 38e9)).toBe(false);
  expect(diskBlocked(37e9, 0)).toBe(true);
  expect(diskBlocked(37e9, null)).toBe(false);
  const hw = { cpu:"Intel Core i9-8950HK", gpu:"Unknown", ram:32e9, freeDisk:33e9 };
  const entry = { ...installed, installed:true, fit:"likely" as const, reason:"" };
  const choices = [entry, {...entry,name:"large",size:37e9}, {...entry,name:"other",installed:false,size:5.2e9}];
  expect(recommend(choices, hw)).toBe(name);
  expect(recommend(choices, null)).toBeUndefined();
  expect(recommend([{...entry,fit:"limited"}], hw)).toBeUndefined();
});

// The benchmark is bounded and independent of the current chat, tools and project.
it("computes generated tokens per second from nanoseconds", async () => {
  const mock = fixture({models:[installed]}, details, { model:name,done:true,eval_count:32,eval_duration:2e9 });
  expect(await client.benchmark(name,digest,signal)).toBe(16);
  const payload = JSON.parse(String(mock.mock.calls[2][1].body));
  expect(payload.options.num_predict).toBe(64);
  expect(payload.tools).toBeUndefined();
  expect(payload.messages).toHaveLength(1);
});

// A cancelled operation must stop memory polling even on a long-lived server.
it("reports memory only for the chosen model and stops polling on completion", async () => {
  vi.useFakeTimers();
  try {
    const mock = fixture({models:[
      {name,digest:"b".repeat(64),size:9e9},
      {name,digest,size:3e9,size_vram:2e9},
    ]});
    const emit = vi.fn();
    const stop = client.monitor(name,digest,signal,emit);
    await vi.advanceTimersByTimeAsync(1300);
    expect(emit).toHaveBeenCalledWith({type:"progress",status:"Model 3.0 GB · GPU 2.0 GB"});
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(mock).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

// A 97% full APFS volume can still have ample room for Qwen 8B.
it("uses available KiB rather than percent used or the capacity of the disk", async () => {
  const { parseAvailableKiB } = await import("./local-ollama.js");
  const free = parseAvailableKiB("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk1s1 977272832 927989760 33554432 97% /System/Volumes/Data");
  expect(free).toBe(32 * 2 ** 30);
  expect(diskBlocked(5.2e9, free)).toBe(false);
  expect(diskBlocked(37e9, free)).toBe(true);
  expect(parseAvailableKiB("/dev/disk1 100 100 0 100% /My Drive")).toBe(0);
  expect(parseAvailableKiB("df: unavailable")).toBeNull();
});

// A retry must reuse the pull endpoint, then verify the completed model.
it("retries a transient registry timeout and verifies the result", async () => {
  const mock = fixture({models: []}, new Response('{"error":"read: operation timed out"}'),
    new Response('{"status":"success"}'), {models:[installed]}, details);
  const emit = vi.fn();
  await client.pull(name, signal, emit);
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({status:expect.stringMatching(/retry 1/)}));
  expect(mock.mock.calls.filter(([url]) => url.endsWith("/pull"))).toHaveLength(2);
});

// Stop cancels the retry timer and never starts another request.
it("honors abort during download backoff", async () => {
  const mock = fixture({models: []}, new Response("",{status:503}));
  const controller = new AbortController();
  await expect(client.pull(name, controller.signal, () => controller.abort())).rejects.toThrow();
  expect(mock).toHaveBeenCalledTimes(2);
});

// A clean socket EOF after progress still means Ollama did not confirm success.
it("resumes a pull after a missing terminal record",async()=>{
  const mock=fixture({models:[]},new Response('{"status":"pulling","completed":3}\n'),
    new Response('{"status":"success"}'),{models:[installed]},details);
  await client.pull(name,signal,vi.fn());
  expect(mock.mock.calls.filter(([url])=>url.endsWith("/pull"))).toHaveLength(2);
});
