# The model server API

The `openai-compatible` provider talks to any server that implements the OpenAI **Chat
Completions** API: Ollama, vLLM, llama.cpp's server, LM Studio… This document is the format the
provider relies on. The samples were recorded against Ollama 0.40.5 (`qwen3.5` models) and can be
replayed with `curl`; `$BASE` is the server's base URL (`LLM_BASE_URL`), for example
`http://localhost:11435/v1`.

Only two routes are used:

| Route                         | Used for                                                    |
| ----------------------------- | ----------------------------------------------------------- |
| `POST $BASE/chat/completions` | Every answer, streamed or not                               |
| `GET $BASE/models`            | Checking by hand which models exist (not called by the API) |

## Authentication

None with Ollama: it ignores the `Authorization` header (the OpenAI clients insist on a key, so
`ollama` is the usual placeholder). Servers that need a key take it as `Authorization: Bearer
<key>`: set `LLM_API_KEY` and the provider sends it. Without `LLM_API_KEY` the header is not sent.

## Messages

The history maps one to one to the `messages` of the request, oldest first:

| `LlmMessage.role` | `messages[].role` | Source                                                                                                          |
| ----------------- | ----------------- | --------------------------------------------------------------------------------------------------------------- |
| `system`          | `system`          | The system prompt, first (never stored): `LLM_SYSTEM_PROMPT`, the file `LLM_SYSTEM_PROMPT_FILE`, or the default |
| `user`            | `user`            | A message of the user                                                                                           |
| `assistant`       | `assistant`       | An answer of the model, as stored (without any reasoning)                                                       |

## Request

```sh
curl "$BASE/chat/completions" -H "Content-Type: application/json" -d '{
  "model": "qwen3.5:9b",
  "stream": false,
  "reasoning_effort": "none",
  "messages": [
    { "role": "system", "content": "Answer in one sentence." },
    { "role": "user", "content": "Say hello." }
  ]
}'
```

| Field              | Sent when                           | Meaning                                                                  |
| ------------------ | ----------------------------------- | ------------------------------------------------------------------------ |
| `model`            | always                              | `LLM_MODEL`                                                              |
| `messages`         | always                              | See above                                                                |
| `stream`           | always                              | `false` for one reply, `true` for server-sent events                     |
| `stream_options`   | streaming only                      | `{ "include_usage": true }`: the last chunk then carries the token usage |
| `reasoning_effort` | `LLM_REASONING_EFFORT` is not empty | `none`, `low`, `medium` or `high`. See "Reasoning" below                 |

## Reply (not streamed)

```json
{
  "id": "chatcmpl-633",
  "object": "chat.completion",
  "model": "qwen3.5:9b",
  "choices": [
    {
      "index": 0,
      "message": { "role": "assistant", "content": "Bonjour !" },
      "finish_reason": "stop"
    }
  ],
  "usage": { "prompt_tokens": 29, "completion_tokens": 3, "total_tokens": 32 }
}
```

The answer is `choices[0].message.content`; the token usage is `usage` (real figures, stored with
`tokensEstimated = false`). Other fields (`id`, `system_fingerprint`, `prompt_tokens_details`…) are
ignored.

## Streaming

With `"stream": true` the reply is `text/event-stream`: one `data: <json>` line per chunk, a blank
line between chunks, and `data: [DONE]` at the end.

```text
data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Bonjour"},"finish_reason":null}]}

data: {"choices":[{"index":0,"delta":{"content":" !"},"finish_reason":null}]}

data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: {"choices":[],"usage":{"prompt_tokens":19,"completion_tokens":12,"total_tokens":31},"timings":{"prompt_n":19,"prompt_ms":25232,"predicted_n":12,"predicted_ms":391}}

data: [DONE]
```

- The text is `choices[0].delta.content`, which may be missing or empty (the first chunk only carries
  the role; the one with `finish_reason` has an empty `delta`).
- With `include_usage`, the chunk **after** the one with `finish_reason` has `choices: []` and the
  `usage`. It is the only place the figures are given when streaming.
- `timings` is an Ollama extension (milliseconds per phase). It is optional and ignored.
- The answer is complete when `[DONE]` has arrived. A connection that ends without it is a
  failure.
- A chunk can be split anywhere between two network reads: the parser works on lines, not on reads.

## Reasoning

Qwen models think before answering, by default, which is very costly: "say hello" took 2427 tokens
and 47 s, against 0.45 s with `"reasoning_effort": "none"`. So the provider sends
`reasoning_effort` (`none` by default, `LLM_REASONING_EFFORT`).

When the reasoning is on, it comes in `message.reasoning` (not streamed) or `delta.reasoning`
(streamed), next to the answer in `content`. It is **never** part of the answer, stored, nor sent
back in the history.

## Errors

A failed request answers with an HTTP status and an OpenAI-style body:

| Case                 | Status | Body                                                                                                           |
| -------------------- | ------ | -------------------------------------------------------------------------------------------------------------- |
| Unknown model        | 404    | `{"error":{"message":"model 'nope:1b' not found","type":"not_found_error","param":null,"code":null}}`          |
| Invalid request      | 400    | `{"error":{"message":"[] is too short - 'messages'","type":"invalid_request_error","param":null,"code":null}}` |
| Server not reachable | -      | No answer at all: connection refused or reset (for example an SSH tunnel that is closed)                       |

The provider never shows the server's message to the user (it is only logged).

## Limits

- **Context**: 16384 tokens for `qwen3.5:35b`, prompt and answer together. A longer prompt is
  truncated **silently** by the server, with no error. The size is the one configured on
  the server (`OLLAMA_CONTEXT_LENGTH`): `LLM_CONTEXT_TOKENS` must not be higher.
- **One request at a time** (`OLLAMA_NUM_PARALLEL=1`): the next ones wait their turn, with no sign
  of it in the reply. The first token can therefore take long, and the first call after a start
  takes longer still (the model is loaded: 72 s measured for a 9B model).
- Speed: 33 to 50 tokens per second for `qwen3.5:35b`.
