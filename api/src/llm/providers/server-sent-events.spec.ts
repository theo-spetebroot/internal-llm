import { describe, expect, it } from 'vitest';

import { readServerSentEvents } from './server-sent-events.js';

const encoder = new TextEncoder();

/** A body that delivers the given pieces of bytes one read at a time. */
function bodyOf(pieces: Uint8Array[]): ReadableStream<Uint8Array> {
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces[next];
      next += 1;
      if (piece === undefined) controller.close();
      else controller.enqueue(piece);
    },
  });
}

function bodyOfText(...pieces: string[]): ReadableStream<Uint8Array> {
  return bodyOf(pieces.map((piece) => encoder.encode(piece)));
}

/** The same bytes, cut into reads of `size` bytes. */
function bodyCutEvery(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = encoder.encode(text);
  const pieces: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += size) {
    pieces.push(bytes.slice(start, start + size));
  }
  return bodyOf(pieces);
}

async function eventsOf(body: ReadableStream<Uint8Array>): Promise<string[]> {
  const events: string[] = [];
  for await (const event of readServerSentEvents(body)) events.push(event);
  return events;
}

const STREAM = 'data: {"a":1}\n\ndata: {"a":2}\n\ndata: [DONE]\n\n';
const EXPECTED = ['{"a":1}', '{"a":2}', '[DONE]'];

describe('readServerSentEvents', () => {
  it('yields the data of each event', async () => {
    expect(await eventsOf(bodyOfText(STREAM))).toEqual(EXPECTED);
  });

  it.each([1, 2, 3, 5, 7, 11, 64])('does not depend on reads of %i bytes', async (size) => {
    expect(await eventsOf(bodyCutEvery(STREAM, size))).toEqual(EXPECTED);
  });

  it('reads an event that arrives in several reads', async () => {
    const body = bodyOfText('data: {"conte', 'nt":"Bon', 'jour"}\n', '\n');

    expect(await eventsOf(body)).toEqual(['{"content":"Bonjour"}']);
  });

  it('reads several events that arrive in one read', async () => {
    expect(await eventsOf(bodyOfText('data: 1\n\ndata: 2\n\ndata: 3\n\n'))).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  it('keeps a multi-byte character cut between two reads', async () => {
    const bytes = encoder.encode('data: café \u{1f600}\n\n');
    // Cuts inside the two bytes of "é" and inside the four bytes of the emoji.
    const body = bodyOf([
      bytes.slice(0, 9),
      bytes.slice(9, 14),
      bytes.slice(14, 16),
      bytes.slice(16),
    ]);

    expect(await eventsOf(body)).toEqual(['café \u{1f600}']);
  });

  it('accepts \\r\\n and \\r as line ends, even when a \\r\\n is cut in two', async () => {
    expect(await eventsOf(bodyOfText('data: 1\r\n\r\ndata: 2\r\r'))).toEqual(['1', '2']);
    expect(await eventsOf(bodyOfText('data: 1\r', '\n\r', '\ndata: 2\n\n'))).toEqual(['1', '2']);
  });

  it('joins the data lines of one event with a line feed', async () => {
    expect(await eventsOf(bodyOfText('data: first\ndata: second\n\n'))).toEqual(['first\nsecond']);
  });

  it('removes one space after the colon, and only one', async () => {
    expect(await eventsOf(bodyOfText('data:no-space\n\ndata:  two\n\ndata:\n\n'))).toEqual([
      'no-space',
      ' two',
      '',
    ]);
  });

  it('ignores comments, other fields and empty events', async () => {
    const body = bodyOfText(': ping\n\nevent: message\nid: 7\nretry: 100\ndata: kept\n\n\n\n');

    expect(await eventsOf(body)).toEqual(['kept']);
  });

  it('delivers an event left open when the body ends', async () => {
    expect(await eventsOf(bodyOfText('data: 1\n\ndata: [DONE]'))).toEqual(['1', '[DONE]']);
    expect(await eventsOf(bodyOfText('data: 1\n\ndata: 2\n'))).toEqual(['1', '2']);
  });

  it('yields nothing for an empty body', async () => {
    expect(await eventsOf(bodyOfText())).toEqual([]);
  });

  it('cancels the body when the reader stops early', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode('data: 1\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });

    for await (const event of readServerSentEvents(body)) {
      expect(event).toBe('1');
      break;
    }

    expect(cancelled).toBe(true);
  });

  it('passes on the error of a body that fails', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: 1\n\n'));
        controller.error(new Error('connection reset'));
      },
    });
    const events: string[] = [];

    const read = (async () => {
      for await (const event of readServerSentEvents(body)) events.push(event);
    })();

    await expect(read).rejects.toThrow('connection reset');
  });
});
