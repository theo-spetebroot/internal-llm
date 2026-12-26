/**
 * Reads a `text/event-stream` body and yields the `data` of each event, as text.
 *
 * Network reads do not respect event boundaries: a read can end in the middle of a line, of an
 * event or even of a UTF-8 character, so the body is cut into lines on its own. Follows the
 * format of the HTML standard (lines end with `\n`, `\r\n` or `\r`; an empty line ends an
 * event; several `data` lines are joined with `\n`; comments and the other fields are
 * ignored), except that an event still open when the body ends is delivered rather than
 * dropped: it is then up to the caller to decide whether the stream was complete.
 *
 * Cancels the body when the generator is closed early, which closes the connection.
 */
export async function* readServerSentEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string, void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];

  /** Handles one line, and returns the event it completes, if any. */
  const readLine = (line: string): string | undefined => {
    if (line === '') {
      const event = data.length === 0 ? undefined : data.join('\n');
      data = [];
      return event;
    }
    if (line.startsWith(':')) return undefined;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    if (field !== 'data') return undefined;
    const value = colon === -1 ? '' : line.slice(colon + 1);
    data.push(value.startsWith(' ') ? value.slice(1) : value);
    return undefined;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });

      let start = 0;
      for (let index = 0; index < buffer.length; index += 1) {
        const char = buffer.charAt(index);
        if (char !== '\n' && char !== '\r') continue;
        // A `\r` that ends the buffer may be the first half of a `\r\n`: wait for the next read.
        if (char === '\r' && index === buffer.length - 1 && !done) break;

        const event = readLine(buffer.slice(start, index));
        if (char === '\r' && buffer.charAt(index + 1) === '\n') index += 1;
        start = index + 1;
        if (event !== undefined) yield event;
      }
      buffer = buffer.slice(start);

      if (done) {
        const last = buffer === '' ? undefined : readLine(buffer);
        if (last !== undefined) yield last;
        const pending = readLine('');
        if (pending !== undefined) yield pending;
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
