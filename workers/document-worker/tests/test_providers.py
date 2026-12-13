"""P3-01: providers against a local fake server (rule 7: no network), cache and replay."""

from __future__ import annotations

import json
import socket
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from pytest_httpserver import HTTPServer
from werkzeug import Request, Response

from methodgraph_worker.cache import CachedProvider, write_entry
from methodgraph_worker.protocol import WorkerError
from methodgraph_worker.providers import LLMRequest, ProviderConfig, cache_key, make_provider
from methodgraph_worker.providers.anthropic import AnthropicProvider
from methodgraph_worker.providers.openai_compatible import OpenAICompatibleProvider

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["nodes"],
    "properties": {"nodes": {"type": "array", "minItems": 1, "items": {"type": "string", "minLength": 1}}},
}
REQ = LLMRequest("extract_nodes", "1.0", "You extract nodes.", "Passages: ...", SCHEMA, "node_candidates")
ANSWER = '{"nodes": ["BM25"]}'


def cfg(server: HTTPServer, kind: str = "openai_compatible", **kw: Any) -> ProviderConfig:
    base = server.url_for("/v1") if kind == "openai_compatible" else server.url_for("")
    return ProviderConfig.model_validate({"kind": kind, "base_url": base.rstrip("/"), "model": "m1", **kw})


def openai(server: HTTPServer, **kw: Any) -> OpenAICompatibleProvider:
    return OpenAICompatibleProvider(cfg(server, **kw), sleep=lambda _s: None)


def chat_reply(text: str) -> dict[str, Any]:
    return {"choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]}


def messages_reply(text: str, stop: str = "end_turn") -> dict[str, Any]:
    return {
        "id": "msg_1",
        "type": "message",
        "role": "assistant",
        "model": "claude-opus-5-5",
        "content": [{"type": "text", "text": text}] if text else [],
        "stop_reason": stop,
        "stop_sequence": None,
        "usage": {"input_tokens": 10, "output_tokens": 5},
    }


def stalling(
    httpserver: HTTPServer, body: dict[str, Any]
) -> tuple[Callable[[Request], Response], Callable[[int], None]]:
    """A handler that answers only after the test is done with it, and a `drain(n)` that releases it
    and waits for all n requests, so none is logged into the next test."""
    release = threading.Event()

    def handler(_request: Request) -> Response:
        release.wait(5)
        return Response(json.dumps(body), content_type="application/json")

    def drain(n: int) -> None:
        release.set()
        deadline = time.monotonic() + 5
        while len(httpserver.log) < n and time.monotonic() < deadline:
            time.sleep(0.01)

    return handler, drain


# ---- OpenAI-compatible --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("mode", "expected"),
    [
        ("json_schema", {"type": "json_schema", "json_schema": {"name": "node_candidates", "schema": SCHEMA}}),
        ("json_object", {"type": "json_object"}),
        ("none", None),
    ],
)
def test_openai_structured_output_modes(httpserver: HTTPServer, mode: str, expected: Any) -> None:
    seen: list[dict[str, Any]] = []

    def handler(request: Request) -> Response:
        seen.append(json.loads(request.data))
        return Response(json.dumps(chat_reply(ANSWER)), content_type="application/json")

    httpserver.expect_request("/v1/chat/completions", method="POST").respond_with_handler(handler)
    assert openai(httpserver, structured_output=mode, temperature=0.2, max_tokens=99).complete(REQ) == ANSWER
    body = seen[0]
    assert body.get("response_format") == expected
    assert body["model"] == "m1" and body["temperature"] == 0.2 and body["max_tokens"] == 99
    assert body["messages"] == [
        {"role": "system", "content": "You extract nodes."},
        {"role": "user", "content": "Passages: ..."},
    ]


