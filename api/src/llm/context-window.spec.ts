import { describe, expect, it } from 'vitest';

import {
  type ContextWindow,
  fitHistory,
  historyBudget,
  MESSAGE_OVERHEAD_TOKENS,
  MessageExceedsContextError,
  resolveAnswerReserve,
} from './context-window.js';
import type { LlmMessage } from './llm.types.js';

/** A message of 400 characters: 100 tokens estimated, 130 with the margin, 138 in all. */
const MESSAGE_COST = 130 + MESSAGE_OVERHEAD_TOKENS;

/** `count` messages of `MESSAGE_COST` tokens each, ending with a user message. */
function conversation(count: number): LlmMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    role: (count - index) % 2 === 1 ? 'user' : 'assistant',
    content: String(index).padEnd(400, '.'),
  }));
}

/** A window that leaves exactly `budget` tokens to the conversation. */
const windowOf = (budget: number): ContextWindow => ({
  contextTokens: budget + 1_000,
  answerReserveTokens: 1_000,
});

describe('resolveAnswerReserve', () => {
  it('is a quarter of the window by default', () => {
    expect(resolveAnswerReserve(16_384)).toBe(4_096);
    expect(resolveAnswerReserve(8_192)).toBe(2_048);
  });

  it('is the configured value when there is one', () => {
    expect(resolveAnswerReserve(16_384, 1_000)).toBe(1_000);
  });
});

describe('historyBudget', () => {
  it('leaves out the room of the answer and of the system prompt', () => {
    const window = { contextTokens: 2_000, answerReserveTokens: 500 };
    expect(historyBudget(window)).toBe(1_500);
    expect(historyBudget({ ...window, systemPrompt: 'x'.repeat(400) })).toBe(1_500 - MESSAGE_COST);
  });
});

describe('fitHistory', () => {
  it('sends a short conversation whole', () => {
    const history = conversation(5);
    expect(fitHistory(history, windowOf(5 * MESSAGE_COST))).toEqual({
      messages: history,
      excludedMessages: 0,
      excludedTokens: 0,
    });
  });

  it('keeps the most recent messages that fit', () => {
    const history = conversation(9);
    expect(fitHistory(history, windowOf(5 * MESSAGE_COST))).toEqual({
      messages: history.slice(4),
      excludedMessages: 4,
      excludedTokens: 4 * MESSAGE_COST,
    });
  });

  it('never starts a truncated history with an answer', () => {
    const history = conversation(9);
    // Four messages would fit: the first of them is an answer.
    const fitted = fitHistory(history, windowOf(5 * MESSAGE_COST - 1));
    expect(fitted.messages).toEqual(history.slice(6));
    expect(fitted.messages[0]?.role).toBe('user');
    expect(fitted.excludedMessages).toBe(6);
  });

  it('keeps nothing older than a message that does not fit', () => {
    const history: LlmMessage[] = [
      { role: 'user', content: 'short' },
      { role: 'user', content: 'x'.repeat(40_000) },
      { role: 'user', content: 'last' },
    ];
    const fitted = fitHistory(history, windowOf(1_000));
    expect(fitted.messages).toEqual([{ role: 'user', content: 'last' }]);
    expect(fitted.excludedMessages).toBe(2);
  });

  it('counts the system prompt', () => {
    const window = { ...windowOf(5 * MESSAGE_COST), systemPrompt: 'x'.repeat(400) };
    expect(fitHistory(conversation(5), window).excludedMessages).toBe(2);
  });

  it('keeps the last message alone when only it fits', () => {
    const history = conversation(5);
    expect(fitHistory(history, windowOf(MESSAGE_COST)).messages).toEqual(history.slice(4));
  });

  it('refuses a last message that does not fit alone, whatever comes before', () => {
    const window = windowOf(MESSAGE_COST - 1);
    expect(() => fitHistory(conversation(1), window)).toThrow(MessageExceedsContextError);
    expect(() => fitHistory(conversation(5), window)).toThrow(MessageExceedsContextError);
  });
});
