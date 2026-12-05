import fs from 'fs-extra';
import path from 'path';

export const SOURCE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.mts', '.cjs', '.cts'];
const IGNORED_DIRS = new Set(['node_modules', '.next', '.git', 'dist', 'build', 'out', 'coverage', '.turbo', '.vercel']);
const IGNORED_FILES = /\.(?:test|spec|stories|story)\.[cm]?[jt]sx?$|\.d\.ts$/;

export function isSourceFile(file: string): boolean {
  return SOURCE_EXTENSIONS.includes(path.extname(file).toLowerCase()) && !IGNORED_FILES.test(file);
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** All source files of a folder (recursive), sorted. */
export function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  const visit = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) visit(path.join(current, entry.name));
      } else if (entry.isFile() && isSourceFile(entry.name)) {
        files.push(path.join(current, entry.name));
      }
    }
  };
  if (fs.existsSync(dir)) visit(dir);
  return files.sort((a, b) => a.localeCompare(b));
}

export interface PathAliases {
  baseUrl: string;
  paths: Record<string, string[]>;
}

/** compilerOptions.paths of tsconfig.json / jsconfig.json (comments and trailing commas allowed). */
export function loadAliases(cwd = process.cwd()): PathAliases {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = path.join(cwd, name);
    if (!fs.existsSync(file)) continue;
    try {
      const raw = fs
        .readFileSync(file, 'utf8')
        .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_match, string?: string) => string ?? '')
        .replace(/,(\s*[}\]])/g, '$1');
      const options = (JSON.parse(raw) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }).compilerOptions ?? {};
      return { baseUrl: path.resolve(cwd, options.baseUrl ?? '.'), paths: options.paths ?? {} };
    } catch {
      // unreadable config: no aliases
    }
  }
  return { baseUrl: cwd, paths: {} };
}

/** "@/i18n/localize" for a module covered by a tsconfig alias like "@/*": ["./src/*"], else null. */
export function aliasImport(absoluteModule: string, aliases: PathAliases): string | null {
  const target = absoluteModule.replace(/\.(t|j)sx?$/, '');
  for (const [alias, [first]] of Object.entries(aliases.paths)) {
    if (!alias.endsWith('/*') || !first?.endsWith('/*')) continue;
    const rest = path.relative(path.resolve(aliases.baseUrl, first.slice(0, -1)), target);
    if (rest && !rest.startsWith('..') && !path.isAbsolute(rest)) return alias.slice(0, -1) + rest.replace(/\\/g, '/');
  }
  return null;
}

function candidates(base: string): string[] {
  return [base, ...SOURCE_EXTENSIONS.map((ext) => `${base}${ext}`), ...SOURCE_EXTENSIONS.map((ext) => path.join(base, `index${ext}`))];
}

/** Absolute file behind an import ("./x", "@/components/x", tsconfig aliases), or null for packages/assets. */
export function resolveImport(importer: string, specifier: string, aliases: PathAliases, cwd = process.cwd()): string | null {
  if (/\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|json|mp[34]|webm)(?:\?.*)?$/i.test(specifier)) return null;

  const bases: string[] = [];
  if (specifier.startsWith('.')) {
    bases.push(path.resolve(path.dirname(importer), specifier));
  } else {
    for (const [alias, targets] of Object.entries(aliases.paths)) {
      const pattern = new RegExp(`^${alias.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '(.*)')}$`);
      const match = specifier.match(pattern);
      if (match) for (const target of targets) bases.push(path.resolve(aliases.baseUrl, target.replace('*', match[1] ?? '')));
    }
    if (bases.length === 0 && specifier.startsWith('@/')) {
      bases.push(path.resolve(cwd, 'src', specifier.slice(2)), path.resolve(cwd, specifier.slice(2)));
    }
  }

  for (const base of bases) {
    const found = candidates(base).find(isFile);
    if (found && isSourceFile(found)) return found;
  }
  return null;
}
