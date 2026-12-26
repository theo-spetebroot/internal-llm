import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { ConversationLocks } from './conversation-locks.js';
import {
  MESSAGE_RATE_LIMIT_OPTIONS,
  type MessageRateLimitOptions,
  MessageRateLimiter,
} from './message-rate-limiter.js';
import { UserGenerationLocks } from './user-generation-locks.js';

@Module({
  imports: [ConversationsModule, LlmModule],
  controllers: [ChatController],
  providers: [
    ChatService,
    ConversationLocks,
    UserGenerationLocks,
    {
      provide: MESSAGE_RATE_LIMIT_OPTIONS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): MessageRateLimitOptions => ({
        max: config.get('MESSAGE_RATE_LIMIT_MAX', { infer: true }),
        windowMs: config.get('MESSAGE_RATE_LIMIT_WINDOW_SECONDS', { infer: true }) * 1000,
      }),
    },
    MessageRateLimiter,
  ],
})
export class ChatModule {}
