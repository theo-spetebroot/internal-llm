import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import {
  type ConversationDto,
  DEFAULT_CONVERSATION_TITLE,
  type MessageDto,
} from '../conversations/conversations.schemas.js';
import {
  conversationSelect,
  messageSelect,
  roleToDto,
  toMessageDto,
} from '../conversations/message.mapper.js';
import { MessageRole } from '../generated/prisma/enums.js';
import { type FittedHistory, MessageExceedsContextError } from '../llm/context-window.js';
import { LlmError } from '../llm/llm.errors.js';
import { LlmService } from '../llm/llm.service.js';
import type { LlmMessage, TokenUsage } from '../llm/llm.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  CHAT_ERROR_MESSAGES,
  type ChatErrorCode,
  type ChatEvent,
  MESSAGE_EXCEEDS_CONTEXT,
} from './chat.schemas.js';
import { titleFromMessage } from './conversation-title.js';

export interface SavedUserMessage {
  conversation: ConversationDto;
  userMessage: MessageDto;
}

/**
 * Sends a message in a conversation: persists both sides of the exchange and turns the
 * LLM output into chat events. Ownership is checked by the caller beforehand.
 */
@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
  ) {}

  /**
   * What the model will receive to answer `content`, computed before anything is saved. Throws
   * a 400 when the message does not fit in the context window, even alone.
   */
  async fitMessage(conversationId: string, content: string): Promise<FittedHistory> {
    const messages = await this.prisma.message.findMany({
      where: { conversationId },
      select: {
        role: true,
        content: true,
        promptTokens: true,
        tokensEstimated: true,
        excludedMessages: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const history = messages.map((message) => ({ ...message, role: roleToDto[message.role] }));
    try {
      return this.llm.fitToContext([...history, { role: 'user', content }]);
    } catch (error) {
      if (!(error instanceof MessageExceedsContextError)) throw error;
      this.logger.warn(`Message refused: ${error.message}`);
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: 'The message does not fit in the context window of the model',
        code: MESSAGE_EXCEEDS_CONTEXT,
      });
    }
  }

  /**
   * Saves the user message, bumps `lastMessageAt` and, for the first message of a
   * conversation still bearing the default title, derives its title from the message.
   * `fitted` is what `fitMessage` returned for it: the message remembers what was left out.
   */
  async saveUserMessage(
    conversationId: string,
    content: string,
    fitted: FittedHistory,
  ): Promise<SavedUserMessage> {
    const { messages, excludedMessages, excludedTokens } = fitted;
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const userMessage = await tx.message.create({
        data: {
          conversationId,
          role: MessageRole.USER,
          content,
          createdAt: now,
          excludedMessages,
        },
        select: messageSelect,
      });

      const isFirstMessage = (await tx.message.count({ where: { conversationId } })) === 1;
      if (isFirstMessage) {
        // Conditional update: a title chosen by the user is never overwritten.
        await tx.conversation.updateMany({
          where: { id: conversationId, title: DEFAULT_CONVERSATION_TITLE },
          data: { title: titleFromMessage(content) },
        });
      }

      const conversation = await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: now },
        select: conversationSelect,
      });

      return { conversation, userMessage: toMessageDto(userMessage) };
    });
    if (excludedMessages > 0) {
      this.logger.log(
        `History truncated: ${String(excludedMessages)} messages left out ` +
          `(about ${String(excludedTokens)} tokens), ${String(messages.length)} sent`,
      );
    }
    return saved;
  }

  /**
   * Streams the answer as `delta` events, then saves it with its token usage and ends with
   * `done`. On failure, the partial answer (if any) is saved as interrupted, with an estimated
   * usage, and an `error` event ends the stream; when the client is gone (`signal` aborted),
   * nothing more is emitted. `history` is what the model receives, see `fitMessage`.
   */
  async *answer(
    userId: string,
    conversationId: string,
    history: LlmMessage[],
    signal: AbortSignal,
  ): AsyncGenerator<ChatEvent> {
    let content = '';
    let usage: TokenUsage;
    // Iterated by hand: `for await` would drop the usage the generator returns.
    const generation = this.llm.generate(history, signal, { userId, conversationId });
    try {
      let step = await generation.next();
      while (!step.done) {
        content += step.value;
        yield { type: 'delta', content: step.value };
        step = await generation.next();
      }
      usage = step.value;
    } catch (error) {
      const partial =
        content === ''
          ? null
          : await this.saveAssistantMessage(
              conversationId,
              content,
              true,
              this.llm.estimateUsage(history, content),
            );
      if (signal.aborted) return;

      const code = this.toErrorCode(error);
      yield { type: 'error', code, message: CHAT_ERROR_MESSAGES[code], assistantMessage: partial };
      return;
    } finally {
      // Like `for await`, lets the LLM call end (and be recorded) when this stream is closed
      // early; a no-op once it has finished.
      await generation.return(this.llm.estimateUsage(history, content));
    }

    const assistantMessage = await this.saveAssistantMessage(conversationId, content, false, usage);
    yield { type: 'done', assistantMessage };
  }

  private async saveAssistantMessage(
    conversationId: string,
    content: string,
    interrupted: boolean,
    usage: TokenUsage,
  ): Promise<MessageDto> {
    const now = new Date();
    const [message] = await this.prisma.$transaction([
      this.prisma.message.create({
        data: {
          conversationId,
          role: MessageRole.ASSISTANT,
          content,
          interrupted,
          createdAt: now,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          tokensEstimated: usage.estimated,
        },
        select: messageSelect,
      }),
      this.prisma.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: now },
      }),
    ]);
    return toMessageDto(message);
  }

  private toErrorCode(error: unknown): ChatErrorCode {
    if (error instanceof LlmError && error.code !== 'LLM_ABORTED') {
      this.logger.warn(`LLM failure (${error.code}): ${error.message}`);
      return error.code;
    }
    this.logger.error('Unexpected failure while generating an answer', error);
    return 'INTERNAL';
  }
}
