import type { RadarFinding, RadarSource } from "./radar-types.js";

export class RadarSourceError extends Error {}
/** Fixed public origins only: no user credentials or link-following. */
export async function fetchRadarSource(source: RadarSource, signal: AbortSignal, fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<RadarFinding[]> {
  const official = source.kind === "official" ? source.value === "openai-models" ? "https://developers.openai.com/api/docs/models.md" : "https://platform.claude.com/docs/en/models/overview.md" : null;
  const url = official ?? (source.kind === "repo"
    ? `https://api.github.com/repos/${source.value}/releases/latest`
    : `https://api.github.com/search/repositories?q=${encodeURIComponent(source.value + " archived:false fork:false")}&sort=updated&order=desc&per_page=20`);
  const res = await fetcher(url, { signal, redirect: "error", headers: { Accept: "application/vnd.github+json", "User-Agent": "Aura-Improvement-Radar" } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new RadarSourceError(res.status === 429 || res.status === 403 ? "Лимит GitHub или доступ ограничен" : res.status === 401 ? "GitHub отклонил запрос" : "Источник недоступен");
  }
  const reader = res.body?.getReader();
  if (!reader) throw new RadarSourceError("Пустой ответ источника");
  // Stable release responses include asset metadata, but never download assets.
  const limit = source.kind === "repo" ? 1_000_000 : 256_000;
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new RadarSourceError("Ответ источника превышает лимит");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const text = Buffer.concat(chunks).toString("utf8");
  if (official) {
    const matches = text.match(source.value === "openai-models" ? /gpt-[a-z0-9]+(?:[.-][a-z0-9]+){0,4}/g : /claude-[a-z]+-\d+(?:[.-]\d+){0,2}/g) ?? [];
    const ids = [...new Set(matches.map(x => x.replace(/\.md$/, "")).filter(x => x.length <= 100))].sort();
    if (!ids.length || ids.length > 256) throw new RadarSourceError("Каталог изменил формат или модели не распознаны");
    return [{ repo: source.value === "openai-models" ? "OpenAI/models" : "Anthropic/models", title: ids.slice(0, 10).join(", "), url: official, publishedAt: null, topics: ["official-models"], kind: "catalog", modelIds: ids }];
  }
  const raw: unknown = JSON.parse(text);
  if (source.kind === "repo") {
    const release = raw as { tag_name?: unknown; prerelease?: unknown; draft?: unknown; published_at?: unknown } | null;
    if (!release || typeof release.tag_name !== "string" || !release.tag_name.trim() ||
        release.tag_name.length > 200 || release.prerelease !== false || release.draft !== false) {
      throw new RadarSourceError("Формат стабильного релиза изменился");
    }
    const tag = release.tag_name;
    const date = release.published_at;
    return [{
      repo: source.value, title: tag, kind: "release", topics: [],
      url: `https://github.com/${source.value}/releases/tag/${encodeURIComponent(tag)}`,
      publishedAt: typeof date === "string" && Number.isFinite(Date.parse(date)) ? date : null,
    }];
  }
  const items = raw && typeof raw === "object" ? (raw as { items?: unknown }).items : null;
  if (!Array.isArray(items)) throw new RadarSourceError("Формат источника изменился");
  const findings: RadarFinding[] = [];
  for (const item of items.slice(0, 20)) {
    if (!item || typeof item !== "object") continue;
    const repo = item.full_name;
    if (typeof repo !== "string" || !/^[a-zA-Z0-9_-]{1,39}\/[a-zA-Z0-9_.-]{1,60}$/.test(repo) || repo.includes("..")) continue;
    const date = item.updated_at;
    findings.push({
      repo, title: typeof item.name === "string" ? item.name.slice(0, 200) : repo,
      url: `https://github.com/${repo}`,
      publishedAt: typeof date === "string" && Number.isFinite(Date.parse(date)) ? date : null,
      description: typeof item.description === "string" ? item.description.slice(0, 280) : undefined,
      topics: Array.isArray(item.topics) ? item.topics.filter((x: unknown): x is string => typeof x === "string").slice(0, 20).map((x: string) => x.slice(0, 80)) : [],
    });
  }
  return findings;
}
