import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

import { afterAll, describe, expect, it } from 'vitest';

import { envSchema, validateEnv } from './env.schema.js';

/** Variables of api/.env.example that the schema does not know: only the tests read them. */
const TEST_ONLY_VARIABLES = ['TEST_DATABASE_URL'];

const example = parseEnv(readFileSync(new URL('../../.env.example', import.meta.url), 'utf8'));

/** Minimal valid environment: the schema only requires these two. */
const minimal = {
  DATABASE_URL: 'postgresql://user:password@localhost:5432/db',
  JWT_SECRET: 'x'.repeat(32),
};

describe('LLM_CALL_RETENTION_DAYS', () => {
  const parse = (value?: string) =>
    envSchema.safeParse(
      value === undefined ? minimal : { ...minimal, LLM_CALL_RETENTION_DAYS: value },
    );

  it('defaults to 90 days', () => {
    expect(parse().data?.LLM_CALL_RETENTION_DAYS).toBe(90);
  });

  it('reads a number of days, given as a string like any environment variable', () => {
    expect(parse('30').data?.LLM_CALL_RETENTION_DAYS).toBe(30);
    expect(parse('1').data?.LLM_CALL_RETENTION_DAYS).toBe(1);
  });

  it.each(['0', '-1', '1.5', 'abc', '', '3651'])('refuses %j', (value) => {
    expect(parse(value).success).toBe(false);
  });
});

describe('TRUST_PROXY', () => {
  const parse = (value?: string) =>
    envSchema.safeParse(value === undefined ? minimal : { ...minimal, TRUST_PROXY: value });

  it('defaults to 0: no proxy is trusted, X-Forwarded-For is ignored', () => {
    expect(parse().data?.TRUST_PROXY).toBe(0);
  });

  it('reads a number of hops, given as a string like any environment variable', () => {
    expect(parse('1').data?.TRUST_PROXY).toBe(1);
    expect(parse('2').data?.TRUST_PROXY).toBe(2);
  });

  it.each(['-1', '1.5', 'abc', '11', 'true'])('refuses %j', (value) => {
    expect(parse(value).success).toBe(false);
  });
});

describe('login rate limit variables', () => {
  const parse = (name: string, value?: string) =>
    envSchema.safeParse(value === undefined ? minimal : { ...minimal, [name]: value });

  it('default to 5 attempts per e-mail, 20 per address, within 60 seconds', () => {
    const { data } = parse('LOGIN_RATE_LIMIT_EMAIL_MAX');
    expect(data?.LOGIN_RATE_LIMIT_EMAIL_MAX).toBe(5);
    expect(data?.LOGIN_RATE_LIMIT_IP_MAX).toBe(20);
    expect(data?.LOGIN_RATE_LIMIT_WINDOW_SECONDS).toBe(60);
  });

  it('read numbers, given as strings like any environment variable', () => {
    expect(parse('LOGIN_RATE_LIMIT_EMAIL_MAX', '3').data?.LOGIN_RATE_LIMIT_EMAIL_MAX).toBe(3);
    expect(parse('LOGIN_RATE_LIMIT_IP_MAX', '50').data?.LOGIN_RATE_LIMIT_IP_MAX).toBe(50);
    expect(
      parse('LOGIN_RATE_LIMIT_WINDOW_SECONDS', '300').data?.LOGIN_RATE_LIMIT_WINDOW_SECONDS,
    ).toBe(300);
  });

  it.each([
    'LOGIN_RATE_LIMIT_EMAIL_MAX',
    'LOGIN_RATE_LIMIT_IP_MAX',
    'LOGIN_RATE_LIMIT_WINDOW_SECONDS',
  ])('refuse an empty, zero, negative, fractional or non-numeric %s', (name) => {
    for (const value of ['0', '-1', '1.5', 'abc', '']) {
      expect(parse(name, value).success, `${name}=${JSON.stringify(value)}`).toBe(false);
    }
  });
});

describe('message rate limit settings', () => {
  const parse = (name: string, value?: string) =>
    envSchema.safeParse(value === undefined ? minimal : { ...minimal, [name]: value });

  it('default to 20 messages per user within 60 seconds', () => {
    const { data } = parse('MESSAGE_RATE_LIMIT_MAX');
    expect(data?.MESSAGE_RATE_LIMIT_MAX).toBe(20);
    expect(data?.MESSAGE_RATE_LIMIT_WINDOW_SECONDS).toBe(60);
  });

  it('read numbers, given as strings like any environment variable', () => {
    expect(parse('MESSAGE_RATE_LIMIT_MAX', '5').data?.MESSAGE_RATE_LIMIT_MAX).toBe(5);
    expect(
      parse('MESSAGE_RATE_LIMIT_WINDOW_SECONDS', '120').data?.MESSAGE_RATE_LIMIT_WINDOW_SECONDS,
    ).toBe(120);
  });

  it.each(['MESSAGE_RATE_LIMIT_MAX', 'MESSAGE_RATE_LIMIT_WINDOW_SECONDS'])(
    'refuse an empty, zero, negative, fractional or non-numeric %s',
    (name) => {
      for (const value of ['0', '-1', '1.5', 'abc', '']) {
        expect(parse(name, value).success, `${name}=${JSON.stringify(value)}`).toBe(false);
      }
    },
  );
});

