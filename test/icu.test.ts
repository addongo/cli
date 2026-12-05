import { needsTranslation, prepareMessage, sameTokens, TOKEN_PATTERN } from '../src/translate/icu';

/** Fake engine: uppercases the text but keeps the tokens. */
const fakeTranslate = (texts: string[]): string[] =>
  texts.map((text) => text.split(/(ALINEA_PLACEHOLDER_\d+_END)/).map((part) => (TOKEN_PATTERN.test(part) ? part : part.toUpperCase())).join(''));

function roundTrip(message: string): string {
  const prepared = prepareMessage(message);
  TOKEN_PATTERN.lastIndex = 0;
  return prepared.build(fakeTranslate(prepared.texts));
}

describe('prepareMessage', () => {
  it('keeps plain text as a single text', () => {
    const prepared = prepareMessage('Save changes');
    expect(prepared.texts).toEqual(['Save changes']);
    expect(prepared.build(['Enregistrer'])).toBe('Enregistrer');
  });

  it('masks simple arguments', () => {
    const prepared = prepareMessage('Hello {name}, you have {count, number} points');
    expect(prepared.texts).toHaveLength(1);
    expect(prepared.texts[0]).not.toContain('{');
    expect(roundTrip('Hello {name}!')).toBe('HELLO {name}!');
  });

  it('translates plural branches separately and keeps #', () => {
    expect(roundTrip('You have {count, plural, =0 {no item} one {# item} other {# items}} left')).toBe(
      'YOU HAVE {count, plural, =0 {NO ITEM} one {# ITEM} other {# ITEMS}} LEFT',
    );
  });

  it('handles nested select inside plural', () => {
    expect(roundTrip('{gender, select, female {{n, plural, one {She has # cat} other {She has # cats}}} other {They have pets}}')).toBe(
      '{gender, select, female {{n, plural, one {SHE HAS # CAT} other {SHE HAS # CATS}}} other {THEY HAVE PETS}}',
    );
  });

  it('masks rich text tags and quoted literals', () => {
    expect(roundTrip('Read the <link>terms</link> and <b>accept</b>')).toBe('READ THE <link>TERMS</link> AND <b>ACCEPT</b>');
    expect(roundTrip("Use '{braces}' like this")).toBe("USE '{braces}' LIKE THIS");
  });

  it('keeps apostrophes of normal text', () => {
    expect(roundTrip("Don't stop")).toBe("DON'T STOP");
  });
});

describe('helpers', () => {
  it('needsTranslation ignores token-only texts', () => {
    expect(needsTranslation('ALINEA_PLACEHOLDER_0_END')).toBe(false);
    expect(needsTranslation('ALINEA_PLACEHOLDER_0_END !')).toBe(false);
    expect(needsTranslation('Hi ALINEA_PLACEHOLDER_0_END')).toBe(true);
  });

  it('sameTokens detects lost or duplicated tokens', () => {
    const source = 'A ALINEA_PLACEHOLDER_0_END B ALINEA_PLACEHOLDER_1_END';
    expect(sameTokens(source, 'b ALINEA_PLACEHOLDER_1_END a ALINEA_PLACEHOLDER_0_END')).toBe(true);
    expect(sameTokens(source, 'a ALINEA_PLACEHOLDER_0_END')).toBe(false);
    expect(sameTokens(source, 'ALINEA_PLACEHOLDER_0_END ALINEA_PLACEHOLDER_0_END ALINEA_PLACEHOLDER_1_END')).toBe(false);
  });
});

describe('names kept as written', () => {
  const keepRoundTrip = (message: string, keep: string[]): { texts: string[]; result: string } => {
    const prepared = prepareMessage(message, keep);
    TOKEN_PATTERN.lastIndex = 0;
    return { texts: prepared.texts, result: prepared.build(fakeTranslate(prepared.texts)) };
  };

  it('masks brand and people names in a sentence, as whole words only', () => {
    const { texts, result } = keepRoundTrip('Orbit replaces Orbital tools. Ask Maya Chen.', ['Orbit', 'Maya Chen']);
    expect(texts[0]).not.toContain('Orbit ');
    expect(texts[0]).toContain('Orbital tools'); // not a whole-word match: translated
    expect(result).toBe('Orbit REPLACES ORBITAL TOOLS. ASK Maya Chen.');
  });

  it('sends nothing for a message that is only a name', () => {
    const prepared = prepareMessage('Ledger', ['Ledger']);
    expect(prepared.texts.every((text) => !needsTranslation(text))).toBe(true);
    expect(prepared.build(prepared.texts)).toBe('Ledger');
  });
});
