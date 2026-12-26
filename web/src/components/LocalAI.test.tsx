// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe } from "vitest-axe";
import { useDraftStore } from "../store/drafts.js";
import { LocalAI, Workspace } from "./LocalAI.js";
import type { Chat, Inventory, LocalEvent } from "../../server/local-types.js";
import { consumeLocalStream } from "../local-stream.js";

const chat: Chat = {
  id: "local1", host: "http://127.0.0.1:11434", model: "qwen4", digest: "original", cwd: "/project",
  messages: [{ role: "user", content: "Hi" }, { role: "assistant", content: "<img src=outside>" }],
};
const inventory: Inventory = {
  host: chat.host, available: true, remote: false, hardware: null, root: chat.cwd,
  models: [{ name: chat.model, installed: true, digest: chat.digest, size: 37e9, fit: "unknown", reason: "Unknown" }],
};
const fetcher = vi.fn<typeof fetch>();
const result = (...events: LocalEvent[]) => new Response(events.map(event => JSON.stringify(event)).join("\n"));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = () => screen.getByLabelText("Local message");
function open(info = inventory, history: Chat[] = []) {
  fetcher.mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(Response.json(history));
  render(<LocalAI cwd="/other" />);
  click("Local · Free");
}
beforeEach(() => {
  useDraftStore.getState().reset();
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// Opening the launcher is the only inventory trigger. Disabled installations
// must give setup guidance without starting any model or leaking to a cloud CLI.
it("stays inert until opened and restores focus after a disabled response", async () => {
  fetcher.mockResolvedValueOnce(Response.json({error:"Disabled"}, {status:403})).mockResolvedValueOnce(Response.json([]));
  render(<LocalAI cwd="/other" />);
  expect(fetcher).not.toHaveBeenCalled();
  click("Local · Free");
  expect(await screen.findByRole("alert")).toHaveTextContent("Disabled");
  expect(screen.getByText("COMPANION_LOCAL_AI=1")).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(2);
  fireEvent(screen.getByRole("dialog"), new Event("cancel", {cancelable:true}));
  expect(screen.getByText("Local · Free")).toHaveFocus();
});

// A proposed action is inert. Decline must use just the exact server proposal
// and session id, with no executable text coming back from the browser.
it("submits only locally, shows inert output, and consumes each decision once", async () => {
  open();
  await screen.findByLabelText("Local message");
  click("Agent");
  fetcher.mockResolvedValueOnce(result({ type:"done", chat, proposal:{ id:"p", name:"read_file", details:"a.ts" }}));
  fireEvent.change(field(), { target: { value: "Hi" } });
  fireEvent.keyDown(field(), { key:"Enter", metaKey:true });
  await screen.findByText("a.ts");
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[2][0]).toBe("/api/local/run");
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({
    op:"send", mode:"agent", host:chat.host, model:"qwen4", digest:"original", text:"Hi", cwd:"/project",
  });
  expect(screen.getByText("<img src=outside>")).toBeInTheDocument();
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByRole("dialog")).toHaveClass("ph-no-capture", "ph-mask");
  expect(await axe(screen.getByRole("dialog"))).toHaveNoViolations();
  fetcher.mockResolvedValueOnce(result({ type:"done", chat }));
  click("Decline");
  await waitFor(() => expect(field()).toBeEnabled());
  expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body))).toEqual({
    op:"decision", host:chat.host, id:"local1", proposalId:"p", approve:false,
  });
  expect(screen.queryByText("Approve once")).toBeNull();
});

// On an unavailable model, restore history only and never reroute work.
it("prevents a changed digest from resuming and requires explicit removal", async () => {
  open({ ...inventory, models: [{ ...inventory.models[0], digest:"changed" }] }, [chat]);
  fireEvent.change(await screen.findByLabelText("Local history"), { target: { value:chat.id } });
  expect(screen.getByText(/needs its original model/)).toBeInTheDocument();
  fireEvent.change(field(), { target: { value:"next" } });
  expect(screen.getByText("Send locally")).toBeDisabled();
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  click("Remove model");
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockResolvedValueOnce(result({type:"done"}));
  click("Delete conversation");
  await waitFor(() => expect(screen.queryByText("Delete conversation")).toBeNull());
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({op:"forget",id:"local1",host:chat.host});
});

