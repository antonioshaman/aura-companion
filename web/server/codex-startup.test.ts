import { expect, it } from "vitest";
import { isCodexStartupNotice } from "./cli-launcher.js";

// Codex writes its healthy startup banner to stderr alongside actual failures.
it("only classifies the loopback startup banner as informational", () => {
  const banner = "codex app-server (WebSockets)\n  listening on: ws://127.0.0.1:4500\n  readyz: http://127.0.0.1:4500/readyz\n  healthz: http://127.0.0.1:4500/healthz\n  note: binds localhost only (use SSH port-forwarding for remote access)";
  expect(isCodexStartupNotice(banner)).toBe(true);
  expect(isCodexStartupNotice(banner + "\nError: connection lost")).toBe(false);
  expect(isCodexStartupNotice("listening on: ws://0.0.0.0:4500")).toBe(false);
});
