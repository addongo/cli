import fs from 'fs-extra';
import path from 'path';
import { CliError } from './log';

export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads a JSON file and reports the file name and position on syntax errors. */
export async function readJson(file: string): Promise<JsonValue> {
  const raw = await fs.readFile(file, 'utf8');
  try {
    return JSON.parse(raw.replace(/^﻿/, '')) as JsonValue;
  } catch (error) {
    throw new CliError(`${path.relative(process.cwd(), file)} is not valid JSON: ${(error as Error).message}`);
  }
}

export async function readJsonObject(file: string): Promise<JsonObject> {
  const data = await readJson(file);
  if (!isPlainObject(data)) {
    throw new CliError(`${path.relative(process.cwd(), file)} must contain a JSON object ({ ... }).`);
  }
  return data;
}

/** Indentation used by an existing file, so rewrites keep the project's style. */
export function detectIndent(raw: string): string | number {
  const match = raw.match(/^[ \t]+(?=")/m);
  return match ? match[0] : 2;
}

/** Writes through a temporary file then renames it: a crash never leaves a half-written file. */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  await fs.ensureDir(path.dirname(file));
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, 'utf8');
  await fs.move(temporary, file, { overwrite: true });
}

export async function writeJsonAtomic(file: string, data: JsonValue): Promise<void> {
  let indent: string | number = 2;
  if (await fs.pathExists(file)) indent = detectIndent(await fs.readFile(file, 'utf8'));
  await writeFileAtomic(file, `${JSON.stringify(data, null, indent)}\n`);
}

/** { a: { b: "x" } } → { "a.b": "x" } (string leaves only). */
export function flatten(value: JsonValue, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (typeof value === 'string') {
    if (prefix) out[prefix] = value;
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => flatten(item, prefix ? `${prefix}.${index}` : String(index), out));
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) flatten(item, prefix ? `${prefix}.${key}` : key, out);
  }
  return out;
}

/**
 * Sets a dotted key in a nested object. Returns false (and changes nothing) when a parent
 * of the key is already a string, e.g. setting "a.b" when "a" is "text".
 */
export function setDeep(target: JsonObject, dottedKey: string, value: string): boolean {
  const parts = dottedKey.split('.');
  let current: JsonObject = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (next === undefined) {
      current[part] = {};
    } else if (!isPlainObject(next)) {
      return false;
    }
    current = current[part] as JsonObject;
  }
  const last = parts[parts.length - 1];
  if (isPlainObject(current[last])) return false;
  current[last] = value;
  return true;
}
