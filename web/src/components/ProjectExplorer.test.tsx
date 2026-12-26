// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { axe } from "vitest-axe";
import { api } from "../api.js";
import { useDraftStore } from "../store/drafts.js";
import ProjectExplorer from "./ProjectExplorer.js";

vi.mock("../api.js", () => ({ api: { explorer: vi.fn() } }));
vi.mock("../store.js", () => ({ useStore: Object.assign(() => false, {
  getState: () => ({ setActiveTab: vi.fn(), setTaskPanelOpen: vi.fn() }),
}) }));
vi.mock("@uiw/react-codemirror", () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));

beforeEach(() => {
  sessionStorage.clear();
  useDraftStore.getState().reset();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.mocked(api.explorer).mockReset().mockImplementation(async (_, op, path) => {
    if (op === "file") return new Response("# Example\n![tracking](https://example.com/image)\n<script>alert(1)</script>");
    const entries = op === "list" && !path
      ? [{ path: "docs", directory: true }]
      : [{ path: "docs/文 файл.md", directory: false, status: "M" }];
    return Response.json({ entries, truncated: false, git: true });
  });
});

it("loads folders on disclosure, keeps Markdown inert and restores focus on cancel", async () => {
  // Opening a file must never load external Markdown resources or activate scripts.
  const { container } = render(<ProjectExplorer sessionId="one" />);
  const docs = await screen.findByRole("button", { name: "docs" });
  expect(api.explorer).toHaveBeenCalledTimes(1);
  fireEvent.click(docs);
  expect(docs).toHaveAttribute("aria-expanded", "true");
  const file = await screen.findByRole("button", { name: /文 файл.md Modified/ });
  file.focus();
  fireEvent.click(file);
  await screen.findByRole("heading", { name: "Example" });
  expect(container.querySelector("script,img")).toBeNull();
  expect(screen.getByText("Back")).toHaveFocus();
  expect(await axe(container)).toHaveNoViolations();
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(file).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("searches by relative path, favorites a file and appends only its path to the session draft", async () => {
  // Draft text and attachments remain owned by the original session.
  useDraftStore.setState({ drafts: { one: { text: "Check", images: [], cwd: "cwd" } } });
  render(<ProjectExplorer sessionId="one" />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "文" } });
  fireEvent.click(await screen.findByText("docs/文 файл.md"));
  fireEvent.click(await screen.findByText("Favorite"));
  fireEvent.click(screen.getByText("Add path to draft"));
  expect(useDraftStore.getState().drafts.one).toEqual({ text: 'Check @"docs/文 файл.md" ', images: [], cwd: "cwd" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  expect(screen.getByText("Favorites")).toBeInTheDocument();
  expect(screen.getByText("Recent")).toBeInTheDocument();
});

it("allows retry after an error and aborts in-flight requests on teardown", async () => {
  // Session changes unmount this keyed component. Old results must never appear.
  vi.mocked(api.explorer).mockRejectedValueOnce(new Error("Busy"));
  const { unmount } = render(<ProjectExplorer sessionId="one" />);
  fireEvent.click(await screen.findByText("Retry"));
  await waitFor(() => expect(api.explorer).toHaveBeenCalledTimes(2));
  unmount();
  expect(vi.mocked(api.explorer).mock.calls[1][4].aborted).toBe(true);
});

it("only requests archives after confirmation and saves the attachment locally", async () => {
  // ZIP export can contain unsaved-to-git changes and needs a deliberate action.
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const original = URL.createObjectURL;
  URL.createObjectURL = () => "blob:preview";
  try {
    render(<ProjectExplorer sessionId="one" />);
    await screen.findByText("docs");
    fireEvent.click(screen.getByText("Project ZIP"));
    expect(api.explorer).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Project ZIP"));
    await screen.findByText("ZIP ready");
    expect(api.explorer).toHaveBeenLastCalledWith("one", "zip", "", "", expect.any(AbortSignal));
    expect(click).toHaveBeenCalledTimes(1);
  } finally {
    URL.createObjectURL = original;
    confirm.mockRestore();
    click.mockRestore();
  }
});

// A PDF should render as pixels without a plugin or active links. Navigating and
// closing the preview must release the worker even when opened with a pointer.
it("renders PDF pages on demand, then disposes the document", async () => {
  const destroy = vi.fn(async () => {});
  const renderPage = vi.fn(() => ({ cancel: vi.fn(), promise: Promise.resolve() }));
  vi.doMock("pdfjs-dist", () => ({
    GlobalWorkerOptions: {},
    getDocument: () => ({ destroy, promise: Promise.resolve({
      numPages: 2,
      getPage: async () => ({
        getViewport: () => ({ width: 100, height: 100 }),
        render: renderPage, cleanup: vi.fn(),
      }),
    }) }),
  }));
  try {
    vi.mocked(api.explorer).mockResolvedValueOnce(Response.json({
      entries: [{ path: "guide.pdf", directory: false }], truncated: false,
    }));
    render(<ProjectExplorer sessionId="one" />);
    const opener = await screen.findByText("guide.pdf");
    fireEvent.click(opener);
    await waitFor(() => expect(renderPage).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("Next"));
    await waitFor(() => expect(renderPage).toHaveBeenCalledTimes(2));
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Back"));
    expect(destroy).toHaveBeenCalledOnce();
    expect(opener.closest("button")).toHaveFocus();
  } finally { vi.doUnmock("pdfjs-dist"); }
});
