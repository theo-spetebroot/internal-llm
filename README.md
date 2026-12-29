# internal-llm

[![API CI](https://github.com/theo-spetebroot/internal-llm/actions/workflows/api.yml/badge.svg?branch=main)](https://github.com/theo-spetebroot/internal-llm/actions/workflows/api.yml)
[![Web CI](https://github.com/theo-spetebroot/internal-llm/actions/workflows/web.yml/badge.svg?branch=main)](https://github.com/theo-spetebroot/internal-llm/actions/workflows/web.yml)
[![Docker CI](https://github.com/theo-spetebroot/internal-llm/actions/workflows/docker.yml/badge.svg?branch=main)](https://github.com/theo-spetebroot/internal-llm/actions/workflows/docker.yml)

A web chat for an open-source LLM you host yourself (Ollama, vLLM, llama.cpp…). It is made for a
small private group, two to four people, who want a familiar chat interface without sending their
conversations to a third-party service: accounts are created by an administrator, there is no
public sign-up. It is also a portfolio project: a full-stack TypeScript app, with its tests, CI and
Docker images.

## Features

- **Streamed answers** (server-sent events), with a stop button that keeps the partial answer.
  An answer keeps streaming while you move to another conversation.
- **Markdown answers** with syntax-highlighted code, both loaded on demand.
- **Conversations** grouped by last activity, renamed and deleted; the history sent to the model
  is trimmed to its context window, and a line in the thread shows where it now starts.
- **Any OpenAI-compatible model server** (Ollama, vLLM, llama.cpp, LM Studio…), or a built-in mock
  to try the app without a model. Configurable system prompt, with a short default.
- **Usage page**: requests, tokens and outcomes per day for each user, and an instance-wide view
  for administrators.
- **Accounts and isolation**: invitation-only accounts with user and admin roles, session in an
  httpOnly cookie, and every user only ever reaches their own data.
- **Hardening**: login and message rate limits, one generation at a time per user, security
  headers, dependency audit and image scan in CI.
- **Interface** in French, light, dark and system themes, usable from a phone.
- **Typed end to end**: Zod schemas validate every input and generate the OpenAPI document, from
  which the web client's types are generated.
- **Self-hosting**: a Docker Compose stack (PostgreSQL, API, Nginx serving the web client), with
  images published on GitHub Container Registry.

## Stack

| Part  | Technologies                                                                                                      |
| ----- | ----------------------------------------------------------------------------------------------------------------- |
| API   | Node.js 24, NestJS 12, Prisma 7, PostgreSQL 18, Zod (validation and OpenAPI), Vitest                              |
| Web   | React 19, Vite, TypeScript, TanStack Query, React Router, Tailwind CSS 4, shadcn/ui, Vitest, Testing Library, MSW |
| Infra | Docker Compose, Nginx, GitHub Actions, GitHub Container Registry, Dependabot                                      |

## Contents

- [Screenshots](#screenshots)
- [Repository layout](#repository-layout)
- [Running with Docker](#running-with-docker), including the [published images](#published-images)
- [API contract](#api-contract): [streaming](#streaming-answers-sse),
  [roles and access](#roles-and-access), [rate limits](#login-rate-limit),
  [security headers](#security-headers-of-the-api), [usage stats](#usage-stats)
- [LLM provider](#llm-provider) and [connecting your LLM server](#connecting-your-llm-server)
- [Local development](#local-development)
- [Logging](#logging)
- [Web client](#web-client)
- [Development workflow](#development-workflow)
- [Technical notes](#technical-notes)
- [License](#license)

## Screenshots

<table>
  <tr>
    <td><img src="docs/screenshots/chat-light.png" alt="Conversation in the light theme: a mock answer with Markdown, a list and a TypeScript code block" width="100%"></td>
    <td><img src="docs/screenshots/chat-dark.png" alt="Conversation in the dark theme: the same mock answer with Markdown, a list and a TypeScript code block" width="100%"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/login.png" alt="Sign-in page with the e-mail and password fields and the invitation-only notice" width="100%"></td>
    <td><img src="docs/screenshots/new-chat.png" alt="New conversation screen with a greeting and the message field, in the dark theme" width="100%"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/mobile-chat.png" alt="Conversation on a phone-sized screen, with the menu button at the top and the message field at the bottom" width="300"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/usage-light.png" alt="Usage page in the light theme: key figures, requests and tokens per day with a tooltip on one bar, and the outcome of the requests" width="100%"></td>
    <td><img src="docs/screenshots/usage-instance-dark.png" alt="Instance view of the usage page in the dark theme: the figures of everyone, the active users and the ranking of the accounts, the signed-in user's row highlighted" width="100%"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/usage-mobile.png" alt="Usage page on a phone-sized screen: tabs, period selector, key figures in a grid, then the charts one under the other" width="300"></td>
  </tr>
</table>

## Repository layout

| Folder | Content                                                      |
| ------ | ------------------------------------------------------------ |
| `api/` | NestJS 12 API (Prisma 7, PostgreSQL, JWT cookie auth, SSE)   |
| `web/` | React + Vite front-end (TanStack Query, Tailwind, shadcn/ui) |

`api/` and `web/` are two independent npm projects: each one installs, runs, tests and builds on
its own, and has its own Dockerfile. They only communicate over HTTP.

At the root: `docker-compose.yml` (the whole app in containers), `docker-compose.dev.yml`
(PostgreSQL only, for local development) and `.env.example` (variables for both).

## Running with Docker

Prerequisites: Docker with Compose, and Node (any recent version, only used to generate the
secrets). The app runs with the `mock` LLM provider by default (fake streamed answers, no model
server needed).

1. Create your `.env`:

   ```sh
   cp .env.example .env
   ```

2. Fill in the two required secrets, `POSTGRES_PASSWORD` and `JWT_SECRET`. They are empty in
   `.env.example` on purpose: Compose refuses to start without them. Run this command twice
   (it works the same in any shell) and paste one result for each:

   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

3. Start the stack:

   ```sh
   docker compose up -d --build
   ```

The app is served at http://localhost:8080 (`WEB_PORT` in `.env`). There is no public sign-up:
create the first user from the API container (interactive: email, name, administrator or not,
hidden password):

```sh
docker compose exec api node dist/cli/create-user.js
```

To give the admin role to an existing account (see [Roles and access](#roles-and-access)):

```sh
docker compose exec api node dist/cli/promote-user.js --email alice@example.com
```

What runs:

| Service    | Image                                                            | Role                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres` | `postgres:18.7-alpine`                                           | Database, kept in the `postgres-data` volume. Not reachable from the host.                                                                                                    |
| `migrate`  | `api/Dockerfile`, `migrate` target (Node, Debian slim, non-root) | One-shot: applies the pending migrations (`prisma migrate deploy`) on every `up`, then exits. Starts once the database is healthy.                                            |
| `api`      | `api/Dockerfile` (Node, Debian slim, non-root)                   | Serves the API. Starts once the database is healthy and `migrate` has succeeded; health check on `/api/health`. Does not contain the Prisma CLI, hence the separate service.  |
| `web`      | `web/Dockerfile` (Vite build, unprivileged Nginx, non-root)      | Serves the client and proxies `/api` to the API, without buffering on the streamed answers route. Falls back to `index.html` for client-side routes. The only published port. |

Everyday commands:

```sh
docker compose logs -f api        # follow the API logs
docker compose logs migrate       # what the last migration run did
docker compose ps                 # status and health of each service
git pull && docker compose up -d --build   # update (migrations run on start)
docker compose down               # stop (add -v to also delete the database volume)
```

Every variable of `.env.example` is passed to the containers. Set `COOKIE_SECURE=true` once the
app is served over HTTPS, and `TRUST_PROXY` to the number of reverse proxies in front of the API
(see [Client address behind the reverse proxy](#client-address-behind-the-reverse-proxy)).

### Purging old LLM calls

Every LLM call is recorded in the `llm_calls` table (timings, outcome, no text). So that it does
not grow forever, the API deletes the records older than `LLM_CALL_RETENTION_DAYS` (90 by
default, minimum 1) every day at 03:00 UTC, and logs how many rows it deleted. Only `llm_calls`
is purged: conversations and messages are never deleted.

To run the purge at once (it also accepts `--days <n>` to override the retention):

```sh
docker compose exec api node dist/cli/purge-llm-calls.js    # Docker
npm run llm-calls:purge                                     # local development, from api/
```

With PowerShell, `npm run` swallows `--days`: set `$env:LLM_CALL_RETENTION_DAYS` instead.

### Published images

Every merge to `main` publishes three images to GitHub Container Registry
(`.github/workflows/publish.yml`), for `linux/amd64` only:

| Image                                          | Content                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| `ghcr.io/theo-spetebroot/internal-llm-api`     | The API                                                                  |
| `ghcr.io/theo-spetebroot/internal-llm-migrate` | One-shot job that applies the database migrations, to run before the API |
| `ghcr.io/theo-spetebroot/internal-llm-web`     | The web client served by Nginx                                           |

Tags: `latest` (the last merge to `main`) and `sha-<short commit hash>` (that exact commit: use
it to pin a version). The three images are always built from the same commit, so `latest` and a
given `sha-…` tag always form a consistent set. The `migrate` image is built from `api/Dockerfile`
(`migrate` target): the API image no longer contains the Prisma CLI, so pulling a new API version
means running the matching `migrate` image first, as `docker-compose.yml` does.

```sh
docker pull ghcr.io/theo-spetebroot/internal-llm-api:latest
docker pull ghcr.io/theo-spetebroot/internal-llm-migrate:latest
docker pull ghcr.io/theo-spetebroot/internal-llm-web:latest
```

Pulling needs no login once the packages are public (package settings → Danger Zone → Change
visibility: a one-time step after the first publish, since new packages are private).
`docker-compose.yml` still builds from the sources; a Compose file that pulls these images comes
with the VPS deployment.

## API contract

The API is the source of truth: Zod schemas validate requests and generate the Swagger
document. `npm run openapi:export` (in `api/`) writes it to `api/openapi.json`, which is
committed. The web client generates its TypeScript types from that file with
[openapi-typescript](https://openapi-ts.dev/) (`npm run gen:api` in `web/`, output committed in
`web/src/api/schema.d.ts`) and calls the API through [openapi-fetch](https://openapi-ts.dev/openapi-fetch/).
CI fails when either generated file is out of date.

### Streaming answers (SSE)

`POST /api/conversations/:id/messages` answers with Server-Sent Events, each `data` being a JSON
`ChatEvent`: `start` (saved user message, conversation possibly auto-titled), `delta`* (pieces of
the answer), then `done` (saved answer) or `error` (code, partial answer saved as interrupted).
Comment lines (`: ping`) keep proxies from closing a silent connection.

The Zod schemas live in `api/src/chat/chat.schemas.ts`. The web client keeps a copy in
`web/src/api/chat-events.ts` and validates every event it receives; a compile-time check fails
as soon as that copy and the generated `ChatEvent` type diverge.

### Token usage

Every assistant message stores `promptTokens` and `completionTokens` (both `null` on user
messages), with `tokensEstimated` telling where they come from. Until the model server reports
real figures they are estimated at about four characters per token (`estimated: true`). A
provider can report its own usage — `chat()` resolves to `{ text, usage? }` and `chatStream()`
may return the usage when the stream ends — and `LlmService` then prefers it
(`tokensEstimated: false`). A partial answer is always estimated.

The same figures are kept on the recorded LLM call (`llm_calls`: `promptTokens`,
`completionTokens`, `tokensEstimated`), which is what the [usage stats](#usage-stats) are
computed from: a call, unlike a message, stays when its conversation is deleted. What a call
records:

| Call                                                                                       | Tokens recorded                                           |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| Completed                                                                                  | the provider's figures, else an estimate                  |
| Stopped (caller left, error, timeout) after some text                                      | an estimate from the prompt and the text received         |
| Error, timeout or caller left, no token received (the server got and processed the prompt) | the prompt, estimated; no answer (`completionTokens` = 0) |
| Server never reached (`LLM_UNAVAILABLE`)                                                   | none (`null`)                                             |

The `llm_calls` rows recorded before these columns existed keep `null` tokens: there is no
backfill, so the tokens of past periods read 0 in the stats until new calls are made.

### Roles and access

Every account has a role: `USER` (the default) or `ADMIN`. Admins can reach admin-only routes
(marked `@RequireAdmin()` in the API; the first one is `GET /api/admin/stats`, see
[Usage stats](#usage-stats)). The role is part of the user returned by `GET /api/auth/me`.

- No session: `401`.
- Signed in without the admin role, on an admin route: `403`. Admin routes are not another
  user's data, so they do not use the `404` answer that hides other users' resources.
- Roles are read from the database on every request: a promotion or demotion applies at once,
  including to sessions already open.

Admins are created or promoted from the command line only (there is no public sign-up):

```sh
npm run user:create    # interactive: asks whether the new account is an administrator
npm run user:promote   # interactive: asks for the email of an existing account
```

Scripts can pass `--admin` to `user:create`; `user:promote` also accepts `--email`.

### Login rate limit

`POST /api/auth/login` limits brute-force attempts per e-mail address (trimmed, lower case) and
per client address, over a sliding window:

| Variable                          | Default | Meaning                                       |
| --------------------------------- | ------- | --------------------------------------------- |
| `LOGIN_RATE_LIMIT_EMAIL_MAX`      | 5       | Attempts per e-mail address within the window |
| `LOGIN_RATE_LIMIT_IP_MAX`         | 20      | Attempts per client address within the window |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | 60      | Length of the window                          |

- Past a limit the route answers `429` with a `Retry-After` header (seconds) and checks nothing:
  a correct password gets `429` too. An unknown e-mail is limited like a real one, so the answer
  reveals nothing about which accounts exist.
- The login form of the web client reads `Retry-After` and shows how long to wait, counting down
  every second, with the submit button held back until it is over. When the header is missing or
  unusable it shows a message without a duration and leaves the button enabled.
- A valid login does not use up the quota. It clears the e-mail's attempts, so a user who
  mistyped a few times starts afresh, and gives back its own slot of the address limit. It does
  not clear the failures made from that address: a valid account cannot be used to reset the
  counter while guessing other people's passwords.
- Someone who knows an e-mail address can keep that account locked, one window at a time, by
  failing on purpose. The lock ends by itself; that is accepted for a handful of users.
- **Single instance only.** The counters live in the memory of the API process. With several API
  instances each one would count on its own (the real limit is multiplied by the number of
  instances), and a restart forgets everything. A multi-instance deployment needs a shared
  store, such as Redis or PostgreSQL, behind the same limiter.

### Message rate limit

Each message starts an LLM generation, so `POST /api/conversations/:id/messages` limits how many
a user can send, over a sliding window:

| Variable                            | Default | Meaning                             |
| ----------------------------------- | ------- | ----------------------------------- |
| `MESSAGE_RATE_LIMIT_MAX`            | 20      | Messages per user within the window |
| `MESSAGE_RATE_LIMIT_WINDOW_SECONDS` | 60      | Length of the window                |

- The limit is per user, not per address: users sharing an address never use each other's quota,
  and one user's limit never blocks another.
- Past the limit the route answers `429` with a `Retry-After` header (seconds) before the stream
  opens, like any other refusal: nothing is saved and no generation starts.
- Only a message that would start a generation takes a slot. A message for a conversation that is
  not the user's (`404`), for a conversation already answering (`409`) or malformed (`400`) does
  not, and neither does a refused one, so insisting never extends the wait.
- The web client shows the wait ("Réessayez dans 45 secondes") and gives the message back to the
  composer. The figure is the wait at the time of the refusal and does not count down.
- Same limit as the login one: the counters live in the memory of the API process, so with several
  instances each one would count on its own (see "Login rate limit").

### One generation at a time per user

The model server answers one request at a time (`OLLAMA_NUM_PARALLEL=1`): the others wait in its
queue. So a user has at most one answer being generated, whatever the conversation, or one user
starting answers in several conversations would make everyone else wait.

- A message sent while the user has an answer in progress is refused with `409` before the stream
  opens, nothing is saved and no generation starts. The body carries a `code`:
  `CONVERSATION_BUSY` (the answer is in this conversation) or `USER_BUSY` (it is in another one).
  The web client words each one and gives the message back to the composer.
- The check comes after the `404` and before the rate limit: a `409` never uses a slot of the
  message rate limit.
- The lock is released when the answer ends, fails or is stopped (including when the browser
  leaves), and when the rate limit refuses the message.
- Other users are never blocked by it. Like the rate limits, the locks are in the memory of the
  API process: with several instances each one would lock on its own.

### Client address behind the reverse proxy

Behind Nginx the API only sees Nginx's address, which would make every client look the same.
`TRUST_PROXY` is the number of reverse proxies between the clients and the API. Express then
reads the client address from `X-Forwarded-For`, counting that many hops from the right: each
proxy appends the address it saw (Nginx does with `$proxy_add_x_forwarded_for`), so whatever a
client puts in the header itself sits on the left and is ignored.

- `0` (the default of the API, and right for local development): the header is ignored.
- `1` (the default of `docker-compose.yml`): Nginx is the only proxy. Use `2` once a production
  HTTPS proxy runs in front of Nginx.
- The value must match the real topology. Too low, and every client shares the proxy's address,
  so they share one per-address limit. Too high, and a client can forge its own address and
  dodge the per-address limit (the per-e-mail limit still holds).
- The API must not be reachable except through the proxy: a client talking to it directly could
  send any `X-Forwarded-For`. In `docker-compose.yml` only `web` publishes a port.

### Security headers of the API

The API sets security headers on every response (errors and streams included) with
[helmet](https://helmetjs.github.io/), configured in `configureApp` (`api/src/app.setup.ts`) so
that the e2e tests exercise it. It is tuned for a JSON API reached through Nginx, on the same
origin as the web client:

| Header                                                       | Value           |
| ------------------------------------------------------------ | --------------- |
| `X-Content-Type-Options`                                     | `nosniff`       |
| `X-Frame-Options`                                            | `DENY`          |
| `Referrer-Policy`                                            | `no-referrer`   |
| `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` | `same-origin`   |
| `Origin-Agent-Cluster`                                       | `?1`            |
| `X-DNS-Prefetch-Control`, `X-Download-Options`               | `off`, `noopen` |
| `X-Permitted-Cross-Domain-Policies`, `X-XSS-Protection`      | `none`, `0`     |

`X-Powered-By` is removed. Two headers are left out on purpose:

- **`Content-Security-Policy`.** The API serves no document except the Swagger UI, whose inline
  script a strict policy would break. The policy of the web client belongs to Nginx (#27).
- **`Strict-Transport-Security`.** Browsers only honour it over HTTPS, which is terminated in front
  of the API. It will be set by that proxy with the HTTPS setup (milestone 4), where
  `includeSubDomains` can be decided for the whole domain.

The static files served by Nginx get their own headers from `web/nginx/security-headers.conf`
(see [Content-Security-Policy](#content-security-policy)).

**The Swagger UI stays reachable in production** at `/api/docs` (and `/api/docs-json`), through
Nginx like the rest of `/api/`. It is a decision, not an oversight: the OpenAPI document is
already public in this repository (`api/openapi.json`), the page shows no data (every route but
the login still needs the session cookie), and it is the quickest way to try the API. To hide it
in a deployment, remove the `setupSwagger(app)` call in `api/src/main.ts`, or block the path in
the Nginx configuration with `location /api/docs { return 404; }`.

### Usage stats

`GET /api/stats/me` returns the caller's own usage; the queries filter on the signed-in user, so
nobody can read another user's figures.

| Parameter | Values                                 | Default |
| --------- | -------------------------------------- | ------- |
| `days`    | `7`, `30` or `90`, today included      | `30`    |
| `tz`      | an IANA time zone, e.g. `Europe/Paris` | `UTC`   |

Anything else answers `400`. The response holds, for the period: the number of LLM calls
(`requests`); prompt and completion tokens with their total, estimated and provider-reported
parts; the average duration and time to first token (`null` without data); the count and rate of
each outcome (`completed`, `interrupted`, `error`, `timeout`); and a `daily` series with one
entry per day, days without activity at `0`.

Days are cut in the requested time zone, by the database (so a call made at 23:30 UTC belongs to
the next day in `Europe/Paris`), and the period starts at the local midnight of its first day.
Every figure, tokens included, comes from the recorded LLM calls (`llm_calls`), so deleting a
conversation changes none of them, and a call counts on the day it started. A call without a
token figure (see [Token usage](#token-usage)) counts as a request and adds no token. Calls
recorded before the token columns existed have none, and the daily purge removes the calls (and
their tokens) older than `LLM_CALL_RETENTION_DAYS`.

#### Instance-wide stats (admins)

`GET /api/admin/stats` is the admin-only counterpart: `401` without a session, `403` for a signed-in
user who is not an admin (the role is checked first, so a non-admin gets `403` even with invalid
parameters). It takes the same `days` and `tz` parameters and returns the same figures as
`/api/stats/me`, computed by the same code over the calls of every user, plus:

- `activeUsers`: the accounts with at least one LLM call started in the period, whatever its
  outcome;
- `users`: a ranking of every account, those without any call in the period included (at `0`),
  with its `email`, `displayName`, `requests`, `promptTokens`, `completionTokens` and
  `failureRate`. Most requests first, ties ordered by email.

`failureRate` is the share of the account's requests that ended in an error or a timeout; an
interrupted call (the caller left) is not a failure. It is not `outcomes.error.rate`, which counts
errors only (timeouts have their own outcome) and covers the whole instance. An account's entry
holds nothing but its email, its display name and these figures: no id, role or password data.

## LLM provider

`LLM_PROVIDER` selects what answers. `mock` (the default) streams a fake answer without any model
server. `openai-compatible` talks to a server that implements the OpenAI chat completions API:
Ollama, vLLM, llama.cpp, LM Studio… The format the API relies on, with samples to replay, is in
[docs/llm-server.md](docs/llm-server.md).

| Variable                    | Default | Meaning                                                                                                  |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `LLM_PROVIDER`              | `mock`  | `mock` or `openai-compatible`                                                                            |
| `LLM_BASE_URL`              | -       | Required with `openai-compatible`. Includes the prefix: `http://host:11434/v1`                           |
| `LLM_MODEL`                 | -       | Required with `openai-compatible`: the model name the server knows                                       |
| `LLM_API_KEY`               | -       | Optional bearer token; left out of the request when empty                                                |
| `LLM_REASONING_EFFORT`      | `none`  | `reasoning_effort` sent to the server: `none`, `low`, `medium`, `high`, or empty to send nothing         |
| `LLM_CONTEXT_TOKENS`        | `16384` | Context window, in tokens (prompt and answer together): at most the context size set on the model server |
| `LLM_ANSWER_RESERVE_TOKENS` | -       | Tokens of the window kept free for the answer. Without it, a quarter of the window                       |
| `LLM_SYSTEM_PROMPT`         | -       | System prompt, as text. Without it nor a file, a default prompt applies                                  |
| `LLM_SYSTEM_PROMPT_FILE`    | -       | Path of a file holding the system prompt, read at start-up. Not with `LLM_SYSTEM_PROMPT`                 |

- The API refuses to start with `LLM_PROVIDER=openai-compatible` and no `LLM_BASE_URL` or
  `LLM_MODEL`. Nothing falls back to the mock when the server is down: the user gets an error
  message, and switching back is changing `LLM_PROVIDER`.
- Reasoning models (Qwen…) think before they answer, by default: a plain greeting took 2427 tokens
  and 47 s, against 0.45 s with `reasoning_effort: "none"`, which is what the API sends unless
  `LLM_REASONING_EFFORT` says otherwise. Whatever the setting, the reasoning the server returns is
  ignored: it is not stored, not sent back in the history and not shown.
- **System prompt.** Every call starts with a system prompt, never stored: `LLM_SYSTEM_PROMPT`,
  or the content of the file `LLM_SYSTEM_PROMPT_FILE` (not both), or else a short and neutral
  default, in French (`api/src/llm/system-prompt.ts`): a helpful assistant that answers in the
  language of the user. See [Customise the system prompt](#customise-the-system-prompt).
- With `LLM_STREAM=true` (the default) the answer is streamed: the text is relayed as the server
  produces it. With `false` the API waits for the whole answer.
- The token usage the server reports is stored as is (`tokensEstimated = false`): when streaming
  it comes in the last chunk, which the API asks for with `stream_options.include_usage`. A server
  that sends none gets estimated figures (`tokensEstimated = true`).
- **Timeouts.** A model server that is busy with another request, or that has to load its model,
  can take minutes before the first token (72 s measured for a cold 9B model), so no link of the
  chain may cut an answer that is slow but alive:

  | Where                                     | Setting                      | Default | Meaning                                                                                               |
  | ----------------------------------------- | ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
  | API → model server, until the first token | `LLM_FIRST_TOKEN_TIMEOUT_MS` | 180 s   | `LLM_TIMEOUT` past it. 300 s at most (the limit of Node's `fetch`). Without streaming, the whole call |
  | API ← model server, between two chunks    | `LLM_TIMEOUT_MS`             | 60 s    | `LLM_TIMEOUT` past it. A chunk of reasoning counts: the model is alive                                |
  | API → browser, while nothing is produced  | `SSE_HEARTBEAT_MS` (code)    | 15 s    | A `: ping` comment, from the moment the stream opens                                                  |
  | Nginx, between two writes of the API      | `proxy_read_timeout`         | 300 s   | Must stay far above the heartbeat (`web/nginx/default.conf.template`)                                 |

  The web client says so after 5 s without a first token ("Le modèle démarre ou traite d’autres
  demandes…"): the model server does not tell where a request is in its queue. Behind another
  proxy, keep its read timeout above 15 s and, to be safe, above `LLM_FIRST_TOKEN_TIMEOUT_MS`.

- What the user sees when the model server fails (the detail the server gave only goes to the
  logs), and what happens to the part of the answer already received: it is kept, marked as
  interrupted.

  | Failure                                                      | Code                  | Message (web client)                           |
  | ------------------------------------------------------------ | --------------------- | ---------------------------------------------- |
  | Connection refused or dropped (tunnel closed), 502, 503, 504 | `LLM_UNAVAILABLE`     | Le serveur du modèle est injoignable.          |
  | No answer within the time limit                              | `LLM_TIMEOUT`         | Le modèle a mis trop de temps à répondre.      |
  | 404 about the model: `LLM_MODEL` is not on the server        | `LLM_MODEL_NOT_FOUND` | Le modèle demandé n’existe pas sur le serveur. |
  | Any other status, a reply or a stream that is not valid      | `LLM_ERROR`           | Le modèle a renvoyé une erreur.                |
  | Anything unexpected in the API                               | `INTERNAL`            | Une erreur inattendue est survenue.            |

  The user cancelling is not a failure: nothing is sent, and the request to the model server is
  closed.

- A stream that stops before the server's `[DONE]` marker (a dead server, a closed tunnel) is an
  error, not a shorter answer: the part received is kept in the conversation, marked as
  interrupted.
- **Context window.** The model reads a limited number of tokens, prompt and answer together
  (16384 for `qwen3.5:35b` as served by Ollama). **`LLM_CONTEXT_TOKENS` must be equal to, or lower
  than, the context size configured on the model server** (`OLLAMA_CONTEXT_LENGTH` for Ollama),
  whatever the model could do. With a higher value the API sends prompts that the server cuts
  **silently**: the model then answers from a history without its beginning, and nobody is told.
- **Long conversations.** Only the most recent messages that fit in the window are sent; the
  stored conversation is never touched (`api/src/llm/context-window.ts`).
  - The room for the history is `LLM_CONTEXT_TOKENS`, less `LLM_ANSWER_RESERVE_TOKENS` (a quarter
    of the window by default) and the system prompt. The reserve is room left free, not a limit
    sent to the server.
  - The last message is always sent. When it does not fit alone, it is refused before anything is
    saved: 400 with the code `MESSAGE_EXCEEDS_CONTEXT`. A truncated history starts with a message
    of the user, never with an answer.
  - Each user message keeps how many messages were left out when it was sent (`excludedMessages`).
    From the `start` event, and after a reload, the web client shows "Les messages au-dessus ne
    sont plus envoyés au modèle" at that point of the thread.
  - Tokens are estimated: 4 characters per token, which is low for French and for code, so with a
    margin of 30%. Once the server has reported the real `promptTokens` of an answer, the
    estimates of that conversation are corrected with it, and the margin drops to 10%.
  - The API logs how many messages were left out, and about how many tokens, never their text. It
    also logs a warning when the prompt tokens the server reports reach 95% of the window: the
    estimate was too low, or `LLM_CONTEXT_TOKENS` is wrong.

### Customise the system prompt

The default prompt is neutral. To choose how the model behaves (tone, format, what to do when it is
unsure…), write your own in `system-prompt.local.md`, at the root of the repository: Git ignores
`*.local.md`.

- **Docker**: once the file exists, copy the example, then start the stack as usual. `docker compose` reads
  `docker-compose.override.yml` by itself, and Git ignores it too. It mounts the file read-only in
  the API container.

  ```sh
  cp docker-compose.override.example.yml docker-compose.override.yml
  docker compose up -d
  ```

- **Development**: in `api/.env`, with a path relative to `api/`:

  ```dotenv
  LLM_SYSTEM_PROMPT_FILE=../system-prompt.local.md
  ```

Good to know:

- Leave `LLM_SYSTEM_PROMPT` empty: the API refuses to start with both a text and a file.
- The file is read when the API starts. After a change, run `docker compose restart api`, or start
  the development server again. A missing, unreadable or empty file stops the API, with the path
  in the message. With Docker, a missing file becomes an empty directory: delete it, then create
  the file.
- The prompt is sent with every message, so it costs context each time: keep it short.

## Connecting your LLM server

The API reaches the model server over HTTP, from wherever it runs. What matters is the URL that
**the API** can use, which is not always the one your browser or your terminal uses.

### Which URL

| Where the model server is                         | API on your machine (`npm run start:dev`) | API in Docker (`docker compose up`)                                             |
| ------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------- |
| On your machine (Ollama installed locally)        | `http://localhost:11434/v1`               | `http://host.docker.internal:11434/v1`                                          |
| On another machine, through an SSH tunnel         | `http://localhost:<local port>/v1`        | `http://host.docker.internal:<local port>/v1`                                   |
| On another machine, reachable by URL (HTTPS, VPN) | `https://llm.example.com/v1`              | the same URL                                                                    |
| In another Compose project                        | -                                         | Put both on a shared network and use the service name: `http://ollama:11434/v1` |

- Inside a container `localhost` is the container itself, not your machine: use
  `host.docker.internal`. Docker Desktop provides that name; on Linux `docker-compose.yml` maps
  it to the host (`extra_hosts: host.docker.internal:host-gateway` on the `api` service).
- A tunnel opened with `ssh -L` listens on `localhost` of the machine where you ran `ssh`. For a
  container to reach it, the tunnel must accept connections from Docker's network: with
  OpenSSH, `-L 0.0.0.0:11435:localhost:11434` (or `GatewayPorts`) instead of
  `-L 11435:localhost:11434`; mind who else can then reach that port, and prefer a firewall rule
  to a wide-open one. With Docker Desktop, the plain `-L` form works.
- If several model servers run on your machine (a local Ollama and a tunnelled one), they must not
  share a port: give the tunnel another local port (here 11435) and double-check which one a URL
  leads to before pointing the API at it.
- Ollama needs no key. For a server that does, set `LLM_API_KEY`: it is sent as a bearer token.

### Settings

In `api/.env` for the API run by hand, in the `.env` of the repository for Docker Compose (both
have the same variables, see the `.env.example` files). For a model `qwen3.5:35b` served by Ollama
on a tunnel:

```sh
# api/.env, API run by hand
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=http://localhost:11435/v1
LLM_MODEL=qwen3.5:35b
LLM_CONTEXT_TOKENS=16384
```

```sh
# .env at the root, Docker Compose
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=http://host.docker.internal:11435/v1
LLM_MODEL=qwen3.5:35b
LLM_CONTEXT_TOKENS=16384
```

Then restart the API (`docker compose up -d` recreates the container when its environment
changed). `LLM_PROVIDER` is the only switch: set it back to `mock` to work without the server.
The other settings (timeouts, reasoning) have defaults made for a slow remote server, see
[LLM provider](#llm-provider).

### Checking it by hand

Before blaming the API, ask the server the way the API does (`$BASE` is `LLM_BASE_URL`):

```sh
curl "$BASE/models"                                  # the model names it knows
curl "$BASE/chat/completions" -H "Content-Type: application/json" -d '{
  "model": "qwen3.5:35b", "stream": false, "reasoning_effort": "none",
  "messages": [{ "role": "user", "content": "Say hello." }] }'
```

Then, in the app, what to look at (the first answer after the server was idle can take over a
minute: the model is being loaded):

1. **A first answer.** It streams in. After a few seconds without a first word the page says the
   model is starting or busy. The Usage page counts its tokens without the “estimés” badge (the server reported them).
2. **Stop.** Press "Arrêter" during an answer: the answer is kept as interrupted, and the server
   stops generating (`ollama ps`, or its logs).
3. **Two conversations at once.** Start an answer, then write in another conversation: refused,
   with a message that says an answer is already in progress. Two users at the same time: the
   second one waits for the model server, without being refused.
4. **Server gone.** Close the tunnel during an answer: the part received stays, marked as
   interrupted, with "Le serveur du modèle est injoignable."
5. **Wrong model.** Set `LLM_MODEL` to a name the server does not know: "Le modèle demandé
   n’existe pas sur le serveur."
6. **Long conversation.** Lower `LLM_CONTEXT_TOKENS` (to 1024, say) and exchange a few messages:
   the API logs `History truncated`, and the model no longer knows the first ones. A message too
   long for the window is refused: "Ce message est trop long pour le modèle."

The Docker CI runs the Compose path on every change, against a stand-in for the model server
running on the host (`.github/scripts/fake-model-server.mjs`): streamed answer, token usage as
reported, and the error once the server stops.

## Local development

Prerequisites: Node 24 (see `.nvmrc`), Docker. Only PostgreSQL runs in a container; the API and
the web client run on the host, with hot reload.

```sh
# PostgreSQL (if 5432 is taken, set POSTGRES_PORT in the root .env and use the same port in
# DATABASE_URL and TEST_DATABASE_URL of api/.env)
docker compose -f docker-compose.dev.yml up -d

# API — http://localhost:3000, docs at /api/docs
# api/.env.example works unchanged in local development (its JWT secret is a placeholder)
cd api && cp .env.example .env
npm ci && npm run db:deploy && npm run start:dev
npm run user:create              # interactive: email, name, administrator?, hidden password
npm run user:promote             # interactive: email of an account to make admin

# Web — http://localhost:5173 (proxies /api to the API)
cd web && npm ci && npm run dev
```

## Logging

The API logs with [pino](https://getpino.io/) (through `nestjs-pino`). `LOG_LEVEL` sets the minimum
level (`info` by default; `silent` turns the logs off). In production, and in the Docker image, each
log line is one JSON object; with `npm run start:dev` they are readable (`pino-pretty`, a
development dependency). The tests are silent.

```sh
docker compose logs -f api
```

```json
{
  "level": "info",
  "time": "2026-11-27T20:44:27.990Z",
  "requestId": "3f2c9a1e-8d4b-4c5e-9a7f-1b2c3d4e5f60",
  "req": { "method": "GET", "path": "/api/conversations" },
  "res": { "statusCode": 200 },
  "responseTime": 4,
  "userId": "cmid1x0f60000...",
  "msg": "GET /api/conversations 200"
}
```

- **Request id.** Every request has an id, returned in the `X-Request-Id` response header and
  present as `requestId` in every line written while the request is handled, including the line
  `LlmService` writes for each LLM call. The id a caller sends in `X-Request-Id` is kept when it
  is 1 to 64 letters, digits, dots, dashes or underscores; otherwise a UUID is generated. Nginx
  forwards the caller's id, or generates one, so a request has the same id from the proxy to the
  API. To follow one request: `docker compose logs api | grep '"requestId":"<id>"'`.
- **What is logged for a request**: method, path (without the query string), status, duration in
  milliseconds and, once signed in, the user id. 4xx answers are warnings and 5xx errors. The
  health check is not logged.
- **What is never logged**: request bodies, message contents, cookies, the `Authorization`
  header, passwords. The request and response serializers keep headers and bodies out of the
  lines, and redaction rules (`api/src/logging/logger.config.ts`) mask them anyway if something
  logs them by mistake. Both are covered by tests.

## Web client

- **Stack**: React 19, Vite, TanStack Query, React Router, Tailwind CSS 4 with shadcn/ui
  primitives restyled on the project's "Ink & paper" tokens (`web/src/styles/index.css`), light,
  dark and system themes, self-hosted fonts.
- **Layout**: docked sidebar from 768 px (collapsible), drawer below. Conversations are grouped
  by last activity; the home page is the new conversation screen (the conversation is created
  with its first message). <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd>
  (<kbd>⌘</kbd><kbd>⇧</kbd><kbd>O</kbd> on a Mac) opens a new conversation.
- **Streaming**: a store at the shell level (`web/src/chat/chat-store.ts`) runs each exchange,
  so an answer keeps streaming across navigation; once it ends, the saved messages move into
  the query cache. The stop button aborts the request (the API saves the partial answer).
- **Drafts**: the text typed in a conversation, or on the home page, is kept while another page is
  open, and comes back when a message is refused. In memory only: a reload or signing out erases it.
- **Rendering**: answers are Markdown (react-markdown + remark-gfm, raw HTML never rendered).
  The Markdown renderer, Shiki (code highlighting, JavaScript regex engine, no WebAssembly) and
  each language grammar are loaded on demand.
- **Usage page** (`/usage`, an entry at the bottom of the sidebar): the signed-in user's figures
  from `GET /api/stats/me` over 7, 30 or 90 days, cut in the browser's time zone: key figures,
  requests and tokens per day, and how the requests ended. Admins also get an "Instance" tab
  (`GET /api/admin/stats`: the figures of everyone, the active users and the ranking of the
  accounts, their own row highlighted). The period and the view live in the address
  (`/usage?periode=7&vue=instance`). The page is loaded on demand, and the charts are bars drawn
  by hand, with no charting library (about 7 kB gzipped for the whole page): each bar is
  reachable with the keyboard (arrow keys, Home, End), shows a tooltip with its date and exact
  value on hover and focus, and each chart has a data table as a text alternative. Over 90 days,
  the bars are grouped by week when there is not enough room for a visible bar per day.
- **Tests**: Vitest + Testing Library against the real routes and providers, with an in-memory
  API mocked by MSW (`web/src/test/server.ts`), including the SSE stream and the stats routes.

### Content-Security-Policy

Nginx sends a strict policy with everything it serves itself (`web/nginx/security-headers.conf`),
not with the answers of the API, which has [its own headers](#security-headers-of-the-api). It is
**only reported for now** (`Content-Security-Policy-Report-Only`): nothing is blocked except framing.

Scripts, styles, fonts, images and connections all come from the same origin, with no
`'unsafe-inline'` nor `'unsafe-eval'`. What makes it possible:

- The theme is applied before the first paint by a file, `web/public/theme-init.js`, not by an
  inline script. React sets the styles of the elements (Shiki's colours, the bars of the charts)
  from its own script, which the policy allows.
- Radix adds a fixed `<style>` to the page while a dialog or the drawer is open: its hash is in
  `style-src`, the only exception of the policy.
- Fonts are never inlined in the stylesheet (`assetsInlineLimit` in `web/vite.config.ts`), and Zod
  does not generate code (`web/src/lib/zod-config.ts`).
- The images of an answer are shown as links: loading them would send a request to a server chosen
  by the model.

**To see the violations**, open the browser console, filter on "Content Security Policy" and use the
application (in a private window: extensions cause violations of their own). The Docker workflow does
it in Chrome too, and fails on any violation. To run the same check by hand, on a stack that uses the
mock provider and with an administrator account:

```sh
BASE_URL=http://localhost:8080 CSP_EMAIL=... CSP_PASSWORD=... node .github/scripts/check-csp.mjs
```

The Vite development server sends no policy: it needs inline scripts.

## Development workflow

- `main` is protected: every change goes through a pull request from a `feat/`, `fix/`,
  `chore/`, `ci/` or `docs/` branch, with [conventional commits](https://www.conventionalcommits.org/).
- Pull requests are squash-merged once CI is green.
- CI ([GitHub Actions](.github/workflows/)) runs one workflow per project, only doing the work
  when that project changed. API: typecheck, lint, formatting, unit + e2e tests against a
  PostgreSQL service, the `openapi.json` freshness check and the Docker image build. Web (also run
  when `api/openapi.json` changes): generated types freshness check, typecheck, lint, formatting,
  tests (Vitest, Testing Library, MSW), production build and the Docker image build. Docker (run
  when `api/`, `web/` or `docker-compose.yml` changed): starts the Compose stack, waits for every
  service to be healthy, then checks the API health, the web client and a full streamed exchange
  through Nginx; it also checks that every variable read by a Compose file is documented in the
  root `.env.example`. The API tests check that `api/.env.example` lists exactly the variables of
  the Zod schema (plus `TEST_DATABASE_URL`) and is valid as it is. Publish (push to `main`):
  builds the three images and pushes them to GitHub Container Registry. The Docker jobs are limited to
  15 minutes.

## Technical notes

### Dependency overrides and accepted advisories

Each override lives in the `overrides` field of the project's `package.json` and must be
re-evaluated (and removed if possible) whenever the parent dependency is upgraded.

| Project | Package                                 | Forced to                  | Why                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------- | --------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api`   | `effect`                                | `3.22.5`                   | `prisma@7.10.1` (through `@prisma/config`) pins `effect@3.20.0`, affected by a high-severity ReDoS ([GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)). `3.22.5` is a patched release of the same major. Remove when Prisma ships a fixed pin.                                                                                                                                                       |
| `api`   | `mysql2`                                | `3.25.0`                   | `prisma@7.10.1` pins `mysql2@3.24.4`, affected by a high-severity SQL injection under the `NO_BACKSLASH_ESCAPES` mode of a MySQL server ([GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)). The project only talks to PostgreSQL, so the code is never reached, but an override is simpler than a permanent exception. `3.25.0` is the first patched release. Remove when Prisma ships a fixed pin. |
| `web`   | `typescript` (for `openapi-typescript`) | the project's `typescript` | `openapi-typescript@7.13.0` declares a `typescript@^5` peer dependency, while the project uses TypeScript 6 (same compiler API). It generates `src/api/schema.d.ts`, whose freshness CI checks. Remove when openapi-typescript accepts TypeScript 6.                                                                                                                                                                        |

Accepted advisories (not overridden):

| Project | Package                            | Advisory                                                                                                                                                                                     | Why it is accepted                                                                                                                                                                                     |
| ------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `api`   | `minimatch@9.0.9` (via `@swc/cli`) | Moderate ReDoS ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)), moderate escaping flaw ([GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)) | Dev-only tool (dev server build). It only matches the project's own glob patterns, never user input. No patched 9.x exists and `@swc/cli` requires `^9`, so forcing a new major could break the build. |

### Automated checks

**`npm audit`.** The _Dependency audit_ job of the API and Web workflows runs
`.github/scripts/npm-audit.mjs` on the lockfile (production and development dependencies). It
fails on **high and critical** advisories; moderate and low ones are listed in the log but never
block, which is why the moderate `minimatch` advisories above need no exception.

- To accept an advisory that cannot be fixed, add it to `.github/audit-exceptions.json`, under
  the project's name, with the reason (at least a sentence; the script refuses anything shorter):

  ```json
  {
    "api": [
      {
        "id": "GHSA-xxxx-xxxx-xxxx",
        "reason": "Dev-only tool, never fed untrusted input."
      }
    ],
    "web": []
  }
  ```

  Both lists are empty today: every high or critical advisory found so far could be fixed, by a
  lockfile update or an override (table above). An exception that no longer matches an advisory
  is flagged by a warning, so that it gets removed.

- A new advisory can turn the job red on a pull request that did not touch the dependencies. The
  job only runs when `api/`, `web/` or the audit files change, and it is not scheduled: nothing
  checks a branch that nobody touches. The weekly Dependabot updates (below) keep the lockfiles
  moving in the meantime.

**Image scan.** The three images (`api`, `migrate`, `web`) are scanned with
[Trivy](https://trivy.dev/), the action being pinned on a commit hash. Only **fixed** HIGH and
CRITICAL vulnerabilities count, operating system packages and libraries alike; a vulnerability with
no fix yet is ignored, as a rebuild cannot solve it.

- **On a pull request**, the _Docker image_ jobs of the API and Web workflows always build the
  images, but only scan them, and fail on a finding, when the pull request touches what decides
  their packages: the `Dockerfile`, `package.json` or `package-lock.json` of the project, or the
  Nginx configuration (`web/nginx/`). Otherwise the scan steps are skipped and the job succeeds, so
  the required checks are always reported.
- **Every Monday**, the _Image scan_ workflow (`.github/workflows/image-scan.yml`) builds the three
  images from `main`, without the build cache, and scans them. When it finds something, it opens the
  issue "Fixable vulnerabilities in the Docker images", or updates it if it is still open. It can be
  started by hand from the Actions tab. Close the issue once a scan finds nothing.
- The Node base image is an exact tag. A finding usually means Debian published a fix after that tag
  was built: bump the tag (Dependabot proposes it weekly).
- The Nginx image is only rebuilt with each Nginx release, so the `runtime` stage of
  `web/Dockerfile` runs `apt-get upgrade` itself. A cached layer would replay an old upgrade, so
  the web build of the CI and the publish workflow build that stage with `no-cache-filter`.
- To run the same scan locally: `docker build -t internal-llm-api api`, then
  `docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.70.0 image
--severity HIGH,CRITICAL --ignore-unfixed internal-llm-api`.

**Dependabot.** `.github/dependabot.yml` opens update pull requests every Monday for the npm
packages of `api` and `web`, the GitHub Actions (pinned on hashes, which Dependabot keeps
updating with their version comment), the Dockerfile base images and the PostgreSQL images of the
Compose files. Minor and patch updates of one ecosystem come in a single pull request; a major
update is always on its own. The milestone is not a Dependabot setting: set it when merging.

### npm install scripts

npm 11 only runs dependency install scripts that are explicitly allowed (`allowScripts` in
`package.json`). Allowed in `api`: `prisma` and `@prisma/engines` (download the migration
engine), `argon2` (loads its prebuilt native binary), `@swc/core` and `esbuild` (check their
native binaries). Denied: `@scarf/scarf` (install telemetry). `web` allows none: its only
candidate, `fsevents` (macOS file watching, shipped prebuilt), is denied.

## License

[MIT](LICENSE) © 2026 Théo Spetebroot
