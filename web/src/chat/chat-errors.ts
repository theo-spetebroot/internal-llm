import type { ChatErrorCode } from '@/api/chat-events';
import { formatWait } from '@/auth/rate-limit';

import type { SendFailure } from './send-message';

/** `error` event sent by the API during the answer (the user message is saved). */
export const CHAT_ERROR_MESSAGES: Record<ChatErrorCode, string> = {
  LLM_UNAVAILABLE: 'Le serveur du modèle est injoignable.',
  LLM_TIMEOUT: 'Le modèle a mis trop de temps à répondre.',
  LLM_MODEL_NOT_FOUND: 'Le modèle demandé n’existe pas sur le serveur.',
  LLM_ERROR: 'Le modèle a renvoyé une erreur.',
  INTERNAL: 'Une erreur inattendue est survenue.',
};

/** The message was refused before anything was saved. */
export const SEND_FAILURE_MESSAGES: Record<Exclude<SendFailure, 'rate-limited'>, string> = {
  busy: 'Une réponse est déjà en cours de génération dans cette conversation.',
  'user-busy':
    'Une réponse est déjà en cours de génération dans une autre de vos conversations. Attendez qu’elle se termine, ou arrêtez-la. Votre message n’a pas été envoyé.',
  invalid: 'Ce message est vide ou trop long.',
  'exceeds-context':
    'Ce message est trop long pour le modèle. Raccourcissez-le ou envoyez-le en plusieurs fois. Votre message n’a pas été envoyé.',
  'not-found': 'Cette conversation n’existe plus.',
  unreachable: 'Le serveur est injoignable. Votre message n’a pas été envoyé.',
  server: 'Le serveur a rencontré une erreur. Votre message n’a pas été envoyé.',
};

/**
 * The text shown for a refused message. For `rate-limited` it says how long to wait when the API
 * gave a usable `Retry-After`; the figure is the wait at the time of the refusal, it does not
 * count down.
 */
export function describeSendFailure(reason: SendFailure, retryAfterSeconds?: number): string {
  if (reason !== 'rate-limited') return SEND_FAILURE_MESSAGES[reason];
  const wait = retryAfterSeconds === undefined ? 'un instant' : formatWait(retryAfterSeconds);
  return `Vous envoyez trop de messages. Réessayez dans ${wait}. Votre message n’a pas été envoyé.`;
}

/** The stream broke (network, invalid event) after the message was saved. */
export const BROKEN_STREAM_MESSAGE =
  'La réponse a été interrompue. La conversation a été rechargée.';
