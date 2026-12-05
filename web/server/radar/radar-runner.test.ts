import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RadarRunner } from "./radar-runner.js";
import { evaluateFindings } from "./radar-evaluator.js";
import { RadarStore } from "./radar-store.js";
const dirs: string[] = [];
const finding = { repo: "openai/codex", title: "Update", url: "https://github.com/openai/codex", publishedAt: null, topics: [] };
function fixture() { const dir = mkdtempSync(join(tmpdir(), "radar-run-")); dirs.push(dir); return new RadarStore(join(dir, "state.json")); }
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
describe("single-flight read-only radar", () => {
  // Real store + evaluator: a failed scan must preserve evidence and dismissals.
  it("keeps decisions across an in-flight scan and retains last good results on failure", async () => {
    const store = fixture(); const initial = store.read(); initial.config.sources = [initial.config.sources[0]]; store.write(initial); let now = 1_000_000; let fail = false;
    const runner = new RadarRunner(store, async () => { if (fail) throw new Error("secret error must not leak"); return [finding]; }, () => now);
    const first = await runner.run(); expect(first.counts.proposals).toBe(1); expect(first.lastSuccess).toBe(now);
    now += 61000; fail = true;
    const next = await runner.run(); expect(next.outcome).toBe("error"); expect(next.lastSuccess).toBe(first.lastSuccess); expect(next.ideas).toEqual(first.ideas);
    expect(JSON.stringify(next)).not.toContain("secret error");
    now += 61000;
    let release!: () => void;
    const waiting = new RadarRunner(store, async () => { await new Promise<void>(r => { release = r; }); return [finding]; }, () => now);
    const run = waiting.run(); await expect(waiting.run()).rejects.toThrow("уже идёт");
    store.decide(first.ideas[0].id, "dismissed");
    // Only use one source on subsequent turns so the controlled adapter resolves once.
    const state = store.read(); state.config.sources = [state.config.sources[0]]; store.write(state);
    release(); await run; waiting.dispose();
    expect(store.read().decisions[first.ideas[0].id]).toBe("dismissed");
  });
  it("deadline releases a hung adapter and restart does not replay missed days", async () => {
    vi.useFakeTimers(); const store = fixture();
    const s = store.read(); s.config.enabled = true; s.config.sources = [s.config.sources[0]]; store.write(s);
    const acquire = vi.fn(() => new Promise<never>(() => {}));
    const runner = new RadarRunner(store, acquire);
    const run = runner.run(); await vi.advanceTimersByTimeAsync(60001); expect((await run).outcome).toBe("error"); expect(runner.view().running).toBe(false);
    runner.dispose(); const restartAcquire = vi.fn().mockResolvedValue([]);
    const restart = new RadarRunner(store, restartAcquire); restart.start(); await vi.advanceTimersByTimeAsync(60_000);
    expect(restartAcquire).not.toHaveBeenCalled(); restart.dispose();
  });
  it("stores partial success separately and ignores automatic scans when disabled", async () => {
    vi.useFakeTimers(); const store = fixture(); let calls = 0;
    const acquire = vi.fn(async () => { if (calls++ > 0) throw new Error(); return [finding]; });
    const runner = new RadarRunner(store, acquire); runner.start(); await vi.advanceTimersByTimeAsync(120000); expect(acquire).not.toHaveBeenCalled();
    const result = await runner.run(); expect(result.outcome).toBe("partial"); expect(result.lastSuccess).toBeNull(); expect(result.counts.proposals).toBe(1); runner.dispose();
  });
});

// A process restart must not present a half-written attempt as a completed scan.
it("shows interruption after restart without retaining a permanent running flag", () => {
  const store = fixture(); const state = store.read(); state.lastAttempt = 1000; store.write(state);
  const restarted = new RadarRunner(store, async () => []);
  expect(restarted.view()).toMatchObject({ running: false, outcome: "error", lastSuccess: null });
  expect(restarted.view().sourceErrors[0]).toContain("не завершилась");
  restarted.dispose();
});

// RIT-1: partial acquisition cannot evict the previous good evidence at the hard cap.
it("retains all prior evidence when a partial scan fills the budget", async () => {
 const store=fixture(); const s=store.read();
 const make=(prefix:string)=>Array.from({length:100},(_,i)=>({repo:`team/${prefix}${i}`,title:"",url:`https://github.com/team/${prefix}${i}`,publishedAt:null,topics:["mcp-server"]}));
 s.ideas=evaluateFindings(make("old"));s.config.sources=[{kind:"search",value:"topic:mcp-server"},{kind:"repo",value:"missing/repo"}];store.write(s);
 const runner=new RadarRunner(store,async source=>{if(source.kind==="repo")throw new Error();return make("new");});
 expect((await runner.run()).outcome).toBe("partial");expect(store.read().ideas.map(i=>i.id)).toEqual(s.ideas.map(i=>i.id)); runner.dispose();
});
// FOWLER-1: decided evidence outlives replaceable search results and can actually be restored after restart.
it("preserves named decisions through successful replacement and restores the proposal", async()=>{
 const store=fixture();const s=store.read();s.config.sources=[s.config.sources[0]];store.write(s);let now=1_000_000;
 const first=new RadarRunner(store,async()=>[finding],()=>now);const v=await first.run();store.decide(v.ideas[0].id,"implemented");now+=61000;
 const second=new RadarRunner(store,async()=>[],()=>now);await second.run();
 // Recreate from its real backing path without relying on in-memory runner state.
 const restarted=new RadarStore(join(dirs.at(-1)!,"state.json"));
 expect(restarted.read().decisionIdeas?.[v.ideas[0].id]).toEqual(v.ideas[0]);
 restarted.decide(v.ideas[0].id,"restore");expect(restarted.read().ideas).toContainEqual(v.ideas[0]);expect(restarted.read().decisions).toEqual({});first.dispose();second.dispose();
});
// BECK-1: positive scheduled behavior, one run per day and durable results, not just disabled guards.
it("automatically scans opted-in sources once each due day",async()=>{
 vi.useFakeTimers();vi.setSystemTime(Date.parse("2026-11-26T00:00:00Z"));const store=fixture();const s=store.read();s.config.enabled=true;s.config.sources=[s.config.sources[0]];store.write(s);
 const acquire=vi.fn(async()=>[finding]);const runner=new RadarRunner(store,acquire);runner.start();
 await vi.advanceTimersByTimeAsync(60_000);expect(acquire).toHaveBeenCalledTimes(1);expect(store.read().ideas).toHaveLength(1);expect(store.read().lastAttempt).toBe(Date.now());
 await vi.advanceTimersByTimeAsync(86_340_000);expect(acquire).toHaveBeenCalledTimes(1);
 await vi.advanceTimersByTimeAsync(60_000);expect(acquire).toHaveBeenCalledTimes(2);runner.dispose();
});

