import { Square } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useState } from 'react';

import { cn } from '@/lib/utils';
import { LazyMarkdown } from '@/markdown/LazyMarkdown';

import type { Message } from './conversations-api';
import { formatMessageTime } from './format-time';

/** A user message: a "slip" of raised paper, on the right. */
export function UserMessage({ content }: { content: string }) {
  return (
    <article aria-label="Votre message" className="flex justify-end">
      <div className="max-w-[85%] rounded-[14px_14px_4px_14px] border border-rule bg-raised px-4 py-3 leading-normal whitespace-pre-wrap md:max-w-[78%] md:px-[18px] md:py-3.5">
        {content}
      </div>
    </article>
  );
}

/**
 * How long the answer may stay empty before the user is told why it takes time. The model server
 * serves one request at a time and may have to load its model first: the first token can take
 * over a minute, and the API cannot tell how far in its queue the request is.
 */
export const WAITING_NOTICE_DELAY_MS = 5_000;

/** True once `active` has been true for `delayMs` without a break. */
function useActiveFor(active: boolean, delayMs: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(() => {
      setElapsed(true);
    }, delayMs);
    return () => {
      clearTimeout(timer);
      setElapsed(false);
    };
  }, [active, delayMs]);
  return active && elapsed;
}

interface AssistantMessageProps {
  content: string;
  /** Saved answers show their time; one being written shows "En train d'écrire…". */
  createdAt?: string;
  streaming?: boolean;
  interrupted?: boolean;
  /** Shown under the answer (e.g. the stop button while streaming). */
  footer?: ReactNode;
}

/** An answer of the model: unboxed prose under a small "Réponse · time" line. */
export function AssistantMessage({
  content,
  createdAt,
  streaming = false,
  interrupted = false,
  footer,
}: AssistantMessageProps) {
  const waiting = content === '' && streaming;
  const slow = useActiveFor(waiting, WAITING_NOTICE_DELAY_MS);
  return (
    <article aria-label="Réponse du modèle" aria-busy={streaming || undefined}>
      <p
        className={cn(
          'mb-3 flex items-center gap-2 text-[11px] font-semibold tracking-[0.08em] uppercase',
          streaming ? 'text-accent' : 'text-ink-3',
        )}
      >
        <span aria-hidden="true" className="h-px w-3.5 bg-accent" />
        {streaming || !createdAt ? (
          'En train d’écrire…'
        ) : (
          <>
            Réponse · <time dateTime={createdAt}>{formatMessageTime(createdAt)}</time>
          </>
        )}
      </p>
      <div
        className={cn(
          'font-serif text-[17.5px] leading-relaxed md:text-[19px]',
          streaming && 'is-streaming',
        )}
      >
        {waiting ? (
          <>
            <span className="typing-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            {slow && (
              <p role="status" className="mt-3 font-sans text-sm text-ink-3 italic">
                Le modèle démarre ou traite d’autres demandes…
              </p>
            )}
          </>
        ) : (
          <LazyMarkdown>{content}</LazyMarkdown>
        )}
      </div>
      {interrupted && <InterruptedMarker />}
      {footer}
    </article>
  );
}

export function InterruptedMarker() {
  return (
    <p className="mt-3 inline-flex items-center gap-2 rounded-lg border border-dashed border-rule px-2.5 py-1.5 text-[13px] text-ink-2">
      <Square className="size-3.5 fill-current" strokeWidth={0} aria-hidden="true" />
      Réponse interrompue
    </p>
  );
}

/** Between the last message the model no longer receives and the first one it does. */
function ContextMarker() {
  return (
    <p className="flex items-center gap-3 text-center text-xs text-ink-3">
      <span aria-hidden="true" className="h-px flex-1 bg-rule" />
      <span className="max-w-[75%]">Les messages au-dessus ne sont plus envoyés au modèle</span>
      <span aria-hidden="true" className="h-px flex-1 bg-rule" />
    </p>
  );
}

interface MessageThreadProps {
  messages: Message[];
  /** Number of messages, from the first one, that are no longer sent to the model. */
  excluded: number;
}

/** The saved messages of a conversation, oldest first. System messages are not shown. */
export function MessageThread({ messages, excluded }: MessageThreadProps) {
  return (
    <>
      {messages.map((message, index) => (
        <Fragment key={message.id}>
          {message.role === 'user' && <UserMessage content={message.content} />}
          {message.role === 'assistant' && (
            <AssistantMessage
              content={message.content}
              createdAt={message.createdAt}
              interrupted={message.interrupted}
            />
          )}
          {index + 1 === excluded && <ContextMarker />}
        </Fragment>
      ))}
    </>
  );
}