def test_openai_sends_the_key_from_the_named_env_var(httpserver: HTTPServer, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MG_TEST_KEY", "sk-test")
    httpserver.expect_request("/v1/chat/completions", headers={"Authorization": "Bearer sk-test"}).respond_with_json(
        chat_reply(ANSWER)
    )
    assert openai(httpserver, api_key_env="MG_TEST_KEY").complete(REQ) == ANSWER
    monkeypatch.delenv("MG_TEST_KEY")
    with pytest.raises(WorkerError, match="MG_TEST_KEY is not set") as e:
        openai(httpserver, api_key_env="MG_TEST_KEY").complete(REQ)
    assert e.value.code == "provider_error"


def test_openai_retries_5xx_then_succeeds(httpserver: HTTPServer) -> None:
    for _ in range(2):
        httpserver.expect_ordered_request("/v1/chat/completions").respond_with_data("busy", status=503)
    httpserver.expect_ordered_request("/v1/chat/completions").respond_with_json(chat_reply(ANSWER))
    assert openai(httpserver).complete(REQ) == ANSWER
    assert len(httpserver.log) == 3


def test_openai_gives_up_after_three_retries(httpserver: HTTPServer) -> None:
    httpserver.expect_request("/v1/chat/completions").respond_with_data("down", status=500)
    with pytest.raises(WorkerError) as e:
        openai(httpserver).complete(REQ)
    assert (e.value.code, e.value.retryable) == ("provider_error", True)
    assert "HTTP 500" in e.value.message
    assert len(httpserver.log) == 4, "1 call + 3 retries"


def test_openai_client_errors_are_not_retried(httpserver: HTTPServer) -> None:
    httpserver.expect_request("/v1/chat/completions").respond_with_data('{"error":"unknown model"}', status=404)
    with pytest.raises(WorkerError, match="HTTP 404.*unknown model") as e:
        openai(httpserver).complete(REQ)
    assert e.value.retryable is False
    assert len(httpserver.log) == 1


def test_openai_timeout(httpserver: HTTPServer) -> None:
    slow, drain = stalling(httpserver, chat_reply(ANSWER))
    httpserver.expect_request("/v1/chat/completions").respond_with_handler(slow)
    with pytest.raises(WorkerError, match="no response within 0.1 s") as e:
        openai(httpserver, timeout_s=0.1).complete(REQ)
    assert e.value.code == "provider_unreachable"
    drain(4)
    assert len(httpserver.log) == 4, "timeouts are retried"


def test_openai_unreachable_server() -> None:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]  # closed again: nothing listens there
    p = OpenAICompatibleProvider(
        ProviderConfig(kind="openai_compatible", base_url=f"http://127.0.0.1:{port}/v1", model="m"),
        sleep=lambda _s: None,
    )
    with pytest.raises(WorkerError, match=f"Could not reach http://127.0.0.1:{port}/v1") as e:
        p.complete(REQ)
    assert e.value.code == "provider_unreachable"


def test_openai_unexpected_response_shape(httpserver: HTTPServer) -> None:
    httpserver.expect_request("/v1/chat/completions").respond_with_json({"oops": True})
    with pytest.raises(WorkerError, match="Unexpected response shape"):
        openai(httpserver).complete(REQ)


def test_openai_cut_off_answer_names_max_tokens(httpserver: HTTPServer, tmp_path: Path) -> None:
    """Thinking models can spend the whole budget; say so instead of failing later as "not JSON"."""
    reply = chat_reply('{"candidates": [{"name": "BM')
    reply["choices"][0]["finish_reason"] = "length"
    httpserver.expect_request("/v1/chat/completions").respond_with_json(reply)
    cached = CachedProvider(openai(httpserver, max_tokens=2048), tmp_path)
    with pytest.raises(WorkerError, match=r"cut off at max_tokens \(2048\)") as e:
        cached.complete(REQ)
    assert e.value.code == "provider_error"
    assert list(tmp_path.iterdir()) == [], "a cut-off answer is not cached"


# ---- Anthropic -----------------------------------------------------------------------------------


def anthropic_provider(server: HTTPServer, monkeypatch: pytest.MonkeyPatch, **kw: Any) -> AnthropicProvider:
    monkeypatch.setenv("MG_ANTHROPIC_KEY", "sk-ant-test")
    return AnthropicProvider(cfg(server, "anthropic", api_key_env="MG_ANTHROPIC_KEY", **kw))


