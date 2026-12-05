import fs from 'fs';
import path from 'path';

let cached: string | undefined;

/** Version of the installed CLI (read from its own package.json). */
export function cliVersion(): string {
  if (!cached) {
    try {
      const file = path.join(__dirname, '..', '..', 'package.json');
      cached = (JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: string }).version ?? '0.0.0';
    } catch {
      cached = '0.0.0';
    }
  }
  return cached;
}
