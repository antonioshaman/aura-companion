import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

// Known large layers from Ollama library manifests. No runtime registry requests.
// Ignore unknown revisions, sparse holes and unverified part-file lengths.
const layers: Record<string, string[]> = {
  "qwen3:1.7b": ["3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6"],
  "qwen3:4b": ["3e4cb14174460404e7a233e531675303b2fbf7749c02f91864fe311ab6344e4f"],
  "qwen3:8b": ["a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f"],
  "qwen4:35b-a3b": ["daea797ee6a0390bb39e5326cc8655400d2adaff038a9ef663991723546af1f5",
    "fa3362663e3f003bf4b5af85b263beab3f9ca2deb1375b4237445cba3e159b2e"],
};

async function partialBytes(path: string, files: string[], digest: string) {
  const prefix = "sha256-" + digest + "-partial";
  if (!files.includes(prefix)) return 0;
  const data = await lstat(join(path, prefix));
  if (!data.isFile()) return 0;
  let completed = 0;
  let end = 0;
  const parts = files.filter(f => f.startsWith(prefix + "-") && /^\d+$/.test(f.slice(prefix.length + 1)));
  if (parts.length > 256) return 0;
  parts.sort((a,b) => Number(a.slice(prefix.length+1)) - Number(b.slice(prefix.length+1)));
  for (const part of parts) {
    const file = join(path, part);
    const info = await lstat(file);
    if (!info.isFile() || info.size > 4096) return 0;
    const { Offset, Size, Completed } = JSON.parse(await readFile(file, "utf8"));
    if (![Offset, Size, Completed].every(Number.isSafeInteger) || Offset < end ||
        Completed < 0 || Completed > Size || Offset + Completed > data.size) return 0;
    end = Offset + Size;
    completed += Completed;
  }
  return Math.min(data.blocks * 512, completed);
}

export async function savedLayers(root: string) {
  const path = join(root, "blobs");
  const files = await readdir(path).catch(() => [] as string[]);
  const result = new Map<string, number>();
  for (const [model, hashes] of Object.entries(layers)) {
    let count = 0;
    for (const hash of hashes) count += await partialBytes(path, files, hash).catch(() => 0);
    if (count > 0) result.set(model, count);
  }
  return result;
}
