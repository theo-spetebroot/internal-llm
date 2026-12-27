import type { LlmMessage } from './llm.types.js';
import { estimateTokens } from './token-estimator.js';

/** Share of the context window kept free for the answer when no reserve is configured. */
const DEFAULT_RESERVE_SHARE = 1 / 4;

/**
 * Applied to the estimate of 4 characters per token, which is low for French and for code: it
 * brings it to about 3 characters per token.
 */
export const ESTIMATE_MARGIN = 1.3;

/** Applied to an estimate corrected with the figures the model server reported. */
export const MEASURED_MARGIN = 1.1;

/**
 * Bounds of the correction. Never below the plain estimate: a lower figure says little about the
 * next messages, or comes from a server that cut the prompt. 4 is one token per character.
 */
const MIN_CORRECTION = 1;
const MAX_CORRECTION = 4;

/**
 * Share of the context window from which a prompt is taken to have been truncated by the model
 * server.
 */
export const CONTEXT_FULL_RATIO = 0.95;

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

/** A message of the conversation, with what is known of the call it was part of. */
export interface ContextMessage extends LlmMessage {
  /** On an answer: the tokens of the prompt it was generated from. */
  promptTokens?: number | null;
  /** On an answer: false when the model server reported the figure. */
  tokensEstimated?: boolean | null;
  /**
   * On a user message: how many messages, from the start of the conversation, were left out of
   * the prompt sent to answer it. Unknown (null) on older messages.
   */
  excludedMessages?: number | null;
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
  return Math.round(estimateTokens(content) * factor) + MESSAGE_OVERHEAD_TOKENS;
}

/** Tokens left for the conversation once the answer and the system prompt have their room. */
export function historyBudget(window: ContextWindow, factor = ESTIMATE_MARGIN): number {
  const { contextTokens, answerReserveTokens, systemPrompt } = window;
  const systemTokens = systemPrompt ? messageTokens(systemPrompt, factor) : 0;
  return contextTokens - answerReserveTokens - systemTokens;
}

/** The factors to apply to the estimates, and the messages the measured one is valid for. */
interface Calibration {
  factor: number;
  /** Messages that were part of the measured prompt: from `start` to `end`, excluded. */
  start: number;
  end: number;
}

/**
 * Compares the tokens the model server reported for the last answer with the estimate of what
 * had been sent, to correct the estimates of this conversation: how many characters a token
 * holds depends on the model, the language and the content.
 *
 * Skipped: figures that are themselves estimated, prompts whose content is not known, and those
 * that filled the window (the server probably cut them, so the figure is too low).
 */
function calibrate(
  history: readonly ContextMessage[],
  { contextTokens, systemPrompt }: ContextWindow,
): Calibration | undefined {
  for (let answer = history.length - 1; answer > 0; answer -= 1) {
    const { role, promptTokens, tokensEstimated } = history[answer] ?? {};
    if (role !== 'assistant' || typeof promptTokens !== 'number' || tokensEstimated !== false) {
      continue;
    }
    if (promptTokens >= contextTokens * CONTEXT_FULL_RATIO) continue;
    // The question is right before its answer: it carries what had been left out.
    const question = history[answer - 1];
    const start = question?.role === 'user' ? question.excludedMessages : undefined;
    if (typeof start !== 'number') continue;

    const sent = history.slice(start, answer).map(({ content }) => content);
    if (systemPrompt) sent.push(systemPrompt);
    const estimate = sent.reduce((total, content) => total + estimateTokens(content), 0);
    if (estimate === 0) continue;
    const correction = (promptTokens - sent.length * MESSAGE_OVERHEAD_TOKENS) / estimate;
    const factor = Math.min(Math.max(correction, MIN_CORRECTION), MAX_CORRECTION) * MEASURED_MARGIN;
    return { factor, start, end: answer };
  }
  return undefined;
}

/**
 * Keeps the most recent messages that fit in the context window. `history` is the whole
 * conversation, oldest first, ending with the message to answer, which is always kept: throws
 * `MessageExceedsContextError` when it does not fit alone.
 *
 * The messages kept are contiguous (nothing older than the first one that does not fit), and a
 * truncated history never starts with an answer: some chat templates require a user message
 * first, and an answer without its question is of little use.
 *
 * Estimates are corrected with the last figure reported by the model server, when there is one.
 * The messages it does not cover (such as the new one, which may be code after pages of prose)
 * keep at least the margin of a plain estimate.
 */
export function fitHistory(
  history: readonly ContextMessage[],
  window: ContextWindow,
): FittedHistory {
  const calibration = calibrate(history, window);
  const measuredFactor = calibration?.factor ?? ESTIMATE_MARGIN;
  const unmeasuredFactor = Math.max(measuredFactor, ESTIMATE_MARGIN);
  const isMeasured = (index: number): boolean =>
    calibration !== undefined && index >= calibration.start && index < calibration.end;

  const costs = history.map(({ content }, index) =>
    messageTokens(content, isMeasured(index) ? measuredFactor : unmeasuredFactor),
  );
  const budget = historyBudget(window, measuredFactor);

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
