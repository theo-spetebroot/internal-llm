import { notifyManager, type QueryClient } from '@tanstack/react-query';

import { readChatEvents } from '@/api/chat-stream';
import { conversationKeys, type Message } from '@/conversations/conversations-api';

import { BROKEN_STREAM_MESSAGE, CHAT_ERROR_MESSAGES, describeSendFailure } from './chat-errors';
import { cachedMessages, saveExchange, upsertConversation } from './conversation-cache';
import { DraftStore } from './draft-store';
import { SendMessageError, openChatStream } from './send-message';

/**
 * The exchange in progress in a conversation, until its messages are saved in the query cache.
 * - `sending`: posted, waiting for the `start` event (the user message shows optimistically);
 * - `streaming`: the answer is arriving;
 * - `failed`: nothing in progress any more, `error` explains what went wrong.
 */
export interface Exchange {
  status: 'sending' | 'streaming' | 'failed';
  userContent: string;
  /** How many messages the conversation had when this one was posted. */
  previousCount: number;
  /** The user message as saved (from the `start` event). */
  userMessage: Message | null;
  /** The answer received so far. */
  answer: string;
  error: string | null;
  /** Refused because of an answer in progress in another conversation: a passing reason. */
  blocked: boolean;
  controller: AbortController;
}

/**
 * Runs the send/stream exchanges of all conversations, outside of the React tree: an answer
 * keeps streaming while the user navigates (e.g. from the home page to the new conversation).
 * Components read it with useSyncExternalStore.
 */
export class ChatStore {
  /** What is typed and not sent. A message that was not saved goes back there. */
  readonly drafts = new DraftStore();
  private readonly exchanges = new Map<string, Exchange>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly queryClient: QueryClient) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get(conversationId: string): Exchange | undefined {
    return this.exchanges.get(conversationId);
  }

  isBusy(conversationId: string): boolean {
    const status = this.get(conversationId)?.status;
    return status === 'sending' || status === 'streaming';
  }

  /** Sends a message and streams the answer into the cache. Resolves once the exchange ends. */
  async send(conversationId: string, content: string): Promise<void> {
    if (this.isBusy(conversationId)) return;

    let exchange: Exchange = {
      status: 'sending',
      userContent: content,
      previousCount: cachedMessages(this.queryClient, conversationId)?.length ?? 0,
      userMessage: null,
      answer: '',
      error: null,
      blocked: false,
      controller: new AbortController(),
    };
    const update = (patch: Partial<Exchange>) => {
      exchange = { ...exchange, ...patch };
      this.set(conversationId, exchange);
    };
    const fail = (error: string, { saved }: { saved: boolean }) => {
      update({ status: 'failed', error, userMessage: null, answer: '' });
      if (!saved) this.drafts.restore(conversationId, content);
    };
    update({});
    this.drafts.clear(conversationId);

    let body: ReadableStream<Uint8Array<ArrayBuffer>>;
    try {
      body = await openChatStream(conversationId, content, exchange.controller.signal);
    } catch (error) {
      if (exchange.controller.signal.aborted) {
        // Stopped before the API answered: whether it saved the message is unknown.
        this.set(conversationId, undefined);
        void this.refresh();
      } else {
        const failure = error instanceof SendMessageError ? error : undefined;
        const reason = failure?.reason ?? 'unreachable';
        fail(describeSendFailure(reason, failure?.retryAfterSeconds), { saved: false });
        if (reason === 'user-busy') update({ blocked: true });
        if (reason === 'not-found') void this.refresh();
      }
      return;
    }

    try {
      for await (const event of readChatEvents(body)) {
        switch (event.type) {
          case 'start':
            upsertConversation(this.queryClient, event.conversation);
            update({ status: 'streaming', userMessage: event.userMessage });
            break;
          case 'delta':
            update({ answer: exchange.answer + event.content });
            break;
          case 'done':
            this.settle(conversationId, exchange, event.assistantMessage);
            this.set(conversationId, undefined);
            return;
          case 'error':
            this.settle(conversationId, exchange, event.assistantMessage);
            fail(CHAT_ERROR_MESSAGES[event.code], { saved: true });
            return;
        }
      }
      throw new Error('The answer stream ended before the last event');
    } catch {
      if (exchange.controller.signal.aborted) {
        this.keepStoppedAnswer(conversationId, exchange);
        return;
      }
      // Network failure or event outside the contract: what the API saved is unknown here,
      // so reload the conversation from it.
      fail(BROKEN_STREAM_MESSAGE, { saved: exchange.userMessage !== null });
      void this.refresh();
    }
  }

  /**
   * The user edits the message of a conversation. A refusal because of another answer is then
   * outdated, unless that answer is still being written here: one that runs in another tab or on
   * another device cannot be followed.
   */
  edited(conversationId: string): void {
    const exchange = this.get(conversationId);
    if (!exchange?.blocked) return;
    if ([...this.exchanges.keys()].some((id) => this.isBusy(id))) return;
    this.set(conversationId, unblocked(exchange));
  }

  /** Stops the answer being written in a conversation (the "Arrêter" button). */
  stop(conversationId: string): void {
    this.get(conversationId)?.controller.abort();
  }

  /** Aborts every exchange in progress (logout, end of the session). */
  abortAll(): void {
    for (const exchange of this.exchanges.values()) exchange.controller.abort();
  }

  /** Moves the saved user message and answer (if any) of an exchange into the cache. */
  private settle(conversationId: string, exchange: Exchange, answer: Message | null): void {
    saveExchange(this.queryClient, conversationId, exchange, answer);
  }

  /**
   * The user stopped the answer: the API saves what it generated as an interrupted answer
   * once it notices the disconnection. Show the received part the same way right away, and
   * only mark the cache stale: refetching now could run before the API has saved it.
   */
  private keepStoppedAnswer(conversationId: string, exchange: Exchange): void {
    const { userMessage, answer } = exchange;
    this.set(conversationId, undefined);
    if (!userMessage) {
      void this.refresh();
      return;
    }
    const partial: Message | null = answer
      ? {
          id: `local-${userMessage.id}`,
          role: 'assistant',
          content: answer,
          interrupted: true,
          // Unknown until the API has saved the answer and the conversation is reloaded.
          promptTokens: null,
          completionTokens: null,
          tokensEstimated: null,
          excludedMessages: null,
          createdAt: new Date().toISOString(),
        }
      : null;
    this.settle(conversationId, exchange, partial);
    void this.queryClient.invalidateQueries({
      queryKey: conversationKeys.all,
      refetchType: 'none',
    });
  }

  private refresh(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: conversationKeys.all });
  }

  private set(conversationId: string, exchange: Exchange | undefined): void {
    const previous = this.exchanges.get(conversationId);
    if (exchange) this.exchanges.set(conversationId, exchange);
    else this.exchanges.delete(conversationId);

    // An answer is over (complete, stopped or failed): what it was blocking can be sent.
    const wasAnswering = previous?.status === 'streaming' || (previous && !exchange);
    if (wasAnswering && exchange?.status !== 'streaming') {
      for (const [id, other] of this.exchanges) {
        if (other.blocked) this.exchanges.set(id, unblocked(other));
      }
    }
    // Notify through TanStack Query's scheduler, in the same flush as the query cache updates
    // made at the same time: when an exchange ends, its messages leave the store and enter
    // the cache in a single render (otherwise the answer would vanish for a frame).
    notifyManager.schedule(() => {
      for (const listener of this.listeners) listener();
    });
  }
}

/** The same failure with nothing left to show. */
function unblocked(exchange: Exchange): Exchange {
  return { ...exchange, blocked: false, error: null };
}
