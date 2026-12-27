import type { QueryClient } from '@tanstack/react-query';

import {
  conversationKeys,
  type Conversation,
  type ConversationDetail,
  type Message,
} from '@/conversations/conversations-api';

import type { Exchange } from './chat-store';
import { messagesBefore } from './exchange-messages';

function byLastActivity(a: Conversation, b: Conversation): number {
  return b.lastMessageAt.localeCompare(a.lastMessageAt);
}

/** Puts a new or updated conversation (title, activity) in the cached list and detail. */
export function upsertConversation(queryClient: QueryClient, conversation: Conversation): void {
  queryClient.setQueryData<Conversation[]>(conversationKeys.list(), (list) =>
    list
      ? [conversation, ...list.filter(({ id }) => id !== conversation.id)].sort(byLastActivity)
      : list,
  );
  queryClient.setQueryData<ConversationDetail | null>(
    conversationKeys.detail(conversation.id),
    (detail) => (detail ? { ...detail, ...conversation } : detail),
  );
}

/** The messages of a conversation in the cache, `undefined` when it is not there. */
export function cachedMessages(
  queryClient: QueryClient,
  conversationId: string,
): Message[] | undefined {
  return queryClient.getQueryData<ConversationDetail | null>(
    conversationKeys.detail(conversationId),
  )?.messages;
}

/**
 * Puts the messages of an exchange that has ended at the end of a cached conversation, and moves
 * it to the top of the list. They replace those the conversation already holds when it was
 * loaded again from the API during the exchange.
 */
export function saveExchange(
  queryClient: QueryClient,
  conversationId: string,
  exchange: Pick<Exchange, 'userMessage' | 'previousCount'>,
  answer: Message | null,
): void {
  const messages = [exchange.userMessage, answer].filter((message) => message !== null);
  const last = messages.at(-1);
  if (!last) return;

  const queryKey = conversationKeys.detail(conversationId);
  const detail = queryClient.getQueryData<ConversationDetail | null>(queryKey);
  if (!detail) {
    // Not cached (anymore): the next read will get the messages from the API.
    void queryClient.invalidateQueries({ queryKey: conversationKeys.all });
    return;
  }

  const updated: ConversationDetail = {
    ...detail,
    lastMessageAt: last.createdAt,
    messages: [...messagesBefore(detail.messages, exchange), ...messages],
  };
  queryClient.setQueryData(queryKey, updated);
  const { messages: _messages, ...conversation } = updated;
  upsertConversation(queryClient, conversation);

  // Being loaded right now: what comes back may date from before the end of the exchange, and
  // would remove it. Ask again.
  if (queryClient.isFetching({ queryKey, exact: true }) > 0) {
    void queryClient.invalidateQueries({ queryKey, exact: true });
  }
}
