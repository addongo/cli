import fs from 'fs-extra';
import path from 'path';
import { CliError } from './log';

/** BCP 47-like locale: "en", "fr", "pt-BR", "zh-Hant", "es-419". */
export const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export function isLocale(value: string): boolean {
  return LOCALE_PATTERN.test(value);
}

/** "pt-BR" → "pt", "zh_Hant" → "zh". */
export function baseLanguage(locale: string): string {
  return locale.toLowerCase().split(/[-_]/)[0];
}

export function parseLocaleList(value: string): string[] {
  const locales = value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  const invalid = locales.filter((locale) => !isLocale(locale));
  if (invalid.length > 0) {
    throw new CliError(`Invalid locale code: ${invalid.join(', ')}`, 'Use codes such as en, fr, es, de or pt-BR.');
  }
  return [...new Set(locales)];
}

export interface PackageInfo {
  dependencies: Record<string, string>;
}

export function readPackage(cwd = process.cwd()): PackageInfo | null {
  const file = path.join(cwd, 'package.json');
  if (!fs.existsSync(file)) return null;
  try {
    const pkg = fs.readJsonSync(file) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return { dependencies: { ...pkg.devDependencies, ...pkg.dependencies } };
  } catch {
    return null;
  }
}

export function hasDependency(name: string, cwd = process.cwd()): boolean {
  return Boolean(readPackage(cwd)?.dependencies[name]);
}

/** Version of an installed package (node_modules first, then the package.json range), e.g. [16, 4]. */
export function installedVersion(name: string, cwd = process.cwd()): [number, number] | null {
  let version: string | undefined;
  try {
    version = (fs.readJsonSync(path.join(cwd, 'node_modules', name, 'package.json')) as { version?: string }).version;
  } catch {
    version = readPackage(cwd)?.dependencies[name];
  }
  const match = version?.match(/(\d+)(?:\.(\d+))?/);
  return match ? [Number(match[1]), Number(match[2] ?? 0)] : null;
}

export function versionAtLeast(version: [number, number] | null, major: number, minor = 0): boolean {
  return Boolean(version && (version[0] > major || (version[0] === major && version[1] >= minor)));
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export function detectPackageManager(cwd = process.cwd()): PackageManager {
  if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(cwd, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(cwd, 'bun.lockb')) || fs.existsSync(path.join(cwd, 'bun.lock'))) return 'bun';
  return 'npm';
}

export function installCommand(manager: PackageManager, pkg: string): string[] {
  return manager === 'npm' ? ['npm', 'install', pkg] : [manager, 'add', pkg];
}

/** "src" when the app lives in src/app, "" when it lives in app/. */
export function detectSourceRoot(cwd = process.cwd()): string {
  if (fs.existsSync(path.join(cwd, 'src', 'app'))) return 'src';
  if (fs.existsSync(path.join(cwd, 'app'))) return '';
  return fs.existsSync(path.join(cwd, 'src')) ? 'src' : '';
}

const MESSAGE_DIR_CANDIDATES = ['messages', 'locales', 'src/messages', 'src/locales', 'i18n/messages', 'src/i18n/messages'];

function localeFilesIn(dir: string): string[] {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .filter(isLocale)
    .sort();
}

/** Folder holding <locale>.json files: --dir, then the usual places. */
export function findMessagesDir(explicit?: string, cwd = process.cwd()): string | null {
  if (explicit) {
    const dir = path.resolve(cwd, explicit);
    if (!fs.existsSync(dir)) throw new CliError(`Folder not found: ${explicit}`);
    return dir;
  }
  for (const candidate of MESSAGE_DIR_CANDIDATES) {
    const dir = path.join(cwd, candidate);
    if (localeFilesIn(dir).length > 0) return dir;
  }
  return null;
}

export function listLocales(messagesDir: string): string[] {
  return localeFilesIn(messagesDir);
}

/** defaultLocale declared in the next-intl routing file, if any. */
export function readRouting(cwd = process.cwd()): { file: string; locales: string[]; defaultLocale?: string } | null {
  for (const root of ['src', '']) {
    for (const name of ['routing.ts', 'routing.js', 'config.ts']) {
      const file = path.join(cwd, root, 'i18n', name);
      if (!fs.existsSync(file)) continue;
      const source = fs.readFileSync(file, 'utf8');
      const locales = source.match(/locales\s*:\s*\[([^\]]*)\]/)?.[1]
        .split(',')
        .map((item) => item.replace(/['"`\s]/g, ''))
        .filter(Boolean) ?? [];
      const defaultLocale = source.match(/defaultLocale\s*:\s*['"`]([^'"`]+)['"`]/)?.[1];
      return { file, locales, defaultLocale };
    }
  }
  return null;
}