// A transport failure must keep the original message and never start a second request.
it("preserves drafts after an incomplete turn", async () => {
  open();
  fireEvent.change(await screen.findByLabelText("Local message"), {target:{value:"local only"}});
  // Explicitly separate streaming from EOF so a busy CI runner cannot race
  // React's initial render, the delta and the interrupted-turn alert.
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  fetcher.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
    start(controller) { stream = controller; },
  })));
  await act(async () => { click("Send locally"); });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(field()).toBeDisabled();
  await act(async () => {
    stream.enqueue(new TextEncoder().encode(JSON.stringify({type:"delta",text:"partial"}) + "\n"));
    stream.close();
  });
  expect(screen.getByRole("alert")).toHaveTextContent("interrupted");
  expect(field()).toBeEnabled();
  expect(field()).toHaveValue("local only");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

// Remote hardware is never inferred from this machine. Pull must be explicit,
// and its completion is verified by reading the actual inventory again.
it("confirms downloads and refreshes the installed model", async () => {
  open({ ...inventory, remote:true, hardware:{ cpu:"hiddenCPU", gpu:"hiddenGPU", ram:42, freeDisk:100 },
    models:[{...inventory.models[0], installed:false, digest:undefined}] });
  await screen.findByText("Download model");
  expect(screen.queryByText("hiddenCPU")).toBeNull();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  click("Download model");
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("37.0 GB"));
  fetcher.mockResolvedValueOnce(result({type:"progress",status:"Pulling"}, {type:"done"}))
    .mockResolvedValueOnce(Response.json(inventory)).mockResolvedValueOnce(Response.json([]));
  click("Download model");
  await screen.findByText("Remove model");
  expect(fetcher).toHaveBeenCalledTimes(5);
});

// An arbitrary byte split can fall inside an emoji or end-of-record delimiter.
it("streams split UTF-8 and rejects malformed records", async () => {
  const update = vi.fn();
  const bytes = new TextEncoder().encode('{"type":"delta","text":"🌙"}\n{"type":"done"}');
  const response = new Response(new ReadableStream({
    start(controller) { for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); controller.close(); },
  }));
  expect(await consumeLocalStream(response, update)).toEqual({type:"done"});
  expect(update).toHaveBeenCalledWith({type:"delta",text:"🌙"});
  await expect(consumeLocalStream(new Response("broken\n"),update)).rejects.toThrow("Invalid local response");
});

