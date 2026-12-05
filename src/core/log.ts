import chalk from 'chalk';

/** Error shown to the user as-is (no stack trace), with an optional hint on how to fix it. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

export const log = {
  info: (message: string): void => console.log(message),
  step: (message: string): void => console.log(`${chalk.cyan('›')} ${message}`),
  success: (message: string): void => console.log(`${chalk.green('✔')} ${message}`),
  warn: (message: string): void => console.warn(`${chalk.yellow('!')} ${message}`),
  error: (message: string): void => console.error(`${chalk.red('✖')} ${message}`),
  dim: (message: string): void => console.log(chalk.dim(message)),
  title: (message: string): void => console.log(`\n${chalk.bold(message)}`),
};

export const fmt = {
  path: (value: string): string => chalk.cyan(value),
  key: (value: string): string => chalk.magenta(value),
  num: (value: number): string => chalk.bold(new Intl.NumberFormat('en-US').format(value)),
  code: (value: string): string => chalk.bold(value),
};
