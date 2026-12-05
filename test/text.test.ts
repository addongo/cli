import { deeplTarget } from '../src/translate/engines';
import { baseLanguage, isLocale, parseLocaleList } from '../src/core/project';
import { isTranslatableText, looksLikeClassNames, normalizeJsxText, toKeyPart } from '../src/scan/text';

describe('isTranslatableText', () => {
  it.each(['Save changes', 'Hello', 'Créer un compte', 'Sign-in failed', 'e-mail address', '¿Qué tal?', 'OK'])('accepts %s', (text) => {
    expect(isTranslatableText(text)).toBe(true);
  });

  it.each([
    'https://addongo.com/pricing', '/dashboard', './file', '#fff', 'mailto:a@b.co', 'contact@addongo.com',
    'flex items-center gap-2', 'md:p-4 text-sm', 'bg-indigo-600', 'userId', 'API_KEY_NAME', 'my-slug', 'logo.svg',
    'YYYY-MM-DD', '42', '—', 'TASK-12', 'a',
  ])('rejects %s', (text) => {
    expect(isTranslatableText(text)).toBe(false);
  });

  it('detects class names', () => {
    expect(looksLikeClassNames('flex grid hidden')).toBe(true);
    expect(looksLikeClassNames('Hidden treasure')).toBe(false);
  });
});

describe('text helpers', () => {
  it('normalizes JSX text like the browser', () => {
    expect(normalizeJsxText('\n      Terms &amp; conditions\n      apply&nbsp;here  ')).toBe('Terms & conditions apply here');
  });

  it('builds readable ASCII keys', () => {
    expect(toKeyPart('Save your changes!')).toBe('saveYourChanges');
    expect(toKeyPart('Créer un compte')).toBe('creerUnCompte');
    expect(toKeyPart('2 items')).toBe('t2Items');
    expect(toKeyPart('!!!')).toBe('text');
  });
});

describe('locales', () => {
  it('validates and normalizes locale codes', () => {
    expect(isLocale('pt-BR')).toBe(true);
    expect(isLocale('english')).toBe(false);
    expect(baseLanguage('zh-Hant')).toBe('zh');
    expect(parseLocaleList('en, fr ,es,fr')).toEqual(['en', 'fr', 'es']);
    expect(() => parseLocaleList('en,xx_YY!')).toThrow('Invalid locale');
  });

  it('maps DeepL regional targets', () => {
    expect(deeplTarget('en')).toBe('EN-US');
    expect(deeplTarget('en-GB')).toBe('EN-GB');
    expect(deeplTarget('pt-BR')).toBe('PT-BR');
    expect(deeplTarget('pt')).toBe('PT-PT');
    expect(deeplTarget('zh-Hant')).toBe('ZH-HANT');
    expect(deeplTarget('de')).toBe('DE');
  });
});
