"""Native Messages API adapter through the official SDK (ADR 0008): structured outputs via
`output_config.format`; no temperature (current Claude models reject sampling parameters)."""

from __future__ import annotations

from typing import Any

import anthropic

from methodgraph_worker.providers.base import LLMRequest, ProviderConfig, cut_off, provider_error, unreachable

MAX_RETRIES = 3  # the SDK retries connection errors, timeouts, 408/409/429 and 5xx with backoff

# Structured outputs reject these; the full schema is still enforced when the caller validates.
_UNSUPPORTED = {
    "minLength",
    "maxLength",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minItems",
    "maxItems",
    "uniqueItems",
}


def api_schema(schema: Any) -> Any:
    """`schema` without the keywords structured outputs don't support."""
    if isinstance(schema, dict):
        return {k: api_schema(v) for k, v in schema.items() if k not in _UNSUPPORTED}
    if isinstance(schema, list):
        return [api_schema(v) for v in schema]
    return schema


class AnthropicProvider:
    def __init__(self, config: ProviderConfig):
        self.config = config
        # api_key None: the SDK's own lookup (ANTHROPIC_API_KEY, then an `ant auth login` profile).
        self._client = anthropic.Anthropic(
            api_key=config.api_key(),
            base_url=config.base_url,
            timeout=config.timeout_s,
            max_retries=MAX_RETRIES,
        )

    def complete(self, req: LLMRequest) -> str:
        cfg = self.config
        extra: dict[str, Any] = {}
        if cfg.structured_output == "json_schema" and req.schema is not None:
            extra["output_config"] = {"format": {"type": "json_schema", "schema": api_schema(req.schema)}}
        try:
            msg = self._client.messages.create(
                model=cfg.model,
                max_tokens=req.max_tokens or cfg.max_tokens,
                system=req.system,
                messages=[{"role": "user", "content": req.user}],
                **extra,
            )
        except anthropic.APITimeoutError as e:
            raise unreachable(cfg, f"no response within {cfg.timeout_s:g} s") from e
        except anthropic.APIConnectionError as e:
            raise unreachable(cfg, str(e)) from e
        except anthropic.AuthenticationError as e:
            raise provider_error(f"Anthropic rejected the API key ({cfg.api_key_env or 'default credentials'}).") from e
        except anthropic.APIStatusError as e:
            raise provider_error(
                f"Anthropic returned HTTP {e.status_code}: {e.message}",
                retryable=e.status_code >= 500 or e.status_code == 429,
            ) from e
        if msg.stop_reason == "max_tokens":
            raise cut_off(req.max_tokens or cfg.max_tokens)
        if msg.stop_reason == "refusal":
            raise provider_error("The model declined this request (stop_reason: refusal).")
        text = "".join(b.text for b in msg.content if b.type == "text")
        if not text:
            raise provider_error(f"The response had no text (stop_reason: {msg.stop_reason}).")
        return text
