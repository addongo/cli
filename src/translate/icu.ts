/**
 * Prepares ICU messages (the format used by next-intl) for machine translation.
 *
 * - Simple arguments ({name}, {count, number}), rich-text tags (<b>, </link>), `#` inside
 *   plural branches and quoted ICU literals are replaced by tokens that the engine must keep.
 * - plural / select / selectordinal branches are translated as separate texts, so
 *   "{count, plural, one {# item} other {# items}}" becomes "{count, plural, one {# article} other {# articles}}"
 *   instead of being left in the source language.
 */

export const TOKEN_PATTERN = /ALINEA_PLACEHOLDER_\d+_END/g;

const token = (index: number): string => `ALINEA_PLACEHOLDER_${index}_END`;

export interface PreparedMessage {
  /** Texts to translate (tokens included). Index-aligned with the `translations` given to build(). */
  texts: string[];
  build(translations: string[]): string;
}

type Builder = (translations: string[]) => string;

interface State {
  texts: string[];
  counter: number;
  /** Names kept as written (brands, people): matched as whole words. */
  keep: RegExp | null;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Ledger", "Maya Chen"… at the current position, as a whole word (longest name first). */
function keepPattern(terms: string[]): RegExp | null {
  const names = [...new Set(terms.map((term) => term.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  return names.length ? new RegExp(`^(?:${names.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`, 'u') : null;
}

/** Index of the "}" closing the "{" at `start`, or -1. Skips ICU-quoted parts ('{...}'). */
export function findClosingBrace(source: string, start: number): number {
  let depth = 0;
  for (let index = start; index < source.length; index++) {
    const char = source[index];
    if (char === "'" && /[{}#|']/.test(source[index + 1] ?? '')) {
      if (source[index + 1] === "'") {
        index++;
        continue;
      }
      const end = source.indexOf("'", index + 1);
      if (end === -1) return -1;
      index = end;
      continue;
    }
    if (char === '{') depth++;
    if (char === '}' && --depth === 0) return index;
  }
  return -1;
}

const CHOICE_HEADER = /^\s*[^\s,{}]+\s*,\s*(?:plural|select|selectordinal)\s*,/;
const TAG = /^<\/?[A-Za-z][\w.-]*\s*\/?>/;

function parseText(source: string, state: State, inPlural: boolean): Builder {
  const slot = state.texts.length;
  state.texts.push('');
  const literals = new Map<string, string>();
  const nested = new Map<string, Builder>();
  let out = '';
  let index = 0;

  const mask = (original: string): void => {
    const name = token(state.counter++);
    literals.set(name, original);
    out += name;
  };

  while (index < source.length) {
    const char = source[index];
    const rest = source.slice(index);

    if (char === "'" && /[{}#|]/.test(source[index + 1] ?? '')) {
      const end = source.indexOf("'", index + 1);
      if (end !== -1) {
        mask(source.slice(index, end + 1));
        index = end + 1;
        continue;
      }
    }

    if (char === '{') {
      const end = findClosingBrace(source, index);
      if (end !== -1) {
        const inner = source.slice(index + 1, end);
        const header = inner.match(CHOICE_HEADER);
        if (header) {
          const name = token(state.counter++);
          nested.set(name, parseChoice(header[0], inner.slice(header[0].length), state));
          out += name;
        } else {
          mask(source.slice(index, end + 1));
        }
        index = end + 1;
        continue;
      }
    }

    const tag = rest.match(TAG);
    if (tag) {
      mask(tag[0]);
      index += tag[0].length;
      continue;
    }

    if (inPlural && char === '#') {
      mask('#');
      index++;
      continue;
    }

    const name = state.keep && !/[\p{L}\p{N}]/u.test(source[index - 1] ?? '') ? rest.match(state.keep) : null;
    if (name) {
      mask(name[0]);
      index += name[0].length;
      continue;
    }

    out += char;
    index++;
  }

  state.texts[slot] = out;

  return (translations) => {
    let result = translations[slot] ?? out;
    for (const [name, original] of literals) result = result.split(name).join(original);
    for (const [name, build] of nested) result = result.split(name).join(build(translations));
    return result;
  };
}

function parseChoice(header: string, body: string, state: State): Builder {
  const isPlural = /,\s*(plural|selectordinal)\s*,$/.test(header.trim());
  const parts: Array<string | Builder> = [];
  let index = 0;

  while (index < body.length) {
    const open = body.indexOf('{', index);
    if (open === -1) {
      parts.push(body.slice(index));
      break;
    }
    parts.push(body.slice(index, open));
    const close = findClosingBrace(body, open);
    if (close === -1) {
      parts.push(body.slice(open));
      break;
    }
    parts.push(parseText(body.slice(open + 1, close), state, isPlural));
    index = close + 1;
  }

  return (translations) =>
    `{${header}${parts.map((part) => (typeof part === 'string' ? part : `{${part(translations)}}`)).join('')}}`;
}

/** `keep`: names that must stay as written in every language (brand, product and people names). */
export function prepareMessage(message: string, keep: string[] = []): PreparedMessage {
  const state: State = { texts: [], counter: 0, keep: keepPattern(keep) };
  const build = parseText(message, state, false);
  return { texts: state.texts, build };
}

/** True when the text has something to translate besides tokens, spaces and punctuation. */
export function needsTranslation(text: string): boolean {
  return /\p{L}/u.test(text.replace(TOKEN_PATTERN, ''));
}

/** The translation must contain exactly the same tokens as the source. */
export function sameTokens(source: string, translated: string): boolean {
  const a = (source.match(TOKEN_PATTERN) ?? []).sort();
  const b = (translated.match(TOKEN_PATTERN) ?? []).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
