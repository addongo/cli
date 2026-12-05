import { CliError } from './log';
import { cliVersion } from './version';

/** Base URL of the Addongo API (ADDONGO_API_URL; the older ALINEA_API_URL pointing at /translate/ also works). */
export function apiBase(): string {
  const explicit = process.env.ADDONGO_API_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const legacy = process.env.ALINEA_API_URL?.trim();
  if (legacy) return legacy.replace(/\/+$/, '').replace(/\/translate$/, '');
  return 'https://api.addongo.com/api/v1';
}

export function apiKey(): string | undefined {
  return (process.env.TRANSLATION_API_KEY ?? process.env.ADDONGO_API_KEY)?.trim() || undefined;
}

export function requireApiKey(): string {
  const key = apiKey();
  if (!key) {
    throw new CliError(
      'No Addongo API key found.',
      'Create a key in your dashboard (https://addongo.com), then add TRANSLATION_API_KEY=... to the .env file at the root of your project.',
    );
  }
  return key;
}

// Read when a request is sent, not when this module loads: the project's .env is loaded after the imports.

/** How long to wait for an answer. A billed translation gets 10 minutes: the model may have to load first. */
export function requestTimeoutMs(billed = false): number {
  const fallback = billed ? 600_000 : 60_000;
  const value = Number(process.env.TRANSLATION_TIMEOUT_MS ?? fallback);
  return Math.max(1_000, Number.isFinite(value) ? value : fallback);
}

export function requestRetries(): number {
  const value = Math.floor(Number(process.env.TRANSLATION_RETRIES ?? 4));
  return Number.isFinite(value) ? Math.max(0, value) : 4;
}

/** The request never reached the server (refused, unknown host): sending it again cannot charge twice. */
const NOT_SENT = /\((ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\)/;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function retryAfterMs(response: Response, fallback = 2_000): number {
  const header = response.headers.get('retry-after');
  if (!header) return fallback;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(90_000, Math.max(0, seconds * 1_000));
  const date = Date.parse(header);
  return Number.isNaN(date) ? fallback : Math.min(90_000, Math.max(0, date - Date.now()));
}

export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = requestTimeoutMs()): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`no answer after ${Math.round(timeoutMs / 1000)} s`);
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    throw new Error(cause ? `network error (${cause})` : `network error (${(error as Error).message})`);
  } finally {
    clearTimeout(timer);
  }
}

export async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { detail: text.slice(0, 300) };
  }
}

export function errorDetail(body: unknown, status: number): string {
  if (typeof body === 'object' && body !== null) {
    const { detail, error, message } = body as Record<string, unknown>;
    for (const value of [detail, error, message]) {
      if (typeof value === 'string' && value) return value;
      if (Array.isArray(value) && value.length > 0) return JSON.stringify(value[0]);
      if (value && typeof value === 'object' && typeof (value as { message?: unknown }).message === 'string') {
        return (value as { message: string }).message;
      }
    }
  }
  return `HTTP ${status}`;
}

/** Turns account-level API errors into messages that say what to do. */
export function accountError(status: number, detail: string): CliError | null {
  if (status === 401) {
    return new CliError('The Addongo API key was refused.', 'Check TRANSLATION_API_KEY in your .env file, or create a new key in your dashboard.');
  }
  if (status === 402) {
    return new CliError(`Your Addongo token quota is used up: ${detail}`, 'Upgrade your plan at https://addongo.com/pricing or wait for the monthly renewal.');
  }
  if (status === 403) {
    return new CliError(`Addongo refused the request: ${detail}`, 'Check your subscription in your dashboard at https://addongo.com.');
  }
  return null;
}

function headers(key: string, idempotencyKey?: string): Record<string, string> {
  return {
    'Content-Type': 'application/json; charset=utf-8',
    Accept: 'application/json',
    'X-API-Key': key,
    'User-Agent': `addongo-cli/${cliVersion()}`,
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  };
}

export interface RequestOptions {
  onWait?: (ms: number) => void;
  /**
   * The call consumes tokens. It carries one Idempotency-Key for all its attempts, and is never sent
   * again after it may have reached the server without an answer (that could charge it twice).
   */
  billed?: boolean;
}

/**
 * Calls the Addongo API with retries on rate limits (429), server errors and network failures.
 * Account errors (401/402/403) stop immediately with a clear message.
 */
export async function addongoRequest<T>(method: 'GET' | 'POST', route: string, body?: unknown, options: RequestOptions = {}): Promise<{ status: number; data: T }> {
  const { onWait, billed = false } = options;
  const key = requireApiKey();
  const url = `${apiBase()}${route}`;
  const retries = requestRetries();
  const timeoutMs = requestTimeoutMs(billed);
  const init = { method, headers: headers(key, billed ? crypto.randomUUID() : undefined), body: body === undefined ? undefined : JSON.stringify(body) };
  let lastError = '';

  for (let attempt = 0; attempt <= retries; attempt++) {
    let response: Response;
    try {
      response = await fetchWithTimeout(url, init, timeoutMs);
    } catch (error) {
      lastError = (error as Error).message;
      if (billed && !NOT_SENT.test(lastError)) {
        throw new CliError(
          `The Addongo API sent no answer (${lastError}). This batch may still be translated and counted on the server, so it was not sent again.`,
          'Run the same command again in a few minutes: everything translated so far is saved, only the missing keys are sent. If the model is slow to start, raise TRANSLATION_TIMEOUT_MS in .env.',
        );
      }
      if (attempt < retries) await sleep(Math.min(20_000, 1_000 * 2 ** attempt));
      continue;
    }

    const data = await readBody(response);
    if (response.ok) return { status: response.status, data: data as T };

    const detail = errorDetail(data, response.status);
    const account = accountError(response.status, detail);
    if (account) throw account;

    if (response.status === 429 || response.status >= 500) {
      lastError = `${detail}`;
      if (attempt < retries) {
        const wait = response.status === 429 ? retryAfterMs(response, 10_000) : Math.min(20_000, 1_000 * 2 ** attempt);
        onWait?.(wait);
        await sleep(wait);
      }
      continue;
    }

    return { status: response.status, data: data as T };
  }

  throw new CliError(`The Addongo API did not answer correctly (${lastError}).`, `Try again in a moment. API used: ${apiBase()}`);
}

export interface Quota {
  used: number;
  /** null = unlimited */
  limit: number | null;
  remaining: number | null;
}

/** Token quota of the account behind the API key (free call: no token is consumed). */
export async function fetchQuota(): Promise<Quota> {
  const { status, data } = await addongoRequest<{ total_chars_used?: number; total_chars_limit?: number; detail?: string }>('GET', '/monitoring/quotas');
  if (status >= 400) throw new CliError(`Could not read your quota: ${errorDetail(data, status)}`);
  const used = Number(data.total_chars_used ?? 0);
  const limit = Number(data.total_chars_limit ?? 0);
  if (!limit) return { used, limit: null, remaining: null };
  return { used, limit, remaining: Math.max(0, limit - used) };
}
