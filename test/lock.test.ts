import { lockLocale, staleLeaves } from '../src/translate/lock';

describe('outdated translations', () => {
  const lock = lockLocale({ Home: { title: 'Hello' } }, { Home: { title: 'Bonjour' } });
  const changed = { Home: { title: 'Welcome' } };

  it('finds a translation whose source text changed', () => {
    expect(staleLeaves({ Home: { title: 'Hello' } }, { Home: { title: 'Bonjour' } }, lock)).toEqual([]);
    expect(staleLeaves(changed, { Home: { title: 'Bonjour' } }, lock).map((leaf) => leaf.path)).toEqual([['Home', 'title']]);
  });

  it('leaves alone a translation someone updated by hand, and projects without a lock file', () => {
    expect(staleLeaves(changed, { Home: { title: 'Bienvenue' } }, lock)).toEqual([]);
    expect(staleLeaves(changed, { Home: { title: 'Bonjour' } }, undefined)).toEqual([]);
  });

  it('keeps a translation outdated until it is retranslated', () => {
    const target = { Home: { title: 'Bonjour' } };
    const pending = new Set(staleLeaves(changed, target, lock).map((leaf) => leaf.id));
    expect(staleLeaves(changed, target, lockLocale(changed, target, lock, pending))).toHaveLength(1);
    expect(staleLeaves(changed, target, lockLocale(changed, target, lock))).toHaveLength(0);
  });
});
