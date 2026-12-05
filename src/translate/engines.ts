import {
  addongoRequest,
  apiKey,
  errorDetail,
  fetchWithTimeout,
  readBody,
  requestRetries,
  retryAfterMs,
  sleep,
} from '../core/addongo';
import { CliError } from '../core/log';
import { baseLanguage } from '../core/project';

export type EngineName = 'addongo' | 'openai' | 'deepl' | 'ollama';
export const ENGINES: EngineName[] = ['addongo', 'openai', 'deepl', 'ollama'];

export interface Engine {
  name: EngineName;
  label: string;
  /** Largest batch sent in one request. */
  maxItems: number;
  maxChars: number;
  translate(texts: string[], from: string, to: string, onWait?: (ms: number) => void): Promise<string[]>;
}

/** Tells the Addongo dashboard about translations made with the user's own OpenAI/DeepL key (best effort). */
async function reportUsage(engine: EngineName, from: string, to: string, chars: number, status: 'success' | 'error'): Promise<void> {
  if (engine === 'ollama' || !apiKey()) return; // ollama: not even counts leave the machine
  try {
    await addongoRequest('POST', '/monitoring/usage-events', {
      source_lang: from,
      target_lang: to,
      char_count: chars,
      status,
      engine,
    });
  } catch {
    // Usage reporting must never block a translation.
  }
}

const countChars = (texts: string[]): number => texts.reduce((sum, text) => sum + text.trim().length, 0);

// ── Addongo ───────────────────────────────────────────────────────────

let batchSupported = true;

const addongo: Engine = {
  name: 'addongo',
  label: 'Addongo (your Addongo API key)',
  // The model runs on CPU: ~2 s per short text. 16 texts keep each request well under a minute.
  maxItems: 16,
  maxChars: 1_800,
  async translate(texts, from, to, onWait) {
    const source = baseLanguage(from);
    const target = baseLanguage(to);

    if (batchSupported) {
      const { status, data } = await addongoRequest<{ results?: unknown }>('POST', '/translate/batch', { texts, source_lang: source, target_lang: target }, { onWait, billed: true });
      if (status === 404 || status === 405) {
        batchSupported = false; // older API: fall back to one request per text
      } else if (status >= 400) {
        throw new CliError(`Addongo could not translate ${source} → ${target}: ${errorDetail(data, status)}`);
      } else if (Array.isArray(data.results) && data.results.length === texts.length) {
        return data.results.map((value, index) => (typeof value === 'string' ? value : texts[index]));
      } else {
        throw new CliError('Unexpected answer from the Addongo API (batch translation).');
      }
    }

    const results: string[] = [];
    for (const text of texts) {
      const { status, data } = await addongoRequest<{ result?: unknown }>('POST', '/translate/', { text, source_lang: source, target_lang: target }, { onWait, billed: true });
      if (status >= 400) throw new CliError(`Addongo could not translate ${source} → ${target}: ${errorDetail(data, status)}`);
      results.push(typeof data.result === 'string' ? data.result : text);
    }
    return results;
  },
};

// ── Generic HTTP helper for third-party engines ──────────────────────

async function postJson(url: string, headers: Record<string, string>, body: unknown, provider: string, onWait?: (ms: number) => void): Promise<unknown> {
  let lastError = '';
  const retries = requestRetries();
  for (let attempt = 0; attempt <= retries; attempt++) {
    let response: Response;
    try {
      response = await fetchWithTimeout(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    } catch (error) {
      lastError = (error as Error).message;
      if (attempt < retries) await sleep(1_000 * 2 ** attempt);
      continue;
    }
    const data = await readBody(response);
    if (response.ok) return data;
    lastError = errorDetail(data, response.status);
    if (response.status === 401 || response.status === 403) {
      throw new CliError(`${provider} refused the API key: ${lastError}`);
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt < retries) {
        const wait = response.status === 429 ? retryAfterMs(response, 5_000) : 1_000 * 2 ** attempt;
        onWait?.(wait);
        await sleep(wait);
      }
      continue;
    }
    throw new CliError(`${provider} error: ${lastError}`);
  }
  throw new CliError(`${provider} did not answer correctly (${lastError}).`);
}

// ── OpenAI-compatible chat models (OpenAI, Mistral, Groq, OpenRouter… and Ollama on your machine) ──

interface ChatTarget {
  engine: EngineName;
  provider: string;
  base: string;
  key?: string;
  model: string;
}

