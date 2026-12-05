import { toKeyPart } from './text';

/** Chooses message keys: reuses identical texts, never overwrites another text, never clashes with a parent/child key. */
export class KeyRegistry {
  readonly added: Record<string, string> = {};
  private counters: Record<string, number> = {};

  constructor(private readonly existing: Record<string, string>, private readonly stable: boolean) {}

  private get(key: string): string | undefined {
    return this.added[key] ?? this.existing[key];
  }

  /** The string is already a message key (e.g. constants converted by an earlier scan). */
  isKey(value: string): boolean {
    return this.get(value) !== undefined;
  }

  private usable(key: string, text: string): boolean {
    const current = this.get(key);
    if (current !== undefined) return current === text;
    const parts = key.split('.');
    for (let index = 1; index < parts.length; index++) {
      if (this.get(parts.slice(0, index).join('.')) !== undefined) return false;
    }
    const prefix = `${key}.`;
    const hasChild = (map: Record<string, string>): boolean => Object.keys(map).some((other) => other.startsWith(prefix));
    return !hasChild(this.existing) && !hasChild(this.added);
  }

  private findText(namespace: string, text: string): string | undefined {
    const prefix = `${namespace}.`;
    for (const map of [this.added, this.existing]) {
      for (const [key, value] of Object.entries(map)) {
        if (value === text && key.startsWith(prefix) && !key.slice(prefix.length).includes('.')) return key;
      }
    }
    return undefined;
  }

  /** Key for a UI text: reuses the key of an identical text in the same namespace. */
  forText(namespace: string, text: string, keyHint?: string): string {
    const known = this.findText(namespace, text);
    if (known) return known;
    if (this.stable) {
      for (;;) {
        const next = (this.counters[namespace] ?? 0) + 1;
        this.counters[namespace] = next;
        const key = `${namespace}.key_${next}`;
        if (this.usable(key, text)) return this.add(key, text);
      }
    }
    // Variables and markup are left out of the key: "Signed in as {email}" → signedInAs,
    // "{n, plural, one {# file} other {# files}} uploaded" → filesUploaded, "<link>here</link>" → here.
    const words = (keyHint ?? text)
      .replace(/\{\w+, plural, one \{[^{}]*\} other \{([^{}]*)\}\}/g, ' $1 ')
      .replace(/<\/?\w+>|#/g, ' ')
      .replace(/\{[^{}]*\}/g, ' ')
      .trim();
    return this.forPath(`${namespace}.${toKeyPart(words || text)}`, text);
  }

  /** Key at a given path (constants); adds a numeric suffix on conflicts. */
  forPath(base: string, text: string): string {
    if (this.usable(base, text)) return this.add(base, text);
    for (let index = 2; ; index++) {
      const key = `${base}${index}`;
      if (this.usable(key, text)) return this.add(key, text);
    }
  }

  private add(key: string, text: string): string {
    if (this.existing[key] === undefined) this.added[key] = text;
    return key;
  }
}
