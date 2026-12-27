import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderApp } from '@/test/render';
import { backend } from '@/test/server';

const MARKER = 'Les messages au-dessus ne sont plus envoyés au modèle';

beforeEach(() => {
  backend.loggedIn = true;
});

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Opens a conversation of two exchanges; `excluded` is what the last question was sent without. */
async function openConversation(excluded: number | null = 0) {
  const conversation = backend.addConversation({
    title: 'Longue',
    messages: [
      { role: 'user', content: 'Question 1', excludedMessages: 0 },
      { role: 'assistant', content: 'Réponse 1' },
      { role: 'user', content: 'Question 2', excludedMessages: excluded },
      { role: 'assistant', content: 'Réponse 2' },
    ],
  });
  const view = renderApp(`/c/${conversation.id}`);
  await screen.findByRole('heading', { level: 1, name: 'Longue' });
  return view;
}

/** The thread from top to bottom: the text of each message, and "—" for the marker. */
function thread(): string[] {
  const known = /Question \d|Réponse \d/;
  const parts = [...screen.queryAllByRole('article'), ...screen.queryAllByText(MARKER)];
  return parts
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map((part) =>
      part.textContent === MARKER ? '—' : (known.exec(part.textContent)?.[0] ?? '…'),
    );
}

async function send(user: Awaited<ReturnType<typeof openConversation>>['user'], text: string) {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`);
}

describe('the line above which messages are no longer sent to the model', () => {
  it.each([0, null])('is not shown when nothing was left out (%s)', async (excluded) => {
    await openConversation(excluded);
    expect(thread()).toEqual(['Question 1', 'Réponse 1', 'Question 2', 'Réponse 2']);
  });

  it('is between the last message left out and the first one sent, on a loaded conversation', async () => {
    await openConversation(2);
    expect(thread()).toEqual(['Question 1', 'Réponse 1', '—', 'Question 2', 'Réponse 2']);
  });

  it('shows as soon as the answer starts, and stays once it is complete', async () => {
    const hold = deferred();
    backend.chat = { answer: 'Réponse 3 complète', excludedMessages: 2, hold: hold.promise };
    const { user } = await openConversation();

    await send(user, 'Question 3');

    await screen.findByText(MARKER);
    expect(screen.getByText('En train d’écrire…')).toBeInTheDocument();
    expect(thread().slice(0, 6)).toEqual([
      'Question 1',
      'Réponse 1',
      '—',
      'Question 2',
      'Réponse 2',
      'Question 3',
    ]);

    hold.resolve();

    await waitFor(() => {
      expect(screen.queryByText('En train d’écrire…')).not.toBeInTheDocument();
    });
    expect(thread()).toEqual([
      'Question 1',
      'Réponse 1',
      '—',
      'Question 2',
      'Réponse 2',
      'Question 3',
      'Réponse 3',
    ]);
  });

  it('moves down as the conversation grows, up to the message being answered', async () => {
    const hold = deferred();
    backend.chat = { answer: 'Réponse 3 complète', excludedMessages: 4, hold: hold.promise };
    const { user } = await openConversation(2);

    await send(user, 'Question 3');

    const before = ['Question 1', 'Réponse 1', 'Question 2', 'Réponse 2', '—', 'Question 3'];
    await waitFor(() => {
      expect(thread().slice(0, 6)).toEqual(before);
    });
    hold.resolve();
    await waitFor(() => {
      expect(thread()).toEqual([...before, 'Réponse 3']);
    });
  });

  it('stays when the answer is stopped', async () => {
    const hold = deferred();
    backend.chat = { answer: 'Réponse 3 complète', excludedMessages: 2, hold: hold.promise };
    const { user } = await openConversation();
    await send(user, 'Question 3');
    await screen.findByText(MARKER);

    await user.click(screen.getByRole('button', { name: 'Arrêter la réponse' }));

    await waitFor(() => {
      expect(screen.queryByText('En train d’écrire…')).not.toBeInTheDocument();
    });
    hold.resolve();
    expect(thread().slice(0, 6)).toEqual([
      'Question 1',
      'Réponse 1',
      '—',
      'Question 2',
      'Réponse 2',
      'Question 3',
    ]);
  });
});
