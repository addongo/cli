import ts from 'typescript';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { addLocalesToRouting, fixRouteTypes, patchNextConfig, runInit } from '../src/commands/init';
import { testsImporting } from '../src/commands/scan';
import { runStatus } from '../src/commands/status';
import { namesToKeep, runTranslate } from '../src/commands/translate';
import { TOKEN_PATTERN } from '../src/translate/icu';

let dir: string;
const cwd = process.cwd();
const output: string[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alinea-cmd-'));
  process.chdir(dir);
  output.length = 0;
  for (const method of ['log', 'warn', 'error'] as const) jest.spyOn(console, method).mockImplementation((...args) => void output.push(args.join(' ')));
  process.env.TRANSLATION_API_KEY = 'test-key';
  process.env.ADDONGO_API_URL = 'http://api.test/api/v1';
  process.env.TRANSLATION_RETRIES = '0';
});

afterEach(() => {
  process.chdir(cwd);
  fs.removeSync(dir);
  jest.restoreAllMocks();
});

// ── init ──────────────────────────────────────────────────────────────

describe('init', () => {
  beforeEach(() => {
    fs.outputJsonSync('package.json', { dependencies: { next: '16.0.0', react: '19.0.0' } });
    fs.outputFileSync('src/app/layout.tsx', 'export default function RootLayout({ children }) { return <html><body>{children}</body></html>; }');
    fs.outputFileSync('src/app/page.tsx', 'export default function Page() { return <h1>Hi</h1>; }');
    fs.outputFileSync('next.config.ts', "import type { NextConfig } from 'next';\nconst nextConfig: NextConfig = {};\nexport default nextConfig;\n");
  });

  it('creates the missing files without touching existing ones', async () => {
    fs.outputJsonSync('messages/en.json', { Home: { title: 'Mine' } });
    await runInit({ locales: 'en,fr', yes: true, install: false });

    expect(fs.readJsonSync('messages/en.json')).toEqual({ Home: { title: 'Mine' } });
    expect(fs.readJsonSync('messages/fr.json')).toEqual({});
    expect(fs.readFileSync('src/i18n/routing.ts', 'utf8')).toContain("locales: ['en', 'fr']");
    expect(fs.readFileSync('src/i18n/request.ts', 'utf8')).toContain('../../messages/${locale}.json');
    expect(fs.readFileSync('src/proxy.ts', 'utf8')).toContain("from './i18n/routing'");
    expect(fs.existsSync('src/middleware.ts')).toBe(false);
    const layout = fs.readFileSync('src/app/[locale]/layout.tsx', 'utf8');
    expect(layout).toMatch(/from ['"]..\/..\/i18n\/routing['"]/);
    expect(layout).toContain('<html lang={locale}>'); // the root layout moved: one lang per language
    expect(layout).toContain('setRequestLocale(locale);'); // Next < 16.3
    expect(fs.existsSync('src/app/layout.tsx')).toBe(false);
    expect(fs.existsSync('src/app/[locale]/page.tsx')).toBe(true);
    expect(fs.existsSync('src/app/page.tsx')).toBe(false);
    const config = fs.readFileSync('next.config.ts', 'utf8');
    expect(config).toContain("import createNextIntlPlugin from 'next-intl/plugin';");
    expect(config).toContain('export default withNextIntl(nextConfig);');
  });

  it('falls back to the default language for keys not translated yet (no MISSING_MESSAGE between scan and translate)', async () => {
    await runInit({ locales: 'en,fr', yes: true, install: false });
    const request = fs.readFileSync('src/i18n/request.ts', 'utf8');
    expect(request).toContain('messages: await loadMessages(locale),');
    expect(request).toContain('function withFallback(');

    // The generated merge, run for real: French wins, English fills the gaps, at any depth.
    const { outputText } = ts.transpileModule(`${request.slice(request.indexOf('function withFallback'))}\nmodule.exports = withFallback;`, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
    const module = { exports: {} as unknown };
    new Function('module', outputText)(module);
    const withFallback = module.exports as (fallback: object, own: object) => object;
    expect(withFallback({ Home: { title: 'Hello', cta: 'Start' }, Footer: { legal: 'Legal' } }, { Home: { title: 'Bonjour' } })).toEqual({
      Home: { title: 'Bonjour', cta: 'Start' },
      Footer: { legal: 'Legal' },
    });
  });

  it('adds the fallback to a request.ts written by an earlier version, never to one written by hand', async () => {
    await runInit({ locales: 'en,fr', yes: true, install: false });
    const generated = fs.readFileSync('src/i18n/request.ts', 'utf8');
    const old = generated.slice(0, generated.indexOf('/** Messages of a language')).replace('messages: await loadMessages(locale),', 'messages: (await import(`../../messages/${locale}.json`)).default,');
    fs.writeFileSync('src/i18n/request.ts', old);
    await runInit({ locales: 'en,fr', yes: true, install: false });
    expect(fs.readFileSync('src/i18n/request.ts', 'utf8')).toContain('function withFallback(');

    const handWritten = "export default async function config() { return { locale: 'en', messages: {} }; }\n";
    fs.writeFileSync('src/i18n/request.ts', handWritten);
    await runInit({ locales: 'en,fr', yes: true, install: false });
    expect(fs.readFileSync('src/i18n/request.ts', 'utf8')).toBe(handWritten);
  });

  it('adds a catch-all route so unknown URLs show the translated not-found page', async () => {
    fs.outputFileSync('src/app/not-found.tsx', 'export default function NotFound() { return <h1>Lost</h1>; }');
    await runInit({ locales: 'en,fr', yes: true, install: false });
    expect(fs.existsSync('src/app/[locale]/not-found.tsx')).toBe(true);
    expect(fs.readFileSync('src/app/[locale]/[...rest]/page.tsx', 'utf8')).toContain('notFound();');
  });

  it('adds no catch-all route with cacheComponents (it could fail the build), and says what to do', async () => {
    fs.outputJsonSync('package.json', { dependencies: { next: '16.4.0', react: '19.0.0' } });
    fs.outputFileSync('next.config.ts', "import type { NextConfig } from 'next';\nconst nextConfig: NextConfig = { cacheComponents: true };\nexport default nextConfig;\n");
    fs.outputFileSync('src/app/not-found.tsx', 'export default function NotFound() { return <h1>Lost</h1>; }');
    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await runInit({ locales: 'en,fr', yes: true, install: false });
    const printed = info.mock.calls.flat().join('\n');
    info.mockRestore();
    expect(fs.existsSync('src/app/[locale]/[...rest]')).toBe(false);
    expect(printed).toContain('global-not-found');
  });

  it('keeps an existing catch-all route and adds none without a not-found page', async () => {
    await runInit({ locales: 'en,fr', yes: true, install: false });
    expect(fs.existsSync('src/app/[locale]/[...rest]')).toBe(false); // no not-found page in this app
    fs.outputFileSync('src/app/[locale]/not-found.tsx', 'export default function NotFound() { return null; }');
    fs.outputFileSync('src/app/[locale]/[[...slug]]/page.tsx', 'export default function Docs() { return null; }');
    await runInit({ locales: 'en,fr', yes: true, install: false });
    expect(fs.existsSync('src/app/[locale]/[...rest]')).toBe(false);
  });

  it('moves route groups with a nested layout, like any other route', async () => {
    fs.outputFileSync('src/app/(app)/layout.tsx', 'export default function AppLayout({ children }) { return <div className="shell">{children}</div>; }');
    fs.outputFileSync('src/app/(app)/dashboard/page.tsx', 'export default function Dashboard() { return <h1>Overview</h1>; }');
    await runInit({ locales: 'en,fr', yes: true, install: false });
    expect(fs.existsSync('src/app/[locale]/(app)/layout.tsx')).toBe(true);
    expect(fs.existsSync('src/app/[locale]/(app)/dashboard/page.tsx')).toBe(true);
    expect(fs.existsSync('src/app/(app)')).toBe(false);
  });

  it('leaves a route group with its own root layout in place, and says so', async () => {
    fs.removeSync('src/app/layout.tsx');
    fs.outputFileSync('src/app/(shop)/layout.tsx', 'export default function ShopLayout({ children }) { return <html><body>{children}</body></html>; }');
    fs.outputFileSync('src/app/(shop)/cart/page.tsx', 'export default function Cart() { return <h1>Cart</h1>; }');
    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await runInit({ locales: 'en,fr', yes: true, install: false });
    const printed = info.mock.calls.flat().join('\n');
    info.mockRestore();
    expect(fs.existsSync('src/app/(shop)/layout.tsx')).toBe(true);
    expect(printed).toContain('(shop) has its own root layout');
  });

  it('is safe to run twice and adds new languages to the routing', async () => {
    await runInit({ locales: 'en,fr', yes: true, install: false });
    const config = fs.readFileSync('next.config.ts', 'utf8');
    await runInit({ locales: 'es', yes: true, install: false });
    expect(fs.readFileSync('next.config.ts', 'utf8')).toBe(config);
    expect(fs.readFileSync('src/i18n/routing.ts', 'utf8')).toContain("locales: ['en', 'fr', 'es']");
    expect(fs.existsSync('messages/es.json')).toBe(true);
  });

  it('imports of moved files follow them: aliases, the root layout and files outside app/', async () => {
    fs.outputJsonSync('tsconfig.json', { compilerOptions: { paths: { '@/*': ['./src/*'] } } });
    fs.outputFileSync('src/app/providers.tsx', 'export const Providers = ({ children }) => children;');
    fs.outputFileSync('src/app/layout.tsx', "import { Providers } from './providers';\nimport './globals.css';\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return <html lang=\"en\"><body><Providers>{children}</Providers></body></html>; }");
    fs.outputFileSync('src/app/(login)/actions.ts', 'export const signOut = () => null;');
    fs.outputFileSync('src/app/page.tsx', "import { signOut } from '@/app/(login)/actions';\nexport default function Page() { signOut(); return null; }");
    fs.outputFileSync('src/components/menu.tsx', "import { signOut } from '../app/(login)/actions';\nimport { x } from '@/app/api/x';\nexport const Menu = () => signOut(x);");
    fs.outputFileSync('src/app/api/x.ts', 'export const x = 1;');
    await runInit({ locales: 'en,fr', yes: true, install: false });
    expect(fs.readFileSync('src/app/[locale]/page.tsx', 'utf8')).toContain("'@/app/[locale]/(login)/actions'");
    const menu = fs.readFileSync('src/components/menu.tsx', 'utf8');
    expect(menu).toContain("'../app/[locale]/(login)/actions'");
    expect(menu).toContain("'@/app/api/x'"); // API routes stay
    const layout = fs.readFileSync('src/app/[locale]/layout.tsx', 'utf8');
    expect(layout).toMatch(/['"].\/providers['"]/);
    expect(layout).toMatch(/['"]..\/globals.css['"]/);
    expect(layout).toContain('params: Promise<{');
  });

  it('dry run changes nothing', async () => {
    await runInit({ locales: 'en,fr', dryRun: true });
    expect(fs.existsSync('src/i18n')).toBe(false);
  });

  it('refuses non-Next.js folders', async () => {
    fs.outputJsonSync('package.json', { dependencies: { react: '19' } });
    await expect(runInit({ locales: 'en', yes: true })).rejects.toThrow('not a Next.js project');
  });

  it('Next ≥ 16.3: moves the root layout and the pages into [locale] and uses next/root-params', async () => {
    fs.outputJsonSync('package.json', { dependencies: { next: '16.4.0' } });
    fs.outputFileSync(
      'src/app/layout.tsx',
      `import type { Metadata } from "next";\nimport "./globals.css";\nexport const metadata: Metadata = { title: "App" };\nexport default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {\n  return (<html lang="en"><body className="antialiased">{children}</body></html>);\n}\n`,
    );
    fs.outputFileSync('src/app/globals.css', 'body{}');
    fs.outputFileSync('src/app/page.tsx', "import styles from './page.module.css';\nimport { Hero } from './_components/Hero';\nexport default function Page() { return <h1 className={styles.x}><Hero /></h1>; }");
    fs.outputFileSync('src/app/page.module.css', '.x{}');
    fs.outputFileSync('src/app/_components/Hero.tsx', 'export function Hero() { return null; }');
    fs.outputFileSync('src/app/blog/[slug]/page.tsx', "import '../../globals.css';\nexport default function Post() { return null; }");
    fs.outputFileSync('src/app/api/hello/route.ts', 'export function GET() {}');
    fs.outputFileSync('src/app/favicon.ico', '');

    await runInit({ locales: 'en,fr', yes: true, install: false });

    expect(fs.existsSync('src/app/layout.tsx')).toBe(false);
    const layout = fs.readFileSync('src/app/[locale]/layout.tsx', 'utf8');
    expect(layout).toContain('import "../globals.css";');
    expect(layout).toContain('export const metadata');
    expect(layout).toContain('const locale = await getLocale();');
    expect(layout).toContain('<html lang={locale}>');
    expect(layout).toMatch(/<body className="antialiased">\s*<NextIntlClientProvider>\{children\}<\/NextIntlClientProvider>\s*<\/body>/);
    expect(layout).toContain('export function generateStaticParams()');
    expect(layout).toContain('from "../../i18n/routing"');
    expect(fs.readFileSync('src/i18n/request.ts', 'utf8')).toContain("import * as rootParams from 'next/root-params';");

    expect(fs.readFileSync('src/app/[locale]/page.tsx', 'utf8')).toContain("import styles from '../page.module.css';");
    expect(fs.readFileSync('src/app/[locale]/page.tsx', 'utf8')).toContain("from './_components/Hero'".replace('./_components', '../_components'));
    expect(fs.readFileSync('src/app/[locale]/blog/[slug]/page.tsx', 'utf8')).toContain("import '../../../globals.css';");
    expect(fs.existsSync('src/app/api/hello/route.ts')).toBe(true);
    expect(fs.existsSync('src/app/favicon.ico')).toBe(true);
    expect(fs.existsSync('src/app/_components/Hero.tsx')).toBe(true);
  });

  it('patches next.config variants', () => {
    expect(patchNextConfig('module.exports = nextConfig;', './src/i18n/request.ts')).toContain('module.exports = withNextIntl(nextConfig);');
    expect(patchNextConfig('export default { reactStrictMode: true };', './i18n/request.ts')).toBeNull();
    expect(patchNextConfig('export default cfg', './lib/i18n.ts')).toContain("createNextIntlPlugin('./lib/i18n.ts')");
    expect(addLocalesToRouting("locales: ['en', \"fr\"],", ['fr', 'de'])).toBe("locales: ['en', 'fr', 'de'],");
    // Nothing to add: the file is left exactly as it is (formatted by Prettier with double quotes here).
    const formatted = 'locales: ["en", "fr", "de"],';
    expect(addLocalesToRouting(formatted, ['en', 'fr', 'de'])).toBe(formatted);
    expect(addLocalesToRouting(formatted, ['it'])).toBe('locales: ["en", "fr", "de", "it"],');
    expect(fixRouteTypes('a: LayoutProps<"/">; b: PageProps<\'/blog/[slug]\'>; c: PageProps<"/[locale]/x">')).toBe('a: LayoutProps<"/[locale]">; b: PageProps<\'/[locale]/blog/[slug]\'>; c: PageProps<"/[locale]/x">');
  });
});

// ── translate ─────────────────────────────────────────────────────────

type Call = { url: string; body: { texts?: string[]; text?: string; source_lang?: string; target_lang?: string } };

function mockApi(options: { remaining?: number; noBatch?: boolean; damage?: string } = {}): Call[] {
  const calls: Call[] = [];
  const reply = (status: number, data: unknown): Response => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const translate = (text: string, target: string): string => {
    if (options.damage && text.includes(options.damage)) return text.replace(TOKEN_PATTERN, '');
    return `[${target}] ${text}`;
  };
  jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url, body });
    expect((init?.headers as Record<string, string>)['X-API-Key']).toBe('test-key');
    if (url.endsWith('/monitoring/quotas')) return reply(200, { total_chars_used: 0, total_chars_limit: options.remaining ?? 100_000 });
    if (url.endsWith('/translate/batch')) {
      if (options.noBatch) return reply(404, { detail: 'Not Found' });
      return reply(200, { results: body.texts.map((text: string) => translate(text, body.target_lang)) });
    }
    if (url.endsWith('/translate/')) return reply(200, { result: translate(body.text, body.target_lang) });
    return reply(404, {});
  });
  return calls;
}

describe('scan', () => {
  it('lists the test files that render a component the scan changed', () => {
    fs.outputFileSync('tsconfig.json', '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }');
    fs.outputFileSync('src/app/page.tsx', 'export default function Page() { return null; }');
    fs.outputFileSync('src/features/status.tsx', 'export function Status() { return <span>Paid</span>; }');
    fs.outputFileSync('src/features/status.test.tsx', "import { Status } from './status';");
    fs.outputFileSync('src/features/other.test.ts', "import { sum } from '@/lib/sum';");
    fs.outputFileSync('src/lib/sum.ts', 'export const sum = 1;');
    fs.outputFileSync('src/features/alias.spec.tsx', "import { Status } from '@/features/status';");
    const found = testsImporting([path.resolve('src/features/status.tsx')]).map((file) => path.relative(process.cwd(), file).split(path.sep).join('/')).sort();
    expect(found).toEqual(['src/features/alias.spec.tsx', 'src/features/status.test.tsx']);
  });
});

describe('translate', () => {
  it('keeps brand, company and people names as written, plus --keep', () => {
    const source = {
      Site: { siteConfig: { name: 'Ledger', tagline: 'Invoicing that gets you paid' } },
      Plans: { team: { name: 'Team plan' } },
      Testimonials: { maya: { author: 'Maya Chen', quote: 'Great tool.' } },
    };
    expect(namesToKeep(source)).toEqual(['Ledger', 'Maya Chen']);
    expect(namesToKeep(source, 'Northwind Studio, Ledger')).toEqual(['Ledger', 'Maya Chen', 'Northwind Studio']);
  });

  beforeEach(() => {
    fs.outputJsonSync('messages/en.json', {
      Home: { title: 'Welcome', greeting: 'Hello {name}', items: '{count, plural, one {# item} other {# items}}' },
      Nav: { home: 'Home', again: 'Welcome' },
    });
    fs.outputJsonSync('messages/fr.json', { Home: { title: 'Bienvenue' }, Old: { key: 'obsolete' } });
  });

  it('translates only missing keys, batches identical texts once and keeps ICU syntax', async () => {
    const calls = mockApi();
    await runTranslate({ from: 'en', to: 'fr,pt-BR', yes: true });

    expect(fs.readJsonSync('messages/fr.json')).toEqual({
      Home: { title: 'Bienvenue', greeting: '[fr] Hello {name}', items: '{count, plural, one {[fr] # item} other {[fr] # items}}' },
      Nav: { home: '[fr] Home', again: '[fr] Welcome' },
    });
    const pt = fs.readJsonSync('messages/pt-BR.json');
    expect(pt.Home.title).toBe('[pt] Welcome');
    expect(pt.Nav.again).toBe('[pt] Welcome');

    const batches = calls.filter((call) => call.url.endsWith('/translate/batch'));
    expect(batches).toHaveLength(2);
    expect(batches[1].body.source_lang).toBe('en');
    expect(batches[1].body.target_lang).toBe('pt'); // the model wants base languages
    expect(new Set(batches[1].body.texts).size).toBe(batches[1].body.texts!.length); // "Welcome" sent once
  });

  it('retranslates a text whose source changed, and status --check fails until then', async () => {
    mockApi();
    await runTranslate({ from: 'en', to: 'fr', yes: true });
    const source = fs.readJsonSync('messages/en.json');
    source.Nav.home = 'Start page';
    fs.writeJsonSync('messages/en.json', source);
    await expect(runStatus({ from: 'en', check: true })).rejects.toThrow('1 outdated');
    await runTranslate({ from: 'en', to: 'fr', yes: true });
    expect(fs.readJsonSync('messages/fr.json').Nav.home).toBe('[fr] Start page');
    expect(fs.readJsonSync('messages/fr.json').Home.title).toBe('Bienvenue');
    await runStatus({ from: 'en', check: true });
  });

  it('does nothing when everything is translated', async () => {
    mockApi();
    await runTranslate({ from: 'en', to: 'fr', yes: true });
    const calls = mockApi();
    await runTranslate({ from: 'en', to: 'fr', yes: true });
    expect(calls).toHaveLength(0);
    expect(output.join('\n')).toContain('Everything is already translated');
  });

  it('stops before translating when the quota is too low', async () => {
    const calls = mockApi({ remaining: 10 });
    await expect(runTranslate({ from: 'en', to: 'fr', yes: true })).rejects.toThrow('characters but only');
    expect(calls.filter((call) => call.url.includes('/translate'))).toHaveLength(0);
  });

  it('falls back to one request per text on older APIs', async () => {
    const calls = mockApi({ noBatch: true });
    await runTranslate({ from: 'en', to: 'fr', yes: true });
    expect(calls.filter((call) => call.url.endsWith('/translate/')).length).toBeGreaterThan(0);
    expect(fs.readJsonSync('messages/fr.json').Nav.home).toBe('[fr] Home');
  });

  it('never writes a translation whose placeholders were damaged', async () => {
    mockApi({ damage: 'Hello' });
    await runTranslate({ from: 'en', to: 'fr', yes: true });
    const fr = fs.readJsonSync('messages/fr.json');
    expect(fr.Home.greeting).toBeUndefined();
    expect(fr.Nav.home).toBe('[fr] Home');
    expect(output.join('\n')).toContain('Home.greeting');
  });

  it('dry run sends nothing', async () => {
    const calls = mockApi();
    await runTranslate({ from: 'en', to: 'fr', dryRun: true });
    expect(calls).toHaveLength(0);
    expect(fs.readJsonSync('messages/fr.json').Old).toBeDefined();
  });

  it('explains a missing API key', async () => {
    delete process.env.TRANSLATION_API_KEY;
    await expect(runTranslate({ from: 'en', to: 'fr', yes: true })).rejects.toThrow('No Addongo API key');
  });
});
