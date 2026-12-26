// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { axe } from "vitest-axe";
import { IdePanel } from "./IdePanel.js";
import { api } from "../api.js";
vi.mock("../api.js", () => ({ api: { editorStatus: vi.fn() } }));

// Only confirmed status may produce a disconnect action. Escape returns to the composer.
it("queries the current session, connects and disconnects explicitly", async () => {
  const idle = { editors: ["VS Code"], cwd: "/project", status: "disabled" };
  vi.mocked(api.editorStatus).mockResolvedValue(idle).mockResolvedValueOnce(idle)
    .mockResolvedValueOnce({ ...idle, status: "connected" });
  const close = vi.fn();
  const { container } = render(<IdePanel sessionId="a" connected onClose={close} />);
  fireEvent.click(await screen.findByText("Connect"));
  expect(api.editorStatus).toHaveBeenCalledWith("a", true);
  fireEvent.click(await screen.findByText("Disconnect"));
  expect(api.editorStatus).toHaveBeenCalledWith("a", false);
  await screen.findByText("Connect");
  fireEvent.keyDown(screen.getByText("Close"), { key: "Escape" });
  expect(close).toHaveBeenCalled();
  expect(await axe(container)).toHaveNoViolations();
});

// Codex can open the same workspace but cannot issue native controls.
it("accepts only safe SSH aliases and escapes workspace paths", async () => {
  vi.mocked(api.editorStatus).mockResolvedValue({ cwd: "/repo #1", status: "unsupported", editors: [] });
  render(<IdePanel sessionId="b" connected codex onClose={vi.fn()} />);
  expect(screen.getByText(/require Claude Code/)).toBeTruthy();
  const field = await screen.findByLabelText("SSH host");
  fireEvent.change(field, { target: { value: "invalid/a" } });
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.change(field, { target: { value: "host" } });
  expect(screen.getByRole("link").getAttribute("href")).toBe("vscode://vscode-remote/ssh-remote+host/repo%20%231");
  expect(screen.queryByText("Connect")).toBeNull();
});

// Browser dispatch cannot tell us whether an external handler actually started.
it("shows manual steps after launch and clears stale instructions when the host changes", async () => {
  vi.mocked(api.editorStatus).mockResolvedValue({ cwd: "/project", status: "unsupported", editors: [] });
  const { container } = render(<IdePanel sessionId="host" connected codex onClose={vi.fn()} />);
  const field = await screen.findByLabelText("SSH host");
  fireEvent.change(field, { target: { value: "my-host" } });
  const link = screen.getByRole("link");
  link.addEventListener("click", event => event.preventDefault());
  fireEvent.click(link);
  expect(screen.getByText("Nothing opened?")).toBeTruthy();
  expect(screen.getByText("my-host")).toBeTruthy();
  expect(screen.getByText("/project")).toBeTruthy();
  expect(await axe(container)).toHaveNoViolations();
  fireEvent.change(field, { target: { value: "other-host" } });
  expect(screen.queryByText("Nothing opened?")).toBeNull();
});
