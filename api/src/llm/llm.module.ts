import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { LlmCallPurgeTask } from './llm-call.purge-task.js';
import { LlmCallRecorder } from './llm-call.recorder.js';
import { llmProviderFactories } from './llm-provider.registry.js';
import type { LlmProvider } from './llm.types.js';
import { LLM_OPTIONS, LLM_PROVIDER, type LlmOptions, LlmService } from './llm.service.js';
import { resolveSystemPrompt } from './system-prompt.js';

@Module({
  providers: [
    {
      provide: LLM_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): LlmProvider =>
        llmProviderFactories[config.get('LLM_PROVIDER', { infer: true })](config),
    },
    {
      provide: LLM_OPTIONS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): LlmOptions => ({
        stream: config.get('LLM_STREAM', { infer: true }),
        timeoutMs: config.get('LLM_TIMEOUT_MS', { infer: true }),
        firstTokenTimeoutMs: config.get('LLM_FIRST_TOKEN_TIMEOUT_MS', { infer: true }),
        contextTokens: config.get('LLM_CONTEXT_TOKENS', { infer: true }),
        answerReserveTokens: config.get('LLM_ANSWER_RESERVE_TOKENS', { infer: true }),
        systemPrompt: resolveSystemPrompt({
          text: config.get('LLM_SYSTEM_PROMPT', { infer: true }),
          file: config.get('LLM_SYSTEM_PROMPT_FILE', { infer: true }),
        }),
      }),
    },
    LlmService,
    LlmCallRecorder,
    LlmCallPurgeTask,
  ],
  exports: [LlmService],
})
export class LlmModule {}
