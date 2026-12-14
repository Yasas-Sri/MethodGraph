// Settings (ui-spec §1.3, architecture.md §12). The API key itself never passes through here:
// only the *name* of the environment variable that holds it.

import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import type { JobId, Parser, Settings } from "../../lib/backend/Backend";
import { useBackend } from "../../lib/backend/backendContext";
import { backendError } from "../../lib/backend/errors";
import { PRESETS, applyPreset } from "./presets";
import { RemoteBadge } from "./RemoteBadge";
import { hostOf, isRemote } from "./remote";
import { useJob } from "../jobs/useJob";
import { useSettingsStore } from "./settingsStore";

type StructuredOutput = Settings["provider"]["structured_output"];

const FIELD = "field";

export function SettingsScreen({ onBack }: { onBack: () => void }) {
  const backend = useBackend();
  const saved = useSettingsStore((s) => s.settings);
  const save = useSettingsStore((s) => s.save);
  const [draft, setDraft] = useState<Settings | null>(saved);
  const [confirmRemote, setConfirmRemote] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [testJob, setTestJob] = useState<JobId | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const test = useJob(testJob);

  if (!draft) return <p className="p-6 text-ink-3">Loading settings…</p>;
  const provider = (patch: Partial<Settings["provider"]>) =>
    setDraft({ ...draft, provider: { ...draft.provider, ...patch } });

  async function store(s: Settings) {
    setMessage(null);
    try {
      await save(backend, s);
      setDraft(s);
      setMessage({ ok: true, text: "Saved." });
    } catch (e) {
      setMessage({ ok: false, text: backendError(e).message });
    }
  }

  // Tests the saved provider (Rust reads settings.json), so unsaved edits disable it.
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  async function testConnection() {
    setTestJob(null);
    setTestError(null);
    try {
      setTestJob(await backend.testConnection());
    } catch (e) {
      setTestError(backendError(e).message);
    }
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    // First use of a remote endpoint needs an explicit confirmation (once).
    if (isRemote(draft.provider.base_url) && !draft.remote_warning_acknowledged) {
      setConfirmRemote(true);
      return;
    }
    void store(draft);
  }

  return (
    <div className="h-screen overflow-y-auto">
      <header className="sticky top-0 z-10 flex h-11 items-center gap-2 border-b border-line bg-surface pr-4 pl-2">
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          <ChevronLeft />
          Library
        </button>
        <span className="h-4 w-px bg-line" aria-hidden />
        <h1 className="px-1 font-semibold">Settings</h1>
        <span className="ml-auto" />
        <RemoteBadge />
      </header>
      <form className="mx-auto flex max-w-xl flex-col gap-5 px-6 py-8" onSubmit={onSubmit}>
        <fieldset className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-5">
          <legend className="float-left mb-1 w-full">
            <span className="block text-[14px] font-semibold">Language model</span>
            <span className="block text-xs font-normal text-ink-3">
              Used for extraction. Local servers keep your papers on this machine.
            </span>
          </legend>
          <label className="flex flex-col gap-1.5 font-medium">
            Preset
            <select
              className={FIELD}
              value=""
              onChange={(e) => {
                const preset = PRESETS.find((p) => p.label === e.target.value);
                if (preset) setDraft({ ...draft, provider: applyPreset(draft.provider, preset) });
              }}
            >
              <option value="">Fill in from a preset…</option>
              {PRESETS.map((p) => (
                <option key={p.label} value={p.label}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 font-medium">
            API type
            <select
              className={FIELD}
              value={draft.provider.kind}
              onChange={(e) => {
                const kind = e.target.value as Settings["provider"]["kind"];
                const structured_output =
                  kind === "anthropic" && draft.provider.structured_output === "json_object"
                    ? "json_schema"
                    : draft.provider.structured_output;
                provider({ kind, structured_output });
              }}
            >
              <option value="openai_compatible">
                OpenAI-compatible (OpenAI, Gemini, Ollama, …)
              </option>
              <option value="anthropic">Anthropic (Claude, native API)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1.5 font-medium">
            Base URL
            <input
              className={FIELD}
              value={draft.provider.base_url}
              onChange={(e) => provider({ base_url: e.target.value })}
            />
            {isRemote(draft.provider.base_url) && (
              <span className="text-xs font-normal text-warn">
                Remote endpoint: extraction sends paper text to {hostOf(draft.provider.base_url)}.
              </span>
            )}
          </label>
          <label className="flex flex-col gap-1.5 font-medium">
            Model
            <input
              className={FIELD}
              value={draft.provider.model}
              onChange={(e) => provider({ model: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1.5 font-medium">
            API key environment variable
            <input
              className={FIELD}
              placeholder="e.g. OPENAI_API_KEY (leave empty for local servers)"
              value={draft.provider.api_key_env ?? ""}
              onChange={(e) => provider({ api_key_env: e.target.value.trim() || null })}
            />
            <span className="text-xs font-normal text-ink-3">
              The name of the variable, not the key. MethodGraph reads the key from your environment
              when it calls the model and never stores it.
            </span>
          </label>
          <div className="flex gap-3">
            <label className="flex flex-1 flex-col gap-1.5 font-medium">
              Temperature
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                className={FIELD}
                disabled={draft.provider.kind === "anthropic"}
                title={
                  draft.provider.kind === "anthropic"
                    ? "Not sent to Anthropic: current Claude models don't accept it"
                    : undefined
                }
                value={draft.provider.temperature}
                onChange={(e) => provider({ temperature: e.target.valueAsNumber || 0 })}
              />
            </label>
            <label className="flex flex-1 flex-col gap-1.5 font-medium">
              Max tokens
              <input
                type="number"
                min={1}
                step={1}
                className={FIELD}
                value={draft.provider.max_tokens}
                onChange={(e) => provider({ max_tokens: Math.trunc(e.target.valueAsNumber || 0) })}
              />
            </label>
          </div>
          <label className="flex flex-col gap-1.5 font-medium">
            Structured output
            <select
              className={FIELD}
              value={draft.provider.structured_output}
              onChange={(e) => provider({ structured_output: e.target.value as StructuredOutput })}
            >
              <option value="json_schema">JSON schema (best, if the server supports it)</option>
              <option value="json_object" disabled={draft.provider.kind === "anthropic"}>
                JSON object
              </option>
              <option value="none">None (prompt only)</option>
            </select>
          </label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={dirty || test?.status === "running"}
              title={
                dirty ? "Save your changes first" : "Send one tiny request to the saved provider"
              }
              className="btn"
              onClick={() => void testConnection()}
            >
              Test connection
            </button>
            <TestStatus
              running={test?.status === "running"}
              result={test?.result ?? null}
              error={testError ?? test?.error?.message ?? null}
            />
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-2.5 rounded-lg border border-line bg-surface p-5">
          <legend className="float-left mb-1 w-full text-[14px] font-semibold">PDF parser</legend>
          {(
            [
              ["docling", "Docling: better layout, tables and equations; slower"],
              ["pymupdf", "PyMuPDF: fast, plain text layout"],
            ] as [Parser, string][]
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="parser"
                checked={draft.parser === value}
                onChange={() => setDraft({ ...draft, parser: value })}
              />
              {label}
            </label>
          ))}
        </fieldset>

        {confirmRemote ? (
          <div
            role="alertdialog"
            aria-label="Confirm remote endpoint"
            className="flex flex-col gap-3 rounded-lg border border-warn/30 bg-warn-soft p-4"
          >
            <p>
              Extraction will send the text of your papers to{" "}
              <strong>{hostOf(draft.provider.base_url)}</strong>. Only continue if you trust this
              endpoint with them.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn border-warn bg-warn text-white hover:!bg-[#7a4c05]"
                onClick={() => {
                  setConfirmRemote(false);
                  void store({ ...draft, remote_warning_acknowledged: true });
                }}
              >
                Use remote endpoint
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmRemote(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button type="submit" className="btn btn-primary self-start px-4">
            Save
          </button>
        )}
        {message && (
          <p
            role={message.ok ? "status" : "alert"}
            className={message.ok ? "text-ok" : "text-danger"}
          >
            {message.text}
          </p>
        )}
      </form>
    </div>
  );
}

function TestStatus({
  running,
  result,
  error,
}: {
  running: boolean;
  result: Record<string, unknown> | null;
  error: string | null;
}) {
  if (error)
    return (
      <p role="alert" className="text-danger">
        {error}
      </p>
    );
  if (running) return <p className="text-ink-3">Testing…</p>;
  if (!result) return null;
  return (
    <p role="status" className="text-ok">
      Connected: {String(result.model)} answered in {String(result.latency_ms)} ms.
    </p>
  );
}
