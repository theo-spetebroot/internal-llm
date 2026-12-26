import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';

import type { Env } from '../config/env.schema.js';
import { llmProviderFactories } from './llm-provider.registry.js';
import { MockLlmProvider } from './providers/mock.provider.js';
import { OpenAiCompatibleProvider } from './providers/openai-compatible.provider.js';

function configOf(values: Partial<Env>): ConfigService<Env, true> {
  return new ConfigService<Env, true>(values);
}

describe('llmProviderFactories', () => {
  it('builds the mock without any setting', () => {
    expect(llmProviderFactories.mock(configOf({}))).toBeInstanceOf(MockLlmProvider);
  });

  it('builds the OpenAI-compatible provider from its settings', () => {
    const provider = llmProviderFactories['openai-compatible'](
      configOf({ LLM_BASE_URL: 'http://localhost:11435/v1', LLM_MODEL: 'qwen3.5:35b' }),
    );

    expect(provider).toBeInstanceOf(OpenAiCompatibleProvider);
    expect(provider.name).toBe('openai-compatible');
  });

  it.each([
    ['LLM_BASE_URL', { LLM_MODEL: 'm' }],
    ['LLM_MODEL', { LLM_BASE_URL: 'http://localhost:11435/v1' }],
  ] as const)('refuses to build without %s', (name, values) => {
    expect(() => llmProviderFactories['openai-compatible'](configOf(values))).toThrow(name);
  });
});
