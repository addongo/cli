import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { scanProject, type ScanResult } from '../src/scan/scanner';
import { CORPUS4, CORPUS4_ENTRIES, CORPUS5, CORPUS5_ENTRIES, TECHNICAL, TECHNICAL5, VISIBLE, VISIBLE5 } from './fixtures/corpus4';

/**
 * Coverage: every visible text of CORPUS4 must reach the messages, every technical value must stay as written.
 * The report lists what is missing, so a regression says exactly which text is lost.
 */
let dir: string;
let result: ScanResult;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alinea-coverage-'));
  for (const [name, content] of Object.entries(CORPUS4)) fs.outputFileSync(path.join(dir, name), content);
  result = scanProject({
    entries: CORPUS4_ENTRIES.map((entry) => path.join(dir, entry)),
    follow: true,
    existing: {},
    stableKeys: false,
    cwd: dir,
    localizeModule: path.join(dir, 'src/i18n/localize'),
  });
});
afterAll(() => fs.removeSync(dir));

const messages = (): string[] => Object.values(result.messages);
const allCode = (): string => result.files.map((file) => file.code ?? fs.readFileSync(file.file, 'utf8')).join('\n');

describe('coverage corpus (everyday Next.js code)', () => {
  it('extracts every visible text', () => {
    const missing = VISIBLE.filter((text) => !messages().some((message) => message.includes(text)));
    expect(missing).toEqual([]);
  });

  it('leaves every technical value as written', () => {
    const code = allCode();
    const changed = TECHNICAL.filter((value) => !code.includes(value));
    expect(changed).toEqual([]);
  });

  it('keeps each sentence in one message a translator can reorder', () => {
    expect(messages()).toEqual(
      expect.arrayContaining([
        'First line of the notice<br></br>Second line of the notice',
        'You have {count} new {count, plural, one {notification} other {notifications}}',
        '{files, plural, one {# file} other {# files}} uploaded',
        'Last update: {date}',
        'Welcome back, {name}',
        '<strong>{title}</strong> Your browser is out of date.',
        'Upload a file for {status}',
        'This email is already registered',
        'Welcome aboard!',
      ]),
    );
  });

  it('translates Server Actions in the language of the page that called them', () => {
    const action = result.files.find((file) => file.file.endsWith('actions.ts'))?.code ?? '';
    expect(action).toContain('const t = await getActionTranslations();');
    expect(result.needsAction).toBe(true);
  });

  it('reports dates and amounts formatted in a fixed language, without changing them', () => {
    const formats = result.files.flatMap((file) => file.formats.map((item) => item.text));
    expect(formats).toEqual([".toLocaleDateString('en-US')"]);
  });

  it('leaves nothing visible untranslated in the report', () => {
    const leftovers = result.files.flatMap((file) => file.leftovers.map((item) => `${path.relative(dir, file.file)}:${item.line} ${item.text} — ${item.reason}`));
    expect(leftovers).toEqual([]);
  });
});

describe('coverage corpus, second wave (JavaScript, metadata, ternaries, inline data)', () => {
  let wave: ScanResult;
  let waveDir: string;
  beforeAll(() => {
    waveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alinea-coverage5-'));
    for (const [name, content] of Object.entries(CORPUS5)) fs.outputFileSync(path.join(waveDir, name), content);
    wave = scanProject({ entries: CORPUS5_ENTRIES.map((entry) => path.join(waveDir, entry)), follow: true, existing: {}, stableKeys: false, cwd: waveDir, localizeModule: path.join(waveDir, 'src/i18n/localize') });
  });
  afterAll(() => fs.removeSync(waveDir));

  it('extracts every visible text', () => {
    const values = Object.values(wave.messages);
    expect(VISIBLE5.filter((text) => !values.some((message) => message.includes(text)))).toEqual([]);
  });

  it('leaves every technical value as written', () => {
    const code = wave.files.map((file) => file.code ?? fs.readFileSync(file.file, 'utf8')).join('\n');
    expect(TECHNICAL5.filter((value) => !code.includes(value))).toEqual([]);
  });

  it('leaves nothing visible untranslated in the report', () => {
    expect(wave.files.flatMap((file) => file.leftovers.map((item) => `${path.relative(waveDir, file.file)}:${item.line} ${item.text} — ${item.reason}`))).toEqual([]);
  });
});
