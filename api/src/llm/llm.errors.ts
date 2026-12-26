export const LLM_ERROR_CODES = [
  'LLM_UNAVAILABLE',
  'LLM_TIMEOUT',
  'LLM_ABORTED',
  'LLM_MODEL_NOT_FOUND',
  'LLM_ERROR',
] as const;

export type LlmErrorCode = (typeof LLM_ERROR_CODES)[number];

const DEFAULT_MESSAGES: Record<LlmErrorCode, string> = {
  LLM_UNAVAILABLE: 'The language model server is unreachable',
  LLM_TIMEOUT: 'The language model took too long to respond',
  LLM_ABORTED: 'The generation was cancelled',
  LLM_MODEL_NOT_FOUND: 'The language model does not exist on the server',
  LLM_ERROR: 'The language model returned an error',
};

/** Every failure of the LLM layer surfaces as an `LlmError` with a stable code. */
export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    message: string = DEFAULT_MESSAGES[code],
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'LlmError';
  }
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/**
 * The timeouts of Node's `fetch` itself (300 s without response headers, or between two chunks
 * of the body). The timeouts of the API are shorter, so these only fire if one was set higher.
 */
const FETCH_TIMEOUT_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

function hasErrorCode(error: unknown, codes: ReadonlySet<string>): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    const code = (current as Error & { code?: unknown }).code;
    if (typeof code === 'string' && codes.has(code)) return true;
    current = current.cause;
  }
  return false;
}

/** True when the error (or one of its causes) is a network-level connection failure. */
export function isNetworkError(error: unknown): boolean {
  return hasErrorCode(error, NETWORK_ERROR_CODES);
}

/** True when the error (or one of its causes) is a timeout of Node's `fetch`. */
export function isFetchTimeout(error: unknown): boolean {
  return hasErrorCode(error, FETCH_TIMEOUT_CODES);
}
