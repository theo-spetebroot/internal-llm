/** The key of the home page, whose message starts a new conversation. */
export const NEW_CONVERSATION_DRAFT = 'new';

/**
 * The texts typed and not sent, one per conversation. In memory only: they are private, and must
 * not outlive the session. Unlike the chat store, changes are notified at once, as a text field
 * needs.
 */
export class DraftStore {
  private readonly drafts = new Map<string, string>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get(key: string): string {
    return this.drafts.get(key) ?? '';
  }

  set(key: string, text: string): void {
    if (text === this.get(key)) return;
    if (text === '') this.drafts.delete(key);
    else this.drafts.set(key, text);
    for (const listener of this.listeners) listener();
  }

  clear(key: string): void {
    this.set(key, '');
  }

  /** Puts back a text that could not be sent, unless something else was typed since. */
  restore(key: string, text: string): void {
    if (this.get(key) === '') this.set(key, text);
  }
}