// A decision belongs to the release, and official evidence survives a full search budget.
it("surfaces the next release after a decision even behind five full searches", async () => {
  const store = fixture();
  const state = store.read();
  state.config.sources = [
    ...Array.from({ length: 5 }, (_, i) => ({ kind: "search" as const, value: String(i) })),
    { kind: "repo", value: "openai/codex" },
  ];
  store.write(state);
  let now = 1_000_000;
  let tag = "v1.0.0";
  const runner = new RadarRunner(store, async source => source.kind === "repo"
    ? [{ ...finding, kind: "release", title: tag, url: `https://github.com/openai/codex/releases/tag/${tag}` }]
    : Array.from({ length: 20 }, (_, i) => ({ ...finding, repo: `team/tool-${source.value}-${i}`, url: `https://github.com/team/tool-${source.value}-${i}`, topics: ["mcp-server"] })), () => now);
  const first = await runner.run();
  expect(first.ideas).toHaveLength(100);
  expect(first.ideas[0].url).toContain(tag);
  store.decide(first.ideas[0].id, "dismissed");
  now += 61_000;
  expect((await runner.run()).counts.proposals).toBe(99);
  tag = "v1.1.0";
  now += 61_000;
  const next = await runner.run();
  expect(next.ideas[0].url).toContain(tag);
  expect(next.ideas[0].id).not.toBe(first.ideas[0].id);
  expect(next.counts.proposals).toBe(100);
  expect(next.decisionIdeas?.[first.ideas[0].id]).toEqual(first.ideas[0]);
});

// Starting a scan after a failure must replace its stale status if the process exits.
it.each(["partial", "error"] as const)("detects a restart after an unfinished attempt following %s", async outcome => {
  const store = fixture();
  store.write({ ...store.read(), outcome, sourceErrors: ["старая ошибка"] });
  const runner = new RadarRunner(store, () => new Promise(() => {}));
  const pending = runner.run();
  runner.dispose();
  await pending;
  expect(new RadarRunner(store).view().sourceErrors).toEqual(["Предыдущая проверка не завершилась; результаты сохранены."]);
});

// Some providers reorder their docs without changing the catalog. Only a new
// model set should create an event, and its visible delta must survive rescans.
it("records catalog changes while keeping decisions and the displayed delta on repeat", async () => {
  const store = fixture();
  const state = store.read();
  state.config.sources = [{ kind: "official", value: "openai-models" }];
  store.write(state);
  let now = 1_000_000;
  let modelIds = ["gpt-one", "gpt-two"];
  const runner = new RadarRunner(store, async () => [{
    ...finding, repo: "OpenAI/models", title: modelIds.join(", "), url: "https://developers.openai.com/api/docs/models.md",
    kind: "catalog", modelIds, topics: ["official-models"],
  }], () => now);
  const old = (await runner.run()).ideas[0];
  store.decide(old.id, "implemented");
  modelIds = ["gpt-one", "gpt-three"];
  now += 61_000;
  const updated = (await runner.run()).ideas[0];
  expect(updated.id).not.toBe(old.id);
  expect(updated.modelChanges).toBe("Новые упоминания: gpt-three. Больше не упоминаются: gpt-two.");
  now += 61_000;
  expect((await runner.run()).ideas[0]).toEqual(updated);
});

// Upgrading a v1 snapshot keeps a decision on the exact same release.
it("migrates only the matching release decision from an older persisted snapshot", async () => {
  const store = fixture();
  const url = "https://github.com/openai/codex/releases/tag/v1.0.0";
  const [legacy] = evaluateFindings([{ ...finding, url }]);
  const state = store.read();
  store.write({
    ...state, config: { ...state.config, sources: [{ kind: "repo", value: "openai/codex" }] },
    ideas: [legacy], decisions: { [legacy.id]: "implemented" }, decisionIdeas: { [legacy.id]: legacy },
  });
  const result = await new RadarRunner(store, async () => [{ ...finding, kind: "release", title: "v1.0.0", url }]).run();
  expect(result.counts.proposals).toBe(0);
  expect(result.ideas[0].id).not.toBe(legacy.id);
  expect(result.decisions).toEqual({ [result.ideas[0].id]: "implemented" });
  expect(result.decisionIdeas?.[result.ideas[0].id]).toEqual(result.ideas[0]);
});
