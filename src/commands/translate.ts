import chalk from 'chalk';
import fs from 'fs-extra';
import path from 'path';
import { fetchQuota } from '../core/addongo';
import { isPlainObject, JsonObject, readJsonObject, writeJsonAtomic } from '../core/files';
import { CliError, fmt, log } from '../core/log';
import { findMessagesDir, isLocale, listLocales, parseLocaleList, readRouting } from '../core/project';
import { askChoice, askConfirm } from '../core/prompt';
import { EngineName, ENGINES, getEngine, isEngineName } from '../translate/engines';
import { needsTranslation, prepareMessage, PreparedMessage, sameTokens } from '../translate/icu';
import { Lock, lockLocale, readLock, staleLeaves, writeLock } from '../translate/lock';
import { buildLocale, collectLeaves, Leaf, missingLeaves, obsoleteCount, pathLabel } from '../translate/plan';

export interface TranslateOptions {
  from?: string;
  to?: string;
  engine?: string;
  dir?: string;
  force?: boolean;
  dryRun?: boolean;
  yes?: boolean;
  /** Extra names kept as written (comma separated), on top of the ones detected in the messages. */
  keep?: string;
}

interface TargetPlan {
  locale: string;
  file: string;
  existing: JsonObject | undefined;
  leaves: Leaf[];
  /** Translated keys whose source text changed (included in `leaves`). */
  stale: Leaf[];
  prepared: Map<string, PreparedMessage>;
  /** Unique texts to send to the engine (identical texts are translated once). */
  texts: string[];
  chars: number;
  obsolete: number;
}

async function chooseSource(dir: string, locales: string[], explicit?: string): Promise<string> {
  if (explicit) {
    if (!isLocale(explicit)) throw new CliError(`Invalid source locale: ${explicit}`);
    if (!locales.includes(explicit)) throw new CliError(`No ${explicit}.json in ${path.relative(process.cwd(), dir) || '.'}.`);
    return explicit;
  }
  const fromRouting = readRouting()?.defaultLocale;
  if (fromRouting && locales.includes(fromRouting)) return fromRouting;
  return askChoice(
    'Which file is the source (the language you write in)?',
    '--from <locale>',
    locales.map((locale) => ({ name: `${locale}.json`, value: locale })),
    locales.length === 1 ? locales[0] : undefined,
  );
}

/** --engine, else TRANSLATION_ENGINE, else the engine whose key is in the environment (DeepL, then OpenAI), else Addongo. */
export function chooseEngine(explicit?: string, env: NodeJS.ProcessEnv = process.env): EngineName {
  const detected = env.DEEPL_API_KEY?.trim() ? 'deepl' : env.OPENAI_API_KEY?.trim() ? 'openai' : 'addongo';
  const value = (explicit ?? env.TRANSLATION_ENGINE ?? detected).trim().toLowerCase();
  if (!isEngineName(value)) throw new CliError(`Unknown engine: ${value}`, `Use one of: ${ENGINES.join(', ')}.`);
  return value;
}

/** Keys whose value is a name: brand, product, company or person. */
const NAME_KEYS = /^(name|siteName|appName|brand|brandName|productName|company|companyName|author)$/i;
/** Looks like a proper name: up to 4 words, each starting with a capital or a digit ("Ledger", "Maya Chen"). */
const PROPER_NAME = /^[\p{Lu}\p{N}][\p{L}\p{N}'’.&-]*(?:\s+[\p{Lu}\p{N}&][\p{L}\p{N}'’.&-]*){0,3}$/u;

/**
 * Names that must stay as written in every language: the values of name-like keys that look like proper
 * names (the site name, people, companies), plus --keep / TRANSLATION_KEEP. Engines tend to translate them
 * ("Orbit" → "Orbitale").
 */
export function namesToKeep(source: JsonObject, extra?: string): string[] {
  const detected = collectLeaves(source)
    .filter((leaf) => NAME_KEYS.test(String(leaf.path.at(-1) ?? '')) && PROPER_NAME.test(leaf.text.trim()))
    .map((leaf) => leaf.text.trim());
  const listed = (extra ?? process.env.TRANSLATION_KEEP ?? '').split(',').map((name) => name.trim());
  return [...new Set([...detected, ...listed].filter(Boolean))];
}

