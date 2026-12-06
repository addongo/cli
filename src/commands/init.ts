import chalk from 'chalk';
import { spawnSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import { formatSource } from '../core/format';
import { writeFileAtomic, writeJsonAtomic } from '../core/files';
import { CliError, fmt, log } from '../core/log';
import {
  detectPackageManager,
  detectSourceRoot,
  hasDependency,
  installCommand,
  installedVersion,
  parseLocaleList,
  readPackage,
  readRouting,
  versionAtLeast,
} from '../core/project';
import { askConfirm, askText } from '../core/prompt';
import { convertRootLayout } from '../init/layout';
import { localizeNavigation, usesTypedRoutes } from '../init/navigation';
import { aliasImport, listSourceFiles, loadAliases, PathAliases } from '../scan/resolve';

export interface InitOptions {
  locales?: string;
  defaultLocale?: string;
  dir?: string;
  install?: boolean;
  dryRun?: boolean;
  yes?: boolean;
}

type Status = 'create' | 'update' | 'move' | 'skip' | 'manual';
type Action = { file: string; status: Status; note?: string; write?: () => Promise<void> };

const rel = (file: string): string => path.relative(process.cwd(), file).replace(/\\/g, '/');

/** Import path from one file to another, without extension ("../../i18n/routing"). */
function importPath(fromFile: string, toFile: string): string {
  const aliased = aliasImport(toFile, loadAliases());
  if (aliased) return aliased; // "@/i18n/routing"
  let result = path.relative(path.dirname(fromFile), toFile).replace(/\\/g, '/').replace(/\.(t|j)sx?$/, '');
  if (!result.startsWith('.')) result = `./${result}`;
  return result;
}

const messagesLoader = (messagesImport: string): string => `(await import(\`${messagesImport}/\${locale}.json\`)).default`;

/**
 * Loads the messages of a language completed with those of the default language: a key that `addongo scan` just
 * added, or that could not be translated, shows the source text instead of a MISSING_MESSAGE error.
 */
export const fallbackMessages = (messagesImport: string): string => `
/** Messages of a language, completed with the default language's for keys not translated yet. */
async function loadMessages(locale: string): Promise<Messages> {
  const own = (await import(\`${messagesImport}/\${locale}.json\`)).default as Messages;
  if (locale === routing.defaultLocale) return own;
  const fallback = (await import(\`${messagesImport}/\${routing.defaultLocale}.json\`)).default as Messages;
  return withFallback(fallback, own);
}

/** What the language has wins; everything else comes from the default language. */
function withFallback(fallback: Messages, own: Messages): Messages {
  const result: Messages = { ...fallback };
  for (const [key, value] of Object.entries(own)) {
    const base = result[key];
    const nested = typeof value === 'object' && value !== null && typeof base === 'object' && base !== null;
    result[key] = nested ? withFallback(base as Messages, value as Messages) : value;
  }
  return result;
}

type Messages = Record<string, unknown>;
`;

export const templates = {
  routing: (locales: string[], defaultLocale: string): string => `import { defineRouting } from 'next-intl/routing';

export const routing = defineRouting({
  locales: [${locales.map((locale) => `'${locale}'`).join(', ')}],
  defaultLocale: '${defaultLocale}',
});
`,

  navigation: (): string => `import { createNavigation } from 'next-intl/navigation';
import type { ComponentProps } from 'react';
import { routing } from './routing';

// Locale-aware versions of Link, redirect, usePathname and useRouter.
export const { Link, redirect, usePathname, useRouter, getPathname } = createNavigation(routing);

/** A path without the language prefix ("/pricing"), as Link, useRouter and usePathname use it. */
export type Pathname = Extract<ComponentProps<typeof Link>['href'], string>;
`,

  /** Next.js ≥ 16.3: the locale comes from the [locale] segment through next/root-params (static rendering, cacheComponents). */
  requestRootParams: (messagesImport: string): string => `import { hasLocale } from 'next-intl';
import { getRequestConfig } from 'next-intl/server';
import { notFound } from 'next/navigation';
import * as rootParams from 'next/root-params';
import { routing } from './routing';

export default getRequestConfig(async ({ locale }) => {
  // An explicit locale (getTranslations({ locale })) wins: needed in Server Actions and Route Handlers.
  if (!locale) {
    const param = await rootParams.locale();
    if (!hasLocale(routing.locales, param)) notFound();
    locale = param;
  }

  return {
    locale,
    messages: await loadMessages(locale),
  };
});
${fallbackMessages(messagesImport)}`,

  /** Next.js < 16.3 */
  request: (messagesImport: string): string => `import { hasLocale } from 'next-intl';
import { getRequestConfig } from 'next-intl/server';
import { routing } from './routing';

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;

  return {
    locale,
    messages: await loadMessages(locale),
  };
});
${fallbackMessages(messagesImport)}`,

  /** app/[locale]/[...rest]/page.tsx: without it, an unknown URL shows Next's default 404 instead of yours. */
  catchAll: (): string => `import { notFound } from 'next/navigation';

// Unknown URLs inside a language (/fr/unknown) show app/[locale]/not-found, in that language.
export default function CatchAllPage() {
  notFound();
}
`,

  proxy: (routingImport: string): string => `import createMiddleware from 'next-intl/middleware';
import { routing } from '${routingImport}';

export default createMiddleware(routing);

export const config = {
  // Every path except API routes, Next.js internals and files with an extension.
  matcher: '/((?!api|trpc|_next|_vercel|.*\\\\..*).*)',
};
`,

  /** Root layout for app/[locale] (Next.js ≥ 16.3, no app/layout.tsx). */
  rootLayout: (routingImport: string): string => `import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';
import { routing } from '${routingImport}';

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();

  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
`,

  /** Next.js < 16.3: [locale]/layout.tsx below (or instead of) app/layout.tsx. */
  layout: (routingImport: string, withHtml: boolean): string => `import type { ReactNode } from 'react';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { routing } from '${routingImport}';

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  return (
${withHtml
    ? `    <html lang={locale}>
      <body>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>`
    : '    <NextIntlClientProvider>{children}</NextIntlClientProvider>'}
  );
}
`,
};

/** createNextIntlPlugin() finds ./i18n/request.ts and ./src/i18n/request.ts by itself. */
function pluginArg(requestPath: string): string {
  return requestPath === './src/i18n/request.ts' || requestPath === './i18n/request.ts' ? '' : `'${requestPath}'`;
}

/** Adds createNextIntlPlugin to next.config when the file has a simple `export default x` / `module.exports = x`. */
export function patchNextConfig(source: string, requestPath: string): string | null {
  if (source.includes('next-intl/plugin')) return source;
  const arg = pluginArg(requestPath);
  const esm = source.match(/export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m);
  if (esm) {
    const withImport = `import createNextIntlPlugin from 'next-intl/plugin';\n${source}`;
    return withImport.replace(esm[0], `const withNextIntl = createNextIntlPlugin(${arg});\nexport default withNextIntl(${esm[1]});\n`);
  }
  const cjs = source.match(/module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/m);
  if (cjs) {
    const withRequire = `const createNextIntlPlugin = require('next-intl/plugin');\n${source}`;
    return withRequire.replace(cjs[0], `const withNextIntl = createNextIntlPlugin(${arg});\nmodule.exports = withNextIntl(${cjs[1]});\n`);
  }
  return null;
}

/** Adds locales to an existing `locales: [...]` declaration. */
export function addLocalesToRouting(source: string, locales: string[]): string {
  return source.replace(/locales\s*:\s*\[([^\]]*)\]/, (match, list: string) => {
    const current = list.split(',').map((item) => item.replace(/['"`\s]/g, '')).filter(Boolean);
    const missing = locales.filter((locale) => !current.includes(locale));
    if (missing.length === 0) return match; // nothing to add: keep the file exactly as it is
    const quote = list.match(/['"`]/)?.[0] ?? "'"; // the project's quote style (first item)
    return `locales: [${[...current, ...missing].map((locale) => `${quote}${locale}${quote}`).join(', ')}]`;
  });
}

/** Files that must stay at the root of app/ (metadata files, API routes, global pages). */
const STAY_AT_ROOT = /^(api|_.*|\[locale\]|favicon\.ico|globals?\.css|.*\.css|(icon|apple-icon|opengraph-image|twitter-image)(\d*)\.\w+|(robots|sitemap|manifest)\.\w+|global-error\.\w+|global-not-found\.\w+|layout\.\w+)$/;

/** Pages and route folders of app/ that belong in app/[locale]/. Route groups with their own root layout stay. */
/** The layout file of a folder, if any. */
const layoutIn = (dir: string): string | undefined => {
  const name = fs.readdirSync(dir).find((file) => /^layout\.[jt]sx?$/.test(file));
  return name && path.join(dir, name);
};

/**
 * A route group whose layout is a root layout ((shop)/layout.tsx with its own <html>, when app/ has no
 * layout of its own): an app with several root layouts, set up by hand. Any other group is a nested layout.
 */
export function isRootLayoutGroup(appDir: string, name: string): boolean {
  const full = path.join(appDir, name);
  if (!/^\(.*\)$/.test(name) || !fs.statSync(full).isDirectory()) return false;
  const layout = layoutIn(full);
  if (!layout) return false;
  return !layoutIn(appDir) || /<html[\s>]/.test(fs.readFileSync(layout, 'utf8'));
}

export function routesToMove(appDir: string): string[] {
  if (!fs.existsSync(appDir)) return [];
  return fs.readdirSync(appDir).filter((name) => {
    if (STAY_AT_ROOT.test(name)) return false;
    if (fs.statSync(path.join(appDir, name)).isDirectory()) return !isRootLayoutGroup(appDir, name);
    return /\.(tsx|jsx|ts|js|mdx)$/.test(name);
  });
}

const IMPORT_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]*)\2/g;

/**
 * After app/x moved to app/[locale]/x, rewrites relative imports that point outside the moved files
 * ("./page.module.css" → "../page.module.css"). Imports between moved files stay as they are.
 */
export function fixRelativeImports(source: string, oldFile: string, newFile: string, isMoved: (absolute: string) => boolean): string {
  return source.replace(IMPORT_SPECIFIER, (match, prefix: string, quote: string, specifier: string) => {
    const target = path.resolve(path.dirname(oldFile), specifier);
    if (isMoved(target)) return match;
    let updated = path.relative(path.dirname(newFile), target).replace(/\\/g, '/');
    if (!updated.startsWith('.')) updated = `./${updated}`;
    if (specifier.endsWith('/') && !updated.endsWith('/')) updated += '/';
    return `${prefix}${quote}${updated}${quote}`;
  });
}

/** Next's typed route helpers follow the move: PageProps<'/pricing'> → PageProps<'/[locale]/pricing'>. */
export function fixRouteTypes(source: string): string {
  return source.replace(/\b(PageProps|LayoutProps|RouteContext)<\s*(['"`])(\/[^'"`]*)\2\s*>/g, (match, helper: string, quote: string, route: string) =>
    route.startsWith('/[locale]') ? match : `${helper}<${quote}/[locale]${route === '/' ? '' : route}${quote}>`,
  );
}

function listFiles(target: string): string[] {
  if (!fs.statSync(target).isDirectory()) return [target];
  return fs.readdirSync(target).flatMap((name) => listFiles(path.join(target, name)));
}

/** Any import, dynamic import, require or test mock: prefix, quote, specifier. */
const ANY_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|\b[mM]ock\s*\(\s*)(['"])([^'"\n]+)\2/g;

/** Path an alias such as "@/app/(login)/actions" stands for (the file may have moved already), or null. */
function aliasTarget(specifier: string, aliases: PathAliases): string | null {
  for (const [alias, [first]] of Object.entries(aliases.paths)) {
    if (!alias.endsWith('/*') || !first?.endsWith('/*') || !specifier.startsWith(alias.slice(0, -1))) continue;
    return path.resolve(aliases.baseUrl, first.slice(0, -1), specifier.slice(alias.length - 1));
  }
  return null;
}

/** Imports of moved files follow them: "@/app/login/actions" → "@/app/[locale]/login/actions", also from files outside app/. */
export function fixImportsOfMoved(source: string, file: string, appDir: string, aliases: PathAliases, isMoved: (absolute: string) => boolean): string {
  return source.replace(ANY_SPECIFIER, (match, prefix: string, quote: string, specifier: string) => {
    const relative = specifier.startsWith('.');
    const target = relative ? path.resolve(path.dirname(file), specifier) : aliasTarget(specifier, aliases);
    if (!target || !isMoved(target)) return match;
    const tail = path.relative(appDir, target).replace(/\\/g, '/');
    if (relative) {
      const updated = path.relative(path.dirname(file), path.join(appDir, '[locale]', tail)).replace(/\\/g, '/');
      return `${prefix}${quote}${updated.startsWith('.') ? updated : `./${updated}`}${quote}`;
    }
    const updated = specifier.endsWith(tail) ? `${specifier.slice(0, -tail.length)}[locale]/${tail}` : null;
    return updated ? `${prefix}${quote}${updated}${quote}` : match;
  });
}

const SKIPPED_FOLDERS = /^(node_modules|dist|build|out|coverage|\..*)$/;
function projectFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_FOLDERS.test(entry.name) ? [] : projectFiles(full);
    return /\.(tsx?|jsx?|mdx?|mjs|cjs)$/.test(entry.name) ? [full] : [];
  });
}

/** Moves app/<name> entries into app/[locale]/ and fixes the imports, theirs and those that point to them. */
async function moveRoutes(appDir: string, localeDir: string, names: string[]): Promise<void> {
  const moved = names.map((name) => path.join(appDir, name));
  // "./foo" points to a moved entry when it is that entry, inside it, or the extensionless name of a moved file.
  const isMoved = (absolute: string): boolean =>
    moved.some((item) => absolute === item || absolute.startsWith(`${item}${path.sep}`) || item.startsWith(`${absolute}.`));
  for (const from of moved) {
    const to = path.join(localeDir, path.relative(appDir, from));
    const files = listFiles(from).filter((file) => /\.(tsx?|jsx?|mdx?|mjs|cjs)$/.test(file));
    await fs.move(from, to);
    for (const oldFile of files) {
      const newFile = path.join(to, path.relative(from, oldFile));
      const source = await fs.readFile(newFile, 'utf8');
      const updated = fixRouteTypes(fixRelativeImports(source, oldFile, newFile, isMoved));
      if (updated !== source) await fs.writeFile(newFile, updated, 'utf8');
    }
  }
  const aliases = loadAliases();
  for (const file of projectFiles(process.cwd())) {
    const source = await fs.readFile(file, 'utf8');
    const updated = fixImportsOfMoved(source, file, appDir, aliases, isMoved);
    if (updated !== source) await fs.writeFile(file, updated, 'utf8');
  }
}


export async function runInit(options: InitOptions): Promise<void> {
  const cwd = process.cwd();
  const pkg = readPackage(cwd);
  if (!pkg) throw new CliError('No package.json here.', 'Run `addongo init` at the root of your Next.js project.');
  if (!pkg.dependencies.next) throw new CliError('This is not a Next.js project (no "next" dependency).', 'Addongo sets up next-intl for Next.js App Router projects.');

  const root = detectSourceRoot(cwd);
  const appDir = path.join(cwd, root, 'app');
  if (!fs.existsSync(appDir)) throw new CliError(`No ${rel(appDir)} folder: Addongo supports the App Router only.`);

  const routing = readRouting(cwd);
  const locales = parseLocaleList(
    options.locales ??
      (await askText('Languages of your site (comma separated, first = default):', '--locales <list>', {
        default: routing?.locales.length ? routing.locales.join(', ') : 'en, fr',
        validate: (value) => {
          try {
            return parseLocaleList(value).length > 0 || 'Enter at least one language.';
          } catch (error) {
            return (error as Error).message;
          }
        },
      })),
  );
  if (locales.length === 0) throw new CliError('Give at least one language with --locales en,fr.');
  const defaultLocale = options.defaultLocale ?? routing?.defaultLocale ?? locales[0];
  if (!locales.includes(defaultLocale)) locales.unshift(defaultLocale);

  const next = installedVersion('next', cwd);
  const useRootParams = versionAtLeast(next, 16, 3);
  const i18nDir = path.join(cwd, root, 'i18n');
  const messagesDir = path.resolve(cwd, options.dir ?? 'messages');
  const routingFile = routing?.file ?? path.join(i18nDir, 'routing.ts');
  const requestFile = path.join(i18nDir, 'request.ts');
  const proxyFile = path.join(cwd, root, versionAtLeast(next, 16) ? 'proxy.ts' : 'middleware.ts');
  const existingProxy = ['proxy.ts', 'proxy.js', 'middleware.ts', 'middleware.js'].map((name) => path.join(cwd, root, name)).find((file) => fs.existsSync(file));
  const localeDir = path.join(appDir, '[locale]');
  const localeLayout = path.join(localeDir, 'layout.tsx');
  const rootLayout = ['layout.tsx', 'layout.jsx', 'layout.js'].map((name) => path.join(appDir, name)).find((file) => fs.existsSync(file));
  const firstSetup = !fs.existsSync(localeDir);

  const actions: Action[] = [];
  const todo: string[] = [];
  const createIfMissing = (file: string, content: () => string, note?: string): void => {
    if (fs.existsSync(file)) actions.push({ file, status: 'skip', note: 'already exists' });
    else actions.push({ file, status: 'create', note, write: async () => writeFileAtomic(file, await formatSource(content(), file)) });
  };

  // i18n config
  if (routing) {
    const source = fs.readFileSync(routing.file, 'utf8');
    const updated = addLocalesToRouting(source, locales);
    if (updated !== source) actions.push({ file: routing.file, status: 'update', note: 'languages added', write: async () => writeFileAtomic(routing.file, await formatSource(updated, routing.file)) });
    else actions.push({ file: routing.file, status: 'skip', note: 'languages already listed' });
  } else {
    createIfMissing(routingFile, () => templates.routing(locales, defaultLocale));
  }
  createIfMissing(path.join(i18nDir, 'navigation.ts'), templates.navigation);
  const messagesImport = importPath(requestFile, path.join(messagesDir, 'x')).replace(/\/x$/, '');
  const oldLoader = `messages: ${messagesLoader(messagesImport)},`;
  const requestSource = fs.existsSync(requestFile) ? fs.readFileSync(requestFile, 'utf8') : null;
  if (requestSource?.includes(oldLoader) && !requestSource.includes('withFallback')) {
    // Written by an earlier version of this CLI: add the fallback to the default language.
    const updated = `${requestSource.replace(oldLoader, 'messages: await loadMessages(locale),').trimEnd()}\n${fallbackMessages(messagesImport)}`;
    actions.push({ file: requestFile, status: 'update', note: `missing translations fall back to ${defaultLocale}`, write: async () => writeFileAtomic(requestFile, await formatSource(updated, requestFile)) });
  } else {
    createIfMissing(requestFile, () => (useRootParams ? templates.requestRootParams(messagesImport) : templates.request(messagesImport)), useRootParams ? 'locale read with next/root-params' : undefined);
  }

  // Proxy (middleware before Next 16)
  if (existingProxy) {
    const content = fs.readFileSync(existingProxy, 'utf8');
    if (content.includes('next-intl')) actions.push({ file: existingProxy, status: 'skip', note: 'already uses next-intl' });
    else {
      actions.push({ file: existingProxy, status: 'manual' });
      todo.push(`${rel(existingProxy)}: add next-intl's createMiddleware(routing) to your existing ${path.basename(existingProxy)}. If it protects pages, its paths must accept a language: /dashboard is now also /${locales.find((item) => item !== defaultLocale) ?? defaultLocale}/dashboard, which a check on "/dashboard" lets through`);
    }
  } else {
    createIfMissing(proxyFile, () => templates.proxy(importPath(proxyFile, routingFile)));
  }

  // Layout and pages
  if (fs.existsSync(localeLayout)) {
    actions.push({ file: localeLayout, status: 'skip', note: 'already exists' });
  } else if (rootLayout && (useRootParams || (firstSetup && convertRootLayout(fs.readFileSync(rootLayout, 'utf8'), rootLayout, localeLayout, routingFile, true)))) {
    // app/[locale]/layout.tsx becomes the root layout, so each language gets its own <html lang>.
    const converted = convertRootLayout(fs.readFileSync(rootLayout, 'utf8'), rootLayout, localeLayout, routingFile, !useRootParams);
    if (converted) {
      actions.push({
        file: localeLayout,
        status: 'move',
        note: `from ${rel(rootLayout)}, with <html lang={locale}> and NextIntlClientProvider`,
        write: async () => {
          await writeFileAtomic(localeLayout, await formatSource(fixRouteTypes(converted), localeLayout));
          await fs.remove(rootLayout);
        },
      });
    } else {
      actions.push({ file: rootLayout, status: 'manual' });
      todo.push(`move ${rel(rootLayout)} to ${rel(localeLayout)}, use <html lang={locale}> (getLocale() from next-intl/server) and wrap {children} in <NextIntlClientProvider>`);
    }
  } else {
    const content = useRootParams ? templates.rootLayout(importPath(localeLayout, routingFile)) : templates.layout(importPath(localeLayout, routingFile), !rootLayout);
    createIfMissing(localeLayout, () => content, rootLayout && !useRootParams ? `inside ${rel(rootLayout)}` : undefined);
  }

  // Unknown URLs (/fr/unknown) only reach app/[locale]/not-found through a catch-all route that calls notFound().
  const notFoundFile = /^not-found\.[jt]sx?$/;
  const hasNotFound = [appDir, localeDir].some((dir) => fs.existsSync(dir) && fs.readdirSync(dir).some((name) => notFoundFile.test(name)));
  const hasCatchAll = [appDir, localeDir].some((dir) => fs.existsSync(dir) && fs.readdirSync(dir).some((name) => /^\[\[?\.\.\./.test(name)));
  const configSource = ['next.config.ts', 'next.config.mjs', 'next.config.js'].map((name) => path.join(cwd, name)).find((file) => fs.existsSync(file));
  // With cacheComponents, a catch-all route is rendered per request and any usePathname()/useSearchParams() of
  // the layout outside <Suspense> would fail the build: point to global-not-found instead of adding it.
  const cacheComponents = !!configSource && /\bcacheComponents\s*:\s*true\b/.test(fs.readFileSync(configSource, 'utf8'));
  if (hasNotFound && !hasCatchAll && !cacheComponents) {
    createIfMissing(path.join(localeDir, '[...rest]', 'page.tsx'), templates.catchAll, 'unknown URLs show your translated not-found page');
  } else if (hasNotFound && !hasCatchAll && firstSetup && useRootParams) {
    todo.push('unknown URLs (/fr/unknown) now show Next.js\'s default 404: with cacheComponents, add app/global-not-found.tsx (experimental.globalNotFound in next.config) to keep your own page');
  }

  if (firstSetup) {
    for (const group of fs.readdirSync(appDir).filter((name) => isRootLayoutGroup(appDir, name))) {
      todo.push(`${rel(path.join(appDir, group))} has its own root layout: move it into ${rel(localeDir)}/ by hand (with <html lang={locale}>) so its pages get a language`);
    }
    const names = routesToMove(appDir);
    names.forEach((name, index) => {
      const from = path.join(appDir, name);
      actions.push({
        file: path.join(localeDir, name),
        status: 'move',
        note: `from ${rel(from)}`,
        // All routes are moved together so imports between them stay correct.
        write: index === 0 ? () => moveRoutes(appDir, localeDir, names) : undefined,
      });
    });
  }

  // next.config
  const nextConfig = ['next.config.ts', 'next.config.mjs', 'next.config.js'].map((name) => path.join(cwd, name)).find((file) => fs.existsSync(file));
  const requestRel = `./${rel(requestFile)}`;
  if (!nextConfig) {
    const file = path.join(cwd, 'next.config.ts');
    actions.push({
      file,
      status: 'create',
      write: async () => writeFileAtomic(file, await formatSource(`import type { NextConfig } from 'next';\nimport createNextIntlPlugin from 'next-intl/plugin';\n\nconst withNextIntl = createNextIntlPlugin(${pluginArg(requestRel)});\n\nconst nextConfig: NextConfig = {};\n\nexport default withNextIntl(nextConfig);\n`, file)),
    });
  } else {
    const source = fs.readFileSync(nextConfig, 'utf8');
    const patched = patchNextConfig(source, requestRel);
    if (patched === source) actions.push({ file: nextConfig, status: 'skip', note: 'already uses next-intl' });
    else if (patched) actions.push({ file: nextConfig, status: 'update', note: 'next-intl plugin added', write: async () => writeFileAtomic(nextConfig, await formatSource(patched, nextConfig)) });
    else {
      actions.push({ file: nextConfig, status: 'manual' });
      todo.push(`${rel(nextConfig)}: wrap your config with createNextIntlPlugin() from next-intl/plugin`);
    }
  }

  // Locale-aware navigation: Link and usePathname/useRouter from i18n/navigation (after the routes moved).
  const navigationFile = path.join(i18nDir, 'navigation.ts');
  const navigationSource = fs.existsSync(navigationFile) ? fs.readFileSync(navigationFile, 'utf8') : null;
  if (navigationSource !== null && !navigationSource.includes('createNavigation')) {
    todo.push(`${rel(navigationFile)} does not use createNavigation(): import Link, usePathname and useRouter from next-intl's navigation so links keep the language`);
  } else {
    const typedRoutes = usesTypedRoutes(nextConfig ? fs.readFileSync(nextConfig, 'utf8') : null) && (navigationSource === null || /\bPathname\b/.test(navigationSource));
    const aliases = loadAliases(cwd);
    const moduleFor = (file: string): string => aliasImport(navigationFile, aliases) ?? importPath(file, navigationFile);
    const sourceFiles = (): string[] => listSourceFiles(path.join(cwd, root)).filter((file) => !file.startsWith(i18nDir + path.sep) && !/[\\/](proxy|middleware)\.[cm]?[jt]s$/.test(file));
    const planned = sourceFiles().flatMap((file) => localizeNavigation(fs.readFileSync(file, 'utf8'), moduleFor(file), typedRoutes) ?? []);
    if (planned.length > 0) {
      const names = [...new Set(planned.flatMap((rewrite) => rewrite.changed))].join(', ');
      actions.push({
        file: path.join(cwd, root),
        status: 'update',
        note: `${planned.length} file(s): ${names} now come from ${aliasImport(navigationFile, aliases) ?? rel(navigationFile)} (links keep the language)`,
        write: async () => {
          for (const file of sourceFiles()) {
            const rewrite = localizeNavigation(fs.readFileSync(file, 'utf8'), moduleFor(file), typedRoutes);
            if (rewrite) await writeFileAtomic(file, await formatSource(rewrite.code, file));
          }
        },
      });
      if (['@testing-library/react', 'vitest', 'jest'].some((name) => hasDependency(name, cwd))) todo.push('tests that render components using Link, usePathname or useRouter now need a <NextIntlClientProvider locale="en" messages={…}> around them');
      if (hasDependency('vitest', cwd)) todo.push("vitest.config: add test: { server: { deps: { inline: ['next-intl'] } } } so Vitest can load next-intl's navigation");
    }
  }

  // Messages
  for (const locale of locales) {
    const file = path.join(messagesDir, `${locale}.json`);
    if (fs.existsSync(file)) actions.push({ file, status: 'skip', note: 'already exists' });
    else actions.push({ file, status: 'create', write: () => writeJsonAtomic(file, {}) });
  }

  // Summary
  const hasNextIntl = hasDependency('next-intl', cwd);
  const manager = detectPackageManager(cwd);
  const install = installCommand(manager, 'next-intl');
  log.title(`Set up next-intl (${locales.join(', ')} — default ${defaultLocale})`);
  const icons: Record<Status, string> = {
    create: chalk.green('+ create'),
    update: chalk.cyan('~ update'),
    move: chalk.cyan('→ move  '),
    skip: chalk.dim('= keep  '),
    manual: chalk.yellow('! to do '),
  };
  if (!hasNextIntl) log.info(`  ${chalk.green('+ install')} next-intl ${chalk.dim(`(${install.join(' ')})`)}`);
  for (const action of actions) log.info(`  ${icons[action.status]} ${rel(action.file)}${action.note ? chalk.dim(` — ${action.note}`) : ''}`);

  if (options.dryRun) {
    log.info('\nDry run: nothing was changed.');
    return;
  }
  if (!(await askConfirm('Apply these changes?', Boolean(options.yes)))) {
    log.info('Cancelled.');
    return;
  }

  if (!hasNextIntl && options.install !== false) {
    log.step(`Installing next-intl with ${manager}…`);
    // Fixed command (no user input): run through the shell so npm.cmd / pnpm.cmd work on Windows.
    const result = spawnSync(install.join(' '), { stdio: 'inherit', shell: true });
    if (result.status !== 0) throw new CliError('Installing next-intl failed.', `Run \`${install.join(' ')}\` yourself, then \`addongo init\` again.`);
  }
  for (const action of actions) if (action.write) await action.write();

  log.success('next-intl is set up.');
  if (!firstSetup && routesToMove(appDir).some((name) => /^page\./.test(name))) {
    todo.push(`move the pages still in ${rel(appDir)}/ into ${rel(localeDir)}/ so each language gets its own URL (/en, /fr…)`);
  }
  if (todo.length > 0) {
    log.info('\nStill to do by hand:');
    for (const item of todo) log.info(`  ${chalk.yellow('•')} ${item}`);
  }
  log.info(`\nNext: ${fmt.code('addongo scan')} to extract the texts of your pages, then ${fmt.code('addongo translate')}.`);
}
