import { isPlainObject, JsonObject, JsonValue } from '../core/files';

export type JsonPath = Array<string | number>;

export interface Leaf {
  path: JsonPath;
  /** Stable identifier of the path (keys may contain dots, so paths are not joined with "."). */
  id: string;
  text: string;
}

export const pathId = (path: JsonPath): string => JSON.stringify(path);
export const pathLabel = (path: JsonPath): string => path.join('.');

/** Every string value of a messages file, with its position. */
export function collectLeaves(value: JsonValue, path: JsonPath = [], out: Leaf[] = []): Leaf[] {
  if (typeof value === 'string') {
    out.push({ path, id: pathId(path), text: value });
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => collectLeaves(item, [...path, index], out));
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) collectLeaves(item, [...path, key], out);
  }
  return out;
}

export function getAt(value: JsonValue | undefined, path: JsonPath): JsonValue | undefined {
  let current: JsonValue | undefined = value;
  for (const part of path) {
    if (Array.isArray(current) && typeof part === 'number') current = current[part];
    else if (isPlainObject(current) && typeof part === 'string') current = current[part];
    else return undefined;
  }
  return current;
}

/** Source strings that still need a translation in the target (all of them with `force`). */
export function missingLeaves(source: JsonObject, target: JsonObject | undefined, force: boolean): Leaf[] {
  return collectLeaves(source).filter((leaf) => {
    if (!leaf.text.trim()) return false;
    if (force) return true;
    const existing = getAt(target, leaf.path);
    return typeof existing !== 'string' || !existing.trim();
  });
}

/** Number of string keys in the target that no longer exist in the source. */
export function obsoleteCount(source: JsonObject, target: JsonObject | undefined): number {
  if (!target) return 0;
  const sourceIds = new Set(collectLeaves(source).map((leaf) => leaf.id));
  return collectLeaves(target).filter((leaf) => !sourceIds.has(leaf.id)).length;
}

/**
 * Builds the target file with the same structure and key order as the source:
 * new translation > existing translation > (arrays only) source text. Missing object keys are left out,
 * so the next run translates them.
 */
export function buildLocale(source: JsonValue, target: JsonValue | undefined, translations: Map<string, string>, path: JsonPath = []): JsonValue | undefined {
  if (typeof source === 'string') {
    if (!source.trim()) return source;
    const fresh = translations.get(pathId(path));
    if (fresh !== undefined) return fresh;
    return typeof target === 'string' && target.trim() ? target : undefined;
  }
  if (Array.isArray(source)) {
    return source.map((item, index) => {
      const value = buildLocale(item, Array.isArray(target) ? target[index] : undefined, translations, [...path, index]);
      return value === undefined ? item : value;
    });
  }
  if (isPlainObject(source)) {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(source)) {
      const value = buildLocale(item, isPlainObject(target) ? target[key] : undefined, translations, [...path, key]);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  return source;
}
