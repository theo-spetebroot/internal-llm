import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistantMessage, WAITING_NOTICE_DELAY_MS } from './MessageThread';

const NOTICE = 'Le modèle démarre ou traite d’autres demandes…';

function elapse(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('the answer being waited for', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('only shows the typing dots at first', () => {
    render(<AssistantMessage content="" streaming />);

    expect(screen.getByRole('article', { name: 'Réponse du modèle' })).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();

    elapse(WAITING_NOTICE_DELAY_MS - 1);

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('says the model is starting or busy once the wait gets long', () => {
    render(<AssistantMessage content="" streaming />);

    elapse(WAITING_NOTICE_DELAY_MS);

    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
  });

  it('removes the notice as soon as the first words arrive', () => {
    const { rerender } = render(<AssistantMessage content="" streaming />);
    elapse(WAITING_NOTICE_DELAY_MS);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();

    rerender(<AssistantMessage content="Bonjour" streaming />);

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('never shows it once the answer has started, however long it takes', () => {
    render(<AssistantMessage content="Bonjour" streaming />);

    elapse(10 * WAITING_NOTICE_DELAY_MS);

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('never shows it on a saved answer', () => {
    render(<AssistantMessage content="Bonjour" createdAt="2026-11-19T09:05:00.000Z" />);

    elapse(10 * WAITING_NOTICE_DELAY_MS);

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });
});