describe('system prompt settings', () => {
  const directory = mkdtempSync(join(tmpdir(), 'env-system-prompt-'));
  const file = join(directory, 'prompt.md');
  writeFileSync(file, 'Réponds en vers.\n', 'utf8');

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('leaves both unset by default, so that the default prompt applies', () => {
    const { data } = envSchema.safeParse(minimal);

    expect(data?.LLM_SYSTEM_PROMPT).toBeUndefined();
    expect(data?.LLM_SYSTEM_PROMPT_FILE).toBeUndefined();
  });

  it('counts empty values as not set', () => {
    const { data, success } = envSchema.safeParse({
      ...minimal,
      LLM_SYSTEM_PROMPT: ' ',
      LLM_SYSTEM_PROMPT_FILE: '',
    });

    expect(success).toBe(true);
    expect(data?.LLM_SYSTEM_PROMPT).toBeUndefined();
    expect(data?.LLM_SYSTEM_PROMPT_FILE).toBeUndefined();
  });

  it('accepts a prompt given as text', () => {
    expect(
      envSchema.safeParse({ ...minimal, LLM_SYSTEM_PROMPT: 'Be brief.' }).data?.LLM_SYSTEM_PROMPT,
    ).toBe('Be brief.');
  });

  it('accepts a file that can be read', () => {
    expect(
      envSchema.safeParse({ ...minimal, LLM_SYSTEM_PROMPT_FILE: file }).data
        ?.LLM_SYSTEM_PROMPT_FILE,
    ).toBe(file);
  });

  it('refuses to start with a file that does not exist', () => {
    const missing = join(directory, 'missing.md');

    const start = () => validateEnv({ ...minimal, LLM_SYSTEM_PROMPT_FILE: missing });

    expect(start).toThrow(`Cannot read the system prompt file ${missing}`);
    expect(start).toThrow('LLM_SYSTEM_PROMPT_FILE');
  });

  it('refuses to start with an empty file', () => {
    const empty = join(directory, 'empty.md');
    writeFileSync(empty, '\n', 'utf8');

    expect(() => validateEnv({ ...minimal, LLM_SYSTEM_PROMPT_FILE: empty })).toThrow('is empty');
  });

  it('refuses both at once', () => {
    expect(() =>
      validateEnv({ ...minimal, LLM_SYSTEM_PROMPT: 'Be brief.', LLM_SYSTEM_PROMPT_FILE: file }),
    ).toThrow('Set LLM_SYSTEM_PROMPT or LLM_SYSTEM_PROMPT_FILE, not both');
  });
});

describe('LLM_CONTEXT_TOKENS', () => {
  const parse = (value?: string) =>
    envSchema.safeParse(value === undefined ? minimal : { ...minimal, LLM_CONTEXT_TOKENS: value });

  it('defaults to 16384 tokens', () => {
    expect(parse().data?.LLM_CONTEXT_TOKENS).toBe(16_384);
  });

  it('reads a number of tokens, given as a string like any environment variable', () => {
    expect(parse('8192').data?.LLM_CONTEXT_TOKENS).toBe(8192);
  });

  it.each(['0', '255', '-1', '1.5', 'big'])('refuses %s', (value) => {
    expect(parse(value).success).toBe(false);
  });
});

describe('LLM_ANSWER_RESERVE_TOKENS', () => {
  const parse = (env: Record<string, string>) => envSchema.safeParse({ ...minimal, ...env });

  it('is optional, and an empty value counts as not set', () => {
    expect(parse({}).data?.LLM_ANSWER_RESERVE_TOKENS).toBeUndefined();
    const empty = parse({ LLM_ANSWER_RESERVE_TOKENS: '' });
    expect(empty.success).toBe(true);
    expect(empty.data?.LLM_ANSWER_RESERVE_TOKENS).toBeUndefined();
  });

  it('reads a number of tokens', () => {
    const { data } = parse({ LLM_ANSWER_RESERVE_TOKENS: '2048' });
    expect(data?.LLM_ANSWER_RESERVE_TOKENS).toBe(2048);
  });

  it.each(['0', '-1', '1.5', 'big'])('refuses %s', (value) => {
    expect(parse({ LLM_ANSWER_RESERVE_TOKENS: value }).success).toBe(false);
  });

  it('refuses a reserve as large as the context window', () => {
    const env = { LLM_CONTEXT_TOKENS: '4096', LLM_ANSWER_RESERVE_TOKENS: '4096' };
    expect(parse(env).success).toBe(false);
    expect(parse({ ...env, LLM_ANSWER_RESERVE_TOKENS: '4095' }).success).toBe(true);
  });
});

