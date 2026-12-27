import type { LlmMessage } from './llm.types.js';
import { estimateTokens } from './token-estimator.js';

/** Share of the context window kept free for the answer when no reserve is configured. */
const DEFAULT_RESERVE_SHARE = 1 / 4;

/**
 * Applied to the estimate of 4 characters per token, which is low for French and for code: it
 * brings it to about 3 characters per token.
 */
export const ESTIMATE_MARGIN = 1.3;

/** What the chat template of the model adds around each message (role, separators), in tokens. */
export const MESSAGE_OVERHEAD_TOKENS = 8;

/** The room there is for a conversation. */
export interface ContextWindow {
  /** Size of the context window, prompt and answer together. */
  contextTokens: number;
  /** Part of it kept free for the answer. */
  answerReserveTokens: number;
  /** Sent first in every call, so it takes its part of the window. */
  systemPrompt?: string | undefined;
}

/** What is sent to the model, and what is left out. */
export interface FittedHistory {
  messages: LlmMessage[];
  /** Number of messages left out, from the start of the conversation. */
  excludedMessages: number;
  /** Tokens these messages would take, estimated. */
  excludedTokens: number;
}

/** The last message does not fit in the context window, even alone. */
export class MessageExceedsContextError extends Error {
  constructor(messageTokens: number, budget: number) {
    super(
      `The last message takes about ${String(messageTokens)} tokens, for ${String(budget)} available`,
    );
    this.name = 'MessageExceedsContextError';
  }
}

export function resolveAnswerReserve(contextTokens: number, configured?: number): number {
  return configured ?? Math.floor(contextTokens * DEFAULT_RESERVE_SHARE);
}

function messageTokens(content: string, factor: number): number {
  return Math.ceil(estimateTokens(content) * factor) + MESSAGE_OVERHEAD_TOKENS;
}

/** Tokens left for the conversation once the answer and the system prompt have their room. */
export function historyBudget(window: ContextWindow, factor = ESTIMATE_MARGIN): number {
  const { contextTokens, answerReserveTokens, systemPrompt } = window;
  const systemTokens = systemPrompt ? messageTokens(systemPrompt, factor) : 0;
  return contextTokens - answerReserveTokens - systemTokens;
}

/**
 * Keeps the most recent messages that fit in the context window. `history` is the whole
 * conversation, oldest first, ending with the message to answer, which is always kept: throws
 * `MessageExceedsContextError` when it does not fit alone.
 *
 * The messages kept are contiguous (nothing older than the first one that does not fit), and a
 * truncated history never starts with an answer: some chat templates require a user message
 * first, and an answer without its question is of little use.
 */
export function fitHistory(history: readonly LlmMessage[], window: ContextWindow): FittedHistory {
  const costs = history.map(({ content }) => messageTokens(content, ESTIMATE_MARGIN));
  const budget = historyBudget(window);

  const lastCost = costs.at(-1) ?? 0;
  if (lastCost > budget) throw new MessageExceedsContextError(lastCost, budget);

  let first = history.length;
  let used = 0;
  for (const [index, cost] of [...costs.entries()].reverse()) {
    if (used + cost > budget) break;
    used += cost;
    first = index;
  }
  if (first > 0) {
    while (history[first]?.role === 'assistant') first += 1;
  }

  return {
    messages: history.slice(first).map(({ role, content }) => ({ role, content })),
    excludedMessages: first,
    excludedTokens: costs.slice(0, first).reduce((total, cost) => total + cost, 0),
  };
}
