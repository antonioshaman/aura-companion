import { createHash } from "node:crypto";
import { radarIdeaKind, type RadarFinding, type RadarIdea, type RadarSnapshot } from "./radar-types.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);

export function evaluateFindings(findings: RadarFinding[]): RadarIdea[] {
  const ideas = new Map<string, RadarIdea>();
  for (const finding of findings) {
    const repo = finding.repo.toLowerCase();
    if (repo === "aurashaman/aura-companion" || repo === "antonioshaman/aura-companion") continue;
    const cli = repo === "openai/codex" || repo === "anthropics/claude-code";
    const topic = finding.topics.join(" ").toLowerCase();
    const kind = finding.kind ?? (finding.topics.includes("official-models") ? "catalog" : undefined);
    if (!kind && (repo === "the-vibe-company/companion" || (!cli && !/\b(mcp(?:-server)?|ai-agents|agent-framework|coding-agent)\b/.test(topic)))) continue;
    const id = hash(kind ? `${repo}\0${kind}\0${kind === "release" ? finding.title : finding.modelIds?.join(",") ?? finding.title}` : repo);
    if (ideas.has(id)) continue;
    let title = `Оценить интеграцию ${finding.repo}`;
    let benefit = finding.description ?? "Описание проекта доступно по ссылке.";
    let gap = "Определите, какую задачу в Aura решит этот проект и есть ли уже такой инструмент.";
    if (kind === "release") {
      title = `${finding.repo} · ${finding.title}`;
      benefit = "Стабильный выпуск из GitHub Releases.";
      gap = repo === "openai/codex" ? "Проверить App Server, каталог моделей и восстановление сессий." :
        repo === "anthropics/claude-code" ? "Проверить stream-json, разрешения и восстановление сессий." :
        "Сверить изменения с используемыми в Aura возможностями.";
    } else if (kind === "catalog") {
      title = `Сверить официальный каталог ${finding.repo}`;
      benefit = `В официальной документации упомянуты ${finding.title}. Доступность для аккаунта требует проверки.`;
      gap = "Подтвердить доступность по каталогу выбранного аккаунта.";
    }
    if (!kind && cli) {
      title = `Проверить обновления ${finding.repo}`;
      gap = "Применимость и отсутствие аналогов в Aura требуют проверки.";
    }
    ideas.set(id, { id, kind, modelIds: finding.modelIds, title, benefit, gap, url: finding.url, publishedAt: finding.publishedAt, confidence: "candidate", complexity: "Не оценена" });
  }
  return prioritizeIdeas([...ideas.values()]);
}

export function prioritizeIdeas(ideas: RadarIdea[]): RadarIdea[] {
  return [...ideas].sort((a, b) => Number(!!radarIdeaKind(b)) - Number(!!radarIdeaKind(a)));
}

/** Carry a legacy release decision forward only when its saved evidence matches this event. */
export function migrateRadarDecisions(state: RadarSnapshot, ideas: RadarIdea[]): void {
  for (const idea of ideas) {
    if (!idea.kind || state.decisions[idea.id]) continue;
    const legacy = [...Object.values(state.decisionIdeas ?? {}), ...state.ideas].find(old =>
      !old.kind && state.decisions[old.id] && old.url === idea.url &&
      (idea.kind === "release" || old.benefit === idea.benefit));
    if (!legacy) continue;
    state.decisions[idea.id] = state.decisions[legacy.id];
    (state.decisionIdeas ??= {})[idea.id] = idea;
    state.ideas = state.ideas.filter(old => old.id !== legacy.id);
    delete state.decisions[legacy.id];
    delete state.decisionIdeas[legacy.id];
  }
}

export function radarEventSource(idea: RadarIdea): string | undefined {
  const kind = radarIdeaKind(idea);
  if (kind === "release") return idea.url.split("/releases/tag/")[0].toLowerCase();
  if (kind === "catalog") return idea.url;
}

export function describeModelChanges(ideas: RadarIdea[], previous: RadarIdea[]): void {
  for (const idea of ideas) {
    if (!idea.modelIds) continue;
    const former = previous.find(candidate => candidate.url === idea.url && candidate.modelIds);
    if (!former?.modelIds) continue;
    if (former.id === idea.id) {
      idea.modelChanges = former.modelChanges;
      continue;
    }
    const before = new Set(former.modelIds);
    const after = new Set(idea.modelIds);
    const added = idea.modelIds.filter(model => !before.has(model));
    const removed = former.modelIds.filter(model => !after.has(model));
    const describe = (models: string[]) => models.slice(0, 5).join(", ") + (models.length > 5 ? ` и ещё ${models.length - 5}` : "");
    idea.modelChanges = [
      added.length ? `Новые упоминания: ${describe(added)}.` : "",
      removed.length ? `Больше не упоминаются: ${describe(removed)}.` : "",
    ].filter(Boolean).join(" ");
  }
}
