import chalk from 'chalk';
import { CliError, fmt, log } from '../core/log';
import { baseLanguage } from '../core/project';

export interface CheckOptions {
  url?: string;
  /** Exit with code 1 when a problem is found (CI). */
  strict?: boolean;
}

export interface Page {
  url: string;
  status: number;
  lang: string | null;
  title: string;
  description: string;
  canonical: string | null;
  alternates: Array<{ code: string; href: string }>;
  links: string[];
  texts: string[];
}

export interface Finding {
  level: 'error' | 'warning';
  message: string;
  details?: string[];
}

const MAX_PAGES = 12;
const LANGUAGES = new Set('ar bg bn ca cs da de el en es et eu fa fi fr ga gl he hi hr hu hy id is it ja ka kk ko lb lt lv mk ms mt nb nl nn no pl pt ro ru sk sl sq sr sv sw ta th tr uk ur uz vi zh'.split(' '));
/** Country codes often written instead of the language code. */
const WRONG_CODES: Record<string, string> = { cz: 'cs', jp: 'ja', gr: 'el', dk: 'da', ua: 'uk', kr: 'ko', cn: 'zh', se: 'sv' };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (text: string): string =>
  text
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex?: string, dec?: string, name?: string) => {
      const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : null;
      if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      return ENTITIES[name!.toLowerCase()] ?? match;
    })
    .replace(/\s+/g, ' ')
    .trim();

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[match[1].toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? '');
  return out;
}

/** What a crawler reads in the HTML, before any JavaScript runs. */
export function parsePage(html: string, url: string, status = 200): Page {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|template|svg|code|pre)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const tags = (name: string): Array<Record<string, string>> => [...clean.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((match) => attributes(match[0]));
  const links = tags('link');
  const rel = (item: Record<string, string>, value: string): boolean => (item.rel ?? '').toLowerCase().split(/\s+/).includes(value);
  const body = clean.replace(/<head\b[\s\S]*?<\/head\s*>/i, ' ');
  return {
    url,
    status,
    lang: tags('html')[0]?.lang || null,
    title: decode(clean.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? ''),
    description: tags('meta').find((item) => item.name?.toLowerCase() === 'description')?.content ?? '',
    canonical: links.find((item) => rel(item, 'canonical'))?.href ?? null,
    alternates: links.filter((item) => rel(item, 'alternate') && item.hreflang && item.href).map((item) => ({ code: item.hreflang, href: item.href })),
    links: tags('a').flatMap((item) => (item.href ? [item.href] : [])),
    texts: [...new Set(body.split(/<\/?(?!(?:a|b|i|em|strong|span|small|u|mark)\b)[a-z][^>]*>/i).map((part) => decode(part.replace(/<[^>]*>/g, ''))).filter(Boolean))],
  };
}

