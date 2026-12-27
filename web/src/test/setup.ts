import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

import { installMatchMedia, resetMedia } from './media';
import { installResizeObserver } from './resize';
import { backend, server } from './server';

installMatchMedia();
installResizeObserver();

/**
 * Requests passed to fetch, kept reachable until the end of the test. A real fetch in flight
 * holds its request; the mocked one does not. Node's fetch (undici) follows the abort signal of a
 * request through a weak reference, so once the mock has answered and the request is garbage
 * collected, aborting the signal no longer reaches the response: the stop button would randomly
 * do nothing (issue 70).
 */
const retainedRequests: unknown[] = [];

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });

  const mockedFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    retainedRequests.push(input);
    return mockedFetch(input, init);
  };
});

beforeEach(() => {
  resetMedia();
  backend.reset();
});

afterEach(() => {
  retainedRequests.length = 0;
  cleanup();
  server.resetHandlers();
  window.localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
});

afterAll(() => {
  server.close();
});
