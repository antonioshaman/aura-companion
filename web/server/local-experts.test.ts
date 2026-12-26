import { expect, it, vi } from "vitest";
import { runExperts } from "./local-experts.js";

const base = {
  stage: "council-plan" as const,
  context: "Добавить историю",
  signal: new AbortController().signal,
  progress: () => {},
};

// Deliberately finish the second role first. Its output must not leak into
// subsequent prompts or reorder the final report.
it("schedules ten independent plans within the worker limit before synthesis", async () => {
  const calls: string[] = [];
  const progress = vi.fn();
  let active = 0;
  let peak = 0;
  const report = await runExperts({
    ...base, concurrency: 2, progress,
    async generate(prompt) {
      const n = calls.push(prompt);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, n === 1 ? 12 : 1));
      active--;
      return "evidence-" + n;
    },
  });
  expect(peak).toBe(2);
  expect(calls).toHaveLength(11);
  expect(new Set(calls.slice(0, 10)).size).toBe(10);
  for (const prompt of calls.slice(0, 10)) {
    expect(prompt).toContain(base.context);
    expect(prompt).not.toContain("evidence-");
  }
  expect(calls[10]).toContain("ordered implementation plan");
  for (let i = 1; i <= 10; i++) expect(calls[10]).toContain("evidence-" + i);
  expect(report).toMatch(/evidence-11.*Security.*evidence-1.*Architecture.*evidence-2/s);
  expect(progress).toHaveBeenLastCalledWith(expect.stringContaining("10/10 done · Synthesis"), 10, 10);
});

// A verbose review cannot consume another expert's output allowance.
it("retains all ten review sections and bounds Unicode output in bytes", async () => {
  const generate = vi.fn(async (_prompt: string) => "🌙ю".repeat(9000));
  const result = await runExperts({ ...base, stage: "council-review", generate });
  expect(generate.mock.calls[0][0]).toContain("failing example");
  expect(generate.mock.calls[10][0]).toContain("prioritized code review");
  expect(result.match(/^## /gm)).toHaveLength(10);
  expect(Buffer.byteLength(result)).toBeLessThan(24000);
  expect(result).not.toContain("�");
});

// Stop must cancel in-flight calls and suppress queued roles and synthesis.
it("does no work after cancellation", async () => {
  const controller = new AbortController();
  const generate = vi.fn(async () => { controller.abort(); return "discard"; });
  const opts = { ...base, signal: controller.signal, concurrency: 2, generate };
  await expect(runExperts(opts)).rejects.toMatchObject({name: "AbortError"});
  await expect(runExperts(opts)).rejects.toMatchObject({name: "AbortError"});
  expect(generate).toHaveBeenCalledTimes(1);
});

// Retain the original failure while waiting for the sibling's abort cleanup.
it("drains failed panels without dispatching synthesis", async () => {
  let drained = false;
  const generate = vi.fn(async (prompt: string, signal: AbortSignal) => {
    if (prompt.includes("Security expert")) throw new Error("offline");
    await new Promise(resolve => signal.addEventListener("abort", resolve, {once:true}));
    drained = true;
    return "discard";
  });
  await expect(runExperts({...base, concurrency: 2, generate})).rejects.toThrow("offline");
  expect(drained).toBe(true);
  expect(generate).toHaveBeenCalledTimes(2);
});

// Operators can force one slot on CPU-only machines, never a partial panel.
it("rejects empty assignments or missing expert output", async () => {
  vi.stubEnv("COMPANION_LOCAL_EXPERT_CONCURRENCY", "1");
  try {
    const generate = vi.fn(async () => " ");
    await expect(runExperts({...base, context:" ", generate})).rejects.toThrow("Supply");
    await expect(runExperts({...base, generate})).rejects.toThrow("Empty");
    expect(generate).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllEnvs(); }
});
