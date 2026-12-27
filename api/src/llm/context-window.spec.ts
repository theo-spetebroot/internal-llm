import { describe, expect, it } from 'vitest';

import {
  type ContextMessage,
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

describe('fitHistory, with the tokens reported by the model server', () => {
  /** 100 tokens estimated per message. */
  const text = (index: number) => String(index).padEnd(400, '.');
  const OVERHEAD = MESSAGE_OVERHEAD_TOKENS;

  /**
   * Seven messages. The last answer (index 5) was generated from the messages `excluded` to 4,
   * for a prompt of `promptTokens`.
   */
  function measured(
    promptTokens: number,
    { excluded = 0, estimated = false }: { excluded?: number | null; estimated?: boolean } = {},
  ): ContextMessage[] {
    const history: ContextMessage[] = conversation(7).map(({ role }, index) => ({
      role,
      content: text(index),
    }));
    history[4] = { role: 'user', content: text(4), excludedMessages: excluded };
    history[5] = {
      role: 'assistant',
      content: text(5),
      promptTokens,
      tokensEstimated: estimated,
    };
    return history;
  }

  /** What `count` messages of 100 estimated tokens take when a real token is `ratio` estimates. */
  const promptOf = (count: number, ratio: number) => count * (100 * ratio + OVERHEAD);
  const excludedFrom = (history: ContextMessage[], budget: number) =>
    fitHistory(history, windowOf(budget)).excludedMessages;

  it('trusts a reported figure close to the estimate more than the default margin', () => {
    // Measured messages cost 110 + 8, the two new ones 130 + 8.
    const budget = 2 * (130 + OVERHEAD) + 5 * (110 + OVERHEAD);
    expect(excludedFrom(measured(promptOf(5, 1)), budget)).toBe(0);
    expect(excludedFrom(measured(promptOf(5, 1)), budget - 1)).toBe(2);
    // Without the reported figure, the same conversation does not fit.
    expect(excludedFrom(conversation(7), budget)).toBe(2);
  });

  it('counts more tokens when the server reported more than the estimate', () => {
    // Ratio of 2, plus the margin: every message costs 220 + 8, the new ones too.
    const budget = 7 * (220 + OVERHEAD);
    expect(excludedFrom(measured(promptOf(5, 2)), budget)).toBe(0);
    expect(excludedFrom(measured(promptOf(5, 2)), budget - 1)).toBe(2);
  });

  it('compares the figure with what had been sent, once the history was truncated', () => {
    // The prompt held the messages 2 to 4 only. Compared with all five, the ratio would be 1.2.
    const history = measured(promptOf(3, 2), { excluded: 2 });
    expect(excludedFrom(history, 5 * (220 + OVERHEAD))).toBe(2);
    expect(excludedFrom(history, 5 * (220 + OVERHEAD) - 1)).toBe(4);
  });

  it('includes the system prompt in the comparison', () => {
    const history = measured(promptOf(6, 2));
    const window = { ...windowOf(8 * (220 + OVERHEAD)), systemPrompt: 'x'.repeat(400) };
    expect(fitHistory(history, window).excludedMessages).toBe(0);
    const smaller = { ...window, contextTokens: window.contextTokens - 1 };
    expect(fitHistory(history, smaller).excludedMessages).toBe(2);
  });

  it('never goes below the plain estimate', () => {
    const budget = 2 * (130 + OVERHEAD) + 5 * (110 + OVERHEAD);
    expect(excludedFrom(measured(7), budget)).toBe(0);
    expect(excludedFrom(measured(7), budget - 1)).toBe(2);
  });

  it.each([
    ['is an estimate', measured(promptOf(5, 3), { estimated: true })],
    ['is about an unknown prompt', measured(promptOf(5, 3), { excluded: null })],
    ['filled the context window', measured(1_000_000)],
  ])('ignores a figure that %s', (_, history) => {
    expect(excludedFrom(history, 7 * MESSAGE_COST)).toBe(0);
    expect(excludedFrom(history, 7 * MESSAGE_COST - 1)).toBe(2);
  });

  it('uses an earlier figure when the last answer has none', () => {
    const history = measured(promptOf(5, 2));
    history.push(
      { role: 'assistant', content: text(7), promptTokens: 1, tokensEstimated: true },
      { role: 'user', content: text(8) },
    );
    expect(excludedFrom(history, 9 * (220 + OVERHEAD))).toBe(0);
    expect(excludedFrom(history, 9 * (220 + OVERHEAD) - 1)).toBe(2);
  });

  it('sends the messages without the figures', () => {
    const { messages } = fitHistory(measured(500), windowOf(10_000));
    expect(messages[5]).toEqual({ role: 'assistant', content: text(5) });
  });
});
