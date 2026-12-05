/** Heuristics deciding whether a string literal is user-facing text worth translating. */

// "https://…", "mailto:…", "/path", "#id" — but not "Status:" or "Note: …"
const URL_LIKE = /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:mailto|tel|sms|data|javascript|blob|file):|\/|\.\.?\/|#|www\.|\?)/i;
const FILE_LIKE = /\.(?:png|jpe?g|svg|webp|avif|gif|ico|pdf|json|[cm]?[jt]sx?|css|scss|html?|xml|txt|md|mp[34]|woff2?)$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const CSS_TOKEN = /^[!-]?[a-z0-9]+(?:[-:/.[\]#%()_@][a-z0-9[\]#%().-]*)+$/;
const CAMEL = /^[a-z]+(?:[A-Z][a-z0-9]*)+$/;
const CONSTANT = /^[A-Z0-9]+(?:_[A-Z0-9]+)+$/;
const SLUG = /^[a-z0-9]+(?:[_-][a-z0-9]+)+$/;
const DATE_FORMAT = /^[YMDHhmsaAZ/:.,\- ]+$/;

/** Looks like Tailwind/CSS classes: every word has a "-" or ":" ("flex items-center", "md:p-4"). */
export function looksLikeClassNames(text: string): boolean {
  const words = text.trim().split(/\s+/);
  return words.length > 0 && words.every((word) => CSS_TOKEN.test(word) || /^(?:flex|grid|block|hidden|inline|relative|absolute|fixed|sticky|container|truncate|underline|italic|uppercase|lowercase|capitalize|border|rounded|shadow|transition|antialiased|grow|shrink)$/.test(word));
}

export function isTranslatableText(value: string, minLength = 2): boolean {
  const text = value.trim();
  if (text.length < minLength) return false;
  if (!/\p{L}/u.test(text)) return false;
  if (URL_LIKE.test(text) || EMAIL.test(text) || FILE_LIKE.test(text)) return false;
  if (!/\s/.test(text) && (CAMEL.test(text) || CONSTANT.test(text) || SLUG.test(text))) return false;
  if (DATE_FORMAT.test(text) && /[YMD]{2}/.test(text)) return false;
  if (looksLikeClassNames(text)) return false;
  if (/^[A-Za-z]+-\d+$/.test(text)) return false; // ids like "TASK-12"
  if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/.test(text)) return false; // message keys / property paths: "Home.title", "user.name"
  return true;
}

/**
 * Stricter test for strings found in code (not in JSX): "Saved!", "Invalid email" and "Overview" are UI,
 * "active", "POST", "application/json" or "fr-FR" are values the program relies on.
 */
export function isUiString(value: string): boolean {
  const text = value.trim();
  if (!isTranslatableText(text)) return false;
  if (/^[A-Z0-9_\-]+$/.test(text)) return false; // POST, USD, ERROR_CODE
  if (!/\s/.test(text)) {
    if (/[/\\:=&?%{}<>@#|$^*+]/.test(text)) return false; // mime types, paths, selectors
    if (!/^\p{Lu}\p{Ll}/u.test(text)) return false; // single lowercase word: a value, not a label
  }
  return true;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', copy: '©', reg: '®', laquo: '«', raquo: '»' };

/** JSX text as the browser shows it: entities decoded, line breaks and indentation collapsed. */
/**
 * One JSX text child as React renders it: whitespace that contains a line break disappears, other runs
 * become one space ("at\n  <a>" → "at", "  hello  " → " hello "). Not trimmed: the caller joins the pieces.
 */
export function jsxChildText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  if (lines.length === 1) return raw.replace(/[ \t]+/g, ' ');
  return lines
    .map((line, index) => {
      let text = line.replace(/\t/g, ' ');
      if (index > 0) text = text.replace(/^ +/, '');
      if (index < lines.length - 1) text = text.replace(/ +$/, '');
      return text;
    })
    .filter(Boolean)
    .join(' ')
    .replace(/ {2,}/g, ' ');
}

export function normalizeJsxText(raw: string): string {
  return raw
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
      if (code[0] === '#') {
        const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(value) ? String.fromCodePoint(value) : match;
      }
      return ENTITIES[code.toLowerCase()] ?? match;
    })
    .replace(/\s*\n\s*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** "Save your changes!" → "saveYourChanges" (max 40 chars, ASCII only). */
export function toKeyPart(value: string, maxLength = 40): string {
  const words = value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/([a-zA-Z0-9])['’]([a-zA-Z])/g, '$1$2') // let's → lets, doesn't → doesnt
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let key = '';
  for (const [index, word] of words.entries()) {
    const part = index === 0 ? word.toLowerCase() : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    if (key.length + part.length > maxLength) break;
    key += part;
  }
  if (!key) key = 'text';
  return /^\d/.test(key) ? `t${key}` : key;
}

export function capitalize(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

/** "pricing-table" → "PricingTable" */
export function toNamespace(value: string): string {
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(value)) return capitalize(value); // PlanCard stays PlanCard
  const key = toKeyPart(value, 60);
  return capitalize(key);
}
