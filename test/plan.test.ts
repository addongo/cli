import { flatten, JsonObject, setDeep } from '../src/core/files';
import { buildLocale, collectLeaves, missingLeaves, obsoleteCount, pathId } from '../src/translate/plan';

const source = {
  Home: { title: 'Welcome', cta: 'Start', empty: '' },
  'key.with.dots': 'Dotted',
  list: ['One', 'Two'],
  count: 3,
};

describe('translation plan', () => {
  it('collects string leaves with exact paths (dots in keys are safe)', () => {
    const ids = collectLeaves(source).map((leaf) => leaf.path.join('|'));
    expect(ids).toEqual(['Home|title', 'Home|cta', 'Home|empty', 'key.with.dots', 'list|0', 'list|1']);
  });

  it('only returns missing keys unless forced', () => {
    const target = { Home: { title: 'Bienvenue', cta: '' }, list: ['Un'] };
    expect(missingLeaves(source, target, false).map((leaf) => leaf.path.join('.'))).toEqual(['Home.cta', 'key.with.dots', 'list.1']);
    expect(missingLeaves(source, target, true)).toHaveLength(5);
  });

  it('counts obsolete keys', () => {
    expect(obsoleteCount(source, { Home: { title: 'x', old: 'y' }, gone: 'z' })).toBe(2);
  });

  it('builds the target with the source structure and order', () => {
    const target = { list: ['Un'], Home: { cta: 'Commencer', old: 'x' } };
    const translations = new Map([
      [pathId(['Home', 'title']), 'Bienvenue'],
      [pathId(['key.with.dots']), 'Pointé'],
    ]);
    expect(buildLocale(source, target, translations)).toEqual({
      Home: { title: 'Bienvenue', cta: 'Commencer', empty: '' },
      'key.with.dots': 'Pointé',
      list: ['Un', 'Two'],
      count: 3,
    });
  });

  it('leaves untranslated object keys out so the next run retries them', () => {
    expect(buildLocale({ a: 'A', b: 'B' }, undefined, new Map([[pathId(['a']), 'x']]))).toEqual({ a: 'x' });
  });
});

describe('json helpers', () => {
  it('flatten / setDeep', () => {
    expect(flatten({ a: { b: 'x' }, c: 'y' })).toEqual({ 'a.b': 'x', c: 'y' });
    const tree: JsonObject = { a: 'text' };
    expect(setDeep(tree, 'a.b', 'x')).toBe(false);
    expect(setDeep(tree, 'n.m', 'x')).toBe(true);
    expect(tree).toEqual({ a: 'text', n: { m: 'x' } });
  });
});
