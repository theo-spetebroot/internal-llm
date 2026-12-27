import { act, screen, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderApp } from '@/test/render';
import { backend, server } from '@/test/server';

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

const composer = () => screen.getByRole('textbox', { name: 'Message' });
const questions = () =>
  screen.queryAllByRole('article', { name: 'Votre message' }).map((article) => article.textContent);
const answers = () => screen.queryAllByRole('article', { name: 'Réponse du modèle' });

/** Counts the conversations read from the API, and holds each one back until `gate` opens. */
function watchReads(gate?: Promise<void>) {
  const reads = { started: 0, answered: 0 };
  server.use(
    http.get('/api/conversations/:id', async ({ params }) => {
      reads.started += 1;
      // Read first, then held: the answer is what the API knew when it was asked.
      const body = structuredClone(backend.findConversation(String(params['id'])));
      await gate;
      reads.answered += 1;
      return HttpResponse.json(body);
    }),
  );
  return reads;
}

async function startFromHome(text: string) {
  const view = renderApp('/');
  await screen.findByRole('heading', { name: 'Bonjour, Théo.' });
  await view.user.type(composer(), `${text}{Enter}`);
  return view;
}

async function answerIsSaved(count = 1) {
  await waitFor(() => {
    expect(answers()).toHaveLength(count);
    expect(answers().at(-1)).toHaveTextContent(/Réponse · \d{2}:\d{2}/);
  });
}

// Issue 128: the page loads the new conversation from the API while its first message is being
// answered, so the message comes from both.
describe('a conversation loaded again during an exchange', () => {
  it('shows the first message of a new conversation once', async () => {
    const hold = deferred();
    backend.chat = { hold: hold.promise };
    const reads = watchReads();
    await startFromHome('Mon premier message');

    await waitFor(() => {
      expect(answers()).toHaveLength(1);
      expect(answers()[0]).toHaveTextContent('Réponse');
      expect(reads.answered).toBeGreaterThan(0);
    });
    expect(questions()).toEqual(['Mon premier message']);

    hold.resolve();
    await answerIsSaved();
    expect(questions()).toEqual(['Mon premier message']);
  });

  it('shows it once when the message is saved but its answer has not started', async () => {
    const accepted = deferred();
    const read = deferred();
    server.use(
      http.post('/api/conversations/:id/messages', async ({ params }) => {
        backend.findConversation(String(params['id']))?.messages.push({
          id: 'saved-question',
          role: 'user',
          content: 'Mon premier message',
          interrupted: false,
          promptTokens: null,
          completionTokens: null,
          tokensEstimated: null,
          excludedMessages: 0,
          createdAt: new Date().toISOString(),
        });
        read.resolve();
        await accepted.promise;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    let answered = false;
    server.use(
      http.get('/api/conversations/:id', async ({ params }) => {
        await read.promise;
        answered = true;
        return HttpResponse.json(backend.findConversation(String(params['id'])));
      }),
    );
    await startFromHome('Mon premier message');

    await waitFor(() => {
      expect(answered).toBe(true);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(questions()).toEqual(['Mon premier message']);
    accepted.resolve();
  });

  it('keeps the exchange when an older reading arrives after its end', async () => {
    const gate = deferred();
    const reads = watchReads(gate.promise);
    await startFromHome('Mon premier message');
    await answerIsSaved();
    expect(reads.started).toBeGreaterThan(0);

    gate.resolve();

    await waitFor(() => {
      expect(reads.answered).toBe(reads.started);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(questions()).toEqual(['Mon premier message']);
    expect(answers()).toHaveLength(1);
  });

  it.each([
    ['fails', { error: { code: 'LLM_ERROR', partial: 'Il était' } }],
    ['is complete', {}],
  ] as const)('shows each message once when the answer %s after coming back', async (_, script) => {
    const hold = deferred();
    backend.chat = { ...script, hold: hold.promise };
    const conversation = backend.addConversation({
      title: 'Ancienne',
      messages: [
        { role: 'user', content: 'Question 1' },
        { role: 'assistant', content: 'Réponse 1' },
      ],
    });
    const { user, router } = renderApp(`/c/${conversation.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Ancienne' });
    await user.type(composer(), 'Question 2{Enter}');
    await screen.findByText('En train d’écrire…');

    await act(() => router.navigate('/'));
    await screen.findByRole('heading', { name: 'Bonjour, Théo.' });
    const reads = watchReads();
    await act(() => router.navigate(`/c/${conversation.id}`));
    await waitFor(() => {
      expect(reads.answered).toBeGreaterThan(0);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(questions()).toEqual(['Question 1', 'Question 2']);

    hold.resolve();
    await answerIsSaved(2);
    expect(questions()).toEqual(['Question 1', 'Question 2']);
  });

  it('shows the message once when the answer is stopped', async () => {
    const hold = deferred();
    backend.chat = { hold: hold.promise };
    const reads = watchReads();
    const { user } = await startFromHome('Mon premier message');
    await waitFor(() => {
      expect(answers()[0]).toHaveTextContent('Réponse');
      expect(reads.answered).toBeGreaterThan(0);
    });

    await user.click(screen.getByRole('button', { name: 'Arrêter la réponse' }));

    await screen.findByText('Réponse interrompue');
    expect(questions()).toEqual(['Mon premier message']);
    expect(answers()).toHaveLength(1);
    hold.resolve();
  });
});
