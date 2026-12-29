import { act, screen, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderApp } from '@/test/render';
import { backend, server, TEST_PASSWORD, testUser } from '@/test/server';

beforeEach(() => {
  backend.loggedIn = true;
});

const composer = () => screen.getByRole('textbox', { name: 'Message' });

/** Opens the app on the first of two conversations, with functions to move between the pages. */
async function openApp() {
  const a = backend.addConversation({ title: 'Conversation A' });
  const b = backend.addConversation({ title: 'Conversation B' });
  const view = renderApp(`/c/${a.id}`);
  await screen.findByRole('heading', { level: 1, name: 'Conversation A' });
  const go = async (path: string, title: string | RegExp) => {
    await act(() => view.router.navigate(path));
    await screen.findByRole('heading', { level: 1, name: title });
  };
  return {
    ...view,
    a,
    openA: () => go(`/c/${a.id}`, 'Conversation A'),
    openB: () => go(`/c/${b.id}`, 'Conversation B'),
    openHome: () => go('/', 'Bonjour, Théo.'),
    openUsage: () => go('/usage', 'Usage'),
  };
}

describe('drafts', () => {
  it('are kept for each conversation, apart from each other', async () => {
    const { user, openA, openB } = await openApp();
    await user.type(composer(), 'Brouillon A');

    await openB();
    expect(composer()).toHaveValue('');
    await user.type(composer(), 'Brouillon B');

    await openA();
    expect(composer()).toHaveValue('Brouillon A');
    await openB();
    expect(composer()).toHaveValue('Brouillon B');
  });

  it('are kept on the home page, and while the usage page is open', async () => {
    const { user, openA, openHome, openUsage } = await openApp();
    await user.type(composer(), 'Brouillon A');
    await openHome();
    expect(composer()).toHaveValue('');
    await user.type(composer(), 'Nouvelle idée');

    await openUsage();
    await openHome();
    expect(composer()).toHaveValue('Nouvelle idée');
    await openA();
    expect(composer()).toHaveValue('Brouillon A');
  });

  it('are forgotten once sent', async () => {
    const { user, openA, openB, openHome } = await openApp();
    await user.type(composer(), 'Question A{Enter}');
    await waitFor(() => {
      expect(screen.getByRole('article', { name: 'Réponse du modèle' })).toHaveTextContent(
        /Réponse · \d{2}:\d{2}/,
      );
    });
    await openB();
    await openA();
    expect(composer()).toHaveValue('');

    await openHome();
    await user.type(composer(), 'Premier message{Enter}');
    await screen.findByRole('heading', { level: 1, name: 'Premier message' });
    expect(composer()).toHaveValue('');
    await openHome();
    expect(composer()).toHaveValue('');
  });

  it('are not overwritten by a refused message', async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { user, a, openA, openB } = await openApp();
    server.use(
      http.post(`/api/conversations/${a.id}/messages`, async () => {
        await held;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    await user.type(composer(), 'Refusé{Enter}');
    await user.type(composer(), 'La suite');
    await openB();
    answer();
    await openA();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(composer()).toHaveValue('La suite');
  });

  it('keep the cursor where it is when the middle of the text is edited', async () => {
    const { user } = await openApp();
    await user.type(composer(), 'Bonour');
    await user.type(composer(), 'j', { initialSelectionStart: 3, initialSelectionEnd: 3 });
    await user.keyboard('-');

    expect(composer()).toHaveValue('Bonj-our');
  });

  it('are continued from their end when coming back to a conversation', async () => {
    const { user, openA, openB } = await openApp();
    await user.type(composer(), 'Première ligne{Shift>}{Enter}{/Shift}Seconde');
    await openB();
    await openA();

    expect(composer()).toHaveFocus();
    await user.keyboard(' ligne');
    expect(composer()).toHaveValue('Première ligne\nSeconde ligne');
  });

  it('are continued from their end when coming back to the home page', async () => {
    const { user, openHome, openUsage } = await openApp();
    await openHome();
    await user.type(composer(), 'Nouvelle');
    await openUsage();
    await openHome();

    expect(composer()).toHaveFocus();
    await user.keyboard(' idée');
    expect(composer()).toHaveValue('Nouvelle idée');
  });

  it('are gone after signing out', async () => {
    const { user, openA } = await openApp();
    await user.type(composer(), 'Privé');
    await user.click(screen.getByRole('button', { name: 'Se déconnecter' }));

    await user.type(await screen.findByLabelText(/mail/i), testUser.email);
    await user.type(screen.getByLabelText('Mot de passe'), TEST_PASSWORD);
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(screen.queryByLabelText('Mot de passe')).not.toBeInTheDocument();
    });
    await openA();

    expect(composer()).toHaveValue('');
  });
});
