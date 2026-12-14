import { hostOf, isRemote } from "./remote";
import { useSettingsStore } from "./settingsStore";

/** Persistent header badge while the provider is a remote endpoint (architecture.md §12). */
export function RemoteBadge() {
  const baseUrl = useSettingsStore((s) => s.settings?.provider.base_url);
  if (!baseUrl || !isRemote(baseUrl)) return null;
  return (
    <span
      role="status"
      title={`Paper text is sent to ${baseUrl} when extracting`}
      className="chip bg-warn-soft text-warn"
    >
      Remote model: {hostOf(baseUrl)}
    </span>
  );
}
