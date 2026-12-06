import chalk from 'chalk';
import { spawnSync } from 'child_process';
import fs from 'fs-extra';
import path from 'path';
import { flatten, JsonObject, readJsonObject, setDeep, writeFileAtomic, writeJsonAtomic } from '../core/files';
import { CliError, fmt, log } from '../core/log';
import { formatSource } from '../core/format';
import { detectSourceRoot, findMessagesDir, hasDependency, isLocale, listLocales, readRouting } from '../core/project';
import { askChoice, askConfirm, isInteractive } from '../core/prompt';
import { isSourceFile, listSourceFiles, loadAliases, resolveImport } from '../scan/resolve';
import { ACTION_SOURCE, LOCALIZE_SOURCE, scanProject } from '../scan/scanner';

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const IMPORTS = /\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Test files of the project that import one of these files: they need next-intl's provider now. */
export function testsImporting(files: string[], cwd = process.cwd()): string[] {
  const changed = new Set(files.map((file) => path.resolve(file)));
  const aliases = loadAliases(cwd);
  const tests: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') visit(full);
      } else if (TEST_FILE.test(entry.name)) {
        const source = fs.readFileSync(full, 'utf8');
        const imports = [...source.matchAll(IMPORTS)].map((match) => match[1] ?? match[2]);
        if (imports.some((specifier) => changed.has(resolveImport(full, specifier, aliases, cwd) ?? ''))) tests.push(full);
      }
    }
  };
  visit(path.resolve(cwd, detectSourceRoot(cwd)));
  return tests;
}

export interface ScanCommandOptions {
  entries: string[];
  locale?: string;
  dir?: string;
  follow?: boolean;
  props?: string;
  /** Fail when texts are left untranslated (CI). */
  strict?: boolean;
  stableKeys?: boolean;
  dryRun?: boolean;
  yes?: boolean;
}

const rel = (file: string): string => path.relative(process.cwd(), file).replace(/\\/g, '/') || '.';

async function chooseEntries(entries: string[]): Promise<string[]> {
  if (entries.length > 0) {
    const files: string[] = [];
    for (const entry of entries) {
      const full = path.resolve(entry);
      if (!fs.existsSync(full)) throw new CliError(`Not found: ${entry}`);
      if (fs.statSync(full).isDirectory()) files.push(...listSourceFiles(full));
      else if (isSourceFile(full)) files.push(full);
      else throw new CliError(`${entry} is not a JavaScript/TypeScript source file.`);
    }
    if (files.length === 0) throw new CliError('No source file found in the given paths.');
    return files;
  }

  const root = detectSourceRoot();
  const appDir = path.resolve(root, 'app');
  const pages = listSourceFiles(appDir).filter((file) => /[\\/](page|layout)\.[jt]sx$/.test(file));
  const components = ['components', 'app'].flatMap((dir) => listSourceFiles(path.resolve(root, dir))).filter((file) => /\.[jt]sx$/.test(file) && !pages.includes(file));
  if (pages.length + components.length === 0) throw new CliError('No page or component found.', 'Give a file or folder: addongo scan src/app/[locale]/page.tsx');

  if (!isInteractive() && pages.length > 0) return listSourceFiles(appDir); // CI: the whole app, like `addongo scan <app folder>`

  const whole = '__all__';
  const choice = await askChoice<string>(
    'What should be scanned? (imported components are scanned too)',
    '<file or folder>',
    [
      { name: `Whole app (${rel(appDir)}, ${pages.length} pages/layouts)`, value: whole },
      ...pages.map((file) => ({ name: rel(file), value: file })),
      ...components.map((file) => ({ name: rel(file), value: file })),
    ],
  );
  return choice === whole ? pages : [choice];
}

function gitDirtyFiles(files: string[]): string[] {
  const result = spawnSync('git', ['status', '--porcelain', '--', ...files.map(rel)], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) return [];
  return result.stdout.split('\n').filter(Boolean);
}

