import {expect, it} from "vitest";
import {priorKnowledge, sessionKnowledge} from "./local-memory.js";
import type { Chat } from "./local-types.js";

// Session evidence must stay scoped and omit source code, tool input and unfinished answers.
it("indexes completed lessons and outcomes only for the same project and Ollama host",()=>{
  const base:Chat={id:"old",model:"qwen3:8b",digest:"a",cwd:"/project",host:"loopback",messages:[
    {role:"user",content:"private input"},
    {role:"assistant",stage:"self-reflect",content:"Use a separate fixture. ```private code```"},
    {role:"assistant",interrupted:true,content:"private fragment"},
    {role:"tool",toolName:"test",content:"Exit code 3\nprivate output"},
  ]};
  const memory=sessionKnowledge(base);
  expect(memory).not.toContain("private");
  expect(memory).toContain("Exit code 3");
  const source={...base,memory};
  expect(priorKnowledge([source],{...base,id:"new"},"fixture")).toContain("separate fixture");
  expect(priorKnowledge([source],{...base,id:"new",cwd:"/other"},"")).toBe("");
  expect(priorKnowledge([source],{...base,id:"new",host:"different"},"")).toBe("");
});

// Old snapshots and newly derived notes need the same short-secret protection.
it("masks short credentials and preserves repeated failures in order",()=>{
  const chat:Chat={id:"1",cwd:"/a",host:"local",model:"m",digest:"d",memory:"password=hideMe",messages:[
    {role:"assistant",content:"token=hideMe"},
    ...[1,0,1].map(code=>({role:"tool" as const,toolName:"test",content:"Exit code "+code})),
  ]};
  expect(sessionKnowledge(chat)).not.toContain("hideMe");
  expect(sessionKnowledge(chat).match(/Exit code \d/g)).toEqual(["Exit code 1","Exit code 0","Exit code 1"]);
  expect(priorKnowledge([chat],{...chat,id:"2"},"")).not.toContain("hideMe");
});

// Short HTTP credentials can fall below the general logger's length threshold.
it("redacts short authorization headers before indexing",()=>{
  const memory=sessionKnowledge({id:"1",cwd:"/a",host:"local",model:"m",digest:"d",messages:[
    {role:"assistant",content:'Authorization: Bearer hush\n"Authorization":"Basic hide"'},
  ]});
  expect(memory).not.toMatch(/hush|hide/);
});
