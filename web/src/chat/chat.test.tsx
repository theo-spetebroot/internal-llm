import { act, screen, waitFor, within } from '@testing-library/react';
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

function composer() {
  return screen.getByRole('textbox', { name: 'Message' });
}

async function openConversation(title = 'Buffering SSE') {
  const conversation = backend.addConversation({
    title,
    messages: [
      { role: 'user', content: 'Premier message' },
      { role: 'assistant', content: 'Première réponse' },
    ],
  });
  const view = renderApp(`/c/${conversation.id}`);
  await screen.findByRole('heading', { level: 1, name: title });
  return { ...view, conversation };
}

describe('sending a message', () => {
  it('shows the message at once and streams the answer', async () => {
    const hold = deferred();
    backend.chat = { answer: 'Gardez le timeout, il protège le flux.', hold: hold.promise };
    const { user } = await openConversation();

    await user.type(composer(), 'Et le timeout ?{Enter}');

    expect(composer()).toHaveValue('');
    const userMessages = await screen.findAllByRole('article', { name: 'Votre message' });
    expect(userMessages.at(-1)).toHaveTextContent('Et le timeout ?');

    const streaming = (await screen.findByText('En train d’écrire…')).closest('article');
    expect(streaming).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => {
      expect(streaming).toHaveTextContent('Gardez');
    });
    expect(screen.getByRole('button', { name: 'Arrêter la réponse' })).toBeInTheDocument();

    hold.resolve();

    // The second answer is saved once it shows its time instead of "En train d'écrire…".
    await waitFor(() => {
      expect(screen.getAllByRole('article', { name: 'Réponse du modèle' })[1]).toHaveTextContent(
        /Réponse · \d{2}:\d{2}/,
      );
    });
    expect(screen.queryByText('En train d’écrire…')).not.toBeInTheDocument();
    const answers = screen.getAllByRole('article', { name: 'Réponse du modèle' });
    expect(answers).toHaveLength(2);
    expect(answers[1]).toHaveTextContent('Gardez le timeout, il protège le flux.');
    expect(answers[1]).toHaveTextContent(/Réponse · \d{2}:\d{2}/);
    // Each message is shown once, from the cache, after the exchange.
    expect(screen.getAllByRole('article', { name: 'Votre message' })).toHaveLength(2);
  });

  it('moves the conversation to the top of the list', async () => {
    backend.addConversation({ title: 'Plus récente', lastMessageAt: new Date().toISOString() });
    const { user } = await openConversation('Plus ancienne');
    const nav = screen.getByRole('navigation', { name: 'Conversations' });
    await within(nav).findByRole('link', { name: 'Plus récente' });

    await user.type(composer(), 'Relance{Enter}');

    await waitFor(() => {
      expect(
        within(nav)
          .getAllByRole('link')
          .map((link) => link.textContent),
      ).toEqual(['Plus ancienne', 'Plus récente']);
    });
  });

  it('starts a new conversation from the home page, titled from the first message', async () => {
    const { user, router } = renderApp('/');
    await screen.findByRole('heading', { name: 'Bonjour, Théo.' });

    await user.type(composer(), 'Comment configurer nginx pour du SSE ?{Enter}');

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Comment configurer nginx pour du SSE ?',
      }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toMatch(/^\/c\/conversation-\d+$/);
    // Wait for the saved answer (with its time), not the one being written.
    await waitFor(() => {
      expect(screen.getByRole('article', { name: 'Réponse du modèle' })).toHaveTextContent(
        /Réponse · \d{2}:\d{2}/,
      );
    });
    expect(screen.getByRole('article', { name: 'Réponse du modèle' })).toHaveTextContent(
      'Réponse à : Comment configurer nginx pour du SSE ?',
    );
    const nav = screen.getByRole('navigation', { name: 'Conversations' });
    expect(
      within(nav).getByRole('link', { name: 'Comment configurer nginx pour du SSE ?' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the draft when the conversation cannot be created', async () => {
    server.use(http.post('/api/conversations', () => new HttpResponse(null, { status: 500 })));
    const { user, router } = renderApp('/');
    await screen.findByRole('heading', { name: 'Bonjour, Théo.' });

    await user.type(composer(), 'Bonjour{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('n’a pas pu être créée');
    expect(composer()).toHaveValue('Bonjour');
    expect(router.state.location.pathname).toBe('/');
  });

  it.each([
    [
      'too long for the model',
      () => HttpResponse.json({ code: 'MESSAGE_EXCEEDS_CONTEXT' }, { status: 400 }),
      'Ce message est trop long pour le modèle.',
    ],
    [
      'over the rate limit',
      () => new HttpResponse(null, { status: 429 }),
      'Vous envoyez trop de messages.',
    ],
    [
      'sent during another answer',
      () => HttpResponse.json({ code: 'USER_BUSY' }, { status: 409 }),
      'dans une autre de vos conversations',
    ],
    [
      'met with a server error',
      () => new HttpResponse(null, { status: 500 }),
      'Le serveur a rencontré une erreur.',
    ],
    ['cut by the network', () => HttpResponse.error(), 'Le serveur est injoignable.'],
  ])('keeps the first message of a new conversation when it is %s', async (_, refuse, reason) => {
    server.use(http.post('/api/conversations/:id/messages', refuse));
    const { user, router } = renderApp('/');
    await screen.findByRole('heading', { name: 'Bonjour, Théo.' });

    await user.type(composer(), 'Mon premier message{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(reason);
    expect(router.state.location.pathname).toMatch(/^\/c\/conversation-\d+$/);
    expect(composer()).toHaveValue('Mon premier message');

    // It can be sent again as it is.
    server.resetHandlers();
    await user.type(composer(), '{Enter}');
    await waitFor(() => {
      expect(screen.getByRole('article', { name: 'Réponse du modèle' })).toHaveTextContent(
        /Réponse · \d{2}:\d{2}.*Réponse à : Mon premier message/,
      );
    });
    expect(composer()).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('gives the draft back when the refusal arrives while another page is open', async () => {
    const hold = deferred();
    const { user, router, conversation } = await openConversation();
    server.use(
      http.post('/api/conversations/:id/messages', async () => {
        await hold.promise;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    await user.type(composer(), 'Mon message{Enter}');
    await act(() => router.navigate('/'));
    await screen.findByRole('heading', { name: 'Bonjour, Théo.' });

    hold.resolve();
    await act(() => router.navigate(`/c/${conversation.id}`));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Le serveur a rencontré une erreur.',
    );
    expect(composer()).toHaveValue('Mon message');
  });

  it('goes to the next line with Shift+Enter and never sends an empty message', async () => {
    const { user } = await openConversation();

    await user.type(composer(), 'ligne 1{Shift>}{Enter}{/Shift}ligne 2');
    expect(composer()).toHaveValue('ligne 1\nligne 2');

    await user.clear(composer());
    await user.type(composer(), '   {Enter}');
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
    expect(backend.sendRequests).toBe(0);
  });

  it.each([
    ['LLM_UNAVAILABLE', 'Le serveur du modèle est injoignable.'],
    ['LLM_TIMEOUT', 'Le modèle a mis trop de temps à répondre.'],
    ['LLM_MODEL_NOT_FOUND', 'Le modèle demandé n’existe pas sur le serveur.'],
    ['LLM_ERROR', 'Le modèle a renvoyé une erreur.'],
    ['INTERNAL', 'Une erreur inattendue est survenue.'],
  ] as const)(
    'shows a specific message and keeps the partial answer on %s',
    async (code, message) => {
      backend.chat = { error: { code, partial: 'Il était une fois' } };
      const { user } = await openConversation();

      await user.type(composer(), 'Une histoire{Enter}');

      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      await waitFor(() => {
        expect(
          screen.getAllByRole('article', { name: 'Réponse du modèle' }).at(-1),
        ).toHaveTextContent('Réponse interrompue');
      });
      expect(
        screen.getAllByRole('article', { name: 'Réponse du modèle' }).at(-1),
      ).toHaveTextContent('Il était une fois');
    },
  );

  it('shows the partial answer and the reason when the model fails', async () => {
    backend.chat = { error: { code: 'LLM_TIMEOUT', partial: 'Il était une fois' } };
    const { user } = await openConversation();

    await user.type(composer(), 'Une histoire{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Le modèle a mis trop de temps à répondre.',
    );
    const answers = screen.getAllByRole('article', { name: 'Réponse du modèle' });
    expect(answers.at(-1)).toHaveTextContent('Il était une fois');
    expect(answers.at(-1)).toHaveTextContent('Réponse interrompue');
    expect(screen.getAllByRole('article', { name: 'Votre message' }).at(-1)).toHaveTextContent(
      'Une histoire',
    );
  });

  it.each([
    [
      { code: 'CONVERSATION_BUSY' },
      'Une réponse est déjà en cours de génération dans cette conversation.',
    ],
    [
      { code: 'SOMETHING_ELSE' },
      'Une réponse est déjà en cours de génération dans cette conversation.',
    ],
    [{}, 'Une réponse est déjà en cours de génération dans cette conversation.'],
    [
      { code: 'USER_BUSY' },
      'Une réponse est déjà en cours de génération dans une autre de vos conversations.',
    ],
  ])('gives the draft back when the API answers 409 with %j', async (body, message) => {
    const { user, conversation } = await openConversation();
    server.use(
      http.post(`/api/conversations/${conversation.id}/messages`, () =>
        HttpResponse.json({ statusCode: 409, ...body }, { status: 409 }),
      ),
    );

    await user.type(composer(), 'Mon message{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(composer()).toHaveValue('Mon message');
    expect(screen.getAllByRole('article', { name: 'Votre message' })).toHaveLength(1);
  });

  it.each([
    [
      { code: 'MESSAGE_EXCEEDS_CONTEXT' },
      'Ce message est trop long pour le modèle. Raccourcissez-le ou envoyez-le en plusieurs fois.',
    ],
    [{}, 'Ce message est vide ou trop long.'],
  ])('gives the draft back when the API answers 400 with %j', async (body, message) => {
    const { user, conversation } = await openConversation();
    server.use(
      http.post(`/api/conversations/${conversation.id}/messages`, () =>
        HttpResponse.json({ statusCode: 400, ...body }, { status: 400 }),
      ),
    );

    await user.type(composer(), 'Mon message{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(composer()).toHaveValue('Mon message');
    expect(screen.getAllByRole('article', { name: 'Votre message' })).toHaveLength(1);
  });

  it('gives the draft back when the 409 has no JSON body at all', async () => {
    const { user, conversation } = await openConversation();
    server.use(
      http.post(
        `/api/conversations/${conversation.id}/messages`,
        () => new HttpResponse(null, { status: 409 }),
      ),
    );

    await user.type(composer(), 'Mon message{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Une réponse est déjà en cours de génération dans cette conversation.',
    );
    expect(composer()).toHaveValue('Mon message');
  });

  it.each([
    [400, 'Ce message est vide ou trop long.'],
    [500, 'Le serveur a rencontré une erreur.'],
  ])('gives the draft back when the API answers %i', async (status, message) => {
    const { user, conversation } = await openConversation();
    server.use(
      http.post(`/api/conversations/${conversation.id}/messages`, () =>
        HttpResponse.json({ statusCode: status }, { status }),
      ),
    );

    await user.type(composer(), 'Mon message{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(composer()).toHaveValue('Mon message');
    expect(screen.getAllByRole('article', { name: 'Votre message' })).toHaveLength(1);
  });

  describe('when the API answers 429 because too many messages were sent', () => {
    /** The refusal of the API, with the given `Retry-After` header (none when `undefined`). */
    function refuseWith(conversationId: string, retryAfter?: string) {
      server.use(
        http.post(`/api/conversations/${conversationId}/messages`, () =>
          HttpResponse.json(
            { statusCode: 429, message: 'Too many messages' },
            { status: 429, headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter } },
          ),
        ),
      );
    }

    it.each([
      ['45', '45 secondes'],
      ['1', '1 seconde'],
      ['90', '1 min 30 s'],
    ])(
      'tells how long to wait, and gives the draft back (Retry-After: %s)',
      async (header, wait) => {
        const { user, conversation } = await openConversation();
        refuseWith(conversation.id, header);

        await user.type(composer(), 'Mon message{Enter}');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(`Vous envoyez trop de messages. Réessayez dans ${wait}.`);
        expect(alert).toHaveTextContent('Votre message n’a pas été envoyé.');
        expect(composer()).toHaveValue('Mon message');
        expect(screen.getAllByRole('article', { name: 'Votre message' })).toHaveLength(1);
      },
    );

    it.each([
      ['is missing', undefined],
      ['is not a number of seconds', 'Wed, 21 Oct 2026 07:28:00 GMT'],
      ['is zero', '0'],
    ])('falls back to a message without a duration when Retry-After %s', async (_label, header) => {
      const { user, conversation } = await openConversation();
      refuseWith(conversation.id, header);

      await user.type(composer(), 'Mon message{Enter}');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Vous envoyez trop de messages. Réessayez dans un instant.',
      );
      expect(composer()).toHaveValue('Mon message');
    });

    it('lets the user send the same message once the limit is lifted', async () => {
      const { user, conversation } = await openConversation();
      refuseWith(conversation.id, '30');
      await user.type(composer(), 'Mon message{Enter}');
      await screen.findByRole('alert');

      server.resetHandlers();
      backend.chat = { answer: 'Réponse enfin.' };
      await user.click(screen.getByRole('button', { name: 'Envoyer' }));

      // The answer is saved once it shows its time instead of "En train d'écrire…".
      await waitFor(() => {
        expect(screen.getAllByRole('article', { name: 'Réponse du modèle' })[1]).toHaveTextContent(
          /Réponse · \d{2}:\d{2}/,
        );
      });
      const answers = screen.getAllByRole('article', { name: 'Réponse du modèle' });
      expect(answers).toHaveLength(2);
      expect(answers[1]).toHaveTextContent('Réponse enfin.');
      const messages = screen.getAllByRole('article', { name: 'Votre message' });
      expect(messages).toHaveLength(2);
      expect(messages[1]).toHaveTextContent('Mon message');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(composer()).toHaveValue('');
    });
  });

  it('gives the draft back when the server is unreachable', async () => {
    const { user, conversation } = await openConversation();
    server.use(
      http.post(`/api/conversations/${conversation.id}/messages`, () => HttpResponse.error()),
    );

    await user.type(composer(), 'Mon message{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('Le serveur est injoignable.');
    expect(composer()).toHaveValue('Mon message');
  });

  it('reloads the conversation when the stream breaks the contract', async () => {
    const { user, conversation } = await openConversation();
    backend.chat = { raw: ['event: start\ndata: {"type":"start"}\n\n'] };
    // What the API saved, unknown to the client until it reloads.
    conversation.messages.push({
      id: 'saved',
      role: 'user',
      content: 'Enregistré côté serveur',
      interrupted: false,
      promptTokens: null,
      completionTokens: null,
      tokensEstimated: null,
      excludedMessages: null,
      createdAt: new Date().toISOString(),
    });

    await user.type(composer(), 'Mon message{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('La réponse a été interrompue.');
    expect(await screen.findByText('Enregistré côté serveur')).toBeInTheDocument();
  });
});
