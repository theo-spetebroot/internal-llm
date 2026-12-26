import { Injectable } from '@nestjs/common';

/**
 * Users with an answer being generated, in any of their conversations. The model server handles
 * one request at a time: letting a user start answers in several conversations would fill its
 * queue and make everyone else wait. In memory, like `ConversationLocks`: enough for the single
 * API instance this app runs.
 */
@Injectable()
export class UserGenerationLocks {
  private readonly busy = new Set<string>();

  /** False when the user already has an answer being generated. */
  tryAcquire(userId: string): boolean {
    if (this.busy.has(userId)) return false;
    this.busy.add(userId);
    return true;
  }

  release(userId: string): void {
    this.busy.delete(userId);
  }
}