@pytest.mark.parametrize("mode", ["json_schema", "none"])
def test_anthropic_modes(httpserver: HTTPServer, monkeypatch: pytest.MonkeyPatch, mode: str) -> None:
    seen: list[Request] = []

    def handler(request: Request) -> Response:
        seen.append(request)
        return Response(json.dumps(messages_reply(ANSWER)), content_type="application/json")

    httpserver.expect_request("/v1/messages", method="POST").respond_with_handler(handler)
    p = anthropic_provider(httpserver, monkeypatch, structured_output=mode, temperature=0.7, max_tokens=321)
    assert p.complete(REQ) == ANSWER
    assert seen[0].headers["Authorization"] == "Bearer sk-ant-test"  # the SDK's scheme in 2.x
    body = json.loads(seen[0].data)
    assert body["model"] == "m1" and body["max_tokens"] == 321
    assert body["system"] == "You extract nodes."
    assert body["messages"] == [{"role": "user", "content": "Passages: ..."}]
    assert "temperature" not in body, "current Claude models reject sampling parameters"
    if mode == "json_schema":
        sent = body["output_config"]["format"]
        assert sent["type"] == "json_schema"
        # Unsupported constraints are stripped; the caller still validates against the full schema.
        assert sent["schema"]["properties"]["nodes"] == {"type": "array", "items": {"type": "string"}}
        assert sent["schema"]["additionalProperties"] is False
    else:
        assert "output_config" not in body


def test_anthropic_retries_server_errors(httpserver: HTTPServer, monkeypatch: pytest.MonkeyPatch) -> None:
    httpserver.expect_ordered_request("/v1/messages").respond_with_json(
        {"type": "error", "error": {"type": "overloaded_error", "message": "busy"}},
        status=529,
        headers={"retry-after-ms": "10"},
    )
    httpserver.expect_ordered_request("/v1/messages").respond_with_json(messages_reply(ANSWER))
    assert anthropic_provider(httpserver, monkeypatch).complete(REQ) == ANSWER
    assert len(httpserver.log) == 2