// An interrupted stream keeps the draft intact and exposes no extra outbound calls.
it("aborts an in-flight turn when Stop is pressed", async () => {
  open();
  fireEvent.change(await screen.findByLabelText("Local message"), { target: { value: "wait" } });
  fetcher.mockImplementationOnce((_, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  click("Send locally");
  click("Stop");
  expect(await screen.findByRole("alert")).toHaveTextContent("Stopped.");
  expect(field()).toHaveValue("wait");
  expect(fetcher.mock.calls[2][1]?.signal?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

// A stale tab must submit the revision it actually displayed. Save the failed
// turn only once, keep its draft and allow the server to reject stale retries.
it("pins the displayed revision on resume and retains an interrupted saved turn", async () => {
  open(inventory, [{ ...chat, revision:"rev" }]);
  fireEvent.change(await screen.findByLabelText("Local history"), {target:{value: chat.id}});
  fireEvent.change(field(), { target:{value:"continue"} });
  fetcher.mockResolvedValueOnce(result({type:"delta",text:"partial"}, {
    type:"error",error:"Disconnected",chat:{...chat, messages:[...chat.messages, {role:"assistant", content:"partial", interrupted:true}]},
  }));
  click("Send locally");
  await screen.findByText("Disconnected");
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toMatchObject({revision:"rev",id:"local1"});
  expect(screen.getAllByText("partial")).toHaveLength(1);
  expect(field()).toHaveValue("continue");
});

// The suggestion must survive keyboard selection and the benchmark must not send a draft.
it("offers the suggested model, blocks oversized downloads and announces speed", async () => {
  const small = {...inventory.models[0],name:"small",fit:"likely" as const};
  open({...inventory,recommended:"small",models:[{...small,name:"large",installed:false,downloadBlocked:true},small]});
  await screen.findByText(/Recommended for this host/);
  const select = screen.getByRole("combobox",{name:"Model"});
  expect(select).toHaveValue("small");
  fetcher.mockResolvedValueOnce(result({type:"done",speed:12.34}));
  click("Test speed");
  await screen.findByText(/12.3 tokens/);
  fireEvent.change(select,{target:{value:"large"}});
  expect(screen.getByRole("button",{name:"Download model"})).toBeDisabled();
  expect(await axe(document.body)).toHaveNoViolations();
});

// Local chat defaults to text, displays binary RAM units and does not inherit agent permissions.
it("sends the ordinary Mac question without agent mode",async () => {
  open({...inventory,hardware:{cpu:"Intel Core",gpu:"unknown",ram:32*2**30,freeDisk:0}});
  await screen.findByText(/32 GiB RAM/);
  expect(screen.getByText("Chat")).toHaveAttribute("aria-pressed","true");
  expect(await axe(screen.getByRole("dialog"))).toHaveNoViolations();
  fetcher.mockResolvedValueOnce(result({type:"done",chat}));
  fireEvent.change(field(),{target:{value:"как ты работаешь?"}});
  click("Send locally");
  await waitFor(() => expect(field()).toBeEnabled());
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toMatchObject({mode:"chat"});
});

// Sidebar navigation unmounts the inline workspace. Draft text survives, grants do not.
it("restores only the matching local draft after sidebar navigation", async () => {
  function mount(info:Inventory) {
    fetcher.mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(Response.json([]));
    return render(<Workspace inline cwd="/other" dismiss={vi.fn()} />);
  }
  const first = mount(inventory);
  await screen.findByText("Chat");
  click("Agent");
  fireEvent.change(field(),{target:{value:"local draft"}});
  first.unmount();
  const other = mount({...inventory,root:"/unrelated"});
  await screen.findByText("Chat");
  expect(field()).toHaveValue("");
  other.unmount();
  mount(inventory);
  await screen.findByText("Chat");
  expect(field()).toHaveValue("local draft");
  expect(screen.getByText("Chat")).toHaveAttribute("aria-pressed","true");
});

// External review is never implicit, including a cancel from the sharing prompt.
it("requires sharing consent and labels the paid review separately",async()=>{
  const model = {...inventory.models[0],name:"qwen3:8b"};
  open({...inventory,models:[model],reviewers:["codex"]});
  const select = await screen.findByLabelText("Council Mode");
  expect(select).toHaveValue("");
  fireEvent.change(select,{target:{value:"codex"}});
  fireEvent.change(field(),{target:{value:"hello"}});
  vi.spyOn(window,"confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  click("Send + Codex review");
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockResolvedValueOnce(result({type:"done",chat:{...chat,model:model.name,messages:[
    ...chat.messages,{role:"assistant",content:"answer",review:{reviewer:"codex",text:"check tests"}},
  ]}}));
  click("Send + Codex review");
  await screen.findByText("Council · Codex review");
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toMatchObject({reviewer:"codex",shareWithReviewer:true});
  expect(await axe(screen.getByRole("dialog"))).toHaveNoViolations();
});

// A partial download has a distinct action and keeps the disk reserve visible.
it("offers resume for saved parts and explains disk requirements", async () => {
  open({...inventory, hardware:{cpu:"Mac",gpu:"",ram:32e9,freeDisk:10e9},
    models:[{...inventory.models[0], installed:false, size:5.2e9, cached:2.8e9}]});
  expect(await screen.findByText("Resume download")).toBeEnabled();
  expect(screen.getByText(/2.80 GB saved/)).toBeInTheDocument();
  expect(screen.getByText(/3.40 GB needed/)).toBeInTheDocument();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
  click("Resume download");
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Resume qwen4"));
});

// Speed uses only newly transferred bytes, and never divides by a stalled rate.
it("estimates remaining layer time on slow networks", async () => {
  const { layerRate } = await import("./LocalAI.js");
  expect(layerRate(180000,1000,10800000)).toBe("180.0 KB/s · ~1m left in layer");
  expect(layerRate(0, 1000, 100)).toBe("");
});

const qwen = {...inventory.models[0],name:"qwen3:8b",tools:true};
const pipelineInventory: Inventory = {...inventory, models:[qwen], councilPipeline:true, reviewers:["codex","claude"]};
const lastRequest = () => JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body));

// A command is inserted into the local draft only, without reusing Lite's
// text-review path. Require a deliberate Agent selection before writing.
it("inserts commands, preserves task text and runs Full Local without sharing", async () => {
  open({...pipelineInventory, reviewers:[]});
  const select = await screen.findByLabelText("Council Mode");
  fireEvent.change(field(),{target:{value:"Фикс 🌙"}});
  fireEvent.change(select,{target:{value:"full"}});
  fireEvent.click(screen.getByText("Council commands"));
  const confirm = vi.spyOn(window, "confirm");
  expect(screen.getByText("/self-reflect")).toBeVisible();
  expect(await axe(screen.getByRole("dialog"))).toHaveNoViolations();
  fireEvent.click(screen.getByText("/council-implement"));
  expect(field()).toHaveFocus();
  expect(field()).toHaveValue("/council-implement Фикс 🌙");
  expect(screen.getByRole("button",{name:"Send locally"})).toBeDisabled();
  click("Agent");
  fetcher.mockResolvedValueOnce(result({type:"done",chat:{...chat,model:qwen.name}}));
  fireEvent.keyDown(field(),{key:"Enter",ctrlKey:true});
  await screen.findByText("Hi");
  expect(lastRequest()).toMatchObject({pipeline:"full",mode:"agent",text:"/council-implement Фикс 🌙"});
  expect(lastRequest()).not.toHaveProperty("reviewer");
  expect(lastRequest()).not.toHaveProperty("shareWithReviewer");
  expect(confirm).not.toHaveBeenCalled();
  expect(select).toHaveValue("full");
});

// Each hybrid send discloses the material going outside the host. A refusal
// has no side effects. Memory commands keep the chosen mode but grant no review.
it.each(["codex","claude"])("requires explicit Hybrid %s consent and keeps memory steps private", async reviewer => {
  open(pipelineInventory);
  const select = await screen.findByLabelText("Council Mode");
  fireEvent.change(select,{target:{value:"hybrid-"+reviewer}});
  const confirm = vi.spyOn(window,"confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.change(field(),{target:{value:"/prime project"}});
  fetcher.mockResolvedValueOnce(result({type:"done",chat:{...chat,model:qwen.name}}));
  click("Send locally");
  await screen.findByText("Hi");
  expect(lastRequest()).toMatchObject({reviewer,pipeline:"hybrid",text:"/prime project"});
  expect(lastRequest()).not.toHaveProperty("shareWithReviewer");
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.change(field(),{target:{value:"/council-plan chapter"}});
  fireEvent.keyDown(field(),{key:"Enter",metaKey:true});
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("approved tool results"));
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(field()).toHaveValue("/council-plan chapter");
  fetcher.mockResolvedValueOnce(result({type:"done",chat:{...chat,model:qwen.name,messages:[{role:"assistant",content:"Plan ready"}]}}));
  click("Send + "+(reviewer === "codex" ? "Codex" : "Claude")+" review");
  await screen.findByText("Plan ready");
  expect(lastRequest()).toMatchObject({pipeline:"hybrid",reviewer,shareWithReviewer:true,id:chat.id});
  expect(select).toHaveValue("hybrid-"+reviewer);
  expect(confirm).toHaveBeenCalledTimes(2);
});

// A command typed in Solo must not be sent as an imitation workflow.
it("prevents command fallback and only saves a lesson on explicit approval", async () => {
  open(pipelineInventory);
  const select = await screen.findByLabelText("Council Mode");
  fireEvent.change(field(),{target:{value:"/learn sample"}});
  fireEvent.keyDown(field(),{key:"Enter",ctrlKey:true});
  expect(fetcher).toHaveBeenCalledTimes(2);
  fireEvent.change(select,{target:{value:"full"}});
  fetcher.mockResolvedValueOnce(result({type:"done",chat:{...chat,model:qwen.name},proposal:{id:"learn-id",name:"learn",details:"sample"}}));
  click("Send locally");
  await screen.findByText("Save lesson");
  expect(fetcher).toHaveBeenCalledTimes(3);
  fetcher.mockResolvedValueOnce(result({type:"done",chat:{...chat,model:qwen.name}}));
  click("Save lesson");
  await screen.findByLabelText("Local message");
  expect(lastRequest()).toMatchObject({op:"decision",proposalId:"learn-id",approve:true});
});

// A Mac home path must be recoverable without losing a typed task or contacting a model.
it("blocks an out-of-scope home folder and restores the allowed folder and draft", async () => {
  open({...inventory,root:"/Users/demo/AuraLocalDemo"});
  const folder = await screen.findByLabelText("Project on the Aura host");
  fireEvent.change(folder,{target:{value:"/Users/demo/"}});
  fireEvent.change(field(),{target:{value:"Plan only"}});
  expect(screen.getByRole("button",{name:"Send locally"})).toBeDisabled();
  fireEvent.keyDown(field(),{key:"Enter",metaKey:true});
  expect(fetcher).toHaveBeenCalledTimes(2);
  click("Use allowed folder");
  expect(folder).toHaveValue("/Users/demo/AuraLocalDemo");
  expect(field()).toHaveValue("Plan only");
  expect(screen.getByRole("button",{name:"Send locally"})).toBeEnabled();
});

// Switching models keeps drafts and choices isolated. Returning to the workspace restores the same model.
it("preserves per-model local drafts, agent and Council selection",async()=>{
  const info={...pipelineInventory,sessionMemory:true,models:[qwen,{...qwen,name:"qwen3:4b"}]};
  function mount(){
    fetcher.mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(Response.json([]));
    return render(<Workspace inline cwd="/other" dismiss={vi.fn()} />);
  }
  const first=mount();
  const select=await screen.findByLabelText("Model");
  fireEvent.change(screen.getByLabelText("Council Mode"),{target:{value:"full"}});
  click("Agent");
  fireEvent.change(field(),{target:{value:"first draft"}});
  fireEvent.change(select,{target:{value:"qwen3:4b"}});
  expect(field()).toHaveValue("");
  fireEvent.change(field(),{target:{value:"other model"}});
  fireEvent.change(select,{target:{value:qwen.name}});
  expect(field()).toHaveValue("first draft");
  first.unmount();
  mount();
  expect(await screen.findByLabelText("Model")).toHaveValue(qwen.name);
  expect(screen.getByLabelText("Council Mode")).toHaveValue("full");
  expect(screen.getByText("Agent")).toHaveAttribute("aria-pressed","true");
  expect(field()).toHaveValue("first draft");
});

// Even with a reviewer selected, user test commands never request external review.
it("previews a local test before issuing the one-time grant",async()=>{
  open({...pipelineInventory,testCommands:true});
  await screen.findByText("Agent");
  click("Agent");
  click("Run tests");
  fireEvent.change(field(),{target:{value:"/test bun test"}});
  fetcher.mockResolvedValueOnce(result({type:"done",chat,proposal:{id:"t",name:"test",details:"bun test"}}));
  click("Preview command");
  await screen.findByText("Run test once");
  expect(lastRequest()).not.toHaveProperty("reviewer");
  fetcher.mockResolvedValueOnce(result({type:"done",chat}));
  click("Run test once");
  expect(lastRequest()).toMatchObject({confirmTest:true,approve:true,proposalId:"t"});
});

// A manual test does not grant tool use to a chat-only model.
it("previews a local test without enabling model tools",async()=>{
  open({...inventory,testCommands:true,models:[{...inventory.models[0]!,tools:false}]});
  await screen.findByText("Run tests");
  expect(screen.getByText("Agent")).toBeDisabled();
  click("Run tests");
  fireEvent.change(field(),{target:{value:"/test pwd"}});
  fetcher.mockResolvedValueOnce(result({type:"done",chat,proposal:{id:"t",name:"test",details:"pwd"}}));
  click("Preview command");
  await screen.findByText("Run test once");
  expect(lastRequest()).toMatchObject({mode:"agent",text:"/test pwd"});
});

// A server-normalized project path must keep the same draft and revoke on leave
// even when the owner has opted out of session notes.
it("restores a canonical project after a switch and finishes without notes",async()=>{
  open({...inventory,resumeLocal:true,sessionMemory:false,models:[...inventory.models,{...inventory.models[0]!,name:"qwen3:4b"}]});
  const folder=await screen.findByLabelText("Project on the Aura host");
  fireEvent.change(folder,{target:{value:"/project/."}});
  fireEvent.change(field(),{target:{value:"Hi"}});
  fetcher.mockResolvedValueOnce(result({type:"done",chat:{...chat,revision:"r1"}}));
  click("Send locally");
  await screen.findByText("Delete conversation");
  expect(folder).toHaveValue(chat.cwd);
  fireEvent.change(field(),{target:{value:"still here"}});
  fetcher.mockResolvedValue(new Response(null,{status:204}));
  const select=screen.getByLabelText("Model");
  fireEvent.change(select,{target:{value:"qwen3:4b"}});
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe("/api/local/finish");
  fireEvent.change(select,{target:{value:chat.model}});
  expect(field()).toHaveValue("still here");
});