describe('LLM timeouts', () => {
  const parse = (env: Record<string, string>) => envSchema.safeParse({ ...minimal, ...env });

  it('waits 180 s for the first token and tolerates 60 s of silence by default', () => {
    expect(parse({}).data).toMatchObject({
      LLM_FIRST_TOKEN_TIMEOUT_MS: 180_000,
      LLM_TIMEOUT_MS: 60_000,
    });
  });

  it('reads both, as strings like any environment variable', () => {
    expect(
      parse({ LLM_FIRST_TOKEN_TIMEOUT_MS: '240000', LLM_TIMEOUT_MS: '30000' }).data,
    ).toMatchObject({ LLM_FIRST_TOKEN_TIMEOUT_MS: 240_000, LLM_TIMEOUT_MS: 30_000 });
  });

  it('accepts a first token timeout up to the 300 s fetch can wait, and no more', () => {
    expect(parse({ LLM_FIRST_TOKEN_TIMEOUT_MS: '300000' }).success).toBe(true);
    expect(parse({ LLM_FIRST_TOKEN_TIMEOUT_MS: '300001' }).success).toBe(false);
  });

  it.each(['0', '-5', '1.5', 'soon'])('refuses %s as a first token timeout', (value) => {
    expect(parse({ LLM_FIRST_TOKEN_TIMEOUT_MS: value }).success).toBe(false);
  });
});

describe('openai-compatible provider settings', () => {
  const provider = { LLM_PROVIDER: 'openai-compatible' };
  const complete = {
    ...minimal,
    ...provider,
    LLM_BASE_URL: 'http://localhost:11435/v1',
    LLM_MODEL: 'qwen3.5:35b',
  };

  it('accepts the provider with its base URL and model, the API key being optional', () => {
    const { data, success } = envSchema.safeParse(complete);

    expect(success).toBe(true);
    expect(data).toMatchObject({
      LLM_PROVIDER: 'openai-compatible',
      LLM_BASE_URL: 'http://localhost:11435/v1',
      LLM_MODEL: 'qwen3.5:35b',
    });
    expect(data?.LLM_API_KEY).toBeUndefined();
  });

  it.each(['LLM_BASE_URL', 'LLM_MODEL'])('requires %s with the provider', (name) => {
    for (const value of [undefined, '', '   ']) {
      const result = envSchema.safeParse({ ...complete, [name]: value });

      expect(result.success, `${name}=${JSON.stringify(value)}`).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path.join('.'))).toContain(name);
    }
  });

  it('does not require them with the mock, and counts an empty value as not set', () => {
    const { data, success } = envSchema.safeParse({
      ...minimal,
      LLM_PROVIDER: 'mock',
      LLM_BASE_URL: '',
      LLM_MODEL: '',
      LLM_API_KEY: '',
    });

    expect(success).toBe(true);
    expect(data).toMatchObject({
      LLM_BASE_URL: undefined,
      LLM_MODEL: undefined,
      LLM_API_KEY: undefined,
    });
  });

  it.each(['localhost:11434/v1', 'ftp://host/v1', 'not a url'])(
    'refuses %s as a base URL',
    (url) => {
      expect(envSchema.safeParse({ ...complete, LLM_BASE_URL: url }).success).toBe(false);
    },
  );

  it('keeps the API key, trimmed', () => {
    expect(envSchema.safeParse({ ...complete, LLM_API_KEY: ' key ' }).data?.LLM_API_KEY).toBe(
      'key',
    );
  });

  it.each([
    [undefined, 'none'],
    ['none', 'none'],
    ['high', 'high'],
    ['', undefined],
  ])('reads LLM_REASONING_EFFORT=%s as %s', (value, expected) => {
    const env = value === undefined ? complete : { ...complete, LLM_REASONING_EFFORT: value };

    expect(envSchema.safeParse(env).data?.LLM_REASONING_EFFORT).toBe(expected);
  });

  it('refuses an unknown reasoning effort', () => {
    expect(envSchema.safeParse({ ...complete, LLM_REASONING_EFFORT: 'extreme' }).success).toBe(
      false,
    );
  });

  it('still refuses an unknown provider', () => {
    expect(envSchema.safeParse({ ...minimal, LLM_PROVIDER: 'nope' }).success).toBe(false);
  });
});

describe('api/.env.example', () => {
  it('lists exactly the variables of the env schema, plus the test-only ones', () => {
    expect(Object.keys(example).sort()).toEqual(
      [...Object.keys(envSchema.shape), ...TEST_ONLY_VARIABLES].sort(),
    );
  });

  it('is a valid configuration as it is, so that it works unchanged in local development', () => {
    expect(() => validateEnv(example)).not.toThrow();
  });
});

describe('LOG_LEVEL', () => {
  const baseEnv = {
    DATABASE_URL: 'postgresql://user:password@localhost:5432/db',
    JWT_SECRET: 'x'.repeat(32),
  };
  const parse = (value?: string) =>
    envSchema.safeParse(value === undefined ? baseEnv : { ...baseEnv, LOG_LEVEL: value });

  it('defaults to info', () => {
    expect(parse().data?.LOG_LEVEL).toBe('info');
  });

  it.each(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])('accepts %s', (level) => {
    expect(parse(level).data?.LOG_LEVEL).toBe(level);
  });

  it.each(['', 'INFO', 'verbose', 'warning'])('refuses %j', (level) => {
    expect(parse(level).success).toBe(false);
  });
});
