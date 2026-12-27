import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  DEFAULT_SYSTEM_PROMPT,
  readSystemPromptFile,
  resolveSystemPrompt,
} from './system-prompt.js';

const directory = mkdtempSync(join(tmpdir(), 'system-prompt-'));

function promptFile(name: string, content: string): string {
  const path = join(directory, name);
  writeFileSync(path, content, 'utf8');
  return path;
}

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('DEFAULT_SYSTEM_PROMPT', () => {
  it('only asks for a useful assistant that answers in the language of the user', () => {
    expect(DEFAULT_SYSTEM_PROMPT).toBe(
      'Tu es un assistant utile. Réponds dans la langue de l’utilisateur.',
    );
  });
});

describe('resolveSystemPrompt', () => {
  it('gives the default prompt when nothing is configured', () => {
    expect(resolveSystemPrompt({})).toBe(DEFAULT_SYSTEM_PROMPT);
  });

  it('gives the text of LLM_SYSTEM_PROMPT', () => {
    expect(resolveSystemPrompt({ text: 'Be brief.' })).toBe('Be brief.');
  });

  it('gives the content of LLM_SYSTEM_PROMPT_FILE, trimmed', () => {
    const file = promptFile('prompt.md', '\n  Réponds en vers.\nToujours.  \n\n');

    expect(resolveSystemPrompt({ file })).toBe('Réponds en vers.\nToujours.');
  });

  it('throws when the file does not exist, with its path', () => {
    const file = join(directory, 'missing.md');

    expect(() => resolveSystemPrompt({ file })).toThrow(
      `Cannot read the system prompt file ${file}`,
    );
  });
});

describe('readSystemPromptFile', () => {
  it('refuses a file that holds nothing but blanks', () => {
    const file = promptFile('blank.md', ' \n\t\n');

    expect(() => readSystemPromptFile(file)).toThrow(`The system prompt file ${file} is empty`);
  });

  it('refuses a directory', () => {
    expect(() => readSystemPromptFile(directory)).toThrow('Cannot read the system prompt file');
  });
});