async function planTarget(source: JsonObject, locale: string, dir: string, force: boolean, keep: string[], lock: Lock): Promise<TargetPlan> {
  const file = path.join(dir, `${locale}.json`);
  const existing = (await fs.pathExists(file)) ? await readJsonObject(file) : undefined;
  const stale = force ? [] : staleLeaves(source, existing, lock[locale]);
  const leaves = [...missingLeaves(source, existing, force), ...stale];
  const prepared = new Map<string, PreparedMessage>();
  const unique = new Set<string>();

  for (const leaf of leaves) {
    const message = prepareMessage(leaf.text, keep);
    prepared.set(leaf.id, message);
    for (const text of message.texts) if (needsTranslation(text)) unique.add(text);
  }

  const texts = [...unique];
  return {
    locale,
    file,
    existing,
    leaves,
    stale,
    prepared,
    texts,
    chars: texts.reduce((sum, text) => sum + text.trim().length, 0),
    obsolete: obsoleteCount(source, existing),
  };
}

function batches(texts: string[], maxItems: number, maxChars: number): string[][] {
  const result: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const text of texts) {
    if (current.length > 0 && (current.length >= maxItems || size + text.length > maxChars)) {
      result.push(current);
      current = [];
      size = 0;
    }
    current.push(text);
    size += text.length;
  }
  if (current.length > 0) result.push(current);
  return result;
}

function progress(locale: string, done: number, total: number): void {
  if (!process.stdout.isTTY) return;
  const width = 24;
  const filled = total ? Math.round((done / total) * width) : width;
  const percent = total ? Math.round((done / total) * 100) : 100;
  process.stdout.write(`\r  ${chalk.bold(locale.padEnd(6))} ${chalk.green('█'.repeat(filled))}${chalk.gray('░'.repeat(width - filled))} ${String(percent).padStart(3)}%  ${done}/${total}`);
}

