"""LLM response cache: `<dir>/<key>.json` holding the raw response text (extraction-pipeline.md
"Caching"). Replay fixtures use the same file format, so a cache can become a replay set."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from methodgraph_worker.fsutil import write_json_atomic
from methodgraph_worker.providers.base import LLMRequest, Provider, ProviderConfig, cache_key


def read_entry(directory: Path, key: str) -> str | None:
    try:
        data = json.loads((directory / f"{key}.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return None  # a damaged entry is a miss; it is rewritten after the call
    response = data.get("response") if isinstance(data, dict) else None
    return response if isinstance(response, str) else None


def write_entry(directory: Path, key: str, req: LLMRequest, response: str) -> None:
    write_json_atomic(
        directory / f"{key}.json",
        {
            "key": key,
            "prompt_id": req.prompt_id,
            "prompt_version": req.prompt_version,
            "response": response,
            "created_at": datetime.now(UTC).isoformat(timespec="seconds"),
        },
    )


@dataclass
class CachedProvider:
    """Serves repeated calls from the cache; counts calls and hits for run.json."""

    provider: Provider
    directory: Path
    calls: int = 0
    cache_hits: int = 0
    used: set[str] = field(default_factory=set)  # keys this run asked for

    @property
    def config(self) -> ProviderConfig:
        return self.provider.config

    def complete(self, req: LLMRequest) -> str:
        self.calls += 1
        key = cache_key(self.provider.config, req)
        self.used.add(key)
        if (hit := read_entry(self.directory, key)) is not None:
            self.cache_hits += 1
            return hit
        response = self.provider.complete(req)
        write_entry(self.directory, key, req, response)
        return response
