import type { Message } from '@/conversations/conversations-api';

import type { Exchange } from './chat-store';

/**
 * The messages of a conversation that come before an exchange. The conversation may have been
 * loaded again from the API since the message was posted, and then already holds it, and even
 * its answer: from there on, the exchange is what is shown.
 */
export function messagesBefore(
  messages: Message[],
  { userMessage, previousCount }: Pick<Exchange, 'userMessage' | 'previousCount'>,
): Message[] {
  const start = messages.findIndex((message, index) =>
    userMessage
      ? message.id === userMessage.id
      : // Posted, but its id is not known yet: the first question that was not there before.
        index >= previousCount && message.role === 'user',
  );
  return start === -1 ? messages : messages.slice(0, start);
}
