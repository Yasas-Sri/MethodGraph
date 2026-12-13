"""One interface for every model provider (ADR 0002, ADR 0008) and the cache key shared by the
cache and the replay provider (extraction-pipeline.md "Caching")."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from typing import Any, Literal, Protocol
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field

from methodgraph_worker.protocol import WorkerError


class ProviderConfig(BaseModel):
    """The `provider` object of the worker protocol (built by Rust from settings)."""

    model_config = ConfigDict(extra="forbid")
    kind: Literal["openai_compatible", "anthropic", "replay"]
    base_url: str
    model: str = Field(min_length=1)
    api_key_env: str | None = None
    temperature: float = Field(default=0.0, ge=0, le=2)
    max_tokens: int = Field(default=2048, ge=1)
    structured_output: Literal["json_schema", "json_object", "none"] = "json_schema"
    replay_dir: str | None = None
    timeout_s: float = Field(default=120.0, gt=0)

    @property
    def host(self) -> str:
        return urlparse(self.base_url).hostname or ""

    def api_key(self) -> str | None:
        """The key from the environment variable named in settings; never stored anywhere (rule 9)."""
        if not self.api_key_env:
            return None
        key = os.environ.get(self.api_key_env)
        if not key:
            raise WorkerError(
                "provider_error",
                f"The environment variable {self.api_key_env} is not set. Set it to your API key "
                "before starting MethodGraph.",
                retryable=False,
            )
        return key


@dataclass(frozen=True)
class LLMRequest:
    prompt_id: str
    prompt_version: str
    system: str
    user: str
    schema: dict[str, Any] | None = None  # the response schema (schemas/llm/*), for json_schema mode
    schema_name: str = "response"
    max_tokens: int | None = None  # overrides the provider's setting (test connection)

    @property
    def prompt(self) -> str:
        return f"{self.system}\n\n{self.user}"


class Provider(Protocol):
    @property
    def config(self) -> ProviderConfig: ...

    def complete(self, req: LLMRequest) -> str:
        """The model's raw response text. Validating it is the caller's job (rule 3)."""
        ...


def cache_key(cfg: ProviderConfig, req: LLMRequest) -> str:
    """sha256 of what decides the response. `kind` (ADR 0008) and `structured_output` are in it
    too, so one adapter or mode never serves another's responses."""
    parts = [
        req.prompt_id,
        req.prompt_version,
        cfg.kind,
        cfg.model,
        cfg.host,
        cfg.temperature,
        cfg.structured_output,
        req.prompt,
    ]
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()


def unreachable(cfg: ProviderConfig, why: str) -> WorkerError:
    return WorkerError(
        "provider_unreachable", f"Could not reach {cfg.base_url}: {why}", retryable=True, details={"url": cfg.base_url}
    )


def provider_error(message: str, retryable: bool = False) -> WorkerError:
    return WorkerError("provider_error", message, retryable=retryable)


def cut_off(max_tokens: int) -> WorkerError:
    """The answer hit the token limit. Ends the run: every later call would hit it too."""
    return WorkerError(
        "provider_error",
        f"The model's answer was cut off at max_tokens ({max_tokens}) before it finished. "
        "Raise max tokens in Settings; models that think before answering need much more (e.g. 16384).",
        details={"cut_off": True, "max_tokens": max_tokens},
    )


def make_provider(cfg: ProviderConfig) -> Provider:
    if cfg.kind == "anthropic":
        from methodgraph_worker.providers.anthropic import AnthropicProvider

        return AnthropicProvider(cfg)
    if cfg.kind == "replay":
        from methodgraph_worker.providers.replay import ReplayProvider

        return ReplayProvider(cfg)
    from methodgraph_worker.providers.openai_compatible import OpenAICompatibleProvider

    return OpenAICompatibleProvider(cfg)
