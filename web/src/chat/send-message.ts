import { z } from 'zod';

import { parseRetryAfter } from '@/auth/rate-limit';
import { api } from '@/api/client';

/** Why a message could not be sent (before any event was received). */
export type SendFailure =
  | 'busy'
  | 'user-busy'
  | 'invalid'
  | 'exceeds-context'
  | 'not-found'
  | 'rate-limited'
  | 'unreachable'
  | 'server';

export class SendMessageError extends Error {
  readonly retryAfterSeconds: number | undefined;

  constructor(
    readonly reason: SendFailure,
    options?: ErrorOptions & {
      /** For `rate-limited`: seconds to wait, from `Retry-After` (`undefined` when unusable). */
      retryAfterSeconds?: number | undefined;
    },
  ) {
    super(`Message not sent: ${reason}`, options);
    this.name = 'SendMessageError';
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

const FAILURE_BY_STATUS: Partial<Record<number, SendFailure>> = {
  404: 'not-found',
};

const errorBodySchema = z.object({ code: z.string() });

/** The `code` of a JSON error, when it has one. */
function errorCode(body: unknown): string | undefined {
  return errorBodySchema.safeParse(body).data?.code;
}

/**
 * The 409 says which lock refused in its `code` (see `CHAT_BUSY_CODES` in the API): an answer
 * in this conversation, or in another one of the user. Without a usable code, assume the former.
 */
function describeConflict(body: unknown): SendFailure {
  return errorCode(body) === 'USER_BUSY' ? 'user-busy' : 'busy';
}

/** The 400 has a `code` when the message is valid but too long for the model. */
function describeBadRequest(body: unknown): SendFailure {
  return errorCode(body) === 'MESSAGE_EXCEEDS_CONTEXT' ? 'exceeds-context' : 'invalid';
}

/**
 * Posts a user message and returns the Server-Sent Events body of the answer. Throws a
 * SendMessageError when the API refuses the message, or the abort reason when `signal` fires.
 */
export async function openChatStream(
  conversationId: string,
  content: string,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
  let result;
  try {
    result = await api.POST('/api/conversations/{id}/messages', {
      params: { path: { id: conversationId } },
      body: { content },
      parseAs: 'stream',
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new SendMessageError('unreachable', { cause: error });
  }

  const { data, error, response } = result;
  if (response.ok && data) return data;
  if (response.status === 429) {
    throw new SendMessageError('rate-limited', {
      retryAfterSeconds: parseRetryAfter(response.headers.get('Retry-After')),
    });
  }
  if (response.status === 400) throw new SendMessageError(describeBadRequest(error));
  if (response.status === 409) throw new SendMessageError(describeConflict(error));
  throw new SendMessageError(FAILURE_BY_STATUS[response.status] ?? 'server');
}
