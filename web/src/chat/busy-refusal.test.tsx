import { act, screen, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderApp } from '@/test/render';
import { backend, server } from '@/test/server';

const BUSY = /Une réponse est déjà en cours de génération dans une autre/;

beforeEach(() => {
  backend.loggedIn = true;
});

const composer = () => screen.getByRole('textbox', { name: 'Message' });

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Refuses the messages of conversation `id`, as when the user has an answer in another one. */
function refuse(id: string, body: object = { code: 'USER_BUSY' }, status = 409) {
  server.use(
    http.post(`/api/conversations/${id}/messages`, () => HttpResponse.json(body, { status })),
  );
}

/** Starts an answer in conversation A, then has a message refused in conversation B. */
async function refusedDuringAnswer(refusal?: { body: object; status: number }) {
  const hold = deferred();
  backend.chat = { hold: hold.promise };
  const a = backend.addConversation({ title: 'Conversation A' });
  const b = backend.addConversation({ title: 'Conversation B' });
  refuse(b.id, refusal?.body, refusal?.status);
  const view = renderApp(`/c/${a.id}`);
  const open = async (id: string, title: string) => {
    await act(() => view.router.navigate(`/c/${id}`));
    await screen.findByRole('heading', { level: 1, name: title });
  };
  await screen.findByRole('heading', { level: 1, name: 'Conversation A' });
  await view.user.type(composer(), 'Question longue{Enter}');
  await waitFor(() => {
    expect(screen.getByRole('article', { name: 'Réponse du modèle' })).toHaveTextContent('Réponse');
  });

  await open(b.id, 'Conversation B');
  await view.user.type(composer(), 'Mon message{Enter}');
  await screen.findByRole('alert');
  return {
    ...view,
    hold,
    openA: () => open(a.id, 'Conversation A'),
    openB: () => open(b.id, 'Conversation B'),
  };
}

describe('the refusal because of an answer in another conversation', () => {
  it('goes away when the other answer is complete, and the text stays', async () => {
    const { hold } = await refusedDuringAnswer();
    expect(screen.getByRole('alert')).toHaveTextContent(BUSY);

    hold.resolve();

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(composer()).toHaveValue('Mon message');
  });

  it('goes away when the other answer is stopped, and the text is there on coming back', async () => {
    const { user, openA, openB } = await refusedDuringAnswer();

    await openA();
    await user.click(screen.getByRole('button', { name: 'Arrêter la réponse' }));
    await screen.findByText('Réponse interrompue');
    await openB();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(composer()).toHaveValue('Mon message');
  });

  it('goes away when the other answer fails', async () => {
    const { hold } = await refusedDuringAnswer();
    backend.chat.error = { code: 'LLM_ERROR' };

    hold.resolve();

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('stays while the other answer is being written, even when the text is edited', async () => {
    const { user, hold } = await refusedDuringAnswer();

    await user.type(composer(), ' modifié');

    expect(screen.getByRole('alert')).toHaveTextContent(BUSY);
    hold.resolve();
  });

  it('does not bring back a text that the user has deleted', async () => {
    const { user, hold } = await refusedDuringAnswer();
    await user.clear(composer());

    hold.resolve();

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(composer()).toHaveValue('');
  });

  it('goes away on the first edit when the other answer is not in this tab', async () => {
    const conversation = backend.addConversation({ title: 'Conversation B' });
    refuse(conversation.id);
    const { user } = renderApp(`/c/${conversation.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Conversation B' });
    await user.type(composer(), 'Mon message{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(BUSY);

    await user.type(composer(), ' !');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(composer()).toHaveValue('Mon message !');
  });

  it('is the only one to go away: other errors stay', async () => {
    const { user, hold } = await refusedDuringAnswer({
      body: { code: 'MESSAGE_EXCEEDS_CONTEXT' },
      status: 400,
    });
    hold.resolve();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await user.type(composer(), ' modifié');

    expect(screen.getByRole('alert')).toHaveTextContent('Ce message est trop long pour le modèle.');
  });
});
