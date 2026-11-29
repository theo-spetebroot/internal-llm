import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { setViewport } from '@/test/media';
import { renderApp } from '@/test/render';
import { backend } from '@/test/server';

beforeEach(() => {
  backend.loggedIn = true;
});

async function openConversation() {
  const conversation = backend.addConversation({ title: 'En cours' });
  const view = renderApp(`/c/${conversation.id}`);
  await screen.findByRole('heading', { level: 1, name: 'En cours' });
  return view;
}

describe('new conversation shortcut', () => {
  it('opens a new conversation with Alt+N and focuses the composer', async () => {
    const { user, router } = await openConversation();

    await user.keyboard('{Alt>}n{/Alt}');

    expect(await screen.findByRole('heading', { name: 'Bonjour, Théo.' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
  });

  it('works while typing in the composer, and types no character', async () => {
    const { user, router } = await openConversation();
    const composer = screen.getByRole('textbox', { name: 'Message' });
    await user.type(composer, 'brouillon');

    const notPrevented = fireEvent.keyDown(composer, { code: 'KeyN', key: 'n', altKey: true });

    expect(notPrevented).toBe(false);
    expect(await screen.findByRole('heading', { name: 'Bonjour, Théo.' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
  });

  it('starts over with an empty, focused composer when already on the home page', async () => {
    const { user } = renderApp('/');
    await screen.findByRole('heading', { name: 'Bonjour, Théo.' });
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'brouillon');
    await user.click(screen.getByRole('heading', { name: 'Bonjour, Théo.' }));

    await user.keyboard('{Alt>}n{/Alt}');

    const composer = await screen.findByRole('textbox', { name: 'Message' });
    expect(composer).toHaveValue('');
    expect(composer).toHaveFocus();
  });

  it.each([
    ['the physical key N, whatever character the layout gives it', { key: 'т' }],
    ['the physical key N with Caps Lock on', { key: 'N' }],
  ])('matches %s', async (_name, keyInit) => {
    const { router } = await openConversation();

    fireEvent.keyDown(document.body, { code: 'KeyN', altKey: true, ...keyInit });

    expect(await screen.findByRole('heading', { name: 'Bonjour, Théo.' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
  });

  it('ignores the other combinations', async () => {
    const { user, router } = await openConversation();
    const pathBefore = router.state.location.pathname;

    await user.keyboard('n');
    await user.keyboard('{Control>}n{/Control}');
    await user.keyboard('{Meta>}{Alt>}n{/Alt}{/Meta}');
    await user.keyboard('{Alt>}{Shift>}N{/Shift}{/Alt}');
    // AltGr on an AZERTY keyboard on Windows: reported as Ctrl+Alt.
    await user.keyboard('{Control>}{Alt>}n{/Alt}{/Control}');
    await user.keyboard('{Alt>}o{/Alt}');
    // The previous shortcut.
    await user.keyboard('{Control>}{Shift>}O{/Shift}{/Control}');

    expect(router.state.location.pathname).toBe(pathBefore);
  });

  it('closes the mobile drawer', async () => {
    setViewport('mobile');
    const { user } = await openConversation();
    await user.click(screen.getByRole('button', { name: 'Ouvrir la navigation' }));
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();

    await user.keyboard('{Alt>}n{/Alt}');

    expect(await screen.findByRole('heading', { name: 'Bonjour, Théo.' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('is announced on the "new conversation" controls', async () => {
    renderApp('/');
    const link = await screen.findByRole('link', { name: 'Nouvelle conversation' });

    expect(link).toHaveAttribute('aria-keyshortcuts', 'Alt+N');
    expect(link).toHaveTextContent('Alt+N');
  });
});
