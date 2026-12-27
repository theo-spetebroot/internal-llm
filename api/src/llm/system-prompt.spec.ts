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
  it('is in French and covers each rule', () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain('assistant utile et précis');
    expect(DEFAULT_SYSTEM_PROMPT).toContain('langue de l’utilisateur');
    expect(DEFAULT_SYSTEM_PROMPT).toContain('n’es pas sûr');
    expect(DEFAULT_SYSTEM_PROMPT).toContain('vérifié');
    expect(DEFAULT_SYSTEM_PROMPT).toContain('emojis');
    expect(DEFAULT_SYSTEM_PROMPT).toContain('Markdown');
  });

  it('stays short, since every message carries it', () => {
    // About 4 characters per token: under 150 tokens.
    expect(DEFAULT_SYSTEM_PROMPT.length).toBeLessThan(600);
  });

  it('has no emoji itself', () => {
    expect(DEFAULT_SYSTEM_PROMPT).not.toMatch(/\p{Extended_Pictographic}/u);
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
