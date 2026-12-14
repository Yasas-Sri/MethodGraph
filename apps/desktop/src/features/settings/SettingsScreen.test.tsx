import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import App from "../../App";
import { BackendProvider } from "../../lib/backend/BackendProvider";
import { MockBackend } from "../../lib/backend/mock/MockBackend";
import { useSettingsStore } from "./settingsStore";

beforeEach(() => useSettingsStore.setState({ settings: null }));

async function openSettings(backend = new MockBackend()) {
  render(
    <BackendProvider backend={backend}>
      <App />
    </BackendProvider>,
  );
  await waitFor(() => expect(useSettingsStore.getState().settings).not.toBeNull());
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  return backend;
}

test("saves settings and keeps them", async () => {
  const backend = await openSettings();
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "qwen-14b" } });
  fireEvent.click(screen.getByLabelText(/PyMuPDF/));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved.")).toBeInTheDocument();
  expect(await backend.getSettings()).toMatchObject({
    provider: { model: "qwen-14b" },
    parser: "pymupdf",
  });
  expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();
});

test("test connection uses the saved provider and shows the result or the error", async () => {
  const backend = await openSettings();
  const button = screen.getByRole("button", { name: "Test connection" });
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "unsaved" } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "local-model" } });
  expect(button).toBeEnabled();

  fireEvent.click(button);
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Connected: local-model answered in 42 ms.",
  );

  backend.failNextTest = {
    code: "provider_unreachable",
    message: "Could not reach http://127.0.0.1:8080/v1",
  };
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not reach http://127.0.0.1:8080/v1",
  );
});

test("a remote URL needs a one-time confirmation and then shows the badge everywhere", async () => {
  const backend = await openSettings();
  const save = vi.spyOn(backend, "saveSettings");
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.change(screen.getByLabelText("Base URL"), {
    target: { value: "https://api.example.com/v1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const dialog = screen.getByRole("alertdialog", { name: "Confirm remote endpoint" });
  expect(dialog).toHaveTextContent("api.example.com");
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(within(dialog).getByRole("button", { name: "Use remote endpoint" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toMatchObject({
    provider: { base_url: "https://api.example.com/v1" },
    remote_warning_acknowledged: true,
  });

  // Acknowledged: later saves don't ask again.
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "other" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alertdialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Library" }));
  expect(await screen.findByText("Remote model: api.example.com")).toBeInTheDocument();
});

test("cancelling the confirmation saves nothing", async () => {
  const backend = await openSettings();
  const save = vi.spyOn(backend, "saveSettings");
  fireEvent.change(screen.getByLabelText("Base URL"), {
    target: { value: "https://x.example/v1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
});

test("backend validation errors are shown", async () => {
  const backend = await openSettings();
  vi.spyOn(backend, "saveSettings").mockRejectedValueOnce({
    code: "invalid_settings",
    message: "invalid settings: API key env var must be a variable *name*",
  });
  fireEvent.change(screen.getByLabelText(/^API key environment variable/), {
    target: { value: "sk-abc" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("variable *name*");
});

test("the Anthropic preset fills kind, URL and key variable; JSON-object mode is unavailable", async () => {
  const backend = await openSettings();
  fireEvent.change(screen.getByLabelText("Structured output"), {
    target: { value: "json_object" },
  });
  fireEvent.change(screen.getByLabelText("Preset"), { target: { value: "Anthropic (Claude)" } });

  expect(screen.getByLabelText("API type")).toHaveValue("anthropic");
  expect(screen.getByLabelText(/^Base URL/)).toHaveValue("https://api.anthropic.com");
  expect(screen.getByLabelText(/^API key environment variable/)).toHaveValue("ANTHROPIC_API_KEY");
  expect(screen.getByLabelText("Structured output")).toHaveValue("json_schema");
  expect(screen.getByRole("option", { name: "JSON object" })).toBeDisabled();
  expect(screen.getByLabelText("Temperature")).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(screen.getByRole("button", { name: "Use remote endpoint" }));
  await waitFor(async () =>
    expect(await backend.getSettings()).toMatchObject({
      provider: { kind: "anthropic", api_key_env: "ANTHROPIC_API_KEY" },
    }),
  );
});

test("the Ollama preset is local and needs no key", async () => {
  await openSettings();
  fireEvent.change(screen.getByLabelText("Preset"), { target: { value: "Ollama (local)" } });
  expect(screen.getByLabelText("API type")).toHaveValue("openai_compatible");
  expect(screen.getByLabelText(/^API key environment variable/)).toHaveValue("");
  expect(screen.queryByText(/Remote endpoint/)).toBeNull();
});
