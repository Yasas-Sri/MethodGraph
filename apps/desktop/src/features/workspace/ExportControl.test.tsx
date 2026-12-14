import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { BackendProvider } from "../../lib/backend/BackendProvider";
import { HYRE_PROJECT_ID, MockBackend } from "../../lib/backend/mock/MockBackend";
import { useReaderStore } from "../reader/readerStore";
import { ExportControl } from "./ExportControl";

test("export shows where the file went", async () => {
  render(
    <BackendProvider backend={new MockBackend()}>
      <ExportControl projectId={HYRE_PROJECT_ID} />
    </BackendProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^DOT/ }));
  expect(await screen.findByRole("status")).toHaveTextContent(/Exported to .*graph\.dot$/);
});

test("the export follows the canvas's phase filter", async () => {
  const calls: unknown[][] = [];
  class Spy extends MockBackend {
    override exportGraph(...args: Parameters<MockBackend["exportGraph"]>) {
      calls.push(args);
      return super.exportGraph(...args);
    }
  }
  useReaderStore.getState().setPhase("training");
  render(
    <BackendProvider backend={new Spy()}>
      <ExportControl projectId={HYRE_PROJECT_ID} />
    </BackendProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^JSON/ }));
  await screen.findByRole("status");
  expect(calls).toEqual([[HYRE_PROJECT_ID, "json", "training"]]);
  useReaderStore.getState().setPhase("all");
});