def test_anthropic_errors(httpserver: HTTPServer, monkeypatch: pytest.MonkeyPatch) -> None:
    httpserver.expect_ordered_request("/v1/messages").respond_with_json(
        {"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}}, status=401
    )
    httpserver.expect_ordered_request("/v1/messages").respond_with_json(messages_reply("", stop="refusal"))
    p = anthropic_provider(httpserver, monkeypatch)
    with pytest.raises(WorkerError, match="rejected the API key \\(MG_ANTHROPIC_KEY\\)"):
        p.complete(REQ)
    with pytest.raises(WorkerError, match="declined"):
        p.complete(REQ)


def test_anthropic_cut_off_answer_names_max_tokens(httpserver: HTTPServer, monkeypatch: pytest.MonkeyPatch) -> None:
    httpserver.expect_request("/v1/messages").respond_with_json(messages_reply('{"candidates": [', stop="max_tokens"))
    with pytest.raises(WorkerError, match=r"cut off at max_tokens \(512\)"):
        anthropic_provider(httpserver, monkeypatch, max_tokens=512).complete(REQ)


def test_anthropic_timeout(httpserver: HTTPServer, monkeypatch: pytest.MonkeyPatch) -> None:
    slow, drain = stalling(httpserver, messages_reply(ANSWER))
    httpserver.expect_request("/v1/messages").respond_with_handler(slow)
    p = anthropic_provider(httpserver, monkeypatch, timeout_s=0.1)
    p._client = p._client.with_options(max_retries=0)  # the SDK's retry backoff would only slow the test
    with pytest.raises(WorkerError) as e:
        p.complete(REQ)
    assert e.value.code == "provider_unreachable"
    drain(1)


# ---- cache and replay ----------------------------------------------------------------------------


class Counting:
    def __init__(self, config: ProviderConfig):
        self.config = config
        self.calls = 0

    def complete(self, req: LLMRequest) -> str:
        self.calls += 1
        return f"answer {self.calls}"


def test_cache_hit_skips_the_provider(tmp_path: Path) -> None:
    inner = Counting(ProviderConfig(kind="openai_compatible", base_url="http://127.0.0.1:8080/v1", model="m"))
    cached = CachedProvider(inner, tmp_path / "cache")
    assert cached.complete(REQ) == "answer 1"
    assert cached.complete(REQ) == "answer 1"
    assert (inner.calls, cached.calls, cached.cache_hits) == (1, 2, 1)
    other = LLMRequest("extract_nodes", "1.1", REQ.system, REQ.user, SCHEMA)  # a new prompt version
    assert cached.complete(other) == "answer 2"
    entry = json.loads(next((tmp_path / "cache").glob("*.json")).read_text())
    assert set(entry) == {"key", "prompt_id", "prompt_version", "response", "created_at"}


def test_cache_key_covers_the_settings_that_change_answers() -> None:
    base = ProviderConfig(kind="openai_compatible", base_url="http://127.0.0.1:8080/v1", model="m")
    key = cache_key(base, REQ)
    assert cache_key(base.model_copy(update={"base_url": "http://127.0.0.1:8080/v2"}), REQ) == key  # host only
    assert cache_key(base.model_copy(update={"max_tokens": 9}), REQ) == key
    for change in [
        {"kind": "anthropic"},
        {"model": "m2"},
        {"base_url": "http://localhost:8080/v1"},
        {"temperature": 0.5},
        {"structured_output": "none"},
    ]:
        assert cache_key(base.model_copy(update=change), REQ) != key, change


def test_replay_hit_and_miss(tmp_path: Path) -> None:
    recorded = ProviderConfig(kind="anthropic", base_url="https://api.anthropic.com", model="claude-opus-5-5")
    (tmp_path / "provider.json").write_text(recorded.model_dump_json())
    write_entry(tmp_path, cache_key(recorded, REQ), REQ, ANSWER)
    replay = make_provider(
        ProviderConfig(kind="replay", base_url="replay://", model="replay", replay_dir=str(tmp_path))
    )
    assert replay.complete(REQ) == ANSWER

    long_user = "Passages: " + "x" * 500
    missing = LLMRequest("extract_nodes", "1.0", REQ.system, long_user, SCHEMA)
    with pytest.raises(WorkerError) as e:
        replay.complete(missing)
    key = cache_key(recorded, missing)
    assert key in e.value.message
    assert repr(missing.prompt[:200]) in e.value.message
    assert missing.prompt[:201] not in e.value.message


def test_replay_needs_a_recorded_provider(tmp_path: Path) -> None:
    with pytest.raises(WorkerError, match="provider.json"):
        make_provider(ProviderConfig(kind="replay", base_url="replay://", model="r", replay_dir=str(tmp_path)))


# ---- test_provider (Settings' "Test connection") -------------------------------------------------


def test_test_provider_accepts_a_cut_off_ping(httpserver: HTTPServer) -> None:
    """A thinking model can't answer in 8 tokens; the connection still works."""
    reply = chat_reply("")
    reply["choices"][0]["finish_reason"] = "length"
    httpserver.expect_request("/v1/chat/completions").respond_with_json(reply)
    from methodgraph_worker.handlers import test_provider
    from methodgraph_worker.protocol import JobContext

    provider = {"kind": "openai_compatible", "base_url": httpserver.url_for("/v1"), "model": "m1"}
    out = test_provider({"provider": provider}, JobContext("job_1", lambda _e: None))
    assert out["model"] == "m1" and "connection works" in out["reply"]


def test_test_provider_handler(httpserver: HTTPServer) -> None:
    from methodgraph_worker.handlers import test_provider
    from methodgraph_worker.protocol import JobContext

    httpserver.expect_request("/v1/chat/completions").respond_with_json(chat_reply('{"ok": true}'))
    provider = {"kind": "openai_compatible", "base_url": httpserver.url_for("/v1"), "model": "m1"}
    result = test_provider({"provider": provider}, JobContext("job_1", lambda _e: None))
    assert result["model"] == "m1" and result["reply"] == '{"ok": true}' and result["latency_ms"] >= 0
    body = json.loads(httpserver.log[0][0].data)
    assert body["max_tokens"] == 8 and body["response_format"] == {"type": "json_object"}
    with pytest.raises(WorkerError) as e:
        test_provider({"provider": {**provider, "api_key": "sk-x"}}, JobContext("job_2", lambda _e: None))
    assert e.value.code == "bad_request"