const absolute = (href: string, base: string): string | null => {
  try {
    const url = new URL(href, base);
    url.hash = '';
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};
const same = (a: string, b: string): boolean => a.replace(/\/$/, '') === b.replace(/\/$/, '');

/** The other languages of a page: its hreflang tags, else links such as /fr or /pt-br. */
export function findVersions(page: Page): Array<{ code: string; url: string }> {
  const found = new Map<string, string>();
  for (const { code, href } of page.alternates) {
    const url = absolute(href, page.url);
    if (url && code.toLowerCase() !== 'x-default' && ![...found.values()].some((item) => same(item, url))) found.set(code, url);
  }
  if (found.size < 2) {
    for (const href of page.links) {
      const url = absolute(href, page.url);
      if (!url || new URL(url).host !== new URL(page.url).host) continue;
      const code = new URL(url).pathname.match(/^\/([a-z]{2}(?:-[a-z]{2})?)\/?$/i)?.[1];
      if (!code || !(LANGUAGES.has(baseLanguage(code)) || WRONG_CODES[code.toLowerCase()])) continue;
      if (![...found.keys()].some((item) => item.toLowerCase() === code.toLowerCase())) found.set(code, url);
    }
  }
  return [...found].map(([code, url]) => ({ code, url }));
}

/** Problems of one language version. `reference` is the page the check started from. */
export function inspect(page: Page, code: string | null, reference: Page): Finding[] {
  const findings: Finding[] = [];
  const add = (level: Finding['level'], message: string, details?: string[]): void => void findings.push({ level, message, details });

  if (page.status >= 400) {
    add('error', `answers ${page.status}`);
    return findings;
  }
  const declared = page.lang ? baseLanguage(page.lang) : null;
  if (!declared) add('error', '<html> has no lang attribute: screen readers and browsers have to guess the language');
  else if (WRONG_CODES[declared]) add('error', `<html lang="${page.lang}"> is not a language code: use "${WRONG_CODES[declared]}"`);
  else if (code && declared !== (WRONG_CODES[baseLanguage(code)] ?? baseLanguage(code))) add('error', `<html lang="${page.lang}"> on the ${code} page: screen readers use the wrong voice`);

  if (code) {
    if (page.alternates.length === 0) add('error', 'no hreflang tags: search engines may not link this page to its other languages');
    else {
      const relative = page.alternates.filter((item) => !/^https?:\/\//i.test(item.href));
      if (relative.length) add('error', `${relative.length} hreflang address(es) are not complete URLs (${relative[0].href}): Google requires https://…`);
      const wrong = page.alternates.filter((item) => WRONG_CODES[item.code.toLowerCase()] || /^en-uk$/i.test(item.code));
      if (wrong.length) add('error', `invalid hreflang code: ${wrong.map((item) => item.code).join(', ')}`);
      if (!page.alternates.some((item) => same(absolute(item.href, page.url) ?? '', page.url))) add('warning', 'its hreflang tags do not list the page itself');
      const other = absolute(reference.url, page.url)!;
      if (page !== reference && !page.alternates.some((item) => same(absolute(item.href, page.url) ?? '', other))) add('warning', `its hreflang tags do not link back to ${reference.url}: search engines can ignore one-way tags`);
    }
  }

  if (page !== reference) {
    const canonical = page.canonical && absolute(page.canonical, page.url);
    if (canonical && same(canonical, absolute(reference.url, page.url)!) && !same(page.url, reference.url)) add('error', `its canonical points to ${canonical}: it asks Google to index the other language instead of this page`);
    if (page.title && page.title === reference.title && /\s/.test(page.title)) add('warning', `same title as ${reference.url}: "${page.title.slice(0, 80)}"`);
    if (page.description && page.description === reference.description) add('warning', 'same meta description as the first page: the search result is not translated');
    const original = new Set(reference.texts);
    // Sentences only: not code samples, copyright lines or lists of names.
    const isSentence = (text: string): boolean => (text.match(/\p{L}{2,}/gu)?.length ?? 0) >= 4 && !/[{}=;<>©@]|\/\/|→/.test(text);
    const kept = page.texts.filter((text) => isSentence(text) && original.has(text));
    if (kept.length) add('warning', `${kept.length} text(s) identical to the first page, probably not translated`, kept.slice(0, 5).map((text) => `"${text.slice(0, 90)}"`));
  }
  if (page.texts.join(' ').length < 200) add('warning', 'almost no text in the HTML: the page is built by JavaScript, so some search and AI crawlers see it empty');
  return findings;
}

async function load(url: string): Promise<Page> {
  const response = await fetch(url, { headers: { 'user-agent': 'addongo-check (+https://addongo.com)', accept: 'text/html' }, signal: AbortSignal.timeout(20_000) });
  const type = response.headers.get('content-type') ?? '';
  if (response.ok && !/html/i.test(type)) throw new Error(`not an HTML page (${type || 'unknown type'})`);
  return parsePage(await response.text(), response.url || url, response.status);
}

export async function runCheck(options: CheckOptions): Promise<void> {
  if (!options.url) throw new CliError('Missing address.', 'Example: addongo check https://example.com');
  const start = absolute(/^https?:\/\//i.test(options.url) ? options.url : `https://${options.url}`, 'https://localhost');
  if (!start) throw new CliError(`Invalid address: ${options.url}`);

  let reference: Page;
  try {
    reference = await load(start);
  } catch (error) {
    throw new CliError(`${start} could not be read: ${(error as Error).message}`);
  }
  if (reference.status >= 400) throw new CliError(`${start} answered ${reference.status}.`, 'The site may be down, or refuse automated visits.');

  const versions = findVersions(reference);
  log.title(`Languages of ${reference.url}`);
  const results: Array<{ code: string; url: string; findings: Finding[] }> = [];
  const own = versions.find((item) => same(item.url, reference.url));
  const others = versions.filter((item) => item !== own && !(reference.lang && !own && baseLanguage(item.code) === baseLanguage(reference.lang)));
  results.push({ code: own?.code ?? reference.lang ?? '?', url: reference.url, findings: inspect(reference, others.length ? own?.code ?? reference.lang : null, reference) });

  for (const version of others.slice(0, MAX_PAGES)) {
    try {
      const page = await load(version.url);
      const findings = same(page.url, reference.url)
        ? [{ level: 'warning' as const, message: `redirects to ${reference.url}: this language could not be checked` }]
        : inspect(page, version.code, reference);
      results.push({ ...version, findings });
    } catch (error) {
      results.push({ ...version, findings: [{ level: 'error', message: `could not be read: ${(error as Error).message}` }] });
    }
  }

  for (const { code, url, findings } of results) {
    log.info(`\n  ${chalk.bold(code.padEnd(6))} ${fmt.path(url)}${findings.length ? '' : ` ${chalk.green('✔')}`}`);
    for (const finding of findings) {
      log.info(`    ${finding.level === 'error' ? chalk.red('✖') : chalk.yellow('!')} ${finding.message}`);
      for (const detail of finding.details ?? []) log.dim(`        ${detail}`);
    }
  }
  if (others.length > MAX_PAGES) log.dim(`\n  ${others.length - MAX_PAGES} other language(s) not checked.`);

  const all = results.flatMap((item) => item.findings);
  const errors = all.filter((item) => item.level === 'error').length;
  if (others.length === 0) log.info('\n  Only one language found (no hreflang tags, no /fr-style links): search engines see a single version of this page.');
  if (all.length || others.length) log.info(all.length ? `\n  ${errors} error(s), ${all.length - errors} warning(s). This checks one page per language, as a crawler reads it.` : '\n  No problem found on this page.');
  if (options.strict && errors > 0) throw new CliError(`${errors} error(s) found.`);
}
