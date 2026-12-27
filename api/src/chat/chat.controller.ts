import {
  Body,
  ConflictException,
  Controller,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiProduces,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';

import { SESSION_COOKIE } from '../auth/auth.constants.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { toOpenApiSchema } from '../common/zod/zod-openapi.js';
import { ZodResponse } from '../common/zod/zod.decorators.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import type { UserDto } from '../users/users.schemas.js';
import {
  CHAT_ERROR_MESSAGES,
  type ChatBusyCode,
  chatEventSchema,
  type SendMessageInput,
  sendMessageDocSchema,
} from './chat.schemas.js';
import { ChatService } from './chat.service.js';
import { ConversationLocks } from './conversation-locks.js';
import { MessageRateLimiter } from './message-rate-limiter.js';
import { UserGenerationLocks } from './user-generation-locks.js';
import { SendMessagePipe } from './send-message.pipe.js';
import { SseWriter } from './sse-writer.js';

@ApiTags('conversations')
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: 'Missing, invalid or expired session' })
@Controller('conversations/:id/messages')
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  constructor(
    private readonly conversations: ConversationsService,
    private readonly chat: ChatService,
    private readonly locks: ConversationLocks,
    private readonly userLocks: UserGenerationLocks,
    private readonly messageRateLimiter: MessageRateLimiter,
  ) {}

  @Post()
  @ApiBody({ schema: toOpenApiSchema(sendMessageDocSchema, 'input') })
  @ApiProduces('text/event-stream')
  @ApiResponse({
    status: 200,
    description:
      'Server-sent events, each `data` being a JSON `ChatEvent`: `start`, then `delta`*, ' +
      'then `done` or `error`. Comment lines (`: ping`) are sent as heartbeats.',
    content: { 'text/event-stream': { schema: toOpenApiSchema(chatEventSchema, 'output') } },
  })
  @ZodResponse({
    status: 400,
    description:
      'Empty or too long message. With the `code` `MESSAGE_EXCEEDS_CONTEXT`, it does not fit in ' +
      'the context window of the model, even without the rest of the conversation. Nothing is ' +
      'saved and no generation starts.',
  })
  @ZodResponse({ status: 404, description: 'No such conversation for this user' })
  @ZodResponse({
    status: 409,
    description:
      'An answer is already being generated, in this conversation (`code`: `CONVERSATION_BUSY`) ' +
      'or in another conversation of the same user (`USER_BUSY`: the model server answers one ' +
      'request at a time). Nothing is saved and no generation starts.',
  })
  @ZodResponse({
    status: 429,
    description:
      'Too many messages from this user; the Retry-After header gives the number of seconds ' +
      'to wait. Nothing is saved and no generation starts.',
  })
  async send(
    @CurrentUser() user: UserDto,
    @Param('id') conversationId: string,
    @Body(SendMessagePipe) input: SendMessageInput,
    @Res() response: Response,
  ): Promise<void> {
    // Before the stream opens, failures are regular JSON errors (400, 404, 409, 429).
    await this.conversations.findOwned(user.id, conversationId);
    if (!this.locks.tryAcquire(conversationId)) {
      throw busy('CONVERSATION_BUSY', 'An answer is already being generated for this conversation');
    }
    if (!this.userLocks.tryAcquire(user.id)) {
      this.locks.release(conversationId);
      throw busy('USER_BUSY', 'An answer is already being generated in another conversation');
    }
    const sse = new SseWriter(response);
    const clientGone = new AbortController();
    response.on('close', () => {
      clientGone.abort();
    });

    try {
      const fitted = await this.chat.fitMessage(conversationId, input.content);
      // Only a message that would start a generation takes a slot: not one for a conversation
      // that is not the user's (404) or that is already answering (409), nor one that the model
      // could not read (400).
      const limit = this.messageRateLimiter.tryAcquire(user.id);
      if (!limit.allowed) {
        this.logger.warn(`Message rate limit reached for user ${user.id}`);
        response.setHeader('Retry-After', String(limit.retryAfterSeconds));
        throw new HttpException('Too many messages', HttpStatus.TOO_MANY_REQUESTS);
      }

      const { conversation, userMessage } = await this.chat.saveUserMessage(
        conversationId,
        input.content,
        fitted,
      );
      sse.open();
      sse.send({ type: 'start', conversation, userMessage });

      for await (const event of this.chat.answer(
        user.id,
        conversationId,
        fitted.messages,
        clientGone.signal,
      )) {
        sse.send(event);
      }
    } catch (error) {
      if (!sse.isOpen) throw error;
      this.logger.error('Chat stream failed', error);
      sse.send({
        type: 'error',
        code: 'INTERNAL',
        message: CHAT_ERROR_MESSAGES.INTERNAL,
        assistantMessage: null,
      });
    } finally {
      sse.close();
      this.locks.release(conversationId);
      this.userLocks.release(user.id);
    }
  }
}

/** A 409 that says which lock refused, so that the client can word the reason. */
function busy(code: ChatBusyCode, message: string): ConflictException {
  return new ConflictException({ statusCode: 409, error: 'Conflict', message, code });
}
