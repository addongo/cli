import { findVersions, inspect, parsePage } from '../src/commands/check';

const long = `<p>${'Plenty of ordinary words for a crawler to read. '.repeat(6)}</p>`;
const hreflang = '<link rel="alternate" hreflang="en" href="https://x.com/"><link rel="alternate" hreflang="fr" href="https://x.com/fr">';
const en = parsePage(`<html lang="en"><head><title>Track your time</title>${hreflang}</head><body><h1>Track your time with ease</h1>${long}</body></html>`, 'https://x.com/');
const messages = (html: string): string[] => inspect(parsePage(html, 'https://x.com/fr'), 'fr', en).map((item) => item.message);

describe('check', () => {
  it('finds the languages from hreflang tags, else from links', () => {
    expect(findVersions(en).map((item) => item.code)).toEqual(['en', 'fr']);
    const links = parsePage('<a href="/de">Deutsch</a><a href="/pt-br/">BR</a><a href="/go">Go</a><a href="https://other.com/fr">x</a>', 'https://x.com/');
    expect(findVersions(links).map((item) => item.code)).toEqual(['de', 'pt-br']);
  });

  it('reports nothing on a correct translation', () => {
    expect(messages(`<html lang="fr-BE"><head><title>Suivez votre temps</title>${hreflang}</head><body><h1>Suivez votre temps facilement</h1><p>${'Des mots ordinaires pour un robot. '.repeat(8)}</p></body></html>`)).toEqual([]);
  });

  it('reports the wrong lang, missing hreflang, canonical, title and texts left in English', () => {
    const found = messages(`<html lang="en"><head><title>Track your time</title><link rel="canonical" href="https://x.com"></head><body><h1>Track your <b>time</b> with ease</h1>${long}</body></html>`).join('\n');
    for (const part of ['lang="en"', 'no hreflang', 'canonical points to', 'same title', '2 text(s) identical']) expect(found).toContain(part);
  });

  it('reports invalid codes, relative hreflang and pages built by JavaScript', () => {
    const found = messages('<html lang="cz"><head><link rel="alternate" hreflang="cz" href="/cz"></head><body><div id="root"></div></body></html>').join('\n');
    for (const part of ['use "cs"', 'not complete URLs', 'invalid hreflang code: cz', 'almost no text']) expect(found).toContain(part);
  });
});
