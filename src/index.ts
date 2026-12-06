#!/usr/bin/env node
import { config as loadDotenv } from 'dotenv';
import path from 'path';
import { parseArgs } from 'util';
import { runCheck } from './commands/check';
import { COMMAND_HELP, showHelp } from './commands/help';
import { runInit } from './commands/init';
import { runScan } from './commands/scan';
import { runStatus } from './commands/status';
import { runTranslate } from './commands/translate';
import { CliError, log } from './core/log';
import { isPromptAbort } from './core/prompt';
import { cliVersion } from './core/version';

loadDotenv({ path: path.join(process.cwd(), '.env'), quiet: true });

/** Older command names keep working. */
const ALIASES: Record<string, string> = {
  localefiles: 'init',
  'locale-files': 'init',
  scanfile: 'scan',
  'scan-file': 'scan',
  scanfileadvanced: 'scan',
  'scan-file-advanced': 'scan',
  translations: 'translate',
};

const COMMON = {
  help: { type: 'boolean', short: 'h' },
  yes: { type: 'boolean', short: 'y' },
  'dry-run': { type: 'boolean' },
  dir: { type: 'string' },
} as const;

function parse<T extends Record<string, { type: 'string' | 'boolean'; short?: string }>>(args: string[], options: T) {
  try {
    return parseArgs({ args, options: { ...COMMON, ...options }, allowPositionals: true, strict: true });
  } catch (error) {
    throw new CliError((error as Error).message.replace(/^TypeError \[[A-Z_]+\]: /, ''), 'See `addongo help` for the available options.');
  }
}

async function main(argv: string[]): Promise<void> {
  const [first, ...rest] = argv;
  if (!first || first === 'help' || first === '--help' || first === '-h') {
    showHelp(rest[0] ? ALIASES[rest[0]] ?? rest[0] : undefined);
    return;
  }
  if (first === 'version' || first === '--version' || first === '-v') {
    console.log(cliVersion());
    return;
  }

  const command = ALIASES[first.toLowerCase()] ?? first.toLowerCase();
  if (!COMMAND_HELP[command]) {
    throw new CliError(`Unknown command: ${first}`, 'Run `addongo help` to see the commands.');
  }

  switch (command) {
    case 'init': {
      const { values } = parse(rest, { locales: { type: 'string' }, default: { type: 'string' }, 'no-install': { type: 'boolean' } });
      if (values.help) return showHelp('init');
      return runInit({ locales: values.locales, defaultLocale: values.default, dir: values.dir, install: !values['no-install'], dryRun: values['dry-run'], yes: values.yes });
    }
    case 'scan': {
      const { values, positionals } = parse(rest, {
        locale: { type: 'string' },
        'no-follow': { type: 'boolean' },
        strict: { type: 'boolean' },
        props: { type: 'string' },
        'stable-keys': { type: 'boolean' },
      });
      if (values.help) return showHelp('scan');
      // `scanfile` used to scan a single file without its imports.
      const follow = !values['no-follow'] && !['scanfile', 'scan-file'].includes(first.toLowerCase());
      return runScan({ entries: positionals, locale: values.locale, dir: values.dir, follow, props: values.props, strict: values.strict, stableKeys: values['stable-keys'], dryRun: values['dry-run'], yes: values.yes });
    }
    case 'translate': {
      const { values } = parse(rest, { from: { type: 'string' }, to: { type: 'string' }, engine: { type: 'string' }, force: { type: 'boolean' }, keep: { type: 'string' } });
      if (values.help) return showHelp('translate');
      return runTranslate({ from: values.from, to: values.to, engine: values.engine, dir: values.dir, force: values.force, keep: values.keep, dryRun: values['dry-run'], yes: values.yes });
    }
    case 'check': {
      const { values, positionals } = parse(rest, { strict: { type: 'boolean' } });
      if (values.help) return showHelp('check');
      return runCheck({ url: positionals[0], strict: values.strict });
    }
    case 'status': {
      const { values } = parse(rest, { from: { type: 'string' }, check: { type: 'boolean' } });
      if (values.help) return showHelp('status');
      return runStatus({ from: values.from, dir: values.dir, check: values.check });
    }
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (isPromptAbort(error)) {
    console.log('\nCancelled.');
    process.exit(130);
  }
  if (error instanceof CliError) {
    log.error(error.message);
    if (error.hint) console.error(`  ${error.hint.split('\n').join('\n  ')}`);
    process.exit(error.exitCode);
  }
  log.error(error instanceof Error ? error.message : String(error));
  if ((process.env.ADDONGO_DEBUG ?? process.env.ALINEA_DEBUG) && error instanceof Error) console.error(error.stack);
  else console.error('  Set ADDONGO_DEBUG=1 to see the full error.');
  process.exit(1);
});
