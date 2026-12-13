"""Answers from recorded responses (tests never touch the network, rule 7).

A replay directory holds `provider.json` (the settings of the provider that was recorded, without
any key) and one `<key>.json` per response, in the cache's format. Keys are computed with the
recorded settings, so they match what the real provider produced."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

from methodgraph_worker.cache import read_entry
from methodgraph_worker.providers.base import LLMRequest, ProviderConfig, cache_key, provider_error

PROVIDER_FILE = "provider.json"
# Dev only: seconds to wait per answer, so a replayed run in the app can be cancelled midway.
DELAY_ENV = "METHODGRAPH_REPLAY_DELAY_S"


class ReplayProvider:
    def __init__(self, config: ProviderConfig):
        if not config.replay_dir:
            raise provider_error("The replay provider needs replay_dir.")
        self.config = config
        self.dir = Path(config.replay_dir)
        try:
            self.recorded = ProviderConfig.model_validate(json.loads((self.dir / PROVIDER_FILE).read_text()))
        except (OSError, ValueError) as e:
            raise provider_error(f"Replay directory {self.dir} has no valid {PROVIDER_FILE}: {e}") from e

    def complete(self, req: LLMRequest) -> str:
        if delay := float(os.environ.get(DELAY_ENV) or 0):
            time.sleep(delay)
        key = cache_key(self.recorded, req)
        text = read_entry(self.dir, key)
        if text is None:
            raise provider_error(
                f"No replay response for key {key} in {self.dir}. Prompt starts: {req.prompt[:200]!r}. "
                "Record it with scripts/record_replay.py."
            )
        return text
