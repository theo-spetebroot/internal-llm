import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { forceGarbageCollection } from '@/test/gc';
import { renderApp } from '@/test/render';
import { backend } from '@/test/server';

beforeEach(() => {
  backend.loggedIn = true;
});

/** Stops an answer after its first word and checks that it is kept as an interrupted answer. */
async function stopAfterFirstWord({ collectGarbage }: { collectGarbage: boolean }) {
  let release: () => void = () => undefined;
  backend.chat = {
    answer: 'Il était une fois un très long conte.',
    hold: new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  const conversation = backend.addConversation({ title: 'Conte' });
  const { user } = renderApp(`/c/${conversation.id}`);
  await screen.findByRole('heading', { level: 1, name: 'Conte' });

  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Raconte{Enter}');
  const streaming = (await screen.findByText('En train d’écrire…')).closest('article');
  await waitFor(() => {
    expect(streaming).toHaveTextContent('Il');
  });
  if (collectGarbage) await forceGarbageCollection();

  await user.click(screen.getByRole('button', { name: 'Arrêter la réponse' }));

  const answer = (await screen.findByText('Réponse interrompue')).closest('article');
  expect(screen.queryByText('En train d’écrire…')).not.toBeInTheDocument();
  expect(answer).toHaveTextContent('Il');
  expect(answer).not.toHaveTextContent('conte');
  expect(screen.getByRole('article', { name: 'Votre message' })).toHaveTextContent('Raconte');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  release();

  // Ready for the next message.
  expect(screen.getByRole('button', { name: 'Envoyer' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Arrêter la réponse' })).not.toBeInTheDocument();
}

describe('stopping an answer', () => {
  it('stops the stream and keeps the received part as an interrupted answer', async () => {
    await stopAfterFirstWord({ collectGarbage: false });
  });

  // Regression test for issue 70: a garbage collection between the first word and the click used
  // to make the abort get lost, so that the stop button did nothing (see test/setup.ts).
  it('stops it even when a garbage collection runs while it is being written', async () => {
    await stopAfterFirstWord({ collectGarbage: true });
  });

  it('only offers to stop while an answer is being written', async () => {
    const conversation = backend.addConversation({ title: 'Calme' });
    renderApp(`/c/${conversation.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Calme' });

    expect(screen.queryByRole('button', { name: 'Arrêter la réponse' })).not.toBeInTheDocument();
  });
});
