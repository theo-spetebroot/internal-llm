import type { Message } from './conversations-api';

/**
 * How many of the first messages of the conversation the model did not receive with the last
 * question. `sending` is the question being answered, not in `messages` yet.
 */
export function countExcluded(messages: Message[], sending?: Message | null): number {
  const question = sending ?? messages.findLast((message) => message.role === 'user');
  return question?.excludedMessages ?? 0;
}
