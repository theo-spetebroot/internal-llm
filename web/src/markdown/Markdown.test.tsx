import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Markdown } from './Markdown';

describe('Markdown', () => {
  it('renders emphasis, lists and inline code', () => {
    const { container } = render(
      <Markdown>
        {'Le **buffering** de nginx :\n\n1. `proxy_buffering off`\n2. un timeout'}
      </Markdown>,
    );

    expect(container.querySelector('strong')).toHaveTextContent('buffering');
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toContainElement(screen.getByText('proxy_buffering off'));
    expect(screen.getByText('proxy_buffering off').tagName).toBe('CODE');
  });

  it('renders GitHub-flavoured tables in a scrollable box', () => {
    render(<Markdown>{'| Code | Sens |\n| --- | --- |\n| 409 | Déjà en cours |'}</Markdown>);

    const table = screen.getByRole('table');
    expect(table.parentElement).toHaveClass('table-scroll');
    expect(within(table).getByRole('cell', { name: 'Déjà en cours' })).toBeInTheDocument();
  });

  it('opens links in a new tab without giving it access to the page', () => {
    render(<Markdown>{'Voir [la doc](https://nginx.org/en/docs/).'}</Markdown>);

    const link = screen.getByRole('link', { name: 'la doc' });
    expect(link).toHaveAttribute('href', 'https://nginx.org/en/docs/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows images as links, without loading them', () => {
    const { container } = render(
      <Markdown>
        {'![Un schéma](https://exemple.fr/schema.png) ![](https://exemple.fr/sans-texte.png)'}
      </Markdown>,
    );

    expect(container.querySelector('img')).toBeNull();
    const link = screen.getByRole('link', { name: 'Un schéma' });
    expect(link).toHaveAttribute('href', 'https://exemple.fr/schema.png');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(
      screen.getByRole('link', { name: 'https://exemple.fr/sans-texte.png' }),
    ).toBeInTheDocument();
  });

  it('keeps only the text of an image that is inside a link', () => {
    const { container } = render(
      <Markdown>{'[![Statut](https://exemple.fr/badge.svg)](https://exemple.fr/ci)'}</Markdown>,
    );

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Statut' })).toHaveAttribute(
      'href',
      'https://exemple.fr/ci',
    );
  });

  it('gives no link to an image whose address is unsafe', () => {
    render(<Markdown>{'![photo](javascript:alert(1))'}</Markdown>);

    expect(screen.getByText('photo')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('never renders raw HTML', () => {
    const { container } = render(
      <Markdown>
        {'Avant <img src=x onerror="alert(1)"> après\n\n<script>alert(1)</script>'}
      </Markdown>,
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });

  it('drops javascript: links', () => {
    render(<Markdown>{'[clic](javascript:alert(1))'}</Markdown>);

    expect(screen.getByText('clic').closest('a')?.getAttribute('href') ?? '').not.toContain(
      'javascript',
    );
  });
});
