import type { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import type { LlmProvider } from './llm.types.js';
import { MockLlmProvider } from './providers/mock.provider.js';
import { OpenAiCompatibleProvider } from './providers/openai-compatible.provider.js';

/** Names accepted by the LLM_PROVIDER environment variable. */
export const LLM_PROVIDER_NAMES = ['mock', 'openai-compatible'] as const;

export type LlmProviderName = (typeof LLM_PROVIDER_NAMES)[number];

type LlmProviderFactory = (config: ConfigService<Env, true>) => LlmProvider;

/**
 * One factory per provider. To support a new LLM API:
 *   1. implement `LlmProvider` in `providers/`,
 *   2. add its name to `LLM_PROVIDER_NAMES` and its factory below
 *      (the `Record` type makes a missing factory a compile error),
 *   3. add its specific settings (base URL, model…) to `config/env.schema.ts`.
 */
export const llmProviderFactories: Record<LlmProviderName, LlmProviderFactory> = {
  mock: () => new MockLlmProvider(),
  'openai-compatible': (config) =>
    new OpenAiCompatibleProvider({
      // The environment schema refuses to start without them for this provider.
      baseUrl: required(config.get('LLM_BASE_URL', { infer: true }), 'LLM_BASE_URL'),
      model: required(config.get('LLM_MODEL', { infer: true }), 'LLM_MODEL'),
      apiKey: config.get('LLM_API_KEY', { infer: true }),
      reasoningEffort: config.get('LLM_REASONING_EFFORT', { infer: true }),
    }),
};

function required(value: string | undefined, name: string): string {
  if (value === undefined) throw new Error(`${name} is required for this provider`);
  return value;
}