export async function runTranslate(options: TranslateOptions): Promise<void> {
  const dir = findMessagesDir(options.dir);
  if (!dir) {
    throw new CliError('No messages folder found (messages/<locale>.json).', 'Run `addongo init` to set up translations, or pass --dir <folder>.');
  }
  const relDir = path.relative(process.cwd(), dir) || '.';
  const locales = listLocales(dir);
  if (locales.length === 0) throw new CliError(`No <locale>.json file in ${relDir}.`);

  const from = await chooseSource(dir, locales, options.from);
  const targets = (options.to ? parseLocaleList(options.to) : locales).filter((locale) => locale !== from);
  if (targets.length === 0) {
    throw new CliError(`Nothing to translate into: ${relDir} only contains ${from}.json.`, 'Add target languages with --to es,de (the files are created), or run `addongo init`.');
  }

  const engine = getEngine(chooseEngine(options.engine));
  const source = await readJsonObject(path.join(dir, `${from}.json`));

  log.title(`Translate ${fmt.path(`${relDir}/${from}.json`)} with ${engine.label.split(' (')[0]}`);
  const keep = namesToKeep(source, options.keep);
  if (keep.length) log.dim(`  Kept as written: ${keep.join(', ')}`);
  const lock = await readLock(dir);
  const plans: TargetPlan[] = [];
  for (const locale of targets) plans.push(await planTarget(source, locale, dir, Boolean(options.force), keep, lock));

  for (const plan of plans) {
    const state = plan.existing ? '' : chalk.dim(' (new file)');
    const outdated = plan.stale.length ? chalk.yellow(`, ${plan.stale.length} of them outdated (source text changed)`) : '';
    const extra = outdated + (plan.obsolete ? chalk.dim(`, ${plan.obsolete} obsolete key(s) will be removed`) : '');
    log.info(`  ${chalk.bold(plan.locale.padEnd(6))} ${String(plan.leaves.length).padStart(5)} key(s) to translate, ${fmt.num(plan.chars)} characters${state}${extra}`);
  }

  const totalKeys = plans.reduce((sum, plan) => sum + plan.leaves.length, 0);
  const totalChars = plans.reduce((sum, plan) => sum + plan.chars, 0);
  const pendingCleanup = plans.some((plan) => plan.obsolete > 0 || !plan.existing);

  if (totalKeys === 0 && !pendingCleanup) {
    log.success('Everything is already translated.');
    if (!options.dryRun) {
      for (const plan of plans) lock[plan.locale] = lockLocale(source, plan.existing);
      await writeLock(dir, lock);
    }
    return;
  }

  if (options.dryRun) {
    for (const plan of plans.filter((item) => item.leaves.length > 0)) {
      log.info(`\n  ${chalk.bold(plan.locale)}`);
      for (const leaf of plan.leaves.slice(0, 15)) log.dim(`    ${pathLabel(leaf.path)}: ${leaf.text.slice(0, 70)}`);
      if (plan.leaves.length > 15) log.dim(`    … and ${plan.leaves.length - 15} more`);
    }
    log.info(`\nDry run: no file was changed. Engine characters needed: ${fmt.num(totalChars)}.`);
    return;
  }

  if (engine.name === 'addongo' && totalChars > 0) {
    const quota = await fetchQuota();
    if (quota.remaining === null) {
      log.dim(`  Addongo quota: unlimited plan (${fmt.num(quota.used)} characters used).`);
    } else {
      log.dim(`  Addongo quota: ${fmt.num(quota.remaining)} of ${fmt.num(quota.limit ?? 0)} characters left.`);
      if (quota.remaining < totalChars) {
        throw new CliError(
          `This needs ${fmt.num(totalChars)} characters but only ${fmt.num(quota.remaining)} are left on your plan.`,
          'Translate fewer languages at once with --to, upgrade at https://addongo.com/pricing, or wait for the monthly renewal.',
        );
      }
    }
  }

  if (totalChars > 0 && !(await askConfirm(`Translate ${totalKeys} key(s) (${totalChars} characters) now?`, Boolean(options.yes)))) {
    log.info('Cancelled.');
    return;
  }

  const warnings: string[] = [];
  const onWait = (ms: number): void => {
    if (process.stdout.isTTY) process.stdout.write('\n');
    log.dim(`  Rate limit reached: waiting ${Math.ceil(ms / 1000)} s…`);
  };

  for (const plan of plans) {
    const translated = new Map<string, string>();
    let interrupted: unknown;

    if (plan.texts.length > 0) {
      let done = 0;
      progress(plan.locale, 0, plan.texts.length);
      try {
        for (const batch of batches(plan.texts, engine.maxItems, engine.maxChars)) {
          const results = await engine.translate(batch, from, plan.locale, onWait);
          for (let index = 0; index < batch.length; index++) {
            let result = results[index]?.trim() ?? '';
            if (!sameTokens(batch[index], result)) {
              // One retry alone: engines keep placeholders better on short inputs.
              result = (await engine.translate([batch[index]], from, plan.locale, onWait))[0]?.trim() ?? '';
            }
            if (result && sameTokens(batch[index], result)) translated.set(batch[index], result);
          }
          done += batch.length;
          progress(plan.locale, done, plan.texts.length);
        }
      } catch (error) {
        interrupted = error;
      }
      if (process.stdout.isTTY) process.stdout.write('\n');
    }

    // Rebuild each message; a message is written only if all of its parts were translated.
    const messages = new Map<string, string>();
    for (const leaf of plan.leaves) {
      const prepared = plan.prepared.get(leaf.id)!;
      const parts = prepared.texts.map((text) => (needsTranslation(text) ? translated.get(text) : text));
      if (parts.every((part) => part !== undefined)) messages.set(leaf.id, prepared.build(parts as string[]));
      else if (!interrupted) warnings.push(`${plan.locale}: ${pathLabel(leaf.path)} (placeholders were damaged by the engine; kept untranslated)`);
    }

    const output = buildLocale(source, plan.existing, messages);
    if (isPlainObject(output)) {
      await writeJsonAtomic(plan.file, output);
      // What could not be retranslated stays outdated, so the next run retries it.
      const pending = new Set(plan.stale.filter((leaf) => !messages.has(leaf.id)).map((leaf) => leaf.id));
      lock[plan.locale] = lockLocale(source, output, lock[plan.locale], pending);
      await writeLock(dir, lock);
    }
    const relFile = path.relative(process.cwd(), plan.file);

    if (interrupted) {
      log.warn(`${relFile}: ${messages.size} of ${plan.leaves.length} key(s) saved before the error.`);
      if (interrupted instanceof CliError) {
        throw new CliError(interrupted.message, `${interrupted.hint ? `${interrupted.hint}\n` : ''}Run the same command again later: only the missing keys are translated.`);
      }
      throw interrupted;
    }
    log.success(`${relFile}: ${messages.size} key(s) translated${plan.obsolete ? `, ${plan.obsolete} obsolete removed` : ''}.`);
  }

  if (warnings.length > 0) {
    log.warn(`${warnings.length} key(s) could not be translated safely:`);
    for (const warning of warnings.slice(0, 20)) log.dim(`    ${warning}`);
    log.dim('  Run the command again to retry them, or translate them by hand.');
  }
}