export async function runScan(options: ScanCommandOptions): Promise<void> {
  if (!hasDependency('next-intl')) {
    log.warn('next-intl is not installed in this project: run `addongo init` first so the generated t() calls work.');
  }

  const routing = readRouting();
  const messagesDir = findMessagesDir(options.dir) ?? path.resolve(options.dir ?? 'messages');
  const available = fs.existsSync(messagesDir) ? listLocales(messagesDir) : [];
  const locale = options.locale ?? routing?.defaultLocale ?? (available.length === 1 ? available[0] : undefined) ?? (await askChoice(
    'Which language are the texts of your code written in?',
    '--locale <code>',
    (available.length ? available : ['en', 'fr', 'es', 'de']).map((code) => ({ name: code, value: code })),
  ));
  if (!isLocale(locale)) throw new CliError(`Invalid locale: ${locale}`);

  const messagesFile = path.join(messagesDir, `${locale}.json`);
  const existingTree: JsonObject = (await fs.pathExists(messagesFile)) ? await readJsonObject(messagesFile) : {};

  const entries = await chooseEntries(options.entries);
  const dataProps = options.props ? options.props.split(',').map((prop) => prop.trim()).filter(Boolean) : undefined;
  const i18nDir = routing ? path.dirname(routing.file) : path.resolve(detectSourceRoot(), 'i18n');
  const localizeModule = path.join(i18nDir, 'localize');

  log.step(`Scanning ${entries.length === 1 ? rel(entries[0]) : `${entries.length} files`}${options.follow === false ? '' : ' (following imports)'}…`);
  const result = scanProject({
    entries,
    follow: options.follow !== false,
    existing: flatten(existingTree),
    dataProps,
    stableKeys: Boolean(options.stableKeys),
    localizeModule,
  });

  for (const error of result.errors) log.warn(`${rel(error.file)} could not be read (syntax error?): ${error.message}`);

  const changed = result.files.filter((file) => file.code !== null);
  const newKeys = Object.keys(result.messages);
  log.title(`${result.files.length} file(s) scanned — ${changed.length} to update, ${newKeys.length} new text(s)`);
  for (const file of changed) log.info(`  ${chalk.cyan('~')} ${rel(file.file)} ${chalk.dim(`(${file.keys.length} text(s))`)}`);

  // Every text that stays untranslated, with where and why: nothing is skipped silently.
  const leftovers = result.files.filter((file) => file.leftovers.length > 0);
  const leftoverCount = leftovers.reduce((sum, file) => sum + file.leftovers.length, 0);
  if (leftoverCount > 0) {
    log.info(`\n${chalk.yellow(`${leftoverCount} text(s) left untranslated`)} ${chalk.dim('— move them into a component or hook, then scan again:')}`);
    for (const file of leftovers) {
      log.info(`  ${rel(file.file)}`);
      for (const item of file.leftovers) log.dim(`    line ${String(item.line).padEnd(4)} "${item.text}" — ${item.reason}`);
    }
  }

  const formats = result.files.filter((file) => file.formats.length > 0);
  if (formats.length > 0) {
    const count = formats.reduce((sum, file) => sum + file.formats.length, 0);
    log.info(`\n${chalk.yellow(`${count} format(s) fixed to one language`)} ${chalk.dim('— dates and amounts look the same in every language:')}`);
    for (const file of formats) {
      log.info(`  ${rel(file.file)}`);
      for (const item of file.formats) log.dim(`    line ${String(item.line).padEnd(4)} ${item.text} — ${item.reason}`);
    }
  }

  if (changed.length === 0) {
    if (leftoverCount === 0) log.success('Nothing to extract: every text is already translated.');
    if (options.strict && leftoverCount > 0) throw new CliError(`${leftoverCount} text(s) left untranslated.`);
    return;
  }

  if (options.dryRun || isInteractive()) {
    log.info('');
    for (const key of newKeys.slice(0, options.dryRun ? 40 : 12)) log.info(`  ${fmt.key(key)} ${chalk.dim('→')} ${result.messages[key].slice(0, 70)}`);
    const shown = options.dryRun ? 40 : 12;
    if (newKeys.length > shown) log.dim(`  … and ${newKeys.length - shown} more`);
  }

  if (options.dryRun) {
    log.info('\nDry run: no file was changed.');
    // scan --strict --dry-run in CI: fail while hard-coded texts remain, extracted or not.
    if (options.strict) throw new CliError(`${newKeys.length} text(s) not extracted yet${leftoverCount ? `, ${leftoverCount} left untranslated` : ''}.`, 'Run `addongo scan` to extract them.');
    return;
  }

  const dirty = gitDirtyFiles(changed.map((file) => file.file));
  if (dirty.length > 0) log.warn(`${dirty.length} of these files have uncommitted changes: commit first if you want an easy way back.`);

  if (!(await askConfirm(`Update ${changed.length} file(s) and ${rel(messagesFile)}?`, Boolean(options.yes)))) {
    log.info('Cancelled.');
    return;
  }

  const tree = existingTree;
  const conflicts: string[] = [];
  for (const [key, text] of Object.entries(result.messages)) if (!setDeep(tree, key, text)) conflicts.push(key);
  await writeJsonAtomic(messagesFile, tree);

  for (const file of changed) await writeFileAtomic(file.file, await formatSource(file.code!, file.file));

  const actionFile = path.join(path.dirname(localizeModule), 'action.ts');
  if (result.needsAction && !(await fs.pathExists(actionFile))) {
    await writeFileAtomic(actionFile, await formatSource(ACTION_SOURCE, actionFile));
    log.success(`${path.relative(process.cwd(), actionFile).replace(/\\/g, '/')} created (translates Server Actions in the caller's language).`);
  }
  const localizeFile = `${localizeModule}.ts`;
  if (result.needsLocalize && !(await fs.pathExists(localizeFile))) {
    await writeFileAtomic(localizeFile, await formatSource(LOCALIZE_SOURCE, localizeFile));
    log.success(`${rel(localizeFile)} created (translates the constants converted to keys).`);
  }

  log.success(`${rel(messagesFile)}: ${newKeys.length - conflicts.length} text(s) added.`);
  log.success(`${changed.length} file(s) updated with t().`);
  if (conflicts.length) log.warn(`Not added (key used by another message): ${conflicts.join(', ')}`);
  const tests = testsImporting(changed.map((file) => file.file));
  if (tests.length > 0) {
    log.warn(`${tests.length} test file(s) render components that now use next-intl: render them inside <NextIntlClientProvider locale="en" messages={messages}>`);
    for (const test of tests) log.dim(`    ${rel(test)}`);
  }
  log.info(`\nNext: ${fmt.code('addongo translate')} to translate the new texts.`);
  if (options.strict && leftoverCount > 0) throw new CliError(`${leftoverCount} text(s) left untranslated.`);
}
