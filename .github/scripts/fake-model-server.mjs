// A stand-in for a model server (Ollama, vLLM…): just enough of the OpenAI chat completions API
// for the Compose stack to be tested end to end, in CI, against a server running on the host.
//
//   node .github/scripts/fake-model-server.mjs [port] [request-log]
//
// It listens on every interface (the API container reaches it as host.docker.internal) and
// appends the body of each chat completions request, one JSON per line, to the request log, so
// that a step can check what the API sent.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 11435);
const requestLog = process.argv[3];
const ANSWER = ["Hello", " from", " the", " fake", " model"];

function chunk(delta, finishReason = null) {
  return {
    id: "chatcmpl-ci",
    object: "chat.completion.chunk",
    model: "fake-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/v1/models") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        object: "list",
        data: [{ id: "fake-model", object: "model" }],
      }),
    );
    return;
  }
  if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        error: { message: "not found", type: "not_found_error" },
      }),
    );
    return;
  }

  let text = "";
  request.setEncoding("utf8");
  request.on("data", (part) => (text += part));
  request.on("end", async () => {
    if (requestLog) appendFileSync(requestLog, `${text}\n`);
    const body = JSON.parse(text);
    const usage = {
      prompt_tokens: 7,
      completion_tokens: ANSWER.length,
      total_tokens: 12,
    };

    if (!body.stream) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          id: "chatcmpl-ci",
          object: "chat.completion",
          model: "fake-model",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: ANSWER.join("") },
              finish_reason: "stop",
            },
          ],
          usage,
        }),
      );
      return;
    }

    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    const send = (data) => response.write(`data: ${JSON.stringify(data)}\n\n`);
    for (const [index, piece] of ANSWER.entries()) {
      send(
        chunk(
          index === 0
            ? { role: "assistant", content: piece }
            : { content: piece },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    send(chunk({}, "stop"));
    // Like Ollama with stream_options.include_usage: no choice, the usage.
    send({
      id: "chatcmpl-ci",
      object: "chat.completion.chunk",
      model: "fake-model",
      choices: [],
      usage,
    });
    response.end("data: [DONE]\n\n");
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Fake model server listening on port ${String(port)}`);
});
