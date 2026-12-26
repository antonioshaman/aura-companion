import { it,expect,vi } from "vitest";
import { reviewCommand, localReviewers, reviewLocalTurn } from "./local-council.js";
import { isQwen } from "./local-types.js";
const run = vi.hoisted(() => vi.fn());
vi.mock("./second-reviewer.js",()=>({buildSecondReviewEnv:()=>({}),runHeadless:run}));
vi.mock("./path-resolver.js",()=>({resolveBinary:(name:string)=>name,getEnrichedPath:()=>"/usr/bin"}));
vi.mock("./settings-manager.js",()=>({getSettings:()=>({})}));

// Layer ablations must not allow a paid turn through a direct POST.
it("honors both switches and Qwen catalog names",()=>{
  expect(localReviewers({})).toEqual(["codex","claude"]);
  for(const name of ["OBSERVER","COUNCIL"]) expect(localReviewers({["COMPANION_LAYER_"+name]:"0"})).toEqual([]);
  expect(isQwen("qwen4:35b-a3b")).toBe(true);
  expect(isQwen("llama3.1:8b")).toBe(false);
});

// No actual external CLI is executed. Material is stdin only; the cwd is disposable.
it.each(["codex","claude"] as const)("isolates %s and masks recognized credentials",async reviewer=>{
  run.mockResolvedValueOnce({exitCode:0,stdout:"Fix off-by-one",stderr:""});
  const result = await reviewLocalTurn(reviewer,"review this","answer",new AbortController().signal);
  expect(result).toBe("Fix off-by-one");
  const [argv,opts] = run.mock.calls.at(-1)!;
  expect(opts.cwd).toContain("aura-local-review-");
  expect(argv).not.toContain("answer");
  expect(opts.stdin).toContain('"question":"review this"');
  expect(argv).toContain(reviewer==="codex"?"--ignore-user-config":"--strict-mcp-config");
  expect(reviewCommand("bin",reviewer)).toContain(reviewer==="codex"?"read-only":"dontAsk");
});
