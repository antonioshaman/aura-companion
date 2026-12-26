import type { LocalEvent } from "../server/local-types.js";

// A dropped connection must never turn a partial tool call into an approval.
export async function consumeLocalStream(
  response: Response,
  update: (event: Extract<LocalEvent, { type: "progress" | "delta" }>) => void,
): Promise<Extract<LocalEvent, { type: "done" | "error" }>> {
  if (!response.body) throw new Error("Missing local response.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = response.body.getReader();
  let pending = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split("\n");
      pending = done ? "" : lines.pop()!;
      if (pending.length > 16 * 1024 * 1024) throw new Error("Local response exceeded the size limit.");
      for (const line of lines) {
        if (!line.trim()) continue;
        let event: LocalEvent;
        try { event = JSON.parse(line); }
        catch { throw new Error("Invalid local response."); }
        if (event?.type === "done" || event?.type === "error") return event;
        if (event?.type === "progress" && typeof event.status === "string") update(event);
        else if (event?.type === "delta" && typeof event.text === "string") update(event);
        else throw new Error("Unexpected local response.");
      }
      if (done) throw new Error("Local response interrupted. Refresh to check saved history.");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
