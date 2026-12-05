import { getEngine } from '../src/translate/engines';

const reply = (status: number, data: unknown): Response => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  process.env.TRANSLATION_RETRIES = '0';
  process.env.ADDONGO_API_URL = 'http://api.test/api/v1';
  process.env.TRANSLATION_API_KEY = 'addongo-key';
});
afterEach(() => jest.restoreAllMocks());

describe('openai engine', () => {
  it('sends one request per batch and reports usage to Addongo', async () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    const urls: string[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      urls.push(String(input));
      if (String(input).includes('openai')) {
        const body = JSON.parse(String(init?.body));
        const { texts } = JSON.parse(body.messages[1].content);
        expect(body.response_format).toEqual({ type: 'json_object' });
        return reply(200, { choices: [{ message: { content: JSON.stringify({ translations: texts.map((text: string) => `fr:${text}`) }) } }] });
      }
      return reply(201, { recorded: true });
    });
    await expect(getEngine('openai').translate(['A', 'B'], 'en', 'fr')).resolves.toEqual(['fr:A', 'fr:B']);
    await new Promise((resolve) => setImmediate(resolve));
    expect(urls[0]).toBe('https://api.openai.com/v1/chat/completions');
    expect(urls).toContain('http://api.test/api/v1/monitoring/usage-events');
  });

  it('rejects answers with the wrong number of items', async () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    jest.spyOn(global, 'fetch').mockResolvedValue(reply(200, { choices: [{ message: { content: '{"translations":["x"]}' } }] }));
    await expect(getEngine('openai').translate(['A', 'B'], 'en', 'fr')).rejects.toThrow('different number');
  });

  it('needs its key', async () => {
    delete process.env.OPENAI_API_KEY;
    await expect(getEngine('openai').translate(['A'], 'en', 'fr')).rejects.toThrow('OPENAI_API_KEY is missing');
  });
});

describe('deepl engine', () => {
  it('uses the free endpoint for :fx keys and regional targets', async () => {
    process.env.DEEPL_API_KEY = 'abc:fx';
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('deepl')) {
        sent = { url: String(input), body: JSON.parse(String(init?.body)) };
        return reply(200, { translations: [{ text: 'Olá' }] });
      }
      return reply(201, {});
    });
    await expect(getEngine('deepl').translate(['Hello'], 'en', 'pt-BR')).resolves.toEqual(['Olá']);
    expect(sent?.url).toBe('https://api-free.deepl.com/v2/translate');
    expect(sent?.body).toMatchObject({ text: ['Hello'], source_lang: 'EN', target_lang: 'PT-BR' });
  });

  it('reports a refused key', async () => {
    process.env.DEEPL_API_KEY = 'bad';
    jest.spyOn(global, 'fetch').mockResolvedValue(reply(403, { message: 'Wrong key' }));
    await expect(getEngine('deepl').translate(['Hello'], 'en', 'de')).rejects.toThrow('DeepL refused the API key');
  });
});

describe('addongo engine', () => {
  it('turns account errors into clear messages', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(reply(402, { detail: 'Quota de tokens épuisé.' }));
    await expect(getEngine('addongo').translate(['Hello'], 'en', 'fr')).rejects.toThrow('token quota is used up');
  });

  it('waits and retries after a rate limit', async () => {
    process.env.TRANSLATION_RETRIES = '1';
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('{"detail":"Rate limit"}', { status: 429, headers: { 'Retry-After': '0' } }))
      .mockResolvedValueOnce(reply(200, { results: ['Bonjour'] }));
    const waits: number[] = [];
    await expect(getEngine('addongo').translate(['Hello'], 'en', 'fr', (ms) => waits.push(ms))).resolves.toEqual(['Bonjour']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([0]);
  });

  const idempotencyKey = (init?: RequestInit): string | undefined => (init?.headers as Record<string, string> | undefined)?.['Idempotency-Key'];

  it('never sends a batch again after it went unanswered (it may already be charged)', async () => {
    process.env.TRANSLATION_RETRIES = '3';
    process.env.TRANSLATION_TIMEOUT_MS = '1000';
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    await expect(getEngine('addongo').translate(['Hello'], 'en', 'fr')).rejects.toThrow('was not sent again');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    delete process.env.TRANSLATION_TIMEOUT_MS;
  });

  it('sends a batch again when it never reached the server, with the same idempotency key', async () => {
    process.env.TRANSLATION_RETRIES = '1';
    const keys: Array<string | undefined> = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (_input, init) => {
      keys.push(idempotencyKey(init));
      if (keys.length === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      return reply(200, { results: ['Bonjour'] });
    });
    await expect(getEngine('addongo').translate(['Hello'], 'en', 'fr')).resolves.toEqual(['Bonjour']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  it('reads the timeout from .env when the request is sent, not when the CLI starts', () => {
    const { requestTimeoutMs } = jest.requireActual<typeof import('../src/core/addongo')>('../src/core/addongo');
    delete process.env.TRANSLATION_TIMEOUT_MS;
    expect(requestTimeoutMs(true)).toBe(600_000);
    process.env.TRANSLATION_TIMEOUT_MS = '900000';
    expect(requestTimeoutMs(true)).toBe(900_000);
    delete process.env.TRANSLATION_TIMEOUT_MS;
  });
});

describe('ollama engine', () => {
  it('calls the local server only, without a key', async () => {
    delete process.env.OLLAMA_HOST;
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      calls.push({ url: String(input), headers: init?.headers as Record<string, string> });
      const { texts } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
      return reply(200, { choices: [{ message: { content: JSON.stringify({ translations: texts.map((text: string) => `de:${text}`) }) } }] });
    });
    await expect(getEngine('ollama').translate(['Save'], 'en', 'de')).resolves.toEqual(['de:Save']);
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls.map((call) => call.url)).toEqual(['http://localhost:11434/v1/chat/completions']);
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it('explains how to start Ollama when it is not running', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(getEngine('ollama').translate(['Save'], 'en', 'de')).rejects.toThrow('Ollama is not reachable');
  });
});

describe('engine choice', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { chooseEngine } = require('../src/commands/translate') as typeof import('../src/commands/translate');
  it('prefers --engine, then TRANSLATION_ENGINE, then the key found', () => {
    expect(chooseEngine(undefined, {})).toBe('addongo');
    expect(chooseEngine(undefined, { OPENAI_API_KEY: 'sk' })).toBe('openai');
    expect(chooseEngine(undefined, { OPENAI_API_KEY: 'sk', DEEPL_API_KEY: 'k' })).toBe('deepl');
    expect(chooseEngine(undefined, { DEEPL_API_KEY: 'k', TRANSLATION_ENGINE: 'ollama' })).toBe('ollama');
    expect(chooseEngine('addongo', { DEEPL_API_KEY: 'k' })).toBe('addongo');
    expect(() => chooseEngine('google', {})).toThrow('Unknown engine');
  });
});
