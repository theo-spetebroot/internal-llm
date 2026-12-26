import { act, screen, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderApp } from '@/test/render';
import { TEST_PASSWORD, server, testUser } from '@/test/server';

/** Only the clock and the interval are faked: MSW and Testing Library keep real timers. */
function useFakeClock() {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
}

/** A `429` answer, with the given `Retry-After` header (none when `undefined`). */
function tooManyAttempts(retryAfter?: string) {
  return new HttpResponse(null, {
    status: 429,
    headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter },
  });
}

function advance(seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000);
  });
}

/** Opens the login page and submits a valid form; the server answers as set up by the test. */
async function submitLogin() {
  const view = renderApp('/login');
  await screen.findByRole('heading', { name: 'Connexion' });
  await view.user.type(screen.getByLabelText('Adresse e-mail'), testUser.email);
  await view.user.type(screen.getByLabelText('Mot de passe'), TEST_PASSWORD);
  await view.user.click(screen.getByRole('button', { name: 'Se connecter' }));
  return view;
}

const submitButton = () => screen.getByRole('button', { name: 'Se connecter' });

describe('login when the API answers 429', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells how long to wait, from Retry-After, and holds the button back', async () => {
    server.use(http.post('/api/auth/login', () => tooManyAttempts('45')));
    useFakeClock();

    await submitLogin();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Trop de tentatives de connexion. Réessayez dans 45 secondes.',
    );
    expect(screen.queryByText(/le serveur ne répond pas/)).not.toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
  });

  it('counts down every second', async () => {
    server.use(http.post('/api/auth/login', () => tooManyAttempts('45')));
    useFakeClock();
    await submitLogin();
    await screen.findByText('Trop de tentatives de connexion. Réessayez dans 45 secondes.');

    advance(1);
    expect(
      screen.getByText('Trop de tentatives de connexion. Réessayez dans 44 secondes.'),
    ).toBeInTheDocument();

    advance(43);
    expect(
      screen.getByText('Trop de tentatives de connexion. Réessayez dans 1 seconde.'),
    ).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
  });

  it('writes a long wait in minutes', async () => {
    server.use(http.post('/api/auth/login', () => tooManyAttempts('65')));
    useFakeClock();
    await submitLogin();
    await screen.findByText('Trop de tentatives de connexion. Réessayez dans 1 min 05 s.');

    advance(5);

    expect(
      screen.getByText('Trop de tentatives de connexion. Réessayez dans 1 min.'),
    ).toBeInTheDocument();
  });

  it('enables the button again when the wait is over, and the user can log in', async () => {
    server.use(http.post('/api/auth/login', () => tooManyAttempts('3'), { once: true }));
    useFakeClock();
    const { user, router } = await submitLogin();
    await screen.findByText('Trop de tentatives de connexion. Réessayez dans 3 secondes.');

    advance(2);
    expect(submitButton()).toBeDisabled();
    advance(1);

    // The mutation notifies its observers on a real timer: wait for the message to go.
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(submitButton()).toBeEnabled();
    // The fields kept what was typed: submitting again is enough.
    await user.click(submitButton());

    expect(await screen.findByRole('heading', { name: 'Bonjour, Théo.' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
  });

  it('does not send the form during the wait, not even with the Enter key', async () => {
    let requests = 0;
    server.use(
      http.post('/api/auth/login', () => {
        requests += 1;
        return tooManyAttempts('30');
      }),
    );
    useFakeClock();
    const { user } = await submitLogin();
    await screen.findByRole('alert');

    await user.type(screen.getByLabelText('Mot de passe'), '{Enter}');

    expect(requests).toBe(1);
  });

  it('announces the wait to screen readers once, and hides the moving figure from them', async () => {
    server.use(http.post('/api/auth/login', () => tooManyAttempts('45')));
    useFakeClock();
    await submitLogin();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Trop de tentatives de connexion. Attendez 45 secondes avant de réessayer.',
    );
    advance(10);
    expect(
      screen.getByText('Trop de tentatives de connexion. Réessayez dans 35 secondes.'),
    ).toHaveAttribute('aria-hidden', 'true');
    // The announced text does not change with the countdown.
    expect(alert).toHaveTextContent(
      'Trop de tentatives de connexion. Attendez 45 secondes avant de réessayer.',
    );
  });

  it.each([
    ['is missing', undefined],
    ['is not a number of seconds', 'soon'],
    ['is zero', '0'],
  ])('falls back to a message without a duration when Retry-After %s', async (_label, header) => {
    server.use(http.post('/api/auth/login', () => tooManyAttempts(header)));

    await submitLogin();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Trop de tentatives de connexion. Réessayez dans un instant.',
    );
    // No wait is known: the button stays usable, the server decides.
    expect(submitButton()).toBeEnabled();
  });

  it('keeps showing the invalid credentials message for a 401', async () => {
    server.use(
      http.post('/api/auth/login', () => new HttpResponse(null, { status: 401 }), { once: true }),
    );

    await submitLogin();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Adresse e-mail ou mot de passe incorrect.',
    );
    expect(submitButton()).toBeEnabled();
  });
});
