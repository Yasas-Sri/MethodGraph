import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { BackendProvider } from "../../lib/backend/BackendProvider";
import { MockBackend } from "../../lib/backend/mock/MockBackend";
import { LibraryScreen } from "./LibraryScreen";
import { nameFromPath } from "./nameFromPath";

function renderLibrary(backend = new MockBackend(), onOpen = vi.fn()) {
  render(
    <BackendProvider backend={backend}>
      <LibraryScreen onOpen={onOpen} onSettings={vi.fn()} />
    </BackendProvider>,
  );
  return { backend, onOpen };
}

test("cards show title, authors, status and last opened", async () => {
  renderLibrary();
  const card = await screen.findByRole("listitem", { name: /^HyRe:/ });
  expect(card).toHaveTextContent("Ada Example, Ben Sample");
  expect(card).toHaveTextContent("extracted");
  expect(card).toHaveTextContent(/never opened/i);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

test("New project imports the picked PDF, names it after the file and opens it", async () => {
  const { backend, onOpen } = renderLibrary();
  const create = vi.spyOn(backend, "createProject");
  fireEvent.click(await screen.findByRole("button", { name: "New project" }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith("p_mock1"));
  expect(create).toHaveBeenCalledWith("paper", "/mock/imports/paper.pdf");
});

test("a cancelled dialog does nothing; errors are shown", async () => {
  const { backend, onOpen } = renderLibrary();
  vi.spyOn(backend, "pickPdf").mockResolvedValueOnce(null);
  const button = await screen.findByRole("button", { name: "New project" });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(onOpen).not.toHaveBeenCalled();

  vi.spyOn(backend, "createProject").mockRejectedValueOnce({
    code: "duplicate",
    message: "this PDF is already in the library as 'HyRe'",
  });
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("already in the library");
});

test("remove keeps files; deleting them needs a second confirmation", async () => {
  const { backend } = renderLibrary();
  const remove = vi.spyOn(backend, "removeProject");
  let card = await screen.findByRole("listitem", { name: /^HyRe:/ });

  fireEvent.click(within(card).getByRole("button", { name: "Remove…" }));
  fireEvent.click(within(card).getByRole("button", { name: "Delete files…" }));
  expect(remove).not.toHaveBeenCalled();
  expect(within(card).getByRole("group", { name: "Delete project files" })).toHaveTextContent(
    "/mock/hyre_sample",
  );
  fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
  expect(remove).not.toHaveBeenCalled();

  card = screen.getByRole("listitem", { name: /^HyRe:/ });
  fireEvent.click(within(card).getByRole("button", { name: "Remove…" }));
  fireEvent.click(within(card).getByRole("button", { name: "Remove from library" }));
  await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
  expect(remove).toHaveBeenCalledWith("hyre_sample", false);

  card = screen.getByRole("listitem", { name: /^Kestrel:/ });
  fireEvent.click(within(card).getByRole("button", { name: "Remove…" }));
  fireEvent.click(within(card).getByRole("button", { name: "Delete files…" }));
  fireEvent.click(within(card).getByRole("button", { name: "Delete permanently" }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith("kestrel_sample", true));
  expect(await screen.findByText(/No projects yet/)).toBeInTheDocument();
});

test("nameFromPath", () => {
  expect(nameFromPath("/a/b/My Paper.PDF")).toBe("My Paper");
  expect(nameFromPath("C:\\\\papers\\\\x.pdf")).toBe("x");
});
