"""Chat-completions adapter for OpenAI, Gemini, OpenRouter, llama.cpp, Ollama, vLLM, … (ADR 0002)."""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

import httpx

from methodgraph_worker.providers.base import LLMRequest, ProviderConfig, cut_off, provider_error, unreachable

MAX_RETRIES = 3


class OpenAICompatibleProvider:
    def __init__(self, config: ProviderConfig, sleep: Callable[[float], None] = time.sleep, backoff_s: float = 1.0):
        self.config = config
        self._sleep = sleep
        self._backoff = backoff_s

    def _body(self, req: LLMRequest) -> dict[str, Any]:
        cfg = self.config
        body: dict[str, Any] = {
            "model": cfg.model,
            "messages": [{"role": "system", "content": req.system}, {"role": "user", "content": req.user}],
            "temperature": cfg.temperature,
            "max_tokens": req.max_tokens or cfg.max_tokens,
        }
        if cfg.structured_output == "json_schema" and req.schema is not None:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": req.schema_name, "schema": req.schema},
            }
        elif cfg.structured_output in ("json_schema", "json_object"):
            body["response_format"] = {"type": "json_object"}
        return body

    def complete(self, req: LLMRequest) -> str:
        cfg = self.config
        headers = {"Content-Type": "application/json"}
        if key := cfg.api_key():
            headers["Authorization"] = f"Bearer {key}"
        url = cfg.base_url.rstrip("/") + "/chat/completions"
        body = self._body(req)
        for attempt in range(MAX_RETRIES + 1):
            last = attempt == MAX_RETRIES
            try:
                r = httpx.post(url, json=body, headers=headers, timeout=cfg.timeout_s)
            except httpx.TimeoutException as e:
                if last:
                    raise unreachable(cfg, f"no response within {cfg.timeout_s:g} s") from e
            except httpx.TransportError as e:
                if last:
                    raise unreachable(cfg, str(e) or type(e).__name__) from e
            else:
                if r.status_code < 400:
                    return _content(r, req.max_tokens or cfg.max_tokens)
                if r.status_code < 500 or last:
                    raise provider_error(
                        f"{cfg.base_url} returned HTTP {r.status_code}: {r.text[:300]}",
                        retryable=r.status_code >= 500 or r.status_code == 429,
                    )
            self._sleep(self._backoff * 2**attempt)
        raise AssertionError("unreachable")  # the loop always returns or raises


def _content(r: httpx.Response, max_tokens: int) -> str:
    try:
        choice = r.json()["choices"][0]
        content = choice["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError) as e:
        raise provider_error(f"Unexpected response shape: {r.text[:300]}") from e
    if choice.get("finish_reason") == "length":
        raise cut_off(max_tokens)
    if not isinstance(content, str):
        raise provider_error("The response had no text content.")
    return content
