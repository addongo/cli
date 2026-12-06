import chalk from 'chalk';
import fs from 'fs-extra';
import path from 'path';
import { apiBase, apiKey, fetchQuota } from '../core/addongo';
import { readJsonObject } from '../core/files';
import { CliError, fmt, log } from '../core/log';
import { findMessagesDir, listLocales, readRouting } from '../core/project';
import { readLock, staleLeaves } from '../translate/lock';
import { collectLeaves, missingLeaves, obsoleteCount, pathLabel } from '../translate/plan';

export interface StatusOptions {
  from?: string;
  dir?: string;
  /** Exit with code 1 when a translation is missing or outdated (for CI). */
  check?: boolean;
}

export async function runStatus(options: StatusOptions): Promise<void> {
  log.title('Addongo status');

  // Account
  if (!apiKey()) {
    log.info(`  Addongo key   ${chalk.yellow('not set')} ${chalk.dim('(TRANSLATION_API_KEY in .env)')}`);
  } else {
    try {
      const quota = await fetchQuota();
      const text = quota.remaining === null
        ? `unlimited plan, ${fmt.num(quota.used)} characters used`
        : `${fmt.num(quota.remaining)} of ${fmt.num(quota.limit ?? 0)} characters left this month`;
      log.info(`  Addongo key   ${chalk.green('valid')} ${chalk.dim(`— ${text}`)}`);
    } catch (error) {
      log.info(`  Addongo key   ${chalk.red('error')} ${chalk.dim(`— ${(error as Error).message}`)}`);
    }
  }
  if (apiBase() !== 'https://api.addongo.com/api/v1') log.dim(`  API           ${apiBase()}`);

  // Translations
  const dir = findMessagesDir(options.dir);
  if (!dir) {
    log.info(`  Messages      ${chalk.yellow('none found')} ${chalk.dim('(run `addongo init`)')}`);
    if (options.check) throw new CliError('No messages folder found.');
    return;
  }
  const relDir = path.relative(process.cwd(), dir) || '.';
  const locales = listLocales(dir);
  const from = options.from ?? readRouting()?.defaultLocale ?? (locales.includes('en') ? 'en' : locales[0]);
  if (!locales.includes(from)) throw new CliError(`No ${from}.json in ${relDir}.`, 'Choose the source file with --from <locale>.');

  const source = await readJsonObject(path.join(dir, `${from}.json`));
  const total = collectLeaves(source).filter((leaf) => leaf.text.trim()).length;
  log.info(`  Messages      ${fmt.path(relDir)} — source ${chalk.bold(from)}, ${total} key(s)\n`);

  const lock = await readLock(dir);
  let missingTotal = 0;
  let staleTotal = 0;
  for (const locale of locales.filter((item) => item !== from)) {
    const file = path.join(dir, `${locale}.json`);
    const target = (await fs.pathExists(file)) ? await readJsonObject(file) : undefined;
    const missing = missingLeaves(source, target, false);
    const obsolete = obsoleteCount(source, target);
    missingTotal += missing.length;
    const stale = staleLeaves(source, target, lock[locale]);
    staleTotal += stale.length;
    const done = total ? Math.round(((total - missing.length) / total) * 100) : 100;
    const color = missing.length === 0 ? chalk.green : done >= 80 ? chalk.yellow : chalk.red;
    const outdated = stale.length ? chalk.yellow(` · ${stale.length} outdated (source text changed)`) : '';
    const extra = outdated + (obsolete ? chalk.dim(` · ${obsolete} obsolete`) : '');
    log.info(`  ${chalk.bold(locale.padEnd(8))} ${color(`${String(done).padStart(3)}%`)}  ${missing.length ? `${missing.length} missing` : 'complete'}${extra}`);
    if (options.check) for (const leaf of [...missing, ...stale].slice(0, 10)) log.dim(`             ${pathLabel(leaf.path)}`);
  }

  if (missingTotal + staleTotal > 0) {
    const summary = [missingTotal && `${missingTotal} missing`, staleTotal && `${staleTotal} outdated`].filter(Boolean).join(' and ');
    log.info(`\n  Run ${fmt.code('addongo translate')} for the ${summary} translation(s).`);
    if (options.check) throw new CliError(`${summary} translation(s).`);
  }
}
