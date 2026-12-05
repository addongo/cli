import { checkbox, confirm, input, select } from '@inquirer/prompts';
import { CliError } from './log';

/** True when a person can answer questions (real terminal, not CI). */
export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CI;
}

function needFlag(flag: string): never {
  throw new CliError(
    `Missing option ${flag}.`,
    `No terminal is available to ask the question: pass ${flag} on the command line.`,
  );
}

export async function askText(message: string, flag: string, options: { default?: string; validate?: (value: string) => true | string } = {}): Promise<string> {
  if (!isInteractive()) return options.default ?? needFlag(flag);
  return input({ message, default: options.default, validate: options.validate });
}

export async function askChoice<T>(message: string, flag: string, choices: Array<{ name: string; value: T }>, defaultValue?: T): Promise<T> {
  if (!isInteractive()) return defaultValue ?? needFlag(flag);
  return select({ message, choices, default: defaultValue, pageSize: 15 });
}

export async function askMany<T>(message: string, flag: string, choices: Array<{ name: string; value: T; checked?: boolean }>): Promise<T[]> {
  if (!isInteractive()) return needFlag(flag);
  return checkbox({ message, choices, pageSize: 15 });
}

/** Asks for confirmation; without a terminal, `--yes` is required to go ahead. */
export async function askConfirm(message: string, yes: boolean, defaultValue = true): Promise<boolean> {
  if (yes) return true;
  if (!isInteractive()) {
    throw new CliError('Confirmation required.', 'Add --yes to run without a terminal (CI, scripts).');
  }
  return confirm({ message, default: defaultValue });
}

/** Turns Ctrl+C inside a prompt into a clean exit. */
export function isPromptAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'ExitPromptError' || error.name === 'AbortPromptError');
}
