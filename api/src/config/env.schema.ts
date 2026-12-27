import { z } from 'zod';

import { LLM_PROVIDER_NAMES } from '../llm/llm-provider.registry.js';
import { readSystemPromptFile } from '../llm/system-prompt.js';

/** A variable that is set but empty (`LLM_API_KEY=` in a `.env` file) counts as not set. */
const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === '' ? undefined : value));

/**
 * Single source of truth for the API configuration.
 * The app refuses to start when a variable is missing or malformed.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

    /** Minimum level of the logs (`silent` turns them off). */
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    /** Secret used to sign session JWTs. Generate one with `openssl rand -base64 48`. */
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters long'),
    /** Session lifetime, shared by the JWT and its cookie. Default: 7 days. */
    JWT_EXPIRES_IN_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(7 * 24 * 60 * 60),
    /** Set to true once the app is served over HTTPS (cookie then only sent over TLS). */
    COOKIE_SECURE: z.stringbool().default(false),
    /**
     * Number of reverse proxies between the clients and the API. Express then takes the client
     * address from `X-Forwarded-For`, counting that many hops from the right (what a client sends
     * sits on the left and is ignored). It must match the real topology: too low, every client
     * looks like the proxy; too high, a client can forge its own address. 0 = no proxy, the
     * header is ignored. The upper bound only catches typos.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),

    /**
     * Login brute-force protection (POST /api/auth/login). Only attempts that end in an error are
     * held against the caller: a valid login gives its slot back. Past a limit the route answers
     * 429 with a Retry-After header. The state is in memory (one API instance). The upper bounds
     * only catch typos.
     */
    LOGIN_RATE_LIMIT_EMAIL_MAX: z.coerce.number().int().min(1).max(1000).default(5),
    LOGIN_RATE_LIMIT_IP_MAX: z.coerce.number().int().min(1).max(10_000).default(20),
    LOGIN_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),

    /**
     * Limit on the messages one user can send (POST /api/conversations/:id/messages), each of
     * them starting an LLM generation. Per user, not per address, over a sliding window. Past
     * the limit the route answers 429 with a Retry-After header, before any stream starts. The
     * state is in memory (one API instance). The upper bounds only catch typos.
     */
    MESSAGE_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(20),
    MESSAGE_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),

    /** Which `LlmProvider` implementation answers (see llm/llm-provider.registry.ts). */
    LLM_PROVIDER: z.enum(LLM_PROVIDER_NAMES).default('mock'),
    /**
     * Settings of the `openai-compatible` provider (Ollama, vLLM, llama.cpp…). The base URL and
     * the model are required with that provider and unused with the others.
     * `LLM_BASE_URL` includes the API prefix, e.g. `http://localhost:11434/v1`.
     */
    LLM_BASE_URL: optionalText.pipe(z.url({ protocol: /^https?$/ }).optional()),
    LLM_MODEL: optionalText,
    /** Sent as a bearer token when set. Many servers (Ollama) need none. */
    LLM_API_KEY: optionalText,
    /**
     * `reasoning_effort` sent to the model server. Reasoning models (Qwen…) think for thousands
     * of tokens by default, which is slow and costly: `none` switches it off. Empty leaves the
     * parameter out, for a server that rejects it. The reasoning is never kept nor shown.
     */
    LLM_REASONING_EFFORT: z
      .enum(['none', 'low', 'medium', 'high', ''])
      .default('none')
      .transform((value) => (value === '' ? undefined : value)),
    /**
     * Size of the context window of the model, in tokens (prompt and answer together). A server
     * such as Ollama truncates a longer prompt silently, so the API logs a warning when the
     * prompt the server reports fills it, and the history sent to the model has to fit.
     */
    LLM_CONTEXT_TOKENS: z.coerce.number().int().min(256).default(16_384),
    /**
     * Part of the context window kept free for the answer. Not set: a quarter of the window.
     */
    LLM_ANSWER_RESERVE_TOKENS: optionalText.pipe(
      z.coerce.number<string>().int().positive().optional(),
    ),
    /** Stream tokens when the provider supports it; otherwise wait for the full answer. */
    LLM_STREAM: z.stringbool().default(true),
    /**
     * Maximum wait for the first token (or, without streaming, for the whole answer). The model
     * server may be busy with another request or loading its model: the first call after a start
     * took 72 s. The cap is the 300 s that Node's `fetch` waits for the response headers, which
     * is a hard limit: a longer value could not be honoured.
     */
    LLM_FIRST_TOKEN_TIMEOUT_MS: z.coerce.number().int().positive().max(300_000).default(180_000),
    /** Maximum silence between two chunks once the answer has started (streaming). */
    LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
    /** Maximum length of a user message, in characters. */
    MAX_MESSAGE_LENGTH: z.coerce.number().int().positive().default(32_000),
    /**
     * System prompt sent first in every call (never stored): the text itself, or the path of a
     * file that holds it, not both. Without either, a default prompt applies (see
     * llm/system-prompt.ts). The file is read at start-up: one that cannot be read stops the API.
     */
    LLM_SYSTEM_PROMPT: optionalText,
    LLM_SYSTEM_PROMPT_FILE: optionalText,
    /**
     * Recorded LLM calls older than this many days are deleted by the daily purge. The upper
     * bound (10 years) only keeps the cut-off date a valid date.
     */
    LLM_CALL_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  })
  .superRefine((env, context) => {
    if (env.LLM_SYSTEM_PROMPT !== undefined && env.LLM_SYSTEM_PROMPT_FILE !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['LLM_SYSTEM_PROMPT_FILE'],
        message: 'Set LLM_SYSTEM_PROMPT or LLM_SYSTEM_PROMPT_FILE, not both',
      });
    } else if (env.LLM_SYSTEM_PROMPT_FILE !== undefined) {
      try {
        readSystemPromptFile(env.LLM_SYSTEM_PROMPT_FILE);
      } catch (error) {
        context.addIssue({
          code: 'custom',
          path: ['LLM_SYSTEM_PROMPT_FILE'],
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  })
  .superRefine((env, context) => {
    const reserve = env.LLM_ANSWER_RESERVE_TOKENS;
    if (reserve !== undefined && reserve >= env.LLM_CONTEXT_TOKENS) {
      context.addIssue({
        code: 'custom',
        path: ['LLM_ANSWER_RESERVE_TOKENS'],
        message: 'LLM_ANSWER_RESERVE_TOKENS must be lower than LLM_CONTEXT_TOKENS',
      });
    }
  })
  .superRefine((env, context) => {
    if (env.LLM_PROVIDER !== 'openai-compatible') return;
    for (const name of ['LLM_BASE_URL', 'LLM_MODEL'] as const) {
      if (env[name] === undefined) {
        context.addIssue({
          code: 'custom',
          path: [name],
          message: `${name} is required when LLM_PROVIDER is openai-compatible`,
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
