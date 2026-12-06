import { createHash } from 'crypto';
import fs from 'fs-extra';
import path from 'path';
import { JsonObject, readJsonObject, writeJsonAtomic } from '../core/files';
import { collectLeaves, getAt, Leaf, pathLabel } from './plan';

/**
 * messages/.addongo.json (committed with the messages) remembers, for each translation, the source text it was made
 * from. Without it, editing a sentence in en.json leaves the old French one in place and nothing says so.
 * Value: "<hash of the source text>.<hash of the translation>".
 */
export type Lock = Record<string, Record<string, string>>;

const hash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 8);
export const lockFile = (dir: string): string => path.join(dir, '.addongo.json');

export async function readLock(dir: string): Promise<Lock> {
  const file = lockFile(dir);
  return (await fs.pathExists(file)) ? ((await readJsonObject(file)) as Lock) : {};
}

export async function writeLock(dir: string, lock: Lock): Promise<void> {
  const before = await readLock(dir);
  if (JSON.stringify(before) !== JSON.stringify(lock)) await writeJsonAtomic(lockFile(dir), lock);
}

/** Translations whose source text changed since, unless someone also edited the translation (then it is up to date). */
export function staleLeaves(source: JsonObject, target: JsonObject | undefined, known: Record<string, string> = {}): Leaf[] {
  return collectLeaves(source).filter((leaf) => {
    const translation = getAt(target, leaf.path);
    const [from, to] = (known[pathLabel(leaf.path)] ?? '').split('.');
    return Boolean(to) && leaf.text.trim() !== '' && typeof translation === 'string' && translation.trim() !== '' && from !== hash(leaf.text) && to === hash(translation);
  });
}

/** Records every translation as up to date, except the ones still stale (`keep`: not retranslated yet). */
export function lockLocale(source: JsonObject, target: JsonObject | undefined, known: Record<string, string> = {}, keep: Set<string> = new Set()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const leaf of collectLeaves(source)) {
    const translation = getAt(target, leaf.path);
    if (typeof translation !== 'string' || !translation.trim()) continue;
    const label = pathLabel(leaf.path);
    out[label] = keep.has(leaf.id) && known[label] ? known[label] : `${hash(leaf.text)}.${hash(translation)}`;
  }
  return out;
}
