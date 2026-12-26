import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redactKnowledge } from "./local-knowledge.js";
import type { Chat } from "./local-types.js";

// One operator and one writer per installation. A single atomic snapshot
// avoids accepting a file path from a client and never contains approvals.
export class LocalHistory {
  constructor(private readonly directory: string) {}

  async read(): Promise<Chat[]> {
    try {
      const chats = JSON.parse(await readFile(join(this.directory, "local-chats.json"), "utf8"));
      if (!Array.isArray(chats) || chats.some(c => !c?.id || !Array.isArray(c.messages))) {
        throw new Error("Invalid local history");
      }
      // Also sanitize snapshots saved by earlier preview versions.
      for (const chat of chats) if (chat.memory) chat.memory = redactKnowledge(chat.memory);
      return chats;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async write(chats: Chat[]) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temp = join(this.directory, ".local-" + randomUUID());
    try {
      await writeFile(temp, JSON.stringify(chats), { flag: "wx", mode: 0o600 });
      await rename(temp, join(this.directory, "local-chats.json"));
    } finally {
      await rm(temp, { force: true });
    }
  }
}
