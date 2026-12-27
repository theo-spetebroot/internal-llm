import { readFileSync } from 'node:fs';

/**
 * Sent first in every call when no other prompt is configured. Short on purpose: it is part of
 * the prompt of every message, so it costs context (about 100 tokens) each time.
 */
export const DEFAULT_SYSTEM_PROMPT = [
  'Tu es un assistant utile et précis.',
  'Réponds dans la langue de l’utilisateur.',
  'Quand tu n’es pas sûr, dis-le et nuance au lieu d’affirmer une certitude.',
  'Ne prétends jamais avoir testé, exécuté ou vérifié ce que tu n’as pas pu vérifier.',
  'N’utilise pas d’emojis.',
  'Utilise le Markdown (listes, tableaux, blocs de code) quand il rend la réponse plus claire.',
].join(' ');

/**
 * Reads a system prompt from a file, trimmed. Throws, with the path in the message, when the
 * file cannot be read or holds nothing but blanks.
 */
export function readSystemPromptFile(path: string): string {
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read the system prompt file ${path}: ${reason}`, { cause: error });
  }
  const prompt = content.trim();
  if (prompt === '') throw new Error(`The system prompt file ${path} is empty`);
  return prompt;
}

/** What the settings say about the system prompt. At most one of them is set. */
export interface SystemPromptSettings {
  /** The prompt itself (`LLM_SYSTEM_PROMPT`). */
  text?: string | undefined;
  /** The path of a file that holds it (`LLM_SYSTEM_PROMPT_FILE`). */
  file?: string | undefined;
}

/** The system prompt to send: the text, else the content of the file, else the default. */
export function resolveSystemPrompt({ text, file }: SystemPromptSettings): string {
  if (text !== undefined) return text;
  if (file !== undefined) return readSystemPromptFile(file);
  return DEFAULT_SYSTEM_PROMPT;
}