async function chatTranslate(target: ChatTarget, texts: string[], from: string, to: string, onWait?: (ms: number) => void): Promise<string[]> {
  const { engine, provider, base, key, model } = target;
  try {
    const data = (await postJson(
      `${base}/chat/completions`,
      key ? { Authorization: `Bearer ${key}` } : {},
      {
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You translate user-interface strings for a software product. ' +
              'Answer with a JSON object {"translations": [...]} containing exactly one translated string per input string, in the same order. ' +
              'Keep every ALINEA_PLACEHOLDER_<n>_END token exactly as written, keep punctuation, capitalization style and length close to the source. ' +
              'Do not add explanations.',
          },
          { role: 'user', content: JSON.stringify({ source_locale: from, target_locale: to, texts }) },
        ],
      },
      provider,
      onWait,
    )) as { choices?: Array<{ message?: { content?: string } }> };

    const content = data.choices?.[0]?.message?.content ?? '';
    const parsed = JSON.parse(content) as { translations?: unknown };
    if (!Array.isArray(parsed.translations) || parsed.translations.length !== texts.length) {
      throw new CliError(`${provider} returned a different number of translations than requested.`);
    }
    void reportUsage(engine, from, to, countChars(texts), 'success');
    return parsed.translations.map((value, index) => (typeof value === 'string' ? value : texts[index]));
  } catch (error) {
    void reportUsage(engine, from, to, countChars(texts), 'error');
    if (error instanceof SyntaxError) throw new CliError(`${provider} returned an answer that is not valid JSON.`);
    throw error;
  }
}

const openai: Engine = {
  name: 'openai',
  label: 'OpenAI or any OpenAI-compatible API (your own OPENAI_API_KEY)',
  maxItems: 40,
  maxChars: 6_000,
  async translate(texts, from, to, onWait) {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) throw new CliError('OPENAI_API_KEY is missing.', 'Add OPENAI_API_KEY=... to your .env file, or use --engine addongo.');
    const base = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    const model = process.env.OPENAI_TRANSLATION_MODEL ?? 'gpt-4o-mini';
    return chatTranslate({ engine: 'openai', provider: 'OpenAI', base, key, model }, texts, from, to, onWait);
  },
};

// ── Ollama: a model running on your machine, nothing leaves it ────────

const ollama: Engine = {
  name: 'ollama',
  label: 'Ollama (a local model: no text leaves your machine)',
  // Local models are slower and lose count on long lists.
  maxItems: 15,
  maxChars: 2_500,
  async translate(texts, from, to, onWait) {
    const base = `${(process.env.OLLAMA_HOST ?? 'http://localhost:11434').replace(/\/+$/, '').replace(/\/v1$/, '')}/v1`;
    const model = process.env.OLLAMA_TRANSLATION_MODEL ?? 'qwen2.5:7b';
    try {
      return await chatTranslate({ engine: 'ollama', provider: 'Ollama', base, model }, texts, from, to, onWait);
    } catch (error) {
      if (error instanceof CliError && /did not answer correctly/.test(error.message)) {
        throw new CliError(`Ollama is not reachable at ${base}.`, `Start it (ollama serve) and pull the model: ollama pull ${model}. Set OLLAMA_HOST or OLLAMA_TRANSLATION_MODEL to change them.`);
      }
      throw error;
    }
  },
};

// ── DeepL ─────────────────────────────────────────────────────────────

/** DeepL needs regional variants for some targets: en → EN-US, pt → PT-PT, zh → ZH-HANS. */
export function deeplTarget(locale: string): string {
  const [language, region] = locale.split(/[-_]/);
  const lang = language.toUpperCase();
  if (lang === 'EN') return region && /^gb$/i.test(region) ? 'EN-GB' : 'EN-US';
  if (lang === 'PT') return region && /^br$/i.test(region) ? 'PT-BR' : 'PT-PT';
  if (lang === 'ZH') return region && /^(hant|tw|hk)$/i.test(region) ? 'ZH-HANT' : 'ZH-HANS';
  return lang;
}

const deepl: Engine = {
  name: 'deepl',
  label: 'DeepL (your own DEEPL_API_KEY)',
  maxItems: 50,
  maxChars: 20_000,
  async translate(texts, from, to, onWait) {
    const key = process.env.DEEPL_API_KEY?.trim();
    if (!key) throw new CliError('DEEPL_API_KEY is missing.', 'Add DEEPL_API_KEY=... to your .env file, or use --engine addongo.');
    const base = (process.env.DEEPL_BASE_URL ?? (key.endsWith(':fx') ? 'https://api-free.deepl.com/v2' : 'https://api.deepl.com/v2')).replace(/\/+$/, '');

    try {
      const data = (await postJson(
        `${base}/translate`,
        { Authorization: `DeepL-Auth-Key ${key}` },
        { text: texts, source_lang: baseLanguage(from).toUpperCase(), target_lang: deeplTarget(to), preserve_formatting: true },
        'DeepL',
        onWait,
      )) as { translations?: Array<{ text?: unknown }> };

      if (!Array.isArray(data.translations) || data.translations.length !== texts.length) {
        throw new CliError('DeepL returned a different number of translations than requested.');
      }
      void reportUsage('deepl', from, to, countChars(texts), 'success');
      return data.translations.map((item, index) => (typeof item.text === 'string' ? item.text : texts[index]));
    } catch (error) {
      void reportUsage('deepl', from, to, countChars(texts), 'error');
      throw error;
    }
  },
};

export function getEngine(name: EngineName): Engine {
  return { addongo, openai, deepl, ollama }[name];
}

export function isEngineName(value: string): value is EngineName {
  return (ENGINES as string[]).includes(value);
}
