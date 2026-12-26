import { redactKnowledge } from "./local-knowledge.js";
import type { Chat } from "./local-types.js";

// Eager private checkpoint: browsers can disappear without a close notification.
// Retain compact, labelled evidence, never raw test output, tool inputs or grants.
export function sessionKnowledge(chat: Chat): string {
  const events: string[] = [];
  let reflection = "";
  let takeaway = "";
  const clean = (s:string) => Array.from(redactKnowledge(s)
    .replace(/```[\s\S]*?(```|$)/g,"[code]")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/gu," ").trim()).slice(0,600).join("");
  for (const item of chat.messages) {
    if (item.interrupted || item.call) continue;
    if (item.role === "tool") {
      if (item.toolName === "test") {
        const status = item.content.match(/^(Exit code \d+|Stopped|Timed out|Signal SIG[A-Z]+)/)?.[1];
        if (status) events.push("Test · " + status);
      } else if (item.content.startsWith("Saved ") && ["create_file","replace_text"].includes(item.toolName ?? "")) {
        events.push("Changed · " + clean(item.content.slice(6)).slice(0,140));
      }
    }
    if (item.role !== "assistant" || !item.content || item.stage === "prime" || item.stage === "learn" || item.stage === "test") continue;
    if (item.stage === "self-reflect" || item.stage === "self-improvement") reflection = clean(item.content);
    else takeaway = clean(item.content);
  }
  return [...events.slice(-6), reflection && "Reflection (unverified) · " + reflection,
    takeaway && "Last answer excerpt (unverified) · " + takeaway].filter(Boolean).join("\n");
}

// Only an explicit /prime reads other conversations. No propagation across projects.
export function priorKnowledge(chats: Chat[], current: Chat, focus: string) {
  const terms = focus.toLowerCase().split(/\s+/).filter(Boolean);
  return chats.map(c => ({...c, memory:c.memory && redactKnowledge(c.memory)})).filter(c => c.id !== current.id && c.cwd === current.cwd && c.host === current.host && c.memory &&
      (!terms.length || terms.some(term => c.memory!.toLowerCase().includes(term))))
    .slice(0,4).map(c => "Local session · " + c.memory).join("\n").slice(0,4000);
}
