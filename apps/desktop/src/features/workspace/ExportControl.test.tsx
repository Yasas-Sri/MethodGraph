import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { BackendProvider } from "../../lib/backend/BackendProvider";
import { HYRE_PROJECT_ID, MockBackend } from "../../lib/backend/mock/MockBackend";
import { TauriBackend } from "../../lib/backend/tauri/TauriBackend";
import { ExportControl } from "./ExportControl";

test("export shows where the file went", async () => {
  render(
    <BackendProvider backend={new MockBackend()}>
      <ExportControl projectId={HYRE_PROJECT_ID} />
    </BackendProvider>,
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Export format" }), {
    target: { value: "dot" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  expect(await screen.findByRole("status")).toHaveTextContent(/Exported to .*graph\.dot$/);
});

test("until the exporters exist (P5-02), the real backend's error is shown", async () => {
  render(
    <BackendProvider backend={new TauriBackend()}>
      <ExportControl projectId="p_1" />
    </BackendProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Export/);
});
