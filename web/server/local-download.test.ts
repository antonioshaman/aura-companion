import { expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { savedLayers } from "./local-download.js";

// Preallocation is not progress. Only count valid, disjoint Ollama part records.
it("checks actual part counters and ignores unrelated or corrupt records", async () => {
  const dir = await mkdtemp(join(tmpdir(), "aura-parts-"));
  try {
    await mkdir(join(dir,"blobs"));
    const file = join(dir,"blobs/sha256-a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f-partial");
    await writeFile(file, Buffer.alloc(8192, 1));
    expect((await savedLayers(dir)).size).toBe(0);
    await writeFile(file+"-0", JSON.stringify({Offset:0,Size:4096,Completed:2048}));
    expect((await savedLayers(dir)).get("qwen3:8b")).toBe(2048);
    await writeFile(file+"-1", JSON.stringify({Offset:0,Size:4096,Completed:2048}));
    expect((await savedLayers(dir)).size).toBe(0);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
